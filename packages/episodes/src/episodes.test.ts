import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { SynthesizeSpeechCommand } from "@aws-sdk/client-polly";
import { describe, expect, it } from "vitest";

import { fixtureMaterial, fixturePlan } from "./day.fixture.js";
import { produceEpisode, storedPlan } from "./produce.js";
import { captionLayout, memberTextSeconds, SAFE_BOTTOM, speakerName, wrap } from "./render.js";
import { runRenderOnly } from "./render-only.js";
import type { DayMaterial } from "./types.js";
import { mateVoice } from "./voice.js";

const hasFfmpeg = (() => {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

describe("voices (Requirements 5.1 to 5.4)", () => {
  it("speaks each Mate in the voice its setting names, the default when it has none or the voice lacks the engine, and never a member", () => {
    const material = fixtureMaterial();
    expect(mateVoice(material, "m1")).toBe("Amy");
    expect(mateVoice(material, "m2")).toBe("Matthew");
    const unset: DayMaterial = { ...material, crew: material.crew.map((mate) => ({ ...mate, voice: mate.key === "m1" ? "Nobody" : "" })) };
    expect(mateVoice(unset, "m1")).toBe("Matthew");
    expect(mateVoice(unset, "m2")).toBe("Matthew");
    expect(mateVoice(material, "y1")).toBeUndefined();
  });

  it("shows each speaker's name as the World names it, and a member's words for as long as they take to read", () => {
    const material = fixtureMaterial();
    expect(speakerName(material, "m2")).toBe("Wanderer");
    expect(speakerName(material, "y1")).toBe("Sam");
    expect(memberTextSeconds("Follow it!")).toBe(2);
    expect(memberTextSeconds("one two three four five six seven eight nine")).toBe(4.2);
    expect(memberTextSeconds("word ".repeat(30))).toBe(5);
  });
});

describe("the stored plan (Requirements 3.8, 6.5)", () => {
  it("keeps the stored id of every capture and source beside its key, with the Day_Story, what was left out and the model", () => {
    const material = fixtureMaterial();
    const stored = storedPlan(fixturePlan(), material, "test-model");
    expect(stored.shots[0]).toMatchObject({ captureKey: "c1", captureId: "stored-c1", sources: ["l1"], sourceIds: ["line-1"] });
    expect(stored.shots[1]).toMatchObject({ captureKey: "", captureId: null, sourceIds: [] });
    expect(stored.shots[2]).toMatchObject({ captureKey: "c9", captureId: "stored-c9", sourceIds: ["memory-1"] });
    expect(stored).toMatchObject({ story: fixturePlan().story, openQuestions: fixturePlan().openQuestions, leftOut: null, modelId: "test-model" });
  });
});

describe("no World is named in the episode code (Requirement 2.2)", () => {
  it("names no World, Mate, device or premise of any workspace outside tests and fixtures", () => {
    const platform = new Set(["Mate", "Mates", "Director", "World", "Worlds", "Channel", "Scenario", "Body", "Animates"]);
    const named = new Set(readdirSync("workspaces").filter((file) => file.endsWith(".json")).flatMap((file) => {
      const world = JSON.parse(readFileSync(join("workspaces", file), "utf8")) as {
        name: string; description?: string; director?: { scenario?: string }; mates?: { name: string }[]; devices?: { alias?: string; name?: string }[];
      };
      const prose = `${world.description ?? ""} ${world.director?.scenario ?? ""}`;
      return [world.name, ...(world.mates ?? []).map((mate) => mate.name),
        ...(world.devices ?? []).flatMap((device) => [device.alias, device.name].filter((value): value is string => typeof value === "string")),
        ...[...prose.matchAll(/(?<![.!?:\n]\s)(?<!^)\b([A-Z][a-z]{3,})\b/gu)].map((match) => match[1]!)].filter((word) => !platform.has(word));
    }));
    const sources = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory()
      ? sources(join(dir, entry.name))
      : entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") && !entry.name.endsWith(".fixture.ts") ? [join(dir, entry.name)] : []));
    const files = sources("packages/episodes/src");
    expect(files.length).toBeGreaterThan(5);
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      for (const name of named) expect(text, `${file} names ${name}`).not.toContain(name);
    }
  });
});

describe("the caption's safe area", () => {
  it("ends every name and caption above the bottom fifth, stepping the font down for a long line", () => {
    const short = captionLayout("A deer, right by the gate.");
    expect(short.size).toBe(72);
    expect(short.bottom).toBeLessThanOrEqual(SAFE_BOTTOM);
    const long = captionLayout("one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty twentyone twentytwo twentythree twentyfour");
    expect(long.size).toBeLessThan(72);
    expect(long.size).toBeGreaterThanOrEqual(50);
    expect(long.bottom).toBeLessThanOrEqual(SAFE_BOTTOM);
    expect(SAFE_BOTTOM).toBe(1536);
    // The name sits above its caption, and the block grows upward from the same line.
    expect(long.labelY).toBeLessThan(long.captionY);
    expect(long.top).toBeLessThan(short.top);
    expect(long.bottom).toBe(short.bottom);
    // The render anchors the caption's bottom by drawtext's own measure of the text.
    expect(long.captionYExpression).toBe(`${SAFE_BOTTOM - Math.round(long.size * 0.35)}-text_h`);
  });
});

describe("wrap", () => {
  it("wraps captions at word boundaries", () => {
    expect(wrap("It is consuming the ground itself and the hedge", 18)).toBe("It is consuming\nthe ground itself\nand the hedge");
  });
});

describe.runIf(hasFfmpeg)("rendering an episode with ffmpeg", () => {
  it("voices each Mate in its own voice, a Thought as a thought, and shows a member's words unvoiced", async () => {
    const dir = mkdtempSync(join(tmpdir(), "episode-render-"));
    const picture = join(dir, "still.jpg");
    const speech = join(dir, "speech.mp3");
    execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=gray:s=640x360", "-frames:v", "1", picture]);
    execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=3", "-ar", "24000", speech]);
    const base = fixtureMaterial();
    const material: DayMaterial = {
      ...base,
      moments: base.moments.map((moment) => ({ ...moment, captures: moment.captures.map((capture) => (capture.kind === "reading" ? capture : { ...capture, mediaPath: picture })) })),
      previousEpisodes: base.previousEpisodes.map((episode) => ({ ...episode, cover: { ...episode.cover!, mediaPath: picture } })),
    };
    const voiced: { voice: string; text: string }[] = [];
    const voiceClient = {
      send: async (command: SynthesizeSpeechCommand) => {
        voiced.push({ voice: String(command.input.VoiceId), text: String(command.input.Text) });
        return { AudioStream: { transformToByteArray: async () => new Uint8Array(readFileSync(speech)) } };
      },
    };
    const produced = await produceEpisode(material, { region: "us-east-1", modelId: "test-model", outDir: join(dir, "out"), plan: fixturePlan(), voiceClient });
    expect(existsSync(produced.path)).toBe(true);
    expect(produced.shots).toBe(fixturePlan().shots.length);
    // The said lines and the Thought are voiced in their Mates' voices; the member's words are not voiced at all.
    expect(voiced.map((call) => call.voice).sort()).toEqual(["Amy", "Amy", "Amy", "Matthew", "Matthew"]);
    expect(voiced.some((call) => call.text === "Follow it!")).toBe(false);
    // The labels: a Mate's name, a Thought's "NAME · THINKING", and the member's name.
    const labels = readdirSync(join(dir, "out", "work")).filter((name) => name.endsWith("-speaker.txt"))
      .map((name) => readFileSync(join(dir, "out", "work", name), "utf8"));
    expect(labels).toEqual(expect.arrayContaining(["WATCHER", "WANDERER · THINKING", "SAM"]));
    // The series on the title card is the World's name.
    expect(readFileSync(join(dir, "out", "work", "1-series.txt"), "utf8")).toBe("FIXTURE WORLD");
  }, 60_000);

  it("fails an episode whose real voiced length is over 60 seconds, rendering and trimming nothing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "episode-long-"));
    const speech = join(dir, "long.mp3");
    execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=14", "-ar", "24000", speech]);
    const voiceClient = { send: async () => ({ AudioStream: { transformToByteArray: async () => new Uint8Array(readFileSync(speech)) } }) };
    await expect(produceEpisode(fixtureMaterial(), { region: "us-east-1", modelId: "m", outDir: join(dir, "out"), plan: fixturePlan(), voiceClient }))
      .rejects.toThrow(/Voiced, the episode would last \d+(\.\d+)?s; it is kept between 20 and 60s, so it was not rendered/u);
    expect(readdirSync(join(dir, "out")).filter((name) => name.endsWith(".mp4"))).toEqual([]);
  }, 60_000);
});

describe("rendering a plan-only run's plan", () => {
  it("fetches and voices nothing for a plan that fails its checks", async () => {
    const dir = mkdtempSync(join(tmpdir(), "render-only-"));
    const bad = { ...fixturePlan(), shots: fixturePlan().shots.map((shot, index) => (index === 0 ? { ...shot, speaker: "m9" } : shot)) };
    writeFileSync(join(dir, "plan.json"), JSON.stringify(bad));
    writeFileSync(join(dir, "day.json"), JSON.stringify({ material: fixtureMaterial() }));
    const fetched: unknown[] = [];
    const s3 = { send: async (command: unknown) => { fetched.push(command); return {}; } };
    await expect(runRenderOnly({ dir, s3: s3 as never, bucket: "b", region: "us-east-1" })).rejects.toThrow(/fails its checks, so it is not rendered/u);
    expect(fetched).toEqual([]);
    expect(existsSync(join(dir, "render", "work"))).toBe(false);
  });
});
