import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { ConverseCommand } from "@aws-sdk/client-bedrock-runtime";
import { describe, expect, it } from "vitest";

import { fixtureMaterial, fixturePlan } from "./day.fixture.js";
import { EPISODE_INSTRUCTIONS, EpisodePlanError, SCRIPT_TASK, STORY_TASK, scriptSchema, storySchema, writeEpisodePlan } from "./plan.js";

const material = fixtureMaterial();
const { story, ...script } = fixturePlan();
const answer = (value: unknown) => ({ output: { message: { content: [{ text: typeof value === "string" ? value : JSON.stringify(value) }] } } });

/** A stub model with the `send(ConverseCommand)` shape: it answers in turn, and keeps what it was asked. */
function stub(...answers: readonly (unknown | Error)[]) {
  const asked: { schema: string; text: string; system: string }[] = [];
  const queue = [...answers];
  return {
    asked,
    client: {
      send: async (command: ConverseCommand) => {
        const input = command.input as unknown as {
          system: { text: string }[]; messages: { content: { text: string }[] }[];
          outputConfig: { textFormat: { structure: { jsonSchema: { name: string } } } };
        };
        asked.push({ schema: input.outputConfig.textFormat.structure.jsonSchema.name, text: input.messages[0]!.content[0]!.text, system: input.system[0]!.text });
        const next = queue.shift();
        if (next instanceof Error) throw next;
        return answer(next);
      },
    },
  };
}
const config = (client: ReturnType<typeof stub>["client"], throttleBackoffMs = 0) => ({ region: "us-east-1", modelId: "test-model", client, throttleBackoffMs });

describe("writeEpisodePlan (Requirements 3.1, 7.2)", () => {
  it("settles the Day_Story, then writes the script from it", async () => {
    const model = stub(story, script);
    const plan = await writeEpisodePlan(material, config(model.client));
    expect(plan).toEqual({ story, ...script });
    expect(model.asked.map((call) => call.schema)).toEqual(["day_story", "episode_script"]);
    // The script call is given the Day_Story, the chosen Moment in full and the others as digests, and no file paths.
    const request = JSON.parse(model.asked[1]!.text) as { dayStory: unknown; moments: { key: string }[]; otherMoments: { key: string; digest: string }[] };
    expect(request.dayStory).toEqual(story);
    expect(request.moments.map((moment) => moment.key)).toEqual(["k1", "k2"]);
    expect(request.otherMoments.map((moment) => moment.key)).toEqual(["k3"]);
    expect((request as unknown as { forTheClose: unknown[] }).forTheClose).toEqual([]);
    // Nor any stored id: the fixture's are all "stored-…", "obs-…", "mate-…", "user-…", "line-…", "thought-…" and the like.
    const sent = model.asked.map((call) => call.text).join();
    expect(sent).not.toContain("/tmp/");
    for (const stored of ["stored-", "obs-", "mate-1", "user-1", "line-1", "thought-1", "action-1", "fact-1", "belief-1", "memory-1"]) {
      expect(sent).not.toContain(stored);
    }
  });

  it("gives the script what the story's changed and open items cite from other moments, for the close", async () => {
    const closing = { ...story, moments: [story.moments[0]!], open: [{ text: "Will the battery hold?", cites: ["l3"] }] };
    const model = stub(closing, script);
    await writeEpisodePlan(material, config(model.client));
    const request = JSON.parse(model.asked[1]!.text) as { forTheClose: { key: string; lines: { key: string }[]; captures: { key: string }[] }[] };
    expect(request.forTheClose).toEqual([expect.objectContaining({ key: "k2", lines: [expect.objectContaining({ key: "l3" })], captures: [expect.objectContaining({ key: "c3" })] })]);
  });

  it("asks once more when an answer cannot be read, and uses the second", async () => {
    const model = stub("{not json", story, script);
    expect((await writeEpisodePlan(material, config(model.client))).title).toBe(script.title);
    expect(model.asked[1]!.text).toContain("not valid JSON");
  });

  it("reads an answer wrapped in a Markdown code fence", async () => {
    const model = stub(`\`\`\`json\n${JSON.stringify(story)}\n\`\`\``, `\`\`\`\n${JSON.stringify(script)}\n\`\`\`\n`);
    expect(await writeEpisodePlan(material, config(model.client))).toEqual({ story, ...script });
    expect(model.asked).toHaveLength(2);
  });

  it("retries a story call the model failed", async () => {
    const model = stub(new Error("throttled"), story, script);
    expect((await writeEpisodePlan(material, config(model.client))).title).toBe(script.title);
    expect(model.asked.map((call) => call.schema)).toEqual(["day_story", "day_story", "episode_script"]);
    expect(model.asked[1]!.text).toContain("throttled");
  });

  it("asks again with the problems found, and fails with the reasons when the second answer fails too", async () => {
    const bad = { ...script, shots: script.shots.map((shot) => ({ ...shot, speaker: shot.speaker === "m1" ? "m9" : shot.speaker })) };
    const model = stub(story, bad, bad);
    const error = await writeEpisodePlan(material, config(model.client)).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(EpisodePlanError);
    expect((error as EpisodePlanError).problems.join()).toMatch(/spoken by m9, who is not a Mate of the Crew/u);
    expect(model.asked[2]!.text).toContain("spoken by m9, who is not a Mate of the Crew");
    // Asked again, the model sees its earlier answer too.
    expect(model.asked[2]!.text).toContain(`Your previous answer was:\n${JSON.stringify(bad)}`);
  });

  it("waits a little before asking again after the model service throttled", async () => {
    const throttled = Object.assign(new Error("Too many requests, please wait."), { name: "ThrottlingException" });
    const model = stub(throttled, story, script);
    const started = Date.now();
    await writeEpisodePlan(material, config(model.client, 200));
    expect(Date.now() - started).toBeGreaterThanOrEqual(190);
    // Any other failure is asked again at once.
    const other = stub(new Error("bad gateway"), story, script);
    const quick = Date.now();
    await writeEpisodePlan(material, config(other.client, 5_000));
    expect(Date.now() - quick).toBeLessThan(1_000);
  });

  it("fails a story that cites nothing twice, before any script is written", async () => {
    const uncited = { ...story, moments: [{ momentKey: "k1", why: "", cites: [] }] };
    const model = stub(uncited, uncited);
    await expect(writeEpisodePlan(material, config(model.client))).rejects.toThrow(/day story failed twice/u);
    expect(model.asked.map((call) => call.schema)).toEqual(["day_story", "day_story"]);
  });

  it("builds its enums from this day's keys only", () => {
    const enumOf = (schema: unknown, ...path: string[]) => path.reduce((node: unknown, key) => (node as Record<string, unknown>)[key], schema) as { enum: string[] };
    const storyShape = storySchema(material);
    expect(enumOf(storyShape, "properties", "moments", "items", "properties", "momentKey").enum).toEqual(["k1", "k2", "k3"]);
    expect(enumOf(storyShape, "properties", "centre", "items").enum).toEqual(["m1", "m2"]);
    // Citations name records of the day, never an earlier episode's cover.
    const cites = enumOf(storyShape, "properties", "moments", "items", "properties", "cites", "items").enum;
    expect(cites).toContain("t2");
    expect(cites).not.toContain("c9");
    const shot = (scriptSchema(material, story) as { properties: { shots: { items: unknown } } }).properties.shots.items;
    expect(enumOf(shot, "properties", "captureKey").enum).toEqual(["", "c1", "c2", "c3", "c9"]);
    expect(enumOf(shot, "properties", "speaker").enum).toEqual(["", "m1", "m2", "y1"]);
    // Sources: the Mates' own lines and Thoughts, Memories kept today, Beliefs changed today, and members' lines; never a card.
    expect(enumOf(shot, "properties", "sources", "items").enum.sort()).toEqual(["b1", "e1", "l1", "l2", "l3", "t1", "t2", "t3"]);
    // A story that chose only k1 offers only k1's captures, lines and Thoughts, with the earlier cover, Memories and Beliefs.
    const onlyDeer = { ...story, moments: [story.moments[0]!] };
    const narrowed = (scriptSchema(material, onlyDeer) as { properties: { shots: { items: unknown } } }).properties.shots.items;
    expect(enumOf(narrowed, "properties", "captureKey").enum).toEqual(["", "c1", "c2", "c9"]);
    expect(enumOf(narrowed, "properties", "sources", "items").enum.sort()).toEqual(["b1", "e1", "l1", "l2", "t1", "t2"]);
    // What the story's changed and open items cite is offered too, for the settled and close shots.
    const closing = { ...onlyDeer, open: [{ text: "Will the battery hold?", cites: ["l3"] }] };
    const widened = (scriptSchema(material, closing) as { properties: { shots: { items: unknown } } }).properties.shots.items;
    expect(enumOf(widened, "properties", "captureKey").enum).toEqual(["", "c1", "c2", "c3", "c9"]);
    expect(enumOf(widened, "properties", "sources", "items").enum).toContain("l3");
    expect(enumOf(widened, "properties", "sources", "items").enum).not.toContain("t3");
    // A story with no throughline leaves the whole day open.
    const none = { ...story, noThroughline: true, throughline: "", moments: [] };
    const open = (scriptSchema(material, none) as { properties: { shots: { items: unknown } } }).properties.shots.items;
    expect(enumOf(open, "properties", "captureKey").enum).toEqual(["", "c1", "c2", "c3", "c9"]);
  });

  it("tells the writer never to guess a member's gender", () => {
    expect(EPISODE_INSTRUCTIONS).toMatch(/Never guess anyone's gender: when a pronoun is needed for a member, use they\./u);
  });

  it("names no World, Mate, device or premise of any workspace in its instructions", () => {
    // Read the real Worlds at test time: their names, Mates and devices, and the proper nouns of their descriptions and Scenarios.
    const platform = new Set(["Mate", "Mates", "Director", "World", "Worlds", "Channel", "Scenario", "Body", "Animates"]);
    const named = readdirSync("workspaces").filter((file) => file.endsWith(".json")).flatMap((file) => {
      const world = JSON.parse(readFileSync(join("workspaces", file), "utf8")) as {
        name: string; description?: string; director?: { scenario?: string }; mates?: { name: string }[]; devices?: { alias?: string; name?: string }[];
      };
      const prose = `${world.description ?? ""} ${world.director?.scenario ?? ""}`;
      // A capitalised word that does not start a sentence is a name.
      const properNouns = [...prose.matchAll(/(?<![.!?:\n]\s)(?<!^)\b([A-Z][a-z]{3,})\b/gu)].map((match) => match[1]!);
      return [world.name, ...(world.mates ?? []).map((mate) => mate.name),
        ...(world.devices ?? []).flatMap((device) => [device.alias, device.name].filter((value): value is string => typeof value === "string")),
        ...properNouns].filter((word) => !platform.has(word));
    });
    expect(named.length).toBeGreaterThan(3);
    const instructions = [EPISODE_INSTRUCTIONS, STORY_TASK, SCRIPT_TASK].join("\n");
    for (const name of new Set(named)) expect(instructions, name).not.toContain(name);
  });

  it("sends no stored id, even one quoted in words", async () => {
    const quoted = { ...material, facts: [{ ...material.facts[0]!, text: "The gate is open, as 4a628c44-4a90-4b74-85a6-77078332bdbd said." }] };
    const model = stub(story, script);
    await writeEpisodePlan(quoted, config(model.client));
    expect(model.asked.map((call) => call.text).join()).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/u);
    expect(model.asked[0]!.text).toContain("The gate is open, as [id] said.");
  });
});
