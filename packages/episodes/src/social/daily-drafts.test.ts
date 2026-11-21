import type { EpisodeRepository, TenantRepositories, TenantTransactionRunner } from "@dead-reckoning/postgres";
import { describe, expect, it, vi } from "vitest";

import { runDailyEpisode } from "../daily-job.js";
import type { EpisodePlan } from "../types.js";
import { PLATFORM_NAMES } from "./platforms.js";

/** The daily job hands the database one draft for each Platform every time, and never reads the World's accounts. */
describe("the daily job and the post drafts (Requirement 4.1, 5.1)", () => {
  const plan: EpisodePlan = { title: "The Deer Question", summary: "A deer, or not.", postCaption: "Day 3.", hashtags: ["deadreckoning"], shots: [] };

  it("passes a draft for every Platform with the finished episode, drafted from its post text", async () => {
    const finishEpisode = vi.fn(async () => ({ title: plan.title }));
    const touched: string[] = [];
    const repositories = new Proxy({
      episodes: {
        beginEpisode: async () => "e1",
        loadDay: async () => ({
          environment: { name: "Cottage", timeZone: "Asia/Tokyo" },
          observations: [{
            id: "o1", at: "2026-11-05T22:14:00.000Z", providerAlias: "Deck cam", observationType: "frame_change",
            fact: { summary: "Something crossed the deck.", temperature: 7.25, humidity: 81 },
            media: [{ id: "m1", kind: "still", mimeType: "image/jpeg", objectKey: "org/x/env/y/media/m1", capturedAt: "2026-11-05T22:14:00.000Z" }],
          }],
          turns: [{
            id: "o1", at: "2026-11-05T22:15:00.000Z", inputKind: "genuine_physical",
            record: { interpretations: [{ mateId: "m", content: [{ text: "Something is circling the cottage." }] }] },
          }],
          mateNames: { m: "Moulder" }, previousEpisodes: [],
        }),
        endEpisode: async () => undefined,
        finishEpisode,
      } as unknown as EpisodeRepository,
      world: { loadWorkspace: async () => ({ environment: { name: "Cottage", timeZone: "Asia/Tokyo", experience: "dead_reckoning" } }) },
    }, { get: (target, key: string) => { touched.push(key); return (target as Record<string, unknown>)[key]; } }) as unknown as TenantRepositories;
    const runner: TenantTransactionRunner = { run: async (_context, operation) => operation(repositories) };
    const result = await runDailyEpisode({
      runner, s3: { send: async () => ({ Body: { transformToByteArray: async () => new Uint8Array([1]) } }) } as never,
      bucket: "b", region: "r", modelId: "m", resolveAgent: async () => "agent", now: () => new Date("2026-11-06T15:05:00Z"),
      produce: (async (_material: unknown, options: { outDir: string }) => {
        const { mkdir, writeFile } = await import("node:fs/promises");
        await mkdir(options.outDir, { recursive: true });
        await writeFile(`${options.outDir}/day.mp4`, "video");
        await writeFile(`${options.outDir}/post.txt`, "Day 3.\n\n#deadreckoning\n");
        return { path: `${options.outDir}/day.mp4`, postPath: `${options.outDir}/post.txt`, planPath: "", plan, seconds: 34, shots: 9 };
      }) as never,
    }, { organizationId: "o", environmentId: "e" });
    expect(result, JSON.stringify(result)).toMatchObject({ status: "draft" });
    const call = finishEpisode.mock.calls[0] as unknown as [string, string, { drafts: Record<string, unknown> }];
    expect(Object.keys(call[2].drafts)).toEqual([...PLATFORM_NAMES]);
    expect(call[2].drafts.instagram).toEqual({ caption: "Day 3.", hashtags: ["#deadreckoning"], format: "reel" });
    // No account is read to make them.
    expect(touched).not.toContain("social");
  });
});
