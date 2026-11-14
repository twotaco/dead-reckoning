import { describe, expect, it } from "vitest";

import { computeProposalDigest } from "./agent-review-digest.js";

const base = {
  connectionId: "c1",
  environmentId: "w1",
  originatingOperation: "draft_device_setup",
  affectedTargets: [{ id: "d1" }],
  currentValues: { a: 1, b: { c: 2 } },
  proposedValues: { a: 2 },
  revision: 1,
};

describe("computeProposalDigest", () => {
  it("is stable across key order and changes with every bound field", () => {
    const digest = computeProposalDigest(base);
    expect(computeProposalDigest({ ...base, currentValues: { b: { c: 2 }, a: 1 } })).toBe(digest);
    const changed = [
      { connectionId: "c2" },
      { environmentId: "w2" },
      { originatingOperation: "request_device_check" },
      { affectedTargets: [{ id: "d2" }] },
      { currentValues: { a: 9 } },
      { proposedValues: { a: 3 } },
      { revision: 2 },
    ];
    for (const change of changed) {
      expect(computeProposalDigest({ ...base, ...change })).not.toBe(digest);
    }
  });
});
