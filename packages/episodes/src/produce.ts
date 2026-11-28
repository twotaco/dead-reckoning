import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { generateEpisodePlan, type PlanModelConfig } from "./legacy-plan.js";
import { renderEpisode, type RenderedEpisode } from "./render.js";
import type { EpisodeMaterial, EpisodePlan } from "./legacy-types.js";
import { synthesizeLine, type VoiceClient } from "./voice.js";

export type ProduceOptions = Readonly<{
  region: string;
  modelId: string;
  outDir: string;
  planClient?: PlanModelConfig["client"];
  voiceClient?: VoiceClient;
  /** Reuse a plan instead of generating one, e.g. to re-render. */
  plan?: EpisodePlan;
}>;

export type ProducedEpisode = RenderedEpisode & Readonly<{ plan: EpisodePlan; planPath: string; postPath: string }>;

/** Material in, finished MP4 plus its plan and post text out. */
export async function produceEpisode(material: EpisodeMaterial, options: ProduceOptions): Promise<ProducedEpisode> {
  await mkdir(options.outDir, { recursive: true });
  const workDir = join(options.outDir, "work");
  await mkdir(workDir, { recursive: true });

  const plan = options.plan ?? await generateEpisodePlan(material, {
    region: options.region,
    modelId: options.modelId,
    ...(options.planClient ? { client: options.planClient } : {}),
  });
  const planPath = join(options.outDir, "plan.json");
  await writeFile(planPath, `${JSON.stringify(plan, null, 2)}\n`);

  const voices = new Map<number, string>();
  await Promise.all(plan.shots.map(async (shot, index) => {
    if (shot.speaker === "none" || !shot.line.trim()) return;
    const path = join(workDir, `voice-${String(index).padStart(2, "0")}.mp3`);
    await synthesizeLine(shot.line, shot.speaker, path, {
      region: options.region,
      ...(options.voiceClient ? { client: options.voiceClient } : {}),
    });
    voices.set(index, path);
  }));

  const slug = `day-${String(material.dayNumber).padStart(3, "0")}`;
  const rendered = await renderEpisode(plan, material, {
    workDir,
    outPath: join(options.outDir, `${slug}.mp4`),
    voices,
  });

  const postPath = join(options.outDir, "post.txt");
  await writeFile(postPath, `${plan.postCaption}\n\n${plan.hashtags.map((tag) => (tag.startsWith("#") ? tag : `#${tag}`)).join(" ")}\n`);
  return { ...rendered, plan, planPath, postPath };
}
