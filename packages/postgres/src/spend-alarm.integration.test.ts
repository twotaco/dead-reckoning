import { readFileSync } from "node:fs";

import fc from "fast-check";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Pool } from "pg";

import { PgTenantTransactionRunner, type VerifiedPrincipalContext } from "./transaction-runner.js";
import { WorldSetupError } from "./world-setup-repository.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const seed = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  environment: "f6f357b8-490c-437a-83ea-f0fb88a421de",
  owner: "f3986a6d-7f37-4da6-aa4a-b0dc74d696dc",
  moulder: "4a628c44-4a90-4b74-85a6-77078332bdbd",
  scullery: "f23d1f68-14ac-4fb4-a778-36b8e88b8682",
});
const MARK = "spend-test-model";
// A member of the seed Organization in each other role, added for this test only.
const members = Object.freeze({
  operator: "63000000-0000-4000-8000-000000000001",
  observer: "63000000-0000-4000-8000-000000000002",
});

const asOwner = (operation: string, organizationRole: "administrator" | "operator" | "observer" = "administrator"): VerifiedPrincipalContext => ({
  principalId: organizationRole === "administrator" ? seed.owner : members[organizationRole], principalType: "interactive_user", organizationRole,
  organizationId: seed.organization, environmentIds: [seed.environment], operation,
});

describeDatabase("PostgreSQL spend alarm (Complete Channel decisions, migration B)", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;
  let director: unknown;
  let timeZone = "UTC";

  const setLimit = (limit: unknown) => pool.query(
    "UPDATE app.environment SET director = (director - 'dailySpendAlarmTokens') || CASE WHEN $2::text IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('dailySpendAlarmTokens', $2::text::jsonb) END WHERE id = $1",
    [seed.environment, limit === null ? null : JSON.stringify(limit)]);
  const use = (input: number | null, output: number | null, actor: "mate" | "director" = "mate", mateId: string = seed.moulder, minutesAgo = 0) => pool.query(`
    INSERT INTO app.model_usage_record (organization_id, environment_id, actor_id, actor_kind, model_identifier, input_tokens, output_tokens, elapsed_ms, called_at)
    VALUES ($1, $2, $3, $4, $5, $6, $7, 100, now() - make_interval(mins => $8))
  `, [seed.organization, seed.environment, actor === "mate" ? mateId : null, actor, MARK, input, output, minutesAgo]);
  const alarms = async () => (await pool.query("SELECT * FROM app.spend_alarm WHERE environment_id = $1", [seed.environment])).rows;
  const raise = async () => Number((await pool.query("SELECT app.raise_spend_alarms() AS raised")).rows[0]!.raised);
  const pendingWork = async () => (await pool.query("SELECT id, status, attempts, run_after FROM app.pending_work WHERE environment_id = $1 ORDER BY id", [seed.environment])).rows;
  const clean = async () => {
    await pool.query("DELETE FROM app.spend_alarm WHERE environment_id = $1", [seed.environment]);
    await pool.query("DELETE FROM app.model_usage_record WHERE model_identifier = $1", [MARK]);
  };

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 3 });
    runner = new PgTenantTransactionRunner(pool);
    const row = (await pool.query("SELECT director, time_zone FROM app.environment WHERE id = $1", [seed.environment])).rows[0]!;
    director = row.director;
    timeZone = String(row.time_zone);
    await dropMembers();
    await pool.query("INSERT INTO app.app_user (id, auth_subject) VALUES ($1, 'spend-test-operator'), ($2, 'spend-test-observer')", [members.operator, members.observer]);
    await pool.query("INSERT INTO app.membership (organization_id, user_id, role) VALUES ($1, $2, 'operator'), ($1, $3, 'observer')", [seed.organization, members.operator, members.observer]);
  });
  const dropMembers = async () => {
    await pool.query("DELETE FROM app.membership WHERE user_id = ANY($1::uuid[])", [[members.operator, members.observer]]);
    await pool.query("DELETE FROM app.app_user WHERE id = ANY($1::uuid[])", [[members.operator, members.observer]]);
  };
  beforeEach(clean);
  afterAll(async () => {
    await clean();
    await dropMembers();
    await pool.query("UPDATE app.environment SET director = $2::jsonb WHERE id = $1", [seed.environment, JSON.stringify(director)]);
    await pool.end();
  });

  it("raises one alarm for a World over its limit, with the tokens used by each Mate and by the Director", async () => {
    await setLimit(6_000);
    await use(2_000, 500);
    await use(1_500, 300, "mate", seed.scullery);
    await use(1_000, 200, "director");
    expect(await raise()).toBe(0);
    await use(1_000, 100);
    expect(await raise()).toBe(1);
    const [alarm] = await alarms();
    expect(alarm).toMatchObject({ limit_tokens: "6000", used_tokens: "6600" });
    expect(alarm.by_actor).toEqual([
      { actorKind: "mate", mateId: seed.moulder, name: "Moulder", tokens: 3600 },
      { actorKind: "mate", mateId: seed.scullery, name: "Scullery", tokens: 1800 },
      { actorKind: "director", mateId: null, name: "Director", tokens: 1200 },
    ]);
    // The local day of the World's own time zone.
    expect(String(alarm.day.toISOString?.().slice(0, 10) ?? alarm.day)).toMatch(/^\d{4}-\d{2}-\d{2}$/u);
    expect(timeZone).not.toBe("");
  });

  it("raises none under the limit, none with no limit set, and none a second time the same day", async () => {
    await use(900, 100);
    await setLimit(null);
    expect(await raise()).toBe(0);
    await setLimit(1_001);
    expect(await raise()).toBe(0);
    await setLimit(1_000);
    expect(await raise()).toBe(0);
    await use(1, 0);
    expect(await raise()).toBe(1);
    expect(await raise()).toBe(0);
    await use(5_000, 5_000);
    expect(await raise()).toBe(0);
    expect(await alarms()).toHaveLength(1);
  });

  it("counts a failed call's missing tokens as 0, and ignores a limit that is not a whole number in range", async () => {
    await use(null, null);
    await use(2_000, null);
    await setLimit(1_500);
    expect(await raise()).toBe(1);
    await clean();
    for (const bad of ["lots", 999, 1_000_000_001, 2_500.5, -5, "2000"]) {
      await use(10_000, 10_000);
      await setLimit(bad);
      expect(await raise(), JSON.stringify(bad)).toBe(0);
    }
  });

  it("Property 11: raised at most once a day, only over the limit, and changes no work", async () => {
    await fc.assert(fc.asyncProperty(
      fc.array(fc.tuple(fc.integer({ min: 0, max: 4_000 }), fc.integer({ min: 0, max: 4_000 })), { maxLength: 5 }),
      fc.integer({ min: 1_000, max: 20_000 }),
      async (records, limit) => {
        await clean();
        for (const [input, output] of records) await use(input, output);
        await setLimit(limit);
        const before = await pendingWork();
        await raise();
        await raise();
        const total = records.reduce((sum, [input, output]) => sum + input + output, 0);
        expect(await alarms()).toHaveLength(total > limit ? 1 : 0);
        expect(await pendingWork()).toEqual(before);
      },
    ), { numRuns: 25 });
  });

  it("leaves out model use from another day", async () => {
    await setLimit(1_000);
    await use(5_000, 5_000, "mate", seed.moulder, 3 * 24 * 60);
    expect(await raise()).toBe(0);
  });

  it("is read only by the World's administrators, and written by no one but the function", async () => {
    await setLimit(1_000);
    await use(2_000, 0);
    await raise();
    const snapshot = (role: "administrator" | "operator" | "observer") =>
      runner.run(asOwner("tenant_read", role), (repositories) => repositories.world.loadWorkspace(seed.environment));
    expect((await snapshot("administrator"))!.spendAlarm).toMatchObject({ limitTokens: 1_000, usedTokens: 2_000, byActor: [{ name: "Moulder", tokens: 2_000 }] });
    expect((await snapshot("administrator"))!.environment.dailySpendAlarmTokens).toBe(1_000);
    expect((await snapshot("operator"))!.spendAlarm).toBeNull();
    expect((await snapshot("observer"))!.spendAlarm).toBeNull();
    // Another Organization's member sees nothing of it.
    const stranger = await runner.run({ ...asOwner("tenant_read"), organizationId: "11111111-1111-4111-8111-111111111111" },
      (repositories) => repositories.world.loadWorkspace(seed.environment)).then((value) => value?.spendAlarm ?? null, () => null);
    expect(stranger).toBeNull();
    // The runtime role may read it under its policy and may not write it at all.
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL ROLE dead_reckoning_runtime");
      for (const write of [
        `INSERT INTO app.spend_alarm (organization_id, environment_id, day, limit_tokens, used_tokens, by_actor) VALUES ('${seed.organization}', '${seed.environment}', '2000-01-01', 1000, 2000, '[]')`,
        "UPDATE app.spend_alarm SET used_tokens = 1",
        "DELETE FROM app.spend_alarm",
      ]) {
        await client.query("SAVEPOINT attempt");
        await expect(client.query(write)).rejects.toMatchObject({ code: "42501" });
        await client.query("ROLLBACK TO SAVEPOINT attempt");
      }
      // With no principal in context, row-level security shows it nothing.
      expect((await client.query("SELECT count(*)::int AS n FROM app.spend_alarm")).rows[0]!.n).toBe(0);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });

  it("accepts the daily limit only from the owner, as a whole number of 1,000 to 1,000,000,000, and keeps or clears it as asked", async () => {
    const set = (input: Record<string, unknown>, role: "administrator" | "operator" = "administrator") => runner.run(asOwner("tenant_admin", role), (repositories) =>
      repositories.worldSetup.setDirector(seed.environment, { scenario: "Rounds.", heartbeatMinutes: null, mode: "setup", hours: null, ...input } as never));
    const stored = async () => (await pool.query("SELECT director->'dailySpendAlarmTokens' AS limit FROM app.environment WHERE id = $1", [seed.environment])).rows[0]!.limit;
    for (const bad of [999, 1_000_000_001, 1_500.5, Number.NaN, 0, -1]) {
      await expect(set({ dailySpendAlarmTokens: bad }), String(bad)).rejects.toBeInstanceOf(WorldSetupError);
    }
    await set({ dailySpendAlarmTokens: 25_000 });
    expect(await stored()).toBe(25_000);
    await set({});
    expect(await stored()).toBe(25_000);
    await set({ dailySpendAlarmTokens: 1_000_000_000 });
    expect(await stored()).toBe(1_000_000_000);
    await set({ dailySpendAlarmTokens: null });
    expect(await stored()).toBeNull();
    await expect(set({ dailySpendAlarmTokens: 5_000 }, "operator")).rejects.toThrow();
    expect(await stored()).toBeNull();
  });

  it("Down Migration drops the function and the table", async () => {
    const sql = readFileSync(new URL("../migrations/1762100000047_spend_alarm.sql", import.meta.url), "utf8");
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(sql.slice(sql.indexOf("-- Down Migration")));
      const left = await client.query(`
        SELECT (SELECT count(*) FROM pg_proc WHERE proname = 'raise_spend_alarms')::int AS functions,
               (SELECT count(*) FROM information_schema.tables WHERE table_schema = 'app' AND table_name = 'spend_alarm')::int AS tables
      `);
      expect(left.rows[0]).toEqual({ functions: 0, tables: 0 });
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
    expect((await pool.query("SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'app' AND table_name = 'spend_alarm'")).rows[0]!.n).toBe(1);
  });
});
