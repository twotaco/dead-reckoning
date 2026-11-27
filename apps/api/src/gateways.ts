import { randomBytes } from "node:crypto";

import type { CameraPreset, ClaimedDeviceAction, ObservationIngestResult, VerifiedPrincipalContext } from "@dead-reckoning/postgres";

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
export type GatewaySetting = Readonly<{ label: string; unit: string; min?: number; max?: number; default: number | string }>;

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
  /** The model's capability definitions, so the Gateway can see each Control's command. No login is in them. */
  capabilities: readonly Readonly<Record<string, unknown>>[];
  /** Steer gateway cameras: the device's Saved_Views (name, pan, tilt, and a preset's token). Empty for any other device. */
  views: readonly GatewayView[];
  /** Steer gateway cameras: the range the owner allows for each ownerRange setting. Empty for any other device. */
  ranges: readonly GatewayRange[];
}>;

export type GatewayView = Readonly<{ name: string; pan: number; tilt: number; preset?: string }>;
export type GatewayRange = Readonly<{ capability: string; setting: string; smallest: number; largest: number }>;

/** The most presets a Gateway may report for one camera with its checks. */
export const MAX_CAMERA_PRESETS = 16;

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
  capabilities?: unknown;
  views?: unknown;
  ranges?: unknown;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const SPEAKS = /^([a-z0-9]+(?:-[a-z0-9]+)*)@([1-9][0-9]{0,5})$/u;

/**
 * What a paired Gateway talks to. It authenticates with its own token, and
 * each device request names one device that must be assigned to it. Checks,
 * Observations and Stills then run through the controller handlers, under
 * that Gateway's principal and that one device, so the database refuses
 * anything else. A Gateway claims and reports only the actions of its one device.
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
    const { scope, device, checkable, controls } = await this.#device(token, deviceId, "controller_report");
    const input = (body ?? {}) as Record<string, unknown>;
    const checks = Array.isArray(input.checks) ? input.checks : [];
    for (const check of checks) {
      const capability = (check as { capability?: unknown } | null)?.capability;
      if (typeof capability !== "string" || !(checkable.has(capability) || controls.has(capability))) {
        throw new ControllerError("invalid_input", "A check must name a capability this device's model maps to a feature the gateway can check.");
      }
    }
    const inventory = parseInventory({
      agentVersion: input.agentVersion,
      parts: [{ model: device.model, via: "wifi", description: device.name, checks }],
    });
    // Steer gateway cameras: a camera that turns to saved views reports its own presets with its checks.
    const presets = input.presets === undefined ? undefined : parsePresets(input.presets, "pan-tilt" in device.features);
    await this.controllers.reportFor(scope, inventory, presets);
  }

  async observe(token: string | undefined, deviceId: string, body: unknown): Promise<ObservationIngestResult> {
    const { scope, checkable } = await this.#device(token, deviceId, "observation_ingest");
    const input = parseControllerObservation(body);
    if (!checkable.has(input.observationType)) {
      throw new ControllerError("invalid_input", "An observation must be of a capability this device's model maps to a feature.");
    }
    return this.controllers.observeFor(scope, body);
  }

  /** The next approved action for one assigned device, claimed once; null when there is none. */
  async claim(token: string | undefined, deviceId: string): Promise<ClaimedDeviceAction | null> {
    const { scope } = await this.#device(token, deviceId, "action_claim");
    return this.controllers.claimActionFor(scope);
  }

  /** How a claimed action went, as the Gateway saw it. */
  async finish(token: string | undefined, deviceId: string, actionId: unknown, body: unknown): Promise<void> {
    const { scope } = await this.#device(token, deviceId, "action_result");
    await this.controllers.finishActionFor(scope, actionId, body);
  }

  async addStill(token: string | undefined, deviceId: string, jpeg: Uint8Array): Promise<string> {
    const { scope } = await this.#device(token, deviceId, "media_upload");
    return this.controllers.addStillFor(scope, jpeg);
  }

  /**
   * A clip from a camera's detection. `capturedOffsetSeconds`: from the detection to the clip's first frame, shown with
   * it. `sentAfterSeconds`: from the detection to when Animates had its Observation, so the clip is dated by Animates'
   * own clock as the Observation's arrival less that, plus the offset (Requirement 1.9).
   */
  async addClip(
    token: string | undefined, deviceId: string, observationId: string | undefined, capturedOffsetSeconds: number | undefined, mp4: Uint8Array,
    sentAfterSeconds?: number,
  ): Promise<string> {
    const { scope } = await this.#device(token, deviceId, "media_upload");
    const seconds = (value: number | undefined, most: number) =>
      value !== undefined && Number.isFinite(value) && value >= 0 && value <= most ? value : undefined;
    const offset = seconds(capturedOffsetSeconds, 3_600);
    // The outbox keeps an Observation for up to six hours.
    const sentAfter = seconds(sentAfterSeconds, 6 * 3_600);
    let capturedAt: Date | undefined;
    if (observationId !== undefined) {
      if (!UUID.test(observationId)) throw new ControllerError("invalid_input", "That isn't an observation id.");
      const result = await this.database.query<{ id: string; received_at: Date | string }>(
        "SELECT id, received_at FROM app.observation WHERE id = $1 AND provider_id = $2 AND organization_id = $3 AND environment_id = $4",
        [observationId.toLowerCase(), deviceId.toLowerCase(), scope.context.organizationId, scope.context.environmentIds[0]],
      );
      const row = result.rows[0];
      // Only the device's own Observation in its own World (Requirement 2.3).
      if (row === undefined) throw new ControllerError("forbidden", "That observation doesn't belong to this device.");
      // Its first frame by Animates' clock: the detection (its Observation's arrival less the time it took to arrive)
      // plus the delay the Gateway measured.
      if (row.received_at !== undefined) {
        capturedAt = new Date(new Date(row.received_at).getTime() + Math.round(((offset ?? 0) - (sentAfter ?? 0)) * 1000));
      }
    }
    return this.controllers.addClipFor(scope, mp4, observationId?.toLowerCase(), offset, capturedAt);
  }

  #digest(token: string | undefined): Buffer {
    if (token === undefined || token.length < 32 || token.length > 128) throw gatewayGone();
    return Buffer.from(sha256(token));
  }

  /** Resolves the token and one assigned device; refuses anything else. */
  async #device(
    token: string | undefined,
    deviceId: string,
    operation: "controller_report" | "observation_ingest" | "media_upload" | "action_claim" | "action_result",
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

/** A camera's own presets as its Gateway read them, checked: at most 16, short tokens and names, numbers from -1 to 1. */
export function parsePresets(value: unknown, turnsToViews: boolean): readonly CameraPreset[] {
  if (!turnsToViews) throw new ControllerError("invalid_input", "Only a camera that turns to saved views reports presets.");
  if (!Array.isArray(value) || value.length > MAX_CAMERA_PRESETS) {
    throw new ControllerError("invalid_input", `presets must be a list of at most ${MAX_CAMERA_PRESETS}.`);
  }
  const axis = (item: unknown) => item === null || (typeof item === "number" && Number.isFinite(item) && item >= -1 && item <= 1);
  return value.map((entry) => {
    const preset = (entry ?? {}) as Record<string, unknown>;
    const keys = Object.keys(preset);
    if (typeof entry !== "object" || entry === null || Array.isArray(entry) || keys.some((key) => !["token", "name", "pan", "tilt"].includes(key))
      || typeof preset.token !== "string" || preset.token.length < 1 || preset.token.length > 64
      || typeof preset.name !== "string" || preset.name.length > 80
      || !axis(preset.pan ?? null) || !axis(preset.tilt ?? null)) {
      throw new ControllerError("invalid_input", "Each preset is its token, its name, and its pan and tilt from -1 to 1 (or null).");
    }
    return { token: preset.token, name: preset.name, pan: (preset.pan ?? null) as number | null, tilt: (preset.tilt ?? null) as number | null };
  });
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
 * A device as the Gateway sees it. `checkable` is what it may check or report
 * for: those mapped to a reading or an event. `controls` are the actions it
 * runs (a Tuya command or operation, a Tapo set control, a camera's pan and
 * tilt), which it may check but never report.
 */
type Merged = Readonly<{ device: GatewayDevice; checkable: ReadonlySet<string>; controls: ReadonlySet<string> }>;

type ProtocolFeatures = Record<string, { kind?: string }>;

/** A feature's kind: an exact name first, then a pattern such as `status:*`, which matches any name after its colon. */
function featureKind(features: ProtocolFeatures, feature: string): string | undefined {
  const exact = features[feature];
  if (exact !== undefined) return exact.kind;
  for (const [name, declared] of Object.entries(features)) {
    if (name.endsWith(":*") && feature.length > name.length - 1 && feature.startsWith(name.slice(0, -1))) return declared.kind;
  }
  return undefined;
}

function mergeDevice(row: DeviceRow): Merged {
  const defaults = (row.way.defaults !== null && typeof row.way.defaults === "object" ? row.way.defaults : {}) as Record<string, unknown>;
  const map = (row.way.features !== null && typeof row.way.features === "object" ? row.way.features : {}) as Record<string, unknown>;
  const features: Record<string, string> = {};
  const checkable = new Set<string>();
  const controls = new Set<string>();
  for (const [feature, capability] of Object.entries(map)) {
    if (typeof capability !== "string") continue;
    features[feature] = capability;
    // An action is never reported, only checked. Since Steer gateway cameras every action feature has code behind it
    // (a command, a named operation, a Tapo set control, a camera's pan and tilt), so each is a Control it may check.
    if (featureKind(row.protocol.features, feature) !== "action") checkable.add(capability);
    else controls.add(capability);
  }
  const connectionFields = Object.fromEntries(Object.entries(row.protocol.connectionFields).map(([name, field]) => {
    const { default: protocolDefault, ...rest } = field;
    const value = name in defaults ? defaults[name] : protocolDefault;
    // A secret never carries a value, whatever the registry says.
    return [name, field.secret === true || value === undefined ? rest : { ...rest, default: value }];
  }));
  const settings = Object.fromEntries(Object.entries(row.protocol.settings).map(([name, setting]) => [
    // A registry entry may set its own default: a number, or text for a stream path (Camera detections with clips 7.7).
    name, name in defaults && (typeof defaults[name] === "number" || (typeof defaults[name] === "string" && setting.unit === "path"))
      ? { ...setting, default: defaults[name] } : setting,
  ]));
  const capabilities = Array.isArray(row.capabilities)
    ? row.capabilities.filter((item): item is Record<string, unknown> => item !== null && typeof item === "object") : [];
  const records = (value: unknown) => Array.isArray(value)
    ? value.filter((item): item is Record<string, unknown> => item !== null && typeof item === "object") : [];
  const views = records(row.views).map((view): GatewayView => ({
    name: String(view.name), pan: Number(view.pan), tilt: Number(view.tilt),
    ...(typeof view.preset === "string" ? { preset: view.preset } : {}),
  }));
  const ranges = records(row.ranges).map((range): GatewayRange => ({
    capability: String(range.capability), setting: String(range.setting), smallest: Number(range.smallest), largest: Number(range.largest),
  }));
  return {
    checkable,
    controls,
    device: {
      id: row.provider_id,
      name: row.device_name,
      model: String(row.model_slug ?? ""),
      protocol: { slug: row.protocol.slug, version: row.protocol.version },
      features,
      connectionFields,
      settings,
      capabilities,
      views,
      ranges,
    },
  };
}
