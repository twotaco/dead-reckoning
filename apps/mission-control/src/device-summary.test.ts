import { describe, expect, it } from "vitest";

import { cardSummary, isDefaultLimits, useOf, type SummaryCapability, type SummaryDevice } from "./device-summary.js";
import { capability, device } from "./device-summary-fixtures.js";

const NOW = new Date("2026-11-20T10:00:00.000Z");
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();

describe("useOf (Requirements 7.2, 7.11)", () => {
  it("reads the use the API sends, and otherwise the hidden and switch columns, hidden first", () => {
    expect(useOf({ use: "not_using", hidden: false, enabled: true })).toBe("not_using");
    expect(useOf({ hidden: true, enabled: true })).toBe("not_on_device");
    expect(useOf({ hidden: true, enabled: false })).toBe("not_on_device");
    expect(useOf({ hidden: false, enabled: false })).toBe("not_using");
    expect(useOf({ enabled: true })).toBe("in_use");
    expect(useOf({})).toBe("in_use");
  });
});

describe("the Status_Line (Requirement 1)", () => {
  const status = (extra: Partial<SummaryDevice>) => cardSummary(device(extra), NOW).status;
  it("says Paused first", () => {
    expect(status({ paused: true, connected: true, lastReportedAt: ago(1) })).toBe("Paused");
  });
  it("says Online with the newest of the board's, the Gateway's and the last report", () => {
    expect(status({ connected: true, lastReportedAt: ago(30), gateway: { lastSeenAt: ago(3) } as never })).toBe("Online, heard 3 min ago");
    expect(status({ connected: false, board: { online: true, lastSeenAt: ago(5) } as never })).toBe("Online, heard 5 min ago");
    expect(status({ connected: true, board: { online: true, lastSeenAt: ago(9) } as never, lastReportedAt: ago(2) })).toBe("Online, heard 2 min ago");
  });
  it("says Offline with when it was last heard, and Not connected yet when never", () => {
    expect(status({ lastReportedAt: ago(120) })).toBe("Offline, last heard 2 h ago");
    expect(status({ board: { online: false, lastSeenAt: ago(10) } as never })).toBe("Offline, last heard 10 min ago");
    expect(status({})).toBe("Not connected yet");
  });
});

describe("the Count_Line and chips (Requirement 3)", () => {
  it("counts actions allowed and tested, leaving Not on this device out of every count", () => {
    const summary = cardSummary(device({
      capabilities: [
        capability("a1", { kind: "action", use: "in_use", verbs: ["moves"] }),
        capability("a2", { kind: "action", use: "not_using", status: "unverified", verbs: ["unlocks"] }),
        capability("a3", { kind: "action", use: "not_on_device", verbs: ["sounds"] }),
        capability("s1", { verbs: ["sees"] }),
        capability("s2", { use: "not_on_device", hidden: true, verbs: ["hears"] }),
        capability("battery"),
      ],
    }), NOW);
    expect(summary.count).toBe("1 of 2 actions allowed, 3 of 4 tested");
    expect(summary.chips).toEqual(["sees", "moves"]);
  });
  it("leaves out the actions part with no actions, and the line with no capabilities", () => {
    expect(cardSummary(device({ capabilities: [capability("s1"), capability("s2", { status: "unverified" })] }), NOW).count).toBe("1 of 2 tested");
    expect(cardSummary(device(), NOW).count).toBeNull();
    expect(cardSummary(device({ capabilities: [capability("s", { use: "not_on_device" })] }), NOW).count).toBeNull();
  });
  it("still shows a card with no chips for a device whose entry has no verbs", () => {
    const summary = cardSummary(device({ capabilities: [capability("a", { kind: "action" }), capability("s", { verbs: undefined } as never)] }), NOW);
    expect(summary.chips).toEqual([]);
    expect(summary.count).toBe("1 of 1 actions allowed, 2 of 2 tested");
  });
});

describe("the last-event line (Requirement 4)", () => {
  const sees = (extra: Partial<SummaryCapability>) => capability("cam", { verbs: ["sees"], summary: "Motion", ...extra });
  const action = (minutes: number) => ({ summary: "Moulder was asked to drive and it did.", at: ago(minutes) }) as never;
  const last = (extra: Partial<SummaryDevice>) => cardSummary(device(extra), NOW).last;

  it("is the action when it is newer than any reading, and the reading when that is newer", () => {
    expect(last({ lastAction: action(5), capabilities: [sees({ readingAt: ago(20), latestValue: "x" })] })?.text).toBe("Moulder was asked to drive and it did.");
    expect(last({ lastAction: action(30), capabilities: [sees({ readingAt: ago(2), latestValue: "person" })] })).toEqual({ text: "Motion: person", at: ago(2) });
  });
  it("shows only the summary of a reading with no value", () => {
    expect(last({ capabilities: [sees({ readingAt: ago(2) })] })?.text).toBe("Motion");
  });
  it("is null when nothing has happened", () => {
    expect(last({ capabilities: [sees({})] })).toBeNull();
    expect(last({})).toBeNull();
  });
  it("leaves out a newer housekeeping reading, and a reading from a Not on this device capability, but keeps a Not using one", () => {
    const battery = capability("battery", { readingAt: ago(1), latestValue: "high" });
    const gone = sees({ name: "gone", use: "not_on_device", readingAt: ago(1), latestValue: "x" });
    expect(last({ lastAction: action(30), capabilities: [battery, gone] })?.at).toBe(ago(30));
    expect(last({ capabilities: [battery, gone] })).toBeNull();
    expect(last({ capabilities: [battery, sees({ use: "not_using", readingAt: ago(3), latestValue: "y" })] })?.text).toBe("Motion: y");
  });
});

describe("isDefaultLimits (Requirement 8.3, 8.4)", () => {
  const limit = (extra: object) => ({ modelDefault: 30, activeValue: 30, ...extra });
  it("is true when no value differs from the model's, and false when any does", () => {
    expect(isDefaultLimits([])).toBe(true);
    expect(isDefaultLimits([limit({}), limit({ requestedValue: null, pendingValue: null })])).toBe(true);
    expect(isDefaultLimits([limit({}), limit({ requestedValue: 40 })])).toBe(false);
    expect(isDefaultLimits([limit({ pendingValue: 20 })])).toBe(false);
    expect(isDefaultLimits([limit({ activeValue: 50 })])).toBe(false);
  });
});
