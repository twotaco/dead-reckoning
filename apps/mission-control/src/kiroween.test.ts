import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { FAVICONS, KIROWEEN_DEFAULT, KIROWEEN_KEY, kiroweenOn, kiroweenScript, readChoice, writeChoice, type KiroweenMode } from "./kiroween.js";

const modes = fc.constantFrom<KiroweenMode>("on", "off");
/** What a browser's store may hold under the key: nothing, a valid choice, or anything else. */
const stored = fc.oneof(fc.constant(null), modes, fc.string());

function storeHolding(value: string | null): Pick<Storage, "getItem"> {
  return { getItem: (key: string) => (key === KIROWEEN_KEY ? value : null) };
}

const throwing: Pick<Storage, "getItem" | "setItem"> = {
  getItem: () => { throw new Error("SecurityError"); },
  setItem: () => { throw new Error("QuotaExceededError"); },
};

/** Runs the start-up script against a stubbed page and returns what it did. */
function runScript(script: string, value: string | null | "throws", pathname: string) {
  const attributes: Record<string, string> = {};
  const appended: Array<Record<string, string>> = [];
  const icon: Record<string, string> = { href: "/favicon.svg" };
  const window = {
    localStorage: value === "throws" ? throwing : storeHolding(value),
    location: { pathname },
  };
  const document = {
    documentElement: { setAttribute: (name: string, v: string) => { attributes[name] = v; } },
    createElement: () => {
      const link: Record<string, string> & { setAttribute?: (n: string, v: string) => void } = {};
      link.setAttribute = (n: string, v: string) => { link[n] = v; };
      return link;
    },
    head: { appendChild: (node: Record<string, string>) => { appended.push(node); } },
    getElementById: (id: string) => (id === "favicon" ? { setAttribute: (n: string, v: string) => { icon[n] = v; } } : null),
  };
  new Function("window", "document", script)(window, document);
  return { mode: attributes["data-kiroween"], preloads: appended, icon: icon.href };
}

describe("Kiroween mode", () => {
  it("Property 1: a choice always wins over the default", () => {
    fc.assert(fc.property(modes, modes, (choice, fallback) => {
      expect(kiroweenOn(choice, fallback)).toBe(choice === "on");
      expect(kiroweenOn(null, fallback)).toBe(fallback === "on");
    }));
    expect(kiroweenOn(null)).toBe(KIROWEEN_DEFAULT === "on");
  });

  it("starts in Kiroween for a first-time visitor", () => {
    expect(KIROWEEN_DEFAULT).toBe("on");
    expect(kiroweenOn(readChoice(storeHolding(null)))).toBe(true);
  });

  it("Property 2: a broken or odd store never breaks the page", () => {
    fc.assert(fc.property(stored, (value) => {
      const choice = readChoice(storeHolding(value));
      expect(choice === null || choice === "on" || choice === "off").toBe(true);
      expect(choice).toBe(value === "on" || value === "off" ? value : null);
    }));
    expect(readChoice(throwing)).toBeNull();
    expect(readChoice(undefined)).toBeNull();
    expect(() => writeChoice("off", throwing)).not.toThrow();
  });

  it("Property 3: the start-up script and the module agree", () => {
    fc.assert(fc.property(fc.oneof(stored, fc.constant<"throws">("throws")), modes, (value, fallback) => {
      const { mode, icon } = runScript(kiroweenScript(fallback), value, "/");
      const expected = kiroweenOn(value === "throws" ? null : readChoice(storeHolding(value)), fallback);
      expect(mode).toBe(expected ? "on" : "off");
      // The tab icon is the same mode's: the device by day, the ghost in Kiroween.
      expect(icon).toBe(FAVICONS[expected ? "on" : "off"]);
    }));
  });

  it("preloads only the current mode's hero, and only on the homepage", () => {
    const home = runScript(kiroweenScript("on"), "off", "/");
    expect(home.preloads).toHaveLength(1);
    expect(home.preloads[0]).toMatchObject({ rel: "preload", as: "image", href: "/art/hero-day.jpg", fetchpriority: "high" });
    expect(runScript(kiroweenScript("on"), null, "/").preloads[0]?.href).toBe("/art/hero-night.jpg");
    expect(runScript(kiroweenScript("on"), null, "/worlds/dead-reckoning").preloads).toHaveLength(0);
  });
});
