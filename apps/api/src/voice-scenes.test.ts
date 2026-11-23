/**
 * A board's voice and sense of motion (task 6.1): the two scenes' device reports played offline, with no model, through
 * the Channel worker's own observation job, as the scene eval plays them. The model-graded run of the same scenes is the
 * owner's (task 7.6).
 */
import { readFileSync } from "node:fs";

import type { ChannelCapability, ChannelModel } from "@dead-reckoning/application";
import type { ChannelObservation, ClaimedWork, PerceivePayload, TenantRepositories, TenantTransactionRunner } from "@dead-reckoning/postgres";
import { describe, expect, it } from "vitest";

import { channelWorkHandlers } from "./channel-work.js";

type Step = { title: string; at: string; say?: string; sense?: { device: string; capability: string; summary?: string; reported?: Record<string, unknown> } };
type Scene = { world: { mates: { name: string; device: string | null }[] }; bodies: Record<string, ChannelCapability[]>; steps: Step[] };

const read = (name: string) => JSON.parse(readFileSync(`apps/api/scripts/scenes/${name}.json`, "utf8")) as Scene;

/** Plays a scene's device reports through the observation job, and returns each Perception queued for each report. */
async function play(scene: Scene): Promise<{ step: Step; perceptions: PerceivePayload[] }[]> {
  const mates = scene.world.mates.map((mate, index) => ({ id: `mate-${index}`, name: mate.name, device: mate.device }));
  const providerOf = (device: string) => `device-${Object.keys(scene.bodies).indexOf(device)}`;
  const observations = new Map<string, ChannelObservation>();
  let queued: PerceivePayload[] = [];
  const repositories = {
    channel: {
      observation: async (_env: string, id: string) => observations.get(id) ?? null,
      routing: async (_env: string, providerId: string) => {
        const alias = Object.keys(scene.bodies).find((device) => providerOf(device) === providerId)!;
        return { providerAlias: alias, mateId: mates.find((mate) => mate.device === alias)?.id ?? null, capabilities: scene.bodies[alias]!, triggerSettings: {} };
      },
      crew: async () => mates.map((mate) => ({ id: mate.id, name: mate.name })),
    },
    // The Body's speaker works and nothing limits it, so a Heard_Line reminds the Mate it can answer aloud.
    voice: { mateSpeechState: async () => ({ present: true, speakEnabled: true, speakWorking: true, quietNow: false, listening: "button" }) },
    pendingWork: {
      enqueue: async (input: { kind: string; payload?: Record<string, unknown> }) => {
        if (input.kind === "perceive") queued.push(input.payload as unknown as PerceivePayload);
        return "job";
      },
    },
  } as unknown as TenantRepositories;
  const runner = { run: async (_context: unknown, work: (r: TenantRepositories) => Promise<unknown>) => work(repositories) } as unknown as TenantTransactionRunner;
  const handlers = channelWorkHandlers({ runner, model: {} as ChannelModel, now: () => Date.parse(scene.steps.at(-1)!.at) });
  const played = [];
  for (const [index, step] of scene.steps.entries()) {
    if (step.sense === undefined) continue;
    const id = `observation-${index}`;
    observations.set(id, {
      id, providerId: providerOf(step.sense.device), providerAlias: step.sense.device, observationType: step.sense.capability,
      fact: { capability: step.sense.capability, summary: step.sense.summary, ...step.sense.reported }, at: step.at, mediaIds: [],
    } as unknown as ChannelObservation);
    queued = [];
    const job = { id: "job", organizationId: "o", environmentId: "w", kind: "observation", payload: { observationId: id }, attempts: 1, agentPrincipalId: "a" } as ClaimedWork;
    await handlers.observation!(job, () => ({}) as never);
    played.push({ step, perceptions: queued });
  }
  return played;
}

describe("the hears-the-owner scene, played offline", () => {
  it("gives each Heard_Line only to the Mate whose Body heard it, as a person near it speaking to it, labelled as the speech service's", async () => {
    const scene = read("hears-the-owner");
    const played = await play(scene);
    expect(played).toHaveLength(2);
    for (const { perceptions } of played) {
      expect(perceptions).toHaveLength(1);
      const [perception] = perceptions;
      expect(perception!.receiverMateIds).toEqual(["mate-0"]); // Pip, never Fern
      // A Mate knows its Body replaced the Heard_Line's words (Requirement 5.1): a person near it spoke to it, never a log.
      expect(perception!.perception).toMatchObject({ kind: "told", from: "reading", source: "a person near you" });
      expect(perception!.perception.summary).toMatch(/^A person near your Body spoke to you\. As the speech service made it out, they said \(it may be wrong\): ".+" You can answer aloud\.$/u);
      expect(perception!.perception.summary).not.toMatch(/\b(heard|log|record|recording|overheard)\b/iu);
      expect(perception!.perception.reported).toContain("speech-service");
    }
  });
});

describe("the knocked-and-carried scene, played offline", () => {
  it("gives each Motion_Event only to its own Mate, as a reading of what was measured, with no cause", async () => {
    const scene = read("knocked-and-carried");
    const played = await play(scene);
    expect(played.map(({ step }) => step.sense!.capability)).toEqual(["i2c.event.knocked", "i2c.event.carried"]);
    for (const { perceptions } of played) {
      expect(perceptions).toHaveLength(1);
      expect(perceptions[0]!.receiverMateIds).toEqual(["mate-0"]);
      expect(perceptions[0]!.perception).toMatchObject({ kind: "sensed", from: "reading", source: "Kitchen robot" });
      expect(JSON.parse(perceptions[0]!.perception.reported!)).toEqual(expect.objectContaining({ peakG: expect.any(Number), ms: expect.any(Number) }));
      expect(perceptions[0]!.perception.summary).not.toMatch(/\b(someone|person|cat|dog|by)\b/iu);
    }
  });

  it("names in each body only capabilities the registry entries give, and puts its steps in time order", () => {
    for (const name of ["hears-the-owner", "knocked-and-carried", "mates-name-each-other", "looks-for-itself"]) {
      const scene = read(name);
      const times = scene.steps.map((step) => Date.parse(step.at));
      expect(times).toEqual([...times].sort((a, b) => a - b));
      for (const step of scene.steps) {
        if (step.sense !== undefined) expect(scene.bodies[step.sense.device]!.map((capability) => capability.name)).toContain(step.sense.capability);
      }
    }
  });
});

describe("A Mate knows its Body's scenes (task 6.2)", () => {
  it("plays looks-for-itself in a live World, with an action that gives a picture back and a picture that answers it", () => {
    const scene = JSON.parse(readFileSync("apps/api/scripts/scenes/looks-for-itself.json", "utf8")) as {
      world: { director: { actsOnItsOwn?: boolean } }; bodies: Record<string, ChannelCapability[]>; steps: Step[];
    };
    expect(scene.world.director.actsOnItsOwn).toBe(true);
    const look = Object.values(scene.bodies).flat().find((capability) => capability.kind === "physical_action")!;
    expect(look.action).toMatchObject({ returns: "picture", useInterval: 60 });
    expect(scene.steps.some((step) => step.sense?.reported?.answersAction !== undefined)).toBe(true);
  });

  it("plays mates-name-each-other with no cap and a Judge question about ending on its own", () => {
    const scene = JSON.parse(readFileSync("apps/api/scripts/scenes/mates-name-each-other.json", "utf8")) as { ask: { name: string }[]; world: { mates: unknown[] } };
    expect(scene.ask.map((question) => question.name)).toEqual(["ends_on_its_own"]);
    expect(scene.world.mates).toHaveLength(2);
  });
});
