/**
 * Immutable MCP transport configuration and version guard.
 *
 * Requirements: 7.3, 7.4, 7.9, 7.10
 *
 * Design decisions:
 * - Exactly one resource: POST /mcp. GET /mcp returns 405.
 * - JSON-only transport; no SSE, no MCP-Session-Id, no shared server/transport state.
 * - Each request gets a fresh McpRequestDispatch; nothing is shared across requests.
 * - Protocol version set is finite and explicitly reviewed.
 * - Startup version guard prevents running with an unexpected SDK version.
 */

import { REQUIRED_MCP_SDK_VERSION, assertMcpSdkVersion } from "./version-guard.js";

export { REQUIRED_MCP_SDK_VERSION, assertMcpSdkVersion };

// ---------------------------------------------------------------------------
// Canonical resource and transport constants
// ---------------------------------------------------------------------------

/** The one and only MCP resource path. All other paths are outside scope. */
export const MCP_ROUTE = "/mcp" as const;
export type McpRoute = typeof MCP_ROUTE;

/** GET /mcp must return 405 Method Not Allowed. */
export const MCP_GET_STATUS = 405 as const;
export const MCP_GET_ALLOW_HEADER = "POST" as const;

/** Transport is JSON only. SSE responses are not emitted. */
export const MCP_RESPONSE_CONTENT_TYPE = "application/json" as const;

/**
 * A conforming Streamable HTTP client must send an Accept header that lists
 * both application/json and text/event-stream. The server always selects JSON.
 */
export const MCP_REQUIRED_ACCEPT_VALUES = [
  "application/json",
  "text/event-stream",
] as const;

/** Maximum raw request body in bytes (1 MiB). */
export const MCP_MAX_BODY_BYTES = 1_048_576 as const;

/** Maximum bearer token length before cryptographic work. */
export const MCP_MAX_TOKEN_LENGTH = 512 as const;

/** Maximum JSON nesting depth before rejection. */
export const MCP_MAX_JSON_DEPTH = 10 as const;

/** Maximum MCP method name length. */
export const MCP_MAX_METHOD_NAME_LENGTH = 128 as const;

/** Maximum MCP tool name length. */
export const MCP_MAX_TOOL_NAME_LENGTH = 128 as const;

// ---------------------------------------------------------------------------
// Supported protocol versions (finite, explicitly reviewed set)
// ---------------------------------------------------------------------------

/**
 * The set of MCP protocol versions Animates accepts.
 * Requirements: 7.3, 7.4 — a finite reviewed set; unknown versions are rejected.
 */
export const SUPPORTED_PROTOCOL_VERSIONS = Object.freeze([
  "2025-03-26",
  "2025-11-25",
] as const);

export type SupportedProtocolVersion = (typeof SUPPORTED_PROTOCOL_VERSIONS)[number];

export function isSupportedProtocolVersion(v: unknown): v is SupportedProtocolVersion {
  return (
    typeof v === "string" &&
    (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(v)
  );
}

// ---------------------------------------------------------------------------
// McpRequestDispatch factory interface
// ---------------------------------------------------------------------------

/**
 * Input to McpRequestDispatch.handle(). Carries raw header values so the
 * dispatch layer can inspect them before any framework normalization.
 * No session ID, negotiated-version map, or shared SDK state appears here.
 */
export type McpDispatchInput = Readonly<{
  rawAuthorizationHeaders: readonly string[];
  protocolVersionHeader: string | undefined;
  forwardedProtocolFromTrustedProxy: string | undefined;
  hostHeader: string | undefined;
  originHeader: string | undefined;
  acceptHeader: string | undefined;
  contentTypeHeader: string | undefined;
  canonicalPath: string;
  body: unknown;
}>;

export type McpDispatchOutput = Readonly<{
  statusCode: number;
  headers: Readonly<Record<string, string>>;
  body?: unknown;
}>;

/**
 * A single request's isolated dispatch context.
 * Created fresh for every POST /mcp and closed after the response is sent.
 * Must not be pooled or reused.
 */
export interface McpRequestDispatch {
  handle(input: McpDispatchInput): Promise<McpDispatchOutput>;
  close(): Promise<void>;
}

/**
 * Factory that produces one McpRequestDispatch per POST /mcp.
 * Application startup may create a singleton factory, but it must never
 * create or hold a singleton McpServer, Server, or transport object.
 * Requirements: 7.9, 7.10
 */
export interface McpRequestDispatchFactory {
  create(input: Readonly<{ correlationId: string; signal?: AbortSignal }>): McpRequestDispatch;
}

// ---------------------------------------------------------------------------
// Transport config object (immutable; constructed once at startup)
// ---------------------------------------------------------------------------

export type McpTransportConfig = Readonly<{
  route: McpRoute;
  responseContentType: typeof MCP_RESPONSE_CONTENT_TYPE;
  maxBodyBytes: typeof MCP_MAX_BODY_BYTES;
  maxTokenLength: typeof MCP_MAX_TOKEN_LENGTH;
  maxJsonDepth: typeof MCP_MAX_JSON_DEPTH;
  supportedProtocolVersions: typeof SUPPORTED_PROTOCOL_VERSIONS;
  sdkVersion: typeof REQUIRED_MCP_SDK_VERSION;
}>;

/**
 * Returns the immutable transport configuration.
 * Calls assertMcpSdkVersion() so a version mismatch prevents startup.
 */
export function createMcpTransportConfig(): McpTransportConfig {
  assertMcpSdkVersion();
  return Object.freeze({
    route: MCP_ROUTE,
    responseContentType: MCP_RESPONSE_CONTENT_TYPE,
    maxBodyBytes: MCP_MAX_BODY_BYTES,
    maxTokenLength: MCP_MAX_TOKEN_LENGTH,
    maxJsonDepth: MCP_MAX_JSON_DEPTH,
    supportedProtocolVersions: SUPPORTED_PROTOCOL_VERSIONS,
    sdkVersion: REQUIRED_MCP_SDK_VERSION,
  });
}
