import { riskOf, type Risk } from "@dead-reckoning/domain";
import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { capabilityBriefs, LIMITS, type BodyCapability } from "./capability-brief.js";
import { validateMateTurn, validateSearchStepResult, validateThought, type Ability, type MateTurnInput, type ThoughtInput } from "./channel.js";

/** A Mate learns its own Body: the properties its requirements state, over any model output and any Body. */

const OWN_ACTIONS = ["own.camera.look", "own.camera.take-picture"];
const OWN_SENSES = ["own.camera.frame-observation"];
const OWN = [...OWN_ACTIONS, ...OWN_SENSES];
const NOT_OWN = ["other.robot.drive", "other.camera.look", "", "own.camera"];
const SENSED = "obs-sensed";
const UNREPORTED = ["obs-u1", "obs-u2"];
const NOT_CITABLE = ["line-1", "card-1", "obs-other-body", ""];
const HELD = [
  { id: "fact-look", capability: "own.camera.look", fact: "Left is negative pan.", ago: "2 hours ago" },
  { id: "fact-picture", capability: "own.camera.take-picture", fact: "It faces the hall.", ago: "1 hour ago" },
];

const action = (id: string): Ability => ({
  what: "Does a thing.", working: true, id, use: "propose", forItself: true, returns: "picture", settings: { pan: { type: "number" } }, limits: [],
} as unknown as Ability);
const sense = (id: string): Ability => ({ what: "Sees.", working: true, id, use: "automatic", takesPictures: true, limits: [] } as unknown as Ability);
const mate = {
  id: "mate-1", name: "Pip", identitySummary: "A camera.", body: "Porch camera",
  senses: OWN_SENSES.map(sense), actions: OWN_ACTIONS.map(action), beliefs: [], goals: [], feelings: [], memories: [], bodyKnowledge: HELD,
} as unknown as MateTurnInput["mate"];

/** One `learned` item as a model might write it: any capability, any words, any citations, any replaces, or not an object. */
const learnedItem = fc.oneof(
  { weight: 6, arbitrary: fc.record({
    capability: fc.oneof(fc.constantFrom(...OWN, ...NOT_OWN), fc.string({ maxLength: 12 })),
    fact: fc.oneof(fc.string({ maxLength: 20 }), fc.constantFrom("  Positive pan turns right.  ", "   ", "w".repeat(350))),
    cites: fc.array(fc.oneof(fc.constantFrom(SENSED, ...UNREPORTED, ...NOT_CITABLE), fc.string({ maxLength: 8 })), { maxLength: 10 }),
    replaces: fc.option(fc.constantFrom(...HELD.map((fact) => fact.id), "fact-elsewhere", ""), { nil: undefined }),
  }, { requiredKeys: ["capability", "fact", "cites"] }) },
  { weight: 1, arbitrary: fc.anything() },
);
const learnedList = fc.oneof({ weight: 8, arbitrary: fc.array(learnedItem, { maxLength: 5 }) }, { weight: 1, arbitrary: fc.anything() });

/** What the requirements say must come of a `learned` list, written from Requirement 3.1-3.3 rather than from the code. */
function expectedFacts(raw: unknown, own: readonly string[], citable: ReadonlySet<string>) {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 2).flatMap((item: unknown) => {
    if (typeof item !== "object" || item === null || Array.isArray(item)) return [];
    const { capability, fact, cites, replaces } = item as Record<string, unknown>;
    const words = typeof fact === "string" ? fact.trim() : "";
    const cited = Array.isArray(cites) ? [...new Set(cites.filter((id): id is string => typeof id === "string" && citable.has(id)))].slice(0, 8) : [];
    if (typeof capability !== "string" || !own.includes(capability) || words === "" || cited.length === 0) return [];
    const replacing = HELD.some((held) => held.id === replaces && held.capability === capability) ? { replaces } : {};
    return [{ capability, fact: words, cites: cited, ...replacing }];
  });
}

describe("what a Mate learns is about its own Body only", () => {
  // Feature: a-mate-learns-its-own-body, Property 1: A Body_Fact a Mate records names one of its own actions or senses and cites only Observations its own Body gave it
  it("keeps, from a turn, a Thought and a Search step, only facts about its own Body citing its own Observations, at most two, words whole", () => {
    const turnInput = {
      mate, crew: [], recent: [{ id: "line-1", speaker: "Owner", kind: "member", text: "Look.", at: "09:00" }], situation: "", facts: [], actsOnItsOwn: true,
      sensed: { id: SENSED, source: "Porch camera", at: "09:01", summary: "A picture." },
      unreported: UNREPORTED.map((id) => ({ id, source: "Porch camera", at: "09:00", summary: "A picture." })),
    } as unknown as MateTurnInput;
    const kinds = fc.constantFrom<"sensed" | "told" | "result">("sensed", "told", "result");
    fc.assert(fc.property(learnedList, kinds, fc.boolean(), fc.constantFrom(...OWN_ACTIONS), (learned, kind, withUnreported, searched) => {
      // A turn: what its Body just sensed and its unreported readings.
      const turn = validateMateTurn({ say: "", addressMateIds: [], showImage: false, picture: "", propose: { action: "", settings: [] }, learned }, turnInput);
      expect(turn.learned ?? []).toEqual(expectedFacts(learned, OWN, new Set([SENSED, ...UNREPORTED])));

      // A Thought: the Perception only when its own Body sensed it, and its unreported readings; never a line or a result.
      const thoughtInput: ThoughtInput = {
        world: { name: "W", description: "" }, scenario: "", situation: "", facts: [], mate, crew: [], recent: [], lastSaid: null,
        perception: { id: SENSED, kind, at: "09:01", source: "Porch camera", summary: "A picture." },
        ...(withUnreported ? { unreported: turnInput.unreported } : {}),
      } as ThoughtInput;
      const thought = validateThought({ text: "Hm.", urge: "nothing", importance: 2, reason: "Nothing.", cites: [], learned }, thoughtInput);
      const thoughtCitable = new Set([...(kind === "sensed" ? [SENSED] : []), ...(withUnreported ? UNREPORTED : [])]);
      expect(thought?.learned ?? []).toEqual(expectedFacts(learned, OWN, thoughtCitable));

      // A Search step: only the action it searches with, citing only what this step gave back (Requirement 8.7).
      const results = [{ observationId: SENSED }, { observationId: null }];
      const step = validateSearchStepResult({ outcome: "give_up", note: "Not here.", learned }, results, searched, HELD);
      expect(step.learned ?? []).toEqual(expectedFacts(learned, [searched], new Set([SENSED])));
    }));
  });
});

const VERBS = ["look", "take-picture", "switch", "move", "find"];
const RISKS: readonly (Risk | undefined)[] = ["none", "low", "high", undefined];

/** Any action of a Mate's own Body that it may ask for: not spoken, not the owner's only, not one that needs no approval. */
const mateAction = fc.record({
  verb: fc.constantFrom(...VERBS),
  returns: fc.constantFrom<"picture" | "reading" | "path" | "nothing">("picture", "reading", "path", "nothing"),
  status: fc.constantFrom<BodyCapability["status"]>("available", "unavailable", "unverified"),
  ownerEnabled: fc.option(fc.boolean(), { nil: undefined }),
  travels: fc.option(fc.boolean(), { nil: undefined }),
  bodyFacts: fc.option(fc.integer({ min: 0, max: 9 }), { nil: undefined }),
  busy: fc.boolean(),
});
const capabilityOf = (drawn: { verb: string; returns: "picture" | "reading" | "path" | "nothing"; status: BodyCapability["status"]; ownerEnabled: boolean | undefined; travels: boolean | undefined; bodyFacts: number | undefined }, risk: Risk | undefined): BodyCapability => ({
  name: `any.device.${drawn.verb}`, kind: "physical_action", summary: "Does a thing.", status: drawn.status,
  action: { label: "Do it", do: drawn.verb, returns: drawn.returns },
  ...(drawn.ownerEnabled === undefined ? {} : { ownerEnabled: drawn.ownerEnabled }),
  ...(drawn.travels === undefined ? {} : { travels: drawn.travels }),
  ...(drawn.bodyFacts === undefined ? {} : { bodyFacts: drawn.bodyFacts }),
  ...(risk === undefined ? {} : { risk }),
});
/** Its one brief, with no recent use for itself, so only Risk, status and the World decide its limits. */
const briefOf = (capability: BodyCapability, actsOnItsOwn: boolean, busy: boolean) =>
  capabilityBriefs([capability], { actsOnItsOwn, busy, uses: [], now: 0 }).actions[0]!;
const waitsForAPerson = (limits: readonly string[] | undefined) => (limits ?? []).some((limit) => limit === LIMITS.untried || limit === LIMITS.approval);

describe("Risk decides what runs on its own", () => {
  // Feature: a-mate-learns-its-own-body, Property 2: A definition that gives no Risk, or anything but none, low or high, is high
  it("reads a Risk only as none, low or high, and anything else as high", () => {
    fc.assert(fc.property(fc.anything(), (risk) => {
      const expected = risk === "none" || risk === "low" || risk === "high" ? risk : "high";
      expect(riskOf({ risk })).toBe(expected);
      expect(riskOf({})).toBe("high");
    }));
    fc.assert(fc.property(fc.anything().filter((value) => typeof value !== "object" || value === null || Array.isArray(value)), (definition) => {
      expect(riskOf(definition)).toBe("high");
    }));
  });

  // Feature: a-mate-learns-its-own-body, Property 3: While its World acts on its own, a none or low action never waits for a person, whatever its status, and a high one waits unless it is tested
  it("never tells a Mate a person approves a none or low action in a World acting on its own, and tells it for an untested high one", () => {
    fc.assert(fc.property(mateAction, fc.constantFrom(...RISKS), (drawn, risk) => {
      const brief = briefOf(capabilityOf(drawn, risk), true, drawn.busy);
      if (risk === "none" || risk === "low") {
        expect(waitsForAPerson(brief.limits)).toBe(false);
        expect(brief.limits ?? []).not.toContain(LIMITS.notWorking);
        expect(brief.working).toBe(true);
      } else {
        expect(waitsForAPerson(brief.limits)).toBe(drawn.status !== "available");
      }
    }));
  });

  // Feature: a-mate-learns-its-own-body, Property 4: In a World that does not act on its own, an action's limits are the same whatever its Risk
  it("keeps today's limits for every Risk in a World that does not act on its own", () => {
    fc.assert(fc.property(mateAction, (drawn) => {
      const briefs = RISKS.map((risk) => briefOf(capabilityOf(drawn, risk), false, drawn.busy));
      for (const brief of briefs) {
        expect(brief.limits).toEqual(briefs[0]!.limits);
        expect(brief.working).toBe(briefs[0]!.working);
      }
      expect(waitsForAPerson(briefs[0]!.limits)).toBe(true);
    }));
  });
});

describe("a Search keeps to its stated shape", () => {
  const searching = {
    mate: { ...mate, actions: [...OWN_ACTIONS.map(action), { ...action("own.camera.snap"), settings: {} }, { ...action("own.robot.drive"), forItself: false }] },
    crew: [], recent: [], situation: "", facts: [], actsOnItsOwn: true,
  } as unknown as MateTurnInput;
  const settings = fc.oneof(fc.dictionary(fc.constantFrom("pan", "tilt", "view"), fc.oneof(fc.double({ noNaN: false }), fc.string({ maxLength: 6 }))), fc.anything());

  // Feature: a-mate-learns-its-own-body, Property 5: A Search starts only with one of the Mate's own actions it may use for itself, a Goal of 1 to 200 characters and a first step of 1 to 6 uses, and each step answers with a note of at most 200 characters, a next step of 1 to 6 uses, or a found picture from that step
  it("starts a Search only within its limits, and keeps each step's answer within them", () => {
    const actionIds = ["own.camera.look", "own.camera.take-picture", "own.camera.snap", "own.robot.drive", "other.camera.look"];
    fc.assert(fc.property(
      fc.constantFrom(...actionIds), fc.oneof(fc.string({ maxLength: 210 }), fc.constant(" ".repeat(5)), fc.constant("g".repeat(201))), fc.array(settings, { maxLength: 8 }),
      (actionId, goal, first) => {
        const turn = validateMateTurn({ say: "Looking.", addressMateIds: [], showImage: false, picture: "", propose: { action: "", settings: [] }, search: { goal, action: actionId, first } }, searching);
        const startable = OWN_ACTIONS.includes(actionId) && goal.trim().length >= 1 && goal.trim().length <= 200 && first.length >= 1 && first.length <= 6;
        expect(turn.search !== undefined).toBe(startable);
        if (turn.search !== undefined) {
          expect(turn.search.goal).toBe(goal.trim());
          expect(turn.search.first).toHaveLength(first.length);
        }
      },
    ));
    const answer = fc.record({
      outcome: fc.oneof(fc.constantFrom("found", "next", "give_up"), fc.anything()),
      note: fc.oneof(fc.string({ maxLength: 260 }), fc.anything()),
      observationId: fc.oneof(fc.constantFrom("obs-1", "obs-2", "obs-elsewhere"), fc.anything()),
      nextSettings: fc.oneof(fc.array(settings, { maxLength: 9 }), fc.anything()),
    }, { requiredKeys: [] });
    const results = fc.array(fc.record({ observationId: fc.option(fc.constantFrom("obs-1", "obs-2", "obs-3"), { nil: null }) }), { maxLength: 6 });
    fc.assert(fc.property(fc.oneof(answer, fc.anything()), results, (raw, given) => {
      const step = validateSearchStepResult(raw, given);
      expect(step.note.length).toBeLessThanOrEqual(200);
      if (step.outcome === "next") {
        expect(step.nextSettings.length).toBeGreaterThanOrEqual(1);
        expect(step.nextSettings.length).toBeLessThanOrEqual(6);
      }
      if (step.outcome === "found" && step.observationId !== null) {
        expect(given.map((result) => result.observationId)).toContain(step.observationId);
      }
    }));
  });
});
