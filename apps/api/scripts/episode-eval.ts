/**
 * Episode_Eval (Episodes tell the World's story, Requirement 8): makes Episode_Plans for fixed days and compares them.
 *
 *   npm run episode:eval -- --record [--day NAME] [--mate MODEL] [--director MODEL]
 *   npm run episode:eval -- --reassemble [--day NAME]
 *   npm run episode:eval -- --run [--writers A,B] [--judge MODEL] [--runs N] [--live DAY.json]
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
 * --run makes Episode_Plans for each recorded day, and for a live day when --live names a plan-only run's day.json, with
 * each writer (`--writers`, Kimi K3 and Gemini 3.8 Flash by default), `--runs` times each (3), without voice or render. It
 * applies the checks to each and asks the Judge (`--judge`, Claude Opus on Bedrock) to score it, and the before plans too.
 * A Gemini writer is asked through Vertex AI with the token in GOOGLE_ACCESS_TOKEN (from `gcloud auth print-access-token`).
 * The fixture days' plans, verdicts and Scorecard go in apps/api/scripts/episodes/after/ and scorecard.md; a live day's go
 * beside its day.json, in eval/, and never into the repository (Requirements 8.2 to 8.5).
 *
 * The before plans in apps/api/scripts/episodes/before/ were made with the planner as it was before this story (task 5.2),
 * whose code was deleted afterwards (task 7.6); they stand as the comparison.
 *
 * --record and --run call hosted models, so neither is part of `npm test`. Pictures are the scenes' fixture JPEGs; no real person's
 * words or pictures are recorded.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

import { BedrockRuntimeClient, type ConverseCommand } from "@aws-sdk/client-bedrock-runtime";
import {
  assembleDay, EpisodePlanError, shownMaterial, validateEpisodePlan, writeEpisodePlan, type DayMaterial,
} from "@dead-reckoning/episodes";
import type { DayRecords } from "@dead-reckoning/postgres";

import { BROKEN_DAY, dayRecords, describeMaterial, OVERLAY, overlayNote, overlayPictures, withOverlay } from "./episode-days.js";
import { CRITERIA, judgePlan, scorecardRow, SCORECARD_HEADER, type RunResult } from "./episode-judge.js";
import { play, type Scene } from "./scene-play.js";
import { isGeminiModel, VertexChannelClient } from "../src/vertex-channel.js";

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
} else if (flags.has("--run")) {
  await runEval();
} else {
  process.stderr.write("Usage: npm run episode:eval -- --record | --reassemble | --run  [--day NAME] (see the file's header)\n");
  process.exit(2);
}

/** The after eval: each writer's plans for each day, checked and judged beside the before plans, and a Scorecard. */
async function runEval(): Promise<void> {
  const writers = (value("writers") ?? "global.moonshotai.kimi-k3,gemini-3.8-flash").split(",").map((item) => item.trim()).filter(Boolean);
  const judgeModel = value("judge") ?? "us.anthropic.claude-opus-4-6-v1";
  const runs = Number(value("runs") ?? 3);
  if (!Number.isInteger(runs) || runs < 1) throw new Error(`--runs must be a whole number from 1, not ${value("runs")}`);
  const bedrock = new BedrockRuntimeClient({ region: REGION });
  const token = process.env.GOOGLE_ACCESS_TOKEN;
  if (writers.some(isGeminiModel) && !token) throw new Error("A Gemini writer needs GOOGLE_ACCESS_TOKEN (gcloud auth print-access-token).");
  const vertex = new VertexChannelClient({
    project: process.env.GEMINI_GCP_PROJECT ?? "animates-world-1119", tokens: async () => token ?? "",
    log: (message) => process.stderr.write(`${message}\n`),
  });

  // The days: the recorded fixture days in the repository, and the live day kept outside it.
  const live = value("live");
  const groups = [
    { title: "Recorded fixture days", out: join(OUT, "after"), scorecard: join(OUT, "scorecard.md"),
      days: days.map((day) => ({ name: day, dayFile: join(OUT, `${day}.day.json`), beforeDir: join(OUT, "before"), beforePrefix: day })) },
    ...(live === undefined ? [] : [{ title: "Live day", out: join(dirname(live), "eval"), scorecard: join(dirname(live), "eval", "scorecard.md"),
      days: [{ name: "live", dayFile: live, beforeDir: join(dirname(live), "before"), beforePrefix: basename(live, ".json") }] }]),
  ];

  for (const group of groups) {
    const sections: string[] = [`# Episode_Eval: ${group.title}`, "", `Judge: ${judgeModel}. Runs per writer and day: ${runs}. Made ${new Date().toISOString()}.`, ""];
    for (const day of group.days) {
      const material = (JSON.parse(readFileSync(day.dayFile, "utf8")) as { material: DayMaterial }).material;
      const rows: string[] = [];
      // Before: the plans the writer made before this story, judged against the material it was given then.
      const beforeFiles = existsSync(day.beforeDir) ? readdirSync(day.beforeDir).filter((file) => file.startsWith(`${day.beforePrefix}-`) && file.endsWith(".json")) : [];
      const legacyMaterial = existsSync(join(day.beforeDir, `${day.beforePrefix}.material.json`))
        ? (JSON.parse(readFileSync(join(day.beforeDir, `${day.beforePrefix}.material.json`), "utf8")) as { material: unknown }).material : material;
      const before: RunResult[] = [];
      let beforeWriter = "";
      for (const file of beforeFiles.sort()) {
        const saved = JSON.parse(readFileSync(join(day.beforeDir, file), "utf8")) as { ok: boolean; plan?: unknown; writer: string; seconds: number; problems?: string[]; error?: string };
        beforeWriter = saved.writer;
        const judged = saved.ok ? await judgeSafely(() => judgePlan(bedrock, judgeModel, legacyMaterial, saved.plan)) : null;
        before.push({ passed: saved.ok, verdict: judged?.verdict ?? null, seconds: saved.seconds, inputTokens: 0, outputTokens: 0,
          problems: saved.ok ? [] : [saved.error ?? "failed", ...(saved.problems ?? [])] });
        writeOut(join(group.out, "before-judged", `${day.name}-${file}`), { file, verdict: judged?.verdict ?? null });
      }
      if (before.length > 0) rows.push(scorecardRow(`Before (${beforeWriter}, old writer)`, beforeWriter, before));
      for (const writer of writers) {
        const results: RunResult[] = [];
        for (let run = 1; run <= runs; run += 1) {
          let inputTokens = 0;
          let outputTokens = 0;
          const target = isGeminiModel(writer) ? vertex : bedrock;
          const client = {
            send: async (command: ConverseCommand, options?: { abortSignal?: AbortSignal }) => {
              const response = await target.send(command, options) as { usage?: { inputTokens?: number | null; outputTokens?: number | null } };
              inputTokens += response.usage?.inputTokens ?? 0;
              outputTokens += response.usage?.outputTokens ?? 0;
              return response;
            },
          };
          const started = Date.now();
          const made = await writeEpisodePlan(material, { region: REGION, modelId: writer, client })
            .then((plan) => ({ ok: true as const, plan }))
            .catch((error: unknown) => ({ ok: false as const, error: error instanceof Error ? error.message : String(error),
              problems: error instanceof EpisodePlanError ? error.problems : [] }));
          const seconds = (Date.now() - started) / 1000;
          const judged = made.ok ? await judgeSafely(() => judgePlan(bedrock, judgeModel, shownMaterial(material), made.plan)) : null;
          const result: RunResult = { passed: made.ok, verdict: judged?.verdict ?? null, seconds, inputTokens, outputTokens,
            problems: made.ok ? validateEpisodePlan(made.plan, material) : [made.error, ...made.problems] };
          results.push(result);
          writeOut(join(group.out, writer.replaceAll(/[^a-z0-9.-]/giu, "_"), `${day.name}-${run}.json`), { writer, run, ...made, ...result });
          process.stdout.write(`${day.name} ${writer} run ${run}: ${made.ok ? `"${made.plan.title}"` : `failed: ${made.error.slice(0, 160)}`}`
            + `${judged === null ? "" : `, judged ${CRITERIA.map((criterion) => judged.verdict.scores[criterion]).join("/")}`}\n`);
        }
        rows.push(scorecardRow(writer, writer, results));
      }
      sections.push(`## ${day.name}`, "", SCORECARD_HEADER, ...rows, "");
    }
    sections.push("Scores are the Judge's, 1 to 5, averaged over the plans that passed the checks. \"Lines that add\" counts the lines the Judge quoted as adding what their sources do not hold. Which writer wins, and why, is for task 8.1 to write here.", "");
    writeOut(group.scorecard, sections.join("\n"), true);
    process.stdout.write(`Scorecard → ${group.scorecard}\n`);
  }
}

/** A Judge that fails is reported and leaves that plan unjudged, so one bad answer does not end the eval. */
async function judgeSafely<T>(judge: () => Promise<T>): Promise<T | null> {
  try {
    return await judge();
  } catch (error) {
    process.stderr.write(`The Judge failed on a plan, which stays unjudged: ${error instanceof Error ? error.message : String(error)}\n`);
    return null;
  }
}

function writeOut(path: string, value: unknown, text = false): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text ? String(value) : `${JSON.stringify(value, null, 2)}\n`);
}

