import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Platform, routeFor, type WorldView } from "./Platform.js";

const world: WorldView = {
  platform: { name: "Animates", tagline: "Bring your devices to life together." },
  worlds: [
    { id: "dead-reckoning", name: "Dead Reckoning", status: "live", featured: true, route: "/dead-reckoning", summary: "Forgotten machines wake up." },
    { id: "cottage-guardian", name: "Cottage Guardian", status: "planned", featured: false, route: null, summary: "A practical assessment." },
  ],
  smallWorld: {
    name: "Test cottage",
    description: "A cottage with a sunroom.",
    mates: [{
      id: "m1",
      name: "Moulder",
      identitySummary: "A suspicious explorer.",
      traits: ["imaginative"],
      embodimentLabel: "Retired Roomba 960",
      deviceIds: ["cam"],
    }],
    devices: [{
      id: "cam",
      alias: "Deck cam",
      placement: "Deck",
      model: { id: "tapo", manufacturer: "TP-Link", model: "Tapo C520WS", category: "Camera", connection: "local_bridge" },
      capabilities: [
        { name: "rtsp.frame-observation", kind: "sense", summary: "Capture a still frame.", status: "unverified", detail: "Probe built." },
        { name: "onvif.ptz-control", kind: "action", summary: "Pan and tilt.", status: "not_connected", detail: "Not covered." },
      ],
      lastReportedAt: null,
    }],
    timeline: [{
      id: "t1", at: "2026-11-06T05:01:00.000Z", genuine: false, source: "Typed in Mission Control",
      summary: "The sunroom light was left on.", lines: [{ mateName: "Moulder", text: "Someone wanted it seen." }],
    }],
    grants: [{ mateId: "m1", deviceId: "cam", capability: "rtsp.frame-observation" }],
    episodes: [],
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
    expect(routeFor("/dead-reckoning")).toBe("/dead-reckoning");
    expect(routeFor("/nope")).toBe("/");
  });
});

describe("Platform", () => {
  it("opens on the Animates home with Dead Reckoning as the featured world", () => {
    const html = renderToStaticMarkup(<Platform initialRoute="/" initialWorld={world} />);
    expect(html).toContain("Bring your devices to life, together.");
    expect(html).toContain("Featured world");
    expect(html).toContain('href="/dead-reckoning"');
    expect(html).toContain("0/2");
  });

  it("shows the crew, devices, honest capability status, and an empty episode state", () => {
    const html = renderToStaticMarkup(<Platform initialRoute="/world" initialWorld={world} />);
    expect(html).toContain("Moulder");
    expect(html).toContain("Deck cam");
    expect(html).toContain("Not yet tested");
    expect(html).toContain("Not connected");
    expect(html).toContain("No episodes yet");
    expect(html).toContain("The sunroom light was left on.");
    expect(html).toContain("typed, not from a device");
    expect(html).toContain("Has not reported yet");
  });

  it("lists registry device models without household details", () => {
    const html = renderToStaticMarkup(<Platform initialRoute="/registry" initialWorld={world} />);
    expect(html).toContain("TP-Link Tapo C520WS");
    expect(html).toContain("rtsp.frame-observation");
    expect(html).not.toContain("Deck cam");
    expect(html).toContain("Proposed by a maker");
    expect(html).toContain("Not yet proven on a real device");
  });
});
