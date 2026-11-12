import { createHash, randomBytes } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";

import { ObservationIngestService } from "./observation-ingest.js";
import { PgTenantTransactionRunner, type VerifiedPrincipalContext } from "./transaction-runner.js";
import type { DeviceInventory } from "./controller-repository.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const seed = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  environment: "f6f357b8-490c-437a-83ea-f0fb88a421de",
  owner: "f3986a6d-7f37-4da6-aa4a-b0dc74d696dc",
  gateway: "55e478d4-d028-454c-9507-15770978545d",
});
const ids = Object.freeze({
  robot: "7a000000-0000-4000-8000-000000000001",
  shed: "7a000000-0000-4000-8000-000000000002",
});

const sha = (value: string) => createHash("sha256").update(value).digest();
const owner: VerifiedPrincipalContext = {
  principalId: seed.owner, principalType: "interactive_user", organizationRole: "administrator",
  organizationId: seed.organization, environmentIds: [seed.environment], operation: "tenant_admin",
};
const asBoard = (principalId: string, operation = "controller_report"): VerifiedPrincipalContext => ({
  principalId, principalType: "environment_gateway", organizationId: seed.organization,
  environmentIds: [seed.environment], operation,
});
const inventory = (parts: DeviceInventory["parts"]): DeviceInventory => ({
  board: "Raspberry Pi Zero W Rev 1.1", agentVersion: "test", parts, signature: sha(JSON.stringify(parts)).toString("hex"),
});

describeDatabase("PostgreSQL Controllers", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 3 });
    runner = new PgTenantTransactionRunner(pool);
    await cleanup(pool);
    for (const [id, alias] of [[ids.robot, "Controller test robot"], [ids.shed, "Controller test shed"]]) {
      await pool.query(`
        INSERT INTO app.provider (id, organization_id, environment_id, kind, display_alias, status)
        VALUES ($1, $2, $3, 'installed_device', $4, 'inactive')
      `, [id, seed.organization, seed.environment, alias]);
      await pool.query(`
        INSERT INTO app.installed_device (provider_id, organization_id, environment_id, device_model_id)
        VALUES ($1, $2, $3, (SELECT id FROM catalog.device_model WHERE slug = 'something-built'))
      `, [id, seed.organization, seed.environment]);
    }
  });

  afterAll(async () => {
    await cleanup(pool);
    await pool.end();
  });

  async function pairBoard(providerId: string): Promise<Readonly<{ token: string; principalId: string }>> {
    const code = randomBytes(18).toString("base64url");
    await runner.run(owner, (repositories) =>
      repositories.worldSetup.createPairing(seed.environment, providerId, sha(code), new Date(Date.now() + 60_000)));
    const token = randomBytes(32).toString("base64url");
    await pool.query("SELECT * FROM app.pair_controller($1, $2, 'Raspberry Pi Zero W Rev 1.1')", [sha(code), sha(token)]);
    const resolved = await pool.query<{ principal_id: string; provider_id: string }>(
      "SELECT principal_id, provider_id FROM app.resolve_controller($1)", [sha(token)]);
    expect(resolved.rows).toHaveLength(1);
    expect(resolved.rows[0]?.provider_id).toBe(providerId);
    return { token, principalId: resolved.rows[0]!.principal_id };
  }

  it("pairs a board once per code, connects its device, and lets it report only for that device", async () => {
    const robot = await pairBoard(ids.robot);
    const shed = await pairBoard(ids.shed);
    const status = await pool.query("SELECT status FROM app.provider WHERE id = $1", [ids.robot]);
    expect(status.rows[0]?.status).toBe("active");

    const found = inventory([{ model: "irobot-roomba-960", candidates: [], via: "serial", description: "Roomba", checks: [] }]);
    await runner.run(asBoard(robot.principalId), (repositories) => repositories.controller.report(ids.robot, found));
    // Another device's inventory is refused by the database itself.
    await expect(runner.run(asBoard(robot.principalId), (repositories) =>
      repositories.controller.report(ids.shed, found))).rejects.toMatchObject({ code: "42501" });
    // So is reporting under any other operation, or as the World's gateway.
    await expect(runner.run(asBoard(robot.principalId, "observation_ingest"), (repositories) =>
      repositories.controller.report(ids.robot, found))).rejects.toThrow();
    await expect(runner.run(asBoard(seed.gateway), (repositories) =>
      repositories.controller.report(ids.robot, found))).rejects.toMatchObject({ code: "42501" });

    const rows = await pool.query("SELECT provider_id FROM app.device_inventory WHERE provider_id = ANY($1)", [[ids.robot, ids.shed]]);
    expect(rows.rows.map((row) => row.provider_id)).toEqual([ids.robot]);
    expect(shed.principalId).not.toBe(robot.principalId);
  });

  it("lets a paired board record Observations for its device and queue them for the World", async () => {
    const robot = await pairBoard(ids.robot);
    const envelope = {
      schemaVersion: 1 as const,
      idempotencyKey: `controller:${robot.principalId}:state-1`,
      providerId: ids.robot,
      providerKind: "installed_device" as const,
      sourceIdentity: `controller:${robot.principalId}`,
      sourceTimeStatus: "available" as const,
      sourceTime: new Date().toISOString(),
      observationType: "local.telemetry.robot-state",
      fact: { summary: "Docked and charging, battery 100%.", phase: "charge", battery: 100 },
      mediaIds: [],
    };
    const ingest = new ObservationIngestService(runner);
    const created = await ingest.ingest(asBoard(robot.principalId, "observation_ingest"), envelope);
    expect(created.disposition).toBe("created");
    const again = await ingest.ingest(asBoard(robot.principalId, "observation_ingest"), envelope);
    expect(again).toMatchObject({ disposition: "existing", observation: { id: created.observation.id } });
    const queued = await pool.query("SELECT 1 FROM app.pending_work WHERE dedupe_key = $1",
      [`observation:${created.observation.id}`]);
    expect(queued.rowCount).toBe(1);
    // Only under the ingest operation.
    await expect(ingest.ingest(asBoard(robot.principalId), { ...envelope, idempotencyKey: "other" }))
      .rejects.toMatchObject({ code: "principal_not_authorized" });
  });

  it("refuses an expired or reused code, and forgets a replaced or revoked board", async () => {
    const code = randomBytes(18).toString("base64url");
    await runner.run(owner, (repositories) =>
      repositories.worldSetup.createPairing(seed.environment, ids.robot, sha(code), new Date(Date.now() - 1_000)));
    await expect(pool.query("SELECT * FROM app.pair_controller($1, $2, null)", [sha(code), sha("t".repeat(43))]))
      .rejects.toMatchObject({ code: "22023" });

    const first = await pairBoard(ids.robot);
    const second = await pairBoard(ids.robot);
    const old = await pool.query("SELECT 1 FROM app.resolve_controller($1)", [sha(first.token)]);
    expect(old.rowCount).toBe(0);
    await runner.run(owner, (repositories) => repositories.worldSetup.removeDevice(seed.environment, ids.robot));
    const revoked = await pool.query("SELECT 1 FROM app.resolve_controller($1)", [sha(second.token)]);
    expect(revoked.rowCount).toBe(0);
  });
});

async function cleanup(pool: Pool): Promise<void> {
  const devices = [[ids.robot, ids.shed]];
  const principals = await pool.query<{ service_principal_id: string }>(
    "SELECT service_principal_id FROM app.controller WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.device_inventory WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.controller WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.controller_pairing WHERE provider_id = ANY($1)", devices);
  const observations = await pool.query<{ id: string }>("SELECT id FROM app.observation WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.pending_work WHERE dedupe_key = ANY($1)",
    [observations.rows.map((row) => `observation:${row.id}`)]);
  await pool.query("DELETE FROM app.observation WHERE provider_id = ANY($1)", devices);
  const principalIds = [principals.rows.map((row) => row.service_principal_id)];
  await pool.query("DELETE FROM app.service_principal_environment WHERE service_principal_id = ANY($1)", principalIds);
  await pool.query("DELETE FROM app.service_principal WHERE id = ANY($1)", principalIds);
  await pool.query("DELETE FROM app.provider_capability WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.installed_device_part WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.installed_device WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.provider WHERE id = ANY($1)", devices);
}
