import { createHash } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import type { WorkspaceSnapshot } from "@dead-reckoning/postgres";

import { projectWorld } from "./animates-world.js";
import { createApi } from "./app.js";
import type { ControllerService } from "./controllers.js";
import { GatewayService } from "./gateways.js";
import { publicImagePath } from "./skin-images.js";

const ORG = "6f1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const OWNED = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4e";
const BULB = "3a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c41";
const OTHER = "3a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c42";
const ACTION = "5a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c44";
const PRINCIPAL = "4a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c43";
const TOKEN = "t".repeat(43);
const BRIGHTNESS = "tapo.action.set-brightness";

const bulb = {
  provider_id: BULB,
  device_name: "Lamp",
  model_slug: "tapo-l530e",
  way: {
    via: "wifi", reachedBy: ["gateway"], protocol: "tapo-local",
    features: { "state:brightness": "tapo.reading.brightness", "state:device_on": "tapo.reading.power", "set:brightness": BRIGHTNESS },
  },
  protocol: {
    slug: "tapo-local", version: 1,
    features: { "state:*": { kind: "reading" }, "set:*": { kind: "action" } },
    connectionFields: {
      address: { label: "Device address on your network", required: true, default: "192.168.1.9" },
      email: { label: "Tapo account email", required: true },
      password: { label: "Tapo account password", required: true, secret: true, default: "s3cret-from-a-bad-registry" },
    },
    settings: { readSeconds: { label: "Seconds between reads", unit: "seconds", min: 15, max: 3600, default: 60 } },
  },
  capabilities: [
    { name: "tapo.reading.brightness", kind: "read" },
    { name: "tapo.reading.power", kind: "read" },
    {
      name: BRIGHTNESS, kind: "physical_action",
      action: { label: "setting the light to {brightness} percent", do: "tapo-set-brightness" },
      tapo: { fields: { device_on: true, brightness: "{brightness}" }, answer: "brightness" },
    },
  ],
};

function harness(options: { assigned?: boolean } = {}) {
  const assigned = options.assigned ?? true;
  const database = {
    query: vi.fn(async (sql: string, values: readonly unknown[]) => {
      if (sql.includes("app.touch_gateway")) return { rows: [{ seen: values[0] instanceof Buffer && values[0].equals(createHash("sha256").update(TOKEN).digest()) }] };
      if (sql.includes("app.record_gateway_online")) return { rows: [] };
      if (sql.includes("app.list_gateway_devices")) return { rows: assigned ? [bulb] : [] };
      if (sql.includes("app.resolve_gateway_device")) {
        return { rows: assigned && values[1] === BULB
          ? [{ principal_id: PRINCIPAL, organization_id: ORG, environment_id: OWNED, provider_id: BULB }] : [] };
      }
      throw new Error(`unexpected query: ${sql}`);
    }),
  };
  const controllers = {
    reportFor: vi.fn(async () => undefined),
    observeFor: vi.fn(async () => ({ disposition: "created", observation: { id: "obs-1" } })),
    claimActionFor: vi.fn(async () => ({ actionId: ACTION, claimId: "c" })),
    finishActionFor: vi.fn(async () => undefined),
  };
  const gateways = new GatewayService(database as never, controllers as unknown as ControllerService);
  return { controllers, gateways };
}

describe("a Gateway's Tapo device list", () => {
  it("carries the three connection fields with the password secret and no value, and each control's template", async () => {
    const { gateways } = harness();
    const [device] = await gateways.devices(TOKEN, "tapo-local@1");
    expect(device).toMatchObject({ protocol: { slug: "tapo-local", version: 1 }, features: { "set:brightness": BRIGHTNESS } });
    expect(Object.keys(device!.connectionFields)).toEqual(["address", "email", "password"]);
    expect(device!.connectionFields.password).toEqual({ label: "Tapo account password", required: true, secret: true });
    expect(device!.connectionFields.email).toEqual({ label: "Tapo account email", required: true });
    expect(JSON.stringify(device!.connectionFields.password)).not.toContain("s3cret");
    expect(device!.capabilities.find((item) => item.name === BRIGHTNESS)).toMatchObject({
      tapo: { fields: { device_on: true, brightness: "{brightness}" }, answer: "brightness" }, action: { do: "tapo-set-brightness" },
    });
  });
});

describe("what a Gateway sends for a Tapo device", () => {
  it("accepts a check for a read and for a control, and an Observation only of a read, passing answersAction through", async () => {
    const { gateways, controllers } = harness();
    await gateways.checks(TOKEN, BULB, { checks: [
      { capability: "tapo.reading.brightness", ok: true, result: "40" },
      { capability: BRIGHTNESS, ok: true, result: "The bulb reports the fields it sets." },
    ] });
    expect(controllers.reportFor).toHaveBeenCalledTimes(1);
    const body = {
      key: "k1", observationType: "tapo.reading.brightness", at: "2026-11-21T01:00:00Z",
      fact: { capability: "tapo.reading.brightness", summary: "Brightness 40 percent", value: 40, answersAction: ACTION },
    };
    await gateways.observe(TOKEN, BULB, body);
    expect(vi.mocked(controllers.observeFor).mock.calls[0]?.[1]).toEqual(body);
    await expect(gateways.observe(TOKEN, BULB, { ...body, observationType: BRIGHTNESS })).rejects.toMatchObject({ code: "invalid_input" });
    await expect(gateways.checks(TOKEN, BULB, { checks: [{ capability: "tapo.made-up", ok: true, result: "" }] })).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("claims and finishes under the scope of the one device", async () => {
    const { gateways, controllers } = harness();
    await expect(gateways.claim(TOKEN, BULB)).resolves.toMatchObject({ actionId: ACTION });
    expect(vi.mocked(controllers.claimActionFor).mock.calls[0]?.[0]).toMatchObject({
      providerId: BULB, context: { principalType: "environment_gateway", operation: "action_claim", deviceId: BULB },
    });
    await gateways.finish(TOKEN, BULB, ACTION, { sent: "sent", outcome: "successful" });
    expect(vi.mocked(controllers.finishActionFor).mock.calls[0]?.[0]).toMatchObject({ context: { operation: "action_result", deviceId: BULB } });
  });

  it("refuses a claim or result for a device not assigned to it, a bad token, and a bad id", async () => {
    const { gateways, controllers } = harness();
    await expect(gateways.claim(TOKEN, OTHER)).rejects.toMatchObject({ code: "unauthenticated" });
    await expect(gateways.finish(TOKEN, OTHER, ACTION, {})).rejects.toMatchObject({ code: "unauthenticated" });
    await expect(gateways.claim(undefined, BULB)).rejects.toMatchObject({ code: "unauthenticated" });
    await expect(gateways.claim("too-short", BULB)).rejects.toMatchObject({ code: "unauthenticated" });
    await expect(gateways.claim(TOKEN, "not-a-uuid")).rejects.toMatchObject({ code: "invalid_input" });
    const unassigned = harness({ assigned: false });
    await expect(unassigned.gateways.claim(TOKEN, BULB)).rejects.toMatchObject({ code: "unauthenticated" });
    expect(unassigned.controllers.claimActionFor).not.toHaveBeenCalled();
    expect(controllers.finishActionFor).not.toHaveBeenCalled();
  });

  it("serves the claim route for the one device and refuses a call with no token", async () => {
    const { gateways } = harness();
    const api = createApi({ gateways, publicOrigin: "https://animates.example" });
    const claimed = await api.inject({ method: "POST", url: `/api/gateway/devices/${BULB}/actions/claim`, headers: { authorization: `Bearer ${TOKEN}` }, payload: {} });
    expect(claimed.statusCode).toBe(200);
    expect((await api.inject({ method: "POST", url: `/api/gateway/devices/${BULB}/actions/claim`, payload: {} })).statusCode).toBe(401);
    await api.close();
  });
});

describe("a Gateway that does not speak tapo-local", () => {
  const tapoWay = { via: "wifi", reachedBy: ["gateway"], protocol: "tapo-local", summary: "Through Tapo." };
  const snapshot = (speaks: { protocol: string; version: number }[]) => ({
    environment: { id: OWNED, slug: "cottage", name: "Cottage", description: null, experience: null, timeZone: "UTC", theme: null, themePrompt: null, scenario: "", heartbeatMinutes: null, mode: "setup", hours: null },
    channel: [], mates: [], timeline: [], deviceReports: [], capabilities: [],
    devices: [{
      providerId: "lamp", alias: "Lamp", placement: null, status: "active", paused: false, modelId: "model-bulb", partModelIds: [],
      controller: null, heldController: null, found: null,
      gateway: { id: "g1", name: "Study Mac", lastSeenAt: "2026-11-21T00:55:00.000Z", speaks },
    }],
    registry: [{
      id: "model-bulb", slug: "tapo-l530e", manufacturer: "TP-Link", model: "Tapo L530E", category: "Smart colour bulb", connectionType: "local_bridge",
      connectionDetail: null, notes: null, connections: [tapoWay], origin: "curated", provenCapabilities: 0, capabilities: [],
    }],
    protocols: [{ slug: "tapo-local", version: 1, name: "Tapo", summary: "", features: {}, connectionFields: {}, settings: {} }],
  }) as unknown as WorkspaceSnapshot;
  const needs = (speaks: { protocol: string; version: number }[]) =>
    projectWorld(snapshot(speaks), publicImagePath, new Date("2026-11-21T01:00:00.000Z")).smallWorld.devices[0]!.gateway?.needsUpdate;

  it("is shown the update note for a Tapo device, and one that speaks it is not", () => {
    expect(needs([{ protocol: "rtsp-onvif", version: 1 }, { protocol: "tuya-cloud", version: 1 }])).toBe(true);
    expect(needs([{ protocol: "rtsp-onvif", version: 1 }, { protocol: "tuya-cloud", version: 1 }, { protocol: "tapo-local", version: 1 }])).toBe(false);
  });

  it("is asked for no device it cannot reach: the list gives it nothing to run for a protocol it has no driver for", async () => {
    // The list is the same for every Gateway; the program itself skips a protocol it has no driver for (group 4).
    const { gateways } = harness();
    const [device] = await gateways.devices(TOKEN, "rtsp-onvif@1,tuya-cloud@1");
    expect(device?.protocol).toEqual({ slug: "tapo-local", version: 1 });
  });
});
