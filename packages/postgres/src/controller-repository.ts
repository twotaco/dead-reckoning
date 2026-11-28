import type { QueryResultRow } from "pg";

import type { RepositoryTransactionClient } from "./repositories.js";
import type { VerifiedPrincipalContext } from "./transaction-runner.js";

/** One check a Controller ran on a part when it found it. */
export type InventoryCheck = Readonly<{
  capability: string;
  ok: boolean;
  result: string;
  /** Why a failed check failed when the cause was not the capability: the device could not be reached, or its login was refused. */
  reason?: "unreachable" | "login";
}>;

/** One part a Controller found wired to its board. */
export type InventoryPart = Readonly<{
  /** The registry model it recognized, by slug, or null. */
  model: string | null;
  /** Models it could be, when a rule fits more than one (an I2C address shared by two sensors). */
  candidates: readonly string[];
  /** What the board saw, for the owner and for a registry proposal when nothing matched. */
  description: string;
  /** How it is reached: board, camera, usb, i2c, one-wire, serial, gpio, or wifi (on the same network as the board). */
  via: string;
  checks: readonly InventoryCheck[];
  /** For a camera: which way it points relative to the Body's front, from the board's configuration. */
  facing?: "forward" | "rear" | "left" | "right" | "up" | "down";
}>;

export type DeviceInventory = Readonly<{
  board: string | null;
  agentVersion: string | null;
  parts: readonly InventoryPart[];
  /** Which parts were found, without check results, so a new battery reading doesn't ask the owner again. */
  signature: string;
}>;

/** A registry model's public rules for recognizing it on a board. */
export type RecognitionRule = Readonly<{
  model: string; via: string; protocol: string | null; match: unknown;
  /** How the part is wired, when its way says (a board's voice: the button's GPIO, the lights' SPI device and count). */
  wiring?: Readonly<Record<string, unknown>>;
}>;

export class ControllerReportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ControllerReportError";
  }
}

/**
 * What a paired board may do: read the registry's recognition rules and
 * report what it found on its own device. Runs as the board's
 * environment_gateway principal under RLS; the database limits it to the one
 * device it was paired to.
 */
export interface ControllerRepository {
  recognition(): Promise<readonly RecognitionRule[]>;
  report(providerId: string, inventory: DeviceInventory): Promise<void>;
  /** Registers a still the board took and the server stored; its id goes on an Observation. */
  registerStill(input: Readonly<{ mediaId: string; objectKey: string; byteSize: number; sha256: string; capturedAt: Date }>): Promise<void>;
  /** A board's voice: registers a recording the owner chose to keep, stored as raw PCM; its id goes in its Observation's fact. */
  registerAudio(input: Readonly<{ mediaId: string; objectKey: string; byteSize: number; sha256: string; capturedAt: Date }>): Promise<void>;
  /** Registers a clip the Gateway recorded from the camera's sub-stream; linked to its detection Observation when observationId is provided. */
  registerClip(input: Readonly<{ mediaId: string; objectKey: string; byteSize: number; sha256: string; capturedAt: Date; observationId?: string; capturedOffsetSeconds?: number }>): Promise<void>;
  /** When the device's own Observation in this World arrived, read under the Gateway's own context; null if it isn't one. */
  observationArrival(observationId: string, providerId: string): Promise<Date | null>;
}

type Row = QueryResultRow & Record<string, unknown>;

export class PgControllerRepository implements ControllerRepository {
  constructor(
    private readonly client: RepositoryTransactionClient,
    private readonly context: VerifiedPrincipalContext,
  ) {}

  async recognition(): Promise<readonly RecognitionRule[]> {
    this.#assertController();
    const result = await this.client.query<Row>(`
      SELECT m.slug, c.value AS connection
      FROM catalog.device_model AS m, jsonb_array_elements(m.connections) WITH ORDINALITY AS c(value, position)
      WHERE m.slug IS NOT NULL AND c.value ? 'match'
      ORDER BY m.slug, c.position
    `);
    return result.rows.map((row) => {
      const connection = row.connection as { via?: unknown; protocol?: unknown; match?: unknown; wiring?: unknown };
      const wiring = connection.wiring;
      return {
        model: String(row.slug),
        via: typeof connection.via === "string" ? connection.via : "",
        protocol: typeof connection.protocol === "string" ? connection.protocol : null,
        match: connection.match ?? null,
        ...(typeof wiring === "object" && wiring !== null && !Array.isArray(wiring) ? { wiring: wiring as Record<string, unknown> } : {}),
      };
    });
  }

  async report(providerId: string, inventory: DeviceInventory): Promise<void> {
    this.#assertController();
    const [environmentId] = this.context.environmentIds;
    const org = this.context.organizationId;
    // A report that matches what the owner already confirmed stays confirmed.
    const written = await this.client.query(`
      INSERT INTO app.device_inventory (organization_id, environment_id, provider_id, inventory, reported_at)
      VALUES ($1, $2, $3, $4::jsonb, now())
      ON CONFLICT (provider_id) DO UPDATE SET
        reported_at = now(),
        confirmed_at = CASE WHEN app.device_inventory.inventory->'signature' = EXCLUDED.inventory->'signature'
          THEN app.device_inventory.confirmed_at END,
        inventory = EXCLUDED.inventory
    `, [org, environmentId, providerId, JSON.stringify(inventory)]);
    if (written.rowCount !== 1) throw new ControllerReportError("This board is not paired to that device.");
    // Each check marks its capability working or not working now, without waiting for the owner.
    const checks = inventory.parts.flatMap((part) => part.checks);
    if (checks.length > 0) await this.client.query("SELECT app.apply_device_checks($1, $2::jsonb, now())", [providerId, JSON.stringify(checks)]);
    await this.client.query(`
      UPDATE app.controller SET last_seen_at = now(), board = coalesce($4, board)
      WHERE organization_id = $1 AND environment_id = $2 AND provider_id = $3 AND revoked_at IS NULL
    `, [org, environmentId, providerId, inventory.board]);
  }

  async registerStill(input: Readonly<{ mediaId: string; objectKey: string; byteSize: number; sha256: string; capturedAt: Date }>): Promise<void> {
    if (this.context.principalType !== "environment_gateway" || this.context.operation !== "media_upload") {
      throw new ControllerReportError("Only a paired board can add its pictures.");
    }
    const [environmentId] = this.context.environmentIds;
    await this.client.query(`
      INSERT INTO app.media_object (id, organization_id, environment_id, object_key, media_kind, mime_type, byte_size, sha256, captured_at, status)
      VALUES ($1, $2, $3, $4, 'still', 'image/jpeg', $5, $6, $7, 'available')
    `, [input.mediaId, this.context.organizationId, environmentId, input.objectKey, input.byteSize, input.sha256, input.capturedAt]);
  }

  async registerAudio(input: Readonly<{ mediaId: string; objectKey: string; byteSize: number; sha256: string; capturedAt: Date }>): Promise<void> {
    if (this.context.principalType !== "environment_gateway" || this.context.operation !== "media_upload") {
      throw new ControllerReportError("Only a paired board can keep its recordings.");
    }
    const [environmentId] = this.context.environmentIds;
    await this.client.query(`
      INSERT INTO app.media_object (id, organization_id, environment_id, object_key, media_kind, mime_type, byte_size, sha256, captured_at, status)
      VALUES ($1, $2, $3, $4, 'audio', 'audio/L16', $5, $6, $7, 'available')
    `, [input.mediaId, this.context.organizationId, environmentId, input.objectKey, input.byteSize, input.sha256, input.capturedAt]);
  }

  async observationArrival(observationId: string, providerId: string): Promise<Date | null> {
    if (this.context.principalType !== "environment_gateway" || this.context.operation !== "media_upload") {
      throw new ControllerReportError("Only a paired board can upload clips.");
    }
    const [environmentId] = this.context.environmentIds;
    const result = await this.client.query<{ received_at: Date | string }>(
      "SELECT received_at FROM app.observation WHERE id = $1 AND provider_id = $2 AND organization_id = $3 AND environment_id = $4",
      [observationId, providerId, this.context.organizationId, environmentId],
    );
    const row = result.rows[0];
    return row === undefined ? null : new Date(row.received_at);
  }

  async registerClip(input: Readonly<{ mediaId: string; objectKey: string; byteSize: number; sha256: string; capturedAt: Date; observationId?: string; capturedOffsetSeconds?: number }>): Promise<void> {
    if (this.context.principalType !== "environment_gateway" || this.context.operation !== "media_upload") {
      throw new ControllerReportError("Only a paired board can upload clips.");
    }
    const [environmentId] = this.context.environmentIds;
    await this.client.query(`
      INSERT INTO app.media_object (id, organization_id, environment_id, object_key, media_kind, mime_type, byte_size, sha256, captured_at, status, observation_id, captured_offset_seconds)
      VALUES ($1, $2, $3, $4, 'clip', 'video/mp4', $5, $6, $7, 'available', $8, $9)
    `, [input.mediaId, this.context.organizationId, environmentId, input.objectKey, input.byteSize, input.sha256, input.capturedAt, input.observationId ?? null, input.capturedOffsetSeconds ?? null]);
  }

  #assertController(): void {
    if (this.context.principalType !== "environment_gateway" || this.context.operation !== "controller_report") {
      throw new ControllerReportError("Only a paired board can report its parts.");
    }
  }
}
