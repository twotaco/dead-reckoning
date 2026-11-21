import { createHash } from "node:crypto";

import type { TenantRepositories, TenantTransactionRunner, VerifiedPrincipalContext } from "@dead-reckoning/postgres";
import { describe, expect, it, vi } from "vitest";

import { createApi } from "./app.js";
import { ControllerError, type ControllerService } from "./controllers.js";
import { GatewayService, gatewayInstallCommand } from "./gateways.js";
import { LocalMissionControlService } from "./mission-control.js";
import { UserWorldsService, type MemberWorld, type SessionVerifier, type WorldDirectory } from "./user-worlds.js";

const ORG = "6f1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const OWNED = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4e";
const SHARED = "1a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4f";
const USER = "2a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c40";
const DEVICE = "3a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c41";
const OTHER_DEVICE = "3a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c42";
const PRINCIPAL = "4a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c43";
const TOKEN = "t".repeat(43);

const camera = {
  provider_id: DEVICE,
  device_name: "Deck cam",
  model_slug: "tplink-tapo-c520ws",
  way: {
    via: "wifi", reachedBy: ["gateway"], protocol: "rtsp-onvif",
    features: { still: "rtsp.frame-observation", motion: "onvif.event-observation", "pan-tilt": "onvif.ptz-control" },
    defaults: { eventPort: 2020, streamPath: "stream2", stillMinutes: 45 },
  },
  protocol: {
    slug: "rtsp-onvif", version: 1,
    features: { still: { kind: "reading" }, motion: { kind: "event" }, "pan-tilt": { kind: "action" } },
    connectionFields: {
      address: { label: "Camera address", required: true },
      username: { label: "Camera account", required: true },
      // A registry that wrongly carried a value for a secret must not send it.
      password: { label: "Camera password", required: true, secret: true, default: "hunter2" },
      eventPort: { label: "Event port", default: 80 },
      streamPort: { label: "Stream port", default: 554 },
      streamPath: { label: "Stream path", default: "stream1" },
    },
    settings: {
      stillMinutes: { label: "Minutes between routine stills", unit: "minutes", min: 5, max: 1440, default: 30 },
      episodeGapSeconds: { label: "Seconds", unit: "seconds", min: 10, max: 600, default: 60 },
    },
  },
};

function harness(options: { assigned?: boolean } = {}) {
  const assigned = options.assigned ?? true;
  const calls: { sql: string; values: readonly unknown[] }[] = [];
  const database = {
    query: vi.fn(async (sql: string, values: readonly unknown[]) => {
      calls.push({ sql, values });
      if (sql.includes("app.touch_gateway")) return { rows: [{ seen: values[0] instanceof Buffer && values[0].equals(createHash("sha256").update(TOKEN).digest()) }] };
      if (sql.includes("app.record_gateway_online")) return { rows: [] };
      if (sql.includes("app.list_gateway_devices")) return { rows: assigned ? [camera] : [] };
      if (sql.includes("app.resolve_gateway_device")) {
        return { rows: assigned && values[1] === DEVICE
          ? [{ principal_id: PRINCIPAL, organization_id: ORG, environment_id: OWNED, provider_id: DEVICE }] : [] };
      }
      if (sql.includes("app.pair_gateway")) return { rows: [{ world_name: "Cottage", gateway_name: "Study Mac" }] };
      throw new Error(`unexpected query: ${sql}`);
    }),
  };
  const controllers = {
    reportFor: vi.fn(async () => undefined),
    observeFor: vi.fn(async () => ({ disposition: "created", observation: { id: "obs-1" } })),
    addStillFor: vi.fn(async () => "media-1"),
  };
  const gateways = new GatewayService(database as never, controllers as unknown as ControllerService);
  return { database, calls, controllers, gateways };
}

describe("a Gateway's device list", () => {
  it("merges each device's protocol with its model's defaults, and carries no login", async () => {
    const { gateways, calls } = harness();
    const [device] = await gateways.devices(TOKEN, "rtsp-onvif@1");
    expect(device).toMatchObject({
      id: DEVICE, name: "Deck cam", model: "tplink-tapo-c520ws", protocol: { slug: "rtsp-onvif", version: 1 },
      features: { still: "rtsp.frame-observation", motion: "onvif.event-observation", "pan-tilt": "onvif.ptz-control" },
    });
    // The model's defaults replace the protocol's; the rest stay.
    expect(device?.connectionFields.eventPort).toMatchObject({ default: 2020 });
    expect(device?.connectionFields.streamPath).toMatchObject({ default: "stream2" });
    expect(device?.connectionFields.streamPort).toMatchObject({ default: 554 });
    expect(device?.settings.stillMinutes).toMatchObject({ default: 45, min: 5, max: 1440 });
    expect(device?.settings.episodeGapSeconds).toMatchObject({ default: 60 });
    // Fields to ask for, never a value: a secret has no default, and no field is filled in.
    expect(device?.connectionFields.password).toEqual({ label: "Camera password", required: true, secret: true });
    expect(device?.connectionFields.address).toEqual({ label: "Camera address", required: true });
    expect(JSON.stringify(device)).not.toContain("hunter2");
    // It also says what the Gateway speaks, and counts as seen.
    expect(calls[0]?.values[1]).toBe(JSON.stringify([{ protocol: "rtsp-onvif", version: 1 }]));
  });

  it("refuses a token that is not a current Gateway's, and a malformed speaks list", async () => {
    const { gateways } = harness();
    await expect(gateways.devices("x".repeat(43))).rejects.toMatchObject({ code: "unauthenticated" });
    await expect(gateways.devices(undefined)).rejects.toMatchObject({ code: "unauthenticated" });
    await expect(gateways.devices(TOKEN, "not a protocol")).rejects.toMatchObject({ code: "invalid_input" });
    await expect(gateways.devices(TOKEN, "rtsp-onvif@x")).rejects.toMatchObject({ code: "invalid_input" });
  });
});

describe("what a Gateway reports for a device", () => {
  it("stores checks as the device's own part, under the capabilities its model maps", async () => {
    const { gateways, controllers } = harness();
    await gateways.checks(TOKEN, DEVICE, {
      checks: [{ capability: "rtsp.frame-observation", ok: true, result: "A 40 KB still." }],
    });
    const [scope, inventory] = controllers.reportFor.mock.calls[0] as unknown as [
      { context: VerifiedPrincipalContext; providerId: string; source: string },
      { parts: { model: string; via: string; checks: unknown[] }[] },
    ];
    expect(scope.providerId).toBe(DEVICE);
    expect(scope.source).toBe("gateway");
    expect(scope.context).toMatchObject({ principalType: "environment_gateway", deviceId: DEVICE, operation: "controller_report" });
    expect(inventory.parts).toHaveLength(1);
    expect(inventory.parts[0]).toMatchObject({ model: "tplink-tapo-c520ws", via: "wifi" });
    expect(inventory.parts[0]?.checks).toEqual([{ capability: "rtsp.frame-observation", ok: true, result: "A 40 KB still." }]);
  });

  // Steer gateway cameras: the camera's pan and tilt now has code behind it, so its check is taken like any control's.
  it("refuses a check for a capability its model does not map, and takes one of the camera's pan and tilt", async () => {
    const { gateways, controllers } = harness();
    await expect(gateways.checks(TOKEN, DEVICE, { checks: [{ capability: "made.up-capability", ok: true, result: "x" }] }))
      .rejects.toBeInstanceOf(ControllerError);
    expect(controllers.reportFor).not.toHaveBeenCalled();
    await gateways.checks(TOKEN, DEVICE, { checks: [{ capability: "onvif.ptz-control", ok: true, result: "x" }] });
    expect(controllers.reportFor).toHaveBeenCalledTimes(1);
  });

  it("sends an Observation only of a capability its model maps to a reading or an event", async () => {
    const { gateways, controllers } = harness();
    const body = { key: "k-1", observationType: "onvif.event-observation", at: "2026-11-15T01:00:00Z", fact: { summary: "Motion in view." } };
    await gateways.observe(TOKEN, DEVICE, body);
    expect(controllers.observeFor).toHaveBeenCalledTimes(1);
    expect(vi.mocked(controllers.observeFor).mock.calls[0]?.[0]).toMatchObject({
      providerId: DEVICE, source: "gateway", context: { operation: "observation_ingest", deviceId: DEVICE },
    });
    for (const observationType of ["onvif.ptz-control", "local.telemetry.robot-state"]) {
      await expect(gateways.observe(TOKEN, DEVICE, { ...body, observationType })).rejects.toBeInstanceOf(ControllerError);
    }
    expect(controllers.observeFor).toHaveBeenCalledTimes(1);
  });

  it("takes a still under the media scope of the one device", async () => {
    const { gateways, controllers } = harness();
    await expect(gateways.addStill(TOKEN, DEVICE, new Uint8Array(200))).resolves.toBe("media-1");
    expect(vi.mocked(controllers.addStillFor).mock.calls[0]?.[0].context).toMatchObject({ operation: "media_upload", deviceId: DEVICE });
  });

  it("refuses a device that is not assigned to it, and a malformed id, before anything runs", async () => {
    const { gateways, controllers } = harness({ assigned: false });
    const body = { key: "k-1", observationType: "onvif.event-observation", at: "2026-11-15T01:00:00Z", fact: {} };
    await expect(gateways.observe(TOKEN, DEVICE, body)).rejects.toMatchObject({ code: "unauthenticated" });
    await expect(gateways.checks(TOKEN, DEVICE, { checks: [] })).rejects.toMatchObject({ code: "unauthenticated" });
    await expect(gateways.addStill(TOKEN, DEVICE, new Uint8Array(200))).rejects.toMatchObject({ code: "unauthenticated" });
    await expect(gateways.observe(TOKEN, "not-a-uuid", body)).rejects.toMatchObject({ code: "invalid_input" });
    expect(controllers.observeFor).not.toHaveBeenCalled();
    expect(controllers.reportFor).not.toHaveBeenCalled();
    expect(controllers.addStillFor).not.toHaveBeenCalled();
  });

  it("pairs with a one-time code and returns a token only the Gateway keeps", async () => {
    const { gateways, calls } = harness();
    const paired = await gateways.pair({ code: "c".repeat(24), computer: "macOS 15", speaks: [{ protocol: "rtsp-onvif", version: 1 }] });
    expect(paired).toMatchObject({ worldName: "Cottage", gatewayName: "Study Mac" });
    expect(paired.token.length).toBeGreaterThanOrEqual(32);
    const [codeHash, tokenHash, computer, speaks] = calls[0]!.values as [Buffer, Buffer, string, string];
    expect(codeHash.toString("hex")).toBe(createHash("sha256").update("c".repeat(24)).digest("hex"));
    expect(tokenHash.toString("hex")).toBe(createHash("sha256").update(paired.token).digest("hex"));
    expect([computer, speaks]).toEqual(["macOS 15", JSON.stringify([{ protocol: "rtsp-onvif", version: 1 }])]);
    await expect(gateways.pair({ code: "short" })).rejects.toMatchObject({ code: "invalid_input" });
  });
});

describe("the gateway routes", () => {
  it("serves the installer and program, and no claim or result outside one device", async () => {
    const { gateways } = harness();
    const api = createApi({
      gateways, publicOrigin: "https://animates.example",
      gatewayProgram: { installer: "origin=__ANIMATES_ORIGIN__", program: "print('gateway')" },
    });
    const installer = await api.inject({ method: "GET", url: "/gateway" });
    expect(installer.body).toBe("origin=https://animates.example");
    expect((await api.inject({ method: "GET", url: "/api/gateway/gateway.py" })).body).toBe("print('gateway')");

    const listed = await api.inject({ method: "GET", url: "/api/gateway/devices?speaks=rtsp-onvif@1", headers: { authorization: `Bearer ${TOKEN}` } });
    expect(listed.statusCode).toBe(200);
    expect(listed.json<{ devices: unknown[] }>().devices).toHaveLength(1);
    expect((await api.inject({ method: "GET", url: "/api/gateway/devices" })).statusCode).toBe(401);
    const other = await api.inject({
      method: "POST", url: `/api/gateway/devices/${OTHER_DEVICE}/observations`, headers: { authorization: `Bearer ${TOKEN}` },
      payload: { key: "k", observationType: "onvif.event-observation", at: "2026-11-15T01:00:00Z", fact: {} },
    });
    expect(other.statusCode).toBe(401);

    // A claim and a result are only ever for one named device (tuya-devices-through-the-gateway 6.1), so an unscoped route stays absent.
    for (const url of ["/api/gateway/actions/claim", `/api/gateway/actions/${DEVICE}/result`]) {
      expect((await api.inject({ method: "POST", url, headers: { authorization: `Bearer ${TOKEN}` }, payload: {} })).statusCode).toBe(404);
    }
    await api.close();
  });
});

describe("the owner's gateway routes", () => {
  const verifier: SessionVerifier = { verify: async () => ({ subject: "auth-user-1" }) };
  const member = (environmentId: string, role: MemberWorld["role"]): MemberWorld =>
    ({ userId: USER, organizationId: ORG, environmentId, slug: "cottage", name: "Cottage", description: null, experience: null, role, personal: true });

  function owner() {
    const contexts: VerifiedPrincipalContext[] = [];
    const repository = {
      add: vi.fn(async () => "gateway-1"),
      reconnect: vi.fn(async () => undefined),
      remove: vi.fn(async () => undefined),
    };
    const runner: TenantTransactionRunner = {
      run: async (context, operation) => {
        contexts.push(context);
        return operation({ gateways: repository } as unknown as TenantRepositories);
      },
    };
    const directory: WorldDirectory = {
      listWorlds: async () => [member(OWNED, "administrator"), member(SHARED, "observer")],
      createWorld: vi.fn(),
    } as unknown as WorldDirectory;
    const users = new UserWorldsService(verifier, directory, runner);
    const api = createApi({ missionControl: new LocalMissionControlService(), users, publicOrigin: "https://animates.example" });
    return { api, repository, contexts };
  }
  const auth = { authorization: "Bearer good" };

  it("adds a Gateway with a one-time line, reconnects it and removes it, for the owner only", async () => {
    const { api, repository, contexts } = owner();
    const added = await api.inject({ method: "POST", url: `/api/worlds/${OWNED}/gateways`, headers: auth, payload: { name: " Study Mac " } });
    expect(added.statusCode).toBe(201);
    const { id, command, expiresAt } = added.json<{ id: string; command: string; expiresAt: string }>();
    expect(id).toBe("gateway-1");
    expect(command).toMatch(/^curl -fsSL https:\/\/animates\.example\/gateway \| sh -s -- [A-Za-z0-9_-]{24}$/u);
    expect(command).toBe(gatewayInstallCommand("https://animates.example", command.split(" ").at(-1)!));
    const [, name, codeHash, expires] = repository.add.mock.calls[0] as unknown as [string, string, Uint8Array, Date];
    expect(name).toBe("Study Mac");
    expect(Buffer.from(codeHash).toString("hex")).toBe(createHash("sha256").update(command.split(" ").at(-1)!).digest("hex"));
    expect(expires.toISOString()).toBe(expiresAt);
    expect(contexts[0]).toMatchObject({ operation: "tenant_admin", organizationRole: "administrator" });

    const again = await api.inject({ method: "POST", url: `/api/worlds/${OWNED}/gateways/${id}/connect`, headers: auth });
    expect(again.json<{ command: string }>().command).toContain("/gateway | sh -s -- ");
    expect(repository.reconnect).toHaveBeenCalledTimes(1);
    expect((await api.inject({ method: "DELETE", url: `/api/worlds/${OWNED}/gateways/${id}`, headers: auth })).statusCode).toBe(200);
    expect(repository.remove).toHaveBeenCalledWith(id);

    expect((await api.inject({ method: "POST", url: `/api/worlds/${OWNED}/gateways`, headers: auth, payload: { name: "" } })).statusCode).toBe(400);
    for (const request of [
      { method: "POST", url: `/api/worlds/${SHARED}/gateways`, payload: { name: "Nope" } },
      { method: "POST", url: `/api/worlds/${SHARED}/gateways/${id}/connect` },
      { method: "DELETE", url: `/api/worlds/${SHARED}/gateways/${id}` },
    ] as const) {
      expect((await api.inject({ ...request, headers: auth })).statusCode).toBe(403);
    }
    expect(repository.add).toHaveBeenCalledTimes(1);
    await api.close();
  });
});
