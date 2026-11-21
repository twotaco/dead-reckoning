import { describe, expect, it } from "vitest";

import {
  citedObservationIds,
  classifyOutcome,
  deviceReportOf,
  expectationOf,
  NOT_SENT_REASON,
  splitReason,
  NOTHING_SENSES_REASON,
  UNBACKED_SUCCESS_REASON,
  UNCERTAIN_REASON,
  validDeviceEvidence,
  type ClassifyInput,
  type EvidenceItem,
} from "./outcome-classifier.js";

const CLAIMED = "2026-11-21T10:00:00.000Z";
const NOW = "2026-11-21T10:05:00.000Z";

function at(seconds: number): string {
  return new Date(Date.parse(CLAIMED) + seconds * 1_000).toISOString();
}

function reading(id: string, capability: string, value: unknown, seconds: number, extra: Partial<EvidenceItem> = {}): EvidenceItem {
  return { id, capability, value, at: at(seconds), source: "observation", ...extra };
}

function report(capability: string, before: unknown, value: unknown, seconds: number): EvidenceItem {
  return { id: null, capability, value, before, at: at(seconds), source: "device_report" };
}

function input(overrides: Partial<ClassifyInput>): ClassifyInput {
  return { commandStatus: "sent", claimedAt: CLAIMED, now: NOW, within: 0, returns: "nothing", evidence: [], ...overrides };
}

const DOOR = { reading: "door.reading.state", becomes: "open" } as const;

describe("classifyOutcome, rule by rule", () => {
  it("not sent is failed, cites nothing, whatever evidence there is (3.2)", () => {
    const result = classifyOutcome(input({ commandStatus: "not_sent", expect: DOOR, evidence: [reading("o1", DOOR.reading, "open", 5)] }));
    expect(result).toEqual({ outcome: "failed", reason: NOT_SENT_REASON, cited: [], missing: null });
  });

  it("uncertain with no later evidence is inconclusive and names what is missing (4.2)", () => {
    const result = classifyOutcome(input({ commandStatus: "uncertain", expect: DOOR }));
    expect(result.outcome).toBe("inconclusive");
    expect(result.reason).toBe(`${UNCERTAIN_REASON} Missing: a reading of door.reading.state after the command.`);
    expect(result.missing).toBe("a reading of door.reading.state after the command");
  });

  it("uncertain with a later reading that shows the result is successful and cites it (4.2)", () => {
    const shown = reading("o1", DOOR.reading, "open", 5);
    const result = classifyOutcome(input({ commandStatus: "uncertain", expect: DOOR, evidence: [shown] }));
    expect(result.outcome).toBe("successful");
    expect(result.cited).toEqual([shown]);
  });

  it("uncertain with a later miss stays inconclusive: the command may never have arrived", () => {
    const result = classifyOutcome(input({ commandStatus: "uncertain", expect: DOOR, within: 10, evidence: [reading("o1", DOOR.reading, "closed", 60)] }));
    expect(result.outcome).toBe("inconclusive");
  });

  it("becomes met by a fresh Observation is successful and cites it (2.1, 2.2)", () => {
    const shown = reading("o1", DOOR.reading, "open", 5);
    const result = classifyOutcome(input({ expect: DOOR, evidence: [reading("o0", "door.reading.battery", 80, 4), shown] }));
    expect(result).toEqual({ outcome: "successful", reason: "A reading after the command showed door.reading.state as open.", cited: [shown], missing: null });
    expect(citedObservationIds(result)).toEqual(["o1"]);
  });

  it("becomes matches a reading in other words (true and \"true\")", () => {
    const result = classifyOutcome(input({ expect: { reading: "plug.reading.on", becomes: true }, evidence: [reading("o1", "plug.reading.on", "true", 3)] }));
    expect(result.outcome).toBe("successful");
  });

  it("becomes missed before within has passed is not a miss: the device may still be moving (3.3)", () => {
    const result = classifyOutcome(input({ expect: DOOR, within: 30, evidence: [reading("o1", DOOR.reading, "closed", 10)] }));
    expect(result.outcome).toBe("inconclusive");
    expect(result.missing).toBe("a reading of door.reading.state after the command");
  });

  it("becomes missed after within is failed and cites the reading (3.1, 3.3)", () => {
    const miss = reading("o2", DOOR.reading, "closed", 45);
    const result = classifyOutcome(input({ expect: DOOR, within: 30, evidence: [reading("o1", DOOR.reading, "closed", 10), miss] }));
    expect(result).toEqual({ outcome: "failed", reason: "A reading after the command showed door.reading.state as closed, not open.", cited: [miss], missing: null });
  });

  it("changes met by the device's own before-and-after is successful (2.2, 5.6)", () => {
    const shown = report("plug.reading.on", false, true, 3);
    const result = classifyOutcome(input({ expect: { reading: "plug.reading.on", changes: true }, evidence: [shown] }));
    expect(result.outcome).toBe("successful");
    expect(result.cited).toEqual([shown]);
    expect(citedObservationIds(result)).toEqual([]);
  });

  it("changes not met by the device's before-and-after is failed once within has passed", () => {
    const same = report("plug.reading.on", true, true, 3);
    expect(classifyOutcome(input({ expect: { reading: "plug.reading.on", changes: true }, evidence: [same] })).outcome).toBe("failed");
    expect(classifyOutcome(input({ expect: { reading: "plug.reading.on", changes: true }, within: 10, evidence: [same] })).outcome).toBe("inconclusive");
  });

  it("changes cannot be shown by an Observation alone, which has no before", () => {
    const result = classifyOutcome(input({ expect: { reading: "plug.reading.on", changes: true }, evidence: [reading("o1", "plug.reading.on", true, 3)] }));
    expect(result.outcome).toBe("inconclusive");
  });

  it("a device report whose before already equals the expected value is not evidence (2.5)", () => {
    const result = classifyOutcome(input({ expect: { reading: "plug.reading.on", becomes: true }, evidence: [report("plug.reading.on", true, true, 3)] }));
    expect(result.outcome).toBe("inconclusive");
    expect(result.cited).toEqual([]);
  });

  it("a reading taken before the claim is not evidence, whatever its value (2.4)", () => {
    const result = classifyOutcome(input({ expect: DOOR, evidence: [reading("o1", DOOR.reading, "open", -1)] }));
    expect(result.outcome).toBe("inconclusive");
  });

  it("without an Expectation, the device's own before-and-after counts only when it shows a change (5.6)", () => {
    const changed = report("alarm.reading.muted", false, true, 3);
    expect(classifyOutcome(input({ evidence: [changed] }))).toMatchObject({ outcome: "successful", cited: [changed] });
    expect(classifyOutcome(input({ evidence: [report("alarm.reading.muted", true, true, 3)] })).outcome).toBe("inconclusive");
    expect(classifyOutcome(input({ evidence: [{ id: null, capability: "alarm.reading.muted", value: true, at: at(3), source: "device_report" }] })).outcome)
      .toBe("inconclusive");
  });

  it("returns a picture and the linked picture arrives: successful, citing it (2.3)", () => {
    const picture = reading("o1", "pi.camera.frame-observation", null, 8, { answersAction: true, hasPicture: true });
    const result = classifyOutcome(input({ returns: "picture", within: 30, evidence: [reading("o0", "pi.sound.level", 3, 2), picture] }));
    expect(result).toEqual({ outcome: "successful", reason: "Its picture came back after the command.", cited: [picture], missing: null });
  });

  it("returns a picture and only a reading arrives: inconclusive, naming the picture", () => {
    const result = classifyOutcome(input({ returns: "picture", within: 30, evidence: [reading("o0", "pi.sound.level", 3, 2)] }));
    expect(result).toEqual({ outcome: "inconclusive", reason: "Nothing came back from the device after the command. Missing: the device's own picture after the command.", cited: [], missing: "the device's own picture after the command" });
  });

  it("returns a reading or a path and the device's own report arrives: successful (2.3)", () => {
    expect(classifyOutcome(input({ returns: "reading", evidence: [reading("o1", "tapo.reading.power", true, 2)] })).outcome).toBe("successful");
    expect(classifyOutcome(input({ returns: "path", evidence: [reading("o1", "robot.path", [], 200)] })).outcome).toBe("successful");
  });

  it("returns nothing and has no Expectation: inconclusive, never successful (4.3)", () => {
    const result = classifyOutcome(input({ returns: "nothing", evidence: [reading("o1", "robot.state", "docked", 30)] }));
    expect(result).toEqual({ outcome: "inconclusive", reason: `${NOTHING_SENSES_REASON} Missing: a sense that can show it.`, cited: [], missing: "a sense that can show it" });
  });

  it("missing evidence is never failed (3.4)", () => {
    for (const returns of ["picture", "reading", "path", "nothing"] as const) {
      expect(classifyOutcome(input({ returns, within: 30 })).outcome).toBe("inconclusive");
      expect(classifyOutcome(input({ returns, within: 30, expect: DOOR })).outcome).toBe("inconclusive");
    }
  });

  describe("sent and acknowledged with no evidence is inconclusive for every kind of action (1.1, 1.2, 1.5)", () => {
    for (const returns of ["picture", "reading", "path", "nothing"] as const) {
      for (const expectation of [undefined, DOOR, { reading: "x.reading.y", changes: true } as const]) {
        it(`returns ${returns}, ${expectation === undefined ? "no expect" : "becomes" in expectation ? "becomes" : "changes"}`, () => {
          const result = classifyOutcome(input({ returns, within: 30, expect: expectation, deviceSaid: "successful" }));
          expect(result.outcome).toBe("inconclusive");
          expect(result.reason).toBe(`${UNBACKED_SUCCESS_REASON} Missing: ${result.missing}.`);
          expect(result.cited).toEqual([]);
          expect(result.missing).not.toBeNull();
        });
      }
    }
  });

  it("no claim time: nothing is fresh", () => {
    expect(classifyOutcome(input({ claimedAt: null, expect: DOOR, evidence: [reading("o1", DOOR.reading, "open", 5)] })).outcome).toBe("inconclusive");
  });
});

describe("expectationOf", () => {
  it("reads the two forms and refuses anything else", () => {
    expect(expectationOf({ reading: "a.b", becomes: 3 })).toEqual({ reading: "a.b", becomes: 3 });
    expect(expectationOf({ reading: "a.b", changes: true })).toEqual({ reading: "a.b", changes: true });
    expect(expectationOf(undefined)).toBeUndefined();
    expect(expectationOf({ reading: "a.b" })).toBeUndefined();
    expect(expectationOf({ reading: "a.b", becomes: 1, changes: true })).toBeUndefined();
    expect(expectationOf({ reading: "a.b", changes: false })).toBeUndefined();
    expect(expectationOf({ reading: "a.b", becomes: { x: 1 } })).toBeUndefined();
    expect(expectationOf({ reading: "", becomes: 1 })).toBeUndefined();
  });
});

describe("the device's own evidence", () => {
  it("is read from the Device_Answer at the server's time", () => {
    const response = { summary: "ok", evidence: { capability: "tuya.reading.alarm-state", value: true, before: false, at: "2026-11-21T09:00:00Z" } };
    expect(deviceReportOf(response, NOW)).toEqual({ id: null, capability: "tuya.reading.alarm-state", value: true, before: false, at: NOW, source: "device_report" });
  });

  it("is dropped when malformed", () => {
    for (const evidence of [
      "yes", [], { capability: "x.y", value: true }, { capability: "x.y", value: { a: 1 }, at: NOW }, { capability: "X Y", value: 1, at: NOW },
      { capability: "x.y", value: 1, at: "not a time" }, { capability: "x.y", value: 1, before: [1], at: NOW },
      { capability: "x.y", value: 1, at: NOW, extra: true },
    ]) {
      expect(validDeviceEvidence(evidence)).toBeNull();
      expect(deviceReportOf({ evidence }, NOW)).toBeNull();
    }
    expect(deviceReportOf(null, NOW)).toBeNull();
  });
});

describe("splitReason", () => {
  it("gives back what was found and what was missing", () => {
    const result = classifyOutcome(input({ expect: DOOR }));
    expect(splitReason(result.reason)).toEqual({ reason: "Nothing showed whether it happened.", missing: result.missing });
    expect(splitReason("Its picture came back after the command.")).toEqual({ reason: "Its picture came back after the command.", missing: null });
  });
});
