import type { EpisodeMaterial, MaterialItem } from "./types.js";

/** One world's stored day, shaped like the database's DayRecords. */
export type DayInput = Readonly<{
  environment: Readonly<{ name: string; timeZone: string }>;
  observations: readonly Readonly<{
    id: string;
    at: string;
    providerAlias: string;
    observationType: string;
    fact: unknown;
    media: readonly Readonly<{ id: string; kind: "still" | "clip"; mimeType: string; objectKey: string; capturedAt: string | null }>[];
  }>[];
  previousEpisodes: readonly Readonly<{ dayNumber: number; title: string; summary: string }>[];
}>;

/** Fetches one media object to a local file and returns its path. */
export type MediaFetcher = (media: DayInput["observations"][number]["media"][number]) => Promise<string>;

/** An episode needs at least this many things to show. */
export const MIN_VISUAL_ITEMS = 2;

export type AssembledDay =
  | Readonly<{ kind: "ready"; material: EpisodeMaterial }>
  | Readonly<{ kind: "insufficient"; reason: string; material: EpisodeMaterial }>;

/**
 * Turns a stored day into episode material. Only what devices captured goes
 * in: the Observations, and nothing from the Channel.
 */
export async function assembleDay(
  day: DayInput,
  options: Readonly<{ series: string; localDate: string; dayNumber: number; fetchMedia: MediaFetcher }>,
): Promise<AssembledDay> {
  const clock = new Intl.DateTimeFormat("en-GB", { timeZone: day.environment.timeZone, hour: "2-digit", minute: "2-digit" });
  const localTime = (iso: string) => clock.format(new Date(iso));
  const items: MaterialItem[] = [];
  let counter = 0;
  const nextId = (prefix: string) => `${prefix}${String(++counter).padStart(2, "0")}`;

  for (const observation of day.observations) {
    const fact = isRecord(observation.fact) ? observation.fact : {};
    const summary = typeof fact.summary === "string" && fact.summary.trim()
      ? fact.summary.trim()
      : `${observation.observationType.replaceAll("_", " ")} from ${observation.providerAlias}`;
    for (const media of observation.media) {
      const at = media.capturedAt ?? observation.at;
      items.push({
        id: nextId(media.kind === "clip" ? "clip" : "still"),
        kind: media.kind,
        capturedAt: at,
        localTime: localTime(at),
        source: observation.providerAlias,
        text: summary,
        mediaPath: await options.fetchMedia(media),
      });
    }
    for (const reading of readingsOf(fact)) {
      items.push({
        id: nextId("reading"),
        kind: "reading",
        capturedAt: observation.at,
        localTime: localTime(observation.at),
        source: observation.providerAlias,
        text: `${reading.label}: ${reading.value}${reading.unit ?? ""}`,
        reading,
      });
    }
  }

  items.sort((left, right) => left.capturedAt.localeCompare(right.capturedAt));
  const material: EpisodeMaterial = {
    series: options.series,
    environmentName: day.environment.name,
    localDate: options.localDate,
    dayNumber: options.dayNumber,
    items,
    previousEpisodes: day.previousEpisodes.map((episode) => ({
      dayNumber: episode.dayNumber,
      title: episode.title,
      summary: episode.summary,
    })),
  };
  const visuals = items.filter((item) => item.kind === "still" || item.kind === "clip" || item.kind === "reading").length;
  return visuals >= MIN_VISUAL_ITEMS
    ? { kind: "ready", material }
    : {
        kind: "insufficient",
        reason: visuals === 0
          ? "Nothing was captured that day: no stills, clips, or readings."
          : `Only ${visuals} captured item that day; an episode needs at least ${MIN_VISUAL_ITEMS}.`,
        material,
      };
}

const READING_PATTERN = /temp|humid|pressure|lux|light|battery|co2|wind|rain|noise|motion|pixels|percent/iu;

/** Numeric facts that read well on screen, e.g. temperature or humidity. */
function readingsOf(fact: Record<string, unknown>): { label: string; value: string; unit?: string }[] {
  const listed = Array.isArray(fact.facts)
    ? fact.facts.flatMap((entry) => (isRecord(entry) && typeof entry.name === "string" ? [entry] : []))
    : Object.entries(fact).map(([name, value]) => ({ name, value }));
  return listed.flatMap((entry) => {
    const value = (entry as { value?: unknown }).value;
    const name = String((entry as { name: unknown }).name);
    if (typeof value !== "number" || !Number.isFinite(value) || !READING_PATTERN.test(name)) return [];
    const unit = (entry as { unit?: unknown }).unit;
    return [{
      label: humanize(name),
      value: Number.isInteger(value) ? String(value) : value.toFixed(1),
      ...(typeof unit === "string" ? { unit } : {}),
    }];
  }).slice(0, 4);
}

function humanize(name: string): string {
  const words = name.replace(/([a-z])([A-Z])/gu, "$1 $2").replaceAll("_", " ").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
