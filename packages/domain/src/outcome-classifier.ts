/**
 * Classify Outcomes From Post-Action Evidence: the one judge of whether an action worked.
 *
 * Pure: no database, clock, network or model call. `now` is a parameter. A command that was sent, or that the
 * device acknowledged, is never an outcome on its own: `successful` and `failed` each rest on at least one cited
 * Evidence_Item, and every other case is `inconclusive` with the missing evidence named.
 */

/** How far the command got. `not_claimed` and `claimed` never reach the classifier: only a finished action is judged. */
export type CommandStatus = "not_sent" | "sent" | "uncertain";

export type ActionOutcome = "successful" | "failed" | "inconclusive";

/** What an action returns, as its registry entry says (`ActionEntry.returns`). */
export type EvidenceReturns = "picture" | "reading" | "path" | "nothing";

/** A value an Expectation may name: what a fresh reading must show. */
export type ExpectedValue = string | number | boolean;

/**
 * What a fresh reading must show for the action to have worked: the named read capability `becomes` a value, or
 * `changes` from what the device read just before the command.
 */
export type Expectation =
  | Readonly<{ reading: string; becomes: ExpectedValue }>
  | Readonly<{ reading: string; changes: true }>;

/**
 * One fact the classifier may use: an Observation of the action's own device, or a before-and-after reading the
 * device reported with its result (`response.evidence`).
 */
export type EvidenceItem = Readonly<{
  /** The Observation's id, or null for a device report (it is stored in the Device_Answer, not as an Observation). */
  id: string | null;
  /** The read capability it is a reading of (the Observation's `observation_type`). */
  capability: string;
  /** The reading's value (`fact.value`), or null when it has none. */
  value: unknown;
  /** ISO time the reading was taken. Anything taken before the claim is not evidence. */
  at: string;
  source: "observation" | "device_report";
  /** device_report only: the reading just before the command. Absent when the device could not read it. */
  before?: unknown;
  /** observation only: the Observation is the device's own linked answer to this action (`result_observation_id`). */
  answersAction?: boolean;
  /** observation only: it carries at least one picture. */
  hasPicture?: boolean;
}>;

export type ClassifyInput = Readonly<{
  commandStatus: CommandStatus;
  /** When the device's board or Gateway claimed the command. Without one, no evidence is fresh. */
  claimedAt: string | null;
  /** The time of judging, ISO. */
  now: string;
  /** Seconds the device may take to show the result (the entry's `within`); 0 when the entry has none. */
  within: number;
  returns: EvidenceReturns;
  expect?: Expectation | undefined;
  evidence: readonly EvidenceItem[];
  /** The `outcome` word the board or Gateway sent. Never the outcome; only used to say so when nothing backs it. */
  deviceSaid?: string | null | undefined;
}>;

export type Classification = Readonly<{
  outcome: ActionOutcome;
  /** Plain words, shown to the owner and the Mate. For `inconclusive` it ends with "Missing: <missing>." */
  reason: string;
  /** The Evidence_Items that decided it. Never empty for `successful`, never empty for a `failed` that was sent. */
  cited: readonly EvidenceItem[];
  /** For `inconclusive`: what would settle it. Null otherwise. */
  missing: string | null;
}>;

/** The reason given when the device said it worked and nothing showed it (Requirement 1.4). */
export const UNBACKED_SUCCESS_REASON = "The device said it worked, but nothing showed it.";
export const NOT_SENT_REASON = "Nothing was sent.";
export const NOTHING_SENSES_REASON = "Nothing the device can sense shows this.";
export const UNCERTAIN_REASON = "The connection was lost after the command was sent, and nothing showed whether it happened.";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function time(iso: string | null | undefined): number {
  if (typeof iso !== "string") return Number.NaN;
  return Date.parse(iso);
}

/** Two readings are the same value: equal, or the same words when one side is text (a reading of "true" and true). */
export function sameReading(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  const primitive = (value: unknown) => typeof value === "string" || typeof value === "number" || typeof value === "boolean";
  return primitive(a) && primitive(b) && typeof a !== typeof b && String(a) === String(b);
}

function words(value: unknown): string {
  if (value === null || value === undefined) return "nothing";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}

/** Reads an `expect` object, or undefined when there is none or it is not one of the two forms. */
export function expectationOf(value: unknown): Expectation | undefined {
  if (!isRecord(value) || typeof value.reading !== "string" || value.reading.trim() === "") return undefined;
  const hasBecomes = "becomes" in value;
  const hasChanges = "changes" in value;
  if (hasBecomes === hasChanges) return undefined;
  if (hasChanges) return value.changes === true ? { reading: value.reading, changes: true } : undefined;
  const becomes = value.becomes;
  return typeof becomes === "string" || typeof becomes === "number" || typeof becomes === "boolean"
    ? { reading: value.reading, becomes }
    : undefined;
}

const REPORT_VALUE = (value: unknown) => value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean";

/**
 * The device's own before-and-after check, from a Device_Answer's `evidence` object
 * (`{capability, value, before, at}`), as an Evidence_Item taken at `receivedAt`: the server's time for the result,
 * the only clock comparable with the claim's. The device's own `at` stays in the Device_Answer for showing.
 * Returns null when there is none or it is malformed.
 */
export function deviceReportOf(response: unknown, receivedAt: string): EvidenceItem | null {
  if (!isRecord(response)) return null;
  const evidence = validDeviceEvidence(response.evidence);
  if (evidence === null) return null;
  return {
    id: null, capability: evidence.capability, value: evidence.value, at: receivedAt, source: "device_report",
    ...("before" in evidence ? { before: evidence.before } : {}),
  };
}

export type DeviceEvidence = Readonly<{ capability: string; value: string | number | boolean | null; before?: string | number | boolean | null; at: string }>;

/** A Device_Answer's `evidence` object when its shape is right, else null (it is then dropped, never trusted). */
export function validDeviceEvidence(value: unknown): DeviceEvidence | null {
  if (!isRecord(value)) return null;
  const keys = Object.keys(value);
  if (keys.some((key) => !["capability", "value", "before", "at"].includes(key))) return null;
  if (typeof value.capability !== "string" || !/^[a-z][a-z0-9_.:-]{0,119}$/u.test(value.capability)) return null;
  if (!("value" in value) || !REPORT_VALUE(value.value)) return null;
  if ("before" in value && !REPORT_VALUE(value.before)) return null;
  if (typeof value.value === "string" && value.value.length > 200) return null;
  if (typeof value.before === "string" && value.before.length > 200) return null;
  if (typeof value.at !== "string" || Number.isNaN(Date.parse(value.at))) return null;
  return {
    capability: value.capability, value: value.value as DeviceEvidence["value"], at: value.at,
    ...("before" in value ? { before: value.before as string | number | boolean | null } : {}),
  };
}

function returnedWords(returns: EvidenceReturns): string {
  return returns === "picture" ? "picture" : returns === "path" ? "path" : "reading";
}

/** The rules for a command that reached the device (or may have): rules 3 to 6 of the design. */
function judgeEvidence(input: ClassifyInput): Classification {
  const claimed = time(input.claimedAt);
  const withinEnds = claimed + Math.max(0, input.within) * 1_000;
  const expect = input.expect;

  // Rule 3: only what was taken after the claim, and never a device report that was already at the expected value.
  const fresh = Number.isNaN(claimed) ? [] : input.evidence.filter((item) => {
    const at = time(item.at);
    if (Number.isNaN(at) || at < claimed) return false;
    if (item.source === "device_report" && expect !== undefined && "becomes" in expect && item.capability === expect.reading
        && "before" in item && sameReading(item.before, expect.becomes)) return false;
    return true;
  });

  // Rule 4: an Expectation names the reading and what it must show.
  if (expect !== undefined) {
    const readings = fresh.filter((item) => item.capability === expect.reading);
    if ("becomes" in expect) {
      const met = readings.filter((item) => sameReading(item.value, expect.becomes));
      if (met.length > 0) {
        return { outcome: "successful", reason: `A reading after the command showed ${expect.reading} as ${words(expect.becomes)}.`, cited: met, missing: null };
      }
      const missed = readings.filter((item) => time(item.at) >= withinEnds);
      if (missed.length > 0) {
        const last = missed[missed.length - 1]!;
        return { outcome: "failed", reason: `A reading after the command showed ${expect.reading} as ${words(last.value)}, not ${words(expect.becomes)}.`, cited: missed, missing: null };
      }
    } else {
      // Only a reading with its own before can show a change; an Observation alone cannot.
      const compared = readings.filter((item) => item.source === "device_report" && "before" in item && item.before !== null);
      const changed = compared.filter((item) => !sameReading(item.before, item.value));
      if (changed.length > 0) {
        const first = changed[0]!;
        return { outcome: "successful", reason: `A reading after the command showed ${expect.reading} change from ${words(first.before)} to ${words(first.value)}.`, cited: changed, missing: null };
      }
      const unchanged = compared.filter((item) => time(item.at) >= withinEnds);
      if (unchanged.length > 0) {
        return { outcome: "failed", reason: `A reading after the command showed ${expect.reading} still ${words(unchanged[0]!.value)}.`, cited: unchanged, missing: null };
      }
    }
    return { outcome: "inconclusive", reason: "Nothing showed whether it happened.", cited: [], missing: `a reading of ${expect.reading} after the command` };
  }

  // Without an Expectation, the device's own before-and-after counts when it shows a change (Requirement 5.6).
  const changed = fresh.filter((item) => item.source === "device_report" && "before" in item && item.before !== null
    && !sameReading(item.before, item.value));
  if (changed.length > 0) {
    const first = changed[0]!;
    return { outcome: "successful", reason: `The device read ${first.capability} as ${words(first.before)} before the command and ${words(first.value)} after it.`, cited: changed, missing: null };
  }

  // Rule 5: what the action returns arrived after the claim.
  if (input.returns !== "nothing") {
    const observations = fresh.filter((item) => item.source === "observation");
    const came = input.returns === "picture"
      ? observations.filter((item) => item.answersAction === true || item.hasPicture === true)
      : observations;
    if (came.length > 0) {
      const linked = came.filter((item) => item.answersAction === true);
      return { outcome: "successful", reason: `Its ${returnedWords(input.returns)} came back after the command.`, cited: linked.length > 0 ? linked : came, missing: null };
    }
    return { outcome: "inconclusive", reason: "Nothing came back from the device after the command.", cited: [], missing: `the device's own ${returnedWords(input.returns)} after the command` };
  }

  // Rule 6: it returns nothing, and nothing is expected.
  return { outcome: "inconclusive", reason: NOTHING_SENSES_REASON, cited: [], missing: "a sense that can show it" };
}

/** Decides an action's outcome from how far the command got, what the device answered, and the evidence after it. */
export function classifyOutcome(input: ClassifyInput): Classification {
  // Rule 1: nothing sent is a failure, and nothing is cited.
  if (input.commandStatus === "not_sent") {
    return { outcome: "failed", reason: NOT_SENT_REASON, cited: [], missing: null };
  }
  const judged = judgeEvidence(input);
  // Rule 2: a lost connection is inconclusive until something shows the result.
  const settled = input.commandStatus === "uncertain" && judged.outcome !== "successful"
    ? { outcome: "inconclusive" as const, reason: UNCERTAIN_REASON, cited: [], missing: judged.missing ?? "a reading after the command" }
    : judged.outcome === "inconclusive" && input.deviceSaid === "successful" ? { ...judged, reason: UNBACKED_SUCCESS_REASON }
      : judged;
  // An inconclusive outcome names what is missing in its own words (Requirement 4.1).
  return settled.outcome === "inconclusive" && settled.missing !== null
    ? { ...settled, reason: `${settled.reason} Missing: ${settled.missing}.` }
    : settled;
}

/** A stored reason split back into what was found and, for an inconclusive outcome, what was missing. */
export function splitReason(reason: string): Readonly<{ reason: string; missing: string | null }> {
  const at = reason.lastIndexOf(" Missing: ");
  if (at < 0) return { reason, missing: null };
  return { reason: reason.slice(0, at), missing: reason.slice(at + " Missing: ".length).replace(/\.$/u, "") };
}

/** The Observation ids a Classification cites, for `post_observation_ids`. */
export function citedObservationIds(classification: Classification): readonly string[] {
  return classification.cited.flatMap((item) => item.source === "observation" && item.id !== null ? [item.id] : []);
}
