import { describe, expect, it } from "vitest";

import { VertexMateDrafter } from "./vertex-mate-drafter.js";

const brief = { brief: "A grumpy lighthouse keeper in the porch light.", world: { name: "W", description: "D", scenario: "S" }, others: [] };

function drafter(reply: Response | (() => never)) {
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init.body)) as Record<string, unknown> });
    if (typeof reply === "function") reply();
    return reply as Response;
  }) as unknown as typeof fetch;
  return { calls, drafter: new VertexMateDrafter({ project: "p", model: "gemini-3.8-flash", tokens: async () => "t", fetcher }) };
}

const answer = (text: string) => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "thinking", thought: true }, { text }] } }] }));

describe("VertexMateDrafter", () => {
  it("asks Gemini for JSON in the draft's schema and reads the answer, leaving out its thinking", async () => {
    const { calls, drafter: d } = drafter(answer(JSON.stringify({
      name: "Keeper", identitySummary: "A porch light.", traits: ["grumpy"], voice: "Gruff.", background: "", sampleLines: ["Moths."],
    })));
    expect(await d.draft(brief)).toEqual({ name: "Keeper", identitySummary: "A porch light.", traits: ["grumpy"], voice: "Gruff.", background: "", sampleLines: ["Moths."] });
    expect(calls[0]!.url).toContain("/projects/p/locations/global/publishers/google/models/gemini-3.8-flash:generateContent");
    expect(calls[0]!.body.generationConfig).toMatchObject({ responseMimeType: "application/json" });
  });

  it("drafts a Scenario in its own schema, given the World, its Mates and the Scenario now", async () => {
    const { calls, drafter: d } = drafter(answer(JSON.stringify({ scenario: "  A gentle cottage comedy.  " })));
    const scenario = await d.draftScenario({
      brief: "Make it gentler and funnier.", world: { name: "W", description: "D" }, current: "Wound tight.", mates: [{ name: "Keeper", identitySummary: "A porch light." }],
    });
    expect(scenario).toBe("A gentle cottage comedy.");
    const sent = calls[0]!.body as { generationConfig: { responseJsonSchema: { required: string[] } }; contents: { parts: { text: string }[] }[] };
    expect(sent.generationConfig.responseJsonSchema.required).toEqual(["scenario"]);
    expect(JSON.parse(sent.contents[0]!.parts[0]!.text)).toMatchObject({ currentScenario: "Wound tight.", characters: [{ name: "Keeper" }] });
    await expect(drafter(answer(JSON.stringify({ scenario: " " }))).drafter.draftScenario({
      brief: "x", world: { name: "W", description: "D" }, current: "", mates: [],
    })).rejects.toThrow("came back empty");
  });

  it("says in plain words when Gemini is busy, fails, or answers something that isn't a draft", async () => {
    await expect(drafter(new Response("", { status: 429 })).drafter.draft(brief)).rejects.toThrow("busy");
    await expect(drafter(new Response("", { status: 500 })).drafter.draft(brief)).rejects.toThrow("didn't come out");
    await expect(drafter(answer("not json")).drafter.draft(brief)).rejects.toThrow("didn't come out");
  });
});
