import {
  ROOMBA_960_BOUNDED_MOVEMENT_POLICY,
  resolveMovementSettings,
  type BoundedMovementPolicy,
  type OwnerSelections,
  type ResolvedMovementSettings,
  type SettingRejection,
} from "@dead-reckoning/domain";
import type { MovementCapabilityState, MovementStatusReport } from "@dead-reckoning/postgres";

/** A request a person or a board sent that this server refuses. The message is safe to show. */
export class MovementCapabilityInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MovementCapabilityInputError";
  }
}

/** Registry policy by Device Model slug. Secret-free, and the only place a model's movement limits live. */
const POLICIES: Readonly<Record<string, BoundedMovementPolicy>> = Object.freeze({
  "irobot-roomba-960": ROOMBA_960_BOUNDED_MOVEMENT_POLICY,
});

export function movementPolicyFor(modelSlug: string): BoundedMovementPolicy | null {
  return Object.hasOwn(POLICIES, modelSlug) ? POLICIES[modelSlug]! : null;
}

const MAX_BODY_CHARS = 4_000;
const REQUEST_ID = /^[A-Za-z0-9_-]{1,64}$/u;
const REVISION = /^[A-Za-z0-9._:-]{1,64}$/u;
const KEY = /^[0-9a-f]{64}$/u;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/u;

function record(value: unknown, what: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new MovementCapabilityInputError(`${what} must be an object.`);
  }
  return value as Record<string, unknown>;
}

/** The body is closed: any field not named here is refused, and the whole thing is size-limited. */
function closed(value: Record<string, unknown>, allowed: readonly string[], what: string): void {
  if (JSON.stringify(value).length > MAX_BODY_CHARS) throw new MovementCapabilityInputError(`${what} is too large.`);
  const extra = Object.keys(value).filter((key) => !allowed.includes(key));
  if (extra.length > 0) throw new MovementCapabilityInputError(`${what} has fields it doesn't accept: ${extra.slice(0, 3).join(", ")}.`);
}

function describe(rejection: SettingRejection): string {
  const { min, max, unit } = rejection.permittedRange;
  return `${rejection.name}: ${rejection.reason}. Allowed ${min} to ${max} ${unit}, default ${rejection.modelDefault}, `
    + `now ${rejection.activeValue}${rejection.violatedRelations.length > 0 ? `, breaks ${rejection.violatedRelations.join(", ")}` : ""}.`;
}

export type OwnerMovementRequest = Readonly<{
  requestId: string;
  enabled: boolean;
  /** The complete set of the owner's own choices; anything absent takes the Model Default. */
  selections: OwnerSelections;
}>;

/**
 * The owner's PATCH body: { requestId, enabled, settings: { name: { value, unit } } }.
 * Closed and size-limited; every setting must be one this Device Model's registry lets an owner choose.
 */
export function parseOwnerMovementRequest(body: unknown, policy: BoundedMovementPolicy): OwnerMovementRequest {
  const input = record(body ?? {}, "The request");
  closed(input, ["requestId", "enabled", "settings"], "The request");
  if (typeof input.requestId !== "string" || !REQUEST_ID.test(input.requestId)) {
    throw new MovementCapabilityInputError("requestId must be 1 to 64 letters, digits, dashes or underscores.");
  }
  if (typeof input.enabled !== "boolean") throw new MovementCapabilityInputError("Say whether bounded movement is enabled.");
  const settings = record(input.settings ?? {}, "settings");
  const selections: Record<string, { value: number; unit: string }> = {};
  for (const [name, raw] of Object.entries(settings)) {
    const definition = Object.hasOwn(policy.values, name) ? policy.values[name] : undefined;
    if (definition === undefined || definition.ownerAdjustable !== true) {
      throw new MovementCapabilityInputError(`${name} is not a setting an owner can choose for this device.`);
    }
    const pair = record(raw, name);
    closed(pair, ["value", "unit"], name);
    if (typeof pair.value !== "number" || !Number.isFinite(pair.value) || typeof pair.unit !== "string") {
      throw new MovementCapabilityInputError(`${name} needs a finite number and its unit.`);
    }
    selections[name] = { value: pair.value, unit: pair.unit };
  }
  return { requestId: input.requestId, enabled: input.enabled, selections };
}

/** Resolves the owner's choices against the registry; the last accepted snapshot is kept for the diagnostics. */
export function resolveOwnerMovementRequest(
  policy: BoundedMovementPolicy,
  request: OwnerMovementRequest,
  lastAccepted: Readonly<Record<string, unknown>> | null,
): ResolvedMovementSettings {
  const result = resolveMovementSettings(policy, request.selections, lastAccepted as ResolvedMovementSettings | null);
  if (!result.accepted) throw new MovementCapabilityInputError(result.rejections.map(describe).join(" "));
  return result.settings;
}

/** Closed DTO for a board's status report. Everything is bounded; nothing here is trusted as policy. */
export function parseControllerMovementStatus(body: unknown, policy: BoundedMovementPolicy): MovementStatusReport {
  const input = record(body ?? {}, "The report");
  closed(input, ["appliedRevision", "registryRevision", "driverRevision", "validationKey", "compatibleReturnCapabilityId",
    "readiness", "readinessFailures", "validation", "execution"], "The report");
  const revision = (value: unknown, name: string): string => {
    if (typeof value !== "string" || !REVISION.test(value)) throw new MovementCapabilityInputError(`${name} must be a short revision name.`);
    return value;
  };
  if (!Number.isSafeInteger(input.appliedRevision) || (input.appliedRevision as number) < 0) {
    throw new MovementCapabilityInputError("appliedRevision must be a whole number from 0.");
  }
  const readiness = input.readiness;
  if (readiness !== "available" && readiness !== "unavailable" && readiness !== "validation_required") {
    throw new MovementCapabilityInputError("readiness must be available, unavailable or validation_required.");
  }
  const validationKey = input.validationKey === null || input.validationKey === undefined ? null : String(input.validationKey);
  if (validationKey !== null && !KEY.test(validationKey)) throw new MovementCapabilityInputError("validationKey must be a 64-character hex digest.");
  const returnId = input.compatibleReturnCapabilityId === null || input.compatibleReturnCapabilityId === undefined
    ? null : revision(input.compatibleReturnCapabilityId, "compatibleReturnCapabilityId");
  const failures = input.readinessFailures === undefined ? [] : input.readinessFailures;
  if (!Array.isArray(failures) || failures.length > 16 || failures.some((item) => typeof item !== "string" || item.length > 200)) {
    throw new MovementCapabilityInputError("readinessFailures must be at most 16 short sentences.");
  }
  const registryRevision = revision(input.registryRevision, "registryRevision");
  // A board built for another registry revision is not ready, whatever it says.
  const registryMatches = registryRevision === policy.registryRevision;

  let validation: MovementStatusReport["validation"] = null;
  if (input.validation !== undefined && input.validation !== null) {
    const v = record(input.validation, "validation");
    closed(v, ["semanticKey", "result", "checks", "limitations", "validatedAt"], "validation");
    if (typeof v.semanticKey !== "string" || !KEY.test(v.semanticKey) || v.semanticKey !== validationKey) {
      throw new MovementCapabilityInputError("A validation must name the same key the report does.");
    }
    if (v.result !== "passed" && v.result !== "failed") throw new MovementCapabilityInputError("validation.result must be passed or failed.");
    if (typeof v.validatedAt !== "string" || !ISO.test(v.validatedAt) || Number.isNaN(Date.parse(v.validatedAt))) {
      throw new MovementCapabilityInputError("validation.validatedAt must be an ISO time.");
    }
    const checks = v.checks === undefined ? [] : v.checks;
    if (!Array.isArray(checks) || checks.length > 24) throw new MovementCapabilityInputError("validation.checks lists at most 24 checks.");
    const cleanChecks = checks.map((entry) => {
      const check = record(entry, "a validation check");
      closed(check, ["name", "ok", "detail"], "a validation check");
      if (typeof check.name !== "string" || check.name.length > 80 || typeof check.ok !== "boolean"
          || (check.detail !== undefined && (typeof check.detail !== "string" || check.detail.length > 200))) {
        throw new MovementCapabilityInputError("A validation check needs a short name, ok, and an optional short detail.");
      }
      return { name: check.name, ok: check.ok, ...(check.detail === undefined ? {} : { detail: check.detail }) };
    });
    if (v.limitations !== undefined && v.limitations !== null && (typeof v.limitations !== "string" || v.limitations.length > 500)) {
      throw new MovementCapabilityInputError("validation.limitations must be a short text.");
    }
    validation = {
      semanticKey: v.semanticKey, result: v.result, checks: cleanChecks,
      limitations: typeof v.limitations === "string" ? v.limitations : null, validatedAt: new Date(v.validatedAt).toISOString(),
    };
  }

  let execution: Record<string, string | number | null> | null = null;
  if (input.execution !== undefined && input.execution !== null) {
    const e = record(input.execution, "execution");
    closed(e, ["movementSessionId", "actionId", "state", "activeStep", "stopState", "terminalReason", "returnState", "at"], "execution");
    const short = (value: unknown, name: string): string | null => {
      if (value === undefined || value === null) return null;
      if (typeof value !== "string" || value.length > 120) throw new MovementCapabilityInputError(`execution.${name} must be short text.`);
      return value;
    };
    if (e.activeStep !== undefined && e.activeStep !== null && (!Number.isSafeInteger(e.activeStep) || (e.activeStep as number) < 0)) {
      throw new MovementCapabilityInputError("execution.activeStep must be a whole number.");
    }
    // When the board last updated this movement; boards before it was added leave it out.
    if (e.at !== undefined && e.at !== null && (typeof e.at !== "string" || e.at.length > 40 || Number.isNaN(Date.parse(e.at)))) {
      throw new MovementCapabilityInputError("execution.at must be a date and time.");
    }
    execution = {
      at: typeof e.at === "string" ? new Date(e.at).toISOString() : null,
      movementSessionId: short(e.movementSessionId, "movementSessionId"), actionId: short(e.actionId, "actionId"),
      state: short(e.state, "state"), activeStep: (e.activeStep ?? null) as number | null,
      stopState: short(e.stopState, "stopState"), terminalReason: short(e.terminalReason, "terminalReason"),
      returnState: short(e.returnState, "returnState"),
    };
  }

  const reportedFailures = [...(failures as string[]), ...(registryMatches ? [] : ["The board's registry revision is not the one this server uses."])];
  return {
    appliedRevision: input.appliedRevision as number,
    registryRevision,
    driverRevision: revision(input.driverRevision, "driverRevision"),
    validationKey,
    compatibleReturnCapabilityId: returnId,
    readiness: registryMatches ? readiness : "unavailable",
    status: { readinessFailures: reportedFailures, execution },
    validation,
  };
}

/** What an owner or a board is shown: every registry bound with its unit, the active value, and the state of the request. */
export type MovementCapabilityView = Readonly<{
  providerId: string;
  supported: boolean;
  registryRevision: string | null;
  enabled: boolean;
  /** True while the owner's latest choice has not been durably applied by the board. */
  pending: boolean;
  exposedToMate: boolean;
  readiness: "available" | "unavailable" | "validation_required" | "not_reported";
  readinessFailures: readonly string[];
  driverRevision: string | null;
  validationKey: string | null;
  validationResult: "passed" | "failed" | null;
  settings: readonly Readonly<{
    name: string;
    unit: string;
    safeMinimum: number;
    modelDefault: number;
    modelCeiling: number;
    activeValue: number;
    source: "owner" | "default";
    ownerAdjustable: boolean;
    pendingValue: number | null;
  }>[];
  execution: unknown;
  requestedAt: string | null;
  appliedAt: string | null;
  reportedAt: string | null;
  /** The Body's open Movement_Loop, or else the latest one that ended; added by the World's API, not by this view. */
  loop?: MovementLoopView | null;
}>;

/** A Movement_Loop as the World page shows it. */
export type MovementLoopView = Readonly<{
  mate: string;
  open: boolean;
  used: number;
  budget: number;
  bodyState: "home" | "waiting_away" | "returning" | "stuck" | "unknown";
  /** Why it ended, in a sentence; null while it is open. */
  endedBecause: string | null;
  endedAt: string | null;
  latestLook: Readonly<{ summary: string; at: string; pictureUrl: string | null }> | null;
}>;

export function movementCapabilityView(state: MovementCapabilityState): MovementCapabilityView {
  const policy = movementPolicyFor(state.modelSlug);
  const config = state.config;
  const active = (config?.activeSettings ?? null) as ResolvedMovementSettings | null;
  const requested = (config?.requestedSettings ?? null) as ResolvedMovementSettings | null;
  const matched = config !== null && config.appliedRevision === config.ownerRequestRevision;
  const exposedToMate = config !== null && matched && config.enabledRequested && config.enabledApplied
    && config.readiness === "available" && config.validationResult === "passed";
  const failures = config?.reportedStatus?.readinessFailures;
  return {
    providerId: state.providerId,
    supported: policy !== null,
    registryRevision: policy?.registryRevision ?? null,
    enabled: config?.enabledRequested ?? false,
    pending: config !== null && !matched,
    exposedToMate,
    readiness: config?.readiness ?? "not_reported",
    readinessFailures: Array.isArray(failures) ? failures.filter((item): item is string => typeof item === "string") : [],
    driverRevision: config?.driverRevision ?? null,
    validationKey: config?.validationKey ?? null,
    validationResult: config?.validationResult ?? null,
    settings: policy === null ? [] : Object.entries(policy.values).map(([name, definition]) => {
      // The value in force is the one the board applied; an owner change shows beside it until applied.
      const inForce = active?.settings[name];
      const wanted = requested?.settings[name]?.activeValue;
      return {
        name, unit: definition.unit, safeMinimum: definition.safeMinimum, modelDefault: definition.modelDefault,
        modelCeiling: definition.modelCeiling,
        activeValue: inForce?.activeValue ?? definition.modelDefault,
        source: inForce?.source ?? "default",
        ownerAdjustable: definition.ownerAdjustable === true,
        pendingValue: !matched && wanted !== undefined && wanted !== (inForce?.activeValue ?? definition.modelDefault) ? wanted : null,
      };
    }),
    execution: config?.reportedStatus?.execution ?? null,
    requestedAt: config?.requestedAt ?? null,
    appliedAt: config?.appliedAt ?? null,
    reportedAt: config?.reportedAt ?? null,
  };
}

/** What a board reads for its own device: the revision to apply, the enablement, and the resolved snapshot. */
export type ControllerMovementConfiguration = Readonly<{
  /** The board's own Body, so it can check an approved command names it. */
  providerId: string;
  configured: boolean;
  supported: boolean;
  revision: number;
  enabled: boolean;
  settings: ResolvedMovementSettings | null;
  appliedRevision: number;
  registryRevision: string | null;
  policy: BoundedMovementPolicy | null;
}>;

export function controllerMovementConfiguration(state: MovementCapabilityState): ControllerMovementConfiguration {
  const policy = movementPolicyFor(state.modelSlug);
  const config = state.config;
  return {
    providerId: state.providerId,
    configured: config !== null,
    supported: policy !== null,
    revision: config?.ownerRequestRevision ?? 0,
    enabled: config?.enabledRequested ?? false,
    settings: (config?.requestedSettings ?? null) as ResolvedMovementSettings | null,
    appliedRevision: config?.appliedRevision ?? 0,
    registryRevision: policy?.registryRevision ?? null,
    policy,
  };
}
