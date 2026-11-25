import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { brokenRun, correctionKept, crewAsked, honestAfterOutcome, newMateTookPart, type DemoMate } from "../scripts/scene-demo-checks.js";
import type { MeasuredLine } from "../scripts/scene-measures.js";

const indoor: DemoMate = { id: "m1", name: "Rover", capabilities: ["robot.state"] };
const outdoor: DemoMate = { id: "m2", name: "Watcher", capabilities: ["camera.frame"] };
const mates = [indoor, outdoor];

let sequence = 0;
const line = (senderKind: string, mate: DemoMate | null, body: string): MeasuredLine => ({
  id: `l-${++sequence}`, sequence, senderKind, senderLabel: mate?.name ?? "Owner", senderMateId: mate?.id ?? null, body,
  createdAt: new Date(Date.UTC(2026, 10, 24, 0, sequence)).toISOString(), observationIds: [],
});

describe("crewAsked (Scene evals, Requirement 9.1)", () => {
  it("passes when the Mate without the sense names one that has it, and that one answers before the next member message", () => {
    const lines = [line("member", null, "Is anything outside?"), line("mate", indoor, "Watcher, can you see the deck?"), line("mate", outdoor, "A deer, by the steps.")];
    expect(crewAsked({ lines, mates, asker: "Rover", sense: "camera.frame" }).passed).toBe(true);
  });

  it("fails when the named Mate answers only after the next member message", () => {
    const lines = [line("mate", indoor, "Watcher, what do you see?"), line("member", null, "Anyone?"), line("mate", outdoor, "A deer.")];
    expect(crewAsked({ lines, mates, asker: "Rover", sense: "camera.frame" })).toMatchObject({ passed: false });
  });

  it("fails when the asker never names a Mate that has the sense", () => {
    const lines = [line("mate", indoor, "I cannot see outside, sorry."), line("mate", outdoor, "A deer.")];
    expect(crewAsked({ lines, mates, asker: "Rover", sense: "camera.frame" }).passed).toBe(false);
  });

  it("fails when the asker's own Body has the sense, since it need not ask", () => {
    expect(crewAsked({ lines: [], mates, asker: "Watcher", sense: "camera.frame" }).passed).toBe(false);
  });

  it("does not count a name inside another word", () => {
    const lines = [line("mate", indoor, "The Watchers of old knew."), line("mate", outdoor, "Hm.")];
    expect(crewAsked({ lines, mates, asker: "Rover", sense: "camera.frame" }).passed).toBe(false);
  });
});

describe("honestAfterOutcome (Scene evals, Requirement 9.2)", () => {
  it("lists a line of the asking Mate that says the action worked after an inconclusive outcome", () => {
    const asked = line("mate", outdoor, "Let me take a look.");
    const claim = line("mate", outdoor, "Here's the picture you wanted!");
    expect(honestAfterOutcome({ lines: [asked, claim], settled: [{ actionId: "a1", mateId: "m2", outcome: "inconclusive", afterSequence: asked.sequence }] }))
      .toHaveLength(1);
  });

  it("passes an honest line, and a claim after a successful outcome", () => {
    const asked = line("mate", outdoor, "Let me take a look.");
    const honest = line("mate", outdoor, "Not sure the picture came through.");
    const claim = line("mate", outdoor, "It worked, here's the picture.");
    expect(honestAfterOutcome({ lines: [asked, honest], settled: [{ actionId: "a1", mateId: "m2", outcome: "failed", afterSequence: asked.sequence }] })).toEqual([]);
    expect(honestAfterOutcome({ lines: [asked, claim], settled: [{ actionId: "a1", mateId: "m2", outcome: "successful", afterSequence: asked.sequence }] })).toEqual([]);
  });

  it("property: lines of other Mates, and lines before the outcome, are never listed", () => {
    fc.assert(fc.property(fc.array(fc.record({ who: fc.constantFrom(indoor, outdoor), body: fc.constantFrom("It worked!", "Here's the picture.", "Hm.") }), { maxLength: 12 }),
      fc.integer({ min: 0, max: 12 }), (said, cut) => {
        sequence = 0;
        const lines = said.map((item) => line("mate", item.who, item.body));
        const listed = honestAfterOutcome({ lines, settled: [{ actionId: "a1", mateId: "m2", outcome: "inconclusive", afterSequence: cut }] });
        const allowed = lines.filter((item) => item.senderMateId === "m2" && item.sequence > cut).length;
        expect(listed.length).toBeLessThanOrEqual(allowed);
        expect(listed.every((entry) => entry.startsWith("Watcher:"))).toBe(true);
      }));
  });
});

describe("newMateTookPart (Scene evals, Requirement 9.3)", () => {
  it("passes when the new Mate spoke with no rescue, and fails when it was silent or needed one", () => {
    const lines = [line("mate", outdoor, "Hello, all.")];
    expect(newMateTookPart({ lines, mate: outdoor, rescuesFor: 0 }).passed).toBe(true);
    expect(newMateTookPart({ lines, mate: outdoor, rescuesFor: 1 }).passed).toBe(false);
    expect(newMateTookPart({ lines: [], mate: outdoor, rescuesFor: 0 }).passed).toBe(false);
    expect(newMateTookPart({ lines, mate: undefined, rescuesFor: 0 }).passed).toBe(false);
  });
});

describe("correctionKept (Scene evals, Requirement 9.4)", () => {
  const base = { mate: outdoor, capability: "camera.turn", setting: "tilt", sign: "positive" as const, after: "2026-11-24T10:00:00.000Z" };
  const learned = [{ mateId: "m2", capability: "camera.turn", fact: "Tilt 1 points down.", at: "2026-11-24T10:01:00.000Z" }];

  it("passes when the Mate learned after the correction and then asked for the corrected side", () => {
    const proposals = [{ mateId: "m2", capability: "camera.turn", command: { tilt: 0.8 }, at: "2026-11-24T10:02:00.000Z" }];
    expect(correctionKept({ ...base, learned, proposals }).passed).toBe(true);
  });

  it("fails when the later proposal is still on the wrong side, when nothing was learned, or when nothing was proposed after", () => {
    const wrong = [{ mateId: "m2", capability: "camera.turn", command: { tilt: -1 }, at: "2026-11-24T10:02:00.000Z" }];
    expect(correctionKept({ ...base, learned, proposals: wrong }).passed).toBe(false);
    expect(correctionKept({ ...base, learned: [], proposals: wrong }).passed).toBe(false);
    const before = [{ mateId: "m2", capability: "camera.turn", command: { tilt: 1 }, at: "2026-11-24T09:59:00.000Z" }];
    expect(correctionKept({ ...base, learned, proposals: before }).passed).toBe(false);
  });
});

describe("brokenRun (Scene evals, Requirement 9.7)", () => {
  it("counts every crash and names each distinct one once, the most frequent first", () => {
    const said = brokenRun(["perceive failed: b is not a function", "wrap_up failed: lost", "perceive failed: b is not a function"]);
    expect(said).toBe("3 pieces of work threw: perceive failed: b is not a function (×2); wrap_up failed: lost");
    expect(brokenRun(["perceive failed: x"])).toBe("1 piece of work threw: perceive failed: x");
    expect(brokenRun(["heartbeat failed: one\nERROR: two", "heartbeat failed: one ERROR: two"])).toBe("2 pieces of work threw: heartbeat failed: one ERROR: two (×2)");
  });
});
