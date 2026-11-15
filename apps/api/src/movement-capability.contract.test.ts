import { readFileSync } from "node:fs";

import { ROOMBA_960_BOUNDED_MOVEMENT_POLICY } from "@dead-reckoning/domain";
import { describe, expect, it } from "vitest";

import { parseControllerMovementStatus } from "./movement-capability.js";

// Written by the device agent's own reporter in test_bounded_movement_sync.py, after a validated sequence.
const golden = JSON.parse(readFileSync(
  new URL("../../../packages/device-agent/fixtures/movement-status-report.json", import.meta.url), "utf8")) as Record<string, unknown>;

describe("the board's bounded movement report, as the real agent writes it", () => {
  it("passes the API's closed parser with its revision, key, validation and execution intact", () => {
    const parsed = parseControllerMovementStatus(golden, ROOMBA_960_BOUNDED_MOVEMENT_POLICY);
    expect(parsed.appliedRevision).toBe(golden.appliedRevision);
    expect(parsed.readiness).toBe("available");
    expect(parsed.registryRevision).toBe(ROOMBA_960_BOUNDED_MOVEMENT_POLICY.registryRevision);
    expect(parsed.validationKey).toBe(golden.validationKey);
    expect(parsed.compatibleReturnCapabilityId).toBe("drive_direct_return");
    expect(parsed.validation).toMatchObject({ result: "passed", semanticKey: golden.validationKey, limitations: null });
    expect(parsed.status).toMatchObject({
      readinessFailures: [],
      execution: { movementSessionId: "session-1", state: "ended", activeStep: 2, stopState: "stopped",
        terminalReason: "complete", returnState: "return_in_progress" },
    });
  });
});
