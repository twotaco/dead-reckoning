import type { ChannelMessageRecord, TenantRepositories, TenantTransactionRunner } from "@dead-reckoning/postgres";
import { describe, expect, it } from "vitest";

import { channelAfterCursor } from "./animates-world.js";
import { createApi } from "./app.js";
import { stepTimes } from "./channel-work.js";
import { LocalMissionControlService } from "./mission-control.js";
import { UserWorldsService, type MemberWorld, type SessionVerifier, type WorldDirectory } from "./user-worlds.js";

// A made-up World with one Mate and a member who has a name.
const ORG = "8a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const WORLD = "8b1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4e";
const OWNER = "8c1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c40";

function line(sequence: number, extra: Partial<ChannelMessageRecord> = {}): ChannelMessageRecord {
  return {
    id: `line-${sequence}`, sequence, senderKind: "mate", senderMateId: "mate-a", senderLabel: "Pebble", addresseeMateIds: [], wakeReason: "none",
    body: `Line ${sequence}`, observationIds: [], mediaIds: [], createdAt: new Date(Date.UTC(2026, 10, 24, 9, sequence)).toISOString(), ...extra,
  };
}

function harness(lines: number) {
  const channel = Array.from({ length: lines }, (_, index) => line(index + 1));
  const read: string[] = [];
  const queued: string[] = [];
  const repositories = {
    world: { loadWorkspace: async () => { read.push("whole world"); return null; } },
    people: { own: async () => ({ displayName: "Sam" }), repeatedLine: async () => false },
    deviceActions: {
      savedViews: async () => [],
      proposals: async (_world: string, ids?: readonly string[]) => { read.push(`proposals for ${ids?.length ?? "all"}`); return []; },
    },
    pendingWork: { enqueue: async (work: { kind: string }) => { queued.push(work.kind); } },
    channel: {
      crew: async () => [{ id: "mate-a", name: "Pebble" }],
      channelAfter: async (_world: string, after: number, limit: number) => {
        const newer = channel.filter((item) => item.sequence > after);
        return { lines: newer.slice(0, limit), more: newer.length > limit };
      },
      post: async (input: { body: string; senderKind: string; senderUserId?: string; senderLabel: string; request?: Record<string, unknown> }) => {
        const posted = line(channel.length + 1, {
          senderKind: "member", senderMateId: null, senderUserId: input.senderUserId ?? null, senderLabel: input.senderLabel,
          body: input.body, wakeReason: "member", request: input.request ?? null,
        } as Partial<ChannelMessageRecord>);
        channel.push(posted);
        return posted;
      },
      clipIds: async () => new Set<string>(),
    },
  } as unknown as TenantRepositories;
  const runner: TenantTransactionRunner = { run: async (_context, operation) => operation(repositories) };
  const membership: MemberWorld = { userId: OWNER, organizationId: ORG, environmentId: WORLD, slug: "attic", name: "Attic", description: null,
    experience: null, role: "administrator", personal: false } as MemberWorld;
  const verifier: SessionVerifier = { verify: async (token) => ({ subject: token }) };
  const directory: WorldDirectory = {
    listWorlds: async (subject) => (subject === "owner-token" ? [membership] : []),
    createWorld: async () => { throw new Error("not used"); },
  };
  const api = createApi({ missionControl: new LocalMissionControlService(), users: new UserWorldsService(verifier, directory, runner) });
  return { api, read, queued };
}

const auth = { authorization: "Bearer owner-token" };

describe("A quick Channel: a member's line is answered with the new lines, not the whole World (Requirement 4)", () => {
  it("posts the line and answers with the lines after the page's newest, the member's own among them", async () => {
    const { api, read, queued } = harness(5);
    const response = await api.inject({
      method: "POST", url: `/api/worlds/${WORLD}/channel`, headers: auth,
      payload: { text: "Anyone home?", clientId: "sending-1", after: 3 },
    });
    expect(response.statusCode).toBe(200);
    const page = response.json() as { entries: { id: string; text: string; clientId?: string }[]; more: boolean };
    expect(page.entries.map((entry) => entry.id)).toEqual(["line-4", "line-5", "line-6"]);
    expect(page.entries.at(-1)).toMatchObject({ text: "Anyone home?", clientId: "sending-1" });
    expect(page.more).toBe(false);
    // The Mates still perceive it, and the whole World is never rebuilt for the answer.
    expect(queued).toEqual(["perceive"]);
    expect(read).not.toContain("whole world");
    await api.close();
  });

  it("refuses an `after` that is not a line's position", async () => {
    const { api } = harness(2);
    const response = await api.inject({ method: "POST", url: `/api/worlds/${WORLD}/channel`, headers: auth, payload: { text: "Hi", after: "soon" } });
    expect(response.statusCode).toBe(400);
    await api.close();
  });
});

describe("A quick Channel: the page reads only the new lines while the Mates reply (Requirement 5)", () => {
  it("gives up to 60 lines after a position, oldest first, and says when more are waiting", async () => {
    const { api, read } = harness(70);
    const page = (await api.inject({ method: "GET", url: `/api/worlds/${WORLD}/channel?after=0`, headers: auth })).json();
    expect(page.entries).toHaveLength(60);
    expect(page.entries[0].id).toBe("line-1");
    expect(page.more).toBe(true);
    const rest = (await api.inject({ method: "GET", url: `/api/worlds/${WORLD}/channel?after=60`, headers: auth })).json();
    expect(rest.entries.map((entry: { id: string }) => entry.id)).toEqual(Array.from({ length: 10 }, (_, index) => `line-${index + 61}`));
    expect(rest.more).toBe(false);
    expect(read).toEqual(["proposals for 60", "proposals for 10"]);
    await api.close();
  });

  it("reads nothing for a member of another World", async () => {
    const { api } = harness(3);
    const response = await api.inject({ method: "GET", url: `/api/worlds/${WORLD}/channel?after=0`, headers: { authorization: "Bearer stranger" } });
    expect(response.statusCode).toBe(404);
    await api.close();
  });

  it("reads a position as a whole number, 0 for an empty Channel", () => {
    expect(channelAfterCursor("0")).toBe(0);
    expect(channelAfterCursor(0)).toBe(0);
    expect(channelAfterCursor("42")).toBe(42);
    for (const bad of ["-1", "1.5", "abc", "", undefined, null, "007"]) expect(channelAfterCursor(bad)).toBeNull();
  });
});

describe("A quick Channel: timing a Mate's turn (Requirement 1)", () => {
  it("names each step and how long it took since the one before, and nothing else", () => {
    let clock = 1_000;
    const steps = stepTimes(() => clock);
    expect(steps.line("perceive timing: job-1")).toBe("perceive timing: job-1: nothing timed");
    clock += 120;
    steps.mark("scene");
    clock += 4_300;
    steps.mark("think", " (3 Mates)");
    clock += 5_100;
    steps.mark("speak");
    expect(steps.line("perceive timing: job-1")).toBe("perceive timing: job-1: scene 120ms, think 4300ms (3 Mates), speak 5100ms");
  });
});
