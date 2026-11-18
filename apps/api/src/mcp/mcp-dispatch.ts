/**
 * Request-scoped MCP dispatch (tasks 6.1 to 6.4).
 *
 * One `McpRequestDispatch` serves exactly one POST /mcp. It checks the public
 * boundary, takes the one bearer credential, validates the single JSON-RPC
 * message, asks the Agent transaction runner (through `McpAgentAccess`) for
 * current authority, and only then builds a fresh SDK `Server` and a fresh
 * stateless Web Standard Streamable HTTP transport, dispatches the message,
 * and disposes both in `finally`. Nothing is kept between requests: no server,
 * transport, session, request-ID map or negotiated-version map.
 *
 * Connection Introspection is advertised as `animates_access_manifest`, takes
 * no arguments, and returns the manifest the runner already built inside the
 * authorizing transaction. When read tools are configured, the four read tools
 * (read_events_since, read_turn_facts, read_health, read_spend) are listed
 * too; a call to one is authorized by the same runner under that tool's own
 * operation instead of introspection. There is no other authorization path:
 * every message that reaches the SDK first passed `AgentTenantTransactionRunner`.
 */

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
  CallToolRequestSchema,
  InitializeRequestSchema,
  InitializedNotificationSchema,
  ListToolsRequestSchema,
  type JSONRPCMessage,
} from "@modelcontextprotocol/sdk/types.js";
import type { AgentDenialCategory } from "@dead-reckoning/postgres";

import {
  UNAUTHENTICATED_RESPONSE,
  denialResponseFor,
  type FixedResponse,
  type ResponseGate,
} from "./agent-denial.js";
import type { AccessManifest } from "@dead-reckoning/domain";
import { parseBearerCredential } from "./authorization-header.js";
import {
  READ_TOOLS,
  isReadToolName,
  checkReadToolArguments,
  type ReadToolArguments,
  type ReadToolRequest,
  type ReadToolResult,
} from "./read-tools.js";
import {
  OFFERED_SETUP_TOOLS,
  checkSetupToolArguments,
  isOfferedSetupToolName,
  type SetupToolArguments,
  type SetupToolRequest,
} from "./setup-tools.js";
import {
  MCP_MAX_JSON_DEPTH,
  MCP_MAX_METHOD_NAME_LENGTH,
  MCP_MAX_TOOL_NAME_LENGTH,
  MCP_ROUTE,
  SUPPORTED_PROTOCOL_VERSIONS,
  isSupportedProtocolVersion,
  type McpDispatchInput,
  type McpDispatchOutput,
  type McpRequestDispatch,
  type McpRequestDispatchFactory,
} from "./transport-config.js";

export const ACCESS_MANIFEST_TOOL_NAME = "animates_access_manifest" as const;

const SERVER_INFO = Object.freeze({ name: "animates-world", version: "1.0.0" });

const ACCESS_MANIFEST_TOOL = Object.freeze({
  name: ACCESS_MANIFEST_TOOL_NAME,
  description:
    "Returns this connection's own Access Manifest: its World, state, expiry, permissions and which operations are available. It takes no arguments and changes nothing.",
  inputSchema: Object.freeze({
    type: "object" as const,
    properties: Object.freeze({}),
    additionalProperties: false,
  }),
  annotations: Object.freeze({ readOnlyHint: true, idempotentHint: true, openWorldHint: false }),
});

/** What the dispatcher needs from the Agent runner. `AgentAccessService` fits. */
export type McpAgentAccessResult =
  | Readonly<{ outcome: "ok"; value: AccessManifest }>
  | Readonly<{ outcome: "unauthenticated" }>
  | Readonly<{ outcome: "denied"; category: AgentDenialCategory }>;

export interface McpAgentAccess {
  introspect(request: Readonly<{ credential: string; signal?: AbortSignal }>): Promise<McpAgentAccessResult>;
}

/** Lets tests count construction, disposal and every message the SDK sends out. */
export interface McpLifecycleObserver {
  constructed?(kind: "server" | "transport"): void;
  disposed?(kind: "server" | "transport"): void;
  sent?(message: JSONRPCMessage): void;
}

export type McpDispatchOptions = Readonly<{
  /** The public origin, such as https://animates.world. Host must match it, or one of `alsoAcceptedOrigins`. */
  publicOrigin: string;
  /** Further origins whose host a request may use, such as the service's own address. Each is checked exactly like the public origin. */
  alsoAcceptedOrigins?: readonly string[];
  /** Exact Origin values accepted when an Origin header is present. */
  allowedOrigins: readonly string[];
  gate: ResponseGate;
  /** Monotonic milliseconds. */
  now: () => number;
  access: McpAgentAccess;
  /** The read tools; absent means only the Access Manifest tool exists. */
  reads?: Readonly<{ run(request: ReadToolRequest): Promise<ReadToolResult> }>;
  /** The setup tools; absent means no setup tool is listed or callable. */
  setup?: Readonly<{ run(request: SetupToolRequest): Promise<ReadToolResult> }>;
  observer?: McpLifecycleObserver;
}>;

/** What the route's body parser hands over when the body is not usable JSON. */
export const INVALID_JSON_BODY: unique symbol = Symbol("invalid-json-body");

// ---------------------------------------------------------------------------
// Bounded body parsing (used by the route's content-type parser)
// ---------------------------------------------------------------------------

/**
 * UTF-8, bounded nesting, then JSON. Anything else becomes the marker so the
 * dispatcher can answer in the right order. Never throws; never echoes input.
 */
export function parseBoundedJson(raw: Buffer): unknown {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(raw);
  } catch {
    return INVALID_JSON_BODY;
  }
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === "\"") inString = false;
    } else if (char === "\"") {
      inString = true;
    } else if (char === "{" || char === "[") {
      depth += 1;
      if (depth > MCP_MAX_JSON_DEPTH) return INVALID_JSON_BODY;
    } else if (char === "}" || char === "]") {
      depth -= 1;
    }
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return INVALID_JSON_BODY;
  }
}

// ---------------------------------------------------------------------------
// Fixed bounded failures
// ---------------------------------------------------------------------------

function jsonBody(value: unknown): Buffer {
  return Buffer.from(JSON.stringify(value), "utf8");
}

function plainFailure(status: number, code: string, extra: Readonly<Record<string, string>> = {}): McpDispatchOutput {
  const body = jsonBody({ error: { code, message: "The request was not accepted." } });
  return Object.freeze({
    statusCode: status,
    headers: Object.freeze({
      "content-type": "application/json",
      "cache-control": "no-store",
      ...extra,
    }),
    body,
  });
}

function rpcFailure(status: number, id: unknown, code: number, message: string): McpDispatchOutput {
  const rpcId = typeof id === "string" || typeof id === "number" ? id : null;
  return Object.freeze({
    statusCode: status,
    headers: Object.freeze({ "content-type": "application/json", "cache-control": "no-store" }),
    body: jsonBody({ jsonrpc: "2.0", id: rpcId, error: { code, message } }),
  });
}

function fromFixed(response: FixedResponse): McpDispatchOutput {
  return Object.freeze({
    statusCode: response.status,
    headers: Object.freeze({ ...response.headers }),
    body: response.body,
  });
}

export const MCP_SERVICE_UNAVAILABLE: McpDispatchOutput = plainFailure(503, "service_unavailable");

// ---------------------------------------------------------------------------
// Boundary checks (pure)
// ---------------------------------------------------------------------------

const JSON_CONTENT_TYPE = /^application\/json(?:\s*;\s*charset\s*=\s*"?utf-8"?)?$/iu;

function acceptsBoth(accept: string | undefined): boolean {
  if (accept === undefined || accept.length > 1024) return false;
  const ranges = accept.split(",").map((part) => (part.split(";")[0] ?? "").trim().toLowerCase());
  return ranges.includes("application/json") && ranges.includes("text/event-stream");
}

function checkBoundary(input: McpDispatchInput, options: McpDispatchOptions): McpDispatchOutput | null {
  if (input.canonicalPath !== MCP_ROUTE) return plainFailure(404, "not_found");
  if (input.forwardedProtocolFromTrustedProxy !== "https") return plainFailure(400, "https_required");
  const acceptedHosts = [options.publicOrigin, ...(options.alsoAcceptedOrigins ?? [])].map((origin) => new URL(origin).host.toLowerCase());
  if (input.hostHeader === undefined || !acceptedHosts.includes(input.hostHeader.toLowerCase())) {
    return plainFailure(400, "bad_host");
  }
  if (input.originHeader !== undefined && !options.allowedOrigins.includes(input.originHeader)) {
    return plainFailure(403, "origin_not_allowed");
  }
  if (input.contentTypeHeader === undefined || !JSON_CONTENT_TYPE.test(input.contentTypeHeader)) {
    return plainFailure(415, "unsupported_media_type");
  }
  if (!acceptsBoth(input.acceptHeader)) return plainFailure(406, "not_acceptable");
  return null;
}

// ---------------------------------------------------------------------------
// Message validation (pure; no tenant data)
// ---------------------------------------------------------------------------

type ValidMessage = Readonly<{
  kind: "request" | "notification";
  method: "initialize" | "ping" | "tools/list" | "tools/call" | "notifications/initialized";
  id: string | number | undefined;
  message: Record<string, unknown>;
  /** Set for a call to a read tool: its checked arguments. */
  read?: ReadToolArguments;
  /** Set for a call to a setup tool: its checked arguments. */
  setup?: SetupToolArguments;
}>;

const REQUEST_METHODS = new Set(["initialize", "ping", "tools/list", "tools/call"]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function validateMessage(body: unknown, readsOffered: boolean, setupOffered: boolean): ValidMessage | McpDispatchOutput {
  if (body === INVALID_JSON_BODY) return rpcFailure(400, null, -32700, "Parse error");
  // A batch, a primitive or a client-sent response is not one JSON-RPC message we accept.
  if (!isPlainRecord(body) || body.jsonrpc !== "2.0" || typeof body.method !== "string") {
    return rpcFailure(400, isPlainRecord(body) ? body.id : null, -32600, "Invalid Request");
  }
  const method = body.method;
  if (method.length === 0 || method.length > MCP_MAX_METHOD_NAME_LENGTH) {
    return rpcFailure(400, body.id, -32600, "Invalid Request");
  }
  const hasId = Object.hasOwn(body, "id");
  if (hasId && typeof body.id !== "string" && typeof body.id !== "number") {
    return rpcFailure(400, null, -32600, "Invalid Request");
  }
  if (!hasId) {
    // The only notification accepted is notifications/initialized.
    if (method !== "notifications/initialized" || !InitializedNotificationSchema.safeParse(body).success) {
      return rpcFailure(400, null, -32600, "Invalid Request");
    }
    return Object.freeze({ kind: "notification", method, id: undefined, message: body });
  }
  const id = body.id as string | number;
  if (!REQUEST_METHODS.has(method)) {
    return rpcFailure(200, id, -32601, "Method not found");
  }
  if (method === "initialize" && !InitializeRequestSchema.safeParse(body).success) {
    return rpcFailure(200, id, -32602, "Invalid params");
  }
  let read: ReadToolArguments | undefined;
  let setup: SetupToolArguments | undefined;
  if (method === "tools/call") {
    const params = body.params;
    if (!isPlainRecord(params) || typeof params.name !== "string" || params.name.length > MCP_MAX_TOOL_NAME_LENGTH) {
      return rpcFailure(200, id, -32602, "Invalid params");
    }
    if (readsOffered && isReadToolName(params.name)) {
      if (params.arguments !== undefined && !isPlainRecord(params.arguments)) return rpcFailure(200, id, -32602, "Invalid params");
      const checked = checkReadToolArguments(params.name, params.arguments);
      if (!checked.ok) return rpcFailure(200, id, -32602, `Invalid params: ${checked.problem}`);
      read = checked.value;
    } else if (setupOffered && isOfferedSetupToolName(params.name)) {
      if (params.arguments !== undefined && !isPlainRecord(params.arguments)) return rpcFailure(200, id, -32602, "Invalid params");
      const checked = checkSetupToolArguments(params.name, params.arguments);
      if (!checked.ok) return rpcFailure(200, id, -32602, `Invalid params: ${checked.problem}`);
      setup = checked.value;
    } else if (
      params.name !== ACCESS_MANIFEST_TOOL_NAME
      || (params.arguments !== undefined
        && !(isPlainRecord(params.arguments) && Object.keys(params.arguments).length === 0))
    ) {
      return rpcFailure(200, id, -32602, "Invalid params");
    }
  }
  return Object.freeze({
    kind: "request",
    method: method as ValidMessage["method"],
    id,
    message: body,
    ...(read === undefined ? {} : { read }),
    ...(setup === undefined ? {} : { setup }),
  });
}

// ---------------------------------------------------------------------------
// The dispatch
// ---------------------------------------------------------------------------

function negotiatedVersion(requested: string): string {
  return isSupportedProtocolVersion(requested)
    ? requested
    : SUPPORTED_PROTOCOL_VERSIONS[SUPPORTED_PROTOCOL_VERSIONS.length - 1]!;
}

class RequestDispatch implements McpRequestDispatch {
  private used = false;

  constructor(
    private readonly options: McpDispatchOptions,
    private readonly signal: AbortSignal | undefined,
  ) {}

  async handle(input: McpDispatchInput): Promise<McpDispatchOutput> {
    if (this.used) throw new Error("A request dispatch serves exactly one request");
    this.used = true;
    const { options } = this;
    const startedAt = options.now();

    const boundary = checkBoundary(input, options);
    if (boundary !== null) return boundary;

    const credential = parseBearerCredential(input.rawAuthorizationHeaders);
    if (credential === null) {
      await options.gate.release(startedAt);
      return fromFixed(UNAUTHENTICATED_RESPONSE);
    }

    const validated = validateMessage(input.body, options.reads !== undefined, options.setup !== undefined);
    if (!("kind" in validated)) return validated;

    // The version header is required on every message except initialize, which
    // negotiates it. A present header must always be a supported version.
    if (
      (validated.method !== "initialize" || input.protocolVersionHeader !== undefined)
      && !isSupportedProtocolVersion(input.protocolVersionHeader)
    ) {
      return plainFailure(400, "unsupported_protocol_version");
    }

    if ((validated.read !== undefined && options.reads !== undefined) || (validated.setup !== undefined && options.setup !== undefined)) {
      const common = { credential, ...(this.signal === undefined ? {} : { signal: this.signal }) };
      let read: ReadToolResult;
      try {
        read = validated.read !== undefined
          ? await options.reads!.run({ ...common, args: validated.read })
          : await options.setup!.run({ ...common, args: validated.setup! });
      } catch {
        return MCP_SERVICE_UNAVAILABLE;
      }
      if (read.outcome === "invalid_params") return rpcFailure(200, validated.id, -32602, `Invalid params: ${read.problem}`);
      if (read.outcome === "unauthenticated") {
        await options.gate.release(startedAt);
        return fromFixed(UNAUTHENTICATED_RESPONSE);
      }
      if (read.outcome === "denied") {
        await options.gate.release(startedAt);
        return fromFixed(denialResponseFor(read.category));
      }
      if (this.signal?.aborted === true) return MCP_SERVICE_UNAVAILABLE;
      return this.dispatchToSdk(validated, input.protocolVersionHeader, {
        content: [{ type: "text" as const, text: JSON.stringify(read.value) }],
        structuredContent: JSON.parse(JSON.stringify(read.value)) as Record<string, unknown>,
        ...(read.isError === true ? { isError: true } : {}),
      });
    }

    let result: McpAgentAccessResult;
    try {
      result = await options.access.introspect({
        credential,
        ...(this.signal === undefined ? {} : { signal: this.signal }),
      });
    } catch {
      return MCP_SERVICE_UNAVAILABLE;
    }
    if (result.outcome === "unauthenticated") {
      await options.gate.release(startedAt);
      return fromFixed(UNAUTHENTICATED_RESPONSE);
    }
    if (result.outcome === "denied") {
      await options.gate.release(startedAt);
      return fromFixed(denialResponseFor(result.category));
    }
    if (this.signal?.aborted === true) return MCP_SERVICE_UNAVAILABLE;

    const manifest = result.value;
    return this.dispatchToSdk(validated, input.protocolVersionHeader, {
      content: [{ type: "text" as const, text: JSON.stringify(manifest) }],
      structuredContent: JSON.parse(JSON.stringify(manifest)) as Record<string, unknown>,
    });
  }

  /** A fresh Server and a fresh stateless transport, disposed before returning. */
  private async dispatchToSdk(
    message: ValidMessage,
    protocolVersionHeader: string | undefined,
    /** What a tools/call in this request returns, already authorized and read. */
    toolResult: Readonly<{ content: { type: "text"; text: string }[]; structuredContent: Record<string, unknown>; isError?: boolean }>,
  ): Promise<McpDispatchOutput> {
    const { observer } = this.options;
    let server: Server | undefined;
    let transport: WebStandardStreamableHTTPServerTransport | undefined;
    let serverBuilt = false;
    let transportBuilt = false;
    try {
      try {
        server = new Server(SERVER_INFO, { capabilities: { tools: { listChanged: false } } });
        serverBuilt = true;
        observer?.constructed?.("server");
        transport = new WebStandardStreamableHTTPServerTransport({
          // Stateless: sessionIdGenerator is left unset (undefined), so no session
          // identifier is generated, stored or required.
          enableJsonResponse: true,
        });
        transportBuilt = true;
        observer?.constructed?.("transport");

        server.setRequestHandler(InitializeRequestSchema, (request) => ({
          protocolVersion: negotiatedVersion(request.params.protocolVersion),
          capabilities: { tools: { listChanged: false } },
          serverInfo: SERVER_INFO,
        }));
        server.setRequestHandler(ListToolsRequestSchema, () => ({
          tools: [
            ACCESS_MANIFEST_TOOL,
            ...(this.options.reads === undefined ? [] : READ_TOOLS),
            ...(this.options.setup === undefined ? [] : OFFERED_SETUP_TOOLS),
          ],
        }));
        server.setRequestHandler(CallToolRequestSchema, () => toolResult);

        if (observer?.sent !== undefined) {
          const original = transport.send.bind(transport);
          transport.send = (outgoing, options) => {
            observer.sent?.(outgoing);
            return original(outgoing, options);
          };
        }
        await server.connect(transport);
      } catch {
        return MCP_SERVICE_UNAVAILABLE;
      }

      const headers: Record<string, string> = {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      };
      if (protocolVersionHeader !== undefined) headers["mcp-protocol-version"] = protocolVersionHeader;
      const payload = JSON.stringify(message.message);
      const response = await transport.handleRequest(
        new Request(`https://mcp.invalid${MCP_ROUTE}`, { method: "POST", headers, body: payload }),
        { parsedBody: message.message },
      );
      const text = response.status === 202 ? "" : await response.text();
      if (response.headers.has("mcp-session-id") || response.headers.get("content-type")?.includes("event-stream") === true) {
        return MCP_SERVICE_UNAVAILABLE;
      }
      return Object.freeze({
        statusCode: response.status,
        headers: Object.freeze({
          ...(text === "" ? {} : { "content-type": "application/json" }),
          "cache-control": "no-store",
        }),
        ...(text === "" ? {} : { body: Buffer.from(text, "utf8") }),
      });
    } catch {
      return MCP_SERVICE_UNAVAILABLE;
    } finally {
      // Dispose request-owned objects whatever happened. If disposal fails the
      // objects are abandoned, never pooled, and nothing refers to them again.
      try {
        if (server !== undefined) await server.close();
      } catch {
        // abandoned
      }
      try {
        if (transport !== undefined) await transport.close();
      } catch {
        // abandoned
      }
      if (serverBuilt) observer?.disposed?.("server");
      if (transportBuilt) observer?.disposed?.("transport");
    }
  }

  async close(): Promise<void> {
    this.used = true;
  }
}

export function createMcpDispatchFactory(options: McpDispatchOptions): McpRequestDispatchFactory {
  return Object.freeze({
    create(input: Readonly<{ correlationId: string; signal?: AbortSignal }>): McpRequestDispatch {
      return new RequestDispatch(options, input.signal);
    },
  });
}
