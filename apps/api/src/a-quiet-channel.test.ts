import type {
  ChannelMessageRecord,
  DeviceActionSummary,
  TenantRepositories,
  TenantTransactionRunner,
  VerifiedPrincipalContext,
  WorkspaceSnapshot,
} from "@dead-reckoning/postgres";
import { describe, expect, it } from "vitest";

import { PgWorldService, publicActionView } from "./animates-world.js";
import { createApi } from "./app.js";
import { LocalMissionControlService } from "./mission-control.js";
import { UserWorldsService, type MemberWorld, type SessionVerifier, type WorldDirectory } from "./user-worlds.js";

// A made-up World, its people, Mate and devices.
const ORG = "9a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const WORLD = "9b1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4e";
const OWNER = "9c1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c40";
const OBSERVER = "9d1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c41";
const LAMP = "9e1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c42";
const KETTLE = "9f1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c43";
const PUBLIC: VerifiedPrincipalContext = {
  principalId: OBSERVER, principalType: "interactive_user", organizationRole: "observer",
  organizationId: ORG, environmentIds: [WORLD], operation: "tenant_read",
};

function line(sequence: number, extra: Partial<ChannelMessageRecord> = {}): ChannelMessageRecord {
  return {
    id: `line-${sequence}`, sequence, senderKind: "mate", senderMateId: "mate-a", senderLabel: "Pebble", addresseeMateIds: [], wakeReason: "none",
    body: `Line ${sequence}`, observationIds: [], mediaIds: [], createdAt: new Date(Date.UTC(2026, 10, 22, 9, sequence)).toISOString(), ...extra,
  };
}

// Replaced by Choose when the Channel is public, Requirement 3: the World is public from its creation, before line 1.
function snapshot(channel: readonly ChannelMessageRecord[]): WorkspaceSnapshot {
  return {
    environment: { id: WORLD, slug: "attic", name: "Attic", description: null, experience: null, timeZone: "Europe/Lisbon", theme: null,
      themePrompt: null, scenario: "", heartbeatMinutes: null, moveBudget: 10, spendAlarm: null, mode: "live", hours: null,
      createdAt: "2026-11-22T09:00:00.000Z", channelPublicFrom: "2026-11-22T09:00:00.000Z" },
    channel, people: [],
    mates: [{ id: "mate-a", name: "Pebble", identitySummary: "", traits: [], talkativeness: 1, bodyProviderId: null, portraitImageId: null }],
    devices: [], capabilities: [], registry: [], deviceReports: [], timeline: [],
  } as unknown as WorkspaceSnapshot;
}

/** An action a Mate proposed on a line, with every detail a member sees. */
function action(id: string, onLine: string, extra: Partial<DeviceActionSummary> = {}): DeviceActionSummary {
  return {
    id, providerId: LAMP, capability: "lamp.colour", requestedBy: "mate", approvalStatus: "approved", commandStatus: "sent",
    outcome: "successful", reason: "The lamp reported the new colour.",
    cited: [{ id: "obs-1", capability: "lamp.reading.hue", at: "2026-11-22T09:05:00.000Z", value: 320 }],
    command: { hue: 320 }, response: { summary: "Colour set." }, blockedReason: null,
    createdAt: "2026-11-22T09:04:00.000Z", finishedAt: "2026-11-22T09:05:00.000Z", channelMessageId: onLine, purpose: "",
    label: "setting the lamp's colour to hue 320", resultMediaIds: ["7f000000-0000-4000-8000-000000000009"], ...extra,
  } as DeviceActionSummary;
}

/** Lines 1 to 70: a member's line, a Card, and Mate lines with a done, a waiting, a declined and a running action. */
function world() {
  const channel = Array.from({ length: 70 }, (_, index) => line(index + 1));
  channel[1] = line(2, { senderKind: "card", senderMateId: null, senderLabel: "Lamp", body: "The lamp is on." });
  channel[2] = line(3, { senderKind: "member", senderMateId: null, senderUserId: OWNER, senderLabel: "Sam" });
  const actions = [
    action("act-done", "line-5"),
    action("act-waiting", "line-6", { approvalStatus: "pending", commandStatus: "not_claimed", outcome: null, finishedAt: null, response: null }),
    action("act-declined", "line-7", { approvalStatus: "rejected", commandStatus: "not_claimed", outcome: null, finishedAt: null, response: null }),
    action("act-running", "line-66", { commandStatus: "claimed", outcome: null, finishedAt: null, response: null }),
    // An action on a Card's line is never shown as a Mate's.
    action("act-on-card", "line-2"),
  ];
  const asked: (readonly string[] | undefined)[] = [];
  const repositories = {
    world: {
      loadWorkspace: async () => snapshot(channel.slice(-60)),
      // Support only: the public earlier-lines read asks for the Channel's setting alone (Choose when the Channel is public).
      readChannelSetting: async () => ({ channelPublicFrom: "2026-11-22T09:00:00.000Z", timeZone: "Europe/Lisbon" }),
    },
    episodes: { list: async () => [] },
    deviceActions: {
      latest: async () => [],
      savedViews: async () => [],
      proposals: async (_world: string, messageIds?: readonly string[]) => {
        asked.push(messageIds);
        return actions.filter((item) => messageIds === undefined || messageIds.includes(item.channelMessageId ?? ""));
      },
    },
    people: { own: async () => null },
    channel: {
      crew: async () => [{ id: "mate-a", name: "Pebble" }],
      channelBefore: async (_world: string, before: number, limit: number) => {
        const earlier = channel.filter((item) => item.sequence < before);
        return { lines: earlier.slice(-limit), more: earlier.length > limit };
      },
    },
  } as unknown as TenantRepositories;
  const runner: TenantTransactionRunner = { run: async (_context, operation) => operation(repositories) };
  return { channel, asked, runner };
}

type Entry = Readonly<{ id: string; kind: string; action?: unknown; proposal?: unknown }>;

describe("A quiet Channel: the public action", () => {
  it("gives the public snapshot what a Mate's action did and how it went, and nothing more", async () => {
    const { runner, asked } = world();
    const api = createApi({ missionControl: new LocalMissionControlService(), world: new PgWorldService(runner, PUBLIC, WORLD) });
    const entries = (await api.inject({ method: "GET", url: "/api/world" })).json().smallWorld.channel as Entry[];
    const byId = new Map(entries.map((entry) => [entry.id, entry]));
    // The snapshot holds lines 11 to 70; line 66's action is running.
    expect(byId.get("line-66")?.action).toEqual({ what: "setting the lamp's colour to hue 320", state: "running", outcome: null });
    expect(entries.filter((entry) => entry.action !== undefined).map((entry) => entry.id)).toEqual(["line-66"]);
    for (const entry of entries) expect(entry).not.toHaveProperty("proposal");
    // Only the Mate lines' actions are asked for.
    expect(asked).toEqual([Array.from({ length: 60 }, (_, index) => `line-${index + 11}`)]);
    await api.close();
  });

  it("gives the public earlier lines the same action, and none for a request waiting for approval or for a Card", async () => {
    const { runner, asked } = world();
    const api = createApi({ missionControl: new LocalMissionControlService(), world: new PgWorldService(runner, PUBLIC, WORLD) });
    const page = (await api.inject({ method: "GET", url: "/api/world/channel?before=11" })).json();
    const byId = new Map((page.entries as Entry[]).map((entry) => [entry.id, entry]));
    expect(byId.get("line-5")?.action).toEqual({ what: "setting the lamp's colour to hue 320", state: "done", outcome: "successful" });
    expect(byId.get("line-7")?.action).toEqual({ what: "setting the lamp's colour to hue 320", state: "declined", outcome: null });
    // A request waiting for approval is not public, and nor is anything on a line that is not a Mate's.
    expect(byId.get("line-6")).not.toHaveProperty("action");
    expect(byId.get("line-2")).not.toHaveProperty("action");
    expect(byId.get("line-3")).not.toHaveProperty("action");
    // No evidence, summary, command, picture or id goes public.
    const done = byId.get("line-5")?.action as Record<string, unknown>;
    expect(Object.keys(done).sort()).toEqual(["outcome", "state", "what"]);
    expect(JSON.stringify(page)).not.toMatch(/lamp\.reading|Colour set|act-done|evidence|summary|7f000000/u);
    expect(asked).toEqual([["line-1", "line-4", "line-5", "line-6", "line-7", "line-8", "line-9", "line-10"]]);
    await api.close();
  });

  it("reads no actions for a page with no Mate line", async () => {
    const { runner, asked } = world();
    const api = createApi({ missionControl: new LocalMissionControlService(), world: new PgWorldService(runner, PUBLIC, WORLD) });
    const page = (await api.inject({ method: "GET", url: "/api/world/channel?before=4" })).json();
    expect(page.entries.map((entry: Entry) => entry.id)).toEqual(["line-1", "line-2", "line-3"]);
    expect(asked).toEqual([["line-1"]]);
    const none = (await api.inject({ method: "GET", url: "/api/world/channel?before=2" })).json();
    expect(none.entries).toHaveLength(1);
    await api.close();
  });

  it("maps each state to its public view, and keeps a waiting request out", () => {
    const base = action("act", "line-1");
    expect(publicActionView(base)).toEqual({ what: base.label, state: "done", outcome: "successful" });
    expect(publicActionView({ ...base, outcome: "failed" })?.outcome).toBe("failed");
    expect(publicActionView({ ...base, approvalStatus: "pending", finishedAt: null })).toBeNull();
    expect(publicActionView({ ...base, approvalStatus: "expired", finishedAt: null })?.state).toBe("lapsed");
    expect(publicActionView({ ...base, finishedAt: null, commandStatus: "not_claimed" })?.state).toBe("approved");
  });
});

describe("A quiet Channel: the member view", () => {
  function members(cards: (environmentId: string, providerId: string, limit: number) => readonly ChannelMessageRecord[] | null) {
    const { runner: publicRunner } = world();
    const contexts: VerifiedPrincipalContext[] = [];
    const asked: unknown[][] = [];
    const runner: TenantTransactionRunner = {
      run: async (context, operation) => {
        contexts.push(context);
        return publicRunner.run(context, (repositories) => operation({
          ...repositories,
          channel: {
            ...repositories.channel,
            deviceCards: async (environmentId: string, providerId: string, limit: number) => {
              asked.push([environmentId, providerId, limit]);
              return cards(environmentId, providerId, limit);
            },
          },
        } as unknown as TenantRepositories));
      },
    };
    const membership = (userId: string, role: MemberWorld["role"]): MemberWorld =>
      ({ userId, organizationId: ORG, environmentId: WORLD, slug: "attic", name: "Attic", description: null, experience: null, role, personal: false });
    const verifier: SessionVerifier = { verify: async (token) => ({ subject: token }) };
    const directory: WorldDirectory = {
      listWorlds: async (subject) => (subject === "owner-token" ? [membership(OWNER, "administrator")]
        : subject === "observer-token" ? [membership(OBSERVER, "observer")] : []),
      createWorld: async () => { throw new Error("not used"); },
    };
    const api = createApi({ missionControl: new LocalMissionControlService(), users: new UserWorldsService(verifier, directory, runner) });
    return { api, contexts, asked };
  }

  it("keeps the member view as it was: the full proposal, and no public action", async () => {
    const { api } = members(() => []);
    const view = (await api.inject({ method: "GET", url: `/api/worlds/${WORLD}`, headers: { authorization: "Bearer owner-token" } })).json();
    const running = (view.smallWorld.channel as Entry[]).find((entry) => entry.id === "line-66");
    expect(running?.proposal).toMatchObject({ actionId: "act-running", state: "running" });
    for (const entry of view.smallWorld.channel as Entry[]) expect(entry).not.toHaveProperty("action");
    const page = (await api.inject({ method: "GET", url: `/api/worlds/${WORLD}/channel?before=11`, headers: { authorization: "Bearer owner-token" } })).json();
    const waiting = (page.entries as Entry[]).find((entry) => entry.id === "line-6");
    expect(waiting?.proposal).toMatchObject({ actionId: "act-waiting", state: "waiting_for_approval" });
    for (const entry of page.entries as Entry[]) expect(entry).not.toHaveProperty("action");
    await api.close();
  });

  it("gives any member a device's Cards as id, time and words, newest first, at most 20", async () => {
    const cards = [line(9, { senderKind: "card", senderMateId: null, senderLabel: "Lamp", body: "The lamp went out." }),
      line(4, { senderKind: "card", senderMateId: null, senderLabel: "Lamp", body: "Setting the colour worked." })];
    const { api, contexts, asked } = members((_world, providerId) => (providerId === LAMP ? cards : providerId === KETTLE ? [] : null));
    const response = await api.inject({ method: "GET", url: `/api/worlds/${WORLD}/devices/${LAMP}/activity`, headers: { authorization: "Bearer observer-token" } });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ entries: [
      { id: "line-9", at: cards[0]!.createdAt, text: "The lamp went out." },
      { id: "line-4", at: cards[1]!.createdAt, text: "Setting the colour worked." },
    ] });
    expect(asked).toEqual([[WORLD, LAMP, 20]]);
    // Read in the member's own context, as the World view is.
    expect(contexts.at(-1)).toMatchObject({ principalId: OBSERVER, organizationRole: "observer", environmentIds: [WORLD], operation: "tenant_read" });

    const empty = await api.inject({ method: "GET", url: `/api/worlds/${WORLD}/devices/${KETTLE}/activity`, headers: { authorization: "Bearer owner-token" } });
    expect(empty.json()).toEqual({ entries: [] });
    await api.close();
  });

  it("answers 404 for an unknown device or a World the reader is not in, and 401 without a session", async () => {
    const { api, asked } = members(() => null);
    const unknown = await api.inject({ method: "GET", url: `/api/worlds/${WORLD}/devices/not-a-device/activity`, headers: { authorization: "Bearer owner-token" } });
    expect(unknown.statusCode).toBe(404);
    const stranger = await api.inject({ method: "GET", url: `/api/worlds/${WORLD}/devices/${LAMP}/activity`, headers: { authorization: "Bearer stranger-token" } });
    expect(stranger.statusCode).toBe(404);
    expect((await api.inject({ method: "GET", url: `/api/worlds/${WORLD}/devices/${LAMP}/activity` })).statusCode).toBe(401);
    // Only the member's read reached the repository.
    expect(asked).toEqual([[WORLD, "not-a-device", 20]]);
    await api.close();
  });
});
