import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool, type PoolClient } from "pg";

import { PgTenantTransactionRunner, type VerifiedPrincipalContext } from "./transaction-runner.js";
import type { DeviceInventory } from "./controller-repository.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const MIGRATION = new URL("../migrations/1762100000062_tidy_device_cards.sql", import.meta.url);

const seed = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  environment: "f6f357b8-490c-437a-83ea-f0fb88a421de",
  owner: "f3986a6d-7f37-4da6-aa4a-b0dc74d696dc",
});
const ids = Object.freeze({
  lock: "7e000000-0000-4000-8000-000000000001",
  other: "7e000000-0000-4000-8000-000000000002",
  foreign: "7e000000-0000-4000-8000-000000000003",
  otherWorld: "7e000000-0000-4000-8000-0000000000e1",
  operator: "7e000000-0000-4000-8000-0000000000f1",
});
const DOORBELL = "tuya.event.doorbell";
const DURESS = "tuya.event.hijack";
const REQUEST = "tuya.event.unlock-request";
const BATTERY = "tuya.reading.battery-state";
const REMOTE = "tuya.action.remote-unlock";
const NAME = "Tidy cards test";

const sha = (value: string) => createHash("sha256").update(value).digest();
const asOwner = (operation: string): VerifiedPrincipalContext => ({
  principalId: seed.owner, principalType: "interactive_user", organizationRole: "administrator",
  organizationId: seed.organization, environmentIds: [seed.environment], operation,
});

describeDatabase("PostgreSQL: tidy device cards (the database)", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;
  let boardId: string;

  async function addDevice(id: string, alias: string, environment = seed.environment) {
    await pool.query(`INSERT INTO app.provider (id, organization_id, environment_id, kind, display_alias, status)
                      VALUES ($1, $2, $3, 'installed_device', $4, 'inactive')`, [id, seed.organization, environment, `${NAME} ${alias}`]);
    await pool.query(`INSERT INTO app.installed_device (provider_id, organization_id, environment_id, device_model_id)
                      VALUES ($1, $2, $3, (SELECT id FROM catalog.device_model WHERE slug = 'tuya-door-lock'))`, [id, seed.organization, environment]);
    for (const [name, kind] of [[DOORBELL, "read"], [DURESS, "read"], [BATTERY, "read"], [REMOTE, "physical_action"]]) {
      await pool.query(`INSERT INTO app.provider_capability (organization_id, environment_id, provider_id, name, kind)
                        VALUES ($1, $2, $3, $4, $5)`, [seed.organization, environment, id, name, kind]);
    }
  }

  /** Run SQL as the runtime role with a verified interactive context, in one transaction. */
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
  const hide = (provider: string, name: string, hidden: boolean | null, principal = seed.owner, environment = seed.environment, operation = "action_approval") =>
    asRuntime(principal, (client) => client.query("SELECT app.set_capability_hidden($1, $2, $3, $4)", [environment, provider, name, hidden]), operation);
  const hiddenOf = async (provider: string, name: string) =>
    (await pool.query("SELECT hidden_by_owner FROM app.provider_capability WHERE provider_id = $1 AND name = $2", [provider, name])).rows[0]?.hidden_by_owner as boolean;

  /** Saves a definition list on the lock's model in a transaction that is rolled back; returns the refusal message, if any. */
  async function saveDefinitions(definitions: unknown[]): Promise<string | null> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("UPDATE catalog.device_model SET capability_definitions = $1::jsonb, connections = '[]'::jsonb WHERE slug = 'tuya-door-lock'", [JSON.stringify(definitions)]);
      return null;
    } catch (error) {
      return (error as Error).message;
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  }
  const read = (card?: unknown, kind = "read") => ({ name: "x.event.thing", kind, summary: "A thing.", ...(card === undefined ? {} : { card }) });

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 4 });
    runner = new PgTenantTransactionRunner(pool);
    await cleanup(pool);
    await pool.query("INSERT INTO app.environment (id, organization_id, name) VALUES ($1, $2, $3)", [ids.otherWorld, seed.organization, `${NAME} other world`]);
    await addDevice(ids.lock, "lock");
    await addDevice(ids.other, "other lock");
    await addDevice(ids.foreign, "foreign lock", ids.otherWorld);
    await pool.query("INSERT INTO app.app_user (id, auth_subject) VALUES ($1, $2)", [ids.operator, `${NAME} operator`]);
    await pool.query("INSERT INTO app.membership (organization_id, user_id, role) VALUES ($1, $2, 'operator')", [seed.organization, ids.operator]);
    const code = randomBytes(18).toString("base64url");
    await runner.run(asOwner("tenant_admin"), (repositories) =>
      repositories.worldSetup.createPairing(seed.environment, ids.lock, sha(code), new Date(Date.now() + 60_000)));
    const token = randomBytes(32).toString("base64url");
    await pool.query("SELECT * FROM app.pair_controller($1, $2, 'Raspberry Pi Zero W Rev 1.1')", [sha(code), sha(token)]);
    boardId = (await pool.query<{ principal_id: string }>("SELECT principal_id FROM app.resolve_controller($1)", [sha(token)])).rows[0]!.principal_id;
  });

  afterAll(async () => {
    await cleanup(pool);
    await pool.end();
  });

  describe("the registry check for a card entry", () => {
    it("accepts a definition with no card and a well-formed card", async () => {
      expect(await saveDefinitions([read()])).toBeNull();
      expect(await saveDefinitions([read({})])).toBeNull();
      expect(await saveDefinitions([read({ group: "unlocks", groupLabel: "Unlocks", method: "password", more: false })])).toBeNull();
      expect(await saveDefinitions([read({ more: true })])).toBeNull();
    });

    it.each([
      ["a card that is not an object", "oops", "must be an object"],
      ["a group that is not a slug", { group: "Not A Slug", groupLabel: "x" }, "must be a short slug"],
      ["a group that is not text", { group: 4, groupLabel: "x" }, "group in the card entry of x.event.thing must be text"],
      ["a group with no label", { group: "unlocks" }, "has a group but no groupLabel"],
      ["a group with a blank label", { group: "unlocks", groupLabel: " " }, "has a group but no groupLabel"],
      ["a method that is not text", { method: 3 }, "method in the card entry of x.event.thing must be text"],
      ["text over 40 characters", { method: "m".repeat(41) }, "is over 40 characters"],
      ["a more that is not a boolean", { more: "yes" }, "must be true or false"],
    ])("refuses %s with its own message", async (_label, card, message) => {
      expect(await saveDefinitions([read(card)])).toContain(message);
    });

    it("refuses a card on a physical action", async () => {
      expect(await saveDefinitions([read({ more: true }, "physical_action")])).toContain("not a read capability");
    });
  });

  it("describes the lock's groups, with the doorbell, duress and unlock request under More", async () => {
    const row = await pool.query<{ definitions: Array<{ name: string; card?: Record<string, unknown> }> }>(
      "SELECT capability_definitions AS definitions FROM catalog.device_model WHERE slug = 'tuya-door-lock'");
    const card = (name: string) => row.rows[0]!.definitions.find((item) => item.name === name)?.card;
    for (const [name, method] of [["fingerprint", "fingerprint"], ["password", "password"], ["temporary", "temporary code"], ["card", "card"], ["app", "app"]]) {
      expect(card(`tuya.event.unlock-${name}`)).toEqual({ group: "unlocks", groupLabel: "Unlocks", method, more: false });
    }
    expect(card("tuya.event.lock-alarm")).toEqual({ group: "alarms", groupLabel: "Alarms", method: "alarm", more: false });
    for (const name of [DOORBELL, DURESS, REQUEST]) expect(card(name)).toEqual({ more: true });
    expect(card(BATTERY)).toBeUndefined();
    expect(card(REMOTE)).toBeUndefined();
    expect(row.rows[0]!.definitions).toHaveLength(11);
  });

  describe("app.set_capability_hidden", () => {
    it("lets the owner hide and show a read capability, and leaves the others alone", async () => {
      await hide(ids.lock, DOORBELL, true);
      expect(await hiddenOf(ids.lock, DOORBELL)).toBe(true);
      expect(await hiddenOf(ids.lock, DURESS)).toBe(false);
      expect(await hiddenOf(ids.other, DOORBELL)).toBe(false);
      await hide(ids.lock, DOORBELL, false);
      expect(await hiddenOf(ids.lock, DOORBELL)).toBe(false);
    });

    it("refuses a physical action, a missing name, and a missing value", async () => {
      await expect(hide(ids.lock, REMOTE, true)).rejects.toMatchObject({ code: "P0002" });
      await expect(hide(ids.lock, "tuya.event.nothing", true)).rejects.toMatchObject({ code: "P0002" });
      await expect(hide(ids.lock, DOORBELL, null)).rejects.toMatchObject({ code: "22023" });
      expect(await hiddenOf(ids.lock, REMOTE)).toBe(false);
    });

    it("refuses another device's name, another World, and a missing device", async () => {
      // The other device has the name, but a name belongs to the device it is asked for.
      await hide(ids.other, DURESS, true);
      expect(await hiddenOf(ids.lock, DURESS)).toBe(false);
      await hide(ids.other, DURESS, false);
      await expect(hide(ids.foreign, DOORBELL, true)).rejects.toMatchObject({ code: "42501" });
      await expect(hide(ids.lock, DOORBELL, true, seed.owner, ids.otherWorld)).rejects.toMatchObject({ code: "42501" });
      await expect(hide("7e000000-0000-4000-8000-0000000000aa", DOORBELL, true)).rejects.toMatchObject({ code: "42501" });
      expect(await hiddenOf(ids.foreign, DOORBELL)).toBe(false);
    });

    it("refuses a member who is not the owner, and the wrong operation", async () => {
      await expect(hide(ids.lock, DOORBELL, true, ids.operator)).rejects.toMatchObject({ code: "42501" });
      await expect(hide(ids.lock, DOORBELL, true, seed.owner, seed.environment, "tenant_read")).rejects.toMatchObject({ code: "42501" });
      expect(await hiddenOf(ids.lock, DOORBELL)).toBe(false);
    });

    it("keeps a hidden sense after a board reports again", async () => {
      await hide(ids.lock, DOORBELL, true);
      const report = (signature: string): DeviceInventory => ({
        board: "Raspberry Pi Zero W Rev 1.1", agentVersion: "test", signature,
        parts: [{ model: "tuya-door-lock", candidates: [], via: "cloud", description: "Lock", checks: [{ capability: DOORBELL, ok: true }] }],
      });
      const asBoard: VerifiedPrincipalContext = {
        principalId: boardId, principalType: "environment_gateway", organizationId: seed.organization,
        environmentIds: [seed.environment], operation: "controller_report",
      };
      await runner.run(asBoard, (repositories) => repositories.controller.report(ids.lock, report("one")));
      await runner.run(asBoard, (repositories) => repositories.controller.report(ids.lock, report("two")));
      expect(await hiddenOf(ids.lock, DOORBELL)).toBe(true);
      await hide(ids.lock, DOORBELL, false);
    });
  });

  it("changes no row-level security policy and adds no grant on a table", () => {
    const sql = readFileSync(MIGRATION, "utf8");
    expect(sql).not.toMatch(/\b(CREATE|ALTER|DROP) POLICY\b/);
    expect(sql).not.toMatch(/GRANT\s+(SELECT|INSERT|UPDATE|DELETE|ALL)\b/i);
    expect(sql).not.toMatch(/GRANT\s+\w+\s+ON\s+(TABLE\s+)?(app|catalog)\.\w+\s+TO/i);
  });

  it("restores the lock's definitions and removes what it added in its Down Migration", async () => {
    const sql = readFileSync(MIGRATION, "utf8");
    const down = sql.slice(sql.indexOf("-- Down Migration"));
    const original = readFileSync(new URL("../migrations/1762100000057_tuya_cloud_gateway.sql", import.meta.url), "utf8");
    const start = original.indexOf("capability_definitions = $$[", original.indexOf("The B509 gives events"));
    const body = original.slice(start + "capability_definitions = $$".length, original.indexOf("]$$::jsonb", start) + 1);
    const before = await pool.query<{ ok: boolean }>("SELECT capability_definitions = $1::jsonb AS ok FROM catalog.device_model WHERE slug = 'tuya-door-lock'", [body]);
    expect(before.rows[0]!.ok).toBe(false); // today the lock carries its cards

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(down);
      const after = await client.query<{ ok: boolean }>(
        // Migration 066 gave each definition a `verbs` list and 080 each physical action a `risk`; 057 had neither, so
        // compare without them.
        `SELECT (SELECT jsonb_agg(definition.value - 'verbs' - 'risk' ORDER BY definition.position)
                   FROM jsonb_array_elements(capability_definitions) WITH ORDINALITY AS definition(value, position)) = $1::jsonb AS ok
           FROM catalog.device_model WHERE slug = 'tuya-door-lock'`, [body]);
      expect(after.rows[0]!.ok).toBe(true);
      expect((await client.query("SELECT to_regprocedure('app.set_capability_hidden(uuid, uuid, text, boolean)') AS gone")).rows[0].gone).toBeNull();
      expect((await client.query("SELECT to_regprocedure('catalog.check_card_entries()') AS gone")).rows[0].gone).toBeNull();
      const column = await client.query("SELECT 1 FROM information_schema.columns WHERE table_schema = 'app' AND table_name = 'provider_capability' AND column_name = 'hidden_by_owner'");
      expect(column.rowCount).toBe(0);
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
    // Rolled back: the new behaviour is back.
    expect(await saveDefinitions([read({ more: "yes" })])).toContain("must be true or false");
  });
});

async function cleanup(pool: Pool): Promise<void> {
  const devices = [[ids.lock, ids.other, ids.foreign]];
  const principals = await pool.query<{ service_principal_id: string }>(
    "SELECT service_principal_id FROM app.controller WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.controller WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.controller_pairing WHERE provider_id = ANY($1)", devices);
  const principalIds = [principals.rows.map((row) => row.service_principal_id)];
  await pool.query("DELETE FROM app.service_principal_environment WHERE service_principal_id = ANY($1)", principalIds);
  await pool.query("DELETE FROM app.service_principal WHERE id = ANY($1)", principalIds);
  await pool.query("DELETE FROM app.device_inventory WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.provider_capability WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.installed_device WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.provider WHERE id = ANY($1)", devices);
  await pool.query("DELETE FROM app.membership WHERE user_id = $1", [ids.operator]);
  await pool.query("DELETE FROM app.app_user WHERE id = $1", [ids.operator]);
  await pool.query("DELETE FROM app.environment WHERE id = $1", [ids.otherWorld]);
}

const CHECKS_NAME = "Tidy checks test";
const CHECKS_DEVICE = "7e000000-0000-4000-8000-0000000000c1";
const STATE = "local.telemetry.robot-state";

describeDatabase("PostgreSQL: tidy device cards (checks are applied when reported)", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;
  let boardId: string;
  let board: VerifiedPrincipalContext;

  const parts = (model: string, checks: DeviceInventory["parts"][number]["checks"]): DeviceInventory["parts"] =>
    [{ model, candidates: [], via: "wifi", description: "Roomba", checks }];
  const report = (signature: string, checks: DeviceInventory["parts"][number]["checks"]) =>
    runner.run(board, (repositories) => repositories.controller.report(CHECKS_DEVICE, {
      board: "Raspberry Pi Zero W Rev 1.1", agentVersion: "test", signature, parts: parts("irobot-roomba-960", checks),
    }));
  const row = async () => (await pool.query(
    "SELECT status, observed_result FROM app.provider_capability WHERE provider_id = $1 AND name = $2", [CHECKS_DEVICE, STATE])).rows[0];
  const confirmedAt = async () => (await pool.query(
    "SELECT confirmed_at FROM app.device_inventory WHERE provider_id = $1", [CHECKS_DEVICE])).rows[0]?.confirmed_at as Date | null;

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 4 });
    runner = new PgTenantTransactionRunner(pool);
    await cleanupChecks(pool);
    await pool.query(`INSERT INTO app.provider (id, organization_id, environment_id, kind, display_alias, status)
                      VALUES ($1, $2, $3, 'installed_device', $4, 'inactive')`, [CHECKS_DEVICE, seed.organization, seed.environment, CHECKS_NAME]);
    await pool.query(`INSERT INTO app.installed_device (provider_id, organization_id, environment_id, device_model_id)
                      VALUES ($1, $2, $3, (SELECT id FROM catalog.device_model WHERE slug = 'irobot-roomba-960'))`, [CHECKS_DEVICE, seed.organization, seed.environment]);
    await pool.query(`INSERT INTO app.provider_capability (organization_id, environment_id, provider_id, name, kind)
                      VALUES ($1, $2, $3, $4, 'read')`, [seed.organization, seed.environment, CHECKS_DEVICE, STATE]);
    const code = randomBytes(18).toString("base64url");
    await runner.run(asOwner("tenant_admin"), (repositories) =>
      repositories.worldSetup.createPairing(seed.environment, CHECKS_DEVICE, sha(code), new Date(Date.now() + 60_000)));
    const token = randomBytes(32).toString("base64url");
    await pool.query("SELECT * FROM app.pair_controller($1, $2, 'Raspberry Pi Zero W Rev 1.1')", [sha(code), sha(token)]);
    boardId = (await pool.query<{ principal_id: string }>("SELECT principal_id FROM app.resolve_controller($1)", [sha(token)])).rows[0]!.principal_id;
    board = { principalId: boardId, principalType: "environment_gateway", organizationId: seed.organization,
      environmentIds: [seed.environment], operation: "controller_report" };
  });

  afterAll(async () => {
    await cleanupChecks(pool);
    await pool.end();
  });

  it("marks a capability working on a pass and not working on a fail, at once", async () => {
    await report("same", [{ capability: STATE, ok: true, result: "On the dock." }]);
    expect(await row()).toMatchObject({ status: "available", observed_result: "On the dock." });
    await report("same", [{ capability: STATE, ok: false, result: "Didn't answer." }]);
    expect(await row()).toMatchObject({ status: "unavailable", observed_result: "Didn't answer." });
  });

  it("changes nothing for a check that could not reach the device", async () => {
    await report("same", [{ capability: STATE, ok: true, result: "On the dock." }]);
    await report("same", [{ capability: STATE, ok: false, result: "Could not reach it.", reason: "unreachable" }]);
    expect(await row()).toMatchObject({ status: "available", observed_result: "On the dock." });
    await report("same", [{ capability: STATE, ok: false, result: "Login refused.", reason: "login" }]);
    expect(await row()).toMatchObject({ status: "unavailable" });
  });

  it("keeps the owner's confirmation while the signature is the same, and clears it when it differs", async () => {
    await report("same", [{ capability: STATE, ok: true, result: "On the dock." }]);
    await pool.query("UPDATE app.device_inventory SET confirmed_at = now() WHERE provider_id = $1", [CHECKS_DEVICE]);
    await report("same", [{ capability: STATE, ok: false, result: "Flaky." }]);
    expect(await confirmedAt()).not.toBeNull();
    await report("a-part-changed", [{ capability: STATE, ok: true, result: "On the dock." }]);
    expect(await confirmedAt()).toBeNull();
  });

  it("ignores a check for a capability the device does not have, and a board cannot record another device's checks", async () => {
    await report("same", [{ capability: "local.telemetry.nothing", ok: true, result: "x" }]);
    await expect(runner.run(board, (repositories) => repositories.controller.report("7e000000-0000-4000-8000-0000000000c2", {
      board: null, agentVersion: null, signature: "x", parts: parts("irobot-roomba-960", [{ capability: STATE, ok: true, result: "x" }]),
    }))).rejects.toThrow();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL ROLE dead_reckoning_runtime");
      await client.query("SELECT set_config('app.principal_id', $1, true)", [boardId]);
      await client.query("SELECT set_config('app.principal_type', 'environment_gateway', true)");
      await client.query("SELECT set_config('app.organization_id', $1, true)", [seed.organization]);
      await client.query("SELECT set_config('app.environment_ids', $1, true)", [JSON.stringify([seed.environment])]);
      await client.query("SELECT set_config('app.operation', 'action_claim', true)");
      await expect(client.query("SELECT app.apply_device_checks($1, '[]'::jsonb, now())", [CHECKS_DEVICE])).rejects.toThrow(/only a device's board or its owner/);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });

  it("removes the function in its Down Migration, and adds no policy or table grant", () => {
    const sql = readFileSync(new URL("../migrations/1762100000063_apply_device_checks.sql", import.meta.url), "utf8");
    expect(sql.slice(sql.indexOf("-- Down Migration"))).toContain("DROP FUNCTION app.apply_device_checks(uuid, jsonb, timestamptz)");
    expect(sql).not.toMatch(/\b(CREATE|ALTER|DROP) POLICY\b/);
    expect(sql).not.toMatch(/GRANT\s+(SELECT|INSERT|UPDATE|DELETE|ALL)\b/i);
  });
});

async function cleanupChecks(pool: Pool): Promise<void> {
  const devices = [[CHECKS_DEVICE]];
  const principals = await pool.query<{ service_principal_id: string }>(
    "SELECT service_principal_id FROM app.controller WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.controller WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.controller_pairing WHERE provider_id = ANY($1)", devices);
  const principalIds = [principals.rows.map((item) => item.service_principal_id)];
  await pool.query("DELETE FROM app.service_principal_environment WHERE service_principal_id = ANY($1)", principalIds);
  await pool.query("DELETE FROM app.service_principal WHERE id = ANY($1)", principalIds);
  await pool.query("DELETE FROM app.device_inventory WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.provider_capability WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.installed_device WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.provider WHERE id = ANY($1)", devices);
}

const SENSES_NAME = "Tidy senses test";
const SENSES = Object.freeze({
  lock: "7e000000-0000-4000-8000-0000000000d1",
  tool: "7e000000-0000-4000-8000-0000000000d2",
  mate: "7e000000-0000-4000-8000-0000000000d3",
  agent: "d504c891-d4d7-43ba-b30e-8fd9540f134b",
});
const PASSWORD = "tuya.event.unlock-password";
const FINGERPRINT = "tuya.event.unlock-fingerprint";

describeDatabase("PostgreSQL: a hidden sense is not given to any Mate (Requirement 5.3, 5.4)", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;
  const asAgent: VerifiedPrincipalContext = {
    principalId: SENSES.agent, principalType: "background_agent", organizationId: seed.organization,
    environmentIds: [seed.environment], operation: "character_write",
  };

  async function observe(provider: string, type: string, key: string) {
    await pool.query(`
      INSERT INTO app.observation (organization_id, environment_id, provider_id, provider_kind, source_identity,
        source_time_status, observation_type, fact, idempotency_key)
      VALUES ($1, $2, $3, 'installed_device', 'tidy-test', 'unavailable', $4, $5::jsonb, $6)
    `, [seed.organization, seed.environment, provider, type, JSON.stringify({ capability: type, summary: `${type} happened`, value: 1 }), key]);
  }
  const setHidden = (provider: string, name: string, hidden: boolean) =>
    runner.run(asOwner("action_approval"), (repositories) => repositories.worldSetup.setCapabilityHidden(seed.environment, provider, name, hidden));
  const given = () => runner.run(asAgent, async (repositories) => {
    const crew = await repositories.channel.crew(seed.environment);
    const body = crew.find((mate) => mate.id === SENSES.mate)?.body;
    const routing = await repositories.channel.routing(seed.environment, SENSES.lock);
    const between = await repositories.channel.readingsBetween(seed.environment, SENSES.lock, null, new Date(Date.now() + 60_000).toISOString(), 50);
    const shared = await repositories.channel.sharedReadings(seed.environment);
    return {
      abilities: body?.capabilities.map((item) => item.name) ?? [],
      latest: body?.latest.map((item) => item.observationType) ?? [],
      triggers: routing?.capabilities.map((item) => item.name) ?? [],
      unreported: between.map((item) => item.observationType),
      shared: shared.filter((item) => item.providerId === SENSES.tool).map((item) => item.observationType),
    };
  });

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 3 });
    runner = new PgTenantTransactionRunner(pool);
    await cleanupSenses(pool);
    for (const [id, alias] of [[SENSES.lock, "lock"], [SENSES.tool, "tool"]] as const) {
      await pool.query(`INSERT INTO app.provider (id, organization_id, environment_id, kind, display_alias) VALUES ($1, $2, $3, 'installed_device', $4)`,
        [id, seed.organization, seed.environment, `${SENSES_NAME} ${alias}`]);
      await pool.query(`INSERT INTO app.installed_device (provider_id, organization_id, environment_id, device_model_id)
        VALUES ($1, $2, $3, (SELECT id FROM catalog.device_model WHERE slug = 'tuya-door-lock'))`, [id, seed.organization, seed.environment]);
      for (const name of [DOORBELL, PASSWORD, FINGERPRINT, BATTERY]) {
        await pool.query("INSERT INTO app.provider_capability (organization_id, environment_id, provider_id, name, kind) VALUES ($1, $2, $3, $4, 'read')",
          [seed.organization, seed.environment, id, name]);
      }
    }
    await pool.query(`INSERT INTO app.mate (id, organization_id, environment_id, display_name, profile, continuity)
      VALUES ($1, $2, $3, $4, '{}'::jsonb, '{}'::jsonb)`, [SENSES.mate, seed.organization, seed.environment, `${SENSES_NAME} Mate`]);
    await pool.query("INSERT INTO app.embodiment (organization_id, environment_id, mate_id, provider_id) VALUES ($1, $2, $3, $4)",
      [seed.organization, seed.environment, SENSES.mate, SENSES.lock]);
    await observe(SENSES.lock, PASSWORD, "tidy-lock-password");
    await observe(SENSES.lock, DOORBELL, "tidy-lock-doorbell");
    await observe(SENSES.tool, DOORBELL, "tidy-tool-doorbell");
  });

  afterAll(async () => {
    await cleanupSenses(pool);
    await pool.end();
  });

  it("gives a shown sense as an ability, a trigger, a latest reading and an unreported reading, each lock event on its own", async () => {
    const seen = await given();
    expect(seen.abilities).toEqual(expect.arrayContaining([DOORBELL, PASSWORD, FINGERPRINT]));
    expect(seen.triggers).toEqual(expect.arrayContaining([DOORBELL, PASSWORD, FINGERPRINT]));
    expect(seen.latest).toEqual(expect.arrayContaining([DOORBELL, PASSWORD]));
    expect(seen.unreported).toEqual(expect.arrayContaining([DOORBELL, PASSWORD]));
    expect(seen.shared).toEqual([DOORBELL]);
  });

  it("leaves a hidden sense out of everything a Mate is given, keeps its Observations, and gives it back when shown", async () => {
    await setHidden(SENSES.lock, DOORBELL, true);
    await setHidden(SENSES.tool, DOORBELL, true);
    const hidden = await given();
    for (const list of Object.values(hidden)) expect(list).not.toContain(DOORBELL);
    expect(hidden.abilities).toEqual(expect.arrayContaining([PASSWORD, FINGERPRINT]));
    expect(hidden.latest).toContain(PASSWORD);
    // Still stored, so showing it again loses nothing.
    const stored = await pool.query("SELECT count(*)::int AS n FROM app.observation WHERE provider_id = ANY($1) AND observation_type = $2",
      [[SENSES.lock, SENSES.tool], DOORBELL]);
    expect(stored.rows[0].n).toBe(2);
    await observe(SENSES.lock, DOORBELL, "tidy-lock-doorbell-2");
    expect((await given()).latest).not.toContain(DOORBELL);

    await setHidden(SENSES.lock, DOORBELL, false);
    await setHidden(SENSES.tool, DOORBELL, false);
    const shown = await given();
    expect(shown.abilities).toContain(DOORBELL);
    expect(shown.latest).toContain(DOORBELL);
    expect(shown.shared).toEqual([DOORBELL]);
  });

  it("refuses to hide through the repository outside the owner's World, or a sense the device does not have", async () => {
    await expect(runner.run(asOwner("action_approval"), (repositories) =>
      repositories.worldSetup.setCapabilityHidden(ids.otherWorld, SENSES.lock, DOORBELL, true))).rejects.toMatchObject({ code: "not_authorized" });
    await expect(setHidden(SENSES.lock, "tuya.event.nothing", true)).rejects.toMatchObject({ code: "not_found" });
  });
});

async function cleanupSenses(pool: Pool): Promise<void> {
  const devices = [[SENSES.lock, SENSES.tool]];
  await pool.query("DELETE FROM app.embodiment WHERE mate_id = $1", [SENSES.mate]);
  await pool.query("DELETE FROM app.mate WHERE id = $1", [SENSES.mate]);
  await pool.query("DELETE FROM app.observation WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.provider_capability WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.installed_device WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.provider WHERE id = ANY($1)", devices);
}

const FIX_DEVICE = "7e000000-0000-4000-8000-0000000000d1";
const FIX_NAME = "Tidy fixes test";

describeDatabase("PostgreSQL: tidy device cards (the review fixes)", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;

  const capability = async (name: string) => (await pool.query(
    "SELECT status, observed_result, version FROM app.provider_capability WHERE provider_id = $1 AND name = $2", [FIX_DEVICE, name])).rows[0];
  async function check(checks: readonly Record<string, unknown>[]) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL ROLE dead_reckoning_runtime");
      await client.query("SELECT set_config('app.principal_id', $1, true)", [seed.owner]);
      await client.query("SELECT set_config('app.principal_type', 'interactive_user', true)");
      await client.query("SELECT set_config('app.organization_id', $1, true)", [seed.organization]);
      await client.query("SELECT set_config('app.environment_ids', $1, true)", [JSON.stringify([seed.environment])]);
      await client.query("SELECT set_config('app.operation', 'tenant_admin', true)");
      await client.query("SELECT app.apply_device_checks($1, $2::jsonb, now())", [FIX_DEVICE, JSON.stringify(checks)]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 4 });
    runner = new PgTenantTransactionRunner(pool);
    await cleanupFixes(pool);
    await pool.query(`INSERT INTO app.provider (id, organization_id, environment_id, kind, display_alias, status)
                      VALUES ($1, $2, $3, 'installed_device', $4, 'inactive')`, [FIX_DEVICE, seed.organization, seed.environment, FIX_NAME]);
    await pool.query(`INSERT INTO app.installed_device (provider_id, organization_id, environment_id, device_model_id)
                      VALUES ($1, $2, $3, (SELECT id FROM catalog.device_model WHERE slug = 'tuya-door-lock'))`, [FIX_DEVICE, seed.organization, seed.environment]);
    for (const [name, kind] of [[DOORBELL, "read"], [BATTERY, "read"], [REMOTE, "physical_action"]]) {
      await pool.query(`INSERT INTO app.provider_capability (organization_id, environment_id, provider_id, name, kind)
                        VALUES ($1, $2, $3, $4, $5)`, [seed.organization, seed.environment, FIX_DEVICE, name, kind]);
    }
    const code = randomBytes(18).toString("base64url");
    const token = randomBytes(32).toString("base64url");
    const gateway = await runner.run(asOwner("tenant_admin"), (repositories) =>
      repositories.gateways.add(seed.environment, `${FIX_NAME} Mac`, sha(code), new Date(Date.now() + 60_000)));
    await pool.query("SELECT * FROM app.pair_gateway($1, $2, 'macOS 15', $3::jsonb)",
      [sha(code), sha(token), JSON.stringify([{ protocol: "tuya-cloud", version: 1 }])]);
    await runner.run(asOwner("tenant_admin"), (repositories) => repositories.gateways.assignDevice(seed.environment, FIX_DEVICE, gateway));
  });

  afterAll(async () => {
    await cleanupFixes(pool);
    await pool.end();
  });

  it("keeps a confirmed gateway action available after one failed check, and records the failure", async () => {
    await pool.query("UPDATE app.provider_capability SET status = 'available' WHERE provider_id = $1 AND name = $2", [FIX_DEVICE, REMOTE]);
    await check([{ capability: REMOTE, ok: false, result: "Tuya refused: command not supported." }]);
    expect(await capability(REMOTE)).toMatchObject({ status: "available", observed_result: "Tuya refused: command not supported." });
  });

  it("still marks a gateway action that was never confirmed unavailable when its check fails", async () => {
    await pool.query("UPDATE app.provider_capability SET status = 'unverified' WHERE provider_id = $1 AND name = $2", [FIX_DEVICE, REMOTE]);
    await check([{ capability: REMOTE, ok: false, result: "Not offered." }]);
    expect(await capability(REMOTE)).toMatchObject({ status: "unavailable", observed_result: "Not offered." });
  });

  it("writes a capability row only when its status or result changes", async () => {
    await check([{ capability: BATTERY, ok: true, result: "Battery 80%." }]);
    const first = await capability(BATTERY);
    expect(first).toMatchObject({ status: "available", observed_result: "Battery 80%." });
    await check([{ capability: BATTERY, ok: true, result: "Battery 80%." }]);
    expect((await capability(BATTERY)).version).toBe(first.version);
    await check([{ capability: BATTERY, ok: true, result: "Battery 79%." }]);
    expect((await capability(BATTERY)).version).toBe(first.version + 1);
    await check([{ capability: BATTERY, ok: false, result: "Battery 79%." }]);
    expect(await capability(BATTERY)).toMatchObject({ status: "unavailable", version: first.version + 2 });
  });

  it("leaves a hidden sense out of the day's episode records", async () => {
    const insert = (type: string) => pool.query(`INSERT INTO app.observation (organization_id, environment_id, provider_id, provider_kind,
        source_identity, source_time_status, observation_type, fact, idempotency_key)
      VALUES ($1, $2, $3, 'installed_device', 'fixes-test', 'unavailable', $4, '{}'::jsonb, $5)`,
      [seed.organization, seed.environment, FIX_DEVICE, type, `${FIX_NAME}-${type}-${randomBytes(4).toString("hex")}`]);
    await insert(DOORBELL);
    await insert(BATTERY);
    await pool.query("UPDATE app.provider_capability SET hidden_by_owner = true WHERE provider_id = $1 AND name = $2", [FIX_DEVICE, DOORBELL]);
    const today = (await pool.query<{ day: string }>(
      "SELECT (now() AT TIME ZONE time_zone)::date::text AS day FROM app.environment WHERE id = $1", [seed.environment])).rows[0]!.day;
    const day = await runner.run(asOwner("tenant_admin"), (repositories) => repositories.episodes.loadDay(seed.environment, today));
    const types = day!.observations.filter((item) => item.providerAlias === FIX_NAME).map((item) => item.observationType);
    expect(types).toContain(BATTERY);
    expect(types).not.toContain(DOORBELL);
  });
});

async function cleanupFixes(pool: Pool): Promise<void> {
  const gateways = await pool.query<{ id: string; service_principal_id: string }>(
    "SELECT id, service_principal_id FROM app.gateway WHERE name LIKE $1", [`${FIX_NAME}%`]);
  const ids = [gateways.rows.map((row) => row.id)];
  const principalIds = [gateways.rows.map((row) => row.service_principal_id)];
  await pool.query("DELETE FROM app.observation WHERE provider_id = $1", [FIX_DEVICE]);
  await pool.query("UPDATE app.installed_device SET gateway_id = NULL WHERE provider_id = $1", [FIX_DEVICE]);
  await pool.query("DELETE FROM app.gateway_pairing WHERE gateway_id = ANY($1)", ids);
  await pool.query("DELETE FROM app.gateway WHERE id = ANY($1)", ids);
  await pool.query("DELETE FROM app.service_principal_environment WHERE service_principal_id = ANY($1)", principalIds);
  await pool.query("DELETE FROM app.service_principal WHERE id = ANY($1)", principalIds);
  await pool.query("DELETE FROM app.provider_capability WHERE provider_id = $1", [FIX_DEVICE]);
  await pool.query("DELETE FROM app.installed_device WHERE provider_id = $1", [FIX_DEVICE]);
  await pool.query("DELETE FROM app.provider WHERE id = $1", [FIX_DEVICE]);
}
