import { createHash, randomBytes } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";

import { establishContext, PgTenantTransactionRunner, type VerifiedPrincipalContext } from "./transaction-runner.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const seed = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  environment: "f6f357b8-490c-437a-83ea-f0fb88a421de",
  owner: "f3986a6d-7f37-4da6-aa4a-b0dc74d696dc",
});
const ids = Object.freeze({
  camera: "7d000000-0000-4000-8000-000000000001",
  otherCamera: "7d000000-0000-4000-8000-000000000002",
  media: "7d000000-0000-4000-8000-0000000000a1",
});
const devices = [ids.camera, ids.otherCamera];
const NAME = "Gateway scope test";

const sha = (value: string) => createHash("sha256").update(value).digest();
const owner: VerifiedPrincipalContext = {
  principalId: seed.owner, principalType: "interactive_user", organizationRole: "administrator",
  organizationId: seed.organization, environmentIds: [seed.environment], operation: "tenant_admin",
};
const asGateway = (principalId: string, operation: string, deviceId?: string): VerifiedPrincipalContext => ({
  principalId, principalType: "environment_gateway", organizationId: seed.organization,
  environmentIds: [seed.environment], operation, ...(deviceId === undefined ? {} : { deviceId }),
});

describeDatabase("PostgreSQL: a home Gateway acts for one assigned device only", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;
  let gateway: { id: string; principalId: string };
  let other: { id: string; principalId: string };

  async function pairedGateway(name: string) {
    const code = randomBytes(18).toString("base64url");
    const token = randomBytes(32).toString("base64url");
    const id = await runner.run(owner, (repositories) =>
      repositories.gateways.add(seed.environment, name, sha(code), new Date(Date.now() + 60_000)));
    await pool.query("SELECT * FROM app.pair_gateway($1, $2, 'test', '[]'::jsonb)", [sha(code), sha(token)]);
    const resolved = await pool.query<{ principal_id: string }>("SELECT principal_id FROM app.resolve_gateway($1)", [sha(token)]);
    return { id, principalId: resolved.rows[0]!.principal_id };
  }

  /** Runs one statement as the runtime role under a context, and always rolls back. */
  async function asRuntime(context: VerifiedPrincipalContext, sql: string, values: unknown[] = []) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await establishContext(client, context);
      return await client.query(sql, values);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  }

  const insertObservation = (context: VerifiedPrincipalContext, providerId: string) => asRuntime(context, `
    INSERT INTO app.observation (organization_id, environment_id, provider_id, provider_kind, source_identity,
      source_time_status, observation_type, fact, idempotency_key)
    VALUES ($1, $2, $3, 'installed_device', 'gateway-scope-test', 'unavailable', 'test.observation', '{"ok":true}'::jsonb, $4)
  `, [seed.organization, seed.environment, providerId, randomBytes(6).toString("hex")]);

  const insertMedia = (context: VerifiedPrincipalContext) => asRuntime(context, `
    INSERT INTO app.media_object (id, organization_id, environment_id, object_key, media_kind, mime_type, status)
    VALUES ($1, $2, $3, $4, 'still', 'image/jpeg', 'available')
  `, [ids.media, seed.organization, seed.environment, `gateway-scope-test/${randomBytes(6).toString("hex")}.jpg`]);

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 3 });
    runner = new PgTenantTransactionRunner(pool);
    await cleanup(pool);
    for (const [id, alias] of [[ids.camera, `${NAME} camera`], [ids.otherCamera, `${NAME} other camera`]] as const) {
      await pool.query(`
        INSERT INTO app.provider (id, organization_id, environment_id, kind, display_alias, status)
        VALUES ($1, $2, $3, 'installed_device', $4, 'inactive')
      `, [id, seed.organization, seed.environment, alias]);
      await pool.query(`
        INSERT INTO app.installed_device (provider_id, organization_id, environment_id, device_model_id)
        VALUES ($1, $2, $3, (SELECT id FROM catalog.device_model WHERE slug = 'tplink-tapo-c520ws'))
      `, [id, seed.organization, seed.environment]);
    }
    gateway = await pairedGateway(`${NAME} study`);
    other = await pairedGateway(`${NAME} other`);
    await runner.run(owner, (repositories) => repositories.gateways.assignDevice(seed.environment, ids.camera, gateway.id));
    await runner.run(owner, (repositories) => repositories.gateways.assignDevice(seed.environment, ids.otherCamera, other.id));
  });

  afterAll(async () => {
    await cleanup(pool);
    await pool.end();
  });

  it("lets a Gateway add an observation only for the device its request names", async () => {
    await insertObservation(asGateway(gateway.principalId, "observation_ingest", ids.camera), ids.camera);
    // A device assigned to another Gateway, whether or not its own is named.
    await expect(insertObservation(asGateway(gateway.principalId, "observation_ingest", ids.camera), ids.otherCamera))
      .rejects.toMatchObject({ code: "42501" });
    // Naming no device speaks for none.
    await expect(insertObservation(asGateway(gateway.principalId, "observation_ingest"), ids.camera))
      .rejects.toMatchObject({ code: "42501" });
    // Naming a device that is not its own is refused before anything runs.
    await expect(insertObservation(asGateway(gateway.principalId, "observation_ingest", ids.otherCamera), ids.otherCamera))
      .rejects.toMatchObject({ code: "42501" });
  });

  it("lets a Gateway register media only while its request names an assigned device", async () => {
    await insertMedia(asGateway(gateway.principalId, "media_upload", ids.camera));
    await expect(insertMedia(asGateway(gateway.principalId, "media_upload"))).rejects.toMatchObject({ code: "42501" });
    await expect(insertMedia(asGateway(gateway.principalId, "media_upload", ids.otherCamera))).rejects.toMatchObject({ code: "42501" });
  });

  it("lets a Gateway claim an action or report its result only for the device its request names", async () => {
    // Tuya devices through the Gateway (Requirements 6.1 and 9.4): a Gateway claims and reports
    // for the one assigned device its request names, and for nothing else.
    for (const operation of ["action_claim", "action_result"]) {
      await runner.run(asGateway(gateway.principalId, operation, ids.camera), async () => undefined);
      await expect(runner.run(asGateway(gateway.principalId, operation), async () => undefined))
        .rejects.toMatchObject({ code: "42501" });
      await expect(runner.run(asGateway(gateway.principalId, operation, ids.otherCamera), async () => undefined))
        .rejects.toMatchObject({ code: "42501" });
    }
    expect(await runner.run(asGateway(gateway.principalId, "action_claim", ids.camera), (repositories) =>
      repositories.deviceActions.claimNext())).toBeNull();
    // The restrictive policy refuses the update itself, whatever the operation.
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await establishContext(client, asGateway(gateway.principalId, "observation_ingest", ids.camera));
      expect((await client.query("UPDATE app.action_record SET updated_at = now()")).rowCount).toBe(0);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });

  it("does not tell a Controller from before: it is not a home Gateway", async () => {
    const principal = await pool.query<{ is_home: boolean }>("SELECT app.current_principal_is_home_gateway() AS is_home");
    expect(principal.rows[0]?.is_home).toBe(false); // no context at all
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      // A Controller's principal has no app.gateway row.
      await establishContext(client, { ...owner });
      const owned = await client.query("SELECT app.current_principal_is_home_gateway() AS is_home");
      expect(owned.rows[0]?.is_home).toBe(false);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
    const asHome = await asRuntime(asGateway(gateway.principalId, "observation_ingest", ids.camera),
      "SELECT app.current_principal_is_home_gateway() AS is_home");
    expect(asHome.rows[0]?.is_home).toBe(true);
  });

  it("stops a removed Gateway from acting at all", async () => {
    const gone = await pairedGateway(`${NAME} removed`);
    await runner.run(owner, (repositories) => repositories.gateways.remove(gone.id));
    await expect(insertObservation(asGateway(gone.principalId, "observation_ingest", ids.camera), ids.camera))
      .rejects.toMatchObject({ code: "42501" });
  });
});

async function cleanup(pool: Pool): Promise<void> {
  const gateways = await pool.query<{ id: string; service_principal_id: string }>(
    "SELECT id, service_principal_id FROM app.gateway WHERE name LIKE 'Gateway scope test%'");
  const gatewayIds = [gateways.rows.map((row) => row.id)];
  const principalIds = [gateways.rows.map((row) => row.service_principal_id)];
  await pool.query("UPDATE app.installed_device SET gateway_id = NULL WHERE provider_id = ANY($1)", [devices]);
  await pool.query("DELETE FROM app.gateway_pairing WHERE gateway_id = ANY($1)", gatewayIds);
  await pool.query("DELETE FROM app.gateway WHERE id = ANY($1)", gatewayIds);
  await pool.query("DELETE FROM app.service_principal_environment WHERE service_principal_id = ANY($1)", principalIds);
  await pool.query("DELETE FROM app.service_principal WHERE id = ANY($1)", principalIds);
  await pool.query("DELETE FROM app.installed_device WHERE provider_id = ANY($1)", [devices]);
  await pool.query("DELETE FROM app.provider WHERE id = ANY($1)", [devices]);
}
