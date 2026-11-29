/**
 * Playing a scene: the in-memory World and the real Channel worker that scene-test.ts grades and episode-eval.ts records
 * days from. Moved here from scene-test.ts unchanged, so both play the same code path.
 */
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

import { BedrockChannelModel, mentionedMates, type ChannelModel, type Reflection, type ValidatorRescue } from "@dead-reckoning/application";
import type {
  ChannelCapability, ChannelMate, ChannelMessageRecord, ChannelObservation, ClaimedWork, MateThoughtRecord, NewMateThought, PendingWorkKind, TenantRepositories,
  TenantTransactionRunner, TriggerJudgementRecord, VerifiedPrincipalContext, WorldDecision, WorldFact,
} from "@dead-reckoning/postgres";
import { DECISION_HISTORY_GIVEN, DeviceActionError, FACT_HISTORY_GIVEN } from "@dead-reckoning/postgres";
import { ROOMBA_960_BOUNDED_MOVEMENT_POLICY, resolveMovementSettings } from "@dead-reckoning/domain";

import { channelWorkHandlers, postMemberMessage } from "../src/channel-work.js";
import { isGeminiModel, VertexChannelClient } from "../src/vertex-channel.js";
import { sceneAction } from "./scene-actions.js";
import { createSceneActionLog, resultKind, sceneActionSummary, type SceneActionRecord } from "./scene-results.js";
import type { LearnedFact, ProposedAction, SettledAction } from "./scene-demo-checks.js";

/**
 * Gemini as the server asks it, signed in with the developer's own gcloud login. A token is kept
 * for ten minutes: gcloud can hand out one that is close to expiring, and a long run outlives it.
 */
export function geminiClient(): VertexChannelClient {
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

export type MateConfig = { name: string; device: string | null; identitySummary?: string; traits?: string[]; recurringConcerns?: string[];
  establishedFacts?: string[]; voice?: string; lens?: string; sampleLines?: string[] };
export type WorldConfig = { name: string; description: string; timeZone?: string;
  /** actsOnItsOwn: the World is live, so a tested action runs with nobody approving it (A Mate knows its Body's looks-for-itself scene). */
  director: { scenario: string; heartbeatMinutes?: number; moveBudget?: number; actsOnItsOwn?: boolean };
  mates: MateConfig[] };
export type Step = { title: string; at: string; quiet?: boolean; say?: string; heartbeat?: boolean;
  /** A JPEG the member shows in the Channel with this step's words, or alone (People in the Channel). */
  show?: string;
  /** For the Judge: what a good answer to this step brings back from earlier steps. */
  expect?: string;
  sense?: { device: string; capability: string; summary?: string; value?: number; unit?: string; /** A JPEG its camera took. */ image?: string;
    /** What the device itself sent besides its summary, as it sent it (labels, values, codes). */
    reported?: Record<string, unknown>;
    /** More of the report's facts. A Look_Again names how its sequence ended and what the Body measured. */
    fact?: { terminalReason?: string; measured?: { distance: { value: number; unit: string }; turn: { value: number; unit: string } } } } };
export type Scene = { world: string | WorldConfig; kind: "story" | "watch"; bodies: Record<string, ChannelCapability[]>; steps: Step[];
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
export type DemoChecks = {
  asks?: { asker: string; sense: string };
  newMate?: string;
  correction?: { mate: string; capability: string; setting: string; sign: "positive" | "negative"; after: string };
};


export type Usage = { modelId: string; role: "mate" | "director" | "judge"; inputTokens: number | null; outputTokens: number | null; elapsedMs: number };

// ── Playing a scene ──────────────────────────────────────────────────────────

export type Played = {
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
  /** The in-memory World's rows, as the database would hold them at the end: every reading, the facts, the actions, the summary. */
  observations: ChannelObservation[];
  /** Every fact the World held during the scene, a retired or replaced one with when it stopped holding and what replaced it. */
  worldFacts: KeptFact[];
  actions: SceneActionRecord[];
  summary: { summary: string; throughSequence: number } | null;
};

/** A Mate's memories before the first step, in the shape they were stored before grounded memory, so they go through the same upgrade a live Mate's did. */
export function heldBefore(scene: Scene, mate: string): Record<string, unknown> {
  const memories = scene.continuity?.[mate]?.memories ?? [];
  const start = Date.parse(scene.steps[0]?.at ?? "2026-11-14T06:00:00Z");
  return memories.length === 0 ? {} : {
    memories: memories.map((text, index) => ({
      id: `held-${index}`, title: text.slice(0, 80), recollection: [{ text, label: "character_interpretation", citations: [] }],
      createdAt: new Date(start - (memories.length - index) * 60_000).toISOString(),
    })),
  };
}

/** A World fact as the database keeps it: retired with a time, never removed; one that replaced another names it. */
export type KeptFact = WorldFact & Readonly<{ retiredAt: string | null; replaces: string | null }>;

/** The models a playthrough asks, and the Bedrock region. */
export type PlayModels = Readonly<{ mate: string; director: string; region: string }>;

/**
 * Plays a scene through the real Channel worker against an in-memory World. `loaded` plays a scene already read (an
 * Episode_Eval overlay, for one); otherwise the file is read.
 */
export async function play(file: string, models: PlayModels, loaded?: Scene): Promise<Played> {
  const scene = loaded ?? JSON.parse(readFileSync(file, "utf8")) as Scene;
  const { mate: mateModel, director: directorModel, region: REGION } = models;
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
  const judgements = new Map<string, TriggerJudgementRecord>();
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
  // Every fact, retired ones too, as the database keeps them; the Channel is given only `worldFacts`, the ones still held.
  const keptFacts: KeptFact[] = [];
  const retire = (id: string) => {
    const at = keptFacts.findIndex((fact) => fact.id === id);
    if (at >= 0) keptFacts[at] = { ...keptFacts[at]!, retiredAt: now() };
  };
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
      // What was last judged of each State, as the device's row holds it: a later reading replaces it, an earlier one does not.
      takeTriggerJudgement: async (_env: string, providerId: string, capability: string) => judgements.get(`${providerId} ${capability}`) ?? null,
      recordTriggerJudgement: async (_env: string, providerId: string, capability: string, judgement: TriggerJudgementRecord) => {
        const held = judgements.get(`${providerId} ${capability}`);
        if (held === undefined || Date.parse(judgement.at) > Date.parse(held.at)) judgements.set(`${providerId} ${capability}`, judgement);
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
        keptFacts.push({ ...worldFacts.at(-1)!, retiredAt: null, replaces: null });
        return [];
      },
      // As the database does: the replaced fact is retired and the new one carries its chain.
      replaceWorldFact: async (_env: string, replacedId: string, fact: { statement: string; sources: unknown[]; importance?: number }) => {
        const at = worldFacts.findIndex((held) => held.id === replacedId);
        if (at < 0) return false;
        const [replaced] = worldFacts.splice(at, 1);
        retire(replacedId);
        worldFacts.push({ id: `fact-${++factCount}`, statement: fact.statement, sources: fact.sources, establishedAt: now(),
          importance: fact.importance ?? 3, changes: replaced!.changes + 1, firstAt: replaced!.firstAt,
          history: [{ statement: replaced!.statement, establishedAt: replaced!.establishedAt, retiredAt: now() }, ...replaced!.history].slice(0, FACT_HISTORY_GIVEN) });
        keptFacts.push({ ...worldFacts.at(-1)!, retiredAt: null, replaces: replacedId });
        return true;
      },
      retireWorldFact: async (_env: string, id: string) => {
        const at = worldFacts.findIndex((fact) => fact.id === id);
        if (at >= 0) {
          worldFacts.splice(at, 1);
          retire(id);
        }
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
      // A move is kept only as a card and a proposal line, never as an action, so a recorded day has no movement actions.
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
      settleOutcome: async (actionId: string, classification: { outcome: SettledAction["outcome"]; reason?: string }) => {
        const action = actions.actions.find((item) => item.id === actionId);
        if (action !== undefined) settled.push({ actionId, mateId: action.mateId, outcome: classification.outcome, afterSequence: messages.length,
          ...(typeof classification.reason === "string" && classification.reason.trim() !== "" ? { reason: classification.reason } : {}) });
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
        message?: string | null, askedInLine?: string | null, options: { forItself?: boolean } = {}) => {
        const body = crew().find((mate) => mate.id === mateId)?.body;
        const providerId = body?.providerId;
        if (actions.newestOpen(providerId ?? "") !== undefined) {
          refused.push(`${mates.get(mateId)?.name} asked for ${action} again while one was waiting`);
          throw new DeviceActionError("busy", "The device already has an action waiting or running.");
        }
        const stored = sceneAction(action, body?.capabilities.find((capability) => capability.name === action), requested);
        const id = `action-${proposals.length + 1}`;
        actions.add({ id, providerId: providerId ?? "", mateId, action, ...stored, entry: body?.capabilities.find((capability) => capability.name === action)?.action,
          purpose: reason, askedIn: null, proposedIn: message ?? null, askedInLine: askedInLine ?? null,
          createdAt: now(), finishedAt: null, resultObservationId: null, resultMediaIds: [],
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
    proposed: actions.actions.map((item) => ({ mateId: item.mateId, capability: item.action, command: item.command, at: item.createdAt })),
    observations: [...observations.values()], worldFacts: [...keptFacts], actions: [...actions.actions], summary };
}
