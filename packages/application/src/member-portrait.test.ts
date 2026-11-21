import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { MAX_PORTRAIT_PROMPT, memberPortraitPrompt, PORTRAIT_STYLE } from "./mate-portrait.js";

describe("memberPortraitPrompt", () => {
  it("is bounded and safe for any name and description", () => {
    fc.assert(fc.property(
      fc.record({
        name: fc.string({ maxLength: 200 }),
        description: fc.string({ maxLength: 2000 }),
        accent: fc.option(fc.oneof(fc.string(), fc.constant("#a8441f")), { nil: null }),
        background: fc.option(fc.oneof(fc.string(), fc.constant("#faf0dc")), { nil: null }),
      }),
      (input) => {
        const prompt = memberPortraitPrompt(input);
        expect(Array.from(prompt).length).toBeLessThanOrEqual(MAX_PORTRAIT_PROMPT);
        expect(prompt.startsWith(PORTRAIT_STYLE)).toBe(true);
        expect(Array.from(prompt).some((char) => (char.codePointAt(0) ?? 0) < 32)).toBe(false);
        if (input.accent !== null && !/^#[0-9a-f]{6}$/iu.test(input.accent)) expect(prompt).toContain("warm-grey");
      },
    ));
  });

  it("draws a person from their own description, in the World's colours", () => {
    const prompt = memberPortraitPrompt({ name: "Sam", description: "Curly hair, round glasses", accent: "#a8441f", background: "#faf0dc" });
    expect(prompt).toContain('a person named "Sam"');
    expect(prompt).toContain('"Curly hair, round glasses"');
    expect(prompt).toContain("#faf0dc");
  });
});
