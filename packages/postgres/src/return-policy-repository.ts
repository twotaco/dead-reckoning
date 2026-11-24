import type { QueryResultRow } from "pg";

import type { RepositoryTransactionClient } from "./repositories.js";
import type { VerifiedPrincipalContext } from "./transaction-runner.js";

/** The owner's request and the board's latest status for one Body's Safe Return Home. */
export type ReturnPolicyState = Readonly<{
  providerId: string;
  /** The registry model slug of the Body's device, which names its return policy. */
  modelSlug: string;
  requestRevision: number;
  /** Only the values the owner chose; the board uses the Model Default for the rest. */
  requestedSettings: Readonly<Record<string, number>>;
  requestedAt: string | null;
  /** The request revision the board had applied when it last reported; null before any report. */
  reportedRevision: number | null;
  reportedStatus: Readonly<Record<string, unknown>> | null;
  reportedAt: string | null;
}>;

export class ReturnPolicyError extends Error {
  constructor(readonly code: "not_allowed" | "invalid_input" | "not_found", message: string) {
    super(message);
    this.name = "ReturnPolicyError";
  }
}

/**
 * Per-Body return settings and status. Writes go through definer functions
 * that check the principal; reads are limited by RLS to the World for members
 * and to the paired device for a board. The board stays the safety authority.
 */
export interface ReturnPolicyRepository {
  /** The owner's view of one Body; null when the device is not an installed device in this World. */
  state(environmentId: string, providerId: string): Promise<ReturnPolicyState | null>;
  /** Saves the owner's chosen values; returns the request revision. A repeated request ID changes nothing. */
  request(input: Readonly<{
    environmentId: string;
    providerId: string;
    requestId: string;
    selected: Readonly<Record<string, number>>;
  }>): Promise<number>;
  /** A paired board's own device, and no other. */
  controllerState(): Promise<ReturnPolicyState | null>;
  /** A Moving_Mate's own Body's last reported Safe Return Home status, for the character agent; null when none is reported. */
  mateReturnStatus(environmentId: string, mateId: string): Promise<Readonly<Record<string, unknown>> | null>;
  /** The board's bounded status for its own device. */
  reportStatus(reportedRevision: number, status: Readonly<Record<string, unknown>>): Promise<void>;
}

type Row = QueryResultRow & Record<string, unknown>;

const STATE_SELECT = `
  SELECT d.provider_id, m.slug AS model_slug, s.request_revision, s.requested_settings, s.requested_at,
         s.reported_revision, s.reported_status, s.reported_at
  FROM app.installed_device AS d
  JOIN catalog.device_model AS m ON m.id = d.device_model_id
  LEFT JOIN app.return_policy_state AS s ON s.provider_id = d.provider_id
`;

const iso = (value: unknown): string | null => (value === null || value === undefined ? null : new Date(value as string).toISOString());

function numbers(value: unknown): Readonly<Record<string, number>> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value as Record<string, unknown>)
    .filter((entry): entry is [string, number] => typeof entry[1] === "number" && Number.isFinite(entry[1])));
}

function toState(row: Row): ReturnPolicyState {
  const status = row.reported_status;
  return {
    providerId: String(row.provider_id),
    modelSlug: String(row.model_slug),
    requestRevision: row.request_revision === null || row.request_revision === undefined ? 0 : Number(row.request_revision),
    requestedSettings: numbers(row.requested_settings),
    requestedAt: iso(row.requested_at),
    reportedRevision: row.reported_revision === null || row.reported_revision === undefined ? null : Number(row.reported_revision),
    reportedStatus: status !== null && typeof status === "object" && !Array.isArray(status) ? status as Record<string, unknown> : null,
    reportedAt: iso(row.reported_at),
  };
}

export class PgReturnPolicyRepository implements ReturnPolicyRepository {
  constructor(
    private readonly client: RepositoryTransactionClient,
    private readonly context: VerifiedPrincipalContext,
  ) {}

  async state(environmentId: string, providerId: string): Promise<ReturnPolicyState | null> {
    if (!this.context.environmentIds.includes(environmentId)) {
      throw new ReturnPolicyError("not_allowed", "That world is outside this request's scope.");
    }
    const result = await this.client.query<Row>(
      `${STATE_SELECT} WHERE d.organization_id = $1 AND d.environment_id = $2 AND d.provider_id = $3`,
      [this.context.organizationId, environmentId, providerId]);
    const row = result.rows[0];
    return row === undefined ? null : toState(row);
  }

  async mateReturnStatus(environmentId: string, mateId: string): Promise<Readonly<Record<string, unknown>> | null> {
    const result = await this.#call<{ status: unknown }>("SELECT app.mate_return_status($1, $2) AS status", [environmentId, mateId]);
    const status = result.rows[0]?.status;
    return status !== null && typeof status === "object" && !Array.isArray(status) ? status as Record<string, unknown> : null;
  }

  async request(input: Parameters<ReturnPolicyRepository["request"]>[0]): Promise<number> {
    const result = await this.#call<{ revision: number }>(
      "SELECT app.request_return_policy($1, $2, $3, $4::jsonb) AS revision",
      [input.environmentId, input.providerId, input.requestId, JSON.stringify(input.selected)]);
    return Number(result.rows[0]!.revision);
  }

  async controllerState(): Promise<ReturnPolicyState | null> {
    // The device is the board's own, decided by the database, never named by the caller.
    const result = await this.client.query<Row>(
      `${STATE_SELECT} WHERE d.provider_id = app.current_controller_provider()`, []);
    const row = result.rows[0];
    return row === undefined ? null : toState(row);
  }

  async reportStatus(reportedRevision: number, status: Readonly<Record<string, unknown>>): Promise<void> {
    await this.#call("SELECT app.report_return_policy_status($1, $2::jsonb)", [reportedRevision, JSON.stringify(status)]);
  }

  async #call<T extends QueryResultRow>(sql: string, values: readonly unknown[]): Promise<{ rows: T[] }> {
    try {
      return await this.client.query<T>(sql, values as unknown[]);
    } catch (error) {
      const code = (error as { code?: string }).code;
      const message = error instanceof Error ? error.message : "That return settings change can't be made.";
      if (code === "42501") throw new ReturnPolicyError("not_allowed", message);
      if (code === "22023") throw new ReturnPolicyError("invalid_input", message);
      if (code === "P0002") throw new ReturnPolicyError("not_found", message);
      throw error;
    }
  }
}
