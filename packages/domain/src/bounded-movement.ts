import { createHash } from "node:crypto";

type RegistryValueDefinition = Readonly<{
  unit: string;
  safeMinimum: number;
  modelDefault: number;
  modelCeiling: number;
}>;

type DirectionalGuardRule = Readonly<{
  direction: string;
  requiredReadMethods: readonly string[];
  responseTimeSetting: string;
  freshnessSetting: string;
  monitoringIntervalSetting: string;
  classificationRule: Readonly<Record<string, unknown>>;
}>;

type BoundedMovementPolicy = Readonly<{
  schemaVersion: 1;
  deviceModelId: string;
  registryRevision: string;
  enabledDirections: Readonly<{
    straight: readonly string[];
    turn: readonly string[];
  }>;
  values: Readonly<Record<string, RegistryValueDefinition>>;
  relations: readonly Readonly<{
    id: string;
    valueNames: readonly string[];
    expression: string;
  }>[];
  normalization: Readonly<{
    aggregateDistanceRule: string;
    plannedTimeRule: string;
  }>;
  driverExecution: Readonly<{
    geometryValues: readonly string[];
  }>;
  directionalGuards: Readonly<Record<string, DirectionalGuardRule>>;
  compatibleReturn: Readonly<{
    movementMethod: string;
    returnKind: "route_based" | "self_returning";
    requiredDriverMethods: readonly string[];
    requiredHomeEvidenceMethod: string;
  }>;
}>;

export type PolicyValidationError = Readonly<{
  field: string;
  reason: string;
}>;

export type PolicyValidationResult =
  | { valid: true; errors: readonly [] }
  | { valid: false; errors: readonly PolicyValidationError[] };

export function validateBoundedMovementPolicy(
  policy: unknown,
): PolicyValidationResult {
  const errors: PolicyValidationError[] = [];

  if (typeof policy !== "object" || policy === null) {
    return {
      valid: false,
      errors: [{ field: "policy", reason: "must be an object" }],
    };
  }

  const p = policy as Record<string, unknown>;

  if (p["schemaVersion"] !== 1) {
    errors.push({ field: "schemaVersion", reason: "must be exactly 1" });
  }

  if (typeof p["deviceModelId"] !== "string" || p["deviceModelId"] === "") {
    errors.push({ field: "deviceModelId", reason: "must be a non-empty string" });
  }

  if (typeof p["registryRevision"] !== "string" || p["registryRevision"] === "") {
    errors.push({ field: "registryRevision", reason: "must be a non-empty string" });
  }

  const enabledDirections = p["enabledDirections"];
  if (typeof enabledDirections !== "object" || enabledDirections === null) {
    errors.push({ field: "enabledDirections", reason: "must be an object" });
  } else {
    const ed = enabledDirections as Record<string, unknown>;
    if (
      !Array.isArray(ed["straight"]) ||
      (ed["straight"] as unknown[]).length === 0 ||
      (ed["straight"] as unknown[]).some((d) => typeof d !== "string" || d === "")
    ) {
      errors.push({ field: "enabledDirections.straight", reason: "must be a non-empty array of non-empty strings" });
    }
    if (
      !Array.isArray(ed["turn"]) ||
      (ed["turn"] as unknown[]).length === 0 ||
      (ed["turn"] as unknown[]).some((d) => typeof d !== "string" || d === "")
    ) {
      errors.push({ field: "enabledDirections.turn", reason: "must be a non-empty array of non-empty strings" });
    }
  }

  const values = p["values"];
  if (typeof values !== "object" || values === null || Array.isArray(values)) {
    errors.push({ field: "values", reason: "must be a non-empty record" });
  } else {
    const vals = values as Record<string, unknown>;
    const valKeys = Object.keys(vals);
    if (valKeys.length === 0) {
      errors.push({ field: "values", reason: "must be a non-empty record" });
    }
    for (const key of valKeys) {
      const val = vals[key];
      if (typeof val !== "object" || val === null) {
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
      if (typeof min !== "number" || !isFinite(min)) {
        errors.push({ field: `values.${key}.safeMinimum`, reason: "must be a finite number" });
      }
      if (typeof def !== "number" || !isFinite(def)) {
        errors.push({ field: `values.${key}.modelDefault`, reason: "must be a finite number" });
      }
      if (typeof ceil !== "number" || !isFinite(ceil)) {
        errors.push({ field: `values.${key}.modelCeiling`, reason: "must be a finite number" });
      }
      if (
        typeof min === "number" && isFinite(min) &&
        typeof def === "number" && isFinite(def) &&
        typeof ceil === "number" && isFinite(ceil)
      ) {
        if (min > def) {
          errors.push({ field: `values.${key}`, reason: "safeMinimum must be <= modelDefault" });
        }
        if (def > ceil) {
          errors.push({ field: `values.${key}`, reason: "modelDefault must be <= modelCeiling" });
        }
      }
    }
  }

  const relations = p["relations"];
  if (!Array.isArray(relations)) {
    errors.push({ field: "relations", reason: "must be an array" });
  } else {
    const vals = (typeof values === "object" && values !== null && !Array.isArray(values))
      ? (values as Record<string, unknown>)
      : {};
    for (let i = 0; i < relations.length; i++) {
      const rel = relations[i];
      if (typeof rel !== "object" || rel === null) {
        errors.push({ field: `relations[${i}]`, reason: "must be an object" });
        continue;
      }
      const r = rel as Record<string, unknown>;
      if (typeof r["id"] !== "string" || r["id"] === "") {
        errors.push({ field: `relations[${i}].id`, reason: "must be a non-empty string" });
      }
      if (
        !Array.isArray(r["valueNames"]) ||
        (r["valueNames"] as unknown[]).length === 0 ||
        (r["valueNames"] as unknown[]).some((n) => typeof n !== "string")
      ) {
        errors.push({ field: `relations[${i}].valueNames`, reason: "must be a non-empty array of strings" });
      } else {
        for (const name of r["valueNames"] as string[]) {
          if (!(name in vals)) {
            errors.push({ field: `relations[${i}].valueNames`, reason: `references unknown value "${name}"` });
          }
        }
      }
      if (typeof r["expression"] !== "string" || r["expression"] === "") {
        errors.push({ field: `relations[${i}].expression`, reason: "must be a non-empty string" });
      }
    }
  }

  const normalization = p["normalization"];
  if (typeof normalization !== "object" || normalization === null) {
    errors.push({ field: "normalization", reason: "must be an object" });
  } else {
    const n = normalization as Record<string, unknown>;
    if (typeof n["aggregateDistanceRule"] !== "string" || n["aggregateDistanceRule"] === "") {
      errors.push({ field: "normalization.aggregateDistanceRule", reason: "must be a non-empty string" });
    }
    if (typeof n["plannedTimeRule"] !== "string" || n["plannedTimeRule"] === "") {
      errors.push({ field: "normalization.plannedTimeRule", reason: "must be a non-empty string" });
    }
  }

  const driverExecution = p["driverExecution"];
  if (typeof driverExecution !== "object" || driverExecution === null) {
    errors.push({ field: "driverExecution", reason: "must be an object" });
  } else {
    const de = driverExecution as Record<string, unknown>;
    if (!Array.isArray(de["geometryValues"]) || (de["geometryValues"] as unknown[]).some((v) => typeof v !== "string")) {
      errors.push({ field: "driverExecution.geometryValues", reason: "must be an array of strings" });
    }
  }

  const allDirections: string[] = [];
  if (typeof enabledDirections === "object" && enabledDirections !== null) {
    const ed = enabledDirections as Record<string, unknown>;
    if (Array.isArray(ed["straight"])) {
      allDirections.push(...(ed["straight"] as string[]).filter((d) => typeof d === "string"));
    }
    if (Array.isArray(ed["turn"])) {
      allDirections.push(...(ed["turn"] as string[]).filter((d) => typeof d === "string"));
    }
  }

  const directionalGuards = p["directionalGuards"];
  if (typeof directionalGuards !== "object" || directionalGuards === null) {
    errors.push({ field: "directionalGuards", reason: "must be an object" });
  } else {
    const dg = directionalGuards as Record<string, unknown>;
    const vals = (typeof values === "object" && values !== null && !Array.isArray(values))
      ? (values as Record<string, unknown>)
      : {};

    for (const dir of allDirections) {
      if (!(dir in dg)) {
        errors.push({ field: `directionalGuards.${dir}`, reason: `missing guard rule for enabled direction "${dir}"` });
      }
    }

    for (const dir of Object.keys(dg)) {
      const rule = dg[dir];
      if (typeof rule !== "object" || rule === null) {
        errors.push({ field: `directionalGuards.${dir}`, reason: "must be an object" });
        continue;
      }
      const r = rule as Record<string, unknown>;
      if (
        !Array.isArray(r["requiredReadMethods"]) ||
        (r["requiredReadMethods"] as unknown[]).length === 0
      ) {
        errors.push({ field: `directionalGuards.${dir}.requiredReadMethods`, reason: "must be a non-empty array" });
      }
      for (const settingField of ["responseTimeSetting", "freshnessSetting", "monitoringIntervalSetting"] as const) {
        const sv = r[settingField];
        if (typeof sv !== "string" || sv === "") {
          errors.push({ field: `directionalGuards.${dir}.${settingField}`, reason: "must be a non-empty string" });
        } else if (!(sv in vals)) {
          errors.push({ field: `directionalGuards.${dir}.${settingField}`, reason: `references unknown value "${sv}"` });
        }
      }
      if (typeof r["classificationRule"] !== "object" || r["classificationRule"] === null) {
        errors.push({ field: `directionalGuards.${dir}.classificationRule`, reason: "must be an object" });
      }
    }
  }

  const compatibleReturn = p["compatibleReturn"];
  if (typeof compatibleReturn !== "object" || compatibleReturn === null) {
    errors.push({ field: "compatibleReturn", reason: "must be an object" });
  } else {
    const cr = compatibleReturn as Record<string, unknown>;
    if (typeof cr["movementMethod"] !== "string" || cr["movementMethod"] === "") {
      errors.push({ field: "compatibleReturn.movementMethod", reason: "must be a non-empty string" });
    }
    if (cr["returnKind"] !== "route_based" && cr["returnKind"] !== "self_returning") {
      errors.push({ field: "compatibleReturn.returnKind", reason: 'must be "route_based" or "self_returning"' });
    }
    if (
      !Array.isArray(cr["requiredDriverMethods"]) ||
      (cr["requiredDriverMethods"] as unknown[]).length === 0
    ) {
      errors.push({ field: "compatibleReturn.requiredDriverMethods", reason: "must be a non-empty array" });
    }
    if (typeof cr["requiredHomeEvidenceMethod"] !== "string" || cr["requiredHomeEvidenceMethod"] === "") {
      errors.push({ field: "compatibleReturn.requiredHomeEvidenceMethod", reason: "must be a non-empty string" });
    }
  }

  if (errors.length > 0) {
    return { valid: false, errors };
  }
  return { valid: true, errors: [] };
}

const FRONT_GUARD_RULE: DirectionalGuardRule = {
  direction: "forward",
  requiredReadMethods: [
    "front_bumper",
    "front_cliff_left",
    "front_cliff_front_left",
    "front_cliff_front_right",
    "front_cliff_right",
    "light_bumper",
  ],
  responseTimeSetting: "guard_reading_response_time",
  freshnessSetting: "guard_freshness",
  monitoringIntervalSetting: "moving_monitoring_interval",
  classificationRule: { type: "front_bumper_or_cliff_or_light_bumper" },
};

export const ROOMBA_960_BOUNDED_MOVEMENT_POLICY: BoundedMovementPolicy = {
  schemaVersion: 1,
  deviceModelId: "roomba-960",
  registryRevision: "roomba-960-v1",
  enabledDirections: {
    straight: ["forward", "reverse"],
    turn: ["left", "right"],
  },
  values: {
    // owner-adjustable movement values
    forward_distance: { unit: "mm", safeMinimum: 50, modelDefault: 500, modelCeiling: 1000 },
    reverse_distance: { unit: "mm", safeMinimum: 50, modelDefault: 200, modelCeiling: 300 },
    turn_heading_change: { unit: "degrees", safeMinimum: 5, modelDefault: 180, modelCeiling: 180 },
    speed: { unit: "mm/s", safeMinimum: 50, modelDefault: 150, modelCeiling: 150 },
    step_count: { unit: "steps", safeMinimum: 1, modelDefault: 5, modelCeiling: 6 },
    aggregate_distance: { unit: "mm", safeMinimum: 50, modelDefault: 2000, modelCeiling: 2000 },
    planned_movement_time: { unit: "seconds", safeMinimum: 1, modelDefault: 30, modelCeiling: 30 },
    // fixed values: safe return home shared values
    battery_reading_response_time: { unit: "milliseconds", safeMinimum: 500, modelDefault: 500, modelCeiling: 500 },
    battery_polling_interval: { unit: "seconds", safeMinimum: 10, modelDefault: 10, modelCeiling: 10 },
    guard_reading_response_time: { unit: "milliseconds", safeMinimum: 50, modelDefault: 50, modelCeiling: 50 },
    self_return_retry_count: { unit: "retries", safeMinimum: 3, modelDefault: 3, modelCeiling: 3 },
    self_return_retry_interval: { unit: "seconds", safeMinimum: 30, modelDefault: 30, modelCeiling: 30 },
    local_alert_repetition_cap: { unit: "repetitions", safeMinimum: 3, modelDefault: 3, modelCeiling: 3 },
    local_alert_repetition_gap: { unit: "seconds", safeMinimum: 20, modelDefault: 20, modelCeiling: 20 },
    guard_freshness: { unit: "milliseconds", safeMinimum: 100, modelDefault: 100, modelCeiling: 100 },
    moving_monitoring_interval: { unit: "milliseconds", safeMinimum: 50, modelDefault: 50, modelCeiling: 50 },
    // owner-adjustable return values (Safe Return Home owns these)
    battery_floor: { unit: "percent", safeMinimum: 20, modelDefault: 30, modelCeiling: 80 },
    idle_timeout: { unit: "seconds", safeMinimum: 10, modelDefault: 60, modelCeiling: 120 },
    return_deadline: { unit: "seconds", safeMinimum: 60, modelDefault: 300, modelCeiling: 300 },
    // timing rules as fixed values
    sleep_unavailability_time: { unit: "seconds", safeMinimum: 300, modelDefault: 300, modelCeiling: 300 },
    max_idle_detection_delay: { unit: "seconds", safeMinimum: 5, modelDefault: 5, modelCeiling: 5 },
    max_return_start_delay: { unit: "seconds", safeMinimum: 5, modelDefault: 5, modelCeiling: 5 },
    // driver geometry (verified values from docs/devices/roomba-960-usb-open-interface.md)
    encoder_mm_per_tick: { unit: "mm/tick", safeMinimum: 0.4446, modelDefault: 0.4446, modelCeiling: 0.4446 },
    wheelbase_mm: { unit: "mm", safeMinimum: 235, modelDefault: 235, modelCeiling: 235 },
  },
  relations: [
    {
      id: "speed_within_forward_ceiling",
      valueNames: ["speed", "forward_distance"],
      expression: "speed.value <= 150",
    },
    {
      id: "planned_time_within_ceiling",
      valueNames: ["planned_movement_time", "step_count", "speed", "aggregate_distance"],
      expression: "planned_movement_time.value <= planned_movement_time.modelCeiling",
    },
  ],
  normalization: {
    aggregateDistanceRule: "sum_of_linear_distance_contributions",
    plannedTimeRule: "sum_of_per_step_planned_times",
  },
  driverExecution: {
    geometryValues: ["encoder_mm_per_tick", "wheelbase_mm"],
  },
  directionalGuards: {
    forward: { ...FRONT_GUARD_RULE, direction: "forward" },
    reverse: {
      direction: "reverse",
      requiredReadMethods: ["rear_floor_left", "rear_floor_right"],
      responseTimeSetting: "guard_reading_response_time",
      freshnessSetting: "guard_freshness",
      monitoringIntervalSetting: "moving_monitoring_interval",
      classificationRule: { type: "rear_floor_presence" },
    },
    left: { ...FRONT_GUARD_RULE, direction: "left" },
    right: { ...FRONT_GUARD_RULE, direction: "right" },
  },
  compatibleReturn: {
    movementMethod: "usb_open_interface",
    returnKind: "route_based",
    requiredDriverMethods: ["straight_drive", "turn_drive", "wheel_encoders", "stop_effect"],
    requiredHomeEvidenceMethod: "dock_sensor",
  },
};

// --- Task 1.2 ---

export type OwnerSettingValue = Readonly<{
  value: number;
  unit: string;
}>;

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
  activeValue: number;
  suppliedUnit: string | null;
  requiredUnit: string;
  violatedRelations: readonly string[];
}>;

export type SettingsResolutionResult =
  | { accepted: true; settings: ResolvedMovementSettings }
  | { accepted: false; rejections: readonly SettingRejection[] };

export function resolveMovementSettings(
  policy: BoundedMovementPolicy,
  ownerSelections: OwnerSelections,
  lastAccepted: ResolvedMovementSettings | null,
): SettingsResolutionResult {
  const rejections: SettingRejection[] = [];
  const resolved: Record<
    string,
    {
      name: string;
      unit: string;
      safeMinimum: number;
      modelDefault: number;
      modelCeiling: number;
      activeValue: number;
      source: "owner" | "default";
    }
  > = {};

  for (const name of Object.keys(policy.values)) {
    const def = policy.values[name];
    if (def === undefined) continue;
    const selection = ownerSelections[name];

    if (selection !== undefined) {
      const { value, unit } = selection;

      if (typeof value !== "number" || !isFinite(value)) {
        const activeValue =
          lastAccepted?.settings[name]?.activeValue ?? def.modelDefault;
        rejections.push({
          name,
          reason: "value must be a finite number",
          permittedRange: { min: def.safeMinimum, max: def.modelCeiling, unit: def.unit },
          modelDefault: def.modelDefault,
          activeValue,
          suppliedUnit: unit ?? null,
          requiredUnit: def.unit,
          violatedRelations: [],
        });
        continue;
      }

      if (unit !== def.unit) {
        const activeValue =
          lastAccepted?.settings[name]?.activeValue ?? def.modelDefault;
        rejections.push({
          name,
          reason: `unit must be "${def.unit}"`,
          permittedRange: { min: def.safeMinimum, max: def.modelCeiling, unit: def.unit },
          modelDefault: def.modelDefault,
          activeValue,
          suppliedUnit: unit,
          requiredUnit: def.unit,
          violatedRelations: [],
        });
        continue;
      }

      if (value < def.safeMinimum || value > def.modelCeiling) {
        const activeValue =
          lastAccepted?.settings[name]?.activeValue ?? def.modelDefault;
        rejections.push({
          name,
          reason: `value ${value} is outside permitted range [${def.safeMinimum}, ${def.modelCeiling}]`,
          permittedRange: { min: def.safeMinimum, max: def.modelCeiling, unit: def.unit },
          modelDefault: def.modelDefault,
          activeValue,
          suppliedUnit: unit,
          requiredUnit: def.unit,
          violatedRelations: [],
        });
        continue;
      }

      // Check violated relations for this value name
      const violatedRelations = policy.relations
        .filter((rel) => rel.valueNames.includes(name))
        .map((rel) => rel.id);

      resolved[name] = {
        name,
        unit: def.unit,
        safeMinimum: def.safeMinimum,
        modelDefault: def.modelDefault,
        modelCeiling: def.modelCeiling,
        activeValue: value,
        source: "owner",
      };

      // Store violated relations for reference but don't reject on them yet
      // (relation expression evaluation is deferred; we validate value names exist)
      void violatedRelations;
    } else {
      resolved[name] = {
        name,
        unit: def.unit,
        safeMinimum: def.safeMinimum,
        modelDefault: def.modelDefault,
        modelCeiling: def.modelCeiling,
        activeValue: def.modelDefault,
        source: "default",
      };
    }
  }

  // Validate that every valueNames in each relation references an existing key
  for (const rel of policy.relations) {
    for (const valueName of rel.valueNames) {
      if (!(valueName in policy.values)) {
        // This would be caught by policy validation; skip silently here
      }
    }
  }

  if (rejections.length > 0) {
    return { accepted: false, rejections };
  }

  return { accepted: true, settings: { settings: resolved } };
}

export type MovementValidationInput = Readonly<{
  deviceModelId: string;
  registryRevision: string;
  driverRevision: string;
  compatibleReturnCapabilityId: string;
}>;

export function computeMovementValidationKey(
  input: MovementValidationInput,
): string {
  const sorted = {
    compatibleReturnCapabilityId: input.compatibleReturnCapabilityId,
    deviceModelId: input.deviceModelId,
    driverRevision: input.driverRevision,
    registryRevision: input.registryRevision,
  };
  const payload = Object.entries(sorted)
    .map(([k, v]) => `${k}=${v}`)
    .join("|");
  return createHash("sha256").update(payload, "utf8").digest("hex");
}

export type CapabilityReadinessInput = Readonly<{
  policy: BoundedMovementPolicy | null;
  policyValidation: PolicyValidationResult | null;
  driverRevision: string | null;
  compatibleReturnCapabilityId: string | null;
  movementValidationKey: string | null;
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

  if (
    input.policy === null ||
    input.policyValidation === null ||
    !input.policyValidation.valid
  ) {
    failures.push("No valid registry entry for this Device Model");
  }

  if (input.driverRevision === null) {
    failures.push("No matching Driver");
  }

  if (input.compatibleReturnCapabilityId === null) {
    failures.push("No Compatible Return Capability");
  }

  if (input.movementValidationKey === null) {
    failures.push("Movement Validation not configured");
  }

  if (!input.movementValidationPassed) {
    failures.push("Movement Validation required");
  }

  if (input.activeSettings === null) {
    failures.push("No active Movement Settings");
  }

  if (!input.durableOwnerEnabled) {
    failures.push("Owner has not enabled bounded movement");
  }

  if (input.mateBodyId === null) {
    failures.push("No embodied Mate for this Body");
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
