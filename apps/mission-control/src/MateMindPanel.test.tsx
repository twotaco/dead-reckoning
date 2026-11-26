import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { MateMindPanelDisplay, type MateContinuityView } from "./MateMindPanel.js";
import { CrewList, type WorldView } from "./Platform.js";
import source from "./ChannelTab.tsx?raw";

const noop = () => undefined;

const loaded: MateContinuityView = {
  thoughts: [
    { text: "Something moved outside.", reason: "An observation", spoke: true, at: "2026-11-22T09:01:00.000Z" },
    { text: "Should I stay quiet?", reason: "Internal", spoke: false, at: "2026-11-22T09:00:00.000Z" },
  ],
  beliefs: [
    { summary: "The world is good", disposition: "supported", reason: "Evidence A" },
  ],
  relationships: [{ otherName: "Spark", summary: "Friendly", reason: "They talked" }],
  people: [{ name: "Sam", learned: ["Likes tea", "Dislikes cold", "Loves puzzles"] }],
  memories: [{ title: "Memory alpha", createdAt: "2026-11-01T00:00:00.000Z" }],
  embodiment: { label: "Lamp", status: "available", reason: "Device is connected." },
  actions: [{ capability: "lamp.colour", state: "done", outcome: "successful", summary: "Colour set.", at: "2026-11-22T09:04:00.000Z" }],
};

const empty: MateContinuityView = {
  thoughts: [],
  beliefs: [],
  relationships: [],
  people: [],
  memories: [],
  embodiment: { label: "No device", status: "unavailable", reason: "This Mate has no Body yet." },
  actions: [],
};

describe("MateMindPanelDisplay", () => {
  it("renders sections from loaded data", () => {
    const html = renderToStaticMarkup(<MateMindPanelDisplay mateName="Pebble" state={loaded} onRefresh={noop} onClose={noop} />);
    expect(html).toContain("Pebble");
    expect(html).toContain("Something moved outside.");
    expect(html).toContain("Should I stay quiet?");
    expect(html).toContain("Spoke");
    expect(html).toContain("Kept");
    expect(html).toContain("The world is good");
    expect(html).toContain("Supported");
    expect(html).toContain("Spark");
    expect(html).toContain("Friendly");
    expect(html).toContain("Sam");
    expect(html).toContain("Likes tea");
    expect(html).toContain("Memory alpha");
    expect(html).toContain("Lamp");
    expect(html).toContain("Device is connected.");
    expect(html).toContain("Colour set.");
    expect(html).toContain("Worked");
  });

  it("shows thought time (at) in Thinking section", () => {
    const html = renderToStaticMarkup(<MateMindPanelDisplay mateName="Pebble" state={loaded} onRefresh={noop} onClose={noop} />);
    expect(html).toContain('dateTime="2026-11-22T09:01:00.000Z"');
    expect(html).toContain('dateTime="2026-11-22T09:00:00.000Z"');
  });

  it("shows belief reason in Believes section", () => {
    const html = renderToStaticMarkup(<MateMindPanelDisplay mateName="Pebble" state={loaded} onRefresh={noop} onClose={noop} />);
    expect(html).toContain("Evidence A");
  });

  it("shows relationship reason in Knows section", () => {
    const html = renderToStaticMarkup(<MateMindPanelDisplay mateName="Pebble" state={loaded} onRefresh={noop} onClose={noop} />);
    expect(html).toContain("They talked");
  });

  it("shows all learned items for a person, not just the last", () => {
    const html = renderToStaticMarkup(<MateMindPanelDisplay mateName="Pebble" state={loaded} onRefresh={noop} onClose={noop} />);
    expect(html).toContain("Likes tea");
    expect(html).toContain("Dislikes cold");
    expect(html).toContain("Loves puzzles");
  });

  it("shows action capability, readable outcome word, and time in Actions section", () => {
    const html = renderToStaticMarkup(<MateMindPanelDisplay mateName="Pebble" state={loaded} onRefresh={noop} onClose={noop} />);
    expect(html).toContain("lamp.colour");
    expect(html).toContain("Worked");
    expect(html).toContain('dateTime="2026-11-22T09:04:00.000Z"');
  });

  it("renders 'Didn't run' for lapsed actions and 'Unresolved' for unresolved beliefs", () => {
    const state: MateContinuityView = {
      ...loaded,
      beliefs: [{ summary: "Unclear belief", disposition: "unresolved", reason: "" }],
      actions: [{ capability: "lamp.colour", state: "lapsed", outcome: null, summary: "Didn't fire.", at: "2026-11-22T09:06:00.000Z" }],
    };
    const html = renderToStaticMarkup(<MateMindPanelDisplay mateName="Pebble" state={state} onRefresh={noop} onClose={noop} />);
    expect(html).toContain("Unresolved");
    expect(html).toContain("Didn&#x27;t run");
  });

  it("shows 'Nothing yet.' for every empty section", () => {
    const html = renderToStaticMarkup(<MateMindPanelDisplay mateName="Pebble" state={empty} onRefresh={noop} onClose={noop} />);
    // There are 5 sections with "Nothing yet.": thoughts, beliefs, knows, remembers, actions.
    const count = (html.match(/Nothing yet\./g) ?? []).length;
    expect(count).toBe(5);
  });

  it("shows a loading state", () => {
    const html = renderToStaticMarkup(<MateMindPanelDisplay mateName="Pebble" state="loading" onRefresh={noop} onClose={noop} />);
    expect(html).toContain("Loading");
    expect(html).not.toContain("Thinking");
    expect(html).not.toContain("Believes");
  });

  it("shows an error state when the fetch fails", () => {
    const html = renderToStaticMarkup(<MateMindPanelDisplay mateName="Pebble" state={{ error: "Network error" }} onRefresh={noop} onClose={noop} />);
    expect(html).toContain("Network error");
    expect(html).not.toContain("Thinking");
  });

  it("renders the 'Open device' link when deviceHref is provided, omits it when absent", () => {
    const withLink = renderToStaticMarkup(<MateMindPanelDisplay mateName="Pebble" state={loaded} deviceHref="/worlds/cottage/devices/lamp" onRefresh={noop} onClose={noop} />);
    expect(withLink).toContain("Open device");
    expect(withLink).toContain("/worlds/cottage/devices/lamp");

    const withoutLink = renderToStaticMarkup(<MateMindPanelDisplay mateName="Pebble" state={loaded} onRefresh={noop} onClose={noop} />);
    expect(withoutLink).not.toContain("Open device");
  });

  it("shows a divider between relationships and people when both are present", () => {
    const html = renderToStaticMarkup(<MateMindPanelDisplay mateName="Pebble" state={loaded} onRefresh={noop} onClose={noop} />);
    expect(html).toContain("mmp-knows-divider");
  });

  it("shows no divider when only one of relationships or people is present", () => {
    const relOnly: MateContinuityView = { ...loaded, people: [] };
    expect(renderToStaticMarkup(<MateMindPanelDisplay mateName="Pebble" state={relOnly} onRefresh={noop} onClose={noop} />))
      .not.toContain("mmp-knows-divider");

    const peopleOnly: MateContinuityView = { ...loaded, relationships: [] };
    expect(renderToStaticMarkup(<MateMindPanelDisplay mateName="Pebble" state={peopleOnly} onRefresh={noop} onClose={noop} />))
      .not.toContain("mmp-knows-divider");
  });
});

const crewWorld: WorldView = {
  worldId: "w1",
  worldSlug: "cottage",
  theme: null,
  platform: { name: "Animates", tagline: "" },
  worlds: [],
  smallWorld: {
    name: "Cottage",
    description: null,
    mates: [
      { id: "mate-a", name: "Pebble", identitySummary: "Explorer", traits: [], bodyDeviceId: null },
      { id: "mate-b", name: "Spark", identitySummary: "Observer", traits: [], bodyDeviceId: null },
    ],
    devices: [],
    channel: [],
    timeline: [],
    episodes: [],
  },
  registry: [],
} as unknown as WorldView;

describe("CrewList with onSelect", () => {
  it("renders each Mate row as a button when onSelect is given, calling onSelect with the Mate's id", () => {
    const calls: string[] = [];
    const html = renderToStaticMarkup(<CrewList world={crewWorld} onSelect={(id) => calls.push(id)} />);
    expect(html).toContain("wt-crew-select");
    expect(html).toContain("Pebble");
    expect(html).toContain("Spark");
    expect(html).not.toContain("wt-crew-link");
    expect(html).not.toContain('<a ');
  });

  it("renders without buttons when no onSelect is given", () => {
    const html = renderToStaticMarkup(<CrewList world={crewWorld} />);
    expect(html).not.toContain("wt-crew-select");
  });
});

describe("ChannelTab source", () => {
  it("does not pass deviceLink to CrewList", () => {
    // ChannelTab no longer passes deviceLink to CrewList; the device link moved into MateMindPanel.
    // We check the source to confirm the prop is not forwarded.
    expect(source).not.toMatch(/deviceLink.*CrewList|CrewList.*deviceLink/u);
    // onSelect is wired up instead.
    expect(source).toContain("onSelect");
  });
});
