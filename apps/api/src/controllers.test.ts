import { describe, expect, it } from "vitest";

import { ControllerError, parseControllerObservation, parseInventory } from "./controllers.js";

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

  it("asks the owner again when a part's check starts or stops working", () => {
    const roomba = (ok: boolean) => parseInventory({ parts: [{ via: "wifi", model: "irobot-roomba-960", description: "Roomba",
      checks: [{ capability: "local.telemetry.robot-state", ok, result: ok ? "On the dock." : "Didn't answer." }] }] });
    expect(roomba(true).signature).not.toBe(roomba(false).signature);
    // A different reading from a working part doesn't.
    const reading = (result: string) => parseInventory({ parts: [{ via: "wifi", model: "irobot-roomba-960", description: "Roomba",
      checks: [{ capability: "local.telemetry.robot-state", ok: true, result }] }] });
    expect(reading("Battery 100%.").signature).toBe(reading("Battery 82%.").signature);
  });

  it("keeps a part reached over Wi-Fi as wifi", () => {
    const inventory = parseInventory({ parts: [{ via: "wifi", model: "irobot-roomba-960", description: "Roomba at 192.168.11.50 (Wi-Fi)", checks: [] }] });
    expect(inventory.parts[0]).toMatchObject({ via: "wifi", model: "irobot-roomba-960" });
  });
});
