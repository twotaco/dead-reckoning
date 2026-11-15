import type { QueryResultRow } from "pg";

import type { RepositoryTransactionClient } from "./repositories.js";
import type { VerifiedPrincipalContext } from "./transaction-runner.js";
import { WorldSetupError } from "./world-setup-repository.js";

/** A device a Gateway reaches. */
export type GatewayDeviceRecord = Readonly<{ id: string; name: string }>;

/** One of a World's Gateways, as its members see it. Never the token. */
export type GatewayRecord = Readonly<{
  id: string;
  name: string;
  /** What it reported it runs on, such as "macOS 15". */
  computer: string | null;
  /** The protocols, with versions, its code speaks, as it last said. */
  speaks: readonly unknown[];
  lastSeenAt: Date | null;
  createdAt: Date;
  devices: readonly GatewayDeviceRecord[];
}>;

/**
 * A World's Gateways: members read them; the owner adds, renames, reconnects,
 * removes them, and says which one reaches a device. The writes go through
 * definer functions that check the owner themselves.
 */
export interface GatewayRepository {
  list(environmentId: string): Promise<readonly GatewayRecord[]>;
  /** Adds a Gateway and its one-time pairing code (hash only). Returns the Gateway's id. */
  add(environmentId: string, name: string, codeHash: Uint8Array, expiresAt: Date): Promise<string>;
  rename(gatewayId: string, name: string): Promise<void>;
  /** A new code for an existing Gateway; earlier unused codes stop working. */
  reconnect(gatewayId: string, codeHash: Uint8Array, expiresAt: Date): Promise<void>;
  /** Stops its token at once and leaves its devices reached by nothing. */
  remove(gatewayId: string): Promise<void>;
  /** Says which Gateway reaches a device, or none with null. A device with a board cannot have one. */
  assignDevice(environmentId: string, providerId: string, gatewayId: string | null): Promise<void>;
}

type Row = QueryResultRow & Record<string, unknown>;

export class PgGatewayRepository implements GatewayRepository {
  constructor(
    private readonly client: RepositoryTransactionClient,
    private readonly context: VerifiedPrincipalContext,
  ) {}

  async list(environmentId: string): Promise<readonly GatewayRecord[]> {
    this.#assertScope(environmentId, false);
    const result = await this.client.query<Row>(`
      SELECT g.id, g.name, g.computer, g.speaks, g.last_seen_at, g.created_at,
        coalesce((
          SELECT jsonb_agg(jsonb_build_object('id', d.provider_id, 'name', p.display_alias) ORDER BY p.display_alias)
          FROM app.installed_device AS d
          JOIN app.provider AS p ON p.organization_id = d.organization_id AND p.environment_id = d.environment_id AND p.id = d.provider_id
          WHERE d.gateway_id = g.id AND p.removed_at IS NULL
        ), '[]'::jsonb) AS devices
      FROM app.gateway AS g
      WHERE g.organization_id = $1 AND g.environment_id = $2 AND g.removed_at IS NULL
      ORDER BY g.created_at, g.id
    `, [this.context.organizationId, environmentId]);
    return result.rows.map((row) => ({
      id: String(row.id),
      name: String(row.name),
      computer: typeof row.computer === "string" ? row.computer : null,
      speaks: Array.isArray(row.speaks) ? row.speaks as unknown[] : [],
      lastSeenAt: row.last_seen_at instanceof Date ? row.last_seen_at : null,
      createdAt: row.created_at as Date,
      devices: Array.isArray(row.devices) ? row.devices as GatewayDeviceRecord[] : [],
    }));
  }

  async add(environmentId: string, name: string, codeHash: Uint8Array, expiresAt: Date): Promise<string> {
    this.#assertScope(environmentId, true);
    const result = await this.#call("SELECT app.add_gateway($1, $2, $3, $4) AS id",
      [environmentId, name, Buffer.from(codeHash), expiresAt], "A gateway in this world already has that name.");
    return String(result.rows[0]?.id);
  }

  async rename(gatewayId: string, name: string): Promise<void> {
    this.#assertScope(null, true);
    await this.#call("SELECT app.rename_gateway($1, $2)", [gatewayId, name], "A gateway in this world already has that name.");
  }

  async reconnect(gatewayId: string, codeHash: Uint8Array, expiresAt: Date): Promise<void> {
    this.#assertScope(null, true);
    await this.#call("SELECT app.reconnect_gateway($1, $2, $3)", [gatewayId, Buffer.from(codeHash), expiresAt]);
  }

  async remove(gatewayId: string): Promise<void> {
    this.#assertScope(null, true);
    await this.#call("SELECT app.remove_gateway($1)", [gatewayId]);
  }

  async assignDevice(environmentId: string, providerId: string, gatewayId: string | null): Promise<void> {
    this.#assertScope(environmentId, true);
    const result = await this.#call(`
      UPDATE app.installed_device AS d SET gateway_id = $4, updated_at = now()
      WHERE d.organization_id = $1 AND d.environment_id = $2 AND d.provider_id = $3
        AND EXISTS (
          SELECT 1 FROM app.provider AS p
          WHERE p.organization_id = d.organization_id AND p.environment_id = d.environment_id
            AND p.id = d.provider_id AND p.removed_at IS NULL
        )
    `, [this.context.organizationId, environmentId, providerId, gatewayId]);
    if (result.rowCount !== 1) throw new WorldSetupError("not_found", "Device not found.");
  }

  #assertScope(environmentId: string | null, owner: boolean): void {
    if (
      this.context.principalType !== "interactive_user"
      || (owner && (this.context.organizationRole !== "administrator" || this.context.operation !== "tenant_admin"))
    ) {
      throw new WorldSetupError("not_authorized", "Only the world's owner can change its gateways.");
    }
    if (environmentId !== null && !this.context.environmentIds.includes(environmentId)) {
      throw new WorldSetupError("not_authorized", "That world is outside this session.");
    }
  }

  /** The functions say what went wrong in their message; the codes tell the kind. */
  async #call(sql: string, values: readonly unknown[], duplicateMessage?: string) {
    try {
      return await this.client.query<Row>(sql, [...values]);
    } catch (error) {
      const { code, message } = error as { code?: string; message?: string };
      if (code === "23505") throw new WorldSetupError("conflict", duplicateMessage ?? "That already exists.");
      if (code === "23514") throw new WorldSetupError("conflict", message ?? "That cannot be done.");
      if (code === "22023") throw new WorldSetupError("invalid_input", message ?? "That isn't valid.");
      if (code === "42501") throw new WorldSetupError("not_authorized", "Only the world's owner can change its gateways.");
      if (code === "22P02") throw new WorldSetupError("not_found", "Gateway not found.");
      throw error;
    }
  }
}
