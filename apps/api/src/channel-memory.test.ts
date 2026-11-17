import { describe, expect, it } from "vitest";

import { grownContinuity, innerLife } from "./channel-work.js";

const context = {
  organizationId: "o", environmentId: "e", cited: ["obs-1"], at: "2026-11-17T00:00:00.000Z",
  exchange: { observations: [{ id: "obs-1", own: true }], lines: [{ id: "l1", speakerKind: "mate" as const, own: false }] },
  exchangeThrough: 9, from: "2026-11-16T23:00:00.000Z", to: "2026-11-16T23:30:00.000Z",
};
const stored = (i: number, extra: Record<string, unknown> = {}) => ({
  id: `m${i}`, title: `m${i}`, recollection: [{ text: `memory ${i}`, label: "character_interpretation", citations: [] }],
  createdAt: "2026-11-10T00:00:00.000Z", ...extra,
});
const reflection = {
  beliefs: [], goals: [], feelings: [],
  decision: { reason: "New to it.", sameAs: null, keep: { account: "a new thing", take: "", importance: 3 as const, about: [], sources: [{ kind: "sensed" as const, ids: ["obs-1"] }] } },
};

describe("memory in the wrap-up", () => {
  it("keeps every earlier memory instead of the last 30, and upgrades them", () => {
    const grown = grownContinuity({ memories: Array.from({ length: 40 }, (_, i) => stored(i)) }, reflection, [], context);
    const memories = grown.memories as { importance: number; sources: unknown[] }[];
    expect(memories).toHaveLength(41);
    expect(memories[0]).toMatchObject({ importance: 2 });
    expect(memories[0]?.sources).toHaveLength(1);
  });

  it("never shows a retired memory to the Mate", () => {
    const life = innerLife({ memories: [stored(1), stored(2, { retired: { at: "2026-11-16T00:00:00.000Z", reason: "merged" } })] }, []);
    // Each memory shows where it came from (Requirement 2.6); an upgraded one reads as concluded.
    expect(life.memories).toEqual(["[concluded] memory 1"]);
  });
});
