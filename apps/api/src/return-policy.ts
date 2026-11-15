import { ROOMBA_960_POLICY, type MovementReturnPolicy } from "@dead-reckoning/domain";
import type { ReturnPolicyState } from "@dead-reckoning/postgres";

/** A request a person or a board sent that this server refuses. The message is safe to show. */
export class ReturnPolicyInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReturnPolicyInputError";
  }
}

/** Return policy by Device Model slug. Secret-free, and the only place a model's return limits live. */
const POLICIES: Readonly<Record<string, MovementReturnPolicy>> = Object.freeze({
  "irobot-roomba-960": ROOMBA_960_POLICY,
});

export function returnPolicyFor(modelSlug: string): MovementReturnPolicy | null {
  return Object.hasOwn(POLICIES, modelSlug) ? POLICIES[modelSlug]! : null;
}

const MAX_REQUEST_CHARS = 2_000;
const MAX_STATUS_CHARS = 16_000;
const REQUEST_ID = /^[A-Za-z0-9_-]{1,64}$/u;
const ID = /^[A-Za-z0-9:._-]{1,120}$/u;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/u;

function record(value: unknown, what: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new ReturnPolicyInputError(`${what} must be an object.`);
  }
  return value as Record<string, unknown>;
}

/** Closed: any field not named here is refused, never ignored. */
function closed(value: Record<string, unknown>, allowed: readonly string[], what: string): void {
  const extra = Object.keys(value).filter((key) => !allowed.includes(key));
  if (extra.length > 0) throw new ReturnPolicyInputError(`${what} has fields it doesn't accept: ${extra.slice(0, 3).join(", ")}.`);
}

function finite(value: unknown, what: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new ReturnPolicyInputError(`${what} must be a finite number.`);
  return value;
}

function short(value: unknown, what: string, max = 200): string {
  if (typeof value !== "string" || value.length === 0 || value.length > max) {
    throw new ReturnPolicyInputError(`${what} must be text of at most ${max} characters.`);
  }
  return value;
}

function time(value: unknown, what: string): string {
  if (typeof value !== "string" || !ISO.test(value) || Number.isNaN(Date.parse(value))) {
    throw new ReturnPolicyInputError(`${what} must be an ISO time.`);
  }
  return new Date(value).toISOString();
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], what: string): T {
  if (typeof value !== "string" || !(allowed as readonly string[]).includes(value)) {
    throw new ReturnPolicyInputError(`${what} must be one of ${allowed.join(", ")}.`);
  }
  return value as T;
}

function nullable<T>(value: unknown, parse: (value: unknown) => T): T | null {
  return value === null || value === undefined ? null : parse(value);
}

export type OwnerReturnRequest = Readonly<{
  requestId: string;
  /** Only the owner's own choices; anything absent takes the Model Default on the board. */
  selected: Readonly<Record<string, number>>;
}>;

/**
 * The owner's PATCH body: { requestId, settings: { name: { value, unit } } }. Closed and
 * size-limited; every setting must be one the registry lets an owner choose, in its unit and
 * range. There is nothing to disable, override, or bypass: those fields are refused.
 */
export function parseOwnerReturnRequest(body: unknown, policy: MovementReturnPolicy): OwnerReturnRequest {
  const input = record(body ?? {}, "The request");
  if (JSON.stringify(input).length > MAX_REQUEST_CHARS) throw new ReturnPolicyInputError("The request is too large.");
  closed(input, ["requestId", "settings"], "The request");
  if (typeof input.requestId !== "string" || !REQUEST_ID.test(input.requestId)) {
    throw new ReturnPolicyInputError("requestId must be 1 to 64 letters, digits, dashes or underscores.");
  }
  const settings = record(input.settings ?? {}, "settings");
  const selected: Record<string, number> = {};
  for (const [name, raw] of Object.entries(settings)) {
    const definition = Object.hasOwn(policy.values, name) ? policy.values[name] : undefined;
    if (definition === undefined || definition.ownerAdjustable !== true) {
      throw new ReturnPolicyInputError(`${name} is not a return setting an owner can choose for this device.`);
    }
    const pair = record(raw, name);
    closed(pair, ["value", "unit"], name);
    const value = finite(pair.value, `${name}.value`);
    if (pair.unit !== definition.unit) throw new ReturnPolicyInputError(`${name} is in ${definition.unit}.`);
    if (value < definition.safeMinimum || value > definition.modelCeiling) {
      throw new ReturnPolicyInputError(`${name} must be from ${definition.safeMinimum} to ${definition.modelCeiling} `
        + `${definition.unit} (default ${definition.modelDefault}).`);
    }
    selected[name] = value;
  }
  return { requestId: input.requestId, selected };
}

const PHASES = ["admitted", "moving", "return_in_progress", "returned", "alerted"] as const;

export type ReportedReturnStatus = Readonly<{
  policyState: "ready" | "blocked";
  policyFailure: string | null;
  validation: Readonly<{ state: "passed" | "required" | "failed"; checkedAt: string | null; limitations: readonly string[] }>;
  values: readonly Readonly<{
    name: string; unit: string; safeMinimum: number; modelDefault: number; modelCeiling: number; activeValue: number;
  }>[];
  movement: Readonly<{
    movementSessionId: string;
    phase: (typeof PHASES)[number];
    returnKind: "self_returning" | "route_based";
    returnReason: string | null;
    homeStatus: "unknown" | "away" | "confirmed";
    absoluteReturnDeadline: string | null;
  }> | null;
  alert: Readonly<{
    alertId: string;
    reason: string;
    absoluteReturnDeadline: string;
    homeStatus: string;
    localSignalStatus: string;
    cloudDeliveryStatus: "pending" | "acknowledged";
  }> | null;
  reportedAt: string;
}>;

/**
 * A board's status report: { appliedRevision, status }. Closed at every level and bounded,
 * so no credential, local path, sensor history, route counter, or pose can ride along.
 * Values must be the registry's own, in its units and ranges.
 */
export function parseControllerReturnStatus(
  body: unknown,
  policy: MovementReturnPolicy,
): Readonly<{ appliedRevision: number; status: ReportedReturnStatus }> {
  const input = record(body ?? {}, "The report");
  if (JSON.stringify(input).length > MAX_STATUS_CHARS) throw new ReturnPolicyInputError("The report is too large.");
  closed(input, ["appliedRevision", "status"], "The report");
  if (!Number.isSafeInteger(input.appliedRevision) || (input.appliedRevision as number) < 0) {
    throw new ReturnPolicyInputError("appliedRevision must be a whole number from 0.");
  }
  const s = record(input.status, "status");
  closed(s, ["policyState", "policyFailure", "validation", "values", "movement", "alert", "reportedAt"], "status");

  const v = record(s.validation, "status.validation");
  closed(v, ["state", "checkedAt", "limitations"], "status.validation");
  const limitations = v.limitations ?? [];
  if (!Array.isArray(limitations) || limitations.length > 8) throw new ReturnPolicyInputError("limitations lists at most 8 notes.");

  if (!Array.isArray(s.values) || s.values.length > Object.keys(policy.values).length) {
    throw new ReturnPolicyInputError("status.values lists the registry's values.");
  }
  const seen = new Set<string>();
  const values = s.values.map((raw) => {
    const value = record(raw, "a status value");
    closed(value, ["name", "unit", "safeMinimum", "modelDefault", "modelCeiling", "activeValue"], "a status value");
    const name = short(value.name, "a value's name", 80);
    const definition = Object.hasOwn(policy.values, name) ? policy.values[name] : undefined;
    if (definition === undefined || seen.has(name)) throw new ReturnPolicyInputError(`${name} is not one of this device's registry values.`);
    seen.add(name);
    if (value.unit !== definition.unit) throw new ReturnPolicyInputError(`${name} is in ${definition.unit}.`);
    const active = finite(value.activeValue, `${name}.activeValue`);
    if (active < definition.safeMinimum || active > definition.modelCeiling) {
      throw new ReturnPolicyInputError(`${name} is outside its registry range.`);
    }
    // The bounds shown are always the registry's, whatever the board sent.
    return { name, unit: definition.unit, safeMinimum: definition.safeMinimum, modelDefault: definition.modelDefault,
      modelCeiling: definition.modelCeiling, activeValue: active };
  });

  const movement = nullable(s.movement, (raw) => {
    const m = record(raw, "status.movement");
    closed(m, ["movementSessionId", "phase", "returnKind", "returnReason", "homeStatus", "absoluteReturnDeadline"], "status.movement");
    if (typeof m.movementSessionId !== "string" || !ID.test(m.movementSessionId)) {
      throw new ReturnPolicyInputError("movementSessionId must be a short identifier.");
    }
    return {
      movementSessionId: m.movementSessionId,
      phase: oneOf(m.phase, PHASES, "movement.phase"),
      returnKind: oneOf(m.returnKind, ["self_returning", "route_based"] as const, "movement.returnKind"),
      returnReason: nullable(m.returnReason, (x) => short(x, "movement.returnReason", 80)),
      homeStatus: oneOf(m.homeStatus, ["unknown", "away", "confirmed"] as const, "movement.homeStatus"),
      absoluteReturnDeadline: nullable(m.absoluteReturnDeadline, (x) => time(x, "movement.absoluteReturnDeadline")),
    };
  });

  const alert = nullable(s.alert, (raw) => {
    const a = record(raw, "status.alert");
    closed(a, ["alertId", "reason", "absoluteReturnDeadline", "homeStatus", "localSignalStatus", "cloudDeliveryStatus"], "status.alert");
    if (typeof a.alertId !== "string" || !/^return-alert:[A-Za-z0-9._-]{1,100}$/u.test(a.alertId)) {
      throw new ReturnPolicyInputError("alertId must be return-alert:<movement session>.");
    }
    return {
      alertId: a.alertId,
      reason: oneOf(a.reason, ["blocked_return_path", "return_deadline_reached"] as const, "alert.reason"),
      absoluteReturnDeadline: time(a.absoluteReturnDeadline, "alert.absoluteReturnDeadline"),
      homeStatus: short(a.homeStatus, "alert.homeStatus", 40),
      localSignalStatus: short(a.localSignalStatus, "alert.localSignalStatus", 80),
      cloudDeliveryStatus: oneOf(a.cloudDeliveryStatus, ["pending", "acknowledged"] as const, "alert.cloudDeliveryStatus"),
    };
  });

  return {
    appliedRevision: input.appliedRevision as number,
    status: {
      policyState: oneOf(s.policyState, ["ready", "blocked"] as const, "policyState"),
      policyFailure: nullable(s.policyFailure, (x) => short(x, "policyFailure")),
      validation: {
        state: oneOf(v.state, ["passed", "required", "failed"] as const, "validation.state"),
        checkedAt: nullable(v.checkedAt, (x) => time(x, "validation.checkedAt")),
        limitations: (limitations as unknown[]).map((x) => short(x, "a limitation")),
      },
      values,
      movement,
      alert,
      reportedAt: time(s.reportedAt, "reportedAt"),
    },
  };
}

/** What an owner sees: every owner-adjustable bound with its unit, the requested and the reported value, and status. */
export type ReturnPolicyView = Readonly<{
  providerId: string;
  supported: boolean;
  /** True while the owner's latest request hasn't been reported as applied by the board. */
  pending: boolean;
  settings: readonly Readonly<{
    name: string;
    unit: string;
    safeMinimum: number;
    modelDefault: number;
    modelCeiling: number;
    /** What the board last reported in force; null before it reports. */
    activeValue: number | null;
    /** The owner's own choice; null means the Model Default. */
    requestedValue: number | null;
    /** The owner's waiting choice, while it differs from what is in force. */
    pendingValue: number | null;
  }>[];
  /** Exactly what the board last reported; the cloud claims nothing beyond it. */
  status: ReportedReturnStatus | null;
  requestedAt: string | null;
  reportedAt: string | null;
}>;

export function returnPolicyView(state: ReturnPolicyState): ReturnPolicyView {
  const policy = returnPolicyFor(state.modelSlug);
  const status = (state.reportedStatus as ReportedReturnStatus | null) ?? null;
  const pending = state.requestRevision > 0 && state.reportedRevision !== state.requestRevision;
  const reported = new Map((status?.values ?? []).map((value) => [value.name, value.activeValue]));
  return {
    providerId: state.providerId,
    supported: policy !== null,
    pending,
    settings: policy === null ? [] : Object.entries(policy.values)
      .filter(([, definition]) => definition.ownerAdjustable)
      .map(([name, definition]) => {
        const active = reported.get(name) ?? null;
        const wanted = state.requestedSettings[name] ?? definition.modelDefault;
        return {
          name, unit: definition.unit, safeMinimum: definition.safeMinimum, modelDefault: definition.modelDefault,
          modelCeiling: definition.modelCeiling, activeValue: active,
          requestedValue: state.requestedSettings[name] ?? null,
          pendingValue: pending && wanted !== active ? wanted : null,
        };
      }),
    status,
    requestedAt: state.requestedAt,
    reportedAt: state.reportedAt,
  };
}

/** What a board reads for its own device: the revision to apply, the registry entry, and the owner's choices. */
export type ControllerReturnConfiguration = Readonly<{
  supported: boolean;
  revision: number;
  policy: MovementReturnPolicy | null;
  ownerSettings: Readonly<Record<string, number>>;
}>;

export function controllerReturnConfiguration(state: ReturnPolicyState): ControllerReturnConfiguration {
  const policy = returnPolicyFor(state.modelSlug);
  return { supported: policy !== null, revision: state.requestRevision, policy, ownerSettings: state.requestedSettings };
}
