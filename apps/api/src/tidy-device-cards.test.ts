import type { WorkspaceSnapshot } from "@dead-reckoning/postgres";
import { describe, expect, it } from "vitest";

import { lastReachable } from "../../mission-control/src/Gateways.js";
import { GATEWAY_ONLINE_MS, projectWorld } from "./animates-world.js";
import { publicImagePath } from "./skin-images.js";

const NOW = new Date("2026-11-20T10:00:00.000Z");
const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();
const BATTERY = "tuya.reading.battery-state";
const UNLOCK = "tuya.action.remote-unlock";
const DOORBELL = "tuya.event.doorbell";

type Check = Readonly<{ capability: string; ok: boolean; result: string; reason?: string }>;

/** One lock through a Gateway, and one board's device, with a fixed clock. */
function world(gateway: { seenMinutesAgo: number | null } | null, checks: readonly Check[] | null, boardStatus = "active") {
  const lock = {
    providerId: "p-lock", alias: "Front door", placement: null, status: "inactive", paused: false, modelId: "model-lock",
    partModelIds: [], controller: null, heldController: null,
    found: checks === null ? null : {
      reportedAt: minutesAgo(1), confirmedAt: null,
      inventory: { parts: [{ model: "tuya-door-lock", candidates: [], via: "wifi", description: "Front door", checks }] },
    },
    gateway: gateway === null ? null : {
      id: "g1", name: "Study Mac", speaks: [{ protocol: "tuya-cloud", version: 1 }],
      lastSeenAt: gateway.seenMinutesAgo === null ? null : minutesAgo(gateway.seenMinutesAgo),
    },
  };
  const board = {
    providerId: "p-board", alias: "Moulder", placement: null, status: boardStatus, paused: false, modelId: "model-lock",
    partModelIds: [], controller: { board: "Pi", host: null, login: null, lastSeenAt: minutesAgo(1) }, heldController: null,
    found: { reportedAt: minutesAgo(1), confirmedAt: null, inventory: { parts: [{ model: "tuya-door-lock", candidates: [], via: "board", description: "x", checks: [] }] } },
  };
  const capability = (providerId: string, name: string, kind: string, extra: Record<string, unknown> = {}) => ({
    providerId, name, kind, status: "available" as const, observedResult: "fine", ownerEnabled: true, readingAt: null,
    readingTimeUnknown: false, ...extra,
  });
  return {
    environment: { id: "env", slug: "w", name: "W", description: null, experience: null, timeZone: "UTC", theme: null, themePrompt: null,
      scenario: "", heartbeatMinutes: null, moveBudget: 0, spendAlarm: null, mode: "setup", hours: null },
    mates: [], channel: [], deviceReports: [], timeline: [],
    devices: [lock, board],
    capabilities: [
      capability("p-lock", BATTERY, "read", { latestValue: "high" }),
      capability("p-lock", UNLOCK, "physical_action"),
      capability("p-lock", DOORBELL, "read", { hidden: true }),
      capability("p-board", BATTERY, "read"),
    ],
    registry: [{
      id: "model-lock", slug: "tuya-door-lock", manufacturer: "Tuya", model: "Lock", category: null, connectionType: null,
      connectionDetail: null, notes: null, origin: "curated", provenCapabilities: 0,
      connections: [{ via: "cloud", protocol: "tuya-cloud", reachedBy: ["gateway"] }],
      capabilities: [
        { name: BATTERY, kind: "read", summary: "Battery." },
        { name: UNLOCK, kind: "physical_action", summary: "Unlock." },
        { name: DOORBELL, kind: "read", summary: "Doorbell.", card: { more: true } },
      ],
    }],
    protocols: [],
  } as unknown as WorkspaceSnapshot;
}
const project = (snapshot: WorkspaceSnapshot) => projectWorld(snapshot, publicImagePath, NOW).smallWorld.devices;
const lockOf = (snapshot: WorkspaceSnapshot) => project(snapshot).find((device) => device.id === "p-lock")!;

describe("a Gateway device is connected while it can be reached (Requirement 1)", () => {
  const pass = [{ capability: BATTERY, ok: true, result: "high" }];
  const fail = [{ capability: BATTERY, ok: false, result: "The device did not report battery_state." }];

  it("is connected, with each capability's own status, when its Gateway is online and a check passed", () => {
    const lock = lockOf(world({ seenMinutesAgo: 2 }, pass));
    expect(lock.connected).toBe(true);
    expect(lock.capabilities.find((item) => item.name === BATTERY)).toMatchObject({ status: "available", detail: "fine" });
  });

  it("is not connected when online with only failures, offline, never seen, or never checked", () => {
    for (const snapshot of [
      world({ seenMinutesAgo: 2 }, fail),
      world({ seenMinutesAgo: GATEWAY_ONLINE_MS / 60_000 + 1 }, pass),
      world({ seenMinutesAgo: null }, pass),
      world({ seenMinutesAgo: 2 }, null),
    ]) {
      const lock = lockOf(snapshot);
      expect(lock.connected).toBe(false);
      expect(new Set(lock.capabilities.map((item) => item.status))).toEqual(new Set(["not_connected"]));
    }
  });

  it("leaves a board's device exactly as it was: active is connected, inactive is not", () => {
    expect(project(world(null, null, "active")).find((device) => device.id === "p-board")).toMatchObject({ connected: true });
    const inactive = project(world(null, null, "inactive")).find((device) => device.id === "p-board")!;
    expect(inactive.connected).toBe(false);
    expect(inactive.capabilities[0]).toMatchObject({ status: "not_connected", detail: "Not connected to Animates yet." });
  });

  it("agrees with the card's lastReachable on the same report", () => {
    for (const checks of [pass, fail, [...fail, ...pass]]) {
      const lock = lockOf(world({ seenMinutesAgo: 2 }, checks));
      expect(lock.connected).toBe(lastReachable(lock as never)?.reachable);
    }
  });
});

describe("what the card is sent (Requirements 2.4, 4, 5)", () => {
  it("never asks to confirm a Gateway device, and carries each check's reason", () => {
    const lock = lockOf(world({ seenMinutesAgo: 2 }, [{ capability: BATTERY, ok: false, result: "Login refused.", reason: "login" }]));
    expect(lock.found?.needsConfirming).toBe(false);
    expect(lock.found?.parts[0]?.checks[0]).toMatchObject({ ok: false, reason: "login" });
    expect(project(world(null, null)).find((device) => device.id === "p-board")?.found?.needsConfirming).toBe(true);
  });

  it("sends card, hidden and latestValue on each capability", () => {
    const lock = lockOf(world({ seenMinutesAgo: 2 }, [{ capability: BATTERY, ok: true, result: "high" }]));
    expect(lock.capabilities.find((item) => item.name === DOORBELL)).toMatchObject({ card: { more: true }, hidden: true, latestValue: null });
    expect(lock.capabilities.find((item) => item.name === BATTERY)).toMatchObject({ hidden: false, latestValue: "high" });
    expect(lock.capabilities.find((item) => item.name === BATTERY)).not.toHaveProperty("card");
  });
});

