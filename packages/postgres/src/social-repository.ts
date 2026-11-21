import type { QueryResultRow } from "pg";

import type { PostDraft } from "./episode-repository.js";
import type { RepositoryTransactionClient } from "./repositories.js";
import type { VerifiedPrincipalContext } from "./transaction-runner.js";

export type SocialPlatformName = "instagram";
export type SocialAccountStatus = "connected" | "needs_reconnect";
export type PostMode = "ask" | "auto";
export type PostState = "waiting" | "queued" | "posting" | "posted" | "failed" | "cancelled";

/** An account as members see it. The sealed login is never part of it. */
export type SocialAccountRecord = Readonly<{
  id: string;
  platform: SocialPlatformName;
  accountName: string;
  postMode: PostMode;
  status: SocialAccountStatus;
  credentialExpiresAt: string | null;
  refreshDueAt: string | null;
  connectedAt: string;
}>;

export type EpisodePostRecord = Readonly<{
  id: string;
  episodeId: string;
  accountId: string | null;
  platform: SocialPlatformName;
  accountName: string;
  state: PostState;
  caption: string;
  hashtags: readonly string[];
  format: string;
  platformRef: string | null;
  workId: string | null;
  checkUntil: string | null;
  postUrl: string | null;
  failureReason: string | null;
  attempts: number;
  visibilityNote: string | null;
  updatedAt: string;
}>;

/** The sealed login and the dates the worker needs, read only by the posting worker. */
export type SaveAccountInput = Readonly<{
  environmentId: string;
  platform: SocialPlatformName;
  accountName: string;
  sealedCredential: Buffer;
  issuedAt: Date;
  expiresAt: Date | null;
  refreshDueAt: Date | null;
}>;

export type UpdateCredentialInput = Readonly<{
  environmentId: string;
  accountId: string;
  /** The new sealed login, or null to keep the old one (when only the status changes). */
  sealedCredential: Buffer | null;
  issuedAt: Date | null;
  expiresAt: Date | null;
  refreshDueAt: Date | null;
  status: SocialAccountStatus;
}>;

export type FinishPostInput = Readonly<{
  environmentId: string;
  postId: string;
  workId: string;
  state: "posted" | "failed";
  postUrl?: string | null;
  reason?: string | null;
  visibilityNote?: string | null;
}>;

type Row = QueryResultRow & Record<string, unknown>;

const ACCOUNT_COLUMNS = `id, platform, account_name, post_mode, status, credential_expires_at, refresh_due_at, connected_at`;
const POST_COLUMNS = `id, episode_id, account_id, platform, account_name, state, caption, hashtags, format, platform_ref,
  work_id, check_until, post_url, failure_reason, attempts, visibility_note, updated_at`;

/**
 * Connected accounts and the posts made for each episode. Every write is a definer function that checks the
 * caller's role and operation. Reads are limited by row security to the World, and the sealed login is not
 * selectable by the runtime role at all: only `readCredential` returns it, and only to the posting worker.
 */
export class PgSocialRepository {
  constructor(
    private readonly client: RepositoryTransactionClient,
    private readonly context: VerifiedPrincipalContext,
  ) {}

  async listAccounts(environmentId: string): Promise<readonly SocialAccountRecord[]> {
    if (!this.#inScope(environmentId)) return [];
    const result = await this.client.query<Row>(`
      SELECT ${ACCOUNT_COLUMNS} FROM app.social_account
      WHERE organization_id = $1 AND environment_id = $2 ORDER BY platform
    `, [this.context.organizationId, environmentId]);
    return result.rows.map(toAccount);
  }

  async findAccount(environmentId: string, accountId: string): Promise<SocialAccountRecord | null> {
    if (!this.#inScope(environmentId) || !isUuid(accountId)) return null;
    const result = await this.client.query<Row>(`
      SELECT ${ACCOUNT_COLUMNS} FROM app.social_account WHERE organization_id = $1 AND environment_id = $2 AND id = $3
    `, [this.context.organizationId, environmentId, accountId]);
    const row = result.rows[0];
    return row === undefined ? null : toAccount(row);
  }

  /** Every post of the given episodes, newest change first. */
  async listPosts(environmentId: string, episodeIds: readonly string[]): Promise<readonly EpisodePostRecord[]> {
    if (!this.#inScope(environmentId) || episodeIds.length === 0) return [];
    const result = await this.client.query<Row>(`
      SELECT ${POST_COLUMNS} FROM app.episode_post
      WHERE organization_id = $1 AND environment_id = $2 AND episode_id = ANY($3::uuid[])
      ORDER BY updated_at DESC, id
    `, [this.context.organizationId, environmentId, episodeIds]);
    return result.rows.map(toPost);
  }

  async findPost(environmentId: string, postId: string): Promise<EpisodePostRecord | null> {
    if (!this.#inScope(environmentId) || !isUuid(postId)) return null;
    const result = await this.client.query<Row>(`
      SELECT ${POST_COLUMNS} FROM app.episode_post WHERE organization_id = $1 AND environment_id = $2 AND id = $3
    `, [this.context.organizationId, environmentId, postId]);
    const row = result.rows[0];
    return row === undefined ? null : toPost(row);
  }

  // ── The owner's account calls ──────────────────────────────────────────────
  async beginConnect(environmentId: string, platform: SocialPlatformName, stateHash: Buffer, expiresAt: Date): Promise<void> {
    await this.client.query("SELECT app.begin_social_connect($1, $2, $3, $4)", [environmentId, platform, stateHash, expiresAt]);
  }

  /** True once for a sign-in this owner started for this World and Platform, unexpired and unspent. */
  async spendConnectState(environmentId: string, platform: SocialPlatformName, stateHash: Buffer): Promise<boolean> {
    const result = await this.client.query<Row>("SELECT app.spend_social_connect_state($1, $2, $3) AS spent",
      [environmentId, platform, stateHash]);
    return result.rows[0]?.spent === true;
  }

  async saveAccount(input: SaveAccountInput): Promise<string> {
    const result = await this.client.query<Row>("SELECT app.save_social_account($1, $2, $3, $4, $5, $6, $7) AS id", [
      input.environmentId, input.platform, input.accountName, input.sealedCredential, input.issuedAt, input.expiresAt, input.refreshDueAt,
    ]);
    return String(result.rows[0]?.id);
  }

  async setPostMode(environmentId: string, accountId: string, mode: PostMode): Promise<void> {
    await this.client.query("SELECT app.set_social_post_mode($1, $2, $3)", [environmentId, accountId, mode]);
  }

  async deleteAccount(environmentId: string, accountId: string): Promise<void> {
    await this.client.query("SELECT app.delete_social_account($1, $2)", [environmentId, accountId]);
  }

  // ── The worker's login calls ───────────────────────────────────────────────
  async readCredential(environmentId: string, accountId: string): Promise<Buffer | null> {
    const result = await this.client.query<Row>("SELECT app.read_social_credential($1, $2) AS sealed", [environmentId, accountId]);
    const sealed = result.rows[0]?.sealed;
    return Buffer.isBuffer(sealed) ? sealed : null;
  }

  async updateCredential(input: UpdateCredentialInput): Promise<void> {
    await this.client.query("SELECT app.update_social_credential($1, $2, $3, $4, $5, $6, $7)", [
      input.environmentId, input.accountId, input.sealedCredential, input.issuedAt, input.expiresAt, input.refreshDueAt, input.status,
    ]);
  }

  // ── Upkeep, for every World ────────────────────────────────────────────────
  async queueDueRefreshes(): Promise<number> {
    return Number((await this.client.query<Row>("SELECT app.social_refresh_due() AS queued")).rows[0]?.queued ?? 0);
  }

  async failInterruptedPosts(): Promise<number> {
    return Number((await this.client.query<Row>("SELECT app.fail_interrupted_posts() AS failed")).rows[0]?.failed ?? 0);
  }

  async cleanConnectStates(): Promise<number> {
    return Number((await this.client.query<Row>("SELECT app.clean_social_connect_states() AS removed")).rows[0]?.removed ?? 0);
  }

  // ── A Reviewer's post calls ────────────────────────────────────────────────
  /** "Post this episode": one `waiting` post for one account. */
  async createPost(environmentId: string, episodeId: string, accountId: string, draft: PostDraft): Promise<string> {
    const result = await this.client.query<Row>("SELECT app.create_manual_episode_post($1, $2, $3, $4::jsonb) AS id",
      [environmentId, episodeId, accountId, JSON.stringify(draft)]);
    return String(result.rows[0]?.id);
  }

  async editPost(environmentId: string, postId: string, caption: string, hashtags: readonly string[]): Promise<void> {
    await this.client.query("SELECT app.edit_episode_post($1, $2, $3, $4::text[])", [environmentId, postId, caption, hashtags]);
  }

  /** Post now, "Approve and post" and Try again: `waiting` or `failed` becomes `queued`. */
  async approvePost(environmentId: string, postId: string): Promise<void> {
    await this.client.query("SELECT app.approve_episode_post($1, $2)", [environmentId, postId]);
  }

  async cancelPost(environmentId: string, postId: string): Promise<void> {
    await this.client.query("SELECT app.cancel_episode_post($1, $2)", [environmentId, postId]);
  }

  // ── The worker's post calls ────────────────────────────────────────────────
  /** Moves `queued` to `posting` for this job. Returns false when the post was not `queued`, so only one caller sends. */
  async startPost(environmentId: string, postId: string, workId: string): Promise<boolean> {
    const result = await this.client.query<Row>("SELECT app.start_episode_post($1, $2, $3) AS id", [environmentId, postId, workId]);
    return result.rows[0]?.id != null;
  }

  /** Keeps `posting` and queues the next check. Returns the new job's id, or null when this job no longer holds the post. */
  async awaitPost(environmentId: string, postId: string, workId: string, platformRef: string, deadline: Date): Promise<string | null> {
    const result = await this.client.query<Row>("SELECT app.await_episode_post($1, $2, $3, $4, $5) AS job",
      [environmentId, postId, workId, platformRef, deadline]);
    const job = result.rows[0]?.job;
    return job == null ? null : String(job);
  }

  /** Ends `posting` as `posted` or `failed`. False when the job no longer holds the post. */
  async finishPost(input: FinishPostInput): Promise<boolean> {
    const result = await this.client.query<Row>("SELECT app.finish_episode_post($1, $2, $3, $4, $5, $6, $7) AS finished", [
      input.environmentId, input.postId, input.workId, input.state, input.postUrl ?? null, input.reason ?? null, input.visibilityNote ?? null,
    ]);
    return result.rows[0]?.finished === true;
  }

  #inScope(environmentId: string): boolean {
    return this.context.environmentIds.includes(environmentId);
  }
}

function toAccount(row: Row): SocialAccountRecord {
  return {
    id: String(row.id),
    platform: row.platform as SocialPlatformName,
    accountName: String(row.account_name),
    postMode: row.post_mode as PostMode,
    status: row.status as SocialAccountStatus,
    credentialExpiresAt: row.credential_expires_at == null ? null : iso(row.credential_expires_at),
    refreshDueAt: row.refresh_due_at == null ? null : iso(row.refresh_due_at),
    connectedAt: iso(row.connected_at),
  };
}

function toPost(row: Row): EpisodePostRecord {
  return {
    id: String(row.id),
    episodeId: String(row.episode_id),
    accountId: row.account_id == null ? null : String(row.account_id),
    platform: row.platform as SocialPlatformName,
    accountName: String(row.account_name),
    state: row.state as PostState,
    caption: String(row.caption),
    hashtags: Array.isArray(row.hashtags) ? row.hashtags.map(String) : [],
    format: String(row.format),
    platformRef: row.platform_ref == null ? null : String(row.platform_ref),
    workId: row.work_id == null ? null : String(row.work_id),
    checkUntil: row.check_until == null ? null : iso(row.check_until),
    postUrl: row.post_url == null ? null : String(row.post_url),
    failureReason: row.failure_reason == null ? null : String(row.failure_reason),
    attempts: Number(row.attempts),
    visibilityNote: row.visibility_note == null ? null : String(row.visibility_note),
    updatedAt: iso(row.updated_at),
  };
}

function iso(value: unknown): string {
  return value instanceof Date ? value.toISOString() : new Date(String(value)).toISOString();
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(value);
}
