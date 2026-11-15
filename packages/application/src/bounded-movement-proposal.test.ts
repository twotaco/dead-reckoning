import { describe, expect, it } from "vitest";
import {
  ROOMBA_960_BOUNDED_MOVEMENT_POLICY as POLICY,
  resolveMovementSettings,
} from "@dead-reckoning/domain";
import { boundedMovementSequenceSchema, prepareBoundedMovementProposal } from "./physical-action-proposal.js";

const resolved = resolveMovementSettings(POLICY, {}, null);
if (!resolved.accepted) throw new Error("default settings must resolve");

const input = (over: Partial<Parameters<typeof prepareBoundedMovementProposal>[0]> = {}) => ({
  proposalId: "p1",
  actionBoundsId: "ab1",
  mateId: "mate-1",
  targetBodyId: "body-1",
  providerId: "provider-1",
  embodiedBodyId: "body-1" as string | null,
  hasRequestActionPermission: true,
  readiness: {
    policy: POLICY,
    policyValid: true,
    driverRevision: "driver-v1",
    compatibleReturnCapabilityId: "ret-1",
    currentValidationKey: "key",
    passedValidationKey: "key",
    movementValidationPassed: true,
    activeSettings: resolved.settings,
    durableOwnerEnabled: true,
  },
  sequence: {
    steps: [
      { kind: "straight", direction: "forward", distance: { value: 100, unit: "mm" }, speed: { value: 100, unit: "mm/s" } },
    ],
  },
  ...over,
});

describe("prepareBoundedMovementProposal", () => {
  it("binds a valid own-Body proposal", () => {
    const r = prepareBoundedMovementProposal(input());
    expect(r.eligibleForApproval).toBe(true);
    if (r.eligibleForApproval) {
      expect(r.command.approvedCommandSha256).toMatch(/^[0-9a-f]{64}$/);
      expect(r.command.binding.bodyId).toBe("body-1");
    }
  });

  it("binds the supplied Provider separately from the Body", () => {
    const r = prepareBoundedMovementProposal(input({ providerId: "provider-9" }));
    if (!r.eligibleForApproval) throw new Error("must be eligible");
    expect(r.command.binding.bodyId).toBe("body-1");
    expect(r.command.binding.providerId).toBe("provider-9");
    expect(JSON.parse(r.command.approvedCommandJson)).toMatchObject({ bodyId: "body-1", providerId: "provider-9" });
  });

  it("rejects another Body before any command exists", () => {
    const r = prepareBoundedMovementProposal(input({ targetBodyId: "body-2" }));
    expect(r).toMatchObject({ eligibleForApproval: false, blockedCode: "body_mismatch" });
  });

  it("is blocked when the Mate has no Body, permission, or owner enablement", () => {
    for (const over of [
      { embodiedBodyId: null },
      { hasRequestActionPermission: false },
      { readiness: { ...input().readiness, durableOwnerEnabled: false } },
    ]) {
      expect(prepareBoundedMovementProposal(input(over))).toMatchObject({
        eligibleForApproval: false,
        blockedCode: "capability_not_ready",
      });
    }
  });

  it("rejects an invalid sequence with reasons", () => {
    const r = prepareBoundedMovementProposal(input({ sequence: { steps: [] } }));
    expect(r).toMatchObject({ eligibleForApproval: false, blockedCode: "invalid_sequence" });
  });

  it("publishes a closed schema with the registry directions", () => {
    const schema = boundedMovementSequenceSchema(POLICY);
    expect(schema.additionalProperties).toBe(false);
    const [straight, turn] = schema.properties.steps.items.oneOf;
    expect(straight.properties.direction.enum).toEqual(["forward", "reverse"]);
    expect(turn.properties.direction.enum).toEqual(["left", "right"]);
    expect(straight.additionalProperties).toBe(false);
  });
});
