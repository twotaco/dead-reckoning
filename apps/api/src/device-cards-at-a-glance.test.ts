import type { TenantRepositories, TenantTransactionRunner, WorkspaceSnapshot } from "@dead-reckoning/postgres";
import { describe, expect, it, vi } from "vitest";

import { createApi } from "./app.js";
import { projectWorld } from "./animates-world.js";
import { LocalMissionControlService } from "./mission-control.js";
import { publicImagePath } from "./skin-images.js";
import { UserWorldsService, type MemberWorld, type SessionVerifier, type WorldDirectory } from "./user-worlds.js";

const NOW = new Date("2026-11-20T10:00:00.000Z");
const BATTERY = "tuya.reading.battery-state";
const UNLOCK = "tuya.action.remote-unlock";
const DOORBELL = "tuya.event.doorbell";
const OPEN = "tuya.event.unlock-card";

function snapshot(): WorkspaceSnapshot {
  const capability = (name: string, kind: string, extra: Record<string, unknown> = {}) => ({
    providerId: "p-lock", name, kind, status: "available" as const, observedResult: "fine", ownerEnabled: true, readingAt: null,
    readingTimeUnknown: false, ...extra,
  });
  return {
    environment: { id: "env", slug: "w", name: "W", description: null, experience: null, timeZone: "UTC", theme: null, themePrompt: null,
      scenario: "", heartbeatMinutes: null, moveBudget: 0, spendAlarm: null, mode: "setup", hours: null },
    mates: [], channel: [], deviceReports: [], timeline: [],
    devices: [{
      providerId: "p-lock", alias: "Front door", placement: null, status: "active", paused: false, modelId: "model-lock",
      partModelIds: [], controller: null, heldController: null, found: null, gateway: null,
    }],
    capabilities: [
      capability(BATTERY, "read"),
      capability(UNLOCK, "physical_action", { ownerEnabled: false }),
      capability(DOORBELL, "read", { hidden: true }),
      capability(OPEN, "read", { ownerEnabled: false }),
    ],
    registry: [{
      id: "model-lock", slug: "tuya-door-lock", manufacturer: "Tuya", model: "Lock", category: null, connectionType: null,
      connectionDetail: null, notes: null, origin: "curated", provenCapabilities: 0, connections: [],
      capabilities: [
        { name: BATTERY, kind: "read", summary: "Battery." },
        { name: UNLOCK, kind: "physical_action", summary: "Unlock.", verbs: ["unlocks"] },
        { name: DOORBELL, kind: "read", summary: "Doorbell.", verbs: ["alerts", "sounds"] },
        { name: OPEN, kind: "read", summary: "Opened with a card.", verbs: ["unlocks"] },
      ],
    }],
    protocols: [],
  } as unknown as WorkspaceSnapshot;
}

describe("what the card is sent (Requirements 2.2, 3.2, 7.2, 7.11)", () => {
  const lock = projectWorld(snapshot(), publicImagePath, NOW).smallWorld.devices[0]!;
  const of = (name: string) => lock.capabilities.find((item) => item.name === name)!;

  it("sends use on each capability: a sense hidden before this story is Not on this device, a Control that starts Off is Not using", () => {
    expect(of(DOORBELL).use).toBe("not_on_device");
    expect(of(UNLOCK).use).toBe("not_using");
    expect(of(OPEN).use).toBe("not_using");
    expect(of(BATTERY).use).toBe("in_use");
    expect(of(DOORBELL)).toMatchObject({ hidden: true });
  });

  it("sends verbs from the registry entry, and none for a capability that has none", () => {
    expect(of(DOORBELL).verbs).toEqual(["alerts", "sounds"]);
    expect(of(UNLOCK).verbs).toEqual(["unlocks"]);
    expect(of(BATTERY).verbs).toEqual([]);
  });
});

describe("the owner's use route (Requirements 7.1, 7.10)", () => {
  const ORG = "6f1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
  const OWNED = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4e";
  const OTHER_WORLD = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4f";
  const LOCK = "3a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c41";
  const verifier: SessionVerifier = { verify: async () => ({ subject: "auth-user-1" }) };
  const member = (role: MemberWorld["role"]): MemberWorld =>
    ({ userId: "u", organizationId: ORG, environmentId: OWNED, slug: "cottage", name: "Cottage", description: null, experience: null, role, personal: true });

  function api(role: MemberWorld["role"]) {
    const setCapabilityUse = vi.fn(async () => undefined);
    const contexts: string[] = [];
    const runner: TenantTransactionRunner = {
      run: async (context, operation) => {
        contexts.push(context.operation);
        return operation({ worldSetup: { setCapabilityUse } } as unknown as TenantRepositories);
      },
    };
    const directory = { listWorlds: async () => [member(role)] } as unknown as WorldDirectory;
    const users = new UserWorldsService(verifier, directory, runner);
    vi.spyOn(users, "getWorld").mockResolvedValue({ ok: true } as never);
    return { app: createApi({ missionControl: new LocalMissionControlService(), users, publicOrigin: "https://animates.example" }), setCapabilityUse, contexts };
  }
  const url = (world = OWNED, device = LOCK, name = DOORBELL) => `/api/worlds/${world}/devices/${device}/capabilities/${name}/use`;
  const auth = { authorization: "Bearer good" };

  it("sets each of the three states, in the owner's approval transaction", async () => {
    const owner = api("administrator");
    for (const use of ["in_use", "not_using", "not_on_device"]) {
      expect((await owner.app.inject({ method: "PUT", url: url(), headers: auth, payload: { use } })).statusCode).toBe(200);
    }
    expect(owner.setCapabilityUse.mock.calls).toEqual([
      [OWNED, LOCK, DOORBELL, "in_use"], [OWNED, LOCK, DOORBELL, "not_using"], [OWNED, LOCK, DOORBELL, "not_on_device"],
    ]);
    expect(owner.contexts).toEqual(["action_approval", "action_approval", "action_approval"]);
  });

  it("refuses a bad value, no token, a bad id, and another World's device without reaching the database", async () => {
    const owner = api("administrator");
    for (const use of ["off", "", 3, null, true]) {
      expect((await owner.app.inject({ method: "PUT", url: url(), headers: auth, payload: { use } })).statusCode).toBe(400);
    }
    expect((await owner.app.inject({ method: "PUT", url: url(), payload: { use: "in_use" } })).statusCode).toBe(401);
    expect((await owner.app.inject({ method: "PUT", url: url(OWNED, "not-a-uuid"), headers: auth, payload: { use: "in_use" } })).statusCode).toBe(400);
    expect((await owner.app.inject({ method: "PUT", url: url(OTHER_WORLD), headers: auth, payload: { use: "in_use" } })).statusCode).toBe(404);
    expect(owner.setCapabilityUse).not.toHaveBeenCalled();
  });

  it("refuses an operator and an observer", async () => {
    for (const role of ["operator", "observer"] as const) {
      const other = api(role);
      expect((await other.app.inject({ method: "PUT", url: url(), headers: auth, payload: { use: "not_using" } })).statusCode).toBe(403);
      expect(other.setCapabilityUse).not.toHaveBeenCalled();
    }
  });
});
