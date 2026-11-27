import { MIN_VISUAL_ITEMS, readingsOf } from "./assemble.js";
import type { EpisodeMaterial, MaterialItem } from "./legacy-types.js";

/**
 * The day as the planner saw it before Episodes tell the World's story: the Observations, and nothing from the Channel.
 * Kept for the daily job until group 7 of that story moves it to Day_Material, and for the Episode_Eval's `--before` run
 * (task 5.2), which plans the same day as production did. Groups 6 and 7 delete this file.
 */
export type LegacyDayInput = Readonly<{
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
export type LegacyMediaFetcher = (media: LegacyDayInput["observations"][number]["media"][number]) => Promise<string>;

export type LegacyAssembledDay =
  | Readonly<{ kind: "ready"; material: EpisodeMaterial }>
  | Readonly<{ kind: "insufficient"; reason: string; material: EpisodeMaterial }>;

/**
 * Turns a stored day into episode material. Only what devices captured goes
 * in: the Observations, and nothing from the Channel.
 */
export async function assembleLegacyDay(
  day: LegacyDayInput,
  options: Readonly<{ series: string; localDate: string; dayNumber: number; fetchMedia: LegacyMediaFetcher }>,
): Promise<LegacyAssembledDay> {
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
