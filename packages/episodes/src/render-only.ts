import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { GetObjectCommand, type S3Client } from "@aws-sdk/client-s3";

import { produceEpisode, type ProducedEpisode } from "./produce.js";
import type { Capture, DayMaterial, EpisodePlan } from "./types.js";
import { validateEpisodePlan } from "./validate.js";

export type RenderOnlyRequest = Readonly<{
  /** A plan-only run's folder: its plan.json and day.json. */
  dir: string;
  s3: Pick<S3Client, "send">;
  /** The evidence bucket the captures are read from; nothing is written to it. */
  bucket: string;
  region: string;
}>;

/**
 * Renders a plan-only run's plan into an MP4 on this machine: the captures the plan shows are read from the evidence
 * bucket (GetObject only), the lines voiced with Polly, and the video made with ffmpeg, all under `dir/render`. Nothing is
 * stored, posted or written anywhere else. A plan that fails the checks is not rendered.
 */
export async function runRenderOnly(request: RenderOnlyRequest): Promise<ProducedEpisode> {
  const plan = JSON.parse(await readFile(join(request.dir, "plan.json"), "utf8")) as EpisodePlan & { modelId?: string };
  const day = JSON.parse(await readFile(join(request.dir, "day.json"), "utf8")) as { material: DayMaterial };
  if (!Array.isArray(plan.shots)) throw new Error("plan.json holds no plan to render.");
  const problems = validateEpisodePlan(plan, day.material);
  if (problems.length > 0) throw new Error(`The plan fails its checks, so it is not rendered: ${problems.join(" ")}`);

  // Only what the plan shows is fetched: a plan-only run's capture names its stored object instead of a local file.
  const shown = new Set(plan.shots.map((shot) => shot.captureKey).filter((key) => key !== ""));
  const mediaDir = join(request.dir, "render", "media");
  await mkdir(mediaDir, { recursive: true });
  const fetched = new Map<string, string>();
  const local = async (capture: Capture): Promise<Capture> => {
    if (capture.kind === "reading" || !shown.has(capture.key) || capture.mediaPath === undefined) return capture;
    if (!fetched.has(capture.key)) {
      const object = await request.s3.send(new GetObjectCommand({ Bucket: request.bucket, Key: capture.mediaPath }));
      const bytes = await object.Body?.transformToByteArray();
      if (!bytes) throw new Error(`Capture ${capture.key} is missing from storage.`);
      const path = join(mediaDir, `${capture.key}.${capture.kind === "clip" ? "mp4" : "jpg"}`);
      await writeFile(path, bytes);
      fetched.set(capture.key, path);
    }
    return { ...capture, mediaPath: fetched.get(capture.key)! };
  };
  const material: DayMaterial = {
    ...day.material,
    moments: await Promise.all(day.material.moments.map(async (moment) => ({ ...moment, captures: await Promise.all(moment.captures.map(local)) }))),
    previousEpisodes: await Promise.all(day.material.previousEpisodes.map(async (episode) =>
      (episode.cover === undefined ? episode : { ...episode, cover: await local(episode.cover) }))),
  };
  return produceEpisode(material, { region: request.region, modelId: plan.modelId ?? "", outDir: join(request.dir, "render"), plan });
}
