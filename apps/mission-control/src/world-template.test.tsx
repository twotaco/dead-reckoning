/// <reference types="node" />
import { readFileSync } from "node:fs";

import fc from "fast-check";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { contrastRatio, DEFAULT_SKIN, readableOn, skinStyle, type WorldTheme } from "./skin.js";
import { Avatar, initialOf } from "./ui/Avatar.js";

const css = readFileSync(new URL("./world-template.css", import.meta.url), "utf8");

const hex = fc.integer({ min: 0, max: 0xffffff }).map((n) => `#${n.toString(16).padStart(6, "0")}`);
const font = fc.constantFrom("Bebas Neue", "Lato", "Creepster", "Nunito", "Fraunces", "Figtree", "Space Grotesk");
const KEYS = ["background", "surface", "field", "text", "textSoft", "muted", "border", "rule", "accent", "accentText", "positive", "caution"] as const;

/** Any valid skin, with or without a painted backdrop. */
const skin: fc.Arbitrary<WorldTheme> = fc.record({
  colors: fc.tuple(...KEYS.map(() => hex)).map((values) => Object.fromEntries(KEYS.map((key, i) => [key, values[i]!]))),
  headingFont: font,
  bodyFont: font,
  headingCase: fc.constantFrom("normal" as const, "uppercase" as const),
  radius: fc.integer({ min: 0, max: 20 }),
  backdrop: fc.option(fc.uuid().map((imageId) => ({ imageId })), { nil: null }),
}).map((parts) => ({ schemaVersion: 2 as const, name: "Generated", ...parts }) as WorldTheme);

/** Every custom property the stylesheet reads with no fallback, and every one it defines itself. */
const used = new Set([...css.matchAll(/var\((--[\w-]+)\)/gu)].map((match) => match[1]!));
const definedInCss = new Set([...css.matchAll(/(--[\w-]+)\s*:/gu)].map((match) => match[1]!));

describe("the World template", () => {
  it("reads the real stylesheet", () => {
    expect(css.length).toBeGreaterThan(5000);
    expect(used.size).toBeGreaterThan(20);
  });

  it("Property 1: every style it uses is defined for every skin, and for no skin", () => {
    const check = (style: Record<string, unknown> | undefined) => {
      expect(style).toBeDefined();
      for (const name of used) {
        expect(name in style! || definedInCss.has(name), `${name} is not defined`).toBe(true);
      }
    };
    check(skinStyle(null, null) as Record<string, unknown>);
    fc.assert(fc.property(skin, fc.boolean(), (theme, painted) => {
      check(skinStyle(theme, painted ? "/api/world/skin/3646f690-851f-4712-849d-650119f72849.jpg" : null) as Record<string, unknown>);
    }));
  });

  it("holds nothing specific to one World: no named World, and colours only from the skin", () => {
    expect(css).not.toMatch(/dead[- ]reckoning|cottage|moulder/iu);
    // The only literal colours: the readable text pair, white text over a painted picture, and shadows.
    const literals = [...css.matchAll(/#[0-9a-f]{3,8}\b/giu)].map((match) => match[0].toUpperCase());
    expect(new Set(literals)).toEqual(new Set(["#FFFFFF", "#000"]));
  });

  it("Property 2: caution buttons are always readable", () => {
    fc.assert(fc.property(hex, (color) => {
      expect(contrastRatio(readableOn(color), color)).toBeGreaterThanOrEqual(4.5);
    }));
    expect((skinStyle(DEFAULT_SKIN) as Record<string, string>)["--caution-text"]).toBe(readableOn(DEFAULT_SKIN.colors.caution));
  });

  it("wears the Animates default when a World has no skin", () => {
    expect(skinStyle(null)).toEqual(skinStyle(DEFAULT_SKIN));
    expect(contrastRatio(DEFAULT_SKIN.colors.text, DEFAULT_SKIN.colors.background)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(DEFAULT_SKIN.colors.muted, DEFAULT_SKIN.colors.surface)).toBeGreaterThanOrEqual(4.5);
  });

  it("Property 3: an avatar never shows a foreign picture", () => {
    const ours = /^\/api\/(?:world|worlds\/[0-9a-f-]{36})\/skin\/[0-9a-f-]{36}\.jpg$/u;
    fc.assert(fc.property(fc.string({ minLength: 1, maxLength: 30 }), fc.oneof(
      fc.string(),
      fc.webUrl(),
      fc.uuid().map((id) => `/api/world/skin/${id}.jpg`),
      fc.uuid().map((id) => `https://elsewhere.example/${id}.jpg`),
    ), (name, url) => {
      const html = renderToStaticMarkup(<Avatar name={name} portraitUrl={url} />);
      const img = /<img src="([^"]*)"/u.exec(html);
      if (img) {
        expect(img[1]).toMatch(ours);
      } else {
        expect(html).toContain('role="img"');
        expect(html).toMatch(/aria-label="[^"]+"/u);
      }
    }));
    expect(initialOf("  deep focus")).toBe("D");
    expect(initialOf("")).toBe("?");
  });
});
