import { ECSClient, RunTaskCommand } from "@aws-sdk/client-ecs";
import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import type { EpisodeRecord } from "@dead-reckoning/postgres";

import type { PostView } from "./social-posts.js";

/** What the browser sees of an episode. Storage keys never leave the server. */
export type EpisodeView = Readonly<{
  id: string;
  localDate: string;
  dayNumber: number | null;
  status: EpisodeRecord["status"];
  title: string | null;
  summary: string | null;
  postText: string | null;
  seconds: number | null;
  statusReason: string | null;
  hasVideo: boolean;
  updatedAt: string;
  /** For reviewers: why the episode tells what it tells, and what it leaves open; null for an episode made before them. */
  story: EpisodeRecord["story"];
  /** The posts made for this episode, for members only; absent when there are none, and never in the public view. */
  posts?: readonly PostView[];
}>;

export function projectEpisode(record: EpisodeRecord): EpisodeView {
  return {
    id: record.id,
    localDate: record.localDate,
    dayNumber: record.dayNumber,
    status: record.status,
    title: record.title,
    summary: record.summary,
    postText: record.postText,
    seconds: record.seconds,
    statusReason: record.statusReason,
    hasVideo: record.videoKey !== null,
    updatedAt: record.updatedAt,
    story: record.story,
  };
}

/** Short-lived links to episode videos in the private bucket. */
export interface EpisodeMedia {
  videoUrl(videoKey: string, download: boolean): Promise<string>;
  /** With `contentType`, the link serves the object as that type (a clip as `video/mp4`). */
  signedLink(objectKey: string, seconds: number, contentType?: string): Promise<string>;
}

/** Starts the episode render task for one world and date. */
export interface EpisodeLauncher {
  start(request: Readonly<{ organizationId: string; environmentId: string; localDate?: string }>): Promise<void>;
}

export const VIDEO_LINK_SECONDS = 300;

export class S3EpisodeMedia implements EpisodeMedia {
  constructor(private readonly s3: S3Client, private readonly bucket: string) {}

  async videoUrl(videoKey: string, download: boolean): Promise<string> {
    return getSignedUrl(this.s3, new GetObjectCommand({
      Bucket: this.bucket,
      Key: videoKey,
      ...(download ? { ResponseContentDisposition: "attachment; filename=\"episode.mp4\"" } : {}),
    }), { expiresIn: VIDEO_LINK_SECONDS });
  }

  /** A link that stays valid for `seconds`, for a Platform to fetch the video. Signed just before it is handed over, never stored. */
  async signedLink(videoKey: string, seconds: number, contentType?: string): Promise<string> {
    return getSignedUrl(this.s3, new GetObjectCommand({
      Bucket: this.bucket, Key: videoKey, ...(contentType === undefined ? {} : { ResponseContentType: contentType }),
    }), { expiresIn: seconds });
  }
}

export type EcsLauncherConfig = Readonly<{
  cluster: string;
  taskDefinition: string;
  subnets: readonly string[];
  securityGroups: readonly string[];
}>;

/** Runs the same image's episode command as a one-off Fargate task. */
export class EcsEpisodeLauncher implements EpisodeLauncher {
  constructor(private readonly ecs: ECSClient, private readonly config: EcsLauncherConfig) {}

  async start(request: Readonly<{ organizationId: string; environmentId: string; localDate?: string }>): Promise<void> {
    const command = [
      "node", "packages/episodes/dist/cli/daily.js",
      "--organization", request.organizationId,
      "--environment", request.environmentId,
      ...(request.localDate ? ["--date", request.localDate] : []),
    ];
    const result = await this.ecs.send(new RunTaskCommand({
      cluster: this.config.cluster,
      taskDefinition: this.config.taskDefinition,
      launchType: "FARGATE",
      count: 1,
      networkConfiguration: {
        awsvpcConfiguration: {
          subnets: [...this.config.subnets],
          securityGroups: [...this.config.securityGroups],
          assignPublicIp: "ENABLED",
        },
      },
      overrides: { containerOverrides: [{ name: "episodes", command }] },
    }));
    if ((result.failures?.length ?? 0) > 0 || (result.tasks?.length ?? 0) === 0) {
      throw new Error("The episode task could not be started.");
    }
  }
}

export function episodeServicesFromEnvironment(env: NodeJS.ProcessEnv): Readonly<{
  media: EpisodeMedia;
  launcher?: EpisodeLauncher;
}> | undefined {
  const bucket = env.EVIDENCE_BUCKET;
  const region = env.AWS_REGION ?? "us-east-1";
  if (!bucket) return undefined;
  const media = new S3EpisodeMedia(new S3Client({ region }), bucket);
  const taskDefinition = env.ANIMATES_EPISODE_TASK_DEFINITION;
  const subnets = env.ANIMATES_EPISODE_SUBNETS?.split(",").filter(Boolean) ?? [];
  const securityGroups = env.ANIMATES_EPISODE_SECURITY_GROUPS?.split(",").filter(Boolean) ?? [];
  if (!taskDefinition || subnets.length === 0 || securityGroups.length === 0) return { media };
  return {
    media,
    launcher: new EcsEpisodeLauncher(new ECSClient({ region }), {
      cluster: env.ANIMATES_CLUSTER ?? "animates",
      taskDefinition,
      subnets,
      securityGroups,
    }),
  };
}

/** Local date YYYY-MM-DD, or undefined for "yesterday". */
export function episodeDate(value: unknown): string | undefined {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/u.test(value) ? value : undefined;
}
