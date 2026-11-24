import { describe, expect, it } from "vitest";

import { agoWords, mateSystem, mateTurnSchema, readingAge, validateMateTurn, validateSearchStepResult, type Ability, type MateTurnInput } from "./channel.js";

/** A Mate learns its own Body, group 2: Body_Knowledge in a Mate's turn (Requirements 3.1-3.5). */

const look: Ability = {
  what: "Takes a picture.", working: true, id: "any.camera.take-picture", use: "propose", forItself: true, returns: "picture", settings: {}, limits: [],
};
const turn_: Ability = { what: "Turns to a view.", working: true, id: "any.camera.look", use: "propose", forItself: true, returns: "picture", settings: {}, limits: [] };

/** A picture action with settings to vary between uses, so a Search is offered for it. */
const pannedLook = { ...look, settings: { pan: { type: "number" }, tilt: { type: "number" } } } as unknown as Ability;
const base: MateTurnInput = {
  mate: {
    id: "mate-1", name: "Pip", identitySummary: "A small camera.", body: "Porch camera", senses: [], actions: [look, turn_],
    beliefs: [], goals: [], feelings: [], memories: [],
    bodyKnowledge: [{ id: "fact-1", capability: "any.camera.look", fact: "Left is negative pan.", ago: "2 hours ago" }],
  } as unknown as MateTurnInput["mate"],
  crew: [],
  recent: [{ id: "line-1", speaker: "Owner", kind: "member", text: "Look.", at: "09:00" }],
  situation: "",
  facts: [],
  actsOnItsOwn: true,
  sensed: { id: "obs-1", source: "Porch camera", at: "09:01", summary: "A picture." },
  unreported: [{ id: "obs-2", source: "Porch camera", at: "09:00", summary: "A picture." }],
} as unknown as MateTurnInput;

const searching = { ...base, mate: { ...base.mate, actions: [pannedLook, turn_] } } as MateTurnInput;
const turn = (raw: Record<string, unknown>, input: MateTurnInput = base) => {
  const rescues: string[] = [];
  return { turn: validateMateTurn({ say: "", addressMateIds: [], showImage: false, picture: "", propose: { action: "", settings: [] }, ...raw }, input, (what) => rescues.push(what)), rescues };
};

describe("what a Mate learned, in its turn's output (Requirements 3.1, 3.3)", () => {
  it("keeps up to two facts about its own actions, citing what its own Body gave it this turn", () => {
    const { turn: kept, rescues } = turn({
      learned: [
        { capability: "any.camera.look", fact: "  Positive pan turns right.  ", cites: ["obs-1", "obs-2", "obs-1"], replaces: "fact-1" },
        { capability: "any.camera.take-picture", fact: "The porch light glares at night.", cites: ["obs-2"] },
      ],
    });
    expect(kept.learned).toEqual([
      { capability: "any.camera.look", fact: "Positive pan turns right.", cites: ["obs-1", "obs-2"], replaces: "fact-1" },
      { capability: "any.camera.take-picture", fact: "The porch light glares at night.", cites: ["obs-2"] },
    ]);
    expect(rescues).toEqual([]);
  });

  it("keeps only the first two", () => {
    const fact = { capability: "any.camera.look", fact: "A fact.", cites: ["obs-1"] };
    const { turn: kept, rescues } = turn({ learned: [fact, fact, fact] });
    expect(kept.learned).toHaveLength(2);
    expect(rescues).toContain("learned 3 things, so only the first 2 were kept");
  });

  it("drops a fact about anything but its own actions, with no words, or citing nothing of its own Body", () => {
    const { turn: kept, rescues } = turn({
      learned: [
        { capability: "someone.elses.action", fact: "A fact.", cites: ["obs-1"] },
        { capability: "any.camera.look", fact: "   ", cites: ["obs-1"] },
      ],
    });
    expect(kept).not.toHaveProperty("learned");
    expect(rescues).toEqual(expect.arrayContaining([
      "learned about someone.elses.action, which is not one of its own actions or senses, so it was dropped",
      "a learned fact said nothing, so it was dropped",
    ]));
    // A Channel line's id is not an Observation of its Body.
    const lines = turn({ learned: [{ capability: "any.camera.look", fact: "A fact.", cites: ["line-1"] }] });
    expect(lines.turn).not.toHaveProperty("learned");
    expect(lines.rescues).toContain("a learned fact cited nothing from its own Body, so it was dropped");
    // Without anything sensed or unreported, there is nothing to cite.
    const nothing = turn({ learned: [{ capability: "any.camera.look", fact: "A fact.", cites: ["obs-1"] }] },
      { ...base, sensed: undefined, unreported: undefined } as unknown as MateTurnInput);
    expect(nothing.turn).not.toHaveProperty("learned");
  });

  it("keeps a fact over 300 characters whole for the database to refuse and tell, and keeps one without a replaces that is not its own fact about the same action", () => {
    const long = turn({ learned: [{ capability: "any.camera.look", fact: "w".repeat(400), cites: ["obs-1"] }] });
    expect(long.turn.learned![0]!.fact).toHaveLength(400);
    expect(long.rescues).toContain("a learned fact was over 300 characters, so it will be refused and the Mate told");
    const wrong = turn({ learned: [{ capability: "any.camera.take-picture", fact: "A fact.", cites: ["obs-1"], replaces: "fact-1" }] });
    expect(wrong.turn.learned).toEqual([{ capability: "any.camera.take-picture", fact: "A fact.", cites: ["obs-1"] }]);
    expect(wrong.rescues).toContain("a learned fact replaced one it does not hold about that action, so it replaces nothing");
    expect(turn({ learned: [{ capability: "any.camera.look", fact: "A fact.", cites: ["obs-1"], replaces: "" }] }).turn.learned)
      .toEqual([{ capability: "any.camera.look", fact: "A fact.", cites: ["obs-1"] }]);
  });

  it("leaves learned out of a turn that learned nothing, so the rest of the turn is as it was", () => {
    expect(turn({}).turn).not.toHaveProperty("learned");
    expect(turn({ learned: [] }).turn).not.toHaveProperty("learned");
    const notAList = turn({ learned: "Left is left." });
    expect(notAList.turn).not.toHaveProperty("learned");
    expect(notAList.rescues).toContain("learned was not a list, so nothing was learned");
  });
});

describe("the response format for learned (Requirement 3.1)", () => {
  type Schema = { properties: Record<string, { maxItems?: number; items?: { required?: string[]; properties: Record<string, { enum?: string[]; items?: { enum?: string[] }; maxItems?: number }> } }> };
  const schema = (input: MateTurnInput) => mateTurnSchema(input) as Schema;

  it("offers only its own actions, only the Observations of its own Body it was given, and only its own facts to replace", () => {
    const learned = schema(base).properties.learned!;
    expect(learned.maxItems).toBe(2);
    expect(learned.items!.required).toEqual(["capability", "fact", "cites"]);
    expect(learned.items!.properties.capability!.enum).toEqual(["any.camera.take-picture", "any.camera.look"]);
    expect(learned.items!.properties.cites!.items!.enum!.sort()).toEqual(["obs-1", "obs-2"]);
    expect(learned.items!.properties.replaces!.enum).toEqual(["", "fact-1"]);
    expect(mateTurnSchema(base)).not.toHaveProperty("required", expect.arrayContaining(["learned"]));
  });

  it("leaves replaces out when it holds no fact, and learned out with nothing to cite or no action", () => {
    const none = { ...base, mate: { ...base.mate, bodyKnowledge: undefined } } as unknown as MateTurnInput;
    expect(schema(none).properties.learned!.items!.properties).not.toHaveProperty("replaces");
    expect(schema({ ...base, sensed: undefined, unreported: undefined } as unknown as MateTurnInput).properties).not.toHaveProperty("learned");
    expect(schema({ ...base, mate: { ...base.mate, actions: [] } }).properties).not.toHaveProperty("learned");
  });
});

describe("the instructions on Body_Knowledge (Requirement 3.5)", () => {
  it("say that Body_Knowledge outranks memories, beliefs and the character's picture of itself, and only the Body as given outranks it", () => {
    const text = mateSystem({ senses: [], actions: [look] });
    expect(text).toContain("bodyKnowledge is what you learned by using your own Body, each from something you sensed.");
    expect(text).toContain("It outranks your memories, beliefs and how your character pictures itself; only your Body as given now outranks it.");
    expect(text).toContain("record it in learned, citing what showed it, and replace a fact it corrects.");
  });
});

describe("how long ago, in plain words", () => {
  const now = Date.parse("2026-11-24T12:00:00.000Z");
  it("says just now, minutes, hours and days, as a reading's age does", () => {
    expect(agoWords(now - 20_000, now)).toBe("just now");
    expect(agoWords(now - 60_000, now)).toBe("1 minute ago");
    expect(agoWords(now - 59 * 60_000, now)).toBe("59 minutes ago");
    expect(agoWords(now - 3 * 3_600_000, now)).toBe("3 hours ago");
    expect(agoWords(now - 47 * 3_600_000, now)).toBe("47 hours ago");
    expect(agoWords(now - 3 * 86_400_000, now)).toBe("3 days ago");
    expect(agoWords(now + 60_000, now)).toBe("just now");
    expect(readingAge({ fact: { deviceTime: "unknown" }, at: new Date(now - 3 * 3_600_000).toISOString() }, now)?.text).toBe("3 hours ago");
  });
});

describe("a Mate searches with its Body: search kept even when say is null (Requirement 8, issue 9)", () => {
  it("keeps a valid search when say is null — a Mate may search without speaking", () => {
    const { turn: result, rescues } = turn({
      say: null,
      propose: null,
      search: { action: "any.camera.take-picture", goal: "the red mug", first: [{ pan: 0, tilt: 0 }] },
    }, searching);
    expect(rescues.filter((r) => r.includes("search"))).toEqual([]);
    expect(result.search).toMatchObject({ goal: "the red mug", action: "any.camera.take-picture" });
  });

  it("keeps the Search when a look with the same action is also proposed, and says so", () => {
    // The proposed look would be the Search's first look: one look in the Channel instead of a private Search is the slow way.
    const { turn: result, rescues } = turn({
      say: "Looking for it now.",
      propose: { action: "any.camera.take-picture", settings: [], forItself: true },
      search: { action: "any.camera.take-picture", goal: "the red mug", first: [{ pan: 0, tilt: 0 }] },
    }, searching);
    expect(result.propose).toBeNull();
    expect(result.search).toMatchObject({ goal: "the red mug", action: "any.camera.take-picture" });
    expect(rescues).toContain("proposed any.camera.take-picture and searched with it too, so only the Search goes ahead");
  });

  it("keeps a proposal of another action and says the Search was dropped", () => {
    const { turn: result, rescues } = turn({
      say: "Turning to the door.",
      propose: { action: "any.camera.look", settings: {} },
      search: { action: "any.camera.take-picture", goal: "the red mug", first: [{ pan: 0, tilt: 0 }] },
    }, searching);
    expect(result.propose).toMatchObject({ action: "any.camera.look" });
    expect(result.search).toBeUndefined();
    expect(rescues).toContain("search was dropped because it also proposed any.camera.look");
  });

  it("offers no Search for an action with no settings to vary, and starts none with it", () => {
    // A camera that cannot turn would take the same picture every time; a Body that moves searches by moving instead.
    expect(mateTurnSchema(base)).not.toHaveProperty("properties.search");
    expect((mateTurnSchema(searching) as { properties: { search: { properties: { action: { enum: string[] } } } } }).properties.search.properties.action.enum)
      .toEqual(["any.camera.take-picture"]);
    const { turn: result, rescues } = turn({
      say: "Looking.",
      search: { action: "any.camera.take-picture", goal: "the red mug", first: [{}] },
    });
    expect(result.search).toBeUndefined();
    expect(rescues).toContain("search was given but could not be started (wrong action, bad goal, or bad first)");
  });
});

describe("the instructions on Searching (Requirement 8)", () => {
  it("send a request to find something to a Search, and a request for one look to a proposal", () => {
    const text = mateSystem({ senses: [], actions: [look] });
    expect(text).toContain("When a person asks you to find something you cannot see yet, search instead (Searching).");
    expect(text).toContain("start a Search instead of proposing looks one at a time");
    expect(text).toContain("Propose a single look instead only when a person asks for that one look");
  });
});

describe("a Search's settings reach the device (Requirement 8)", () => {
  // A structured answer cannot fill an object whose keys it is not given: as bare objects, every use came back {} and
  // ran with its defaults. Each use is written as name and value pairs, like a proposal's settings.
  it("offers each use of the first step as name and value pairs, and keeps them as numbers", () => {
    const offered = mateTurnSchema(searching) as { properties: { search: { properties: { first: { items: { type: string; items: { required: string[] } } } } } } };
    expect(offered.properties.search.properties.first.items.type).toBe("array");
    expect(offered.properties.search.properties.first.items.items.required).toEqual(["name", "value"]);
    const { turn: result } = turn({
      say: "Looking.",
      search: { action: "any.camera.take-picture", goal: "the bbq", first: [[{ name: "pan", value: "-0.5" }, { name: "tilt", value: "0.2" }], [{ name: "pan", value: "0.5" }]] },
    }, searching);
    expect(result.search?.first).toEqual([{ pan: -0.5, tilt: 0.2 }, { pan: 0.5 }]);
  });

  it("keeps a next step's name and value pairs as numbers", () => {
    const step = validateSearchStepResult(
      { outcome: "next", note: "Further right.", nextSettings: [[{ name: "pan", value: "0.75" }, { name: "tilt", value: "-0.25" }]] }, [], "any.camera.look");
    expect(step).toMatchObject({ outcome: "next", nextSettings: [{ pan: 0.75, tilt: -0.25 }] });
  });
});
