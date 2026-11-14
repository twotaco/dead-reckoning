import { describe, expect, it } from "vitest";

import { canonicalJson } from "./review-request.js";

describe("canonicalJson", () => {
  it("sorts keys and serializes plain JSON the same way every time", () => {
    expect(canonicalJson({ b: [1, "x", null, true], a: { d: 1, c: 2 } }))
      .toBe('{"a":{"c":2,"d":1},"b":[1,"x",null,true]}');
    expect(canonicalJson(Object.create(null) as object)).toBe("{}");
  });

  it.each([
    ["Date", new Date(0)],
    ["Map", new Map([["a", 1]])],
    ["Set", new Set([1])],
    ["class instance", new (class Box { value = 1; })()],
    ["undefined", undefined],
    ["function", () => 1],
    ["symbol", Symbol("s")],
    ["bigint", 1n],
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
  ])("rejects %s, also when nested", (_name, value) => {
    expect(() => canonicalJson(value)).toThrow(TypeError);
    expect(() => canonicalJson({ outer: [value] })).toThrow(TypeError);
  });
});
