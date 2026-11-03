import type { ObservationCharacterFlowResult } from "@dead-reckoning/application";
import { ObservationIngestError, type VerifiedPrincipalContext } from "@dead-reckoning/postgres";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createApi,
  type GatewayAuthenticationBoundary,
  type GatewayObservationIngestBoundary,
  type InteractiveAuthenticationBoundary,
} from "./app.js";
import {
  LOCAL_MISSION_CONTROL_SCOPE,
  LocalMissionControlService,
  type MissionControlService,
  type MissionControlStateStore,
} from "./mission-control.js";

const openApis: ReturnType<typeof createApi>[] = [];

afterEach(async () => {
  await Promise.all(openApis.splice(0).map(async (api) => api.close()));
});

function apiWith(...args: Parameters<typeof createApi>) {
  const api = createApi(...args);
  openApis.push(api);
  return api;
}

describe("Fastify API", () => {
  it("reports a bounded web/API health response", async () => {
    const response = await apiWith().inject({ method: "GET", url: "/health" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      status: "ok",
      service: "dead-reckoning-api",
      execution: "bounded-request",
    });
  });

  it("exposes seeded Mate continuity and an explicit unavailable Observation state", async () => {
    const response = await apiWith().inject({
      method: "GET",
      url: "/api/mission-control",
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      status: "unavailable",
      authentication: "local_fixture",
      message: expect.stringContaining("No Observation"),
      observationSources: {
        live: {
          status: "unavailable",
          label: "LIVE OBSERVATION UNAVAILABLE",
          reason: expect.stringContaining("No selected live Observation adapter"),
          selectedCapability: null,
        },
        development: {
          enabled: true,
          label: "DETERMINISTIC FAKE INPUT",
          countsAsGenuinePhysicalObservation: false,
        },
      },
      mates: [
        {
          name: "Moulder",
          embodiment: { status: "unverified" },
          continuity: {
            beliefs: [expect.objectContaining({ disposition: "unresolved" })],
            goals: [expect.objectContaining({ status: "active" })],
            relationships: [expect.any(Object)],
            memories: [],
          },
        },
        {
          name: "Scullery",
          embodiment: { status: "available" },
        },
      ],
      responses: [],
      continuityDecisions: [],
    });
  });

  it("projects the selected adapter's unavailable state without claiming physical evidence", async () => {
    const missionControl = new LocalMissionControlService({
      liveObservationSource: {
        observe: async () => ({
          status: "unavailable",
          reason: "No Available observation capability is selected. Real observation capture is unavailable; Unverified hardware remains unpromoted.",
          selectedCapability: null,
          fakeFallback: {
            enabled: true,
            label: "DETERMINISTIC FAKE INPUT",
            countsAsGenuinePhysicalObservation: false,
          },
        }),
      },
    });
    const response = await apiWith({ missionControl }).inject({
      method: "GET",
      url: "/api/mission-control",
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      status: "unavailable",
      observationSources: {
        live: {
          status: "unavailable",
          label: "LIVE OBSERVATION UNAVAILABLE",
          reason: expect.stringContaining("Unverified hardware remains unpromoted"),
          selectedCapability: null,
        },
        development: {
          enabled: true,
          label: "DETERMINISTIC FAKE INPUT",
          countsAsGenuinePhysicalObservation: false,
        },
      },
    });
    expect(response.body).not.toContain('"countsAsGenuinePhysicalObservation":true');
  });

  it("does not route persisted gateway data as genuine while the selected live path is unavailable", async () => {
    const missionControl = new LocalMissionControlService({
      liveObservationSource: {
        observe: async () => ({
          status: "unavailable",
          reason: "No Available observation capability is selected; candidate hardware remains Unverified.",
          selectedCapability: null,
          fakeFallback: {
            enabled: true,
            label: "DETERMINISTIC FAKE INPUT",
            countsAsGenuinePhysicalObservation: false,
          },
        }),
      },
    });

    const view = await missionControl.acceptGenuineObservation({
      id: "12544f1d-8df2-49ef-a4cc-9f33fd021290",
      organizationId: LOCAL_MISSION_CONTROL_SCOPE.organizationId,
      environmentId: LOCAL_MISSION_CONTROL_SCOPE.environmentId,
      providerId: "21ec5ef1-f00d-4dad-b45d-acf5a740214d",
      providerKind: "installed_device",
      sourceIdentity: "tapo-c520ws.frame",
      sourceObservationId: "frame-0001",
      sourceTimeStatus: "available",
      sourceTime: "2026-10-31T09:00:00.000Z",
      receivedAt: "2026-10-31T09:00:01.000Z",
      observationType: "frame_change",
      fact: { summary: "A bright object appeared near the west wall." },
      mediaIds: [],
      idempotencyKey: "frame-0001",
    }, "authenticated");

    expect(view).toMatchObject({
      status: "unavailable",
      observationSources: {
        live: {
          status: "unavailable",
          label: "LIVE OBSERVATION UNAVAILABLE",
          reason: expect.stringContaining("Unverified"),
        },
        development: {
          enabled: true,
          label: "DETERMINISTIC FAKE INPUT",
          countsAsGenuinePhysicalObservation: false,
        },
      },
      responses: [],
      continuityDecisions: [],
    });
    expect(view.observation).toBeUndefined();
  });

  it("submits one factual Observation and returns separately attributed labeled responses", async () => {
    const response = await apiWith().inject({
      method: "POST",
      url: "/api/observations",
      payload: {
        summary: "A bright object appeared near the west wall.",
        observationType: "frame_change",
        facts: [{ name: "changedPixels", value: 418 }],
      },
    });

    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body).toMatchObject({
      status: "ready",
      authentication: "local_fixture",
      observation: {
        label: "FACT",
        inputKind: "deterministic_fixture",
        inputLabel: "DETERMINISTIC FAKE INPUT",
        countsAsGenuinePhysicalObservation: false,
        summary: "A bright object appeared near the west wall.",
        observationType: "frame_change",
        facts: [{ name: "changedPixels", value: 418 }],
        source: {
          providerAlias: "Local fixture source",
          sourceIdentity: "manual.local-fixture",
          sourceTimeStatus: "unavailable",
        },
      },
    });
    expect(body.responses.map((response: { mateName: string }) => response.mateName)).toEqual([
      "Moulder",
      "Scullery",
    ]);
    expect(body.responses.every((response: { content: unknown[] }) => response.content.length > 0)).toBe(true);
    expect(body.responses.flatMap((response: { content: { label: string }[] }) =>
      response.content.map((claim) => claim.label))).toEqual(expect.arrayContaining([
      "FACT",
      "CHARACTER INTERPRETATION",
    ]));
    expect(body.continuityDecisions).toEqual([
      expect.objectContaining({ mateName: "Moulder", kind: "unchanged" }),
      expect.objectContaining({ mateName: "Scullery", kind: "unchanged" }),
    ]);
  });

  it("restores the fixed first experience after API and browser restart", async () => {
    let persisted: ObservationCharacterFlowResult | undefined;
    const stateStore: MissionControlStateStore = {
      load: async () => persisted === undefined ? undefined : structuredClone(persisted),
      save: async (result) => { persisted = structuredClone(result); },
    };
    const serviceOptions = {
      stateStore,
      now: () => new Date("2026-10-31T09:00:01.000Z"),
      createId: () => "12544f1d-8df2-49ef-a4cc-9f33fd021290",
    };
    const firstApi = apiWith({
      missionControl: new LocalMissionControlService(serviceOptions),
    });

    const submitted = await firstApi.inject({
      method: "POST",
      url: "/api/observations",
      payload: {
        summary: "A bright object appeared near the west wall.",
        observationType: "frame_change",
        facts: [{ name: "changedPixels", value: 418 }],
        providerConfiguration: {
          credential: "credential-canary",
          privateAddress: "private-address-canary",
          installationDetails: "installation-canary",
          presignedUrl: "presigned-url-canary",
        },
      },
    });

    expect(submitted.statusCode).toBe(200);
    const firstBrowserView = submitted.json();
    const observationId = firstBrowserView.observation.id as string;
    expect(firstBrowserView.responses.map((response: { mateName: string }) => response.mateName))
      .toEqual(["Moulder", "Scullery"]);
    expect(firstBrowserView.responses.every((response: {
      mateId: string;
      content: Array<{ citations: string[] }>;
    }) => response.mateId.length > 0
      && response.content.length > 0
      && response.content.every((claim) => claim.citations.includes(observationId))))
      .toBe(true);
    expect(firstBrowserView.continuityDecisions).toEqual([
      expect.objectContaining({ mateName: "Moulder", kind: "unchanged" }),
      expect.objectContaining({ mateName: "Scullery", kind: "unchanged" }),
    ]);
    expect(persisted?.record.observation.id).toBe(observationId);
    expect(persisted?.mates.map((mate) => mate.version)).toEqual([1, 1]);

    const serializedFirstView = JSON.stringify(firstBrowserView);
    for (const canary of [
      "credential-canary",
      "private-address-canary",
      "installation-canary",
      "presigned-url-canary",
      "providerConfiguration",
    ]) {
      expect(serializedFirstView).not.toContain(canary);
    }

    await firstApi.close();

    const restartedApi = apiWith({
      missionControl: new LocalMissionControlService(serviceOptions),
    });
    const restartedBrowserView = await restartedApi.inject({
      method: "GET",
      url: "/api/mission-control",
    });

    expect(restartedBrowserView.statusCode).toBe(200);
    expect(restartedBrowserView.json()).toEqual(firstBrowserView);
    expect(restartedBrowserView.body).not.toContain("credential-canary");
    expect(restartedBrowserView.body).not.toContain("private-address-canary");
  });

  it("uses the approved interactive authentication boundary when configured", async () => {
    const calls: Parameters<InteractiveAuthenticationBoundary["authenticateInteractive"]>[0][] = [];
    const authentication: InteractiveAuthenticationBoundary = {
      authenticateInteractive: async (input) => { calls.push(input); },
    };
    const api = apiWith({ authentication });

    const denied = await api.inject({ method: "GET", url: "/api/mission-control" });
    const allowed = await api.inject({
      method: "GET",
      url: "/api/mission-control",
      headers: { authorization: "Bearer verified-supabase-token" },
    });

    expect(denied.statusCode).toBe(401);
    expect(denied.json()).toEqual({
      status: "error",
      message: "Authentication or principal authorization failed",
    });
    expect(allowed.statusCode).toBe(200);
    expect(allowed.json()).toMatchObject({ authentication: "authenticated" });
    expect(calls).toEqual([{
      accessToken: "verified-supabase-token",
      organizationId: "70adca9e-1562-4f58-bc85-d810278f33c1",
      environmentIds: ["f6f357b8-490c-437a-83ea-f0fb88a421de"],
      operation: "tenant_read",
    }]);
  });

  it("rejects malformed submissions and redacts internal service failures", async () => {
    const invalid = await apiWith().inject({
      method: "POST",
      url: "/api/observations",
      payload: { summary: "   " },
    });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json()).toEqual({
      status: "error",
      message: "Observation summary must contain 1 to 500 characters",
    });

    const failedService: MissionControlService = {
      getView: async () => { throw new Error("database password was exposed here"); },
      submitObservation: async () => { throw new Error("model token was exposed here"); },
    };
    const failed = await apiWith({ missionControl: failedService }).inject({
      method: "GET",
      url: "/api/mission-control",
    });
    expect(failed.statusCode).toBe(503);
    expect(failed.json()).toEqual({
      status: "error",
      message: "Mission Control is temporarily unavailable",
    });
    expect(failed.body).not.toContain("password");
    expect(failed.body).not.toContain("token");
  });

  it("authenticates gateway ingest and acknowledges created and equivalent retry results", async () => {
    const context: VerifiedPrincipalContext = {
      principalId: "55e478d4-d028-454c-9507-15770978545d",
      principalType: "environment_gateway",
      organizationId: "70adca9e-1562-4f58-bc85-d810278f33c1",
      environmentIds: ["f6f357b8-490c-437a-83ea-f0fb88a421de"],
      operation: "observation_ingest",
    };
    const authenticateGateway = vi.fn(async () => ({ context }));
    const gatewayAuthentication: GatewayAuthenticationBoundary = { authenticateGateway };
    const observation = {
      id: "12544f1d-8df2-49ef-a4cc-9f33fd021290",
      organizationId: context.organizationId,
      environmentId: context.environmentIds[0] ?? "",
      providerId: "21ec5ef1-f00d-4dad-b45d-acf5a740214d",
      providerKind: "installed_device" as const,
      sourceIdentity: "tapo-c520ws.frame",
      sourceTimeStatus: "available" as const,
      sourceTime: "2026-10-31T09:00:00.000Z",
      receivedAt: "2026-10-31T09:00:01.000Z",
      observationType: "frame_change",
      fact: { changedPixels: 418 },
      mediaIds: [],
      idempotencyKey: "frame-0001",
    };
    const ingest = vi.fn()
      .mockResolvedValueOnce({ disposition: "created", observation })
      .mockResolvedValueOnce({ disposition: "existing", observation });
    const gatewayObservationIngest: GatewayObservationIngestBoundary = { ingest };
    const missionControl = new LocalMissionControlService({
      liveObservationSource: {
        observe: async () => ({
          status: "available",
          reason: "The selected camera frame capability was verified and promoted.",
          selectedCapability: {
            installedDeviceId: "tapo-c520ws",
            capability: "rtsp.frame-observation",
            probe: "tapo-c520ws-frame-observation",
          },
          fakeFallback: {
            enabled: false,
            label: "DETERMINISTIC FAKE INPUT",
            countsAsGenuinePhysicalObservation: false,
          },
        }),
      },
    });
    const api = apiWith({ missionControl, gatewayAuthentication, gatewayObservationIngest });
    const request = {
      method: "PUT" as const,
      url: "/api/gateway/observations",
      headers: { authorization: "Bearer verified-gateway-token" },
      payload: {
        schemaVersion: 1,
        idempotencyKey: "frame-0001",
        providerId: observation.providerId,
        providerKind: observation.providerKind,
        sourceIdentity: observation.sourceIdentity,
        sourceTimeStatus: "available",
        sourceTime: observation.sourceTime,
        observationType: observation.observationType,
        fact: observation.fact,
        mediaIds: [],
      },
    };

    const created = await api.inject(request);
    const existing = await api.inject(request);

    expect(created.statusCode).toBe(201);
    expect(existing.statusCode).toBe(200);
    expect(created.json()).toEqual({ disposition: "created", observation });
    expect(existing.json()).toEqual({ disposition: "existing", observation });
    expect(authenticateGateway).toHaveBeenCalledWith({
      token: "verified-gateway-token",
      operation: "observation_ingest",
    });
    expect(ingest).toHaveBeenNthCalledWith(1, context, request.payload);

    const missionControlView = await api.inject({
      method: "GET",
      url: "/api/mission-control",
    });
    expect(missionControlView.statusCode).toBe(200);
    expect(missionControlView.json()).toMatchObject({
      status: "ready",
      observationSources: {
        live: {
          status: "available",
          label: "GENUINE PHYSICAL OBSERVATION",
        },
      },
      observation: {
        id: observation.id,
        inputKind: "genuine_physical",
        inputLabel: "GENUINE PHYSICAL OBSERVATION",
        countsAsGenuinePhysicalObservation: true,
        observationType: "frame_change",
        facts: [{ name: "changedPixels", value: 418 }],
        source: {
          providerId: observation.providerId,
          providerKind: "installed_device",
          sourceIdentity: "tapo-c520ws.frame",
          sourceTimeStatus: "available",
          sourceTime: "2026-10-31T09:00:00.000Z",
          receivedAt: "2026-10-31T09:00:01.000Z",
        },
      },
      responses: [
        { mateName: "Moulder", content: expect.any(Array) },
        { mateName: "Scullery", content: expect.any(Array) },
      ],
    });
  });

  it("fails gateway ingest closed and reports safe validation, scope, and conflict errors", async () => {
    const context: VerifiedPrincipalContext = {
      principalId: "55e478d4-d028-454c-9507-15770978545d",
      principalType: "environment_gateway",
      organizationId: "70adca9e-1562-4f58-bc85-d810278f33c1",
      environmentIds: ["f6f357b8-490c-437a-83ea-f0fb88a421de"],
      operation: "observation_ingest",
    };
    const gatewayAuthentication: GatewayAuthenticationBoundary = {
      authenticateGateway: async () => ({ context }),
    };
    const errors = [
      new ObservationIngestError("invalid_envelope", "providerId must be a UUID"),
      new ObservationIngestError("provider_not_found", "Provider is unavailable in the authenticated gateway scope"),
      new ObservationIngestError("provider_kind_mismatch", "Observation Provider kind does not match"),
      new ObservationIngestError("idempotency_conflict", "The idempotency key is already bound"),
    ];
    const ingest = vi.fn();
    for (const error of errors) ingest.mockRejectedValueOnce(error);
    const api = apiWith({
      gatewayAuthentication,
      gatewayObservationIngest: { ingest },
    });
    const request = {
      method: "PUT" as const,
      url: "/api/gateway/observations",
      headers: { authorization: "Bearer verified-gateway-token" },
      payload: {},
    };

    for (const expectedStatus of [400, 404, 409, 409]) {
      expect((await api.inject(request)).statusCode).toBe(expectedStatus);
    }

    const unauthenticated = await api.inject({
      ...request,
      headers: {},
    });
    expect(unauthenticated.statusCode).toBe(401);
  });
});
