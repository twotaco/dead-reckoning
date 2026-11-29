import fc from "fast-check";
import type {
  ChannelMessageRecord,
  DeviceActionSummary,
  EpisodeRecord,
  TenantRepositories,
  TenantTransactionRunner,
  VerifiedPrincipalContext,
  WorkspaceSnapshot,
} from "@dead-reckoning/postgres";
import { describe, expect, it, vi } from "vitest";

import { PgWorldService, publicFromDate } from "./animates-world.js";
import { createApi } from "./app.js";
import { LocalMissionControlService } from "./mission-control.js";
import type { SkinImageStore } from "./skin-images.js";
import { UserWorldsService, type MemberWorld, type SessionVerifier, type WorldDirectory } from "./user-worlds.js";

// A made-up World, its owner, a member who is not the owner, and the public viewer.
const ORG = "c1700000-0000-4000-8000-000000000001";
const WORLD = "c1700000-0000-4000-8000-000000000002";
const OWNER = "c1700000-0000-4000-8000-000000000011";
const OPERATOR = "c1700000-0000-4000-8000-000000000012";
const VIEWER = "c1700000-0000-4000-8000-000000000013";
const PUBLIC: VerifiedPrincipalContext = {
  principalId: VIEWER, principalType: "interactive_user", organizationRole: "observer",
  organizationId: ORG, environmentIds: [WORLD], operation: "tenant_read",
};
const CREATED = "2026-11-20T00:00:00.000Z";
const START = Date.parse("2026-11-20T09:00:00.000Z");

/** A line `minutes` after 09:00 on 20 November 2026; even sequences are a Mate's, odd ones a member's. */
function line(sequence: number, minutes: number, extra: Partial<ChannelMessageRecord> = {}): ChannelMessageRecord {
  const mate = sequence % 2 === 0;
  return {
    id: `line-${sequence}`, sequence, senderKind: mate ? "mate" : "member", senderMateId: mate ? "mate-a" : null,
    senderUserId: mate ? undefined : OWNER, senderLabel: mate ? "Pebble" : "Sam", addresseeMateIds: [], wakeReason: "none",
    body: `Line ${sequence}`, observationIds: [], mediaIds: [`5f000000-0000-4000-8000-${String(sequence).padStart(12, "0")}`],
    createdAt: new Date(START + minutes * 60_000).toISOString(), ...extra,
  } as ChannelMessageRecord;
}

function snapshot(channel: readonly ChannelMessageRecord[], publicFrom: string | null, extra: Readonly<{
  timeZone?: string; timeline?: readonly Readonly<{ id: string; at: string }>[];
}> = {}): WorkspaceSnapshot {
  return {
    environment: { id: WORLD, slug: "attic", name: "Attic", description: null, experience: null, timeZone: extra.timeZone ?? "UTC", theme: null,
      themePrompt: null, scenario: "", heartbeatMinutes: null, moveBudget: 10, spendAlarm: null, mode: "live", hours: null,
      createdAt: CREATED, channelPublicFrom: publicFrom },
    channel, people: [],
    mates: [{ id: "mate-a", name: "Pebble", identitySummary: "", traits: [], talkativeness: 1, bodyProviderId: null, portraitImageId: null }],
    devices: [], capabilities: [], registry: [], deviceReports: [],
    timeline: (extra.timeline ?? []).map((turn) => ({
      id: turn.id, kind: "turn", inputKind: "genuine_physical", at: turn.at,
      record: { observation: { summary: `Turn ${turn.id}`, provider: { displayAlias: "Lamp" } }, interpretations: [] },
    })),
  } as unknown as WorkspaceSnapshot;
}

function action(onLine: string): DeviceActionSummary {
  return {
    id: `act-${onLine}`, providerId: "lamp", capability: "lamp.colour", requestedBy: "mate", approvalStatus: "approved", commandStatus: "sent",
    outcome: "successful", reason: "Done.", cited: [], command: {}, response: null, blockedReason: null,
    createdAt: "2026-11-20T09:00:00.000Z", finishedAt: "2026-11-20T09:01:00.000Z", channelMessageId: onLine, purpose: "",
    label: "setting the lamp's colour", resultMediaIds: [],
  } as DeviceActionSummary;
}

function episode(id: string, localDate: string, status: EpisodeRecord["status"] = "approved"): EpisodeRecord {
  return {
    id, localDate, dayNumber: 1, status, title: `Day ${localDate}`, summary: "", postText: null, videoKey: `videos/${id}.mp4`,
    seconds: 30, statusReason: null, updatedAt: "2026-11-25T00:00:00.000Z",
  } as EpisodeRecord;
}

type Setting = { from: string | null };

/**
 * A World's public service over in-memory records that behave as the database does: the snapshot holds the newest 60
 * lines, earlier lines filter by `from` with `more` from the same filtered read, and a still is public when a line at or
 * after `from` shows it.
 */
function publicWorld(lines: readonly ChannelMessageRecord[], setting: Setting, extra: Readonly<{
  timeZone?: string; timeline?: readonly Readonly<{ id: string; at: string }>[]; episodes?: readonly EpisodeRecord[];
  /** Which media ids are clips (Camera detections with clips). */
  clips?: ReadonlySet<string>;
}> = {}) {
  const asked: (readonly string[] | undefined)[] = [];
  const clips = extra.clips ?? new Set<string>();
  const stillsAsked: string[] = [];
  const loads = { workspace: 0 };
  const repositories = {
    world: {
      loadWorkspace: async () => { loads.workspace += 1; return snapshot(lines.slice(-60), setting.from, extra); },
      // The still and video reads ask for only the setting, never the whole World.
      readChannelSetting: async () => ({ channelPublicFrom: setting.from, timeZone: extra.timeZone ?? "UTC" }),
    },
    episodes: {
      list: async (_world: string, options?: { approvedOnly?: boolean }) =>
        (extra.episodes ?? []).filter((item) => options?.approvedOnly !== true || item.status === "approved"),
      find: async (_world: string, id: string) => (extra.episodes ?? []).find((item) => item.id === id) ?? null,
    },
    deviceActions: {
      proposals: async (_world: string, messageIds?: readonly string[]) => {
        asked.push(messageIds);
        return lines.filter((item) => item.senderKind === "mate" && (messageIds ?? []).includes(item.id)).map((item) => action(item.id));
      },
    },
    channel: {
      crew: async () => [{ id: "mate-a", name: "Pebble" }],
      channelBefore: async (_world: string, before: number, limit: number, from?: string) => {
        const earlier = lines.filter((item) => item.sequence < before && (from === undefined || Date.parse(item.createdAt) >= Date.parse(from)));
        return { lines: earlier.slice(-limit), more: earlier.length > limit };
      },
      publicStillKey: async (_world: string, mediaId: string, from: string) => {
        stillsAsked.push(mediaId);
        const shown = lines.some((item) => Date.parse(item.createdAt) >= Date.parse(from) && item.mediaIds.includes(mediaId));
        return shown ? `stills/${mediaId}.jpg` : null;
      },
      clipIds: async (_world: string, mediaIds: readonly string[]) => new Set(mediaIds.filter((id) => clips.has(id))),
      detectionClips: async () => new Map(),
      // A clip is public when a line at or after `from` carries it, as the database's read says.
      publicClipKey: async (_world: string, clipId: string, from: string) => {
        const shown = clips.has(clipId) && lines.some((item) => Date.parse(item.createdAt) >= Date.parse(from) && item.mediaIds.includes(clipId));
        return shown ? { objectKey: `clips/${clipId}.mp4`, startsAfterSeconds: 2 } : null;
      },
    },
  } as unknown as TenantRepositories;
  const runner: TenantTransactionRunner = { run: async (_context, operation) => operation(repositories) };
  const images: SkinImageStore = {
    putDraft: async () => undefined, keep: async () => "kept" as const, keepDraft: async () => false, remove: async () => undefined,
    read: async () => null, readStill: async () => ({ body: new Uint8Array([0xff, 0xd8]) }),
  };
  const media = {
    videoUrl: vi.fn(async (key: string) => `https://signed.example/${key}`),
    signedLink: vi.fn(async (key: string, seconds: number, type?: string) => `https://signed.example/${key}?s=${seconds}&t=${type ?? ""}`),
  };
  const api = createApi({ missionControl: new LocalMissionControlService(), world: new PgWorldService(runner, PUBLIC, WORLD, media, images) });
  return { api, asked, stillsAsked, media, loads };
}

type Entry = Readonly<{ id: string; sequence: number; at: string; kind: string; action?: unknown; pictureUrl: string | null }>;

/** Reads the visitor's World, then pages back from its first line until there is no more. */
async function readAll(api: ReturnType<typeof createApi>, newest: number) {
  const view = (await api.inject({ method: "GET", url: "/api/world" })).json();
  const pages: Entry[][] = [];
  let before = (view.smallWorld.channel as Entry[])[0]?.sequence ?? newest + 1;
  for (let count = 0; count < 100; count += 1) {
    const page = (await api.inject({ method: "GET", url: `/api/world/channel?before=${before}` })).json();
    pages.push(page.entries as Entry[]);
    if (!page.more || page.entries.length === 0) break;
    before = (page.entries as Entry[])[0]!.sequence;
  }
  return { view, pages };
}

/** Lines with times that never go backwards, as a Channel's do, and a setting of none or a time around them. */
const channelAndSetting = fc.record({
  gaps: fc.array(fc.integer({ min: 0, max: 30 }), { minLength: 0, maxLength: 150 }),
  setting: fc.option(fc.integer({ min: -60, max: 3_000 }), { nil: null }),
  turns: fc.array(fc.integer({ min: -60, max: 3_000 }), { maxLength: 10 }),
}).map(({ gaps, setting, turns }) => {
  let minutes = 0;
  const lines = gaps.map((gap, index) => { minutes += gap; return line(index + 1, minutes); });
  return {
    lines,
    from: setting === null ? null : new Date(START + setting * 60_000).toISOString(),
    timeline: turns.map((minute, index) => ({ id: `turn-${index}`, at: new Date(START + minute * 60_000).toISOString() })),
  };
});

describe("Choose when the Channel is public: what a visitor reads", () => {
  it("never gives a visitor a line, earlier turn or action before the setting, and none while it is private (Property 1)", async () => {
    await fc.assert(fc.asyncProperty(channelAndSetting, async ({ lines, from, timeline }) => {
      const { api, asked } = publicWorld(lines, { from }, { timeline });
      const { view, pages } = await readAll(api, lines.length);
      const shown = [...(view.smallWorld.channel as Entry[]), ...pages.flat()];
      const isPublic = (at: string) => from !== null && Date.parse(at) >= Date.parse(from);
      expect(view.smallWorld.channelPublic).toBe(from !== null);
      for (const entry of shown) expect(isPublic(entry.at)).toBe(true);
      for (const turn of view.smallWorld.timeline as Entry[]) expect(isPublic(turn.at)).toBe(true);
      expect((view.smallWorld.timeline as Entry[]).map((turn) => turn.id)).toEqual(timeline.filter((turn) => isPublic(turn.at)).map((turn) => turn.id));
      // An action is shown only on a public Mate line, and only public lines' actions are read.
      for (const entry of shown) if (entry.action !== undefined) expect(entry.kind).toBe("mate");
      for (const entry of shown) if (entry.kind === "mate") expect(entry.action).toBeDefined();
      const publicIds = new Set(lines.filter((item) => isPublic(item.createdAt)).map((item) => item.id));
      for (const ids of asked) for (const id of ids ?? []) expect(publicIds.has(id)).toBe(true);
      if (from === null) {
        expect(shown).toEqual([]);
        expect(asked).toEqual([]);
      }
      await api.close();
    }), { numRuns: 60 });
  });

  it("pages back to exactly the lines at or after the setting, in order, with no repeats (Property 2)", async () => {
    await fc.assert(fc.asyncProperty(channelAndSetting, async ({ lines, from }) => {
      const { api } = publicWorld(lines, { from });
      const { view, pages } = await readAll(api, lines.length);
      const seen = [...pages.reverse().flat(), ...(view.smallWorld.channel as Entry[])].map((entry) => entry.id);
      const expected = from === null ? [] : lines.filter((item) => Date.parse(item.createdAt) >= Date.parse(from)).map((item) => item.id);
      expect(seen).toEqual(expected);
      await api.close();
    }), { numRuns: 60 });
  });

  it("says no more once the next earlier line is before the setting, so paging never shows older lines exist", async () => {
    const lines = Array.from({ length: 100 }, (_, index) => line(index + 1, index));
    // Lines 31 to 100 are public: the snapshot holds 41 to 100, and one page back gives 31 to 40 and no more.
    const { api } = publicWorld(lines, { from: new Date(START + 30 * 60_000).toISOString() });
    const page = (await api.inject({ method: "GET", url: "/api/world/channel?before=41" })).json();
    expect(page.entries.map((entry: Entry) => entry.sequence)).toEqual(Array.from({ length: 10 }, (_, index) => index + 31));
    expect(page.more).toBe(false);
    expect((await api.inject({ method: "GET", url: "/api/world/channel?before=31" })).json()).toEqual({ entries: [], more: false });
    await api.close();
  });

  it("gives a member's message on a public line its name, portrait and words, as before", async () => {
    const { api } = publicWorld([line(1, 0), line(2, 1)], { from: CREATED });
    const view = (await api.inject({ method: "GET", url: "/api/world" })).json();
    expect(view.smallWorld.channel[0]).toMatchObject({ kind: "member", speaker: "Sam", senderUserId: OWNER, text: "Line 1" });
    await api.close();
  });

  it("pages back without reading the whole World", async () => {
    const lines = Array.from({ length: 70 }, (_, index) => line(index + 1, index));
    const { api, loads } = publicWorld(lines, { from: CREATED });
    expect((await api.inject({ method: "GET", url: "/api/world/channel?before=11" })).json().entries).toHaveLength(10);
    expect(loads.workspace).toBe(0);
    await api.close();
  });

  it("never gives a visitor a Mate's Searches, whose goals can repeat what members asked, public Channel or not", async () => {
    for (const from of [null, CREATED]) {
      const world = {
        ...snapshot([], from),
        mates: [{ id: "mate-a", name: "Pebble", identitySummary: "", traits: [], talkativeness: 1, bodyProviderId: "cam", portraitImageId: null }],
        devices: [{
          providerId: "cam", alias: "Deck cam", placement: null, status: "active", paused: false, modelId: "model-cam", partModelIds: [],
          controller: null, heldController: null, gateway: null, found: null, bodyFacts: [],
          bodySearches: [{ id: "s1", mateId: "mate-a", goal: "Find the mug Sam asked about", status: "ended", endedReason: "found",
            uses: 2, startedAt: "2026-11-20T09:00:00.000Z", endedAt: "2026-11-20T09:05:00.000Z" }],
        }],
        registry: [{ id: "model-cam", slug: "camera", manufacturer: "Acme", model: "Cam", category: "Camera", connectionType: "local_bridge",
          connectionDetail: null, notes: null, connections: [], origin: "curated", provenCapabilities: 0, capabilities: [] }],
      } as unknown as WorkspaceSnapshot;
      const repositories = {
        world: { loadWorkspace: async () => world },
        episodes: { list: async () => [] },
        deviceActions: { proposals: async () => [] },
      } as unknown as TenantRepositories;
      const runner: TenantTransactionRunner = { run: async (_context, operation) => operation(repositories) };
      const view = await new PgWorldService(runner, PUBLIC, WORLD).getWorld();
      expect(view.smallWorld.devices.map((device) => device.bodySearch)).toEqual([null]);
      expect(JSON.stringify(view)).not.toContain("Find the mug");
    }
  });

  it("follows a new setting on the next read", async () => {
    const lines = Array.from({ length: 10 }, (_, index) => line(index + 1, index));
    const setting: Setting = { from: null };
    const { api } = publicWorld(lines, setting);
    const channel = async () => ((await api.inject({ method: "GET", url: "/api/world" })).json().smallWorld.channel as Entry[]).map((entry) => entry.sequence);
    expect(await channel()).toEqual([]);
    setting.from = CREATED;
    expect(await channel()).toEqual(Array.from({ length: 10 }, (_, index) => index + 1));
    setting.from = new Date(START + 7 * 60_000).toISOString();
    expect(await channel()).toEqual([8, 9, 10]);
    setting.from = null;
    expect(await channel()).toEqual([]);
    await api.close();
  });
});

describe("Choose when the Channel is public: stills", () => {
  it("serves only a still a public line shows, answers every other still as an unknown one, and keeps it in caches briefly", async () => {
    const lines = Array.from({ length: 10 }, (_, index) => line(index + 1, index));
    const { api, stillsAsked, loads } = publicWorld(lines, { from: new Date(START + 5 * 60_000).toISOString() });
    const shown = await api.inject({ method: "GET", url: "/api/world/stills/5f000000-0000-4000-8000-000000000008.jpg" });
    expect(shown.statusCode).toBe(200);
    expect(shown.headers["cache-control"]).toBe("public, max-age=300");
    const earlier = await api.inject({ method: "GET", url: "/api/world/stills/5f000000-0000-4000-8000-000000000002.jpg" });
    const unknown = await api.inject({ method: "GET", url: "/api/world/stills/5f000000-0000-4000-8000-000000009999.jpg" });
    expect(earlier.statusCode).toBe(404);
    expect(unknown.statusCode).toBe(404);
    expect(earlier.body).toBe(unknown.body);
    expect(stillsAsked).toHaveLength(3);
    // Each still reads only the setting, not the whole World.
    expect(loads.workspace).toBe(0);
    await api.close();
  });

  it("serves no still while the Channel is private, without asking which line shows it", async () => {
    const lines = Array.from({ length: 10 }, (_, index) => line(index + 1, index));
    const { api, stillsAsked } = publicWorld(lines, { from: null });
    const response = await api.inject({ method: "GET", url: "/api/world/stills/5f000000-0000-4000-8000-000000000008.jpg" });
    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({ status: "error", message: "Not found." });
    expect(stillsAsked).toEqual([]);
    await api.close();
  });
});

describe("Camera detections with clips: a visitor plays a clip on a public line (Requirement 9)", () => {
  const clipOf = (sequence: number) => `5f000000-0000-4000-8000-${String(sequence).padStart(12, "0")}`;

  it("plays a public line's clip in the player, never as a picture, in the World and in the earlier lines", async () => {
    const lines = Array.from({ length: 70 }, (_, index) => line(index + 1, index));
    const clips = new Set([clipOf(68), clipOf(4)]);
    const { api } = publicWorld(lines, { from: new Date(START).toISOString() }, { clips });
    const view = (await api.inject({ method: "GET", url: "/api/world" })).json();
    const latest = (view.smallWorld.channel as (Entry & { clipUrl: string | null })[]).find((entry) => entry.sequence === 68)!;
    expect(latest.clipUrl).toBe(`/api/world/clips/${clipOf(68)}`);
    expect(latest.pictureUrl).toBeNull();
    const still = (view.smallWorld.channel as (Entry & { clipUrl: string | null })[]).find((entry) => entry.sequence === 67)!;
    expect(still.pictureUrl).toBe(`/api/world/stills/${clipOf(67)}.jpg`);
    expect(still.clipUrl).toBeNull();
    const page = (await api.inject({ method: "GET", url: "/api/world/channel?before=11" })).json();
    const earlier = (page.entries as (Entry & { clipUrl: string | null })[]).find((entry) => entry.sequence === 4)!;
    expect(earlier.clipUrl).toBe(`/api/world/clips/${clipOf(4)}`);
    expect(earlier.pictureUrl).toBeNull();
    await api.close();
  });

  it("gives a five-minute link only for a clip a public line shows, and answers every other id as an unknown one", async () => {
    const lines = Array.from({ length: 10 }, (_, index) => line(index + 1, index));
    const clips = new Set([clipOf(8), clipOf(2)]);
    const { api, media } = publicWorld(lines, { from: new Date(START + 5 * 60_000).toISOString() }, { clips });
    const shown = await api.inject({ method: "GET", url: `/api/world/clips/${clipOf(8)}` });
    expect(shown.statusCode).toBe(200);
    expect(shown.headers["cache-control"]).toBe("no-store");
    expect(shown.json()).toEqual({ url: `https://signed.example/clips/${clipOf(8)}.mp4?s=300&t=video/mp4`, expiresInSeconds: 300, startsAfterSeconds: 2 });
    const earlier = await api.inject({ method: "GET", url: `/api/world/clips/${clipOf(2)}` });
    const still = await api.inject({ method: "GET", url: `/api/world/clips/${clipOf(9)}` });
    const notAnId = await api.inject({ method: "GET", url: "/api/world/clips/not-a-clip" });
    for (const response of [earlier, still, notAnId]) {
      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual({ status: "error", message: "Not found." });
    }
    expect(media.signedLink).toHaveBeenCalledTimes(1);
    await api.close();
  });

  it("gives no link while the Channel is private, and stops on the next request once it is made private", async () => {
    const lines = Array.from({ length: 10 }, (_, index) => line(index + 1, index));
    const setting: Setting = { from: new Date(START).toISOString() };
    const { api } = publicWorld(lines, setting, { clips: new Set([clipOf(8)]) });
    expect((await api.inject({ method: "GET", url: `/api/world/clips/${clipOf(8)}` })).statusCode).toBe(200);
    setting.from = null;
    const after = await api.inject({ method: "GET", url: `/api/world/clips/${clipOf(8)}` });
    expect(after.statusCode).toBe(404);
    expect(after.json()).toEqual({ status: "error", message: "Not found." });
    await api.close();
  });
});

describe("Choose when the Channel is public: episodes", () => {
  // 16:30 UTC on 20 November is 01:30 on 21 November in Tokyo, so the setting's date is the 21st there.
  const from = "2026-11-20T16:30:00.000Z";
  const episodes = [
    episode("ep-19", "2026-11-19"), episode("ep-20", "2026-11-20"), episode("ep-21", "2026-11-21"),
    episode("ep-22", "2026-11-22"), episode("ep-23-draft", "2026-11-23", "draft"),
  ];

  it("lists only approved episodes from the setting's date in the World's time zone on", async () => {
    const { api } = publicWorld([], { from }, { timeZone: "Asia/Tokyo", episodes });
    const view = (await api.inject({ method: "GET", url: "/api/world" })).json();
    expect(view.smallWorld.episodes.map((item: { id: string }) => item.id)).toEqual(["ep-21", "ep-22"]);
    // In UTC the same time is still the 20th.
    const utc = publicWorld([], { from }, { timeZone: "UTC", episodes });
    expect((await utc.api.inject({ method: "GET", url: "/api/world" })).json().smallWorld.episodes.map((item: { id: string }) => item.id))
      .toEqual(["ep-20", "ep-21", "ep-22"]);
    await api.close();
    await utc.api.close();
  });

  it("works out the setting's date in the World's time zone, and in UTC for a time zone it can't read", () => {
    const at = (timeZone: string, channelPublicFrom: string | null) =>
      publicFromDate({ timeZone, channelPublicFrom });
    expect(at("Asia/Tokyo", from)).toBe("2026-11-21");
    expect(at("America/Los_Angeles", from)).toBe("2026-11-20");
    expect(at("Not/AZone", from)).toBe("2026-11-20");
    expect(at("UTC", null)).toBeNull();
  });

  it("gives the video only of a public episode, and answers any other as an unknown one", async () => {
    const { api, media, loads } = publicWorld([], { from }, { timeZone: "Asia/Tokyo", episodes });
    const video = (id: string) => api.inject({ method: "GET", url: `/api/world/episodes/${id}/video` });
    expect((await video("ep-21")).json()).toEqual({ url: "https://signed.example/videos/ep-21.mp4", expiresInSeconds: 300 });
    const unknown = await video("ep-unknown");
    expect(unknown.statusCode).toBe(404);
    for (const id of ["ep-20", "ep-19", "ep-23-draft"]) {
      const response = await video(id);
      expect(response.statusCode).toBe(404);
      expect(response.body).toBe(unknown.body);
    }
    expect(media.videoUrl).toHaveBeenCalledTimes(1);
    expect(loads.workspace).toBe(0);
    await api.close();
  });

  it("lists no episode and gives no video while the Channel is private, and makes none again when the setting changes", async () => {
    const setting: Setting = { from: null };
    const { api } = publicWorld([], setting, { timeZone: "Asia/Tokyo", episodes });
    expect((await api.inject({ method: "GET", url: "/api/world" })).json().smallWorld.episodes).toEqual([]);
    expect((await api.inject({ method: "GET", url: "/api/world/episodes/ep-22/video" })).statusCode).toBe(404);
    setting.from = from;
    expect((await api.inject({ method: "GET", url: "/api/world" })).json().smallWorld.episodes.map((item: { id: string }) => item.id))
      .toEqual(["ep-21", "ep-22"]);
    // The episodes are the same records as before; reading them changed nothing.
    expect(episodes.map((item) => [item.id, item.status])).toEqual([
      ["ep-19", "approved"], ["ep-20", "approved"], ["ep-21", "approved"], ["ep-22", "approved"], ["ep-23-draft", "draft"],
    ]);
    await api.close();
  });
});

describe("Choose when the Channel is public: the owner's setting", () => {
  function owners(publicFrom: string | null = CREATED) {
    const contexts: VerifiedPrincipalContext[] = [];
    const saved: unknown[][] = [];
    const setup = {
      updateWorld: vi.fn(async () => undefined),
      setChannelPublicFrom: vi.fn(async (...args: unknown[]) => { saved.push(args); }),
      spendWarning: vi.fn(async () => null),
    };
    const lines = [line(1, 0), line(2, 1)];
    const runner: TenantTransactionRunner = {
      run: async (context, operation) => {
        contexts.push(context);
        return operation({
          world: { loadWorkspace: async () => snapshot(lines, publicFrom) },
          worldSetup: setup,
          deviceActions: { latest: async () => [], proposals: async () => [] },
          people: { own: async () => null },
          channel: { clipIds: async () => new Set<string>(), detectionClips: async () => new Map() },
        } as unknown as TenantRepositories);
      },
    };
    const membership = (userId: string, role: MemberWorld["role"]): MemberWorld =>
      ({ userId, organizationId: ORG, environmentId: WORLD, slug: "attic", name: "Attic", description: null, experience: null, role, personal: false });
    const verifier: SessionVerifier = { verify: async (token) => ({ subject: token }) };
    const directory: WorldDirectory = {
      listWorlds: async (subject) => (subject === "owner-token" ? [membership(OWNER, "administrator")]
        : subject === "operator-token" ? [membership(OPERATOR, "operator")] : []),
      createWorld: async () => { throw new Error("not used"); },
    };
    const api = createApi({ missionControl: new LocalMissionControlService(), users: new UserWorldsService(verifier, directory, runner) });
    const patch = (token: string, payload: Record<string, unknown>) => api.inject({
      method: "PATCH", url: `/api/worlds/${WORLD}`, headers: { authorization: `Bearer ${token}` },
      payload: { name: "Attic", description: "", ...payload },
    });
    return { api, setup, saved, patch, contexts };
  }

  it("saves a time with its offset, or null for private, and leaves it as it is when none is sent", async () => {
    const { api, saved, patch, setup } = owners();
    expect((await patch("owner-token", { channelPublicFrom: "2026-11-21T18:30:00+09:00" })).statusCode).toBe(200);
    expect((await patch("owner-token", { channelPublicFrom: null })).statusCode).toBe(200);
    expect((await patch("owner-token", {})).statusCode).toBe(200);
    expect(saved).toEqual([[WORLD, "2026-11-21T09:30:00.000Z"], [WORLD, null]]);
    expect(setup.updateWorld).toHaveBeenCalledTimes(3);
    await api.close();
  });

  it("refuses a time that isn't a date and time with 400, and saves nothing", async () => {
    const { api, saved, patch, setup } = owners();
    for (const bad of ["tomorrow", "2026-11-21", "2026-11-21T18:30", 1_763_700_000_000, true, {}]) {
      const response = await patch("owner-token", { channelPublicFrom: bad });
      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({ status: "error", message: "That isn't a date and time." });
    }
    expect(saved).toEqual([]);
    expect(setup.updateWorld).not.toHaveBeenCalled();
    await api.close();
  });

  it("refuses anyone but the owner, as every other setup change is refused", async () => {
    const { api, saved, patch } = owners();
    expect((await patch("operator-token", { channelPublicFrom: null })).statusCode).toBe(403);
    expect((await patch("operator-token", { channelPublicFrom: "not a time" })).statusCode).toBe(403);
    expect((await patch("stranger-token", { channelPublicFrom: null })).statusCode).toBe(404);
    expect((await api.inject({ method: "PATCH", url: `/api/worlds/${WORLD}`, payload: { channelPublicFrom: null } })).statusCode).toBe(401);
    expect(saved).toEqual([]);
    await api.close();
  });

  it("gives members the setting and the World's creation time, and the whole Channel whatever the setting", async () => {
    for (const publicFrom of [null, "2026-11-20T09:01:00.000Z", CREATED]) {
      const { api } = owners(publicFrom);
      const view = (await api.inject({ method: "GET", url: `/api/worlds/${WORLD}`, headers: { authorization: "Bearer operator-token" } })).json();
      expect(view.world).toMatchObject({ channelPublicFrom: publicFrom, createdAt: CREATED });
      expect(view.smallWorld.channelPublic).toBe(true);
      expect(view.smallWorld.channel.map((entry: Entry) => entry.id)).toEqual(["line-1", "line-2"]);
      await api.close();
    }
  });
});
