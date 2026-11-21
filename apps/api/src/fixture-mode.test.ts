import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

import { FIXTURE_MODE_LOG_LINE, fixtureModeFromEnvironment } from "./fixture-mode.js";

describe("ANIMATES_FIXTURE_MODE", () => {
  it("is on only for the exact value 1", () => {
    expect(fixtureModeFromEnvironment({ ANIMATES_FIXTURE_MODE: "1" })).toEqual({ fixtureMode: true });
    for (const value of [undefined, "", "0", "true", "TRUE", "yes", "on", " 1", "1 ", "01", "1.0", "2"]) {
      expect(fixtureModeFromEnvironment({ ANIMATES_FIXTURE_MODE: value })).toEqual({ fixtureMode: false });
    }
    expect(fixtureModeFromEnvironment({})).toEqual({ fixtureMode: false });
  });

  it("is ignored, with a warning, where the service runs as production or against a real database", () => {
    const database = "postgresql://database.example/app";
    const production = fixtureModeFromEnvironment({ ANIMATES_FIXTURE_MODE: "1", NODE_ENV: "production" });
    expect(production.fixtureMode).toBe(false);
    expect(production.warning).toMatch(/^ANIMATES_FIXTURE_MODE=1 IGNORED: NODE_ENV is production/u);
    const withDatabase = fixtureModeFromEnvironment({ ANIMATES_FIXTURE_MODE: "1", SUPABASE_RUNTIME_DATABASE_URL: database });
    expect(withDatabase.fixtureMode).toBe(false);
    expect(withDatabase.warning).toContain("SUPABASE_RUNTIME_DATABASE_URL is set");
    expect(fixtureModeFromEnvironment({ ANIMATES_FIXTURE_MODE: "1", NODE_ENV: "production", SUPABASE_RUNTIME_DATABASE_URL: database }))
      .toMatchObject({ fixtureMode: false, warning: expect.stringContaining("NODE_ENV is production and SUPABASE_RUNTIME_DATABASE_URL is set") });
    // A development setting with no database still turns it on; an empty database setting is no database.
    expect(fixtureModeFromEnvironment({ ANIMATES_FIXTURE_MODE: "1", NODE_ENV: "development", SUPABASE_RUNTIME_DATABASE_URL: "" }))
      .toEqual({ fixtureMode: true });
    // With the flag off there is nothing to warn about.
    expect(fixtureModeFromEnvironment({ NODE_ENV: "production", SUPABASE_RUNTIME_DATABASE_URL: database }))
      .toEqual({ fixtureMode: false });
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
