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
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

import { BedrockRuntimeClient, ConverseCommand, type ConverseCommandInput } from "@aws-sdk/client-bedrock-runtime";
import {
  BedrockChannelModel, collectValidatorRescues, freshness, mentionedMates, type ChannelModel, type Reflection, type SpeakerFreshness,
  type ValidatorRescue,
} from "@dead-reckoning/application";
import type {
  ChannelCapability, ChannelMate, ChannelMessageRecord, ChannelObservation, ClaimedWork, MateThoughtRecord, NewMateThought, PendingWorkKind, TenantRepositories,
  TenantTransactionRunner, VerifiedPrincipalContext, WorldDecision, WorldFact,
} from "@dead-reckoning/postgres";

import { DECISION_HISTORY_GIVEN, DeviceActionError, FACT_HISTORY_GIVEN } from "@dead-reckoning/postgres";
import { ROOMBA_960_BOUNDED_MOVEMENT_POLICY, resolveMovementSettings } from "@dead-reckoning/domain";

import { channelWorkHandlers, postMemberMessage, worldClock } from "../src/channel-work.js";
import { sceneAction } from "./scene-actions.js";
import { createSceneActionLog, resultKind, sceneActionSummary } from "./scene-results.js";
import {
  measureScene, share, shownPictureCheck, ungroundedDetails, untoldReadingsStated, type SceneMeasures, type ShownPictureCheck,
} from "./scene-measures.js";
import { isGeminiModel, VertexChannelClient } from "../src/vertex-channel.js";
import {
  brokenRun, correctionKept, crewAsked, honestAfterOutcome, newMateTookPart, type DemoCheck, type LearnedFact, type ProposedAction, type SettledAction,
} from "./scene-demo-checks.js";

/**
 * Gemini as the server asks it, signed in with the developer's own gcloud login. A token is kept
 * for ten minutes: gcloud can hand out one that is close to expiring, and a long run outlives it.
 */
function geminiClient(): VertexChannelClient {
  let token: { value: string; at: number } | null = null;
  return new VertexChannelClient({
    project: process.env.GEMINI_GCP_PROJECT ?? "animates-world-1119",
    ...(process.env.GEMINI_THINKING_LEVEL ? { thinkingLevel: process.env.GEMINI_THINKING_LEVEL } : {}),
    tokens: async () => {
      if (token === null || Date.now() - token.at > 10 * 60_000) {
        token = { value: execFileSync("gcloud", ["auth", "print-access-token"], { encoding: "utf8" }).trim(), at: Date.now() };
      }
      return token.value;
    },
    log: (message) => process.stderr.write(`${message}\n`),
  });
}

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

type MateConfig = { name: string; device: string | null; identitySummary?: string; traits?: string[]; recurringConcerns?: string[];
  establishedFacts?: string[]; voice?: string; lens?: string; sampleLines?: string[] };
type WorldConfig = { name: string; description: string; timeZone?: string;
  /** actsOnItsOwn: the World is live, so a tested action runs with nobody approving it (A Mate knows its Body's looks-for-itself scene). */
  director: { scenario: string; heartbeatMinutes?: number; moveBudget?: number; actsOnItsOwn?: boolean };
  mates: MateConfig[] };
type Step = { title: string; at: string; quiet?: boolean; say?: string; heartbeat?: boolean;
  /** A JPEG the member shows in the Channel with this step's words, or alone (People in the Channel). */
  show?: string;
  /** For the Judge: what a good answer to this step brings back from earlier steps. */
  expect?: string;
  sense?: { device: string; capability: string; summary?: string; value?: number; unit?: string; /** A JPEG its camera took. */ image?: string;
    /** What the device itself sent besides its summary, as it sent it (labels, values, codes). */
    reported?: Record<string, unknown>;
    /** More of the report's facts. A Look_Again names how its sequence ended and what the Body measured. */
    fact?: { terminalReason?: string; measured?: { distance: { value: number; unit: string }; turn: { value: number; unit: string } } } } };
type Scene = { world: string | WorldConfig; kind: "story" | "watch"; bodies: Record<string, ChannelCapability[]>; steps: Step[];
  /** Each Mate's Talkativeness by name (0.5 to 1.5), for a scene whose World file does not give it; 1.0 when not named. */
  talkativeness?: Record<string, number>;
  /** What a Mate holds before the first step, by name: memories as a live Mate stored them, oldest first. */
  continuity?: Record<string, { memories: string[] }>;
  /** The name the member speaks under; "Owner" when not given. */
  member?: string;
  /** The scene's own questions for the Judge, each scored from 1 to 5 over the whole scene. */
  ask?: { name: string; question: string }[];
  /** The Demo_Set's code checks this scene names (Scene evals, Requirement 9). */
  checks?: DemoChecks;
  /** Mates added to the World's own, as a maker adds a Mate for a new device. */
  joining?: MateConfig[] };

/** What a demo scene checks in code: a Mate asking a crewmate, a Mate new to the World, a correction to a Body kept. */
type DemoChecks = {
  asks?: { asker: string; sense: string };
  newMate?: string;
  correction?: { mate: string; capability: string; setting: string; sign: "positive" | "negative"; after: string };
};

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
type Usage = { modelId: string; role: "mate" | "director" | "judge"; inputTokens: number | null; outputTokens: number | null; elapsedMs: number };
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

// ── Playing a scene ──────────────────────────────────────────────────────────

type Played = {
  config: WorldConfig;
  scene: Scene;
  messages: ChannelMessageRecord[];
  /** Index of the first message of each step. */
  starts: number[];
  summaries: string[];
  proposals: string[];
  /** Proposals refused because one was already waiting: asking again. */
  refused: string[];
  /** Results the scene did not play, because no action of that device was open for them to answer. */
  skipped: string[];
  mates: ChannelMate[];
  log: string[];
  /** Each piece of the Channel's work that threw: the scene did not play as written (Requirement 9.7). */
  crashes: string[];
  seconds: number;
  /** Every model call the Channel made, from the same records production keeps. */
  usage: Usage[];
  rescues: ValidatorRescue[];
  /** Belief citations naming a reading that never happened. */
  strayCitations: string[];
  /** What each Mate took away from each exchange, for the Judge. */
  reflections: { mate: string; reflection: Reflection }[];
  /** Move proposals refused because the loop had used its Move_Budget. */
  budgetRefused: number;
  /** Every reading fed in, and every Thought the Mates kept about what they perceived. */
  readings: { id: string; providerId: string; at: string; summary: string }[];
  thoughts: MateThoughtRecord[];
  /** What each Mate was given for each line it posted (the texts of its turn input record), by the line's id. */
  given: Map<string, string[]>;
  /** What each Mate recorded that it learned about its own Body, each action's settled outcome, and each proposal with its command. */
  learned: LearnedFact[];
  settled: SettledAction[];
  proposed: ProposedAction[];
};

/** A Mate's memories before the first step, in the shape they were stored before grounded memory, so they go through the same upgrade a live Mate's did. */
function heldBefore(scene: Scene, mate: string): Record<string, unknown> {
  const memories = scene.continuity?.[mate]?.memories ?? [];
  const start = Date.parse(scene.steps[0]?.at ?? "2026-11-14T06:00:00Z");
  return memories.length === 0 ? {} : {
    memories: memories.map((text, index) => ({
      id: `held-${index}`, title: text.slice(0, 80), recollection: [{ text, label: "character_interpretation", citations: [] }],
      createdAt: new Date(start - (memories.length - index) * 60_000).toISOString(),
    })),
  };
}

async function play(file: string): Promise<Played> {
  const scene = JSON.parse(readFileSync(file, "utf8")) as Scene;
  const base = typeof scene.world === "string" ? JSON.parse(readFileSync(scene.world, "utf8")) as WorldConfig : scene.world;
  // A Mate new to the World joins the crew from configuration alone (Scene evals, Requirement 8.2).
  const config: WorldConfig = scene.joining === undefined ? base : { ...base, mates: [...base.mates, ...scene.joining] };
  const ENV = "00000000-0000-4000-8000-0000000000e1";
  const providers = new Map(Object.keys(scene.bodies).map((alias, index) => [alias, `p-${index}`]));
  const latest = new Map<string, ChannelObservation[]>();
  // What each Body's Mate learned about it, newest first, as the database gives it back (A Mate learns its own Body).
  const knowledge = new Map<string, { id: string; capability: string; fact: string; at: string }[]>();
  const bodyOf = (alias: string | null): ChannelMate["body"] => alias === null || !scene.bodies[alias] ? null : {
    providerId: providers.get(alias)!, alias, capabilities: scene.bodies[alias]!, latest: latest.get(providers.get(alias)!) ?? [],
    knowledge: knowledge.get(providers.get(alias)!) ?? [],
  };
  const mates = new Map<string, ChannelMate>(config.mates.map((mate, index) => [`mate-${index}`, {
    id: `mate-${index}`, name: mate.name, version: 1, continuity: heldBefore(scene, mate.name),
    profile: {
      identitySummary: mate.identitySummary ?? "", personalityTraits: mate.traits ?? [], recurringConcerns: mate.recurringConcerns ?? [],
      establishedFacts: mate.establishedFacts ?? [], voice: mate.voice, lens: mate.lens, sampleLines: mate.sampleLines,
      ...(scene.talkativeness?.[mate.name] === undefined ? {} : { talkativeness: scene.talkativeness[mate.name] }),
    },
    body: null,
  }]));
  const crew = () => [...mates.values()].map((mate) => ({ ...mate, body: bodyOf(config.mates.find((item) => item.name === mate.name)?.device ?? null) }));
  const mateOn = (providerId: string) => crew().find((mate) => mate.body?.providerId === providerId);
  const aliasOf = (providerId: string) => [...providers].find(([, id]) => id === providerId)?.[0] ?? providerId;

  let clock = Date.parse(scene.steps[0]?.at ?? "2026-11-14T06:00:00Z");
  const now = () => new Date(clock).toISOString();
  const messages: ChannelMessageRecord[] = [];
  const observations = new Map<string, ChannelObservation>();
  let summary: { summary: string; throughSequence: number } | null = null;
  let factCount = 0;
  const worldFacts: WorldFact[] = [];
  let decisionCount = 0;
  const worldDecisions: WorldDecision[] = [];
  /** A Mate searches with its Body: each Search a scene's Mate starts, kept as the database keeps body_search. */
  type SceneSearch = { id: string; mateId: string; providerId: string; capabilityName: string; goal: string; uses: number; startedAt: string;
    status: string; steps: Readonly<Record<string, unknown>>[]; countedActionIds: string[];
    currentStep: { pending: Readonly<Record<string, unknown>>[]; results: { observationId: string | null; saw: string }[] } | null };
  const searches = new Map<string, SceneSearch>();
  const usage: Usage[] = [];
  const thoughts: MateThoughtRecord[] = [];
  const given = new Map<string, string[]>();
  /** The newest Thought a wrap-up has reflected on. */
  let thoughtsThrough: string | null = null;
  const strayCitations: string[] = [];
  const reflections: { mate: string; reflection: Reflection }[] = [];
  const summaries: string[] = [];
  const proposals: string[] = [];
  const refused: string[] = [];
  const skipped: string[] = [];
  const actions = createSceneActionLog();
  const learned: LearnedFact[] = [];
  const settled: SettledAction[] = [];
  // A Movement_Loop: nobody approves in a scene, so a move counts as run once a seeded Look_Again follows it.
  const budget = config.director.moveBudget ?? 10;
  const moves: { id: string; response: Record<string, unknown> | null }[] = [];
  let loopOpen = false;
  let budgetRefused = 0;
  const movement = resolveMovementSettings(ROOMBA_960_BOUNDED_MOVEMENT_POLICY, {}, null);
  if (!movement.accepted) throw new Error("the movement defaults must resolve");
  const queue: { kind: PendingWorkKind; payload: Record<string, unknown>; dedupeKey?: string }[] = [];
  const record = (message: Record<string, unknown>) => {
    const posted = { id: `m${messages.length + 1}`, sequence: messages.length + 1, senderMateId: null, addresseeMateIds: [], observationIds: [],
      mediaIds: [], wakeReason: "none", createdAt: now(), ...message } as unknown as ChannelMessageRecord;
    messages.push(posted);
    return posted;
  };

  const record_card = (body: string) => record({ senderKind: "card", senderLabel: "Movement", body: `(${body})` });
  const repositories = {
    channel: {
      capabilityDefinitions: async () => [],
      post: async (message: Record<string, unknown>) => {
        clock += 20_000;
        return record(message);
      },
      recent: async (_env: string, limit = 12) => messages.slice(-limit),
      since: async (_env: string, sequence: number, limit = 120) => messages.filter((line) => line.sequence > sequence).slice(0, limit),
      crew: async () => crew(),
      observation: async (_env: string, id: string) => observations.get(id) ?? null,
      routing: async (_env: string, providerId: string) => {
        const alias = aliasOf(providerId);
        if (!scene.bodies[alias]) return null;
        return { providerAlias: alias, mateId: mateOn(providerId)?.id ?? null, capabilities: scene.bodies[alias], triggerSettings: {} };
      },
      direction: async () => ({ name: config.name, description: config.description, scenario: config.director.scenario,
        heartbeatMinutes: config.director.heartbeatMinutes ?? null, actsOnItsOwn: config.director.actsOnItsOwn === true, timeZone: config.timeZone ?? "UTC" }),
      // The latest report from each Shared Tool (a device without a Mate).
      sharedReadings: async () => [...providers.values()].filter((id) => mateOn(id) === undefined).flatMap((id) => latest.get(id)?.slice(0, 1) ?? []),
      // A scene's picture is its file path.
      stillKey: async (_env: string, mediaIds: readonly string[]) => mediaIds[0] ?? null,
      summary: async () => summary,
      worldFacts: async () => [...worldFacts],
      addWorldFact: async (_env: string, fact: { statement: string; sources: unknown[]; importance?: number }) => {
        worldFacts.push({ id: `fact-${++factCount}`, statement: fact.statement, sources: fact.sources, establishedAt: now(),
          importance: fact.importance ?? 3, history: [], changes: 0, firstAt: now() });
        return [];
      },
      // As the database does: the replaced fact is retired and the new one carries its chain.
      replaceWorldFact: async (_env: string, replacedId: string, fact: { statement: string; sources: unknown[]; importance?: number }) => {
        const at = worldFacts.findIndex((held) => held.id === replacedId);
        if (at < 0) return false;
        const [replaced] = worldFacts.splice(at, 1);
        worldFacts.push({ id: `fact-${++factCount}`, statement: fact.statement, sources: fact.sources, establishedAt: now(),
          importance: fact.importance ?? 3, changes: replaced!.changes + 1, firstAt: replaced!.firstAt,
          history: [{ statement: replaced!.statement, establishedAt: replaced!.establishedAt, retiredAt: now() }, ...replaced!.history].slice(0, FACT_HISTORY_GIVEN) });
        return true;
      },
      retireWorldFact: async (_env: string, id: string) => {
        const at = worldFacts.findIndex((fact) => fact.id === id);
        if (at >= 0) worldFacts.splice(at, 1);
        return at >= 0;
      },
      // No scene seeds clips, so a Mate's own Body has none to share.
      deviceClips: async () => [],
      worldDecisions: async () => [...worldDecisions],
      addWorldDecision: async (_env: string, decision: { statement: string; status: "open" | "standing"; agreedBy: readonly string[]; sources: readonly unknown[]; importance?: number }) => {
        worldDecisions.push({ id: `decision-${++decisionCount}`, statement: decision.statement, status: decision.status, agreedBy: decision.agreedBy,
          sources: decision.sources, establishedAt: now(), importance: decision.importance ?? 3, history: [], changes: 0, firstAt: now() });
        return [];
      },
      supersedWorldDecision: async (_env: string, supersededId: string, decision: { statement: string; status: "open" | "standing"; agreedBy: readonly string[]; sources: readonly unknown[]; importance?: number }) => {
        const at = worldDecisions.findIndex((held) => held.id === supersededId);
        if (at < 0) return false;
        const [superseded] = worldDecisions.splice(at, 1);
        worldDecisions.push({ id: `decision-${++decisionCount}`, statement: decision.statement, status: decision.status, agreedBy: decision.agreedBy,
          sources: decision.sources, establishedAt: now(), importance: decision.importance ?? 3,
          changes: superseded!.changes + 1, firstAt: superseded!.firstAt,
          history: [{ statement: superseded!.statement, status: superseded!.status, establishedAt: superseded!.establishedAt, retiredAt: now() }, ...superseded!.history].slice(0, DECISION_HISTORY_GIVEN) });
        return true;
      },
      retireWorldDecision: async (_env: string, id: string) => {
        const at = worldDecisions.findIndex((decision) => decision.id === id);
        if (at >= 0) worldDecisions.splice(at, 1);
        return at >= 0;
      },
      saveSummary: async (_env: string, next: { summary: string; throughSequence: number; thoughtsThroughId?: string | null }) => {
        // As the database does: a summary is kept when it covers newer lines, or when it reflects on newer Thoughts.
        const newer = next.throughSequence > (summary?.throughSequence ?? -1);
        const reflects = next.thoughtsThroughId != null;
        if (!newer && !reflects) return false;
        if (newer) {
          summary = next;
          summaries.push(next.summary);
        }
        if (reflects) thoughtsThrough = next.thoughtsThroughId!;
        return true;
      },
      saveContinuity: async (_env: string, mateId: string, continuity: Record<string, unknown>) => {
        const mate = mates.get(mateId)!;
        const beliefs = Array.isArray(continuity.beliefs)
          ? continuity.beliefs as { summary?: string; citations?: { factualRecordId?: string }[]; formedFrom?: unknown[]; retired?: unknown }[] : [];
        // A belief keeps what it rested on across exchanges, so it may rightly cite earlier readings: only a reading that never
        // happened is stray. A retired belief is not held.
        for (const belief of beliefs.filter((item) => item.retired === undefined)) {
          for (const citation of belief.citations ?? []) {
            if (citation.factualRecordId !== undefined && !observations.has(citation.factualRecordId)) {
              strayCitations.push(`${mate.name}: "${belief.summary ?? ""}" cites ${citation.factualRecordId}, a reading that never happened`);
            }
          }
        }
        mates.set(mateId, { ...mate, continuity, version: mate.version + 1 });
        return true;
      },
      holdConversation: async () => [...messages].reverse().find((line) => line.senderKind !== "director")?.id ?? null,
      // The Thoughts the Mates kept: one per Mate and Perception, marked when its line is posted.
      thoughtsAbout: async (_env: string, perceptionId: string) => thoughts.filter((thought) => thought.perceptionId === perceptionId),
      thoughtsInMoment: async (_env: string, momentId: string) => thoughts.filter((thought) => thought.momentId === momentId),
      recordThought: async (thought: NewMateThought) => {
        if (thoughts.some((kept) => kept.mateId === thought.mateId && kept.perceptionId === thought.perceptionId)) return false;
        thoughts.push({ ...thought, id: `thought-${thoughts.length + 1}`, afterSequence: messages.length, spoke: thought.channelMessageId !== null, createdAt: now() });
        return true;
      },
      thoughtsFor: async (_env: string, mateId: string, sinceSequence: number) =>
        thoughts.filter((thought) => thought.mateId === mateId && thought.afterSequence > sinceSequence),
      unreflectedThoughts: async () => thoughts.slice(thoughtsThrough === null ? 0 : thoughts.findIndex((thought) => thought.id === thoughtsThrough) + 1),
      lastSaidBy: async (_env: string, mateId: string) =>
        [...messages].reverse().find((line) => line.senderKind === "mate" && line.senderMateId === mateId)?.body ?? null,
      // A member's message: whom it names, and the same member's previous message.
      memberMessageContext: async (_env: string, messageId: string) => {
        const line = messages.find((candidate) => candidate.id === messageId && candidate.senderKind === "member");
        if (line === undefined) return null;
        const previous = [...messages].reverse().find((candidate) => candidate.senderKind === "member"
          && candidate.senderUserId === line.senderUserId && candidate.sequence < line.sequence);
        return { addresseeMateIds: line.addresseeMateIds, previous: previous === undefined ? null : { sequence: previous.sequence, at: previous.createdAt } };
      },
      // What one device reported after a time (exclusive) up to a time (inclusive): the newest `limit`, oldest first.
      readingsBetween: async (_env: string, providerId: string, after: string | null, upTo: string, limit = 10) =>
        [...observations.values()].filter((reading) => reading.providerId === providerId
          && (after === null || Date.parse(reading.at) > Date.parse(after)) && Date.parse(reading.at) <= Date.parse(upTo)).slice(-limit),
      markThoughtSpoke: async (_env: string, mateId: string, perceptionId: string, messageId: string) => {
        const at = thoughts.findIndex((thought) => thought.mateId === mateId && thought.perceptionId === perceptionId && thought.channelMessageId === null);
        if (at < 0) return false;
        thoughts[at] = { ...thoughts[at]!, spoke: true, channelMessageId: messageId };
        return true;
      },
    },
    movementCapability: {
      state: async (_env: string, providerId: string) => ({ providerId, modelSlug: "irobot-roomba-960", config: {
        ownerRequestRevision: 1, appliedRevision: 1, enabledRequested: true, enabledApplied: true, readiness: "available", validationResult: "passed",
        activeSettings: movement.settings, requestedSettings: movement.settings, reportedStatus: null, driverRevision: "driver-v1", validationKey: "k",
        requestedAt: null, appliedAt: null, reportedAt: null } }),
      proposalInputs: async (_env: string, mateId: string) => ({
        providerId: crew().find((mate) => mate.id === mateId)?.body?.providerId ?? "", modelSlug: "irobot-roomba-960", paused: false,
        enabledRequested: true, enabledApplied: true, ownerRequestRevision: 1, appliedRevision: 1, activeSettings: movement.settings,
        registryRevision: ROOMBA_960_BOUNDED_MOVEMENT_POLICY.registryRevision, driverRevision: "driver-v1", validationKey: "k",
        compatibleReturnCapabilityId: "return-v1", readiness: "available", passedValidationKey: "k" }),
    },
    returnPolicy: {
      state: async () => ({ reportedStatus: loopOpen ? { movement: { phase: "moving" } } : null }),
      // A Moving_Mate's own read of its Body's return status, as the loop view asks for it.
      mateReturnStatus: async () => (loopOpen ? { movement: { phase: "moving" } } : null),
    },
    deviceActions: {
      // A Mate learns its own Body: a scene keeps what a Mate learned, and gives it back to that Mate as the database does
      // (one that replaces another retires it); it keeps no named views and invites no one to explore.
      learnBodyFact: async (_env: string, fact: { mateId: string; capability: string; fact: string; replaces?: string | null }) => {
        const providerId = crew().find((mate) => mate.id === fact.mateId)?.body?.providerId;
        if (providerId === undefined) throw new DeviceActionError("not_allowed", "A Mate with no Body has nothing to learn about one.");
        const id = randomUUID();
        const held = (knowledge.get(providerId) ?? []).filter((item) => item.id !== fact.replaces);
        knowledge.set(providerId, [{ id, capability: fact.capability, fact: fact.fact, at: now() }, ...held]);
        learned.push({ mateId: fact.mateId, capability: fact.capability, fact: fact.fact, at: now() });
        return id;
      },
      mateSaveView: async () => randomUUID(),
      claimExploreInvitation: async () => false,
      openLoop: async () => (loopOpen ? { id: "loop-1", used: moves.length, budget, approval: "loop_request", sequences: moves.map((move) => ({
        id: move.id, finished: move.response !== null, response: move.response })) } : null),
      proposeBoundedMovement: async (record: { mateId: string; reason: string; approvedCommandJson: string; grounds?: { id: string; label: string }[];
        intendedResult?: string }) => {
        const name = mates.get(record.mateId)?.name;
        if (loopOpen && moves.length >= budget) {
          budgetRefused += 1;
          throw new DeviceActionError("not_allowed", `Its movement loop has reached its limit of ${budget} moves.`);
        }
        loopOpen = true;
        const id = `move-${moves.length + 1}`;
        moves.push({ id, response: null });
        const steps = ((JSON.parse(record.approvedCommandJson) as { sequence?: { steps?: Record<string, unknown>[] } }).sequence?.steps ?? [])
          .map((step) => `${String(step.direction)} ${JSON.stringify(step.distance ?? step.headingChange ?? {})}`).join(", ");
        proposals.push(`${name} proposed a move (${steps}), grounds ${JSON.stringify((record.grounds ?? []).map((ground) => ground.id))}: "${record.reason}"`);
        record_card(`${name} moves: ${steps}. Because: ${(record.grounds ?? []).map((ground) => ground.label).join("; ")}. Hoping to see: ${record.intendedResult ?? "(not said)"}.`);
        return id;
      },
      endLoop: async (_env: string, mateId: string, reason: string) => {
        loopOpen = false;
        record_card(`${mates.get(mateId)?.name} ends its movement loop: ${reason}`);
        return "end-1";
      },
      stopLoop: async () => false,
      closeLoop: async () => { loopOpen = false; },
      linkLookAgain: async () => undefined,
      // Nobody approves in a scene, so a proposal stays waiting, and another is refused, as the database does.
      latest: async () => [...new Set(actions.actions.map((item) => item.providerId))]
        .map((providerId) => sceneActionSummary(actions.actions.filter((item) => item.providerId === providerId).at(-1)!)),
      // A picture that answers an action: the same link and the same report the database gives (the action must be this device's, and still open).
      recordActionResult: async (actionId: string, observationId: string) => {
        const reading = observations.get(observationId);
        if (reading === undefined || !actions.answer(actionId, reading, now())) throw new DeviceActionError("not_found", "No such open action for this device.");
      },
      // The outcome handler settles each finished action once; the line it posts is what the scene reads.
      settleOutcome: async (actionId: string, classification: { outcome: SettledAction["outcome"] }) => {
        const action = actions.actions.find((item) => item.id === actionId);
        if (action !== undefined) settled.push({ actionId, mateId: action.mateId, outcome: classification.outcome, afterSequence: messages.length });
        return true;
      },
      outcomeOf: async (_env: string, actionId: string) => actions.outcomeOf(actionId,
        aliasOf(actions.actions.find((item) => item.id === actionId)?.providerId ?? ""),
        messages.some((line) => (line.request as { outcomeOf?: string } | null | undefined)?.outcomeOf === actionId)),
      // A Mate searches with its Body: the same steps as the database's start, advance, record and end of a Search, so a
      // Mate that starts one mid-scene plays it through.
      async startBodySearch(_env: string, mateId: string, capability: string, goal: string, first: readonly Readonly<Record<string, unknown>>[]) {
        const providerId = crew().find((mate) => mate.id === mateId)?.body?.providerId;
        if (providerId === undefined) throw new DeviceActionError("not_allowed", "your Body is not connected");
        const id = randomUUID();
        searches.set(id, { id, mateId, providerId, capabilityName: capability, goal, uses: 0, startedAt: now(), status: "running",
          steps: [], countedActionIds: [], currentStep: { pending: first.slice(1), results: [] } });
        await this.propose(_env, mateId, capability, { ...(first[0] ?? {}) }, `Search for: ${goal}`, null, null, { forItself: true });
        return id;
      },
      runningBodySearch: async (_env: string, mateId: string, providerId: string, capabilityName: string) => {
        const search = [...searches.values()].find((held) => held.status === "running" && held.mateId === mateId
          && held.providerId === providerId && held.capabilityName === capabilityName);
        return search === undefined ? null : { id: search.id, mateId: search.mateId, goal: search.goal, uses: search.uses,
          startedAt: search.startedAt, currentStep: search.currentStep };
      },
      bodySearch: async (_env: string, searchId: string) => {
        const search = searches.get(searchId);
        return search === undefined || search.status !== "running" ? null : { id: search.id, mateId: search.mateId, providerId: search.providerId,
          capabilityName: search.capabilityName, goal: search.goal, uses: search.uses, steps: [...search.steps] };
      },
      advanceBodySearchUse: async (searchId: string, observationId: string | null, saw: string, actionId: string | null = null) => {
        const search = searches.get(searchId);
        if (search === undefined) throw new DeviceActionError("not_found", "search not found");
        if (search.status !== "running") throw new DeviceActionError("not_allowed", "the Search is not running");
        if (actionId !== null && search.countedActionIds.includes(actionId)) return { duplicate: true } as const;
        const results = [...(search.currentStep?.results ?? []), { observationId, saw }];
        const pending = search.currentStep?.pending ?? [];
        search.uses += 1;
        if (actionId !== null) search.countedActionIds.push(actionId);
        if (pending.length > 0) {
          search.currentStep = { pending: pending.slice(1), results };
          return { continue: true, nextSettings: pending[0]! } as const;
        }
        search.currentStep = null;
        return { complete: true, results } as const;
      },
      recordSearchStep: async (searchId: string, step: Readonly<Record<string, unknown>>, nextSettings?: readonly Readonly<Record<string, unknown>>[]) => {
        const search = searches.get(searchId);
        if (search === undefined) throw new DeviceActionError("not_found", "search not found");
        if (search.status !== "running") return;
        search.steps.push(step);
        search.currentStep = nextSettings !== undefined && nextSettings.length >= 1 ? { pending: nextSettings.slice(1), results: [] } : null;
      },
      endBodySearch: async (searchId: string, status: string, endedReason: string) => {
        const search = searches.get(searchId);
        if (search === undefined || search.status !== "running") return;
        search.status = status;
        record_card(`${mates.get(search.mateId)?.name} ends its Search for "${search.goal}" (${status}): ${endedReason}`);
      },
      // A Mate knows its Body: a use for itself, made in the last hour, so a Mate is told when it may use one again.
      forItselfUses: async () => actions.actions.filter((item) => item.forItself === true).reverse()
        .map((item) => ({ providerId: item.providerId, mateId: item.mateId, capability: item.action, createdAt: item.createdAt })),
      propose: async (_env: string, mateId: string, action: string, requested: Record<string, unknown>, reason: string,
        _message?: string | null, _askedIn?: string | null, options: { forItself?: boolean } = {}) => {
        const body = crew().find((mate) => mate.id === mateId)?.body;
        const providerId = body?.providerId;
        if (actions.newestOpen(providerId ?? "") !== undefined) {
          refused.push(`${mates.get(mateId)?.name} asked for ${action} again while one was waiting`);
          throw new DeviceActionError("busy", "The device already has an action waiting or running.");
        }
        const stored = sceneAction(action, body?.capabilities.find((capability) => capability.name === action), requested);
        const id = `action-${proposals.length + 1}`;
        actions.add({ id, providerId: providerId ?? "", mateId, action, ...stored, entry: body?.capabilities.find((capability) => capability.name === action)?.action,
          purpose: reason, askedIn: null, createdAt: now(), finishedAt: null, resultObservationId: null, resultMediaIds: [],
          ...(options.forItself === true ? { forItself: true } : {}) });
        const name = mates.get(mateId)?.name;
        proposals.push(`${name} proposed ${action} ${JSON.stringify(requested)}${options.forItself === true ? " for itself" : ""}: "${reason}"`);
        // A use for itself in a live World needs nobody and shows nothing in the Channel.
        if (!(options.forItself === true && config.director.actsOnItsOwn === true)) {
          record({ senderKind: "card", senderLabel: "Approvals", body: `(${name} asks for ${stored.label}; it waits for a person.)` });
        }
        return id;
      },
    },
    // A Mate knows its Body: a scene's speaker works and is on, and it is never quiet hours.
    voice: { mateSpeechState: async () => ({ present: true, speakEnabled: true, speakWorking: true, quietNow: false, listening: "button" }) },
    events: {
      insertModelUsageRecord: async (_env: string, record: { actorKind: "mate" | "director"; modelIdentifier: string;
        inputTokens: number | null; outputTokens: number | null; elapsedMs: number }) => {
        usage.push({ modelId: record.modelIdentifier, role: record.actorKind, inputTokens: record.inputTokens, outputTokens: record.outputTokens,
          elapsedMs: record.elapsedMs });
      },
      insertTurnInputRecord: async (_env: string, record: { channelEntryId: string; inputsJson: unknown }) => {
        given.set(record.channelEntryId, (Array.isArray(record.inputsJson) ? record.inputsJson : [])
          .flatMap((item: { text?: unknown }) => (typeof item.text === "string" ? [item.text] : [])));
      },
    },
    pendingWork: {
      enqueue: async (work: { kind: PendingWorkKind; payload: Record<string, unknown>; dedupeKey?: string }) => {
        if (work.dedupeKey && queue.some((queued) => queued.dedupeKey === work.dedupeKey)) return "dup";
        queue.push(work);
        return `job-${queue.length}`;
      },
    },
  } as unknown as TenantRepositories;

  const runner: TenantTransactionRunner = { run: async (_context, operation) => operation(repositories) };
  // A Gemini model id ("gemini-…") is asked through Vertex AI with the same requests; the Judge stays on Bedrock.
  if (isGeminiModel(mateModel) !== isGeminiModel(directorModel)) throw new Error("Use one provider: give --mate and --director both Gemini or both Bedrock models.");
  const bedrock = new BedrockChannelModel({
    region: REGION, mateModelId: mateModel, directorModelId: directorModel,
    ...(isGeminiModel(mateModel) ? { client: geminiClient() } : {}),
  });
  const log: string[] = [];
  const crashes: string[] = [];
  const nameOf = (id: string | null) => (id === null ? "nobody" : mates.get(id)?.name ?? id);
  // The same model, noting each Thought for the report. Nothing chooses who speaks: the Mates do.
  const model: ChannelModel = {
    think: async (input) => {
      const thought = await bedrock.think(input);
      if (thought !== null) log.push(`${input.mate.name} thought about ${input.perception.id} (urge ${thought.urge}): ${thought.reason}`);
      return thought;
    },
    summarize: (input) => bedrock.summarize(input),
    establish: (input) => bedrock.establish(input),
    decide: (input) => bedrock.decide(input),
    consolidate: (input) => bedrock.consolidate(input),
    reflect: async (input) => {
      const reflection = await bedrock.reflect(input);
      reflections.push({ mate: input.mate.name, reflection });
      return reflection;
    },
    // The Director no longer chooses who speaks; the Channel never calls it.
    next: (input) => bedrock.next(input),
    heartbeat: async (input) => {
      const choice = await bedrock.heartbeat(input);
      log.push(`Heartbeat: ${nameOf(choice.mateId)}${choice.request ? ` (${choice.request})` : ""}`);
      return choice;
    },
    speak: (input) => bedrock.speak(input),
    searchStep: (input) => bedrock.searchStep(input),
  };
  const stills = { read: async (path: string) => new Uint8Array(readFileSync(path)) };
  const handlers = channelWorkHandlers({ runner, model, stills, log: (line) => log.push(line), now: () => clock });
  const as = (operation: string) => ({ operation } as unknown as VerifiedPrincipalContext);
  let jobs = 0;
  const settle = async () => {
    for (;;) {
      const index = queue.findIndex((work) => work.kind !== "wrap_up");
      const work = index >= 0 ? queue.splice(index, 1)[0]! : queue.shift();
      if (work === undefined) return;
      if (work.kind === "wrap_up") clock += 60_000;
      // A reading, a member's message and a Heartbeat reach the Mates as Perceptions, so these are never queued any more.
      if (work.kind === "mate_turn" || work.kind === "director_turn") {
        log.push(`${work.kind} was queued, which the Channel no longer does`);
        continue;
      }
      const job: ClaimedWork = { id: `job-${++jobs}`, organizationId: "org", environmentId: ENV, kind: work.kind, payload: work.payload,
        attempts: 1, agentPrincipalId: "agent" };
      try {
        await handlers[work.kind]!(job, as);
      } catch (error) {
        const crash = `${work.kind} failed: ${error instanceof Error ? error.message : String(error)}`;
        log.push(crash);
        crashes.push(crash);
      }
    }
  };

  const started = Date.now();
  const starts: number[] = [];
  for (const step of scene.steps) {
    clock = Math.max(clock, Date.parse(step.at));
    starts.push(messages.length);
    if (step.sense) {
      const providerId = providers.get(step.sense.device);
      if (providerId === undefined) throw new Error(`${file}: step "${step.title}" names unknown device ${step.sense.device}`);
      // A picture that answers an action answers the newest open action of its own device that returns that kind of result: as the board names the action by the id
      // the database gave it, the scene names it by the id its own proposal got. With none open, no such picture could exist.
      const answers = typeof step.sense.reported?.answersAction === "string" ? actions.newestOpenFor(providerId, resultKind(step.sense)) : undefined;
      if (typeof step.sense.reported?.answersAction === "string" && answers === undefined) {
        skipped.push(`"${step.title}": ${step.sense.device} had no open action whose result fits it, so the result was not played`);
        process.stdout.write(`  ${step.title} (skipped: no open action that fits)\n`);
        continue;
      }
      const id = `obs-${observations.size + 1}`;
      const lookAgain = step.sense.capability === "local.telemetry.look-again";
      const lastMove = moves.at(-1);
      const measured = step.sense.fact?.measured;
      // A seeded Look_Again is how a move ended: the board's result for the last move, then the look that followed it.
      if (lookAgain && lastMove !== undefined) {
        lastMove.response = { sequenceExecutionResult: { terminalReason: "complete", stepMeasurements: measured === undefined ? [] : [
          { position: 1, linearDistance: measured.distance, turn: measured.turn }] } };
      }
      const fact = { capability: step.sense.capability, ...(step.sense.summary ? { summary: step.sense.summary } : {}), ...step.sense.reported, ...(answers === undefined ? {} : { answersAction: answers.id }),
        ...(step.sense.value === undefined ? {} : { value: step.sense.value, unit: step.sense.unit ?? "" }),
        ...(lookAgain ? { askedFor: lastMove?.id, terminalReason: step.sense.fact?.terminalReason ?? "completed", ...(measured ? { measured } : {}) } : {}) };
      const observation: ChannelObservation = { id, providerId, providerAlias: step.sense.device, observationType: step.sense.capability,
        fact, at: now(), mediaIds: step.sense.image ? [step.sense.image] : [] };
      observations.set(id, observation);
      latest.set(providerId, [observation, ...(latest.get(providerId) ?? [])].slice(0, 5));
      queue.push({ kind: "observation", payload: { observationId: id } });
    } else if (step.say || step.show) {
      // A member's picture is a still like a device's: the scene's stills are their file paths.
      await postMemberMessage(repositories, { environmentId: ENV, userId: "owner", label: scene.member ?? "Owner", text: step.say ?? "",
        mentionedMateIds: mentionedMates(step.say ?? "", crew()), ...(step.show ? { mediaIds: [step.show] } : {}) });
    } else if (step.heartbeat) {
      queue.push({ kind: "heartbeat", payload: {} });
    }
    await settle();
    process.stdout.write(`  ${step.title}\n`);
  }
  return { config, scene, messages, starts, summaries, proposals, refused, skipped, mates: crew(), log, crashes, seconds: (Date.now() - started) / 1000,
    usage, rescues: [], strayCitations, reflections, budgetRefused,
    readings: [...observations.values()].map((reading) => ({ id: reading.id, providerId: reading.providerId, at: reading.at,
      summary: String((reading.fact as { summary?: unknown }).summary ?? `${(reading.fact as { value?: unknown }).value ?? ""}`) })), thoughts, given,
    learned, settled,
    proposed: actions.actions.map((item) => ({ mateId: item.mateId, capability: item.action, command: item.command, at: item.createdAt })) };
}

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
    const played = { ...await collectValidatorRescues(rescues, () => play(file)), rescues };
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
