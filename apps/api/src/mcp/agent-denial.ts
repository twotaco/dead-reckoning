import type { AgentDenialCategory } from "@dead-reckoning/postgres";

/**
 * Fixed Agent Request failure responses and the response-time gate
 * (tasks 4.1 and 4.4).
 *
 * Every response here is built once from constants. Nothing about the request,
 * the requested World or the clock goes into a body or header, so an
 * inaccessible World and a nonexistent World produce the same bytes. No Date,
 * trace or server-timing header is set.
 */

export type FixedResponse = Readonly<{
  status: number;
  headers: Readonly<Record<string, string>>;
  body: Buffer;
}>;

function fixedResponse(
  status: number,
  code: string,
  message: string,
  extraHeaders: Readonly<Record<string, string>> = {},
): FixedResponse {
  const body = Buffer.from(JSON.stringify({ error: { code, message } }), "utf8");
  return Object.freeze({
    status,
    headers: Object.freeze({
      "content-type": "application/json",
      "content-length": String(body.length),
      "cache-control": "no-store",
      ...extraHeaders,
    }),
    body,
  });
}

/** One answer for a missing, malformed, unknown, wrong, expired, revoked or rotated credential. */
export const UNAUTHENTICATED_RESPONSE: FixedResponse = fixedResponse(
  401,
  "unauthenticated",
  "Authentication failed.",
  { "www-authenticate": "Bearer" },
);

/** One answer for an inaccessible World and for a World that does not exist. */
export const SCOPE_DENIED_RESPONSE: FixedResponse = fixedResponse(
  403,
  "scope_denied",
  "This request is not allowed for this connection.",
);

const denialResponses: Readonly<Record<AgentDenialCategory, FixedResponse>> = Object.freeze({
  scope_denied: SCOPE_DENIED_RESPONSE,
  owner_authority_denied: fixedResponse(403, "owner_authority_denied", "This request is not allowed for this connection."),
  permission_denied: fixedResponse(403, "permission_denied", "This request is not allowed for this connection."),
  operation_unavailable: fixedResponse(403, "operation_unavailable", "This request is not allowed for this connection."),
  operation_unknown: fixedResponse(403, "operation_unknown", "This request is not allowed for this connection."),
});

export function denialResponseFor(category: AgentDenialCategory): FixedResponse {
  return denialResponses[category];
}

// ---------------------------------------------------------------------------
// Response gate: a monotonic floor and fixed deadline buckets, no randomness.
// ---------------------------------------------------------------------------

export type ResponseGateOptions = Readonly<{
  /** Earliest release, in milliseconds after the request started. */
  floorMs: number;
  /** Release deadlines are whole multiples of this. */
  bucketMs: number;
  /** A monotonic clock in milliseconds. */
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}>;

export type ResponseGate = Readonly<{
  /**
   * Waits until the first bucket deadline at or after both the floor and the
   * work already done, and returns that deadline. Work that overruns the floor
   * moves to the next bucket instead of returning at once.
   */
  release(startedAtMs: number): Promise<number>;
}>;

export function createResponseGate(options: ResponseGateOptions): ResponseGate {
  const { floorMs, bucketMs } = options;
  if (!Number.isFinite(floorMs) || floorMs < 0 || !Number.isFinite(bucketMs) || bucketMs <= 0) {
    throw new RangeError("the response gate needs a finite floor and a positive bucket");
  }
  return Object.freeze({
    async release(startedAtMs: number): Promise<number> {
      const elapsed = options.now() - startedAtMs;
      const deadline = Math.ceil(Math.max(floorMs, elapsed) / bucketMs) * bucketMs;
      const remaining = deadline - elapsed;
      if (remaining > 0) {
        await options.sleep(remaining);
      }
      return deadline;
    },
  });
}
