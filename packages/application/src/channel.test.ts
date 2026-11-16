import type { ConverseCommand } from "@aws-sdk/client-bedrock-runtime";
import { describe, expect, it } from "vitest";

import {
  BedrockChannelModel,
  collectModelUsage,
  evaluateTrigger,
  type ModelCallUsage,
  mentionedMates,
  validateDirectorChoice,
  validateMateTurn,
  validateReflection,
  validateSummary,
  type DirectorInput,
  type MateTurnInput,
  type ReflectionInput,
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
  mate: { ...crew[0]!, traits: [], recurringConcerns: [], establishedFacts: [], beliefs: [], goals: [], feelings: [], memories: [], latestReports: [] },
  crew: [crew[1]!],
  recent: [],
  wake: "trigger",
  actsOnItsOwn: false,
  sensed: { id: "o1", source: "Moulder's chassis", at: "2026-11-07T00:00:00.000Z", summary: "Stuck.", image: new Uint8Array([1]) },
};

describe("triggers", () => {
  it("fires on registry events, and on readings outside the bounds", () => {
    expect(evaluateTrigger({ observationType: "onvif.event-observation", fact: {} }, [motion]))
      .toEqual({ fires: true, capability: "onvif.event-observation", reason: "Motion in view." });
    expect(evaluateTrigger({ observationType: "reading", fact: { capability: "tuya.reading.humidity", value: 86 } }, [humidity]).fires).toBe(true);
    expect(evaluateTrigger({ observationType: "reading", fact: { capability: "tuya.reading.humidity", value: 15 } }, [humidity]).fires).toBe(true);
    expect(evaluateTrigger({ observationType: "reading", fact: { capability: "tuya.reading.humidity", value: 55 } }, [humidity]).fires).toBe(false);
  });

  it("never fires on capabilities the registry does not declare as triggers", () => {
    expect(evaluateTrigger({ observationType: "rtsp.frame-observation", fact: {} }, [still]).fires).toBe(false);
    expect(evaluateTrigger({ observationType: "unknown", fact: {} }, [motion]).fires).toBe(false);
  });

  it("follows the owner's changes to the defaults", () => {
    const reading = { observationType: "reading", fact: { capability: "tuya.reading.humidity", value: 86 } };
    expect(evaluateTrigger(reading, [humidity], { "tuya.reading.humidity": { above: 90 } }).fires).toBe(false);
    expect(evaluateTrigger(reading, [humidity], { "tuya.reading.humidity": { enabled: false } }).reason).toBe("Turned off by the owner.");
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
    const withRun: MateTurnInput = { ...turnInput, mate: { ...turnInput.mate, actions: [{ what: "Short run.", working: true, id: run }] } };
    expect(validateMateTurn({ say: "Let me look.", addressMateIds: [], showImage: false, propose: { action: run, seconds: 600 } }, withRun).propose)
      .toEqual({ action: run, seconds: 120 });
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
      memory: "  ",
    }, input);
    expect(reflection.beliefs).toHaveLength(6);
    expect(reflection.goals).toEqual(["a", "b", "c"]);
    expect(reflection.feelings).toEqual([{ about: "Scullery", summary: "Fair, if tiresome." }]);
    expect(reflection.memory).toBeNull();
    expect(validateReflection({ beliefs: [{ summary: "Odd", disposition: "certain" }] }, input).beliefs)
      .toEqual([{ summary: "Odd", disposition: "unresolved" }]);
  });

  it("refuses an empty summary", () => {
    expect(validateSummary({ summary: "  Quiet.  " })).toBe("Quiet.");
    expect(() => validateSummary({ summary: "" })).toThrow();
  });
});
