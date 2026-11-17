import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";

import { WORLD_FACTS_MAX } from "./channel-repository.js";
import { establishContext, PgTenantTransactionRunner, type VerifiedPrincipalContext } from "./transaction-runner.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const seed = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  environment: "f6f357b8-490c-437a-83ea-f0fb88a421de",
  owner: "f3986a6d-7f37-4da6-aa4a-b0dc74d696dc",
  agent: "d504c891-d4d7-43ba-b30e-8fd9540f134b",
});
const otherWorld = "7f100000-0000-4000-8000-000000000e01";

const agent = (operation = "character_write"): VerifiedPrincipalContext => ({
  principalId: seed.agent, principalType: "background_agent",
  organizationId: seed.organization, environmentIds: [seed.environment], operation,
});
const source = (n: number) => ({ kind: "sensed", observationId: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}` });

describeDatabase("PostgreSQL World facts", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;

  const cleanup = async () => {
    await pool.query("DELETE FROM app.world_fact WHERE environment_id IN ($1, $2)", [seed.environment, otherWorld]);
  };

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 3 });
    runner = new PgTenantTransactionRunner(pool);
    await pool.query("INSERT INTO app.environment (id, organization_id, name) VALUES ($1, $2, 'Fact test world') ON CONFLICT DO NOTHING",
      [otherWorld, seed.organization]);
    await cleanup();
  });

  afterAll(async () => {
    await cleanup();
    await pool.query("DELETE FROM app.environment WHERE id = $1", [otherWorld]);
    await pool.end();
  });

  it("keeps one World's facts from another's: reads, inserts and retirements alike", async () => {
    await pool.query("INSERT INTO app.world_fact (organization_id, environment_id, statement, sources) VALUES ($1, $2, 'Elsewhere.', $3::jsonb)",
      [seed.organization, otherWorld, JSON.stringify([source(1)])]);
    expect(await runner.run(agent(), (repositories) => repositories.channel.worldFacts(seed.environment))).toEqual([]);

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await establishContext(client, agent());
      expect((await client.query("SELECT id FROM app.world_fact WHERE environment_id = $1", [otherWorld])).rows).toEqual([]);
      await expect(client.query(
        "INSERT INTO app.world_fact (organization_id, environment_id, statement, sources) VALUES ($1, $2, 'Smuggled.', $3::jsonb)",
        [seed.organization, otherWorld, JSON.stringify([source(2)])])).rejects.toThrow(/row-level security/u);
      await client.query("ROLLBACK");
      await client.query("BEGIN");
      await establishContext(client, agent());
      const retired = await client.query("UPDATE app.world_fact SET retired_at = now(), retired_reason = 'No.' WHERE environment_id = $1", [otherWorld]);
      expect(retired.rowCount).toBe(0);
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
    expect((await pool.query("SELECT count(*)::int AS n FROM app.world_fact WHERE environment_id = $1 AND retired_at IS NULL", [otherWorld])).rows[0].n).toBe(1);
  });

  it("lets only the character agent write, and only to retire", async () => {
    const [id] = await runner.run(agent(), async (repositories) => {
      await repositories.channel.addWorldFact(seed.environment, { statement: "The deck light is on at dusk.", sources: [source(3)] });
      return (await repositories.channel.worldFacts(seed.environment)).map((fact) => fact.id);
    });
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await establishContext(client, { principalId: seed.owner, principalType: "interactive_user", organizationId: seed.organization,
        environmentIds: [seed.environment], operation: "channel_speak", organizationRole: "administrator" });
      await expect(client.query("INSERT INTO app.world_fact (organization_id, environment_id, statement, sources) VALUES ($1, $2, 'No.', $3::jsonb)",
        [seed.organization, seed.environment, JSON.stringify([source(4)])])).rejects.toThrow(/row-level security/u);
      await client.query("ROLLBACK");
      await client.query("BEGIN");
      await establishContext(client, agent());
      await expect(client.query("UPDATE app.world_fact SET statement = 'Changed.' WHERE id = $1", [id])).rejects.toThrow(/can only be retired/u);
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
  });

  it("retires a fact with its reason, once, and never lists it again", async () => {
    await cleanup();
    const facts = await runner.run(agent(), async (repositories) => {
      await repositories.channel.addWorldFact(seed.environment, { statement: "The shelf is by the east window.", sources: [source(5)] });
      return repositories.channel.worldFacts(seed.environment);
    });
    const id = facts[0]!.id;
    expect(await runner.run(agent(), (repositories) => repositories.channel.retireWorldFact(seed.environment, id, "The owner moved it."))).toBe(true);
    expect(await runner.run(agent(), (repositories) => repositories.channel.retireWorldFact(seed.environment, id, "Again."))).toBe(false);
    expect(await runner.run(agent(), (repositories) => repositories.channel.worldFacts(seed.environment))).toEqual([]);
    const row = (await pool.query("SELECT retired_at, retired_reason FROM app.world_fact WHERE id = $1", [id])).rows[0];
    expect(row.retired_reason).toBe("The owner moved it.");
    expect(row.retired_at).not.toBeNull();
  });

  it("holds at most 40 active facts, retiring the oldest with the fewest Sources to make room", async () => {
    await cleanup();
    await runner.run(agent(), async (repositories) => {
      // The first fact rests on three Sources, so it outlasts the single-Source ones that follow it.
      await repositories.channel.addWorldFact(seed.environment, { statement: "Fact 0.", sources: [source(10), source(11), source(12)] });
      for (let n = 1; n <= WORLD_FACTS_MAX + 4; n += 1) {
        await repositories.channel.addWorldFact(seed.environment, { statement: `Fact ${n}.`, sources: [source(100 + n)] });
      }
    });
    const active = await runner.run(agent(), (repositories) => repositories.channel.worldFacts(seed.environment));
    expect(active).toHaveLength(WORLD_FACTS_MAX);
    expect(active.map((fact) => fact.statement)).toContain("Fact 0.");
    expect(active.map((fact) => fact.statement)).toContain(`Fact ${WORLD_FACTS_MAX + 4}.`);
    expect(active.map((fact) => fact.statement)).not.toContain("Fact 1.");
    const made = await pool.query("SELECT count(*)::int AS n FROM app.world_fact WHERE environment_id = $1 AND retired_reason = 'Made room for a newer fact.'", [seed.environment]);
    expect(made.rows[0].n).toBe(5);
  });

  it("has a down migration that removes the table and its function", async () => {
    const sql = readFileSync(new URL("../migrations/1762100000040_world_fact.sql", import.meta.url), "utf8");
    const down = sql.split("-- Down Migration")[1];
    expect(down).toBeDefined();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(down!);
      const gone = await client.query("SELECT to_regclass('app.world_fact') AS t, to_regproc('app.world_fact_retire_only') AS f");
      expect(gone.rows[0]).toEqual({ t: null, f: null });
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
    expect((await pool.query("SELECT to_regclass('app.world_fact') AS t")).rows[0].t).toBe("app.world_fact");
  });
});
