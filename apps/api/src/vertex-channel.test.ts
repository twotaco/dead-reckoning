import { BedrockChannelModel } from "@dead-reckoning/application";
import { describe, expect, it } from "vitest";

import { isGeminiModel, VertexChannelClient } from "./vertex-channel.js";

type Sent = { url: string; headers: Record<string, string>; body: Record<string, unknown> };

function vertex(answers: { status: number; body: unknown }[]) {
  const sent: Sent[] = [];
  const waits: number[] = [];
  const logged: string[] = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    sent.push({ url, headers: init.headers as Record<string, string>, body: JSON.parse(init.body as string) as Record<string, unknown> });
    const answer = answers.shift() ?? { status: 500, body: {} };
    return new Response(JSON.stringify(answer.body), { status: answer.status });
  }) as unknown as typeof fetch;
  const client = new VertexChannelClient({
    project: "test-project",
    tokens: async () => "token-1",
    fetcher,
    wait: async (ms) => { waits.push(ms); },
    log: (message) => logged.push(message),
  });
  return { client, sent, waits, logged };
}

const thoughtAnswer = (thought: unknown, extra: Record<string, unknown> = {}) => ({
  candidates: [{ content: { parts: [{ text: "weighing it up", thought: true }, { text: JSON.stringify(thought) }] }, finishReason: "STOP", ...extra }],
  usageMetadata: { promptTokenCount: 1200, candidatesTokenCount: 40, thoughtsTokenCount: 60 },
});

const thinkInput = {
  mate: { id: "mate-1", name: "Moulder", personality: "Curious.", capabilities: [], memories: [] },
  recent: [],
  perception: { id: "obs-1", summary: "A deer on the deck.", image: new Uint8Array([1, 2, 3]) },
} as never;

describe("Gemini for the Channel", () => {
  it("tells Gemini model ids from Bedrock ones", () => {
    expect(isGeminiModel("gemini-3.8-flash")).toBe(true);
    expect(isGeminiModel("us.anthropic.claude-sonnet-4-6")).toBe(false);
  });

  it("asks Vertex AI the Channel's request: instructions, input, picture, schema and thinking level", async () => {
    const { client, sent } = vertex([{ status: 200, body: thoughtAnswer({ urge: 3, reason: "a deer" }) }]);
    const model = new BedrockChannelModel({ region: "us-east-1", mateModelId: "gemini-3.8-flash", directorModelId: "gemini-3.8-flash", client });

    await model.think(thinkInput).catch(() => null);

    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe("https://aiplatform.googleapis.com/v1/projects/test-project/locations/global/publishers/google/models/gemini-3.8-flash:generateContent");
    expect(sent[0]!.headers.Authorization).toBe("Bearer token-1");
    // Priority PayGo: the same request, served from Google's priority capacity.
    expect(sent[0]!.headers["X-Vertex-AI-LLM-Request-Type"]).toBe("shared");
    expect(sent[0]!.headers["X-Vertex-AI-LLM-Shared-Request-Type"]).toBe("priority");
    const body = sent[0]!.body as {
      systemInstruction: { parts: { text: string }[] };
      contents: { role: string; parts: { text?: string; inlineData?: { mimeType: string; data: string } }[] }[];
      generationConfig: { maxOutputTokens: number; responseMimeType: string; responseJsonSchema: { type: string }; thinkingConfig: { thinkingLevel: string } };
    };
    expect(body.systemInstruction.parts[0]!.text.length).toBeGreaterThan(100);
    expect(JSON.parse(body.contents[0]!.parts[0]!.text!)).toMatchObject({ task: "think_about_what_you_perceived" });
    expect(body.contents[0]!.parts[1]).toEqual({ inlineData: { mimeType: "image/jpeg", data: Buffer.from([1, 2, 3]).toString("base64") } });
    expect(body.generationConfig.responseMimeType).toBe("application/json");
    expect(body.generationConfig.responseJsonSchema.type).toBe("object");
    expect(body.generationConfig.thinkingConfig).toEqual({ thinkingLevel: "low" });
    // The Channel's 600-token answer, plus room for Gemini's thinking.
    expect(body.generationConfig.maxOutputTokens).toBe(4_600);
  });

  it("answers in Bedrock's shape: the answer without the thinking, and thinking counted as output", async () => {
    const { client } = vertex([{ status: 200, body: thoughtAnswer({ urge: 3 }) }]);
    const answer = await client.send({ input: { modelId: "gemini-3.8-flash", messages: [] } });
    expect(answer).toEqual({
      output: { message: { role: "assistant", content: [{ text: JSON.stringify({ urge: 3 }) }] } },
      stopReason: "STOP",
      usage: { inputTokens: 1200, outputTokens: 100 },
    });
  });

  it("notes an answer cut short", async () => {
    const { client, logged } = vertex([{ status: 200, body: thoughtAnswer({}, { finishReason: "MAX_TOKENS" }) }]);
    await client.send({ input: { modelId: "gemini-3.8-flash", messages: [] } });
    expect(logged).toEqual(["Gemini gemini-3.8-flash stopped with MAX_TOKENS."]);
  });

  it("waits and asks again when Gemini is busy, then answers", async () => {
    const { client, sent, waits } = vertex([
      { status: 429, body: {} },
      { status: 503, body: {} },
      { status: 200, body: thoughtAnswer({ urge: 1 }) },
    ]);
    const answer = await client.send({ input: { modelId: "gemini-3.8-flash", messages: [] } }) as { output: { message: { content: { text: string }[] } } };
    expect(sent).toHaveLength(3);
    expect(waits).toEqual([1_000, 2_000]);
    expect(answer.output.message.content[0]!.text).toBe(JSON.stringify({ urge: 1 }));
  });

  it("gives up after six busy answers, and at once on a refusal", async () => {
    const busy = vertex(Array.from({ length: 6 }, () => ({ status: 429, body: { error: "busy" } })));
    await expect(busy.client.send({ input: { modelId: "gemini-3.8-flash", messages: [] } })).rejects.toThrow("answered 429");
    expect(busy.sent).toHaveLength(6);

    const refused = vertex([{ status: 403, body: { error: "denied" } }]);
    await expect(refused.client.send({ input: { modelId: "gemini-3.8-flash", messages: [] } })).rejects.toThrow("answered 403");
    expect(refused.sent).toHaveLength(1);
  });

  it("hands a chosen speaker's empty answer and Gemini's finish reason on, so a turn with no line can be logged", async () => {
    const { client } = vertex([{ status: 200, body: thoughtAnswer({ say: "" }, { finishReason: "SAFETY" }) }]);
    const model = new BedrockChannelModel({ region: "x", mateModelId: "gemini-3.8-flash", directorModelId: "gemini-3.8-flash", client });
    const turn = await model.speak({ mate: { id: "m", name: "Porch", actions: [], senses: [] }, crew: [], recent: [] } as never);
    expect(turn).toMatchObject({ say: null, silence: { stopReason: "SAFETY", answer: JSON.stringify({ say: "" }) } });
  });

  it("keeps a turn that is not an object as no line, with what the model returned, instead of dropping it unseen", async () => {
    const { client } = vertex([{ status: 200, body: thoughtAnswer([{ say: "Rain on the deck." }]) }]);
    const model = new BedrockChannelModel({ region: "x", mateModelId: "gemini-3.8-flash", directorModelId: "gemini-3.8-flash", client });
    const turn = await model.speak({ mate: { id: "m", name: "Porch", actions: [], senses: [] }, crew: [], recent: [] } as never);
    expect(turn).toMatchObject({ say: null, silence: { stopReason: "STOP", answer: '[{"say":"Rain on the deck."}]' } });
  });
});
