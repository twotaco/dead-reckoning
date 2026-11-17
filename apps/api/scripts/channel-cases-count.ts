/**
 * The live count of Channel_Cases (Complete Channel decisions and investigation openings, Requirement 9.3), from the
 * events the Animates MCP returns. It reads only each Channel message's case id and its role in the case, and the
 * Director's opened and ended lines, so it needs no other source.
 */
import type { WorldEvent } from "./animates-mcp.js";

/** The roles a Mate's line has when it answers another Mate's line inside a case. */
export const REPLY_ROLES: ReadonlySet<string> = new Set(["response", "challenge", "settle", "repeat"]);

export type CaseCount = Readonly<{
  opened: number;
  concluded: number;
  unresolved: number;
  incomplete: number;
  /** Mate lines inside a case that answer another Mate's line. */
  replies: number;
  /** Of those replies, the ones in a case that reached a Case_Decision. */
  repliesInDecidedCases: number;
  /** Mate lines that repeated a claim an Open_Challenge disputes, with nothing new behind it. */
  repeatedClaims: number;
}>;

export function countCases(events: readonly WorldEvent[], since: number, until: number): CaseCount {
  const inWindow = events.filter((event) => event.type === "channel_entry" && Date.parse(event.at) >= since && Date.parse(event.at) < until);
  const director = inWindow.filter((event) => event.speaker?.kind === "director" && event.caseId != null);
  const mate = inWindow.filter((event) => event.speaker?.kind === "mate" && event.caseId != null);
  const opened = new Set(director.filter((event) => event.caseNote?.event === "opened").map((event) => event.caseId));
  const ended = new Map(director.filter((event) => event.caseNote?.event === "ended").map((event) => [event.caseId, event.caseNote?.outcome]));
  const outcomes = [...ended.values()];
  const decided = new Set(mate.filter((event) => event.caseNote?.role === "decision").map((event) => event.caseId));
  const replies = mate.filter((event) => REPLY_ROLES.has(event.caseNote?.role ?? ""));
  return {
    opened: opened.size,
    concluded: outcomes.filter((outcome) => outcome === "concluded").length,
    unresolved: outcomes.filter((outcome) => outcome === "unresolved").length,
    incomplete: outcomes.filter((outcome) => outcome === "incomplete").length,
    replies: replies.length,
    repliesInDecidedCases: replies.filter((event) => decided.has(event.caseId)).length,
    repeatedClaims: mate.filter((event) => event.caseNote?.role === "repeat").length,
  };
}

/** The count in plain lines, for the epic page beside the 16 November baseline. */
export function describeCount(count: CaseCount, since: number, until: number): string {
  const share = count.replies === 0 ? "no replies inside a case" : `${count.repliesInDecidedCases} of ${count.replies} (${((count.repliesInDecidedCases / count.replies) * 100).toFixed(0)}%)`;
  return [
    `${new Date(since).toISOString()} to ${new Date(until).toISOString()}`,
    `Cases opened: ${count.opened}`,
    `Cases ended: ${count.concluded} concluded, ${count.unresolved} unresolved, ${count.incomplete} incomplete`,
    `Mate-to-Mate replies inside a case that belong to a case that reached a decision: ${share}`,
    `Claims repeated against an open challenge: ${count.repeatedClaims}`,
  ].join("\n");
}
