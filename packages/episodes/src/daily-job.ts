import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { GetObjectCommand, PutObjectCommand, type S3Client } from "@aws-sdk/client-s3";
import type { TenantRepositories, TenantTransactionRunner, VerifiedPrincipalContext } from "@dead-reckoning/postgres";

import { assembleDay } from "./assemble.js";
import { EpisodePlanError } from "./plan.js";
import { produceEpisode, type ProduceOptions, type ProducedEpisode } from "./produce.js";
import type { DayMaterial } from "./types.js";
import { draftPost } from "./social/caption.js";
import { PLATFORMS, PLATFORM_NAMES } from "./social/platforms.js";

export type DailyJobDependencies = Readonly<{
  runner: TenantTransactionRunner;
  /** The world's character agent, which produces its episodes. */
  resolveAgent(organizationId: string, environmentId: string): Promise<string>;
  s3: Pick<S3Client, "send">;
  bucket: string;
  region: string;
  modelId: string;
  now?: () => Date;
  produce?: (material: DayMaterial, options: ProduceOptions) => Promise<ProducedEpisode>;
}>;

export type DailyJobRequest = Readonly<{
  organizationId: string;
  environmentId: string;
  /** Local date YYYY-MM-DD; defaults to yesterday in the world's time zone. */
  localDate?: string;
}>;

export type DailyJobResult = Readonly<{
  episodeId: string;
  localDate: string;
  status: "draft" | "skipped" | "failed";
  reason?: string;
  title?: string;
  seconds?: number;
}>;

/**
 * Makes one world's Daily Episode: load the day, assemble its Day_Material, write the plan, voice and render it, store
 * the files privately in S3, and leave a draft for review. A day without enough to show is recorded as skipped; a plan the
 * Episode_Writer could not get right twice, or any other error, leaves a failed draft with the reasons (Requirement 7.2).
 * Nothing is posted anywhere. The World's name is the series.
 */
export async function runDailyEpisode(deps: DailyJobDependencies, request: DailyJobRequest): Promise<DailyJobResult> {
  const agentId = await deps.resolveAgent(request.organizationId, request.environmentId);
  const context: VerifiedPrincipalContext = {
    principalId: agentId,
    principalType: "background_agent",
    organizationId: request.organizationId,
    environmentIds: [request.environmentId],
    operation: "episode_write",
  };
  const run = <T>(work: (repositories: TenantRepositories) => Promise<T>) => deps.runner.run(context, work);

  const workspace = await run((repositories) => repositories.world.loadWorkspace(request.environmentId));
  if (workspace === null) throw new Error("The world is not available to its character agent.");
  const localDate = request.localDate ?? yesterdayIn(workspace.environment.timeZone, deps.now?.() ?? new Date());

  const episodeId = await run((repositories) => repositories.episodes.beginEpisode(request.environmentId, localDate));
  const workDir = await mkdtemp(join(tmpdir(), "animates-episode-"));
  try {
    const day = await run((repositories) => repositories.episodes.loadDay(request.environmentId, localDate));
    if (day === null) throw new Error("The day's records could not be read.");
    const mediaDir = join(workDir, "media");
    await mkdir(mediaDir, { recursive: true });
    const assembled = await assembleDay(day, {
      dayNumber: (day.previousEpisodes.at(-1)?.dayNumber ?? 0) + 1,
      fetchMedia: async (media) => {
        const extension = media.mimeType === "video/mp4" ? "mp4" : media.mimeType === "image/png" ? "png" : "jpg";
        const path = join(mediaDir, `${media.id}.${extension}`);
        const object = await deps.s3.send(new GetObjectCommand({ Bucket: deps.bucket, Key: media.objectKey }));
        const bytes = await object.Body?.transformToByteArray();
        if (!bytes) throw new Error(`Media ${media.id} is missing from storage.`);
        await writeFile(path, bytes);
        return path;
      },
    });
    if (assembled.kind === "insufficient") {
      await run((repositories) => repositories.episodes.endEpisode(request.environmentId, episodeId, "skipped", assembled.reason));
      return { episodeId, localDate, status: "skipped", reason: assembled.reason };
    }

    const produced = await (deps.produce ?? produceEpisode)(assembled.material, {
      region: deps.region,
      modelId: deps.modelId,
      outDir: join(workDir, "out"),
    });
    const prefix = `org/${request.organizationId}/env/${request.environmentId}/episodes/${localDate}/${episodeId}`;
    const videoKey = `${prefix}/episode.mp4`;
    await deps.s3.send(new PutObjectCommand({
      Bucket: deps.bucket, Key: videoKey, Body: await readFile(produced.path), ContentType: "video/mp4",
    }));
    await deps.s3.send(new PutObjectCommand({
      Bucket: deps.bucket, Key: `${prefix}/plan.json`, Body: JSON.stringify(produced.plan, null, 2), ContentType: "application/json",
    }));
    const postText = await readFile(produced.postPath, "utf8");
    const saved = await run((repositories) => repositories.episodes.finishEpisode(request.environmentId, episodeId, {
      title: produced.plan.title,
      summary: produced.plan.summary,
      postText,
      plan: produced.plan,
      videoKey,
      seconds: produced.seconds,
      // One draft for each Platform, every time and without reading the World's accounts: the database makes a post only for an account that exists.
      drafts: Object.fromEntries(PLATFORM_NAMES.map((name) => [name, draftPost(postText, PLATFORMS[name])])),
    }));
    return { episodeId, localDate, status: "draft", title: saved.title ?? produced.plan.title, seconds: produced.seconds };
  } catch (error) {
    // A plan that failed its checks twice ends the episode failed, with every problem found as the reason.
    const reason = error instanceof EpisodePlanError && error.problems.length > 0
      ? `${error.message.split(":")[0]}: ${error.problems.join(" ")}`
      : error instanceof Error ? error.message : String(error);
    await run((repositories) => repositories.episodes.endEpisode(request.environmentId, episodeId, "failed", reason))
      .catch(() => undefined);
    return { episodeId, localDate, status: "failed", reason };
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

/** The local date before `now` in the given time zone, as YYYY-MM-DD. */
export function yesterdayIn(timeZone: string, now: Date): string {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  const date = new Date(`${today}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}
