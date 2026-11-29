import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";

import { establishContext, PgTenantTransactionRunner, type VerifiedPrincipalContext } from "./transaction-runner.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const MIGRATION = new URL("../migrations/1762100000096_episodes_tell_the_world_s_story.sql", import.meta.url);

// The seed Organization, its owner and its character agent; the Worlds and Mates here are this file's own.
const seed = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  owner: "f3986a6d-7f37-4da6-aa4a-b0dc74d696dc",
  agent: "d504c891-d4d7-43ba-b30e-8fd9540f134b",
});
const ids = Object.freeze({
  world: "e7a50000-0000-4000-8000-000000000001",
  otherWorld: "e7a50000-0000-4000-8000-000000000002",
  mate: "e7a50000-0000-4000-8000-000000000011",
  otherMate: "e7a50000-0000-4000-8000-000000000012",
});

const agent = (operation: string, environmentIds: readonly string[] = [ids.world]): VerifiedPrincipalContext => ({
  principalId: seed.agent, principalType: "background_agent", organizationId: seed.organization, environmentIds, operation,
});
const owner = (operation: string): VerifiedPrincipalContext => ({
  principalId: seed.owner, principalType: "interactive_user", organizationId: seed.organization,
  environmentIds: [ids.world], operation, organizationRole: "administrator",
});

describeDatabase("PostgreSQL: the episode job reads Thoughts, and the summary keeps its versions", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;

  const cleanup = async () => {
    await pool.query("DELETE FROM app.world_summary WHERE environment_id IN ($1, $2)", [ids.world, ids.otherWorld]);
    await pool.query("DELETE FROM app.world_summary_version WHERE environment_id IN ($1, $2)", [ids.world, ids.otherWorld]);
    await pool.query("DELETE FROM app.mate_thought WHERE environment_id IN ($1, $2)", [ids.world, ids.otherWorld]);
    await pool.query("DELETE FROM app.mate WHERE id IN ($1, $2)", [ids.mate, ids.otherMate]);
  };

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 3 });
    runner = new PgTenantTransactionRunner(pool);
    for (const [world, name] of [[ids.world, "History test world"], [ids.otherWorld, "History test other world"]] as const) {
      await pool.query("INSERT INTO app.environment (id, organization_id, name) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
        [world, seed.organization, name]);
      await pool.query(`
        INSERT INTO app.service_principal_environment (organization_id, service_principal_id, environment_id) VALUES ($1, $2, $3)
        ON CONFLICT DO NOTHING
      `, [seed.organization, seed.agent, world]);
    }
    await cleanup();
    await pool.query(`
      INSERT INTO app.mate (id, organization_id, environment_id, display_name, profile, continuity)
      VALUES ($1, $2, $3, 'Here', '{}'::jsonb, '{}'::jsonb), ($4, $2, $5, 'Elsewhere', '{}'::jsonb, '{}'::jsonb)
    `, [ids.mate, seed.organization, ids.world, ids.otherMate, ids.otherWorld]);
    for (const [world, mate, text] of [[ids.world, ids.mate, "The gate again."], [ids.otherWorld, ids.otherMate, "Not yours."]] as const) {
      const perception = randomUUID();
      await pool.query(`
        INSERT INTO app.mate_thought (organization_id, environment_id, mate_id, perception_id, perception_kind, moment_id, urge, scaled_urge,
          importance, reason, thought, spoke) VALUES ($1, $2, $3, $4, 'sensed', $4, 0.2, 0.2, 2, 'r', $5, false)
      `, [seed.organization, world, mate, perception, text]);
    }
  });

  afterAll(async () => {
    await cleanup();
    await pool.query("DELETE FROM app.service_principal_environment WHERE environment_id IN ($1, $2)", [ids.world, ids.otherWorld]);
    await pool.query("DELETE FROM app.environment WHERE id IN ($1, $2)", [ids.world, ids.otherWorld]);
    await pool.end();
  });

  /** Runs statements as `context` inside a transaction that is rolled back; returns the rows of the last, or the error. */
  async function as(context: VerifiedPrincipalContext, sql: string, values: unknown[] = []): Promise<Readonly<{ rows: Record<string, unknown>[]; error: string }>> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await establishContext(client, context);
      const result = await client.query(sql, values);
      return { rows: result.rows, error: "" };
    } catch (error) {
      return { rows: [], error: (error as Error).message };
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  }

  const thoughtsSql = "SELECT environment_id, thought FROM app.mate_thought WHERE environment_id IN ($1, $2) ORDER BY thought";

  it("lets the character agent read its World's Thoughts under episode_write, and still under character_write", async () => {
    for (const operation of ["episode_write", "character_write"]) {
      const read = await as(agent(operation), thoughtsSql, [ids.world, ids.otherWorld]);
      expect(read.error).toBe("");
      expect(read.rows).toEqual([{ environment_id: ids.world, thought: "The gate again." }]);
    }
  });

  it("reads none of another World's Thoughts, even one the agent is bound to, outside the session's World", async () => {
    const read = await as(agent("episode_write", [ids.otherWorld]), thoughtsSql, [ids.world, ids.otherWorld]);
    expect(read.rows.map((row) => row.environment_id)).toEqual([ids.otherWorld]);
    const foreign = await as({ ...agent("episode_write"), organizationId: "20000000-0000-4000-8000-000000000002" }, thoughtsSql,
      [ids.world, ids.otherWorld]);
    expect(foreign.rows).toEqual([]);
  });

  it("gives no other principal or operation any Thought through this story's policy", async () => {
    // A member reads Thoughts under tenant_read or tenant_admin by Character continuity views' own policy (migration 090),
    // not by this story's; under any other operation, and as the agent under any other, nothing.
    for (const context of [agent("tenant_read"), agent("episode_review"), owner("episode_write"), owner("channel_speak"), owner("social_account_manage")]) {
      const read = await as(context, thoughtsSql, [ids.world, ids.otherWorld]);
      expect(read.rows, `${context.principalType} ${context.operation}`).toEqual([]);
    }
  });

  it("adds a read policy and leaves the existing Thought policies as they were", async () => {
    const policies = await pool.query<{ polname: string; cmd: string; qual: string | null; check: string | null }>(`
      SELECT polname, polcmd::text AS cmd, pg_get_expr(polqual, polrelid) AS qual, pg_get_expr(polwithcheck, polrelid) AS check
      FROM pg_policy WHERE polrelid = 'app.mate_thought'::regclass ORDER BY polname
    `);
    const byName = new Map(policies.rows.map((row) => [row.polname, row]));
    const backgroundAgent = "((app.current_principal_type() = 'background_agent'::text) AND app.principal_has_environment_scope(organization_id, environment_id) AND app.operation_is(VARIADIC ARRAY['{op}'::text]))";
    expect(byName.get("mate_thought_select_background_agent")).toMatchObject({ cmd: "r", qual: backgroundAgent.replace("{op}", "character_write") });
    expect(byName.get("mate_thought_select_episode")).toMatchObject({ cmd: "r", qual: backgroundAgent.replace("{op}", "episode_write"), check: null });
    expect(byName.get("mate_thought_insert_background_agent")).toMatchObject({ cmd: "a", check: backgroundAgent.replace("{op}", "character_write") });
    expect([...byName.keys()]).toEqual([
      "mate_thought_insert_background_agent", "mate_thought_select_agent_client", "mate_thought_select_background_agent",
      "mate_thought_select_episode", "mate_thought_select_member", "mate_thought_update_background_agent",
    ]);
    // The runtime role's privileges on Thoughts are unchanged: SELECT, INSERT, and UPDATE of the spoke columns only.
    const grants = await pool.query<{ privilege_type: string }>(`
      SELECT privilege_type FROM information_schema.role_table_grants
      WHERE table_schema = 'app' AND table_name = 'mate_thought' AND grantee = 'dead_reckoning_runtime' ORDER BY privilege_type
    `);
    expect(grants.rows.map((row) => row.privilege_type)).toEqual(["INSERT", "SELECT"]);
  });

  it("keeps each saved summary as a version, in order, and adds none for a save the summary refused", async () => {
    const save = (summary: string, throughSequence: number) => runner.run(agent("character_write"),
      (repositories) => repositories.channel.saveSummary(ids.world, { summary, throughSequence }));
    expect(await save("A quiet morning.", 10)).toBe(true);
    expect(await save("A visitor at noon.", 20)).toBe(true);
    // An older position is refused by the summary's own WHERE, so nothing new is kept.
    expect(await save("Stale.", 5)).toBe(false);

    const read = await as(agent("episode_write"), `
      SELECT summary, through_sequence::int AS through, thoughts_through, saved_at
      FROM app.world_summary_version WHERE environment_id IN ($1, $2) ORDER BY saved_at, id
    `, [ids.world, ids.otherWorld]);
    expect(read.error).toBe("");
    expect(read.rows.map(({ summary, through, thoughts_through }) => ({ summary, through, thoughts_through }))).toEqual([
      { summary: "A quiet morning.", through: 10, thoughts_through: null },
      { summary: "A visitor at noon.", through: 20, thoughts_through: null },
    ]);
    expect((read.rows[0]!.saved_at as Date).getTime()).toBeLessThanOrEqual((read.rows[1]!.saved_at as Date).getTime());
    // The summary itself still holds only the latest.
    expect((await pool.query("SELECT summary FROM app.world_summary WHERE environment_id = $1", [ids.world])).rows)
      .toEqual([{ summary: "A visitor at noon." }]);
  });

  it("adds no version for an update that changes neither the summary nor its position", async () => {
    await pool.query(`INSERT INTO app.world_summary (organization_id, environment_id, summary, through_sequence) VALUES ($1, $2, 'Steady', 30)
      ON CONFLICT (organization_id, environment_id) DO UPDATE SET summary = 'Steady', through_sequence = 30`, [seed.organization, ids.world]);
    const count = async () => Number((await pool.query(
      "SELECT count(*)::int AS n FROM app.world_summary_version WHERE environment_id = $1", [ids.world])).rows[0].n);
    const before = await count();
    await pool.query("UPDATE app.world_summary SET thoughts_through = clock_timestamp(), updated_at = now() WHERE environment_id = $1", [ids.world]);
    expect(await count()).toBe(before);
    await pool.query("UPDATE app.world_summary SET through_sequence = 31 WHERE environment_id = $1", [ids.world]);
    expect(await count()).toBe(before + 1);
    await pool.query("UPDATE app.world_summary SET summary = 'Changed' WHERE environment_id = $1", [ids.world]);
    expect(await count()).toBe(before + 2);
  });

  it("keeps versions private to their World", async () => {
    await pool.query(`INSERT INTO app.world_summary (organization_id, environment_id, summary, through_sequence) VALUES ($1, $2, 'Other', 1)
      ON CONFLICT DO NOTHING`, [seed.organization, ids.otherWorld]);
    const sql = "SELECT DISTINCT environment_id FROM app.world_summary_version WHERE environment_id IN ($1, $2)";
    expect((await as(agent("episode_write"), sql, [ids.world, ids.otherWorld])).rows.map((row) => row.environment_id)).not.toContain(ids.otherWorld);
    expect((await as(owner("tenant_read"), sql, [ids.world, ids.otherWorld])).rows.map((row) => row.environment_id)).not.toContain(ids.otherWorld);
    expect((await as({ ...agent("episode_write"), organizationId: "20000000-0000-4000-8000-000000000002" }, sql, [ids.world, ids.otherWorld])).rows)
      .toEqual([]);
  });

  it("lets no runtime principal insert, change or delete a version", async () => {
    await pool.query(`INSERT INTO app.world_summary (organization_id, environment_id, summary, through_sequence) VALUES ($1, $2, 'Seeded', 1)
      ON CONFLICT DO NOTHING`, [seed.organization, ids.world]);
    for (const context of [agent("character_write"), agent("episode_write"), owner("tenant_admin")]) {
      const insert = await as(context, `INSERT INTO app.world_summary_version (organization_id, environment_id, summary, through_sequence)
        VALUES ($1, $2, 'Forged', 99)`, [seed.organization, ids.world]);
      expect(insert.error).toMatch(/permission denied/u);
      const update = await as(context, "UPDATE app.world_summary_version SET summary = 'Changed' WHERE environment_id = $1", [ids.world]);
      expect(update.error).toMatch(/permission denied/u);
      const remove = await as(context, "DELETE FROM app.world_summary_version WHERE environment_id = $1", [ids.world]);
      expect(remove.error).toMatch(/permission denied/u);
    }
    const grants = await pool.query<{ privilege_type: string }>(`
      SELECT privilege_type FROM information_schema.role_table_grants
      WHERE table_schema = 'app' AND table_name = 'world_summary_version' AND grantee = 'dead_reckoning_runtime'
    `);
    expect(grants.rows.map((row) => row.privilege_type)).toEqual(["SELECT"]);
  });

  it("clears a World's versions when its summary is deleted, and no other World's", async () => {
    await pool.query(`INSERT INTO app.world_summary (organization_id, environment_id, summary, through_sequence) VALUES ($1, $2, 'Other', 1)
      ON CONFLICT DO NOTHING`, [seed.organization, ids.otherWorld]);
    await pool.query(`INSERT INTO app.world_summary (organization_id, environment_id, summary, through_sequence) VALUES ($1, $2, 'Seeded', 1)
      ON CONFLICT DO NOTHING`, [seed.organization, ids.world]);
    const count = async (world: string) => Number((await pool.query(
      "SELECT count(*)::int AS n FROM app.world_summary_version WHERE environment_id = $1", [world])).rows[0].n);
    expect(await count(ids.world)).toBeGreaterThan(0);
    const others = await count(ids.otherWorld);
    expect(others).toBeGreaterThan(0);
    await pool.query("DELETE FROM app.world_summary WHERE environment_id = $1", [ids.world]);
    expect(await count(ids.world)).toBe(0);
    expect(await count(ids.otherWorld)).toBe(others);
  });

  it("indexes the day's Thoughts, lines and actions by creation time", async () => {
    const indexes = await pool.query<{ indexname: string; indexdef: string }>(`
      SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'app'
        AND indexname IN ('mate_thought_world_created_idx', 'channel_message_world_created_idx', 'action_record_world_created_idx')
      ORDER BY indexname
    `);
    expect(indexes.rows.map((row) => row.indexname)).toEqual([
      "action_record_world_created_idx", "channel_message_world_created_idx", "mate_thought_world_created_idx",
    ]);
    for (const row of indexes.rows) expect(row.indexdef).toMatch(/\(organization_id, environment_id, created_at\)/u);
  });

  it("has a Down Migration that removes the versions and the episode read, and keeps the earlier policy", async () => {
    const sql = readFileSync(MIGRATION, "utf8");
    const down = sql.slice(sql.indexOf("-- Down Migration"));
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(down);
      const state = await client.query(`
        SELECT to_regclass('app.world_summary_version') IS NULL AS table_gone,
          (SELECT count(*)::int FROM pg_policy WHERE polname = 'mate_thought_select_episode') AS episode_policy,
          (SELECT count(*)::int FROM pg_policy WHERE polname = 'mate_thought_select_background_agent') AS agent_policy,
          (SELECT count(*)::int FROM pg_trigger WHERE tgrelid = 'app.world_summary'::regclass AND NOT tgisinternal) AS triggers,
          (SELECT count(*)::int FROM pg_proc WHERE proname IN ('keep_world_summary_version', 'clear_world_summary_versions')) AS functions,
          (SELECT count(*)::int FROM pg_indexes WHERE schemaname = 'app' AND indexname IN
            ('mate_thought_world_created_idx', 'channel_message_world_created_idx', 'action_record_world_created_idx')) AS indexes
      `);
      expect(state.rows[0]).toEqual({ table_gone: true, episode_policy: 0, agent_policy: 1, triggers: 0, functions: 0, indexes: 0 });
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });
});
