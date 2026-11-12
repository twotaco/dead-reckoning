import type { QueryResultRow } from "pg";

import type { RepositoryTransactionClient } from "./repositories.js";
import type { VerifiedPrincipalContext } from "./transaction-runner.js";

/** A bounded command a board runs once, e.g. {"action": "bounded-run", "seconds": 45}. */
export type DeviceCommand = Readonly<Record<string, unknown>>;

export type ClaimedDeviceAction = Readonly<{ actionId: string; claimId: string; command: DeviceCommand }>;

export type DeviceActionResult = Readonly<{
  sent: "sent" | "not_sent" | "uncertain";
  outcome: "successful" | "failed" | "inconclusive";
  response: Readonly<Record<string, unknown>>;
}>;

/** The latest action on a device, for its card. */
export type DeviceActionSummary = Readonly<{
  id: string;
  providerId: string;
  capability: string;
  requestedBy: "mate" | "owner";
  approvalStatus: "pending" | "approved" | "rejected" | "expired";
  commandStatus: "not_claimed" | "claimed" | "not_sent" | "sent" | "uncertain";
  outcome: "successful" | "failed" | "inconclusive" | null;
  command: DeviceCommand | null;
  response: Readonly<Record<string, unknown>> | null;
  blockedReason: string | null;
  createdAt: string;
  finishedAt: string | null;
}>;

export class DeviceActionError extends Error {
  constructor(readonly code: "not_allowed" | "invalid_input" | "busy" | "not_found", message: string) {
    super(message);
    this.name = "DeviceActionError";
  }
}

/**
 * Physical actions on a device: the owner tries one, the device's own board
 * claims it once and reports how it went. The rules (who may, which bounds,
 * one at a time, at most once) are enforced by definer functions in the
 * database, so this only calls them and maps their refusals.
 */
export interface DeviceActionRepository {
  tryAction(environmentId: string, providerId: string, capability: string, requested: Readonly<Record<string, unknown>>): Promise<string>;
  claimNext(): Promise<ClaimedDeviceAction | null>;
  finish(actionId: string, claimId: string, result: DeviceActionResult): Promise<void>;
  latest(environmentId: string): Promise<readonly DeviceActionSummary[]>;
}

type Row = QueryResultRow & Record<string, unknown>;

export class PgDeviceActionRepository implements DeviceActionRepository {
  constructor(
    private readonly client: RepositoryTransactionClient,
    private readonly context: VerifiedPrincipalContext,
  ) {}

  async tryAction(environmentId: string, providerId: string, capability: string, requested: Readonly<Record<string, unknown>>): Promise<string> {
    this.#assertScope(environmentId);
    const result = await this.#call<{ id: string }>("SELECT app.try_device_action($1, $2, $3, $4) AS id",
      [environmentId, providerId, capability, JSON.stringify(requested)]);
    return String(result.rows[0]!.id);
  }

  async claimNext(): Promise<ClaimedDeviceAction | null> {
    const result = await this.#call<Row>("SELECT action_id, claim_id, command FROM app.claim_device_action()", []);
    const row = result.rows[0];
    if (row === undefined) return null;
    return { actionId: String(row.action_id), claimId: String(row.claim_id), command: (row.command ?? {}) as DeviceCommand };
  }

  async finish(actionId: string, claimId: string, result: DeviceActionResult): Promise<void> {
    await this.#call("SELECT app.finish_device_action($1, $2, $3, $4, $5)",
      [actionId, claimId, result.sent, JSON.stringify(result.response), result.outcome]);
  }

  async latest(environmentId: string): Promise<readonly DeviceActionSummary[]> {
    this.#assertScope(environmentId);
    const result = await this.client.query<Row>(`
      SELECT DISTINCT ON (a.provider_id)
             a.id, a.provider_id, c.name AS capability, a.requested_by, a.approval_status, a.command_status,
             a.outcome, a.command, a.device_response, a.blocked_reason, a.created_at, a.finished_at
      FROM app.action_record AS a
      JOIN app.provider_capability AS c ON c.id = a.capability_id
      WHERE a.organization_id = $1 AND a.environment_id = $2
      ORDER BY a.provider_id, a.created_at DESC
    `, [this.context.organizationId, environmentId]);
    return result.rows.map((row) => ({
      id: String(row.id),
      providerId: String(row.provider_id),
      capability: String(row.capability),
      requestedBy: row.requested_by as DeviceActionSummary["requestedBy"],
      approvalStatus: row.approval_status as DeviceActionSummary["approvalStatus"],
      commandStatus: row.command_status as DeviceActionSummary["commandStatus"],
      outcome: (row.outcome ?? null) as DeviceActionSummary["outcome"],
      command: (row.command ?? null) as DeviceCommand | null,
      response: (row.device_response ?? null) as DeviceActionSummary["response"],
      blockedReason: typeof row.blocked_reason === "string" ? row.blocked_reason : null,
      createdAt: new Date(row.created_at as string).toISOString(),
      finishedAt: row.finished_at === null || row.finished_at === undefined ? null : new Date(row.finished_at as string).toISOString(),
    }));
  }

  async #call<T extends QueryResultRow>(sql: string, values: readonly unknown[]): Promise<{ rows: T[] }> {
    try {
      return await this.client.query<T>(sql, values as unknown[]);
    } catch (error) {
      const code = (error as { code?: string }).code;
      const message = error instanceof Error ? error.message : "That action can't run.";
      if (code === "42501") throw new DeviceActionError("not_allowed", message);
      if (code === "22023") throw new DeviceActionError("invalid_input", message);
      if (code === "55006" || code === "23505") throw new DeviceActionError("busy", "The device is still doing the last action.");
      if (code === "P0002") throw new DeviceActionError("not_found", message);
      throw error;
    }
  }

  #assertScope(environmentId: string): void {
    if (!this.context.environmentIds.includes(environmentId)) {
      throw new DeviceActionError("not_allowed", "That world is outside this request's scope.");
    }
  }
}
