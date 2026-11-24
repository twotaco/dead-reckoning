import { describe, expect, it } from "vitest";

import { characterDetail } from "./character-schemas.js";

describe("characterDetail", () => {
  it("shows a background the page saved as it is", () => {
    expect(characterDetail({ voice: " Dry. ", background: "Woke in a storm.", sampleLines: ["One.", " "], lens: "ignored once saved" }))
      .toEqual({ voice: "Dry.", background: "Woke in a storm.", sampleLines: ["One."] });
  });

  it("folds an older profile's lens, concerns and facts into the background, so nothing given to the Mate is hidden", () => {
    expect(characterDetail({ lens: "Sees everything as floor-cleaning machinery.", recurringConcerns: ["the couch", "the dock"], establishedFacts: ["A retired Roomba."] }))
      .toEqual({
        voice: "",
        background: "Sees everything as floor-cleaning machinery.\n\nOften on their mind: the couch; the dock.\n\nKnown about them: A retired Roomba.",
        sampleLines: [],
      });
  });

  it("is empty for a Mate with nothing beyond who they are", () => {
    expect(characterDetail({ recurringConcerns: [], establishedFacts: [] })).toEqual({ voice: "", background: "", sampleLines: [] });
  });
});
