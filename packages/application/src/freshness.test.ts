import { describe, expect, it } from "vitest";

import { freshness } from "./freshness.js";

describe("freshness", () => {
  it("counts a line fresh only when it repeats no five-word phrase the same speaker said before", () => {
    const result = freshness([
      { speaker: "A", text: "I am sitting here at full battery and cannot move." },
      { speaker: "B", text: "I am sitting here at full battery too." },
      { speaker: "A", text: "The drawer opened, and I am sitting here at full battery." },
      { speaker: "A", text: "Something new: the printer label is readable." },
      { speaker: "A", text: "Sitting here at, full battery!" },
    ]);
    expect(result).toEqual([
      { speaker: "A", lines: 4, fresh: 2, score: 0.5, repeatedPhrases: [
        { phrase: "sitting here at full battery", lines: 2 },
        { phrase: "am sitting here at full", lines: 1 },
        { phrase: "i am sitting here at", lines: 1 },
      ] },
      // Another speaker saying the same words is not a repeat for them.
      { speaker: "B", lines: 1, fresh: 1, score: 1, repeatedPhrases: [] },
    ]);
  });

  it("scores short lines and an empty set sensibly", () => {
    expect(freshness([])).toEqual([]);
    expect(freshness([{ speaker: "A", text: "Yes." }, { speaker: "A", text: "Yes." }])[0]).toMatchObject({ lines: 2, fresh: 2, score: 1 });
  });
});
