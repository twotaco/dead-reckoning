import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MovesOnItsOwnNote, ViewsSection, WhereItMayLook } from "./CameraSteering.js";
import { GATEWAY_UPDATE_COMMAND } from "./Gateways.js";
import { DeviceCard, DevicePage, TryPanel, tryState, type MemberWorldView } from "./MakerPages.js";
import { ProposalBox, type DeviceModel, type SteeringView } from "./Platform.js";

const NOW = new Date("2026-11-21T12:00:00.000Z");
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();
const WORLD = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4e";
const still = (id: string) => `/api/worlds/${WORLD}/stills/${id}.jpg`;

const LOOK = {
  name: "onvif.ptz-control", kind: "action", summary: "Turn to one of the views the owner saved.", status: "unverified", detail: "", enabled: true, use: "in_use", verbs: ["moves", "sees"],
  action: {
    label: "looking at {view} for {seconds} seconds, then back", does: "Turns to the view, takes a still there, holds, then turns back.", do: "camera-look",
    returns: "picture" as const, within: 40,
    settings: { view: { type: "view" as const, label: "View" }, seconds: { type: "number" as const, label: "How long", unit: "seconds", min: 5, max: 600, step: 1, default: 30 } },
  },
};
const FREE = {
  name: "onvif.ptz-free", kind: "action", summary: "Turn to a pan and tilt given as numbers.", status: "unverified", detail: "", enabled: false, use: "not_using", verbs: ["moves", "sees"],
  action: {
    label: "looking at pan {pan}, tilt {tilt} for {seconds} seconds, then back", do: "camera-free-look", returns: "picture" as const, within: 40,
    settings: {
      pan: { type: "number" as const, label: "Pan", unit: "", min: -1, max: 1, step: 0.01, default: 0, ownerRange: true },
      tilt: { type: "number" as const, label: "Tilt", unit: "", min: -1, max: 1, step: 0.01, default: 0, ownerRange: true },
      seconds: { type: "number" as const, label: "How long", unit: "seconds", min: 5, max: 600, step: 1, default: 30 },
    },
  },
};
const steering = (patch: Partial<SteeringView> = {}): SteeringView => ({
  views: [
    { id: "v1", name: "the gate", pan: 0.5, tilt: -0.2, source: "still", presetName: null, stillUrl: still("11111111-1111-4111-8111-111111111111") },
    { id: "v2", name: "Drive", pan: -0.5, tilt: 0, source: "camera_preset", presetName: "Preset 1", stillUrl: null },
  ],
  ranges: [{ capability: "onvif.ptz-free", setting: "pan", smallest: -0.5, largest: 0.5 }],
  position: { pan: 0.25, tilt: -0.5 },
  lastOwnMoveAt: null,
  movesOnItsOwn: false,
  recentStills: [{ observationId: "o1", at: ago(5), pan: 0.25, tilt: -0.5, url: still("22222222-2222-4222-8222-222222222222") }],
  ...patch,
});
const camera = (patch: Record<string, unknown> = {}) => ({
  id: "cam", alias: "Deck cam", placement: "deck",
  model: { id: "tplink-tapo-c520ws", manufacturer: "TP-Link", model: "Tapo C520WS", category: "camera", connection: "local_bridge" as const },
  parts: [], mateId: null, paused: false, connected: true, lastReportedAt: ago(2), board: null, found: null, lastAction: null,
  capabilities: [LOOK, FREE],
  gateway: { id: "g1", name: "Cottage iMac", online: true, lastSeenAt: ago(1), needsUpdate: false, version: "0.4.0", updateAvailable: false, turnsNeedUpdate: false },
  steering: steering(),
  ...patch,
});
type Device = MemberWorldView["smallWorld"]["devices"][number];
const model: DeviceModel = {
  id: "tplink-tapo-c520ws", manufacturer: "TP-Link", model: "Tapo C520WS", category: "camera", connection: "local_bridge", connectionDetail: "",
  connections: [{ via: "wifi", summary: "Through a gateway.", reachedBy: ["gateway"], protocol: "rtsp-onvif" }], capabilities: [], notes: "", origin: "curated", provenCapabilities: 0,
};
const html = (node: ReactElement) => renderToStaticMarkup(node);
const change = async () => true;

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
afterEach(() => { vi.useRealTimers(); });

describe("the Views section (Requirements 3.1 to 3.6)", () => {
  it("shows each view with its name, position and source, and the owner's Rename, Remove and Save as a view", () => {
    const shown = html(<ViewsSection device={camera() as unknown as Device} owner change={change} />);
    for (const text of ["Views", "the gate", "pan 0.50, tilt -0.20", "Drive", "from the camera (Preset 1)", "Rename", "Remove", "Recent stills", "Save as a view"]) {
      expect(shown, text).toContain(text);
    }
    expect(shown).toContain("The preset stays on the camera.");
  });

  it("shows another member the views with no control to change them, and no still to save from", () => {
    const shown = html(<ViewsSection device={camera() as unknown as Device} owner={false} change={change} />);
    expect(shown).toContain("the gate");
    for (const text of ["Rename", "Remove", "Save as a view", "Recent stills"]) expect(shown, text).not.toContain(text);
  });

  it("says when there are no views, and is not drawn for a device that does not turn", () => {
    expect(html(<ViewsSection device={camera({ steering: steering({ views: [] }) }) as unknown as Device} owner change={change} />))
      .toContain("No views saved yet. A Mate turns only to a saved view: save one from a still, or let its Mate name one from what it sees.");
    expect(html(<ViewsSection device={camera({ steering: null }) as unknown as Device} owner change={change} />)).toBe("");
  });

  it("says which Mate named a view it saved, and lets the owner rename and remove it as any other (A Mate learns its own Body, 5.2, 5.4)", () => {
    const named = steering({ views: [{ id: "v3", name: "The hill", pan: -0.4, tilt: 0.2, source: "still", presetName: null, stillUrl: null, namedBy: "Moulder" }] });
    const shown = html(<ViewsSection device={camera({ steering: named }) as unknown as Device} owner change={change} />);
    for (const text of ["The hill", "Named by Moulder", "Rename", "Remove"]) expect(shown, text).toContain(text);
    expect(html(<ViewsSection device={camera() as unknown as Device} owner change={change} />)).not.toContain("Named by");
  });

  it("offers Save as a view only on a still that carries a position", () => {
    expect(html(<ViewsSection device={camera({ steering: steering({ recentStills: [] }) }) as unknown as Device} owner change={change} />))
      .not.toContain("Save as a view");
  });
});

describe("Where it may look (5.4, 5.8)", () => {
  it("gives the owner from and to for each limited setting, the current position, and the plain words", () => {
    const shown = html(<WhereItMayLook device={camera() as unknown as Device} owner change={change} />);
    for (const text of ["Where it may look", "Now pointing at pan 0.25, tilt -0.50.", "-1 is one end of its turn and 1 the other",
      'aria-label="Pan from"', 'aria-label="Tilt to"', "Clear", "a free look may point anywhere the camera can turn",
      "Now: from -0.5 to 0.5", "Now: anywhere it can turn (-1 to 1)"]) {
      expect(shown, text).toContain(text);
    }
    expect(shown).toContain('value="-0.5"');
  });

  it("shows another member the ranges with no field, and is not drawn without a limited setting", () => {
    const shown = html(<WhereItMayLook device={camera() as unknown as Device} owner={false} change={change} />);
    expect(shown).toContain("Pan: from -0.5 to 0.5");
    expect(shown).toContain("Tilt: anywhere it can turn (-1 to 1)");
    expect(shown).not.toContain("<input");
    expect(html(<WhereItMayLook device={camera({ capabilities: [LOOK] }) as unknown as Device} owner change={change} />)).toBe("");
  });
});

describe("the card's notes (9.1, 9.2, 10.3)", () => {
  const card = (patch: Record<string, unknown>, owner = true) => html(<ul><DeviceCard worldId={WORLD} slug="home" device={camera(patch) as unknown as Device}
    mate={undefined} registry={[model]} change={change} owner={owner} /></ul>);

  it("says the camera moves on its own only after an own move in the last day", () => {
    expect(card({ steering: steering({ movesOnItsOwn: true, lastOwnMoveAt: ago(30) }) })).toContain("It moves on its own, such as with its maker&#x27;s patrol or tracking");
    expect(card({})).not.toContain("It moves on its own");
    expect(html(<MovesOnItsOwnNote device={camera({ steering: null }) as unknown as Device} />)).toBe("");
    expect(html(<ViewsSection device={camera({ steering: steering({ lastOwnMoveAt: ago(30) }) }) as unknown as Device} owner change={change} />))
      .toContain("Last moved on its own");
  });

  it("asks the owner to update the Gateway to turn the camera, with the command on its page", () => {
    const old = { gateway: { ...camera().gateway, version: "0.3.4", turnsNeedUpdate: true } };
    expect(card(old)).toContain("Cottage iMac needs updating to turn this camera");
    expect(card({})).not.toContain("needs updating to turn");
    expect(card(old, false)).not.toContain("needs updating to turn");
    const view = {
      theme: null, platform: { name: "Animates", tagline: "" }, worlds: [], worldSlug: "home", registry: [model],
      smallWorld: { name: "W", description: "", mates: [], devices: [camera(old)], channel: [], timeline: [], episodes: [] },
      world: { id: WORLD, role: "administrator", canEdit: true, canSpeak: true, themePrompt: null, scenario: "", heartbeatMinutes: null, mode: "setup", hours: null, timeZone: "UTC" },
    } as unknown as MemberWorldView;
    const page = html(<DevicePage view={view} deviceId="cam" change={change} owner goBack={() => undefined} />);
    expect(page).toContain("Cottage iMac needs updating to turn this camera");
    expect(page).toContain(GATEWAY_UPDATE_COMMAND);
    expect(page).toContain("<h3>Views</h3>");
    expect(page).toContain("<h3>Where it may look</h3>");
  });
});

describe("Try it for a look and a free look (4.6, 5.4)", () => {
  const panel = (capabilities: unknown[], patch: Record<string, unknown> = {}) =>
    html(<TryPanel device={camera(patch) as unknown as Device} capabilities={capabilities as never} change={change} onDone={() => undefined} />);

  it("chooses a view from the device's views, and says it turns back", () => {
    const shown = panel([LOOK]);
    expect(shown).toContain("Try it: looking at a view for 30 seconds, then back");
    expect(shown).toContain('<option value="the gate" selected="">the gate</option>');
    expect(shown).toContain('<option value="Drive">Drive</option>');
    expect(shown).toContain("It turns there, takes a still, holds, then turns back.");
    expect(shown).not.toContain("disabled");
  });

  it("cannot start a look with no views, and says to take a picture first", () => {
    const shown = panel([LOOK], { steering: steering({ views: [] }) });
    expect(shown).toContain("No views are saved yet: take a picture first, then save it as a view under Views.");
    expect(shown).toMatch(/<button type="submit" class="small-button" disabled="">Start<\/button>/u);
  });

  it("lets the owner start a free look with no range, held only to the registry's range (12.6)", () => {
    const free = panel([FREE], { steering: steering({ ranges: [] }) });
    expect(free).not.toContain("disabled");
    expect(free).toContain('min="-1" max="1"');
    expect(free).toContain("(-1 to 1)");
    const ranged = panel([FREE], { steering: steering({ ranges: [
      { capability: "onvif.ptz-free", setting: "pan", smallest: -0.5, largest: 0.5 },
      { capability: "onvif.ptz-free", setting: "tilt", smallest: -1, largest: 0 }] }) });
    expect(ranged).toContain('min="-1" max="1"');
    expect(ranged).toContain("(-1 to 1; Mates only -0.5 to 0.5)");
  });

  it("starts a free look a small step from where the camera points, toward the middle (12.7)", () => {
    // Pointing at pan 0.25, tilt -0.5: the pan starts 0.1 toward the middle, the tilt where it is.
    const free = panel([FREE]);
    expect(free).toMatch(/aria-label="Pan" value="0.15"|value="0.15"[^>]*aria-label="Pan"/u);
    expect(free).toMatch(/aria-label="Tilt" value="-0.5"|value="-0.5"[^>]*aria-label="Tilt"/u);
    const nowhere = panel([FREE], { steering: steering({ position: null }) });
    expect(nowhere).toMatch(/aria-label="Pan" value="0"|value="0"[^>]*aria-label="Pan"/u);
  });
});

describe("the test ladder in Try it (12.7)", () => {
  const PICTURE = {
    name: "rtsp.take-picture", kind: "action", summary: "Take a picture now.", status: "unverified", detail: "", enabled: true, use: "in_use", verbs: ["sees"],
    action: { label: "take a picture", does: "Takes one still from the camera when asked and sends it.", do: "take-picture", settings: {}, returns: "picture" as const, within: 30 },
  };

  it("offers the simplest test first: take a picture, then free look, then look", () => {
    const shown = html(<TryPanel device={camera({ capabilities: [LOOK, FREE, PICTURE] }) as unknown as Device}
      capabilities={[LOOK, FREE, PICTURE] as never} change={change} onDone={() => undefined} />);
    const order = ["take a picture", "looking at pan 0, tilt 0", "looking at a view"].map((label) => shown.indexOf(label));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // The first choice is picked, and a picture needs no settings, so it can start straight away.
    expect(shown).toMatch(/<input type="radio"[^>]*checked=""[^>]*\/><span>take a picture<\/span>/u);
    expect(shown).not.toContain("disabled");
  });

  it("lists a switched-off free look for the owner to try, and still not a switched-off look", () => {
    const off = { ...LOOK, enabled: false, use: "not_using" };
    const state = tryState(camera({ capabilities: [off, FREE, PICTURE] }) as unknown as Device, [model]);
    expect(state.tryables.map((capability) => capability.name)).toEqual(["onvif.ptz-free", "rtsp.take-picture"]);
  });
});

describe("the approval card of a look (4.6)", () => {
  it("shows the look by its label and the view's still while it waits, and turns back", () => {
    const shown = html(<ProposalBox speaker="Deck" decide={() => undefined} proposal={{
      actionId: "a1", what: "looking at the gate for 30 seconds, then back", state: "waiting_for_approval", outcome: null, summary: "Waiting for someone to approve it.",
      pictureUrl: null, viewPictureUrl: still("11111111-1111-4111-8111-111111111111"),
    }} />);
    expect(shown).toContain("looking at the gate for 30 seconds, then back");
    expect(shown).toContain("The view it asks to turn to, as it was saved. It turns back afterwards.");
    expect(shown).toContain("Approve Deck&#x27;s run");
  });
});
