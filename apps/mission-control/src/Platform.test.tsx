import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ActionStatus, ConnectedNote, ConnectLine, DeviceForm, DirectorSettings, draftOfMate, EMPTY_MATE, MateForm, mateBody, modeLine, ReadOnly, SkinDesigner, SpendWarning, TryPanel, WorldSettings, worldTabsFor,
  spendWarningOf, warningForAddress, sshLine, suggestSlug, type MemberWorldView, detailsBody, instantIn, wallClockIn,
} from "./MakerPages.js";
import { Composer, enterSends } from "./Composer.js";
import { briefly, MateCards } from "./Platform.js";
import { WorldSetup } from "./setup-with-device-manage.js";
import { ActionCard, ADDED_AT_SETUP, canonicalPath, Channel, deviceAddress, deviceOf, Platform, routeFor, type ChannelEntry, type WorldView } from "./Platform.js";
import { setKiroween } from "./kiroween.js";
import { deviceTabOf } from "./DevicePage.js";

const world: WorldView = {
  worldId: "6f1c2a4e-9b7d-4c3a-8e21-5d0f3b9a7c11",
  worldSlug: "test-cottage",
  theme: null,
  platform: { name: "Animates", tagline: "Bring your devices to life together." },
  worlds: [
    { id: "dead-reckoning", name: "Dead Reckoning", status: "live", featured: true, route: "/world", summary: "Forgotten machines wake up." },
    { id: "home_guardian", name: "Home Guardian", status: "planned", featured: false, route: null, summary: "A practical assessment." },
  ],
  smallWorld: {
    name: "Test cottage",
    description: "A cottage with a sunroom.",
    mates: [{
      id: "m1",
      name: "Moulder",
      identitySummary: "A suspicious explorer.",
      traits: ["imaginative"],
      bodyDeviceId: "roomba",
    }, {
      id: "m3",
      name: "Deep Focus",
      identitySummary: "A terse informant.",
      traits: ["terse"],
      bodyDeviceId: "cam",
    }],
    devices: [{
      id: "cam",
      alias: "Deck cam",
      placement: "Deck",
      model: { id: "tapo", manufacturer: "TP-Link", model: "Tapo C520WS", category: "Camera", connection: "local_bridge" },
      parts: [],
      mateId: "m3",
      paused: false,
      capabilities: [
        { name: "rtsp.frame-observation", kind: "sense", summary: "Capture a still frame.", status: "unverified", detail: "Probe built." },
        { name: "onvif.ptz-control", kind: "action", summary: "Pan and tilt.", status: "not_connected", detail: "Not covered." },
      ],
      lastReportedAt: null,
    }],
    channel: [
      { id: "c1", at: "2026-11-07T02:14:00.000Z", kind: "card", speaker: "Humidity sensor", mateId: null, text: "Humidity 86%. 86 is above 80.",
        addressedTo: [], wake: "trigger", showedPicture: false },
      { id: "c2", at: "2026-11-07T02:15:00.000Z", kind: "mate", speaker: "Deep Focus", mateId: "m3", text: "02:14. Movement, east rail.",
        addressedTo: ["Moulder"], wake: "trigger", showedPicture: true },
    ],
    timeline: [{
      id: "t1", at: "2026-11-06T05:01:00.000Z", genuine: false, source: "Typed in by hand",
      summary: "The sunroom light was left on.", lines: [{ mateName: "Moulder", text: "Someone wanted it seen." }],
    }],
    episodes: [{ id: "e1", dayNumber: 1, title: "The Wet Footprint", summary: "A print by the door.", status: "approved", localDate: "2026-11-06", seconds: 32 }],
    // Replaced by Choose when the Channel is public, Requirement 3.7: the visitor's World is public from its creation.
    channelPublic: true,
  },
  registry: [{
    id: "tapo",
    manufacturer: "TP-Link",
    model: "Tapo C520WS",
    category: "Camera",
    connection: "local_bridge",
    connectionDetail: "RTSP through the bridge.",
    capabilities: [{ name: "rtsp.frame-observation", kind: "sense", summary: "Capture a still frame." }],
    notes: "Validated separately.",
    origin: "proposed",
    provenCapabilities: 0,
  }],
};

describe("routeFor", () => {
  it("maps known paths and sends unknown ones home", () => {
    expect(routeFor("/world/")).toBe("/world");
    expect(routeFor("/dead-reckoning")).toBe("/world");
    expect(routeFor("/nope")).toBe("/");
  });

  it("sends every older World address to /worlds/<address>", () => {
    expect(routeFor("/my-worlds/6F1C2A4E-9B7D-4C3A-8E21-5D0F3B9A7C11")).toBe("/worlds/6f1c2a4e-9b7d-4c3a-8e21-5d0f3b9a7c11");
    expect(routeFor("/worlds/6f1c2a4e-9b7d-4c3a-8e21-5d0f3b9a7c11/")).toBe("/worlds/6f1c2a4e-9b7d-4c3a-8e21-5d0f3b9a7c11");
    expect(routeFor("/worlds/Dead-Reckoning")).toBe("/worlds/dead-reckoning");
    expect(routeFor("/worlds/dead-reckoning")).toBe("/worlds/dead-reckoning");
    expect(routeFor("/my-worlds")).toBe("/my-worlds");
    expect(routeFor("/worlds/x")).toBe("/");
    expect(routeFor("/worlds/has space")).toBe("/");
    expect(routeFor("/worlds/dead-reckoning/extra")).toBe("/");
  });
});

describe("canonicalPath", () => {
  const mine = [{ id: "6f1c2a4e-9b7d-4c3a-8e21-5d0f3b9a7c11", slug: "garage" }];
  const open = { id: "11111111-2222-4333-8444-555555555555", slug: "dead-reckoning" };

  it("gives the slug address for an id the viewer has found, and nothing for any other", () => {
    expect(canonicalPath("/worlds/6f1c2a4e-9b7d-4c3a-8e21-5d0f3b9a7c11", mine)).toBe("/worlds/garage");
    expect(canonicalPath("/worlds/11111111-2222-4333-8444-555555555555", mine, open)).toBe("/worlds/dead-reckoning");
    expect(canonicalPath("/worlds/aaaaaaaa-2222-4333-8444-555555555555", mine, open)).toBeNull();
    expect(canonicalPath("/worlds/garage", mine, open)).toBeNull();
  });

  it("sends /world to the public World's slug once it is known", () => {
    expect(canonicalPath("/world", [])).toBeNull();
    expect(canonicalPath("/world", mine, open)).toBe("/worlds/dead-reckoning");
    expect(canonicalPath("/", mine, open)).toBeNull();
  });
});

describe("suggestSlug", () => {
  it("follows the database rule for the same names", () => {
    expect(suggestSlug("Garage workshop")).toBe("garage-workshop");
    expect(suggestSlug("  Dead   Reckoning!! ")).toBe("dead-reckoning");
    expect(suggestSlug("山中湖")).toBe("world-2");
    expect(suggestSlug("A")).toBe("world-2");
    expect(suggestSlug("New")).toBe("new-2");
    expect(suggestSlug("x".repeat(60))).toHaveLength(36);
  });
});

/** Renders a World's page on the tab a link's hash would open; effects do not run in static markup. */
function renderPage(tab: string, initialWorld: WorldView = world, address = "test-cottage"): string {
  vi.stubGlobal("window", { location: { hash: `#${tab}`, pathname: `/worlds/${address}`, search: "" }, addEventListener: () => undefined, removeEventListener: () => undefined });
  return renderToStaticMarkup(<Platform initialRoute={`/worlds/${address}`} initialWorld={initialWorld} />);
}

afterEach(() => { vi.unstubAllGlobals(); });

const RUN_ENTRY = {
  label: "a {seconds}-second run, then back to the dock",
  does: "Starts cleaning, stops after the number of seconds, then goes back to the dock.",
  do: "bounded-run",
  settings: { seconds: { type: "number" as const, label: "How long", unit: "seconds", min: 10, max: 120, step: 1, default: 45 } },
  returns: "path" as const,
  within: 240,
};
const DOCK_ENTRY = { label: "going back to the dock", do: "dock", settings: {}, returns: "nothing" as const };
const PICTURE_ENTRY = { label: "taking a picture", does: "Takes one still and sends it.", do: "take-picture", settings: {}, returns: "picture" as const, within: 30 };

describe("Platform", () => {
  it("opens on the Animates home with Dead Reckoning as the featured world", () => {
    const html = renderToStaticMarkup(<Platform initialRoute="/" initialWorld={world} />);
    // Kiroween is the default look for a first visit.
    expect(html).toContain("Give your devices a personality and see what they get up to.");
    expect(html).toContain("Watch Dead Reckoning");
    expect(html).toContain('href="/world"');
    expect(html).toContain("Live now");
  });

  it("shows the crew, devices, honest capability status, and an empty episode state", () => {
    const html = ["channel", "crew", "episodes"].map((tab) => renderPage(tab)).join("");
    expect(html).toContain("Moulder");
    expect(html).toContain("Deck cam");
    expect(html).toContain("Not yet tested");
    expect(html).toContain("Not connected");
    expect(html).toContain("The Wet Footprint");
    expect(html).toContain("Watch");
    expect(html).toContain("The sunroom light was left on.");
    expect(html).toContain("typed, not from a device");
    expect(html).toContain("Has not reported yet");
    expect(html).toContain("This is Deep Focus");
    expect(html).toContain("02:14. Movement, east rail.");
    expect(html).toContain("<strong>Deep Focus</strong> to Moulder");
    expect(html).toContain("its device sensed something");
    expect(html).toContain("Showed the channel a picture.");
    // Replaced by A quiet Channel, Requirement 2.1: a device's Card is not in a visitor's Channel.
    expect(html).not.toContain("Humidity 86%. 86 is above 80.");
    expect(html).toContain("Senses and acts only through its own device");
  });

  it("shows a visitor the public World read-only: no box to speak, no Approve or Decline, no setup tabs", () => {
    const withProposal: WorldView = { ...world, smallWorld: { ...world.smallWorld, channel: world.smallWorld.channel.map((entry) => (entry.kind === "mate" ? {
      ...entry, proposal: { actionId: "a1", what: "a 20-second run", state: "waiting_for_approval" as const, outcome: null, summary: "Waiting for someone to approve it." },
    } : entry)) } };
    const html = renderPage("channel", withProposal);
    expect(html).toContain("02:14. Movement, east rail.");
    // The box to speak in is the Composer now (People in the Channel, Requirement 3.8).
    expect(html).not.toContain('id="speak-text"');
    expect(html).not.toContain('class="wt-composer');
    expect(html).toContain("Asks to do:");
    expect(html).not.toContain("Approve");
    expect(html).not.toContain("Decline");
    expect(html).toContain("Mates &amp; devices");
    expect(html).toContain(">Episodes<");
    expect(html).not.toContain("Agent access");
    expect(html).not.toContain(">Settings<");
    // A setup tab in the address does not open for a visitor.
    expect(renderPage("settings")).not.toContain("World settings");
    expect(renderPage("settings")).toContain("02:14. Movement, east rail.");
  });

  it("shows a World the viewer cannot open without any of its data", () => {
    vi.stubGlobal("window", { location: { hash: "", pathname: "/worlds/other", search: "" }, addEventListener: () => undefined, removeEventListener: () => undefined });
    const html = renderToStaticMarkup(<Platform initialRoute="/worlds/other" initialWorld={world} initialSession={{ kind: "signed_out" }} />);
    expect(html).not.toContain("Moulder");
    expect(html).not.toContain("Test cottage");
  });

  // Replaced by People in the Channel, Requirement 5.1: oldest at the top, the box to speak in under the lines.
  // Replaced by A quiet Channel, Requirements 2.1 and 3.3: the Card is drawn only with Device activity on.
  it("shows the Channel oldest first, over the box to speak in", () => {
    const html = renderToStaticMarkup(<Channel deviceActivity entries={world.smallWorld.channel} composer={<form id="speak-box" />} />);
    expect(html.indexOf("Humidity 86%. 86 is above 80.")).toBeLessThan(html.indexOf("02:14. Movement, east rail."));
    expect(html.indexOf("02:14. Movement, east rail.")).toBeLessThan(html.indexOf("speak-box"));
  });

  // Replaced by People in the Channel, Requirement 5.8: Enter sends with a mouse or trackpad; on a phone only Send sends.
  it("sends what is typed with Send or Enter, keeping Shift+Enter and input-method Enter for writing", () => {
    expect(renderToStaticMarkup(<Composer onSend={() => undefined} />)).toMatch(/<button type="submit" class="wt-send" disabled="" aria-label="Send" data-own-feedback="">/u);
    expect(enterSends({ key: "Enter", shiftKey: false, isComposing: false })).toBe(true);
    expect(enterSends({ key: "Enter", shiftKey: true, isComposing: false })).toBe(false);
    expect(enterSends({ key: "Enter", shiftKey: false, isComposing: true })).toBe(false);
    expect(enterSends({ key: "a", shiftKey: false, isComposing: false })).toBe(false);
    expect(enterSends({ key: "Enter", shiftKey: false, isComposing: false }, false)).toBe(false);
  });

  it("lists registry device models without household details", () => {
    const html = renderToStaticMarkup(<Platform initialRoute="/registry" initialWorld={world} />);
    expect(html).toContain("TP-Link Tapo C520WS");
    expect(html).toContain("rtsp.frame-observation");
    expect(html).not.toContain("Deck cam");
    expect(html).toContain("Proposed by a maker");
    expect(html).toContain("Not yet proven on a real device");
    const ways = renderToStaticMarkup(<Platform initialRoute="/registry" initialWorld={{ ...world, registry: [
      { ...world.registry[0]!, id: "roomba", manufacturer: "iRobot", model: "Roomba 960", connections: [
        { via: "wifi", summary: "Over Wi-Fi, through the World's gateway." },
        { via: "serial", summary: "By serial cable from a board, in iRobot's Open Interface." },
      ] },
      { ...world.registry[0]!, id: "something-built", manufacturer: "Maker", model: "Something I built" },
    ] }} />);
    expect(ways).toContain("By serial cable from a board");
    expect(ways).not.toContain("Something I built");
  });

  it("shows the registry as model cards in the Animates look, with no form to add one", () => {
    const html = renderToStaticMarkup(<Platform initialRoute="/registry" initialWorld={world} />);
    expect(html).toContain('<div class="plain-page world-skin"><main class="platform">');
    expect(html).toContain('<div class="pp-model-grid"><article class="device-card pp-model">');
    expect(html).toContain('<span class="cap-kind">Sense</span>');
    expect(html).toContain('<p class="proof proof-no">Not yet proven on a real device</p>');
    expect(html).not.toContain("section-number");
    expect(html).not.toContain("Sign in to add it");
    expect(html).not.toContain("Add a device model");
    expect(html).toContain(ADDED_AT_SETUP);
  });

  it("dresses the world page in its owner's skin and painted background, refusing anything else", () => {
    const picture = "/api/world/skin/6f1c2a4e-9b7d-4c3a-8e21-5d0f3b9a7c11.jpg";
    const theme = {
      schemaVersion: 2 as const, name: "Lanterns", headingFont: "Butcherman", bodyFont: "Nunito",
      headingCase: "normal" as const, radius: 14,
      backdrop: { imageId: "6f1c2a4e-9b7d-4c3a-8e21-5d0f3b9a7c11" }, backdropUrl: picture,
      colors: {
        background: "#0b1024", surface: "#151a33", field: "#1b2140", text: "#f4efe6", textSoft: "#c9c2dc", muted: "#a8a0c2",
        border: "#394065", rule: "#232944", accent: "#ff9f1c", accentText: "#241100", positive: "#7ee787", caution: "#ff5d7a",
      },
    };
    const html = renderPage("channel", { ...world, theme });
    expect(html).toContain('class="world-skin has-backdrop"');
    expect(html).toContain("--bg:#0b1024");
    expect(html).toContain("Butcherman");
    expect(html).toContain(`url(&quot;${picture}&quot;)`);
    const elsewhere = renderPage("channel", { ...world, theme: { ...theme, backdropUrl: "https://example.com/x.jpg" } });
    expect(elsewhere).not.toContain("example.com");
    expect(elsewhere).toContain('class="world-skin"');
    const tampered = renderPage("channel", { ...world, theme: { ...theme, colors: { ...theme.colors, accent: "red;display:none" } } });
    expect(tampered).not.toContain("display:none");
  });

  it("keeps the preview's save, regenerate, and cancel on screen while the page wears the new skin", () => {
    const member: MemberWorldView = {
      ...world,
      world: { id: "w1", role: "administrator", canEdit: true, canSpeak: true, themePrompt: null, scenario: "", heartbeatMinutes: null, mode: "setup", hours: null, timeZone: "UTC" },
    };
    const preview = {
      schemaVersion: 2 as const, name: "Foggy Hill", headingFont: "Creepster", bodyFont: "Nunito",
      headingCase: "normal" as const, radius: 8, backdrop: null,
      colors: {
        background: "#0b1024", surface: "#151a33", field: "#1b2140", text: "#f4efe6", textSoft: "#c9c2dc", muted: "#a8a0c2",
        border: "#394065", rule: "#232944", accent: "#ff9f1c", accentText: "#241100", positive: "#7ee787", caution: "#ff5d7a",
      },
    };
    const props = { view: member, onPreview: () => undefined, onSaved: () => undefined, environmentId: "w1" };
    const html = renderToStaticMarkup(<SkinDesigner {...props} preview={preview} />);
    expect(html).toContain('class="skin-preview-bar"');
    expect(html).toContain("Foggy Hill");
    for (const label of ["Save this skin", "Regenerate", "Cancel"]) expect(html).toContain(label);
    expect(renderToStaticMarkup(<SkinDesigner {...props} preview={undefined} />)).not.toContain("skin-preview-bar");
  });

  it("manages devices and Mates in one list, with the Mates still waiting for a device", () => {
    const member: MemberWorldView = {
      ...world,
      smallWorld: {
        ...world.smallWorld,
        mates: [...world.smallWorld.mates, { id: "m9", name: "Gizmo", identitySummary: "Waiting.", traits: [], bodyDeviceId: null }],
      },
      world: { id: "w1", role: "administrator", canEdit: true, canSpeak: true, themePrompt: null, scenario: "", heartbeatMinutes: null, mode: "setup", hours: null, timeZone: "UTC" },
    };
    const html = renderToStaticMarkup(<WorldSetup view={member} change={async () => true} />);
    expect(html).toContain("Devices and Mates");
    expect(html).toContain("<strong>Deep Focus</strong>");
    expect(html).toContain("The device and Deep Focus");
    for (const label of ["Try it", "Make a portrait of Deep Focus", ">Pause<", "Detach Deep Focus", "Remove Deep Focus", ">Remove<", "Add a device", "Waiting for a device", "Edit Gizmo"]) {
      expect(html).toContain(label);
    }
    expect(html).not.toContain("Register a device");
    expect(html).not.toContain("Edit Deep Focus");
    const paused = renderToStaticMarkup(<WorldSetup change={async () => true} view={{
      ...member,
      smallWorld: { ...member.smallWorld, devices: member.smallWorld.devices.map((device) => ({ ...device, paused: true })) },
    }} />);
    expect(paused).toContain(">Resume<");
    expect(paused).toMatch(/<strong>Deep Focus<\/strong><span class="muted"> is asleep while the device is paused.<\/span>/u);
  });

  it("connects something built through its board, then shows what the board found to confirm", () => {
    const registry = [
      ...world.registry,
      { ...world.registry[0]!, id: "something-built", manufacturer: "Maker", model: "Something I built", capabilities: [],
        connections: [{ via: "board", summary: "Its board reports what is attached." }] },
      { ...world.registry[0]!, id: "raspberry-pi-zero-w", manufacturer: "Raspberry Pi", model: "Zero W",
        connections: [{ via: "board", summary: "Runs the Animates device agent." }] },
    ];
    const built = {
      ...world.smallWorld.devices[0]!, id: "bot", alias: "Workshop robot", mateId: null, capabilities: [],
      model: { id: "something-built", manufacturer: "Maker", model: "Something I built", category: "", connection: "direct" as const },
    };
    const member: MemberWorldView = {
      ...world,
      registry,
      smallWorld: { ...world.smallWorld, devices: [built] },
      world: { id: "w1", role: "administrator", canEdit: true, canSpeak: true, themePrompt: null, scenario: "", heartbeatMinutes: null, mode: "setup", hours: null, timeZone: "UTC" },
    };
    const waiting = renderToStaticMarkup(<WorldSetup view={member} change={async () => true} />);
    expect(waiting).toContain("Something I built");
    expect(waiting).toContain("Connect its board");
    expect(waiting).not.toContain("Reconnect board");

    const reported = renderToStaticMarkup(<WorldSetup change={async () => true} view={{
      ...member,
      smallWorld: { ...member.smallWorld, devices: [{
        ...built,
        board: { name: "Raspberry Pi Zero W Rev 1.1", online: true, lastSeenAt: "2026-11-07T02:15:00.000Z" },
        found: {
          reportedAt: "2026-11-07T02:15:00.000Z",
          needsConfirming: true,
          parts: [
            { model: { id: "irobot-roomba-960", manufacturer: "iRobot", model: "Roomba 960" }, candidates: [], description: "Roomba on /dev/ttyUSB0",
              checks: [{ summary: "Battery and mission state.", ok: true, result: "Battery 82%." }] },
            { model: null, candidates: [{ id: "bme280", manufacturer: "Bosch", model: "BME280" }, { id: "bmp280", manufacturer: "Bosch", model: "BMP280" }],
              description: "I²C device at 0x76", checks: [] },
            { model: null, candidates: [], description: "Logitech Webcam C270 (046d:0825)", checks: [] },
          ],
        },
      }] },
    }} />);
    expect(reported).toContain("Runs from Raspberry Pi Zero W Rev 1.1 · online");
    expect(reported).toContain("Found on this device");
    expect(reported).toContain("iRobot Roomba 960");
    expect(reported).toContain("✓ Battery 82%.");
    expect(reported).toContain("Which one is it?");
    expect(reported).toContain('href="/registry?found=Logitech%20Webcam%20C270%20(046d%3A0825)"');
    expect(reported).toContain("Looks right");
    expect(reported).toContain("Reconnect board");
    expect(reported).not.toContain("Connect its board");

    // A different board used the line while this one was online: the owner chooses.
    const held = renderToStaticMarkup(<WorldSetup change={async () => true} view={{
      ...member,
      smallWorld: { ...member.smallWorld, devices: [{
        ...built,
        board: {
          name: "Raspberry Pi Zero W Rev 1.1", online: true, lastSeenAt: "2026-11-07T02:15:00.000Z",
          reach: { host: "moulder", login: "rwillson" },
          held: { name: null, host: "Roberts-MacBook-Pro", since: "2026-11-07T02:20:00.000Z" },
        },
      }] },
    }} />);
    expect(held).toContain("Another board wants to run Workshop robot");
    expect(held).toContain("A board (Roberts-MacBook-Pro) used the connect line while Raspberry Pi Zero W Rev 1.1 (moulder) is online");
    expect(held).toContain("Switch to Roberts-MacBook-Pro");
    expect(held).toContain("Keep moulder");
  });

  it("says Connected, with what the board found, when nothing new needs confirming", () => {
    const note = renderToStaticMarkup(<ConnectedNote onDone={() => undefined} found={{
      reportedAt: "2026-11-12T08:38:04.000Z",
      needsConfirming: false,
      parts: [
        { model: { id: "raspberry-pi-camera", manufacturer: "Raspberry Pi", model: "Camera" }, candidates: [], description: "Camera ov5647",
          checks: [{ summary: "Still", ok: true, result: "Took a 640×480 still." }] },
      ],
    }} />);
    expect(note).toContain("Connected");
    expect(note).toContain("The board found the same parts as before");
    expect(note).toContain("Raspberry Pi Camera");
    expect(note).toContain("✓ Took a 640×480 still.");
  });

  it("asks Try it's questions from the action's registry entry: a number field for the run, none for dock and find, a plain button for the camera", () => {
    const capability = (name: string, summary: string, action: NonNullable<Parameters<typeof TryPanel>[0]["capabilities"][number]["action"]>) =>
      ({ name, summary, action });
    const run = capability("local.action.bounded-start-stop", "Start, then stop.", RUN_ENTRY);
    const dock = capability("local.action.dock", "Go home.", DOCK_ENTRY);
    const picture = capability("pi.camera.take-picture", "Take a picture now.", PICTURE_ENTRY);
    const device = world.smallWorld.devices[0]!;
    const panel = (items: Parameters<typeof TryPanel>[0]["capabilities"]) => renderToStaticMarkup(<TryPanel device={device} capabilities={items} change={async () => true} onDone={() => undefined} />);

    const timed = panel([run]);
    expect(timed).toContain("Try it: a 45-second run, then back to the dock");
    expect(timed).toContain('<input type="number" min="10" max="120" step="1" aria-label="How long" value="45"/>');
    expect(timed).toContain("seconds (10 to 120)");
    expect(timed).toContain("Starts cleaning, stops after the number of seconds, then goes back to the dock.");

    for (const plain of [panel([dock]), panel([picture])]) {
      expect(plain).not.toContain("<input type=\"number\"");
      expect(plain).not.toContain("<select");
    }
    expect(panel([picture])).toContain("Try it: taking a picture");
    // Several actions: one choice each, named by its label, and only the chosen one's fields.
    const several = panel([run, dock, picture]);
    expect(several).toContain("a 45-second run, then back to the dock");
    expect(several).toContain("going back to the dock");
    expect(several).toContain("taking a picture");
    // A choice setting is a list of its choices.
    const choosy = panel([capability("x.action.sweep", "Sweep.", { label: "sweep {mode}", do: "sweep", returns: "nothing",
      settings: { mode: { type: "choice", label: "Mode", choices: ["fast", "slow"], default: "slow" } } })]);
    expect(choosy).toContain("<option value=\"fast\">fast</option>");
    expect(choosy).toContain("Try it: sweep slow");
  });

  it("offers Try it only when the device's board can run it, and shows how the action went", () => {
    const roomba = {
      ...world.smallWorld.devices[0]!, id: "moulder", alias: "Moulder's chassis", mateId: null,
      capabilities: [{ name: "local.action.bounded-start-stop", kind: "action" as const, summary: "Start, then stop after a short bounded time.",
        status: "unverified" as const, detail: "", action: RUN_ENTRY }],
    };
    const view = (device: typeof roomba & Record<string, unknown>): MemberWorldView => ({
      ...world,
      smallWorld: { ...world.smallWorld, devices: [device] },
      world: { id: "w1", role: "administrator", canEdit: true, canSpeak: true, themePrompt: null, scenario: "", heartbeatMinutes: null, mode: "setup", hours: null, timeZone: "UTC" },
    });
    const offline = renderToStaticMarkup(<WorldSetup change={async () => true} view={view(roomba)} />);
    expect(offline).toMatch(/<button type="button" disabled="" title="Connect its board first.">Try it<\/button>/u);

    const online = { ...roomba, board: { name: "Raspberry Pi Zero W Rev 1.1", online: true, lastSeenAt: "2026-11-12T09:00:00.000Z" } };
    const ready = renderToStaticMarkup(<WorldSetup change={async () => true} view={view(online)} />);
    expect(ready).toMatch(/<button type="button" title="Run one of its actions once and see what happens.">Try it<\/button>/u);

    const running = renderToStaticMarkup(<WorldSetup change={async () => true} view={view({ ...online, lastAction: {
      id: "a1", capability: "local.action.bounded-start-stop", requestedBy: "owner", state: "running", outcome: null,
      summary: "The board is doing a 30-second run.", at: "2026-11-12T09:01:00.000Z" } })} />);
    expect(running).toContain("Try it: Running.");
    expect(running).toContain("It&#x27;s still doing the last one.");

    const done = renderToStaticMarkup(<ActionStatus action={{
      id: "a1", capability: "local.action.bounded-start-stop", requestedBy: "owner", state: "done", outcome: "successful",
      summary: "Started, cleaned for 30 seconds, then went back to the dock.", at: "2026-11-12T09:02:00.000Z" }} />);
    expect(done).toContain("Try it: Worked.");
    expect(done).toContain("Started, cleaned for 30 seconds, then went back to the dock.");
  });

  it("shows what an action's outcome rests on, on the device card and in the Channel (Classify outcomes, Requirement 7)", () => {
    const at = "2026-11-12T09:02:00.000Z";
    const base = { id: "a1", capability: "pi.camera.take-picture", requestedBy: "owner" as const, state: "done" as const, summary: "Took a picture and sent it.", at };
    const worked = renderToStaticMarkup(<ActionStatus action={{ ...base, outcome: "successful", evidence: {
      reason: "Its picture came back after the command.", missing: null,
      cited: [{ reading: "pi.camera.frame-observation", at: "2026-11-12T09:01:30.000Z", summary: "A picture taken when asked." }] } }} />);
    expect(worked).toContain("Try it: Worked.");
    expect(worked).toContain("Its picture came back after the command.");
    expect(worked).not.toContain("Took a picture and sent it.");
    expect(worked).toContain("Shown by <code>pi.camera.frame-observation</code>");
    expect(worked).toContain("A picture taken when asked.");

    const unsure = renderToStaticMarkup(<ActionStatus action={{ ...base, capability: "local.action.find", outcome: "inconclusive", evidence: {
      reason: "Nothing the device can sense shows this.", missing: "a sense that can show it", cited: [] } }} />);
    expect(unsure).toContain("Not sure it worked.");
    expect(unsure).toContain("Nothing the device can sense shows this.");
    expect(unsure).toContain("What would settle it: a sense that can show it.");
    expect(unsure).not.toContain("Shown by");

    const notSent = renderToStaticMarkup(<ActionStatus action={{ ...base, outcome: "failed", evidence: {
      reason: "Nothing was sent.", missing: null, cited: [] } }} />);
    expect(notSent).toContain("Didn&#x27;t work.");
    expect(notSent).toContain("Nothing was sent.");
    expect(notSent).not.toContain("What would settle it");

    // Replaced by A quiet Channel, Requirements 1.1 and 1.4: the line carries a chip, and what the outcome rests on is in
    // the Action_Card it opens.
    const looked: ChannelEntry = {
      id: "m1", at, kind: "mate", speaker: "Moulder", mateId: "moulder", text: "Let me look.", addressedTo: [], wake: "heartbeat", showedPicture: false,
      proposal: { actionId: "a1", what: "taking a picture", state: "done", outcome: "inconclusive", summary: "Took a picture and sent it.",
        evidence: { reason: "Nothing came back from the device after the command.", missing: "the device's own picture after the command", cited: [] } },
    };
    const channel = renderToStaticMarkup(<Channel entries={[looked]} />);
    expect(channel).toMatch(/class="wt-action-chip[^"]*"[^>]*>.*taking a picture.*not sure<\/span><\/button>/u);
    expect(channel).not.toContain("Nothing came back from the device after the command.");
    const card = renderToStaticMarkup(<ActionCard entry={looked} />);
    expect(card).toContain("Nothing came back from the device after the command.");
    expect(card).toContain("What would settle it: the device&#x27;s own picture after the command.");
  });

  it("shows a Mate's proposed run in the Channel, with Approve and Decline only for those who decide", () => {
    const proposing: ChannelEntry = {
      id: "m1", at: "2026-11-12T10:00:00.000Z", kind: "mate", speaker: "Moulder", mateId: "moulder",
      text: "Let me sweep the sunroom.", addressedTo: [], wake: "heartbeat", showedPicture: false,
      proposal: { actionId: "a1", what: "a 45-second run, then back to the dock", state: "waiting_for_approval", outcome: null,
        summary: "Waiting for someone to approve it." },
    };
    const owner = renderToStaticMarkup(<Channel entries={[proposing]} decide={() => undefined} />);
    expect(owner).toContain("Asks to do:</strong> a 45-second run, then back to the dock.");
    expect(owner).toContain("Approve Moulder&#x27;s run");
    expect(owner).toContain("Decline");
    const observer = renderToStaticMarkup(<Channel entries={[proposing]} />);
    expect(observer).toContain("Asks to do:");
    expect(observer).not.toContain("Approve");

    const showed = renderToStaticMarkup(<Channel entries={[{ ...proposing, proposal: null, showedPicture: true,
      pictureUrl: "/api/world/stills/7a000000-0000-4000-8000-0000000000aa.jpg" }]} />);
    expect(showed).toContain('<img src="/api/world/stills/7a000000-0000-4000-8000-0000000000aa.jpg" alt="What Moulder saw"');

    const done = renderToStaticMarkup(<Channel decide={() => undefined} entries={[{ ...proposing, proposal: {
      ...proposing.proposal!, state: "done", outcome: "successful", summary: "Started, cleaned for 45 seconds, then went back to the dock." } }]} />);
    // Replaced by A quiet Channel, Requirement 1.1: once done, the action is a chip on the line.
    expect(done).toMatch(/a 45-second run, then back to the dock<\/span>.*worked<\/span><\/button>/u);
    expect(done).not.toContain("Did:");
    expect(done).not.toContain("Approve");

    // Replaced by A quiet Channel, Requirement 1.4: a picture the device sent back for it is in the Action_Card.
    const answered: ChannelEntry = { ...proposing, proposal: {
      ...proposing.proposal!, what: "taking a picture", state: "done", outcome: "successful", summary: "Took a picture and sent it.",
      pictureUrl: "/api/world/stills/7a000000-0000-4000-8000-0000000000bb.jpg" } };
    expect(renderToStaticMarkup(<ActionCard entry={answered} />))
      .toContain('<img src="/api/world/stills/7a000000-0000-4000-8000-0000000000bb.jpg" alt="What Moulder saw"');
  });

  it("tells the owner how to reach the board's terminal before pasting the line", () => {
    expect(sshLine({ host: "moulder", login: "rwillson" })).toBe("ssh rwillson@moulder.local");
    expect(sshLine({ host: "moulder", login: null })).toBe("ssh moulder.local");
    const known = renderToStaticMarkup(
      <ConnectLine command="curl -fsSL https://x/pi | sh -s -- CODE" waiting reach={{ host: "moulder", login: "rwillson" }} onDone={() => undefined} />);
    expect(known).toContain("1. On your computer, open the board&#x27;s terminal:");
    expect(known).toContain("<code>ssh rwillson@moulder.local</code>");
    expect(known).toContain("2. Paste this there, in the board&#x27;s terminal, not your computer&#x27;s:");
    expect(known).toContain("Waiting for the board…");
    const first = renderToStaticMarkup(
      <ConnectLine command="curl -fsSL https://x/pi | sh -s -- CODE" waiting={false} reach={null} onDone={() => undefined} />);
    expect(first).toContain("ssh &lt;user&gt;@&lt;board name&gt;.local");
  });

  it("shows a device's further parts as chips and offers only parts not already chosen", () => {
    const registry = [
      ...world.registry,
      { ...world.registry[0]!, id: "pi", manufacturer: "Raspberry Pi", model: "Zero W" },
      { ...world.registry[0]!, id: "roomba", manufacturer: "iRobot", model: "Roomba 960" },
    ];
    const html = renderToStaticMarkup(<DeviceForm id="d" registry={registry}
      initial={{ model: "roomba", parts: ["pi"], alias: "Bench robot", placement: "" }}
      submitLabel="Save device" onSubmit={async () => true} onCancel={() => undefined} />);
    expect(html).toContain('aria-label="Take off Raspberry Pi Zero W"');
    expect(html).toContain('<option value="TP-Link Tapo C520WS">');
    expect(html).not.toContain('<option value="Raspberry Pi Zero W">');
    expect(html).not.toContain('<option value="iRobot Roomba 960">');
  });
  it("says at a glance whether a world is being set up or live, and when it runs", () => {
    const world = { id: "w1", role: "administrator", canEdit: true, canSpeak: true, themePrompt: null, scenario: "", heartbeatMinutes: null, timeZone: "UTC" } as const;
    expect(modeLine({ ...world, mode: "setup", hours: null })).toBe("Setting up");
    expect(modeLine({ ...world, mode: "live", hours: { from: "08:00", to: "18:00" } })).toBe("Live · 08:00–18:00");
  });
});

describe("the owner sets the life: Talkativeness and the Spend_Alarm", () => {
  const owner = (more: Partial<MemberWorldView["world"]> = {}): MemberWorldView => ({
    ...world,
    world: { id: "w1", role: "administrator", canEdit: true, canSpeak: true, themePrompt: null, scenario: "", heartbeatMinutes: null, mode: "setup", hours: null, timeZone: "UTC", ...more },
  });

  it("lays out the World's details in grouped rows like the Director, each with its own save", () => {
    const html = renderToStaticMarkup(<WorldSettings view={owner({ timeZone: "Asia/Tokyo" })} change={async () => true} />);
    expect(html.match(/<form class="setup-form wt-groups"/gu)).toHaveLength(2);
    const groups = [...html.matchAll(/<h4>([^<]+)<\/h4>/gu)].map((match) => match[1]);
    expect(groups).toEqual(["Story", "Mode", "Rhythm", "Limits", "About it", "Clock"]);
    expect(html).toContain('id="setup-name"');
    expect(html).toContain('<option value="Asia/Tokyo" selected="">Asia/Tokyo</option>');
    expect(html).toContain(">Save details</button>");
  });

  it("starts the long writing boxes five lines tall", () => {
    const settings = renderToStaticMarkup(<WorldSettings view={owner()} change={async () => true} />);
    expect(settings).toMatch(/<textarea id="director-scenario" rows="5"/u);
    expect(settings).toContain('<label for="director-brief">');
    expect(settings).toContain("Draft the scenario");
    expect(settings).toMatch(/<textarea id="setup-description" rows="5"/u);
    const mate = renderToStaticMarkup(<MateForm id="m" initial={EMPTY_MATE} submitLabel="Add Mate" onSubmit={async () => true} onCancel={() => undefined} />);
    expect(mate).toMatch(/<textarea id="m-identity" rows="5"/u);
  });

  it("gives each Mate's form a Talkativeness control from quiet to chatty, at the middle for a new Mate", () => {
    const fresh = renderToStaticMarkup(<MateForm id="m" initial={EMPTY_MATE} submitLabel="Add Mate" onSubmit={async () => true} onCancel={() => undefined} />);
    expect(fresh).toContain('type="range"');
    expect(fresh).toMatch(/min="0\.5"/u);
    expect(fresh).toMatch(/max="1\.5"/u);
    expect(fresh).toContain("Talkativeness: 1.0");
    const chosen = renderToStaticMarkup(<DeviceForm id="d" registry={world.registry} initial={{ model: "tapo", parts: [], alias: "Deck cam", placement: "" }}
      mate={{ name: "Deep Focus", initial: { ...EMPTY_MATE, name: "Deep Focus", talkativeness: 0.7 } }}
      submitLabel="Save device" onSubmit={async () => true} onCancel={() => undefined} />);
    expect(chosen).toContain("Talkativeness: 0.7");
    expect(chosen).toMatch(/value="0\.7"/u);
  });

  it("lets the owner write a long character, with voice, background and sample lines under More about them", () => {
    const fresh = renderToStaticMarkup(<MateForm id="m" initial={EMPTY_MATE} submitLabel="Add Mate" onSubmit={async () => true} onCancel={() => undefined} />);
    expect(fresh).toMatch(/<textarea id="m-identity" rows="5" required="" maxLength="2000"/u);
    expect(fresh).toContain("More about them");
    for (const field of ["m-voice", "m-background", "m-lines"]) expect(fresh).toContain(`id="${field}"`);
    // Drafting needs the World, so a form without one offers no "Write it for me".
    expect(fresh).not.toContain("Write it for me");
    expect(renderToStaticMarkup(<MateForm id="m" initial={EMPTY_MATE} submitLabel="Add Mate" worldId="w1" onSubmit={async () => true} onCancel={() => undefined} />))
      .toContain("Write it for me");
  });

  it("opens More about them with what the Mate already holds, and leaves it out when the page wasn't given it", () => {
    const mate = { ...world.smallWorld.mates[0]!, character: { voice: "Breathless.", background: "Old lens.", sampleLines: ["One.", "Two."] } };
    const draft = draftOfMate(mate);
    const form = renderToStaticMarkup(<MateForm id="m" initial={draft} submitLabel="Save" onSubmit={async () => true} onCancel={() => undefined} />);
    expect(form).toMatch(/<details class="mate-more" open="">/u);
    expect(form).toContain("Breathless.");
    expect(mateBody(draft)).toMatchObject({ character: { voice: "Breathless.", background: "Old lens.", sampleLines: ["One.", "Two."] } });
    // Without its character (none was sent), a save changes only what the form shows.
    const unknown = draftOfMate({ ...mate, character: null });
    expect(mateBody(unknown)).not.toHaveProperty("character");
    expect(renderToStaticMarkup(<MateForm id="m" initial={unknown} submitLabel="Save" onSubmit={async () => true} onCancel={() => undefined} />))
      .not.toContain("More about them");
  });

  it("shortens a long who-they-are on the cards to whole words", () => {
    const long = `${"word ".repeat(80)}end`;
    expect(briefly(long)).toMatch(/^word( word)*…$/u);
    expect(briefly(long).length).toBeLessThanOrEqual(221);
    expect(briefly("Short.")).toBe("Short.");
  });

  it("shows Talkativeness only where the owner edits a Mate, not on the Mate cards other members see", () => {
    expect(renderToStaticMarkup(<MateCards world={world} />)).not.toContain("Talkativeness");
  });

  it("puts the Spend_Alarm field beside the move budget, empty when there is no alarm and filled when there is", () => {
    const none = renderToStaticMarkup(<DirectorSettings view={owner()} change={async () => true} />);
    expect(none).toContain("Moves in one search");
    expect(none).toContain('id="director-spend-alarm"');
    expect(none).toContain('placeholder="No alarm"');
    expect(none).not.toMatch(/id="director-spend-alarm"[^>]*value="\d/u);
    expect(none.indexOf("director-move-budget")).toBeLessThan(none.indexOf("director-spend-alarm"));
    const set = renderToStaticMarkup(<DirectorSettings view={owner({ spendAlarm: 200000 })} change={async () => true} />);
    expect(set).toMatch(/id="director-spend-alarm"[^>]*value="200000"/u);
  });

  it("shows the warning, with its numbers, and says it stops nothing", () => {
    const html = renderToStaticMarkup(<SpendWarning warning={{ tokens: 250000, alarm: 200000 }} onClose={() => undefined} />);
    expect(html).toContain("250,000");
    expect(html).toContain("200,000");
    expect(html).toContain("Nothing was stopped");
    expect(html).toContain(">Close<");
  });

  it("gives the warning to an owner who has one, and to no one else", () => {
    const warning = { tokens: 250000, alarm: 200000 };
    expect(spendWarningOf(owner({ spendWarning: warning }))).toEqual(warning);
    // None today, or no alarm set.
    expect(spendWarningOf(owner({ spendWarning: null }))).toBeUndefined();
    expect(spendWarningOf(owner())).toBeUndefined();
    // A member who may not edit the setup, and a visitor.
    expect(spendWarningOf(owner({ role: "observer", canEdit: false, spendWarning: warning }))).toBeUndefined();
    expect(spendWarningOf(undefined)).toBeUndefined();
    // World A's warning is not shown on World B's page.
    const kept = { address: "world-a", warning };
    expect(warningForAddress(kept, "world-a")).toEqual(warning);
    expect(warningForAddress(kept, "world-b")).toBeUndefined();
  });
});

describe("the Kiroween switch", () => {
  it("is in the Animates bar on pages without a World's skin, on by default, and over the hero on the homepage", () => {
    const home = renderToStaticMarkup(<Platform initialRoute="/" initialWorld={world} />);
    expect(home).toMatch(/<nav class="platform-nav pl-nav pl-nav-over"/u);
    expect(home).toMatch(/<button type="button" class="kiroween-switch" aria-pressed="true">[\s\S]*?Lights on<\/button>/u);
    const signIn = renderToStaticMarkup(<Platform initialRoute="/sign-in" initialWorld={world} initialSession={{ kind: "signed_out" }} />);
    expect(signIn).toMatch(/<nav class="platform-nav pl-nav"/u);
    expect(signIn).toContain('class="kiroween-switch"');
  });

  it("puts the Animates mark beside the name, as the ghost in Kiroween and the device by day", () => {
    const ghost = renderToStaticMarkup(<Platform initialRoute="/" initialWorld={world} />);
    expect(ghost).toMatch(/<a class="brand" href="\/"><svg class="pl-mark"[^>]*data-mark="ghost"/u);
    setKiroween(false);
    try {
      const day = renderToStaticMarkup(<Platform initialRoute="/sign-in" initialWorld={world} initialSession={{ kind: "signed_out" }} />);
      expect(day).toMatch(/<a class="brand" href="\/"><svg class="pl-mark"[^>]*data-mark="device"/u);
    } finally {
      setKiroween(true);
    }
  });

  it("never appears on a World's page, which wears its own skin under the Animates bar", () => {
    const html = renderPage("channel");
    expect(html).toMatch(/<nav class="platform-nav pl-nav"/u);
    expect(html).not.toContain("kiroween-switch");
  });
});

describe("the Animates bar on a phone", () => {
  it("has a Menu button that starts closed, and keeps every link in the bar for wider screens", () => {
    const html = renderToStaticMarkup(<Platform initialRoute="/sign-in" initialWorld={world} initialSession={{ kind: "signed_out" }} />);
    expect(html).toMatch(/<button type="button" class="nav-menu-button" aria-expanded="false" aria-controls="platform-nav-links">/u);
    expect(html).toMatch(/<div class="nav-links" id="platform-nav-links">[\s\S]*Dead Reckoning[\s\S]*Registry[\s\S]*Sign in/u);
  });
});

describe("a device's page address (Device cards at a glance Requirement 5.5)", () => {
  const id = "3a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c41";

  it("is /worlds/<slug>/devices/<device id>, and reads back to its World and device", () => {
    expect(deviceAddress("cottage", id)).toBe(`/worlds/cottage/devices/${id}`);
    expect(routeFor(`/worlds/cottage/devices/${id}`)).toBe(`/worlds/cottage/devices/${id}`);
    expect(routeFor(`/worlds/Cottage/devices/${id.toUpperCase()}/`)).toBe(`/worlds/cottage/devices/${id}`);
    expect(deviceOf(`/worlds/cottage/devices/${id}`)).toEqual({ slug: "cottage", deviceId: id });
  });

  it("leaves the older addresses as they were", () => {
    expect(routeFor("/worlds/cottage")).toBe("/worlds/cottage");
    expect(routeFor("/dead-reckoning")).toBe("/world");
    expect(routeFor("/registry")).toBe("/registry");
    expect(deviceOf("/worlds/cottage")).toBeNull();
    expect(routeFor("/worlds/cottage/devices/not-an-id")).toBe("/");
    expect(deviceOf("/worlds/cottage/devices/not-an-id")).toBeNull();
  });
});

describe("Choose when the Channel is public: the web app", () => {
  it("shows a visitor the Channel tab, read-only, only while the Channel is public", () => {
    const shown = renderPage("channel");
    expect(shown).toContain('<a href="#channel" aria-current="page">');
    expect(shown).toContain("02:14. Movement, east rail.");
    expect(shown).not.toContain('class="wt-composer');
    const hidden = renderPage("channel", { ...world, smallWorld: { ...world.smallWorld, channelPublic: false, channel: [], timeline: [] } });
    expect(hidden).not.toContain('href="#channel"');
    expect(hidden).toContain('<a href="#crew" aria-current="page">');
    // An older server that doesn't say is taken as private.
    const older = { ...world.smallWorld, channel: [], timeline: [] } as Record<string, unknown>;
    delete older.channelPublic;
    expect(renderPage("channel", { ...world, smallWorld: older as WorldView["smallWorld"] })).not.toContain('href="#channel"');
  });

  const owner = (more: Partial<MemberWorldView["world"]> = {}): MemberWorldView => ({
    ...world,
    world: { id: "w1", role: "administrator", canEdit: true, canSpeak: true, themePrompt: null, scenario: "", heartbeatMinutes: null, mode: "setup", hours: null,
      timeZone: "Asia/Tokyo", createdAt: "2026-11-20T00:00:30.000Z", ...more },
  });

  it("gives the owner the Public Channel switch, and while it is on the time to show lines from, in the World's time zone", () => {
    const on = renderToStaticMarkup(<WorldSettings view={owner({ channelPublicFrom: "2026-11-21T09:30:45.000Z" })} change={async () => true} />);
    expect(on).toMatch(/<input id="setup-channel-public" type="checkbox" role="switch" checked=""/u);
    expect(on).toContain("Public Channel");
    expect(on).toContain(">Show lines from</label>");
    // 09:30 UTC is 18:30 in Tokyo.
    expect(on).toMatch(/<input id="setup-public-from" type="datetime-local" required="" value="2026-11-21T18:30"/u);
    expect(on).toContain("Visitors see the Channel from this time, and the episodes you approve from that day on. Members always see all of it.");
    const off = renderToStaticMarkup(<WorldSettings view={owner({ channelPublicFrom: null })} change={async () => true} />);
    expect(off).toMatch(/<input id="setup-channel-public" type="checkbox" role="switch"\/>/u);
    expect(off).not.toContain("setup-public-from");
  });

  it("turns a wall-clock time in the World's time zone into an instant with its offset, whatever the machine's own zone", () => {
    expect(wallClockIn("Asia/Tokyo", "2026-11-20T16:30:59.999Z")).toBe("2026-11-21T01:30");
    expect(instantIn("Asia/Tokyo", "2026-11-21T01:30")).toBe("2026-11-21T01:30:00+09:00");
    expect(instantIn("America/New_York", "2026-07-01T12:00")).toBe("2026-07-01T12:00:00-04:00");
    expect(instantIn("America/New_York", "2026-12-01T12:00")).toBe("2026-12-01T12:00:00-05:00");
    expect(instantIn("Asia/Kolkata", "2026-11-21T00:00")).toBe("2026-11-21T00:00:00+05:30");
    expect(instantIn("UTC", "2026-11-21T00:00")).toBe("2026-11-21T00:00:00+00:00");
    expect(instantIn("Asia/Tokyo", "")).toBeNull();
    for (const zone of ["Asia/Tokyo", "America/New_York", "Europe/Lisbon"]) {
      const at = instantIn(zone, "2026-11-21T18:30")!;
      expect(wallClockIn(zone, at)).toBe("2026-11-21T18:30");
    }
  });

  it("sends the setting only when it changed: null when the switch is off, or the chosen time with its offset", () => {
    const saved = { name: "Attic", description: "", timeZone: "Asia/Tokyo", channelPublic: true, publicFrom: "2026-11-21T18:30" };
    expect(detailsBody(saved, { ...saved, name: "Loft" }, "Asia/Tokyo")).toEqual({ name: "Loft", description: "", timeZone: "Asia/Tokyo" });
    expect(detailsBody(saved, { ...saved, channelPublic: false }, "Asia/Tokyo"))
      .toEqual({ name: "Attic", description: "", timeZone: "Asia/Tokyo", channelPublicFrom: null });
    expect(detailsBody(saved, { ...saved, publicFrom: "2026-11-22T07:05" }, "Asia/Tokyo"))
      .toEqual({ name: "Attic", description: "", timeZone: "Asia/Tokyo", channelPublicFrom: "2026-11-22T07:05:00+09:00" });
    const off = { ...saved, channelPublic: false, publicFrom: "" };
    // Turned on, it starts at the World's creation, rounded down to the minute so the first lines are kept.
    const start = wallClockIn("Asia/Tokyo", "2026-11-20T00:00:30.000Z");
    expect(start).toBe("2026-11-20T09:00");
    expect(detailsBody(off, { ...off, channelPublic: true, publicFrom: start }, "Asia/Tokyo"))
      .toMatchObject({ channelPublicFrom: "2026-11-20T09:00:00+09:00" });
  });
});

describe("a member who may not edit sees the owner's screens read-only (World Management, Judges' account)", () => {
  const member = (role: "administrator" | "operator" | "observer"): MemberWorldView => ({
    ...world,
    world: { id: "w1", role, canEdit: role === "administrator", canSpeak: role !== "observer", themePrompt: null, scenario: "A quiet cottage.",
      heartbeatMinutes: null, mode: "live", hours: null, timeZone: "UTC" },
  });

  it("shows every member Settings, only an editor Agent access, and a visitor neither", () => {
    const ids = (tabs: readonly { id: string }[]) => tabs.map((tab) => tab.id);
    expect(ids(worldTabsFor(true, true, false, false))).toEqual(["channel", "crew", "episodes", "access", "settings"]);
    expect(ids(worldTabsFor(true, false, false, false))).toEqual(["channel", "crew", "episodes", "settings"]);
    expect(ids(worldTabsFor(false, false, true, false))).toEqual(["channel", "crew", "episodes"]);
    expect(ids(worldTabsFor(false, false, false, false))).toEqual(["crew", "episodes"]);
  });

  it("opens a read-only device page on What it can do, and keeps an asked-for tab", () => {
    expect(deviceTabOf("", true, true)).toBe("can-do");
    expect(deviceTabOf("#activity", true, true)).toBe("activity");
    expect(deviceTabOf("", true)).toBe("test");
  });

  it("puts the owner's screens in a disabled fieldset with a note, and leaves the owner's as they are", () => {
    const view = member("observer");
    const read = renderToStaticMarkup(<ReadOnly when><WorldSettings view={view} change={async () => true} /></ReadOnly>);
    expect(read.startsWith('<fieldset class="read-only" disabled="">')).toBe(true);
    expect(read).toContain("You&#x27;re seeing this World read-only. Only its owner can change it.");
    // The settings are all there to read: the Scenario, the name, the clock.
    expect(read).toContain("A quiet cottage.");
    expect(read).toContain('id="setup-name"');
    expect(read).toContain('id="setup-time-zone"');

    const own = renderToStaticMarkup(<ReadOnly when={false}><WorldSettings view={member("administrator")} change={async () => true} /></ReadOnly>);
    expect(own).not.toContain('class="read-only"');
    expect(own).not.toContain("read-only-note");
  });

  it("shows an observer the full setup, with each device's Open link still a link", () => {
    const html = renderToStaticMarkup(<ReadOnly when><WorldSetup view={member("observer")} change={async () => true} /></ReadOnly>);
    expect(html.startsWith('<fieldset class="read-only" disabled="">')).toBe(true);
    // Opening a device's page is a link, which a disabled fieldset leaves working.
    expect(html).toMatch(/<a class="button-link device-open"/u);
  });
});
