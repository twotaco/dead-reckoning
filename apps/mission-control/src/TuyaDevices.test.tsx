import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { gatewayBody, GatewayMapping, GATEWAY_UPDATE_COMMAND, type GatewayDraft } from "./Gateways.js";
import { capabilityBody, WorldSetup, type MemberWorldView } from "./MakerPages.js";
import { readingAge, type ConnectionProtocol, type DeviceModel } from "./Platform.js";

const NOW = new Date("2026-11-19T12:00:00.000Z");
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();
const noop = () => undefined;

const tuyaProtocol: ConnectionProtocol = {
  slug: "tuya-cloud", version: 1, name: "Tuya cloud", summary: "Smart Life devices.",
  features: {
    "status:*": { kind: "reading", summary: "A Tuya status code." },
    "command:*": { kind: "action", summary: "A Tuya command code." },
    "operation:door-lock-remote-unlock": { kind: "action", summary: "Remote unlock." },
  },
  connectionFields: {}, settings: {},
};
const tuyaModel: DeviceModel = {
  id: "tuya-door-lock", manufacturer: "Tuya", model: "Door lock", category: "Lock", connection: "vendor_cloud", connectionDetail: "",
  connections: [{ via: "cloud", summary: "Through Tuya's cloud.", reachedBy: ["gateway"], protocol: "tuya-cloud" }],
  capabilities: [], notes: "", origin: "curated", provenCapabilities: 0,
};
const other: DeviceModel = { ...tuyaModel, id: "plain", connections: [{ via: "wifi", summary: "Wi-Fi." }] };

const capability = (patch: Record<string, unknown>) => ({
  name: "tuya.reading.temperature", kind: "sense", summary: "Temperature", status: "unverified", detail: "", ...patch,
});
const device = (modelId: string, capabilities: unknown[], patch: Record<string, unknown> = {}) => ({
  id: "d1", alias: "Front door", placement: "",
  model: { id: modelId, manufacturer: "Tuya", model: "x", category: "x", connection: "vendor_cloud" as const },
  parts: [], mateId: null, paused: false, capabilities, lastReportedAt: null,
  gateway: { id: "g1", name: "Study Mac", online: true, lastSeenAt: ago(1), needsUpdate: false, version: null, updateAvailable: false }, ...patch,
});
const setup = (devices: unknown[]) => renderToStaticMarkup(<WorldSetup change={async () => true} view={{
  theme: null, platform: { name: "Animates", tagline: "" }, worlds: [], registry: [tuyaModel, other],
  smallWorld: { name: "W", description: "", mates: [], devices, channel: [], timeline: [], episodes: [] },
  world: { id: "w1", role: "administrator", canEdit: true, canSpeak: true, themePrompt: null, scenario: "", heartbeatMinutes: null, mode: "setup", hours: null, timeZone: "UTC" },
} as unknown as MemberWorldView} />);

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
afterEach(() => { vi.useRealTimers(); });

describe("a Tuya device's card", () => {
  it("shows the steps outside Animates, only for a Tuya model", () => {
    const html = setup([device("tuya-door-lock", [])]);
    for (const text of ["Create a Tuya developer account", "Link your Smart Life account", "renewed every few months"]) expect(html, text).toContain(text);
    expect(setup([device("plain", [])])).not.toContain("Tuya developer account");
  });

  it("says remote unlock works only while someone is at the lock", () => {
    const html = setup([device("tuya-door-lock", [capability({ name: "tuya.action.remote-unlock", kind: "action", summary: "Unlock the door.", enabled: false })])]);
    expect(html).toContain("works only while someone is at the lock with its keypad awake");
    expect(setup([device("tuya-door-lock", [])])).not.toContain("keypad awake");
  });

  it("shows each Reading's age, and calls an old State old but never an Event", () => {
    const html = setup([device("tuya-door-lock", [
      capability({ name: "a", summary: "Temperature", readingAt: ago(12) }),
      capability({ name: "b", summary: "Humidity", readingAt: ago(400) }),
      capability({ name: "c", summary: "Unlock by fingerprint", readingAt: ago(4000), reports: "event" }),
    ])]);
    expect(html).toContain("Reported 12 minutes ago");
    expect(html).toContain("Reported 6 hours ago<strong> · old reading</strong>");
    expect(html).toContain("Reported 2 days ago");
    expect(html.match(/old reading/gu)).toHaveLength(1);
    expect(readingAge(ago(181), false, NOW).old).toBe(true);
  });

  it("ages a Reading with no device time from when it was read and never calls it old, as the Mates are told", () => {
    const html = setup([device("tuya-door-lock", [capability({ name: "a", summary: "Temperature", readingAt: ago(400), readingTimeUnknown: true })])]);
    expect(html).toContain("Reported 6 hours ago");
    expect(html).not.toContain("old reading");
    expect(readingAge(ago(400), false, NOW, true)).toEqual({ text: "6 hours ago", old: false });
  });

  it("shows a Control_Switch on each action, Off for a sensitive one, and offers Try it only while it is On", () => {
    const off = setup([device("tuya-door-lock", [capability({ name: "tuya.action.remote-unlock", kind: "action", summary: "Unlock the door.", enabled: false })])]);
    expect(off).toMatch(/aria-pressed="false"[^>]*>Off</u);
    expect(off).toContain("Switched off. Turn it on to try it.");
    const on = setup([device("tuya-door-lock", [capability({ name: "tuya.action.alarm-test", kind: "action", summary: "Test the alarm.", enabled: true })])]);
    expect(on).toMatch(/aria-pressed="true"[^>]*>On</u);
    expect(on).not.toContain("Switched off");
    expect(on).not.toContain("Nothing on this device can be tried");
  });

  it("says a gateway that does not speak tuya-cloud needs updating, with the command", () => {
    const html = setup([device("tuya-door-lock", [], { gateway: { id: "g1", name: "Study Mac", online: true, lastSeenAt: ago(1), needsUpdate: true, version: null, updateAvailable: false } })]);
    expect(html).toContain("Study Mac needs updating to reach this device");
    expect(html).toContain(GATEWAY_UPDATE_COMMAND);
  });
});

describe("Add a device model for Tuya", () => {
  const caps = [{ name: "acme.temp", kind: "read" as const }, { name: "acme.unlock", kind: "physical_action" as const }];
  const mapping = (value: GatewayDraft) => renderToStaticMarkup(<GatewayMapping protocols={[tuyaProtocol]} capabilities={caps} value={value} onChange={noop} />);

  it("lets the maker type a code for each pattern feature and map it, beside the fixed operation", () => {
    const html = mapping({ protocol: "tuya-cloud", features: { "status:va_temperature": "acme.temp" }, defaults: {} });
    expect(html).toContain("A Tuya status code.");
    expect(html).toContain("A Tuya command code.");
    expect(html).toContain("Map this code");
    expect(html).toContain(">va_temperature<");
    expect(html).toContain('id="gateway-feature-operation:door-lock-remote-unlock"');
  });

  it("sends pattern features that fall under a pattern, and drops one under no feature", () => {
    const body = gatewayBody({
      protocol: "tuya-cloud",
      features: { "status:va_temperature": "acme.temp", "command:switch_1": "acme.unlock", "operation:door-lock-remote-unlock": "acme.unlock", "nonsense:x": "acme.temp", "status:": "acme.temp" },
      defaults: {},
    }, [tuyaProtocol]);
    expect(body.features).toEqual({ "status:va_temperature": "acme.temp", "command:switch_1": "acme.unlock", "operation:door-lock-remote-unlock": "acme.unlock" });
  });

  it("writes a Control with its command and sensitive mark, and an Event, and nothing extra otherwise", () => {
    expect(capabilityBody({ name: "tuya.action.unlock", kind: "physical_action", summary: "Unlock.", commandCode: "lock_motor_state", commandValue: "false", sensitive: true }))
      .toEqual({ name: "tuya.action.unlock", kind: "physical_action", summary: "Unlock.", command: { code: "lock_motor_state", value: false }, sensitive: true });
    expect(capabilityBody({ name: "tuya.action.level", kind: "physical_action", summary: "Level.", commandCode: "level", commandValue: "3" }).command)
      .toEqual({ code: "level", value: 3 });
    expect(capabilityBody({ name: "tuya.event.doorbell", kind: "read", summary: "Doorbell.", event: true })).toMatchObject({ reports: "event" });
    expect(capabilityBody({ name: "a.b", kind: "read", summary: "x" })).toEqual({ name: "a.b", kind: "read", summary: "x" });
    expect(capabilityBody({ name: "a.b", kind: "physical_action", summary: "x", commandCode: "  " })).toEqual({ name: "a.b", kind: "physical_action", summary: "x" });
  });
});
