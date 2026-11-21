/**
 * The social account and post routes, through the real API and PostgreSQL, with a fake Platform. Runs only when
 * POSTGRES_TEST_DATABASE_URL is set (a throwaway database with the migrations applied). No real network call is made.
 */
import { randomBytes, randomUUID } from "node:crypto";

import { signState, socialKeysFrom } from "@dead-reckoning/application";
import { PostError, type Credential, type SocialPlatform } from "@dead-reckoning/episodes";
import { PgTenantTransactionRunner } from "@dead-reckoning/postgres";
import * as fc from "fast-check";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createApi } from "./app.js";
import { projectEpisode } from "./episodes.js";
import type { SocialServices } from "./social-services.js";
import { UserWorldsService, type MemberWorld, type SessionVerifier, type WorldDirectory } from "./user-worlds.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const seed = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  owner: "f3986a6d-7f37-4da6-aa4a-b0dc74d696dc",
  agent: "d504c891-d4d7-43ba-b30e-8fd9540f134b",
});
const ids = Object.freeze({
  world: "7f500000-0000-4000-8000-000000000a01",
  other: "7f500000-0000-4000-8000-000000000a02",
  operator: "7f500000-0000-4000-8000-000000000b01",
  observer: "7f500000-0000-4000-8000-000000000b02",
});
const LOGIN = "LONG-LOGIN-ABCDEFGHIJ";
const CLIENT_SECRET = "client-secret-xyz";
const keys = socialKeysFrom(randomBytes(32).toString("base64"));
const ORIGIN = "https://animates.test";

const users: Record<string, { userId: string; role: MemberWorld["role"] }> = {
  owner: { userId: seed.owner, role: "administrator" },
  operator: { userId: ids.operator, role: "operator" },
  observer: { userId: ids.observer, role: "observer" },
};

const credential: Credential = {
  accessToken: LOGIN, userId: "17841400000000001", issuedAt: new Date().toISOString(),
  expiresAt: new Date(Date.now() + 60 * 86_400_000).toISOString(),
};
let exchangeError: PostError | null = null;
const fakePlatform: SocialPlatform = {
  needs: { accountType: "A professional account", appApproval: "Standard access", charge: "None", link: "https://x.example/needs", checkedOn: "2026-11-21" },
  captionLimit: 2200, hashtagLimit: 30, format: "reel", refreshDueAt: () => null,
  authorizeUrl: (state, redirectUri) => `https://consent.example/authorize?state=${encodeURIComponent(state)}&redirect_uri=${encodeURIComponent(redirectUri)}`,
  exchange: async () => { if (exchangeError !== null) throw exchangeError; return { credential, accountName: "moulder.at.home" }; },
  refresh: async (value) => value, start: async () => ({ done: true }), check: async () => ({ done: true }),
};

describeDatabase("PostgreSQL: the social account and post routes", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;
  let available: boolean;

  const verifier: SessionVerifier = { verify: async (token) => {
    if (users[token] === undefined) throw new Error("bad token");
    return { subject: token };
  } };
  const directory: WorldDirectory = {
    listWorlds: async (subject) => {
      const user = users[subject];
      return user === undefined ? [] : [{
        userId: user.userId, organizationId: seed.organization, environmentId: ids.world, slug: "social-test", name: "Social test",
        description: null, experience: null, role: user.role, personal: false,
      }];
    },
    createWorld: async () => { throw new Error("unused"); },
  };
  const services: SocialServices = { keys, platform: () => (available ? fakePlatform : undefined) };
  const api = () => createApi({
    users: new UserWorldsService(verifier, directory, runner, {}, undefined, { services, publicOrigin: ORIGIN }),
  });

  async function call(who: string | null, method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: unknown) {
    const response = await api().inject({
      method, url: `/api/worlds/${ids.world}${url}`, ...(who === null ? {} : { headers: { authorization: `Bearer ${who}` } }),
      ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
    });
    // The routes answer with JSON this test reads field by field.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { status: response.statusCode, body: response.json() as Record<string, any>, text: response.body };
  }

  async function cleanup() {
    await pool.query("DELETE FROM app.episode_post WHERE environment_id = ANY($1)", [[ids.world, ids.other]]);
    await pool.query("DELETE FROM app.social_connect_state WHERE environment_id = ANY($1)", [[ids.world, ids.other]]);
    await pool.query("DELETE FROM app.social_account WHERE environment_id = ANY($1)", [[ids.world, ids.other]]);
    await pool.query("DELETE FROM app.pending_work WHERE environment_id = ANY($1)", [[ids.world, ids.other]]);
    await pool.query("DELETE FROM app.episode WHERE environment_id = ANY($1)", [[ids.world, ids.other]]);
  }
  let day = 0;
  async function episode(status = "draft", postText = "A deer came to the window.\n\n#DeadReckoning #Day6\n"): Promise<string> {
    const id = randomUUID();
    day += 1;
    await pool.query(`INSERT INTO app.episode (id, organization_id, environment_id, local_date, status, video_key, plan, title, post_text)
                      VALUES ($1, $2, $3, $4, $5, 'v/key.mp4', '{}'::jsonb, 'Day', $6)`, [id, seed.organization, ids.world, `2035-02-${String(day).padStart(2, "0")}`, status, postText]);
    return id;
  }
  /** Connects through the routes, as the owner. */
  async function connectAccount(mode?: "auto"): Promise<string> {
    const started = await call("owner", "GET", "/social/instagram/connect");
    const state = new URL(started.body.url).searchParams.get("state")!;
    const done = await call("owner", "POST", "/social/instagram/complete", { code: "the-code", state });
    expect(done.status).toBe(200);
    const id = done.body.platforms[0].account.id as string;
    if (mode === "auto") await call("owner", "PUT", `/social/${id}/mode`, { mode: "auto" });
    return id;
  }
  const accounts = async () => (await pool.query("SELECT id, account_name, post_mode, status FROM app.social_account WHERE environment_id = $1", [ids.world])).rows;
  const posts = async () => (await pool.query("SELECT id, state, caption, hashtags FROM app.episode_post WHERE environment_id = $1 ORDER BY created_at", [ids.world])).rows;
  const jobs = async () => (await pool.query("SELECT kind FROM app.pending_work WHERE environment_id = $1", [ids.world])).rows;
  const statusOf = async (episodeId: string) => (await pool.query("SELECT status FROM app.episode WHERE id = $1", [episodeId])).rows[0].status as string;

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 4 });
    runner = new PgTenantTransactionRunner(pool);
    await cleanup();
    await pool.query("DELETE FROM app.membership WHERE user_id = ANY($1)", [[ids.operator, ids.observer]]);
    await pool.query("DELETE FROM app.app_user WHERE id = ANY($1)", [[ids.operator, ids.observer]]);
    await pool.query("INSERT INTO app.environment (id, organization_id, name) VALUES ($1, $3, 'Social API world'), ($2, $3, 'Social API other') ON CONFLICT DO NOTHING", [ids.world, ids.other, seed.organization]);
    await pool.query("INSERT INTO app.app_user (id, auth_subject) VALUES ($1, 'social api operator'), ($2, 'social api observer')", [ids.operator, ids.observer]);
    await pool.query("INSERT INTO app.membership (organization_id, user_id, role) VALUES ($1, $2, 'operator'), ($1, $3, 'observer')", [seed.organization, ids.operator, ids.observer]);
  });
  beforeEach(async () => {
    await cleanup();
    available = true;
    exchangeError = null;
  });
  afterAll(async () => {
    await cleanup();
    await pool.query("DELETE FROM app.membership WHERE user_id = ANY($1)", [[ids.operator, ids.observer]]);
    await pool.query("DELETE FROM app.app_user WHERE id = ANY($1)", [[ids.operator, ids.observer]]);
    await pool.query("DELETE FROM app.environment WHERE id = ANY($1)", [[ids.world, ids.other]]);
    await pool.end();
  });

  describe("who may call each route", () => {
    it("shows the rows to every member and to nobody who is signed out", async () => {
      for (const who of ["owner", "operator", "observer"]) {
        const result = await call(who, "GET", "/social");
        expect(result.status, who).toBe(200);
        expect(result.body.platforms).toHaveLength(1);
        expect(result.body.platforms[0]).toMatchObject({ platform: "instagram", label: "Instagram", available: true, account: null, captionLimit: 2200 });
        expect(result.body.platforms[0].needs.checkedOn).toBeTruthy();
      }
      expect((await call(null, "GET", "/social")).status).toBe(401);
      expect((await call("stranger", "GET", "/social")).status).toBe(401);
    });

    it("lets only the owner connect, set the mode, and disconnect", async () => {
      for (const who of ["operator", "observer"]) {
        expect((await call(who, "GET", "/social/instagram/connect")).status, who).toBe(403);
        expect((await call(who, "POST", "/social/instagram/complete", { code: "c", state: "s" })).status, who).toBe(403);
      }
      expect((await call(null, "GET", "/social/instagram/connect")).status).toBe(401);
      const account = await connectAccount();
      for (const who of ["operator", "observer"]) {
        expect((await call(who, "PUT", `/social/${account}/mode`, { mode: "auto" })).status, who).toBe(403);
        expect((await call(who, "DELETE", `/social/${account}`)).status, who).toBe(403);
      }
      expect((await call(null, "PUT", `/social/${account}/mode`, { mode: "auto" })).status).toBe(401);
      expect((await accounts())[0]).toMatchObject({ post_mode: "ask" });
      expect((await call("owner", "PUT", `/social/${account}/mode`, { mode: "sometimes" })).status).toBe(400);
      const set = await call("owner", "PUT", `/social/${account}/mode`, { mode: "auto" });
      expect(set.status).toBe(200);
      expect(set.body.platforms[0].account).toMatchObject({ mode: "auto", status: "connected", name: "moulder.at.home" });
      expect((await call("owner", "DELETE", `/social/${account}`)).status).toBe(200);
      expect(await accounts()).toEqual([]);
    });

    it("refuses an unknown platform, and says Not available when the server has no key or app", async () => {
      expect((await call("owner", "GET", "/social/threads/connect")).status).toBe(404);
      available = false;
      const row = await call("owner", "GET", "/social");
      expect(row.body.platforms[0].available).toBe(false);
      const refused = await call("owner", "GET", "/social/instagram/connect");
      expect(refused.status).toBe(403);
      expect(refused.body.message).toMatch(/not available on this server/iu);
    });
  });

  describe("connecting (Requirements 1.3 to 1.5)", () => {
    it("connects: the consent address carries a signed state, and the return saves the account under its name", async () => {
      const started = await call("owner", "GET", "/social/instagram/connect");
      const url = new URL(started.body.url);
      expect(url.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/social/instagram/callback`);
      const done = await call("owner", "POST", "/social/instagram/complete", { code: "the-code", state: url.searchParams.get("state") });
      expect(done.body.platforms[0].account).toMatchObject({ name: "moulder.at.home", mode: "ask", status: "connected" });
      expect(await accounts()).toHaveLength(1);
    });

    async function stateFor(overrides: Record<string, unknown> = {}) {
      const started = await call("owner", "GET", "/social/instagram/connect");
      const real = new URL(started.body.url).searchParams.get("state")!;
      if (Object.keys(overrides).length === 0) return real;
      const payload = JSON.parse(Buffer.from(real.split(".")[0]!, "base64url").toString("utf8")) as Record<string, unknown>;
      return signState(keys, { ...payload, ...overrides });
    }

    it("refuses a state that is unsigned, old, already used, or for another World, user or Platform, and saves nothing", async () => {
      const bad: [string, string][] = [
        ["unsigned", "e30.bad-signature"],
        ["garbage", "not-a-state"],
        ["old", await stateFor({ expires: Date.now() - 1000 })],
        ["another World", await stateFor({ environmentId: ids.other })],
        ["another Platform", await stateFor({ platform: "threads" })],
        ["another user", await stateFor({ userId: ids.operator })],
      ];
      for (const [label, state] of bad) {
        const result = await call("owner", "POST", "/social/instagram/complete", { code: "the-code", state });
        expect(result.status, label).toBe(400);
        expect(result.body.message, label).toMatch(/not valid|run out/u);
      }
      expect((await call("owner", "POST", "/social/instagram/complete", { code: "the-code" })).status).toBe(400);
      expect(await accounts()).toEqual([]);

      const real = await stateFor();
      expect((await call("owner", "POST", "/social/instagram/complete", { code: "the-code", state: real })).status).toBe(200);
      await pool.query("DELETE FROM app.social_account");
      const replay = await call("owner", "POST", "/social/instagram/complete", { code: "the-code", state: real });
      expect(replay.status).toBe(400);
      expect(await accounts()).toEqual([]);
    });

    it("says why when the Platform refuses, in the Platform's words, and saves nothing", async () => {
      exchangeError = new PostError("refused", "This Instagram account is a personal account. Instagram only allows posting from a Business or Creator account.");
      const refused = await call("owner", "POST", "/social/instagram/complete", { code: "the-code", state: await stateFor() });
      expect(refused.status).toBe(400);
      expect(refused.body.message).toMatch(/Business or Creator/u);
      const consent = await call("owner", "POST", "/social/instagram/complete", { error: "access_denied", errorDescription: "The user denied your request", state: await stateFor() });
      expect(consent.status).toBe(400);
      expect(consent.body.message).toMatch(/did not allow it: The user denied your request/u);
      expect(await accounts()).toEqual([]);
    });

    it("replaces an account's login when it is connected again, and keeps its mode", async () => {
      const account = await connectAccount("auto");
      expect(await connectAccount()).toBe(account);
      expect((await accounts())[0]).toMatchObject({ post_mode: "auto", status: "connected" });
    });
  });

  describe("posts", () => {
    it("shows no posts for a World with no account, so the list is as it was", async () => {
      const id = await episode();
      const list = await call("operator", "GET", "/episodes");
      expect(list.status).toBe(200);
      const row = list.body.episodes.find((item: { id: string }) => item.id === id);
      expect(row).toBeDefined();
      expect("posts" in row).toBe(false);
      expect(Object.keys(projectEpisode({ id, localDate: "2035-01-01", dayNumber: 1, status: "approved", title: "t", summary: "s", postText: "p", videoKey: "k", seconds: 1, statusReason: null, updatedAt: new Date().toISOString() }))).not.toContain("posts");
    });

    it("makes a waiting post for Post this episode, and nothing else", async () => {
      const account = await connectAccount();
      const id = await episode("approved");
      expect((await call("observer", "POST", `/episodes/${id}/posts`, { accountId: account })).status).toBe(403);
      expect((await call(null, "POST", `/episodes/${id}/posts`, { accountId: account })).status).toBe(401);
      const made = await call("operator", "POST", `/episodes/${id}/posts`, { accountId: account });
      expect(made.status).toBe(200);
      expect(await posts()).toEqual([{ id: expect.any(String), state: "waiting", caption: "A deer came to the window.", hashtags: ["#DeadReckoning", "#Day6"] }]);
      expect(await jobs()).toEqual([]);
      expect(await statusOf(id)).toBe("approved");
      const shown = made.body.episodes.find((item: { id: string }) => item.id === id).posts[0];
      expect(shown).toMatchObject({ platform: "instagram", accountName: "moulder.at.home", state: "waiting", accountStatus: "connected", charLimit: 2200 });
      expect(shown.charsLeft).toBe(2200 - "A deer came to the window.\n\n#DeadReckoning #Day6".length);
      expect(shown).not.toHaveProperty("workId");
      expect(shown).not.toHaveProperty("platformRef");
      // A second one for the same episode and account is refused.
      expect((await call("operator", "POST", `/episodes/${id}/posts`, { accountId: account })).status).toBe(400);
    });

    it("lets an operator edit a waiting post, and refuses a caption over the limit without saving it", async () => {
      const account = await connectAccount();
      const id = await episode("approved");
      await call("owner", "POST", `/episodes/${id}/posts`, { accountId: account });
      const [post] = await posts();
      const url = `/episodes/${id}/posts/${post.id}`;
      expect((await call("observer", "PUT", url, { caption: "x", hashtags: [] })).status).toBe(403);
      const tooLong = await call("operator", "PUT", url, { caption: "x".repeat(2201), hashtags: [] });
      expect(tooLong.status).toBe(400);
      expect(tooLong.body.message).toMatch(/1 character over Instagram's limit of 2200/u);
      expect((await call("operator", "PUT", url, { caption: "x", hashtags: Array.from({ length: 31 }, (_, index) => `#t${index}`) })).body.message).toMatch(/30 hashtags/u);
      expect((await call("operator", "PUT", url, { caption: "x", hashtags: ["no-hash"] })).status).toBe(400);
      expect((await call("operator", "PUT", url, { caption: "  ", hashtags: [] })).status).toBe(400);
      expect((await posts())[0].caption).toBe("A deer came to the window.");
      const ok = await call("operator", "PUT", url, { caption: "New caption", hashtags: ["#a"] });
      expect(ok.status).toBe(200);
      expect((await posts())[0]).toMatchObject({ caption: "New caption", hashtags: ["#a"] });
      // A post of another episode is not found through this episode.
      const other = await episode("approved");
      expect((await call("operator", "PUT", `/episodes/${other}/posts/${post.id}`, { caption: "x", hashtags: [] })).status).toBe(404);
    });

    it("approves and queues a post together with its Draft episode, and a post on an approved episode without touching the episode", async () => {
      const account = await connectAccount();
      const draft = await episode("draft");
      await call("owner", "POST", `/episodes/${draft}/posts`, { accountId: account });
      const [post] = await posts();
      expect((await call("observer", "POST", `/episodes/${draft}/posts/${post.id}/approve`)).status).toBe(403);
      expect(await statusOf(draft)).toBe("draft");
      expect((await call("operator", "POST", `/episodes/${draft}/posts/${post.id}/approve`)).status).toBe(200);
      expect(await statusOf(draft)).toBe("approved");
      expect((await posts())[0].state).toBe("queued");
      expect(await jobs()).toEqual([{ kind: "social_post" }]);
    });

    it("offers Try again only on a failed post, and Don't post only before it goes out", async () => {
      const account = await connectAccount();
      const id = await episode("approved");
      await call("owner", "POST", `/episodes/${id}/posts`, { accountId: account });
      const [post] = await posts();
      const approve = `/episodes/${id}/posts/${post.id}/approve`;
      expect((await call("operator", "POST", approve)).status).toBe(200);
      // Queued: neither approve nor edit again.
      expect((await call("operator", "POST", approve)).status).toBe(400);
      expect((await call("operator", "PUT", `/episodes/${id}/posts/${post.id}`, { caption: "x", hashtags: [] })).status).toBe(400);
      for (const state of ["posting", "posted"]) {
        await pool.query("UPDATE app.episode_post SET state = $2 WHERE id = $1", [post.id, state]);
        expect((await call("operator", "POST", approve)).status, state).toBe(400);
        expect((await call("operator", "POST", `/episodes/${id}/posts/${post.id}/cancel`)).status, state).toBe(400);
      }
      await pool.query("UPDATE app.episode_post SET state = 'failed', failure_reason = 'no' WHERE id = $1", [post.id]);
      expect((await call("operator", "POST", approve)).status).toBe(200);
      expect((await posts())[0].state).toBe("queued");
      expect((await call("operator", "POST", `/episodes/${id}/posts/${post.id}/cancel`)).status).toBe(200);
      expect((await posts())[0].state).toBe("cancelled");
      expect((await call("observer", "POST", `/episodes/${id}/posts/${post.id}/cancel`)).status).toBe(403);
    });

    it("shows a member the posts and a link, with the account's state on each line", async () => {
      const account = await connectAccount();
      const id = await episode("approved");
      await call("owner", "POST", `/episodes/${id}/posts`, { accountId: account });
      await pool.query("UPDATE app.episode_post SET state = 'posted', post_url = 'https://www.instagram.com/reel/ABC123/'");
      await pool.query("UPDATE app.social_account SET status = 'needs_reconnect'");
      const list = await call("observer", "GET", "/episodes");
      const row = list.body.episodes.find((item: { id: string }) => item.id === id);
      expect(row.posts[0]).toMatchObject({ state: "posted", postUrl: "https://www.instagram.com/reel/ABC123/", accountStatus: "needs_reconnect" });
    });
  });

  // Property 7: No response from any social route, for any role, contains a login or a client secret.
  // Validates: Requirement 2.2
  describe("what the routes never say", () => {
    it("holds no login, client secret or sealed value in any response, for any role or order of calls", async () => {
      await fc.assert(fc.asyncProperty(
        fc.array(fc.tuple(fc.constantFrom("owner", "operator", "observer"), fc.constantFrom("connect", "list", "mode", "post", "episodes", "disconnect")), { maxLength: 8 }),
        async (steps) => {
          await cleanup();
          const id = await episode("approved");
          let account: string | null = null;
          for (const [who, step] of steps) {
            const results = [];
            if (step === "connect") {
              const started = await call(who, "GET", "/social/instagram/connect");
              results.push(started);
              if (who === "owner" && started.status === 200) {
                const state = new URL(started.body.url).searchParams.get("state")!;
                const done = await call(who, "POST", "/social/instagram/complete", { code: "the-code", state });
                results.push(done);
                account = done.body.platforms?.[0]?.account?.id ?? account;
              }
            } else if (step === "list") results.push(await call(who, "GET", "/social"));
            else if (step === "episodes") results.push(await call(who, "GET", "/episodes"));
            else if (step === "mode" && account !== null) results.push(await call(who, "PUT", `/social/${account}/mode`, { mode: "auto" }));
            else if (step === "post" && account !== null) results.push(await call(who, "POST", `/episodes/${id}/posts`, { accountId: account }));
            else if (step === "disconnect" && account !== null) { results.push(await call(who, "DELETE", `/social/${account}`)); if (who === "owner") account = null; }
            for (const result of results) {
              for (const secret of [LOGIN, CLIENT_SECRET, "credential_ciphertext", "credentialCiphertext", "accessToken", "access_token", "sealed"]) {
                expect(result.text, `${who} ${step}`).not.toContain(secret);
              }
            }
          }
        }), { numRuns: 12 });
    });
  });
});
