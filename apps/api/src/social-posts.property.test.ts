/**
 * Properties of the social account and post routes, through the real API and PostgreSQL, with a fake Platform. Runs only when
 * POSTGRES_TEST_DATABASE_URL is set (a throwaway database with the migrations applied). No real network call is made.
 */
import { randomBytes, randomUUID } from "node:crypto";

import { socialKeysFrom } from "@dead-reckoning/application";
import type { Credential, SocialPlatform } from "@dead-reckoning/episodes";
import { PgTenantTransactionRunner } from "@dead-reckoning/postgres";
import * as fc from "fast-check";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createApi } from "./app.js";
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
const fakePlatform: SocialPlatform = {
  needs: { accountType: "A professional account", appApproval: "Standard access", charge: "None", link: "https://x.example/needs", checkedOn: "2026-11-21" },
  captionLimit: 2200, hashtagLimit: 30, format: "reel", refreshDueAt: () => null,
  authorizeUrl: (state, redirectUri) => `https://consent.example/authorize?state=${encodeURIComponent(state)}&redirect_uri=${encodeURIComponent(redirectUri)}`,
  exchange: async () => ({ credential, accountName: "moulder.at.home" }),
  refresh: async (value) => value, start: async () => ({ done: true }), check: async () => ({ done: true }),
};

describeDatabase("PostgreSQL: the social account and post routes (properties)", () => {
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
  });
  afterAll(async () => {
    await cleanup();
    await pool.query("DELETE FROM app.membership WHERE user_id = ANY($1)", [[ids.operator, ids.observer]]);
    await pool.query("DELETE FROM app.app_user WHERE id = ANY($1)", [[ids.operator, ids.observer]]);
    await pool.query("DELETE FROM app.environment WHERE id = ANY($1)", [[ids.world, ids.other]]);
    await pool.end();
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
