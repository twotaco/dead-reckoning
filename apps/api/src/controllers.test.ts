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
