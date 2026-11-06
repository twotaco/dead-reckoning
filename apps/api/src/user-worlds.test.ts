import type {
  TenantRepositories,
  TenantTransactionRunner,
  VerifiedPrincipalContext,
  WorkspaceSnapshot,
  WorldSetupRepository,
} from "@dead-reckoning/postgres";
import { describe, expect, it, vi } from "vitest";

import { createApi } from "./app.js";
import { LocalMissionControlService } from "./mission-control.js";
import {
  UserWorldsError,
  UserWorldsService,
  type MemberWorld,
  type SessionVerifier,
  type WorldDirectory,
} from "./user-worlds.js";

const ORG = "6f1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const OWNED = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4e";
const SHARED = "1a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4f";
const USER = "2a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c40";

const verifier: SessionVerifier = {
  verify: async (token) => {
    if (token !== "good-token") throw new Error("bad token");
    return { subject: "auth-user-1" };
  },
};

function world(environmentId: string, role: MemberWorld["role"], name = "Garage"): MemberWorld {
  return { userId: USER, organizationId: ORG, environmentId, name, description: null, experience: null, role, personal: true };
}

function snapshot(name: string): WorkspaceSnapshot {
  return {
    environment: { id: OWNED, name, description: null, experience: null },
    mates: [],
    devices: [],
    capabilities: [],
    grants: [],
    registry: [],
    deviceReports: [],
    timeline: [],
  };
}

function setupHarness(worlds: MemberWorld[] = [world(OWNED, "administrator"), world(SHARED, "observer", "Friend's shed")]) {
  const contexts: VerifiedPrincipalContext[] = [];
  const setup: WorldSetupRepository = {
    updateWorld: vi.fn(async () => undefined),
    createMate: vi.fn(async () => "mate-id"),
    addDevice: vi.fn(async () => "device-id"),
    removeDevice: vi.fn(async () => undefined),
    setGrant: vi.fn(async () => undefined),
  };
  const runner: TenantTransactionRunner = {
    run: async (context, operation) => {
      contexts.push(context);
      return operation({
        world: { loadWorkspace: async () => snapshot("Garage") },
        worldSetup: setup,
      } as unknown as TenantRepositories);
    },
  };
  const directory: WorldDirectory = {
    listWorlds: async (subject) => (subject === "auth-user-1" ? worlds : []),
    createWorld: async (_subject, name) => {
      if (name === "") throw new UserWorldsError("invalid_input", "World name must be 1 to 80 characters.");
      worlds.push(world("3a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c41", "administrator", name));
      return { environmentId: "3a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c41" };
    },
    proposeModel: vi.fn(async () => ({ id: "model-1" })),
  };
  const users = new UserWorldsService(verifier, directory, runner);
  const api = createApi({
    missionControl: new LocalMissionControlService(),
    users,
    publicConfig: { supabaseUrl: "https://example.supabase.co", supabasePublishableKey: "sb_publishable_test" },
    showcaseEnvironmentId: SHARED,
  });
  return { api, setup, contexts, directory };
}

const auth = { authorization: "Bearer good-token" };

describe("signed-in makers", () => {
  it("serves the public sign-in config and requires a valid session for my worlds", async () => {
    const { api } = setupHarness();
    expect((await api.inject({ method: "GET", url: "/api/config" })).json()).toEqual({
      auth: { supabaseUrl: "https://example.supabase.co", supabasePublishableKey: "sb_publishable_test" },
    });
    expect((await api.inject({ method: "GET", url: "/api/me/worlds" })).statusCode).toBe(401);
    expect((await api.inject({ method: "GET", url: "/api/me/worlds", headers: { authorization: "Bearer forged" } })).statusCode).toBe(401);
    const mine = await api.inject({ method: "GET", url: "/api/me/worlds", headers: auth });
    expect(mine.json().worlds.map((item: MemberWorld) => item.name)).toEqual(["Garage", "Friend's shed"]);
    await api.close();
  });

  it("creates a world owned by the signed-in maker, and explains bad input", async () => {
    const { api } = setupHarness();
    const created = await api.inject({ method: "POST", url: "/api/worlds", headers: auth, payload: { name: "Balcony garden" } });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({ name: "Balcony garden", role: "administrator" });
    const invalid = await api.inject({ method: "POST", url: "/api/worlds", headers: auth, payload: { name: "" } });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json().message).toBe("World name must be 1 to 80 characters.");
    await api.close();
  });

  it("reads a member's world under their own role, and hides worlds they don't belong to", async () => {
    const { api, contexts } = setupHarness();
    const owned = await api.inject({ method: "GET", url: `/api/worlds/${OWNED}`, headers: auth });
    expect(owned.json().world).toEqual({ id: OWNED, role: "administrator", canEdit: true });
    expect(contexts[0]).toMatchObject({
      principalId: USER, principalType: "interactive_user", organizationRole: "administrator",
      environmentIds: [OWNED], operation: "tenant_read",
    });
    const stranger = await api.inject({ method: "GET", url: "/api/worlds/9a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c42", headers: auth });
    expect(stranger.statusCode).toBe(404);
    await api.close();
  });

  it("lets only the owner change setup, as tenant_admin", async () => {
    const { api, setup, contexts } = setupHarness();
    const added = await api.inject({
      method: "POST", url: `/api/worlds/${OWNED}/devices`, headers: auth,
      payload: { alias: "Bench cam", model: "tplink-tapo-c520ws", placement: "Over the bench" },
    });
    expect(added.statusCode).toBe(200);
    expect(setup.addDevice).toHaveBeenCalledWith(OWNED, { alias: "Bench cam", model: "tplink-tapo-c520ws", placement: "Over the bench" });
    expect(contexts.some((context) => context.operation === "tenant_admin")).toBe(true);

    const viewerAttempt = await api.inject({
      method: "PUT", url: `/api/worlds/${SHARED}/grants`, headers: auth,
      payload: { mateId: "m", providerId: "p", capabilityName: "c", enabled: true },
    });
    expect(viewerAttempt.statusCode).toBe(403);
    expect(setup.setGrant).not.toHaveBeenCalled();
    await api.close();
  });

  it("only lets the showcase world's operators send observations", async () => {
    const { api } = setupHarness();
    const anonymous = await api.inject({ method: "POST", url: "/api/observations", payload: { summary: "A light flickered." } });
    expect(anonymous.statusCode).toBe(401);
    // An observer of the showcase may watch but not send.
    const observer = await api.inject({ method: "POST", url: "/api/observations", headers: auth, payload: { summary: "A light flickered." } });
    expect(observer.statusCode).toBe(401);
    await api.close();

    const operator = setupHarness([world(SHARED, "operator", "Cottage")]);
    const sent = await operator.api.inject({ method: "POST", url: "/api/observations", headers: auth, payload: { summary: "A light flickered." } });
    expect(sent.statusCode).toBe(200);
    expect(sent.json().authentication).toBe("authenticated");
    await operator.api.close();
  });

  it("accepts a registry proposal from a signed-in maker only", async () => {
    const { api, directory } = setupHarness();
    const payload = {
      manufacturer: "Wyze", model: "Cam v3", connectionType: "vendor_cloud",
      capabilities: [{ name: "camera.still-frame", kind: "read", summary: "Capture a still." }],
    };
    expect((await api.inject({ method: "POST", url: "/api/registry/proposals", payload })).statusCode).toBe(401);
    const proposed = await api.inject({ method: "POST", url: "/api/registry/proposals", headers: auth, payload });
    expect(proposed.statusCode).toBe(201);
    expect(directory.proposeModel).toHaveBeenCalledWith("auth-user-1", expect.objectContaining({
      manufacturer: "Wyze", model: "Cam v3", connectionType: "vendor_cloud",
      capabilities: [{ name: "camera.still-frame", kind: "read", summary: "Capture a still." }],
    }));
    await api.close();
  });
});
