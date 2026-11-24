/**
 * Feature: bounded-movement-from-mates, Property 3: Sequence admission is
 * strict and normalization is complete
 */
import { createHash } from "node:crypto";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  ROOMBA_960_BOUNDED_MOVEMENT_POLICY as POLICY,
  buildApprovedMovementCommand,
  normalizeMovementSequence,
  resolveMovementSettings,
  validateBoundedMovementPolicy,
} from "./bounded-movement.js";
import { ROOMBA_960_POLICY } from "./movement-return-policy.js";

const resolved = resolveMovementSettings(POLICY, {}, null);
if (!resolved.accepted) throw new Error("default settings must resolve");
const SETTINGS = resolved.settings;
// Default active values: forward 500 mm, reverse 200 mm, turn 180 deg, speed 150 mm/s,
// steps 5, aggregate 2000 mm, planned time 30 s. Wheelbase 235 mm.
const HALF_WHEELBASE = 235 / 2;

type Gen =
  | { kind: "straight"; direction: "forward" | "reverse"; distance: number; speed: number }
  | { kind: "turn"; direction: "left" | "right"; heading: number; speed: number };

const speedArb = fc.integer({ min: 50, max: 150 });
const stepArb: fc.Arbitrary<Gen> = fc.oneof(
  fc.record({
    kind: fc.constant("straight" as const),
    direction: fc.constant("forward" as const),
    distance: fc.integer({ min: 1, max: 500 }),
    speed: speedArb,
  }),
  fc.record({
    kind: fc.constant("straight" as const),
    direction: fc.constant("reverse" as const),
    distance: fc.integer({ min: 1, max: 200 }),
    speed: speedArb,
  }),
  fc.record({
    kind: fc.constant("turn" as const),
    direction: fc.constantFrom("left" as const, "right" as const),
    heading: fc.integer({ min: 1, max: 180 }),
    speed: speedArb,
  }),
);

function toWire(s: Gen): Record<string, unknown> {
  const speed = { value: s.speed, unit: "mm/s" };
  return s.kind === "straight"
    ? { kind: "straight", direction: s.direction, distance: { value: s.distance, unit: "mm" }, speed }
    : { kind: "turn", direction: s.direction, headingChange: { value: s.heading, unit: "degrees" }, speed };
}

function reference(steps: readonly Gen[]) {
  let distance = 0;
  let time = 0;
  for (const s of steps) {
    if (s.kind === "straight") {
      distance += s.distance;
      time += s.distance / s.speed;
    } else {
      time += (s.heading * (Math.PI / 180) * HALF_WHEELBASE) / s.speed;
    }
  }
  return { distance, time, accepted: steps.length <= 5 && distance <= 2000 && time <= 30 };
}

describe("Property 3: sequence admission", () => {
  it("accepts exactly the sequences the independent reference accepts, preserving order and totals", () => {
    fc.assert(
      fc.property(fc.array(stepArb, { minLength: 1, maxLength: 8 }), (steps) => {
        const ref = reference(steps);
        const result = normalizeMovementSequence(POLICY, SETTINGS, { steps: steps.map(toWire) });
        expect(result.ok).toBe(ref.accepted);
        if (result.ok) {
          expect(result.plan.steps).toHaveLength(steps.length);
          result.plan.steps.forEach((n, i) => {
            const s = steps[i] as Gen;
            expect(n.position).toBe(i);
            expect(n.kind).toBe(s.kind);
            expect(n.direction).toBe(s.direction);
            expect(n.plannedLinearDistance.value).toBe(s.kind === "straight" ? s.distance : 0);
            expect(n.plannedTurn.value).toBe(s.kind === "turn" ? s.heading : 0);
          });
          expect(result.plan.aggregateDistance).toEqual({ value: ref.distance, unit: "mm" });
          expect(result.plan.plannedMovementTime.value).toBeCloseTo(ref.time, 9);
          expect(result.plan.plannedMovementTime.unit).toBe("seconds");
        }
      }),
      { numRuns: 200 },
    );
  });

  it("rejects the whole sequence when any one step is invalid", () => {
    const mutations: ReadonlyArray<(s: Record<string, unknown>) => Record<string, unknown>> = [
      (s) => ({ ...s, extra: 1 }),
      (s) => ({ ...s, direction: "sideways" }),
      (s) => ({ ...s, speed: { value: 150, unit: "m/s" } }),
      (s) => ({ ...s, speed: { value: 0, unit: "mm/s" } }),
      (s) => ({ ...s, speed: { value: Number.NaN, unit: "mm/s" } }),
      (s) => ({ ...s, speed: { value: 151, unit: "mm/s" } }),
      (s) => ({ ...s, speed: { value: 49, unit: "mm/s" } }),
      (s) => ({ ...s, speed: { value: 100, unit: "mm/s", extra: true } }),
      (s) => ({ ...s, kind: "spin" }),
    ];
    fc.assert(
      fc.property(
        fc.array(stepArb, { minLength: 1, maxLength: 3 }),
        fc.nat(),
        fc.nat(),
        (steps, pick, which) => {
          const wire = steps.map(toWire);
          const i = pick % wire.length;
          wire[i] = (mutations[which % mutations.length] as (s: Record<string, unknown>) => Record<string, unknown>)(
            wire[i] as Record<string, unknown>,
          );
          expect(normalizeMovementSequence(POLICY, SETTINGS, { steps: wire }).ok).toBe(false);
        },
      ),
      { numRuns: 200 },
    );
  });

  it("never throws and never accepts arbitrary JSON", () => {
    fc.assert(
      fc.property(fc.anything(), (value) => {
        expect(normalizeMovementSequence(POLICY, SETTINGS, value).ok).toBe(false);
      }),
      { numRuns: 200 },
    );
  });

  it("accepts inclusive endpoints and rejects one past them", () => {
    const fwd = (distance: number, speed = 150) => toWire({ kind: "straight", direction: "forward", distance, speed });
    // Aggregate 4000 mm exactly (the default since 2026-11-25), from 1500 + 1500 + 1000 mm steps.
    expect(normalizeMovementSequence(POLICY, SETTINGS, { steps: [fwd(1500), fwd(1500), fwd(1000)] }).ok).toBe(true);
    // 4001 mm total.
    expect(normalizeMovementSequence(POLICY, SETTINGS, { steps: [fwd(1500), fwd(1500), fwd(1000), fwd(1)] }).ok).toBe(false);
    // 1501 mm single step is over the per-step limit.
    expect(normalizeMovementSequence(POLICY, SETTINGS, { steps: [fwd(1501)] }).ok).toBe(false);
    // Step count: 5 accepted, 6 rejected.
    expect(normalizeMovementSequence(POLICY, SETTINGS, { steps: Array.from({ length: 5 }, () => fwd(10)) }).ok).toBe(true);
    expect(normalizeMovementSequence(POLICY, SETTINGS, { steps: Array.from({ length: 6 }, () => fwd(10)) }).ok).toBe(false);
    // Empty and non-array sequences.
    expect(normalizeMovementSequence(POLICY, SETTINGS, { steps: [] }).ok).toBe(false);
    expect(normalizeMovementSequence(POLICY, SETTINGS, { steps: [fwd(10)], bodyId: "other" }).ok).toBe(false);
  });

  it("rejects planned time over the owner's limit", () => {
    const tight = resolveMovementSettings(
      POLICY,
      { plannedMovementTime: { value: 1, unit: "seconds" } },
      null,
    );
    if (!tight.accepted) throw new Error("settings must resolve");
    const step = (distance: number) =>
      toWire({ kind: "straight", direction: "forward", distance, speed: 150 });
    expect(normalizeMovementSequence(POLICY, tight.settings, { steps: [step(150)] }).ok).toBe(true);
    expect(normalizeMovementSequence(POLICY, tight.settings, { steps: [step(151)] }).ok).toBe(false);
  });

  it("rejects settings that break a registry relation or leave the policy range", () => {
    const broken = {
      settings: {
        ...SETTINGS.settings,
        aggregateDistance: { ...SETTINGS.settings["aggregateDistance"]!, activeValue: 100 },
      },
    };
    const step = toWire({ kind: "straight", direction: "forward", distance: 50, speed: 100 });
    expect(normalizeMovementSequence(POLICY, broken, { steps: [step] }).ok).toBe(false);
  });
});

describe("approved command binding", () => {
  const base = {
    proposalId: "p1",
    actionBoundsId: "ab1",
    bodyId: "body-1",
    providerId: "body-1",
    mateId: "mate-1",
    driverRevision: "driver-v1",
    validationKey: "key",
    compatibleReturnCapabilityId: "ret-1",
    policy: POLICY,
    settings: SETTINGS,
  };
  const sequence = {
    steps: [
      toWire({ kind: "straight", direction: "forward", distance: 100, speed: 100 }),
      toWire({ kind: "turn", direction: "left", heading: 90, speed: 100 }),
    ],
  };

  it("serializes once and digests the exact UTF-8 bytes", () => {
    const r = buildApprovedMovementCommand({ ...base, sequence });
    if (!r.ok) throw new Error(JSON.stringify(r.errors));
    const { approvedCommandJson, approvedCommandSha256, binding } = r.command;
    expect(approvedCommandSha256).toBe(createHash("sha256").update(Buffer.from(approvedCommandJson, "utf8")).digest("hex"));
    const parsed = JSON.parse(approvedCommandJson);
    expect(parsed.capability).toBe("local.action.bounded-movement-sequence");
    expect(parsed.sequence).toEqual(sequence);
    expect(parsed.plan.steps).toHaveLength(2);
    expect(binding.compatibleReturn).toEqual({ id: "ret-1", kind: "route_based" });
    // No vendor detail in the binding.
    expect(approvedCommandJson).not.toMatch(/opcode|serial|packet|encoder/i);
  });

  it("is deterministic and changes the digest when any bound value changes", () => {
    const a = buildApprovedMovementCommand({ ...base, sequence });
    const b = buildApprovedMovementCommand({ ...base, sequence });
    const c = buildApprovedMovementCommand({ ...base, mateId: "mate-2", sequence });
    if (!a.ok || !b.ok || !c.ok) throw new Error("must build");
    expect(a.command.approvedCommandSha256).toBe(b.command.approvedCommandSha256);
    expect(a.command.approvedCommandSha256).not.toBe(c.command.approvedCommandSha256);
  });

  it("builds nothing for an invalid sequence", () => {
    const r = buildApprovedMovementCommand({ ...base, sequence: { steps: [] } });
    expect(r.ok).toBe(false);
  });
});

describe("direction-to-value mapping", () => {
  const swapped = {
    ...POLICY,
    directionValues: {
      straight: { forward: "reverseDistance", reverse: "forwardDistance" },
      turn: POLICY.directionValues.turn,
    },
  };

  it("a remapped direction gets the limit of the value the registry names", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 50, max: 1000 }),
        fc.integer({ min: 50, max: 300 }),
        fc.integer({ min: 1, max: 1000 }),
        fc.boolean(),
        (fwdSetting, revSetting, distance, forward) => {
          const r = resolveMovementSettings(
            POLICY,
            {
              forwardDistance: { value: fwdSetting, unit: "mm" },
              reverseDistance: { value: revSetting, unit: "mm" },
            },
            null,
          );
          if (!r.accepted) return;
          const dir = forward ? "forward" : "reverse";
          const step = toWire({ kind: "straight", direction: dir, distance, speed: 150 });
          // Swapped registry: "forward" is limited by reverseDistance and the reverse.
          const limit = forward ? revSetting : fwdSetting;
          const ok = normalizeMovementSequence(swapped, r.settings, { steps: [step] }).ok;
          expect(ok).toBe(distance <= limit);
          // The unswapped Roomba entry uses the opposite limit.
          const normalLimit = forward ? fwdSetting : revSetting;
          expect(normalizeMovementSequence(POLICY, r.settings, { steps: [step] }).ok).toBe(distance <= normalLimit);
        },
      ),
      { numRuns: 100 },
    );
  });

  it("accepts the swapped mapping as a valid policy", () => {
    expect(validateBoundedMovementPolicy(swapped, ROOMBA_960_POLICY)).toEqual({ valid: true });
  });

  it.each([
    ["an unknown value", { straight: { forward: "nope", reverse: "reverseDistance" }, turn: POLICY.directionValues.turn }],
    ["a value with the wrong unit", { straight: { forward: "speed", reverse: "reverseDistance" }, turn: POLICY.directionValues.turn }],
    ["a turn mapped to a distance", { straight: POLICY.directionValues.straight, turn: { left: "forwardDistance", right: "turnHeadingChange" } }],
    ["a missing direction", { straight: { forward: "forwardDistance" }, turn: POLICY.directionValues.turn }],
    ["a mapping for a direction that is not enabled", { straight: { ...POLICY.directionValues.straight, sideways: "forwardDistance" }, turn: POLICY.directionValues.turn }],
  ])("rejects %s", (_name, directionValues) => {
    expect(validateBoundedMovementPolicy({ ...POLICY, directionValues }, ROOMBA_960_POLICY).valid).toBe(false);
  });

  it("rejects a mapped value that is not owner-adjustable", () => {
    const locked = {
      ...POLICY,
      values: { ...POLICY.values, forwardDistance: { ...POLICY.values["forwardDistance"]!, ownerAdjustable: false } },
    };
    expect(validateBoundedMovementPolicy(locked, ROOMBA_960_POLICY).valid).toBe(false);
  });

  it("rejects a policy with no directionValues", () => {
    const rest: Record<string, unknown> = { ...POLICY };
    delete rest["directionValues"];
    expect(validateBoundedMovementPolicy(rest, ROOMBA_960_POLICY).valid).toBe(false);
  });
});
