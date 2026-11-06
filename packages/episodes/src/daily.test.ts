
import type { EpisodeRepository, TenantRepositories, TenantTransactionRunner } from "@dead-reckoning/postgres";
import { describe, expect, it, vi } from "vitest";

import { assembleDay, type DayInput } from "./assemble.js";
import { runDailyEpisode, yesterdayIn } from "./daily-job.js";
import type { EpisodePlan } from "./types.js";

const MOULDER = "4a628c44-4a90-4b74-85a6-77078332bdbd";
const SCULLERY = "f23d1f68-14ac-4fb4-a778-36b8e88b8682";

function day(overrides: Partial<DayInput> = {}): DayInput {
  return {
    environment: { name: "Yamanakako cottage", timeZone: "Asia/Tokyo" },
    observations: [
      {
        id: "o1", at: "2026-11-05T22:14:00.000Z", providerAlias: "Deck cam", observationType: "frame_change",
        fact: { summary: "Something crossed the deck.", changedPixels: 418 },
        media: [{ id: "m1", kind: "still", mimeType: "image/jpeg", objectKey: "org/x/env/y/media/m1", capturedAt: "2026-11-05T22:14:00.000Z" }],
      },
      {
        id: "o2", at: "2026-11-06T03:00:00.000Z", providerAlias: "Sunroom sensor", observationType: "reading",
        fact: { temperature: 7.25, humidity: 81, battery_note: "ok" },
        media: [],
      },
    ],
    turns: [
      {
        id: "o1", at: "2026-11-05T22:15:00.000Z", inputKind: "genuine_physical",
        record: {
          interpretations: [
            { mateId: MOULDER, content: [{ text: "Something is circling the cottage." }] },
            { mateId: SCULLERY, content: [{ text: "A deer, most likely." }] },
          ],
          continuityDecisions: [{ mateId: SCULLERY, kind: "belief_updated", reason: "The tracks fit a deer." }],
        },
      },
      {
        id: "typed", at: "2026-11-06T01:00:00.000Z", inputKind: "manual",
        record: { interpretations: [{ mateId: MOULDER, content: [{ text: "Typed in, should not appear." }] }] },
      },
    ],
    mateNames: { [MOULDER]: "Moulder", [SCULLERY]: "Scullery" },
    previousEpisodes: [{ dayNumber: 2, title: "The Wet Footprint", summary: "A print by the door." }],
    ...overrides,
  };
}

describe("assembleDay", () => {
  it("builds material from captures, readings, and genuine turns only, in local time", async () => {
    const fetchMedia = vi.fn(async () => "/tmp/m1.jpg");
    const result = await assembleDay(day(), { series: "Dead Reckoning", localDate: "2026-11-06", dayNumber: 3, fetchMedia });
    expect(result.kind).toBe("ready");
    const { items } = result.material;
    expect(items.map((item) => [item.kind, item.source, item.localTime])).toEqual([
      ["still", "Deck cam", "07:14"],
      ["reading", "Deck cam", "07:14"],
      ["exchange", "Moulder", "07:15"],
      ["exchange", "Scullery", "07:15"],
      ["memory", "Scullery", "07:15"],
      ["reading", "Sunroom sensor", "12:00"],
      ["reading", "Sunroom sensor", "12:00"],
    ]);
    expect(items.find((item) => item.kind === "still")?.mediaPath).toBe("/tmp/m1.jpg");
    expect(items.filter((item) => item.kind === "reading").map((item) => item.text)).toEqual([
      "Changed pixels: 418", "Temperature: 7.3", "Humidity: 81",
    ]);
    expect(items.some((item) => item.text.includes("Typed in"))).toBe(false);
    expect(items.find((item) => item.source === "Moulder")?.speaker).toBe("moulder");
    expect(result.material.previousEpisodes).toEqual([{ dayNumber: 2, title: "The Wet Footprint", summary: "A print by the door." }]);
  });

  it("reports a day with too little to show instead of padding it", async () => {
    const result = await assembleDay(day({ observations: [] }), {
      series: "Dead Reckoning", localDate: "2026-11-06", dayNumber: 3, fetchMedia: async () => "",
    });
    expect(result).toMatchObject({ kind: "insufficient", reason: expect.stringContaining("Nothing was captured") });
  });
});

describe("yesterdayIn", () => {
  it("uses the world's local date", () => {
    // 2026-11-06 23:30 UTC is already 2026-11-07 in Tokyo.
    expect(yesterdayIn("Asia/Tokyo", new Date("2026-11-06T23:30:00Z"))).toBe("2026-11-06");
    expect(yesterdayIn("UTC", new Date("2026-11-06T23:30:00Z"))).toBe("2026-11-05");
  });
});

describe("runDailyEpisode", () => {
  const plan: EpisodePlan = { title: "The Deer Question", summary: "A deer, or not.", postCaption: "Day 3.", hashtags: ["deadreckoning"], shots: [] };

  function harness(input: DayInput) {
    const episodes = {
      beginEpisode: vi.fn(async () => "e1"),
      loadDay: vi.fn(async () => input),
      endEpisode: vi.fn(async () => undefined),
      finishEpisode: vi.fn(async () => ({ title: plan.title })),
    } as unknown as EpisodeRepository;
    const contexts: unknown[] = [];
    const runner: TenantTransactionRunner = {
      run: async (context, operation) => {
        contexts.push(context);
        return operation({
          episodes,
          world: { loadWorkspace: async () => ({ environment: { name: "Cottage", timeZone: "Asia/Tokyo", experience: "dead_reckoning" } }) },
        } as unknown as TenantRepositories);
      },
    };
    const sent: { input: { Key?: string; ContentType?: string } }[] = [];
    const s3 = {
      send: vi.fn(async (command: { input: { Key?: string; ContentType?: string } }) => {
        sent.push(command);
        return { Body: { transformToByteArray: async () => new Uint8Array([1, 2, 3]) } };
      }),
    };
    return { episodes, runner, s3, sent, contexts };
  }

  it("renders a draft as the world's character agent and stores it privately", async () => {
    const { episodes, runner, s3, sent, contexts } = harness(day());
    const produce = vi.fn(async (_material, options: { outDir: string }) => {
      const { mkdir, writeFile } = await import("node:fs/promises");
      await mkdir(options.outDir, { recursive: true });
      await writeFile(`${options.outDir}/day.mp4`, "video");
      await writeFile(`${options.outDir}/post.txt`, "Day 3.\n");
      return { path: `${options.outDir}/day.mp4`, postPath: `${options.outDir}/post.txt`, planPath: "", plan, seconds: 34, shots: 9 };
    });
    const result = await runDailyEpisode({
      runner, s3: s3 as never, bucket: "evidence", region: "us-east-1", modelId: "m",
      resolveAgent: async () => "d504c891-d4d7-43ba-b30e-8fd9540f134b",
      now: () => new Date("2026-11-06T15:05:00Z"),
      produce: produce as never,
    }, { organizationId: "org-1", environmentId: "env-1" });

    expect(result).toMatchObject({ status: "draft", localDate: "2026-11-06", seconds: 34 });
    expect(contexts[0]).toMatchObject({ principalType: "background_agent", operation: "episode_write", environmentIds: ["env-1"] });
    expect(produce.mock.calls[0]?.[0]).toMatchObject({ series: "Dead Reckoning", dayNumber: 3 });
    const keys = sent.map((command) => command.input.Key);
    expect(keys).toContain("org/x/env/y/media/m1");
    expect(keys).toContain("org/org-1/env/env-1/episodes/2026-11-06/e1/episode.mp4");
    expect(episodes.finishEpisode).toHaveBeenCalledWith("env-1", "e1", expect.objectContaining({
      title: "The Deer Question", postText: "Day 3.\n", videoKey: "org/org-1/env/env-1/episodes/2026-11-06/e1/episode.mp4",
    }));
  });

  it("records a skipped day and a failed render with their reasons", async () => {
    const quiet = harness(day({ observations: [] }));
    const skipped = await runDailyEpisode({
      runner: quiet.runner, s3: quiet.s3 as never, bucket: "b", region: "r", modelId: "m",
      resolveAgent: async () => "agent",
    }, { organizationId: "o", environmentId: "e", localDate: "2026-11-06" });
    expect(skipped.status).toBe("skipped");
    expect(quiet.episodes.endEpisode).toHaveBeenCalledWith("e", "e1", "skipped", expect.any(String));

    const broken = harness(day());
    const failed = await runDailyEpisode({
      runner: broken.runner, s3: broken.s3 as never, bucket: "b", region: "r", modelId: "m",
      resolveAgent: async () => "agent",
      produce: async () => { throw new Error("ffmpeg exited 1"); },
    }, { organizationId: "o", environmentId: "e", localDate: "2026-11-06" });
    expect(failed).toMatchObject({ status: "failed", reason: "ffmpeg exited 1" });
    expect(broken.episodes.endEpisode).toHaveBeenCalledWith("e", "e1", "failed", "ffmpeg exited 1");
  });
});
