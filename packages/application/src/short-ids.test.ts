import { describe, expect, it } from "vitest";

import { BedrockChannelModel, validateConsolidation, type ConsolidationInput, type ReflectionInput } from "./channel.js";
import { ShortIds, shortConsolidation, shortReflection } from "./short-ids.js";

const uuid = (n: number) => `0000000${n}-aaaa-bbbb-cccc-dddddddddddd`;

const reflectionInput: ReflectionInput = {
  world: { name: "W", description: "" }, scenario: "", situation: "",
  mate: { name: "M", identitySummary: "", body: null, traits: [], beliefs: [{ id: uuid(1), summary: "It walks by.", disposition: "supported" }], goals: [], feelings: [], memories: [] },
  others: [],
  lines: [{ id: uuid(2), speaker: "M", kind: "mate", text: "Hello.", at: "t" }],
  exchange: {
    observations: [{ id: uuid(3), own: true }],
    lines: [{ id: uuid(2), speakerKind: "member", own: false, memberUserId: uuid(4), speaker: "Owner" }],
    readings: [{ id: uuid(3), at: "t", summary: "A shape.", own: true }],
    members: [{ memberUserId: uuid(4), name: "Owner" }],
  },
  held: [{ id: uuid(5), account: "Something crossed." }],
};

describe("short ids for the model", () => {
  it("numbers each prefix on its own, so the Channel's keys are the same whatever other prefixes are used", () => {
    const channel = new ShortIds();
    const shared = new ShortIds();
    const keys = (ids: ShortIds) => [ids.short("m", "x"), ids.short("l", "y"), ids.short("m", "z"), ids.short("m", "x"), ids.short("r", "x")];
    expect(keys(channel)).toEqual(["m1", "l1", "m2", "m1", "r1"]);
    shared.short("c", "x");
    shared.short("k", "y");
    expect(keys(shared)).toEqual(["m1", "l1", "m2", "m1", "r1"]);
    expect(shared.real("m2")).toBe("z");
    expect(shared.real("c1")).toBe("x");
  });

  it("shows a reflection short ids and maps its answer back to the real ones", () => {
    const { shown, real } = shortReflection(reflectionInput);
    expect(JSON.stringify(shown)).not.toContain("aaaa-bbbb");
    const answer = real({
      beliefs: [{ id: "b1", summary: "S.", disposition: "supported", sources: [{ kind: "sensed", ids: ["r1"] }] }],
      decision: {
        sameAs: "m1",
        keep: { account: "A.", sources: [{ kind: "told_by_member", ids: ["l1"] }, { kind: "concluded", ids: ["r1", "l1"] }] },
        people: [{ memberUserId: "p1", learned: "x", sources: [{ kind: "told_by_member", ids: ["l1"] }] }],
      },
    }) as { beliefs: { id: string; sources: { ids: string[] }[] }[]; decision: { sameAs: string; keep: { sources: { ids: string[] }[] }; people: { memberUserId: string }[] } };
    expect(answer.beliefs[0]).toMatchObject({ id: uuid(1), sources: [{ ids: [uuid(3)] }] });
    expect(answer.decision.sameAs).toBe(uuid(5));
    expect(answer.decision.keep.sources.map((source) => source.ids)).toEqual([[uuid(2)], [uuid(3), uuid(2)]]);
    expect(answer.decision.people[0]?.memberUserId).toBe(uuid(4));
  });

  it("leaves an id the model made up as it is, so the validator drops it", () => {
    const input: ConsolidationInput = {
      world: { name: "W", description: "" }, mate: { name: "M", identitySummary: "", traits: [] },
      memories: [uuid(1), uuid(2)].map((id) => ({ id, account: id, take: "", importance: 3, about: [], from: "x", to: "y", kinds: [], createdAt: "z" })),
      unconsolidated: [uuid(1)], beliefs: [{ id: uuid(9), summary: "S.", disposition: "supported", formedFrom: [uuid(1)] }],
    };
    const { shown, real } = shortConsolidation(input);
    expect((shown as { memories: { id: string }[] }).memories.map((memory) => memory.id)).toEqual(["m1", "m2"]);
    const heard: string[] = [];
    const result = validateConsolidation(real({
      beliefs: [], mergeBeliefs: [{ keep: "b1", retire: ["b7"] }],
      merge: [{ keep: "m1", retire: ["m2", "m7"] }, { keep: "m8", retire: ["m1"] }], lower: [], contradicted: [],
    }), input, (what) => heard.push(what));
    expect(result.merge).toEqual([{ keep: uuid(1), retire: [uuid(2)] }]);
    expect(result.mergeBeliefs).toEqual([]);
    expect(heard).toContain("a merge kept a memory it does not hold");
  });

  it("sends the model short ids and the stated limits, and reads its short-id answer back", async () => {
    const sent: { messages: { content: { text: string }[] }[]; outputConfig: { textFormat: { structure: { jsonSchema: { schema: string } } } } }[] = [];
    const answer = {
      beliefs: [{ id: "b1", summary: "It walks by, later too.", disposition: "supported", sources: [] }], goals: [], feelings: [],
      decision: { reason: "Same.", sameAs: "m1", keep: { account: "Again.", take: "", importance: 2, about: [], sources: [] }, people: [] },
    };
    const client = { send: async (command: { input: (typeof sent)[number] }) => {
      sent.push(command.input);
      return { output: { message: { content: [{ text: JSON.stringify(answer) }] } } };
    } };
    const model = new BedrockChannelModel({ region: "us-east-1", mateModelId: "m", directorModelId: "d", client: client as never });
    const reflection = await model.reflect(reflectionInput);
    expect(sent[0]!.messages[0]!.content[0]!.text).toContain('"id":"m1"');
    expect(sent[0]!.messages[0]!.content[0]!.text).not.toContain("aaaa-bbbb");
    expect(reflection.beliefs[0]).toMatchObject({ id: uuid(1), summary: "It walks by, later too." });
    expect(reflection.decision.sameAs).toBe(uuid(5));
    const schema = sent[0]!.outputConfig.textFormat.structure.jsonSchema.schema;
    for (const limit of ["at most 500 characters", "at most two sentences and at most 300 characters", "at most 200 characters", "at most 300 characters", "at most six"]) {
      expect(schema).toContain(limit);
    }
  });
});
