import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { MateCards, type WorldView } from "../Platform.js";
import { PortraitBlock } from "./Portrait.js";

const WORLD = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4e";
const PICTURE = `/api/worlds/${WORLD}/skin/3646f690-851f-4712-849d-650119f72849.jpg`;
const DRAFT = { imageId: "5a46f690-851f-4712-849d-650119f72849", url: `/api/world/skin/5a46f690-851f-4712-849d-650119f72849.jpg` };
const change = async () => true;

describe("a Mate's portrait controls", () => {
  it("offers to make a portrait when the Mate has none, showing its initial", () => {
    const html = renderToStaticMarkup(<PortraitBlock worldId={WORLD} mate={{ id: "m1", name: "Moulder" }} change={change} />);
    expect(html).toContain('role="img" aria-label="Moulder">M</span>');
    expect(html).toContain("No portrait yet");
    expect(html).toContain(">Make a portrait</button>");
    expect(html).not.toContain("Remove portrait");
  });

  it("offers a new one or removing it when the Mate has a portrait", () => {
    const html = renderToStaticMarkup(<PortraitBlock worldId={WORLD} mate={{ id: "m1", name: "Moulder", portraitUrl: PICTURE }} change={change} />);
    expect(html).toContain(">Make a new portrait</button>");
    expect(html).toContain(">Remove portrait</button>");
  });

  it("shows a draft beside the current one, with Save, Make another and Cancel", () => {
    const html = renderToStaticMarkup(<PortraitBlock worldId={WORLD} mate={{ id: "m1", name: "Moulder" }} change={change} initialDraft={DRAFT} />);
    expect(html).toContain(`<img src="${DRAFT.url}" alt="Moulder, new portrait"`);
    expect(html.indexOf("Save portrait")).toBeLessThan(html.indexOf("Make another"));
    expect(html).toContain(">Cancel</button>");
    expect(html).not.toContain("Remove portrait");
  });

  it("shows each Mate's portrait on the cards visitors see, or its initial", () => {
    const world = { smallWorld: { devices: [], mates: [
      { id: "m1", name: "Moulder", identitySummary: "", traits: [], bodyDeviceId: null, portraitUrl: "/api/world/skin/3646f690-851f-4712-849d-650119f72849.jpg" },
      { id: "m2", name: "Scullery", identitySummary: "", traits: [], bodyDeviceId: null, portraitUrl: null },
    ] } } as unknown as WorldView;
    const html = renderToStaticMarkup(<MateCards world={world} />);
    expect(html).toContain('<img src="/api/world/skin/3646f690-851f-4712-849d-650119f72849.jpg" alt="Moulder"');
    expect(html).toContain('aria-label="Scullery">S</span>');
  });
});
