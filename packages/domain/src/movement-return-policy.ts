/**
 * Movement and Return Policy registry schema, validator, and Roomba 960 fixture.
 *
 * This module defines the TypeScript types, a strict structural/semantic
 * validator, and the fully-specified Roomba 960 proof-of-concept policy
 * fixture used by Safe Return Home.
 */

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type RegistryValueDefinition = Readonly<{
  unit: string;
  safeMinimum: number;
  modelDefault: number;
  modelCeiling: number;
  ownerAdjustable: boolean;
}>;

export type MovementReturnPolicy = Readonly<{
  schemaVersion: 1;
  deviceModelId: string;
  movementMethods: readonly string[];
  returnMethods: readonly Readonly<{
    id: string;
    kind: "self_returning" | "route_based";
    compatibleMovementMethods: readonly string[];
  }>[];
  homeContact: Readonly<{
    method: string;
    validity: Readonly<Record<string, unknown>>;
  }>;
  values: Readonly<Record<string, RegistryValueDefinition>>;
  relations: readonly Readonly<{
    id: string;
    expression: string;
    valueNames: readonly string[];
  }>[];
  battery: Readonly<{
    readMethod: string;
    responseTimeValue: string;
    pollingIntervalValue: string;
    floorValue: string;
    validity: Readonly<Record<string, unknown>>;
  }>;
  directionalGuards: Readonly<Record<string, Readonly<{
    readMethods: readonly string[];
    responseTimeValue: string;
    freshnessValue: string;
    monitoringIntervalValue: string;
    classification: Readonly<Record<string, unknown>>;
  }>>>;
  timing: Readonly<{
    idleTimeoutValue: string;
    sleepUnavailabilityTimeValue: string;
    maximumIdleDetectionDelayValue: string;
    maximumReturnStartDelayValue: string;
    returnDeadlineValue: string;
    awayFromHomeIdleWaitValues: readonly string[];
  }>;
  returnRetries: Readonly<{
    countValue: string;
    intervalValue: string;
  }>;
  localAlertSignal: Readonly<{
    patternId: string;
    outputs: readonly ("sound" | "lights")[];
    repetitionCapValue: string;
    repetitionGapValue: string;
  }>;
  cloudDelivery: Readonly<{
    initialRetryDelays: readonly [number, number, number];
    recurringRetryInterval: number;
    unit: "seconds";
    attemptCap: null;
  }>;
}>;

// ---------------------------------------------------------------------------
// Validator helpers
// ---------------------------------------------------------------------------

type ValidationSuccess = { valid: true; policy: MovementReturnPolicy };
type ValidationFailure = { valid: false; reason: string };
type ValidationResult = ValidationSuccess | ValidationFailure;

function fail(reason: string): ValidationFailure {
  return { valid: false, reason };
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((x) => typeof x === "string");
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

/**
 * Convert a value to seconds based on its unit.
 * Returns null if the unit is unrecognized.
 */
function toSeconds(value: number, unit: string): number | null {
  if (unit === "seconds") return value;
  if (unit === "milliseconds") return value / 1000;
  return null;
}

function validateRegistryValueDefinition(
  name: string,
  v: unknown,
): ValidationFailure | null {
  if (!isObject(v)) return fail(`values["${name}"] is not an object`);
  if (typeof v.unit !== "string" || v.unit.length === 0)
    return fail(`values["${name}"].unit must be a non-empty string`);
  if (!isFiniteNumber(v.safeMinimum))
    return fail(`values["${name}"].safeMinimum must be a finite number`);
  if (!isFiniteNumber(v.modelDefault))
    return fail(`values["${name}"].modelDefault must be a finite number`);
  if (!isFiniteNumber(v.modelCeiling))
    return fail(`values["${name}"].modelCeiling must be a finite number`);
  if ((v.safeMinimum as number) > (v.modelDefault as number))
    return fail(
      `values["${name}"]: safeMinimum (${v.safeMinimum}) > modelDefault (${v.modelDefault})`,
    );
  if ((v.modelDefault as number) > (v.modelCeiling as number))
    return fail(
      `values["${name}"]: modelDefault (${v.modelDefault}) > modelCeiling (${v.modelCeiling})`,
    );
  if (typeof v.ownerAdjustable !== "boolean")
    return fail(`values["${name}"].ownerAdjustable must be a boolean`);
  if (
    !(v.ownerAdjustable as boolean) &&
    ((v.safeMinimum as number) !== (v.modelDefault as number) ||
      (v.modelDefault as number) !== (v.modelCeiling as number))
  )
    return fail(
      `values["${name}"]: ownerAdjustable is false but bounds are not equal ` +
        `(safeMinimum=${v.safeMinimum}, modelDefault=${v.modelDefault}, modelCeiling=${v.modelCeiling})`,
    );
  return null;
}

// ---------------------------------------------------------------------------
// Main validator
// ---------------------------------------------------------------------------

/**
 * Validate a raw unknown value as a MovementReturnPolicy.
 * Returns { valid: true, policy } if the value satisfies all structural and
 * semantic constraints, or { valid: false, reason } otherwise.
 */
export function validateMovementReturnPolicy(
  raw: unknown,
): ValidationResult {
  if (!isObject(raw)) return fail("policy must be a non-null object");

  // schemaVersion
  if (raw.schemaVersion !== 1)
    return fail("schemaVersion must be 1");

  // deviceModelId
  if (typeof raw.deviceModelId !== "string" || raw.deviceModelId.length === 0)
    return fail("deviceModelId must be a non-empty string");

  // movementMethods
  if (!isStringArray(raw.movementMethods) || raw.movementMethods.length === 0)
    return fail("movementMethods must be a non-empty array of strings");

  // returnMethods
  if (!Array.isArray(raw.returnMethods) || raw.returnMethods.length === 0)
    return fail("returnMethods must be a non-empty array");
  for (let i = 0; i < raw.returnMethods.length; i++) {
    const rm = raw.returnMethods[i];
    if (!isObject(rm)) return fail(`returnMethods[${i}] must be an object`);
    if (typeof rm.id !== "string" || rm.id.length === 0)
      return fail(`returnMethods[${i}].id must be a non-empty string`);
    if (rm.kind !== "self_returning" && rm.kind !== "route_based")
      return fail(
        `returnMethods[${i}].kind must be "self_returning" or "route_based"`,
      );
    if (!isStringArray(rm.compatibleMovementMethods))
      return fail(
        `returnMethods[${i}].compatibleMovementMethods must be an array of strings`,
      );
  }

  // homeContact
  if (!isObject(raw.homeContact))
    return fail("homeContact must be an object");
  if (
    typeof raw.homeContact.method !== "string" ||
    raw.homeContact.method.length === 0
  )
    return fail("homeContact.method must be a non-empty string");
  if (!isObject(raw.homeContact.validity))
    return fail("homeContact.validity must be an object");

  // values
  if (!isObject(raw.values)) return fail("values must be an object");
  const values = raw.values as Record<string, unknown>;
  for (const name of Object.keys(values)) {
    const err = validateRegistryValueDefinition(name, values[name]);
    if (err) return err;
  }

  // relations
  if (!Array.isArray(raw.relations)) return fail("relations must be an array");
  if (raw.relations.length > 0)
    return fail(
      "relations with expressions are not yet supported: policy must have an empty relations list",
    );
  for (let i = 0; i < raw.relations.length; i++) {
    const rel = raw.relations[i];
    if (!isObject(rel)) return fail(`relations[${i}] must be an object`);
    if (typeof rel.id !== "string" || rel.id.length === 0)
      return fail(`relations[${i}].id must be a non-empty string`);
    if (typeof rel.expression !== "string")
      return fail(`relations[${i}].expression must be a string`);
    if (!isStringArray(rel.valueNames))
      return fail(`relations[${i}].valueNames must be an array of strings`);
  }

  // battery
  if (!isObject(raw.battery)) return fail("battery must be an object");
  const bat = raw.battery;
  for (const field of [
    "readMethod",
    "responseTimeValue",
    "pollingIntervalValue",
    "floorValue",
  ] as const) {
    if (typeof bat[field] !== "string" || (bat[field] as string).length === 0)
      return fail(`battery.${field} must be a non-empty string`);
  }
  if (!isObject(bat.validity)) return fail("battery.validity must be an object");
  for (const ref of [
    "responseTimeValue",
    "pollingIntervalValue",
    "floorValue",
  ] as const) {
    const name = bat[ref] as string;
    if (!(name in values))
      return fail(`battery.${ref} references unknown value "${name}"`);
  }

  // directionalGuards
  if (!isObject(raw.directionalGuards))
    return fail("directionalGuards must be a non-null object");
  const guards = raw.directionalGuards as Record<string, unknown>;
  if (Object.keys(guards).length === 0)
    return fail("directionalGuards must not be empty");
  for (const dir of Object.keys(guards)) {
    const g = guards[dir];
    if (!isObject(g))
      return fail(`directionalGuards["${dir}"] must be an object`);
    if (!isStringArray(g.readMethods))
      return fail(
        `directionalGuards["${dir}"].readMethods must be an array of strings`,
      );
    for (const ref of [
      "responseTimeValue",
      "freshnessValue",
      "monitoringIntervalValue",
    ] as const) {
      if (typeof g[ref] !== "string" || (g[ref] as string).length === 0)
        return fail(
          `directionalGuards["${dir}"].${ref} must be a non-empty string`,
        );
      const name = g[ref] as string;
      if (!(name in values))
        return fail(
          `directionalGuards["${dir}"].${ref} references unknown value "${name}"`,
        );
    }
    if (!isObject(g.classification))
      return fail(
        `directionalGuards["${dir}"].classification must be an object`,
      );
  }

  // timing
  if (!isObject(raw.timing)) return fail("timing must be an object");
  const timing = raw.timing;
  for (const field of [
    "idleTimeoutValue",
    "sleepUnavailabilityTimeValue",
    "maximumIdleDetectionDelayValue",
    "maximumReturnStartDelayValue",
    "returnDeadlineValue",
  ] as const) {
    if (
      typeof timing[field] !== "string" ||
      (timing[field] as string).length === 0
    )
      return fail(`timing.${field} must be a non-empty string`);
    const name = timing[field] as string;
    if (!(name in values))
      return fail(`timing.${field} references unknown value "${name}"`);
  }
  if (!isStringArray(timing.awayFromHomeIdleWaitValues))
    return fail("timing.awayFromHomeIdleWaitValues must be an array of strings");
  for (const name of timing.awayFromHomeIdleWaitValues as string[]) {
    if (!(name in values))
      return fail(
        `timing.awayFromHomeIdleWaitValues references unknown value "${name}"`,
      );
  }

  // returnRetries
  if (!isObject(raw.returnRetries))
    return fail("returnRetries must be an object");
  const rr = raw.returnRetries;
  for (const field of ["countValue", "intervalValue"] as const) {
    if (typeof rr[field] !== "string" || (rr[field] as string).length === 0)
      return fail(`returnRetries.${field} must be a non-empty string`);
    const name = rr[field] as string;
    if (!(name in values))
      return fail(`returnRetries.${field} references unknown value "${name}"`);
  }
  const rrIntervalName = rr.intervalValue as string;
  const awayWaits = timing.awayFromHomeIdleWaitValues as string[];
  if (!awayWaits.includes(rrIntervalName))
    return fail(
      `returnRetries.intervalValue "${rrIntervalName}" must be in timing.awayFromHomeIdleWaitValues`,
    );

  // localAlertSignal
  if (!isObject(raw.localAlertSignal))
    return fail("localAlertSignal must be an object");
  const las = raw.localAlertSignal;
  if (typeof las.patternId !== "string" || (las.patternId as string).length === 0)
    return fail("localAlertSignal.patternId must be a non-empty string");
  if (
    !Array.isArray(las.outputs) ||
    !(las.outputs as unknown[]).every(
      (o) => o === "sound" || o === "lights",
    )
  )
    return fail('localAlertSignal.outputs must be an array of "sound" | "lights"');
  for (const field of ["repetitionCapValue", "repetitionGapValue"] as const) {
    if (typeof las[field] !== "string" || (las[field] as string).length === 0)
      return fail(`localAlertSignal.${field} must be a non-empty string`);
    const name = las[field] as string;
    if (!(name in values))
      return fail(
        `localAlertSignal.${field} references unknown value "${name}"`,
      );
  }

  // cloudDelivery
  if (!isObject(raw.cloudDelivery))
    return fail("cloudDelivery must be an object");
  const cd = raw.cloudDelivery;
  if (
    !Array.isArray(cd.initialRetryDelays) ||
    (cd.initialRetryDelays as unknown[]).length !== 3 ||
    !(cd.initialRetryDelays as unknown[]).every(
      (x) => typeof x === "number" && Number.isFinite(x) && (x as number) > 0,
    )
  )
    return fail(
      "cloudDelivery.initialRetryDelays must be exactly 3 finite positive numbers",
    );
  if (
    !isFiniteNumber(cd.recurringRetryInterval) ||
    (cd.recurringRetryInterval as number) <= 0
  )
    return fail(
      "cloudDelivery.recurringRetryInterval must be a finite positive number",
    );
  if (cd.unit !== "seconds")
    return fail('cloudDelivery.unit must be "seconds"');
  if (cd.attemptCap !== null)
    return fail("cloudDelivery.attemptCap must be null");

  // -------------------------------------------------------------------------
  // Semantic timing bound checks
  // -------------------------------------------------------------------------

  // Helper to convert a named value's numeric property to seconds
  const getValueDef = (name: string): RegistryValueDefinition =>
    values[name] as unknown as RegistryValueDefinition;

  const toSecondsOrFail = (
    value: number,
    unit: string,
    context: string,
  ): number | ValidationFailure => {
    const s = toSeconds(value, unit);
    if (s === null)
      return fail(
        `${context}: unit "${unit}" is unrecognized for time conversion (expected "seconds" or "milliseconds")`,
      );
    return s;
  };

  // sleepUnavailabilityTime safeMinimum in seconds
  const sutName = timing.sleepUnavailabilityTimeValue as string;
  const sutDef = getValueDef(sutName);
  const sutSecsOrFail = toSecondsOrFail(
    sutDef.safeMinimum,
    sutDef.unit,
    `timing.sleepUnavailabilityTimeValue ("${sutName}")`,
  );
  if (typeof sutSecsOrFail !== "number") return sutSecsOrFail;
  const sutSecs = sutSecsOrFail;

  // idleTimeout modelCeiling in seconds
  const itName = timing.idleTimeoutValue as string;
  const itDef = getValueDef(itName);
  const itSecsOrFail = toSecondsOrFail(
    itDef.modelCeiling,
    itDef.unit,
    `timing.idleTimeoutValue ("${itName}") modelCeiling`,
  );
  if (typeof itSecsOrFail !== "number") return itSecsOrFail;
  const itSecs = itSecsOrFail;

  // maximumIdleDetectionDelay safeMinimum in seconds
  const middName = timing.maximumIdleDetectionDelayValue as string;
  const middDef = getValueDef(middName);
  const middSecsOrFail = toSecondsOrFail(
    middDef.safeMinimum,
    middDef.unit,
    `timing.maximumIdleDetectionDelayValue ("${middName}") safeMinimum`,
  );
  if (typeof middSecsOrFail !== "number") return middSecsOrFail;
  const middSecs = middSecsOrFail;

  // maximumReturnStartDelay safeMinimum in seconds
  const mrsdName = timing.maximumReturnStartDelayValue as string;
  const mrsdDef = getValueDef(mrsdName);
  const mrsdSecsOrFail = toSecondsOrFail(
    mrsdDef.safeMinimum,
    mrsdDef.unit,
    `timing.maximumReturnStartDelayValue ("${mrsdName}") safeMinimum`,
  );
  if (typeof mrsdSecsOrFail !== "number") return mrsdSecsOrFail;
  const mrsdSecs = mrsdSecsOrFail;

  // Aggregate check: idleTimeoutCeiling + maxIdleDetectionDelay + maxReturnStartDelay < sleepUnavailabilityTime
  if (itSecs + middSecs + mrsdSecs >= sutSecs) {
    return fail(
      `Idle timeout timing bound violated: idleTimeoutCeiling(${itSecs}s) + ` +
        `maxIdleDetectionDelay(${middSecs}s) + maxReturnStartDelay(${mrsdSecs}s) = ` +
        `${itSecs + middSecs + mrsdSecs}s must be strictly less than ` +
        `sleepUnavailabilityTime(${sutSecs}s)`,
    );
  }

  // Away-from-home idle wait checks: each awayFromHomeIdleWaitValues modelCeiling < sleepUnavailabilityTime
  for (const waitName of awayWaits) {
    const waitDef = getValueDef(waitName);
    const waitSecsOrFail = toSecondsOrFail(
      waitDef.modelCeiling,
      waitDef.unit,
      `timing.awayFromHomeIdleWaitValues value "${waitName}" modelCeiling`,
    );
    if (typeof waitSecsOrFail !== "number") return waitSecsOrFail;
    const waitSecs = waitSecsOrFail;
    if (waitSecs >= sutSecs) {
      return fail(
        `Away-from-home idle wait "${waitName}" modelCeiling(${waitSecs}s) must be ` +
          `strictly less than sleepUnavailabilityTime(${sutSecs}s)`,
      );
    }
  }

  // Self-return retry count × retry interval < return deadline
  const rrCountName = rr.countValue as string;
  const rrIntervalName2 = rr.intervalValue as string;
  const rdName = timing.returnDeadlineValue as string;
  const rrCountDef = getValueDef(rrCountName);
  const rrIntervalDef = getValueDef(rrIntervalName2);
  const rdDef = getValueDef(rdName);
  const rrIntervalSecsOrFail = toSecondsOrFail(
    rrIntervalDef.modelCeiling,
    rrIntervalDef.unit,
    `returnRetries.intervalValue ("${rrIntervalName2}") modelCeiling`,
  );
  if (typeof rrIntervalSecsOrFail !== "number") return rrIntervalSecsOrFail;
  const rdSecsOrFail = toSecondsOrFail(
    rdDef.safeMinimum,
    rdDef.unit,
    `timing.returnDeadlineValue ("${rdName}") safeMinimum`,
  );
  if (typeof rdSecsOrFail !== "number") return rdSecsOrFail;
  const totalRetrySecs = rrCountDef.modelCeiling * rrIntervalSecsOrFail;
  if (totalRetrySecs >= rdSecsOrFail) {
    return fail(
      `Return retry bound violated: retryCount(${rrCountDef.modelCeiling}) × ` +
        `retryInterval(${rrIntervalSecsOrFail}s) = ${totalRetrySecs}s must be strictly ` +
        `less than returnDeadline safeMinimum(${rdSecsOrFail}s)`,
    );
  }

  return { valid: true, policy: raw as unknown as MovementReturnPolicy };
}

// ---------------------------------------------------------------------------
// Roomba 960 fixture
// ---------------------------------------------------------------------------

const _ROOMBA_960_RAW = {
  schemaVersion: 1 as const,
  deviceModelId: "roomba-960",

  movementMethods: ["direct_drive", "wifi_cleaning"] as const,

  returnMethods: [
    {
      id: "seek_dock",
      kind: "self_returning" as const,
      compatibleMovementMethods: ["wifi_cleaning"] as const,
    },
    {
      id: "drive_direct_return",
      kind: "route_based" as const,
      compatibleMovementMethods: ["direct_drive"] as const,
    },
  ] as const,

  homeContact: {
    method: "charging_sources_home_base",
    validity: {
      // Packet 34 home-base bit set. NOT generic charging state. NOT Wi-Fi dock command
      // acknowledgment. NOT command completion. Exact packet parsing: task 6.1.
      source: "packet_34_home_base_bit",
      exclusions: [
        "generic_charging_state",
        "wifi_dock_command_acknowledgment",
        "command_completion",
      ],
    } as Record<string, unknown>,
  },

  values: {
    // Owner-adjustable values
    batteryFloor: {
      unit: "percent",
      safeMinimum: 20,
      modelDefault: 30,
      modelCeiling: 80,
      ownerAdjustable: true,
    },
    // A Mate's next move takes two model calls after each look, often 20 to 90 seconds (2026-11-24).
    idleTimeout: {
      unit: "seconds",
      safeMinimum: 10,
      modelDefault: 120,
      modelCeiling: 180,
      ownerAdjustable: true,
    },
    returnDeadline: {
      unit: "seconds",
      safeMinimum: 120,
      modelDefault: 300,
      modelCeiling: 300,
      ownerAdjustable: true,
    },
    // Fixed model constants (all bounds equal)
    batteryReadingResponseTime: {
      unit: "milliseconds",
      safeMinimum: 500,
      modelDefault: 500,
      modelCeiling: 500,
      ownerAdjustable: false,
    },
    batteryPollingInterval: {
      unit: "seconds",
      safeMinimum: 10,
      modelDefault: 10,
      modelCeiling: 10,
      ownerAdjustable: false,
    },
    guardReadingResponseTime: {
      unit: "milliseconds",
      safeMinimum: 50,
      modelDefault: 50,
      modelCeiling: 50,
      ownerAdjustable: false,
    },
    selfReturnRetryCount: {
      unit: "retries",
      safeMinimum: 3,
      modelDefault: 3,
      modelCeiling: 3,
      ownerAdjustable: false,
    },
    selfReturnRetryInterval: {
      unit: "seconds",
      safeMinimum: 30,
      modelDefault: 30,
      modelCeiling: 30,
      ownerAdjustable: false,
    },
    localAlertRepetitionCap: {
      unit: "repetitions",
      safeMinimum: 3,
      modelDefault: 3,
      modelCeiling: 3,
      ownerAdjustable: false,
    },
    localAlertRepetitionGap: {
      unit: "seconds",
      safeMinimum: 20,
      modelDefault: 20,
      modelCeiling: 20,
      ownerAdjustable: false,
    },
    // Fixed timing model constants
    sleepUnavailabilityTime: {
      unit: "seconds",
      safeMinimum: 300,
      modelDefault: 300,
      modelCeiling: 300,
      ownerAdjustable: false,
    },
    maximumIdleDetectionDelay: {
      unit: "seconds",
      safeMinimum: 5,
      modelDefault: 5,
      modelCeiling: 5,
      ownerAdjustable: false,
    },
    maximumReturnStartDelay: {
      unit: "seconds",
      safeMinimum: 5,
      modelDefault: 5,
      modelCeiling: 5,
      ownerAdjustable: false,
    },
    guardFreshness: {
      unit: "milliseconds",
      safeMinimum: 100,
      modelDefault: 100,
      modelCeiling: 100,
      ownerAdjustable: false,
    },
    movingGuardMonitoringInterval: {
      unit: "milliseconds",
      safeMinimum: 50,
      modelDefault: 50,
      modelCeiling: 50,
      ownerAdjustable: false,
    },
  },

  relations: [] as const,

  battery: {
    readMethod: "read_battery_packet",
    responseTimeValue: "batteryReadingResponseTime",
    pollingIntervalValue: "batteryPollingInterval",
    floorValue: "batteryFloor",
    validity: {
      // Battery reading is valid when: voltage is in plausible range for the
      // battery pack, and the device is not in fault/error charging state.
      // Exact packet IDs and voltage bounds: task 6.1.
      requireVoltageInRange: true,
      excludeChargingStateFault: true,
    } as Record<string, unknown>,
  },

  directionalGuards: {
    forward: {
      readMethods: [
        "bumper",
        "light_bumper",
        "wheel_drop",
        "cliff_front",
      ] as const,
      responseTimeValue: "guardReadingResponseTime",
      freshnessValue: "guardFreshness",
      monitoringIntervalValue: "movingGuardMonitoringInterval",
      // Exact packet IDs and bit masks: task 6.1.
      classification: {
        stopConditions: [
          "bumperContactLeft",
          "bumperContactRight",
          "lightBumperAboveThreshold",
          "wheelDropLeft",
          "wheelDropRight",
          "wheelDropCaster",
          "cliffFrontLeft",
          "cliffFrontRight",
          "cliffLeft",
          "cliffRight",
        ],
      } as Record<string, unknown>,
    },
    // Turning in place: a round Body sweeps no new floor, so what its light bumper sees ahead (a wall, its dock, a
    // cable) is not in its way. Bumps, wheel drops and cliffs still stop it.
    turn: {
      readMethods: [
        "bumper",
        "wheel_drop",
        "cliff_front",
      ] as const,
      responseTimeValue: "guardReadingResponseTime",
      freshnessValue: "guardFreshness",
      monitoringIntervalValue: "movingGuardMonitoringInterval",
      classification: {
        stopConditions: [
          "bumperContactLeft",
          "bumperContactRight",
          "wheelDropLeft",
          "wheelDropRight",
          "wheelDropCaster",
          "cliffFrontLeft",
          "cliffFrontRight",
          "cliffLeft",
          "cliffRight",
        ],
      } as Record<string, unknown>,
    },
    reverse: {
      readMethods: ["floor_rear"] as const,
      responseTimeValue: "guardReadingResponseTime",
      freshnessValue: "guardFreshness",
      monitoringIntervalValue: "movingGuardMonitoringInterval",
      // Exact packet IDs and bit masks: task 6.1.
      // Packets 60 (rear floor left) and 61 (rear floor right);
      // also stops if front cliff sensors fire while reversing.
      classification: {
        stopConditions: [
          "rearFloorLeft",
          "rearFloorRight",
          "cliffFrontLeft",
          "cliffFrontRight",
          "wheelDropLeft",
          "wheelDropRight",
          "wheelDropCaster",
          "cliffLeft",
          "cliffRight",
        ],
      } as Record<string, unknown>,
    },
  },

  timing: {
    idleTimeoutValue: "idleTimeout",
    sleepUnavailabilityTimeValue: "sleepUnavailabilityTime",
    maximumIdleDetectionDelayValue: "maximumIdleDetectionDelay",
    maximumReturnStartDelayValue: "maximumReturnStartDelay",
    returnDeadlineValue: "returnDeadline",
    awayFromHomeIdleWaitValues: [
      "selfReturnRetryInterval",
      "localAlertRepetitionGap",
      "batteryPollingInterval",
    ] as const,
  },

  returnRetries: {
    countValue: "selfReturnRetryCount",
    intervalValue: "selfReturnRetryInterval",
  },

  localAlertSignal: {
    patternId: "missed_return_alert",
    outputs: ["sound", "lights"] as const,
    repetitionCapValue: "localAlertRepetitionCap",
    repetitionGapValue: "localAlertRepetitionGap",
  },

  cloudDelivery: {
    initialRetryDelays: [10, 30, 60] as const,
    recurringRetryInterval: 300,
    unit: "seconds" as const,
    attemptCap: null,
  },
} satisfies object;

// Validate at module load time and throw if the fixture is invalid.
const _roomba960ValidationResult = validateMovementReturnPolicy(_ROOMBA_960_RAW);
if (!_roomba960ValidationResult.valid) {
  throw new Error(
    `ROOMBA_960_POLICY failed validation: ${_roomba960ValidationResult.reason}`,
  );
}

/**
 * The fully-specified Roomba 960 movement-and-return policy fixture.
 * Validated at module load time; a validation failure throws immediately.
 */
export const ROOMBA_960_POLICY: MovementReturnPolicy =
  _roomba960ValidationResult.policy;
