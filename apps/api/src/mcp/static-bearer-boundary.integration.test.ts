/**
 * The complete static-bearer boundary (tasks 8.1 and 8.2).
 *
 * Everything here goes over real HTTP into the real Fastify app: the web
 * routes (Supabase session fixture, real Membership rows) create, rotate and
 * revoke Agent Connections, and POST /mcp serves the Agent Client with the
 * credential the web response showed once. The database is real, the runtime
 * role is the production one, and every "restart" closes the server and the
 * whole pool and builds new services from nothing but the database and the
 * credential pepper. Only the clock (for expiry) and the Supabase token
 * check are fixtures.
 *
 * Runs only when POSTGRES_TEST_DATABASE_URL points at an isolated PostgreSQL
 * with every migration applied.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";

import {
  AgentAccessService,
  AgentConnectionService,
  AgentTenantTransactionRunner,
  PgTenantTransactionRunner,
  createCredentialPepper,
} from "@dead-reckoning/postgres";
import type { FastifyInstance } from "fastify";
import { Pool } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { AgentAccessManagement } from "../agent-access.js";
import { createApi } from "../app.js";
import { LocalMissionControlService } from "../mission-control.js";
import { PgWorldDirectory, UserWorldsService, type SessionVerifier } from "../user-worlds.js";
import { createResponseGate } from "./agent-denial.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describePostgres = databaseUrl ? describe : describe.skip;

const ids = Object.freeze({
  organization: "88000000-0000-4000-8000-000000000001",
  world: "88000000-0000-4000-8000-000000000002",
  admin: "88000000-0000-4000-8000-000000000011",
  secondAdmin: "88000000-0000-4000-8000-000000000012",
  observer: "88000000-0000-4000-8000-000000000013",
});
const subjects: Record<string, string> = {
  "token-admin": "bearer-e2e-admin",
  "token-second-admin": "bearer-e2e-second-admin",
  "token-observer": "bearer-e2e-observer",
};
const verifier: SessionVerifier = {
  verify: async (token) => {
    const subject = subjects[token];
    if (subject === undefined) throw new Error("bad token");
    return { subject };
  },
};

const HOST = "animates.test";
const ORIGIN = `https://${HOST}`;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const SIX_SETUP_PERMISSIONS = ["inspect_world_setup", "inspect_registry", "draft_device_model", "draft_device_setup", "draft_mate_onboarding", "request_device_check"];
const pepperBase64 = randomBytes(32).toString("base64");
const pepper = createCredentialPepper(pepperBase64);

// Parsed bodies are inspected loosely; the assertions check the shape.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;
type Reply = { status: number; headers: Record<string, string | string[] | undefined>; body: string };
type Exchange = Reply & { method: string; url: string; oneTimeCredential: boolean };

/** One shared, movable clock for the Agent Client side. */
const clock = { now: new Date() };

type Stack = {
  pool: Pool;
  api: FastifyInstance;
  port: number;
  /** SDK servers constructed, which only happens after the whole authorization chain passed. */
  constructed: { count: number };
};

async function buildStack(): Promise<Stack> {
  const pool = new Pool({ connectionString: databaseUrl, max: 6 });
  const runner = new PgTenantTransactionRunner(pool);
  const connections = new AgentConnectionService({ runner, pepper });
  const access = new AgentAccessService({
    runner,
    agentRunner: new AgentTenantTransactionRunner({ pool, pepper, now: () => clock.now }),
    connections,
    now: () => clock.now,
  });
  const users = new UserWorldsService(verifier, new PgWorldDirectory(pool), runner);
  const constructed = { count: 0 };
  const api = createApi({
    missionControl: new LocalMissionControlService(),
    users,
    agentAccess: new AgentAccessManagement((token, environmentId) => users.membershipOf(token, environmentId), connections, access),
    publicConfig: { supabaseUrl: "https://example.supabase.co", supabasePublishableKey: "sb_publishable_test" },
    publicOrigin: ORIGIN,
    mcp: {
      access,
      publicOrigin: ORIGIN,
      trustForwardedProto: true,
      gate: createResponseGate({ floorMs: 0, bucketMs: 1, now: () => performance.now(), sleep: async () => undefined }),
      observer: { constructed: (kind) => { if (kind === "server") constructed.count += 1; }, disposed: () => undefined, sent: () => undefined },
    },
  });
  await api.listen({ host: "127.0.0.1", port: 0 });
  return { pool, api, port: (api.server.address() as AddressInfo).port, constructed };
}

/** Closing the server and the pool leaves nothing but the database and the pepper. */
async function stop(stack: Stack): Promise<void> {
  await stack.api.close();
  await stack.pool.end();
}

async function removeFixture(pool: Pool): Promise<void> {
  for (const table of ["agent_security_event", "agent_credential", "agent_connection_permission", "agent_connection", "membership", "environment"]) {
    await pool.query(`DELETE FROM app.${table} WHERE organization_id = $1`, [ids.organization]);
  }
  await pool.query("DELETE FROM app.app_user WHERE auth_subject LIKE 'bearer-e2e-%'");
  await pool.query("DELETE FROM app.organization WHERE id = $1", [ids.organization]);
}

async function createFixture(pool: Pool): Promise<void> {
  await removeFixture(pool);
  await pool.query("INSERT INTO app.organization (id, name) VALUES ($1, 'Bearer E2E Org')", [ids.organization]);
  await pool.query("INSERT INTO app.environment (id, organization_id, name) VALUES ($1, $2, 'Bearer E2E World')", [ids.world, ids.organization]);
  for (const [key, id] of [["admin", ids.admin], ["second-admin", ids.secondAdmin], ["observer", ids.observer]] as const) {
    await pool.query("INSERT INTO app.app_user (id, auth_subject) VALUES ($1, $2)", [id, `bearer-e2e-${key}`]);
  }
  await pool.query(
    "INSERT INTO app.membership (organization_id, user_id, role) VALUES ($1, $2, 'administrator'), ($1, $3, 'administrator'), ($1, $4, 'observer')",
    [ids.organization, ids.admin, ids.secondAdmin, ids.observer],
  );
}

async function clearConnections(pool: Pool): Promise<void> {
  for (const table of ["agent_security_event", "agent_credential", "agent_connection_permission", "agent_connection"]) {
    await pool.query(`DELETE FROM app.${table} WHERE organization_id = $1`, [ids.organization]);
  }
}

describePostgres("static-bearer boundary, end to end", () => {
  let stack: Stack;
  /** A pool that stays open across restarts, for fixtures and for reading what PostgreSQL holds. */
  const admin = new Pool({ connectionString: databaseUrl, max: 2 });
  const exchanges: Exchange[] = [];
  const logged: string[] = [];
  const spies: Array<{ mockRestore(): void }> = [];

  const base = `/api/worlds/${ids.world}/agent-connections`;
  const expiry = (ms = HOUR) => new Date(Date.now() + ms).toISOString();

  function send(
    method: string,
    path: string,
    headers: Record<string, string>,
    body?: unknown,
    options: { oneTimeCredential?: boolean } = {},
  ): Promise<Reply> {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    return new Promise((resolve, reject) => {
      const req = httpRequest(
        {
          host: "127.0.0.1",
          port: stack.port,
          path,
          method,
          headers: { ...(payload === undefined ? {} : { "content-type": "application/json", "content-length": String(Buffer.byteLength(payload)) }), ...headers },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("end", () => {
            const reply: Reply = { status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") };
            exchanges.push({ ...reply, method, url: path, oneTimeCredential: options.oneTimeCredential === true });
            resolve(reply);
          });
        },
      );
      req.on("error", reject);
      req.end(payload);
    });
  }

  const as = (who: string) => ({ authorization: `Bearer token-${who}` });
  const web = (method: string, path: string, who = "admin", body?: unknown) => send(method, path, as(who), body);

  async function createConnection(overrides: Record<string, unknown> = {}, who = "admin"): Promise<{ connectionId: string; token: string }> {
    const reply = await send("POST", base, as(who), {
      agentName: "Kiro laptop",
      permissions: SIX_SETUP_PERMISSIONS,
      credentialExpiresAt: expiry(),
      setupSubmissionId: randomUUID(),
      ...overrides,
    }, { oneTimeCredential: true });
    expect(reply.status).toBe(201);
    const created = JSON.parse(reply.body) as Json;
    expect(created.rawCredential.status).toBe("display_once");
    return { connectionId: created.connectionId as string, token: created.rawCredential.value as string };
  }

  async function rotate(connectionId: string, rotationRequestId = randomUUID(), who = "admin"): Promise<Reply> {
    return send("POST", `${base}/${connectionId}/rotate`, as(who), { rotationRequestId, credentialExpiresAt: expiry(2 * HOUR) }, { oneTimeCredential: true });
  }

  function mcp(token: string, body: unknown, options: { version?: string | null } = {}): Promise<Reply> {
    const headers: Record<string, string> = {
      host: HOST,
      "x-forwarded-proto": "https",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${token}`,
    };
    if (options.version !== null) headers["mcp-protocol-version"] = options.version ?? "2025-11-25";
    return send("POST", "/mcp", headers, body);
  }

  const rpc = (id: number, method: string, params?: unknown): unknown => ({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) });
  const manifestCall = (id = 1) => rpc(id, "tools/call", { name: "animates_access_manifest", arguments: {} });
  const json = (reply: Reply): Json => JSON.parse(reply.body);
  const manifestOf = (reply: Reply): Json => json(reply).result.structuredContent;

  /** Each successful request moves the clock so last-success times are distinguishable. */
  function tick(): string {
    clock.now = new Date(clock.now.getTime() + 1000);
    return clock.now.toISOString();
  }

  async function restart(): Promise<void> {
    await stop(stack);
    stack = await buildStack();
  }

  async function viewOf(connectionId: string, who = "admin"): Promise<Json> {
    const reply = await web("GET", `${base}/${connectionId}`, who);
    expect(reply.status).toBe(200);
    return json(reply);
  }

  async function dbEvents(connectionId: string): Promise<Array<{ sequence: number; event_kind: string; outcome_category: string | null }>> {
    return (await admin.query(
      "SELECT sequence, event_kind, outcome_category FROM app.agent_security_event WHERE connection_id = $1 ORDER BY sequence",
      [connectionId],
    )).rows;
  }

  beforeAll(async () => {
    await createFixture(admin);
    stack = await buildStack();
  });

  beforeEach(async () => {
    clock.now = new Date();
    exchanges.length = 0;
    logged.length = 0;
    await clearConnections(admin);
    // Capture every line the process writes, so the scans can read what a log shipper would.
    const keep = (...parts: unknown[]) => { logged.push(parts.map((part) => (typeof part === "string" ? part : JSON.stringify(part))).join(" ")); };
    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      spies.push(vi.spyOn(console, method).mockImplementation(keep));
    }
    for (const stream of [process.stdout, process.stderr]) {
      spies.push(vi.spyOn(stream, "write").mockImplementation(((chunk: unknown) => { logged.push(String(chunk)); return true; }) as never));
    }
  });
  afterEach(() => {
    for (const spy of spies.splice(0)) spy.mockRestore();
  });

  afterAll(async () => {
    await stop(stack);
    await removeFixture(admin);
    await admin.end();
  });

  // ---- Task 8.1 -------------------------------------------------------------

  it("runs create, initialize, discovery, introspection, role change, rotation, and restarts from PostgreSQL alone", async () => {
    // Create through the web path: validate, then confirm.
    const check = await web("POST", `${base}/validate`, "admin", { agentName: "Kiro laptop", permissions: SIX_SETUP_PERMISSIONS, credentialExpiresAt: expiry() });
    expect(check.status).toBe(200);
    const { connectionId, token: first } = await createConnection({ setupSubmissionId: json(check).setupSubmissionId });
    expect(first).toMatch(/^anm1\./u);

    // Initialize, initialized notification, tool discovery, introspection.
    const initialized = await mcp(first, rpc(1, "initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "kiro", version: "1" } }), { version: null });
    expect(initialized.status).toBe(200);
    expect(json(initialized).result.protocolVersion).toBe("2025-11-25");
    const notified = await mcp(first, { jsonrpc: "2.0", method: "notifications/initialized" });
    expect(notified.status).toBe(202);
    const listed = await mcp(first, rpc(2, "tools/list"));
    expect(json(listed).result.tools.map((tool: { name: string }) => tool.name)).toEqual(["animates_access_manifest"]);

    // The first introspection shows "Never used" only if no earlier request committed; read what the web view says as the truth.
    const beforeCall = await viewOf(connectionId);
    const firstManifest = manifestOf(await mcp(first, manifestCall(3)));
    expect(firstManifest.connectionId).toBe(connectionId);
    expect(firstManifest.world.id).toBe(ids.world);
    expect(firstManifest.state).toBe("active");
    expect(beforeCall.connection.manifest.state).toBe("active");

    // A last-success time is committed with each success; remember the latest.
    let lastSuccess = (await viewOf(connectionId)).connection.manifest.lastSuccessfulUseAt as string;
    expect(lastSuccess).not.toBeNull();
    expect((await viewOf(connectionId)).connection.manifest.lastSuccessfulUseLabel).toBe(lastSuccess);

    // Restart 1: everything comes back from PostgreSQL.
    await restart();
    expect((await viewOf(connectionId)).connection.manifest.lastSuccessfulUseAt).toBe(lastSuccess);
    tick();
    const afterRestart = await mcp(first, manifestCall(4));
    expect(afterRestart.status).toBe(200);
    expect(manifestOf(afterRestart).connectionId).toBe(connectionId);
    expect(manifestOf(afterRestart).lastSuccessfulUseAt).toBe(lastSuccess);
    lastSuccess = clock.now.toISOString();
    expect((await viewOf(connectionId)).connection.manifest.lastSuccessfulUseAt).toBe(lastSuccess);

    // Current-role change. Introspection needs only an active Observer owner, so a demotion to Observer keeps it
    // working while the owner can no longer manage connections through the web path. Making the Membership
    // inactive denies the connection with no handler run and the last-success time does not move.
    await admin.query("UPDATE app.membership SET role = 'observer' WHERE organization_id = $1 AND user_id = $2", [ids.organization, ids.admin]);
    try {
      tick();
      expect((await mcp(first, manifestCall(5))).status).toBe(200);
      lastSuccess = clock.now.toISOString();
      expect((await web("POST", base, "admin", { agentName: "x", permissions: ["inspect_registry"], credentialExpiresAt: expiry(), setupSubmissionId: randomUUID() })).status).toBe(403);
      expect((await web("POST", `${base}/${connectionId}/revoke`, "admin", {})).status).toBe(403);
    } finally {
      await admin.query("UPDATE app.membership SET role = 'administrator' WHERE organization_id = $1 AND user_id = $2", [ids.organization, ids.admin]);
    }
    const servers = stack.constructed.count;
    await admin.query("UPDATE app.membership SET status = 'inactive' WHERE organization_id = $1 AND user_id = $2", [ids.organization, ids.admin]);
    try {
      tick();
      const denied = await mcp(first, manifestCall(6));
      expect(denied.status).toBe(403);
      expect(json(denied).error.code).toBe("owner_authority_denied");
      expect(stack.constructed.count).toBe(servers);
      expect((await viewOf(connectionId, "second-admin")).connection.manifest.lastSuccessfulUseAt).toBe(lastSuccess);
    } finally {
      await admin.query("UPDATE app.membership SET status = 'active' WHERE organization_id = $1 AND user_id = $2", [ids.organization, ids.admin]);
    }
    tick();
    expect((await mcp(first, manifestCall(7))).status).toBe(200);
    lastSuccess = clock.now.toISOString();

    // Rotation through the web path: the new credential is shown once, the old one stops working at once,
    // and the earlier last-success time stays until the new credential's first success commits.
    const rotationRequestId = randomUUID();
    const rotated = await rotate(connectionId, rotationRequestId);
    expect(rotated.status).toBe(200);
    const second = json(rotated).rawCredential.value as string;
    expect(second).not.toBe(first);
    const lost = await rotate(connectionId, rotationRequestId); // the response was lost: a retry omits the credential
    expect(json(lost).rawCredential).toEqual({ status: "omitted", reason: "already_delivered_or_unavailable" });
    expect((await mcp(first, manifestCall(8))).status).toBe(401);
    expect((await viewOf(connectionId)).connection.manifest.lastSuccessfulUseAt).toBe(lastSuccess);

    // Restart 2: the old credential stays invalid, the new one works.
    await restart();
    expect((await mcp(first, manifestCall(9))).status).toBe(401);
    tick();
    expect((await mcp(second, manifestCall(10))).status).toBe(200);
    lastSuccess = clock.now.toISOString();
    expect((await viewOf(connectionId)).connection.manifest.lastSuccessfulUseAt).toBe(lastSuccess);

    // Lifecycle and event order are exactly what happened, strictly ascending and gapless, and the web view agrees.
    const events = await dbEvents(connectionId);
    expect(events.map((event) => event.sequence)).toEqual(events.map((_, index) => index + 1));
    expect(events.map((event) => event.event_kind)).toEqual([
      "connection_created", "connection_activated", "request_denied", "credential_rotated",
    ]);
    expect(events[2]?.outcome_category).toBe("owner_authority_denied");
    // The maker sees them in event-time order with sequence as the tie-breaker. The fixture clock runs ahead of
    // the database clock, so the denial (earlier sequence) is later in time than the rotation, and the view follows time.
    const inTimeOrder = (await admin.query(
      "SELECT event_kind, sequence FROM app.agent_security_event WHERE connection_id = $1 ORDER BY event_time, sequence", [connectionId],
    )).rows as Array<{ event_kind: string; sequence: number }>;
    const shown = (await viewOf(connectionId)).connection.securityEvents as Array<{ sequence: number; eventKind: string }>;
    expect(shown.map((event) => event.eventKind)).toEqual(inTimeOrder.map((event) => event.event_kind));
    expect(shown.map((event) => event.sequence)).toEqual(inTimeOrder.map((event) => event.sequence));
  }, 60_000);

  it("keeps expiry and its history across a restart", async () => {
    const short = await createConnection({ credentialExpiresAt: expiry(2 * MINUTE) });
    expect((await mcp(short.token, manifestCall())).status).toBe(200);
    const lastSuccess = (await viewOf(short.connectionId)).connection.manifest.lastSuccessfulUseAt as string;

    // Time passes beyond the credential's expiry. Only the stored expiry and the clock decide.
    const real = clock.now;
    clock.now = new Date(real.getTime() + 3 * MINUTE);
    try {
      const expired = await mcp(short.token, manifestCall(2));
      expect(expired.status).toBe(401);
      await restart();
      expect((await mcp(short.token, manifestCall(3))).status).toBe(401);
      // The inactive connection stays in the history with its last success.
      const entry = await viewOf(short.connectionId);
      expect(entry.status).toBe("available");
      expect(entry.connection.manifest.lastSuccessfulUseAt).toBe(lastSuccess);
      expect(entry.connection.canManage).toBe(false);
      expect(entry.connection.manifest.state).toBe("expired");
    } finally {
      clock.now = real;
    }
  }, 60_000);

  it("keeps revocation, its history and its single event across restarts", async () => {
    const live = await createConnection();
    expect((await mcp(live.token, manifestCall())).status).toBe(200);
    const revoked = await web("POST", `${base}/${live.connectionId}/revoke`, "second-admin", {});
    expect(revoked.status).toBe(200);
    expect(json(revoked).connection.manifest.state).toBe("revoked");
    expect((await mcp(live.token, manifestCall(2))).status).toBe(401);
    await restart();
    expect((await mcp(live.token, manifestCall(3))).status).toBe(401);
    expect((await web("POST", `${base}/${live.connectionId}/revoke`, "admin", {})).status).toBe(200);
    expect((await viewOf(live.connectionId)).connection.manifest.state).toBe("revoked");
    expect((await dbEvents(live.connectionId)).map((event) => event.event_kind)).toEqual([
      "connection_created", "connection_activated", "connection_revoked",
    ]);
    // Inactive history stays listed.
    const list = json(await web("GET", base)).connections as Json[];
    expect(list.map((entry) => entry.connectionId)).toContain(live.connectionId);
  }, 60_000);

  describe("unreadable or inconsistent records deny before any tenant World access", () => {
    async function expectDenied(token: string, statuses: number[]): Promise<void> {
      const servers = stack.constructed.count;
      const reply = await mcp(token, manifestCall());
      expect(statuses).toContain(reply.status);
      expect(reply.body).not.toContain("structuredContent");
      expect(reply.body).not.toContain(ids.world);
      // No SDK server was built, so no handler touched the World.
      expect(stack.constructed.count).toBe(servers);
    }

    it("refuses to alter a stored digest and denies a credential with no record", async () => {
      const c = await createConnection();
      // The database refuses any edit of credential metadata, so a digest cannot become unreadable in place.
      await expect(admin.query("UPDATE app.agent_credential SET keyed_digest = '\\x00'::bytea WHERE connection_id = $1", [c.connectionId])).rejects.toThrow(/immutable/u);
      expect((await mcp(c.token, manifestCall())).status).toBe(200);
      // A credential that never existed is denied before any World access.
      await expectDenied(`anm1.${"E".repeat(22)}.${"F".repeat(43)}`, [401]);
    });

    it.each([
      ["membership", "UPDATE app.membership SET status = 'inactive' WHERE organization_id = $1 AND user_id = $2", "UPDATE app.membership SET status = 'active' WHERE organization_id = $1 AND user_id = $2", [ids.organization, ids.admin]],
      ["World", "UPDATE app.environment SET status = 'inactive' WHERE id = $2 AND organization_id = $1", "UPDATE app.environment SET status = 'active' WHERE id = $2 AND organization_id = $1", [ids.organization, ids.world]],
      ["Organization", "UPDATE app.organization SET status = 'inactive' WHERE id = $1 AND $2::uuid IS NOT NULL", "UPDATE app.organization SET status = 'active' WHERE id = $1 AND $2::uuid IS NOT NULL", [ids.organization, ids.admin]],
    ] as const)("denies when the owner's %s is inactive, and recovers when it is restored", async (_label, breakIt, fixIt, params) => {
      const c = await createConnection();
      expect((await mcp(c.token, manifestCall())).status).toBe(200);
      await admin.query(breakIt, [...params]);
      try {
        await expectDenied(c.token, [401, 403]);
      } finally {
        await admin.query(fixIt, [...params]);
      }
      expect((await mcp(c.token, manifestCall(2))).status).toBe(200);
    });

    it("denies a connection state that disagrees with its lifecycle events, or the database refuses the edit", async () => {
      const c = await createConnection();
      let changed = true;
      try {
        await admin.query("UPDATE app.agent_connection SET state = 'revoked' WHERE id = $1", [c.connectionId]);
      } catch {
        changed = false; // the database itself refuses an inconsistent record
      }
      if (changed) await expectDenied(c.token, [401, 403]);
      else expect((await mcp(c.token, manifestCall())).status).toBe(200);
    });

    it("denies when the activation event is missing, or the database refuses the deletion", async () => {
      const c = await createConnection();
      let removed = true;
      try {
        await admin.query("DELETE FROM app.agent_security_event WHERE connection_id = $1 AND event_kind = 'connection_activated'", [c.connectionId]);
      } catch {
        removed = false;
      }
      if (removed) await expectDenied(c.token, [401, 403]);
      else expect((await mcp(c.token, manifestCall())).status).toBe(200);
    });
  });

  // ---- Task 8.2 -------------------------------------------------------------

  it("keeps raw credentials out of every store, log, URL, header and body except the one original response", async () => {
    const tokens = new Set<string>();
    const note = (token: string) => { tokens.add(token); return token; };

    // Successful creation, a lost response retried, a failed creation, a denied creation.
    const submission = randomUUID();
    const c = await createConnection({ setupSubmissionId: submission });
    note(c.token);
    const retry = await send("POST", base, as("admin"), { agentName: "Kiro laptop", permissions: SIX_SETUP_PERMISSIONS, credentialExpiresAt: expiry(), setupSubmissionId: submission }, { oneTimeCredential: true });
    expect(json(retry).rawCredential.status).toBe("omitted");
    expect((await web("POST", base, "admin", { agentName: " ", permissions: ["*"], credentialExpiresAt: "tomorrow", setupSubmissionId: randomUUID() })).status).toBe(400);
    expect((await web("POST", base, "observer", { agentName: "x", permissions: ["inspect_registry"], credentialExpiresAt: expiry(), setupSubmissionId: randomUUID() })).status).toBe(403);

    // Successful, failed and retried Agent Client requests.
    expect((await mcp(c.token, manifestCall(1))).status).toBe(200);
    expect((await mcp(c.token, manifestCall(1))).status).toBe(200);
    const wrongSecret = `${c.token.slice(0, -2)}${c.token.endsWith("AA") ? "BB" : "AA"}`;
    expect((await mcp(wrongSecret, manifestCall(2))).status).toBe(401);
    expect((await mcp(c.token, rpc(3, "tools/call", { name: "inspect_registry", arguments: {} }))).status).toBe(200);
    expect((await mcp(c.token, "not json" as unknown)).status).toBeGreaterThanOrEqual(400);

    // Rotation: success, lost response retried, and an old-credential attempt.
    const rotationRequestId = randomUUID();
    const rotated = await rotate(c.connectionId, rotationRequestId);
    const next = note(json(rotated).rawCredential.value as string);
    await rotate(c.connectionId, rotationRequestId);
    expect((await mcp(c.token, manifestCall(4))).status).toBe(401);
    expect((await mcp(next, manifestCall(5))).status).toBe(200);

    // Revocation and use after revocation.
    expect((await web("POST", `${base}/${c.connectionId}/revoke`, "admin", {})).status).toBe(200);
    expect((await mcp(next, manifestCall(6))).status).toBe(401);
    expect((await rotate(c.connectionId)).status).toBe(409);
    await web("GET", base);
    await web("GET", `${base}/${c.connectionId}`);
    await restart();
    expect((await mcp(next, manifestCall(7))).status).toBe(401);

    expect(tokens.size).toBe(2);
    const secretOf = (token: string) => token.split(".")[2]!;
    for (const token of tokens) expect(token.split(".")).toHaveLength(3);

    // 1. Persisted rows: nothing recoverable in any agent table.
    const stored = (await Promise.all(
      ["agent_connection", "agent_connection_permission", "agent_credential", "agent_security_event"].map(
        async (table) => (await admin.query(`SELECT row_to_json(t)::text AS row FROM app.${table} t WHERE organization_id = $1`, [ids.organization])).rows.map((row) => row.row as string),
      ),
    )).flat().join("\n");
    expect(stored.length).toBeGreaterThan(0);
    // The whole schema's text columns, too: no other table holds a credential.
    const everywhere = (await admin.query("SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'app' AND data_type IN ('text', 'jsonb', 'json', 'character varying', 'bytea')")).rows as Array<{ table_name: string; column_name: string }>;
    const otherTables = [...new Set(everywhere.map((row) => row.table_name))].filter((name) => !name.startsWith("agent_"));
    const dumped: string[] = [];
    for (const table of otherTables) {
      dumped.push((await admin.query(`SELECT COALESCE(string_agg(row_to_json(t)::text, E'\\n'), '') AS rows FROM app.${table} t`)).rows[0]?.rows as string);
    }
    const rest = dumped.join("\n");

    // 2. Everything the server sent or logged, plus URLs.
    const originals = exchanges.filter((exchange) => exchange.oneTimeCredential && exchange.status < 300 && exchange.body.includes("display_once"));
    expect(originals).toHaveLength(2);
    const others = exchanges.filter((exchange) => !originals.includes(exchange));
    const outbound = others.map((exchange) => `${exchange.url}\n${JSON.stringify(exchange.headers)}\n${exchange.body}`).join("\n");
    const originalOutbound = originals.map((exchange) => `${exchange.url}\n${JSON.stringify(exchange.headers)}`).join("\n");
    const logText = logged.join("\n");

    for (const token of tokens) {
      const secret = secretOf(token);
      for (const [label, text] of [["stored rows", stored], ["other tables", rest], ["responses", outbound], ["original headers and urls", originalOutbound], ["logs", logText]] as const) {
        expect(text.includes(token), `${label} holds a raw credential`).toBe(false);
        expect(text.includes(secret), `${label} holds a credential secret`).toBe(false);
        expect(text.includes(Buffer.from(token).toString("hex")), `${label} holds a hex credential`).toBe(false);
        expect(text.includes(Buffer.from(token).toString("base64")), `${label} holds a base64 credential`).toBe(false);
      }
    }
    // Each original body holds its own credential exactly once and the other's never.
    const [firstOriginal, secondOriginal] = originals.map((exchange) => exchange.body);
    expect(firstOriginal!.split(c.token).length - 1).toBe(1);
    expect(firstOriginal).not.toContain(next);
    expect(secondOriginal!.split(next).length - 1).toBe(1);
    expect(secondOriginal).not.toContain(c.token);

    // 3. Nothing private leaks next to it: the pepper, the database address, signed URLs, and context settings.
    const everythingOut = `${outbound}\n${originals.map((exchange) => exchange.body).join("\n")}\n${logText}`;
    for (const canary of [pepperBase64, databaseUrl!, new URL(databaseUrl!).password, "X-Amz-Signature", "X-Amz-Credential", "dead_reckoning_runtime", "app.principal", "app.authorized_agent_connection", "SET LOCAL", "postgres://"]) {
      if (canary === "") continue;
      expect(everythingOut.includes(canary), `output holds ${canary.slice(0, 12)}`).toBe(false);
      expect(stored.includes(canary), `rows hold ${canary.slice(0, 12)}`).toBe(false);
    }
  }, 60_000);

  it("exposes only introspection: no setup, approval, check, action, database, session, SSE or unadvertised capability", async () => {
    const c = await createConnection();
    const initialized = await mcp(c.token, rpc(1, "initialize", { protocolVersion: "2025-11-25", capabilities: { sampling: {}, roots: {} }, clientInfo: { name: "kiro", version: "1" } }), { version: null });
    expect(initialized.status).toBe(200);
    expect(initialized.headers["content-type"]).toMatch(/^application\/json/u);
    expect(initialized.headers["mcp-session-id"]).toBeUndefined();
    expect(json(initialized).result.capabilities).toEqual({ tools: { listChanged: false } });

    const tools = json(await mcp(c.token, rpc(2, "tools/list"))).result.tools as Array<{ name: string; inputSchema: { properties?: Record<string, unknown> } }>;
    expect(tools.map((tool) => tool.name)).toEqual(["animates_access_manifest"]);
    expect(Object.keys(tools[0]!.inputSchema.properties ?? {})).toEqual([]);

    // All six setup operations are granted; two are not built and none is an approval.
    const manifest = manifestOf(await mcp(c.token, manifestCall(3)));
    expect(manifest.permissions.map((permission: { id: string }) => permission.id).sort()).toEqual([...SIX_SETUP_PERMISSIONS].sort());
    for (const permission of manifest.permissions) {
      expect(permission.grant).toBe("granted");
      expect(permission.availability).toBe(
        ["draft_device_model", "request_device_check"].includes(permission.id) ? "unavailable" : "implemented",
      );
    }
    expect(manifest.approvalsGranted).toBe(false);

    // Every other tool name is refused as invalid params and never reaches a handler.
    const servers = stack.constructed.count;
    for (const name of [...SIX_SETUP_PERMISSIONS, "create_world", "update_world", "create_device", "create_mate", "approve", "approve_device_check", "execute_device_check", "run_device_check", "send_action", "move_roomba", "query", "sql", "query_database", "read_file", "shell"]) {
      const reply = await mcp(c.token, rpc(4, "tools/call", { name, arguments: {} }));
      expect(json(reply).error?.code, name).toBe(-32602);
      expect(json(reply).result).toBeUndefined();
    }
    // Arguments, including a World to switch to, are refused on the one tool.
    expect(json(await mcp(c.token, rpc(5, "tools/call", { name: "animates_access_manifest", arguments: { world: randomUUID() } }))).error.code).toBe(-32602);

    // Every other protocol method is not found, whether a client or a server feature.
    for (const method of ["resources/list", "resources/read", "resources/subscribe", "resources/templates/list", "prompts/list", "prompts/get", "completion/complete", "logging/setLevel", "tasks/list", "sampling/createMessage", "elicitation/create", "roots/list"]) {
      const reply = await mcp(c.token, rpc(6, method));
      expect(json(reply).error?.code, method).toBe(-32601);
    }
    // No other notification and no client response is accepted.
    for (const message of [
      { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 1 } },
      { jsonrpc: "2.0", method: "notifications/roots/list_changed" },
      { jsonrpc: "2.0", id: 9, result: {} },
      [rpc(7, "ping"), rpc(8, "ping")],
    ]) {
      expect((await mcp(c.token, message)).status).toBe(400);
    }
    expect(stack.constructed.count - servers).toBe(0);

    // No server-sent-event stream and no protocol session: only POST exists.
    for (const method of ["GET", "DELETE", "PUT", "PATCH"]) {
      const reply = await send(method, "/mcp", { host: HOST, "x-forwarded-proto": "https", accept: "text/event-stream", authorization: `Bearer ${c.token}` });
      expect(reply.status).toBe(405);
      expect(reply.headers.allow).toBe("POST");
      expect(String(reply.headers["content-type"])).not.toContain("event-stream");
    }
    const sseOnly = await send("POST", "/mcp", { host: HOST, "x-forwarded-proto": "https", accept: "text/event-stream", authorization: `Bearer ${c.token}`, "content-type": "application/json", "mcp-protocol-version": "2025-11-25" }, manifestCall(10));
    expect(String(sseOnly.headers["content-type"] ?? "")).not.toContain("event-stream");
    expect(sseOnly.body).not.toMatch(/^event:/mu);

    // The one successful path left no tenant data behind: the manifest names only this connection and World.
    expect(JSON.stringify(manifest)).not.toMatch(/"(?:rawCredential|keyed_digest|lookup_id|secret)"/u);
  }, 60_000);
});
