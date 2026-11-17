import {
  CASE_IDLE_LIMIT_MS,
  decisionsOf,
  openChallengesOf,
  repeatsClaim,
  type ChannelLine,
  type EndedCaseView,
  type OpenCaseView,
} from "@dead-reckoning/application";
import type { ChannelMate, ClosedChannelCase, OpenChannelCase } from "@dead-reckoning/postgres";

/** The open Channel_Case as the Channel work reads it: what a turn is given, and what linking and ending need. */
export type CaseState = Readonly<{
  record: OpenChannelCase;
  /** Its Case_History entries, oldest first. */
  entries: readonly Record<string, unknown>[];
  /** The ids of the Channel_Messages linked to it. */
  linkedIds: ReadonlySet<string>;
  /** Its Case_Records: the Observations it cites and the messages linked to it. */
  records: ReadonlySet<string>;
  /** What a turn is given, without the repeat note, which belongs to one Mate. */
  view: OpenCaseView;
}>;

export function caseState(record: OpenChannelCase): CaseState {
  const entries = (Array.isArray(record.caseHistory.decisions) ? record.caseHistory.decisions : [])
    .filter((entry): entry is Record<string, unknown> => typeof entry === "object" && entry !== null);
  return {
    record,
    entries,
    linkedIds: new Set(record.linked.map((message) => message.id)),
    records: new Set([
      ...record.caseHistory.evidenceItemIds.map(String),
      ...record.linked.flatMap((message) => [message.id, ...message.observationIds]),
    ]),
    view: { id: record.investigationId, question: record.question, openChallenges: openChallengesOf(entries), decisions: decisionsOf(entries) },
  };
}

export function endedView(closed: ClosedChannelCase): EndedCaseView {
  return {
    id: closed.investigationId, question: closed.question, outcome: closed.outcome, reason: closed.reason,
    stillUnknown: closed.stillUnknown, endedAt: closed.endedAt, recordIds: closed.recordIds,
  };
}

/**
 * The note a Mate is given when its last line since an Open_Challenge repeated the claim that challenge disputes with
 * nothing new behind it. Only a Mate that was challenged is ever told.
 */
export function repeatedNote(state: CaseState, mate: Readonly<{ id: string; name: string }>, lines: readonly ChannelLine[]): OpenCaseView["repeated"] | undefined {
  for (const challenge of state.view.openChallenges) {
    if (challenge.againstMateId !== mate.id) continue;
    // Only what it said after the challenge counts; a challenge older than the lines given is older than all of them.
    const after = lines.slice(lines.findIndex((line) => line.id === challenge.messageId) + 1);
    const mine = after.filter((line) => line.kind === "mate" && line.speaker === mate.name).at(-1);
    if (mine !== undefined && repeatsClaim({ text: mine.text, ...(mine.observationIds === undefined ? {} : { observationIds: mine.observationIds }) }, challenge.claim, state.records)) {
      return { claim: challenge.claim, settledBy: challenge.settledBy };
    }
  }
  return undefined;
}

/** The Challenges a new line repeats the claim of, for the Case_History's `repeat` entry. */
export function repeatedChallenges(
  state: CaseState, mate: Readonly<{ id: string }>, line: Readonly<{ text: string; observationIds: readonly string[] }>,
): readonly string[] {
  return state.view.openChallenges
    .filter((challenge) => challenge.againstMateId === mate.id && repeatsClaim(line, challenge.claim, state.records))
    .map((challenge) => challenge.messageId);
}

/** When the case last had a Case_Link, in milliseconds; the time it opened when nothing is linked yet. */
export function lastLinkedAt(state: CaseState): number {
  return Math.max(Date.parse(state.record.startedAt), ...state.record.linked.map((message) => Date.parse(message.createdAt)));
}

/** Whether a case has had no new Case_Link for the Case_Idle_Limit. */
export function wentQuiet(state: CaseState, now: number): boolean {
  return now - lastLinkedAt(state) >= CASE_IDLE_LIMIT_MS;
}

/** The Mates in a case: those it opened with and any with a linked line, with their last linked line. */
export function participants(state: CaseState, crew: readonly ChannelMate[]): readonly Readonly<{ mate: ChannelMate; lastLine: string | null }>[] {
  const ids = new Set([
    ...state.record.caseHistory.participantMateIds,
    ...state.record.linked.flatMap((message) => (message.senderMateId === null ? [] : [message.senderMateId])),
  ]);
  return crew.filter((mate) => ids.has(mate.id)).map((mate) => ({
    mate,
    lastLine: state.record.linked.filter((message) => message.senderMateId === mate.id).at(-1)?.body ?? null,
  }));
}

/** The words a Director line uses for how a case ended. */
export function endedWords(outcome: "concluded" | "unresolved" | "incomplete", reason: string): string {
  return `Case ${outcome}: ${reason}`.slice(0, 600);
}
