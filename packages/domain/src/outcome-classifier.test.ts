import { describe, expect, it } from "vitest";

import {
  ALREADY_THERE_REASON,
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

function report(capability: string, before: unknown, value: unknown, seconds: number, wanted?: unknown): EvidenceItem {
  return { id: null, capability, value, before, at: at(seconds), source: "device_report", ...(wanted === undefined ? {} : { wanted }) };
}

function input(overrides: Partial<ClassifyInput>): ClassifyInput {
  return { commandStatus: "sent", claimedAt: CLAIMED, finishedAt: NOW, now: NOW, within: 0, returns: "nothing", evidence: [], ...overrides };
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
    const result = classifyOutcome(input({ expect: DOOR, within: 30, now: at(20), evidence: [reading("o1", DOOR.reading, "closed", 10)] }));
    expect(result.outcome).toBe("inconclusive");
    expect(result.missing).toBe("a reading of door.reading.state after the command");
  });

  it("becomes missed is failed once within has passed, citing the latest reading in the window (3.1, 3.3)", () => {
    const miss = reading("o2", DOOR.reading, "closed", 25);
    const result = classifyOutcome(input({ expect: DOOR, within: 30, now: at(31), evidence: [reading("o1", DOOR.reading, "closed", 10), miss] }));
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
    expect(classifyOutcome(input({ expect: { reading: "plug.reading.on", changes: true }, within: 10, now: at(5), evidence: [same] })).outcome).toBe("inconclusive");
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

  it("without an Expectation, the device's own before-and-after counts only when it changed to the value asked for (5.6)", () => {
    const changed = report("alarm.reading.muted", false, true, 3, true);
    expect(classifyOutcome(input({ evidence: [changed] }))).toMatchObject({ outcome: "successful", cited: [changed] });
    expect(classifyOutcome(input({ evidence: [report("alarm.reading.muted", true, true, 3, true)] })).outcome).toBe("inconclusive");
    // A change to something other than what was asked for, or with nothing asked for, shows nothing (review finding 3).
    expect(classifyOutcome(input({ evidence: [report("alarm.reading.muted", true, false, 3, true)] })).outcome).toBe("inconclusive");
    expect(classifyOutcome(input({ evidence: [report("alarm.reading.muted", false, true, 3)] })).outcome).toBe("inconclusive");
    expect(classifyOutcome(input({ evidence: [{ id: null, capability: "alarm.reading.muted", value: true, at: at(3), source: "device_report" }] })).outcome)
      .toBe("inconclusive");
  });

  it("returns a picture and the linked picture arrives: successful, citing it (2.3)", () => {
    const picture = reading("o1", "pi.camera.frame-observation", null, 8, { answersAction: true });
    const result = classifyOutcome(input({ returns: "picture", within: 30, evidence: [reading("o0", "pi.sound.level", 3, 2), picture] }));
    expect(result).toEqual({ outcome: "successful", reason: "Its picture came back after the command.", cited: [picture], missing: null });
  });

  it("returns a picture and only a reading, or another picture, arrives: inconclusive, naming the picture", () => {
    const routine = reading("o2", "pi.camera.frame-observation", null, 5);
    const result = classifyOutcome(input({ returns: "picture", within: 30, evidence: [reading("o0", "pi.sound.level", 3, 2), routine] }));
    expect(result).toEqual({ outcome: "inconclusive", reason: "Nothing came back from the device after the command. Missing: the device's own picture after the command.", cited: [], missing: "the device's own picture after the command" });
  });

  it("returns a reading or a path: only its linked answer, or a reading of the capability that answers it, counts (2.3)", () => {
    expect(classifyOutcome(input({ returns: "reading", evidence: [reading("o1", "tapo.reading.power", true, 2, { answersAction: true })] })).outcome).toBe("successful");
    expect(classifyOutcome(input({ returns: "path", answeredBy: "robot.path", evidence: [reading("o1", "robot.path", [], 200)] })).outcome).toBe("successful");
    // Any other reading of the device, such as a status heartbeat, shows nothing about this action (review finding 1).
    expect(classifyOutcome(input({ returns: "reading", evidence: [reading("o1", "tapo.reading.power", true, 2)] })).outcome).toBe("inconclusive");
    expect(classifyOutcome(input({ returns: "path", answeredBy: "robot.path", evidence: [reading("o1", "robot.state", "run", 20)] })).outcome).toBe("inconclusive");
  });

  describe("an expected value taken from the command's own settings", () => {
    const POWER = { reading: "plug.reading.power", becomes: "{power}" } as const;

    it("is met by a reading of the value the command asked for: a switch's on and off match true and false", () => {
      const on = reading("o1", "plug.reading.power", true, 3, { answersAction: true });
      expect(classifyOutcome(input({ expect: POWER, within: 10, settings: { action: "switch", power: "on" }, evidence: [on] })))
        .toMatchObject({ outcome: "successful", cited: [on], reason: "A reading after the command showed plug.reading.power as on." });
    });

    it("is never met by the other value: inconclusive before the device's time, failed after it (the stuck relay)", () => {
      // As the Gateway does it: its one fresh reading, the linked answer, about 2 seconds after the claim; the result at 3 s.
      const stuck = reading("o1", "plug.reading.power", true, 2, { answersAction: true });
      const timing = { expect: POWER, within: 10, settings: { action: "switch", power: "off" }, finishedAt: at(3), evidence: [stuck] };
      expect(classifyOutcome(input({ ...timing, now: at(3) })).outcome).toBe("inconclusive");
      expect(classifyOutcome(input({ ...timing, now: at(43) })))
        .toEqual({ outcome: "failed", reason: "A reading after the command showed plug.reading.power as true, not off.", cited: [stuck], missing: null });
    });

    it("never lets a later action's answer, or a reading after the window, settle this action (review finding B)", () => {
      const timing = { expect: POWER, within: 10, settings: { action: "switch", power: "off" }, finishedAt: at(3), now: at(43) };
      const stuck = reading("o1", "plug.reading.power", true, 2, { answersAction: true });
      // A retry 30 s later works; its answer names the retry, and comes after this action's window anyway.
      const retry = reading("o2", "plug.reading.power", false, 33, { answersOtherAction: true });
      expect(classifyOutcome(input({ ...timing, evidence: [stuck, retry] }))).toMatchObject({ outcome: "failed", cited: [stuck] });
      // A person turning it off by hand after the window does not count either.
      const byHand = reading("o3", "plug.reading.power", false, 20);
      expect(classifyOutcome(input({ ...timing, evidence: [stuck, byHand] }))).toMatchObject({ outcome: "failed", cited: [stuck] });
      // Inside the window, a reading of the asked-for value counts.
      const inWindow = reading("o4", "plug.reading.power", false, 9);
      expect(classifyOutcome(input({ ...timing, evidence: [stuck, inWindow] }))).toMatchObject({ outcome: "successful", cited: [inWindow] });
    });

    it("lets a matching reading win over one that does not match", () => {
      const result = classifyOutcome(input({ expect: POWER, within: 10, settings: { power: "on" },
        evidence: [reading("o1", "plug.reading.power", false, 12), reading("o2", "plug.reading.power", true, 14)] }));
      expect(result).toMatchObject({ outcome: "successful", cited: [expect.objectContaining({ id: "o2" })] });
    });

    it("compares a number within its tolerance", () => {
      const level = { reading: "light.reading.brightness", becomes: "{brightness}", tolerance: 1 } as const;
      const at50 = { brightness: 50 };
      expect(classifyOutcome(input({ expect: level, within: 10, settings: at50, evidence: [reading("o1", level.reading, 51, 3)] })).outcome).toBe("successful");
      expect(classifyOutcome(input({ expect: level, within: 10, settings: at50, evidence: [reading("o1", level.reading, 53, 12)] })).outcome).toBe("failed");
      expect(classifyOutcome(input({ expect: { ...level, tolerance: 0 }, within: 10, settings: at50, evidence: [reading("o1", level.reading, 51, 12)] })).outcome).toBe("failed");
    });

    it("compares an object reading field by field with matches", () => {
      const aim = { reading: "cam.reading.position", matches: { pan: "{pan}", tilt: "{tilt}" }, tolerance: 2 } as const;
      const asked = { pan: 30, tilt: -10 };
      const close = reading("o1", aim.reading, { pan: 31, tilt: -9, zoom: 1 }, 4);
      expect(classifyOutcome(input({ expect: aim, within: 10, settings: asked, evidence: [close] })))
        .toMatchObject({ outcome: "successful", reason: "A reading after the command showed cam.reading.position as pan 30, tilt -10." });
      const off = reading("o2", aim.reading, { pan: 30, tilt: 5 }, 12);
      expect(classifyOutcome(input({ expect: aim, within: 10, settings: asked, evidence: [off] })).outcome).toBe("failed");
      expect(classifyOutcome(input({ expect: aim, within: 10, settings: asked, evidence: [reading("o3", aim.reading, 30, 12)] })).outcome).toBe("failed");
    });

    it("is inconclusive when the command did not carry the setting it names", () => {
      expect(classifyOutcome(input({ expect: POWER, within: 10, settings: {}, evidence: [reading("o1", "plug.reading.power", true, 3)] })))
        .toMatchObject({ outcome: "inconclusive", missing: "the value the command asked for" });
    });

    it("drops a device report that already showed the asked-for value before the command (2.5)", () => {
      expect(classifyOutcome(input({ expect: POWER, within: 10, settings: { power: "on" },
        evidence: [report("plug.reading.power", true, true, 3)] })).outcome).toBe("inconclusive");
    });
  });

  it("counts the action's own answer dated up to 5 seconds before the claim when it arrived after it (a slow clock), and nothing else", () => {
    const slow = reading("o1", DOOR.reading, "open", -3, { receivedAt: at(2), answersAction: true });
    expect(classifyOutcome(input({ expect: DOOR, evidence: [slow] })).outcome).toBe("successful");
    expect(classifyOutcome(input({ expect: DOOR, evidence: [{ ...slow, at: at(-30) }] })).outcome).toBe("inconclusive");
    expect(classifyOutcome(input({ expect: DOOR, evidence: [{ ...slow, receivedAt: at(-1) }] })).outcome).toBe("inconclusive");
    // Any other reading dated before the claim (the plug already off; the last run's path) uses the claim as a strict cutoff.
    expect(classifyOutcome(input({ expect: DOOR, evidence: [reading("o1", DOOR.reading, "open", -3, { receivedAt: at(2) })] })).outcome).toBe("inconclusive");
  });

  it("trusts a device report's asked-for value only when the stored command agrees (review finding 3)", () => {
    const muted = report("alarm.reading.muted", false, true, 3, true);
    expect(classifyOutcome(input({ settings: { action: "tuya-command", code: "muffling", value: true }, evidence: [muted] })).outcome).toBe("successful");
    expect(classifyOutcome(input({ settings: { action: "tuya-command", code: "muffling", value: false }, evidence: [muted] })).outcome).toBe("inconclusive");
    // A command that only asks for something to happen (an unlock) wants it done.
    const unlocked = report("lock.event.unlock", false, true, 3, true);
    expect(classifyOutcome(input({ settings: { action: "tuya-operation", operation: "door-lock-remote-unlock" }, evidence: [unlocked] })).outcome).toBe("successful");
  });

  it("keeps every reason within 500 characters, however long the reading", () => {
    const long = "x".repeat(2_000);
    const result = classifyOutcome(input({ expect: { reading: "a.reading.b", becomes: long }, within: 0, evidence: [reading("o1", "a.reading.b", `${long}y`, 3)] }));
    expect(result.outcome).toBe("failed");
    expect(result.reason.length).toBeLessThanOrEqual(500);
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
    expect(expectationOf({ reading: "a.b", becomes: "{x}", tolerance: 1 })).toEqual({ reading: "a.b", becomes: "{x}", tolerance: 1 });
    expect(expectationOf({ reading: "a.b", matches: { pan: "{pan}", tilt: 0 } })).toEqual({ reading: "a.b", matches: { pan: "{pan}", tilt: 0 } });
    expect(expectationOf({ reading: "a.b", matches: {} })).toBeUndefined();
    expect(expectationOf({ reading: "a.b", matches: { pan: [1] } })).toBeUndefined();
    expect(expectationOf({ reading: "a.b", becomes: 1, tolerance: -1 })).toBeUndefined();
    expect(expectationOf({ reading: "a.b", changes: true, tolerance: 1 })).toBeUndefined();
  });
});

describe("the device's own evidence", () => {
  it("is read from the Device_Answer at the server's time", () => {
    const response = { summary: "ok", evidence: { capability: "tuya.reading.alarm-state", value: true, before: false, wanted: true, at: "2026-11-21T09:00:00Z" } };
    expect(deviceReportOf(response, NOW)).toEqual({ id: null, capability: "tuya.reading.alarm-state", value: true, before: false, wanted: true, at: NOW, source: "device_report" });
  });

  it("is dropped when malformed", () => {
    for (const evidence of [
      "yes", [], { capability: "x.y", value: true }, { capability: "x.y", value: { a: { b: 1 } }, at: NOW }, { capability: "X Y", value: 1, at: NOW },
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
    // Only an inconclusive reason has a missing part, whatever words a reading put in another one.
    expect(splitReason("A reading showed x as a Missing: b.", "successful")).toEqual({ reason: "A reading showed x as a Missing: b.", missing: null });
  });
});

// Steer gateway cameras, Requirement 8: a look is judged by where the camera reads it points after the move.
describe("a camera look, judged by the position read back", () => {
  const AIM = { reading: "cam.reading.position", matches: { pan: "{pan}", tilt: "{tilt}" }, tolerance: 0.03 } as const;
  const LOOK = { action: "camera-look", view: "the gate", seconds: 30, pan: 0.5, tilt: -0.2 };
  const look = (evidence: readonly EvidenceItem[], extra: Partial<ClassifyInput> = {}) =>
    classifyOutcome(input({ expect: AIM, within: 40, returns: "picture", settings: LOOK, evidence, ...extra }));
  const moved = (pan: number, tilt: number, seconds = 8, before = { pan: 0, tilt: 0 }) =>
    report(AIM.reading, before, { pan, tilt }, seconds, { pan: 0.5, tilt: -0.2 });

  it("is successful when the position read after the move matches within the tolerance (8.4)", () => {
    const after = moved(0.51, -0.19);
    expect(look([after])).toMatchObject({ outcome: "successful", cited: [after],
      reason: "A reading after the command showed cam.reading.position as pan 0.5, tilt -0.2." });
  });

  it("cites the still that answers the look beside the reading that decided it (8.2 b, 8.4)", () => {
    const after = moved(0.5, -0.2);
    const still = reading("s1", "cam.reading.still", null, 9, { answersAction: true });
    const result = look([after, still]);
    expect(result).toMatchObject({ outcome: "successful", cited: [after, still] });
    expect(citedObservationIds(result)).toEqual(["s1"]);
    // An entry that returns nothing cites only the reading.
    expect(look([after, still], { returns: "nothing" }).cited).toEqual([after]);
  });

  it("is not successful from a still alone, or from the camera taking the move (8.7)", () => {
    const still = reading("s1", "cam.reading.still", null, 9, { answersAction: true });
    expect(look([still], { now: at(20) }).outcome).toBe("inconclusive");
    expect(look([], { deviceSaid: "successful" })).toMatchObject({ outcome: "inconclusive", reason: expect.stringContaining(UNBACKED_SUCCESS_REASON) });
  });

  it("is failed once its time has passed with the position somewhere else, and not before (8.5)", () => {
    expect(look([moved(0.3, -0.2, 41)]).outcome).toBe("failed");
    expect(look([reading("p1", AIM.reading, { pan: 0.3, tilt: -0.2 }, 12)], { now: at(20) }).outcome).toBe("inconclusive");
  });

  it("is inconclusive when no position was read after the move (8.5)", () => {
    expect(look([])).toMatchObject({ outcome: "inconclusive", missing: "a reading of cam.reading.position after the command" });
  });

  it("is inconclusive, saying so, when the camera already pointed there before the move (8.6)", () => {
    const already = moved(0.5, -0.2, 8, { pan: 0.49, tilt: -0.21 });
    const observed = reading("p1", AIM.reading, { pan: 0.5, tilt: -0.2 }, 9);
    expect(look([already, observed])).toEqual({
      outcome: "inconclusive", reason: `${ALREADY_THERE_REASON} Missing: a change the command made.`, cited: [], missing: "a change the command made",
    });
  });

  it("wins with a match even when a later reading shows the patrol moved it away", () => {
    const after = moved(0.5, -0.2, 8);
    const patrol = reading("p2", AIM.reading, { pan: -0.7, tilt: -0.2 }, 50);
    expect(look([after, patrol])).toMatchObject({ outcome: "successful", cited: [after] });
  });

  it("is inconclusive when the command does not carry the pan and tilt its Expectation names", () => {
    expect(look([moved(0.5, -0.2)], { settings: { action: "camera-look", view: "the gate" } }))
      .toMatchObject({ outcome: "inconclusive", missing: "the value the command asked for" });
  });

  it("reads a device report whose values are named plain fields, and nothing nested", () => {
    const evidence = { capability: "cam.reading.position", value: { pan: 0.5, tilt: -0.2 }, before: { pan: 0, tilt: 0 }, at: NOW };
    expect(validDeviceEvidence(evidence)).toEqual(evidence);
    expect(validDeviceEvidence({ ...evidence, value: { pan: [1] } })).toBeNull();
    expect(validDeviceEvidence({ ...evidence, value: {} })).toBeNull();
    expect(validDeviceEvidence({ ...evidence, value: Object.fromEntries(Array.from({ length: 11 }, (_, n) => [`f${n}`, n])) })).toBeNull();
  });

  it("a changes Expectation compares a field reading field by field", () => {
    const changes = { reading: AIM.reading, changes: true } as const;
    expect(classifyOutcome(input({ expect: changes, within: 10, evidence: [report(AIM.reading, { pan: 0, tilt: 0 }, { pan: 0, tilt: 0 }, 12)] })).outcome).toBe("failed");
    expect(classifyOutcome(input({ expect: changes, within: 10, evidence: [report(AIM.reading, { pan: 0, tilt: 0 }, { pan: 0.1, tilt: 0 }, 3)] })).outcome).toBe("successful");
  });
});
