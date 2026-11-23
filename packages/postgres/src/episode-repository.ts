import type { QueryResultRow } from "pg";

import { NOT_HEARD_SQL } from "./voice-repository.js";
import type { RepositoryTransactionClient } from "./repositories.js";
import type { VerifiedPrincipalContext } from "./transaction-runner.js";

export type EpisodeStatus = "rendering" | "draft" | "approved" | "discarded" | "failed" | "skipped";

export type DayMedia = Readonly<{
  id: string;
  kind: "still" | "clip";
  mimeType: string;
  objectKey: string;
  capturedAt: string | null;
}>;

/** Everything stored about one world's local day, for building an episode. */
export type DayRecords = Readonly<{
  environment: Readonly<{ id: string; organizationId: string; name: string; timeZone: string }>;
  observations: readonly Readonly<{
    id: string;
    at: string;
    providerAlias: string;
    observationType: string;
    fact: unknown;
    media: readonly DayMedia[];
  }>[];
  turns: readonly Readonly<{ id: string; at: string; inputKind: "genuine_physical" | "manual"; record: unknown }>[];
  mateNames: Readonly<Record<string, string>>;
  previousEpisodes: readonly Readonly<{ localDate: string; dayNumber: number; title: string; summary: string }>[];
}>;

export type EpisodeRecord = Readonly<{
  id: string;
  localDate: string;
  dayNumber: number | null;
  status: EpisodeStatus;
  title: string | null;
  summary: string | null;
  postText: string | null;
  videoKey: string | null;
  seconds: number | null;
  statusReason: string | null;
  updatedAt: string;
}>;

export type FinishedEpisode = Readonly<{
  title: string;
  summary: string;
  postText: string;
  plan: unknown;
  videoKey: string;
  seconds: number;
  /** The same as the `drafts` argument; given here, a caller's existing three-argument call keeps its shape. */
  drafts?: PostDrafts;
}>;

/** One Platform's draft of a post, as the episode task drafts it: caption, hashtags and format. */
export type PostDraft = Readonly<{ caption: string; hashtags: readonly string[]; format: string }>;

/** One draft for each Platform, keyed by the Platform's name. A World with no account on a Platform gets no post for it. */
export type PostDrafts = Readonly<Record<string, PostDraft>>;

export class EpisodeConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EpisodeConflictError";
  }
}

export interface EpisodeRepository {
  loadDay(environmentId: string, localDate: string): Promise<DayRecords | null>;
  /** Claims the date for a new render; refuses if that day's episode is already approved. */
  beginEpisode(environmentId: string, localDate: string): Promise<string>;
  /** `drafts` makes one post for each connected account, in the same transaction. None by default. */
  finishEpisode(environmentId: string, episodeId: string, episode: FinishedEpisode, drafts?: PostDrafts): Promise<EpisodeRecord>;
  endEpisode(environmentId: string, episodeId: string, status: "failed" | "skipped", reason: string): Promise<void>;
  list(environmentId: string, options?: Readonly<{ approvedOnly?: boolean }>): Promise<readonly EpisodeRecord[]>;
  find(environmentId: string, episodeId: string): Promise<EpisodeRecord | null>;
  review(environmentId: string, episodeId: string, status: "approved" | "discarded"): Promise<EpisodeRecord>;
}

type Row = QueryResultRow & Record<string, unknown>;

const EPISODE_COLUMNS = `id, local_date::text AS local_date, day_number, status, title, summary, post_text,
  video_key, seconds, status_reason, updated_at`;

export class PgEpisodeRepository implements EpisodeRepository {
  constructor(
    private readonly client: RepositoryTransactionClient,
    private readonly context: VerifiedPrincipalContext,
  ) {}

  async loadDay(environmentId: string, localDate: string): Promise<DayRecords | null> {
    if (!this.#inScope(environmentId) || !isDate(localDate)) return null;
    const org = this.context.organizationId;
    const environment = await this.client.query<Row>(`
      SELECT id, organization_id, name, time_zone FROM app.environment WHERE organization_id = $1 AND id = $2
    `, [org, environmentId]);
    const env = environment.rows[0];
    if (env === undefined) return null;
    const timeZone = String(env.time_zone);
    // The local day as a UTC range: [local midnight, next local midnight).
    const range = [org, environmentId, localDate, timeZone];
    const rangeSql = `>= ($3::date)::timestamp AT TIME ZONE $4 AND {col} < ($3::date + 1)::timestamp AT TIME ZONE $4`;

    const observations = await this.client.query<Row>(`
      SELECT o.id, o.received_at, o.observation_type, o.fact, o.media_ids, p.display_alias
      FROM app.observation AS o
      JOIN app.provider AS p
        ON p.id = o.provider_id AND p.organization_id = o.organization_id AND p.environment_id = o.environment_id
      WHERE o.organization_id = $1 AND o.environment_id = $2
        AND o.received_at ${rangeSql.replace("{col}", "o.received_at")}
        AND NOT EXISTS (SELECT 1 FROM app.provider_capability AS h
          WHERE h.provider_id = o.provider_id AND h.name = o.observation_type
            AND (h.hidden_by_owner OR (NOT h.owner_enabled AND h.kind IN ('read', 'query'))) AND h.removed_at IS NULL)
        -- What a board heard is for its own Mate only, never an episode, which may be made public.
        AND ${NOT_HEARD_SQL}
      ORDER BY o.received_at, o.id
    `, range);
    const mediaIds = observations.rows.flatMap((row) => (Array.isArray(row.media_ids) ? row.media_ids.map(String) : []));
    const media = mediaIds.length === 0 ? { rows: [] as Row[] } : await this.client.query<Row>(`
      SELECT id, media_kind, mime_type, object_key, captured_at
      FROM app.media_object
      WHERE organization_id = $1 AND environment_id = $2 AND status = 'available' AND id::text = ANY($3::text[])
        AND media_kind IN ('still', 'clip')
    `, [org, environmentId, mediaIds]);
    const mediaById = new Map(media.rows.map((row) => [String(row.id), {
      id: String(row.id),
      kind: row.media_kind === "clip" ? "clip" as const : "still" as const,
      mimeType: String(row.mime_type),
      objectKey: String(row.object_key),
      capturedAt: row.captured_at === null ? null : iso(row.captured_at),
    }]));

    const turns = await this.client.query<Row>(`
      SELECT id, created_at, input_kind, record
      FROM app.character_turn
      WHERE organization_id = $1 AND environment_id = $2
        AND created_at ${rangeSql.replace("{col}", "created_at")}
      ORDER BY created_at, id
    `, range);
    const mates = await this.client.query<Row>(
      "SELECT id, display_name FROM app.mate WHERE organization_id = $1", [org]);
    const previous = await this.client.query<Row>(`
      SELECT local_date::text AS local_date, day_number, title, summary
      FROM app.episode
      WHERE organization_id = $1 AND environment_id = $2 AND local_date < $3::date
        AND status IN ('draft', 'approved') AND day_number IS NOT NULL
      ORDER BY local_date DESC LIMIT 3
    `, [org, environmentId, localDate]);

    return {
      environment: { id: environmentId, organizationId: org, name: String(env.name), timeZone },
      observations: observations.rows.map((row) => ({
        id: String(row.id),
        at: iso(row.received_at),
        providerAlias: String(row.display_alias),
        observationType: String(row.observation_type),
        fact: row.fact,
        media: (Array.isArray(row.media_ids) ? row.media_ids.map(String) : [])
          .flatMap((id) => { const item = mediaById.get(id); return item ? [item] : []; }),
      })),
      turns: turns.rows.map((row) => ({
        id: String(row.id),
        at: iso(row.created_at),
        inputKind: row.input_kind === "genuine_physical" ? "genuine_physical" as const : "manual" as const,
        record: row.record,
      })),
      mateNames: Object.fromEntries(mates.rows.map((row) => [String(row.id), String(row.display_name)])),
      previousEpisodes: previous.rows.reverse().map((row) => ({
        localDate: String(row.local_date),
        dayNumber: Number(row.day_number),
        title: String(row.title ?? ""),
        summary: String(row.summary ?? ""),
      })),
    };
  }

  async beginEpisode(environmentId: string, localDate: string): Promise<string> {
    this.#assertScope(environmentId);
    if (!isDate(localDate)) throw new EpisodeConflictError("Episode date must be YYYY-MM-DD.");
    const result = await this.client.query<Row>(`
      INSERT INTO app.episode (organization_id, environment_id, local_date, status)
      VALUES ($1, $2, $3::date, 'rendering')
      ON CONFLICT (organization_id, environment_id, local_date) DO UPDATE SET
        status = 'rendering', status_reason = NULL, updated_at = now()
      WHERE app.episode.status <> 'approved'
      RETURNING id
    `, [this.context.organizationId, environmentId, localDate]);
    const id = result.rows[0]?.id;
    if (id === undefined) throw new EpisodeConflictError("That day's episode is already approved.");
    // The same episode goes back to rendering, so posts drafted for the old video are cancelled, failed ones too.
    await this.client.query("SELECT app.cancel_episode_posts($1, $2, true)", [environmentId, id]);
    return String(id);
  }

  async finishEpisode(environmentId: string, episodeId: string, episode: FinishedEpisode, draftsArgument?: PostDrafts): Promise<EpisodeRecord> {
    const drafts = draftsArgument ?? episode.drafts ?? {};
    this.#assertScope(environmentId);
    // Day numbers count only days that produced an episode.
    const result = await this.client.query<Row>(`
      UPDATE app.episode AS e SET
        status = 'draft', title = $4, summary = $5, post_text = $6, plan = $7::jsonb, video_key = $8, seconds = $9,
        status_reason = NULL, updated_at = now(),
        day_number = 1 + (
          SELECT count(*) FROM app.episode AS earlier
          WHERE earlier.organization_id = e.organization_id AND earlier.environment_id = e.environment_id
            AND earlier.local_date < e.local_date AND earlier.status IN ('draft', 'approved')
        )
      WHERE e.organization_id = $1 AND e.environment_id = $2 AND e.id = $3 AND e.status = 'rendering'
      RETURNING ${EPISODE_COLUMNS}
    `, [this.context.organizationId, environmentId, episodeId, episode.title, episode.summary, episode.postText,
      JSON.stringify(episode.plan), episode.videoKey, episode.seconds]);
    const row = result.rows[0];
    if (row === undefined) throw new EpisodeConflictError("The episode is no longer rendering.");
    if (Object.keys(drafts).length > 0) {
      await this.client.query("SELECT app.create_episode_posts($1, $2, $3::jsonb)", [environmentId, episodeId, JSON.stringify(drafts)]);
    }
    return toEpisode(row);
  }

  async endEpisode(environmentId: string, episodeId: string, status: "failed" | "skipped", reason: string): Promise<void> {
    this.#assertScope(environmentId);
    await this.client.query(`
      UPDATE app.episode SET status = $4, status_reason = left($5, 500), updated_at = now()
      WHERE organization_id = $1 AND environment_id = $2 AND id = $3 AND status = 'rendering'
    `, [this.context.organizationId, environmentId, episodeId, status, reason]);
  }

  async list(environmentId: string, options: Readonly<{ approvedOnly?: boolean }> = {}): Promise<readonly EpisodeRecord[]> {
    if (!this.#inScope(environmentId)) return [];
    const result = await this.client.query<Row>(`
      SELECT ${EPISODE_COLUMNS} FROM app.episode
      WHERE organization_id = $1 AND environment_id = $2 ${options.approvedOnly ? "AND status = 'approved'" : ""}
      ORDER BY local_date DESC LIMIT 60
    `, [this.context.organizationId, environmentId]);
    return result.rows.map(toEpisode);
  }

  async find(environmentId: string, episodeId: string): Promise<EpisodeRecord | null> {
    if (!this.#inScope(environmentId) || !isUuid(episodeId)) return null;
    const result = await this.client.query<Row>(`
      SELECT ${EPISODE_COLUMNS} FROM app.episode WHERE organization_id = $1 AND environment_id = $2 AND id = $3
    `, [this.context.organizationId, environmentId, episodeId]);
    const row = result.rows[0];
    return row === undefined ? null : toEpisode(row);
  }

  async review(environmentId: string, episodeId: string, status: "approved" | "discarded"): Promise<EpisodeRecord> {
    this.#assertScope(environmentId);
    if (!isUuid(episodeId)) throw new EpisodeConflictError("Episode not found.");
    const result = await this.client.query<Row>(`
      UPDATE app.episode SET status = $4, updated_at = now()
      WHERE organization_id = $1 AND environment_id = $2 AND id = $3 AND status IN ('draft', 'approved', 'discarded')
        AND video_key IS NOT NULL
      RETURNING ${EPISODE_COLUMNS}
    `, [this.context.organizationId, environmentId, episodeId, status]);
    const row = result.rows[0];
    if (row === undefined) throw new EpisodeConflictError("Only a rendered episode can be approved or discarded.");
    if (status === "discarded") {
      await this.client.query("SELECT app.cancel_episode_posts($1, $2, false)", [environmentId, episodeId]);
    }
    return toEpisode(row);
  }

  #inScope(environmentId: string): boolean {
    return this.context.environmentIds.includes(environmentId);
  }

  #assertScope(environmentId: string): void {
    if (!this.#inScope(environmentId)) throw new EpisodeConflictError("That world is outside this session.");
  }
}

function toEpisode(row: Row): EpisodeRecord {
  return {
    id: String(row.id),
    localDate: String(row.local_date),
    dayNumber: row.day_number === null ? null : Number(row.day_number),
    status: row.status as EpisodeStatus,
    title: row.title === null ? null : String(row.title),
    summary: row.summary === null ? null : String(row.summary),
    postText: row.post_text === null ? null : String(row.post_text),
    videoKey: row.video_key === null ? null : String(row.video_key),
    seconds: row.seconds === null ? null : Number(row.seconds),
    statusReason: row.status_reason === null ? null : String(row.status_reason),
    updatedAt: iso(row.updated_at),
  };
}

function iso(value: unknown): string {
  return value instanceof Date ? value.toISOString() : new Date(String(value)).toISOString();
}

function isDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/u.test(value);
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(value);
}
