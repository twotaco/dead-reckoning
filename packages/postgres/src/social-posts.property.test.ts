import * as fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";

import type { PostDrafts } from "./episode-repository.js";
import { PgTenantTransactionRunner, type VerifiedPrincipalContext } from "./transaction-runner.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const seed = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  owner: "f3986a6d-7f37-4da6-aa4a-b0dc74d696dc",
  agent: "d504c891-d4d7-43ba-b30e-8fd9540f134b",
  world: "7f300000-0000-4000-8000-000000000c01",
});
const DRAFTS: PostDrafts = { instagram: { caption: "A deer at the window.", hashtags: [], format: "reel" } };
const FINISHED = { title: "Day", summary: "s", postText: "p", plan: {}, videoKey: "v/key.mp4", seconds: 20 };

const asAgent: VerifiedPrincipalContext = {
  principalId: seed.agent, principalType: "background_agent", organizationId: seed.organization,
  environmentIds: [seed.world], operation: "episode_write",
};
const asOwner = (operation: string): VerifiedPrincipalContext => ({
  principalId: seed.owner, principalType: "interactive_user", organizationRole: "administrator",
  organizationId: seed.organization, environmentIds: [seed.world], operation,
});

type Step = "rerender" | "finish" | "discard" | "send" | "fail";

describeDatabase("PostgreSQL: one live post for each episode and account (properties)", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;
  let day = 0;

  const wipe = async () => {
    await pool.query("DELETE FROM app.episode_post WHERE environment_id = $1", [seed.world]);
    await pool.query("DELETE FROM app.pending_work WHERE environment_id = $1", [seed.world]);
    await pool.query("DELETE FROM app.episode WHERE environment_id = $1", [seed.world]);
  };

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 3 });
    runner = new PgTenantTransactionRunner(pool);
    await wipe();
    await pool.query("DELETE FROM app.social_account WHERE environment_id = $1", [seed.world]);
    await pool.query("INSERT INTO app.environment (id, organization_id, name) VALUES ($1, $2, 'Social property world') ON CONFLICT DO NOTHING", [seed.world, seed.organization]);
    await pool.query("INSERT INTO app.service_principal_environment (organization_id, service_principal_id, environment_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
      [seed.organization, seed.agent, seed.world]);
    await runner.run(asOwner("social_account_manage"), async (repositories) => {
      await repositories.social.saveAccount({
        environmentId: seed.world, platform: "instagram", accountName: "moulder", sealedCredential: Buffer.from("sealed"),
        issuedAt: new Date(), expiresAt: null, refreshDueAt: null,
      });
    });
  });

  afterAll(async () => {
    await wipe();
    await pool.query("DELETE FROM app.social_account WHERE environment_id = $1", [seed.world]);
    await pool.query("DELETE FROM app.service_principal_environment WHERE environment_id = $1", [seed.world]);
    await pool.query("DELETE FROM app.environment WHERE id = $1", [seed.world]);
    await pool.end();
  });

  const live = async (episode: string) =>
    (await pool.query<{ id: string; state: string }>(
      "SELECT id, state FROM app.episode_post WHERE episode_id = $1 AND state <> 'cancelled' ORDER BY created_at", [episode])).rows;

  // Property 1: For any episode, any set of accounts and any sequence of finishes, re-renders and discards,
  // each account has at most one post for the episode that is not `cancelled`, and after a re-render an
  // account with no `posted` or `posting` post gets exactly one new post.
  // Validates: Requirements 4.1, 4.6
  it("keeps at most one live post, and a finish after a re-render leaves exactly one", { timeout: 120_000 }, async () => {
    await fc.assert(fc.asyncProperty(
      fc.array(fc.constantFrom<Step>("rerender", "finish", "discard", "send", "fail"), { maxLength: 14 }),
      async (steps) => {
        await wipe();
        const date = `2032-${String((day % 12) + 1).padStart(2, "0")}-${String((Math.floor(day / 12) % 28) + 1).padStart(2, "0")}`;
        day += 1;
        let status: "none" | "rendering" | "draft" | "discarded" = "none";
        let episode = "";
        const begin = async () => {
          episode = await runner.run(asAgent, (repositories) => repositories.episodes.beginEpisode(seed.world, date));
          status = "rendering";
        };
        for (const step of [...steps, "rerender" as const, "finish" as const]) {
          const before = episode === "" ? [] : await live(episode);
          if (step === "rerender") {
            await begin();
            const afterBegin = await live(episode);
            // Only what is on the Platform, or being sent, survives a re-render.
            expect(afterBegin.every((post) => post.state === "posted" || post.state === "posting")).toBe(true);
            expect(afterBegin.map((post) => post.id)).toEqual(before.filter((post) => post.state === "posted" || post.state === "posting").map((post) => post.id));
          } else if (step === "finish" && status === "rendering") {
            await runner.run(asAgent, (repositories) => repositories.episodes.finishEpisode(seed.world, episode, FINISHED, DRAFTS));
            status = "draft";
            const after = await live(episode);
            expect(after).toHaveLength(1);
            const kept = before.find((post) => post.state === "posted" || post.state === "posting");
            if (kept === undefined) expect(after[0]!.state).toBe("waiting");
            else expect(after[0]).toEqual(kept);
          } else if (step === "discard" && (status === "draft" || status === "discarded")) {
            await runner.run({ ...asOwner("episode_review") }, (repositories) => repositories.episodes.review(seed.world, episode, "discarded"));
            status = "discarded";
          } else if (step === "send" && before[0] !== undefined && before[0].state !== "posted") {
            await pool.query("UPDATE app.episode_post SET state = CASE state WHEN 'posting' THEN 'posted' ELSE 'posting' END WHERE id = $1 AND state IN ('waiting', 'queued', 'posting')", [before[0].id]);
          } else if (step === "fail" && before[0] !== undefined) {
            await pool.query("UPDATE app.episode_post SET state = 'failed' WHERE id = $1 AND state IN ('waiting', 'queued')", [before[0].id]);
          }
          if (episode !== "") expect((await live(episode)).length).toBeLessThanOrEqual(1);
        }
      }),
    { numRuns: 25 });
  });
});
