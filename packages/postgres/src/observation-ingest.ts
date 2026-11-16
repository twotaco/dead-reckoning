import type {
  TenantTransactionRunner,
  VerifiedPrincipalContext,
} from "./transaction-runner.js";
import type {
  ObservationEnvelope,
  ObservationIngestResult,
} from "./repositories.js";

export type ObservationIngestFailureCode =
  | "invalid_envelope"
  | "provider_not_found"
  | "provider_kind_mismatch"
  | "idempotency_conflict"
  | "principal_not_authorized";

export class ObservationIngestError extends Error {
  constructor(
    readonly code: ObservationIngestFailureCode,
    message: string,
  ) {
    super(message);
    this.name = "ObservationIngestError";
  }
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const utcTimestampPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/u;

function invalid(message: string): never {
  throw new ObservationIngestError("invalid_envelope", message);
}

function assertBoundedText(
  value: unknown,
  field: string,
  maximumLength: number,
): asserts value is string {
  if (
    typeof value !== "string"
    || value.trim().length === 0
    || value.length > maximumLength
  ) {
    invalid(`${field} must contain 1 to ${maximumLength} characters`);
  }
}

function assertUtcTimestamp(value: unknown, field: string): asserts value is string {
  if (typeof value !== "string" || !utcTimestampPattern.test(value)) {
    invalid(`${field} must be a UTC ISO-8601 timestamp`);
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.valueOf())) {
    invalid(`${field} must be a valid UTC ISO-8601 timestamp`);
  }
}

function copyJson(value: unknown, field: string): unknown {
  if (value === null || typeof value === "undefined") {
    invalid(`${field} must be a non-null JSON value`);
  }
  if (typeof value === "number" && !Number.isFinite(value)) {
    invalid(`${field} must contain only finite JSON numbers`);
  }
  if (typeof value === "function" || typeof value === "symbol" || typeof value === "bigint") {
    invalid(`${field} must be JSON serializable`);
  }

  try {
    const serialized = JSON.stringify(value);
    if (serialized === undefined) invalid(`${field} must be JSON serializable`);
    const copy: unknown = JSON.parse(serialized);
    if (copy === null) invalid(`${field} must be a non-null JSON value`);
    return copy;
  } catch (error) {
    if (error instanceof ObservationIngestError) throw error;
    invalid(`${field} must be JSON serializable`);
  }
}

export function validateObservationEnvelope(value: unknown): ObservationEnvelope {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    invalid("Observation envelope must be an object");
  }
  const input = value as Record<string, unknown>;
  if (input.schemaVersion !== 1) invalid("schemaVersion must be 1");

  assertBoundedText(input.idempotencyKey, "idempotencyKey", 200);
  if (typeof input.providerId !== "string" || !uuidPattern.test(input.providerId)) {
    invalid("providerId must be a UUID");
  }
  if (input.providerKind !== "installed_device" && input.providerKind !== "external_source") {
    invalid("providerKind must identify a supported Provider kind");
  }
  assertBoundedText(input.sourceIdentity, "sourceIdentity", 200);
  assertBoundedText(input.observationType, "observationType", 100);

  if (input.sourceObservationId !== undefined) {
    assertBoundedText(input.sourceObservationId, "sourceObservationId", 200);
  }

  if (input.sourceTimeStatus !== "available" && input.sourceTimeStatus !== "unavailable") {
    invalid("sourceTimeStatus must be available or unavailable");
  }
  let normalizedSourceTime: string | undefined;
  if (input.sourceTimeStatus === "available") {
    assertUtcTimestamp(input.sourceTime, "sourceTime");
    normalizedSourceTime = new Date(input.sourceTime).toISOString();
  } else if (input.sourceTime !== undefined) {
    invalid("sourceTime must be omitted when sourceTimeStatus is unavailable");
  }

  if (!Array.isArray(input.mediaIds)) invalid("mediaIds must be an array");
  const mediaIds = input.mediaIds.map((mediaId) => {
    if (typeof mediaId !== "string" || !uuidPattern.test(mediaId)) {
      invalid("Every mediaIds entry must be a UUID");
    }
    return mediaId;
  });
  if (new Set(mediaIds).size !== mediaIds.length) {
    invalid("mediaIds must not contain duplicates");
  }

  return Object.freeze({
    schemaVersion: 1 as const,
    idempotencyKey: input.idempotencyKey,
    providerId: input.providerId,
    providerKind: input.providerKind,
    sourceIdentity: input.sourceIdentity,
    ...(input.sourceObservationId === undefined
      ? {}
      : { sourceObservationId: input.sourceObservationId }),
    sourceTimeStatus: input.sourceTimeStatus,
    ...(normalizedSourceTime === undefined
      ? {}
      : { sourceTime: normalizedSourceTime }),
    observationType: input.observationType,
    fact: copyJson(input.fact, "fact"),
    mediaIds: Object.freeze([...mediaIds]),
  });
}

/**
 * Validates an outbound gateway envelope, then performs the provider lookup,
 * idempotency decision, and insert in one contextual transaction. Resolution
 * means the transaction committed, so callers never acknowledge an uncommitted fact.
 */
export class ObservationIngestService {
  constructor(private readonly transactions: TenantTransactionRunner) {}

  async ingest(
    authenticatedGateway: VerifiedPrincipalContext,
    input: unknown,
  ): Promise<ObservationIngestResult> {
    if (
      authenticatedGateway.principalType !== "environment_gateway"
      || authenticatedGateway.operation !== "observation_ingest"
      || authenticatedGateway.environmentIds.length !== 1
    ) {
      throw new ObservationIngestError(
        "principal_not_authorized",
        "Observation ingest requires an authenticated Environment Gateway",
      );
    }

    const envelope = validateObservationEnvelope(input);
    return this.transactions.run(authenticatedGateway, async (repositories) => {
      const result = await repositories.observations.ingest(envelope);
      // The worker decides whether it is a trigger and who wakes; queuing it
      // here keeps that decision in the same commit as the fact.
      if (result.disposition === "created") {
        const envId = authenticatedGateway.environmentIds[0]!;
        const seq = await repositories.events.nextWorldEventSeq(envId);
        await repositories.events.assignObservationSeq(result.observation.id, envId, seq);
        await repositories.pendingWork.enqueue({
          environmentId: envId,
          kind: "observation",
          payload: { observationId: result.observation.id },
          dedupeKey: `observation:${result.observation.id}`,
        });
      }
      return result;
    });
  }
}
