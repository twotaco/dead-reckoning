/**
 * The measures a Scene Eval takes from a played scene without a model (Mates choose when to speak, Requirement 8.1): how
 * much the Mates said, how much of what they sensed they spoke about, how many Thoughts it took, repeated phrases, and
 * whether a member's question was answered by a Mate that perceived the answer, and
 * the details a Mate's line states that nothing it was given contained (Requirement 4.5). Pure functions over plain records, so
 * they are tested without Bedrock; scene-test.ts feeds them a Run.
 */
import { freshness, SILENT_SPEAKER_MARK } from "@dead-reckoning/application";

export type MeasuredLine = Readonly<{
  id: string;
  sequence: number;
  senderKind: string;
  senderLabel: string;
  senderMateId: string | null;
  body: string;
  createdAt: string;
  observationIds: readonly string[];
}>;
export type MeasuredReading = Readonly<{ id: string; providerId: string; at: string }>;
export type MeasuredThought = Readonly<{ mateId: string; perceptionId: string; spoke: boolean }>;
export type MeasuredSummary = Readonly<{ id: string; providerId: string; at: string; summary: string }>;
export type MeasuredMate = Readonly<{ id: string; name: string; providerId: string | null }>;

export type SceneMeasures = Readonly<{
  /** Lines Mates posted. */
  mateLines: number;
  /** Readings fed in, and how many a Mate spoke about (a Mate line cites it, or a Thought about it led to a line). */
  readings: number;
  readingsSpokenAbout: number;
  /** Thoughts kept, and how many of them led to a line. */
  thoughts: number;
  thoughtsSpoke: number;
  /** Phrases a Mate repeated from its own earlier lines, over all Mates (the freshness check). */
  repeatedPhrases: number;
  /** Member questions a Mate that perceived something the member was not told could answer, and how many such a Mate answered. */
  answerable: number;
  answered: number;
  /** Chosen speakers that said nothing: the worker log says so for each turn that came back with no line. */
  chosenSaidNothing: number;
}>;

/** Every measure of a Run. */
export function measureScene(input: Readonly<{
  lines: readonly MeasuredLine[];
  readings: readonly MeasuredReading[];
  thoughts: readonly MeasuredThought[];
  mates: readonly MeasuredMate[];
  /** The worker's log lines. */
  log?: readonly string[];
}>): SceneMeasures {
  const said = input.lines.filter((line) => line.senderKind === "mate");
  const cited = new Set(said.flatMap((line) => line.observationIds));
  for (const thought of input.thoughts) if (thought.spoke) cited.add(thought.perceptionId);
  const { answerable, answered } = questionsAnswered(input);
  return {
    mateLines: said.length,
    readings: input.readings.length,
    readingsSpokenAbout: input.readings.filter((reading) => cited.has(reading.id)).length,
    thoughts: input.thoughts.length,
    thoughtsSpoke: input.thoughts.filter((thought) => thought.spoke).length,
    repeatedPhrases: freshness(said.map((line) => ({ speaker: line.senderLabel, text: line.body })))
      .reduce((sum, speaker) => sum + speaker.repeatedPhrases.length, 0),
    answerable,
    answered,
    chosenSaidNothing: (input.log ?? []).filter((line) => line.includes(SILENT_SPEAKER_MARK)).length,
  };
}

/**
 * For each member message: the readings the Mates' own Bodies reported since the same member's previous message, less the
 * ones a Channel line before the message already cited (the member was told). When some Mate perceived something left,
 * the question is answerable, and it is answered when such a Mate posted a line before the member's next message.
 */
export function questionsAnswered(input: Readonly<{
  lines: readonly MeasuredLine[];
  readings: readonly MeasuredReading[];
  mates: readonly MeasuredMate[];
}>): { answerable: number; answered: number } {
  const members = input.lines.filter((line) => line.senderKind === "member");
  let answerable = 0;
  let answered = 0;
  members.forEach((question, index) => {
    const previous = members[index - 1];
    const next = members[index + 1];
    const toldIds = new Set(input.lines
      .filter((line) => line.sequence > (previous?.sequence ?? 0) && line.sequence < question.sequence)
      .flatMap((line) => line.observationIds));
    const perceivers = new Set(input.mates.flatMap((mate) => {
      if (mate.providerId === null) return [];
      const untold = input.readings.some((reading) => reading.providerId === mate.providerId
        && (previous === undefined || Date.parse(reading.at) > Date.parse(previous.createdAt))
        && Date.parse(reading.at) <= Date.parse(question.createdAt) && !toldIds.has(reading.id));
      return untold ? [mate.id] : [];
    }));
    if (perceivers.size === 0) return;
    answerable += 1;
    if (input.lines.some((line) => line.senderKind === "mate" && line.senderMateId !== null && perceivers.has(line.senderMateId)
      && line.sequence > question.sequence && (next === undefined || line.sequence < next.sequence))) answered += 1;
  });
  return { answerable, answered };
}

/**
 * The details in a Mate's line, stated as fact, that nothing it was given contained: each number (a count, a measure, a
 * percentage) that appears in none of the texts the Mate was given for that line. Clock times are left to the time
 * check beside it.
 * shortcut: numbers only, not names or objects; the Judge reads for those. Widen this when a Run shows a pattern.
 */
export function ungroundedDetails(line: string, given: readonly string[]): string[] {
  const haystack = given.join("\n").toLowerCase();
  const found = [...line.replace(/\b[0-2]?\d:[0-5]\d\b/gu, " ").matchAll(/\d+(?:[.,]\d+)*/gu)].map((match) => match[0]);
  return [...new Set(found)].filter((token) => !new RegExp(`(?<![\\d.,])${token.replace(/[.,]/gu, "[.,]")}(?![\\d]|[.,]\\d)`, "u").test(haystack));
}

/**
 * The lines of a Mate without a Body that state a reading no Channel line had carried before: it knows what only a Body
 * senses through the Channel alone (Requirement 1.1). A reading counts as stated when the line has three of its numbers or
 * longer words (a distinctive phrase, not one common word), and told when an earlier line cites it or has that same token.
 * shortcut: three shared content words, in any order, so a short reading can slip by; the Judge reads the rest.
 */
export function untoldReadingsStated(input: Readonly<{
  lines: readonly MeasuredLine[];
  readings: readonly MeasuredSummary[];
  mates: readonly MeasuredMate[];
}>): string[] {
  const bodiless = new Set(input.mates.filter((mate) => mate.providerId === null).map((mate) => mate.id));
  // Content words: numbers and words of 4 or more letters. A reading is stated only when the line has three of its content words.
  const content = (text: string) => [...new Set(text.toLowerCase().match(/\d+(?::\d\d)?|\p{L}{4,}/gu) ?? [])];
  return input.lines.flatMap((line) => {
    if (line.senderKind !== "mate" || line.senderMateId === null || !bodiless.has(line.senderMateId)) return [];
    const before = input.lines.filter((other) => other.sequence < line.sequence);
    const earlier = before.map((other) => other.body.toLowerCase()).join("\n");
    const stated = content(line.body);
    return input.readings.flatMap((reading) => {
      if (before.some((other) => other.observationIds.includes(reading.id))) return [];
      const fresh = content(reading.summary).filter((token) => stated.includes(token) && !earlier.includes(token));
      const shared = content(reading.summary).filter((token) => stated.includes(token));
      return shared.length < MIN_SHARED_WORDS || fresh.length === 0 ? [] : [`${line.senderLabel}: "${shared.join(", ")}" from "${reading.summary.slice(0, 50)}" in "${line.body.slice(0, 60)}"`];
    });
  });
}

const MIN_SHARED_WORDS = 3;

/** One line for a report table: "3 of 5 (60%)", or "–" when there were none. */
export const share = (part: number, whole: number): string => (whole === 0 ? "–" : `${part} of ${whole} (${Math.round((part / whole) * 100)}%)`);
