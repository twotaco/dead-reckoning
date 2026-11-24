import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BodyKnowledge } from "./BodyKnowledge.js";
import { DevicePage, type MemberWorldView } from "./MakerPages.js";
import type { BodyFactView, DeviceModel } from "./Platform.js";

const NOW = new Date("2026-11-24T12:00:00.000Z");
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();
const WORLD = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4e";
const FACT_A = "7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c01";
const FACT_B = "7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c02";

const facts: BodyFactView[] = [
  {
    id: FACT_A, capability: "onvif.ptz-free", label: "Turn to a pan and tilt given as numbers",
    fact: "Pan -1 points at the shed; pan 1 at the gate.", learnedAt: ago(20),
    pictureUrl: `/api/worlds/${WORLD}/stills/11111111-1111-4111-8111-111111111111.jpg`,
  },
  { id: FACT_B, capability: "battery", label: "Battery level", fact: "It drops a tenth an hour while I drive.", learnedAt: ago(180), pictureUrl: null },
];
const device = (patch: Record<string, unknown> = {}) => ({
  id: "cam", alias: "Deck cam", placement: "deck",
  model: { id: "maker-cam", manufacturer: "Maker", model: "Cam", category: "camera", connection: null },
  parts: [], mateId: "m1", paused: false, connected: true, lastReportedAt: ago(2), board: null, gateway: null, found: null, lastAction: null,
  capabilities: [], bodyKnowledge: facts,
  ...patch,
});
type Device = MemberWorldView["smallWorld"]["devices"][number];
const html = (node: ReactElement) => renderToStaticMarkup(node);
const change = async () => true;

/** Visits each element of a tree of components that use no hooks, calling the components as React would. */
function walk(node: ReactNode, visit: (element: ReactElement<Record<string, unknown>>) => void): void {
  if (Array.isArray(node)) { node.forEach((child) => walk(child as ReactNode, visit)); return; }
  if (!isValidElement(node)) return;
  const element = node as ReactElement<Record<string, unknown>>;
  visit(element);
  if (typeof element.type === "function") {
    let rendered: ReactNode;
    // A component that needs React's hooks (such as Fold) can't be called here: walk what it was given instead.
    try { rendered = (element.type as (props: unknown) => ReactNode)(element.props); } catch { walk(element.props.children as ReactNode, visit); return; }
    walk(rendered, visit);
  }
  else walk(element.props.children as ReactNode, visit);
}

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
afterEach(() => { vi.useRealTimers(); });

describe("what a Mate has learned about its Body, on the device page (Requirement 3.6)", () => {
  it("shows each fact with its capability, its words, when it was learned, and the picture it cites where there is one", () => {
    const shown = html(<BodyKnowledge device={device() as unknown as Device} mateName="Moulder" owner change={change} />);
    expect(shown).toContain("What Moulder has learned about its Body");
    for (const text of ["Turn to a pan and tilt given as numbers", "Pan -1 points at the shed; pan 1 at the gate.",
      "Battery level", "It drops a tenth an hour while I drive.", "Learned "]) {
      expect(shown, text).toContain(text);
    }
    // The first fact cites a picture (its box waits for the member's still); the second cites none and has no box.
    expect(shown.match(/class="view-still/gu)?.length).toBe(1);
    expect(shown.indexOf("Pan -1 points")).toBeLessThan(shown.indexOf("It drops a tenth"));
    expect(shown.match(/>Remove</gu)?.length).toBe(2);
  });

  it("Remove asks the server to retire that one fact", () => {
    const calls: unknown[][] = [];
    const record = async (...args: unknown[]) => { calls.push(args); return true; };
    const removes: Array<() => void> = [];
    walk(<BodyKnowledge device={device() as unknown as Device} mateName="Moulder" owner change={record} />, (element) => {
      if (element.type === "button" && String(element.props["aria-label"]).startsWith("Remove what Moulder learned: It drops")
        && typeof element.props.onClick === "function") removes.push(element.props.onClick as () => void);
    });
    expect(removes).toHaveLength(1);
    removes[0]!();
    expect(calls).toEqual([[`/devices/cam/body-facts/${FACT_B}`, "DELETE"]]);
  });

  it("shows another member what it learned with no Remove", () => {
    const shown = html(<BodyKnowledge device={device() as unknown as Device} mateName="Moulder" owner={false} change={change} />);
    expect(shown).toContain("Pan -1 points at the shed");
    expect(shown).not.toContain("Remove");
  });

  it("says nothing is learned yet for a Mate with no facts, and is absent for a device with no Mate", () => {
    expect(html(<BodyKnowledge device={device({ bodyKnowledge: [] }) as unknown as Device} mateName="Moulder" owner change={change} />))
      .toContain("Nothing yet.");
    expect(html(<BodyKnowledge device={device({ mateId: null, bodyKnowledge: null }) as unknown as Device} mateName={undefined} owner change={change} />)).toBe("");
    expect(html(<BodyKnowledge device={device({ bodyKnowledge: undefined }) as unknown as Device} mateName="Moulder" owner change={change} />)).toBe("");
  });

  it("sits on the device page of any device with a Mate, not only a camera", () => {
    const model: DeviceModel = {
      id: "maker-cam", manufacturer: "Maker", model: "Cam", category: "camera", connection: "local_bridge", connectionDetail: "",
      connections: [{ via: "board", summary: "On a board." }], capabilities: [], notes: "", origin: "curated", provenCapabilities: 0,
    };
    const mate = { id: "m1", name: "Moulder", identitySummary: "", traits: [], talkativeness: 1, bodyDeviceId: "cam", portraitUrl: null, character: null };
    const view = {
      theme: null, platform: { name: "Animates", tagline: "" }, worlds: [], worldSlug: "cottage", registry: [model],
      smallWorld: { name: "W", description: "", mates: [mate], devices: [device()], channel: [], timeline: [], episodes: [] },
      world: { id: WORLD, role: "administrator", canEdit: true, canSpeak: true, themePrompt: null, scenario: "", heartbeatMinutes: null, mode: "setup", hours: null, timeZone: "UTC" },
    } as unknown as MemberWorldView;
    const page = html(<DevicePage view={view} deviceId="cam" change={change} owner goBack={() => undefined} />);
    expect(page).toContain("What Moulder has learned about its Body");
    expect(page).toContain("It drops a tenth an hour while I drive.");
  });
});
