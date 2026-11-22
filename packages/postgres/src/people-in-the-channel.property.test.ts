import * as fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";

import { DISPLAY_NAME_MAX, displayNameOf } from "./people-repository.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

// Any text: short and long, with spaces and line breaks around it, and characters outside the basic plane.
const anyText = fc.oneof(
  fc.string({ unit: "grapheme", maxLength: 60 }),
  fc.tuple(fc.constantFrom("", " ", "  ", "\t", "\n "), fc.string({ unit: "grapheme", maxLength: 50 }), fc.constantFrom("", " ", "\n"))
    .map(([before, middle, after]) => `${before}${middle}${after}`),
  fc.integer({ min: 0, max: 60 }).map((count) => "x".repeat(count)),
// PostgreSQL text holds no NUL character, so the table's check can't be asked about one.
).map((value) => value.replaceAll("\u0000", ""));

describe("Property 1: a Display_Name is accepted exactly when its trimmed length is 1 to 40", () => {
  it("accepts a name exactly when it has 1 to 40 characters after trimming, and keeps it trimmed", () => {
    fc.assert(fc.property(anyText, (value) => {
      const length = [...value.trim()].length;
      const accepted = displayNameOf(value);
      expect(accepted !== null).toBe(length >= 1 && length <= DISPLAY_NAME_MAX);
      if (accepted !== null) expect(accepted).toBe(value.trim());
    }), { numRuns: 500 });
  });

  it("refuses anything that is not text", () => {
    for (const value of [null, undefined, 7, {}, ["Sam"]]) expect(displayNameOf(value)).toBeNull();
  });
});

describeDatabase("Property 1 in the table: the check agrees with the API for every name the API accepts", () => {
  let pool: Pool;
  beforeAll(() => {
    pool = new Pool({ connectionString: databaseUrl, max: 1 });
  });
  afterAll(async () => {
    await pool.end();
  });

  it("finds every accepted name within the table's check, and every refused one outside it", async () => {
    await fc.assert(fc.asyncProperty(anyText, async (value) => {
      const accepted = displayNameOf(value);
      // What the table holds is the trimmed name; the check is the one the migration declares.
      const stored = value.trim();
      const result = await pool.query<{ fits: boolean }>("SELECT length(btrim($1::text)) BETWEEN 1 AND 40 AS fits", [stored]);
      expect(result.rows[0]!.fits).toBe(accepted !== null);
    }), { numRuns: 200 });
  });
});
