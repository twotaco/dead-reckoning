import { createHash } from "node:crypto";

import type { TenantRepositories, TenantTransactionRunner } from "@dead-reckoning/postgres";
import { describe, expect, it, vi } from "vitest";

import { createApi } from "./app.js";
import type { ControllerService } from "./controllers.js";
import { GatewayService } from "./gateways.js";
import { LocalMissionControlService } from "./mission-control.js";
import { UserWorldsService, type MemberWorld, type SessionVerifier, type WorldDirectory } from "./user-worlds.js";

const ORG = "6f1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const OWNED = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4e";
const USER = "2a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c40";
const LOCK = "3a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c41";
const OTHER = "3a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c42";
const ACTION = "5a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c44";
const PRINCIPAL = "4a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c43";
const TOKEN = "t".repeat(43);
const UNLOCK = "tuya.action.remote-unlock";

const lock = {
  provider_id: LOCK,
  device_name: "Front door",
  model_slug: "tuya-door-lock",
  way: {
    via: "cloud", reachedBy: ["gateway"], protocol: "tuya-cloud",
    features: {
      "status:battery_state": "tuya.reading.battery-state",
      "status:unlock_fingerprint": "tuya.event.unlock-fingerprint",
      "operation:door-lock-remote-unlock": UNLOCK,
      "command:lock_motor_state": "tuya.action.lock",
    },
  },
  protocol: {
    slug: "tuya-cloud", version: 1,
    features: {
      "status:*": { kind: "reading" }, "command:*": { kind: "action" },
      "operation:door-lock-remote-unlock": { kind: "action" },
    },
    connectionFields: {
      dataCenter: { label: "Tuya data center", required: true, default: "us" },
      accessId: { label: "Access ID", required: true },
      accessSecret: { label: "Access secret", required: true, secret: true, default: "s3cret-from-a-bad-registry" },
      deviceId: { label: "Tuya device id", required: true },
    },
    settings: {},
  },
  capabilities: [
    { name: "tuya.reading.battery-state", kind: "read" },
    { name: UNLOCK, kind: "physical_action", sensitive: true },
    { name: "tuya.action.lock", kind: "physical_action", command: { code: "lock_motor_state", value: true } },
  ],
};

function harness(options: { assigned?: boolean } = {}) {
  const assigned = options.assigned ?? true;
  const database = {
    query: vi.fn(async (sql: string, values: readonly unknown[]) => {
      if (sql.includes("app.touch_gateway")) return { rows: [{ seen: values[0] instanceof Buffer && values[0].equals(createHash("sha256").update(TOKEN).digest()) }] };
      if (sql.includes("app.record_gateway_online")) return { rows: [] };
      if (sql.includes("app.list_gateway_devices")) return { rows: assigned ? [lock] : [] };
      if (sql.includes("app.resolve_gateway_device")) {
        return { rows: assigned && values[1] === LOCK
          ? [{ principal_id: PRINCIPAL, organization_id: ORG, environment_id: OWNED, provider_id: LOCK }] : [] };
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

describe("a Gateway's Tuya device list", () => {
  it("merges pattern features, carries each capability definition, and holds no login", async () => {
    const { gateways } = harness();
    const [device] = await gateways.devices(TOKEN, "tuya-cloud@1");
    expect(device).toMatchObject({
      protocol: { slug: "tuya-cloud", version: 1 },
      features: { "status:battery_state": "tuya.reading.battery-state", "command:lock_motor_state": "tuya.action.lock" },
    });
    expect(device?.capabilities).toContainEqual({ name: "tuya.action.lock", kind: "physical_action", command: { code: "lock_motor_state", value: true } });
    expect(device?.connectionFields.accessSecret).toEqual({ label: "Access secret", required: true, secret: true });
    expect(device?.connectionFields.accessId).toEqual({ label: "Access ID", required: true });
    expect(JSON.stringify(device)).not.toContain("s3cret");
  });
});

describe("what a Gateway sends for a Tuya device", () => {
  it("accepts a check for a read matched by a pattern, and for a Control, but an Observation only of a read", async () => {
    const { gateways, controllers } = harness();
    await gateways.checks(TOKEN, LOCK, { checks: [
      { capability: "tuya.reading.battery-state", ok: true, result: "high" },
      { capability: UNLOCK, ok: true, result: "The lock offers it." },
      { capability: "tuya.action.lock", ok: false, result: "the device does not offer that code" },
    ] });
    expect(controllers.reportFor).toHaveBeenCalledTimes(1);
    const body = { key: "k", observationType: "tuya.reading.battery-state", at: "2026-11-19T01:00:00Z", fact: { summary: "high" } };
    await gateways.observe(TOKEN, LOCK, body);
    expect(controllers.observeFor).toHaveBeenCalledTimes(1);
    await expect(gateways.observe(TOKEN, LOCK, { ...body, observationType: UNLOCK })).rejects.toMatchObject({ code: "invalid_input" });
    await expect(gateways.checks(TOKEN, LOCK, { checks: [{ capability: "tuya.made-up", ok: true, result: "" }] }))
      .rejects.toMatchObject({ code: "invalid_input" });
  });

  it("claims and finishes under the scope of the one device", async () => {
    const { gateways, controllers } = harness();
    await expect(gateways.claim(TOKEN, LOCK)).resolves.toMatchObject({ actionId: ACTION });
    expect(vi.mocked(controllers.claimActionFor).mock.calls[0]?.[0]).toMatchObject({
      providerId: LOCK, context: { principalType: "environment_gateway", operation: "action_claim", deviceId: LOCK },
    });
    await gateways.finish(TOKEN, LOCK, ACTION, { sent: "sent", outcome: "successful" });
    expect(vi.mocked(controllers.finishActionFor).mock.calls[0]?.[0]).toMatchObject({ context: { operation: "action_result", deviceId: LOCK } });
    expect(controllers.finishActionFor).toHaveBeenCalledWith(expect.anything(), ACTION, { sent: "sent", outcome: "successful" });
  });

  it("refuses a claim or result for a device not assigned to it, a bad token, and a bad id", async () => {
    const { gateways, controllers } = harness();
    await expect(gateways.claim(TOKEN, OTHER)).rejects.toMatchObject({ code: "unauthenticated" });
    await expect(gateways.finish(TOKEN, OTHER, ACTION, {})).rejects.toMatchObject({ code: "unauthenticated" });
    await expect(gateways.claim(undefined, LOCK)).rejects.toMatchObject({ code: "unauthenticated" });
    await expect(gateways.claim(TOKEN, "not-a-uuid")).rejects.toMatchObject({ code: "invalid_input" });
    const unassigned = harness({ assigned: false });
    await expect(unassigned.gateways.claim(TOKEN, LOCK)).rejects.toMatchObject({ code: "unauthenticated" });
    expect(unassigned.controllers.claimActionFor).not.toHaveBeenCalled();
    expect(controllers.finishActionFor).not.toHaveBeenCalled();
  });
});

describe("the Tuya routes", () => {
  it("serves claim and result for one device, and refuses a call with no token or for another device", async () => {
    const { gateways, controllers } = harness();
    const api = createApi({ gateways, publicOrigin: "https://animates.example" });
    const auth = { authorization: `Bearer ${TOKEN}` };
    const claimed = await api.inject({ method: "POST", url: `/api/gateway/devices/${LOCK}/actions/claim`, headers: auth, payload: {} });
    expect(claimed.statusCode).toBe(200);
    expect(claimed.json()).toMatchObject({ action: { actionId: ACTION } });
    const result = await api.inject({
      method: "POST", url: `/api/gateway/devices/${LOCK}/actions/${ACTION}/result`, headers: auth, payload: { sent: "sent", outcome: "successful" },
    });
    expect(result.statusCode).toBe(200);
    expect(controllers.finishActionFor).toHaveBeenCalledTimes(1);

    for (const url of [`/api/gateway/devices/${LOCK}/actions/claim`, `/api/gateway/devices/${LOCK}/actions/${ACTION}/result`]) {
      expect((await api.inject({ method: "POST", url, payload: {} })).statusCode).toBe(401);
    }
    for (const url of [`/api/gateway/devices/${OTHER}/actions/claim`, `/api/gateway/devices/${OTHER}/actions/${ACTION}/result`]) {
      expect((await api.inject({ method: "POST", url, headers: auth, payload: {} })).statusCode).toBe(401);
    }
    expect(controllers.claimActionFor).toHaveBeenCalledTimes(1);
    await api.close();
  });
});

describe("the owner's capability switch route", () => {
  const verifier: SessionVerifier = { verify: async () => ({ subject: "auth-user-1" }) };
  const member = (role: MemberWorld["role"]): MemberWorld =>
    ({ userId: USER, organizationId: ORG, environmentId: OWNED, slug: "cottage", name: "Cottage", description: null, experience: null, role, personal: true });

  function owner(role: MemberWorld["role"]) {
    const setSwitch = vi.fn(async () => undefined);
    const runner: TenantTransactionRunner = {
      run: async (_context, operation) => operation({ deviceActions: { setSwitch } } as unknown as TenantRepositories),
    };
    const directory = { listWorlds: async () => [member(role)] } as unknown as WorldDirectory;
    const users = new UserWorldsService(verifier, directory, runner);
    vi.spyOn(users, "getWorld").mockResolvedValue({ ok: true } as never);
    const api = createApi({ missionControl: new LocalMissionControlService(), users, publicOrigin: "https://animates.example" });
    return { api, setSwitch };
  }
  const url = `/api/worlds/${OWNED}/devices/${LOCK}/capabilities/${UNLOCK}/switch`;
  const auth = { authorization: "Bearer good" };

  it("lets the owner turn a capability On or Off, and refuses an operator, an observer, a stranger and a non-boolean", async () => {
    const admin = owner("administrator");
    expect((await admin.api.inject({ method: "PUT", url, headers: auth, payload: { enabled: true } })).statusCode).toBe(200);
    expect(admin.setSwitch).toHaveBeenCalledWith(OWNED, LOCK, UNLOCK, true);
    expect((await admin.api.inject({ method: "PUT", url, headers: auth, payload: { enabled: "yes" } })).statusCode).toBe(400);
    expect((await admin.api.inject({ method: "PUT", url, payload: { enabled: true } })).statusCode).toBe(401);
    expect(admin.setSwitch).toHaveBeenCalledTimes(1);
    // A malformed device id or an over-long capability name is a 400, and never reaches the database.
    for (const bad of [`/api/worlds/${OWNED}/devices/not-a-uuid/capabilities/${UNLOCK}/switch`,
                       `/api/worlds/${OWNED}/devices/${LOCK}/capabilities/${"x".repeat(101)}/switch`]) {
      expect((await admin.api.inject({ method: "PUT", url: bad, headers: auth, payload: { enabled: true } })).statusCode).toBe(400);
    }
    expect(admin.setSwitch).toHaveBeenCalledTimes(1);
    for (const role of ["operator", "observer"] as const) {
      const other = owner(role);
      expect((await other.api.inject({ method: "PUT", url, headers: auth, payload: { enabled: false } })).statusCode).toBe(403);
      expect(other.setSwitch).not.toHaveBeenCalled();
    }
  });
});
