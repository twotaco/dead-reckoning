import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { BOUNDED_MOVEMENT_CAPABILITY } from "@dead-reckoning/domain";

import {
  BedrockChannelModel,
  validateDirectorChoice,
  validateMateTurn,
  type CrewMember,
  type DirectorInput,
  type MateTurnInput,
} from "./channel.js";

const move = { what: "Move in short bounded steps", working: true, id: BOUNDED_MOVEMENT_CAPABILITY };
const sequence = { steps: [{ kind: "turn", direction: "left", headingChange: { value: 47, unit: "degrees" }, speed: { value: 50, unit: "mm/s" } }] };

const moulder: CrewMember = { id: "moulder", name: "Moulder", identitySummary: "Suspicious.", body: "Roomba", senses: [], actions: [move] };
const deepFocus: CrewMember = {
  id: "deep-focus", name: "Deep Focus", identitySummary: "Terse.", body: "Deck cam",
  senses: [{ what: "Pictures of the deck", working: true, takesPictures: true }], actions: [],
};
const scullery: CrewMember = { id: "scullery", name: "Scullery", identitySummary: "Fussy.", body: null, senses: [], actions: [] };

const line = (id: string) => ({ id, speaker: "Owner", kind: "member" as const, text: "Find the stool.", at: "2026-11-17T00:00:00.000Z" });
const turnInput: MateTurnInput = {
  world: { name: "Cottage", description: "" }, scenario: "", situation: "", facts: [],
  mate: { ...moulder, traits: [], recurringConcerns: [], establishedFacts: [], beliefs: [], goals: [], feelings: [], memories: [], latestReports: [] },
  crew: [deepFocus], recent: [line("m1")], wake: "member", actsOnItsOwn: false,
  sensed: { id: "o1", source: "Roomba", at: "2026-11-17T00:00:00.000Z", summary: "Still." },
};
const withLoop: MateTurnInput = {
  ...turnInput,
  mate: { ...turnInput.mate, movement: { limits: [], bodyState: "waiting_away", loop: { used: 1, budget: 10, moves: [] } } },
};

const turn = (propose: Record<string, unknown>) => ({ say: "Going.", addressMateIds: [], showImage: false, propose });
const rescues = (raw: unknown, input: MateTurnInput) => {
  const heard: string[] = [];
  const result = validateMateTurn(raw, input, (what) => heard.push(what));
  return { result, heard };
};

describe("grounded move proposals", () => {
  const good = { action: BOUNDED_MOVEMENT_CAPABILITY, seconds: 30, sequence, grounds: ["m1"], intendedResult: "See the stool." };

  it("keeps a move that cites what the Mate was given, with the sequence untouched", () => {
    const { result, heard } = rescues(turn(good), turnInput);
    expect(result.propose).toEqual({ action: BOUNDED_MOVEMENT_CAPABILITY, seconds: 30, sequence, grounds: ["m1"], intendedResult: "See the stool." });
    expect(heard).toEqual([]);
  });

  it("accepts the sensed Observation as grounds", () => {
    expect(rescues(turn({ ...good, grounds: ["o1", "unknown"] }), turnInput).result.propose?.grounds).toEqual(["o1"]);
  });

  it("drops a move citing nothing it was given, keeps the words, and counts one rescue", () => {
    const { result, heard } = rescues(turn({ ...good, grounds: ["zzz"] }), turnInput);
    expect(result.propose).toBeNull();
    expect(result.say).toBe("Going.");
    expect(heard).toHaveLength(1);
  });

  it("drops a move with no intended result or no sequence, one rescue each", () => {
    expect(rescues(turn({ ...good, intendedResult: " " }), turnInput).heard).toHaveLength(1);
    expect(rescues(turn({ ...good, sequence: undefined }), turnInput).heard).toHaveLength(1);
  });

  it("keeps endLoop only with an open loop", () => {
    const end = { action: BOUNDED_MOVEMENT_CAPABILITY, seconds: 30, endLoop: true };
    expect(rescues(turn(end), withLoop).result.propose).toMatchObject({ endLoop: true });
    const closed = rescues(turn(end), turnInput);
    expect(closed.result.propose).toBeNull();
    expect(closed.heard).toHaveLength(1);
  });

  it("Feature: mates-choose-to-move, Property 1: A move proposal survives only with grounds the Mate was given", () => {
    const ids = fc.array(fc.constantFrom("m1", "o1", "x", "y", "m2"), { maxLength: 4 });
    fc.assert(fc.property(ids, fc.constantFrom("", "  ", "See it."), fc.boolean(), (grounds, result, hasSequence) => {
      const heard: string[] = [];
      const out = validateMateTurn(
        turn({ action: BOUNDED_MOVEMENT_CAPABILITY, seconds: 30, grounds, intendedResult: result, ...(hasSequence ? { sequence } : {}) }),
        turnInput, (what) => heard.push(what),
      );
      const given = [...new Set(grounds.filter((id) => id === "m1" || id === "o1"))];
      const survives = given.length > 0 && result.trim() !== "" && hasSequence;
      expect(out.propose !== null).toBe(survives);
      if (out.propose !== null) {
        expect(out.propose.sequence).toBe(sequence);
        expect(out.propose.grounds).toEqual(given);
      } else {
        expect(heard).toHaveLength(1);
      }
    }), { numRuns: 200 });
  });
});

describe("Director asks", () => {
  const input: DirectorInput = {
    world: { name: "Cottage", description: "" }, scenario: "", situation: "", crew: [moulder, deepFocus, scullery],
    recent: [line("m1")], actsOnItsOwn: true, readings: [{ id: "r1", source: "Humidity", summary: "61%", at: "2026-11-17T00:00:00.000Z" }],
  };
  const ask = (mateId: string, kind: string, grounds: string[], question: string) => ({ mateId, request: "Look.", ask: { kind, grounds, question } });

  it("keeps a move ask for a Moving_Mate and a look ask for a Mate with a camera", () => {
    expect(validateDirectorChoice(ask("moulder", "move", ["m1"], "Where is the stool?"), input).ask)
      .toEqual({ kind: "move", grounds: ["m1"], question: "Where is the stool?" });
    expect(validateDirectorChoice(ask("deep-focus", "look", ["r1"], "Is anyone there?"), input).ask?.kind).toBe("look");
  });

  it("drops an ask that is not capable, ungrounded or has no question, keeping mateId and request, with one rescue", () => {
    for (const bad of [ask("deep-focus", "move", ["m1"], "Q"), ask("moulder", "look", ["m1"], "Q"), ask("moulder", "move", ["nope"], "Q"), ask("moulder", "move", ["m1"], " ")]) {
      const heard: string[] = [];
      const choice = validateDirectorChoice(bad, input, (what) => heard.push(what));
      expect(choice).toEqual({ mateId: bad.mateId, request: "Look." });
      expect(heard).toHaveLength(1);
    }
  });

  it("asks for a move or a look only in a Live World inside its hours or in answer to a member", () => {
    const quiet = { ...input, actsOnItsOwn: false };
    const heard: string[] = [];
    expect(validateDirectorChoice(ask("moulder", "move", ["m1"], "Where?"), quiet, (what) => heard.push(what)).ask).toBeUndefined();
    expect(heard).toHaveLength(1);
    expect(validateDirectorChoice(ask("moulder", "move", ["m1"], "Where?"), { ...quiet, memberAsked: true }).ask?.kind).toBe("move");
  });

  it("Feature: mates-choose-to-move, Property 2: A Director ask survives only for a capable Mate with grounds and a question", () => {
    fc.assert(fc.property(
      fc.constantFrom("moulder", "deep-focus", "scullery"), fc.constantFrom("move", "look"),
      fc.array(fc.constantFrom("m1", "r1", "nope"), { maxLength: 3 }), fc.constantFrom("", " ", "Why?"),
      (mateId, kind, grounds, question) => {
        const heard: string[] = [];
        const choice = validateDirectorChoice(ask(mateId, kind, grounds, question), input, (what) => heard.push(what));
        const capable = (mateId === "moulder" && kind === "move") || (mateId === "deep-focus" && kind === "look");
        const survives = capable && grounds.some((id) => id !== "nope") && question.trim() !== "";
        expect(choice.ask != null).toBe(survives);
        expect(choice.mateId).toBe(mateId);
        expect(choice.request).toBe("Look.");
        expect(heard).toHaveLength(survives ? 0 : 1);
      },
    ), { numRuns: 200 });
  });
});

describe("instructions and output schemas", () => {
  it("tell the Mate about grounds, facing and ending the loop and the Director about asks, and reject unknown fields", async () => {
    const requests: { system: { text: string }[]; outputConfig: { textFormat: { structure: { jsonSchema: { schema: string } } } } }[] = [];
    const client = {
      send: async (command: { input: (typeof requests)[number] }) => {
        requests.push(command.input);
        return { output: { message: { content: [{ text: JSON.stringify({ say: "", addressMateIds: [], showImage: false, picture: "", propose: { action: "", seconds: 0 }, mateId: "", request: "" }) }] } } };
      },
    };
    const model = new BedrockChannelModel({ region: "us-east-1", mateModelId: "m", directorModelId: "d", client: client as never });
    await model.speak(turnInput);
    await model.next({ world: { name: "", description: "" }, scenario: "", situation: "", crew: [], recent: [], actsOnItsOwn: true });
    const [mate, director] = requests as [typeof requests[number], typeof requests[number]];
    for (const word of ["propose.grounds", "propose.intendedResult", "facing", "propose.endLoop"]) expect(mate.system[0]!.text).toContain(word);
    expect(director.system[0]!.text).toContain("setting ask");
    type Schema = { additionalProperties: boolean; properties: Record<string, Schema> };
    const mateSchema = JSON.parse(mate.outputConfig.textFormat.structure.jsonSchema.schema) as Schema;
    const directorSchema = JSON.parse(director.outputConfig.textFormat.structure.jsonSchema.schema) as Schema;
    expect(Object.keys(mateSchema.properties.propose!.properties)).toEqual(expect.arrayContaining(["sequence", "grounds", "intendedResult", "endLoop"]));
    expect(mateSchema.properties.propose!.properties.sequence!.additionalProperties).toBe(false);
    expect(directorSchema.properties.ask!.additionalProperties).toBe(false);
  });
});
