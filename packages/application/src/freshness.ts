/**
 * Freshness: how much of what each speaker says is new to them. A line is
 * fresh when it shares no run of five or more words with anything the same
 * speaker said earlier in the same set of lines. Used by the Scene_Eval and by
 * the live freshness check, so a Run and a real day are scored the same way
 * (Grounded memory and continuity, Requirement 7.1).
 */

/** The run of words that counts as a repeated phrase. */
export const FRESHNESS_PHRASE_WORDS = 5;

export type FreshnessLine = Readonly<{ speaker: string; text: string }>;

export type SpeakerFreshness = Readonly<{
  speaker: string;
  lines: number;
  fresh: number;
  /** fresh / lines, from 0 to 1. */
  score: number;
  /** The most repeated phrases, with how many lines repeated each. */
  repeatedPhrases: readonly Readonly<{ phrase: string; lines: number }>[];
}>;

function words(text: string): string[] {
  return text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/u).filter((word) => word.length > 0);
}

function phrases(text: string): string[] {
  const list = words(text);
  const found: string[] = [];
  for (let index = 0; index + FRESHNESS_PHRASE_WORDS <= list.length; index += 1) {
    found.push(list.slice(index, index + FRESHNESS_PHRASE_WORDS).join(" "));
  }
  return found;
}

/** Freshness per speaker, in order of first appearance. Lines are taken in the order given. */
export function freshness(lines: readonly FreshnessLine[], topPhrases = 3): SpeakerFreshness[] {
  const seen = new Map<string, Set<string>>();
  const counts = new Map<string, { lines: number; fresh: number; repeats: Map<string, number> }>();
  for (const line of lines) {
    const earlier = seen.get(line.speaker) ?? new Set<string>();
    const tally = counts.get(line.speaker) ?? { lines: 0, fresh: 0, repeats: new Map<string, number>() };
    const mine = [...new Set(phrases(line.text))];
    const repeated = mine.filter((phrase) => earlier.has(phrase));
    tally.lines += 1;
    if (repeated.length === 0) tally.fresh += 1;
    for (const phrase of repeated) tally.repeats.set(phrase, (tally.repeats.get(phrase) ?? 0) + 1);
    for (const phrase of mine) earlier.add(phrase);
    seen.set(line.speaker, earlier);
    counts.set(line.speaker, tally);
  }
  return [...counts].map(([speaker, tally]) => ({
    speaker,
    lines: tally.lines,
    fresh: tally.fresh,
    score: tally.lines === 0 ? 1 : tally.fresh / tally.lines,
    repeatedPhrases: [...tally.repeats].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, topPhrases).map(([phrase, count]) => ({ phrase, lines: count })),
  }));
}
