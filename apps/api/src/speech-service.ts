/**
 * A board's voice and sense of motion: the World's speech service. Synthesis is Amazon Polly's generative engine, asked
 * for raw 16 kHz PCM so a small board plays it as it is; transcription is Gemini on Vertex AI, signed in as the Channel
 * is (Decision 2 in the design). Neither ever logs the text or the audio: a failure logs only what failed.
 */
import { DEFAULT_SPEECH_ENGINE, SPEECH_SAMPLE_RATE, speechVoicesFor, type SpeechEngine, type SpeechService } from "@dead-reckoning/application";
import { synthesizePcm, type VoiceClient } from "@dead-reckoning/episodes";

import { googleTokens, type GoogleTokenSource } from "./vertex-portraits.js";

/** What Gemini is asked to do with a recording. Fixed: the recording is the only input. */
export const TRANSCRIBE_INSTRUCTION = "Write down the words spoken in this recording, in the language they are spoken in, and nothing else: "
  + "no description, no labels, no quotation marks. If nobody speaks in it, answer with nothing at all.";

/** The instruction, with the names a speaker may use so the transcript spells them as written; at most five, each short. */
export function transcribeInstruction(names: readonly string[]): string {
  const given = [...new Set(names.map((name) => name.replace(/[^\p{L}\p{N} '-]/gu, "").replace(/\s+/gu, " ").trim()).filter((name) => name !== "" && name.length <= 60))].slice(0, 5);
  return given.length === 0 ? TRANSCRIBE_INSTRUCTION
    : `${TRANSCRIBE_INSTRUCTION} The speaker may call someone by name: ${given.join(", ")}. When you hear that name, write it exactly so.`;
}

export type SpeechServiceConfig = Readonly<{
  /** AWS region for Polly. */
  region: string;
  /** The engine lines are made with (SPEECH_ENGINE); neural unless set. */
  engine?: SpeechEngine;
  /** Google Cloud project billed for transcription, and the Gemini model; without both, nothing is transcribed. */
  project?: string;
  transcriptionModel?: string;
  location?: string;
  polly?: VoiceClient;
  tokens?: GoogleTokenSource;
  fetcher?: typeof fetch;
  log?: (message: string) => void;
}>;

/** 16-bit mono PCM at 16 kHz in a WAV header, the way Gemini takes raw audio. */
export function wavOf(pcm: Uint8Array): Uint8Array {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + pcm.byteLength, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(SPEECH_SAMPLE_RATE, 24);
  header.writeUInt32LE(SPEECH_SAMPLE_RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(pcm.byteLength, 40);
  return Uint8Array.from(Buffer.concat([header, Buffer.from(pcm)]));
}

export class WorldSpeechService implements SpeechService {
  readonly #config: SpeechServiceConfig;
  readonly #fetch: typeof fetch;
  #tokens: GoogleTokenSource | undefined;

  constructor(config: SpeechServiceConfig) {
    this.#config = config;
    this.#fetch = config.fetcher ?? fetch;
    this.#tokens = config.tokens;
  }

  /** Only the voices that have this service's engine: a Mate whose voice lacks it is said in the default voice. */
  voices(): readonly string[] {
    return speechVoicesFor(this.#config.engine ?? DEFAULT_SPEECH_ENGINE);
  }

  async synthesize(text: string, voice: string): Promise<Uint8Array | null> {
    try {
      const audio = await synthesizePcm(text, voice, {
        region: this.#config.region, engine: this.#config.engine ?? DEFAULT_SPEECH_ENGINE,
        ...(this.#config.polly ? { client: this.#config.polly } : {}),
      });
      return audio.byteLength >= 2 ? audio : null;
    } catch (error) {
      this.#config.log?.(`Speech: no audio was made (${errorName(error)}).`);
      return null;
    }
  }

  async transcribe(audio: Uint8Array, hint?: Readonly<{ names?: readonly string[] }>): Promise<string | null> {
    const { project, transcriptionModel } = this.#config;
    if (!project || !transcriptionModel) {
      this.#config.log?.("Speech: transcription isn't set up (GEMINI_GCP_PROJECT and TRANSCRIPTION_MODEL_ID).");
      return null;
    }
    const location = this.#config.location ?? "global";
    const host = location === "global" ? "aiplatform.googleapis.com" : `${location}-aiplatform.googleapis.com`;
    const url = `https://${host}/v1/projects/${encodeURIComponent(project)}/locations/${location}`
      + `/publishers/google/models/${encodeURIComponent(transcriptionModel)}:generateContent`;
    try {
      this.#tokens ??= googleTokens();
      const response = await this.#fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${await this.#tokens()}` },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [
            { inlineData: { mimeType: "audio/wav", data: Buffer.from(wavOf(audio)).toString("base64") } },
            { text: transcribeInstruction(hint?.names ?? []) },
          ] }],
          generationConfig: { temperature: 0, maxOutputTokens: 1_024 },
        }),
        signal: AbortSignal.timeout(30_000),
      });
      if (!response.ok) {
        this.#config.log?.(`Speech: transcription answered ${response.status}.`);
        return null;
      }
      const answer = await response.json() as { candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[] };
      const words = (answer.candidates?.[0]?.content?.parts ?? [])
        .filter((part) => part.thought !== true && typeof part.text === "string")
        .map((part) => part.text!).join(" ").replace(/\s+/gu, " ").trim();
      return words === "" ? null : words.slice(0, 2_000);
    } catch (error) {
      this.#config.log?.(`Speech: transcription failed (${errorName(error)}).`);
      return null;
    }
  }
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "unknown";
}
