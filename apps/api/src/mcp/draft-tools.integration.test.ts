/**
 * The two draft tools end to end (Setup-focused Animates MCP tools, task 4.4):
 * real Agent Connections and credentials, the Agent runner, the database
 * functions and row data. They run only when POSTGRES_TEST_DATABASE_URL points
 * at an isolated PostgreSQL with every migration applied.
 */

import { randomBytes, randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  AgentConnectionService,
  AgentTenantTransactionRunner,
  PgTenantTransactionRunner,
  createCredentialPepper,
  type AgentSession,
} from "@dead-reckoning/postgres";

import { SetupTools, reviewRequestDigest, type SetupToolArguments } from "./setup-tools.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describePostgres = databaseUrl ? describe : describe.skip;

const ids = Object.freeze({
  organization: "66000000-0000-4000-8000-000000000001",
  world: "66000000-0000-4000-8000-000000000002",
  admin: "66000000-0000-4000-8000-000000000004",
  otherOrganization: "66000000-0000-4000-8000-000000000011",
  foreignWorld: "66000000-0000-4000-8000-000000000012",
  camera: "66000000-0000-4000-8000-000000000021",
  freeDevice: "66000000-0000-4000-8000-000000000022",
  foreignDevice: "66000000-0000-4000-8000-000000000023",
  mate: "66000000-0000-4000-8000-000000000031",
  gateway: "66000000-0000-4000-8000-000000000051",
  foreignGateway: "66000000-0000-4000-8000-000000000052",
});
const adminSession: AgentSession = { userId: ids.admin, organizationId: ids.organization };
const pepper = createCredentialPepper(randomBytes(32).toString("base64"));
const CAMERA_MODEL = "tplink-tapo-c520ws";

async function removeFixture(pool: Pool): Promise<void> {
  const orgs = [ids.organization, ids.otherOrganization];
  for (const table of [
    "review_request", "embodiment", "gateway_status_event", "provider_capability", "installed_device_part", "installed_device",
    "gateway", "provider", "mate", "agent_security_event", "agent_credential", "agent_connection_permission", "agent_connection",
  ]) {
    await pool.query(`DELETE FROM app.${table} WHERE organization_id = ANY($1::uuid[])`, [orgs]);
  }
  await pool.query("DELETE FROM app.service_principal_environment WHERE organization_id = ANY($1::uuid[])", [orgs]);
  await pool.query("DELETE FROM app.service_principal WHERE organization_id = ANY($1::uuid[])", [orgs]);
  for (const table of ["membership", "environment"]) {
    await pool.query(`DELETE FROM app.${table} WHERE organization_id = ANY($1::uuid[])`, [orgs]);
  }
  await pool.query("DELETE FROM app.app_user WHERE id = $1", [ids.admin]);
  await pool.query("DELETE FROM app.organization WHERE id = ANY($1::uuid[])", [orgs]);
}

async function createFixture(pool: Pool): Promise<void> {
  await removeFixture(pool);
  await pool.query("INSERT INTO app.organization (id, name) VALUES ($1, 'Draft Org'), ($2, 'Draft Other Org')", [ids.organization, ids.otherOrganization]);
  await pool.query(`INSERT INTO app.environment (id, organization_id, name) VALUES ($1, $2, 'Draft World'), ($3, $4, 'Foreign World')`,
    [ids.world, ids.organization, ids.foreignWorld, ids.otherOrganization]);
  await pool.query("INSERT INTO app.app_user (id, auth_subject) VALUES ($1, 'draft-tools-admin')", [ids.admin]);
  await pool.query("INSERT INTO app.membership (organization_id, user_id, role) VALUES ($1, $2, 'administrator')", [ids.organization, ids.admin]);
  for (const [org, world, gateway, subject] of [
    [ids.organization, ids.world, ids.gateway, "gateway:draft-tools"],
    [ids.otherOrganization, ids.foreignWorld, ids.foreignGateway, "gateway:draft-tools-foreign"],
  ] as const) {
    const principal = await pool.query<{ id: string }>(
      "INSERT INTO app.service_principal (organization_id, kind, token_subject) VALUES ($1, 'environment_gateway', $2) RETURNING id", [org, subject]);
    await pool.query("INSERT INTO app.service_principal_environment (organization_id, service_principal_id, environment_id) VALUES ($1, $2, $3)",
      [org, principal.rows[0]!.id, world]);
    await pool.query(`INSERT INTO app.gateway (id, organization_id, environment_id, name, service_principal_id, token_hash, computer, last_seen_at)
      VALUES ($1, $2, $3, $4, $5, $6, 'a computer', now())`, [gateway, org, world, `${subject} mac`, principal.rows[0]!.id, randomBytes(32)]);
  }
  for (const [provider, org, world, alias] of [
    [ids.camera, ids.organization, ids.world, "Deck cam"],
    [ids.freeDevice, ids.organization, ids.world, "Porch cam"],
    [ids.foreignDevice, ids.otherOrganization, ids.foreignWorld, "Foreign cam"],
  ] as const) {
    await pool.query("INSERT INTO app.provider (id, organization_id, environment_id, kind, display_alias) VALUES ($1, $2, $3, 'installed_device', $4)",
      [provider, org, world, alias]);
    await pool.query(`INSERT INTO app.installed_device (provider_id, organization_id, environment_id, device_model_id)
      VALUES ($1, $2, $3, (SELECT id FROM catalog.device_model WHERE slug = $4))`, [provider, org, world, CAMERA_MODEL]);
  }
  await pool.query("INSERT INTO app.mate (id, organization_id, environment_id, display_name, profile, continuity) VALUES ($1, $2, $3, 'Deep Focus', '{}'::jsonb, '{\"memories\":[]}'::jsonb)",
    [ids.mate, ids.organization, ids.world]);
  await pool.query("INSERT INTO app.embodiment (organization_id, environment_id, mate_id, provider_id) VALUES ($1, $2, $3, $4)",
    [ids.organization, ids.world, ids.mate, ids.camera]);
}

describePostgres("the draft tools, end to end", () => {
  const pool = new Pool({ connectionString: databaseUrl, max: 6 });
  const runner = new PgTenantTransactionRunner(pool);
  const connections = new AgentConnectionService({ runner, pepper });
  const agentRunner = new AgentTenantTransactionRunner({ pool, pepper });
  const tools = new SetupTools({ runner: agentRunner, gatewayOnlineMs: 600_000 });

  async function connect(permissions: string[] = ["draft_device_setup", "draft_mate_onboarding"]): Promise<{ credential: string; connectionId: string }> {
    const delivery = await connections.create(adminSession, {
      setupSubmissionId: randomUUID(), agentName: "Draft agent", environmentId: ids.world, permissions,
      credentialExpiresAt: new Date(Date.now() + 3600_000),
    });
    return { credential: delivery.credential!.consume(), connectionId: delivery.connection.connectionId };
  }
  const run = (credential: string, args: SetupToolArguments) => tools.run({ credential, args });
  const device = (credential: string, extra: Record<string, unknown> = {}) => run(credential, {
    tool: "draft_device_setup", model: CAMERA_MODEL, alias: "New cam", parts: [], placement: null, gatewayId: null, replacesReviewRequestId: null, ...extra,
  } as SetupToolArguments);
  const mate = (credential: string, extra: Record<string, unknown> = {}) => run(credential, {
    tool: "draft_mate_onboarding", name: "Pip", identitySummary: "A porch light.", traits: ["dry"], deviceId: null, replacesReviewRequestId: null, ...extra,
  } as SetupToolArguments);
  const rows = async () => (await pool.query("SELECT * FROM app.review_request WHERE organization_id = $1 ORDER BY created_at, revision", [ids.organization])).rows;
  const world = async () => JSON.stringify([
    (await pool.query("SELECT id, display_alias FROM app.provider WHERE organization_id = $1 ORDER BY id", [ids.organization])).rows,
    (await pool.query("SELECT id, display_name, profile, continuity FROM app.mate WHERE organization_id = $1 ORDER BY id", [ids.organization])).rows,
    (await pool.query("SELECT mate_id, provider_id FROM app.embodiment WHERE organization_id = $1 ORDER BY mate_id", [ids.organization])).rows,
  ]);

  beforeAll(async () => { await createFixture(pool); });
  beforeEach(async () => {
    await pool.query("DELETE FROM app.review_request WHERE organization_id = $1", [ids.organization]);
    await pool.query("UPDATE app.membership SET role = 'administrator' WHERE organization_id = $1 AND user_id = $2", [ids.organization, ids.admin]);
  });
  afterAll(async () => { await removeFixture(pool); await pool.end(); });

  it("stores exactly one Review Request for a device draft and changes nothing in the World", async () => {
    const { credential, connectionId } = await connect();
    const before = await world();
    const result = await device(credential, { placement: "the deck", gatewayId: ids.gateway });
    if (result.outcome !== "ok") throw new Error(`expected ok, got ${result.outcome}`);
    expect(result.value).toMatchObject({ revision: 1, status: "awaiting_decision", message: expect.stringContaining("Nothing changes until") });
    const stored = await rows();
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      id: result.value.reviewRequestId, connection_id: connectionId, environment_id: ids.world,
      originating_operation: "draft_device_setup", status: "awaiting_decision", revision: 1, affected_targets: [], current_values: {},
      proposed_values: { model: CAMERA_MODEL, alias: "New cam", parts: [], placement: "the deck", gatewayId: ids.gateway },
    });
    expect(stored[0].digest).toBe(reviewRequestDigest("draft_device_setup", [], {}, stored[0].proposed_values));
    expect(await world()).toBe(before);
  });

  it("stores one Review Request for a Mate draft, touching no Mate, memory or Body", async () => {
    const { credential } = await connect();
    const before = await world();
    const result = await mate(credential, { deviceId: ids.freeDevice });
    if (result.outcome !== "ok") throw new Error(`expected ok, got ${result.outcome}`);
    const message = String(result.value.message);
    expect(message).toContain("renamed or detached");
    expect(message).not.toMatch(/remov|delet/iu);
    const stored = await rows();
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      originating_operation: "draft_mate_onboarding", status: "awaiting_decision",
      proposed_values: { name: "Pip", identitySummary: "A porch light.", traits: ["dry"], providerId: ids.freeDevice },
    });
    expect(await world()).toBe(before);
  });

  it("refuses an unknown model, a Gateway outside the World, and secret-looking extra fields, storing nothing", async () => {
    const { credential } = await connect();
    expect(await device(credential, { model: "no-such-model" })).toMatchObject({ isError: true, value: { error: expect.stringContaining("registry") } });
    const foreign = await device(credential, { gatewayId: ids.foreignGateway });
    const missing = await device(credential, { gatewayId: randomUUID() });
    expect(foreign).toMatchObject({ isError: true, value: { error: "Gateway not found." } });
    expect(missing).toEqual(foreign);
    expect(await mate(credential, { deviceId: ids.foreignDevice })).toMatchObject({ isError: true, value: { error: "Device not found." } });
    expect(await mate(credential, { deviceId: ids.camera })).toMatchObject({ isError: true, value: { error: "That device already has a Mate." } });
    // The argument check, not the database, turns away a field no draft has.
    const { checkSetupToolArguments } = await import("./setup-tools.js");
    expect(checkSetupToolArguments("draft_device_setup", { model: CAMERA_MODEL, alias: "x", pairingCode: "123456" }).ok).toBe(false);
    expect(await rows()).toHaveLength(0);
  });

  it("supersedes the earlier proposal with the next revision, and refuses to replace anything else", async () => {
    const mine = await connect();
    const first = await device(mine.credential);
    if (first.outcome !== "ok") throw new Error("expected ok");
    const second = await device(mine.credential, { alias: "Newer cam", replacesReviewRequestId: first.value.reviewRequestId });
    expect(second).toMatchObject({ outcome: "ok", value: { revision: 2, status: "awaiting_decision" } });
    const stored = await rows();
    expect(stored.map((row) => [row.revision, row.status])).toEqual([[1, "superseded"], [2, "awaiting_decision"]]);

    // Another operation, another connection and an already replaced request are all refused, and change nothing.
    const aMate = await mate(mine.credential);
    if (aMate.outcome !== "ok") throw new Error("expected ok");
    const other = await connect();
    for (const attempt of [
      await mate(mine.credential, { name: "Other", replacesReviewRequestId: first.value.reviewRequestId }),
      await device(mine.credential, { replacesReviewRequestId: aMate.value.reviewRequestId }),
      await device(other.credential, { replacesReviewRequestId: second.value.reviewRequestId }),
      await device(mine.credential, { replacesReviewRequestId: first.value.reviewRequestId }),
      await device(mine.credential, { replacesReviewRequestId: randomUUID() }),
    ]) {
      expect(attempt).toMatchObject({ outcome: "ok", isError: true });
    }
    expect((await rows()).map((row) => [row.revision, row.status])).toEqual([[1, "superseded"], [2, "awaiting_decision"], [1, "awaiting_decision"]]);
  });

  it("refuses the eleventh open proposal", async () => {
    const { credential } = await connect();
    for (let n = 1; n <= 10; n += 1) expect(await device(credential, { alias: `Cam ${n}` })).toMatchObject({ outcome: "ok", value: { status: "awaiting_decision" } });
    expect(await device(credential, { alias: "Cam 11" })).toMatchObject({ isError: true, value: { error: expect.stringContaining("10 proposals") } });
    expect(await rows()).toHaveLength(10);
  });

  // A revoked credential is invalidated, so it is unauthenticated; an expired one is denied. Either way nothing is stored.
  const rejected = (outcome: string) => outcome === "denied" || outcome === "unauthenticated";

  it("rejects a draft from a revoked or expired connection and stores nothing", async () => {
    const revoked = await connect();
    await connections.revoke(adminSession, { connectionId: revoked.connectionId, environmentId: ids.world });
    expect(rejected((await device(revoked.credential)).outcome)).toBe(true);
    expect(rejected((await mate(revoked.credential)).outcome)).toBe(true);

    const expired = await connect();
    await pool.query("UPDATE app.agent_connection SET expires_at = now() - interval '1 minute' WHERE id = $1", [expired.connectionId]);
    expect(rejected((await device(expired.credential)).outcome)).toBe(true);
    expect(await rows()).toHaveLength(0);
  });

  it("refuses a draft from an owner below Administrator, and from a connection without the permission", async () => {
    const both = await connect();
    const onlyMate = await connect(["draft_mate_onboarding"]);
    expect((await device(onlyMate.credential)).outcome).toBe("denied");
    await pool.query("UPDATE app.membership SET role = 'operator' WHERE organization_id = $1 AND user_id = $2", [ids.organization, ids.admin]);
    expect((await device(both.credential)).outcome).toBe("denied");
    expect((await mate(both.credential)).outcome).toBe("denied");
    expect(await rows()).toHaveLength(0);
  });
});
