import { describe, expect, it } from "vitest";

import { evaluateTrigger, readingAge, type CapabilityDeclaration } from "./channel.js";

const NOW = Date.parse("2026-11-19T12:00:00Z");
const minutesAgo = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const tuya = (minutes: number, extra: Record<string, unknown> = {}) => ({
  observationType: "tuya.reading.temperature",
  at: minutesAgo(1),
  sourceTime: minutesAgo(minutes),
  fact: { value: 35, deviceTime: "reported", ...extra },
});
const hot: CapabilityDeclaration[] = [{ name: "tuya.reading.temperature", kind: "read", trigger: { kind: "threshold", above: 30 } }];

describe("the age of a Tuya reading", () => {
  it("says how long ago the device reported it, from its own time", () => {
    expect(readingAge(tuya(12), NOW)).toEqual({ text: "12 minutes ago", old: false });
    expect(readingAge(tuya(60), NOW)?.text).toBe("1 hour ago");
    expect(readingAge(tuya(3 * 1440), NOW)?.text).toBe("3 days ago");
  });

  it("calls a State old past the limit, but never an Event", () => {
    expect(readingAge(tuya(181), NOW)?.old).toBe(true);
    expect(readingAge(tuya(180), NOW)?.old).toBe(false);
    expect(readingAge({ ...tuya(5000), event: true }, NOW)?.old).toBe(false);
  });

  it("ages a reading without the device's own time from when it was read, and never calls it old", () => {
    const unknown = { fact: { deviceTime: "unknown" }, at: minutesAgo(500) };
    expect(readingAge(unknown, NOW)).toEqual({ text: "8 hours ago", old: false });
  });

  it("gives no age to a reading that is not from a Tuya device", () => {
    expect(readingAge({ fact: { summary: "a deer" }, at: minutesAgo(5) }, NOW)).toBeNull();
  });
});

describe("an old reading and triggers", () => {
  it("wakes no one, while a new reading over the threshold does", () => {
    expect(evaluateTrigger(tuya(5), null, hot, {}, NOW).fires).toBe(true);
    expect(evaluateTrigger(tuya(500), null, hot, {}, NOW)).toMatchObject({ fires: false, reason: "An old reading." });
  });

  it("is unchanged when no clock is given", () => {
    expect(evaluateTrigger(tuya(500), null, hot).fires).toBe(true);
  });
});
