/**
 * The handlers that send a post, check one and renew a login, against PostgreSQL with a fake Platform. Runs only when
 * POSTGRES_TEST_DATABASE_URL is set (a throwaway database with the migrations applied). No real network call is made.
 */
import { randomBytes, randomUUID } from "node:crypto";

import { socialKeysFrom, open, seal } from "@dead-reckoning/application";
import { PostError, type Credential, type SocialPlatform, type Step } from "@dead-reckoning/episodes";
import { PgTenantTransactionRunner, type ClaimedWork, type TenantTransactionRunner, type VerifiedPrincipalContext } from "@dead-reckoning/postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { socialWorkHandlers } from "./social-post-work.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const seed = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  owner: "f3986a6d-7f37-4da6-aa4a-b0dc74d696dc",
  agent: "d504c891-d4d7-43ba-b30e-8fd9540f134b",
});
const world = "7f400000-0000-4000-8000-000000000a01";
const LOGIN = "LONG-LOGIN-ABCDEFGHIJ";
const SIGNED = "https://signed.example/video.mp4?sig=SIGNED-SECRET";
const keys = socialKeysFrom(randomBytes(32).toString("base64"));
const scope = { environmentId: world, platform: "instagram" };

const as = (operation: string): VerifiedPrincipalContext => ({
  principalId: seed.agent, principalType: "background_agent", organizationId: seed.organization, environmentIds: [world], operation,
});
const owner = (operation: string): VerifiedPrincipalContext => ({
  principalId: seed.owner, principalType: "interactive_user", organizationRole: "administrator",
  organizationId: seed.organization, environmentIds: [world], operation,
});
const job = (kind: ClaimedWork["kind"], payload: Record<string, unknown>, id = randomUUID()): ClaimedWork => ({
  id, organizationId: seed.organization, environmentId: world, kind, payload, attempts: 1, agentPrincipalId: seed.agent,
});

type Script = {
  start: (input: { caption: string; videoUrl: (seconds: number) => Promise<string> }) => Promise<Step>;
  check: (ref: string) => Promise<Step>;
  refresh: (credential: Credential) => Promise<Credential>;
};

describeDatabase("PostgreSQL: sending posts (the handlers)", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;
  let logs: string[];
  let calls: string[];
  let clock: Date;
  let script: Script;

  const fresh = (token = LOGIN, expiresInMs: number | null = 50 * 86_400_000): Credential => ({
    accessToken: token, userId: "17841400000000001", issuedAt: new Date(clock.getTime() - 3 * 86_400_000).toISOString(),
    expiresAt: expiresInMs === null ? null : new Date(clock.getTime() + expiresInMs).toISOString(),
  });
  const adapter = (): SocialPlatform => ({
    needs: { accountType: "", appApproval: "", charge: "", link: "https://x.example", checkedOn: "2026-11-21" },
    captionLimit: 2200, hashtagLimit: 30, format: "reel",
    refreshDueAt: (credential) => (credential.expiresAt === null ? null : new Date(Date.parse(credential.expiresAt) - 10 * 86_400_000)),
    authorizeUrl: () => "https://x.example/authorize",
    exchange: async () => { throw new Error("not used"); },
    refresh: (credential) => { calls.push("refresh"); return script.refresh(credential); },
    start: ({ caption, videoUrl }) => { calls.push("start"); return script.start({ caption, videoUrl }); },
    check: ({ ref }) => { calls.push("check"); return script.check(ref); },
  });
  const handlersFor = (using: TenantTransactionRunner = runner, platform: SocialPlatform | null = adapter()) => socialWorkHandlers({
    runner: using, services: { keys, platform: () => platform ?? undefined }, media: { signedLink: async () => SIGNED }, now: () => clock, log: (line) => logs.push(line),
  });
  const send = (handlers: ReturnType<typeof handlersFor>, work: ClaimedWork) => handlers[work.kind]!(work, as);

  async function cleanup() {
    await pool.query("DELETE FROM app.episode_post WHERE environment_id = $1", [world]);
    await pool.query("DELETE FROM app.social_account WHERE environment_id = $1", [world]);
    await pool.query("DELETE FROM app.pending_work WHERE environment_id = $1", [world]);
    await pool.query("DELETE FROM app.episode WHERE environment_id = $1", [world]);
  }
  async function connect(credential: Credential = fresh(), status = "connected", dueAt: Date | null = null): Promise<string> {
    const id = await runner.run(owner("social_account_manage"), (repositories) => repositories.social.saveAccount({
      environmentId: world, platform: "instagram", accountName: "moulder.at.home",
      sealedCredential: seal(keys, scope, JSON.stringify(credential)), issuedAt: new Date(credential.issuedAt),
      expiresAt: credential.expiresAt === null ? null : new Date(credential.expiresAt), refreshDueAt: dueAt,
    }));
    if (status !== "connected") await pool.query("UPDATE app.social_account SET status = $2 WHERE id = $1", [id, status]);
    return id;
  }
  let day = 0;
  async function queuedPost(account: string, state = "queued"): Promise<string> {
    const episode = randomUUID();
    day += 1;
    await pool.query(`INSERT INTO app.episode (id, organization_id, environment_id, local_date, status, video_key, plan, title)
                      VALUES ($1, $2, $3, $4, 'draft', 'v/key.mp4', '{}'::jsonb, 'Day')`, [episode, seed.organization, world, `2033-01-${String(day).padStart(2, "0")}`]);
    const post = randomUUID();
    await pool.query(`INSERT INTO app.episode_post (id, organization_id, environment_id, episode_id, account_id, platform, account_name, state, caption, hashtags, format)
                      VALUES ($1, $2, $3, $4, $5, 'instagram', 'moulder.at.home', $6, 'A deer.', ARRAY['#DeadReckoning'], 'reel')`,
      [post, seed.organization, world, episode, account, state]);
    return post;
  }
  const postRow = async (id: string) => (await pool.query(
    "SELECT state, post_url, failure_reason, attempts, platform_ref, work_id, check_until, visibility_note FROM app.episode_post WHERE id = $1", [id])).rows[0];
  const accountRow = async (id: string) => (await pool.query("SELECT status, refresh_due_at FROM app.social_account WHERE id = $1", [id])).rows[0];
  const storedLogin = async (id: string) => {
    const sealed = await runner.run(as("social_post"), (repositories) => repositories.social.readCredential(world, id));
    return JSON.parse(open(keys, scope, sealed!)) as Credential;
  };
  const checkJobs = async () => (await pool.query("SELECT id, payload, status, run_after FROM app.pending_work WHERE environment_id = $1 AND kind = 'social_post_check' ORDER BY created_at", [world])).rows;

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 4 });
    runner = new PgTenantTransactionRunner(pool);
    await cleanup();
    await pool.query("INSERT INTO app.environment (id, organization_id, name) VALUES ($1, $2, 'Social work test world') ON CONFLICT DO NOTHING", [world, seed.organization]);
    await pool.query("INSERT INTO app.service_principal_environment (organization_id, service_principal_id, environment_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
      [seed.organization, seed.agent, world]);
  });
  beforeEach(async () => {
    await cleanup();
    logs = [];
    calls = [];
    clock = new Date();
    script = {
      start: async () => ({ done: true, postUrl: "https://www.instagram.com/reel/ABC123/" }),
      check: async () => ({ done: true, postUrl: "https://www.instagram.com/reel/ABC123/" }),
      refresh: async (credential) => ({ ...credential, accessToken: "REFRESHED-LOGIN-KLMNOP", issuedAt: clock.toISOString(), expiresAt: new Date(clock.getTime() + 60 * 86_400_000).toISOString() }),
    };
  });
  afterAll(async () => {
    await cleanup();
    await pool.query("DELETE FROM app.service_principal_environment WHERE environment_id = $1", [world]);
    await pool.query("DELETE FROM app.environment WHERE id = $1", [world]);
    await pool.end();
  });

  it("sends a queued post: queued, posting, posted with the link, and hands the Platform the caption and a signed link", async () => {
    const account = await connect();
    const post = await queuedPost(account);
    let given = { caption: "", link: "" };
    script.start = async ({ caption, videoUrl }) => {
      expect((await postRow(post)).state).toBe("posting");
      given = { caption, link: await videoUrl(900) };
      return { done: true, postUrl: "https://www.instagram.com/reel/ABC123/", visibilityNote: "Private until the app is approved" };
    };
    await send(handlersFor(), job("social_post", { postId: post }));
    expect(await postRow(post)).toMatchObject({
      state: "posted", post_url: "https://www.instagram.com/reel/ABC123/", attempts: 1, visibility_note: "Private until the app is approved", failure_reason: null,
    });
    expect(given).toEqual({ caption: "A deer.\n\n#DeadReckoning", link: SIGNED });
  });

  it("keeps a post posting while the Platform processes it, checks it again, and finishes it", async () => {
    const post = await queuedPost(await connect());
    script.start = async () => ({ done: false, ref: "container-1" });
    await send(handlersFor(), job("social_post", { postId: post }));
    const row = await postRow(post);
    expect(row).toMatchObject({ state: "posting", platform_ref: "container-1" });
    expect(Date.parse(row.check_until) - clock.getTime()).toBeGreaterThan(9 * 60_000);
    const [first] = await checkJobs();
    expect(first).toMatchObject({ payload: { postId: post } });
    expect(row.work_id).toBe(first.id);

    // Still processing: another check is queued, held by the new job.
    script.check = async (ref) => { expect(ref).toBe("container-1"); return { done: false, ref }; };
    await send(handlersFor(), job("social_post_check", { postId: post }, first.id));
    const jobs = await checkJobs();
    expect(jobs).toHaveLength(2);
    expect((await postRow(post)).work_id).toBe(jobs[1].id);

    script.check = async () => ({ done: true, postUrl: "https://www.instagram.com/reel/ABC123/" });
    await send(handlersFor(), job("social_post_check", { postId: post }, jobs[1].id));
    expect(await postRow(post)).toMatchObject({ state: "posted", post_url: "https://www.instagram.com/reel/ABC123/", platform_ref: null });
  });

  it("fails a post still processing at the deadline, and says so", async () => {
    const post = await queuedPost(await connect());
    script.start = async () => ({ done: false, ref: "container-1" });
    await send(handlersFor(), job("social_post", { postId: post }));
    const [pending] = await checkJobs();
    await pool.query("UPDATE app.episode_post SET check_until = now() - interval '1 minute' WHERE id = $1", [post]);
    script.check = async (ref) => ({ done: false, ref });
    await send(handlersFor(), job("social_post_check", { postId: post }, pending.id));
    expect(await postRow(post)).toMatchObject({ state: "failed", failure_reason: "Still processing at the platform after 10 minutes" });
  });

  it("ignores a check from a job that no longer holds the post", async () => {
    const post = await queuedPost(await connect());
    script.start = async () => ({ done: false, ref: "container-1" });
    await send(handlersFor(), job("social_post", { postId: post }));
    calls.length = 0;
    await send(handlersFor(), job("social_post_check", { postId: post }, randomUUID()));
    expect(calls).toEqual([]);
    expect((await postRow(post)).state).toBe("posting");
  });

  it("fails with the Platform's reason, counts the attempt, and leaves the account connected for a temporary error", async () => {
    const account = await connect();
    const post = await queuedPost(account);
    script.start = async () => { throw new PostError("temporary", "Instagram is busy or limiting requests: try later"); };
    await send(handlersFor(), job("social_post", { postId: post }));
    expect(await postRow(post)).toMatchObject({ state: "failed", failure_reason: "Instagram is busy or limiting requests: try later", attempts: 1 });
    expect((await accountRow(account)).status).toBe("connected");
  });

  it("names the app-not-approved refusal on the post", async () => {
    const post = await queuedPost(await connect());
    script.start = async () => { throw new PostError("not_approved", "Instagram says this app is not approved to post for this account: no"); };
    await send(handlersFor(), job("social_post", { postId: post }));
    expect((await postRow(post)).failure_reason).toMatch(/not approved/u);
  });

  it("renews a login that ends within 5 minutes before posting, and saves the new one", async () => {
    const account = await connect(fresh(LOGIN, 2 * 60_000));
    const post = await queuedPost(account);
    script.start = async () => ({ done: true, postUrl: "https://www.instagram.com/reel/ABC123/" });
    await send(handlersFor(), job("social_post", { postId: post }));
    expect(calls).toEqual(["refresh", "start"]);
    expect((await storedLogin(account)).accessToken).toBe("REFRESHED-LOGIN-KLMNOP");
    expect((await postRow(post)).state).toBe("posted");
  });

  it("marks the account Needs reconnecting and fails the post when a refresh says the login is gone", async () => {
    const account = await connect(fresh(LOGIN, 60_000));
    const post = await queuedPost(account);
    script.refresh = async () => { throw new PostError("login_dead", `Instagram says the login is no longer valid: ${LOGIN}`); };
    await send(handlersFor(), job("social_post", { postId: post }));
    expect(await postRow(post)).toMatchObject({ state: "failed", failure_reason: "This account needs to be connected again." });
    expect((await accountRow(account)).status).toBe("needs_reconnect");
    expect(calls).toEqual(["refresh"]);
  });

  it("leaves the account connected when a refresh fails for a temporary reason, and fails the post", async () => {
    const account = await connect(fresh(LOGIN, 60_000));
    const post = await queuedPost(account);
    script.refresh = async () => { throw new PostError("temporary", "Could not reach Instagram."); };
    await send(handlersFor(), job("social_post", { postId: post }));
    expect(await postRow(post)).toMatchObject({ state: "failed", failure_reason: "Could not reach Instagram." });
    expect((await accountRow(account)).status).toBe("connected");
  });

  it("renews a due login with no post, and marks the account when the login is gone", async () => {
    const account = await connect(fresh(LOGIN, 5 * 86_400_000), "connected", new Date(clock.getTime() - 3_600_000));
    await send(handlersFor(), job("social_refresh", { accountId: account }));
    expect(calls).toEqual(["refresh"]);
    expect((await storedLogin(account)).accessToken).toBe("REFRESHED-LOGIN-KLMNOP");
    expect(new Date((await accountRow(account)).refresh_due_at).getTime()).toBeGreaterThan(clock.getTime());

    calls.length = 0;
    await send(handlersFor(), job("social_refresh", { accountId: account }));
    expect(calls).toEqual([]);

    await pool.query("UPDATE app.social_account SET refresh_due_at = now() - interval '1 hour' WHERE id = $1", [account]);
    script.refresh = async () => { throw new PostError("login_dead", "gone"); };
    await send(handlersFor(), job("social_refresh", { accountId: account }));
    expect((await accountRow(account)).status).toBe("needs_reconnect");
  });

  it("leaves a due account alone after a temporary refresh failure, so the next check tries again", async () => {
    const account = await connect(fresh(LOGIN, 5 * 86_400_000), "connected", new Date(clock.getTime() - 3_600_000));
    script.refresh = async () => { throw new PostError("temporary", "Could not reach Instagram."); };
    await send(handlersFor(), job("social_refresh", { accountId: account }));
    const row = await accountRow(account);
    expect(row.status).toBe("connected");
    expect(new Date(row.refresh_due_at).getTime()).toBeLessThan(clock.getTime());
  });

  it("fails a queued post of an account that needs reconnecting, or is gone, without calling the Platform", async () => {
    const needs = await queuedPost(await connect(fresh(), "needs_reconnect"));
    await send(handlersFor(), job("social_post", { postId: needs }));
    expect(await postRow(needs)).toMatchObject({ state: "failed", failure_reason: "This account needs to be connected again." });

    const gone = await queuedPost(await connect(fresh(), "connected"));
    await pool.query("UPDATE app.episode_post SET account_id = NULL WHERE id = $1", [gone]);
    await send(handlersFor(), job("social_post", { postId: gone }));
    expect(await postRow(gone)).toMatchObject({ state: "failed", failure_reason: "This account needs to be connected again." });
    expect(calls).toEqual([]);
  });

  it("says Not available on this server when the Platform has no adapter", async () => {
    const post = await queuedPost(await connect());
    await send(handlersFor(runner, null), job("social_post", { postId: post }));
    expect(await postRow(post)).toMatchObject({ state: "failed", failure_reason: "Not available on this server" });
  });

  it("does nothing for a post that is posted, cancelled, or waiting", async () => {
    const account = await connect();
    for (const state of ["posted", "cancelled", "waiting", "failed"]) {
      const post = await queuedPost(account, state);
      await send(handlersFor(), job("social_post", { postId: post }));
      expect((await postRow(post)).state).toBe(state);
    }
    expect(calls).toEqual([]);
  });

  it("finishes the job even when the Platform adapter throws something unexpected, and keeps its text and the login out of the record", async () => {
    const post = await queuedPost(await connect());
    script.start = async ({ videoUrl }) => { await videoUrl(900); throw new Error(`boom ${LOGIN} ${SIGNED}`); };
    await expect(send(handlersFor(), job("social_post", { postId: post }))).resolves.toBeUndefined();
    const row = await postRow(post);
    expect(row.state).toBe("failed");
    expect(row.failure_reason).toBe("The post could not be sent. Check the account before trying again.");
    expect(JSON.stringify(row)).not.toContain(LOGIN);
    expect(logs.join("\n")).not.toContain(LOGIN);
    expect(logs.join("\n")).not.toContain("SIGNED-SECRET");
  });

  it("finishes the job even when the database fails, leaving the post for the interrupted check", async () => {
    const post = await queuedPost(await connect());
    let runs = 0;
    const flaky: TenantTransactionRunner = {
      run: async (context, work) => {
        runs += 1;
        // The start and the loads work; every later write fails, including the one that records a failure.
        if (runs > 2) throw new Error("database down");
        return runner.run(context, work);
      },
    };
    await expect(send(handlersFor(flaky), job("social_post", { postId: post }))).resolves.toBeUndefined();
    expect((await postRow(post)).state).toBe("posting");
    expect(logs.join("\n")).toContain("could not record the failure");
  });

  it("puts no login, signed link or stored value in a failure, a log line or the post", async () => {
    const account = await connect();
    const post = await queuedPost(account);
    script.start = async ({ videoUrl }) => {
      const link = await videoUrl(900);
      throw new PostError("refused", `Instagram refused ${link} for ${LOGIN}`);
    };
    await send(handlersFor(), job("social_post", { postId: post }));
    const everything = JSON.stringify(await postRow(post)) + logs.join("\n");
    expect(everything).not.toContain(LOGIN);
    expect(everything).not.toContain("SIGNED-SECRET");
    const sealed = await runner.run(as("social_post"), (repositories) => repositories.social.readCredential(world, account));
    expect(sealed!.toString("latin1")).not.toContain(LOGIN);
  });
});
