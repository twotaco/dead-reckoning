import type { Shot } from "./types.js";

export const PAUSE_AFTER_LINE = 0.45;
/** Words a second of speech, for estimating a line before it is voiced. */
export const SPEECH_WORDS_PER_SECOND = 2.6;

/** How long a member's words stay on screen with no voice: 1.2 seconds plus a third of a second a word, 2 to 5 in all. */
export function memberTextSeconds(line: string): number {
  const words = line.trim() === "" ? 0 : line.trim().split(/\s+/u).length;
  return round(Math.min(5, Math.max(2, 1.2 + words / 3)));
}

/**
 * How long each shot lasts on screen, the one timing model the checks and the render share: a voiced line its voice plus a
 * pause (at least 1.5 s), a member's words `memberTextSeconds`, and a card or silent shot its own seconds, 1.2 to 4.
 * `voiceSeconds` gives each voiced shot's real voice length; without it, the line's words at the speech rate.
 */
export function shotSeconds(shot: Shot, voiceSeconds?: number): number {
  const words = shot.line.trim() === "" ? 0 : shot.line.trim().split(/\s+/u).length;
  if ((shot.kind === "said" || shot.kind === "thought") && words > 0) {
    return round(Math.max((voiceSeconds ?? words / SPEECH_WORDS_PER_SECOND) + PAUSE_AFTER_LINE, 1.5));
  }
  if (shot.kind === "member_text") return memberTextSeconds(shot.line);
  return round(Math.min(Math.max(shot.seconds, 1.2), 4));
}

const round = (value: number) => Math.round(value * 100) / 100;
