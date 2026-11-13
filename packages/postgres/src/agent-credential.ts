import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { inspect } from "node:util";

/**
 * Opaque Agent Connection credential primitives (task 3.1).
 *
 * Format: `anm1.<lookupId>.<secret>`
 *   - `anm1`      fixed format/version prefix
 *   - lookupId    base64url of 12 random bytes; not secret, stored for lookup
 *   - secret      base64url of 32 random bytes (256 bits); never stored
 *
 * Only the lookup id, generation, times, route binding and a fixed-length
 * HMAC-SHA-256 digest keyed with a server pepper are persisted. base64url has
 * no ".", so splitting on "." is unambiguous.
 */

export const CREDENTIAL_VERSION_PREFIX = "anm1";
export const CREDENTIAL_ROUTE_BINDING = "/mcp";
export const CREDENTIAL_SECRET_BYTES = 32;
export const CREDENTIAL_LOOKUP_BYTES = 12;
/** Longest token accepted; checked before any cryptographic work. */
export const CREDENTIAL_MAX_LENGTH = 128;
export const CREDENTIAL_DIGEST_BYTES = 32;
const MIN_PEPPER_BYTES = 32;

const LOOKUP_LENGTH = Math.ceil((CREDENTIAL_LOOKUP_BYTES * 4) / 3);
const SECRET_LENGTH = Math.ceil((CREDENTIAL_SECRET_BYTES * 4) / 3);
const tokenPattern = new RegExp(
  `^${CREDENTIAL_VERSION_PREFIX}\\.([A-Za-z0-9_-]{${LOOKUP_LENGTH}})\\.([A-Za-z0-9_-]{${SECRET_LENGTH}})$`,
  "u",
);

export class CredentialPepperError extends Error {
  constructor() {
    super("Agent credential pepper is absent or too short");
    this.name = "CredentialPepperError";
  }
}

export type CredentialPepper = Readonly<{ key: Buffer }>;

/**
 * Builds the pepper from a base64 value (for example an environment variable
 * kept outside PostgreSQL). Fails closed when it is absent or under 32 bytes.
 */
export function createCredentialPepper(base64: string | undefined): CredentialPepper {
  if (typeof base64 !== "string" || base64.trim().length === 0) {
    throw new CredentialPepperError();
  }
  const key = Buffer.from(base64.trim(), "base64");
  if (key.length < MIN_PEPPER_BYTES) {
    throw new CredentialPepperError();
  }
  return Object.freeze({ key });
}

function assertPepper(pepper: CredentialPepper | undefined): asserts pepper is CredentialPepper {
  if (
    pepper === undefined
    || !Buffer.isBuffer(pepper.key)
    || pepper.key.length < MIN_PEPPER_BYTES
  ) {
    throw new CredentialPepperError();
  }
}

/**
 * Holds a raw credential for exactly one response. It cannot be serialized,
 * logged or inspected; `consume()` returns the value once and then clears it.
 */
export class OneTimeCredential {
  #value: string | null;

  constructor(value: string) {
    this.#value = value;
  }

  /** Returns the raw credential once. Later calls throw. */
  consume(): string {
    const value = this.#value;
    this.#value = null;
    if (value === null) {
      throw new Error("The raw credential has already been consumed or cleared");
    }
    return value;
  }

  /** Drops the raw credential without reading it. */
  clear(): void {
    this.#value = null;
  }

  get available(): boolean {
    return this.#value !== null;
  }

  toJSON(): string {
    return "[redacted credential]";
  }

  toString(): string {
    return "[redacted credential]";
  }

  [inspect.custom](): string {
    return "OneTimeCredential { [redacted] }";
  }
}

export type GeneratedCredential = Readonly<{
  lookupId: string;
  keyedDigest: Buffer;
  /** The only holder of the raw value. Hand it to the creating response and nowhere else. */
  holder: OneTimeCredential;
}>;

function computeDigest(pepper: CredentialPepper, lookupId: string, secret: string): Buffer {
  return createHmac("sha256", pepper.key)
    .update(`${CREDENTIAL_VERSION_PREFIX}\n${CREDENTIAL_ROUTE_BINDING}\n${lookupId}\n${secret}`)
    .digest();
}

export function generateCredential(
  pepper: CredentialPepper | undefined,
  random: (size: number) => Buffer = randomBytes,
): GeneratedCredential {
  assertPepper(pepper);
  const lookupId = random(CREDENTIAL_LOOKUP_BYTES).toString("base64url");
  const secret = random(CREDENTIAL_SECRET_BYTES).toString("base64url");
  const keyedDigest = computeDigest(pepper, lookupId, secret);
  return Object.freeze({
    lookupId,
    keyedDigest,
    holder: new OneTimeCredential(
      `${CREDENTIAL_VERSION_PREFIX}.${lookupId}.${secret}`,
    ),
  });
}

export type ParsedCredential = Readonly<{ lookupId: string; secret: string }>;

/** Bounds and parses a presented token. Returns null for anything malformed. */
export function parseCredential(token: unknown): ParsedCredential | null {
  if (typeof token !== "string" || token.length > CREDENTIAL_MAX_LENGTH) {
    return null;
  }
  const match = tokenPattern.exec(token);
  return match === null ? null : Object.freeze({ lookupId: match[1]!, secret: match[2]! });
}

/** Digest compared when the lookup id is unknown, so that path costs the same. */
const dummyDigest = Buffer.alloc(CREDENTIAL_DIGEST_BYTES);

/**
 * Checks a parsed credential against the stored digest in constant time.
 * Pass `null` when the lookup id is unknown: the same digest and comparison
 * run against a fixed dummy and the result is false.
 */
export function verifyCredentialDigest(
  pepper: CredentialPepper | undefined,
  parsed: ParsedCredential,
  storedDigest: Buffer | null,
): boolean {
  assertPepper(pepper);
  const candidate = computeDigest(pepper, parsed.lookupId, parsed.secret);
  const stored = storedDigest !== null && storedDigest.length === CREDENTIAL_DIGEST_BYTES
    ? storedDigest
    : dummyDigest;
  const equal = timingSafeEqual(candidate, stored);
  return equal && storedDigest !== null && storedDigest.length === CREDENTIAL_DIGEST_BYTES;
}
