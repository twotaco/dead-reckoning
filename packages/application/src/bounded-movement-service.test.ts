import { describe, expect, it } from "vitest";
import { ROOMBA_960_BOUNDED_MOVEMENT_POLICY as POLICY, resolveMovementSettings } from "@dead-reckoning/domain";

import {
  proposeBoundedMovement,
  type BoundedMovementProposalStoreRecord,
  type MovementProposalInputsRecord,
} from "./bounded-movement-service.js";

const resolved = resolveMovementSettings(POLICY, {}, null);
if (!resolved.accepted) throw new Error("defaults must resolve");

const ready: MovementProposalInputsRecord = {
  providerId: "body-1", modelSlug: "irobot-roomba-960", paused: false, enabledRequested: true, enabledApplied: true,
  ownerRequestRevision: 2, appliedRevision: 2, activeSettings: resolved.settings, registryRevision: POLICY.registryRevision,
  driverRevision: "driver-v1", validationKey: "k", compatibleReturnCapabilityId: "ret-1", readiness: "available", passedValidationKey: "k",
};
const sequence = { steps: [{ kind: "straight", direction: "forward", distance: { value: 100, unit: "mm" }, speed: { value: 100, unit: "mm/s" } }] };

function run(inputs: MovementProposalInputsRecord | null, seq: unknown = sequence) {
  const stored: BoundedMovementProposalStoreRecord[] = [];
  let n = 0;
  const result = proposeBoundedMovement(
    { proposalInputs: async () => inputs, store: async (record) => { stored.push(record); return "action-1"; } },
    (slug) => (slug === "irobot-roomba-960" ? POLICY : null),
    { environmentId: "env", mateId: "mate-1", reason: "why", channelMessageId: "msg", sequence: seq, newId: () => `id-${++n}` },
  );
  return { result, stored };
}

describe("proposeBoundedMovement", () => {
  it("stores the exact approved bytes and digest, bound to the Body's own Provider", async () => {
    const { result, stored } = run(ready);
    expect(await result).toEqual({ stored: true, actionId: "action-1" });
    expect(stored).toHaveLength(1);
    const command = JSON.parse(stored[0]!.approvedCommandJson);
    expect(command).toMatchObject({ proposalId: "id-1", actionBoundsId: "id-2", bodyId: "body-1", providerId: "body-1", mateId: "mate-1" });
    expect(stored[0]).toMatchObject({ proposalId: "id-1", actionBoundsId: "id-2" });
  });

  it("stores nothing unless eligible", async () => {
    for (const inputs of [
      null,
      { ...ready, enabledRequested: false },
      { ...ready, enabledApplied: false },
      { ...ready, appliedRevision: 1 },
      { ...ready, readiness: "unavailable" },
      { ...ready, passedValidationKey: null },
      { ...ready, paused: true },
      { ...ready, registryRevision: "old" },
      { ...ready, activeSettings: { settings: {} } },
      { ...ready, modelSlug: "tplink-tapo-c520ws" },
    ]) {
      const { result, stored } = run(inputs);
      expect(await result).toMatchObject({ eligibleForApproval: false });
      expect(stored).toEqual([]);
    }
    const bad = run(ready, { steps: [] });
    expect(await bad.result).toMatchObject({ eligibleForApproval: false, blockedCode: "invalid_sequence" });
    expect(bad.stored).toEqual([]);
  });
});
