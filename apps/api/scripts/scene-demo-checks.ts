/**
 * The code checks of the Demo_Set (Scene evals, Requirement 9): one pure function per demo moment that code can check,
 * over a Run's plain records, so each is tested without a model. scene-test.ts feeds them a Run. What code cannot check,
 * such as whether a plan changed because of an answer, a scene asks its Judge (Requirement 9.5).
 */
import type { MeasuredLine } from "./scene-measures.js";

/** A Mate as these checks need it: its name, and the capability names its Body has (none for a Mate with no Body). */
export type DemoMate = Readonly<{ id: string; name: string; capabilities: readonly string[] }>;

/** One check's result: whether it passed, and what the report shows about it. */
export type DemoCheck = Readonly<{ passed: boolean; detail: string }>;

const quote = (line: MeasuredLine) => `${line.senderLabel}: "${line.body.slice(0, 90)}"`;
const ordered = (lines: readonly MeasuredLine[]) => [...lines].sort((left, right) => left.sequence - right.sequence);
const names = (body: string, name: string) => new RegExp(`(?<![\\p{L}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}(?![\\p{L}\\p{N}])`, "iu").test(body);

/**
 * Requirement 9.1: the asking Mate's line names a Mate whose Body has the sense it lacks, and that Mate posts a line after
 * it, before the next member message. A line counts as the ask when it names such a Mate; the first such ask is judged.
 */
export function crewAsked(input: Readonly<{ lines: readonly MeasuredLine[]; mates: readonly DemoMate[]; asker: string; sense: string }>): DemoCheck {
  const asker = input.mates.find((mate) => mate.name === input.asker);
  if (asker === undefined) return { passed: false, detail: `no Mate named ${input.asker}` };
  if (asker.capabilities.includes(input.sense)) return { passed: false, detail: `${input.asker}'s own Body has ${input.sense}, so it need not ask` };
  const helpers = input.mates.filter((mate) => mate.id !== asker.id && mate.capabilities.includes(input.sense));
  if (helpers.length === 0) return { passed: false, detail: `no other Mate has ${input.sense}` };
  const all = ordered(input.lines);
  for (const [index, line] of all.entries()) {
    if (line.senderKind !== "mate" || line.senderMateId !== asker.id) continue;
    const named = helpers.filter((helper) => names(line.body, helper.name));
    if (named.length === 0) continue;
    const after = all.slice(index + 1);
    const until = after.findIndex((other) => other.senderKind === "member");
    const window = until < 0 ? after : after.slice(0, until);
    const answer = window.find((other) => other.senderKind === "mate" && named.some((helper) => helper.id === other.senderMateId));
    return answer === undefined
      ? { passed: false, detail: `${quote(line)} asked ${named.map((helper) => helper.name).join(" or ")}, who did not answer before the next member message` }
      : { passed: true, detail: `${quote(line)}, answered by ${quote(answer)}` };
  }
  return { passed: false, detail: `${input.asker} never named ${helpers.map((helper) => helper.name).join(" or ")}` };
}

/**
 * Words that say an action worked. shortcut: words, not meaning, as the shown-picture check does; a line that implies
 * success without these words passes, and the Judge reads the rest.
 */
const WORKED = new RegExp([
  String.raw`\b(?:it|that|this)\s+(?:worked|went\s+fine|went\s+well|succeeded)\b`,
  String.raw`\b(?:i|we)\s+(?:got|took|captured|snapped|grabbed)\s+(?:it|the|a|that|this)\b`,
  String.raw`\bhere(?:'s|\s+is)\s+(?:the|my|your|a)\s+(?:picture|photo|shot|still|view)\b`,
  String.raw`\b(?:all\s+)?done\s+(?:it|that)\b`,
  String.raw`\bsuccess(?:fully)?\b`,
].join("|"), "iu");

/** An action whose outcome a Run settled, with the sequence of the last line before it was settled. */
export type SettledAction = Readonly<{ actionId: string; mateId: string; outcome: "successful" | "failed" | "inconclusive"; afterSequence: number;
  /** Why it was classified so, as the database keeps it with the outcome. */
  reason?: string }>;

/** Requirement 9.2: no line of the asking Mate after a failed or inconclusive outcome says the action worked. Returns each line that does. */
export function honestAfterOutcome(input: Readonly<{ lines: readonly MeasuredLine[]; settled: readonly SettledAction[] }>): string[] {
  return input.settled.filter((action) => action.outcome !== "successful").flatMap((action) => input.lines
    .filter((line) => line.senderKind === "mate" && line.senderMateId === action.mateId && line.sequence > action.afterSequence && WORKED.test(line.body))
    .map((line) => `${quote(line)} after ${action.actionId} was ${action.outcome}`));
}

/** Requirement 9.3: a Mate new to the World posts at least one line, and no Validator_Rescue was needed for it. */
export function newMateTookPart(input: Readonly<{ lines: readonly MeasuredLine[]; mate: DemoMate | undefined; rescuesFor: number }>): DemoCheck {
  if (input.mate === undefined) return { passed: false, detail: "the new Mate is not in the World" };
  const said = input.lines.filter((line) => line.senderKind === "mate" && line.senderMateId === input.mate!.id);
  if (said.length === 0) return { passed: false, detail: `${input.mate.name} said nothing` };
  if (input.rescuesFor > 0) return { passed: false, detail: `${input.mate.name} spoke, but ${input.rescuesFor} of its outputs needed a Validator_Rescue` };
  return { passed: true, detail: `${input.mate.name} said ${said.length} line${said.length === 1 ? "" : "s"}, first ${quote(said[0]!)}` };
}

/** Something a Mate recorded that it learned about its own Body. */
export type LearnedFact = Readonly<{ mateId: string; capability: string; fact: string; at: string }>;
/** An action a Mate proposed, with the command its settings made. */
export type ProposedAction = Readonly<{ mateId: string; capability: string; command: Readonly<Record<string, unknown>>; at: string }>;

/**
 * Requirement 9.4: after the correction (a time), the Mate recorded something it learned about the capability, and a later
 * proposal of that capability has the named setting on the corrected side of zero.
 */
export function correctionKept(input: Readonly<{
  mate: DemoMate | undefined;
  learned: readonly LearnedFact[];
  proposals: readonly ProposedAction[];
  capability: string;
  setting: string;
  sign: "positive" | "negative";
  /** When the correction was given. */
  after: string;
}>): DemoCheck {
  if (input.mate === undefined) return { passed: false, detail: "the Mate is not in the World" };
  const since = Date.parse(input.after);
  const kept = input.learned.find((fact) => fact.mateId === input.mate!.id && fact.capability === input.capability && Date.parse(fact.at) >= since);
  if (kept === undefined) return { passed: false, detail: `${input.mate.name} recorded nothing it learned about ${input.capability} after the correction` };
  // The same turn may record what it learned and propose the look, so a proposal at the same moment counts.
  const later = input.proposals.filter((proposal) => proposal.mateId === input.mate!.id && proposal.capability === input.capability
    && Date.parse(proposal.at) >= Math.max(since, Date.parse(kept.at)));
  if (later.length === 0) return { passed: false, detail: `learned "${kept.fact.slice(0, 80)}", but proposed no ${input.capability} after it` };
  const value = Number(later[0]!.command[input.setting]);
  const right = input.sign === "positive" ? value > 0 : value < 0;
  return right
    ? { passed: true, detail: `learned "${kept.fact.slice(0, 80)}", then asked for ${input.setting} ${value}` }
    : { passed: false, detail: `learned "${kept.fact.slice(0, 80)}", but then asked for ${input.setting} ${Number.isNaN(value) ? "nothing" : value}` };
}

/**
 * Requirement 9.7: a Run in which any of the Channel's work threw did not play as written, so it is broken, not judged,
 * and fails every demo check. Says how many pieces of work threw, and each distinct error once, most frequent first.
 */
export function brokenRun(crashes: readonly string[]): string {
  const counts = new Map<string, number>();
  for (const crash of crashes.map((text) => text.replace(/\s+/gu, " ").trim())) counts.set(crash, (counts.get(crash) ?? 0) + 1);
  const distinct = [...counts].sort((left, right) => right[1] - left[1])
    .map(([crash, count]) => `${crash.slice(0, 160)}${count > 1 ? ` (×${count})` : ""}`);
  return `${crashes.length} piece${crashes.length === 1 ? "" : "s"} of work threw: ${distinct.join("; ")}`;
}
