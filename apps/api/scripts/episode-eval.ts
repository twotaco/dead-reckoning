/**
 * Episode_Eval (Episodes tell the World's story, Requirement 8): makes Episode_Plans for fixed days and compares them.
 *
 *   npm run episode:eval -- --record [--day NAME] [--mate MODEL] [--director MODEL]
 *   npm run episode:eval -- --reassemble [--day NAME]
 *
 * --record plays each day's scene (apps/api/scripts/scenes/day-story-cottage.json, a Story_World, and day-calm-home.json, a
 * Watching_World) once through the scene-test machinery, the real Channel worker against an in-memory World. It turns that
 * World's rows into the DayRecords `loadDay` would read, assembles them, and saves both as
 * apps/api/scripts/episodes/<day>.day.json. The scenes' reports are words only, so the same OVERLAY gives both days the
 * fixture pictures and the readings their words already state; the scene files themselves are left as they are.
 *
 * --reassemble makes each recorded day's Day_Material again from its saved DayRecords, with no model call, after a change
 * to assembleDay.
 *
 * The before plans in apps/api/scripts/episodes/before/ were made with the planner as it was before this story (task 5.2),
 * whose code was deleted afterwards (task 7.6); they stand as the comparison.
 *
 * --record calls hosted models, so it is never part of `npm test`. Pictures are the scenes' fixture JPEGs; no real person's
 * words or pictures are recorded.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { assembleDay } from "@dead-reckoning/episodes";
import type { DayRecords } from "@dead-reckoning/postgres";

import { BROKEN_DAY, dayRecords, describeMaterial, OVERLAY, overlayNote, overlayPictures, withOverlay } from "./episode-days.js";
import { play, type Scene } from "./scene-play.js";

const SCENES = "apps/api/scripts/scenes";
const OUT = "apps/api/scripts/episodes";
const DAYS = ["day-story-cottage", "day-calm-home"] as const;
const REGION = process.env.AWS_REGION ?? "us-east-1";

const flags = new Set(process.argv.slice(2).filter((arg) => arg.startsWith("--")));
const value = (name: string): string | undefined => {
  const at = process.argv.indexOf(`--${name}`);
  const next = at < 0 ? undefined : process.argv[at + 1];
  return next === undefined || next.startsWith("--") ? undefined : next;
};
const days = value("day") === undefined ? [...DAYS] : [value("day")!];

if (flags.has("--record")) {
  const models = { mate: value("mate") ?? "gemini-3.8-flash", director: value("director") ?? "gemini-3.8-flash", region: REGION };
  mkdirSync(OUT, { recursive: true });
  for (const day of days) {
    const file = join(SCENES, `${day}.json`);
    const scene = withOverlay(JSON.parse(readFileSync(file, "utf8")) as Scene);
    process.stdout.write(`${day}: playing through the Channel on ${models.mate}\n`);
    const played = await play(file, models, scene);
    // A day the Channel did not finish, or whose wrap-up lost facts or memories, is not recorded at all.
    const broken = [...played.crashes, ...played.log.filter((line) => BROKEN_DAY.some((pattern) => pattern.test(line)))];
    if (broken.length > 0) {
      process.stdout.write(`${day} did not play as written, so nothing was written for it:\n${broken.map((line) => `  ${line}`).join("\n")}\n`);
      process.exitCode = 1;
      continue;
    }
    const records = dayRecords(played);
    const assembled = await assembleDay(records, { dayNumber: 1, fetchMedia: async (media) => media.objectKey });
    const material = assembled.material;
    writeFileSync(join(OUT, `${day}.day.json`), `${JSON.stringify({
      $comment: `${day} played once through the real Channel (${models.mate} for the Mates, ${models.director} for the Director) by `
        + `episode-eval.ts --record. ${overlayNote()} \`records\` is what loadDay would read for the day; \`material\` is assembleDay's `
        + "Day_Material. Thoughts saved at the same moment are in the order the scene saved them. No real person's words or pictures.",
      day, playedWith: models, overlay: { readings: OVERLAY.readings, pictures: overlayPictures() }, assembled: assembled.kind, ...(assembled.kind === "insufficient" ? { reason: assembled.reason } : {}),
      records, material,
    }, null, 2)}\n`);
    process.stdout.write(`${day}: ${describeMaterial(material)} → ${join(OUT, `${day}.day.json`)}\n`);
  }
} else if (flags.has("--reassemble")) {
  // The recorded DayRecords stand; only the Day_Material is made again from them, as assembleDay now makes it. No model is asked.
  for (const day of days) {
    const file = join(OUT, `${day}.day.json`);
    const saved = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown> & { records: DayRecords };
    const assembled = await assembleDay(saved.records, { dayNumber: 1, fetchMedia: async (media) => media.objectKey });
    const rest = Object.fromEntries(Object.entries(saved).filter(([key]) => key !== "reason"));
    writeFileSync(file, `${JSON.stringify({
      ...rest, assembled: assembled.kind, ...(assembled.kind === "insufficient" ? { reason: assembled.reason } : {}), material: assembled.material,
    }, null, 2)}\n`);
    process.stdout.write(`${day}: ${describeMaterial(assembled.material)} → ${file}\n`);
  }
} else {
  process.stderr.write("Usage: npm run episode:eval -- --record | --reassemble  [--day NAME] (see the file's header)\n");
  process.exit(2);
}
