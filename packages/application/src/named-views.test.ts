import type { ConverseCommand } from "@aws-sdk/client-bedrock-runtime";
import { NO_VIEWS_NOTE } from "@dead-reckoning/domain";
import { describe, expect, it } from "vitest";

import {
  BedrockChannelModel, mateSystem, mateTurnSchema, THINK_SYSTEM, thinkSchema, thoughtMayLearn, validateMateTurn, validateThought,
  type Ability, type MateTurnInput, type ThoughtInput,
} from "./channel.js";

/** A Mate learns its own Body, group 4: a Mate names its own views (Requirement 5). */

const look: Ability = {
  what: "Turns to a view.", working: true, id: "any.camera.look", use: "propose", forItself: true, returns: "picture",
  settings: { view: { type: "view", label: "View", choices: [], note: NO_VIEWS_NOTE } }, limits: [],
};
const picture: Ability = { what: "Takes a picture.", working: true, id: "any.camera.take-picture", use: "propose", forItself: true, returns: "picture", settings: {}, limits: [] };
const at = (pan: number, tilt: number) => JSON.stringify({ position: { pan, tilt }, answersAction: "a-1" });

const base: MateTurnInput = {
  mate: {
    id: "mate-1", name: "Pip", identitySummary: "A small camera.", body: "Porch camera", senses: [], actions: [look, picture],
    beliefs: [], goals: [], feelings: [], memories: [],
  } as unknown as MateTurnInput["mate"],
  crew: [], recent: [{ id: "line-1", speaker: "Owner", kind: "member", text: "Look.", at: "09:00" }], situation: "", facts: [], actsOnItsOwn: true,
  sensed: { id: "obs-1", source: "Porch camera", at: "09:01", summary: "A picture.", reported: at(-0.4, 0.2) },
  unreported: [
    { id: "obs-2", source: "Porch camera", at: "09:00", summary: "A picture.", reported: at(1, -1) },
    { id: "obs-3", source: "Porch camera", at: "09:00", summary: "A picture.", reported: JSON.stringify({ answersAction: "a-2" }) },
  ],
} as unknown as MateTurnInput;
const noView = { ...base, mate: { ...base.mate, actions: [picture] } } as MateTurnInput;

const turn = (raw: Record<string, unknown>, input: MateTurnInput = base) => {
  const rescues: string[] = [];
  return { turn: validateMateTurn({ say: "", addressMateIds: [], showImage: false, picture: "", propose: { action: "", settings: [] }, ...raw }, input, (what) => rescues.push(what)), rescues };
};
type Offered = { properties: { saveView?: { required: string[]; properties: { picture: { enum: string[] } } } } };

describe("a view a Mate names, in its turn (Requirements 5.1, 5.3)", () => {
  it("keeps a name and a still of its own Body that says where it pointed, and applies nothing else to it", () => {
    const { turn: kept, rescues } = turn({ saveView: { name: "  The hill  ", picture: "obs-1" } });
    expect(kept.saveView).toEqual({ name: "The hill", picture: "obs-1" });
    expect(kept.propose).toBeNull();
    expect(rescues).toEqual([]);
    expect(turn({ saveView: { name: "The woods", picture: "obs-2" } }).turn.saveView).toEqual({ name: "The woods", picture: "obs-2" });
  });

  it("keeps a name over 40 characters as given, so the database refuses it and tells the Mate why", () => {
    expect(turn({ saveView: { name: "x".repeat(60), picture: "obs-1" } }).turn.saveView?.name).toHaveLength(60);
  });

  it("drops a view named from a picture without a position, a line, or anything it was not given, and one with no name", () => {
    for (const named of ["obs-3", "line-1", "obs-9"]) {
      const { turn: kept, rescues } = turn({ saveView: { name: "The hill", picture: named } });
      expect(kept).not.toHaveProperty("saveView");
      expect(rescues).toContain("saveView named a picture it was not given from its own Body with a position, so no view was named");
    }
    const nameless = turn({ saveView: { name: " ", picture: "obs-1" } });
    expect(nameless.turn).not.toHaveProperty("saveView");
    expect(nameless.rescues).toContain("saveView gave no name, so no view was named");
    // An empty saveView is no view, and no rescue.
    expect(turn({ saveView: { name: "", picture: "" } })).toEqual({ turn: turn({}).turn, rescues: [] });
  });

  it("fails closed on an output cut short or a position out of range", () => {
    const cut = { ...base, sensed: { ...base.sensed!, reported: `${at(0.1, 0.1).slice(0, 20)}…` }, unreported: [
      { id: "obs-2", source: "Porch camera", at: "09:00", summary: "A picture.", reported: at(1.5, 0) },
    ] } as MateTurnInput;
    expect(turn({ saveView: { name: "The hill", picture: "obs-1" } }, cut).turn).not.toHaveProperty("saveView");
    expect(turn({ saveView: { name: "The hill", picture: "obs-2" } }, cut).turn).not.toHaveProperty("saveView");
    expect((mateTurnSchema(cut) as Offered).properties.saveView).toBeUndefined();
  });

  it("drops a view from a Mate whose Body has no action that looks at one", () => {
    const { turn: kept, rescues } = turn({ saveView: { name: "The hill", picture: "obs-1" } }, noView);
    expect(kept).not.toHaveProperty("saveView");
    expect(rescues).toContain("saveView named a view, but its Body has no action that looks at one");
  });

  it("offers saveView only with an action that looks at a view and a still with a position, naming only those stills", () => {
    const offered = (mateTurnSchema(base) as Offered).properties.saveView;
    expect(offered?.required).toEqual(["name", "picture"]);
    expect(offered?.properties.picture.enum).toEqual(["", "obs-1", "obs-2"]);
    expect((mateTurnSchema(noView) as Offered).properties.saveView).toBeUndefined();
    expect((mateTurnSchema({ ...base, sensed: undefined, unreported: undefined } as unknown as MateTurnInput) as Offered).properties.saveView).toBeUndefined();
  });
});

describe("a view a Mate names in its Thought (Requirement 5.1)", () => {
  const sensed: ThoughtInput = {
    world: { name: "W", description: "" }, scenario: "", situation: "", facts: [], mate: base.mate, crew: [], recent: [], lastSaid: null,
    perception: { id: "obs-1", kind: "sensed", at: "09:01", source: "Porch camera", summary: "A picture.", reported: at(0.5, 0) },
  };
  const told: ThoughtInput = { ...sensed, perception: { id: "line-1", kind: "told", at: "09:01", source: "Owner", summary: "Look left.", reported: at(0.5, 0) } };
  const raw = (saveView: unknown) => ({ text: "The hill again.", urge: "nothing", importance: 2, reason: "Nothing to say.", cites: [], saveView });

  it("is offered only for the Perception its own Body sensed, with a position, and kept by the same rules", () => {
    expect((thinkSchema(sensed) as Offered).properties.saveView?.properties.picture.enum).toEqual(["", "obs-1"]);
    expect((thinkSchema(told) as Offered).properties.saveView).toBeUndefined();
    expect(validateThought(raw({ name: "The hill", picture: "obs-1" }), sensed)?.saveView).toEqual({ name: "The hill", picture: "obs-1" });
    expect(validateThought(raw({ name: "The hill", picture: "line-1" }), told)).not.toHaveProperty("saveView");
    expect(validateThought(raw(undefined), sensed)).not.toHaveProperty("saveView");
    expect(validateThought(raw({ name: "The hill", picture: "obs-1" }), { ...sensed, mate: noView.mate })).not.toHaveProperty("saveView");
  });

  it("gives the Thought room when only saveView is offered", async () => {
    const quiet = { ...sensed, mate: { ...base.mate, actions: [{ ...look, id: undefined }] } } as unknown as ThoughtInput;
    expect(thoughtMayLearn(quiet)).toBe(true);
    const commands: ConverseCommand[] = [];
    const client = { send: async (command: ConverseCommand) => {
      commands.push(command);
      return { output: { message: { content: [{ text: JSON.stringify(raw(undefined)) }] } } };
    } };
    await new BedrockChannelModel({ region: "us-east-1", mateModelId: "m", directorModelId: "d", client }).think(quiet);
    expect(commands[0]!.input.inferenceConfig?.maxTokens).toBe(1_000);
  });
});

describe("the instructions (Requirement 5)", () => {
  const sentence = "When saveView is offered, you may name a place you can look at: give a short name and the id of a picture of yours that says where you pointed. The name becomes one of the views your look offers from your next turn.";

  it("tell a Mate whose look takes a view, and the Thought, how to name a view; and no other Mate", () => {
    expect(mateSystem(base.mate)).toContain(sentence);
    expect(THINK_SYSTEM).toContain(sentence);
    expect(mateSystem(noView.mate)).not.toContain("saveView");
  });

  it("tell a Mate with no views yet that it can name one, not that only the owner saves them", () => {
    expect(NO_VIEWS_NOTE).toBe("no views saved yet; the owner saves them on the device's page, and you can name one from a picture of yours that says where you pointed");
  });
});
