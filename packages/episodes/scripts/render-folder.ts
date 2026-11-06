// Renders a Daily Episode from a folder holding material.json and its media.
// Media paths in material.json are relative to the folder.
// Usage: AWS_REGION=us-east-1 BEDROCK_MODEL_ID=global.moonshotai.kimi-k3 \
//   npx tsx packages/episodes/scripts/render-folder.ts <folder> [--reuse-plan]
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";

import { produceEpisode, type EpisodeMaterial, type EpisodePlan, type MaterialItem } from "../src/index.js";

const folder = resolve(process.argv[2] ?? ".");
const reusePlan = process.argv.includes("--reuse-plan");
const raw = JSON.parse(await readFile(join(folder, "material.json"), "utf8")) as EpisodeMaterial;
const absolute = (item: MaterialItem): MaterialItem => (item.mediaPath && !isAbsolute(item.mediaPath)
  ? { ...item, mediaPath: join(folder, item.mediaPath) }
  : item);
const material: EpisodeMaterial = {
  ...raw,
  items: raw.items.map(absolute),
  previousEpisodes: raw.previousEpisodes.map((episode) => (episode.coverItem
    ? { ...episode, coverItem: absolute(episode.coverItem) }
    : episode)),
};

const outDir = join(folder, "episode");
const planPath = join(outDir, "plan.json");
const plan = reusePlan && existsSync(planPath)
  ? JSON.parse(await readFile(planPath, "utf8")) as EpisodePlan
  : undefined;

const started = Date.now();
const episode = await produceEpisode(material, {
  region: process.env.AWS_REGION ?? "us-east-1",
  modelId: process.env.BEDROCK_MODEL_ID ?? "global.moonshotai.kimi-k3",
  outDir,
  ...(plan ? { plan } : {}),
});
console.log(`Rendered "${episode.plan.title}": ${episode.seconds}s, ${episode.shots} shots, in ${((Date.now() - started) / 1000).toFixed(0)}s`);
console.log(episode.path);
for (const shot of episode.plan.shots) {
  console.log(`  ${shot.beat.padEnd(12)} ${(shot.materialId ?? "-").padEnd(9)} ${shot.speaker === "none" ? "" : `${shot.speaker}: ${shot.line}`}`);
}
