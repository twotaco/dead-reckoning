import {
  WorldSetupError,
  deviceTriggers,
  type TenantRepositories,
  type TenantTransactionRunner,
  type VerifiedPrincipalContext,
  type WorkspaceSnapshot,
} from "@dead-reckoning/postgres";
import { describe, expect, it, vi } from "vitest";

import { PgWorldService } from "./animates-world.js";
import { createApi } from "./app.js";
import { LocalMissionControlService } from "./mission-control.js";
import { UserWorldsService, type MemberWorld, type SessionVerifier, type WorldDirectory } from "./user-worlds.js";

// A made-up World with one smoke alarm, its owner, and the public viewer.
const ORG = "d2700000-0000-4000-8000-000000000001";
const WORLD = "d2700000-0000-4000-8000-000000000002";
const OTHER_WORLD = "d2700000-0000-4000-8000-000000000003";
const ALARM = "d2700000-0000-4000-8000-000000000021";
const VIEWER = "d2700000-0000-4000-8000-000000000013";
const STATE = "tuya.reading.alarm-state";
const BATTERY = "tuya.reading.battery";
const PERCENT = "tuya.reading.battery-percentage";
const SMOKE = "tuya.reading.smoke-level";

const SMOKE_ALARM_DEFINITIONS = [
  { name: STATE, kind: "read", summary: "Smoke alarm state",
    trigger: { kind: "value", watch: ["alarm"], options: ["alarm", "normal"], summary: "The alarm is sounding.", cleared: "The alarm stopped." } },
  { name: SMOKE, kind: "read", summary: "Smoke level", trigger: { kind: "threshold", above: 0 } },
  { name: BATTERY, kind: "read", summary: "Battery state",
    trigger: { kind: "value", watch: ["low"], options: ["low", "middle", "high"], summary: "The battery is low.", cleared: "The battery is no longer low." } },
  { name: PERCENT, kind: "read", summary: "Battery percentage", trigger: { kind: "threshold", below: 20 } },
  { name: "tuya.reading.self-test", kind: "read", summary: "Self-test result" },
];

describe("what each trigger watches for, in plain words (Requirement 4.1)", () => {
  const all = new Set(["a", "b", "c", "d", "e", "f"]);
  const one = (trigger: unknown, setting?: unknown) =>
    deviceTriggers([{ name: "a", summary: "A", trigger }], setting === undefined ? {} : { a: setting }, all)[0]!;

  it("says each kind in its own words, with the owner's settings in force", () => {
    expect(one({ kind: "threshold", above: 0 }).watches).toBe("Above 0");
    expect(one({ kind: "threshold", below: 20 }).watches).toBe("Below 20");
    expect(one({ kind: "threshold", below: 2, above: 30 }).watches).toBe("Below 2 or above 30");
    expect(one({ kind: "value", watch: ["alarm"], summary: "s", cleared: "c" }).watches).toBe("When it is alarm");
    expect(one({ kind: "value", watch: ["low"], options: ["low", "middle", "high"] }, { values: ["low", "middle"] }).watches)
      .toBe("When it is low or middle");
    expect(one({ kind: "value" }).watches).toBe("When it changes");
    expect(one({ kind: "event", summary: "Knocked." }).watches).toBe("Every time");
  });

  it("applies the owner's limits over the registry's, and ignores a setting that doesn't fit the kind or is malformed", () => {
    expect(one({ kind: "threshold", below: 20 }, { below: 10 }).watches).toBe("Below 10");
    expect(one({ kind: "threshold", below: 20 }, { above: 80 }).watches).toBe("Below 20 or above 80");
    expect(one({ kind: "threshold", below: 20 }, { values: ["x"] }).watches).toBe("Below 20");
    expect(one({ kind: "threshold", below: 20 }, { below: "ten" }).watches).toBe("Below 20");
    expect(one({ kind: "value", watch: ["low"] }, { values: [] }).watches).toBe("When it is low");
    expect(one({ kind: "value", watch: ["low"] }, { below: 3 }).watches).toBe("When it is low");
  });

  it("gives the registry's default for each kind, the owner's setting or null, and whether it is on", () => {
    expect(one({ kind: "threshold", below: 2, above: 30 })).toMatchObject({ kind: "threshold", default: { below: 2, above: 30 }, yours: null, enabled: true });
    expect(one({ kind: "value", watch: ["alarm"], options: ["alarm", "normal"] }, { enabled: false }))
      .toMatchObject({ kind: "value", default: { values: ["alarm"] }, options: ["alarm", "normal"], yours: { enabled: false }, enabled: false });
    expect(one({ kind: "value" })).toMatchObject({ default: { values: [] } });
    expect(one({ kind: "value" })).not.toHaveProperty("options");
    expect(one({ kind: "event" })).toMatchObject({ kind: "event", default: {}, enabled: true });
  });

  it("leaves out a capability with no trigger or a malformed one, one not on the device or hidden, and a second definition of one name", () => {
    const triggers = deviceTriggers([
      { name: "a", summary: "First", trigger: { kind: "threshold", above: 1 } },
      { name: "a", summary: "Second", trigger: { kind: "threshold", above: 2 } },
      { name: "b", summary: "No trigger" },
      { name: "c", summary: "Odd trigger", trigger: { kind: "sometimes" } },
      { name: "z", summary: "Not on it", trigger: { kind: "event" } },
    ], null, new Set(["a", "b", "c"]));
    expect(triggers).toEqual([expect.objectContaining({ capability: "a", label: "First", watches: "Above 1" })]);
  });
});

function snapshot(): WorkspaceSnapshot {
  const triggers = deviceTriggers(SMOKE_ALARM_DEFINITIONS, { [BATTERY]: { values: ["high"] } },
    new Set([STATE, SMOKE, BATTERY, PERCENT, "tuya.reading.self-test"]));
  return {
    environment: { id: WORLD, slug: "cottage", name: "Cottage", description: null, experience: null, timeZone: "UTC", theme: null,
      themePrompt: null, scenario: "", heartbeatMinutes: null, moveBudget: 10, spendAlarm: null, mode: "live", hours: null,
      createdAt: "2026-11-20T00:00:00.000Z", channelPublicFrom: "2026-11-20T00:00:00.000Z" },
    channel: [], people: [], mates: [], deviceReports: [], timeline: [],
    devices: [{
      providerId: ALARM, alias: "Hall smoke alarm", placement: null, status: "active", paused: false, modelId: "model-smoke",
      partModelIds: [], controller: null, heldController: null, gateway: null, found: null, triggers,
    }],
    capabilities: [STATE, SMOKE, BATTERY, PERCENT].map((name) => ({
      providerId: ALARM, name, kind: "read", status: "available", observedResult: null, ownerEnabled: true, readingAt: null,
      readingTimeUnknown: false, hidden: false, latestValue: null,
    })),
    registry: [{ id: "model-smoke", slug: "tuya-smoke-alarm", manufacturer: "Tuya", model: "Smoke alarm", category: "Alarm", type: "alarm",
      connectionType: "local_bridge", connectionDetail: null, notes: null, connections: [], origin: "curated", provenCapabilities: 0,
      capabilities: SMOKE_ALARM_DEFINITIONS }],
  } as unknown as WorkspaceSnapshot;
}

describe("the owner's trigger route (Requirements 4.3 to 4.7)", () => {
  const verifier: SessionVerifier = { verify: async (token) => ({ subject: token }) };
  const member = (role: MemberWorld["role"]): MemberWorld =>
    ({ userId: "u", organizationId: ORG, environmentId: WORLD, slug: "cottage", name: "Cottage", description: null, experience: null, role, personal: true });

  function api(role: MemberWorld["role"], refusal?: WorldSetupError) {
    const setTriggerSetting = vi.fn(async () => { if (refusal !== undefined) throw refusal; });
    const contexts: string[] = [];
    const runner: TenantTransactionRunner = {
      run: async (context, operation) => {
        contexts.push(context.operation);
        return operation({
          world: { loadWorkspace: async () => snapshot() },
          worldSetup: { setTriggerSetting, spendWarning: async () => null },
          deviceActions: { latest: async () => [], proposals: async () => [] },
          people: { own: async () => null },
          channel: { clipIds: async () => new Set<string>() },
        } as unknown as TenantRepositories);
      },
    };
    const directory = { listWorlds: async (subject: string) => (subject === "good" ? [member(role)] : []) } as unknown as WorldDirectory;
    const users = new UserWorldsService(verifier, directory, runner);
    return { app: createApi({ missionControl: new LocalMissionControlService(), users }), setTriggerSetting, contexts };
  }
  const url = (world = WORLD, device = ALARM, name = BATTERY) => `/api/worlds/${world}/devices/${device}/triggers/${name}`;
  const auth = { authorization: "Bearer good" };

  it("saves a setting and resets one with {}, in the owner's approval transaction, and answers with the World view's triggers", async () => {
    const owner = api("administrator");
    const saved = await owner.app.inject({ method: "PUT", url: url(), headers: auth, payload: { values: ["high"], enabled: true } });
    expect(saved.statusCode).toBe(200);
    const reset = await owner.app.inject({ method: "PUT", url: url(WORLD, ALARM, PERCENT), headers: auth, payload: {} });
    expect(reset.statusCode).toBe(200);
    expect(owner.setTriggerSetting.mock.calls).toEqual([
      [WORLD, ALARM, BATTERY, { values: ["high"], enabled: true }],
      [WORLD, ALARM, PERCENT, {}],
    ]);
    expect(owner.contexts.filter((operation) => operation === "action_approval")).toHaveLength(2);
    const triggers = saved.json().smallWorld.devices[0].triggers;
    expect(triggers).toEqual([
      { capability: STATE, label: "Smoke alarm state", kind: "value", watches: "When it is alarm", default: { values: ["alarm"] },
        yours: null, options: ["alarm", "normal"], enabled: true },
      { capability: SMOKE, label: "Smoke level", kind: "threshold", watches: "Above 0", default: { above: 0 }, yours: null, enabled: true },
      { capability: BATTERY, label: "Battery state", kind: "value", watches: "When it is high", default: { values: ["low"] },
        yours: { values: ["high"] }, options: ["low", "middle", "high"], enabled: true },
      { capability: PERCENT, label: "Battery percentage", kind: "threshold", watches: "Below 20", default: { below: 20 }, yours: null, enabled: true },
    ]);
    await owner.app.close();
  });

  it("refuses a member who is not the owner, and a signed-out visitor, without reaching the database", async () => {
    for (const role of ["operator", "observer"] as const) {
      const other = api(role);
      expect((await other.app.inject({ method: "PUT", url: url(), headers: auth, payload: { enabled: false } })).statusCode).toBe(403);
      expect(other.setTriggerSetting).not.toHaveBeenCalled();
      await other.app.close();
    }
    const owner = api("administrator");
    expect((await owner.app.inject({ method: "PUT", url: url(), payload: { enabled: false } })).statusCode).toBe(401);
    expect((await owner.app.inject({ method: "PUT", url: url(OTHER_WORLD), headers: auth, payload: { enabled: false } })).statusCode).toBe(404);
    expect(owner.setTriggerSetting).not.toHaveBeenCalled();
    await owner.app.close();
  });

  it("refuses a setting of the wrong shape before the database, and a bad id", async () => {
    const owner = api("administrator");
    for (const payload of [[], { enabled: "yes" }, { below: "10" }, { above: null }, { values: "low" }, { values: [3] }, { limit: 3 }]) {
      const answer = await owner.app.inject({ method: "PUT", url: url(), headers: auth, payload });
      expect(answer.statusCode).toBe(400);
      expect(answer.json().message).toMatch(/\.$/u);
    }
    expect((await owner.app.inject({ method: "PUT", url: url(WORLD, "not-a-device"), headers: auth, payload: {} })).statusCode).toBe(400);
    expect(owner.setTriggerSetting).not.toHaveBeenCalled();
    await owner.app.close();
  });

  it("gives the database's own words for a setting it refuses", async () => {
    const lower = api("administrator", new WorldSetupError("invalid_input", "The lower limit (30) must be under the upper one (2)."));
    const answer = await lower.app.inject({ method: "PUT", url: url(WORLD, ALARM, PERCENT), headers: auth, payload: { below: 30, above: 2 } });
    expect(answer.statusCode).toBe(400);
    expect(answer.json().message).toBe("The lower limit (30) must be under the upper one (2).");
    await lower.app.close();

    const none = api("administrator", new WorldSetupError("invalid_input", "tuya.reading.self-test has no trigger to change."));
    const unknown = await none.app.inject({ method: "PUT", url: url(WORLD, ALARM, "tuya.reading.self-test"), headers: auth, payload: { enabled: false } });
    expect(unknown.statusCode).toBe(400);
    expect(unknown.json().message).toBe("tuya.reading.self-test has no trigger to change.");
    await none.app.close();

    const owner = api("administrator", new WorldSetupError("not_authorized", "Only the owner changes when a device tells the World."));
    expect((await owner.app.inject({ method: "PUT", url: url(), headers: auth, payload: { enabled: false } })).statusCode).toBe(403);
    await owner.app.close();
  });
});

describe("the public World view has no triggers (Requirement 4.7)", () => {
  it("never gives a visitor what makes a device tell the World", async () => {
    const PUBLIC: VerifiedPrincipalContext = {
      principalId: VIEWER, principalType: "interactive_user", organizationRole: "observer",
      organizationId: ORG, environmentIds: [WORLD], operation: "tenant_read",
    };
    const repositories = {
      world: { loadWorkspace: async () => snapshot() },
      episodes: { list: async () => [] },
      deviceActions: { proposals: async () => [] },
    } as unknown as TenantRepositories;
    const runner: TenantTransactionRunner = { run: async (_context, operation) => operation(repositories) };
    const view = await new PgWorldService(runner, PUBLIC, WORLD).getWorld();
    expect(view.smallWorld.devices).toHaveLength(1);
    expect(view.smallWorld.devices[0]).not.toHaveProperty("triggers");
    expect(JSON.stringify(view)).not.toContain("\"triggers\"");
    expect(JSON.stringify(view)).not.toContain("When it is");
  });
});
