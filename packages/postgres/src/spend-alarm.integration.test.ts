import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Pool } from "pg";

import { PgTenantTransactionRunner, type VerifiedPrincipalContext } from "./transaction-runner.js";
import { WorldSetupError, type DirectorSettings } from "./world-setup-repository.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const seed = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  environment: "f6f357b8-490c-437a-83ea-f0fb88a421de",
  owner: "f3986a6d-7f37-4da6-aa4a-b0dc74d696dc",
});
const MODEL = "spend-alarm-test";
const operatorId = "7f300000-0000-4000-8000-000000000001";
const ZONE = "Asia/Tokyo";

const member = (organizationRole: "administrator" | "operator", operation = "tenant_admin"): VerifiedPrincipalContext => ({
  principalId: organizationRole === "administrator" ? seed.owner : operatorId, principalType: "interactive_user", organizationRole,
  organizationId: seed.organization, environmentIds: [seed.environment], operation,
});

const base: DirectorSettings = { scenario: "Rounds.", heartbeatMinutes: null, mode: "setup", hours: null };

describeDatabase("The Spend_Alarm check", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;
  let original: { director: unknown; timeZone: string };

  const claim = (context = member("administrator")) =>
    runner.run(context, (repositories) => repositories.worldSetup.claimSpendWarning(seed.environment));
  const setAlarm = (spendAlarm: number | null) =>
    runner.run(member("administrator"), (repositories) => repositories.worldSetup.setDirector(seed.environment, { ...base, spendAlarm }));
  const directorOf = async () =>
    (await pool.query("SELECT director FROM app.environment WHERE id = $1", [seed.environment])).rows[0].director as Record<string, unknown>;
  /** The start of the World's local day, as the database sees it. */
  const dayStart = async () =>
    (await pool.query<{ s: Date }>("SELECT date_trunc('day', now() AT TIME ZONE $1::text) AT TIME ZONE $1::text AS s", [ZONE])).rows[0]!.s;
  const use = (calledAt: Date, input: number | null, output: number | null) =>
    pool.query(`
      INSERT INTO app.model_usage_record (organization_id, environment_id, actor_kind, model_identifier, input_tokens, output_tokens, elapsed_ms, called_at)
      VALUES ($1, $2, 'director', $3, $4, $5, 10, $6)
    `, [seed.organization, seed.environment, MODEL, input, output, calledAt]);

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 3 });
    runner = new PgTenantTransactionRunner(pool);
    const row = (await pool.query("SELECT director, time_zone FROM app.environment WHERE id = $1", [seed.environment])).rows[0];
    original = { director: row.director, timeZone: row.time_zone };
    await pool.query("INSERT INTO app.app_user (id, auth_subject) VALUES ($1, $2) ON CONFLICT DO NOTHING", [operatorId, "spend-test:operator"]);
    await pool.query("INSERT INTO app.membership (organization_id, user_id, role, status) VALUES ($1, $2, 'operator', 'active') ON CONFLICT DO NOTHING",
      [seed.organization, operatorId]);
  });

  beforeEach(async () => {
    await pool.query("DELETE FROM app.model_usage_record WHERE model_identifier = $1", [MODEL]);
    await pool.query("UPDATE app.environment SET time_zone = $2, director = $3::jsonb WHERE id = $1", [seed.environment, ZONE, JSON.stringify(base)]);
  });

  afterAll(async () => {
    await pool.query("DELETE FROM app.model_usage_record WHERE model_identifier = $1", [MODEL]);
    await pool.query("DELETE FROM app.pending_work WHERE dedupe_key = $1", [MODEL]);
    await pool.query("UPDATE app.environment SET time_zone = $2, director = $3::jsonb WHERE id = $1",
      [seed.environment, original.timeZone, JSON.stringify(original.director)]);
    await pool.query("DELETE FROM app.membership WHERE user_id = $1", [operatorId]);
    await pool.query("DELETE FROM app.app_user WHERE id = $1", [operatorId]);
    await pool.end();
  });

  it("never warns when no alarm is set, however much was used", async () => {
    await use(new Date(), 5_000_000, 5_000_000);
    expect(await claim()).toBeNull();
    expect(await directorOf()).not.toHaveProperty("spendAlarmWarnedOn");
  });

  it("warns once the day's input plus output tokens pass the alarm, and not before", async () => {
    await setAlarm(1_000);
    await use(new Date(), 400, 500);
    // 900 does not pass 1,000; exactly the alarm does not pass it either.
    expect(await claim()).toBeNull();
    await use(new Date(), 100, null);
    expect(await claim()).toBeNull();
    // A null token count adds nothing, and one more token passes it.
    await use(new Date(), null, 1);
    expect(await claim()).toEqual({ tokens: 1_001, alarm: 1_000 });
  });

  it("warns once a local day, and again on the next one", async () => {
    await setAlarm(100);
    await use(new Date(), 90, 90);
    expect(await claim()).toEqual({ tokens: 180, alarm: 100 });
    expect(await claim()).toBeNull();
    expect(await claim()).toBeNull();
    // The day the warning was given is kept with the World's other settings.
    const today = (await pool.query<{ d: string }>("SELECT to_char(now() AT TIME ZONE $1::text, 'YYYY-MM-DD') AS d", [ZONE])).rows[0]!.d;
    expect((await directorOf()).spendAlarmWarnedOn).toBe(today);
    // Saving the settings again does not forget it, so a save is no second warning.
    await setAlarm(100);
    expect(await claim()).toBeNull();
    // The next local day: yesterday's mark is old, so it warns again.
    await pool.query("UPDATE app.environment SET director = jsonb_set(director, '{spendAlarmWarnedOn}', '\"2000-01-01\"') WHERE id = $1", [seed.environment]);
    expect(await claim()).toEqual({ tokens: 180, alarm: 100 });
  });

  it("counts the World's own local day: before it began is not today", async () => {
    await setAlarm(100);
    const start = await dayStart();
    await use(new Date(start.getTime() - 60_000), 1_000, 1_000);
    expect(await claim()).toBeNull();
    await use(new Date(start.getTime()), 60, 60);
    expect(await claim()).toEqual({ tokens: 120, alarm: 100 });
  });

  it("does not warn for a member who may not edit the setup, or outside the setup operation", async () => {
    await setAlarm(10);
    await use(new Date(), 100, 100);
    await expect(claim(member("operator"))).rejects.toBeInstanceOf(WorldSetupError);
    await expect(claim(member("administrator", "tenant_read"))).rejects.toBeInstanceOf(WorldSetupError);
    expect(await directorOf()).not.toHaveProperty("spendAlarmWarnedOn");
  });

  it("does not count or reveal another organization's usage to its own administrator", async () => {
    const otherOrg = "70adca9e-1562-4f58-bc85-d810278f3aa1";
    const otherWorld = "f6f357b8-490c-437a-83ea-f0fb88a42aa2";
    const otherAdmin = "f3986a6d-7f37-4da6-aa4a-b0dc74d69aa3";
    const cleanup = async () => {
      for (const table of ["model_usage_record", "membership", "environment"]) await pool.query(`DELETE FROM app.${table} WHERE organization_id = $1`, [otherOrg]);
      await pool.query("DELETE FROM app.app_user WHERE id = $1", [otherAdmin]);
      await pool.query("DELETE FROM app.organization WHERE id = $1", [otherOrg]);
    };
    await cleanup();
    try {
      await pool.query("INSERT INTO app.organization (id, name) VALUES ($1, 'Spend Other Org')", [otherOrg]);
      await pool.query("INSERT INTO app.environment (id, organization_id, name, time_zone, director) VALUES ($1, $2, 'Spend Other World', $3, $4::jsonb)",
        [otherWorld, otherOrg, ZONE, JSON.stringify({ ...base, spendAlarm: 10 })]);
      await pool.query("INSERT INTO app.app_user (id, auth_subject) VALUES ($1, 'spend-test:other-admin')", [otherAdmin]);
      await pool.query("INSERT INTO app.membership (organization_id, user_id, role, status) VALUES ($1, $2, 'administrator', 'active')", [otherOrg, otherAdmin]);
      // This World has used far more than its alarm; the other World has used nothing.
      await setAlarm(10);
      await use(new Date(), 5_000, 5_000);
      const other: VerifiedPrincipalContext = {
        principalId: otherAdmin, principalType: "interactive_user", organizationRole: "administrator",
        organizationId: otherOrg, environmentIds: [otherWorld], operation: "tenant_admin",
      };
      // Their own World: none of this World's usage is counted.
      expect(await runner.run(other, (repositories) => repositories.worldSetup.claimSpendWarning(otherWorld))).toBeNull();
      // This World: nothing is revealed and nothing is marked, whether it refuses or answers nothing.
      const crossed = await runner.run(other, (repositories) => repositories.worldSetup.claimSpendWarning(seed.environment)).then(() => null, (error: unknown) => error);
      if (crossed !== null) expect(crossed).toBeInstanceOf(WorldSetupError);
      expect(await directorOf()).not.toHaveProperty("spendAlarmWarnedOn");
      // The owner of this World still gets its own warning, untouched by the other World.
      expect(await claim()).toEqual({ tokens: 10_000, alarm: 10 });
    } finally {
      await cleanup();
    }
  });

  it("stops nothing and delays nothing: waiting work and Thoughts are as they were", async () => {
    await setAlarm(10);
    await use(new Date(), 100, 100);
    await pool.query(`
      INSERT INTO app.pending_work (organization_id, environment_id, kind, dedupe_key, run_after)
      VALUES ($1, $2, 'heartbeat', $3, now() + interval '1 hour') ON CONFLICT DO NOTHING
    `, [seed.organization, seed.environment, MODEL]);
    const work = () => pool.query(
      "SELECT id, status, run_after, attempts FROM app.pending_work WHERE environment_id = $1 AND dedupe_key = $2", [seed.environment, MODEL]);
    const thoughts = () => pool.query("SELECT id, urge, scaled_urge FROM app.mate_thought WHERE environment_id = $1 ORDER BY id", [seed.environment]);
    const [before, thoughtsBefore] = [await work(), await thoughts()];
    expect(before.rows).toHaveLength(1);
    expect(await claim()).not.toBeNull();
    expect((await work()).rows).toEqual(before.rows);
    expect((await thoughts()).rows).toEqual(thoughtsBefore.rows);
  });
});
