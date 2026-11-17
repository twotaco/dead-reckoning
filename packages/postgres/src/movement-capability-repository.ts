import type { QueryResultRow } from "pg";

import type { RepositoryTransactionClient } from "./repositories.js";
import type { VerifiedPrincipalContext } from "./transaction-runner.js";

/** What the owner asked for and what the board reported it applied, for one Body. */
export type MovementCapabilityConfig = Readonly<{
  ownerRequestRevision: number;
  enabledRequested: boolean;
  selectedSettings: Readonly<Record<string, unknown>>;
  /** The complete resolved snapshot the owner's request produced. */
  requestedSettings: Readonly<Record<string, unknown>>;
  appliedRevision: number;
  enabledApplied: boolean;
  /** Set only when the board reported the matching revision. */
  activeSettings: Readonly<Record<string, unknown>> | null;
  registryRevision: string | null;
  driverRevision: string | null;
  validationKey: string | null;
  /** The latest Movement Validation result stored for the reported key, if any. */
  validationResult: "passed" | "failed" | null;
  compatibleReturnCapabilityId: string | null;
  readiness: "available" | "unavailable" | "validation_required" | null;
  reportedStatus: Readonly<Record<string, unknown>> | null;
  requestedAt: string;
  appliedAt: string | null;
  reportedAt: string | null;
}>;

export type MovementCapabilityState = Readonly<{
  providerId: string;
  /** The registry model slug of the Body's device, which names its movement policy. */
  modelSlug: string;
  config: MovementCapabilityConfig | null;
}>;

/** What a board reports about its movement status; the application has already bounded every field. */
export type MovementStatusReport = Readonly<{
  appliedRevision: number;
  registryRevision: string;
  driverRevision: string;
  validationKey: string | null;
  compatibleReturnCapabilityId: string | null;
  readiness: "available" | "unavailable" | "validation_required";
  status: Readonly<Record<string, unknown>>;
  validation: Readonly<{
    semanticKey: string;
    result: "passed" | "failed";
    checks: readonly unknown[];
    limitations: string | null;
    validatedAt: string;
  }> | null;
}>;

/** What a Mate's movement proposal is checked against, read in the proposal's own transaction. */
export type MovementProposalInputs = Readonly<{
  providerId: string;
  modelSlug: string;
  paused: boolean;
  enabledRequested: boolean;
  enabledApplied: boolean;
  ownerRequestRevision: number | null;
  appliedRevision: number | null;
  activeSettings: Readonly<Record<string, unknown>> | null;
  registryRevision: string | null;
  driverRevision: string | null;
  validationKey: string | null;
  compatibleReturnCapabilityId: string | null;
  readiness: string | null;
  passedValidationKey: string | null;
}>;

export class MovementCapabilityError extends Error {
  constructor(readonly code: "not_allowed" | "invalid_input" | "not_found", message: string) {
    super(message);
    this.name = "MovementCapabilityError";
  }
}

/**
 * Per-Body bounded-movement settings and status. Writes go through definer
 * functions that check the principal; reads are limited by RLS to the World
 * for members and to the paired device for a board.
 */
export interface MovementCapabilityRepository {
  /** The owner's view of one Body's movement settings; null when the device is not in this World. */
  state(environmentId: string, providerId: string): Promise<MovementCapabilityState | null>;
  /** Saves one complete settings snapshot and the enablement choice together; returns the request revision. */
  requestChange(input: Readonly<{
    environmentId: string;
    providerId: string;
    requestId: string;
    enabled: boolean;
    selected: Readonly<Record<string, unknown>>;
    resolved: Readonly<Record<string, unknown>>;
  }>): Promise<number>;
  /** A paired board's own device, and no other. */
  controllerState(): Promise<MovementCapabilityState | null>;
  reportStatus(report: MovementStatusReport): Promise<void>;
  /** For the character agent: the inputs for the proposing Mate's own Body, or null when it has none. */
  proposalInputs(environmentId: string, mateId: string): Promise<MovementProposalInputs | null>;
}

type Row = QueryResultRow & Record<string, unknown>;

const STATE_SELECT = `
  SELECT d.provider_id, m.slug AS model_slug,
         c.provider_id AS configured, c.owner_request_revision, c.enabled_requested, c.selected_settings,
         c.requested_settings, c.applied_revision, c.enabled_applied, c.active_settings, c.registry_revision,
         c.driver_revision, c.validation_key, c.compatible_return_capability_id, c.reported_readiness,
         c.reported_status, c.requested_at, c.applied_at, c.reported_at,
         (SELECT v.result FROM app.movement_validation AS v
          WHERE v.provider_id = c.provider_id AND v.semantic_key = c.validation_key
            AND v.registry_revision = c.registry_revision AND v.driver_revision = c.driver_revision
          ORDER BY v.validated_at DESC, v.created_at DESC LIMIT 1) AS validation_result
  FROM app.installed_device AS d
  JOIN catalog.device_model AS m ON m.id = d.device_model_id
  LEFT JOIN app.movement_capability_configuration AS c ON c.provider_id = d.provider_id
`;

const iso = (value: unknown): string => new Date(value as string).toISOString();
const object = (value: unknown): Readonly<Record<string, unknown>> =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const text = (value: unknown): string | null => (typeof value === "string" ? value : null);

function toState(row: Row): MovementCapabilityState {
  const configured = row.configured !== null && row.configured !== undefined;
  return {
    providerId: String(row.provider_id),
    modelSlug: String(row.model_slug),
    config: !configured ? null : {
      ownerRequestRevision: Number(row.owner_request_revision),
      enabledRequested: row.enabled_requested === true,
      selectedSettings: object(row.selected_settings),
      requestedSettings: object(row.requested_settings),
      appliedRevision: Number(row.applied_revision),
      enabledApplied: row.enabled_applied === true,
      activeSettings: row.active_settings === null ? null : object(row.active_settings),
      registryRevision: text(row.registry_revision),
      driverRevision: text(row.driver_revision),
      validationKey: text(row.validation_key),
      validationResult: row.validation_result === "passed" || row.validation_result === "failed" ? row.validation_result : null,
      compatibleReturnCapabilityId: text(row.compatible_return_capability_id),
      readiness: row.reported_readiness === "available" || row.reported_readiness === "unavailable"
        || row.reported_readiness === "validation_required" ? row.reported_readiness : null,
      reportedStatus: row.reported_status === null ? null : object(row.reported_status),
      requestedAt: iso(row.requested_at),
      appliedAt: row.applied_at === null ? null : iso(row.applied_at),
      reportedAt: row.reported_at === null ? null : iso(row.reported_at),
    },
  };
}

export class PgMovementCapabilityRepository implements MovementCapabilityRepository {
  constructor(
    private readonly client: RepositoryTransactionClient,
    private readonly context: VerifiedPrincipalContext,
  ) {}

  async state(environmentId: string, providerId: string): Promise<MovementCapabilityState | null> {
    if (!this.context.environmentIds.includes(environmentId)) {
      throw new MovementCapabilityError("not_allowed", "That world is outside this request's scope.");
    }
    const result = await this.client.query<Row>(
      `${STATE_SELECT} WHERE d.organization_id = $1 AND d.environment_id = $2 AND d.provider_id = $3`,
      [this.context.organizationId, environmentId, providerId]);
    const row = result.rows[0];
    return row === undefined ? null : toState(row);
  }

  async requestChange(input: Parameters<MovementCapabilityRepository["requestChange"]>[0]): Promise<number> {
    const result = await this.#call<{ revision: number }>(
      "SELECT app.request_movement_capability($1, $2, $3, $4, $5::jsonb, $6::jsonb) AS revision",
      [input.environmentId, input.providerId, input.requestId, input.enabled,
        JSON.stringify(input.selected), JSON.stringify(input.resolved)]);
    return Number(result.rows[0]!.revision);
  }

  async controllerState(): Promise<MovementCapabilityState | null> {
    // The device is the board's own, decided by the database, never named by the caller.
    const result = await this.client.query<Row>(
      `${STATE_SELECT} WHERE d.provider_id = app.current_controller_provider()`, []);
    const row = result.rows[0];
    return row === undefined ? null : toState(row);
  }

  async reportStatus(report: MovementStatusReport): Promise<void> {
    await this.#call("SELECT app.report_movement_capability_status($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb)", [
      report.appliedRevision, report.registryRevision, report.driverRevision, report.validationKey,
      report.compatibleReturnCapabilityId, report.readiness, JSON.stringify(report.status),
      report.validation === null ? null : JSON.stringify(report.validation),
    ]);
    // The Body is returning or back: Safe Return Home ended its session, so its Movement_Loop is over.
    const execution = report.status.execution;
    const returnState = typeof execution === "object" && execution !== null ? (execution as { returnState?: unknown }).returnState : null;
    if (typeof returnState === "string") await this.#call("SELECT app.close_returned_movement_loop($1)", [returnState]);
  }

  async proposalInputs(environmentId: string, mateId: string): Promise<MovementProposalInputs | null> {
    const result = await this.#call<Row>("SELECT * FROM app.movement_proposal_inputs($1, $2)", [environmentId, mateId]);
    const row = result.rows[0];
    if (row === undefined) return null;
    return {
      providerId: String(row.provider_id),
      modelSlug: String(row.device_model_slug),
      paused: row.paused === true,
      enabledRequested: row.enabled_requested === true,
      enabledApplied: row.enabled_applied === true,
      ownerRequestRevision: row.owner_request_revision === null ? null : Number(row.owner_request_revision),
      appliedRevision: row.applied_revision === null ? null : Number(row.applied_revision),
      activeSettings: row.active_settings === null ? null : object(row.active_settings),
      registryRevision: text(row.registry_revision),
      driverRevision: text(row.driver_revision),
      validationKey: text(row.validation_key),
      compatibleReturnCapabilityId: text(row.compatible_return_capability_id),
      readiness: text(row.reported_readiness),
      passedValidationKey: text(row.passed_validation_key),
    };
  }

  async #call<T extends QueryResultRow>(sql: string, values: readonly unknown[]): Promise<{ rows: T[] }> {
    try {
      return await this.client.query<T>(sql, values as unknown[]);
    } catch (error) {
      const code = (error as { code?: string }).code;
      const message = error instanceof Error ? error.message : "That movement change can't be made.";
      if (code === "42501") throw new MovementCapabilityError("not_allowed", message);
      if (code === "22023") throw new MovementCapabilityError("invalid_input", message);
      if (code === "P0002") throw new MovementCapabilityError("not_found", message);
      throw error;
    }
  }
}
