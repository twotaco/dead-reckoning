/**
 * Channel cases: the pure rules a Mate's turn, the Director's choice and the Channel work share. A case opens from
 * the Channel only when someone decides something needs looking into; a Challenge stays open until evidence settles
 * it; a closed question stays closed unless new evidence is cited. Nothing here reads a database or a model.
 */

/** A Channel_Case with no new Case_Link for this long ends Unresolved. */
export const CASE_IDLE_LIMIT_MS = 24 * 3_600_000;
/** How long after a case ends a matching Case_Opening is treated as the same question. */
export const CLOSED_WINDOW_MS = 7 * 24 * 3_600_000;
/** The most Closed_Cases a turn is given. */
export const CLOSED_CASES_GIVEN = 5;
/** The share of the shorter text's words found in the other at which two texts say the same thing. */
export const SAME_WORDS_SHARE = 0.8;

export type CaseOutcomeKind = "concluded" | "unresolved" | "incomplete";
export type SettleFinding = "challenger_right" | "claim_right" | "neither";
export type SettleEvidenceKind = "observation" | "member_message" | "both";

/** A Challenge not yet settled or withdrawn, by the id of the message that made it. */
export type OpenChallenge = Readonly<{
  messageId: string;
  by: string;
  byMateId: string;
  against: string;
  againstMateId: string | null;
  /** The challenged Mate's message the Challenge disputes. */
  againstMessageId: string;
  /** What that message said, cut to 300 characters, so a repeat of it can be told. */
  claim: string;
  grounds: readonly string[];
  settledBy: string;
}>;

/** The open Channel_Case, as a turn is given it. */
export type OpenCaseView = Readonly<{
  id: string;
  question: string;
  openChallenges: readonly OpenChallenge[];
  /** What it has decided so far, in plain words, oldest first. */
  decisions: readonly string[];
  /** Present when this Mate's last line in the case repeated a Disputed_Claim with no new Grounds. */
  repeated?: Readonly<{ claim: string; settledBy: string }>;
  /** True when nothing new has reached the case since this Mate's own last line in it: no Observation, member line or shown picture. */
  nothingNew?: boolean;
}>;

/** A Closed_Case, as a turn is given it. */
export type EndedCaseView = Readonly<{
  id: string;
  question: string;
  outcome: CaseOutcomeKind;
  reason: string;
  stillUnknown: readonly string[];
  endedAt: string;
  /** The ids its Case_Records hold: Observations it cited and Channel_Messages linked to it. */
  recordIds: readonly string[];
}>;

/** The newest picture a Mate showed in the Channel, with what its Mate said it plainly shows. */
export type ShownPicture = Readonly<{
  messageId: string;
  by: string;
  label: "interpretation" | "speculation";
  note: string;
  image: Uint8Array;
}>;

function wordsOf(text: string): Set<string> {
  return new Set(text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/u).filter((word) => word.length > 2));
}

/** The share of the shorter text's words (longer than two letters) that the other text also has, 0 to 1. */
export function sameWords(a: string, b: string): number {
  const mine = wordsOf(a);
  const theirs = wordsOf(b);
  if (mine.size === 0 || theirs.size === 0) return 0;
  const shared = [...mine].filter((word) => theirs.has(word)).length;
  return shared / Math.min(mine.size, theirs.size);
}

/**
 * The Closed_Case a Case_Opening is the same question as: the one it names in `reopens`, or the one whose question
 * says the same thing (by `sameWords`). The newest of several matches wins, and none is undefined.
 */
export function matchesClosedCase(
  question: string, reopens: string | undefined, ended: readonly EndedCaseView[],
): EndedCaseView | undefined {
  const named = reopens === undefined ? undefined : ended.find((closed) => closed.id === reopens);
  if (named !== undefined) return named;
  return ended.find((closed) => sameWords(question, closed.question) >= SAME_WORDS_SHARE);
}

/**
 * Whether a Mate's line repeats the claim an Open_Challenge disputes with no Grounds the case did not already have:
 * it says the same words and cites no Observation outside the case's records.
 */
export function repeatsClaim(
  line: Readonly<{ text: string; observationIds?: readonly string[] }>,
  disputedClaim: string,
  caseRecordIds: ReadonlySet<string> | readonly string[],
): boolean {
  const records = caseRecordIds instanceof Set ? caseRecordIds : new Set(caseRecordIds);
  if (sameWords(line.text, disputedClaim) < SAME_WORDS_SHARE) return false;
  return (line.observationIds ?? []).every((id) => records.has(id));
}

/**
 * Whether a message belongs to the open case: it carries a case action, answers a message already linked to the case,
 * or cites an Observation among the case's records. Anything else in the World stays out.
 */
export function linksToCase(
  message: Readonly<{ carriesAction: boolean; answers?: string | null; observationIds?: readonly string[] }>,
  openCase: Readonly<{ linkedMessageIds: ReadonlySet<string> | readonly string[]; observationIds: ReadonlySet<string> | readonly string[] }>,
): boolean {
  if (message.carriesAction) return true;
  const linked = openCase.linkedMessageIds instanceof Set ? openCase.linkedMessageIds : new Set(openCase.linkedMessageIds);
  if (message.answers !== undefined && message.answers !== null && linked.has(message.answers)) return true;
  const records = openCase.observationIds instanceof Set ? openCase.observationIds : new Set(openCase.observationIds);
  return (message.observationIds ?? []).some((id) => records.has(id));
}

type Entry = Readonly<Record<string, unknown>>;
const str = (value: unknown): string => (typeof value === "string" ? value : "");
const strs = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);

/** The Challenges a Case_History still holds open: those no later `settled` or `withdrawn` entry names. */
export function openChallengesOf(entries: readonly Entry[]): OpenChallenge[] {
  const ended = new Set(entries.filter((entry) => entry.kind === "settled" || entry.kind === "withdrawn").map((entry) => str(entry.challengeMessageId)));
  return entries.flatMap((entry): OpenChallenge[] => {
    if (entry.kind !== "challenge" || ended.has(str(entry.messageId)) || str(entry.messageId) === "") return [];
    return [{
      messageId: str(entry.messageId), by: str(entry.by), byMateId: str(entry.mateId),
      against: str(entry.against), againstMateId: str(entry.againstMateId) === "" ? null : str(entry.againstMateId),
      againstMessageId: str(entry.againstMessageId), claim: str(entry.claim), grounds: strs(entry.grounds), settledBy: str(entry.settledBy),
    }];
  });
}

/** What a case has decided so far, in plain words, oldest first. */
export function decisionsOf(entries: readonly Entry[]): string[] {
  return entries.flatMap((entry) => {
    if (entry.kind !== "decision") return [];
    const what = entry.decision === "act" ? "acted" : entry.decision === "watch" ? "keep watching" : "nothing changes";
    return [`${str(entry.by) === "" ? "A Mate" : str(entry.by)}: ${what}${str(entry.reason) === "" ? "" : ` (${str(entry.reason)})`}`];
  });
}

/** The lines a turn sees, reduced to what decides whether something new has come. */
export type NewnessLine = Readonly<{
  id: string;
  kind: "mate" | "member" | "director" | "card";
  speaker: string;
  observationIds?: readonly string[];
  /** Set when a picture was shown with the line. */
  picture?: string;
}>;

/**
 * Whether nothing new has reached a case since a Mate's own last line in it. New is: a member's line, a card from a
 * shared tool, a picture shown, or an Observation that no line up to and including its own last line cited, whether in
 * a later line or sensed this turn. Director lines are never new. A Mate with no line of its own in the case, or whose
 * last line is older than the lines it is given, has not been left behind by nothing: it is told nothing.
 */
export function nothingNewSince(
  lines: readonly NewnessLine[],
  ownLastLineId: string | null,
  sensedId: string | null,
): boolean {
  if (ownLastLineId === null) return false;
  const at = lines.findIndex((line) => line.id === ownLastLineId);
  if (at < 0) return false;
  const before = new Set(lines.slice(0, at + 1).flatMap((line) => line.observationIds ?? []));
  if (sensedId !== null && !before.has(sensedId)) return false;
  for (const line of lines.slice(at + 1)) {
    if (line.kind === "director") continue;
    if (line.kind === "member" || line.kind === "card" || line.picture !== undefined) return false;
    if ((line.observationIds ?? []).some((id) => !before.has(id))) return false;
  }
  return true;
}
