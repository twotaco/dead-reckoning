import { describe, expect, it } from "vitest";

import { deviceForDraft } from "./user-worlds.js";

describe("deviceForDraft", () => {
  it("says what the Mate's device is and what it can do, so a draft gives it only real abilities", () => {
    expect(deviceForDraft("Living room bulb", {
      manufacturer: "TP-Link", model: "Tapo L530E",
      capabilities: [{ summary: "Whether the light is on or off." }, {}, { summary: " Set the light's colour. " }],
    })).toBe("Living room bulb (TP-Link Tapo L530E). It can: Whether the light is on or off. Set the light's colour.");
    expect(deviceForDraft("Box", { manufacturer: "Acme", model: "One", capabilities: [] })).toBe("Box (Acme One).");
  });
});
