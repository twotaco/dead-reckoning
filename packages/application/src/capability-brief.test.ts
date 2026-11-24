import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { BOUNDED_MOVEMENT_CAPABILITY } from "@dead-reckoning/domain";

import { BRIEF_COUNT, BRIEF_WORDS, briefWords, capabilityBriefs, LIMITS, type BodyCapability, type BodyNow } from "./capability-brief.js";
import { mateSystem, THINK_SYSTEM } from "./channel.js";

const NOW = Date.parse("2026-11-23T10:00:00Z");
const calm: BodyNow = { actsOnItsOwn: false, busy: false, speech: null, uses: [], now: NOW };

const transcript: BodyCapability = {
  name: "any.microphone.transcript", kind: "read", status: "available", summary: "What a person said to the board.",
  purpose: "Hear the people near your Body when they speak to you.", reachesAs: "A person near your Body spoke to you",
};
const frames: BodyCapability = { name: "any.camera.frame-observation", kind: "read", status: "available", summary: "A still.", facing: "rear" };
const knock: BodyCapability = { name: "any.event.knocked", kind: "read", status: "unavailable", summary: "A knock." };
const look: BodyCapability = {
  name: "any.camera.take-picture", kind: "physical_action", status: "available", summary: "Take a picture now.",
  purpose: "Look at where you are.",
  action: { label: "taking a picture", does: "Takes one picture.", do: "take-picture", settings: {}, returns: "picture", within: 30, useInterval: 90 },
};
const home: BodyCapability = {
  name: "any.action.dock", kind: "physical_action", status: "available", summary: "Go home.",
  action: { label: "going home", does: "Goes home.", do: "dock", settings: {}, returns: "nothing" },
};
const speaker: BodyCapability = {
  name: "any.speaker.speak", kind: "physical_action", status: "available", summary: "Say a line aloud.",
  purpose: "Say something aloud to the people near your Body.",
  action: { label: "saying a line aloud", does: "Plays a line through the speaker.", do: "speak", settings: {}, returns: "nothing", mate: false },
};
const lights: BodyCapability = {
  name: "any.lights.show", kind: "physical_action", status: "available", summary: "Show a colour.",
  purpose: "Shown by the owner's Try it; you cannot use them.",
  action: { label: "showing a colour", does: "Lights the LEDs.", do: "show-light", settings: {}, returns: "nothing", mate: false },
};

describe("Capability_Briefs (A Mate knows its Body, Requirement 1)", () => {
  it("gives each capability what it is, its purpose, how it reaches the Mate and how it is used, senses first", () => {
    const body = capabilityBriefs([look, transcript, speaker, frames, lights, home], calm);
    expect(body.senses).toEqual([
      { what: transcript.summary, working: true, purpose: transcript.purpose, reachesAs: transcript.reachesAs, use: "automatic", limits: [] },
      { what: "A still.", working: true, takesPictures: true, facing: "rear", use: "automatic", limits: [] },
    ]);
    expect(body.actions.map((action) => [action.id, action.use])).toEqual([[look.name, "propose"], [undefined, "yourself"], [home.name, "propose"]]);
    expect(body.actions[0]).toMatchObject({ what: "Takes one picture.", purpose: "Look at where you are.", forItself: true, returns: "picture", label: "taking a picture" });
    expect(body.actions[1]).toEqual({ what: "Plays a line through the speaker.", working: true, purpose: speaker.purpose, use: "yourself", sayAloud: true, limits: [] });
    expect(body.actions[2]).not.toHaveProperty("forItself");
    expect(body.others).toEqual([{ what: "Lights the LEDs.", working: true, purpose: lights.purpose, use: "owner_only", limits: [] }]);
  });

  it("gives steering the platform's words, so a Mate knows how to write steps and what it is for", () => {
    const steer: BodyCapability = { name: BOUNDED_MOVEMENT_CAPABILITY, kind: "physical_action", summary: BOUNDED_MOVEMENT_CAPABILITY, status: "available", travels: true };
    const brief = capabilityBriefs([steer], calm).actions[0]!;
    expect(brief).toMatchObject({ id: BOUNDED_MOVEMENT_CAPABILITY, working: true, use: "propose", limits: [LIMITS.approval] });
    expect(brief.what).toMatch(/^Steer your Body yourself, step by step: a straight step .* a turn step .* each at a speed\.$/u);
    expect(brief.purpose).toMatch(/^Explore and go where you choose/u);
    expect(brief).not.toHaveProperty("forItself");
    expect(briefWords(brief)).toBeLessThanOrEqual(BRIEF_WORDS);
    // A model that gives its own words keeps them.
    expect(capabilityBriefs([{ ...steer, purpose: "Its own." }], calm).actions[0]).toMatchObject({ what: BOUNDED_MOVEMENT_CAPABILITY, purpose: "Its own." });
  });

  it("says each limit in the platform's words", () => {
    expect(capabilityBriefs([knock], calm).senses[0]!.limits).toEqual([LIMITS.notWorking]);
    expect(capabilityBriefs([{ ...look, ownerEnabled: false }], calm).actions[0]!.limits).toEqual([LIMITS.off, LIMITS.approval]);
    expect(capabilityBriefs([look], calm).actions[0]!.limits).toEqual([LIMITS.approval]);
    // Live and working needs nobody; going home never does.
    expect(capabilityBriefs([look], { ...calm, actsOnItsOwn: true }).actions[0]!.limits).toEqual([]);
    // Not tried yet is not broken: it is offered as usable, and a person approves it first, even in a live World.
    expect(capabilityBriefs([{ ...look, status: "unverified" }], { ...calm, actsOnItsOwn: true }).actions[0]).toMatchObject({ working: true, limits: [LIMITS.untried] });
    expect(capabilityBriefs([{ ...look, status: "unverified", ownerEnabled: false }], calm).actions[0]!.limits).toEqual([LIMITS.untried, LIMITS.off]);
    // Tried and failed is not working.
    expect(capabilityBriefs([{ ...look, status: "unavailable" }], { ...calm, actsOnItsOwn: true }).actions[0]).toMatchObject({ working: false, limits: [LIMITS.notWorking, LIMITS.approval] });
    expect(capabilityBriefs([home], calm).actions[0]!.limits).toEqual([]);
    expect(capabilityBriefs([home], { ...calm, busy: true }).actions[0]!.limits).toEqual([LIMITS.busy]);
    // Used for itself 30 seconds ago, with a 90-second interval; and not once the interval has passed.
    const used = { ...calm, actsOnItsOwn: true, uses: [{ capability: look.name, at: new Date(NOW - 30_000).toISOString() }] };
    expect(capabilityBriefs([look], used).actions[0]!.limits).toEqual(["You used it 30 seconds ago; you can again in 60 seconds."]);
    expect(capabilityBriefs([look], { ...used, now: NOW + 61_000 }).actions[0]!.limits).toEqual([]);
    // Without an interval of its own, the platform's 60 seconds.
    const plain = { ...look, action: { ...look.action!, useInterval: undefined } };
    expect(capabilityBriefs([plain], { ...used, now: NOW + 31_000 }).actions[0]!.limits).toEqual([]);
  });

  it("limits the speaker by its switch, its check and quiet hours, never by approval or a busy Body", () => {
    const speak = (speech: BodyNow["speech"], extra: Partial<BodyCapability> = {}) =>
      capabilityBriefs([{ ...speaker, ...extra }], { ...calm, busy: true, speech }).actions[0]!;
    expect(speak({ speakEnabled: true, speakWorking: true, quietNow: false }).limits).toEqual([]);
    expect(speak({ speakEnabled: false, speakWorking: true, quietNow: false }).limits).toEqual([LIMITS.off]);
    expect(speak({ speakEnabled: true, speakWorking: false, quietNow: true })).toMatchObject({ working: false, limits: [LIMITS.notWorking, LIMITS.quiet] });
    expect(speak(null, { ownerEnabled: false, status: "unavailable" }).limits).toEqual([LIMITS.notWorking, LIMITS.off]);
  });

  it("builds every brief from the entry and the stored state alone: the same entry under any name gives the same brief", () => {
    fc.assert(fc.property(fc.stringMatching(/^[a-z]{1,8}\.[a-z]{1,8}\.[a-z-]{1,12}$/u), (name) => {
      const renamed = capabilityBriefs([{ ...look, name }], calm).actions[0]!;
      expect(renamed.id).toBe(name);
      expect({ ...renamed, id: look.name }).toEqual(capabilityBriefs([look], calm).actions[0]);
    }));
  });

  it("keeps each brief within its words, cutting what it is and then its purpose to their first sentence, never a limit", () => {
    const long = (sentence: string) => `${sentence} ${"and then some more words ".repeat(12).trim()}.`;
    const wordy: BodyCapability = { ...look, purpose: long("Look around."), action: { ...look.action!, does: long("Takes a picture.") } };
    const brief = capabilityBriefs([wordy], { ...calm, busy: true }).actions[0]!;
    expect(brief.what).toBe("Takes a picture.");
    expect(brief.purpose).toBe("Look around.");
    expect(brief.limits).toEqual([LIMITS.approval, LIMITS.busy]);
    expect(briefWords(brief)).toBeLessThanOrEqual(BRIEF_WORDS);
  });

  it("past the budget leaves out the owner's actions first, then senses that do not work, and never an action the Mate uses", () => {
    const sense = (index: number, working: boolean): BodyCapability => ({ name: `any.read.r${index}`, kind: "read", status: working ? "available" : "unavailable", summary: `Reading ${index}.` });
    const many = [...Array.from({ length: 6 }, (_, i) => sense(i, i % 2 === 0)), look, home, speaker, lights, { ...lights, name: "any.lights.other" }];
    expect(many).toHaveLength(BRIEF_COUNT - 1);
    const fits = capabilityBriefs(many, calm);
    expect(fits.others).toHaveLength(2);
    // Two more senses: the owner's actions go, and nothing else.
    const fewMore = capabilityBriefs([...many, sense(6, false), sense(7, true)], calm);
    expect(fewMore.others).toEqual([]);
    expect(fewMore.senses).toHaveLength(8);
    // Four more: one sense that does not work goes too, and every working sense and every action stays.
    const over = capabilityBriefs([...many, sense(6, false), sense(7, true), sense(8, false), sense(9, false)], calm);
    expect(over.others).toEqual([]);
    expect(over.senses.length + over.actions.length).toBe(BRIEF_COUNT);
    expect(over.actions).toHaveLength(3);
    expect(over.senses.filter((brief) => brief.working)).toHaveLength(4);
    expect(over.senses.filter((brief) => !brief.working)).toHaveLength(BRIEF_COUNT - 3 - 4);
  });
});

describe("the instructions for a Mate's own Body (A Mate knows its Body)", () => {
  const briefs = capabilityBriefs([transcript, frames, look, speaker, lights], calm);

  it("gives a Body the Your Body section, with forItself in the actions section and the Speaking aloud section for a speaker", () => {
    const text = mateSystem(briefs);
    expect(text).toContain("Your Body: mate.senses, mate.actions and mate.others describe everything your device has.");
    expect(text).toContain("A limit is real: don't try what a limit rules out");
    expect(text).toContain("This is your Body as it is now, and it outranks what you remember, what you said before, and how you picture yourself");
    expect(text).toContain("propose.forItself true");
    expect(text).toContain("Speaking aloud: sayAloud is said through your device's speaker to the people near it");
    expect(text).toContain("say is only in the channel, and the room does not hear it.");
    expect(text).toContain("Never read your channel conversation aloud.");
    expect(text.indexOf("Your Body:")).toBeLessThan(text.indexOf("Pictures:"));
    expect(text.indexOf("Actions:")).toBeLessThan(text.indexOf("Speaking aloud:"));
  });

  it("leaves out Speaking aloud without a speaker, the actions section with only a speaker, and Your Body with no Body", () => {
    expect(mateSystem({ ...briefs, actions: briefs.actions.filter((action) => action.sayAloud !== true) })).not.toContain("Speaking aloud:");
    const speakOnly = mateSystem({ senses: [], actions: briefs.actions.filter((action) => action.sayAloud === true) });
    expect(speakOnly).toContain("Speaking aloud:");
    expect(speakOnly).not.toContain("Actions: you may propose");
    expect(mateSystem({ senses: [], actions: [] })).not.toContain("Your Body:");
    expect(mateSystem({ senses: [], actions: [], others: briefs.others })).toContain("Your Body:");
  });

  it("names no device, verb or Mate", () => {
    const text = mateSystem(briefs) + THINK_SYSTEM;
    for (const word of ["roomba", "respeaker", "camera", "dock", "moulder", "scullery"]) expect(text.toLowerCase()).not.toContain(word);
  });
});
