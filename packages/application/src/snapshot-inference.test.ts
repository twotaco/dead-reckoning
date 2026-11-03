import { describe, expect, it } from "vitest";
import {
  createCharacterTurnInput,
  createFactualObservation,
  createSeededMates,
  environmentId,
  organizationId,
  observationId,
  providerId,
  type CharacterInterpretation,
  type CharacterTurnInput,
} from "@dead-reckoning/domain";

import { DeterministicCharacterModel, type CharacterModel } from "./character-model.js";
import {
  SnapshotInferenceCoordinator,
  type FrozenInferenceSnapshot,
  type InferenceApplyResult,
  type SnapshotInferencePersistence,
} from "./snapshot-inference.js";

const ids = Object.freeze({
  organization: organizationId("70adca9e-1562-4f58-bc85-d810278f33c1"),
  environment: environmentId("f6f357b8-490c-437a-83ea-f0fb88a421de"),
  provider: providerId("60000000-0000-4000-8000-000000000001"),
  observation: "60000000-0000-4000-8000-000000000002",
  investigation: "60000000-0000-4000-8000-000000000004",
});

type State = Readonly<{ version: number; interpretations: readonly CharacterInterpretation[] }>;

function input(): CharacterTurnInput {
  const [moulder] = createSeededMates(ids.organization);
  return createCharacterTurnInput(moulder, [createFactualObservation({
    schemaVersion: 1,
    id: observationId(ids.observation),
    organizationId: ids.organization,
    environmentId: ids.environment,
    provider: { id: ids.provider, kind: "installed_device", displayAlias: "Camera" },
    sourceIdentity: "camera.frame",
    sourceTime: { status: "unavailable" },
    receivedAt: "2026-10-31T09:00:01.000Z",
    observationType: "frame_change",
    summary: "A bright object appeared.",
    facts: [{ name: "changedPixels", value: 418 }],
  })]);
}

function snapshot(): FrozenInferenceSnapshot {
  return {
    investigationId: ids.investigation,
    checkpointVersion: 2,
    effectId: `interpret:${ids.investigation}:moulder`,
    evidenceIds: [ids.observation],
    input: input(),
  };
}

class InMemoryCasPersistence implements SnapshotInferencePersistence<string, State> {
  transactionOpen = false;
  state: State = { version: 2, interpretations: [] };
  readonly loadedEffectIds: string[] = [];
  readonly timeline: string[] = [];

  async loadFrozenSnapshot(
    _context: string,
    _investigationId: string,
    expectedVersion: number,
  ): Promise<FrozenInferenceSnapshot | null> {
    this.transactionOpen = true;
    this.timeline.push("load:begin");
    try {
      if (this.state.version !== expectedVersion) return null;
      const frozen = structuredClone(snapshot());
      this.loadedEffectIds.push(frozen.effectId);
      return frozen;
    } finally {
      this.transactionOpen = false;
      this.timeline.push("load:commit");
    }
  }

  async applyInference(
    _context: string,
    frozen: FrozenInferenceSnapshot,
    interpretation: CharacterInterpretation,
  ): Promise<InferenceApplyResult<State>> {
    this.transactionOpen = true;
    this.timeline.push("apply:begin");
    try {
      if (this.state.version !== frozen.checkpointVersion) {
        return { disposition: "stale", state: this.state };
      }
      this.state = {
        version: this.state.version + 1,
        interpretations: [...this.state.interpretations, interpretation],
      };
      return { disposition: "applied", state: this.state };
    } finally {
      this.transactionOpen = false;
      this.timeline.push("apply:commit");
    }
  }
}

class DeferredModel implements CharacterModel {
  resolve: ((value: unknown) => void) | undefined;
  readonly delegate = new DeterministicCharacterModel();

  async interpret(modelInput: CharacterTurnInput): Promise<unknown> {
    const output = await this.delegate.interpret(modelInput);
    return new Promise((resolve) => {
      this.resolve = () => resolve(output);
    });
  }
}

describe("snapshot-infer-compare-and-swap coordinator", () => {
  it("commits the load transaction before model inference and opens apply afterward", async () => {
    const persistence = new InMemoryCasPersistence();
    const delegate = new DeterministicCharacterModel();
    const model: CharacterModel = {
      interpret: async (modelInput) => {
        expect(persistence.transactionOpen).toBe(false);
        persistence.timeline.push("model");
        return delegate.interpret(modelInput);
      },
    };
    const coordinator = new SnapshotInferenceCoordinator(persistence, model);

    await expect(coordinator.inferOne("agent", ids.investigation, 2)).resolves.toMatchObject({
      disposition: "applied",
      state: { version: 3 },
    });
    expect(persistence.timeline).toEqual([
      "load:begin",
      "load:commit",
      "model",
      "apply:begin",
      "apply:commit",
    ]);
  });

  it("discards a delayed stale result without overwriting newer state", async () => {
    const persistence = new InMemoryCasPersistence();
    const model = new DeferredModel();
    const coordinator = new SnapshotInferenceCoordinator(persistence, model);

    const pending = coordinator.inferOne("agent", ids.investigation, 2);
    await Promise.resolve();
    await Promise.resolve();
    persistence.state = { version: 3, interpretations: [] };
    model.resolve?.({});

    await expect(pending).resolves.toEqual({
      disposition: "stale",
      state: { version: 3, interpretations: [] },
    });
    expect(persistence.state.interpretations).toHaveLength(0);
  });

  it("reuses the frozen pending effect identity after a safe model retry", async () => {
    const persistence = new InMemoryCasPersistence();
    const delegate = new DeterministicCharacterModel();
    let calls = 0;
    const model: CharacterModel = {
      interpret: async (modelInput) => {
        calls += 1;
        if (calls === 1) throw new Error("temporary model failure");
        return delegate.interpret(modelInput);
      },
    };
    const coordinator = new SnapshotInferenceCoordinator(persistence, model);

    await expect(coordinator.inferOne("agent", ids.investigation, 2)).rejects.toThrow("temporary model failure");
    await expect(coordinator.inferOne("agent", ids.investigation, 2)).resolves.toMatchObject({
      disposition: "applied",
    });
    expect(persistence.loadedEffectIds).toEqual([
      `interpret:${ids.investigation}:moulder`,
      `interpret:${ids.investigation}:moulder`,
    ]);
  });
});
