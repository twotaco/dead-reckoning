import { createHash, randomBytes, randomUUID } from "node:crypto";

import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";

import { proposeBoundedMovement } from "@dead-reckoning/application";
import { ROOMBA_960_BOUNDED_MOVEMENT_POLICY as POLICY, resolveMovementSettings } from "@dead-reckoning/domain";

import { DeviceActionError } from "./device-action-repository.js";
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
  body: "7f000000-0000-4000-8000-000000000001",
  mate: "7f000000-0000-4000-8000-000000000002",
  memo: "7f000000-0000-4000-8000-000000000003",
  investigation: "7f000000-0000-4000-8000-000000000004",
});
const MOVE = "local.action.bounded-movement-sequence";
const KEY = "cd".repeat(32);
const SEQUENCE = { steps: [{ kind: "straight", direction: "forward", distance: { value: 100, unit: "mm" }, speed: { value: 100, unit: "mm/s" } }] };
const MARK = "loop-test:";

const sha = (value: string) => createHash("sha256").update(value).digest();
const asOwner = (operation: string, organizationRole: "administrator" | "operator" | "observer" = "administrator"): VerifiedPrincipalContext => ({
  principalId: seed.owner, principalType: "interactive_user", organizationRole,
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

const resolved = resolveMovementSettings(POLICY, {}, null);
if (!resolved.accepted) throw new Error("default settings must resolve");

describeDatabase("PostgreSQL movement loops (Mates choose to move, group 2)", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;
  let board = "";

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 3 });
    runner = new PgTenantTransactionRunner(pool);
    await cleanup(pool);
    await pool.query(`
      INSERT INTO app.provider (id, organization_id, environment_id, kind, display_alias, status)
      VALUES ($1, $2, $3, 'installed_device', 'Loop test body', 'inactive')
    `, [ids.body, seed.organization, seed.environment]);
    await pool.query(`
      INSERT INTO app.installed_device (provider_id, organization_id, environment_id, device_model_id)
      VALUES ($1, $2, $3, (SELECT id FROM catalog.device_model WHERE slug = 'irobot-roomba-960'))
    `, [ids.body, seed.organization, seed.environment]);
    await pool.query(`
      INSERT INTO app.mate (id, organization_id, environment_id, display_name, profile, continuity)
      VALUES ($1, $2, $3, 'Loop test Mate', '{}'::jsonb, '{}'::jsonb)
    `, [ids.mate, seed.organization, seed.environment]);
    await pool.query("INSERT INTO app.embodiment (organization_id, environment_id, mate_id, provider_id) VALUES ($1, $2, $3, $4)",
      [seed.organization, seed.environment, ids.mate, ids.body]);
    board = await pairBoard();
    const revision = await runner.run(asOwner("tenant_admin"), (repositories) => repositories.movementCapability.requestChange({
      environmentId: seed.environment, providerId: ids.body, requestId: "loop-r1", enabled: true, selected: {}, resolved: resolved.settings,
    }));
    await runner.run(asBoard(board, "controller_report"), (repositories) => repositories.movementCapability.reportStatus({
      appliedRevision: revision, registryRevision: POLICY.registryRevision, driverRevision: "driver-v1", validationKey: KEY,
      compatibleReturnCapabilityId: "return-v1", readiness: "available", status: {},
      validation: { semanticKey: KEY, result: "passed", checks: [], limitations: null, validatedAt: new Date().toISOString() },
    }));
    await pool.query("UPDATE app.provider_capability SET status = 'available' WHERE provider_id = $1 AND name = $2", [ids.body, MOVE]);
  });

  afterAll(async () => {
    await cleanup(pool);
    await pool.end();
  });

  async function pairBoard(): Promise<string> {
    const code = randomBytes(18).toString("base64url");
    await runner.run(asOwner("tenant_admin"), (repositories) =>
      repositories.worldSetup.createPairing(seed.environment, ids.body, sha(code), new Date(Date.now() + 60_000)));
    const token = randomBytes(32).toString("base64url");
    await pool.query("SELECT * FROM app.pair_controller($1, $2, 'Raspberry Pi Zero W Rev 1.1')", [sha(code), sha(token)]);
    const found = await pool.query<{ principal_id: string }>("SELECT principal_id FROM app.resolve_controller($1)", [sha(token)]);
    return found.rows[0]!.principal_id;
  }

  const setDirector = (director: object) =>
    pool.query("UPDATE app.environment SET director = $2::jsonb WHERE id = $1", [seed.environment, JSON.stringify(director)]);
  const live = (extra: object = {}) => setDirector({ scenario: "Rounds.", mode: "live", ...extra });
  const memberMessage = async (): Promise<string> => (await pool.query<{ id: string }>(`
    INSERT INTO app.channel_message (organization_id, environment_id, sender_kind, sender_user_id, sender_label, body)
    VALUES ($1, $2, 'member', $3, 'Owner', $4) RETURNING id
  `, [seed.organization, seed.environment, seed.owner, `${MARK} ${randomUUID()}`])).rows[0]!.id;
  let mateMessage = "";
  const propose = async (askedIn: string | null = null) => {
    if (mateMessage === "") {
      mateMessage = (await runner.run(asAgent, (repositories) => repositories.channel.post({
        environmentId: seed.environment, senderKind: "mate", senderMateId: ids.mate, senderLabel: "Loop test Mate",
        addresseeMateIds: [], wakeReason: "heartbeat", body: `${MARK} a move`, observationIds: [], mediaIds: [],
      }))).id;
    }
    const outcome = await runner.run(asAgent, (repositories) => proposeBoundedMovement({
      proposalInputs: (environmentId, id) => repositories.movementCapability.proposalInputs(environmentId, id),
      store: (record) => repositories.deviceActions.proposeBoundedMovement(record),
    }, () => POLICY, {
      environmentId: seed.environment, mateId: ids.mate, reason: "A short move.", channelMessageId: mateMessage, askedIn,
      grounds: [{ id: mateMessage, label: "the request" }], intendedResult: "See the stool.", sequence: SEQUENCE, newId: randomUUID,
    }));
    if (!("stored" in outcome)) throw new Error(`not stored: ${JSON.stringify(outcome)}`);
    return outcome.actionId;
  };
  const decide = (actionId: string) =>
    runner.run(asOwner("action_approval"), (repositories) => repositories.deviceActions.decide(seed.environment, actionId, true));
  /** The board claims the action and reports it finished. */
  const run = async (actionId: string, outcome: "successful" | "failed" = "successful") => {
    const claimed = await runner.run(asBoard(board, "action_claim"), (repositories) => repositories.deviceActions.claimNext());
    expect(claimed?.actionId).toBe(actionId);
    await runner.run(asBoard(board, "action_result"), (repositories) =>
      repositories.deviceActions.finish(actionId, claimed!.claimId, {
        // The board reports every movement it ran as inconclusive; its Sequence Execution Result says whether every step finished.
        sent: "sent", outcome: "inconclusive",
        response: { summary: outcome === "successful" ? "Ran 1 of 1 steps." : "Stopped early.", sequenceExecutionResult: { terminalReason: outcome === "successful" ? "complete" : "failure" } },
      }));
  };
  const row = async (actionId: string) => (await pool.query(
    `SELECT a.approval_status, a.command_status, a.blocked_reason, a.finished_at IS NOT NULL AS finished, a.command,
            a.continues_action_id, a.move_grounds, a.move_intended_result, l.id AS loop_id, l.used, l.budget, l.approval AS loop_approval,
            l.end_reason, l.ended_at IS NOT NULL AS loop_ended
     FROM app.action_record a LEFT JOIN app.movement_loop l ON l.id = a.movement_loop_id WHERE a.id = $1`, [actionId])).rows[0];
  const openLoops = async () => (await pool.query("SELECT * FROM app.movement_loop WHERE provider_id = $1 AND ended_at IS NULL", [ids.body])).rows;
  const reset = async () => {
    await pool.query("UPDATE app.action_record SET approval_status = CASE WHEN approval_status = 'pending' THEN 'expired' ELSE approval_status END, finished_at = coalesce(finished_at, now()) WHERE provider_id = $1", [ids.body]);
    await pool.query("UPDATE app.movement_loop SET ended_at = coalesce(ended_at, now()), end_reason = coalesce(end_reason, 'stopped') WHERE provider_id = $1", [ids.body]);
    await setDirector({});
  };

  it("lets the character agent read its own Mate's movement readiness and return status, which the tables hide from it", async () => {
    // The tables are the members' and the board's to read: the character agent finds no row there.
    const direct = await runner.run(asAgent, async (repositories) => repositories.movementCapability.state(seed.environment, ids.body));
    expect(direct?.config ?? null).toBeNull();
    // Through the Mate's own functions it sees what the board reported.
    const inputs = await runner.run(asAgent, (repositories) => repositories.movementCapability.proposalInputs(seed.environment, ids.mate));
    expect(inputs).toMatchObject({ readiness: "available", enabledApplied: true });
    expect(await runner.run(asAgent, (repositories) => repositories.returnPolicy.mateReturnStatus(seed.environment, ids.mate))).toBeNull();
  });

  it("links sequences into one loop and records the grounds and intended result", async () => {
    await reset();
    await live();
    const first = await propose();
    await run(first);
    const second = await propose();
    const a = await row(first);
    const b = await row(second);
    // A World that doesn't say gets 20 moves (migration 083; was 10).
    expect(a).toMatchObject({ used: 2, budget: 20, continues_action_id: null, move_intended_result: "See the stool." });
    expect(a.move_grounds).toEqual([{ id: mateMessage, label: "the request" }]);
    expect(b.loop_id).toBe(a.loop_id);
    expect(b.continues_action_id).toBe(first);
    expect(b.command).toMatchObject({ loop: { id: a.loop_id, sequence: 2, budget: 20, continuesActionId: first } });
    // One open loop per Body, even for a writer that skips the function.
    await expect(pool.query(`
      INSERT INTO app.movement_loop (organization_id, environment_id, provider_id, mate_id, budget, approval)
      VALUES ($1, $2, $3, $4, 10, 'per_sequence')
    `, [seed.organization, seed.environment, ids.body, ids.mate])).rejects.toMatchObject({ code: "23505" });
    await reset();
  });

  it("refuses a sequence past the World's Move_Budget, and keeps the budget in range", async () => {
    await reset();
    await live({ moveBudget: 2 });
    await run(await propose());
    await run(await propose());
    await expect(propose()).rejects.toMatchObject({ code: "not_allowed", message: expect.stringContaining("limit of 2") });
    expect((await openLoops())[0]).toMatchObject({ used: 2, budget: 2 });
    await expect(setDirector({ moveBudget: 51 })).rejects.toMatchObject({ code: "23514" });
    await setDirector({ moveBudget: 50 });
    await expect(setDirector({ moveBudget: 0 })).rejects.toMatchObject({ code: "23514" });
    await expect(setDirector({ moveBudget: 2.5 })).rejects.toMatchObject({ code: "23514" });
    await reset();
  });

  it("lets a Loop_Request approve its own loop's continuations and nothing else", async () => {
    await reset();
    const request = await memberMessage();
    const first = await propose(request);
    expect(await row(first)).toMatchObject({ approval_status: "approved", loop_approval: "loop_request" });
    await run(first);
    const second = await propose();
    expect(await row(second)).toMatchObject({ approval_status: "approved" });
    await run(second);
    // The loop ends; the same request does not start another, and an unasked one waits for a person.
    await runner.run(asAgent, (repositories) => repositories.deviceActions.closeLoop(seed.environment, ids.body, "ended_by_mate"));
    expect(await openLoops()).toHaveLength(0);
    const unasked = await propose(request);
    expect(await row(unasked)).toMatchObject({ approval_status: "pending", loop_approval: "per_sequence" });
    await reset();
  });

  it("runs a continuation without a person in a Live World, inside its hours", async () => {
    await reset();
    await live();
    const first = await propose();
    expect(await row(first)).toMatchObject({ approval_status: "approved", loop_approval: "live_world" });
    await run(first);
    expect(await row(await propose())).toMatchObject({ approval_status: "approved" });
    await reset();
  });

  it("waits for a person for each sequence otherwise, and refuses an unasked loop outside hours or while busy", async () => {
    await reset();
    await setDirector({ scenario: "Rounds.", mode: "setup" });
    const first = await propose();
    expect(await row(first)).toMatchObject({ approval_status: "pending", loop_approval: "per_sequence" });
    await expect(propose()).rejects.toMatchObject({ code: "busy" });
    await decide(first);
    await run(first);
    const second = await propose();
    expect(await row(second)).toMatchObject({ approval_status: "pending" });
    await reset();
    await live({ hours: { from: "00:00", to: "00:01" } });
    // Outside the hours a Live World asks too; the only open action is not replaced either.
    const outside = await propose();
    expect(await row(outside)).toMatchObject({ approval_status: "pending", loop_approval: "per_sequence" });
    await reset();
  });

  it("starts a new loop when the last sequence did not complete or the Body has waited too long", async () => {
    await reset();
    await live();
    const failed = await propose();
    await run(failed, "failed");
    const next = await propose();
    expect(await row(failed)).toMatchObject({ loop_ended: true, end_reason: "not_completed" });
    expect(await row(next)).toMatchObject({ used: 1, continues_action_id: null });
    await run(next);
    await pool.query("UPDATE app.action_record SET finished_at = now() - interval '400 seconds' WHERE id = $1", [next]);
    const late = await propose();
    expect(await row(next)).toMatchObject({ loop_ended: true, end_reason: "idle_timeout" });
    expect(await row(late)).toMatchObject({ used: 1, continues_action_id: null });
    await reset();
  });

  it("keeps the loop open for a photo between moves and after a guard stop, and ends it when the Mate goes home", async () => {
    await reset();
    await live();
    for (const name of ["local.action.find", "local.action.dock"]) {
      await pool.query(`
        INSERT INTO app.provider_capability (organization_id, environment_id, provider_id, name, kind, status)
        VALUES ($1, $2, $3, $4, 'physical_action', 'available')
        ON CONFLICT (organization_id, environment_id, provider_id, name) DO UPDATE SET status = 'available', owner_enabled = true, removed_at = NULL
      `, [seed.organization, seed.environment, ids.body, name]);
    }
    const proposeOther = (name: string) => runner.run(asAgent, (repositories) =>
      repositories.deviceActions.propose(seed.environment, ids.mate, name, {}, "Between moves.", mateMessage, null));
    const first = await propose();
    await run(first);
    // Another action between moves fits inside the loop and leaves it as it is.
    const other = await proposeOther("local.action.find");
    expect(await row(other)).toMatchObject({ loop_id: null });
    expect(await openLoops()).toHaveLength(1);
    await pool.query("UPDATE app.action_record SET finished_at = now(), command_status = 'sent' WHERE id = $1", [other]);
    // The next move continues the loop from the last move, not from the other action.
    const second = await propose();
    expect(await row(second)).toMatchObject({ used: 2, continues_action_id: first });
    // A move a guard stopped leaves the loop open too: the Mate chooses the next move from where it stopped.
    const claimed = await runner.run(asBoard(board, "action_claim"), (repositories) => repositories.deviceActions.claimNext());
    await runner.run(asBoard(board, "action_result"), (repositories) => repositories.deviceActions.finish(second, claimed!.claimId, {
      sent: "sent", outcome: "inconclusive", response: { summary: "Stopped by a sensor.", sequenceExecutionResult: { terminalReason: "guard_stop" } },
    }));
    const third = await propose();
    expect(await row(third)).toMatchObject({ used: 3, continues_action_id: second, loop_ended: false });
    await run(third);
    // Going home ends the loop.
    const home = await proposeOther("local.action.dock");
    expect(await row(home)).toMatchObject({ approval_status: "approved" });
    expect(await openLoops()).toHaveLength(0);
    expect(await row(third)).toMatchObject({ loop_ended: true, end_reason: "ended_by_mate" });
    await pool.query("UPDATE app.action_record SET finished_at = now() WHERE id = $1", [home]);
    await reset();
  });

  it("ends the loop and declines its waiting continuation when a member stops it", async () => {
    await reset();
    await setDirector({ scenario: "Rounds.", mode: "setup" });
    const first = await propose();
    await decide(first);
    await run(first);
    const waiting = await propose();
    await expect(runner.run(asOwner("action_approval", "observer"), (repositories) =>
      repositories.deviceActions.stopLoop(seed.environment, ids.body))).rejects.toThrow();
    expect(await runner.run(asOwner("action_approval"), (repositories) => repositories.deviceActions.stopLoop(seed.environment, ids.body))).toBe(true);
    expect(await row(waiting)).toMatchObject({ finished: true, approval_status: "rejected", blocked_reason: "the loop was stopped", loop_ended: true, end_reason: "stopped" });
    expect(await runner.run(asOwner("action_approval"), (repositories) => repositories.deviceActions.stopLoop(seed.environment, ids.body))).toBe(false);
    await reset();
  });

  it("lets the character agent stop a loop only for a member's recent message who may approve", async () => {
    await reset();
    await setDirector({ scenario: "Rounds.", mode: "setup" });
    const first = await propose();
    await decide(first);
    await run(first);
    const waiting = await propose();
    const stop = (askedIn: string | null) =>
      runner.run(asAgent, (repositories) => repositories.deviceActions.stopLoop(seed.environment, ids.body, askedIn));
    await expect(stop(null)).rejects.toMatchObject({ code: "not_allowed" });
    await expect(stop(mateMessage)).rejects.toMatchObject({ code: "not_allowed" });
    expect(await stop(await memberMessage())).toBe(true);
    expect(await row(waiting)).toMatchObject({ finished: true, blocked_reason: "the loop was stopped", end_reason: "stopped" });
    await reset();
  });

  it("lets a Mate end its own loop with a zero-step action that needs nobody", async () => {
    await reset();
    await setDirector({ scenario: "Rounds.", mode: "setup" });
    await expect(runner.run(asAgent, (repositories) => repositories.deviceActions.endLoop(seed.environment, ids.mate, "Found it.", mateMessage)))
      .rejects.toMatchObject({ code: "invalid_input" });
    const first = await propose();
    await decide(first);
    await run(first);
    const ending = await runner.run(asAgent, (repositories) => repositories.deviceActions.endLoop(seed.environment, ids.mate, "Found it.", mateMessage));
    expect(await row(ending)).toMatchObject({ approval_status: "approved", command: { action: "end-movement-loop" }, loop_ended: true, end_reason: "ended_by_mate" });
    await reset();
  });

  it("links a Look_Again to its sequence, and lets runtime roles read loops but never write them", async () => {
    await reset();
    await live();
    const first = await propose();
    await run(first);
    const obs = await pool.query<{ id: string }>(`
      INSERT INTO app.observation (organization_id, environment_id, provider_id, provider_kind, source_identity, source_time_status,
                                   observation_type, fact, idempotency_key)
      VALUES ($1, $2, $3, 'installed_device', 'Loop test body', 'unavailable', 'local.telemetry.look-again', '{}'::jsonb, $4) RETURNING id
    `, [seed.organization, seed.environment, ids.body, `${MARK} ${randomUUID()}`]);
    await runner.run(asAgent, (repositories) => repositories.deviceActions.linkLookAgain(first, obs.rows[0]!.id));
    expect((await pool.query("SELECT look_again_observation_id FROM app.action_record WHERE id = $1", [first])).rows[0].look_again_observation_id).toBe(obs.rows[0]!.id);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL ROLE dead_reckoning_runtime");
      await client.query(`SELECT set_config('app.principal_id', $1, true), set_config('app.principal_type', 'background_agent', true),
        set_config('app.organization_id', $2, true), set_config('app.environment_ids', $3, true), set_config('app.operation', 'character_write', true)`,
      [seed.agent, seed.organization, JSON.stringify([seed.environment])]);
      expect((await client.query("SELECT count(*)::int AS n FROM app.movement_loop")).rows[0].n).toBeGreaterThan(0);
      await expect(client.query("UPDATE app.movement_loop SET used = 0")).rejects.toMatchObject({ code: "42501" });
    } finally {
      await client.query("ROLLBACK").catch(() => undefined);
      client.release();
    }
    await pool.query("UPDATE app.action_record SET look_again_observation_id = NULL WHERE provider_id = $1", [ids.body]);
    await pool.query("DELETE FROM app.observation WHERE idempotency_key LIKE $1", [`${MARK}%`]);
    await reset();
  });

  it("adds each sequence's proposal, result and Look_Again to the Case_History of the Investigation open when the loop began", async () => {
    await reset();
    await live();
    const look = async () => (await pool.query<{ id: string }>(`
      INSERT INTO app.observation (organization_id, environment_id, provider_id, provider_kind, source_identity, source_time_status,
                                   observation_type, fact, idempotency_key)
      VALUES ($1, $2, $3, 'installed_device', 'Loop test body', 'unavailable', 'local.telemetry.look-again', '{}'::jsonb, $4) RETURNING id
    `, [seed.organization, seed.environment, ids.body, `${MARK} ${randomUUID()}`])).rows[0]!.id;
    const initiating = await look();
    await pool.query(`
      INSERT INTO app.investigation (id, organization_id, environment_id, question, initiating_observation_id, case_history)
      VALUES ($1, $2, $3, 'Where is the stool?', $4, $5::jsonb)
    `, [ids.investigation, seed.organization, seed.environment, initiating, JSON.stringify({
      schemaVersion: 1, id: randomUUID(), investigationId: ids.investigation, status: "open", initiatingObservationId: initiating,
      participantMateIds: [ids.mate], evidenceItemIds: [initiating], decisions: [], memoryDecisions: [], continuityEffects: [],
      preservedStateReasons: [], unresolvedQuestions: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    })]);
    await pool.query(`
      INSERT INTO app.processing_checkpoint (investigation_id, organization_id, environment_id, version, current_step, pending_work)
      VALUES ($1, $2, $3, 1, 'gather_evidence', '{"kind":"gather_evidence","effectId":"e1","expectedVersion":1}'::jsonb)
    `, [ids.investigation, seed.organization, seed.environment]);
    const first = await propose();
    await run(first);
    const lookAgain = await look();
    await runner.run(asAgent, (repositories) => repositories.deviceActions.linkLookAgain(first, lookAgain));
    const stored = (await pool.query(`
      SELECT i.case_history, i.version, c.version AS checkpoint_version, c.pending_work->>'expectedVersion' AS expected
      FROM app.investigation i JOIN app.processing_checkpoint c ON c.investigation_id = i.id WHERE i.id = $1`, [ids.investigation])).rows[0];
    expect(stored.case_history.decisions).toEqual([
      expect.objectContaining({ kind: "movement_proposal", actionId: first, sequence: 1, intendedResult: "See the stool.", grounds: [{ id: mateMessage, label: "the request" }] }),
      expect.objectContaining({ kind: "movement_result", actionId: first, terminalReason: "complete", lookAgainObservationId: lookAgain }),
    ]);
    expect(stored.case_history.evidenceItemIds).toEqual([initiating, lookAgain]);
    // The Investigation and its checkpoint moved on together, so a step that read the old version is refused.
    expect([stored.version, stored.checkpoint_version, stored.expected]).toEqual([3, 3, "3"]);
    // A loop that began with no Investigation open adds to none.
    await reset();
    await pool.query("UPDATE app.investigation SET status = 'incomplete', ended_at = now() WHERE id = $1", [ids.investigation]);
    await pool.query("UPDATE app.processing_checkpoint SET outcome_state = 'incomplete', current_step = 'incomplete', pending_work = '[]'::jsonb WHERE investigation_id = $1", [ids.investigation]);
    await live();
    await run(await propose());
    expect((await pool.query("SELECT jsonb_array_length(case_history->'decisions') AS n FROM app.investigation WHERE id = $1", [ids.investigation])).rows[0].n).toBe(2);
    await pool.query("UPDATE app.action_record SET look_again_observation_id = NULL WHERE provider_id = $1", [ids.body]);
    await reset();
  });

  it("saves the World's Move_Budget with its other settings, keeps it when they are saved without one, and refuses one out of range", async () => {
    await reset();
    const save = (moveBudget?: number) => runner.run(asOwner("tenant_admin"), (repositories) => repositories.worldSetup.setDirector(seed.environment, {
      scenario: "Rounds.", heartbeatMinutes: null, mode: "setup", hours: null, ...(moveBudget === undefined ? {} : { moveBudget }),
    }));
    const stored = async () => (await pool.query("SELECT director->>'moveBudget' AS budget FROM app.environment WHERE id = $1", [seed.environment])).rows[0].budget;
    await save(6);
    expect(await stored()).toBe("6");
    await save();
    expect(await stored()).toBe("6");
    for (const bad of [0, 51, 2.5]) await expect(save(bad)).rejects.toMatchObject({ code: "invalid_input" });
    expect(await stored()).toBe("6");
    await reset();
  });

  it("ends the open loop when the board reports its Body returning or back, and only then", async () => {
    await reset();
    await live();
    const report = (returnState: string) => pool.connect().then(async (client) => {
      try {
        await client.query("BEGIN");
        await client.query("SET LOCAL ROLE dead_reckoning_runtime");
        await client.query(`SELECT set_config('app.principal_id', $1, true), set_config('app.principal_type', 'environment_gateway', true),
          set_config('app.organization_id', $2, true), set_config('app.environment_ids', $3, true), set_config('app.operation', 'controller_report', true)`,
        [board, seed.organization, JSON.stringify([seed.environment])]);
        const result = await client.query<{ closed: boolean }>("SELECT app.close_returned_movement_loop($1) AS closed", [returnState]);
        await client.query("COMMIT");
        return result.rows[0]!.closed;
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    });
    const first = await propose();
    // A sequence still waiting or running keeps its loop.
    expect(await report("returned")).toBe(false);
    await run(first);
    expect(await report("moving")).toBe(false);
    expect(await openLoops()).toHaveLength(1);
    expect(await report("returned")).toBe(true);
    expect(await row(first)).toMatchObject({ loop_ended: true, end_reason: "returned" });
    // The next move starts a new loop, from Home.
    expect(await row(await propose())).toMatchObject({ used: 1, continues_action_id: null });
    await reset();
  });

  it("Feature: mates-choose-to-move, Property 3: A loop never exceeds its budget or overlaps another", async () => {
    const operation = fc.constantFrom("propose", "complete", "stop", "end", "late");
    await fc.assert(fc.asyncProperty(fc.integer({ min: 1, max: 4 }), fc.array(operation, { minLength: 1, maxLength: 9 }), async (budget, operations) => {
      await reset();
      await live({ moveBudget: budget });
      let open: string | null = null;
      for (const step of operations) {
        if (step === "propose") {
          open = await propose().catch((error: unknown) => {
            if (error instanceof DeviceActionError) return open;
            throw error;
          });
        } else if (step === "complete" && open !== null) {
          const state = await row(open);
          if (!state.finished) await run(open);
          open = null;
        } else if (step === "stop") {
          await runner.run(asOwner("action_approval"), (repositories) => repositories.deviceActions.stopLoop(seed.environment, ids.body));
          open = null;
        } else if (step === "end" && open === null) {
          await runner.run(asAgent, (repositories) => repositories.deviceActions.endLoop(seed.environment, ids.mate, "Done.", mateMessage)).catch((error: unknown) => {
            if (!(error instanceof DeviceActionError)) throw error;
          });
        } else if (step === "late") {
          await pool.query("UPDATE app.action_record SET finished_at = now() - interval '200 seconds' WHERE provider_id = $1 AND finished_at IS NOT NULL AND finished_at > now() - interval '100 seconds'", [ids.body]);
        }
        expect((await openLoops()).length).toBeLessThanOrEqual(1);
        const openActions = await pool.query("SELECT count(*)::int AS n FROM app.action_record WHERE provider_id = $1 AND finished_at IS NULL AND approval_status IN ('pending', 'approved')", [ids.body]);
        expect(openActions.rows[0].n).toBeLessThanOrEqual(1);
        const over = await pool.query(`
          SELECT l.id FROM app.movement_loop l
          WHERE l.provider_id = $1 AND (l.used > l.budget
            OR (SELECT count(*) FROM app.action_record a WHERE a.movement_loop_id = l.id AND a.command->>'action' = 'bounded-movement-sequence') > l.budget)
        `, [ids.body]);
        expect(over.rows).toEqual([]);
      }
    }), { numRuns: 100 });
    await reset();
  }, 300_000);

  it("Feature: mates-choose-to-move, Property 4: A Loop_Request approves exactly its own loop", async () => {
    type Step = Readonly<{ kind: "propose"; asked: boolean; live: boolean } | { kind: "complete" } | { kind: "close" }>;
    const step = fc.oneof<Step[]>(
      fc.record({ kind: fc.constant("propose" as const), asked: fc.boolean(), live: fc.boolean() }),
      fc.constant<Step>({ kind: "complete" }),
      fc.constant<Step>({ kind: "close" }),
    );
    await fc.assert(fc.asyncProperty(fc.array(step, { minLength: 1, maxLength: 9 }), async (steps) => {
      await reset();
      let open: string | null = null;
      let loopApproval: "loop_request" | "live_world" | "per_sequence" | null = null;
      for (const next of steps) {
        if (next.kind === "propose") {
          if (next.live) await live(); else await setDirector({ scenario: "Rounds.", mode: "setup" });
          const asked = next.asked ? await memberMessage() : null;
          let id: string;
          try {
            id = await propose(asked);
          } catch (error) {
            expect(error).toBeInstanceOf(DeviceActionError);
            expect(open).not.toBeNull();
            continue;
          }
          expect(open).toBeNull();
          // A loop started by a Loop_Request or in a live World covers its own next moves (migration 083).
          const covered = loopApproval === "loop_request" || loopApproval === "live_world";
          const expected = covered || next.asked || next.live ? "approved" : "pending";
          expect((await row(id)).approval_status).toBe(expected);
          if (loopApproval === null) loopApproval = next.asked ? "loop_request" : next.live ? "live_world" : "per_sequence";
          expect((await row(id)).loop_approval).toBe(loopApproval);
          open = id;
        } else if (next.kind === "complete" && open !== null) {
          if ((await row(open)).approval_status === "pending") await decide(open);
          await run(open);
          open = null;
        } else if (next.kind === "close") {
          if (open === null) {
            await runner.run(asAgent, (repositories) => repositories.deviceActions.closeLoop(seed.environment, ids.body, "ended_by_mate"));
            loopApproval = null;
          }
        }
      }
    }), { numRuns: 100 });
    await reset();
  }, 300_000);
});

async function cleanup(pool: Pool): Promise<void> {
  const devices = [[ids.body]];
  await pool.query("UPDATE app.action_record SET look_again_observation_id = NULL WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.action_record WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.movement_loop WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.processing_checkpoint WHERE investigation_id = $1", [ids.investigation]);
  await pool.query("DELETE FROM app.investigation WHERE id = $1", [ids.investigation]);
  await pool.query("DELETE FROM app.observation WHERE idempotency_key LIKE $1", [`${MARK}%`]);
  await pool.query("DELETE FROM app.movement_validation WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.movement_capability_configuration WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.channel_message WHERE sender_mate_id = $1 OR body LIKE $2", [ids.mate, `${MARK}%`]);
  await pool.query("DELETE FROM app.embodiment WHERE mate_id = $1", [ids.mate]);
  await pool.query("DELETE FROM app.mate WHERE id = $1", [ids.mate]);
  const principals = await pool.query<{ service_principal_id: string }>(
    "SELECT service_principal_id FROM app.controller WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.controller WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.controller_pairing WHERE provider_id = ANY($1)", devices);
  const principalIds = [principals.rows.map((found) => found.service_principal_id)];
  await pool.query("DELETE FROM app.service_principal_environment WHERE service_principal_id = ANY($1)", principalIds);
  await pool.query("DELETE FROM app.service_principal WHERE id = ANY($1)", principalIds);
  await pool.query("DELETE FROM app.provider_capability WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.installed_device WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.provider WHERE id = ANY($1)", devices);
  await pool.query("UPDATE app.environment SET director = '{}'::jsonb WHERE id = $1", [seed.environment]);
}
