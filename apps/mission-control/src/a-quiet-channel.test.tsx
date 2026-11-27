import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { actionLine, actionWord, channelRows, isShown, shownLines, type ActionState } from "./channel-lines.js";
import { countAfter } from "./channel-scroll.js";
import { ChannelTab, deviceActivityKey, readDeviceActivity } from "./ChannelTab.js";
import { DeviceFeed } from "./DevicePage.js";
import type { MemberWorldView } from "./MakerPages.js";
import { ActionCard, announceLines, Channel, chipActionOf, CrewList, type ChannelEntry, type WorldView } from "./Platform.js";

const WORLD = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4f";
const ME = "11111111-2222-4333-8444-555555555556";
const NOW = new Date("2026-11-22T12:00:00.000Z");
const at = (minutes: number) => new Date(Date.parse("2026-11-22T10:00:00.000Z") + minutes * 60_000).toISOString();

let n = 0;
const line = (more: Partial<ChannelEntry>): ChannelEntry => {
  n += 1;
  return {
    id: `q${n}`, sequence: n, at: at(0), kind: "mate", speaker: "Pebble", mateId: "m1", text: `Line ${n}.`,
    addressedTo: [], wake: "mention", showedPicture: false, ...more,
  };
};
const card = (more: Partial<ChannelEntry> = {}) => line({ kind: "card", speaker: "Lamp", mateId: null, text: "Power is on.", ...more });
const director = (more: Partial<ChannelEntry> = {}) => line({ kind: "director", speaker: "Director", mateId: null, text: "Asked Pebble to look.", ...more });

/** A done action whose evidence cites a reading by its technical name. */
const doneProposal = {
  actionId: "a1", what: "setting the light's colour to hue 320, saturation 100", state: "done" as const, outcome: "successful" as const,
  summary: "Set the colour.", evidence: { reason: "The light reported the new hue.", missing: null,
    cited: [{ reading: "tapo.reading.hue", at: at(1), summary: "Hue 320." }] },
};

describe("which lines the Channel shows (A quiet Channel, Requirement 2)", () => {
  it("hides Cards and Director notes unless Device activity is on, and shows everyone's words always", () => {
    for (const kind of ["mate", "member"] as const) {
      expect(isShown({ kind }, false)).toBe(true);
      expect(isShown({ kind }, true)).toBe(true);
    }
    for (const kind of ["card", "director"] as const) {
      expect(isShown({ kind }, false)).toBe(false);
      expect(isShown({ kind }, true)).toBe(true);
    }
  });

  it("groups a run across hidden Cards, and gives a day that holds only hidden lines no divider", () => {
    const lines = [
      card({ at: "2026-11-21T22:00:00.000Z" }), director({ at: "2026-11-21T22:01:00.000Z" }),
      line({ at: at(0) }), card({ at: at(1) }), card({ at: at(2) }), line({ at: at(3) }),
    ];
    const rows = channelRows(shownLines(lines, false), { timeZone: "UTC", now: NOW });
    expect(rows.map((row) => (row.type === "day" ? row.label : row.continued))).toEqual(["Today", false, true]);
    // With Device activity on, the Cards are back in place and break the run, as before.
    const all = channelRows(shownLines(lines, true), { timeZone: "UTC", now: NOW });
    expect(all.map((row) => (row.type === "day" ? row.label : row.continued))).toEqual(["Yesterday", false, false, "Today", false, false, false, false]);
  });

  it("counts and announces only shown lines as new", () => {
    const before = line({ at: at(0) });
    const fresh = [card({ at: at(1) }), line({ at: at(2), text: "I see it." }), director({ at: at(3) })];
    const shown = shownLines([before, ...fresh], false);
    expect(countAfter(shown.map((item) => item.id), before.id)).toBe(1);
    expect(announceLines(shownLines(fresh, false))).toBe("Pebble: I see it.");
  });
});

describe("the Action_Chip's words (Requirement 1.2)", () => {
  it("names every state and outcome in words", () => {
    expect(actionWord("done", "successful")).toBe("worked");
    expect(actionWord("done", "failed")).toBe("didn't work");
    expect(actionWord("done", "inconclusive")).toBe("not sure");
    expect(actionWord("done", null)).toBe("not sure");
    expect(actionWord("approved", null)).toBe("doing it");
    expect(actionWord("running", null)).toBe("doing it");
    expect(actionWord("declined", null)).toBe("declined");
    expect(actionWord("lapsed", null)).toBe("didn't do");
  });

  it("says who did what, and how it went, in one plain sentence", () => {
    expect(actionLine("Pebble", "setting the light's colour to hue 320, saturation 100", "done", "successful"))
      .toBe("Pebble: setting the light's colour to hue 320, saturation 100. It worked.");
    const states: ActionState[] = ["approved", "running", "declined", "lapsed"];
    for (const state of states) expect(actionLine("Pebble", "a short run.", state, null)).toMatch(/^Pebble: a short run\. It[^.]*\.$/u);
    expect(actionLine("Pebble", "a short run", "done", "failed")).toBe("Pebble: a short run. It didn't work.");
  });
});

describe("the Channel, quiet by default (Requirements 1, 2, 3.3)", () => {
  const entries = [line({ at: at(0), text: "Is the lamp on?" }), card({ at: at(1) }), director({ at: at(2) }), line({ at: at(3), text: "It is." })];

  it("draws no Card or Director note with the switch off", () => {
    const html = renderToStaticMarkup(<Channel entries={entries} now={NOW} timeZone="UTC" />);
    expect(html).toContain("Is the lamp on?");
    expect(html).toContain("It is.");
    expect(html).not.toContain("Power is on.");
    expect(html).not.toContain("Asked Pebble to look.");
    expect(html).not.toContain("channel-card");
    expect(html).not.toContain("channel-director");
    // The two lines from Pebble are one run.
    expect(html).toContain('class="channel-mate is-continued"');
  });

  it("says the latest lines are device activity, not that the Channel is quiet, when talk may be further back", () => {
    const cards = Array.from({ length: 60 }, (_, index) => card({ at: at(index) }));
    const html = renderToStaticMarkup(<Channel entries={cards} now={NOW} timeZone="UTC" loadEarlier={async () => ({ entries: [], more: false })} />);
    expect(html).toContain("Only device activity in the latest lines.");
    expect(html).toContain("Show earlier");
    expect(html).not.toContain("The channel is quiet.");
  });

  it("invites a hello when every line is hidden and there is nothing further back", () => {
    const html = renderToStaticMarkup(<Channel entries={[card({ at: at(0) })]} now={NOW} timeZone="UTC" />);
    expect(html).toContain("The channel is quiet.");
    expect(html).not.toContain("Only device activity");
  });

  it("draws both in place, as narrow lines across the middle, with the switch on", () => {
    const html = renderToStaticMarkup(<Channel entries={entries} now={NOW} timeZone="UTC" deviceActivity />);
    expect(html).toMatch(/<li class="channel-card" data-line="[^"]+"><p><span class="card-kicker">Lamp<\/span> <span>Power is on.<\/span>/u);
    expect(html).toMatch(/<li class="channel-director" data-line="[^"]+">.*Asked Pebble to look./u);
    expect(html.indexOf("Is the lamp on?")).toBeLessThan(html.indexOf("Power is on."));
    expect(html.indexOf("Asked Pebble to look.")).toBeLessThan(html.indexOf("It is."));
  });

  it("shows the empty Channel's invitation when every line is hidden", () => {
    const html = renderToStaticMarkup(<Channel entries={[card(), director()]} composer={<form />} />);
    expect(html).toContain("The channel is quiet.");
    expect(html).toContain(">Say hello</button>");
  });

  it("puts a chip on a done action's line, with its state and none of its diagnostics", () => {
    const html = renderToStaticMarkup(<Channel entries={[line({ text: "There, pink.", proposal: doneProposal })]} decide={() => undefined} />);
    expect(html).toMatch(/<button type="button" class="wt-action-chip is-done" aria-haspopup="dialog"><svg[^>]*aria-hidden="true"/u);
    expect(html).toContain("<span class=\"wt-chip-what\">setting the light&#x27;s colour to hue 320, saturation 100</span>");
    expect(html).toContain(">worked</span></button>");
    expect(html).not.toContain("tapo.");
    expect(html).not.toContain("Did:");
    expect(html).not.toContain("Set the colour.");
    expect(html).not.toContain("wt-chip-caution");
  });

  it("marks a failed action with a caution dot beside its words", () => {
    const html = renderToStaticMarkup(<Channel entries={[line({ proposal: { ...doneProposal, outcome: "failed" } })]} />);
    expect(html).toMatch(/class="wt-action-chip is-done is-failed"/u);
    expect(html).toContain('<span class="wt-chip-caution" aria-hidden="true"></span>didn&#x27;t work</span>');
  });

  it("keeps an action waiting for approval in full on the line, with Approve and Decline", () => {
    const waiting = line({ proposal: { actionId: "a2", what: "a short run", state: "waiting_for_approval", outcome: null, summary: "Waiting for someone to approve it." } });
    const html = renderToStaticMarkup(<Channel entries={[waiting]} decide={() => undefined} />);
    expect(html).toContain("Asks to do:</strong> a short run.");
    expect(html).toContain("Approve Pebble&#x27;s run");
    expect(html).toContain(">Decline</button>");
    expect(html).not.toContain("wt-action-chip");
  });

  it("gives a public visitor's line with an action the chip, and one without none", () => {
    const withAction = line({ action: { what: "a short run", state: "running", outcome: null } });
    const html = renderToStaticMarkup(<Channel entries={[withAction]} />);
    expect(html).toContain("wt-action-chip is-running");
    expect(html).toContain(">doing it</span></button>");
    expect(renderToStaticMarkup(<Channel entries={[line({})]} />)).not.toContain("wt-action-chip");
    expect(renderToStaticMarkup(<Channel entries={[line({ action: null })]} />)).not.toContain("wt-action-chip");
  });

  it("derives a member's chip from the proposal, and none while it waits", () => {
    expect(chipActionOf(line({ proposal: doneProposal }))).toMatchObject({ what: doneProposal.what, state: "done", outcome: "successful" });
    expect(chipActionOf(line({ proposal: { ...doneProposal, state: "waiting_for_approval", outcome: null } }))).toBeNull();
    expect(chipActionOf(line({}))).toBeNull();
  });
});

describe("the Action_Card (Requirements 1.3, 1.4)", () => {
  it("tells a visitor one plain sentence and nothing more", () => {
    const html = renderToStaticMarkup(<ActionCard entry={line({ action: { what: "taking a picture", state: "done", outcome: "inconclusive" } })} />);
    expect(html).toContain("Pebble: taking a picture. It isn&#x27;t clear whether it worked.");
    expect(html).not.toContain("wt-action-details");
  });

  it("gives a member the sentence, then the device's summary, the reason, the readings and the picture", () => {
    const html = renderToStaticMarkup(<ActionCard entry={line({
      proposal: { ...doneProposal, pictureUrl: "/api/world/stills/7a000000-0000-4000-8000-0000000000cc.jpg" } })} />);
    expect(html).toContain("Pebble: setting the light&#x27;s colour to hue 320, saturation 100. It worked.");
    expect(html).toContain("Set the colour.");
    expect(html).toContain("The light reported the new hue.");
    expect(html).toContain("Shown by <code>tapo.reading.hue</code>");
    expect(html).toContain('<img src="/api/world/stills/7a000000-0000-4000-8000-0000000000cc.jpg"');
  });
});

const memberView = (role: "administrator" | "operator" | "observer") => ({
  worldId: WORLD, worldSlug: "test-world", theme: null, platform: { name: "Animates", tagline: "" }, worlds: [], registry: [],
  smallWorld: {
    name: "Test", description: "", channel: [card(), line({ text: "Hello there." })], timeline: [], episodes: [], people: [],
    mates: [
      { id: "m1", name: "Pebble", bodyDeviceId: "d1", portraitUrl: null },
      { id: "m2", name: "Tumble", bodyDeviceId: null, portraitUrl: null },
    ],
    devices: [{ id: "d1", alias: "Lamp", paused: false }],
  },
  world: { id: WORLD, role, canEdit: role === "administrator", canSpeak: role !== "observer", canApprove: role !== "observer",
    themePrompt: null, scenario: "", heartbeatMinutes: null, timeZone: "UTC" },
  me: { userId: ME, displayName: "Sam", portraitUrl: null },
}) as unknown as MemberWorldView;

const renderTab = (view: WorldView, member?: MemberWorldView) => renderToStaticMarkup(
  <ChannelTab view={view} member={member} environmentId={WORLD} change={async () => true} setView={() => undefined} portraits={new Map()} />);

describe("the Owner's Device activity switch (Requirement 3)", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it("is beside Earlier turns for an administrator, off by default, and absent for an operator, an observer or a visitor", () => {
    const owner = renderTab(memberView("administrator"), memberView("administrator"));
    expect(owner).toMatch(/<div class="wt-earlier"><button[^>]*>Earlier turns<\/button><label class="wt-switch"><input type="checkbox" role="switch"\/>/u);
    expect(owner).toContain("Show device activity");
    expect(owner).not.toContain("Power is on.");
    for (const role of ["operator", "observer"] as const) {
      expect(renderTab(memberView(role), memberView(role))).not.toContain("Show device activity");
    }
    expect(renderTab(memberView("administrator"))).not.toContain("Show device activity");
  });

  it("is remembered for each World in the browser, and off where the browser keeps nothing", () => {
    const kept = new Map<string, string>([[deviceActivityKey(WORLD), "1"]]);
    vi.stubGlobal("window", { localStorage: { getItem: (key: string) => kept.get(key) ?? null } });
    expect(deviceActivityKey(WORLD)).toBe(`animates.deviceActivity.${WORLD}`);
    expect(readDeviceActivity(WORLD)).toBe(true);
    expect(readDeviceActivity("another-world")).toBe(false);
    vi.stubGlobal("window", { get localStorage(): Storage { throw new Error("blocked"); } });
    expect(readDeviceActivity(WORLD)).toBe(false);
  });

  it("shows the Cards in place once on, for the Owner", () => {
    const kept = new Map<string, string>([[deviceActivityKey(WORLD), "1"]]);
    vi.stubGlobal("window", { localStorage: { getItem: (key: string) => kept.get(key) ?? null } });
    const owner = renderTab(memberView("administrator"), memberView("administrator"));
    expect(owner).toContain("Power is on.");
    expect(owner).toMatch(/<input type="checkbox" role="switch" checked=""\/>/u);
    // The same browser setting shows nothing to someone who isn't the Owner.
    expect(renderTab(memberView("operator"), memberView("operator"))).not.toContain("Power is on.");
  });
});

describe("the crew list's Mates (Requirement 5, replaced by Character continuity views)", () => {
  it("shows a Mind panel button for each Mate for every signed-in member; no buttons for a visitor", () => {
    // Device links moved into the MateMindPanel Body section (Character continuity views, Decision 7).
    for (const role of ["administrator", "operator", "observer"] as const) {
      const html = renderTab(memberView(role), memberView(role));
      expect(html).toContain("wt-crew-select");
      expect(html).toContain("<strong>Pebble</strong>");
      expect(html).not.toContain("wt-crew-link");
    }
    // A visitor sees no buttons and no links.
    const visitor = renderTab(memberView("administrator"));
    expect(visitor).not.toContain("wt-crew-select");
    expect(visitor).not.toContain("wt-crew-link");
    expect(visitor).toContain("<strong>Pebble</strong>");
  });

  it("stays as it is without a link or button for each Mate when neither deviceLink nor onSelect is given", () => {
    const html = renderToStaticMarkup(<CrewList world={memberView("administrator")} />);
    expect(html).toContain("<span><strong>Pebble</strong><small>Lamp</small></span>");
  });
});

describe("the device's feed (Requirement 4)", () => {
  it("lists the device's Cards with their words and times, newest first as given", () => {
    const html = renderToStaticMarkup(<DeviceFeed onRetry={() => undefined} state={{ kind: "loaded", entries: [
      { id: "c2", at: at(5), text: "The light was turned on or off." },
      { id: "c1", at: at(1), text: "Power is on." },
    ] }} />);
    expect(html).toContain(">In the Channel</h3>");
    expect(html.indexOf("The light was turned on or off.")).toBeLessThan(html.indexOf("Power is on."));
    expect(html).toMatch(new RegExp(`<time class="muted" dateTime="${at(5)}">`, "u"));
  });

  it("says so in one plain line when there is nothing", () => {
    const html = renderToStaticMarkup(<DeviceFeed onRetry={() => undefined} state={{ kind: "loaded", entries: [] }} />);
    expect(html).toContain("Nothing from this device in the Channel yet.");
  });

  it("says it couldn't load, with Try again", () => {
    const html = renderToStaticMarkup(<DeviceFeed onRetry={() => undefined} state={{ kind: "failed" }} />);
    expect(html).toContain("Couldn&#x27;t load this device&#x27;s Channel lines.");
    expect(html).toContain(">Try again</button>");
  });
});
