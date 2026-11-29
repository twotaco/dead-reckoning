import { BedrockRuntimeClient, ConverseCommand } from "@aws-sdk/client-bedrock-runtime";

import { shownMaterial } from "./assemble.js";
import { LINE_KINDS, PARTS, type Cited, type DayMaterial, type DayStory, type EpisodePlan, type LineKind, type Part, type Shot } from "./types.js";
import { chosenScope, citableKeys, dayKeys, isLineSourceOf, MAX_STORY_MOMENTS, validateDayStory, validateEpisodePlan } from "./validate.js";

/**
 * The Episode_Writer's instructions. They name no World, Mate, member, premise or cast: everything about a World arrives
 * as data (`world`, `crew`, `members`), so the same words tell a story World's day as a story and a watched home's day as
 * a plain account (Requirements 2.2 to 2.5).
 */
export const EPISODE_INSTRUCTIONS = `You make the daily episode of a World of devices with characters: a 20 to 60 second vertical video of what really happened there today, told in its characters' own words.

How to tell it. Read world.description and world.scenario. They say what this World is for and how its days feel. When they ask for a story, tell today as the next chapter of that story, in their tone. When they ask for a place to be watched or reported on, make it a plain, warm account of what happened and what matters, with no mystery or stakes. Otherwise do as they ask. Never give the day conflict, mystery or stakes that the material doesn't show.

What makes it worth watching. The story is already in the material. Find what someone wanted or asked for, where they disagreed, where a thought someone kept to themself differs from what they said, what someone misread and whether anyone set them straight, what an action found, and what changed. Choose, order and set real moments side by side. Never invent an event, visitor, reading, action, outcome, conversation, motive or feeling.

Familiar things. What earlier episodes, facts and beliefs show has happened before is familiar. Treat it as a return, not a first meeting. A fact with holds false was replaced or retired during the day and is no longer true.

Grounding. Everything you know is the material: its moments (each with the captures, thoughts, lines and actions that belong together), the crew and members, the facts, beliefs and memories, and the earlier episodes. summaryAtStart is how the World's running summary stood when the day began: background only, never a source for a line, a story beat or a citation. A line's pictureNote is what its speaker said the picture shows: that character's interpretation, not a record of what the picture holds. A thought with spoke false was never said aloud. The Director's notes and cards inform what happened but are nobody's line.

People. Refer to a member only by the name the World uses for them. Never guess anyone's gender: when a pronoun is needed for a member, use they.

Every item has a short key (m1 a Mate, y1 a member, k1 a moment, c1 a capture, t1 a thought, l1 a line, a1 an action, f1 a fact, b1 a belief, e1 a memory). Name things only by the keys you were given.`;

export const STORY_TASK = `Settle the Day_Story before any shot is written: one throughline, the one to three moments that carry it (why each matters, citing the records it rests on), the Mates at its centre, what changed by the end of the day, and what is still open, each citing the records it rests on. The throughline may be what a Mate wanted or asked for; where Mates disagreed, or where a thought kept unsaid differed from what was said; what a Mate misread, and whether anyone corrected it; an action and what came of it; a fact, memory or belief that changed; or a thread from an earlier episode that the day moved on. Prefer moments where something moved (a visitor, a change, an action, a disagreement, a belief that changed) over moments that only repeat a reading. Every shot will show a capture of the moments you choose, so choose at least one moment that holds a capture. When the material holds no throughline, set noThroughline, leave the throughline empty, and say so: the episode will be a short one. tone is your own reading of how world.description and world.scenario ask the day to be told.`;

export const SCRIPT_TASK = `Write the episode's shots from the Day_Story, in this order, skipping any part the material has nothing real for. Never go back to an earlier part: every moment shot comes before any settled, action or close shot.
1 hook: the day's most striking capture, with one line.
2 title: the title card; captureKey empty, kind none. The World's name and the day number are put on it for you.
3 previously (optional): an earlier episode's cover, with a line that recalls it.
4 moment: the day's moments that carry the story.
5 settled: what settled it, or failed to (only when something did).
6 action: the action and its outcome (only when one happened).
7 close: what changed and what is still open.
8 end_card: captureKey empty, kind none.

Every shot except the title and end cards shows one capture by its key, from the moments given in full (or an earlier episode's cover for "previously"). The settled and close shots may also show and cite what the Day_Story's changed and open items cite, and the captures of their moments. The other moments are for context only. When a line is about a picture, show the picture its source was about.
Lines. Every spoken line belongs to a Mate of the crew (speaker, its key) and cites in sources one or more of that same Mate's own lines, thoughts, memories kept today or beliefs changed today. A line may shorten, join or reword its sources for speech, in the Mate's own voice: four to fourteen words, at most two sentences. It adds no event, reading, claim or feeling that its sources do not hold: every number in it comes from its sources, and it keeps their own words for things. It carries no labels such as "opinion" or "fiction". A thought is always shown as a thought, never as said: a line that cites a thought, said aloud or not, has kind thought; a said line cites the Mate's line, never the thought behind it. A member's words may appear only as member_text: the member's key as speaker, exactly one source, that member's own line, in their own words as they wrote them (you may leave out the start or the end), never voiced. A shot with a line shows a capture of the same moment as its sources when that moment has one. A shot with nobody speaking has kind none, an empty speaker, an empty line and no sources.
seconds: about 2.6 words a second of speech plus a short pause. Add up the seconds: the whole episode lasts 20 to 60 seconds, so about eight to twelve shots; choose fewer, stronger lines rather than more.
Never say a clock time such as 06:40: the shot's time stamp shows it.
Also write the title (2 to 6 words), a one-paragraph summary remembered for later episodes, the open questions the day left (each citing what in the material left it open), a one-line post caption and a few hashtags.`;

export type WriterConfig = Readonly<{
  region: string;
  /** The Episode_Writer's model, from the episode task's EPISODE_MODEL_ID. */
  modelId: string;
  client?: { send(command: ConverseCommand, options?: { abortSignal?: AbortSignal }): Promise<unknown> };
  /** How long to wait before asking again after the model service throttled; tests set it to 0. */
  throttleBackoffMs?: number;
}>;

/** The longest one model call may take. Four calls (two, each asked once more) fit well inside the episode task, which has no time limit. */
export const WRITER_CALL_TIMEOUT_MS = 170_000;

export class EpisodePlanError extends Error {
  constructor(message: string, readonly problems: readonly string[] = []) {
    super(message);
    this.name = "EpisodePlanError";
  }
}

/** An enum of the given keys; a list with no keys still has the empty one, since a schema enum may not be empty. */
const keyEnum = (keys: readonly string[], description: string, withEmpty = false) =>
  ({ type: "string", enum: [...new Set([...(withEmpty || keys.length === 0 ? [""] : []), ...keys])], description });

const cited = (keys: readonly string[]) => ({
  type: "object", additionalProperties: false, required: ["text", "cites"],
  properties: { text: { type: "string" }, cites: { type: "array", items: keyEnum(keys, "A key of a record of the day.") } },
});

/** The story call's schema, its enums built from this day's keys (Bedrock-safe: no minLength, oneOf, const or format). */
export function storySchema(material: DayMaterial): Record<string, unknown> {
  const citable = citableKeys(material);
  return {
    type: "object", additionalProperties: false,
    required: ["throughline", "noThroughline", "moments", "centre", "changed", "open", "tone"],
    properties: {
      throughline: { type: "string", description: "The day's one throughline; empty when noThroughline." },
      noThroughline: { type: "boolean" },
      moments: {
        type: "array", description: `At most ${MAX_STORY_MOMENTS} moments that carry the throughline.`,
        items: {
          type: "object", additionalProperties: false, required: ["momentKey", "why", "cites"],
          properties: {
            momentKey: keyEnum(material.moments.map((moment) => moment.key), "A moment of the day."),
            why: { type: "string" },
            cites: { type: "array", items: keyEnum(citable, "A key of a record of the day.") },
          },
        },
      },
      centre: { type: "array", items: keyEnum(material.crew.map((mate) => mate.key), "A Mate at the story's centre.") },
      changed: { type: "array", items: cited(citable) },
      open: { type: "array", items: cited(citable) },
      tone: { type: "string", enum: ["story", "account", "other"] },
    },
  };
}

/**
 * The script call's schema, its enums built from this day's keys: the captures, lines and Thoughts of the Moments the
 * Day_Story chose (all of the day's when it chose none), today's Memories and Beliefs, and earlier episodes' covers.
 */
export function scriptSchema(material: DayMaterial, story: DayStory): Record<string, unknown> {
  const scope = chosenScope(material, story);
  // One schema serves every part, so it offers what the settled and close parts may use, the widest; the checks hold each
  // part to its own.
  const keys = new Map([...dayKeys(material)].filter(([key, item]) => scope === null
    || (item.kind === "capture" ? item.cover || scope.closing.captures.has(key)
      : item.kind === "line" || item.kind === "thought" ? scope.closing.lines.has(key) : true)));
  const captures = [...keys].filter(([, item]) => item.kind === "capture").map(([key]) => key);
  const speakers = [...material.crew.map((mate) => mate.key), ...material.members.map((member) => member.key)];
  // A source is a Mate's own Line_Source or a member's line.
  const sources = [...keys].filter(([, item]) => material.crew.some((mate) => isLineSourceOf(item, mate.key))
    || (item.kind === "line" && item.by === "member")).map(([key]) => key);
  return {
    type: "object", additionalProperties: false, required: ["title", "summary", "openQuestions", "postCaption", "hashtags", "shots"],
    properties: {
      title: { type: "string", description: "2 to 6 words." },
      summary: { type: "string", description: "One paragraph remembered for later episodes: what happened and what changed." },
      openQuestions: { type: "array", items: cited(citableKeys(material)) },
      postCaption: { type: "string" },
      hashtags: { type: "array", items: { type: "string" } },
      shots: {
        type: "array", minItems: 1,
        items: {
          type: "object", additionalProperties: false, required: ["part", "captureKey", "speaker", "kind", "line", "sources", "seconds"],
          properties: {
            part: { type: "string", enum: [...PARTS] },
            captureKey: keyEnum(captures, "The capture on screen; empty only for the title and end cards.", true),
            speaker: keyEnum(speakers, "A Mate's key for said or thought, a member's for member_text, empty for none.", true),
            kind: { type: "string", enum: [...LINE_KINDS] },
            line: { type: "string", description: "Four to fourteen words, at most two sentences; empty for none." },
            sources: { type: "array", items: keyEnum(sources, "A key of one of the speaker's own Line_Sources.") },
            seconds: { type: "number" },
          },
        },
      },
    },
  };
}

/**
 * Makes the day's Episode_Plan: a story call settles the Day_Story, then a script call writes the shots from it. Each
 * call is asked once more, with the problems, when it fails, cannot be read, or breaks a rule checked in code; after a
 * second failure the episode fails with the reasons (Requirement 7.2).
 */
export async function writeEpisodePlan(material: DayMaterial, config: WriterConfig): Promise<EpisodePlan> {
  const client = config.client ?? new BedrockRuntimeClient({ region: config.region });
  // Shown without stored ids or file paths; typed as the material for the fields that are left.
  const shown = shownMaterial(material) as DayMaterial;
  const backoff = config.throttleBackoffMs ?? 5_000;
  const story = await ask(client, config.modelId, backoff, "day_story", storySchema(material), {
    task: STORY_TASK, ...shown,
  }, readStory, (value) => validateDayStory(value, material));

  const chosen = new Set(story.moments.map((moment) => moment.momentKey));
  const script = await ask(client, config.modelId, backoff, "episode_script", scriptSchema(material, story), {
    task: SCRIPT_TASK,
    world: shown.world,
    crew: shown.crew.map(({ key, name, profile, body }) => ({ key, name, profile, body })),
    members: shown.members.map(({ key, name }) => ({ key, name })),
    dayStory: story,
    // The Moments that carry the story in full, and the rest as one line each, for context only: a shot shows and cites
    // only what the chosen Moments hold. With no Moment chosen, the whole day is given in full.
    moments: chosen.size === 0 ? shown.moments : shown.moments.filter((moment) => chosen.has(moment.key)),
    otherMoments: shown.moments.filter((moment) => chosen.size > 0 && !chosen.has(moment.key)).map((moment) => ({
      key: moment.key, localTime: moment.localTime, digest: digestOf(moment),
    })),
    // For the settled and close shots: what the Day_Story's changed and open items cite from other moments, with those
    // moments' captures.
    forTheClose: shown.moments.filter((moment) => chosen.size > 0 && !chosen.has(moment.key)).flatMap((moment) => {
      const cited = new Set([...story.changed, ...story.open].flatMap((item) => item.cites));
      const lines = moment.lines.filter((line) => cited.has(line.key));
      const thoughts = moment.thoughts.filter((thought) => cited.has(thought.key));
      return cited.has(moment.key) || lines.length > 0 || thoughts.length > 0 || moment.captures.some((capture) => cited.has(capture.key))
        ? [{ key: moment.key, localTime: moment.localTime, captures: moment.captures, lines, thoughts }] : [];
    }),
    facts: shown.facts, beliefs: shown.beliefs, memories: shown.memories,
    previousEpisodes: shown.previousEpisodes,
  }, readScript, (value) => validateEpisodePlan({ ...value, story }, material, story));
  return { story, ...script };
}

type Client = NonNullable<WriterConfig["client"]>;

async function ask<T>(
  client: Client, modelId: string, backoff: number, name: string, schema: Record<string, unknown>, request: Record<string, unknown>,
  read: (raw: unknown) => T, check: (value: T) => string[],
): Promise<T> {
  let feedback: readonly string[] = [];
  let previous: string | null = null;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    // Asked again, the model sees its earlier answer and every problem found in it.
    const fix = feedback.length === 0 ? "" : `${previous === null ? "" : `\n\nYour previous answer was:\n${previous}`}`
      + `\n\nYour previous answer had these problems; fix all of them:\n- ${feedback.join("\n- ")}`;
    try {
      const response = await client.send(new ConverseCommand({
        modelId,
        system: [{ text: EPISODE_INSTRUCTIONS }],
        messages: [{ role: "user", content: [{ text: JSON.stringify(request) + fix }] }],
        inferenceConfig: { maxTokens: 8_000 },
        outputConfig: { textFormat: { type: "json_schema", structure: { jsonSchema: { name, description: `The ${name}`, schema: JSON.stringify(schema) } } } },
      }), { abortSignal: AbortSignal.timeout(WRITER_CALL_TIMEOUT_MS) });
      previous = answerText(response);
      const value = read(parseAnswer(response));
      const problems = check(value);
      if (problems.length === 0) return value;
      feedback = problems;
    } catch (error) {
      // A model error or an answer that cannot be read is asked once more, as a rejected one is; after a throttle, a little later.
      feedback = [error instanceof Error ? error.message : String(error)];
      if (attempt === 1 && isThrottle(error) && backoff > 0) await new Promise((resolve) => setTimeout(resolve, backoff));
    }
  }
  throw new EpisodePlanError(`The ${name.replace("_", " ")} failed twice: ${feedback.join(" ")}`, feedback);
}

function isThrottle(error: unknown): boolean {
  const name = (error as { name?: unknown }).name;
  return name === "ThrottlingException" || /throttl|too many requests|rate exceeded/iu.test(error instanceof Error ? error.message : String(error));
}

function answerText(response: unknown): string | null {
  const content = (response as { output?: { message?: { content?: Array<{ text?: string }> } } }).output?.message?.content ?? [];
  return content.find((block) => typeof block.text === "string" && block.text.trim())?.text ?? null;
}

function parseAnswer(response: unknown): unknown {
  const text = answerText(response);
  if (!text) throw new EpisodePlanError("The model returned no answer.");
  // Some models wrap the JSON in a Markdown code fence even when asked for JSON alone.
  const fenced = /^\s*```(?:json)?\s*\n([\s\S]*?)\n?```\s*$/u.exec(text);
  try {
    return JSON.parse(fenced?.[1] ?? text);
  } catch {
    throw new EpisodePlanError("The model's answer is not valid JSON.");
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown) => (typeof value === "string" ? value : "");
const strings = (value: unknown) => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);
const citedList = (value: unknown): Cited[] => (Array.isArray(value) ? value : []).flatMap((item) =>
  (isRecord(item) ? [{ text: text(item.text), cites: strings(item.cites) }] : []));

function readStory(raw: unknown): DayStory {
  if (!isRecord(raw)) throw new EpisodePlanError("The Day_Story is not an object.");
  const tone = raw.tone === "story" || raw.tone === "account" ? raw.tone : "other";
  return {
    throughline: text(raw.throughline),
    noThroughline: raw.noThroughline === true,
    moments: (Array.isArray(raw.moments) ? raw.moments : []).flatMap((item) =>
      (isRecord(item) ? [{ momentKey: text(item.momentKey), why: text(item.why), cites: strings(item.cites) }] : [])),
    centre: strings(raw.centre),
    changed: citedList(raw.changed),
    open: citedList(raw.open),
    tone,
  };
}

function readScript(raw: unknown): Omit<EpisodePlan, "story"> {
  if (!isRecord(raw)) throw new EpisodePlanError("The episode script is not an object.");
  return {
    title: text(raw.title),
    summary: text(raw.summary),
    openQuestions: citedList(raw.openQuestions),
    postCaption: text(raw.postCaption),
    hashtags: strings(raw.hashtags),
    shots: (Array.isArray(raw.shots) ? raw.shots : []).flatMap((item): Shot[] => (isRecord(item) ? [{
      part: text(item.part) as Part,
      captureKey: text(item.captureKey),
      speaker: text(item.speaker),
      kind: text(item.kind) as LineKind,
      line: text(item.line),
      sources: strings(item.sources),
      seconds: typeof item.seconds === "number" ? item.seconds : 0,
    }] : [])),
  };
}

/** One line about a Moment the story did not choose. */
function digestOf(moment: DayMaterial["moments"][number]): string {
  const first = moment.lines[0] ?? undefined;
  return [
    `${moment.began.kind === "told" ? "Began with a line" : moment.began.kind === "result" ? "Began with a result" : "Began with something sensed"}`,
    `${moment.thoughts.length} thoughts (${moment.thoughts.filter((thought) => !thought.spoke).length} unsaid), ${moment.lines.length} lines`,
    ...(moment.actions.length > 0 ? [`${moment.actions.length} action`] : []),
    ...(first === undefined ? [] : [`first: ${first.by.label}: ${first.text.slice(0, 120)}`]),
  ].join("; ");
}
