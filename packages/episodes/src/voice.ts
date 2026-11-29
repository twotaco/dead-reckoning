import { writeFile } from "node:fs/promises";

import { PollyClient, SynthesizeSpeechCommand, type VoiceId } from "@aws-sdk/client-polly";

import { speechVoiceFor, speechVoicesFor } from "@dead-reckoning/application";

import type { DayMaterial } from "./types.js";

export type VoiceClient = { send(command: SynthesizeSpeechCommand): Promise<{ AudioStream?: unknown }> };

/**
 * The Mate_Voice a Crew member speaks in (Requirements 5.2, 5.4): the voice its setting names, the same one it speaks aloud
 * in, or the platform's default when it has none or that voice lacks the generative engine. Undefined for anyone not in the
 * Crew: a member's words are never voiced.
 */
export function mateVoice(material: DayMaterial, speaker: string): string | undefined {
  const mate = material.crew.find((item) => item.key === speaker);
  return mate === undefined ? undefined : speechVoiceFor(mate.voice, speechVoicesFor("generative"));
}

/** Writes one spoken line as MP3 in the given Polly voice, with the generative engine. */
export async function synthesizeLine(
  line: string,
  voice: string,
  outPath: string,
  options: Readonly<{ region: string; client?: VoiceClient }>,
): Promise<void> {
  const client = options.client ?? new PollyClient({ region: options.region });
  const response = await client.send(new SynthesizeSpeechCommand({
    Engine: "generative",
    VoiceId: voice as VoiceId,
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
 * board's speaker to play as it is; generative unless `engine` says neural.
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
