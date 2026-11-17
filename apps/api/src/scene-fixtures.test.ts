import { existsSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

type Step = { title: string; at: string; say?: string; sense?: { device: string; capability: string; image?: string; fact?: { measured?: unknown } } };
type Scene = { world: string; kind: string; bodies: Record<string, { name: string; kind: string }[]>; steps: Step[] };

describe("the moving-search scene (Mates choose to move, Requirement 8.1)", () => {
  const scene = JSON.parse(readFileSync("apps/api/scripts/scenes/moving-search.json", "utf8")) as Scene;

  it("gives a Mate a Body that can move, and answers each of its moves with a seeded Look_Again", () => {
    expect(existsSync(scene.world)).toBe(true);
    const mover = scene.bodies["Moulder's chassis"]!;
    expect(mover.some((capability) => capability.name === "local.action.bounded-movement-sequence" && capability.kind === "physical_action")).toBe(true);
    expect(scene.steps[0]!.say).toContain("Moulder");
    const looks = scene.steps.slice(1);
    expect(looks.length).toBeGreaterThan(1);
    for (const step of looks) {
      expect(step.sense).toMatchObject({ device: "Moulder's chassis", capability: "local.telemetry.look-again" });
      expect(step.sense!.fact?.measured, step.title).toBeDefined();
    }
  });

  it("uses the still the rhino run left in the evidence folder, and no other picture", () => {
    const pictures = scene.steps.flatMap((step) => (step.sense?.image === undefined ? [] : [step.sense.image]));
    expect(pictures).toEqual(["docs/kiroween-2026/evidence/2026-11-13-moulder-finds-rhino/01-rhino-stool-found.jpg"]);
    expect(existsSync(pictures[0]!)).toBe(true);
  });

  it("puts its steps in time order", () => {
    const times = scene.steps.map((step) => Date.parse(step.at));
    expect(times).toEqual([...times].sort((a, b) => a - b));
  });
});
