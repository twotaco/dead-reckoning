import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

import { FIXTURE_MODE_LOG_LINE, fixtureModeFromEnvironment } from "./fixture-mode.js";

describe("ANIMATES_FIXTURE_MODE", () => {
  it("is on only for the exact value 1", () => {
    expect(fixtureModeFromEnvironment({ ANIMATES_FIXTURE_MODE: "1" })).toBe(true);
    for (const value of [undefined, "", "0", "true", "TRUE", "yes", "on", " 1", "1 ", "01", "1.0", "2"]) {
      expect(fixtureModeFromEnvironment({ ANIMATES_FIXTURE_MODE: value })).toBe(false);
    }
    expect(fixtureModeFromEnvironment({})).toBe(false);
  });

  it("logs a line that says the data is not from a real device", () => {
    expect(FIXTURE_MODE_LOG_LINE).toMatch(/^FIXTURE MODE ON/u);
    expect(FIXTURE_MODE_LOG_LINE).toContain("not from a real device");
  });
});

describe("the deployed service", () => {
  it("never sets ANIMATES_FIXTURE_MODE in the image or the service's settings", async () => {
    for (const file of ["../../../Dockerfile", "../../../infra/aws/deploy.sh", "../../../infra/aws/buildspec.yml"]) {
      const text = await readFile(new URL(file, import.meta.url), "utf8");
      expect(text, file).not.toContain("ANIMATES_FIXTURE_MODE");
    }
  });
});
