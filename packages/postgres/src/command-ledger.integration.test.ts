import { createHash, randomBytes } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";

import { PgTenantTransactionRunner, type VerifiedPrincipalContext } from "./transaction-runner.js";

/**
 * Classify outcomes from post-action evidence, task 5: the server's half of the command ledger, for every action
 * kind in the registry (Requirement 6). Each kind gets the same three checks: two simultaneous claims give the action
 * to exactly one of them (6.1); a second result, or one with another claim's id, is refused and the stored outcome is
 * unchanged (6.2); a claim never reported is closed as inconclusive after the time the ledger allows, and is never
 * handed out again (6.3). Earlier stories prove some of these for some kinds, one at a time and not concurrently;
 * the pull request lists them.
 */

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const seed = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  environment: "f6f357b8-490c-437a-83ea-f0fb88a421de",
  owner: "f3986a6d-7f37-4da6-aa4a-b0dc74d696dc",
});
const ids = Object.freeze({
  robot: "7c300000-0000-4000-8000-000000000001",
  camera: "7c300000-0000-4000-8000-000000000002",
  alarm: "7c300000-0000-4000-8000-000000000003",
  lock: "7c300000-0000-4000-8000-000000000004",
  plug: "7c300000-0000-4000-8000-000000000005",
});
const NAME = "Command ledger test";

const sha = (value: string) => createHash("sha256").update(value).digest();
const asOwner = (operation: string): VerifiedPrincipalContext => ({
  principalId: seed.owner, principalType: "interactive_user", organizationRole: "administrator",
  organizationId: seed.organization, environmentIds: [seed.environment], operation,
});

type Kind = Readonly<{ name: string; device: string; capability: string; settings: Record<string, unknown>; by: "board" | "gateway" }>;

const KINDS: readonly Kind[] = [
  { name: "a bounded run", device: ids.robot, capability: "local.action.bounded-start-stop", settings: { seconds: 30 }, by: "board" },
  { name: "Find", device: ids.robot, capability: "local.action.find", settings: {}, by: "board" },
  { name: "Send home", device: ids.robot, capability: "local.action.dock", settings: {}, by: "board" },
  { name: "take a picture", device: ids.camera, capability: "pi.camera.take-picture", settings: {}, by: "board" },
  { name: "a Tuya command", device: ids.alarm, capability: "tuya.action.alarm-mute", settings: {}, by: "gateway" },
  { name: "the Tuya unlock", device: ids.lock, capability: "tuya.action.remote-unlock", settings: {}, by: "gateway" },
  { name: "a Tapo control", device: ids.plug, capability: "tapo.action.switch", settings: { power: "on" }, by: "gateway" },
];

describeDatabase("PostgreSQL: the command ledger, for every action kind (Classify outcomes, Requirement 6)", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;
  const boards = new Map<string, string>();
  let gatewayPrincipal: string;

  async function addDevice(id: string, alias: string, model: string, capabilities: string[]) {
    await pool.query(`
      INSERT INTO app.provider (id, organization_id, environment_id, kind, display_alias, status)
      VALUES ($1, $2, $3, 'installed_device', $4, 'inactive')
    `, [id, seed.organization, seed.environment, `${NAME} ${alias}`]);
    await pool.query(`
      INSERT INTO app.installed_device (provider_id, organization_id, environment_id, device_model_id)
      VALUES ($1, $2, $3, (SELECT id FROM catalog.device_model WHERE slug = $4))
    `, [id, seed.organization, seed.environment, model]);
    for (const name of capabilities) {
      await pool.query(`
        INSERT INTO app.provider_capability (organization_id, environment_id, provider_id, name, kind, owner_enabled)
        VALUES ($1, $2, $3, $4, 'physical_action', true)
      `, [seed.organization, seed.environment, id, name]);
    }
  }

  async function pairBoard(providerId: string): Promise<string> {
    const code = randomBytes(18).toString("base64url");
    await runner.run(asOwner("tenant_admin"), (repositories) =>
      repositories.worldSetup.createPairing(seed.environment, providerId, sha(code), new Date(Date.now() + 60_000)));
    const token = randomBytes(32).toString("base64url");
    await pool.query("SELECT * FROM app.pair_controller($1, $2, 'Raspberry Pi Zero W Rev 1.1')", [sha(code), sha(token)]);
    return (await pool.query<{ principal_id: string }>("SELECT principal_id FROM app.resolve_controller($1)", [sha(token)])).rows[0]!.principal_id;
  }

  async function pairGateway(): Promise<{ id: string; principalId: string }> {
    const code = randomBytes(18).toString("base64url");
    const token = randomBytes(32).toString("base64url");
    const id = await runner.run(asOwner("tenant_admin"), (repositories) =>
      repositories.gateways.add(seed.environment, `${NAME} gateway`, sha(code), new Date(Date.now() + 60_000)));
    await pool.query("SELECT * FROM app.pair_gateway($1, $2, 'test', '[]'::jsonb)", [sha(code), sha(token)]);
    return { id, principalId: (await pool.query<{ principal_id: string }>("SELECT principal_id FROM app.resolve_gateway($1)", [sha(token)])).rows[0]!.principal_id };
  }

  const as = (kind: Kind, operation: string): VerifiedPrincipalContext => ({
    principalId: kind.by === "board" ? boards.get(kind.device)! : gatewayPrincipal, principalType: "environment_gateway",
    organizationId: seed.organization, environmentIds: [seed.environment], operation,
    ...(kind.by === "gateway" ? { deviceId: kind.device } : {}),
  });
  const tryIt = (kind: Kind) => runner.run(asOwner("action_approval"), (repositories) =>
    repositories.deviceActions.tryAction(seed.environment, kind.device, kind.capability, kind.settings));
  const claim = (kind: Kind) => runner.run(as(kind, "action_claim"), (repositories) => repositories.deviceActions.claimNext());
  const finish = (kind: Kind, actionId: string, claimId: string) => runner.run(as(kind, "action_result"), (repositories) =>
    repositories.deviceActions.finish(actionId, claimId, { sent: "sent", outcome: "successful", response: { summary: "Done." } }));
  const stored = async (actionId: string) => (await pool.query(
    "SELECT command_status, outcome, version, finished_at IS NOT NULL AS finished FROM app.action_record WHERE id = $1", [actionId])).rows[0];
  const clearActions = () => pool.query("DELETE FROM app.action_record WHERE provider_id = ANY($1)", [Object.values(ids)]);

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 6 });
    runner = new PgTenantTransactionRunner(pool);
    await cleanup(pool);
    await addDevice(ids.robot, "robot", "irobot-roomba-960", ["local.action.bounded-start-stop", "local.action.find", "local.action.dock"]);
    await addDevice(ids.camera, "camera", "raspberry-pi-camera", ["pi.camera.take-picture"]);
    await addDevice(ids.alarm, "alarm", "tuya-smoke-alarm", ["tuya.action.alarm-mute"]);
    await addDevice(ids.lock, "lock", "tuya-door-lock", ["tuya.action.remote-unlock"]);
    await addDevice(ids.plug, "plug", "tapo-p105", ["tapo.action.switch"]);
    boards.set(ids.robot, await pairBoard(ids.robot));
    boards.set(ids.camera, await pairBoard(ids.camera));
    const gateway = await pairGateway();
    gatewayPrincipal = gateway.principalId;
    for (const id of [ids.alarm, ids.lock, ids.plug]) {
      await runner.run(asOwner("tenant_admin"), (repositories) => repositories.gateways.assignDevice(seed.environment, id, gateway.id));
    }
  });

  afterAll(async () => {
    await cleanup(pool);
    await pool.end();
  });

  for (const kind of KINDS) {
    describe(kind.name, () => {
      it("gives two simultaneous claims of one action to exactly one of them (6.1)", async () => {
        await clearActions();
        const actionId = await tryIt(kind);
        const results = await Promise.all([claim(kind), claim(kind), claim(kind)]);
        const won = results.filter((result) => result !== null);
        expect(won).toHaveLength(1);
        expect(won[0]).toMatchObject({ actionId });
        expect(await claim(kind)).toBeNull();
      });

      it("accepts the first result and refuses a second, or one with another claim's id, leaving the outcome as it was (6.2)", async () => {
        await clearActions();
        const actionId = await tryIt(kind);
        const claimed = await claim(kind);
        await expect(finish(kind, actionId, "7c300000-0000-4000-8000-0000000000ff")).rejects.toMatchObject({ code: "not_found" });
        await finish(kind, actionId, claimed!.claimId);
        const first = await stored(actionId);
        expect(first).toMatchObject({ command_status: "sent", finished: true });
        const [again, twice] = await Promise.allSettled([finish(kind, actionId, claimed!.claimId), finish(kind, actionId, claimed!.claimId)]);
        expect(again).toMatchObject({ status: "rejected", reason: { code: "not_found" } });
        expect(twice).toMatchObject({ status: "rejected", reason: { code: "not_found" } });
        expect(await stored(actionId)).toEqual(first);
        await pool.query("DELETE FROM app.pending_work WHERE dedupe_key = $1", [`outcome:${actionId}`]);
      });

      it("closes a claim never reported as inconclusive after the ledger's time, and never hands it out again (6.3)", async () => {
        await clearActions();
        const actionId = await tryIt(kind);
        expect(await claim(kind)).toMatchObject({ actionId });
        // Soon after, it is still running: not closed, not handed out again.
        expect(await claim(kind)).toBeNull();
        expect(await stored(actionId)).toMatchObject({ command_status: "claimed", finished: false });
        // Long past the longest action, the next claim closes it.
        await pool.query("UPDATE app.action_record SET claimed_at = now() - interval '16 minutes' WHERE id = $1", [actionId]);
        expect(await claim(kind)).toBeNull();
        expect(await stored(actionId)).toMatchObject({ command_status: "uncertain", outcome: "inconclusive", finished: true });
        // A late result for it is refused.
        await expect(finish(kind, actionId, "7c300000-0000-4000-8000-0000000000fe")).rejects.toMatchObject({ code: "not_found" });
      });
    });
  }
});

async function cleanup(pool: Pool): Promise<void> {
  const devices = [Object.values(ids)];
  const gateways = await pool.query<{ id: string; service_principal_id: string }>("SELECT id, service_principal_id FROM app.gateway WHERE name = $1", [`${NAME} gateway`]);
  const gatewayIds = [gateways.rows.map((row) => row.id)];
  const controllers = await pool.query<{ service_principal_id: string }>("SELECT service_principal_id FROM app.controller WHERE provider_id = ANY($1)", devices);
  const principalIds = [[...gateways.rows.map((row) => row.service_principal_id), ...controllers.rows.map((row) => row.service_principal_id)]];
  await pool.query("DELETE FROM app.pending_work WHERE payload->>'actionId' IN (SELECT id::text FROM app.action_record WHERE provider_id = ANY($1))", devices);
  await pool.query("DELETE FROM app.action_record WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.device_inventory WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.provider_capability WHERE provider_id = ANY($1)", devices);
  await pool.query("UPDATE app.installed_device SET gateway_id = NULL WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.controller_pairing WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.controller WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.gateway_pairing WHERE gateway_id = ANY($1)", gatewayIds);
  await pool.query("DELETE FROM app.gateway WHERE id = ANY($1)", gatewayIds);
  await pool.query("DELETE FROM app.service_principal_environment WHERE service_principal_id = ANY($1)", principalIds);
  await pool.query("DELETE FROM app.service_principal WHERE id = ANY($1)", principalIds);
  await pool.query("DELETE FROM app.installed_device WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.provider WHERE id = ANY($1)", devices);
}
