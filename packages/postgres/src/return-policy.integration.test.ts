import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";

import { ObservationIngestService } from "./observation-ingest.js";
import { PgTenantTransactionRunner, type VerifiedPrincipalContext } from "./transaction-runner.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const seed = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  environment: "f6f357b8-490c-437a-83ea-f0fb88a421de",
  owner: "f3986a6d-7f37-4da6-aa4a-b0dc74d696dc",
});
const ids = Object.freeze({
  bodyA: "7f000000-0000-4000-8000-000000000001",
  bodyB: "7f000000-0000-4000-8000-000000000002",
  orgB: "7f000000-0000-4000-8000-000000000010",
  envB: "7f000000-0000-4000-8000-000000000011",
  userB: "7f000000-0000-4000-8000-000000000012",
});

const sha = (value: string) => createHash("sha256").update(value).digest();
const asOwner = (operation: string, organizationRole: "administrator" | "operator" | "observer" = "administrator"): VerifiedPrincipalContext => ({
  principalId: seed.owner, principalType: "interactive_user", organizationRole,
  organizationId: seed.organization, environmentIds: [seed.environment], operation,
});
const asOwnerOfB: VerifiedPrincipalContext = {
  principalId: ids.userB, principalType: "interactive_user", organizationRole: "administrator",
  organizationId: ids.orgB, environmentIds: [ids.envB], operation: "tenant_admin",
};
const asBoard = (principalId: string, operation: string): VerifiedPrincipalContext => ({
  principalId, principalType: "environment_gateway", organizationId: seed.organization,
  environmentIds: [seed.environment], operation,
});

const STATUS = {
  policyState: "ready", policyFailure: null,
  validation: { state: "passed", checkedAt: "2026-11-15T10:00:00.000Z", limitations: [] },
  values: [], movement: null, alert: null, reportedAt: "2026-11-15T10:00:01.000Z",
};

describeDatabase("PostgreSQL Safe Return Home request, status, and alert delivery (group 8)", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;
  const boards = new Map<string, string>();

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 4 });
    runner = new PgTenantTransactionRunner(pool);
    await cleanup(pool);
    await pool.query("INSERT INTO app.organization (id, name) VALUES ($1, 'Return Org B')", [ids.orgB]);
    await pool.query("INSERT INTO app.environment (id, organization_id, name) VALUES ($1, $2, 'Return Env B')", [ids.envB, ids.orgB]);
    await pool.query("INSERT INTO app.app_user (id, auth_subject) VALUES ($1, 'return-admin-b')", [ids.userB]);
    await pool.query("INSERT INTO app.membership (organization_id, user_id, role) VALUES ($1, $2, 'administrator')", [ids.orgB, ids.userB]);
    for (const [id, name] of [[ids.bodyA, "Return body A"], [ids.bodyB, "Return body B"]] as const) {
      await pool.query(`
        INSERT INTO app.provider (id, organization_id, environment_id, kind, display_alias, status)
        VALUES ($1, $2, $3, 'installed_device', $4, 'inactive')
      `, [id, seed.organization, seed.environment, name]);
      await pool.query(`
        INSERT INTO app.installed_device (provider_id, organization_id, environment_id, device_model_id)
        VALUES ($1, $2, $3, (SELECT id FROM catalog.device_model WHERE slug = 'irobot-roomba-960'))
      `, [id, seed.organization, seed.environment]);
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
    const found = await pool.query<{ principal_id: string }>("SELECT principal_id FROM app.resolve_controller($1)", [sha(token)]);
    return found.rows[0]!.principal_id;
  }

  const request = (providerId: string, requestId: string, selected: Record<string, number> = {}, context = asOwner("tenant_admin")) =>
    runner.run(context, (repositories) => repositories.returnPolicy.request({
      environmentId: context.environmentIds[0]!, providerId, requestId, selected,
    }));
  const report = (providerId: string, revision: number, status: Record<string, unknown> = STATUS) =>
    runner.run(asBoard(boards.get(providerId)!, "controller_report"), (repositories) =>
      repositories.returnPolicy.reportStatus(revision, status));
  const ownerState = (providerId: string, context = asOwner("tenant_read")) =>
    runner.run(context, (repositories) => repositories.returnPolicy.state(seed.environment, providerId));
  const boardState = (providerId: string) =>
    runner.run(asBoard(boards.get(providerId)!, "controller_report"), (repositories) => repositories.returnPolicy.controllerState());

  it("orders owner requests by revision, and a repeated request ID changes nothing", async () => {
    expect(await ownerState(ids.bodyA)).toMatchObject({ requestRevision: 0, requestedSettings: {}, reportedStatus: null });
    expect(await request(ids.bodyA, "r1", { idleTimeout: 90 })).toBe(1);
    expect(await request(ids.bodyA, "r1", { idleTimeout: 30 })).toBe(1);
    expect(await request(ids.bodyA, "r2", { idleTimeout: 120, batteryFloor: 40 })).toBe(2);
    expect(await ownerState(ids.bodyA)).toMatchObject({ requestRevision: 2, requestedSettings: { idleTimeout: 120, batteryFloor: 40 } });
  });

  it("lets only an administrator of this World request a change", async () => {
    // A context claiming a role the user doesn't hold is refused before it reaches the database.
    await expect(request(ids.bodyA, "op", {}, asOwner("tenant_admin", "operator"))).rejects.toBeTruthy();
    await expect(request(ids.bodyA, "read", {}, asOwner("tenant_read"))).rejects.toMatchObject({ code: "not_allowed" });
    await expect(runner.run(asOwnerOfB, (repositories) => repositories.returnPolicy.request({
      environmentId: seed.environment, providerId: ids.bodyA, requestId: "x", selected: {},
    }))).rejects.toBeTruthy();
    await expect(runner.run(asOwnerOfB, (repositories) => repositories.returnPolicy.state(seed.environment, ids.bodyA)))
      .rejects.toMatchObject({ code: "not_allowed" });
  });

  it("gives each board only its own device, and refuses revisions never requested", async () => {
    expect(await boardState(ids.bodyA)).toMatchObject({ providerId: ids.bodyA, requestRevision: 2 });
    expect(await boardState(ids.bodyB)).toMatchObject({ providerId: ids.bodyB, requestRevision: 0 });
    await expect(report(ids.bodyA, 3)).rejects.toMatchObject({ code: "invalid_input" });
    await report(ids.bodyA, 1);
    expect(await ownerState(ids.bodyA)).toMatchObject({ reportedRevision: 1, reportedStatus: STATUS });
    await report(ids.bodyA, 2, { ...STATUS, policyState: "blocked" });
    expect(await ownerState(ids.bodyA)).toMatchObject({ reportedRevision: 2, reportedStatus: { policyState: "blocked" } });
    // Board B's report lands on B, never on A.
    await report(ids.bodyB, 0, { ...STATUS, policyFailure: "board B" });
    expect((await ownerState(ids.bodyA))!.reportedStatus).toMatchObject({ policyState: "blocked", policyFailure: null });
    expect((await ownerState(ids.bodyB))!.reportedStatus).toMatchObject({ policyFailure: "board B" });
  });

  it("stores the real agent's status report exactly as sent", async () => {
    // Written by the device agent's own reporter in test_safe_return_home_slice.py, after a missed return.
    const golden = JSON.parse(readFileSync(
      new URL("../../device-agent/fixtures/return-status-alerted.json", import.meta.url), "utf8")) as {
      appliedRevision: number; status: Record<string, unknown>;
    };
    await request(ids.bodyB, "golden", { returnDeadline: 120 });
    await report(ids.bodyB, golden.appliedRevision, golden.status);
    const stored = await ownerState(ids.bodyB);
    expect(stored).toMatchObject({ reportedRevision: golden.appliedRevision });
    expect(stored!.reportedStatus).toEqual(golden.status);
  });

  it("refuses reports from the wrong operation and oversized status", async () => {
    await expect(runner.run(asBoard(boards.get(ids.bodyA)!, "action_claim"), (repositories) =>
      repositories.returnPolicy.reportStatus(0, STATUS))).rejects.toMatchObject({ code: "not_allowed" });
    await expect(report(ids.bodyA, 0, { ...STATUS, padding: "x".repeat(17_000) })).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("keeps the table behind forced RLS: the runtime role can't write it directly", async () => {
    const table = await pool.query("SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = 'app.return_policy_state'::regclass");
    expect(table.rows[0]).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL ROLE dead_reckoning_runtime");
      await expect(client.query("UPDATE app.return_policy_state SET request_revision = 99"))
        .rejects.toMatchObject({ code: "42501" });
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
    expect((await ownerState(ids.bodyA))!.requestRevision).toBe(2);
  });

  it("stores one alert for repeated deliveries and refuses a conflicting reuse of its key", async () => {
    const ingest = new ObservationIngestService(runner);
    const board = asBoard(boards.get(ids.bodyA)!, "observation_ingest");
    const alertId = "return-alert:7f000000-0000-4000-8000-0000000000aa";
    const envelope = (fact: Record<string, unknown>) => ({
      schemaVersion: 1, idempotencyKey: `controller:${board.principalId}:${alertId}`, providerId: ids.bodyA,
      providerKind: "installed_device", sourceIdentity: `controller:${board.principalId}`, sourceTimeStatus: "available",
      sourceTime: "2026-11-15T10:05:00.000Z", observationType: "local.safety.return-alert", fact, mediaIds: [],
    });
    const fact = { alertId, reason: "return_deadline_reached", homeStatus: "unconfirmed", summary: "Missed return: not home by the deadline." };
    const first = await ingest.ingest(board, envelope(fact));
    const again = await ingest.ingest(board, envelope(fact));
    expect(first.disposition).toBe("created");
    expect(again.disposition).not.toBe("created");
    expect(again.observation.id).toBe(first.observation.id);
    const rows = await pool.query("SELECT count(*)::int AS n FROM app.observation WHERE provider_id = $1 AND observation_type = $2",
      [ids.bodyA, "local.safety.return-alert"]);
    expect(rows.rows[0].n).toBe(1);
    await expect(ingest.ingest(board, envelope({ ...fact, reason: "blocked_return_path" }))).rejects.toMatchObject({ code: "idempotency_conflict" });
  });
});

async function cleanup(pool: Pool): Promise<void> {
  const devices = [[ids.bodyA, ids.bodyB]];
  await pool.query("DELETE FROM app.pending_work WHERE payload->>'observationId' IN (SELECT id::text FROM app.observation WHERE provider_id = ANY($1))", devices);
  await pool.query("DELETE FROM app.observation WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.return_policy_state WHERE provider_id = ANY($1)", devices);
  const principals = await pool.query<{ service_principal_id: string }>(
    "SELECT service_principal_id FROM app.controller WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.controller WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.controller_pairing WHERE provider_id = ANY($1)", devices);
  const principalIds = [principals.rows.map((row) => row.service_principal_id)];
  await pool.query("DELETE FROM app.service_principal_environment WHERE service_principal_id = ANY($1)", principalIds);
  await pool.query("DELETE FROM app.service_principal WHERE id = ANY($1)", principalIds);
  await pool.query("DELETE FROM app.installed_device WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.provider WHERE id = ANY($1)", devices);
  await pool.query("DELETE FROM app.membership WHERE organization_id = $1", [ids.orgB]);
  await pool.query("DELETE FROM app.app_user WHERE id = $1", [ids.userB]);
  await pool.query("DELETE FROM app.environment WHERE organization_id = $1", [ids.orgB]);
  await pool.query("DELETE FROM app.organization WHERE id = $1", [ids.orgB]);
}
