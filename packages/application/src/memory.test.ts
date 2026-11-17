import { describe, expect, it } from "vitest";

import { ACTIVE_MEMORIES_MAX, continuityForSave, isRetired, upgradeContinuity } from "./memory.js";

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

  it("retires the least important, then oldest, memories past 200 active, and drops none", () => {
    const memories = Array.from({ length: ACTIVE_MEMORIES_MAX + 2 }, (_, i) =>
      old(`m${i}`, new Date(Date.UTC(2026, 10, 1) + i * 1000).toISOString(), { importance: i === 1 ? 1 : 3 }));
    const saved = continuityForSave({ memories, beliefs: [] }, NOW).memories as { id: string; retired?: unknown }[];
    expect(saved).toHaveLength(ACTIVE_MEMORIES_MAX + 2);
    expect(saved.filter((m) => m.retired !== undefined).map((m) => m.id)).toEqual(["m0", "m1"]);
    expect(saved.filter((m) => m.retired === undefined)).toHaveLength(ACTIVE_MEMORIES_MAX);
    expect(saved.find((m) => m.id === "m1")?.retired).toEqual({ at: NOW.toISOString(), reason: "consolidated" });
  });

  it("does not count retired memories toward the cap", () => {
    const retired = { at: NOW.toISOString(), reason: "merged" };
    const memories = [
      ...Array.from({ length: ACTIVE_MEMORIES_MAX }, (_, i) => old(`a${i}`)),
      ...Array.from({ length: 5 }, (_, i) => old(`r${i}`, undefined, { retired })),
    ];
    const saved = continuityForSave({ memories, beliefs: [] }, NOW).memories as { retired?: unknown }[];
    expect(saved.filter((m) => m.retired === undefined)).toHaveLength(ACTIVE_MEMORIES_MAX);
  });
});
