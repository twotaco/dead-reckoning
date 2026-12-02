import { createHash, randomBytes, randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool, type PoolClient } from "pg";

import { proposeBoundedMovement } from "@dead-reckoning/application";
import {
  ROOMBA_960_BOUNDED_MOVEMENT_POLICY as POLICY,
  resolveMovementSettings,
  type ResolvedMovementSettings,
} from "@dead-reckoning/domain";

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
  bodyA: "7e000000-0000-4000-8000-000000000001",
  bodyB: "7e000000-0000-4000-8000-000000000002",
  mateA: "7e000000-0000-4000-8000-000000000003",
  mateB: "7e000000-0000-4000-8000-000000000004",
  orgB: "7e000000-0000-4000-8000-000000000010",
  envB: "7e000000-0000-4000-8000-000000000011",
  userB: "7e000000-0000-4000-8000-000000000012",
});
const MOVE = "local.action.bounded-movement-sequence";
const RUN = "local.action.bounded-start-stop";
const KEY = "ab".repeat(32);

const sha = (value: string) => createHash("sha256").update(value).digest();
const asOwner = (operation: string, organizationRole: "administrator" | "operator" | "observer" = "administrator"): VerifiedPrincipalContext => ({
  principalId: seed.owner, principalType: "interactive_user", organizationRole,
  organizationId: seed.organization, environmentIds: [seed.environment], operation,
});
const asOwnerOfB: VerifiedPrincipalContext = {
  principalId: ids.userB, principalType: "interactive_user", organizationRole: "administrator",
  organizationId: ids.orgB, environmentIds: [ids.envB], operation: "tenant_admin",
};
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
const DEFAULTS: ResolvedMovementSettings = resolved.settings;
const WIDE = resolveMovementSettings(POLICY, { forwardDistance: { value: 1000, unit: "mm" } }, null);
if (!WIDE.accepted) throw new Error("wide settings must resolve");

const SEQUENCE = {
  steps: [
    { kind: "straight", direction: "forward", distance: { value: 300, unit: "mm" }, speed: { value: 100, unit: "mm/s" } },
    { kind: "turn", direction: "left", headingChange: { value: 90, unit: "degrees" }, speed: { value: 100, unit: "mm/s" } },
  ],
};

describeDatabase("PostgreSQL bounded movement (group 3)", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;
  const boards = new Map<string, string>();
  const messages = new Map<string, string>();

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 4 });
    runner = new PgTenantTransactionRunner(pool);
    await cleanup(pool);
    await pool.query("INSERT INTO app.organization (id, name) VALUES ($1, 'Movement Org B')", [ids.orgB]);
    await pool.query("INSERT INTO app.environment (id, organization_id, name) VALUES ($1, $2, 'Movement Env B')", [ids.envB, ids.orgB]);
    await pool.query("INSERT INTO app.app_user (id, auth_subject) VALUES ($1, 'movement-admin-b')", [ids.userB]);
    await pool.query("INSERT INTO app.membership (organization_id, user_id, role) VALUES ($1, $2, 'administrator')", [ids.orgB, ids.userB]);
    for (const [id, mate, name] of [[ids.bodyA, ids.mateA, "Movement body A"], [ids.bodyB, ids.mateB, "Movement body B"]] as const) {
      await pool.query(`
        INSERT INTO app.provider (id, organization_id, environment_id, kind, display_alias, status)
        VALUES ($1, $2, $3, 'installed_device', $4, 'inactive')
      `, [id, seed.organization, seed.environment, name]);
      await pool.query(`
        INSERT INTO app.installed_device (provider_id, organization_id, environment_id, device_model_id)
        VALUES ($1, $2, $3, (SELECT id FROM catalog.device_model WHERE slug = 'irobot-roomba-960'))
      `, [id, seed.organization, seed.environment]);
      await pool.query(`
        INSERT INTO app.provider_capability (organization_id, environment_id, provider_id, name, kind)
        VALUES ($1, $2, $3, $4, 'physical_action')
      `, [seed.organization, seed.environment, id, RUN]);
      await pool.query(`
        INSERT INTO app.mate (id, organization_id, environment_id, display_name, profile, continuity)
        VALUES ($1, $2, $3, $4, '{}'::jsonb, '{}'::jsonb)
      `, [mate, seed.organization, seed.environment, `${name} Mate`]);
      await pool.query("INSERT INTO app.embodiment (organization_id, environment_id, mate_id, provider_id) VALUES ($1, $2, $3, $4)",
        [seed.organization, seed.environment, mate, id]);
      boards.set(id, await pairBoard(id));
      const message = await runner.run(asAgent, (repositories) => repositories.channel.post({
        environmentId: seed.environment, senderKind: "mate", senderMateId: mate, senderLabel: `${name} Mate`,
        addresseeMateIds: [], wakeReason: "heartbeat", body: "A short move.", observationIds: [], mediaIds: [],
      }));
      messages.set(mate, message.id);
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
    const found = await pool.query<{ principal_id: string }>("SELECT principal_id FROM app.resolve_controller($1)", [sha(token)]);
    return found.rows[0]!.principal_id;
  }

  const request = (providerId: string, enabled: boolean, requestId: string, settings: ResolvedMovementSettings = DEFAULTS) =>
    runner.run(asOwner("tenant_admin"), (repositories) => repositories.movementCapability.requestChange({
      environmentId: seed.environment, providerId, requestId, enabled, selected: {}, resolved: settings,
    }));
  const report = (providerId: string, appliedRevision: number, over: { readiness?: "available" | "unavailable" | "validation_required"; result?: "passed" | "failed"; driver?: string } = {}) =>
    runner.run(asBoard(boards.get(providerId)!, "controller_report"), (repositories) => repositories.movementCapability.reportStatus({
      appliedRevision, registryRevision: POLICY.registryRevision, driverRevision: over.driver ?? "driver-v1", validationKey: KEY,
      compatibleReturnCapabilityId: "return-v1", readiness: over.readiness ?? "available", status: {},
      validation: { semanticKey: KEY, result: over.result ?? "passed", checks: [], limitations: null, validatedAt: new Date().toISOString() },
    }));
  const state = (providerId: string) =>
    runner.run(asOwner("tenant_read"), (repositories) => repositories.movementCapability.state(seed.environment, providerId));
  const capabilityStatus = async (providerId: string) => (await pool.query<{ status: string }>(
    "SELECT status FROM app.provider_capability WHERE provider_id = $1 AND name = $2 AND removed_at IS NULL", [providerId, MOVE])).rows[0]?.status;
  const exposed = async (providerId: string) => (await pool.query(
    "SELECT 1 FROM app.provider_capability WHERE provider_id = $1 AND name = $2 AND removed_at IS NULL", [providerId, MOVE])).rowCount === 1;
  const propose = (mateId: string, sequence: unknown = SEQUENCE, askedIn: string | null = null) =>
    runner.run(asAgent, (repositories) => proposeBoundedMovement({
      proposalInputs: (environmentId, id) => repositories.movementCapability.proposalInputs(environmentId, id),
      store: (record) => repositories.deviceActions.proposeBoundedMovement(record),
    }, () => POLICY, {
      environmentId: seed.environment, mateId, reason: "A short move.", channelMessageId: messages.get(mateId)!,
      askedIn, sequence, newId: randomUUID,
    }));
  const claim = (providerId: string) =>
    runner.run(asBoard(boards.get(providerId)!, "action_claim"), (repositories) => repositories.deviceActions.claimNext());
  const actionRows = async (providerId: string) =>
    (await pool.query("SELECT count(*)::int AS n FROM app.action_record WHERE provider_id = $1 AND capability_id IN (SELECT id FROM app.provider_capability WHERE name = $2)",
      [providerId, MOVE])).rows[0].n as number;
  const finish = (providerId: string, actionId: string, claimId: string) =>
    runner.run(asBoard(boards.get(providerId)!, "action_result"), (repositories) =>
      repositories.deviceActions.finish(actionId, claimId, { sent: "sent", outcome: "inconclusive", response: {} }));
  const stored = async (actionId: string) => (await pool.query(
    "SELECT approved_command_json, approved_command_sha256, action_bounds_id, approval_status, command FROM app.action_record WHERE id = $1", [actionId])).rows[0];
  const clearOpen = () => pool.query("UPDATE app.action_record SET approval_status = 'expired', finished_at = now() WHERE provider_id = ANY($1) AND finished_at IS NULL",
    [[ids.bodyA, ids.bodyB]]);

  it("shows the capability only after a matching durable application, and hides it at once on disable or lost readiness", async () => {
    expect(await exposed(ids.bodyA)).toBe(false);
    expect(await state(ids.bodyA)).toMatchObject({ config: null });
    // Not enabled yet: the Mate cannot propose and nothing is stored.
    expect(await propose(ids.mateA)).toMatchObject({ eligibleForApproval: false, blockedCode: "capability_not_ready" });

    expect(await request(ids.bodyA, true, "r1")).toBe(1);
    // The owner asked; the board has not applied it, so nothing is exposed.
    expect(await exposed(ids.bodyA)).toBe(false);
    expect(await propose(ids.mateA)).toMatchObject({ blockedCode: "capability_not_ready" });
    // A stale revision never applies.
    await expect(report(ids.bodyA, 2)).rejects.toMatchObject({ code: "invalid_input" });
    await report(ids.bodyA, 0);
    expect(await exposed(ids.bodyA)).toBe(false);
    expect((await state(ids.bodyA))!.config).toMatchObject({ appliedRevision: 0, enabledApplied: false, activeSettings: null });

    await report(ids.bodyA, 1);
    expect(await exposed(ids.bodyA)).toBe(true);
    // Its passed Movement Validation is its test: exposed, it is tested, not "unverified".
    expect(await capabilityStatus(ids.bodyA)).toBe("available");
    // A try that failed is kept: the validation only promotes an action nobody has tried.
    await pool.query("UPDATE app.provider_capability SET status = 'unavailable' WHERE provider_id = $1 AND name = $2", [ids.bodyA, MOVE]);
    await report(ids.bodyA, 1);
    expect(await capabilityStatus(ids.bodyA)).toBe("unavailable");
    await pool.query("UPDATE app.provider_capability SET status = 'unverified' WHERE provider_id = $1 AND name = $2", [ids.bodyA, MOVE]);
    await report(ids.bodyA, 1);
    expect(await capabilityStatus(ids.bodyA)).toBe("available");
    expect((await state(ids.bodyA))!.config).toMatchObject({ appliedRevision: 1, enabledApplied: true, validationResult: "passed", readiness: "available" });
    // The same request repeated changes nothing.
    expect(await request(ids.bodyA, true, "r1")).toBe(1);

    // Disabling hides it before the board hears of it.
    expect(await request(ids.bodyA, false, "r2")).toBe(2);
    expect(await exposed(ids.bodyA)).toBe(false);
    expect(await propose(ids.mateA)).toMatchObject({ blockedCode: "capability_not_ready" });
    // Enabling again waits for the board to apply revision 3.
    expect(await request(ids.bodyA, true, "r3")).toBe(3);
    expect(await exposed(ids.bodyA)).toBe(false);
    await report(ids.bodyA, 2);
    expect(await exposed(ids.bodyA)).toBe(false);
    await report(ids.bodyA, 3);
    expect(await exposed(ids.bodyA)).toBe(true);

    // Lost readiness, a failed validation, and a validation for a different key each hide it.
    await report(ids.bodyA, 3, { readiness: "unavailable" });
    expect(await exposed(ids.bodyA)).toBe(false);
    await report(ids.bodyA, 3, { result: "failed" });
    expect(await exposed(ids.bodyA)).toBe(false);
    await report(ids.bodyA, 3);
    expect(await exposed(ids.bodyA)).toBe(true);
    // Another Body was never set up.
    expect(await exposed(ids.bodyB)).toBe(false);
  });

  it("keeps the last accepted settings when a change fails or is refused", async () => {
    const before = (await state(ids.bodyA))!.config!;
    // A failure after the write rolls the whole change back.
    await expect(runner.run(asOwner("tenant_admin"), async (repositories) => {
      await repositories.movementCapability.requestChange({
        environmentId: seed.environment, providerId: ids.bodyA, requestId: "r-fail", enabled: false, selected: {}, resolved: WIDE.settings,
      });
      throw new Error("the write failed");
    })).rejects.toThrow("the write failed");
    expect((await state(ids.bodyA))!.config).toEqual(before);
    // A malformed request is refused by the database and changes nothing.
    await expect(runner.run(asOwner("tenant_admin"), (repositories) => repositories.movementCapability.requestChange({
      environmentId: seed.environment, providerId: ids.bodyA, requestId: "", enabled: true, selected: {}, resolved: DEFAULTS,
    }))).rejects.toMatchObject({ code: "invalid_input" });
    expect((await state(ids.bodyA))!.config).toEqual(before);
  });

  it("refuses the wrong role, another World, another tenant and another Body", async () => {
    // Only an administrator under the setup operation.
    for (const role of ["operator", "observer"] as const) {
      await expect(runner.run(asOwner("tenant_admin", role), (repositories) => repositories.movementCapability.requestChange({
        environmentId: seed.environment, providerId: ids.bodyA, requestId: `role-${role}`, enabled: true, selected: {}, resolved: DEFAULTS,
      }))).rejects.toThrow();
    }
    await expect(runner.run(asOwner("tenant_read"), (repositories) => repositories.movementCapability.requestChange({
      environmentId: seed.environment, providerId: ids.bodyA, requestId: "wrong-operation", enabled: true, selected: {}, resolved: DEFAULTS,
    }))).rejects.toThrow();
    // Another tenant's owner can neither change nor read this World's Body.
    await expect(runner.run(asOwnerOfB, (repositories) => repositories.movementCapability.requestChange({
      environmentId: seed.environment, providerId: ids.bodyA, requestId: "tenant-b", enabled: false, selected: {}, resolved: DEFAULTS,
    }))).rejects.toMatchObject({ code: "not_allowed" });
    await expect(runner.run(asOwnerOfB, (repositories) =>
      repositories.movementCapability.state(seed.environment, ids.bodyA))).rejects.toMatchObject({ code: "not_allowed" });
    expect(await runner.run(asOwnerOfB, (repositories) => repositories.movementCapability.state(ids.envB, ids.bodyA))).toBeNull();
    const seen = await runtimeSelect(pool, asOwnerOfB, "SELECT count(*)::int AS n FROM app.movement_capability_configuration");
    expect(seen).toBe(0);
    expect(await runtimeSelect(pool, asOwnerOfB, "SELECT count(*)::int AS n FROM app.movement_validation")).toBe(0);

    // A board sees and reports only its own Body, and only under the report operation.
    await request(ids.bodyB, true, "b1");
    expect(await runtimeSelect(pool, asBoard(boards.get(ids.bodyA)!, "controller_report"), "SELECT count(*)::int AS n FROM app.movement_capability_configuration")).toBe(1);
    const own = (providerId: string) => runner.run(asBoard(boards.get(providerId)!, "controller_report"),
      (repositories) => repositories.movementCapability.controllerState());
    expect(await own(ids.bodyA)).toMatchObject({ providerId: ids.bodyA });
    expect(await own(ids.bodyB)).toMatchObject({ providerId: ids.bodyB });
    await expect(runner.run(asBoard(boards.get(ids.bodyA)!, "observation_ingest"), (repositories) =>
      repositories.movementCapability.reportStatus({
        appliedRevision: 1, registryRevision: POLICY.registryRevision, driverRevision: "d", validationKey: KEY,
        compatibleReturnCapabilityId: "r", readiness: "available", status: {}, validation: null,
      }))).rejects.toThrow();
    // A's board reporting leaves B's row as it was.
    const beforeB = (await state(ids.bodyB))!.config;
    await report(ids.bodyA, 3);
    expect((await state(ids.bodyB))!.config).toEqual(beforeB);
    // A member, not a board, cannot report.
    await expect(runner.run(asOwner("controller_report"), (repositories) => repositories.movementCapability.reportStatus({
      appliedRevision: 1, registryRevision: POLICY.registryRevision, driverRevision: "d", validationKey: KEY,
      compatibleReturnCapabilityId: "r", readiness: "available", status: {}, validation: null,
    }))).rejects.toThrow();

    // A Mate proposes only for its own Body, even when another Body is ready.
    await report(ids.bodyB, 1);
    expect(await exposed(ids.bodyB)).toBe(true);
    const mateB = await runner.run(asAgent, (repositories) => repositories.movementCapability.proposalInputs(seed.environment, ids.mateB));
    expect(mateB).toMatchObject({ providerId: ids.bodyB });
    const outcome = await propose(ids.mateA);
    if (!("stored" in outcome)) throw new Error("Mate A is ready and must be able to propose");
    expect((await pool.query("SELECT provider_id, mate_id FROM app.action_record WHERE id = $1", [outcome.actionId])).rows[0])
      .toEqual({ provider_id: ids.bodyA, mate_id: ids.mateA });
    // A command built for Body A cannot be stored for Mate B's Body.
    const row = await stored(outcome.actionId);
    await expect(runner.run(asAgent, (repositories) => repositories.deviceActions.proposeBoundedMovement({
      environmentId: seed.environment, mateId: ids.mateB, reason: "x", channelMessageId: messages.get(ids.mateB)!,
      proposalId: outcome.actionId, actionBoundsId: row.action_bounds_id,
      approvedCommandJson: row.approved_command_json, approvedCommandSha256: row.approved_command_sha256,
    }))).rejects.toMatchObject({ code: "invalid_input" });
    // A digest that does not match the bytes is refused.
    await expect(runner.run(asAgent, (repositories) => repositories.deviceActions.proposeBoundedMovement({
      environmentId: seed.environment, mateId: ids.mateA, reason: "x", channelMessageId: messages.get(ids.mateA)!,
      proposalId: outcome.actionId, actionBoundsId: row.action_bounds_id,
      approvedCommandJson: row.approved_command_json, approvedCommandSha256: "0".repeat(64),
    }))).rejects.toMatchObject({ code: "invalid_input" });
    // Only the character agent proposes.
    await expect(runner.run(asBoard(boards.get(ids.bodyA)!, "character_write"), (repositories) => repositories.deviceActions.proposeBoundedMovement({
      environmentId: seed.environment, mateId: ids.mateA, reason: "x", channelMessageId: messages.get(ids.mateA)!,
      proposalId: outcome.actionId, actionBoundsId: row.action_bounds_id,
      approvedCommandJson: row.approved_command_json, approvedCommandSha256: row.approved_command_sha256,
    }))).rejects.toThrow();
    await clearOpen();
  });

  it("creates an approval-eligible record only for an eligible proposal", async () => {
    await clearOpen();
    const before = await actionRows(ids.bodyA);
    const bad = [
      { steps: [] },
      { steps: [{ kind: "straight", direction: "sideways", distance: { value: 100, unit: "mm" }, speed: { value: 100, unit: "mm/s" } }] },
      { steps: [{ kind: "straight", direction: "forward", distance: { value: 100000, unit: "mm" }, speed: { value: 100, unit: "mm/s" } }] },
      { steps: SEQUENCE.steps, extra: true },
    ];
    for (const sequence of bad) {
      expect(await propose(ids.mateA, sequence)).toMatchObject({ eligibleForApproval: false, blockedCode: "invalid_sequence" });
    }
    expect(await actionRows(ids.bodyA)).toBe(before);
    // A readiness loss between proposals blocks the next one.
    await report(ids.bodyA, 3, { readiness: "unavailable" });
    expect(await propose(ids.mateA)).toMatchObject({ eligibleForApproval: false, blockedCode: "capability_not_ready" });
    expect(await actionRows(ids.bodyA)).toBe(before);
    await report(ids.bodyA, 3);
  });

  it("carries the stored bytes and digest unchanged through approval, claim and result retries, whatever the settings become", async () => {
    await clearOpen();
    const outcome = await propose(ids.mateA);
    if (!("stored" in outcome)) throw new Error("must be stored");
    const row = await stored(outcome.actionId);
    // Digest of exactly the stored bytes; the bytes are the command that was approved.
    expect(row.approved_command_sha256).toBe(createHash("sha256").update(Buffer.from(row.approved_command_json, "utf8")).digest("hex"));
    const command = JSON.parse(row.approved_command_json);
    expect(command).toMatchObject({ proposalId: outcome.actionId, actionBoundsId: row.action_bounds_id, bodyId: ids.bodyA, providerId: ids.bodyA, mateId: ids.mateA });
    expect(command.settings).toEqual(DEFAULTS);
    expect(row).toMatchObject({ approval_status: "pending", command: { action: "bounded-movement-sequence", sha256: row.approved_command_sha256 } });
    // Waiting for a person: not claimable, and nothing else may be open on this Body (one open action).
    expect(await claim(ids.bodyA)).toBeNull();
    await expect(propose(ids.mateA)).rejects.toMatchObject({ code: "busy" });

    // The existing approval path approves it.
    await runner.run(asOwner("action_approval"), (repositories) => repositories.deviceActions.decide(seed.environment, outcome.actionId, true));
    expect(await stored(outcome.actionId)).toMatchObject({ approved_command_json: row.approved_command_json, approved_command_sha256: row.approved_command_sha256 });

    const claimed = await claim(ids.bodyA);
    expect(claimed).toMatchObject({
      actionId: outcome.actionId, requestedBy: "mate", approvedCommandJson: row.approved_command_json,
      approvedCommandSha256: row.approved_command_sha256, command: { action: "bounded-movement-sequence" },
    });
    expect(JSON.parse(claimed!.approvedCommandJson!).settings).toEqual(DEFAULTS);
    // A retried claim gets nothing; the claimed action is still the same bytes.
    expect(await claim(ids.bodyA)).toBeNull();
    // The result is recorded once; a retry is refused and leaves the bytes alone.
    await finish(ids.bodyA, outcome.actionId, claimed!.claimId);
    await expect(finish(ids.bodyA, outcome.actionId, claimed!.claimId)).rejects.toMatchObject({ code: "not_found" });
    expect(await stored(outcome.actionId)).toMatchObject({
      approved_command_json: row.approved_command_json, approved_command_sha256: row.approved_command_sha256,
      action_bounds_id: row.action_bounds_id,
    });
    // The stored command cannot be rewritten at all.
    await expect(pool.query("UPDATE app.action_record SET approved_command_json = '{}' WHERE id = $1", [outcome.actionId]))
      .rejects.toMatchObject({ code: "42501" });
    await expect(pool.query("UPDATE app.action_record SET approved_command_sha256 = $2 WHERE id = $1", [outcome.actionId, "0".repeat(64)]))
      .rejects.toMatchObject({ code: "42501" });
    // Put the Body back to ready for later tests.
    await request(ids.bodyA, true, "back", DEFAULTS);
    await report(ids.bodyA, (await state(ids.bodyA))!.config!.ownerRequestRevision);
  });

  /** Makes Body A ready at its current revision, with the default settings enabled. */
  const makeReady = async (requestId: string) => {
    const revision = await request(ids.bodyA, true, requestId, DEFAULTS);
    await report(ids.bodyA, revision);
    return revision;
  };
  const proposeAndMaybeApprove = async (approve: boolean) => {
    await clearOpen();
    const outcome = await propose(ids.mateA);
    if (!("stored" in outcome)) throw new Error("must be stored");
    if (approve) await runner.run(asOwner("action_approval"), (repositories) => repositories.deviceActions.decide(seed.environment, outcome.actionId, true));
    return outcome.actionId;
  };
  const rowOf = async (id: string) => (await pool.query(
    "SELECT approval_status, command_status, blocked_reason, claim_id, finished_at IS NOT NULL AS finished, approved_command_json FROM app.action_record WHERE id = $1", [id])).rows[0];

  it("never claims a movement that was pending, or approved and unclaimed, when the owner disables movement", async () => {
    for (const approve of [false, true]) {
      await makeReady(`dis-ready-${approve}`);
      const actionId = await proposeAndMaybeApprove(approve);
      const bytes = (await rowOf(actionId)).approved_command_json;
      await request(ids.bodyA, false, `dis-off-${approve}`);
      expect(await rowOf(actionId)).toMatchObject({
        approval_status: "expired", command_status: "not_claimed", blocked_reason: "the owner changed movement settings", claim_id: null, finished: true,
      });
      expect(await claim(ids.bodyA)).toBeNull();
      // Turning it back on does not bring the old command back.
      await makeReady(`dis-on-${approve}`);
      expect(await claim(ids.bodyA)).toBeNull();
      expect(await rowOf(actionId)).toMatchObject({ claim_id: null, approved_command_json: bytes, approval_status: "expired" });
    }
  });

  it("does not send an old command after the settings change, and the board is not handed it even if only readiness moved", async () => {
    await makeReady("chg-ready");
    const actionId = await proposeAndMaybeApprove(true);
    const old = await rowOf(actionId);
    // Wider limits after approval: the old command is voided and never sent.
    await request(ids.bodyA, true, "chg-wide", WIDE.settings);
    expect(await rowOf(actionId)).toMatchObject({ approval_status: "expired", blocked_reason: "the owner changed movement settings", claim_id: null });
    expect(await claim(ids.bodyA)).toBeNull();
    expect((await rowOf(actionId)).approved_command_json).toBe(old.approved_command_json);
    // A new proposal under the new settings is a different command.
    await report(ids.bodyA, (await state(ids.bodyA))!.config!.ownerRequestRevision);
    const fresh = await proposeAndMaybeApprove(true);
    expect((await rowOf(fresh)).approved_command_json).not.toBe(old.approved_command_json);
    expect(JSON.parse((await rowOf(fresh)).approved_command_json).settings).toEqual(WIDE.settings);
    // The claim itself checks readiness, whatever happened before it: lost readiness, a new Driver, or an older applied revision.
    const revision = (await state(ids.bodyA))!.config!.ownerRequestRevision;
    for (const [name, move] of [
      ["readiness lost", () => report(ids.bodyA, revision, { readiness: "unavailable" })],
      ["driver changed", () => report(ids.bodyA, revision, { driver: "driver-v2" })],
      ["a newer owner revision not yet applied", () => pool.query(
        "UPDATE app.movement_capability_configuration SET owner_request_revision = owner_request_revision + 1 WHERE provider_id = $1", [ids.bodyA])],
    ] as const) {
      const id = await proposeAndMaybeApprove(true);
      await move();
      expect(await claim(ids.bodyA), name).toBeNull();
      expect(await rowOf(id), name).toMatchObject({ command_status: "not_sent", claim_id: null, finished: true,
        blocked_reason: "bounded movement is no longer ready on this device" });
      // Put it back for the next round.
      await pool.query("UPDATE app.movement_capability_configuration SET owner_request_revision = applied_revision WHERE provider_id = $1", [ids.bodyA]);
      await report(ids.bodyA, (await state(ids.bodyA))!.config!.ownerRequestRevision);
    }
    // Still ready, unchanged: it is claimed as before.
    const good = await proposeAndMaybeApprove(true);
    expect(await claim(ids.bodyA)).toMatchObject({ actionId: good });
    await clearOpen();
  });

  it("leaves a non-movement action alone when movement settings change or readiness is lost", async () => {
    await makeReady("plain-ready");
    await clearOpen();
    const actionId = await runner.run(asAgent, (repositories) => repositories.deviceActions.propose(
      seed.environment, ids.mateA, RUN, { seconds: 30 }, "A run.", messages.get(ids.mateA)!));
    await runner.run(asOwner("action_approval"), (repositories) => repositories.deviceActions.decide(seed.environment, actionId, true));
    await request(ids.bodyA, false, "plain-off");
    await request(ids.bodyA, true, "plain-wide", WIDE.settings);
    await report(ids.bodyA, (await state(ids.bodyA))!.config!.ownerRequestRevision, { readiness: "unavailable" });
    expect(await rowOf(actionId)).toMatchObject({ approval_status: "approved", command_status: "not_claimed", blocked_reason: null, finished: false });
    const claimed = await claim(ids.bodyA);
    expect(claimed).toMatchObject({ actionId, command: { action: "bounded-run", seconds: 30 } });
    await finish(ids.bodyA, actionId, claimed!.claimId);
    await makeReady("plain-restore");
  });

  it("refuses to dispatch stored bytes that are missing or do not match the digest", async () => {
    await clearOpen();
    const outcome = await propose(ids.mateA);
    if (!("stored" in outcome)) throw new Error("must be stored");
    await runner.run(asOwner("action_approval"), (repositories) => repositories.deviceActions.decide(seed.environment, outcome.actionId, true));
    // Corrupt the bytes as a superuser would, with triggers off; the claim must not hand them out.
    await withoutTriggers(pool, "UPDATE app.action_record SET approved_command_json = approved_command_json || ' ' WHERE id = $1", [outcome.actionId]);
    expect(await claim(ids.bodyA)).toBeNull();
    expect((await pool.query("SELECT command_status, blocked_reason, finished_at IS NOT NULL AS finished FROM app.action_record WHERE id = $1", [outcome.actionId])).rows[0])
      .toEqual({ command_status: "not_sent", blocked_reason: "its stored movement command is missing or does not match its digest", finished: true });

    // Bytes missing altogether, though the action says it is a movement.
    const second = await propose(ids.mateA);
    if (!("stored" in second)) throw new Error("the Body is free again, so it must be stored");
    await runner.run(asOwner("action_approval"), (repositories) => repositories.deviceActions.decide(seed.environment, second.actionId, true));
    await withoutTriggers(pool,
      "UPDATE app.action_record SET approved_command_json = NULL, approved_command_sha256 = NULL, action_bounds_id = NULL WHERE id = $1", [second.actionId]);
    expect(await claim(ids.bodyA)).toBeNull();
    expect((await pool.query("SELECT command_status FROM app.action_record WHERE id = $1", [second.actionId])).rows[0]).toEqual({ command_status: "not_sent" });
    // The Body is not left busy.
    const third = await propose(ids.mateA);
    expect(third).toMatchObject({ stored: true });
    await clearOpen();
  });

  it("leaves existing non-movement actions exactly as they were", async () => {
    await clearOpen();
    // The seven-argument proposal is unchanged: it stores no bytes and claims with exactly the same fields.
    const actionId = await runner.run(asAgent, (repositories) => repositories.deviceActions.propose(
      seed.environment, ids.mateA, RUN, { seconds: 45 }, "A run.", messages.get(ids.mateA)!));
    expect(await stored(actionId)).toMatchObject({ approved_command_json: null, approved_command_sha256: null, action_bounds_id: null, approval_status: "pending" });
    await runner.run(asOwner("action_approval"), (repositories) => repositories.deviceActions.decide(seed.environment, actionId, true));
    const claimed = await claim(ids.bodyA);
    expect(claimed).toEqual({ actionId, claimId: expect.any(String), command: { action: "bounded-run", seconds: 45 }, requestedBy: "mate", mateName: "Movement body A Mate" });
    expect(Object.keys(claimed!)).not.toContain("approvedCommandJson");
    await finish(ids.bodyA, actionId, claimed!.claimId);
    // The movement capability name is not a plain action, and a plain proposal cannot carry movement fields.
    await expect(runner.run(asAgent, (repositories) => repositories.deviceActions.propose(
      seed.environment, ids.mateA, MOVE, {}, "x", messages.get(ids.mateA)!))).rejects.toMatchObject({ code: "invalid_input" });
    // A digest with no bytes is refused rather than stored.
    await expect(runtimeSelect(pool, asAgent,
      "SELECT app.propose_device_action($1, $2, $3, '{}'::jsonb, 'x', $4, NULL, NULL, NULL, NULL, $5)::text AS n",
      [seed.environment, ids.mateA, RUN, messages.get(ids.mateA), "0".repeat(64)])).rejects.toMatchObject({ code: "22023" });
  });

  it("applies the existing Ask and Auto rules to movement with no path of its own", async () => {
    await clearOpen();
    const observer = randomUUID();
    const setDirector = (director: object) => pool.query("UPDATE app.environment SET director = $2::jsonb WHERE id = $1", [seed.environment, JSON.stringify(director)]);
    const status = async (id: string) => (await pool.query("SELECT approval_status FROM app.action_record WHERE id = $1", [id])).rows[0].approval_status;
    try {
      // A live World still asks for an action that has not been tested.
      await pool.query("UPDATE app.provider_capability SET status = 'unverified' WHERE provider_id = $1 AND name = $2", [ids.bodyA, MOVE]);
      await setDirector({ scenario: "Rounds.", mode: "live" });
      const asks = await propose(ids.mateA);
      if (!("stored" in asks)) throw new Error("must be stored");
      expect(await status(asks.actionId)).toBe("pending");
      await runner.run(asOwner("action_approval"), (repositories) => repositories.deviceActions.decide(seed.environment, asks.actionId, false));
      // Tested, live and inside its hours: it runs on its own, like any tested action.
      await pool.query("UPDATE app.provider_capability SET status = 'available' WHERE provider_id = $1 AND name = $2", [ids.bodyA, MOVE]);
      const auto = await propose(ids.mateA);
      if (!("stored" in auto)) throw new Error("must be stored");
      expect(await status(auto.actionId)).toBe("approved");
      // Someone asked for it in the Channel: that is the approval.
      await clearOpen();
      await pool.query("UPDATE app.provider_capability SET status = 'unverified' WHERE provider_id = $1 AND name = $2", [ids.bodyA, MOVE]);
      await setDirector({});
      const asked = await pool.query<{ id: string }>(`
        INSERT INTO app.channel_message (organization_id, environment_id, sender_kind, sender_user_id, sender_label, body)
        VALUES ($1, $2, 'member', $3, 'Owner', 'Take a small step.') RETURNING id
      `, [seed.organization, seed.environment, seed.owner]);
      const answered = await propose(ids.mateA, SEQUENCE, asked.rows[0]!.id);
      if (!("stored" in answered)) throw new Error("must be stored");
      expect(await status(answered.actionId)).toBe("approved");
      // An observer may speak, but their asking approves nothing: that stays with owners and operators.
      await clearOpen();
      await pool.query("INSERT INTO app.app_user (id, auth_subject) VALUES ($1, $2)", [observer, `movement-observer-${observer}`]);
      await pool.query("INSERT INTO app.membership (organization_id, user_id, role) VALUES ($1, $2, 'observer')", [seed.organization, observer]);
      const observerAsked = await pool.query<{ id: string }>(`
        INSERT INTO app.channel_message (organization_id, environment_id, sender_kind, sender_user_id, sender_label, body)
        VALUES ($1, $2, 'member', $3, 'Judge', 'Take a small step.') RETURNING id
      `, [seed.organization, seed.environment, observer]);
      const unapproved = await propose(ids.mateA, SEQUENCE, observerAsked.rows[0]!.id);
      if (!("stored" in unapproved)) throw new Error("must be stored");
      expect(await status(unapproved.actionId)).toBe("pending");
    } finally {
      await pool.query("DELETE FROM app.membership WHERE organization_id = $1 AND user_id = $2", [seed.organization, observer]);
      await setDirector({});
      await pool.query("UPDATE app.provider_capability SET status = 'unverified' WHERE provider_id = $1 AND name = $2", [ids.bodyA, MOVE]);
      await clearOpen();
    }
  });
});

/** Runs one scalar query as a runtime principal, with its RLS context in force. */
async function runtimeSelect(pool: Pool, context: VerifiedPrincipalContext, sql: string, values: readonly unknown[] = []): Promise<number> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL ROLE dead_reckoning_runtime");
    await client.query(
      `SELECT set_config('app.principal_id', $1, true), set_config('app.principal_type', $2, true),
              set_config('app.organization_id', $3, true), set_config('app.environment_ids', $4, true),
              set_config('app.organization_role', $5, true), set_config('app.operation', $6, true)`,
      [context.principalId, context.principalType, context.organizationId, JSON.stringify(context.environmentIds),
        context.principalType === "interactive_user" ? context.organizationRole : "", context.operation]);
    await client.query("SELECT app.validate_runtime_context()");
    const result = await client.query<{ n: number }>(sql, values as unknown[]);
    await client.query("COMMIT");
    return result.rows[0]!.n;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function withoutTriggers(pool: Pool, sql: string, values: readonly unknown[]): Promise<void> {
  const client: PoolClient = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL session_replication_role = replica");
    await client.query(sql, values as unknown[]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function cleanup(pool: Pool): Promise<void> {
  const devices = [[ids.bodyA, ids.bodyB]];
  await pool.query("DELETE FROM app.action_record WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.movement_validation WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.movement_capability_configuration WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.channel_message WHERE sender_mate_id = ANY($1) OR sender_label = 'Owner' AND body = 'Take a small step.'", [[ids.mateA, ids.mateB]]);
  await pool.query("DELETE FROM app.embodiment WHERE mate_id = ANY($1)", [[ids.mateA, ids.mateB]]);
  await pool.query("DELETE FROM app.mate WHERE id = ANY($1)", [[ids.mateA, ids.mateB]]);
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
  await pool.query("DELETE FROM app.membership WHERE organization_id = $1", [ids.orgB]);
  await pool.query("DELETE FROM app.app_user WHERE id = $1", [ids.userB]);
  await pool.query("DELETE FROM app.environment WHERE organization_id = $1", [ids.orgB]);
  await pool.query("DELETE FROM app.organization WHERE id = $1", [ids.orgB]);
}
