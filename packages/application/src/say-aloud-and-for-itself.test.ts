import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { LIMITS } from "./capability-brief.js";
import { isSilent, mateTurnSchema, validateMateTurn, type Ability, type MateTurnInput } from "./channel.js";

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
