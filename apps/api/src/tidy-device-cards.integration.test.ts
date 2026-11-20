import { createHash, randomBytes } from "node:crypto";

import { PgTenantTransactionRunner, type VerifiedPrincipalContext } from "@dead-reckoning/postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ControllerService } from "./controllers.js";
import { GatewayService } from "./gateways.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const seed = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  environment: "f6f357b8-490c-437a-83ea-f0fb88a421de",
  owner: "f3986a6d-7f37-4da6-aa4a-b0dc74d696dc",
});
const NAME = "Tidy cards api test";
const BATTERY = "tuya.reading.battery-state";
const UNLOCK = "tuya.action.remote-unlock";
const sha = (value: string) => createHash("sha256").update(value).digest();
const owner = (operation = "tenant_admin"): VerifiedPrincipalContext => ({
  principalId: seed.owner, principalType: "interactive_user", organizationRole: "administrator",
  organizationId: seed.organization, environmentIds: [seed.environment], operation,
});

describeDatabase("a Gateway's checks are recorded directly (Tidy device cards 2.5 to 2.7)", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;
  let gateways: GatewayService;
  let token: string;
  let lock = "";

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 3 });
    runner = new PgTenantTransactionRunner(pool);
    await cleanup();
    gateways = new GatewayService(pool, new ControllerService(pool, runner));
    const code = randomBytes(18).toString("base64url");
    const gatewayId = await runner.run(owner(), (repositories) =>
      repositories.gateways.add(seed.environment, `${NAME} home`, sha(code), new Date(Date.now() + 60_000)));
    token = (await gateways.pair({ code, computer: "macOS 15", speaks: [{ protocol: "tuya-cloud", version: 1 }] })).token;
    lock = await runner.run(owner(), (repositories) =>
      repositories.worldSetup.addDevice(seed.environment, { alias: `${NAME} lock`, model: "tuya-door-lock", gatewayId }));
  });

  afterAll(async () => {
    await cleanup();
    await pool.end();
  });

  const row = async (name: string) =>
    (await pool.query("SELECT status, observed_result FROM app.provider_capability WHERE provider_id = $1 AND name = $2", [lock, name])).rows[0];

  it("marks a capability working or not working with no confirmation, and asks nothing of the owner", async () => {
    await gateways.checks(token, lock, { checks: [{ capability: BATTERY, ok: true, result: "high" }] });
    expect(await row(BATTERY)).toMatchObject({ status: "available", observed_result: "high" });
    await gateways.checks(token, lock, { checks: [{ capability: BATTERY, ok: false, result: "The device did not report battery_state." }] });
    expect(await row(BATTERY)).toMatchObject({ status: "unavailable" });
  });

  it("changes nothing for a check with the reason unreachable, and keeps a login reason as a failure", async () => {
    await gateways.checks(token, lock, { checks: [{ capability: BATTERY, ok: true, result: "high" }] });
    await gateways.checks(token, lock, { checks: [{ capability: BATTERY, ok: false, result: "Couldn't reach Tuya's cloud.", reason: "unreachable" }] });
    expect(await row(BATTERY)).toMatchObject({ status: "available", observed_result: "high" });
    await gateways.checks(token, lock, { checks: [{ capability: BATTERY, ok: false, result: "The Tuya login was refused.", reason: "login" }] });
    expect(await row(BATTERY)).toMatchObject({ status: "unavailable" });
    // The reason is stored with the check, for the card to read.
    const stored = (await pool.query("SELECT inventory FROM app.device_inventory WHERE provider_id = $1", [lock])).rows[0].inventory;
    expect(stored.parts[0].checks[0]).toMatchObject({ ok: false, reason: "login" });
  });

  it("records a passing physical action's result without making it Available", async () => {
    await gateways.checks(token, lock, { checks: [{ capability: UNLOCK, ok: true, result: "The lock offers remote unlock." }] });
    expect(await row(UNLOCK)).toMatchObject({ status: "unverified", observed_result: "The lock offers remote unlock." });
  });

  async function cleanup(): Promise<void> {
    const db = pool ?? new Pool({ connectionString: databaseUrl, max: 1 });
    const found = await db.query<{ id: string; service_principal_id: string }>("SELECT id, service_principal_id FROM app.gateway WHERE name LIKE $1", [`${NAME}%`]);
    const providers = await db.query<{ id: string }>("SELECT id FROM app.provider WHERE display_alias LIKE $1", [`${NAME}%`]);
    const providerIds = [providers.rows.map((item) => item.id)];
    const gatewayIds = [found.rows.map((item) => item.id)];
    const principalIds = [found.rows.map((item) => item.service_principal_id)];
    await db.query("DELETE FROM app.device_inventory WHERE provider_id = ANY($1)", providerIds);
    await db.query("DELETE FROM app.provider_capability WHERE provider_id = ANY($1)", providerIds);
    await db.query("UPDATE app.installed_device SET gateway_id = NULL WHERE provider_id = ANY($1)", providerIds);
    await db.query("DELETE FROM app.gateway_status_event WHERE gateway_id = ANY($1)", gatewayIds);
    await db.query("DELETE FROM app.gateway_pairing WHERE gateway_id = ANY($1)", gatewayIds);
    await db.query("DELETE FROM app.gateway WHERE id = ANY($1)", gatewayIds);
    await db.query("DELETE FROM app.service_principal_environment WHERE service_principal_id = ANY($1)", principalIds);
    await db.query("DELETE FROM app.service_principal WHERE id = ANY($1)", principalIds);
    await db.query("DELETE FROM app.installed_device_part WHERE provider_id = ANY($1)", providerIds);
    await db.query("DELETE FROM app.installed_device WHERE provider_id = ANY($1)", providerIds);
    await db.query("DELETE FROM app.provider WHERE id = ANY($1)", providerIds);
    if (pool === undefined) await db.end();
  }
});
