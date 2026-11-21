/**
 * Properties of sending a post, against PostgreSQL with a fake Platform. Runs only when POSTGRES_TEST_DATABASE_URL is set.
 */
import { randomBytes, randomUUID } from "node:crypto";

import { seal, socialKeysFrom } from "@dead-reckoning/application";
import { PostError, type Credential, type SocialPlatform, type Step } from "@dead-reckoning/episodes";
import { PgTenantTransactionRunner, type ClaimedWork, type VerifiedPrincipalContext } from "@dead-reckoning/postgres";
import * as fc from "fast-check";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { socialWorkHandlers } from "./social-post-work.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const seed = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  owner: "f3986a6d-7f37-4da6-aa4a-b0dc74d696dc",
  agent: "d504c891-d4d7-43ba-b30e-8fd9540f134b",
});
const world = "7f400000-0000-4000-8000-000000000b01";
const keys = socialKeysFrom(randomBytes(32).toString("base64"));
const scope = { environmentId: world, platform: "instagram" };
const as = (operation: string): VerifiedPrincipalContext => ({
  principalId: seed.agent, principalType: "background_agent", organizationId: seed.organization, environmentIds: [world], operation,
});
const owner = (operation: string): VerifiedPrincipalContext => ({
  principalId: seed.owner, principalType: "interactive_user", organizationRole: "administrator",
  organizationId: seed.organization, environmentIds: [world], operation,
});

type Outcome = "done" | "processing" | "refused" | "temporary" | "crash";
type Move =
  | Readonly<{ kind: "send"; outcome: Outcome }>
  | Readonly<{ kind: "check"; outcome: Outcome }>
  | Readonly<{ kind: "retry" }>
  | Readonly<{ kind: "sweepLive" }>
  | Readonly<{ kind: "abandon" }>;

const outcome = fc.constantFrom<Outcome>("done", "processing", "refused", "temporary", "crash");
const move: fc.Arbitrary<Move> = fc.oneof(
  outcome.map((value) => ({ kind: "send", outcome: value }) as const),
  outcome.map((value) => ({ kind: "check", outcome: value }) as const),
  fc.constant({ kind: "retry" } as const),
  fc.constant({ kind: "sweepLive" } as const),
  fc.constant({ kind: "abandon" } as const),
);

describeDatabase("PostgreSQL: sending posts (properties)", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;

  const wipe = async () => {
    await pool.query("DELETE FROM app.episode_post WHERE environment_id = $1", [world]);
    await pool.query("DELETE FROM app.social_account WHERE environment_id = $1", [world]);
    await pool.query("DELETE FROM app.pending_work WHERE environment_id = $1", [world]);
    await pool.query("DELETE FROM app.episode WHERE environment_id = $1", [world]);
  };

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 4 });
    runner = new PgTenantTransactionRunner(pool);
    await wipe();
    await pool.query("INSERT INTO app.environment (id, organization_id, name) VALUES ($1, $2, 'Social property world') ON CONFLICT DO NOTHING", [world, seed.organization]);
    await pool.query("INSERT INTO app.service_principal_environment (organization_id, service_principal_id, environment_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
      [seed.organization, seed.agent, world]);
  });
  afterAll(async () => {
    await wipe();
    await pool.query("DELETE FROM app.service_principal_environment WHERE environment_id = $1", [world]);
    await pool.query("DELETE FROM app.environment WHERE id = $1", [world]);
    await pool.end();
  });

  const job = (kind: ClaimedWork["kind"], postId: string, id = randomUUID()): ClaimedWork => ({
    id, organizationId: seed.organization, environmentId: world, kind, payload: { postId }, attempts: 1, agentPrincipalId: seed.agent,
  });
  const row = async (postId: string) => (await pool.query("SELECT state, work_id, attempts, post_url, failure_reason FROM app.episode_post WHERE id = $1", [postId])).rows[0] as
    { state: string; work_id: string | null; attempts: number; post_url: string | null; failure_reason: string | null };

  async function scenario(moves: readonly Move[]): Promise<void> {
    await wipe();
    const credential: Credential = {
      accessToken: "LOGIN-TOKEN-1234567890", userId: "1", issuedAt: new Date(Date.now() - 3 * 86_400_000).toISOString(),
      expiresAt: new Date(Date.now() + 50 * 86_400_000).toISOString(),
    };
    const account = await runner.run(owner("social_account_manage"), (repositories) => repositories.social.saveAccount({
      environmentId: world, platform: "instagram", accountName: "moulder", sealedCredential: seal(keys, scope, JSON.stringify(credential)),
      issuedAt: new Date(credential.issuedAt), expiresAt: new Date(credential.expiresAt!), refreshDueAt: null,
    }));
    const episode = randomUUID();
    await pool.query(`INSERT INTO app.episode (id, organization_id, environment_id, local_date, status, video_key, plan, title)
                      VALUES ($1, $2, $3, '2034-01-01', 'draft', 'v/key.mp4', '{}'::jsonb, 'Day')`, [episode, seed.organization, world]);
    const post = randomUUID();
    await pool.query(`INSERT INTO app.episode_post (id, organization_id, environment_id, episode_id, account_id, platform, account_name, state, caption, format)
                      VALUES ($1, $2, $3, $4, $5, 'instagram', 'moulder', 'queued', 'A deer.', 'reel')`, [post, seed.organization, world, episode, account]);
    await pool.query("INSERT INTO app.pending_work (organization_id, environment_id, kind, payload, dedupe_key) VALUES ($1, $2, 'social_post', $3, $4)",
      [seed.organization, world, { postId: post }, `social_post:${post}`]);

    let starts = 0;
    let successes = 0;
    let queuedTimes = 1;
    let next: Outcome = "done";
    const answer = async (which: Outcome): Promise<Step> => {
      if (which === "crash") throw new Error("the adapter fell over");
      if (which === "refused") throw new PostError("refused", "Instagram said no.");
      if (which === "temporary") throw new PostError("temporary", "Instagram is busy.");
      if (which === "processing") return { done: false, ref: "container-1" };
      successes += 1;
      return { done: true, postUrl: "https://www.instagram.com/reel/ABC123/" };
    };
    const platform: SocialPlatform = {
      needs: { accountType: "", appApproval: "", charge: "", link: "https://x.example", checkedOn: "2026-11-21" },
      captionLimit: 2200, format: "reel", refreshDueAt: () => null, authorizeUrl: () => "", exchange: async () => { throw new Error("unused"); },
      refresh: async (value) => value,
      start: async () => { starts += 1; return answer(next); },
      check: async () => answer(next),
    };
    const handlers = socialWorkHandlers({
      runner, services: { keys, platform: () => platform }, media: { signedLink: async () => "https://signed.example/v" },
      log: () => undefined,
    });

    for (const step of moves) {
      const before = await row(post);
      if (step.kind === "send") {
        next = step.outcome;
        // Two overlapping workers claim the same post; only one may start it.
        await Promise.all([handlers.social_post!(job("social_post", post), as), handlers.social_post!(job("social_post", post), as)]);
      } else if (step.kind === "check" && before.state === "posting" && before.work_id !== null) {
        next = step.outcome;
        // Two overlapping checks, one of them from a job that does not hold the post.
        await Promise.all([handlers.social_post_check!(job("social_post_check", post, before.work_id), as), handlers.social_post_check!(job("social_post_check", post), as)]);
      } else if (step.kind === "retry") {
        const approved = await runner.run(owner("episode_review"), (repositories) => repositories.social.approvePost(world, post))
          .then(() => true, () => false);
        // Try again is offered only on a failed post (or one waiting for approval).
        expect(approved).toBe(before.state === "failed" || before.state === "waiting");
        if (approved) queuedTimes += 1;
      } else if (step.kind === "sweepLive" && before.state === "posting" && before.work_id !== null) {
        // The post's job is running under a live claim: it must not be failed as interrupted.
        await pool.query(`INSERT INTO app.pending_work (id, organization_id, environment_id, kind, status, claimed_at) VALUES ($1, $2, $3, 'social_post', 'running', now())
                          ON CONFLICT (id) DO UPDATE SET status = 'running', claimed_at = now()`, [before.work_id, seed.organization, world]);
        await pool.query("SELECT app.fail_interrupted_posts()");
        expect((await row(post)).state).toBe("posting");
      } else if (step.kind === "abandon" && before.state === "posting" && before.work_id !== null) {
        // The worker died: its job is gone. The sweep fails the post as interrupted and sends nothing.
        const startsBefore = starts;
        await pool.query("DELETE FROM app.pending_work WHERE id = $1", [before.work_id]);
        await pool.query("SELECT app.fail_interrupted_posts()");
        const after = await row(post);
        expect(after.state).toBe("failed");
        expect(after.failure_reason).toMatch(/Interrupted before the result was known/u);
        expect(starts).toBe(startsBefore);
      }
      const now = await row(post);
      // Property 2: a post reaches `posting` once for each time it was queued, and the Platform is handed it once for each.
      expect(starts).toBe(now.attempts);
      expect(now.attempts).toBeLessThanOrEqual(queuedTimes);
      // Property 6: `posted` only through an adapter success, and with the link the adapter gave.
      if (now.state === "posted") {
        expect(successes).toBeGreaterThan(0);
        expect(now.post_url).toBe("https://www.instagram.com/reel/ABC123/");
      } else {
        expect(now.post_url).toBeNull();
      }
    }
  }

  // Property 2: Over any order of repeated claims, crashes and two overlapping workers, a post reaches `posting` once for
  // each time it was `queued`.
  // Property 6: A post ends `posted` only through an adapter success, and is never failed as interrupted while its job
  // runs under a live claim.
  // Validates: Requirements 7.1, 7.8, 10.1
  it("starts a post once for each time it was queued, posts only on a Platform success, and never fails a live job", { timeout: 180_000 }, async () => {
    await fc.assert(fc.asyncProperty(fc.array(move, { maxLength: 12 }), scenario), { numRuns: 30 });
  });
});
