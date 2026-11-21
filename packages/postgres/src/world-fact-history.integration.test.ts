import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool, type PoolClient } from "pg";

import { FACT_HISTORY_GIVEN } from "./channel-repository.js";
import { establishContext, PgTenantTransactionRunner, type VerifiedPrincipalContext } from "./transaction-runner.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const seed = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  environment: "f6f357b8-490c-437a-83ea-f0fb88a421de",
  agent: "d504c891-d4d7-43ba-b30e-8fd9540f134b",
});
const otherWorld = "7f100000-0000-4000-8000-000000000e02";
const MIGRATION = new URL("../migrations/1762100000069_world_fact_history.sql", import.meta.url);

const agent = (): VerifiedPrincipalContext => ({
  principalId: seed.agent, principalType: "background_agent",
  organizationId: seed.organization, environmentIds: [seed.environment], operation: "character_write",
});
const source = (n: number) => ({ kind: "sensed", observationId: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}` });

describeDatabase("PostgreSQL World fact history", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;

  const cleanup = async () => {
    await pool.query("DELETE FROM app.world_fact WHERE environment_id IN ($1, $2)", [seed.environment, otherWorld]);
  };
  const insert = async (environment: string, statement: string, more = "") =>
    (await pool.query<{ id: string }>(
      `INSERT INTO app.world_fact (organization_id, environment_id, statement, sources${more === "" ? "" : ", replaces"})
       VALUES ($1, $2, $3, $4::jsonb${more === "" ? "" : ", $5"}) RETURNING id`,
      [seed.organization, environment, statement, JSON.stringify([source(1)]), ...(more === "" ? [] : [more])])).rows[0]!.id;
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
    runner = new PgTenantTransactionRunner(pool);
    await pool.query("INSERT INTO app.environment (id, organization_id, name) VALUES ($1, $2, 'Fact history world') ON CONFLICT DO NOTHING",
      [otherWorld, seed.organization]);
    await cleanup();
  });

  afterAll(async () => {
    await cleanup();
    await pool.query("DELETE FROM app.environment WHERE id = $1", [otherWorld]);
    await pool.end();
  });

  it("refuses a replaces that names another World's fact, a second fact replacing the same fact, and any change to the new columns", async () => {
    await cleanup();
    const elsewhere = await insert(otherWorld, "Elsewhere.");
    await expect(insert(seed.environment, "Points away.", elsewhere)).rejects.toThrow(/world_fact_replaces_same_world_fkey/u);

    const first = await insert(seed.environment, "The deck light is off.");
    const second = await insert(seed.environment, "The deck light is on.", first);
    await expect(insert(seed.environment, "Another claim.", first)).rejects.toThrow(/world_fact_replaced_once/u);

    for (const change of ["replaces = NULL", `replaces = '${second}'`, "importance = 5", "changes = 9", "first_at = now()"]) {
      await expect(as((client) => client.query(`UPDATE app.world_fact SET ${change} WHERE id = $1`, [second])), change).rejects.toThrow(/can only be retired/u);
    }
  });

  it("keeps the migration's own guarantees: importance 1 to 5, a first_at on every row, and the same row security", async () => {
    await cleanup();
    await expect(pool.query("INSERT INTO app.world_fact (organization_id, environment_id, statement, sources, importance) VALUES ($1, $2, 'X.', '[{}]', 6)",
      [seed.organization, seed.environment])).rejects.toThrow(/importance/u);
    const id = await insert(seed.environment, "A state.");
    const row = (await pool.query("SELECT importance, changes, first_at = established_at AS same FROM app.world_fact WHERE id = $1", [id])).rows[0];
    expect(row.importance).toBe(3);
    expect(row.changes).toBe(0);
    expect(typeof row.same).toBe("boolean");
    const policies = await pool.query("SELECT policyname FROM pg_policies WHERE schemaname = 'app' AND tablename = 'world_fact' ORDER BY policyname");
    expect(policies.rows.map((policy) => policy.policyname)).toEqual(["world_fact_insert", "world_fact_select", "world_fact_update"]);
  });

  it("retires every active fact once with its reason, keeps it, and the Down returns exactly those to active", async () => {
    await cleanup();
    const sql = readFileSync(MIGRATION, "utf8");
    const retire = /UPDATE app\.world_fact\s+SET retired_at = now\(\), retired_reason = 'Kept before facts were states\.'\s+WHERE retired_at IS NULL;/u.exec(sql)![0];
    const down = sql.slice(sql.indexOf("-- Down Migration"));
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const add = async (statement: string) => (await client.query<{ id: string }>(
        "INSERT INTO app.world_fact (organization_id, environment_id, statement, sources) VALUES ($1, $2, $3, '[{}]') RETURNING id",
        [seed.organization, seed.environment, statement])).rows[0]!.id;
      const old = await add("An event written as a fact.");
      const replaced = await add("A replaced state.");
      await client.query("UPDATE app.world_fact SET retired_at = now(), retired_reason = 'Replaced by a newer state.' WHERE id = $1", [replaced]);
      await client.query(retire);
      const reasons = async () => Object.fromEntries((await client.query("SELECT statement, retired_reason FROM app.world_fact WHERE environment_id = $1", [seed.environment])).rows
        .map((row) => [row.statement, row.retired_reason]));
      expect(await reasons()).toEqual({ "An event written as a fact.": "Kept before facts were states.", "A replaced state.": "Replaced by a newer state." });

      await client.query(down);
      expect(await reasons()).toEqual({ "An event written as a fact.": null, "A replaced state.": "Replaced by a newer state." });
      const columns = await client.query(
        "SELECT column_name FROM information_schema.columns WHERE table_schema = 'app' AND table_name = 'world_fact' AND column_name IN ('replaces', 'changes', 'first_at', 'importance')");
      expect(columns.rows).toEqual([]);
      // The old function is back: it knows nothing of the new columns, and still refuses a change to the words.
      await expect(client.query("UPDATE app.world_fact SET statement = 'Changed.' WHERE id = $1", [old])).rejects.toThrow(/can only be retired/u);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });

  it("replaces a fact all or nothing, in the caller's World only, and does nothing when it is not active", async () => {
    await cleanup();
    const [off] = await runner.run(agent(), async (repositories) => {
      await repositories.channel.addWorldFact(seed.environment, { statement: "The deck light is off.", sources: [source(2)], importance: 2 });
      return repositories.channel.worldFacts(seed.environment);
    });
    expect(off!.changes).toBe(0);
    expect(off!.history).toEqual([]);
    expect(off!.firstAt).toBe(off!.establishedAt);

    expect(await runner.run(agent(), (repositories) =>
      repositories.channel.replaceWorldFact(seed.environment, off!.id, { statement: "The deck light is on.", sources: [source(3)], importance: 1 }))).toBe(true);
    const facts = await runner.run(agent(), (repositories) => repositories.channel.worldFacts(seed.environment));
    expect(facts.map((fact) => fact.statement)).toEqual(["The deck light is on."]);
    expect(facts[0]).toMatchObject({ importance: 1, changes: 1, firstAt: off!.firstAt });
    expect(facts[0]!.history).toEqual([expect.objectContaining({ statement: "The deck light is off." })]);
    expect(facts[0]!.history[0]!.retiredAt).not.toBeNull();
    const retired = (await pool.query("SELECT retired_reason FROM app.world_fact WHERE id = $1", [off!.id])).rows[0];
    expect(retired.retired_reason).toBe("Replaced by a newer state.");

    // The replaced fact is no longer active: nothing is added or retired.
    expect(await runner.run(agent(), (repositories) =>
      repositories.channel.replaceWorldFact(seed.environment, off!.id, { statement: "Never saved.", sources: [source(4)] }))).toBe(false);
    // Another World's fact is not this World's to replace.
    const elsewhere = await insert(otherWorld, "Elsewhere.");
    expect(await runner.run(agent(), (repositories) =>
      repositories.channel.replaceWorldFact(seed.environment, elsewhere, { statement: "Never saved.", sources: [source(5)] }))).toBe(false);
    expect((await pool.query("SELECT retired_at FROM app.world_fact WHERE id = $1", [elsewhere])).rows[0].retired_at).toBeNull();
    const count = await pool.query("SELECT count(*)::int AS n FROM app.world_fact WHERE environment_id = $1", [seed.environment]);
    expect(count.rows[0].n).toBe(2);

    // All or nothing: a failing add undoes the retirement.
    await expect(runner.run(agent(), async (repositories) => {
      await repositories.channel.replaceWorldFact(seed.environment, facts[0]!.id, { statement: "X".repeat(400), sources: [source(6)] });
    })).rejects.toThrow();
    expect((await runner.run(agent(), (repositories) => repositories.channel.worldFacts(seed.environment))).map((fact) => fact.id)).toEqual([facts[0]!.id]);
  });

  it("gives a chain of 30 newest first, at most 5, with changes and firstAt right, and never follows a link into another World", async () => {
    await cleanup();
    await runner.run(agent(), (repositories) => repositories.channel.addWorldFact(seed.environment, { statement: "State 0.", sources: [source(7)] }));
    for (let n = 1; n <= 30; n += 1) {
      await runner.run(agent(), async (repositories) => {
        const [held] = await repositories.channel.worldFacts(seed.environment);
        await repositories.channel.replaceWorldFact(seed.environment, held!.id, { statement: `State ${n}.`, sources: [source(7 + n)] });
      });
    }
    const first = (await pool.query("SELECT established_at FROM app.world_fact WHERE statement = 'State 0.'")).rows[0].established_at;
    const facts = await runner.run(agent(), (repositories) => repositories.channel.worldFacts(seed.environment));
    expect(facts).toHaveLength(1);
    expect(facts[0]).toMatchObject({ statement: "State 30.", changes: 30 });
    expect(new Date(facts[0]!.firstAt).getTime()).toBe(new Date(first).getTime());
    expect(facts[0]!.history.map((earlier) => earlier.statement)).toEqual(["State 29.", "State 28.", "State 27.", "State 26.", "State 25."]);
    expect(facts[0]!.history).toHaveLength(FACT_HISTORY_GIVEN);
  });

  it("refuses to change changes or first_at, and replaceWorldFact sets them from the replaced fact", async () => {
    await cleanup();
    const [one] = await runner.run(agent(), async (repositories) => {
      await repositories.channel.addWorldFact(seed.environment, { statement: "One.", sources: [source(50)] });
      return repositories.channel.worldFacts(seed.environment);
    });
    await runner.run(agent(), (repositories) => repositories.channel.replaceWorldFact(seed.environment, one!.id, { statement: "Two.", sources: [source(51)] }));
    const row = (await pool.query(
      "SELECT n.changes, n.first_at = o.first_at AS same_first FROM app.world_fact n JOIN app.world_fact o ON o.id = n.replaces WHERE n.statement = 'Two.'")).rows[0];
    expect(row).toEqual({ changes: 1, same_first: true });
    const id = (await pool.query("SELECT id FROM app.world_fact WHERE statement = 'Two.'")).rows[0].id;
    await expect(as((client) => client.query("UPDATE app.world_fact SET changes = 0 WHERE id = $1", [id]))).rejects.toThrow(/can only be retired/u);
    await expect(as((client) => client.query("UPDATE app.world_fact SET first_at = now() WHERE id = $1", [id]))).rejects.toThrow(/can only be retired/u);
  });
});
