import * as fc from "fast-check";
import { describe, expect, it } from "vitest";

import { actionLine, actionWord, channelRows, shownLines, type ActionOutcome, type ActionState } from "./channel-lines.js";
import { countAfter } from "./channel-scroll.js";
import { announceLines, type ChannelEntry } from "./Platform.js";

const NOW = new Date("2026-11-22T12:00:00.000Z");
const START = Date.parse("2026-11-20T22:00:00.000Z");
const TIME_ZONE = "UTC";

// One step of a made-up Channel: talk (two Mates and a member) or a hidden line (a Card or a Director note),
// a few minutes after the step before, now and then hours later so days change.
type Step = Readonly<{ kind: "mate" | "member" | "card" | "director"; who: number; minutes: number }>;
const step: fc.Arbitrary<Step> = fc.record({
  kind: fc.constantFrom("mate" as const, "member" as const, "card" as const, "director" as const),
  who: fc.integer({ min: 0, max: 1 }),
  minutes: fc.oneof({ weight: 6, arbitrary: fc.integer({ min: 0, max: 4 }) }, { weight: 2, arbitrary: fc.integer({ min: 5, max: 30 }) },
    { weight: 1, arbitrary: fc.integer({ min: 60, max: 26 * 60 }) }),
});

/** The talk lines and the hidden lines of one Channel, made separately from the same steps, and all of them in order. */
function channelOf(steps: readonly Step[]) {
  const talk: ChannelEntry[] = [];
  const hidden: ChannelEntry[] = [];
  const all: ChannelEntry[] = [];
  let at = START;
  steps.forEach((item, index) => {
    at += item.minutes * 60_000;
    const sequence = index + 1;
    const base = { id: `q${sequence}`, sequence, at: new Date(at).toISOString(), text: `Line ${sequence}.`, addressedTo: [], wake: "none", showedPicture: false };
    const line = (item.kind === "mate"
      ? { ...base, kind: "mate", speaker: item.who === 0 ? "Pebble" : "Quill", mateId: item.who === 0 ? "m1" : "m2", senderUserId: null }
      : item.kind === "member"
        ? { ...base, kind: "member", speaker: "Sam", mateId: null, senderUserId: "u1" }
        : item.kind === "card"
          ? { ...base, kind: "card", speaker: item.who === 0 ? "Lamp" : "Door", mateId: null, senderUserId: null }
          : { ...base, kind: "director", speaker: "Director", mateId: null, senderUserId: null }) as unknown as ChannelEntry;
    (item.kind === "card" || item.kind === "director" ? hidden : talk).push(line);
    all.push(line);
  });
  return { talk, hidden, all };
}

const PAST_APPROVAL: readonly ActionState[] = ["approved", "running", "done", "declined", "lapsed"];
const OUTCOMES: readonly ActionOutcome[] = ["successful", "failed", "inconclusive", null];
/** The state words Requirement 1.2 lists. */
function wordFor(state: ActionState, outcome: ActionOutcome): string {
  if (state === "done") return outcome === "successful" ? "worked" : outcome === "failed" ? "didn't work" : "not sure";
  if (state === "approved" || state === "running") return "doing it";
  return state === "declined" ? "declined" : "didn't do";
}

// What an Action does: words that neither start nor end with a space or a full stop, sometimes padded with them.
const core = fc.string({ minLength: 1, maxLength: 40 }).filter((text) => !/^[\s.]|[\s.]$/u.test(text));
const padding = fc.string({ unit: fc.constantFrom(" ", "\t", "\n"), maxLength: 3 });
const trailing = fc.string({ unit: fc.constantFrom(".", " ", "\t"), maxLength: 4 });
const speaker = fc.string({ minLength: 1, maxLength: 20 });

describe("A quiet Channel: properties", () => {
  // Feature: a-quiet-channel, Property 1: Hidden lines leave the Channel as if they were never there
  it("with Device activity off lays out, counts and announces the Channel exactly as the talk alone, wherever Cards and Director notes fall; with it on, shows every line (Requirements 2.1, 2.2)", () => {
    fc.assert(fc.property(fc.array(step, { maxLength: 40 }), fc.nat(), (steps, cut) => {
      const { talk, all } = channelOf(steps);
      const options = { timeZone: TIME_ZONE, now: NOW, ownUserId: "u9" };
      const shown = shownLines(all, false);
      // No Card or Director note shows, and runs and day dividers are the talk's own.
      expect(shown.some((line) => line.kind === "card" || line.kind === "director")).toBe(false);
      expect(channelRows(shown, options)).toEqual(channelRows(talk, options));
      // Lines arriving after the newest talk line read so far: the New lines count and the announcement are the talk's.
      const split = steps.length === 0 ? 0 : cut % (steps.length + 1);
      const seenTalk = talk.filter((line) => line.sequence! <= split);
      const lastSeen = seenTalk.at(-1)?.id ?? null;
      const freshTalk = talk.filter((line) => line.sequence! > split);
      expect(countAfter(shown.map((line) => line.id), lastSeen)).toBe(lastSeen === null ? talk.length : freshTalk.length);
      if (lastSeen !== null) {
        const from = shown.findIndex((line) => line.id === lastSeen);
        expect(announceLines(shown.slice(from + 1))).toBe(announceLines(freshTalk));
      }
      // With Device activity on, nothing is hidden.
      expect(shownLines(all, true)).toEqual(all);
    }), { numRuns: 300 });
  });

  // Feature: a-quiet-channel, Property 2: An Action is told in words, and its card says who did what and how it went
  it("gives every Action past approval its state word and one plain line of who did what and how it went, whatever the Mate and the words (Requirements 1.2, 1.3)", () => {
    fc.assert(fc.property(fc.constantFrom(...PAST_APPROVAL), fc.constantFrom(...OUTCOMES), speaker, padding, core, trailing,
      (state, outcome, who, before, what, after) => {
        expect(actionWord(state, outcome)).toBe(wordFor(state, outcome));
        const said = actionLine(who, `${before}${what}${after}`, state, outcome);
        const opening = `${who}: ${what}. `;
        expect(said.startsWith(opening)).toBe(true);
        // How it went depends only on the state and outcome, never on who or what, and ends the sentence once.
        const howItWent = said.slice(opening.length);
        expect(howItWent).toBe(actionLine("A", "x", state, outcome).slice("A: x. ".length));
        expect(howItWent).toMatch(/^It\b[^.]*\.$/u);
      }), { numRuns: 300 });
  });
});
