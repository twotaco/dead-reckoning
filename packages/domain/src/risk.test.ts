import { describe, expect, it } from "vitest";

import { actsWithoutAPerson, riskiest, riskOf } from "./action-entry.js";

describe("Risk (A Mate learns its own Body, Requirement 2.1)", () => {
  it("reads the Risk a definition gives", () => {
    expect(riskOf({ kind: "physical_action", risk: "none" })).toBe("none");
    expect(riskOf({ kind: "physical_action", risk: "low" })).toBe("low");
    expect(riskOf({ kind: "physical_action", risk: "high" })).toBe("high");
  });

  it("is high when a definition gives none, or gives something that is not a Risk", () => {
    expect(riskOf({ kind: "physical_action" })).toBe("high");
    expect(riskOf({ kind: "physical_action", risk: "medium" })).toBe("high");
    expect(riskOf({ kind: "physical_action", risk: 1 })).toBe("high");
    expect(riskOf(null)).toBe("high");
    expect(riskOf("low")).toBe("high");
  });

  it("takes the riskiest when more than one entry gives a capability, and high when none does", () => {
    expect(riskiest([])).toBe("high");
    expect(riskiest(["none"])).toBe("none");
    expect(riskiest(["none", "low"])).toBe("low");
    expect(riskiest(["low", "high", "none"])).toBe("high");
  });

  it("lets only a none or low action run without a person", () => {
    expect(actsWithoutAPerson("none")).toBe(true);
    expect(actsWithoutAPerson("low")).toBe(true);
    expect(actsWithoutAPerson("high")).toBe(false);
  });
});
