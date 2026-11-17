import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { decisionsOf, linksToCase, matchesClosedCase, nothingNewSince, openChallengesOf, repeatsClaim, sameWords, type EndedCaseView, type OpenCaseView } from "./case.js";
import {
  BedrockChannelModel,
  validateDirectorChoice,
  validateMateTurn,
  type ChannelLine,
  type CrewMember,
  type DirectorInput,
  type MateTurnInput,
} from "./channel.js";

const move = { what: "Run", working: true, id: "local.action.bounded-start-stop" };
const moulder: CrewMember = { id: "moulder", name: "Moulder", identitySummary: "Suspicious.", body: "Roomba", senses: [], actions: [move] };
const deepFocus: CrewMember = { id: "deep-focus", name: "Deep Focus", identitySummary: "Terse.", body: "Deck cam", senses: [], actions: [] };

const at = "2026-11-17T00:00:00.000Z";
const lines: ChannelLine[] = [
  { id: "l-owner", speaker: "Owner", kind: "member", text: "Anyone awake?", at },
  { id: "l-deep", speaker: "Deep Focus", kind: "mate", text: "A deer at the east rail.", at, observationIds: ["o-deer"] },
  { id: "l-chal", speaker: "Scullery", kind: "mate", text: "That is a shadow.", at },
  { id: "l-member-later", speaker: "Owner", kind: "member", text: "That was me with a torch.", at },
  { id: "l-deep-later", speaker: "Deep Focus", kind: "mate", text: "A second frame.", at, observationIds: ["o-second"] },
];

const challenge = (messageId = "l-chal") => ({
  messageId, by: "Moulder", byMateId: "moulder", against: "Deep Focus", againstMateId: "deep-focus",
  againstMessageId: "l-deep", claim: "A deer at the east rail.", grounds: ["o-deer"], settledBy: "A second frame.",
});
const openCase = (...openChallenges: ReturnType<typeof challenge>[]): OpenCaseView => ({ id: "case-1", question: "What is at the rail?", openChallenges, decisions: [] });
const closedCase: EndedCaseView = {
  id: "closed-1", question: "What is at the east rail?", outcome: "concluded", reason: "A deer.", stillUnknown: [],
  endedAt: at, recordIds: ["o-deer", "l-deep"],
};

const input = (more: Partial<MateTurnInput> = {}): MateTurnInput => ({
  world: { name: "Cottage", description: "" }, scenario: "", situation: "", facts: [],
  mate: { ...moulder, traits: [], recurringConcerns: [], establishedFacts: [], beliefs: [], goals: [], feelings: [], memories: [], latestReports: [] },
  crew: [deepFocus], recent: lines, wake: "member", actsOnItsOwn: false,
  ...more,
});
const speak = (extra: Record<string, unknown>) => ({ say: "Hm.", addressMateIds: [], showImage: false, picture: null, propose: null, ...extra });
const run = (raw: unknown, given: MateTurnInput) => {
  const heard: string[] = [];
  return { result: validateMateTurn(raw, given, (what) => heard.push(what)), heard };
};
const idArb = fc.string({ minLength: 1, maxLength: 8 });

describe("Property 1: a case opening survives only with a question and Grounds the opener was given", () => {
  it("keeps an opening exactly when it has a question and a given Grounds id, and keeps only given ids", () => {
    fc.assert(fc.property(fc.string({ maxLength: 40 }), fc.array(fc.oneof(fc.constantFrom("l-owner", "l-deep", "o-deer"), idArb), { maxLength: 5 }), (question, grounds) => {
      const given = new Set(["l-owner", "l-deep", "l-chal", "l-member-later", "l-deep-later", "o-deer", "o-second"]);
      const { result, heard } = run(speak({ case: { open: { question, grounds } } }), input());
      const usable = [...new Set(grounds.filter((id) => given.has(id)))];
      if (question.trim() === "" || usable.length === 0) {
        expect(result.case?.open).toBeUndefined();
        expect(heard.some((what) => what.includes("case opening"))).toBe(true);
      } else {
        expect(result.case?.open?.grounds).toEqual(usable);
        expect(result.case?.open?.question).toBe(question.trim().slice(0, 300));
      }
    }));
  });

  it("applies the same rule to the Director, from what it was given", () => {
    const direction: DirectorInput = { world: { name: "Cottage", description: "" }, scenario: "", situation: "", crew: [moulder], recent: lines, actsOnItsOwn: false, readings: [{ source: "Bench", summary: "86%", at, id: "r1" }] };
    expect(validateDirectorChoice({ mateId: "", request: "", case: { open: { question: "Why 86%?", grounds: ["r1", "nope"] } } }, direction).case?.open)
      .toEqual({ question: "Why 86%?", grounds: ["r1"] });
    const heard: string[] = [];
    expect(validateDirectorChoice({ mateId: "", request: "", case: { open: { question: "Why?", grounds: ["nope"] } } }, direction, (what) => heard.push(what)).case).toBeUndefined();
    expect(heard).toHaveLength(1);
  });

  it("leaves a turn with no case block exactly as it was", () => {
    expect(run(speak({}), input()).result).toEqual({ say: "Hm.", addressMateIds: [], showImage: false, picture: null, propose: null });
  });
});

describe("Property 2: a closed question stays closed without new evidence", () => {
  it("keeps a matching opening exactly when one Grounds id is outside the closed case's records, and tells which case answered it", () => {
    fc.assert(fc.property(fc.subarray(["o-deer", "l-deep", "o-second", "l-chal"], { minLength: 1 }), (grounds) => {
      const given = input({ endedCases: [closedCase] });
      const { result, heard } = run(speak({ case: { open: { question: "What is at the east rail?", grounds } } }), given);
      const fresh = grounds.some((id) => !closedCase.recordIds.includes(id));
      if (fresh) {
        expect(result.case?.open).toMatchObject({ reopens: "closed-1" });
        expect(result.case?.refusedOpening).toBeUndefined();
      } else {
        expect(result.case?.open).toBeUndefined();
        expect(result.case?.refusedOpening).toEqual({ caseId: "closed-1" });
        expect(heard).toHaveLength(1);
      }
    }));
  });

  it("matches by the id named, or by the same words", () => {
    expect(matchesClosedCase("Something else entirely about lights", "closed-1", [closedCase])?.id).toBe("closed-1");
    expect(matchesClosedCase("What is at the east rail", undefined, [closedCase])?.id).toBe("closed-1");
    expect(matchesClosedCase("Is the door locked tonight", undefined, [closedCase])).toBeUndefined();
  });
});

describe("Property 3: a challenge names another Mate's line, cites given Grounds, and says what would settle it", () => {
  it("keeps a challenge exactly when all three hold", () => {
    fc.assert(fc.property(
      fc.constantFrom("l-deep", "l-chal", "l-owner", "nope"), fc.array(fc.constantFrom("o-deer", "l-owner", "zzz"), { maxLength: 3 }), fc.string({ maxLength: 12 }),
      (messageId, grounds, settledBy) => {
        const { result } = run(speak({ case: { challenge: { messageId, grounds, settledBy } } }), input({ case: openCase() }));
        const named = lines.find((line) => line.id === messageId);
        const valid = named?.kind === "mate" && named.speaker !== "Moulder" && grounds.some((id) => id !== "zzz") && settledBy.trim() !== "";
        expect(result.case?.challenge !== undefined).toBe(valid);
        if (valid) expect(result.case?.challenge?.grounds.every((id) => id !== "zzz")).toBe(true);
      },
    ));
  });

  it("drops a challenge when no case is open, and the same turn's opening makes one", () => {
    const challengeBlock = { messageId: "l-deep", grounds: ["o-deer"], settledBy: "A second frame." };
    expect(run(speak({ case: { challenge: challengeBlock } }), input()).result.case).toBeUndefined();
    expect(run(speak({ case: { open: { question: "What is it?", grounds: ["l-deep"] }, challenge: challengeBlock } }), input()).result.case?.challenge).toBeDefined();
  });

  it("never lets a Mate challenge its own line", () => {
    const own = [...lines, { id: "l-mine", speaker: "Moulder", kind: "mate" as const, text: "Hm.", at }];
    expect(run(speak({ case: { challenge: { messageId: "l-mine", grounds: ["o-deer"], settledBy: "x" } } }), input({ case: openCase(), recent: own })).result.case).toBeUndefined();
  });
});

describe("Property 4: a challenge ends only by settling evidence, withdrawal by its challenger, or the case ending", () => {
  const withOpen = (mate: "moulder" | "deep-focus" = "moulder") => input({
    case: openCase(challenge()),
    ...(mate === "moulder" ? {} : { mate: { ...input().mate, id: "deep-focus", name: "Deep Focus" } }),
  });

  it("settles only with an Observation or a member's message posted after the challenge, and records which kind", () => {
    fc.assert(fc.property(fc.subarray(["o-deer", "o-second", "l-member-later", "l-owner", "l-deep-later", "nope"], { maxLength: 4 }), (grounds) => {
      const { result } = run(speak({ case: { settle: { messageId: "l-chal", grounds, finding: "claim_right" } } }), withOpen());
      const observations = grounds.filter((id) => id === "o-second");
      const members = grounds.filter((id) => id === "l-member-later");
      if (observations.length + members.length === 0) expect(result.case?.settle).toBeUndefined();
      else {
        expect(result.case?.settle?.evidenceKind).toBe(observations.length > 0 && members.length > 0 ? "both" : observations.length > 0 ? "observation" : "member_message");
        expect(result.case?.settle?.grounds.sort()).toEqual([...observations, ...members].sort());
      }
    }));
  });

  it("does not settle from an earlier Observation, a Mate's own line, or nothing", () => {
    for (const grounds of [["o-deer"], ["l-deep-later"], ["l-chal"], []]) {
      expect(run(speak({ case: { settle: { messageId: "l-chal", grounds, finding: "neither" } } }), withOpen()).result.case?.settle).toBeUndefined();
    }
  });

  it("settles with a member's later message when the challenge is older than the lines it was given", () => {
    const older = input({ case: openCase(challenge("l-old")) });
    expect(run(speak({ case: { settle: { messageId: "l-old", grounds: ["l-owner"], finding: "claim_right" } } }), older).result.case?.settle?.evidenceKind).toBe("member_message");
  });

  it("lets only the challenger withdraw", () => {
    expect(run(speak({ case: { withdraw: { messageId: "l-chal" } } }), withOpen("moulder")).result.case?.withdraw).toEqual({ messageId: "l-chal" });
    expect(run(speak({ case: { withdraw: { messageId: "l-chal" } } }), withOpen("deep-focus")).result.case?.withdraw).toBeUndefined();
  });

  it("derives what stays open from the Case_History: settled and withdrawn challenges are gone", () => {
    const entry = (kind: string, id: string, more: Record<string, unknown> = {}) => ({ kind, messageId: id, mateId: "moulder", by: "Moulder", ...more });
    const history = [entry("challenge", "c1"), entry("challenge", "c2"), entry("challenge", "c3"), { kind: "settled", challengeMessageId: "c1" }, { kind: "withdrawn", challengeMessageId: "c3" }, { kind: "response", messageId: "r" }];
    expect(openChallengesOf(history).map((open) => open.messageId)).toEqual(["c2"]);
    fc.assert(fc.property(fc.array(fc.constantFrom("c1", "c2", "c3"), { maxLength: 3 }), (ended) => {
      const all = [entry("challenge", "c1"), entry("challenge", "c2"), entry("challenge", "c3"), ...ended.map((id) => ({ kind: "settled", challengeMessageId: id }))];
      expect(openChallengesOf(all).map((open) => open.messageId).sort()).toEqual(["c1", "c2", "c3"].filter((id) => !ended.includes(id)));
    }));
  });
});

describe("Property 5: a physical proposal in a case with an open challenge always addresses one", () => {
  const proposal = { action: "local.action.bounded-start-stop", seconds: 30 };
  it("keeps a proposal only when it names an open challenge, and keeps the words either way", () => {
    fc.assert(fc.property(fc.constantFrom("l-chal", "l-deep", "", "zzz"), (addresses) => {
      const { result, heard } = run(speak({ say: "Going to look.", propose: { ...proposal, addresses } }), input({ case: openCase(challenge()) }));
      expect(result.say).toBe("Going to look.");
      if (addresses === "l-chal") expect(result.propose).toEqual({ action: proposal.action, seconds: 30, addresses: "l-chal" });
      else { expect(result.propose).toBeNull(); expect(heard).toHaveLength(1); }
    }));
  });

  it("changes nothing for a proposal when no challenge is open", () => {
    expect(run(speak({ propose: proposal }), input({ case: openCase() })).result.propose).toEqual({ action: proposal.action, seconds: 30 });
    expect(run(speak({ propose: proposal }), input()).result.propose).toEqual({ action: proposal.action, seconds: 30 });
  });

  it("keeps a decision to watch only with a reason, and with a challenge only one that is open", () => {
    const decide = (block: Record<string, unknown>) => run(speak({ case: { decide: block } }), input({ case: openCase(challenge()) })).result.case?.decide;
    expect(decide({ kind: "watch", reason: "Wait for the second frame.", addresses: "l-chal" })).toEqual({ kind: "watch", reason: "Wait for the second frame.", addresses: "l-chal" });
    expect(decide({ kind: "watch", reason: "" })).toBeUndefined();
    expect(decide({ kind: "no_change", reason: "x", addresses: "zzz" })).toBeUndefined();
  });
});

describe("Property 6: a message is linked to a case only for a case action, an answer, or a cited record", () => {
  it("links exactly when one of the three holds", () => {
    fc.assert(fc.property(fc.boolean(), fc.option(fc.constantFrom("m1", "m2", "m9"), { nil: undefined }), fc.array(fc.constantFrom("o1", "o2", "o9"), { maxLength: 3 }), (carriesAction, answers, observationIds) => {
      const records = { linkedMessageIds: new Set(["m1", "m2"]), observationIds: new Set(["o1", "o2"]) };
      const expected = carriesAction || (answers !== undefined && ["m1", "m2"].includes(answers)) || observationIds.some((id) => ["o1", "o2"].includes(id));
      expect(linksToCase({ carriesAction, ...(answers === undefined ? {} : { answers }), observationIds }, records)).toBe(expected);
    }));
  });
});

describe("the repeat and wording helpers", () => {
  it("calls a claim repeated only when it says the same words and cites nothing outside the case", () => {
    expect(repeatsClaim({ text: "It is a deer at the east rail." }, "A deer at the east rail.", ["o-deer"])).toBe(true);
    expect(repeatsClaim({ text: "It is a deer at the east rail.", observationIds: ["o-new"] }, "A deer at the east rail.", ["o-deer"])).toBe(false);
    expect(repeatsClaim({ text: "Completely different words here." }, "A deer at the east rail.", [])).toBe(false);
  });
  it("measures the share of the shorter text's words", () => {
    expect(sameWords("a deer", "the deer is here")).toBe(1);
    expect(sameWords("", "anything")).toBe(0);
  });
  it("writes what a case decided in plain words", () => {
    expect(decisionsOf([{ kind: "decision", decision: "watch", by: "Moulder", reason: "wait" }, { kind: "challenge" }])).toEqual(["Moulder: keep watching (wait)"]);
  });
});

describe("closing a case", () => {
  it("keeps a close only with a reason and what answers it or what is unknown", () => {
    const close = (block: Record<string, unknown>) => run(speak({ case: { close: block } }), input({ case: openCase() })).result.case?.close;
    expect(close({ outcome: "concluded", reason: "A deer.", answeredBy: ["o-second", "nope"] })).toEqual({ outcome: "concluded", reason: "A deer.", answeredBy: ["o-second"] });
    expect(close({ outcome: "concluded", reason: "A deer.", answeredBy: ["nope"] })).toBeUndefined();
    expect(close({ outcome: "unresolved", reason: "Could not tell.", stillUnknown: ["What it was."] })).toEqual({ outcome: "unresolved", reason: "Could not tell.", stillUnknown: ["What it was."] });
    expect(close({ outcome: "unresolved", reason: "Could not tell." })).toBeUndefined();
    expect(close({ outcome: "concluded", reason: "", answeredBy: ["o-second"] })).toBeUndefined();
    expect(run(speak({ case: { close: { outcome: "unresolved", reason: "x", stillUnknown: ["y"] } } }), input()).result.case).toBeUndefined();
  });

  it("keeps a picture's label only when the Mate gave one with a shown picture", () => {
    const sensed = { id: "o1", source: "Deck cam", at, summary: "Frame.", image: new Uint8Array([1]) };
    expect(run(speak({ showImage: true, picture: "A deer.", pictureLabel: "speculation" }), input({ sensed })).result.pictureLabel).toBe("speculation");
    expect(run(speak({ showImage: true, picture: "A deer." }), input({ sensed })).result.pictureLabel).toBeUndefined();
    expect(run(speak({ pictureLabel: "speculation" }), input()).result.pictureLabel).toBeUndefined();
  });
});

describe("the instructions and schemas for cases", () => {
  it("tells the Mate and the Director about cases, and keeps every new schema object closed", async () => {
    const requests: { system: { text: string }[]; messages: { content: ({ text?: string; image?: unknown })[] }[]; outputConfig: { textFormat: { structure: { jsonSchema: { schema: string } } } } }[] = [];
    const client = { send: async (command: { input: (typeof requests)[number] }) => {
      requests.push(command.input);
      return { output: { message: { content: [{ text: "{}" }] } } };
    } };
    const model = new BedrockChannelModel({ region: "us-east-1", mateModelId: "m", directorModelId: "d", client: client as never });
    const shown = { messageId: "l-deep", by: "Deep Focus", label: "interpretation" as const, note: "A deer.", image: new Uint8Array([1, 2]) };
    await model.speak(input({ shown }));
    await model.next({ world: { name: "", description: "" }, scenario: "", situation: "", crew: [], recent: [], actsOnItsOwn: true, shown });
    await model.heartbeat({ world: { name: "", description: "" }, scenario: "", situation: "", crew: [], recent: [], actsOnItsOwn: true });
    const [mate, next, heartbeat] = requests as [(typeof requests)[number], (typeof requests)[number], (typeof requests)[number]];
    for (const request of [mate, next, heartbeat]) expect(request.system[0]!.text).toContain("Cases:");
    expect(mate.system[0]!.text).toContain("case.challenge");
    expect(next.system[0]!.text).toContain("case.close");
    // The picture goes as an image block, and its bytes never as text.
    expect(mate.messages[0]!.content.filter((block) => block.image !== undefined)).toHaveLength(1);
    expect(mate.messages[0]!.content[0]!.text).toContain("\"note\":\"A deer.\"");
    expect(mate.messages[0]!.content[0]!.text).not.toContain("\"image\"");
    expect(next.messages[0]!.content.filter((block) => block.image !== undefined)).toHaveLength(1);
    type Schema = { additionalProperties?: boolean; type?: string; properties?: Record<string, Schema>; items?: Schema };
    const closed = (schema: Schema): boolean => schema.type !== "object" || (schema.additionalProperties === false && Object.values(schema.properties ?? {}).every(closed));
    const mateSchema = JSON.parse(mate.outputConfig.textFormat.structure.jsonSchema.schema) as Schema;
    const directorSchema = JSON.parse(next.outputConfig.textFormat.structure.jsonSchema.schema) as Schema;
    expect(Object.keys(mateSchema.properties!.case!.properties!)).toEqual(["open", "challenge", "settle", "withdraw", "decide", "close"]);
    expect(Object.keys(directorSchema.properties!.case!.properties!)).toEqual(["open", "close"]);
    expect(closed(mateSchema.properties!.case!)).toBe(true);
    expect(closed(directorSchema.properties!.case!)).toBe(true);
    expect(mateSchema.properties!.propose!.properties!.addresses).toBeDefined();
  });
});

describe("the instructions make opening a case the expected move", () => {
  const prompts = async () => {
    const requests: { system: { text: string }[]; outputConfig: { textFormat: { structure: { jsonSchema: { schema: string } } } } }[] = [];
    const client = { send: async (command: { input: (typeof requests)[number] }) => { requests.push(command.input); return { output: { message: { content: [{ text: "{}" }] } } }; } };
    const model = new BedrockChannelModel({ region: "us-east-1", mateModelId: "m", directorModelId: "d", client: client as never });
    await model.speak(input());
    const empty = { world: { name: "", description: "" }, scenario: "", situation: "", crew: [], recent: [], actsOnItsOwn: true };
    await model.next(empty);
    await model.heartbeat(empty);
    return requests;
  };

  it("tells a Mate to open a case for a question the crew disagrees about or a member wants settled, with grounds, and not for chatter", async () => {
    const [mate] = await prompts();
    const text = mate!.system[0]!.text;
    expect(text).toContain("opening a case is the expected move");
    expect(text).toContain("settle it between you");
    expect(text).toContain("the ids you were given");
    expect(text).toContain("Do not open one for greetings");
    expect(text).not.toContain("ordinary talk is not a case. ");
  });

  it("tells the Director to open the case itself when a member asks the crew to settle or find out something", async () => {
    const [, next, heartbeat] = await prompts();
    expect(next!.system[0]!.text).toContain("when a member asks the crew to settle, find out, check or decide something");
    expect(next!.system[0]!.text).toContain("the expected move for such a question");
    expect(next!.system[0]!.text).toContain("the ids you were given");
    expect(heartbeat!.system[0]!.text).toContain("open one (case.open)");
  });

  it("describes the case fields as something to use, not something to avoid", async () => {
    const [mate, next] = await prompts();
    type Schema = { properties: Record<string, { description?: string; properties?: Record<string, { description?: string }> }> };
    const mateSchema = JSON.parse(mate!.outputConfig.textFormat.structure.jsonSchema.schema) as Schema;
    const directorSchema = JSON.parse(next!.outputConfig.textFormat.structure.jsonSchema.schema) as Schema;
    expect(mateSchema.properties.case!.description).toContain("Use this to open a case");
    expect(mateSchema.properties.case!.properties!.open!.description).toContain("question the crew disagrees about or wants settled");
    expect(directorSchema.properties.case!.description).toContain("when a member asks the crew to settle or find out something");
  });
});

describe("a picture another character showed is described or cited, never shown again", () => {
  const sensedNothing = (more: Partial<MateTurnInput> = {}) => input({
    shown: { messageId: "l-deep", by: "Deep Focus", label: "speculation", note: "A large dark animal.", image: new Uint8Array([1]) }, ...more,
  });

  it("tells a Mate it may describe or cite a shown picture, and may set showImage only for its own sensed picture", async () => {
    const requests: { system: { text: string }[]; outputConfig: { textFormat: { structure: { jsonSchema: { schema: string } } } } }[] = [];
    const client = { send: async (command: { input: (typeof requests)[number] }) => { requests.push(command.input); return { output: { message: { content: [{ text: "{}" }] } } }; } };
    await new BedrockChannelModel({ region: "us-east-1", mateModelId: "m", directorModelId: "d", client: client as never }).speak(sensedNothing());
    const text = requests[0]!.system[0]!.text;
    expect(text).toContain("You may describe it or cite it in your words, and that is not showing it");
    expect(text).toContain("set showImage true only for a picture your own device took and gave you this turn (sensed), never for one another character showed");
    const schema = JSON.parse(requests[0]!.outputConfig.textFormat.structure.jsonSchema.schema) as { properties: Record<string, { description?: string }> };
    expect(schema.properties.showImage!.description).toContain("Never true for a picture another character showed");
  });

  it("counts one rescue for showImage on a picture it did not sense, and shows nothing", () => {
    const { result, heard } = run(speak({ say: "That deer again.", showImage: true, picture: "A deer." }), sensedNothing());
    expect(result).toMatchObject({ showImage: false, picture: null });
    expect(heard).toEqual(["showed a picture it had not sensed"]);
  });

  it("counts nothing for describing or citing a shown picture without showing it", () => {
    const { result, heard } = run(speak({ say: "Deep Focus's frame shows a deer, I think.", showImage: false, picture: "A deer." }), sensedNothing());
    expect(result).toMatchObject({ showImage: false, picture: null, say: "Deep Focus's frame shows a deer, I think." });
    expect(heard).toEqual([]);
  });
});

describe("Concluded only when a record shows the answer", () => {
  const close = (block: Record<string, unknown>, given = input({ case: openCase() })) => run(speak({ case: { close: block } }), given);

  it("drops a Concluded close that cites only characters' own lines, and counts one rescue", () => {
    const { result, heard } = close({ outcome: "concluded", reason: "Most likely a small animal.", answeredBy: ["l-deep", "l-chal"] });
    expect(result.case).toBeUndefined();
    expect(heard).toEqual([expect.stringContaining("a likely answer must end unresolved")]);
  });

  it("keeps it when it cites an Observation a line cited, the Observation it sensed, or a member's line", () => {
    for (const answeredBy of [["o-second"], ["l-member-later"], ["l-deep", "l-owner"]]) {
      expect(close({ outcome: "concluded", reason: "It shows a deer.", answeredBy }).result.case?.close?.answeredBy, answeredBy.join()).toEqual(answeredBy.filter((id) => id !== "l-deep"));
    }
    const sensed = { id: "o-fresh", source: "Deck cam", at, summary: "Frame." };
    expect(close({ outcome: "concluded", reason: "x", answeredBy: ["o-fresh", "l-chal"] }, input({ case: openCase(), sensed })).result.case?.close?.answeredBy).toEqual(["o-fresh"]);
  });

  it("Property: a Concluded close is kept exactly when it cites at least one record, and only records are kept", () => {
    fc.assert(fc.property(fc.subarray(["l-deep", "l-chal", "l-owner", "l-member-later", "o-deer", "o-second", "nope"], { maxLength: 5 }), (ids) => {
      const records = ids.filter((id) => ["l-owner", "l-member-later", "o-deer", "o-second"].includes(id));
      const { result } = close({ outcome: "concluded", reason: "x", answeredBy: ids });
      if (records.length === 0) expect(result.case?.close).toBeUndefined();
      else expect(result.case?.close?.answeredBy).toEqual(records);
    }));
  });

  it("keeps an Unresolved close's best guess as a guess, and the Director's close follows the same rule", () => {
    expect(close({ outcome: "unresolved", reason: "Could not tell.", stillUnknown: ["What it was."], bestGuess: " A small animal, probably. " }).result.case?.close)
      .toEqual({ outcome: "unresolved", reason: "Could not tell.", stillUnknown: ["What it was."], bestGuess: "A small animal, probably." });
    const direction: DirectorInput = {
      world: { name: "Cottage", description: "" }, scenario: "", situation: "", crew: [moulder], recent: lines, actsOnItsOwn: false,
      readings: [{ source: "Bench", summary: "86%", at, id: "r1" }], case: openCase(),
    };
    expect(validateDirectorChoice({ mateId: "", request: "", case: { close: { outcome: "concluded", reason: "x", answeredBy: ["l-deep"] } } }, direction).case).toBeUndefined();
    expect(validateDirectorChoice({ mateId: "", request: "", case: { close: { outcome: "concluded", reason: "x", answeredBy: ["r1", "l-deep"] } } }, direction).case?.close?.answeredBy).toEqual(["r1"]);
    expect(validateDirectorChoice({ mateId: "", request: "", case: { close: { outcome: "concluded", reason: "x", answeredBy: ["o-second"] } } }, direction).case?.close?.answeredBy).toEqual(["o-second"]);
  });

  it("tells Mates and the Director that a likely answer is unresolved, and to reopen a closed question on new evidence, in the instructions and the close schema", async () => {
    const requests: { system: { text: string }[]; outputConfig: { textFormat: { structure: { jsonSchema: { schema: string } } } } }[] = [];
    const client = { send: async (command: { input: (typeof requests)[number] }) => { requests.push(command.input); return { output: { message: { content: [{ text: "{}" }] } } }; } };
    const model = new BedrockChannelModel({ region: "us-east-1", mateModelId: "m", directorModelId: "d", client: client as never });
    const empty = { world: { name: "", description: "" }, scenario: "", situation: "", crew: [], recent: [], actsOnItsOwn: true };
    await model.speak(input());
    await model.next(empty);
    await model.heartbeat(empty);
    const [mate, next, beat] = requests as [(typeof requests)[number], (typeof requests)[number], (typeof requests)[number]];
    for (const request of [mate, next, beat]) {
      expect(request.system[0]!.text).toContain("concluded ONLY when a record");
      expect(request.system[0]!.text).toContain("case.open with reopens set to its id");
    }
    expect(mate.system[0]!.text).toContain("a likely, probable or most-likely answer, or anyone's guess, is not an answer");
    expect(mate.system[0]!.text).toContain("do not say there is nothing to revise");
    expect(mate.system[0]!.text).toContain("If case.nothingNew is true");
    for (const request of [mate, next]) {
      const text = request.outputConfig.textFormat.structure.jsonSchema.schema;
      expect(text).toContain("a likely, probable or most-likely answer is not concluded");
      expect(text).toContain("A character's own line is not a record");
      expect(text).toContain("bestGuess");
    }
  });
});

describe("nothing new has reached the case since a Mate's own last line", () => {
  const l = (id: string, kind: "mate" | "member" | "director" | "card", speaker: string, extra: { observationIds?: string[]; picture?: string } = {}) => ({ id, kind, speaker, ...extra });
  const base = [l("a", "member", "Owner"), l("mine", "mate", "Moulder", { observationIds: ["o1"] })];

  it("is true when only Mate lines that cite nothing new, and Director lines, follow", () => {
    const after = [...base, l("b", "mate", "Scullery"), l("c", "director", "Director", { observationIds: ["o9"] }), l("d", "mate", "Deep Focus", { observationIds: ["o1"] })];
    expect(nothingNewSince(after, "mine", null)).toBe(true);
    expect(nothingNewSince(after, "mine", "o1")).toBe(true);
  });

  it("is false for a member line, a card, a shown picture, a new Observation in a line, or a new Observation sensed", () => {
    expect(nothingNewSince([...base, l("m", "member", "Owner")], "mine", null)).toBe(false);
    expect(nothingNewSince([...base, l("k", "card", "Bench")], "mine", null)).toBe(false);
    expect(nothingNewSince([...base, l("p", "mate", "Deep Focus", { picture: "A deer." })], "mine", null)).toBe(false);
    expect(nothingNewSince([...base, l("n", "mate", "Deep Focus", { observationIds: ["o2"] })], "mine", null)).toBe(false);
    expect(nothingNewSince(base, "mine", "o2")).toBe(false);
  });

  it("is false when the Mate has no line in the case yet, or its last line is older than the lines it was given", () => {
    expect(nothingNewSince(base, null, null)).toBe(false);
    expect(nothingNewSince(base, "gone", null)).toBe(false);
  });

  it("Property: it is true exactly when no later line (Director lines never count) is a member, card or picture line or cites an Observation not cited up to its own line", () => {
    const line = fc.record({
      kind: fc.constantFrom("mate", "member", "director", "card" as const),
      obs: fc.subarray(["o1", "o2", "o3"], { maxLength: 2 }),
      picture: fc.boolean(),
    });
    fc.assert(fc.property(fc.array(line, { maxLength: 6 }), fc.subarray(["o1", "o2"], { maxLength: 1 }), (later, sensed) => {
      const lines = [...base, ...later.map((item, index) => l(`x${index}`, item.kind as "mate", "S", { observationIds: item.obs, ...(item.picture ? { picture: "p" } : {}) }))];
      const expected = !(sensed[0] === "o2") && later.every((item) => item.kind === "director" || (item.kind !== "member" && item.kind !== "card" && !item.picture && item.obs.every((id) => id === "o1")));
      expect(nothingNewSince(lines, "mine", sensed[0] ?? null)).toBe(expected);
    }));
  });
});
