export type DurableCheckpointOutcome =
  | "waiting_for_approval"
  | "completed"
  | "incomplete";

export type PendingInvestigation = Readonly<{
  investigationId: string;
  checkpointVersion: number;
}>;

export type CheckpointAdvanceResult = Readonly<{
  investigationId: string;
  checkpointVersion: number;
  outcomeState: DurableCheckpointOutcome | null;
  hasPendingWork: boolean;
}>;

export interface CheckpointGatewayClient {
  queryPendingWork(): Promise<readonly PendingInvestigation[]>;
  advanceOne(request: Readonly<{
    investigationId: string;
    expectedCheckpointVersion: number;
  }>): Promise<CheckpointAdvanceResult>;
}

export type CheckpointDriverOptions = Readonly<{
  maximumAdvanceRequests?: number;
}>;

export type InvestigationDriveResult = Readonly<{
  investigationId: string;
  checkpointVersion: number;
  outcomeState: DurableCheckpointOutcome | null;
  advanceRequestCount: number;
  disposition: "durable_stop" | "bounded_pause";
}>;

export class CheckpointDriverError extends Error {
  constructor(
    readonly code: "invalid_response" | "duplicate_pending_work",
    message: string,
  ) {
    super(message);
    this.name = "CheckpointDriverError";
  }
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const durableOutcomes = new Set<DurableCheckpointOutcome>([
  "waiting_for_approval",
  "completed",
  "incomplete",
]);

function assertInvestigationId(value: unknown): asserts value is string {
  if (typeof value !== "string" || !uuidPattern.test(value)) {
    throw new CheckpointDriverError("invalid_response", "Investigation ID is invalid");
  }
}

function assertVersion(value: unknown): asserts value is number {
  if (!Number.isSafeInteger(value) || (value as number) < 1) {
    throw new CheckpointDriverError("invalid_response", "Checkpoint version is invalid");
  }
}

function validatePending(value: PendingInvestigation): void {
  assertInvestigationId(value.investigationId);
  assertVersion(value.checkpointVersion);
}

function validateAdvance(
  value: CheckpointAdvanceResult,
  expectedInvestigationId: string,
  expectedVersion: number,
): void {
  assertInvestigationId(value.investigationId);
  assertVersion(value.checkpointVersion);
  if (value.investigationId !== expectedInvestigationId) {
    throw new CheckpointDriverError("invalid_response", "Advance response changed Investigation identity");
  }
  if (value.checkpointVersion <= expectedVersion) {
    throw new CheckpointDriverError("invalid_response", "Advance response did not commit a newer checkpoint version");
  }
  if (value.outcomeState !== null && !durableOutcomes.has(value.outcomeState)) {
    throw new CheckpointDriverError("invalid_response", "Advance response has an invalid durable outcome");
  }
  const stopped = value.outcomeState !== null;
  if (stopped === value.hasPendingWork) {
    throw new CheckpointDriverError(
      "invalid_response",
      "Advance response must expose pending work or a durable terminal/waiting outcome",
    );
  }
}

/**
 * Drives checkpoint work only in direct response to an outbound invocation.
 * It starts no listener, timer, resident loop, or process-memory recovery state.
 */
export class OutboundCheckpointDriver {
  readonly #maximumAdvanceRequests: number;

  constructor(
    private readonly client: CheckpointGatewayClient,
    options: CheckpointDriverOptions = {},
  ) {
    this.#maximumAdvanceRequests = options.maximumAdvanceRequests ?? 32;
    if (!Number.isSafeInteger(this.#maximumAdvanceRequests) || this.#maximumAdvanceRequests < 1) {
      throw new CheckpointDriverError("invalid_response", "maximumAdvanceRequests must be positive");
    }
  }

  async driveInvestigation(pending: PendingInvestigation): Promise<InvestigationDriveResult> {
    validatePending(pending);
    let version = pending.checkpointVersion;

    for (let requestCount = 1; requestCount <= this.#maximumAdvanceRequests; requestCount += 1) {
      const response = await this.client.advanceOne({
        investigationId: pending.investigationId,
        expectedCheckpointVersion: version,
      });
      validateAdvance(response, pending.investigationId, version);
      version = response.checkpointVersion;
      if (response.outcomeState !== null) {
        return Object.freeze({
          investigationId: pending.investigationId,
          checkpointVersion: version,
          outcomeState: response.outcomeState,
          advanceRequestCount: requestCount,
          disposition: "durable_stop",
        });
      }
    }

    return Object.freeze({
      investigationId: pending.investigationId,
      checkpointVersion: version,
      outcomeState: null,
      advanceRequestCount: this.#maximumAdvanceRequests,
      disposition: "bounded_pause",
    });
  }

  async resumePendingAfterRestart(): Promise<readonly InvestigationDriveResult[]> {
    const pendingWork = await this.client.queryPendingWork();
    const seen = new Set<string>();
    for (const pending of pendingWork) {
      validatePending(pending);
      if (seen.has(pending.investigationId)) {
        throw new CheckpointDriverError(
          "duplicate_pending_work",
          "Pending-work query returned the same Investigation more than once",
        );
      }
      seen.add(pending.investigationId);
    }

    const results: InvestigationDriveResult[] = [];
    for (const pending of pendingWork) {
      results.push(await this.driveInvestigation(pending));
    }
    return Object.freeze(results);
  }
}
