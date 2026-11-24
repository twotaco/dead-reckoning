import { createHash } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import { entryForDevice, NO_STEP_IN_RANGE_NOTE, NO_VIEWS_NOTE, ownerRangeDefault, type ActionEntry } from "@dead-reckoning/domain";
import type { ChannelMate, WorkspaceSnapshot } from "@dead-reckoning/postgres";

import { projectWorld, steersByView } from "./animates-world.js";
import { createApi } from "./app.js";
import { crewMember } from "./channel-work.js";
import type { ControllerService } from "./controllers.js";
import { PAN_TILT_GATEWAY_VERSION } from "./gateway-version.js";
import { GatewayService, parsePresets } from "./gateways.js";
import { publicImagePath } from "./skin-images.js";

const ORG = "6f1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const OWNED = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4e";
const CAMERA = "3a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c51";
const PLAIN = "3a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c52";
const ACTION = "5a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c44";
const PRINCIPAL = "4a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c43";
const TOKEN = "t".repeat(43);
const LOOK = "onvif.ptz-control";
const FREE = "onvif.ptz-free";
const POSITION = "onvif.ptz-position";

const AIM = { reading: POSITION, matches: { pan: "{pan}", tilt: "{tilt}" }, tolerance: 0.03 };
const LOOK_ENTRY: ActionEntry = {
  label: "looking at {view} for {seconds} seconds, then back", do: "camera-look", returns: "picture", within: 40, expect: AIM,
  settings: { view: { type: "view", label: "View" }, seconds: { type: "number", label: "How long", min: 5, max: 600, step: 1, default: 30 } },
};
const FREE_ENTRY: ActionEntry = {
  label: "looking at pan {pan}, tilt {tilt} for {seconds} seconds, then back", do: "camera-free-look", returns: "picture", within: 40, expect: AIM,
  settings: {
    pan: { type: "number", label: "Pan", min: -1, max: 1, step: 0.01, default: 0, ownerRange: true },
    tilt: { type: "number", label: "Tilt", min: -1, max: 1, step: 0.01, default: 0, ownerRange: true },
    seconds: { type: "number", label: "How long", min: 5, max: 600, step: 1, default: 30 },
  },
};
const DEFINITIONS = [
  { name: "rtsp.frame-observation", kind: "read", summary: "Capture a still frame." },
  { name: "onvif.event-observation", kind: "read", summary: "Receive motion events." },
  { name: LOOK, kind: "physical_action", summary: "Turn to a view.", action: LOOK_ENTRY },
  { name: FREE, kind: "physical_action", summary: "Turn to a pan and tilt.", sensitive: true, action: FREE_ENTRY },
  { name: POSITION, kind: "read", summary: "Where the camera points: its pan and tilt." },
];
const PROTOCOL = {
  slug: "rtsp-onvif", version: 1,
  features: {
    still: { kind: "reading" }, motion: { kind: "event" }, "pan-tilt": { kind: "action" }, "free-pan-tilt": { kind: "action" }, position: { kind: "reading" },
  },
  connectionFields: { address: { label: "Camera address", required: true }, password: { label: "Camera password", required: true, secret: true } },
  settings: { holdSeconds: { label: "Longest a look may hold", unit: "seconds", min: 5, max: 600, default: 120 } },
};
const camera = {
  provider_id: CAMERA, device_name: "Deck cam", model_slug: "tplink-tapo-c520ws",
  way: { features: { still: "rtsp.frame-observation", motion: "onvif.event-observation", "pan-tilt": LOOK, "free-pan-tilt": FREE, position: POSITION } },
  protocol: PROTOCOL, capabilities: DEFINITIONS,
  views: [{ name: "The gate", pan: 0.25, tilt: -0.5 }, { name: "Drive", pan: -0.5, tilt: 0, preset: "p1" }],
  ranges: [{ capability: FREE, setting: "pan", smallest: -0.5, largest: 0.5 }],
};
const plain = {
  provider_id: PLAIN, device_name: "Porch cam", model_slug: "plain-cam",
  way: { features: { still: "rtsp.frame-observation", motion: "onvif.event-observation" } },
  protocol: PROTOCOL, capabilities: DEFINITIONS.slice(0, 2), views: [], ranges: [],
};

function harness() {
  const database = {
    query: vi.fn(async (sql: string, values: readonly unknown[]) => {
      if (sql.includes("app.touch_gateway")) return { rows: [{ seen: values[0] instanceof Buffer && values[0].equals(createHash("sha256").update(TOKEN).digest()) }] };
      if (sql.includes("app.record_gateway_online")) return { rows: [] };
      if (sql.includes("app.list_gateway_devices")) return { rows: [camera, plain] };
      if (sql.includes("app.resolve_gateway_device")) {
        return { rows: [CAMERA, PLAIN].includes(values[1] as string)
          ? [{ principal_id: PRINCIPAL, organization_id: ORG, environment_id: OWNED, provider_id: values[1] }] : [] };
      }
      throw new Error(`unexpected query: ${sql}`);
    }),
  };
  const controllers = {
    reportFor: vi.fn(async () => undefined),
    observeFor: vi.fn(async () => ({ disposition: "created", observation: { id: "obs-1" } })),
    claimActionFor: vi.fn(async () => ({ actionId: ACTION, claimId: "c", command: { action: "camera-look", view: "The gate", seconds: 30, pan: 0.25, tilt: -0.5 } })),
    finishActionFor: vi.fn(async () => undefined),
  };
  return { controllers, gateways: new GatewayService(database as never, controllers as unknown as ControllerService) };
}

describe("a Gateway's camera that turns", () => {
  it("is listed with its views and the owner's ranges, and a camera that does not turn with none (Requirements 4.4, 5.7)", async () => {
    const { gateways } = harness();
    const [turning, fixed] = await gateways.devices(TOKEN, "rtsp-onvif@1");
    expect(turning).toMatchObject({ features: { "pan-tilt": LOOK, "free-pan-tilt": FREE, position: POSITION } });
    expect(turning!.views).toEqual([{ name: "The gate", pan: 0.25, tilt: -0.5 }, { name: "Drive", pan: -0.5, tilt: 0, preset: "p1" }]);
    expect(turning!.ranges).toEqual([{ capability: FREE, setting: "pan", smallest: -0.5, largest: 0.5 }]);
    expect(fixed).toMatchObject({ views: [], ranges: [] });
    expect(turning!.connectionFields.password).not.toHaveProperty("default");
  });

  it("takes a check of each turning capability and of its position, stored as for any control (1.4, 1.6)", async () => {
    const { gateways, controllers } = harness();
    await gateways.checks(TOKEN, CAMERA, { agentVersion: PAN_TILT_GATEWAY_VERSION, checks: [
      { capability: LOOK, ok: true, result: "The camera can make an absolute move in its generic pan and tilt space." },
      { capability: FREE, ok: true, result: "The camera can make an absolute move in its generic pan and tilt space." },
      { capability: POSITION, ok: true, result: "pan 0.25, tilt -0.50" },
    ] });
    const [, inventory, presets] = vi.mocked(controllers.reportFor).mock.calls[0] as unknown as [unknown, { parts: { checks: unknown[] }[] }, unknown];
    expect(inventory.parts[0]!.checks).toHaveLength(3);
    expect(presets).toBeUndefined();
  });

  it("passes the camera's presets on with its checks, and refuses a malformed list or one from a camera that does not turn (3.2, 3.3)", async () => {
    const { gateways, controllers } = harness();
    const presets = [{ token: "p1", name: "Drive", pan: -0.5, tilt: 0 }, { token: "p2", name: "No position", pan: null, tilt: null }];
    await gateways.checks(TOKEN, CAMERA, { checks: [], presets });
    expect(vi.mocked(controllers.reportFor).mock.calls[0]?.[2]).toEqual(presets);
    for (const bad of [
      "p1", [{ token: "", name: "x", pan: 0, tilt: 0 }], [{ token: "p1", name: "x", pan: 2, tilt: 0 }], [{ token: "p1", name: "x", pan: 0, tilt: 0, home: true }],
      Array.from({ length: 17 }, (_, index) => ({ token: `p${index}`, name: "x", pan: 0, tilt: 0 })),
    ]) {
      await expect(gateways.checks(TOKEN, CAMERA, { checks: [], presets: bad })).rejects.toMatchObject({ code: "invalid_input" });
    }
    await expect(gateways.checks(TOKEN, PLAIN, { checks: [], presets: [] })).rejects.toMatchObject({ code: "invalid_input" });
    expect(() => parsePresets([{ token: "p1", name: "Gate" }], true)).not.toThrow();
  });

  it("accepts a position Observation with its pan and tilt, and refuses one of a turning action (2.2)", async () => {
    const { gateways, controllers } = harness();
    const body = {
      key: "pos-1", observationType: POSITION, at: "2026-11-21T01:00:00Z",
      fact: { summary: "Pointing at the gate.", value: { pan: 0.25, tilt: -0.5 }, forAction: ACTION, movedBy: "gateway" },
    };
    await gateways.observe(TOKEN, CAMERA, body);
    expect(vi.mocked(controllers.observeFor).mock.calls[0]?.[1]).toEqual(body);
    await expect(gateways.observe(TOKEN, CAMERA, { ...body, observationType: LOOK })).rejects.toMatchObject({ code: "invalid_input" });
    await expect(gateways.observe(TOKEN, CAMERA, { ...body, fact: "pointing" })).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("claims a look for its own camera only, and refuses one not assigned to it (6.1)", async () => {
    const { gateways } = harness();
    await expect(gateways.claim(TOKEN, CAMERA)).resolves.toMatchObject({ command: { action: "camera-look", pan: 0.25 } });
    await expect(gateways.claim(TOKEN, "3a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c99")).rejects.toMatchObject({ code: "unauthenticated" });
    await expect(gateways.claim("bad", CAMERA)).rejects.toMatchObject({ code: "unauthenticated" });
  });
});

describe("what a Mate is given about its camera (4.3)", () => {
  it("gives a view setting the device's view names, and says when there are none", () => {
    expect(entryForDevice(LOOK_ENTRY, ["Drive", "The gate"], {}).settings?.view).toEqual({ type: "view", label: "View", choices: ["Drive", "The gate"] });
    expect(entryForDevice(LOOK_ENTRY, [], {}).settings?.view).toEqual({ type: "view", label: "View", choices: [], note: NO_VIEWS_NOTE });
    expect(entryForDevice(LOOK_ENTRY, [], {}).settings?.seconds).toEqual(LOOK_ENTRY.settings?.seconds);
  });

  it("gives a setting the owner limits the device's range, or says it is not set", () => {
    const given = entryForDevice(FREE_ENTRY, [], { pan: { smallest: 0.2, largest: 0.5 } });
    expect(given.settings?.pan).toMatchObject({ min: 0.2, max: 0.5, default: 0.2 });
    expect(given.settings?.tilt).toMatchObject({ min: -1, max: 1, default: 0 });
    expect(given.settings?.tilt).not.toHaveProperty("note");
    // The default is moved onto the setting's step, as the database fills it (app.owner_range_default).
    expect(entryForDevice(FREE_ENTRY, [], { pan: { smallest: 0.234, largest: 0.5 } }).settings?.pan).toMatchObject({ default: 0.24 });
    expect(entryForDevice(FREE_ENTRY, [], { pan: { smallest: -0.7, largest: -0.3 } }).settings?.pan).toMatchObject({ default: -0.3 });
    expect(ownerRangeDefault({ default: 0, step: 0.01 }, 0.3, 0.9)).toBe(0.3);
    expect(ownerRangeDefault({ default: 0, step: 0.01 }, 0.551, 0.555)).toBeNull();
    expect(entryForDevice(FREE_ENTRY, [], { pan: { smallest: 0.551, largest: 0.555 } }).settings?.pan).toMatchObject({ note: NO_STEP_IN_RANGE_NOTE });
  });

  it("reaches the Mate's turn through its crew entry", () => {
    const mate = {
      id: "m1", name: "Deck", profile: {}, continuity: {}, version: 1,
      body: { providerId: CAMERA, alias: "Deck cam", latest: [], capabilities: [
        { name: LOOK, kind: "physical_action", summary: "Turn to a view.", status: "unverified", action: entryForDevice(LOOK_ENTRY, ["The gate"], {}) },
      ] },
    } as unknown as ChannelMate;
    expect(crewMember(mate).actions[0]).toMatchObject({ id: LOOK, label: "looking at a view for 30 seconds, then back",
      settings: { view: { choices: ["The gate"] } } });
  });
});

describe("a camera that turns, on its card", () => {
  const NOW = new Date("2026-11-21T12:00:00.000Z");
  const snapshot = (steering: Record<string, unknown> | undefined, agentVersion: string | null = "0.3.4", definitions = DEFINITIONS) => ({
    environment: { id: OWNED, slug: "home", name: "Home", description: null, experience: null, timeZone: "UTC", theme: null, themePrompt: null,
      scenario: "", heartbeatMinutes: null, moveBudget: 3, spendAlarm: null, mode: "setup", hours: null },
    mates: [],
    devices: [{
      providerId: CAMERA, alias: "Deck cam", placement: null, status: "active", paused: false, modelId: "model-cam", partModelIds: [],
      controller: null, heldController: null,
      found: agentVersion === null ? null : { inventory: { agentVersion, parts: [] }, reportedAt: NOW.toISOString(), confirmedAt: null },
      gateway: { id: "g1", name: "Cottage iMac", lastSeenAt: NOW.toISOString(), speaks: [{ protocol: "rtsp-onvif", version: 1 }] },
      ...(steering === undefined ? {} : { steering }),
    }],
    capabilities: [{ providerId: CAMERA, name: POSITION, kind: "read", status: "available", observedResult: null, ownerEnabled: true,
      readingAt: NOW.toISOString(), readingTimeUnknown: false, latestValue: JSON.stringify({ pan: 0.25, tilt: -0.5 }) }],
    registry: [{ id: "model-cam", slug: "tplink-tapo-c520ws", manufacturer: "TP-Link", model: "Tapo C520WS", category: "camera", type: "camera",
      connectionType: "local_bridge", connectionDetail: null, notes: null, origin: "curated", provenCapabilities: 0,
      connections: [{ via: "wifi", reachedBy: ["gateway"], protocol: "rtsp-onvif" }], capabilities: definitions }],
    deviceReports: [], timeline: [], channel: [], protocols: [],
  }) as unknown as WorkspaceSnapshot;
  const card = (...args: Parameters<typeof snapshot>) =>
    projectWorld(snapshot(...args), publicImagePath, NOW, (media) => `/stills/${media}`).smallWorld.devices[0]!;

  it("shows its views with their stills, its ranges and where it points (3.1, 5.4)", () => {
    const shown = card({ views: [{ id: "v1", name: "The gate", pan: 0.25, tilt: -0.5, source: "still", presetName: null, stillMediaId: "m1" },
      { id: "v2", name: "Drive", pan: -0.5, tilt: 0, source: "camera_preset", presetName: "Drive", stillMediaId: null }],
    ranges: [{ capability: FREE, setting: "pan", smallest: -0.5, largest: 0.5 }], lastOwnMoveAt: null });
    expect(shown.steering).toEqual({
      views: [{ id: "v1", name: "The gate", pan: 0.25, tilt: -0.5, source: "still", presetName: null, stillUrl: "/stills/m1" },
        { id: "v2", name: "Drive", pan: -0.5, tilt: 0, source: "camera_preset", presetName: "Drive", stillUrl: null }],
      ranges: [{ capability: FREE, setting: "pan", smallest: -0.5, largest: 0.5 }],
      position: { pan: 0.25, tilt: -0.5 }, lastOwnMoveAt: null, movesOnItsOwn: false, recentStills: [],
    });
  });

  it("says which Mate named a view, when one did (A Mate learns its own Body, 5.2)", () => {
    const shown = card({ views: [{ id: "v3", name: "The hill", pan: -0.4, tilt: 0.2, source: "still", presetName: null, stillMediaId: null, namedBy: "Moulder" }],
      ranges: [], lastOwnMoveAt: null });
    expect(shown.steering?.views).toEqual([{ id: "v3", name: "The hill", pan: -0.4, tilt: 0.2, source: "still", presetName: null, stillUrl: null, namedBy: "Moulder" }]);
  });

  it("says it moves on its own only after an own move in the last 24 hours (9.1, 9.2)", () => {
    expect(card({ views: [], ranges: [], lastOwnMoveAt: "2026-11-21T02:00:00.000Z" }).steering).toMatchObject({ movesOnItsOwn: true });
    expect(card({ views: [], ranges: [], lastOwnMoveAt: "2026-11-20T02:00:00.000Z" }).steering)
      .toMatchObject({ movesOnItsOwn: false, lastOwnMoveAt: "2026-11-20T02:00:00.000Z" });
  });

  it("asks for the Gateway to be updated to turn it when its program is older, and not otherwise (10.3)", () => {
    expect(card(undefined, "0.3.4").gateway).toMatchObject({ turnsNeedUpdate: true, needsUpdate: false });
    expect(card(undefined, PAN_TILT_GATEWAY_VERSION).gateway).toMatchObject({ turnsNeedUpdate: false });
    expect(card(undefined, null).gateway).toMatchObject({ turnsNeedUpdate: false });
    // A camera that does not turn is never asked.
    const fixed = card(undefined, "0.3.4", DEFINITIONS.slice(0, 2));
    expect(fixed.gateway).not.toHaveProperty("turnsNeedUpdate");
    expect(fixed.steering).toBeNull();
  });

  it("knows a device turns from its entries, for any model", () => {
    expect(steersByView(DEFINITIONS)).toBe(true);
    expect(steersByView([{ name: FREE, kind: "physical_action", action: FREE_ENTRY }])).toBe(true);
    expect(steersByView(DEFINITIONS.slice(0, 2))).toBe(false);
  });
});

describe("the owner's routes for views and ranges (3.1, 3.4, 5.4)", () => {
  const users = {
    saveDeviceView: vi.fn(async () => ({ ok: "saved" })),
    renameDeviceView: vi.fn(async () => ({ ok: "renamed" })),
    removeDeviceView: vi.fn(async () => ({ ok: "removed" })),
    setSettingRange: vi.fn(async () => ({ ok: "range" })),
  };
  const api = createApi({ users: users as never, publicOrigin: "https://animates.example" });
  const auth = { authorization: "Bearer member-token" };
  const base = `/api/worlds/${OWNED}/devices/${CAMERA}`;

  it("call the owner's service with the World, the device and the body", async () => {
    expect((await api.inject({ method: "POST", url: `${base}/views`, headers: auth, payload: { name: "The gate", observationId: ACTION } })).json()).toEqual({ ok: "saved" });
    expect(users.saveDeviceView).toHaveBeenCalledWith("member-token", OWNED, CAMERA, { name: "The gate", observationId: ACTION });
    await api.inject({ method: "PATCH", url: `${base}/views/v1`, headers: auth, payload: { name: "Gate" } });
    expect(users.renameDeviceView).toHaveBeenCalledWith("member-token", OWNED, "v1", { name: "Gate" });
    await api.inject({ method: "DELETE", url: `${base}/views/v1`, headers: auth });
    expect(users.removeDeviceView).toHaveBeenCalledWith("member-token", OWNED, "v1");
    await api.inject({ method: "PUT", url: `${base}/ranges/${FREE}/pan`, headers: auth, payload: { smallest: -0.5, largest: 0.5 } });
    expect(users.setSettingRange).toHaveBeenCalledWith("member-token", OWNED, CAMERA, FREE, "pan", { smallest: -0.5, largest: 0.5 });
  });
});
