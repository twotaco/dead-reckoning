import type { TenantRepositories, TenantTransactionRunner, VerifiedPrincipalContext, WorkspaceSnapshot } from "@dead-reckoning/postgres";
import { DeviceActionError } from "@dead-reckoning/postgres";
import { describe, expect, it, vi } from "vitest";

import { PgWorldService, projectWorld } from "./animates-world.js";
import { createApi } from "./app.js";
import { LocalMissionControlService } from "./mission-control.js";
import { memberStillPath, publicImagePath } from "./skin-images.js";
import { UserWorldsService, type MemberWorld, type SessionVerifier, type WorldDirectory } from "./user-worlds.js";

const ORG = "6f1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const WORLD = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4e";
const USER = "2a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c40";
const CAMERA = "3a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c51";
const SPARE = "3a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c52";
const FACT = "7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c01";
const PICTURE = "8a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c01";
const NOW = new Date("2026-11-24T12:00:00.000Z");

const FREE = "onvif.ptz-free";
const DEFINITIONS = [
  { name: "rtsp.frame-observation", kind: "read", summary: "Capture a still frame. It is a JPEG." },
  {
    name: FREE, kind: "physical_action", summary: "Turn to a pan and tilt.",
    action: {
      label: "looking at pan {pan}, tilt {tilt}, then back", do: "camera-free-look", returns: "picture", within: 40,
      settings: { pan: { type: "number", label: "Pan", min: -1, max: 1, step: 0.01, default: 0 }, tilt: { type: "number", label: "Tilt", min: -1, max: 1, step: 0.01, default: 0 } },
    },
  },
];
const device = (providerId: string, alias: string, bodyFacts: unknown) => ({
  providerId, alias, placement: null, status: "active", paused: false, modelId: "model-cam", partModelIds: [],
  controller: null, heldController: null, gateway: null, found: null, bodyFacts,
});

function snapshot(): WorkspaceSnapshot {
  return {
    environment: { id: WORLD, slug: "cottage", name: "Cottage", description: null, experience: null, timeZone: "UTC", theme: null, themePrompt: null, scenario: "", heartbeatMinutes: null, mode: "live", hours: null },
    channel: [], timeline: [], deviceReports: [], capabilities: [],
    mates: [{ id: "m1", name: "Moulder", identitySummary: "", traits: [], talkativeness: 1, bodyProviderId: CAMERA, portraitImageId: null }],
    devices: [
      device(CAMERA, "Deck cam", [
        { id: FACT, capability: FREE, fact: "Pan -1 is the shed.", pictureMediaId: PICTURE, createdAt: "2026-11-24T11:40:00.000Z" },
        { id: "f2", capability: "rtsp.frame-observation", fact: "Dark before six.", pictureMediaId: null, createdAt: "2026-11-24T10:00:00.000Z" },
        { id: "f3", capability: "gone.capability", fact: "It used to hum.", pictureMediaId: null, createdAt: "2026-11-24T09:00:00.000Z" },
      ]),
      // A device with no Mate shows no section, whatever it holds.
      device(SPARE, "Spare cam", []),
    ],
    registry: [{
      id: "model-cam", slug: "camera", manufacturer: "Acme", model: "Cam", category: "Camera", connectionType: "local_bridge",
      connectionDetail: null, notes: null, connections: [], origin: "curated", provenCapabilities: 0, capabilities: DEFINITIONS,
    }],
  } as unknown as WorkspaceSnapshot;
}

describe("what a Mate has learned about its Body, in the World view (Requirement 3.6)", () => {
  it("gives the device of a Mate each fact with its label, words, when, and the picture it cites, for members", () => {
    const devices = projectWorld(snapshot(), publicImagePath, NOW, memberStillPath(WORLD)).smallWorld.devices;
    expect(devices[0]!.bodyKnowledge).toEqual([
      { id: FACT, capability: FREE, label: "Turn to a pan and tilt", fact: "Pan -1 is the shed.",
        learnedAt: "2026-11-24T11:40:00.000Z", pictureUrl: `/api/worlds/${WORLD}/stills/${PICTURE}.jpg` },
      // Each is named by the first sentence of its summary; a capability the registry no longer gives, by its name.
      { id: "f2", capability: "rtsp.frame-observation", label: "Capture a still frame", fact: "Dark before six.", learnedAt: "2026-11-24T10:00:00.000Z", pictureUrl: null },
      { id: "f3", capability: "gone.capability", label: "gone.capability", fact: "It used to hum.", learnedAt: "2026-11-24T09:00:00.000Z", pictureUrl: null },
    ]);
    expect(devices[1]!.bodyKnowledge).toBeNull();
  });

  it("never gives the public what a Mate learned", async () => {
    const PUBLIC: VerifiedPrincipalContext = {
      principalId: USER, principalType: "interactive_user", organizationRole: "observer", organizationId: ORG, environmentIds: [WORLD], operation: "tenant_read",
    };
    const repositories = {
      world: { loadWorkspace: async () => snapshot() },
      episodes: { list: async () => [] },
      deviceActions: { proposals: async () => [] },
    } as unknown as TenantRepositories;
    const runner: TenantTransactionRunner = { run: async (_context, operation) => operation(repositories) };
    const world = await new PgWorldService(runner, PUBLIC, WORLD).getWorld();
    for (const item of world.smallWorld.devices) expect(item.bodyKnowledge).toBeNull();
    expect(JSON.stringify(world)).not.toContain("Pan -1 is the shed.");
  });
});

describe("the owner removes what a Mate learned (Requirement 3.6)", () => {
  const verifier: SessionVerifier = { verify: async () => ({ subject: "auth-user-1" }) };
  const member = (role: MemberWorld["role"]): MemberWorld =>
    ({ userId: USER, organizationId: ORG, environmentId: WORLD, slug: "cottage", name: "Cottage", description: null, experience: null, role, personal: true });
  const auth = { authorization: "Bearer good" };
  const url = (factId: string) => `/api/worlds/${WORLD}/devices/${CAMERA}/body-facts/${factId}`;

  function harness(role: MemberWorld["role"], removeBodyFact = vi.fn(async () => undefined)) {
    const contexts: VerifiedPrincipalContext[] = [];
    const repositories = {
      world: { loadWorkspace: async () => snapshot() },
      deviceActions: { removeBodyFact, latest: async () => [], proposals: async () => [] },
      people: { own: async () => null },
      channel: { clipIds: async () => new Set<string>(), clipMediaForObservations: async () => new Map() },
    } as unknown as TenantRepositories;
    const runner: TenantTransactionRunner = { run: async (context, operation) => { contexts.push(context); return operation(repositories); } };
    const directory = { listWorlds: async () => [member(role)] } as unknown as WorldDirectory;
    const api = createApi({ missionControl: new LocalMissionControlService(), users: new UserWorldsService(verifier, directory, runner) });
    return { api, removeBodyFact, contexts };
  }

  it("retires the fact as the owner, under action_approval, and returns the World", async () => {
    const { api, removeBodyFact, contexts } = harness("administrator");
    const removed = await api.inject({ method: "DELETE", url: url(FACT), headers: auth });
    expect(removed.statusCode).toBe(200);
    expect(removeBodyFact).toHaveBeenCalledWith(WORLD, FACT);
    expect(contexts[0]).toMatchObject({ operation: "action_approval", organizationRole: "administrator" });
    expect(removed.json<{ smallWorld: { devices: { bodyKnowledge: unknown }[] } }>().smallWorld.devices[0]!.bodyKnowledge).toHaveLength(3);
    await api.close();
  });

  it("refuses anyone but the owner without asking the database", async () => {
    for (const role of ["operator", "observer"] as const) {
      const { api, removeBodyFact } = harness(role);
      expect((await api.inject({ method: "DELETE", url: url(FACT), headers: auth })).statusCode).toBe(403);
      expect(removeBodyFact).not.toHaveBeenCalled();
      await api.close();
    }
    const { api } = harness("administrator");
    expect((await api.inject({ method: "DELETE", url: url(FACT) })).statusCode).toBe(401);
    await api.close();
  });

  it("says not found for an id that is no fact, or one already retired", async () => {
    const { api, removeBodyFact } = harness("administrator");
    expect((await api.inject({ method: "DELETE", url: url("not-a-fact"), headers: auth })).statusCode).toBe(404);
    expect(removeBodyFact).not.toHaveBeenCalled();
    await api.close();

    const retired = harness("administrator", vi.fn(async () => {
      throw new DeviceActionError("not_found", "That is not something a Mate still holds about its Body.");
    }));
    const refused = await retired.api.inject({ method: "DELETE", url: url(FACT), headers: auth });
    expect(refused.statusCode).toBe(404);
    expect(JSON.stringify(refused.json())).toContain("not something a Mate still holds");
    await retired.api.close();
  });
});
