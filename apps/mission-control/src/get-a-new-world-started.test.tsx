import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ChannelTab, expectsReplies, NoMatesYet } from "./ChannelTab.js";
import type { GatewaySummary } from "./Gateways.js";
import { StartChecklist, startShown, startSteps } from "./GetStarted.js";
import { openingTab, WORLD_TABS, type MemberWorldView } from "./MakerPages.js";

const WORLD = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4e";
const ME = "11111111-2222-4333-8444-555555555555";

const mate = (bodyDeviceId: string | null) => ({ id: `m-${bodyDeviceId ?? "none"}`, name: "Pebble", bodyDeviceId, identitySummary: "" });
const device = { id: "d1", alias: "Deck cam", mateId: null };

/** A World as its owner sees it the moment it is made: a name and description from the create form, nothing else. */
const NEW_WORLD = {
  worldId: WORLD, worldSlug: "new", theme: null, platform: { name: "Animates", tagline: "" }, worlds: [], registry: [],
  smallWorld: { name: "New", description: "A home with a 3D printer", channel: [], timeline: [], episodes: [], mates: [], devices: [], people: [] },
  world: { id: WORLD, role: "administrator", canEdit: true, canSpeak: true, themePrompt: null, scenario: "", heartbeatMinutes: null, mode: "setup", timeZone: "UTC" },
  me: { userId: ME, displayName: null, portraitUrl: null },
} as unknown as MemberWorldView;

type Patch = Readonly<{ smallWorld?: Record<string, unknown>; world?: Record<string, unknown>; me?: unknown }>;
const world = (patch: Patch = {}): MemberWorldView => ({
  ...NEW_WORLD,
  smallWorld: { ...NEW_WORLD.smallWorld, ...patch.smallWorld },
  world: { ...NEW_WORLD.world, ...patch.world },
  ...("me" in patch ? { me: patch.me } : {}),
} as unknown as MemberWorldView);
const named = { me: { userId: ME, displayName: "Sam", portraitUrl: null } };
/** Every Step that isn't optional done; the Gateway and the description still to do. */
const finished = world({ ...named, smallWorld: { description: " ", devices: [device], mates: [mate("d1")] }, world: { mode: "live" } });

const gateway = (lastSeenAt: string | null) => ({ id: "g1", name: "Study Mac", computer: null, online: lastSeenAt !== null, lastSeenAt, speaks: [], devices: [] }) as GatewaySummary;
const doneOf = (view: MemberWorldView, gateways?: readonly GatewaySummary[]) =>
  Object.fromEntries(startSteps(view, gateways).map((step) => [step.id, step.done]));

describe("the Steps (Requirements 1.4, 1.5)", () => {
  it("lists the six Steps in order, with the Gateway and the description optional", () => {
    const steps = startSteps(NEW_WORLD, []);
    expect(steps.map((step) => step.id)).toEqual(["name", "gateway", "device", "mate", "describe", "live"]);
    expect(steps.filter((step) => step.optional).map((step) => step.id)).toEqual(["gateway", "describe"]);
  });

  it("ticks only the description for a World just made, whose create form asked for one", () => {
    expect(doneOf(NEW_WORLD, [])).toEqual({ name: false, gateway: false, device: false, mate: false, describe: true, live: false });
  });

  it("ticks each Step from the World as it is", () => {
    expect(doneOf(world(named)).name).toBe(true);
    expect(doneOf(world({ smallWorld: { devices: [device] } })).device).toBe(true);
    // A Mate with no device doesn't bring a device to life.
    expect(doneOf(world({ smallWorld: { mates: [mate(null)] } })).mate).toBe(false);
    expect(doneOf(world({ smallWorld: { mates: [mate("d1")] } })).mate).toBe(true);
    expect(doneOf(world({ smallWorld: { description: "  " } })).describe).toBe(false);
    expect(doneOf(world({ world: { mode: "live" } })).live).toBe(true);
  });

  it("ticks the Gateway once one has ever connected, and not before the Gateways have loaded", () => {
    expect(doneOf(NEW_WORLD, undefined).gateway).toBe(false);
    expect(doneOf(NEW_WORLD, [gateway(null)]).gateway).toBe(false);
    expect(doneOf(NEW_WORLD, [gateway(null), gateway("2026-11-29T02:00:00.000Z")]).gateway).toBe(true);
  });

  it("counts the name as given when an older server sends no member", () => {
    expect(doneOf(world({ me: undefined })).name).toBe(true);
  });
});

describe("who sees Get started, and until when (Requirements 1.1, 1.2, 3.4)", () => {
  it("is for Editors only, never for a visitor or a member who can't edit", () => {
    expect(startShown(undefined)).toBe(false);
    expect(startShown(world({ world: { role: "observer", canEdit: false } }))).toBe(false);
    expect(startShown(NEW_WORLD)).toBe(true);
  });

  it("goes once every Step that isn't optional is done, whatever the optional ones say", () => {
    expect(startShown(finished)).toBe(false);
    expect(startShown(world({ ...named, smallWorld: { devices: [device], mates: [mate("d1")] } }))).toBe(true);
  });

  it("is the first of the World's tabs", () => {
    expect(WORLD_TABS[0]).toEqual({ id: "start", label: "Get started" });
  });
});

describe("the tab a World opens on (Requirement 3)", () => {
  const editor = ["start", "channel", "crew", "episodes", "access", "settings"] as const;
  const later = ["channel", "crew", "episodes", "access", "settings"] as const;

  it("opens an Editor's World with no Mates on Get started", () => {
    expect(openingTab(null, editor, true)).toBe("start");
  });

  it("opens a World with a Mate on the Channel, even while Get started is still listed", () => {
    expect(openingTab(null, editor, false)).toBe("channel");
  });

  it("opens the tab the address names", () => {
    expect(openingTab("settings", editor, true)).toBe("settings");
    expect(openingTab("channel", editor, true)).toBe("channel");
  });

  it("opens the Channel when the address names Get started after it has gone", () => {
    expect(openingTab("start", later, false)).toBe("channel");
  });

  it("opens a visitor to a private Channel on their first tab, as before", () => {
    expect(openingTab(null, ["crew", "episodes"], false)).toBe("crew");
  });
});

describe("the Get started tab (Requirements 1.3, 1.6, 1.7, 2.1)", () => {
  const render = (view: MemberWorldView, gateways?: readonly GatewaySummary[]) => renderToStaticMarkup(
    <StartChecklist steps={startSteps(view, gateways)} goTo={() => undefined} nameForm={<form className="name-form" />} />);

  it("welcomes the owner and lists the six Steps, marking the optional ones", () => {
    const html = render(NEW_WORLD, []);
    expect(html).toContain("Welcome to Animates");
    const titles = [...html.matchAll(/<h3>([^<]+)/gu)].map((match) => match[1]);
    expect(titles).toEqual(["Your name", "Connect a Gateway", "Add a device", "Bring a device to life", "Describe your World", "Go live"]);
    expect(html.match(/>Optional</gu)).toHaveLength(2);
    expect(html).toContain("4 steps to go.");
  });

  it("asks for the name at its Step while there is none, and shows a button for each other Step to do", () => {
    const html = render(NEW_WORLD, []);
    expect(html).toContain('<form class="name-form">');
    expect(html).toContain(">Add a Gateway</button>");
    expect(html).toContain(">Add a device</button>");
    expect(html).toContain(">Give it a character</button>");
    expect(html.match(/>Open Settings<\/button>/gu)).toHaveLength(1);
  });

  it("shows a done Step ticked, with no button or form", () => {
    const html = render(world({ ...named, smallWorld: { devices: [device] } }), [gateway("2026-11-29T02:00:00.000Z")]);
    expect(html).not.toContain("name-form");
    expect(html).not.toContain(">Add a device</button>");
    expect(html.match(/is-done/gu)).toHaveLength(4);
    expect(html).toContain("2 steps to go.");
  });

  it("offers a coding agent, through Agent access", () => {
    expect(render(NEW_WORLD)).toContain(">Connect one in Agent access</button>");
  });
});

describe("a Channel with no Mates (Requirement 4)", () => {
  const render = (view: MemberWorldView, onGetStarted?: () => void) => renderToStaticMarkup(
    <ChannelTab view={view} member={view} environmentId={WORLD} change={async () => true} setView={() => undefined}
      portraits={new Map()} onGetStarted={onGetStarted} />);

  it("expects replies only while the World has a Mate, with or without a device", () => {
    expect(expectsReplies(undefined)).toBe(false);
    expect(expectsReplies(NEW_WORLD)).toBe(false);
    expect(expectsReplies(world({ smallWorld: { mates: [mate(null)] } }))).toBe(true);
  });

  it("says so at the top of the Channel, and offers an Editor the way to set up the crew", () => {
    const html = render(world(named), () => undefined);
    expect(html).toContain("No Mates here yet, so nobody will reply.");
    expect(html).toContain(">Set up your crew</button>");
    // Members can still write.
    expect(html).toContain('<form class="wt-composer">');
  });

  it("tells a member who can't speak, with no link and no Say hello", () => {
    const html = render(world({ ...named, world: { role: "observer", canEdit: false, canSpeak: false } }), () => undefined);
    expect(html).toContain("No Mates here yet");
    expect(html).not.toContain("wt-composer");
    expect(html).not.toContain("Say hello");
  });

  it("tells a member who can't edit, with no link", () => {
    const html = render(world({ ...named, world: { role: "operator", canEdit: false } }), () => undefined);
    expect(html).toContain("No Mates here yet");
    expect(html).not.toContain("Set up your crew");
  });

  it("says nothing once the World has a Mate", () => {
    expect(render(world({ ...named, smallWorld: { mates: [mate(null)] } }), () => undefined)).not.toContain("No Mates here yet");
  });

  it("renders the note alone without a link when there is nowhere to send the reader", () => {
    expect(renderToStaticMarkup(<NoMatesYet />)).not.toContain("<button");
  });
});
