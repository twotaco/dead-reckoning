import type { ConverseCommand } from "@aws-sdk/client-bedrock-runtime";
import { describe, expect, it } from "vitest";

import { BRIEF_WORDS, briefWords, capabilityBriefs, LEARNING_FACTS, type BodyCapability, type BodyNow } from "./capability-brief.js";
import {
  BedrockChannelModel, mateSystem, mateTurnSchema, THINK_SYSTEM, thinkSchema, thoughtMayLearn, validateMateTurn, validateThought,
  type Ability, type MateTurnInput, type ThoughtInput,
} from "./channel.js";

/** A Mate learns its own Body, group 3: Explore, Learning_Uses, senses it may learn about, and learning in a Thought (Requirement 4). */

const NOW = Date.parse("2026-11-24T10:00:00Z");
const live: BodyNow = { actsOnItsOwn: true, busy: false, speech: null, uses: [], now: NOW };
const look: BodyCapability = {
  name: "any.camera.look", kind: "physical_action", status: "unverified", summary: "Turn to look.", risk: "low",
  action: { label: "looking at a view", does: "Turns to look, then turns back.", do: "camera-look", settings: {}, returns: "picture", useInterval: 90 },
};
const frames: BodyCapability = { name: "any.camera.frame-observation", kind: "read", status: "available", summary: "A still." };
const action = (over: Partial<BodyCapability> = {}, now: BodyNow = live) => capabilityBriefs([{ ...look, ...over }], now).actions[0]!;

describe("Unexplored in the Capability_Brief (Requirement 4.1)", () => {
  it("marks a none or low action it may use for itself, In use, that it has learned nothing about, whatever its status", () => {
    for (const status of ["unverified", "available", "unavailable"] as const) {
      expect(action({ status }), status).toMatchObject({ unexplored: true, forItself: true });
    }
    expect(action({ risk: "none" })).toMatchObject({ unexplored: true });
    // Marked in a World that does not act on its own too: it is still something the Mate has not learned.
    expect(action({}, { ...live, actsOnItsOwn: false })).toMatchObject({ unexplored: true });
  });

  it("does not mark one it has learned something about, a high one, one that is Off, gives nothing back, moves the Body, or is the owner's", () => {
    expect(action({ bodyFacts: 1 })).not.toHaveProperty("unexplored");
    expect(action({ risk: "high" })).not.toHaveProperty("unexplored");
    expect(action({ risk: undefined })).not.toHaveProperty("unexplored");
    expect(action({ ownerEnabled: false })).not.toHaveProperty("unexplored");
    expect(action({ action: { ...look.action!, returns: "nothing" } })).not.toHaveProperty("unexplored");
    expect(action({ travels: true })).not.toHaveProperty("unexplored");
    expect(capabilityBriefs([{ ...look, action: { ...look.action!, mate: false } }], live).others[0]).not.toHaveProperty("unexplored");
  });

  it("leaves out the use interval for a Learning_Use, below LEARNING_FACTS facts, and keeps it from there (4.4)", () => {
    const used = { ...live, uses: [{ capability: look.name, at: new Date(NOW - 30_000).toISOString() }] };
    expect(LEARNING_FACTS).toBe(3);
    for (const bodyFacts of [undefined, 1, 2]) expect(action({ status: "available", bodyFacts }, used).limits, String(bodyFacts)).toEqual([]);
    expect(action({ status: "available", bodyFacts: 3 }, used).limits).toEqual(["You used it 30 seconds ago; you can again in 60 seconds."]);
    // A high action is never a Learning_Use: its interval holds however little the Mate has learned (review fix).
    expect(action({ status: "available", risk: "high", bodyFacts: 2 }, used).limits).toEqual(["You used it 30 seconds ago; you can again in 60 seconds."]);
  });
});

describe("a sense carries its id (task 3.5)", () => {
  it("gives each sense brief its capability id, outside the brief's words", () => {
    const sense = capabilityBriefs([frames], live).senses[0]!;
    expect(sense.id).toBe(frames.name);
    expect(briefWords(sense)).toBe(briefWords({ ...sense, id: undefined }));
    // A sense whose words fill the budget is cut the same with its id as without.
    const wordy = { ...frames, summary: `${"word ".repeat(70).trim()}. More.` };
    expect(capabilityBriefs([wordy], live).senses[0]!.what).toBe(`${"word ".repeat(70).trim()}.`);
    expect(briefWords(capabilityBriefs([{ ...wordy, summary: "A still. More." }], live).senses[0]!)).toBeLessThanOrEqual(BRIEF_WORDS);
  });

  it("lets a turn learn about a sense, and never propose one", () => {
    const body = capabilityBriefs([frames, { ...look, status: "available" }], live);
    const input = {
      mate: { id: "m", name: "Pip", senses: body.senses, actions: body.actions, beliefs: [], goals: [], feelings: [], memories: [] },
      crew: [], recent: [], situation: "", facts: [], actsOnItsOwn: true,
      sensed: { id: "obs-1", source: "Porch camera", at: "09:01", summary: "A picture." },
    } as unknown as MateTurnInput;
    const schema = mateTurnSchema(input) as { properties: { propose: { properties: { action: { enum: string[] } } }; learned: { items: { properties: { capability: { enum: string[] } } } } } };
    expect(schema.properties.propose.properties.action.enum).toEqual(["", look.name]);
    expect(schema.properties.learned.items.properties.capability.enum).toEqual([look.name, frames.name]);
    const turn = validateMateTurn({ say: "", addressMateIds: [], showImage: false, picture: "", propose: { action: "", settings: [] },
      learned: [{ capability: frames.name, fact: "My pictures are dark before six.", cites: ["obs-1"] }] }, input);
    expect(turn.learned).toEqual([{ capability: frames.name, fact: "My pictures are dark before six.", cites: ["obs-1"] }]);
  });
});

describe("learning in a Thought (task 3.6)", () => {
  const body = capabilityBriefs([frames, { ...look, status: "available" }], live);
  const mate = {
    id: "m", name: "Pip", identitySummary: "", body: "Porch camera", senses: body.senses, actions: body.actions, beliefs: [], goals: [], feelings: [], memories: [],
    bodyKnowledge: [{ id: "fact-1", capability: look.name, fact: "Left is negative pan.", ago: "2 hours ago" }],
  } as unknown as ThoughtInput["mate"];
  const sensed: ThoughtInput = {
    world: { name: "W", description: "" }, scenario: "", situation: "", facts: [], mate, crew: [], recent: [], lastSaid: null,
    perception: { id: "obs-1", kind: "sensed", at: "09:01", source: "Porch camera", summary: "A picture." },
  };
  const told: ThoughtInput = { ...sensed, perception: { id: "line-1", kind: "told", at: "09:01", source: "Owner", summary: "Look left." } };
  const raw = (learned: unknown) => ({ text: "Left again.", urge: "nothing", importance: 2, reason: "Nothing to say.", cites: [], learned });

  it("offers learned only with something its own Body sensed to cite: the perception when sensed, and unreported readings", () => {
    const offered = (input: ThoughtInput) => (thinkSchema(input) as { properties: { learned?: { items: { properties: { cites: { items?: { enum: string[] } } } } } } }).properties.learned;
    expect(offered(sensed)?.items.properties.cites.items?.enum).toEqual(["obs-1"]);
    expect(offered(told)).toBeUndefined();
    expect(thoughtMayLearn(told)).toBe(false);
    const withUnreported = { ...told, unreported: [{ id: "obs-2", source: "Porch camera", at: "09:00", summary: "A picture." }] };
    expect(offered(withUnreported)?.items.properties.cites.items?.enum).toEqual(["obs-2"]);
    // A result, a card or a pointer is never cited, so a refusal it is told cannot be learned from again.
    expect(offered({ ...sensed, perception: { ...sensed.perception, kind: "result" } })).toBeUndefined();
  });

  it("keeps what it learned with the Thought, under the same rules as a turn's", () => {
    const rescues: string[] = [];
    const thought = validateThought(raw([
      { capability: look.name, fact: "Negative pan turns left.", cites: ["obs-1"], replaces: "fact-1" },
      { capability: "someone.elses", fact: "No.", cites: ["obs-1"] },
    ]), sensed, (what) => rescues.push(what));
    expect(thought?.learned).toEqual([{ capability: look.name, fact: "Negative pan turns left.", cites: ["obs-1"], replaces: "fact-1" }]);
    expect(rescues).toContain("learned about someone.elses, which is not one of its own actions or senses, so it was dropped");
    expect(validateThought(raw([{ capability: look.name, fact: "Left.", cites: ["line-1"] }]), told)).not.toHaveProperty("learned");
    expect(validateThought(raw(undefined), sensed)).not.toHaveProperty("learned");
  });

  it("gives the Thought room for what it learned when it is offered", async () => {
    const commands: ConverseCommand[] = [];
    const client = { send: async (command: ConverseCommand) => {
      commands.push(command);
      return { output: { message: { content: [{ text: JSON.stringify(raw([])) }] } } };
    } };
    const model = new BedrockChannelModel({ region: "us-east-1", mateModelId: "mate-model", directorModelId: "director-model", client });
    await model.think(sensed);
    await model.think(told);
    expect(commands.map((command) => command.input.inferenceConfig?.maxTokens)).toEqual([1_000, 600]);
  });
});

describe("the instructions (Requirements 3.5, 4.2; task 3.7)", () => {
  const knowledge = "bodyKnowledge is what you learned by using your own Body, each from something you sensed. It outranks your memories, beliefs and how your character pictures itself; only your Body as given now outranks it.";
  const actions: Ability[] = [{ what: "Turns.", working: true, id: "any.camera.look" }];

  it("gives the Thought the same Body_Knowledge sentence as the line", () => {
    expect(mateSystem({ senses: [], actions })).toContain(knowledge);
    expect(THINK_SYSTEM).toContain(knowledge);
  });

  it("tells the line how to explore, and the Thought that using an action now is something it adds", () => {
    expect(mateSystem({ senses: [], actions })).toContain("An action marked unexplored is one you have not learned yet: when nothing more pressing is going on, use it for yourself several times with different settings, to learn what it does, which way is which, where its limits are and what you can see or change with it, and record what you learned in learned.");
    expect(mateSystem({ senses: [], actions: [{ what: "Speaks.", working: true, sayAloud: true }] })).not.toContain("unexplored");
    expect(THINK_SYSTEM).toContain("when you mean to use one now (such as exploring one marked unexplored, or trying it again after what it just gave back), pick at least new. A use for itself needs no line.");
  });
});
