import { createHash } from "node:crypto";

import type { TenantRepositories, TenantTransactionRunner } from "@dead-reckoning/postgres";
import { describe, expect, it, vi } from "vitest";

import { createApi } from "./app.js";
import { channelEntry } from "./animates-world.js";
import type { ControllerService } from "./controllers.js";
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
      if (sql.includes("app.observation")) return { rows: obsExists ? [{ id: OBS_ID }] : [] };
      throw new Error(`unexpected query: ${sql}`);
    }),
  };
  const controllers: Partial<ControllerService> = {
    addClipFor: vi.fn(async () => "clip-media-1"),
  };
  const gateways = new GatewayService(database as never, controllers as unknown as ControllerService);
  return { database, controllers, gateways };
}

describe("GatewayService.addClip", () => {
  it("authenticates the device and delegates to addClipFor", async () => {
    const { gateways, controllers } = gatewayHarness();
    const mediaId = await gateways.addClip(TOKEN, DEVICE, undefined, new Uint8Array(200));
    expect(mediaId).toBe("clip-media-1");
    expect(vi.mocked(controllers.addClipFor!).mock.calls[0]?.[0].context).toMatchObject({
      operation: "media_upload", deviceId: DEVICE,
    });
  });

  it("passes observationId to addClipFor when provided and observation belongs to the device", async () => {
    const { gateways, controllers } = gatewayHarness();
    await gateways.addClip(TOKEN, DEVICE, OBS_ID, new Uint8Array(200));
    expect(vi.mocked(controllers.addClipFor!).mock.calls[0]?.[2]).toBe(OBS_ID);
  });

  it("refuses when the observation does not belong to this device", async () => {
    const { gateways, controllers } = gatewayHarness({ obsExists: false });
    await expect(gateways.addClip(TOKEN, DEVICE, OBS_ID, new Uint8Array(200))).rejects.toMatchObject({
      code: "invalid_input",
    });
    expect(controllers.addClipFor).not.toHaveBeenCalled();
  });

  it("refuses a malformed observationId", async () => {
    const { gateways, controllers } = gatewayHarness();
    await expect(gateways.addClip(TOKEN, DEVICE, "not-a-uuid", new Uint8Array(200))).rejects.toMatchObject({
      code: "invalid_input",
    });
    expect(controllers.addClipFor).not.toHaveBeenCalled();
  });

  it("refuses an unassigned device", async () => {
    const { gateways, controllers } = gatewayHarness({ assigned: false });
    await expect(gateways.addClip(TOKEN, DEVICE, undefined, new Uint8Array(200))).rejects.toMatchObject({
      code: "unauthenticated",
    });
    expect(controllers.addClipFor).not.toHaveBeenCalled();
  });
});

describe("clip routes", () => {
  const signedUrl = "https://s3.example.com/signed";
  const expiresInSeconds = 300;

  function worldApi(options: { clipVideo?: ((id: string) => Promise<{ url: string; expiresInSeconds: number }>) | undefined; member?: boolean } = {}) {
    const { clipVideo, member = true } = options;
    const verifier: SessionVerifier = { verify: async (token) => ({ subject: `user-${token}` }) };
    const world: MemberWorld = {
      environmentId: ENV,
      organizationId: ORG,
      name: "Test world",
      slug: "test-world",
      userId: "user-id-1",
      role: member ? "administrator" : undefined as never,
      experience: "dead_reckoning",
      timeZone: "UTC",
      description: null,
      personal: false,
    };
    const directory: WorldDirectory = {
      listWorlds: vi.fn(async () => member ? [world] : []),
      createWorld: vi.fn(async () => ({ environmentId: ENV })),
    };
    const signedLinkMock = vi.fn(async () => signedUrl);
    const runner: TenantTransactionRunner<TenantRepositories> = {
      run: vi.fn(async (_ctx, fn) => fn({
        channel: {
          clipKey: vi.fn(async () => member ? `org/${ORG}/env/${ENV}/clips/${CLIP_ID}.mp4` : null),
        } as never,
      } as TenantRepositories)),
    };
    const users = new UserWorldsService(verifier, directory, runner, {
      media: { signedLink: signedLinkMock, videoUrl: vi.fn(async () => signedUrl) } as never,
    });
    const worldService = clipVideo !== undefined ? { clipVideo } : undefined;
    const api = createApi({ missionControl: new LocalMissionControlService(), users, world: worldService as never });
    return api;
  }

  it("member clip play returns a signed URL with expiry", async () => {
    const api = worldApi({
      clipVideo: async () => ({ url: signedUrl, expiresInSeconds }),
    });
    const response = await api.inject({
      method: "GET", url: `/api/worlds/${ENV}/clips/${CLIP_ID}`,
      headers: { authorization: "Bearer member-token" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ url: signedUrl, expiresInSeconds });
  });

  it("world clip route returns 404 when world service does not define clipVideo", async () => {
    const api = worldApi({ clipVideo: undefined });
    const response = await api.inject({
      method: "GET", url: `/api/world/clips/${CLIP_ID}`,
    });
    expect(response.statusCode).toBe(404);
  });

  it("world clip route uses the agent-authenticated clipVideo handler", async () => {
    const api = worldApi({ clipVideo: async (id) => ({ url: `${signedUrl}/${id}`, expiresInSeconds }) });
    const response = await api.inject({ method: "GET", url: `/api/world/clips/${CLIP_ID}` });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ url: `${signedUrl}/${CLIP_ID}` });
  });

  it("world clip route returns 404 when clipVideo throws", async () => {
    const api = worldApi({
      clipVideo: async () => { throw new Error("not found"); },
    });
    const response = await api.inject({ method: "GET", url: `/api/world/clips/${CLIP_ID}` });
    expect(response.statusCode).toBe(404);
  });
});

describe("channelEntry", () => {
  const mateNames = new Map<string, string>();
  const stillPath = (id: string) => `/api/worlds/${ENV}/stills/${id}.jpg`;

  const baseMessage = {
    id: "msg-1", sequence: 1, senderKind: "card" as const, senderMateId: null, senderLabel: "Porch cam",
    addresseeMateIds: [], wakeReason: "trigger" as const, body: "Motion in the porch.",
    observationIds: [], mediaIds: [], createdAt: "2026-11-26T10:00:00Z",
  };

  it("returns clipUrl: null when mediaIds is empty", () => {
    const entry = channelEntry({ ...baseMessage, mediaIds: [] }, mateNames, stillPath);
    expect(entry.clipUrl).toBeNull();
  });

  it("returns clipUrl: null when mediaIds has only stills (Group 1 — lookup added in Group 2)", () => {
    const entry = channelEntry({ ...baseMessage, mediaIds: ["media-id-1"] }, mateNames, stillPath);
    expect(entry.clipUrl).toBeNull();
  });
});
