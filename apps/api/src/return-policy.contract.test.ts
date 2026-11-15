import { readFileSync } from "node:fs";

import { ROOMBA_960_POLICY } from "@dead-reckoning/domain";
import { describe, expect, it } from "vitest";

import { parseControllerReturnStatus, returnPolicyView } from "./return-policy.js";

// Written by the device agent's own reporter in test_safe_return_home_slice.py, after a missed return.
const golden = JSON.parse(readFileSync(
  new URL("../../../packages/device-agent/fixtures/return-status-alerted.json", import.meta.url), "utf8")) as unknown;

describe("the board's status report, as the real agent writes it", () => {
  it("passes the API's closed parser unchanged", () => {
    const parsed = parseControllerReturnStatus(golden, ROOMBA_960_POLICY);
    const body = golden as { appliedRevision: number; status: Record<string, unknown> };
    expect(parsed.appliedRevision).toBe(body.appliedRevision);
    expect(parsed.status.alert).toMatchObject({ reason: "return_deadline_reached", cloudDeliveryStatus: "acknowledged" });
    expect(parsed.status.movement).toMatchObject({ phase: "alerted", returnKind: "self_returning" });
    expect(parsed.status.values.map((value) => value.name)).toEqual(["batteryFloor", "idleTimeout", "returnDeadline"]);
    expect(parsed.status.validation.state).toBe("passed");
  });

  it("projects into the owner's view with the reported values in force", () => {
    const parsed = parseControllerReturnStatus(golden, ROOMBA_960_POLICY);
    const view = returnPolicyView({
      providerId: "p", modelSlug: "irobot-roomba-960", requestRevision: 1, requestedSettings: { returnDeadline: 120 },
      requestedAt: "2027-01-15T08:00:00.000Z", reportedRevision: parsed.appliedRevision, reportedStatus: parsed.status,
      reportedAt: parsed.status.reportedAt,
    });
    expect(view.pending).toBe(false);
    expect(view.settings.find((setting) => setting.name === "returnDeadline")).toMatchObject({ activeValue: 120, requestedValue: 120 });
    expect(view.status?.alert?.alertId).toBe("return-alert:SESSION");
  });
});
