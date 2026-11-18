/**
 * The measures a Scene Eval takes from a played scene without a model (Mates choose when to speak, Requirement 8.1): how
 * much the Mates said, how much of what they sensed they spoke about, how many Thoughts it took, repeated phrases, and
 * whether a member's question was answered by a Mate that perceived the answer. Pure functions over plain records, so
 * they are tested without Bedrock; scene-test.ts feeds them a Run.
 */
import { freshness } from "@dead-reckoning/application";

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
}>;

/** Every measure of a Run. */
export function measureScene(input: Readonly<{
  lines: readonly MeasuredLine[];
  readings: readonly MeasuredReading[];
  thoughts: readonly MeasuredThought[];
  mates: readonly MeasuredMate[];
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

/** One line for a report table: "3 of 5 (60%)", or "–" when there were none. */
export const share = (part: number, whole: number): string => (whole === 0 ? "–" : `${part} of ${whole} (${Math.round((part / whole) * 100)}%)`);
