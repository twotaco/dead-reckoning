import type { CharacterInterpretation } from "@dead-reckoning/domain";

import type {
  ApplyInferenceResult,
  FrozenInferenceSnapshot,
} from "./repositories.js";
import type {
  TenantTransactionRunner,
  VerifiedPrincipalContext,
} from "./transaction-runner.js";

export type SnapshotInferencePersistenceOptions = Readonly<{
  clock?: () => Date;
}>;

/**
 * PostgreSQL persistence adapter for snapshot/infer/compare-and-swap. Each
 * public method owns exactly one contextual transaction. Model inference is
 * deliberately absent from this class and therefore cannot run in either one.
 */
export class PgSnapshotInferencePersistence {
  private readonly clock: () => Date;

  constructor(
    private readonly transactions: TenantTransactionRunner,
    options: SnapshotInferencePersistenceOptions = {},
  ) {
    this.clock = options.clock ?? (() => new Date());
  }

  async loadFrozenSnapshot(
    backgroundAgent: VerifiedPrincipalContext,
    investigationId: string,
    expectedCheckpointVersion: number,
  ): Promise<FrozenInferenceSnapshot | null> {
    return this.transactions.run(
      backgroundAgent,
      (repositories) => repositories.investigations.loadFrozenInferenceSnapshot(
        investigationId,
        expectedCheckpointVersion,
      ),
    );
  }

  async applyInference(
    backgroundAgent: VerifiedPrincipalContext,
    snapshot: FrozenInferenceSnapshot,
    interpretation: CharacterInterpretation,
  ): Promise<ApplyInferenceResult> {
    return this.transactions.run(
      backgroundAgent,
      (repositories) => repositories.investigations.applyInference({
        snapshot,
        interpretation,
        now: this.clock().toISOString(),
      }),
    );
  }
}
