import { createSeededMates, organizationId } from "@dead-reckoning/domain";
import { describe, expect, it } from "vitest";

import { projectMate } from "./mission-control.js";

describe("Mission Control memories", () => {
  it("lists only active Memories and Beliefs, not those Consolidation retired", () => {
    const [mate] = createSeededMates(organizationId("70adca9e-1562-4f58-bc85-d810278f33c1"));
    const kept = mate!.continuity.memories[0];
    const retired = { ...kept!, title: "A merged memory", retired: { at: "2026-11-17T00:00:00.000Z", reason: "merged" } };
    const belief = mate!.continuity.beliefs[0];
    const retiredBelief = { ...belief!, summary: "A belief that was wrong", retired: { at: "2026-11-17T00:00:00.000Z", reason: "contradicted" } };
    const projected = projectMate({
      ...mate!,
      continuity: { ...mate!.continuity, memories: [...mate!.continuity.memories, retired], beliefs: [...mate!.continuity.beliefs, retiredBelief] },
    });
    expect(projected.continuity.memories.map((memory) => memory.title)).not.toContain("A merged memory");
    expect(projected.continuity.memories).toHaveLength(mate!.continuity.memories.length);
    expect(projected.continuity.beliefs.map((item) => item.summary)).not.toContain("A belief that was wrong");
    expect(projected.continuity.beliefs).toHaveLength(mate!.continuity.beliefs.length);
  });
});
