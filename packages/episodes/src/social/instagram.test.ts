import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { createInstagramPlatform } from "./instagram.js";
import { PostError, type Credential } from "./platform.js";

type Recorded = { status: number; body: unknown };
const fixtures = JSON.parse(readFileSync(new URL("./fixtures/instagram-responses.json", import.meta.url), "utf8")) as Record<string, Recorded>;
const fixture = (name: string): Recorded => {
  const found = fixtures[name];
  if (found === undefined) throw new Error(`no fixture ${name}`);
  return found;
};

const CLIENT_SECRET = "client-secret-xyz";
const SECRETS = ["LONG-LOGIN-ABCDEFGHIJ", "SHORT-LOGIN-1234567890", "REFRESHED-LOGIN-KLMNOP", CLIENT_SECRET, "the-auth-code"];
const NOW = new Date("2026-11-21T00:00:00Z");

type Request = { url: string; method: string; headers: Record<string, string>; body: string | undefined };

/** A fetch that answers from a list, in order, and records what was asked. */
function fakeFetch(...answers: (Recorded | Error)[]) {
  const requests: Request[] = [];
  const queue = [...answers];
  const fetchFn = (async (url: string | URL | Request, init?: RequestInit) => {
    requests.push({ url: String(url), method: init?.method ?? "GET", headers: (init?.headers ?? {}) as Record<string, string>, body: init?.body as string | undefined });
    const next = queue.shift();
    if (next === undefined) throw new Error("unexpected request");
    if (next instanceof Error) throw next;
    return new Response(JSON.stringify(next.body), { status: next.status, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  return { fetchFn, requests };
}
const adapter = (fetchFn: typeof fetch) =>
  createInstagramPlatform({ clientId: "app-1", clientSecret: CLIENT_SECRET, fetch: fetchFn, now: () => NOW });

const credential = (overrides: Partial<Credential> = {}): Credential => ({
  accessToken: "LONG-LOGIN-ABCDEFGHIJ", userId: "17841400000000001",
  issuedAt: new Date(NOW.getTime() - 3 * 86_400_000).toISOString(), expiresAt: new Date(NOW.getTime() + 57 * 86_400_000).toISOString(), ...overrides,
});

async function failure(run: Promise<unknown>): Promise<PostError> {
  try {
    await run;
  } catch (error) {
    expect(error).toBeInstanceOf(PostError);
    return error as PostError;
  }
  throw new Error("expected a PostError");
}
/** A reason holds no login, no client secret, no code and no request URL. */
function expectClean(error: PostError) {
  for (const secret of SECRETS) expect(error.reason).not.toContain(secret);
  expect(error.reason).not.toMatch(/https?:\/\//u);
  expect(error.reason).not.toContain("access_token=");
}

describe("the Instagram adapter: connecting", () => {
  it("builds the consent address with the publishing permission and the state", () => {
    const url = new URL(adapter(fakeFetch().fetchFn).authorizeUrl("signed.state", "https://animates.example/social/instagram/callback"));
    expect(url.origin + url.pathname).toBe("https://www.instagram.com/oauth/authorize");
    expect(url.searchParams.get("client_id")).toBe("app-1");
    expect(url.searchParams.get("state")).toBe("signed.state");
    expect(url.searchParams.get("scope")).toBe("instagram_business_basic,instagram_business_content_publish");
    expect(url.searchParams.get("redirect_uri")).toBe("https://animates.example/social/instagram/callback");
  });

  it("exchanges the code, swaps the short-lived login for the long-lived one, and reads the account name", async () => {
    const { fetchFn, requests } = fakeFetch(fixture("exchangeShort"), fixture("exchangeLong"), fixture("meBusiness"));
    const result = await adapter(fetchFn).exchange("the-auth-code", "https://animates.example/cb");
    expect(result.accountName).toBe("moulder.at.home");
    expect(result.credential).toEqual({
      accessToken: "LONG-LOGIN-ABCDEFGHIJ", userId: "17841400000000001", issuedAt: NOW.toISOString(),
      expiresAt: new Date(NOW.getTime() + 5183944 * 1000).toISOString(),
    });
    expect(requests.map((request) => request.url.split("?")[0])).toEqual([
      "https://api.instagram.com/oauth/access_token", "https://graph.instagram.com/access_token", "https://graph.instagram.com/v27.0/me",
    ]);
    expect(requests[0]!.body).toContain("grant_type=authorization_code");
    expect(requests[1]!.url).toContain("grant_type=ig_exchange_token");
    expect(requests[2]!.headers.Authorization).toBe("Bearer LONG-LOGIN-ABCDEFGHIJ");
  });

  it("refuses a code that was already used, with Instagram's words and no secret", async () => {
    const error = await failure(adapter(fakeFetch(fixture("codeUsed")).fetchFn).exchange("the-auth-code", "https://animates.example/cb"));
    expect(error.kind).toBe("refused");
    expect(error.reason).toContain("already used");
    expectClean(error);
  });

  it("refuses a sign-in that did not give permission to post, and saves no login", async () => {
    const { fetchFn, requests } = fakeFetch(fixture("exchangeShortNoPublish"));
    const error = await failure(adapter(fetchFn).exchange("the-auth-code", "https://animates.example/cb"));
    expect(error.kind).toBe("refused");
    expect(error.reason).toMatch(/permission to post/u);
    expect(requests).toHaveLength(1);
  });

  it("refuses an account type that cannot publish, in plain words", async () => {
    const error = await failure(adapter(fakeFetch(fixture("exchangeShort"), fixture("exchangeLong"), fixture("mePersonal")).fetchFn)
      .exchange("the-auth-code", "https://animates.example/cb"));
    expect(error.kind).toBe("refused");
    expect(error.reason).toMatch(/Business or Creator/u);
    expectClean(error);
  });
});

describe("the Instagram adapter: renewing", () => {
  it("renews a login that is old enough and returns the new one", async () => {
    const { fetchFn, requests } = fakeFetch(fixture("refreshOk"));
    const renewed = await adapter(fetchFn).refresh(credential());
    expect(renewed.accessToken).toBe("REFRESHED-LOGIN-KLMNOP");
    expect(renewed.userId).toBe("17841400000000001");
    expect(renewed.issuedAt).toBe(NOW.toISOString());
    expect(requests[0]!.url).toContain("grant_type=ig_refresh_token");
  });

  it("does not ask Instagram to renew a login under 24 hours old, and calls that temporary", async () => {
    const { fetchFn, requests } = fakeFetch();
    const error = await failure(adapter(fetchFn).refresh(credential({ issuedAt: new Date(NOW.getTime() - 3_600_000).toISOString() })));
    expect(error.kind).toBe("temporary");
    expect(error.reason).toMatch(/24 hours/u);
    expectClean(error);
    expect(requests).toHaveLength(0);
  });

  it("calls a revoked login login_dead (code 190), and keeps the login out of the reason", async () => {
    const error = await failure(adapter(fakeFetch(fixture("loginRevoked")).fetchFn).refresh(credential()));
    expect(error.kind).toBe("login_dead");
    expectClean(error);
  });

  it("says when the next renewal is due, from the Platform's rule", () => {
    const due = adapter(fakeFetch().fetchFn).refreshDueAt(credential({ issuedAt: NOW.toISOString(), expiresAt: new Date(NOW.getTime() + 60 * 86_400_000).toISOString() }));
    expect(due).toEqual(new Date(NOW.getTime() + 50 * 86_400_000));
  });
});

describe("the Instagram adapter: posting", () => {
  const videoUrl = async (seconds: number) => `https://bucket.example/video.mp4?sig=SIGNED&ttl=${seconds}`;

  it("creates a Reels container from the video link and returns at once with its id", async () => {
    const { fetchFn, requests } = fakeFetch(fixture("containerCreated"));
    const step = await adapter(fetchFn).start({ credential: credential(), videoUrl, caption: "A deer.\n\n#DeadReckoning" });
    expect(step).toEqual({ done: false, ref: "17900000000000001" });
    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toBe("https://graph.instagram.com/v27.0/17841400000000001/media");
    expect(requests[0]!.headers.Authorization).toBe("Bearer LONG-LOGIN-ABCDEFGHIJ");
    expect(JSON.parse(requests[0]!.body!)).toEqual({ media_type: "REELS", video_url: "https://bucket.example/video.mp4?sig=SIGNED&ttl=900", caption: "A deer.\n\n#DeadReckoning" });
  });

  it("makes one status call and says not done while the container is processing", async () => {
    const { fetchFn, requests } = fakeFetch(fixture("containerInProgress"));
    expect(await adapter(fetchFn).check({ credential: credential(), ref: "17900000000000001" })).toEqual({ done: false, ref: "17900000000000001" });
    expect(requests).toHaveLength(1);
  });

  it("publishes a finished container and returns the link Instagram gives", async () => {
    const { fetchFn, requests } = fakeFetch(fixture("containerFinished"), fixture("publishOk"), fixture("permalink"));
    const step = await adapter(fetchFn).check({ credential: credential(), ref: "17900000000000001" });
    expect(step).toEqual({ done: true, postUrl: "https://www.instagram.com/reel/ABC123/" });
    expect(JSON.parse(requests[1]!.body!)).toEqual({ creation_id: "17900000000000001" });
    expect(requests[1]!.url).toContain("/17841400000000001/media_publish");
  });

  it("returns no link when Instagram gives none, rather than making one up", async () => {
    const { fetchFn } = fakeFetch(fixture("containerFinished"), fixture("publishOk"), { status: 400, body: { error: { message: "no", code: 100 } } });
    expect(await adapter(fetchFn).check({ credential: credential(), ref: "17900000000000001" })).toEqual({ done: true });
  });

  it("does not publish twice when the container already says published", async () => {
    const { fetchFn, requests } = fakeFetch(fixture("containerPublished"));
    expect(await adapter(fetchFn).check({ credential: credential(), ref: "17900000000000001" })).toEqual({ done: true });
    expect(requests).toHaveLength(1);
  });

  it("refuses a container that failed processing, with Instagram's reason", async () => {
    const error = await failure(adapter(fakeFetch(fixture("containerError")).fetchFn).check({ credential: credential(), ref: "17900000000000001" }));
    expect(error.kind).toBe("refused");
    expect(error.reason).toContain("unsupported video format");
    expectClean(error);
  });

  it("calls a 429, a 5xx, a rate-limit code and a 200 with an unknown error body temporary", async () => {
    for (const name of ["rate429", "server500", "rateCode200", "unknownError200"]) {
      const error = await failure(adapter(fakeFetch(fixture(name)).fetchFn).start({ credential: credential(), videoUrl, caption: "x" }));
      expect(error.kind, name).toBe("temporary");
      expectClean(error);
    }
  });

  it("calls a network failure temporary and keeps its text, which can hold the request address, out", async () => {
    const error = await failure(adapter(fakeFetch(new Error("connect ECONNRESET https://graph.instagram.com/x?access_token=LONG-LOGIN-ABCDEFGHIJ")).fetchFn)
      .start({ credential: credential(), videoUrl, caption: "x" }));
    expect(error.kind).toBe("temporary");
    expectClean(error);
  });

  it("strips an address, and the login in its query, from a message that repeats the request", async () => {
    const error = await failure(adapter(fakeFetch(fixture("urlInMessage")).fetchFn).start({ credential: credential(), videoUrl, caption: "x" }));
    expect(error.kind).toBe("refused");
    expect(error.reason).toContain("Invalid parameter in");
    expect(error.reason).toContain("please retry");
    expect(error.reason).not.toContain("OTHER-LOGIN-QRSTUV");
    expect(error.reason).not.toContain("bucket.example");
    expect(error.reason).not.toContain("graph.instagram.com");
    expectClean(error);
  });

  it("names the app-not-approved case, and points the owner to what it needs", async () => {
    const error = await failure(adapter(fakeFetch(fixture("notApproved")).fetchFn).start({ credential: credential(), videoUrl, caption: "x" }));
    expect(error.kind).toBe("not_approved");
    expect(error.reason).toMatch(/not approved/u);
    expectClean(error);
  });

  it("refuses with a plain reason when the daily publishing limit is reached", async () => {
    const error = await failure(adapter(fakeFetch(fixture("containerFinished"), fixture("dailyLimit")).fetchFn).check({ credential: credential(), ref: "17900000000000001" }));
    expect(error.kind).toBe("refused");
    expect(error.reason).toMatch(/daily/u);
    expectClean(error);
  });

  it("never waits: no step sleeps or loops over the Platform", async () => {
    const { fetchFn, requests } = fakeFetch(fixture("containerInProgress"));
    const started = Date.now();
    await adapter(fetchFn).check({ credential: credential(), ref: "17900000000000001" });
    expect(Date.now() - started).toBeLessThan(500);
    expect(requests).toHaveLength(1);
  });

  it("offers no revoke, since Instagram has none", () => {
    expect(adapter(fakeFetch().fetchFn).revoke).toBeUndefined();
  });
});
