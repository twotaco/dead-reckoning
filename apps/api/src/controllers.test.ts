import { describe, expect, it } from "vitest";

import type { TenantRepositories, TenantTransactionRunner } from "@dead-reckoning/postgres";

import { ControllerError, ControllerService, parseControllerObservation, parseInventory } from "./controllers.js";

describe("what a board sends", () => {
  const observation = {
    key: "1794454134730-3",
    observationType: "local.telemetry.robot-state",
    at: "2026-11-12T03:28:54Z",
    fact: { capability: "local.telemetry.robot-state", summary: "Back on the dock.", battery: 100 },
  };

  it("accepts a bounded Observation and normalizes its time", () => {
    expect(parseControllerObservation(observation)).toEqual({
      key: "1794454134730-3",
      observationType: "local.telemetry.robot-state",
      sourceTime: "2026-11-12T03:28:54.000Z",
      fact: observation.fact,
      mediaIds: [],
    });
  });

  it("refuses a missing key, an odd type, a bad time, a non-object fact, or an oversized one", () => {
    for (const bad of [
      { ...observation, key: "" },
      { ...observation, key: "has spaces" },
      { ...observation, observationType: "Robot State" },
      { ...observation, at: "yesterday" },
      { ...observation, fact: ["not", "an", "object"] },
      { ...observation, fact: { points: "x".repeat(25 * 1024) } },
    ]) {
      expect(() => parseControllerObservation(bad)).toThrow(ControllerError);
    }
  });

  // Replaced by Tidy device cards Requirement 2.1: the signature holds what is attached, never a check result.
  it("does not ask the owner again when a part's check starts or stops working", () => {
    const roomba = (ok: boolean) => parseInventory({ parts: [{ via: "wifi", model: "irobot-roomba-960", description: "Roomba",
      checks: [{ capability: "local.telemetry.robot-state", ok, result: ok ? "On the dock." : "Didn't answer." }] }] });
    expect(roomba(true).signature).toBe(roomba(false).signature);
    // A different reading from a working part doesn't.
    const reading = (result: string) => parseInventory({ parts: [{ via: "wifi", model: "irobot-roomba-960", description: "Roomba",
      checks: [{ capability: "local.telemetry.robot-state", ok: true, result }] }] });
    expect(reading("Battery 100%.").signature).toBe(reading("Battery 82%.").signature);
  });

  it("keeps a camera's facing from the board's configuration, only for a camera, without asking the owner again", () => {
    const camera = (facing: unknown, via = "camera") => parseInventory({ parts: [{ via, model: "raspberry-pi-camera", description: "Camera ov5647", facing }] });
    expect(camera("rear").parts[0]).toMatchObject({ facing: "rear" });
    expect(camera("sideways").parts[0]).not.toHaveProperty("facing");
    expect(camera("rear", "usb").parts[0]).not.toHaveProperty("facing");
    expect(camera("rear").signature).toBe(camera("forward").signature);
  });

  it("lets an Observation carry up to four of the board's stills", () => {
    const id = (n: number) => `0000000${n}-0000-4000-8000-000000000000`;
    const parsed = parseControllerObservation({ ...observation, mediaIds: [id(1), id(1), "nope", id(2), id(3), id(4), id(5)] });
    expect(parsed.mediaIds).toEqual([id(1), id(2), id(3), id(4)]);
  });

  it("stores a JPEG still under the board's World and registers it, refusing anything else", async () => {
    const stored: string[] = [];
    const registered: unknown[] = [];
    const database = { query: async () => ({ rows: [{
      principal_id: "p1", organization_id: "org1", environment_id: "env1", provider_id: "dev1" }] as never[] }) };
    const runner = { run: async (context: { operation: string }, work: (repositories: TenantRepositories) => Promise<unknown>) => {
      expect(context.operation).toBe("media_upload");
      return work({ controller: { registerStill: async (input: unknown) => { registered.push(input); } } } as unknown as TenantRepositories);
    } } as unknown as TenantTransactionRunner;
    const service = new ControllerService(database, runner, { put: async (key) => { stored.push(key); } });
    const jpeg = new Uint8Array(500).fill(7);
    jpeg[0] = 0xff; jpeg[1] = 0xd8;
    const mediaId = await service.addStill("t".repeat(43), jpeg);
    expect(stored).toEqual([`org/org1/env/env1/stills/${mediaId}.jpg`]);
    expect(registered).toMatchObject([{ mediaId, byteSize: 500 }]);
    await expect(service.addStill("t".repeat(43), new Uint8Array(500))).rejects.toThrow(ControllerError);
  });

  it("keeps a part reached over Wi-Fi as wifi", () => {
    const inventory = parseInventory({ parts: [{ via: "wifi", model: "irobot-roomba-960", description: "Roomba at 192.168.11.50 (Wi-Fi)", checks: [] }] });
    expect(inventory.parts[0]).toMatchObject({ via: "wifi", model: "irobot-roomba-960" });
  });
});

describe("a board's result (Classify outcomes from post-action evidence)", () => {
  const ACTION = "7c200000-0000-4000-8000-000000000001";
  const CLAIM = "7c200000-0000-4000-8000-000000000002";
  const scope = { context: { operation: "action_result" } } as never;
  const service = (finished: unknown[]) => new ControllerService({ query: async () => ({ rows: [] as never[] }) }, {
    run: async (_context: unknown, work: (repositories: TenantRepositories) => Promise<unknown>) =>
      work({ deviceActions: { finish: async (...args: unknown[]) => { finished.push(args); } } } as unknown as TenantRepositories),
  } as unknown as TenantTransactionRunner);
  const evidence = { capability: "tuya.action.alarm-mute", before: false, value: true, at: "2026-11-21T10:00:00Z" };

  it("passes the device's own before-and-after through, and the board's word only as a word", async () => {
    const finished: unknown[] = [];
    await service(finished).finishActionFor(scope, ACTION, { claimId: CLAIM, sent: "sent", outcome: "successful", response: { summary: "Muted.", evidence } });
    expect(finished).toEqual([[ACTION, CLAIM, { sent: "sent", outcome: "successful", response: { summary: "Muted.", evidence } }]]);
  });

  it("drops a malformed evidence object and still accepts the result", async () => {
    for (const bad of ["yes", { capability: "x.y", value: { nested: { deeper: 1 } }, at: "2026-11-21T10:00:00Z" }, { ...evidence, at: "soon" }, { ...evidence, extra: 1 }]) {
      const finished: unknown[] = [];
      await service(finished).finishActionFor(scope, ACTION, { claimId: CLAIM, sent: "sent", outcome: "successful", response: { summary: "Muted.", evidence: bad } });
      expect(finished, JSON.stringify(bad)).toEqual([[ACTION, CLAIM, { sent: "sent", outcome: "successful", response: { summary: "Muted." } }]]);
    }
  });

  it("accepts a result with no outcome word, or one it does not know, and never refuses it for that (5.7)", async () => {
    for (const outcome of [undefined, "maybe", 3]) {
      const finished: unknown[] = [];
      await service(finished).finishActionFor(scope, ACTION, { claimId: CLAIM, sent: "uncertain", outcome, response: {} });
      expect(finished).toEqual([[ACTION, CLAIM, { sent: "uncertain", response: {} }]]);
    }
    await expect(service([]).finishActionFor(scope, ACTION, { claimId: CLAIM, sent: "perhaps", response: {} })).rejects.toThrow(ControllerError);
  });
});

describe("a board's long-poll claim (A Mate knows its Body, Requirement 7.3)", () => {
  const TOKEN = "t".repeat(40);
  const board = { query: async () => ({ rows: [{ principal_id: "p", organization_id: "o", environment_id: "w", provider_id: "d" }] as never[] }) };
  /** A claim that finds an action on the `at`th look (or never), on a clock that moves only when the service pauses. */
  const service = (foundOn: number | null, failOn: number | null = null) => {
    let now = 0;
    let looks = 0;
    const paused: number[] = [];
    const runner = {
      run: async (_context: unknown, work: (repositories: TenantRepositories) => Promise<unknown>) => work({ deviceActions: { claimNext: async () => {
        looks += 1;
        if (looks === failOn) throw new Error("the database went away");
        return looks === foundOn ? { actionId: "a1", claimId: "c1", command: { action: "speak" }, requestedBy: "mate", mateName: null } : null;
      } } } as unknown as TenantRepositories),
    } as unknown as TenantTransactionRunner;
    const controllers = new ControllerService(board, runner, undefined, undefined, () => now, async (ms) => { paused.push(ms); now += ms; });
    return { controllers, paused, looks: () => looks };
  };

  it("answers at once without wait, as for an older board", async () => {
    const { controllers, paused, looks } = service(null);
    expect(await controllers.claimAction(TOKEN)).toBeNull();
    expect(await controllers.claimAction(TOKEN, "20")).toBeNull();
    expect(looks()).toBe(2);
    expect(paused).toEqual([]);
  });

  it("looks every half second until an action is queued, and answers with it at once", async () => {
    const { controllers, paused } = service(3);
    expect(await controllers.claimAction(TOKEN, 20)).toMatchObject({ actionId: "a1" });
    expect(paused).toEqual([500, 500]);
  });

  it("waits at most 50 seconds, however long it is asked to, and then answers nothing", async () => {
    // 50: one kept connection per board saves the Pi's power, and the load balancer closes a quiet one after 60 s.
    const { controllers, paused, looks } = service(null);
    expect(await controllers.claimAction(TOKEN, 600)).toBeNull();
    expect(paused.reduce((sum, ms) => sum + ms, 0)).toBeLessThanOrEqual(50_000);
    expect(looks()).toBe(101);
  });

  it("stops looking once the board has hung up, so nothing is claimed for it (fixes after review)", async () => {
    const { controllers, looks } = service(4);
    const gone = new AbortController();
    const waiting = controllers.claimAction(TOKEN, 20, gone.signal);
    gone.abort();
    expect(await waiting).toBeNull();
    // The first look had started; none after the board left, so the action queued for the fourth look stays unclaimed.
    expect(looks()).toBeLessThanOrEqual(1);
    const before = service(1);
    const left = new AbortController();
    left.abort();
    expect(await before.controllers.claimAction(TOKEN, 20, left.signal)).toBeNull();
    expect(before.looks()).toBe(0);
  });

  it("answers nothing when a look fails mid-wait, and refuses as before when the first one does", async () => {
    const midway = service(null, 2);
    expect(await midway.controllers.claimAction(TOKEN, 5)).toBeNull();
    await expect(service(null, 1).controllers.claimAction(TOKEN, 5)).rejects.toThrow("the database went away");
  });
});

describe("a board's speech loop (A Mate knows its Body, the owner's decision Q2)", () => {
  const TOKEN = "t".repeat(40);
  const board = { query: async () => ({ rows: [{ principal_id: "p", organization_id: "o", environment_id: "w", provider_id: "d" }] as never[] }) };
  it("claims only lines said aloud, or only everything else, as the board asks; anything else claims as before", async () => {
    const asked: unknown[][] = [];
    const runner = {
      run: async (_context: unknown, work: (repositories: TenantRepositories) => Promise<unknown>) =>
        work({ deviceActions: { claimNext: async (...args: unknown[]) => { asked.push(args); return null; } } } as unknown as TenantRepositories),
    } as unknown as TenantTransactionRunner;
    const controllers = new ControllerService(board, runner);
    await controllers.claimAction(TOKEN, 0, undefined, "speak");
    await controllers.claimAction(TOKEN, 0, undefined, "other");
    await controllers.claimAction(TOKEN, 0, undefined, "everything");
    await controllers.claimAction(TOKEN);
    expect(asked).toEqual([["speak"], ["other"], [], []]);
  });
});
