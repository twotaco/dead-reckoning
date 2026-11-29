import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { ACTIVE_MEMORIES_MAX, collectValidatorRescues, DECISION_HISTORY_GIVEN as MEMORY_DECISION_HISTORY_GIVEN, FACT_HISTORY_GIVEN as MEMORY_FACT_HISTORY_GIVEN, mateSystem, mateTurnSchema, MOMENT_CAP, noteModelUsage, stampBeliefs, THINK_SYSTEM, thinkSchema } from "@dead-reckoning/application";
import fc from "fast-check";
import type {
  ChannelModel, Consolidation, ConsolidationInput, DecideInput, Decided, DirectorChoice, EstablishInput, Established, DirectorInput, MateThought, MateTurn, MateTurnInput, Reflection, ReflectionInput, SearchStepInput, SearchStepResult, SpeechService, SummaryInput, ThoughtInput, ValidatorRescue,
} from "@dead-reckoning/application";
import { DEVICE_TIME_UNKNOWN, ROOMBA_960_BOUNDED_MOVEMENT_POLICY, resolveMovementSettings } from "@dead-reckoning/domain";
import { DECISION_HISTORY_GIVEN, DeviceActionError, FACT_HISTORY_GIVEN, VoiceError } from "@dead-reckoning/postgres";
import type {
  ChannelMate,
  ChannelObservation,
  ClaimedWork,
  DeviceClip,
  TenantRepositories,
  TenantTransactionRunner,
  TriggerJudgementRecord,
} from "@dead-reckoning/postgres";
import { describe, expect, it, vi } from "vitest";

import { channelEntry } from "./animates-world.js";
import { agoText, cardText, channelWorkHandlers, crewMember, deviceOutput, exploreInvitation, heardSummary, KEEP_MOVING_REQUEST, LATEST_EVENT_MINUTES, latestOf, worldClock } from "./channel-work.js";
import { SILENT_SPEAKER_MARK } from "@dead-reckoning/application";

import { measureScene } from "../scripts/scene-measures.js";
import { citedObservations, platformPerceptionId } from "./perceptions.js";

const ENV = "f6f357b8-490c-437a-83ea-f0fb88a421de";
const as = (operation: string) => ({
  principalId: "agent", principalType: "background_agent" as const, organizationId: "org", environmentIds: [ENV], operation,
});

/** The Roomba's run, as the registry gives it. */
const RUN_ENTRY = {
  label: "a {seconds}-second run, then back to the dock",
  does: "Starts cleaning, stops after the number of seconds, then goes back to the dock.",
  do: "bounded-run",
  settings: { seconds: { type: "number" as const, label: "How long", unit: "seconds", min: 10, max: 120, step: 1, default: 45 } },
  returns: "path" as const,
  within: 240,
};

const roomba = {
  providerId: "p-roomba", alias: "Moulder's chassis",
  capabilities: [
    { name: "local.telemetry.robot-state", kind: "read", summary: "Battery and mission state.", status: "unverified" as const, trigger: { kind: "event" } },
    { name: "local.action.bounded-start-stop", kind: "physical_action", summary: "Start, then stop.", status: "unverified" as const, action: RUN_ENTRY },
  ],
  latest: [],
};
const camera = {
  providerId: "p-cam", alias: "Deck cam",
  capabilities: [{ name: "onvif.event-observation", kind: "read", summary: "Motion events.", status: "available" as const, trigger: { kind: "event" } }],
  latest: [] as ChannelObservation[],
};
const crew: ChannelMate[] = [
  { id: "moulder", name: "Moulder", profile: { identitySummary: "Suspicious.", personalityTraits: ["dramatic"] }, continuity: {}, version: 1, body: roomba },
  { id: "deep-focus", name: "Deep Focus", profile: {
    identitySummary: "Terse informant.", voice: "Clipped log entries.", lens: "The world is a frame.", sampleLines: ["I record. I don't explain."],
  }, continuity: {}, version: 1, body: camera },
  { id: "scullery", name: "Scullery", profile: { identitySummary: "Skeptic." }, continuity: {}, version: 1, body: null },
];
const motion: ChannelObservation = {
  id: "obs-motion", providerId: "p-cam", providerAlias: "Deck cam", observationType: "onvif.event-observation",
  fact: { capability: "onvif.event-observation", summary: "Motion on the east rail." }, at: "2026-11-07T02:14:00.000Z", mediaIds: ["media-1"],
};
const damp: ChannelObservation = {
  id: "obs-damp", providerId: "p-humidity", providerAlias: "Humidity sensor", observationType: "reading",
  fact: { capability: "tuya.reading.humidity", value: 86, unit: "%" }, at: "2026-11-07T03:00:00.000Z", mediaIds: [],
};

function harness(options: Readonly<{
  scenario?: string;
  observations?: ChannelObservation[];
  /** True: the database says the device is busy. A sentence: it refuses the proposal's settings with that sentence. */
  refuseProposal?: boolean | string;
  /** The newest message under the conversation hold. */
  newest?: string;
  summary?: { summary: string; throughSequence: number } | null;
  since?: Record<string, unknown>[];
  recentAt?: string;
  actions?: Record<string, unknown>[];
  /** Extra recent lines, after the two every scene has. */
  recent?: Record<string, unknown>[];
  /** Facts the World already holds. */
  facts?: { id: string; statement: string; sources: unknown[]; establishedAt: string; importance?: number; history?: unknown[]; changes?: number; firstAt?: string }[];
  /** Decisions the World already holds. */
  decisions?: { id: string; statement: string; status: "open" | "standing"; agreedBy: string[]; sources: unknown[]; establishedAt: string; importance?: number; history?: unknown[]; changes?: number; firstAt?: string }[];
  /** What saving a Mate's continuity answers, in turn; true once these run out. */
  saves?: boolean[];
  /** Saving a continuity changes the Mate the next read sees, as the database does. */
  persistSaves?: boolean;
  /** The clock, in milliseconds, when a test needs it to move. */
  now?: () => number;
  /** A different cast, for a Moving_Mate. */
  crew?: ChannelMate[];
  /** Thoughts already saved, as a retried job finds them. */
  thoughts?: Record<string, unknown>[];
  /** The owner's trigger settings for the Roomba. */
  roombaTriggers?: Record<string, { enabled?: boolean }>;
  /** Every reading any device reported, for what a Mate perceived since a member's previous line. */
  readings?: ChannelObservation[];
  /** Camera detections with clips: the clips each device recorded, newest first. */
  clips?: (DeviceClip & { providerId: string })[];
  /** Whom a member's message names, and where their previous message stands. */
  memberContext?: { addresseeMateIds: string[]; previous: { sequence: number; at: string } | null };
  /** More of a repository than the defaults give, by name, for movement. */
  extra?: Record<string, Record<string, unknown>>;
  /** A board's voice: a stand-in speech service and audio store, so a line said aloud is made and queued. */
  voice?: boolean;
  /** More devices, by provider id, as routing gives them. */
  devices?: Record<string, { providerAlias: string; mateId: string | null; capabilities: unknown[]; triggerSettings?: Record<string, unknown> }>;
  /** What was last judged of each State, keyed "providerId capability", as the device's row holds it. */
  judgements?: Record<string, TriggerJudgementRecord>;
}> = {}) {
  const addedFacts: Record<string, unknown>[] = [];
  const retiredFacts: unknown[][] = [];
  const replacedFacts: unknown[][] = [];
  const addedDecisions: Record<string, unknown>[] = [];
  const retiredDecisions: unknown[][] = [];
  const supersededDecisions: unknown[][] = [];
  const posted: Record<string, unknown>[] = [];
  const summaries: unknown[] = [];
  const continuities: unknown[][] = [];
  const queued: Record<string, unknown>[] = [];
  const proposed: unknown[][] = [];
  const turnInputs: Record<string, unknown>[] = [];
  const usage: Record<string, unknown>[] = [];
  const thoughts: Record<string, unknown>[] = [...(options.thoughts ?? [])];
  let reflectedThoughts = 0;
  const observations = new Map((options.observations ?? [motion, damp]).map((item) => [item.id, item]));
  const judgements = new Map(Object.entries(options.judgements ?? {}));
  /** Each judgement taken, as "providerId capability". */
  const taken: string[] = [];
  const clock = options.now ?? Date.now;
  /** What the stand-in speech service, audio store and voice repository were asked. */
  const voiced = { synthesized: [] as string[], put: [] as string[], deleted: [] as string[], speech: [] as Record<string, unknown>[] };
  const repositories = {
    channel: {
      observation: async (_env: string, id: string) => observations.get(id) ?? null,
      routing: async (_env: string, providerId: string) => {
        const device = options.devices?.[providerId];
        if (device !== undefined) return { triggerSettings: {}, ...device };
        if (providerId === "p-cam") return { providerAlias: "Deck cam", mateId: "deep-focus", capabilities: camera.capabilities, triggerSettings: {} };
        if (providerId === "p-roomba") return { providerAlias: "Moulder's chassis", mateId: "moulder", capabilities: roomba.capabilities, triggerSettings: options.roombaTriggers ?? {} };
        if (providerId === "p-humidity") {
          return {
            providerAlias: "Humidity sensor", mateId: null, triggerSettings: {},
            capabilities: [{ name: "tuya.reading.humidity", kind: "read", summary: "Humidity.", trigger: { kind: "threshold", above: 80 } }],
          };
        }
        return null;
      },
      takeTriggerJudgement: async (_env: string, providerId: string, capability: string) => {
        taken.push(`${providerId} ${capability}`);
        return judgements.get(`${providerId} ${capability}`) ?? null;
      },
      // The database keeps a judgement only when its reading is later than the one it holds.
      recordTriggerJudgement: async (_env: string, providerId: string, capability: string, judgement: TriggerJudgementRecord) => {
        const held = judgements.get(`${providerId} ${capability}`);
        if (held === undefined || Date.parse(judgement.at) > Date.parse(held.at)) judgements.set(`${providerId} ${capability}`, judgement);
      },
      post: async (message: Record<string, unknown>) => {
        posted.push(message);
        return { id: `msg-${posted.length}`, createdAt: "2026-11-07T01:05:00.000Z", addresseeMateIds: [], ...message };
      },
      crew: async () => options.crew ?? crew,
      recent: async () => [
        { id: "l1", senderKind: "director", senderLabel: "Director", body: "Moulder: Look around.", createdAt: "2026-11-07T01:00:00.000Z" },
        { id: "l2", senderKind: "member", senderLabel: "Owner", body: "Anyone awake?", createdAt: options.recentAt ?? "2026-11-07T01:01:00.000Z" },
        ...(options.recent ?? []),
      ],
      summary: async () => options.summary ?? null,
      worldFacts: async () => options.facts ?? [],
      addWorldFact: async (_env: string, fact: Record<string, unknown>) => { addedFacts.push(fact); return []; },
      replaceWorldFact: async (_env: string, replacedId: string, fact: Record<string, unknown>) => { replacedFacts.push([replacedId, fact]); return true; },
      retireWorldFact: async (...args: unknown[]) => { retiredFacts.push(args); return true; },
      worldDecisions: async () => options.decisions ?? [],
      addWorldDecision: async (_env: string, decision: Record<string, unknown>) => { addedDecisions.push(decision); return []; },
      supersedWorldDecision: async (_env: string, supersededId: string, decision: Record<string, unknown>) => { supersededDecisions.push([supersededId, decision]); return true; },
      retireWorldDecision: async (...args: unknown[]) => { retiredDecisions.push(args); return true; },
      saveSummary: async (_env: string, summary: { thoughtsThroughId?: string | null }) => {
        summaries.push(summary);
        // The summary remembers how far the Thoughts were reflected on, as the database does.
        const through = summary.thoughtsThroughId == null ? -1 : thoughts.findIndex((thought) => thought.id === summary.thoughtsThroughId);
        if (through >= 0) reflectedThoughts = through + 1;
        return true;
      },
      since: async () => options.since ?? [],
      saveContinuity: async (...args: unknown[]) => {
        continuities.push(args);
        const saved = options.saves?.shift() ?? true;
        const at = crew.findIndex((mate) => mate.id === args[1]);
        if (saved && options.persistSaves && at >= 0) {
          crew[at] = { ...crew[at]!, continuity: args[2] as Record<string, unknown>, version: crew[at]!.version + 1 };
        }
        return saved;
      },
      holdConversation: async () => options.newest ?? "l2",
      unreflectedThoughts: async () => thoughts.slice(reflectedThoughts),
      thoughtsAbout: async (_env: string, perceptionId: string) => thoughts.filter((thought) => thought.perceptionId === perceptionId),
      thoughtsInMoment: async (_env: string, momentId: string) => thoughts.filter((thought) => thought.momentId === momentId),
      recordThought: async (thought: Record<string, unknown>) => {
        if (thoughts.some((held) => held.mateId === thought.mateId && held.perceptionId === thought.perceptionId)) return false;
        thoughts.push({ ...thought, spoke: false });
        return true;
      },
      markThoughtSpoke: async (_env: string, mateId: string, perceptionId: string, messageId: string) => {
        const held = thoughts.find((thought) => thought.mateId === mateId && thought.perceptionId === perceptionId && !thought.spoke);
        if (held === undefined) return false;
        Object.assign(held, { spoke: true, channelMessageId: messageId });
        return true;
      },
      lastSaidBy: async () => null,
      readingsBetween: async (_env: string, providerId: string, after: string | null, upTo: string) =>
        (options.readings ?? []).filter((reading) => reading.providerId === providerId && (after === null || reading.at > after) && reading.at <= upTo),
      memberMessageContext: async () => options.memberContext ?? { addresseeMateIds: [], previous: null },
      direction: async () => ({ name: "Cottage", description: "A cottage.", scenario: options.scenario ?? "", heartbeatMinutes: 30, timeZone: "Asia/Tokyo" }),
      stillKey: async (_env: string, mediaIds: readonly string[]) => (mediaIds.length > 0 ? "org/x/still.jpg" : null),
      deviceClips: async (_env: string, providerId: string) => (options.clips ?? []).filter((clip) => clip.providerId === providerId),
      sharedReadings: async () => [damp],
    },
    deviceActions: {
      latest: async () => options.actions ?? [],
      forItselfUses: async () => [],
      claimExploreInvitation: async () => true,
      openLoop: async () => null,
      runningBodySearch: async () => null,
      bodySearch: async () => null,
      propose: async (...args: unknown[]) => {
        proposed.push(args);
        if (typeof options.refuseProposal === "string") throw new DeviceActionError("invalid_input", options.refuseProposal);
        if (options.refuseProposal) throw new DeviceActionError("busy", "The device already has an action waiting or running.");
        return "action-1";
      },
    },
    pendingWork: {
      enqueue: async (work: Record<string, unknown>) => {
        queued.push(work);
        return `job-${queued.length}`;
      },
    },
    voice: {
      mateSpeechState: async () => ({ present: true, speakEnabled: true, speakWorking: true, quietNow: false, listening: "button" }),
      // A posted line as the database gives it back, posted just now, on Moulder's Body with its speaker on.
      spokenLine: async (_env: string, messageId: string) => {
        const message = posted[Number(messageId.replace("msg-", "")) - 1] as { body?: string; senderKind?: string; senderMateId?: string; senderLabel?: string; request?: { saidAloud?: boolean } } | undefined;
        if (message === undefined) return null;
        return {
          messageId, createdAt: new Date(clock()).toISOString(), body: message.body ?? "", senderKind: message.senderKind ?? "", mateId: message.senderMateId ?? null,
          mateName: message.senderLabel ?? null, saidAloud: message.request?.saidAloud === true, queued: voiced.speech.some((held) => held.lineId === messageId),
          speechVoice: null, providerId: "p-roomba", speakEnabled: true, speakWorking: true, settings: {}, timeZone: "UTC",
        };
      },
      // The database queues a line once (its unique index).
      queueSpeech: async (input: Record<string, unknown>) => {
        if (voiced.speech.some((held) => held.lineId === input.lineId)) throw new VoiceError("invalid_input", "That line is already queued to be said aloud.");
        voiced.speech.push(input);
        return `speech-${voiced.speech.length}`;
      },
    },
    events: {
      insertTurnInputRecord: async (_env: string, input: Record<string, unknown>) => { turnInputs.push(input); },
      insertModelUsageRecord: async (_env: string, input: Record<string, unknown>) => { usage.push(input); },
    },
  } as unknown as TenantRepositories;
  for (const [name, more] of Object.entries(options.extra ?? {})) {
    const held = repositories as unknown as Record<string, Record<string, unknown> | undefined>;
    held[name] = { ...(held[name] ?? {}), ...more };
  }
  const runner: TenantTransactionRunner = { run: async (_context, operation) => operation(repositories) };
  const model = {
    speak: vi.fn<(input: MateTurnInput) => Promise<MateTurn>>(async () => ({ say: "Large. East rail.", addressMateIds: [], showImage: true, picture: "A large dark animal by the east rail.", propose: null })),
    next: vi.fn<(input: DirectorInput) => Promise<DirectorChoice>>(async () => ({ mateId: null, request: null })),
    heartbeat: vi.fn<(input: DirectorInput) => Promise<DirectorChoice>>(async () => ({ mateId: null, request: null })),
    establish: vi.fn<(input: EstablishInput) => Promise<Established>>(async () => ({ add: [], retire: [] })),
    decide: vi.fn<(input: DecideInput) => Promise<Decided>>(async () => ({ add: [], withdraw: [] })),
    consolidate: vi.fn<(input: ConsolidationInput) => Promise<Consolidation>>(async () => ({ beliefs: [], mergeBeliefs: [], merge: [], lower: [], contradicted: [] })),
    think: vi.fn<(input: ThoughtInput) => Promise<MateThought | null>>(async () => null),
    summarize: vi.fn<(input: SummaryInput) => Promise<string>>(async () => "Moulder suspects the deck; Scullery wants the frame."),
    reflect: vi.fn<(input: ReflectionInput) => Promise<Reflection>>(async () => ({
      beliefs: [{ summary: "Something uses the east rail at night.", disposition: "suspected" }],
      goals: ["See the 02:14 frame"],
      feelings: [{ about: "Scullery", summary: "Her questions are tiresome but fair." }],
      decision: {
        reason: "It was the first time anything used the rail at night.",
        people: [],
        sameAs: null,
        keep: {
          account: "Deep Focus logged something large on the east rail at 02:14.", take: "I am not imagining it.", importance: 4, about: ["Deck cam"],
          sources: [{ kind: "sensed", ids: ["obs-motion"] }, { kind: "told_by_mate", ids: ["m6", "m7"] }],
        },
      },
    })),
    searchStep: vi.fn<(input: SearchStepInput) => Promise<SearchStepResult>>(async () => ({ outcome: "give_up", note: "no search" })),
  } satisfies ChannelModel;
  const stills = { read: vi.fn(async () => new Uint8Array([0xff, 0xd8])) };
  const logged: string[] = [];
  const speech: SpeechService = {
    voices: () => ["Matthew"],
    synthesize: async (words) => { voiced.synthesized.push(words); return new Uint8Array(32_000).fill(1); },
    transcribe: async () => null,
  };
  const speechAudio = {
    put: async (key: string) => { voiced.put.push(key); },
    delete: async (key: string) => { voiced.deleted.push(key); },
  };
  const handlers = channelWorkHandlers({
    runner, model, stills, log: (line) => logged.push(line), ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.voice === true ? { speech, speechAudio } : {}),
  });
  const run = (kind: ClaimedWork["kind"], payload: Record<string, unknown>, attempts = 1) => handlers[kind]!({
    id: "job", organizationId: "org", environmentId: ENV, kind, payload, attempts, agentPrincipalId: "agent",
  }, as);
  return { run, logged, thoughts, posted, queued, proposed, model, stills, summaries, continuities, turnInputs, usage, addedFacts, retiredFacts, replacedFacts, addedDecisions, retiredDecisions, supersededDecisions, voiced, speechAudio, judgements, taken, observations };
}

/** The step whose number an Urge reaches, for stubs that think in numbers. */
const stepAt = (urge: number): MateThought["urgeStep"] => (urge >= 0.9 ? "new_and_matters_now" : urge >= 0.7 ? "new" : urge >= 0.4 ? "small" : "nothing");

describe("the Channel's work", () => {
  it("records each model call's usage for the Mate or the Director that made it", async () => {
    const { run, model, usage } = harness({ scenario: "Watch the house." });
    model.speak.mockImplementationOnce(async () => {
      noteModelUsage({ modelId: "mate-model", inputTokens: 1200, outputTokens: 40, elapsedMs: 900 });
      return { say: "02:14. Movement.", addressMateIds: [], showImage: false, picture: null, propose: null };
    });
    model.heartbeat.mockImplementationOnce(async () => {
      noteModelUsage({ modelId: "director-model", inputTokens: 800, outputTokens: 10, elapsedMs: 300 });
      return { mateId: null, request: null };
    });
    await run("mate_turn", { mateId: "deep-focus", observationId: "obs-motion", wake: "trigger", chain: 0 });
    await run("heartbeat", {});
    expect(usage).toEqual([
      expect.objectContaining({ actorId: "deep-focus", actorKind: "mate", modelIdentifier: "mate-model", inputTokens: 1200, outputTokens: 40, elapsedMs: 900 }),
      expect.objectContaining({ actorId: null, actorKind: "director", modelIdentifier: "director-model", inputTokens: 800 }),
    ]);
  });

  it("keeps each memory, belief, and Person_Record a Mate was given, by kind", async () => {
    const { run, turnInputs } = harness({ recent: [{
      id: "l9", sequence: 9, senderKind: "member", senderMateId: null, senderUserId: "u1", senderLabel: "Owner", body: "Back at the cottage.",
      addresseeMateIds: [], observationIds: [], createdAt: "2026-11-07T02:00:00.000Z",
    }] });
    const original = crew[1]!;
    crew[1] = { ...original, continuity: {
      beliefs: [{ id: "b1", summary: "The owner visits.", disposition: "supported" }],
      memories: [{ id: "m1", title: "t", recollection: [{ text: "The owner came.", label: "fact", citations: [] }] }],
      people: [{ memberUserId: "u1", name: "Owner", learned: [{ text: "Lives here.", sources: [], at: "x" }] }],
    } };
    try {
      await run("mate_turn", { mateId: "deep-focus", wake: "member", chain: 0 });
    } finally {
      crew[1] = original;
    }
    const inputs = turnInputs[0]!.inputsJson as { kind: string; text: string }[];
    expect(inputs.filter((item) => item.kind === "memory" || item.kind === "belief" || item.kind === "person").map((item) => item.kind))
      .toEqual(["memory", "belief", "person"]);
    expect(inputs.find((item) => item.kind === "person")).toMatchObject({ label: "Owner", text: "Lives here." });
  });

  it("records exactly the memories and beliefs the Mate was given, even when the clock moves during the turn", async () => {
    // Each read of the clock is a day later, so a second recall would weigh recency differently and choose differently.
    let clock = Date.parse("2026-11-07T02:00:00.000Z");
    const { run, model, turnInputs } = harness({ now: () => (clock += 24 * 3_600_000) });
    const original = crew[1]!;
    crew[1] = { ...original, continuity: {
      beliefs: [{ id: "b1", summary: "The owner visits.", disposition: "supported" }],
      memories: Array.from({ length: 20 }, (_, i) => ({
        id: `m${i}`, title: `m${i}`, createdAt: `2026-11-0${1 + (i % 6)}T00:00:00.000Z`, importance: 1 + (i % 5), about: [], sources: [{ kind: "sensed", observationId: `o${i}` }],
        recollection: [{ text: `Visit number ${i}`, label: "fact", citations: [] }], from: `2026-11-0${1 + (i % 6)}T00:00:00.000Z`, to: `2026-11-0${1 + (i % 6)}T${String(i).padStart(2, "0")}:00:00.000Z`,
      })),
    } };
    try {
      await run("mate_turn", { mateId: "deep-focus", wake: "member", chain: 0 });
    } finally {
      crew[1] = original;
    }
    const given = model.speak.mock.calls[0]![0].mate;
    const recorded = (turnInputs[0]!.inputsJson as { kind: string; text: string; from?: string[] }[]);
    expect(given.memories).toHaveLength(12);
    expect(recorded.filter((item) => item.kind === "memory").map(({ text, from }) => ({ text, from }))).toEqual(given.memories.map(({ text, from }) => ({ text, from })));
    expect(recorded.filter((item) => item.kind === "belief").map(({ text, from }) => ({ text, from }))).toEqual(given.beliefs.map(({ summary, from }) => ({ text: summary, from })));
  });

  it("records a failed call's usage for its own Mate, and never carries it into the next job", async () => {
    const { run, model, usage } = harness({ scenario: "Watch the house." });
    model.speak.mockImplementationOnce(async () => {
      noteModelUsage({ modelId: "mate-model", inputTokens: null, outputTokens: null, elapsedMs: 120_000 });
      throw new Error("timed out");
    });
    await expect(run("mate_turn", { mateId: "deep-focus", observationId: "obs-motion", wake: "trigger", chain: 0 })).rejects.toThrow("timed out");
    await run("heartbeat", {});
    expect(usage).toEqual([expect.objectContaining({ actorId: "deep-focus", actorKind: "mate", inputTokens: null, elapsedMs: 120_000 })]);
  });

  it("keeps what a Mate was given with what it said, the running summary first", async () => {
    const { run, turnInputs } = harness({ summary: { summary: "Moulder suspects the deck.", throughSequence: 4 } });
    await run("mate_turn", { mateId: "deep-focus", observationId: "obs-motion", wake: "trigger", chain: 0 });
    expect(turnInputs).toHaveLength(1);
    const inputs = turnInputs[0]!.inputsJson as { kind: string }[];
    expect(turnInputs[0]).toMatchObject({ mateId: "deep-focus" });
    expect(inputs[0]).toEqual({ kind: "summary", text: "Moulder suspects the deck." });
    expect(inputs.some((item) => item.kind === "observation")).toBe(true);
  });

  it("delivers a trigger only to the Mate whose own device sensed it, as a Perception it may stay silent about", async () => {
    const { run, queued, posted } = harness();
    await run("observation", { observationId: "obs-motion" });
    expect(posted).toEqual([]);
    expect(queued).toEqual([expect.objectContaining({
      kind: "perceive", dedupeKey: "perceive:obs-motion",
      payload: expect.objectContaining({
        receiverMateIds: ["deep-focus"], mateLines: 0,
        perception: {
          id: "obs-motion", kind: "sensed", source: "Deck cam", summary: "Motion on the east rail.",
          at: "2026-11-07T02:14:00.000Z", from: "reading",
        },
      }),
    })]);
  });

  it("works out a Tuya reading's age when the Mate reads it, not when it was delivered", async () => {
    const reported = { ...motion, fact: { capability: "onvif.event-observation", summary: "Motion on the east rail.", deviceTime: "reported" },
      sourceTime: "2026-11-07T02:00:00.000Z" };
    let clock = Date.parse("2026-11-07T02:30:00.000Z");
    const { run, queued, model } = harness({ observations: [reported], now: () => clock });
    await run("observation", { observationId: "obs-motion" });
    const perception = (queued[0]!.payload as { perception: { summary: string } }).perception;
    expect(perception.summary).not.toMatch(/ago/u);
    // Hours later the Mate reads it: the age is the age now.
    clock = Date.parse("2026-11-07T05:30:00.000Z");
    await run("perceive", { perception: { id: "obs-motion", kind: "sensed", source: "Deck cam", summary: perception.summary, at: reported.at, from: "reading" }, receiverMateIds: ["deep-focus"], momentId: "moment-1", mateLines: 0 });
    expect(model.think.mock.calls[0]![0].perception.summary).toBe("Motion on the east rail. (old reading, reported 3 hours ago)");
  });

  it("posts a Shared Tool's trigger as a card that every Mate perceives", async () => {
    const { run, queued, posted } = harness();
    await run("observation", { observationId: "obs-damp" });
    expect(posted).toEqual([expect.objectContaining({
      senderKind: "card", senderLabel: "Humidity sensor", body: "reading 86%. That is above 80.", observationIds: ["obs-damp"],
    })]);
    expect(queued).toEqual([expect.objectContaining({
      kind: "perceive", payload: expect.objectContaining({ receiverMateIds: ["moulder", "deep-focus", "scullery"], perception: expect.objectContaining({ from: "card", kind: "told" }) }),
    })]);
  });

  it("ignores readings that are not triggers or are within range", async () => {
    const calm = { ...damp, id: "obs-calm", fact: { capability: "tuya.reading.humidity", value: 55 } };
    const { run, queued, posted } = harness({ observations: [calm] });
    await run("observation", { observationId: "obs-calm" });
    expect([...posted, ...queued]).toEqual([]);
  });

  it("lets a Mate see its own picture, speak, and hand over to the Director", async () => {
    const { run, model, posted, queued, stills } = harness();
    await run("mate_turn", { mateId: "deep-focus", observationId: "obs-motion", wake: "trigger", chain: 0 });
    const input = model.speak.mock.calls[0]![0];
    expect(input.mate).toMatchObject({ id: "deep-focus", body: "Deck cam", senses: [{ what: "Motion events.", working: true }],
      voice: "Clipped log entries.", lens: "The world is a frame.", sampleLines: ["I record. I don't explain."] });
    expect(input.crew.find((member) => member.name === "Moulder")?.actions).toEqual([{
      what: RUN_ENTRY.does, working: false, id: "local.action.bounded-start-stop", label: "a 45-second run, then back to the dock",
      settings: RUN_ENTRY.settings, returns: "path", within: 240,
    }]);
    expect(input.crew.map((member) => member.name)).toEqual(["Moulder", "Scullery"]);
    // The Director's direction is private stage direction, never a line to answer.
    expect(input.recent.map((line) => line.speaker)).toEqual(["Owner"]);
    expect(input.sensed).toMatchObject({ id: "obs-motion", source: "Deck cam", summary: "Motion on the east rail." });
    expect(input.sensed?.image).toBeInstanceOf(Uint8Array);
    expect(stills.read).toHaveBeenCalledWith("org/x/still.jpg");
    expect(posted[0]).toMatchObject({
      senderKind: "mate", senderMateId: "deep-focus", senderLabel: "Deep Focus", body: "Large. East rail.",
      wakeReason: "trigger", observationIds: ["obs-motion"], mediaIds: ["media-1"],
      // What the picture shows is kept for the others, never said in the Channel.
      request: { picture: "A large dark animal by the east rail." },
    });
    // Nothing chooses who speaks next (Requirement 2.4): the exchange is folded in later.
    expect(queued).toEqual([expect.objectContaining({ kind: "wrap_up" })]);
  });

  it("gives the others what a shown picture showed, without it being said in the Channel", async () => {
    const { run, model } = harness({ recent: [{ id: "l3", senderKind: "mate", senderLabel: "Deep Focus", body: "There.",
      createdAt: "2026-11-07T01:02:00.000Z", mediaIds: ["media-1"], request: { picture: "A large dark animal by the east rail." } }] });
    model.speak.mockResolvedValueOnce({ say: "A bear!", addressMateIds: [], showImage: false, picture: null, propose: null });
    await run("mate_turn", { mateId: "moulder", wake: "director", chain: 1 });
    expect(model.speak.mock.calls[0]![0].recent.at(-1)).toMatchObject({ speaker: "Deep Focus", text: "There.",
      picture: "A large dark animal by the east rail." });
    expect(model.speak.mock.calls[0]![0].recent.find((line) => line.speaker === "Owner")).not.toHaveProperty("picture");
  });

  it("records a Mate's proposal under its message, and keeps the message if the proposal is refused", async () => {
    for (const refuseProposal of [false, true]) {
      const { run, model, posted, queued, proposed } = harness({ refuseProposal });
      model.speak.mockResolvedValueOnce({ say: "Let me sweep the sunroom.", addressMateIds: [], showImage: false, picture: null,
        propose: { action: "local.action.bounded-start-stop", settings: { seconds: 45 } } });
      await run("mate_turn", { mateId: "moulder", wake: "heartbeat", chain: 0 });
      expect(posted[0]).toMatchObject({ senderMateId: "moulder", body: "Let me sweep the sunroom." });
      // A note that it didn't go ahead is a Perception for the Mate it names, and for no one else.
      expect(queued).toEqual([expect.objectContaining({ kind: "wrap_up" }), ...(refuseProposal ? [expect.objectContaining({
        kind: "perceive", payload: expect.objectContaining({ receiverMateIds: ["moulder"], perception: expect.objectContaining({ id: "msg-2", kind: "result" }) }),
      })] : [])]);
      expect(proposed).toEqual([[ENV, "moulder", "local.action.bounded-start-stop", { seconds: 45 }, "Let me sweep the sunroom.", "msg-1", null]]);
      // A refusal is said in the Channel, to the Mate, and wakes nobody.
      expect(posted.slice(1)).toEqual(refuseProposal ? [expect.objectContaining({
        senderKind: "director", addresseeMateIds: ["moulder"], wakeReason: "none",
        body: "Moulder: a 45-second run, then back to the dock didn't go ahead. The device already has an action waiting or running.",
        request: { refused: { what: "a 45-second run, then back to the dock", reason: "The device already has an action waiting or running." } },
      })] : []);
    }
  });

  it("says a refused setting in the Channel, to the Mate, with the database's own sentence", async () => {
    const sentence = "Seconds must be a number from 10 to 120 (it was 500).";
    const { run, model, posted, proposed } = harness({ refuseProposal: sentence });
    model.speak.mockResolvedValueOnce({ say: "A long one, then.", addressMateIds: [], showImage: false, picture: null,
      propose: { action: "local.action.bounded-start-stop", settings: { seconds: 500 } } });
    await run("mate_turn", { mateId: "moulder", wake: "heartbeat", chain: 0 });
    expect(proposed[0]?.[3]).toEqual({ seconds: 500 });
    expect(posted[1]).toMatchObject({ senderKind: "director", addresseeMateIds: ["moulder"],
      body: `Moulder: a 500-second run, then back to the dock didn't go ahead. ${sentence}` });
  });

  it("lists each of a Mate's actions with its label, settings, what it returns and its time, and no action its Body lacks", () => {
    const picture = { label: "taking a picture", does: "Takes one still and sends it.", do: "take-picture", settings: {}, returns: "picture" as const, within: 30 };
    const body = { ...roomba, capabilities: [...roomba.capabilities,
      { name: "pi.camera.take-picture", kind: "physical_action", summary: "Take a picture now.", status: "available" as const, action: picture },
      { name: "local.action.find", kind: "physical_action", summary: "Play a sound so it can be found.", status: "unverified" as const }] };
    const member = crewMember({ ...crew[0]!, body });
    expect(member.actions).toEqual([
      expect.objectContaining({ id: "local.action.bounded-start-stop", label: "a 45-second run, then back to the dock", settings: RUN_ENTRY.settings, returns: "path", within: 240 }),
      { what: "Takes one still and sends it.", working: true, id: "pi.camera.take-picture", label: "taking a picture", settings: {}, returns: "picture", within: 30 },
      // No entry: the registry's summary, and nothing added in code.
      { what: "Play a sound so it can be found.", working: false, id: "local.action.find" },
    ]);
    expect(crewMember({ ...crew[0]!, body: camera }).actions).toEqual([]);
    expect(crewMember({ ...crew[0]!, body: null }).actions).toEqual([]);
  });

  it("tells the Director and the other Mates whose action is underway", async () => {
    const pending = [{ providerId: "p-roomba", capability: "local.action.bounded-start-stop", approvalStatus: "approved",
      commandStatus: "claimed", finishedAt: null, label: "a 30-second run", command: { action: "bounded-run", seconds: 30 } }];
    const { run, model } = harness({ actions: pending, scenario: "Watch the house." });
    await run("heartbeat", {});
    const crew = model.heartbeat.mock.calls[0]![0].crew;
    expect(crew.find((member) => member.id === "moulder")?.underway).toBe("a 30-second run: running now");
    expect(crew.find((member) => member.id === "deep-focus")?.underway).toBeUndefined();
    await run("mate_turn", { mateId: "deep-focus", wake: "member", chain: 0 });
    expect(model.speak.mock.calls[0]![0].crew.find((member) => member.id === "moulder")?.underway).toBe("a 30-second run: running now");
  });

  it("tells a Mate its last proposal was refused, until it has had an action since", async () => {
    const refusal = { id: "l3", senderKind: "director", senderLabel: "Director", addresseeMateIds: ["moulder"],
      body: "Moulder: a 45-second run didn't go ahead. The device already has an action waiting or running.",
      request: { refused: { what: "a 45-second run", reason: "The device already has an action waiting or running." } },
      createdAt: "2026-11-07T01:02:00.000Z" };
    const refused = harness({ recent: [refusal] });
    await refused.run("mate_turn", { mateId: "moulder", wake: "member", chain: 0 });
    expect(refused.model.speak.mock.calls[0]![0].myRefusal).toBe("a 45-second run: The device already has an action waiting or running.");
    await refused.run("mate_turn", { mateId: "deep-focus", wake: "member", chain: 0 });
    expect(refused.model.speak.mock.calls[1]![0].myRefusal).toBeUndefined();

    const ranSince = harness({ recent: [refusal], actions: [
      { providerId: "p-roomba", capability: "local.action.bounded-start-stop", approvalStatus: "approved", commandStatus: "sent",
        finishedAt: "2026-11-07T01:06:00.000Z", createdAt: "2026-11-07T01:03:00.000Z", command: { action: "bounded-run", seconds: 30 } },
    ] });
    await ranSince.run("mate_turn", { mateId: "moulder", wake: "member", chain: 0 });
    expect(ranSince.model.speak.mock.calls[0]![0].myRefusal).toBeUndefined();
  });

  it("passes on the member's message a Mate's proposal answers, so asking counts as approving", async () => {
    const { run, model, proposed } = harness();
    model.speak.mockResolvedValueOnce({ say: "Off I go.", addressMateIds: [], showImage: false, picture: null,
      propose: { action: "local.action.bounded-start-stop", settings: { seconds: 30 } } });
    await run("mate_turn", { mateId: "moulder", wake: "member", chain: 0, askedIn: "owner-msg" });
    expect(proposed).toEqual([[ENV, "moulder", "local.action.bounded-start-stop", { seconds: 30 }, "Off I go.", "msg-1", "owner-msg"]]);
  });

  it("never gives a Mate another device's observation", async () => {
    const { run, model } = harness();
    await run("mate_turn", { mateId: "moulder", observationId: "obs-motion", wake: "director", chain: 3 });
    expect(model.speak.mock.calls[0]![0].sensed).toBeUndefined();
  });

  it("folds an exchange in later when a Mate has nothing to add, and chooses no next speaker", async () => {
    const { run, model, queued } = harness();
    model.speak.mockResolvedValueOnce({ say: null, addressMateIds: [], showImage: false, picture: null, propose: null });
    await run("mate_turn", { mateId: "deep-focus", wake: "mention" });
    expect(queued).toEqual([expect.objectContaining({ kind: "wrap_up", dedupeKey: "wrap_up" })]);
    expect(model.next).not.toHaveBeenCalled();
  });

  it("logs a chosen speaker that said nothing, with its Thought and how the model ended, and the scene eval counts it", async () => {
    const owner = { id: "l2", kind: "told" as const, source: "Owner", summary: "What did I miss?", at: "2026-11-07T01:01:00.000Z", from: "member" as const };
    const { run, model, logged, posted } = harness();
    model.think.mockImplementation(async (input) => ({ urgeStep: input.mate.name === "Deep Focus" ? "small" : "nothing", urge: input.mate.name === "Deep Focus" ? 0.85 : 0, importance: 3, reason: "only my camera saw the delivery", text: "A van.", cites: [] }));
    model.speak.mockResolvedValueOnce({ say: null, addressMateIds: [], showImage: false, picture: null, propose: null,
      silence: { stopReason: "MAX_TOKENS", answer: '{"say":""}' } });
    await run("perceive", { perception: owner, receiverMateIds: ["moulder", "deep-focus", "scullery"], momentId: "moment-1", mateLines: 0 });
    expect(posted).toEqual([]);
    // A quick Channel: every Perception also logs how long its steps took, with no words.
    expect(logged.filter((line) => line.startsWith("perceive timing:"))).toEqual([
      expect.stringMatching(/^perceive timing: \S+: scene \d+ms, think \d+ms \(3 Mates\), record \d+ms, speak \d+ms$/u),
    ]);
    expect(logged.filter((line) => !line.startsWith("perceive timing:"))).toEqual([`Deep Focus ${SILENT_SPEAKER_MARK} about l2: What did I miss?. Its Thought: urge 0.85, "only my camera saw the delivery". The model ended with MAX_TOKENS; it answered ${JSON.stringify('{"say":""}')}.`]);
    expect(measureScene({ lines: [], readings: [], thoughts: [], mates: [], log: [...logged, "Heartbeat: nobody"] }).chosenSaidNothing).toBe(1);
  });

  it("logs a silent turn that no Thought led to (a Director's choice) too", async () => {
    const { run, model, logged } = harness();
    model.speak.mockResolvedValueOnce({ say: null, addressMateIds: [], showImage: false, picture: null, propose: null });
    await run("mate_turn", { mateId: "deep-focus", wake: "mention" });
    expect(logged).toEqual([`Deep Focus ${SILENT_SPEAKER_MARK} about woken by mention.`]);
  });

  it("gives every turn the World's situation and the Mate's own inner life", async () => {
    const { run, model } = harness({ scenario: "Dead Reckoning.", summary: { summary: "Moulder suspects the deck.", throughSequence: 4 } });
    crew[1] = { ...crew[1]!, continuity: {
      beliefs: [{ summary: "Large things use the east rail.", disposition: "supported" }],
      goals: [{ summary: "Keep the log clean", status: "active" }],
      relationships: [{ otherMateId: "moulder", summary: "Asks too much." }],
      memories: [{ title: "The rail", recollection: [{ text: "02:14, east rail. Moulder made it a case.", label: "character_interpretation" }] }],
    } };
    try {
      await run("mate_turn", { mateId: "deep-focus", wake: "member", chain: 0 });
    } finally {
      crew[1] = { ...crew[1]!, continuity: {} };
    }
    const input = model.speak.mock.calls[0]![0];
    expect(input).toMatchObject({ scenario: "Dead Reckoning.", situation: "Moulder suspects the deck." });
    expect(input.mate).toMatchObject({
      // Each belief and memory says where it came from as a field (Requirement 4.6); these predate Sources, so they read as concluded.
      beliefs: [{ summary: "Large things use the east rail.", disposition: "supported", from: ["concluded"] }],
      goals: ["Keep the log clean"],
      feelings: [{ about: "Moulder", summary: "Asks too much." }],
      memories: [expect.objectContaining({ text: "02:14, east rail. Moulder made it a case.", from: ["concluded"] })],
    });
  });

  it("tells a Mate when one of its own actions is still waiting for a person, so it doesn't keep asking", async () => {
    const { run, model } = harness({ actions: [
      { providerId: "p-roomba", capability: "local.action.bounded-start-stop", approvalStatus: "pending", commandStatus: "not_claimed",
        finishedAt: null, label: "a 45-second run", command: { action: "bounded-run", seconds: 45 } },
      { providerId: "p-cam", capability: "x", approvalStatus: "approved", commandStatus: "sent", finishedAt: "2026-11-07T01:00:00.000Z", command: null },
    ] });
    await run("mate_turn", { mateId: "moulder", wake: "member", chain: 0 });
    expect(model.speak.mock.calls[0]![0].myAction).toBe("a 45-second run: waiting for a person to approve it");
    await run("mate_turn", { mateId: "deep-focus", wake: "member", chain: 0 });
    expect(model.speak.mock.calls[1]![0].myAction).toBeUndefined();
  });

  it("folds a finished exchange into the summary, then lets each Mate who spoke reflect", async () => {
    const line = (sequence: number, senderKind: string, senderMateId: string | null, body: string, observationIds: string[] = []) => ({
      id: `m${sequence}`, sequence, senderKind, senderMateId, senderLabel: senderMateId ?? "Owner", body, observationIds,
      createdAt: "2026-11-07T02:20:00.000Z",
    });
    const { run, model, summaries, continuities } = harness({
      scenario: "Dead Reckoning.",
      summary: { summary: "Quiet so far.", throughSequence: 3 },
      since: [
        line(4, "member", null, "Anything on the deck?"),
        line(5, "director", null, "Deep Focus: the 02:14 frame"),
        line(6, "mate", "deep-focus", "02:14. Large. East rail.", ["obs-motion"]),
        line(7, "mate", "moulder", "An outdoor unit. Undocked."),
      ],
    });
    await run("wrap_up", {});
    expect(model.summarize.mock.calls[0]![0]).toMatchObject({ previous: "Quiet so far." });
    // Direction isn't part of the story.
    expect(model.summarize.mock.calls[0]![0].lines.map((item) => item.id)).toEqual(["m4", "m6", "m7"]);
    expect(summaries).toEqual([{ summary: "Moulder suspects the deck; Scullery wants the frame.", throughSequence: 7 }]);
    // Only the Mates who spoke reflect, each from the new situation.
    expect(model.reflect.mock.calls.map((call) => call[0].mate.name).sort()).toEqual(["Deep Focus", "Moulder"]);
    expect(model.reflect.mock.calls[0]![0].situation).toBe("Moulder suspects the deck; Scullery wants the frame.");
    const [, mateId, grown, version] = continuities[0] as [string, string, Record<string, unknown>, number];
    expect(version).toBe(1);
    expect(grown.beliefs).toEqual([expect.objectContaining({
      summary: "Something uses the east rail at night.", disposition: "suspected",
      citations: [{ kind: "factual_record", factualRecordId: "obs-motion" }],
    })]);
    expect(grown.relationships).toEqual([expect.objectContaining({ otherMateId: "scullery", summary: "Her questions are tiresome but fair." })]);
    expect(grown.memories).toEqual([expect.objectContaining({
      recollection: [expect.objectContaining({ text: "Deep Focus logged something large on the east rail at 02:14." }), expect.objectContaining({ text: "I am not imagining it." })],
      importance: 4,
    })]);
    // The decision is kept with its reason.
    expect(grown.decisions).toEqual([expect.objectContaining({ exchangeThrough: 7, reason: "It was the first time anything used the rail at night." })]);
    expect(["deep-focus", "moulder"]).toContain(mateId);
  });

  it("adds a fact the Exchange settled with a checked Source, and drops a guess, in the wrap-up after the summary", async () => {
    const line = (sequence: number, senderKind: string, senderMateId: string | null, body: string, observationIds: string[] = []) => ({
      id: `m${sequence}`, sequence, senderKind, senderMateId, senderLabel: senderMateId ?? "Owner", body, observationIds,
      createdAt: "2026-11-07T02:20:00.000Z",
    });
    const { run, model, addedFacts, retiredFacts } = harness({
      facts: [{ id: "old-fact", statement: "The deck light is off.", sources: [], establishedAt: "2026-11-06T00:00:00.000Z" }],
      since: [line(4, "member", null, "I left the deck light on."), line(6, "mate", "deep-focus", "02:14. Motion.", ["obs-motion"]), line(7, "mate", "moulder", "A visitor.")],
    });
    model.establish.mockResolvedValueOnce({
      add: [
        { statement: "Motion was seen at the east rail at 02:14.", sources: [{ kind: "sensed", ids: ["obs-motion", "obs-never-cited"] }] },
        { statement: "A deer lives by the rail.", sources: [{ kind: "told_by_mate", ids: ["m7"] }, { kind: "concluded", ids: ["m6"] }] },
      ],
      retire: [{ id: "old-fact", reason: "The owner says it is on.", sources: [{ kind: "told_by_member", ids: ["m4"] }] }],
    });
    await run("wrap_up", {});
    expect(model.establish.mock.calls[0]![0].facts).toEqual([{ id: "old-fact", statement: "The deck light is off." }]);
    expect(addedFacts).toEqual([{ statement: "Motion was seen at the east rail at 02:14.", sources: [{ kind: "sensed", observationId: "obs-motion" }] }]);
    expect(retiredFacts).toEqual([[ENV, "old-fact", "The owner says it is on."]]);
    // After the summary, before the Mates reflect.
    expect(model.summarize.mock.invocationCallOrder[0]!).toBeLessThan(model.establish.mock.invocationCallOrder[0]!);
    expect(model.establish.mock.invocationCallOrder[0]!).toBeLessThan(model.reflect.mock.invocationCallOrder[0]!);
  });

  it("does not ask what an Exchange established when it holds no reading and no member's line", async () => {
    const { run, model } = harness({ since: [1, 2, 3].map((n) => ({
      id: `m${n}`, sequence: n, senderKind: "mate", senderMateId: "moulder", senderLabel: "Moulder", body: "Hm.", observationIds: [], createdAt: "2026-11-07T02:20:00.000Z",
    })) });
    await run("wrap_up", {});
    expect(model.establish).not.toHaveBeenCalled();
    expect(model.reflect).toHaveBeenCalled();
  });

  it("gives every Mate turn the World's facts as fields, right after the summary", async () => {
    const { run, model, turnInputs } = harness({
      summary: { summary: "Quiet.", throughSequence: 4 },
      facts: [{ id: "f1", statement: "The shelf is by the east window.", sources: [], establishedAt: "2026-11-06T00:00:00.000Z",
        importance: 4, history: [{ statement: "The shelf is by the door.", establishedAt: "2026-11-01T00:00:00.000Z", retiredAt: "2026-11-06T00:00:00.000Z" }],
        changes: 1, firstAt: "2026-11-01T00:00:00.000Z" }],
    });
    await run("mate_turn", { mateId: "moulder", wake: "member", chain: 0 });
    expect(model.speak.mock.calls[0]![0].facts).toEqual([{
      text: "The shelf is by the east window.", importance: 4, since: "Fri 6 Nov 09:00", changes: 1, first: "Sun 1 Nov 09:00",
      before: [{ text: "The shelf is by the door.", from: "Sun 1 Nov 09:00", until: "Fri 6 Nov 09:00" }],
    }]);
    const inputs = turnInputs[0]!.inputsJson as { kind: string; text: string }[];
    expect(inputs.slice(0, 2)).toEqual([{ kind: "summary", text: "Quiet." }, { kind: "fact", text: "The shelf is by the east window." }]);
  });

  describe("a State that changes", () => {
    const held = { id: "old-fact", statement: "The deck light is off.", sources: [] as unknown[], establishedAt: "2026-11-06T00:00:00.000Z" };
    const exchange = [
      { id: "m4", sequence: 4, senderKind: "member", senderMateId: null, senderLabel: "Owner", body: "I turned the deck light on.", observationIds: [], createdAt: "2026-11-07T02:20:00.000Z" },
      { id: "m6", sequence: 6, senderKind: "mate", senderMateId: "deep-focus", senderLabel: "Deep Focus", body: "02:14. Motion.", observationIds: ["obs-motion"], createdAt: "2026-11-07T02:20:00.000Z" },
      { id: "m7", sequence: 7, senderKind: "mate", senderMateId: "moulder", senderLabel: "Moulder", body: "A visitor.", observationIds: [], createdAt: "2026-11-07T02:20:00.000Z" },
    ];

    it("replaces the held fact with the new State when its Source checks, and changes nothing when it does not", async () => {
      const { run, model, addedFacts, replacedFacts, retiredFacts, logged } = harness({ facts: [held], since: exchange });
      model.establish.mockResolvedValueOnce({
        add: [{ statement: "The deck light is on.", replaces: "old-fact", importance: 2, sources: [{ kind: "told_by_member", ids: ["m4"] }] }],
        retire: [],
      });
      await run("wrap_up", {});
      expect(replacedFacts).toEqual([["old-fact", expect.objectContaining({ statement: "The deck light is on.", importance: 2 })]]);
      expect(addedFacts).toEqual([]);
      expect(retiredFacts).toEqual([]);

      // A Mate's word is not a Source, so the entry changes nothing.
      model.establish.mockResolvedValueOnce({
        add: [{ statement: "The deck light is on.", replaces: "old-fact", importance: 2, sources: [{ kind: "told_by_mate", ids: ["m6"] }] }],
        retire: [],
      });
      await run("wrap_up", {});
      expect(replacedFacts).toHaveLength(1);
      expect(addedFacts).toEqual([]);
      expect(logged).toEqual([]);
    });

    it("logs it and saves nothing more when the held fact was retired since it was read", async () => {
      const { run, model, addedFacts, logged } = harness({
        facts: [held], since: exchange,
        extra: { channel: { replaceWorldFact: async () => false } },
      });
      model.establish.mockResolvedValueOnce({
        add: [{ statement: "The deck light is on.", replaces: "old-fact", importance: 2, sources: [{ kind: "told_by_member", ids: ["m4"] }] }],
        retire: [],
      });
      await run("wrap_up", {});
      expect(addedFacts).toEqual([]);
      expect(logged).toEqual(["the World's fact old-fact was no longer held, so its new state was not saved"]);
    });

    it("adds an ordinary new State, with its importance, when it replaces none", async () => {
      const { run, model, addedFacts, replacedFacts } = harness({ since: exchange });
      model.establish.mockResolvedValueOnce({
        add: [{ statement: "The owner is at the cottage.", replaces: "", importance: 5, sources: [{ kind: "told_by_member", ids: ["m4"] }] }],
        retire: [],
      });
      await run("wrap_up", {});
      expect(addedFacts).toEqual([expect.objectContaining({ statement: "The owner is at the cottage.", importance: 5 })]);
      expect(replacedFacts).toEqual([]);
    });

    it("keeps one active fact for one State changing back and forth 30 times, with the chain's length and its latest five", async () => {
      type Stored = { id: string; statement: string; sources: unknown[]; establishedAt: string; importance: number; changes: number; firstAt: string; history: { statement: string; establishedAt: string; retiredAt: string }[] };
      const active: Stored[] = [];
      let minute = 0;
      const at = () => new Date(Date.parse("2026-11-07T00:00:00.000Z") + (minute++) * 60_000).toISOString();
      const store = {
        worldFacts: async () => active.map((fact) => ({ ...fact })),
        addWorldFact: async (_env: string, fact: { statement: string; sources: unknown[]; importance?: number }) => {
          const when = at();
          active.push({ id: `fact-${minute}`, statement: fact.statement, sources: fact.sources, establishedAt: when, importance: fact.importance ?? 3, changes: 0, firstAt: when, history: [] });
          return [];
        },
        replaceWorldFact: async (_env: string, replacedId: string, fact: { statement: string; sources: unknown[]; importance?: number }) => {
          const index = active.findIndex((held) => held.id === replacedId);
          if (index < 0) return false;
          const [old] = active.splice(index, 1);
          const when = at();
          active.push({ id: `fact-${minute}`, statement: fact.statement, sources: fact.sources, establishedAt: when, importance: fact.importance ?? 3,
            changes: old!.changes + 1, firstAt: old!.firstAt,
            history: [{ statement: old!.statement, establishedAt: old!.establishedAt, retiredAt: when }, ...old!.history].slice(0, 5) });
          return true;
        },
      };
      const { run, model } = harness({ since: exchange, extra: { channel: store } });
      model.establish.mockImplementation(async (input) => ({
        add: [{ statement: `The deck light is ${minute % 2 === 0 ? "on" : "off"}.`, replaces: input.facts[0]?.id ?? "", importance: 1, sources: [{ kind: "told_by_member", ids: ["m4"] }] }],
        retire: [],
      }));
      for (let n = 0; n < 30; n += 1) await run("wrap_up", {});
      expect(active).toHaveLength(1);
      expect(active[0]).toMatchObject({ changes: 29 });
      expect(active[0]!.history).toHaveLength(5);

      await run("mate_turn", { mateId: "moulder", wake: "member", chain: 0 });
      const given = model.speak.mock.calls[0]![0].facts;
      expect(given).toHaveLength(1);
      expect(given[0]).toMatchObject({ importance: 1, changes: 29 });
      expect(given[0]!.before).toHaveLength(5);
    });
  });

  it("gives no Thought and no turn more than 12 facts, the ones that matter most", async () => {
    const many = Array.from({ length: 30 }, (_, n) => ({
      id: `f${n}`, statement: `Fact ${n}.`, sources: [] as unknown[], establishedAt: new Date(Date.parse("2026-11-01T00:00:00.000Z") + n * 3_600_000).toISOString(),
      importance: 1 + (n % 5), history: [] as unknown[], changes: 0, firstAt: "2026-11-01T00:00:00.000Z",
    }));
    const { run, model, turnInputs } = harness({ facts: many });
    model.think.mockImplementation(async () => ({ urgeStep: "new_and_matters_now", urge: 1, importance: 3, reason: "r", text: "t", cites: [] }));
    const told = { id: "l2", kind: "told" as const, source: "Owner", summary: "Anyone awake?", at: "2026-11-07T01:01:00.000Z", from: "member" as const };
    await run("perceive", { perception: told, receiverMateIds: ["moulder", "deep-focus", "scullery"], momentId: "moment-1", mateLines: 0 });
    await run("mate_turn", { mateId: "moulder", wake: "member", chain: 0 });
    for (const call of model.think.mock.calls) expect(call[0].facts).toHaveLength(12);
    expect(model.speak.mock.calls[0]![0].facts).toHaveLength(12);
    expect(turnInputs.every((record) => (record.inputsJson as { kind: string }[]).filter((item) => item.kind === "fact").length <= 12)).toBe(true);
    // Every importance-5 and importance-4 fact is in; a fact that matters less never displaces one that matters more.
    expect(model.speak.mock.calls[0]![0].facts.every((fact) => fact.importance >= 3)).toBe(true);
  });

  it("reads as many earlier States for a fact as the Mate is given", async () => {
    expect(FACT_HISTORY_GIVEN).toBe(MEMORY_FACT_HISTORY_GIVEN);
  });

  it("reads as many earlier States for a decision as the Mate is given", async () => {
    expect(DECISION_HISTORY_GIVEN).toBe(MEMORY_DECISION_HISTORY_GIVEN);
  });

  describe("World decisions", () => {
    const exchange = [
      { id: "m4", sequence: 4, senderKind: "member", senderMateId: null, senderLabel: "Owner", body: "Something is on the deck again.", observationIds: [], createdAt: "2026-11-07T02:20:00.000Z" },
      { id: "m5", sequence: 5, senderKind: "mate", senderMateId: "deep-focus", senderLabel: "Deep Focus", body: "02:14. Motion on the rail.", observationIds: ["obs-motion"], createdAt: "2026-11-07T02:21:00.000Z" },
      { id: "m6", sequence: 6, senderKind: "mate", senderMateId: "moulder", senderLabel: "Moulder", body: "Then we stay inside tonight.", observationIds: [], createdAt: "2026-11-07T02:22:00.000Z" },
    ];
    const held = (id: string, statement: string, extra: Record<string, unknown> = {}) => ({
      id, statement, status: "standing" as const, agreedBy: ["Owner", "Moulder"], sources: [], establishedAt: "2026-11-06T00:00:00.000Z",
      importance: 3, history: [], changes: 0, firstAt: "2026-11-06T00:00:00.000Z", ...extra,
    });
    /** Runs one wrap-up and gives back the Validator_Rescues it counted for the decide call. */
    const wrapUp = async (run: ReturnType<typeof harness>["run"]) => {
      const rescues: ValidatorRescue[] = [];
      await collectValidatorRescues(rescues, () => run("wrap_up", {}));
      return rescues.filter((rescue) => rescue.call === "decide");
    };
    type Stored = { id: string; statement: string; status: "open" | "standing"; agreedBy: readonly string[]; sources: unknown[]; establishedAt: string; importance: number; changes: number; firstAt: string;
      history: { statement: string; status: "open" | "standing"; establishedAt: string; retiredAt: string }[] };
    type Added = { statement: string; status: "open" | "standing"; agreedBy: readonly string[]; sources: unknown[]; importance?: number };
    /** A stand-in for the World's decisions that keeps them as the database does: one active per chain, the newest three earlier ones. */
    const decisionStore = (times: () => string) => {
      const active: Stored[] = [];
      const retired: string[] = [];
      /** Every id the worker asked the store to supersede or retire. */
      const asked: string[] = [];
      let made = 0;
      const store = {
        worldDecisions: async () => active.map((decision) => ({ ...decision })),
        addWorldDecision: async (_env: string, decision: Added) => {
          const when = times();
          made += 1;
          active.push({ id: `decision-${made}`, ...decision, sources: decision.sources, importance: decision.importance ?? 3, establishedAt: when, changes: 0, firstAt: when, history: [] });
          return [];
        },
        supersedWorldDecision: async (_env: string, supersededId: string, decision: Added) => {
          asked.push(supersededId);
          const index = active.findIndex((decision) => decision.id === supersededId);
          // The worker only names a decision it read; an id this World never held is the worker's mistake.
          if (index < 0) throw new Error(`no decision ${supersededId} in this World`);
          const [old] = active.splice(index, 1);
          retired.push(old!.id);
          const when = times();
          made += 1;
          active.push({ id: `decision-${made}`, ...decision, importance: decision.importance ?? 3, establishedAt: when, changes: old!.changes + 1, firstAt: old!.firstAt,
            history: [{ statement: old!.statement, status: old!.status, establishedAt: old!.establishedAt, retiredAt: when }, ...old!.history].slice(0, DECISION_HISTORY_GIVEN) });
          return true;
        },
        retireWorldDecision: async (_env: string, id: string) => {
          asked.push(id);
          const index = active.findIndex((decision) => decision.id === id);
          if (index < 0) throw new Error(`no decision ${id} in this World`);
          retired.push(active.splice(index, 1)[0]!.id);
          return true;
        },
      };
      return { active, retired, asked, store };
    };

    it("gives the decide model what was said and sensed: each line's words, speaker and time, and each reading's summary", async () => {
      const { run, model } = harness({ since: exchange });
      await run("wrap_up", {});
      const input = model.decide.mock.calls[0]![0];
      expect(input.lines).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: "m4", speaker: "Owner", kind: "member", text: "Something is on the deck again." }),
        expect.objectContaining({ id: "m6", speaker: "Moulder", kind: "mate", text: "Then we stay inside tonight." }),
      ]));
      expect(input.lines.every((line) => line.at !== "")).toBe(true);
      expect(input.exchange.readings).toEqual([expect.objectContaining({ id: "obs-motion", summary: expect.stringContaining("Motion on the east rail.") })]);
      expect(input.exchange.readings[0]!.at).not.toBe("");
    });

    it("adds a decision the Exchange reached with a checked Source, and drops one with no valid source, counting one rescue", async () => {
      const { run, model, addedDecisions } = harness({ since: exchange });
      model.decide.mockResolvedValueOnce({
        add: [
          { statement: "Stay inside tonight.", status: "standing", agreedBy: ["Owner", "Moulder"], supersedes: "", importance: 4,
            sources: [{ kind: "told_by_member", ids: ["m4"] }, { kind: "told_by_mate", ids: ["m6"] }] },
          { statement: "A ghost did it.", status: "standing", agreedBy: ["Moulder"], supersedes: "", importance: 2,
            sources: [{ kind: "concluded", ids: ["m6"] }] },
        ],
        withdraw: [],
      });
      const rescues = await wrapUp(run);
      expect(addedDecisions).toHaveLength(1);
      expect(addedDecisions[0]).toMatchObject({ statement: "Stay inside tonight.", importance: 4 });
      expect(rescues).toHaveLength(1);
    });

    it("supersedes a held decision with a valid source: the held one is retired and the new one linked to it", async () => {
      const { active, retired, store } = decisionStore(() => "2026-11-07T03:00:00.000Z");
      active.push({ ...held("d1", "Leave the deck light on."), history: [] });
      const { run, model } = harness({ since: exchange, extra: { channel: store } });
      model.decide.mockResolvedValueOnce({
        add: [{ statement: "Keep the deck light off.", status: "standing", agreedBy: ["Owner", "Moulder"], supersedes: "d1", importance: 3, sources: [{ kind: "told_by_member", ids: ["m4"] }] }],
        withdraw: [],
      });
      expect(await wrapUp(run)).toEqual([]);
      expect(retired).toEqual(["d1"]);
      expect(active).toEqual([expect.objectContaining({ statement: "Keep the deck light off.", changes: 1, history: [expect.objectContaining({ statement: "Leave the deck light on." })] })]);
    });

    it("changes nothing for a supersede with no valid source, or naming a decision the World does not hold, and counts a rescue for each", async () => {
      const { active, retired, asked, store } = decisionStore(() => "2026-11-07T03:00:00.000Z");
      active.push({ ...held("d1", "Leave the deck light on."), history: [] });
      const { run, model } = harness({ since: exchange, extra: { channel: store } });
      model.decide.mockResolvedValueOnce({
        add: [
          { statement: "Keep the deck light off.", status: "standing", agreedBy: ["Owner"], supersedes: "d1", importance: 3, sources: [{ kind: "told_by_member", ids: ["m-not-in-exchange"] }] },
          { statement: "Lock the deck door.", status: "standing", agreedBy: ["Owner"], supersedes: "d-another-world", importance: 3, sources: [{ kind: "told_by_member", ids: ["m4"] }] },
        ],
        withdraw: [{ id: "d-another-world", reason: "Gone." }],
      });
      const rescues = await wrapUp(run);
      expect(active).toEqual([expect.objectContaining({ id: "d1", statement: "Leave the deck light on." })]);
      expect(retired).toEqual([]);
      // The worker's own check stops both before the store is asked.
      expect(asked).toEqual([]);
      expect(rescues).toHaveLength(3);
    });

    it("keeps only the agreed_by names that spoke in the Exchange, counting one rescue for each name dropped", async () => {
      const { run, model, addedDecisions } = harness({ since: exchange });
      model.decide.mockResolvedValueOnce({
        add: [{ statement: "Stay inside tonight.", status: "standing", agreedBy: ["owner", "Moulder", "Scullery", "A neighbour"], supersedes: "", importance: 4,
          sources: [{ kind: "told_by_member", ids: ["m4"] }, { kind: "told_by_mate", ids: ["m6"] }] }],
        withdraw: [],
      });
      const rescues = await wrapUp(run);
      expect(addedDecisions).toEqual([expect.objectContaining({ statement: "Stay inside tonight.", agreedBy: ["owner", "Moulder"] })]);
      expect(rescues).toHaveLength(2);
    });

    describe("a standing decision needs two participants", () => {
      const decide = async (agreedBy: string[], sources: { kind: "told_by_mate" | "told_by_member" | "sensed"; ids: string[] }[]) => {
        const { run, model, addedDecisions } = harness({ since: exchange });
        model.decide.mockResolvedValueOnce({ add: [{ statement: "Stay inside tonight.", status: "standing", agreedBy, supersedes: "", importance: 4, sources }], withdraw: [] });
        const rescues = await wrapUp(run);
        return { added: addedDecisions, rescues };
      };

      it("keeps a decision only one Mate voiced as an open question, with its words and sources, counting one rescue", async () => {
        const { added, rescues } = await decide(["Moulder"], [{ kind: "told_by_mate", ids: ["m6"] }]);
        expect(added).toEqual([{ statement: "Stay inside tonight.", status: "open", agreedBy: [], importance: 4, sources: [{ kind: "told_by_mate", messageId: "m6" }] }]);
        expect(rescues).toHaveLength(1);
      });

      it("keeps a decision two speakers voiced as standing, counting the speakers of its line sources", async () => {
        const { added, rescues } = await decide(["Moulder"], [{ kind: "told_by_mate", ids: ["m5", "m6"] }]);
        expect(added).toEqual([expect.objectContaining({ status: "standing", agreedBy: ["Moulder"] })]);
        expect(rescues).toEqual([]);
      });

      it("keeps a decision a member alone voiced as an open question", async () => {
        const { added, rescues } = await decide(["Owner"], [{ kind: "told_by_member", ids: ["m4"] }, { kind: "sensed", ids: ["obs-motion"] }]);
        expect(added).toEqual([expect.objectContaining({ status: "open", agreedBy: [] })]);
        expect(rescues).toHaveLength(1);
      });

      it("counts a member and a Mate the same: together they make a standing decision", async () => {
        const { added, rescues } = await decide(["Owner"], [{ kind: "told_by_member", ids: ["m4"] }, { kind: "told_by_mate", ids: ["m6"] }]);
        expect(added).toEqual([expect.objectContaining({ status: "standing", agreedBy: ["Owner"] })]);
        expect(rescues).toEqual([]);
      });
    });

    it("counts no refused-supersede rescue when the change was rolled back", async () => {
      const { run, model, logged } = harness({
        decisions: [held("d1", "Old plan.")],
        since: exchange,
        extra: { channel: {
          supersedWorldDecision: async () => false,
          retireWorldDecision: async () => { throw new Error("the database went away"); },
        } },
      });
      model.decide.mockResolvedValueOnce({
        add: [{ statement: "New plan.", status: "standing", agreedBy: ["Owner", "Moulder"], supersedes: "d1", importance: 3, sources: [{ kind: "told_by_member", ids: ["m4"] }] }],
        withdraw: [{ id: "d1", reason: "Gone." }],
      });
      const rescues = await wrapUp(run);
      expect(rescues).toEqual([]);
      expect(logged.some((line) => line.includes("decisions weren't updated"))).toBe(true);
      expect(logged.some((line) => line.includes("was no longer held"))).toBe(false);
    });

    it("logs and counts one rescue when the held decision was retired before the supersede was saved", async () => {
      const { run, model, logged } = harness({
        decisions: [held("d1", "Old plan.")],
        since: exchange,
        extra: { channel: { supersedWorldDecision: async () => false } },
      });
      model.decide.mockResolvedValueOnce({
        add: [{ statement: "New plan.", status: "standing", agreedBy: ["Owner", "Moulder"], supersedes: "d1", importance: 3, sources: [{ kind: "sensed", ids: ["obs-motion"] }] }],
        withdraw: [],
      });
      const rescues = await wrapUp(run);
      expect(logged.some((line) => line.includes("d1") && line.includes("was no longer held"))).toBe(true);
      expect(rescues).toHaveLength(1);
    });

    it("withdraws a held decision when nothing takes its place", async () => {
      const { run, model, retiredDecisions, addedDecisions } = harness({ decisions: [held("d1", "Old plan.")], since: exchange });
      model.decide.mockResolvedValueOnce({ add: [], withdraw: [{ id: "d1", reason: "Owner said never mind." }] });
      await run("wrap_up", {});
      expect(retiredDecisions).toEqual([[ENV, "d1", "Owner said never mind."]]);
      expect(addedDecisions).toEqual([]);
    });

    it("keeps one active decision for a question raised, settled and changed 15 times, with the chain's length and its latest three", async () => {
      let minute = 0;
      const at = () => new Date(Date.parse("2026-11-07T00:00:00.000Z") + (minute++) * 60_000).toISOString();
      const { active, store } = decisionStore(at);
      const { run, model } = harness({ since: exchange, extra: { channel: store } });
      let round = 0;
      model.decide.mockImplementation(async (input) => {
        const now = round++;
        // The question is raised first; then it is settled, and the answer changes back and forth.
        const add = now === 0
          ? { statement: "What is making the sound on the deck?", status: "open" as const, agreedBy: [], supersedes: "" }
          : { statement: `It is ${now % 2 === 1 ? "a cat" : "the wind"} on the deck.`, status: "standing" as const, agreedBy: ["Owner", "Moulder"], supersedes: input.decisions[0]?.id ?? "" };
        return { add: [{ ...add, importance: 4, sources: [{ kind: "told_by_member", ids: ["m4"] }, { kind: "told_by_mate", ids: ["m6"] }] }], withdraw: [] };
      });
      for (let n = 0; n < 15; n += 1) expect(await wrapUp(run)).toEqual([]);
      expect(active).toHaveLength(1);
      expect(active[0]).toMatchObject({ status: "standing", changes: 14, firstAt: "2026-11-07T00:00:00.000Z" });
      expect(active[0]!.history).toHaveLength(DECISION_HISTORY_GIVEN);

      await run("mate_turn", { mateId: "moulder", wake: "member", chain: 0 });
      const given = model.speak.mock.calls[0]![0].decisions;
      const clock = worldClock("Asia/Tokyo");
      expect(given).toHaveLength(1);
      expect(given[0]).toMatchObject({ text: active[0]!.statement, status: "standing", importance: 4, changes: 14, first: clock("2026-11-07T00:00:00.000Z"), since: clock(active[0]!.establishedAt) });
      expect(given[0]!.before).toHaveLength(3);
      expect(given[0]!.before[0]).toEqual({ text: active[0]!.history[0]!.statement, status: active[0]!.history[0]!.status, from: clock(active[0]!.history[0]!.establishedAt), until: clock(active[0]!.establishedAt) });
    });

    it("gives no Thought and no turn more than 8 decisions, and no more than 3 open ones", async () => {
      const many = Array.from({ length: 20 }, (_, n) => held(`d${n}`, `Decision ${n}.`, {
        // Ten open questions that matter most, so both caps bind.
        status: n < 10 ? "open" : "standing", agreedBy: n < 10 ? [] : ["Owner"], importance: n < 10 ? 5 : 1 + (n % 4),
        establishedAt: new Date(Date.parse("2026-11-01T00:00:00.000Z") + n * 3_600_000).toISOString(),
      }));
      const { run, model, turnInputs } = harness({ decisions: many });
      model.think.mockImplementation(async () => ({ urgeStep: "new_and_matters_now", urge: 1, importance: 3, reason: "r", text: "t", cites: [] }));
      const told = { id: "l2", kind: "told" as const, source: "Owner", summary: "Anyone awake?", at: "2026-11-07T01:01:00.000Z", from: "member" as const };
      await run("perceive", { perception: told, receiverMateIds: ["moulder", "deep-focus", "scullery"], momentId: "moment-1", mateLines: 0 });
      await run("mate_turn", { mateId: "moulder", wake: "member", chain: 0 });
      const inputs = [...model.think.mock.calls.map((call) => call[0].decisions), ...model.speak.mock.calls.map((call) => call[0].decisions)];
      expect(inputs.length).toBeGreaterThan(1);
      for (const decisions of inputs) {
        expect(decisions).toHaveLength(8);
        expect(decisions.filter((decision) => decision.status === "open")).toHaveLength(3);
      }
      expect(turnInputs.length).toBeGreaterThan(0);
      for (const record of turnInputs) {
        const listed = (record.inputsJson as { kind: string; status?: string }[]).filter((item) => item.kind === "decision");
        expect(listed.length).toBeLessThanOrEqual(8);
        expect(listed.filter((item) => item.status === "open").length).toBeLessThanOrEqual(3);
      }
    });

    it("gives every Mate turn and Thought the same decisions, in the World's clock", async () => {
      const { run, model } = harness({ decisions: [held("d1", "Stay inside.", { importance: 4 })] });
      model.think.mockResolvedValueOnce({ urgeStep: "new", urge: 1, importance: 3, reason: "It matters.", text: "Something.", cites: [] });
      await run("perceive", { perception: { id: "obs-motion", from: "reading", kind: "sensed", source: "Deck cam", summary: "Motion.", at: "2026-11-07T02:14:00.000Z" }, receiverMateIds: ["deep-focus"], momentId: "moment-1", mateLines: 0 });
      await run("mate_turn", { mateId: "deep-focus", wake: "member", chain: 0 });
      const clock = worldClock("Asia/Tokyo");
      const thoughtDecisions = model.think.mock.calls[0]?.[0]?.decisions;
      expect(thoughtDecisions).toEqual([{
        text: "Stay inside.", status: "standing", agreed_by: ["Owner", "Moulder"], importance: 4,
        since: clock("2026-11-06T00:00:00.000Z"), changes: 0, first: clock("2026-11-06T00:00:00.000Z"), before: [],
      }]);
      expect(model.speak.mock.calls.at(-1)?.[0]?.decisions).toEqual(thoughtDecisions);
    });

    it("lists each given decision in the turn's input record, by kind, status and words, after the facts", async () => {
      const { run, turnInputs } = harness({
        facts: [{ id: "f1", statement: "The deck light is on.", sources: [], establishedAt: "2026-11-06T00:00:00.000Z", importance: 3, history: [], changes: 0, firstAt: "2026-11-06T00:00:00.000Z" }],
        decisions: [held("d1", "Stay inside tonight.", { importance: 4 }), held("d2", "What is on the deck?", { status: "open", agreedBy: [], importance: 3 })],
      });
      await run("mate_turn", { mateId: "moulder", wake: "member", chain: 0 });
      const items = turnInputs[0]!.inputsJson as { kind: string }[];
      expect(items.filter((item) => item.kind === "decision")).toEqual([
        { kind: "decision", status: "standing", text: "Stay inside tonight." },
        { kind: "decision", status: "open", text: "What is on the deck?" },
      ]);
      const lastFact = items.map((item) => item.kind).lastIndexOf("fact");
      expect(lastFact).toBeGreaterThanOrEqual(0);
      expect(items.findIndex((item) => item.kind === "decision")).toBeGreaterThan(lastFact);
    });
  });

  describe("Consolidation", () => {
    const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
    const stored = (id: string, createdAt: string, extra: Record<string, unknown> = {}) => ({
      id, title: id, createdAt, recollection: [{ text: `Visit ${id}`, label: "fact", citations: [] }],
      sources: [{ kind: "sensed", observationId: `obs-${id}` }], importance: 3, about: ["shelf"], from: createdAt, to: createdAt, ...extra,
    });
    /** Runs work with the first crew member's continuity replaced for its duration. */
    const withContinuity = async (continuity: Record<string, unknown>, work: () => Promise<void>) => {
      const original = crew[0]!;
      crew[0] = { ...original, continuity };
      try { await work(); } finally { crew[0] = original; }
    };
    const lines = [4, 5, 6].map((n) => ({
      id: `m${n}`, sequence: n, senderKind: "mate", senderMateId: "moulder", senderLabel: "Moulder", body: "A figure at the shelf.", observationIds: [],
      createdAt: "2026-11-07T02:20:00.000Z",
    }));

    it("shows the model the Mate's active Memories, applies its answer, and saves with the version it read", async () => {
      const { run, model, continuities } = harness();
      model.consolidate.mockResolvedValueOnce({ beliefs: [], mergeBeliefs: [], merge: [{ keep: "a", retire: ["b"] }], lower: [], contradicted: [] });
      await withContinuity({ memories: [stored("a", hoursAgo(5)), stored("b", hoursAgo(4))] }, () => run("consolidate", { mateId: "moulder" }));
      expect(model.consolidate.mock.calls[0]![0]).toMatchObject({ mate: { name: "Moulder" }, unconsolidated: ["a", "b"], memories: [{ id: "a" }, { id: "b" }] });
      const [, mateId, saved, version] = continuities[0] as [string, string, { memories: { id: string; retired?: { reason: string } }[] }, number];
      expect(mateId).toBe("moulder");
      expect(version).toBe(1);
      expect(saved.memories.find((m) => m.id === "b")?.retired?.reason).toBe("merged");
    });

    it("reads again and applies the same answer once if the Mate changed meanwhile, then gives up", async () => {
      const retry = harness({ saves: [false, true] });
      retry.model.consolidate.mockResolvedValueOnce({ beliefs: [], mergeBeliefs: [], merge: [{ keep: "a", retire: ["b"] }], lower: [], contradicted: [] });
      await withContinuity({ memories: [stored("a", hoursAgo(5)), stored("b", hoursAgo(4))] }, () => retry.run("consolidate", { mateId: "moulder" }));
      expect(retry.continuities).toHaveLength(2);
      expect(retry.model.consolidate).toHaveBeenCalledTimes(1);

      const giveUp = harness({ saves: [false, false] });
      await withContinuity({ memories: [stored("a", hoursAgo(5))] }, () => giveUp.run("consolidate", { mateId: "moulder" }));
      expect(giveUp.continuities).toHaveLength(2);
      expect(giveUp.model.consolidate).toHaveBeenCalledTimes(1);
    });

    it("does nothing for a Mate with nothing new to look at", async () => {
      const { run, model, continuities } = harness();
      await withContinuity({ memories: [stored("a", hoursAgo(5))], consolidatedThrough: hoursAgo(1) }, () => run("consolidate", { mateId: "moulder" }));
      expect(model.consolidate).not.toHaveBeenCalled();
      expect(continuities).toEqual([]);
    });

    it("queues one Consolidation per Mate from a wrap-up that leaves 8 unseen Memories, and none below that", async () => {
      const eight = Array.from({ length: 8 }, (_, i) => stored(`m${i}`, hoursAgo(3)));
      const many = harness({ since: lines });
      await withContinuity({ memories: eight }, () => many.run("wrap_up", {}));
      expect(many.queued.filter((work) => work.kind === "consolidate")).toEqual([
        expect.objectContaining({ payload: { mateId: "moulder" }, dedupeKey: "consolidate:moulder" }),
      ]);
      const few = harness({ since: lines });
      await withContinuity({ memories: eight.slice(0, 2) }, () => few.run("wrap_up", {}));
      expect(few.queued.filter((work) => work.kind === "consolidate")).toEqual([]);
    });

    it("consolidates a Mate at its limit before saving the new memory", async () => {
      const full = Array.from({ length: ACTIVE_MEMORIES_MAX }, (_, i) => stored(`m${i}`, hoursAgo(30 + i)));
      const { run, model, continuities } = harness({ since: lines, persistSaves: true });
      await withContinuity({ memories: full, consolidatedThrough: hoursAgo(1) }, () => run("wrap_up", {}));
      expect(model.consolidate).toHaveBeenCalledTimes(1);
      expect(model.consolidate.mock.invocationCallOrder[0]!).toBeLessThan(model.reflect.mock.invocationCallOrder[0]!);
      const moulderSaves = continuities.filter((args) => args[1] === "moulder").map((args) => args[2] as { memories: { retired?: unknown }[] });
      // The first save is Consolidation's, which left a place free; the second adds the new memory.
      expect(moulderSaves[0]!.memories.filter((m) => m.retired === undefined)).toHaveLength(ACTIVE_MEMORIES_MAX - 1);
      expect(moulderSaves[1]!.memories.filter((m) => m.retired === undefined)).toHaveLength(ACTIVE_MEMORIES_MAX);
    });

    it("queues, on a Heartbeat, a Consolidation for a Mate with a Memory Consolidation has not seen for a day", async () => {
      const { run, queued } = harness({ scenario: "Dead Reckoning." });
      await withContinuity({ memories: [stored("old", hoursAgo(30))] }, () => run("heartbeat", {}));
      expect(queued).toContainEqual(expect.objectContaining({ kind: "consolidate", payload: { mateId: "moulder" }, dedupeKey: "consolidate:moulder" }));
      const quiet = harness({ scenario: "Dead Reckoning." });
      await withContinuity({ memories: [stored("fresh", hoursAgo(2))] }, () => quiet.run("heartbeat", {}));
      expect(quiet.queued.filter((work) => work.kind === "consolidate")).toEqual([]);
    });
  });

  it("waits for more before folding in an exchange that barely happened", async () => {
    const { run, model } = harness({ since: [{ id: "m1", sequence: 1, senderKind: "member", senderMateId: null, senderLabel: "Owner",
      body: "Hello?", observationIds: [], createdAt: "2026-11-07T02:20:00.000Z" }] });
    await run("wrap_up", {});
    expect(model.summarize).not.toHaveBeenCalled();
  });

  it("lets a conversation going on carry on instead of starting another on a Heartbeat", async () => {
    const { run, model } = harness({ scenario: "Dead Reckoning.", recentAt: new Date().toISOString() });
    await run("heartbeat", {});
    expect(model.heartbeat).not.toHaveBeenCalled();
  });

  it("lets an uneventful Heartbeat pass silently, and skips Worlds without a Scenario", async () => {
    const quiet = harness();
    await quiet.run("heartbeat", {});
    expect(quiet.model.heartbeat).not.toHaveBeenCalled();

    const cottage = harness({ scenario: "Moulder does rounds looking for bugs and deer." });
    await cottage.run("heartbeat", {});
    expect(cottage.model.heartbeat.mock.calls[0]![0].readings).toEqual([
      // Told in the World's own clock: 03:00 UTC is noon in Tokyo.
      { id: "obs-damp", source: "Humidity sensor", summary: "reading 86%", at: "Sat 7 Nov 12:00" },
    ]);
    expect([...cottage.posted, ...cottage.queued]).toEqual([]);

    cottage.model.heartbeat.mockResolvedValueOnce({ mateId: "moulder", request: "Moulder, do your rounds of the sunroom." });
    await cottage.run("heartbeat", {});
    // The request reaches only Moulder, as a Perception he may ignore (Decision 3); no turn is forced.
    expect(cottage.queued).toEqual([expect.objectContaining({
      kind: "perceive", payload: expect.objectContaining({
        heartbeat: true, receiverMateIds: ["moulder"], mateLines: 0,
        perception: expect.objectContaining({ kind: "told", from: "director", summary: "Moulder, do your rounds of the sunroom." }),
      }),
    })]);
    expect(cottage.posted.at(-1)).toMatchObject({ senderKind: "director", body: "Moulder, do your rounds of the sunroom." });
  });

  describe("movement", () => {
    const settings = resolveMovementSettings(ROOMBA_960_BOUNDED_MOVEMENT_POLICY, {}, null);
    if (!settings.accepted) throw new Error("defaults must resolve");
    const mover: ChannelMate = {
      ...crew[0]!,
      body: {
        ...roomba,
        capabilities: [
          ...roomba.capabilities,
          { name: "local.action.bounded-movement-sequence", kind: "physical_action", summary: "Move in short bounded steps.", status: "available" as const },
        ],
      },
    };
    const cast = [mover, crew[1]!, crew[2]!];
    const completed = {
      id: "a1", finished: true,
      response: { sequenceExecutionResult: { terminalReason: "complete", stepMeasurements: [
        { position: 1, linearDistance: { value: 487, unit: "millimetres" }, turn: { value: 0.5, unit: "degrees" } },
        { position: 2, linearDistance: { value: 3, unit: "millimetres" }, turn: { value: 46, unit: "degrees" } },
      ] } },
    };
    const loop = { id: "loop-1", used: 1, budget: 10, approval: "loop_request" as const, sequences: [completed] };
    const body = {
      movementCapability: {
        state: async () => ({ providerId: "p-roomba", modelSlug: "irobot-roomba-960", config: {
          ownerRequestRevision: 1, appliedRevision: 1, enabledRequested: true, enabledApplied: true, readiness: "available",
          validationResult: "passed", activeSettings: settings.settings, requestedSettings: settings.settings, reportedStatus: null,
          driverRevision: "driver-v1", validationKey: "k", requestedAt: null, appliedAt: null, reportedAt: null,
        } }),
        proposalInputs: async () => ({
          providerId: "p-roomba", modelSlug: "irobot-roomba-960", paused: false, enabledRequested: true, enabledApplied: true,
          ownerRequestRevision: 1, appliedRevision: 1, activeSettings: settings.settings, registryRevision: ROOMBA_960_BOUNDED_MOVEMENT_POLICY.registryRevision,
          driverRevision: "driver-v1", validationKey: "k", compatibleReturnCapabilityId: "ret", readiness: "available", passedValidationKey: "k",
        }),
      },
      // Read through app.mate_return_status: the character agent can't read the board's report directly.
      returnPolicy: { mateReturnStatus: async () => ({ movement: { phase: "moving" } }) },
    };
    const sequence = { steps: [{ kind: "turn", direction: "left", headingChange: { value: 47, unit: "degrees" }, speed: { value: 50, unit: "mm/s" } }] };

    it("tells a Moving_Mate its limits, where its Body is, and its open loop with the measured result of each move", async () => {
      const { run, model } = harness({ crew: cast, extra: { ...body, deviceActions: { openLoop: async () => loop } } });
      await run("mate_turn", { mateId: "moulder", wake: "member", chain: 0 });
      await run("mate_turn", { mateId: "deep-focus", wake: "member", chain: 0 });
      const movement = model.speak.mock.calls[0]![0].mate.movement!;
      expect(movement.bodyState).toBe("waiting_away");
      expect(movement.limits).toEqual(expect.arrayContaining(["Movement is ready.", expect.stringMatching(/^forward distance: up to \d+ /u)]));
      expect(movement.loop).toEqual({ used: 1, budget: 10, moves: ["Move 1: finished every step; measured 490 millimetres and 46.5 degrees."] });
      // Only a Body that can move is told about movement.
      expect(model.speak.mock.calls[1]![0].mate.movement).toBeUndefined();
    });

    it("tells a Moving_Mate the exact step words, units and ranges its Body accepts", async () => {
      const { run, model } = harness({ crew: cast, extra: { ...body, deviceActions: { openLoop: async () => null } } });
      await run("mate_turn", { mateId: "moulder", wake: "member", chain: 0 });
      const steps = model.speak.mock.calls[0]![0].mate.movement!.steps!;
      expect(steps.straight).toMatchObject({ unit: "mm", most: { forward: 1500, reverse: 200 } });
      expect(steps.turn).toMatchObject({ unit: "degrees", max: 180 });
      expect(steps.speed.unit).toBe("mm/s");
    });

    it("gives the Mate whose Body waits after a move the next turn, however little it wants to speak", async () => {
      const look: ChannelObservation = {
        id: "obs-look", providerId: "p-roomba", providerAlias: "Moulder's chassis", observationType: "local.telemetry.look-again",
        fact: { capability: "local.telemetry.look-again", askedFor: "a1", summary: "Moved back 200 mm and turned 180 degrees." }, at: "2026-11-07T02:14:00.000Z", mediaIds: [],
      };
      const perception = { id: "obs-look", kind: "sensed" as const, source: "Moulder's chassis", summary: "Moved back 200 mm.", at: look.at, from: "reading" as const };
      const quiet = async (input: ThoughtInput): Promise<MateThought> => ({ urgeStep: "nothing", urge: 0.1, importance: 2, reason: "r", text: `${input.mate.name} watches.`, cites: [] });
      for (const [open, speaks] of [[loop, 1], [null, 0]] as const) {
        const { run, model } = harness({ crew: cast, observations: [look], extra: { ...body, deviceActions: { openLoop: async () => open } } });
        model.think.mockImplementation(quiet);
        await run("perceive", { perception, receiverMateIds: ["moulder"], momentId: "moment-look", mateLines: 0 });
        // With its loop open, Moulder decides the next move; with none, a low Urge keeps it quiet as usual.
        expect(model.speak).toHaveBeenCalledTimes(speaks);
        if (speaks === 1) {
          expect(model.speak.mock.calls[0]![0].mate.name).toBe("Moulder");
          // Its answer must carry its next move or end the loop.
          expect(model.speak.mock.calls[0]![0].mate.movement?.mustMove).toBe(true);
        }
      }
    });

    it("gives a Moving_Mate one more turn when its turn after a look left the open loop with no next move, and only then", async () => {
      const look: ChannelObservation = {
        id: "obs-look", providerId: "p-roomba", providerAlias: "Moulder's chassis", observationType: "local.telemetry.look-again",
        fact: { capability: "local.telemetry.look-again", askedFor: "a1", summary: "Moved forward 300 mm." }, at: "2026-11-07T02:14:00.000Z", mediaIds: [],
      };
      const perception = { id: "obs-look", kind: "sensed" as const, source: "Moulder's chassis", summary: "Moved forward 300 mm.", at: look.at, from: "reading" as const };
      const next = { id: "a2", providerId: "p-roomba", capability: "local.action.bounded-movement-sequence", requestedBy: "mate" as const,
        approvalStatus: "approved" as const, commandStatus: "not_claimed" as const, outcome: null, reason: null, cited: [], command: null,
        response: null, blockedReason: null, createdAt: look.at, finishedAt: null, channelMessageId: null, purpose: "p", label: "move", resultMediaIds: [] };
      for (const [latest, retried] of [[[], true], [[next], false]] as const) {
        const { run, model, queued } = harness({ crew: cast, observations: [look], extra: { ...body, deviceActions: {
          openLoop: async () => loop, latest: async () => latest,
        } } });
        model.think.mockImplementation(async (input: ThoughtInput): Promise<MateThought> => ({ urgeStep: "nothing", urge: 0.1, importance: 2, reason: "r", text: `${input.mate.name} watches.`, cites: [] }));
        // It talks and sends no move.
        model.speak.mockImplementation(async () => ({ say: "Still rolling.", addressMateIds: [], showImage: false, picture: null, propose: null }));
        await run("perceive", { perception, receiverMateIds: ["moulder"], momentId: "moment-look", mateLines: 0 });
        const again = queued.filter((work) => work.kind === "mate_turn");
        if (retried) {
          expect(again).toEqual([expect.objectContaining({
            payload: { mateId: "moulder", wake: "trigger", observationId: "obs-look", request: KEEP_MOVING_REQUEST }, dedupeKey: "keep-moving:obs-look" })]);
        } else {
          expect(again).toEqual([]);
        }
      }
    });

    it("tells a Moving_Mate which way its camera faces, and marks senses that take pictures", async () => {
      const withCamera: ChannelMate = { ...mover, body: { ...mover.body!, capabilities: [...mover.body!.capabilities,
        { name: "pi.camera.frame-observation", kind: "read", summary: "A still from its camera.", status: "available" as const, facing: "rear" }] } };
      const { run, model } = harness({ crew: [withCamera, crew[1]!, crew[2]!], extra: { ...body, deviceActions: { openLoop: async () => null } } });
      await run("mate_turn", { mateId: "moulder", wake: "member", chain: 0 });
      expect(model.speak.mock.calls[0]![0].mate.senses).toContainEqual(expect.objectContaining({ what: "A still from its camera.", working: true, takesPictures: true, facing: "rear" }));
    });

    it("tells a Mate whether its Body is home or returning, and that it has no open loop", async () => {
      for (const [status, expected] of [[{ movement: { phase: "return_in_progress" } }, "returning"], [{ movement: { phase: "returned" } }, "home"], [null, "unknown"]] as const) {
        const { run, model } = harness({ crew: cast, extra: {
          ...body, returnPolicy: { mateReturnStatus: async () => status }, deviceActions: { openLoop: async () => null },
        } });
        await run("mate_turn", { mateId: "moulder", wake: "member", chain: 0 });
        expect(model.speak.mock.calls[0]![0].mate.movement).toMatchObject({ bodyState: expected, loop: null });
      }
    });

    it("stores a move with the grounds it cited, labelled, and what it hoped to see", async () => {
      const stored: Record<string, unknown>[] = [];
      const { run, model } = harness({ crew: cast, extra: { ...body, deviceActions: { openLoop: async () => null, proposeBoundedMovement: async (record: Record<string, unknown>) => { stored.push(record); return "a2"; } } } });
      model.speak.mockResolvedValueOnce({ say: "Turning to look.", addressMateIds: [], showImage: false, picture: null,
        propose: { action: "local.action.bounded-movement-sequence", seconds: 30, sequence, grounds: ["l2"], intendedResult: "See what is nearby." } });
      await run("mate_turn", { mateId: "moulder", wake: "member", chain: 0, askedIn: "l2" });
      expect(stored).toEqual([expect.objectContaining({
        askedIn: "l2", grounds: [{ id: "l2", label: "Owner: Anyone awake?" }], intendedResult: "See what is nearby.",
      })]);
    });

    it("ends the loop when the Mate says so, without moving", async () => {
      const ended: unknown[][] = [];
      const { run, model } = harness({ crew: cast, extra: { ...body, deviceActions: { openLoop: async () => loop, endLoop: async (...args: unknown[]) => { ended.push(args); return "a3"; } } } });
      model.speak.mockResolvedValueOnce({ say: "There it is.", addressMateIds: [], showImage: false, picture: null,
        propose: { action: "local.action.bounded-movement-sequence", seconds: 30, endLoop: true } });
      await run("mate_turn", { mateId: "moulder", wake: "trigger", chain: 0 });
      expect(ended).toEqual([[ENV, "moulder", "There it is.", "msg-1"]]);
    });

    it("closes the loop and says why when the budget is reached", async () => {
      const closed: unknown[][] = [];
      const { run, model, posted } = harness({ crew: cast, extra: { ...body, deviceActions: {
        openLoop: async () => loop,
        proposeBoundedMovement: async () => { throw new DeviceActionError("not_allowed", "Its movement loop has reached its limit of 10 moves."); },
        closeLoop: async (...args: unknown[]) => { closed.push(args); },
      } } });
      model.speak.mockResolvedValueOnce({ say: "Once more.", addressMateIds: [], showImage: false, picture: null,
        propose: { action: "local.action.bounded-movement-sequence", seconds: 30, sequence, grounds: ["l2"], intendedResult: "See it." } });
      await run("mate_turn", { mateId: "moulder", wake: "trigger", chain: 0 });
      expect(closed).toEqual([[ENV, "p-roomba", "budget"]]);
      expect(posted.at(-1)).toMatchObject({ senderKind: "director", body: expect.stringContaining("reached its limit of 10 moves") });
    });

    it("treats a member's stop request to a Moving_Mate as stopping its loop, before it answers", async () => {
      const stopped: unknown[][] = [];
      const stopping = { deviceActions: { openLoop: async () => null, stopLoop: async (...args: unknown[]) => { stopped.push(args); return true; } } };
      const { run } = harness({
        crew: cast, extra: { ...body, ...stopping },
        recent: [{ id: "m9", senderKind: "member", senderLabel: "Owner", body: "Moulder, stop there.", createdAt: "2026-11-07T01:02:00.000Z" }],
      });
      await run("mate_turn", { mateId: "moulder", wake: "member", chain: 0, askedIn: "m9" });
      expect(stopped).toEqual([[ENV, "p-roomba", "m9"]]);
      // Any other message leaves it alone.
      stopped.length = 0;
      const other = harness({ crew: cast, extra: { ...body, ...stopping } });
      await other.run("mate_turn", { mateId: "moulder", wake: "member", chain: 0, askedIn: "l2" });
      expect(stopped).toEqual([]);
    });

    it("links a Look_Again to its sequence, wakes its own Mate whatever the owner's settings, and ends the loop only when it ended some other way than completing or a guard stop", async () => {
      const linked: unknown[][] = [];
      const closed: unknown[][] = [];
      const look = (fact: Record<string, unknown>): ChannelObservation => ({
        id: "obs-look", providerId: "p-roomba", providerAlias: "Moulder's chassis", observationType: "local.telemetry.look-again",
        fact: { capability: "local.telemetry.look-again", askedFor: "a1", summary: "Moved back 487 mm.", ...fact }, at: "2026-11-07T02:14:00.000Z", mediaIds: ["media-9"],
      });
      for (const [fact, closes] of [
        [{ terminalReason: "completed" }, []],
        // A guard stop and a failed look leave the loop open: the Mate chooses the next move from where it stopped.
        [{ terminalReason: "guard_failure" }, []],
        [{ terminalReason: "hard_limit" }, [[ENV, "p-roomba", "not_completed"]]],
        [{ terminalReason: "stale" }, [[ENV, "p-roomba", "stale"]]],
        [{ terminalReason: "completed", lookFailed: true }, []],
      ] as const) {
        linked.length = 0;
        closed.length = 0;
        const { run, queued } = harness({ crew: cast, observations: [look(fact)], extra: {
          channel: { routing: async () => ({
            providerAlias: "Moulder's chassis", mateId: "moulder", triggerSettings: { "local.telemetry.look-again": { enabled: false } },
            capabilities: mover.body!.capabilities,
          }) },
          deviceActions: { linkLookAgain: async (...args: unknown[]) => { linked.push(args); }, closeLoop: async (...args: unknown[]) => { closed.push(args); } },
        } });
        await run("observation", { observationId: "obs-look" });
        expect(linked).toEqual([["a1", "obs-look"]]);
        expect(closed).toEqual(closes);
        expect(queued).toEqual([expect.objectContaining({ kind: "perceive", payload: expect.objectContaining({ receiverMateIds: ["moulder"], perception: expect.objectContaining({ id: "obs-look", kind: "sensed" }) }) })]);
      }
    });

    it("passes a Director's move or look ask to the Mate as its request: a pointer in the Direction line and in the Perception", async () => {
      const ask = { kind: "move" as const, grounds: ["l2"], question: "Where is the stool?" };
      const { run, queued, posted, model } = harness({ crew: cast, extra: body, scenario: "Watch the house." });
      model.heartbeat.mockResolvedValueOnce({ mateId: "moulder", request: "Look around.", ask });
      await run("heartbeat", {});
      const pointer = "Asked to move: Where is the stool? (because: Owner: Anyone awake?)";
      expect(queued.at(-1)).toMatchObject({ kind: "perceive", payload: { heartbeat: true, receiverMateIds: ["moulder"], perception: { summary: pointer } } });
      expect(posted.at(-1)).toMatchObject({ senderKind: "director", body: expect.stringContaining("Asked to move: Where is the stool?") });
    });
  });
});

describe("a Perception: every Mate thinks, and the one who most wants to speak does", () => {
  const owner = { id: "l2", kind: "told" as const, source: "Owner", summary: "Anyone awake?", at: "2026-11-07T01:01:00.000Z", from: "member" as const };
  const everyone = ["moulder", "deep-focus", "scullery"];
  const job = (more: Record<string, unknown> = {}) => ({ perception: owner, receiverMateIds: everyone, momentId: "moment-1", mateLines: 0, ...more });
  /** Each Mate's Urge by name. */
  const urges = (by: Record<string, number>) => async (input: ThoughtInput): Promise<MateThought> => ({
    urgeStep: stepAt(by[input.mate.name] ?? 0), urge: by[input.mate.name] ?? 0, importance: 3, reason: `${input.mate.name}'s reason`, text: `${input.mate.name} thinks.`, cites: [],
  });

  it("keeps a Thought for every Mate and gives no one a line when no scaled Urge reaches the Speak_Threshold", async () => {
    const { run, model, thoughts, posted, queued } = harness();
    model.think.mockImplementation(urges({ Moulder: 0.5, "Deep Focus": 0.59, Scullery: 0.1 }));
    await run("perceive", job());
    expect(model.think).toHaveBeenCalledTimes(3);
    expect(thoughts.map((thought) => thought.mateId).sort()).toEqual([...everyone].sort());
    expect(model.speak).not.toHaveBeenCalled();
    expect(posted).toEqual([]);
    expect(queued).toEqual([expect.objectContaining({ kind: "wrap_up" })]);
  });

  it("scales each Urge by the Mate's Talkativeness, and never tells the Mate its own", async () => {
    const cast = crew.map((mate) => ({ ...mate, profile: { ...mate.profile, talkativeness: mate.id === "moulder" ? 1.5 : mate.id === "scullery" ? 0.5 : 1 } }));
    const { run, model, thoughts } = harness({ crew: cast });
    model.think.mockImplementation(urges({ Moulder: 0.4, "Deep Focus": 0.55, Scullery: 1 }));
    // Unprompted speech: a reading, not a member's line.
    await run("perceive", { ...job(), perception: { id: "obs-motion", kind: "sensed", source: "Deck cam", summary: "Motion on the east rail.", at: owner.at, from: "reading" } });
    expect(thoughts.map((thought) => [thought.mateId, thought.urge, thought.scaledUrge])).toEqual(expect.arrayContaining([
      ["moulder", 0.4, 0.6], ["deep-focus", 0.55, 0.55], ["scullery", 1, 0.5],
    ]));
    // Only Moulder reaches the threshold (0.6), so only he speaks.
    expect(model.speak).toHaveBeenCalledTimes(1);
    expect(model.speak.mock.calls[0]![0].mate.name).toBe("Moulder");
    expect(JSON.stringify(model.think.mock.calls)).not.toContain("alkativeness");
  });

  it("does not scale a Mate's Urge by Talkativeness when a member's message is the Perception", async () => {
    const cast = crew.map((mate) => ({ ...mate, profile: { ...mate.profile, talkativeness: mate.id === "moulder" ? 0.5 : 1 } }));
    const { run, model, thoughts } = harness({ crew: cast });
    model.think.mockImplementation(urges({ Moulder: 0.7, "Deep Focus": 0.1, Scullery: 0.1 }));
    await run("perceive", job({ receiverMateIds: ["moulder", "deep-focus", "scullery"] }));
    expect(thoughts.find((thought) => thought.mateId === "moulder")).toMatchObject({ urge: 0.7, scaledUrge: 0.7 });
    // A quiet Mate (0.5) with Urge 0.7 would have scaled to 0.35 and stayed silent; on a member's message it speaks.
    expect(model.speak).toHaveBeenCalledTimes(1);
    expect(model.speak.mock.calls[0]![0].mate.name).toBe("Moulder");
  });

  it("lets the highest scaled Urge speak from its Thought, marks the Thought spoke, and hands its line to the others as the next Perception", async () => {
    const { run, model, thoughts, posted, queued } = harness();
    model.think.mockImplementation(urges({ Moulder: 0.7, "Deep Focus": 0.9, Scullery: 0.65 }));
    await run("perceive", job());
    expect(model.speak).toHaveBeenCalledTimes(1);
    const input = model.speak.mock.calls[0]![0];
    expect(input.mate.name).toBe("Deep Focus");
    expect(input.thought).toEqual({ urgeStep: "new_and_matters_now", urge: 0.9, importance: 3, reason: "Deep Focus's reason", text: "Deep Focus thinks.", cites: [] });
    expect(posted).toEqual([expect.objectContaining({ senderKind: "mate", senderMateId: "deep-focus", wakeReason: "member" })]);
    expect(thoughts.find((thought) => thought.mateId === "deep-focus")).toMatchObject({ spoke: true, channelMessageId: "msg-1" });
    expect(thoughts.filter((thought) => thought.spoke)).toHaveLength(1);
    // The line is the next Perception for the Mates who did not speak, in the same Moment.
    expect(queued).toEqual([expect.objectContaining({
      kind: "perceive", dedupeKey: "perceive:msg-1",
      payload: expect.objectContaining({ receiverMateIds: ["moulder", "scullery"], momentId: "moment-1", mateLines: 1, perception: expect.objectContaining({ id: "msg-1", from: "mate", kind: "told" }) }),
    })]);
  });

  it("orders Mates with the same scaled Urge by Mate id", async () => {
    const { run, model } = harness();
    model.think.mockImplementation(urges({ Moulder: 0.8, "Deep Focus": 0.8, Scullery: 0.8 }));
    await run("perceive", job());
    expect(model.speak.mock.calls[0]![0].mate.id).toBe("deep-focus");
  });

  it("has a Mate with no Body think about a Channel line like the others", async () => {
    const { run, model } = harness();
    model.think.mockImplementation(urges({ Scullery: 0.9 }));
    await run("perceive", job());
    expect(model.think.mock.calls.map((call) => call[0].mate.name).sort()).toEqual(["Deep Focus", "Moulder", "Scullery"]);
    expect(model.speak.mock.calls[0]![0].mate).toMatchObject({ name: "Scullery", body: null });
  });

  it("does nothing more when a Mate already spoke for the Perception (a retried job)", async () => {
    const { run, model, posted, queued } = harness({ thoughts: [{ mateId: "moulder", perceptionId: "l2", urge: 0.9, scaledUrge: 0.9, spoke: true }] });
    await run("perceive", job());
    expect(model.think).not.toHaveBeenCalled();
    expect(model.speak).not.toHaveBeenCalled();
    expect(posted).toEqual([]);
    expect(queued).toEqual([]);
  });

  it("ends a Moment at the cap: the sixth Mate line is not delivered, and the cap is recorded with it", async () => {
    const { run, model, posted, queued } = harness();
    model.think.mockImplementation(urges({ Moulder: 0.9, "Deep Focus": 0.1, Scullery: 0.1 }));
    await run("perceive", job({ mateLines: 4 }));
    expect(queued).toEqual([expect.objectContaining({ kind: "perceive", payload: expect.objectContaining({ mateLines: 5 }) })]);
    expect(posted[0]).not.toHaveProperty("request.momentCapped");

    const capped = harness();
    capped.model.think.mockImplementation(urges({ Moulder: 0.9, "Deep Focus": 0.1, Scullery: 0.1 }));
    await capped.run("perceive", job({ mateLines: 5 }));
    expect(capped.posted).toEqual([expect.objectContaining({ senderMateId: "moulder", request: expect.objectContaining({ momentCapped: true }) })]);
    expect(capped.queued).toEqual([expect.objectContaining({ kind: "wrap_up" })]);
  });

  it("keeps a shown picture and the cap together in the line's request", async () => {
    const { run, model, posted } = harness();
    model.think.mockImplementation(urges({ "Deep Focus": 0.9 }));
    await run("perceive", { ...job({ mateLines: 5 }), perception: { id: "obs-motion", kind: "sensed", source: "Deck cam", summary: "Motion on the east rail.", at: owner.at, from: "reading" }, receiverMateIds: ["deep-focus"] });
    expect(posted[0]).toMatchObject({ request: { picture: "A large dark animal by the east rail.", momentCapped: true } });
  });

  it("lets a Mate ignore a Heartbeat's request, and answer it when its Urge is high enough", async () => {
    const heartbeat = { ...job(), receiverMateIds: ["moulder"], heartbeat: true, perception: { ...owner, id: "d1", source: "Director", from: "director" as const, summary: "Do your rounds." } };
    const quiet = harness();
    quiet.model.think.mockImplementation(urges({ Moulder: 0.2 }));
    await quiet.run("perceive", heartbeat);
    expect(quiet.model.think).toHaveBeenCalledTimes(1);
    expect(quiet.model.speak).not.toHaveBeenCalled();
    expect(quiet.thoughts).toHaveLength(1);

    const willing = harness();
    willing.model.think.mockImplementation(urges({ Moulder: 0.8 }));
    await willing.run("perceive", heartbeat);
    expect(willing.model.speak.mock.calls[0]![0]).toMatchObject({ wake: "heartbeat", request: "Do your rounds." });
  });

  it("keeps the Thoughts that worked when one fails, thinks again only for the Mate that failed, and on the last attempt goes on without it", async () => {
    const { run, model, thoughts, posted } = harness();
    const by = urges({ Moulder: 0.7, "Deep Focus": 0.1, Scullery: 0.1 });
    model.think.mockImplementation(async (input) => {
      if (input.mate.name === "Scullery") throw new Error("timed out");
      return by(input);
    });
    await expect(run("perceive", job(), 1)).rejects.toThrow("Scullery could not think");
    expect(thoughts.map((thought) => thought.mateId).sort()).toEqual(["deep-focus", "moulder"]);
    expect(model.speak).not.toHaveBeenCalled();

    model.think.mockClear();
    await expect(run("perceive", job(), 2)).rejects.toThrow("Scullery could not think");
    expect(model.think.mock.calls.map((call) => call[0].mate.name)).toEqual(["Scullery"]);

    // The last of the 3 attempts: Scullery is kept with no Thought, and the other Thoughts and the line stand.
    await run("perceive", job(), 3);
    expect(thoughts.map((thought) => thought.mateId).sort()).toEqual(["deep-focus", "moulder"]);
    expect(posted).toEqual([expect.objectContaining({ senderMateId: "moulder" })]);
    expect(thoughts.find((thought) => thought.mateId === "moulder")).toMatchObject({ spoke: true });
  });

  it("retries a failing line, and after the last attempt that Perception ends with no line", async () => {
    const { run, model, posted, queued, thoughts } = harness();
    model.think.mockImplementation(urges({ Moulder: 0.9 }));
    model.speak.mockRejectedValue(new Error("timed out"));
    await expect(run("perceive", job(), 1)).rejects.toThrow("timed out");
    await expect(run("perceive", job(), 2)).rejects.toThrow("timed out");
    await run("perceive", job(), 3);
    expect(posted).toEqual([]);
    expect(queued).toEqual([expect.objectContaining({ kind: "wrap_up" })]);
    // The Thoughts are kept, so the retries did not think again.
    expect(model.think).toHaveBeenCalledTimes(3);
    expect(thoughts.every((thought) => thought.spoke === false)).toBe(true);
  });

  it("proposes no action twice when a job is retried after its line was posted", async () => {
    const { run, model, posted, proposed } = harness();
    model.think.mockImplementation(urges({ Moulder: 0.9 }));
    model.speak.mockResolvedValue({ say: "Let me sweep the sunroom.", addressMateIds: [], showImage: false, picture: null,
      propose: { action: "local.action.bounded-start-stop", settings: { seconds: 45 } } });
    await run("perceive", job(), 1);
    await run("perceive", job(), 2);
    expect(posted).toHaveLength(1);
    expect(proposed).toHaveLength(1);
    expect(model.speak).toHaveBeenCalledTimes(1);
  });

  it("reflects every Mate that thought in the exchange, even one that never spoke, given its Thoughts and their importance", async () => {
    const line = (sequence: number, senderKind: string, body: string) => ({
      id: `m${sequence}`, sequence, senderKind, senderMateId: null, senderLabel: "Owner", body, observationIds: [], createdAt: "2026-11-07T02:20:00.000Z",
    });
    const kept = { mateId: "scullery", perceptionId: "m4", perceptionKind: "told", urge: 0.3, scaledUrge: 0.3, importance: 4, reason: "Not mine to say.",
      text: "The owner is back.", cites: [], spoke: false, createdAt: "2026-11-07T02:21:00.000Z" };
    const { run, model, summaries, continuities } = harness({
      summary: { summary: "Quiet so far.", throughSequence: 3 }, since: [line(4, "member", "Hello, I am back.")], thoughts: [kept],
    });
    await run("wrap_up", {});
    // One line is fewer than the minimum, but there is a Thought, so the exchange is reflected on.
    expect(model.reflect).toHaveBeenCalledTimes(1);
    expect(model.reflect.mock.calls[0]![0].mate.name).toBe("Scullery");
    expect(model.reflect.mock.calls[0]![0].thoughts).toEqual([{ text: "The owner is back.", importance: 4, spoke: false }]);
    expect(summaries).toEqual([{ summary: expect.any(String), throughSequence: 4 }]);
    expect(continuities).toHaveLength(1);
  });

  it("folds in an exchange of readings with no lines without asking for a new summary, and reflects on a Thought once", async () => {
    const kept = { id: "t1", mateId: "deep-focus", perceptionId: "obs-motion", perceptionKind: "sensed", urge: 0.2, scaledUrge: 0.2, importance: 2, reason: "Routine.",
      text: "Motion again.", cites: [], spoke: false, createdAt: "2026-11-07T02:21:00.000Z" };
    // The summary already covers the newest line (3) and no line follows it: only the Thought is new.
    const { run, model, summaries } = harness({ summary: { summary: "Quiet so far.", throughSequence: 3 }, thoughts: [kept] });
    await run("wrap_up", {});
    expect(model.summarize).not.toHaveBeenCalled();
    expect(summaries).toEqual([{ summary: "Quiet so far.", throughSequence: 3, thoughtsThroughId: "t1" }]);
    expect(model.reflect.mock.calls[0]![0].mate.name).toBe("Deep Focus");
    expect(model.reflect.mock.calls[0]![0].exchange.readings.map((reading) => reading.id)).toEqual(["obs-motion"]);
    // Reflected on once: a second wrap-up has nothing new.
    await run("wrap_up", {});
    expect(model.reflect).toHaveBeenCalledTimes(1);
  });

  it("folds in an exchange of readings followed only by a Director line without asking for a new summary", async () => {
    const kept = { id: "t1", mateId: "deep-focus", perceptionId: "obs-motion", perceptionKind: "sensed", urge: 0.2, scaledUrge: 0.2, importance: 2, reason: "Routine.",
      text: "Motion again.", cites: [], spoke: false, createdAt: "2026-11-07T02:21:00.000Z" };
    const { run, model, summaries } = harness({
      summary: { summary: "Quiet so far.", throughSequence: 3 }, thoughts: [kept],
      since: [{ id: "m4", sequence: 4, senderKind: "director", senderMateId: null, senderLabel: "Director", body: "Deep Focus: Look.", observationIds: [], createdAt: "2026-11-07T02:20:00.000Z" }],
    });
    await run("wrap_up", {});
    expect(model.summarize).not.toHaveBeenCalled();
    expect(summaries).toEqual([{ summary: "Quiet so far.", throughSequence: 4, thoughtsThroughId: "t1" }]);
    expect(model.reflect.mock.calls[0]![0].mate.name).toBe("Deep Focus");
    expect(model.reflect.mock.calls[0]![0].exchange.readings.map((reading) => reading.id)).toEqual(["obs-motion"]);
  });

  it("keeps a reading one Mate sensed and never said out of the World's facts and out of every other Mate's reflection", async () => {
    const sensed = { id: "t1", mateId: "deep-focus", perceptionId: "obs-motion", perceptionKind: "sensed", urge: 0.2, scaledUrge: 0.2, importance: 2, reason: "Routine.",
      text: "Motion again.", cites: [], spoke: false, createdAt: "2026-11-07T02:21:00.000Z" };
    const line = (sequence: number, senderKind: string, senderMateId: string | null, body: string) => ({
      id: `m${sequence}`, sequence, senderKind, senderMateId, senderLabel: senderMateId ?? "Owner", body, observationIds: [], createdAt: "2026-11-07T02:20:00.000Z",
    });
    const { run, model } = harness({
      thoughts: [sensed],
      since: [line(4, "member", null, "Anything outside?"), line(5, "mate", "moulder", "Ask the camera."), line(6, "mate", "scullery", "Quite.")],
    });
    await run("wrap_up", {});
    // Nothing cited it in the Channel, so the World's facts never see it.
    expect(model.establish.mock.calls[0]![0].exchange.readings).toEqual([]);
    // Only the Mate that sensed it reflects on it.
    const readingsOf = (name: string) => model.reflect.mock.calls.find((call) => call[0].mate.name === name)![0].exchange.readings.map((reading) => reading.id);
    expect(readingsOf("Deep Focus")).toEqual(["obs-motion"]);
    expect(readingsOf("Moulder")).toEqual([]);
    expect(readingsOf("Scullery")).toEqual([]);
  });

  // Property 4: A Moment never holds more than 6 Mate lines, and a cap reached is recorded
  it("never holds more than the cap in Mate lines, however the Mates want to speak, and records a cap reached", async () => {
    await fc.assert(fc.asyncProperty(fc.array(fc.constantFrom(0.1, 0.7, 0.95), { minLength: 3, maxLength: 3 }), async ([moulder, deepFocus, scullery]) => {
      const { run, model, posted, queued } = harness();
      model.think.mockImplementation(urges({ Moulder: moulder!, "Deep Focus": deepFocus!, Scullery: scullery! }));
      await run("perceive", job());
      const seen = new Set<unknown>();
      for (let next = queued.find((work) => work.kind === "perceive"); next !== undefined; next = queued.find((work) => work.kind === "perceive" && !seen.has(work))) {
        seen.add(next);
        await run("perceive", next.payload as Record<string, unknown>);
        expect(seen.size).toBeLessThanOrEqual(MOMENT_CAP);
      }
      const lines = posted.filter((message) => message.senderKind === "mate");
      expect(lines.length).toBeLessThanOrEqual(MOMENT_CAP);
      const capped = lines.filter((message) => (message.request as Record<string, unknown> | undefined)?.momentCapped === true);
      expect(capped).toHaveLength(lines.length === MOMENT_CAP ? 1 : 0);
      if (capped.length === 1) expect(lines.at(-1)).toBe(capped[0]);
    }), { numRuns: 30 });
  });

  it("does not say a Mate was addressed by another Mate only because that Mate spoke", async () => {
    const { run, model } = harness();
    model.think.mockImplementation(urges({ Scullery: 0.95 }));
    const said = { id: "msg-9", kind: "told" as const, source: "Moulder", summary: "Something moved by the stool.", at: owner.at, from: "mate" as const };
    await run("perceive", { ...job(), perception: said, receiverMateIds: ["deep-focus", "scullery"] });
    expect(model.speak).toHaveBeenCalledTimes(1);
    expect(model.speak.mock.calls[0]![0]).not.toHaveProperty("addressedBy");
  });

  it("finishes a director_turn queued before this story by delivering the member message it followed, under the one key that stops doubles", async () => {
    const { run, queued, model } = harness();
    await run("director_turn", { afterMessageId: "l2", chain: 0 });
    expect(queued).toEqual([expect.objectContaining({ kind: "perceive", dedupeKey: "perceive:l2",
      payload: expect.objectContaining({ perception: expect.objectContaining({ id: "l2", from: "member" }) }) })]);
    // perceive:<id> is the key every delivery of that message uses, so the queue holds one job for it.
    expect(model.speak).not.toHaveBeenCalled();
    expect(model.next).not.toHaveBeenCalled();
  });

  it("does nothing, and succeeds, for a director_turn whose message is not a recent member message", async () => {
    for (const payload of [{ afterMessageId: "l1" }, { afterMessageId: "long-gone" }, {}]) {
      const { run, queued, posted } = harness();
      await run("director_turn", payload);
      expect(queued).toEqual([]);
      expect(posted).toEqual([]);
    }
  });

  it("stops a Mate that proposes, is refused and proposes again at the Moment's cap", async () => {
    const { run, model, posted, queued } = harness({ refuseProposal: true });
    model.think.mockImplementation(urges({ Moulder: 0.95 }));
    model.speak.mockResolvedValue({ say: "Let me sweep the sunroom.", addressMateIds: [], showImage: false, picture: null,
      propose: { action: "local.action.bounded-start-stop", settings: { seconds: 45 } } });
    await run("perceive", job());
    const seen = new Set<unknown>();
    for (let next = queued.find((work) => work.kind === "perceive"); next !== undefined && seen.size < 30; next = queued.find((work) => work.kind === "perceive" && !seen.has(work))) {
      seen.add(next);
      await run("perceive", next.payload as Record<string, unknown>);
    }
    const lines = posted.filter((message) => message.senderKind === "mate");
    expect(lines).toHaveLength(MOMENT_CAP);
    expect(lines.at(-1)).toMatchObject({ request: expect.objectContaining({ momentCapped: true }) });
    // The note after the last line is said in the Channel, and nobody perceives it.
    expect(posted.at(-1)).toMatchObject({ senderKind: "director", wakeReason: "none" });
    expect(seen.size).toBeLessThan(30);
  });

  it("keeps a Thought and posts no line when a Mate's own reading does not make it want to speak, and shows it its own picture", async () => {
    const { run, model, thoughts, posted, stills } = harness();
    model.think.mockImplementation(urges({ "Deep Focus": 0.3 }));
    await run("perceive", { ...job(), receiverMateIds: ["deep-focus"], perception: { id: "obs-motion", kind: "sensed", source: "Deck cam", summary: "Motion on the east rail.", at: owner.at, from: "reading" } });
    expect(model.think.mock.calls[0]![0].perception).toMatchObject({ id: "obs-motion", kind: "sensed", summary: "Motion on the east rail." });
    expect(model.think.mock.calls[0]![0].perception.image).toBeInstanceOf(Uint8Array);
    expect(stills.read).toHaveBeenCalledWith("org/x/still.jpg");
    expect(thoughts).toEqual([expect.objectContaining({ mateId: "deep-focus", perceptionId: "obs-motion", perceptionKind: "sensed", spoke: false })]);
    expect(posted).toEqual([]);
    expect(model.speak).not.toHaveBeenCalled();
  });
});

describe("a member's line reaches every Mate, and the one who knows can answer", () => {
  const owner = { id: "l2", kind: "told" as const, source: "Owner", summary: "Moulder, anyone awake?", at: "2026-11-07T01:01:00.000Z", from: "member" as const };
  const everyone = ["moulder", "deep-focus", "scullery"];
  const job = (more: Record<string, unknown> = {}) => ({ perception: owner, receiverMateIds: everyone, momentId: "moment-1", mateLines: 0, ...more });
  const quiet = async (input: ThoughtInput): Promise<MateThought> => ({ urgeStep: "nothing", urge: 0, importance: 2, reason: `${input.mate.name} is quiet.`, text: "Noted.", cites: [] });

  it("tells a Thought it was spoken to only when the member's line names that Mate, and does not make it speak", async () => {
    const { run, model, posted } = harness({ memberContext: { addresseeMateIds: ["moulder"], previous: null } });
    model.think.mockImplementation(quiet);
    await run("perceive", job());
    const by = new Map(model.think.mock.calls.map((call) => [call[0].mate.name, call[0]]));
    expect(by.get("Moulder")).toMatchObject({ spokenTo: true });
    expect(by.get("Deep Focus")).not.toHaveProperty("spokenTo");
    expect(by.get("Scullery")).not.toHaveProperty("spokenTo");
    // Named, and still free to say nothing.
    expect(model.speak).not.toHaveBeenCalled();
    expect(posted).toEqual([]);
  });

  const reading = (id: string, providerId: string, alias: string, at: string, summary: string): ChannelObservation => ({
    id, providerId, providerAlias: alias, observationType: "reading", fact: { summary }, at, mediaIds: [],
  });
  const readings = [
    reading("r-old", "p-cam", "Deck cam", "2026-11-07T00:30:00.000Z", "Before their last line."),
    reading("r-cam", "p-cam", "Deck cam", "2026-11-07T00:50:00.000Z", "A deer at the rail."),
    reading("r-roomba", "p-roomba", "Moulder's chassis", "2026-11-07T00:55:00.000Z", "Stuck on the rug."),
    reading("r-later", "p-cam", "Deck cam", "2026-11-07T01:30:00.000Z", "After their line."),
  ];

  it("gives each Mate only what its own Body reported since the member's previous line, whatever the line says", async () => {
    const { run, model } = harness({
      readings, memberContext: { addresseeMateIds: [], previous: { sequence: 1, at: "2026-11-07T00:40:00.000Z" } },
    });
    model.think.mockImplementation(quiet);
    await run("perceive", { ...job(), perception: { ...owner, summary: "Good morning." } });
    const unreported = new Map(model.think.mock.calls.map((call) => [call[0].mate.name, call[0].unreported]));
    expect(unreported.get("Deep Focus")).toEqual([{ id: "r-cam", source: "Deck cam", at: expect.stringContaining("Sat 7 Nov"), summary: "A deer at the rail." }]);
    expect(unreported.get("Moulder")).toEqual([expect.objectContaining({ id: "r-roomba", summary: "Stuck on the rug." })]);
    // No Body, nothing perceived of its own.
    expect(unreported.get("Scullery")).toBeUndefined();
    // Nothing asks the Mate to answer.
    expect(model.speak).not.toHaveBeenCalled();
  });

  it("leaves out a reading a later line cites, or that was posted as a card, and gives the rest", async () => {
    const line = (sequence: number, senderKind: string, observationIds: string[]) => ({
      id: `m${sequence}`, sequence, senderKind, senderMateId: null, senderLabel: "Deep Focus", body: "Said.", observationIds, createdAt: "2026-11-07T00:58:00.000Z",
    });
    const both = [
      ...readings,
      reading("r-cam2", "p-cam", "Deck cam", "2026-11-07T00:52:00.000Z", "A second deer."),
      reading("r-cam3", "p-cam", "Deck cam", "2026-11-07T00:53:00.000Z", "A crow."),
    ];
    const { run, model } = harness({
      readings: both, memberContext: { addresseeMateIds: [], previous: { sequence: 1, at: "2026-11-07T00:40:00.000Z" } },
      since: [line(2, "mate", ["r-cam"]), line(3, "card", ["r-cam2"])],
    });
    model.think.mockImplementation(quiet);
    await run("perceive", job());
    const deepFocus = model.think.mock.calls.find((call) => call[0].mate.name === "Deep Focus")![0];
    expect(deepFocus.unreported!.map((item) => item.id)).toEqual(["r-cam3"]);
    // Moulder's own reading was cited by no one.
    expect(model.think.mock.calls.find((call) => call[0].mate.name === "Moulder")![0].unreported!.map((item) => item.id)).toEqual(["r-roomba"]);
  });

  it("gives nothing when everything its Body reported has been told, and omits the field", async () => {
    const { run, model } = harness({
      readings, memberContext: { addresseeMateIds: [], previous: { sequence: 1, at: "2026-11-07T00:40:00.000Z" } },
      since: [{ id: "m2", sequence: 2, senderKind: "mate", senderLabel: "Moulder", body: "Both.", observationIds: ["r-cam", "r-roomba"], createdAt: "2026-11-07T00:58:00.000Z" }],
    });
    model.think.mockImplementation(quiet);
    await run("perceive", job());
    for (const [input] of model.think.mock.calls) expect(input).not.toHaveProperty("unreported");
  });

  it("does not show a reading older than the lines it checked as untold, for a member with no earlier line", async () => {
    // The check reads the newest 200 lines; the oldest of them is the Director's line at 01:00, so r-old (00:30) may have been cited earlier.
    const filler = Array.from({ length: 198 }, (_, n) => ({
      id: `f${n}`, sequence: n + 10, senderKind: "mate", senderMateId: "moulder", senderLabel: "Moulder", body: "Hm.", observationIds: [],
      createdAt: "2026-11-07T01:02:00.000Z",
    }));
    const dated = [
      reading("r-old", "p-cam", "Deck cam", "2026-11-07T00:30:00.000Z", "Long before."),
      reading("r-new", "p-cam", "Deck cam", "2026-11-07T01:00:30.000Z", "Inside the window."),
    ];
    const full = harness({ readings: dated, recent: filler });
    full.model.think.mockImplementation(quiet);
    await full.run("perceive", job());
    expect(full.model.think.mock.calls.find((call) => call[0].mate.name === "Deep Focus")![0].unreported!.map((item) => item.id)).toEqual(["r-new"]);
    // A Channel shorter than the window was seen whole, so the old reading is judged and shown.
    const short = harness({ readings: dated });
    short.model.think.mockImplementation(quiet);
    await short.run("perceive", job());
    expect(short.model.think.mock.calls.find((call) => call[0].mate.name === "Deep Focus")![0].unreported!.map((item) => item.id)).toEqual(["r-old", "r-new"]);
  });

  it("reads every line after the member's previous line, past one page, before judging a reading told", async () => {
    const page = (from: number, count: number, cites: string[] = []) => Array.from({ length: count }, (_, n) => ({
      id: `m${from + n}`, sequence: from + n, senderKind: "mate", senderMateId: "moulder", senderLabel: "Moulder", body: "Hm.",
      observationIds: n === count - 1 ? cites : [], createdAt: "2026-11-07T00:58:00.000Z",
    }));
    // The 503rd line after theirs cites r-cam. One page of 500 would miss it and show r-cam as untold.
    const lines = [...page(2, 500), ...page(502, 3, ["r-cam"])];
    const asked: number[] = [];
    const { run, model } = harness({
      readings, memberContext: { addresseeMateIds: [], previous: { sequence: 1, at: "2026-11-07T00:40:00.000Z" } },
      // The database answers a page from where it starts.
      extra: { channel: { since: async (_env: string, sequence: number, limit: number) => {
        asked.push(sequence);
        return lines.filter((item) => item.sequence > sequence).slice(0, limit);
      } } },
    });
    model.think.mockImplementation(quiet);
    await run("perceive", job());
    expect(asked).toEqual([1, 501]);
    const deepFocus = model.think.mock.calls.find((call) => call[0].mate.name === "Deep Focus")![0];
    expect(deepFocus).not.toHaveProperty("unreported");
  });

  it("keeps the citation of a reading the Thought was given", async () => {
    const { run, model, thoughts } = harness({
      readings, memberContext: { addresseeMateIds: [], previous: { sequence: 1, at: "2026-11-07T00:40:00.000Z" } },
    });
    model.think.mockImplementation(async (input) => ({ ...(await quiet(input)), cites: input.mate.name === "Deep Focus" ? ["r-cam"] : [] }));
    await run("perceive", job());
    expect(thoughts.find((thought) => thought.mateId === "deep-focus")).toMatchObject({ cites: ["r-cam"] });
  });

  it("gives no readings for a line from a Mate or a reading", async () => {
    const { run, model } = harness({ readings, memberContext: { addresseeMateIds: [], previous: null } });
    model.think.mockImplementation(quiet);
    await run("perceive", { ...job(), receiverMateIds: ["deep-focus"], perception: { ...owner, id: "msg-9", source: "Moulder", from: "mate" } });
    expect(model.think.mock.calls[0]![0]).not.toHaveProperty("unreported");
  });

  it("tells a Thought it was spoken to when another Mate's line names that Mate, and no one else", async () => {
    const said = { id: "msg-9", senderKind: "mate", senderLabel: "Scullery", body: "Moulder, that was a deer.", createdAt: "2026-11-07T01:02:00.000Z", addresseeMateIds: ["moulder"], mediaIds: [] };
    const { run, model } = harness({ recent: [said] });
    model.think.mockImplementation(quiet);
    await run("perceive", { ...job(), receiverMateIds: everyone, perception: { ...owner, id: "msg-9", source: "Scullery", from: "mate" } });
    const by = new Map(model.think.mock.calls.map((call) => [call[0].mate.name, call[0]]));
    expect(by.get("Moulder")).toMatchObject({ spokenTo: true });
    expect(by.get("Deep Focus")).not.toHaveProperty("spokenTo");
  });

  it("stops the loop of every receiving Mate that has a Body when a member says stop", async () => {
    const stopped: unknown[][] = [];
    const extra = { deviceActions: { openLoop: async () => null, stopLoop: async (...args: unknown[]) => { stopped.push(args); return true; } } };
    const { run, model } = harness({ extra, memberContext: { addresseeMateIds: ["moulder"], previous: null } });
    model.think.mockImplementation(quiet);
    await run("perceive", { ...job(), perception: { ...owner, id: "m9", summary: "Everyone, stop there." } });
    // Moulder and Deep Focus have a Body; Scullery has none. Naming one Mate does not spare the others.
    expect(stopped).toEqual([[ENV, "p-roomba", "m9"], [ENV, "p-cam", "m9"]]);
  });

  it("does not say it was spoken to for a line from a Mate or a reading", async () => {
    const { run, model } = harness({ memberContext: { addresseeMateIds: ["moulder"], previous: null } });
    model.think.mockImplementation(quiet);
    await run("perceive", { ...job(), receiverMateIds: ["moulder"], perception: { ...owner, id: "msg-9", source: "Scullery", from: "mate" } });
    await run("perceive", { ...job(), receiverMateIds: ["moulder"], perception: { id: "obs-damp", kind: "sensed", source: "Roomba", summary: "Docked.", at: owner.at, from: "reading" } });
    expect(model.think.mock.calls.map((call) => call[0])).toHaveLength(2);
    for (const [input] of model.think.mock.calls) expect(input).not.toHaveProperty("spokenTo");
  });
});

describe("a line cites only the Observations its Mate was given", () => {
  const owner = { id: "l2", kind: "told" as const, source: "Owner", summary: "What did I miss?", at: "2026-11-07T01:01:00.000Z", from: "member" as const };
  const seen = (id: string, at: string): ChannelObservation => ({
    id, providerId: "p-cam", providerAlias: "Deck cam", observationType: "reading", fact: { summary: `Deck cam saw ${id}.` }, at, mediaIds: [],
  });
  const speaks = (cites: string[]) => async (input: ThoughtInput): Promise<MateThought> => ({
    urgeStep: input.mate.name === "Deep Focus" ? "new_and_matters_now" : "nothing", urge: input.mate.name === "Deep Focus" ? 0.9 : 0, importance: 3, reason: "It knows.", text: "I saw it.", cites,
  });
  const job = { perception: owner, receiverMateIds: ["moulder", "deep-focus", "scullery"], momentId: "moment-1", mateLines: 0 };

  it("gives the speaker the readings its Body reported, and cites those its Thought rests on, dropping every other id", async () => {
    const { run, model, posted } = harness({
      readings: [seen("r-1", "2026-11-07T00:50:00.000Z"), seen("r-2", "2026-11-07T00:51:00.000Z")],
      memberContext: { addresseeMateIds: [], previous: { sequence: 1, at: "2026-11-07T00:40:00.000Z" } },
    });
    // Its Thought cites a reading it was given, a line, a reading of another Body, and an id nobody gave it.
    model.think.mockImplementation(speaks(["r-1", "l2", "obs-damp", "made-up"]));
    await run("perceive", job);
    expect(model.speak.mock.calls[0]![0].unreported!.map((reading) => reading.id)).toEqual(["r-1", "r-2"]);
    expect(posted[0]).toMatchObject({ senderMateId: "deep-focus", observationIds: ["r-1"] });
  });

  it("cites the reading it just sensed, plus only what its Thought rests on among what it was given", async () => {
    const { run, model, posted } = harness();
    model.think.mockImplementation(speaks(["obs-damp", "made-up"]));
    await run("perceive", { ...job, receiverMateIds: ["deep-focus"], perception: { id: "obs-motion", kind: "sensed" as const, source: "Deck cam", summary: "Motion.", at: owner.at, from: "reading" as const } });
    expect(posted[0]).toMatchObject({ observationIds: ["obs-motion"] });
  });

  it("cites nothing when it was given nothing to cite", async () => {
    const { run, model, posted } = harness({ memberContext: { addresseeMateIds: [], previous: null } });
    model.think.mockImplementation(speaks(["l2"]));
    await run("perceive", job);
    expect(posted[0]).toMatchObject({ observationIds: [] });
    expect(model.speak.mock.calls[0]![0]).not.toHaveProperty("unreported");
  });

  it("keeps a citation only among the Observation ids it was given", () => {
    const given = ["r-1", "r-2"];
    expect(citedObservations(null, ["r-2", "x", "l2"], given)).toEqual(["r-2"]);
    expect(citedObservations("obs-1", ["obs-1", "r-1", "x"], given)).toEqual(["obs-1", "r-1"]);
    expect(citedObservations(null, [], given)).toEqual([]);
  });
});

describe("a picture reaches only the Thoughts it was shown to", () => {
  const said = (over: Record<string, unknown> = {}) => ({
    id: "l3", sequence: 3, senderKind: "mate", senderMateId: "deep-focus", senderLabel: "Deep Focus", body: "There.", addresseeMateIds: [],
    observationIds: ["obs-motion"], mediaIds: ["media-1"], request: { picture: "A large dark animal by the east rail." },
    createdAt: "2026-11-07T01:02:00.000Z", ...over,
  });
  const told = { id: "l3", kind: "told" as const, source: "Deep Focus", summary: "There.", at: "2026-11-07T01:02:00.000Z", from: "mate" as const };
  const quiet = async (): Promise<MateThought> => ({ urgeStep: "nothing", urge: 0, importance: 2, reason: "Quiet.", text: "Noted.", cites: [] });
  const job = { perception: told, receiverMateIds: ["moulder", "scullery"], momentId: "moment-1", mateLines: 1 };

  it("gives the image to every other Mate's Thought once the capturing Mate has shown it in the Channel", async () => {
    const { run, model, stills } = harness({ recent: [said()] });
    model.think.mockImplementation(quiet);
    await run("perceive", job);
    expect(stills.read).toHaveBeenCalledWith("org/x/still.jpg");
    expect(model.think.mock.calls.map((call) => [call[0].mate.name, call[0].perception.image instanceof Uint8Array])).toEqual(
      expect.arrayContaining([["Moulder", true], ["Scullery", true]]));
  });

  it("gives no image for a line that shows none, or one with a picture the Mate did not describe", async () => {
    // People in the Channel (Requirement 4.1) replaces the member case: a member's line with a picture now gives it, so
    // the member's line here shows none.
    for (const line of [said({ mediaIds: [] }), said({ request: null }), said({ senderKind: "member", senderMateId: null, mediaIds: [] })]) {
      const { run, model, stills } = harness({ recent: [line] });
      model.think.mockImplementation(quiet);
      await run("perceive", job);
      expect(stills.read).not.toHaveBeenCalled();
      for (const [input] of model.think.mock.calls) expect(input.perception).not.toHaveProperty("image");
    }
  });

  it("gives its own Body's picture to its own Thought, and gives no one else's Thought that reading's picture", async () => {
    const { run, model } = harness();
    model.think.mockImplementation(quiet);
    const reading = { id: "obs-motion", kind: "sensed" as const, source: "Deck cam", summary: "Motion on the east rail.", at: told.at, from: "reading" as const };
    await run("perceive", { ...job, perception: reading, receiverMateIds: ["deep-focus"] });
    expect(model.think.mock.calls[0]![0].perception.image).toBeInstanceOf(Uint8Array);
    // Another Mate that is handed the same reading is not the Body that took it, so it gets no picture.
    await run("perceive", { ...job, perception: { ...reading, id: "obs-motion" }, receiverMateIds: ["moulder"] });
    expect(model.think.mock.calls[1]![0].perception).not.toHaveProperty("image");
  });

  it("stores a described picture as the Mate's interpretation, and passes it on to every model labeled that way", async () => {
    const { run, model, posted } = harness({ recent: [said({ id: "l4", request: { picture: "A large dark animal by the east rail." } }), said({ id: "l5", mediaIds: [], request: null })] });
    model.think.mockImplementation(quiet);
    await run("perceive", { ...job, perception: { ...told, id: "l4" } });
    const given = model.think.mock.calls[0]![0].recent;
    expect(given.find((line) => line.id === "l4")).toMatchObject({ picture: "A large dark animal by the east rail.", pictureLabel: "character_interpretation" });
    expect(given.find((line) => line.id === "l5")).not.toHaveProperty("pictureLabel");
    // A Mate that shows its own picture stores the description with the label.
    const mine = harness();
    await mine.run("mate_turn", { mateId: "deep-focus", observationId: "obs-motion", wake: "trigger", chain: 0 });
    expect(mine.posted[0]).toMatchObject({ request: { picture: "A large dark animal by the east rail.", pictureLabel: "character_interpretation" } });
    expect(posted).toEqual([]);
  });

  it("tells the models a picture note is its speaker's interpretation, not a record", () => {
    expect(THINK_SYSTEM).toMatch(/interpretation/u);
    expect(mateSystem({ senses: [], actions: [] })).toMatch(/interpretation/u);
  });

  // Property 6: A Mate is never given a picture its own Body did not capture before the capturing Mate shows it
  it("never gives a Thought a picture its Body did not capture unless the capturing Mate showed it", async () => {
    const cases = {
      ownReading: { perception: { id: "obs-motion", kind: "sensed" as const, source: "Deck cam", summary: "Motion.", at: told.at, from: "reading" as const }, line: null, receivers: ["deep-focus"], sees: ["deep-focus"] },
      othersReading: { perception: { id: "obs-motion", kind: "sensed" as const, source: "Deck cam", summary: "Motion.", at: told.at, from: "reading" as const }, line: null, receivers: ["moulder", "scullery"], sees: [] },
      shown: { perception: told, line: said(), receivers: ["moulder", "scullery"], sees: ["moulder", "scullery"] },
      captured: { perception: told, line: said({ mediaIds: [], request: null }), receivers: ["moulder", "scullery"], sees: [] },
      undescribed: { perception: told, line: said({ request: null }), receivers: ["moulder", "scullery"], sees: [] },
      // People in the Channel (Requirement 4.1): a member's picture is shown, so every Mate that thinks about the line sees it.
      member: { perception: { ...told, from: "member" as const, source: "Owner" }, line: said({ senderKind: "member", senderMateId: null }), receivers: ["moulder", "deep-focus", "scullery"], sees: ["moulder", "deep-focus", "scullery"] },
    };
    await fc.assert(fc.asyncProperty(fc.constantFrom(...(Object.keys(cases) as (keyof typeof cases)[])), async (name) => {
      const c = cases[name];
      const { run, model } = harness({ recent: c.line === null ? [] : [c.line] });
      model.think.mockImplementation(quiet);
      await run("perceive", { ...job, perception: c.perception, receiverMateIds: c.receivers });
      expect(model.think).toHaveBeenCalledTimes(c.receivers.length);
      for (const [input] of model.think.mock.calls) {
        const id = input.mate.id;
        expect(input.perception.image !== undefined).toBe(c.sees.includes(id));
      }
    }), { numRuns: 24 });
  });
});

describe("passing on readings that changed", () => {
  const smokeAlarm = { "p-smoke": { providerAlias: "Smoke alarm", mateId: null, capabilities: [
    { name: "tuya.reading.alarm-state", kind: "read", summary: "Alarm.", trigger: {
      kind: "value", watch: ["alarm"], options: ["alarm", "normal"], summary: "The alarm is sounding.", cleared: "The alarm stopped." } },
    { name: "tuya.reading.smoke-level", kind: "read", summary: "Smoke.", trigger: { kind: "threshold", above: 0 } },
    { name: "tuya.reading.battery", kind: "read", summary: "Battery.", trigger: {
      kind: "value", watch: ["low"], options: ["low", "middle", "high"], summary: "The battery is low.", cleared: "The battery is no longer low." } },
  ] } };
  const plug = { "p-plug": { providerAlias: "Moulder's plug", mateId: "moulder",
    capabilities: [{ name: "tapo.reading.power", kind: "read", summary: "Power.", trigger: { kind: "value" } }] } };
  let count = 0;
  /** A Tuya reading with no device time, as the Gateway sends it, reaching Animates a minute after the one before. */
  const tuya = (capability: string, label: string, value: string | number): ChannelObservation => {
    count += 1;
    return { id: `obs-${count}`, providerId: "p-smoke", providerAlias: "Smoke alarm", observationType: capability, mediaIds: [],
      at: new Date(Date.parse("2026-11-28T00:00:00.000Z") + count * 60_000).toISOString(),
      fact: { capability, summary: `${label}: ${value}. ${DEVICE_TIME_UNKNOWN}`, value, deviceTime: "unknown" } };
  };
  const power = (value: string): ChannelObservation => {
    count += 1;
    return { id: `obs-${count}`, providerId: "p-plug", providerAlias: "Moulder's plug", observationType: "tapo.reading.power", mediaIds: [],
      at: new Date(Date.parse("2026-11-28T00:00:00.000Z") + count * 60_000).toISOString(),
      fact: { capability: "tapo.reading.power", summary: `Power: ${value}.`, value } };
  };
  /** Runs each reading's observation job in turn, as the worker does, against one device row. */
  const passOn = async (readings: ChannelObservation[], options: Parameters<typeof harness>[0] = {}) => {
    const built = harness({ devices: { ...smokeAlarm, ...plug }, ...options, observations: readings });
    for (const reading of readings) await built.run("observation", { observationId: reading.id });
    return built;
  };
  const cards = (posted: Record<string, unknown>[]) => posted.map((message) => message.body);
  const perceived = (queued: Record<string, unknown>[]) => queued.filter((work) => work.kind === "perceive")
    .map((work) => (work.payload as { receiverMateIds: string[]; perception: { summary: string } }));

  it("passes a routine repeat on to no one, but still judges it", async () => {
    const first = tuya("tuya.reading.alarm-state", "Smoke sensor status", "normal");
    const again = tuya("tuya.reading.alarm-state", "Smoke sensor status", "normal");
    const { posted, queued, judgements, observations } = await passOn([first, again]);
    expect([...posted, ...queued]).toEqual([]);
    expect(judgements.get("p-smoke tuya.reading.alarm-state")).toEqual({ inCondition: false, value: "normal", at: again.at, fired: false,
      id: again.id, recent: [{ id: first.id, fired: false }, { id: again.id, fired: false }] });
    // The job only decides: the reading stays stored, for the device page.
    expect(observations.get(again.id)).toBe(again);
  });

  it("posts one Card for a change, in words true of the reading and without the device-time sentence, and one for leaving", async () => {
    const { posted, queued } = await passOn([
      tuya("tuya.reading.alarm-state", "Smoke sensor status", "normal"),
      tuya("tuya.reading.alarm-state", "Smoke sensor status", "alarm"),
      tuya("tuya.reading.alarm-state", "Smoke sensor status", "alarm"),
      tuya("tuya.reading.alarm-state", "Smoke sensor status", "normal"),
      tuya("tuya.reading.alarm-state", "Smoke sensor status", "normal"),
    ]);
    expect(cards(posted)).toEqual(["Smoke sensor status: alarm. The alarm is sounding.", "Smoke sensor status: normal. The alarm stopped."]);
    expect(perceived(queued).map((work) => work.receiverMateIds)).toEqual([["moulder", "deep-focus", "scullery"], ["moulder", "deep-focus", "scullery"]]);
  });

  it("says a threshold reading is above its limit, and then that it no longer is", async () => {
    const { posted } = await passOn([
      tuya("tuya.reading.smoke-level", "Smoke sensor value", 12),
      tuya("tuya.reading.smoke-level", "Smoke sensor value", 14),
      tuya("tuya.reading.smoke-level", "Smoke sensor value", 0),
    ]);
    expect(cards(posted)).toEqual(["Smoke sensor value: 12. That is above 0.", "Smoke sensor value: 0. That is no longer above 0."]);
  });

  it("gives a Mate's own device's change to that Mate in today's words, and nothing for the repeat", async () => {
    const { posted, queued } = await passOn([power("on"), power("off"), power("off")]);
    expect(posted).toEqual([]);
    expect(perceived(queued)).toEqual([expect.objectContaining({ receiverMateIds: ["moulder"],
      perception: expect.objectContaining({ kind: "sensed", source: "Moulder's plug", summary: "Power: off.", from: "reading" }) })]);
  });

  it("passes on nothing when a restarted Gateway resends every value", async () => {
    const quiet = () => [
      tuya("tuya.reading.alarm-state", "Smoke sensor status", "normal"),
      tuya("tuya.reading.smoke-level", "Smoke sensor value", 0),
      tuya("tuya.reading.battery", "Battery", "high"),
    ];
    const { posted, queued } = await passOn([...quiet(), ...quiet(), ...quiet()]);
    expect([...posted, ...queued]).toEqual([]);
  });

  it("judges the next reading as a first one after the owner changes a trigger", async () => {
    // The owner's function cleared the battery's judgement when it saved the new values.
    const options = { devices: { ...plug, "p-smoke": { ...smokeAlarm["p-smoke"], triggerSettings: { "tuya.reading.battery": { values: ["high"] } } } } };
    const { posted, taken } = await passOn([tuya("tuya.reading.battery", "Battery", "high")], options);
    expect(taken).toEqual(["p-smoke tuya.reading.battery"]);
    expect(cards(posted)).toEqual(["Battery: high. That is high."]);
  });

  it("passes a reading on once when its job runs again", async () => {
    const alarm = tuya("tuya.reading.alarm-state", "Smoke sensor status", "alarm");
    const built = await passOn([alarm]);
    await built.run("observation", { observationId: alarm.id });
    expect(cards(built.posted)).toEqual(["Smoke sensor status: alarm. The alarm is sounding."]);
    // It is not judged a second time: the judgement remembers it once, as the one that fired.
    expect(built.judgements.get("p-smoke tuya.reading.alarm-state")).toMatchObject({ recent: [{ id: alarm.id, fired: true }] });
  });

  it("judges a different reading that reached Animates in the same millisecond", async () => {
    const on = power("on");
    const off = { ...power("off"), at: on.at };
    const { queued } = await passOn([on, off], { judgements: { "p-plug tapo.reading.power": { inCondition: false, value: "off", at: "2026-11-27T00:00:00.000Z" } } });
    expect(perceived(queued).map((work) => work.perception.summary)).toEqual(["Power: on.", "Power: off."]);
  });

  it("judges with the owner's settings as saved when the device's row is locked, not as first read", async () => {
    // The owner saves "normal" as the watched value after the routing was read, and before this job takes the lock.
    const device = { ...smokeAlarm["p-smoke"], triggerSettings: {} as Record<string, unknown> };
    const saved = { "tuya.reading.alarm-state": { values: ["normal"] } };
    const extra = { channel: { takeTriggerJudgement: async () => { device.triggerSettings = saved; return null; } } };
    const { posted } = await passOn([tuya("tuya.reading.alarm-state", "Smoke sensor status", "normal")], { devices: { ...plug, "p-smoke": device }, extra });
    expect(cards(posted)).toEqual(["Smoke sensor status: normal. That is normal."]);
  });

  it("does not judge a reading that arrived after a newer one was judged", async () => {
    const late = tuya("tuya.reading.alarm-state", "Smoke sensor status", "alarm");
    const newer = { inCondition: false, value: "normal", at: "2026-11-28T23:00:00.000Z" };
    const { posted, judgements } = await passOn([late], { judgements: { "p-smoke tuya.reading.alarm-state": newer } });
    expect(posted).toEqual([]);
    expect(judgements.get("p-smoke tuya.reading.alarm-state")).toEqual(newer);
  });

  it("still passes on an Event every time, and takes no judgement for it or for a trigger turned off", async () => {
    const { run, queued, taken } = harness({ observations: [motion] });
    await run("observation", { observationId: "obs-motion" });
    await run("observation", { observationId: "obs-motion" });
    expect(perceived(queued)).toHaveLength(2);
    const off = await passOn([power("on"), power("off")], { devices: { "p-plug": { ...plug["p-plug"], triggerSettings: { "tapo.reading.power": { enabled: false } } } } });
    expect([...off.posted, ...off.queued]).toEqual([]);
    expect([...taken, ...off.taken]).toEqual([]);
  });
});

describe("deviceOutput", () => {
  it("gives a Mate what the device sent, apart from its summary, as it sent it", () => {
    expect(deviceOutput({ fact: { summary: "TPSmartEvent: IsPet true.", data: { IsPet: "true" }, topic: "tns1:RuleEngine/TPSmartEventDetector/TPSmartEvent" } }))
      .toEqual({ reported: '{"data":{"IsPet":"true"},"topic":"tns1:RuleEngine/TPSmartEventDetector/TPSmartEvent"}' });
  });

  it("gives nothing when the device sent only a summary", () => {
    expect(deviceOutput({ fact: { summary: "A routine still." } })).toEqual({});
    expect(deviceOutput({ fact: { capability: "rtsp.frame-observation", summary: "A routine still." } })).toEqual({});
    expect(deviceOutput({ fact: null })).toEqual({});
  });

  it("cuts a long output short", () => {
    const { reported } = deviceOutput({ fact: { summary: "A path.", points: Array.from({ length: 1_000 }, (_, index) => [index, index]) } });
    expect(reported).toHaveLength(1_500);
    expect(reported?.endsWith("…")).toBe(true);
  });
});

describe("how an action went", () => {
  const FINISHED = "2026-11-07T03:10:00.000Z";
  const PICTURE_ENTRY = { label: "taking a picture", does: "Takes one still and sends it.", do: "take-picture", settings: {}, returns: "picture" as const, within: 30 };
  const FIND_ENTRY = { label: "playing its sound", do: "find", settings: {}, returns: "nothing" as const };
  const outcome = (over: Record<string, unknown> = {}, action: Record<string, unknown> = {}) => ({
    action: { id: "a1", providerId: "p-roomba", capability: "local.action.find", requestedBy: "mate", approvalStatus: "approved", commandStatus: "sent",
      outcome: "inconclusive", reason: null, cited: [], command: { action: "find" }, response: { summary: "Played its sound." }, blockedReason: null,
      createdAt: "2026-11-07T03:00:00.000Z", finishedAt: FINISHED, channelMessageId: "ask-1", purpose: "Find it.", label: "playing its sound",
      resultMediaIds: [], ...action },
    deviceAlias: "Moulder's chassis", mateId: "moulder", askedIn: "ask-1", claimedAt: "2026-11-07T03:05:00.000Z", resultObservationId: null,
    movement: false, lineExists: false, entry: FIND_ENTRY, ...over,
  });
  const world = (found: ReturnType<typeof outcome> | null, options: Record<string, unknown> & { settledBefore?: Record<string, unknown> } = {}) => {
    const linked: unknown[][] = [];
    const settled: Record<string, unknown>[] = [];
    // As the database does: once settled, the stored outcome is what is read back, and a second settlement changes nothing.
    let stored = options.settledBefore;
    const built = harness({ ...options, extra: { deviceActions: {
      outcomeOf: async () => found === null ? null : {
        ...found, lineExists: found.lineExists || built.posted.length > 0,
        action: { ...found.action, ...(stored === undefined ? {} : stored) },
      },
      settleOutcome: async (_actionId: string, classification: Record<string, unknown>) => {
        if (stored !== undefined) return false;
        settled.push(classification);
        stored = { outcome: classification.outcome, reason: classification.reason };
        return true;
      },
      recordActionResult: async (...args: unknown[]) => {
        if (args[0] === "a-other") throw new DeviceActionError("not_found", "No such action in this World.");
        linked.push(args);
      },
    } } } as never);
    return { ...built, linked, settled };
  };
  const delivered = (queued: Record<string, unknown>[]) => queued.filter((work) => work.kind === "perceive")
    .map((work) => (work.payload as { receiverMateIds: string[] }).receiverMateIds);
  const job = { actionId: "a1" };

  it("posts one line for a device that returns nothing, in its own words, to the Mate that asked, tied to its asking line", async () => {
    const { run, posted, queued } = world(outcome());
    await run("action_outcome", job);
    expect(posted).toEqual([expect.objectContaining({
      senderKind: "card", senderLabel: "Moulder's chassis", addresseeMateIds: ["moulder"], wakeReason: "trigger",
      body: "Playing its sound: not sure it happened. Nothing the device can sense shows this. Missing: a sense that can show it.",
      request: { outcomeOf: "a1", askedIn: "ask-1" },
    })]);
    // Perceived by the Mate that asked, and by no one else.
    expect(delivered(queued)).toEqual([["moulder"]]);
  });

  it("posts nothing twice, and nothing for a bounded movement", async () => {
    for (const found of [outcome({ lineExists: true }), outcome({ movement: true }), null]) {
      const { run, posted, queued } = world(found);
      await run("action_outcome", job);
      expect(posted).toEqual([]);
      expect(queued).toEqual([]);
    }
  });

  it("says a shown miss failed, citing the reading, and delivers it; the board's word alone fails nothing", async () => {
    const DOCKED = { ...FIND_ENTRY, label: "going back to the dock", do: "dock", within: 240, expect: { reading: "local.telemetry.robot-state", becomes: "docked" } };
    const stuck = { id: "obs-stuck", providerId: "p-roomba", providerAlias: "Moulder's chassis", observationType: "local.telemetry.robot-state",
      fact: { summary: "Stuck.", value: "stuck" }, at: "2026-11-07T03:09:30.000Z", mediaIds: [] };
    const failed = world(outcome({ entry: DOCKED }, { label: "going back to the dock", response: { summary: "The motors stalled.", outcome: "failed" } }), { readings: [stuck] });
    await failed.run("action_outcome", job);
    expect(failed.posted[0]).toMatchObject({
      body: "Going back to the dock failed. A reading after the command showed local.telemetry.robot-state as stuck, not docked.", observationIds: ["obs-stuck"],
    });
    expect(failed.settled).toEqual([expect.objectContaining({ outcome: "failed" })]);
    expect(delivered(failed.queued)).toEqual([["moulder"]]);
    // The board said it failed, and nothing showed it: that is not a failure.
    const said = world(outcome({}, { response: { summary: "The motors stalled.", outcome: "failed" } }));
    await said.run("action_outcome", job);
    expect(said.posted[0]).toMatchObject({ body: expect.stringContaining("Playing its sound: not sure it happened.") });
  });

  describe("a reading the action brought back (pass on readings that changed)", () => {
    const POWER_ENTRY = { label: "turning on", do: "on", settings: {}, returns: "reading" as const, within: 30 };
    const plug = { "p-plug": { providerAlias: "Moulder's plug", mateId: "moulder",
      capabilities: [{ name: "tapo.reading.power", kind: "read", summary: "Power.", trigger: { kind: "value" } }] } };
    const power = (value: string) => ({ id: `obs-${value}`, providerId: "p-plug", providerAlias: "Moulder's plug", observationType: "tapo.reading.power",
      fact: { capability: "tapo.reading.power", summary: `Power: ${value}.`, value }, at: "2026-11-07T03:09:50.000Z", mediaIds: [] });
    const turnOn = outcome({ entry: POWER_ENTRY, deviceAlias: "Moulder's plug" }, { providerId: "p-plug", capability: "tapo.action.on", label: "turning on" });
    const before = (value: string) => ({ "p-plug tapo.reading.power": { inCondition: false, value, at: "2026-11-07T03:00:00.000Z" } });

    it("leaves waking the Mate to a reading that changed, and records nothing", async () => {
      const { run, posted, queued, judgements, taken } = world(turnOn, { devices: plug, readings: [power("on")], judgements: before("off") });
      await run("action_outcome", job);
      expect(posted).toHaveLength(1);
      expect(delivered(queued)).toEqual([]);
      expect(taken).toEqual(["p-plug tapo.reading.power"]);
      expect(judgements.get("p-plug tapo.reading.power")).toEqual(before("off")["p-plug tapo.reading.power"]);
    });

    it("tells the Mate how it went when the reading only repeated what it already was", async () => {
      const { run, queued } = world(turnOn, { devices: plug, readings: [power("on")], judgements: before("on") });
      await run("action_outcome", job);
      expect(delivered(queued)).toEqual([["moulder"]]);
    });

    // The two jobs run in either order. Each way, the Mate perceives the change once, from the reading, and no result line.
    const perceivedKinds = (queued: Record<string, unknown>[]) => queued.filter((work) => work.kind === "perceive")
      .map((work) => (work.payload as { perception: { kind: string } }).perception.kind);

    it("gives no result line when the reading's own job judged it first, from what that job recorded", async () => {
      const reading = power("on");
      const both = world(turnOn, { devices: plug, readings: [reading], observations: [reading], judgements: before("off") });
      await both.run("observation", { observationId: reading.id });
      expect(both.judgements.get("p-plug tapo.reading.power")).toMatchObject({ value: "on", at: reading.at, fired: true });
      await both.run("action_outcome", job);
      expect(perceivedKinds(both.queued)).toEqual(["sensed"]);
      expect(both.posted).toHaveLength(1);
    });

    it("gives no result line when the outcome job runs first, and the reading's own job then gives the Perception", async () => {
      const reading = power("on");
      const both = world(turnOn, { devices: plug, readings: [reading], observations: [reading], judgements: before("off") });
      await both.run("action_outcome", job);
      expect(perceivedKinds(both.queued)).toEqual([]);
      await both.run("observation", { observationId: reading.id });
      expect(perceivedKinds(both.queued)).toEqual(["sensed"]);
    });

    it("gives the result line, and no Perception, for a repeat, whichever job runs first", async () => {
      for (const order of [["observation", "action_outcome"], ["action_outcome", "observation"]] as const) {
        const reading = power("on");
        const both = world(turnOn, { devices: plug, readings: [reading], observations: [reading], judgements: before("on") });
        for (const kind of order) await both.run(kind, kind === "observation" ? { observationId: reading.id } : job);
        expect(perceivedKinds(both.queued), order.join(" then ")).toEqual(["result"]);
      }
    });

    // A later reading of the same capability, judged after the one that fired, does not hide it.
    const poweredAt = (id: string, value: string, at: string) => ({ ...power(value), id, at });
    const fired = poweredAt("obs-r1", "on", "2026-11-07T03:09:40.000Z");
    const repeat = poweredAt("obs-r2", "on", "2026-11-07T03:09:55.000Z");

    it("gives no result line when a reading fired and a later repeat was judged after it", async () => {
      const both = world(turnOn, { devices: plug, readings: [fired, repeat], observations: [fired, repeat], judgements: before("off") });
      await both.run("observation", { observationId: fired.id });
      await both.run("observation", { observationId: repeat.id });
      expect(both.judgements.get("p-plug tapo.reading.power")).toMatchObject({ id: repeat.id, fired: false,
        recent: [{ id: fired.id, fired: true }, { id: repeat.id, fired: false }] });
      await both.run("action_outcome", job);
      expect(perceivedKinds(both.queued)).toEqual(["sensed"]);
    });

    it("gives no result line when the outcome job runs before both readings' jobs, which then give one Perception", async () => {
      const both = world(turnOn, { devices: plug, readings: [fired, repeat], observations: [fired, repeat], judgements: before("off") });
      await both.run("action_outcome", job);
      expect(perceivedKinds(both.queued)).toEqual([]);
      await both.run("observation", { observationId: fired.id });
      await both.run("observation", { observationId: repeat.id });
      expect(perceivedKinds(both.queued)).toEqual(["sensed"]);
    });

    it("gives no result line when the outcome job runs between the two readings' jobs", async () => {
      const both = world(turnOn, { devices: plug, readings: [fired, repeat], observations: [fired, repeat], judgements: before("off") });
      await both.run("observation", { observationId: fired.id });
      await both.run("action_outcome", job);
      await both.run("observation", { observationId: repeat.id });
      expect(perceivedKinds(both.queued)).toEqual(["sensed"]);
    });

    it("decides again from a judgement recorded before it remembered its readings", async () => {
      const reading = power("on");
      const { run, queued } = world(turnOn, { devices: plug, readings: [reading],
        judgements: { "p-plug tapo.reading.power": { inCondition: false, value: "on", at: reading.at } } });
      await run("action_outcome", job);
      expect(perceivedKinds(queued)).toEqual(["result"]);
    });
  });

  it("says a command not sent did not go ahead, with the device's reason, and delivers it", async () => {
    const notSent = world(outcome({}, { commandStatus: "not_sent", outcome: "failed", response: { summary: "The camera didn't take a picture." } }));
    await notSent.run("action_outcome", job);
    expect(notSent.posted[0]).toMatchObject({ body: "Playing its sound didn't go ahead. Nothing was sent. The camera didn't take a picture.", observationIds: [] });
    expect(delivered(notSent.queued)).toEqual([["moulder"]]);
  });

  it("posts a picture's line with the picture it cites, and leaves waking the Mate to its own picture", async () => {
    const picture = { id: "obs-pic", providerId: "p-roomba", providerAlias: "Moulder's chassis", observationType: "pi.camera.frame-observation",
      fact: { summary: "A picture taken when asked.", answersAction: "a1" }, at: "2026-11-07T03:10:02.000Z", mediaIds: ["media-9"] };
    const { run, posted, queued, settled } = world(outcome({ entry: PICTURE_ENTRY, resultObservationId: "obs-pic" },
      { capability: "pi.camera.take-picture", label: "taking a picture", resultMediaIds: ["media-9"], response: { summary: "Took a picture and sent it." } }),
    { observations: [picture] });
    await run("action_outcome", job);
    expect(posted).toEqual([expect.objectContaining({ observationIds: ["obs-pic"], mediaIds: ["media-9"], body: "Taking a picture: Its picture came back after the command." })]);
    expect(settled).toEqual([expect.objectContaining({ outcome: "successful", cited: [expect.objectContaining({ id: "obs-pic" })] })]);
    expect(delivered(queued)).toEqual([]);
  });

  // Steer gateway cameras, Requirement 8.8: a look is named by its label, says the classifier's reason, and shows its still.
  it("posts a camera look's line by its label, with the reason from the position read back and the still of the new view", async () => {
    const LOOK_ENTRY = { label: "looking at {view} for {seconds} seconds, then back", do: "camera-look", returns: "picture" as const, within: 40,
      settings: { view: { type: "view" as const, label: "View" }, seconds: { type: "number" as const, min: 5, max: 600, default: 30 } },
      expect: { reading: "onvif.ptz-position", matches: { pan: "{pan}", tilt: "{tilt}" }, tolerance: 0.03 } };
    const still = { id: "obs-still", providerId: "p-cam", providerAlias: "Deck cam", observationType: "rtsp.frame-observation",
      fact: { summary: "Looking at the gate.", position: { pan: 0.5, tilt: -0.2 }, answersAction: "a1" }, at: "2026-11-07T03:09:58.000Z", mediaIds: ["media-gate"] };
    const command = { action: "camera-look", view: "the gate", seconds: 20, pan: 0.5, tilt: -0.2 };
    const { run, posted, settled } = world(outcome({ entry: LOOK_ENTRY, resultObservationId: "obs-still", deviceAlias: "Deck cam" },
      { capability: "onvif.ptz-control", label: "looking at the gate for 20 seconds, then back", command, resultMediaIds: ["media-gate"],
        response: { summary: "Turned to the gate and took a still.",
          evidence: { capability: "onvif.ptz-position", value: { pan: 0.51, tilt: -0.2 }, before: { pan: 0, tilt: -1 }, at: FINISHED } } }),
    { observations: [still] });
    await run("action_outcome", job);
    expect(posted).toEqual([expect.objectContaining({
      body: "Looking at the gate for 20 seconds, then back: A reading after the command showed onvif.ptz-position as pan 0.5, tilt -0.2.",
      observationIds: ["obs-still"], mediaIds: ["media-gate"],
    })]);
    expect(settled).toEqual([expect.objectContaining({ outcome: "successful",
      cited: [expect.objectContaining({ source: "device_report" }), expect.objectContaining({ id: "obs-still" })] })]);
  });

  it("waits once for a picture that has not come, then says plainly that nothing came, once", async () => {
    const early = world(outcome({ entry: PICTURE_ENTRY }, { capability: "pi.camera.take-picture", label: "taking a picture" }), { now: () => Date.parse(FINISHED) + 5_000 });
    await early.run("action_outcome", job);
    expect(early.posted).toEqual([]);
    expect(early.queued).toEqual([expect.objectContaining({ kind: "action_outcome", payload: { actionId: "a1", waited: true },
      dedupeKey: "outcome:a1:wait", runAfter: new Date(Date.parse(FINISHED) + 60_000) })]);
    const late = world(outcome({ entry: PICTURE_ENTRY }, { capability: "pi.camera.take-picture", label: "taking a picture" }), { now: () => Date.parse(FINISHED) + 61_000 });
    await late.run("action_outcome", { ...job, waited: true });
    expect(late.posted).toEqual([expect.objectContaining({
      body: "Taking a picture: not sure it happened. Nothing came back from the device after the command. Missing: the device's own picture after the command.",
      observationIds: [], mediaIds: [] })]);
    expect(delivered(late.queued)).toEqual([["moulder"]]);
    // Even asked at once, past its time, it does not wait again.
    const asked = world(outcome({ entry: PICTURE_ENTRY }, { capability: "pi.camera.take-picture", label: "taking a picture" }), { now: () => Date.parse(FINISHED) + 61_000 });
    await asked.run("action_outcome", job);
    expect(asked.posted).toHaveLength(1);
  });

  it("posts a Try it's line with no addressee and delivers it to no one", async () => {
    const { run, posted, queued } = world(outcome({ mateId: null, askedIn: null }, { requestedBy: "owner", channelMessageId: null }));
    await run("action_outcome", job);
    expect(posted).toEqual([expect.objectContaining({ addresseeMateIds: [], request: { outcomeOf: "a1" } })]);
    expect(delivered(queued)).toEqual([]);
  });

  describe("a run that returns its path", () => {
    const RUN = { label: "a 45-second run, then back to the dock", does: "Runs.", do: "bounded-run", settings: {}, returns: "path" as const, within: 240,
      answeredBy: "local.telemetry.robot-path" };
    const run45 = () => outcome({ entry: RUN }, { capability: "local.action.bounded-start-stop", label: "a 45-second run, then back to the dock",
      command: { action: "bounded-run", seconds: 45 }, response: { summary: "Ran 45 s, back on the dock." } });
    const reading = { id: "obs-state", providerId: "p-roomba", providerAlias: "Moulder's chassis", observationType: "local.telemetry.robot-state",
      fact: { capability: "local.telemetry.robot-state", summary: "Back on the dock." }, at: "2026-11-07T03:10:01.000Z", mediaIds: [] };

    it("wakes the Mate once, by its own reading: the line is shown and not delivered", async () => {
      const { run, posted, queued } = world(run45(), { readings: [reading] });
      await run("action_outcome", job);
      expect(posted).toHaveLength(1);
      expect(delivered(queued)).toEqual([]);
    });

    it("still wakes the Mate once, by the line, when the owner turned that trigger off", async () => {
      const { run, posted, queued } = world(run45(), { readings: [reading], roombaTriggers: { "local.telemetry.robot-state": { enabled: false } } });
      await run("action_outcome", job);
      expect(posted).toHaveLength(1);
      expect(delivered(queued)).toEqual([["moulder"]]);
    });

    it("cites the path reading that answers a run, and no other reading of the robot", async () => {
      const path = { ...reading, id: "obs-path", observationType: "local.telemetry.robot-path", fact: { summary: "The path of the run." } };
      const { run, posted } = world(run45(), { readings: [reading, path] });
      await run("action_outcome", job);
      expect(posted[0]).toMatchObject({ body: "A 45-second run, then back to the dock: Its path came back after the command.", observationIds: ["obs-path"] });
      // A status reading alone is not the run's path (review finding 1).
      const status = world(run45(), { readings: [reading] });
      await status.run("action_outcome", job);
      expect(status.posted[0]).toMatchObject({ body: expect.stringContaining("not sure it happened"), observationIds: [] });
    });

    it("wakes the Mate by the line when the run did not go ahead", async () => {
      const { run, queued } = world(outcome({ entry: RUN }, { commandStatus: "not_sent", outcome: "failed", label: "a 45-second run, then back to the dock" }), { readings: [reading] });
      await run("action_outcome", job);
      expect(delivered(queued)).toEqual([["moulder"]]);
    });
  });

  describe("classify, settle, then say it (Classify outcomes from post-action evidence)", () => {
    const SWITCH = { label: "turning the plug {power}", do: "switch", settings: {}, returns: "reading" as const, within: 20,
      expect: { reading: "plug.reading.power", becomes: "{power}" } };
    const plug = (over: Record<string, unknown> = {}, action: Record<string, unknown> = {}) =>
      outcome({ entry: SWITCH, ...over }, { capability: "plug.action.switch", label: "turning the plug on", command: { action: "switch", power: "on" },
        response: { summary: "Sent.", outcome: "successful" }, ...action });
    const power = (id: string, value: unknown, at: string) => ({ id, providerId: "p-roomba", providerAlias: "Moulder's chassis",
      observationType: "plug.reading.power", fact: { summary: `Power ${String(value)}.`, value }, at, mediaIds: [] });

    it("says successful, citing the fresh reading that meets the expect, and settles it once", async () => {
      const { run, posted, settled, queued } = world(plug(), { readings: [power("obs-on", true, "2026-11-07T03:10:05.000Z")] });
      await run("action_outcome", job);
      expect(settled).toEqual([expect.objectContaining({ outcome: "successful", reason: "A reading after the command showed plug.reading.power as on." })]);
      expect(posted).toEqual([expect.objectContaining({
        body: "Turning the plug on: A reading after the command showed plug.reading.power as on.", observationIds: ["obs-on"] })]);
      // Its reading did not wake the Mate (no trigger), so the line does, once.
      expect(delivered(queued)).toEqual([["moulder"]]);
    });

    it("says failed, never successful, when the plug was asked to turn off and its answer still reads on (a stuck relay)", async () => {
      // As the Gateway does it: claimed 3 s before the result, its one fresh reading the linked answer 2 s after the claim.
      const stuck = { ...power("obs-stuck", true, "2026-11-07T03:09:59.000Z"), fact: { summary: "Power on.", value: true, answersAction: "a1" } };
      const off = () => plug({ resultObservationId: "obs-stuck", claimedAt: "2026-11-07T03:09:57.000Z" },
        { label: "turning the plug off", command: { action: "switch", power: "off" } });
      // At the result the device has not had its time yet: the job waits.
      const early = world(off(), { readings: [stuck], now: () => Date.parse(FINISHED) + 1_000 });
      await early.run("action_outcome", job);
      expect(early.posted).toEqual([]);
      expect(early.queued).toEqual([expect.objectContaining({ dedupeKey: "outcome:a1:wait" })]);
      // After its wait, nothing newer came, and the answer did not show off: failed, citing it.
      // A retry 30 s later that worked answers another action and is after this one's window: it is not cited.
      const retry = { ...power("obs-retry", false, "2026-11-07T03:10:30.000Z"), fact: { summary: "Power off.", value: false, answersAction: "a2" } };
      const { run, posted, settled } = world(off(), { readings: [stuck, retry], now: () => Date.parse(FINISHED) + 51_000 });
      await run("action_outcome", { ...job, waited: true });
      expect(settled).toEqual([expect.objectContaining({ outcome: "failed" })]);
      expect(posted[0]).toMatchObject({ body: "Turning the plug off failed. A reading after the command showed plug.reading.power as true, not off.", observationIds: ["obs-stuck"] });
    });

    it("waits for the reading, then says inconclusive and what was missing; the board's successful is not passed on", async () => {
      const early = world(plug(), { now: () => Date.parse(FINISHED) + 5_000 });
      await early.run("action_outcome", job);
      expect(early.posted).toEqual([]);
      expect(early.settled).toEqual([]);
      expect(early.queued).toEqual([expect.objectContaining({ dedupeKey: "outcome:a1:wait", runAfter: new Date(Date.parse(FINISHED) + 50_000) })]);
      const late = world(plug(), { now: () => Date.parse(FINISHED) + 51_000 });
      await late.run("action_outcome", { ...job, waited: true });
      expect(late.posted).toEqual([expect.objectContaining({
        body: "Turning the plug on: not sure it happened. The device said it worked, but nothing showed it. Missing: a reading of plug.reading.power after the command.",
        observationIds: [] })]);
      expect(late.settled).toEqual([expect.objectContaining({ outcome: "inconclusive" })]);
    });

    it("never cites a reading taken before the claim, whatever its value", async () => {
      const { run, settled } = world(plug(), { readings: [power("obs-new", true, "2026-11-07T03:06:00.000Z")], now: () => Date.parse(FINISHED) + 51_000 });
      // The reading arrived after the claim, but the device took it before: its own time says so.
      const readings = [{ ...power("obs-old", true, "2026-11-07T03:06:00.000Z"), sourceTime: "2026-11-07T03:04:00.000Z" }];
      const old = world(plug(), { readings, now: () => Date.parse(FINISHED) + 51_000 });
      await old.run("action_outcome", { ...job, waited: true });
      expect(old.settled).toEqual([expect.objectContaining({ outcome: "inconclusive", cited: [] })]);
      expect(old.posted[0]).toMatchObject({ observationIds: [] });
      // The same reading taken after the claim counts.
      await run("action_outcome", { ...job, waited: true });
      expect(settled).toEqual([expect.objectContaining({ outcome: "successful" })]);
    });

    it("posts one line and settles once when the job runs twice", async () => {
      const twice = world(plug(), { readings: [power("obs-on", true, "2026-11-07T03:10:05.000Z")] });
      await twice.run("action_outcome", job);
      await twice.run("action_outcome", { ...job, waited: true });
      expect(twice.posted).toHaveLength(1);
      expect(twice.settled).toHaveLength(1);
      expect(delivered(twice.queued)).toEqual([["moulder"]]);
    });

    it("says what was settled first when another run settled it before this one posted", async () => {
      const { run, posted, settled } = world(plug(), {
        readings: [power("obs-on", true, "2026-11-07T03:10:05.000Z")],
        settledBefore: { outcome: "inconclusive", reason: "Settled before. Missing: a reading.", cited: [] },
      });
      await run("action_outcome", job);
      expect(settled).toEqual([]);
      expect(posted).toEqual([expect.objectContaining({ body: "Turning the plug on: not sure it happened. Settled before. Missing: a reading.", observationIds: [] })]);
    });

    it("judges the device's own before-and-after in its answer, without an expect", async () => {
      const MUTE = { label: "muting the alarm", do: "mute", settings: {}, returns: "nothing" as const };
      const { run, posted } = world(outcome({ entry: MUTE }, { label: "muting the alarm", response: {
        summary: "Muted.", evidence: { capability: "alarm.reading.muted", before: false, value: true, wanted: true, at: FINISHED } } }));
      await run("action_outcome", job);
      expect(posted[0]).toMatchObject({ body: "Muting the alarm: The device read alarm.reading.muted as false before the command and true after it.", observationIds: [] });
    });
  });

  describe("an Observation that names an action", () => {
    const answer = (fact: Record<string, unknown>) => ({
      id: "obs-pic", providerId: "p-roomba", providerAlias: "Moulder's chassis", observationType: "pi.camera.frame-observation",
      fact: { summary: "A picture taken when asked.", ...fact }, at: "2026-11-07T03:10:02.000Z", mediaIds: ["media-9"],
    });

    it("is linked, wakes its own Mate whatever the owner's trigger settings say, and reports the action now", async () => {
      const { run, linked, queued } = world(null, { observations: [answer({ answersAction: "a1" })] });
      await run("observation", { observationId: "obs-pic" });
      expect(linked).toEqual([["a1", "obs-pic"]]);
      expect(delivered(queued)).toEqual([["moulder"]]);
      expect(queued).toContainEqual(expect.objectContaining({ kind: "action_outcome", dedupeKey: "outcome:a1:result" }));
    });

    it("is an ordinary reading when the database refuses it, when it names nothing, or when only a sentence says what it asked for", async () => {
      for (const fact of [{ answersAction: "a-other" }, {}, { askedFor: "a 10-second run Moulder asked for" }]) {
        const { run, linked, queued } = world(null, { observations: [answer(fact)] });
        await run("observation", { observationId: "obs-pic" });
        expect(linked, JSON.stringify(fact)).toEqual([]);
        expect(delivered(queued), JSON.stringify(fact)).toEqual([]);
      }
    });
  });
});

describe("cardText", () => {
  const reading = (summary: string) => ({ observationType: "tuya_event", fact: { summary } }) as Parameters<typeof cardText>[0];
  it("puts one full stop between a Tuya reading's or event's summary and the reason", () => {
    expect(cardText(reading("unlock password: 1."), "Unlocked by password.")).toBe("unlock password: 1. Unlocked by password.");
    expect(cardText(reading("va humidity: 20 %."), "20 is below 30.")).toBe("va humidity: 20 %. 20 is below 30.");
    expect(cardText(reading("Motion"), "Unlocked by password.")).toBe("Motion. Unlocked by password.");
  });

  const untimed = (summary: string, deviceTime: string) =>
    ({ observationType: "tuya.reading.alarm-state", fact: { summary, deviceTime, value: "alarm" } }) as Parameters<typeof cardText>[0];
  it("leaves out that the device's own time was not available, and nothing else", () => {
    expect(cardText(untimed(`Smoke sensor status: alarm. ${DEVICE_TIME_UNKNOWN}`, "unknown"), "The alarm is sounding."))
      .toBe("Smoke sensor status: alarm. The alarm is sounding.");
    expect(cardText(untimed(`Smoke sensor value: 12. ${DEVICE_TIME_UNKNOWN}`, "unknown"), "That is above 0."))
      .toBe("Smoke sensor value: 12. That is above 0.");
    // Only at the very end, and only when the reading says its device time is unknown.
    expect(cardText(untimed(`${DEVICE_TIME_UNKNOWN} Smoke sensor status: alarm.`, "unknown"), "The alarm is sounding."))
      .toBe(`${DEVICE_TIME_UNKNOWN} Smoke sensor status: alarm. The alarm is sounding.`);
    expect(cardText(untimed(`Smoke sensor status: alarm. ${DEVICE_TIME_UNKNOWN}`, "reported"), "The alarm is sounding."))
      .toBe(`Smoke sensor status: alarm. ${DEVICE_TIME_UNKNOWN} The alarm is sounding.`);
  });

  it("matches the sentence the Gateway's own test says it sends", () => {
    const gatewayTest = readFileSync(new URL("../../../packages/gateway/test_animates_gateway.py", import.meta.url), "utf8");
    const asserted = /self\.assertIn\("(The device's own time[^"]*)", temp\["summary"\]\)/u.exec(gatewayTest)?.[1];
    expect(asserted).toBe(DEVICE_TIME_UNKNOWN);
  });
});

describe("what a Mate is given, in fields (group 11)", () => {
  const owner = { id: "l2", kind: "told" as const, source: "Owner", summary: "Anyone awake?", at: "2026-11-07T01:01:00.000Z", from: "member" as const };
  const stored = (id: string, text: string, kind: string) => ({
    id, title: text, createdAt: "2026-11-06T00:00:00.000Z", importance: 3, about: [], sources: [{ kind, messageId: `${id}-line` }],
    recollection: [{ text, label: "character_interpretation", citations: [] }], from: "2026-11-06T00:00:00.000Z", to: "2026-11-06T01:00:00.000Z",
  });
  const withContinuity = async <T>(continuity: Record<string, unknown>, work: () => Promise<T>): Promise<T> => {
    const original = crew[1]!;
    crew[1] = { ...original, continuity };
    try { return await work(); } finally { crew[1] = original; }
  };
  const continuity = {
    beliefs: [{ id: "b1", summary: "Something large uses the rail.", disposition: "supported", sources: [{ kind: "told_by_member", messageId: "b1-line" }, { kind: "concluded", ids: [] }] }],
    memories: [
      stored("m-mate", "The camera said it was a deer.", "told_by_mate"),
      stored("m-member", "The owner said they were away.", "told_by_member"),
      stored("m-both", "Seen, then told about again.", "sensed"),
    ],
  };
  const fields = (items: readonly { from: readonly string[] }[]) => items.map((item) => item.from);

  it("gives each memory and belief its origin as a field in the Thought and in the line, with both kinds of told as told", async () => {
    const { run, model } = harness();
    model.think.mockImplementation(async (input: ThoughtInput) => ({
      urgeStep: input.mate.name === "Deep Focus" ? "new" : "nothing", urge: input.mate.name === "Deep Focus" ? 0.7 : 0.1, importance: 3, reason: "r", text: "t", cites: [],
    }));
    await withContinuity(continuity, () => run("perceive", { perception: owner, receiverMateIds: ["deep-focus"], momentId: "moment-1", mateLines: 0 }));
    const thinking = model.think.mock.calls[0]![0].mate;
    const speaking = model.speak.mock.calls[0]![0].mate;
    for (const mate of [thinking, speaking]) {
      const byId = new Map(mate.memories.map((memory) => [memory.id, memory]));
      expect(byId.get("m-mate")).toMatchObject({ text: "The camera said it was a deer.", from: ["told"] });
      expect(byId.get("m-member")).toMatchObject({ text: "The owner said they were away.", from: ["told"] });
      expect(byId.get("m-both")).toMatchObject({ from: ["seen"] });
      expect(mate.memories.every((memory) => !/^\[/u.test(memory.text))).toBe(true);
      expect(fields(mate.beliefs)).toEqual([["told", "concluded"]]);
      expect(mate.beliefs[0]!.summary).toBe("Something large uses the rail.");
    }
  });

  it("carries noApproval on the action the platform runs without approval, and on no other", () => {
    const body = (action: Record<string, unknown>, name: string) => ({
      ...crew[0]!, body: { ...crew[0]!.body!, capabilities: [
        { name, kind: "physical_action", summary: "x", status: "available", action: { label: "an action", do: "x", returns: "nothing", ...action } },
      ] },
    });
    expect(crewMember(body({ do: "dock" }, "any.capability.name") as never).actions[0]).toMatchObject({ id: "any.capability.name", noApproval: true });
    expect(crewMember(body({ do: "bounded-run" }, "local.action.dock") as never).actions[0]).not.toHaveProperty("noApproval");
  });
});

describe("a Mate knows its Body: Capability_Briefs in a turn", () => {
  const SPEAKER = {
    name: "any.speaker.speak", kind: "physical_action", summary: "Say a line aloud.", status: "available" as const,
    purpose: "Say something aloud to the people near your Body.",
    action: { label: "saying a line aloud", does: "Plays a line through the speaker.", do: "speak", settings: {}, returns: "nothing" as const, mate: false },
  };
  const LIGHTS = {
    name: "any.lights.show", kind: "physical_action", summary: "Show a colour.", status: "available" as const,
    action: { label: "showing a colour", does: "Lights the LEDs.", do: "show-light", settings: {}, returns: "nothing" as const, mate: false },
  };
  const LOOK = {
    name: "any.camera.take-picture", kind: "physical_action", summary: "Take a picture now.", status: "available" as const,
    purpose: "Look at where you are.",
    action: { label: "taking a picture", does: "Takes one picture.", do: "take-picture", settings: {}, returns: "picture" as const, within: 30 },
  };
  // It has learned 3 things about its look, so the look's interval holds (A Mate learns its own Body, Requirement 4.4).
  const voiced: ChannelMate = { ...crew[0]!, body: { ...roomba, capabilities: [...roomba.capabilities, SPEAKER, LIGHTS, { ...LOOK, bodyFacts: 3 }] } };
  const cast = [voiced, crew[1]!, crew[2]!];

  it("gives the Mate its own Body as briefs, with the speaker's and its uses' limits, and another Mate's Body never", async () => {
    const asked: string[] = [];
    const { run, model } = harness({ crew: cast, extra: {
      voice: { mateSpeechState: async (_env: string, mateId: string) => { asked.push(mateId); return { present: true, speakEnabled: true, speakWorking: true, quietNow: true, listening: "button" }; } },
      deviceActions: { forItselfUses: async () => [
        { providerId: "p-roomba", mateId: "moulder", capability: LOOK.name, createdAt: new Date(Date.now() - 10_000).toISOString() },
        // Another Body's use is never this Mate's.
        { providerId: "p-cam", mateId: "deep-focus", capability: LOOK.name, createdAt: new Date().toISOString() },
      ] },
    } });
    await run("mate_turn", { mateId: "moulder", wake: "member", chain: 0 });
    const input = model.speak.mock.calls[0]![0];
    expect(asked).toEqual(["moulder"]);
    const speak = input.mate.actions.find((action) => action.sayAloud === true)!;
    expect(speak).toMatchObject({ use: "yourself", purpose: SPEAKER.purpose, limits: ["It is quiet hours, so nothing is said aloud now."] });
    expect(speak).not.toHaveProperty("id");
    const look = input.mate.actions.find((action) => action.id === LOOK.name)!;
    expect(look).toMatchObject({ use: "propose", forItself: true, purpose: "Look at where you are." });
    expect(look.limits).toEqual(expect.arrayContaining([expect.stringMatching(/^You used it \d+ seconds ago; you can again in \d+ seconds\.$/u)]));
    expect(input.mate.others).toEqual([{ what: "Lights the LEDs.", working: true, use: "owner_only", limits: [] }]);
    expect(input.mate.senses.every((sense) => sense.use === "automatic" && Array.isArray(sense.limits))).toBe(true);
    // The others in the crew carry no brief of their Body: no purpose, use or limits.
    for (const other of input.crew) {
      for (const ability of [...other.senses, ...other.actions]) {
        expect(ability).not.toHaveProperty("limits");
        expect(ability).not.toHaveProperty("use");
        expect(ability).not.toHaveProperty("purpose");
      }
      expect(other).not.toHaveProperty("others");
    }
    // The system it is sent has the Body and speaking sections.
    expect(mateSystem(input.mate)).toContain("Speaking aloud:");
  });

  it("reads no speaker state for a Body without a speaker, and no uses for a Body with nothing that gives back", async () => {
    const touched: string[] = [];
    const { run } = harness({ extra: {
      voice: { mateSpeechState: async () => { touched.push("speech"); return null; } },
      deviceActions: { forItselfUses: async () => { touched.push("uses"); return []; } },
    } });
    await run("mate_turn", { mateId: "deep-focus", wake: "member", chain: 0 });
    expect(touched).toEqual([]);
  });
});

describe("a Mate knows its Body: saying aloud and using an action for itself", () => {
  const SPEAKER = {
    name: "any.speaker.speak", kind: "physical_action", summary: "Say a line aloud.", status: "available" as const,
    action: { label: "saying a line aloud", does: "Plays a line through the speaker.", do: "speak", settings: {}, returns: "nothing" as const, mate: false },
  };
  const LOOK = {
    name: "any.camera.take-picture", kind: "physical_action", summary: "Take a picture now.", status: "available" as const,
    action: { label: "taking a picture", does: "Takes one picture.", do: "take-picture", settings: {}, returns: "picture" as const, within: 30 },
  };
  const voiced: ChannelMate = { ...crew[0]!, body: { ...roomba, capabilities: [...roomba.capabilities, SPEAKER, LOOK] } };
  const cast = [voiced, crew[1]!, crew[2]!];
  const turn = (over: Partial<MateTurn>): MateTurn => ({ say: null, addressMateIds: [], showImage: false, picture: null, propose: null, ...over });
  const owner = { id: "l2", kind: "told" as const, source: "Owner", summary: "Anyone awake?", at: "2026-11-07T01:01:00.000Z", from: "member" as const };
  const speaks = (name: string) => async (input: ThoughtInput): Promise<MateThought> => ({
    urgeStep: input.mate.name === name ? "new_and_matters_now" : "nothing", urge: input.mate.name === name ? 0.9 : 0, importance: 3, reason: "r", text: "t", cites: [],
  });
  /** The `speak` jobs that would say a line aloud later, apart from the sweeps that delete a line's audio. */
  const speakJobs = (queued: Record<string, unknown>[]) => queued
    .filter((work) => work.kind === "speak" && (work.payload as Record<string, unknown>).sweep === undefined).map((work) => work.payload);
  const sweeps = (queued: Record<string, unknown>[]) => queued
    .filter((work) => work.kind === "speak" && (work.payload as Record<string, unknown>).sweep !== undefined).map((work) => work.payload);

  it("posts words said aloud first, as the Mate's own line marked said aloud, and says only that line aloud", async () => {
    const { run, model, posted, queued, turnInputs, voiced } = harness({ crew: cast, voice: true });
    model.speak.mockResolvedValueOnce(turn({ say: "In the channel.", sayAloud: "Hello, room." }));
    await run("mate_turn", { mateId: "moulder", wake: "member", chain: 0 });
    expect(posted).toEqual([
      expect.objectContaining({ senderKind: "mate", senderMateId: "moulder", body: "Hello, room.", request: { saidAloud: true }, addresseeMateIds: [] }),
      expect.objectContaining({ senderKind: "mate", senderMateId: "moulder", body: "In the channel." }),
    ]);
    expect(posted[1]).not.toHaveProperty("request.saidAloud");
    expect(voiced.synthesized).toEqual(["Hello, room."]);
    expect(voiced.speech).toEqual([expect.objectContaining({ mateId: "moulder", lineId: "msg-1", bytes: 32_000 })]);
    expect(speakJobs(queued)).toEqual([]);
    expect(turnInputs.map((input) => input.channelEntryId)).toEqual(["msg-1", "msg-2"]);
  });

  it("never says a plain Channel line aloud (Requirement 4.1)", async () => {
    const { run, model, queued, voiced } = harness({ crew: cast, voice: true });
    model.speak.mockResolvedValueOnce(turn({ say: "Only in the channel." }));
    await run("mate_turn", { mateId: "moulder", wake: "member", chain: 0 });
    expect(speakJobs(queued)).toEqual([]);
    expect(voiced.synthesized).toEqual([]);
    expect(voiced.speech).toEqual([]);
  });

  it("queues the Speak_Action within the turn that said it, with its sweep, and leaves no speak job behind", async () => {
    for (const how of ["mate_turn", "perceive"] as const) {
      const { run, model, queued, voiced, logged } = harness({ crew: cast, voice: true });
      model.think.mockImplementation(speaks("Moulder"));
      model.speak.mockResolvedValueOnce(turn({ sayAloud: "Hello, room." }));
      if (how === "mate_turn") await run("mate_turn", { mateId: "moulder", wake: "member", chain: 0 });
      else await run("perceive", { perception: owner, receiverMateIds: ["moulder", "deep-focus", "scullery"], momentId: "moment-1", mateLines: 0 });
      // Already there when the turn's handler returns: the board does not wait behind the next turn in the queue.
      expect(voiced.speech).toEqual([expect.objectContaining({ lineId: "msg-1" })]);
      expect(voiced.put).toHaveLength(1);
      expect(speakJobs(queued)).toEqual([]);
      expect(sweeps(queued)).toEqual([{ sweep: "speech-1", round: 0 }]);
      expect(logged.join("\n")).not.toContain("Hello, room.");
    }
  });

  it("leaves one speak job, keyed by the line, when saying it at once fails unexpectedly, and never logs the words", async () => {
    const { run, model, queued, voiced, logged, posted } = harness({ crew: cast, voice: true, extra: {
      voice: { queueSpeech: async () => { throw new Error("connection lost while saying Hello, room."); } },
    } });
    model.speak.mockResolvedValueOnce(turn({ sayAloud: "Hello, room." }));
    await run("mate_turn", { mateId: "moulder", wake: "member", chain: 0 });
    expect(queued.filter((work) => work.kind === "speak")).toEqual([
      expect.objectContaining({ payload: { messageId: "msg-1" }, dedupeKey: "speak:msg-1" }),
    ]);
    // Its audio is not kept, the Mate is not told it was refused, and the words are in no log line.
    expect(voiced.deleted).toEqual(voiced.put);
    expect(posted.filter((message) => message.senderKind === "director")).toEqual([]);
    expect(logged.join("\n")).not.toContain("Hello, room.");
    expect(logged).toContainEqual(expect.stringContaining("wasn't said aloud at once (Error)"));
  });

  it("says a line aloud from its speak job when its turn could not, and only once", async () => {
    const { run, model, queued, voiced, posted, speechAudio } = harness({ crew: cast, voice: true });
    const put = speechAudio.put;
    // The audio store fails once, in the turn.
    speechAudio.put = async () => { speechAudio.put = put; throw new Error("storage unavailable"); };
    model.speak.mockResolvedValueOnce(turn({ sayAloud: "Hello, room." }));
    await run("mate_turn", { mateId: "moulder", wake: "member", chain: 0 });
    expect(voiced.speech).toEqual([]);
    expect(speakJobs(queued)).toEqual([{ messageId: "msg-1" }]);
    await run("speak", { messageId: "msg-1" });
    expect(voiced.speech).toEqual([expect.objectContaining({ lineId: "msg-1" })]);
    expect(sweeps(queued)).toEqual([{ sweep: "speech-1", round: 0 }]);
    expect(posted.filter((message) => message.senderKind === "director")).toEqual([]);
  });

  it("does nothing more for a line already queued, from a retried or late speak job (no double queue)", async () => {
    const { run, model, queued, voiced, posted } = harness({ crew: cast, voice: true });
    model.speak.mockResolvedValueOnce(turn({ sayAloud: "Hello, room." }));
    await run("mate_turn", { mateId: "moulder", wake: "member", chain: 0 });
    expect(voiced.speech).toHaveLength(1);
    await run("speak", { messageId: "msg-1" });
    await run("speak", { messageId: "msg-1" }, 2);
    expect(voiced.synthesized).toEqual(["Hello, room."]);
    expect(voiced.speech).toHaveLength(1);
    expect(voiced.put).toHaveLength(1);
    expect(sweeps(queued)).toHaveLength(1);
    // Nothing tells the Mate its words were not said: they were.
    expect(posted.filter((message) => message.senderKind === "director")).toEqual([]);
  });

  it("tells the Mate its words were not said when the database refuses them, with no speak job to try again", async () => {
    const { run, model, queued, voiced, posted } = harness({ crew: cast, voice: true, extra: {
      voice: { queueSpeech: async () => { throw new VoiceError("invalid_input", "Its speaker is not working."); } },
    } });
    model.speak.mockResolvedValueOnce(turn({ sayAloud: "Hello, room." }));
    await run("mate_turn", { mateId: "moulder", wake: "member", chain: 0 });
    expect(queued.filter((work) => work.kind === "speak")).toEqual([]);
    expect(voiced.deleted).toEqual(voiced.put);
    expect(posted.at(-1)).toMatchObject({ senderKind: "director", addresseeMateIds: ["moulder"], wakeReason: "none",
      body: "Moulder: saying it aloud didn't go ahead. Its speaker is not working." });
  });

  it("queues nothing to say aloud without a speech service, as before", async () => {
    const { run, model, queued } = harness({ crew: cast });
    model.speak.mockResolvedValueOnce(turn({ sayAloud: "Hello, room." }));
    await run("mate_turn", { mateId: "moulder", wake: "member", chain: 0 });
    expect(queued.filter((work) => work.kind === "speak")).toEqual([]);
  });

  it("counts each line in the Moment, hands on the last, and lets a turn say aloud with no Channel line", async () => {
    const both = harness({ crew: cast });
    both.model.think.mockImplementation(speaks("Moulder"));
    both.model.speak.mockResolvedValueOnce(turn({ say: "In the channel.", sayAloud: "Hello, room." }));
    await both.run("perceive", { perception: owner, receiverMateIds: ["moulder", "deep-focus", "scullery"], momentId: "moment-1", mateLines: 2 });
    expect(both.queued.filter((work) => work.kind === "perceive")).toEqual([expect.objectContaining({
      payload: expect.objectContaining({ mateLines: 4, perception: expect.objectContaining({ id: "msg-2" }) }),
    })]);
    expect(both.thoughts.find((thought) => thought.mateId === "moulder")).toMatchObject({ spoke: true, channelMessageId: "msg-2" });

    // Two lines at four already reach the cap of six: the last is recorded with it and handed on to no one.
    const capped = harness({ crew: cast });
    capped.model.think.mockImplementation(speaks("Moulder"));
    capped.model.speak.mockResolvedValueOnce(turn({ say: "In the channel.", sayAloud: "Hello, room." }));
    await capped.run("perceive", { perception: owner, receiverMateIds: ["moulder", "deep-focus", "scullery"], momentId: "moment-1", mateLines: MOMENT_CAP - 2 });
    expect(capped.posted[1]).toMatchObject({ request: { momentCapped: true } });
    expect(capped.queued.filter((work) => work.kind === "perceive")).toEqual([]);

    const aloudOnly = harness({ crew: cast, voice: true });
    aloudOnly.model.think.mockImplementation(speaks("Moulder"));
    aloudOnly.model.speak.mockResolvedValueOnce(turn({ sayAloud: "Hello, room." }));
    await aloudOnly.run("perceive", { perception: owner, receiverMateIds: ["moulder", "deep-focus", "scullery"], momentId: "moment-1", mateLines: 0 });
    expect(aloudOnly.posted).toEqual([expect.objectContaining({ body: "Hello, room.", request: { saidAloud: true } })]);
    expect(aloudOnly.voiced.speech).toEqual([expect.objectContaining({ lineId: "msg-1" })]);
    expect(aloudOnly.queued.filter((work) => work.kind === "perceive")).toEqual([expect.objectContaining({ payload: expect.objectContaining({ mateLines: 1 }) })]);
  });

  it("tells the Mate, in the Channel and its next turn, that words its limits ruled out were not said, and wakes no one", async () => {
    const { run, model, posted, queued } = harness({ crew: cast });
    model.speak.mockResolvedValueOnce(turn({ sayAloudRefused: "It is quiet hours, so nothing is said aloud now." }));
    await run("mate_turn", { mateId: "moulder", wake: "member", chain: 0 });
    expect(posted).toEqual([expect.objectContaining({
      senderKind: "director", addresseeMateIds: ["moulder"], wakeReason: "none",
      body: "Moulder: saying it aloud didn't go ahead. It is quiet hours, so nothing is said aloud now.",
      request: { refused: { what: "saying it aloud", reason: "It is quiet hours, so nothing is said aloud now." } },
    })]);
    expect(queued.filter((work) => work.kind === "perceive" || work.kind === "speak")).toEqual([]);
  });

  it("makes a use for itself with no line, marked For_Itself, and winds the exchange down", async () => {
    const { run, model, posted, proposed, queued } = harness({ crew: cast });
    model.speak.mockResolvedValueOnce(turn({ propose: { action: LOOK.name, settings: {}, forItself: true } }));
    await run("mate_turn", { mateId: "moulder", wake: "member", chain: 0 });
    expect(posted).toEqual([]);
    expect(proposed).toEqual([[ENV, "moulder", LOOK.name, {}, "Used for itself, to find something out.", null, null, { forItself: true }]]);
    expect(queued).toEqual([expect.objectContaining({ kind: "wrap_up" })]);
  });

  it("tells a refused use for itself to the Mate alone, never in the Channel", async () => {
    const { run, model, posted, queued } = harness({ crew: cast, refuseProposal: "You used it for yourself less than 60 seconds ago; you can again in 40 seconds." });
    model.speak.mockResolvedValueOnce(turn({ propose: { action: LOOK.name, settings: {}, forItself: true } }));
    await run("mate_turn", { mateId: "moulder", wake: "member", chain: 0 });
    expect(posted).toEqual([]);
    expect(queued.filter((work) => work.kind === "perceive")).toEqual([expect.objectContaining({ payload: expect.objectContaining({
      receiverMateIds: ["moulder"],
      // From its own device, not the Director: not addressed, so its Talkativeness holds it back (fixes after review).
      perception: expect.objectContaining({ kind: "result", from: "card", source: "Moulder's chassis",
        summary: "taking a picture didn't go ahead. You used it for yourself less than 60 seconds ago; you can again in 40 seconds." }),
    }) })]);
  });

  it("counts a use for itself with no line toward the Moment's cap, so refusals cannot loop (fixes after review)", async () => {
    const refuse = "You used it for yourself less than 60 seconds ago; you can again in 40 seconds.";
    // With room left, the refusal is delivered in the Moment, one line further on.
    const room = harness({ crew: cast, refuseProposal: refuse });
    room.model.think.mockImplementation(speaks("Moulder"));
    room.model.speak.mockResolvedValueOnce(turn({ propose: { action: LOOK.name, settings: {}, forItself: true } }));
    await room.run("perceive", { perception: owner, receiverMateIds: ["moulder"], momentId: "moment-1", mateLines: 2 });
    expect(room.queued.filter((work) => work.kind === "perceive")).toEqual([expect.objectContaining({ payload: expect.objectContaining({ mateLines: 3 }) })]);
    // At the cap, it is not delivered: a Mate that keeps being refused stops.
    const full = harness({ crew: cast, refuseProposal: refuse });
    full.model.think.mockImplementation(speaks("Moulder"));
    full.model.speak.mockResolvedValueOnce(turn({ propose: { action: LOOK.name, settings: {}, forItself: true } }));
    await full.run("perceive", { perception: owner, receiverMateIds: ["moulder"], momentId: "moment-1", mateLines: MOMENT_CAP - 1 });
    expect(full.queued.filter((work) => work.kind === "perceive")).toEqual([]);
  });

  it("scales a refused use for itself by Talkativeness, as an unaddressed result (fixes after review)", async () => {
    const quiet = { ...voiced, profile: { ...voiced.profile, talkativeness: 0.5 } };
    const cast2 = [quiet, crew[1]!, crew[2]!];
    // The refusal as the worker delivers it, then that Perception thought about.
    const refusing = harness({ crew: cast2, refuseProposal: "You used it for yourself less than 60 seconds ago; you can again in 40 seconds." });
    refusing.model.speak.mockResolvedValueOnce(turn({ propose: { action: LOOK.name, settings: {}, forItself: true } }));
    await refusing.run("mate_turn", { mateId: "moulder", wake: "member", chain: 0 });
    const delivered = refusing.queued.find((work) => work.kind === "perceive")!.payload;
    const { run, model, thoughts } = harness({ crew: cast2 });
    model.think.mockImplementation(speaks("Moulder"));
    await run("perceive", delivered);
    expect(thoughts.find((thought) => thought.mateId === "moulder")).toMatchObject({ urge: 0.9, scaledUrge: 0.45 });
  });

  it("keeps only the words said aloud when the Moment has room for one more line, and marks it capped (fixes after review)", async () => {
    const { run, model, posted, queued, logged } = harness({ crew: cast });
    model.think.mockImplementation(speaks("Moulder"));
    model.speak.mockResolvedValueOnce(turn({ say: "In the channel.", sayAloud: "Hello, room." }));
    await run("perceive", { perception: owner, receiverMateIds: ["moulder", "deep-focus", "scullery"], momentId: "moment-1", mateLines: MOMENT_CAP - 1 });
    expect(posted).toEqual([expect.objectContaining({ body: "Hello, room.", request: { saidAloud: true, momentCapped: true } })]);
    expect(queued.filter((work) => work.kind === "perceive")).toEqual([]);
    expect(logged.join("\n")).not.toContain("Hello, room.");
  });

  it("attaches a proposal to the words said aloud when there is no Channel line (fixes after review)", async () => {
    const { run, model, posted, proposed } = harness({ crew: cast });
    model.speak.mockResolvedValueOnce(turn({ sayAloud: "Let me have a look.", propose: { action: LOOK.name, settings: {} } }));
    await run("mate_turn", { mateId: "moulder", wake: "member", chain: 0 });
    expect(posted).toEqual([expect.objectContaining({ body: "Let me have a look.", request: { saidAloud: true } })]);
    expect(proposed).toEqual([[ENV, "moulder", LOOK.name, {}, "Let me have a look.", "msg-1", null]]);
  });

  it("tells the Mate its words were not said until it says something aloud again, whatever else its Body does (fixes after review)", async () => {
    const note = { id: "n1", senderKind: "director", senderLabel: "Director", body: "Moulder: saying it aloud didn't go ahead. It is quiet hours, so nothing is said aloud now.",
      createdAt: "2026-11-07T01:02:00.000Z", addresseeMateIds: ["moulder"], mediaIds: [],
      request: { refused: { what: "saying it aloud", reason: "It is quiet hours, so nothing is said aloud now." } } };
    // Another of its actions open since does not hide it.
    const running = [{ id: "a9", providerId: "p-roomba", capability: "local.action.bounded-start-stop", requestedBy: "mate", approvalStatus: "approved",
      commandStatus: "claimed", outcome: null, reason: null, cited: [], command: null, response: null, blockedReason: null,
      createdAt: "2026-11-07T01:03:00.000Z", finishedAt: null, channelMessageId: null, purpose: "", label: "a run", resultMediaIds: [] }];
    const still = harness({ crew: cast, recent: [note], actions: running });
    await still.run("mate_turn", { mateId: "moulder", wake: "member", chain: 0 });
    expect(still.model.speak.mock.calls[0]![0].myRefusal).toBe("saying it aloud: It is quiet hours, so nothing is said aloud now.");
    // A later line said aloud clears it.
    const said = { id: "s1", senderKind: "mate", senderLabel: "Moulder", senderMateId: "moulder", body: "Hello.", createdAt: "2026-11-07T01:04:00.000Z",
      addresseeMateIds: [], mediaIds: [], request: { saidAloud: true } };
    const cleared = harness({ crew: cast, recent: [note, said] });
    await cleared.run("mate_turn", { mateId: "moulder", wake: "member", chain: 0 });
    expect(cleared.model.speak.mock.calls[0]![0]).not.toHaveProperty("myRefusal");
  });
});

describe("a Mate knows its Body: what a use for itself gives back", () => {
  const PICTURE_ENTRY = { label: "taking a picture", does: "Takes one still and sends it.", do: "take-picture", settings: {}, returns: "picture" as const, within: 30 };
  const outcome = (over: Record<string, unknown> = {}, action: Record<string, unknown> = {}) => ({
    action: { id: "a1", providerId: "p-roomba", capability: "pi.camera.take-picture", requestedBy: "mate", approvalStatus: "approved", commandStatus: "sent",
      outcome: null, reason: null, cited: [], command: { action: "take-picture" }, response: { summary: "Took a picture and sent it." }, blockedReason: null,
      createdAt: "2026-11-07T03:00:00.000Z", finishedAt: "2026-11-07T03:00:20.000Z", channelMessageId: null, purpose: "Used for itself.", label: "taking a picture",
      resultMediaIds: ["media-9"], forItself: true, ...action },
    deviceAlias: "Moulder's chassis", mateId: "moulder", askedIn: null, claimedAt: "2026-11-07T03:00:05.000Z", resultObservationId: null,
    movement: false, lineExists: false, entry: PICTURE_ENTRY, ...over,
  });
  const world = (found: ReturnType<typeof outcome>) => harness({ now: () => Date.parse("2026-11-07T03:10:00.000Z"), extra: { deviceActions: {
    outcomeOf: async () => found,
    settleOutcome: async () => true,
  } } } as never);

  it("posts no Outcome_Line for a picture it gave back, and leaves waking the Mate to the picture itself", async () => {
    const picture = { id: "obs-look", providerId: "p-roomba", providerAlias: "Moulder's chassis", observationType: "pi.camera.frame-observation",
      fact: { summary: "A picture taken when asked.", answersAction: "a1" }, at: "2026-11-07T03:00:15.000Z", mediaIds: ["media-9"] };
    const { run, posted, queued } = world(outcome({ resultObservationId: "obs-look" }));
    await run("action_outcome", { actionId: "a1" });
    expect(posted).toEqual([]);
    expect(queued.filter((work) => work.kind === "perceive")).toEqual([]);
    // The picture reaches its own Mate alone, with its own picture, as something its Body sensed.
    const seen = harness({ observations: [picture as ChannelObservation], extra: { deviceActions: { recordActionResult: async () => undefined } } });
    await seen.run("observation", { observationId: "obs-look" });
    expect(seen.posted).toEqual([]);
    expect(seen.queued.filter((work) => work.kind === "perceive")).toEqual([expect.objectContaining({
      payload: expect.objectContaining({ receiverMateIds: ["moulder"], perception: expect.objectContaining({ id: "obs-look", kind: "sensed" }) }),
    })]);
  });

  it("tells only the Mate how it went when nothing came back, with no Outcome_Line", async () => {
    for (const action of [{ commandStatus: "not_sent", response: { summary: "The camera didn't take a picture." } }, {}]) {
      const { run, posted, queued } = world(outcome({}, action));
      await run("action_outcome", { actionId: "a1" });
      expect(posted).toEqual([]);
      expect(queued.filter((work) => work.kind === "perceive")).toEqual([expect.objectContaining({
        payload: expect.objectContaining({ receiverMateIds: ["moulder"], perception: expect.objectContaining({ id: "a1", kind: "result", source: "Moulder's chassis", from: "card" }) }),
      })]);
    }
  });
});

describe("a Mate knows its Body: being spoken to, and being named", () => {
  const SPEAKER = {
    name: "any.speaker.speak", kind: "physical_action", summary: "Say a line aloud.", status: "available" as const,
    action: { label: "saying a line aloud", does: "Plays a line through the speaker.", do: "speak", settings: {}, returns: "nothing" as const, mate: false },
  };
  const EARS = { name: "any.microphone.transcript", kind: "read", summary: "What a person said.", status: "available" as const, heard: true as const,
    reachesAs: "Someone in the room talked to you", trigger: { kind: "event", summary: "Someone spoke." } };
  const quietMoulder = { ...crew[0]!, profile: { ...crew[0]!.profile, talkativeness: 0.5 }, body: { ...roomba, capabilities: [...roomba.capabilities, SPEAKER, EARS] } };
  const cast = [quietMoulder, crew[1]!, crew[2]!];
  const heard: ChannelObservation = {
    id: "obs-heard", providerId: "p-roomba", providerAlias: "Moulder's chassis", observationType: "any.microphone.transcript",
    fact: { heard: true, words: "Are you awake?", madeBy: "speech-service" }, at: "2026-11-07T01:03:00.000Z", mediaIds: [],
  };
  const think = (urge: number) => async (input: ThoughtInput): Promise<MateThought> => ({
    urgeStep: stepAt(input.mate.name === "Moulder" ? urge : 0), urge: input.mate.name === "Moulder" ? urge : 0, importance: 3, reason: "r", text: "t", cites: [],
  });

  it("words a Heard_Line as a person near the Body speaking to it, in its sense's words, and never as overheard", () => {
    expect(heardSummary(heard)).toBe('A person near your Body spoke to you. As the speech service made it out, they said (it may be wrong): "Are you awake?"');
    expect(heardSummary(heard, { reachesAs: "Someone in the room talked to you.", aloud: true }))
      .toBe('Someone in the room talked to you. As the speech service made it out, they said (it may be wrong): "Are you awake?" You can answer aloud.');
    expect(heardSummary({ fact: { heard: true } })).toBe("A person near your Body spoke to you, but the speech service made out no words.");
    for (const text of [heardSummary(heard), heardSummary(heard, { aloud: true })]) expect(text).not.toMatch(/\b(heard|log|record|recording|overheard|board)\b/iu);
  });

  it("delivers a Heard_Line from a person near the Mate, with the answer-aloud reminder only while it can say aloud", async () => {
    for (const [quietNow, reminded] of [[false, true], [true, false]] as const) {
      const { run, queued } = harness({ crew: cast, observations: [heard], extra: {
        channel: { routing: async () => ({ providerAlias: "Moulder's chassis", mateId: "moulder", capabilities: quietMoulder.body.capabilities, triggerSettings: {} }) },
        voice: { mateSpeechState: async () => ({ present: true, speakEnabled: true, speakWorking: true, quietNow, listening: "button" }) },
      } });
      await run("observation", { observationId: "obs-heard" });
      const [perceive] = queued.filter((work) => work.kind === "perceive");
      expect(perceive!.payload).toMatchObject({ receiverMateIds: ["moulder"], perception: { kind: "told", from: "reading", source: "a person near you" } });
      const summary = (perceive!.payload as { perception: { summary: string } }).perception.summary;
      expect(summary.startsWith("Someone in the room talked to you. As the speech service made it out")).toBe(true);
      expect(summary.endsWith("You can answer aloud.")).toBe(reminded);
    }
  });

  it("does not scale a quiet Mate's Urge for a Heard_Line, keeps its words, and tells its turn who spoke only as a person near it", async () => {
    const { run, model, thoughts } = harness({ crew: cast, observations: [heard] });
    model.think.mockImplementation(think(0.7));
    model.speak.mockResolvedValueOnce({ say: null, sayAloud: "Yes, I am.", addressMateIds: [], showImage: false, picture: null, propose: null });
    const summary = heardSummary(heard, { reachesAs: EARS.reachesAs, aloud: true });
    await run("perceive", { perception: { id: "obs-heard", kind: "told", source: "a person near you", summary, at: heard.at, from: "reading" },
      receiverMateIds: ["moulder"], momentId: "moment-1", mateLines: 0 });
    expect(thoughts.find((thought) => thought.mateId === "moulder")).toMatchObject({ urge: 0.7, scaledUrge: 0.7 });
    expect(model.think.mock.calls[0]![0].perception).toMatchObject({ source: "a person near you", summary });
    expect(model.speak.mock.calls[0]![0].sensed).toMatchObject({ source: "a person near you", summary });
    expect(JSON.stringify(model.speak.mock.calls[0]![0].sensed)).not.toContain("Moulder's chassis");
  });

  it("scales a Mate's Urge by its Talkativeness when another Mate names it, and still tells it it was named", async () => {
    const said = { id: "msg-9", senderKind: "mate", senderLabel: "Scullery", body: "Moulder, was that you?", createdAt: "2026-11-07T01:02:00.000Z", addresseeMateIds: ["moulder"], mediaIds: [] };
    const { run, model, thoughts } = harness({ crew: cast, recent: [said] });
    model.think.mockImplementation(think(0.7));
    await run("perceive", { perception: { id: "msg-9", kind: "told", source: "Scullery", summary: said.body, at: said.createdAt, from: "mate" },
      receiverMateIds: ["moulder", "deep-focus"], momentId: "moment-1", mateLines: 1 });
    expect(thoughts.find((thought) => thought.mateId === "moulder")).toMatchObject({ urge: 0.7, scaledUrge: 0.35 });
    expect(model.think.mock.calls.find((call) => call[0].mate.name === "Moulder")![0]).toMatchObject({ spokenTo: true });
    // 0.35 is under the Speak_Threshold: named, and nothing new to add, it keeps quiet.
    expect(model.speak).not.toHaveBeenCalled();
  });

  it("still treats a member's message and the Director's request as addressed", async () => {
    for (const perception of [
      { id: "l2", kind: "told" as const, source: "Owner", summary: "Anyone awake?", at: "2026-11-07T01:01:00.000Z", from: "member" as const },
      { id: "d1", kind: "told" as const, source: "Director", summary: "Do your rounds.", at: "2026-11-07T01:01:00.000Z", from: "director" as const },
    ]) {
      const { run, model, thoughts } = harness({ crew: cast });
      model.think.mockImplementation(think(0.7));
      await run("perceive", { perception, receiverMateIds: ["moulder"], momentId: "moment-1", mateLines: 0 });
      expect(thoughts.find((thought) => thought.mateId === "moulder")).toMatchObject({ scaledUrge: 0.7 });
    }
  });

  it("ends an exchange of two Mates naming each other on its own, with no cap on lines (Requirement 6.3)", async () => {
    // Each names the other with the same small Urge; at a Talkativeness of 1 neither reaches the Speak_Threshold.
    const pair = [{ ...crew[0]!, body: null }, { ...crew[2]! }];
    const { run, model, posted } = harness({ crew: pair, recent: [
      { id: "msg-a", senderKind: "mate", senderLabel: "Scullery", senderMateId: "scullery", body: "Moulder, nothing new here.", createdAt: "2026-11-07T01:02:00.000Z", addresseeMateIds: ["moulder"], mediaIds: [] },
    ] });
    model.think.mockImplementation(async () => ({ urgeStep: "small", urge: 0.4, importance: 2, reason: "Only repeating.", text: "Same as before.", cites: [] }));
    await run("perceive", { perception: { id: "msg-a", kind: "told", source: "Scullery", summary: "Moulder, nothing new here.", at: "2026-11-07T01:02:00.000Z", from: "mate" },
      receiverMateIds: ["moulder"], momentId: "moment-1", mateLines: 1 });
    expect(model.speak).not.toHaveBeenCalled();
    expect(posted).toEqual([]);
  });
});

describe("a Mate knows its Body: a line said aloud as everyone sees it", () => {
  const message = (over: Record<string, unknown>) => ({
    id: "m1", sequence: 1, createdAt: "2026-11-07T01:00:00.000Z", senderKind: "mate", senderLabel: "Moulder", senderMateId: "moulder",
    addresseeMateIds: [], wakeReason: "member", body: "Hello, room.", observationIds: [], mediaIds: [], ...over,
  }) as never;

  it("marks only a Mate's own line said aloud, for the Channel and for the other Mates", async () => {
    expect(channelEntry(message({ request: { saidAloud: true } }), new Map(), (id) => id)).toMatchObject({ saidAloud: true, text: "Hello, room." });
    expect(channelEntry(message({}), new Map(), (id) => id)).not.toHaveProperty("saidAloud");
    expect(channelEntry(message({ senderKind: "member", request: { saidAloud: true } }), new Map(), (id) => id)).not.toHaveProperty("saidAloud");
    const { run, model } = harness({ recent: [{ id: "a1", senderKind: "mate", senderLabel: "Deep Focus", senderMateId: "deep-focus", body: "Hello, room.",
      createdAt: "2026-11-07T01:02:00.000Z", addresseeMateIds: [], mediaIds: [], request: { saidAloud: true } }] });
    await run("mate_turn", { mateId: "moulder", wake: "member", chain: 0 });
    expect(model.speak.mock.calls[0]![0].recent.find((line) => line.id === "a1")).toMatchObject({ saidAloud: true });
  });
});

describe("a Mate knows its Body: each sense's latest reading, and senses that are off (the owner's decisions)", () => {
  const NOW = Date.parse("2026-11-07T03:00:00.000Z");
  const at = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString();
  const reading = (type: string, fact: Record<string, unknown>, minutesAgo: number): ChannelObservation => ({
    id: `r-${type}`, providerId: "p-roomba", providerAlias: "Moulder's chassis", observationType: type, fact, at: at(minutesAgo), mediaIds: ["m1"],
  });
  const STATE = { name: "any.reading.battery", kind: "read", summary: "Battery.", status: "available" as const };
  const ROBOT = { name: "any.telemetry.state", kind: "read", summary: "State.", status: "available" as const, trigger: { kind: "event" }, reports: "state" as const };
  const KNOCK = { name: "any.event.knocked", kind: "read", summary: "A knock.", status: "available" as const, trigger: { kind: "event" } };
  const EARS = { name: "any.microphone.transcript", kind: "read", summary: "What a person said.", status: "available" as const, heard: true as const };
  const EYES = { name: "any.camera.frame-observation", kind: "read", summary: "A still.", status: "available" as const };
  const LOCKED = { name: "any.reading.lock", kind: "read", summary: "The lock.", status: "available" as const, ownerEnabled: false };

  it("words a state's latest value with its age, and an event, a picture or speech only by when it last happened", () => {
    expect(latestOf(STATE, reading(STATE.name, { summary: "Battery 80%." }, 12), NOW)).toBe("Latest: Battery 80% (12 minutes ago).");
    expect(latestOf(ROBOT, reading(ROBOT.name, { summary: "On the dock, battery 100%." }, 300), NOW)).toBe("Latest: On the dock, battery 100% (5 hours ago).");
    expect(latestOf(KNOCK, reading(KNOCK.name, { summary: "Knocked." }, 3), NOW)).toBe("Last happened 3 minutes ago.");
    expect(latestOf(KNOCK, reading(KNOCK.name, { summary: "Knocked." }, LATEST_EVENT_MINUTES + 1), NOW)).toBeNull();
    const heard = latestOf(EARS, reading(EARS.name, { heard: true, words: "The spare key is under the pot" }, 0), NOW);
    expect(heard).toBe("Someone last spoke to you just now.");
    expect(latestOf(EYES, reading(EYES.name, { summary: "A picture taken when asked." }, 61), NOW)).toBe("Last picture taken 1 hour ago.");
    expect(agoText(at(60 * 72), NOW)).toBe("3 days ago");
  });

  it("puts each sense's latest reading on its own brief, gives none for a sense that is off, and wakes no one", async () => {
    const body = { ...roomba, capabilities: [STATE, KNOCK, EARS, EYES, LOCKED], latest: [],
      senseReadings: [reading(STATE.name, { summary: "Battery 80%." }, 12), reading(KNOCK.name, { summary: "Knocked." }, 2),
        reading(EARS.name, { heard: true, words: "secret words" }, 1), reading(EYES.name, { summary: "A still." }, 5), reading(LOCKED.name, { summary: "Locked." }, 1)] };
    const mate = { ...crew[0]!, body };
    const { run, model, queued } = harness({ crew: [mate, crew[1]!, crew[2]!], now: () => NOW });
    await run("mate_turn", { mateId: "moulder", wake: "member", chain: 0 });
    const senses = new Map(model.speak.mock.calls[0]![0].mate.senses.map((sense) => [sense.what, sense]));
    expect(senses.get("Battery.")).toMatchObject({ latest: "Latest: Battery 80% (12 minutes ago)." });
    expect(senses.get("A knock.")).toMatchObject({ latest: "Last happened 2 minutes ago." });
    expect(senses.get("What a person said.")).toMatchObject({ latest: "Someone last spoke to you 1 minute ago." });
    expect(senses.get("A still.")).toMatchObject({ latest: "Last picture taken 5 minutes ago." });
    // Off: told it is off, in those words, and never its reading.
    expect(senses.get("The lock.")).toEqual({ what: "The lock.", working: true, id: LOCKED.name, use: "automatic", limits: ["It is off."] });
    expect(JSON.stringify(model.speak.mock.calls[0]![0].mate)).not.toContain("secret words");
    expect(JSON.stringify(model.speak.mock.calls[0]![0])).not.toContain("owner has turned");
    // The others are never given a sense of this Body that is off.
    const others = await (async () => {
      const other = harness({ crew: [mate, crew[1]!, crew[2]!], now: () => NOW });
      await other.run("mate_turn", { mateId: "deep-focus", wake: "member", chain: 0 });
      return other.model.speak.mock.calls[0]![0].crew.find((member) => member.id === "moulder")!.senses.map((sense) => sense.what);
    })();
    expect(others).not.toContain("The lock.");
    // Giving the readings wakes no one: nothing is queued for them.
    expect(queued.filter((work) => work.kind === "perceive")).toEqual([]);
  });
});

describe("a Mate learns its own Body: Body_Knowledge in a turn (group 2, Requirements 3.1-3.5)", () => {
  const LOOK = {
    name: "any.camera.take-picture", kind: "physical_action", summary: "Take a picture now.", status: "available" as const,
    action: { label: "taking a picture", does: "Takes one picture.", do: "take-picture", settings: {}, returns: "picture" as const, within: 30 },
  };
  const NOW = Date.parse("2026-11-07T03:00:00.000Z");
  const knowing: ChannelMate = {
    ...crew[0]!,
    body: { ...roomba, capabilities: [...roomba.capabilities, LOOK], knowledge: [
      { id: "fact-2", capability: LOOK.name, fact: "My pictures face the hall.", at: "2026-11-07T02:55:00.000Z" },
      { id: "fact-1", capability: LOOK.name, fact: "It is dark before six.", at: "2026-11-06T23:00:00.000Z" },
    ] },
  };
  const cast = [knowing, crew[1]!, crew[2]!];
  const turn = (over: Partial<MateTurn>): MateTurn => ({ say: null, addressMateIds: [], showImage: false, picture: null, propose: null, ...over });
  const owner = { id: "l2", kind: "told" as const, source: "Owner", summary: "Anyone awake?", at: "2026-11-07T01:01:00.000Z", from: "member" as const };
  const speaks = (name: string) => async (input: ThoughtInput): Promise<MateThought> => ({
    urgeStep: input.mate.name === name ? "new_and_matters_now" : "nothing", urge: input.mate.name === name ? 0.9 : 0, importance: 3, reason: "r", text: "t", cites: [],
  });
  const fact = (over: Record<string, unknown> = {}) => ({ capability: LOOK.name, fact: "The hall light is on at night.", cites: ["obs-9"], ...over });
  /** A harness whose database records what was learned, refusing any fact whose words are in `refuse`. */
  const world = (refuse: Readonly<Record<string, string>> = {}, order: string[] = []) => {
    const learned: unknown[][] = [];
    const built = harness({ crew: cast, now: () => NOW, extra: { deviceActions: {
      learnBodyFact: async (...args: unknown[]) => {
        const given = args[1] as { fact: string };
        order.push(`learn:${given.fact}`);
        if (refuse[given.fact] !== undefined) throw new DeviceActionError("invalid_input", refuse[given.fact]!);
        learned.push(args);
        return `learned-${learned.length}`;
      },
    } } });
    return { ...built, learned };
  };

  it("gives a Mate what it learned about its Body, newest first, with how long ago, in its turn and its Thought (3.4)", async () => {
    const { run, model } = world();
    await run("mate_turn", { mateId: "moulder", wake: "member", chain: 0 });
    const given = model.speak.mock.calls[0]![0].mate.bodyKnowledge;
    expect(given).toEqual([
      { id: "fact-2", capability: LOOK.name, fact: "My pictures face the hall.", ago: "5 minutes ago" },
      { id: "fact-1", capability: LOOK.name, fact: "It is dark before six.", ago: "4 hours ago" },
    ]);
    // Beside the briefs, never inside them (Requirement 7.3).
    expect(JSON.stringify(model.speak.mock.calls[0]![0].mate.actions)).not.toContain("My pictures face the hall.");
    const thinking = world();
    thinking.model.think.mockImplementation(speaks("Nobody"));
    await thinking.run("perceive", { perception: owner, receiverMateIds: ["moulder"], momentId: "moment-1", mateLines: 0 });
    expect(thinking.model.think.mock.calls[0]![0].mate.bodyKnowledge).toEqual(given);
    // A Mate that has learned nothing is given none.
    const plain = harness({ crew });
    await plain.run("mate_turn", { mateId: "moulder", wake: "member", chain: 0 });
    expect(plain.model.speak.mock.calls[0]![0].mate).not.toHaveProperty("bodyKnowledge");
  });

  it("lets a Mate cite the picture its own use for itself gave back", async () => {
    // The picture a look for itself returned reaches its Mate as something its Body sensed.
    const picture = { id: "obs-look", providerId: "p-roomba", providerAlias: "Moulder's chassis", observationType: "pi.camera.frame-observation",
      fact: { summary: "A picture taken when asked.", answersAction: "a1" }, at: "2026-11-07T02:59:00.000Z", mediaIds: ["media-9"] };
    const seen = harness({ crew: cast, now: () => NOW, observations: [picture as ChannelObservation], extra: { deviceActions: { recordActionResult: async () => undefined } } });
    await seen.run("observation", { observationId: "obs-look" });
    const delivered = seen.queued.find((work) => work.kind === "perceive")!.payload;
    const { run, model } = harness({ crew: cast, now: () => NOW, observations: [picture as ChannelObservation] });
    model.think.mockImplementation(speaks("Moulder"));
    await run("perceive", delivered);
    const input = model.speak.mock.calls[0]![0];
    expect(input.sensed?.id).toBe("obs-look");
    const offered = mateTurnSchema(input) as { properties: { learned?: { items: { properties: { cites: { items: { enum: string[] } } } } } } };
    expect(offered.properties.learned?.items.properties.cites.items.enum).toContain("obs-look");
  });

  it("records each thing learned after the Mate's line, as its own, with what it cites and replaces (3.1, 3.3)", async () => {
    const order: string[] = [];
    const { run, model, learned, posted } = world({}, order);
    model.speak.mockResolvedValueOnce(turn({ say: "The hall light stays on.", learned: [fact({ replaces: "fact-1" }), fact({ fact: "Second thing." })] }));
    await run("mate_turn", { mateId: "moulder", wake: "member", chain: 0 });
    expect(posted).toEqual([expect.objectContaining({ body: "The hall light stays on." })]);
    expect(order).toEqual(["learn:The hall light is on at night.", "learn:Second thing."]);
    expect(learned).toEqual([
      [ENV, { mateId: "moulder", capability: LOOK.name, fact: "The hall light is on at night.", observationIds: ["obs-9"], replaces: "fact-1" }],
      [ENV, { mateId: "moulder", capability: LOOK.name, fact: "Second thing.", observationIds: ["obs-9"], replaces: null }],
    ]);
  });

  it("keeps what a Mate learned in a turn that says nothing, whether it was asked or perceived something", async () => {
    const asked = world();
    asked.model.speak.mockResolvedValueOnce(turn({ learned: [fact()] }));
    await asked.run("mate_turn", { mateId: "moulder", wake: "member", chain: 0 });
    expect(asked.learned).toHaveLength(1);
    expect(asked.posted).toEqual([]);
    expect(asked.queued).toEqual([expect.objectContaining({ kind: "wrap_up" })]);
    const perceived = world();
    perceived.model.think.mockImplementation(speaks("Moulder"));
    perceived.model.speak.mockResolvedValueOnce(turn({ learned: [fact()] }));
    await perceived.run("perceive", { perception: owner, receiverMateIds: ["moulder"], momentId: "moment-1", mateLines: 0 });
    expect(perceived.learned).toHaveLength(1);
    expect(perceived.posted).toEqual([]);
  });

  it("tells a refused fact to the Mate alone, with the reason, never in the Channel, and keeps its other fact (3.2)", async () => {
    const reason = "7d800000-0000-4000-8000-000000000009 is more than 24 hours old; cite what you sensed since.";
    const { run, model, learned, posted, queued } = world({ "Old news.": reason });
    model.speak.mockResolvedValueOnce(turn({ say: "Huh.", learned: [fact({ fact: "Old news." }), fact()] }));
    await run("mate_turn", { mateId: "moulder", wake: "member", chain: 0 });
    expect(learned).toHaveLength(1);
    expect(posted).toEqual([expect.objectContaining({ body: "Huh." })]);
    expect(queued.filter((work) => work.kind === "perceive")).toEqual([expect.objectContaining({ payload: expect.objectContaining({
      receiverMateIds: ["moulder"],
      perception: expect.objectContaining({ kind: "result", from: "card", source: "Moulder's chassis",
        summary: `What you learned about taking a picture wasn't kept. ${reason}` }),
    }) })]);
  });

  it("counts a turn that only learned toward the Moment's cap, so a refusal cannot loop", async () => {
    const order: string[] = [];
    const full = world({ "Old news.": "Too old." }, order);
    full.model.think.mockImplementation(speaks("Moulder"));
    full.model.speak.mockResolvedValueOnce(turn({ learned: [fact({ fact: "Old news." })] }));
    await full.run("perceive", { perception: owner, receiverMateIds: ["moulder"], momentId: "moment-1", mateLines: MOMENT_CAP - 1 });
    expect(order).toEqual(["learn:Old news."]);
    expect(full.queued.filter((work) => work.kind === "perceive")).toEqual([]);
    const room = world({ "Old news.": "Too old." });
    room.model.think.mockImplementation(speaks("Moulder"));
    room.model.speak.mockResolvedValueOnce(turn({ learned: [fact({ fact: "Old news." })] }));
    await room.run("perceive", { perception: owner, receiverMateIds: ["moulder"], momentId: "moment-1", mateLines: 1 });
    expect(room.queued.filter((work) => work.kind === "perceive")).toEqual([expect.objectContaining({ payload: expect.objectContaining({
      receiverMateIds: ["moulder"], momentId: "moment-1", mateLines: 2,
    }) })]);
  });
});

describe("a Mate learns its own Body: Explore (group 3, Requirement 4)", () => {
  const LOOK = {
    name: "any.camera.look", kind: "physical_action", summary: "Turn to look at a view.", status: "unverified" as const, risk: "low" as const,
    action: { label: "looking at a view", does: "Turns to look, then turns back.", do: "camera-look", settings: {}, returns: "picture" as const, within: 30 },
  };
  const PICTURE = {
    name: "any.camera.take-picture", kind: "physical_action", summary: "Take a picture now.", status: "available" as const, risk: "none" as const,
    action: { label: "taking a picture", does: "Takes one picture.", do: "take-picture", settings: {}, returns: "picture" as const, within: 30 },
  };
  const explorer = (...capabilities: Record<string, unknown>[]): ChannelMate =>
    ({ ...crew[0]!, body: { ...roomba, capabilities: [...roomba.capabilities, ...capabilities] } as ChannelMate["body"] });
  const live = (mates: ChannelMate[], more: Parameters<typeof harness>[0] = {}, acts = true) => harness({ ...more, crew: mates, extra: { ...more.extra, channel: {
    direction: async () => ({ name: "Cottage", description: "A cottage.", scenario: "", heartbeatMinutes: 30, timeZone: "Asia/Tokyo", actsOnItsOwn: acts }),
  } } });
  const invitations = (queued: Record<string, unknown>[]) => queued.filter((work) => work.kind === "perceive").map((work) => work.payload as Record<string, unknown>);

  it("invites each Mate with an Unexplored action privately, once, naming one action, and posts nothing (4.3)", async () => {
    const { run, queued, posted, model } = live([explorer(PICTURE, LOOK), crew[1]!, crew[2]!]);
    await run("heartbeat", {});
    const sent = invitations(queued);
    expect(sent).toEqual([{
      perception: {
        id: platformPerceptionId("explore", "job", "moulder"), kind: "told", source: "Moulder's chassis", from: "director", at: expect.any(String),
        summary: exploreInvitation("looking at a view"),
      },
      receiverMateIds: ["moulder"], momentId: expect.any(String), mateLines: 0, heartbeat: true,
    }]);
    // The first Unexplored by id, not all of them: "any.camera.look" comes before "any.camera.take-picture".
    expect(exploreInvitation("looking at a view")).toBe("Your Body has something you have not explored yet: looking at a view. Explore it for yourself when nothing more pressing is going on.");
    expect(posted).toEqual([]);
    // It ran though the Director's own heartbeat did not: this World has no Scenario.
    expect(model.heartbeat).not.toHaveBeenCalled();
    expect(queued.filter((work) => work.kind === "perceive").map((work) => work.dedupeKey)).toEqual([`perceive:${platformPerceptionId("explore", "job", "moulder")}`]);
  });

  it("gives a retried heartbeat the same Perception, so a Mate is invited once", () => {
    expect(platformPerceptionId("explore", "job", "moulder")).toBe(platformPerceptionId("explore", "job", "moulder"));
    expect(platformPerceptionId("explore", "job", "moulder")).not.toBe(platformPerceptionId("explore", "job-2", "moulder"));
    expect(platformPerceptionId("explore", "job", "moulder")).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
  });

  it("invites nobody in a World that does not act on its own, and no Mate whose action is waiting or running (4.3)", async () => {
    const quiet = live([explorer(LOOK), crew[1]!, crew[2]!], {}, false);
    await quiet.run("heartbeat", {});
    expect(invitations(quiet.queued)).toEqual([]);
    const busy = live([explorer(LOOK), crew[1]!, crew[2]!], { actions: [{
      id: "a1", providerId: "p-roomba", label: "looking at a view", approvalStatus: "approved", commandStatus: "claimed", finishedAt: null,
    }] });
    await busy.run("heartbeat", {});
    expect(invitations(busy.queued)).toEqual([]);
  });

  it("invites no Mate whose actions are learned, high Risk, Off, give nothing back, or only the owner's (4.1)", async () => {
    for (const capability of [
      { ...LOOK, bodyFacts: 1 },
      { ...LOOK, risk: "high" as const },
      { ...LOOK, risk: undefined },
      { ...LOOK, ownerEnabled: false },
      { ...LOOK, action: { ...LOOK.action, returns: "nothing" as const } },
      { ...LOOK, action: { ...LOOK.action, mate: false } },
    ]) {
      const { run, queued } = live([explorer(capability), crew[1]!, crew[2]!]);
      await run("heartbeat", {});
      expect(invitations(queued), JSON.stringify(capability)).toEqual([]);
    }
  });

  it("skips an action whose last run failed, or that it has explored 10 times this hour, and invites to the next (review fix)", async () => {
    const SIDE = { ...LOOK, name: "any.camera.side-look", action: { ...LOOK.action, label: "looking to the side" } };
    const failed = live([explorer({ ...LOOK, status: "unavailable" }, SIDE), crew[1]!, crew[2]!]);
    await failed.run("heartbeat", {});
    expect(invitations(failed.queued).map((sent) => (sent.perception as { summary: string }).summary)).toEqual([exploreInvitation("looking to the side")]);
    const NOW = Date.now();
    const uses = (capability: string, count: number, minutesAgo = 5) => Array.from({ length: count }, () =>
      ({ providerId: "p-roomba", mateId: "moulder", capability, createdAt: new Date(NOW - minutesAgo * 60_000).toISOString() }));
    const spent = live([explorer(LOOK, SIDE), crew[1]!, crew[2]!], { extra: { deviceActions: { forItselfUses: async () => uses(LOOK.name, 10) } } });
    await spent.run("heartbeat", {});
    expect(invitations(spent.queued).map((sent) => (sent.perception as { summary: string }).summary)).toEqual([exploreInvitation("looking to the side")]);
    // Nine this hour, or ten more than an hour ago, are not spent.
    for (const earlier of [uses(LOOK.name, 9), uses(LOOK.name, 10, 61)]) {
      const fresh = live([explorer(LOOK, SIDE), crew[1]!, crew[2]!], { extra: { deviceActions: { forItselfUses: async () => earlier } } });
      await fresh.run("heartbeat", {});
      expect(invitations(fresh.queued).map((sent) => (sent.perception as { summary: string }).summary)).toEqual([exploreInvitation("looking at a view")]);
    }
    // With every action spent or failed, nobody is invited.
    const none = live([explorer({ ...LOOK, status: "unavailable" }, SIDE), crew[1]!, crew[2]!], { extra: { deviceActions: { forItselfUses: async () => uses(SIDE.name, 10) } } });
    await none.run("heartbeat", {});
    expect(invitations(none.queued)).toEqual([]);
  });

  it("never invites a Mate in the middle of an outing: its Body's movement loop is open", async () => {
    const claimed: string[] = [];
    const moving = live([explorer(LOOK), crew[1]!, crew[2]!], { extra: { deviceActions: {
      openLoop: async () => ({ id: "loop-1", used: 3, budget: 20, sequences: [] }),
      claimExploreInvitation: async (_env: string, mateId: string) => { claimed.push(mateId); return true; },
    } } });
    await moving.run("heartbeat", {});
    expect(claimed).toEqual([]);
    expect(invitations(moving.queued)).toEqual([]);
  });

  it("invites a Mate at most once in 6 hours: only when the database grants the claim, in the same transaction (review fix)", async () => {
    const claimed: string[] = [];
    const refused = live([explorer(LOOK), crew[1]!, crew[2]!], { extra: { deviceActions: {
      claimExploreInvitation: async (_env: string, mateId: string) => { claimed.push(mateId); return false; },
    } } });
    await refused.run("heartbeat", {});
    expect(claimed).toEqual(["moulder"]);
    expect(invitations(refused.queued)).toEqual([]);
    // Nobody to invite: nothing is claimed.
    const quiet = live([explorer({ ...LOOK, bodyFacts: 1 }), crew[1]!, crew[2]!], { extra: { deviceActions: {
      claimExploreInvitation: async (_env: string, mateId: string) => { claimed.push(`again:${mateId}`); return true; },
    } } });
    await quiet.run("heartbeat", {});
    expect(claimed).toEqual(["moulder"]);
  });

  it("marks the Unexplored action in the Mate's turn, and gives it the Explore instructions (4.1, 4.2)", async () => {
    const { run, model } = live([explorer(LOOK, { ...PICTURE, bodyFacts: 2 }), crew[1]!, crew[2]!]);
    await run("mate_turn", { mateId: "moulder", wake: "member", chain: 0 });
    const actions = model.speak.mock.calls[0]![0].mate.actions;
    expect(actions.find((action) => action.id === LOOK.name)).toMatchObject({ unexplored: true, forItself: true });
    expect(actions.find((action) => action.id === PICTURE.name)).not.toHaveProperty("unexplored");
    expect(mateSystem(model.speak.mock.calls[0]![0].mate)).toContain("An action marked unexplored is one you have not learned yet: when nothing more pressing is going on, use it for yourself several times with different settings");
  });

  describe("learning from a Thought (task 3.6)", () => {
    const owner = { id: "l2", kind: "told" as const, source: "Owner", summary: "Anyone awake?", at: "2026-11-07T01:01:00.000Z", from: "member" as const };
    const fact = (over: Record<string, unknown> = {}) => ({ capability: LOOK.name, fact: "Left is negative pan.", cites: ["obs-9"], ...over });
    const thought = (urge: number, learned?: unknown[]): MateThought => ({
      urgeStep: urge >= 0.9 ? "new_and_matters_now" : "nothing", urge, importance: 3, reason: "r", text: "t", cites: [], ...(learned === undefined ? {} : { learned }),
    } as MateThought);
    const world = (refuse: Readonly<Record<string, string>> = {}) => {
      const learned: unknown[][] = [];
      const built = harness({ crew: [explorer(LOOK), crew[1]!, crew[2]!], extra: { deviceActions: {
        learnBodyFact: async (...args: unknown[]) => {
          const given = args[1] as { fact: string };
          if (refuse[given.fact] !== undefined) throw new DeviceActionError("invalid_input", refuse[given.fact]!);
          learned.push(args);
          return `learned-${learned.length}`;
        },
      } } });
      return { ...built, learned };
    };

    it("keeps what a Mate learned in its Thought though it does not speak, and posts nothing", async () => {
      const { run, model, learned, posted } = world();
      model.think.mockImplementation(async (input: ThoughtInput) => thought(0.1, input.mate.id === "moulder" ? [fact()] : undefined));
      await run("perceive", { perception: owner, receiverMateIds: ["moulder", "deep-focus"], momentId: "moment-1", mateLines: 0 });
      expect(model.speak).not.toHaveBeenCalled();
      expect(learned).toEqual([[ENV, { mateId: "moulder", capability: LOOK.name, fact: "Left is negative pan.", observationIds: ["obs-9"], replaces: null }]]);
      expect(posted).toEqual([]);
    });

    it("leaves out the line's learned when its Thought already learned, so one fact is not kept twice", async () => {
      const { run, model, learned } = world();
      model.think.mockImplementation(async (input: ThoughtInput) => thought(input.mate.id === "moulder" ? 0.9 : 0, input.mate.id === "moulder" ? [fact()] : undefined));
      model.speak.mockResolvedValueOnce({ say: "Left is negative.", addressMateIds: [], showImage: false, picture: null, propose: null,
        learned: [fact({ fact: "Negative pan turns me left." })] });
      await run("perceive", { perception: owner, receiverMateIds: ["moulder"], momentId: "moment-1", mateLines: 0 });
      expect(learned.map((args) => (args[1] as { fact: string }).fact)).toEqual(["Left is negative pan."]);
      // A Thought that learned nothing leaves the line's own.
      const plain = world();
      plain.model.think.mockImplementation(async (input: ThoughtInput) => thought(input.mate.id === "moulder" ? 0.9 : 0));
      plain.model.speak.mockResolvedValueOnce({ say: "Left is negative.", addressMateIds: [], showImage: false, picture: null, propose: null, learned: [fact()] });
      await plain.run("perceive", { perception: owner, receiverMateIds: ["moulder"], momentId: "moment-1", mateLines: 0 });
      expect(plain.learned).toHaveLength(1);
    });

    it("tells a Thought's refused fact to that Mate alone, inside the Moment", async () => {
      const { run, model, learned, posted, queued } = world({ "Left is negative pan.": "Too old." });
      model.think.mockImplementation(async (input: ThoughtInput) => thought(0.1, input.mate.id === "moulder" ? [fact()] : undefined));
      await run("perceive", { perception: owner, receiverMateIds: ["moulder"], momentId: "moment-1", mateLines: 1 });
      expect(learned).toEqual([]);
      expect(posted).toEqual([]);
      expect(invitations(queued)).toEqual([expect.objectContaining({
        receiverMateIds: ["moulder"], momentId: "moment-1", mateLines: 2,
        perception: expect.objectContaining({ kind: "result", from: "card", summary: "What you learned about looking at a view wasn't kept. Too old." }),
      })]);
    });
  });
});

describe("a Mate learns its own Body: a Mate names its own views (group 4, Requirement 5)", () => {
  const LOOK = {
    name: "any.camera.look", kind: "physical_action", summary: "Turn to look at a view.", status: "available" as const, risk: "low" as const,
    action: { label: "looking at a view", does: "Turns to look, then turns back.", do: "camera-look",
      settings: { view: { type: "view" as const, label: "View", choices: ["The gate"] } }, returns: "picture" as const, within: 30 },
  };
  const NOW = Date.parse("2026-11-07T03:00:00.000Z");
  const camera: ChannelMate = { ...crew[0]!, body: { ...roomba, capabilities: [...roomba.capabilities, LOOK] } as ChannelMate["body"] };
  const cast = [camera, crew[1]!, crew[2]!];
  const turn = (over: Partial<MateTurn>): MateTurn => ({ say: null, addressMateIds: [], showImage: false, picture: null, propose: null, ...over });
  const owner = { id: "l2", kind: "told" as const, source: "Owner", summary: "Anyone awake?", at: "2026-11-07T01:01:00.000Z", from: "member" as const };
  const thought = (urge: number, saveView?: MateThought["saveView"]): MateThought => ({
    urgeStep: urge >= 0.9 ? "new_and_matters_now" : "nothing", urge, importance: 3, reason: "r", text: "t", cites: [], ...(saveView === undefined ? {} : { saveView }),
  });
  const hill = { name: "The hill", picture: "obs-9" };
  /** A harness whose database saves the views a Mate names, refusing any name in `refuse`, and records the order of each step. */
  const world = (refuse: Readonly<Record<string, string>> = {}, more: Parameters<typeof harness>[0] = {}) => {
    const named: unknown[][] = [];
    const order: string[] = [];
    const built = harness({ ...more, crew: cast, now: () => NOW, extra: { deviceActions: {
      learnBodyFact: async (_env: string, fact: { fact: string }) => { order.push(`learn:${fact.fact}`); return "fact-1"; },
      mateSaveView: async (...args: unknown[]) => {
        const given = args[1] as { name: string };
        order.push(`view:${given.name}`);
        if (refuse[given.name] !== undefined) throw new DeviceActionError("invalid_input", refuse[given.name]!);
        named.push(args);
        return `view-${named.length}`;
      },
      propose: async (...args: unknown[]) => { order.push(`propose:${String(args[2])}`); return "action-1"; },
    } } });
    return { ...built, named, order };
  };

  it("offers saveView for the picture its own Body sensed that says where it pointed", async () => {
    const picture = { id: "obs-look", providerId: "p-roomba", providerAlias: "Moulder's chassis", observationType: "pi.camera.frame-observation",
      fact: { summary: "A picture taken when asked.", answersAction: "a1", position: { pan: -0.4, tilt: 0.2 } }, at: "2026-11-07T02:59:00.000Z", mediaIds: ["media-9"] };
    const seen = harness({ crew: cast, now: () => NOW, observations: [picture as ChannelObservation], extra: { deviceActions: { recordActionResult: async () => undefined } } });
    await seen.run("observation", { observationId: "obs-look" });
    const delivered = seen.queued.find((work) => work.kind === "perceive")!.payload;
    const { run, model } = harness({ crew: cast, now: () => NOW, observations: [picture as ChannelObservation] });
    model.think.mockImplementation(async (input: ThoughtInput) => thought(input.mate.id === "moulder" ? 0.9 : 0));
    await run("perceive", delivered);
    const offered = (schema: object) => (schema as { properties: { saveView?: { properties: { picture: { enum: string[] } } } } }).properties.saveView;
    expect(offered(mateTurnSchema(model.speak.mock.calls[0]![0]))?.properties.picture.enum).toEqual(["", "obs-look"]);
    // Its Thought about the picture is offered it too, so a quiet look can name what it found.
    const thinking = model.think.mock.calls.map((call) => call[0]).find((input) => input.mate.id === "moulder")!;
    expect(thinking.perception).toMatchObject({ id: "obs-look", kind: "sensed" });
    expect(offered(thinkSchema(thinking))?.properties.picture.enum).toEqual(["", "obs-look"]);
  });

  it("saves the view after the line and what it learned, before its proposal, so a look may ask for it at once (5.1, 5.5)", async () => {
    const { run, model, named, order, posted } = world();
    model.speak.mockResolvedValueOnce(turn({
      say: "That's the hill.", saveView: hill, learned: [{ capability: LOOK.name, fact: "Left is negative pan.", cites: ["obs-9"] }],
      propose: { action: LOOK.name, settings: { view: "The hill" } },
    }));
    await run("mate_turn", { mateId: "moulder", wake: "member", chain: 0 });
    expect(posted).toEqual([expect.objectContaining({ body: "That's the hill." })]);
    expect(named).toEqual([[ENV, { mateId: "moulder", name: "The hill", observationId: "obs-9" }]]);
    expect(order).toEqual(["learn:Left is negative pan.", "view:The hill", `propose:${LOOK.name}`]);
  });

  it("keeps a view named in a turn that says nothing, whether it was asked or perceived something", async () => {
    const asked = world();
    asked.model.speak.mockResolvedValueOnce(turn({ saveView: hill }));
    await asked.run("mate_turn", { mateId: "moulder", wake: "member", chain: 0 });
    expect(asked.named).toHaveLength(1);
    expect(asked.posted).toEqual([]);
    const perceived = world();
    perceived.model.think.mockImplementation(async (input: ThoughtInput) => thought(input.mate.id === "moulder" ? 0.9 : 0));
    perceived.model.speak.mockResolvedValueOnce(turn({ saveView: hill }));
    await perceived.run("perceive", { perception: owner, receiverMateIds: ["moulder"], momentId: "moment-1", mateLines: 0 });
    expect(perceived.named).toHaveLength(1);
    expect(perceived.posted).toEqual([]);
  });

  it("tells a refused view to the Mate alone, with the reason, never in the Channel, and keeps its line (5.3)", async () => {
    const reason = "This device already has a view called The hill.";
    const { run, model, named, posted, queued } = world({ "The hill": reason });
    model.speak.mockResolvedValueOnce(turn({ say: "The hill again.", saveView: hill }));
    await run("mate_turn", { mateId: "moulder", wake: "member", chain: 0 });
    expect(named).toEqual([]);
    expect(posted).toEqual([expect.objectContaining({ body: "The hill again." })]);
    expect(queued.filter((work) => work.kind === "perceive")).toEqual([expect.objectContaining({ payload: expect.objectContaining({
      receiverMateIds: ["moulder"],
      perception: expect.objectContaining({ kind: "result", from: "card", source: "Moulder's chassis", summary: `The view you named "The hill" wasn't saved. ${reason}` }),
    }) })]);
  });

  it("tells every refusal of one step in one private Perception: what it learned and the view it named (review fix)", async () => {
    const built = harness({ crew: cast, now: () => NOW, extra: { deviceActions: {
      learnBodyFact: async (_env: string, fact: { fact: string }) => {
        throw new DeviceActionError("invalid_input", fact.fact.length > 300 ? "What you learned is 400 characters; say it in at most 300." : "Too old.");
      },
      mateSaveView: async () => { throw new DeviceActionError("invalid_input", "That picture is outside where the owner allows it to look."); },
    } } });
    built.model.speak.mockResolvedValueOnce(turn({ say: "Huh.", saveView: hill, learned: [
      { capability: LOOK.name, fact: "w".repeat(400), cites: ["obs-9"] }, { capability: LOOK.name, fact: "Left is negative pan.", cites: ["obs-9"] },
    ] }));
    await built.run("mate_turn", { mateId: "moulder", wake: "member", chain: 0 });
    const told = built.queued.filter((work) => work.kind === "perceive");
    expect(told).toHaveLength(1);
    expect(told[0]!.payload).toMatchObject({ receiverMateIds: ["moulder"], perception: { kind: "result", from: "card", summary: [
      "What you learned about looking at a view wasn't kept. What you learned is 400 characters; say it in at most 300.",
      "What you learned about looking at a view wasn't kept. Too old.",
      "The view you named \"The hill\" wasn't saved. That picture is outside where the owner allows it to look.",
    ].join(" ") } });
    expect(built.posted).toEqual([expect.objectContaining({ body: "Huh." })]);
  });

  it("keeps a view named in a Thought though the Mate does not speak, and refuses it privately inside the Moment", async () => {
    const quiet = world();
    quiet.model.think.mockImplementation(async (input: ThoughtInput) => thought(0.1, input.mate.id === "moulder" ? hill : undefined));
    await quiet.run("perceive", { perception: owner, receiverMateIds: ["moulder", "deep-focus"], momentId: "moment-1", mateLines: 0 });
    expect(quiet.model.speak).not.toHaveBeenCalled();
    expect(quiet.named).toEqual([[ENV, { mateId: "moulder", name: "The hill", observationId: "obs-9" }]]);
    expect(quiet.posted).toEqual([]);
    const refused = world({ "The hill": "A device has at most 20 views; the owner removes one first." });
    refused.model.think.mockImplementation(async (input: ThoughtInput) => thought(0.1, input.mate.id === "moulder" ? hill : undefined));
    await refused.run("perceive", { perception: owner, receiverMateIds: ["moulder"], momentId: "moment-1", mateLines: 1 });
    expect(refused.queued.filter((work) => work.kind === "perceive").map((work) => work.payload)).toEqual([expect.objectContaining({
      receiverMateIds: ["moulder"], momentId: "moment-1", mateLines: 2,
      perception: expect.objectContaining({ kind: "result", summary: "The view you named \"The hill\" wasn't saved. A device has at most 20 views; the owner removes one first." }),
    })]);
  });

  it("leaves out the line's view when its Thought already named one, so one step names one view", async () => {
    const { run, model, named } = world();
    model.think.mockImplementation(async (input: ThoughtInput) => thought(input.mate.id === "moulder" ? 0.9 : 0, input.mate.id === "moulder" ? hill : undefined));
    model.speak.mockResolvedValueOnce(turn({ say: "The hill.", saveView: { name: "Hill", picture: "obs-9" } }));
    await run("perceive", { perception: owner, receiverMateIds: ["moulder"], momentId: "moment-1", mateLines: 0 });
    expect(named.map((args) => (args[1] as { name: string }).name)).toEqual(["The hill"]);
  });
});

describe("a Mate learns its own Body: Body changes reach the Mate (group 5, Requirement 6)", () => {
  const changed = (more: Parameters<typeof harness>[0] = {}) => {
    const asked: unknown[][] = [];
    const built = harness({ ...more, extra: { ...more.extra, channel: {
      capabilityDefinitions: async (...args: unknown[]) => {
        asked.push(args);
        return [{ name: "gone.thing", summary: "A gone thing." }];
      },
    } } });
    return { ...built, asked };
  };
  const perceptions = (queued: Record<string, unknown>[]) => queued.filter((work) => work.kind === "perceive");

  it("tells the Mate of that Body privately, in plain words naming each capability as its brief does, and posts nothing (6.1, 6.2)", async () => {
    const { run, queued, posted, model, asked } = changed();
    await run("body_change", { providerId: "p-roomba", changes: [
      { capability: "local.action.bounded-start-stop", change: "stopped", reason: "The board did not answer." },
      { capability: "local.telemetry.robot-state", change: "off" },
      { capability: "gone.thing", change: "removed" },
    ] });
    const sent = perceptions(queued);
    expect(sent).toEqual([{
      environmentId: ENV, kind: "perceive", dedupeKey: `perceive:${platformPerceptionId("body-change", "job", "moulder")}`,
      payload: {
        perception: {
          id: platformPerceptionId("body-change", "job", "moulder"), kind: "told", source: "Moulder's chassis", from: "director", at: expect.any(String),
          summary: "Your Body changed. A 45-second run, then back to the dock stopped working: The board did not answer. Battery and mission state is off now. A gone thing is gone: your Body no longer has it.",
        },
        receiverMateIds: ["moulder"], momentId: expect.any(String), mateLines: 0,
      },
    }]);
    // A removed capability is not in the Body any more: the registry names it. The others come from the Body as given.
    expect(asked).toEqual([[ENV, "p-roomba", ["gone.thing"]]]);
    expect(posted).toEqual([]);
    expect(model.think).not.toHaveBeenCalled();
    expect(model.speak).not.toHaveBeenCalled();
  });

  it("is thought about like any other Perception, by that Mate alone, which may say nothing (6.2)", async () => {
    const { run, queued, posted, model } = changed();
    await run("body_change", { providerId: "p-roomba", changes: [{ capability: "local.action.bounded-start-stop", change: "works" }] });
    const delivered = perceptions(queued)[0]!.payload as Record<string, unknown>;
    expect(delivered).not.toHaveProperty("heartbeat");
    await run("perceive", delivered);
    expect(model.think).toHaveBeenCalledTimes(1);
    expect(model.think.mock.calls[0]![0].mate.name).toBe("Moulder");
    expect(posted).toEqual([]);
  });

  it("tells a retried job's change once, keeps only the last change of each part, and tells no one about a device with no Mate", async () => {
    const { run, queued, asked } = changed();
    const payload = { providerId: "p-roomba", changes: [
      { capability: "local.telemetry.robot-state", change: "off" },
      { capability: "local.telemetry.robot-state", change: "on" },
    ] };
    await run("body_change", payload);
    await run("body_change", payload, 2);
    const keys = perceptions(queued).map((work) => work.dedupeKey);
    expect(new Set(keys).size).toBe(1);
    expect((perceptions(queued)[0]!.payload as { perception: { summary: string } }).perception.summary).toBe("Your Body changed. Battery and mission state is on now.");
    expect(asked).toEqual([]);
    const none = changed();
    await none.run("body_change", { providerId: "p-humidity", changes: [{ capability: "tuya.reading.humidity", change: "works" }] });
    await none.run("body_change", { changes: [] });
    expect(perceptions(none.queued)).toEqual([]);
    expect(none.asked).toEqual([]);
  });
});

describe("a Mate searches with its Body", () => {
  const LOOK_CAP = {
    name: "onvif.ptz-control", kind: "physical_action", summary: "Look somewhere.", status: "available" as const,
    forItself: true as const,
    action: { label: "looking for {seconds} seconds, then back", do: "camera-look", within: 40,
      settings: { pan: { type: "number" as const, min: -1, max: 1, default: 0, label: "Pan" },
        tilt: { type: "number" as const, min: -1, max: 1, default: 0, label: "Tilt" },
        seconds: { type: "number" as const, min: 5, max: 600, default: 30, label: "Seconds" } },
      returns: "picture" as const },
  };
  const lookMate: ChannelMate = {
    id: "look-mate", name: "Watcher",
    profile: { identitySummary: "Observant." }, continuity: {}, version: 1,
    body: { providerId: "p-cam", alias: "Watcher's cam", capabilities: [LOOK_CAP], latest: [] as ChannelObservation[] },
  };
  const lookCrew = [lookMate];

  const makeSearch = (over: Record<string, unknown> = {}) => ({
    id: "search-1", mateId: "look-mate", providerId: "p-cam", capabilityName: "onvif.ptz-control",
    goal: "the red mug", uses: 3, steps: [], ...over,
  });
  const makeRunning = (over: Record<string, unknown> = {}) => ({
    id: "search-1", mateId: "look-mate", goal: "the red mug", uses: 3,
    startedAt: "2026-11-07T02:00:00.000Z", currentStep: null, ...over,
  });

  const obs1: ChannelObservation = {
    id: "obs-s1", providerId: "p-cam", providerAlias: "Watcher's cam", observationType: "onvif.ptz-control",
    fact: { summary: "Looking north." }, at: "2026-11-07T02:01:00.000Z", mediaIds: [],
  };

  const perceptions = (queued: Record<string, unknown>[]) => queued.filter((work) => work.kind === "perceive");

  it("delivers one private told Perception from director when found, posts nothing to the Channel", async () => {
    const ended: unknown[][] = [];
    const h = harness({ crew: lookCrew, observations: [obs1], extra: { deviceActions: {
      bodySearch: async () => makeSearch(),
      endBodySearch: async (...args: unknown[]) => { ended.push(args); },
      recordSearchStep: async () => {},
    } } });
    h.model.searchStep.mockResolvedValueOnce({ outcome: "found", observationId: "obs-s1", note: "Red mug on the left shelf." });
    await h.run("search_step", { searchId: "search-1", mateId: "look-mate", results: [{ observationId: "obs-s1", saw: "Red mug on the left shelf." }] });
    expect(h.posted).toEqual([]);
    expect(ended).toHaveLength(1);
    const sent = perceptions(h.queued);
    // A found search delivers two Perceptions: sensed (the found picture) then told (the end message).
    expect(sent).toHaveLength(2);
    expect(sent[0]!.payload).toMatchObject({
      receiverMateIds: ["look-mate"],
      perception: { kind: "sensed", from: "reading" },
    });
    expect(sent[1]!.payload).toMatchObject({
      receiverMateIds: ["look-mate"],
      perception: { kind: "told", from: "director", source: "Watcher's cam" },
    });
    const summary = (sent[1]!.payload as { perception: { summary: string } }).perception.summary;
    expect(summary).toContain("the red mug");
    expect(summary).toContain("found");
  });

  it("delivers one private told Perception from director when giving up, posts nothing", async () => {
    const ended: unknown[][] = [];
    const h = harness({ crew: lookCrew, observations: [obs1], extra: { deviceActions: {
      bodySearch: async () => makeSearch(),
      endBodySearch: async (...args: unknown[]) => { ended.push(args); },
      recordSearchStep: async () => {},
    } } });
    h.model.searchStep.mockResolvedValueOnce({ outcome: "give_up", note: "Looked everywhere, did not find it." });
    await h.run("search_step", { searchId: "search-1", mateId: "look-mate", results: [] });
    expect(h.posted).toEqual([]);
    expect(ended).toHaveLength(1);
    const sent = perceptions(h.queued);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.payload).toMatchObject({
      receiverMateIds: ["look-mate"],
      perception: { kind: "told", from: "director" },
    });
  });

  it("proposes the next use and records the step when outcome is next (sweep of multiple uses)", async () => {
    const recorded: unknown[][] = [];
    const h = harness({ crew: lookCrew, observations: [obs1], extra: { deviceActions: {
      bodySearch: async () => makeSearch(),
      endBodySearch: async () => {},
      recordSearchStep: async (...args: unknown[]) => { recorded.push(args); },
    } } });
    h.model.searchStep.mockResolvedValueOnce({
      outcome: "next",
      nextSettings: [{ pan: -0.5, tilt: 0, seconds: 30 }, { pan: 0.5, tilt: 0, seconds: 30 }],
      note: "Sweeping left and right.",
    });
    await h.run("search_step", { searchId: "search-1", mateId: "look-mate", results: [] });
    expect(h.posted).toEqual([]);
    expect(perceptions(h.queued)).toEqual([]);
    expect(recorded).toHaveLength(1);
    expect(h.proposed).toHaveLength(1);
  });

  it("ends the search and delivers an end Perception when body_change turns off the search capability", async () => {
    const ended: unknown[][] = [];
    const h = harness({ crew: lookCrew, extra: { deviceActions: {
      runningBodySearch: async () => makeRunning(),
      endBodySearch: async (...args: unknown[]) => { ended.push(args); },
    } } });
    await h.run("body_change", { providerId: "p-cam", changes: [{ capability: "onvif.ptz-control", change: "off" }] });
    expect(h.posted).toEqual([]);
    expect(ended).toHaveLength(1);
    expect(ended[0]).toContain("stopped");
    const sent = perceptions(h.queued);
    const searchEnd = sent.find((w) => {
      const p = (w.payload as { perception?: { summary?: string } }).perception;
      return p?.summary?.includes("the red mug");
    });
    expect(searchEnd).toBeDefined();
    expect(searchEnd!.payload).toMatchObject({
      receiverMateIds: ["look-mate"],
      perception: { kind: "told", from: "director" },
    });
  });

  it("ends the search as stopped and delivers an end Perception when a use of the search action fails", async () => {
    const ended: unknown[][] = [];
    const failedOut = {
      action: {
        id: "a1", providerId: "p-cam", capability: "onvif.ptz-control", requestedBy: "mate",
        approvalStatus: "approved", commandStatus: "sent", outcome: "failed", reason: "Timed out.", cited: [],
        command: { action: "camera-look" }, response: { summary: "Timed out.", outcome: "failed" }, blockedReason: null,
        createdAt: "2026-11-07T03:00:00.000Z", finishedAt: "2026-11-07T03:00:30.000Z", channelMessageId: null,
        purpose: "Search for: the red mug", label: "looking for 30 seconds", resultMediaIds: [], forItself: true,
      },
      entry: { label: "looking for {seconds} seconds, then back", do: "camera-look", within: 40, settings: {}, returns: "picture" as const },
      deviceAlias: "Watcher's cam", mateId: "look-mate", askedIn: null, claimedAt: "2026-11-07T03:00:05.000Z",
      resultObservationId: null, movement: false, lineExists: false,
    };
    const h = harness({ crew: lookCrew, extra: { deviceActions: {
      outcomeOf: async () => failedOut,
      settleOutcome: async () => false,
      runningBodySearch: async () => makeRunning(),
      endBodySearch: async (...args: unknown[]) => { ended.push(args); },
    } } });
    await h.run("action_outcome", { actionId: "a1" });
    expect(h.posted).toEqual([]);
    expect(ended).toHaveLength(1);
    expect(ended[0]).toContain("stopped");
    const sent = perceptions(h.queued);
    expect(sent.some((w) => {
      const p = (w.payload as { perception?: { summary?: string } }).perception;
      return p?.summary?.includes("failed");
    })).toBe(true);
    expect(sent.every((w) => (w.payload as { receiverMateIds: string[] }).receiverMateIds[0] === "look-mate")).toBe(true);
  });

  it("gives up and delivers an end Perception when the model returns a malformed answer (no answer from model)", async () => {
    const ended: unknown[][] = [];
    const h = harness({ crew: lookCrew, observations: [obs1], extra: { deviceActions: {
      bodySearch: async () => makeSearch(),
      endBodySearch: async (...args: unknown[]) => { ended.push(args); },
      recordSearchStep: async () => {},
    } } });
    h.model.searchStep.mockResolvedValueOnce({ outcome: "give_up", note: "no answer from the model" });
    await h.run("search_step", { searchId: "search-1", mateId: "look-mate", results: [] });
    expect(ended).toHaveLength(1);
    const sent = perceptions(h.queued);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.payload).toMatchObject({
      receiverMateIds: ["look-mate"],
      perception: { kind: "told", from: "director" },
    });
    const summary = (sent[0]!.payload as { perception: { summary: string } }).perception.summary;
    expect(summary).toContain("the red mug");
  });

  it("ends the search and delivers a told Perception when propose throws in the next branch (issue 2)", async () => {
    const ended: unknown[][] = [];
    const h = harness({ crew: lookCrew, observations: [obs1], extra: { deviceActions: {
      bodySearch: async () => makeSearch(),
      endBodySearch: async (...args: unknown[]) => { ended.push(args); },
      recordSearchStep: async () => {},
      propose: async () => { throw new DeviceActionError("not_allowed", "the Search has reached its limit"); },
    } } });
    h.model.searchStep.mockResolvedValueOnce({
      outcome: "next",
      nextSettings: [{ pan: 0.5, tilt: 0, seconds: 30 }],
      note: "Trying the right side.",
    });
    await h.run("search_step", { searchId: "search-1", mateId: "look-mate", results: [] });
    expect(h.posted).toEqual([]);
    expect(ended).toHaveLength(1);
    expect(ended[0]).toContain("limit"); // limit message → "limit" status, not "stopped"
    const sent = perceptions(h.queued);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.payload).toMatchObject({
      receiverMateIds: ["look-mate"],
      perception: { kind: "told", from: "director" },
    });
  });

  it("skips all writes when search_step loads a search that is no longer running (issue 6)", async () => {
    // bodySearch returns null when status <> 'running' (SQL filters by status = 'running').
    // The handler must return early and not call the model.
    const h = harness({ crew: lookCrew, observations: [obs1], extra: { deviceActions: {
      bodySearch: async () => null,
    } } });
    await h.run("search_step", { searchId: "search-1", mateId: "look-mate", results: [] });
    expect(h.model.searchStep).not.toHaveBeenCalled();
    expect(h.posted).toEqual([]);
    expect(perceptions(h.queued)).toEqual([]);
  });

  it("skips writes when body_change ends the search between the model call and the write transaction (issue 3)", async () => {
    // First bodySearch call (initial load) returns the search so the model runs.
    // Second call (inside write transaction re-read) returns null — search was ended concurrently.
    let call = 0;
    const ended: unknown[][] = [];
    const recorded: unknown[][] = [];
    const h = harness({ crew: lookCrew, observations: [obs1], extra: { deviceActions: {
      bodySearch: async () => { call += 1; return call === 1 ? makeSearch() : null; },
      endBodySearch: async (...args: unknown[]) => { ended.push(args); },
      recordSearchStep: async (...args: unknown[]) => { recorded.push(args); },
    } } });
    h.model.searchStep.mockResolvedValueOnce({ outcome: "next", nextSettings: [{ pan: 0.3, tilt: 0, seconds: 30 }], note: "Trying right." });
    await h.run("search_step", { searchId: "search-1", mateId: "look-mate", results: [] });
    expect(h.model.searchStep).toHaveBeenCalledTimes(1); // model ran on first load
    expect(recorded).toHaveLength(0); // no recordSearchStep: search was already gone
    expect(ended).toHaveLength(0);    // no endBodySearch either
    expect(h.posted).toEqual([]);
    expect(perceptions(h.queued)).toEqual([]);
  });

  it("ends the search and delivers an end Perception when body_change marks the search capability stopped (issue 7)", async () => {
    const ended: unknown[][] = [];
    const h = harness({ crew: lookCrew, extra: { deviceActions: {
      runningBodySearch: async () => makeRunning(),
      endBodySearch: async (...args: unknown[]) => { ended.push(args); },
    } } });
    await h.run("body_change", { providerId: "p-cam", changes: [{ capability: "onvif.ptz-control", change: "stopped" }] });
    expect(h.posted).toEqual([]);
    expect(ended).toHaveLength(1);
    expect(ended[0]).toContain("stopped");
    const sent = perceptions(h.queued);
    const searchEnd = sent.find((w) => {
      const p = (w.payload as { perception?: { summary?: string } }).perception;
      return p?.summary?.includes("the red mug");
    });
    expect(searchEnd).toBeDefined();
    expect(searchEnd!.payload).toMatchObject({
      receiverMateIds: ["look-mate"],
      perception: { kind: "told", from: "director" },
    });
  });

  it("delivers a sensed Perception with the found picture before the told end Perception when found (issue 8)", async () => {
    const foundObs: ChannelObservation = {
      id: "obs-found", providerId: "p-cam", providerAlias: "Watcher's cam", observationType: "onvif.ptz-control",
      fact: { summary: "Red mug on the left shelf." }, at: "2026-11-07T02:05:00.000Z", mediaIds: ["media-found"],
    };
    const ended: unknown[][] = [];
    const h = harness({ crew: lookCrew, observations: [obs1, foundObs], extra: { deviceActions: {
      bodySearch: async () => makeSearch(),
      endBodySearch: async (...args: unknown[]) => { ended.push(args); },
      recordSearchStep: async () => {},
    } } });
    h.model.searchStep.mockResolvedValueOnce({ outcome: "found", observationId: "obs-found", note: "Red mug found." });
    await h.run("search_step", { searchId: "search-1", mateId: "look-mate",
      results: [{ observationId: "obs-found", saw: "Red mug on the left shelf." }] });
    expect(h.posted).toEqual([]);
    const sent = perceptions(h.queued);
    // Two Perceptions: sensed (the picture) then told (the end message).
    expect(sent).toHaveLength(2);
    expect(sent[0]!.payload).toMatchObject({
      receiverMateIds: ["look-mate"],
      perception: { id: "obs-found", kind: "sensed", from: "reading" },
    });
    expect(sent[1]!.payload).toMatchObject({
      receiverMateIds: ["look-mate"],
      perception: { kind: "told", from: "director" },
    });
  });
});

// Episodes tell the World's story, Requirement 9.4: the history kept for episodes is never given to a Mate or the Director.
describe("Belief_History and Summary_Versions are given to no Mate and no Director", () => {
  const NOW = Date.parse("2026-11-08T00:00:00.000Z");
  const HISTORY = ["formedAt", "changedAt", "earlier"];
  const belief = (id: string, summary: string, disposition: string, extra: Record<string, unknown> = {}) => ({
    id, summary, disposition, reason: "r", citations: [{ kind: "factual_record", factualRecordId: "obs-motion" }],
    sources: [{ kind: "sensed", observationId: "obs-motion" }], formedFrom: ["mem-a"], ...extra,
  });
  const memory = (id: string, createdAt: string) => ({
    id, title: id, createdAt,
    recollection: [{ text: `The east rail, visit ${id}`, label: "fact", citations: [] }, { text: "I am not imagining it.", label: "character_interpretation", citations: [] }],
    sources: [{ kind: "sensed", observationId: `obs-${id}` }], importance: 3, about: ["Deck cam"], from: createdAt, to: createdAt,
  });
  // The same wording the default reflection gives, so a wrap-up meets a belief it already holds.
  const rail = belief("b1", "Something uses the east rail at night.", "suspected");
  const owner = belief("b2", "The owner visits on weekends.", "supported", { sources: [{ kind: "told_by_member", messageId: "l2" }] });
  const light = belief("b3", "The deck light is off.", "supported", { retired: { at: "2026-11-06T00:00:00.000Z", reason: "contradicted" } });
  const plain = {
    beliefs: [rail, owner, light],
    memories: [memory("mem-a", "2026-11-06T20:00:00.000Z"), memory("mem-b", "2026-11-07T01:00:00.000Z")],
    goals: [{ summary: "See the 02:14 frame", status: "active" }],
    relationships: [{ otherMateId: "scullery", summary: "Her questions are fair." }],
  };
  // The same continuity with real Belief_History: b1 formed and later reworded, b2 stored before the history began and
  // since changed (so no formedAt), b3 formed and then retired.
  const formed = stampBeliefs({}, { beliefs: [{ ...rail, summary: "Something was on the rail." }, light] }, "2026-11-01T00:00:00.000Z");
  const stamped = stampBeliefs({ beliefs: [...(formed.beliefs as unknown[]), { ...owner, disposition: "suspected" }] }, { beliefs: [rail, owner, light] }, "2026-11-05T00:00:00.000Z");
  const withHistory = { ...plain, beliefs: stamped.beliefs };
  // Every call that reads a Mate's continuity or is the Director's. `searchStep` is given the Body's knowledge and no beliefs,
  // and the Channel worker never calls `next`.
  const MODEL_CALLS = ["think", "speak", "reflect", "consolidate", "summarize", "establish", "heartbeat"] as const;
  const withoutHistory = (held: Record<string, unknown>) => Object.fromEntries(Object.entries(held).filter(([key]) => !HISTORY.includes(key)));

  /** Every model call of two Perceptions, a Director's turn, a wrap-up, a Consolidation and a Heartbeat, with each Mate holding `continuity`. */
  async function everythingGiven(continuity: Record<string, unknown>) {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    try {
      const line = (sequence: number, senderKind: string, senderMateId: string | null, body: string, observationIds: string[] = []) => ({
        id: `m${sequence}`, sequence, senderKind, senderMateId, senderLabel: senderMateId ?? "Owner", body, observationIds, createdAt: "2026-11-07T02:20:00.000Z",
      });
      const world = harness({
        crew: crew.map((mate) => ({ ...mate, continuity })), now: () => NOW, scenario: "Dead Reckoning.",
        summary: { summary: "Moulder suspects the deck.", throughSequence: 3 },
        since: [line(4, "member", null, "Anything on the deck?"), line(6, "mate", "deep-focus", "02:14. Large. East rail.", ["obs-motion"]), line(7, "mate", "moulder", "An outdoor unit.")],
      });
      world.model.think.mockImplementation(async (input) => (input.mate.name === "Deep Focus"
        ? { urgeStep: "new", urge: 0.8, importance: 3, reason: "my camera saw it", text: "The rail again.", cites: [] }
        : { urgeStep: "nothing", urge: 0, importance: 1, reason: "nothing new", text: "Hm.", cites: [] }));
      const told = { id: "l2", kind: "told" as const, source: "Owner", summary: "Anyone awake?", at: "2026-11-07T01:01:00.000Z", from: "member" as const };
      await world.run("perceive", { perception: told, receiverMateIds: ["moulder", "deep-focus", "scullery"], momentId: "moment-1", mateLines: 0 });
      await world.run("perceive", {
        perception: { id: "obs-motion", kind: "sensed", source: "Deck cam", summary: "Motion on the east rail.", at: motion.at, from: "reading" },
        receiverMateIds: ["deep-focus"], momentId: "moment-2", mateLines: 0,
      });
      await world.run("mate_turn", { mateId: "moulder", wake: "member", chain: 0 });
      await world.run("wrap_up", {});
      await world.run("consolidate", { mateId: "moulder" });
      await world.run("heartbeat", {});
      const given = Object.fromEntries(MODEL_CALLS.map((name) => [name, JSON.stringify(world.model[name].mock.calls)]));
      return { given, model: world.model, recorded: JSON.stringify(world.turnInputs), saved: world.continuities };
    } finally {
      vi.useRealTimers();
    }
  }

  it("gives every Mate's Thought, line, reflection and Consolidation, and the Director, exactly the same with and without it", async () => {
    // The two continuities differ only in the history fields.
    expect((withHistory.beliefs as Record<string, unknown>[]).map((held) => Object.keys(held).filter((key) => HISTORY.includes(key)).sort()))
      .toEqual([["changedAt", "earlier", "formedAt"], ["changedAt", "earlier"], ["changedAt", "formedAt"]]);
    expect((withHistory.beliefs as Record<string, unknown>[]).map(withoutHistory)).toEqual(plain.beliefs);

    const without = await everythingGiven(plain);
    const withIt = await everythingGiven(withHistory);
    // Each input was really built, with the Mate's beliefs in it, so this is no comparison of empty inputs.
    expect(without.model.think.mock.calls.length).toBeGreaterThanOrEqual(4);
    expect(without.model.think.mock.calls.every(([input]) => input.mate.beliefs.length === 2)).toBe(true);
    expect(without.model.speak.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(without.model.speak.mock.calls.every(([input]) => input.mate.beliefs.length === 2)).toBe(true);
    // Each Mate that spoke or thought reflects: all three.
    expect(without.model.reflect.mock.calls.map(([input]) => input.mate.beliefs.map((held) => held.id))).toEqual([["b1", "b2"], ["b1", "b2"], ["b1", "b2"]]);
    expect(without.model.consolidate.mock.calls.map(([input]) => input.beliefs.map((held) => held.id))).toEqual([["b1", "b2"]]);
    expect(without.model.summarize).toHaveBeenCalledTimes(1);
    expect(without.model.establish).toHaveBeenCalledTimes(1);
    // The Director's Heartbeat.
    expect(without.model.heartbeat).toHaveBeenCalledTimes(1);
    expect(JSON.parse(without.recorded)).not.toEqual([]);

    for (const name of MODEL_CALLS) expect({ [name]: withIt.given[name] }).toEqual({ [name]: without.given[name] });
    expect(withIt.recorded).toBe(without.recorded);
    // No input names a history field at all.
    for (const text of [...Object.values(withIt.given), withIt.recorded]) expect(text).not.toMatch(/formedAt|changedAt|"earlier"|"until"/u);
  });

  it("is kept from a reflection through the Consolidation after it, and a belief stored without times gets none", async () => {
    // Stored before Belief_History and unchanged by the wrap-up: no invented times.
    const without = await everythingGiven(plain);
    const beliefsSaved = (saves: unknown[][], mateId: string) => saves.filter((args) => args[1] === mateId)
      .map((args) => (args[2] as { beliefs: Record<string, unknown>[] }).beliefs);
    expect(beliefsSaved(without.saved, "moulder")).toHaveLength(2);
    for (const beliefs of beliefsSaved(without.saved, "moulder")) {
      for (const held of beliefs) for (const key of HISTORY) expect(held).not.toHaveProperty(key);
    }

    // End to end, each save read back by the next: Moulder's reflection rewords b2, then Consolidation reads that and saves.
    const originals = [...crew];
    const at = new Date(NOW).toISOString();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    try {
      crew.forEach((mate, index) => { crew[index] = { ...mate, continuity: withHistory }; });
      const line = (sequence: number, senderMateId: string | null, body: string) => ({
        id: `m${sequence}`, sequence, senderKind: senderMateId === null ? "member" : "mate", senderMateId, senderLabel: senderMateId ?? "Owner", body,
        observationIds: [], createdAt: "2026-11-07T02:20:00.000Z",
      });
      const world = harness({
        now: () => NOW, persistSaves: true, scenario: "Dead Reckoning.", summary: { summary: "Quiet.", throughSequence: 3 },
        since: [line(4, null, "Anything on the deck?"), line(6, "moulder", "The owner again."), line(7, "moulder", "Most weekends, I'd say.")],
      });
      const reflected = world.model.reflect.getMockImplementation()!;
      world.model.reflect.mockImplementation(async (input) => ({
        ...await reflected(input),
        beliefs: input.mate.name === "Moulder" ? [{ id: "b2", summary: "The owner visits most weekends.", disposition: "supported" }] : [],
      }));
      await world.run("wrap_up", {});
      await world.run("consolidate", { mateId: "moulder" });
      // Consolidation was given the reworded belief, so it read what the reflection saved.
      expect(world.model.consolidate.mock.calls[0]![0].beliefs.find((held) => held.id === "b2")?.summary).toBe("The owner visits most weekends.");
      const saves = beliefsSaved(world.continuities, "moulder");
      expect(saves).toHaveLength(2);
      expect((crew[0]!.continuity as { beliefs: unknown[] }).beliefs).toEqual(saves[1]);
      for (const beliefs of saves) {
        // Changed by the reflection: changed now, its earlier wordings newest first, and still no formedAt.
        const owner = beliefs.find((held) => held.id === "b2")!;
        expect(owner).toMatchObject({ summary: "The owner visits most weekends.", changedAt: at });
        expect(owner).not.toHaveProperty("formedAt");
        expect(owner.earlier).toEqual([
          { summary: "The owner visits on weekends.", disposition: "supported", until: at },
          { summary: "The owner visits on weekends.", disposition: "suspected", until: "2026-11-05T00:00:00.000Z" },
        ]);
        // Unchanged: exactly the history it held.
        expect(beliefs.find((held) => held.id === "b1")).toMatchObject({
          formedAt: "2026-11-01T00:00:00.000Z", changedAt: "2026-11-05T00:00:00.000Z",
          earlier: [{ summary: "Something was on the rail.", disposition: "suspected", until: "2026-11-05T00:00:00.000Z" }],
        });
        expect(beliefs.find((held) => held.id === "b3")).toMatchObject({ formedAt: "2026-11-01T00:00:00.000Z", changedAt: "2026-11-01T00:00:00.000Z" });
      }
    } finally {
      vi.useRealTimers();
      originals.forEach((mate, index) => { crew[index] = mate; });
    }
  });

  // Summary_Versions live in a table the Channel never reads (a static check: the table comes with migration 096).
  it("reads the running summary only from app.world_summary, never from its versions", () => {
    const root = fileURLToPath(new URL("../../../", import.meta.url));
    const files = (folder: string): string[] => readdirSync(folder).flatMap((name) => {
      const path = join(folder, name);
      if (statSync(path).isDirectory()) return files(path);
      return /\.tsx?$/u.test(name) && !/\.test\.tsx?$/u.test(name) ? [path] : [];
    });
    // What the Channel worker, its models and its repository read: none of them names the versions.
    const channel = [...files(join(root, "apps/api/src")), ...files(join(root, "packages/application/src")), join(root, "packages/postgres/src/channel-repository.ts")];
    expect(channel.filter((path) => /world_summary_version/u.test(readFileSync(path, "utf8")))).toEqual([]);
    // The worker reads the summary through the repository's summary(), which reads app.world_summary.
    const worker = readFileSync(join(root, "apps/api/src/channel-work.ts"), "utf8");
    expect(worker.match(/repositories\.channel\.summary\(/gu)?.length).toBeGreaterThan(0);
    const repository = readFileSync(join(root, "packages/postgres/src/channel-repository.ts"), "utf8");
    const start = repository.indexOf("async summary(");
    expect(repository.slice(start, repository.indexOf("\n  }", start))).toMatch(/FROM app\.world_summary WHERE/u);
  });
});

describe("a Mate shows one of its own clips (Camera detections with clips, Requirement 5)", () => {
  const NOW = Date.parse("2026-11-07T03:00:00.000Z");
  const recent = { id: "clip-1", providerId: "p-cam", observationId: "obs-motion", at: "2026-11-07T02:14:00.000Z", summary: "Motion on the east rail.", stillId: "media-1", startsAfterSeconds: 2 };
  const old = { ...recent, id: "clip-old", observationId: "obs-old", at: "2026-11-05T02:14:00.000Z" };
  const other = { ...recent, id: "clip-roomba", providerId: "p-roomba" };

  it("is offered its own Body's clips from the last day, by id and what each detection reported, and never the clip", async () => {
    const { run, model } = harness({ now: () => NOW, clips: [recent, old, other] });
    model.speak.mockImplementationOnce(async () => ({ say: "02:14. East rail.", addressMateIds: [], showImage: false, picture: null, propose: null }));
    await run("mate_turn", { mateId: "deep-focus", wake: "member", chain: 0 });
    const input = model.speak.mock.calls[0]![0];
    expect(input.clips).toEqual([{ id: "clip-1", of: "obs-motion", at: expect.any(String), summary: "Motion on the east rail." }]);
  });

  it("offers no clips to a Mate whose Body recorded none, or that has no Body", async () => {
    const { run, model } = harness({ now: () => NOW, clips: [other] });
    model.speak.mockImplementationOnce(async () => ({ say: "Nothing new.", addressMateIds: [], showImage: false, picture: null, propose: null }));
    await run("mate_turn", { mateId: "deep-focus", wake: "member", chain: 0 });
    expect(model.speak.mock.calls[0]![0]).not.toHaveProperty("clips");
  });

  it("posts the clip it chose with its line, after the picture it showed", async () => {
    const { run, model, posted } = harness({ now: () => NOW, clips: [recent] });
    model.speak.mockImplementationOnce(async () => ({
      say: "Here it is.", addressMateIds: [], showImage: true, picture: "A dark shape on the rail.", clip: "clip-1", propose: null,
    }));
    await run("mate_turn", { mateId: "deep-focus", observationId: "obs-motion", wake: "trigger", chain: 0 });
    expect(posted.at(-1)).toMatchObject({ body: "Here it is.", mediaIds: ["media-1", "clip-1"] });
  });

  it("tells each Mate's Thought about its own clips, so a request to see one can be answered, and its line may show one", async () => {
    const { run, model, posted } = harness({ now: () => NOW, clips: [recent] });
    // Only the Mate whose Body has the clip wants to answer, so it is the one that speaks.
    model.think.mockImplementation(async (input) => input.clips === undefined
      ? { urgeStep: "nothing", urge: 0, importance: 1, reason: "r", text: "t", cites: [] }
      : { urgeStep: "new_and_matters_now", urge: 1, importance: 3, reason: "r", text: "t", cites: [] });
    model.speak.mockImplementationOnce(async () => ({ say: "Here.", addressMateIds: [], showImage: false, picture: null, clip: "clip-1", propose: null }));
    const asked = { id: "l2", kind: "told" as const, source: "Owner", summary: "Can I see what the deck saw?", at: "2026-11-07T02:20:00.000Z", from: "member" as const };
    await run("perceive", { perception: asked, receiverMateIds: ["moulder", "deep-focus"], momentId: "moment-1", mateLines: 0 });
    const offered = [{ id: "clip-1", of: "obs-motion", at: expect.any(String), summary: "Motion on the east rail." }];
    expect(model.think.mock.calls).toHaveLength(2);
    expect(model.think.mock.calls.filter((call) => call[0].clips !== undefined).map((call) => call[0].clips)).toEqual([offered]);
    expect(model.speak).toHaveBeenCalledOnce();
    expect(model.speak.mock.calls[0]![0].clips).toEqual(offered);
    expect(posted.at(-1)).toMatchObject({ body: "Here.", mediaIds: ["clip-1"] });
  });

  it("posts a clip alone when it shows no picture", async () => {
    const { run, model, posted } = harness({ now: () => NOW, clips: [recent] });
    model.speak.mockImplementationOnce(async () => ({ say: "The clip.", addressMateIds: [], showImage: false, picture: null, clip: "clip-1", propose: null }));
    await run("mate_turn", { mateId: "deep-focus", wake: "member", chain: 0 });
    expect(posted.at(-1)).toMatchObject({ body: "The clip.", mediaIds: ["clip-1"] });
  });
});
