import type { DayRecords, EpisodeRepository, TenantRepositories, TenantTransactionRunner } from "@dead-reckoning/postgres";
import { describe, expect, it, vi } from "vitest";

import { runDailyEpisode, yesterdayIn } from "./daily-job.js";
import { EpisodePlanError } from "./plan.js";
import { fixtureRecords, fixtureStoredPlan as plan } from "./records.fixture.js";
import type { DayMaterial } from "./types.js";

const day = fixtureRecords;

describe("yesterdayIn", () => {
  it("uses the world's local date", () => {
    // 2026-11-06 23:30 UTC is already 2026-11-07 in Tokyo.
    expect(yesterdayIn("Asia/Tokyo", new Date("2026-11-06T23:30:00Z"))).toBe("2026-11-06");
    expect(yesterdayIn("UTC", new Date("2026-11-06T23:30:00Z"))).toBe("2026-11-05");
  });
});

describe("runDailyEpisode", () => {
  function harness(input: DayRecords) {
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
    const produce = vi.fn(async (_material: DayMaterial, options: { outDir: string }) => {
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
    // The series is the World's name, from its Day_Material; the day number follows the earlier episodes.
    expect(produce.mock.calls[0]?.[0].world).toMatchObject({ name: "Fixture World", dayNumber: 3, localDate: "2026-11-06" });
    const keys = sent.map((command) => command.input.Key);
    expect(keys).toContain("org/x/env/y/media/m1");
    expect(keys).toContain("org/org-1/env/env-1/episodes/2026-11-06/e1/episode.mp4");
    expect(episodes.finishEpisode).toHaveBeenCalledWith("env-1", "e1", expect.objectContaining({
      title: "The Gate at Night", postText: "Day 3.\n", plan, videoKey: "org/org-1/env/env-1/episodes/2026-11-06/e1/episode.mp4",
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

  it("ends the episode failed with the writer's problems as the reason when its plan failed twice (Requirement 7.2)", async () => {
    const writer = harness(day());
    const failed = await runDailyEpisode({
      runner: writer.runner, s3: writer.s3 as never, bucket: "b", region: "r", modelId: "m",
      resolveAgent: async () => "agent",
      produce: async () => { throw new EpisodePlanError("The episode script failed twice: Shot 3 is wrong.", ["Shot 3 is wrong.", "Shots total 70s."]); },
    }, { organizationId: "o", environmentId: "e", localDate: "2026-11-06" });
    expect(failed).toMatchObject({ status: "failed", reason: "The episode script failed twice: Shot 3 is wrong. Shots total 70s." });
    expect(writer.episodes.endEpisode).toHaveBeenCalledWith("e", "e1", "failed", "The episode script failed twice: Shot 3 is wrong. Shots total 70s.");
  });
});
