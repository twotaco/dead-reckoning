import { ROOMBA_960_BOUNDED_MOVEMENT_POLICY } from "@dead-reckoning/domain";
import { describe, expect, it } from "vitest";

import { stepRules } from "./movement-loop-view.js";

const ACTIVE = new Map([
  ["speed", 150], ["stepCount", 5], ["forwardDistance", 500], ["reverseDistance", 200], ["aggregateDistance", 2000],
  ["turnHeadingChange", 180], ["plannedMovementTime", 30],
]);

describe("A Body's step rules", () => {
  it("come from its movement policy and the owner's active settings, with each direction's own largest step", () => {
    const rules = stepRules(ROOMBA_960_BOUNDED_MOVEMENT_POLICY, ACTIVE);
    expect(rules).not.toBeNull();
    expect(rules!.straight).toMatchObject({ unit: "mm", max: 500, most: { forward: 500, reverse: 200 } });
    expect(rules!.straight!.directions).toEqual(expect.arrayContaining(["forward", "reverse"]));
    expect(rules!.turn).toMatchObject({ unit: "degrees", max: 180 });
    expect(rules!.turn).not.toHaveProperty("most");
    expect(rules!.speed).toMatchObject({ unit: "mm/s", max: 150 });
    expect(rules!.most).toBe(5);
    // Each minimum is the policy's Safe Minimum.
    expect(rules!.straight!.min).toBe(ROOMBA_960_BOUNDED_MOVEMENT_POLICY.values.forwardDistance!.safeMinimum);
  });

  it("are left out when a setting the steps need is missing", () => {
    const missing = new Map(ACTIVE);
    missing.delete("reverseDistance");
    expect(stepRules(ROOMBA_960_BOUNDED_MOVEMENT_POLICY, missing)).toBeNull();
  });
});
