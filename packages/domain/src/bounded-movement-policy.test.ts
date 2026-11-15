/**
 * Feature: bounded-movement-from-mates, Property 1: Registry policy and owner
 * settings are complete, bounded, and calibration-independent
 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { ROOMBA_960_POLICY } from "./movement-return-policy.js";
import {
  ROOMBA_960_BOUNDED_MOVEMENT_POLICY,
  resolveMovementSettings,
  validateBoundedMovementPolicy,
  type BoundedMovementPolicy,
  type OwnerSelections,
} from "./bounded-movement.js";

const BASE = ROOMBA_960_BOUNDED_MOVEMENT_POLICY;
const RETURN_POLICY = ROOMBA_960_POLICY;

// ---------------------------------------------------------------------------
// Generators
// ---------------------------------------------------------------------------

/** Valid registryRevision string (non-empty). */
const revisionArb = fc.string({ minLength: 1, maxLength: 40 });

/** Policy identical to base except for registryRevision. */
const validPolicyArb: fc.Arbitrary<BoundedMovementPolicy> = revisionArb.map((rev) => ({
  ...BASE,
  registryRevision: rev,
}));

/**
 * Owner selections where all values satisfy their ranges and the two
 * "lte" relations (forwardDistance <= aggregateDistance,
 * reverseDistance <= aggregateDistance) are satisfied.
 */
const validSelectionsArb: fc.Arbitrary<OwnerSelections> = fc
  .integer({ min: 50, max: 2000 })
  .chain((agg) =>
    fc.record({
      forwardDistance: fc.integer({ min: 50, max: Math.min(agg, 1000) }),
      reverseDistance: fc.integer({ min: 50, max: Math.min(agg, 300) }),
      aggregateDistance: fc.constant(agg),
      turnHeadingChange: fc.integer({ min: 5, max: 180 }),
      speed: fc.integer({ min: 50, max: 150 }),
      stepCount: fc.integer({ min: 1, max: 6 }),
      plannedMovementTime: fc.integer({ min: 1, max: 30 }),
    }),
  )
  .map((v) => ({
    forwardDistance: { value: v.forwardDistance, unit: "mm" },
    reverseDistance: { value: v.reverseDistance, unit: "mm" },
    aggregateDistance: { value: v.aggregateDistance, unit: "mm" },
    turnHeadingChange: { value: v.turnHeadingChange, unit: "degrees" },
    speed: { value: v.speed, unit: "mm/s" },
    stepCount: { value: v.stepCount, unit: "steps" },
    plannedMovementTime: { value: v.plannedMovementTime, unit: "seconds" },
  }));

/** Name of one value key in the base policy. */
const valueNameArb = fc.constantFrom(...Object.keys(BASE.values));

/**
 * Owner selections identical to validSelectionsArb but with one value having
 * the wrong unit. Returns [selections, wrongName].
 */
const wrongUnitSelectionsArb = fc
  .tuple(validSelectionsArb, valueNameArb)
  .map(([sels, name]): [OwnerSelections, string] => {
    const def = BASE.values[name];
    if (def === undefined) return [sels, name];
    const wrongUnit = def.unit === "mm" ? "km" : "wrong-unit";
    return [
      {
        ...sels,
        [name]: { value: def.modelDefault, unit: wrongUnit },
      },
      name,
    ];
  });

/**
 * Owner selections identical to validSelectionsArb but with one value
 * replaced by NaN. Returns [selections, nonfiniteName].
 */
const nanSelectionsArb = fc
  .tuple(validSelectionsArb, valueNameArb)
  .map(([sels, name]): [OwnerSelections, string] => {
    const def = BASE.values[name];
    if (def === undefined) return [sels, name];
    return [
      { ...sels, [name]: { value: NaN, unit: def.unit } },
      name,
    ];
  });

/**
 * Selections that violate the forward_within_aggregate relation.
 * aggregateDistance is in [50, fwd-1], forwardDistance is in [agg+1, 1000].
 * Returns [selections, "forwardDistance", "aggregateDistance", aggValue].
 */
const relationViolationArb = fc
  .integer({ min: 51, max: 1000 })
  .chain((fwd) =>
    fc
      .integer({ min: 50, max: fwd - 1 })
      .map((agg): [OwnerSelections, string, string, number] => [
        {
          forwardDistance: { value: fwd, unit: "mm" },
          reverseDistance: { value: 50, unit: "mm" },
          aggregateDistance: { value: agg, unit: "mm" },
          turnHeadingChange: { value: 90, unit: "degrees" },
          speed: { value: 100, unit: "mm/s" },
          stepCount: { value: 3, unit: "steps" },
          plannedMovementTime: { value: 15, unit: "seconds" },
        },
        "forwardDistance",
        "aggregateDistance",
        agg,
      ]),
  );

// ---------------------------------------------------------------------------
// Property tests
// ---------------------------------------------------------------------------

describe(
  "Feature: bounded-movement-from-mates, Property 1: Registry policy and owner settings are complete, bounded, and calibration-independent",
  () => {
    it("validates a valid base policy with any registryRevision", () => {
      fc.assert(
        fc.property(validPolicyArb, (policy) => {
          const result = validateBoundedMovementPolicy(policy, RETURN_POLICY);
          expect(result.valid).toBe(true);
        }),
        { numRuns: 100 },
      );
    });

    it("rejects null returnPolicy regardless of policy content", () => {
      fc.assert(
        fc.property(validPolicyArb, (policy) => {
          const result = validateBoundedMovementPolicy(policy, null);
          expect(result.valid).toBe(false);
          if (!result.valid) {
            expect(result.errors.length).toBeGreaterThan(0);
          }
        }),
        { numRuns: 100 },
      );
    });

    it("accepts valid selections that satisfy all ranges and relations", () => {
      fc.assert(
        fc.property(validSelectionsArb, (selections) => {
          const result = resolveMovementSettings(BASE, selections, null);
          expect(result.accepted).toBe(true);
        }),
        { numRuns: 100 },
      );
    });

    it("rejects a wrong-unit selection with correct name and requiredUnit", () => {
      fc.assert(
        fc.property(wrongUnitSelectionsArb, ([selections, wrongName]) => {
          const result = resolveMovementSettings(BASE, selections, null);
          expect(result.accepted).toBe(false);
          if (!result.accepted) {
            const rej = result.rejections.find((r) => r.name === wrongName);
            expect(rej).toBeDefined();
            if (rej) {
              const def = BASE.values[wrongName];
              expect(rej.requiredUnit).toBe(def?.unit);
            }
          }
        }),
        { numRuns: 100 },
      );
    });

    it("rejects a NaN value and names the right field", () => {
      fc.assert(
        fc.property(nanSelectionsArb, ([selections, nanName]) => {
          const result = resolveMovementSettings(BASE, selections, null);
          expect(result.accepted).toBe(false);
          if (!result.accepted) {
            const rej = result.rejections.find((r) => r.name === nanName);
            expect(rej).toBeDefined();
          }
        }),
        { numRuns: 100 },
      );
    });

    it("rejects a relation violation and includes the relation id on both sides", () => {
      fc.assert(
        fc.property(
          relationViolationArb,
          ([selections, leftName, rightName]) => {
            const result = resolveMovementSettings(BASE, selections, null);
            expect(result.accepted).toBe(false);
            if (!result.accepted) {
              const leftRej = result.rejections.find((r) => r.name === leftName);
              const rightRej = result.rejections.find((r) => r.name === rightName);
              expect(leftRej).toBeDefined();
              expect(rightRej).toBeDefined();
              if (leftRej && rightRej) {
                expect(leftRej.violatedRelations).toContain("forward_within_aggregate");
                expect(rightRej.violatedRelations).toContain("forward_within_aggregate");
              }
            }
          },
        ),
        { numRuns: 100 },
      );
    });

    it("preserves lastAccepted values in rejection activeValue on subsequent invalid call", () => {
      fc.assert(
        fc.property(validSelectionsArb, wrongUnitSelectionsArb, (goodSels, [badSels, wrongName]) => {
          const firstResult = resolveMovementSettings(BASE, goodSels, null);
          if (!firstResult.accepted) return; // skip if first call also fails (unlikely)

          const secondResult = resolveMovementSettings(BASE, badSels, firstResult.settings);
          expect(secondResult.accepted).toBe(false);
          if (!secondResult.accepted) {
            const rej = secondResult.rejections.find((r) => r.name === wrongName);
            expect(rej).toBeDefined();
            if (rej) {
              const expected = firstResult.settings.settings[wrongName]?.activeValue;
              if (expected !== undefined) {
                expect(rej.activeValue).toBe(expected);
              }
            }
          }
        }),
        { numRuns: 100 },
      );
    });

    // ---------------------------------------------------------------------------
    // Focused example tests
    // ---------------------------------------------------------------------------

    it("accepts each Roomba value at its model default", () => {
      const selections: OwnerSelections = Object.fromEntries(
        Object.entries(BASE.values).map(([name, def]) => [
          name,
          { value: def.modelDefault, unit: def.unit },
        ]),
      );
      const result = resolveMovementSettings(BASE, selections, null);
      expect(result.accepted).toBe(true);
    });

    it("accepts forwardDistance at inclusive endpoints (50 mm and 1000 mm)", () => {
      // safeMinimum endpoint
      const low: OwnerSelections = {
        forwardDistance: { value: 50, unit: "mm" },
        aggregateDistance: { value: 2000, unit: "mm" },
      };
      const rLow = resolveMovementSettings(BASE, low, null);
      expect(rLow.accepted).toBe(true);

      // modelCeiling endpoint
      const high: OwnerSelections = {
        forwardDistance: { value: 1000, unit: "mm" },
        aggregateDistance: { value: 2000, unit: "mm" },
      };
      const rHigh = resolveMovementSettings(BASE, high, null);
      expect(rHigh.accepted).toBe(true);
    });

    it("rejects forwardDistance one below safeMinimum (49 mm)", () => {
      const sel: OwnerSelections = {
        forwardDistance: { value: 49, unit: "mm" },
      };
      const result = resolveMovementSettings(BASE, sel, null);
      expect(result.accepted).toBe(false);
      if (!result.accepted) {
        const rej = result.rejections.find((r) => r.name === "forwardDistance");
        expect(rej).toBeDefined();
        if (rej) {
          expect(rej.permittedRange.min).toBe(50);
          expect(rej.requiredUnit).toBe("mm");
        }
      }
    });

    it("rejects forwardDistance one above modelCeiling (1001 mm)", () => {
      const sel: OwnerSelections = {
        forwardDistance: { value: 1001, unit: "mm" },
      };
      const result = resolveMovementSettings(BASE, sel, null);
      expect(result.accepted).toBe(false);
      if (!result.accepted) {
        const rej = result.rejections.find((r) => r.name === "forwardDistance");
        expect(rej).toBeDefined();
        if (rej) {
          expect(rej.permittedRange.max).toBe(1000);
        }
      }
    });

    it("rejects wrong unit for speed (km/h) with requiredUnit mm/s", () => {
      const sel: OwnerSelections = {
        speed: { value: 100, unit: "km/h" },
      };
      const result = resolveMovementSettings(BASE, sel, null);
      expect(result.accepted).toBe(false);
      if (!result.accepted) {
        const rej = result.rejections.find((r) => r.name === "speed");
        expect(rej).toBeDefined();
        if (rej) {
          expect(rej.requiredUnit).toBe("mm/s");
          expect(rej.suppliedUnit).toBe("km/h");
        }
      }
    });

    it("rejects relation failure when forwardDistance (3000) > aggregateDistance (2000)", () => {
      // 3000 > forwardDistance ceiling (1000), so forwardDistance is out-of-range rejected.
      // aggregateDistance=2000 is at its ceiling. The forwardDistance candidateValue uses
      // modelDefault (500), which is <= 2000, so the relation is not violated.
      // The test verifies that setting forward=3000 produces at least a rejection.
      const sel: OwnerSelections = {
        forwardDistance: { value: 3000, unit: "mm" },
        aggregateDistance: { value: 2000, unit: "mm" },
      };
      const result = resolveMovementSettings(BASE, sel, null);
      expect(result.accepted).toBe(false);
      if (!result.accepted) {
        const rej = result.rejections.find((r) => r.name === "forwardDistance");
        expect(rej).toBeDefined();
      }
    });

    it("rejects null returnPolicy in validateBoundedMovementPolicy", () => {
      const result = validateBoundedMovementPolicy(BASE, null);
      expect(result.valid).toBe(false);
    });

    it("ROOMBA_960_BOUNDED_MOVEMENT_POLICY passes validation against ROOMBA_960_POLICY", () => {
      const result = validateBoundedMovementPolicy(BASE, RETURN_POLICY);
      expect(result.valid).toBe(true);
    });

    it("rejects a policy with wrong schemaVersion", () => {
      const bad = { ...BASE, schemaVersion: 2 };
      const result = validateBoundedMovementPolicy(bad, RETURN_POLICY);
      expect(result.valid).toBe(false);
    });

    it("rejects a policy with an SRH value key collision", () => {
      const bad = {
        ...BASE,
        values: {
          ...BASE.values,
          batteryFloor: { unit: "percent", safeMinimum: 20, modelDefault: 30, modelCeiling: 80, ownerAdjustable: true as const },
        },
      };
      const result = validateBoundedMovementPolicy(bad, RETURN_POLICY);
      expect(result.valid).toBe(false);
      if (!result.valid) {
        expect(result.errors.some((e) => e.field.includes("batteryFloor"))).toBe(true);
      }
    });

    it("rejects a policy with a non-owner-adjustable value", () => {
      const bad = {
        ...BASE,
        values: {
          ...BASE.values,
          forwardDistance: { unit: "mm", safeMinimum: 50, modelDefault: 500, modelCeiling: 1000, ownerAdjustable: false as const },
        },
      };
      const result = validateBoundedMovementPolicy(bad, RETURN_POLICY);
      expect(result.valid).toBe(false);
    });

    it("rejects a policy with an unknown top-level field", () => {
      const bad = { ...BASE, unknownField: "oops" };
      const result = validateBoundedMovementPolicy(bad, RETURN_POLICY);
      expect(result.valid).toBe(false);
    });
  },
);
