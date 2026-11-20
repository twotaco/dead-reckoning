import { readFileSync } from "node:fs";

import { Pool } from "pg";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ProposeModel } from "./MakerPages.js";
import { ModelCard, NoModelsFound, Platform, type DeviceModel, type WorldView } from "./Platform.js";
import { DEVICE_TYPES, findModels, NO_FINDER, startingModel, toggleVerb, VERBS } from "./registry-find.js";
import type { SessionState } from "./session.js";

const base: DeviceModel = {
  id: "m", manufacturer: "Acme", model: "Thing", category: "Thing", type: "sensor", connection: "direct", connectionDetail: "Wired to a board.",
  connections: [], capabilities: [{ name: "a.reading", kind: "sense", summary: "A reading.", verbs: ["measures"] }],
  notes: "", origin: "curated", provenCapabilities: 0,
};
const lock: DeviceModel = {
  ...base, id: "tuya-door-lock", manufacturer: "Tuya", model: "Door lock", category: "Smart door lock", type: "lock", connection: "vendor_cloud",
  connectionDetail: "Through Tuya's cloud.", origin: "proposed", provenCapabilities: 1, notes: "Battery lasts a year.",
  connections: [{ via: "cloud", summary: "Over Wi-Fi." }, { via: "zigbee", summary: "Through Home Assistant." }],
  capabilities: [
    { name: "tuya.event.unlock-card", kind: "sense", summary: "Unlocked by card", verbs: ["unlocks"] },
    { name: "tuya.reading.battery", kind: "sense", summary: "Battery level", verbs: [] },
  ],
};
const camera: DeviceModel = { ...base, id: "cam", manufacturer: "TP-Link", model: "Tapo", category: "Outdoor pan-tilt camera", type: "camera",
  capabilities: [{ name: "rtsp.frame", kind: "sense", summary: "A still.", verbs: ["sees"] }, { name: "ptz", kind: "action", summary: "Pan.", verbs: ["moves"] }] };

const world = (registry: readonly DeviceModel[]) => ({
  worldId: "w", worldSlug: "w", theme: null, platform: { name: "Animates", tagline: "" }, worlds: [],
  smallWorld: { name: "W", description: "", mates: [], devices: [], channel: [], timeline: [], episodes: [] }, registry,
}) as unknown as WorldView;
const page = (registry: readonly DeviceModel[], session?: SessionState) =>
  renderToStaticMarkup(<Platform initialRoute="/registry" initialWorld={world(registry)} {...(session === undefined ? {} : { initialSession: session })} />);

describe("the registry page, find a device model", () => {
  it("shows the search, the verb chips and type choices that exist, and the count", () => {
    const html = page([base, lock, camera]);
    expect(html).toContain('aria-label="Search device models"');
    expect(html).toContain('placeholder="A maker, a model, or what it does"');
    const chips = [...html.matchAll(/<button type="button" class="pp-chip" aria-pressed="false">([^<]+)<\/button>/gu)].map((m) => m[1]);
    expect(chips).toEqual(["Sees", "Moves", "Measures", "Unlocks"]);
    expect(html).toContain("Any type");
    expect(html).toMatch(/<option value="sensor">Sensor<\/option><option value="camera">Camera<\/option><option value="lock">Lock<\/option>/u);
    expect(html).not.toContain('value="robot"');
    expect(html).toContain("Any way");
    expect(html).toContain("3 of 3 device models");
    expect(html).not.toContain(">Clear<");
  });

  it("lists proven models first, whatever order the server sent", () => {
    const html = page([base, camera, lock]);
    expect(html.indexOf("Tuya Door lock")).toBeLessThan(html.indexOf("Acme Thing"));
    expect(html.indexOf("Acme Thing")).toBeLessThan(html.indexOf("TP-Link Tapo"));
  });

  it("shows a short card with type kicker, tags and proven badge, and never the word Curated", () => {
    const html = renderToStaticMarkup(<ModelCard model={lock} />);
    expect(html).toContain('<span class="card-kicker">Lock<span class="pp-by-maker">Proposed by a maker</span></span>');
    expect(html).toContain('<span class="pp-category">Smart door lock</span>');
    expect(html).toContain('<ul class="pp-verbs" aria-label="What it can do"><li>Unlocks</li></ul>');
    expect(html).toContain('<span class="pp-proven">Proven on a real device</span>');
    const short = renderToStaticMarkup(<ModelCard model={{ ...base, category: "Sensor" }} />);
    expect(short).not.toContain("pp-proven");
    expect(short).not.toContain("pp-category");
    expect(short).not.toContain("pp-by-maker");
    expect(page([base, lock, camera])).not.toContain("Curated");
  });

  it("keeps every field of the old card in the opened body", () => {
    const html = renderToStaticMarkup(<ModelCard model={lock} />);
    for (const part of ["Tuya", "Door lock", "Vendor cloud", "Through Tuya&#x27;s cloud.", "Over Wi-Fi.", "Through Home Assistant.", "Sense",
      "Unlocked by card", "tuya.event.unlock-card", "Battery lasts a year.", "1 of 2 capabilities proven on a real device"]) expect(html, part).toContain(part);
    expect(renderToStaticMarkup(<ModelCard model={base} />)).toContain("Not yet proven on a real device");
    expect(html).toContain("<details>");
  });

  it("says nothing matches, offers Add a device model, and leaves out the grid", () => {
    const said = renderToStaticMarkup(<NoModelsFound typed="Wyze <Cam>" onAdd={() => undefined} />);
    expect(said).toContain("No device models match “Wyze &lt;Cam&gt;”.");
    expect(said).toContain(">Add a device model</button>");
    expect(renderToStaticMarkup(<NoModelsFound typed="" onAdd={() => undefined} />)).toContain("No device models match these filters.");
    expect(findModels([base, lock], { ...NO_FINDER, query: "zzz" })).toHaveLength(0);
    expect(page([])).not.toContain('aria-label="Search device models"');
    expect(page([])).toContain("Add a device model");
    expect(page([], { kind: "signed_out" } as SessionState)).toContain("Sign in to add it");
  });

  it("finds by what a device does, how it connects and its type", () => {
    const all = [base, lock, camera];
    const ids = (f: Parameters<typeof findModels>[1]) => findModels(all, f).map((m) => m.id);
    expect(ids({ ...NO_FINDER, query: "home assistant" })).toEqual(["tuya-door-lock"]);
    expect(ids({ ...NO_FINDER, query: "unlocks" })).toEqual(["tuya-door-lock"]);
    expect(ids({ ...NO_FINDER, query: "tuya.event" })).toEqual([]);
    expect(ids({ ...NO_FINDER, query: "battery lasts" })).toEqual([]);
    expect(ids({ ...NO_FINDER, verb: "measures" })).toEqual(["m"]);
    expect(ids({ ...NO_FINDER, type: "camera" })).toEqual(["cam"]);
    expect(ids({ ...NO_FINDER, proven: true, verb: "unlocks" })).toEqual(["tuya-door-lock"]);
    expect(toggleVerb(NO_FINDER, "sees").verb).toBe("sees");
    expect(toggleVerb(toggleVerb(NO_FINDER, "sees"), "sees").verb).toBeNull();
  });

  it("starts the model name from what was typed only while the field is empty", () => {
    expect(startingModel("", "  Wyze Cam  ")).toBe("Wyze Cam");
    expect(startingModel("My own name", "Wyze Cam")).toBe("My own name");
  });

  it("asks for a type and verbs when proposing, and each Verb is offered", () => {
    const html = renderToStaticMarkup(<ProposeModel session={{ kind: "signed_in", email: "m@example.com" } as SessionState}
      navigate={() => () => undefined} onProposed={() => undefined} />);
    expect(html).toContain('<select id="proposal-type" required="">');
    for (const type of DEVICE_TYPES) expect(html).toContain(`<option value="${type.slug}">${type.label}</option>`);
    for (const verb of VERBS) expect(html).toContain(`<span>${verb.label}</span>`);
    expect(html).toContain("What it does (leave empty for battery or status)");
    expect(html).toContain("Exact kind (optional detail)");
  });

  it("lays the cards out in rows, so an opened card moves no other", () => {
    const css = readFileSync(new URL("./plain-pages.css", import.meta.url), "utf8");
    const rule = css.match(/\.pp-model-grid \{([^}]*)\}/u)![1]!;
    expect(rule).toContain("display: grid");
    expect(rule).not.toMatch(/(^|[\s;])columns\s*:/u);
  });
});

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
(databaseUrl ? describe : describe.skip)("the lists in the web app and the registry", () => {
  it("are the same Verbs and types, in the same order, so neither side can drift", async () => {
    const pool = new Pool({ connectionString: databaseUrl, max: 1 });
    try {
      const { rows } = await pool.query<{ verbs: string[]; types: string[] }>("SELECT catalog.capability_verbs() AS verbs, catalog.device_types() AS types");
      expect(rows[0]!.verbs).toEqual(VERBS.map((verb) => verb.slug));
      expect(rows[0]!.types).toEqual(DEVICE_TYPES.map((type) => type.slug));
    } finally {
      await pool.end();
    }
  });
});
