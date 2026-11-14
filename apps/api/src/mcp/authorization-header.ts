import { MCP_MAX_TOKEN_LENGTH } from "./transport-config.js";

/**
 * Exact Authorization header parsing (task 4.1).
 *
 * Takes the raw header entries for `Authorization`, collected before the
 * framework folds duplicates into one string. A credential is accepted only
 * from exactly one entry that is exactly `Bearer <token>`, with a case-sensitive
 * scheme, one space, and a token of unreserved characters. Everything else
 * returns null, and the caller answers with the one fixed authentication
 * failure. The value is never logged or echoed.
 */
const bearerPattern = /^Bearer ([A-Za-z0-9._~+/-]+=*)$/u;

export function parseBearerCredential(rawAuthorizationHeaders: readonly string[]): string | null {
  if (!Array.isArray(rawAuthorizationHeaders) || rawAuthorizationHeaders.length !== 1) {
    return null;
  }
  const value: unknown = rawAuthorizationHeaders[0];
  // Bound the work before matching: "Bearer " plus the longest token.
  if (typeof value !== "string" || value.length > "Bearer ".length + MCP_MAX_TOKEN_LENGTH) {
    return null;
  }
  const match = bearerPattern.exec(value);
  return match === null ? null : value.slice("Bearer ".length);
}
