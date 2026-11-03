import type { SafeFailure } from "./types.js";

const AUTH_CODES = new Set(["ExpiredTokenException", "InvalidSignatureException", "UnrecognizedClientException"]);
const AUTHZ_CODES = new Set(["AccessDenied", "AccessDeniedException", "UnauthorizedException"]);
const CONNECTIVITY_CODES = new Set(["ECONNREFUSED", "ENETUNREACH", "ETIMEDOUT", "TimeoutError"]);
const VALIDATION_CODES = new Set(["ValidationException", "JWTClaimValidationFailed", "JWSSignatureVerificationFailed"]);

export function sanitizeFailure(error: unknown): SafeFailure {
  const record = typeof error === "object" && error !== null ? (error as Record<string, unknown>) : {};
  const metadata = typeof record.$metadata === "object" && record.$metadata !== null
    ? (record.$metadata as Record<string, unknown>)
    : {};
  const rawCode = [record.name, record.code].find((value): value is string => typeof value === "string");
  const code = rawCode && /^[A-Za-z0-9_.-]{1,80}$/.test(rawCode) ? rawCode : "UnknownError";
  const rawStatus = metadata.httpStatusCode ?? record.status;
  const httpStatus = typeof rawStatus === "number" && rawStatus >= 100 && rawStatus <= 599
    ? rawStatus
    : undefined;

  let category: SafeFailure["category"] = "unknown";
  if (AUTH_CODES.has(code) || httpStatus === 401) category = "authentication";
  else if (AUTHZ_CODES.has(code) || httpStatus === 403) category = "authorization";
  else if (CONNECTIVITY_CODES.has(code)) category = "connectivity";
  else if (VALIDATION_CODES.has(code) || httpStatus === 400) category = "validation";

  return httpStatus === undefined ? { category, code } : { category, code, httpStatus };
}

export function safeFailureEvidence(error: unknown): Readonly<Record<string, string | number>> {
  const failure = sanitizeFailure(error);
  return failure.httpStatus === undefined
    ? { category: failure.category, code: failure.code }
    : { category: failure.category, code: failure.code, httpStatus: failure.httpStatus };
}
