import { ROOMBA_960_POLICY } from "@dead-reckoning/domain";
import type { ReturnPolicyState } from "@dead-reckoning/postgres";
import { describe, expect, it } from "vitest";

import {
  controllerReturnConfiguration,
  parseControllerReturnStatus,
  parseOwnerReturnRequest,
  returnPolicyFor,
  returnPolicyView,
} from "./return-policy.js";

const POLICY = ROOMBA_960_POLICY;

const goodStatus = () => ({
  policyState: "ready",
  policyFailure: null,
  validation: { state: "passed", checkedAt: "2026-11-15T10:00:00.000Z", limitations: [] },
  values: [{ name: "idleTimeout", unit: "seconds", safeMinimum: 10, modelDefault: 60, modelCeiling: 120, activeValue: 90 }],
  movement: {
    movementSessionId: "5f0c1a2e-0000-4000-8000-000000000001", phase: "return_in_progress", returnKind: "route_based",
    returnReason: "complete", homeStatus: "away", absoluteReturnDeadline: "2026-11-15T10:05:00.000Z",
  },
  alert: null,
  reportedAt: "2026-11-15T10:00:01.000Z",
});

const state = (over: Partial<ReturnPolicyState> = {}): ReturnPolicyState => ({
  providerId: "p", modelSlug: "irobot-roomba-960", requestRevision: 0, requestedSettings: {}, requestedAt: null,
  reportedRevision: null, reportedStatus: null, reportedAt: null, ...over,
});

describe("owner return requests", () => {
  it("accepts only owner-adjustable values in their unit and range", () => {
    expect(parseOwnerReturnRequest({ requestId: "r1", settings: { idleTimeout: { value: 120, unit: "seconds" } } }, POLICY))
      .toEqual({ requestId: "r1", selected: { idleTimeout: 120 } });
    expect(parseOwnerReturnRequest({ requestId: "r2", settings: { batteryFloor: { value: 20, unit: "percent" } } }, POLICY).selected)
      .toEqual({ batteryFloor: 20 });
  });

  it("refuses values outside the registry range, in another unit, or not finite", () => {
    for (const settings of [
      { idleTimeout: { value: 181, unit: "seconds" } },
      { idleTimeout: { value: 9, unit: "seconds" } },
      { returnDeadline: { value: 119, unit: "seconds" } },
      { idleTimeout: { value: 60_000, unit: "milliseconds" } },
      { idleTimeout: { value: Number.NaN, unit: "seconds" } },
      { idleTimeout: { value: "60", unit: "seconds" } },
    ]) {
      expect(() => parseOwnerReturnRequest({ requestId: "r", settings }, POLICY), JSON.stringify(settings)).toThrow();
    }
  });

  it("refuses fixed values and anything that would disable, override, or bypass return", () => {
    expect(() => parseOwnerReturnRequest({ requestId: "r", settings: { selfReturnRetryCount: { value: 3, unit: "retries" } } }, POLICY))
      .toThrow(/not a return setting an owner can choose/u);
    for (const extra of [{ disabled: true }, { override: true }, { bypass: true }, { enabled: false }]) {
      expect(() => parseOwnerReturnRequest({ requestId: "r", settings: {}, ...extra }, POLICY)).toThrow(/doesn't accept/u);
    }
    expect(() => parseOwnerReturnRequest({ requestId: "r", settings: { idleTimeout: { value: 60, unit: "seconds", force: true } } }, POLICY))
      .toThrow(/doesn't accept/u);
  });

  it("refuses bad request IDs and oversized bodies", () => {
    expect(() => parseOwnerReturnRequest({ requestId: "has space", settings: {} }, POLICY)).toThrow();
    expect(() => parseOwnerReturnRequest({ requestId: "x".repeat(65), settings: {} }, POLICY)).toThrow();
    expect(() => parseOwnerReturnRequest({ requestId: "r", settings: { [`k${"x".repeat(3000)}`]: {} } }, POLICY)).toThrow(/too large/u);
  });
});

describe("board status reports", () => {
  it("accepts a closed, bounded status and takes the bounds from the registry", () => {
    const status = goodStatus();
    status.values[0]!.modelCeiling = 9999; // a board can't widen what the owner is shown
    const parsed = parseControllerReturnStatus({ appliedRevision: 2, status }, POLICY);
    expect(parsed.appliedRevision).toBe(2);
    expect(parsed.status.values[0]).toEqual({ name: "idleTimeout", unit: "seconds", safeMinimum: 10, modelDefault: 120,
      modelCeiling: 180, activeValue: 90 });
  });

  it("refuses unknown fields at every level, so no local detail rides along", () => {
    const cases: Array<(s: ReturnType<typeof goodStatus>) => unknown> = [
      (s) => ({ appliedRevision: 0, status: s, configPath: "/home/pi/.animates/config.json" }),
      (s) => ({ appliedRevision: 0, status: { ...s, token: "secret" } }),
      (s) => ({ appliedRevision: 0, status: { ...s, movement: { ...s.movement, encoderLeft: 1234 } } }),
      (s) => ({ appliedRevision: 0, status: { ...s, values: [{ ...s.values[0], pose: [1, 2] }] } }),
      (s) => ({ appliedRevision: 0, status: { ...s, validation: { ...s.validation, rawReadings: [] } } }),
    ];
    for (const make of cases) expect(() => parseControllerReturnStatus(make(goodStatus()), POLICY)).toThrow(/doesn't accept/u);
  });

  it("refuses values that aren't the registry's, out of range, or repeated", () => {
    const bad = [
      { name: "warpFactor", unit: "seconds", safeMinimum: 0, modelDefault: 0, modelCeiling: 0, activeValue: 0 },
      { name: "idleTimeout", unit: "seconds", safeMinimum: 10, modelDefault: 60, modelCeiling: 120, activeValue: 500 },
      { name: "idleTimeout", unit: "minutes", safeMinimum: 10, modelDefault: 60, modelCeiling: 120, activeValue: 1 },
    ];
    for (const value of bad) {
      expect(() => parseControllerReturnStatus({ appliedRevision: 0, status: { ...goodStatus(), values: [value] } }, POLICY)).toThrow();
    }
    const twice = { ...goodStatus(), values: [goodStatus().values[0], goodStatus().values[0]] };
    expect(() => parseControllerReturnStatus({ appliedRevision: 0, status: twice }, POLICY)).toThrow();
  });

  it("checks phases, alert identity, and times", () => {
    const s = goodStatus();
    expect(() => parseControllerReturnStatus({ appliedRevision: 0, status: { ...s, movement: { ...s.movement, phase: "teleported" } } }, POLICY)).toThrow();
    expect(() => parseControllerReturnStatus({ appliedRevision: -1, status: s }, POLICY)).toThrow();
    expect(() => parseControllerReturnStatus({ appliedRevision: 0, status: { ...s, reportedAt: "yesterday" } }, POLICY)).toThrow();
    const alert = { alertId: "return-alert:abc", reason: "return_deadline_reached", absoluteReturnDeadline: "2026-11-15T10:05:00Z",
      homeStatus: "unconfirmed", localSignalStatus: "3 of 3", cloudDeliveryStatus: "pending" };
    expect(parseControllerReturnStatus({ appliedRevision: 0, status: { ...s, alert } }, POLICY).status.alert?.alertId).toBe("return-alert:abc");
    expect(() => parseControllerReturnStatus({ appliedRevision: 0, status: { ...s, alert: { ...alert, alertId: "other:abc" } } }, POLICY)).toThrow();
  });
});

describe("views", () => {
  it("shows owner-adjustable ranges with the reported value and a pending request beside it", () => {
    const status = parseControllerReturnStatus({ appliedRevision: 1, status: goodStatus() }, POLICY).status;
    const view = returnPolicyView(state({ requestRevision: 2, requestedSettings: { idleTimeout: 120 }, reportedRevision: 1,
      reportedStatus: status }));
    expect(view.pending).toBe(true);
    expect(view.settings.map((x) => x.name).sort()).toEqual(["batteryFloor", "idleTimeout", "returnDeadline"]);
    expect(view.settings.find((x) => x.name === "idleTimeout")).toMatchObject({ activeValue: 90, pendingValue: 120, unit: "seconds" });
    expect(view.status?.movement?.phase).toBe("return_in_progress");
  });

  it("isn't pending once the board reports the requested revision, and shows nothing it wasn't told", () => {
    const view = returnPolicyView(state({ requestRevision: 1, reportedRevision: 1 }));
    expect(view.pending).toBe(false);
    expect(view.status).toBeNull();
    expect(view.settings.every((x) => x.activeValue === null)).toBe(true);
  });

  it("gives a board the registry entry and the owner's choices only", () => {
    const config = controllerReturnConfiguration(state({ requestRevision: 3, requestedSettings: { batteryFloor: 40 } }));
    expect(config).toEqual({ supported: true, revision: 3, policy: POLICY, ownerSettings: { batteryFloor: 40 } });
    expect(returnPolicyFor("some-other-model")).toBeNull();
    expect(controllerReturnConfiguration(state({ modelSlug: "some-other-model" })).supported).toBe(false);
  });
});
