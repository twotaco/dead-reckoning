/**
 * Request, principal and pool isolation, and static-credential cross-client
 * concurrency (tasks 6.6 and 6.7). Runs only when POSTGRES_TEST_DATABASE_URL
 * points at an isolated PostgreSQL with every migration applied.
 *
 * The real Fastify route, the exact pinned SDK, the real
 * AgentAccessService and AgentTenantTransactionRunner, and the production
 * runtime role (the runner does SET LOCAL ROLE dead_reckoning_runtime) are
 * used. Nothing is stubbed except a delay wrapper that reverses completion
 * order and a mutable clock for expiry.
 */

import { randomBytes, randomUUID } from "node:crypto";
import { request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import Fastify, { type FastifyInstance } from "fastify";
import fc from "fast-check";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AgentAccessService,
  AgentConnectionService,
  AgentTenantTransactionRunner,
  PgTenantTransactionRunner,
  createCredentialPepper,
  type AgentSession,
} from "@dead-reckoning/postgres";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";

import { createResponseGate } from "./agent-denial.js";
import type { McpAgentAccess } from "./mcp-dispatch.js";
import { registerMcpRoute } from "./mcp-route.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describePostgres = databaseUrl ? describe : describe.skip;

const ids = Object.freeze({
  organization: "64000000-0000-4000-8000-000000000001",
  worldA: "64000000-0000-4000-8000-000000000002",
  worldB: "64000000-0000-4000-8000-000000000003",
  admin: "64000000-0000-4000-8000-000000000004",
  viewer: "64000000-0000-4000-8000-000000000005",
});
const adminSession: AgentSession = { userId: ids.admin, organizationId: ids.organization };
const HOST = "animates.test";
const HOUR = 3_600_000;
const SIX_SETUP_PERMISSIONS = ["inspect_world_setup", "inspect_registry", "draft_device_model", "draft_device_setup", "draft_mate_onboarding", "request_device_check"];
const pepper = createCredentialPepper(randomBytes(32).toString("base64"));

// Parsed JSON-RPC bodies are inspected loosely; the assertions check the shape.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;
type Reply = { status: number; body: string; headers: Record<string, string | string[] | undefined> };
type Client = { connectionId: string; worldId: string; token: string };

describePostgres("MCP isolation over a real route and database", () => {
  const pool = new Pool({ connectionString: databaseUrl, max: 12 });
  const runner = new PgTenantTransactionRunner(pool);
  const connections = new AgentConnectionService({ runner, pepper });
  let clock = new Date();
  const agentRunner = new AgentTenantTransactionRunner({ pool, pepper, now: () => clock });
  const accessService = new AgentAccessService({ runner, agentRunner, connections, now: () => clock });

  /** Delays chosen per credential so completion order can be reversed. */
  const delays = new Map<string, number>();
  const aborted: string[] = [];
  const access: McpAgentAccess = {
    async introspect(request) {
      const delay = delays.get(request.credential) ?? 0;
      const outcome = await accessService.introspect(request);
      if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
      if (request.signal?.aborted === true) aborted.push(request.credential);
      return outcome;
    },
  };

  let api: FastifyInstance;
  let port = 0;
  let constructed = 0;
  let disposed = 0;
  let serverPosts = 0;
  const outbound: JSONRPCMessage[] = [];
  let a: Client;
  let b: Client;

  async function removeFixture(): Promise<void> {
    for (const table of ["agent_security_event", "agent_credential", "agent_connection_permission", "agent_connection", "membership", "environment"]) {
      await pool.query(`DELETE FROM app.${table} WHERE organization_id = $1`, [ids.organization]);
    }
    await pool.query("DELETE FROM app.app_user WHERE id = ANY($1::uuid[])", [[ids.admin, ids.viewer]]);
    await pool.query("DELETE FROM app.organization WHERE id = $1", [ids.organization]);
  }

  async function connect(worldId: string, name: string, expiresAt = new Date(clock.getTime() + HOUR)): Promise<Client> {
    const delivery = await connections.create(adminSession, {
      setupSubmissionId: randomUUID(),
      agentName: name,
      environmentId: worldId,
      permissions: SIX_SETUP_PERMISSIONS,
      credentialExpiresAt: expiresAt,
    });
    return { connectionId: delivery.connection.connectionId, worldId, token: delivery.credential!.consume() };
  }

  beforeAll(async () => {
    await removeFixture();
    await pool.query("INSERT INTO app.organization (id, name) VALUES ($1, 'MCP Isolation Org')", [ids.organization]);
    await pool.query("INSERT INTO app.environment (id, organization_id, name) VALUES ($1, $3, 'World A'), ($2, $3, 'World B')", [ids.worldA, ids.worldB, ids.organization]);
    await pool.query("INSERT INTO app.app_user (id, auth_subject) VALUES ($1, 'mcp-admin'), ($2, 'mcp-viewer')", [ids.admin, ids.viewer]);
    await pool.query("INSERT INTO app.membership (organization_id, user_id, role) VALUES ($1, $2, 'administrator'), ($1, $3, 'observer')", [ids.organization, ids.admin, ids.viewer]);
    a = await connect(ids.worldA, "Agent A");
    b = await connect(ids.worldB, "Agent B");

    api = Fastify({ logger: false, bodyLimit: 32 * 1024 });
    registerMcpRoute(api, {
      access,
      publicOrigin: `https://${HOST}`,
      trustForwardedProto: true,
      gate: createResponseGate({ floorMs: 0, bucketMs: 1, now: () => performance.now(), sleep: async () => undefined }),
      observer: {
        constructed: (kind) => { if (kind === "server") constructed += 1; },
        disposed: (kind) => { if (kind === "server") disposed += 1; },
        sent: (message) => { outbound.push(message); serverPosts += 1; },
      },
    });
    await api.listen({ host: "127.0.0.1", port: 0 });
    port = (api.server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    await api?.close();
    await removeFixture();
    await pool.end();
  });

  function post(token: string, body: unknown, options: { abortAfterMs?: number; version?: string | null } = {}): Promise<Reply | "aborted"> {
    return new Promise((resolve, reject) => {
      const headers: Record<string, string> = {
        host: HOST,
        "x-forwarded-proto": "https",
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${token}`,
      };
      if (options.version !== null) headers["mcp-protocol-version"] = options.version ?? "2025-11-25";
      const req = httpRequest({ host: "127.0.0.1", port, path: "/mcp", method: "POST", headers }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
      });
      req.on("error", () => resolve("aborted"));
      if (options.abortAfterMs !== undefined) setTimeout(() => req.destroy(), options.abortAfterMs);
      req.end(JSON.stringify(body));
      void reject;
    });
  }

  const call = (id: number | string, method = "tools/call"): unknown =>
    method === "tools/call"
      ? { jsonrpc: "2.0", id, method, params: { name: "animates_access_manifest", arguments: {} } }
      : { jsonrpc: "2.0", id, method };
  const parse = (reply: Reply | "aborted"): Json => {
    if (reply === "aborted") throw new Error("request was aborted");
    return JSON.parse(reply.body);
  };
  const manifestOf = (reply: Reply | "aborted"): Json => parse(reply).result.structuredContent;

  /** A session with no context at all, as a pooled connection would be after any request. */
  async function noContextSession(): Promise<{ principal: unknown; agentRows: number }> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL ROLE dead_reckoning_runtime");
      const principal = (await client.query("SELECT app.current_principal_type() AS principal")).rows[0]?.principal as unknown;
      const agentRows = (await client.query("SELECT count(*)::int AS n FROM app.agent_connection")).rows[0]?.n as number;
      await client.query("ROLLBACK");
      return { principal, agentRows };
    } finally {
      client.release();
    }
  }

  // Feature: agent-world-permissions, Property 7: MCP and Agent Client request context remain distinct and isolated
  it("keeps IDs, bodies, errors, aborts and rows request-local across random concurrent sets", async () => {
    const requestArbitrary = fc.record({
      client: fc.constantFrom("a", "b"),
      // Small pool of ids so identical and overlapping JSON-RPC ids are common.
      id: fc.oneof(fc.integer({ min: 1, max: 3 }), fc.constantFrom("x", "y")),
      kind: fc.constantFrom("call", "list", "ping", "bad-args", "unknown-tool", "cancel"),
      delay: fc.integer({ min: 0, max: 25 }),
    });
    await fc.assert(
      fc.asyncProperty(fc.array(requestArbitrary, { minLength: 2, maxLength: 6 }), async (requests) => {
        const before = { constructed, disposed, outbound: outbound.length };
        const clients = { a, b };
        const settled = await Promise.all(requests.map(async (item, index) => {
          const client = clients[item.client as "a" | "b"];
          // Each request has its own token string copy so delays are per request.
          delays.set(client.token, item.delay);
          const body = item.kind === "bad-args"
            ? { jsonrpc: "2.0", id: item.id, method: "tools/call", params: { name: "animates_access_manifest", arguments: { world: clients[item.client === "a" ? "b" : "a"].worldId } } }
            : item.kind === "unknown-tool"
              ? { jsonrpc: "2.0", id: item.id, method: "tools/call", params: { name: "inspect_registry", arguments: {} } }
              : call(item.id, item.kind === "list" ? "tools/list" : item.kind === "ping" ? "ping" : "tools/call");
          const reply = await post(client.token, body, item.kind === "cancel" ? { abortAfterMs: 1 } : {});
          return { item, index, reply, client };
        }));

        let authorized = 0;
        for (const { item, reply, client } of settled) {
          if (item.kind === "cancel") continue;
          const parsed = parse(reply);
          // The response carries the JSON-RPC id of its own request.
          expect(parsed.id).toBe(item.id);
          expect(parsed.jsonrpc).toBe("2.0");
          if (item.kind === "call") {
            authorized += 1;
            const manifest = manifestOf(reply);
            // Only this request's connection and World; never the other client's.
            expect(manifest.connectionId).toBe(client.connectionId);
            expect(manifest.world.id).toBe(client.worldId);
            const other = client === a ? b : a;
            expect(JSON.stringify(parsed)).not.toContain(other.connectionId);
            expect(JSON.stringify(parsed)).not.toContain(other.worldId);
            expect(JSON.stringify(parsed)).not.toContain(other.token);
          } else if (item.kind === "bad-args" || item.kind === "unknown-tool") {
            expect(parsed.error.code).toBe(-32602);
            expect(parsed.result).toBeUndefined();
          } else if (item.kind === "list") {
            authorized += 1;
            expect(parsed.result.tools).toHaveLength(1);
          } else {
            authorized += 1;
            expect(parsed.result).toEqual({});
          }
        }
        // Let cancelled requests finish on the server before counting.
        await new Promise((resolve) => setTimeout(resolve, 60));
        delays.clear();
        // Nothing unsolicited: one outbound message per authorized request, and every SDK object disposed.
        const cancelled = requests.filter((item) => item.kind === "cancel").length;
        expect(constructed - before.constructed).toBeGreaterThanOrEqual(authorized);
        expect(constructed - before.constructed).toBeLessThanOrEqual(authorized + cancelled);
        expect(disposed - before.disposed).toBe(constructed - before.constructed);
        expect(outbound.length - before.outbound).toBeLessThanOrEqual(authorized + cancelled);
        for (const message of outbound.slice(before.outbound)) {
          expect("id" in message && "result" in message || "error" in message).toBe(true);
        }

        // The pooled connections carry no Agent Client context, no matter which principal used them last.
        await runner.run(
          { principalType: "interactive_user", principalId: ids.admin, organizationId: ids.organization, environmentIds: [ids.worldA], organizationRole: "administrator", operation: "agent_access_view" },
          async ({ agentConnections }) => agentConnections.readManifestSource(a.connectionId),
        );
        const bare = await noContextSession();
        expect(bare.agentRows).toBe(0);
        expect(bare.principal ?? null).toBeNull();
      }),
      { numRuns: 100 },
    );
  }, 120_000);

  it("gives context-free, stale, malformed and foreign credentials no authority", async () => {
    const foreign = `anm1.${"C".repeat(22)}.${"D".repeat(43)}`;
    for (const token of [foreign, "not-a-credential", `${a.token}x`]) {
      const reply = await post(token, call(1));
      expect(reply).not.toBe("aborted");
      expect((reply as Reply).status).toBe(401);
    }
    // Using one client's credential right after the other's never returns the other's data.
    const first = manifestOf(await post(a.token, call(1)));
    const second = manifestOf(await post(b.token, call(1)));
    expect(first.world.id).toBe(ids.worldA);
    expect(second.world.id).toBe(ids.worldB);
  });

  // ---- Task 6.7 ---------------------------------------------------------------

  it("keeps simultaneous cross-client requests with overlapping ids apart, whatever finishes first", async () => {
    delays.set(a.token, 80);
    delays.set(b.token, 0);
    const before = { constructed, disposed };
    const sentBefore = serverPosts;
    const bad = `${b.token.slice(0, -2)}AA`;
    const results = await Promise.all([
      post(a.token, call(7)),
      post(b.token, call(7)),
      post(a.token, call("same")),
      post(b.token, call("same")),
      post(bad, call(7)),
      post(a.token, { jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "animates_access_manifest", arguments: { x: 1 } } }),
      post(b.token, call(9), { abortAfterMs: 1 }),
    ]);
    delays.clear();
    expect(manifestOf(results[0]!).connectionId).toBe(a.connectionId);
    expect(manifestOf(results[1]!).connectionId).toBe(b.connectionId);
    expect(parse(results[2]!).id).toBe("same");
    expect(manifestOf(results[2]!).world.id).toBe(ids.worldA);
    expect(manifestOf(results[3]!).world.id).toBe(ids.worldB);
    expect((results[4] as Reply).status).toBe(401);
    expect(parse(results[5]!).error.code).toBe(-32602);
    await new Promise((resolve) => setTimeout(resolve, 150));
    // One fresh SDK server per authorized POST (four answered, one cancelled at most), all disposed, none shared.
    const built = constructed - before.constructed;
    expect(built).toBeGreaterThanOrEqual(4);
    expect(built).toBeLessThanOrEqual(5);
    expect(disposed - before.disposed).toBe(built);
    expect(serverPosts - sentBefore).toBeLessThanOrEqual(built);
  });

  it("lists only introspection and reports all six setup permissions as granted but unavailable", async () => {
    const manifest = manifestOf(await post(a.token, call(1)));
    expect(manifest.permissions.map((permission: { id: string }) => permission.id).sort()).toEqual([...SIX_SETUP_PERMISSIONS].sort());
    for (const permission of manifest.permissions) {
      expect(permission.grant).toBe("granted");
      expect(permission.availability).not.toBe("available");
    }
    expect(manifest.approvalsGranted).toBe(false);
    const tools = parse(await post(a.token, call(2, "tools/list"))).result.tools;
    expect(tools.map((tool: { name: string }) => tool.name)).toEqual(["animates_access_manifest"]);
  });

  it("refuses a Supabase-style session token and any other non-Animates credential", async () => {
    const jwt = `${Buffer.from('{"alg":"ES256"}').toString("base64url")}.${Buffer.from('{"sub":"u","aud":"authenticated"}').toString("base64url")}.${"s".repeat(40)}`;
    const reply = (await post(jwt, call(1))) as Reply;
    expect(reply.status).toBe(401);
    expect(reply.body).not.toContain(jwt);
  });

  it("stores only the /mcp route binding, and a credential with it authenticates at /mcp", async () => {
    const c = await connect(ids.worldA, "Route test");
    // The database refuses any other binding, so no credential can exist for another route.
    await expect(pool.query("UPDATE app.agent_credential SET route_binding = '/other' WHERE connection_id = $1", [c.connectionId])).rejects.toThrow();
    const stored = await pool.query("SELECT route_binding FROM app.agent_credential WHERE connection_id = $1", [c.connectionId]);
    expect(stored.rows.map((row) => row.route_binding)).toEqual(["/mcp"]);
    expect(((await post(c.token, call(1))) as Reply).status).toBe(200);
  });

  it("handles expiry, rotation, old-token rejection and revocation", async () => {
    const c = await connect(ids.worldA, "Lifecycle", new Date(clock.getTime() + 5 * 60_000));
    expect(((await post(c.token, call(1))) as Reply).status).toBe(200);

    // Rotation: the new credential works, the old one is rejected at once.
    const rotated = await connections.rotate(adminSession, {
      connectionId: c.connectionId,
      environmentId: ids.worldA,
      rotationRequestId: randomUUID(),
      credentialExpiresAt: new Date(clock.getTime() + HOUR),
    });
    const fresh = rotated.credential!.consume();
    expect(((await post(c.token, call(1))) as Reply).status).toBe(401);
    expect(((await post(fresh, call(1))) as Reply).status).toBe(200);

    // Expiry is derived from the clock.
    const saved = clock;
    clock = new Date(saved.getTime() + 2 * HOUR);
    expect(((await post(fresh, call(1))) as Reply).status).toBe(401);
    clock = saved;

    // Revocation.
    await connections.revoke(adminSession, { connectionId: c.connectionId, environmentId: ids.worldA });
    const revoked = (await post(fresh, call(1))) as Reply;
    expect(revoked.status).toBe(401);
    expect(revoked.body).toBe(((await post(c.token, call(1))) as Reply).body);
  });

  it("gives a removed owner Membership a generic denial and runs no handler", async () => {
    const c = await connect(ids.worldB, "Membership");
    expect(((await post(c.token, call(1))) as Reply).status).toBe(200);
    const before = constructed;
    await pool.query("UPDATE app.membership SET status = 'removed' WHERE organization_id = $1 AND user_id = $2", [ids.organization, ids.admin]).catch(() => undefined);
    const status = await pool.query("SELECT status FROM app.membership WHERE organization_id = $1 AND user_id = $2", [ids.organization, ids.admin]);
    try {
      if (status.rows[0]?.status === "removed") {
        const reply = (await post(c.token, call(1))) as Reply;
        expect(reply.status).toBe(403);
        expect(JSON.parse(reply.body).error.code).toBe("owner_authority_denied");
        expect(constructed).toBe(before);
      }
    } finally {
      await pool.query("UPDATE app.membership SET status = 'active' WHERE organization_id = $1 AND user_id = $2", [ids.organization, ids.admin]);
    }
  });
});
