import { existsSync, readFileSync } from "node:fs";

import { evaluateTrigger, type CapabilityDeclaration } from "@dead-reckoning/application";
import { describe, expect, it } from "vitest";

type Step = { title: string; at: string; say?: string; heartbeat?: boolean; quiet?: boolean; sense?: { device: string; capability: string; summary?: string; image?: string } };
type Scene = {
  world: string; kind: string; bodies: Record<string, { name: string; kind: string; status: string; summary?: string; trigger?: unknown }[]>; steps: Step[];
  checks?: { mustOpenCase?: boolean; mustNotConcludeBefore?: string; mustMention?: { fromStep: string; anyOf: string[] }[] };
};

describe("the disagreement scene (Complete Channel decisions, Requirement 9.1)", () => {
  const scene = JSON.parse(readFileSync("apps/api/scripts/scenes/disagreement.json", "utf8")) as Scene;
  const world = JSON.parse(readFileSync(scene.world, "utf8")) as { mates: { name: string; device: string | null }[] };

  it("is a story in a World that has two Mates who can disagree, one with a camera that can gather the Settling_Evidence", () => {
    expect(existsSync(scene.world)).toBe(true);
    expect(scene.kind).toBe("story");
    expect(world.mates.map((mate) => mate.name)).toEqual(expect.arrayContaining(["Moulder", "Scullery", "Deep Focus"]));
    const camera = world.mates.find((mate) => mate.device !== null && scene.bodies[mate.device]?.some((capability) => capability.name === "rtsp.frame-observation" && capability.status === "available"));
    expect(camera?.name).toBe("Deep Focus");
  });

  it("asks the Mates to settle a disagreement, then seeds a later frame as the evidence that settles it", () => {
    expect(scene.steps[0]!.sense).toMatchObject({ device: "Deck cam", capability: "onvif.event-observation" });
    const ask = scene.steps.findIndex((step) => step.say?.includes("Settle it"));
    const evidence = scene.steps.findIndex((step) => step.sense?.summary?.includes("chair cover"));
    expect(ask).toBeGreaterThan(0);
    expect(evidence).toBeGreaterThan(ask);
    expect(scene.steps[evidence]!.sense!.summary).toContain("Nothing alive in view");
  });

  it("uses only seeded Observations, no pictures, in time order, and ends on a quiet Heartbeat", () => {
    expect(scene.steps.flatMap((step) => (step.sense?.image === undefined ? [] : [step.sense.image]))).toEqual([]);
    const times = scene.steps.map((step) => Date.parse(step.at));
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect(scene.steps.at(-1)).toMatchObject({ heartbeat: true, quiet: true });
  });

  it("wakes the Mate whose device reported each Observation: every seeded report is a trigger", () => {
    // A report with no trigger wakes nobody. A plain frame report once made the settling frame vanish into silence.
    for (const step of scene.steps.filter((candidate) => candidate.sense !== undefined)) {
      const sense = step.sense!;
      const decision = evaluateTrigger({ observationType: sense.capability, fact: { capability: sense.capability } }, scene.bodies[sense.device] as unknown as CapabilityDeclaration[]);
      expect(decision.fires, `${step.title} (${sense.capability})`).toBe(true);
    }
  });

  it("shows why: the cottage camera's plain frame report is not a trigger", () => {
    const cottage = JSON.parse(readFileSync("apps/api/scripts/scenes/cottage.json", "utf8")) as Scene;
    const decision = evaluateTrigger({ observationType: "rtsp.frame-observation", fact: { capability: "rtsp.frame-observation" } }, cottage.bodies["Deck cam"] as unknown as CapabilityDeclaration[]);
    expect(decision.fires).toBe(false);
  });

  it("fails the run when no case opens or the settling frame is never mentioned", () => {
    expect(scene.checks?.mustOpenCase).toBe(true);
    expect(scene.checks?.mustMention).toContainEqual(expect.objectContaining({ fromStep: "Deep Focus logs a second frame", anyOf: expect.arrayContaining(["chair cover"]) }));
    expect(scene.steps.map((step) => step.title)).toContain(scene.checks!.mustMention![0]!.fromStep);
    expect(scene.checks?.mustNotConcludeBefore).toBe("Deep Focus logs a second frame");
    expect(scene.checks?.mustMention).toContainEqual(expect.objectContaining({ fromStep: "The owner asks what it was", anyOf: expect.arrayContaining(["chair cover"]) }));
  });
});
