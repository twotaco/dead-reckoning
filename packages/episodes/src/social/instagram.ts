import { PostError, type Credential, type SocialPlatform, type Step } from "./platform.js";
import { PLATFORMS } from "./platforms.js";

/**
 * Instagram API with Instagram Login, over `fetch`, with no dependency. Endpoints and fields are from Meta's
 * documentation as read on 2026-11-21 (see platforms.ts). Requests carry the login in an Authorization header
 * where Instagram accepts it; the two login endpoints take it in the query string, so no error here ever carries
 * a request URL, and every reason is scrubbed of the secrets the call held.
 *
 * shortcut: the numeric error codes below come from Meta's error reference as remembered when this was written,
 * and the daily-limit subcode in particular is unconfirmed. Check them against a real answer in task 7.
 */

const API = "https://graph.instagram.com";
const VERSION = "v27.0";
const SCOPE = "instagram_business_basic,instagram_business_content_publish";
const DAY_MS = 86_400_000;
/** How long the link to the video stays valid: enough for Instagram to fetch it. */
const VIDEO_LINK_SECONDS = 15 * 60;
/** Instagram's own answer for a login that is gone. */
const LOGIN_DEAD_CODE = 190;
/** Rate and load answers: try again later. */
const TEMPORARY_CODES = new Set([1, 2, 4, 9, 17, 32, 341, 613]);
/** "The app may not do this": permission errors (10, and 200 to 299). */
const isPermissionCode = (code: number) => code === 10 || (code >= 200 && code <= 299);
/** Instagram's subcode for the daily publishing limit. */
const DAILY_LIMIT_SUBCODE = 2207042;
const REMOVED = "[secret removed]";

export type InstagramConfig = Readonly<{
  clientId: string;
  clientSecret: string;
  fetch?: typeof fetch;
  now?: () => Date;
}>;

type Json = Record<string, unknown>;
const asRecord = (value: unknown): Json | null =>
  (typeof value === "object" && value !== null && !Array.isArray(value) ? value as Json : null);
const text = (record: Json, key: string): string | null =>
  (typeof record[key] === "string" && record[key] !== "" ? record[key] as string : null);

/** Removes the secrets the call held, any address (a Platform message can repeat the request URL, token and all), and any token query. */
function scrub(value: string, secrets: readonly string[]): string {
  return secrets.filter((secret) => secret !== "").reduce((out, secret) =>
    out.split(secret).join(REMOVED).split(encodeURIComponent(secret)).join(REMOVED), value)
    .replace(/https?:\/\/\S*/giu, "[link removed]")
    .replace(/access_token=\S*/giu, REMOVED)
    .replace(/client_secret=\S*/giu, REMOVED);
}

export function createInstagramPlatform(config: InstagramConfig): SocialPlatform {
  const doFetch = config.fetch ?? fetch;
  const now = config.now ?? (() => new Date());
  const facts = PLATFORMS.instagram;

  /** One request. Returns the JSON body of a good answer, or throws a PostError. */
  async function call(
    method: "GET" | "POST", url: string, secrets: readonly string[],
    options: Readonly<{ login?: string; json?: Json; form?: Record<string, string> }> = {},
  ): Promise<Json> {
    const headers: Record<string, string> = {};
    let body: string | undefined;
    if (options.login !== undefined) headers.Authorization = `Bearer ${options.login}`;
    if (options.json !== undefined) { headers["Content-Type"] = "application/json"; body = JSON.stringify(options.json); }
    if (options.form !== undefined) { headers["Content-Type"] = "application/x-www-form-urlencoded"; body = new URLSearchParams(options.form).toString(); }
    let response: Response;
    try {
      response = await doFetch(url, { method, headers, ...(body === undefined ? {} : { body }) });
    } catch {
      // The failure text of a network error can hold the request URL, so none of it is kept.
      throw new PostError("temporary", "Could not reach Instagram.");
    }
    let parsed: unknown = null;
    try {
      parsed = await response.json();
    } catch {
      parsed = null;
    }
    const record = asRecord(parsed);
    const error = record === null ? null : asRecord(record.error);
    const flatMessage = record !== null && typeof record.error_message === "string" ? record.error_message : null;
    if (response.ok && error === null && flatMessage === null) return record ?? {};
    if (error === null && flatMessage === null) {
      const kind = response.status === 429 || response.status >= 500 ? "temporary" : "refused";
      throw new PostError(kind, `Instagram answered with status ${response.status}.`);
    }
    const code = typeof error?.code === "number" ? error.code : typeof record?.code === "number" ? record.code : null;
    const subcode = typeof error?.error_subcode === "number" ? error.error_subcode : null;
    const message = scrub(String(error?.error_user_msg ?? error?.message ?? flatMessage ?? "Instagram refused the request."), secrets);
    if (code === LOGIN_DEAD_CODE) throw new PostError("login_dead", `Instagram says the login is no longer valid: ${message}`);
    if (subcode === DAILY_LIMIT_SUBCODE) throw new PostError("refused", `Instagram's daily posting limit for this account was reached: ${message}`);
    if (code !== null && isPermissionCode(code)) {
      throw new PostError("not_approved", `Instagram says this app is not approved to post for this account: ${message}`);
    }
    if ((code !== null && TEMPORARY_CODES.has(code)) || response.status === 429 || response.status >= 500) {
      throw new PostError("temporary", `Instagram is busy or limiting requests: ${message}`);
    }
    // A reply of 200 that carries an error we do not know is temporary; a refusal with a 4xx status is the Platform's no.
    throw new PostError(response.ok ? "temporary" : "refused", message);
  }

  const credentialFrom = (record: Json, userId: string): Credential => {
    const access = text(record, "access_token");
    if (access === null) throw new PostError("temporary", "Instagram did not return a login.");
    const issued = now();
    const seconds = typeof record.expires_in === "number" ? record.expires_in : null;
    return {
      accessToken: access, userId, issuedAt: issued.toISOString(),
      expiresAt: seconds === null ? null : new Date(issued.getTime() + seconds * 1000).toISOString(),
    };
  };
  const datesOf = (credential: Credential) => ({
    issuedAt: new Date(credential.issuedAt), expiresAt: credential.expiresAt === null ? null : new Date(credential.expiresAt),
  });

  return {
    needs: facts.needs,
    captionLimit: facts.captionLimit,
    ...(facts.hashtagLimit === undefined ? {} : { hashtagLimit: facts.hashtagLimit }),
    format: facts.format,
    refreshDueAt: (credential) => facts.refreshDueAt(datesOf(credential)),

    authorizeUrl(state, redirectUri) {
      const query = new URLSearchParams({ client_id: config.clientId, redirect_uri: redirectUri, response_type: "code", scope: SCOPE, state });
      return `https://www.instagram.com/oauth/authorize?${query.toString()}`;
    },

    async exchange(code, redirectUri) {
      const secrets = [config.clientSecret, code];
      const short = await call("POST", "https://api.instagram.com/oauth/access_token", secrets, {
        form: { client_id: config.clientId, client_secret: config.clientSecret, grant_type: "authorization_code", redirect_uri: redirectUri, code },
      });
      const first = asRecord(Array.isArray(short.data) ? short.data[0] : short) ?? short;
      const shortLogin = text(first, "access_token");
      if (shortLogin === null) throw new PostError("refused", "Instagram did not return a login for that sign-in.");
      const granted = typeof first.permissions === "string" ? first.permissions : Array.isArray(first.permissions) ? first.permissions.join(",") : "";
      if (granted !== "" && !granted.split(",").includes("instagram_business_content_publish")) {
        throw new PostError("refused", "Instagram did not give permission to post. Connect again and allow posting.");
      }
      secrets.push(shortLogin);
      const query = new URLSearchParams({ grant_type: "ig_exchange_token", client_secret: config.clientSecret, access_token: shortLogin });
      const long = await call("GET", `${API}/access_token?${query.toString()}`, secrets);
      const longLogin = text(long, "access_token");
      if (longLogin !== null) secrets.push(longLogin);
      const me = await call("GET", `${API}/${VERSION}/me?fields=user_id,username,account_type`, secrets, { login: longLogin ?? shortLogin });
      const accountType = text(me, "account_type");
      if (accountType !== null && !["BUSINESS", "MEDIA_CREATOR"].includes(accountType.toUpperCase())) {
        throw new PostError("refused", "This Instagram account is a personal account. Instagram only allows posting from a Business or Creator account.");
      }
      const userId = text(me, "user_id") ?? text(first, "user_id") ?? String(first.user_id ?? "");
      const username = text(me, "username");
      if (userId === "" || username === null) throw new PostError("refused", "Instagram did not say which account this is.");
      return { credential: credentialFrom(long, userId), accountName: username };
    },

    async refresh(credential) {
      const age = now().getTime() - new Date(credential.issuedAt).getTime();
      if (age < DAY_MS) throw new PostError("temporary", "This login is under 24 hours old, and Instagram renews a login only after that.");
      const query = new URLSearchParams({ grant_type: "ig_refresh_token", access_token: credential.accessToken });
      const renewed = await call("GET", `${API}/refresh_access_token?${query.toString()}`, [credential.accessToken, config.clientSecret]);
      return credentialFrom(renewed, credential.userId);
    },

    async start({ credential, videoUrl, caption }) {
      const link = await videoUrl(VIDEO_LINK_SECONDS);
      const created = await call("POST", `${API}/${VERSION}/${credential.userId}/media`, [credential.accessToken, config.clientSecret, link], {
        login: credential.accessToken, json: { media_type: "REELS", video_url: link, caption },
      });
      const id = text(created, "id");
      if (id === null) throw new PostError("temporary", "Instagram did not confirm it has the video.");
      // Instagram processes the video after this call, so the next step is a check.
      return { done: false, ref: id };
    },

    async check({ credential, ref }): Promise<Step> {
      const secrets = [credential.accessToken, config.clientSecret];
      const status = await call("GET", `${API}/${VERSION}/${ref}?fields=status_code,status`, secrets, { login: credential.accessToken });
      const code = text(status, "status_code");
      if (code === "ERROR") {
        const why = text(status, "status");
        throw new PostError("refused", why === null ? "Instagram could not process the video." : `Instagram could not process the video: ${scrub(why, secrets)}`);
      }
      if (code === "EXPIRED") throw new PostError("refused", "Instagram dropped the video because it was not published within 24 hours.");
      // Already published (a retry after a lost answer): it is posted, and the status does not give its link.
      if (code === "PUBLISHED") return { done: true };
      if (code !== "FINISHED") return { done: false, ref };
      const published = await call("POST", `${API}/${VERSION}/${credential.userId}/media_publish`, secrets, {
        login: credential.accessToken, json: { creation_id: ref },
      });
      const mediaId = text(published, "id");
      if (mediaId === null) throw new PostError("temporary", "Instagram did not confirm the post.");
      // The link is only what Instagram gives. If it gives none, the post has none.
      const postUrl = await call("GET", `${API}/${VERSION}/${mediaId}?fields=permalink`, secrets, { login: credential.accessToken })
        .then((media) => text(media, "permalink"), () => null);
      return postUrl === null ? { done: true } : { done: true, postUrl };
    },
  };
}
