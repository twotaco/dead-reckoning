import { randomBytes } from "node:crypto";

import * as fc from "fast-check";
import { describe, expect, it } from "vitest";

import { open, redact, seal, signState, socialKeysFrom, verifyState } from "./social-credentials.js";

const keys = socialKeysFrom(randomBytes(32).toString("base64"));
const otherKeys = socialKeysFrom(randomBytes(32).toString("base64"));
const scope = fc.record({ environmentId: fc.uuid(), platform: fc.constantFrom("instagram", "threads", "x") });

describe("sealed logins (properties)", () => {
  // Property 4: `open(seal(x)) = x`, and another World, Platform or key is refused.
  // Validates: Requirements 2.1, 2.2
  it("opens what it sealed, and refuses another World, Platform or key", () => {
    fc.assert(fc.property(fc.string({ maxLength: 400 }), scope, scope, (secret, here, there) => {
      const sealed = seal(keys, here, secret);
      expect(open(keys, here, sealed)).toBe(secret);
      expect(() => open(otherKeys, here, sealed)).toThrow();
      if (there.environmentId !== here.environmentId || there.platform !== here.platform) {
        expect(() => open(keys, there, sealed)).toThrow();
      }
    }), { numRuns: 200 });
  });

  it("uses a fresh nonce each time and refuses a changed value", () => {
    fc.assert(fc.property(fc.string({ minLength: 1, maxLength: 100 }), scope, fc.nat(), (secret, here, at) => {
      const first = seal(keys, here, secret);
      expect(seal(keys, here, secret).equals(first)).toBe(false);
      const changed = Buffer.from(first);
      const index = at % changed.length;
      changed[index] = changed[index]! ^ 0x01;
      expect(() => open(keys, here, changed)).toThrow();
    }), { numRuns: 100 });
  });

  it("accepts only a state it signed", () => {
    fc.assert(fc.property(fc.dictionary(fc.string({ minLength: 1, maxLength: 8 }), fc.string({ maxLength: 20 })), (payload) => {
      const state = signState(keys, payload);
      expect(verifyState(keys, state)).toEqual(payload);
      expect(verifyState(otherKeys, state)).toBeNull();
      expect(verifyState(keys, `${state}x`)).toBeNull();
    }), { numRuns: 100 });
  });
});

describe("redact (properties)", () => {
  // Property 5: `redact` leaves no given secret in its output.
  // Validates: Requirement 2.2
  it("leaves no given secret, or its URL-encoded form, in its output", () => {
    const secret = fc.string({ minLength: 8, maxLength: 40 }).filter((value) => !"[secret removed]".includes(value));
    fc.assert(fc.property(fc.array(secret, { minLength: 1, maxLength: 4 }), fc.array(fc.string({ maxLength: 20 }), { maxLength: 6 }), (secrets, pieces) => {
      // Text that holds each secret, plain and encoded, between and inside other text.
      const text = [...pieces, ...secrets, ...secrets.map(encodeURIComponent), ...pieces].join(" ") + secrets.join("");
      const out = redact(text, secrets);
      for (const value of secrets) {
        expect(out.includes(value)).toBe(false);
        expect(out.includes(encodeURIComponent(value))).toBe(false);
      }
    }), { numRuns: 300 });
  });

  it("removes a secret that appears only after another is removed", () => {
    expect(redact("abcdefghXYZ12345678ijklmnop", ["XYZ12345678", "abcdefghijklmnop"])).not.toContain("abcdefghijklmnop");
  });
});
