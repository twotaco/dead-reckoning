import { randomBytes } from "node:crypto";

import type { ObservationIngestResult, VerifiedPrincipalContext } from "@dead-reckoning/postgres";

import {
  ControllerError,
  parseControllerObservation,
  parseInventory,
  sha256,
  shortText,
  type ControllerService,
  type DeviceScope,
} from "./controllers.js";

/** The one line the owner pastes on the Gateway's computer. */
export function gatewayInstallCommand(origin: string, code: string): string {
  return `curl -fsSL ${origin}/gateway | sh -s -- ${code}`;
}

type QueryExecutor = {
  query<Row extends object>(sql: string, values: readonly unknown[]): Promise<{ rows: Row[] }>;
};

/** One protocol field a Gateway asks the owner for, with the model's default merged in. Never a value. */
export type GatewayConnectionField = Readonly<{ label: string; required?: boolean; secret?: boolean; default?: unknown }>;
export type GatewaySetting = Readonly<{ label: string; unit: string; min: number; max: number; default: number }>;

/** What a Gateway needs to reach one assigned device. It holds no login: Animates has none. */
export type GatewayDevice = Readonly<{
  id: string;
  name: string;
  model: string;
  protocol: Readonly<{ slug: string; version: number }>;
  /** Protocol feature to this model's own capability name. */
  features: Readonly<Record<string, string>>;
  connectionFields: Readonly<Record<string, GatewayConnectionField>>;
  settings: Readonly<Record<string, GatewaySetting>>;
}>;

export type PairedGateway = Readonly<{ token: string; worldName: string; gatewayName: string }>;

type DeviceRow = {
  provider_id: string;
  device_name: string;
  model_slug: string | null;
  way: { features?: unknown; defaults?: unknown };
  protocol: {
    slug: string; version: number; features: Record<string, { kind?: string }>;
    connectionFields: Record<string, GatewayConnectionField>; settings: Record<string, GatewaySetting>;
  };
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const SPEAKS = /^([a-z0-9]+(?:-[a-z0-9]+)*)@([1-9][0-9]{0,5})$/u;

/**
 * What a paired Gateway talks to. It authenticates with its own token, and
 * each device request names one device that must be assigned to it. Checks,
 * Observations and Stills then run through the controller handlers, under
 * that Gateway's principal and that one device, so the database refuses
 * anything else. A Gateway never claims or runs device actions.
 */
export class GatewayService {
  constructor(
    private readonly database: QueryExecutor,
    private readonly controllers: ControllerService,
  ) {}

  async pair(input: Readonly<{ code?: unknown; computer?: unknown; speaks?: unknown }>): Promise<PairedGateway> {
    const code = typeof input.code === "string" ? input.code.trim() : "";
    if (code.length < 16 || code.length > 64) throw new ControllerError("invalid_input", "That code has expired or was already used.");
    const speaks = parseSpeaks(input.speaks) ?? [];
    const token = randomBytes(32).toString("base64url");
    try {
      const result = await this.database.query<{ world_name: string; gateway_name: string }>(
        "SELECT world_name, gateway_name FROM app.pair_gateway($1, $2, $3, $4::jsonb)",
        [Buffer.from(sha256(code)), Buffer.from(sha256(token)), shortText(input.computer, 120), JSON.stringify(speaks)],
      );
      const row = result.rows[0];
      if (row === undefined) throw new Error("Pairing returned no gateway");
      return { token, worldName: row.world_name, gatewayName: row.gateway_name };
    } catch (error) {
      if ((error as { code?: string }).code === "22023") {
        throw new ControllerError("invalid_input", "That code has expired or was already used. Press Reconnect on the gateway for a new one.");
      }
      throw error;
    }
  }

  /**
   * The devices assigned to this Gateway, each merged with its model's
   * defaults. Asking counts as the Gateway being seen, and `speaks`
   * (like "rtsp-onvif@1,other@2") says which protocols it has drivers for.
   */
  async devices(token: string | undefined, speaksQuery?: unknown): Promise<readonly GatewayDevice[]> {
    const digest = this.#digest(token);
    const speaks = typeof speaksQuery === "string" ? parseSpeaks(speaksQuery.split(",").filter(Boolean).map((item) => {
      const [protocol, version] = item.split("@");
      return { protocol, version: Number(version) };
    })) : undefined;
    const seen = await this.database.query<{ seen: boolean }>(
      "SELECT app.touch_gateway($1, $2::jsonb) AS seen", [digest, speaks === undefined ? null : JSON.stringify(speaks)]);
    if (seen.rows[0]?.seen !== true) throw gatewayGone();
    await this.database.query("SELECT app.record_gateway_online($1)", [digest]);
    const rows = await this.database.query<DeviceRow>("SELECT * FROM app.list_gateway_devices($1)", [digest]);
    return rows.rows.map((row) => mergeDevice(row).device);
  }

  /** A device's check results, stored as its one part, so "Looks right" works as it does for a board. */
  async checks(token: string | undefined, deviceId: string, body: unknown): Promise<void> {
    const { scope, device, checkable } = await this.#device(token, deviceId, "controller_report");
    const input = (body ?? {}) as Record<string, unknown>;
    const checks = Array.isArray(input.checks) ? input.checks : [];
    for (const check of checks) {
      const capability = (check as { capability?: unknown } | null)?.capability;
      if (typeof capability !== "string" || !checkable.has(capability)) {
        throw new ControllerError("invalid_input", "A check must name a capability this device's model maps to a feature the gateway can check.");
      }
    }
    const inventory = parseInventory({
      agentVersion: input.agentVersion,
      parts: [{ model: device.model, via: "wifi", description: device.name, checks }],
    });
    await this.controllers.reportFor(scope, inventory);
  }

  async observe(token: string | undefined, deviceId: string, body: unknown): Promise<ObservationIngestResult> {
    const { scope, checkable } = await this.#device(token, deviceId, "observation_ingest");
    const input = parseControllerObservation(body);
    if (!checkable.has(input.observationType)) {
      throw new ControllerError("invalid_input", "An observation must be of a capability this device's model maps to a feature.");
    }
    return this.controllers.observeFor(scope, body);
  }

  async addStill(token: string | undefined, deviceId: string, jpeg: Uint8Array): Promise<string> {
    const { scope } = await this.#device(token, deviceId, "media_upload");
    return this.controllers.addStillFor(scope, jpeg);
  }

  #digest(token: string | undefined): Buffer {
    if (token === undefined || token.length < 32 || token.length > 128) throw gatewayGone();
    return Buffer.from(sha256(token));
  }

  /** Resolves the token and one assigned device; refuses anything else. */
  async #device(
    token: string | undefined,
    deviceId: string,
    operation: "controller_report" | "observation_ingest" | "media_upload",
  ): Promise<Merged & Readonly<{ scope: DeviceScope }>> {
    const digest = this.#digest(token);
    if (!UUID.test(deviceId)) throw new ControllerError("invalid_input", "That isn't a device id.");
    const result = await this.database.query<{ principal_id: string; organization_id: string; environment_id: string; provider_id: string }>(
      "SELECT principal_id, organization_id, environment_id, provider_id FROM app.resolve_gateway_device($1, $2)",
      [digest, deviceId.toLowerCase()],
    );
    const row = result.rows[0];
    if (row === undefined || result.rows.length !== 1) {
      throw new ControllerError("unauthenticated", "This gateway doesn't reach that device (any more).");
    }
    const listed = await this.database.query<DeviceRow>("SELECT * FROM app.list_gateway_devices($1)", [digest]);
    const found = listed.rows.find((item) => item.provider_id === row.provider_id);
    if (found === undefined) throw new ControllerError("invalid_input", "That device isn't reached through a gateway protocol.");
    const context: VerifiedPrincipalContext = {
      principalId: row.principal_id,
      principalType: "environment_gateway",
      organizationId: row.organization_id,
      environmentIds: [row.environment_id],
      operation,
      deviceId: row.provider_id,
    };
    return { scope: { context, providerId: row.provider_id, source: "gateway" }, ...mergeDevice(found) };
  }
}

function gatewayGone(): ControllerError {
  return new ControllerError("unauthenticated", "This gateway isn't paired any more. Press Reconnect on it in your World's Mates & devices tab.");
}

/** Protocols and versions a Gateway says it has drivers for; null when there is nothing valid to record. */
function parseSpeaks(value: unknown): readonly Readonly<{ protocol: string; version: number }>[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.length > 50) throw new ControllerError("invalid_input", "speaks must be a short list of protocols.");
  return value.map((item) => {
    const { protocol, version } = (item ?? {}) as { protocol?: unknown; version?: unknown };
    if (typeof protocol !== "string" || typeof version !== "number" || !SPEAKS.test(`${protocol}@${version}`)) {
      throw new ControllerError("invalid_input", "Each protocol is a name and a version, such as rtsp-onvif@1.");
    }
    return { protocol, version };
  });
}

/**
 * A device as the Gateway sees it, and the capabilities it may check or report
 * for: those mapped to a reading or an event, never an action.
 */
type Merged = Readonly<{ device: GatewayDevice; checkable: ReadonlySet<string> }>;

function mergeDevice(row: DeviceRow): Merged {
  const defaults = (row.way.defaults !== null && typeof row.way.defaults === "object" ? row.way.defaults : {}) as Record<string, unknown>;
  const map = (row.way.features !== null && typeof row.way.features === "object" ? row.way.features : {}) as Record<string, unknown>;
  const features: Record<string, string> = {};
  const checkable = new Set<string>();
  for (const [feature, capability] of Object.entries(map)) {
    if (typeof capability !== "string") continue;
    features[feature] = capability;
    // An action feature is declared so models can say they have it; the Gateway never checks or reports it.
    if (row.protocol.features[feature]?.kind !== "action") checkable.add(capability);
  }
  const connectionFields = Object.fromEntries(Object.entries(row.protocol.connectionFields).map(([name, field]) => {
    const { default: protocolDefault, ...rest } = field;
    const value = name in defaults ? defaults[name] : protocolDefault;
    // A secret never carries a value, whatever the registry says.
    return [name, field.secret === true || value === undefined ? rest : { ...rest, default: value }];
  }));
  const settings = Object.fromEntries(Object.entries(row.protocol.settings).map(([name, setting]) => [
    name, name in defaults && typeof defaults[name] === "number" ? { ...setting, default: defaults[name] } : setting,
  ]));
  return {
    checkable,
    device: {
      id: row.provider_id,
      name: row.device_name,
      model: String(row.model_slug ?? ""),
      protocol: { slug: row.protocol.slug, version: row.protocol.version },
      features,
      connectionFields,
      settings,
    },
  };
}
