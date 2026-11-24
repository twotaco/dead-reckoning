import { describe, expect, it } from "vitest";

import { ROOMBA_960_BOUNDED_MOVEMENT_POLICY as POLICY, resolveMovementSettings } from "@dead-reckoning/domain";
import type { MovementCapabilityState, TenantRepositories, TenantTransactionRunner } from "@dead-reckoning/postgres";

import { createApi } from "./app.js";
import { ControllerError, ControllerService } from "./controllers.js";
import { LocalMissionControlService } from "./mission-control.js";
import { UserWorldsService } from "./user-worlds.js";
import {
  controllerMovementConfiguration,
  movementCapabilityView,
  MovementCapabilityInputError,
  parseControllerMovementStatus,
  parseOwnerMovementRequest,
  resolveOwnerMovementRequest,
} from "./movement-capability.js";

const KEY = "cd".repeat(32);
const defaults = resolveMovementSettings(POLICY, {}, null);
if (!defaults.accepted) throw new Error("defaults must resolve");

/** No movement loop has ever run on this Body. */
const noLoop = { deviceActions: { latestLoop: async () => null }, returnPolicy: { state: async () => null } };

describe("the owner's movement request", () => {
  const ok = { requestId: "req-1", enabled: true, settings: { forwardDistance: { value: 400, unit: "mm" } } };

  it("accepts finite values for settings the registry lets an owner choose", () => {
    expect(parseOwnerMovementRequest(ok, POLICY)).toEqual({
      requestId: "req-1", enabled: true, selections: { forwardDistance: { value: 400, unit: "mm" } },
    });
    expect(parseOwnerMovementRequest({ requestId: "req-2", enabled: false }, POLICY).selections).toEqual({});
  });

  it("refuses unknown fields, unknown or fixed settings, bad values and oversized bodies", () => {
    for (const bad of [
      null,
      { ...ok, extra: 1 },
      { ...ok, requestId: "has spaces" },
      { ...ok, enabled: "yes" },
      { ...ok, settings: { nonsense: { value: 1, unit: "mm" } } },
      // A fixed registry value is not the owner's to change.
      { ...ok, settings: { guardFreshness: { value: 100, unit: "ms" } } },
      { ...ok, settings: { forwardDistance: { value: Number.NaN, unit: "mm" } } },
      { ...ok, settings: { forwardDistance: { value: "400", unit: "mm" } } },
      { ...ok, settings: { forwardDistance: { value: 400, unit: "mm", more: true } } },
      { ...ok, settings: { forwardDistance: { value: 400, unit: "x".repeat(5_000) } } },
    ]) {
      expect(() => parseOwnerMovementRequest(bad, POLICY)).toThrow(MovementCapabilityInputError);
    }
  });

  it("reports the range, default and active value when a value is refused", () => {
    const request = parseOwnerMovementRequest({ requestId: "r", enabled: true, settings: { forwardDistance: { value: 5000, unit: "mm" } } }, POLICY);
    expect(() => resolveOwnerMovementRequest(POLICY, request, defaults.settings as never))
      .toThrow(/forwardDistance.*Allowed 50 to 3000 mm, default 1500, now 1500/);
    const wrongUnit = parseOwnerMovementRequest({ requestId: "r", enabled: true, settings: { forwardDistance: { value: 5, unit: "cm" } } }, POLICY);
    expect(() => resolveOwnerMovementRequest(POLICY, wrongUnit, null)).toThrow(/unit must be "mm"/);
  });

  it("resolves accepted choices into one complete snapshot", () => {
    const request = parseOwnerMovementRequest(ok, POLICY);
    const snapshot = resolveOwnerMovementRequest(POLICY, request, null);
    expect(snapshot.settings.forwardDistance).toMatchObject({ activeValue: 400, source: "owner" });
    expect(snapshot.settings.reverseDistance).toMatchObject({ activeValue: 200, source: "default" });
  });
});

describe("a board's movement status", () => {
  const report = {
    appliedRevision: 2, registryRevision: POLICY.registryRevision, driverRevision: "driver-v1", validationKey: KEY,
    compatibleReturnCapabilityId: "return-v1", readiness: "available",
    validation: { semanticKey: KEY, result: "passed", checks: [{ name: "stop", ok: true }], validatedAt: "2026-11-15T07:00:00Z" },
  };

  it("accepts a closed, bounded report", () => {
    expect(parseControllerMovementStatus(report, POLICY)).toMatchObject({
      appliedRevision: 2, readiness: "available", validationKey: KEY,
      validation: { result: "passed", validatedAt: "2026-11-15T07:00:00.000Z" },
    });
  });

  it("refuses unknown fields, bad keys, mismatched validation keys and oversized parts", () => {
    for (const bad of [
      { ...report, extra: 1 },
      { ...report, appliedRevision: -1 },
      { ...report, appliedRevision: 1.5 },
      { ...report, readiness: "great" },
      { ...report, validationKey: "short" },
      { ...report, validation: { ...report.validation, semanticKey: "ef".repeat(32) } },
      { ...report, validation: { ...report.validation, result: "maybe" } },
      { ...report, validation: { ...report.validation, validatedAt: "yesterday" } },
      { ...report, validation: { ...report.validation, checks: Array.from({ length: 30 }, () => ({ name: "a", ok: true })) } },
      { ...report, readinessFailures: Array.from({ length: 20 }, () => "x") },
      { ...report, execution: { state: "x".repeat(500) } },
      { ...report, execution: { state: "ended", at: "last week" } },
      { ...report, execution: { state: "ended", at: 5 } },
    ]) {
      expect(() => parseControllerMovementStatus(bad, POLICY)).toThrow(MovementCapabilityInputError);
    }
  });

  it("keeps when the board last updated a movement, and accepts boards that don't say", () => {
    const dated = parseControllerMovementStatus({ ...report, execution: { state: "ended", at: "2026-11-16T03:18:17Z" } }, POLICY);
    expect(dated.status).toMatchObject({ execution: { state: "ended", at: "2026-11-16T03:18:17.000Z" } });
    const undated = parseControllerMovementStatus({ ...report, execution: { state: "ended" } }, POLICY);
    expect(undated.status).toMatchObject({ execution: { state: "ended", at: null } });
  });

  it("treats a board built for another registry revision as unavailable", () => {
    const parsed = parseControllerMovementStatus({ ...report, registryRevision: "old-rev" }, POLICY);
    expect(parsed.readiness).toBe("unavailable");
    expect(parsed.status).toMatchObject({ readinessFailures: [expect.stringContaining("registry revision")] });
  });
});

describe("what an owner and a board see", () => {
  const config = (over: Record<string, unknown> = {}): MovementCapabilityState => ({
    providerId: "dev1", modelSlug: "irobot-roomba-960",
    config: {
      ownerRequestRevision: 2, enabledRequested: true, selectedSettings: {}, requestedSettings: defaults.settings as never,
      appliedRevision: 2, enabledApplied: true, activeSettings: defaults.settings as never, registryRevision: POLICY.registryRevision,
      driverRevision: "driver-v1", validationKey: KEY, validationResult: "passed", compatibleReturnCapabilityId: "return-v1",
      readiness: "available", reportedStatus: { readinessFailures: [] }, requestedAt: "2026-11-15T07:00:00.000Z",
      appliedAt: "2026-11-15T07:01:00.000Z", reportedAt: "2026-11-15T07:01:00.000Z", ...over,
    },
  });

  it("shows every registry bound with its unit and the value in force", () => {
    const view = movementCapabilityView(config());
    expect(view).toMatchObject({ supported: true, enabled: true, pending: false, exposedToMate: true });
    expect(view.settings.find((s) => s.name === "forwardDistance")).toMatchObject({
      unit: "mm", safeMinimum: 50, modelDefault: 1500, modelCeiling: 3000, activeValue: 1500, source: "default", ownerAdjustable: true, pendingValue: null,
    });
  });

  it("is pending, and not exposed, until the board applies the matching revision, and not exposed once disabled or unready", () => {
    expect(movementCapabilityView(config({ appliedRevision: 1 }))).toMatchObject({ pending: true, exposedToMate: false });
    expect(movementCapabilityView(config({ enabledRequested: false }))).toMatchObject({ enabled: false, exposedToMate: false });
    expect(movementCapabilityView(config({ readiness: "unavailable" }))).toMatchObject({ exposedToMate: false });
    expect(movementCapabilityView(config({ validationResult: "failed" }))).toMatchObject({ exposedToMate: false });
    expect(movementCapabilityView({ providerId: "d", modelSlug: "tplink-tapo-c520ws", config: null })).toMatchObject({ supported: false, settings: [] });
  });

  it("tells a board the revision to apply and the registry policy, nothing about other Bodies", () => {
    const view = controllerMovementConfiguration(config({ ownerRequestRevision: 3 }));
    expect(view).toMatchObject({ providerId: "dev1", configured: true, supported: true, revision: 3, enabled: true, appliedRevision: 2, registryRevision: POLICY.registryRevision });
    expect(controllerMovementConfiguration({ providerId: "d", modelSlug: "irobot-roomba-960", config: null })).toMatchObject({ configured: false, revision: 0 });
  });
});

describe("the controller's movement routes", () => {
  const database = { query: async () => ({ rows: [{
    principal_id: "p1", organization_id: "org1", environment_id: "env1", provider_id: "dev1" }] as never[] }) };
  const token = "t".repeat(40);

  const service = (movementCapability: Record<string, unknown>) => {
    const runner = { run: async (_context: unknown, work: (repositories: TenantRepositories) => Promise<unknown>) =>
      work({ movementCapability } as unknown as TenantRepositories) } as unknown as TenantTransactionRunner;
    return new ControllerService(database, runner);
  };

  it("reads only its own device's configuration through the board's own scope", async () => {
    const seen: string[] = [];
    const controllers = service({ controllerState: async () => { seen.push("own"); return { providerId: "dev1", modelSlug: "irobot-roomba-960", config: null }; } });
    expect(await controllers.movementConfiguration(token)).toMatchObject({ configured: false, supported: true });
    expect(seen).toEqual(["own"]);
    await expect(controllers.movementConfiguration(undefined)).rejects.toMatchObject({ code: "unauthenticated" });
  });

  it("refuses a bad report before anything is written, and writes a good one once", async () => {
    const written: unknown[] = [];
    const controllers = service({
      controllerState: async () => ({ providerId: "dev1", modelSlug: "irobot-roomba-960", config: null }),
      reportStatus: async (report: unknown) => { written.push(report); },
    });
    await expect(controllers.reportMovementStatus(token, { appliedRevision: "one" })).rejects.toBeInstanceOf(ControllerError);
    expect(written).toEqual([]);
    await controllers.reportMovementStatus(token, {
      appliedRevision: 1, registryRevision: POLICY.registryRevision, driverRevision: "driver-v1", validationKey: null,
      compatibleReturnCapabilityId: null, readiness: "unavailable",
    });
    expect(written).toHaveLength(1);
  });

  it("refuses a device model with no bounded movement", async () => {
    const controllers = service({ controllerState: async () => ({ providerId: "dev1", modelSlug: "tplink-tapo-c520ws", config: null }), reportStatus: async () => undefined });
    await expect(controllers.reportMovementStatus(token, {})).rejects.toBeInstanceOf(ControllerError);
  });
});

describe("the movement routes", () => {
  const ORG = "6f1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
  const ENV = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4e";
  const USER = "2a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c40";
  const DEVICE = "3a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c41";
  const auth = { authorization: "Bearer good-token" };

  function harness(role: "administrator" | "observer", known = true) {
    const changes: unknown[] = [];
    const contexts: { operation: string }[] = [];
    let config: MovementCapabilityState["config"] = null;
    const movementCapability = {
      state: async (): Promise<MovementCapabilityState | null> =>
        known ? { providerId: DEVICE, modelSlug: "irobot-roomba-960", config } : null,
      requestChange: async (change: { enabled: boolean; resolved: unknown }) => {
        changes.push(change);
        config = {
          ownerRequestRevision: 1, enabledRequested: change.enabled, selectedSettings: {}, requestedSettings: change.resolved as never,
          appliedRevision: 0, enabledApplied: false, activeSettings: null, registryRevision: null, driverRevision: null,
          validationKey: null, validationResult: null, compatibleReturnCapabilityId: null, readiness: null, reportedStatus: null,
          requestedAt: "2026-11-15T07:00:00.000Z", appliedAt: null, reportedAt: null,
        };
        return 1;
      },
    };
    const runner = { run: async (context: { operation: string }, work: (repositories: TenantRepositories) => Promise<unknown>) => {
      contexts.push(context);
      return work({ movementCapability, ...noLoop } as unknown as TenantRepositories);
    } } as unknown as TenantTransactionRunner;
    const users = new UserWorldsService(
      { verify: async (token) => { if (token !== "good-token") throw new Error("bad"); return { subject: "s" }; } },
      { listWorlds: async () => [{ userId: USER, organizationId: ORG, environmentId: ENV, slug: "garage", name: "Garage", description: null, experience: null, role, personal: true }],
        createWorld: async () => ({ environmentId: ENV }) },
      runner,
    );
    const api = createApi({
      missionControl: new LocalMissionControlService(), users,
      publicConfig: { supabaseUrl: "https://example.supabase.co", supabasePublishableKey: "sb_publishable_test" },
    });
    return { api, changes, contexts };
  }
  const url = `/api/worlds/${ENV}/devices/${DEVICE}/movement-capability`;

  it("saves the owner's choices as one pending request, under the setup operation", async () => {
    const { api, changes, contexts } = harness("administrator");
    const response = await api.inject({ method: "PATCH", url, headers: auth,
      payload: { requestId: "r1", enabled: true, settings: { forwardDistance: { value: 400, unit: "mm" } } } });
    expect(response.statusCode).toBe(200);
    expect(response.json().movementCapability).toMatchObject({ enabled: true, pending: true, exposedToMate: false });
    expect(changes).toHaveLength(1);
    expect(contexts.every((context) => context.operation === "tenant_admin")).toBe(true);
  });

  it("keeps the last accepted settings when the request is refused", async () => {
    const { api, changes } = harness("administrator");
    for (const payload of [
      { requestId: "r2", enabled: true, settings: { forwardDistance: { value: 5000, unit: "mm" } } },
      { requestId: "r3", enabled: true, settings: { unknown: { value: 1, unit: "mm" } } },
      { requestId: "r4", enabled: true, extra: true },
    ]) {
      const response = await api.inject({ method: "PATCH", url, headers: auth, payload });
      expect(response.statusCode).toBe(400);
    }
    expect(changes).toEqual([]);
  });

  it("shows any member the Body's settings and readiness, read-only", async () => {
    const { api, contexts } = harness("observer");
    const response = await api.inject({ method: "GET", url, headers: auth });
    expect(response.statusCode).toBe(200);
    expect(response.json().movementCapability).toMatchObject({ supported: true, readiness: expect.any(String) });
    expect(contexts.every((context) => context.operation === "tenant_read")).toBe(true);
    expect((await harness("observer", false).api.inject({ method: "GET", url, headers: auth })).statusCode).toBe(404);
    expect((await harness("observer").api.inject({ method: "GET", url })).statusCode).toBe(401);
  });

  it("is for the owner of a known device only", async () => {
    const payload = { requestId: "r5", enabled: true };
    expect((await harness("observer").api.inject({ method: "PATCH", url, headers: auth, payload })).statusCode).toBe(403);
    expect((await harness("administrator", false).api.inject({ method: "PATCH", url, headers: auth, payload })).statusCode).toBe(404);
    expect((await harness("administrator").api.inject({ method: "PATCH", url, payload })).statusCode).toBe(401);
  });
});
