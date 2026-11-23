import { readFileSync } from "node:fs";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool, type PoolClient } from "pg";

import { PgTenantTransactionRunner, type VerifiedPrincipalContext } from "./transaction-runner.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const MIGRATION = new URL("../migrations/1762100000067_device_cards_at_a_glance.sql", import.meta.url);

const seed = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  environment: "f6f357b8-490c-437a-83ea-f0fb88a421de",
  owner: "f3986a6d-7f37-4da6-aa4a-b0dc74d696dc",
  agent: "d504c891-d4d7-43ba-b30e-8fd9540f134b",
});
const ids = Object.freeze({
  lock: "7f000000-0000-4000-8000-000000000001",
  other: "7f000000-0000-4000-8000-000000000002",
  foreign: "7f000000-0000-4000-8000-000000000003",
  tool: "7f000000-0000-4000-8000-000000000004",
  mate: "7f000000-0000-4000-8000-0000000000a1",
  otherWorld: "7f000000-0000-4000-8000-0000000000e1",
  operator: "7f000000-0000-4000-8000-0000000000f1",
});
const DOORBELL = "tuya.event.doorbell";
const BATTERY = "tuya.reading.battery-state";
const REMOTE = "tuya.action.remote-unlock";
const NAME = "Glance cards test";

const asAgent: VerifiedPrincipalContext = {
  principalId: seed.agent, principalType: "background_agent", organizationId: seed.organization,
  environmentIds: [seed.environment], operation: "character_write",
};

describeDatabase("PostgreSQL: device cards at a glance (the database)", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;

  async function addDevice(id: string, alias: string, environment = seed.environment) {
    await pool.query(`INSERT INTO app.provider (id, organization_id, environment_id, kind, display_alias, status)
                      VALUES ($1, $2, $3, 'installed_device', $4, 'inactive')`, [id, seed.organization, environment, `${NAME} ${alias}`]);
    await pool.query(`INSERT INTO app.installed_device (provider_id, organization_id, environment_id, device_model_id)
                      VALUES ($1, $2, $3, (SELECT id FROM catalog.device_model WHERE slug = 'tuya-door-lock'))`, [id, seed.organization, environment]);
    for (const [name, kind] of [[DOORBELL, "read"], [BATTERY, "read"], [REMOTE, "physical_action"]]) {
      await pool.query(`INSERT INTO app.provider_capability (organization_id, environment_id, provider_id, name, kind)
                        VALUES ($1, $2, $3, $4, $5)`, [seed.organization, environment, id, name, kind]);
    }
  }

  async function asRuntime<T>(principal: string, run: (client: PoolClient) => Promise<T>, operation = "action_approval"): Promise<T> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL ROLE dead_reckoning_runtime");
      await client.query("SELECT set_config('app.principal_id', $1, true)", [principal]);
      await client.query("SELECT set_config('app.principal_type', 'interactive_user', true)");
      await client.query("SELECT set_config('app.organization_id', $1, true)", [seed.organization]);
      await client.query("SELECT set_config('app.environment_ids', $1, true)", [JSON.stringify([seed.environment])]);
      await client.query("SELECT set_config('app.operation', $1, true)", [operation]);
      const result = await run(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
  const setUse = (provider: string, name: string, use: string | null, principal = seed.owner, environment = seed.environment, operation = "action_approval") =>
    asRuntime(principal, (client) => client.query("SELECT app.set_capability_use($1, $2, $3, $4)", [environment, provider, name, use]), operation);
  const columns = async (provider: string, name: string) =>
    (await pool.query("SELECT owner_enabled, hidden_by_owner FROM app.provider_capability WHERE provider_id = $1 AND name = $2", [provider, name])).rows[0] as
      { owner_enabled: boolean; hidden_by_owner: boolean };
  const check = (provider: string, checks: unknown[]) =>
    asRuntime(seed.owner, (client) => client.query("SELECT app.apply_device_checks($1, $2::jsonb, now())", [provider, JSON.stringify(checks)]), "tenant_admin");
  const status = async (provider: string, name: string) =>
    (await pool.query("SELECT status, observed_result FROM app.provider_capability WHERE provider_id = $1 AND name = $2", [provider, name])).rows[0] as
      { status: string; observed_result: string | null };
  const observe = (provider: string, name: string, key: string) =>
    pool.query(`INSERT INTO app.observation (organization_id, environment_id, provider_id, provider_kind, source_identity,
        source_time_status, observation_type, fact, idempotency_key)
      VALUES ($1, $2, $3, 'installed_device', 'glance-test', 'unavailable', $4, '{"value":"1"}'::jsonb, $5)`, [seed.organization, seed.environment, provider, name, key]);
  const mateView = async () => {
    const crew = await runner.run(asAgent, (repositories) => repositories.channel.crew(seed.environment));
    const body = crew.find((mate) => mate.id === ids.mate)!.body!;
    return {
      abilities: body.capabilities.filter((c) => c.ownerEnabled !== false).map((c) => c.name),
      // A Mate knows its Body replaced "not as an ability" in Requirement 7.3: a Not using sense is listed, marked off.
      off: body.capabilities.filter((c) => c.ownerEnabled === false).map((c) => c.name),
      latest: body.latest.map((o) => o.observationType),
      readings: (body.senseReadings ?? []).map((o) => o.observationType),
    };
  };

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 4 });
    runner = new PgTenantTransactionRunner(pool);
    await cleanup(pool);
    await pool.query("INSERT INTO app.environment (id, organization_id, name) VALUES ($1, $2, $3)", [ids.otherWorld, seed.organization, `${NAME} other world`]);
    await addDevice(ids.lock, "lock");
    await addDevice(ids.other, "other lock");
    await addDevice(ids.foreign, "foreign lock", ids.otherWorld);
    await addDevice(ids.tool, "shared tool");
    await pool.query("INSERT INTO app.app_user (id, auth_subject) VALUES ($1, $2)", [ids.operator, `${NAME} operator`]);
    await pool.query("INSERT INTO app.membership (organization_id, user_id, role) VALUES ($1, $2, 'operator')", [seed.organization, ids.operator]);
    await pool.query(`INSERT INTO app.mate (id, organization_id, environment_id, display_name, profile, continuity)
                      VALUES ($1, $2, $3, $4, '{}'::jsonb, '{}'::jsonb)`, [ids.mate, seed.organization, seed.environment, `${NAME} Mate`]);
    await pool.query("INSERT INTO app.embodiment (organization_id, environment_id, mate_id, provider_id) VALUES ($1, $2, $3, $4)",
      [seed.organization, seed.environment, ids.mate, ids.lock]);
  });

  afterAll(async () => {
    await cleanup(pool);
    await pool.end();
  });

  it("lets the owner set each state on a sense and on an action and read it back", async () => {
    for (const name of [DOORBELL, REMOTE]) {
      await setUse(ids.lock, name, "not_using");
      expect(await columns(ids.lock, name)).toEqual({ owner_enabled: false, hidden_by_owner: false });
      await setUse(ids.lock, name, "not_on_device");
      expect(await columns(ids.lock, name)).toEqual({ owner_enabled: false, hidden_by_owner: true });
      await setUse(ids.lock, name, "in_use");
      expect(await columns(ids.lock, name)).toEqual({ owner_enabled: true, hidden_by_owner: false });
    }
    expect(await columns(ids.other, DOORBELL)).toEqual({ owner_enabled: true, hidden_by_owner: false });
  });

  it("refuses a member who is not the owner, another device's World, a missing capability, and a bad value", async () => {
    await expect(setUse(ids.lock, DOORBELL, "not_using", ids.operator)).rejects.toMatchObject({ code: "42501" });
    await expect(setUse(ids.lock, DOORBELL, "not_using", seed.owner, seed.environment, "tenant_read")).rejects.toMatchObject({ code: "42501" });
    await expect(setUse(ids.foreign, DOORBELL, "not_using")).rejects.toMatchObject({ code: "42501" });
    await expect(setUse(ids.lock, DOORBELL, "not_using", seed.owner, ids.otherWorld)).rejects.toMatchObject({ code: "42501" });
    await expect(setUse("7f000000-0000-4000-8000-0000000000aa", DOORBELL, "not_using")).rejects.toMatchObject({ code: "42501" });
    await expect(setUse(ids.lock, "tuya.event.nothing", "not_using")).rejects.toMatchObject({ code: "P0002", message: "this device has no capability by that name" });
    for (const bad of [null, "", "off", "hidden", "IN_USE"]) {
      await expect(setUse(ids.lock, DOORBELL, bad)).rejects.toMatchObject({ code: "22023" });
    }
    expect(await columns(ids.lock, DOORBELL)).toEqual({ owner_enabled: true, hidden_by_owner: false });
    expect(await columns(ids.foreign, DOORBELL)).toEqual({ owner_enabled: true, hidden_by_owner: false });
  });

  it("expires a waiting, unclaimed action when it is not in use, and does not bring it back", async () => {
    const cap = (await pool.query<{ id: string }>("SELECT id FROM app.provider_capability WHERE provider_id = $1 AND name = $2", [ids.lock, REMOTE])).rows[0]!.id;
    const insert = async () => (await pool.query<{ id: string }>(`INSERT INTO app.action_record (organization_id, environment_id, provider_id, capability_id, requested_by, purpose,
        parameters, stopping_condition, intended_result, approval_status, approval, command, expires_at, command_status)
      VALUES ($1, $2, $3, $4, 'owner', 'test', '{}', '{}', '{}', 'approved', '{}', '{"action":"find"}', now() + interval '10 minutes', 'not_claimed') RETURNING id`,
      [seed.organization, seed.environment, ids.lock, cap])).rows[0]!.id;
    const approval = async (id: string) => (await pool.query("SELECT approval_status, finished_at FROM app.action_record WHERE id = $1", [id])).rows[0];
    for (const use of ["not_using", "not_on_device"]) {
      await setUse(ids.lock, REMOTE, "in_use");
      const id = await insert();
      await setUse(ids.lock, REMOTE, use);
      expect(await approval(id)).toMatchObject({ approval_status: "expired" });
      expect((await approval(id)).finished_at).not.toBeNull();
      await setUse(ids.lock, REMOTE, "in_use");
      expect(await approval(id)).toMatchObject({ approval_status: "expired" });
    }
    // Setting it In use while a new action waits leaves that action alone.
    const waiting = await insert();
    await setUse(ids.lock, REMOTE, "in_use");
    expect(await approval(waiting)).toMatchObject({ approval_status: "approved", finished_at: null });
    await pool.query("DELETE FROM app.action_record WHERE provider_id = $1", [ids.lock]);
  });

  it("gives a Not using or Not on this device sense to no Mate, keeps its Observations, and gives it back when put back", async () => {
    await observe(ids.lock, DOORBELL, "glance-1");
    await observe(ids.lock, BATTERY, "glance-2");
    await observe(ids.tool, DOORBELL, "glance-3");
    expect((await mateView()).abilities).toContain(DOORBELL);
    expect((await mateView()).latest).toContain(DOORBELL);
    const shared = async () => (await runner.run(asAgent, (repositories) => repositories.channel.sharedReadings(seed.environment)))
      .filter((reading) => reading.providerId === ids.tool).map((reading) => reading.observationType);
    const between = async () => (await runner.run(asAgent, (repositories) =>
      repositories.channel.readingsBetween(seed.environment, ids.lock, null, new Date(Date.now() + 60_000).toISOString(), 10))).map((reading) => reading.observationType);
    expect(await shared()).toEqual([DOORBELL]);

    for (const use of ["not_using", "not_on_device"]) {
      await setUse(ids.lock, DOORBELL, use);
      await setUse(ids.tool, DOORBELL, use);
      const view = await mateView();
      expect(view.abilities).not.toContain(DOORBELL);
      // Not using: its own Mate is told it is off, never its readings; Not on this device: not at all.
      expect(view.off).toEqual(use === "not_using" ? [DOORBELL] : []);
      expect(view.latest).not.toContain(DOORBELL);
      expect(view.readings).not.toContain(DOORBELL);
      expect(view.abilities).toContain(BATTERY);
      expect(view.readings).toContain(BATTERY);
      expect(await between()).not.toContain(DOORBELL);
      expect(await shared()).toEqual([]);
      const stored = await pool.query("SELECT 1 FROM app.observation WHERE provider_id = $1 AND observation_type = $2", [ids.lock, DOORBELL]);
      expect(stored.rowCount).toBe(1);
    }
    await setUse(ids.lock, DOORBELL, "in_use");
    await setUse(ids.tool, DOORBELL, "in_use");
    expect((await mateView()).abilities).toContain(DOORBELL);
    expect((await mateView()).latest).toContain(DOORBELL);
    expect(await shared()).toEqual([DOORBELL]);
  });

  it("does not change a Not on this device capability on a Check_Round that names it, and still changes a Not using one", async () => {
    const reports = [{ capability: BATTERY, ok: true, result: "Battery fine." }, { capability: DOORBELL, ok: true, result: "Bell fine." }];
    await setUse(ids.lock, BATTERY, "not_on_device");
    await setUse(ids.lock, DOORBELL, "not_using");
    await check(ids.lock, reports);
    expect(await status(ids.lock, BATTERY)).toEqual({ status: "unverified", observed_result: null });
    expect(await status(ids.lock, DOORBELL)).toEqual({ status: "available", observed_result: "Bell fine." });
    // Put back: it takes its status from the next round and keeps what was stored.
    await setUse(ids.lock, BATTERY, "in_use");
    await check(ids.lock, reports);
    expect(await status(ids.lock, BATTERY)).toEqual({ status: "available", observed_result: "Battery fine." });
    await setUse(ids.lock, DOORBELL, "in_use");
  });

  it("keeps the state through a new check report", async () => {
    await setUse(ids.other, DOORBELL, "not_on_device");
    await check(ids.other, [{ capability: DOORBELL, ok: true, result: "x" }]);
    await check(ids.other, [{ capability: DOORBELL, ok: false, result: "y" }]);
    expect(await columns(ids.other, DOORBELL)).toEqual({ owner_enabled: false, hidden_by_owner: true });
    await setUse(ids.other, DOORBELL, "in_use");
  });

  it("changes no row-level security policy and adds no grant on a table", () => {
    const sql = readFileSync(MIGRATION, "utf8");
    expect(sql).not.toMatch(/\b(CREATE|ALTER|DROP) POLICY\b/);
    expect(sql).not.toMatch(/GRANT\s+(SELECT|INSERT|UPDATE|DELETE|ALL)\b/i);
    expect(sql).not.toMatch(/GRANT\s+\w+\s+ON\s+(TABLE\s+)?(app|catalog)\.\w+\s+TO/i);
    expect(sql.match(/-- Down Migration/g)).toHaveLength(1);
  });

  it("restores app.apply_device_checks as 063 has it and drops the function in its Down Migration", async () => {
    const sql = readFileSync(MIGRATION, "utf8");
    const down = sql.slice(sql.indexOf("-- Down Migration"));
    const functionOf = (text: string) => {
      const start = text.indexOf("FUNCTION app.apply_device_checks(target_provider_id uuid, checks jsonb, reported timestamptz)\nRETURNS");
      return text.slice(start, text.indexOf("\n$$;", start));
    };
    const original = readFileSync(new URL("../migrations/1762100000063_apply_device_checks.sql", import.meta.url), "utf8");
    expect(functionOf(down)).toBe(functionOf(original));
    expect(functionOf(sql.slice(0, sql.indexOf("-- Down Migration")))).toContain("NOT c.hidden_by_owner");

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(down);
      expect((await client.query("SELECT to_regprocedure('app.set_capability_use(uuid, uuid, text, text)') AS gone")).rows[0].gone).toBeNull();
      const body = await client.query("SELECT prosrc FROM pg_proc WHERE oid = 'app.apply_device_checks(uuid, jsonb, timestamptz)'::regprocedure");
      expect(body.rows[0].prosrc).not.toContain("hidden_by_owner");
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
    const after = await pool.query("SELECT prosrc FROM pg_proc WHERE oid = 'app.apply_device_checks(uuid, jsonb, timestamptz)'::regprocedure");
    expect(after.rows[0].prosrc).toContain("hidden_by_owner");
  });
});

async function cleanup(pool: Pool): Promise<void> {
  const devices = [[ids.lock, ids.other, ids.foreign, ids.tool]];
  await pool.query("DELETE FROM app.action_record WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.observation WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.embodiment WHERE mate_id = $1", [ids.mate]);
  await pool.query("DELETE FROM app.mate WHERE id = $1", [ids.mate]);
  await pool.query("DELETE FROM app.provider_capability WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.installed_device WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.provider WHERE id = ANY($1)", devices);
  await pool.query("DELETE FROM app.membership WHERE user_id = $1", [ids.operator]);
  await pool.query("DELETE FROM app.app_user WHERE id = $1", [ids.operator]);
  await pool.query("DELETE FROM app.environment WHERE id = $1", [ids.otherWorld]);
}
