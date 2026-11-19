import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";

import { PgTenantTransactionRunner, type VerifiedPrincipalContext } from "./transaction-runner.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const seed = { organization: "70adca9e-1562-4f58-bc85-d810278f33c1", environment: "f6f357b8-490c-437a-83ea-f0fb88a421de", agent: "d504c891-d4d7-43ba-b30e-8fd9540f134b" };
const provider = "7f000000-0000-4000-8000-000000000001";
const NAME = "Tuya reading time test lock";
const asAgent: VerifiedPrincipalContext = {
  principalId: seed.agent, principalType: "background_agent", organizationId: seed.organization,
  environmentIds: [seed.environment], operation: "character_write",
};

describeDatabase("PostgreSQL: the age of a Tuya reading reaches a Mate", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;
  const ids: Record<string, string> = {};

  async function observe(type: string, key: string, sourceTime: string | null, deviceTime: string) {
    const result = await pool.query<{ id: string }>(`
      INSERT INTO app.observation (organization_id, environment_id, provider_id, provider_kind, source_identity,
        source_time_status, source_time, observation_type, fact, idempotency_key)
      VALUES ($1, $2, $3, 'installed_device', 'tuya-test', $4, $5, $6, $7::jsonb, $8) RETURNING id
    `, [seed.organization, seed.environment, provider, sourceTime === null ? "unavailable" : "available", sourceTime, type,
      JSON.stringify({ capability: type, summary: "x", deviceTime }), key]);
    return result.rows[0]!.id;
  }

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 2 });
    runner = new PgTenantTransactionRunner(pool);
    await cleanup(pool);
    await pool.query(`INSERT INTO app.provider (id, organization_id, environment_id, kind, display_alias) VALUES ($1, $2, $3, 'installed_device', $4)`,
      [provider, seed.organization, seed.environment, NAME]);
    await pool.query(`INSERT INTO app.installed_device (provider_id, organization_id, environment_id, device_model_id)
      VALUES ($1, $2, $3, (SELECT id FROM catalog.device_model WHERE slug = 'tuya-door-lock'))`, [provider, seed.organization, seed.environment]);
    for (const [name, kind] of [["tuya.event.doorbell", "read"], ["tuya.reading.battery-state", "read"]]) {
      await pool.query("INSERT INTO app.provider_capability (organization_id, environment_id, provider_id, name, kind) VALUES ($1, $2, $3, $4, $5)",
        [seed.organization, seed.environment, provider, name, kind]);
    }
    ids.event = await observe("tuya.event.doorbell", "t-event", "2026-11-19T01:00:00Z", "reported");
    ids.state = await observe("tuya.reading.battery-state", "t-state", "2026-11-19T02:00:00Z", "reported");
    ids.unknown = await observe("tuya.reading.battery-state", "t-unknown", null, "unknown");
  });

  afterAll(async () => {
    await cleanup(pool);
    await pool.end();
  });

  const read = (id: string) => runner.run(asAgent, (repositories) => repositories.channel.observation(seed.environment, id));

  it("carries the device's own time, and marks an Event from the registry", async () => {
    const event = await read(ids.event!);
    expect(event).toMatchObject({ sourceTime: "2026-11-19T01:00:00.000Z", event: true });
    const state = await read(ids.state!);
    expect(state?.sourceTime).toBe("2026-11-19T02:00:00.000Z");
    expect(state).not.toHaveProperty("event");
  });

  it("has no source time when the device gave none", async () => {
    expect(await read(ids.unknown!)).not.toHaveProperty("sourceTime");
  });

  it("reads the Director's shared readings with the same fields (newest first, and this one had no device time)", async () => {
    const shared = await runner.run(asAgent, (repositories) => repositories.channel.sharedReadings(seed.environment));
    const mine = shared.find((reading) => reading.providerId === provider);
    expect(mine?.id).toBe(ids.unknown);
    expect(mine).not.toHaveProperty("sourceTime");
  });
});

async function cleanup(pool: Pool): Promise<void> {
  await pool.query("DELETE FROM app.observation WHERE provider_id = $1", [provider]);
  await pool.query("DELETE FROM app.provider_capability WHERE provider_id = $1", [provider]);
  await pool.query("DELETE FROM app.installed_device WHERE provider_id = $1", [provider]);
  await pool.query("DELETE FROM app.provider WHERE id = $1", [provider]);
}
