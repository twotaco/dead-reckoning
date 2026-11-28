import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import type { Capture, DayMaterial, EpisodePlan, Shot } from "./types.js";
import { shotSeconds } from "./timing.js";
import { dayKeys } from "./validate.js";

const run = promisify(execFile);

export const WIDTH = 1080;
export const HEIGHT = 1920;
const FPS = 30;
const MEDIA_TOP = 230;
const MEDIA_HEIGHT = 1000;
const ACCENT = "0xF28C28"; // pumpkin
const BACKGROUND = "0x0D0F12";
export { memberTextSeconds, PAUSE_AFTER_LINE, shotSeconds, SPEECH_WORDS_PER_SECOND } from "./timing.js";

/** A Thought's label and caption: grey, on a box at half the opacity of a said line's. */
const THOUGHT_GREY = "0xB8BEC6";
const CAPTION_BOX = "black@0.55";
const THOUGHT_BOX = "black@0.28";
const LABEL_BOX = "black@0.7";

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



/** The name a shot's speaker shows under, as the World names it: a Mate of the Crew or a member. */
export function speakerName(material: DayMaterial, speaker: string): string | undefined {
  return material.crew.find((mate) => mate.key === speaker)?.name ?? material.members.find((member) => member.key === speaker)?.name;
}

/**
 * Renders each shot to a segment, then joins them into one MP4. A said line shows its Mate's name; a Thought shows
 * "NAME · THINKING" in grey over a lighter box, in its Mate's own voice; a member's words show under their name, in white,
 * with no voice. The World's name is the series on the title and end cards.
 */
export async function renderEpisode(
  plan: EpisodePlan,
  material: DayMaterial,
  options: RenderOptions,
): Promise<RenderedEpisode> {
  const ffmpeg = options.ffmpeg ?? "ffmpeg";
  const ffprobe = options.ffprobe ?? "ffprobe";
  const fonts = options.fontsDir ?? DEFAULT_FONTS;
  const fontCard = join(fonts, "SpecialElite-Regular.ttf");
  const fontCaption = join(fonts, "Anton-Regular.ttf");
  await mkdir(options.workDir, { recursive: true });
  const keys = dayKeys(material);
  const captureOf = (key: string): Capture | undefined => { const item = keys.get(key); return item?.kind === "capture" ? item.capture : undefined; };
  // The title strip shows the day's conditions, not detector scores.
  const readings = material.moments.flatMap((moment) => moment.captures).filter((capture) => capture.kind === "reading"
    && /temp|humid|weather|rain|wind/iu.test(capture.reading?.label ?? ""));

  const segments: string[] = [];
  let total = 0;
  for (const [index, shot] of plan.shots.entries()) {
    const voice = options.voices.get(index);
    const seconds = voice ? shotSeconds(shot, await mediaSeconds(ffprobe, voice)) : shotSeconds({ ...shot, kind: shot.kind === "member_text" ? "member_text" : "none" });
    const item = shot.captureKey === "" ? undefined : captureOf(shot.captureKey);
    const text = (name: string, value: string) => writeText(options.workDir, `${index}-${name}.txt`, value);

    const layers: string[] = [];
    const inputs: string[] = [];
    let base: string;
    if (item?.kind === "still" || item?.kind === "clip") {
      const graph = await mediaGraph(item, seconds, inputs);
      layers.push(graph);
      base = "[framed]";
      const stamp = await text("stamp", stampText(shot, item, material));
      layers.push(`${base}${drawText(stamp, fontCard, 40, "white", "60", "150", CAPTION_BOX)}[stamped]`);
      base = "[stamped]";
    } else {
      inputs.push("-f", "lavfi", "-t", String(seconds), "-i", `color=c=${BACKGROUND}:s=${WIDTH}x${HEIGHT}:r=${FPS}`);
      layers.push(`[0:v]null[card0]`);
      base = "[card0]";
      const cards = shot.part === "title"
        ? await titleCard(material, readings, text, fontCard, fontCaption)
        : shot.part === "end_card"
          ? await endCard(material, text, fontCard)
          : item?.kind === "reading"
            ? await readingCard(item, text, fontCard, fontCaption)
            : [];
      cards.forEach((filter, layer) => {
        layers.push(`${base}${filter}[card${layer + 1}]`);
        base = `[card${layer + 1}]`;
      });
    }

    if (shot.kind !== "none" && shot.line.trim()) {
      const named = (speakerName(material, shot.speaker) ?? shot.speaker).toUpperCase();
      const thought = shot.kind === "thought";
      const label = await text("speaker", thought ? `${named} · THINKING` : named);
      const layout = captionLayout(shot.line);
      const caption = await text("caption", layout.text);
      const color = thought ? THOUGHT_GREY : shot.kind === "member_text" ? "white" : ACCENT;
      // The speaker's name, large and on a dark backing so it reads over any picture, sits just above its caption; the
      // whole block ends above the safe line and grows upward.
      layers.push(`${base}${drawText(label, fontCard, LABEL_SIZE, color, "(w-text_w)/2", String(layout.labelY), LABEL_BOX)}[named]`);
      layers.push(`[named]${drawText(caption, fontCaption, layout.size, "white", "(w-text_w)/2", layout.captionYExpression, thought ? THOUGHT_BOX : CAPTION_BOX, "C")}[captioned]`);
      base = "[captioned]";
    }
    layers.push(`${base}format=yuv420p[v]`);

    const audioInput = inputs.filter((value) => value === "-i").length;
    if (voice) {
      inputs.push("-i", voice);
      layers.push(`[${audioInput}:a]aresample=48000,aformat=channel_layouts=stereo,apad,atrim=0:${seconds}[a]`);
    } else if (shot.part === "title") {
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
async function mediaGraph(item: Capture, seconds: number, inputs: string[]): Promise<string> {
  if (!item.mediaPath) throw new Error(`Capture ${item.key} has no media file.`);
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
  material: DayMaterial,
  readings: readonly Capture[],
  text: TextWriter,
  fontCard: string,
  fontCaption: string,
): Promise<string[]> {
  const strip = readings.slice(0, 3)
    .map((item) => `${item.reading?.value ?? ""}${item.reading?.unit ?? ""}`.trim())
    .filter(Boolean).join("  ·  ");
  const filters = [
    drawText(await text("series", material.world.name.toUpperCase()), fontCard, 76, "white", "(w-text_w)/2", "640"),
    drawText(await text("day", `DAY ${material.world.dayNumber}`), fontCaption, 230, ACCENT, "(w-text_w)/2", "760"),
    drawText(await text("date", material.world.localDate), fontCard, 40, THOUGHT_GREY, "(w-text_w)/2", "1060"),
  ];
  if (strip) filters.push(drawText(await text("strip", strip), fontCard, 48, "white", "(w-text_w)/2", "1140"));
  return filters;
}

async function endCard(material: DayMaterial, text: TextWriter, fontCard: string): Promise<string[]> {
  return [
    drawText(await text("brand", "animates.world"), fontCard, 84, ACCENT, "(w-text_w)/2", "860"),
    drawText(await text("show", `${material.world.name} · a continuing story`), fontCard, 40, THOUGHT_GREY, "(w-text_w)/2", "980"),
  ];
}

async function readingCard(item: Capture, text: TextWriter, fontCard: string, fontCaption: string): Promise<string[]> {
  const reading = item.reading;
  return [
    drawText(await text("label", (reading?.label ?? item.text).toUpperCase()), fontCard, 56, THOUGHT_GREY, "(w-text_w)/2", "520"),
    drawText(await text("value", `${reading?.value ?? ""}${reading?.unit ?? ""}`), fontCaption, 240, ACCENT, "(w-text_w)/2", "640"),
    drawText(await text("source", `${item.source.toUpperCase()} · ${item.localTime}`), fontCard, 40, "white", "(w-text_w)/2", "960"),
  ];
}

function stampText(shot: Shot, item: Capture, material: DayMaterial): string {
  const earlier = material.previousEpisodes.find((episode) => episode.cover?.key === item.key);
  const stamp = `${item.source.toUpperCase()} · ${item.localTime}`;
  return shot.part === "previously" && earlier ? `PREVIOUSLY · DAY ${earlier.dayNumber}\n${stamp}` : stamp;
}

function drawText(
  textFile: string,
  font: string,
  size: number,
  color: string,
  x: string,
  y: string,
  box: string | false = false,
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
  if (box) options.push("box=1", `boxcolor=${box}`, `boxborderw=${Math.round(size * 0.35)}`);
  return `drawtext=${options.join(":")}`;
}

/** The line the speaker's name and caption end above: the bottom fifth of the frame stays clear (the platforms' own controls). */
export const SAFE_BOTTOM = Math.round(HEIGHT * 0.8);
const LABEL_SIZE = 60;
const CAPTION_SIZES = [72, 64, 56, 50] as const;
const CAPTION_CHARS_AT_72 = 22;
const CAPTION_MAX_LINES = 4;
const GAP = 18;
/** The height drawtext gives one line of the caption font (its ascent and descent), as a share of the font size: measured for Anton. */
const CAPTION_LINE_HEIGHT = 1.36;

/**
 * Where a caption and its speaker's name go: the caption at the largest size that fits in four lines (72, then 64, 56,
 * down to 50, which stays readable), wrapped to the frame, its box's bottom on SAFE_BOTTOM, and the name's box just above.
 * Heights follow drawtext: each line is CAPTION_LINE_HEIGHT of the font size, with line_spacing (0.18 of it) between lines
 * and a box border (0.35 of it) all round. The render anchors the caption by drawtext's own text_h (`captionYExpression`), so
 * its bottom is on the line whatever the font measures; the estimate places the name just above.
 */
export function captionLayout(line: string): Readonly<{
  size: number; text: string; lines: number; captionY: number; captionYExpression: string; labelY: number; top: number; bottom: number;
}> {
  const at = (size: number) => wrap(line, Math.round((CAPTION_CHARS_AT_72 * 72) / size));
  const size = CAPTION_SIZES.find((candidate) => at(candidate).split("\n").length <= CAPTION_MAX_LINES) ?? CAPTION_SIZES.at(-1)!;
  const text = at(size);
  const lines = text.split("\n").length;
  const border = Math.round(size * 0.35);
  const height = lines * Math.round(size * CAPTION_LINE_HEIGHT) + (lines - 1) * Math.round(size * 0.18);
  const captionY = SAFE_BOTTOM - border - height;
  const captionYExpression = `${SAFE_BOTTOM - border}-text_h`;
  const labelBorder = Math.round(LABEL_SIZE * 0.35);
  const labelY = captionY - border - GAP - labelBorder - LABEL_SIZE;
  return { size, text, lines, captionY, captionYExpression, labelY, top: labelY - labelBorder, bottom: captionY + height + border };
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

/** A media file's length in seconds, by ffprobe. */
export async function mediaSeconds(ffprobe: string, path: string): Promise<number> {
  const { stdout } = await run(ffprobe, ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path]);
  return Number.parseFloat(stdout.trim());
}

function escapePath(path: string): string {
  return path.replaceAll("\\", "\\\\").replaceAll(":", "\\:").replaceAll("'", "\\'");
}

const round = (value: number) => Math.round(value * 100) / 100;
