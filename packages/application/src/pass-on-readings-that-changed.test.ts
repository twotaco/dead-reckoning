import { describe, expect, it } from "vitest";

import { evaluateTrigger, RECENT_JUDGED, recentJudged, type CapabilityDeclaration, type TriggerJudgement, type TriggerSettings } from "./channel.js";

const NOW = Date.parse("2026-11-28T12:00:00Z");
const T1 = "2026-11-28T10:00:00.000Z";
const T2 = "2026-11-28T11:00:00.000Z";

const reading = (capability: string, value: unknown, at: string | null = T2) => ({
  observationType: "reading", fact: { capability, value }, ...(at === null ? {} : { at }),
});
const judged = (inCondition: boolean, value: string, at = T1): TriggerJudgement => ({ inCondition, value, at });

const smoke: CapabilityDeclaration = { name: "smoke", kind: "read", trigger: { kind: "threshold", above: 0 } };
const percent: CapabilityDeclaration = { name: "percent", kind: "read", trigger: { kind: "threshold", below: 20 } };
const humidity: CapabilityDeclaration = { name: "humidity", kind: "read", trigger: { kind: "threshold", below: 20, above: 80 } };
const alarm: CapabilityDeclaration = { name: "alarm", kind: "read", trigger: {
  kind: "value", watch: ["alarm"], options: ["alarm", "normal"], summary: "The alarm is sounding.", cleared: "The alarm stopped.",
} };
const battery: CapabilityDeclaration = { name: "battery", kind: "read", trigger: {
  kind: "value", watch: ["low"], options: ["low", "middle", "high"], summary: "The battery is low.", cleared: "The battery is no longer low.",
} };
const power: CapabilityDeclaration = { name: "power", kind: "read", trigger: { kind: "value" } };
const knock: CapabilityDeclaration = { name: "knock", kind: "read", trigger: { kind: "event", summary: "Knocked." } };
const all = [smoke, percent, humidity, alarm, battery, power, knock];

const decide = (capability: string, value: unknown, last: TriggerJudgement | null, settings: TriggerSettings = {}, at?: string) =>
  evaluateTrigger(reading(capability, value, at ?? T2), last, all, settings, NOW);

describe("the decision table, for a threshold and a value trigger", () => {
  it("fires Entering for a first reading in the condition, and nothing for one outside it", () => {
    expect(decide("smoke", 12, null)).toMatchObject({ fires: true, transition: "entering", reason: "That is above 0." });
    expect(decide("smoke", 0, null)).toMatchObject({ fires: false, transition: null });
    expect(decide("alarm", "alarm", null)).toMatchObject({ fires: true, transition: "entering", reason: "The alarm is sounding." });
    expect(decide("alarm", "normal", null)).toMatchObject({ fires: false, transition: null });
  });

  it("fires Entering when the reading before was outside the condition", () => {
    expect(decide("smoke", 12, judged(false, "0"))).toMatchObject({ fires: true, transition: "entering" });
    expect(decide("alarm", "alarm", judged(false, "normal"))).toMatchObject({ fires: true, transition: "entering" });
  });

  it("fires Leaving once when the reading before was in the condition", () => {
    expect(decide("smoke", 0, judged(true, "12"))).toMatchObject({ fires: true, transition: "leaving", reason: "That is no longer above 0." });
    expect(decide("alarm", "normal", judged(true, "alarm"))).toMatchObject({ fires: true, transition: "leaving", reason: "The alarm stopped." });
  });

  it("fires nothing while the reading stays where it was", () => {
    expect(decide("smoke", 0, judged(false, "0")).fires).toBe(false);
    expect(decide("smoke", 14, judged(true, "12")).fires).toBe(false);
    expect(decide("alarm", "normal", judged(false, "normal")).fires).toBe(false);
    expect(decide("alarm", "alarm", judged(true, "alarm")).fires).toBe(false);
  });

  it("returns the judgement to record, whether or not it fires, saying whether it fired", () => {
    expect(decide("smoke", 12, null).judgement).toEqual({ inCondition: true, value: "12", at: T2, fired: true, recent: [] });
    expect(decide("smoke", 0, judged(false, "0")).judgement).toEqual({ inCondition: false, value: "0", at: T2, fired: false, recent: [] });
    expect(decide("smoke", 0, judged(true, "12")).judgement).toEqual({ inCondition: false, value: "0", at: T2, fired: true, recent: [] });
    expect(decide("alarm", " Normal ", null).judgement).toEqual({ inCondition: false, value: "normal", at: T2, fired: false, recent: [] });
    expect(decide("power", "off", judged(false, "on")).judgement).toEqual({ inCondition: false, value: "off", at: T2, fired: true, recent: [] });
  });
});

describe("the reason words", () => {
  it("say which limit a threshold reading is past, and that it is no longer past it", () => {
    expect(decide("percent", 12, null).reason).toBe("That is below 20.");
    expect(decide("percent", 50, judged(true, "12")).reason).toBe("That is no longer below 20.");
  });

  it("say the matching limit of two on Entering, and that it is back between them on Leaving", () => {
    expect(decide("humidity", 86, null).reason).toBe("That is above 80.");
    expect(decide("humidity", 15, null).reason).toBe("That is below 20.");
    expect(decide("humidity", 55, judged(true, "86"))).toMatchObject({ fires: true, reason: "That is back between 20 and 80." });
  });

  it("use the registry's words for its own watched values", () => {
    expect(decide("battery", "low", null).reason).toBe("The battery is low.");
    expect(decide("battery", "high", judged(true, "low")).reason).toBe("The battery is no longer low.");
  });

  it("are made from the value when the owner chose the values, because the registry's would not be true of them", () => {
    const yours = { battery: { values: ["high", "middle"] } };
    expect(decide("battery", "High", null, yours)).toMatchObject({ fires: true, reason: "That is High." });
    expect(decide("battery", "low", judged(true, "high"), yours)).toMatchObject({ fires: true, reason: "That is no longer high or middle." });
  });

  it("say it changed for a trigger that watches for any change", () => {
    expect(decide("power", "off", judged(false, "on"))).toMatchObject({ fires: true, transition: "entering", reason: "It changed." });
  });
});

describe("a value trigger with no watched values", () => {
  it("fires when the value differs from the one before, never on the first reading, and never on a repeat", () => {
    expect(decide("power", "on", null)).toMatchObject({ fires: false, judgement: { inCondition: false, value: "on", at: T2 } });
    expect(decide("power", "off", judged(false, "on")).fires).toBe(true);
    expect(decide("power", "on", judged(false, "on")).fires).toBe(false);
    expect(decide("power", " ON ", judged(false, "on")).fires).toBe(false);
  });

  it("compares true and false as text", () => {
    expect(decide("power", true, judged(false, "true")).fires).toBe(false);
    expect(decide("power", false, judged(false, "true"))).toMatchObject({ fires: true, judgement: { value: "false" } });
  });
});

describe("comparing values", () => {
  it("ignores case and surrounding spaces", () => {
    expect(decide("alarm", "  ALARM ", null).fires).toBe(true);
    expect(decide("battery", "Low", null, { battery: { values: [" LOW "] } }).fires).toBe(true);
  });

  it("matches true and false as the words true and false", () => {
    const flag: CapabilityDeclaration = { name: "flag", kind: "read", trigger: { kind: "value", watch: ["true"], summary: "On.", cleared: "Off." } };
    expect(evaluateTrigger(reading("flag", true), null, [flag]).fires).toBe(true);
    expect(evaluateTrigger(reading("flag", false), judged(true, "true"), [flag])).toMatchObject({ fires: true, reason: "Off." });
  });

  it("treats a threshold reading with no number as outside the condition, so it can be Leaving", () => {
    expect(decide("smoke", "unknown", null).fires).toBe(false);
    expect(decide("smoke", undefined, judged(true, "12"))).toMatchObject({ fires: true, transition: "leaving", judgement: { inCondition: false, value: "" } });
  });
});

describe("the owner's settings", () => {
  it("override the registry's limits and values", () => {
    expect(decide("humidity", 86, null, { humidity: { above: 90 } }).fires).toBe(false);
    expect(decide("humidity", 92, null, { humidity: { above: 90 } }).reason).toBe("That is above 90.");
    expect(decide("battery", "low", null, { battery: { values: ["high"] } }).fires).toBe(false);
    expect(decide("battery", "high", null, { battery: { values: ["high"] } }).fires).toBe(true);
  });

  it("ignore a setting that does not fit the trigger's kind, or is malformed", () => {
    const wrong = { humidity: { values: ["86"] }, battery: { above: 1 } } as unknown as TriggerSettings;
    expect(decide("humidity", 86, null, wrong).reason).toBe("That is above 80.");
    expect(decide("battery", "low", null, wrong).reason).toBe("The battery is low.");
    const malformed = { battery: { values: "high" }, humidity: { above: "90" } } as unknown as TriggerSettings;
    expect(decide("battery", "low", null, malformed).reason).toBe("The battery is low.");
    expect(decide("humidity", 86, null, malformed).reason).toBe("That is above 80.");
    expect(decide("battery", "low", null, { battery: { values: [] } }).reason).toBe("The battery is low.");
  });

  it("fire nothing and judge nothing for a trigger turned off", () => {
    for (const name of ["smoke", "alarm", "power", "knock"]) {
      const decision = decide(name, "alarm", null, { [name]: { enabled: false } });
      expect(decision).toMatchObject({ fires: false, reason: "Turned off by the owner.", transition: null });
      expect(decision.judgement).toBeUndefined();
    }
  });
});

describe("readings that are not judged", () => {
  it("an old reading fires nothing and returns no judgement, before anything else", () => {
    const old = { observationType: "reading", at: T2, sourceTime: "2026-11-28T06:00:00.000Z", fact: { capability: "smoke", value: 12, deviceTime: "reported" } };
    const decision = evaluateTrigger(old, null, all, {}, NOW);
    expect(decision).toMatchObject({ fires: false, reason: "An old reading.", transition: null });
    expect(decision.judgement).toBeUndefined();
  });

  it("a reading that arrived no later than the one last judged fires nothing and returns no judgement", () => {
    for (const at of [T1, "2026-11-28T09:00:00.000Z"]) {
      const decision = decide("smoke", 12, judged(false, "0", T1), {}, at);
      expect(decision).toMatchObject({ fires: false, transition: null });
      expect(decision.judgement).toBeUndefined();
    }
    expect(decide("power", "off", judged(false, "on", T1), {}, T1).fires).toBe(false);
  });

  it("a reading with no time is judged, and its judgement is timed now", () => {
    const decision = evaluateTrigger(reading("smoke", 12, null), judged(false, "0"), all, {}, NOW);
    expect(decision).toMatchObject({ fires: true, judgement: { inCondition: true, value: "12", at: new Date(NOW).toISOString() } });
  });
});

describe("an Event_Trigger", () => {
  it("fires on every reading, with its summary, and returns no judgement", () => {
    for (const last of [null, judged(true, "x"), judged(false, "x", "2026-11-28T23:00:00.000Z")]) {
      const decision = decide("knock", "x", last);
      expect(decision).toEqual({ fires: true, capability: "knock", reason: "Knocked.", transition: "event" });
    }
  });
});

describe("which reading was judged", () => {
  const withId = (id: string, value: unknown, at = T2) => ({ id, observationType: "reading", at, fact: { capability: "power", value } });

  it("remembers each judged reading and whether it fired, oldest first, up to its limit", () => {
    let last: TriggerJudgement | null = null;
    for (let index = 0; index < RECENT_JUDGED + 3; index += 1) {
      const at = new Date(Date.parse(T1) + index * 1_000).toISOString();
      last = evaluateTrigger(withId(`r${index}`, index % 2 === 0 ? "on" : "off", at), last, all).judgement ?? last;
    }
    expect(last).toMatchObject({ id: `r${RECENT_JUDGED + 2}`, fired: true });
    expect(last!.recent).toHaveLength(RECENT_JUDGED);
    expect(last!.recent![0]).toEqual({ id: "r3", fired: true });
    expect(last!.recent!.at(-1)).toEqual({ id: `r${RECENT_JUDGED + 2}`, fired: true });
  });

  it("does not judge a reading again, however late its time", () => {
    const last = { ...judged(false, "on"), id: "r1", recent: [{ id: "r1", fired: true }] };
    const decision = evaluateTrigger(withId("r1", "off", "2026-11-28T23:00:00.000Z"), last, all);
    expect(decision).toMatchObject({ fires: false, reason: "Already judged." });
    expect(decision.judgement).toBeUndefined();
  });

  it("judges a different reading that arrived in the same millisecond, and not an earlier one", () => {
    const last = { ...judged(false, "on", T2), id: "r1", recent: [{ id: "r1", fired: false }] };
    expect(evaluateTrigger(withId("r2", "off", T2), last, all)).toMatchObject({ fires: true, judgement: { id: "r2", recent: [{ id: "r1", fired: false }, { id: "r2", fired: true }] } });
    expect(evaluateTrigger(withId("r0", "off", T1), last, all).judgement).toBeUndefined();
    // Without an id, the same millisecond cannot be told from the same reading: it is not judged.
    expect(evaluateTrigger(reading("power", "off", T2), last, all).judgement).toBeUndefined();
  });

  it("ignores remembered entries that are not well formed", () => {
    const stored = { ...judged(false, "on"), recent: [{ id: "r1", fired: true }, { id: 2, fired: true }, "r3", { id: "r4" }] } as unknown as TriggerJudgement;
    expect(recentJudged(stored)).toEqual([{ id: "r1", fired: true }]);
    expect(recentJudged({ ...judged(false, "on"), recent: "r1" } as unknown as TriggerJudgement)).toEqual([]);
    expect(recentJudged(null)).toEqual([]);
  });
});
