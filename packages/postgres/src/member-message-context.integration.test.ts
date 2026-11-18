import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";

import { PgTenantTransactionRunner, type VerifiedPrincipalContext } from "./transaction-runner.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const seed = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  owner: "f3986a6d-7f37-4da6-aa4a-b0dc74d696dc",
  agent: "d504c891-d4d7-43ba-b30e-8fd9540f134b",
});
const world = "7f100000-0000-4000-8000-000000000e14";
const otherWorld = "7f100000-0000-4000-8000-000000000e15";
const mate = "7f100000-0000-4000-8000-000000000e16";

const agent = (environmentIds: readonly string[] = [world]): VerifiedPrincipalContext => ({
  principalId: seed.agent, principalType: "background_agent", organizationId: seed.organization, environmentIds, operation: "character_write",
});

describeDatabase("PostgreSQL: what a member's message names and where it stands", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;

  const cleanup = async () => {
    await pool.query("DELETE FROM app.channel_message WHERE environment_id = ANY($1::uuid[])", [[world, otherWorld]]);
    await pool.query("DELETE FROM app.observation WHERE provider_id = '7f100000-0000-4000-8000-000000000e17'");
    await pool.query("DELETE FROM app.provider WHERE id = '7f100000-0000-4000-8000-000000000e17'");
    await pool.query("DELETE FROM app.mate WHERE id = $1", [mate]);
  };

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 3 });
    runner = new PgTenantTransactionRunner(pool);
    for (const id of [world, otherWorld]) {
      await pool.query("INSERT INTO app.environment (id, organization_id, name) VALUES ($1::uuid, $2, 'Member context test ' || $1::text) ON CONFLICT DO NOTHING", [id, seed.organization]);
      await pool.query(`
        INSERT INTO app.service_principal_environment (organization_id, service_principal_id, environment_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING
      `, [seed.organization, seed.agent, id]);
    }
    await cleanup();
    await pool.query(`
      INSERT INTO app.mate (id, organization_id, environment_id, display_name, profile, continuity)
      VALUES ($1, $2, $3, 'Named', '{}'::jsonb, '{}'::jsonb)
    `, [mate, seed.organization, world]);
  });

  afterAll(async () => {
    await cleanup();
    await pool.query("DELETE FROM app.service_principal_environment WHERE environment_id = ANY($1::uuid[])", [[world, otherWorld]]);
    await pool.query("DELETE FROM app.environment WHERE id = ANY($1::uuid[])", [[world, otherWorld]]);
    await pool.end();
  });

  it("names the Mates a message names, and finds the same member's previous message and no one else's", async () => {
    // A member's line is written by the member's own session, so the test writes it directly.
    const post = async (senderKind: "member" | "director", body: string, addressee: string[] = [], environmentId = world) => {
      const result = await pool.query(`
        INSERT INTO app.channel_message (organization_id, environment_id, sender_kind, sender_user_id, sender_label, addressee_mate_ids, wake_reason, body)
        VALUES ($1, $2, $3, $4, $5, $6::uuid[], 'none', $7) RETURNING id, sequence
      `, [seed.organization, environmentId, senderKind, senderKind === "member" ? seed.owner : null, senderKind === "member" ? "Owner" : "Director", addressee, body]);
      return { id: String(result.rows[0].id), sequence: Number(result.rows[0].sequence) };
    };
    const first = await post("member", "Member context one");
    const direction = await post("director", "Member context direction");
    const second = await post("member", "Member context two", [mate]);

    const read = (id: string, environmentId = world, context = agent()) =>
      runner.run(context, (repositories) => repositories.channel.memberMessageContext(environmentId, id));
    expect(await read(first.id)).toEqual({ addresseeMateIds: [], previous: null });
    expect(await read(second.id)).toEqual({
      addresseeMateIds: [mate], previous: { sequence: first.sequence, at: expect.any(String) },
    });
    // Only a member's message has a context.
    expect(await read(direction.id)).toBeNull();
  });

  it("does not read a message of another World", async () => {
    const elsewhere = await pool.query(`
      INSERT INTO app.channel_message (organization_id, environment_id, sender_kind, sender_user_id, sender_label, wake_reason, body)
      VALUES ($1, $2, 'member', $3, 'Owner', 'none', 'Member context elsewhere') RETURNING id
    `, [seed.organization, otherWorld, seed.owner]).then((result) => ({ id: String(result.rows[0].id) }));
    expect(await runner.run(agent(), (repositories) => repositories.channel.memberMessageContext(world, elsewhere.id))).toBeNull();
    await expect(runner.run(agent(), (repositories) => repositories.channel.memberMessageContext(otherWorld, elsewhere.id))).rejects.toThrow();
  });

  it("reads what one device reported between two times, newest ten first-cut and oldest first, and no other World's", async () => {
    const provider = "7f100000-0000-4000-8000-000000000e17";
    const insertReading = (at: string) => pool.query(`
      INSERT INTO app.observation (organization_id, environment_id, provider_id, provider_kind, source_identity, source_time_status,
        observation_type, fact, idempotency_key, received_at)
      VALUES ($1, $2, $3, 'installed_device', 'readings-test', 'unavailable', 'reading', '{}'::jsonb, $4, $5)
    `, [seed.organization, world, provider, `readings-test-${at}`, at]);
    await pool.query(`
      INSERT INTO app.provider (id, organization_id, environment_id, kind, display_alias) VALUES ($1, $2, $3, 'installed_device', 'Readings test')
      ON CONFLICT DO NOTHING
    `, [provider, seed.organization, world]);
    for (const at of ["2026-11-01T10:00:00Z", "2026-11-01T11:00:00Z", "2026-11-01T12:00:00Z", "2026-11-01T13:00:00Z"]) await insertReading(at);
    const read = (after: string | null, upTo: string, limit?: number, environmentId = world, context = agent()) =>
      runner.run(context, (repositories) => repositories.channel.readingsBetween(environmentId, provider, after, upTo, limit));
    const hours = (rows: readonly { at: string }[]) => rows.map((row) => new Date(row.at).getUTCHours());
    expect(hours(await read("2026-11-01T10:00:00Z", "2026-11-01T12:00:00Z"))).toEqual([11, 12]);
    expect(hours(await read(null, "2026-11-01T13:00:00Z"))).toEqual([10, 11, 12, 13]);
    expect(hours(await read(null, "2026-11-01T13:00:00Z", 2))).toEqual([12, 13]);
    expect(await read("2026-11-01T13:00:00Z", "2026-11-01T14:00:00Z")).toEqual([]);
    await expect(read(null, "2026-11-01T13:00:00Z", 10, otherWorld)).rejects.toThrow();
    expect(await runner.run(agent([otherWorld]), (repositories) => repositories.channel.readingsBetween(otherWorld, provider, null, "2026-11-02T00:00:00Z"))).toEqual([]);
  });
});
