import { randomBytes } from "node:crypto";
import { inspect } from "node:util";
import { describe, expect, it } from "vitest";

import {
  CREDENTIAL_MAX_LENGTH,
  CredentialPepperError,
  OneTimeCredential,
  createCredentialPepper,
  generateCredential,
  parseCredential,
  verifyCredentialDigest,
} from "./agent-credential.js";

const pepper = createCredentialPepper(randomBytes(32).toString("base64"));

describe("agent credential primitives", () => {
  it("fails closed when the pepper is absent or short", () => {
    expect(() => createCredentialPepper(undefined)).toThrow(CredentialPepperError);
    expect(() => createCredentialPepper("")).toThrow(CredentialPepperError);
    expect(() => createCredentialPepper(randomBytes(16).toString("base64"))).toThrow(CredentialPepperError);
    expect(() => generateCredential(undefined)).toThrow(CredentialPepperError);
    const parsed = { lookupId: "a".repeat(16), secret: "b".repeat(43) };
    expect(() => verifyCredentialDigest(undefined, parsed, null)).toThrow(CredentialPepperError);
  });

  it("generates a versioned token with at least 256 secret bits and a fixed-length digest", () => {
    const generated = generateCredential(pepper);
    expect(generated.keyedDigest).toHaveLength(32);
    const raw = generated.holder.consume();
    const parsed = parseCredential(raw);
    expect(parsed).not.toBeNull();
    expect(raw.startsWith("anm1.")).toBe(true);
    expect(Buffer.from(parsed!.secret, "base64url")).toHaveLength(32);
    expect(parsed!.lookupId).toBe(generated.lookupId);
    expect(raw).not.toContain(generated.keyedDigest.toString("hex"));
  });

  it("verifies the right secret and rejects a wrong secret, wrong lookup id or unknown lookup id", () => {
    const generated = generateCredential(pepper);
    const parsed = parseCredential(generated.holder.consume())!;
    expect(verifyCredentialDigest(pepper, parsed, generated.keyedDigest)).toBe(true);
    const other = parseCredential(generateCredential(pepper).holder.consume())!;
    expect(verifyCredentialDigest(pepper, { ...parsed, secret: other.secret }, generated.keyedDigest)).toBe(false);
    expect(verifyCredentialDigest(pepper, { ...parsed, lookupId: other.lookupId }, generated.keyedDigest)).toBe(false);
    expect(verifyCredentialDigest(pepper, parsed, null)).toBe(false);
    expect(verifyCredentialDigest(pepper, parsed, Buffer.alloc(32))).toBe(false);
    expect(verifyCredentialDigest(pepper, parsed, Buffer.alloc(5))).toBe(false);
    const otherPepper = createCredentialPepper(randomBytes(32).toString("base64"));
    expect(verifyCredentialDigest(otherPepper, parsed, generated.keyedDigest)).toBe(false);
  });

  it("bounds and rejects malformed tokens before any digest work", () => {
    const raw = generateCredential(pepper).holder.consume();
    expect(parseCredential(raw)).not.toBeNull();
    expect(parseCredential(undefined)).toBeNull();
    expect(parseCredential("")).toBeNull();
    expect(parseCredential(`${raw}x`)).toBeNull();
    expect(parseCredential(raw.replace("anm1", "anm2"))).toBeNull();
    expect(parseCredential(`${raw}.extra`)).toBeNull();
    expect(parseCredential(`${raw} `)).toBeNull();
    expect(parseCredential("x".repeat(CREDENTIAL_MAX_LENGTH + 1))).toBeNull();
  });

  it("hands out the raw credential once and never serializes it", () => {
    const holder = new OneTimeCredential("anm1.secret-value");
    expect(JSON.stringify({ holder })).not.toContain("secret-value");
    expect(String(holder)).not.toContain("secret-value");
    expect(inspect(holder)).not.toContain("secret-value");
    expect(holder.available).toBe(true);
    expect(holder.consume()).toBe("anm1.secret-value");
    expect(holder.available).toBe(false);
    expect(() => holder.consume()).toThrow();

    const cleared = new OneTimeCredential("anm1.other");
    cleared.clear();
    expect(() => cleared.consume()).toThrow();
  });
});
