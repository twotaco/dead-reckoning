/**
 * Feature: bounded-movement-from-mates, Property 2: Validation and capability
 * exposure change only with relevant ready state
 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { ROOMBA_960_POLICY } from "./movement-return-policy.js";
import {
  ROOMBA_960_BOUNDED_MOVEMENT_POLICY,
  checkCapabilityReadiness,
  computeMovementValidationKey,
  resolveMovementSettings,
  type BoundedMovementPolicy,
  type CapabilityReadinessInput,
  type MovementValidationKeyInput,
} from "./bounded-movement.js";

const BASE = ROOMBA_960_BOUNDED_MOVEMENT_POLICY;
const RETURN_POLICY = ROOMBA_960_POLICY;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeKeyInput(
  policy: BoundedMovementPolicy,
  manifest: Record<string, unknown>,
  capabilityId: string,
): MovementValidationKeyInput {
  return {
    boundedPolicy: policy,
    returnPolicy: RETURN_POLICY,
    driverManifest: manifest,
    compatibleReturnCapabilityId: capabilityId,
  };
}

function makeReadyInput(
  mateBodyId: string,
  targetBodyId: string,
  currentKey: string,
  overrides: Partial<CapabilityReadinessInput> = {},
): CapabilityReadinessInput {
  const result = resolveMovementSettings(BASE, {}, null);
  const activeSettings = result.accepted ? result.settings : null;
  return {
    policy: BASE,
    policyValid: true,
    driverRevision: "driver-v1",
    compatibleReturnCapabilityId: "cap-1",
    currentValidationKey: currentKey,
    passedValidationKey: currentKey,
    movementValidationPassed: true,
    activeSettings,
    durableOwnerEnabled: true,
    mateBodyId,
    targetBodyId,
    hasRequestActionPermission: true,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Generators
// ---------------------------------------------------------------------------

/** Non-empty string for IDs and keys. */
const nonEmptyString = fc.string({ minLength: 1, maxLength: 40 });

/** A simple driver manifest with a few arbitrary fields. */
const manifestArb = fc.record({
  version: fc.string({ minLength: 1 }),
  model: fc.string({ minLength: 1 }),
});

/** A base policy with arbitrary registryRevision (content unchanged). */
const basePolicyArb: fc.Arbitrary<BoundedMovementPolicy> = fc
  .string({ minLength: 1, maxLength: 20 })
  .map((rev) => ({ ...BASE, registryRevision: rev }));

/**
 * A policy with one value's modelCeiling perturbed by ±1 from the base.
 * Returns [original, modified] so callers can compare keys.
 */
const valueMutationArb: fc.Arbitrary<[BoundedMovementPolicy, BoundedMovementPolicy]> = fc
  .constantFrom(...Object.keys(BASE.values))
  .chain((name) =>
    fc.boolean().map((add): [BoundedMovementPolicy, BoundedMovementPolicy] => {
      const def = BASE.values[name];
      if (def === undefined) return [BASE, BASE];
      const delta = add ? 1 : -1;
      const newCeiling = def.modelCeiling + delta;
      const newDefault = Math.min(def.modelDefault, newCeiling);
      const newMin = Math.min(def.safeMinimum, newDefault);
      const modified: BoundedMovementPolicy = {
        ...BASE,
        values: {
          ...BASE.values,
          [name]: {
            ...def,
            safeMinimum: newMin,
            modelDefault: newDefault,
            modelCeiling: newCeiling,
          },
        },
      };
      return [BASE, modified];
    }),
  );

// ---------------------------------------------------------------------------
// Property tests
// ---------------------------------------------------------------------------

describe(
  "Feature: bounded-movement-from-mates, Property 2: Validation and capability exposure change only with relevant ready state",
  () => {
    it("changes key when any value in boundedPolicy.values changes", () => {
      fc.assert(
        fc.property(
          valueMutationArb,
          manifestArb,
          nonEmptyString,
          ([original, modified], manifest, capabilityId) => {
            if (original === modified) return; // degenerate case, skip
            const k1 = computeMovementValidationKey(makeKeyInput(original, manifest, capabilityId));
            const k2 = computeMovementValidationKey(makeKeyInput(modified, manifest, capabilityId));
            expect(k1).not.toBe(k2);
          },
        ),
        { numRuns: 100 },
      );
    });

    it("changes key when driverManifest changes", () => {
      fc.assert(
        fc.property(
          manifestArb,
          fc.record({ version: fc.string({ minLength: 2 }), model: fc.string({ minLength: 2 }) }),
          nonEmptyString,
          (manifest1, manifest2, capabilityId) => {
            fc.pre(JSON.stringify(manifest1) !== JSON.stringify(manifest2));
            const k1 = computeMovementValidationKey(makeKeyInput(BASE, manifest1, capabilityId));
            const k2 = computeMovementValidationKey(makeKeyInput(BASE, manifest2, capabilityId));
            expect(k1).not.toBe(k2);
          },
        ),
        { numRuns: 100 },
      );
    });

    it("changes key when compatibleReturnCapabilityId changes", () => {
      fc.assert(
        fc.property(manifestArb, nonEmptyString, nonEmptyString, (manifest, id1, id2) => {
          fc.pre(id1 !== id2);
          const k1 = computeMovementValidationKey(makeKeyInput(BASE, manifest, id1));
          const k2 = computeMovementValidationKey(makeKeyInput(BASE, manifest, id2));
          expect(k1).not.toBe(k2);
        }),
        { numRuns: 100 },
      );
    });

    it("does NOT change key when only registryRevision changes", () => {
      fc.assert(
        fc.property(basePolicyArb, basePolicyArb, manifestArb, nonEmptyString, (p1, p2, manifest, capabilityId) => {
          const k1 = computeMovementValidationKey(makeKeyInput(p1, manifest, capabilityId));
          const k2 = computeMovementValidationKey(makeKeyInput(p2, manifest, capabilityId));
          // Both policies have the same content, only registryRevision differs
          expect(k1).toBe(k2);
        }),
        { numRuns: 100 },
      );
    });

    it("returns ready: true when all prereqs are satisfied and keys match", () => {
      fc.assert(
        fc.property(nonEmptyString, nonEmptyString, (mateId, currentKey) => {
          const input = makeReadyInput(mateId, mateId, currentKey);
          const result = checkCapabilityReadiness(input);
          expect(result.ready).toBe(true);
          if (result.ready) {
            expect(result.mateBodyId).toBe(mateId);
          }
        }),
        { numRuns: 100 },
      );
    });

    it("returns ready: false with stale-key failure when passedValidationKey differs", () => {
      fc.assert(
        fc.property(nonEmptyString, nonEmptyString, nonEmptyString, (mateId, currentKey, staleKey) => {
          fc.pre(staleKey !== currentKey);
          const input = makeReadyInput(mateId, mateId, currentKey, {
            passedValidationKey: staleKey,
          });
          const result = checkCapabilityReadiness(input);
          expect(result.ready).toBe(false);
          if (!result.ready) {
            expect(result.failures.some((f) => f.includes("different policy version"))).toBe(true);
          }
        }),
        { numRuns: 100 },
      );
    });

    it("returns ready: false when mateBodyId !== targetBodyId", () => {
      fc.assert(
        fc.property(nonEmptyString, nonEmptyString, nonEmptyString, (mateId, targetId, key) => {
          fc.pre(mateId !== targetId);
          const input = makeReadyInput(mateId, targetId, key);
          const result = checkCapabilityReadiness(input);
          expect(result.ready).toBe(false);
          if (!result.ready) {
            expect(result.failures.some((f) => f.includes("not embodied"))).toBe(true);
          }
        }),
        { numRuns: 100 },
      );
    });

    it("returns ready: false when mateBodyId is null", () => {
      fc.assert(
        fc.property(nonEmptyString, nonEmptyString, (targetId, key) => {
          const input = makeReadyInput("placeholder", targetId, key, { mateBodyId: null });
          const result = checkCapabilityReadiness(input);
          expect(result.ready).toBe(false);
          if (!result.ready) {
            expect(result.failures.some((f) => f.includes("No Mate"))).toBe(true);
          }
        }),
        { numRuns: 100 },
      );
    });

    it("returns ready: false for every single missing prereq", () => {
      fc.assert(
        fc.property(nonEmptyString, nonEmptyString, (mateId, key) => {
          const prereqs: Array<Partial<CapabilityReadinessInput>> = [
            { policyValid: false },
            { policy: null },
            { driverRevision: null },
            { compatibleReturnCapabilityId: null },
            { currentValidationKey: null },
            { movementValidationPassed: false },
            { activeSettings: null },
            { durableOwnerEnabled: false },
            { hasRequestActionPermission: false },
          ];
          for (const override of prereqs) {
            const input = makeReadyInput(mateId, mateId, key, override);
            const result = checkCapabilityReadiness(input);
            expect(result.ready).toBe(false);
          }
        }),
        { numRuns: 100 },
      );
    });

    // ---------------------------------------------------------------------------
    // Focused example tests
    // ---------------------------------------------------------------------------

    it("all prereqs satisfied → ready: true", () => {
      const key = "abc123";
      const input = makeReadyInput("mate-body-1", "mate-body-1", key);
      const result = checkCapabilityReadiness(input);
      expect(result.ready).toBe(true);
      if (result.ready) {
        expect(result.mateBodyId).toBe("mate-body-1");
      }
    });

    it("movementValidationPassed=false → not ready, failure includes 'has not passed'", () => {
      const key = "abc123";
      const input = makeReadyInput("body-1", "body-1", key, {
        movementValidationPassed: false,
      });
      const result = checkCapabilityReadiness(input);
      expect(result.ready).toBe(false);
      if (!result.ready) {
        expect(result.failures.some((f) => f.includes("has not passed"))).toBe(true);
      }
    });

    it("passedValidationKey differs from currentValidationKey → not ready, failure includes 'different policy version'", () => {
      const input = makeReadyInput("body-1", "body-1", "current-key", {
        passedValidationKey: "old-key",
      });
      const result = checkCapabilityReadiness(input);
      expect(result.ready).toBe(false);
      if (!result.ready) {
        expect(result.failures.some((f) => f.includes("different policy version"))).toBe(true);
      }
    });

    it("mateBodyId='body-A', targetBodyId='body-B' → not ready, failure includes 'not embodied'", () => {
      const input = makeReadyInput("body-A", "body-B", "key-1");
      const result = checkCapabilityReadiness(input);
      expect(result.ready).toBe(false);
      if (!result.ready) {
        expect(result.failures.some((f) => f.includes("not embodied"))).toBe(true);
      }
    });

    it("changing forwardDistance.modelCeiling from 1000 to 999 changes the key", () => {
      const manifest = { version: "1.0", model: "roomba-960" };
      const capId = "cap-roomba-1";

      const k1 = computeMovementValidationKey(makeKeyInput(BASE, manifest, capId));

      const modified: BoundedMovementPolicy = {
        ...BASE,
        values: {
          ...BASE.values,
          forwardDistance: {
            unit: "mm",
            safeMinimum: 50,
            modelDefault: 500,
            modelCeiling: 999,
            ownerAdjustable: true,
          },
        },
      };
      const k2 = computeMovementValidationKey(makeKeyInput(modified, manifest, capId));

      expect(k1).not.toBe(k2);
    });
  },
);
