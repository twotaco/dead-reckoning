/**
 * MCP lifecycle, boundary, credential and capability contract (task 6.5).
 * No database: a fake access port stands in for the Agent runner, so these
 * tests check the HTTP and protocol behavior of POST /mcp itself. A real
 * Fastify server on loopback and raw Node HTTP requests are used so duplicate
 * Authorization headers reach the route exactly as sent.
 */

import { request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { AccessManifest } from "@dead-reckoning/domain";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";

import { createResponseGate, SCOPE_DENIED_RESPONSE, UNAUTHENTICATED_RESPONSE } from "./agent-denial.js";
import type { McpAgentAccess, McpAgentAccessResult } from "./mcp-dispatch.js";
import { registerMcpRoute } from "./mcp-route.js";
import { MCP_MAX_BODY_BYTES } from "./transport-config.js";

const TOKEN = "anm1.AAAAAAAAAAAAAAAAAAAAAA.BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";
const ORIGIN = "https://animates.test";
const HOST = "animates.test";
const OTHER_ORIGIN = "https://service.animates.test";
const OTHER_HOST = "service.animates.test";

const manifest: AccessManifest = Object.freeze({
  generatedAt: "2026-11-14T00:00:00.000Z",
  connectionId: "c0000000-0000-4000-8000-000000000001",
  agentName: "Test agent",
  world: Object.freeze({ id: "c0000000-0000-4000-8000-000000000002", name: "Test World" }),
  state: "active",
  createdAt: "2026-11-13T00:00:00.000Z",
  credentialExpiresAt: "2026-12-13T00:00:00.000Z",
  revokedAt: null,
  lastSuccessfulUseAt: null,
  lastSuccessfulUseLabel: "Never used",
  permissions: Object.freeze([]),
  approvalsGranted: false,
});

// Parsed JSON-RPC bodies are inspected loosely; the assertions check the shape.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;
type Reply = { status: number; headers: Record<string, string | string[] | undefined>; body: string };

describe("POST /mcp contract", () => {
  let api: FastifyInstance;
  let port = 0;
  let result: McpAgentAccessResult = { outcome: "ok", value: manifest };
  let accessCalls = 0;
  let constructed: string[] = [];
  let disposed: string[] = [];
  let sent: JSONRPCMessage[] = [];

  const access: McpAgentAccess = {
    async introspect() {
      accessCalls += 1;
      return result;
    },
  };

  beforeAll(async () => {
    api = Fastify({ logger: false, bodyLimit: 32 * 1024 });
    registerMcpRoute(api, {
      access,
      publicOrigin: ORIGIN,
      alsoAcceptedOrigins: [OTHER_ORIGIN],
      trustForwardedProto: true,
      gate: createResponseGate({ floorMs: 0, bucketMs: 1, now: () => performance.now(), sleep: async () => undefined }),
      observer: {
        constructed: (kind) => constructed.push(kind),
        disposed: (kind) => disposed.push(kind),
        sent: (message) => sent.push(message),
      },
    });
    await api.listen({ host: "127.0.0.1", port: 0 });
    port = (api.server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    await api.close();
  });

  beforeEach(() => {
    result = { outcome: "ok", value: manifest };
    accessCalls = 0;
    constructed = [];
    disposed = [];
    sent = [];
  });

  const without = (name: string, headers: string[]): string[] =>
    headers.filter((_, i, all) => all[i] !== name && all[i - 1] !== name);
  const goodHeaders = (extra: Record<string, string> = {}): string[] => {
    const headers: Record<string, string> = {
      host: HOST,
      "x-forwarded-proto": "https",
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${TOKEN}`,
      "mcp-protocol-version": "2025-11-25",
      ...extra,
    };
    return Object.entries(headers).flat();
  };

  function send(method: string, headers: string[], body?: string | Buffer): Promise<Reply> {
    return new Promise((resolve, reject) => {
      const req = httpRequest({ host: "127.0.0.1", port, path: "/mcp", method, headers }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
      });
      req.on("error", reject);
      req.end(body);
    });
  }

  const rpc = (method: string, params?: unknown, id: number | string = 1): string =>
    JSON.stringify({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) });
  const post = (headers: string[], body: string | Buffer): Promise<Reply> => send("POST", headers, body);
  const initializeBody = (version = "2025-11-25"): string =>
    rpc("initialize", { protocolVersion: version, capabilities: {}, clientInfo: { name: "t", version: "1" } });
  const json = (reply: Reply): Json => JSON.parse(reply.body);

  describe("lifecycle", () => {
    it("runs initialize, initialized and operations with no state between them", async () => {
      const init = await post(without("mcp-protocol-version", goodHeaders()), initializeBody());
      expect(init.status).toBe(200);
      expect(init.headers["content-type"]).toBe("application/json");
      expect(init.headers["mcp-session-id"]).toBeUndefined();
      const initialized = json(init).result;
      expect(initialized.protocolVersion).toBe("2025-11-25");
      // Exact capability snapshot: tools only, no list-change notifications.
      expect(initialized.capabilities).toEqual({ tools: { listChanged: false } });

      const notified = await post(goodHeaders(), JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }));
      expect(notified.status).toBe(202);
      expect(notified.body).toBe("");
      expect(notified.headers["mcp-session-id"]).toBeUndefined();

      const listed = json(await post(goodHeaders(), rpc("tools/list", undefined, 2)));
      expect(listed.id).toBe(2);
      expect(listed.result.tools.map((tool: { name: string }) => tool.name)).toEqual(["animates_access_manifest"]);
      expect(listed.result.tools[0].inputSchema).toEqual({ type: "object", properties: {}, additionalProperties: false });

      const called = json(await post(goodHeaders(), rpc("tools/call", { name: "animates_access_manifest", arguments: {} }, 3)));
      expect(called.id).toBe(3);
      expect(JSON.parse(called.result.content[0].text)).toEqual(manifest);
      expect(called.result.structuredContent).toEqual(manifest);
      expect(accessCalls).toBe(4);
    });

    it("serves an operation-phase message with no prior initialize, from any process", async () => {
      const reply = await post(goodHeaders(), rpc("tools/call", { name: "animates_access_manifest" }));
      expect(reply.status).toBe(200);
      expect(json(reply).result.structuredContent.connectionId).toBe(manifest.connectionId);
      expect((await post(goodHeaders(), rpc("ping"))).status).toBe(200);
    });

    it("negotiates only reviewed versions", async () => {
      for (const [asked, expected] of [["2025-03-26", "2025-03-26"], ["2025-11-25", "2025-11-25"], ["2024-11-05", "2025-11-25"], ["1999-01-01", "2025-11-25"]] as const) {
        const reply = await post(goodHeaders({ "mcp-protocol-version": "2025-11-25" }), initializeBody(asked));
        expect(json(reply).result.protocolVersion).toBe(expected);
      }
    });

    it("requires a supported MCP-Protocol-Version on every message but initialize", async () => {
      const withoutVersion = without("mcp-protocol-version", goodHeaders());
      for (const body of [rpc("ping"), rpc("tools/list"), JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })]) {
        const missing = await post(withoutVersion, body);
        expect(missing.status).toBe(400);
        expect(json(missing).error.code).toBe("unsupported_protocol_version");
      }
      for (const bad of ["2024-11-05", "nonsense", "2025-11-25, 2025-03-26"]) {
        expect((await post(goodHeaders({ "mcp-protocol-version": bad }), rpc("ping"))).status).toBe(400);
      }
      expect(accessCalls).toBe(0);
      // Initialize needs none.
      expect((await post(withoutVersion, initializeBody())).status).toBe(200);
    });

    it("sends exactly one response per request and nothing unsolicited", async () => {
      await post(goodHeaders(), rpc("tools/list", undefined, "abc"));
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({ jsonrpc: "2.0", id: "abc" });
      sent = [];
      await post(goodHeaders(), JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }));
      expect(sent).toHaveLength(0);
    });

    it("builds one fresh server and transport per POST and disposes them all", async () => {
      for (let i = 0; i < 5; i += 1) await post(goodHeaders(), rpc("ping", undefined, i + 1));
      expect(constructed.filter((kind) => kind === "server")).toHaveLength(5);
      expect(constructed.filter((kind) => kind === "transport")).toHaveLength(5);
      expect(disposed.filter((kind) => kind === "server")).toHaveLength(5);
      expect(disposed.filter((kind) => kind === "transport")).toHaveLength(5);
    });
  });

  describe("method and media handling", () => {
    it("answers GET and other methods with 405 and Allow: POST, before any credential or tenant work", async () => {
      for (const method of ["GET", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
        const reply = await send(method, goodHeaders());
        expect(reply.status).toBe(405);
        expect(reply.headers.allow).toBe("POST");
        expect(reply.headers["content-type"]).toBe("application/json");
        expect(reply.headers["mcp-session-id"]).toBeUndefined();
      }
      expect(accessCalls).toBe(0);
      expect(constructed).toEqual([]);
    });

    it("never opens SSE: responses are JSON even when the client prefers an event stream", async () => {
      const reply = await post(goodHeaders({ accept: "text/event-stream, application/json" }), rpc("ping"));
      expect(reply.headers["content-type"]).toBe("application/json");
    });
  });

  describe("public boundary", () => {
    const refused = async (headers: string[], body: string | Buffer, status: number) => {
      const reply = await post(headers, body);
      expect(reply.status).toBe(status);
      expect(accessCalls).toBe(0);
      expect(constructed).toEqual([]);
      expect(reply.body).not.toContain(TOKEN);
      return reply;
    };

    it("requires trusted HTTPS", async () => {
      await refused(goodHeaders({ "x-forwarded-proto": "http" }), rpc("ping"), 400);
      await refused(goodHeaders({ "x-forwarded-proto": "https, http" }), rpc("ping"), 400);
      await refused(without("x-forwarded-proto", goodHeaders()), rpc("ping"), 400);
    });

    it("requires the canonical Host", async () => {
      await refused(goodHeaders({ host: "evil.test" }), rpc("ping"), 400);
      await refused(goodHeaders({ host: "animates.test:8443" }), rpc("ping"), 400);
    });

    it("also accepts the Host and the Origin of each further accepted origin, and nothing else", async () => {
      expect((await post(goodHeaders({ host: OTHER_HOST }), rpc("ping"))).status).toBe(200);
      expect((await post(goodHeaders({ host: OTHER_HOST, origin: OTHER_ORIGIN }), rpc("ping"))).status).toBe(200);
      accessCalls = 0;
      constructed = [];
      await refused(goodHeaders({ host: "service.animates.test:8443" }), rpc("ping"), 400);
      await refused(goodHeaders({ host: "evil.animates.test" }), rpc("ping"), 400);
    });

    it("accepts a missing Origin and the exact allowed Origin, and rejects every other one", async () => {
      expect((await post(goodHeaders({ origin: ORIGIN }), rpc("ping"))).status).toBe(200);
      accessCalls = 0;
      constructed = [];
      for (const origin of ["null", "*", "https://evil.test", `${ORIGIN}/`, "http://animates.test", "not a url", ""]) {
        await refused(goodHeaders({ origin }), rpc("ping"), 403);
      }
    });

    it("requires JSON content and both Accept values", async () => {
      await refused(goodHeaders({ "content-type": "text/plain" }), rpc("ping"), 415);
      await refused(goodHeaders({ "content-type": "application/json; charset=latin1" }), rpc("ping"), 415);
      await refused(goodHeaders({ accept: "application/json" }), rpc("ping"), 406);
      await refused(goodHeaders({ accept: "text/event-stream" }), rpc("ping"), 406);
      await refused(goodHeaders({ accept: "*/*" }), rpc("ping"), 406);
      expect((await post(goodHeaders({ "content-type": "application/json; charset=utf-8" }), rpc("ping"))).status).toBe(200);
    });

    it("rejects an oversized body, bad UTF-8, bad JSON and deep nesting", async () => {
      await refused(goodHeaders(), Buffer.from(`{"jsonrpc":"2.0","id":1,"method":"ping","params":{"x":"${"a".repeat(MCP_MAX_BODY_BYTES)}"}}`), 413);
      await refused(goodHeaders(), Buffer.from([0x7b, 0xff, 0xfe, 0x7d]), 400);
      await refused(goodHeaders(), "{not json", 400);
      await refused(goodHeaders(), "", 400);
      const deep = `{"jsonrpc":"2.0","id":1,"method":"ping","params":${"[".repeat(20)}${"]".repeat(20)}}`;
      await refused(goodHeaders(), deep, 400);
    });

    it("rejects too many or too long headers", async () => {
      await refused(goodHeaders({ "x-padding": "a".repeat(5000) }), rpc("ping"), 431);
    });

    it("accepts exactly one non-batch JSON-RPC message", async () => {
      const batch = JSON.stringify([{ jsonrpc: "2.0", id: 1, method: "ping" }, { jsonrpc: "2.0", id: 2, method: "ping" }]);
      expect(json(await refused(goodHeaders(), batch, 400)).error.code).toBe(-32600);
      await refused(goodHeaders(), JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} }), 400);
      await refused(goodHeaders(), JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: 1, message: "x" } }), 400);
      await refused(goodHeaders(), JSON.stringify({ id: 1, method: "ping" }), 400);
      await refused(goodHeaders(), "42", 400);
      await refused(goodHeaders(), rpc("x".repeat(129)), 400);
    });
  });

  describe("credential", () => {
    const withoutAuth = (): string[] => without("authorization", goodHeaders());

    it("answers every bad Authorization header with the one fixed 401 and never reaches the runner", async () => {
      const cases: string[][] = [
        withoutAuth(),
        [...withoutAuth(), "Authorization", `Bearer ${TOKEN}`, "Authorization", `Bearer ${TOKEN}`],
        [...withoutAuth(), "Authorization", `Bearer ${TOKEN}, Bearer ${TOKEN}`],
        [...withoutAuth(), "Authorization", `bearer ${TOKEN}`],
        [...withoutAuth(), "Authorization", `Basic ${TOKEN}`],
        [...withoutAuth(), "Authorization", "Bearer "],
        [...withoutAuth(), "Authorization", `Bearer ${TOKEN} extra`],
        [...withoutAuth(), "Authorization", `Bearer ${"a".repeat(600)}`],
      ];
      for (const headers of cases) {
        const reply = await post(headers, rpc("ping"));
        expect(reply.status).toBe(401);
        expect(reply.body).toBe(UNAUTHENTICATED_RESPONSE.body.toString("utf8"));
        expect(reply.headers["www-authenticate"]).toBe("Bearer");
      }
      expect(accessCalls).toBe(0);
      expect(constructed).toEqual([]);
    });

    it("answers an unauthenticated credential with the same fixed 401", async () => {
      result = { outcome: "unauthenticated" };
      const reply = await post(goodHeaders(), rpc("ping"));
      expect(reply.status).toBe(401);
      expect(reply.body).toBe(UNAUTHENTICATED_RESPONSE.body.toString("utf8"));
      expect(constructed).toEqual([]);
    });

    it("answers a post-verification denial with the fixed 403 and runs no protocol handler", async () => {
      for (const category of ["scope_denied", "owner_authority_denied", "permission_denied", "operation_unavailable", "operation_unknown"] as const) {
        result = { outcome: "denied", category };
        const reply = await post(goodHeaders(), rpc("tools/call", { name: "animates_access_manifest", arguments: {} }));
        expect(reply.status).toBe(403);
        expect(json(reply).error.code).toBe(category);
        expect(reply.headers["content-length"]).toBe(String(Buffer.byteLength(reply.body)));
      }
      result = { outcome: "denied", category: "scope_denied" };
      expect((await post(goodHeaders(), rpc("ping"))).body).toBe(SCOPE_DENIED_RESPONSE.body.toString("utf8"));
      expect(constructed).toEqual([]);
      expect(sent).toEqual([]);
    });

    it("reports a failed introspection as unavailable with no detail", async () => {
      const failing = Fastify({ logger: false });
      registerMcpRoute(failing, {
        access: { introspect: async () => { throw new Error(`secret ${TOKEN}`); } },
        publicOrigin: ORIGIN,
        trustForwardedProto: true,
      });
      await failing.listen({ host: "127.0.0.1", port: 0 });
      const failingPort = (failing.server.address() as AddressInfo).port;
      const reply = await new Promise<Reply>((resolve, reject) => {
        const req = httpRequest({ host: "127.0.0.1", port: failingPort, path: "/mcp", method: "POST", headers: goodHeaders() }, (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
        });
        req.on("error", reject);
        req.end(rpc("ping"));
      });
      await failing.close();
      expect(reply.status).toBe(503);
      expect(reply.body).not.toContain("secret");
      expect(reply.body).not.toContain(TOKEN);
    });
  });

  describe("capabilities", () => {
    it("rejects unknown methods, notifications, tools and arguments without effects", async () => {
      for (const method of ["resources/list", "prompts/list", "logging/setLevel", "completion/complete", "sampling/createMessage", "tasks/list", "resources/subscribe", "tools/unknown"]) {
        const reply = await post(goodHeaders(), rpc(method));
        expect(json(reply).error.code).toBe(-32601);
      }
      for (const notification of ["notifications/cancelled", "notifications/roots/list_changed", "notifications/tools/list_changed", "notifications/progress"]) {
        expect((await post(goodHeaders(), JSON.stringify({ jsonrpc: "2.0", method: notification }))).status).toBe(400);
      }
      const bad: unknown[] = [
        { name: "unknown_tool", arguments: {} },
        { name: "connection_introspection", arguments: {} },
        { name: "inspect_registry", arguments: {} },
        { name: "animates_access_manifest", arguments: { worldId: "x" } },
        { name: "animates_access_manifest", arguments: [] },
        { name: "animates_access_manifest", arguments: null },
        { name: "animates_access_manifest".padEnd(200, "x"), arguments: {} },
        { arguments: {} },
        "animates_access_manifest",
      ];
      for (const params of bad) {
        const reply = await post(goodHeaders(), rpc("tools/call", params));
        expect(json(reply).error.code).toBe(-32602);
      }
      expect(accessCalls).toBe(0);
      expect(constructed).toEqual([]);
    });

    it("advertises none of the six unavailable setup operations", async () => {
      const text = (await post(goodHeaders(), rpc("tools/list"))).body;
      for (const name of ["inspect_world_setup", "inspect_registry", "draft_device_model", "draft_device_setup", "draft_mate_onboarding", "request_device_check", "connection_introspection"]) {
        expect(text).not.toContain(name);
      }
    });
  });
});
