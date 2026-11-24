import { describe, expect, it } from "vitest";

import { readScenarioDraft, SCENARIO_MAX, scenarioDraftRequest } from "./scenario-draft.js";

describe("Scenario drafts", () => {
  it("sends the World, its Mates and the brief, and the Scenario now only when there is one", () => {
    const base = { brief: "A gentle comedy.", world: { name: "Cottage", description: "A cabin." }, mates: [{ name: "Pip", identitySummary: "A lamp." }] };
    expect(JSON.parse(scenarioDraftRequest({ ...base, current: "" }))).toEqual({
      world: { name: "Cottage", description: "A cabin." }, characters: [{ name: "Pip", identitySummary: "A lamp." }], brief: "A gentle comedy.",
    });
    expect(JSON.parse(scenarioDraftRequest({ ...base, current: "Wound tight." }))).toMatchObject({ currentScenario: "Wound tight." });
  });

  it("keeps the answer within the Director's limit and refuses an empty one", () => {
    expect(readScenarioDraft({ scenario: "x".repeat(SCENARIO_MAX + 50) })).toHaveLength(SCENARIO_MAX);
    expect(() => readScenarioDraft({ scenario: "   " })).toThrow("came back empty");
    expect(() => readScenarioDraft("not an object")).toThrow("came back empty");
  });
});
