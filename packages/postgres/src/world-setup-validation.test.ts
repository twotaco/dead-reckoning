import { describe, expect, it } from "vitest";

import { WorldSetupError, validateNewDevice, validateNewMate } from "./world-setup-repository.js";

// The web app's add-device and add-Mate actions and the two draft tools all run these, so one set of rules holds.
describe("validateNewDevice", () => {
  it("trims, keeps the first six parts, and leaves a missing placement empty", () => {
    expect(validateNewDevice({ alias: " Deck cam ", model: "m", parts: ["a", "b", "c", "d", "e", "f", "g"] }))
      .toEqual({ alias: "Deck cam", placement: "", model: "m", parts: ["a", "b", "c", "d", "e", "f"] });
  });

  it("refuses a field outside the web app's lengths with its message", () => {
    for (const [input, message] of [
      [{ alias: "  ", model: "m" }, "Device name must be 1 to 60 characters."],
      [{ alias: "a", model: "" }, "Device model must be 1 to 80 characters."],
      [{ alias: "a", model: "m", placement: "p".repeat(121) }, "Placement must be at most 120 characters."],
      [{ alias: "a", model: "m", parts: [""] }, "Part must be 1 to 80 characters."],
    ] as const) {
      expect(() => validateNewDevice(input), message).toThrow(new WorldSetupError("invalid_input", message));
    }
  });
});

describe("validateNewMate", () => {
  it("trims and keeps the first six traits", () => {
    expect(validateNewMate({ name: " Pip ", identitySummary: " A light. ", traits: ["a", "b", "c", "d", "e", "f"] }))
      .toEqual({ name: "Pip", identitySummary: "A light.", traits: ["a", "b", "c", "d", "e", "f"] });
  });

  it("refuses a field outside the web app's lengths with its message", () => {
    expect(() => validateNewMate({ name: "", identitySummary: "x", traits: [] })).toThrow("Mate name must be 1 to 40 characters.");
    expect(() => validateNewMate({ name: "M", identitySummary: "x".repeat(301), traits: [] })).toThrow("Who they are must be 1 to 300 characters.");
    expect(() => validateNewMate({ name: "M", identitySummary: "x", traits: ["t".repeat(31)] })).toThrow("Trait must be 1 to 30 characters.");
  });
});
