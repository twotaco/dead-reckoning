import { randomUUID } from "node:crypto";

import type { QueryResultRow } from "pg";

import type { RepositoryTransactionClient } from "./repositories.js";
import type { VerifiedPrincipalContext } from "./transaction-runner.js";

export type WorldSetupErrorCode = "invalid_input" | "not_found" | "conflict" | "not_authorized";

export class WorldSetupError extends Error {
  constructor(readonly code: WorldSetupErrorCode, message: string) {
    super(message);
    this.name = "WorldSetupError";
  }
}

export type NewMateInput = Readonly<{
  name: string;
  identitySummary: string;
  traits: readonly string[];
  embodimentLabel?: string;
}>;

export type NewDeviceInput = Readonly<{
  alias: string;
  /** Registry slug, or the model id when a model has no slug. */
  model: string;
  placement?: string;
}>;

export type GrantInput = Readonly<{
  mateId: string;
  providerId: string;
  capabilityName: string;
  enabled: boolean;
}>;

/**
 * The writes a world owner makes from the setup screen. Every statement runs
 * under the owner's RLS context (administrator, tenant_admin), so the database
 * refuses anything outside worlds they administer.
 */
export interface WorldSetupRepository {
  updateWorld(environmentId: string, input: Readonly<{ name: string; description: string; timeZone?: string }>): Promise<void>;
  createMate(input: NewMateInput): Promise<string>;
  addDevice(environmentId: string, input: NewDeviceInput): Promise<string>;
  removeDevice(environmentId: string, providerId: string): Promise<void>;
  setGrant(environmentId: string, input: GrantInput): Promise<void>;
  /** Saves a validated skin, or clears it with null. */
  setTheme(environmentId: string, theme: unknown, prompt: string | null): Promise<void>;
}

type Row = QueryResultRow & Record<string, unknown>;
type CapabilityDefinition = { name: string; kind: string };

export class PgWorldSetupRepository implements WorldSetupRepository {
  constructor(
    private readonly client: RepositoryTransactionClient,
    private readonly context: VerifiedPrincipalContext,
  ) {}

  async updateWorld(
    environmentId: string,
    input: Readonly<{ name: string; description: string; timeZone?: string }>,
  ): Promise<void> {
    this.#assertScope(environmentId);
    const name = text(input.name, "World name", 1, 80);
    const description = text(input.description, "Description", 0, 500);
    const timeZone = input.timeZone === undefined || input.timeZone === "" ? null : validTimeZone(input.timeZone);
    const result = await this.#query(`
      UPDATE app.environment SET name = $3, description = $4, time_zone = coalesce($5, time_zone), updated_at = now()
      WHERE organization_id = $1 AND id = $2
    `, [this.context.organizationId, environmentId, name, description || null, timeZone]);
    if (result.rowCount !== 1) throw new WorldSetupError("not_found", "World not found.");
  }

  async createMate(input: NewMateInput): Promise<string> {
    this.#assertAdmin();
    const name = text(input.name, "Mate name", 1, 40);
    const identitySummary = text(input.identitySummary, "Who they are", 1, 300);
    const traits = (Array.isArray(input.traits) ? input.traits : [])
      .map((trait) => text(trait, "Trait", 1, 30)).slice(0, 6);
    const embodimentLabel = input.embodimentLabel === undefined ? "" : text(input.embodimentLabel, "Body", 0, 60);
    const id = randomUUID();
    const profile = {
      schemaVersion: 1,
      mateId: id,
      displayName: name,
      identitySummary,
      personalityTraits: traits,
      recurringConcerns: [],
      establishedFacts: [],
    };
    const continuity = { beliefs: [], goals: [], relationships: [], memories: [] };
    await this.#query(`
      INSERT INTO app.mate (id, organization_id, display_name, profile, continuity, embodiment_label)
      VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6)
    `, [id, this.context.organizationId, name, JSON.stringify(profile), JSON.stringify(continuity), embodimentLabel || null],
    "You already have a Mate with that name.");
    return id;
  }

  async addDevice(environmentId: string, input: NewDeviceInput): Promise<string> {
    this.#assertScope(environmentId);
    const alias = text(input.alias, "Device name", 1, 60);
    const placement = input.placement === undefined ? "" : text(input.placement, "Placement", 0, 120);
    const modelKey = text(input.model, "Device model", 1, 80);
    const model = await this.client.query<Row>(`
      SELECT id, capability_definitions FROM catalog.device_model
      WHERE slug = $1 OR id::text = $1
    `, [modelKey]);
    const modelRow = model.rows[0];
    if (modelRow === undefined) throw new WorldSetupError("not_found", "That device model isn't in the registry.");

    const org = this.context.organizationId;
    // A new device is not connected until a gateway reports from it.
    const provider = await this.#query(`
      INSERT INTO app.provider (organization_id, environment_id, kind, display_alias, status, placement)
      VALUES ($1, $2, 'installed_device', $3, 'inactive', $4)
      RETURNING id
    `, [org, environmentId, alias, placement || null], "A device in this world already has that name.");
    const providerId = String(provider.rows[0]?.id);
    await this.#query(`
      INSERT INTO app.installed_device (provider_id, organization_id, environment_id, device_model_id)
      VALUES ($1, $2, $3, $4)
    `, [providerId, org, environmentId, modelRow.id]);
    const definitions = Array.isArray(modelRow.capability_definitions)
      ? modelRow.capability_definitions as CapabilityDefinition[]
      : [];
    for (const definition of definitions) {
      await this.#query(`
        INSERT INTO app.provider_capability (organization_id, environment_id, provider_id, name, kind, status)
        VALUES ($1, $2, $3, $4, $5, 'unverified')
      `, [org, environmentId, providerId, definition.name, definition.kind]);
    }
    return providerId;
  }

  async removeDevice(environmentId: string, providerId: string): Promise<void> {
    this.#assertScope(environmentId);
    if (!isUuid(providerId)) throw new WorldSetupError("not_found", "Device not found.");
    const org = this.context.organizationId;
    // Free the name for reuse; the row stays so history keeps its references.
    const result = await this.#query(`
      UPDATE app.provider
      SET status = 'inactive', removed_at = now(), updated_at = now(),
          display_alias = left(display_alias, 60) || ' (removed ' || left(id::text, 8) || ')'
      WHERE organization_id = $1 AND environment_id = $2 AND id = $3 AND removed_at IS NULL
    `, [org, environmentId, providerId]);
    if (result.rowCount !== 1) throw new WorldSetupError("not_found", "Device not found.");
    await this.#query(`
      UPDATE app.permission SET status = 'inactive', updated_at = now()
      WHERE organization_id = $1 AND environment_id = $2 AND provider_id = $3
    `, [org, environmentId, providerId]);
  }

  async setGrant(environmentId: string, input: GrantInput): Promise<void> {
    this.#assertScope(environmentId);
    if (!isUuid(input.providerId) || !isUuid(input.mateId)) {
      throw new WorldSetupError("not_found", "Mate or device not found.");
    }
    const org = this.context.organizationId;
    const capability = await this.client.query<Row>(`
      SELECT c.id, c.kind
      FROM app.provider_capability AS c
      JOIN app.provider AS p
        ON p.id = c.provider_id AND p.organization_id = c.organization_id AND p.environment_id = c.environment_id
      WHERE c.organization_id = $1 AND c.environment_id = $2 AND c.provider_id = $3 AND c.name = $4
        AND p.removed_at IS NULL
    `, [org, environmentId, input.providerId, input.capabilityName]);
    const capabilityRow = capability.rows[0];
    if (capabilityRow === undefined) throw new WorldSetupError("not_found", "Capability not found on that device.");
    const mate = await this.client.query(`SELECT 1 FROM app.mate WHERE organization_id = $1 AND id = $2`, [org, input.mateId]);
    if (mate.rowCount !== 1) throw new WorldSetupError("not_found", "Mate not found.");

    const operation = capabilityRow.kind === "physical_action" || capabilityRow.kind === "external_write"
      ? "request_action"
      : capabilityRow.kind === "query" ? "query" : "read";
    await this.#query(`
      INSERT INTO app.permission (organization_id, environment_id, mate_id, provider_id, capability_id, operation, status)
      VALUES ($1, $2, $3, $4, $5, $6, $7)
      ON CONFLICT (organization_id, environment_id, mate_id, provider_id, capability_id, operation)
      DO UPDATE SET status = EXCLUDED.status, updated_at = now()
    `, [org, environmentId, input.mateId, input.providerId, capabilityRow.id, operation, input.enabled ? "active" : "inactive"]);
  }

  async setTheme(environmentId: string, theme: unknown, prompt: string | null): Promise<void> {
    this.#assertScope(environmentId);
    const result = await this.#query(`
      UPDATE app.environment SET theme = $3::jsonb, theme_prompt = $4, updated_at = now()
      WHERE organization_id = $1 AND id = $2
    `, [this.context.organizationId, environmentId, theme === null ? null : JSON.stringify(theme),
      prompt === null ? null : prompt.slice(0, 300)]);
    if (result.rowCount !== 1) throw new WorldSetupError("not_found", "World not found.");
  }

  #assertAdmin(): void {
    if (
      this.context.principalType !== "interactive_user"
      || this.context.organizationRole !== "administrator"
      || this.context.operation !== "tenant_admin"
    ) {
      throw new WorldSetupError("not_authorized", "Only the world's owner can change its setup.");
    }
  }

  #assertScope(environmentId: string): void {
    this.#assertAdmin();
    if (!this.context.environmentIds.includes(environmentId)) {
      throw new WorldSetupError("not_authorized", "That world is outside this session.");
    }
  }

  async #query(sql: string, values: readonly unknown[], duplicateMessage?: string) {
    try {
      return await this.client.query<Row>(sql, [...values]);
    } catch (error) {
      if (duplicateMessage !== undefined && (error as { code?: string }).code === "23505") {
        throw new WorldSetupError("conflict", duplicateMessage);
      }
      throw error;
    }
  }
}

function text(value: unknown, label: string, min: number, max: number): string {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (trimmed.length < min || trimmed.length > max) {
    throw new WorldSetupError(
      "invalid_input",
      min === 0 ? `${label} must be at most ${max} characters.` : `${label} must be ${min} to ${max} characters.`,
    );
  }
  return trimmed;
}

function validTimeZone(value: string): string {
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: value }).resolvedOptions().timeZone;
  } catch {
    throw new WorldSetupError("invalid_input", "That time zone isn't recognized.");
  }
}

function isUuid(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(value);
}
