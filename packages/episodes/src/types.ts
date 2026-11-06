/** Everything an episode may show or say comes from these captured items. */
export type MaterialKind = "still" | "clip" | "reading" | "exchange" | "action" | "memory";

export type MaterialItem = Readonly<{
  id: string;
  kind: MaterialKind;
  /** ISO time the item was captured or said. */
  capturedAt: string;
  /** Wall-clock time in the Environment, e.g. "07:14", for on-screen stamps. */
  localTime: string;
  /** Where it came from, e.g. "Deck cam" or "Moulder". */
  source: string;
  /** What it shows or says, in plain words. */
  text: string;
  /** Local file for stills and clips. */
  mediaPath?: string;
  /** For readings. */
  reading?: Readonly<{ label: string; value: string; unit?: string }>;
  /** For exchanges: who said it. */
  speaker?: Speaker;
}>;

export type PreviousEpisode = Readonly<{
  dayNumber: number;
  title: string;
  summary: string;
  /** A still from that day, usable for a "previously" callback. */
  coverItem?: MaterialItem;
}>;

export type EpisodeMaterial = Readonly<{
  series: string;
  environmentName: string;
  /** Local date, YYYY-MM-DD. */
  localDate: string;
  dayNumber: number;
  items: readonly MaterialItem[];
  previousEpisodes: readonly PreviousEpisode[];
}>;

export const SPEAKERS = ["moulder", "scullery", "none"] as const;
export type Speaker = (typeof SPEAKERS)[number];

/** Template beats in the order an episode uses them. */
export const BEATS = [
  "cold_open",
  "title",
  "previously",
  "case",
  "evidence",
  "action",
  "diary_close",
  "end_card",
] as const;
export type Beat = (typeof BEATS)[number];

export type Shot = Readonly<{
  beat: Beat;
  /** The captured item on screen; null only for title and end cards. */
  materialId: string | null;
  speaker: Speaker;
  /** Spoken line; empty when nobody speaks. */
  line: string;
  /** Suggested length; the voice length sets the final length. */
  seconds: number;
}>;

export type EpisodePlan = Readonly<{
  title: string;
  /** One paragraph remembered for future "previously" beats. */
  summary: string;
  postCaption: string;
  hashtags: readonly string[];
  shots: readonly Shot[];
}>;
