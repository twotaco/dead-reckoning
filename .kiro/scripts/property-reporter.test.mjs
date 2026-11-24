import { describe, expect, it } from "vitest";

import { findPropertyTag, isSetupFailure, parseFastCheckFailure } from "./property-reporter.mjs";

describe("the property evidence reporter", () => {
  it("reads a fast-check failure", () => {
    const failure = parseFastCheckFailure([
      "Property failed after 3 tests",
      '{ seed: -1819918769, path: "2:1:0", endOnFailure: true }',
      "Counterexample: [7]",
      "Shrunk 2 time(s)",
      "Got error: expected 1 to be 0",
    ].join("\n"));
    expect(failure).toMatchObject({ failedAfterRuns: 3, seed: -1819918769, path: "2:1:0", shrinks: 2, counterexample: "[7]", cause: "expected 1 to be 0" });
    expect(parseFastCheckFailure("expected 1 to be 0")).toBeNull();
  });

  it("treats a test database or stand-in that is not set up as setup, and a failed expectation as a catch", () => {
    expect(isSetupFailure('role "someone" does not exist')).toBe(true);
    expect(isSetupFailure('relation "app.body_fact" does not exist')).toBe(true);
    expect(isSetupFailure("repositories.deviceActions.forItselfUses is not a function")).toBe(true);
    expect(isSetupFailure("connect ECONNREFUSED 127.0.0.1:5432")).toBe(true);
    expect(isSetupFailure("expected 'approved' to be 'pending' // Object.is equality")).toBe(false);
    expect(isSetupFailure("Cannot read properties of undefined (reading 'length')")).toBe(false);
    expect(isSetupFailure(null)).toBe(false);
  });

  it("finds a tag inside the test's name, stopping at its closing quote", () => {
    const source = 'it("Feature: mates-choose-to-move, Property 4: A Loop_Request approves exactly its own loop", async () => {';
    expect(findPropertyTag(source, "A Loop_Request", 1)).toEqual({ feature: "mates-choose-to-move", property: 4, title: "A Loop_Request approves exactly its own loop" });
  });

  it("finds a tag in the comment just above the test, and one with a part in brackets", () => {
    const above = ["", "  // Feature: steer-gateway-cameras, Property 1: a look is successful only when the position read back matches", '  it("a look", () => {'].join("\n");
    expect(findPropertyTag(above, "a look", 3)).toMatchObject({ feature: "steer-gateway-cameras", property: 1 });
    const part = '  // Feature: steer-gateway-cameras, Property 2 (database half): nothing outside the range is stored\n  it("stores", () => {';
    expect(findPropertyTag(part, "stores", 2)).toMatchObject({ property: 2, title: "nothing outside the range is stored" });
  });

  it("never takes the next test's tag", () => {
    const source = [
      '  it("first", () => {',
      "    expect(1).toBe(1);",
      "  });",
      "  // Feature: some-spec, Property 2: the second",
      '  it("second", () => {',
      "  // Feature: some-spec, Property 3: in the body",
    ].join("\n");
    expect(findPropertyTag(source, "first", 1)).toBeNull();
    expect(findPropertyTag(source, "second", 5)).toMatchObject({ property: 2 });
  });
});
