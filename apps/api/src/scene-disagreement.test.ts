import { existsSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

type Step = { title: string; at: string; say?: string; heartbeat?: boolean; quiet?: boolean; sense?: { device: string; capability: string; summary?: string; image?: string } };
type Scene = { world: string; kind: string; bodies: Record<string, { name: string; kind: string; status: string }[]>; steps: Step[] };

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
    const evidence = scene.steps.findIndex((step) => step.sense?.capability === "rtsp.frame-observation");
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
});
