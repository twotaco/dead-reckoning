import { createHash } from "node:crypto";

import type { TenantRepositories, TenantTransactionRunner } from "@dead-reckoning/postgres";
import { describe, expect, it, vi } from "vitest";

import { createApi } from "./app.js";
import { channelEntry, entryMedia } from "./animates-world.js";
import { ControllerService } from "./controllers.js";
import { GatewayService } from "./gateways.js";
import { LocalMissionControlService } from "./mission-control.js";
import { UserWorldsService, type SessionVerifier, type WorldDirectory } from "./user-worlds.js";
import type { MemberWorld } from "./user-worlds.js";

// IDs shared across tests.
const ORG = "6f1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const ENV = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4e";
const DEVICE = "3a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c41";
const PRINCIPAL = "4a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c43";
const OBS_ID = "5a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c44";
const CLIP_ID = "6a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c45";
const TOKEN = "t".repeat(43);

function gatewayHarness(options: { assigned?: boolean; obsExists?: boolean } = {}) {
  const assigned = options.assigned ?? true;
  const obsExists = options.obsExists ?? true;
  const database = {
    query: vi.fn(async (sql: string, values: readonly unknown[]) => {
      if (sql.includes("app.touch_gateway"))
        return { rows: [{ seen: values[0] instanceof Buffer && values[0].equals(createHash("sha256").update(TOKEN).digest()) }] };
      if (sql.includes("app.record_gateway_online")) return { rows: [] };
      if (sql.includes("app.list_gateway_devices")) return {
        rows: assigned ? [{
          provider_id: DEVICE, device_name: "Test cam", model_slug: null,
          way: { features: {}, defaults: {} },
          protocol: { slug: "rtsp-onvif", version: 2, features: {}, connectionFields: {}, settings: {} },
        }] : [],
      };
      if (sql.includes("app.resolve_gateway_device")) {
        return {
          rows: assigned ? [{ principal_id: PRINCIPAL, organization_id: ORG, environment_id: ENV, provider_id: DEVICE }] : [],
        };
      }
      throw new Error(`unexpected query: ${sql}`);
    }),
  };
  const controllers: Partial<ControllerService> = {
    addClipFor: vi.fn(async () => "clip-media-1"),
    // Read under the Gateway's own context, never by the service's own role (where row security hides it).
    observationArrival: vi.fn(async () => (obsExists ? new Date("2026-11-26T10:00:00.000Z") : null)),
  };
  const gateways = new GatewayService(database as never, controllers as unknown as ControllerService);
  return { database, controllers, gateways };
}

describe("a camera's clip settings in the Gateway's device list (Requirements 7.6, 7.7)", () => {
  it("gives a registry entry's own text default for a path setting, and its numbers for the rest", async () => {
    const settings = {
      clipStreamPath: { unit: "path", default: "stream2" },
      clipSeconds: { unit: "seconds", min: 10, max: 300, default: 10 },
      clipMegabytesPerDay: { unit: "megabytes", min: 0, max: 2000, default: 200 },
    };
    const { gateways, database } = gatewayHarness();
    database.query.mockImplementation((async (sql: string) => {
      if (sql.includes("app.touch_gateway")) return { rows: [{ seen: true }] };
      if (sql.includes("app.record_gateway_online")) return { rows: [] };
      if (sql.includes("app.list_gateway_devices")) return { rows: [{
        provider_id: DEVICE, device_name: "Test cam", model_slug: null,
        way: { features: {}, defaults: { clipStreamPath: "stream1", clipSeconds: 20 } },
        protocol: { slug: "rtsp-onvif", version: 2, features: {}, connectionFields: {}, settings },
      }] };
      return { rows: [] };
    }) as never);
    const [device] = await gateways.devices(TOKEN);
    expect(device!.settings).toMatchObject({
      clipStreamPath: { unit: "path", default: "stream1" }, clipSeconds: { default: 20 }, clipMegabytesPerDay: { default: 200 },
    });
  });
});

describe("GatewayService.addClip", () => {
  it("authenticates the device and delegates to addClipFor", async () => {
    const { gateways, controllers } = gatewayHarness();
    const mediaId = await gateways.addClip(TOKEN, DEVICE, undefined, undefined, new Uint8Array(200));
    expect(mediaId).toBe("clip-media-1");
    expect(vi.mocked(controllers.addClipFor!).mock.calls[0]?.[0].context).toMatchObject({
      operation: "media_upload", deviceId: DEVICE,
    });
  });

  it("passes observationId to addClipFor when provided and observation belongs to the device", async () => {
    const { gateways, controllers } = gatewayHarness();
    await gateways.addClip(TOKEN, DEVICE, OBS_ID, undefined, new Uint8Array(200));
    expect(vi.mocked(controllers.addClipFor!).mock.calls[0]?.[2]).toBe(OBS_ID);
  });

  it("dates the clip from its detection plus the delay the Gateway measured, not from the upload (Requirement 1.9)", async () => {
    const { gateways, controllers } = gatewayHarness();
    await gateways.addClip(TOKEN, DEVICE, OBS_ID, 2.5, new Uint8Array(200));
    const call = vi.mocked(controllers.addClipFor!).mock.calls[0]!;
    expect(call[3]).toBe(2.5);
    expect((call[4] as Date).toISOString()).toBe("2026-11-26T10:00:02.500Z");
  });

  it("dates it by Animates' clock: the Observation's arrival less the time it took to arrive, plus the delay", async () => {
    const { gateways, controllers } = gatewayHarness();
    // Detected, sent 1.5 s later (the still and the request), and the first frame came 3.25 s after the detection.
    await gateways.addClip(TOKEN, DEVICE, OBS_ID, 3.25, new Uint8Array(200), 1.5);
    expect((vi.mocked(controllers.addClipFor!).mock.calls[0]![4] as Date).toISOString()).toBe("2026-11-26T10:00:01.750Z");
    // A send delay that is not a number of seconds within the outbox's six hours is left out.
    const late = gatewayHarness();
    await late.gateways.addClip(TOKEN, DEVICE, OBS_ID, 2, new Uint8Array(200), 7 * 3_600);
    expect((vi.mocked(late.controllers.addClipFor!).mock.calls[0]![4] as Date).toISOString()).toBe("2026-11-26T10:00:02.000Z");
  });

  it("drops a delay that is not a number of seconds from 0 to an hour", async () => {
    for (const offset of [Number.NaN, -1, 7_200]) {
      const { gateways, controllers } = gatewayHarness();
      await gateways.addClip(TOKEN, DEVICE, OBS_ID, offset, new Uint8Array(200));
      expect(vi.mocked(controllers.addClipFor!).mock.calls[0]?.[3]).toBeUndefined();
    }
  });

  it("refuses with forbidden (403) when the observation does not belong to this device (Requirement 2.3)", async () => {
    const { gateways, controllers } = gatewayHarness({ obsExists: false });
    await expect(gateways.addClip(TOKEN, DEVICE, OBS_ID, undefined, new Uint8Array(200))).rejects.toMatchObject({
      code: "forbidden",
    });
    expect(controllers.addClipFor).not.toHaveBeenCalled();
  });

  it("refuses a malformed observationId", async () => {
    const { gateways, controllers } = gatewayHarness();
    await expect(gateways.addClip(TOKEN, DEVICE, "not-a-uuid", undefined, new Uint8Array(200))).rejects.toMatchObject({
      code: "invalid_input",
    });
    expect(controllers.addClipFor).not.toHaveBeenCalled();
  });

  it("refuses an unassigned device", async () => {
    const { gateways, controllers } = gatewayHarness({ assigned: false });
    await expect(gateways.addClip(TOKEN, DEVICE, undefined, undefined, new Uint8Array(200))).rejects.toMatchObject({
      code: "unauthenticated",
    });
    expect(controllers.addClipFor).not.toHaveBeenCalled();
  });
});

describe("clip routes (Requirement 4)", () => {
  const signedUrl = "https://s3.example.com/signed";

  function worldApi(options: { member?: boolean; clip?: boolean } = {}) {
    const { member = true, clip = true } = options;
    const verifier: SessionVerifier = { verify: async (token) => ({ subject: `user-${token}` }) };
    const world: MemberWorld = {
      environmentId: ENV,
      organizationId: ORG,
      name: "Test world",
      slug: "test-world",
      userId: "user-id-1",
      role: "observer",
      experience: "dead_reckoning",
      timeZone: "UTC",
      description: null,
      personal: false,
    };
    const directory: WorldDirectory = {
      listWorlds: vi.fn(async () => member ? [world] : []),
      createWorld: vi.fn(async () => ({ environmentId: ENV })),
    };
    const signedLink = vi.fn(async () => signedUrl);
    const clipRead = vi.fn(async () => clip ? { objectKey: `org/${ORG}/env/${ENV}/clips/${CLIP_ID}.mp4`, startsAfterSeconds: 2.1 } : null);
    const deviceClips = vi.fn(async () => [{
      id: CLIP_ID, observationId: OBS_ID, at: "2026-11-26T10:00:00.000Z", summary: "Motion on the porch.", stillId: "still-1", startsAfterSeconds: 1.8,
    }]);
    const runner: TenantTransactionRunner<TenantRepositories> = {
      run: vi.fn(async (_ctx, fn) => fn({ channel: { clip: clipRead, deviceClips } as never } as TenantRepositories)),
    };
    const users = new UserWorldsService(verifier, directory, runner, {
      media: { signedLink, videoUrl: vi.fn(async () => signedUrl) } as never,
    });
    const api = createApi({ missionControl: new LocalMissionControlService(), users });
    return { api, signedLink, clipRead, deviceClips };
  }

  it("gives any member a five-minute signed link, with the seconds before the first frame", async () => {
    const { api, signedLink, clipRead } = worldApi();
    const response = await api.inject({
      method: "GET", url: `/api/worlds/${ENV}/clips/${CLIP_ID}`, headers: { authorization: "Bearer member-token" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ url: signedUrl, expiresInSeconds: 300, startsAfterSeconds: 2.1 });
    expect(clipRead).toHaveBeenCalledWith(ENV, CLIP_ID);
    expect(signedLink).toHaveBeenCalledWith(`org/${ORG}/env/${ENV}/clips/${CLIP_ID}.mp4`, 300, "video/mp4");
    await api.close();
  });

  it("tells anyone who is not a member the World isn't found (404), as every member route does, and a request without a session 401", async () => {
    const { api, clipRead } = worldApi({ member: false });
    const stranger = await api.inject({
      method: "GET", url: `/api/worlds/${ENV}/clips/${CLIP_ID}`, headers: { authorization: "Bearer stranger-token" },
    });
    expect(stranger.statusCode).toBe(404);
    expect(stranger.json()).toMatchObject({ message: "World not found." });
    expect((await api.inject({ method: "GET", url: `/api/worlds/${ENV}/clips/${CLIP_ID}` })).statusCode).toBe(401);
    expect(clipRead).not.toHaveBeenCalled();
    await api.close();
  });

  it("answers 404 for a clip that is not available in that World", async () => {
    const { api } = worldApi({ clip: false });
    const response = await api.inject({
      method: "GET", url: `/api/worlds/${ENV}/clips/${CLIP_ID}`, headers: { authorization: "Bearer member-token" },
    });
    expect(response.statusCode).toBe(404);
    await api.close();
  });

  it("serves no clip to a visitor who is not signed in: there is no public clip route", async () => {
    const { api } = worldApi();
    expect((await api.inject({ method: "GET", url: `/api/world/clips/${CLIP_ID}` })).statusCode).toBe(404);
    await api.close();
  });

  it("lists a device's clips for its page, each with its still and the route that plays it (Requirement 4.3)", async () => {
    const { api, deviceClips } = worldApi();
    const response = await api.inject({
      method: "GET", url: `/api/worlds/${ENV}/devices/${DEVICE}/clips`, headers: { authorization: "Bearer member-token" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ clips: [{
      id: CLIP_ID, observationId: OBS_ID, at: "2026-11-26T10:00:00.000Z", summary: "Motion on the porch.",
      pictureUrl: `/api/worlds/${ENV}/stills/still-1.jpg`, clipUrl: `/api/worlds/${ENV}/clips/${CLIP_ID}`, startsAfterSeconds: 1.8,
    }] });
    expect(deviceClips).toHaveBeenCalledWith(ENV, DEVICE, 10);
    const stranger = worldApi({ member: false });
    expect((await stranger.api.inject({
      method: "GET", url: `/api/worlds/${ENV}/devices/${DEVICE}/clips`, headers: { authorization: "Bearer stranger-token" },
    })).statusCode).toBe(404);
    await api.close();
    await stranger.api.close();
  });
});

describe("channelEntry with clips (Requirements 4.4, 5.1, 5.2)", () => {
  const mateNames = new Map<string, string>();
  const stillPath = (id: string) => `/api/worlds/${ENV}/stills/${id}.jpg`;
  const clips = { ids: new Set(["clip-1"]), path: (id: string) => `/api/worlds/${ENV}/clips/${id}` };

  const baseMessage = {
    id: "msg-1", sequence: 1, senderKind: "mate" as const, senderMateId: "mate-1", senderLabel: "Porch", requestId: null,
    addresseeMateIds: [], wakeReason: "member" as const, body: "Here is what the porch saw.",
    observationIds: [], mediaIds: [], createdAt: "2026-11-26T10:00:00Z",
  };

  it("has no clip for a line without media, or with only a still", () => {
    expect(channelEntry({ ...baseMessage, mediaIds: [] }, mateNames, stillPath, clips).clipUrl).toBeNull();
    const still = channelEntry({ ...baseMessage, mediaIds: ["still-1"] }, mateNames, stillPath, clips);
    expect(still.clipUrl).toBeNull();
    expect(still.pictureUrl).toBe(stillPath("still-1"));
  });

  it("plays a clip the line carries, in the picture's place, and never shows the clip as a picture", () => {
    const both = channelEntry({ ...baseMessage, mediaIds: ["still-1", "clip-1"] }, mateNames, stillPath, clips);
    expect(both).toMatchObject({ pictureUrl: stillPath("still-1"), clipUrl: `/api/worlds/${ENV}/clips/clip-1`, showedPicture: true });
    const clipOnly = channelEntry({ ...baseMessage, mediaIds: ["clip-1"] }, mateNames, stillPath, clips);
    expect(clipOnly).toMatchObject({ pictureUrl: null, clipUrl: `/api/worlds/${ENV}/clips/clip-1` });
  });

  it("gives no clip without knowing which media are clips, as for a visitor", () => {
    expect(channelEntry({ ...baseMessage, mediaIds: ["still-1", "clip-1"] }, mateNames, stillPath).clipUrl).toBeNull();
  });

  it("finds clips the same way in entryMedia", () => {
    expect(entryMedia(["clip-1", "still-1"], stillPath, clips)).toEqual({ pictureUrl: stillPath("still-1"), clipUrl: `/api/worlds/${ENV}/clips/clip-1` });
  });
});

describe("a detection's clip follows the line its Mate said about it (Requirement 5.5)", () => {
  const mateNames = new Map<string, string>();
  const stillPath = (id: string) => `/api/worlds/${ENV}/stills/${id}.jpg`;
  const clipPath = (id: string) => `/api/worlds/${ENV}/clips/${id}`;
  const clips = { ids: new Set(["clip-1"]), path: clipPath,
    ofDetection: new Map([["detection-1", { clipId: "clip-9", mateId: "mate-1" }], ["detection-2", { clipId: "clip-8", mateId: null }]]) };
  const line = {
    id: "msg-1", sequence: 1, senderKind: "mate" as const, senderMateId: "mate-1", senderLabel: "Porch", requestId: null,
    addresseeMateIds: [], wakeReason: "trigger" as const, body: "Something crossed the deck.",
    observationIds: ["detection-1"], mediaIds: ["still-1"], createdAt: "2026-11-29T04:56:14Z",
  };

  it("plays the clip of a detection the camera's own Mate cites, beside the still it showed", () => {
    expect(channelEntry(line, mateNames, stillPath, clips)).toMatchObject({ pictureUrl: stillPath("still-1"), clipUrl: clipPath("clip-9") });
    expect(channelEntry({ ...line, mediaIds: [] }, mateNames, stillPath, clips)).toMatchObject({ pictureUrl: null, clipUrl: clipPath("clip-9") });
  });

  it("keeps the clip a Mate attached itself", () => {
    expect(channelEntry({ ...line, mediaIds: ["still-1", "clip-1"] }, mateNames, stillPath, clips).clipUrl).toBe(clipPath("clip-1"));
  });

  it("plays it on no other Mate's line, no member's, no Card, and not for a Body no Mate has", () => {
    expect(channelEntry({ ...line, senderMateId: "mate-2" }, mateNames, stillPath, clips).clipUrl).toBeNull();
    expect(channelEntry({ ...line, senderKind: "member", senderMateId: null }, mateNames, stillPath, clips).clipUrl).toBeNull();
    expect(channelEntry({ ...line, senderKind: "card", senderMateId: null }, mateNames, stillPath, clips).clipUrl).toBeNull();
    expect(channelEntry({ ...line, observationIds: ["detection-2"] }, mateNames, stillPath, clips).clipUrl).toBeNull();
    expect(channelEntry({ ...line, observationIds: ["detection-3"] }, mateNames, stillPath, clips).clipUrl).toBeNull();
  });

  it("plays none without the members' clip lookup, as for a visitor", () => {
    expect(channelEntry(line, mateNames, stillPath).clipUrl).toBeNull();
  });

  it("finds it the same way in entryMedia", () => {
    expect(entryMedia(["still-1"], stillPath, clips, line)).toEqual({ pictureUrl: stillPath("still-1"), clipUrl: clipPath("clip-9") });
    expect(entryMedia(["still-1"], stillPath, clips)).toEqual({ pictureUrl: stillPath("still-1"), clipUrl: null });
  });
});

describe("ControllerService.addClipFor stores a clip as video (Requirement 3.3)", () => {
  it("puts the clip under its server-made key as video/mp4 and registers it with its Observation", async () => {
    const put = vi.fn(async () => undefined);
    const registerClip = vi.fn(async () => undefined);
    const runner = { run: vi.fn(async (_ctx: unknown, fn: (r: unknown) => unknown) => fn({ controller: { registerClip } })) };
    const service = new ControllerService({} as never, runner as never, { put });
    const scope = { context: { organizationId: ORG, environmentIds: [ENV] } } as never;
    const mediaId = await service.addClipFor(scope, new Uint8Array([1, 2, 3]), OBS_ID, 2, new Date("2026-11-26T10:00:02.000Z"));
    expect(put).toHaveBeenCalledWith(`org/${ORG}/env/${ENV}/clips/${mediaId}.mp4`, new Uint8Array([1, 2, 3]), "video/mp4");
    expect(registerClip).toHaveBeenCalledWith(expect.objectContaining({ mediaId, observationId: OBS_ID, capturedOffsetSeconds: 2, byteSize: 3 }));
  });
});
