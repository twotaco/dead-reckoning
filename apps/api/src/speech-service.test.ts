import { DEFAULT_SPEECH_VOICE, SPEECH_VOICES, speechEngineOf, speechVoicesFor } from "@dead-reckoning/application";
import { describe, expect, it } from "vitest";

import { TRANSCRIBE_INSTRUCTION, transcribeInstruction, wavOf, WorldSpeechService } from "./speech-service.js";

/** No real Polly or Vertex call: both are stand-ins that record what they were asked. */
function service(answer: () => Response | Promise<Response>, polly?: (input: Record<string, unknown>) => unknown, engine?: "generative" | "neural") {
  const logs: string[] = [];
  const requests: { url: string; body: Record<string, unknown> }[] = [];
  const pollyInputs: Record<string, unknown>[] = [];
  const speech = new WorldSpeechService({
    region: "us-east-1", project: "test-project", transcriptionModel: "gemini-test", ...(engine === undefined ? {} : { engine }),
    tokens: async () => "token",
    fetcher: (async (url: string, init: RequestInit) => {
      requests.push({ url, body: JSON.parse(String(init.body)) as Record<string, unknown> });
      return answer();
    }) as unknown as typeof fetch,
    polly: { send: async (command) => {
      const input = (command as unknown as { input: Record<string, unknown> }).input;
      pollyInputs.push(input);
      return (polly ?? (() => ({ AudioStream: { transformToByteArray: async () => new Uint8Array([1, 2, 3, 4]) } })))(input) as { AudioStream?: unknown };
    } },
    log: (message) => logs.push(message),
  });
  return { speech, logs, requests, pollyInputs };
}

const gemini = (text: string) => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text, thought: true }, { text }] } }] }));

describe("the World's speech service", () => {
  it("tells the transcriber the Mate's name, when there is one, so it is spelt as written", async () => {
    const { speech, requests } = service(() => gemini("Moulder, are you there?"));
    await speech.transcribe(new Uint8Array(3200), { names: ["Moulder"] });
    const parts = (requests[0]!.body.contents as { parts: { text?: string }[] }[])[0]!.parts;
    expect(parts[1]!.text).toBe(`${TRANSCRIBE_INSTRUCTION} The speaker may call someone by name: Moulder. When you hear that name, write it exactly so.`);
    expect(transcribeInstruction([])).toBe(TRANSCRIBE_INSTRUCTION);
    expect(transcribeInstruction(["  ", "Mo{u}lder\n"])).toContain("name: Moulder.");
  });

  it("asks Polly's generative engine for 16 kHz PCM in the voice given", async () => {
    // A Mate knows its Body made the engine a setting (SPEECH_ENGINE): generative when it says so.
    const { speech, pollyInputs } = service(() => gemini(""), undefined, "generative");
    expect(await speech.synthesize("Hello there.", "Amy")).toEqual(new Uint8Array([1, 2, 3, 4]));
    expect(pollyInputs).toEqual([expect.objectContaining({ Engine: "generative", OutputFormat: "pcm", SampleRate: "16000", VoiceId: "Amy", Text: "Hello there." })]);
  });

  it("makes lines with the neural engine unless told otherwise, and offers only voices that have the engine (A Mate knows its Body)", async () => {
    const { speech, pollyInputs } = service(() => gemini(""));
    await speech.synthesize("Hello there.", "Amy");
    expect(pollyInputs[0]).toMatchObject({ Engine: "neural", VoiceId: "Amy" });
    expect(speech.voices()).toEqual(speechVoicesFor("neural"));
    expect(speech.voices()).toContain(DEFAULT_SPEECH_VOICE);
    expect(speechEngineOf(undefined)).toBe("neural");
    expect(speechEngineOf("generative")).toBe("generative");
    expect(speechEngineOf("standard")).toBe("neural");
    for (const engine of ["generative", "neural"] as const) {
      expect(speechVoicesFor(engine)).toContain(DEFAULT_SPEECH_VOICE);
      expect(speechVoicesFor(engine).every((voice) => SPEECH_VOICES.includes(voice))).toBe(true);
    }
  });

  it("makes no audio, and logs no text, when Polly fails", async () => {
    const { speech, logs } = service(() => gemini(""), () => { throw new Error("Hello there. secret words"); });
    expect(await speech.synthesize("Hello there.", "Amy")).toBeNull();
    expect(logs.join("\n")).not.toMatch(/Hello|secret/u);
  });

  it("sends the recording to Gemini as WAV with the fixed instruction, and returns only the spoken words", async () => {
    const { speech, requests } = service(() => gemini("  Is anyone   home? "));
    // The model's thinking is left out; only its answer is the transcript.
    expect(await speech.transcribe(new Uint8Array(3200))).toBe("Is anyone home?");
    const [request] = requests;
    expect(request!.url).toBe("https://aiplatform.googleapis.com/v1/projects/test-project/locations/global/publishers/google/models/gemini-test:generateContent");
    const parts = (request!.body.contents as { parts: Record<string, { mimeType?: string; data?: string } | string>[] }[])[0]!.parts;
    expect(parts[0]!.inlineData).toMatchObject({ mimeType: "audio/wav" });
    expect(Buffer.from((parts[0]!.inlineData as { data: string }).data, "base64").subarray(0, 4).toString("ascii")).toBe("RIFF");
    expect(parts[1]!.text).toBe(TRANSCRIBE_INSTRUCTION);
  });

  it("finds no words in an empty answer, and fails quietly, logging no text, when Gemini refuses", async () => {
    expect(await service(() => gemini("   ")).speech.transcribe(new Uint8Array(10))).toBeNull();
    const refused = service(() => new Response("Is anyone home", { status: 500 }));
    expect(await refused.speech.transcribe(new Uint8Array(10))).toBeNull();
    expect(refused.logs).toEqual(["Speech: transcription answered 500."]);
  });

  it("transcribes nothing when it is not set up", async () => {
    const logs: string[] = [];
    const speech = new WorldSpeechService({ region: "us-east-1", log: (message) => logs.push(message) });
    expect(await speech.transcribe(new Uint8Array(10))).toBeNull();
    expect(logs[0]).toContain("isn't set up");
  });

  it("wraps PCM in a 44-byte WAV header for 16 kHz mono", () => {
    const wav = Buffer.from(wavOf(new Uint8Array(100)));
    expect(wav.byteLength).toBe(144);
    expect(wav.readUInt32LE(24)).toBe(16_000);
    expect(wav.readUInt16LE(22)).toBe(1);
    expect(wav.readUInt32LE(40)).toBe(100);
  });
});
