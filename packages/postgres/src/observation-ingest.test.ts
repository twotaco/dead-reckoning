import { describe, expect, it, vi } from "vitest";
import type { PoolClient, QueryResult, QueryResultRow } from "pg";

import {
  bindRepositoryTransactionClient,
  createTenantRepositories,
  type ObservationRecord,
  type TenantRepositories,
} from "./repositories.js";
import {
  ObservationIngestError,
  ObservationIngestService,
  validateObservationEnvelope,
} from "./observation-ingest.js";
import type {
  TenantTransactionRunner,
  VerifiedPrincipalContext,
} from "./transaction-runner.js";

const ids = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  environment: "f6f357b8-490c-437a-83ea-f0fb88a421de",
  gateway: "55e478d4-d028-454c-9507-15770978545d",
  provider: "21ec5ef1-f00d-4dad-b45d-acf5a740214d",
  observation: "12544f1d-8df2-49ef-a4cc-9f33fd021290",
});

const gatewayContext: VerifiedPrincipalContext = Object.freeze({
  principalId: ids.gateway,
  principalType: "environment_gateway",
  organizationId: ids.organization,
  environmentIds: Object.freeze([ids.environment]),
  operation: "observation_ingest",
});

const envelopeInput = Object.freeze({
  schemaVersion: 1,
  idempotencyKey: "camera-frame-0001",
  providerId: ids.provider,
  providerKind: "installed_device",
  sourceIdentity: "tapo-c520ws.frame",
  sourceObservationId: "frame-0001",
  sourceTimeStatus: "available",
  sourceTime: "2026-10-31T09:00:00Z",
  observationType: "frame_change",
  fact: { changedPixels: 418, region: "west-wall" },
  mediaIds: [],
});

function result<Row extends QueryResultRow>(rows: Row[]): QueryResult<Row> {
  return {
    command: "SELECT",
    rowCount: rows.length,
    oid: 0,
    fields: [],
    rows,
  };
}

function observationRow(overrides: Record<string, unknown> = {}) {
  return {
    id: ids.observation,
    organization_id: ids.organization,
    environment_id: ids.environment,
    provider_id: ids.provider,
    provider_kind: "installed_device",
    source_identity: "tapo-c520ws.frame",
    source_observation_id: "frame-0001",
    source_time_status: "available",
    source_time: new Date("2026-10-31T09:00:00.000Z"),
    received_at: new Date("2026-10-31T09:00:01.000Z"),
    observation_type: "frame_change",
    fact: { region: "west-wall", changedPixels: 418 },
    media_ids: [],
    idempotency_key: "camera-frame-0001",
    ...overrides,
  };
}

function repositoriesWithQuery(query: ReturnType<typeof vi.fn>): TenantRepositories {
  const binding = bindRepositoryTransactionClient({
    query: query as unknown as PoolClient["query"],
  });
  return createTenantRepositories(binding.client, gatewayContext);
}

describe("Observation envelope validation", () => {
  it("normalizes available source time and preserves provider/source provenance", () => {
    expect(validateObservationEnvelope(envelopeInput)).toEqual({
      ...envelopeInput,
      sourceTime: "2026-10-31T09:00:00.000Z",
    });
  });

  it("requires source time exactly when its status is available", () => {
    expect(() => validateObservationEnvelope({
      ...envelopeInput,
      sourceTimeStatus: "available",
      sourceTime: undefined,
    })).toThrow("sourceTime must be a UTC ISO-8601 timestamp");
    expect(() => validateObservationEnvelope({
      ...envelopeInput,
      sourceTimeStatus: "unavailable",
      sourceTime: "2026-10-31T09:00:00.000Z",
    })).toThrow("sourceTime must be omitted");

    const unavailable = validateObservationEnvelope({
      ...envelopeInput,
      sourceTimeStatus: "unavailable",
      sourceTime: undefined,
    });
    expect(unavailable).not.toHaveProperty("sourceTime");
  });

  it.each([
    [{ ...envelopeInput, providerId: "foreign-provider" }, "providerId must be a UUID"],
    [{ ...envelopeInput, providerKind: "camera" }, "supported Provider kind"],
    [{ ...envelopeInput, sourceIdentity: "  " }, "sourceIdentity"],
    [{ ...envelopeInput, fact: null }, "fact must be a non-null JSON value"],
    [{ ...envelopeInput, mediaIds: ["not-a-uuid"] }, "mediaIds entry"],
  ])("rejects malformed source identity, kind, fact, and references", (input, message) => {
    expect(() => validateObservationEnvelope(input)).toThrow(message);
  });
});

describe("transaction-bound Observation repository", () => {
  it("derives ownership from gateway context and the persisted Provider, then inserts the fact", async () => {
    const query = vi.fn()
      .mockResolvedValueOnce(result([{ id: ids.provider, kind: "installed_device" }]))
      .mockResolvedValueOnce(result([observationRow()]));
    const repositories = repositoriesWithQuery(query);
    const envelope = validateObservationEnvelope(envelopeInput);

    const ingested = await repositories.observations.ingest(envelope);

    expect(ingested).toMatchObject({
      disposition: "created",
      observation: {
        id: ids.observation,
        organizationId: ids.organization,
        environmentId: ids.environment,
        providerId: ids.provider,
        providerKind: "installed_device",
        receivedAt: "2026-10-31T09:00:01.000Z",
      },
    });
    const insertValues = query.mock.calls[1]?.[1] as readonly unknown[];
    expect(insertValues.slice(0, 4)).toEqual([
      ids.organization,
      ids.environment,
      ids.provider,
      "installed_device",
    ]);
    expect(query.mock.calls[1]?.[0]).toContain("ON CONFLICT");
  });

  it("returns the immutable existing fact for an equivalent retry", async () => {
    const query = vi.fn()
      .mockResolvedValueOnce(result([{ id: ids.provider, kind: "installed_device" }]))
      .mockResolvedValueOnce(result([]))
      .mockResolvedValueOnce(result([observationRow()]));
    const repositories = repositoriesWithQuery(query);

    await expect(repositories.observations.ingest(
      validateObservationEnvelope(envelopeInput),
    )).resolves.toMatchObject({
      disposition: "existing",
      observation: { id: ids.observation, idempotencyKey: "camera-frame-0001" },
    });
    expect(query).toHaveBeenCalledTimes(3);
  });

  it("rejects conflicting idempotency reuse without issuing an update", async () => {
    const query = vi.fn()
      .mockResolvedValueOnce(result([{ id: ids.provider, kind: "installed_device" }]))
      .mockResolvedValueOnce(result([]))
      .mockResolvedValueOnce(result([observationRow({ fact: { changedPixels: 999 } })]));
    const repositories = repositoriesWithQuery(query);

    await expect(repositories.observations.ingest(
      validateObservationEnvelope(envelopeInput),
    )).rejects.toMatchObject({ code: "idempotency_conflict" });
    expect(query.mock.calls.every(([sql]) => !String(sql).includes("UPDATE app.observation"))).toBe(true);
  });

  it("rejects a foreign-scope Provider and a mismatched persisted kind before insert", async () => {
    const foreignQuery = vi.fn().mockResolvedValueOnce(result([]));
    await expect(repositoriesWithQuery(foreignQuery).observations.ingest(
      validateObservationEnvelope(envelopeInput),
    )).rejects.toMatchObject({ code: "provider_not_found" });
    expect(foreignQuery).toHaveBeenCalledTimes(1);

    const mismatchQuery = vi.fn().mockResolvedValueOnce(result([{
      id: ids.provider,
      kind: "external_source",
    }]));
    await expect(repositoriesWithQuery(mismatchQuery).observations.ingest(
      validateObservationEnvelope(envelopeInput),
    )).rejects.toMatchObject({ code: "provider_kind_mismatch" });
    expect(mismatchQuery).toHaveBeenCalledTimes(1);
  });
});

describe("ObservationIngestService", () => {
  it("acknowledges only the transaction result and forwards authenticated scope unchanged", async () => {
    const committed: ObservationRecord = {
      id: ids.observation,
      organizationId: ids.organization,
      environmentId: ids.environment,
      providerId: ids.provider,
      providerKind: "installed_device",
      sourceIdentity: "tapo-c520ws.frame",
      sourceObservationId: "frame-0001",
      sourceTimeStatus: "available",
      sourceTime: "2026-10-31T09:00:00.000Z",
      receivedAt: "2026-10-31T09:00:01.000Z",
      observationType: "frame_change",
      fact: { changedPixels: 418, region: "west-wall" },
      mediaIds: [],
      idempotencyKey: "camera-frame-0001",
    };
    const enqueue = vi.fn(async () => "job-1");
    const run = vi.fn(async (
      context: VerifiedPrincipalContext,
      callback: (repositories: TenantRepositories) => Promise<unknown>,
    ) => {
      expect(context).toBe(gatewayContext);
      return callback({
        observations: {
          ingest: vi.fn(async () => ({ disposition: "created", observation: committed })),
        },
        events: {
          nextWorldEventSeq: vi.fn(async () => 1),
          assignObservationSeq: vi.fn(async () => undefined),
        },
        pendingWork: { enqueue },
      } as unknown as TenantRepositories);
    });
    const service = new ObservationIngestService({ run } as TenantTransactionRunner);

    await expect(service.ingest(gatewayContext, envelopeInput)).resolves.toEqual({
      disposition: "created",
      observation: committed,
    });
    expect(run).toHaveBeenCalledTimes(1);
    // The worker routes it; queued in the same transaction as the fact.
    expect(enqueue).toHaveBeenCalledWith({
      environmentId: gatewayContext.environmentIds[0], kind: "observation",
      payload: { observationId: ids.observation }, dedupeKey: `observation:${ids.observation}`,
    });
  });

  it("does not open a transaction for an invalid envelope or non-gateway principal", async () => {
    const run = vi.fn();
    const service = new ObservationIngestService({ run } as unknown as TenantTransactionRunner);

    await expect(service.ingest(gatewayContext, { ...envelopeInput, fact: null }))
      .rejects.toBeInstanceOf(ObservationIngestError);
    await expect(service.ingest({
      ...gatewayContext,
      principalType: "background_agent",
    }, envelopeInput)).rejects.toMatchObject({ code: "principal_not_authorized" });
    expect(run).not.toHaveBeenCalled();
  });
});
