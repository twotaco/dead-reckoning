import * as fc from "fast-check";
import { describe, expect, it } from "vitest";

import { draftPost, fitsLimit, joinPost } from "./caption.js";

const word = fc.stringMatching(/^[a-z0-9.,!?']{1,12}$/u);
const tag = word.map((value) => `#${value.replace(/#/gu, "")}x`);
const rules = fc.record({
  captionLimit: fc.integer({ min: 1, max: 300 }),
  hashtagLimit: fc.option(fc.integer({ min: 0, max: 8 }), { nil: undefined }),
});
const postText = fc.record({
  words: fc.array(word, { maxLength: 60 }),
  tags: fc.array(tag, { maxLength: 12 }),
}).map(({ words, tags }) => ({ caption: words.join(" "), tags, text: tags.length === 0 ? words.join(" ") : `${words.join(" ")}\n\n${tags.join(" ")}\n` }));

describe("draftPost (properties)", () => {
  // Property 3: `draftPost` stays within the limit, never splits a word or hashtag, and adds nothing the input lacked.
  // Validates: Requirements 5.2, 5.6
  it("stays within the limit, never splits a word or hashtag, and adds nothing", () => {
    fc.assert(fc.property(postText, rules, ({ caption, tags, text }, limits) => {
      const platform = { ...limits, format: "reel" as const };
      const draft = draftPost(text, platform);
      // Within both limits.
      expect(joinPost(draft.caption, draft.hashtags).length).toBeLessThanOrEqual(platform.captionLimit);
      if (platform.hashtagLimit !== undefined) expect(draft.hashtags.length).toBeLessThanOrEqual(platform.hashtagLimit);
      expect(fitsLimit(draft.caption, draft.hashtags, platform)).toBe(true);
      // The hashtags are the first ones given, whole.
      expect(draft.hashtags).toEqual(tags.slice(0, draft.hashtags.length));
      // The caption is the input's own beginning, cut between words.
      expect(caption.startsWith(draft.caption)).toBe(true);
      const next = caption.charAt(draft.caption.length);
      // An empty caption means not even the first word fit.
      expect(draft.caption === "" || next === "" || /\s/u.test(next)).toBe(true);
      expect(draft.format).toBe("reel");
    }), { numRuns: 300 });
  });

  it("returns an input that already fits unchanged", () => {
    fc.assert(fc.property(postText, ({ caption, tags, text }) => {
      const platform = { captionLimit: 100_000, hashtagLimit: 100, format: "reel" as const };
      const draft = draftPost(text, platform);
      expect(draft.caption).toBe(caption);
      expect(draft.hashtags).toEqual(tags);
    }), { numRuns: 100 });
  });
});
