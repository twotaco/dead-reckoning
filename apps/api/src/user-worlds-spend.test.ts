import type { TenantRepositories, TenantTransactionRunner, WorkspaceSnapshot } from "@dead-reckoning/postgres";
import { describe, expect, it, vi } from "vitest";

import { createApi } from "./app.js";
import { LocalMissionControlService } from "./mission-control.js";
import { UserWorldsService, type MemberWorld, type SessionVerifier, type WorldDirectory } from "./user-worlds.js";

const ORG = "6f1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const OWNED = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4e";
const USER = "2a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c40";
const auth = { authorization: "Bearer good-token" };

const alarm = {
  day: "2026-11-17", limitTokens: 50_000, usedTokens: 61_250,
  byActor: [{ actorKind: "mate", mateId: "m1", name: "Moulder", tokens: 40_000 }, { actorKind: "director", mateId: null, name: "Director", tokens: 21_250 }],
};

function harness(role: MemberWorld["role"], snapshotMore: Partial<WorkspaceSnapshot> = { spendAlarm: alarm }, limit: number | null = 50_000) {
  const verifier: SessionVerifier = { verify: async () => ({ subject: "auth-user-1" }) };
  const worlds: MemberWorld[] = [{ userId: USER, organizationId: ORG, environmentId: OWNED, name: "Garage", description: null, experience: null, role, personal: true }];
  const snapshot = {
    environment: {
      id: OWNED, name: "Garage", description: null, experience: null, timeZone: "UTC", theme: null, themePrompt: null, scenario: "", heartbeatMinutes: null,
      moveBudget: 10, mode: "setup", hours: null, ...(limit === null ? {} : { dailySpendAlarmTokens: limit }),
    },
    channel: [], mates: [], devices: [], capabilities: [], registry: [], deviceReports: [], timeline: [], ...snapshotMore,
  } as unknown as WorkspaceSnapshot;
  const setDirector = vi.fn(async () => undefined);
  const runner: TenantTransactionRunner = {
    run: async (_context, operation) => operation({
      world: { loadWorkspace: async () => snapshot },
      worldSetup: { setDirector },
      deviceActions: { latest: async () => [], proposals: async () => [] },
    } as unknown as TenantRepositories),
  };
  const directory: WorldDirectory = { listWorlds: async () => worlds, createWorld: async () => ({ environmentId: OWNED }), proposeModel: async () => ({ id: "m" }) };
  const users = new UserWorldsService(verifier, directory, runner, { media: { videoUrl: async () => "" }, launcher: { start: async () => undefined } }, undefined);
  const api = createApi({
    missionControl: new LocalMissionControlService(), users,
    publicConfig: { supabaseUrl: "https://example.supabase.co", supabasePublishableKey: "sb_publishable_test" },
  });
  return { api, setDirector };
}

describe("the daily spend alarm in a World's view", () => {
  it("shows the owner the alarm with its figures, and the limit that was set", async () => {
    const { api } = harness("administrator");
    const view = (await api.inject({ method: "GET", url: `/api/worlds/${OWNED}`, headers: auth })).json();
    expect(view.world.spendAlarm).toEqual(alarm);
    expect(view.world.dailySpendAlarmTokens).toBe(50_000);
    await api.close();
  });

  it("shows no one else the alarm or the limit, even if the data held it", async () => {
    for (const role of ["operator", "observer"] as const) {
      const { api } = harness(role);
      const view = (await api.inject({ method: "GET", url: `/api/worlds/${OWNED}`, headers: auth })).json();
      expect(view.world, role).not.toHaveProperty("spendAlarm");
      expect(view.world, role).not.toHaveProperty("dailySpendAlarmTokens");
      expect(JSON.stringify(view), role).not.toContain("61250");
      await api.close();
    }
  });

  it("shows nothing when there is no alarm and no limit", async () => {
    const { api } = harness("administrator", { spendAlarm: null }, null);
    const view = (await api.inject({ method: "GET", url: `/api/worlds/${OWNED}`, headers: auth })).json();
    expect(view.world).not.toHaveProperty("spendAlarm");
    expect(view.world).not.toHaveProperty("dailySpendAlarmTokens");
    await api.close();
  });

  it("passes the limit to the setup as a number, as null to turn it off, or leaves it out to keep it, and never as anything else", async () => {
    const { api, setDirector } = harness("administrator");
    const put = (payload: Record<string, unknown>) => api.inject({ method: "PUT", url: `/api/worlds/${OWNED}/director`, headers: auth, payload: { scenario: "Rounds.", ...payload } });
    await put({ dailySpendAlarmTokens: 75_000 });
    await put({ dailySpendAlarmTokens: null });
    await put({});
    await put({ dailySpendAlarmTokens: "lots" });
    const sent = setDirector.mock.calls.map((call) => (call as unknown as [string, Record<string, unknown>])[1]);
    expect(sent[0]).toMatchObject({ dailySpendAlarmTokens: 75_000 });
    expect(sent[1]).toMatchObject({ dailySpendAlarmTokens: null });
    expect(sent[2]).not.toHaveProperty("dailySpendAlarmTokens");
    // A value that is not a number reaches the setup as one it refuses.
    expect(Number.isNaN(sent[3]!.dailySpendAlarmTokens)).toBe(true);
    await api.close();
  });
});
