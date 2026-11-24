import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BoundedPermission, type MovementCapabilityView } from "./BoundedMovement.js";
import { AdvancedFold, WhatItCanDo } from "./DevicePage.js";
import { DeviceNotFound, DevicePage, type MemberWorldView } from "./MakerPages.js";
import type { DeviceModel } from "./Platform.js";
import type { ReturnPolicyView } from "./ReturnSafety.js";

// The tree walker below calls components directly, outside React. The use switch keeps the position the owner chose
// while it saves, so its state hook needs a stand-in there: the first value, never updated. Rendering to markup only
// ever reads the first value too, so it is unchanged. A section reads whether it sits in a tab: inside React that is
// React's own answer, and outside it the default, folded.
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const useContext = actual.useContext as (context: unknown) => unknown;
  return {
    ...actual,
    useState: <T,>(initial: T | (() => T)) => [typeof initial === "function" ? (initial as () => T)() : initial, () => undefined],
    useContext: (context: { _currentValue: unknown }) => {
      try { return useContext(context); } catch { return context._currentValue; }
    },
  };
});

const NOW = new Date("2026-11-20T12:00:00.000Z");
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();

const model = (id: string, category: string): DeviceModel => ({
  id, manufacturer: "Maker", model: id, category, connection: "local_bridge", connectionDetail: "",
  connections: [{ via: "board", summary: "On a board." }], capabilities: [], notes: "", origin: "curated", provenCapabilities: 0,
});
const cap = (name: string, kind: "sense" | "action", summary: string, patch: Record<string, unknown> = {}) =>
  ({ name, kind, summary, status: "available", detail: "", enabled: true, hidden: false, use: "in_use", verbs: [], ...patch });
const board = { name: "Pi", online: true, lastSeenAt: ago(1), reach: null, held: null };
const device = (id: string, category: string, capabilities: unknown[], patch: Record<string, unknown> = {}) => ({
  id, alias: `Device ${id}`, placement: "", model: { id: `model-${id}`, manufacturer: "Maker", model: id, category, connection: null },
  parts: [], mateId: null, paused: false, connected: true, lastReportedAt: ago(2), board, gateway: null, found: null, lastAction: null,
  capabilities, ...patch,
});
const view = (devices: unknown[]) => ({
  theme: null, platform: { name: "Animates", tagline: "" }, worlds: [], worldSlug: "cottage",
  registry: devices.map((item) => model((item as { model: { id: string } }).model.id, "x")),
  smallWorld: { name: "W", description: "", mates: [], devices, channel: [], timeline: [], episodes: [] },
  world: { id: "w1", role: "administrator", canEdit: true, canSpeak: true, themePrompt: null, scenario: "", heartbeatMinutes: null, mode: "setup", hours: null, timeZone: "UTC" },
}) as unknown as MemberWorldView;
const page = (v: MemberWorldView, id: string, owner = true) =>
  renderToStaticMarkup(<DevicePage view={v} deviceId={id} change={async () => true} owner={owner} goBack={() => undefined} />);

const lock = () => device("lock", "Lock", [
  cap("unlock.card", "sense", "Unlocked by card", { verbs: ["unlocks"], card: { group: "unlocks", groupLabel: "Unlocks", method: "card" } }),
  cap("unlock.app", "sense", "Unlocked by app", { verbs: ["unlocks"], card: { group: "unlocks", groupLabel: "Unlocks", method: "app" } }),
  cap("doorbell", "sense", "Someone rang the doorbell", { verbs: ["alerts"], hidden: true, use: "not_on_device", enabled: false }),
  cap("battery", "sense", "Battery level"),
  cap("remote.unlock", "action", "Unlock the door", { verbs: ["unlocks"], enabled: false, use: "not_using", status: "unverified" }),
]);

/** Visits each element of a tree of components that use no hooks, calling the components as React would. */
function walk(node: ReactNode, visit: (element: ReactElement<Record<string, unknown>>) => void): void {
  if (Array.isArray(node)) { node.forEach((child) => walk(child as ReactNode, visit)); return; }
  if (!isValidElement(node)) return;
  const element = node as ReactElement<Record<string, unknown>>;
  visit(element);
  if (typeof element.type === "function") {
    let rendered: ReactNode;
    try { rendered = (element.type as (props: unknown) => ReactNode)(element.props); } catch { return; } // a component that needs React's hooks
    walk(rendered, visit);
  }
  else walk(element.props.children as ReactNode, visit);
}
const clicks = (node: ReactNode, match: (props: Record<string, unknown>) => boolean) => {
  const found: Array<() => void> = [];
  walk(node, (element) => { if (element.type === "button" && match(element.props) && typeof element.props.onClick === "function") found.push(element.props.onClick as () => void); });
  return found;
};

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
afterEach(() => { vi.useRealTimers(); });

describe("the device page's layout (Requirements 6.1, 6.7)", () => {
  /** Each tab's id, and the titles of the sections in it, in order. */
  const tabs = (html: string) => [...html.matchAll(/<div class="device-tab-panel" id="device-tab-([^"]+)"[^>]*>(.*?)(?=<div class="device-tab-panel"|<p class="device-back">)/gsu)]
    .map((match) => [match[1]!, [...match[2]!.matchAll(/<h3>([^<]+)<\/h3>|<summary><span>([^<]+)<\/span>/gu)].map((title) => title[1] ?? title[2]!)] as const);

  it("shows the way back, the summary, then the tabs Test it, What it can do, Activity and Setup, the first one open", () => {
    const v = view([lock()]);
    const html = page(v, "lock");
    const marks = ["Back to Mates and devices", "device-card-summary", 'class="world-tabs device-tabs"', 'id="device-tab-test"',
      'id="device-tab-can-do"', 'id="device-tab-activity"', 'id="device-tab-setup"'];
    const at = marks.map((mark) => html.indexOf(mark));
    expect(at.every((value) => value > -1)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(html).toContain('href="/worlds/cottage#crew"');
    expect(html).toMatch(/<a href="#test" aria-current="page"[^>]*>Test it<\/a>/u);
    // Every tab is drawn, so a half-typed form keeps its words; only the open one shows.
    expect(html).toMatch(/id="device-tab-test" aria-label="Test it">/u);
    for (const id of ["can-do", "activity", "setup"]) expect(html).toMatch(new RegExp(`id="device-tab-${id}"[^>]* hidden=""`, "u"));
    expect(tabs(html)).toEqual([
      ["test", ["Test it"]],
      ["can-do", ["What it can do"]],
      ["activity", ["Activity"]],
      ["setup", ["The device", "Connection", "Advanced"]],
    ]);
    // Inside a tab a section is an open panel; Advanced alone stays folded.
    expect(html).toContain('<details class="device-fold device-advanced" aria-label="Advanced">');
    expect(html.match(/<details class="device-fold/gu)).toHaveLength(1);
  });

  it("gives a member who is not the owner no Test it tab, and opens on What it can do", () => {
    const html = page(view([lock()]), "lock", false);
    expect(html).not.toContain("Test it");
    expect(html).not.toContain('id="device-tab-test"');
    expect(html).toMatch(/<a href="#can-do" aria-current="page"[^>]*>What it can do<\/a>/u);
    expect(html).toMatch(/id="device-tab-can-do" aria-label="What it can do">/u);
  });

  it("is laid out the same for a camera-shaped, a lock-shaped and a robot-shaped entry, with no device named in code", () => {
    const camera = device("camera", "Camera", [cap("see", "sense", "Sees the deck", { verbs: ["sees"] }), cap("pan", "action", "Pan the camera", { verbs: ["moves"] })]);
    const robot = device("robot", "Robot vacuum", [cap("drive", "action", "Drive a little", { verbs: ["moves"] }), cap("bumper", "sense", "Bumper", { verbs: ["measures"] })]);
    const v = view([camera, lock(), robot]);
    const shape = (id: string) => tabs(page(v, id));
    expect(shape("camera").map(([tab]) => tab)).toEqual(["test", "can-do", "activity", "setup"]);
    expect(shape("lock")).toEqual(shape("camera"));
    expect(shape("robot")).toEqual(shape("camera"));
  });
});

describe("the Test it tab", () => {
  const withAction = (patch: Record<string, unknown> = {}) => device("robot", "Robot vacuum", [
    cap("dock", "action", "Go back to the dock", { verbs: ["moves"], action: { label: "going back to the dock", does: "Stops and goes back to the dock.", settings: {} } }),
    cap("beep", "action", "Play its sound", { action: { label: "playing its sound", does: "Plays its sound.", settings: {} } }),
  ], patch);

  it("lists the actions at once with Start and no Cancel, and no Try it to press first", () => {
    const html = page(view([withAction()]), "robot");
    const test = html.slice(html.indexOf('id="device-tab-test"'), html.indexOf('id="device-tab-can-do"'));
    expect(test).toContain("going back to the dock");
    expect(test).toContain("playing its sound");
    expect(test).toMatch(/<button type="submit" class="small-button">Start<\/button>/u);
    expect(test).not.toContain(">Cancel<");
    expect(test).not.toContain(">Try it</button>");
    expect(test).toContain("Connection test");
  });

  it("says why it can't be tried now, and Start is unavailable", () => {
    const html = page(view([withAction({ paused: true })]), "robot");
    const test = html.slice(html.indexOf('id="device-tab-test"'), html.indexOf('id="device-tab-can-do"'));
    expect(test).toContain('<p class="try-unavailable" role="status">Paused: nothing acts through it.</p>');
    expect(test).toMatch(/<button type="submit" class="small-button" disabled="">Start<\/button>/u);
  });

  it("shows a check that didn't work, and folds the ones that worked under a count", () => {
    const found = { reportedAt: ago(5), needsConfirming: false, parts: [{ model: null, description: "Light", checks: [
      { summary: "Brightness from 1 to 100 percent.", ok: true, result: "Brightness 100 percent" },
      { summary: "Power", ok: false, result: "No answer", reason: "unreachable" },
    ] }] };
    const html = page(view([withAction({ found })]), "robot");
    expect(html).toContain("1 of 2 worked, 5 min ago.");
    expect(html).toMatch(/aria-label="Checks that didn&#x27;t work"><li><strong>Didn&#x27;t work:<\/strong> Power\. No answer/u);
    expect(html).toContain("<summary>The 1 that worked</summary>");
    // Its own full stop is not doubled.
    expect(html).toContain("Brightness from 1 to 100 percent. Brightness 100 percent");
  });
});

describe("What it can do (Requirements 6.2, 6.3, 7.1, 7.5)", () => {
  const device = lock();
  const rows = (setUse = vi.fn(async () => undefined)) => ({ setUse, node: WhatItCanDo({ device: device as never, setUse, showAges: false, permission: undefined }) });

  it("lists capabilities that are not Not on this device, with one switch and a one-choice menu on each row", () => {
    const html = renderToStaticMarkup(<WhatItCanDo device={device as never} setUse={async () => undefined} showAges={false} />);
    expect(html).not.toContain("Someone rang the doorbell");
    expect(html.match(/control-switch/gu)).toHaveLength(3);
    expect(html.match(/This device doesn&#x27;t have it/gu)).toHaveLength(3);
    expect(html).toContain("Its Mate may do this");
    expect(html).toContain("Its Mates notice this");
    expect(html).toContain("Unlocks: Nothing reported yet");
  });

  it("calls the use route's setter with the right state from the switch, the menu, and a group row", () => {
    const { setUse, node } = rows();
    const bySwitch = clicks(node, (props) => props["aria-label"] === "Its Mate may do this");
    expect(bySwitch).toHaveLength(1);
    bySwitch[0]!();
    expect(setUse).toHaveBeenLastCalledWith([expect.objectContaining({ name: "remote.unlock" })], "in_use");
    const menu = clicks(node, (props) => props.children === "This device doesn't have it");
    expect(menu).toHaveLength(3);
    menu[2]!();
    expect(setUse).toHaveBeenLastCalledWith([expect.objectContaining({ name: "remote.unlock" })], "not_on_device");
    // The group row's switch and menu act on every sense in the group.
    const group = clicks(node, (props) => props["aria-label"] === "Its Mates notice this");
    group[0]!();
    expect(setUse).toHaveBeenLastCalledWith([expect.objectContaining({ name: "unlock.card" }), expect.objectContaining({ name: "unlock.app" })], "not_using");
    menu[0]!();
    expect(setUse).toHaveBeenLastCalledWith([expect.objectContaining({ name: "unlock.card" }), expect.objectContaining({ name: "unlock.app" })], "not_on_device");
  });

  it("draws no switch or menu for a viewer who is not the owner", () => {
    const html = renderToStaticMarkup(<WhatItCanDo device={device as never} showAges={false} />);
    expect(html).not.toContain("control-switch");
    expect(html).not.toContain("This device doesn&#x27;t have it");
  });

  it("drops a Group_Row when every sense in it is Not on this device", () => {
    const gone = { ...device, capabilities: (device.capabilities as Array<{ card?: { group?: string } } & Record<string, unknown>>)
      .map((c) => (c.card?.group === "unlocks" ? { ...c, use: "not_on_device", hidden: true } : c)) };
    expect(renderToStaticMarkup(<WhatItCanDo device={gone as never} setUse={async () => undefined} showAges={false} />)).not.toContain("Unlocks:");
  });

  it("puts the permission to propose short moves beside its capability, and not in Advanced", () => {
    const movement = {
      providerId: "p", supported: true, registryRevision: null, enabled: true, pending: false, exposedToMate: true, readiness: "available",
      readinessFailures: [], driverRevision: null, validationKey: null, validationResult: "passed", settings: [], execution: null,
      requestedAt: null, appliedAt: null, reportedAt: null,
    } as MovementCapabilityView;
    const robot = device_("robot", [cap("drive", "action", "Drive a little", { verbs: ["moves"] })]);
    const node = <BoundedPermission view={movement} owner onToggle={() => undefined} />;
    const html = renderToStaticMarkup(<WhatItCanDo device={robot as never} setUse={async () => undefined} showAges={false} permission={{ node, beside: "drive" }} />);
    expect(html).toContain("Let its Mate propose short moves");
    expect(html.indexOf("Drive a little")).toBeLessThan(html.indexOf("Let its Mate propose short moves"));
    const advanced = renderToStaticMarkup(<AdvancedFold device={robot as never} owner setUse={async () => undefined}
      returnState={{ view: null, save: () => undefined, saving: false, error: undefined }}
      movementState={{ view: movement, saveLimits: () => undefined, saving: false, error: undefined }} />);
    expect(advanced).not.toContain("Let its Mate propose short moves");
  });
});
const device_ = (id: string, capabilities: unknown[]) => device(id, "Robot", capabilities);

describe("Advanced (Requirements 7.5, 8)", () => {
  const returnView = (settings: Partial<ReturnPolicyView["settings"][number]>[] = []): ReturnPolicyView => ({
    providerId: "p", supported: true, pending: false, requestedAt: null, reportedAt: null, status: null,
    settings: ["batteryFloor", "idleTimeout"].map((name, index) => ({
      name, unit: "seconds", safeMinimum: 10, modelDefault: 30, modelCeiling: 120, activeValue: 30, requestedValue: null, pendingValue: null,
      ...(settings[index] ?? {}),
    })),
  });
  const fold = (ret: ReturnPolicyView | null, setUse: ((...args: never[]) => Promise<void>) | undefined = async () => undefined, owner = true) =>
    AdvancedFold({ device: lock() as never, owner, setUse: setUse as never,
      returnState: { view: ret, save: () => undefined, saving: false, error: undefined },
      movementState: { view: null, saveLimits: () => undefined, saving: false, error: undefined } });
  const html = (ret: ReturnPolicyView | null, owner = true) => renderToStaticMarkup(fold(ret, async () => undefined, owner));

  it("is closed by default and says Using safe defaults, with no field until Change limits is pressed", () => {
    const markup = html(returnView());
    expect(markup).toContain('<details class="device-fold device-advanced" aria-label="Advanced">');
    expect(markup).not.toMatch(/<details[^>]* open/u);
    expect(markup).toContain("Using safe defaults");
    expect(markup).toContain("Change limits");
    expect(markup).not.toContain("<input");
    expect(markup).not.toContain("Allowed");
    expect(markup).not.toContain("In force");
  });

  it("lists the changed limits and shows one field for each, with its unit beside it and its range and default as a hint", () => {
    const markup = html(returnView([{}, { requestedValue: 90, activeValue: 90 }]));
    expect(markup).not.toContain("Using safe defaults");
    expect(markup).toContain("Idle timeout: 90 seconds");
    expect(markup.match(/<input type="number"/gu)).toHaveLength(2);
    expect(markup).toContain("10 to 120 seconds (default 30)");
    expect(markup).toContain('aria-label="Idle timeout in seconds"');
  });

  it("says Waiting for the device only when the value in force differs from the owner's", () => {
    expect(html(returnView([{}, { requestedValue: 90, activeValue: 90 }]))).not.toContain("Waiting for the device");
    expect(html(returnView([{}, { requestedValue: 90, pendingValue: 90, activeValue: 30 }]))).toContain("Waiting for the device: 30 now");
  });

  it("shows each capability's technical name, and the Not on this device list with Put back", () => {
    const markup = html(null);
    expect(markup).toContain("<code>unlock.card</code>");
    expect(markup).toContain("Not on this device (1)");
    expect(markup).toContain("Someone rang the doorbell");
    expect(markup).toContain("Put back");
    expect(html(null, false)).not.toContain("Put back");
  });

  it("puts a capability back to In use", () => {
    const setUse = vi.fn(async () => undefined);
    const node = AdvancedFold({ device: lock() as never, owner: true, setUse,
      returnState: { view: null, save: () => undefined, saving: false, error: undefined },
      movementState: { view: null, saveLimits: () => undefined, saving: false, error: undefined } });
    const [putBack] = clicks(node, (props) => props.children === "Put back");
    putBack!();
    expect(setUse).toHaveBeenCalledWith([expect.objectContaining({ name: "doorbell" })], "in_use");
  });
});

describe("a device page that is not there (Requirement 6.6)", () => {
  it("says the same for a missing device as for a device the viewer may not see, and links back", () => {
    const missing = page(view([lock()]), "7f000000-0000-4000-8000-0000000000aa");
    expect(missing).toContain("That device isn&#x27;t in this World, or you can&#x27;t see it.");
    expect(missing).toContain('href="/worlds/cottage#crew"');
    expect(missing).not.toContain("What it can do");
  });

  it("gives a public visitor the same words, with a link to the public World page", () => {
    const visitor = renderToStaticMarkup(<DeviceNotFound href="/worlds/cottage" label="Back to the World" onGo={() => undefined} />);
    expect(visitor).toContain("That device isn&#x27;t in this World, or you can&#x27;t see it.");
    expect(visitor).toContain('href="/worlds/cottage"');
  });
});

describe("a Member who is not the owner (Requirement 5.6)", () => {
  it("sees the page and no button that changes the device", () => {
    const markup = page(view([lock()]), "lock", false);
    expect(markup).toContain("What it can do");
    for (const text of ["control-switch", "Edit", "Pause", "Remove", "Try it", "Put back", "Give it a character"]) expect(markup).not.toContain(text);
  });
});
