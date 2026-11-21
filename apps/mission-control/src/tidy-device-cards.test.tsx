import * as fc from "fast-check";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cardRows, type CardCapability } from "./card-rows.js";
import { gatewayLoginCommand, needsLogin } from "./Gateways.js";
import { type MemberWorldView } from "./MakerPages.js";
import { WorldSetup } from "./setup-with-device-manage.js";
import type { DeviceModel, FoundParts } from "./Platform.js";

const NOW = new Date("2026-11-20T12:00:00.000Z");
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();

const lockModel: DeviceModel = {
  id: "tuya-door-lock", manufacturer: "Tuya", model: "Door lock", category: "Lock", connection: "vendor_cloud", connectionDetail: "",
  connections: [{ via: "cloud", summary: "Through Tuya's cloud.", reachedBy: ["gateway"], protocol: "tuya-cloud" }],
  capabilities: [], notes: "", origin: "curated", provenCapabilities: 0,
};
const boardModel: DeviceModel = { ...lockModel, id: "irobot-roomba-960", connections: [{ via: "board", summary: "On a board." }] };

const sense = (name: string, summary: string, patch: Partial<CardCapability> = {}): CardCapability => ({
  name, kind: "sense", summary, status: "available", detail: "", ...patch,
});
const unlock = (method: string, patch: Partial<CardCapability> = {}) =>
  sense(`tuya.event.unlock-${method.replaceAll(" ", "-")}`, `Unlocked by ${method}`, { reports: "event",
    card: { group: "unlocks", groupLabel: "Unlocks", method }, ...patch });
/** The lock's capabilities as the registry entry in migration 062 describes them. */
const lockCapabilities = (patch: Record<string, Partial<CardCapability>> = {}): CardCapability[] => [
  unlock("fingerprint", patch["fingerprint"]),
  unlock("password", { readingAt: ago(5), latestValue: "1", ...patch["password"] }),
  unlock("temporary code", { readingAt: ago(60), latestValue: "7", ...patch["temporary code"] }),
  unlock("card"),
  unlock("app"),
  sense("tuya.event.lock-alarm", "The lock raised an alarm", { reports: "event", card: { group: "alarms", groupLabel: "Alarms", method: "alarm" } }),
  sense("tuya.reading.battery-state", "Battery level"),
  { name: "tuya.action.remote-unlock", kind: "action", summary: "Unlock the door", status: "unverified", detail: "", enabled: false },
  sense("tuya.event.doorbell", "Someone rang the doorbell", { card: { more: true }, ...patch["doorbell"] }),
  sense("tuya.event.hijack", "A duress code was used", { card: { more: true } }),
  sense("tuya.event.unlock-request", "Someone asked to be let in", { card: { more: true } }),
];

const gateway = { id: "g1", name: "Study Mac", online: true, lastSeenAt: ago(1), needsUpdate: false, version: null, updateAvailable: false };
const round = (checks: readonly Readonly<{ ok: boolean; reason?: "unreachable" | "login"; result?: string }>[]): FoundParts => ({
  reportedAt: ago(2), needsConfirming: false,
  parts: [{ model: null, candidates: [], description: "Front door", checks: checks.map((check) => ({ summary: "Battery", result: "r", ...check })) }],
});
const device = (patch: Record<string, unknown> = {}) => ({
  id: "d1", alias: "Front door", placement: "",
  model: { id: "tuya-door-lock", manufacturer: "Tuya", model: "Door lock", category: "Lock", connection: "vendor_cloud" as const },
  parts: [], mateId: null, paused: false, capabilities: lockCapabilities(), lastReportedAt: null, gateway, connected: true, ...patch,
});
const render = (devices: unknown[]) => renderToStaticMarkup(<WorldSetup change={async () => true} view={{
  theme: null, platform: { name: "Animates", tagline: "" }, worlds: [], registry: [lockModel, boardModel],
  smallWorld: { name: "W", description: "", mates: [], devices, channel: [], timeline: [], episodes: [] },
  world: { id: "w1", role: "administrator", canEdit: true, canSpeak: true, themePrompt: null, scenario: "", heartbeatMinutes: null, mode: "setup", hours: null, timeZone: "UTC" },
} as unknown as MemberWorldView} />);
const loginLine = gatewayLoginCommand("Front door").replaceAll("'", "&#x27;");

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
afterEach(() => { vi.useRealTimers(); });

describe("a connected Gateway device (Requirement 1.2, 1.3)", () => {
  it("shows each capability's own status", () => {
    const html = render([device({ found: round([{ ok: true }]), capabilities: [sense("tuya.reading.battery-state", "Battery level")] })]);
    expect(html).toContain("cap-available");
    expect(html).not.toContain("cap-not_connected");
  });

  it("shows Not connected when the server says so", () => {
    const html = render([device({ connected: false, found: round([{ ok: false }]),
      capabilities: [sense("tuya.reading.battery-state", "Battery level", { status: "not_connected" })] })]);
    expect(html).toContain("cap-not_connected");
  });
});

describe("login and setup help only when needed (Requirement 3)", () => {
  it("shows the login command and the Tuya steps before any round, and after a round refused for its login", () => {
    for (const found of [null, round([{ ok: false, reason: "login" }])]) {
      const html = render([device({ found })]);
      expect(html).toContain(loginLine);
      expect(html).toContain("Create a Tuya developer account");
    }
  });

  it("shows neither, and no Enter its login again fold, after a passing round or one that could not reach the device", () => {
    for (const checks of [[{ ok: true }], [{ ok: false, reason: "unreachable" as const, result: "Couldn't reach Tuya's cloud." }], [{ ok: false }]]) {
      const html = render([device({ found: round(checks) })]);
      expect(html).not.toContain(loginLine);
      expect(html).not.toContain("Enter its login");
      expect(html).not.toContain("Create a Tuya developer account");
      expect(html).toContain("Reached through Study Mac");
    }
    // A failing check is still shown with its reason.
    expect(render([device({ found: round([{ ok: false, reason: "unreachable", result: "Couldn't reach Tuya's cloud." }]) })]))
      .toContain("Couldn&#x27;t reach Tuya&#x27;s cloud.");
  });

  it("needsLogin reads only the login reason", () => {
    expect(needsLogin({ found: null })).toBe(true);
    expect(needsLogin({ found: round([{ ok: false, reason: "login" }]) })).toBe(true);
    expect(needsLogin({ found: round([{ ok: false, reason: "unreachable" }]) })).toBe(false);
    expect(needsLogin({ found: round([{ ok: true }]) })).toBe(false);
  });
});

describe("the lock's senses, grouped (Requirement 4)", () => {
  it("shows one Unlocks row with the newest event, Alarms, the battery and remote unlock, and More", () => {
    const html = render([device({ found: round([{ ok: true }]) })]);
    expect(html).toContain("Unlocks: by password, member 1");
    expect(html.match(/Unlocks:/gu)).toHaveLength(1);
    expect(html).toContain("Alarms: Nothing reported yet");
    expect(html).toContain("Senses battery level");
    expect(html).toContain("Can unlock the door");
    expect(html).toContain("More (3)");
    const more = html.slice(html.indexOf("More (3)"));
    for (const text of ["someone rang the doorbell", "a duress code was used", "someone asked to be let in"]) expect(more).toContain(text);
    expect(html).not.toContain("Senses unlocked by fingerprint");
  });

  it("says Nothing reported yet for a group with no event", () => {
    const layout = cardRows(lockCapabilities({ password: { readingAt: null, latestValue: null }, "temporary code": { readingAt: null, latestValue: null } }));
    expect(layout.rows.find((row) => row.kind === "group" && row.group === "unlocks")).toMatchObject({ text: "Nothing reported yet", at: null });
  });

  it("groups a camera-shaped entry the same way, with no device named in code", () => {
    const camera = [
      sense("rtsp.frame-observation", "Takes a picture", { card: { group: "sight", groupLabel: "Sight", method: "still" }, readingAt: ago(3) }),
      sense("onvif.event-observation", "Senses motion", { card: { group: "sight", groupLabel: "Sight", method: "motion" }, readingAt: ago(1) }),
      sense("onvif.tamper", "Senses tampering", { card: { more: true } }),
    ];
    const layout = cardRows(camera);
    expect(layout.rows).toEqual([expect.objectContaining({ kind: "group", label: "Sight", text: "by motion" })]);
    expect(layout.more.map((item) => item.name)).toEqual(["onvif.tamper"]);
  });
});

describe("hiding a sense (Requirement 5.2, 5.8)", () => {
  it("moves the doorbell to Hidden senses, with Show", () => {
    const html = render([device({ found: round([{ ok: true }]), capabilities: lockCapabilities({ doorbell: { hidden: true } }) })]);
    expect(html).toContain("More (2)");
    expect(html).toContain("Hidden senses (1)");
    const hidden = html.slice(html.indexOf("Hidden senses (1)"));
    expect(hidden).toContain("Someone rang the doorbell");
    expect(hidden).toContain(">Show<");
  });

  it("offers Hide on a sense and none on a Control", () => {
    const html = render([device({ found: round([{ ok: true }]), capabilities: [
      sense("tuya.reading.battery-state", "Battery level"),
      { name: "tuya.action.remote-unlock", kind: "action", summary: "Unlock the door", status: "unverified", detail: "" },
    ] })]);
    expect(html.match(/>Hide</gu)).toHaveLength(1);
  });

  it("names each Hide and Show button for the sense it acts on", () => {
    const html = render([device({ found: round([{ ok: true }]), capabilities: lockCapabilities({ doorbell: { hidden: true } }) })]);
    expect(html).toContain('aria-label="Hide Battery level"');
    expect(html).toContain('aria-label="Hide fingerprint"');
    expect(html).toContain('aria-label="Show Someone rang the doorbell"');
  });

  it("drops a group's row when every sense in it is hidden", () => {
    const hiddenAll = lockCapabilities().map((item) => (item.card?.group === "alarms" ? { ...item, hidden: true } : item));
    expect(render([device({ found: round([{ ok: true }]), capabilities: hiddenAll })])).not.toContain("Alarms:");
  });
});

describe("Looks right (Requirement 2.3, 2.4)", () => {
  const found = (needsConfirming: boolean) => ({ ...round([{ ok: true }]),
    needsConfirming, parts: [{ model: { id: "irobot-roomba-960", manufacturer: "iRobot", model: "Roomba 960" }, candidates: [], description: "Roomba",
      checks: [{ summary: "Battery", ok: false, result: "Didn't answer." }] }] });
  const board = (needsConfirming: boolean) => device({
    gateway: null, board: { name: "Pi", online: true, lastSeenAt: ago(1) }, model: { ...device().model, id: "irobot-roomba-960" },
    capabilities: [], found: found(needsConfirming),
  });

  it("is never offered for a Gateway device", () => {
    expect(render([device({ found: found(true) })])).not.toContain("Looks right");
  });

  it("is not offered for a board whose checks changed but whose parts did not, and is offered when they changed", () => {
    expect(render([board(false)])).not.toContain("Looks right");
    expect(render([board(true)])).toContain("Looks right");
  });
});

describe("Property 4: every shown sense appears exactly once, and no hidden sense appears", () => {
  const capability = fc.record({
    name: fc.uuid(),
    hidden: fc.boolean(),
    card: fc.option(fc.record({
      group: fc.option(fc.constantFrom("unlocks", "alarms", "sight"), { nil: undefined }),
      groupLabel: fc.constant("Label"),
      method: fc.constantFrom("password", "card"),
      more: fc.boolean(),
    }), { nil: undefined }),
    readingAt: fc.option(fc.integer({ min: 0, max: 100_000 }).map((minutes) => ago(minutes)), { nil: null }),
  }).map(({ card, ...rest }): CardCapability => ({
    ...sense(rest.name, "A sense", { hidden: rest.hidden, readingAt: rest.readingAt }),
    ...(card === undefined ? {} : { card: Object.fromEntries(Object.entries(card).filter(([, value]) => value !== undefined)) }),
  }));

  it("holds for any list of senses", () => {
    fc.assert(fc.property(fc.uniqueArray(capability, { selector: (item) => item.name, maxLength: 20 }), (list) => {
      const layout = cardRows(list);
      const placed = [
        ...layout.rows.flatMap((row) => (row.kind === "plain" ? [row.capability] : row.members)),
        ...layout.more,
      ].map((item) => item.name);
      const shown = list.filter((item) => item.hidden !== true).map((item) => item.name);
      expect([...placed].sort()).toEqual([...shown].sort());
      expect(new Set(placed).size).toBe(placed.length);
      expect(layout.hidden.map((item) => item.name).sort()).toEqual(list.filter((item) => item.hidden === true).map((item) => item.name).sort());
    }));
  });
});
