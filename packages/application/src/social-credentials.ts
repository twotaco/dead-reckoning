import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * Sealing for a social account's login, and signing for the sign-in `state` value.
 *
 * `SOCIAL_CREDENTIAL_KEY` (32 random bytes, base64) is never used directly. Two keys are derived from it with
 * HKDF-SHA-256 under fixed labels, one to seal logins and one to sign states, so one secret never serves two
 * purposes. The key never reaches PostgreSQL, so a database dump holds nothing usable.
 *
 * Stored value: version byte, key id byte, 12-byte nonce, 16-byte tag, ciphertext. The key id is 1 today; a
 * second key can be added later beside the first, and old logins still open (Requirement 2.8).
 *
 * shortcut: one key for the whole server. Upgrade to a key per World or to AWS KMS when more than the owner's
 * own Worlds use this.
 */

const VERSION = 1;
const KEY_ID = 1;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const HEADER_BYTES = 2;
const SEAL_LABEL = "animates.social.seal.v1";
const STATE_LABEL = "animates.social.state.v1";
const REDACTED = "[secret removed]";

export type SocialKeys = Readonly<{ sealKey: Buffer; stateKey: Buffer }>;

/** What a sealed login is bound to, so it cannot be moved to another World's row or another Platform. */
export type SealScope = Readonly<{ environmentId: string; platform: string }>;

export class SocialCredentialError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SocialCredentialError";
  }
}

/** Derives both keys from the server's base64 key. A key that is not 32 bytes is refused. */
export function socialKeysFrom(base64Key: string): SocialKeys {
  const master = Buffer.from(base64Key.trim(), "base64");
  if (master.length !== 32) throw new SocialCredentialError("SOCIAL_CREDENTIAL_KEY must be 32 bytes, base64 encoded.");
  const derive = (label: string) => Buffer.from(hkdfSync("sha256", master, Buffer.alloc(0), label, 32));
  return { sealKey: derive(SEAL_LABEL), stateKey: derive(STATE_LABEL) };
}

const aadOf = (scope: SealScope) => Buffer.from(`${scope.environmentId}:${scope.platform}`, "utf8");

/** Encrypts a login with a fresh nonce each time. */
export function seal(keys: SocialKeys, scope: SealScope, plaintext: string): Buffer {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv("aes-256-gcm", keys.sealKey, nonce, { authTagLength: TAG_BYTES });
  cipher.setAAD(aadOf(scope));
  const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return Buffer.concat([Buffer.from([VERSION, KEY_ID]), nonce, cipher.getAuthTag(), body]);
}

/** Decrypts a login. Another World, Platform or key, or any change to the stored value, is refused. */
export function open(keys: SocialKeys, scope: SealScope, sealed: Buffer): string {
  if (sealed.length < HEADER_BYTES + NONCE_BYTES + TAG_BYTES || sealed[0] !== VERSION || sealed[1] !== KEY_ID) {
    throw new SocialCredentialError("The stored login is not in a form this server can open.");
  }
  try {
    const nonce = sealed.subarray(HEADER_BYTES, HEADER_BYTES + NONCE_BYTES);
    const tag = sealed.subarray(HEADER_BYTES + NONCE_BYTES, HEADER_BYTES + NONCE_BYTES + TAG_BYTES);
    const decipher = createDecipheriv("aes-256-gcm", keys.sealKey, nonce, { authTagLength: TAG_BYTES });
    decipher.setAAD(aadOf(scope));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(sealed.subarray(HEADER_BYTES + NONCE_BYTES + TAG_BYTES)), decipher.final()]).toString("utf8");
  } catch {
    throw new SocialCredentialError("The stored login could not be opened.");
  }
}

const sign = (keys: SocialKeys, body: string) => createHmac("sha256", keys.stateKey).update(body).digest("base64url");

/** `base64url(JSON payload)` and its HMAC-SHA-256, joined by a dot. */
export function signState(keys: SocialKeys, payload: Readonly<Record<string, unknown>>): string {
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  return `${body}.${sign(keys, body)}`;
}

/** The payload when the signature is genuine (checked in constant time), otherwise null. Expiry is the caller's check. */
export function verifyState(keys: SocialKeys, state: string): Record<string, unknown> | null {
  const [body, signature, ...rest] = state.split(".");
  if (body === undefined || signature === undefined || rest.length > 0) return null;
  const expected = Buffer.from(sign(keys, body));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const payload: unknown = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    return typeof payload === "object" && payload !== null && !Array.isArray(payload) ? payload as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

/**
 * Removes every given secret, and its URL-encoded form (Instagram takes a token in the query string), from text
 * before it is stored or shown. Repeats until none is left, since removing one can join the text around it into
 * another.
 *
 * shortcut: a secret that is part of the replacement text itself is not removable; real tokens are far longer.
 */
export function redact(text: string, secrets: readonly string[]): string {
  const forms = [...new Set(secrets.filter((secret) => secret !== "" && !REDACTED.includes(secret))
    .flatMap((secret) => [secret, encodeURIComponent(secret)]))]
    .filter((form) => form !== "" && !REDACTED.includes(form))
    .sort((a, b) => b.length - a.length);
  let result = text;
  for (let pass = 0; pass < 1000; pass += 1) {
    const next = forms.reduce((current, form) => current.split(form).join(REDACTED), result);
    if (next === result) break;
    result = next;
  }
  return result;
}
