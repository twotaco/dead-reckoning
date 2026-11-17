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
  decision: { reason: "New to it.", sameAs: null, people: [], keep: { account: "a new thing", take: "", importance: 3 as const, about: [], sources: [{ kind: "sensed" as const, ids: ["obs-1"] }] } },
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

describe("members in the wrap-up", () => {
  it("keeps a Person_Record only for a member who spoke, from that member's own line", () => {
    const talk = {
      ...context,
      exchange: {
        observations: [{ id: "obs-1", own: true }],
        lines: [{ id: "l-owner", speakerKind: "member" as const, own: false, memberUserId: "u1", speaker: "Owner" }],
      },
    };
    const reflected = {
      beliefs: [], goals: [], feelings: [],
      decision: { reason: "r", sameAs: null, keep: null, people: [
        { memberUserId: "u1", learned: "It was them at the shelf.", sources: [{ kind: "told_by_member" as const, ids: ["l-owner"] }, { kind: "sensed" as const, ids: ["obs-1"] }] },
        { memberUserId: "u9", learned: "Never spoke.", sources: [{ kind: "told_by_member" as const, ids: ["l-owner"] }] },
      ] },
    };
    const grown = grownContinuity({}, reflected, [], talk);
    expect(grown.people).toEqual([expect.objectContaining({ memberUserId: "u1", name: "Owner" })]);
    expect((grown.people as { learned: { sources: unknown[] }[] }[])[0]?.learned[0]?.sources).toHaveLength(2);
  });
});
