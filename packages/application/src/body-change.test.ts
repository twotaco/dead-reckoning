import { describe, expect, it } from "vitest";

import { BODY_CHANGES_TOLD, bodyChangesOf, bodyChangeText, netBodyChanges, type BodyChange } from "./body-change.js";

// A Mate learns its own Body, group 5: Body changes reach the Mate (Requirement 6).
describe("the words a Body_Change gives its Mate (6.1)", () => {
  const action = "taking a picture";
  const sense = "A still picture from the camera's stream.";

  it("says which capability changed and how, for an action's label and a sense's summary alike", () => {
    expect(bodyChangeText([{ capability: "a", change: "works", label: action }])).toBe("Your Body changed. Taking a picture works now.");
    expect(bodyChangeText([{ capability: "b", change: "off", label: sense }])).toBe("Your Body changed. A still picture from the camera's stream is off now.");
    const each = (change: BodyChange["change"], reason?: string) =>
      bodyChangeText([{ capability: "a", change, label: action, ...(reason === undefined ? {} : { reason }) }]).replace("Your Body changed. ", "");
    expect(each("works")).toBe("Taking a picture works now.");
    expect(each("stopped", "No picture came back.")).toBe("Taking a picture stopped working: No picture came back.");
    expect(each("stopped")).toBe("Taking a picture stopped working.");
    expect(each("untried")).toBe("Taking a picture has not been tried yet.");
    expect(each("on")).toBe("Taking a picture is on now.");
    expect(each("off")).toBe("Taking a picture is off now.");
    expect(each("added")).toBe("Taking a picture is new: your Body has it now.");
    expect(each("removed")).toBe("Taking a picture is gone: your Body no longer has it.");
  });

  it("names a capability by the first sentence of a summary that says more", () => {
    expect(bodyChangeText([{ capability: "a", change: "stopped", reason: "Asleep.",
      label: "Remote unlock without a password, through the lock's cloud API. Works only while the lock is awake." }]))
      .toBe("Your Body changed. Remote unlock without a password, through the lock's cloud API stopped working: Asleep.");
    expect(bodyChangeText([{ capability: "a", change: "works", label: "a 0.5-second nudge" }])).toBe("Your Body changed. A 0.5-second nudge works now.");
  });

  it("never says who made the change", () => {
    const all = (["works", "stopped", "untried", "on", "off", "added", "removed"] as const)
      .map((change) => bodyChangeText([{ capability: "a", change, label: action, reason: "it timed out" }])).join(" ");
    expect(all).not.toMatch(/\b(owner|member|someone|you turned|turned (it )?(on|off)|by )/iu);
  });

  it("names at most BODY_CHANGES_TOLD changes and counts the rest", () => {
    const many = Array.from({ length: BODY_CHANGES_TOLD + 3 }, (_, n) => ({ capability: `c${n}`, change: "added" as const, label: `part ${n}` }));
    const text = bodyChangeText(many);
    expect(text).toContain(`Part ${BODY_CHANGES_TOLD - 1} is new`);
    expect(text).not.toContain(`Part ${BODY_CHANGES_TOLD} is new`);
    expect(text.endsWith("3 more of your Body changed too.")).toBe(true);
  });

  it("keeps a long reason short", () => {
    const text = bodyChangeText([{ capability: "a", change: "stopped", label: action, reason: "x".repeat(500) }]);
    expect(text.length).toBeLessThan(260);
  });
});

describe("the changes one job holds", () => {
  it("reads a job's payload, leaving out what it cannot read", () => {
    expect(bodyChangesOf({ providerId: "p", changes: [
      { capability: "a", change: "stopped", reason: " timed out " },
      { capability: "b", change: "works", reason: "ignored" },
      { capability: "c", change: "exploded" },
      { change: "on" },
      "nonsense",
    ] })).toEqual({ providerId: "p", changes: [{ capability: "a", change: "stopped", reason: "timed out" }, { capability: "b", change: "works" }] });
    expect(bodyChangesOf({ changes: [] })).toBeNull();
    expect(bodyChangesOf(null)).toBeNull();
    expect(bodyChangesOf({ providerId: "p" })).toEqual({ providerId: "p", changes: [] });
  });

  it("keeps the last change of each part of a capability, and only gone when it went", () => {
    expect(netBodyChanges([
      { capability: "a", change: "off" },
      { capability: "b", change: "works" },
      { capability: "a", change: "stopped", reason: "r" },
      { capability: "a", change: "on" },
      { capability: "b", change: "removed" },
      { capability: "c", change: "added" },
      { capability: "c", change: "works" },
    ])).toEqual([
      { capability: "a", change: "stopped", reason: "r" },
      { capability: "a", change: "on" },
      { capability: "b", change: "removed" },
      { capability: "c", change: "added" },
      { capability: "c", change: "works" },
    ]);
  });
});
