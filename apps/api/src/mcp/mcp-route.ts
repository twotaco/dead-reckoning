/**
 * The public MCP resource (task 6.1): exactly `POST /mcp`.
 *
 * `GET` (and every other method) answers 405 with `Allow: POST`. The route is
 * registered in its own Fastify scope so its raw-body parser, error handler
 * and limits cannot touch any other route. Authorization values and request
 * bodies are never logged, echoed or placed in an error.
 */

import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import { createResponseGate, type ResponseGate } from "./agent-denial.js";
import {
  MCP_SERVICE_UNAVAILABLE,
  createMcpDispatchFactory,
  parseBoundedJson,
  type McpAgentAccess,
  type McpDispatchOptions,
  type McpLifecycleObserver,
} from "./mcp-dispatch.js";
import {
  MCP_GET_ALLOW_HEADER,
  MCP_GET_STATUS,
  MCP_MAX_BODY_BYTES,
  MCP_ROUTE,
  assertMcpSdkVersion,
  type McpDispatchOutput,
} from "./transport-config.js";

export type McpRouteOptions = Readonly<{
  access: McpAgentAccess;
  /** The read tools; absent means only the Access Manifest tool exists. */
  reads?: McpDispatchOptions["reads"];
  /** The setup tools; absent means none is listed or callable. */
  setup?: McpDispatchOptions["setup"];
  /** https://animates.world: Host must equal its host, or the host of one of `alsoAcceptedOrigins`. */
  publicOrigin: string;
  /** Further origins the same service answers on, such as its own address. Each is accepted as a Host and, by default, as an Origin. */
  alsoAcceptedOrigins?: readonly string[];
  /** Exact Origin values accepted when an Origin header is present. Defaults to the public origin. */
  allowedOrigins?: readonly string[];
  /**
   * True only behind the load balancer that sets `X-Forwarded-Proto`. When
   * false, no request counts as HTTPS and every call is refused.
   */
  trustForwardedProto: boolean;
  gate?: ResponseGate;
  observer?: McpLifecycleObserver;
}>;

/** Headers more numerous or longer than this are refused before any work. */
const MAX_HEADER_COUNT = 100;
const MAX_HEADER_VALUE_LENGTH = 4096;

const NOT_ALLOWED_BODY = Buffer.from(
  JSON.stringify({ error: { code: "method_not_allowed", message: "Use POST." } }),
  "utf8",
);

function oneHeader(value: string | string[] | undefined): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/** Raw `Authorization` entries as received, before Node folds duplicates. */
function rawAuthorizationEntries(request: FastifyRequest): string[] {
  const raw = request.raw.rawHeaders;
  const entries: string[] = [];
  for (let index = 0; index + 1 < raw.length; index += 2) {
    if (raw[index]!.toLowerCase() === "authorization") entries.push(raw[index + 1]!);
  }
  return entries;
}

function headersAreBounded(request: FastifyRequest): boolean {
  const raw = request.raw.rawHeaders;
  if (raw.length / 2 > MAX_HEADER_COUNT) return false;
  for (let index = 1; index < raw.length; index += 2) {
    if (raw[index]!.length > MAX_HEADER_VALUE_LENGTH) return false;
  }
  return true;
}

function sendOutput(reply: FastifyReply, output: McpDispatchOutput): FastifyReply {
  reply.code(output.statusCode).headers({ ...output.headers });
  return output.body === undefined ? reply.send() : reply.send(output.body);
}

export function registerMcpRoute(api: FastifyInstance, options: McpRouteOptions): void {
  // Fail closed at startup on any SDK other than the pinned version.
  assertMcpSdkVersion();
  const gate = options.gate ?? createResponseGate({
    floorMs: 100,
    bucketMs: 25,
    now: () => performance.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  });
  const factory = createMcpDispatchFactory({
    publicOrigin: options.publicOrigin,
    ...(options.alsoAcceptedOrigins === undefined ? {} : { alsoAcceptedOrigins: options.alsoAcceptedOrigins }),
    allowedOrigins: options.allowedOrigins ?? [options.publicOrigin, ...(options.alsoAcceptedOrigins ?? [])].map((origin) => new URL(origin).origin),
    gate,
    now: () => performance.now(),
    access: options.access,
    ...(options.reads === undefined ? {} : { reads: options.reads }),
    ...(options.setup === undefined ? {} : { setup: options.setup }),
    ...(options.observer === undefined ? {} : { observer: options.observer }),
  });

  void api.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    // Every content type reaches the dispatcher as bytes, so the dispatcher
    // answers in one fixed order. Fastify enforces the 1 MiB raw-body limit.
    scope.addContentTypeParser("*", { parseAs: "buffer", bodyLimit: MCP_MAX_BODY_BYTES }, (_request, body, done) => {
      done(null, parseBoundedJson(Buffer.isBuffer(body) ? body : Buffer.alloc(0)));
    });
    // Parser and framework errors become one bounded answer: no message, no input.
    scope.setErrorHandler((error: { statusCode?: unknown }, _request, reply) => {
      const status = typeof error.statusCode === "number" && error.statusCode >= 400 && error.statusCode < 500
        ? error.statusCode
        : 500;
      const code = status === 413 ? "payload_too_large" : status === 500 ? "internal_error" : "bad_request";
      return reply
        .code(status)
        .header("content-type", "application/json")
        .header("cache-control", "no-store")
        .send(JSON.stringify({ error: { code, message: "The request was not accepted." } }));
    });

    scope.post(MCP_ROUTE, { bodyLimit: MCP_MAX_BODY_BYTES }, async (request, reply) => {
      if (!headersAreBounded(request)) {
        return reply.code(431).header("content-type", "application/json").header("cache-control", "no-store")
          .send(JSON.stringify({ error: { code: "headers_too_large", message: "The request was not accepted." } }));
      }
      const abort = new AbortController();
      reply.raw.once("close", () => {
        if (!reply.raw.writableFinished) abort.abort();
      });
      const dispatch = factory.create({ correlationId: randomUUID(), signal: abort.signal });
      let output: McpDispatchOutput;
      try {
        output = await dispatch.handle({
          rawAuthorizationHeaders: rawAuthorizationEntries(request),
          protocolVersionHeader: oneHeader(request.headers["mcp-protocol-version"]),
          forwardedProtocolFromTrustedProxy: options.trustForwardedProto
            ? oneHeader(request.headers["x-forwarded-proto"])
            : undefined,
          hostHeader: oneHeader(request.headers.host),
          originHeader: oneHeader(request.headers.origin),
          acceptHeader: oneHeader(request.headers.accept),
          contentTypeHeader: oneHeader(request.headers["content-type"]),
          canonicalPath: MCP_ROUTE,
          body: request.body,
        });
      } catch {
        output = MCP_SERVICE_UNAVAILABLE;
      } finally {
        await dispatch.close().catch(() => undefined);
      }
      return sendOutput(reply, output);
    });

    scope.route({
      method: ["GET", "PUT", "PATCH", "DELETE", "OPTIONS"],
      url: MCP_ROUTE,
      handler: async (_request, reply) =>
        reply
          .code(MCP_GET_STATUS)
          .headers({ allow: MCP_GET_ALLOW_HEADER, "content-type": "application/json", "cache-control": "no-store" })
          .send(NOT_ALLOWED_BODY),
    });
  });
}
