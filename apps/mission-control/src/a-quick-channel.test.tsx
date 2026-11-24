import { describe, expect, it } from "vitest";

import { CHECK_NEW_FOR_MS, CHECK_NEW_MS, QUIET_AFTER_MS, withLines } from "./ChannelTab.js";
import type { MemberWorldView } from "./MakerPages.js";
import type { ChannelEntry } from "./Platform.js";

const entry = (sequence: number, text = `Line ${sequence}`): ChannelEntry => ({
  id: `line-${sequence}`, sequence, at: new Date(Date.UTC(2026, 10, 24, 9, sequence)).toISOString(), kind: "mate", speaker: "Pebble",
  mateId: "mate-a", senderUserId: null, text, addressedTo: [], wake: "none", showedPicture: false, pictureUrl: null,
} as unknown as ChannelEntry);

const viewWith = (channel: readonly ChannelEntry[]) =>
  ({ world: { id: "w" }, smallWorld: { channel, devices: [] } }) as unknown as MemberWorldView;

describe("A quick Channel: the Mates' replies join the page as they come (Requirement 5)", () => {
  it("puts new lines into the Channel in order, each once, with a newer copy of a line winning", () => {
    const view = viewWith([entry(1), entry(2), entry(3)]);
    const next = withLines(view, [entry(5), entry(3, "Line 3, its proposal answered"), entry(4)]);
    expect(next.smallWorld.channel.map((line) => line.id)).toEqual(["line-1", "line-2", "line-3", "line-4", "line-5"]);
    expect(next.smallWorld.channel[2]?.text).toBe("Line 3, its proposal answered");
    // The rest of the view is kept as it was.
    expect(next.world).toBe(view.world);
    expect(next.smallWorld.devices).toBe(view.smallWorld.devices);
  });

  it("leaves the view untouched when nothing new came", () => {
    const view = viewWith([entry(1)]);
    expect(withLines(view, [])).toBe(view);
  });

  it("looks every two seconds, and stops after 45 quiet seconds or five minutes in all", () => {
    expect(CHECK_NEW_MS).toBe(2_000);
    expect(QUIET_AFTER_MS).toBe(45_000);
    expect(CHECK_NEW_FOR_MS).toBe(300_000);
  });
});
