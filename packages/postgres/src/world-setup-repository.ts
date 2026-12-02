import { randomUUID } from "node:crypto";

import { CHARACTER_LIMITS } from "@dead-reckoning/domain";
import type { QueryResultRow } from "pg";

import type { RepositoryTransactionClient } from "./repositories.js";
import type { VerifiedPrincipalContext } from "./transaction-runner.js";


/** Being set up, a Mate's own proposals wait for a person; live, inside the operating hours, tested actions run on their own. */
export type WorldMode = "setup" | "live";
/** When heartbeats run and a live World acts on its own, in its time zone; null is all day. */
export type OperatingHours = Readonly<{ from: string; to: string }> | null;
/** The most moves one Movement_Loop may have, and the number when a World doesn't say; app.move_budget holds the same. */
export const MOVE_BUDGET_MOST = 50;
export const MOVE_BUDGET_DEFAULT = 20;

/** moveBudget is the most sequences one Movement_Loop may use (1 to MOVE_BUDGET_MOST); left out, the World keeps what it has. */
/**
 * spendAlarm is the input plus output tokens a day the World's Mates may use before the owner is warned
 * (a whole number from 1); null removes the alarm, and left out the World keeps what it has.
 */
export type DirectorSettings = Readonly<{ scenario: string; heartbeatMinutes: number | null; mode: WorldMode; hours: OperatingHours; moveBudget?: number; spendAlarm?: number | null }>;

/** Tokens used on the World's local day so far, and the alarm they passed. */
export type SpendWarning = Readonly<{ tokens: number; alarm: number }>;

/** How much a Mate speaks up: 0.5 is quiet, 1.5 chatty. It scales the Mate's Urge, and lives in the Mate's profile. */
export const TALKATIVENESS_MIN = 0.5;
export const TALKATIVENESS_MAX = 1.5;
export const TALKATIVENESS_DEFAULT = 1.0;
/** The largest Spend_Alarm: twelve digits, as the database constraint on the World's settings allows. */
export const SPEND_ALARM_MAX = 999_999_999_999;

/** A Mate's Talkativeness; a profile with no valid value reads as 1.0. */
export function readTalkativeness(profile: unknown): number {
  const value = typeof profile === "object" && profile !== null ? (profile as { talkativeness?: unknown }).talkativeness : undefined;
  return typeof value === "number" && value >= TALKATIVENESS_MIN && value <= TALKATIVENESS_MAX ? value : TALKATIVENESS_DEFAULT;
}

/** The World's Spend_Alarm in tokens a day, or null when none is set. */
export function readSpendAlarm(director: unknown): number | null {
  const value = typeof director === "object" && director !== null ? (director as { spendAlarmTokens?: unknown }).spendAlarmTokens : undefined;
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= SPEND_ALARM_MAX ? value : null;
}

function validTalkativeness(value: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < TALKATIVENESS_MIN || value > TALKATIVENESS_MAX) {
    throw new WorldSetupError("invalid_input", `Talkativeness must be from ${TALKATIVENESS_MIN} (quiet) to ${TALKATIVENESS_MAX} (chatty).`);
  }
  return value;
}
const CLOCK = /^([01][0-9]|2[0-3]):[0-5][0-9]$/u;

export type WorldSetupErrorCode = "invalid_input" | "not_found" | "conflict" | "not_authorized";

export class WorldSetupError extends Error {
  constructor(readonly code: WorldSetupErrorCode, message: string) {
    super(message);
    this.name = "WorldSetupError";
  }
}

/** A Mate's voice, background and sample lines, as the Mate page sends them. Each left out stays as it is. */
export type CharacterInput = Readonly<{ voice?: unknown; background?: unknown; sampleLines?: unknown }>;

export type NewMateInput = Readonly<{
  name: string;
  identitySummary: string;
  traits: readonly string[];
  /** Its voice, background and sample lines; left out, it has none. */
  character?: CharacterInput;
  /** The device this Mate wraps, its Body; omit for a Mate whose Body is not connected yet. */
  providerId?: string | null;
  /** 0.5 (quiet) to 1.5 (chatty); a new Mate starts at 1.0. */
  talkativeness?: number;
}>;

/** Left out, talkativeness stays as it is. */
export type MateEdit = Readonly<{
  name: string; identitySummary: string; traits: readonly string[]; talkativeness?: number;
  /**
   * Its voice, background and sample lines. Given, they replace what the profile held, and the older lens, recurring
   * concerns and established facts (which the page showed folded into the background) are removed. Left out, nothing changes.
   */
  character?: CharacterInput;
  /** A board's voice: the speech service's voice its lines are said aloud in; null clears it, absent leaves it. The API checks it is one of the list. */
  speechVoice?: string | null;
}>;

export type NewDeviceInput = Readonly<{
  alias: string;
  /** Registry slug, or the model id when a model has no slug. */
  model: string;
  /** Further registry parts the device is built from, such as a Pi riding on a Roomba. */
  parts?: readonly string[];
  placement?: string;
  /**
   * The Gateway that reaches the device, for a model with a way to connect through one.
   * Omit to leave it as it is; null for none.
   */
  gatewayId?: string | null;
}>;

/**
 * The writes a world owner makes from the setup screen. Every statement runs
 * under the owner's RLS context (administrator, tenant_admin), so the database
 * refuses anything outside worlds they administer.
 */
export interface WorldSetupRepository {
  updateWorld(environmentId: string, input: Readonly<{ name: string; description: string; timeZone?: string }>): Promise<void>;
  /**
   * Sets the time from which visitors see the Channel, or null to keep it private (Choose when the Channel is public,
   * Requirement 2.3). A time that is not a date and time with its offset is refused, and nothing is saved.
   */
  setChannelPublicFrom(environmentId: string, from: string | null): Promise<void>;
  createMate(environmentId: string, input: NewMateInput): Promise<string>;
  /** Puts a Mate in a device, or takes it out with null. A device holds at most one Mate. */
  setMateBody(environmentId: string, mateId: string, providerId: string | null): Promise<void>;
  /** Changes a Mate's name and personality; its memories and Body stay. */
  updateMate(environmentId: string, mateId: string, input: MateEdit): Promise<void>;
  /** Sets or clears a Mate's portrait (a picture id in the World's image store); returns the one it replaced. */
  setMatePortrait(environmentId: string, mateId: string, imageId: string | null): Promise<string | null>;
  /**
   * Takes a Mate out of the World for good: its device is free, its name can be used again, and what it said and did
   * stays. Returns the portrait it had, for the caller to delete.
   */
  removeMate(environmentId: string, mateId: string): Promise<string | null>;
  addDevice(environmentId: string, input: NewDeviceInput): Promise<string>;
  /** Renames, moves, or changes what a device is built from. */
  updateDevice(environmentId: string, providerId: string, input: NewDeviceInput): Promise<void>;
  /**
   * The Spend_Alarm check: when today's input plus output tokens (the World's own local day) pass the alarm, returns the
   * numbers, on every call for the rest of that day; otherwise null. It writes nothing, stops nothing and delays nothing.
   */
  spendWarning(environmentId: string): Promise<SpendWarning | null>;
  /** Pauses a device, or resumes it: while paused it wakes no one, nothing acts through it, and its Mate sleeps. */
  setDevicePaused(environmentId: string, providerId: string, paused: boolean): Promise<void>;
  /** Starts pairing a board to a device: stores a one-time code's hash, replacing any unused one. */
  createPairing(environmentId: string, providerId: string, codeHash: Uint8Array, expiresAt: Date): Promise<void>;
  /**
   * A different board paired while the device's board was online and waits:
   * replace the current board with it, or keep the current one.
   */
  decideHeldBoard(environmentId: string, providerId: string, replaceCurrent: boolean): Promise<void>;
  /**
   * The owner confirms what the device's board found: the chosen models become
   * the device's parts, and the board's checks become their capabilities' evidence.
   */
  confirmFound(environmentId: string, providerId: string, chosen: readonly string[]): Promise<void>;
  /** Removes a device from the world; its Mate, if any, stays without a Body. */
  removeDevice(environmentId: string, providerId: string): Promise<void>;
  /**
   * The owner hides or shows one read capability of a device. Runs in the owner's `action_approval`
   * transaction, as the per-capability switch does; the database refuses anything else.
   */
  setCapabilityHidden(environmentId: string, providerId: string, capability: string, hidden: boolean): Promise<void>;
  setCapabilityUse(environmentId: string, providerId: string, capability: string, use: CapabilityUse): Promise<void>;
  /**
   * Pass on readings that changed: the owner saves one capability's trigger setting (`{enabled?, below?, above?,
   * values?}`), or puts it back to the registry's default with `{}`. Runs in the owner's `action_approval` transaction;
   * app.set_trigger_setting checks the rest and refuses with a plain message.
   */
  setTriggerSetting(environmentId: string, providerId: string, capability: string, setting: Readonly<Record<string, unknown>>): Promise<void>;
  /** The Director's Scenario and Heartbeat interval (minutes; null for none). */
  setDirector(environmentId: string, input: DirectorSettings): Promise<void>;
  /** Saves a validated skin, or clears it with null. */
  setTheme(environmentId: string, theme: unknown, prompt: string | null): Promise<void>;
}

type Row = QueryResultRow & Record<string, unknown>;
/** How the owner uses one capability of a device: its switch and its place on the card, in one value. */
export type CapabilityUse = "in_use" | "not_using" | "not_on_device";

type CapabilityDefinition = { name: string; kind: string; sensitive?: boolean };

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

  async setChannelPublicFrom(environmentId: string, from: string | null): Promise<void> {
    this.#assertScope(environmentId);
    const time = from === null ? null : validChannelPublicFrom(from);
    const result = await this.#query(`
      UPDATE app.environment SET channel_public_from = $3, updated_at = now()
      WHERE organization_id = $1 AND id = $2
    `, [this.context.organizationId, environmentId, time]);
    if (result.rowCount !== 1) throw new WorldSetupError("not_found", "World not found.");
  }

  async createMate(environmentId: string, input: NewMateInput): Promise<string> {
    this.#assertScope(environmentId);
    const { name, identitySummary, traits } = validateNewMate(input);
    const character = input.character === undefined ? {} : validateCharacter(input.character);
    const id = randomUUID();
    const profile = {
      schemaVersion: 1,
      mateId: id,
      displayName: name,
      identitySummary,
      personalityTraits: traits,
      talkativeness: input.talkativeness === undefined ? TALKATIVENESS_DEFAULT : validTalkativeness(input.talkativeness),
      recurringConcerns: [],
      establishedFacts: [],
      ...character,
    };
    const continuity = { beliefs: [], goals: [], relationships: [], memories: [] };
    await this.#query(`
      INSERT INTO app.mate (id, organization_id, environment_id, display_name, profile, continuity)
      VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb)
    `, [id, this.context.organizationId, environmentId, name, JSON.stringify(profile), JSON.stringify(continuity)],
    "This world already has a Mate with that name.");
    if (input.providerId) await this.setMateBody(environmentId, id, input.providerId);
    return id;
  }

  async setMateBody(environmentId: string, mateId: string, providerId: string | null): Promise<void> {
    this.#assertScope(environmentId);
    if (!isUuid(mateId) || (providerId !== null && !isUuid(providerId))) {
      throw new WorldSetupError("not_found", "Mate or device not found.");
    }
    const org = this.context.organizationId;
    const mate = await this.client.query(
      `SELECT 1 FROM app.mate WHERE organization_id = $1 AND environment_id = $2 AND id = $3 AND removed_at IS NULL FOR UPDATE`,
      [org, environmentId, mateId],
    );
    if (mate.rowCount !== 1) throw new WorldSetupError("not_found", "Mate not found.");
    if (providerId !== null) {
      const device = await this.client.query<Row>(`
        SELECT e.mate_id
        FROM app.installed_device AS d
        JOIN app.provider AS p
          ON p.id = d.provider_id AND p.organization_id = d.organization_id AND p.environment_id = d.environment_id
        LEFT JOIN app.embodiment AS e ON e.provider_id = d.provider_id
        WHERE d.organization_id = $1 AND d.environment_id = $2 AND d.provider_id = $3 AND p.removed_at IS NULL
      `, [org, environmentId, providerId]);
      const row = device.rows[0];
      if (row === undefined) throw new WorldSetupError("not_found", "Device not found.");
      if (row.mate_id === mateId) return;
      if (row.mate_id !== null) throw new WorldSetupError("conflict", "That device already has a Mate.");
    }
    await this.#query(`DELETE FROM app.embodiment WHERE organization_id = $1 AND environment_id = $2 AND mate_id = $3`,
      [org, environmentId, mateId]);
    if (providerId !== null) {
      await this.#query(`
        INSERT INTO app.embodiment (organization_id, environment_id, mate_id, provider_id)
        VALUES ($1, $2, $3, $4)
      `, [org, environmentId, mateId, providerId], "That device already has a Mate.");
    }
  }

  async updateMate(environmentId: string, mateId: string, input: MateEdit): Promise<void> {
    this.#assertScope(environmentId);
    if (!isUuid(mateId)) throw new WorldSetupError("not_found", "Mate not found.");
    const { name, identitySummary, traits } = validateNewMate(input);
    const character = input.character === undefined ? null : validateCharacter(input.character);
    const talkativeness = input.talkativeness === undefined ? null : validTalkativeness(input.talkativeness);
    if (input.speechVoice !== undefined && input.speechVoice !== null && !/^[A-Z][A-Za-z]{1,39}$/u.test(input.speechVoice)) {
      throw new WorldSetupError("invalid_input", "That voice isn't one of the list.");
    }
    const result = await this.#query(`
      UPDATE app.mate
      SET display_name = $4,
          profile = (profile || jsonb_build_object('displayName', $4::text, 'identitySummary', $5::text, 'personalityTraits', $6::jsonb)
            || CASE WHEN $7::numeric IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('talkativeness', $7::numeric) END
            || CASE WHEN $8::text IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('speechVoice', $8::text) END
            -- The page's character replaces the older fields it showed folded into the background.
            || CASE WHEN $10::jsonb IS NULL THEN '{}'::jsonb
                    ELSE $10::jsonb || jsonb_build_object('recurringConcerns', '[]'::jsonb, 'establishedFacts', '[]'::jsonb) END)
            - CASE WHEN $9::boolean THEN 'speechVoice' ELSE '' END
            - CASE WHEN $10::jsonb IS NULL THEN '' ELSE 'lens' END
            - CASE WHEN $10::jsonb IS NULL OR $10::jsonb ? 'voice' THEN '' ELSE 'voice' END
            - CASE WHEN $10::jsonb IS NULL OR $10::jsonb ? 'background' THEN '' ELSE 'background' END
            - CASE WHEN $10::jsonb IS NULL OR $10::jsonb ? 'sampleLines' THEN '' ELSE 'sampleLines' END,
          version = version + 1, updated_at = now()
      WHERE organization_id = $1 AND environment_id = $2 AND id = $3 AND removed_at IS NULL
    `, [this.context.organizationId, environmentId, mateId, name, identitySummary, JSON.stringify(traits), talkativeness,
        typeof input.speechVoice === "string" ? input.speechVoice : null, input.speechVoice === null,
        character === null ? null : JSON.stringify(character)],
    "This world already has a Mate with that name.");
    if (result.rowCount !== 1) throw new WorldSetupError("not_found", "Mate not found.");
  }

  async setMatePortrait(environmentId: string, mateId: string, imageId: string | null): Promise<string | null> {
    this.#assertScope(environmentId);
    if (!isUuid(mateId)) throw new WorldSetupError("not_found", "Mate not found.");
    if (imageId !== null && !isUuid(imageId)) throw new WorldSetupError("invalid_input", "That picture isn't one of this world's.");
    // The previous id comes from the same row, read under the same row lock as the update.
    const result = await this.#query(`
      WITH previous AS (
        SELECT id, portrait_image_id FROM app.mate
        WHERE organization_id = $1 AND environment_id = $2 AND id = $3 AND removed_at IS NULL
        FOR UPDATE
      )
      UPDATE app.mate AS m
      SET portrait_image_id = $4::uuid, version = m.version + 1, updated_at = now()
      FROM previous
      WHERE m.id = previous.id
      RETURNING previous.portrait_image_id AS previous_image_id
    `, [this.context.organizationId, environmentId, mateId, imageId]);
    const row = result.rows[0] as { previous_image_id?: unknown } | undefined;
    if (row === undefined) throw new WorldSetupError("not_found", "Mate not found.");
    return row.previous_image_id === null || row.previous_image_id === undefined ? null : String(row.previous_image_id);
  }

  async removeMate(environmentId: string, mateId: string): Promise<string | null> {
    this.#assertScope(environmentId);
    if (!isUuid(mateId)) throw new WorldSetupError("not_found", "Mate not found.");
    const scope = [this.context.organizationId, environmentId, mateId];
    // The row stays so history keeps its references. The new version makes a save already under way for this Mate fail.
    const result = await this.#query(`
      WITH previous AS (
        SELECT id, portrait_image_id FROM app.mate
        WHERE organization_id = $1 AND environment_id = $2 AND id = $3 AND removed_at IS NULL
        FOR UPDATE
      )
      UPDATE app.mate AS m
      SET removed_at = now(), portrait_image_id = NULL, version = m.version + 1, updated_at = now()
      FROM previous
      WHERE m.id = previous.id
      RETURNING previous.portrait_image_id AS previous_image_id
    `, scope);
    const row = result.rows[0];
    if (row === undefined) throw new WorldSetupError("not_found", "Mate not found.");
    // Its device, if any, stays in the world as a shared tool.
    await this.#query(`DELETE FROM app.embodiment WHERE organization_id = $1 AND environment_id = $2 AND mate_id = $3`, scope);
    return row.previous_image_id === null || row.previous_image_id === undefined ? null : String(row.previous_image_id);
  }

  async addDevice(environmentId: string, input: NewDeviceInput): Promise<string> {
    this.#assertScope(environmentId);
    const { alias, placement } = validateNewDevice(input);
    const { model, parts } = await this.#modelAndParts(input);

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
    `, [providerId, org, environmentId, model.id]);
    await this.#setParts(environmentId, providerId, model, parts);
    await this.#assignGateway(environmentId, providerId, model, input.gatewayId);
    return providerId;
  }

  async updateDevice(environmentId: string, providerId: string, input: NewDeviceInput): Promise<void> {
    this.#assertScope(environmentId);
    if (!isUuid(providerId)) throw new WorldSetupError("not_found", "Device not found.");
    const alias = text(input.alias, "Device name", 1, 60);
    const placement = input.placement === undefined ? "" : text(input.placement, "Placement", 0, 120);
    const { model, parts } = await this.#modelAndParts(input);
    const org = this.context.organizationId;
    const result = await this.#query(`
      UPDATE app.provider SET display_alias = $4, placement = $5, version = version + 1, updated_at = now()
      WHERE organization_id = $1 AND environment_id = $2 AND id = $3 AND kind = 'installed_device' AND removed_at IS NULL
    `, [org, environmentId, providerId, alias, placement || null], "A device in this world already has that name.");
    if (result.rowCount !== 1) throw new WorldSetupError("not_found", "Device not found.");
    await this.#query(`
      UPDATE app.installed_device SET device_model_id = $4
      WHERE organization_id = $1 AND environment_id = $2 AND provider_id = $3 AND device_model_id <> $4
    `, [org, environmentId, providerId, model.id]);
    await this.#query(`
      DELETE FROM app.installed_device_part WHERE organization_id = $1 AND environment_id = $2 AND provider_id = $3
    `, [org, environmentId, providerId]);
    await this.#setParts(environmentId, providerId, model, parts);
    await this.#assignGateway(environmentId, providerId, model, input.gatewayId);
  }

  /** Says which Gateway reaches a device. Only a model with a way to connect through one can have it. */
  async #assignGateway(environmentId: string, providerId: string, model: Row, gatewayId: string | null | undefined): Promise<void> {
    if (gatewayId === undefined) return;
    if (gatewayId !== null) {
      if (!isUuid(gatewayId)) throw new WorldSetupError("not_found", "Gateway not found.");
      const ways = Array.isArray(model.connections) ? model.connections as { reachedBy?: unknown }[] : [];
      if (!ways.some((way) => Array.isArray(way.reachedBy) && way.reachedBy.includes("gateway"))) {
        throw new WorldSetupError("invalid_input", "That kind of device isn't reached through a gateway.");
      }
    }
    try {
      const result = await this.client.query(`
        UPDATE app.installed_device SET gateway_id = $4, updated_at = now()
        WHERE organization_id = $1 AND environment_id = $2 AND provider_id = $3
          AND ($4::uuid IS NULL OR EXISTS (
            SELECT 1 FROM app.gateway AS g
            WHERE g.organization_id = $1 AND g.environment_id = $2 AND g.id = $4 AND g.removed_at IS NULL))
      `, [this.context.organizationId, environmentId, providerId, gatewayId]);
      if (result.rowCount !== 1) throw new WorldSetupError("not_found", "Gateway not found.");
    } catch (error) {
      if ((error as { code?: string }).code === "23514") {
        throw new WorldSetupError("conflict", "A device with its own board can't also be reached through a gateway.");
      }
      throw error;
    }
  }

  async #modelAndParts(input: NewDeviceInput): Promise<Readonly<{ model: Row; parts: Row[] }>> {
    const model = await this.#model(text(input.model, "Device model", 1, 80));
    const parts: Row[] = [];
    for (const part of (Array.isArray(input.parts) ? input.parts : []).slice(0, 6)) {
      const partRow = await this.#model(text(part, "Part", 1, 80));
      if (partRow.id !== model.id && !parts.some((known) => known.id === partRow.id)) parts.push(partRow);
    }
    return { model, parts };
  }

  /**
   * Records a device's further parts and makes its capabilities those of all
   * its parts. A capability whose part was taken off is marked removed; one
   * that comes back starts unverified, since it is a different part now.
   * A sensitive capability starts Off (owner_enabled false) when its row is first
   * created; a row that already exists keeps what the owner chose.
   */
  async #setParts(environmentId: string, providerId: string, model: Row, parts: readonly Row[]): Promise<void> {
    const org = this.context.organizationId;
    for (const part of parts) {
      await this.#query(`
        INSERT INTO app.installed_device_part (organization_id, environment_id, provider_id, device_model_id)
        VALUES ($1, $2, $3, $4)
      `, [org, environmentId, providerId, part.id]);
    }
    const definitions = [model, ...parts].flatMap(capabilityDefinitions);
    for (const definition of definitions) {
      await this.#query(`
        INSERT INTO app.provider_capability (organization_id, environment_id, provider_id, name, kind, status, owner_enabled)
        VALUES ($1, $2, $3, $4, $5, 'unverified', $6)
        ON CONFLICT (organization_id, environment_id, provider_id, name) DO UPDATE SET
          status = CASE WHEN app.provider_capability.removed_at IS NULL THEN app.provider_capability.status ELSE 'unverified' END,
          behavior_checked = CASE WHEN app.provider_capability.removed_at IS NULL THEN app.provider_capability.behavior_checked END,
          observed_result = CASE WHEN app.provider_capability.removed_at IS NULL THEN app.provider_capability.observed_result END,
          evidence_time = CASE WHEN app.provider_capability.removed_at IS NULL THEN app.provider_capability.evidence_time END,
          kind = EXCLUDED.kind, removed_at = NULL, updated_at = now()
      `, [org, environmentId, providerId, definition.name, definition.kind, definition.sensitive !== true]);
    }
    await this.#query(`
      UPDATE app.provider_capability SET removed_at = now(), updated_at = now()
      WHERE organization_id = $1 AND environment_id = $2 AND provider_id = $3 AND removed_at IS NULL
        AND NOT (name = ANY($4::text[]))
    `, [org, environmentId, providerId, definitions.map((definition) => definition.name)]);
  }

  async #model(key: string): Promise<Row> {
    const model = await this.client.query<Row>(`
      SELECT id, slug, capability_definitions, connections FROM catalog.device_model
      WHERE slug = $1 OR id::text = $1
    `, [key]);
    const row = model.rows[0];
    if (row === undefined) throw new WorldSetupError("not_found", "That device model isn't in the registry.");
    return row;
  }

  async setDevicePaused(environmentId: string, providerId: string, paused: boolean): Promise<void> {
    this.#assertScope(environmentId);
    if (!isUuid(providerId)) throw new WorldSetupError("not_found", "Device not found.");
    const result = await this.#query(`
      UPDATE app.provider
      SET paused_at = CASE WHEN $4 THEN coalesce(paused_at, now()) END, updated_at = now()
      WHERE organization_id = $1 AND environment_id = $2 AND id = $3 AND removed_at IS NULL
    `, [this.context.organizationId, environmentId, providerId, paused]);
    if (result.rowCount !== 1) throw new WorldSetupError("not_found", "Device not found.");
  }

  async setCapabilityHidden(environmentId: string, providerId: string, capability: string, hidden: boolean): Promise<void> {
    if (!this.context.environmentIds.includes(environmentId)) {
      throw new WorldSetupError("not_authorized", "That world is outside this session.");
    }
    if (!isUuid(providerId)) throw new WorldSetupError("not_found", "Device not found.");
    try {
      await this.client.query("SELECT app.set_capability_hidden($1, $2, $3, $4)", [environmentId, providerId, capability, hidden]);
    } catch (error) {
      const { code, message } = error as { code?: string; message?: string };
      const text = typeof message === "string" && message ? `${message.charAt(0).toUpperCase()}${message.slice(1)}.` : "That sense can't be hidden.";
      if (code === "42501") throw new WorldSetupError("not_authorized", text);
      if (code === "P0002") throw new WorldSetupError("not_found", text);
      if (code === "22023") throw new WorldSetupError("invalid_input", text);
      throw error;
    }
  }

  async setCapabilityUse(environmentId: string, providerId: string, capability: string, use: CapabilityUse): Promise<void> {
    if (!this.context.environmentIds.includes(environmentId)) {
      throw new WorldSetupError("not_authorized", "That world is outside this session.");
    }
    if (!isUuid(providerId)) throw new WorldSetupError("not_found", "Device not found.");
    try {
      await this.client.query("SELECT app.set_capability_use($1, $2, $3, $4)", [environmentId, providerId, capability, use]);
    } catch (error) {
      const { code, message } = error as { code?: string; message?: string };
      const text = typeof message === "string" && message ? `${message.charAt(0).toUpperCase()}${message.slice(1)}.` : "That capability can't be set.";
      if (code === "42501") throw new WorldSetupError("not_authorized", text);
      if (code === "P0002") throw new WorldSetupError("not_found", text);
      if (code === "22023") throw new WorldSetupError("invalid_input", text);
      throw error;
    }
  }

  async setTriggerSetting(environmentId: string, providerId: string, capability: string,
    setting: Readonly<Record<string, unknown>>): Promise<void> {
    if (!this.context.environmentIds.includes(environmentId)) {
      throw new WorldSetupError("not_authorized", "That world is outside this session.");
    }
    if (!isUuid(providerId)) throw new WorldSetupError("not_found", "Device not found.");
    try {
      await this.client.query("SELECT app.set_trigger_setting($1, $2, $3, $4::jsonb)",
        [environmentId, providerId, capability, JSON.stringify(setting)]);
    } catch (error) {
      const { code, message } = error as { code?: string; message?: string };
      // A message that starts with a capability's name ("tuya.reading.battery has no trigger …") keeps its case.
      const text = typeof message === "string" && message
        ? `${/^\S*\./u.test(message) ? message.charAt(0) : message.charAt(0).toUpperCase()}${message.slice(1)}.`
        : "That trigger can't be changed.";
      if (code === "42501") throw new WorldSetupError("not_authorized", text);
      if (code === "P0002") throw new WorldSetupError("not_found", text);
      if (code === "22023") throw new WorldSetupError("invalid_input", text);
      throw error;
    }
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
    // Its Mate, if any, stays in the world without a Body.
    await this.#query(`DELETE FROM app.embodiment WHERE organization_id = $1 AND environment_id = $2 AND provider_id = $3`,
      [org, environmentId, providerId]);
    // Its board can no longer report.
    await this.#query(`
      UPDATE app.controller SET revoked_at = now()
      WHERE organization_id = $1 AND environment_id = $2 AND provider_id = $3 AND revoked_at IS NULL
    `, [org, environmentId, providerId]);
    await this.#query(`
      DELETE FROM app.controller_pairing
      WHERE organization_id = $1 AND environment_id = $2 AND provider_id = $3 AND used_at IS NULL
    `, [org, environmentId, providerId]);
  }

  async createPairing(environmentId: string, providerId: string, codeHash: Uint8Array, expiresAt: Date): Promise<void> {
    this.#assertScope(environmentId);
    if (!isUuid(providerId)) throw new WorldSetupError("not_found", "Device not found.");
    if (codeHash.length !== 32) throw new WorldSetupError("invalid_input", "A pairing code hash is 32 bytes.");
    const org = this.context.organizationId;
    const device = await this.client.query(`
      SELECT 1 FROM app.provider
      WHERE organization_id = $1 AND environment_id = $2 AND id = $3 AND kind = 'installed_device' AND removed_at IS NULL
    `, [org, environmentId, providerId]);
    if (device.rowCount !== 1) throw new WorldSetupError("not_found", "Device not found.");
    await this.#query(`
      DELETE FROM app.controller_pairing
      WHERE organization_id = $1 AND environment_id = $2 AND provider_id = $3 AND used_at IS NULL
    `, [org, environmentId, providerId]);
    await this.#query(`
      INSERT INTO app.controller_pairing (organization_id, environment_id, provider_id, code_hash, expires_at)
      VALUES ($1, $2, $3, $4, $5)
    `, [org, environmentId, providerId, Buffer.from(codeHash), expiresAt]);
  }

  async decideHeldBoard(environmentId: string, providerId: string, replaceCurrent: boolean): Promise<void> {
    this.#assertScope(environmentId);
    if (!isUuid(providerId)) throw new WorldSetupError("not_found", "Device not found.");
    try {
      await this.client.query("SELECT app.decide_held_controller($1, $2, $3)", [environmentId, providerId, replaceCurrent]);
    } catch (error) {
      if ((error as { code?: string }).code === "P0002") {
        throw new WorldSetupError("not_found", "No other board is waiting for this device.");
      }
      throw error;
    }
  }

  async confirmFound(environmentId: string, providerId: string, chosen: readonly string[]): Promise<void> {
    this.#assertScope(environmentId);
    if (!isUuid(providerId)) throw new WorldSetupError("not_found", "Device not found.");
    const org = this.context.organizationId;
    const found = await this.client.query<Row>(`
      SELECT i.inventory, i.reported_at, m.slug AS primary_slug,
             coalesce((SELECT array_agg(pm.slug) FROM app.installed_device_part AS part
               JOIN catalog.device_model AS pm ON pm.id = part.device_model_id
               WHERE part.provider_id = i.provider_id
                 AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(pm.connections) AS c WHERE c.value ? 'match')), '{}') AS hand_added
      FROM app.device_inventory AS i
      JOIN app.provider AS p ON p.id = i.provider_id AND p.organization_id = i.organization_id AND p.environment_id = i.environment_id
      JOIN app.installed_device AS d ON d.provider_id = i.provider_id
      JOIN catalog.device_model AS m ON m.id = d.device_model_id
      WHERE i.organization_id = $1 AND i.environment_id = $2 AND i.provider_id = $3 AND p.removed_at IS NULL
    `, [org, environmentId, providerId]);
    const row = found.rows[0];
    if (row === undefined) throw new WorldSetupError("not_found", "This device's board hasn't reported yet.");
    const inventory = row.inventory as { parts?: { model?: unknown; candidates?: unknown; via?: unknown; checks?: unknown }[] };
    const parts = Array.isArray(inventory.parts) ? inventory.parts : [];
    const offered = (part: (typeof parts)[number]): string[] => [
      ...(typeof part.model === "string" ? [part.model] : []),
      ...(Array.isArray(part.candidates) ? part.candidates.filter((item): item is string => typeof item === "string") : []),
    ];
    const picks = [...new Set((Array.isArray(chosen) ? chosen : []).map(String))];
    if (picks.length === 0) throw new WorldSetupError("invalid_input", "Choose at least one part.");
    for (const pick of picks) {
      if (!parts.some((part) => offered(part).includes(pick))) {
        throw new WorldSetupError("invalid_input", "That part isn't one the board found.");
      }
    }
    // Keep the device's main model if it was found; otherwise the board itself leads.
    const primarySlug = String(row.primary_slug ?? "");
    const boardPick = parts.find((part) => part.via === "board" && offered(part).some((slug) => picks.includes(slug)));
    const primary = picks.includes(primarySlug)
      ? primarySlug
      : (boardPick ? offered(boardPick).find((slug) => picks.includes(slug)) : undefined) ?? picks[0]!;
    // Parts added by hand that no board can find, such as a sensor on a GPIO pin, stay.
    const handAdded = Array.isArray(row.hand_added) ? row.hand_added.map(String) : [];
    const { model, parts: partRows } = await this.#modelAndParts({
      alias: "unused",
      model: primary,
      parts: [...picks.filter((slug) => slug !== primary), ...handAdded],
    });
    await this.#query(`
      UPDATE app.installed_device SET device_model_id = $4
      WHERE organization_id = $1 AND environment_id = $2 AND provider_id = $3 AND device_model_id <> $4
    `, [org, environmentId, providerId, model.id]);
    await this.#query(`
      DELETE FROM app.installed_device_part WHERE organization_id = $1 AND environment_id = $2 AND provider_id = $3
    `, [org, environmentId, providerId]);
    await this.#setParts(environmentId, providerId, model, partRows);

    // Each check the board ran on a chosen part is evidence for that capability.
    const definitions = new Map([model, ...partRows].map((item) => [String(item.slug), capabilityDefinitions(item)]));
    const named: unknown[] = [];
    for (const part of parts) {
      const slug = offered(part).find((item) => picks.includes(item));
      const names = new Set((slug === undefined ? [] : definitions.get(slug) ?? []).map((definition) => definition.name));
      for (const check of Array.isArray(part.checks) ? part.checks as { capability?: unknown }[] : []) {
        if (typeof check.capability === "string" && names.has(check.capability)) named.push(check);
      }
    }
    // The same rule a board's report applies when it is reported (Tidy device cards 2.5).
    await this.#query("SELECT app.apply_device_checks($1, $2::jsonb, $3)", [providerId, JSON.stringify(named), row.reported_at]);
    await this.#query(`
      UPDATE app.device_inventory SET confirmed_at = now()
      WHERE organization_id = $1 AND environment_id = $2 AND provider_id = $3
    `, [org, environmentId, providerId]);
  }

  async setDirector(environmentId: string, input: DirectorSettings): Promise<void> {
    this.#assertScope(environmentId);
    const scenario = text(input.scenario, "Scenario", 0, 2_000);
    const minutes = input.heartbeatMinutes;
    if (minutes !== null && (!Number.isInteger(minutes) || minutes < 5 || minutes > 1_440)) {
      throw new WorldSetupError("invalid_input", "The heartbeat must be every 5 to 1440 minutes, or off.");
    }
    if (input.mode !== "setup" && input.mode !== "live") {
      throw new WorldSetupError("invalid_input", "A world is either being set up or live.");
    }
    const hours = input.hours;
    if (hours !== null && (!CLOCK.test(hours.from) || !CLOCK.test(hours.to) || hours.from === hours.to)) {
      throw new WorldSetupError("invalid_input", "Operating hours need a start and an end, like 08:00 to 18:00.");
    }
    if (input.moveBudget !== undefined && (!Number.isInteger(input.moveBudget) || input.moveBudget < 1 || input.moveBudget > MOVE_BUDGET_MOST)) {
      throw new WorldSetupError("invalid_input", `A movement loop may use 1 to ${MOVE_BUDGET_MOST} moves.`);
    }
    const alarm = input.spendAlarm;
    if (alarm !== undefined && alarm !== null && (!Number.isInteger(alarm) || alarm < 1 || alarm > SPEND_ALARM_MAX)) {
      throw new WorldSetupError("invalid_input", "The spend alarm must be a whole number of tokens a day, from 1.");
    }
    const director: Record<string, unknown> = { scenario, mode: input.mode };
    if (input.moveBudget !== undefined) director.moveBudget = input.moveBudget;
    if (alarm !== undefined && alarm !== null) director.spendAlarmTokens = alarm;
    if (minutes !== null) director.heartbeatMinutes = minutes;
    if (hours !== null) director.hours = { from: hours.from, to: hours.to };
    const result = await this.#query(`
      UPDATE app.environment
      SET director = $3::jsonb || CASE WHEN director ? 'lastHeartbeatAt'
        THEN jsonb_build_object('lastHeartbeatAt', director->'lastHeartbeatAt') ELSE '{}'::jsonb END
        || CASE WHEN director ? 'moveBudget' AND NOT ($3::jsonb ? 'moveBudget')
        THEN jsonb_build_object('moveBudget', director->'moveBudget') ELSE '{}'::jsonb END
        || CASE WHEN director ? 'spendAlarmTokens' AND NOT ($3::jsonb ? 'spendAlarmTokens') AND NOT $4::boolean
        THEN jsonb_build_object('spendAlarmTokens', director->'spendAlarmTokens') ELSE '{}'::jsonb END
        || CASE WHEN director ? 'spendAlarmWarnedOn'
        THEN jsonb_build_object('spendAlarmWarnedOn', director->'spendAlarmWarnedOn') ELSE '{}'::jsonb END,
        updated_at = now()
      WHERE organization_id = $1 AND id = $2
    `, [this.context.organizationId, environmentId, JSON.stringify(director), alarm === null]);
    if (result.rowCount !== 1) throw new WorldSetupError("not_found", "World not found.");
  }

  async spendWarning(environmentId: string): Promise<SpendWarning | null> {
    this.#assertScope(environmentId);
    // A read, not a claim: the same answer on every load for the rest of the World's local day. No alarm set: no row.
    const result = await this.#query(`
      SELECT (SELECT coalesce(sum(coalesce(u.input_tokens, 0)::bigint + coalesce(u.output_tokens, 0)), 0)
                FROM app.model_usage_record AS u
               WHERE u.organization_id = e.organization_id AND u.environment_id = e.id
                 AND u.called_at >= date_trunc('day', now() AT TIME ZONE e.time_zone) AT TIME ZONE e.time_zone) AS tokens,
             (e.director->>'spendAlarmTokens')::bigint AS alarm
        FROM app.environment AS e
       WHERE e.organization_id = $1 AND e.id = $2 AND e.director ? 'spendAlarmTokens'
    `, [this.context.organizationId, environmentId]);
    const row = result.rows[0];
    return row === undefined || Number(row.tokens) <= Number(row.alarm) ? null : { tokens: Number(row.tokens), alarm: Number(row.alarm) };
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

function capabilityDefinitions(model: Row): CapabilityDefinition[] {
  return Array.isArray(model.capability_definitions) ? model.capability_definitions as CapabilityDefinition[] : [];
}

/**
 * The rules for a new device's own fields, shared by the add-device action and
 * the draft_device_setup tool so the two cannot drift apart. It checks lengths
 * and trims; whether the model, parts and Gateway exist is checked where they are read.
 */
export function validateNewDevice(input: NewDeviceInput): Readonly<{
  alias: string; placement: string; model: string; parts: readonly string[];
}> {
  return {
    alias: text(input.alias, "Device name", 1, 60),
    placement: input.placement === undefined ? "" : text(input.placement, "Placement", 0, 120),
    model: text(input.model, "Device model", 1, 80),
    parts: (Array.isArray(input.parts) ? input.parts : []).slice(0, 6).map((part) => text(part, "Part", 1, 80)),
  };
}

/** The rules for a new Mate's own fields, shared by the add-Mate action and the draft_mate_onboarding tool. */
export function validateNewMate(input: Pick<NewMateInput, "name" | "identitySummary" | "traits">): Readonly<{ name: string; identitySummary: string; traits: readonly string[] }> {
  const traits = Array.isArray(input.traits) ? input.traits : [];
  if (traits.length > CHARACTER_LIMITS.traits) throw new WorldSetupError("invalid_input", `Give at most ${CHARACTER_LIMITS.traits} traits.`);
  return {
    name: text(input.name, "Mate name", 1, CHARACTER_LIMITS.name),
    identitySummary: text(input.identitySummary, "Who they are", 1, CHARACTER_LIMITS.identitySummary),
    traits: traits.map((trait) => text(trait, "Trait", 1, CHARACTER_LIMITS.trait)),
  };
}

/**
 * The rules for a Mate's voice, background and sample lines. An empty voice or background, or no sample lines, is
 * left out of what is returned, so saving it clears that part.
 */
export function validateCharacter(input: CharacterInput): Readonly<{ voice?: string; background?: string; sampleLines?: readonly string[] }> {
  const voice = input.voice === undefined || input.voice === null ? "" : text(input.voice, "Voice", 0, CHARACTER_LIMITS.voice);
  const background = input.background === undefined || input.background === null ? "" : text(input.background, "Background", 0, CHARACTER_LIMITS.background);
  const given = input.sampleLines === undefined || input.sampleLines === null ? [] : input.sampleLines;
  if (!Array.isArray(given)) throw new WorldSetupError("invalid_input", "Sample lines must be a list.");
  const sampleLines = given.map((line) => text(line, "Sample line", 0, CHARACTER_LIMITS.sampleLine)).filter((line) => line !== "");
  if (sampleLines.length > CHARACTER_LIMITS.sampleLines) {
    throw new WorldSetupError("invalid_input", `Give at most ${CHARACTER_LIMITS.sampleLines} sample lines.`);
  }
  return { ...(voice ? { voice } : {}), ...(background ? { background } : {}), ...(sampleLines.length > 0 ? { sampleLines } : {}) };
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

/** What a time sent for Channel_Public_From is refused with. */
export const NOT_A_TIME = "That isn't a date and time.";

/**
 * A Channel_Public_From time as it is stored: an ISO date and time with its offset or Z, as an ISO time in UTC. Anything
 * else, a date alone or a time with no offset among them, is refused (Choose when the Channel is public, Requirement 2.5).
 */
export function validChannelPublicFrom(value: unknown): string {
  const text = typeof value === "string" ? value.trim() : "";
  const parts = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(?:Z|([+-])(\d{2}):(\d{2}))$/iu.exec(text);
  const time = parts === null ? Number.NaN : Date.parse(text);
  if (parts === null || Number.isNaN(time)) throw new WorldSetupError("invalid_input", NOT_A_TIME);
  // A day or time that doesn't exist, such as 31 February or 24:00, would roll over to another; it is refused instead.
  const [year, month, day, hour, minute, second, , offsetHours, offsetMinutes] = parts.slice(1).map((part) => Number(part ?? 0));
  const wall = new Date(Date.UTC(year!, month! - 1, day!, hour!, minute!, second!));
  const exists = wall.getUTCFullYear() === year && wall.getUTCMonth() === month! - 1 && wall.getUTCDate() === day
    && wall.getUTCHours() === hour && wall.getUTCMinutes() === minute && wall.getUTCSeconds() === second;
  if (!exists || offsetHours! > 23 || offsetMinutes! > 59) throw new WorldSetupError("invalid_input", NOT_A_TIME);
  return new Date(time).toISOString();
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
