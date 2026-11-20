import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import {
  gatewayBody, GatewayMapping, GatewaysPanel, gatewayLoginCommand, GATEWAY_UPDATE_COMMAND, lineConnected, reachedByGateway, ReachedThrough,
  type GatewayDraft, type GatewaySummary,
} from "./Gateways.js";
import { DeviceForm, WorldSetup, type MemberWorldView } from "./MakerPages.js";
import type { ConnectionProtocol, DeviceModel } from "./Platform.js";

const NOW = new Date("2026-11-15T01:00:00.000Z");

// A made-up protocol and model: nothing here is the camera's, so nothing in the web app may depend on its names.
const sprocket: ConnectionProtocol = {
  slug: "sprocket-link", version: 2, name: "Sprocket link", summary: "Sprockets on the home network.",
  features: {
    spin: { kind: "reading", summary: "How fast it spins." },
    jam: { kind: "event", picture: true, summary: "It jammed." },
    brake: { kind: "action", summary: "Stop it." },
  },
  connectionFields: {
    host: { label: "Sprocket host", required: true },
    secretKey: { label: "Sprocket key", required: true, secret: true },
    port: { label: "Sprocket port", default: 7000 },
    mode: { label: "Sprocket mode", default: "fast" },
  },
  settings: { pollSeconds: { label: "Seconds between polls", unit: "seconds", min: 5, max: 60, default: 15 } },
};
const model = (patch: Partial<DeviceModel> = {}): DeviceModel => ({
  id: "sprocket", manufacturer: "Acme", model: "Sprocket", category: "Gadget", connection: "local_bridge", connectionDetail: "",
  connections: [{ via: "wifi", summary: "Through a gateway at home.", reachedBy: ["gateway"], protocol: "sprocket-link" }],
  capabilities: [
    { name: "acme.spin", kind: "sense", summary: "Spin rate." },
    { name: "acme.jam", kind: "sense", summary: "Jam event." },
    { name: "acme.brake", kind: "action", summary: "Brake." },
  ],
  notes: "", origin: "proposed", provenCapabilities: 0, ...patch,
});
const plain = model({ id: "plain", model: "Plain", connections: [{ via: "wifi", summary: "Over Wi-Fi." }] });
const gateway = (patch: Partial<GatewaySummary> = {}): GatewaySummary => ({
  id: "g1", name: "Study Mac", computer: "macOS 15", online: true, lastSeenAt: "2026-11-15T00:58:00.000Z",
  speaks: [{ protocol: "sprocket-link", version: 2 }], devices: [{ id: "d1", name: "Bench sprocket" }], ...patch,
});
const noop = () => undefined;

describe("the Gateways panel", () => {
  const panel = (gateways: readonly GatewaySummary[] | undefined, extra: Record<string, unknown> = {}) => renderToStaticMarkup(
    <GatewaysPanel gateways={gateways} line={null} onAdd={noop} onReconnect={noop} onRemove={noop} onHideLine={noop} now={NOW} {...extra} />);

  it("lists each gateway with its computer, status, protocols and the devices it reaches, and says what a gateway is", () => {
    const html = panel([gateway(), gateway({ id: "g2", name: "Spare", computer: null, online: false, lastSeenAt: null, speaks: [], devices: [] })]);
    expect(html).toContain("A gateway is a computer in your home that reaches devices that can&#x27;t reach Animates themselves. It isn&#x27;t a character and has none of its own.");
    for (const text of ["Study Mac", "macOS 15", ">Online<", "Speaks sprocket-link@2", "Reaches Bench sprocket",
      "Spare", "Not connected yet", "Reaches no devices yet", "Reconnect", "Remove", "Add a gateway"]) {
      expect(html, text).toContain(text);
    }
    expect(panel([gateway({ online: false, lastSeenAt: "2026-11-15T00:30:00.000Z" })])).toContain("Offline · last seen 30 min ago");
    expect(panel([])).toContain("No gateways yet.");
    expect(panel(undefined)).toContain("Loading gateways");
  });

  it("shows the install line once, with where to paste it, and never presents a gateway as a device", () => {
    const html = panel([], { line: { name: "Study Mac", command: "curl -fsSL https://x/gateway | sh -s -- CODE", expiresAt: "2026-11-15T01:15:00.000Z" } });
    expect(html).toContain("curl -fsSL https://x/gateway | sh -s -- CODE");
    expect(html).toContain("open Terminal");
    expect(html).toContain("macOS and Linux");
    expect(panel([gateway()])).not.toContain("Give it a character");
    expect(panel([gateway()])).not.toMatch(/token|pairing code/iu);
  });

  it("puts the line away once its gateway connects", () => {
    const fresh = { name: "Study Mac", command: "curl LINE", expiresAt: "2026-11-15T01:15:00.000Z", gatewayId: "g1", wasOnline: false, lastSeenAt: null };
    expect(panel([gateway({ online: false, lastSeenAt: null })], { line: fresh })).toContain("curl LINE");
    expect(panel([gateway()], { line: fresh })).not.toContain("curl LINE");
    expect(lineConnected(fresh, [gateway()])).toBe(true);
    // An offline gateway coming back puts its line away; one that was online keeps it until hidden
    const back = { ...fresh, lastSeenAt: "2026-11-15T00:10:00.000Z" };
    expect(lineConnected(back, [gateway({ online: false, lastSeenAt: "2026-11-15T00:10:00.000Z" })])).toBe(false);
    expect(lineConnected(back, [gateway()])).toBe(true);
    expect(lineConnected({ ...fresh, wasOnline: true }, [gateway()])).toBe(false);
    expect(lineConnected({ name: "x", command: "c", expiresAt: "e" }, [gateway()])).toBe(false);
  });
});

describe("Reached through in device setup", () => {
  it("offers the World's gateways, or says to add one first", () => {
    const withGateways = renderToStaticMarkup(<ReachedThrough id="x" gateways={[gateway()]} value="g1" onChange={noop} />);
    expect(withGateways).toContain("Reached through");
    expect(withGateways).toContain(">Study Mac<");
    const none = renderToStaticMarkup(<ReachedThrough id="x" gateways={[]} value="" onChange={noop} />);
    expect(none).toContain("Add a gateway first");
    expect(none).toContain("Go to Gateways");
    expect(none).not.toContain("<select");
  });

  it("appears only for a model reached through a gateway", () => {
    expect(reachedByGateway(model())).toBe(true);
    expect(reachedByGateway(plain)).toBe(false);
    const form = (modelId: string) => renderToStaticMarkup(
      <DeviceForm id="d" registry={[model(), plain]} gateways={[gateway()]} submitLabel="Add"
        initial={{ model: modelId, parts: [], alias: "", placement: "" }} onSubmit={async () => true} onCancel={noop} />);
    expect(form("sprocket")).toContain("Reached through");
    expect(form("plain")).not.toContain("Reached through");
  });
});

describe("the card for a device behind a gateway", () => {
  const device = (patch: Record<string, unknown> = {}) => ({
    id: "d1", alias: "Bench sprocket", placement: "", model: { id: "sprocket", manufacturer: "Acme", model: "Sprocket", category: "Gadget", connection: "local_bridge" as const },
    parts: [], mateId: null, paused: false, capabilities: [], lastReportedAt: null, ...patch,
  });
  const setup = (devices: unknown[]) => renderToStaticMarkup(<WorldSetup change={async () => true} view={{
    theme: null, platform: { name: "Animates", tagline: "" }, worlds: [], registry: [model(), plain],
    smallWorld: { name: "W", description: "", mates: [], devices, channel: [], timeline: [], episodes: [] },
    world: { id: "w1", role: "administrator", canEdit: true, canSpeak: true, themePrompt: null, scenario: "", heartbeatMinutes: null, mode: "setup", hours: null, timeZone: "UTC" },
  } as unknown as MemberWorldView} />);
  const link = (patch: Record<string, unknown> = {}) => ({ id: "g1", name: "Study Mac", online: true, lastSeenAt: "2026-11-15T00:58:00.000Z", needsUpdate: false, version: null, updateAvailable: false, ...patch });
  const checked = (ok: boolean) => ({ reportedAt: "2026-11-15T00:50:00.000Z", needsConfirming: false, parts: [{ model: null, candidates: [], description: "x", checks: [{ summary: "s", ok, result: "r" }] }] });

  it("says which gateway reaches it and asks for its login with one command, and offers no board Connect", () => {
    const html = setup([device({ gateway: link() })]);
    expect(html).toContain("Reached through Study Mac · online");
    expect(html).toContain("Not checked yet.");
    expect(html).toContain("Enter its login on Study Mac");
    expect(html).toContain(gatewayLoginCommand("Bench sprocket").replaceAll("'", "&#x27;"));
    expect(html).not.toContain("Connect its board");
    expect(html).not.toContain("Reconnect board");
    expect(html).not.toContain("needs updating");
  });

  it("says when it was last reachable, from its checks", () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    try {
      expect(setup([device({ gateway: link(), found: checked(true) })])).toMatch(/Last reachable \d+ min ago\./u);
      expect(setup([device({ gateway: link(), found: checked(false) })])).toMatch(/Not reachable when last checked/u);
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives the gateway's reason for each check that failed", () => {
    const found = { reportedAt: "2026-11-15T00:50:00.000Z", needsConfirming: false, parts: [{ model: null, candidates: [], description: "x", checks: [
      { summary: "Takes a picture", ok: false, result: "ffmpeg isn't installed on this computer. Install it with: brew install ffmpeg" },
      { summary: "Senses motion", ok: true, result: "Event subscription is open." },
    ] }] };
    const html = setup([device({ gateway: link(), found })]);
    expect(html).toContain("Takes a picture: ffmpeg isn&#x27;t installed on this computer. Install it with: brew install ffmpeg");
    expect(html).not.toContain("Senses motion: Event subscription");
  });

  it("offers the update command when a newer gateway program is available, saying which version the Gateway runs", () => {
    const html = setup([device({ gateway: link({ updateAvailable: true, version: "0.2.1" }) })]);
    expect(html).toContain("A newer gateway program is available. Study Mac runs 0.2.1.");
    expect(html).toContain(GATEWAY_UPDATE_COMMAND);
    expect(setup([device({ gateway: link() })])).not.toContain("A newer gateway program");
  });

  it("says the gateway needs updating, with the update command, only when told so", () => {
    const html = setup([device({ gateway: link({ needsUpdate: true }) })]);
    expect(html).toContain("Study Mac needs updating to reach this device");
    expect(html).toContain(GATEWAY_UPDATE_COMMAND);
  });

  it("shows an offline gateway, and a device that nothing reaches", () => {
    expect(setup([device({ gateway: link({ online: false, lastSeenAt: null }) })])).toContain("Reached through Study Mac · not connected yet");
    const none = setup([device()]);
    expect(none).toContain("Nothing reaches this device.");
    expect(none).not.toContain("Reached through");
  });

  it("quotes the device's name in the login command", () => {
    expect(gatewayLoginCommand("Bob's cam")).toBe("python3 ~/.animates-gateway/animates_gateway.py login 'Bob'\\''s cam'");
  });
});

describe("Add a device model: through a gateway at home", () => {
  const caps = [
    { name: "acme.spin", kind: "read" as const }, { name: "acme.jam", kind: "read" as const },
    { name: "acme.brake", kind: "physical_action" as const }, { name: "", kind: "read" as const },
  ];
  const mapping = (value: GatewayDraft) => renderToStaticMarkup(
    <GatewayMapping protocols={[sprocket]} capabilities={caps} value={value} onChange={noop} />);
  const options = (html: string, feature: string) => {
    const select = html.split(`id="gateway-feature-${feature}"`)[1]!.split("</select>")[0]!;
    return [...select.matchAll(/<option[^>]*value="([^"]*)"/gu)].map((match) => match[1]);
  };

  it("builds the form from the chosen protocol's own features, fields and settings", () => {
    const html = mapping({ protocol: "sprocket-link", features: {}, defaults: {} });
    for (const text of ["Sprocket link", "How fast it spins.", "It jammed.", "Stop it.", "Sprocket port", "Sprocket mode", "Seconds between polls (seconds)"]) {
      expect(html, text).toContain(text);
    }
    expect(html).not.toContain("Sprocket key");
    expect(html).not.toContain("Sprocket host");
    expect(mapping({ protocol: "", features: {}, defaults: {} })).not.toContain("How fast it spins.");
  });

  it("offers each feature only the capabilities of its own kind, and Not used", () => {
    const html = mapping({ protocol: "sprocket-link", features: {}, defaults: {} });
    expect(options(html, "spin")).toEqual(["", "acme.spin", "acme.jam"]);
    expect(options(html, "jam")).toEqual(["", "acme.spin", "acme.jam"]);
    expect(options(html, "brake")).toEqual(["", "acme.brake"]);
    expect(html).toContain("Not used");
  });

  it("sends only mapped features and defaults that differ from the protocol's own, as numbers where they are numbers", () => {
    const body = gatewayBody({
      protocol: "sprocket-link",
      features: { spin: "acme.spin", jam: "", brake: "acme.brake", nonsense: "acme.jam" },
      defaults: { port: "7001", mode: "fast", pollSeconds: "30", secretKey: "hunter2", host: "10.0.0.5" },
    }, [sprocket]);
    expect(body).toEqual({ protocol: "sprocket-link", features: { spin: "acme.spin", brake: "acme.brake" }, defaults: { port: 7001, pollSeconds: 30 } });
    expect(JSON.stringify(body)).not.toContain("hunter2");
    expect(gatewayBody({ protocol: "sprocket-link", features: { spin: "acme.spin" }, defaults: {} }, [sprocket])).toEqual({
      protocol: "sprocket-link", features: { spin: "acme.spin" },
    });
  });
});
