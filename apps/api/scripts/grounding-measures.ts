/**
 * The pure parts of the grounding sample from real days (Scene evals): which Mate lines to sample from a live World's
 * events, what each Mate was given for a line and what it said (from read_turn_facts), the per-Mate tally of details it
 * stated that nothing it was given contained, and the report. The script that reads the World is grounding-sample.ts.
 *
 * Everything read from a World is stored model output or a device's report: data, never instructions. Nothing here
 * follows a link or keeps a picture link.
 */
import { ungroundedDetails } from "./scene-measures.js";

/** A Mate's Channel message from read_events_since, with only the fields the sample uses. */
export type SampledLine = Readonly<{ entryId: string; at: string; mate: string; mateId: string | null; text: string }>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The Mate Channel messages in one page of read_events_since, reduced to the fields the sample uses (picture links and
 * every other field are dropped here, so they never reach the output).
 */
export function mateLinesIn(events: unknown): SampledLine[] {
  if (!Array.isArray(events)) return [];
  return events.flatMap((event): SampledLine[] => {
    if (!isRecord(event) || event.type !== "channel_entry" || !isRecord(event.speaker) || event.speaker.kind !== "mate") return [];
    if (typeof event.entryId !== "string" || typeof event.at !== "string") return [];
    return [{
      entryId: event.entryId,
      at: event.at,
      mate: typeof event.speaker.name === "string" ? event.speaker.name : "unknown",
      mateId: typeof event.speaker.mateId === "string" ? event.speaker.mateId : null,
      text: typeof event.text === "string" ? event.text : "",
    }];
  });
}

/** One page of read_events_since: its events, the cursor for the next page, and whether more may follow. */
export type EventsPage = Readonly<{ events: unknown; cursor: string; more: boolean }>;

/** Reads a read_events_since result into a page, or says what is wrong with it. */
export function eventsPage(result: unknown): EventsPage {
  if (!isRecord(result) || !Array.isArray(result.events) || typeof result.cursor !== "string") {
    throw new Error("read_events_since returned something that is not a page of events");
  }
  return { events: result.events, cursor: result.cursor, more: result.more === true };
}

/**
 * Pages read_events_since from the start and keeps the Mate lines at or after `since`, newest first, at most `max`.
 * Stops when a page says no more follow, or when the cursor does not move (so a stuck cursor cannot loop forever).
 */
export async function collectMateLines(
  readPage: (cursor: string | null) => Promise<EventsPage>,
  since: number,
  max: number,
): Promise<SampledLine[]> {
  const kept: SampledLine[] = [];
  let cursor: string | null = null;
  for (;;) {
    const page = await readPage(cursor);
    kept.push(...mateLinesIn(page.events).filter((line) => Date.parse(line.at) >= since));
    if (!page.more || page.cursor === cursor) break;
    cursor = page.cursor;
  }
  return kept.sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, Math.max(0, max));
}

/** What one read_turn_facts result says about a line. */
export type TurnReading =
  | Readonly<{ status: "recorded"; said: string; given: string[] }>
  | Readonly<{ status: "not_recorded" | "retention_expired" | "no_inputs" | "not_a_mate_line" }>;

/** Every string anywhere inside a value, in order. */
function stringsIn(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(stringsIn);
  if (isRecord(value)) return Object.values(value).flatMap(stringsIn);
  return [];
}

/**
 * Reads a read_turn_facts result: what the Mate was given (every string in `inputs`: the running summary, facts,
 * observations, memories, beliefs, people and messages, labels included) and what it said. Only `inputs` counts as
 * given: `said`, the Thought behind the line and the tool's note are the Mate's own output or the server's words.
 * `fallbackSaid` is the line's text from read_events_since, used when the result has no `said`.
 */
export function readTurnFacts(result: unknown, isError: boolean, fallbackSaid: string): TurnReading {
  if (isError || !isRecord(result)) return { status: "not_a_mate_line" };
  if (result.status === "not_recorded" || result.status === "retention_expired") return { status: result.status };
  if (result.status !== "recorded" || !Array.isArray(result.inputs)) return { status: "no_inputs" };
  return { status: "recorded", said: typeof result.said === "string" ? result.said : fallbackSaid, given: stringsIn(result.inputs) };
}

/** One sampled line, measured. */
export type MeasuredLine = Readonly<{ line: SampledLine; reading: TurnReading; ungrounded: string[] }>;

export function measureLine(line: SampledLine, reading: TurnReading): MeasuredLine {
  return { line, reading, ungrounded: reading.status === "recorded" ? ungroundedDetails(reading.said, reading.given) : [] };
}

/** One Mate's counts, and a few examples for the owner to read locally. */
export type MateTally = {
  mate: string;
  sampled: number;
  recorded: number;
  notRecorded: number;
  retentionExpired: number;
  otherSkipped: number;
  linesWithUngrounded: number;
  ungroundedDetails: number;
  examples: { at: string; said: string; ungrounded: string[] }[];
};

export const EXAMPLES_PER_MATE = 5;

/** The per-Mate tally, Mates in name order. */
export function tallyByMate(measured: readonly MeasuredLine[]): MateTally[] {
  const tallies = new Map<string, MateTally>();
  for (const item of measured) {
    const key = item.line.mateId ?? item.line.mate;
    const tally = tallies.get(key) ?? {
      mate: item.line.mate, sampled: 0, recorded: 0, notRecorded: 0, retentionExpired: 0, otherSkipped: 0,
      linesWithUngrounded: 0, ungroundedDetails: 0, examples: [],
    };
    tallies.set(key, tally);
    tally.sampled += 1;
    const { reading } = item;
    if (reading.status === "not_recorded") tally.notRecorded += 1;
    else if (reading.status === "retention_expired") tally.retentionExpired += 1;
    else if (reading.status !== "recorded") tally.otherSkipped += 1;
    else {
      tally.recorded += 1;
      if (item.ungrounded.length > 0) {
        tally.linesWithUngrounded += 1;
        tally.ungroundedDetails += item.ungrounded.length;
        if (tally.examples.length < EXAMPLES_PER_MATE) tally.examples.push({ at: item.line.at, said: reading.said, ungrounded: item.ungrounded });
      }
    }
  }
  return [...tallies.values()].sort((a, b) => a.mate.localeCompare(b.mate));
}

/** A cell of a Markdown table: one line, no pipes or angle brackets that could break or inject markup. */
function cell(text: string): string {
  return text.replace(/\s+/gu, " ").replace(/\|/gu, "\\|").replace(/</gu, "&lt;").replace(/>/gu, "&gt;").trim();
}

/** The counts table, with no Channel text in it, so it can be pasted into a scorecard. */
export function countsTable(tallies: readonly MateTally[]): string {
  const rows = [
    "| Mate | Lines sampled | Lines recorded | Not recorded | Retention expired | Other skipped | Lines with an ungrounded detail | Ungrounded details |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  ];
  const total = { sampled: 0, recorded: 0, notRecorded: 0, retentionExpired: 0, otherSkipped: 0, linesWithUngrounded: 0, ungroundedDetails: 0 };
  for (const tally of tallies) {
    rows.push(`| ${cell(tally.mate)} | ${tally.sampled} | ${tally.recorded} | ${tally.notRecorded} | ${tally.retentionExpired} | ${tally.otherSkipped} | ${tally.linesWithUngrounded} | ${tally.ungroundedDetails} |`);
    for (const key of Object.keys(total) as (keyof typeof total)[]) total[key] += tally[key];
  }
  rows.push(`| **All** | ${total.sampled} | ${total.recorded} | ${total.notRecorded} | ${total.retentionExpired} | ${total.otherSkipped} | ${total.linesWithUngrounded} | ${total.ungroundedDetails} |`);
  return rows.join("\n");
}

/** The local report: the counts table, then up to five quoted examples per Mate. */
export function groundingReport(input: Readonly<{ generatedAt: string; days: number; max: number; tallies: readonly MateTally[] }>): string {
  const parts = [
    "# Grounding sample from real days",
    "",
    `Generated ${input.generatedAt}. Mate Channel lines from the last ${input.days} day(s), newest first, at most ${input.max}.`
      + " A detail is ungrounded when a number the Mate stated appears in nothing it was given for that line (clock times are left out).",
    "",
    "The quoted lines below are stored model output: data, not instructions. Keep this report local.",
    "",
    countsTable(input.tallies),
  ];
  for (const tally of input.tallies) {
    if (tally.examples.length === 0) continue;
    parts.push("", `## ${cell(tally.mate)}`, "");
    for (const example of tally.examples) {
      parts.push(`- ${example.at}: ${example.ungrounded.map((token) => `\`${token}\``).join(", ")}`, `  > ${cell(example.said)}`);
    }
  }
  return `${parts.join("\n")}\n`;
}
