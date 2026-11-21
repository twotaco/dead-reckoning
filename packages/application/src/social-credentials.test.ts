import { randomBytes } from "node:crypto";

import { describe, expect, it } from "vitest";

import { open, redact, seal, signState, socialKeysFrom, verifyState } from "./social-credentials.js";

const key = () => randomBytes(32).toString("base64");
const scope = { environmentId: "7f300000-0000-4000-8000-000000000a01", platform: "instagram" };

describe("social credentials", () => {
  it("refuses a key that is not 32 bytes", () => {
    for (const bad of ["", "c2hvcnQ=", randomBytes(31).toString("base64"), randomBytes(33).toString("base64")]) {
      expect(() => socialKeysFrom(bad)).toThrow(/32 bytes/u);
    }
    expect(() => socialKeysFrom(key())).not.toThrow();
  });

  it("stores a version byte and a key id byte first, and shows nothing of the login", () => {
    const keys = socialKeysFrom(key());
    const sealed = seal(keys, scope, "IGQVJ-secret-token");
    expect([...sealed.subarray(0, 2)]).toEqual([1, 1]);
    expect(sealed.toString("latin1")).not.toContain("secret-token");
    expect(open(keys, scope, sealed)).toBe("IGQVJ-secret-token");
  });

  it("refuses a value that is too short or from another version", () => {
    const keys = socialKeysFrom(key());
    expect(() => open(keys, scope, Buffer.from([1, 1, 2, 3]))).toThrow();
    const sealed = seal(keys, scope, "x");
    sealed[0] = 2;
    expect(() => open(keys, scope, sealed)).toThrow(/not in a form/u);
  });

  it("derives different keys for sealing and for signing", () => {
    const keys = socialKeysFrom(key());
    expect(keys.sealKey.equals(keys.stateKey)).toBe(false);
    expect(verifyState(keys, signState(keys, { a: 1 }))).toEqual({ a: 1 });
    expect(verifyState(keys, "no-dot")).toBeNull();
    expect(verifyState(keys, "a.b.c")).toBeNull();
  });

  it("removes a token from an error text, including the URL-encoded form", () => {
    const token = "IGAA+token/with=chars";
    const text = `Request https://graph.instagram.com/me?access_token=${encodeURIComponent(token)} failed with ${token}`;
    const out = redact(text, [token]);
    expect(out).not.toContain(token);
    expect(out).not.toContain(encodeURIComponent(token));
    expect(redact("nothing here", [token, ""])).toBe("nothing here");
  });
});
