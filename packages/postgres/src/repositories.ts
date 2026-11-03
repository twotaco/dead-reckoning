import type { PoolClient, QueryResultRow } from "pg";

import { ObservationIngestError } from "./observation-ingest.js";
import {
  InvestigationCheckpointError,
  planInvestigationTransition,
  type CaseHistoryState,
  type DurableInvestigationOutcome,
  type InvestigationCheckpointRecord,
  type InvestigationStatus,
  type InvestigationTransition,
  type PendingCheckpointWork,
} from "./investigation-state.js";
import type { VerifiedPrincipalContext } from "./transaction-runner.js";

export type OrganizationRecord = Readonly<{
  id: string;
  name: string;
  status: "active" | "inactive";
}>;

export type EnvironmentRecord = Readonly<{
  id: string;
  organizationId: string;
  name: string;
  status: "active" | "inactive";
}>;

export type MateRecord = Readonly<{
  id: string;
  organizationId: string;
  displayName: string;
  profile: unknown;
  continuity: unknown;
  version: number;
}>;

export type ProviderRecord = Readonly<{
  id: string;
  organizationId: string;
  environmentId: string;
  kind: "installed_device" | "external_source";
  displayAlias: string;
  status: "active" | "inactive" | "unavailable";
  version: number;
}>;

export interface OrganizationRepository {
  getCurrent(): Promise<OrganizationRecord | null>;
}

export interface EnvironmentRepository {
  listAuthorized(): Promise<readonly EnvironmentRecord[]>;
}

export interface MateRepository {
  list(): Promise<readonly MateRecord[]>;
  findById(id: string): Promise<MateRecord | null>;
}

export interface ProviderRepository {
  listByEnvironment(environmentId: string): Promise<readonly ProviderRecord[]>;
}

export type ObservationEnvelope = Readonly<{
  schemaVersion: 1;
  idempotencyKey: string;
  providerId: string;
  providerKind: "installed_device" | "external_source";
  sourceIdentity: string;
  sourceObservationId?: string;
  sourceTimeStatus: "available" | "unavailable";
  sourceTime?: string;
  observationType: string;
  fact: unknown;
  mediaIds: readonly string[];
}>;

export type ObservationRecord = Readonly<{
  id: string;
  organizationId: string;
  environmentId: string;
  providerId: string;
  providerKind: "installed_device" | "external_source";
  sourceIdentity: string;
  sourceObservationId?: string;
  sourceTimeStatus: "available" | "unavailable";
  sourceTime?: string;
  receivedAt: string;
  observationType: string;
  fact: unknown;
  mediaIds: readonly string[];
  idempotencyKey: string;
}>;

export type ObservationIngestResult = Readonly<{
  disposition: "created" | "existing";
  observation: ObservationRecord;
}>;

export interface ObservationRepository {
  ingest(envelope: ObservationEnvelope): Promise<ObservationIngestResult>;
}

export type StartInvestigationInput = Readonly<{
  investigationId: string;
  caseHistoryId: string;
  observationId: string;
  question: string;
  participantMateIds: readonly string[];
  now: string;
}>;

export type StartInvestigationResult = Readonly<{
  disposition: "created" | "existing";
  investigation: InvestigationCheckpointRecord;
}>;

export type AdvanceInvestigationInput = Readonly<{
  investigationId: string;
  expectedVersion: number;
  transition: InvestigationTransition;
  now: string;
}>;

export interface InvestigationRepository {
  startFromObservation(input: StartInvestigationInput): Promise<StartInvestigationResult>;
  findById(investigationId: string): Promise<InvestigationCheckpointRecord | null>;
  advance(input: AdvanceInvestigationInput): Promise<InvestigationCheckpointRecord>;
}

/**
 * Tenant repositories are available only inside TenantTransactionRunner.run.
 * They intentionally expose no pg Pool, PoolClient, or generic query escape hatch.
 */
export type TenantRepositories = Readonly<{
  organizations: OrganizationRepository;
  environments: EnvironmentRepository;
  mates: MateRepository;
  providers: ProviderRepository;
  observations: ObservationRepository;
  investigations: InvestigationRepository;
}>;

const repositoryTransaction = Symbol("repositoryTransaction");

export type RepositoryTransactionClient = Pick<PoolClient, "query"> & {
  readonly [repositoryTransaction]: true;
};

export type RepositoryTransactionBinding = Readonly<{
  client: RepositoryTransactionClient;
  deactivate(): void;
}>;

export function bindRepositoryTransactionClient(
  client: Pick<PoolClient, "query">,
): RepositoryTransactionBinding {
  let active = true;
  const rawQuery = client.query.bind(client) as (...args: unknown[]) => unknown;
  const guardedQuery = ((...args: unknown[]) => {
    if (!active) {
      return Promise.reject(new Error("Tenant repositories cannot be used outside their transaction callback"));
    }
    return rawQuery(...args);
  }) as PoolClient["query"];

  return {
    client: {
      query: guardedQuery,
      [repositoryTransaction]: true,
    },
    deactivate() {
      active = false;
    },
  };
}

type TransactionClient = RepositoryTransactionClient;

type OrganizationRow = QueryResultRow & {
  id: string;
  name: string;
  status: "active" | "inactive";
};

type EnvironmentRow = QueryResultRow & {
  id: string;
  organization_id: string;
  name: string;
  status: "active" | "inactive";
};

type MateRow = QueryResultRow & {
  id: string;
  organization_id: string;
  display_name: string;
  profile: unknown;
  continuity: unknown;
  version: number;
};

type ProviderRow = QueryResultRow & {
  id: string;
  organization_id: string;
  environment_id: string;
  kind: "installed_device" | "external_source";
  display_alias: string;
  status: "active" | "inactive" | "unavailable";
  version: number;
};

type ObservationRow = QueryResultRow & {
  id: string;
  organization_id: string;
  environment_id: string;
  provider_id: string;
  provider_kind: "installed_device" | "external_source";
  source_identity: string;
  source_observation_id: string | null;
  source_time_status: "available" | "unavailable";
  source_time: Date | string | null;
  received_at: Date | string;
  observation_type: string;
  fact: unknown;
  media_ids: unknown;
  idempotency_key: string;
};

type InvestigationRow = QueryResultRow & {
  id: string;
  organization_id: string;
  environment_id: string;
  status: InvestigationStatus;
  question: string;
  initiating_observation_id: string;
  version: number;
  payload: unknown;
  case_history: unknown;
  started_at: Date | string;
  ended_at: Date | string | null;
  updated_at: Date | string;
};

type CheckpointRow = QueryResultRow & {
  investigation_id: string;
  organization_id: string;
  environment_id: string;
  version: number;
  current_step: string;
  pending_work: unknown;
  completed_effect_ids: unknown;
  retry_state: unknown;
  outcome_state: DurableInvestigationOutcome | null;
  updated_at: Date | string;
};

type InvestigationWithCheckpointRow = InvestigationRow
  & Omit<CheckpointRow, "version" | "updated_at">
  & {
    checkpoint_version: number;
    checkpoint_updated_at: Date | string;
  };

function mapEnvironment(row: EnvironmentRow): EnvironmentRecord {
  return {
    id: row.id,
    organizationId: row.organization_id,
    name: row.name,
    status: row.status,
  };
}

function mapMate(row: MateRow): MateRecord {
  return {
    id: row.id,
    organizationId: row.organization_id,
    displayName: row.display_name,
    profile: row.profile,
    continuity: row.continuity,
    version: row.version,
  };
}

function mapProvider(row: ProviderRow): ProviderRecord {
  return {
    id: row.id,
    organizationId: row.organization_id,
    environmentId: row.environment_id,
    kind: row.kind,
    displayAlias: row.display_alias,
    status: row.status,
    version: row.version,
  };
}

function isoTimestamp(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function mapObservation(row: ObservationRow): ObservationRecord {
  const mediaIds = Array.isArray(row.media_ids)
    ? row.media_ids.filter((value): value is string => typeof value === "string")
    : [];
  return Object.freeze({
    id: row.id,
    organizationId: row.organization_id,
    environmentId: row.environment_id,
    providerId: row.provider_id,
    providerKind: row.provider_kind,
    sourceIdentity: row.source_identity,
    ...(row.source_observation_id === null
      ? {}
      : { sourceObservationId: row.source_observation_id }),
    sourceTimeStatus: row.source_time_status,
    ...(row.source_time === null ? {} : { sourceTime: isoTimestamp(row.source_time) }),
    receivedAt: isoTimestamp(row.received_at),
    observationType: row.observation_type,
    fact: row.fact,
    mediaIds: Object.freeze(mediaIds),
    idempotencyKey: row.idempotency_key,
  });
}

function jsonRecord(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new InvestigationCheckpointError(
      "persistence_conflict",
      `${field} is not a persisted JSON object`,
    );
  }
  return value as Record<string, unknown>;
}

function mapPendingWork(value: unknown): PendingCheckpointWork | null {
  if (Array.isArray(value) && value.length === 0) return null;
  const pending = jsonRecord(value, "pending_work");
  if (
    typeof pending.kind !== "string"
    || typeof pending.effectId !== "string"
    || typeof pending.expectedVersion !== "number"
  ) {
    throw new InvestigationCheckpointError(
      "persistence_conflict",
      "pending_work does not contain one versioned step",
    );
  }
  return Object.freeze({
    kind: pending.kind as PendingCheckpointWork["kind"],
    effectId: pending.effectId,
    expectedVersion: pending.expectedVersion,
  });
}

function mapCaseHistory(value: unknown): CaseHistoryState {
  const history = jsonRecord(value, "case_history");
  if (
    history.schemaVersion !== 1
    || typeof history.id !== "string"
    || typeof history.investigationId !== "string"
    || (history.status !== "open" && history.status !== "completed" && history.status !== "incomplete")
    || typeof history.initiatingObservationId !== "string"
    || !Array.isArray(history.participantMateIds)
    || !Array.isArray(history.evidenceItemIds)
    || !Array.isArray(history.decisions)
    || !Array.isArray(history.memoryDecisions)
    || !Array.isArray(history.continuityEffects)
    || !Array.isArray(history.preservedStateReasons)
    || !Array.isArray(history.unresolvedQuestions)
    || typeof history.createdAt !== "string"
    || typeof history.updatedAt !== "string"
  ) {
    throw new InvestigationCheckpointError(
      "persistence_conflict",
      "case_history does not match the persisted Case History shape",
    );
  }
  return value as CaseHistoryState;
}

function mapInvestigation(row: InvestigationWithCheckpointRow): InvestigationCheckpointRecord {
  if (row.version !== row.checkpoint_version) {
    throw new InvestigationCheckpointError(
      "persistence_conflict",
      "Investigation and checkpoint versions disagree",
    );
  }
  const effects = Array.isArray(row.completed_effect_ids)
    ? row.completed_effect_ids.filter((value): value is string => typeof value === "string")
    : [];
  return Object.freeze({
    investigationId: row.id,
    organizationId: row.organization_id,
    environmentId: row.environment_id,
    version: row.version,
    status: row.status,
    question: row.question,
    initiatingObservationId: row.initiating_observation_id,
    payload: row.payload,
    caseHistory: mapCaseHistory(row.case_history),
    pendingWork: mapPendingWork(row.pending_work),
    completedEffectIds: Object.freeze(effects),
    retryState: Object.freeze(jsonRecord(row.retry_state, "retry_state")),
    outcomeState: row.outcome_state,
    startedAt: isoTimestamp(row.started_at),
    endedAt: row.ended_at === null ? null : isoTimestamp(row.ended_at),
    updatedAt: isoTimestamp(row.checkpoint_updated_at),
  });
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function equivalentObservation(
  existing: ObservationRecord,
  envelope: ObservationEnvelope,
): boolean {
  return existing.providerId === envelope.providerId
    && existing.providerKind === envelope.providerKind
    && existing.sourceIdentity === envelope.sourceIdentity
    && existing.sourceObservationId === envelope.sourceObservationId
    && existing.sourceTimeStatus === envelope.sourceTimeStatus
    && existing.sourceTime === envelope.sourceTime
    && existing.observationType === envelope.observationType
    && canonicalJson(existing.fact) === canonicalJson(envelope.fact)
    && canonicalJson(existing.mediaIds) === canonicalJson(envelope.mediaIds)
    && existing.idempotencyKey === envelope.idempotencyKey;
}

class PgOrganizationRepository implements OrganizationRepository {
  constructor(
    private readonly client: TransactionClient,
    private readonly organizationId: string,
  ) {}

  async getCurrent(): Promise<OrganizationRecord | null> {
    const result = await this.client.query<OrganizationRow>(`
      SELECT id, name, status
      FROM app.organization
      WHERE id = $1
    `, [this.organizationId]);
    return result.rows[0] ?? null;
  }
}

class PgEnvironmentRepository implements EnvironmentRepository {
  constructor(
    private readonly client: TransactionClient,
    private readonly context: VerifiedPrincipalContext,
  ) {}

  async listAuthorized(): Promise<readonly EnvironmentRecord[]> {
    const result = await this.client.query<EnvironmentRow>(`
      SELECT id, organization_id, name, status
      FROM app.environment
      WHERE organization_id = $1
        AND id = ANY($2::uuid[])
      ORDER BY name, id
    `, [this.context.organizationId, [...this.context.environmentIds]]);
    return result.rows.map(mapEnvironment);
  }
}

class PgMateRepository implements MateRepository {
  constructor(
    private readonly client: TransactionClient,
    private readonly organizationId: string,
  ) {}

  async list(): Promise<readonly MateRecord[]> {
    const result = await this.client.query<MateRow>(`
      SELECT id, organization_id, display_name, profile, continuity, version
      FROM app.mate
      WHERE organization_id = $1
      ORDER BY display_name, id
    `, [this.organizationId]);
    return result.rows.map(mapMate);
  }

  async findById(id: string): Promise<MateRecord | null> {
    const result = await this.client.query<MateRow>(`
      SELECT id, organization_id, display_name, profile, continuity, version
      FROM app.mate
      WHERE organization_id = $1
        AND id = $2
    `, [this.organizationId, id]);
    const row = result.rows[0];
    return row ? mapMate(row) : null;
  }
}

class PgProviderRepository implements ProviderRepository {
  constructor(
    private readonly client: TransactionClient,
    private readonly context: VerifiedPrincipalContext,
  ) {}

  async listByEnvironment(environmentId: string): Promise<readonly ProviderRecord[]> {
    if (!this.context.environmentIds.includes(environmentId)) {
      return [];
    }

    const result = await this.client.query<ProviderRow>(`
      SELECT
        id,
        organization_id,
        environment_id,
        kind,
        display_alias,
        status,
        version
      FROM app.provider
      WHERE organization_id = $1
        AND environment_id = $2
      ORDER BY display_alias, id
    `, [this.context.organizationId, environmentId]);
    return result.rows.map(mapProvider);
  }
}

const observationColumns = `
  id,
  organization_id,
  environment_id,
  provider_id,
  provider_kind,
  source_identity,
  source_observation_id,
  source_time_status,
  source_time,
  received_at,
  observation_type,
  fact,
  media_ids,
  idempotency_key
`;

const investigationCheckpointColumns = `
  investigation.id,
  investigation.organization_id,
  investigation.environment_id,
  investigation.status,
  investigation.question,
  investigation.initiating_observation_id,
  investigation.version,
  investigation.payload,
  investigation.case_history,
  investigation.started_at,
  investigation.ended_at,
  investigation.updated_at,
  checkpoint.investigation_id,
  checkpoint.version AS checkpoint_version,
  checkpoint.current_step,
  checkpoint.pending_work,
  checkpoint.completed_effect_ids,
  checkpoint.retry_state,
  checkpoint.outcome_state,
  checkpoint.updated_at AS checkpoint_updated_at
`;

class PgObservationRepository implements ObservationRepository {
  constructor(
    private readonly client: TransactionClient,
    private readonly context: VerifiedPrincipalContext,
  ) {}

  async ingest(envelope: ObservationEnvelope): Promise<ObservationIngestResult> {
    if (
      this.context.principalType !== "environment_gateway"
      || this.context.operation !== "observation_ingest"
      || this.context.environmentIds.length !== 1
    ) {
      throw new ObservationIngestError(
        "principal_not_authorized",
        "Observation ingest requires an authenticated Environment Gateway",
      );
    }

    const environmentId = this.context.environmentIds[0];
    if (environmentId === undefined) {
      throw new ObservationIngestError(
        "principal_not_authorized",
        "Observation ingest requires one authorized Environment",
      );
    }

    const provider = await this.client.query<Pick<ProviderRow, "id" | "kind">>(`
      SELECT id, kind
      FROM app.provider
      WHERE organization_id = $1
        AND environment_id = $2
        AND id = $3
    `, [this.context.organizationId, environmentId, envelope.providerId]);
    const providerRow = provider.rows[0];
    if (providerRow === undefined) {
      throw new ObservationIngestError(
        "provider_not_found",
        "Provider is unavailable in the authenticated gateway scope",
      );
    }
    if (providerRow.kind !== envelope.providerKind) {
      throw new ObservationIngestError(
        "provider_kind_mismatch",
        "Observation Provider kind does not match the persisted Provider",
      );
    }

    const inserted = await this.client.query<ObservationRow>(`
      INSERT INTO app.observation (
        organization_id,
        environment_id,
        provider_id,
        provider_kind,
        source_identity,
        source_observation_id,
        source_time_status,
        source_time,
        observation_type,
        fact,
        media_ids,
        idempotency_key
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7, $8::timestamptz, $9, $10::jsonb, $11::jsonb, $12
      )
      ON CONFLICT (organization_id, environment_id, provider_id, idempotency_key)
      DO NOTHING
      RETURNING ${observationColumns}
    `, [
      this.context.organizationId,
      environmentId,
      envelope.providerId,
      envelope.providerKind,
      envelope.sourceIdentity,
      envelope.sourceObservationId ?? null,
      envelope.sourceTimeStatus,
      envelope.sourceTime ?? null,
      envelope.observationType,
      JSON.stringify(envelope.fact),
      JSON.stringify(envelope.mediaIds),
      envelope.idempotencyKey,
    ]);

    const created = inserted.rows[0];
    if (created !== undefined) {
      return Object.freeze({
        disposition: "created" as const,
        observation: mapObservation(created),
      });
    }

    const duplicate = await this.client.query<ObservationRow>(`
      SELECT ${observationColumns}
      FROM app.observation
      WHERE organization_id = $1
        AND environment_id = $2
        AND provider_id = $3
        AND idempotency_key = $4
    `, [
      this.context.organizationId,
      environmentId,
      envelope.providerId,
      envelope.idempotencyKey,
    ]);
    const existingRow = duplicate.rows[0];
    if (existingRow === undefined) {
      throw new Error("Observation idempotency conflict could not be resolved");
    }
    const existing = mapObservation(existingRow);
    if (!equivalentObservation(existing, envelope)) {
      throw new ObservationIngestError(
        "idempotency_conflict",
        "The idempotency key is already bound to a different Observation",
      );
    }

    return Object.freeze({
      disposition: "existing" as const,
      observation: existing,
    });
  }
}

class PgInvestigationRepository implements InvestigationRepository {
  constructor(
    private readonly client: TransactionClient,
    private readonly context: VerifiedPrincipalContext,
  ) {}

  async startFromObservation(input: StartInvestigationInput): Promise<StartInvestigationResult> {
    if (
      this.context.principalType !== "background_agent"
      || this.context.operation !== "investigation_advance"
    ) {
      throw new InvestigationCheckpointError(
        "principal_not_authorized",
        "Investigation creation requires an authorized Background Agent",
      );
    }

    const observation = await this.client.query<{
      id: string;
      environment_id: string;
      provider_kind: "installed_device" | "external_source";
    }>(`
      SELECT id, environment_id, provider_kind
      FROM app.observation
      WHERE organization_id = $1
        AND environment_id = ANY($2::uuid[])
        AND id = $3
    `, [this.context.organizationId, [...this.context.environmentIds], input.observationId]);
    const observationRow = observation.rows[0];
    if (observationRow === undefined || observationRow.provider_kind !== "installed_device") {
      throw new InvestigationCheckpointError(
        "observation_not_qualifying",
        "A qualifying persisted physical Observation is required",
      );
    }

    const participants = await this.client.query<{ id: string }>(`
      SELECT id
      FROM app.mate
      WHERE organization_id = $1
        AND id = ANY($2::uuid[])
      ORDER BY id
    `, [this.context.organizationId, [...input.participantMateIds]]);
    if (participants.rows.length !== input.participantMateIds.length) {
      throw new InvestigationCheckpointError(
        "participants_not_found",
        "Every participant must be a Mate in the Investigation Organization",
      );
    }

    const participantMateIds = Object.freeze([...input.participantMateIds]);
    const payload = Object.freeze({
      schemaVersion: 1,
      participantMateIds,
      evidenceItemIds: Object.freeze([input.observationId]),
      interpretations: Object.freeze([]),
      decisions: Object.freeze([]),
      memoryDecisions: Object.freeze([]),
      continuityEffects: Object.freeze([]),
      preservedStateReasons: Object.freeze([]),
      caseHistoryId: input.caseHistoryId,
    });
    const caseHistory: CaseHistoryState = Object.freeze({
      schemaVersion: 1,
      id: input.caseHistoryId,
      investigationId: input.investigationId,
      status: "open",
      initiatingObservationId: input.observationId,
      participantMateIds,
      evidenceItemIds: Object.freeze([input.observationId]),
      decisions: Object.freeze([]),
      memoryDecisions: Object.freeze([]),
      continuityEffects: Object.freeze([]),
      preservedStateReasons: Object.freeze([]),
      unresolvedQuestions: Object.freeze([]),
      createdAt: input.now,
      updatedAt: input.now,
    });
    const pendingWork: PendingCheckpointWork = Object.freeze({
      kind: "begin_interpretation",
      effectId: `investigation:${input.investigationId}:begin_interpretation`,
      expectedVersion: 1,
    });

    const inserted = await this.client.query<{ id: string }>(`
      INSERT INTO app.investigation (
        id,
        organization_id,
        environment_id,
        status,
        question,
        initiating_observation_id,
        version,
        payload,
        case_history,
        started_at,
        updated_at
      ) VALUES ($1, $2, $3, 'gathering', $4, $5, 1, $6::jsonb, $7::jsonb, $8::timestamptz, $8::timestamptz)
      ON CONFLICT (organization_id, environment_id, initiating_observation_id)
      DO NOTHING
      RETURNING id
    `, [
      input.investigationId,
      this.context.organizationId,
      observationRow.environment_id,
      input.question,
      input.observationId,
      JSON.stringify(payload),
      JSON.stringify(caseHistory),
      input.now,
    ]);

    if (inserted.rows[0] !== undefined) {
      await this.client.query(`
        INSERT INTO app.processing_checkpoint (
          investigation_id,
          organization_id,
          environment_id,
          version,
          current_step,
          pending_work,
          completed_effect_ids,
          retry_state,
          outcome_state,
          created_at,
          updated_at
        ) VALUES ($1, $2, $3, 1, 'begin_interpretation', $4::jsonb, '[]'::jsonb, '{}'::jsonb, NULL, $5::timestamptz, $5::timestamptz)
      `, [
        input.investigationId,
        this.context.organizationId,
        observationRow.environment_id,
        JSON.stringify(pendingWork),
        input.now,
      ]);
      const created = await this.findById(input.investigationId);
      if (created === null) {
        throw new InvestigationCheckpointError(
          "persistence_conflict",
          "Committed Investigation checkpoint could not be reloaded",
        );
      }
      return Object.freeze({ disposition: "created" as const, investigation: created });
    }

    const existing = await this.findByObservation(input.observationId, observationRow.environment_id);
    if (existing === null) {
      throw new InvestigationCheckpointError(
        "persistence_conflict",
        "Concurrent Investigation creation could not be resolved",
      );
    }
    const existingParticipants = jsonRecord(existing.payload, "payload").participantMateIds;
    if (
      existing.question !== input.question
      || canonicalJson(existingParticipants) !== canonicalJson(participantMateIds)
    ) {
      throw new InvestigationCheckpointError(
        "already_started_conflict",
        "The Observation already started an Investigation with different inputs",
      );
    }
    return Object.freeze({ disposition: "existing" as const, investigation: existing });
  }

  async findById(investigationId: string): Promise<InvestigationCheckpointRecord | null> {
    const result = await this.client.query<InvestigationWithCheckpointRow>(`
      SELECT ${investigationCheckpointColumns}
      FROM app.investigation AS investigation
      JOIN app.processing_checkpoint AS checkpoint
        ON checkpoint.organization_id = investigation.organization_id
       AND checkpoint.environment_id = investigation.environment_id
       AND checkpoint.investigation_id = investigation.id
      WHERE investigation.organization_id = $1
        AND investigation.environment_id = ANY($2::uuid[])
        AND investigation.id = $3
    `, [this.context.organizationId, [...this.context.environmentIds], investigationId]);
    const row = result.rows[0];
    return row === undefined ? null : mapInvestigation(row);
  }

  async advance(input: AdvanceInvestigationInput): Promise<InvestigationCheckpointRecord> {
    if (
      this.context.principalType !== "background_agent"
      || this.context.operation !== "investigation_advance"
    ) {
      throw new InvestigationCheckpointError(
        "principal_not_authorized",
        "Investigation advancement requires an authorized Background Agent",
      );
    }

    const locked = await this.client.query<InvestigationWithCheckpointRow>(`
      SELECT ${investigationCheckpointColumns}
      FROM app.investigation AS investigation
      JOIN app.processing_checkpoint AS checkpoint
        ON checkpoint.organization_id = investigation.organization_id
       AND checkpoint.environment_id = investigation.environment_id
       AND checkpoint.investigation_id = investigation.id
      WHERE investigation.organization_id = $1
        AND investigation.environment_id = ANY($2::uuid[])
        AND investigation.id = $3
      FOR UPDATE OF investigation, checkpoint
    `, [this.context.organizationId, [...this.context.environmentIds], input.investigationId]);
    const row = locked.rows[0];
    if (row === undefined) {
      throw new InvestigationCheckpointError(
        "investigation_not_found",
        "Investigation is unavailable in the authorized scope",
      );
    }
    const current = mapInvestigation(row);
    const plan = planInvestigationTransition(
      current,
      input.expectedVersion,
      input.transition,
      input.now,
    );

    const investigationUpdate = await this.client.query<{ id: string }>(`
      UPDATE app.investigation
      SET status = $1,
          version = $2,
          case_history = $3::jsonb,
          ended_at = $4::timestamptz,
          updated_at = $5::timestamptz
      WHERE organization_id = $6
        AND environment_id = $7
        AND id = $8
        AND version = $9
      RETURNING id
    `, [
      plan.status,
      plan.nextVersion,
      JSON.stringify(plan.caseHistory),
      plan.endedAt,
      plan.updatedAt,
      current.organizationId,
      current.environmentId,
      current.investigationId,
      plan.expectedVersion,
    ]);
    if (investigationUpdate.rows[0] === undefined) {
      throw new InvestigationCheckpointError(
        "version_conflict",
        "Investigation changed before the transition could commit",
      );
    }

    const checkpointUpdate = await this.client.query<{ investigation_id: string }>(`
      UPDATE app.processing_checkpoint
      SET version = $1,
          current_step = $2,
          pending_work = $3::jsonb,
          completed_effect_ids = $4::jsonb,
          outcome_state = $5,
          updated_at = $6::timestamptz
      WHERE organization_id = $7
        AND environment_id = $8
        AND investigation_id = $9
        AND version = $10
      RETURNING investigation_id
    `, [
      plan.nextVersion,
      plan.pendingWork?.kind ?? plan.status,
      JSON.stringify(plan.pendingWork ?? []),
      JSON.stringify(plan.completedEffectIds),
      plan.outcomeState,
      plan.updatedAt,
      current.organizationId,
      current.environmentId,
      current.investigationId,
      plan.expectedVersion,
    ]);
    if (checkpointUpdate.rows[0] === undefined) {
      throw new InvestigationCheckpointError(
        "version_conflict",
        "Checkpoint changed before the transition could commit",
      );
    }

    const updated = await this.findById(input.investigationId);
    if (updated === null) {
      throw new InvestigationCheckpointError(
        "persistence_conflict",
        "Updated Investigation checkpoint could not be reloaded",
      );
    }
    return updated;
  }

  private async findByObservation(
    observationId: string,
    environmentId: string,
  ): Promise<InvestigationCheckpointRecord | null> {
    const result = await this.client.query<InvestigationWithCheckpointRow>(`
      SELECT ${investigationCheckpointColumns}
      FROM app.investigation AS investigation
      JOIN app.processing_checkpoint AS checkpoint
        ON checkpoint.organization_id = investigation.organization_id
       AND checkpoint.environment_id = investigation.environment_id
       AND checkpoint.investigation_id = investigation.id
      WHERE investigation.organization_id = $1
        AND investigation.environment_id = $2
        AND investigation.initiating_observation_id = $3
    `, [this.context.organizationId, environmentId, observationId]);
    const row = result.rows[0];
    return row === undefined ? null : mapInvestigation(row);
  }
}

export function createTenantRepositories(
  client: TransactionClient,
  context: VerifiedPrincipalContext,
): TenantRepositories {
  if (client[repositoryTransaction] !== true) {
    throw new TypeError(
      "Tenant repositories require a transaction-bound client from TenantTransactionRunner",
    );
  }

  return Object.freeze({
    organizations: new PgOrganizationRepository(client, context.organizationId),
    environments: new PgEnvironmentRepository(client, context),
    mates: new PgMateRepository(client, context.organizationId),
    providers: new PgProviderRepository(client, context),
    observations: new PgObservationRepository(client, context),
    investigations: new PgInvestigationRepository(client, context),
  });
}
