import { spawnSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { proposeBoundedMovement } from "@dead-reckoning/application";
import { ROOMBA_960_BOUNDED_MOVEMENT_POLICY as POLICY, resolveMovementSettings } from "@dead-reckoning/domain";
import { PgTenantTransactionRunner, type VerifiedPrincipalContext } from "@dead-reckoning/postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { controllerMovementConfiguration, movementCapabilityView, movementPolicyFor, parseControllerMovementStatus } from "./movement-capability.js";
import { controllerReturnConfiguration } from "./return-policy.js";

// Bounded movement end to end (task 8.2): owner settings, the board's report, the Mate's
// capability, a proposal, approval, the exact stored bytes, one claim, the real Python agent
// verifying and running it through Safe Return Home (cross_stack_board.py, a simulated
// Roomba and fake time), the factual result, and the device card's view. Database only.
const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;
const BOARD = fileURLToPath(new URL("../../../packages/device-agent/cross_stack_board.py", import.meta.url));

const seed = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  environment: "f6f357b8-490c-437a-83ea-f0fb88a421de",
  owner: "f3986a6d-7f37-4da6-aa4a-b0dc74d696dc",
  agent: "d504c891-d4d7-43ba-b30e-8fd9540f134b",
});
const BODY = "8e000000-0000-4000-8000-000000000001";
const MATE = "8e000000-0000-4000-8000-000000000002";
const MOVE = "local.action.bounded-movement-sequence";
const SEQUENCE = {
  steps: [
    { kind: "straight", direction: "reverse", distance: { value: 150, unit: "mm" }, speed: { value: 100, unit: "mm/s" } },
    { kind: "turn", direction: "left", headingChange: { value: 45, unit: "degrees" }, speed: { value: 100, unit: "mm/s" } },
    { kind: "straight", direction: "forward", distance: { value: 300, unit: "mm" }, speed: { value: 150, unit: "mm/s" } },
  ],
};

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

type BoardRun = Readonly<{
  finish: { claimId: string; sent: string; outcome: string; response: Record<string, unknown> } | null;
  phase: string | null;
  statusReport: Record<string, unknown>;
  session: { departurePoint: Record<string, unknown> | null; stepCompletions: Record<string, unknown>[] | null;
    causalReadings: unknown[] | null; returnReason: string | null };
  ledgerLeft: boolean;
}>;

function boardCommand<T>(command: "report" | "run", payload: unknown): T {
  const result = spawnSync("python3", [BOARD, command], { input: JSON.stringify(payload), encoding: "utf8", timeout: 120_000 });
  if (result.status !== 0) throw new Error(`cross_stack_board.py ${command} failed: ${result.stderr || String(result.error)}`);
  return JSON.parse(result.stdout) as T;
}

describeDatabase("bounded movement across the stack (task 8.2)", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;
  let board = "";
  let message = "";
  const dir = mkdtempSync(join(tmpdir(), "bm-cross-stack-"));

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 4 });
    runner = new PgTenantTransactionRunner(pool);
    await cleanup(pool);
    await pool.query(`
      INSERT INTO app.provider (id, organization_id, environment_id, kind, display_alias, status)
      VALUES ($1, $2, $3, 'installed_device', 'Cross-stack Roomba', 'inactive')`, [BODY, seed.organization, seed.environment]);
    await pool.query(`
      INSERT INTO app.installed_device (provider_id, organization_id, environment_id, device_model_id)
      VALUES ($1, $2, $3, (SELECT id FROM catalog.device_model WHERE slug = 'irobot-roomba-960'))`, [BODY, seed.organization, seed.environment]);
    await pool.query(`
      INSERT INTO app.mate (id, organization_id, environment_id, display_name, profile, continuity)
      VALUES ($1, $2, $3, 'Cross-stack Mate', '{}'::jsonb, '{}'::jsonb)`, [MATE, seed.organization, seed.environment]);
    await pool.query("INSERT INTO app.embodiment (organization_id, environment_id, mate_id, provider_id) VALUES ($1, $2, $3, $4)",
      [seed.organization, seed.environment, MATE, BODY]);
    const code = randomBytes(18).toString("base64url");
    await runner.run(asOwner("tenant_admin"), (repositories) =>
      repositories.worldSetup.createPairing(seed.environment, BODY, sha(code), new Date(Date.now() + 60_000)));
    const token = randomBytes(32).toString("base64url");
    await pool.query("SELECT * FROM app.pair_controller($1, $2, 'Raspberry Pi Zero W Rev 1.1')", [sha(code), sha(token)]);
    board = (await pool.query<{ principal_id: string }>("SELECT principal_id FROM app.resolve_controller($1)", [sha(token)])).rows[0]!.principal_id;
    message = (await runner.run(asAgent, (repositories) => repositories.channel.post({
      environmentId: seed.environment, senderKind: "mate", senderMateId: MATE, senderLabel: "Cross-stack Mate",
      addresseeMateIds: [], wakeReason: "heartbeat", body: "I'll back out and look around.", observationIds: [], mediaIds: [],
    }))).id;
  });

  afterAll(async () => {
    await cleanup(pool);
    await pool.end();
  });

  const exposed = async () => (await pool.query(
    "SELECT 1 FROM app.provider_capability WHERE provider_id = $1 AND name = $2 AND removed_at IS NULL", [BODY, MOVE])).rowCount === 1;
  const view = async () => movementCapabilityView((await runner.run(asOwner("tenant_read"), (repositories) =>
    repositories.movementCapability.state(seed.environment, BODY)))!);
  const reportFromBoard = (report: unknown) => runner.run(asBoard(board, "controller_report"), (repositories) =>
    repositories.movementCapability.reportStatus(parseControllerMovementStatus(report, POLICY)));
  const proposeApproveClaim = async () => {
    const outcome = await runner.run(asAgent, (repositories) => proposeBoundedMovement({
      proposalInputs: (environmentId, id) => repositories.movementCapability.proposalInputs(environmentId, id),
      store: (record) => repositories.deviceActions.proposeBoundedMovement(record),
    }, movementPolicyFor, {
      environmentId: seed.environment, mateId: MATE, reason: "A look around.", channelMessageId: message,
      sequence: SEQUENCE, newId: randomUUID,
    }));
    if (!("stored" in outcome)) throw new Error(`not stored: ${JSON.stringify(outcome)}`);
    await runner.run(asOwner("action_approval"), (repositories) => repositories.deviceActions.decide(seed.environment, outcome.actionId, true));
    const claimed = await runner.run(asBoard(board, "action_claim"), (repositories) => repositories.deviceActions.claimNext());
    expect(claimed).toMatchObject({ actionId: outcome.actionId });
    return claimed!;
  };
  const finish = (actionId: string, run: BoardRun) => runner.run(asBoard(board, "action_result"), (repositories) =>
    repositories.deviceActions.finish(actionId, run.finish!.claimId, {
      sent: run.finish!.sent as "sent", outcome: run.finish!.outcome as "inconclusive", response: run.finish!.response,
    }));
  const stored = async (actionId: string) => (await pool.query<{ approved_command_json: string; approved_command_sha256: string; outcome: string | null; command_status: string; response: Record<string, unknown> | null }>(
    "SELECT approved_command_json, approved_command_sha256, outcome, command_status, device_response AS response FROM app.action_record WHERE id = $1", [actionId])).rows[0]!;

  it("goes from the owner's switch to a factual result, with Safe Return Home bringing it home", async () => {
    // The owner turns on Safe Return Home and bounded movement for this Body.
    await runner.run(asOwner("tenant_admin"), (repositories) => repositories.returnPolicy.request({
      environmentId: seed.environment, providerId: BODY, requestId: "cross-return-1", selected: {} }));
    const defaults = resolveMovementSettings(POLICY, {}, null);
    if (!defaults.accepted) throw new Error("defaults rejected");
    await runner.run(asOwner("tenant_admin"), (repositories) => repositories.movementCapability.requestChange({
      environmentId: seed.environment, providerId: BODY, requestId: "cross-move-1", enabled: true, selected: {}, resolved: defaults.settings }));
    expect(await exposed()).toBe(false);

    // The board reads exactly what the controller routes return, applies it, and reports.
    const returnConfiguration = controllerReturnConfiguration((await runner.run(asBoard(board, "controller_report"), (repositories) =>
      repositories.returnPolicy.controllerState()))!);
    const movementConfiguration = controllerMovementConfiguration((await runner.run(asBoard(board, "controller_report"), (repositories) =>
      repositories.movementCapability.controllerState()))!);
    expect(movementConfiguration.providerId).toBe(BODY);
    const report = boardCommand<Record<string, unknown>>("report", { dir, returnConfiguration, movementConfiguration });
    expect(report).toMatchObject({ readiness: "available", appliedRevision: 1, compatibleReturnCapabilityId: "drive_direct_return" });
    await reportFromBoard(report);
    // Only now does the embodied Mate get the ability.
    expect(await exposed()).toBe(true);
    expect(await view()).toMatchObject({ exposedToMate: true, pending: false, validationResult: "passed" });

    // Proposed by the Mate, approved by the owner, claimed once by the board: the bytes it gets are the stored ones.
    const claimed = await proposeApproveClaim();
    const before = await stored(claimed.actionId);
    expect(claimed.approvedCommandJson).toBe(before.approved_command_json);
    expect(claimed.approvedCommandSha256).toBe(before.approved_command_sha256);
    expect(createHash("sha256").update(claimed.approvedCommandJson!, "utf8").digest("hex")).toBe(before.approved_command_sha256);
    expect(JSON.parse(claimed.approvedCommandJson!)).toMatchObject({ validationKey: report.validationKey, bodyId: BODY });
    expect(await runner.run(asBoard(board, "action_claim"), (repositories) => repositories.deviceActions.claimNext())).toBeNull();

    // The real agent verifies and runs it; Safe Return Home takes it home.
    const run = boardCommand<BoardRun>("run", { dir, claim: claimed });
    expect(run.finish).toMatchObject({ sent: "sent", outcome: "inconclusive" });
    const facts = run.finish!.response.sequenceExecutionResult as Record<string, unknown>;
    expect(facts).toMatchObject({ terminalReason: "complete", approvedCommandSha256: before.approved_command_sha256 });
    expect(facts.durableStepCompletionIds).toHaveLength(3);
    expect(JSON.stringify(facts)).not.toMatch(/success|"home"|returned/iu);
    expect(run.session.departurePoint).toMatchObject({ kind: "movement_session_zero" });
    expect(run.session.stepCompletions!.slice(0, 3).map((c) => Object.keys(c).sort())).toEqual(
      Array(3).fill(["completedAt", "linearDistance", "sequence", "turn"]));
    expect(run.session.causalReadings).toEqual([]);
    expect(run.phase).toBe("returned");
    expect(run.ledgerLeft).toBe(false);

    // One factual result, stored as sent; a second is refused; the bytes never changed.
    await finish(claimed.actionId, run);
    await expect(finish(claimed.actionId, run)).rejects.toMatchObject({ code: "not_found" });
    const after = await stored(claimed.actionId);
    expect(after).toMatchObject({ command_status: "sent", approved_command_json: before.approved_command_json });
    expect(after.response).toMatchObject({ summary: expect.stringContaining("Ran 3 of 3 steps") });
    // The device card's latest action carries the same factual summary.
    const latest = await runner.run(asOwner("tenant_read"), (repositories) => repositories.deviceActions.latest(seed.environment));
    expect(latest.find((action) => action.id === claimed.actionId)).toMatchObject({
      capability: MOVE, commandStatus: "sent", response: { summary: expect.stringContaining("Ran 3 of 3 steps") } });

    // The device card shows the movement and its return from the board's next report.
    await reportFromBoard(run.statusReport);
    expect((await view()).execution).toMatchObject({ terminalReason: "complete", returnState: "returned", activeStep: 3 });
  });

  it("stops on a sensor, refuses tampered bytes and tighter local limits, and never moves for them", async () => {
    // A cliff partway through the first step: stopped, the cause saved, and the result still factual.
    const guarded = await proposeApproveClaim();
    const stopped = boardCommand<BoardRun>("run", { dir, claim: guarded, unsafeAt: 6 });
    expect(stopped.finish).toMatchObject({ sent: "sent", outcome: "inconclusive" });
    expect(stopped.finish!.response.sequenceExecutionResult).toMatchObject({ terminalReason: "guard_stop", durableStepCompletionIds: [] });
    expect(stopped.session.causalReadings).toHaveLength(1);
    // A guard stop leaves its loop waiting for the Mate's next move; here the board has nowhere to send its Look_Again,
    // so the loop ends on that and the Body returns.
    expect(stopped.session.returnReason).toBe("look_again_undelivered");
    await finish(guarded.actionId, stopped);

    // Bytes changed on the way: refused before parsing, nothing admitted.
    const tampered = await proposeApproveClaim();
    const changed = { ...tampered, approvedCommandJson: tampered.approvedCommandJson!.replace('"value":300', '"value":900') };
    const refused = boardCommand<BoardRun>("run", { dir, claim: changed });
    expect(refused.finish).toMatchObject({ sent: "not_sent", outcome: "failed" });
    expect(refused.finish!.response.summary).toContain("does not match its digest");
    await finish(tampered.actionId, refused);

    // The board has since applied a tighter forward limit than the one the command was approved under.
    const drifted = await proposeApproveClaim();
    const tighter = resolveMovementSettings(POLICY, { forwardDistance: { value: 200, unit: "mm" } }, null);
    if (!tighter.accepted) throw new Error("tighter settings rejected");
    const movementConfiguration = { ...controllerMovementConfiguration((await runner.run(asBoard(board, "controller_report"), (repositories) =>
      repositories.movementCapability.controllerState()))!), revision: 1, settings: tighter.settings };
    const limited = boardCommand<BoardRun>("run", { dir, claim: drifted, movementConfiguration });
    expect(limited.finish).toMatchObject({ sent: "not_sent", outcome: "failed" });
    expect(limited.finish!.response.summary).toContain("now: steps[2].distance must be at most 200 mm");
    expect(limited.finish!.response.sequenceExecutionResult).toMatchObject({ movementSessionId: null, requestedEffects: [] });
    await finish(drifted.actionId, limited);
  });
});

async function cleanup(pool: Pool): Promise<void> {
  await pool.query("DELETE FROM app.action_record WHERE provider_id = $1", [BODY]);
  await pool.query("DELETE FROM app.movement_validation WHERE provider_id = $1", [BODY]);
  await pool.query("DELETE FROM app.movement_capability_configuration WHERE provider_id = $1", [BODY]);
  await pool.query("DELETE FROM app.return_policy_state WHERE provider_id = $1", [BODY]);
  await pool.query("DELETE FROM app.channel_message WHERE sender_mate_id = $1", [MATE]);
  await pool.query("DELETE FROM app.embodiment WHERE mate_id = $1", [MATE]);
  await pool.query("DELETE FROM app.mate WHERE id = $1", [MATE]);
  const principals = await pool.query<{ service_principal_id: string }>("SELECT service_principal_id FROM app.controller WHERE provider_id = $1", [BODY]);
  await pool.query("DELETE FROM app.controller WHERE provider_id = $1", [BODY]);
  await pool.query("DELETE FROM app.controller_pairing WHERE provider_id = $1", [BODY]);
  const principalIds = [principals.rows.map((row) => row.service_principal_id)];
  await pool.query("DELETE FROM app.service_principal_environment WHERE service_principal_id = ANY($1)", principalIds);
  await pool.query("DELETE FROM app.service_principal WHERE id = ANY($1)", principalIds);
  await pool.query("DELETE FROM app.provider_capability WHERE provider_id = $1", [BODY]);
  await pool.query("DELETE FROM app.installed_device WHERE provider_id = $1", [BODY]);
  await pool.query("DELETE FROM app.provider WHERE id = $1", [BODY]);
}
