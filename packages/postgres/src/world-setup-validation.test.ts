import { describe, expect, it } from "vitest";

import { WorldSetupError, validateCharacter, validateNewDevice, validateNewMate } from "./world-setup-repository.js";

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
    expect(() => validateNewMate({ name: "M", identitySummary: "x".repeat(2_001), traits: [] })).toThrow("Who they are must be 1 to 2000 characters.");
    expect(() => validateNewMate({ name: "M", identitySummary: "x", traits: ["t".repeat(61)] })).toThrow("Trait must be 1 to 60 characters.");
    expect(() => validateNewMate({ name: "M", identitySummary: "x", traits: Array.from({ length: 11 }, () => "t") })).toThrow("Give at most 10 traits.");
  });

  it("takes a long character: who they are up to 2,000 characters and up to ten traits", () => {
    expect(validateNewMate({ name: "M", identitySummary: "x".repeat(2_000), traits: Array.from({ length: 10 }, (_, i) => `t${i}`) }).traits).toHaveLength(10);
  });
});

describe("validateCharacter", () => {
  it("keeps a voice, a background and sample lines, trimmed, and drops the empty ones", () => {
    expect(validateCharacter({ voice: " Dry. ", background: "", sampleLines: [" One. ", "", "Two."] }))
      .toEqual({ voice: "Dry.", sampleLines: ["One.", "Two."] });
    expect(validateCharacter({})).toEqual({});
  });

  it("refuses anything over its limit with its message", () => {
    expect(() => validateCharacter({ voice: "v".repeat(1_501) })).toThrow("Voice must be at most 1500 characters.");
    expect(() => validateCharacter({ background: "b".repeat(4_001) })).toThrow("Background must be at most 4000 characters.");
    expect(() => validateCharacter({ sampleLines: ["s".repeat(301)] })).toThrow("Sample line must be at most 300 characters.");
    expect(() => validateCharacter({ sampleLines: Array.from({ length: 7 }, () => "s") })).toThrow("Give at most 6 sample lines.");
    expect(() => validateCharacter({ sampleLines: "one" })).toThrow("Sample lines must be a list.");
  });
});
