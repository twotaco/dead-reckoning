import type {
  DeviceActionSummary,
  MateThoughtRecord,
  TenantRepositories,
  TenantTransactionRunner,
} from "@dead-reckoning/postgres";
import { describe, expect, it } from "vitest";

import { createApi } from "./app.js";
import { LocalMissionControlService } from "./mission-control.js";
import { UserWorldsService, type MemberWorld, type SessionVerifier, type WorldDirectory } from "./user-worlds.js";

const ORG = "aa1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const WORLD = "ab1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4e";
const OTHER_WORLD = "ac1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4f";
const OWNER = "ad1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c40";
const MATE_A = "ae1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c41";
const MATE_B = "af1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c42";

function thought(id: string, extra: Partial<MateThoughtRecord> = {}): MateThoughtRecord {
  return {
    id, perceptionId: "p-1", environmentId: WORLD, organizationId: ORG, mateId: MATE_A,
    text: `Thought ${id}`, reason: `Reason ${id}`, spoke: false, scaledUrge: 0.5, importance: 0.5,
    cites: [], channelMessageId: null, afterSequence: 1,
    createdAt: `2026-11-22T09:0${id}.000Z`, ...extra,
  } as unknown as MateThoughtRecord;
}

function mateAction(id: string): DeviceActionSummary {
  return {
    id, providerId: "prov-1", capability: "lamp.colour", requestedBy: "mate", approvalStatus: "approved",
    commandStatus: "sent", outcome: "successful", reason: "Done.", cited: [], command: {}, response: { summary: "OK." },
    blockedReason: null, createdAt: "2026-11-22T09:04:00.000Z", finishedAt: "2026-11-22T09:05:00.000Z",
    channelMessageId: "line-1", purpose: "", label: "setting the lamp", resultMediaIds: [],
  } as DeviceActionSummary;
}

function mateCrew() {
  return [
    {
      id: MATE_A, name: "Pebble", profile: {}, version: 1,
      continuity: {
        beliefs: [
          { summary: "The world is good", disposition: "positive", reason: "Evidence A" },
          { summary: "Retired belief", disposition: "positive", reason: "Old", retired: { at: "2026-01-01T00:00:00.000Z", reason: "contradicted" } },
        ],
        relationships: [{ otherMateId: MATE_B, summary: "Friendly", reason: "They talked" }],
        people: [{ name: "Sam", learned: [{ text: "Likes tea" }] }],
        memories: [
          { title: "Memory alpha", createdAt: "2026-11-01T00:00:00.000Z" },
          { title: "Retired memory", createdAt: "2026-10-01T00:00:00.000Z", retired: { at: "2026-10-01T00:00:00.000Z", reason: "merged" } },
        ],
      },
      body: {
        providerId: "prov-1", alias: "Lamp", capabilities: [{ name: "lamp.colour", kind: "action", summary: "Colour", status: "available" }],
        latest: [], senseReadings: [],
      },
    },
    {
      id: MATE_B, name: "Spark", profile: {}, version: 1, continuity: {}, body: null,
    },
  ];
}

function makeWorkspaceSnapshot(deviceStatus: "active" | "inactive" | "none" = "active") {
  if (deviceStatus === "none") return { devices: [] };
  return {
    devices: [{
      providerId: "prov-1", alias: "Lamp", status: deviceStatus,
      gateway: null, found: null, paused: false,
      modelId: "", placement: null, partModelIds: [],
    }],
  };
}

function makeApi(opts: {
  crew?: unknown[];
  thoughts?: MateThoughtRecord[];
  actions?: DeviceActionSummary[];
  thoughtsAsked?: [string, string, number][];
  actionsAsked?: [string, string, number][];
  deviceStatus?: "active" | "inactive" | "none";
}) {
  const thoughtsAsked: [string, string, number][] = opts.thoughtsAsked ?? [];
  const actionsAsked: [string, string, number][] = opts.actionsAsked ?? [];
  const crew = opts.crew ?? mateCrew();
  // Newest first, as the DB returns them (ORDER BY after_sequence DESC, created_at DESC).
  const thoughts = opts.thoughts ?? [thought("2"), thought("1")];
  const actions = opts.actions ?? [mateAction("act-1")];
  const snapshot = makeWorkspaceSnapshot(opts.deviceStatus ?? "active");

  const repositories: Partial<TenantRepositories> = {
    channel: {
      crew: async () => crew,
      mateById: async (_environmentId: string, id: string) => (crew as ReturnType<typeof mateCrew>).find((m) => m.id === id) ?? null,
      recentThoughtsFor: async (environmentId: string, mateId: string, limit: number) => {
        thoughtsAsked.push([environmentId, mateId, limit]);
        return thoughts;
      },
    } as unknown as TenantRepositories["channel"],
    deviceActions: {
      recentActionsForMate: async (environmentId: string, mateId: string, limit: number) => {
        actionsAsked.push([environmentId, mateId, limit]);
        return actions;
      },
    } as unknown as TenantRepositories["deviceActions"],
    world: {
      loadWorkspace: async () => snapshot,
    } as unknown as TenantRepositories["world"],
  };
  const runner: TenantTransactionRunner = { run: async (_context, operation) => operation(repositories as TenantRepositories) };

  const membership = (userId: string, envId: string): MemberWorld =>
    ({ userId, organizationId: ORG, environmentId: envId, slug: "attic", name: "Attic", description: null, experience: null, role: "administrator", personal: false });
  const verifier: SessionVerifier = { verify: async (token) => ({ subject: token }) };
  const directory: WorldDirectory = {
    listWorlds: async (subject) => (subject === "owner-token" ? [membership(OWNER, WORLD)] : []),
    createWorld: async () => { throw new Error("not used"); },
  };
  const api = createApi({ missionControl: new LocalMissionControlService(), users: new UserWorldsService(verifier, directory, runner) });
  return { api, thoughtsAsked, actionsAsked };
}

describe("Character continuity views", () => {
  it("returns a Mate's thoughts, beliefs, relationships, people, memories, embodiment and actions", async () => {
    const { api } = makeApi({});
    const response = await api.inject({
      method: "GET",
      url: `/api/worlds/${WORLD}/mates/${MATE_A}/continuity`,
      headers: { authorization: "Bearer owner-token" },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    // Thoughts: newest first (mock returns thought("2") first)
    expect(body.thoughts).toHaveLength(2);
    expect(body.thoughts[0]).toMatchObject({ text: "Thought 2", reason: "Reason 2", spoke: false });
    expect(body.thoughts[0]).toHaveProperty("at");
    // Beliefs: retired one excluded
    expect(body.beliefs).toHaveLength(1);
    expect(body.beliefs[0]).toMatchObject({ summary: "The world is good", disposition: "positive", reason: "Evidence A" });
    // Relationships: otherMateId resolved to name
    expect(body.relationships).toHaveLength(1);
    expect(body.relationships[0]).toMatchObject({ otherName: "Spark", summary: "Friendly" });
    // People
    expect(body.people).toHaveLength(1);
    expect(body.people[0]).toMatchObject({ name: "Sam" });
    expect(body.people[0].learned).toContain("Likes tea");
    // Memories: retired one excluded
    expect(body.memories).toHaveLength(1);
    expect(body.memories[0]).toMatchObject({ title: "Memory alpha" });
    // Embodiment: has available capability
    expect(body.embodiment).toMatchObject({ label: "Lamp", status: "available" });
    // Actions
    expect(body.actions).toHaveLength(1);
    expect(body.actions[0]).toMatchObject({ capability: "lamp.colour", state: "done", outcome: "successful" });
    await api.close();
  });

  it("asks recentThoughtsFor with limit 10 and recentActionsForMate with limit 5", async () => {
    const { api, thoughtsAsked, actionsAsked } = makeApi({});
    await api.inject({
      method: "GET",
      url: `/api/worlds/${WORLD}/mates/${MATE_A}/continuity`,
      headers: { authorization: "Bearer owner-token" },
    });
    expect(thoughtsAsked).toEqual([[WORLD, MATE_A, 10]]);
    expect(actionsAsked).toEqual([[WORLD, MATE_A, 5]]);
    await api.close();
  });

  it("returns embodiment unavailable when Mate has no Body", async () => {
    const crew = mateCrew();
    crew[0] = { ...crew[0]!, body: null };
    const { api } = makeApi({ crew });
    const response = await api.inject({
      method: "GET",
      url: `/api/worlds/${WORLD}/mates/${MATE_A}/continuity`,
      headers: { authorization: "Bearer owner-token" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().embodiment).toMatchObject({ status: "unavailable" });
    await api.close();
  });

  it("returns embodiment unavailable when board device is inactive", async () => {
    const { api } = makeApi({ deviceStatus: "inactive" });
    const response = await api.inject({
      method: "GET",
      url: `/api/worlds/${WORLD}/mates/${MATE_A}/continuity`,
      headers: { authorization: "Bearer owner-token" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().embodiment).toMatchObject({ status: "unavailable" });
    await api.close();
  });

  it("returns embodiment unverified when device is not found in workspace snapshot", async () => {
    const { api } = makeApi({ deviceStatus: "none" });
    const response = await api.inject({
      method: "GET",
      url: `/api/worlds/${WORLD}/mates/${MATE_A}/continuity`,
      headers: { authorization: "Bearer owner-token" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().embodiment).toMatchObject({ status: "unverified" });
    await api.close();
  });

  it("resolves unknown otherMateId to 'A Mate'", async () => {
    const crew = mateCrew();
    crew[0] = {
      ...crew[0]!, continuity: {
        ...crew[0]!.continuity,
        relationships: [{ otherMateId: "unknown-mate-id", summary: "Mystery", reason: "Unclear" }],
      },
    };
    const { api } = makeApi({ crew });
    const response = await api.inject({
      method: "GET",
      url: `/api/worlds/${WORLD}/mates/${MATE_A}/continuity`,
      headers: { authorization: "Bearer owner-token" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().relationships[0]).toMatchObject({ otherName: "A Mate" });
    await api.close();
  });

  it("returns 404 for a Mate not in the World", async () => {
    const { api } = makeApi({});
    const response = await api.inject({
      method: "GET",
      url: `/api/worlds/${WORLD}/mates/not-a-mate/continuity`,
      headers: { authorization: "Bearer owner-token" },
    });
    expect(response.statusCode).toBe(404);
    await api.close();
  });

  it("returns the continuity of a Mate whose device is paused (not excluded by the crew pause filter)", async () => {
    // A paused Mate is absent from crew() but mateById() finds it. The endpoint must use mateById, not crew.
    const full = mateCrew();
    const paused = { ...full[0]!, body: { ...full[0]!.body, alias: "PausedLamp" } };
    const crewWithoutPaused = full.filter((m) => m.id !== MATE_A);
    const repos: Partial<TenantRepositories> = {
      channel: {
        crew: async () => crewWithoutPaused,
        mateById: async (_e: string, id: string) => (id === MATE_A ? paused : null),
        recentThoughtsFor: async () => [],
      } as unknown as TenantRepositories["channel"],
      deviceActions: { recentActionsForMate: async () => [] } as unknown as TenantRepositories["deviceActions"],
      world: { loadWorkspace: async () => makeWorkspaceSnapshot("active") } as unknown as TenantRepositories["world"],
    };
    const runner: TenantTransactionRunner = { run: async (_ctx, op) => op(repos as TenantRepositories) };
    const membership = (userId: string, envId: string): MemberWorld =>
      ({ userId, organizationId: ORG, environmentId: envId, slug: "attic", name: "Attic", description: null, experience: null, role: "administrator", personal: false });
    const verifier: SessionVerifier = { verify: async (token) => ({ subject: token }) };
    const directory: WorldDirectory = {
      listWorlds: async (subject) => (subject === "owner-token" ? [membership(OWNER, WORLD)] : []),
      createWorld: async () => { throw new Error("not used"); },
    };
    const api = createApi({ missionControl: new LocalMissionControlService(), users: new UserWorldsService(verifier, directory, runner) });
    const response = await api.inject({
      method: "GET",
      url: `/api/worlds/${WORLD}/mates/${MATE_A}/continuity`,
      headers: { authorization: "Bearer owner-token" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().embodiment).toMatchObject({ label: "PausedLamp" });
    await api.close();
  });

  it("returns 401 without a session and 404 for a World the reader is not in", async () => {
    const { api } = makeApi({});
    const noSession = await api.inject({ method: "GET", url: `/api/worlds/${WORLD}/mates/${MATE_A}/continuity` });
    expect(noSession.statusCode).toBe(401);
    const otherWorld = await api.inject({
      method: "GET",
      url: `/api/worlds/${OTHER_WORLD}/mates/${MATE_A}/continuity`,
      headers: { authorization: "Bearer owner-token" },
    });
    expect(otherWorld.statusCode).toBe(404);
    await api.close();
  });
});
