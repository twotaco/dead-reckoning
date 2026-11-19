import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";

import { CAST, Home } from "./Home.js";
import { setKiroween } from "./kiroween.js";
import type { Route, WorldView } from "./Platform.js";

const navigate: (to: Route) => () => void = () => () => undefined;

const world = {
  worldId: "6f1c2a4e-9b7d-4c3a-8e21-5d0f3b9a7c11",
  worldSlug: "dead-reckoning",
  theme: null,
  platform: { name: "Animates", tagline: "" },
  worlds: [
    { id: "dead-reckoning", name: "Dead Reckoning", status: "live", featured: true, route: "/world", summary: "A Halloween mystery." },
    { id: "cottage-guardian", name: "Cottage Guardian", status: "planned", featured: false, route: null, summary: "Looks after a house." },
  ],
  smallWorld: { name: "Dead Reckoning", description: "", mates: [], devices: [], channel: [], timeline: [], episodes: [] },
  registry: [],
} as unknown as WorldView;

const painted = {
  ...world,
  theme: {
    schemaVersion: 2, name: "Haunted Hillstorm", headingFont: "Bebas Neue", bodyFont: "Lato", headingCase: "uppercase", radius: 12,
    colors: { background: "#0d1b2a", surface: "#1b263b", field: "#2a3547", text: "#e0e0e0", textSoft: "#b0b0b0", muted: "#8d8d8d",
      border: "#3a4a5f", rule: "#2d3c50", accent: "#ffffff", accentText: "#1b263b", positive: "#4caf50", caution: "#ff9800" },
    backdrop: { imageId: "3646f690-851f-4712-849d-650119f72849" },
    backdropUrl: "/api/world/skin/3646f690-851f-4712-849d-650119f72849.jpg",
  },
} as unknown as WorldView;

function render(view: WorldView | undefined, signedIn = false): string {
  return renderToStaticMarkup(<Home world={view} navigate={navigate}
    session={signedIn ? { kind: "signed_in", email: "maker@example.com" } : { kind: "signed_out" }} />);
}

afterEach(() => { setKiroween(true); });

describe("the Animates homepage", () => {
  it("sends Create your world to sign-in, or to My worlds when signed in, and Watch to the featured World", () => {
    const out = render(world);
    expect(out).toMatch(/<a class="home-button home-button-primary" href="\/sign-in">Create your world<\/a>/u);
    expect(out).toMatch(/<a class="home-button home-button-glass" href="\/world">Watch Dead Reckoning<\/a>/u);
    expect(render(world, true)).toMatch(/<a class="home-button home-button-primary" href="\/my-worlds">Create your world<\/a>/u);
  });

  it("shows a card per World, Live now or Coming next, and only a World with a route is a link", () => {
    const out = render(world);
    expect(out).toMatch(/<a class="home-world" href="\/world">[\s\S]*?Live now[\s\S]*?Dead Reckoning/u);
    expect(out).toMatch(/<article class="home-world">[\s\S]*?Coming next[\s\S]*?Cottage Guardian/u);
    expect(out).not.toMatch(/<a class="home-world" href="[^"]*">[\s\S]{0,400}Cottage Guardian/u);
  });

  it("shows the featured World's own painted picture when its skin has one, and homepage art otherwise", () => {
    expect(render(painted)).toContain('src="/api/world/skin/3646f690-851f-4712-849d-650119f72849.jpg"');
    expect(render(painted)).toContain("Dead Reckoning&#x27;s own painted background");
    expect(render(world)).not.toContain("/api/world/skin/");
  });

  it("offers two ideas to start from and the four steps in order", () => {
    const out = render(world);
    expect(out.match(/Start one like it/gu)).toHaveLength(2);
    expect(out).toMatch(/<ol class="home-steps">(?:[\s\S]*?<li>){4}/u);
    expect(out.indexOf("Connect what you have")).toBeLessThan(out.indexOf("Share the episode"));
  });

  it("gives every picture a description, except the decorative hero layers", () => {
    const out = render(world);
    for (const tag of out.match(/<img [^>]*>/gu) ?? []) {
      const alt = /alt="([^"]*)"/u.exec(tag)?.[1];
      expect(alt, tag).toBeDefined();
      if (alt === "") expect(tag).toMatch(/home-hero-picture|width="52"|card-workshop/u);
    }
    for (const member of CAST) expect(out).toContain(member.name);
  });

  it("shows the night hero, the ghost costumes and the Kiroween lines in Kiroween, and the daytime cast otherwise", () => {
    const night = render(world);
    expect(night).toContain('src="/art/hero-night.jpg"');
    expect(night).not.toContain('src="/art/hero-day.jpg"');
    expect(night).toContain("/art/moulder-ghost.jpg");
    expect(night).toContain("I am not hiding. I am undercover.");
    setKiroween(false);
    const day = render(world);
    expect(day).toContain("Give your devices a personality and see what they get up to.");
    expect(day).toContain("/art/moulder.jpg");
    expect(day).toContain("Probably a deer. Probably.");
  });

  it("still stands when the public World could not be read", () => {
    const out = render(undefined);
    expect(out).toContain("Create your world");
    expect(out).not.toContain("Watch Dead Reckoning");
    expect(out).not.toContain("Read today");
    expect(out.match(/Start one like it/gu)).toHaveLength(2);
    expect(out).toContain("Every device has a personality waiting");
  });
});
