import type { TenantRepositories, TenantTransactionRunner, VerifiedPrincipalContext, WorkspaceSnapshot } from "@dead-reckoning/postgres";
import { describe, expect, it } from "vitest";

import { createApi } from "./app.js";
import { PgWorldService, projectWorld, publicViewerFromEnvironment } from "./animates-world.js";
import { LocalMissionControlService } from "./mission-control.js";

const ORG = "70adca9e-1562-4f58-bc85-d810278f33c1";
const ENV = "f6f357b8-490c-437a-83ea-f0fb88a421de";
const VIEWER = "b1e5c0de-7a11-4c3e-9f00-5e0a1d2c3b4a";

const snapshot: WorkspaceSnapshot = {
  environment: { id: ENV, name: "Second workspace", description: "A garage with a 3D printer.", experience: "dead_reckoning" },
  mates: [
    { id: "m1", name: "Moulder", identitySummary: "Suspicious explorer.", traits: ["imaginative"], embodimentLabel: "Retired Roomba 960" },
    { id: "m2", name: "Scullery", identitySummary: "Forensic skeptic.", traits: ["skeptical"], embodimentLabel: null },
  ],
  devices: [
    { providerId: "p-cam", alias: "Garage cam", placement: "Over the bench", status: "active", modelId: "model-cam" },
    { providerId: "p-sensor", alias: "Bench sensor", placement: null, status: "inactive", modelId: "model-sensor" },
  ],
  capabilities: [
    { providerId: "p-cam", name: "rtsp.frame-observation", kind: "read", status: "available", observedResult: "Two frames captured." },
    { providerId: "p-cam", name: "onvif.ptz-control", kind: "physical_action", status: "unverified", observedResult: null },
    { providerId: "p-sensor", name: "tuya.reading.temperature", kind: "read", status: "unverified", observedResult: null },
  ],
  grants: [
    { mateId: "m1", providerId: "p-cam", capabilityName: "rtsp.frame-observation", operation: "read" },
    { mateId: "m1", providerId: "p-cam", capabilityName: "onvif.ptz-control", operation: "request_action" },
    { mateId: "m2", providerId: "p-sensor", capabilityName: "tuya.reading.temperature", operation: "read" },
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
      origin: "curated", provenCapabilities: 1,
      capabilities: [
        { name: "rtsp.frame-observation", kind: "read", summary: "Capture a still frame." },
        { name: "onvif.ptz-control", kind: "physical_action", summary: "Pan and tilt." },
      ],
    },
    {
      id: "model-sensor", slug: "tuya-temperature-humidity", manufacturer: "Tuya", model: "Climate sensor", category: null,
      connectionType: "vendor_cloud", connectionDetail: null, notes: null,
      origin: "proposed", provenCapabilities: 0,
      capabilities: [{ name: "tuya.reading.temperature", kind: "read", summary: "Temperature reading." }],
    },
  ],
};

describe("projectWorld", () => {
  it("presents whatever workspace the data describes", () => {
    const world = projectWorld(snapshot);
    expect(world.smallWorld.name).toBe("Second workspace");
    expect(world.smallWorld.devices.map((device) => device.alias)).toEqual(["Garage cam", "Bench sensor"]);
    expect(world.worlds.find((item) => item.featured)).toMatchObject({ name: "Dead Reckoning", route: "/dead-reckoning" });
    expect(world.registry.map((model) => [model.origin, model.provenCapabilities])).toEqual([["curated", 1], ["proposed", 0]]);
  });

  it("uses stored capability status, and marks inactive devices not connected", () => {
    const [camera, sensor] = projectWorld(snapshot).smallWorld.devices;
    expect(camera?.capabilities.find((c) => c.name === "rtsp.frame-observation")).toMatchObject({
      status: "available", kind: "sense", summary: "Capture a still frame.", detail: "Two frames captured.",
    });
    expect(camera?.capabilities.find((c) => c.name === "onvif.ptz-control")?.kind).toBe("action");
    expect(sensor?.capabilities[0]?.status).toBe("not_connected");
  });

  it("derives each Mate's devices from its active grants", () => {
    const mates = projectWorld(snapshot).smallWorld.mates;
    expect(mates[0]).toMatchObject({ name: "Moulder", deviceIds: ["p-cam"], embodimentLabel: "Retired Roomba 960" });
    expect(mates[1]).toMatchObject({ deviceIds: ["p-sensor"], embodimentLabel: "No body yet" });
  });

  it("shows the timeline and when each device last reported, from stored records only", () => {
    const { timeline, devices } = projectWorld(snapshot).smallWorld;
    expect(timeline).toEqual([
      {
        id: "t1", at: "2026-11-06T05:01:00.000Z", genuine: true, source: "Garage cam", summary: "Motion on the deck.",
        lines: [{ mateName: "Moulder", text: "Something is out there." }, { mateName: "Scullery", text: "Probably a branch." }],
      },
      { id: "t0", at: "2026-11-06T04:00:00.000Z", genuine: false, source: "Typed in Mission Control", summary: "Typed note.", lines: [] },
    ]);
    expect(devices.map((device) => device.lastReportedAt)).toEqual(["2026-11-06T05:00:00.000Z", null]);
  });

  it("features only the experience the workspace runs", () => {
    const world = projectWorld({ ...snapshot, environment: { ...snapshot.environment, experience: null } });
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
        return operation({ world: { loadWorkspace: async () => snapshot } } as unknown as TenantRepositories);
      },
    };
    const api = createApi({
      missionControl: new LocalMissionControlService(),
      world: new PgWorldService(runner, viewerConfig!.viewer, viewerConfig!.environmentId),
    });
    const response = await api.inject({ method: "GET", url: "/api/world" });
    expect(response.statusCode).toBe(200);
    expect(response.json().smallWorld.name).toBe("Second workspace");
    expect(contexts[0]).toMatchObject({
      principalType: "interactive_user", organizationRole: "observer", environmentIds: [ENV], operation: "tenant_read",
    });
    await api.close();
  });

  it("returns 503 when the workspace is missing or not configured", async () => {
    const runner: TenantTransactionRunner = {
      run: async (_context, operation) =>
        operation({ world: { loadWorkspace: async () => null } } as unknown as TenantRepositories),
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
