/**
 * Maker-facing Agent access API (task 7.4). Runs only when POSTGRES_TEST_DATABASE_URL
 * points at an isolated PostgreSQL with every migration applied. Requests go
 * through the real Fastify routes, the real Membership rows and the real
 * group 3 and group 5 services; only the Supabase token check is a fixture.
 */
import { randomBytes, randomUUID } from "node:crypto";

import {
  AgentAccessService,
  AgentConnectionService,
  AgentTenantTransactionRunner,
  PgTenantTransactionRunner,
  createCredentialPepper,
} from "@dead-reckoning/postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { AgentAccessManagement } from "./agent-access.js";
import { createApi } from "./app.js";
import { LocalMissionControlService } from "./mission-control.js";
import { PgWorldDirectory, UserWorldsService, type SessionVerifier } from "./user-worlds.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describePostgres = databaseUrl ? describe : describe.skip;

const ids = Object.freeze({
  organization: "77000000-0000-4000-8000-000000000001",
  world: "77000000-0000-4000-8000-000000000002",
  otherOrganization: "77000000-0000-4000-8000-000000000003",
  foreignWorld: "77000000-0000-4000-8000-000000000004",
  admin: "77000000-0000-4000-8000-000000000011",
  secondAdmin: "77000000-0000-4000-8000-000000000012",
  operator: "77000000-0000-4000-8000-000000000013",
  observer: "77000000-0000-4000-8000-000000000014",
  inactive: "77000000-0000-4000-8000-000000000015",
  foreign: "77000000-0000-4000-8000-000000000016",
});
const subjects: Record<string, string> = {
  "token-admin": "agent-web-admin",
  "token-second-admin": "agent-web-second-admin",
  "token-operator": "agent-web-operator",
  "token-observer": "agent-web-observer",
  "token-inactive": "agent-web-inactive",
  "token-foreign": "agent-web-foreign",
};
const verifier: SessionVerifier = {
  verify: async (token) => {
    const subject = subjects[token];
    if (subject === undefined) throw new Error("bad token");
    return { subject };
  },
};
const as = (who: string) => ({ authorization: `Bearer token-${who}` });
type Created = { connectionId: string; rawCredential: { status: string; value: string }; setupInstructions: Record<string, unknown> };
const HOUR = 60 * 60 * 1000;
const TOKEN_PATTERN = /anm1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/u;

async function removeFixture(pool: Pool): Promise<void> {
  const orgs = [[ids.organization, ids.otherOrganization]];
  for (const table of ["agent_security_event", "agent_credential", "agent_connection_permission", "agent_connection", "membership", "environment"]) {
    await pool.query(`DELETE FROM app.${table} WHERE organization_id = ANY($1::uuid[])`, orgs);
  }
  await pool.query("DELETE FROM app.app_user WHERE auth_subject LIKE 'agent-web-%'");
  await pool.query("DELETE FROM app.organization WHERE id = ANY($1::uuid[])", orgs);
}

async function createFixture(pool: Pool): Promise<void> {
  await removeFixture(pool);
  await pool.query("INSERT INTO app.organization (id, name) VALUES ($1, 'Web Org'), ($2, 'Web Other Org')", [ids.organization, ids.otherOrganization]);
  await pool.query(
    "INSERT INTO app.environment (id, organization_id, name) VALUES ($1, $2, 'Web World'), ($3, $4, 'Web Foreign World')",
    [ids.world, ids.organization, ids.foreignWorld, ids.otherOrganization],
  );
  for (const [key, id] of [["admin", ids.admin], ["second-admin", ids.secondAdmin], ["operator", ids.operator], ["observer", ids.observer], ["inactive", ids.inactive], ["foreign", ids.foreign]] as const) {
    await pool.query("INSERT INTO app.app_user (id, auth_subject) VALUES ($1, $2)", [id, `agent-web-${key}`]);
  }
  await pool.query(
    `INSERT INTO app.membership (organization_id, user_id, role) VALUES
       ($1, $2, 'administrator'), ($1, $3, 'administrator'), ($1, $4, 'operator'), ($1, $5, 'observer'), ($1, $6, 'administrator')`,
    [ids.organization, ids.admin, ids.secondAdmin, ids.operator, ids.observer, ids.inactive],
  );
  await pool.query("INSERT INTO app.membership (organization_id, user_id, role) VALUES ($1, $2, 'administrator')", [ids.otherOrganization, ids.foreign]);
  await pool.query("UPDATE app.membership SET status = 'inactive' WHERE user_id = $1", [ids.inactive]).catch(() => undefined);
}

describePostgres("maker-facing Agent access API", () => {
  const pool = new Pool({ connectionString: databaseUrl, max: 8 });
  const pepper = createCredentialPepper(randomBytes(32).toString("base64"));
  const runner = new PgTenantTransactionRunner(pool);
  const connections = new AgentConnectionService({ runner, pepper });
  const access = new AgentAccessService({ runner, agentRunner: new AgentTenantTransactionRunner({ pool, pepper }), connections });
  const users = new UserWorldsService(verifier, new PgWorldDirectory(pool), runner);
  const api = createApi({
    missionControl: new LocalMissionControlService(),
    users,
    agentAccess: new AgentAccessManagement((token, environmentId) => users.membershipOf(token, environmentId), connections, access),
    publicConfig: { supabaseUrl: "https://example.supabase.co", supabasePublishableKey: "sb_publishable_test" },
    publicOrigin: "https://animates.test",
  });
  const base = `/api/worlds/${ids.world}/agent-connections`;
  const expiry = (ms = HOUR) => new Date(Date.now() + ms).toISOString();
  const setup = (overrides: Record<string, unknown> = {}) => ({
    agentName: "  Kiro laptop  ", permissions: ["inspect_registry"], credentialExpiresAt: expiry(), ...overrides,
  });

  async function create(who = "admin", overrides: Record<string, unknown> = {}) {
    const response = await api.inject({
      method: "POST", url: base, headers: as(who),
      payload: { ...setup(), setupSubmissionId: randomUUID(), ...overrides },
    });
    return { response, body: response.json() as Created };
  }

  beforeAll(async () => { await createFixture(pool); });
  beforeEach(async () => {
    for (const table of ["agent_security_event", "agent_credential", "agent_connection_permission", "agent_connection"]) {
      await pool.query(`DELETE FROM app.${table} WHERE organization_id = ANY($1::uuid[])`, [[ids.organization, ids.otherOrganization]]);
    }
    await pool.query("UPDATE app.membership SET role = 'administrator' WHERE user_id = $1", [ids.secondAdmin]);
  });
  afterAll(async () => { await api.close(); await removeFixture(pool); await pool.end(); });

  it("validates a setup, then an Administrator confirms it and gets the credential once, with no-store", async () => {
    const check = await api.inject({ method: "POST", url: `${base}/validate`, headers: as("admin"), payload: setup() });
    expect(check.statusCode).toBe(200);
    const confirmation = check.json();
    expect(confirmation.summary).toMatchObject({ agentName: "Kiro laptop", world: { id: ids.world, name: "Web World" }, permissions: ["inspect_registry"] });
    expect((await pool.query("SELECT 1 FROM app.agent_connection WHERE organization_id = $1", [ids.organization])).rowCount).toBe(0);

    const created = await create("admin", { setupSubmissionId: confirmation.setupSubmissionId });
    expect(created.response.statusCode).toBe(201);
    expect(created.response.headers["cache-control"]).toBe("no-store");
    expect(created.body.rawCredential.status).toBe("display_once");
    expect(created.body.rawCredential.value).toMatch(TOKEN_PATTERN);
    expect(created.body.setupInstructions).toMatchObject({
      environmentVariable: "ANIMATES_AGENT_TOKEN", endpoint: "https://animates.test/mcp", authorizationHeaderTemplate: "Bearer ${ANIMATES_AGENT_TOKEN}",
    });

    // A retry of the same submission returns the connection and no secret.
    const retry = await create("admin", { setupSubmissionId: confirmation.setupSubmissionId });
    expect(retry.body.rawCredential).toEqual({ status: "omitted", reason: "already_delivered_or_unavailable" });
    expect(JSON.stringify(retry.body)).not.toContain(created.body.rawCredential.value);
  });

  it("returns field-safe validation errors and creates nothing", async () => {
    const bad = await api.inject({
      method: "POST", url: `${base}/validate`, headers: as("admin"),
      payload: { agentName: "   ", permissions: [], credentialExpiresAt: expiry(30_000) },
    });
    expect(bad.statusCode).toBe(400);
    expect(Object.keys(bad.json().fields).sort()).toEqual(["agentName", "credentialExpiresAt", "permissions"]);
    const wildcard = await create("admin", { permissions: ["*"] });
    expect(wildcard.response.statusCode).toBe(400);
    expect((await pool.query("SELECT 1 FROM app.agent_connection WHERE organization_id = $1", [ids.organization])).rowCount).toBe(0);
  });

  it("never returns the raw credential from list, view, revoke, retry or error responses", async () => {
    const created = await create();
    const secret = created.body.rawCredential.value as string;
    const id = created.body.connectionId as string;
    const responses = [
      await api.inject({ method: "GET", url: base, headers: as("admin") }),
      await api.inject({ method: "GET", url: `${base}/${id}`, headers: as("admin") }),
      await api.inject({ method: "GET", url: `${base}/${id}`, headers: as("operator") }),
      await api.inject({ method: "POST", url: `${base}/${id}/revoke`, headers: as("admin"), payload: {} }),
      await api.inject({ method: "POST", url: `${base}/${id}/rotate`, headers: as("admin"), payload: { rotationRequestId: randomUUID(), credentialExpiresAt: expiry() } }),
      await api.inject({ method: "POST", url: base, headers: as("observer"), payload: setup() }),
    ];
    for (const response of responses) {
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.body).not.toContain(secret);
      expect(response.body).not.toMatch(TOKEN_PATTERN);
    }
  });

  it("shows owner, grants, 'Never used', and events in order to the owner", async () => {
    const created = await create();
    const list = (await api.inject({ method: "GET", url: base, headers: as("admin") })).json();
    expect(list.endpoint).toBe("https://animates.test/mcp");
    const entry = list.connections[0];
    expect(entry.status).toBe("available");
    expect(entry.connection.owner.userId).toBe(ids.admin);
    expect(entry.connection.canManage).toBe(true);
    expect(entry.connection.manifest).toMatchObject({
      connectionId: created.body.connectionId, state: "active", lastSuccessfulUseAt: null, lastSuccessfulUseLabel: "Never used", approvalsGranted: false,
      permissions: [{ id: "inspect_registry", grant: "granted", availability: "implemented" }],
    });
    expect(entry.connection.securityEvents.map((event: { eventKind: string }) => event.eventKind)).toEqual(["connection_created", "connection_activated"]);
    // Maker events carry no ids or idempotency keys.
    expect(Object.keys(entry.connection.securityEvents[0]).sort()).toEqual(["actorKind", "eventKind", "eventTime", "outcomeCategory", "sequence"]);
  });

  it("rotates once-only: the new credential differs, a retry omits it, and the old digest is invalid", async () => {
    const created = await create();
    const id = created.body.connectionId as string;
    const rotationRequestId = randomUUID();
    const rotate = () => api.inject({ method: "POST", url: `${base}/${id}/rotate`, headers: as("admin"), payload: { rotationRequestId, credentialExpiresAt: expiry(2 * HOUR) } });
    const first = (await rotate()).json();
    expect(first.rawCredential.status).toBe("display_once");
    expect(first.rawCredential.value).not.toBe(created.body.rawCredential.value);
    const again = (await rotate()).json();
    expect(again.rawCredential.status).toBe("omitted");
    const events = (await pool.query("SELECT event_kind FROM app.agent_security_event WHERE connection_id = $1 ORDER BY sequence", [id])).rows.map((row) => row.event_kind);
    expect(events).toEqual(["connection_created", "connection_activated", "credential_rotated"]);
  });

  it("lets another Administrator of the Organization inspect and revoke, and revocation is idempotent", async () => {
    const created = await create("admin");
    const id = created.body.connectionId as string;
    const seen = (await api.inject({ method: "GET", url: base, headers: as("second-admin") })).json();
    expect(seen.connections).toHaveLength(1);
    const revoke = () => api.inject({ method: "POST", url: `${base}/${id}/revoke`, headers: as("second-admin"), payload: {} });
    const first = await revoke();
    expect(first.statusCode).toBe(200);
    expect(first.json().connection.manifest.state).toBe("revoked");
    expect(first.json().connection.canManage).toBe(false);
    expect((await revoke()).statusCode).toBe(200);
    const events = (await pool.query("SELECT event_kind FROM app.agent_security_event WHERE connection_id = $1 AND event_kind = 'connection_revoked'", [id])).rowCount;
    expect(events).toBe(1);
    // A revoked connection keeps its history in the list and cannot be rotated.
    expect((await api.inject({ method: "GET", url: base, headers: as("admin") })).json().connections[0].connection.manifest.state).toBe("revoked");
    const rotate = await api.inject({ method: "POST", url: `${base}/${id}/rotate`, headers: as("admin"), payload: { rotationRequestId: randomUUID(), credentialExpiresAt: expiry() } });
    expect(rotate.statusCode).toBe(409);
  });

  it("changes an active connection's permissions with one event, and the agent's next request uses them", async () => {
    const created = await create("admin", { permissions: ["inspect_registry"] });
    const id = created.body.connectionId as string;
    const change = (permissions: unknown) => api.inject({ method: "POST", url: `${base}/${id}/permissions`, headers: as("admin"), payload: { permissions } });
    const changed = await change(["inspect_world_setup", "read_channel"]);
    expect(changed.statusCode).toBe(200);
    expect(changed.body).not.toMatch(TOKEN_PATTERN);
    expect(changed.json().connection.manifest.permissions.map((item: { id: string }) => item.id).sort()).toEqual(["inspect_world_setup", "read_channel"]);
    // Saving the same set again changes nothing and records nothing.
    expect((await change(["read_channel", "inspect_world_setup"])).statusCode).toBe(200);
    const events = (await pool.query("SELECT event_kind FROM app.agent_security_event WHERE connection_id = $1 ORDER BY sequence", [id])).rows.map((row) => row.event_kind);
    expect(events).toEqual(["connection_created", "connection_activated", "permissions_changed"]);
    // The agent's own view of its access follows at once.
    const introspected = await access.introspect({ credential: created.body.rawCredential.value });
    expect(introspected.outcome).toBe("ok");
    if (introspected.outcome === "ok") {
      expect(introspected.authorization.grantedPermissions.slice().sort()).toEqual(["inspect_world_setup", "read_channel"]);
    }
    // An empty or unknown set is refused and changes nothing.
    expect((await change([])).statusCode).toBe(400);
    expect((await change(["everything"])).statusCode).toBe(400);
    expect((await pool.query("SELECT permission FROM app.agent_connection_permission WHERE connection_id = $1 ORDER BY permission", [id])).rows.map((row) => row.permission))
      .toEqual(["inspect_world_setup", "read_channel"]);
  });

  it("moves an active connection's expiry without a new credential, within 1 minute to 30 days", async () => {
    const created = await create();
    const id = created.body.connectionId as string;
    const later = new Date(Date.now() + 10 * 24 * HOUR);
    later.setMilliseconds(0);
    const moved = await api.inject({ method: "POST", url: `${base}/${id}/expiry`, headers: as("admin"), payload: { credentialExpiresAt: later.toISOString() } });
    expect(moved.statusCode).toBe(200);
    expect(moved.json().connection.manifest.credentialExpiresAt).toBe(later.toISOString());
    const credential = (await pool.query("SELECT expires_at, generation FROM app.agent_credential WHERE connection_id = $1 AND invalidated_at IS NULL", [id])).rows;
    expect(credential).toHaveLength(1);
    expect((credential[0].expires_at as Date).toISOString()).toBe(later.toISOString());
    expect(credential[0].generation).toBe(1);
    // The same credential still works.
    const introspected = await access.introspect({ credential: created.body.rawCredential.value });
    expect(introspected.outcome).toBe("ok");
    if (introspected.outcome === "ok") expect(introspected.authorization.credentialExpiresAt.toISOString()).toBe(later.toISOString());
    for (const bad of [expiry(-HOUR), expiry(31 * 24 * HOUR), "not a date"]) {
      expect((await api.inject({ method: "POST", url: `${base}/${id}/expiry`, headers: as("admin"), payload: { credentialExpiresAt: bad } })).statusCode).toBe(400);
    }
    // Never past 30 days from when the credential was issued: a key issued 20 days ago can't move to 29 days from now.
    await pool.query("ALTER TABLE app.agent_credential DISABLE TRIGGER agent_credential_immutable");
    try {
      await pool.query("UPDATE app.agent_credential SET issued_at = now() - interval '20 days' WHERE connection_id = $1", [id]);
    } finally {
      await pool.query("ALTER TABLE app.agent_credential ENABLE TRIGGER agent_credential_immutable");
    }
    const tooFar = await api.inject({ method: "POST", url: `${base}/${id}/expiry`, headers: as("admin"), payload: { credentialExpiresAt: expiry(29 * 24 * HOUR) } });
    expect(tooFar.statusCode).toBe(400);
    expect(tooFar.json().fields.credentialExpiresAt).toMatch(/Rotate it/u);
    const events = (await pool.query("SELECT event_kind FROM app.agent_security_event WHERE connection_id = $1 ORDER BY sequence", [id])).rows.map((row) => row.event_kind);
    expect(events).toEqual(["connection_created", "connection_activated", "credential_expiry_changed"]);
  });

  it("deletes only an inactive connection from the list, keeps its history, and refuses changes after revoke", async () => {
    const created = await create();
    const id = created.body.connectionId as string;
    const remove = () => api.inject({ method: "DELETE", url: `${base}/${id}`, headers: as("admin") });
    expect((await remove()).statusCode).toBe(409);
    expect((await api.inject({ method: "GET", url: base, headers: as("admin") })).json().connections[0].connection.canDelete).toBe(false);
    await api.inject({ method: "POST", url: `${base}/${id}/revoke`, headers: as("admin"), payload: {} });
    expect((await api.inject({ method: "POST", url: `${base}/${id}/permissions`, headers: as("admin"), payload: { permissions: ["inspect_world_setup"] } })).statusCode).toBe(409);
    expect((await api.inject({ method: "POST", url: `${base}/${id}/expiry`, headers: as("admin"), payload: { credentialExpiresAt: expiry() } })).statusCode).toBe(409);
    expect((await api.inject({ method: "GET", url: base, headers: as("admin") })).json().connections[0].connection.canDelete).toBe(true);
    expect((await remove()).statusCode).toBe(200);
    expect((await remove()).statusCode).toBe(200);
    expect((await api.inject({ method: "GET", url: base, headers: as("admin") })).json().connections).toEqual([]);
    // The record and every event stay, with one deletion event.
    expect((await pool.query("SELECT removed_at FROM app.agent_connection WHERE id = $1", [id])).rows[0].removed_at).not.toBeNull();
    const events = (await pool.query("SELECT event_kind FROM app.agent_security_event WHERE connection_id = $1 ORDER BY sequence", [id])).rows.map((row) => row.event_kind);
    expect(events).toEqual(["connection_created", "connection_activated", "connection_revoked", "connection_removed"]);
    // Its history still reads as a revoked connection.
    const read = await api.inject({ method: "GET", url: `${base}/${id}`, headers: as("admin") });
    expect(read.statusCode).toBe(200);
    expect(read.json().status).toBe("available");
    expect(read.json().connection.manifest.state).toBe("revoked");
    expect(read.json().connection.securityEvents.map((event: { eventKind: string }) => event.eventKind)).toContain("connection_removed");
  });

  it("deletes a connection that lapsed, finalizing its expiry first", async () => {
    const created = await create();
    const id = created.body.connectionId as string;
    await pool.query("ALTER TABLE app.agent_credential DISABLE TRIGGER agent_credential_immutable");
    try {
      await pool.query("UPDATE app.agent_connection SET expires_at = now() - interval '1 minute' WHERE id = $1", [id]);
      await pool.query(
        "UPDATE app.agent_credential SET issued_at = now() - interval '2 hours', expires_at = now() - interval '1 minute' WHERE connection_id = $1",
        [id],
      );
    } finally {
      await pool.query("ALTER TABLE app.agent_credential ENABLE TRIGGER agent_credential_immutable");
    }
    expect((await api.inject({ method: "DELETE", url: `${base}/${id}`, headers: as("admin") })).statusCode).toBe(200);
    const events = (await pool.query("SELECT event_kind FROM app.agent_security_event WHERE connection_id = $1 ORDER BY sequence", [id])).rows.map((row) => row.event_kind);
    expect(events).toEqual(["connection_created", "connection_activated", "connection_expired", "connection_removed"]);
  });

  it("denies Operators, Observers, inactive members, and foreign Organizations", async () => {
    const created = await create();
    const id = created.body.connectionId as string;
    for (const who of ["operator", "observer"]) {
      expect((await api.inject({ method: "POST", url: `${base}/validate`, headers: as(who), payload: setup() })).statusCode).toBe(403);
      expect((await api.inject({ method: "POST", url: base, headers: as(who), payload: { ...setup(), setupSubmissionId: randomUUID() } })).statusCode).toBe(403);
      expect((await api.inject({ method: "POST", url: `${base}/${id}/rotate`, headers: as(who), payload: { rotationRequestId: randomUUID(), credentialExpiresAt: expiry() } })).statusCode).toBe(403);
      expect((await api.inject({ method: "POST", url: `${base}/${id}/revoke`, headers: as(who), payload: {} })).statusCode).toBe(403);
      expect((await api.inject({ method: "POST", url: `${base}/${id}/permissions`, headers: as(who), payload: { permissions: ["inspect_world_setup"] } })).statusCode).toBe(403);
      expect((await api.inject({ method: "POST", url: `${base}/${id}/expiry`, headers: as(who), payload: { credentialExpiresAt: expiry(2 * HOUR) } })).statusCode).toBe(403);
      expect((await api.inject({ method: "DELETE", url: `${base}/${id}`, headers: as(who) })).statusCode).toBe(403);
      // They see only connections they own: none.
      expect((await api.inject({ method: "GET", url: base, headers: as(who) })).json().connections).toEqual([]);
      expect((await api.inject({ method: "GET", url: `${base}/${id}`, headers: as(who) })).statusCode).toBe(404);
    }
    for (const who of ["inactive", "foreign"]) {
      expect((await api.inject({ method: "GET", url: base, headers: as(who) })).statusCode).toBe(404);
      expect((await api.inject({ method: "POST", url: base, headers: as(who), payload: { ...setup(), setupSubmissionId: randomUUID() } })).statusCode).toBe(404);
      expect((await api.inject({ method: "POST", url: `${base}/${id}/revoke`, headers: as(who), payload: {} })).statusCode).toBe(404);
      expect((await api.inject({ method: "POST", url: `${base}/${id}/permissions`, headers: as(who), payload: { permissions: ["inspect_world_setup"] } })).statusCode).toBe(404);
      expect((await api.inject({ method: "POST", url: `${base}/${id}/expiry`, headers: as(who), payload: { credentialExpiresAt: expiry(2 * HOUR) } })).statusCode).toBe(404);
      expect((await api.inject({ method: "DELETE", url: `${base}/${id}`, headers: as(who) })).statusCode).toBe(404);
    }
    // Nothing they tried changed the connection.
    const events = (await pool.query("SELECT event_kind FROM app.agent_security_event WHERE connection_id = $1 ORDER BY sequence", [id])).rows.map((row) => row.event_kind);
    expect(events).toEqual(["connection_created", "connection_activated"]);
    expect((await api.inject({ method: "GET", url: base })).statusCode).toBe(401);
    expect((await api.inject({ method: "GET", url: base, headers: { authorization: "Bearer nope" } })).statusCode).toBe(401);
  });

  it("rechecks authority at the moment of creation: a demoted Administrator creates nothing", async () => {
    await pool.query("UPDATE app.membership SET role = 'observer' WHERE user_id = $1", [ids.secondAdmin]);
    const denied = await create("second-admin");
    expect(denied.response.statusCode).toBe(403);
    expect(denied.response.body).not.toMatch(TOKEN_PATTERN);
    expect((await pool.query("SELECT 1 FROM app.agent_connection WHERE organization_id = $1", [ids.organization])).rowCount).toBe(0);
  });

  it("keeps a connection owner able to view it after losing Administrator, without manage controls", async () => {
    await create("second-admin");
    await pool.query("UPDATE app.membership SET role = 'operator' WHERE user_id = $1", [ids.secondAdmin]);
    const list = (await api.inject({ method: "GET", url: base, headers: as("second-admin") })).json();
    expect(list.connections).toHaveLength(1);
    expect(list.connections[0].connection.canManage).toBe(false);
  });
});
