import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { BOUNDED_MOVEMENT_CAPABILITY } from "@dead-reckoning/domain";

import { briefWords, capabilityBriefs, LIMITS, type BodyCapability } from "./capability-brief.js";
import { BedrockChannelModel, isSilent, loggableAnswer, mateSystem, mateTurnSchema, THINK_SYSTEM, validateMateTurn, type Ability, type MateTurnInput } from "./channel.js";

const base: MateTurnInput = {
  mate: {
    id: "mate-1", name: "Pip", identitySummary: "A small robot.", body: "Kitchen robot", senses: [], actions: [],
    beliefs: [], goals: [], feelings: [], memories: [],
  } as unknown as MateTurnInput["mate"],
  crew: [],
  recent: [],
  situation: "",
  facts: [],
  actsOnItsOwn: false,
} as unknown as MateTurnInput;

const speaker = (limits: readonly string[] = []): Ability => ({ what: "Plays a line.", working: true, use: "yourself", sayAloud: true, limits });
const look = (limits: readonly string[] = []): Ability => ({
  what: "Takes a picture.", working: true, id: "any.camera.take-picture", use: "propose", forItself: true, returns: "picture", settings: {}, limits,
});
const run: Ability = { what: "Runs.", working: true, id: "any.action.run", use: "propose", returns: "nothing", settings: {}, limits: [] };
const withActions = (...actions: Ability[]): MateTurnInput => ({ ...base, mate: { ...base.mate, actions } });
const turn = (raw: Record<string, unknown>, input: MateTurnInput) => {
  const rescues: string[] = [];
  return { turn: validateMateTurn({ say: "", addressMateIds: [], showImage: false, picture: "", propose: { action: "", settings: [] }, ...raw }, input, (what) => rescues.push(what)), rescues };
};

describe("Say_Aloud in a Mate's turn (A Mate knows its Body, Requirement 4)", () => {
  it("keeps words said aloud only with a speaker that nothing limits, trimmed and cut to 400 characters", () => {
    expect(turn({ sayAloud: "  Hello there.  " }, withActions(speaker())).turn.sayAloud).toBe("Hello there.");
    const long = turn({ sayAloud: "word ".repeat(200) }, withActions(speaker()));
    expect(long.turn.sayAloud).toHaveLength(400);
    expect(long.rescues).toContain("sayAloud clamped to 400 characters");
    expect(turn({ sayAloud: "" }, withActions(speaker())).turn).not.toHaveProperty("sayAloud");
  });

  it("drops words said aloud without a speaker, and refuses them with the reason when a limit rules it out", () => {
    const none = turn({ sayAloud: "Hello." }, base);
    expect(none.turn).not.toHaveProperty("sayAloud");
    expect(none.rescues).toContain("said something aloud without a speaker");
    const quiet = turn({ say: "Hello.", sayAloud: "Hello." }, withActions(speaker([LIMITS.quiet])));
    expect(quiet.turn).not.toHaveProperty("sayAloud");
    expect(quiet.turn.sayAloudRefused).toBe(LIMITS.quiet);
    expect(quiet.turn.say).toBe("Hello.");
  });

  it("lets a turn say aloud with a Channel line, instead of one, or not at all", () => {
    const both = turn({ say: "In the channel.", sayAloud: "In the room." }, withActions(speaker())).turn;
    expect([both.say, both.sayAloud]).toEqual(["In the channel.", "In the room."]);
    const aloudOnly = turn({ sayAloud: "In the room." }, withActions(speaker())).turn;
    expect(aloudOnly.say).toBeNull();
    expect(isSilent(aloudOnly)).toBe(false);
    expect(isSilent(turn({}, withActions(speaker())).turn)).toBe(true);
  });

  it("never keeps words said aloud for a Mate whose speaker is limited or missing, whatever it returns", () => {
    fc.assert(fc.property(fc.string(), fc.boolean(), fc.array(fc.constantFrom(LIMITS.off, LIMITS.quiet, LIMITS.notWorking), { maxLength: 3 }),
      (words, has, limits) => {
        const result = turn({ sayAloud: words }, has ? withActions(speaker(limits)) : base).turn;
        const kept = result.sayAloud ?? null;
        if (!has || limits.length > 0 || words.trim() === "") expect(kept).toBeNull();
        else expect(kept).toBe(words.trim().slice(0, 400));
      }), { numRuns: 200 });
  });

  it("offers sayAloud in the response format only to a Mate with a speaker", () => {
    const schema = (input: MateTurnInput) => mateTurnSchema(input) as { required: string[]; properties: Record<string, { properties?: Record<string, unknown> }> };
    expect(schema(withActions(speaker())).properties).toHaveProperty("sayAloud");
    expect(schema(withActions(speaker())).required).toContain("sayAloud");
    expect(schema(base).properties).not.toHaveProperty("sayAloud");
    expect(schema(base).required).not.toContain("sayAloud");
    expect(schema(withActions(look())).properties.propose!.properties).toHaveProperty("forItself");
    expect(schema(withActions(run)).properties.propose!.properties).not.toHaveProperty("forItself");
  });
});

describe("For_Itself in a Mate's turn (A Mate knows its Body, Requirement 3)", () => {
  it("keeps forItself only for one of its own actions that gives something back", () => {
    expect(turn({ say: "Looking.", propose: { action: look().id, settings: [], forItself: true } }, withActions(look())).turn.propose)
      .toEqual({ action: look().id, settings: {}, forItself: true });
    const nothing = turn({ say: "Going.", propose: { action: run.id, settings: [], forItself: true } }, withActions(run));
    expect(nothing.turn.propose).toEqual({ action: run.id, settings: {} });
    expect(nothing.rescues).toContain(`used ${run.id} for itself, which gives nothing back`);
  });

  it("lets a use for itself that needs nobody stand without a line, and asks for a line when a person must approve it", () => {
    expect(turn({ propose: { action: look().id, settings: [], forItself: true } }, withActions(look())).turn.propose)
      .toEqual({ action: look().id, settings: {}, forItself: true });
    const approval = turn({ propose: { action: look().id, settings: [], forItself: true } }, withActions(look([LIMITS.approval])));
    expect(approval.turn.propose).toBeNull();
    expect(approval.rescues).toContain("proposed an action without saying anything");
    // An ordinary proposal still needs its line.
    expect(turn({ propose: { action: look().id, settings: [] } }, withActions(look())).turn.propose).toBeNull();
  });

  it("never keeps a proposal of anything but the Mate's own action ids, for itself or not", () => {
    fc.assert(fc.property(fc.stringMatching(/^[a-z]{1,6}\.[a-z]{1,8}$/u), fc.boolean(), fc.boolean(), (asked, forItself, says) => {
      const result = turn({ say: says ? "Go." : "", propose: { action: asked, settings: [], forItself } }, withActions(look(), run)).turn;
      if (asked !== look().id && asked !== run.id) expect(result.propose).toBeNull();
    }), { numRuns: 200 });
  });
});

describe("fixes after review (A Mate knows its Body)", () => {
  it("keeps a proposal that goes with words said aloud and no Channel line, and only then", () => {
    expect(turn({ sayAloud: "Let me look.", propose: { action: look().id, settings: [] } }, withActions(speaker(), look())).turn.propose)
      .toEqual({ action: look().id, settings: {} });
    // Words the speaker's limits rule out are not posted, so they carry no proposal.
    const refused = turn({ sayAloud: "Let me look.", propose: { action: look().id, settings: [] } }, withActions(speaker([LIMITS.quiet]), look()));
    expect(refused.turn.propose).toBeNull();
    expect(refused.rescues).toContain("proposed an action without saying anything");
  });

  it("never uses an action that moves the Body for itself, in the brief or the turn", () => {
    const run: BodyCapability = { name: "any.action.run", kind: "physical_action", status: "available", summary: "Run.", travels: true,
      action: { label: "a run", do: "bounded-run", settings: {}, returns: "path", within: 60 } };
    const [brief] = capabilityBriefs([run], { actsOnItsOwn: true, busy: false, speech: null, uses: [], now: 0 }).actions;
    expect(brief).not.toHaveProperty("forItself");
    const kept = turn({ say: "Off I go.", propose: { action: run.name, settings: [], forItself: true } }, withActions(brief!)).turn.propose;
    expect(kept).toEqual({ action: run.name, settings: {} });
    const asked = turn({ say: "Moving.", propose: { action: BOUNDED_MOVEMENT_CAPABILITY, settings: [], forItself: true, sequence: { steps: [] }, grounds: [], intendedResult: "x" } },
      withActions({ what: "Moves.", working: true, id: BOUNDED_MOVEMENT_CAPABILITY, forItself: true, limits: [] })).turn.propose;
    expect(asked?.forItself).toBeUndefined();
  });

  it("never lets words meant to be said aloud reach a silent turn's log", () => {
    const words = "The spare key is under the blue pot";
    const raw = JSON.stringify({ say: "", sayAloud: words, addressMateIds: [], showImage: false, picture: "", propose: { action: "", settings: [] } });
    expect(loggableAnswer(raw)).not.toContain(words);
    expect(loggableAnswer(raw)).toContain(`(${words.length} characters, not logged)`);
    expect(loggableAnswer(`{"sayAloud":"${words}`)).toBe(`(an answer of ${`{"sayAloud":"${words}`.length} characters, not logged)`);
    expect(loggableAnswer('{"say":""}')).toBe('{"say":""}');
  });

  it("tells the Thought a person near its device speaking to it is told, and explains myRefusal to a Mate that speaks", () => {
    expect(THINK_SYSTEM).toContain("told (a line someone said in the channel, or a person near your device speaking to you, in perception.source)");
    expect(mateSystem({ senses: [], actions: [speaker()] })).toMatch(/myRefusal says saying it aloud didn't go ahead/u);
  });
});

describe("a silent turn's log, end to end (fixes after review)", () => {
  it("keeps refused words said aloud out of the model's answer as the worker logs it", async () => {
    const words = "The spare key is under the blue pot";
    const client = { send: async () => ({ stopReason: "end_turn", output: { message: { content: [{ text: JSON.stringify({ say: "", sayAloud: words, addressMateIds: [], showImage: false, picture: "", propose: { action: "", settings: [] } }) }] } } }) };
    const model = new BedrockChannelModel({ region: "us-east-1", mateModelId: "m", directorModelId: "d", client: client as never });
    const quietSpeaker = withActions(speaker([LIMITS.quiet]));
    const result = await model.speak({ ...quietSpeaker, world: { name: "W", description: "" }, scenario: "", wake: "member" } as MateTurnInput);
    expect(result.sayAloudRefused).toBe(LIMITS.quiet);
    expect(JSON.stringify(result)).not.toContain(words);
    expect(result.silence?.answer).toContain("characters, not logged");
  });
});

describe("the owner's decisions (A Mate knows its Body)", () => {
  const now = { actsOnItsOwn: true, busy: false, speech: null, uses: [], now: 0 };
  it("lets a camera that only turns to look be used for itself, and never an action that moves the Body through space (Q3)", () => {
    const turnToLook: BodyCapability = { name: "any.camera.turn-to-look", kind: "physical_action", status: "available", summary: "Turn and look.",
      action: { label: "turning to look", do: "camera-look", settings: {}, returns: "picture", within: 30, useInterval: 60 } };
    const [look] = capabilityBriefs([turnToLook], now).actions;
    expect(look).toMatchObject({ forItself: true });
    expect(turn({ propose: { action: turnToLook.name, settings: [], forItself: true } }, withActions(look!)).turn.propose)
      .toEqual({ action: turnToLook.name, settings: {}, forItself: true });
    const run: BodyCapability = { ...turnToLook, name: "any.action.run", travels: true, action: { ...turnToLook.action!, do: "bounded-run", returns: "path" } };
    expect(capabilityBriefs([run], now).actions[0]).not.toHaveProperty("forItself");
  });

  it("says a sense, an action or a speaker that is off is off, never that the owner turned it off (Q1)", () => {
    const off = { ownerEnabled: false };
    const briefs = capabilityBriefs([
      { name: "any.reading.lock", kind: "read", status: "available", summary: "The lock.", latest: "Latest: Locked (1 minute ago).", ...off },
      { name: "any.action.run", kind: "physical_action", status: "available", summary: "Run.", action: { label: "a run", do: "bounded-run", settings: {}, returns: "nothing" }, ...off },
      { name: "any.speaker.speak", kind: "physical_action", status: "available", summary: "Speak.", action: { label: "speaking", do: "speak", settings: {}, returns: "nothing", mate: false }, ...off },
    ], now);
    expect(briefs.senses[0]).toEqual({ what: "The lock.", working: true, id: "any.reading.lock", use: "automatic", limits: ["It is off."] });
    expect(briefs.actions.map((action) => action.limits)).toEqual([["It is off."], ["It is off."]]);
    expect(JSON.stringify(briefs)).not.toMatch(/owner/u);
  });

  it("counts a sense's latest reading in its brief's words, and cuts it last (Requirement 1.6, 1.7)", () => {
    const long = `Latest: ${"word ".repeat(80).trim()} (1 minute ago).`;
    const [brief] = capabilityBriefs([{ name: "any.reading.x", kind: "read", status: "available", summary: "A reading.", latest: long }], now).senses;
    expect(briefWords(brief!)).toBeLessThanOrEqual(60);
    expect(brief!.latest!.startsWith("Latest: word word")).toBe(true);
  });
});
