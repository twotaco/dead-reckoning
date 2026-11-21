import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DeviceCard, needsYou, tryState, WorldSetup, type MemberWorldView } from "./MakerPages.js";
import { DeviceCards, type DeviceModel } from "./Platform.js";

const NOW = new Date("2026-11-20T12:00:00.000Z");
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();

const lockModel: DeviceModel = {
  id: "tuya-door-lock", manufacturer: "Tuya", model: "Door lock", category: "Lock", connection: "vendor_cloud", connectionDetail: "",
  connections: [{ via: "cloud", summary: "Through Tuya's cloud.", reachedBy: ["gateway"], protocol: "tuya-cloud" }],
  capabilities: [], notes: "", origin: "curated", provenCapabilities: 0,
};
const boardModel: DeviceModel = { ...lockModel, id: "irobot-roomba-960", category: "Robot vacuum", connections: [{ via: "board", summary: "On a board." }] };

const cap = (name: string, kind: "sense" | "action", summary: string, patch: Record<string, unknown> = {}) =>
  ({ name, kind, summary, status: "available", detail: "", enabled: true, hidden: false, use: "in_use", verbs: [], ...patch });
const gateway = { id: "g1", name: "Study Mac", online: true, lastSeenAt: ago(3), needsUpdate: false, version: null, updateAvailable: false };
const lock = (patch: Record<string, unknown> = {}) => ({
  id: "d1", alias: "Front door", placement: "", model: { id: "tuya-door-lock", manufacturer: "Tuya", model: "Door lock", category: "Lock", connection: "vendor_cloud" },
  parts: [], mateId: null, paused: false, connected: true, lastReportedAt: ago(10), gateway, found: null, lastAction: null,
  capabilities: [
    cap("tuya.event.unlock-card", "sense", "Unlocked by card", { verbs: ["unlocks"], readingAt: ago(5), latestValue: "1" }),
    cap("tuya.event.doorbell", "sense", "Someone rang the doorbell", { verbs: ["alerts", "sounds"] }),
    cap("tuya.reading.battery-state", "sense", "Battery level", { readingAt: ago(1), latestValue: "high" }),
    cap("tuya.action.remote-unlock", "action", "Unlock the door", { verbs: ["unlocks"], enabled: false, use: "not_using", status: "unverified" }),
  ],
  ...patch,
});
const view = (devices: unknown[], role = "administrator", mates: unknown[] = []) => ({
  theme: null, platform: { name: "Animates", tagline: "" }, worlds: [], registry: [lockModel, boardModel], worldSlug: "cottage",
  smallWorld: { name: "W", description: "", mates, devices, channel: [], timeline: [], episodes: [] },
  world: { id: "w1", role, canEdit: role === "administrator", canSpeak: true, themePrompt: null, scenario: "", heartbeatMinutes: null, mode: "setup", hours: null, timeZone: "UTC" },
}) as unknown as MemberWorldView;
const render = (devices: unknown[], mates: unknown[] = []) => renderToStaticMarkup(<WorldSetup change={async () => true} view={view(devices, "administrator", mates)} />);
const cardOf = (html: string) => html.slice(html.indexOf("device-card-summary"), html.indexOf("</div></li>", html.indexOf("device-card-summary")));

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
afterEach(() => { vi.useRealTimers(); });

describe("the card is a short summary (Requirements 1, 3, 4, 5)", () => {
  it("shows the name and model, one status line, chips, one count line, the last event, and Try it and Open", () => {
    const card = cardOf(render([lock()]));
    expect(card).toContain("Front door");
    expect(card).toContain("Online, heard 3 min ago");
    expect(card).toContain("<li>Unlocks</li><li>Alerts</li><li>Sounds</li>");
    expect(card).toContain("0 of 1 actions allowed, 3 of 4 tested");
    expect(card).toContain("Unlocked by card: 1");
    expect(card).toContain(">Try it</button>");
    expect(card).toContain('href="/worlds/cottage/devices/d1"');
    expect(card).toContain(">Open</a>");
    expect(card).toContain("Shared tool");
  });

  it("draws no board line, Gateway line, capability list, switch, Hide link, safety section, or changing button", () => {
    const card = cardOf(render([lock()]));
    for (const text of ["Reached through", "Hide", "Hidden senses", "control-switch", "Return safety", "Bounded movement", "Edit", "Pause", "Remove", "Last reported", "Last reachable", "device-abilities", "Give it a character"]) {
      expect(card).not.toContain(text);
    }
    expect(card.match(/wt-status/gu)).toHaveLength(1);
  });

  it("shows the Mate living in the device without a portrait button or a description", () => {
    const mate = { id: "m1", name: "Moulder", identitySummary: "A long description of Moulder.", portraitUrl: null, bodyDeviceId: "d1" };
    const card = cardOf(render([lock({ mateId: "m1" })], [mate]));
    expect(card).toContain("Moulder");
    expect(card).not.toContain("A long description");
    expect(card).not.toContain("portrait");
  });

  it("says Nothing has happened yet when there is no event, and leaves a housekeeping reading out", () => {
    const quiet = lock({ capabilities: [cap("tuya.reading.battery-state", "sense", "Battery level", { readingAt: ago(1), latestValue: "high" })] });
    expect(cardOf(render([quiet]))).toContain("Nothing has happened yet.");
  });

  it("adds no chip for a Not using or Not on this device capability, and still shows a card with no verbs", () => {
    const none = lock({ capabilities: [
      cap("a", "sense", "A", { verbs: ["sees"], use: "not_using", enabled: false }),
      cap("b", "sense", "B", { verbs: ["hears"], use: "not_on_device", enabled: false, hidden: true }),
      cap("c", "sense", "C"),
    ] });
    const card = cardOf(render([none]));
    expect(card).not.toContain("verb-chips");
    expect(card).toContain("2 of 2 tested");
  });
});

describe("what needs the owner comes first (Requirement 2)", () => {
  it("shows nothing in the strip for an offline device: the status line says it", () => {
    const card = cardOf(render([lock({ connected: false, gateway: { ...gateway, online: false, lastSeenAt: ago(300) }, lastReportedAt: ago(300) })]));
    expect(card).toContain("Offline, last heard 5 h ago");
    expect(card).toContain('<div class="device-alerts"></div>');
  });

  it("says its login was refused, with a link to the device page", () => {
    const found = { reportedAt: ago(2), needsConfirming: false, parts: [{ model: null, candidates: [], description: "x", checks: [{ summary: "Battery", ok: false, result: "r", reason: "login" }] }] };
    const card = cardOf(render([lock({ found })]));
    expect(card).toContain("Its login was refused.");
    expect(card.indexOf("device-alert")).toBeLessThan(card.indexOf("device-row-head"));
    expect(card).toContain('href="/worlds/cottage/devices/d1"');
  });

  it("asks for the owner when a board is held, a part needs confirming, or the board is not connected", () => {
    const registry = [lockModel, boardModel];
    const roomba = lock({ model: { id: "irobot-roomba-960", manufacturer: "i", model: "r", category: "Robot", connection: null }, gateway: null, board: null });
    expect(needsYou(roomba as never, registry)).toBe(true);
    expect(needsYou(lock({ found: { reportedAt: ago(1), needsConfirming: true, parts: [] }, gateway: null }) as never, registry)).toBe(true);
    expect(needsYou(lock({ gateway: null, board: { held: { since: ago(1) }, online: true, lastSeenAt: ago(1), name: "Pi", reach: null } }) as never, registry)).toBe(true);
    expect(needsYou(lock() as never, registry)).toBe(false);
  });
});

describe("Send home follows its action's state (Requirement 5.2)", () => {
  const dock = (use: "in_use" | "not_using" | "not_on_device") => cap("local.action.dock", "action", "Go home", {
    use, enabled: use === "in_use", hidden: use === "not_on_device", action: { label: "Go home", do: "dock", returns: "nothing" },
  });
  const roomba = (use: "in_use" | "not_using" | "not_on_device") => lock({
    model: { id: "irobot-roomba-960", manufacturer: "i", model: "r", category: "Robot", connection: null },
    gateway: null, board: { online: true, lastSeenAt: ago(1), name: "Pi", reach: null, held: null }, capabilities: [dock(use)],
  });

  it("is shown when In use, switched off when Not using, and not shown when Not on this device", () => {
    expect(cardOf(render([roomba("in_use")]))).toMatch(/<button type="button" title="Stop and go back to the dock, now.">Send home/u);
    expect(cardOf(render([roomba("not_using")]))).toMatch(/disabled="" title="Switched off">Send home/u);
    expect(cardOf(render([roomba("not_on_device")]))).not.toContain("Send home");
  });

  it("tryState keeps Try it's own reasons", () => {
    expect(tryState(roomba("in_use") as never, [boardModel]).tryBlocked).toBeNull();
    expect(tryState(roomba("not_using") as never, [boardModel]).tryBlocked).toBe("Switched off. Turn it on to try it.");
    expect(tryState({ ...roomba("in_use"), paused: true } as never, [boardModel]).tryBlocked).toBe("Paused: nothing acts through it.");
  });
});

describe("who sees the card (Requirement 5.6, 5.7)", () => {
  it("shows a Member who is not the owner the card and Open, and no button that changes the device", () => {
    const html = renderToStaticMarkup(<ul><DeviceCard worldId="w1" slug="cottage" device={lock() as never} mate={undefined}
      registry={[lockModel]} change={async () => true} owner={false} /></ul>);
    expect(html).toContain("Online, heard 3 min ago");
    expect(html).toContain(">Open</a>");
    for (const text of ["Try it", "Send home", "Needs you", "login was refused"]) expect(html).not.toContain(text);
  });

  it("leaves the public World page's cards as they are: no Open link and no summary card", () => {
    const html = renderToStaticMarkup(<DeviceCards world={view([lock()], "observer") as never} />);
    expect(html).toContain("Front door");
    expect(html).not.toContain("device-card-summary");
    expect(html).not.toContain(">Open<");
  });
});
