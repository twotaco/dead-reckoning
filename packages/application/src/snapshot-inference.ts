import {
  assertModelFacingShapeIsSafe,
  type CharacterInterpretation,
  type CharacterTurnInput,
} from "@dead-reckoning/domain";

import {
  validateInterpretationOutput,
  type CharacterModel,
} from "./character-model.js";

export type FrozenInferenceSnapshot = Readonly<{
  investigationId: string;
  checkpointVersion: number;
  effectId: string;
  evidenceIds: readonly string[];
  input: CharacterTurnInput;
}>;

export type InferenceApplyResult<State> = Readonly<{
  disposition: "applied" | "stale" | "already_applied";
  state: State;
}>;

/**
 * Persistence boundary implemented with one short contextual transaction for
 * each method. Implementations must not retain a transaction-bound repository
 * after either promise settles.
 */
export interface SnapshotInferencePersistence<Context, State> {
  loadFrozenSnapshot(
    context: Context,
    investigationId: string,
    expectedCheckpointVersion: number,
  ): Promise<FrozenInferenceSnapshot | null>;

  applyInference(
    context: Context,
    snapshot: FrozenInferenceSnapshot,
    interpretation: CharacterInterpretation,
  ): Promise<InferenceApplyResult<State>>;
}

export type SnapshotInferenceResult<State> =
  | Readonly<{ disposition: "no_pending_inference"; state?: never }>
  | InferenceApplyResult<State>;

/**
 * Runs exactly one model inference between two completed persistence calls.
 * The first call freezes authorized inputs. The second validates the same
 * version/effect through compare-and-swap before making the result durable.
 */
export class SnapshotInferenceCoordinator<Context, State> {
  constructor(
    private readonly persistence: SnapshotInferencePersistence<Context, State>,
    private readonly model: CharacterModel,
  ) {}

  async inferOne(
    context: Context,
    investigationId: string,
    expectedCheckpointVersion: number,
  ): Promise<SnapshotInferenceResult<State>> {
    const snapshot = await this.persistence.loadFrozenSnapshot(
      context,
      investigationId,
      expectedCheckpointVersion,
    );
    if (snapshot === null) return Object.freeze({ disposition: "no_pending_inference" as const });

    assertFrozenSnapshot(snapshot, investigationId, expectedCheckpointVersion);
    const output = await this.model.interpret(snapshot.input);
    const interpretation = validateInterpretationOutput(output, snapshot.input);

    return this.persistence.applyInference(context, snapshot, interpretation);
  }
}

function assertFrozenSnapshot(
  snapshot: FrozenInferenceSnapshot,
  investigationId: string,
  expectedCheckpointVersion: number,
): void {
  if (snapshot.investigationId !== investigationId) {
    throw new Error("Inference snapshot identifies a different Investigation");
  }
  if (snapshot.checkpointVersion !== expectedCheckpointVersion) {
    throw new Error("Inference snapshot identifies a different checkpoint version");
  }
  if (snapshot.effectId.trim().length === 0 || snapshot.effectId.length > 200) {
    throw new Error("Inference snapshot effect identity is invalid");
  }
  if (
    snapshot.evidenceIds.length === 0
    || snapshot.evidenceIds.some((id) => !snapshot.input.observations.some((item) => item.id === id))
  ) {
    throw new Error("Inference snapshot evidence does not match its model input");
  }
  assertModelFacingShapeIsSafe(snapshot.input);
  deepFreeze(snapshot);
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}
