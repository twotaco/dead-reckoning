// Live check of the world skin designer on Bedrock: designs a skin and paints its background.
// Usage: npx tsx packages/application/scripts/live-theme-check.ts "<request>" [out.jpg]
// With out.jpg, the matched skin is written next to it as out.json.
import { writeFileSync } from "node:fs";

import { contrastRatio, generateBackdropImage, generateWorldTheme, matchPaletteToImage } from "../src/world-theme.js";

const prompt = process.argv[2] ?? "A cozy cabin at night, lantern light on old wood";
const started = Date.now();
const design = await generateWorldTheme(
  { prompt, worldName: "Yamanakako cottage", worldDescription: "A cottage near Lake Yamanaka with a sunroom and a deck." },
  { region: process.env.AWS_REGION ?? "us-east-1", modelId: process.env.THEME_MODEL_ID ?? "qwen.qwen3-next-80b-a3b" },
);
console.log(`design ${((Date.now() - started) / 1000).toFixed(1)}s`, JSON.stringify(design, null, 1));
console.log("text/background contrast", contrastRatio(design.theme.colors.text, design.theme.colors.background).toFixed(2));
const image = await generateBackdropImage(design.imagePrompt, {
  region: process.env.SKIN_IMAGE_REGION ?? "us-west-2",
  modelId: process.env.SKIN_IMAGE_MODEL_ID ?? "stability.sd3-5-large-v1:0",
});
const theme = await matchPaletteToImage(design.theme, image, {
  region: process.env.AWS_REGION ?? "us-east-1",
  modelId: process.env.SKIN_PALETTE_MODEL_ID ?? "qwen.qwen3-vl-235b-a22b",
});
console.log(`total ${((Date.now() - started) / 1000).toFixed(1)}s, image ${image.byteLength} bytes`, JSON.stringify(theme.colors));
if (process.argv[3]) {
  writeFileSync(process.argv[3], image);
  writeFileSync(process.argv[3].replace(/\.jpg$/u, ".json"), JSON.stringify(theme, null, 1));
}
