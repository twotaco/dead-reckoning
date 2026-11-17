import type {
  ChannelModel, Consolidation, ConsolidationInput, DirectorChoice, DirectorInput, EstablishInput, Established, MateTurn, MateTurnInput,
  Reflection, ReflectionInput, SummaryInput,
} from "@dead-reckoning/application";
import type {
  ChannelMate, ChannelObservation, ClaimedWork, ClosedChannelCase, TenantRepositories, TenantTransactionRunner,
} from "@dead-reckoning/postgres";
import { describe, expect, it, vi } from "vitest";
import fc from "fast-check";

import { channelWorkFailureHook, channelWorkHandlers } from "./channel-work.js";

/**
 * An in-memory World for the Channel work's case tests: the Channel, one Channel_Case with its Case_History, the
 * Action_Records Mates propose, and the work queue. It keeps what the database would, so a later turn reads what an
 * earlier one wrote.
 */
const ENV = "f6f357b8-490c-437a-83ea-f0fb88a421de";
const as = (operation: string) => ({
  principalId: "agent", principalType: "background_agent" as const, organizationId: "org", environmentIds: [ENV], operation,
});

const roomba = {
  providerId: "p-roomba", alias: "Moulder's chassis",
  capabilities: [
    { name: "local.telemetry.robot-state", kind: "read", summary: "Battery and mission state.", status: "available" as const, trigger: { kind: "event" } },
    { name: "local.action.bounded-start-stop", kind: "physical_action", summary: "Start, then stop.", status: "available" as const },
  ],
  latest: [] as ChannelObservation[],
};
const camera = {
  providerId: "p-cam", alias: "Deck cam",
  capabilities: [{ name: "onvif.event-observation", kind: "read", summary: "Motion events.", status: "available" as const, trigger: { kind: "event" } }],
  latest: [] as ChannelObservation[],
};
const crew: ChannelMate[] = [
  { id: "moulder", name: "Moulder", profile: { identitySummary: "Suspicious." }, continuity: {}, version: 1, body: roomba },
  { id: "deep-focus", name: "Deep Focus", profile: { identitySummary: "Terse informant." }, continuity: {}, version: 1, body: camera },
  { id: "scullery", name: "Scullery", profile: { identitySummary: "Skeptic." }, continuity: {}, version: 1, body: null },
];
const motion: ChannelObservation = {
  id: "obs-motion", providerId: "p-cam", providerAlias: "Deck cam", observationType: "onvif.event-observation",
  fact: { capability: "onvif.event-observation", summary: "Motion on the east rail." }, at: "2026-11-17T02:14:00.000Z", mediaIds: ["media-1"],
};
const second: ChannelObservation = {
  id: "obs-second", providerId: "p-cam", providerAlias: "Deck cam", observationType: "onvif.event-observation",
  fact: { capability: "onvif.event-observation", summary: "A second frame: a deer." }, at: "2026-11-17T02:30:00.000Z", mediaIds: ["media-2"],
};

type Message = {
  id: string; sequence: number; senderKind: "mate" | "member" | "director" | "card"; senderMateId: string | null; senderUserId?: string;
  senderLabel: string; addresseeMateIds: string[]; wakeReason: string; body: string; observationIds: string[]; mediaIds: string[];
  request: Record<string, unknown> | null; investigationId: string | null; createdAt: string;
};

type Entry = Record<string, unknown>;
type CaseRow = {
  id: string; question: string; status: string; version: number; startedAt: string; entries: Entry[]; evidence: string[];
  participants: string[]; origin: "channel"; reopens: string | null; outcome: null | { outcome: string; reason: string; stillUnknown: string[]; positions: unknown[]; memoryDecisions: unknown[] };
  endedAt: string | null; transitions: string[]; completionReason: string | null; retry: Record<string, unknown>;
};

type WorldOptions = Readonly<{
  /** Lines already in the Channel, oldest first. */
  lines?: Partial<Message>[];
  observations?: ChannelObservation[];
  /** A Channel_Case already open. */
  openCase?: Partial<CaseRow>;
  /** Cases already closed. */
  closed?: ClosedChannelCase[];
  /** A proposal waits for a person (the default) or runs on its own. */
  autoApprove?: boolean;
  scenario?: string;
  now?: () => number;
  refuseEntries?: boolean;
  refuseOpening?: boolean;
  actions?: Record<string, unknown>[];
  /** The model's reflection for a case end; defaults to keeping nothing. */
  reflect?: (input: ReflectionInput) => Promise<Reflection>;
  saves?: boolean[];
  failReflectionFor?: string[];
}>;

const TIME0 = Date.parse("2026-11-17T03:00:00.000Z");

function caseWorld(options: WorldOptions = {}) {
  let clock = TIME0;
  const now = options.now ?? (() => clock);
  const messages: Message[] = [];
  const tick = () => new Date((clock += 60_000)).toISOString();
  const add = (partial: Partial<Message> & Pick<Message, "senderKind" | "senderLabel" | "body">): Message => {
    const message: Message = {
      id: `m${messages.length + 1}`, sequence: messages.length + 1, senderMateId: null, addresseeMateIds: [], wakeReason: "none",
      observationIds: [], mediaIds: [], request: null, investigationId: null, createdAt: tick(), ...partial,
    };
    messages.push(message);
    return message;
  };
  for (const line of options.lines ?? []) add(line as never);
  const observations = new Map([motion, second, ...(options.observations ?? [])].map((item) => [item.id, item]));
  let caseRow: CaseRow | null = options.openCase === undefined ? null : {
    id: "case-1", question: "What is at the east rail?", status: "deciding", version: 1, startedAt: new Date(TIME0 - 3_600_000).toISOString(), entries: [], evidence: [],
    participants: [], origin: "channel", reopens: null, outcome: null, endedAt: null, transitions: [], completionReason: null, retry: {}, ...options.openCase,
  };
  const closed: ClosedChannelCase[] = [...(options.closed ?? [])];
  const archive: CaseRow[] = [];
  const actions: Record<string, unknown>[] = [...(options.actions ?? [])];
  const queued: Record<string, unknown>[] = [];
  const turnInputs: Record<string, unknown>[] = [];
  const usage: Record<string, unknown>[] = [];
  const entriesKept: Entry[] = [];
  const continuities: unknown[][] = [];
  const opened: Record<string, unknown>[] = [];
  const logs: string[] = [];

  const view = (row: CaseRow) => ({
    investigationId: row.id, organizationId: "org", environmentId: ENV, version: row.version, status: row.status, question: row.question,
    initiatingObservationId: null, payload: { origin: "channel" }, startedAt: row.startedAt, endedAt: row.endedAt, updatedAt: row.startedAt,
    pendingWork: { kind: row.status === "waiting_for_approval" ? "await_approval" : "make_decision", effectId: "e", expectedVersion: row.version },
    completedEffectIds: [], retryState: row.retry, outcomeState: row.status === "waiting_for_approval" ? "waiting_for_approval" : null,
    caseHistory: {
      schemaVersion: 1, id: "ch", investigationId: row.id, status: "open", initiatingObservationId: null, participantMateIds: row.participants,
      evidenceItemIds: row.evidence, decisions: row.entries, memoryDecisions: [], continuityEffects: [], preservedStateReasons: [],
      unresolvedQuestions: [], createdAt: row.startedAt, updatedAt: row.startedAt,
    },
    linked: messages.filter((message) => message.investigationId === row.id).map((message) => ({
      id: message.id, senderKind: message.senderKind, senderMateId: message.senderMateId, senderLabel: message.senderLabel, body: message.body,
      observationIds: message.observationIds, createdAt: message.createdAt, role: (message.request?.case as { role?: string } | undefined)?.role ?? null,
    })),
  });
  const finish = (row: CaseRow, status: "completed" | "incomplete", reason: string) => {
    row.status = status;
    row.endedAt = new Date(now()).toISOString();
    row.completionReason = reason;
    const linkedIds = messages.filter((message) => message.investigationId === row.id);
    closed.unshift({
      investigationId: row.id, question: row.question,
      outcome: (row.outcome?.outcome ?? (status === "incomplete" ? "incomplete" : "unresolved")) as ClosedChannelCase["outcome"],
      reason: row.outcome?.reason ?? reason, stillUnknown: row.outcome?.stillUnknown ?? [], endedAt: row.endedAt,
      recordIds: [...row.evidence, ...linkedIds.map((message) => message.id), ...linkedIds.flatMap((message) => message.observationIds)],
    });
    archive.push(row);
    caseRow = null;
  };

  const repositories = {
    channel: {
      observation: async (_env: string, id: string) => observations.get(id) ?? null,
      routing: async (_env: string, providerId: string) => (providerId === "p-cam"
        ? { providerAlias: "Deck cam", mateId: "deep-focus", capabilities: camera.capabilities, triggerSettings: {} } : null),
      post: async (message: Partial<Message> & Pick<Message, "senderKind" | "senderLabel" | "body">) => add({
        ...message, investigationId: message.investigationId ?? null, senderMateId: message.senderMateId ?? null,
        observationIds: [...(message.observationIds ?? [])], mediaIds: [...(message.mediaIds ?? [])],
        request: (message.request as Record<string, unknown> | null | undefined) ?? null, addresseeMateIds: [...(message.addresseeMateIds ?? [])],
      }),
      crew: async () => crew,
      recent: async (_env: string, limit = 30) => messages.slice(-limit),
      since: async (_env: string, sequence: number, limit = 120) => messages.filter((message) => message.sequence > sequence).slice(0, limit),
      summary: async () => null,
      worldFacts: async () => [],
      addWorldFact: async () => [],
      retireWorldFact: async () => true,
      saveSummary: async () => true,
      saveContinuity: async (...args: unknown[]) => {
        continuities.push(args);
        return options.saves?.shift() ?? true;
      },
      holdConversation: async () => messages.filter((message) => message.senderKind !== "director").at(-1)?.id ?? null,
      direction: async () => ({ name: "Cottage", description: "A cottage.", scenario: options.scenario ?? "Dead Reckoning.", heartbeatMinutes: 30, timeZone: "Asia/Tokyo", actsOnItsOwn: false }),
      stillKey: async (_env: string, mediaIds: readonly string[]) => (mediaIds.length > 0 ? `still:${mediaIds[0]}` : null),
      sharedReadings: async () => [],
    },
    investigations: {
      openChannelCase: async () => (caseRow === null ? null : view(caseRow)),
      closedChannelCases: async (_env: string, since: string, limit: number) => closed.filter((item) => item.endedAt >= since).slice(0, limit),
      openFromChannel: async (input: Record<string, unknown>) => {
        if (options.refuseOpening) throw new Error("Every participant must be a Mate in this World");
        if (caseRow !== null) return { disposition: "existing", investigation: view(caseRow) };
        opened.push(input);
        caseRow = {
          id: `case-${opened.length}`, question: String(input.question), status: "deciding", version: 1, startedAt: String(input.now), entries: [],
          evidence: input.initiatingObservationId === null ? [] : [String(input.initiatingObservationId)],
          participants: [...(input.participantMateIds as string[])], origin: "channel", reopens: (input.reopens as string | null) ?? null,
          outcome: null, endedAt: null, transitions: [], completionReason: null, retry: {},
        };
        return { disposition: "created", investigation: view(caseRow) };
      },
      findById: async (id: string) => (caseRow?.id === id ? view(caseRow) : null),
      appendCaseEntry: async (id: string, entry: Entry, evidence: string | null) => {
        if (options.refuseEntries) throw new Error("No open Investigation in the authorized scope");
        if (caseRow?.id !== id) throw new Error("No open Investigation in the authorized scope");
        caseRow.entries.push(entry);
        entriesKept.push(entry);
        if (evidence !== null && !caseRow.evidence.includes(evidence)) caseRow.evidence.push(evidence);
        caseRow.version += 1;
      },
      setCaseOutcome: async (id: string, outcome: CaseRow["outcome"] & object) => {
        if (caseRow?.id !== id) throw new Error("No open Channel_Case in the authorized scope");
        caseRow.outcome = outcome;
        caseRow.version += 1;
      },
      recordRetry: async (id: string, retry: Record<string, unknown>) => {
        if (caseRow?.id === id) caseRow.retry = retry;
      },
      advance: async (input: { investigationId: string; expectedVersion: number; transition: Record<string, unknown> }) => {
        if (caseRow?.id !== input.investigationId) throw new Error("Investigation is unavailable");
        if (caseRow.version !== input.expectedVersion) throw new Error("version_conflict");
        const transition = input.transition;
        const row = caseRow;
        caseRow.transitions.push(String(transition.kind === "continue" ? transition.nextStatus : transition.kind));
        caseRow.version += 1;
        if (transition.kind === "continue") caseRow.status = String(transition.nextStatus);
        else if (transition.kind === "wait_for_approval") caseRow.status = "waiting_for_approval";
        else if (transition.kind === "complete") finish(caseRow, "completed", String(transition.reason));
        else if (transition.kind === "mark_incomplete") finish(caseRow, "incomplete", String(transition.reason));
        return view(row);
      },
    },
    deviceActions: {
      latest: async () => actions,
      proposals: async () => actions,
      propose: async (...args: unknown[]) => {
        const id = `action-${actions.length + 1}`;
        actions.unshift({ id, providerId: "p-roomba", capability: String(args[2]), approvalStatus: options.autoApprove ? "approved" : "pending", commandStatus: "not_claimed", outcome: null, finishedAt: null, createdAt: tick(), command: args[3], channelMessageId: args[5] });
        return id;
      },
    },
    pendingWork: { enqueue: async (work: Record<string, unknown>) => { queued.push(work); return `job-${queued.length}`; } },
    events: {
      insertTurnInputRecord: async (_env: string, input: Record<string, unknown>) => { turnInputs.push(input); },
      insertModelUsageRecord: async (_env: string, input: Record<string, unknown>) => { usage.push(input); },
    },
  } as unknown as TenantRepositories;

  const runner: TenantTransactionRunner = { run: async (_context, operation) => operation(repositories) };
  const model = {
    speak: vi.fn<(input: MateTurnInput) => Promise<MateTurn>>(async () => ({ say: "Hm.", addressMateIds: [], showImage: false, picture: null, propose: null })),
    next: vi.fn<(input: DirectorInput) => Promise<DirectorChoice>>(async () => ({ mateId: null, request: null })),
    heartbeat: vi.fn<(input: DirectorInput) => Promise<DirectorChoice>>(async () => ({ mateId: null, request: null })),
    establish: vi.fn<(input: EstablishInput) => Promise<Established>>(async () => ({ add: [], retire: [] })),
    consolidate: vi.fn<(input: ConsolidationInput) => Promise<Consolidation>>(async () => ({ beliefs: [], mergeBeliefs: [], merge: [], lower: [], contradicted: [] })),
    summarize: vi.fn<(input: SummaryInput) => Promise<string>>(async () => "A summary."),
    reflect: vi.fn<(input: ReflectionInput) => Promise<Reflection>>(async (input) => {
      if (options.failReflectionFor?.includes(input.mate.name)) throw new Error("the reflection timed out");
      return options.reflect !== undefined ? options.reflect(input) : {
        beliefs: [], goals: [], feelings: [],
        decision: { reason: "Nothing new for me.", sameAs: null, keep: null, people: [] },
      };
    }),
  } satisfies ChannelModel;
  const stills = { read: vi.fn(async (key: string) => new Uint8Array([...key].map((char) => char.charCodeAt(0)))) };
  const handlers = channelWorkHandlers({ runner, model, stills, now, log: (message) => logs.push(message) });
  const run = (kind: ClaimedWork["kind"], payload: Record<string, unknown>) => handlers[kind]!({
    id: "job", organizationId: "org", environmentId: ENV, kind, payload, attempts: 1, agentPrincipalId: "agent",
  }, as);
  return {
    run, runner, model, stills, messages, queued, turnInputs, usage, entriesKept, continuities, opened, logs, actions, closed, archive,
    get caseRow() { return caseRow; },
    say: (mateId: string, turn: Partial<MateTurn> & { case?: MateTurn["case"] }, payload: Record<string, unknown> = {}) => {
      model.speak.mockResolvedValueOnce({ say: "Hm.", addressMateIds: [], showImage: false, picture: null, propose: null, ...turn } as MateTurn);
      return run("mate_turn", { mateId, wake: "director", chain: 1, ...payload });
    },
    add,
    wait: (ms: number) => { clock += ms; },
    now,
    messagesOf: (kind: Message["senderKind"]) => messages.filter((message) => message.senderKind === kind),
  };
}

// ── The tests ───────────────────────────────────────────────────────────────

const owner = { senderKind: "member" as const, senderLabel: "Owner", senderUserId: "u1", body: "Anyone awake?" };
const deepLine = {
  senderKind: "mate" as const, senderMateId: "deep-focus", senderLabel: "Deep Focus", body: "Large animal at the east rail.",
  observationIds: ["obs-motion"], mediaIds: ["media-1"], request: { picture: "A large dark animal by the rail.", pictureLabel: "speculation" },
};
const scullLine = { senderKind: "mate" as const, senderMateId: "scullery", senderLabel: "Scullery", body: "That is a shadow." };
const roombaSees: ChannelObservation = {
  id: "obs-roomba", providerId: "p-roomba", providerAlias: "Moulder's chassis", observationType: "local.telemetry.robot-state",
  fact: { summary: "Stuck by the stool." }, at: "2026-11-17T02:40:00.000Z", mediaIds: [],
};
const challengeEntry = {
  kind: "challenge", messageId: "m3", mateId: "scullery", by: "Scullery", againstMessageId: "m2", against: "Deep Focus", againstMateId: "deep-focus",
  claim: "Large animal at the east rail.", grounds: ["obs-motion"], settledBy: "A second frame.", at: "2026-11-17T02:20:00.000Z",
};
const open = { question: "What is at the east rail?", grounds: ["m2"] };
const inputOf = (world: ReturnType<typeof caseWorld>, call = -1) => world.model.speak.mock.calls.at(call)![0];

describe("opening a case from the Channel", () => {
  it("opens it for a Mate, links the message that opens it, and has the Director say so after", async () => {
    const world = caseWorld({ lines: [owner, deepLine], observations: [roombaSees] });
    await world.say("moulder", { say: "Something is at the east rail. I want to know what.", case: { open } }, { observationId: "obs-roomba", wake: "trigger", chain: 0 });
    expect(world.opened).toHaveLength(1);
    expect(world.opened[0]).toMatchObject({
      question: "What is at the east rail?", participantMateIds: ["moulder"], initiatingObservationId: "obs-roomba", reopens: null, openedBy: { kind: "mate", mateId: "moulder" },
    });
    const [said, announced] = world.messages.slice(-2);
    expect(said).toMatchObject({ senderKind: "mate", investigationId: "case-1", request: { case: { id: "case-1", role: "opened" } } });
    expect(announced).toMatchObject({ senderKind: "director", body: "Case opened: What is at the east rail?", investigationId: "case-1", request: { case: { id: "case-1", event: "opened" } } });
  });

  it("opens it for the Director, with nobody yet in it", async () => {
    const world = caseWorld({ lines: [owner, deepLine] });
    world.model.next.mockResolvedValueOnce({ mateId: null, request: null, case: { open } });
    await world.run("director_turn", { afterMessageId: "m2", chain: 1 });
    expect(world.opened[0]).toMatchObject({ participantMateIds: [], initiatingObservationId: null, openedBy: { kind: "director" } });
    expect(world.messages.at(-1)).toMatchObject({ senderKind: "director", body: "Case opened: What is at the east rail?", investigationId: "case-1" });
  });

  it("joins the case already open instead of announcing another", async () => {
    const world = caseWorld({ lines: [owner, deepLine], openCase: {} });
    await world.say("moulder", { say: "Looking into it.", case: { open } });
    expect(world.opened).toHaveLength(0);
    expect(world.messagesOf("director")).toEqual([]);
    expect(world.messages.at(-1)).toMatchObject({ investigationId: "case-1" });
  });

  it("records which closed case a reopening is about", async () => {
    const world = caseWorld({ lines: [owner, deepLine] });
    await world.say("moulder", { say: "It came back.", case: { open: { ...open, reopens: "old-case" } } });
    expect(world.opened[0]).toMatchObject({ reopens: "old-case" });
  });

  it("tells the opener what a closed case found when its reopening was dropped", async () => {
    const closed = [{ investigationId: "old-case", question: "What is at the east rail?", outcome: "concluded" as const, reason: "A deer, in two frames.", stillUnknown: [], endedAt: "2026-11-16T03:00:00.000Z", recordIds: ["obs-motion"] }];
    const world = caseWorld({ lines: [owner, deepLine], closed });
    await world.say("moulder", { say: "Again, the rail.", case: { refusedOpening: { caseId: "old-case" } } });
    expect(world.opened).toHaveLength(0);
    expect(world.messages.at(-2)).toMatchObject({ senderKind: "mate", investigationId: null });
    expect(world.messages.at(-1)).toMatchObject({
      senderKind: "director", addresseeMateIds: ["moulder"], investigationId: null,
      body: expect.stringContaining("ended concluded: A deer, in two frames."),
    });
  });

  it("keeps the Mate's words and says why when the case did not open", async () => {
    const world = caseWorld({ lines: [owner, deepLine], refuseOpening: true });
    await world.say("moulder", { say: "Something is at the rail.", case: { open } });
    expect(world.messages.at(-2)).toMatchObject({ senderKind: "mate", body: "Something is at the rail.", investigationId: null });
    expect(world.messages.at(-1)).toMatchObject({ senderKind: "director", addresseeMateIds: ["moulder"], body: expect.stringContaining("that case didn't open") });
  });
});

describe("what a turn is given about the case", () => {
  it("gives each Mate and the Director the question, the open challenges and what was decided, and the closed cases", async () => {
    const closed = [{ investigationId: "old-case", question: "Was the door open?", outcome: "unresolved" as const, reason: "No picture.", stillUnknown: ["Who opened it."], endedAt: "2026-11-16T03:00:00.000Z", recordIds: [] }];
    const world = caseWorld({
      lines: [owner, deepLine, scullLine], closed,
      openCase: { entries: [challengeEntry, { kind: "decision", decision: "watch", by: "Moulder", reason: "wait for a frame" }] },
    });
    await world.run("mate_turn", { mateId: "moulder", wake: "director", chain: 1 });
    expect(inputOf(world).case).toMatchObject({
      id: "case-1", question: "What is at the east rail?", decisions: ["Moulder: keep watching (wait for a frame)"],
      openChallenges: [{ messageId: "m3", by: "Scullery", byMateId: "scullery", against: "Deep Focus", againstMessageId: "m2", settledBy: "A second frame." }],
    });
    expect(inputOf(world).endedCases).toEqual([expect.objectContaining({ id: "old-case", outcome: "unresolved", stillUnknown: ["Who opened it."] })]);
    await world.run("director_turn", { afterMessageId: world.messages.at(-1)!.id, chain: 1 });
    const direction = world.model.next.mock.calls[0]![0];
    expect(direction.case?.id).toBe("case-1");
    expect(direction.endedCases).toHaveLength(1);
    world.wait(10 * 60_000);
    await world.run("heartbeat", {});
    expect(world.model.heartbeat.mock.calls[0]![0].case?.openChallenges).toHaveLength(1);
  });

  it("gives nothing about cases when there is none, and leaves each line's own fields as they were", async () => {
    const world = caseWorld({ lines: [owner, deepLine] });
    await world.run("mate_turn", { mateId: "moulder", wake: "member", chain: 0 });
    const input = inputOf(world);
    expect(input).not.toHaveProperty("case");
    expect(input).not.toHaveProperty("endedCases");
    expect(input.recent.at(-1)).toMatchObject({ speaker: "Deep Focus", observationIds: ["obs-motion"], picture: "A large dark animal by the rail.", pictureLabel: "speculation" });
    expect(input.recent[0]).not.toHaveProperty("observationIds");
  });

  it("passes the message a turn answers to the Mate only while a case is open", async () => {
    const closedWorld = caseWorld({ lines: [owner, deepLine] });
    closedWorld.model.next.mockResolvedValueOnce({ mateId: "scullery", request: null });
    await closedWorld.run("director_turn", { afterMessageId: "m2", chain: 1 });
    expect(closedWorld.queued.at(-1)!.payload).not.toHaveProperty("answers");
    const openWorld = caseWorld({ lines: [owner, deepLine], openCase: {} });
    openWorld.model.next.mockResolvedValueOnce({ mateId: "scullery", request: null });
    await openWorld.run("director_turn", { afterMessageId: "m2", chain: 1 });
    expect(openWorld.queued.at(-1)!.payload).toMatchObject({ mateId: "scullery", answers: "m2" });
  });
});

describe("linking messages to the case", () => {
  it("leaves an unrelated message in the World out of the case", async () => {
    const world = caseWorld({ lines: [owner, deepLine], openCase: {} });
    await world.say("scullery", { say: "The kettle is cold." });
    expect(world.messages.at(-1)).toMatchObject({ senderKind: "mate", investigationId: null });
    expect(world.messages.at(-1)!.request).toBeNull();
    expect(world.entriesKept).toEqual([]);
  });

  it("links an answer to a linked message, and a message that cites a record of the case", async () => {
    const world = caseWorld({ lines: [owner, { ...deepLine, investigationId: "case-1" }], openCase: { evidence: ["obs-motion"] } });
    await world.say("scullery", { say: "It moved.", addressMateIds: [] }, { answers: "m2" });
    expect(world.messages.at(-1)).toMatchObject({ investigationId: "case-1", request: { case: { id: "case-1", role: "response" } } });
    const cites = caseWorld({ lines: [owner, deepLine], openCase: { evidence: ["obs-motion"] }, observations: [{ ...motion, providerId: "p-roomba" }] });
    await cites.say("moulder", { say: "Same frame, from here." }, { observationId: "obs-motion", wake: "trigger", chain: 0 });
    expect(cites.messages.at(-1)).toMatchObject({ investigationId: "case-1", request: { case: { role: "cited" } } });
  });

  it("records a response entry whenever a turn answers another Mate, even when the answered line is not in the case", async () => {
    const world = caseWorld({ lines: [owner, deepLine], openCase: {} });
    await world.say("scullery", { say: "I doubt it." }, { answers: "m2" });
    expect(world.entriesKept).toEqual([expect.objectContaining({ kind: "response", mateId: "scullery", answersMessageId: "m2", answers: "Deep Focus", answersMateId: "deep-focus" })]);
    expect(world.messages.at(-1)).toMatchObject({ investigationId: null });
  });
});

describe("challenging, settling and withdrawing", () => {
  const challenge = { messageId: "m2", grounds: ["obs-motion"], settledBy: "A second frame from the deck camera." };

  it("keeps a challenge in the Case_History and shows it to every later turn", async () => {
    const world = caseWorld({ lines: [owner, deepLine], openCase: {} });
    await world.say("scullery", { say: "That is a shadow.", case: { challenge } });
    expect(world.messages.at(-1)).toMatchObject({ investigationId: "case-1", request: { case: { id: "case-1", role: "challenge" } } });
    expect(world.entriesKept).toEqual([expect.objectContaining({
      kind: "challenge", messageId: world.messages.at(-1)!.id, mateId: "scullery", by: "Scullery", againstMessageId: "m2", against: "Deep Focus",
      againstMateId: "deep-focus", claim: "Large animal at the east rail.", grounds: ["obs-motion"], settledBy: "A second frame from the deck camera.",
    })]);
    await world.run("mate_turn", { mateId: "moulder", wake: "director", chain: 2 });
    expect(inputOf(world).case?.openChallenges).toEqual([expect.objectContaining({ by: "Scullery", against: "Deep Focus", settledBy: "A second frame from the deck camera." })]);
  });

  it("settles a challenge with a later Observation, recording which kind of evidence it was", async () => {
    const world = caseWorld({ lines: [owner, deepLine], openCase: {} });
    await world.say("scullery", { say: "That is a shadow.", case: { challenge } });
    const challengeId = world.messages.at(-1)!.id;
    world.add({ senderKind: "mate", senderMateId: "deep-focus", senderLabel: "Deep Focus", body: "A second frame. A deer.", observationIds: ["obs-second"] });
    await world.say("moulder", { say: "A deer, then.", case: { settle: { messageId: challengeId, grounds: ["obs-second"], evidenceKind: "observation", finding: "claim_right" } } });
    expect(world.entriesKept.at(-1)).toMatchObject({ kind: "settled", challengeMessageId: challengeId, grounds: ["obs-second"], evidenceKind: "observation", finding: "claim_right", mateId: "moulder" });
    expect(world.caseRow!.evidence).toContain("obs-second");
    await world.run("mate_turn", { mateId: "scullery", wake: "director", chain: 3 });
    expect(inputOf(world).case?.openChallenges).toEqual([]);
  });

  it("settles a challenge with a member's later message", async () => {
    const world = caseWorld({ lines: [owner, deepLine], openCase: {} });
    await world.say("scullery", { say: "That is a shadow.", case: { challenge } });
    const challengeId = world.messages.at(-1)!.id;
    const member = world.add({ senderKind: "member", senderLabel: "Owner", senderUserId: "u1", body: "That was me with a torch." });
    await world.say("moulder", { say: "The owner, then.", case: { settle: { messageId: challengeId, grounds: [member.id], evidenceKind: "member_message", finding: "challenger_right" } } });
    expect(world.entriesKept.at(-1)).toMatchObject({ kind: "settled", evidenceKind: "member_message", grounds: [member.id], finding: "challenger_right" });
  });

  it("leaves a challenge open when only a Mate's own later line follows, and closes it when its challenger withdraws", async () => {
    const world = caseWorld({ lines: [owner, deepLine], openCase: {} });
    await world.say("scullery", { say: "That is a shadow.", case: { challenge } });
    const challengeId = world.messages.at(-1)!.id;
    await world.say("scullery", { say: "I still say a shadow." });
    await world.run("mate_turn", { mateId: "moulder", wake: "director", chain: 3 });
    expect(inputOf(world).case?.openChallenges).toHaveLength(1);
    await world.say("scullery", { say: "I was wrong to doubt it.", case: { withdraw: { messageId: challengeId } } });
    expect(world.entriesKept.at(-1)).toMatchObject({ kind: "withdrawn", challengeMessageId: challengeId, mateId: "scullery" });
    await world.run("mate_turn", { mateId: "moulder", wake: "director", chain: 4 });
    expect(inputOf(world).case?.openChallenges).toEqual([]);
  });

  it("records a repeated claim, and tells only the Mate that repeated it on its next turn", async () => {
    const world = caseWorld({ lines: [owner, deepLine], openCase: {} });
    await world.say("scullery", { say: "That is a shadow.", case: { challenge } });
    const challengeId = world.messages.at(-1)!.id;
    await world.say("deep-focus", { say: "Large animal at the east rail, I said." }, { answers: challengeId });
    expect(world.entriesKept.filter((entry) => entry.kind === "repeat")).toEqual([expect.objectContaining({ mateId: "deep-focus", challengeMessageId: challengeId })]);
    expect(world.messages.at(-1)).toMatchObject({ investigationId: "case-1", request: { case: { role: "repeat", repeatsChallenge: challengeId } } });
    await world.run("mate_turn", { mateId: "deep-focus", wake: "director", chain: 3 });
    expect(inputOf(world).case?.repeated).toEqual({ claim: "Large animal at the east rail.", settledBy: "A second frame from the deck camera." });
    await world.run("mate_turn", { mateId: "moulder", wake: "director", chain: 3 });
    expect(inputOf(world).case?.repeated).toBeUndefined();
  });

  it("does not call a line a repeat when it cites an Observation the case did not have", async () => {
    const world = caseWorld({ lines: [owner, deepLine], openCase: {}, observations: [{ ...second, providerId: "p-cam" }] });
    await world.say("scullery", { say: "That is a shadow.", case: { challenge } });
    await world.say("deep-focus", { say: "Large animal at the east rail, again, in a new frame." }, { observationId: "obs-second", wake: "trigger", chain: 0 });
    expect(world.entriesKept.filter((entry) => entry.kind === "repeat")).toEqual([]);
  });

  it("says in the Channel, and keeps the words, when an entry is not kept", async () => {
    const world = caseWorld({ lines: [owner, deepLine], openCase: {}, refuseEntries: true });
    await world.say("scullery", { say: "That is a shadow.", case: { challenge } });
    expect(world.messages.at(-2)).toMatchObject({ senderKind: "mate", body: "That is a shadow." });
    expect(world.messages.at(-1)).toMatchObject({ senderKind: "director", addresseeMateIds: ["scullery"], body: expect.stringContaining("Its challenge wasn't kept in the case") });
  });
});

describe("decisions and proposals in a case", () => {
  it("records a decision to keep watching with the challenge it addresses", async () => {
    const world = caseWorld({ lines: [owner, deepLine], openCase: { entries: [challengeEntry] } });
    await world.say("moulder", { say: "I'll wait for the frame.", case: { decide: { kind: "watch", reason: "A second frame is coming.", addresses: "m3" } } });
    expect(world.entriesKept).toEqual([expect.objectContaining({
      kind: "decision", decision: "watch", mateId: "moulder", reason: "A second frame is coming.", actionId: null,
      addresses: { challengeMessageId: "m3", mateId: "scullery", by: "Scullery", claimMessageId: "m2", claimMateId: "deep-focus" },
    })]);
    expect(world.messages.at(-1)).toMatchObject({ investigationId: "case-1", request: { case: { role: "decision" } } });
  });

  it("records a proposal as a decision with its Action_Record, and puts the case to wait when a person must approve it", async () => {
    const world = caseWorld({ lines: [owner, deepLine], openCase: { entries: [challengeEntry] } });
    await world.say("moulder", { say: "I'll go and look.", propose: { action: "local.action.bounded-start-stop", seconds: 30, addresses: "m3" } });
    expect(world.entriesKept).toEqual([expect.objectContaining({ kind: "decision", decision: "act", actionId: "action-1", mateId: "moulder", addresses: expect.objectContaining({ challengeMessageId: "m3" }) })]);
    expect(world.messages.at(-1)).toMatchObject({ investigationId: "case-1", request: { case: { role: "decision" } } });
    expect(world.caseRow).toMatchObject({ status: "waiting_for_approval", transitions: ["wait_for_approval"] });
  });

  it("leaves the case deciding when the proposal runs on its own", async () => {
    const world = caseWorld({ lines: [owner, deepLine], openCase: {}, autoApprove: true });
    await world.say("moulder", { say: "I'll go and look.", propose: { action: "local.action.bounded-start-stop", seconds: 30 } });
    expect(world.entriesKept).toEqual([expect.objectContaining({ kind: "decision", decision: "act", actionId: "action-1", addresses: null })]);
    expect(world.caseRow).toMatchObject({ status: "deciding", transitions: [] });
  });

  it("records nothing about a case when there is none", async () => {
    const world = caseWorld({ lines: [owner, deepLine] });
    await world.say("moulder", { say: "I'll go and look.", propose: { action: "local.action.bounded-start-stop", seconds: 30 } });
    expect(world.entriesKept).toEqual([]);
    expect(world.messages.at(-1)).toMatchObject({ investigationId: null, request: null });
  });
});

describe("sharing a picture", () => {
  it("gives a second Mate and the Director what a shown picture showed, and the picture, labelled", async () => {
    const world = caseWorld({ lines: [owner, deepLine] });
    await world.run("mate_turn", { mateId: "moulder", wake: "director", chain: 1 });
    const shown = inputOf(world).shown!;
    expect(shown).toMatchObject({ messageId: "m2", by: "Deep Focus", label: "speculation", note: "A large dark animal by the rail." });
    expect(world.stills.read).toHaveBeenCalledWith("still:media-1");
    await world.run("director_turn", { afterMessageId: world.messages.at(-1)!.id, chain: 1 });
    expect(world.model.next.mock.calls[0]![0].shown).toMatchObject({ messageId: "m2", label: "speculation" });
  });

  it("labels a description with no label as interpretation", async () => {
    const world = caseWorld({ lines: [owner, { ...deepLine, request: { picture: "A dark shape." } }] });
    await world.run("mate_turn", { mateId: "moulder", wake: "director", chain: 1 });
    expect(inputOf(world).shown).toMatchObject({ label: "interpretation", note: "A dark shape." });
  });

  it("gives no picture when nothing was shown, and goes without one it cannot read", async () => {
    const none = caseWorld({ lines: [owner, { ...deepLine, mediaIds: [], request: null }] });
    await none.run("mate_turn", { mateId: "moulder", wake: "director", chain: 1 });
    expect(inputOf(none).shown).toBeUndefined();
    expect(none.stills.read).not.toHaveBeenCalled();
    const unreadable = caseWorld({ lines: [owner, deepLine] });
    unreadable.stills.read.mockRejectedValueOnce(new Error("gone"));
    await unreadable.run("mate_turn", { mateId: "moulder", wake: "director", chain: 1 });
    expect(inputOf(unreadable).shown).toBeUndefined();
  });

  it("keeps the label with the description in the message, and adds an evidence_shown entry when a case is open", async () => {
    const world = caseWorld({ lines: [owner], openCase: {} });
    await world.say("deep-focus", { say: "There.", showImage: true, picture: "A deer by the rail.", pictureLabel: "speculation" }, { observationId: "obs-motion", wake: "trigger", chain: 0 });
    expect(world.messages.at(-1)).toMatchObject({
      mediaIds: ["media-1"], investigationId: "case-1", request: { picture: "A deer by the rail.", pictureLabel: "speculation", case: { role: "shown" } },
    });
    expect(world.entriesKept).toEqual([expect.objectContaining({ kind: "evidence_shown", mateId: "deep-focus", mediaId: "media-1", messageId: world.messages.at(-1)!.id })]);
    expect(world.caseRow!.evidence).toContain("obs-motion");
  });

  it("Property 7: image bytes reach only the capturer, then only what was shown", async () => {
    await fc.assert(fc.asyncProperty(fc.array(fc.boolean(), { minLength: 1, maxLength: 5 }), async (shows) => {
      const world = caseWorld({ lines: [owner], observations: shows.map((_, index) => ({ ...motion, id: `obs-${index}`, mediaIds: [`media-${index}`] })) });
      let lastShown: string | null = null;
      for (const [index, show] of shows.entries()) {
        await world.say("deep-focus", { say: `Frame ${index}.`, showImage: show, picture: show ? "A frame." : null }, { observationId: `obs-${index}`, wake: "trigger", chain: 0 });
        if (show) lastShown = `media-${index}`;
        await world.run("mate_turn", { mateId: "moulder", wake: "director", chain: 1 });
        const given = inputOf(world);
        // Moulder's own Body sensed nothing, so it never has a picture of its own.
        expect(given.sensed).toBeUndefined();
        if (lastShown === null) expect(given.shown).toBeUndefined();
        else expect(new TextDecoder().decode(given.shown!.image)).toBe(`still:${lastShown}`);
      }
      // Every picture read was either the capturer's own, or one it had shown.
      const read = world.stills.read.mock.calls.map(([key]) => String(key));
      for (const key of read) expect(key).toMatch(/^still:media-\d$/u);
    }), { numRuns: 25 });
  });
});

// ── Ending a case ───────────────────────────────────────────────────────────

const caseLines = [
  owner,
  { ...deepLine, investigationId: "case-1" },
  { ...scullLine, investigationId: "case-1", request: { case: { id: "case-1", role: "challenge" } } },
];
const concluded = { outcome: "concluded" as const, reason: "Two frames show a deer.", answeredBy: ["obs-second"] };
const unresolved = { outcome: "unresolved" as const, reason: "We looked and could not tell.", stillUnknown: ["What it was."] };
const closing = (world: ReturnType<typeof caseWorld>, close: MateTurn["case"] extends infer C ? NonNullable<C>["close"] : never, mate = "moulder") =>
  world.say(mate, { say: "That is as far as it goes.", case: { close } });

describe("ending a case", () => {
  it("asks each participating Mate once, records the outcome, positions and decisions, and ends it Completed as Concluded", async () => {
    const world = caseWorld({ lines: caseLines, openCase: { entries: [challengeEntry] } });
    await closing(world, concluded);
    // Deep Focus and Scullery have lines in the case, and so does Moulder, who just closed it.
    expect(world.model.reflect.mock.calls.map(([input]) => input.mate.name).sort()).toEqual(["Deep Focus", "Moulder", "Scullery"]);
    expect(world.continuities.map((saved) => saved[1]).sort()).toEqual(["deep-focus", "moulder", "scullery"]);
    expect(world.archive).toHaveLength(1);
    const ended = world.archive[0]!;
    expect(ended).toMatchObject({ status: "completed", transitions: ["concluding", "memory_decisions", "complete"] });
    expect(ended.outcome).toMatchObject({ outcome: "concluded", reason: "Two frames show a deer.", stillUnknown: [] });
    expect(ended.outcome!.memoryDecisions).toHaveLength(3);
    expect(ended.outcome!.memoryDecisions).toContainEqual(expect.objectContaining({ name: "Scullery", kept: false, reason: "Nothing new for me." }));
    expect(ended.outcome!.positions).toContainEqual(expect.objectContaining({ name: "Scullery", lastLine: "That is a shadow.", holdsOpenChallenge: true }));
    expect(ended.entries.at(-1)).toMatchObject({ kind: "closed", outcome: "concluded", answeredBy: ["obs-second"], by: "Moulder" });
    expect(world.closed[0]).toMatchObject({ outcome: "concluded", reason: "Two frames show a deer." });
    expect(world.messages.at(-1)).toMatchObject({
      senderKind: "director", investigationId: "case-1", body: "Case concluded: Two frames show a deer.",
      request: { case: { id: "case-1", role: "ended", event: "ended", outcome: "concluded" } },
    });
  });

  it("ends Unresolved with what is still unknown and no forced agreement, still Completed", async () => {
    const world = caseWorld({ lines: caseLines, openCase: { entries: [challengeEntry] } });
    await closing(world, unresolved);
    const ended = world.archive[0]!;
    expect(ended.status).toBe("completed");
    expect(ended.outcome).toMatchObject({ outcome: "unresolved", stillUnknown: ["What it was."] });
    expect(world.closed[0]).toMatchObject({ outcome: "unresolved", stillUnknown: ["What it was."] });
    expect(world.messages.at(-1)!.body).toBe("Case unresolved: We looked and could not tell.");
  });

  it("keeps nothing for a Mate whose reflection fails, says why, and still ends the case", async () => {
    const world = caseWorld({ lines: caseLines, openCase: {}, failReflectionFor: ["Scullery"] });
    await closing(world, concluded);
    expect(world.archive[0]!.status).toBe("completed");
    expect(world.archive[0]!.outcome!.memoryDecisions).toContainEqual(expect.objectContaining({ name: "Scullery", kept: false, failed: true, reason: expect.stringContaining("the reflection timed out") }));
    expect(world.continuities.map((saved) => saved[1])).not.toContain("scullery");
  });

  it("saves what a Mate decides to keep through the same merge a wrap-up uses", async () => {
    const world = caseWorld({
      lines: caseLines, openCase: {},
      reflect: async (input) => ({
        beliefs: [], goals: [], feelings: [],
        decision: input.mate.name === "Deep Focus"
          ? { reason: "It was seen again.", sameAs: null, people: [], keep: { account: "A deer was at the east rail.", take: "I logged it.", importance: 4, about: ["Deck cam"], sources: [{ kind: "told_by_mate", ids: ["m3"] }] } }
          : { reason: "Nothing new for me.", sameAs: null, keep: null, people: [] },
      }),
    });
    await closing(world, concluded);
    const saved = world.continuities.find((entry) => entry[1] === "deep-focus")![2] as { memories?: unknown[] };
    expect(saved.memories).toHaveLength(1);
    expect(world.archive[0]!.outcome!.memoryDecisions).toContainEqual(expect.objectContaining({ name: "Deep Focus", kept: true, account: "A deer was at the east rail.", importance: 4 }));
  });

  it("lets the Director end the case, and asks for no reflection when nobody spoke in it", async () => {
    const world = caseWorld({ lines: [owner], openCase: {} });
    world.model.next.mockResolvedValueOnce({ mateId: null, request: null, case: { close: unresolved } });
    await world.run("director_turn", { afterMessageId: "m1", chain: 1 });
    expect(world.model.reflect).not.toHaveBeenCalled();
    expect(world.archive[0]).toMatchObject({ status: "completed", outcome: { outcome: "unresolved", memoryDecisions: [] } });
  });

  it("ends Incomplete with no Memory_Decisions", async () => {
    const world = caseWorld({ lines: caseLines, openCase: {} });
    const hook = channelWorkFailureHook({ runner: world.runner, now: world.now });
    await hook({ id: "j", organizationId: "org", environmentId: ENV, kind: "mate_turn", payload: {}, attempts: 3, agentPrincipalId: "agent" }, as, "the model timed out", "failed");
    expect(world.model.reflect).not.toHaveBeenCalled();
    expect(world.archive[0]).toMatchObject({ status: "incomplete", completionReason: "mate_turn failed after 3 attempts: the model timed out" });
    expect(world.archive[0]!.outcome).toMatchObject({ outcome: "incomplete", memoryDecisions: [] });
    expect(world.closed[0]).toMatchObject({ outcome: "incomplete" });
    expect(world.messages.at(-1)).toMatchObject({ senderKind: "director", body: expect.stringContaining("Case incomplete: mate_turn failed after 3 attempts") });
  });

  it("will not end a case whose action is about to run, and says so", async () => {
    const world = caseWorld({ lines: caseLines, openCase: { status: "command_ready" } });
    await closing(world, concluded);
    expect(world.caseRow).not.toBeNull();
    expect(world.messages.at(-1)).toMatchObject({ senderKind: "director", body: expect.stringContaining("can end once the action") });
  });
});

describe("Property 9: a job that fails past the Retry_Bound ends the open case Incomplete, and no sooner", () => {
  it("writes each failed attempt into the retry state and ends the case only when the job fails for good", async () => {
    await fc.assert(fc.asyncProperty(fc.integer({ min: 1, max: 6 }), async (attempts) => {
      const world = caseWorld({ lines: caseLines, openCase: {} });
      const hook = channelWorkFailureHook({ runner: world.runner, now: world.now });
      for (let attempt = 1; attempt <= attempts; attempt += 1) {
        const outcome = attempt >= 3 ? "failed" : "pending";
        if (world.caseRow === null) break;
        await hook({ id: "j", organizationId: "org", environmentId: ENV, kind: "director_turn", payload: {}, attempts: attempt, agentPrincipalId: "agent" }, as, `error ${attempt}`, outcome);
        if (attempt < 3) {
          expect(world.caseRow).not.toBeNull();
          expect(world.caseRow!.retry).toMatchObject({ step: "director_turn", attempts: attempt, lastError: `error ${attempt}` });
        }
      }
      if (attempts < 3) expect(world.archive).toHaveLength(0);
      else expect(world.archive[0]).toMatchObject({ status: "incomplete" });
    }), { numRuns: 12 });
  });

  it("ignores jobs that are not the Channel's, and Worlds with no open case", async () => {
    const world = caseWorld({ lines: caseLines, openCase: {} });
    const hook = channelWorkFailureHook({ runner: world.runner, now: world.now });
    await hook({ id: "j", organizationId: "org", environmentId: ENV, kind: "observation", payload: {}, attempts: 3, agentPrincipalId: "agent" }, as, "x", "failed");
    expect(world.caseRow).not.toBeNull();
    const none = caseWorld({ lines: [owner] });
    await channelWorkFailureHook({ runner: none.runner })({ id: "j", organizationId: "org", environmentId: ENV, kind: "mate_turn", payload: {}, attempts: 3, agentPrincipalId: "agent" }, as, "x", "failed");
    expect(none.messages).toHaveLength(1);
  });
});

describe("settling cases on the Heartbeat", () => {
  const HOURS = 3_600_000;

  it("ends a case with no new link for the idle limit Unresolved, not Incomplete, naming what would settle each challenge", async () => {
    const world = caseWorld({ lines: [owner, deepLine], openCase: { entries: [challengeEntry], startedAt: new Date(TIME0 - 2 * HOURS).toISOString() } });
    world.wait(25 * HOURS);
    await world.run("heartbeat", {});
    expect(world.archive).toHaveLength(1);
    expect(world.archive[0]).toMatchObject({ status: "completed" });
    expect(world.archive[0]!.outcome).toMatchObject({ outcome: "unresolved", reason: expect.stringContaining("went quiet") });
    expect(world.archive[0]!.outcome!.stillUnknown).toEqual(["What is at the east rail?", expect.stringContaining("A second frame.")]);
  });

  it("leaves a case alone that was linked to inside the idle limit", async () => {
    const world = caseWorld({ lines: [owner, { ...deepLine, investigationId: "case-1" }], openCase: {} });
    world.wait(2 * HOURS);
    await world.run("heartbeat", {});
    expect(world.caseRow).not.toBeNull();
  });

  const waiting = (action: Record<string, unknown>, later: Record<string, unknown>[] = []) => caseWorld({
    lines: [owner, deepLine],
    openCase: { status: "waiting_for_approval", entries: [{ kind: "decision", decision: "act", by: "Moulder", actionId: "action-9", reason: "Go and look." }, ...later] },
    actions: [{ id: "action-9", providerId: "p-roomba", capability: "local.action.bounded-start-stop", approvalStatus: "pending", commandStatus: "not_claimed", outcome: null, finishedAt: null, blockedReason: null, createdAt: "2026-11-17T03:00:00.000Z", ...action }],
  });

  it("ends a waiting case whose action was rejected: Incomplete with the reason when nobody decided, Concluded or Unresolved when they did", async () => {
    const plain = waiting({ approvalStatus: "rejected" });
    plain.wait(40 * 60_000);
    await plain.run("heartbeat", {});
    expect(plain.archive[0]).toMatchObject({ status: "incomplete", completionReason: "The action was rejected, so it did not run." });
    const nothing = waiting({ approvalStatus: "expired" }, [{ kind: "decision", decision: "no_change", by: "Scullery", reason: "It was a deer." }]);
    nothing.wait(40 * 60_000);
    await nothing.run("heartbeat", {});
    expect(nothing.archive[0]!.outcome).toMatchObject({ outcome: "concluded", reason: "The action was expired, so it did not run. It was a deer." });
    const watching = waiting({ approvalStatus: "rejected" }, [{ kind: "decision", decision: "watch", by: "Scullery", reason: "Wait." }]);
    watching.wait(40 * 60_000);
    await watching.run("heartbeat", {});
    expect(watching.archive[0]!.outcome).toMatchObject({ outcome: "unresolved", stillUnknown: ["What is at the east rail?"] });
  });

  it("keeps a case open for the post-action look when its action ran, and does nothing while it still waits", async () => {
    const still = waiting({});
    still.wait(40 * 60_000);
    await still.run("heartbeat", {});
    expect(still.caseRow).toMatchObject({ status: "waiting_for_approval", transitions: [] });
    const ran = waiting({ approvalStatus: "approved", commandStatus: "sent", outcome: "successful", finishedAt: "2026-11-17T03:10:00.000Z" });
    ran.wait(40 * 60_000);
    await ran.run("heartbeat", {});
    expect(ran.caseRow).toMatchObject({ status: "observing", transitions: ["command_ready", "observing"] });
    expect(ran.caseRow!.entries.at(-1)).toMatchObject({ kind: "action_result", actionId: "action-9", outcome: "successful" });
  });

  it("gives the Director the open case in its review, and an uneventful heartbeat still posts nothing", async () => {
    const world = caseWorld({ lines: [owner, { ...deepLine, investigationId: "case-1" }], openCase: { entries: [challengeEntry] } });
    world.wait(10 * 60_000);
    const before = world.messages.length;
    await world.run("heartbeat", {});
    expect(world.model.heartbeat.mock.calls[0]![0].case?.openChallenges).toHaveLength(1);
    expect(world.messages).toHaveLength(before);
    expect(world.queued.filter((job) => job.kind === "mate_turn")).toEqual([]);
  });
});

describe("telling a Mate that nothing new has reached the case", () => {
  const mine = { ...scullLine, investigationId: "case-1", observationIds: ["obs-motion"] };

  it("says so when only Mate lines that cite nothing new follow the Mate's own last line in the case", async () => {
    const world = caseWorld({ lines: [owner, mine, { ...deepLine, mediaIds: [], request: null, observationIds: ["obs-motion"] }], openCase: {} });
    await world.run("mate_turn", { mateId: "scullery", wake: "director", chain: 2 });
    expect(inputOf(world).case).toMatchObject({ id: "case-1", question: "What is at the east rail?", nothingNew: true });
  });

  it("does not say it after a member's line, a new Observation, or a shown picture, nor to a Mate with no line in the case", async () => {
    const withMember = caseWorld({ lines: [owner, mine, { senderKind: "member", senderLabel: "Owner", senderUserId: "u1", body: "Any news?" }], openCase: {} });
    await withMember.run("mate_turn", { mateId: "scullery", wake: "director", chain: 2 });
    expect(inputOf(withMember).case).not.toHaveProperty("nothingNew");
    const withObservation = caseWorld({ lines: [owner, mine, { ...deepLine, mediaIds: [], request: null, observationIds: ["obs-second"] }], openCase: {} });
    await withObservation.run("mate_turn", { mateId: "scullery", wake: "director", chain: 2 });
    expect(inputOf(withObservation).case).not.toHaveProperty("nothingNew");
    const withPicture = caseWorld({ lines: [owner, mine, { ...deepLine, observationIds: ["obs-motion"] }], openCase: {} });
    await withPicture.run("mate_turn", { mateId: "scullery", wake: "director", chain: 2 });
    expect(inputOf(withPicture).case).not.toHaveProperty("nothingNew");
    const noLine = caseWorld({ lines: [owner, mine], openCase: {} });
    await noLine.run("mate_turn", { mateId: "moulder", wake: "director", chain: 2 });
    expect(inputOf(noLine).case).not.toHaveProperty("nothingNew");
  });

  it("does not say it when the Mate's own sensed Observation is new to the case, and keeps the question either way", async () => {
    const world = caseWorld({ lines: [owner, { ...deepLine, investigationId: "case-1", senderMateId: "deep-focus", mediaIds: [], request: null }], openCase: {}, observations: [{ ...second, providerId: "p-cam" }] });
    await world.run("mate_turn", { mateId: "deep-focus", wake: "trigger", chain: 0, observationId: "obs-second" });
    expect(inputOf(world).case).toMatchObject({ question: "What is at the east rail?" });
    expect(inputOf(world).case).not.toHaveProperty("nothingNew");
  });

  it("tells the Director the case's question but not the Mate-only note", async () => {
    const world = caseWorld({ lines: [owner, mine], openCase: {} });
    await world.run("director_turn", { afterMessageId: "m2", chain: 1 });
    expect(world.model.next.mock.calls[0]![0].case).toMatchObject({ question: "What is at the east rail?" });
    expect(world.model.next.mock.calls[0]![0].case).not.toHaveProperty("nothingNew");
  });
});

describe("closing as unresolved with a best guess, and reopening a closed question", () => {
  it("keeps the best guess as the closer's position and never as the result", async () => {
    const world = caseWorld({ lines: caseLines, openCase: {} });
    await closing(world, { outcome: "unresolved", reason: "We only have a guess.", stillUnknown: ["What it was."], bestGuess: "A small animal, probably." });
    const ended = world.archive[0]!;
    expect(ended.outcome).toMatchObject({ outcome: "unresolved", stillUnknown: ["What it was."] });
    expect(ended.outcome!.positions).toContainEqual(expect.objectContaining({ name: "Moulder", bestGuess: "A small animal, probably." }));
    expect(world.closed[0]).toMatchObject({ outcome: "unresolved" });
    expect(world.messages.at(-1)!.body).toBe("Case unresolved: We only have a guess.");
  });

  it("gives a Director's best guess its own position, since the Director has no line in the case", async () => {
    const world = caseWorld({ lines: [owner], openCase: {} });
    world.model.next.mockResolvedValueOnce({ mateId: null, request: null, case: { close: { outcome: "unresolved", reason: "A guess only.", stillUnknown: ["What it was."], bestGuess: "A shadow." } } });
    await world.run("director_turn", { afterMessageId: "m1", chain: 1 });
    expect(world.archive[0]!.outcome!.positions).toContainEqual(expect.objectContaining({ name: "Director", bestGuess: "A shadow." }));
  });

  it("shows the next turns the closed question and how it ended, and lets a new reading reopen it with the new Observation as grounds", async () => {
    const closed = [{ investigationId: "old-case", question: "What is at the east rail?", outcome: "unresolved" as const, reason: "Only a guess.", stillUnknown: ["What it was."], endedAt: "2026-11-17T02:50:00.000Z", recordIds: ["obs-motion"] }];
    const world = caseWorld({ lines: [owner, deepLine], closed, observations: [{ ...second, providerId: "p-cam" }] });
    await world.say("deep-focus", { say: "A canvas chair cover, not an animal.", case: { open: { question: "What is at the east rail?", grounds: ["obs-second"], reopens: "old-case" } } },
      { observationId: "obs-second", wake: "trigger", chain: 0 });
    expect(inputOf(world).endedCases).toEqual([expect.objectContaining({ id: "old-case", question: "What is at the east rail?", outcome: "unresolved" })]);
    expect(world.opened[0]).toMatchObject({ reopens: "old-case", question: "What is at the east rail?" });
  });
});
