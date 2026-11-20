import { createHash } from "node:crypto";

import type {
  TenantRepositories,
  TenantTransactionRunner,
  VerifiedPrincipalContext,
  WorkspaceSnapshot,
  WorldSetupRepository,
} from "@dead-reckoning/postgres";
import { DeviceActionError } from "@dead-reckoning/postgres";
import { describe, expect, it, vi } from "vitest";

import { createApi } from "./app.js";
import { WorldThemeError, type WorldTheme } from "@dead-reckoning/application";
import { LocalMissionControlService } from "./mission-control.js";
import type { SkinImageAddress, SkinImageStore } from "./skin-images.js";
import {
  PgWorldDirectory,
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
  return { userId: USER, organizationId: ORG, environmentId, slug: name.toLowerCase().replace(/[^a-z0-9]+/gu, "-"), name, description: null, experience: null, role, personal: true };
}

function snapshot(name: string, theme: unknown = null, spendAlarm?: number | null): WorkspaceSnapshot {
  return {
    environment: { id: OWNED, slug: "garage", name, description: null, experience: null, timeZone: "UTC", theme, themePrompt: null, scenario: "", heartbeatMinutes: null, ...(spendAlarm === undefined ? {} : { spendAlarm }), mode: "setup", hours: null },
    channel: [],
    mates: [],
    devices: [],
    capabilities: [],
    registry: [],
    deviceReports: [],
    timeline: [],
  };
}

function setupHarness(
  worlds: MemberWorld[] = [world(OWNED, "administrator"), world(SHARED, "observer", "Friend's shed")],
  spend: { alarm?: number | null; warning?: { tokens: number; alarm: number } | null } = {},
  initialTheme: unknown = null,
) {
  const contexts: VerifiedPrincipalContext[] = [];
  const draft = {
    id: "ep-1", localDate: "2026-11-06", dayNumber: 1, status: "draft", title: "Day one", summary: "It began.",
    postText: "Day one.", videoKey: "org/x/env/y/episodes/2026-11-06/ep-1/episode.mp4", seconds: 31,
    statusReason: null, updatedAt: "2026-11-07T00:00:00.000Z",
  };
  const episodeRepository = {
    list: vi.fn(async () => [draft]),
    find: vi.fn(async () => draft),
    review: vi.fn(async () => ({ ...draft, status: "approved" })),
  };
  const media = { videoUrl: vi.fn(async () => "https://signed.example/video") };
  const launcher = { start: vi.fn(async () => undefined) };
  let savedTheme: unknown = initialTheme;
  const setup: WorldSetupRepository = {
    updateWorld: vi.fn(async () => undefined),
    createMate: vi.fn(async () => "mate-id"),
    addDevice: vi.fn(async () => "device-id"),
    updateDevice: vi.fn(async () => undefined),
    updateMate: vi.fn(async () => undefined),
    setDevicePaused: vi.fn(async () => undefined),
    createPairing: vi.fn(async () => undefined),
    decideHeldBoard: vi.fn(async () => undefined),
    confirmFound: vi.fn(async () => undefined),
    removeDevice: vi.fn(async () => undefined),
    setMateBody: vi.fn(async () => undefined),
    setDirector: vi.fn(async () => undefined),
    spendWarning: vi.fn(async () => spend.warning ?? null),
    setTheme: vi.fn(async (_environmentId: string, theme: unknown) => { savedTheme = theme; }),
  };
  const posted: unknown[] = [];
  const queued: unknown[] = [];
  const tried: unknown[][] = [];
  const channel = {
    crew: vi.fn(async () => [{ id: "mate-moulder", name: "Moulder", profile: {}, continuity: {}, body: null }]),
    post: vi.fn(async (message: object) => { posted.push(message); return { id: `msg-${posted.length}`, ...message }; }),
  };
  const pendingWork = { enqueue: vi.fn(async (work: unknown) => { queued.push(work); return `job-${queued.length}`; }) };
  const runner: TenantTransactionRunner = {
    run: async (context, operation) => {
      contexts.push(context);
      return operation({
        world: {
          loadWorkspace: async () => snapshot("Garage", savedTheme, spend.alarm),
          // The friend's shed's theme can't be read, as when the database is unreachable.
          readTheme: async (environmentId: string) => {
            if (environmentId === SHARED) throw new Error("connection lost");
            return savedTheme;
          },
        },
        worldSetup: setup,
        deviceActions: {
          latest: async () => [], proposals: async () => [],
          tryAction: async (...args: unknown[]) => {
            tried.push(args);
            if ((args[3] as { seconds?: number }).seconds === 500) throw new DeviceActionError("invalid_input", "Seconds must be a number from 10 to 120 (it was 500).");
            return "a1";
          },
        },
        episodes: episodeRepository,
        channel,
        pendingWork,
      } as unknown as TenantRepositories);
    },
  };
  const createCalls: (string | null)[] = [];
  const directory: WorldDirectory = {
    listWorlds: async (subject) => (subject === "auth-user-1" ? worlds : []),
    createWorld: async (_subject, name, _description, slug) => {
      createCalls.push(slug ?? null);
      if (slug === "taken") throw new UserWorldsError("invalid_input", "That address is already taken.");
      if (name === "") throw new UserWorldsError("invalid_input", "World name must be 1 to 80 characters.");
      worlds.push(world("3a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c41", "administrator", name));
      return { environmentId: "3a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c41" };
    },
    proposeModel: vi.fn(async () => ({ id: "model-1" })),
  };
  const designTheme = vi.fn(async () => ({ theme: { ...THEME, backdrop: null }, imagePrompt: "A balcony garden at dawn" }));
  const drafts = new Map<string, Uint8Array>();
  const kept = new Map<string, Uint8Array>();
  const keyOf = (address: SkinImageAddress) => `${address.organizationId}/${address.environmentId}/${address.imageId}`;
  const images: SkinImageStore = {
    putDraft: vi.fn(async (address: SkinImageAddress, jpeg: Uint8Array) => { drafts.set(keyOf(address), jpeg); }),
    keep: async (address) => {
      const draft = drafts.get(keyOf(address));
      if (draft !== undefined) { kept.set(keyOf(address), draft); drafts.delete(keyOf(address)); }
      return kept.has(keyOf(address));
    },
    read: async (address, { includeDraft }) => {
      const body = kept.get(keyOf(address)) ?? (includeDraft ? drafts.get(keyOf(address)) : undefined);
      return body === undefined ? null : { body };
    },
    remove: vi.fn(async (address: SkinImageAddress) => { kept.delete(keyOf(address)); }),
  };
  const paint = vi.fn(async () => new TextEncoder().encode("jpeg-bytes"));
  const matchPalette = vi.fn(async (theme: WorldTheme) => ({ ...theme, colors: { ...theme.colors, accent: "#8a3a1a" } }));
  const users = new UserWorldsService(verifier, directory, runner, { media, launcher }, { design: designTheme, paint, matchPalette, images });
  const api = createApi({
    missionControl: new LocalMissionControlService(),
    users,
    publicConfig: { supabaseUrl: "https://example.supabase.co", supabasePublishableKey: "sb_publishable_test" },
    showcaseEnvironmentId: SHARED,
  });
  return { api, createCalls, setup, contexts, directory, episodeRepository, media, launcher, designTheme, paint, images, drafts, kept, posted, queued, tried };
}

const auth = { authorization: "Bearer good-token" };

const THEME = {
  schemaVersion: 2, name: "Terracotta Morning",
  colors: {
    background: "#faf0dc", surface: "#fffaf0", field: "#ffffff", text: "#2b1d14", textSoft: "#4a3628", muted: "#5c4636",
    border: "#c9b49a", rule: "#e6d6bf", accent: "#a8441f", accentText: "#ffffff", positive: "#2f6b2f", caution: "#a3361b",
  },
  headingFont: "Fraunces", bodyFont: "Nunito", headingCase: "normal", radius: 10, backdrop: null,
} as const;

describe("Try it", () => {
  const try_ = (api: ReturnType<typeof setupHarness>["api"], body: unknown) =>
    api.inject({ method: "POST", url: `/api/worlds/${OWNED}/devices/p1/try`, headers: auth, payload: body as object });

  it("passes the owner's settings on as they are, and an empty set when there are none", async () => {
    const { api, tried } = setupHarness();
    expect((await try_(api, { capability: "local.action.bounded-start-stop", settings: { seconds: 30 } })).statusCode).toBe(200);
    expect((await try_(api, { capability: "local.action.dock" })).statusCode).toBe(200);
    expect((await try_(api, { capability: "local.action.dock", settings: [1] })).statusCode).toBe(200);
    expect(tried.map((call) => call.slice(1))).toEqual([
      ["p1", "local.action.bounded-start-stop", { seconds: 30 }], ["p1", "local.action.dock", {}], ["p1", "local.action.dock", {}],
    ]);
  });

  it("refuses a wrong setting with the database's sentence", async () => {
    const { api } = setupHarness();
    const refused = await try_(api, { capability: "local.action.bounded-start-stop", settings: { seconds: 500 } });
    expect(refused.statusCode).toBe(400);
    expect(refused.json()).toMatchObject({ status: "error", message: expect.stringContaining("Seconds must be a number from 10 to 120 (it was 500)") });
  });
});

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

  it("lists each world's painted picture, or none, and still lists a world whose theme can't be read", async () => {
    const picture = "0b5a8c1e-2d3f-4a6b-9c8d-7e6f5a4b3c2d";
    const painted = setupHarness(undefined, {}, { ...THEME, backdrop: { imageId: picture } });
    const listed = (await painted.api.inject({ method: "GET", url: "/api/me/worlds", headers: auth })).json().worlds as MemberWorld[];
    expect(listed.map((item) => [item.name, item.backdropUrl])).toEqual([
      ["Garage", `/api/worlds/${OWNED}/skin/${picture}.jpg`],
      ["Friend's shed", null],
    ]);
    expect(painted.contexts).toContainEqual(expect.objectContaining({ principalId: USER, environmentIds: [OWNED], operation: "tenant_read" }));
    await painted.api.close();
    const plain = setupHarness(undefined, {}, THEME);
    const none = (await plain.api.inject({ method: "GET", url: "/api/me/worlds", headers: auth })).json().worlds as MemberWorld[];
    expect(none.map((item) => item.backdropUrl)).toEqual([null, null]);
    await plain.api.close();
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

  it("lists each world's slug, passes a typed address on, and sends nothing when it is empty", async () => {
    const { api, createCalls } = setupHarness();
    const mine = await api.inject({ method: "GET", url: "/api/me/worlds", headers: auth });
    expect(mine.json().worlds.map((item: MemberWorld) => item.slug)).toEqual(["garage", "friend-s-shed"]);
    await api.inject({ method: "POST", url: "/api/worlds", headers: auth, payload: { name: "One", slug: " my-place " } });
    await api.inject({ method: "POST", url: "/api/worlds", headers: auth, payload: { name: "Two", slug: "   " } });
    await api.inject({ method: "POST", url: "/api/worlds", headers: auth, payload: { name: "Three" } });
    expect(createCalls).toEqual(["my-place", null, null]);
    const taken = await api.inject({ method: "POST", url: "/api/worlds", headers: auth, payload: { name: "Four", slug: "taken" } });
    expect(taken.statusCode).toBe(400);
    expect(taken.json().message).toBe("That address is already taken.");
    await api.close();
  });

  it("reads a member's world under their own role, and hides worlds they don't belong to", async () => {
    const { api, contexts } = setupHarness();
    const owned = await api.inject({ method: "GET", url: `/api/worlds/${OWNED}`, headers: auth });
    expect(owned.json().world).toEqual({
      id: OWNED, role: "administrator", canEdit: true, canSpeak: true, canApprove: true, themePrompt: null, scenario: "", heartbeatMinutes: null, mode: "setup", hours: null, timeZone: "UTC",
      spendWarning: null,
    });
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
      payload: { alias: "Bench robot", model: "irobot-roomba-960", parts: ["raspberry-pi-zero-w"], placement: "Garage floor" },
    });
    expect(added.statusCode).toBe(200);
    expect(setup.addDevice).toHaveBeenCalledWith(OWNED, {
      alias: "Bench robot", model: "irobot-roomba-960", parts: ["raspberry-pi-zero-w"], placement: "Garage floor",
    });
    expect(contexts.some((context) => context.operation === "tenant_admin")).toBe(true);

    const mate = await api.inject({
      method: "POST", url: `/api/worlds/${OWNED}/mates`, headers: auth,
      payload: { name: "Sprocket", identitySummary: "A nervous workshop robot.", traits: ["nervous"], deviceId: "device-id" },
    });
    expect(mate.statusCode).toBe(200);
    expect(setup.createMate).toHaveBeenCalledWith(OWNED, {
      name: "Sprocket", identitySummary: "A nervous workshop robot.", traits: ["nervous"], providerId: "device-id",
    });
    const moved = await api.inject({
      method: "PUT", url: `/api/worlds/${OWNED}/mates/mate-id/body`, headers: auth, payload: { deviceId: null },
    });
    expect(moved.statusCode).toBe(200);
    expect(setup.setMateBody).toHaveBeenCalledWith(OWNED, "mate-id", null);

    const viewerAttempt = await api.inject({
      method: "PUT", url: `/api/worlds/${SHARED}/mates/mate-id/body`, headers: auth, payload: { deviceId: "device-id" },
    });
    expect(viewerAttempt.statusCode).toBe(403);
    expect(setup.setMateBody).toHaveBeenCalledTimes(1);
    await api.close();
  });

  it("gives the owner a one-time line for the device's board, and confirms what it found", async () => {
    const { api, setup } = setupHarness();
    const connect = await api.inject({
      method: "POST", url: `/api/worlds/${OWNED}/devices/device-id/connect`,
      headers: { ...auth, host: "animates.example", "x-forwarded-proto": "https" },
    });
    expect(connect.statusCode).toBe(200);
    const { command, expiresAt } = connect.json() as { command: string; expiresAt: string };
    expect(command).toMatch(/^curl -fsSL https:\/\/animates\.example\/pi \| sh -s -- [A-Za-z0-9_-]{24}$/u);
    const code = command.split(" ").at(-1)!;
    const [, , codeHash, expires] = vi.mocked(setup.createPairing).mock.calls[0]!;
    // Only the hash is stored, and the code works for 15 minutes.
    expect(Buffer.from(codeHash).toString("hex")).toBe(createHash("sha256").update(code).digest("hex"));
    expect(expires.toISOString()).toBe(expiresAt);
    expect(Date.parse(expiresAt) - Date.now()).toBeGreaterThan(14 * 60_000);

    const found = await api.inject({
      method: "POST", url: `/api/worlds/${OWNED}/devices/device-id/found`, headers: auth,
      payload: { parts: ["raspberry-pi-zero-w", "irobot-roomba-960", 7] },
    });
    expect(found.statusCode).toBe(200);
    expect(setup.confirmFound).toHaveBeenCalledWith(OWNED, "device-id", ["raspberry-pi-zero-w", "irobot-roomba-960"]);

    const notOwner = await api.inject({ method: "POST", url: `/api/worlds/${SHARED}/devices/device-id/connect`, headers: auth });
    expect(notOwner.statusCode).toBe(403);
    expect(setup.createPairing).toHaveBeenCalledTimes(1);
    await api.close();
  });

  it("lets members speak in the Channel: every Mate perceives the line and chooses whether to answer", async () => {
    const { api, posted, queued, contexts, setup } = setupHarness();
    const named = await api.inject({
      method: "POST", url: `/api/worlds/${OWNED}/channel`, headers: auth, payload: { text: "Moulder, is the door shut?" },
    });
    expect(named.statusCode).toBe(200);
    expect(contexts.some((context) => context.operation === "channel_speak")).toBe(true);
    expect(posted[0]).toMatchObject({
      environmentId: OWNED, senderKind: "member", senderUserId: USER, senderLabel: "Owner",
      addresseeMateIds: ["mate-moulder"], wakeReason: "member", body: "Moulder, is the door shut?",
    });
    expect(queued[0]).toMatchObject({
      kind: "perceive", payload: { receiverMateIds: ["mate-moulder"], mateLines: 0, perception: { kind: "told", from: "member", summary: "Moulder, is the door shut?" } },
    });

    await api.inject({ method: "POST", url: `/api/worlds/${OWNED}/channel`, headers: auth, payload: { text: "Anyone there?" } });
    expect(queued[1]).toMatchObject({ kind: "perceive", payload: { perception: { summary: "Anyone there?" } } });

    const observer = await api.inject({ method: "POST", url: `/api/worlds/${SHARED}/channel`, headers: auth, payload: { text: "Hello" } });
    expect(observer.statusCode).toBe(403);
    const empty = await api.inject({ method: "POST", url: `/api/worlds/${OWNED}/channel`, headers: auth, payload: { text: " " } });
    expect(empty.statusCode).toBe(400);

    const directed = await api.inject({
      method: "PUT", url: `/api/worlds/${OWNED}/director`, headers: auth,
      payload: { scenario: "Keep the garage safe.", heartbeatMinutes: 30, mode: "live", hours: { from: "08:00", to: "18:00" } },
    });
    expect(directed.statusCode).toBe(200);
    expect(setup.setDirector).toHaveBeenCalledWith(OWNED, {
      scenario: "Keep the garage safe.", heartbeatMinutes: 30, mode: "live", hours: { from: "08:00", to: "18:00" },
    });
    await api.close();
  });

  it("gives the Spend_Alarm warning only to the owner of a World that has an alarm", async () => {
    const warning = { tokens: 250_000, alarm: 200_000 };
    const get = async (spend: Parameters<typeof setupHarness>[1], id: string) => {
      const harness = setupHarness(undefined, spend);
      const view = (await harness.api.inject({ method: "GET", url: `/api/worlds/${id}`, headers: auth })).json();
      await harness.api.close();
      return { view, asked: harness.setup.spendWarning };
    };
    // The owner of a World with an alarm passed is warned, from the owner's own setup context.
    const warned = await get({ alarm: 200_000, warning }, OWNED);
    expect(warned.view.world.spendWarning).toEqual(warning);
    expect(warned.asked).toHaveBeenCalledWith(OWNED);
    // No alarm set: never asked, never warned, however much the repository would say.
    const none = await get({ alarm: null, warning }, OWNED);
    expect(none.view.world.spendWarning).toBeNull();
    expect(none.asked).not.toHaveBeenCalled();
    // Under the alarm today (the repository answers null): nothing to show.
    expect((await get({ alarm: 200_000, warning: null }, OWNED)).view.world.spendWarning).toBeNull();
    // A member who may not edit the setup is never asked and sees none.
    const viewer = await get({ alarm: 200_000, warning }, SHARED);
    expect(viewer.view.world.spendWarning).toBeNull();
    expect(viewer.asked).not.toHaveBeenCalled();
  });

  it("carries the Spend_Alarm and Talkativeness from the routes to the setup, and refuses what is not a number", async () => {
    const { api, setup } = setupHarness();
    const director = (payload: Record<string, unknown>) => api.inject({
      method: "PUT", url: `/api/worlds/${OWNED}/director`, headers: auth,
      payload: { scenario: "Rounds.", heartbeatMinutes: null, mode: "setup", ...payload },
    });
    await director({ spendAlarm: 200_000 });
    expect(setup.setDirector).toHaveBeenLastCalledWith(OWNED, expect.objectContaining({ spendAlarm: 200_000 }));
    await director({ spendAlarm: null });
    expect(setup.setDirector).toHaveBeenLastCalledWith(OWNED, expect.objectContaining({ spendAlarm: null }));
    await director({});
    expect(setup.setDirector.mock.lastCall![1]).not.toHaveProperty("spendAlarm");
    await director({ spendAlarm: "lots" });
    expect(Number.isNaN(setup.setDirector.mock.lastCall![1].spendAlarm)).toBe(true);

    const mate = { name: "Moulder", identitySummary: "A Roomba.", traits: [] };
    await api.inject({ method: "POST", url: `/api/worlds/${OWNED}/mates`, headers: auth, payload: { ...mate, talkativeness: 0.6 } });
    expect(setup.createMate).toHaveBeenLastCalledWith(OWNED, expect.objectContaining({ talkativeness: 0.6 }));
    await api.inject({ method: "PATCH", url: `/api/worlds/${OWNED}/mates/${"11111111-1111-4111-8111-111111111111"}`, headers: auth, payload: mate });
    expect(setup.updateMate.mock.lastCall![2]).not.toHaveProperty("talkativeness");
    await api.inject({ method: "PATCH", url: `/api/worlds/${OWNED}/mates/${"11111111-1111-4111-8111-111111111111"}`, headers: auth, payload: { ...mate, talkativeness: "chatty" } });
    expect(Number.isNaN(setup.updateMate.mock.lastCall![2].talkativeness)).toBe(true);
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

  it("passes a proposal's type and each capability's verbs to the directory, and gives no type as other", async () => {
    const { api, directory } = setupHarness();
    const capabilities = [{ name: "x.reading.level", kind: "read", summary: "A level.", verbs: ["measures"] }];
    const typed = await api.inject({
      method: "POST", url: "/api/registry/proposals", headers: auth,
      payload: { manufacturer: "Acme", model: "Gauge", type: "sensor", capabilities },
    });
    expect(typed.statusCode).toBe(201);
    expect(directory.proposeModel).toHaveBeenLastCalledWith("auth-user-1", expect.objectContaining({ type: "sensor", capabilities }));
    await api.inject({ method: "POST", url: "/api/registry/proposals", headers: auth, payload: { manufacturer: "Acme", model: "Plain", capabilities: [] } });
    expect(directory.proposeModel).toHaveBeenLastCalledWith("auth-user-1", expect.objectContaining({ type: "other" }));
    await api.close();
  });

  it("calls the ten-argument registry function with the type, and shows a refused type as a plain message", async () => {
    const calls: unknown[][] = [];
    const database = {
      query: async (sql: string, values: readonly unknown[]) => {
        calls.push([sql, ...values]);
        if (values[9] === "toaster") throw Object.assign(new Error("the type must be one of: sensor, camera"), { code: "23514" });
        return { rows: [{ id: "model-9" }] } as never;
      },
    };
    const proposal = {
      manufacturer: "Acme", model: "Gauge", category: "", type: "sensor", connectionType: null, connectionDetail: "",
      capabilities: [{ name: "x.reading.level", kind: "read" as const, summary: "A level.", verbs: ["measures"] }], notes: "", connections: [],
    };
    expect(await new PgWorldDirectory(database).proposeModel("auth-user-1", proposal)).toEqual({ id: "model-9" });
    expect(calls[0]![0]).toMatch(/propose_device_model\(\$1, \$2, \$3, \$4, \$5, \$6, \$7::jsonb, \$8, \$9::jsonb, \$10\)/u);
    expect(calls[0]!.slice(1)).toEqual(["auth-user-1", "Acme", "Gauge", "", null, "", JSON.stringify(proposal.capabilities), "", "[]", "sensor"]);
    const refused = new PgWorldDirectory(database).proposeModel("auth-user-1", { ...proposal, type: "toaster" });
    await expect(refused).rejects.toThrow("The type must be one of: sensor, camera");
    await expect(refused).rejects.toBeInstanceOf(UserWorldsError);
  });

  it("passes a Tuya Control's command, its sensitive mark and an Event's mark to the registry check", async () => {
    const { api, directory } = setupHarness();
    const capabilities = [
      { name: "tuya.action.unlock", kind: "physical_action", summary: "Unlock.", command: { code: "lock_motor_state", value: false }, sensitive: true },
      { name: "tuya.event.doorbell", kind: "read", summary: "Doorbell.", reports: "event" },
    ];
    const proposed = await api.inject({
      method: "POST", url: "/api/registry/proposals", headers: auth,
      payload: { manufacturer: "Acme", model: "Lock", connectionType: "local_bridge", capabilities },
    });
    expect(proposed.statusCode).toBe(201);
    expect(directory.proposeModel).toHaveBeenCalledWith("auth-user-1", expect.objectContaining({ capabilities }));
    await api.close();
  });

  it("lets members watch episodes and only owners or operators review or make them", async () => {
    const { api, contexts, episodeRepository, media, launcher } = setupHarness();
    const listed = await api.inject({ method: "GET", url: `/api/worlds/${OWNED}/episodes`, headers: auth });
    expect(listed.json().episodes[0]).toMatchObject({ id: "ep-1", status: "draft", hasVideo: true });
    expect(JSON.stringify(listed.json())).not.toContain("episode.mp4");

    const video = await api.inject({ method: "GET", url: `/api/worlds/${SHARED}/episodes/ep-1/video?download=1`, headers: auth });
    expect(video.json()).toEqual({ url: "https://signed.example/video", expiresInSeconds: 300 });
    expect(media.videoUrl).toHaveBeenCalledWith(expect.stringContaining("episode.mp4"), true);

    const viewerApprove = await api.inject({ method: "POST", url: `/api/worlds/${SHARED}/episodes/ep-1/approve`, headers: auth });
    expect(viewerApprove.statusCode).toBe(403);
    expect(episodeRepository.review).not.toHaveBeenCalled();

    const approved = await api.inject({ method: "POST", url: `/api/worlds/${OWNED}/episodes/ep-1/approve`, headers: auth });
    expect(approved.statusCode).toBe(200);
    expect(episodeRepository.review).toHaveBeenCalledWith(OWNED, "ep-1", "approved");
    expect(contexts.some((context) => context.operation === "episode_review")).toBe(true);

    const made = await api.inject({
      method: "POST", url: `/api/worlds/${OWNED}/episodes`, headers: auth, payload: { localDate: "2026-11-05" },
    });
    expect(made.statusCode).toBe(202);
    expect(launcher.start).toHaveBeenCalledWith({ organizationId: ORG, environmentId: OWNED, localDate: "2026-11-05" });
    await api.close();
  });

  it("designs a skin with a painted background that only the owner can save", async () => {
    const { api, setup, designTheme, paint, drafts, kept } = setupHarness();
    const design = async () => (await api.inject({
      method: "POST", url: `/api/worlds/${OWNED}/theme/design`, headers: auth, payload: { prompt: "Sunny balcony garden" },
    })).json().theme;
    const designed = await design();
    expect(designed.name).toBe("Terracotta Morning");
    expect(designed.colors.accent).toBe("#8a3a1a");
    expect(designTheme).toHaveBeenCalledWith({ prompt: "Sunny balcony garden", worldName: "Garage", worldDescription: "" });
    expect(paint).toHaveBeenCalledWith("A balcony garden at dawn");
    expect(designed.backdropUrl).toBe(`/api/worlds/${OWNED}/skin/${designed.backdrop.imageId}.jpg`);
    expect(drafts.size).toBe(1);
    expect(setup.setTheme).not.toHaveBeenCalled();

    // The picture is for signed-in members; the preview draft for the owner.
    expect((await api.inject({ method: "GET", url: designed.backdropUrl })).statusCode).toBe(401);
    const picture = await api.inject({ method: "GET", url: designed.backdropUrl, headers: auth });
    expect(picture.statusCode).toBe(200);
    expect(picture.headers["content-type"]).toBe("image/jpeg");
    expect(picture.headers["cache-control"]).toBe("private, max-age=86400");
    expect(picture.body).toBe("jpeg-bytes");
    expect((await api.inject({ method: "GET", url: `/api/worlds/${OWNED}/skin/..%2Fsecret.jpg`, headers: auth })).statusCode).toBe(404);

    const viewer = await api.inject({ method: "POST", url: `/api/worlds/${SHARED}/theme/design`, headers: auth, payload: { prompt: "x" } });
    expect(viewer.statusCode).toBe(403);

    const unsafe = await api.inject({
      method: "PUT", url: `/api/worlds/${OWNED}/theme`, headers: auth,
      payload: { theme: { ...THEME, headingFont: "x\"); background: url(javascript:alert(1)" } },
    });
    expect(unsafe.statusCode).toBe(400);
    const borrowed = await api.inject({
      method: "PUT", url: `/api/worlds/${OWNED}/theme`, headers: auth,
      payload: { theme: { ...THEME, backdrop: { imageId: "0b5a8c1e-2d3f-4a6b-9c8d-7e6f5a4b3c2d" } } },
    });
    expect(borrowed.statusCode).toBe(400);
    expect(setup.setTheme).not.toHaveBeenCalled();

    // Saving keeps the draft with the world's media.
    const save = (theme: unknown) => api.inject({
      method: "PUT", url: `/api/worlds/${OWNED}/theme`, headers: auth, payload: { theme, prompt: "Sunny balcony garden" },
    });
    expect((await save(designed)).statusCode).toBe(200);
    const storedTheme = { ...designed };
    delete storedTheme.backdropUrl;
    expect(setup.setTheme).toHaveBeenCalledWith(OWNED, storedTheme, "Sunny balcony garden");
    expect(drafts.size).toBe(0);
    expect([...kept.keys()]).toEqual([`${ORG}/${OWNED}/${designed.backdrop.imageId}`]);

    // A new design that is saved replaces the old picture; one left unsaved stays a draft.
    const second = await design();
    await design();
    expect((await save(second)).statusCode).toBe(200);
    expect([...kept.keys()]).toEqual([`${ORG}/${OWNED}/${second.backdrop.imageId}`]);
    expect(drafts.size).toBe(1);

    const reset = await api.inject({ method: "DELETE", url: `/api/worlds/${OWNED}/theme`, headers: auth });
    expect(reset.statusCode).toBe(200);
    expect(setup.setTheme).toHaveBeenLastCalledWith(OWNED, null, null);
    expect(kept.size).toBe(0);
    await api.close();
  });

  it("keeps the palette and fonts when the picture can't be painted", async () => {
    const { api, paint } = setupHarness();
    paint.mockRejectedValueOnce(new WorldThemeError("The image designer wouldn't paint that one. Try describing the scene differently."));
    const preview = await api.inject({
      method: "POST", url: `/api/worlds/${OWNED}/theme/design`, headers: auth, payload: { prompt: "Sunny balcony garden" },
    });
    expect(preview.statusCode).toBe(200);
    expect(preview.json().theme.backdrop).toBeNull();
    expect(preview.json().notice).toContain("wouldn't paint");
    await api.close();
  });
});
