import { describe, expect, it } from "vitest";
import {
  ROOMBA_960_POLICY,
  validateMovementReturnPolicy,
  type MovementReturnPolicy,
} from "./movement-return-policy.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Build a minimal valid policy that passes all checks. */
function minimalValidPolicy(): Record<string, unknown> {
  return {
    schemaVersion: 1,
    deviceModelId: "test_device",
    movementMethods: ["drive"],
    returnMethods: [
      {
        id: "return_home",
        kind: "self_returning",
        compatibleMovementMethods: ["drive"],
      },
    ],
    homeContact: { method: "dock_sensor", validity: {} },
    values: {
      sleepUnavailabilityTime: {
        unit: "seconds",
        safeMinimum: 300,
        modelDefault: 300,
        modelCeiling: 300,
        ownerAdjustable: false,
      },
      idleTimeout: {
        unit: "seconds",
        safeMinimum: 10,
        modelDefault: 60,
        modelCeiling: 120,
        ownerAdjustable: true,
      },
      maxIdleDelay: {
        unit: "seconds",
        safeMinimum: 5,
        modelDefault: 5,
        modelCeiling: 5,
        ownerAdjustable: false,
      },
      maxReturnDelay: {
        unit: "seconds",
        safeMinimum: 5,
        modelDefault: 5,
        modelCeiling: 5,
        ownerAdjustable: false,
      },
      returnDeadline: {
        unit: "seconds",
        safeMinimum: 120,
        modelDefault: 300,
        modelCeiling: 300,
        ownerAdjustable: true,
      },
      batteryFloor: {
        unit: "percent",
        safeMinimum: 20,
        modelDefault: 30,
        modelCeiling: 80,
        ownerAdjustable: true,
      },
      batteryResponseTime: {
        unit: "milliseconds",
        safeMinimum: 500,
        modelDefault: 500,
        modelCeiling: 500,
        ownerAdjustable: false,
      },
      batteryPollInterval: {
        unit: "seconds",
        safeMinimum: 10,
        modelDefault: 10,
        modelCeiling: 10,
        ownerAdjustable: false,
      },
      guardResponseTime: {
        unit: "milliseconds",
        safeMinimum: 50,
        modelDefault: 50,
        modelCeiling: 50,
        ownerAdjustable: false,
      },
      guardFreshness: {
        unit: "milliseconds",
        safeMinimum: 100,
        modelDefault: 100,
        modelCeiling: 100,
        ownerAdjustable: false,
      },
      guardMonitorInterval: {
        unit: "milliseconds",
        safeMinimum: 50,
        modelDefault: 50,
        modelCeiling: 50,
        ownerAdjustable: false,
      },
      retryCount: {
        unit: "retries",
        safeMinimum: 3,
        modelDefault: 3,
        modelCeiling: 3,
        ownerAdjustable: false,
      },
      retryInterval: {
        unit: "seconds",
        safeMinimum: 30,
        modelDefault: 30,
        modelCeiling: 30,
        ownerAdjustable: false,
      },
      alertCap: {
        unit: "repetitions",
        safeMinimum: 3,
        modelDefault: 3,
        modelCeiling: 3,
        ownerAdjustable: false,
      },
      alertGap: {
        unit: "seconds",
        safeMinimum: 20,
        modelDefault: 20,
        modelCeiling: 20,
        ownerAdjustable: false,
      },
    },
    relations: [],
    battery: {
      readMethod: "read_battery",
      responseTimeValue: "batteryResponseTime",
      pollingIntervalValue: "batteryPollInterval",
      floorValue: "batteryFloor",
      validity: {},
    },
    directionalGuards: {
      forward: {
        readMethods: ["bumper"],
        responseTimeValue: "guardResponseTime",
        freshnessValue: "guardFreshness",
        monitoringIntervalValue: "guardMonitorInterval",
        classification: {},
      },
    },
    timing: {
      idleTimeoutValue: "idleTimeout",
      sleepUnavailabilityTimeValue: "sleepUnavailabilityTime",
      maximumIdleDetectionDelayValue: "maxIdleDelay",
      maximumReturnStartDelayValue: "maxReturnDelay",
      returnDeadlineValue: "returnDeadline",
      awayFromHomeIdleWaitValues: ["retryInterval"],
    },
    returnRetries: {
      countValue: "retryCount",
      intervalValue: "retryInterval",
    },
    localAlertSignal: {
      patternId: "alert_pattern",
      outputs: ["sound"],
      repetitionCapValue: "alertCap",
      repetitionGapValue: "alertGap",
    },
    cloudDelivery: {
      initialRetryDelays: [10, 30, 60],
      recurringRetryInterval: 300,
      unit: "seconds",
      attemptCap: null,
    },
  };
}

/** Deep clone using JSON round-trip. */
function clone(o: Record<string, unknown>): Record<string, unknown> {
  return JSON.parse(JSON.stringify(o)) as Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("ROOMBA_960_POLICY", () => {
  it("passes validation", () => {
    const result = validateMovementReturnPolicy(ROOMBA_960_POLICY);
    expect(result.valid).toBe(true);
  });

  it("is typed as MovementReturnPolicy", () => {
    // Type assertion: if the type is wrong this won't compile.
    const typed: MovementReturnPolicy = ROOMBA_960_POLICY;
    expect(typed.schemaVersion).toBe(1);
  });

  it("has deviceModelId roomba-960", () => {
    expect(ROOMBA_960_POLICY.deviceModelId).toBe("roomba-960");
  });

  it("satisfies 180 + 5 + 5 = 190 < 300 aggregate timing bound", () => {
    // idleTimeout.modelCeiling = 180s (raised from 120 on 2026-11-24: a Mate's next move takes two model calls)
    // maximumIdleDetectionDelay.safeMinimum = 5s
    // maximumReturnStartDelay.safeMinimum = 5s
    // sleepUnavailabilityTime.safeMinimum = 300s
    const values = ROOMBA_960_POLICY.values;
    const it = values["idleTimeout"]!.modelCeiling; // 180
    const midd = values["maximumIdleDetectionDelay"]!.safeMinimum; // 5
    const mrsd = values["maximumReturnStartDelay"]!.safeMinimum; // 5
    const sut = values["sleepUnavailabilityTime"]!.safeMinimum; // 300
    expect(it + midd + mrsd).toBe(190);
    expect(it + midd + mrsd).toBeLessThan(sut);
  });

  it("selfReturnRetryInterval (30s) is strictly less than 300s", () => {
    const v = ROOMBA_960_POLICY.values["selfReturnRetryInterval"]!;
    expect(v.modelCeiling).toBe(30);
    expect(v.modelCeiling).toBeLessThan(
      ROOMBA_960_POLICY.values["sleepUnavailabilityTime"]!.safeMinimum,
    );
  });

  it("cloudDelivery recurring interval of 300s is accepted (not a physical wait)", () => {
    // The 300s recurring cloud interval should NOT cause rejection.
    const result = validateMovementReturnPolicy(ROOMBA_960_POLICY);
    expect(result.valid).toBe(true);
  });
});

describe("validateMovementReturnPolicy", () => {
  it("accepts a minimal valid policy", () => {
    const result = validateMovementReturnPolicy(minimalValidPolicy());
    expect(result.valid).toBe(true);
  });

  it("rejects non-object input", () => {
    const result = validateMovementReturnPolicy("not an object");
    expect(result.valid).toBe(false);
  });

  it("rejects null", () => {
    const result = validateMovementReturnPolicy(null);
    expect(result.valid).toBe(false);
  });

  it("rejects schemaVersion !== 1", () => {
    const p = clone(minimalValidPolicy());
    p.schemaVersion = 2;
    const result = validateMovementReturnPolicy(p);
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.reason).toMatch(/schemaVersion/i);
  });

  it("rejects when movementMethods is empty", () => {
    const p = clone(minimalValidPolicy());
    p.movementMethods = [];
    const result = validateMovementReturnPolicy(p);
    expect(result.valid).toBe(false);
  });

  it("rejects when returnMethods is empty", () => {
    const p = clone(minimalValidPolicy());
    p.returnMethods = [];
    const result = validateMovementReturnPolicy(p);
    expect(result.valid).toBe(false);
  });

  it("rejects when directionalGuards is empty", () => {
    const p = clone(minimalValidPolicy());
    p.directionalGuards = {};
    const result = validateMovementReturnPolicy(p);
    expect(result.valid).toBe(false);
  });

  it("rejects returnMethod with unknown kind", () => {
    const p = clone(minimalValidPolicy());
    (p.returnMethods as unknown[])[0] = {
      id: "bad",
      kind: "teleport",
      compatibleMovementMethods: ["drive"],
    };
    const result = validateMovementReturnPolicy(p);
    expect(result.valid).toBe(false);
  });

  it("rejects when homeContact.method is missing", () => {
    const p = clone(minimalValidPolicy());
    (p.homeContact as Record<string, unknown>).method = "";
    const result = validateMovementReturnPolicy(p);
    expect(result.valid).toBe(false);
  });

  it("rejects when battery references an unknown value name", () => {
    const p = clone(minimalValidPolicy());
    (p.battery as Record<string, unknown>).floorValue = "nonexistent";
    const result = validateMovementReturnPolicy(p);
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.reason).toMatch(/nonexistent/);
  });

  it("rejects when directionalGuard references an unknown value name", () => {
    const p = clone(minimalValidPolicy());
    ((p.directionalGuards as Record<string, unknown>).forward as Record<string, unknown>).freshnessValue =
      "nonexistent";
    const result = validateMovementReturnPolicy(p);
    expect(result.valid).toBe(false);
  });

  it("rejects when timing references an unknown value name", () => {
    const p = clone(minimalValidPolicy());
    (p.timing as Record<string, unknown>).idleTimeoutValue = "nonexistent";
    const result = validateMovementReturnPolicy(p);
    expect(result.valid).toBe(false);
  });

  it("rejects when returnRetries.intervalValue is not in awayFromHomeIdleWaitValues", () => {
    const p = clone(minimalValidPolicy());
    (p.returnRetries as Record<string, unknown>).intervalValue = "batteryFloor";
    const result = validateMovementReturnPolicy(p);
    expect(result.valid).toBe(false);
  });

  it("rejects non-finite safeMinimum", () => {
    const p = clone(minimalValidPolicy());
    ((p.values as Record<string, unknown>).idleTimeout as Record<string, unknown>).safeMinimum =
      Infinity;
    const result = validateMovementReturnPolicy(p);
    expect(result.valid).toBe(false);
  });

  it("rejects safeMinimum > modelDefault", () => {
    const p = clone(minimalValidPolicy());
    ((p.values as Record<string, unknown>).idleTimeout as Record<string, unknown>).safeMinimum =
      200;
    ((p.values as Record<string, unknown>).idleTimeout as Record<string, unknown>).modelDefault =
      100;
    ((p.values as Record<string, unknown>).idleTimeout as Record<string, unknown>).modelCeiling =
      200;
    const result = validateMovementReturnPolicy(p);
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.reason).toMatch(/safeMinimum/);
  });

  it("rejects when idleTimeout ceiling + 5 + 5 >= 300 (equals 300 is rejected)", () => {
    // 290 + 5 + 5 = 300 — not strictly less than 300 → reject
    const p = clone(minimalValidPolicy());
    ((p.values as Record<string, unknown>).idleTimeout as Record<string, unknown>).modelCeiling =
      290;
    const result = validateMovementReturnPolicy(p);
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.reason).toMatch(/timing bound/i);
  });

  it("accepts when idleTimeout ceiling + 5 + 5 = 289 < 300 (just below limit)", () => {
    const p = clone(minimalValidPolicy());
    ((p.values as Record<string, unknown>).idleTimeout as Record<string, unknown>).modelCeiling =
      289;
    // safeMinimum and modelDefault must still be <= modelCeiling
    ((p.values as Record<string, unknown>).idleTimeout as Record<string, unknown>).safeMinimum =
      10;
    ((p.values as Record<string, unknown>).idleTimeout as Record<string, unknown>).modelDefault =
      60;
    const result = validateMovementReturnPolicy(p);
    expect(result.valid).toBe(true);
  });

  it("rejects when an away-from-home idle wait ceiling >= 300s", () => {
    // Set retryInterval ceiling to 300s — should fail
    const p = clone(minimalValidPolicy());
    ((p.values as Record<string, unknown>).retryInterval as Record<string, unknown>).modelCeiling =
      300;
    // safeMinimum and modelDefault must remain <= 300
    const result = validateMovementReturnPolicy(p);
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.reason).toMatch(/retryInterval/);
  });

  it("rejects when cloudDelivery.initialRetryDelays does not have exactly 3 items", () => {
    const p = clone(minimalValidPolicy());
    (p.cloudDelivery as Record<string, unknown>).initialRetryDelays = [10, 30];
    const result = validateMovementReturnPolicy(p);
    expect(result.valid).toBe(false);
  });

  it("rejects when cloudDelivery.recurringRetryInterval is non-finite", () => {
    const p = clone(minimalValidPolicy());
    (p.cloudDelivery as Record<string, unknown>).recurringRetryInterval = NaN;
    const result = validateMovementReturnPolicy(p);
    expect(result.valid).toBe(false);
  });

  it("rejects when cloudDelivery.attemptCap is not null", () => {
    const p = clone(minimalValidPolicy());
    (p.cloudDelivery as Record<string, unknown>).attemptCap = 5;
    const result = validateMovementReturnPolicy(p);
    expect(result.valid).toBe(false);
  });

  it("does NOT reject cloudDelivery recurring interval of 300s (exempt from physical-wait check)", () => {
    // Build a minimal policy with recurringRetryInterval = 300s — should pass
    const p = clone(minimalValidPolicy());
    (p.cloudDelivery as Record<string, unknown>).recurringRetryInterval = 300;
    const result = validateMovementReturnPolicy(p);
    expect(result.valid).toBe(true);
  });

  it("rejects a missing required top-level field (battery)", () => {
    const p = clone(minimalValidPolicy());
    delete p.battery;
    const result = validateMovementReturnPolicy(p);
    expect(result.valid).toBe(false);
  });

  it("rejects a missing required top-level field (timing)", () => {
    const p = clone(minimalValidPolicy());
    delete p.timing;
    const result = validateMovementReturnPolicy(p);
    expect(result.valid).toBe(false);
  });

  it("rejects a missing required top-level field (cloudDelivery)", () => {
    const p = clone(minimalValidPolicy());
    delete p.cloudDelivery;
    const result = validateMovementReturnPolicy(p);
    expect(result.valid).toBe(false);
  });
});
