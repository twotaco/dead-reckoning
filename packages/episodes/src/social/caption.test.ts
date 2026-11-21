import { describe, expect, it } from "vitest";

import { draftPost, fitsLimit, joinPost } from "./caption.js";
import { PLATFORMS } from "./platforms.js";

const instagram = PLATFORMS.instagram;
/** The shape `produceEpisode` writes to post.txt: the caption, a blank line, the hashtags, a newline. */
const postText = (caption: string, tags: readonly string[]) =>
  `${caption}\n\n${tags.map((tag) => (tag.startsWith("#") ? tag : `#${tag}`)).join(" ")}\n`;

describe("draftPost", () => {
  it("splits the real post text shape into caption and hashtags", () => {
    const draft = draftPost(postText("A deer came to the window.", ["DeadReckoning", "#Day6"]), instagram);
    expect(draft).toEqual({ caption: "A deer came to the window.", hashtags: ["#DeadReckoning", "#Day6"], format: "reel" });
    expect(fitsLimit(draft.caption, draft.hashtags, instagram)).toBe(true);
  });

  it("uses Instagram's limits and the Reel format", () => {
    expect(instagram.captionLimit).toBe(2200);
    expect(instagram.hashtagLimit).toBe(30);
    expect(instagram.format).toBe("reel");
  });

  it("cuts a long caption at a word boundary so caption and hashtags fit the limit", () => {
    const words = Array.from({ length: 600 }, (_, index) => `word${index}`);
    const draft = draftPost(postText(words.join(" "), ["#a", "#b"]), instagram);
    expect(joinPost(draft.caption, draft.hashtags).length).toBeLessThanOrEqual(2200);
    expect(draft.hashtags).toEqual(["#a", "#b"]);
    expect(draft.caption.endsWith(" ")).toBe(false);
    expect(words.join(" ").startsWith(draft.caption)).toBe(true);
    expect(words).toContain(draft.caption.split(" ").at(-1));
  });

  it("keeps no more hashtags than the Platform allows, and keeps the first ones", () => {
    const tags = Array.from({ length: 45 }, (_, index) => `#t${index}`);
    const draft = draftPost(postText("Short.", tags), instagram);
    expect(draft.hashtags).toEqual(tags.slice(0, 30));
  });

  it("carries no hashtags when the episode had none, and invents none", () => {
    expect(draftPost("Nothing came to the window today.", instagram))
      .toEqual({ caption: "Nothing came to the window today.", hashtags: [], format: "reel" });
    expect(draftPost("Nothing came to the window today.\n", instagram).hashtags).toEqual([]);
  });

  it("handles a caption that is only hashtags", () => {
    expect(draftPost("#one #two", instagram)).toEqual({ caption: "", hashtags: ["#one", "#two"], format: "reel" });
    expect(draftPost("\n\n#one #two\n", instagram).caption).toBe("");
  });

  it("drops whole hashtags from the end when they leave no room for even the first word of the caption", () => {
    const platform = { captionLimit: 16, hashtagLimit: 5, format: "reel" as const };
    const partial = draftPost(postText("Hello world", ["#a", "#bbbbbbbbbbbb"]), platform);
    expect(partial).toEqual({ caption: "Hello world", hashtags: ["#a"], format: "reel" });
    const none = draftPost(postText("Hello world", ["#alpha", "#bravo"]), { captionLimit: 10, format: "reel" });
    expect(none.hashtags).toEqual([]);
    expect(none.caption).toBe("Hello");
  });

  it("trims the caption before it drops a hashtag", () => {
    const draft = draftPost(postText("A deer at the window", ["#alpha", "#bravo"]), { captionLimit: 24, format: "reel" });
    expect(draft.hashtags).toEqual(["#alpha", "#bravo"]);
    expect(draft.caption).toBe("A deer at");
  });

  it("returns an empty caption when the limit is smaller than the first word, never half a word", () => {
    const platform = { captionLimit: 4, format: "reel" as const };
    const draft = draftPost("extraordinary deer", platform);
    expect(draft.caption).toBe("");
    expect(draftPost("a extraordinary", platform).caption).toBe("a");
  });

  it("counts characters, not UTF-16 units", () => {
    const platform = { captionLimit: 3, format: "reel" as const };
    expect(draftPost("🦌🦌🦌", platform).caption).toBe("🦌🦌🦌");
  });

  it("adds no text the input lacked, including any claim about the characters", () => {
    const input = postText("Moulder met the deer again.", ["#DeadReckoning"]);
    const draft = draftPost(input, instagram);
    const output = joinPost(draft.caption, draft.hashtags).toLowerCase();
    for (const claim of ["fiction", "fictional", "conscious", "sentient", "ai-generated", "not real"]) expect(output).not.toContain(claim);
    expect(output.replace(/\s+/gu, " ")).toBe(input.toLowerCase().replace(/\s+/gu, " ").trim());
  });
});

describe("fitsLimit", () => {
  it("refuses text over the character limit or the hashtag limit", () => {
    expect(fitsLimit("x".repeat(2200), [], instagram)).toBe(true);
    expect(fitsLimit("x".repeat(2201), [], instagram)).toBe(false);
    expect(fitsLimit("x", Array.from({ length: 31 }, (_, index) => `#t${index}`), instagram)).toBe(false);
    expect(fitsLimit("x".repeat(2199), ["#a"], instagram)).toBe(false);
  });
});

describe("the Platform table", () => {
  it("says what Instagram needs, with a link and the day it was checked", () => {
    const { needs } = instagram;
    expect(needs.accountType).toMatch(/professional/iu);
    expect(needs.appApproval).toMatch(/standard access/iu);
    expect(needs.link).toMatch(/^https:\/\//u);
    expect(needs.checkedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/u);
    expect(JSON.stringify(needs)).not.toMatch(/\bpublic\b|guarantee/iu);
  });

  it("renews a login about 10 days before it ends, and never before it is 24 hours old", () => {
    const day = 86_400_000;
    const issuedAt = new Date("2026-11-01T00:00:00Z");
    expect(instagram.refreshDueAt({ issuedAt, expiresAt: new Date(issuedAt.getTime() + 60 * day) })).toEqual(new Date(issuedAt.getTime() + 50 * day));
    expect(instagram.refreshDueAt({ issuedAt, expiresAt: new Date(issuedAt.getTime() + 5 * day) })).toEqual(new Date(issuedAt.getTime() + day));
    expect(instagram.refreshDueAt({ issuedAt, expiresAt: null })).toBeNull();
  });
});
