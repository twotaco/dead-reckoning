import type { ObservationCharacterFlowResult } from "@dead-reckoning/application";
import { ObservationIngestError, type VerifiedPrincipalContext } from "@dead-reckoning/postgres";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createApi,
  type GatewayAuthenticationBoundary,
  type GatewayInvestigationBoundary,
  type GatewayObservationIngestBoundary,
  type InteractiveAuthenticationBoundary,
} from "./app.js";
import type { WorldService } from "./animates-world.js";
import type { UserWorldsService } from "./user-worlds.js";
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

  it("reports the database reachable only when its check passes", async () => {
    const reachable = await apiWith({ databaseCheck: async () => {} }).inject({ method: "GET", url: "/health/database" });
    expect(reachable.statusCode).toBe(200);
    expect(reachable.json()).toEqual({ status: "ok", database: "reachable" });

    const failing = await apiWith({
      databaseCheck: async () => { throw new Error("self-signed certificate in certificate chain"); },
    }).inject({ method: "GET", url: "/health/database" });
    expect(failing.statusCode).toBe(503);
    expect(failing.json()).toEqual({ status: "error", database: "unreachable" });

    const missing = await apiWith().inject({ method: "GET", url: "/health/database" });
    expect(missing.statusCode).toBe(503);
    expect(missing.json()).toEqual({ status: "error", database: "not_configured" });
  });

  it("no longer serves the old Mission Control view", async () => {
    const api = apiWith();
    const removed = await api.inject({ method: "GET", url: "/api/mission-control" });
    const unknown = await api.inject({ method: "GET", url: "/api/no-such-route" });

    expect(removed.statusCode).toBe(404);
    expect(removed.json()).toEqual({ ...unknown.json(), message: expect.any(String) });
  });

  it("exposes seeded Mate continuity and an explicit unavailable Observation state", async () => {
    const view = await new LocalMissionControlService().getView("local_fixture");

    expect(view).toMatchObject({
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
    const view = await missionControl.getView("local_fixture");

    expect(view).toMatchObject({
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
    expect(JSON.stringify(view)).not.toContain('"countsAsGenuinePhysicalObservation":true');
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
    const response = await apiWith({ fixtureMode: true }).inject({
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
      fixtureMode: true,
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

    const restartedView = await new LocalMissionControlService(serviceOptions).getView("local_fixture");

    expect(JSON.parse(JSON.stringify(restartedView))).toEqual(firstBrowserView);
    expect(JSON.stringify(restartedView)).not.toContain("credential-canary");
    expect(JSON.stringify(restartedView)).not.toContain("private-address-canary");
  });

  it("uses the approved interactive authentication boundary when configured", async () => {
    const calls: Parameters<InteractiveAuthenticationBoundary["authenticateInteractive"]>[0][] = [];
    const authentication: InteractiveAuthenticationBoundary = {
      authenticateInteractive: async (input) => { calls.push(input); },
    };
    // A stub World that echoes the authentication the route resolved.
    const world = {
      getWorld: async (resolved: string) => ({ authentication: resolved }),
    } as unknown as WorldService;
    const api = apiWith({ authentication, world });

    const denied = await api.inject({ method: "GET", url: "/api/world" });
    const allowed = await api.inject({
      method: "GET",
      url: "/api/world",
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
    const invalid = await apiWith({ fixtureMode: true }).inject({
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
    const failed = await apiWith({ missionControl: failedService, fixtureMode: true }).inject({
      method: "POST",
      url: "/api/observations",
      payload: { summary: "A bright object appeared near the west wall." },
    });
    expect(failed.statusCode).toBe(503);
    expect(failed.json()).toEqual({
      status: "error",
      message: "Animates is temporarily unavailable",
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

    const missionControlView = await missionControl.getView("authenticated");
    expect(missionControlView).toMatchObject({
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

  it("authorizes pending-work queries for only the gateway's persisted Environment scope", async () => {
    const environmentId = "f6f357b8-490c-437a-83ea-f0fb88a421de";
    const gatewayContext: VerifiedPrincipalContext = {
      principalId: "55e478d4-d028-454c-9507-15770978545d",
      principalType: "environment_gateway",
      organizationId: "70adca9e-1562-4f58-bc85-d810278f33c1",
      environmentIds: [environmentId],
      operation: "pending_work",
    };
    const authenticateGateway = vi.fn(async () => ({ context: gatewayContext }));
    const listPending = vi.fn(async () => [{
      investigationId: "60000000-0000-4000-8000-000000000004",
      checkpointVersion: 3,
    }]);
    const gatewayInvestigations: GatewayInvestigationBoundary = {
      listPending,
      advanceOne: vi.fn(),
    };
    const api = apiWith({
      gatewayAuthentication: { authenticateGateway },
      gatewayInvestigations,
    });

    const allowed = await api.inject({
      method: "GET",
      url: `/api/gateway/environments/${environmentId}/pending-work`,
      headers: { authorization: "Bearer verified-gateway-token" },
    });
    const foreign = await api.inject({
      method: "GET",
      url: "/api/gateway/environments/60000000-0000-4000-8000-000000000099/pending-work",
      headers: { authorization: "Bearer verified-gateway-token" },
    });
    const missingToken = await api.inject({
      method: "GET",
      url: `/api/gateway/environments/${environmentId}/pending-work`,
    });

    expect(allowed.statusCode).toBe(200);
    expect(allowed.json()).toEqual([{
      investigationId: "60000000-0000-4000-8000-000000000004",
      checkpointVersion: 3,
    }]);
    expect(foreign.statusCode).toBe(403);
    expect(missingToken.statusCode).toBe(401);
    expect(authenticateGateway).toHaveBeenCalledWith({
      token: "verified-gateway-token",
      operation: "pending_work",
    });
    expect(listPending).toHaveBeenCalledTimes(1);
    expect(listPending).toHaveBeenCalledWith(gatewayContext);
  });

  it("selects the Background Agent server-side and returns only committed bounded-advance state", async () => {
    const gatewayContext: VerifiedPrincipalContext = {
      principalId: "55e478d4-d028-454c-9507-15770978545d",
      principalType: "environment_gateway",
      organizationId: "70adca9e-1562-4f58-bc85-d810278f33c1",
      environmentIds: ["f6f357b8-490c-437a-83ea-f0fb88a421de"],
      operation: "investigation_trigger",
    };
    const agentContext: VerifiedPrincipalContext = {
      principalId: "d504c891-d4d7-43ba-b30e-8fd9540f134b",
      principalType: "background_agent",
      organizationId: gatewayContext.organizationId,
      environmentIds: gatewayContext.environmentIds,
      operation: "investigation_advance",
    };
    const resolveInvestigationPrincipals = vi.fn(async () => ({
      initiatingGateway: { context: gatewayContext },
      effectiveBackgroundAgent: agentContext,
    }));
    const advanceOne = vi.fn(async () => ({
      disposition: "advanced" as const,
      investigationId: "60000000-0000-4000-8000-000000000004",
      checkpointVersion: 5,
      outcomeState: "waiting_for_approval" as const,
      hasPendingWork: false,
    }));
    const api = apiWith({
      gatewayAuthentication: {
        authenticateGateway: vi.fn(),
        resolveInvestigationPrincipals,
      },
      gatewayInvestigations: {
        listPending: vi.fn(),
        advanceOne,
      },
    });

    const response = await api.inject({
      method: "POST",
      url: "/api/gateway/investigations/60000000-0000-4000-8000-000000000004/advance",
      headers: { authorization: "Bearer verified-gateway-token" },
      payload: { expectedCheckpointVersion: 4 },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      disposition: "advanced",
      investigationId: "60000000-0000-4000-8000-000000000004",
      checkpointVersion: 5,
      outcomeState: "waiting_for_approval",
      hasPendingWork: false,
    });
    expect(resolveInvestigationPrincipals).toHaveBeenCalledWith("verified-gateway-token");
    expect(advanceOne).toHaveBeenCalledWith(agentContext, {
      investigationId: "60000000-0000-4000-8000-000000000004",
      expectedCheckpointVersion: 4,
    });
  });

  it("fails advance authentication and input validation before attempting checkpoint work", async () => {
    const advanceOne = vi.fn();
    let rejectAuthentication = true;
    const resolveInvestigationPrincipals = vi.fn(async () => {
      if (rejectAuthentication) throw new Error("invalid gateway token");
      return {
        initiatingGateway: { context: {} as VerifiedPrincipalContext },
        effectiveBackgroundAgent: {} as VerifiedPrincipalContext,
      };
    });
    const api = apiWith({
      gatewayAuthentication: {
        authenticateGateway: vi.fn(),
        resolveInvestigationPrincipals,
      },
      gatewayInvestigations: {
        listPending: vi.fn(),
        advanceOne,
      },
    });

    const denied = await api.inject({
      method: "POST",
      url: "/api/gateway/investigations/60000000-0000-4000-8000-000000000004/advance",
      headers: { authorization: "Bearer rejected-token" },
      payload: { expectedCheckpointVersion: 1 },
    });
    expect(denied.statusCode).toBe(401);
    expect(advanceOne).not.toHaveBeenCalled();

    rejectAuthentication = false;
    const invalid = await api.inject({
      method: "POST",
      url: "/api/gateway/investigations/60000000-0000-4000-8000-000000000004/advance",
      headers: { authorization: "Bearer verified-gateway-token" },
      payload: { expectedCheckpointVersion: 0 },
    });
    expect(invalid.statusCode).toBe(400);
    expect(advanceOne).not.toHaveBeenCalled();
  });
});

describe("fixture mode", () => {
  const typed = { summary: "A bright object appeared near the west wall." };

  function recordingMissionControl() {
    const submitObservation = vi.fn(async (input: unknown, authentication: "authenticated" | "local_fixture") =>
      new LocalMissionControlService().submitObservation(input as typeof typed, authentication));
    const service: MissionControlService = {
      getView: async (authentication) => new LocalMissionControlService().getView(authentication),
      submitObservation,
    };
    return { service, submitObservation };
  }

  it("refuses a typed Observation with no boundary when fixture mode is off, and never calls the service", async () => {
    for (const fixtureMode of [undefined, false]) {
      const { service, submitObservation } = recordingMissionControl();
      const response = await apiWith({ missionControl: service, ...(fixtureMode === undefined ? {} : { fixtureMode }) })
        .inject({ method: "POST", url: "/api/observations", payload: typed });
      expect(response.statusCode).toBe(401);
      expect(response.json()).toEqual({ status: "error", message: "Typed observations need a signed-in member." });
      expect(submitObservation).not.toHaveBeenCalled();
    }
  });

  it("answers a typed Observation from the fixture flow only when fixture mode is on, labelled as fake input", async () => {
    const { service, submitObservation } = recordingMissionControl();
    const response = await apiWith({ missionControl: service, fixtureMode: true })
      .inject({ method: "POST", url: "/api/observations", payload: typed });
    expect(response.statusCode).toBe(200);
    expect(submitObservation).toHaveBeenCalledWith(typed, "local_fixture");
    expect(response.json()).toMatchObject({
      authentication: "local_fixture",
      observation: {
        inputKind: "deterministic_fixture",
        inputLabel: "DETERMINISTIC FAKE INPUT",
        countsAsGenuinePhysicalObservation: false,
      },
    });
  });

  it("keeps a configured sign-in boundary in charge whatever the flag says", async () => {
    for (const fixtureMode of [false, true]) {
      const authentication: InteractiveAuthenticationBoundary = {
        authenticateInteractive: async ({ accessToken }) => {
          if (accessToken !== "good") throw new Error("refused");
        },
      };
      const { service, submitObservation } = recordingMissionControl();
      const api = apiWith({ missionControl: service, authentication, fixtureMode });
      const anonymous = await api.inject({ method: "POST", url: "/api/observations", payload: typed });
      expect(anonymous.statusCode).toBe(401);
      expect(anonymous.json()).toEqual({ status: "error", message: "Authentication or principal authorization failed" });
      const signedIn = await api.inject({
        method: "POST", url: "/api/observations", payload: typed, headers: { authorization: "Bearer good" },
      });
      expect(signedIn.statusCode).toBe(200);
      expect(signedIn.json()).toMatchObject({
        authentication: "authenticated",
        observation: { inputKind: "deterministic_fixture", countsAsGenuinePhysicalObservation: false },
      });
      expect(submitObservation).toHaveBeenCalledTimes(1);
    }
  });

  it("leaves the member path unchanged: a member of the World sends, anyone else is refused", async () => {
    for (const fixtureMode of [undefined, true]) {
      const canOperate = vi.fn(async (token: string | undefined) => token === "member");
      const users = { canOperate } as unknown as UserWorldsService;
      const { service, submitObservation } = recordingMissionControl();
      const api = apiWith({
        missionControl: service,
        users,
        showcaseEnvironmentId: LOCAL_MISSION_CONTROL_SCOPE.environmentId,
        ...(fixtureMode === undefined ? {} : { fixtureMode }),
      });
      const anonymous = await api.inject({ method: "POST", url: "/api/observations", payload: typed });
      expect(anonymous.statusCode).toBe(401);
      expect(anonymous.json()).toEqual({ status: "error", message: "Sign in as a member of this world to send it an observation." });
      const member = await api.inject({
        method: "POST", url: "/api/observations", payload: typed, headers: { authorization: "Bearer member" },
      });
      expect(member.statusCode).toBe(200);
      expect(member.json()).toMatchObject({
        authentication: "authenticated",
        observation: { inputKind: "deterministic_fixture", countsAsGenuinePhysicalObservation: false },
      });
      expect(submitObservation).toHaveBeenCalledTimes(1);
      expect(submitObservation).toHaveBeenCalledWith(typed, "authenticated");
    }
  });

  it("says fixtureMode in /api/config only when the fixture flow is reachable, and leaves /health as it was", async () => {
    const off = apiWith();
    expect((await off.inject({ method: "GET", url: "/api/config" })).json()).toEqual({ auth: null });
    const on = apiWith({ fixtureMode: true });
    expect((await on.inject({ method: "GET", url: "/api/config" })).json()).toEqual({ auth: null, fixtureMode: true });
    // The flag is on but the fixture flow can't be reached behind a sign-in boundary or the member check: not said.
    const authentication: InteractiveAuthenticationBoundary = { authenticateInteractive: async () => undefined };
    expect((await apiWith({ fixtureMode: true, authentication }).inject({ method: "GET", url: "/api/config" })).json())
      .toEqual({ auth: null });
    const users = { canOperate: async () => false } as unknown as UserWorldsService;
    expect((await apiWith({ fixtureMode: true, users, showcaseEnvironmentId: LOCAL_MISSION_CONTROL_SCOPE.environmentId })
      .inject({ method: "GET", url: "/api/config" })).json()).toEqual({ auth: null });
    const analytics = { appMonitorId: "monitor-1", region: "us-east-1" };
    expect((await apiWith({ analytics }).inject({ method: "GET", url: "/api/config" })).json()).toEqual({ auth: null, analytics });
    const health = { status: "ok", service: "dead-reckoning-api", execution: "bounded-request" };
    expect((await off.inject({ method: "GET", url: "/health" })).json()).toEqual(health);
    expect((await on.inject({ method: "GET", url: "/health" })).json()).toEqual(health);
  });

  it("keeps the public World view, which reads real records, reachable with no boundary and the flag off", async () => {
    const world = { getWorld: async () => ({ status: "ready" }) } as unknown as WorldService;
    const response = await apiWith({ world }).inject({ method: "GET", url: "/api/world" });
    expect(response.statusCode).toBe(200);
  });
});
