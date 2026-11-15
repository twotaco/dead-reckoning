import { createHash } from "node:crypto";
import {
  type MovementReturnPolicy,
  type RegistryValueDefinition,
  ROOMBA_960_POLICY,
} from "./movement-return-policy.js";

// --- Re-export so callers don't need a second import ---
export type { RegistryValueDefinition };

export type BoundedMovementRelation = Readonly<{
  id: string;
  kind: "lte"; // left value <= right value, both in BM policy
  left: string; // key in BM policy .values
  right: string; // key in BM policy .values
}>;

export type DriverGeometry = Readonly<{
  encoderMmPerTick: number;
  wheelbaseMm: number;
}>;

export type BoundedMovementPolicy = Readonly<{
  schemaVersion: 1;
  deviceModelId: string;
  registryRevision: string;
  enabledDirections: Readonly<{
    straight: readonly string[];
    turn: readonly string[];
  }>;
  values: Readonly<Record<string, RegistryValueDefinition>>;
  relations: readonly BoundedMovementRelation[];
  normalization: Readonly<{
    aggregateDistanceRule: string;
    plannedTimeRule: string;
  }>;
  driverGeometry: DriverGeometry;
  compatibleReturn: Readonly<{
    movementMethod: string;
    returnKind: "route_based" | "self_returning";
    requiredDriverMethods: readonly string[];
    requiredHomeEvidenceMethod: string;
  }>;
}>;

export type PolicyValidationError = Readonly<{ field: string; reason: string }>;
export type PolicyValidationResult =
  | { valid: true }
  | { valid: false; errors: readonly PolicyValidationError[] };

const ALLOWED_TOP_LEVEL_FIELDS = new Set([
  "schemaVersion",
  "deviceModelId",
  "registryRevision",
  "enabledDirections",
  "values",
  "relations",
  "normalization",
  "driverGeometry",
  "compatibleReturn",
]);

export function validateBoundedMovementPolicy(
  policy: unknown,
  returnPolicy: MovementReturnPolicy | null,
): PolicyValidationResult {
  const errors: PolicyValidationError[] = [];

  if (returnPolicy === null) {
    errors.push({ field: "returnPolicy", reason: "return policy is required" });
    return { valid: false, errors };
  }

  if (typeof policy !== "object" || policy === null || Array.isArray(policy)) {
    errors.push({ field: "policy", reason: "must be a non-null object" });
    return { valid: false, errors };
  }

  const p = policy as Record<string, unknown>;

  // Check 2: schemaVersion
  if (p["schemaVersion"] !== 1) {
    errors.push({ field: "schemaVersion", reason: "must be exactly 1" });
  }

  // Check 3: deviceModelId and registryRevision
  if (typeof p["deviceModelId"] !== "string" || p["deviceModelId"] === "") {
    errors.push({ field: "deviceModelId", reason: "must be a non-empty string" });
  } else if (p["deviceModelId"] !== returnPolicy.deviceModelId) {
    errors.push({
      field: "deviceModelId",
      reason: `must match return policy deviceModelId "${returnPolicy.deviceModelId}"`,
    });
  }

  if (typeof p["registryRevision"] !== "string" || p["registryRevision"] === "") {
    errors.push({ field: "registryRevision", reason: "must be a non-empty string" });
  }

  // Check 4: enabledDirections
  const enabledDirsRaw = p["enabledDirections"];
  let straightDirs: string[] = [];
  let turnDirs: string[] = [];

  if (
    typeof enabledDirsRaw !== "object" ||
    enabledDirsRaw === null ||
    Array.isArray(enabledDirsRaw)
  ) {
    errors.push({ field: "enabledDirections", reason: "must be an object" });
  } else {
    const ed = enabledDirsRaw as Record<string, unknown>;
    const straight = ed["straight"];
    if (
      !Array.isArray(straight) ||
      straight.length === 0 ||
      straight.some((d) => typeof d !== "string" || d === "")
    ) {
      errors.push({
        field: "enabledDirections.straight",
        reason: "must be a non-empty array of non-empty strings",
      });
    } else {
      straightDirs = straight as string[];
      if (new Set(straightDirs).size !== straightDirs.length) {
        errors.push({ field: "enabledDirections.straight", reason: "must not contain duplicates" });
      }
    }
    const turn = ed["turn"];
    if (
      !Array.isArray(turn) ||
      turn.length === 0 ||
      turn.some((d) => typeof d !== "string" || d === "")
    ) {
      errors.push({
        field: "enabledDirections.turn",
        reason: "must be a non-empty array of non-empty strings",
      });
    } else {
      turnDirs = turn as string[];
      if (new Set(turnDirs).size !== turnDirs.length) {
        errors.push({ field: "enabledDirections.turn", reason: "must not contain duplicates" });
      }
    }
  }

  // Check 5: no unknown top-level fields
  for (const key of Object.keys(p)) {
    if (!ALLOWED_TOP_LEVEL_FIELDS.has(key)) {
      errors.push({ field: key, reason: "unknown top-level field" });
    }
  }

  // Check 6: values
  const valuesRaw = p["values"];
  let valuesObj: Record<string, unknown> = {};
  const srhValueKeys = new Set(Object.keys(returnPolicy.values));

  if (
    typeof valuesRaw !== "object" ||
    valuesRaw === null ||
    Array.isArray(valuesRaw)
  ) {
    errors.push({ field: "values", reason: "must be an object" });
  } else {
    valuesObj = valuesRaw as Record<string, unknown>;
    for (const key of Object.keys(valuesObj)) {
      const val = valuesObj[key];
      if (typeof val !== "object" || val === null || Array.isArray(val)) {
        errors.push({ field: `values.${key}`, reason: "must be an object" });
        continue;
      }
      const v = val as Record<string, unknown>;
      if (typeof v["unit"] !== "string" || v["unit"] === "") {
        errors.push({ field: `values.${key}.unit`, reason: "must be a non-empty string" });
      }
      const min = v["safeMinimum"];
      const def = v["modelDefault"];
      const ceil = v["modelCeiling"];
      const minOk = typeof min === "number" && Number.isFinite(min);
      const defOk = typeof def === "number" && Number.isFinite(def);
      const ceilOk = typeof ceil === "number" && Number.isFinite(ceil);
      if (!minOk) {
        errors.push({ field: `values.${key}.safeMinimum`, reason: "must be a finite number" });
      }
      if (!defOk) {
        errors.push({ field: `values.${key}.modelDefault`, reason: "must be a finite number" });
      }
      if (!ceilOk) {
        errors.push({ field: `values.${key}.modelCeiling`, reason: "must be a finite number" });
      }
      if (minOk && defOk && ceilOk) {
        if ((min as number) > (def as number)) {
          errors.push({ field: `values.${key}`, reason: "safeMinimum must be <= modelDefault" });
        }
        if ((def as number) > (ceil as number)) {
          errors.push({ field: `values.${key}`, reason: "modelDefault must be <= modelCeiling" });
        }
      }
      if (v["ownerAdjustable"] !== true) {
        errors.push({
          field: `values.${key}.ownerAdjustable`,
          reason: "must be true; all BM values must be owner-adjustable",
        });
      }
      if (srhValueKeys.has(key)) {
        errors.push({
          field: `values.${key}`,
          reason: `name collides with SRH return policy value "${key}"; SRH values must not be redefined in BM`,
        });
      }
    }
  }

  // Check 7: relations
  const relationsRaw = p["relations"];
  if (!Array.isArray(relationsRaw)) {
    errors.push({ field: "relations", reason: "must be an array" });
  } else {
    for (let i = 0; i < relationsRaw.length; i++) {
      const rel = relationsRaw[i];
      if (typeof rel !== "object" || rel === null || Array.isArray(rel)) {
        errors.push({ field: `relations[${i}]`, reason: "must be an object" });
        continue;
      }
      const r = rel as Record<string, unknown>;
      if (typeof r["id"] !== "string" || r["id"] === "") {
        errors.push({ field: `relations[${i}].id`, reason: "must be a non-empty string" });
      }
      if (r["kind"] !== "lte") {
        errors.push({ field: `relations[${i}].kind`, reason: 'must be "lte"' });
      }
      const leftKey = r["left"];
      if (typeof leftKey !== "string" || leftKey === "") {
        errors.push({ field: `relations[${i}].left`, reason: "must be a non-empty string" });
      } else if (!(leftKey in valuesObj)) {
        errors.push({ field: `relations[${i}].left`, reason: `references unknown value "${leftKey}"` });
      }
      const rightKey = r["right"];
      if (typeof rightKey !== "string" || rightKey === "") {
        errors.push({ field: `relations[${i}].right`, reason: "must be a non-empty string" });
      } else if (!(rightKey in valuesObj)) {
        errors.push({
          field: `relations[${i}].right`,
          reason: `references unknown value "${rightKey}"`,
        });
      }
    }
  }

  // Check 8: normalization
  const normRaw = p["normalization"];
  if (typeof normRaw !== "object" || normRaw === null || Array.isArray(normRaw)) {
    errors.push({ field: "normalization", reason: "must be an object" });
  } else {
    const n = normRaw as Record<string, unknown>;
    if (typeof n["aggregateDistanceRule"] !== "string" || n["aggregateDistanceRule"] === "") {
      errors.push({
        field: "normalization.aggregateDistanceRule",
        reason: "must be a non-empty string",
      });
    }
    if (typeof n["plannedTimeRule"] !== "string" || n["plannedTimeRule"] === "") {
      errors.push({ field: "normalization.plannedTimeRule", reason: "must be a non-empty string" });
    }
  }

  // Check 9: driverGeometry
  const dgRaw = p["driverGeometry"];
  if (typeof dgRaw !== "object" || dgRaw === null || Array.isArray(dgRaw)) {
    errors.push({ field: "driverGeometry", reason: "must be an object" });
  } else {
    const dg = dgRaw as Record<string, unknown>;
    if (
      typeof dg["encoderMmPerTick"] !== "number" ||
      !Number.isFinite(dg["encoderMmPerTick"]) ||
      dg["encoderMmPerTick"] <= 0
    ) {
      errors.push({
        field: "driverGeometry.encoderMmPerTick",
        reason: "must be a positive finite number",
      });
    }
    if (
      typeof dg["wheelbaseMm"] !== "number" ||
      !Number.isFinite(dg["wheelbaseMm"]) ||
      dg["wheelbaseMm"] <= 0
    ) {
      errors.push({
        field: "driverGeometry.wheelbaseMm",
        reason: "must be a positive finite number",
      });
    }
  }

  // Check 10: every enabled direction has a guard in returnPolicy.directionalGuards
  // Straight directions use their own name; all turn directions use "forward"
  for (const dir of straightDirs) {
    if (!(dir in returnPolicy.directionalGuards)) {
      errors.push({
        field: "enabledDirections.straight",
        reason: `no directional guard in return policy for direction "${dir}"`,
      });
    }
  }
  let reportedMissingForwardGuard = false;
  for (const dir of turnDirs) {
    if (!("forward" in returnPolicy.directionalGuards) && !reportedMissingForwardGuard) {
      errors.push({
        field: "enabledDirections.turn",
        reason: `no "forward" directional guard in return policy (required for turn direction "${dir}")`,
      });
      reportedMissingForwardGuard = true;
    }
  }

  // Check 11: compatibleReturn
  const crRaw = p["compatibleReturn"];
  if (typeof crRaw !== "object" || crRaw === null || Array.isArray(crRaw)) {
    errors.push({ field: "compatibleReturn", reason: "must be an object" });
  } else {
    const cr = crRaw as Record<string, unknown>;
    if (typeof cr["movementMethod"] !== "string" || cr["movementMethod"] === "") {
      errors.push({
        field: "compatibleReturn.movementMethod",
        reason: "must be a non-empty string",
      });
    } else if (!returnPolicy.movementMethods.includes(cr["movementMethod"])) {
      errors.push({
        field: "compatibleReturn.movementMethod",
        reason: `"${cr["movementMethod"]}" is not in return policy movementMethods`,
      });
    }
    const returnKind = cr["returnKind"];
    if (returnKind !== "route_based" && returnKind !== "self_returning") {
      errors.push({
        field: "compatibleReturn.returnKind",
        reason: 'must be "route_based" or "self_returning"',
      });
    } else {
      if (!returnPolicy.returnMethods.some((m) => m.kind === returnKind)) {
        errors.push({
          field: "compatibleReturn.returnKind",
          reason: `"${returnKind}" does not match any return method in return policy`,
        });
      }
    }
    const rdm = cr["requiredDriverMethods"];
    if (
      !Array.isArray(rdm) ||
      rdm.length === 0 ||
      rdm.some((m) => typeof m !== "string" || m === "")
    ) {
      errors.push({
        field: "compatibleReturn.requiredDriverMethods",
        reason: "must be a non-empty array of non-empty strings",
      });
    }
    if (
      typeof cr["requiredHomeEvidenceMethod"] !== "string" ||
      cr["requiredHomeEvidenceMethod"] === ""
    ) {
      errors.push({
        field: "compatibleReturn.requiredHomeEvidenceMethod",
        reason: "must be a non-empty string",
      });
    }
  }

  if (errors.length > 0) {
    return { valid: false, errors };
  }
  return { valid: true };
}

// ---------------------------------------------------------------------------
// ROOMBA_960_BOUNDED_MOVEMENT_POLICY
// ---------------------------------------------------------------------------

export const ROOMBA_960_BOUNDED_MOVEMENT_POLICY: BoundedMovementPolicy = {
  schemaVersion: 1,
  deviceModelId: "roomba-960",
  registryRevision: "roomba-960-bm-v1",
  enabledDirections: {
    straight: ["forward", "reverse"],
    turn: ["left", "right"],
  },
  values: {
    forwardDistance: {
      unit: "mm",
      safeMinimum: 50,
      modelDefault: 500,
      modelCeiling: 1000,
      ownerAdjustable: true,
    },
    reverseDistance: {
      unit: "mm",
      safeMinimum: 50,
      modelDefault: 200,
      modelCeiling: 300,
      ownerAdjustable: true,
    },
    turnHeadingChange: {
      unit: "degrees",
      safeMinimum: 5,
      modelDefault: 180,
      modelCeiling: 180,
      ownerAdjustable: true,
    },
    speed: {
      unit: "mm/s",
      safeMinimum: 50,
      modelDefault: 150,
      modelCeiling: 150,
      ownerAdjustable: true,
    },
    stepCount: {
      unit: "steps",
      safeMinimum: 1,
      modelDefault: 5,
      modelCeiling: 6,
      ownerAdjustable: true,
    },
    aggregateDistance: {
      unit: "mm",
      safeMinimum: 50,
      modelDefault: 2000,
      modelCeiling: 2000,
      ownerAdjustable: true,
    },
    plannedMovementTime: {
      unit: "seconds",
      safeMinimum: 1,
      modelDefault: 30,
      modelCeiling: 30,
      ownerAdjustable: true,
    },
  },
  relations: [
    {
      id: "forward_within_aggregate",
      kind: "lte",
      left: "forwardDistance",
      right: "aggregateDistance",
    },
    {
      id: "reverse_within_aggregate",
      kind: "lte",
      left: "reverseDistance",
      right: "aggregateDistance",
    },
  ],
  normalization: {
    aggregateDistanceRule: "sum_of_linear_distance_contributions",
    plannedTimeRule: "sum_of_per_step_planned_times",
  },
  driverGeometry: {
    encoderMmPerTick: 0.4446,
    wheelbaseMm: 235,
  },
  compatibleReturn: {
    movementMethod: "direct_drive",
    returnKind: "route_based",
    requiredDriverMethods: [
      "straight_drive",
      "turn_drive",
      "wheel_encoders",
      "stop_effect",
    ],
    requiredHomeEvidenceMethod: "charging_sources_home_base",
  },
} as const;

const _bmValidation = validateBoundedMovementPolicy(
  ROOMBA_960_BOUNDED_MOVEMENT_POLICY,
  ROOMBA_960_POLICY,
);
if (!_bmValidation.valid) {
  throw new Error(
    `ROOMBA_960_BOUNDED_MOVEMENT_POLICY failed validation: ${JSON.stringify(_bmValidation.errors)}`,
  );
}

// ---------------------------------------------------------------------------
// Owner settings
// ---------------------------------------------------------------------------

export type OwnerSettingValue = Readonly<{ value: number; unit: string }>;
export type OwnerSelections = Readonly<Record<string, OwnerSettingValue | undefined>>;

export type ResolvedMovementSettings = Readonly<{
  settings: Readonly<
    Record<
      string,
      Readonly<{
        name: string;
        unit: string;
        safeMinimum: number;
        modelDefault: number;
        modelCeiling: number;
        activeValue: number;
        source: "owner" | "default";
      }>
    >
  >;
}>;

export type SettingRejection = Readonly<{
  name: string;
  reason: string;
  permittedRange: Readonly<{ min: number; max: number; unit: string }>;
  modelDefault: number;
  activeValue: number; // from lastAccepted or modelDefault
  suppliedUnit: string | null;
  requiredUnit: string;
  violatedRelations: readonly string[];
}>;

export type SettingsResolutionResult =
  | { accepted: true; settings: ResolvedMovementSettings }
  | { accepted: false; rejections: readonly SettingRejection[] };

// Persistence of ResolvedMovementSettings and Durable Owner Enablement is in task 3.1 (packages/postgres).

export function resolveMovementSettings(
  policy: BoundedMovementPolicy,
  ownerSelections: OwnerSelections,
  lastAccepted: ResolvedMovementSettings | null,
): SettingsResolutionResult {
  const names = Object.keys(policy.values);
  const invalidNames = new Set<string>();
  const candidateActiveValues: Record<string, number> = {};
  const candidateSources: Record<string, "owner" | "default"> = {};
  const perNameViolatedRelations: Record<string, string[]> = {};

  for (const name of names) {
    perNameViolatedRelations[name] = [];
  }

  // Step 1: determine validity and candidate values
  for (const name of names) {
    const def = policy.values[name];
    if (def === undefined) continue;
    const selection = ownerSelections[name];

    if (selection !== undefined) {
      const { value, unit } = selection;
      const valueOk = typeof value === "number" && Number.isFinite(value);
      const unitOk = unit === def.unit;
      const rangeOk = valueOk && value >= def.safeMinimum && value <= def.modelCeiling;

      if (!valueOk || !unitOk || !rangeOk) {
        invalidNames.add(name);
        candidateActiveValues[name] = def.modelDefault;
        candidateSources[name] = "default";
      } else {
        candidateActiveValues[name] = value;
        candidateSources[name] = "owner";
      }
    } else {
      candidateActiveValues[name] = def.modelDefault;
      candidateSources[name] = "default";
    }
  }

  // Step 3: evaluate relations against candidate resolved map
  for (const rel of policy.relations) {
    if (rel.kind === "lte") {
      const leftVal = candidateActiveValues[rel.left];
      const rightVal = candidateActiveValues[rel.right];
      if (leftVal !== undefined && rightVal !== undefined && leftVal > rightVal) {
        const leftList = perNameViolatedRelations[rel.left];
        const rightList = perNameViolatedRelations[rel.right];
        if (leftList !== undefined) leftList.push(rel.id);
        if (rightList !== undefined) rightList.push(rel.id);
      }
    }
  }

  // Step 4: build rejections
  const rejections: SettingRejection[] = [];

  for (const name of names) {
    const def = policy.values[name];
    if (def === undefined) continue;
    const isInvalid = invalidNames.has(name);
    const violatedRelations = perNameViolatedRelations[name] ?? [];

    if (!isInvalid && violatedRelations.length === 0) continue;

    const selection = ownerSelections[name];
    const activeValue =
      lastAccepted?.settings[name]?.activeValue ?? def.modelDefault;
    const suppliedUnit = selection !== undefined ? selection.unit : null;

    let reason: string;
    if (isInvalid && selection !== undefined) {
      const { value, unit } = selection;
      if (typeof value !== "number" || !Number.isFinite(value)) {
        reason = "value must be a finite number";
      } else if (unit !== def.unit) {
        reason = `unit must be "${def.unit}"`;
      } else {
        reason = `value ${value} is outside permitted range [${def.safeMinimum}, ${def.modelCeiling}]`;
      }
    } else {
      reason = `violates relation constraint(s): ${violatedRelations.join(", ")}`;
    }

    rejections.push({
      name,
      reason,
      permittedRange: { min: def.safeMinimum, max: def.modelCeiling, unit: def.unit },
      modelDefault: def.modelDefault,
      activeValue,
      suppliedUnit,
      requiredUnit: def.unit,
      violatedRelations,
    });
  }

  if (rejections.length > 0) {
    return { accepted: false, rejections };
  }

  // Step 6: build accepted settings
  const resolvedSettings: Record<
    string,
    Readonly<{
      name: string;
      unit: string;
      safeMinimum: number;
      modelDefault: number;
      modelCeiling: number;
      activeValue: number;
      source: "owner" | "default";
    }>
  > = {};

  for (const name of names) {
    const def = policy.values[name];
    if (def === undefined) continue;
    const activeValue = candidateActiveValues[name];
    const source = candidateSources[name];
    if (activeValue === undefined || source === undefined) continue;
    resolvedSettings[name] = {
      name,
      unit: def.unit,
      safeMinimum: def.safeMinimum,
      modelDefault: def.modelDefault,
      modelCeiling: def.modelCeiling,
      activeValue,
      source,
    };
  }

  return { accepted: true, settings: { settings: resolvedSettings } };
}

// ---------------------------------------------------------------------------
// Movement Validation key
// ---------------------------------------------------------------------------

export type MovementValidationKeyInput = Readonly<{
  boundedPolicy: BoundedMovementPolicy;
  returnPolicy: MovementReturnPolicy;
  driverManifest: Readonly<Record<string, unknown>>;
  compatibleReturnCapabilityId: string;
}>;

function stableJson(value: unknown): string {
  return JSON.stringify(value, (_k, v: unknown) => {
    if (v !== null && typeof v === "object" && !Array.isArray(v)) {
      const obj = v as Record<string, unknown>;
      return Object.fromEntries(
        Object.keys(obj)
          .sort()
          .map((k) => [k, obj[k]]),
      );
    }
    return v;
  });
}

export function computeMovementValidationKey(
  input: MovementValidationKeyInput,
): string {
  const { boundedPolicy, returnPolicy, driverManifest, compatibleReturnCapabilityId } = input;

  // Build directional guard entries: straight uses named direction, turn uses "forward"
  const guardEntries: Record<string, unknown> = {};
  for (const dir of boundedPolicy.enabledDirections.straight) {
    guardEntries[dir] = returnPolicy.directionalGuards[dir];
  }
  for (const dir of boundedPolicy.enabledDirections.turn) {
    guardEntries[dir] = returnPolicy.directionalGuards["forward"];
  }

  const payload = {
    deviceModelId: boundedPolicy.deviceModelId,
    values: boundedPolicy.values,
    relations: boundedPolicy.relations,
    normalization: boundedPolicy.normalization,
    driverGeometry: boundedPolicy.driverGeometry,
    enabledDirections: boundedPolicy.enabledDirections,
    compatibleReturn: boundedPolicy.compatibleReturn,
    directionalGuards: guardEntries,
    guardTimingValues: {
      guardReadingResponseTime: returnPolicy.values["guardReadingResponseTime"],
      guardFreshness: returnPolicy.values["guardFreshness"],
      movingGuardMonitoringInterval: returnPolicy.values["movingGuardMonitoringInterval"],
    },
    driverManifest,
    compatibleReturnCapabilityId,
  };

  return createHash("sha256").update(stableJson(payload)).digest("hex");
}

// ---------------------------------------------------------------------------
// Capability readiness
// ---------------------------------------------------------------------------

export type CapabilityReadinessInput = Readonly<{
  policy: BoundedMovementPolicy | null;
  policyValid: boolean;
  driverRevision: string | null;
  compatibleReturnCapabilityId: string | null;
  currentValidationKey: string | null; // computed from current policy/driver/return
  passedValidationKey: string | null; // the key stored with the passed validation result
  movementValidationPassed: boolean;
  activeSettings: ResolvedMovementSettings | null;
  durableOwnerEnabled: boolean;
  mateBodyId: string | null;
  targetBodyId: string;
  hasRequestActionPermission: boolean;
}>;

export type CapabilityReadinessResult =
  | { ready: true; mateBodyId: string }
  | { ready: false; failures: readonly string[] };

export function checkCapabilityReadiness(
  input: CapabilityReadinessInput,
): CapabilityReadinessResult {
  const failures: string[] = [];

  if (!input.policyValid || input.policy === null) {
    failures.push("No valid registry entry for this Device Model");
  }

  if (input.driverRevision === null) {
    failures.push("No matching Driver");
  }

  if (input.compatibleReturnCapabilityId === null) {
    failures.push("No Compatible Return Capability");
  }

  if (input.currentValidationKey === null) {
    failures.push("Movement Validation key not computed");
  }

  if (!input.movementValidationPassed) {
    failures.push("Movement Validation has not passed");
  }

  if (
    input.passedValidationKey === null ||
    input.passedValidationKey !== input.currentValidationKey
  ) {
    failures.push("Movement Validation result is for a different policy version");
  }

  if (input.activeSettings === null) {
    failures.push("No active Movement Settings");
  }

  if (!input.durableOwnerEnabled) {
    failures.push("Owner has not enabled bounded movement");
  }

  if (input.mateBodyId === null) {
    failures.push("No Mate is embodied by this Body");
  }

  if (input.mateBodyId !== null && input.mateBodyId !== input.targetBodyId) {
    failures.push("Mate is not embodied by the target Body");
  }

  if (!input.hasRequestActionPermission) {
    failures.push("Mate lacks request_action permission");
  }

  if (failures.length > 0) {
    return { ready: false, failures };
  }

  return { ready: true, mateBodyId: input.mateBodyId! };
}
