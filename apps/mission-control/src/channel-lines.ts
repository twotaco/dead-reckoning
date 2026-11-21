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
