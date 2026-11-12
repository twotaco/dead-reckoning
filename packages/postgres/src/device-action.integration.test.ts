import { createHash, randomBytes } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";

import { PgTenantTransactionRunner, type VerifiedPrincipalContext } from "./transaction-runner.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const seed = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  environment: "f6f357b8-490c-437a-83ea-f0fb88a421de",
  owner: "f3986a6d-7f37-4da6-aa4a-b0dc74d696dc",
  agent: "d504c891-d4d7-43ba-b30e-8fd9540f134b",
});
const ids = Object.freeze({
  robot: "7b000000-0000-4000-8000-000000000001",
  shed: "7b000000-0000-4000-8000-000000000002",
  mate: "7b000000-0000-4000-8000-000000000003",
});
const RUN = "local.action.bounded-start-stop";

const sha = (value: string) => createHash("sha256").update(value).digest();
const asOwner = (operation: string): VerifiedPrincipalContext => ({
  principalId: seed.owner, principalType: "interactive_user", organizationRole: "administrator",
  organizationId: seed.organization, environmentIds: [seed.environment], operation,
});
const asAgent: VerifiedPrincipalContext = {
  principalId: seed.agent, principalType: "background_agent", organizationId: seed.organization,
  environmentIds: [seed.environment], operation: "character_write",
};
const asBoard = (principalId: string, operation: string): VerifiedPrincipalContext => ({
  principalId, principalType: "environment_gateway", organizationId: seed.organization,
  environmentIds: [seed.environment], operation,
});

describeDatabase("PostgreSQL device actions", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;
  const boards = new Map<string, string>();

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 3 });
    runner = new PgTenantTransactionRunner(pool);
    await cleanup(pool);
    for (const [id, alias] of [[ids.robot, "Action test robot"], [ids.shed, "Action test shed"]] as const) {
      await pool.query(`
        INSERT INTO app.provider (id, organization_id, environment_id, kind, display_alias, status)
        VALUES ($1, $2, $3, 'installed_device', $4, 'inactive')
      `, [id, seed.organization, seed.environment, alias]);
      await pool.query(`
        INSERT INTO app.installed_device (provider_id, organization_id, environment_id, device_model_id)
        VALUES ($1, $2, $3, (SELECT id FROM catalog.device_model WHERE slug = 'irobot-roomba-960'))
      `, [id, seed.organization, seed.environment]);
      await pool.query(`
        INSERT INTO app.provider_capability (organization_id, environment_id, provider_id, name, kind)
        VALUES ($1, $2, $3, $4, 'physical_action')
      `, [seed.organization, seed.environment, id, RUN]);
      boards.set(id, await pairBoard(id));
    }
  });

  afterAll(async () => {
    await cleanup(pool);
    await pool.end();
  });

  async function pairBoard(providerId: string): Promise<string> {
    const code = randomBytes(18).toString("base64url");
    await runner.run(asOwner("tenant_admin"), (repositories) =>
      repositories.worldSetup.createPairing(seed.environment, providerId, sha(code), new Date(Date.now() + 60_000)));
    const token = randomBytes(32).toString("base64url");
    await pool.query("SELECT * FROM app.pair_controller($1, $2, 'Raspberry Pi Zero W Rev 1.1')", [sha(code), sha(token)]);
    const resolved = await pool.query<{ principal_id: string }>("SELECT principal_id FROM app.resolve_controller($1)", [sha(token)]);
    return resolved.rows[0]!.principal_id;
  }

  const tryIt = (providerId: string, requested: Record<string, unknown> = {}, operation = "action_approval") =>
    runner.run(asOwner(operation), (repositories) => repositories.deviceActions.tryAction(seed.environment, providerId, RUN, requested));
  const claim = (providerId: string) =>
    runner.run(asBoard(boards.get(providerId)!, "action_claim"), (repositories) => repositories.deviceActions.claimNext());

  it("runs a tried action once, on its own device's board, within its bounds", async () => {
    // Asked for 10 minutes: the bounds allow two.
    const actionId = await tryIt(ids.robot, { seconds: 600 });
    // Nothing for the other device's board.
    expect(await claim(ids.shed)).toBeNull();
    // Only under the claim operation.
    await expect(runner.run(asBoard(boards.get(ids.robot)!, "controller_report"), (repositories) =>
      repositories.deviceActions.claimNext())).rejects.toMatchObject({ code: "not_allowed" });

    const claimed = await claim(ids.robot);
    expect(claimed).toMatchObject({ actionId, command: { action: "bounded-run", seconds: 120 } });
    // Claimed once: a second claim gets nothing.
    expect(await claim(ids.robot)).toBeNull();
    // A busy device refuses another try.
    await expect(tryIt(ids.robot)).rejects.toMatchObject({ code: "busy" });

    // Another board can't finish it, and a wrong claim can't either.
    await expect(runner.run(asBoard(boards.get(ids.shed)!, "action_result"), (repositories) =>
      repositories.deviceActions.finish(actionId, claimed!.claimId, { sent: "sent", outcome: "successful", response: {} })))
      .rejects.toMatchObject({ code: "not_found" });
    const finish = () => runner.run(asBoard(boards.get(ids.robot)!, "action_result"), (repositories) =>
      repositories.deviceActions.finish(actionId, claimed!.claimId,
        { sent: "sent", outcome: "successful", response: { summary: "Started, ran 120 s, back on the dock." } }));
    await finish();
    // Finished once.
    await expect(finish()).rejects.toMatchObject({ code: "not_found" });

    const [latest] = (await runner.run(asOwner("tenant_read"), (repositories) =>
      repositories.deviceActions.latest(seed.environment))).filter((action) => action.providerId === ids.robot);
    expect(latest).toMatchObject({ id: actionId, requestedBy: "owner", commandStatus: "sent", outcome: "successful" });
    // Trying it tested it.
    const capability = await pool.query("SELECT status, observed_result FROM app.provider_capability WHERE provider_id = $1 AND name = $2", [ids.robot, RUN]);
    expect(capability.rows[0]).toEqual({ status: "available", observed_result: "Started, ran 120 s, back on the dock." });
  });

  it("lets a Mate propose its own body's action, which runs only once an owner approves it", async () => {
    await pool.query(`
      INSERT INTO app.mate (id, organization_id, environment_id, display_name, profile, continuity)
      VALUES ($1, $2, $3, 'Action test Mate', '{}'::jsonb, '{}'::jsonb)
    `, [ids.mate, seed.organization, seed.environment]);
    await pool.query("INSERT INTO app.embodiment (organization_id, environment_id, mate_id, provider_id) VALUES ($1, $2, $3, $4)",
      [seed.organization, seed.environment, ids.mate, ids.robot]);
    const message = await runner.run(asAgent, (repositories) => repositories.channel.post({
      environmentId: seed.environment, senderKind: "mate", senderMateId: ids.mate, senderLabel: "Action test Mate",
      addresseeMateIds: [], wakeReason: "heartbeat", body: "I'd like to check the sunroom floor.", observationIds: [], mediaIds: [],
    }));
    const propose = () => runner.run(asAgent, (repositories) => repositories.deviceActions.propose(
      seed.environment, ids.mate, RUN, { seconds: 45 }, "Check the sunroom floor.", message.id));

    const actionId = await propose();
    // Waiting for approval: nothing for the board yet, and nothing else can be proposed.
    expect(await claim(ids.robot)).toBeNull();
    await expect(propose()).rejects.toMatchObject({ code: "busy" });
    // Only for its own body.
    await expect(runner.run(asAgent, (repositories) => repositories.deviceActions.propose(
      seed.environment, ids.mate, "pi.camera.frame-observation", {}, "", message.id))).rejects.toMatchObject({ code: "invalid_input" });
    // Observers can't approve; the owner can.
    const decide = (approve: boolean, role: "administrator" | "observer" = "administrator") => runner.run(
      { ...asOwner("action_approval"), organizationRole: role }, (repositories) => repositories.deviceActions.decide(seed.environment, actionId, approve));
    const [proposal] = await runner.run(asOwner("tenant_read"), (repositories) => repositories.deviceActions.proposals(seed.environment));
    expect(proposal).toMatchObject({ id: actionId, channelMessageId: message.id, approvalStatus: "pending", purpose: "Check the sunroom floor." });

    // The database refuses an observer approving at all.
    await expect(decide(true, "observer")).rejects.toThrow();
    await decide(true);
    await expect(decide(false)).rejects.toMatchObject({ code: "not_found" });
    const claimed = await claim(ids.robot);
    expect(claimed).toMatchObject({ actionId, requestedBy: "mate", mateName: "Action test Mate", command: { seconds: 45 } });
    await runner.run(asBoard(boards.get(ids.robot)!, "action_result"), (repositories) =>
      repositories.deviceActions.finish(actionId, claimed!.claimId, { sent: "sent", outcome: "successful", response: { summary: "Done." } }));

    // A declined proposal never reaches the board.
    const declined = await propose();
    await runner.run(asOwner("action_approval"), (repositories) => repositories.deviceActions.decide(seed.environment, declined, false));
    expect(await claim(ids.robot)).toBeNull();
    const after = await pool.query("SELECT approval_status, blocked_reason FROM app.action_record WHERE id = $1", [declined]);
    expect(after.rows[0]).toEqual({ approval_status: "rejected", blocked_reason: "declined in the Channel" });
  });

  it("lets only the owner try, never on a paused device, and lets a newer try replace one not yet picked up", async () => {
    await expect(tryIt(ids.shed, {}, "tenant_read")).rejects.toMatchObject({ code: "not_allowed" });
    await pool.query("UPDATE app.provider SET paused_at = now() WHERE id = $1", [ids.shed]);
    await expect(tryIt(ids.shed)).rejects.toMatchObject({ code: "invalid_input" });
    await pool.query("UPDATE app.provider SET paused_at = NULL WHERE id = $1", [ids.shed]);

    const first = await tryIt(ids.shed);
    const second = await tryIt(ids.shed, { seconds: 1 });
    const claimed = await claim(ids.shed);
    expect(claimed).toMatchObject({ actionId: second, command: { action: "bounded-run", seconds: 10 } });
    const replaced = await pool.query("SELECT approval_status FROM app.action_record WHERE id = $1", [first]);
    expect(replaced.rows[0]?.approval_status).toBe("expired");
  });
});

async function cleanup(pool: Pool): Promise<void> {
  const devices = [[ids.robot, ids.shed]];
  await pool.query("DELETE FROM app.action_record WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.channel_message WHERE sender_mate_id = $1", [ids.mate]);
  await pool.query("DELETE FROM app.embodiment WHERE mate_id = $1", [ids.mate]);
  await pool.query("DELETE FROM app.mate WHERE id = $1", [ids.mate]);
  const principals = await pool.query<{ service_principal_id: string }>(
    "SELECT service_principal_id FROM app.controller WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.controller WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.controller_pairing WHERE provider_id = ANY($1)", devices);
  const principalIds = [principals.rows.map((row) => row.service_principal_id)];
  await pool.query("DELETE FROM app.service_principal_environment WHERE service_principal_id = ANY($1)", principalIds);
  await pool.query("DELETE FROM app.service_principal WHERE id = ANY($1)", principalIds);
  await pool.query("DELETE FROM app.provider_capability WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.installed_device WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.provider WHERE id = ANY($1)", devices);
}
