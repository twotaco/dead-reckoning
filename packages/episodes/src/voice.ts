import { writeFile } from "node:fs/promises";

import { PollyClient, SynthesizeSpeechCommand, type VoiceId } from "@aws-sdk/client-polly";

import type { Speaker } from "./legacy-types.js";

/** Fixed per character so episodes sound consistent day to day. */
export const VOICES: Readonly<Record<Exclude<Speaker, "none">, VoiceId>> = {
  moulder: "Matthew",
  scullery: "Amy",
};

export type VoiceClient = { send(command: SynthesizeSpeechCommand): Promise<{ AudioStream?: unknown }> };

/** Writes one spoken line as MP3 using Polly's generative engine. */
export async function synthesizeLine(
  line: string,
  speaker: Exclude<Speaker, "none">,
  outPath: string,
  options: Readonly<{ region: string; client?: VoiceClient }>,
): Promise<void> {
  const client = options.client ?? new PollyClient({ region: options.region });
  const response = await client.send(new SynthesizeSpeechCommand({
    Engine: "generative",
    VoiceId: VOICES[speaker],
    OutputFormat: "mp3",
    SampleRate: "24000",
    TextType: "text",
    Text: line,
  }));
  const stream = response.AudioStream as { transformToByteArray?: () => Promise<Uint8Array> } | undefined;
  if (!stream?.transformToByteArray) throw new Error("Polly returned no audio.");
  await writeFile(outPath, await stream.transformToByteArray());
}

/** The Polly engines a board's line may be made with (A Mate knows its Body, Requirement 7.2). */
export type SpeechEngine = "generative" | "neural";

/**
 * A board's voice and sense of motion: one line as raw 16-bit mono PCM at 16 kHz, in one of Polly's voices, for a
 * board's speaker to play as it is; generative unless `engine` says neural. The Daily Episodes' voices and
 * `synthesizeLine` are unchanged.
 */
export async function synthesizePcm(
  text: string,
  voice: string,
  options: Readonly<{ region: string; client?: VoiceClient; engine?: SpeechEngine }>,
): Promise<Uint8Array> {
  const client = options.client ?? new PollyClient({ region: options.region });
  const response = await client.send(new SynthesizeSpeechCommand({
    Engine: options.engine ?? "generative",
    VoiceId: voice as VoiceId,
    OutputFormat: "pcm",
    SampleRate: "16000",
    TextType: "text",
    Text: text,
  }));
  const stream = response.AudioStream as { transformToByteArray?: () => Promise<Uint8Array> } | undefined;
  if (!stream?.transformToByteArray) throw new Error("Polly returned no audio.");
  return stream.transformToByteArray();
}
