import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { EpisodeStory } from "./Episodes.js";

describe("an episode's story for reviewers (Requirement 3.8)", () => {
  it("shows the throughline and the questions left open", () => {
    const html = renderToStaticMarkup(<EpisodeStory story={{ throughline: "A deer came to the gate.", noThroughline: false, openQuestions: ["Will it come back?"] }} />);
    expect(html).toContain("A deer came to the gate.");
    expect(html).toContain("Still open:");
    expect(html).toContain("Will it come back?");
  });

  it("says when the day had no story", () => {
    const html = renderToStaticMarkup(<EpisodeStory story={{ throughline: "", noThroughline: true, openQuestions: [] }} />);
    expect(html).toContain("No story today");
    expect(html).not.toContain("Still open:");
  });
});
