import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import type { EpisodeMaterial, EpisodePlan, MaterialItem, Shot } from "./legacy-types.js";
import { visualItems } from "./legacy-validate.js";

const run = promisify(execFile);

export const WIDTH = 1080;
export const HEIGHT = 1920;
const FPS = 30;
const PAUSE_AFTER_LINE = 0.45;
const MEDIA_TOP = 230;
const MEDIA_HEIGHT = 1000;
const ACCENT = "0xF28C28"; // pumpkin
const BACKGROUND = "0x0D0F12";

const DEFAULT_FONTS = fileURLToPath(new URL("../assets/fonts/", import.meta.url));

export type RenderOptions = Readonly<{
  workDir: string;
  outPath: string;
  /** Voice file for each shot index that has a line. */
  voices: ReadonlyMap<number, string>;
  fontsDir?: string;
  ffmpeg?: string;
  ffprobe?: string;
}>;

export type RenderedEpisode = Readonly<{ path: string; seconds: number; shots: number }>;

/** Renders each shot to a segment, then joins them into one MP4. */
export async function renderEpisode(
  plan: EpisodePlan,
  material: EpisodeMaterial,
  options: RenderOptions,
): Promise<RenderedEpisode> {
  const ffmpeg = options.ffmpeg ?? "ffmpeg";
  const ffprobe = options.ffprobe ?? "ffprobe";
  const fonts = options.fontsDir ?? DEFAULT_FONTS;
  const fontCard = join(fonts, "SpecialElite-Regular.ttf");
  const fontCaption = join(fonts, "Anton-Regular.ttf");
  await mkdir(options.workDir, { recursive: true });
  const visuals = visualItems(material);
  // The title strip shows the day's conditions, not detector scores.
  const readings = material.items.filter((item) => item.kind === "reading"
    && /temp|humid|weather|rain|wind/i.test(item.reading?.label ?? ""));

  const segments: string[] = [];
  let total = 0;
  for (const [index, shot] of plan.shots.entries()) {
    const voice = options.voices.get(index);
    const voiceSeconds = voice ? await mediaSeconds(ffprobe, voice) : 0;
    const seconds = round(voice
      ? Math.max(voiceSeconds + PAUSE_AFTER_LINE, 1.5)
      : Math.min(Math.max(shot.seconds, 1.2), 4));
    const item = shot.materialId ? visuals.get(shot.materialId) : undefined;
    const text = (name: string, value: string) => writeText(options.workDir, `${index}-${name}.txt`, value);

    const layers: string[] = [];
    const inputs: string[] = [];
    let base: string;
    if (item?.kind === "still" || item?.kind === "clip") {
      const graph = await mediaGraph(item, seconds, inputs);
      layers.push(graph);
      base = "[framed]";
      const stamp = await text("stamp", stampText(shot, item, material));
      layers.push(`${base}${drawText(stamp, fontCard, 40, "white", "60", "150", true)}[stamped]`);
      base = "[stamped]";
    } else {
      inputs.push("-f", "lavfi", "-t", String(seconds), "-i", `color=c=${BACKGROUND}:s=${WIDTH}x${HEIGHT}:r=${FPS}`);
      layers.push(`[0:v]null[card0]`);
      base = "[card0]";
      const cards = shot.beat === "title"
        ? await titleCard(material, readings, text, fontCard, fontCaption)
        : shot.beat === "end_card"
          ? await endCard(material, text, fontCard)
          : item?.kind === "reading"
            ? await readingCard(item, text, fontCard, fontCaption)
            : [];
      cards.forEach((filter, layer) => {
        layers.push(`${base}${filter}[card${layer + 1}]`);
        base = `[card${layer + 1}]`;
      });
    }

    if (shot.speaker !== "none" && shot.line.trim()) {
      const name = await text("speaker", shot.speaker.toUpperCase());
      const caption = await text("caption", wrap(shot.line, 22));
      layers.push(`${base}${drawText(name, fontCard, 44, ACCENT, "(w-text_w)/2", "1290")}[named]`);
      layers.push(`[named]${drawText(caption, fontCaption, 72, "white", "(w-text_w)/2", "1360", true, "C")}[captioned]`);
      base = "[captioned]";
    }
    layers.push(`${base}format=yuv420p[v]`);

    const audioInput = inputs.filter((value) => value === "-i").length;
    if (voice) {
      inputs.push("-i", voice);
      layers.push(`[${audioInput}:a]aresample=48000,aformat=channel_layouts=stereo,apad,atrim=0:${seconds}[a]`);
    } else if (shot.beat === "title") {
      inputs.push("-f", "lavfi", "-i", `sine=frequency=55:duration=${seconds}:sample_rate=48000`);
      layers.push(`[${audioInput}:a]volume=0.5,afade=t=out:st=0.15:d=${round(seconds - 0.15)},aformat=channel_layouts=stereo[a]`);
    } else {
      inputs.push("-f", "lavfi", "-i", `anullsrc=r=48000:cl=stereo`);
      layers.push(`[${audioInput}:a]atrim=0:${seconds}[a]`);
    }

    const segment = join(options.workDir, `segment-${String(index).padStart(2, "0")}.mp4`);
    await run(ffmpeg, [
      "-y", "-hide_banner", "-loglevel", "error",
      ...inputs,
      "-filter_complex", layers.join(";"),
      "-map", "[v]", "-map", "[a]",
      "-t", String(seconds), "-r", String(FPS),
      "-c:v", "libx264", "-preset", "veryfast", "-crf", "20",
      "-c:a", "aac", "-b:a", "160k", "-ar", "48000", "-ac", "2",
      segment,
    ], { maxBuffer: 16 * 1024 * 1024 });
    segments.push(segment);
    total += seconds;
  }

  const list = join(options.workDir, "segments.txt");
  await writeFile(list, segments.map((path) => `file '${path.replaceAll("'", "'\\''")}'`).join("\n"));
  await run(ffmpeg, [
    "-y", "-hide_banner", "-loglevel", "error",
    "-f", "concat", "-safe", "0", "-i", list,
    "-c", "copy", "-movflags", "+faststart", options.outPath,
  ]);
  return { path: options.outPath, seconds: round(total), shots: segments.length };
}

/** Real still or clip, framed on a blurred copy of itself. Output label [framed]. */
async function mediaGraph(item: MaterialItem, seconds: number, inputs: string[]): Promise<string> {
  if (!item.mediaPath) throw new Error(`Material ${item.id} has no media file.`);
  // Fill a large frame above the captions; crop rather than letterbox.
  const fgHeight = MEDIA_HEIGHT;
  const y = MEDIA_TOP;
  const frames = Math.ceil(seconds * FPS);
  if (item.kind === "still") {
    inputs.push("-i", item.mediaPath, "-loop", "1", "-t", String(seconds), "-i", item.mediaPath);
    return [
      `[1:v]scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=increase,crop=${WIDTH}:${HEIGHT},boxblur=40:4,eq=brightness=-0.22,setsar=1,fps=${FPS}[bg]`,
      `[0:v]scale=${WIDTH * 2}:${fgHeight * 2}:force_original_aspect_ratio=increase,crop=${WIDTH * 2}:${fgHeight * 2},zoompan=z='1+0.06*on/${frames}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=${WIDTH}x${fgHeight}:fps=${FPS},setsar=1[fg]`,
      `[bg][fg]overlay=0:${y}:shortest=1[framed]`,
    ].join(";");
  }
  inputs.push("-t", String(seconds), "-i", item.mediaPath);
  return [
    `[0:v]fps=${FPS},tpad=stop_mode=clone:stop_duration=${seconds},split[c1][c2]`,
    `[c1]scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=increase,crop=${WIDTH}:${HEIGHT},boxblur=40:4,eq=brightness=-0.22,setsar=1[bg]`,
    `[c2]scale=${WIDTH}:${fgHeight}:force_original_aspect_ratio=increase,crop=${WIDTH}:${fgHeight},setsar=1[fg]`,
    `[bg][fg]overlay=0:${y}:shortest=1[framed]`,
  ].join(";");
}

type TextWriter = (name: string, value: string) => Promise<string>;

async function titleCard(
  material: EpisodeMaterial,
  readings: readonly MaterialItem[],
  text: TextWriter,
  fontCard: string,
  fontCaption: string,
): Promise<string[]> {
  const strip = readings.slice(0, 3)
    .map((item) => `${item.reading?.value ?? ""}${item.reading?.unit ?? ""}`.trim())
    .filter(Boolean).join("  ·  ");
  const filters = [
    drawText(await text("series", material.series.toUpperCase()), fontCard, 76, "white", "(w-text_w)/2", "640"),
    drawText(await text("day", `DAY ${material.dayNumber}`), fontCaption, 230, ACCENT, "(w-text_w)/2", "760"),
    drawText(await text("date", `${material.localDate}  ·  ${material.environmentName}`), fontCard, 40, "0xB8BEC6", "(w-text_w)/2", "1060"),
  ];
  if (strip) filters.push(drawText(await text("strip", strip), fontCard, 48, "white", "(w-text_w)/2", "1140"));
  return filters;
}

async function endCard(material: EpisodeMaterial, text: TextWriter, fontCard: string): Promise<string[]> {
  return [
    drawText(await text("brand", "animates.world"), fontCard, 84, ACCENT, "(w-text_w)/2", "860"),
    drawText(await text("show", `${material.series} · a continuing story`), fontCard, 40, "0xB8BEC6", "(w-text_w)/2", "980"),
  ];
}

async function readingCard(item: MaterialItem, text: TextWriter, fontCard: string, fontCaption: string): Promise<string[]> {
  const reading = item.reading;
  return [
    drawText(await text("label", (reading?.label ?? item.text).toUpperCase()), fontCard, 56, "0xB8BEC6", "(w-text_w)/2", "520"),
    drawText(await text("value", `${reading?.value ?? ""}${reading?.unit ?? ""}`), fontCaption, 240, ACCENT, "(w-text_w)/2", "640"),
    drawText(await text("source", `${item.source.toUpperCase()} · ${item.localTime}`), fontCard, 40, "white", "(w-text_w)/2", "960"),
  ];
}

function stampText(shot: Shot, item: MaterialItem, material: EpisodeMaterial): string {
  const earlier = material.previousEpisodes.find((episode) => episode.coverItem?.id === item.id);
  const stamp = `${item.source.toUpperCase()} · ${item.localTime}`;
  return shot.beat === "previously" && earlier ? `PREVIOUSLY · DAY ${earlier.dayNumber}\n${stamp}` : stamp;
}

function drawText(
  textFile: string,
  font: string,
  size: number,
  color: string,
  x: string,
  y: string,
  box = false,
  align?: "C",
): string {
  const options = [
    `fontfile='${escapePath(font)}'`,
    `textfile='${escapePath(textFile)}'`,
    `fontsize=${size}`,
    `fontcolor=${color}`,
    `x=${x}`,
    `y=${y}`,
    `line_spacing=${Math.round(size * 0.18)}`,
    // Literal text: "%" in readings must not start a drawtext expansion.
    "expansion=none",
  ];
  if (align) options.push(`text_align=${align}`);
  if (box) options.push("box=1", "boxcolor=black@0.55", `boxborderw=${Math.round(size * 0.35)}`);
  return `drawtext=${options.join(":")}`;
}

/** Greedy word wrap for captions. */
export function wrap(line: string, width: number): string {
  const lines: string[] = [];
  let current = "";
  for (const word of line.trim().split(/\s+/)) {
    if (current && `${current} ${word}`.length > width) {
      lines.push(current);
      current = word;
    } else {
      current = current ? `${current} ${word}` : word;
    }
  }
  if (current) lines.push(current);
  return lines.join("\n");
}

async function writeText(dir: string, name: string, value: string): Promise<string> {
  const path = join(dir, name);
  await writeFile(path, value);
  return path;
}

async function mediaSeconds(ffprobe: string, path: string): Promise<number> {
  const { stdout } = await run(ffprobe, ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path]);
  return Number.parseFloat(stdout.trim());
}

function escapePath(path: string): string {
  return path.replaceAll("\\", "\\\\").replaceAll(":", "\\:").replaceAll("'", "\\'");
}

const round = (value: number) => Math.round(value * 100) / 100;
