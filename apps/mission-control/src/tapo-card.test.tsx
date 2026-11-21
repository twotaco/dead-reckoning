import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GATEWAY_UPDATE_COMMAND, type GatewaySummary } from "./Gateways.js";
import { DeviceForm, TryPanel, type MemberWorldView } from "./MakerPages.js";
import { WorldSetup } from "./setup-with-device-manage.js";
import type { DeviceModel } from "./Platform.js";

const NOW = new Date("2026-11-21T12:00:00.000Z");
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();

const tapoModel: DeviceModel = {
  id: "tapo-l530e", manufacturer: "TP-Link", model: "Tapo L530E", category: "Smart colour bulb", connection: "local_bridge", connectionDetail: "",
  connections: [{ via: "wifi", summary: "Over Wi-Fi, through a gateway at home.", reachedBy: ["gateway"], protocol: "tapo-local" }],
  capabilities: [], notes: "", origin: "curated", provenCapabilities: 0,
};
const plain: DeviceModel = { ...tapoModel, id: "plain", connections: [{ via: "wifi", summary: "Wi-Fi." }] };

const BRIGHTNESS = {
  name: "tapo.action.set-brightness", summary: "Set how bright the light is.",
  action: {
    label: "setting the light to {brightness} percent", does: "Sets the brightness and turns the light on.", do: "tapo-set-brightness", returns: "reading" as const,
    settings: { brightness: { type: "number" as const, label: "Brightness", unit: "percent", min: 1, max: 100, step: 1, default: 50 } },
  },
};
const SWITCH = {
  name: "tapo.action.switch", summary: "Turn the plug on or off.",
  action: {
    label: "turning the plug {power}", does: "Turns the plug on or off.", do: "tapo-switch", returns: "reading" as const,
    settings: { power: { type: "choice" as const, label: "Power", choices: ["on", "off"], default: "on" } },
  },
};

const capability = (patch: Record<string, unknown>) => ({
  name: "tapo.reading.power", kind: "sense", summary: "Whether the light is on.", status: "unverified", detail: "", ...patch,
});
const check = (patch: Record<string, unknown>) => ({ summary: "Power", ok: true, result: "Power is on", ...patch });
const found = (checks: unknown[]) => ({ reportedAt: ago(5), needsConfirming: false, parts: [{ model: "tapo-l530e", checks }], inventory: null });
const device = (modelId: string, capabilities: unknown[], patch: Record<string, unknown> = {}) => ({
  id: "d1", alias: "Lamp", placement: "",
  model: { id: modelId, manufacturer: "TP-Link", model: "x", category: "x", connection: "local_bridge" as const },
  parts: [], mateId: null, paused: false, capabilities, lastReportedAt: null,
  gateway: { id: "g1", name: "Study Mac", online: true, lastSeenAt: ago(1), needsUpdate: false, version: null, updateAvailable: false }, ...patch,
});
const setup = (devices: unknown[]) => renderToStaticMarkup(<WorldSetup change={async () => true} view={{
  theme: null, platform: { name: "Animates", tagline: "" }, worlds: [], registry: [tapoModel, plain],
  smallWorld: { name: "W", description: "", mates: [], devices, channel: [], timeline: [], episodes: [] },
  world: { id: "w1", role: "administrator", canEdit: true, canSpeak: true, themePrompt: null, scenario: "", heartbeatMinutes: null, mode: "setup", hours: null, timeZone: "UTC" },
} as unknown as MemberWorldView} />);

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
afterEach(() => { vi.useRealTimers(); });

describe("a Tapo device's card", () => {
  it("shows the steps outside Animates only for a Tapo model that has not yet been checked, or whose login was refused", () => {
    const fresh = setup([device("tapo-l530e", [])]);
    for (const text of ["Add the device in the Tapo app", "Third-Party Compatibility", "Reserve the device", "automatic firmware updates", "broken local access before"]) {
      expect(fresh, text).toContain(text);
    }
    expect(setup([device("plain", [])])).not.toContain("Tapo app");
    const refused = setup([device("tapo-l530e", [], { found: found([check({ ok: false, result: "The Tapo login was refused.", reason: "login" })]) })]);
    expect(refused).toContain("Add the device in the Tapo app");
    const working = setup([device("tapo-l530e", [capability({ status: "available" })], { found: found([check({})]) })]);
    expect(working).not.toContain("Add the device in the Tapo app");
  });

  it("says the device does not answer only when it answered before and its last check could not reach it", () => {
    const silent = (capabilities: unknown[]) => setup([device("tapo-l530e", capabilities, {
      found: found([check({ ok: false, result: "The device did not answer.", reason: "unreachable" })]),
    })]);
    expect(silent([capability({ status: "available" })])).toContain("This device does not answer. A firmware update or a changed address are the usual causes.");
    // Never answered: no such note, only the failing check itself.
    const never = silent([capability({ status: "unverified" })]);
    expect(never).not.toContain("This device does not answer");
    expect(never).toContain("The device did not answer.");
    // Answering now: no note.
    const answering = setup([device("tapo-l530e", [capability({ status: "available" })], { found: found([check({})]) })]);
    expect(answering).not.toContain("This device does not answer");
    // A failure that is the capability's own, not a missing device, is not "does not answer".
    const own = setup([device("tapo-l530e", [capability({ status: "available" })], {
      found: found([check({ ok: false, result: "this device does not report that" })]),
    })]);
    expect(own).not.toContain("This device does not answer");
    // Not for another kind of device.
    expect(setup([device("plain", [capability({ status: "available" })], {
      found: found([check({ ok: false, result: "x", reason: "unreachable" })]),
    })])).not.toContain("This device does not answer");
  });

  it("says a Gateway that does not speak tapo-local needs updating, with the command", () => {
    const html = setup([device("tapo-l530e", [], { gateway: { id: "g1", name: "Study Mac", online: true, lastSeenAt: ago(1), needsUpdate: true, version: null, updateAvailable: false } })]);
    expect(html).toContain("Study Mac needs updating to reach this device");
    expect(html).toContain(GATEWAY_UPDATE_COMMAND);
  });

  it("shows each control with its On or Off switch, the plug's switch Off, and offers Try it only for one that is On", () => {
    const html = setup([device("tapo-l530e", [
      capability({ name: SWITCH.name, kind: "action", summary: SWITCH.summary, action: SWITCH.action, enabled: false }),
    ])]);
    expect(html).toMatch(/aria-pressed="false"[^>]*>Off</u);
    expect(html).toContain("Switched off. Turn it on to try it.");
    const on = setup([device("tapo-l530e", [capability({ name: BRIGHTNESS.name, kind: "action", summary: BRIGHTNESS.summary, action: BRIGHTNESS.action, enabled: true })])]);
    expect(on).toMatch(/aria-pressed="true"[^>]*>On</u);
    expect(on).not.toContain("Switched off");
  });
});

describe("Try it for a Tapo control", () => {
  const panel = (item: { name: string; summary: string; action: unknown }) => renderToStaticMarkup(
    <TryPanel device={device("tapo-l530e", []) as never} capabilities={[item as never]} change={async () => true} onDone={() => undefined} />);

  it("draws the bulb's brightness as a number field with its limits, from the registry entry", () => {
    const html = panel(BRIGHTNESS);
    expect(html).toContain("Try it: setting the light to 50 percent");
    expect(html).toContain('<input type="number" min="1" max="100" step="1" aria-label="Brightness" value="50"/>');
    expect(html).toContain("percent (1 to 100)");
    expect(html).toContain("It runs once, as soon as its gateway picks it up");
  });

  it("draws the plug's switch as a choice of on or off", () => {
    const html = panel(SWITCH);
    expect(html).toContain("Try it: turning the plug on");
    expect(html).toContain("<select");
    expect(html).toMatch(/<option[^>]*value="on"[^>]*>on<\/option>/u);
    expect(html).toMatch(/<option[^>]*value="off"[^>]*>off<\/option>/u);
    expect(html).not.toContain('type="number"');
  });
});

describe("choosing the Gateway for a Tapo device", () => {
  const gateway: GatewaySummary = {
    id: "g1", name: "Study Mac", computer: "macOS 11", online: true, lastSeenAt: ago(2),
    speaks: [{ protocol: "tapo-local", version: 1 }], devices: [],
  };
  const form = (modelId: string) => renderToStaticMarkup(
    <DeviceForm id="d" registry={[tapoModel, plain]} gateways={[gateway]} submitLabel="Add"
      initial={{ model: modelId, parts: [], alias: "", placement: "" }} onSubmit={async () => true} onCancel={() => undefined} />);

  it("offers the World's Gateways for a Tapo model and not for one that has none", () => {
    expect(form("tapo-l530e")).toContain("Reached through");
    expect(form("tapo-l530e")).toContain(">Study Mac<");
    expect(form("plain")).not.toContain("Reached through");
  });
});
