import type {
  SnapshotInferenceResult,
} from "@dead-reckoning/application";
import {
  InvestigationCheckpointError,
  type InvestigationCheckpointRecord,
  type InvestigationTransition,
  type PendingInvestigationRecord,
  type VerifiedPrincipalContext,
} from "@dead-reckoning/postgres";

export type BoundedAdvanceResult = Readonly<{
  disposition: "advanced" | "already_committed";
  investigationId: string;
  checkpointVersion: number;
  outcomeState: InvestigationCheckpointRecord["outcomeState"];
  hasPendingWork: boolean;
}>;

export interface InvestigationCheckpointBoundary {
  load(
    backgroundAgent: VerifiedPrincipalContext,
    investigationId: string,
  ): Promise<InvestigationCheckpointRecord>;
  advance(
    backgroundAgent: VerifiedPrincipalContext,
    request: Readonly<{
      investigationId: string;
      expectedVersion: number;
      transition: InvestigationTransition;
    }>,
  ): Promise<InvestigationCheckpointRecord>;
  listPendingForGateway(
    gateway: VerifiedPrincipalContext,
  ): Promise<readonly PendingInvestigationRecord[]>;
}

export interface InvestigationInferenceBoundary {
  inferOne(
    backgroundAgent: VerifiedPrincipalContext,
    investigationId: string,
    expectedCheckpointVersion: number,
  ): Promise<SnapshotInferenceResult<InvestigationCheckpointRecord>>;
}

export type DeterministicTransitionPlanner = (
  state: InvestigationCheckpointRecord,
) => InvestigationTransition | null;

/**
 * Executes one persisted checkpoint step per call. Model work delegates to the
 * snapshot/infer/CAS coordinator; deterministic work commits through the same
 * expected-version checkpoint service. No loop or browser state is involved.
 */
export class BoundedInvestigationCoordinator {
  readonly #planDeterministicTransition: DeterministicTransitionPlanner;

  constructor(
    private readonly checkpoints: InvestigationCheckpointBoundary,
    private readonly inference: InvestigationInferenceBoundary,
    planDeterministicTransition: DeterministicTransitionPlanner = planBootstrapTransition,
  ) {
    this.#planDeterministicTransition = planDeterministicTransition;
  }

  async listPending(
    gateway: VerifiedPrincipalContext,
  ): Promise<readonly PendingInvestigationRecord[]> {
    return this.checkpoints.listPendingForGateway(gateway);
  }

  async advanceOne(
    backgroundAgent: VerifiedPrincipalContext,
    request: Readonly<{
      investigationId: string;
      expectedCheckpointVersion: number;
    }>,
  ): Promise<BoundedAdvanceResult> {
    const current = await this.checkpoints.load(backgroundAgent, request.investigationId);
    if (current.version > request.expectedCheckpointVersion) {
      return projectResult(current, "already_committed");
    }
    if (current.version < request.expectedCheckpointVersion) {
      throw new InvestigationCheckpointError(
        "version_conflict",
        `Expected checkpoint version ${request.expectedCheckpointVersion}, found ${current.version}`,
      );
    }
    if (current.outcomeState !== null || current.pendingWork === null) {
      throw new InvestigationCheckpointError(
        "invalid_transition",
        "The Investigation has no eligible pending checkpoint step",
      );
    }

    try {
      if (current.pendingWork.kind === "interpret_mate") {
        const inferred = await this.inference.inferOne(
          backgroundAgent,
          current.investigationId,
          request.expectedCheckpointVersion,
        );
        if (inferred.disposition === "applied") {
          return projectResult(inferred.state, "advanced");
        }
        if (inferred.disposition === "stale" || inferred.disposition === "already_applied") {
          return projectResult(inferred.state, "already_committed");
        }
        return this.resolveConcurrentCommit(backgroundAgent, request);
      }

      const transition = this.#planDeterministicTransition(current);
      if (transition === null) {
        throw new InvestigationCheckpointError(
          "invalid_transition",
          `Pending checkpoint step ${current.pendingWork.kind} has no implemented deterministic transition`,
        );
      }
      const committed = await this.checkpoints.advance(backgroundAgent, {
        investigationId: current.investigationId,
        expectedVersion: request.expectedCheckpointVersion,
        transition,
      });
      return projectResult(committed, "advanced");
    } catch (error) {
      if (
        error instanceof InvestigationCheckpointError
        && error.code === "version_conflict"
      ) {
        return this.resolveConcurrentCommit(backgroundAgent, request);
      }
      throw error;
    }
  }

  private async resolveConcurrentCommit(
    backgroundAgent: VerifiedPrincipalContext,
    request: Readonly<{
      investigationId: string;
      expectedCheckpointVersion: number;
    }>,
  ): Promise<BoundedAdvanceResult> {
    const committed = await this.checkpoints.load(backgroundAgent, request.investigationId);
    if (committed.version <= request.expectedCheckpointVersion) {
      throw new InvestigationCheckpointError(
        "version_conflict",
        "The checkpoint did not commit a newer state for the expected version",
      );
    }
    return projectResult(committed, "already_committed");
  }
}

function planBootstrapTransition(
  state: InvestigationCheckpointRecord,
): InvestigationTransition | null {
  if (state.pendingWork?.kind !== "begin_interpretation") return null;
  const payload = isRecord(state.payload) ? state.payload : {};
  const rawParticipantMateIds: unknown[] = Array.isArray(payload.participantMateIds)
    ? payload.participantMateIds
    : [];
  const participantMateIds = rawParticipantMateIds.filter(
    (value): value is string => typeof value === "string",
  );
  const firstMateId = participantMateIds[0];
  if (firstMateId === undefined) {
    throw new InvestigationCheckpointError(
      "persistence_conflict",
      "The pending interpretation has no participating Mate",
    );
  }
  return Object.freeze({
    kind: "continue" as const,
    nextStatus: "interpreting" as const,
    pendingStep: Object.freeze({
      kind: "interpret_mate" as const,
      effectId: `interpret:${state.investigationId}:${firstMateId}`,
    }),
    completedEffectId: state.pendingWork.effectId,
  });
}

function projectResult(
  state: InvestigationCheckpointRecord,
  disposition: BoundedAdvanceResult["disposition"],
): BoundedAdvanceResult {
  return Object.freeze({
    disposition,
    investigationId: state.investigationId,
    checkpointVersion: state.version,
    outcomeState: state.outcomeState,
    hasPendingWork: state.pendingWork !== null && state.outcomeState === null,
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
