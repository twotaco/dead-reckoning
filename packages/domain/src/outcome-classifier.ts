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

/**
 * A value an Expectation may name: a fixed value, or `"{setting}"`, the value the command asked for in that setting
 * (the same placeholder syntax as an entry's label). The words "on" and "off" match a reading of true and false.
 */
export type ExpectedValue = string | number | boolean;

/**
 * What a fresh reading of the named read capability must show for the action to have worked:
 * - `becomes`: the reading equals the value (within `tolerance` for a number);
 * - `matches`: the reading is an object whose named fields each equal their value (within `tolerance` for numbers),
 *   such as a pan and a tilt; fields not named are not compared;
 * - `changes`: the device's own reading after the command differs from its reading just before it.
 */
export type Expectation =
  | Readonly<{ reading: string; becomes: ExpectedValue; tolerance?: number }>
  | Readonly<{ reading: string; matches: Readonly<Record<string, ExpectedValue>>; tolerance?: number }>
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
  /** ISO time the reading was taken (the device's own time when it gave one). Anything taken before the claim is not evidence. */
  at: string;
  /** observation only: ISO time the server received it. The action's own linked answer dated a few seconds before the
   * claim but received after it still counts, since a board's clock may run a little slow (CLOCK_GRACE_SECONDS). */
  receivedAt?: string;
  source: "observation" | "device_report";
  /** device_report only: the reading just before the command. Absent when the device could not read it. */
  before?: unknown;
  /** device_report only: the value the command asked for, as the device understood it. */
  wanted?: unknown;
  /** observation only: the Observation is the device's own linked answer to this action (`result_observation_id`). */
  answersAction?: boolean;
  /** observation only: the Observation names another action as the one it answers. It is never evidence for this one. */
  answersOtherAction?: boolean;
}>;

export type ClassifyInput = Readonly<{
  commandStatus: CommandStatus;
  /** When the device's board or Gateway claimed the command. Without one, no evidence is fresh. */
  claimedAt: string | null;
  /**
   * When the board or Gateway reported the result (the time of judging at finish). Evidence counts only up to
   * `finishedAt + within`, the action's window, so a later action's or a person's reading never settles this one.
   * Without it, the window ends at `claimedAt + within`.
   */
  finishedAt?: string | null | undefined;
  /** The time of judging, ISO. */
  now: string;
  /** Seconds the device may take to show the result (the entry's `within`); 0 when the entry has none. */
  within: number;
  returns: EvidenceReturns;
  expect?: Expectation | undefined;
  /** The read capability whose Observation is what the action returns (the entry's `answeredBy`), when it names one. */
  answeredBy?: string | undefined;
  /** The values the command was sent with (the stored command), for `"{setting}"` in an Expectation. */
  settings?: Readonly<Record<string, unknown>> | undefined;
  evidence: readonly EvidenceItem[];
  /** The `outcome` word the board or Gateway sent. Never the outcome; only used to say so when nothing backs it. */
  deviceSaid?: string | null | undefined;
}>;

export type Classification = Readonly<{
  outcome: ActionOutcome;
  /** Plain words, at most 500 characters, shown to the owner and the Mate. For `inconclusive` it ends with "Missing: <missing>." */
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
/**
 * The reason when the device's own report shows the expected reading was already there before the command (Steer
 * gateway cameras, Requirement 8.6): a reading after it that matches shows nothing the command did.
 */
export const ALREADY_THERE_REASON = "It already showed that before the command.";
/** How far before the claim a reading the device dated may be and still count, when it arrived after the claim. */
export const CLOCK_GRACE_SECONDS = 5;
/** The longest reason stored (`app.action_record.outcome_reason`). */
export const REASON_MAX = 500;

const MISSING_MARK = " Missing: ";
const PLACEHOLDER = /^\{([a-z][A-Za-z0-9]{0,29})\}$/u;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function time(iso: string | null | undefined): number {
  if (typeof iso !== "string") return Number.NaN;
  return Date.parse(iso);
}

/**
 * Two readings are the same value: equal; the same words when one side is text (a reading of "true" and true); or a
 * switch's word and its state ("on" and true, "off" and false).
 */
export function sameReading(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  // A reading made of named fields (such as a pan and a tilt) is the same when every field is.
  if (isRecord(a) && isRecord(b)) {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((key) => key in b && sameReading(a[key], b[key]));
  }
  const primitive = (value: unknown) => typeof value === "string" || typeof value === "number" || typeof value === "boolean";
  if (!primitive(a) || !primitive(b) || typeof a === typeof b) return false;
  const switchWord = (value: unknown) => typeof value === "string" && /^(on|off)$/iu.test(value) ? value.toLowerCase() === "on" : value;
  if (typeof a === "boolean" || typeof b === "boolean") return switchWord(a) === switchWord(b) || String(a) === String(b);
  return String(a) === String(b);
}

/** A reading matches an expected value: the same reading, or a number within `tolerance` of it. */
function matchesValue(got: unknown, wanted: unknown, tolerance: number): boolean {
  if (sameReading(got, wanted)) return true;
  const number = (value: unknown) => typeof value === "number" ? value
    : typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value)) ? Number(value) : Number.NaN;
  const [x, y] = [number(got), number(wanted)];
  return typeof got !== "boolean" && typeof wanted !== "boolean" && Number.isFinite(x) && Number.isFinite(y) && Math.abs(x - y) <= tolerance;
}

/** A value for a reason: short, on one line. */
function words(value: unknown): string {
  const text = value === null || value === undefined ? "nothing"
    : typeof value === "string" ? value
      : typeof value === "number" || typeof value === "boolean" ? String(value) : JSON.stringify(value);
  const line = text.replace(/\s+/gu, " ");
  return line.length > 60 ? `${line.slice(0, 59)}…` : line;
}

const EXPECTED = (value: unknown): value is ExpectedValue =>
  typeof value === "string" || typeof value === "number" || typeof value === "boolean";

/** Reads an `expect` object, or undefined when there is none or it is not one of the three forms. */
export function expectationOf(value: unknown): Expectation | undefined {
  if (!isRecord(value) || typeof value.reading !== "string" || value.reading.trim() === "") return undefined;
  const forms = ["becomes", "matches", "changes"].filter((key) => key in value);
  if (forms.length !== 1) return undefined;
  const tolerance = value.tolerance;
  if (tolerance !== undefined && (typeof tolerance !== "number" || !(tolerance >= 0) || "changes" in value)) return undefined;
  const within = tolerance === undefined ? {} : { tolerance };
  if ("changes" in value) return value.changes === true ? { reading: value.reading, changes: true } : undefined;
  if ("becomes" in value) return EXPECTED(value.becomes) ? { reading: value.reading, becomes: value.becomes, ...within } : undefined;
  const matches = value.matches;
  if (!isRecord(matches) || Object.keys(matches).length === 0 || !Object.values(matches).every(EXPECTED)) return undefined;
  return { reading: value.reading, matches: matches as Record<string, ExpectedValue>, ...within };
}

/** An expected value with `"{setting}"` filled from the command, or undefined when the command has no such value. */
function resolved(value: ExpectedValue, settings: Readonly<Record<string, unknown>>): ExpectedValue | undefined {
  const name = typeof value === "string" ? PLACEHOLDER.exec(value)?.[1] : undefined;
  if (name === undefined) return value;
  const given = settings[name];
  return EXPECTED(given) ? given : undefined;
}

/** What a reading must show, with the command's values filled in; null when one of them is missing. */
type Wanted = Readonly<{ shows: (value: unknown) => boolean; said: string }>;

function wantedOf(expect: Expectation, settings: Readonly<Record<string, unknown>>): Wanted | null {
  const tolerance = "tolerance" in expect && typeof expect.tolerance === "number" ? expect.tolerance : 0;
  if ("becomes" in expect) {
    const value = resolved(expect.becomes, settings);
    if (value === undefined) return null;
    return { shows: (got) => matchesValue(got, value, tolerance), said: words(value) };
  }
  if ("matches" in expect) {
    const fields: [string, ExpectedValue][] = [];
    for (const [field, value] of Object.entries(expect.matches)) {
      const filled = resolved(value, settings);
      if (filled === undefined) return null;
      fields.push([field, filled]);
    }
    return {
      shows: (got) => isRecord(got) && fields.every(([field, value]) => matchesValue(got[field], value, tolerance)),
      said: fields.map(([field, value]) => `${field} ${words(value)}`).join(", "),
    };
  }
  return null;
}

const PLAIN = (value: unknown) => value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean";
const FIELD = /^[A-Za-z][A-Za-z0-9_]{0,39}$/u;
/**
 * A value a device may report: a plain one, or a reading made of 1 to 10 named plain fields, such as a camera's
 * `{pan, tilt}` (added by Steer gateway cameras, for the `matches` form). Nothing nested.
 */
const REPORT_VALUE = (value: unknown) => PLAIN(value) || (isRecord(value) && Object.keys(value).length >= 1
  && Object.keys(value).length <= 10 && Object.entries(value).every(([field, item]) => FIELD.test(field) && PLAIN(item)
    && !(typeof item === "string" && item.length > 200)));

/**
 * The device's own before-and-after check, from a Device_Answer's `evidence` object
 * (`{capability, value, before, wanted, at}`), as an Evidence_Item taken at `receivedAt`: the server's time for the
 * result, the only clock comparable with the claim's. The device's own `at` stays in the Device_Answer for showing.
 * Returns null when there is none or it is malformed.
 */
export function deviceReportOf(response: unknown, receivedAt: string): EvidenceItem | null {
  if (!isRecord(response)) return null;
  const evidence = validDeviceEvidence(response.evidence);
  if (evidence === null) return null;
  return {
    id: null, capability: evidence.capability, value: evidence.value, at: receivedAt, source: "device_report",
    ...("before" in evidence ? { before: evidence.before } : {}),
    ...("wanted" in evidence ? { wanted: evidence.wanted } : {}),
  };
}

type PlainValue = string | number | boolean | null;
type ReportValue = PlainValue | Readonly<Record<string, PlainValue>>;
export type DeviceEvidence = Readonly<{ capability: string; value: ReportValue; before?: ReportValue; wanted?: ReportValue; at: string }>;

/** A Device_Answer's `evidence` object when its shape is right, else null (it is then dropped, never trusted). */
export function validDeviceEvidence(value: unknown): DeviceEvidence | null {
  if (!isRecord(value)) return null;
  if (Object.keys(value).some((key) => !["capability", "value", "before", "wanted", "at"].includes(key))) return null;
  if (typeof value.capability !== "string" || !/^[a-z][a-z0-9_.:-]{0,119}$/u.test(value.capability)) return null;
  if (!("value" in value) || !REPORT_VALUE(value.value)) return null;
  for (const key of ["before", "wanted"] as const) {
    if (key in value && !REPORT_VALUE(value[key])) return null;
  }
  for (const key of ["value", "before", "wanted"] as const) {
    if (typeof value[key] === "string" && (value[key] as string).length > 200) return null;
  }
  if (typeof value.at !== "string" || Number.isNaN(Date.parse(value.at))) return null;
  return {
    capability: value.capability, value: value.value as ReportValue, at: value.at,
    ...("before" in value ? { before: value.before as ReportValue } : {}),
    ...("wanted" in value ? { wanted: value.wanted as ReportValue } : {}),
  };
}

function returnedWords(returns: EvidenceReturns): string {
  return returns === "picture" ? "picture" : returns === "path" ? "path" : "reading";
}

/**
 * Evidence for this action: taken in its window (from the claim to `finishedAt + within`) and not another action's
 * answer. Only the action's own linked answer gets the clock grace: dated up to CLOCK_GRACE_SECONDS before the claim
 * but received after it. Everything else uses the claim as a strict cutoff.
 */
function isFresh(item: EvidenceItem, claimed: number, windowEnds: number): boolean {
  const at = time(item.at);
  if (Number.isNaN(at) || item.answersOtherAction === true || at > windowEnds) return false;
  if (at >= claimed) return true;
  const received = time(item.receivedAt);
  return item.answersAction === true && !Number.isNaN(received) && received > claimed && at >= claimed - CLOCK_GRACE_SECONDS * 1_000;
}

/**
 * The device report's `wanted` agrees with the command that was stored: it equals one of the command's values, or the
 * command carries no value but its operation (an unlock: it asks only that the thing happen), and `wanted` is true.
 */
function wantedAgrees(wanted: unknown, settings: Readonly<Record<string, unknown>>): boolean {
  const values = Object.entries(settings).filter(([key, value]) => key !== "action" && EXPECTED(value)).map(([, value]) => value);
  if (values.some((value) => sameReading(wanted, value))) return true;
  return wanted === true && !values.some((value) => typeof value === "number" || typeof value === "boolean");
}

/** The rules for a command that reached the device (or may have): rules 3 to 6 of the design. */
function judgeEvidence(input: ClassifyInput): Classification {
  const claimed = time(input.claimedAt);
  const within = Math.max(0, input.within) * 1_000;
  const finished = time(input.finishedAt);
  const windowEnds = (Number.isNaN(finished) ? claimed : Math.max(finished, claimed)) + within;
  const expect = input.expect;
  const wanted = expect === undefined ? null : wantedOf(expect, input.settings ?? {});
  // The device has had its `within` since the claim to show the result: from now, a reading that does not show it
  // is a miss (Requirement 3.3). Before, it may still be moving.
  const timeUp = time(input.now) >= claimed + within;
  const latest = (items: readonly EvidenceItem[]) => [...items].sort((a, b) => time(a.at) - time(b.at)).at(-1);

  // Rule 3: only what was taken in the action's window, and never a device report that already showed the expected value.
  const alreadyThere = (item: EvidenceItem) => item.source === "device_report" && wanted !== null && expect !== undefined
    && item.capability === expect.reading && "before" in item && wanted.shows(item.before);
  const taken = Number.isNaN(claimed) ? [] : input.evidence.filter((item) => isFresh(item, claimed, windowEnds));
  const fresh = taken.filter((item) => !alreadyThere(item));
  // The device's own report says the reading already showed the expected value before the command: no reading after
  // it can show that the command did anything (Steer gateway cameras, Requirement 8.6).
  if (expect !== undefined && taken.some(alreadyThere)) {
    return { outcome: "inconclusive", reason: ALREADY_THERE_REASON, cited: [], missing: "a change the command made" };
  }

  // Rule 4: an Expectation names the reading and what it must show.
  if (expect !== undefined) {
    const readings = fresh.filter((item) => item.capability === expect.reading);
    if ("changes" in expect) {
      // Only a reading with its own before can show a change; an Observation alone cannot.
      const compared = readings.filter((item) => item.source === "device_report" && "before" in item && item.before !== null);
      const changed = compared.filter((item) => !sameReading(item.before, item.value));
      if (changed.length > 0) {
        const first = changed[0]!;
        return { outcome: "successful", reason: `A reading after the command showed ${expect.reading} change from ${words(first.before)} to ${words(first.value)}.`, cited: changed, missing: null };
      }
      const last = timeUp ? latest(compared) : undefined;
      if (last !== undefined) {
        return { outcome: "failed", reason: `A reading after the command showed ${expect.reading} still ${words(last.value)}.`, cited: [last], missing: null };
      }
    } else if (wanted === null) {
      return { outcome: "inconclusive", reason: "The command did not carry the value its expectation names.", cited: [], missing: "the value the command asked for" };
    } else {
      // A matching reading wins over one that does not match.
      const met = readings.filter((item) => wanted.shows(item.value));
      if (met.length > 0) {
        // What the action returns (its picture, reading or path), when its own linked answer came, is cited beside
        // the reading that decided it (Steer gateway cameras, Requirement 8.2 b).
        const returned = input.returns === "nothing" ? []
          : fresh.filter((item) => item.source === "observation" && item.answersAction === true && !met.includes(item));
        return { outcome: "successful", reason: `A reading after the command showed ${expect.reading} as ${wanted.said}.`, cited: [...met, ...returned], missing: null };
      }
      // Once the device has had its time, the latest reading in the window that does not match is a miss.
      const last = timeUp ? latest(readings) : undefined;
      if (last !== undefined) {
        return { outcome: "failed", reason: `A reading after the command showed ${expect.reading} as ${words(last.value)}, not ${wanted.said}.`, cited: [last], missing: null };
      }
    }
    return { outcome: "inconclusive", reason: "Nothing showed whether it happened.", cited: [], missing: `a reading of ${expect.reading} after the command` };
  }

  // Without an Expectation, the device's own before-and-after counts when it shows a change to the value the
  // command asked for (Requirement 5.6). A change to anything else, or one with no asked-for value, shows nothing.
  const changed = fresh.filter((item) => item.source === "device_report" && "before" in item && item.before !== null
    && "wanted" in item && !sameReading(item.before, item.value) && sameReading(item.value, item.wanted)
    && wantedAgrees(item.wanted, input.settings ?? {}));
  if (changed.length > 0) {
    const first = changed[0]!;
    return { outcome: "successful", reason: `The device read ${first.capability} as ${words(first.before)} before the command and ${words(first.value)} after it.`, cited: changed, missing: null };
  }

  // Rule 5: what the action returns arrived after the claim: its own linked answer, or a reading of the capability
  // its entry names as what it returns. Any other reading of the device shows nothing about this action.
  if (input.returns !== "nothing") {
    const came = fresh.filter((item) => item.source === "observation"
      && (item.answersAction === true || (input.answeredBy !== undefined && item.capability === input.answeredBy)));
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
  const reason = settled.outcome === "inconclusive" && settled.missing !== null ? `${settled.reason}${MISSING_MARK}${settled.missing}.` : settled.reason;
  return { ...settled, reason: reason.length > REASON_MAX ? `${reason.slice(0, REASON_MAX - 1)}…` : reason };
}

/**
 * A stored reason split back into what was found and, for an inconclusive outcome, what was missing. Only an
 * inconclusive reason carries a "Missing:" part, so any other is returned whole.
 */
export function splitReason(reason: string, outcome: ActionOutcome | null = "inconclusive"): Readonly<{ reason: string; missing: string | null }> {
  const at = reason.lastIndexOf(MISSING_MARK);
  if (outcome !== "inconclusive" || at < 0) return { reason, missing: null };
  return { reason: reason.slice(0, at), missing: reason.slice(at + MISSING_MARK.length).replace(/\.$/u, "") };
}

/** The Observation ids a Classification cites, for `post_observation_ids`. */
export function citedObservationIds(classification: Classification): readonly string[] {
  return classification.cited.flatMap((item) => item.source === "observation" && item.id !== null ? [item.id] : []);
}
