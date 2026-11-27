import { BedrockChannelModel, checkSources, labelAccount, THINK_SYSTEM, mateSystem } from "@dead-reckoning/application";
import type { ChannelModel, MateThought, MateTurn, MateTurnInput, ThoughtInput } from "@dead-reckoning/application";
import type { ChannelMate, ChannelMessageRecord, ClaimedWork, TenantRepositories, TenantTransactionRunner } from "@dead-reckoning/postgres";
import { describe, expect, it, vi } from "vitest";

import { channelWorkHandlers, postMemberMessage } from "./channel-work.js";

// A made-up World: two Mates with no Body, and one member.
const ENV = "9e000000-0000-4000-8000-000000000001";
const MEMBER = "9e000000-0000-4000-8000-000000000002";
const PICTURE = "9e000000-0000-4000-8000-000000000003";
const as = (operation: string) => ({ principalId: "agent", principalType: "background_agent" as const, organizationId: "org", environmentIds: [ENV], operation });
const crew: ChannelMate[] = [
  { id: "mate-pip", name: "Pip", profile: { identitySummary: "Curious about small things." }, continuity: {}, version: 1, body: null },
  { id: "mate-quill", name: "Quill", profile: { identitySummary: "Doubts everything." }, continuity: {}, version: 1, body: null },
];
const PHOTO = new Uint8Array([0xff, 0xd8, 0x42]);

function memberLine(sequence: number, body: string, mediaIds: string[] = []): ChannelMessageRecord {
  return {
    id: `line-${sequence}`, sequence, senderKind: "member", senderMateId: null, senderUserId: MEMBER, senderLabel: "Sam", addresseeMateIds: [],
    wakeReason: "member", body, observationIds: [], mediaIds, createdAt: new Date(Date.UTC(2026, 10, 21, 9, sequence)).toISOString(),
  };
}

function harness(lines: ChannelMessageRecord[]) {
  const posted: Record<string, unknown>[] = [];
  const queued: Record<string, unknown>[] = [];
  const thoughts: Record<string, unknown>[] = [];
  const repositories = {
    channel: {
      direction: async () => ({ name: "Porch", description: "A porch with a lamp.", scenario: "", heartbeatMinutes: null, timeZone: "UTC" }),
      crew: async () => crew,
      recent: async () => lines,
      summary: async () => null,
      worldFacts: async () => [],
      worldDecisions: async () => [],
      addWorldDecision: async () => [],
      supersedWorldDecision: async () => true,
      retireWorldDecision: async () => true,
      observation: async () => null,
      stillKey: async (_env: string, mediaIds: readonly string[]) => (mediaIds.includes(PICTURE) ? `org/x/env/y/stills/${PICTURE}.jpg` : null),
      thoughtsAbout: async (_env: string, perceptionId: string) => thoughts.filter((thought) => thought.perceptionId === perceptionId),
      thoughtsInMoment: async (_env: string, momentId: string) => thoughts.filter((thought) => thought.momentId === momentId),
      recordThought: async (thought: Record<string, unknown>) => { thoughts.push({ ...thought, spoke: false }); return true; },
      markThoughtSpoke: async (_env: string, mateId: string, perceptionId: string) => {
        const held = thoughts.find((thought) => thought.mateId === mateId && thought.perceptionId === perceptionId);
        if (held !== undefined) held.spoke = true;
        return held !== undefined;
      },
      lastSaidBy: async () => null,
      memberMessageContext: async () => ({ addresseeMateIds: [], previous: null }),
      readingsBetween: async () => [],
      post: async (message: Record<string, unknown>) => {
        posted.push(message);
        return { id: `posted-${posted.length}`, sequence: 100 + posted.length, createdAt: "2026-11-21T09:30:00.000Z", addresseeMateIds: [],
          observationIds: [], mediaIds: [], senderMateId: null, ...message };
      },
    },
    deviceActions: { latest: async () => [] },
    pendingWork: { enqueue: async (work: Record<string, unknown>) => { queued.push(work); return `job-${queued.length}`; } },
    events: { insertTurnInputRecord: async () => undefined, insertModelUsageRecord: async () => undefined },
  } as unknown as TenantRepositories;
  const runner: TenantTransactionRunner = { run: async (_context, operation) => operation(repositories) };
  const model = {
    think: vi.fn<(input: ThoughtInput) => Promise<MateThought | null>>(async () =>
      ({ urgeStep: "nothing", urge: 0, importance: 2, reason: "Nothing to add.", text: "A moth.", cites: [] })),
    speak: vi.fn<(input: MateTurnInput) => Promise<MateTurn>>(async () =>
      ({ say: "Sam showed us a moth, if I read it right.", addressMateIds: [], showImage: false, picture: null, propose: null })),
  } as unknown as ChannelModel & { think: ReturnType<typeof vi.fn>; speak: ReturnType<typeof vi.fn> };
  const stills = { read: vi.fn(async () => PHOTO) };
  const handlers = channelWorkHandlers({ runner, model, stills, log: () => undefined });
  const perceive = (line: ChannelMessageRecord) => handlers.perceive!({
    id: "job", organizationId: "org", environmentId: ENV, kind: "perceive", attempts: 1, agentPrincipalId: "agent",
    payload: {
      perception: { id: line.id, kind: "told", source: line.senderLabel, summary: line.body || "Sam showed a picture", at: line.createdAt, from: "member" },
      receiverMateIds: crew.map((mate) => mate.id), momentId: "moment-1", mateLines: 0,
    },
  } as ClaimedWork, as);
  return { repositories, model, stills, posted, queued, perceive };
}

const thinkCalls = (model: { think: { mock: { calls: unknown[][] } } }) => model.think.mock.calls.map((call) => call[0] as ThoughtInput);

describe("the Mates perceive a member's picture", () => {
  it("gives the picture to every Mate that thinks about the line, saying who showed it", async () => {
    const line = memberLine(5, "Look what was on the window.", [PICTURE]);
    const { model, stills, perceive } = harness([memberLine(4, "Morning."), line]);
    await perceive(line);
    expect(stills.read).toHaveBeenCalledWith(`org/x/env/y/stills/${PICTURE}.jpg`);
    const given = thinkCalls(model);
    expect(given.map((input) => input.mate.name).sort()).toEqual(["Pip", "Quill"]);
    for (const input of given) {
      expect(input.perception).toMatchObject({ kind: "told", source: "Sam", summary: "Look what was on the window.", shownBy: "Sam" });
      expect(input.perception.image).toEqual(PHOTO);
    }
  });

  it("gives a picture with no words as \"<name> showed a picture\", and it wakes the Mates like any member's line", async () => {
    const { repositories, queued } = harness([]);
    const message = await postMemberMessage(repositories, { environmentId: ENV, userId: MEMBER, label: "Sam", text: "", mentionedMateIds: [], mediaIds: [PICTURE] });
    expect(message).toMatchObject({ body: "", mediaIds: [PICTURE], wakeReason: "member" });
    expect(queued).toEqual([expect.objectContaining({
      kind: "perceive",
      payload: expect.objectContaining({
        receiverMateIds: ["mate-pip", "mate-quill"],
        perception: expect.objectContaining({ kind: "told", source: "Sam", summary: "Sam showed a picture", from: "member" }),
      }),
    })]);

    const line = memberLine(6, "", [PICTURE]);
    const scene = harness([line]);
    await scene.perceive(line);
    for (const input of thinkCalls(scene.model)) {
      expect(input.perception).toMatchObject({ shownBy: "Sam" });
      // The line itself, among the recent ones, says the same.
      expect(input.recent.find((item) => item.id === line.id)?.text).toBe("Sam showed a picture");
    }
  });

  it("does not give the picture again with a later line", async () => {
    const shown = memberLine(5, "Look.", [PICTURE]);
    const later = memberLine(6, "Well?");
    const { model, stills, perceive } = harness([shown, later]);
    await perceive(later);
    expect(stills.read).not.toHaveBeenCalled();
    for (const input of thinkCalls(model)) {
      expect(input.perception).not.toHaveProperty("image");
      expect(input.perception).not.toHaveProperty("shownBy");
    }
  });

  it("gives the Mate that speaks the picture too, as shown by the member, and never posts it as the Mate's own", async () => {
    const line = memberLine(5, "Pip, what is this?", [PICTURE]);
    const { model, posted, perceive } = harness([line]);
    model.think.mockImplementation(async (input: ThoughtInput) => (input.mate.name === "Pip"
      ? { urgeStep: "new_and_matters_now", urge: 1, importance: 4, reason: "I was asked.", text: "A moth, I think.", cites: [line.id] }
      : { urgeStep: "nothing", urge: 0, importance: 1, reason: "Not mine.", text: "Hm.", cites: [] }));
    await perceive(line);
    const turn = model.speak.mock.calls[0]![0] as MateTurnInput;
    expect(turn.mate.name).toBe("Pip");
    expect(turn.shown).toEqual({ by: "Sam", image: PHOTO });
    expect(turn).not.toHaveProperty("sensed");
    expect(posted[0]).toMatchObject({ senderKind: "mate", senderLabel: "Pip", mediaIds: [] });
    expect(posted[0]).not.toHaveProperty("request.picture");
  });

  it("sends the speaking model who showed the picture, and the picture after the data", async () => {
    const send = vi.fn(async () => ({ output: { message: { content: [{ text: JSON.stringify({
      say: "Sam showed us a moth.", addressMateIds: [], showImage: true, picture: "A moth.", propose: null,
    }) }] } }, stopReason: "end_turn" }));
    const model = new BedrockChannelModel({ region: "us-east-1", mateModelId: "mate", directorModelId: "director", client: { send } });
    const turn = await model.speak({
      world: { name: "Porch", description: "" }, scenario: "", situation: "", facts: [], crew: [], recent: [], wake: "member", actsOnItsOwn: false,
      mate: { id: "mate-pip", name: "Pip", identitySummary: "", body: null, senses: [], actions: [], traits: [], recurringConcerns: [], establishedFacts: [],
        latestReports: [], beliefs: [], goals: [], feelings: [], memories: [] } as unknown as MateTurnInput["mate"],
      shown: { by: "Sam", image: PHOTO },
    });
    const blocks = (send.mock.calls[0] as unknown as [{ input: { messages: { content: { text?: string; image?: { source: { bytes: Uint8Array } } }[] }[] } }])[0]
      .input.messages[0]!.content;
    expect(JSON.parse(blocks[0]!.text!)).toMatchObject({ shown: { by: "Sam" }, task: "take_your_turn" });
    expect(JSON.parse(blocks[0]!.text!).shown).not.toHaveProperty("image");
    expect(blocks[1]!.image!.source.bytes).toEqual(PHOTO);
    // A picture someone else showed is never shown again as the Mate's own.
    expect(turn).toMatchObject({ showImage: false, picture: null });
  });

  it("tells the Mates a shown picture is not something they sensed, and its contents are their reading", () => {
    for (const text of [THINK_SYSTEM, mateSystem({ senses: [], actions: [] })]) {
      expect(text).toContain("A picture given with perception.shownBy, or with shown when you speak, is one that perception.shownBy (or shown.by) showed the channel: you did not sense it and no device took it for you.");
      expect(text).toContain("say what it shows as your reading of it, not as fact");
    }
  });

  it("keeps a memory of the picture as told by the member, citing its line, and drops a claim that it was sensed", () => {
    const line = memberLine(5, "", [PICTURE]);
    // The Exchange as the wrap-up builds it for a Mate: the member's line, and no Observation behind the picture.
    const exchange = { observations: [], lines: [{ id: line.id, speakerKind: "member" as const, own: false, memberUserId: MEMBER, speaker: "Sam" }] };
    const checked = checkSources([{ kind: "sensed", ids: [line.id, PICTURE] }, { kind: "told_by_member", ids: [line.id] }], exchange);
    expect(checked.sources).toEqual([{ kind: "told_by_member", messageId: line.id }]);
    expect(checked.changes).toBe(2);
    expect(labelAccount(checked.sources).label).toBe("character_interpretation");
    // Claimed only as sensed, it is never kept as sensed.
    const onlySensed = checkSources([{ kind: "sensed", ids: [line.id] }], exchange);
    expect(onlySensed.sources.some((source) => source.kind === "sensed")).toBe(false);
  });
});
