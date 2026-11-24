import * as fc from "fast-check";
import { describe, expect, it } from "vitest";

import { withLines } from "./ChannelTab.js";
import type { MemberWorldView } from "./MakerPages.js";
import type { ChannelEntry } from "./Platform.js";

// A line of a made-up World, at one of its copies (a later copy, such as one whose proposal was answered, says more).
const entry = (sequence: number, copy: number): ChannelEntry => ({
  id: `line-${sequence}`, sequence, at: new Date(Date.UTC(2026, 10, 24, 9, 0, sequence)).toISOString(), kind: "mate", speaker: "Pebble",
  mateId: "mate-a", senderUserId: null, text: `Line ${sequence}, copy ${copy}`, addressedTo: [], wake: "none", showedPicture: false,
} as unknown as ChannelEntry);

const viewWith = (channel: readonly ChannelEntry[]) =>
  ({ world: { id: "w" }, smallWorld: { channel, devices: [] } }) as unknown as MemberWorldView;

// The pages the page receives, in the order they arrive: each a set of lines (by sequence), in any order within the page.
const pages = fc.array(fc.uniqueArray(fc.integer({ min: 1, max: 40 }), { maxLength: 12 }), { maxLength: 8 });

describe("A quick Channel: properties", () => {
  // Feature: a-quick-channel, Property 1: Each line joins the Channel once and in order, and the copy that arrived last wins
  it("puts every arriving line into the Channel once, in sequence order, the copy that arrived last winning, whatever order pages arrive in (Requirement 5.2)", () => {
    fc.assert(fc.property(fc.uniqueArray(fc.integer({ min: 1, max: 40 }), { maxLength: 12 }), pages, (start, arriving) => {
      const last = new Map<number, number>();
      for (const sequence of start) last.set(sequence, 0);
      // The Channel the page already has is in order.
      let view = viewWith([...start].sort((a, b) => a - b).map((sequence) => entry(sequence, 0)));
      arriving.forEach((page, index) => {
        const copy = index + 1;
        for (const sequence of page) last.set(sequence, copy);
        view = withLines(view, page.map((sequence) => entry(sequence, copy)));
      });
      const channel = view.smallWorld.channel;
      const sequences = channel.map((line) => line.sequence!);
      // Once each, oldest first: strictly rising sequences, and every line that arrived is there.
      for (let index = 1; index < sequences.length; index += 1) expect(sequences[index]!).toBeGreaterThan(sequences[index - 1]!);
      expect(sequences).toEqual([...last.keys()].sort((a, b) => a - b));
      // A newer copy of a line replaces the older one.
      for (const line of channel) expect(line.text).toBe(`Line ${line.sequence}, copy ${last.get(line.sequence!)}`);
    }), { numRuns: 300 });
  });
});
