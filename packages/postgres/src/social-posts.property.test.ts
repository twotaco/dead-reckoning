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
  worlds: ["7f300000-0000-4000-8000-000000000c01", "7f300000-0000-4000-8000-000000000c02", "7f300000-0000-4000-8000-000000000c03"],
});
const DRAFTS: PostDrafts = { instagram: { caption: "A deer at the window.", hashtags: [], format: "reel" } };
const FINISHED = { title: "Day", summary: "s", postText: "p", plan: {}, videoKey: "v/key.mp4", seconds: 20 };

const asAgent = (world: string): VerifiedPrincipalContext => ({
  principalId: seed.agent, principalType: "background_agent", organizationId: seed.organization,
  environmentIds: [world], operation: "episode_write",
});
const asOwner = (world: string, operation: string): VerifiedPrincipalContext => ({
  principalId: seed.owner, principalType: "interactive_user", organizationRole: "administrator",
  organizationId: seed.organization, environmentIds: [world], operation,
});

type Step = "rerender" | "finish" | "discard" | "send" | "fail";
type WorldState = { episode: string; status: "none" | "rendering" | "draft" | "discarded" };

describeDatabase("PostgreSQL: one live post for each episode and account (properties)", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;
  let day = 0;

  const wipe = async () => {
    await pool.query("DELETE FROM app.episode_post WHERE environment_id = ANY($1)", [seed.worlds]);
    await pool.query("DELETE FROM app.pending_work WHERE environment_id = ANY($1)", [seed.worlds]);
    await pool.query("DELETE FROM app.episode WHERE environment_id = ANY($1)", [seed.worlds]);
  };

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 3 });
    runner = new PgTenantTransactionRunner(pool);
    await wipe();
    await pool.query("DELETE FROM app.social_account WHERE environment_id = ANY($1)", [seed.worlds]);
    // One account in each of three Worlds: a World has one account on a Platform, so the accounts live in different Worlds.
    for (const [index, world] of seed.worlds.entries()) {
      await pool.query("INSERT INTO app.environment (id, organization_id, name) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING", [world, seed.organization, `Social property world ${index}`]);
      await pool.query("INSERT INTO app.service_principal_environment (organization_id, service_principal_id, environment_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
        [seed.organization, seed.agent, world]);
      await runner.run(asOwner(world, "social_account_manage"), async (repositories) => {
        await repositories.social.saveAccount({
          environmentId: world, platform: "instagram", accountName: `moulder-${index}`, sealedCredential: Buffer.from("sealed"),
          issuedAt: new Date(), expiresAt: null, refreshDueAt: null,
        });
      });
    }
  });

  afterAll(async () => {
    await wipe();
    await pool.query("DELETE FROM app.social_account WHERE environment_id = ANY($1)", [seed.worlds]);
    await pool.query("DELETE FROM app.service_principal_environment WHERE environment_id = ANY($1)", [seed.worlds]);
    await pool.query("DELETE FROM app.environment WHERE id = ANY($1)", [seed.worlds]);
    await pool.end();
  });

  const live = async (episode: string) =>
    (await pool.query<{ id: string; state: string }>(
      "SELECT id, state FROM app.episode_post WHERE episode_id = $1 AND state <> 'cancelled' ORDER BY created_at", [episode])).rows;
  const snapshot = async (episodes: readonly string[]) =>
    (await pool.query("SELECT id, state FROM app.episode_post WHERE episode_id = ANY($1) ORDER BY id", [episodes])).rows;

  // Property 1: For any episode, any set of accounts and any sequence of finishes, re-renders and discards,
  // each account has at most one post for the episode that is not `cancelled`, and after a re-render an
  // account with no `posted` or `posting` post gets exactly one new post.
  // Validates: Requirements 4.1, 4.6
  it("keeps at most one live post for each of several accounts, and a finish after a re-render leaves exactly one", { timeout: 120_000 }, async () => {
    const step = fc.tuple(fc.integer({ min: 0, max: seed.worlds.length - 1 }), fc.constantFrom<Step>("rerender", "finish", "discard", "send", "fail"));
    await fc.assert(fc.asyncProperty(fc.array(step, { maxLength: 24 }), async (steps) => {
      await wipe();
      const date = `2032-${String((day % 12) + 1).padStart(2, "0")}-${String((Math.floor(day / 12) % 28) + 1).padStart(2, "0")}`;
      day += 1;
      const states: WorldState[] = seed.worlds.map(() => ({ episode: "", status: "none" }));
      const begin = async (index: number) => {
        states[index]!.episode = await runner.run(asAgent(seed.worlds[index]!), (repositories) => repositories.episodes.beginEpisode(seed.worlds[index]!, date));
        states[index]!.status = "rendering";
      };
      const all = () => states.filter((state) => state.episode !== "").map((state) => state.episode);
      const run = async (index: number, name: Step) => {
        const world = seed.worlds[index]!;
        const state = states[index]!;
        const before = state.episode === "" ? [] : await live(state.episode);
        const others = all().filter((episode) => episode !== state.episode);
        const othersBefore = await snapshot(others);
        if (name === "rerender") {
          await begin(index);
          const afterBegin = await live(state.episode);
          // Only what is on the Platform, or being sent, survives a re-render.
          expect(afterBegin.every((post) => post.state === "posted" || post.state === "posting")).toBe(true);
          expect(afterBegin.map((post) => post.id)).toEqual(before.filter((post) => post.state === "posted" || post.state === "posting").map((post) => post.id));
        } else if (name === "finish" && state.status === "rendering") {
          await runner.run(asAgent(world), (repositories) => repositories.episodes.finishEpisode(world, state.episode, FINISHED, DRAFTS));
          state.status = "draft";
          const after = await live(state.episode);
          expect(after).toHaveLength(1);
          const kept = before.find((post) => post.state === "posted" || post.state === "posting");
          if (kept === undefined) expect(after[0]!.state).toBe("waiting");
          else expect(after[0]).toEqual(kept);
        } else if (name === "discard" && (state.status === "draft" || state.status === "discarded")) {
          await runner.run(asOwner(world, "episode_review"), (repositories) => repositories.episodes.review(world, state.episode, "discarded"));
          state.status = "discarded";
        } else if (name === "send" && before[0] !== undefined && before[0].state !== "posted") {
          await pool.query("UPDATE app.episode_post SET state = CASE state WHEN 'posting' THEN 'posted' ELSE 'posting' END WHERE id = $1 AND state IN ('waiting', 'queued', 'posting')", [before[0].id]);
        } else if (name === "fail" && before[0] !== undefined) {
          await pool.query("UPDATE app.episode_post SET state = 'failed' WHERE id = $1 AND state IN ('waiting', 'queued')", [before[0].id]);
        }
        // Nothing done in one World changes another World's posts, except what the test itself forced above.
        if (name === "rerender" || name === "finish" || name === "discard") expect(await snapshot(others)).toEqual(othersBefore);
        for (const episode of all()) expect((await live(episode)).length).toBeLessThanOrEqual(1);
      };
      for (const [index, name] of steps) await run(index, name);
      // Every World ends with a re-render and a finish: each account has exactly one live post.
      for (const index of seed.worlds.keys()) {
        await run(index, "rerender");
        await run(index, "finish");
        expect(await live(states[index]!.episode)).toHaveLength(1);
      }
    }), { numRuns: 25 });
  });
});
