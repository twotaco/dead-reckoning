import { describe, expect, it, vi } from "vitest";
import {
  createCharacterTurnInput,
  createFactualObservation,
  createSeededMates,
  environmentId,
  interpretationId,
  observationId,
  organizationId,
  providerId,
  type CharacterInterpretation,
} from "@dead-reckoning/domain";

import { PgSnapshotInferencePersistence } from "./snapshot-inference-persistence.js";
import type { InvestigationCheckpointRecord } from "./investigation-state.js";
import type { FrozenInferenceSnapshot, TenantRepositories } from "./repositories.js";
import type { TenantTransactionRunner, VerifiedPrincipalContext } from "./transaction-runner.js";

const ids = Object.freeze({
  organization: organizationId("70adca9e-1562-4f58-bc85-d810278f33c1"),
  environment: environmentId("f6f357b8-490c-437a-83ea-f0fb88a421de"),
  provider: providerId("60000000-0000-4000-8000-000000000001"),
  observation: observationId("60000000-0000-4000-8000-000000000002"),
  investigation: "60000000-0000-4000-8000-000000000004",
  agent: "d504c891-d4d7-43ba-b30e-8fd9540f134b",
});

const context: VerifiedPrincipalContext = Object.freeze({
  principalId: ids.agent,
  principalType: "background_agent",
  organizationId: ids.organization,
  environmentIds: Object.freeze([ids.environment]),
  operation: "investigation_advance",
});

function frozenSnapshot(): FrozenInferenceSnapshot {
  const [moulder] = createSeededMates(ids.organization);
  const observation = createFactualObservation({
    schemaVersion: 1,
    id: ids.observation,
    organizationId: ids.organization,
    environmentId: ids.environment,
    provider: { id: ids.provider, kind: "installed_device", displayAlias: "Camera" },
    sourceIdentity: "camera.frame",
    sourceTime: { status: "unavailable" },
    receivedAt: "2026-10-31T09:00:01.000Z",
    observationType: "frame_change",
    summary: "A bright object appeared.",
    facts: [{ name: "changedPixels", value: 418 }],
  });
  return {
    investigationId: ids.investigation,
    checkpointVersion: 2,
    effectId: `interpret:${ids.investigation}:${moulder.id}`,
    evidenceIds: [ids.observation],
    input: createCharacterTurnInput(moulder, [observation]),
  };
}

describe("PgSnapshotInferencePersistence", () => {
  it("uses separate contextual transactions around the external model call", async () => {
    const snapshot = frozenSnapshot();
    let transactionOpen = false;
    const state = { version: 3 } as InvestigationCheckpointRecord;
    const loadFrozenInferenceSnapshot = vi.fn(async () => snapshot);
    const applyInference = vi.fn(async () => ({ disposition: "applied" as const, state }));
    const run = vi.fn(async <T>(
      receivedContext: VerifiedPrincipalContext,
      operation: (repositories: TenantRepositories) => Promise<T>,
    ): Promise<T> => {
      expect(receivedContext).toBe(context);
      expect(transactionOpen).toBe(false);
      transactionOpen = true;
      try {
        return await operation({
          investigations: {
            loadFrozenInferenceSnapshot,
            applyInference,
          },
        } as unknown as TenantRepositories);
      } finally {
        transactionOpen = false;
      }
    });
    const persistence = new PgSnapshotInferencePersistence(
      { run } as TenantTransactionRunner,
      { clock: () => new Date("2026-10-31T09:02:00.000Z") },
    );
    const loaded = await persistence.loadFrozenSnapshot(context, ids.investigation, 2);
    expect(loaded).toBe(snapshot);
    expect(transactionOpen).toBe(false);

    const interpretation: CharacterInterpretation = {
      schemaVersion: 1,
      id: interpretationId("60000000-0000-4000-8000-000000000003"),
      mateId: snapshot.input.mate.id,
      observationIds: [ids.observation],
      content: [{
        text: "The frame records a changed region.",
        label: "fact",
        citations: [{ kind: "factual_record", factualRecordId: ids.observation }],
      }],
    };
    const result = await persistence.applyInference(context, snapshot, interpretation);
    expect(result).toEqual({ disposition: "applied", state });

    expect(run).toHaveBeenCalledTimes(2);
    expect(loadFrozenInferenceSnapshot).toHaveBeenCalledWith(ids.investigation, 2);
    expect(applyInference).toHaveBeenCalledWith(expect.objectContaining({
      snapshot,
      now: "2026-10-31T09:02:00.000Z",
    }));
  });
});
