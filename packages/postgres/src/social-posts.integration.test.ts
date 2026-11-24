import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Pool, type PoolClient } from "pg";

import { establishContext, PgTenantTransactionRunner, type VerifiedPrincipalContext } from "./transaction-runner.js";
import type { PostDrafts } from "./episode-repository.js";
import { clearKindsTheDownDoesNotKnow } from "./older-down.testing.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const seed = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  owner: "f3986a6d-7f37-4da6-aa4a-b0dc74d696dc",
  agent: "d504c891-d4d7-43ba-b30e-8fd9540f134b",
});
const ids = Object.freeze({
  world: "7f300000-0000-4000-8000-000000000a01",
  other: "7f300000-0000-4000-8000-000000000a02",
  operator: "7f300000-0000-4000-8000-000000000b01",
  observer: "7f300000-0000-4000-8000-000000000b02",
});
const SECRET = Buffer.from("sealed-login-for-the-test");
const DRAFTS: PostDrafts = { instagram: { caption: "Day 6. A deer came to the window.", hashtags: ["#DeadReckoning"], format: "reel" } };
const sha = (value: string) => createHash("sha256").update(value).digest();
const days = { n: 0 };
const nextDate = () => `2031-02-${String(++days.n).padStart(2, "0")}`;

const owner = (operation: string, environment = ids.world): VerifiedPrincipalContext => ({
  principalId: seed.owner, principalType: "interactive_user", organizationRole: "administrator",
  organizationId: seed.organization, environmentIds: [environment], operation,
});
const operator = (operation: string): VerifiedPrincipalContext => ({
  principalId: ids.operator, principalType: "interactive_user", organizationRole: "operator",
  organizationId: seed.organization, environmentIds: [ids.world], operation,
});
const observer = (operation: string): VerifiedPrincipalContext => ({
  principalId: ids.observer, principalType: "interactive_user", organizationRole: "observer",
  organizationId: seed.organization, environmentIds: [ids.world], operation,
});
const agent = (operation: string, environment = ids.world): VerifiedPrincipalContext => ({
  principalId: seed.agent, principalType: "background_agent", organizationId: seed.organization,
  environmentIds: [environment], operation,
});

describeDatabase("PostgreSQL: accounts and posts for shared episodes", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;

  async function cleanup(): Promise<void> {
    const worlds = [ids.world, ids.other];
    await pool.query("DELETE FROM app.episode_post WHERE environment_id = ANY($1)", [worlds]);
    await pool.query("DELETE FROM app.social_connect_state WHERE environment_id = ANY($1)", [worlds]);
    await pool.query("DELETE FROM app.social_account WHERE environment_id = ANY($1)", [worlds]);
    await pool.query("DELETE FROM app.pending_work WHERE environment_id = ANY($1)", [worlds]);
    await pool.query("DELETE FROM app.episode WHERE environment_id = ANY($1)", [worlds]);
  }

  /** Runs `run` in one committed transaction under a verified context. */
  async function as<T>(context: VerifiedPrincipalContext, run: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await establishContext(client, context);
      const result = await run(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
  /** The error code a call is refused with, or "" when it succeeds. */
  async function refusal(context: VerifiedPrincipalContext, sql: string, values: unknown[] = []): Promise<string> {
    try {
      await as(context, (client) => client.query(sql, values));
      return "";
    } catch (error) {
      return (error as { code?: string }).code ?? String(error);
    }
  }
  const one = async <T = unknown>(context: VerifiedPrincipalContext, sql: string, values: unknown[] = []) =>
    (await as(context, (client) => client.query(sql, values))).rows[0] as T;

  async function newEpisode(status = "draft", environment = ids.world): Promise<string> {
    const id = randomUUID();
    await pool.query(`INSERT INTO app.episode (id, organization_id, environment_id, local_date, status, video_key, plan, title)
                      VALUES ($1, $2, $3, $4, $5, 'v/key.mp4', '{}'::jsonb, 'Day')`, [id, seed.organization, environment, nextDate(), status]);
    return id;
  }
  async function connect(mode: "ask" | "auto" = "ask", environment = ids.world): Promise<string> {
    const row = await one<{ id: string }>(owner("social_account_manage", environment),
      "SELECT app.save_social_account($1, 'instagram', 'moulder.at.home', $2, now(), now() + interval '60 days', now() + interval '50 days') AS id",
      [environment, SECRET]);
    if (mode === "auto") await as(owner("social_account_manage", environment), (c) => c.query("SELECT app.set_social_post_mode($1, $2, 'auto')", [environment, row.id]));
    return row.id;
  }
  const makePosts = (episode: string, environment = ids.world) =>
    one<{ made: number }>(agent("episode_write", environment), "SELECT app.create_episode_posts($1, $2, $3::jsonb) AS made", [environment, episode, JSON.stringify(DRAFTS)]);
  const postsOf = async (episode: string) =>
    (await pool.query("SELECT id, state, account_id, account_name, post_url FROM app.episode_post WHERE episode_id = $1 ORDER BY created_at, id", [episode])).rows as
      Array<{ id: string; state: string; account_id: string | null; account_name: string; post_url: string | null }>;
  const jobsOf = async (kind: string, environment = ids.world) =>
    (await pool.query("SELECT id, payload, status FROM app.pending_work WHERE environment_id = $1 AND kind = $2", [environment, kind])).rows;
  /** Puts a post straight into a state, as the database owner. */
  const force = (post: string, state: string, extra = "") =>
    pool.query(`UPDATE app.episode_post SET state = $2 ${extra} WHERE id = $1`, [post, state]);

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 4 });
    runner = new PgTenantTransactionRunner(pool);
    await cleanup();
    await pool.query("DELETE FROM app.membership WHERE user_id = ANY($1)", [[ids.operator, ids.observer]]);
    await pool.query("DELETE FROM app.app_user WHERE id = ANY($1)", [[ids.operator, ids.observer]]);
    await pool.query("INSERT INTO app.environment (id, organization_id, name) VALUES ($1, $3, 'Social test world'), ($2, $3, 'Social test other') ON CONFLICT DO NOTHING",
      [ids.world, ids.other, seed.organization]);
    for (const world of [ids.world, ids.other]) {
      await pool.query("INSERT INTO app.service_principal_environment (organization_id, service_principal_id, environment_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
        [seed.organization, seed.agent, world]);
    }
    await pool.query("INSERT INTO app.app_user (id, auth_subject) VALUES ($1, 'social test operator'), ($2, 'social test observer')", [ids.operator, ids.observer]);
    await pool.query("INSERT INTO app.membership (organization_id, user_id, role) VALUES ($1, $2, 'operator'), ($1, $3, 'observer')",
      [seed.organization, ids.operator, ids.observer]);
  });

  beforeEach(cleanup);

  afterAll(async () => {
    await cleanup();
    await pool.query("DELETE FROM app.service_principal_environment WHERE environment_id = ANY($1)", [[ids.world, ids.other]]);
    await pool.query("DELETE FROM app.membership WHERE user_id = ANY($1)", [[ids.operator, ids.observer]]);
    await pool.query("DELETE FROM app.app_user WHERE id = ANY($1)", [[ids.operator, ids.observer]]);
    await pool.query("DELETE FROM app.environment WHERE id = ANY($1)", [[ids.world, ids.other]]);
    await pool.end();
  });

  describe("the login", () => {
    it("is unreadable to a signed-in user, an operator and the episode task, directly or through a function", async () => {
      const account = await connect();
      const select = "SELECT credential_ciphertext FROM app.social_account";
      const call = "SELECT app.read_social_credential($1, $2)";
      for (const context of [owner("tenant_read"), owner("social_account_manage"), operator("episode_review"), agent("episode_write")]) {
        expect(await refusal(context, select), JSON.stringify(context)).toBe("42501");
        expect(await refusal(context, "SELECT * FROM app.social_account"), JSON.stringify(context)).toBe("42501");
        expect(await refusal(context, call, [ids.world, account]), JSON.stringify(context)).toBe("42501");
      }
      expect(await refusal(owner("tenant_read"), "SELECT id, account_name, post_mode, status FROM app.social_account")).toBe("");
    });

    it("is given to the posting worker for its own World only", async () => {
      const account = await connect();
      const row = await one<{ sealed: Buffer }>(agent("social_post"), "SELECT app.read_social_credential($1, $2) AS sealed", [ids.world, account]);
      expect(row.sealed.equals(SECRET)).toBe(true);
      expect(await refusal(agent("social_post"), "SELECT app.read_social_credential($1, $2)", [ids.other, account])).toBe("42501");
      expect(await refusal(owner("social_post"), "SELECT app.read_social_credential($1, $2)", [ids.world, account])).toBe("42501");
    });

    it("lets no runtime role insert, update or delete an account, a post or a connect state directly", async () => {
      const account = await connect();
      const episode = await newEpisode();
      await makePosts(episode);
      for (const sql of [
        "UPDATE app.social_account SET post_mode = 'auto'", "DELETE FROM app.social_account",
        "UPDATE app.episode_post SET state = 'posted'", "DELETE FROM app.episode_post",
        "SELECT 1 FROM app.social_connect_state",
      ]) {
        expect(await refusal(owner("social_account_manage"), sql), sql).toBe("42501");
        expect(await refusal(agent("social_post"), sql), sql).toBe("42501");
      }
      expect(account).toBeTruthy();
    });
  });

  describe("who may change what", () => {
    it("lets only the owner save, set the mode of, or delete an account", async () => {
      const save = "SELECT app.save_social_account($1, 'instagram', 'name', $2, now(), null, null)";
      for (const context of [operator("social_account_manage"), observer("social_account_manage"), agent("social_account_manage"), owner("tenant_admin")]) {
        expect(await refusal(context, save, [ids.world, SECRET]), JSON.stringify(context)).toBe("42501");
      }
      const account = await connect();
      for (const context of [operator("social_account_manage"), observer("social_account_manage")]) {
        expect(await refusal(context, "SELECT app.set_social_post_mode($1, $2, 'auto')", [ids.world, account])).toBe("42501");
        expect(await refusal(context, "SELECT app.delete_social_account($1, $2)", [ids.world, account])).toBe("42501");
      }
      expect(await refusal(owner("social_account_manage"), "SELECT app.set_social_post_mode($1, $2, 'sometimes')", [ids.world, account])).toBe("22023");
      expect(await refusal(owner("social_account_manage"), "SELECT app.set_social_post_mode($1, $2, 'auto')", [ids.world, account])).toBe("");
      expect((await pool.query("SELECT post_mode FROM app.social_account WHERE id = $1", [account])).rows[0].post_mode).toBe("auto");
      expect(await refusal(owner("social_account_manage"), "SELECT app.delete_social_account($1, $2)", [ids.world, account])).toBe("");
    });

    it("lets an operator edit and approve a post, and refuses a member who is neither", async () => {
      await connect();
      const episode = await newEpisode();
      await makePosts(episode);
      const [post] = await postsOf(episode);
      expect(await refusal(observer("episode_review"), "SELECT app.edit_episode_post($1, $2, 'x', '{}')", [ids.world, post!.id])).toBe("42501");
      expect(await refusal(observer("episode_review"), "SELECT app.approve_episode_post($1, $2)", [ids.world, post!.id])).toBe("42501");
      expect(await refusal(agent("episode_write"), "SELECT app.approve_episode_post($1, $2)", [ids.world, post!.id])).toBe("42501");
      expect(await refusal(operator("tenant_read"), "SELECT app.approve_episode_post($1, $2)", [ids.world, post!.id])).toBe("42501");
      expect(await refusal(operator("episode_review"), "SELECT app.edit_episode_post($1, $2, 'New caption', ARRAY['#a'])", [ids.world, post!.id])).toBe("");
      expect(await refusal(operator("episode_review"), "SELECT app.approve_episode_post($1, $2)", [ids.world, post!.id])).toBe("");
      const row = (await pool.query("SELECT state, caption, hashtags FROM app.episode_post WHERE id = $1", [post!.id])).rows[0];
      expect(row).toEqual({ state: "queued", caption: "New caption", hashtags: ["#a"] });
      expect(await jobsOf("social_post")).toHaveLength(1);
      // A queued post is no longer editable.
      expect(await refusal(operator("episode_review"), "SELECT app.edit_episode_post($1, $2, 'Later', '{}')", [ids.world, post!.id])).toBe("P0002");
    });
  });

  describe("making posts", () => {
    it("makes `waiting` for Ask, and `queued` with one job for Auto, and nothing the second time", async () => {
      const account = await connect("ask");
      const first = await newEpisode();
      expect((await makePosts(first)).made).toBe(1);
      expect((await postsOf(first)).map((post) => post.state)).toEqual(["waiting"]);
      expect(await jobsOf("social_post")).toHaveLength(0);
      expect((await makePosts(first)).made).toBe(0);
      expect(await postsOf(first)).toHaveLength(1);

      await as(owner("social_account_manage"), (c) => c.query("SELECT app.set_social_post_mode($1, $2, 'auto')", [ids.world, account]));
      const second = await newEpisode();
      expect((await makePosts(second)).made).toBe(1);
      const [post] = await postsOf(second);
      expect(post!.state).toBe("queued");
      const jobs = await jobsOf("social_post");
      expect(jobs).toHaveLength(1);
      expect(jobs[0].payload).toEqual({ postId: post!.id });
      expect((await makePosts(second)).made).toBe(0);
      expect(await jobsOf("social_post")).toHaveLength(1);
      // The first post's mode was fixed when it was made.
      expect((await postsOf(first))[0]!.state).toBe("waiting");
    });

    it("makes none for an episode that is not a draft, for a World with no account, or for a Platform with no draft", async () => {
      const rendering = await newEpisode("rendering");
      await connect();
      expect((await makePosts(rendering)).made).toBe(0);
      const other = await newEpisode("draft", ids.other);
      expect((await makePosts(other, ids.other)).made).toBe(0);
      const draft = await newEpisode();
      const none = await one<{ made: number }>(agent("episode_write"), "SELECT app.create_episode_posts($1, $2, '{}'::jsonb) AS made", [ids.world, draft]);
      expect(none.made).toBe(0);
      expect(await refusal(agent("episode_write"), "SELECT app.create_episode_posts($1, $2, '[]'::jsonb)", [ids.world, draft])).toBe("22023");
    });

    it("makes a `waiting` post for one account when a Reviewer asks, and refuses a second", async () => {
      const account = await connect("auto");
      const episode = await newEpisode("approved");
      const call = "SELECT app.create_manual_episode_post($1, $2, $3, $4::jsonb) AS id";
      const args = [ids.world, episode, account, JSON.stringify(DRAFTS.instagram)];
      expect(await refusal(observer("episode_review"), call, args)).toBe("42501");
      const made = await one<{ id: string }>(operator("episode_review"), call, args);
      expect((await postsOf(episode)).map((post) => [post.id, post.state])).toEqual([[made.id, "waiting"]]);
      expect(await jobsOf("social_post")).toHaveLength(0);
      expect(await refusal(operator("episode_review"), call, args)).toBe("23505");
      expect(await refusal(operator("episode_review"), call, [ids.world, await newEpisode("rendering"), account, args[3]])).toBe("P0002");
    });
  });

  describe("discarding and re-rendering through the episode repository", () => {
    const finished = { title: "Day", summary: "s", postText: "p", plan: {}, videoKey: "v/key.mp4", seconds: 20 };

    it("cancels waiting and queued posts on a discard, and touches no posted or posting one", async () => {
      await connect();
      const episode = await newEpisode();
      await makePosts(episode);
      const [waiting] = await postsOf(episode);
      const queued = await pool.query("INSERT INTO app.episode_post (organization_id, environment_id, episode_id, account_id, platform, account_name, state, caption, format) SELECT organization_id, environment_id, episode_id, NULL, platform, 'ex', 'queued', 'c', 'reel' FROM app.episode_post WHERE id = $1 RETURNING id", [waiting!.id]);
      const posted = await pool.query("INSERT INTO app.episode_post (organization_id, environment_id, episode_id, account_id, platform, account_name, state, caption, format) SELECT organization_id, environment_id, episode_id, NULL, platform, 'ex', 'posted', 'c', 'reel' FROM app.episode_post WHERE id = $1 RETURNING id", [waiting!.id]);
      const posting = await pool.query("INSERT INTO app.episode_post (organization_id, environment_id, episode_id, account_id, platform, account_name, state, caption, format) SELECT organization_id, environment_id, episode_id, NULL, platform, 'ex', 'posting', 'c', 'reel' FROM app.episode_post WHERE id = $1 RETURNING id", [waiting!.id]);
      const failed = await pool.query("INSERT INTO app.episode_post (organization_id, environment_id, episode_id, account_id, platform, account_name, state, caption, format) SELECT organization_id, environment_id, episode_id, NULL, platform, 'ex', 'failed', 'c', 'reel' FROM app.episode_post WHERE id = $1 RETURNING id", [waiting!.id]);
      await runner.run(operator("episode_review"), (repositories) => repositories.episodes.review(ids.world, episode, "discarded"));
      const states = Object.fromEntries((await postsOf(episode)).map((post) => [post.id, post.state]));
      expect(states[waiting!.id]).toBe("cancelled");
      expect(states[queued.rows[0].id]).toBe("cancelled");
      expect(states[posted.rows[0].id]).toBe("posted");
      expect(states[posting.rows[0].id]).toBe("posting");
      expect(states[failed.rows[0].id]).toBe("failed");
    });

    it("cancels failed posts too on a re-render, and the next finish makes a new post for each account that has none posted or posting", async () => {
      const account = await connect();
      const date = nextDate();
      const episode = await runner.run(agent("episode_write"), (repositories) => repositories.episodes.beginEpisode(ids.world, date));
      await runner.run(agent("episode_write"), (repositories) => repositories.episodes.finishEpisode(ids.world, episode, finished, DRAFTS));
      expect((await postsOf(episode)).map((post) => post.state)).toEqual(["waiting"]);
      const [first] = await postsOf(episode);
      await force(first!.id, "failed", ", failure_reason = 'x'");

      await runner.run(agent("episode_write"), (repositories) => repositories.episodes.beginEpisode(ids.world, date));
      expect((await postsOf(episode)).map((post) => post.state)).toEqual(["cancelled"]);
      await runner.run(agent("episode_write"), (repositories) => repositories.episodes.finishEpisode(ids.world, episode, finished, DRAFTS));
      expect((await postsOf(episode)).map((post) => post.state)).toEqual(["cancelled", "waiting"]);

      // A post that is already on the Platform keeps its place: no second post for that account.
      const [, live] = await postsOf(episode);
      await force(live!.id, "posted", ", post_url = 'https://example.test/p/1'");
      await runner.run(agent("episode_write"), (repositories) => repositories.episodes.beginEpisode(ids.world, date));
      await runner.run(agent("episode_write"), (repositories) => repositories.episodes.finishEpisode(ids.world, episode, finished, DRAFTS));
      expect((await postsOf(episode)).map((post) => post.state)).toEqual(["cancelled", "posted"]);
      expect(account).toBeTruthy();
    });

    it("makes no post when finishing without drafts, so existing callers are unchanged", async () => {
      await connect();
      const date = nextDate();
      const episode = await runner.run(agent("episode_write"), (repositories) => repositories.episodes.beginEpisode(ids.world, date));
      await runner.run(agent("episode_write"), (repositories) => repositories.episodes.finishEpisode(ids.world, episode, finished));
      expect(await postsOf(episode)).toEqual([]);
    });
  });

  describe("sending", () => {
    async function queuedPost(): Promise<{ post: string; episode: string }> {
      await connect("auto");
      const episode = await newEpisode();
      await makePosts(episode);
      return { post: (await postsOf(episode))[0]!.id, episode };
    }
    const start = (post: string, job: string) =>
      one<{ id: string | null }>(agent("social_post"), "SELECT app.start_episode_post($1, $2, $3) AS id", [ids.world, post, job]);

    it("starts a post once, and a second call returns nothing", async () => {
      const { post } = await queuedPost();
      const job = randomUUID();
      expect((await start(post, job)).id).toBe(post);
      expect((await start(post, randomUUID())).id).toBeNull();
      const row = (await pool.query("SELECT state, attempts, work_id, attempt_log FROM app.episode_post WHERE id = $1", [post])).rows[0];
      expect(row).toMatchObject({ state: "posting", attempts: 1, work_id: job });
      expect(row.attempt_log).toHaveLength(1);
      expect(await refusal(agent("episode_write"), "SELECT app.start_episode_post($1, $2, $3)", [ids.world, post, job])).toBe("42501");
    });

    it("awaits through the job that holds the post, and finishes only for the job that holds it", async () => {
      const { post } = await queuedPost();
      const job = randomUUID();
      await start(post, job);
      const deadline = new Date(Date.now() + 600_000);
      const stale = await one<{ job: string | null }>(agent("social_post"), "SELECT app.await_episode_post($1, $2, $3, 'ref-1', $4) AS job", [ids.world, post, randomUUID(), deadline]);
      expect(stale.job).toBeNull();
      const next = await one<{ job: string }>(agent("social_post"), "SELECT app.await_episode_post($1, $2, $3, 'ref-1', $4) AS job", [ids.world, post, job, deadline]);
      const checks = await jobsOf("social_post_check");
      expect(checks.map((item) => item.id)).toEqual([next.job]);
      expect((await pool.query("SELECT platform_ref, work_id FROM app.episode_post WHERE id = $1", [post])).rows[0]).toEqual({ platform_ref: "ref-1", work_id: next.job });

      const finish = (work: string, state: string) => one<{ finished: boolean }>(agent("social_post"),
        "SELECT app.finish_episode_post($1, $2, $3, $4, 'https://example.test/p/9', 'why', 'Private until the app is approved') AS finished", [ids.world, post, work, state]);
      expect((await finish(job, "posted")).finished).toBe(false);
      expect((await pool.query("SELECT state FROM app.episode_post WHERE id = $1", [post])).rows[0].state).toBe("posting");
      expect((await finish(next.job, "posted")).finished).toBe(true);
      const done = (await pool.query("SELECT state, post_url, failure_reason, visibility_note, attempt_log FROM app.episode_post WHERE id = $1", [post])).rows[0];
      expect(done).toMatchObject({ state: "posted", post_url: "https://example.test/p/9", failure_reason: null, visibility_note: "Private until the app is approved" });
      expect(done.attempt_log[0]).toHaveProperty("endedAt");
      expect((await finish(next.job, "failed")).finished).toBe(false);
      expect(await refusal(agent("social_post"), "SELECT app.finish_episode_post($1, $2, $3, 'queued', null, null, null)", [ids.world, post, next.job])).toBe("22023");
    });

    it("lets a Reviewer try a failed post again, which counts a second attempt", async () => {
      const { post } = await queuedPost();
      const job = randomUUID();
      await start(post, job);
      await as(agent("social_post"), (c) => c.query("SELECT app.finish_episode_post($1, $2, $3, 'failed', null, 'The Platform said no.', null)", [ids.world, post, job]));
      expect((await pool.query("SELECT state, failure_reason FROM app.episode_post WHERE id = $1", [post])).rows[0]).toEqual({ state: "failed", failure_reason: "The Platform said no." });
      await as(operator("episode_review"), (c) => c.query("SELECT app.approve_episode_post($1, $2)", [ids.world, post]));
      expect((await start(post, randomUUID())).id).toBe(post);
      expect((await pool.query("SELECT attempts FROM app.episode_post WHERE id = $1", [post])).rows[0].attempts).toBe(2);
      // A posted post cannot be approved again.
      await as(agent("social_post"), (c) => c.query("SELECT app.finish_episode_post($1, $2, (SELECT work_id FROM app.episode_post WHERE id = $2), 'posted', 'https://example.test/p/2', null, null)", [ids.world, post]));
      expect(await refusal(operator("episode_review"), "SELECT app.approve_episode_post($1, $2)", [ids.world, post])).toBe("P0002");
    });

    it("fails an interrupted post only when no live job holds it, and sends nothing", async () => {
      await connect("auto");
      const make = async (jobSql: string) => {
        const episode = await newEpisode();
        await makePosts(episode);
        const post = (await postsOf(episode))[0]!.id;
        const job = randomUUID();
        if (jobSql !== "") {
          await pool.query(`INSERT INTO app.pending_work (id, organization_id, environment_id, kind, status, claimed_at) VALUES ($1, $2, $3, 'social_post', ${jobSql})`,
            [job, seed.organization, ids.world]);
        }
        await start(post, job);
        return post;
      };
      const done = await make("'done', null");
      const failedJob = await make("'failed', null");
      const stale = await make("'running', now() - interval '10 minutes'");
      const missing = await make("");
      const live = await make("'running', now()");
      const waiting = await make("'pending', null");
      const before = (await jobsOf("social_post")).length;
      const failed = await one<{ failed: number }>(owner("tenant_read"), "SELECT app.fail_interrupted_posts() AS failed");
      expect(failed.failed).toBe(4);
      const states = Object.fromEntries((await pool.query("SELECT id, state, failure_reason FROM app.episode_post").then((r) => r.rows)).map((r) => [r.id, r]));
      for (const post of [done, failedJob, stale, missing]) {
        expect(states[post]).toMatchObject({ state: "failed", failure_reason: "Interrupted before the result was known. Check the account before trying again." });
      }
      expect(states[live].state).toBe("posting");
      expect(states[waiting].state).toBe("posting");
      expect((await jobsOf("social_post")).length).toBe(before);
    });
  });

  describe("connecting", () => {
    const hash = sha("nonce-1");
    const begin = (context = owner("social_account_manage"), world = ids.world, expires = "now() + interval '10 minutes'") =>
      as(context, (c) => c.query(`SELECT app.begin_social_connect($1, 'instagram', $2, ${expires})`, [world, hash]));
    const spend = (context = owner("social_account_manage"), world = ids.world, platform = "instagram") =>
      one<{ spent: boolean }>(context, "SELECT app.spend_social_connect_state($1, $2, $3) AS spent", [world, platform, hash]);

    it("spends a state once", async () => {
      await begin();
      expect((await spend()).spent).toBe(true);
      expect((await spend()).spent).toBe(false);
    });

    it("refuses another owner, another World, another Platform and an expired state, and lets only the owner begin", async () => {
      await begin();
      expect((await spend(owner("social_account_manage", ids.other), ids.other)).spent).toBe(false);
      expect((await spend(owner("social_account_manage"), ids.world, "threads")).spent).toBe(false);
      expect((await spend()).spent).toBe(true);
      const expiredHash = sha("nonce-2");
      await as(owner("social_account_manage"), (c) => c.query("SELECT app.begin_social_connect($1, 'instagram', $2, now() - interval '1 minute')", [ids.world, expiredHash]));
      expect((await one<{ spent: boolean }>(owner("social_account_manage"), "SELECT app.spend_social_connect_state($1, 'instagram', $2) AS spent", [ids.world, expiredHash])).spent).toBe(false);
      expect(await refusal(operator("social_account_manage"), "SELECT app.begin_social_connect($1, 'instagram', $2, now())", [ids.world, sha("x")])).toBe("42501");
      expect(await refusal(operator("social_account_manage"), "SELECT app.spend_social_connect_state($1, 'instagram', $2)", [ids.world, hash])).toBe("42501");
    });

    it("refuses a state started by a different owner", async () => {
      await begin();
      await pool.query("UPDATE app.social_connect_state SET user_id = $1", [ids.operator]);
      expect((await spend()).spent).toBe(false);
    });

    it("cleans out sign-ins that expired more than a day ago", async () => {
      await begin(owner("social_account_manage"), ids.world, "now() - interval '2 days'");
      await as(owner("social_account_manage"), (c) => c.query("SELECT app.begin_social_connect($1, 'instagram', $2, now() + interval '1 hour')", [ids.world, sha("fresh")]));
      const removed = await one<{ removed: number }>(owner("tenant_read"), "SELECT app.clean_social_connect_states() AS removed");
      expect(removed.removed).toBe(1);
      expect((await pool.query("SELECT count(*)::int AS n FROM app.social_connect_state")).rows[0].n).toBe(1);
    });
  });

  describe("disconnecting", () => {
    it("deletes the login, cancels waiting and queued posts, and keeps posted and failed ones with their link and name", async () => {
      const account = await connect();
      const episodes = [await newEpisode(), await newEpisode(), await newEpisode(), await newEpisode()];
      for (const episode of episodes) await makePosts(episode);
      const [a, b, c, d] = await Promise.all(episodes.map(async (episode) => (await postsOf(episode))[0]!.id));
      await force(b!, "queued");
      await force(c!, "posted", ", post_url = 'https://example.test/p/3'");
      await force(d!, "failed", ", failure_reason = 'no'");
      await as(owner("social_account_manage"), (client) => client.query("SELECT app.delete_social_account($1, $2)", [ids.world, account]));
      expect((await pool.query("SELECT count(*)::int AS n FROM app.social_account")).rows[0].n).toBe(0);
      const rows = Object.fromEntries((await pool.query("SELECT id, state, account_id, account_name, post_url FROM app.episode_post").then((r) => r.rows)).map((r) => [r.id, r]));
      expect(rows[a!]).toMatchObject({ state: "cancelled", account_id: null });
      expect(rows[b!].state).toBe("cancelled");
      expect(rows[c!]).toMatchObject({ state: "posted", post_url: "https://example.test/p/3", account_name: "moulder.at.home", account_id: null });
      expect(rows[d!]).toMatchObject({ state: "failed", account_name: "moulder.at.home" });
    });

    it("keeps the mode when the owner connects again, and makes the account connected", async () => {
      const account = await connect("auto");
      await as(agent("social_post"), (c) => c.query("SELECT app.update_social_credential($1, $2, null, null, null, null, 'needs_reconnect')", [ids.world, account]));
      expect((await pool.query("SELECT status, credential_ciphertext FROM app.social_account WHERE id = $1", [account])).rows[0]).toMatchObject({ status: "needs_reconnect" });
      expect(await connect("ask")).toBe(account);
      expect((await pool.query("SELECT status, post_mode FROM app.social_account WHERE id = $1", [account])).rows[0]).toEqual({ status: "connected", post_mode: "auto" });
    });
  });

  describe("renewing logins", () => {
    it("queues one job for each due account, none for one not due, and none again while it waits", async () => {
      const due = await connect();
      const later = await connect("ask", ids.other);
      await pool.query("UPDATE app.social_account SET refresh_due_at = now() - interval '1 hour' WHERE id = $1", [due]);
      expect((await one<{ queued: number }>(owner("tenant_read"), "SELECT app.social_refresh_due() AS queued")).queued).toBe(1);
      expect((await one<{ queued: number }>(owner("tenant_read"), "SELECT app.social_refresh_due() AS queued")).queued).toBe(0);
      const jobs = await jobsOf("social_refresh");
      expect(jobs).toHaveLength(1);
      expect(jobs[0].payload).toEqual({ accountId: due });
      expect(await jobsOf("social_refresh", ids.other)).toHaveLength(0);
      expect(later).toBeTruthy();
    });

    it("saves a refreshed login and keeps the old one when only the status changes", async () => {
      const account = await connect();
      const sealed = Buffer.from("refreshed-login");
      await as(agent("social_post"), (c) => c.query("SELECT app.update_social_credential($1, $2, $3, now(), now() + interval '60 days', now() + interval '50 days', 'connected')", [ids.world, account, sealed]));
      const read = () => one<{ sealed: Buffer }>(agent("social_post"), "SELECT app.read_social_credential($1, $2) AS sealed", [ids.world, account]);
      expect((await read()).sealed.equals(sealed)).toBe(true);
      await as(agent("social_post"), (c) => c.query("SELECT app.update_social_credential($1, $2, null, null, null, null, 'needs_reconnect')", [ids.world, account]));
      expect((await read()).sealed.equals(sealed)).toBe(true);
      expect(await refusal(agent("social_post"), "SELECT app.update_social_credential($1, $2, null, null, null, null, 'gone')", [ids.world, account])).toBe("22023");
    });
  });

  describe("other Worlds", () => {
    it("cannot see another World's accounts or posts, or act on them", async () => {
      const account = await connect("ask", ids.other);
      const episode = await newEpisode("draft", ids.other);
      await makePosts(episode, ids.other);
      const rows = await as(owner("tenant_read"), (c) => c.query("SELECT (SELECT count(*) FROM app.social_account) AS accounts, (SELECT count(*) FROM app.episode_post) AS posts"));
      expect(rows.rows[0]).toEqual({ accounts: "0", posts: "0" });
      const [post] = await postsOf(episode);
      expect(await refusal(owner("social_account_manage"), "SELECT app.set_social_post_mode($1, $2, 'auto')", [ids.other, account])).toBe("42501");
      expect(await refusal(owner("social_account_manage"), "SELECT app.set_social_post_mode($1, $2, 'auto')", [ids.world, account])).toBe("P0002");
      expect(await refusal(operator("episode_review"), "SELECT app.approve_episode_post($1, $2)", [ids.world, post!.id])).toBe("P0002");
      expect(await refusal(operator("episode_review"), "SELECT app.approve_episode_post($1, $2)", [ids.other, post!.id])).toBe("42501");
      expect(await refusal(agent("episode_write"), "SELECT app.create_episode_posts($1, $2, $3::jsonb)", [ids.other, episode, JSON.stringify(DRAFTS)])).toBe("42501");
    });
  });

  describe("the down migration", () => {
    it("restores the kind check and removes everything it added, in a transaction that is rolled back", async () => {
      const sql = readFileSync(new URL("../migrations/1762100000070_share_episodes.sql", import.meta.url), "utf8");
      const down = sql.split("-- Down Migration")[1];
      expect(down).toBeDefined();
      await connect();
      await pool.query("INSERT INTO app.pending_work (organization_id, environment_id, kind) VALUES ($1, $2, 'social_post')", [seed.organization, ids.world]);
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query("SET LOCAL lock_timeout = '10s'");
        // Jobs of kinds newer migrations added, which other test files leave behind, go first: this Down's check refuses them.
        await clearKindsTheDownDoesNotKnow(client, down!);
        await client.query(down!);
        expect((await client.query("SELECT count(*)::int AS n FROM app.pending_work WHERE kind LIKE 'social_%'")).rows[0].n).toBe(0);
        await expect(client.query("INSERT INTO app.pending_work (organization_id, environment_id, kind) VALUES ($1, $2, 'social_post')",
          [seed.organization, ids.world])).rejects.toThrow(/pending_work_kind_check/u);
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
      // The rollback left the migration in place.
      expect((await pool.query("SELECT to_regclass('app.episode_post') AS t")).rows[0].t).toBe("app.episode_post");
    });

    it("restores the kind check exactly as migration 059 has it", async () => {
      const read = (name: string) => readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8");
      const kinds = (sql: string) => [...(sql.split("-- Down Migration")[1] ?? "").matchAll(/CHECK \(kind IN \(([^)]*)\)\)/gu)].map((match) => match[1]!.replace(/\s+/gu, " "));
      const latest059 = [...read("1762100000059_general_actions.sql").split("-- Up Migration")[1]!.split("-- Down Migration")[0]!.matchAll(/CHECK \(kind IN \(([^)]*)\)\)/gu)]
        .map((match) => match[1]!.replace(/\s+/gu, " "));
      expect(kinds(read("1762100000070_share_episodes.sql"))).toEqual([latest059[latest059.length - 1]]);
    });
  });
});
