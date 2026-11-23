import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { MAX_PORTRAIT_PROMPT, matePortraitPrompt, PORTRAIT_STYLE } from "./mate-portrait.js";

const subject = fc.record({
  name: fc.string({ maxLength: 200 }),
  identitySummary: fc.string({ maxLength: 2000 }),
  traits: fc.array(fc.string({ maxLength: 200 }), { maxLength: 20 }),
  deviceModel: fc.option(fc.string({ maxLength: 500 }), { nil: null }),
  note: fc.option(fc.string({ maxLength: 2000 }), { nil: null }),
  accent: fc.option(fc.oneof(fc.string(), fc.constant("#ff9800")), { nil: null }),
  background: fc.option(fc.oneof(fc.string(), fc.constant("#0d1b2a")), { nil: null }),
});

describe("matePortraitPrompt", () => {
  it("Property 5: the portrait prompt is bounded and safe", () => {
    fc.assert(fc.property(subject, (input) => {
      const prompt = matePortraitPrompt(input);
      expect(Array.from(prompt).length).toBeLessThanOrEqual(MAX_PORTRAIT_PROMPT);
      expect(prompt.startsWith(PORTRAIT_STYLE)).toBe(true);
      expect(prompt).toContain("No text");
      // Free text never ends a quote early or carries a line break.
      expect(Array.from(prompt).some((char) => (char.codePointAt(0) ?? 0) < 32)).toBe(false);
      // A colour that is not a plain hex never reaches the prompt.
      if (input.accent !== null && !/^#[0-9a-f]{6}$/iu.test(input.accent)) expect(prompt).toContain("warm-grey");
    }));
  });

  it("describes the Mate from its own words and its device when the owner adds no note", () => {
    const prompt = matePortraitPrompt({
      name: "Pebble", identitySummary: "A retired vacuum woken by lightning.", traits: ["paranoid", "excitable"],
      deviceModel: "Maker Vac 900", note: null, accent: "#ffffff", background: "#0d1b2a",
    });
    expect(prompt).toContain('named "Pebble"');
    expect(prompt).toContain('"Maker Vac 900" household device, recognisably that device');
    expect(prompt).toContain('"A retired vacuum woken by lightning."');
    expect(prompt).toContain('"paranoid", "excitable"');
    expect(prompt).toContain("#0d1b2a");
  });

  it("lets the owner's note lead, with the device only a fallback", () => {
    const prompt = matePortraitPrompt({
      name: "Pebble", identitySummary: "A retired vacuum woken by lightning.", traits: ["paranoid"],
      deviceModel: "Maker Vac 900", note: "A grumpy old sea captain in a yellow raincoat on a stormy deck", accent: "#ffffff", background: "#0d1b2a",
    });
    const note = prompt.indexOf('"A grumpy old sea captain in a yellow raincoat on a stormy deck"');
    expect(note).toBeGreaterThan(prompt.indexOf("No text"));
    expect(note).toBeLessThan(prompt.indexOf("Maker Vac 900"));
    expect(prompt).toContain("does not have to look like a household device");
    expect(prompt).not.toContain("recognisably");
    expect(prompt).not.toContain("no added arms");
    // The long description would water the note down; the name and traits stay.
    expect(prompt).not.toContain("woken by lightning");
    expect(prompt).toContain('"paranoid"');
    expect(prompt).toContain("If the owner names no setting");
  });

  it("treats a blank note as no note", () => {
    const base = { name: "Pebble", identitySummary: "Waiting.", traits: [], deviceModel: "Maker Vac 900", accent: null, background: null };
    expect(matePortraitPrompt({ ...base, note: "   " })).toBe(matePortraitPrompt({ ...base, note: null }));
  });

  it("gives a Mate with no device a small friendly robot", () => {
    expect(matePortraitPrompt({ name: "Scullery", identitySummary: "Waiting.", traits: [], deviceModel: null, note: null, accent: null, background: null }))
      .toContain("a small friendly household robot");
  });
});
