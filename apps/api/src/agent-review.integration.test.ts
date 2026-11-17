/**
 * Deciding Review Requests (Setup-focused Animates MCP tools, task 5.3), end to
 * end: real Fastify routes, real Memberships, real Agent Connections and draft
 * tools, the real database. Runs only when POSTGRES_TEST_DATABASE_URL points at
 * an isolated PostgreSQL with every migration applied. Only the Supabase token
 * check is a fixture.
 */
import { randomBytes, randomUUID } from "node:crypto";

import {
  AgentConnectionService,
  AgentTenantTransactionRunner,
  PgTenantTransactionRunner,
  createCredentialPepper,
  type AgentSession,
} from "@dead-reckoning/postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { AgentAccessManagement } from "./agent-access.js";
import { AgentReviewManagement } from "./agent-review.js";
import { createApi } from "./app.js";
import { SetupTools, type SetupToolArguments } from "./mcp/setup-tools.js";
import { LocalMissionControlService } from "./mission-control.js";
import { PgWorldDirectory, UserWorldsService, type SessionVerifier } from "./user-worlds.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describePostgres = databaseUrl ? describe : describe.skip;

const ids = Object.freeze({
  organization: "88000000-0000-4000-8000-000000000001",
  world: "88000000-0000-4000-8000-000000000002",
  admin: "88000000-0000-4000-8000-000000000011",
  operator: "88000000-0000-4000-8000-000000000013",
  observer: "88000000-0000-4000-8000-000000000014",
  freeDevice: "88000000-0000-4000-8000-000000000022",
  otherDevice: "88000000-0000-4000-8000-000000000023",
  rival: "88000000-0000-4000-8000-000000000031",
});
const CAMERA_MODEL = "tplink-tapo-c520ws";
const subjects: Record<string, string> = {
  "token-admin": "review-admin",
  "token-operator": "review-operator",
  "token-observer": "review-observer",
};
const verifier: SessionVerifier = {
  verify: async (token) => {
    const subject = subjects[token];
    if (subject === undefined) throw new Error("bad token");
    return { subject };
  },
};
const as = (who: string) => ({ authorization: `Bearer token-${who}` });
const adminSession: AgentSession = { userId: ids.admin, organizationId: ids.organization };
const pepper = createCredentialPepper(randomBytes(32).toString("base64"));

async function removeFixture(pool: Pool): Promise<void> {
  for (const table of [
    "review_request", "embodiment", "provider_capability", "installed_device_part", "installed_device", "provider", "mate",
    "agent_security_event", "agent_credential", "agent_connection_permission", "agent_connection", "membership", "environment",
  ]) {
    await pool.query(`DELETE FROM app.${table} WHERE organization_id = $1`, [ids.organization]);
  }
  await pool.query("DELETE FROM app.app_user WHERE auth_subject LIKE 'review-%'");
  await pool.query("DELETE FROM app.organization WHERE id = $1", [ids.organization]);
}

async function createFixture(pool: Pool): Promise<void> {
  await removeFixture(pool);
  await pool.query("INSERT INTO app.organization (id, name) VALUES ($1, 'Review Org')", [ids.organization]);
  await pool.query("INSERT INTO app.environment (id, organization_id, name) VALUES ($1, $2, 'Review World')", [ids.world, ids.organization]);
  for (const [key, id, role] of [["admin", ids.admin, "administrator"], ["operator", ids.operator, "operator"], ["observer", ids.observer, "observer"]] as const) {
    await pool.query("INSERT INTO app.app_user (id, auth_subject) VALUES ($1, $2)", [id, `review-${key}`]);
    await pool.query("INSERT INTO app.membership (organization_id, user_id, role) VALUES ($1, $2, $3)", [ids.organization, id, role]);
  }
  for (const [provider, alias] of [[ids.freeDevice, "Porch cam"], [ids.otherDevice, "Shed cam"]] as const) {
    await pool.query("INSERT INTO app.provider (id, organization_id, environment_id, kind, display_alias) VALUES ($1, $2, $3, 'installed_device', $4)",
      [provider, ids.organization, ids.world, alias]);
    await pool.query(`INSERT INTO app.installed_device (provider_id, organization_id, environment_id, device_model_id)
      VALUES ($1, $2, $3, (SELECT id FROM catalog.device_model WHERE slug = $4))`, [provider, ids.organization, ids.world, CAMERA_MODEL]);
  }
}

describePostgres("deciding Review Requests", () => {
  const pool = new Pool({ connectionString: databaseUrl, max: 8 });
  const runner = new PgTenantTransactionRunner(pool);
  const connections = new AgentConnectionService({ runner, pepper });
  const agentRunner = new AgentTenantTransactionRunner({ pool, pepper });
  const tools = new SetupTools({ runner: agentRunner, gatewayOnlineMs: 600_000 });
  const users = new UserWorldsService(verifier, new PgWorldDirectory(pool), runner);
  const api = createApi({
    missionControl: new LocalMissionControlService(),
    users,
    agentReview: new AgentReviewManagement((token, environmentId) => users.membershipOf(token, environmentId), runner),
    agentAccess: new AgentAccessManagement((token, environmentId) => users.membershipOf(token, environmentId), connections,
      // Not used by these routes.
      undefined as never),
    publicConfig: { supabaseUrl: "https://example.supabase.co", supabasePublishableKey: "sb_publishable_test" },
    publicOrigin: "https://animates.test",
  });
  const base = `/api/worlds/${ids.world}/review-requests`;

  async function connect(): Promise<{ credential: string; connectionId: string }> {
    const delivery = await connections.create(adminSession, {
      setupSubmissionId: randomUUID(), agentName: "Review agent", environmentId: ids.world,
      permissions: ["draft_device_setup", "draft_mate_onboarding"], credentialExpiresAt: new Date(Date.now() + 3600_000),
    });
    return { credential: delivery.credential!.consume(), connectionId: delivery.connection.connectionId };
  }
  const draftDevice = async (credential: string, alias = "Deck cam"): Promise<string> => {
    const result = await tools.run({ credential, args: {
      tool: "draft_device_setup", model: CAMERA_MODEL, alias, parts: [], placement: null, gatewayId: null, replacesReviewRequestId: null,
    } as SetupToolArguments });
    if (result.outcome !== "ok") throw new Error(`draft failed: ${result.outcome}`);
    return String(result.value.reviewRequestId);
  };
  const draftMate = async (credential: string, deviceId: string | null, name = "Pip"): Promise<string> => {
    const result = await tools.run({ credential, args: {
      tool: "draft_mate_onboarding", name, identitySummary: "A porch light.", traits: ["dry"], deviceId, replacesReviewRequestId: null,
    } as SetupToolArguments });
    if (result.outcome !== "ok") throw new Error(`draft failed: ${result.outcome}`);
    return String(result.value.reviewRequestId);
  };
  type Listed = { id: string; revision: number; digest: string; connectionState: string; agentName: string };
  const list = async (who = "admin") => {
    const response = await api.inject({ method: "GET", url: base, headers: as(who) });
    return { response, requests: (response.json() as { requests?: Listed[] }).requests ?? [] };
  };
  const decide = async (id: string, body: Record<string, unknown>, who = "admin") =>
    api.inject({ method: "POST", url: `${base}/${id}/decision`, headers: as(who), payload: body });
  const approve = async (id: string, who = "admin") => {
    const found = (await list()).requests.find((request) => request.id === id)!;
    return decide(id, { decision: "approve", revision: found.revision, digest: found.digest }, who);
  };
  const status = async (id: string) =>
    (await pool.query("SELECT status, decided_by_user_id FROM app.review_request WHERE id = $1", [id])).rows[0] as { status: string; decided_by_user_id: string | null };
  const counts = async () => ({
    devices: Number((await pool.query("SELECT count(*) FROM app.provider WHERE organization_id = $1", [ids.organization])).rows[0].count),
    mates: Number((await pool.query("SELECT count(*) FROM app.mate WHERE organization_id = $1", [ids.organization])).rows[0].count),
    events: Number((await pool.query("SELECT count(*) FROM app.agent_security_event WHERE event_kind = 'review_request_decided' AND organization_id = $1", [ids.organization])).rows[0].count),
  });

  beforeAll(async () => { await createFixture(pool); });
  beforeEach(async () => {
    await pool.query("DELETE FROM app.review_request WHERE organization_id = $1", [ids.organization]);
    await pool.query("DELETE FROM app.embodiment WHERE organization_id = $1", [ids.organization]);
    await pool.query("DELETE FROM app.mate WHERE organization_id = $1", [ids.organization]);
    await pool.query(`DELETE FROM app.installed_device_part WHERE organization_id = $1 AND provider_id NOT IN ($2, $3)`, [ids.organization, ids.freeDevice, ids.otherDevice]);
    await pool.query(`DELETE FROM app.provider_capability WHERE organization_id = $1 AND provider_id NOT IN ($2, $3)`, [ids.organization, ids.freeDevice, ids.otherDevice]);
    await pool.query(`DELETE FROM app.installed_device WHERE organization_id = $1 AND provider_id NOT IN ($2, $3)`, [ids.organization, ids.freeDevice, ids.otherDevice]);
    await pool.query(`DELETE FROM app.provider WHERE organization_id = $1 AND id NOT IN ($2, $3)`, [ids.organization, ids.freeDevice, ids.otherDevice]);
    await pool.query("DELETE FROM app.agent_security_event WHERE organization_id = $1", [ids.organization]);
    await pool.query("DELETE FROM app.agent_credential WHERE organization_id = $1", [ids.organization]);
    await pool.query("DELETE FROM app.agent_connection_permission WHERE organization_id = $1", [ids.organization]);
    await pool.query("DELETE FROM app.agent_connection WHERE organization_id = $1", [ids.organization]);
  });
  afterAll(async () => { await api.close(); await removeFixture(pool); await pool.end(); });

  it("lists open requests with the agent's name and connection state to an Administrator", async () => {
    const { credential } = await connect();
    const id = await draftDevice(credential);
    const { response, requests } = await list();
    expect(response.statusCode).toBe(200);
    expect(requests).toEqual([expect.objectContaining({ id, agentName: "Review agent", connectionState: "active", revision: 1 })]);
  });

  it("applies a matching approval, records who decided and a Security Event with no values", async () => {
    const { credential, connectionId } = await connect();
    const id = await draftDevice(credential, "Deck cam");
    const before = await counts();
    const response = await approve(id);
    expect(response.statusCode).toBe(200);
    expect(await status(id)).toEqual({ status: "approved", decided_by_user_id: ids.admin });
    const after = await counts();
    expect(after.devices).toBe(before.devices + 1);
    expect(after.events).toBe(before.events + 1);
    const event = (await pool.query("SELECT actor_kind, actor_id, outcome_category FROM app.agent_security_event WHERE connection_id = $1 AND event_kind = 'review_request_decided'", [connectionId])).rows;
    expect(event).toEqual([{ actor_kind: "interactive_user", actor_id: ids.admin, outcome_category: "approved" }]);
    expect((await list()).requests).toHaveLength(0);
  });

  it("applies nothing when the digest or revision is not the one stored, or is repeated", async () => {
    const { credential } = await connect();
    const id = await draftDevice(credential);
    const found = (await list()).requests[0]!;
    const before = await counts();
    for (const body of [
      { decision: "approve", revision: found.revision, digest: "0".repeat(64) },
      { decision: "approve", revision: found.revision + 1, digest: found.digest },
    ]) {
      const response = await decide(id, body);
      expect(response.statusCode).toBe(409);
      expect(response.json()).toMatchObject({ message: expect.stringContaining("changed") });
    }
    expect(await counts()).toEqual(before);
    expect((await status(id)).status).toBe("awaiting_decision");
    expect((await decide(id, { decision: "approve", revision: found.revision, digest: found.digest })).statusCode).toBe(200);
    const again = await decide(id, { decision: "approve", revision: found.revision, digest: found.digest });
    expect(again.statusCode).toBe(409);
    expect(await counts()).toEqual({ ...before, devices: before.devices + 1, events: before.events + 1 });
  });

  it("leaves the request awaiting and the World unchanged when applying fails", async () => {
    const { credential } = await connect();
    const id = await draftMate(credential, ids.freeDevice);
    // Another Mate takes the device before the Administrator decides.
    await pool.query("INSERT INTO app.mate (id, organization_id, environment_id, display_name, profile, continuity) VALUES ($1, $2, $3, 'Rival', '{}'::jsonb, '{}'::jsonb)", [ids.rival, ids.organization, ids.world]);
    await pool.query("INSERT INTO app.embodiment (organization_id, environment_id, mate_id, provider_id) VALUES ($1, $2, $3, $4)", [ids.organization, ids.world, ids.rival, ids.freeDevice]);
    const before = await counts();
    const response = await approve(id);
    expect(response.statusCode).toBe(409);
    expect((response.json() as { message: string }).message.length).toBeGreaterThan(0);
    expect(await counts()).toEqual(before);
    expect(await status(id)).toEqual({ status: "awaiting_decision", decided_by_user_id: null });
    expect((await list()).requests.map((request) => request.id)).toEqual([id]);
  });

  it("lets a Mate draft naming a device pass after the device was approved", async () => {
    const { credential } = await connect();
    await approve(await draftDevice(credential, "Garage cam"));
    const created = (await pool.query("SELECT id FROM app.provider WHERE organization_id = $1 AND display_alias = 'Garage cam'", [ids.organization])).rows[0].id as string;
    const mateId = await draftMate(credential, created, "Garage Pip");
    expect((await approve(mateId)).statusCode).toBe(200);
    expect((await pool.query("SELECT provider_id FROM app.embodiment WHERE organization_id = $1 AND provider_id = $2", [ids.organization, created])).rowCount).toBe(1);
  });

  it("refuses an Observer, an Operator and an Agent Client credential on both routes", async () => {
    const { credential } = await connect();
    const id = await draftDevice(credential);
    const found = (await list()).requests[0]!;
    const before = await counts();
    for (const who of ["observer", "operator"]) {
      expect((await list(who)).response.statusCode).toBe(403);
      expect((await decide(id, { decision: "approve", revision: found.revision, digest: found.digest }, who)).statusCode).toBe(403);
      expect((await decide(id, { decision: "decline" }, who)).statusCode).toBe(403);
    }
    const asAgent = { authorization: `Bearer ${credential}` };
    expect((await api.inject({ method: "GET", url: base, headers: asAgent })).statusCode).toBeGreaterThanOrEqual(400);
    const agentDecision = await api.inject({ method: "POST", url: `${base}/${id}/decision`, headers: asAgent, payload: { decision: "approve", revision: found.revision, digest: found.digest } });
    expect(agentDecision.statusCode).toBeGreaterThanOrEqual(400);
    expect((await api.inject({ method: "GET", url: base })).statusCode).toBeGreaterThanOrEqual(400);
    expect(await counts()).toEqual(before);
    expect((await status(id)).status).toBe("awaiting_decision");
  });

  it("cannot approve a revoked connection's request, but can decline it, and the list shows the state", async () => {
    const { credential, connectionId } = await connect();
    const id = await draftDevice(credential);
    await connections.revoke(adminSession, { connectionId, environmentId: ids.world });
    expect((await list()).requests).toEqual([expect.objectContaining({ id, connectionState: "revoked" })]);
    const before = await counts();
    const response = await approve(id);
    expect(response.statusCode).toBe(409);
    expect((response.json() as { message: string }).message).toContain("connection revoked");
    expect(await counts()).toEqual(before);
    expect((await status(id)).status).toBe("awaiting_decision");
    expect((await decide(id, { decision: "decline" })).statusCode).toBe(200);
    expect((await status(id)).status).toBe("declined");
    expect((await counts()).devices).toBe(before.devices);
  });

  it("cannot approve an expired connection's request", async () => {
    const { credential, connectionId } = await connect();
    const id = await draftDevice(credential);
    await pool.query("UPDATE app.agent_connection SET created_at = now() - interval '2 hours', expires_at = now() - interval '1 minute' WHERE id = $1", [connectionId]);
    expect((await list()).requests).toEqual([expect.objectContaining({ id, connectionState: "expired" })]);
    const before = await counts();
    const response = await approve(id);
    expect(response.statusCode).toBe(409);
    expect((response.json() as { message: string }).message).toContain("connection expired");
    expect(await counts()).toEqual(before);
  });

  it("lets two approvals of different proposals from one connection run at once, with consecutive event sequences", async () => {
    const { credential, connectionId } = await connect();
    const first = await draftDevice(credential, "Cam one");
    const second = await draftDevice(credential, "Cam two");
    const found = (await list()).requests;
    const body = (id: string) => {
      const request = found.find((item) => item.id === id)!;
      return { decision: "approve", revision: request.revision, digest: request.digest };
    };
    const responses = await Promise.all([decide(first, body(first)), decide(second, body(second))]);
    expect(responses.map((response) => response.statusCode)).toEqual([200, 200]);
    const sequences = (await pool.query<{ sequence: number }>(
      "SELECT sequence FROM app.agent_security_event WHERE connection_id = $1 AND event_kind = 'review_request_decided' ORDER BY sequence", [connectionId])).rows.map((row) => row.sequence);
    expect(sequences).toHaveLength(2);
    expect(sequences[1]).toBe(sequences[0]! + 1);
  });

  it("ends an approval racing the agent replacing the same proposal with one winner and no database error", async () => {
    const { credential } = await connect();
    for (let round = 0; round < 6; round += 1) {
      const id = await draftDevice(credential, `Race cam ${round}`);
      const found = (await list()).requests.find((request) => request.id === id)!;
      const [decision, replacement] = await Promise.all([
        decide(id, { decision: "approve", revision: found.revision, digest: found.digest }),
        tools.run({ credential, args: {
          tool: "draft_device_setup", model: CAMERA_MODEL, alias: `Race cam ${round} v2`, parts: [], placement: null, gatewayId: null, replacesReviewRequestId: id,
        } as SetupToolArguments }),
      ]);
      expect([200, 409]).toContain(decision.statusCode);
      const replaced = replacement.outcome === "ok";
      // Exactly one of them won.
      expect(decision.statusCode === 200).toBe(!replaced);
      expect((await status(id)).status).toBe(replaced ? "superseded" : "approved");
      await pool.query("DELETE FROM app.review_request WHERE organization_id = $1", [ids.organization]);
    }
  });

  it("declines a request, records it, and refuses a second decision", async () => {
    const { credential } = await connect();
    const id = await draftDevice(credential);
    const before = await counts();
    expect((await decide(id, { decision: "decline" })).statusCode).toBe(200);
    expect(await status(id)).toEqual({ status: "declined", decided_by_user_id: ids.admin });
    expect(await counts()).toEqual({ ...before, events: before.events + 1 });
    expect((await decide(id, { decision: "decline" })).statusCode).toBe(409);
  });
});
