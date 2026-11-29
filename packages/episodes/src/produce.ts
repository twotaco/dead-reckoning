import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { writeEpisodePlan, type WriterConfig } from "./plan.js";
import { mediaSeconds, renderEpisode, type RenderedEpisode } from "./render.js";
import { shotSeconds } from "./timing.js";
import type { DayMaterial, EpisodePlan, StoredEpisodePlan } from "./types.js";
import { MAX_EPISODE_SECONDS, MIN_EPISODE_SECONDS } from "./validate.js";
import { mateVoice, synthesizeLine, type VoiceClient } from "./voice.js";

export type ProduceOptions = Readonly<{
  region: string;
  /** The Episode_Writer's model. */
  modelId: string;
  outDir: string;
  planClient?: WriterConfig["client"];
  voiceClient?: VoiceClient;
  /** Render this plan instead of writing one, e.g. to render a plan made earlier. */
  plan?: EpisodePlan;
  ffprobe?: string;
}>;

export type ProducedEpisode = RenderedEpisode & Readonly<{ plan: StoredEpisodePlan; planPath: string; postPath: string }>;

/**
 * The plan as `app.episode.plan` and plan.json keep it (Requirements 3.8, 6.3, 6.5): the Day_Story, the Open_Questions,
 * each shot with the stored id of its capture and of each source beside their keys, what was left out, and the model.
 */
export function storedPlan(plan: EpisodePlan, material: DayMaterial, modelId: string): StoredEpisodePlan {
  const stored = new Map<string, string>();
  for (const moment of material.moments) {
    for (const item of [...moment.captures, ...moment.thoughts, ...moment.lines, ...moment.actions]) stored.set(item.key, item.storedId);
  }
  for (const item of [...material.facts, ...material.beliefs, ...material.memories]) stored.set(item.key, item.storedId);
  for (const episode of material.previousEpisodes) if (episode.cover !== undefined) stored.set(episode.cover.key, episode.cover.storedId);
  return {
    ...plan,
    shots: plan.shots.map((shot) => ({
      ...shot,
      captureId: shot.captureKey === "" ? null : stored.get(shot.captureKey) ?? null,
      sourceIds: shot.sources.flatMap((key) => { const id = stored.get(key); return id === undefined ? [] : [id]; }),
    })),
    leftOut: material.leftOut,
    modelId,
  };
}

/** Day_Material in; the plan, voices, the finished MP4 and its post text out. */
export async function produceEpisode(material: DayMaterial, options: ProduceOptions): Promise<ProducedEpisode> {
  await mkdir(options.outDir, { recursive: true });
  const workDir = join(options.outDir, "work");
  await mkdir(workDir, { recursive: true });

  const plan = options.plan ?? await writeEpisodePlan(material, {
    region: options.region,
    modelId: options.modelId,
    ...(options.planClient ? { client: options.planClient } : {}),
  });
  const kept = storedPlan(plan, material, options.modelId);
  const planPath = join(options.outDir, "plan.json");
  await writeFile(planPath, `${JSON.stringify(kept, null, 2)}\n`);

  // A Mate's line and Thought are said in its own voice; a member's words are never voiced.
  const voices = new Map<number, string>();
  await Promise.all(plan.shots.map(async (shot, index) => {
    if ((shot.kind !== "said" && shot.kind !== "thought") || !shot.line.trim()) return;
    const voice = mateVoice(material, shot.speaker);
    if (voice === undefined) return;
    const path = join(workDir, `voice-${String(index).padStart(2, "0")}.mp3`);
    await synthesizeLine(shot.line, voice, path, {
      region: options.region,
      ...(options.voiceClient ? { client: options.voiceClient } : {}),
    });
    voices.set(index, path);
  }));

  // The real length, once voiced, by the same timing the render uses; outside 20 to 60 seconds nothing is rendered or trimmed.
  let total = 0;
  for (const [index, shot] of plan.shots.entries()) {
    const voice = voices.get(index);
    total += voice === undefined ? shotSeconds({ ...shot, kind: shot.kind === "member_text" ? "member_text" : "none" })
      : shotSeconds(shot, await mediaSeconds(options.ffprobe ?? "ffprobe", voice));
  }
  if (total < MIN_EPISODE_SECONDS || total > MAX_EPISODE_SECONDS) {
    throw new Error(`Voiced, the episode would last ${total.toFixed(1)}s; it is kept between ${MIN_EPISODE_SECONDS} and ${MAX_EPISODE_SECONDS}s, so it was not rendered.`);
  }

  const slug = `day-${String(material.world.dayNumber).padStart(3, "0")}`;
  const rendered = await renderEpisode(plan, material, {
    workDir,
    outPath: join(options.outDir, `${slug}.mp4`),
    voices,
  });

  const postPath = join(options.outDir, "post.txt");
  await writeFile(postPath, `${plan.postCaption}\n\n${plan.hashtags.map((tag) => (tag.startsWith("#") ? tag : `#${tag}`)).join(" ")}\n`);
  return { ...rendered, plan: kept, planPath, postPath };
}
