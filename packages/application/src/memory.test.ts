import { describe, expect, it } from "vitest";

import fc from "fast-check";

import {
  checkFactSources, checkPeople, checkSources, continuityForSave, isRetired, labelAccount, mergeDecision, recall, upgradeContinuity, withKinds, type CheckedDecision, type ExchangeRecords, type RecallTurn,
} from "./memory.js";

const NOW = new Date("2026-11-17T00:00:00.000Z");
const day = 24 * 60 * 60 * 1000;
const old = (id: string, createdAt = "2026-11-01T00:00:00.000Z", extra: Record<string, unknown> = {}) => ({
  id, title: id, createdAt,
  recollection: [{ text: `about ${id}`, label: "fact", citations: [{ kind: "factual_record", factualRecordId: `obs-${id}` }] }],
  ...extra,
});

describe("upgradeContinuity", () => {
  it("gives an old memory importance 2 and one concluded Source built from its citations, keeping the rest", () => {
    const result = upgradeContinuity({ memories: [old("a")], beliefs: [], goals: [{ id: "g" }] });
    expect(result.memories).toEqual([{
      ...old("a"),
      importance: 2,
      sources: [{ kind: "concluded", from: { observationIds: ["obs-a"], messageIds: [] } }],
      about: [],
      from: "2026-11-01T00:00:00.000Z",
      to: "2026-11-01T00:00:00.000Z",
    }]);
    expect(result.goals).toEqual([{ id: "g" }]);
  });

  it("gives an old belief Sources from its citations and no formed-from memories", () => {
    const belief = { id: "b", summary: "s", disposition: "supported", reason: "r", citations: [{ kind: "factual_record", factualRecordId: "o1" }] };
    expect((upgradeContinuity({ beliefs: [belief] }).beliefs as unknown[])[0]).toEqual({
      ...belief, sources: [{ kind: "concluded", from: { observationIds: ["o1"], messageIds: [] } }], formedFrom: [],
    });
  });

  it("is idempotent and leaves a grounded memory alone", () => {
    const once = upgradeContinuity({ memories: [old("a")], beliefs: [] });
    expect(upgradeContinuity(once)).toEqual(once);
    const grounded = { ...old("g"), importance: 5, sources: [{ kind: "sensed", observationId: "o" }], about: ["cam"], from: "x", to: "y" };
    expect(upgradeContinuity({ memories: [grounded] }).memories).toEqual([grounded]);
  });

  it("copes with continuity that has no memories or beliefs", () => {
    expect(upgradeContinuity({})).toEqual({ memories: [], beliefs: [] });
  });
});

describe("continuityForSave", () => {
  it("keeps more than the old 30 memories", () => {
    const memories = Array.from({ length: 60 }, (_, i) => old(`m${i}`));
    const saved = continuityForSave({ memories, beliefs: [] }, NOW);
    expect((saved.memories as unknown[]).filter((m) => !isRetired(m))).toHaveLength(60);
  });

  it("drops retired entries older than 30 days and keeps newer ones", () => {
    const retired = (at: string) => ({ at, reason: "merged" });
    const saved = continuityForSave({
      memories: [
        old("gone", undefined, { retired: retired(new Date(NOW.getTime() - 31 * day).toISOString()) }),
        old("recent", undefined, { retired: retired(new Date(NOW.getTime() - 29 * day).toISOString()) }),
        old("active"),
      ],
      beliefs: [{ id: "b", retired: { at: new Date(NOW.getTime() - 40 * day).toISOString(), reason: "contradicted" } }],
    }, NOW);
    expect((saved.memories as { id: string }[]).map((m) => m.id)).toEqual(["recent", "active"]);
    expect(saved.beliefs).toEqual([]);
  });
});


const exchange: ExchangeRecords = {
  observations: [{ id: "own-obs", own: true }, { id: "other-obs", own: false }],
  lines: [
    { id: "mate-line", speakerKind: "mate", own: false },
    { id: "my-line", speakerKind: "mate", own: true },
    { id: "member-line", speakerKind: "member", own: false },
    { id: "card-line", speakerKind: "card", own: false },
  ],
};

describe("checkSources", () => {
  it("keeps a sensed Source only for an Observation from the Mate's own Body in the Exchange", () => {
    const { sources, changes } = checkSources([{ kind: "sensed", ids: ["own-obs", "other-obs", "made-up"] }], exchange);
    expect(sources).toEqual([{ kind: "sensed", observationId: "own-obs" }]);
    expect(changes).toBe(2);
  });

  it("keeps told_by_mate only for another Mate's line and told_by_member only for a member's", () => {
    const { sources } = checkSources([
      { kind: "told_by_mate", ids: ["mate-line", "my-line", "member-line", "card-line"] },
      { kind: "told_by_member", ids: ["member-line", "mate-line"] },
    ], exchange);
    expect(sources).toEqual([{ kind: "told_by_mate", messageId: "mate-line" }, { kind: "told_by_member", messageId: "member-line" }]);
  });

  it("keeps a concluded Source to ids the Exchange holds and never turns it into another kind", () => {
    const { sources } = checkSources([{ kind: "concluded", ids: ["other-obs", "member-line", "nowhere"] }], exchange);
    expect(sources).toEqual([{ kind: "concluded", from: { observationIds: ["other-obs"], messageIds: ["member-line"] } }]);
  });

  it("falls back to one concluded Source citing the Exchange when nothing valid is left", () => {
    const { sources, changes } = checkSources([{ kind: "sensed", ids: ["other-obs"] }], exchange);
    expect(sources).toHaveLength(1);
    expect(sources[0]).toMatchObject({ kind: "concluded", from: { observationIds: ["own-obs", "other-obs"] } });
    expect(changes).toBe(2);
    expect(checkSources([], exchange).sources[0]?.kind).toBe("concluded");
  });
});

describe("labelAccount", () => {
  it("labels fact only when every Source is sensed", () => {
    expect(labelAccount([{ kind: "sensed", observationId: "o" }]).label).toBe("fact");
    expect(labelAccount([{ kind: "sensed", observationId: "o" }]).citations).toEqual([{ kind: "factual_record", factualRecordId: "o" }]);
    expect(labelAccount([{ kind: "sensed", observationId: "o" }, { kind: "told_by_mate", messageId: "m" }]).label).toBe("character_interpretation");
    expect(labelAccount([{ kind: "told_by_member", messageId: "m" }]).label).toBe("character_interpretation");
    expect(labelAccount([{ kind: "sensed", observationId: "o" }, { kind: "concluded", from: { observationIds: [], messageIds: [] } }]).label).toBe("speculation");
  });
});

describe("mergeDecision", () => {
  const context = {
    organizationId: "o", environmentId: "e", at: "2026-11-17T01:00:00.000Z", from: "2026-11-17T00:00:00.000Z", to: "2026-11-17T00:30:00.000Z",
    exchangeThrough: 12, newId: (() => { let n = 0; return () => `id-${++n}`; })(),
  };
  const keep = { account: "A figure stood at the shelf.", take: "Again.", importance: 4 as const, about: ["shelf"], sources: [{ kind: "sensed" as const, observationId: "o1" }] };

  it("adds a Memory with Account, Take, Importance and time, and records the decision with its reason", () => {
    const { continuity, kept } = mergeDecision({ memories: [] }, { reason: "New.", sameAs: null, keep }, context);
    const [memory] = continuity.memories as Record<string, unknown>[];
    expect(kept).toBe(memory?.id);
    expect(memory).toMatchObject({ importance: 4, from: context.from, to: context.to, about: ["shelf"] });
    expect(memory?.recollection).toEqual([
      { text: keep.account, label: "fact", citations: [{ kind: "factual_record", factualRecordId: "o1" }] },
      { text: "Again.", label: "character_interpretation", citations: [{ kind: "factual_record", factualRecordId: "o1" }] },
    ]);
    expect(continuity.decisions).toEqual([expect.objectContaining({ exchangeThrough: 12, kept, reason: "New." })]);
  });

  it("records a decision with its reason when nothing is kept, and changes no Memory", () => {
    const { continuity, kept } = mergeDecision({ memories: [{ id: "a" }] }, { reason: "Nothing new for it.", sameAs: null, keep: null }, context);
    expect(kept).toBeNull();
    expect((continuity.memories as unknown[]).length).toBe(1);
    expect(continuity.decisions).toEqual([expect.objectContaining({ kept: null, reason: "Nothing new for it." })]);
  });

  it("updates the span, Importance and Sources of a held Memory instead of adding a second one", () => {
    const held = { id: "held", title: "t", createdAt: "2026-11-16T00:00:00.000Z", recollection: [], sources: [{ kind: "concluded", from: { observationIds: [], messageIds: [] } }],
      importance: 5, about: ["x"], from: "2026-11-16T00:00:00.000Z", to: "2026-11-16T01:00:00.000Z" };
    const { continuity, kept } = mergeDecision({ memories: [held] }, { reason: "Same.", sameAs: "held", keep }, context);
    expect(kept).toBe("held");
    expect(continuity.memories).toEqual([expect.objectContaining({
      id: "held", importance: 5, from: "2026-11-16T00:00:00.000Z", to: context.to, about: ["x", "shelf"],
      sources: [held.sources[0], keep.sources[0]],
    })]);
  });

  it("ignores a sameAs that is not an active Memory, and keeps at most 100 decisions", () => {
    const retired = { id: "r", retired: { at: "2026-11-16T00:00:00.000Z", reason: "merged" } };
    const decision: CheckedDecision = { reason: "r", sameAs: "r", keep };
    const first = mergeDecision({ memories: [retired], decisions: Array.from({ length: 100 }, (_, i) => ({ id: `d${i}` })) }, decision, context);
    expect((first.continuity.memories as unknown[]).length).toBe(2);
    expect((first.continuity.decisions as unknown[]).length).toBe(100);
  });
});


describe("memory decisions (properties)", () => {
  const ids = fc.constantFrom("own-obs", "other-obs", "mate-line", "my-line", "member-line", "card-line", "made-up");
  const claim = fc.record({ kind: fc.constantFrom("sensed", "told_by_mate", "told_by_member", "concluded"), ids: fc.array(ids, { maxLength: 5 }) });

  it("checkSources never yields a sensed Source for an Observation that is not from the Mate's Body in the Exchange", () => {
    fc.assert(fc.property(fc.array(claim, { maxLength: 4 }), (claims) => {
      const { sources } = checkSources(claims, exchange);
      expect(sources.length).toBeGreaterThan(0);
      for (const source of sources) if (source.kind === "sensed") expect(source.observationId).toBe("own-obs");
      for (const source of sources) if (source.kind === "told_by_member") expect(source.messageId).toBe("member-line");
      // A concluded claim never becomes a sensed or told Source.
      const onlyConcluded = checkSources(claims.map((item) => ({ ...item, kind: "concluded" as const })), exchange).sources;
      expect(onlyConcluded.every((source) => source.kind === "concluded")).toBe(true);
    }));
  });

  it("mergeDecision never loses an active Memory", () => {
    const context = { organizationId: "o", environmentId: "e", at: "2026-11-17T01:00:00.000Z", from: "2026-11-17T00:00:00.000Z", to: "2026-11-17T00:30:00.000Z", exchangeThrough: 1, newId: () => Math.random().toString(36) };
    fc.assert(fc.property(fc.array(fc.constantFrom("a", "b", "c"), { maxLength: 3 }), fc.constantFrom("a", "z", null), fc.boolean(), (held, sameAs, keepOne) => {
      const memories = [...new Set(held)].map((id) => ({ id }));
      const keep = keepOne ? { account: "x", take: "", importance: 3 as const, about: [], sources: [] } : null;
      const result = mergeDecision({ memories }, { reason: "r", sameAs, keep }, context).continuity.memories as { id: string }[];
      for (const memory of memories) expect(result.some((item) => item.id === memory.id)).toBe(true);
    }));
  });
});


describe("recall", () => {
  const mem = (id: string, extra: Record<string, unknown> = {}) => ({
    id, title: id, createdAt: "2026-11-01T00:00:00.000Z",
    recollection: [{ text: `about ${id} things`, label: "fact", citations: [] }],
    sources: [{ kind: "sensed", observationId: "o" }], importance: 2, about: [], from: "2026-11-01T00:00:00.000Z", to: "2026-11-01T00:00:00.000Z", ...extra,
  });
  const turn: RecallTurn = { now: "2026-11-17T00:00:00.000Z", tags: ["Deck cam"], words: ["the shelf was visited"], memberIds: ["u1"] };

  it("picks a relevant old memory over newer irrelevant ones, within the budget, oldest first", () => {
    const memories = [
      mem("old-relevant", { about: ["deck cam"], to: "2026-10-01T00:00:00.000Z", importance: 4 }),
      ...Array.from({ length: 20 }, (_, i) => mem(`new${String(i).padStart(2, "0")}`, { to: `2026-11-16T${String(i).padStart(2, "0")}:00:00.000Z`, importance: 2 })),
    ];
    const set = recall({ memories, beliefs: [] }, turn, 5);
    expect(set.memories).toHaveLength(5);
    expect(set.memories.map((m) => m.id)).toContain("old-relevant");
    expect(set.memories[0]?.id).toBe("old-relevant");
  });

  it("never shows a retired memory or belief, and shows Beliefs and only the People who spoke", () => {
    const set = recall({
      memories: [mem("gone", { retired: { at: "2026-11-16T00:00:00.000Z", reason: "merged" }, importance: 5 }), mem("kept")],
      beliefs: [{ id: "b1", summary: "s1", disposition: "supported" }, { id: "b2", summary: "s2", disposition: "supported", retired: { at: "x", reason: "merged" } }],
      people: [
        { memberUserId: "u1", name: "Owner", learned: [1, 2, 3, 4, 5, 6].map((n) => ({ text: `t${n}`, sources: [], at: "x" })) },
        { memberUserId: "u2", name: "Guest", learned: [] },
      ],
    }, turn);
    expect(set.memories.map((m) => m.id)).toEqual(["kept"]);
    expect(set.beliefs.map((b) => b.id)).toEqual(["b1"]);
    expect(set.people).toEqual([{ memberUserId: "u1", name: "Owner", learned: ["t3", "t4", "t5", "t6"] }]);
  });

  it("marks where a memory came from", () => {
    expect(withKinds("x", ["sensed", "told_by_member"])).toBe("[seen, told by a member] x");
    expect(withKinds("x", [])).toBe("x");
  });

  it("is deterministic, within budget, and never returns a retired memory (property)", () => {
    const entry = fc.record({
      id: fc.constantFrom("a", "b", "c", "d", "e", "f"), importance: fc.integer({ min: 1, max: 5 }),
      about: fc.array(fc.constantFrom("deck cam", "shelf", "x"), { maxLength: 2 }), day: fc.integer({ min: 1, max: 16 }), retired: fc.boolean(),
    });
    fc.assert(fc.property(fc.array(entry, { maxLength: 8 }), fc.integer({ min: 0, max: 8 }), (entries, budget) => {
      const memories = entries.map((e, i) => mem(`${e.id}${i}`, {
        importance: e.importance, about: e.about, to: `2026-11-${String(e.day).padStart(2, "0")}T00:00:00.000Z`,
        ...(e.retired ? { retired: { at: "2026-11-16T00:00:00.000Z", reason: "merged" } } : {}),
      }));
      const first = recall({ memories }, turn, budget);
      expect(recall({ memories: [...memories].reverse() }, turn, budget)).toEqual(first);
      expect(first.memories.length).toBeLessThanOrEqual(budget);
      for (const m of first.memories) expect(memories.find((x) => x.id === m.id)?.retired).toBeUndefined();
    }));
  });
});

describe("remembering members", () => {
  const talk: ExchangeRecords = {
    observations: [{ id: "own-obs", own: true }],
    lines: [
      { id: "owner-line", speakerKind: "member", own: false, memberUserId: "u1", speaker: "Owner" },
      { id: "guest-line", speakerKind: "member", own: false, memberUserId: "u2", speaker: "Guest" },
      { id: "mate-line", speakerKind: "mate", own: false },
    ],
  };
  const context = { organizationId: "o", environmentId: "e", at: "2026-11-17T01:00:00.000Z", from: "x", to: "y", exchangeThrough: 1, newId: () => "id" };

  it("5.1 adds what a Mate learned from a member's own line, with the told_by_member Source", () => {
    const { people } = checkPeople([{ memberUserId: "u1", learned: "Owns the cottage.", sources: [{ kind: "told_by_member", ids: ["owner-line"] }] }], talk);
    expect(people).toEqual([{ memberUserId: "u1", name: "Owner", text: "Owns the cottage.", sources: [{ kind: "told_by_member", messageId: "owner-line" }] }]);
    const merged = mergeDecision({ memories: [] }, { reason: "r", sameAs: null, keep: null, people }, context).continuity.people;
    expect(merged).toEqual([{ memberUserId: "u1", name: "Owner", learned: [{ text: "Owns the cottage.", sources: people[0]?.sources, at: context.at }] }]);
  });

  it("5.2 lets a Mate connect a member to what its device saw when the member said it was them", () => {
    const { people } = checkPeople([{ memberUserId: "u1", learned: "The figure at the shelf was them.", sources: [
      { kind: "sensed", ids: ["own-obs"] }, { kind: "told_by_member", ids: ["owner-line"] },
    ] }], talk);
    expect(people[0]?.sources).toEqual([{ kind: "sensed", observationId: "own-obs" }, { kind: "told_by_member", messageId: "owner-line" }]);
  });

  it("5.3 never connects a person a device saw to a member without that member's own line", () => {
    const claims = [
      { memberUserId: "u1", learned: "That was them.", sources: [{ kind: "sensed" as const, ids: ["own-obs"] }] },
      { memberUserId: "u1", learned: "That was them.", sources: [{ kind: "concluded" as const, ids: ["own-obs"] }] },
      { memberUserId: "u1", learned: "That was them.", sources: [{ kind: "told_by_member" as const, ids: ["guest-line"] }] },
      { memberUserId: "u1", learned: "That was them.", sources: [{ kind: "told_by_mate" as const, ids: ["mate-line"] }] },
    ];
    const result = checkPeople(claims, talk);
    expect(result.people).toEqual([]);
    expect(result.changes).toBe(4);
  });

  it("5.4 makes no Person_Record for a member who did not speak, or with nothing learned", () => {
    expect(checkPeople([{ memberUserId: "u3", learned: "Exists.", sources: [{ kind: "told_by_member", ids: ["owner-line"] }] }], talk).people).toEqual([]);
    expect(checkPeople([{ memberUserId: "u1", learned: "  ", sources: [{ kind: "told_by_member", ids: ["owner-line"] }] }], talk).people).toEqual([]);
    expect(mergeDecision({ memories: [] }, { reason: "r", sameAs: null, keep: null, people: [] }, context).continuity.people).toBeUndefined();
  });

  it("keeps the newest 12 entries and does not repeat one", () => {
    let continuity: Record<string, unknown> = { memories: [] };
    for (let n = 0; n < 15; n += 1) {
      const people = [{ memberUserId: "u1", name: "Owner", text: `fact ${n}`, sources: [] }];
      continuity = mergeDecision(continuity, { reason: "r", sameAs: null, keep: null, people }, context).continuity;
    }
    continuity = mergeDecision(continuity, { reason: "r", sameAs: null, keep: null, people: [{ memberUserId: "u1", name: "Owner", text: "fact 14", sources: [] }] }, context).continuity;
    const [owner] = continuity.people as { learned: { text: string }[] }[];
    expect(owner?.learned).toHaveLength(12);
    expect(owner?.learned.at(-1)?.text).toBe("fact 14");
    expect(owner?.learned[0]?.text).toBe("fact 3");
  });
});

describe("checkFactSources", () => {
  const cited: ExchangeRecords = {
    observations: [{ id: "cited-obs", own: true }],
    lines: [
      { id: "member-line", speakerKind: "member", own: false, memberUserId: "u1" },
      { id: "mate-line", speakerKind: "mate", own: false },
    ],
  };

  it("keeps a sensed Source only for a reading a Channel message cited, and a member's own line", () => {
    expect(checkFactSources([{ kind: "sensed", ids: ["cited-obs", "never-cited"] }, { kind: "told_by_member", ids: ["member-line"] }], cited))
      .toEqual([{ kind: "sensed", observationId: "cited-obs" }, { kind: "told_by_member", messageId: "member-line" }]);
  });

  it("drops what a Mate said and what was only concluded, so an inference never becomes a fact", () => {
    expect(checkFactSources([{ kind: "told_by_mate", ids: ["mate-line"] }, { kind: "concluded", ids: ["cited-obs", "member-line"] }], cited)).toEqual([]);
    expect(checkFactSources([], cited)).toEqual([]);
    expect(checkFactSources([{ kind: "sensed", ids: ["never-cited"] }], cited)).toEqual([]);
  });
});
