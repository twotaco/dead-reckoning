import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { classifyOutcome, type ClassifyInput, type EvidenceItem, type Expectation } from "./outcome-classifier.js";

const CLAIMED_MS = Date.parse("2026-11-21T10:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();
const CAPABILITIES = ["a.reading.state", "a.reading.level", "b.reading.other"] as const;
const VALUE = fc.oneof(fc.constantFrom("open", "closed", "on"), fc.integer({ min: 0, max: 3 }), fc.boolean(), fc.constant(null));

function item(after: boolean) {
  const offset = after ? fc.integer({ min: 0, max: 600 }) : fc.integer({ min: -600, max: -1 });
  return fc.record({
    id: fc.option(fc.uuid(), { nil: null }),
    capability: fc.constantFrom(...CAPABILITIES),
    value: VALUE,
    offset,
    source: fc.constantFrom("observation" as const, "device_report" as const),
    before: fc.option(VALUE, { nil: undefined }),
    wanted: fc.option(VALUE, { nil: undefined }),
    answersAction: fc.boolean(),
  }).map(({ offset: seconds, source, before, wanted, id, answersAction, ...rest }): EvidenceItem => ({
    ...rest,
    at: iso(CLAIMED_MS + seconds * 1_000),
    source,
    id: source === "observation" ? id ?? "00000000-0000-4000-8000-000000000000" : null,
    ...(source === "device_report" && before !== undefined ? { before } : {}),
    ...(source === "device_report" && wanted !== undefined ? { wanted } : {}),
    ...(source === "observation" ? { answersAction } : {}),
  }));
}

const EXPECTATION: fc.Arbitrary<Expectation | undefined> = fc.oneof(
  fc.constant(undefined),
  fc.record({ reading: fc.constantFrom(...CAPABILITIES), becomes: fc.oneof(fc.constantFrom("open", "on"), fc.integer({ min: 0, max: 3 }), fc.boolean()) }),
  fc.record({ reading: fc.constantFrom(...CAPABILITIES), changes: fc.constant(true as const) }),
  fc.record({ reading: fc.constantFrom(...CAPABILITIES), becomes: fc.constantFrom("{level}", "{power}"), tolerance: fc.constantFrom(0, 1) }),
  fc.record({ reading: fc.constantFrom(...CAPABILITIES), matches: fc.constant({ level: "{level}" }) }),
);

const INPUT: fc.Arbitrary<ClassifyInput> = fc.record({
  commandStatus: fc.constantFrom("sent" as const, "not_sent" as const, "uncertain" as const),
  claimedAt: fc.constant(iso(CLAIMED_MS)),
  now: fc.integer({ min: 0, max: 900 }).map((seconds) => iso(CLAIMED_MS + seconds * 1_000)),
  within: fc.integer({ min: 0, max: 300 }),
  returns: fc.constantFrom("picture" as const, "reading" as const, "path" as const, "nothing" as const),
  expect: EXPECTATION,
  answeredBy: fc.option(fc.constantFrom(...CAPABILITIES), { nil: undefined }),
  settings: fc.record({ level: fc.integer({ min: 0, max: 3 }), power: fc.constantFrom("on", "off") }),
  evidence: fc.array(item(true), { maxLength: 6 }),
  deviceSaid: fc.constantFrom("successful", "failed", "inconclusive", null),
});

describe("outcome classifier properties", () => {
  // Feature: classify-outcomes-from-post-action-evidence, Property 1: successful always cites at least one Evidence_Item
  it("Property 1: successful always cites at least one Evidence_Item it was given (1.3)", () => {
    fc.assert(fc.property(INPUT, (given) => {
      const result = classifyOutcome(given);
      if (result.outcome !== "successful") return;
      expect(result.cited.length).toBeGreaterThan(0);
      for (const cited of result.cited) expect(given.evidence).toContain(cited);
    }), { numRuns: 500 });
  });

  // Feature: classify-outcomes-from-post-action-evidence, Property 2: failed never comes from missing evidence
  it("Property 2: failed comes only from not_sent or a cited miss, never from missing evidence (3.4)", () => {
    fc.assert(fc.property(INPUT, (given) => {
      const result = classifyOutcome(given);
      if (result.outcome === "failed" && given.commandStatus !== "not_sent") {
        expect(result.cited.length).toBeGreaterThan(0);
      }
      expect(classifyOutcome({ ...given, evidence: [] }).outcome).not.toBe(given.commandStatus === "not_sent" ? "successful" : "failed");
    }), { numRuns: 500 });
  });

  // Feature: steer-gateway-cameras, Property 1: a look is successful only when the position read back matches
  it("Steer gateway cameras Property 1: a look is successful only when a position read after the claim matches and the one before did not (8.4, 8.6, 8.7)", () => {
    const POSITION = "cam.reading.position";
    const AXIS = fc.integer({ min: -100, max: 100 }).map((n) => n / 100);
    const PLACE = fc.record({ pan: AXIS, tilt: AXIS });
    fc.assert(fc.property(PLACE, PLACE, fc.option(PLACE, { nil: undefined }), fc.constantFrom(0, 0.01, 0.03, 0.1),
      fc.integer({ min: -30, max: 120 }), fc.boolean(), fc.constantFrom("sent" as const, "uncertain" as const),
      (asked, after, before, tolerance, seconds, still, commandStatus) => {
        const close = (a: { pan: number; tilt: number }) => Math.abs(a.pan - asked.pan) <= tolerance && Math.abs(a.tilt - asked.tilt) <= tolerance;
        const evidence: EvidenceItem[] = [
          { id: null, capability: POSITION, value: after, at: iso(CLAIMED_MS + seconds * 1_000), source: "device_report",
            ...(before === undefined ? {} : { before }) },
          ...(still ? [{ id: "00000000-0000-4000-8000-000000000001", capability: "cam.reading.still", value: null,
            at: iso(CLAIMED_MS + 5_000), source: "observation" as const, answersAction: true }] : []),
        ];
        // The result came 10 seconds after the claim, so the action's window ends 50 seconds after it.
        const result = classifyOutcome({
          commandStatus, claimedAt: iso(CLAIMED_MS), finishedAt: iso(CLAIMED_MS + 10_000), now: iso(CLAIMED_MS + 600_000), within: 40, returns: "picture",
          expect: { reading: POSITION, matches: { pan: "{pan}", tilt: "{tilt}" }, tolerance },
          settings: { action: "camera-look", seconds: 30, ...asked }, evidence,
        });
        const shown = seconds >= 0 && seconds <= 50 && close(after) && !(before !== undefined && close(before));
        expect(result.outcome === "successful").toBe(shown);
        if (result.outcome === "successful") expect(result.cited[0]).toBe(evidence[0]);
        // A still alone never makes it successful.
        expect(classifyOutcome({
          commandStatus, claimedAt: iso(CLAIMED_MS), finishedAt: iso(CLAIMED_MS + 10_000), now: iso(CLAIMED_MS + 600_000), within: 40, returns: "picture",
          expect: { reading: POSITION, matches: { pan: "{pan}", tilt: "{tilt}" }, tolerance },
          settings: { action: "camera-look", seconds: 30, ...asked }, evidence: evidence.slice(1),
        }).outcome).not.toBe("successful");
      }), { numRuns: 500 });
  });

  // Feature: classify-outcomes-from-post-action-evidence, Property 3: an Evidence_Item taken before the claim never changes the Classification
  it("Property 3: Evidence_Items taken before the claim never change the Classification (2.4)", () => {
    fc.assert(fc.property(INPUT, fc.array(item(false), { minLength: 1, maxLength: 4 }), (given, stale) => {
      expect(classifyOutcome({ ...given, evidence: [...stale, ...given.evidence] })).toEqual(classifyOutcome(given));
    }), { numRuns: 500 });
  });
});
