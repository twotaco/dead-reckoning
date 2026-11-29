import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { evaluateTrigger, type CapabilityDeclaration, type TriggerJudgement } from "./channel.js";

const START = Date.parse("2026-11-28T00:00:00.000Z");
const at = (index: number) => new Date(START + index * 60_000).toISOString();

/** Runs a sequence of readings through the decision, recording each judgement as the worker does, and counts firings. */
function firings(capability: CapabilityDeclaration, values: readonly unknown[]): number {
  let last: TriggerJudgement | null = null;
  let fired = 0;
  values.forEach((value, index) => {
    const decision = evaluateTrigger({ observationType: "reading", at: at(index), fact: { capability: capability.name, value } }, last, [capability]);
    if (decision.fires) fired += 1;
    last = decision.judgement ?? last;
  });
  return fired;
}

/** How often a condition, worked out here and not by the decision, changes over a sequence, plus one if it starts true. */
function changesOf(conditions: readonly boolean[]): number {
  return conditions.reduce((count, now, index) => count + (now !== (index === 0 ? false : conditions[index - 1]) ? 1 : 0), 0);
}

/** Each value repeated some times, as routine readings repeat an unchanged State. */
const repeated = <T>(value: fc.Arbitrary<T>) =>
  fc.array(fc.tuple(value, fc.integer({ min: 1, max: 4 })), { maxLength: 30 })
    .map((runs) => runs.flatMap(([each, times]) => Array.from({ length: times }, () => each)));

const threshold: CapabilityDeclaration = { name: "smoke", kind: "read", trigger: { kind: "threshold", below: 20, above: 80 } };
const named: CapabilityDeclaration = { name: "battery", kind: "read", trigger: {
  kind: "value", watch: ["low"], options: ["low", "middle", "high"], summary: "The battery is low.", cleared: "The battery is no longer low.",
} };
const anyChange: CapabilityDeclaration = { name: "power", kind: "read", trigger: { kind: "value" } };

const thresholdValue = fc.oneof(fc.integer({ min: -10, max: 110 }), fc.constant("unknown"));
const word = fc.constantFrom("low", "LOW ", " middle", "high", "High");

describe("passing on readings that changed", () => {
  // Feature: pass-on-readings-that-changed, Property 1: firings equal the changes of inCondition, plus one when the first reading is in the condition
  it("fires a threshold trigger once per entering and once per leaving, never on a repeat", () => {
    fc.assert(fc.property(repeated(thresholdValue), (values) => {
      const conditions = values.map((value) => typeof value === "number" && (value < 20 || value > 80));
      expect(firings(threshold, values)).toBe(changesOf(conditions));
    }));
  });

  it("fires a value trigger once per entering and once per leaving, never on a repeat", () => {
    fc.assert(fc.property(repeated(word), (values) => {
      const conditions = values.map((value) => value.trim().toLowerCase() === "low");
      expect(firings(named, values)).toBe(changesOf(conditions));
    }));
  });

  it("fires a trigger watching for any change once per change of value, and never for the first reading", () => {
    fc.assert(fc.property(repeated(word), (values) => {
      const words = values.map((value) => value.trim().toLowerCase());
      const changes = words.filter((value, index) => index > 0 && value !== words[index - 1]).length;
      expect(firings(anyChange, values)).toBe(changes);
    }));
  });

  it("never fires for a reading equal to the one before", () => {
    fc.assert(fc.property(fc.oneof(thresholdValue, word), fc.integer({ min: 2, max: 6 }), (value, times) => {
      for (const capability of [threshold, named, anyChange]) {
        let last: TriggerJudgement | null = null;
        for (let index = 0; index < times; index += 1) {
          const decision = evaluateTrigger({ observationType: "reading", at: at(index), fact: { capability: capability.name, value } }, last, [capability]);
          if (index > 0) expect(decision.fires).toBe(false);
          last = decision.judgement ?? last;
        }
      }
    }));
  });
});
