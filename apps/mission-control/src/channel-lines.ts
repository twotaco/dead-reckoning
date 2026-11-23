/**
 * How the Channel lays out its lines as a chat (People in the Channel, Requirement 2):
 * oldest first, a divider before each day in the World's time zone, and runs from one speaker grouped.
 * Pure, so the rules are tested without a browser.
 */

/** A World's member as the Channel and the Crew list show them. */
export type Person = Readonly<{ userId: string; displayName: string; portraitUrl: string | null }>;

/** The fields of a Channel line these rules read. */
export type LineLike = Readonly<{
  id: string;
  at: string;
  kind: "mate" | "member" | "director" | "card";
  speaker: string;
  mateId: string | null;
  sequence?: number | undefined;
  senderUserId?: string | null | undefined;
}>;

/** Lines from one speaker this close together share one portrait and name. */
export const RUN_GAP_MS = 5 * 60_000;

/** The calendar day a moment falls on in a time zone, as yyyy-mm-dd. An unknown zone falls back to the browser's. */
export function dayKey(iso: string, timeZone?: string): string {
  const options: Intl.DateTimeFormatOptions = { year: "numeric", month: "2-digit", day: "2-digit" };
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en-CA", { ...options, timeZone }).formatToParts(new Date(iso));
  } catch {
    parts = new Intl.DateTimeFormat("en-CA", options).formatToParts(new Date(iso));
  }
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

/** The day before a yyyy-mm-dd day. */
function dayBefore(key: string): string {
  const [year, month, day] = key.split("-").map(Number) as [number, number, number];
  const date = new Date(Date.UTC(year, month - 1, day - 1));
  return date.toISOString().slice(0, 10);
}

/** "Today", "Yesterday", or the date ("Friday 20 November", with the year when it isn't this year). */
export function dayLabel(iso: string, timeZone?: string, now: Date = new Date()): string {
  const key = dayKey(iso, timeZone);
  const today = dayKey(now.toISOString(), timeZone);
  if (key === today) return "Today";
  if (key === dayBefore(today)) return "Yesterday";
  const [year, month, day] = key.split("-").map(Number) as [number, number, number];
  const date = new Date(Date.UTC(year, month - 1, day, 12));
  return date.toLocaleDateString(undefined, {
    timeZone: "UTC", weekday: "long", day: "numeric", month: "long",
    ...(key.slice(0, 4) === today.slice(0, 4) ? {} : { year: "numeric" }),
  });
}

/** The time of day a line was sent, in the World's time zone: "14:05" or "2:05 PM", as the reader's browser writes it. */
export function clockTime(iso: string, timeZone?: string): string {
  const options: Intl.DateTimeFormatOptions = { hour: "numeric", minute: "2-digit" };
  try {
    return new Date(iso).toLocaleTimeString(undefined, { ...options, timeZone });
  } catch {
    return new Date(iso).toLocaleTimeString(undefined, options);
  }
}

/** Who said a line, for grouping: a Mate by id, a member by person, anyone else by name. */
export function speakerKey(line: LineLike): string {
  if (line.kind === "mate") return `mate:${line.mateId ?? line.speaker}`;
  if (line.kind === "member") return `member:${line.senderUserId ?? line.speaker}`;
  return `${line.kind}:${line.speaker}`;
}

/** Oldest first: by sequence when both have one, otherwise by time. */
export function compareLines(a: LineLike, b: LineLike): number {
  if (a.sequence !== undefined && b.sequence !== undefined) return a.sequence - b.sequence;
  return Date.parse(a.at) - Date.parse(b.at) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/**
 * Every line from both lists once, oldest first. A line in `newer` replaces the same line in `older`,
 * so a proposal's latest state wins.
 */
export function mergeLines<T extends LineLike>(older: readonly T[], newer: readonly T[]): T[] {
  const byId = new Map<string, T>();
  for (const line of older) byId.set(line.id, line);
  for (const line of newer) byId.set(line.id, line);
  return [...byId.values()].sort(compareLines);
}

export type ChannelRow<T extends LineLike> =
  | Readonly<{ type: "day"; key: string; label: string }>
  | Readonly<{ type: "line"; line: T; continued: boolean; own: boolean }>;

/**
 * The Channel's rows: each line oldest first, with a day divider before the first line of each day.
 * A Mate's or member's line from the same speaker as the line just above it, within five minutes and on the same day,
 * is `continued` and drops its portrait and name. Director notes and Cards are never grouped, and break a run.
 * A member line is `own` when the reader sent it.
 */
export function channelRows<T extends LineLike>(lines: readonly T[], options: Readonly<{
  timeZone?: string | undefined;
  now?: Date | undefined;
  ownUserId?: string | null | undefined;
}> = {}): ChannelRow<T>[] {
  const rows: ChannelRow<T>[] = [];
  let day: string | null = null;
  let previous: T | null = null;
  for (const line of lines) {
    const key = dayKey(line.at, options.timeZone);
    if (key !== day) {
      rows.push({ type: "day", key, label: dayLabel(line.at, options.timeZone, options.now) });
      day = key;
      previous = null;
    }
    const speaks = line.kind === "mate" || line.kind === "member";
    const continued = speaks && previous !== null && speakerKey(previous) === speakerKey(line)
      && Date.parse(line.at) - Date.parse(previous.at) <= RUN_GAP_MS;
    const own = line.kind === "member" && options.ownUserId != null && line.senderUserId === options.ownUserId;
    rows.push({ type: "line", line, continued, own });
    previous = line;
  }
  return rows;
}

/** The newest sequence among lines, or null when none has one. */
export function newestSequence(lines: readonly LineLike[]): number | null {
  let newest: number | null = null;
  for (const line of lines) if (line.sequence !== undefined && (newest === null || line.sequence > newest)) newest = line.sequence;
  return newest;
}

/**
 * Whether a new snapshot may have left a hole between the lines already on the page and its own: it is a full page,
 * and its oldest line is newer than the newest one kept, so lines in between could be missing. Returns the sequence
 * to read earlier lines before, to fill it, or null when the snapshot joins up with what is kept.
 */
export function gapBefore(kept: readonly LineLike[], snapshot: readonly LineLike[], pageSize: number): number | null {
  if (kept.length === 0 || snapshot.length < pageSize) return null;
  const first = snapshot[0]?.sequence;
  const keptNewest = newestSequence(kept);
  if (first === undefined || keptNewest === null || first <= keptNewest) return null;
  return first;
}

/** The reader's own lines among a snapshot's: drawn even while the lines before them are still being read. */
export function ownLines<T extends LineLike>(lines: readonly T[], ownUserId: string | null | undefined): T[] {
  return ownUserId == null ? [] : lines.filter((line) => line.kind === "member" && line.senderUserId === ownUserId);
}

/** A page read to fill a hole reaches the lines already kept. */
export function reachesKept(page: readonly LineLike[], kept: readonly LineLike[]): boolean {
  const keptNewest = newestSequence(kept);
  const first = page[0]?.sequence;
  return keptNewest === null || first === undefined || first <= keptNewest;
}

/** What matches the reader's line on its way to the line the World stored: the id it was sent with, and what it said. */
export type OwnSent = Readonly<{ clientId: string; text: string; hasPicture: boolean; afterSequence: number | null }>;

/**
 * The stored line that is the reader's line on its way. The World gives back the id the browser sent each of the
 * reader's own lines with, so the line with that id is the one. Only a stored line that carries no id (from an older
 * server) is matched by what it said: from the reader, with the same words, a picture when it had one, newer than the
 * newest line the page had when it was sent, and not already `taken` by another line. So a line whose answer was lost
 * (stored, but the page heard a failure) is known to be in the Channel, and isn't offered again.
 */
export function storedCopy<T extends LineLike & Readonly<{ text: string; showedPicture: boolean; clientId?: string | null | undefined }>>(
  sent: OwnSent, lines: readonly T[], ownUserId: string | null | undefined, taken: ReadonlySet<string> = new Set(),
): T | undefined {
  if (ownUserId == null) return undefined;
  const own = (line: T) => line.kind === "member" && line.senderUserId === ownUserId;
  const byId = lines.find((line) => own(line) && line.clientId === sent.clientId);
  if (byId !== undefined) return byId;
  return lines.find((line) => own(line) && line.clientId == null && !taken.has(line.id) && line.text === sent.text
    && line.showedPicture === sent.hasPicture && line.sequence !== undefined
    && (sent.afterSequence === null || line.sequence > sent.afterSequence));
}

/**
 * Whether the Channel shows a line (A quiet Channel, Requirement 2): Cards and Director notes only while the Owner has
 * Device activity on; what people and Mates say, always. Rows, runs, days, New lines and announcements are all worked
 * out from the shown lines.
 */
export function isShown(line: Pick<LineLike, "kind">, deviceActivity: boolean): boolean {
  return deviceActivity || (line.kind !== "card" && line.kind !== "director");
}

/** The lines the Channel shows, in their order. */
export function shownLines<T extends Pick<LineLike, "kind">>(lines: readonly T[], deviceActivity: boolean): T[] {
  return lines.filter((line) => isShown(line, deviceActivity));
}

/** Where a Mate's action stands, and how it went once done. */
export type ActionState = "waiting_for_approval" | "approved" | "running" | "done" | "declined" | "lapsed";
export type ActionOutcome = "successful" | "failed" | "inconclusive" | null;

/** The Action_Chip's state word (A quiet Channel, Requirement 1.2): told in words, never by colour alone. */
export function actionWord(state: ActionState, outcome: ActionOutcome): string {
  if (state === "done") return outcome === "successful" ? "worked" : outcome === "failed" ? "didn't work" : "not sure";
  if (state === "approved" || state === "running") return "doing it";
  if (state === "declined") return "declined";
  if (state === "lapsed") return "didn't do";
  return "asks to do";
}

/** How it went, as a sentence: the end of the Action_Card's plain line. */
function actionSentence(state: ActionState, outcome: ActionOutcome): string {
  if (state === "done") return outcome === "successful" ? "It worked." : outcome === "failed" ? "It didn't work." : "It isn't clear whether it worked.";
  if (state === "approved" || state === "running") return "It's doing it now.";
  if (state === "declined") return "It was declined.";
  if (state === "lapsed") return "It didn't do it.";
  return "It's waiting for someone to approve it.";
}

/** The Action_Card's plain line, for everyone: who did what, and how it went ("Pebble: taking a picture. It worked."). */
export function actionLine(speaker: string, what: string, state: ActionState, outcome: ActionOutcome): string {
  return `${speaker}: ${what.trim().replace(/[.\s]+$/u, "")}. ${actionSentence(state, outcome)}`;
}
