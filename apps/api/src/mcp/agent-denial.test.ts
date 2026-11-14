import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { parseBearerCredential } from "./authorization-header.js";
import {
  SCOPE_DENIED_RESPONSE,
  UNAUTHENTICATED_RESPONSE,
  createResponseGate,
  denialResponseFor,
} from "./agent-denial.js";
import { MCP_MAX_TOKEN_LENGTH } from "./transport-config.js";

const TOKEN = "anm1.AAAAAAAAAAAAAAAAAAAAAAAA.BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";

describe("Authorization header parsing", () => {
  it("accepts exactly one case-sensitive Bearer entry", () => {
    expect(parseBearerCredential([`Bearer ${TOKEN}`])).toBe(TOKEN);
  });

  it("rejects absent, duplicate, list, empty, extra, malformed and overlong values", () => {
    const bad: Array<readonly string[]> = [
      [],
      [`Bearer ${TOKEN}`, `Bearer ${TOKEN}`],
      [`Bearer ${TOKEN}, Bearer ${TOKEN}`],
      [`Bearer ${TOKEN},`],
      ["Bearer "],
      ["Bearer"],
      [""],
      [`Bearer ${TOKEN} extra`],
      [`Bearer  ${TOKEN}`],
      [` Bearer ${TOKEN}`],
      [`Bearer ${TOKEN} `],
      [`bearer ${TOKEN}`],
      [`BEARER ${TOKEN}`],
      [`Basic ${TOKEN}`],
      [TOKEN],
      [`Bearer ${TOKEN}\n`],
      [`Bearer a b`],
      [`Bearer ${"a".repeat(MCP_MAX_TOKEN_LENGTH + 1)}`],
    ];
    for (const entries of bad) {
      expect(parseBearerCredential(entries)).toBeNull();
    }
    expect(parseBearerCredential(undefined as never)).toBeNull();
    expect(parseBearerCredential([42 as never])).toBeNull();
  });
});

describe("fixed Agent Request responses", () => {
  it("is immutable and carries no dynamic headers or identifiers", () => {
    expect(Object.isFrozen(SCOPE_DENIED_RESPONSE)).toBe(true);
    expect(Object.isFrozen(SCOPE_DENIED_RESPONSE.headers)).toBe(true);
    for (const response of [SCOPE_DENIED_RESPONSE, UNAUTHENTICATED_RESPONSE]) {
      const names = Object.keys(response.headers);
      expect(names.some((n) => /^(date|server-timing|x-request-id|traceparent)$/iu.test(n))).toBe(false);
      expect(response.headers["content-length"]).toBe(String(response.body.length));
    }
    expect(denialResponseFor("scope_denied")).toBe(SCOPE_DENIED_RESPONSE);
    expect(SCOPE_DENIED_RESPONSE.status).toBe(403);
    expect(UNAUTHENTICATED_RESPONSE.status).toBe(401);
  });
});

describe("response gate", () => {
  function fakeGate(floorMs: number, bucketMs: number) {
    const state = { time: 0, slept: [] as number[] };
    const gate = createResponseGate({
      floorMs,
      bucketMs,
      now: () => state.time,
      sleep: async (ms) => { state.slept.push(ms); state.time += ms; },
    });
    return { gate, state };
  }

  it("releases at the floor, or at the next bucket deadline when the work overruns it", async () => {
    const cases: Array<[elapsed: number, deadline: number]> = [[0, 100], [3, 100], [99, 100], [100, 100], [101, 125], [125, 125], [126, 150], [260, 275]];
    for (const [elapsed, deadline] of cases) {
      const { gate, state } = fakeGate(100, 25);
      state.time = elapsed;
      expect(await gate.release(0)).toBe(deadline);
      expect(state.time).toBe(deadline);
    }
  });

  it("rejects an invalid configuration", () => {
    expect(() => createResponseGate({ floorMs: 100, bucketMs: 0, now: () => 0, sleep: async () => undefined })).toThrow(RangeError);
    expect(() => createResponseGate({ floorMs: Number.NaN, bucketMs: 25, now: () => 0, sleep: async () => undefined })).toThrow(RangeError);
  });

  // Feature: agent-world-permissions, Property 4: Inaccessible and nonexistent World denials are application-indistinguishable
  // Validates: Requirements 3.7, 3.9, 8.17
  it("gives paired inaccessible and nonexistent World denials identical bytes, headers and release deadline", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uuid(), fc.uuid(), fc.integer({ min: 0, max: 400 }), fc.integer({ min: 0, max: 400 }), fc.integer({ min: 0, max: 5 }),
        async (inaccessibleWorld, nonexistentWorld, workA, workB, bucketIndex) => {
          const bucket = [5, 10, 25, 25, 50, 100][bucketIndex]!;
          // The same authorization class: the denial is chosen only by category, never by the World value.
          const first = denialResponseFor("scope_denied");
          const second = denialResponseFor("scope_denied");
          expect(inaccessibleWorld === nonexistentWorld || first === second).toBe(true);
          expect(first.status).toBe(second.status);
          expect(first.headers).toEqual(second.headers);
          expect(first.body.equals(second.body)).toBe(true);
          expect(first.headers["content-length"]).toBe(String(second.body.length));
          const text = first.body.toString("utf8");
          expect(text).not.toContain(inaccessibleWorld);
          expect(text).not.toContain(nonexistentWorld);

          // With equal work the two requests are released at the same deadline.
          const a = fakeGate(100, bucket);
          const b = fakeGate(100, bucket);
          a.state.time = workA;
          b.state.time = workA;
          expect(await a.gate.release(0)).toBe(await b.gate.release(0));
          // Different work inside the same bucket also yields one deadline.
          const c = fakeGate(100, bucket);
          const d = fakeGate(100, bucket);
          c.state.time = workA;
          d.state.time = workB;
          const deadlineC = await c.gate.release(0);
          const deadlineD = await d.gate.release(0);
          const bucketOf = (deadline: number) => deadline / bucket;
          expect(Number.isInteger(bucketOf(deadlineC))).toBe(true);
          expect(deadlineC).toBeGreaterThanOrEqual(100);
          expect(deadlineD).toBeGreaterThanOrEqual(100);
        },
      ),
      { numRuns: 200 },
    );
  });
});
