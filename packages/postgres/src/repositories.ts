import type { PoolClient, QueryResultRow } from "pg";
import {
  createCharacterTurnInput,
  createFactualObservation,
  environmentId,
  factualRecordId,
  mateId,
  memoryId,
  observationId,
  organizationId,
  providerId,
  validateCharacterInterpretation,
  type CharacterInterpretation,
  type CharacterTurnInput,
  type FactField,
  type JsonPrimitive,
  type JsonValue,
  type Mate,
  type PhysicalActionPolicyContext,
  type PhysicalActionProposalDecision,
  type PhysicalActionProposalInput,
} from "@dead-reckoning/domain";
import { PgWorldRepository, type WorldRepository } from "./world-repository.js";
import { PgCharacterTurnRepository, type CharacterTurnRepository } from "./character-turn-repository.js";
import { PgWorldSetupRepository, type WorldSetupRepository } from "./world-setup-repository.js";
import { PgPendingWorkRepository, type PendingWorkRepository } from "./pending-work.js";
import { PgChannelRepository, type ChannelRepository } from "./channel-repository.js";
import { PgEpisodeRepository, type EpisodeRepository } from "./episode-repository.js";
import { PgControllerRepository, type ControllerRepository } from "./controller-repository.js";
import { PgGatewayRepository, type GatewayRepository } from "./gateway-repository.js";
import { PgDeviceActionRepository, type DeviceActionRepository } from "./device-action-repository.js";
import { PgMovementCapabilityRepository, type MovementCapabilityRepository } from "./movement-capability-repository.js";
import { PgReturnPolicyRepository, type ReturnPolicyRepository } from "./return-policy-repository.js";
import { PgAgentConnectionRepository, type AgentConnectionRepository } from "./agent-connection-repository.js";
import { PgReviewRequestRepository, type ReviewRequestRepository } from "./review-request-repository.js";
import { PgEventInfrastructureRepository, type EventInfrastructureRepository } from "./event-infrastructure.js";
import { PgAgentReadRepository, type AgentReadRepository } from "./agent-read-repository.js";

import { ObservationIngestError } from "./observation-ingest.js";
import {
  assertBoundedReason,
  assertUuid,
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

export type LoadedPhysicalActionPolicyContext = Omit<
  PhysicalActionPolicyContext,
  "selectedAction" | "parameterSchema" | "hardLimits"
>;

export type PersistedActionProposal = PhysicalActionProposalDecision & Readonly<{
  createdAt: string;
  approvalStatus: "pending";
  commandStatus: "not_claimed";
}>;

export interface ActionProposalRepository {
  loadPolicyContext(input: PhysicalActionProposalInput): Promise<LoadedPhysicalActionPolicyContext>;
  persistProposal(
    decision: PhysicalActionProposalDecision,
    now: string,
  ): Promise<PersistedActionProposal>;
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

export type FrozenInferenceSnapshot = Readonly<{
  investigationId: string;
  checkpointVersion: number;
  effectId: string;
  evidenceIds: readonly string[];
  input: CharacterTurnInput;
}>;

export type ApplyInferenceInput = Readonly<{
  snapshot: FrozenInferenceSnapshot;
  interpretation: CharacterInterpretation;
  now: string;
}>;

export type ApplyInferenceResult = Readonly<{
  disposition: "applied" | "stale" | "already_applied";
  state: InvestigationCheckpointRecord;
}>;

export type PendingInvestigationRecord = Readonly<{
  investigationId: string;
  checkpointVersion: number;
}>;

/** What opens a Channel_Case: a question, who is in it, and what it started from, if anything. */
export type OpenFromChannelInput = Readonly<{
  investigationId: string;
  caseHistoryId: string;
  environmentId: string;
  question: string;
  participantMateIds: readonly string[];
  /** The Observation from the opening Mate's own Body that woke it, if any; kept only if no case started from it already. */
  initiatingObservationId: string | null;
  /** The id of the Closed_Case this one reopens, if any. */
  reopens: string | null;
  openedBy: Readonly<{ kind: "mate"; mateId: string } | { kind: "director" }>;
  now: string;
}>;

/** A Channel_Message linked to a Channel_Case. */
export type LinkedCaseMessage = Readonly<{
  id: string;
  senderKind: "mate" | "member" | "director" | "card";
  senderMateId: string | null;
  senderLabel: string;
  body: string;
  observationIds: readonly string[];
  createdAt: string;
  /** Its role in the case, from its structured detail. */
  role: string | null;
}>;

/** The World's open Channel_Case with the messages linked to it, oldest first. */
export type OpenChannelCase = InvestigationCheckpointRecord & Readonly<{ linked: readonly LinkedCaseMessage[] }>;

/** A Channel_Case that has ended. */
export type ClosedChannelCase = Readonly<{
  investigationId: string;
  question: string;
  outcome: "concluded" | "unresolved" | "incomplete";
  reason: string;
  stillUnknown: readonly string[];
  endedAt: string;
  /** Observations it cited and messages linked to it. */
  recordIds: readonly string[];
}>;

export type CaseOutcomeRecord = Readonly<{
  outcome: "concluded" | "unresolved" | "incomplete";
  reason: string;
  stillUnknown: readonly string[];
  positions: readonly unknown[];
  memoryDecisions: readonly unknown[];
}>;

export type CaseRetry = Readonly<{ step: string; attempts: number; lastError: string; at: string }>;

export interface InvestigationRepository {
  startFromObservation(input: StartInvestigationInput): Promise<StartInvestigationResult>;
  /** Opens the World's Channel_Case, or returns the one already open (at most one is open per World). */
  openFromChannel(input: OpenFromChannelInput): Promise<StartInvestigationResult>;
  /** Adds one entry to an open Investigation's Case_History, and the Observation it rests on if one is given. */
  appendCaseEntry(investigationId: string, entry: Readonly<Record<string, unknown>>, evidenceId: string | null): Promise<void>;
  /** Records how an open Channel_Case ended, before it moves to its end status. */
  setCaseOutcome(investigationId: string, outcome: CaseOutcomeRecord): Promise<void>;
  /** Writes a failed attempt into the checkpoint's retry state. Changes nothing else, not even the version. */
  recordRetry(investigationId: string, retry: CaseRetry): Promise<void>;
  /** The World's open Channel_Case, or null. */
  openChannelCase(environmentId: string): Promise<OpenChannelCase | null>;
  /** Channel_Cases that ended at or after `since`, newest first. */
  closedChannelCases(environmentId: string, since: string, limit: number): Promise<readonly ClosedChannelCase[]>;
  findById(investigationId: string): Promise<InvestigationCheckpointRecord | null>;
  listPending(): Promise<readonly PendingInvestigationRecord[]>;
  advance(input: AdvanceInvestigationInput): Promise<InvestigationCheckpointRecord>;
  loadFrozenInferenceSnapshot(
    investigationId: string,
    expectedVersion: number,
  ): Promise<FrozenInferenceSnapshot | null>;
  applyInference(input: ApplyInferenceInput): Promise<ApplyInferenceResult>;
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
  actions: ActionProposalRepository;
  observations: ObservationRepository;
  investigations: InvestigationRepository;
  world: WorldRepository;
  characterTurns: CharacterTurnRepository;
  worldSetup: WorldSetupRepository;
  episodes: EpisodeRepository;
  pendingWork: PendingWorkRepository;
  channel: ChannelRepository;
  controller: ControllerRepository;
  gateways: GatewayRepository;
  deviceActions: DeviceActionRepository;
  movementCapability: MovementCapabilityRepository;
  returnPolicy: ReturnPolicyRepository;
  agentConnections: AgentConnectionRepository;
  /** An Administrator's view of Agent Connections' Review Requests, and deciding them. */
  reviewRequests: ReviewRequestRepository;
  events: EventInfrastructureRepository;
  /** The Animates MCP read tools; only an authorized Agent Client can use them. */
  agentReads: AgentReadRepository;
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

type PhysicalActionProviderRow = ProviderRow & {
  has_installed_device: boolean;
};

type ProviderCapabilityRow = QueryResultRow & {
  id: string;
  organization_id: string;
  environment_id: string;
  provider_id: string;
  name: string;
  kind: "read" | "query" | "physical_action" | "external_write";
  status: "available" | "unavailable" | "unverified";
  limitations: unknown;
};

type PermissionRow = QueryResultRow & {
  organization_id: string;
  environment_id: string;
  mate_id: string;
  provider_id: string;
  capability_id: string;
  operation: "read" | "query" | "request_action";
  status: "active" | "inactive" | "revoked";
};

type ActionProposalRow = QueryResultRow & {
  created_at: Date | string;
  approval_status: "pending";
  command_status: "not_claimed";
  blocked_reason: string | null;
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
  initiating_observation_id: string | null;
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
    || (history.initiatingObservationId !== null && typeof history.initiatingObservationId !== "string")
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

function uuids(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String);
  if (typeof value === "string" && value.startsWith("{")) return value.slice(1, -1).split(",").filter(Boolean);
  return [];
}

function stringArray(value: unknown, field: string): readonly string[] {
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string")) {
    throw new InvestigationCheckpointError(
      "persistence_conflict",
      `${field} is not a persisted string array`,
    );
  }
  return Object.freeze([...value] as string[]);
}

function persistedMate(row: MateRow): Mate {
  const profile = jsonRecord(row.profile, "mate.profile") as unknown as Mate["profile"];
  const continuity = jsonRecord(row.continuity, "mate.continuity") as unknown as Mate["continuity"];
  const value: Mate = {
    id: mateId(row.id),
    organizationId: organizationId(row.organization_id),
    profile,
    continuity,
    version: row.version,
  };
  if (value.profile.mateId !== value.id || !Array.isArray(value.continuity.memories)) {
    throw new InvestigationCheckpointError(
      "persistence_conflict",
      "Persisted Mate profile or continuity is invalid",
    );
  }
  return deepFreeze(value);
}

function persistedFactualObservation(
  row: ObservationRow & { display_alias: string },
): ReturnType<typeof createFactualObservation> {
  const fact = jsonRecord(row.fact, "observation.fact");
  const summary = typeof fact.summary === "string" && fact.summary.trim().length > 0
    ? fact.summary.trim()
    : `${row.observation_type} observation from ${row.display_alias}`;
  const nestedFacts = Array.isArray(fact.facts)
    ? fact.facts.flatMap((entry): FactField[] => {
        if (entry === null || typeof entry !== "object" || Array.isArray(entry)) return [];
        const candidate = entry as Record<string, unknown>;
        if (typeof candidate.name !== "string" || !isJsonPrimitive(candidate.value)) return [];
        return [{
          name: candidate.name,
          value: candidate.value,
          ...(typeof candidate.unit === "string" ? { unit: candidate.unit } : {}),
        }];
      })
    : [];
  const scalarFacts = Object.entries(fact).flatMap(([name, value]): FactField[] =>
    name !== "summary" && name !== "facts" && isJsonPrimitive(value)
      ? [{ name, value }]
      : [],
  );
  const facts = nestedFacts.length > 0
    ? nestedFacts
    : scalarFacts.length > 0
      ? scalarFacts
      : [{ name: "recorded", value: true }];

  return createFactualObservation({
    schemaVersion: 1,
    id: observationId(row.id),
    organizationId: organizationId(row.organization_id),
    environmentId: environmentId(row.environment_id),
    provider: {
      id: providerId(row.provider_id),
      kind: row.provider_kind,
      displayAlias: row.display_alias,
    },
    sourceIdentity: row.source_identity,
    ...(row.source_observation_id === null ? {} : { sourceObservationId: row.source_observation_id }),
    sourceTime: row.source_time_status === "available" && row.source_time !== null
      ? { status: "available", sourceTime: isoTimestamp(row.source_time) }
      : { status: "unavailable" },
    receivedAt: isoTimestamp(row.received_at),
    observationType: row.observation_type,
    summary,
    facts,
  });
}

function isJsonPrimitive(value: unknown): value is JsonPrimitive {
  return value === null || ["string", "number", "boolean"].includes(typeof value);
}

function isInterpretationForMate(value: unknown, expectedMateId: string): boolean {
  return value !== null
    && typeof value === "object"
    && !Array.isArray(value)
    && (value as Record<string, unknown>).mateId === expectedMateId;
}

function validateInferenceForSnapshot(
  snapshot: FrozenInferenceSnapshot,
  interpretation: CharacterInterpretation,
): void {
  if (interpretation.mateId !== snapshot.input.mate.id) {
    throw new InvestigationCheckpointError("invalid_input", "Inference Mate attribution changed");
  }
  const validated = validateCharacterInterpretation(interpretation, {
    participatingMateIds: new Set([snapshot.input.mate.id]),
    factualRecordIds: new Set(snapshot.input.observations.map((item) => factualRecordId(item.id))),
    memoryIds: new Set(snapshot.input.mate.relevantMemories.map((item) => memoryId(item.id))),
  });
  if (
    validated.observationIds.length !== snapshot.evidenceIds.length
    || snapshot.evidenceIds.some((id) => !validated.observationIds.includes(observationId(id)))
  ) {
    throw new InvestigationCheckpointError("invalid_input", "Inference citations changed from the frozen evidence");
  }
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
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

class PgActionProposalRepository implements ActionProposalRepository {
  constructor(
    private readonly client: TransactionClient,
    private readonly context: VerifiedPrincipalContext,
  ) {}

  async loadPolicyContext(input: PhysicalActionProposalInput): Promise<LoadedPhysicalActionPolicyContext> {
    this.assertProposalPrincipal();

    const investigation = await this.client.query<{
      id: string;
      organization_id: string;
      environment_id: string;
    }>(`
      SELECT id, organization_id, environment_id
      FROM app.investigation
      WHERE organization_id = $1
        AND environment_id = ANY($2::uuid[])
        AND id = $3
    `, [this.context.organizationId, [...this.context.environmentIds], input.investigationId]);
    const investigationRow = investigation.rows[0];
    if (investigationRow === undefined) {
      throw new Error("Investigation is unavailable in the authorized action-proposal scope");
    }

    const mate = await this.client.query<Pick<MateRow, "id" | "organization_id">>(`
      SELECT id, organization_id
      FROM app.mate
      WHERE organization_id = $1 AND environment_id = $2 AND id = $3
    `, [this.context.organizationId, investigationRow.environment_id, input.mateId]);
    const mateRow = mate.rows[0];
    if (mateRow === undefined) {
      throw new Error("Mate is unavailable in the authorized action-proposal scope");
    }

    const provider = await this.client.query<PhysicalActionProviderRow>(`
      SELECT
        provider.id,
        provider.organization_id,
        provider.environment_id,
        provider.kind,
        provider.display_alias,
        provider.status,
        provider.version,
        (installed_device.provider_id IS NOT NULL) AS has_installed_device,
        (provider.paused_at IS NOT NULL) AS paused
      FROM app.provider AS provider
      LEFT JOIN app.installed_device AS installed_device
        ON installed_device.organization_id = provider.organization_id
       AND installed_device.environment_id = provider.environment_id
       AND installed_device.provider_id = provider.id
      WHERE provider.organization_id = $1
        AND provider.environment_id = $2
        AND provider.id = $3
    `, [this.context.organizationId, investigationRow.environment_id, input.providerId]);
    const providerRow = provider.rows[0];
    if (providerRow === undefined) {
      throw new Error("Provider is unavailable in the authorized action-proposal scope");
    }

    const capability = await this.client.query<ProviderCapabilityRow>(`
      SELECT id, organization_id, environment_id, provider_id, name, kind, status, limitations
      FROM app.provider_capability
      WHERE organization_id = $1
        AND environment_id = $2
        AND provider_id = $3
        AND id = $4
        AND removed_at IS NULL
    `, [this.context.organizationId, investigationRow.environment_id, input.providerId, input.capabilityId]);
    const capabilityRow = capability.rows[0];
    if (capabilityRow === undefined) {
      throw new Error("Capability is unavailable in the authorized action-proposal scope");
    }

    // Permission is derived from Bodies: a Mate may act through its own Body or
    // a Shared Tool (a device with no Mate), never through another Mate's Body.
    const body = await this.client.query<{ mate_id: string }>(`
      SELECT mate_id FROM app.embodiment
      WHERE organization_id = $1 AND environment_id = $2 AND provider_id = $3
    `, [this.context.organizationId, investigationRow.environment_id, input.providerId]);
    const owner = body.rows[0]?.mate_id;
    // Nothing acts through a paused device.
    const paused = (providerRow as { paused?: boolean }).paused === true;
    const permitted = providerRow.has_installed_device && !paused && (owner === undefined || owner === input.mateId);
    const permissionRow: PermissionRow | undefined = permitted
      ? {
          organization_id: this.context.organizationId,
          environment_id: investigationRow.environment_id,
          mate_id: input.mateId,
          provider_id: input.providerId,
          capability_id: input.capabilityId,
          operation: "request_action",
          status: "active",
        }
      : undefined;
    const limitations = Array.isArray(capabilityRow.limitations)
      ? structuredClone(capabilityRow.limitations) as JsonValue[]
      : [];

    return deepFreeze({
      investigation: {
        id: investigationRow.id,
        organizationId: investigationRow.organization_id,
        environmentId: investigationRow.environment_id,
      },
      mate: { id: mateRow.id, organizationId: mateRow.organization_id },
      provider: {
        id: providerRow.id,
        organizationId: providerRow.organization_id,
        environmentId: providerRow.environment_id,
        kind: providerRow.kind,
        status: providerRow.status,
        displayAlias: providerRow.display_alias,
        hasInstalledDevice: providerRow.has_installed_device,
      },
      capability: {
        id: capabilityRow.id,
        organizationId: capabilityRow.organization_id,
        environmentId: capabilityRow.environment_id,
        providerId: capabilityRow.provider_id,
        name: capabilityRow.name,
        kind: capabilityRow.kind,
        status: capabilityRow.status,
        limitations,
      },
      permission: permissionRow === undefined
        ? null
        : {
            organizationId: permissionRow.organization_id,
            environmentId: permissionRow.environment_id,
            mateId: permissionRow.mate_id,
            providerId: permissionRow.provider_id,
            capabilityId: permissionRow.capability_id,
            operation: permissionRow.operation,
            status: permissionRow.status,
          },
    });
  }

  async persistProposal(
    decision: PhysicalActionProposalDecision,
    now: string,
  ): Promise<PersistedActionProposal> {
    this.assertProposalPrincipal();
    const proposal = decision.proposal;
    const inserted = await this.client.query<ActionProposalRow>(`
      INSERT INTO app.action_record (
        id,
        organization_id,
        environment_id,
        investigation_id,
        mate_id,
        provider_id,
        capability_id,
        action_kind,
        purpose,
        parameters,
        stopping_condition,
        intended_result,
        approval_status,
        command_status,
        blocked_reason,
        created_at,
        updated_at
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7, 'physical_action', $8,
        $9::jsonb, $10::jsonb, $11::jsonb, 'pending', 'not_claimed', $12,
        $13::timestamptz, $13::timestamptz
      )
      RETURNING created_at, approval_status, command_status, blocked_reason
    `, [
      proposal.actionId,
      proposal.organizationId,
      proposal.environmentId,
      proposal.investigationId,
      proposal.mateId,
      proposal.providerId,
      proposal.capabilityId,
      proposal.purpose,
      JSON.stringify(proposal.parameters),
      JSON.stringify(proposal.stoppingCondition),
      JSON.stringify(proposal.intendedObservableResult),
      decision.blockedReason,
      now,
    ]);
    const row = inserted.rows[0];
    if (row === undefined) throw new Error("Action proposal was not persisted");
    if (row.blocked_reason !== decision.blockedReason) {
      throw new Error("Persisted action proposal blocked reason changed");
    }
    return deepFreeze({
      ...decision,
      createdAt: isoTimestamp(row.created_at),
      approvalStatus: row.approval_status,
      commandStatus: row.command_status,
    });
  }

  private assertProposalPrincipal(): void {
    if (
      this.context.principalType !== "background_agent"
      || this.context.operation !== "investigation_advance"
    ) {
      throw new Error("Action proposal requires an authorized Background Agent Investigation transaction");
    }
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

  async openFromChannel(input: OpenFromChannelInput): Promise<StartInvestigationResult> {
    this.assertAgent("investigation_advance", "Opening a case from the Channel requires an authorized Background Agent");
    this.assertWorld(input.environmentId);
    assertBoundedReason(input.question, "question");
    const participants = [...new Set(input.participantMateIds)];
    if (participants.length > 0) {
      const found = await this.client.query<{ id: string }>(`
        SELECT id FROM app.mate WHERE organization_id = $1 AND environment_id = $2 AND id = ANY($3::uuid[])
      `, [this.context.organizationId, input.environmentId, participants]);
      if (found.rows.length !== participants.length) {
        throw new InvestigationCheckpointError("participants_not_found", "Every participant must be a Mate in this World");
      }
    }
    // An Observation that already started a case cannot start a second one: this case cites it instead.
    let initiating: string | null = null;
    if (input.initiatingObservationId !== null) {
      const taken = await this.client.query<{ taken: boolean; seen: boolean }>(`
        SELECT EXISTS (SELECT 1 FROM app.investigation WHERE organization_id = $1 AND environment_id = $2 AND initiating_observation_id = $3) AS taken,
               EXISTS (SELECT 1 FROM app.observation WHERE organization_id = $1 AND environment_id = $2 AND id = $3) AS seen
      `, [this.context.organizationId, input.environmentId, input.initiatingObservationId]);
      if (taken.rows[0]?.seen !== true) {
        throw new InvestigationCheckpointError("observation_not_qualifying", "The initiating Observation is not in this World");
      }
      if (taken.rows[0]?.taken !== true) initiating = input.initiatingObservationId;
    }
    const cited = input.initiatingObservationId === null ? [] : [input.initiatingObservationId];
    const participantMateIds = Object.freeze([...participants]);
    const payload = Object.freeze({
      schemaVersion: 1,
      origin: "channel",
      openedBy: input.openedBy,
      participantMateIds,
      evidenceItemIds: Object.freeze([...cited]),
      interpretations: Object.freeze([]),
      decisions: Object.freeze([]),
      memoryDecisions: Object.freeze([]),
      continuityEffects: Object.freeze([]),
      preservedStateReasons: Object.freeze([]),
      caseHistoryId: input.caseHistoryId,
      ...(input.reopens === null ? {} : { reopens: input.reopens }),
    });
    const caseHistory: CaseHistoryState = Object.freeze({
      schemaVersion: 1,
      id: input.caseHistoryId,
      investigationId: input.investigationId,
      status: "open",
      initiatingObservationId: initiating,
      participantMateIds,
      evidenceItemIds: Object.freeze([...cited]),
      decisions: Object.freeze([]),
      memoryDecisions: Object.freeze([]),
      continuityEffects: Object.freeze([]),
      preservedStateReasons: Object.freeze([]),
      unresolvedQuestions: Object.freeze([]),
      createdAt: input.now,
      updatedAt: input.now,
    });
    // The case starts at the decision step and stays there: the gateway's interpretation steps are not for it.
    const pendingWork: PendingCheckpointWork = Object.freeze({
      kind: "make_decision",
      effectId: `investigation:${input.investigationId}:make_decision`,
      expectedVersion: 1,
    });
    const inserted = await this.client.query<{ id: string }>(`
      INSERT INTO app.investigation (
        id, organization_id, environment_id, status, question, initiating_observation_id,
        version, payload, case_history, started_at, updated_at
      ) VALUES ($1, $2, $3, 'deciding', $4, $5, 1, $6::jsonb, $7::jsonb, $8::timestamptz, $8::timestamptz)
      ON CONFLICT (organization_id, environment_id) WHERE ended_at IS NULL AND payload->>'origin' = 'channel'
      DO NOTHING
      RETURNING id
    `, [
      input.investigationId, this.context.organizationId, input.environmentId, input.question.trim(),
      initiating, JSON.stringify(payload), JSON.stringify(caseHistory), input.now,
    ]);
    if (inserted.rows[0] !== undefined) {
      await this.client.query(`
        INSERT INTO app.processing_checkpoint (
          investigation_id, organization_id, environment_id, version, current_step, pending_work,
          completed_effect_ids, retry_state, outcome_state, created_at, updated_at
        ) VALUES ($1, $2, $3, 1, 'make_decision', $4::jsonb, '[]'::jsonb, '{}'::jsonb, NULL, $5::timestamptz, $5::timestamptz)
      `, [input.investigationId, this.context.organizationId, input.environmentId, JSON.stringify(pendingWork), input.now]);
      const created = await this.findById(input.investigationId);
      if (created === null) {
        throw new InvestigationCheckpointError("persistence_conflict", "Committed Channel_Case could not be reloaded");
      }
      return Object.freeze({ disposition: "created" as const, investigation: created });
    }
    const existing = await this.openChannelCase(input.environmentId);
    if (existing === null) {
      throw new InvestigationCheckpointError("persistence_conflict", "Concurrent Channel_Case creation could not be resolved");
    }
    return Object.freeze({ disposition: "existing" as const, investigation: existing });
  }

  async appendCaseEntry(investigationId: string, entry: Readonly<Record<string, unknown>>, evidenceId: string | null): Promise<void> {
    this.assertAgent("character_write", "Adding to a Case_History requires the World's character agent");
    assertUuid(investigationId, "investigationId");
    if (evidenceId !== null) assertUuid(evidenceId, "evidenceId");
    const open = await this.client.query<{ id: string }>(`
      SELECT id FROM app.investigation
      WHERE organization_id = $1 AND environment_id = ANY($2::uuid[]) AND id = $3 AND ended_at IS NULL
    `, [this.context.organizationId, [...this.context.environmentIds], investigationId]);
    if (open.rows[0] === undefined) {
      throw new InvestigationCheckpointError("investigation_not_found", "No open Investigation in the authorized scope");
    }
    await this.client.query("SELECT app.append_case_history($1::uuid, $2::jsonb, $3::uuid)", [investigationId, JSON.stringify(entry), evidenceId]);
  }

  async setCaseOutcome(investigationId: string, outcome: CaseOutcomeRecord): Promise<void> {
    this.assertAgent("character_write", "Recording how a case ended requires the World's character agent");
    assertUuid(investigationId, "investigationId");
    assertBoundedReason(outcome.reason, "reason");
    const result = await this.client.query<{ done: boolean }>(
      "SELECT app.set_case_outcome($1::uuid, $2, $3, $4::jsonb, $5::jsonb, $6::jsonb) AS done",
      [investigationId, outcome.outcome, outcome.reason, JSON.stringify(outcome.stillUnknown), JSON.stringify(outcome.positions),
        JSON.stringify(outcome.memoryDecisions)],
    );
    if (result.rows[0]?.done !== true) {
      throw new InvestigationCheckpointError("investigation_not_found", "No open Channel_Case in the authorized scope");
    }
  }

  async recordRetry(investigationId: string, retry: CaseRetry): Promise<void> {
    this.assertAgent("investigation_advance", "Recording a retry requires an authorized Background Agent");
    assertUuid(investigationId, "investigationId");
    // Not the version and not the time: a retry note must never make a concurrent advance fail.
    await this.client.query(`
      UPDATE app.processing_checkpoint SET retry_state = $4::jsonb
      WHERE organization_id = $1 AND environment_id = ANY($2::uuid[]) AND investigation_id = $3
        AND outcome_state IS DISTINCT FROM 'completed' AND outcome_state IS DISTINCT FROM 'incomplete'
    `, [this.context.organizationId, [...this.context.environmentIds], investigationId,
      JSON.stringify({ step: retry.step.slice(0, 80), attempts: retry.attempts, lastError: retry.lastError.slice(0, 500), at: retry.at })]);
  }

  async openChannelCase(environmentId: string): Promise<OpenChannelCase | null> {
    this.assertWorld(environmentId);
    const result = await this.client.query<InvestigationWithCheckpointRow>(`
      SELECT ${investigationCheckpointColumns}
      FROM app.investigation AS investigation
      JOIN app.processing_checkpoint AS checkpoint
        ON checkpoint.organization_id = investigation.organization_id
       AND checkpoint.environment_id = investigation.environment_id
       AND checkpoint.investigation_id = investigation.id
      WHERE investigation.organization_id = $1 AND investigation.environment_id = $2
        AND investigation.ended_at IS NULL AND investigation.payload->>'origin' = 'channel'
    `, [this.context.organizationId, environmentId]);
    const row = result.rows[0];
    if (row === undefined) return null;
    const linked = await this.client.query<QueryResultRow>(`
      SELECT id, sender_kind, sender_mate_id, sender_label, body, observation_ids, created_at, request->'case'->>'role' AS role
      FROM app.channel_message
      WHERE organization_id = $1 AND environment_id = $2 AND investigation_id = $3
      ORDER BY sequence LIMIT 300
    `, [this.context.organizationId, environmentId, row.id]);
    return Object.freeze({
      ...mapInvestigation(row),
      linked: Object.freeze(linked.rows.map((message): LinkedCaseMessage => Object.freeze({
        id: String(message.id),
        senderKind: message.sender_kind as LinkedCaseMessage["senderKind"],
        senderMateId: message.sender_mate_id === null ? null : String(message.sender_mate_id),
        senderLabel: String(message.sender_label),
        body: String(message.body),
        observationIds: Object.freeze(uuids(message.observation_ids)),
        createdAt: isoTimestamp(message.created_at as Date | string),
        role: typeof message.role === "string" ? message.role : null,
      }))),
    });
  }

  async closedChannelCases(environmentId: string, since: string, limit: number): Promise<readonly ClosedChannelCase[]> {
    this.assertWorld(environmentId);
    const cases = await this.client.query<QueryResultRow>(`
      SELECT id, question, case_history, ended_at
      FROM app.investigation
      WHERE organization_id = $1 AND environment_id = $2 AND ended_at >= $3::timestamptz AND payload->>'origin' = 'channel'
      ORDER BY ended_at DESC, id LIMIT $4
    `, [this.context.organizationId, environmentId, since, Math.max(1, Math.min(limit, 50))]);
    if (cases.rows.length === 0) return Object.freeze([]);
    const messages = await this.client.query<QueryResultRow>(`
      SELECT id, investigation_id, observation_ids FROM app.channel_message
      WHERE organization_id = $1 AND environment_id = $2 AND investigation_id = ANY($3::uuid[])
    `, [this.context.organizationId, environmentId, cases.rows.map((row) => row.id as string)]);
    return Object.freeze(cases.rows.map((row): ClosedChannelCase => {
      const history = row.case_history as Record<string, unknown>;
      const completion = history.completion as Record<string, unknown> | undefined;
      const outcome = history.outcome === "concluded" || history.outcome === "unresolved" || history.outcome === "incomplete"
        ? history.outcome : history.status === "incomplete" ? "incomplete" : "unresolved";
      const mine = messages.rows.filter((message) => message.investigation_id === row.id);
      const strings = (value: unknown) => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);
      return Object.freeze({
        investigationId: String(row.id),
        question: String(row.question),
        outcome,
        reason: typeof history.outcomeReason === "string" ? history.outcomeReason : typeof completion?.reason === "string" ? completion.reason : "",
        stillUnknown: Object.freeze(strings(history.unresolvedQuestions)),
        endedAt: isoTimestamp(row.ended_at as Date | string),
        recordIds: Object.freeze([...new Set([
          ...strings(history.evidenceItemIds),
          ...mine.map((message) => String(message.id)),
          ...mine.flatMap((message) => uuids(message.observation_ids)),
        ])]),
      });
    }));
  }

  private assertAgent(operation: string, message: string): void {
    if (this.context.principalType !== "background_agent" || this.context.operation !== operation) {
      throw new InvestigationCheckpointError("principal_not_authorized", message);
    }
  }

  private assertWorld(environmentId: string): void {
    if (!this.context.environmentIds.includes(environmentId)) {
      throw new InvestigationCheckpointError("principal_not_authorized", "That World is outside the current principal scope");
    }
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

  async listPending(): Promise<readonly PendingInvestigationRecord[]> {
    if (
      this.context.principalType !== "environment_gateway"
      || this.context.operation !== "pending_work"
      || this.context.environmentIds.length !== 1
    ) {
      throw new InvestigationCheckpointError(
        "principal_not_authorized",
        "Pending Investigation work requires an authorized Environment Gateway",
      );
    }

    const result = await this.client.query<{
      investigation_id: string;
      checkpoint_version: number;
    }>(`
      SELECT
        checkpoint.investigation_id,
        checkpoint.version AS checkpoint_version
      FROM app.processing_checkpoint AS checkpoint
      JOIN app.investigation AS investigation
        ON investigation.organization_id = checkpoint.organization_id
       AND investigation.environment_id = checkpoint.environment_id
       AND investigation.id = checkpoint.investigation_id
      WHERE checkpoint.organization_id = $1
        AND checkpoint.environment_id = $2
        AND checkpoint.outcome_state IS NULL
        AND jsonb_typeof(checkpoint.pending_work) = 'object'
        -- A Channel_Case is the Channel's own work: no gateway lists or advances it.
        AND investigation.payload->>'origin' IS DISTINCT FROM 'channel'
      ORDER BY checkpoint.updated_at, checkpoint.investigation_id
    `, [this.context.organizationId, this.context.environmentIds[0]]);

    return Object.freeze(result.rows.map((row) => Object.freeze({
      investigationId: row.investigation_id,
      checkpointVersion: row.checkpoint_version,
    })));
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

  async loadFrozenInferenceSnapshot(
    investigationId: string,
    expectedVersion: number,
  ): Promise<FrozenInferenceSnapshot | null> {
    this.assertInferencePrincipal();
    const current = await this.findById(investigationId);
    if (
      current === null
      || current.version !== expectedVersion
      || current.status !== "interpreting"
      || current.pendingWork?.kind !== "interpret_mate"
    ) {
      return null;
    }

    const payload = jsonRecord(current.payload, "payload");
    const participantMateIds = stringArray(payload.participantMateIds, "payload.participantMateIds");
    const evidenceIds = stringArray(payload.evidenceItemIds, "payload.evidenceItemIds");
    const interpretations = Array.isArray(payload.interpretations) ? payload.interpretations : [];
    const interpretedMateIds = new Set(
      interpretations.flatMap((value) => {
        if (value !== null && typeof value === "object" && !Array.isArray(value)) {
          const candidate = (value as Record<string, unknown>).mateId;
          return typeof candidate === "string" ? [candidate] : [];
        }
        return [];
      }),
    );
    const pendingMateId = participantMateIds.find((id) => !interpretedMateIds.has(id));
    if (pendingMateId === undefined || evidenceIds.length === 0) {
      throw new InvestigationCheckpointError(
        "persistence_conflict",
        "Pending interpretation has no unresolved Mate or evidence",
      );
    }

    const mateResult = await this.client.query<MateRow>(`
      SELECT id, organization_id, display_name, profile, continuity, version
      FROM app.mate
      WHERE organization_id = $1 AND id = $2
    `, [current.organizationId, pendingMateId]);
    const mateRow = mateResult.rows[0];
    if (mateRow === undefined) {
      throw new InvestigationCheckpointError("participants_not_found", "Pending Mate is unavailable");
    }

    const observationResult = await this.client.query<ObservationRow & { display_alias: string }>(`
      SELECT observation.*, provider.display_alias
      FROM app.observation AS observation
      JOIN app.provider AS provider
        ON provider.organization_id = observation.organization_id
       AND provider.environment_id = observation.environment_id
       AND provider.id = observation.provider_id
      WHERE observation.organization_id = $1
        AND observation.environment_id = $2
        AND observation.id = ANY($3::uuid[])
      ORDER BY observation.received_at, observation.id
    `, [current.organizationId, current.environmentId, evidenceIds]);
    if (observationResult.rows.length !== evidenceIds.length) {
      throw new InvestigationCheckpointError(
        "persistence_conflict",
        "Inference evidence is unavailable in the authorized scope",
      );
    }

    const mate = persistedMate(mateRow);
    const observations = observationResult.rows.map((row) => persistedFactualObservation(row));
    const input = createCharacterTurnInput(
      mate,
      observations,
      new Set(mate.continuity.memories.map((memory) => memoryId(memory.id))),
    );

    return deepFreeze({
      investigationId: current.investigationId,
      checkpointVersion: current.version,
      effectId: current.pendingWork.effectId,
      evidenceIds: [...evidenceIds],
      input,
    });
  }

  async applyInference(input: ApplyInferenceInput): Promise<ApplyInferenceResult> {
    this.assertInferencePrincipal();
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
    `, [this.context.organizationId, [...this.context.environmentIds], input.snapshot.investigationId]);
    const row = locked.rows[0];
    if (row === undefined) {
      throw new InvestigationCheckpointError(
        "investigation_not_found",
        "Investigation is unavailable in the authorized scope",
      );
    }
    const current = mapInvestigation(row);
    if (current.completedEffectIds.includes(input.snapshot.effectId)) {
      return Object.freeze({ disposition: "already_applied" as const, state: current });
    }
    if (
      current.version !== input.snapshot.checkpointVersion
      || current.pendingWork?.kind !== "interpret_mate"
      || current.pendingWork.effectId !== input.snapshot.effectId
    ) {
      return Object.freeze({ disposition: "stale" as const, state: current });
    }

    validateInferenceForSnapshot(input.snapshot, input.interpretation);
    const payload = jsonRecord(current.payload, "payload");
    const participantMateIds = stringArray(payload.participantMateIds, "payload.participantMateIds");
    const interpretations = Array.isArray(payload.interpretations) ? payload.interpretations : [];
    if (interpretations.some((value) => isInterpretationForMate(value, input.interpretation.mateId))) {
      throw new InvestigationCheckpointError(
        "persistence_conflict",
        "The pending Mate already has an accepted interpretation",
      );
    }
    const nextInterpretations = [...interpretations, input.interpretation];
    const acceptedMateIds = new Set(nextInterpretations.flatMap((value) => {
      if (value !== null && typeof value === "object" && !Array.isArray(value)) {
        const candidate = (value as Record<string, unknown>).mateId;
        return typeof candidate === "string" ? [candidate] : [];
      }
      return [];
    }));
    const nextMateId = participantMateIds.find((id) => !acceptedMateIds.has(id));
    const transition: InvestigationTransition = nextMateId === undefined
      ? {
          kind: "continue",
          nextStatus: "deciding",
          pendingStep: {
            kind: "make_decision",
            effectId: `decision:${current.investigationId}`,
          },
          completedEffectId: input.snapshot.effectId,
        }
      : {
          kind: "continue",
          nextStatus: "interpreting",
          pendingStep: {
            kind: "interpret_mate",
            effectId: `interpret:${current.investigationId}:${nextMateId}`,
          },
          completedEffectId: input.snapshot.effectId,
        };
    const plan = planInvestigationTransition(
      current,
      input.snapshot.checkpointVersion,
      transition,
      input.now,
    );
    const nextPayload = { ...payload, interpretations: nextInterpretations };

    const investigationUpdate = await this.client.query<{ id: string }>(`
      UPDATE app.investigation
      SET status = $1,
          version = $2,
          payload = $3::jsonb,
          case_history = $4::jsonb,
          ended_at = $5::timestamptz,
          updated_at = $6::timestamptz
      WHERE organization_id = $7
        AND environment_id = $8
        AND id = $9
        AND version = $10
      RETURNING id
    `, [
      plan.status,
      plan.nextVersion,
      JSON.stringify(nextPayload),
      JSON.stringify(plan.caseHistory),
      plan.endedAt,
      plan.updatedAt,
      current.organizationId,
      current.environmentId,
      current.investigationId,
      plan.expectedVersion,
    ]);
    if (investigationUpdate.rows[0] === undefined) {
      throw new InvestigationCheckpointError("version_conflict", "Inference became stale before commit");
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
      throw new InvestigationCheckpointError("version_conflict", "Inference checkpoint became stale before commit");
    }

    const updated = await this.findById(current.investigationId);
    if (updated === null) {
      throw new InvestigationCheckpointError(
        "persistence_conflict",
        "Applied inference checkpoint could not be reloaded",
      );
    }
    return Object.freeze({ disposition: "applied" as const, state: updated });
  }

  private assertInferencePrincipal(): void {
    if (
      this.context.principalType !== "background_agent"
      || this.context.operation !== "investigation_advance"
    ) {
      throw new InvestigationCheckpointError(
        "principal_not_authorized",
        "Investigation inference requires an authorized Background Agent",
      );
    }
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
    actions: new PgActionProposalRepository(client, context),
    observations: new PgObservationRepository(client, context),
    investigations: new PgInvestigationRepository(client, context),
    world: new PgWorldRepository(client, context),
    characterTurns: new PgCharacterTurnRepository(client, context),
    worldSetup: new PgWorldSetupRepository(client, context),
    episodes: new PgEpisodeRepository(client, context),
    pendingWork: new PgPendingWorkRepository(client, context),
    channel: new PgChannelRepository(client, context),
    controller: new PgControllerRepository(client, context),
    gateways: new PgGatewayRepository(client, context),
    deviceActions: new PgDeviceActionRepository(client, context),
    movementCapability: new PgMovementCapabilityRepository(client, context),
    returnPolicy: new PgReturnPolicyRepository(client, context),
    agentConnections: new PgAgentConnectionRepository(client, context),
    reviewRequests: new PgReviewRequestRepository(client, context),
    events: new PgEventInfrastructureRepository(client, context),
    agentReads: new PgAgentReadRepository(client),
  });
}
