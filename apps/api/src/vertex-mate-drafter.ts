import {
  MATE_DRAFT_SCHEMA, MATE_DRAFT_SYSTEM, MateDraftError, mateDraftRequest, readMateDraft, type MateBrief, type MateDraft, type MateDrafter,
} from "@dead-reckoning/application";

import { googleTokens, type GoogleTokenSource } from "./vertex-portraits.js";

export type VertexMateDrafterConfig = Readonly<{
  /** The Google Cloud project billed for drafts: the Channel's. */
  project: string;
  /** A Gemini text model; the Channel's model by default. */
  model: string;
  tokens?: GoogleTokenSource;
  fetcher?: typeof fetch;
}>;

/** Gemini on Vertex AI, answering in the draft's JSON schema. One call per draft. */
export class VertexMateDrafter implements MateDrafter {
  readonly #tokens: GoogleTokenSource;
  readonly #fetch: typeof fetch;

  constructor(private readonly config: VertexMateDrafterConfig) {
    this.#tokens = config.tokens ?? googleTokens();
    this.#fetch = config.fetcher ?? fetch;
  }

  async draft(brief: MateBrief): Promise<MateDraft> {
    const url = `https://aiplatform.googleapis.com/v1/projects/${encodeURIComponent(this.config.project)}`
      + `/locations/global/publishers/google/models/${encodeURIComponent(this.config.model)}:generateContent`;
    let response: Response;
    try {
      response = await this.#fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${await this.#tokens()}` },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: MATE_DRAFT_SYSTEM }] },
          contents: [{ role: "user", parts: [{ text: mateDraftRequest(brief) }] }],
          generationConfig: {
            responseMimeType: "application/json",
            responseJsonSchema: MATE_DRAFT_SCHEMA,
            maxOutputTokens: 8_000,
            thinkingConfig: { thinkingLevel: "low" },
          },
        }),
        signal: AbortSignal.timeout(60_000),
      });
    } catch {
      throw new MateDraftError("The drafting didn't answer in time. Try again.");
    }
    if (response.status === 429) throw new MateDraftError("Drafting is busy. Try again in a minute.");
    if (!response.ok) throw new MateDraftError("The draft didn't come out this time. Try again.");
    const body = await response.json() as { candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[] };
    const text = (body.candidates?.[0]?.content?.parts ?? []).filter((part) => part.thought !== true).map((part) => part.text ?? "").join("");
    let answer: unknown;
    try {
      answer = JSON.parse(text);
    } catch {
      throw new MateDraftError("The draft didn't come out this time. Try again.");
    }
    return readMateDraft(answer, brief.name);
  }
}
