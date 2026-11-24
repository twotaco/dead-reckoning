import { describe, expect, it } from "vitest";

import { MateDraftError, mateDraftRequest, readMateDraft } from "./mate-draft.js";

describe("readMateDraft", () => {
  it("keeps every field within the page's limits and drops empty items", () => {
    const draft = readMateDraft({
      name: " Glim ", identitySummary: "x".repeat(2_100), traits: ["warm", "", "t".repeat(80)], voice: "Bright.",
      background: "", sampleLines: ["One.", "  ", "Two.", "3", "4", "5", "6", "7"],
    });
    expect(draft.name).toBe("Glim");
    expect(draft.identitySummary).toHaveLength(2_000);
    expect(draft.traits).toEqual(["warm", "t".repeat(60)]);
    expect(draft.background).toBe("");
    expect(draft.sampleLines).toEqual(["One.", "Two.", "3", "4", "5", "6"]);
  });

  it("keeps the name the owner already chose", () => {
    expect(readMateDraft({ name: "Other", identitySummary: "A bulb." }, "Lumi").name).toBe("Lumi");
  });

  it("refuses a draft with no name or no who-they-are, in words for the owner", () => {
    expect(() => readMateDraft({ name: "Glim", identitySummary: " " })).toThrow(MateDraftError);
    expect(() => readMateDraft("not json")).toThrow("The draft came back empty");
  });
});

describe("mateDraftRequest", () => {
  it("gives the model the World, the other Mates and the brief as data, and the chosen name only when there is one", () => {
    const request = JSON.parse(mateDraftRequest({
      brief: "A grumpy lighthouse keeper.", name: " ", world: { name: "Cottage", description: "By a lake.", scenario: "Everyday life." },
      others: [{ name: "Moulder", identitySummary: "A Roomba." }],
    })) as Record<string, unknown>;
    expect(request).toEqual({
      world: { name: "Cottage", description: "By a lake.", scenario: "Everyday life." },
      otherCharacters: [{ name: "Moulder", identitySummary: "A Roomba." }],
      brief: "A grumpy lighthouse keeper.",
    });
  });
});
