import type { TenantRepositories, TenantTransactionRunner, VerifiedPrincipalContext, WorkspaceSnapshot } from "@dead-reckoning/postgres";
import { describe, expect, it, vi } from "vitest";

import { projectWorld } from "./animates-world.js";
import { createApi } from "./app.js";
import { LocalMissionControlService } from "./mission-control.js";
import { isOlderVersion, programVersion, servedGatewayVersion } from "./gateway-version.js";
import { publicImagePath } from "./skin-images.js";
import { UserWorldsService, type MemberWorld, type SessionVerifier, type WorldDirectory } from "./user-worlds.js";

const ORG = "6f1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const OWNED = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4e";
const SHARED = "1a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4f";
const USER = "2a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c40";
const NOW = new Date("2026-11-15T01:00:00.000Z");

const protocol = {
  slug: "rtsp-onvif", version: 1, name: "Network camera", summary: "A camera on the home network.",
  features: { still: { kind: "reading" }, motion: { kind: "event" } }, connectionFields: {}, settings: {},
};
const way = { via: "wifi", reachedBy: ["gateway"], protocol: "rtsp-onvif", summary: "Over Wi-Fi, through a gateway at home." };

function snapshotWith(gateway: NonNullable<WorkspaceSnapshot["devices"][number]["gateway"]> | null, version = 1, agentVersion?: string): WorkspaceSnapshot {
  return {
    environment: { id: OWNED, slug: "cottage", name: "Cottage", description: null, experience: null, timeZone: "UTC", theme: null, themePrompt: null, scenario: "", heartbeatMinutes: null, mode: "setup", hours: null },
    channel: [], mates: [], timeline: [], deviceReports: [], capabilities: [],
    devices: [{
      providerId: "cam", alias: "Deck cam", placement: null, status: "active", paused: false, modelId: "model-cam", partModelIds: [],
      controller: null, heldController: null, gateway,
      found: agentVersion === undefined ? null
        : { inventory: { agentVersion, parts: [], signature: "x" }, reportedAt: "2026-11-15T00:55:00.000Z", confirmedAt: null },
    }],
    registry: [{
      id: "model-cam", slug: "camera", manufacturer: "Acme", model: "Cam", category: "Camera", connectionType: "local_bridge",
      connectionDetail: null, notes: null, connections: [way], origin: "curated", provenCapabilities: 0, capabilities: [],
    }],
    protocols: [{ ...protocol, version }],
  } as unknown as WorkspaceSnapshot;
}
const link = (patch: Partial<NonNullable<WorkspaceSnapshot["devices"][number]["gateway"]>> = {}) =>
  ({ id: "g1", name: "Study Mac", lastSeenAt: "2026-11-15T00:55:00.000Z", speaks: [{ protocol: "rtsp-onvif", version: 1 }], ...patch });

describe("a device behind a Gateway in the World view", () => {
  const view = (snapshot: WorkspaceSnapshot) => projectWorld(snapshot, publicImagePath, NOW).smallWorld.devices[0]!.gateway;

  it("names the Gateway and whether it was seen in the last ten minutes", () => {
    expect(view(snapshotWith(link()))).toEqual({
      id: "g1", name: "Study Mac", online: true, lastSeenAt: "2026-11-15T00:55:00.000Z", needsUpdate: false, version: null, updateAvailable: false,
    });
    expect(view(snapshotWith(link({ lastSeenAt: "2026-11-15T00:40:00.000Z" })))?.online).toBe(false);
    expect(view(snapshotWith(null))).toBeNull();
  });

  it("says the Gateway needs updating only when it has been seen and does not speak the protocol at that version", () => {
    expect(view(snapshotWith(link({ speaks: [] })))?.needsUpdate).toBe(true);
    expect(view(snapshotWith(link({ speaks: [{ protocol: "other", version: 9 }] })))?.needsUpdate).toBe(true);
    expect(view(snapshotWith(link(), 2))?.needsUpdate).toBe(true);
    expect(view(snapshotWith(link({ speaks: [{ protocol: "rtsp-onvif", version: 3 }] }), 2))?.needsUpdate).toBe(false);
    expect(view(snapshotWith(link({ lastSeenAt: null, speaks: [] })))?.needsUpdate).toBe(false);
  });

  it("says a newer gateway program is available only when the Gateway reported an older version than the one served", () => {
    const served = servedGatewayVersion();
    expect(served).toMatch(/^\d+\.\d+\.\d+$/u);
    expect(view(snapshotWith(link(), 1, "0.0.1"))).toMatchObject({ version: "0.0.1", updateAvailable: true });
    expect(view(snapshotWith(link(), 1, served!))).toMatchObject({ version: served, updateAvailable: false });
    expect(view(snapshotWith(link(), 1, "999.0.0"))?.updateAvailable).toBe(false);
    expect(view(snapshotWith(link()))?.updateAvailable).toBe(false);
  });

  it("compares versions number by number", () => {
    expect(isOlderVersion("0.2.1", "0.2.2")).toBe(true);
    expect(isOlderVersion("0.9.0", "0.10.0")).toBe(true);
    expect(isOlderVersion("0.2", "0.2.0")).toBe(false);
    expect(isOlderVersion("0.2.2", "0.2.1")).toBe(false);
    expect(isOlderVersion("x", "0.2.1")).toBe(false);
    expect(programVersion('A = 1\nVERSION = "1.4.2"\n')).toBe("1.4.2");
    expect(programVersion("no version here")).toBeNull();
  });

  it("carries the registry's gateway ways and protocols, and never a login", () => {
    const world = projectWorld(snapshotWith(link()), publicImagePath, NOW);
    expect(world.registry[0]?.connections[0]).toMatchObject({ reachedBy: ["gateway"], protocol: "rtsp-onvif" });
    expect(world.protocols?.map((item) => item.slug)).toEqual(["rtsp-onvif"]);
  });
});

describe("the owner's list of Gateways and a proposal through one", () => {
  const verifier: SessionVerifier = { verify: async () => ({ subject: "auth-user-1" }) };
  const member = (environmentId: string, role: MemberWorld["role"]): MemberWorld =>
    ({ userId: USER, organizationId: ORG, environmentId, slug: "cottage", name: "Cottage", description: null, experience: null, role, personal: true });
  const auth = { authorization: "Bearer good" };

  function harness() {
    const contexts: VerifiedPrincipalContext[] = [];
    const list = vi.fn(async () => [
      { id: "g1", name: "Study Mac", computer: "macOS 15", speaks: [{ protocol: "rtsp-onvif", version: 1 }, "junk"], lastSeenAt: new Date(Date.now() - 60_000), createdAt: new Date(), devices: [{ id: "cam", name: "Deck cam" }] },
      { id: "g2", name: "Spare", computer: null, speaks: [], lastSeenAt: null, createdAt: new Date(), devices: [] },
    ]);
    const runner: TenantTransactionRunner = {
      run: async (context, operation) => { contexts.push(context); return operation({ gateways: { list } } as unknown as TenantRepositories); },
    };
    const directory = {
      listWorlds: async () => [member(OWNED, "administrator"), member(SHARED, "observer")],
      createWorld: vi.fn(), proposeModel: vi.fn(async () => ({ id: "model-1" })),
    } as unknown as WorldDirectory;
    const api = createApi({ missionControl: new LocalMissionControlService(), users: new UserWorldsService(verifier, directory, runner) });
    return { api, list, directory, contexts };
  }

  it("lists the World's Gateways for its owner, with no token, hash or code", async () => {
    const { api, list, contexts } = harness();
    const listed = await api.inject({ method: "GET", url: `/api/worlds/${OWNED}/gateways`, headers: auth });
    expect(listed.statusCode).toBe(200);
    const { gateways } = listed.json<{ gateways: { id: string; online: boolean; speaks: unknown[]; devices: unknown[] }[] }>();
    expect(gateways.map((item) => [item.id, item.online, item.speaks.length, item.devices.length])).toEqual([["g1", true, 1, 1], ["g2", false, 0, 0]]);
    expect(JSON.stringify(listed.json())).not.toMatch(/token|hash|code|expires/iu);
    expect(list).toHaveBeenCalledWith(OWNED);
    expect(contexts[0]).toMatchObject({ operation: "tenant_read", organizationRole: "administrator" });

    expect((await api.inject({ method: "GET", url: `/api/worlds/${SHARED}/gateways`, headers: auth })).statusCode).toBe(403);
    expect((await api.inject({ method: "GET", url: `/api/worlds/${OWNED}/gateways` })).statusCode).toBe(401);
    await api.close();
  });

  it("turns a proposal's gateway choice into a gateway way to connect, and refuses an empty map", async () => {
    const { api, directory } = harness();
    const base = { manufacturer: "Acme", model: "Cam", capabilities: [{ name: "cam.still", kind: "read", summary: "A still." }] };
    const sent = await api.inject({
      method: "POST", url: "/api/registry/proposals", headers: auth,
      payload: { ...base, gateway: { protocol: "x-proto", features: { still: "cam.still", motion: "" }, defaults: { eventPort: 2020, bad: [1] } } },
    });
    expect(sent.statusCode).toBe(201);
    expect(directory.proposeModel).toHaveBeenCalledWith("auth-user-1", expect.objectContaining({
      connections: [{
        via: "wifi", reachedBy: ["gateway"], protocol: "x-proto", summary: "Over Wi-Fi, through a gateway at home.",
        features: { still: "cam.still" }, defaults: { eventPort: 2020 },
      }],
    }));

    await api.inject({ method: "POST", url: "/api/registry/proposals", headers: auth, payload: base });
    expect(directory.proposeModel).toHaveBeenLastCalledWith("auth-user-1", expect.objectContaining({ connections: [] }));

    const empty = await api.inject({
      method: "POST", url: "/api/registry/proposals", headers: auth, payload: { ...base, gateway: { protocol: "x-proto", features: { still: "" } } },
    });
    expect(empty.statusCode).toBe(400);
    expect(directory.proposeModel).toHaveBeenCalledTimes(2);
    await api.close();
  });
});
