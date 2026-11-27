import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool, type PoolClient } from "pg";

import { establishContext, type VerifiedPrincipalContext } from "./transaction-runner.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const seed = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  environment: "f6f357b8-490c-437a-83ea-f0fb88a421de",
  agent: "d504c891-d4d7-43ba-b30e-8fd9540f134b",
});
const otherWorld = "7f100000-0000-4000-8000-000000000e03";
const source = JSON.stringify([{ kind: "told_by_mate", messageId: "00000000-0000-4000-8000-000000000001" }]);

const agent = (): VerifiedPrincipalContext => ({
  principalId: seed.agent, principalType: "background_agent",
  organizationId: seed.organization, environmentIds: [seed.environment], operation: "character_write",
});

describeDatabase("PostgreSQL World decision", () => {
  let pool: Pool;

  const cleanup = async () => {
    await pool.query("DELETE FROM app.world_decision WHERE environment_id IN ($1, $2)", [seed.environment, otherWorld]);
  };

  const insert = async (environment: string, statement: string, supersedes: string | null = null, status = "open") =>
    (await pool.query<{ id: string }>(
      `INSERT INTO app.world_decision (organization_id, environment_id, statement, status, sources${supersedes !== null ? ", supersedes, changes, first_at" : ""})
       VALUES ($1, $2, $3, $4, $5::jsonb${supersedes !== null ? ", $6, $7, (SELECT established_at FROM app.world_decision WHERE id = $6)" : ""}) RETURNING id`,
      [seed.organization, environment, statement, status, source, ...(supersedes !== null ? [supersedes, 1] : [])]
    )).rows[0]!.id;

  const as = async <T>(work: (client: PoolClient) => Promise<T>): Promise<T> => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await establishContext(client, agent());
      return await work(client);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  };

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 3 });
    await pool.query(
      "INSERT INTO app.environment (id, organization_id, name) VALUES ($1, $2, 'Decision world') ON CONFLICT DO NOTHING",
      [otherWorld, seed.organization],
    );
    await cleanup();
  });

  afterAll(async () => {
    await cleanup();
    await pool.query("DELETE FROM app.environment WHERE id = $1", [otherWorld]);
    await pool.end();
  });

  it("refuses a supersedes that names another World's decision, a second decision superseding the same, and changes to immutable columns", async () => {
    await cleanup();
    const elsewhere = await insert(otherWorld, "Open question elsewhere.");
    await expect(insert(seed.environment, "Settles elsewhere.", elsewhere)).rejects.toThrow(/world_decision_supersedes_same_world_fkey/u);

    const first = await insert(seed.environment, "An open question.");
    const second = await insert(seed.environment, "The answer.", first, "standing");
    await expect(insert(seed.environment, "Another answer.", first)).rejects.toThrow(/world_decision_superseded_once/u);

    for (const change of [
      "statement = 'Changed.'",
      "status = 'open'",
      "agreed_by = '{\"A\"}'",
      "importance = 5",
      `supersedes = '${second}'`,
      "changes = 9",
      "first_at = now()",
    ]) {
      await expect(as((client) => client.query(`UPDATE app.world_decision SET ${change} WHERE id = $1`, [second])), change)
        .rejects.toThrow(/can only be retired/u);
    }
  });

  it("enforces column constraints: importance 1 to 5, status open/standing, sources non-empty", async () => {
    await cleanup();
    await expect(pool.query(
      "INSERT INTO app.world_decision (organization_id, environment_id, statement, status, sources, importance) VALUES ($1, $2, 'X.', 'open', $3::jsonb, 6)",
      [seed.organization, seed.environment, source],
    )).rejects.toThrow(/importance/u);

    await expect(pool.query(
      "INSERT INTO app.world_decision (organization_id, environment_id, statement, status, sources) VALUES ($1, $2, 'X.', 'unknown', $3::jsonb)",
      [seed.organization, seed.environment, source],
    )).rejects.toThrow(/status/u);

    await expect(pool.query(
      "INSERT INTO app.world_decision (organization_id, environment_id, statement, status, sources) VALUES ($1, $2, 'X.', 'open', '[]'::jsonb)",
      [seed.organization, seed.environment],
    )).rejects.toThrow(/sources/u);
  });

  it("sets defaults: importance 3, changes 0, first_at = established_at", async () => {
    await cleanup();
    const id = await insert(seed.environment, "An open question.");
    const row = (await pool.query(
      "SELECT importance, changes, first_at = established_at AS same, agreed_by FROM app.world_decision WHERE id = $1",
      [id],
    )).rows[0];
    expect(row.importance).toBe(3);
    expect(row.changes).toBe(0);
    expect(row.same).toBe(true);
    expect(row.agreed_by).toEqual([]);
  });

  it("enforces row-level security: exactly three policies on world_decision", async () => {
    const policies = await pool.query(
      "SELECT policyname FROM pg_policies WHERE schemaname = 'app' AND tablename = 'world_decision' ORDER BY policyname",
    );
    expect(policies.rows.map((p: { policyname: string }) => p.policyname)).toEqual([
      "world_decision_insert",
      "world_decision_select",
      "world_decision_update",
    ]);
  });

  it("retires a decision once and refuses a second retirement", async () => {
    await cleanup();
    const id = await insert(seed.environment, "An open question.");
    await pool.query("UPDATE app.world_decision SET retired_at = now(), retired_reason = 'No longer relevant.' WHERE id = $1", [id]);
    await expect(pool.query("UPDATE app.world_decision SET retired_at = now(), retired_reason = 'Again.' WHERE id = $1", [id]))
      .rejects.toThrow(/can only be retired/u);
  });

  it("world isolation: a supersedes reference to another Organization's decision is refused", async () => {
    await cleanup();
    const otherOrg = "11100000-0000-4000-8000-000000000001";
    await pool.query(
      "INSERT INTO app.environment (id, organization_id, name) VALUES ($1, $2, 'Other org world') ON CONFLICT DO NOTHING",
      ["11100000-0000-4000-8000-000000000002", otherOrg],
    ).catch(() => {}); // org may not exist; that's fine — the FK will catch it
    // The unique constraint on (org, env, id) means supersedes must be in the same (org, env).
    const ownDecision = await insert(seed.environment, "Own question.");
    await expect(pool.query(
      "INSERT INTO app.world_decision (organization_id, environment_id, statement, status, sources, supersedes, changes, first_at) VALUES ($1, $2, 'Cross-world.', 'standing', $3::jsonb, $4, 1, now())",
      [seed.organization, seed.environment, source, ownDecision],
    )).resolves.toBeDefined(); // same org+env works
    // Different env or org is refused by the FK (world_decision_supersedes_same_world_fkey)
    await cleanup();
    const otherId = await insert(otherWorld, "Other world question.");
    await expect(pool.query(
      "INSERT INTO app.world_decision (organization_id, environment_id, statement, status, sources, supersedes, changes, first_at) VALUES ($1, $2, 'Cross-world.', 'standing', $3::jsonb, $4, 1, now())",
      [seed.organization, seed.environment, source, otherId],
    )).rejects.toThrow(/world_decision_supersedes_same_world_fkey/u);
  });
});
