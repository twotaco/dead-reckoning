import { describe, expect, it } from "vitest";

import { arrival } from "./analytics.js";

describe("arrival", () => {
  it("keeps the campaign tag and the referring host of a visitor from elsewhere", () => {
    expect(arrival("https://animates.world/?ref=Devpost", "https://devpost.com/software/animates"))
      .toEqual({ ref: "devpost", from: "devpost.com" });
  });

  it("counts a visit with no referrer as direct, tag or not", () => {
    expect(arrival("https://animates.world/worlds/dead-reckoning", "")).toEqual({ from: "direct" });
    expect(arrival("https://animates.world/?ref=epicboard", "")).toEqual({ ref: "epicboard", from: "direct" });
  });

  it("says nothing for a move within the site, such as the reload after signing in", () => {
    expect(arrival("https://animates.world/my-worlds", "https://animates.world/sign-in")).toBeUndefined();
    expect(arrival("https://animates.world/my-worlds?code=abc", "")).toBeUndefined();
    expect(arrival("https://animates.world/my-worlds#access_token=abc&type=magiclink", "")).toBeUndefined();
  });

  it("keeps only the host of the referrer and a short tag", () => {
    const landed = arrival(`https://animates.world/?ref=${"x".repeat(80)}`, "https://mail.example.com/inbox/12345?q=private");
    expect(landed).toEqual({ ref: "x".repeat(40), from: "mail.example.com" });
  });
});
