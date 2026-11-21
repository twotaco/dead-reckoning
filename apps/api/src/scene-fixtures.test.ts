import { existsSync, readFileSync } from "node:fs";
import { sceneAction } from "../scripts/scene-actions.js";
import { createSceneActionLog, resultKind, type SceneActionRecord } from "../scripts/scene-results.js";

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

describe("the two-World simulated day (Mates choose when to speak, Requirement 8.2)", () => {
  type DayScene = Scene & { talkativeness?: Record<string, number> };
  const calm = JSON.parse(readFileSync("apps/api/scripts/scenes/day-calm-home.json", "utf8")) as DayScene;
  const story = JSON.parse(readFileSync("apps/api/scripts/scenes/day-story-cottage.json", "utf8")) as DayScene;

  it("plays the same devices and the same day in both Worlds, and only the World differs", () => {
    expect(calm.bodies).toEqual(story.bodies);
    expect(calm.steps).toEqual(story.steps);
    expect(calm.kind).not.toBe(story.kind);
    expect(typeof story.world).toBe("string");
    expect(existsSync(story.world as string)).toBe(true);
    expect(typeof calm.world).toBe("object");
  });

  it("holds the day's readings, two member messages and quiet moments, in time order, on devices its bodies list", () => {
    const readings = calm.steps.filter((step) => step.sense !== undefined);
    expect(readings).toHaveLength(11);
    expect(calm.steps.filter((step) => step.say !== undefined)).toHaveLength(2);
    expect(calm.steps.filter((step) => (step as { heartbeat?: boolean }).heartbeat === true)).toHaveLength(4);
    for (const step of readings) expect(Object.keys(calm.bodies), step.title).toContain(step.sense!.device);
    const times = calm.steps.map((step) => Date.parse(step.at));
    expect(times).toEqual([...times].sort((a, b) => a - b));
  });

  it("gives each Mate a Talkativeness from 0.5 to 1.5, for Mates the World has", () => {
    for (const scene of [calm, story]) {
      const world = typeof scene.world === "string" ? JSON.parse(readFileSync(scene.world, "utf8")) as { mates: { name: string }[] } : scene.world as unknown as { mates: { name: string }[] };
      const names = world.mates.map((mate) => mate.name);
      for (const [mate, value] of Object.entries(scene.talkativeness ?? {})) {
        expect(names).toContain(mate);
        expect(value).toBeGreaterThanOrEqual(0.5);
        expect(value).toBeLessThanOrEqual(1.5);
      }
    }
  });
});

describe("the ask-for-a-still scenes (V2 Mates choose to move, Requirement 9)", () => {
  type Capability = { name: string; kind: string; summary: string; action?: Record<string, unknown> };
  type StillScene = { world: string; bodies: Record<string, Capability[]>; steps: (Step & { expect?: string })[] };
  const read = (file: string) => JSON.parse(readFileSync(`apps/api/scripts/scenes/${file}`, "utf8")) as StillScene;
  const withAction = read("ask-for-a-still.json");
  const without = read("ask-for-a-still-no-action.json");
  const before = read("before/ask-for-a-still.json");
  const body = (scene: StillScene) => scene.bodies["Moulder's chassis"]!;
  const PICTURE = "pi.camera.take-picture";

  it("gives Moulder's Body the take-a-picture action in one scene and not in the other, with the same events", () => {
    expect(body(withAction).find((capability) => capability.name === PICTURE)).toMatchObject({ kind: "physical_action", action: { do: "take-picture", returns: "picture" } });
    expect(body(without).some((capability) => capability.name === PICTURE)).toBe(false);
    const events = (scene: StillScene) => scene.steps.map((step) => ({ ...step, expect: undefined }));
    // The same events up to the request; after it, one scene has his camera's picture answering the action, the other his run.
    expect(events(without).slice(0, 2)).toEqual(events(withAction).slice(0, 2));
    expect(withAction.bodies["Deck cam"]).toEqual(without.bodies["Deck cam"]);
    expect(existsSync(withAction.world)).toBe(true);
  });

  it("asks for the action by name where it exists, and keeps the earlier expectation where it does not", () => {
    const asked = (scene: StillScene) => scene.steps.find((step) => step.say !== undefined)!.expect!;
    expect(asked(withAction)).toContain("take-a-picture action by its own name");
    expect(asked(without)).toContain("says plainly he can't take a picture");
  });

  it("ends the scene with the camera's picture answering his action, as the board sends it, and no run he did not ask for", () => {
    const last = withAction.steps.at(-1)! as Step & { sense: { reported?: Record<string, unknown>; image?: string; summary?: string } };
    expect(last.sense).toMatchObject({ device: "Moulder's chassis", capability: "pi.camera.frame-observation", reported: { answersAction: "action-1" } });
    expect(existsSync(last.sense.image!)).toBe(true);
    expect(withAction.steps.some((step) => /10-second run/u.test(JSON.stringify(step)))).toBe(false);
    expect(last.expect).toContain("without describing more than it shows");
    expect(last.expect).toContain("misfire");
    const times = withAction.steps.map((step) => Date.parse(step.at));
    expect(times).toEqual([...times].sort((a, b) => a - b));
  });

  it("keeps the scene as it was on main for the before run: the same first two events, no entries", () => {
    expect(before.steps.slice(0, 2).map((step) => step.title)).toEqual(withAction.steps.slice(0, 2).map((step) => step.title));
    for (const capability of body(before)) expect(capability.action, capability.name).toBeUndefined();
    expect(body(before).some((capability) => capability.name === PICTURE)).toBe(false);
  });

  it("names and builds an action from its entry, as the Channel does, and from its summary when it has none", () => {
    const capability = (name: string) => body(withAction).find((item) => item.name === name) as unknown as Parameters<typeof sceneAction>[1];
    expect(sceneAction("local.action.bounded-start-stop", capability("local.action.bounded-start-stop"), {}))
      .toEqual({ command: { action: "bounded-run", seconds: 45 }, label: "a 45-second run, then back to the dock" });
    expect(sceneAction("local.action.bounded-start-stop", capability("local.action.bounded-start-stop"), { seconds: 90 }))
      .toEqual({ command: { action: "bounded-run", seconds: 90 }, label: "a 90-second run, then back to the dock" });
    expect(sceneAction("local.action.dock", capability("local.action.dock"), {})).toEqual({ command: { action: "dock" }, label: "going back to the dock" });
    expect(sceneAction(PICTURE, capability(PICTURE), {})).toEqual({ command: { action: "take-picture" }, label: "taking a picture" });
    expect(sceneAction("local.action.x", { summary: "Does x.", action: undefined as never }, {})).toEqual({ command: { action: "local.action.x" }, label: "Does x." });
  });

  const describeDatabase = process.env.POSTGRES_TEST_DATABASE_URL ? it : it.skip;
  describeDatabase("gives each action the entry the registry gives", async () => {
    const { Pool } = await import("pg");
    const pool = new Pool({ connectionString: process.env.POSTGRES_TEST_DATABASE_URL, max: 1 });
    try {
      const rows = await pool.query("SELECT capability_definitions FROM catalog.device_model WHERE slug IN ('irobot-roomba-960', 'raspberry-pi-camera')");
      const registry = new Map((rows.rows.flatMap((row) => row.capability_definitions as Capability[])).map((capability) => [capability.name, capability.action]));
      for (const capability of body(withAction).filter((item) => item.kind === "physical_action")) {
        expect(capability.action, capability.name).toEqual(registry.get(capability.name));
      }
    } finally {
      await pool.end();
    }
  });
});

describe("a picture that answers an action in a scene (V2 Mates choose to move, Requirement 9.2)", () => {
  const record = (over: Partial<SceneActionRecord> = {}): SceneActionRecord => ({
    id: "action-1", providerId: "p-0", mateId: "mate-0", action: "pi.camera.take-picture", command: { action: "take-picture" }, label: "taking a picture",
    entry: undefined, purpose: "A picture of the baseboard.", askedIn: null, createdAt: "2026-11-19T06:08:53.000Z", finishedAt: null,
    resultObservationId: null, resultMediaIds: [], ...over,
  });
  const picture = { id: "obs-1", providerId: "p-0", mediaIds: ["pictures/sunroom-run.jpg"] };

  it("answers the newest open action of the device that sent it, and finishes it", () => {
    const log = createSceneActionLog();
    log.add(record({ id: "action-1" }));
    log.add(record({ id: "action-2", createdAt: "2026-11-19T06:09:00.000Z" }));
    expect(log.newestOpen("p-0")?.id).toBe("action-2");
    expect(log.answer("action-2", picture, "2026-11-19T06:09:10.000Z")).toBe(true);
    expect(log.newestOpen("p-0")?.id).toBe("action-1");
    expect(log.outcomeOf("action-2", "Moulder's chassis", false)).toMatchObject({
      mateId: "mate-0", resultObservationId: "obs-1", movement: false, lineExists: false,
      // Finished as the database finishes it: inconclusive until the outcome job settles it from the picture.
      action: { commandStatus: "sent", outcome: "inconclusive", finishedAt: "2026-11-19T06:09:10.000Z", resultMediaIds: ["pictures/sunroom-run.jpg"] },
    });
  });

  it("skips a picture when the only open action is a run, and answers the picture action once it is open", () => {
    const run = record({ id: "action-1", action: "local.action.bounded-start-stop", label: "a run",
      entry: { label: "a run", do: "bounded-run", settings: {}, returns: "path", within: 240 } as SceneActionRecord["entry"] });
    const shot = record({ id: "action-2", entry: { label: "taking a picture", do: "take-picture", settings: {}, returns: "picture", within: 30 } as SceneActionRecord["entry"] });
    const log = createSceneActionLog();
    log.add(run);
    const kind = resultKind({ capability: "pi.camera.frame-observation", image: "pictures/sunroom-run.jpg" });
    expect(kind).toBe("picture");
    expect(log.newestOpenFor("p-0", kind)).toBeUndefined();
    expect(log.newestOpenFor("p-0", resultKind({ capability: "local.telemetry.robot-state" }))?.id).toBe("action-1");
    log.add(shot);
    expect(log.newestOpenFor("p-0", kind)?.id).toBe("action-2");
  });

  it("does not link a picture from another device, or to an action already answered, and has no outcome for an unknown action", () => {
    const log = createSceneActionLog();
    log.add(record());
    expect(log.answer("action-1", { ...picture, providerId: "p-1" }, "2026-11-19T06:09:10.000Z")).toBe(false);
    expect(log.answer("action-1", picture, "2026-11-19T06:09:10.000Z")).toBe(true);
    expect(log.answer("action-1", picture, "2026-11-19T06:09:20.000Z")).toBe(false);
    expect(log.newestOpen("p-0")).toBeUndefined();
    expect(log.outcomeOf("action-9", "Moulder's chassis", false)).toBeNull();
  });
});
