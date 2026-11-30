import type { ConverseCommand } from "@aws-sdk/client-bedrock-runtime";
import fc from "fast-check";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import {
  BedrockChannelModel,
  collectModelUsage,
  chooseSpeaker,
  collectValidatorRescues,
  scaleUrge,
  SPEAK_THRESHOLD,
  evaluateTrigger,
  type ModelCallUsage,
  mentionedMates,
  mateSystem,
  mateTurnSchema,
  thinkSchema,
  THINK_SYSTEM,
  URGE_STEP_VALUES,
  URGE_STEPS,
  validateDirectorChoice,
  validateMateTurn,
  validateConsolidation,
  validateEstablished,
  validateReflection,
  validateSummary,
  validateThought,
  type DirectorInput,
  type ThoughtInput,
  type MateTurnInput,
  type ConsolidationInput,
  type EstablishInput,
  type ReflectionInput,
  type ValidatorRescue,
} from "./channel.js";

const humidity = { name: "tuya.reading.humidity", kind: "read", trigger: { kind: "threshold" as const, below: 20, above: 80 } };
const motion = { name: "onvif.event-observation", kind: "read", trigger: { kind: "event" as const, summary: "Motion in view." } };
const still = { name: "rtsp.frame-observation", kind: "read" };

const crew = [
  { id: "moulder", name: "Moulder", identitySummary: "Suspicious.", body: "Moulder's chassis", senses: [], actions: [] },
  { id: "deep-focus", name: "Deep Focus", identitySummary: "Terse.", body: "Deck cam", senses: [], actions: [] },
];
const turnInput: MateTurnInput = {
  world: { name: "Cottage", description: "" },
  scenario: "",
  situation: "",
  facts: [],
  mate: { ...crew[0]!, traits: [], recurringConcerns: [], establishedFacts: [], beliefs: [], goals: [], feelings: [], memories: [], latestReports: [] },
  crew: [crew[1]!],
  recent: [],
  wake: "trigger",
  actsOnItsOwn: false,
  sensed: { id: "o1", source: "Moulder's chassis", at: "2026-11-07T00:00:00.000Z", summary: "Stuck.", image: new Uint8Array([1]) },
};

describe("triggers", () => {
  it("fires on registry events, and on readings outside the bounds", () => {
    expect(evaluateTrigger({ observationType: "onvif.event-observation", fact: {} }, null, [motion]))
      .toEqual({ fires: true, capability: "onvif.event-observation", reason: "Motion in view.", transition: "event" });
    expect(evaluateTrigger({ observationType: "reading", fact: { capability: "tuya.reading.humidity", value: 86 } }, null, [humidity]).fires).toBe(true);
    expect(evaluateTrigger({ observationType: "reading", fact: { capability: "tuya.reading.humidity", value: 15 } }, null, [humidity]).fires).toBe(true);
    expect(evaluateTrigger({ observationType: "reading", fact: { capability: "tuya.reading.humidity", value: 55 } }, null, [humidity]).fires).toBe(false);
  });

  it("never fires on capabilities the registry does not declare as triggers", () => {
    expect(evaluateTrigger({ observationType: "rtsp.frame-observation", fact: {} }, null, [still]).fires).toBe(false);
    expect(evaluateTrigger({ observationType: "unknown", fact: {} }, null, [motion]).fires).toBe(false);
  });

  it("follows the owner's changes to the defaults", () => {
    const reading = { observationType: "reading", fact: { capability: "tuya.reading.humidity", value: 86 } };
    expect(evaluateTrigger(reading, null, [humidity], { "tuya.reading.humidity": { above: 90 } }).fires).toBe(false);
    expect(evaluateTrigger(reading, null, [humidity], { "tuya.reading.humidity": { enabled: false } }).reason).toBe("Turned off by the owner.");
  });
});

describe("the Channel", () => {
  it("finds Mates named in a message as whole words", () => {
    expect(mentionedMates("Deep Focus, what's on the deck? moulder too.", crew)).toEqual(["moulder", "deep-focus"]);
    expect(mentionedMates("Moulders everywhere", crew)).toEqual([]);
  });

  it("keeps a Mate's turn to real crew, never itself, and its own picture only", () => {
    expect(validateMateTurn({ say: " Stuck again. ", addressMateIds: ["deep-focus", "moulder", "nobody"], showImage: true, picture: " The sunroom rug. " }, turnInput))
      .toEqual({ say: "Stuck again.", addressMateIds: ["deep-focus"], showImage: true, picture: "The sunroom rug.", propose: null });
    expect(validateMateTurn({ say: "", addressMateIds: ["deep-focus"], showImage: true, picture: "The rug." }, turnInput))
      .toEqual({ say: null, addressMateIds: [], showImage: false, picture: null, propose: null });
    const unsensed: MateTurnInput = { ...turnInput };
    delete (unsensed as { sensed?: unknown }).sensed;
    expect(validateMateTurn({ say: "Hm.", addressMateIds: [], showImage: true }, unsensed).showImage).toBe(false);

    // A Mate proposes only its own actions, within bounds, and only while saying something.
    const run = "local.action.bounded-start-stop";
    const withRun: MateTurnInput = { ...turnInput, mate: { ...turnInput.mate, actions: [{
      what: "Short run.", working: true, id: run,
      settings: { seconds: { type: "number", min: 10, max: 120, default: 45 } },
    }] } };
    // Settings go through as given, a number written as digits becomes a number, and nothing is clamped: the database checks them.
    expect(validateMateTurn({ say: "Let me look.", addressMateIds: [], showImage: false, propose: { action: run, settings: [{ name: "seconds", value: "600" }] } }, withRun).propose)
      .toEqual({ action: run, settings: { seconds: 600 } });
    expect(validateMateTurn({ say: "Let me look.", addressMateIds: [], showImage: false, propose: { action: run, settings: [] } }, withRun).propose)
      .toEqual({ action: run, settings: {} });
    expect(validateMateTurn({ say: "Let me look.", addressMateIds: [], showImage: false, propose: { action: "onvif.ptz-control", seconds: 30 } }, withRun).propose)
      .toBeNull();
    expect(validateMateTurn({ say: "", addressMateIds: [], showImage: false, propose: { action: run, seconds: 30 } }, withRun).propose).toBeNull();
    expect(validateMateTurn({ say: "Hm.", addressMateIds: [], showImage: false, propose: { action: "", seconds: 30 } }, withRun).propose).toBeNull();
  });

  it("keeps the Director's choice to a real Mate", () => {
    const input: DirectorInput = { world: { name: "", description: "" }, scenario: "", situation: "", crew, recent: [], actsOnItsOwn: false };
    expect(validateDirectorChoice({ mateId: "deep-focus", request: " Check the rail. " }, input))
      .toEqual({ mateId: "deep-focus", request: "Check the rail." });
    expect(validateDirectorChoice({ mateId: "", request: "Anything" }, input)).toEqual({ mateId: null, request: null });
  });

  it("keeps the first value for a setting, counts more than 8 settings once, and leaves bounded movement its own seconds", () => {
    const run = "local.action.bounded-start-stop";
    const withRun: MateTurnInput = { ...turnInput, mate: { ...turnInput.mate, actions: [{ what: "Short run.", working: true, id: run }] } };
    const turn = (settings: unknown) => ({ say: "Go.", addressMateIds: [], showImage: false, propose: { action: run, settings } });
    expect(validateMateTurn(turn([{ name: "seconds", value: "30" }, { name: "seconds", value: "90" }, { name: "mode", value: "fast" }]), withRun).propose)
      .toEqual({ action: run, settings: { seconds: "30", mode: "fast" } });
    const heard: string[] = [];
    const many = Array.from({ length: 10 }, (_, index) => ({ name: `s${index}`, value: String(index) }));
    const kept = validateMateTurn(turn(many), withRun, (what) => heard.push(what)).propose;
    expect(Object.keys(kept?.settings ?? {})).toHaveLength(8);
    expect(heard).toHaveLength(1);
    expect(validateMateTurn(turn("nonsense"), withRun).propose).toEqual({ action: run, settings: {} });
  });

  it("reports what it rescued from a Mate's turn and a Director's choice, once each", () => {
    const heard: string[] = [];
    const note = (what: string) => heard.push(what);
    const run = "local.action.bounded-start-stop";
    const withRun: MateTurnInput = { ...turnInput, mate: { ...turnInput.mate, actions: [{ what: "Short run.", working: true, id: run }] } };
    const unsensed: MateTurnInput = { ...withRun };
    delete (unsensed as { sensed?: unknown }).sensed;
    expect(validateMateTurn({ say: "Go.", addressMateIds: ["deep-focus", "moulder", "nobody"], showImage: true, propose: { action: run, settings: [{ name: "seconds", value: "600" }] } }, unsensed, note))
      .toEqual(validateMateTurn({ say: "Go.", addressMateIds: ["deep-focus", "moulder", "nobody"], showImage: true, propose: { action: run, settings: [{ name: "seconds", value: "600" }] } }, unsensed));
    expect(heard).toEqual(["addressed 2 who are not another crew member", "showed a picture it had not sensed"]);
    heard.length = 0;
    validateMateTurn({ say: "", addressMateIds: [], showImage: false, propose: { action: run, seconds: 30 } }, withRun, note);
    validateMateTurn({ say: "Hm.", addressMateIds: [], showImage: false, propose: { action: "onvif.ptz-control", seconds: 30 } }, withRun, note);
    validateMateTurn({ say: "Fine.", addressMateIds: ["deep-focus"], showImage: false, propose: { action: "", seconds: 30 } }, withRun, note);
    expect(heard).toEqual(["proposed an action without saying anything", "proposed onvif.ptz-control, which is not one of its own actions"]);
    heard.length = 0;
    const input: DirectorInput = { world: { name: "", description: "" }, scenario: "", situation: "", crew, recent: [], actsOnItsOwn: false };
    validateDirectorChoice({ mateId: "nobody", request: "Look." }, input, note);
    validateDirectorChoice({ mateId: "", request: "" }, input, note);
    validateDirectorChoice({ mateId: "deep-focus", request: "r".repeat(400) }, input, note);
    expect(heard).toEqual(["chose someone who is not in the crew", "request clamped to 300 characters"]);
  });

  it("asks Bedrock for a structured turn and shows the Mate its own picture", async () => {
    const commands: ConverseCommand[] = [];
    const reply = (body: unknown) => ({ output: { message: { content: [{ text: JSON.stringify(body) }] } } });
    const client = {
      send: async (command: ConverseCommand) => {
        commands.push(command);
        return commands.length === 1
          ? reply({ say: "My bumper is engaged. Something is under the couch.", addressMateIds: ["deep-focus"], showImage: false })
          : reply({ mateId: "moulder", request: "" });
      },
    };
    const model = new BedrockChannelModel({ region: "us-east-1", mateModelId: "mate-model", directorModelId: "director-model", client });
    const turn = await model.speak(turnInput);
    expect(turn).toEqual({ say: "My bumper is engaged. Something is under the couch.", addressMateIds: ["deep-focus"], showImage: false, picture: null, propose: null });
    const speakRequest = commands[0]!.input;
    expect(speakRequest.modelId).toBe("mate-model");
    expect(speakRequest.messages?.[0]?.content?.some((block) => "image" in block && block.image !== undefined)).toBe(true);
    expect(JSON.stringify(speakRequest.messages?.[0]?.content?.[0])).not.toContain("\"image\"");

    const choice = await model.next({ world: { name: "", description: "" }, scenario: "", situation: "", crew, recent: [], actsOnItsOwn: false });
    expect(choice).toEqual({ mateId: "moulder", request: null });
    expect(commands[1]!.input.modelId).toBe("director-model");
  });

  it("reports each call's usage only to the work that made it, failed calls too", async () => {
    let fail = false;
    const client = {
      send: async () => {
        if (fail) throw new Error("throttled");
        return { output: { message: { content: [{ text: JSON.stringify({ mateId: null, request: "" }) }] } }, usage: { inputTokens: 900, outputTokens: 12 } };
      },
    };
    const model = new BedrockChannelModel({ region: "us-east-1", mateModelId: "mate-model", directorModelId: "director-model", client });
    const input = { world: { name: "", description: "" }, scenario: "", situation: "", crew, recent: [], actsOnItsOwn: false };
    const first: ModelCallUsage[] = [];
    const second: ModelCallUsage[] = [];
    // Two jobs at once: each sees only its own call.
    await Promise.all([collectModelUsage(first, () => model.next(input)), collectModelUsage(second, () => model.next(input))]);
    expect(first).toEqual([{ modelId: "director-model", inputTokens: 900, outputTokens: 12, elapsedMs: expect.any(Number) }]);
    expect(second).toHaveLength(1);

    fail = true;
    const failed: ModelCallUsage[] = [];
    await expect(collectModelUsage(failed, () => model.next(input))).rejects.toThrow("throttled");
    expect(failed).toEqual([{ modelId: "director-model", inputTokens: null, outputTokens: null, elapsedMs: expect.any(Number) }]);
    // A call made outside any collecting work is reported to nobody.
    await expect(model.next(input)).rejects.toThrow("throttled");
    expect([...first, ...second, ...failed]).toHaveLength(3);
  });
});

describe("growing a Mate's inner life", () => {
  const input: ReflectionInput = {
    world: { name: "Cottage", description: "" },
    scenario: "",
    situation: "",
    mate: { name: "Moulder", identitySummary: "Suspicious.", traits: [], beliefs: [], goals: [], feelings: [], memories: [] },
    others: ["Scullery", "Deep Focus"],
    lines: [],
    exchange: { observations: [], lines: [], readings: [], members: [{ memberUserId: "u1", name: "Owner" }] },
    held: [{ id: "held-1", account: "Something large crossed the deck." }],
  };

  it("keeps a reflection small, well-formed, and about Mates who exist", () => {
    const reflection = validateReflection({
      beliefs: [
        ...Array.from({ length: 8 }, (_, index) => ({ summary: `Belief ${index}`, disposition: "supported" })),
      ].concat([{ summary: "", disposition: "suspected" }]),
      goals: ["a", "b", "c", "d"],
      feelings: [
        { about: "scullery", summary: "Fair, if tiresome." },
        { about: "Scullery", summary: "A second feeling about her." },
        { about: "The owner", summary: "Not a Mate." },
      ],
      decision: { reason: "Nothing new.", sameAs: "", keep: { account: "  ", take: "", importance: 3, about: [], sources: [] } },
    }, input);
    expect(reflection.beliefs).toHaveLength(6);
    expect(reflection.goals).toEqual(["a", "b", "c"]);
    expect(reflection.feelings).toEqual([{ about: "Scullery", summary: "Fair, if tiresome." }]);
    expect(reflection.decision).toEqual({ reason: "Nothing new.", sameAs: null, keep: null, people: [] });
    expect(validateReflection({ beliefs: [{ summary: "Odd", disposition: "certain" }] }, input).beliefs)
      .toEqual([{ summary: "Odd", disposition: "unresolved" }]);
  });

  it("updates a held belief by id, and treats an id it does not hold as a new belief", () => {
    const heard: string[] = [];
    const held = { ...input, mate: { ...input.mate, beliefs: [{ id: "b-1", summary: "It walks by.", disposition: "supported" as const }] } };
    const beliefs = validateReflection({ beliefs: [
      { id: " b-1 ", summary: "It walks by at dusk.", disposition: "supported" },
      { id: "b-9", summary: "Made-up id.", disposition: "suspected" },
      { id: "", summary: "New.", disposition: "suspected" },
    ], decision: { reason: "Nothing new.", sameAs: "", keep: { account: "" } } }, held, (what) => heard.push(what)).beliefs;
    expect(beliefs).toEqual([
      { id: "b-1", summary: "It walks by at dusk.", disposition: "supported" },
      { summary: "Made-up id.", disposition: "suspected" },
      { summary: "New.", disposition: "suspected" },
    ]);
    expect(heard).toEqual(["a belief named an id it does not hold, so it was added as new"]);
  });

  it("reports each rescue once without changing what it returns", () => {
    const heard: string[] = [];
    const note = (what: string) => heard.push(what);
    const raw = {
      beliefs: [{ summary: "Odd", disposition: "certain" }, ...Array.from({ length: 6 }, (_, index) => ({ summary: `B${index}`, disposition: "supported" }))],
      goals: ["a", "b", "c", "d"],
      feelings: [{ about: "scullery", summary: "Fair." }, { about: "Scullery", summary: "Again." }, { about: "The owner", summary: "Not a Mate." }],
      decision: { reason: "It mattered.", sameAs: "", keep: { account: "x".repeat(600), take: "Odd. Very odd. Quite odd.", importance: 7, about: ["deck"], sources: [] } },
    };
    expect(validateReflection(raw, input, note)).toEqual(validateReflection(raw, input));
    expect(heard).toEqual([
      'belief disposition "certain" became unresolved', "1 beliefs over the limit of 6 dropped", "1 goals over the limit of 3 dropped",
      'a feeling about "The owner", who is not another Mate, dropped', "1 repeated feelings about the same Mate dropped",
      "account clamped to 500 characters", "take shortened to two sentences of at most 300 characters", "importance 7 became 5",
    ]);
    heard.length = 0;
    expect(validateReflection({ beliefs: [{ summary: "Fine", disposition: "supported" }], goals: [], feelings: [], decision: { reason: "Kept.", sameAs: "held-1", keep: { account: "Kept.", take: "", importance: 3, about: [], sources: [] } } }, input, note).decision.keep?.account)
      .toBe("Kept.");
    expect(heard).toEqual([]);
    expect(() => validateSummary("y".repeat(5_000), note)).not.toThrow();
    expect(heard).toEqual(["summary clamped to 4000 characters"]);
  });

  it("collects the rescues of each model call, with the call and model, only for work that asks", async () => {
    const reply = (body: unknown) => ({ output: { message: { content: [{ text: JSON.stringify(body) }] } } });
    const client = { send: async () => reply({ mateId: "nobody", request: "" }) };
    const model = new BedrockChannelModel({ region: "us-east-1", mateModelId: "mate-model", directorModelId: "director-model", client });
    const director = { world: { name: "", description: "" }, scenario: "", situation: "", crew: [], recent: [], actsOnItsOwn: false };
    const rescues: ValidatorRescue[] = [];
    await collectValidatorRescues(rescues, () => model.heartbeat(director));
    expect(rescues).toEqual([{ call: "heartbeat", modelId: "director-model", what: "chose someone who is not in the crew" }]);
    await model.heartbeat(director);
    expect(rescues).toHaveLength(1);
  });

  it("refuses an empty summary", () => {
    expect(validateSummary({ summary: "  Quiet.  " })).toBe("Quiet.");
    expect(() => validateSummary({ summary: "" })).toThrow();
  });
});

describe("memory instructions", () => {
  it("name no Mate, World, or device", async () => {
    const { REFLECTION_SYSTEM } = await import("./channel.js");
    for (const name of ["Moulder", "Scullery", "Deep Focus", "Roomba", "Braava", "Tapo", "Dead Reckoning", "Yamanakako", "Cottage"]) {
      expect(REFLECTION_SYSTEM.toLowerCase()).not.toContain(name.toLowerCase());
    }
  });
});

describe("what a reflection says about members", () => {
  it("drops what it learned about someone who did not speak in the Exchange", () => {
    const input: ReflectionInput = {
      world: { name: "Cottage", description: "" }, scenario: "", situation: "",
      mate: { name: "Moulder", identitySummary: "", traits: [], beliefs: [], goals: [], feelings: [], memories: [] },
      others: [], lines: [], held: [],
      exchange: { observations: [], lines: [], readings: [], members: [{ memberUserId: "u1", name: "Owner" }] },
    };
    const heard: string[] = [];
    const decision = validateReflection({ decision: { reason: "r", sameAs: "", keep: { account: "" }, people: [
      { memberUserId: "u1", learned: "Lives here.", sources: [{ kind: "told_by_member", ids: ["l1"] }] },
      { memberUserId: "u2", learned: "Invented.", sources: [] },
    ] } }, input, (what) => heard.push(what)).decision;
    expect(decision.people).toEqual([{ memberUserId: "u1", learned: "Lives here.", sources: [{ kind: "told_by_member", ids: ["l1"] }] }]);
    expect(heard).toEqual(["something learned about someone who did not speak in the Exchange dropped"]);
  });
});

describe("what an exchange establishes for the World", () => {
  const input: EstablishInput = {
    world: { name: "Cottage", description: "" }, scenario: "", lines: [],
    exchange: { observations: [], lines: [], readings: [] },
    facts: [{ id: "f1", statement: "The shelf is by the window." }],
  };

  it("keeps at most three additions and retirements only of held facts, with a reason", () => {
    const heard: string[] = [];
    const sources = [{ kind: "sensed", ids: ["o1"] }];
    const result = validateEstablished({
      add: [1, 2, 3, 4].map((n) => ({ statement: `Fact ${n}`, sources })).concat([{ statement: "  ", sources }]),
      retire: [{ id: "f1", reason: "Moved.", sources }, { id: "nope", reason: "x", sources }, { id: "f1", reason: " ", sources }],
    }, input, (what) => heard.push(what));
    expect(result.add.map((fact) => fact.statement)).toEqual(["Fact 1", "Fact 2", "Fact 3"]);
    expect(result.retire).toEqual([{ id: "f1", reason: "Moved.", sources }]);
    expect(heard).toEqual(["1 facts over the limit of 3 dropped", "retired a fact it does not hold", "retired a fact without a reason"]);
    expect(validateEstablished("nonsense", input)).toEqual({ add: [], retire: [] });
  });

  it("is told not to add guesses, and names no Mate, World, or device", async () => {
    const { ESTABLISH_SYSTEM } = await import("./channel.js");
    expect(ESTABLISH_SYSTEM).toContain("Never add a guess");
    for (const name of ["Moulder", "Scullery", "Deep Focus", "Roomba", "Braava", "Tapo", "Dead Reckoning", "Yamanakako", "Cottage"]) {
      expect(ESTABLISH_SYSTEM.toLowerCase()).not.toContain(name.toLowerCase());
    }
  });
});

describe("what a Consolidation may say", () => {
  const input: ConsolidationInput = {
    world: { name: "Cottage", description: "" },
    mate: { name: "Moulder", identitySummary: "", traits: [] },
    memories: ["m1", "m2", "m3"].map((id) => ({ id, account: id, take: "", importance: 3, about: [], from: "x", to: "y", kinds: [], createdAt: "z" })),
    unconsolidated: ["m1"],
    beliefs: [{ id: "b1", summary: "S.", disposition: "supported", formedFrom: [] }],
  };

  it("keeps only ids the Mate holds, and says what it dropped", () => {
    const heard: string[] = [];
    const result = validateConsolidation({
      beliefs: [
        { id: "b1", summary: "Firmer.", disposition: "supported", formedFrom: ["m1", "m9"] },
        { id: "b9", summary: "New.", disposition: "certain", formedFrom: ["m2"] },
        { id: "", summary: "No evidence.", disposition: "supported", formedFrom: ["m9"] },
      ],
      merge: [{ keep: "m1", retire: ["m2", "m1", "m9"] }, { keep: "m9", retire: ["m2"] }],
      lower: [{ id: "m1", importance: 9 }, { id: "m9", importance: 1 }],
      contradicted: [{ beliefId: "b1", byMemoryIds: ["m3"], take: " Wrong. " }, { beliefId: "b9", byMemoryIds: ["m3"], take: "x" }],
    }, input, (what) => heard.push(what));
    expect(result.beliefs).toEqual([
      { id: "b1", summary: "Firmer.", disposition: "supported", formedFrom: ["m1"] },
      { id: null, summary: "New.", disposition: "unresolved", formedFrom: ["m2"] },
    ]);
    expect(result.merge).toEqual([{ keep: "m1", retire: ["m2"] }]);
    expect(result.lower).toEqual([{ id: "m1", importance: 5 }]);
    expect(result.contradicted).toEqual([{ beliefId: "b1", byMemoryIds: ["m3"], take: "Wrong." }]);
    expect(heard.length).toBeGreaterThan(3);
    expect(validateConsolidation("nonsense", input)).toEqual({ beliefs: [], mergeBeliefs: [], merge: [], lower: [], contradicted: [] });
  });

  it("keeps a belief merge only between beliefs the Mate holds", () => {
    const heard: string[] = [];
    const result = validateConsolidation({
      mergeBeliefs: [{ keep: "b1", retire: ["b1", "b9"] }, { keep: "b9", retire: ["b1"] }, { keep: "b1", retire: ["b1"] }],
    }, { ...input, beliefs: [...input.beliefs, { id: "b2", summary: "T.", disposition: "supported", formedFrom: [] }] }, (what) => heard.push(what));
    expect(result.mergeBeliefs).toEqual([]);
    expect(heard).toContain("a belief merge kept a belief it does not hold");
    expect(validateConsolidation({ mergeBeliefs: [{ keep: "b1", retire: ["b2"] }] },
      { ...input, beliefs: [...input.beliefs, { id: "b2", summary: "T.", disposition: "supported", formedFrom: [] }] }).mergeBeliefs)
      .toEqual([{ keep: "b1", retire: ["b2"] }]);
  });

  it("is told to merge memories and beliefs that say the same thing in different words", async () => {
    const { CONSOLIDATE_SYSTEM } = await import("./channel.js");
    expect(CONSOLIDATE_SYSTEM).toContain("even when they are worded differently");
    expect(CONSOLIDATE_SYSTEM).toContain("Duplicate beliefs are merged, never contradicted");
  });

  it("is told not to change the character, and names no Mate, World, or device", async () => {
    const { CONSOLIDATE_SYSTEM } = await import("./channel.js");
    expect(CONSOLIDATE_SYSTEM).toContain("personality is not yours to change");
    for (const name of ["Moulder", "Scullery", "Deep Focus", "Roomba", "Braava", "Tapo", "Dead Reckoning", "Yamanakako", "Cottage"]) {
      expect(CONSOLIDATE_SYSTEM.toLowerCase()).not.toContain(name.toLowerCase());
    }
  });
});

const thoughtInput: ThoughtInput = {
  world: { name: "Cottage", description: "" },
  scenario: "",
  situation: "",
  facts: [],
  mate: {
    ...crew[0]!, traits: [], recurringConcerns: [], establishedFacts: [], beliefs: [], goals: [], feelings: [], latestReports: [],
    memories: [{ id: "mem-1", text: "Something large used the east rail.", from: ["seen"] }],
  },
  crew: [crew[1]!],
  recent: [{ id: "line-1", speaker: "Deep Focus", kind: "mate", text: "02:14. Movement, east rail.", at: "2026-11-07T00:00:00.000Z" }],
  perception: { id: "obs-1", kind: "sensed", at: "2026-11-07T00:00:00.000Z", source: "Moulder's chassis", summary: "Stuck." },
  lastSaid: null,
};

describe("a Thought", () => {
  const given = ["obs-1", "line-1", "mem-1"];

  // Property 1: A Thought keeps a citation only when it is among the ids the Mate was given
  it("keeps a citation only when it is among the ids the Mate was given, and counts each dropped one", () => {
    fc.assert(fc.property(fc.array(fc.oneof(fc.constantFrom(...given), fc.string()), { maxLength: 12 }), (cites) => {
      const heard: string[] = [];
      const thought = validateThought({ urge: "new", importance: 3, reason: "r", text: "t", cites }, thoughtInput, (what) => heard.push(what));
      expect(thought).not.toBeNull();
      expect(thought!.cites.every((id) => given.includes(id))).toBe(true);
      expect(new Set(thought!.cites)).toEqual(new Set(cites.filter((id) => given.includes(id))));
      expect(heard).toHaveLength(cites.filter((id) => !given.includes(id)).length);
    }));
  });

  it("may cite a reading of its own Body it was given as unreported, and not one it was not given", () => {
    const input: ThoughtInput = { ...thoughtInput, unreported: [{ id: "r-1", source: "Deck cam", at: "Sat 7 Nov 09:00", summary: "A deer." }] };
    const heard: string[] = [];
    const thought = validateThought({ urge: "new", importance: 3, reason: "r", text: "t", cites: ["r-1", "r-2"] }, input, (what) => heard.push(what));
    expect(thought!.cites).toEqual(["r-1"]);
    expect(heard).toHaveLength(1);
  });
});

describe("the instructions for a Thought and a line", () => {
  // A Body with every kind of ability, so the line's instructions hold every section.
  const everything = mateSystem({
    senses: [{ what: "Pictures", working: true, takesPictures: true }], actions: [{ what: "Go", working: true, id: "go" }], movement: {},
  });
  const GENRE_WORDS = ["lightning", "haunt", "paranormal", "investigat", "genre", "in a story", "a story"];
  const FIXED_NAMES = ["Roomba", "Braava", "Tapo", "Yamanakako", "cottage"];

  function collectWorldWords(): string[] {
    const root = path.resolve(__dirname, "../../..");
    const words = new Set<string>();
    const addName = (v: unknown) => { if (typeof v === "string" && v.length > 0) words.add(v); };
    const extractWorld = (world: Record<string, unknown>) => {
      addName(world.name);
      if (Array.isArray(world.mates)) {
        for (const m of world.mates) {
          addName(m.name);
          addName(m.device);
        }
      }
      if (Array.isArray(world.devices)) {
        for (const d of world.devices) addName(d.alias);
      }
    };

    const scenesDir = path.join(root, "apps/api/scripts/scenes");
    for (const file of fs.readdirSync(scenesDir).filter(f => f.endsWith(".json"))) {
      const scene = JSON.parse(fs.readFileSync(path.join(scenesDir, file), "utf-8"));
      if (typeof scene.world === "string") {
        const ws = JSON.parse(fs.readFileSync(path.join(root, scene.world), "utf-8"));
        extractWorld(ws);
      } else if (scene.world && typeof scene.world === "object") {
        extractWorld(scene.world);
      }
    }
    const wsDir = path.join(root, "workspaces");
    for (const file of fs.readdirSync(wsDir).filter(f => f.endsWith(".json"))) {
      const ws = JSON.parse(fs.readFileSync(path.join(wsDir, file), "utf-8"));
      extractWorld(ws);
    }
    return [...words];
  }

  /** Whole-word matching for names, substring matching for genre words / prefixes. */
  function worldWordsIn(text: string, nameWords: string[], substringWords: string[]): string[] {
    const found: string[] = [];
    for (const word of nameWords) {
      if (new RegExp(`\\b${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(text)) found.push(word);
    }
    const lower = text.toLowerCase();
    for (const word of substringWords) {
      if (lower.includes(word.toLowerCase())) found.push(word);
    }
    return found;
  }

  const allNameWords = [...collectWorldWords(), ...FIXED_NAMES];

  it("name no genre and no World-specific word", () => {
    for (const [name, text] of [["THINK_SYSTEM", THINK_SYSTEM], ["mateSystem", everything]] as const) {
      expect(worldWordsIn(text, allNameWords, GENRE_WORDS), `${name} contains world/genre words`).toEqual([]);
    }
  });

  it("worldWordsIn catches a whole-word name", () => {
    expect(worldWordsIn("Moulder says hello", allNameWords, GENRE_WORDS)).toEqual(["Moulder"]);
  });

  it("worldWordsIn catches a genre prefix", () => {
    expect(worldWordsIn("an investigation", allNameWords, GENRE_WORDS)).toEqual(["investigat"]);
  });

  it("the combined list covers every word the original test checked", () => {
    const original = ["Moulder", "Scullery", "Deep Focus", "Roomba", "Braava", "Tapo",
      "Dead Reckoning", "Yamanakako", "cottage", "lightning", "haunt", "paranormal",
      "investigat", "genre", "in a story", "a story"];
    const combined = new Set([...allNameWords.map(w => w.toLowerCase()), ...GENRE_WORDS.map(w => w.toLowerCase())]);
    for (const word of original) expect(combined, `missing "${word}"`).toContain(word.toLowerCase());
  });

  it("carry the interpret, told, and nothing-invented rule, and take tone from the World's configuration", () => {
    for (const text of [THINK_SYSTEM, everything]) {
      expect(text).toContain("A reading is not words to repeat: interpret it with everything else you know.");
      expect(text).toContain("when there is a picture, decide from the picture");
      expect(text).toContain("Never state a reading, sense, time, event or picture content that nothing you were given contains");
      expect(text).toContain("State what others said as told by them.");
      expect(text).toContain("from the World's description and Scenario");
    }
  });

  it("tell a Mate that a proposal is a request, not something already happening", () => {
    expect(everything).toContain("what you are asking for and why, never its settings' numbers or units: it is not happening until it runs.");
  });

  it("keep a Mate from claiming its device's changes as its own choice", () => {
    expect(everything).toContain("a change your device reports with no request of yours behind it was made by someone or something else");
  });

  it("leave staying silent to the Thought, not the line", () => {
    expect(everything).not.toMatch(/stay silent|empty say/u);
  });
});

describe("the Thought step", () => {
  const reply = (body: unknown) => ({ output: { message: { content: [{ text: JSON.stringify(body) }] } } });
  const modelWith = (commands: ConverseCommand[], body: unknown) => new BedrockChannelModel({
    region: "us-east-1", mateModelId: "mate-model", directorModelId: "director-model",
    client: { send: async (command: ConverseCommand) => { commands.push(command); return reply(body); } },
  });

  it("makes one call to the Mate's model, keeps a low Urge as it is, and makes no call to write a line", async () => {
    const commands: ConverseCommand[] = [];
    const model = modelWith(commands, { text: "Stuck again.", urge: "nothing", importance: 2, reason: "Nothing new.", cites: ["obs-1"] });
    const thought = await model.think(thoughtInput);
    expect(thought).toEqual({ urgeStep: "nothing", urge: 0.1, importance: 2, reason: "Nothing new.", text: "Stuck again.", cites: ["obs-1"] });
    expect(commands).toHaveLength(1);
    expect(commands[0]!.input.modelId).toBe("mate-model");
    expect(JSON.stringify(commands[0]!.input.system)).toContain("You are given one perception");
  });

  it("gives the Mate a picture it perceived, and never writes the picture bytes into the text", async () => {
    const commands: ConverseCommand[] = [];
    const model = modelWith(commands, { text: "A frame.", urge: "new", importance: 3, reason: "r", cites: [] });
    await model.think({ ...thoughtInput, perception: { ...thoughtInput.perception, image: new Uint8Array([1, 2]) } });
    const content = commands[0]!.input.messages?.[0]?.content ?? [];
    expect(content.some((block) => "image" in block && block.image !== undefined)).toBe(true);
    expect(JSON.stringify(content[0])).not.toContain("\"image\"");
  });

  it("repairs a malformed Thought and counts each repair", async () => {
    const rescues: ValidatorRescue[] = [];
    const model = modelWith([], { text: "  Hm.  ", urge: 7, importance: "high", reason: "", cites: ["nope", "obs-1"] });
    const thought = await collectValidatorRescues(rescues, () => model.think(thoughtInput));
    expect(thought).toEqual({ urgeStep: "nothing", urge: 0.1, importance: 3, reason: "No reason was given.", text: "Hm.", cites: ["obs-1"] });
    expect(rescues.every((rescue) => rescue.call === "think" && rescue.modelId === "mate-model")).toBe(true);
    expect(rescues.map((rescue) => rescue.what)).toEqual([
      "urge 7 is not one of the four steps, so it became nothing", "importance was missing, so it became 3", "the thought gave no reason", "cited \"nope\", which it was not given",
    ]);
  });

  it("drops a Thought that says nothing, and counts it", () => {
    const heard: string[] = [];
    expect(validateThought({ urge: "new_and_matters_now", importance: 5, reason: "r", text: "  ", cites: [] }, thoughtInput, (what) => heard.push(what))).toBeNull();
    expect(validateThought("not an object", thoughtInput, (what) => heard.push(what))).toBeNull();
    expect(heard).toEqual(["the thought said nothing, so it was dropped", "the thought was not an object, so it was dropped"]);
  });

  it("clamps importance, turns an unknown Urge into nothing, and keeps what is in range", () => {
    expect(validateThought({ urge: -2, importance: 9, reason: "r", text: "t", cites: ["mem-1", "line-1"] }, thoughtInput))
      .toEqual({ urgeStep: "nothing", urge: 0.1, importance: 5, reason: "r", text: "t", cites: ["mem-1", "line-1"] });
    expect(validateThought({ urge: "new", importance: 1, reason: "r", text: "t" }, thoughtInput)).toMatchObject({ urgeStep: "new", urge: 0.7, importance: 1, cites: [] });
  });
});

describe("who speaks for a Perception", () => {
  const mates = ["a", "b", "c", "d"];
  const thoughts = fc.array(fc.record({ mateId: fc.constantFrom(...mates), urge: fc.double({ min: 0, max: 1, noNaN: true }), talk: fc.double({ min: 0.5, max: 1.5, noNaN: true }) }), { maxLength: 6 })
    .map((items) => [...new Map(items.map((item) => [item.mateId, { mateId: item.mateId, scaledUrge: scaleUrge(item.urge, item.talk) }])).values()]);

  // Property 3: A Mate speaks exactly when its scaled Urge is the highest and reaches the Speak_Threshold
  it("picks the highest scaled Urge when it reaches the Speak_Threshold, and no one otherwise", () => {
    fc.assert(fc.property(thoughts, (held) => {
      const speaker = chooseSpeaker(held);
      const top = Math.max(-1, ...held.map((thought) => thought.scaledUrge));
      if (top < SPEAK_THRESHOLD) {
        expect(speaker).toBeNull();
        return;
      }
      const chosen = held.find((thought) => thought.mateId === speaker)!;
      expect(chosen.scaledUrge).toBe(top);
      // The same scaled Urge is ordered by Mate id.
      expect(speaker).toBe(held.filter((thought) => thought.scaledUrge === top).map((thought) => thought.mateId).sort()[0]);
    }));
  });

  it("scales an Urge by Talkativeness, so 0.4 at 1.5 reaches the threshold and 0.9 at 0.5 does not", () => {
    expect(SPEAK_THRESHOLD).toBe(0.6);
    expect(chooseSpeaker([{ mateId: "a", scaledUrge: scaleUrge(0.4, 1.5) }])).toBe("a");
    expect(chooseSpeaker([{ mateId: "a", scaledUrge: scaleUrge(0.9, 0.5) }])).toBeNull();
  });

  it("does not scale an Urge for a request addressed to one Mate, so a 0.7 Talkativeness Mate asked at 0.85 is chosen", () => {
    expect(scaleUrge(0.85, 0.7)).toBe(0.595);
    expect(scaleUrge(0.85, 0.7, true)).toBe(0.85);
    expect(chooseSpeaker([{ mateId: "deep", scaledUrge: scaleUrge(0.85, 0.7, true), importance: 3 }])).toBe("deep");
    expect(chooseSpeaker([{ mateId: "deep", scaledUrge: scaleUrge(0.85, 0.7), importance: 3 }])).toBeNull();
  });

  it("breaks a tie by importance, then by fewest lines in the Moment, then by Mate id", () => {
    const tied = (importances: readonly [number, number, number]) => ["a", "b", "c"].map((mateId, at) => ({ mateId, scaledUrge: 0.85, importance: importances[at]! }));
    expect(chooseSpeaker(tied([2, 4, 3]))).toBe("b");
    // Equal importance: the Mate that has spoken fewest lines wins, whatever its id.
    expect(chooseSpeaker(tied([3, 3, 3]), new Map([["a", 2], ["b", 1]]))).toBe("c");
    expect(chooseSpeaker(tied([3, 3, 3]), new Map([["a", 1], ["b", 1], ["c", 2]]))).toBe("a");
    // Equal on everything: Mate id.
    expect(chooseSpeaker(tied([3, 3, 3]))).toBe("a");
    // Importance outranks lines spoken; a higher Urge outranks both.
    expect(chooseSpeaker(tied([3, 3, 5]), new Map([["c", 4]]))).toBe("c");
    expect(chooseSpeaker([...tied([5, 5, 5]), { mateId: "d", scaledUrge: 0.9, importance: 1 }])).toBe("d");
  });

  it("does not scale an Urge for a member's message, so a quiet Mate with Urge 0.7 speaks", () => {
    expect(scaleUrge(0.7, 0.5, true)).toBe(0.7);
    expect(chooseSpeaker([{ mateId: "a", scaledUrge: scaleUrge(0.7, 0.5, true) }])).toBe("a");
    expect(chooseSpeaker([{ mateId: "a", scaledUrge: scaleUrge(0.7, 0.5) }])).toBeNull();
  });

  it("tells every Mate never to say that something did not happen, beyond its own Body's senses", () => {
    for (const text of [THINK_SYSTEM, mateSystem({ senses: [], actions: [] })]) {
      expect(text).toContain("never say that something did not happen unless your own device's senses cover it");
      expect(text).toContain("If you have no device, you know only what you were told.");
    }
  });
});

describe("Urge from what the Mate holds (group 11)", () => {
  const reply = (body: unknown) => ({ output: { message: { content: [{ text: JSON.stringify(body) }] } } });
  const sentTo = (commands: ConverseCommand[], body: unknown = {}) => new BedrockChannelModel({
    region: "us-east-1", mateModelId: "mate-model", directorModelId: "director-model",
    client: { send: async (command: ConverseCommand) => { commands.push(command); return reply(body); } },
  });
  const schemaOf = (command: ConverseCommand) => JSON.parse(command.input.outputConfig!.textFormat!.structure!.jsonSchema!.schema!) as {
    properties: Record<string, { type?: string; enum?: unknown[]; maxItems?: number; items?: { enum?: string[] }; properties?: Record<string, { enum?: unknown[]; maxItems?: number; items?: { enum?: string[] } }> }>;
  };

  describe("the step and its number", () => {
    it("turns each step into its fixed number and keeps the step", () => {
      expect(URGE_STEP_VALUES).toEqual({ nothing: 0.1, small: 0.4, new: 0.7, new_and_matters_now: 0.9 });
      for (const step of URGE_STEPS) {
        const heard: string[] = [];
        const thought = validateThought({ urge: step, importance: 3, reason: "r", text: "t", cites: [] }, thoughtInput, (what) => heard.push(what));
        expect(thought).toMatchObject({ urgeStep: step, urge: URGE_STEP_VALUES[step] });
        expect(heard).toEqual([]);
      }
    });

    it("turns a step it does not know, or none, into nothing and counts one rescue each", () => {
      for (const urge of ["loud", 0.9, null, undefined]) {
        const heard: string[] = [];
        const thought = validateThought({ urge, importance: 3, reason: "r", text: "t", cites: [] }, thoughtInput, (what) => heard.push(what));
        expect(thought).toMatchObject({ urgeStep: "nothing", urge: 0.1 });
        expect(heard).toHaveLength(1);
      }
    });

    it("leaves the speaking rules as they were: an addressed Mate speaks for new, an unprompted quiet one does not", () => {
      const at = (step: (typeof URGE_STEPS)[number], talkativeness: number, addressed: boolean) => scaleUrge(URGE_STEP_VALUES[step], talkativeness, addressed) >= SPEAK_THRESHOLD;
      expect(at("new", 0.5, true)).toBe(true);
      expect(at("small", 1.5, true)).toBe(false);
      expect(at("new", 0.86, false)).toBe(true);
      expect(at("new", 0.85, false)).toBe(false);
      expect(at("new_and_matters_now", 0.67, false)).toBe(true);
      expect(at("small", 1.5, false)).toBe(true);
      expect(at("new_and_matters_now", 0.5, false)).toBe(false);
    });

    it("asks for the step and an integer importance in the response format", () => {
      const schema = thinkSchema(thoughtInput) as ReturnType<typeof schemaOf>;
      expect(schema.properties.urge).toMatchObject({ type: "string", enum: [...URGE_STEPS] });
      expect(schema.properties.importance).toMatchObject({ type: "integer", enum: [1, 2, 3, 4, 5] });
    });
  });

  describe("a response format for each request", () => {
    it("lets a Thought cite only the ids its request gave, and a line send an empty list when it gave none", async () => {
      const commands: ConverseCommand[] = [];
      await sentTo(commands, { text: "t", urge: "nothing", importance: 1, reason: "r", cites: [] }).think({
        ...thoughtInput, unreported: [{ id: "r-1", source: "Deck cam", at: "09:00", summary: "A deer." }],
      });
      expect(schemaOf(commands[0]!).properties.cites!.items!.enum!.sort()).toEqual(["line-1", "mem-1", "obs-1", "r-1"]);
      // A line request with no crew and nothing recent: an empty list, never an empty enum.
      const none = mateTurnSchema({ ...turnInput, crew: [], recent: [], sensed: undefined as never }) as ReturnType<typeof schemaOf>;
      expect(none.properties.addressMateIds).toMatchObject({ maxItems: 0 });
      expect(none.properties.addressMateIds!.items).not.toHaveProperty("enum");
      expect(none.properties.propose!.properties!.grounds).toMatchObject({ maxItems: 0 });
    });

    it("lets a line address only the crew, propose only the Mate's own actions or nothing, and ground a move only in what it was given", async () => {
      const commands: ConverseCommand[] = [];
      const input: MateTurnInput = {
        ...turnInput, recent: [{ id: "line-1", speaker: "Owner", kind: "member", text: "Look.", at: "2026-11-07T00:00:00.000Z" }],
        mate: { ...turnInput.mate, actions: [{ what: "Go home", working: true, id: "go-home" }, { what: "Scan", working: true }] },
      };
      await sentTo(commands, { say: "", addressMateIds: [], showImage: false, picture: "", propose: { action: "" } }).speak(input);
      const properties = schemaOf(commands[0]!).properties;
      expect(properties.addressMateIds!.items!.enum).toEqual(["deep-focus"]);
      expect(properties.propose!.properties!.action!.enum).toEqual(["", "go-home"]);
      expect(properties.propose!.properties!.grounds!.items!.enum!.sort()).toEqual(["line-1", "o1"]);
    });

    it("sends a Mate with no action only the empty string to propose", () => {
      const schema = mateTurnSchema(turnInput) as ReturnType<typeof schemaOf>;
      expect(schema.properties.propose!.properties!.action!.enum).toEqual([""]);
    });

    it("offers a moving Mate only the step words, units and ranges its Body accepts, so a move is never refused for them", () => {
      const steps = {
        straight: { directions: ["forward", "reverse"], unit: "mm", min: 50, max: 500, most: { forward: 500, reverse: 200 } },
        turn: { directions: ["left", "right"], unit: "degrees", min: 5, max: 180 },
        speed: { unit: "mm/s", min: 50, max: 150 },
        most: 5,
      };
      const schema = mateTurnSchema({ ...turnInput, mate: { ...turnInput.mate, movement: { limits: [], bodyState: "home", loop: null, steps } } }) as {
        properties: { propose: { properties: { sequence: { properties: { steps: {
          maxItems: number; items: { description: string; properties: Record<string, { enum?: string[]; properties?: Record<string, { enum?: string[]; minimum?: number; maximum?: number }> }> };
        } } } } } };
      };
      const step = schema.properties.propose.properties.sequence.properties.steps;
      expect(step.maxItems).toBe(5);
      expect(step.items.properties.kind!.enum).toEqual(["straight", "turn"]);
      expect(step.items.properties.direction!.enum).toEqual(["forward", "reverse", "left", "right"]);
      expect(step.items.properties.distance!.properties!.unit).toMatchObject({ enum: ["mm"] });
      expect(step.items.properties.distance!.properties!.value).toMatchObject({ minimum: 50, maximum: 500 });
      expect(step.items.properties.headingChange!.properties!.unit).toMatchObject({ enum: ["degrees"] });
      expect(step.items.properties.speed!.properties!.value).toMatchObject({ minimum: 50, maximum: 150 });
      expect(step.items.description).toContain("reverse 50 to 200 mm");
      // After a look in its open loop, the only action it may answer with is its next move (or ending the loop).
      const must = mateTurnSchema({ ...turnInput, mate: { ...turnInput.mate, movement: { limits: [], bodyState: "waiting_away", loop: { used: 2, budget: 20, moves: [] }, steps, mustMove: true } } }) as {
        properties: { propose: { properties: { action: { enum: string[] } } } };
      };
      expect(must.properties.propose.properties.action.enum).toEqual(["local.action.bounded-movement-sequence"]);
      // Without known step rules, the plain format stays.
      const plain = mateTurnSchema({ ...turnInput, mate: { ...turnInput.mate, movement: { limits: [], bodyState: "home", loop: null } } }) as typeof schema;
      expect(plain.properties.propose.properties.sequence.properties.steps.items.properties.direction!.enum).toBeUndefined();
    });
  });

  describe("the instructions for each Mate's Body", () => {
    const picture = { what: "Pictures", working: true, takesPictures: true };
    const reading = { what: "Humidity", working: true };
    const action = { what: "Go", working: true, id: "go" };
    const sections = { pictures: "Pictures: when you show the picture", actions: "Actions: you may propose", moving: "Moving: your device can move" };

    it("gives a Mate with no Body only the always section", () => {
      const text = mateSystem({ senses: [], actions: [] });
      for (const section of Object.values(sections)) expect(text).not.toContain(section);
      expect(text).toContain("Why you speak: you chose to.");
      expect(text).toContain("If you have no device, you know only what you were told.");
    });

    it("gives a Body that only takes pictures the pictures section and no actions or moving", () => {
      const text = mateSystem({ senses: [picture], actions: [] });
      expect(text).toContain(sections.pictures);
      expect(text).not.toContain(sections.actions);
      expect(text).not.toContain(sections.moving);
    });

    it("leaves out pictures for a sense that does not take them", () => {
      expect(mateSystem({ senses: [reading], actions: [] })).not.toContain(sections.pictures);
    });

    it("gives a moving Body with actions every section it has, in order", () => {
      const text = mateSystem({ senses: [picture], actions: [action], movement: { limits: [] } });
      const at = Object.values(sections).map((section) => text.indexOf(section));
      expect(at.every((index) => index > 0)).toBe(true);
      expect(at).toEqual([...at].sort((a, b) => a - b));
    });

    it("names the inputs by their field names and no verb or device", () => {
      const text = mateSystem({ senses: [picture], actions: [action], movement: {} });
      for (const field of ["mate.latestReports", "mate.name", "mate.body", "unreported", "myAction", "myRefusal", "actsOnItsOwn", "noApproval"]) {
        expect(text + THINK_SYSTEM).toContain(field);
      }
      for (const word of ["dock", "Roomba", "bulb", "camera"]) expect(text.toLowerCase()).not.toContain(word.toLowerCase());
    });

    it("gives the Thought and the line the same honesty block", () => {
      const honesty = THINK_SYSTEM.slice(THINK_SYSTEM.indexOf("What you know is exactly this"), THINK_SYSTEM.indexOf("Take tone, purpose"));
      expect(honesty.length).toBeGreaterThan(500);
      expect(mateSystem({ senses: [], actions: [] })).toContain(honesty.trimEnd());
    });
  });

  describe("data first, task last", () => {
    const lastTwo = (commands: ConverseCommand[]) => {
      const blocks = commands[0]!.input.messages![0]!.content as { text?: string; image?: unknown }[];
      return { blocks, json: JSON.parse(blocks[0]!.text!) as Record<string, unknown> };
    };

    it("ends a Thought request with task as the last key, then the closing line", async () => {
      const commands: ConverseCommand[] = [];
      await sentTo(commands, { text: "t", urge: "nothing", importance: 1, reason: "r", cites: [] })
        .think({ ...thoughtInput, perception: { ...thoughtInput.perception, image: new Uint8Array([1]) } });
      const { blocks, json } = lastTwo(commands);
      expect(Object.keys(json).at(-1)).toBe("task");
      expect(blocks.map((block) => ("image" in block ? "image" : "text"))).toEqual(["text", "image", "text"]);
      expect(blocks.at(-1)!.text).toBe("Based on the above, think about perception as mate.name.");
    });

    it("ends a line request with task as the last key, then the closing line", async () => {
      const commands: ConverseCommand[] = [];
      await sentTo(commands, { say: "", addressMateIds: [], showImage: false, picture: "", propose: { action: "" } }).speak(turnInput);
      const { blocks, json } = lastTwo(commands);
      expect(Object.keys(json).at(-1)).toBe("task");
      expect(Object.keys(json)).toContain("sensed");
      expect(blocks.at(-1)!.text).toBe("Based on the above, take your turn as mate.name, from thought.");
    });

    it("leaves the Director's request as it was", async () => {
      const commands: ConverseCommand[] = [];
      await sentTo(commands, { mateId: "", request: "" }).heartbeat({ world: { name: "", description: "" }, scenario: "", situation: "", crew: [], recent: [], actsOnItsOwn: false });
      const { blocks, json } = lastTwo(commands);
      expect(Object.keys(json)[0]).toBe("task");
      expect(blocks).toHaveLength(1);
    });
  });
});
