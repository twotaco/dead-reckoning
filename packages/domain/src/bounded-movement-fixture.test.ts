import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import {
  ROOMBA_960_BOUNDED_MOVEMENT_POLICY,
  buildApprovedMovementCommand,
  resolveMovementSettings,
} from "./bounded-movement.js";

// The approved command the Python agent's tests verify byte for byte. Rebuilding
// it here keeps the shared fixture honest: if TypeScript's serialization changes,
// this fails and the fixture (and the Python checks against it) must be renewed.
const fixture = JSON.parse(readFileSync(
  new URL("../../device-agent/fixtures/approved-movement-command.json", import.meta.url), "utf8")) as {
  input: Record<string, unknown>;
  approvedCommandJson: string;
  approvedCommandSha256: string;
  policy: unknown;
  settings: unknown;
};

describe("the approved movement command the board verifies", () => {
  it("is exactly what buildApprovedMovementCommand produces, with the SHA-256 of those bytes", () => {
    const resolved = resolveMovementSettings(ROOMBA_960_BOUNDED_MOVEMENT_POLICY, {}, null);
    if (!resolved.accepted) throw new Error("the defaults were rejected");
    const built = buildApprovedMovementCommand({
      ...(fixture.input as Parameters<typeof buildApprovedMovementCommand>[0]),
      policy: ROOMBA_960_BOUNDED_MOVEMENT_POLICY,
      settings: resolved.settings,
    });
    if (!built.ok) throw new Error(JSON.stringify(built.errors));
    expect(built.command.approvedCommandJson).toBe(fixture.approvedCommandJson);
    expect(built.command.approvedCommandSha256).toBe(fixture.approvedCommandSha256);
    expect(createHash("sha256").update(Buffer.from(fixture.approvedCommandJson, "utf8")).digest("hex"))
      .toBe(fixture.approvedCommandSha256);
    expect(fixture.policy).toEqual(ROOMBA_960_BOUNDED_MOVEMENT_POLICY);
    expect(fixture.settings).toEqual(resolved.settings);
  });
});
