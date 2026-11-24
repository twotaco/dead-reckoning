/**
 * Gemini on Vertex AI for the Channel. `BedrockChannelModel` keeps building every request (the
 * instructions, the JSON input, the picture, the answer schema) as a Bedrock ConverseCommand and
 * keeps validating every answer; this client answers those commands from Gemini instead of Bedrock.
 * The server signs in to Google as the portraits do (`googleTokens`): federated from the task's
 * AWS role, with no key kept.
 */
import { googleTokens, type GoogleTokenSource } from "./vertex-portraits.js";

type ConverseBlock = { text?: string; image?: { format?: string; source?: { bytes?: Uint8Array } } };
type ConverseRequest = {
  modelId: string;
  system?: { text?: string }[];
  messages?: { role: string; content: ConverseBlock[] }[];
  inferenceConfig?: { maxTokens?: number; temperature?: number };
  outputConfig?: { textFormat?: { structure?: { jsonSchema?: { schema?: string } } } };
};
type GeminiResponse = {
  candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] }; finishReason?: string }[];
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
};

/** Model ids the Channel sends to Vertex AI rather than Bedrock. */
export const isGeminiModel = (modelId: string): boolean => modelId.startsWith("gemini-");

export type VertexChannelConfig = Readonly<{
  /** The Google Cloud project billed for the Channel's model calls. */
  project: string;
  /** Vertex AI location; the newest Gemini models answer only at "global". */
  location?: string;
  /** Gemini's thinking level. "low" was chosen by the scene evals on 20 November 2026: higher was slower and no better. */
  thinkingLevel?: string;
  /** Output tokens added for Gemini's thinking, which counts against the limit the Channel sizes for the answer alone. */
  thinkingRoom?: number;
  tokens?: GoogleTokenSource;
  fetcher?: typeof fetch;
  /** Waits before a retry; injectable so tests don't sleep. */
  wait?: (ms: number) => Promise<void>;
  log?: (message: string) => void;
}>;

const ATTEMPTS = 6;

/**
 * Every Channel call asks for Priority PayGo: served from Google's priority capacity at a higher per-token rate, and at
 * the standard tier only when none is spare. Measured side by side on 24 November 2026 in bursts of 7 calls like one
 * Channel line: the slowest call of a burst took 6.1 s at the median with priority against 57.1 s on the standard tier.
 */
export const PRIORITY_HEADERS: Readonly<Record<string, string>> = {
  "X-Vertex-AI-LLM-Request-Type": "shared",
  "X-Vertex-AI-LLM-Shared-Request-Type": "priority",
};

export class VertexChannelClient {
  readonly #config: VertexChannelConfig;
  readonly #tokens: GoogleTokenSource;
  readonly #fetch: typeof fetch;
  readonly #wait: (ms: number) => Promise<void>;

  constructor(config: VertexChannelConfig) {
    this.#config = config;
    this.#tokens = config.tokens ?? googleTokens();
    this.#fetch = config.fetcher ?? fetch;
    this.#wait = config.wait ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  /** Answers a Bedrock ConverseCommand (only its `input` is read) in Bedrock's shape. */
  async send(command: { input: unknown }, options?: { abortSignal?: AbortSignal }): Promise<unknown> {
    const request = command.input as ConverseRequest;
    const location = this.#config.location ?? "global";
    const host = location === "global" ? "aiplatform.googleapis.com" : `${location}-aiplatform.googleapis.com`;
    const url = `https://${host}/v1/projects/${encodeURIComponent(this.#config.project)}/locations/${location}`
      + `/publishers/google/models/${encodeURIComponent(request.modelId)}:generateContent`;
    const body = JSON.stringify(geminiRequest(request, this.#config.thinkingLevel ?? "low", this.#config.thinkingRoom ?? 4_000));
    for (let attempt = 1; ; attempt += 1) {
      const response = await this.#fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${await this.#tokens()}`, ...PRIORITY_HEADERS },
        body,
        ...(options?.abortSignal === undefined ? {} : { signal: options.abortSignal }),
      });
      // Busy or briefly unavailable: wait and ask again, as the Bedrock client does when throttled.
      if ((response.status === 429 || response.status >= 500) && attempt < ATTEMPTS && options?.abortSignal?.aborted !== true) {
        this.#config.log?.(`Gemini ${request.modelId} answered ${response.status}; asking again (${attempt}).`);
        await this.#wait(500 * 2 ** attempt);
        continue;
      }
      if (!response.ok) {
        throw new Error(`Gemini ${request.modelId} answered ${response.status}: ${(await response.text()).slice(0, 300)}`);
      }
      return bedrockAnswer(await response.json() as GeminiResponse, request.modelId, this.#config.log);
    }
  }
}

/** The ConverseCommand input as a Vertex AI generateContent body. */
export function geminiRequest(request: ConverseRequest, thinkingLevel: string, thinkingRoom: number): unknown {
  const schemaText = request.outputConfig?.textFormat?.structure?.jsonSchema?.schema;
  const parts = (request.messages ?? []).flatMap((message) => message.content).map((block) => (block.image?.source?.bytes !== undefined
    ? { inlineData: { mimeType: block.image.format === "png" ? "image/png" : "image/jpeg", data: Buffer.from(block.image.source.bytes).toString("base64") } }
    : { text: block.text ?? "" }));
  return {
    systemInstruction: { parts: [{ text: (request.system ?? []).map((block) => block.text ?? "").join("\n\n") }] },
    contents: [{ role: "user", parts }],
    generationConfig: {
      maxOutputTokens: (request.inferenceConfig?.maxTokens ?? 1_000) + thinkingRoom,
      ...(request.inferenceConfig?.temperature === undefined ? {} : { temperature: request.inferenceConfig.temperature }),
      responseMimeType: "application/json",
      ...(schemaText === undefined ? {} : { responseJsonSchema: JSON.parse(schemaText) as unknown }),
      thinkingConfig: { thinkingLevel },
    },
  };
}

/** Gemini's answer in the shape `BedrockChannelModel` reads: the answer text (not the thinking) and the token counts. */
export function bedrockAnswer(answer: GeminiResponse, modelId: string, log?: (message: string) => void): unknown {
  const candidate = answer.candidates?.[0];
  if (candidate?.finishReason !== undefined && candidate.finishReason !== "STOP") log?.(`Gemini ${modelId} stopped with ${candidate.finishReason}.`);
  const text = (candidate?.content?.parts ?? []).filter((part) => part.thought !== true).map((part) => part.text ?? "").join("");
  const usage = answer.usageMetadata ?? {};
  return {
    output: { message: { role: "assistant", content: [{ text }] } },
    // Gemini's own finish reason (STOP, MAX_TOKENS, SAFETY...), where Bedrock names its stopReason.
    ...(candidate?.finishReason === undefined ? {} : { stopReason: candidate.finishReason }),
    usage: { inputTokens: usage.promptTokenCount ?? null, outputTokens: (usage.candidatesTokenCount ?? 0) + (usage.thoughtsTokenCount ?? 0) },
  };
}
