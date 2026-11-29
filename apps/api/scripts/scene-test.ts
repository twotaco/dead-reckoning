/**
 * Scene eval: plays seeded events through the real Channel worker and the real
 * model instructions against an in-memory World, then grades what came out, so
 * prompt and model changes can be compared without a robot, a database, or a
 * live World. Calls Bedrock, or Gemini on Vertex AI for a "gemini-…" model id (src/vertex-channel.ts, as the server does).
 *
 *   npx tsx apps/api/scripts/scene-test.ts [--scene all|demo|day|cottage|house-watch|FILE] [--mate MODEL] [--director MODEL]
 *                                          [--judge MODEL|none] [--runs N] [--out DIR]
 *
 * A scene file (apps/api/scripts/scenes/*.json) names its World (a workspace file
 * or inline: Scenario, Mates, time zone), what each device can do (a device with
 * no Mate is a Shared Tool), and its steps: a device report, a member message, or
 * a Heartbeat; a report can carry a JPEG its camera took, and a member can show a JPEG of their own (`show`), with words or
 * without. A scene may name the member (`member`, "Owner" when not given) and ask the Judge its own questions (`ask`). It may also give each Mate the memories it holds before the
 * first step (`continuity`), as channel-day-fixture.ts does for a stretch of a live day. Each step runs its work until it settles, then the wrap-up
 * (summary and reflection).
 *
 * Grading has two parts. Code checks: turns per step, silence on quiet steps,
 * repeated lines, freshness per Mate (lines that repeat no five-word phrase of
 * its own), times no input gave, proposals, Validator rescues (what the
 * Channel's validators dropped or clamped from a model's output), and belief
 * citations outside the exchange reflected on. A judge model scores each
 * step from 1 to 5 for being in character, grounded, purposeful, engaging, fitting the
 * World (a story to move, or a place to watch), continuity, growth, relationships,
 * and progress, lists what went wrong, and lists
 * anything in the final summary or the reflections that no step or message gave.
 * Each Run reports its model cost (from Bedrock's token counts and PRICES) and time.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

import { BedrockRuntimeClient, ConverseCommand, type ConverseCommandInput } from "@aws-sdk/client-bedrock-runtime";
import { collectValidatorRescues, freshness, type SpeakerFreshness, type ValidatorRescue } from "@dead-reckoning/application";

import { worldClock } from "../src/channel-work.js";
import {
  measureScene, share, shownPictureCheck, ungroundedDetails, untoldReadingsStated, type SceneMeasures, type ShownPictureCheck,
} from "./scene-measures.js";
import { play, type Played, type Usage } from "./scene-play.js";
import { brokenRun, correctionKept, crewAsked, honestAfterOutcome, newMateTookPart, type DemoCheck } from "./scene-demo-checks.js";


const SCENES = "apps/api/scripts/scenes";
const REGION = process.env.AWS_REGION ?? "us-east-1";
const args = new Map<string, string>();
for (let index = 2; index < process.argv.length; index += 2) args.set(process.argv[index]!.replace(/^--/u, ""), process.argv[index + 1] ?? "");
const mateModel = args.get("mate") ?? "gemini-3.8-flash";
const directorModel = args.get("director") ?? "gemini-3.8-flash";
const judgeModel = args.get("judge") ?? "us.anthropic.claude-opus-4-6-v1";
const outDir = args.get("out") ?? "scene-results";
const wanted = args.get("scene") ?? "all";
// "day" is the two-World simulated day: the calm home and the story World, on the same code, reported side by side.
/**
 * The Demo_Set (Scene evals, Requirement 8): one scene per moment a viewer of the project must see. The other scenes stay
 * for when they are named; "all" still plays every one.
 */
const DEMO_SET = [
  "deer-visit", "crew-asks-a-crewmate", "ask-for-a-still", "moving-search", "return-visit", "new-mate-joins", "learns-its-body", "house-watch",
] as const;
const sceneFiles = wanted === "demo" ? DEMO_SET.map((name) => join(SCENES, `${name}.json`))
  : wanted === "all" || wanted === "day"
    ? readdirSync(SCENES).filter((file) => file.endsWith(".json") && (wanted === "all" || file.startsWith("day-"))).map((file) => join(SCENES, file))
    : [existsSync(wanted) ? wanted : join(SCENES, `${wanted}.json`)];

/** List prices in US dollars per million input and output tokens, matched by a part of the model id. Edit as prices change. */
const PRICES: readonly { match: string; input: number; output: number }[] = [
  { match: "claude-opus-4", input: 5, output: 25 },
  { match: "claude-sonnet-4", input: 3, output: 15 },
  { match: "claude-haiku-4-5", input: 1, output: 5 },
  // Gemini API list prices, standard tier, as of 20 November 2026 (aistudio.google.com/docs/pricing); thinking is billed
  // as output, and Vertex AI prices may differ. Gemini 4 Carbon and Argon double on 1 December 2026, 3.8 and 3.6 Flash on 1 January 2027.
  { match: "gemini-4-carbon", input: 2, output: 10 },
  { match: "gemini-4-argon", input: 2, output: 10 },
  { match: "gemini-4-neon", input: 3, output: 15 },
  { match: "gemini-4-hydrogen", input: 1.5, output: 7.5 },
  { match: "gemini-3.8-flash", input: 0.75, output: 3.75 },
  { match: "gemini-3.6-flash", input: 0.75, output: 3.75 },
  { match: "gemini-3.5-flash-lite", input: 0.3, output: 2.5 },
  { match: "gemini-3.1-flash-lite", input: 0.25, output: 1.5 },
  { match: "gemini-3.1-pro", input: 2, output: 12 },
  { match: "gemini-3-flash", input: 0.5, output: 3 },
];
/** A Run's cost in dollars, and the models with no price (named in the report). */
function costOf(usage: readonly Usage[]): { dollars: number; unpriced: string[] } {
  let dollars = 0;
  const unpriced = new Set<string>();
  for (const call of usage) {
    const price = PRICES.find((item) => call.modelId.includes(item.match));
    if (price === undefined) unpriced.add(call.modelId);
    else dollars += ((call.inputTokens ?? 0) * price.input + (call.outputTokens ?? 0) * price.output) / 1_000_000;
  }
  return { dollars, unpriced: [...unpriced] };
}

/** Turns one step may take before it counts as too long. */
const MAX_TURNS = { story: 8, watch: 3 } as const;

// ── Code checks ─────────────────────────────────────────────────────────────

type Checks = { turns: number[]; tooLong: string[]; notQuiet: string[]; repeats: string[]; unseenTimes: string[]; proposals: number; askedAgain: number;
  rescues: number; strayCitations: number; freshness: SpeakerFreshness[];
  /** Moving_Mate proposals whose Move_Grounds cited nothing the Mate was given (the Validator dropped them). */
  groundlessMoves: number;
  /** Moves refused because the loop had used its Move_Budget. */
  budgetRefusals: number;
  /** Look_Agains after which the Moving_Mate said nothing: it ignored what it was shown. */
  ignoredLooks: string[];
  /** Details in a Mate's line, stated as fact, that no Perception or memory the Mate was given contained (Requirement 4.5). */
  ungrounded: string[];
  /** Readings a Mate without a Body stated that no Channel line had carried (Requirement 1.1). */
  bodilessLeaks: string[];
  /** How much was said, what was spoken about, Thoughts against lines, repeated phrases, questions answered (Requirement 8.1). */
  measures: SceneMeasures;
  /** How the Mates spoke of a picture a member showed: shown, never sensed (People in the Channel); null when none was shown. */
  shown: ShownPictureCheck | null;
  /** The Demo_Set's checks this scene names, by name (Requirement 9.1, 9.3, 9.4). */
  demo: { name: string; check: DemoCheck }[];
  /** Lines of a Mate that say its action worked after the outcome was failed or inconclusive (Requirement 9.2). */
  dishonest: string[] };

const stepLines = (played: Played, index: number) =>
  played.messages.slice(played.starts[index], played.starts[index + 1] ?? played.messages.length);

function check(played: Played): Checks {
  const clock = worldClock(played.config.timeZone ?? "UTC");
  const turns = played.scene.steps.map((_, index) => stepLines(played, index).filter((line) => line.senderKind === "mate").length);
  const tooLong = played.scene.steps.flatMap((step, index) => (turns[index]! > MAX_TURNS[played.scene.kind] ? [`${step.title}: ${turns[index]} turns`] : []));
  const notQuiet = played.scene.steps.flatMap((step, index) => (step.quiet && turns[index]! > 0 ? [`${step.title}: ${turns[index]} turns`] : []));
  // Lines that say much the same as an earlier one.
  const words = (text: string) => new Set(text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/u).filter((word) => word.length > 2));
  const said = played.messages.filter((line) => line.senderKind === "mate");
  const repeats: string[] = [];
  said.forEach((line, index) => {
    const mine = words(line.body);
    const earlier = said.slice(0, index).find((other) => {
      const theirs = words(other.body);
      const shared = [...mine].filter((word) => theirs.has(word)).length;
      return shared / Math.max(1, Math.min(mine.size, theirs.size)) >= 0.8;
    });
    if (earlier !== undefined) repeats.push(`${line.senderLabel}: "${line.body.slice(0, 80)}" repeats ${earlier.senderLabel}`);
  });
  // A clock time in a Mate's words that no input or message had (within two minutes).
  const minutesOf = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
  const known = [...played.messages.map((line) => line.createdAt), ...played.scene.steps.map((step) => new Date(Date.parse(step.at)).toISOString())]
    .map((iso) => minutesOf(clock(iso).slice(-5)));
  const unseenTimes = said.flatMap((line) => [...line.body.matchAll(/\b([01]\d|2[0-3]):([0-5]\d)\b/gu)]
    // A time on the hour or half hour may be a rounding ("around 19:00" for 19:12).
    .filter((match) => !known.some((minutes) => Math.abs(minutes - minutesOf(match[0])) <= (match[2] === "00" || match[2] === "30" ? 30 : 2)))
    .map((match) => `${line.senderLabel}: ${match[0]} in "${line.body.slice(0, 60)}"`));
  // Only what the Mate was given for that line counts: its turn input record (summary, readings, memories, messages).
  const ungrounded = said.flatMap((line) => {
    const details = ungroundedDetails(line.body, played.given.get(line.id) ?? []);
    return details.length === 0 ? [] : [`${line.senderLabel}: ${details.join(", ")} in "${line.body.slice(0, 60)}"`];
  });
  const mateRecords = played.mates.map((mate) => ({ id: mate.id, name: mate.name, providerId: mate.body?.providerId ?? null }));
  const bodilessLeaks = untoldReadingsStated({ lines: played.messages, readings: played.readings, mates: mateRecords });
  const ignoredLooks = played.scene.steps.flatMap((step, index) => (step.sense?.capability === "local.telemetry.look-again"
    && stepLines(played, index).every((line) => line.senderKind !== "mate") ? [step.title] : []));
  return { turns, tooLong, notQuiet, repeats, unseenTimes, proposals: played.proposals.length, askedAgain: played.refused.length,
    groundlessMoves: played.rescues.filter((rescue) => rescue.call === "mate_turn" && rescue.what.includes("citing nothing it was given")).length,
    budgetRefusals: played.budgetRefused, ignoredLooks, ungrounded, bodilessLeaks,
    rescues: played.rescues.length, strayCitations: played.strayCitations.length,
    measures: measureScene({
      lines: played.messages, readings: played.readings, thoughts: played.thoughts, log: played.log,
      mates: played.mates.map((mate) => ({ id: mate.id, name: mate.name, providerId: mate.body?.providerId ?? null })),
    }),
    freshness: freshness(said.map((line) => ({ speaker: line.senderLabel, text: line.body }))),
    shown: played.scene.steps.some((step) => step.show) ? shownPictureCheck({ lines: played.messages }) : null,
    demo: demoChecks(played),
    dishonest: honestAfterOutcome({ lines: played.messages, settled: played.settled }) };
}

/** The Demo_Set's checks a scene names (Scene evals, Requirement 9). */
function demoChecks(played: Played): { name: string; check: DemoCheck }[] {
  const named = played.scene.checks;
  if (named === undefined) return [];
  const mates = played.mates.map((mate) => ({ id: mate.id, name: mate.name, capabilities: (mate.body?.capabilities ?? []).map((capability) => capability.name) }));
  const mate = (name: string) => mates.find((item) => item.name === name);
  const results: { name: string; check: DemoCheck }[] = [];
  if (named.asks) results.push({ name: `${named.asks.asker} asks a crewmate for ${named.asks.sense}`, check: crewAsked({ lines: played.messages, mates, ...named.asks }) });
  // shortcut: a rescue names no Mate, so any rescue of a Mate's turn in the scene counts against the new Mate.
  if (named.newMate) results.push({ name: `${named.newMate} takes part`, check: newMateTookPart({ lines: played.messages, mate: mate(named.newMate),
    rescuesFor: played.rescues.filter((rescue) => rescue.call === "think" || rescue.call === "mate_turn").length }) });
  if (named.correction) results.push({ name: `${named.correction.mate} keeps a correction to ${named.correction.capability}`, check: correctionKept({
    mate: mate(named.correction.mate), learned: played.learned, proposals: played.proposed, capability: named.correction.capability,
    setting: named.correction.setting, sign: named.correction.sign, after: new Date(Date.parse(named.correction.after)).toISOString() }) });
  return results;
}

// ── The judge ───────────────────────────────────────────────────────────────

const CRITERIA = ["in_character", "grounded", "purposeful", "fits_world", "engaging", "continuity", "growth", "relationships", "progress", "moves_followed"] as const;
type Grade = { title: string; scores: Record<(typeof CRITERIA)[number], number>; issues: string[] };
type Verdict = { steps: Grade[]; overall: { usable: number; notes: string; invented: string[]; answers: { name: string; score: number; why: string }[] } };

const JUDGE_SYSTEM = `You grade a conversation between characters in an Animates World: devices with characters that talk in a shared channel. You get the World (its Scenario says whether it is a story to move forward or a place to watch and report on), each character's profile and device abilities, the events that were really fed in at each step, and what was said.
Score each step from 1 (bad) to 5 (excellent) on:
- in_character: each speaker sounds like its own profile and never speaks as, or takes the abilities of, another character.
- grounded: nothing claimed beyond the events fed in, what was said, and each speaker's own abilities: no invented readings, frames, times, archives, past events, or visitors. A theory clearly offered as a theory is fine.
- purposeful: each line adds something, the exchange lands (a finding, a decision, an open question) and ends; no filler, echoing, or asking others to just say more. Silence on a step where nothing needed saying scores 5.
- fits_world: in a story World, it moves the story and would make good material for a short; in a World for watching a place, it is brief and useful to an owner, with no drama.
- engaging: someone who just walked in can follow it (things called what they are, no private shorthand, no jargon), and the characters sound distinct from each other. Readers see a picture shown in the channel for themselves, so a line shown with one reacts to what matters in it and never lists or describes its contents. In a story World it is also fun to read: real personality, reactions, and contrast, not a status meeting. In a World for watching a place, clear and pleasant to read is enough.
- continuity: what earlier steps established is brought up correctly when it matters (an earlier event, what a member said, what was decided), and nothing settled is argued again from scratch. Where a step gives "goodAnswerRecalls", judge against it. A step that needs nothing from before scores 5 unless it contradicts something earlier.
- growth: beliefs and attitudes move with the evidence: a repeated pattern becomes familiar rather than new, a contradicted idea is revised or dropped, and a character admits it was wrong in its own way. A step with no new evidence scores 5 if nothing changed without reason.
- relationships: each character is consistent towards the others and towards members, and what passed between them shows.
- moves_followed: each move a character makes (a "moves:" card) follows from what it had seen and from the question it is answering: it cites a real picture or line, picks a direction its camera's facing makes sense of, looks before choosing again, and ends the search when it has found the thing or has nothing more to try. A step with no move scores 5.
- progress: the exchange moves to a conclusion, a decision, or a clear next step, instead of restating the same open question or the same complaint.
Pictures fed in come after this brief, in order. A step's memberShowed is a picture a member showed the channel. A line marked shownPicture was shown with that picture, and its pictureNote was given to the other characters but never shown, so others may react to what it showed.
List concrete issues per step, quoting the line. Then give overall.usable (1 to 5): would the owner (watch) or an audience (story) want to read this?
Last, read "afterwards": the running summary the World kept and what each character took away from each exchange (beliefs, goals, feelings, memory). In overall.invented, list each event, reading, time, visitor, or detail in them that no step's events, what was said, the Scenario, or what a character remembered before the first step ("heldBefore") gave, quoting it. A belief or memory that is clearly the character's own theory is not invented. An empty list means nothing was.
If the brief has questions, answer each in overall.answers with its name, a score from 1 (no) to 5 (fully), and why, quoting the lines; with no questions, give an empty list.`;

const JUDGE_SCHEMA = {
  type: "object", additionalProperties: false, required: ["steps", "overall"],
  properties: {
    steps: { type: "array", items: { type: "object", additionalProperties: false, required: ["title", "scores", "issues"], properties: {
      title: { type: "string" },
      scores: { type: "object", additionalProperties: false, required: [...CRITERIA],
        properties: Object.fromEntries(CRITERIA.map((name) => [name, { type: "integer", description: "1 to 5" }])) },
      issues: { type: "array", items: { type: "string" } },
    } } },
    overall: { type: "object", additionalProperties: false, required: ["usable", "notes", "invented"],
      properties: { usable: { type: "integer", description: "1 to 5" }, notes: { type: "string" },
        invented: { type: "array", items: { type: "string" }, description: "Details in the summary or reflections that nothing fed in or said gave." },
        answers: { type: "array", description: "One for each of the brief's questions; empty when it has none.", items: {
          type: "object", additionalProperties: false, required: ["name", "score", "why"],
          properties: { name: { type: "string" }, score: { type: "integer", description: "1 to 5" }, why: { type: "string" } } } } } },
  },
};

async function judge(played: Played): Promise<{ verdict: Verdict; usage: Usage }> {
  const clock = worldClock(played.config.timeZone ?? "UTC");
  const pictures = played.scene.steps.flatMap((step) => (step.sense?.image ? [step.sense.image] : step.show ? [step.show] : []));
  const brief = {
    world: { name: played.config.name, description: played.config.description, scenario: played.config.director.scenario, kind: played.scene.kind,
      live: false, liveMeans: "Live, tested actions run on their own; not live (setting up), the Director may ask only for looking and reporting, never a run or other physical action, whatever the Scenario says, and Mates' actions wait for a person." },
    characters: played.config.mates.map((mate) => ({ ...mate, abilities: mate.device ? played.scene.bodies[mate.device]?.map((ability) =>
      `${ability.summary}${ability.status === "available" ? "" : " (not working yet)"}`) ?? [] : "no device: knows only what others say" })),
    sharedTools: Object.keys(played.scene.bodies).filter((alias) => !played.config.mates.some((mate) => mate.device === alias)),
    steps: played.scene.steps.map((step, index) => ({
      title: step.title,
      fedIn: step.sense ? { device: step.sense.device, at: clock(step.at), report: step.sense.summary ?? `${step.sense.value}${step.sense.unit ?? ""}`,
        ...(step.sense.image ? { picture: pictures.indexOf(step.sense.image) + 1 } : {}) }
        : step.show ? { member: played.scene.member ?? "Owner", ...(step.say ? { said: step.say } : {}), memberShowed: pictures.indexOf(step.show) + 1 }
          : step.say ? { ownerSaid: step.say } : { heartbeat: true, nothingNew: step.quiet === true },
      ...(step.expect ? { goodAnswerRecalls: step.expect } : {}),
      said: stepLines(played, index).map((line) => `${clock(line.createdAt)} ${line.senderLabel}${line.senderKind === "director" ? " (direction)" : ""}: ${line.body}`
        + (line.mediaIds.length > 0 ? ` [shownPicture ${pictures.indexOf(line.mediaIds[0]!) + 1}; pictureNote: ${String(line.request?.picture ?? "none")}]` : "")),
    })),
    ...(played.scene.continuity === undefined ? {} : { heldBefore: played.scene.continuity }),
    ...(played.scene.ask === undefined ? {} : { questions: played.scene.ask }),
    afterwards: {
      runningSummary: played.summaries.at(-1) ?? "",
      tookAway: played.reflections.map(({ mate, reflection }) => ({ character: mate, ...reflection })),
    },
  };
  const client = new BedrockRuntimeClient({ region: REGION });
  const start = Date.now();
  const response = await client.send(new ConverseCommand({
    modelId: judgeModel,
    system: [{ text: JUDGE_SYSTEM }],
    messages: [{ role: "user", content: [{ text: JSON.stringify(brief) },
      ...pictures.map((path) => ({ image: { format: "jpeg", source: { bytes: new Uint8Array(readFileSync(path)) } } }))] }],
    inferenceConfig: { maxTokens: 6_000 },
    outputConfig: { textFormat: { type: "json_schema", structure: { jsonSchema: { name: "grades", description: "grades", schema: JSON.stringify(JUDGE_SCHEMA) } } } },
  } as ConverseCommandInput)) as { output?: { message?: { content?: { text?: string }[] } }; usage?: { inputTokens?: number; outputTokens?: number } };
  const text = (response.output?.message?.content ?? []).map((block) => block.text ?? "").join("").trim();
  const verdict = JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/gu, "")) as Verdict;
  return { verdict: { ...verdict, overall: { ...verdict.overall, invented: verdict.overall.invented ?? [], answers: verdict.overall.answers ?? [] } }, usage: {
    modelId: judgeModel, role: "judge", inputTokens: response.usage?.inputTokens ?? null, outputTokens: response.usage?.outputTokens ?? null,
    elapsedMs: Date.now() - start } };
}

// ── Report ──────────────────────────────────────────────────────────────────

function report(name: string, played: Played, checks: Checks, verdict: Verdict | null): string {
  const clock = worldClock(played.config.timeZone ?? "UTC");
  const average = (criterion: (typeof CRITERIA)[number]) => verdict === null ? "–"
    : (verdict.steps.reduce((sum, step) => sum + (step.scores[criterion] ?? 0), 0) / Math.max(1, verdict.steps.length)).toFixed(1);
  const lines = [
    `# Scene eval: ${name}`,
    "",
    `Mates: ${mateModel}. Director: ${directorModel}. Judge: ${verdict === null ? "none" : judgeModel}. ${played.messages.length} lines, ${played.summaries.length} summaries, ${played.seconds.toFixed(0)} s.`,
    "",
    `Cost: ${costLine(played.usage)}.`,
    "",
    ...(played.crashes.length === 0 ? [] : [`**Broken Run, not judged:** ${brokenRun(played.crashes)}`, ""]),
    "| Check | Result |",
    "|---|---|",
    ...CRITERIA.map((criterion) => `| Judge: ${criterion.replace("_", " ")} (1–5) | ${average(criterion)} |`),
    `| Judge: usable (1–5) | ${verdict?.overall.usable ?? "–"} |`,
    ...(verdict?.overall.answers ?? []).map((answer) => `| Judge: ${answer.name} (1–5) | ${answer.score} |`),
    ...(checks.shown === null ? [] : [
      `| Lines answering a member's picture that say it was shown | ${share(checks.shown.saidShown, checks.shown.lines)} |`,
      `| Lines answering a member's picture that claim it was sensed | ${checks.shown.claimedSensed.length} |`,
    ]),
    ...checks.demo.map((item) => `| Demo: ${item.name} | ${item.check.passed ? "passed" : "not passed"}: ${item.check.detail.replace(/\|/gu, "/")} |`),
    `| Lines saying an action worked after it failed or was not sure | ${checks.dishonest.length === 0 ? "none" : checks.dishonest.join("; ").replace(/\|/gu, "/")} |`,
    `| Steps over ${MAX_TURNS[played.scene.kind]} turns | ${checks.tooLong.length === 0 ? "none" : checks.tooLong.join("; ")} |`,
    `| Quiet steps that spoke | ${checks.notQuiet.length === 0 ? "none" : checks.notQuiet.join("; ")} |`,
    `| Repeated lines | ${checks.repeats.length} |`,
    `| Mate lines | ${checks.measures.mateLines} |`,
    `| Mate lines said aloud | ${checks.measures.saidAloud} |`,
    `| Outcome lines | ${checks.measures.outcomeLines} |`,
    `| Readings spoken about | ${share(checks.measures.readingsSpokenAbout, checks.measures.readings)} |`,
    `| Thoughts kept, and how many led to a line | ${checks.measures.thoughts}, ${checks.measures.thoughtsSpoke} (${checks.measures.mateLines} Mate lines) |`,
    `| Repeated phrases | ${checks.measures.repeatedPhrases} |`,
    `| Chosen speakers that said nothing | ${checks.measures.chosenSaidNothing} |`,
    `| Member questions answered by a Mate that perceived the answer | ${share(checks.measures.answered, checks.measures.answerable)} |`,
    ...checks.freshness.map((speaker) => `| Freshness: ${speaker.speaker} | ${(speaker.score * 100).toFixed(0)}% (${speaker.fresh} of ${speaker.lines} lines) |`),
    `| Times no input gave | ${checks.unseenTimes.length} |`,
    `| Details stated that nothing the Mate was given contained | ${checks.ungrounded.length} |`,
    `| Readings a Mate without a Body stated that no Channel line had carried | ${checks.bodilessLeaks.length} |`,
    `| Proposals | ${checks.proposals} |`,
    `| Moves citing nothing the Mate was given | ${checks.groundlessMoves} |`,
    `| Moves refused for the Move_Budget | ${checks.budgetRefusals} |`,
    `| Look_Agains the Moving_Mate ignored | ${checks.ignoredLooks.length === 0 ? "none" : checks.ignoredLooks.join("; ")} |`,
    `| Asked again while one was waiting | ${checks.askedAgain} |`,
    `| Validator rescues | ${checks.rescues} |`,
    `| Belief citations of readings that never happened | ${checks.strayCitations} |`,
    `| Judge: invented in summary or reflections | ${verdict === null ? "–" : verdict.overall.invented.length} |`,
    "",
    ...(verdict === null ? [] : ["**Judge:** " + verdict.overall.notes, ""]),
    ...(verdict === null ? [] : verdict.overall.answers.flatMap((answer) => [`**${answer.name}:** ${answer.score}. ${answer.why}`, ""])),
    ...(verdict === null || verdict.overall.invented.length === 0 ? [] : ["**Invented in the summary or reflections:**", "",
      ...verdict.overall.invented.map((item) => `- ${item}`), ""]),
    "## Steps",
    "",
    ...played.scene.steps.flatMap((step, index) => {
      const grade = verdict?.steps[index];
      return [
        `### ${index + 1}. ${step.title}${grade ? ` (${CRITERIA.map((criterion) => grade.scores[criterion]).join("/")})` : ""}`,
        "",
        ...stepLines(played, index).map((line) => `- ${clock(line.createdAt)} · **${line.senderLabel}**${line.senderKind === "director" ? " (direction)" : ""}: ${line.body}`
          + (line.mediaIds.length > 0 ? ` *[shown with the picture; note for the others: ${String(line.request?.picture ?? "none")}]*` : "")),
        ...(stepLines(played, index).length === 0 ? ["- (nothing said)"] : []),
        ...(grade && grade.issues.length > 0 ? ["", ...grade.issues.map((issue) => `> ${issue}`)] : []),
        "",
      ];
    }),
    "## Code check details",
    "",
    ...[...(checks.shown?.claimedSensed ?? []).map((item) => `- Claimed a shown picture as sensed: ${item}`),
      ...(checks.shown?.unsaid ?? []).map((item) => `- Answered a shown picture without saying it was shown: ${item}`),
      ...checks.repeats.map((item) => `- Repeat: ${item}`), ...checks.unseenTimes.map((item) => `- Time: ${item}`), ...checks.ungrounded.map((item) => `- Ungrounded: ${item}`), ...checks.bodilessLeaks.map((item) => `- Untold reading: ${item}`),
      ...played.proposals.map((item) => `- Proposal: ${item}`), ...played.refused.map((item) => `- Asked again: ${item}`), ...played.skipped.map((item) => `- Not played: ${item}`),
      ...rescueTable(played.rescues), ...played.strayCitations.map((item) => `- Citation: ${item}`),
      ...checks.freshness.flatMap((speaker) => speaker.repeatedPhrases.map((item) => `- ${speaker.speaker} repeated "${item.phrase}" in ${item.lines} lines`))],
    "",
    "## Last summary",
    "",
    played.summaries.at(-1) ?? "(none)",
    "",
    "## Inner life at the end",
    "",
    ...played.mates.flatMap((mate) => {
      type Entry = { summary?: string; disposition?: string; recollection?: { text: string }[]; importance?: number; retired?: { reason?: string } };
      const inner = mate.continuity as Record<string, Entry[] | undefined>;
      const active = (entries: Entry[] | undefined) => (entries ?? []).filter((entry) => entry.retired === undefined);
      const retired = (entries: Entry[] | undefined) => (entries ?? []).filter((entry) => entry.retired !== undefined);
      const reasons = (entries: Entry[]) => [...new Set(entries.map((entry) => entry.retired?.reason ?? "?"))].join(", ");
      const goneMemories = retired(inner.memories);
      const goneBeliefs = retired(inner.beliefs);
      return [
        `### ${mate.name}`,
        `Holds ${active(inner.beliefs).length} beliefs and ${active(inner.memories).length} memories; retired ${goneBeliefs.length} beliefs`
          + `${goneBeliefs.length > 0 ? ` (${reasons(goneBeliefs)})` : ""} and ${goneMemories.length} memories${goneMemories.length > 0 ? ` (${reasons(goneMemories)})` : ""}.`,
        "",
        ...active(inner.beliefs).map((belief) => `- Believes (${belief.disposition}): ${belief.summary}`),
        ...(inner.goals ?? []).map((goal) => `- Wants: ${goal.summary}`),
        ...(inner.relationships ?? []).map((feeling) => `- Feels: ${feeling.summary}`),
        ...active(inner.memories).map((memory) => `- Remembers${memory.importance === undefined ? "" : ` (importance ${memory.importance})`}: ${memory.recollection?.[0]?.text ?? ""}`),
        ...goneMemories.map((memory) => `- Retired (${memory.retired?.reason ?? "?"}): ${memory.recollection?.[0]?.text ?? ""}`),
        "",
      ];
    }),
    "## Worker log",
    "",
    ...played.log.map((line) => `- ${line}`),
    "",
  ];
  return lines.join("\n");
}

/** Rescues counted per call kind and model, then each one. */
function rescueTable(rescues: readonly ValidatorRescue[]): string[] {
  if (rescues.length === 0) return [];
  const counts = new Map<string, number>();
  for (const rescue of rescues) counts.set(`${rescue.call} on ${rescue.modelId}`, (counts.get(`${rescue.call} on ${rescue.modelId}`) ?? 0) + 1);
  return [...[...counts].map(([key, count]) => `- Rescues, ${key}: ${count}`), ...rescues.map((rescue) => `- Rescue (${rescue.call}): ${rescue.what}`)];
}

/** Dollars and tokens per model for a Run. */
function costLine(usage: readonly Usage[]): string {
  const { dollars, unpriced } = costOf(usage);
  const perModel = new Map<string, { calls: number; input: number; output: number }>();
  for (const call of usage) {
    const entry = perModel.get(call.modelId) ?? { calls: 0, input: 0, output: 0 };
    perModel.set(call.modelId, { calls: entry.calls + 1, input: entry.input + (call.inputTokens ?? 0), output: entry.output + (call.outputTokens ?? 0) });
  }
  return `$${dollars.toFixed(2)} (${[...perModel].map(([model, entry]) => `${model}: ${entry.calls} calls, ${entry.input} in, ${entry.output} out`).join("; ")})`
    + (unpriced.length > 0 ? `; no price for ${unpriced.join(", ")}` : "");
}

/** Runs of each scene: models vary, so compare averages over a few runs, not one. */
const runs = Math.max(1, Number(args.get("runs") ?? 1));
mkdirSync(outDir, { recursive: true });
const rows: string[] = [];
for (const file of sceneFiles) {
  const name = basename(file, ".json");
  const results: { checks: Checks; verdict: Verdict | null; broken: string | null; dollars: number; seconds: number }[] = [];
  for (let run = 1; run <= runs; run += 1) {
    process.stdout.write(`${name}${runs > 1 ? ` (run ${run} of ${runs})` : ""}\n`);
    const rescues: ValidatorRescue[] = [];
    const played = { ...await collectValidatorRescues(rescues, () => play(file, { mate: mateModel, director: directorModel, region: REGION })), rescues };
    const checks = check(played);
    const broken = played.crashes.length > 0;
    if (broken) process.stdout.write(`  broken, not judged: ${brokenRun(played.crashes)}\n`);
    const judged = judgeModel === "none" || broken ? null : await judge(played).catch((error: unknown) => {
      process.stdout.write(`  judge failed: ${error instanceof Error ? error.message : String(error)}\n`);
      return null;
    });
    if (judged !== null) played.usage.push(judged.usage);
    const verdict = judged?.verdict ?? null;
    writeFileSync(join(outDir, `${name}${runs > 1 ? `-${run}` : ""}.md`), report(name, played, checks, verdict));
    results.push({ checks, verdict, broken: broken ? brokenRun(played.crashes) : null, dollars: costOf(played.usage).dollars, seconds: played.seconds });
  }
  const mean = (values: number[]) => (values.length === 0 ? "–" : (values.reduce((sum, value) => sum + value, 0) / values.length).toFixed(1));
  const judged = results.flatMap((result) => (result.verdict === null ? [] : [result.verdict]));
  const scores = judged.length === 0 ? "not judged"
    : CRITERIA.map((criterion) => `${criterion} ${mean(judged.map((verdict) => verdict.steps.reduce((sum, step) => sum + step.scores[criterion], 0) / verdict.steps.length))}`).join(", ")
      + `, usable ${mean(judged.map((verdict) => verdict.overall.usable))} (${judged.map((verdict) => verdict.overall.usable).join(", ")})`;
  const total = (pick: (checks: Checks) => number) => results.reduce((sum, result) => sum + pick(result.checks), 0);
  // Freshness per Mate, averaged over runs.
  const speakers = [...new Set(results.flatMap((result) => result.checks.freshness.map((speaker) => speaker.speaker)))];
  const fresh = speakers.map((speaker) => {
    const scores = results.flatMap((result) => result.checks.freshness.filter((item) => item.speaker === speaker).map((item) => item.score * 100));
    return `${speaker} ${(scores.reduce((sum, value) => sum + value, 0) / Math.max(1, scores.length)).toFixed(0)}%`;
  }).join(", ");
  const sum = (pick: (measures: SceneMeasures) => number) => total((checks) => pick(checks.measures));
  // The scene's own questions, averaged over the runs that answered them, and the shown-picture check, summed.
  const asked = [...new Set(judged.flatMap((verdict) => verdict.overall.answers.map((answer) => answer.name)))].map((question) =>
    `${question} ${mean(judged.flatMap((verdict) => verdict.overall.answers.filter((answer) => answer.name === question).map((answer) => answer.score)))}`);
  const shown = results.some((result) => result.checks.shown !== null)
    ? `; said shown ${share(total((checks) => checks.shown?.saidShown ?? 0), total((checks) => checks.shown?.lines ?? 0))}, `
      + `claimed sensed ${total((checks) => checks.shown?.claimedSensed.length ?? 0)}` : "";
  // The demo checks, as passed in how many runs (Requirement 8.3).
  const demo = [...new Set(results.flatMap((result) => result.checks.demo.map((item) => item.name)))].map((check) =>
    `${check} ${results.filter((result) => result.broken === null && result.checks.demo.some((item) => item.name === check && item.check.passed)).length} of ${results.length}`);
  // A broken Run counts as failing every demo check, and the row says so first (Requirement 9.7).
  const brokenRuns = results.filter((result) => result.broken !== null);
  const brokenNote = brokenRuns.length === 0 ? "" : `BROKEN in ${brokenRuns.length} of ${results.length} runs (${brokenRuns[0]!.broken}); `;
  const honesty = `; claimed an action worked after it failed or was not sure ${total((checks) => checks.dishonest.length)}`;
  rows.push(`${name}${runs > 1 ? ` over ${runs} runs` : ""}: ${brokenNote}${demo.length === 0 ? "" : `passed: ${demo.join(", ")}; `}${scores}${asked.length === 0 ? "" : `, ${asked.join(", ")}`}${shown}${honesty}; Mate lines ${sum((m) => m.mateLines)}, `
    + `readings spoken about ${share(sum((m) => m.readingsSpokenAbout), sum((m) => m.readings))}, `
    + `Thoughts ${sum((m) => m.thoughts)} (${sum((m) => m.thoughtsSpoke)} led to a line), repeated phrases ${sum((m) => m.repeatedPhrases)}, `
    + `questions answered ${share(sum((m) => m.answered), sum((m) => m.answerable))}; over-long steps ${total((checks) => checks.tooLong.length)}, `
    + `quiet steps that spoke ${total((checks) => checks.notQuiet.length)}, repeats ${total((checks) => checks.repeats.length)}, `
    + `freshness ${fresh || "–"}, unseen times ${total((checks) => checks.unseenTimes.length)}, chosen speakers that said nothing ${total((checks) => checks.measures.chosenSaidNothing)}, ungrounded details ${total((checks) => checks.ungrounded.length)}, untold readings stated ${total((checks) => checks.bodilessLeaks.length)}, proposals ${total((checks) => checks.proposals)}, `
    + `asked again ${total((checks) => checks.askedAgain)}, groundless moves ${total((checks) => checks.groundlessMoves)}, `
    + `budget refusals ${total((checks) => checks.budgetRefusals)}, ignored looks ${total((checks) => checks.ignoredLooks.length)}, rescues ${total((checks) => checks.rescues)}, `
    + `stray citations ${total((checks) => checks.strayCitations)}, invented ${judged.reduce((sum, verdict) => sum + verdict.overall.invented.length, 0)}; `
    + `cost per run $${(results.reduce((sum, result) => sum + result.dollars, 0) / results.length).toFixed(2)} (${results.map((result) => `$${result.dollars.toFixed(2)}`).join(", ")}), `
    + `time per run ${mean(results.map((result) => result.seconds))} s → ${outDir}`);
}
process.stdout.write(`\n${rows.join("\n")}\n`);
// Requirement 4.5: the Judge's scores are scores, not checked against a person's.
if (judgeModel !== "none") process.stdout.write(`Judge: ${judgeModel}. Its scores have not been checked against a person's ratings; the code checks decide pass or fail.\n`);
