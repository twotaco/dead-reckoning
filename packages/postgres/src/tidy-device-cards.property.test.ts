import * as fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const SLUG = /^[a-z][a-z0-9-]{0,39}$/;

describeDatabase("PostgreSQL: tidy device cards (properties)", () => {
  let pool: Pool;

  /** Saves one definition on the lock's model inside a transaction that is always rolled back; returns the refusal, if any. */
  async function save(definition: Record<string, unknown>): Promise<string | null> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("UPDATE catalog.device_model SET capability_definitions = $1::jsonb, connections = '[]'::jsonb WHERE slug = 'tuya-door-lock'",
        [JSON.stringify([definition])]);
      return null;
    } catch (error) {
      return (error as Error).message;
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  }

  beforeAll(() => { pool = new Pool({ connectionString: databaseUrl, max: 2 }); });
  afterAll(async () => { await pool.end(); });

  // Property 1: A definition with no `card` is always accepted, and a `card` with a non-boolean `more` or a non-slug `group` is always refused.
  // Validates: Requirements 4.1, 4.2
  it("accepts a definition with no card, and refuses a card with a non-boolean more or a non-slug group", async () => {
    const name = fc.stringMatching(/^[a-z]{1,10}\.[a-z]{1,10}$/);
    const notBoolean = fc.oneof(fc.string(), fc.integer(), fc.constant(null), fc.array(fc.boolean(), { maxLength: 2 }));
    const notSlug = fc.string({ maxLength: 60 }).filter((text) => !SLUG.test(text));
    await fc.assert(fc.asyncProperty(name, notBoolean, notSlug, async (capability, more, group) => {
      const base = { name: capability, kind: "read", summary: "x" };
      expect(await save(base)).toBeNull();
      expect(await save({ ...base, card: { more } })).toMatch(/more/);
      expect(await save({ ...base, card: { group, groupLabel: "Label" } })).toMatch(/group/);
    }), { numRuns: 25 });
  });
});
