import { createHash, randomBytes, randomUUID } from "node:crypto";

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
    // Asked for the most the entry allows: two minutes. (More is refused, not shortened: see general-actions.integration.test.ts.)
    const actionId = await tryIt(ids.robot, { seconds: 120 });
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
    // The board's "successful" is not the outcome: nothing has shown the run yet (Classify outcomes, Requirement 1.4).
    // Its path arrives later and the action_outcome job settles it; until then it is inconclusive and untested.
    expect(latest).toMatchObject({ id: actionId, requestedBy: "owner", commandStatus: "sent", outcome: "inconclusive" });
    const capability = await pool.query("SELECT status FROM app.provider_capability WHERE provider_id = $1 AND name = $2", [ids.robot, RUN]);
    expect(capability.rows[0]?.status).not.toBe("available");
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
    // The earlier tries were long ago, as far as this Mate is concerned.
    await pool.query("UPDATE app.action_record SET created_at = now() - interval '1 hour' WHERE provider_id = $1", [ids.robot]);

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
    // An earlier Channel page asks only for its own lines' proposals.
    const onLines = (messageIds: readonly string[]) =>
      runner.run(asOwner("tenant_read"), (repositories) => repositories.deviceActions.proposals(seed.environment, messageIds));
    expect((await onLines([message.id])).map((item) => item.id)).toEqual([actionId]);
    expect(await onLines([randomUUID()])).toEqual([]);

    // The database refuses an observer approving at all.
    await expect(decide(true, "observer")).rejects.toThrow();
    await decide(true);
    await expect(decide(false)).rejects.toMatchObject({ code: "not_found" });
    const claimed = await claim(ids.robot);
    expect(claimed).toMatchObject({ actionId, requestedBy: "mate", mateName: "Action test Mate", command: { seconds: 45 } });
    await runner.run(asBoard(boards.get(ids.robot)!, "action_result"), (repositories) =>
      repositories.deviceActions.finish(actionId, claimed!.claimId, { sent: "sent", outcome: "successful", response: { summary: "Done." } }));

    // Once its body is done, it can ask again straight away: there is no cooldown.
    // A declined proposal never reaches the board.
    const declined = await propose();
    await runner.run(asOwner("action_approval"), (repositories) => repositories.deviceActions.decide(seed.environment, declined, false));
    expect(await claim(ids.robot)).toBeNull();
    const after = await pool.query("SELECT approval_status, blocked_reason FROM app.action_record WHERE id = $1", [declined]);
    expect(after.rows[0]).toEqual({ approval_status: "rejected", blocked_reason: "declined in the Channel" });
  });

  it("runs a Mate's action at once when an owner asked for it, once per asking", async () => {
    await pool.query("UPDATE app.action_record SET created_at = now() - interval '1 hour' WHERE provider_id = $1", [ids.robot]);
    const asked = await pool.query<{ id: string }>(`
      INSERT INTO app.channel_message (organization_id, environment_id, sender_kind, sender_user_id, sender_label, body)
      VALUES ($1, $2, 'member', $3, 'Owner', 'Take a short look around.') RETURNING id
    `, [seed.organization, seed.environment, seed.owner]);
    const message = await runner.run(asAgent, (repositories) => repositories.channel.post({
      environmentId: seed.environment, senderKind: "mate", senderMateId: ids.mate, senderLabel: "Action test Mate",
      addresseeMateIds: [], wakeReason: "member", body: "Off I go, thirty seconds.", observationIds: [], mediaIds: [],
    }));
    const propose = () => runner.run(asAgent, (repositories) => repositories.deviceActions.propose(
      seed.environment, ids.mate, RUN, { seconds: 30 }, "A short look around.", message.id, asked.rows[0]!.id));

    const actionId = await propose();
    const claimed = await claim(ids.robot);
    expect(claimed).toMatchObject({ actionId, requestedBy: "mate", command: { seconds: 30 } });
    await runner.run(asBoard(boards.get(ids.robot)!, "action_result"), (repositories) =>
      repositories.deviceActions.finish(actionId, claimed!.claimId, { sent: "sent", outcome: "successful", response: { summary: "Done." } }));
    // The same message doesn't authorize a second one; that one waits for approval.
    const again = await propose();
    expect(await claim(ids.robot)).toBeNull();
    const row = await pool.query("SELECT approval_status FROM app.action_record WHERE id = $1", [again]);
    expect(row.rows[0]).toEqual({ approval_status: "pending" });
    await runner.run(asOwner("action_approval"), (repositories) => repositories.deviceActions.decide(seed.environment, again, false));
  });

  it("runs a live World's tested actions on its own, inside its hours, and asks for untested ones", async () => {
    await pool.query("UPDATE app.action_record SET created_at = now() - interval '1 day' WHERE provider_id = $1", [ids.robot]);
    const message = await runner.run(asAgent, (repositories) => repositories.channel.post({
      environmentId: seed.environment, senderKind: "mate", senderMateId: ids.mate, senderLabel: "Action test Mate",
      addresseeMateIds: [], wakeReason: "heartbeat", body: "A round of the sunroom.", observationIds: [], mediaIds: [],
    }));
    const propose = () => runner.run(asAgent, (repositories) => repositories.deviceActions.propose(
      seed.environment, ids.mate, RUN, { seconds: 20 }, "A round of the sunroom.", message.id));
    const status = async (id: string) => (await pool.query("SELECT approval_status FROM app.action_record WHERE id = $1", [id])).rows[0].approval_status;
    const setDirector = (director: object) => pool.query("UPDATE app.environment SET director = $2::jsonb WHERE id = $1",
      [seed.environment, JSON.stringify(director)]);
    const decline = (id: string) => runner.run(asOwner("action_approval"), (repositories) => repositories.deviceActions.decide(seed.environment, id, false));

    // Live and tested: it runs without anyone approving it.
    await setDirector({ scenario: "Rounds.", mode: "live" });
    await pool.query("UPDATE app.provider_capability SET status = 'available' WHERE provider_id = $1 AND name = $2", [ids.robot, RUN]);
    const live = await propose();
    expect(await status(live)).toBe("approved");
    const claimed = await claim(ids.robot);
    expect(claimed).toMatchObject({ actionId: live });
    await runner.run(asBoard(boards.get(ids.robot)!, "action_result"), (repositories) =>
      repositories.deviceActions.finish(live, claimed!.claimId, { sent: "sent", outcome: "successful", response: {} }));
    // No cooldown: once it's done, it can act on its own again straight away.
    await setDirector({ scenario: "Rounds.", mode: "live", heartbeatMinutes: 60 });
    const again = await propose();
    expect(await status(again)).toBe("approved");
    await pool.query("UPDATE app.action_record SET approval_status = 'expired', finished_at = now() WHERE id = $1", [again]);

    // Outside its hours, it waits for a person.
    await setDirector({ scenario: "Rounds.", mode: "live", heartbeatMinutes: 60, hours: { from: "00:00", to: "00:01" } });
    const night = await propose();
    expect(await status(night)).toBe("pending");
    await decline(night);
    // Untested, or still being set up, it waits too.
    await setDirector({ scenario: "Rounds.", mode: "live" });
    await pool.query("UPDATE app.provider_capability SET status = 'unverified' WHERE provider_id = $1 AND name = $2", [ids.robot, RUN]);
    const untested = await propose();
    expect(await status(untested)).toBe("pending");
    await decline(untested);
    await pool.query("UPDATE app.provider_capability SET status = 'available' WHERE provider_id = $1 AND name = $2", [ids.robot, RUN]);
    await setDirector({ scenario: "Rounds.", mode: "setup" });
    const setup = await propose();
    expect(await status(setup)).toBe("pending");
    await decline(setup);
    await setDirector({});
  });

  it("lets only the owner try, never on a paused device, and lets a newer try replace one not yet picked up", async () => {
    await expect(tryIt(ids.shed, {}, "tenant_read")).rejects.toMatchObject({ code: "not_allowed" });
    await pool.query("UPDATE app.provider SET paused_at = now() WHERE id = $1", [ids.shed]);
    await expect(tryIt(ids.shed)).rejects.toMatchObject({ code: "invalid_input" });
    await pool.query("UPDATE app.provider SET paused_at = NULL WHERE id = $1", [ids.shed]);

    const first = await tryIt(ids.shed);
    const second = await tryIt(ids.shed, { seconds: 10 });
    const claimed = await claim(ids.shed);
    expect(claimed).toMatchObject({ actionId: second, command: { action: "bounded-run", seconds: 10 } });
    const replaced = await pool.query("SELECT approval_status FROM app.action_record WHERE id = $1", [first]);
    expect(replaced.rows[0]?.approval_status).toBe("expired");
  });

  it("sends a device home at once, even mid-run and unapproved, and lets nothing else in meanwhile", async () => {
    for (const id of [ids.robot, ids.shed]) {
      await pool.query(`
        INSERT INTO app.provider_capability (organization_id, environment_id, provider_id, name, kind)
        VALUES ($1, $2, $3, 'local.action.dock', 'physical_action'), ($1, $2, $3, 'local.action.find', 'physical_action')
      `, [seed.organization, seed.environment, id]);
    }
    const tryOn = (providerId: string, capability: string) => runner.run(asOwner("action_approval"), (repositories) =>
      repositories.deviceActions.tryAction(seed.environment, providerId, capability, {}));
    const finish = (providerId: string, actionId: string, claimId: string) => runner.run(asBoard(boards.get(providerId)!, "action_result"),
      (repositories) => repositories.deviceActions.finish(actionId, claimId, { sent: "sent", outcome: "successful", response: {} }));

    // The shed is mid-run (the last test's try, claimed): Find waits, Send home doesn't.
    await expect(tryOn(ids.shed, "local.action.find")).rejects.toMatchObject({ code: "busy" });
    const pressed = await tryOn(ids.shed, "local.action.dock");
    // Pressed twice before the board picked it up: the newer one stands.
    const home = await tryOn(ids.shed, "local.action.dock");
    expect(home).not.toBe(pressed);
    const recall = await claim(ids.shed);
    expect(recall).toMatchObject({ actionId: home, command: { action: "dock" } });
    await finish(ids.shed, home, recall!.claimId);

    // A Mate going home needs nobody, even just after acting, and replaces what was waiting.
    await pool.query("UPDATE app.action_record SET created_at = now() - interval '1 day' WHERE provider_id = $1", [ids.robot]);
    const message = await runner.run(asAgent, (repositories) => repositories.channel.post({
      environmentId: seed.environment, senderKind: "mate", senderMateId: ids.mate, senderLabel: "Action test Mate",
      addresseeMateIds: [], wakeReason: "member", body: "Heading home.", observationIds: [], mediaIds: [],
    }));
    const propose = (capability: string) => runner.run(asAgent, (repositories) => repositories.deviceActions.propose(
      seed.environment, ids.mate, capability, capability === RUN ? { seconds: 30 } : {}, "Home time.", message.id));
    const waiting = await propose(RUN);
    const homeward = await propose("local.action.dock");
    const rows = await pool.query("SELECT id, approval_status, blocked_reason, approval->>'how' AS how FROM app.action_record WHERE id = ANY($1)",
      [[waiting, homeward]]);
    expect(rows.rows.find((row) => row.id === waiting)).toMatchObject({ approval_status: "expired", blocked_reason: "it was sent home instead" });
    expect(rows.rows.find((row) => row.id === homeward)).toMatchObject({ approval_status: "approved", how: "going home needs nobody" });
    const claimed = await claim(ids.robot);
    expect(claimed).toMatchObject({ actionId: homeward, command: { action: "dock" } });
    await finish(ids.robot, homeward, claimed!.claimId);
    // Going home doesn't count as acting: the Mate may still propose its next run.
    const next = await propose(RUN);
    await runner.run(asOwner("action_approval"), (repositories) => repositories.deviceActions.decide(seed.environment, next, false));
  });

  it("closes an action the board took but never reported, so the device isn't busy forever", async () => {
    // The shed's run from earlier was taken and never reported, as if the board restarted mid-run.
    const open = await pool.query<{ id: string }>(
      "SELECT id FROM app.action_record WHERE provider_id = $1 AND finished_at IS NULL AND command_status = 'claimed'", [ids.shed]);
    expect(open.rows).toHaveLength(1);
    const lost = open.rows[0]!.id;
    // Soon after, the device is still busy.
    await expect(tryIt(ids.shed)).rejects.toMatchObject({ code: "busy" });
    // Long past the longest action, the board's next check closes it as inconclusive.
    await pool.query("UPDATE app.action_record SET claimed_at = now() - interval '16 minutes' WHERE id = $1", [lost]);
    expect(await claim(ids.shed)).toBeNull();
    const row = await pool.query("SELECT command_status, outcome, finished_at IS NOT NULL AS finished FROM app.action_record WHERE id = $1", [lost]);
    expect(row.rows[0]).toEqual({ command_status: "uncertain", outcome: "inconclusive", finished: true });
    // And the device can act again.
    await expect(tryIt(ids.shed)).resolves.toEqual(expect.any(String));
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
