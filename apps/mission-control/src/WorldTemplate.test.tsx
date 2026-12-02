import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { DirectorSettings, type MemberWorldView } from "./MakerPages.js";
import { WorldSetup } from "./setup-with-device-manage.js";
import { Channel, CrewList, type ChannelEntry, type WorldView } from "./Platform.js";

const cam = {
  id: "cam", alias: "Deck cam", placement: "Deck", paused: false, mateId: "m3", parts: [], lastReportedAt: null,
  model: { id: "tapo", manufacturer: "TP-Link", model: "Tapo C520WS", category: "Camera", connection: "local_bridge" as const },
  capabilities: [{ name: "onvif.ptz-control", kind: "action" as const, summary: "Pan and tilt.", status: "unverified" as const, detail: "" }],
};
const view = {
  worldId: "w1", worldSlug: "test", theme: null, platform: { name: "Animates", tagline: "" }, worlds: [], registry: [],
  smallWorld: {
    name: "Test", description: "", channel: [], timeline: [], episodes: [],
    mates: [
      { id: "m3", name: "Deep Focus", identitySummary: "A terse informant.", traits: [], bodyDeviceId: "cam" },
      { id: "m9", name: "Gizmo", identitySummary: "Waiting.", traits: [], bodyDeviceId: null },
    ],
    devices: [cam],
  },
  world: { id: "w1", role: "administrator", canEdit: true, canSpeak: true, themePrompt: null, scenario: "", heartbeatMinutes: null,
    mode: "setup", hours: null, timeZone: "UTC" },
} as unknown as MemberWorldView;

const entry = (more: Partial<ChannelEntry>): ChannelEntry => ({
  id: "e", at: "2026-11-19T09:00:00.000Z", kind: "mate", speaker: "Deep Focus", mateId: "m3", text: "02:14.", addressedTo: [],
  wake: "trigger", showedPicture: false, ...more,
});

describe("the World template's pages", () => {
  it("puts each device in its own card, with Try it first, less common actions under More and Remove apart", () => {
    const html = renderToStaticMarkup(<WorldSetup view={view} change={async () => true} />);
    expect(html).toContain('<ul class="setup-list">');
    expect(html).toMatch(/<div class="device-actions"><button type="button" disabled="" title="[^"]*">Try it<\/button>/u);
    expect(html).toMatch(/<details class="wt-more"><summary>More<\/summary>[\s\S]*?Detach Deep Focus[\s\S]*?<\/details><button type="button" class="danger"/u);
    expect(html).toContain('<span class="wt-kind">Action</span>');
    expect(html).toContain("Add another device");
  });

  it("asks before removing or detaching, naming what goes and what stays, and does nothing until confirmed", () => {
    const html = renderToStaticMarkup(<WorldSetup view={view} change={async () => true} />);
    expect(html).not.toContain("window.confirm");
    expect(html).toMatch(/<dialog class="wt-dialog"[^>]*><div class="wt-dialog-head"><h2[^>]*>Remove Deck cam\?<\/h2>/u);
    expect(html).toMatch(/<h2[^>]*>Detach Deep Focus\?<\/h2>/u);
    // A closed dialog renders no body or buttons, so nothing can be pressed before it opens.
    expect(html).not.toContain(">Keep it<");
  });

  it("shows the waiting Mates and the Gateways side by side, each in its own panel", () => {
    const html = renderToStaticMarkup(<WorldSetup view={view} change={async () => true} />);
    expect(html).toMatch(/<div class="wt-pair"><section class="wt-panel" aria-labelledby="waiting-title">/u);
    expect(html).toContain("Edit Gizmo");
    expect(html).toContain("Remove Gizmo");
  });

  it("groups the Director's settings into Story, Mode, Rhythm and Limits, with Mode as two cards and save off until a change", () => {
    const html = renderToStaticMarkup(<DirectorSettings view={view} change={async () => true} />);
    const groups = [...html.matchAll(/<div class="wt-group-label"><h4>([^<]+)<\/h4>/gu)].map((match) => match[1]);
    expect(groups).toEqual(["Story", "Mode", "Rhythm", "Limits"]);
    expect(html.match(/<label class="wt-choice">/gu)).toHaveLength(2);
    expect(html).toMatch(/<button type="submit" disabled=""[^>]*>Save director<\/button>/u);
  });

  // Replaced by A quiet Channel, Requirements 2.1 and 3.3: Director notes and Cards are drawn only with Device activity on.
  it("shows every kind of Channel entry in its own form", () => {
    const html = renderToStaticMarkup(<Channel deviceActivity entries={[
      entry({ id: "1" }),
      entry({ id: "2", kind: "member", speaker: "Rob", mateId: null, addressedTo: ["Deep Focus"], text: "Look again?" }),
      entry({ id: "3", kind: "director", speaker: "Director", mateId: null, text: "Asked Deep Focus to look." }),
      entry({ id: "4", kind: "card", speaker: "Humidity sensor", mateId: null, text: "Humidity 86%." }),
    ]} />);
    expect(html).toMatch(/<li class="channel-mate" data-line="[^"]+"><div class="wt-msg"><span class="wt-avatar"[^>]*role="img" aria-label="Deep Focus">D<\/span><div class="wt-bubble">/u);
    // Replaced by People in the Channel, Requirement 2.1: a member's line is drawn like a cast line, with a face and a bubble.
    expect(html).toMatch(/<li class="channel-member" data-line="[^"]+"><div class="wt-msg"><span class="wt-avatar"[^>]*aria-label="Rob">R<\/span><div class="wt-bubble"><p class="channel-meta"><strong>Rob<\/strong> to Deep Focus/u);
    expect(html).toMatch(/<li class="channel-director" data-line="[^"]+">/u);
    expect(html).toMatch(/<li class="channel-card" data-line="[^"]+"><p><span class="card-kicker">Humidity sensor<\/span>/u);
  });

  it("offers to say hello in a quiet Channel, only to someone who may speak", () => {
    expect(renderToStaticMarkup(<Channel entries={[]} composer={<form />} />)).toContain(">Say hello</button>");
    expect(renderToStaticMarkup(<Channel entries={[]} />)).not.toContain("Say hello");
  });

  it("lists the crew beside the Channel with who is awake", () => {
    const html = renderToStaticMarkup(<CrewList world={view as WorldView} />);
    expect(html).toMatch(/Deep Focus<\/strong><small>Deck cam<\/small><\/span><span class="wt-status ok">Awake/u);
    expect(html).toMatch(/Gizmo<\/strong><small>Waiting for a device<\/small><\/span><span class="wt-status">Asleep/u);
  });
});
