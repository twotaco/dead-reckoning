/// <reference types="node" />
import { readFileSync } from "node:fs";

import fc from "fast-check";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";

import { setKiroween } from "./kiroween.js";
import { FALLBACK_WORLD_ART, fallbackWorldArt, MyWorlds, SignIn, type MemberWorld } from "./MakerPages.js";
import { contrastRatio } from "./skin.js";
import type { SessionState } from "./session.js";

const template = readFileSync(new URL("./world-template.css", import.meta.url), "utf8");
const plain = readFileSync(new URL("./plain-pages.css", import.meta.url), "utf8");
const look = readFileSync(new URL("./platform-look.css", import.meta.url), "utf8");

/** The custom properties a block of CSS defines, with their values. */
function tokens(block: string): Map<string, string> {
  return new Map([...block.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/gu)].map((match) => [match[1]!, match[2]!.trim()]));
}
const blockOf = (css: string, selector: string) => {
  const start = css.indexOf(`${selector} {`);
  return css.slice(start, css.indexOf("\n}", start));
};
const day = tokens(blockOf(look, ":root"));
const night = new Map([...day, ...tokens(blockOf(look, ':root[data-kiroween="on"]'))]);
const plainVariables = tokens(blockOf(plain, ".plain-page"));
const derived = tokens(blockOf(template, ".world-skin"));

const signedIn: SessionState = { kind: "signed_in", email: "maker@example.com" } as SessionState;
const signedOut: SessionState = { kind: "signed_out" } as SessionState;
const navigate = () => () => undefined;
const WORLD = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4e";
const world = (extra: Partial<MemberWorld> = {}): MemberWorld => ({
  environmentId: WORLD, slug: "garage", name: "Garage workshop", description: "A bench, a printer and a cat.",
  role: "administrator", personal: true, backdropUrl: null, ...extra,
});

afterEach(() => { setKiroween(true); });

describe("the plain pages' look", () => {
  it("Property 1: every skin variable the template reads is set, from tokens defined in both modes", () => {
    const read = new Set([...template.matchAll(/var\((--[\w-]+)\)/gu)].map((match) => match[1]!));
    for (const name of read) {
      expect(plainVariables.has(name) || derived.has(name), `${name} is not set on the plain pages`).toBe(true);
    }
    for (const value of plainVariables.values()) {
      for (const [, token] of value.matchAll(/var\((--pl-[\w-]+)\)/gu)) {
        expect(day.has(token!), `${token} has no daytime value`).toBe(true);
        expect(night.has(token!), `${token} has no Kiroween value`).toBe(true);
      }
    }
  });

  it("Property 2: text on the plain pages is readable in daytime and in Kiroween", () => {
    const pairs = [
      ["--pl-text", "--pl-bg"], ["--pl-soft", "--pl-bg"], ["--pl-muted", "--pl-bg"],
      ["--pl-text", "--pl-card"], ["--pl-soft", "--pl-card"], ["--pl-muted", "--pl-card"], ["--pl-positive", "--pl-card"],
      ["--pl-text", "--pl-field"], ["--pl-on-primary", "--pl-primary"], ["--pl-on-caution", "--pl-caution"],
    ] as const;
    fc.assert(fc.property(fc.constantFrom(day, night), fc.constantFrom(...pairs), (mode, [text, background]) => {
      expect(contrastRatio(mode.get(text)!, mode.get(background)!), `${text} on ${background}`).toBeGreaterThanOrEqual(4.5);
    }));
  });

  it("Property 3: a World without a picture always gets the same homepage picture", () => {
    fc.assert(fc.property(fc.uuid(), (id) => {
      const art = fallbackWorldArt(id);
      expect(FALLBACK_WORLD_ART).toContain(art);
      expect(fallbackWorldArt(id)).toBe(art);
    }));
  });
});

describe("Sign-in", () => {
  it("offers the email form beside Deep Focus, in its sheet in Kiroween", () => {
    const html = renderToStaticMarkup(<SignIn session={signedOut} navigate={navigate} />);
    expect(html).toContain("<h1>Sign in to Animates</h1>");
    expect(html).toContain('<input id="sign-in-email" type="email"');
    expect(html).toContain(">Email me a link</button>");
    expect(html).toContain('src="/art/focus-ghost.jpg"');
    setKiroween(false);
    const daytime = renderToStaticMarkup(<SignIn session={signedOut} navigate={navigate} />);
    expect(daytime).toContain('src="/art/focus.jpg"');
    expect(daytime).not.toContain("focus-ghost");
  });

  it("lets someone who was given a password sign in with it", () => {
    const linkFirst = renderToStaticMarkup(<SignIn session={signedOut} navigate={navigate} />);
    expect(linkFirst).toContain(">I have a password</button>");
    expect(linkFirst).not.toContain("sign-in-password");
    const html = renderToStaticMarkup(<SignIn session={signedOut} navigate={navigate} initialWithPassword />);
    expect(html).toContain('<input id="sign-in-email" type="email"');
    expect(html).toContain('<input id="sign-in-password" type="password"');
    expect(html).toContain(">Sign in</button>");
    expect(html).toContain(">Email me a link instead</button>");
    expect(html).not.toContain(">Email me a link</button>");
  });

  it("says where the link went once it is sent", () => {
    const html = renderToStaticMarkup(<SignIn session={signedOut} navigate={navigate} initialSentTo="maker@example.com" />);
    expect(html).toContain("Check maker@example.com for your sign-in link. You can close this tab.");
    expect(html).not.toContain("sign-in-email");
  });

  it("tells a signed-in maker who they are and leads to their worlds", () => {
    const html = renderToStaticMarkup(<SignIn session={signedIn} navigate={navigate} />);
    expect(html).toContain("Signed in as maker@example.com.");
    expect(html).toContain('href="/my-worlds"');
  });
});

describe("My worlds", () => {
  it("shows each World as a picture card with its name, what's there and the member's role", () => {
    const painted = "/api/world/skin/3646f690-851f-4712-849d-650119f72849.jpg";
    const html = renderToStaticMarkup(<MyWorlds session={signedIn} navigate={navigate} initialWorlds={[world({ backdropUrl: painted })]} />);
    expect(html).toContain('<a class="pp-world" href="/worlds/garage">');
    expect(html).toContain(`<img src="${painted}" alt="Garage workshop&#x27;s own painted picture"`);
    expect(html).toContain('<span class="pp-name">Garage workshop</span>');
    expect(html).toContain("A bench, a printer and a cat.");
    expect(html).toContain('<span class="pp-role">Owner</span>');
    expect(html).toContain("<strong>Create a world</strong>");
  });

  it("shows a homepage picture for a World without its own", () => {
    const html = renderToStaticMarkup(<MyWorlds session={signedIn} navigate={navigate} initialWorlds={[world()]} />);
    expect(html).toContain(`src="${fallbackWorldArt(WORLD).src}"`);
  });

  it("invites a maker with no World to create their first", () => {
    const html = renderToStaticMarkup(<MyWorlds session={signedIn} navigate={navigate} initialWorlds={[]} />);
    expect(html).toContain("<strong>Create your first world</strong>");
    expect(html).not.toContain("pp-world\"");
  });

  it("creates a World in a dialog with today's fields", () => {
    const html = renderToStaticMarkup(<MyWorlds session={signedIn} navigate={navigate} initialWorlds={[]} initialCreating />);
    expect(html).toContain("Create a world");
    expect(html).toContain('id="world-name"');
    expect(html).toContain('id="world-address"');
    expect(html).toContain('id="world-description"');
    expect(html).toContain("It can&#x27;t be changed later.");
    expect(html).toContain(">Create world</button>");
  });

  it("asks a signed-out visitor to sign in", () => {
    const html = renderToStaticMarkup(<MyWorlds session={signedOut} navigate={navigate} />);
    expect(html).toContain("<h1>This page needs an account</h1>");
    expect(html).toContain('href="/sign-in"');
  });
});
