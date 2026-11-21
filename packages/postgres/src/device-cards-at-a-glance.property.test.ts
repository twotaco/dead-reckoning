import * as fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const seed = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  environment: "f6f357b8-490c-437a-83ea-f0fb88a421de",
  owner: "f3986a6d-7f37-4da6-aa4a-b0dc74d696dc",
});
const DEVICE = "7f000000-0000-4000-8000-0000000000b1";
const STATES = {
  in_use: { owner_enabled: true, hidden_by_owner: false },
  not_using: { owner_enabled: false, hidden_by_owner: false },
  not_on_device: { owner_enabled: false, hidden_by_owner: true },
} as const;

describeDatabase("PostgreSQL: device cards at a glance (properties)", () => {
  let pool: Pool;
  const names = ["tuya.event.doorbell", "tuya.action.remote-unlock"] as const;

  async function setUse(name: string, use: string): Promise<void> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL ROLE dead_reckoning_runtime");
      await client.query("SELECT set_config('app.principal_id', $1, true)", [seed.owner]);
      await client.query("SELECT set_config('app.principal_type', 'interactive_user', true)");
      await client.query("SELECT set_config('app.organization_id', $1, true)", [seed.organization]);
      await client.query("SELECT set_config('app.environment_ids', $1, true)", [JSON.stringify([seed.environment])]);
      await client.query("SELECT set_config('app.operation', 'action_approval', true)");
      await client.query("SELECT app.set_capability_use($1, $2, $3, $4)", [seed.environment, DEVICE, name, use]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
  const clear = async () => {
    await pool.query("DELETE FROM app.provider_capability WHERE provider_id = $1", [DEVICE]);
    await pool.query("DELETE FROM app.installed_device WHERE provider_id = $1", [DEVICE]);
    await pool.query("DELETE FROM app.provider WHERE id = $1", [DEVICE]);
  };

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 3 });
    await clear();
    await pool.query(`INSERT INTO app.provider (id, organization_id, environment_id, kind, display_alias, status)
                      VALUES ($1, $2, $3, 'installed_device', 'Glance property device', 'inactive')`, [DEVICE, seed.organization, seed.environment]);
    await pool.query(`INSERT INTO app.installed_device (provider_id, organization_id, environment_id, device_model_id)
                      VALUES ($1, $2, $3, (SELECT id FROM catalog.device_model WHERE slug = 'tuya-door-lock'))`, [DEVICE, seed.organization, seed.environment]);
    await pool.query(`INSERT INTO app.provider_capability (organization_id, environment_id, provider_id, name, kind)
                      VALUES ($1, $2, $3, $4, 'read'), ($1, $2, $3, $5, 'physical_action')`, [seed.organization, seed.environment, DEVICE, names[0], names[1]]);
  });
  afterAll(async () => { await clear(); await pool.end(); });

  // Property 1: For any capability and any sequence of Use_States, the two columns always read back as exactly one of the three states in the design's table.
  // Validates: Requirements 7.1, 7.2
  it("reads back exactly the state last set, for any sequence, and leaves the other capability alone", async () => {
    const step = fc.record({ name: fc.constantFrom(...names), use: fc.constantFrom(...(Object.keys(STATES) as Array<keyof typeof STATES>)) });
    await fc.assert(fc.asyncProperty(fc.array(step, { minLength: 1, maxLength: 8 }), async (steps) => {
      for (const name of names) await setUse(name, "in_use");
      const expected = new Map<string, keyof typeof STATES>(names.map((name) => [name, "in_use"]));
      for (const { name, use } of steps) {
        await setUse(name, use);
        expected.set(name, use);
      }
      for (const name of names) {
        const row = (await pool.query("SELECT owner_enabled, hidden_by_owner FROM app.provider_capability WHERE provider_id = $1 AND name = $2", [DEVICE, name])).rows[0];
        expect(row).toEqual(STATES[expected.get(name)!]);
      }
    }), { numRuns: 25 });
  });
});
