import type { TenantRepositories, TenantTransactionRunner, VerifiedPrincipalContext, WorkspaceSnapshot } from "@dead-reckoning/postgres";
import { describe, expect, it } from "vitest";

import { createApi } from "./app.js";
import { deviceActionView, PgWorldService, projectWorld, proposalView, publicViewerFromEnvironment } from "./animates-world.js";
import { publicImagePath } from "./skin-images.js";
import { LocalMissionControlService } from "./mission-control.js";

const ORG = "70adca9e-1562-4f58-bc85-d810278f33c1";
const ENV = "f6f357b8-490c-437a-83ea-f0fb88a421de";
const VIEWER = "b1e5c0de-7a11-4c3e-9f00-5e0a1d2c3b4a";

const snapshot: WorkspaceSnapshot = {
  environment: { id: ENV, slug: "second-workspace", name: "Second workspace", description: "A garage with a 3D printer.", experience: "dead_reckoning", timeZone: "Asia/Tokyo", theme: null, themePrompt: null, scenario: "", heartbeatMinutes: null, mode: "setup", hours: null,
    // Choose when the Channel is public, Requirement 1.3: a World made before it starts private; this one is public from its creation.
    createdAt: "2026-11-01T00:00:00.000Z", channelPublicFrom: "2026-11-01T00:00:00.000Z" },
  mates: [
    { id: "m1", name: "Moulder", identitySummary: "Suspicious explorer.", traits: ["imaginative"], bodyProviderId: "p-cam" },
    { id: "m2", name: "Scullery", identitySummary: "Forensic skeptic.", traits: ["skeptical"], bodyProviderId: null },
  ],
  devices: [
    {
      providerId: "p-cam", alias: "Garage cam", placement: "Over the bench", status: "active", paused: false, modelId: "model-cam",
      partModelIds: ["model-pi"],
      controller: { board: "Raspberry Pi Zero W Rev 1.1", host: "moulder", login: "rwillson", lastSeenAt: "2026-11-06T05:00:00.000Z" },
      heldController: null,
      found: {
        reportedAt: "2026-11-06T05:00:00.000Z",
        confirmedAt: null,
        inventory: {
          board: "Raspberry Pi Zero W Rev 1.1",
          parts: [
            { model: "tplink-tapo-c520ws", candidates: [], via: "camera", description: "Camera ov5647",
              checks: [{ capability: "rtsp.frame-observation", ok: true, result: "Took a 640×480 still." }] },
            { model: null, candidates: ["tuya-temperature-humidity", "not-in-registry"], via: "i2c", description: "I²C device at 0x76", checks: [] },
          ],
        },
      },
    },
    {
      providerId: "p-sensor", alias: "Bench sensor", placement: null, status: "inactive", paused: false, modelId: "model-sensor",
      partModelIds: [], controller: null, heldController: null, found: null,
    },
  ],
  capabilities: [
    { providerId: "p-cam", name: "rtsp.frame-observation", kind: "read", status: "available", observedResult: "Two frames captured." },
    { providerId: "p-cam", name: "onvif.ptz-control", kind: "physical_action", status: "unverified", observedResult: null },
    { providerId: "p-sensor", name: "tuya.reading.temperature", kind: "read", status: "unverified", observedResult: null },
  ],
  channel: [
    {
      id: "c1", sequence: 1, senderKind: "mate", senderMateId: "m2", senderLabel: "Scullery", addresseeMateIds: ["m1"],
      wakeReason: "director", body: "Moulder, that is a deer.", observationIds: [], mediaIds: [], createdAt: "2026-11-06T05:02:00.000Z",
    },
    {
      id: "c2", sequence: 2, senderKind: "card", senderMateId: null, senderLabel: "Bench sensor", addresseeMateIds: [],
      wakeReason: "trigger", body: "Humidity 86%. 86 is above 80.", observationIds: ["o1"], mediaIds: [], createdAt: "2026-11-06T05:03:00.000Z",
    },
  ],
  deviceReports: [{ providerId: "p-cam", lastReportedAt: "2026-11-06T05:00:00.000Z" }],
  timeline: [
    {
      kind: "turn", id: "t1", at: "2026-11-06T05:01:00.000Z", inputKind: "genuine_physical",
      record: {
        observation: { summary: "Motion on the deck.", provider: { displayAlias: "Garage cam" } },
        interpretations: [
          { mateId: "m1", content: [{ text: "Something is out there." }] },
          { mateId: "m2", content: [{ text: "Probably a branch." }] },
        ],
      },
    },
    { kind: "turn", id: "t0", at: "2026-11-06T04:00:00.000Z", inputKind: "manual", record: { observation: { summary: "Typed note." }, interpretations: [] } },
    { kind: "turn", id: "bad", at: "2026-11-06T03:00:00.000Z", inputKind: "manual", record: null },
  ],
  registry: [
    {
      id: "model-cam", slug: "tplink-tapo-c520ws", manufacturer: "TP-Link", model: "Tapo C520WS", category: "Camera",
      connectionType: "local_bridge", connectionDetail: "RTSP through the bridge.", notes: null,
      connections: [{ via: "wifi", protocol: "rtsp-onvif", summary: "Over Wi-Fi, through the World's gateway." }],
      origin: "curated", provenCapabilities: 1,
      capabilities: [
        { name: "rtsp.frame-observation", kind: "read", summary: "Capture a still frame." },
        { name: "onvif.ptz-control", kind: "physical_action", summary: "Pan and tilt." },
      ],
    },
    {
      id: "model-sensor", slug: "tuya-temperature-humidity", manufacturer: "Tuya", model: "Climate sensor", category: null,
      connectionType: "vendor_cloud", connectionDetail: null, notes: null, connections: [],
      origin: "proposed", provenCapabilities: 0,
      capabilities: [{ name: "tuya.reading.temperature", kind: "read", summary: "Temperature reading." }],
    },
  ],
};

describe("projectWorld", () => {
  it("presents whatever workspace the data describes", () => {
    const world = projectWorld(snapshot, publicImagePath);
    expect(world.smallWorld.name).toBe("Second workspace");
    expect(world.worldId).toBe(ENV);
    expect(world.worldSlug).toBe("second-workspace");
    expect(world.smallWorld.devices.map((device) => device.alias)).toEqual(["Garage cam", "Bench sensor"]);
    expect(world.worlds.find((item) => item.featured)).toMatchObject({ name: "Dead Reckoning", route: "/world" });
    expect(world.registry.map((model) => [model.origin, model.provenCapabilities])).toEqual([["curated", 1], ["proposed", 0]]);
  });

  it("carries each model's type and each capability's verbs into the registry view", () => {
    const typed: WorkspaceSnapshot = {
      ...snapshot,
      registry: [{
        ...snapshot.registry[0]!, type: "camera",
        capabilities: [
          { name: "rtsp.frame-observation", kind: "read", summary: "Capture a still frame.", verbs: ["sees"] },
          { name: "tuya.reading.battery", kind: "read", summary: "Battery.", verbs: [] },
          { name: "onvif.ptz-control", kind: "physical_action", summary: "Pan and tilt." },
        ],
      }],
    };
    const [camera] = projectWorld(typed, publicImagePath).registry;
    expect(camera?.type).toBe("camera");
    expect(camera?.capabilities.map((capability) => capability.verbs)).toEqual([["sees"], [], undefined]);
  });

  it("uses stored capability status, and marks inactive devices not connected", () => {
    const [camera, sensor] = projectWorld(snapshot, publicImagePath).smallWorld.devices;
    expect(camera?.capabilities.find((c) => c.name === "rtsp.frame-observation")).toMatchObject({
      status: "available", kind: "sense", summary: "Capture a still frame.", detail: "Two frames captured.",
    });
    expect(camera?.capabilities.find((c) => c.name === "onvif.ptz-control")?.kind).toBe("action");
    expect(sensor?.capabilities[0]?.status).toBe("not_connected");
  });

  it("shows the Channel with who spoke, who they addressed, and device cards", () => {
    const { channel } = projectWorld(snapshot, publicImagePath).smallWorld;
    expect(channel).toEqual([
      // People in the Channel (task 2.4): each line also carries its sequence, and who sent it on a member's line.
      { id: "c1", sequence: 1, at: "2026-11-06T05:02:00.000Z", kind: "mate", speaker: "Scullery", mateId: "m2", senderUserId: null,
        text: "Moulder, that is a deer.", addressedTo: ["Moulder"], wake: "director", showedPicture: false, pictureUrl: null, clipUrl: null },
      { id: "c2", sequence: 2, at: "2026-11-06T05:03:00.000Z", kind: "card", speaker: "Bench sensor", mateId: null, senderUserId: null,
        text: "Humidity 86%. 86 is above 80.", addressedTo: [], wake: "trigger", showedPicture: false, pictureUrl: null, clipUrl: null },
    ]);
  });

  it("shows each Mate's Body and which devices are Shared Tools", () => {
    const { mates, devices } = projectWorld(snapshot, publicImagePath).smallWorld;
    expect(mates[0]).toMatchObject({ name: "Moulder", bodyDeviceId: "p-cam" });
    expect(mates[1]).toMatchObject({ name: "Scullery", bodyDeviceId: null });
    expect(devices.find((device) => device.id === "p-cam")?.mateId).toBe("m1");
    expect(devices.find((device) => device.id === "p-sensor")?.mateId).toBeNull();
  });

  it("shows the timeline and when each device last reported, from stored records only", () => {
    const { timeline, devices } = projectWorld(snapshot, publicImagePath).smallWorld;
    expect(timeline).toEqual([
      {
        id: "t1", at: "2026-11-06T05:01:00.000Z", genuine: true, source: "Garage cam", summary: "Motion on the deck.",
        lines: [{ mateName: "Moulder", text: "Something is out there." }, { mateName: "Scullery", text: "Probably a branch." }],
      },
      { id: "t0", at: "2026-11-06T04:00:00.000Z", genuine: false, source: "Typed in by hand", summary: "Typed note.", lines: [] },
    ]);
    expect(devices.map((device) => device.lastReportedAt)).toEqual(["2026-11-06T05:00:00.000Z", null]);
  });

  it("shows a device's board, whether it is online, and what it found for the owner to confirm", () => {
    const soon = new Date("2026-11-06T05:05:00.000Z");
    const [camera, sensor] = projectWorld(snapshot, publicImagePath, soon).smallWorld.devices;
    expect(camera?.board).toEqual({
      name: "Raspberry Pi Zero W Rev 1.1", online: true, lastSeenAt: "2026-11-06T05:00:00.000Z",
      reach: { host: "moulder", login: "rwillson" }, held: null,
    });
    expect(camera?.found).toEqual({
      reportedAt: "2026-11-06T05:00:00.000Z",
      needsConfirming: true,
      parts: [
        {
          model: { id: "tplink-tapo-c520ws", manufacturer: "TP-Link", model: "Tapo C520WS" }, candidates: [], description: "Camera ov5647",
          checks: [{ summary: "Capture a still frame.", ok: true, result: "Took a 640×480 still." }],
        },
        {
          model: null, candidates: [{ id: "tuya-temperature-humidity", manufacturer: "Tuya", model: "Climate sensor" }],
          description: "I²C device at 0x76", checks: [],
        },
      ],
    });
    expect(sensor?.board).toBeNull();
    const later = projectWorld(snapshot, publicImagePath, new Date("2026-11-06T06:00:00.000Z")).smallWorld.devices[0];
    expect(later?.board?.online).toBe(false);
  });

  it("features only the experience the workspace runs", () => {
    const world = projectWorld({ ...snapshot, environment: { ...snapshot.environment, experience: null } }, publicImagePath);
    expect(world.worlds.every((item) => !item.featured && item.route === null)).toBe(true);
  });
});

describe("PgWorldService and /api/world", () => {
  const viewerConfig = publicViewerFromEnvironment({
    ANIMATES_VIEWER_USER_ID: VIEWER,
    ANIMATES_ORGANIZATION_ID: ORG,
    ANIMATES_ENVIRONMENT_ID: ENV,
  });

  it("reads the workspace as a read-only observer of the configured environment", async () => {
    const contexts: VerifiedPrincipalContext[] = [];
    const runner: TenantTransactionRunner = {
      run: async (context, operation) => {
        contexts.push(context);
        return operation({
          world: { loadWorkspace: async () => snapshot },
          deviceActions: { proposals: async () => [] },
          episodes: {
            list: async (_env: string, options?: { approvedOnly?: boolean }) => (options?.approvedOnly ? [{
              id: "e1", localDate: "2026-11-06", dayNumber: 1, status: "approved", title: "Day one", summary: "It began.",
              postText: null, videoKey: "k", seconds: 31, statusReason: null, updatedAt: "2026-11-07T00:00:00.000Z",
            }] : []),
          },
        } as unknown as TenantRepositories);
      },
    };
    const api = createApi({
      missionControl: new LocalMissionControlService(),
      world: new PgWorldService(runner, viewerConfig!.viewer, viewerConfig!.environmentId),
    });
    const response = await api.inject({ method: "GET", url: "/api/world" });
    expect(response.statusCode).toBe(200);
    expect(response.json().smallWorld.name).toBe("Second workspace");
    expect(response.json()).toMatchObject({ worldId: ENV, worldSlug: "second-workspace" });
    expect(response.json().smallWorld.episodes).toEqual([
      { id: "e1", dayNumber: 1, title: "Day one", summary: "It began.", status: "approved", localDate: "2026-11-06", seconds: 31 },
    ]);
    expect(contexts[0]).toMatchObject({
      principalType: "interactive_user", organizationRole: "observer", environmentIds: [ENV], operation: "tenant_read",
    });
    await api.close();
  });

  it("shows the public world's saved skin picture and nothing else", async () => {
    const saved = "6f1c2a4e-9b7d-4c3a-8e21-5d0f3b9a7c11";
    const theme = {
      schemaVersion: 2, name: "Lanterns", headingFont: "Creepster", bodyFont: "Nunito", headingCase: "normal", radius: 14,
      backdrop: { imageId: saved },
      colors: {
        background: "#0b1024", surface: "#151a33", field: "#1b2140", text: "#f4efe6", textSoft: "#c9c2dc", muted: "#a8a0c2",
        border: "#394065", rule: "#232944", accent: "#ff9f1c", accentText: "#241100", positive: "#7ee787", caution: "#ff5d7a",
      },
    };
    const skinned = { ...snapshot, environment: { ...snapshot.environment, theme } };
    const runner: TenantTransactionRunner = {
      run: async (_context, operation) => operation({
        world: { loadWorkspace: async () => skinned },
        deviceActions: { proposals: async () => [] },
        episodes: { list: async () => [] },
      } as unknown as TenantRepositories),
    };
    const reads: unknown[] = [];
    const images = {
      putDraft: async () => undefined, keep: async () => "kept" as const, remove: async () => undefined,
      read: async (address: unknown, options: unknown) => { reads.push([address, options]); return { body: new TextEncoder().encode("jpeg") }; },
    };
    const api = createApi({
      missionControl: new LocalMissionControlService(),
      world: new PgWorldService(runner, viewerConfig!.viewer, ENV, undefined, images),
    });
    const view = (await api.inject({ method: "GET", url: "/api/world" })).json();
    expect(view.theme.backdropUrl).toBe(`/api/world/skin/${saved}.jpg`);
    const picture = await api.inject({ method: "GET", url: view.theme.backdropUrl });
    expect(picture.statusCode).toBe(200);
    expect(picture.headers["cache-control"]).toContain("public");
    expect(reads).toEqual([[{ organizationId: ORG, environmentId: ENV, imageId: saved }, { includeDraft: false }]]);
    // A preview or any other id is not public.
    expect((await api.inject({ method: "GET", url: "/api/world/skin/0b5a8c1e-2d3f-4a6b-9c8d-7e6f5a4b3c2d.jpg" })).statusCode).toBe(404);
    await api.close();
  });

  it("shows each public Mate's kept portrait", async () => {
    const portrait = "3a9d1f7e-2c4b-4e8a-9f60-1b2c3d4e5f60";
    const [first, ...rest] = snapshot.mates;
    const withPortrait = { ...snapshot, mates: [{ ...first!, portraitImageId: portrait }, ...rest] };
    const runner: TenantTransactionRunner = {
      run: async (_context, operation) => operation({
        world: { loadWorkspace: async () => withPortrait },
        deviceActions: { proposals: async () => [] },
        episodes: { list: async () => [] },
      } as unknown as TenantRepositories),
    };
    const reads: unknown[] = [];
    const images = {
      putDraft: async () => undefined, keep: async () => "kept" as const, remove: async () => undefined,
      read: async (address: unknown, options: unknown) => { reads.push([address, options]); return { body: new TextEncoder().encode("jpeg") }; },
    };
    const api = createApi({
      missionControl: new LocalMissionControlService(),
      world: new PgWorldService(runner, viewerConfig!.viewer, ENV, undefined, images),
    });
    const view = (await api.inject({ method: "GET", url: "/api/world" })).json();
    const url = view.smallWorld.mates[0].portraitUrl;
    expect(url).toBe(`/api/world/skin/${portrait}.jpg`);
    expect((await api.inject({ method: "GET", url })).statusCode).toBe(200);
    expect(reads).toEqual([[{ organizationId: ORG, environmentId: ENV, imageId: portrait }, { includeDraft: false }]]);
    await api.close();
  });

  it("keeps a Mate's voice, background and sample lines off the public World page", async () => {
    const [first, ...rest] = snapshot.mates;
    const withCharacter = { ...snapshot, mates: [{ ...first!, character: { voice: "Breathless.", background: "Private notes.", sampleLines: ["One."] } }, ...rest] };
    const runner: TenantTransactionRunner = {
      run: async (_context, operation) => operation({
        world: { loadWorkspace: async () => withCharacter },
        deviceActions: { proposals: async () => [] },
        episodes: { list: async () => [] },
      } as unknown as TenantRepositories),
    };
    const api = createApi({ missionControl: new LocalMissionControlService(), world: new PgWorldService(runner, viewerConfig!.viewer, ENV) });
    const view = (await api.inject({ method: "GET", url: "/api/world" })).json();
    expect(view.smallWorld.mates.map((mate: { character: unknown }) => mate.character)).toEqual([null, null]);
    expect(JSON.stringify(view)).not.toContain("Private notes.");
    await api.close();
  });

  it("returns 503 when the workspace is missing or not configured", async () => {
    const runner: TenantTransactionRunner = {
      run: async (_context, operation) =>
        operation({ world: { loadWorkspace: async () => null }, episodes: { list: async () => [] } } as unknown as TenantRepositories),
    };
    const missing = createApi({
      missionControl: new LocalMissionControlService(),
      world: new PgWorldService(runner, viewerConfig!.viewer, ENV),
    });
    expect((await missing.inject({ method: "GET", url: "/api/world" })).statusCode).toBe(503);
    const unconfigured = createApi({ missionControl: new LocalMissionControlService() });
    expect((await unconfigured.inject({ method: "GET", url: "/api/world" })).statusCode).toBe(503);
    expect(publicViewerFromEnvironment({})).toBeUndefined();
    await missing.close();
    await unconfigured.close();
  });
});

describe("naming an action", () => {
  const action = (label: string) => ({
    id: "a1", providerId: "p1", capability: "pi.camera.take-picture", requestedBy: "mate" as const, approvalStatus: "approved" as const,
    commandStatus: "claimed" as const, outcome: null, command: { action: "take-picture" }, response: null, blockedReason: null,
    createdAt: "2026-11-20T01:00:00.000Z", finishedAt: null, channelMessageId: "m1", purpose: "A test.", label, resultMediaIds: [] as string[],
    reason: null, cited: [],
  });

  it("shows a proposal and a device card by the action's label, whichever action it is", () => {
    expect(proposalView(action("taking a picture")).what).toBe("taking a picture");
    expect(deviceActionView(action("taking a picture")).summary).toBe("The board is doing taking a picture.");
  });
  it("shows what a settled outcome rests on: the reason, what was missing, and each cited reading with its time", () => {
    const settled = { ...action("taking a picture"), commandStatus: "sent" as const, finishedAt: "2026-11-20T01:01:00.000Z", outcome: "successful" as const,
      reason: "Its picture came back after the command.",
      cited: [{ id: "o1", capability: "pi.camera.frame-observation", at: "2026-11-20T01:00:30.000Z", summary: "A picture taken when asked.", mediaIds: [] }] };
    const expected = { reason: "Its picture came back after the command.", missing: null,
      cited: [{ reading: "pi.camera.frame-observation", at: "2026-11-20T01:00:30.000Z", summary: "A picture taken when asked." }] };
    expect(deviceActionView(settled).evidence).toEqual(expected);
    expect(proposalView(settled).evidence).toEqual(expected);
    const unsure = { ...settled, outcome: "inconclusive" as const, cited: [],
      reason: "Nothing came back from the device after the command. Missing: the device's own picture after the command." };
    expect(deviceActionView(unsure).evidence).toEqual({ reason: "Nothing came back from the device after the command.",
      missing: "the device's own picture after the command", cited: [] });
    // Not settled yet: nothing to show.
    expect(deviceActionView(action("taking a picture")).evidence).toBeNull();
  });
});
