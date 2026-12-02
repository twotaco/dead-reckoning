import type { PoolClient, QueryResultRow } from "pg";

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

/** A Mate of the World as the day's episode sees it: its profile as stored, and what its Body can sense and do. */
export type DayMate = Readonly<{
  id: string;
  name: string;
  /** `app.mate.profile` as stored: identity, traits, how it talks, background, sample lines, `speechVoice`. */
  profile: Readonly<Record<string, unknown>>;
  /** Its live Body, or null when it has none: the capabilities the owner has not hidden, reads and queries only when on. */
  body: Readonly<{
    alias: string;
    capabilities: readonly Readonly<{ name: string; kind: string; summary: string }>[];
  }> | null;
}>;

/** One Channel_Line of the day. */
export type DayLine = Readonly<{
  id: string;
  sequence: number;
  at: string;
  senderKind: "mate" | "member" | "director" | "card";
  mateId: string | null;
  memberId: string | null;
  label: string;
  body: string;
  mediaIds: readonly string[];
  observationIds: readonly string[];
  /** What the speaker said a picture it showed shows (`request->>'picture'`); its interpretation, not a record. */
  picture: string | null;
}>;

/** One Thought of the day, said or unsaid. */
export type DayThought = Readonly<{
  id: string;
  at: string;
  mateId: string;
  perceptionId: string;
  perceptionKind: "sensed" | "told" | "result";
  momentId: string;
  text: string;
  importance: number;
  spoke: boolean;
  /** The line it became, when it was said. */
  lineId: string | null;
  /** What it cited (`cited_ids`): Observation, line and Memory ids. */
  cites: readonly string[];
}>;

/** One action a Mate (or the owner) asked for that day, with what came of it. */
export type DayAction = Readonly<{
  id: string;
  at: string;
  mateId: string | null;
  requestedBy: string;
  /** The device and capability it asked to use. */
  providerAlias: string | null;
  capability: string | null;
  purpose: string;
  /** The line that proposed it. */
  lineId: string | null;
  /** The member's line that asked for it, when one did. */
  askedInLineId: string | null;
  approvalStatus: string;
  commandStatus: string;
  outcome: string | null;
  outcomeReason: string | null;
  blockedReason: string | null;
  resultObservationId: string | null;
}>;

/** A World_Fact that held at the end of the day, or began during it. */
export type DayFact = Readonly<{
  id: string;
  statement: string;
  /** When it began to hold (`established_at`). */
  since: string;
  retiredAt: string | null;
  /** The statement of the fact it replaced, when it changed one. */
  before: string | null;
  /** It began during the day. */
  changedToday: boolean;
  /** The Observation ids its sources cite. */
  observationIds: readonly string[];
  /** The Channel_Line ids its sources cite. */
  lineIds: readonly string[];
}>;

/** A Memory a Mate kept that day, or one of its most important that cite something of the day. */
export type DayMemory = Readonly<{
  id: string;
  mateId: string;
  title: string;
  account: string;
  take: string | null;
  importance: number;
  createdAt: string;
  keptToday: boolean;
  /** The Observation ids its sources cite. */
  observationIds: readonly string[];
  /** The Channel_Line ids its sources cite. */
  lineIds: readonly string[];
}>;

/** An active Belief of a Mate, with its history where it has one (Belief_History). */
export type DayBelief = Readonly<{
  id: string;
  mateId: string;
  summary: string;
  disposition: string;
  formedAt: string | null;
  changedAt: string | null;
  /** Earlier wordings and dispositions, newest first, each with the time until which it held. */
  earlier: readonly Readonly<{ summary: string; disposition: string; until: string }>[];
  /** It formed or changed during the day. */
  changedToday: boolean;
  observationIds: readonly string[];
  lineIds: readonly string[];
}>;

/** Everything stored about one world's local day, for building an episode. */
export type DayRecords = Readonly<{
  environment: Readonly<{
    id: string; organizationId: string; name: string; description: string; scenario: string; timeZone: string;
  }>;
  /** The local day as a UTC range: [from, to). */
  day: Readonly<{ localDate: string; from: string; to: string }>;
  crew: readonly DayMate[];
  members: readonly Readonly<{ userId: string; name: string }>[];
  lines: readonly DayLine[];
  thoughts: readonly DayThought[];
  actions: readonly DayAction[];
  /** The day's Observations that pass today's filters, with their media. */
  observations: readonly Readonly<{
    id: string;
    at: string;
    providerAlias: string;
    observationType: string;
    fact: unknown;
    media: readonly DayMedia[];
  }>[];
  /**
   * Observations that fail those filters (heard, or of a capability hidden or turned off): those of the day, and any the
   * day's Thoughts, lines, actions, Memories or Beliefs refer to. Only their ids, so their Moments can be left out.
   */
  excludedObservationIds: readonly string[];
  /**
   * Lines of earlier days that the day's records refer to (as a Perception, a citation or a source) and that rest on an
   * excluded Observation: they cite one, or a Thought that became them was about or cited one.
   */
  excludedLineIds: readonly string[];
  /**
   * Memories the day's Thoughts cite that are not among `memories` (older, or retired), with what their sources cite, so a
   * Thought resting on something heard or hidden through a Memory can be left out. Never given to the Episode_Writer.
   */
  citedMemories: readonly Readonly<{ id: string; observationIds: readonly string[]; lineIds: readonly string[] }>[];
  facts: readonly DayFact[];
  memories: readonly DayMemory[];
  beliefs: readonly DayBelief[];
  /** The running World summary as it stood when the day began, or as it stands now for a day before its history. */
  summaryAtStart: string;
  previousEpisodes: readonly Readonly<{
    localDate: string;
    dayNumber: number;
    title: string;
    summary: string;
    openQuestions: readonly string[];
    /** The first still or clip its plan showed, by stored id (`shots[].captureId`), when it is still available. */
    cover: DayMedia | null;
  }>[];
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
  /** The Day_Story's throughline and the Open_Questions, from its plan; null for a plan made before them (Requirement 3.8). */
  story: Readonly<{ throughline: string; noThroughline: boolean; openQuestions: readonly string[] }> | null;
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

/** Up to this many of a Mate's earlier Memories that cite something of the day are given beside those it kept that day. */
const MEMORIES_BEARING_PER_MATE = 5;

/**
 * Today's filters on an Observation `o`, unchanged: not of a capability the owner hid or turned off, and not heard. Both
 * the day's Observations and the ids of those left out are read with it, so the two can never drift apart.
 */
const OBSERVATION_SHOWN_SQL = `NOT EXISTS (SELECT 1 FROM app.provider_capability AS h
          WHERE h.provider_id = o.provider_id AND h.name = o.observation_type
            AND (h.hidden_by_owner OR (NOT h.owner_enabled AND h.kind IN ('read', 'query'))) AND h.removed_at IS NULL)
        -- What a board heard is for its own Mate only, never an episode, which may be made public.
        AND ${NOT_HEARD_SQL}`;

const EPISODE_COLUMNS = `id, local_date::text AS local_date, day_number, status, title, summary, post_text,
  video_key, seconds, status_reason, updated_at, plan->'story' AS story, plan->'openQuestions' AS open_questions`;

export class PgEpisodeRepository implements EpisodeRepository {
  constructor(
    private readonly client: RepositoryTransactionClient,
    private readonly context: VerifiedPrincipalContext,
  ) {}

  async loadDay(environmentId: string, localDate: string): Promise<DayRecords | null> {
    if (!this.#inScope(environmentId) || !isDate(localDate)) return null;
    const org = this.context.organizationId;
    const environment = await this.client.query<Row>(`
      SELECT id, organization_id, name, description, director, time_zone FROM app.environment WHERE organization_id = $1 AND id = $2
    `, [org, environmentId]);
    const env = environment.rows[0];
    if (env === undefined) return null;
    const timeZone = String(env.time_zone);
    const director = isRecord(env.director) ? env.director : {};
    // The local day as a UTC range: [local midnight, next local midnight).
    const range = [org, environmentId, localDate, timeZone];
    const rangeSql = `>= ($3::date)::timestamp AT TIME ZONE $4 AND {col} < ($3::date + 1)::timestamp AT TIME ZONE $4`;
    const bounds = (await this.client.query<Row>(`
      SELECT ($1::date)::timestamp AT TIME ZONE $2 AS day_from, ($1::date + 1)::timestamp AT TIME ZONE $2 AS day_to
    `, [localDate, timeZone])).rows[0]!;
    const day = { localDate, from: iso(bounds.day_from), to: iso(bounds.day_to) };
    const inDay = (at: string | null) => at !== null && at >= day.from && at < day.to;

    const observations = await this.client.query<Row>(`
      SELECT o.id, o.received_at, o.observation_type, o.fact, o.media_ids, p.display_alias
      FROM app.observation AS o
      JOIN app.provider AS p
        ON p.id = o.provider_id AND p.organization_id = o.organization_id AND p.environment_id = o.environment_id
      WHERE o.organization_id = $1 AND o.environment_id = $2
        AND o.received_at ${rangeSql.replace("{col}", "o.received_at")}
        AND ${OBSERVATION_SHOWN_SQL}
      ORDER BY o.received_at, o.id
    `, range);
    const mediaIds = observations.rows.flatMap((row) => (Array.isArray(row.media_ids) ? row.media_ids.map(String) : []));
    const media = mediaIds.length === 0 ? { rows: [] as Row[] } : await this.client.query<Row>(`
      SELECT id, media_kind, mime_type, object_key, captured_at
      FROM app.media_object
      WHERE organization_id = $1 AND environment_id = $2 AND status = 'available' AND id::text = ANY($3::text[])
        AND media_kind IN ('still', 'clip')
    `, [org, environmentId, mediaIds]);
    const mediaById = new Map(media.rows.map((row) => [String(row.id), toMedia(row)]));

    const lines = (await this.client.query<Row>(`
      SELECT id, sequence, created_at, sender_kind, sender_mate_id, sender_user_id, sender_label, body, media_ids, observation_ids,
        request->>'picture' AS picture
      FROM app.channel_message
      WHERE organization_id = $1 AND environment_id = $2 AND created_at ${rangeSql.replace("{col}", "created_at")}
      ORDER BY sequence
    `, range)).rows.map((row): DayLine => ({
      id: String(row.id),
      sequence: Number(row.sequence),
      at: iso(row.created_at),
      senderKind: row.sender_kind as DayLine["senderKind"],
      mateId: optionalString(row.sender_mate_id),
      memberId: optionalString(row.sender_user_id),
      label: String(row.sender_label),
      body: String(row.body),
      mediaIds: stringList(row.media_ids),
      observationIds: stringList(row.observation_ids),
      picture: typeof row.picture === "string" && row.picture.trim() !== "" ? row.picture : null,
    }));

    // Read as the World's character agent under `episode_write` (migration 096); any other principal reads none.
    const thoughts = (await this.client.query<Row>(`
      SELECT id, created_at, mate_id, perception_id, perception_kind, moment_id, thought, importance, spoke, channel_message_id, cited_ids
      FROM app.mate_thought
      WHERE organization_id = $1 AND environment_id = $2 AND created_at ${rangeSql.replace("{col}", "created_at")}
      ORDER BY created_at, id
    `, range)).rows.map((row): DayThought => ({
      id: String(row.id),
      at: iso(row.created_at),
      mateId: String(row.mate_id),
      perceptionId: String(row.perception_id),
      perceptionKind: row.perception_kind as DayThought["perceptionKind"],
      momentId: String(row.moment_id),
      text: String(row.thought),
      importance: Number(row.importance),
      spoke: row.spoke === true,
      lineId: optionalString(row.channel_message_id),
      cites: stringList(row.cited_ids),
    }));

    const actions = (await this.client.query<Row>(`
      SELECT a.id, a.created_at, a.mate_id, a.requested_by, p.display_alias, c.name AS capability, a.purpose,
        a.channel_message_id, a.asked_in_message_id, a.approval_status, a.command_status, a.outcome, a.outcome_reason,
        a.blocked_reason, a.result_observation_id
      FROM app.action_record AS a
      LEFT JOIN app.provider AS p
        ON p.id = a.provider_id AND p.organization_id = a.organization_id AND p.environment_id = a.environment_id
      LEFT JOIN app.provider_capability AS c
        ON c.id = a.capability_id AND c.organization_id = a.organization_id AND c.environment_id = a.environment_id
      WHERE a.organization_id = $1 AND a.environment_id = $2 AND a.created_at ${rangeSql.replace("{col}", "a.created_at")}
      ORDER BY a.created_at, a.id
    `, range)).rows.map((row): DayAction => ({
      id: String(row.id),
      at: iso(row.created_at),
      mateId: optionalString(row.mate_id),
      requestedBy: String(row.requested_by),
      providerAlias: optionalString(row.display_alias),
      capability: optionalString(row.capability),
      purpose: String(row.purpose),
      lineId: optionalString(row.channel_message_id),
      askedInLineId: optionalString(row.asked_in_message_id),
      approvalStatus: String(row.approval_status),
      commandStatus: String(row.command_status),
      outcome: optionalString(row.outcome),
      outcomeReason: optionalString(row.outcome_reason),
      blockedReason: optionalString(row.blocked_reason),
      resultObservationId: optionalString(row.result_observation_id),
    }));

    // The Crew: every Mate of the World, and any since removed that spoke that day, with its live Body as `ChannelRepository.crew` reads it.
    const mates = (await this.client.query<Row>(`
      SELECT DISTINCT ON (m.display_name, m.id) m.id, m.display_name, m.profile, m.continuity, p.id AS provider_id, p.display_alias
      FROM app.mate AS m
      LEFT JOIN app.embodiment AS e ON e.mate_id = m.id AND e.organization_id = m.organization_id AND e.environment_id = m.environment_id
      LEFT JOIN app.provider AS p ON p.id = e.provider_id AND p.organization_id = m.organization_id AND p.removed_at IS NULL
      WHERE m.organization_id = $1 AND m.environment_id = $2 AND (m.removed_at IS NULL OR m.id::text = ANY($3::text[]))
      ORDER BY m.display_name, m.id, p.id NULLS LAST
    `, [org, environmentId, lines.flatMap((line) => (line.mateId === null ? [] : [line.mateId]))])).rows;
    const providerIds = mates.flatMap((row) => (row.provider_id === null ? [] : [String(row.provider_id)]));
    const capabilities = providerIds.length === 0 ? [] : (await this.client.query<Row>(`
      SELECT c.provider_id, c.name, c.kind, found.definition->>'summary' AS summary
      FROM app.provider_capability AS c
      LEFT JOIN LATERAL (
        SELECT item AS definition
        FROM app.installed_device AS d
        JOIN catalog.device_model AS m
          ON m.id = d.device_model_id
          OR m.id IN (SELECT part.device_model_id FROM app.installed_device_part AS part WHERE part.provider_id = d.provider_id)
        CROSS JOIN LATERAL jsonb_array_elements(m.capability_definitions) AS item
        WHERE d.provider_id = c.provider_id AND item->>'name' = c.name
        LIMIT 1
      ) AS found ON true
      WHERE c.organization_id = $1 AND c.environment_id = $2 AND c.provider_id::text = ANY($3::text[]) AND c.removed_at IS NULL
        AND NOT c.hidden_by_owner AND (c.kind NOT IN ('read', 'query') OR c.owner_enabled)
      ORDER BY c.provider_id, c.name
    `, [org, environmentId, providerIds])).rows;
    const crew = mates.map((row): DayMate => ({
      id: String(row.id),
      name: String(row.display_name),
      profile: isRecord(row.profile) ? row.profile : {},
      body: row.provider_id === null ? null : {
        alias: String(row.display_alias),
        capabilities: capabilities.filter((capability) => String(capability.provider_id) === String(row.provider_id)).map((capability) => ({
          name: String(capability.name),
          kind: String(capability.kind),
          summary: typeof capability.summary === "string" && capability.summary.trim() !== "" ? capability.summary : String(capability.name),
        })),
      },
    }));

    // Memories and Beliefs, from each Mate's continuity.
    const { memories, beliefs, citedMemories } = dayContinuity({
      mates: mates.map((row) => ({ id: String(row.id), continuity: row.continuity })),
      day,
      dayIds: new Set([...observations.rows.map((row) => String(row.id)), ...lines.map((line) => line.id)]),
      citedByThoughts: new Set(thoughts.flatMap((thought) => thought.cites)),
    });

    const facts = (await this.client.query<Row>(`
      SELECT f.id, f.statement, f.sources, f.established_at, f.retired_at, earlier.statement AS before
      FROM app.world_fact AS f
      LEFT JOIN app.world_fact AS earlier
        ON earlier.organization_id = f.organization_id AND earlier.environment_id = f.environment_id AND earlier.id = f.replaces
      WHERE f.organization_id = $1 AND f.environment_id = $2
        AND ((f.established_at < ($3::date + 1)::timestamp AT TIME ZONE $4
              AND (f.retired_at IS NULL OR f.retired_at >= ($3::date + 1)::timestamp AT TIME ZONE $4))
          OR f.established_at ${rangeSql.replace("{col}", "f.established_at")})
      ORDER BY f.established_at, f.id
    `, range)).rows.map((row): DayFact => ({
      id: String(row.id),
      statement: String(row.statement),
      since: iso(row.established_at),
      retiredAt: row.retired_at === null ? null : iso(row.retired_at),
      before: optionalString(row.before),
      changedToday: inDay(iso(row.established_at)),
      ...citedIds(row.sources),
    }));


    // Lines of earlier days the day's records refer to, with what they and the Thoughts they came from cite.
    const dayLineIds = new Set(lines.map((line) => line.id));
    const earlierLineIds = [...new Set([
      ...thoughts.flatMap((thought) => [thought.perceptionId, ...thought.cites]),
      ...actions.flatMap((action) => [action.lineId, action.askedInLineId].filter((id): id is string => id !== null)),
      ...memories.flatMap((memory) => memory.lineIds),
      ...beliefs.flatMap((belief) => belief.lineIds),
      ...facts.flatMap((fact) => fact.lineIds),
      ...citedMemories.flatMap((memory) => memory.lineIds),
    ])].filter((id) => isUuid(id) && !dayLineIds.has(id));
    const earlierLines = earlierLineIds.length === 0 ? [] : (await this.client.query<Row>(`
      SELECT m.id, m.observation_ids,
        coalesce(array_agg(DISTINCT cited.id) FILTER (WHERE cited.id IS NOT NULL), '{}') AS thought_cites
      FROM app.channel_message AS m
      LEFT JOIN app.mate_thought AS t
        ON t.organization_id = $1 AND t.environment_id = $2 AND t.channel_message_id = ANY($3::uuid[]) AND t.channel_message_id = m.id
      LEFT JOIN LATERAL unnest(array_append(t.cited_ids, t.perception_id::text)) AS cited(id) ON true
      WHERE m.organization_id = $1 AND m.environment_id = $2 AND m.id = ANY($3::uuid[])
      GROUP BY m.id, m.observation_ids
    `, [org, environmentId, earlierLineIds])).rows.map((row) => ({
      id: String(row.id),
      rests: [...stringList(row.observation_ids), ...stringList(row.thought_cites)],
    }));

    // Observations failing today's filters: the day's own, and any the day's records refer to, so their Moments can be left out.
    const referenced = [...new Set([
      ...thoughts.flatMap((thought) => [thought.perceptionId, ...thought.cites]),
      ...lines.flatMap((line) => line.observationIds),
      ...actions.flatMap((action) => (action.resultObservationId === null ? [] : [action.resultObservationId])),
      ...memories.flatMap((memory) => memory.observationIds),
      ...beliefs.flatMap((belief) => belief.observationIds),
      ...facts.flatMap((fact) => fact.observationIds),
      ...citedMemories.flatMap((memory) => memory.observationIds),
      ...earlierLines.flatMap((line) => line.rests),
    ])].filter(isUuid);
    // Two index reads, by time and by id, rather than one OR that would scan the World's Observations.
    const excluded = await this.client.query<Row>(`
      SELECT o.id FROM app.observation AS o
      WHERE o.organization_id = $1 AND o.environment_id = $2
        AND o.received_at ${rangeSql.replace("{col}", "o.received_at")}
        AND NOT (${OBSERVATION_SHOWN_SQL})
      UNION
      SELECT o.id FROM app.observation AS o
      WHERE o.organization_id = $1 AND o.environment_id = $2 AND o.id = ANY($5::uuid[])
        AND NOT (${OBSERVATION_SHOWN_SQL})
      ORDER BY id
    `, [...range, referenced]);
    const excludedIds = new Set(excluded.rows.map((row) => String(row.id)));
    const excludedLineIds = earlierLines.filter((line) => line.rests.some((id) => excludedIds.has(id))).map((line) => line.id);

    const members = (await this.client.query<Row>(`
      SELECT user_id, display_name FROM app.member_profile WHERE organization_id = $1 AND environment_id = $2
      ORDER BY display_name, user_id
    `, [org, environmentId])).rows.map((row) => ({ userId: String(row.user_id), name: String(row.display_name) }));

    // A database without migration 096 keeps no versions yet: the summary as it stands now is the only one there is.
    const kept = (await this.client.query<Row>("SELECT to_regclass('app.world_summary_version') IS NOT NULL AS kept")).rows[0]?.kept === true;
    const version = !kept ? { rows: [] as Row[] } : await this.client.query<Row>(`
      SELECT summary FROM app.world_summary_version
      WHERE organization_id = $1 AND environment_id = $2 AND saved_at < ($3::date)::timestamp AT TIME ZONE $4
      ORDER BY saved_at DESC, id DESC LIMIT 1
    `, range);
    const summaryAtStart = version.rows[0] !== undefined ? String(version.rows[0].summary) : String((await this.client.query<Row>(
      "SELECT summary FROM app.world_summary WHERE organization_id = $1 AND environment_id = $2", [org, environmentId],
    )).rows[0]?.summary ?? "");

    // The cover of an earlier episode is the first still or clip its plan showed, found by stored id.
    const previous = await this.client.query<Row>(`
      SELECT e.local_date::text AS local_date, e.day_number, e.title, e.summary, e.plan->'openQuestions' AS open_questions,
        cover.id AS cover_id, cover.media_kind, cover.mime_type, cover.object_key, cover.captured_at
      FROM app.episode AS e
      LEFT JOIN LATERAL (
        SELECT m.id, m.media_kind, m.mime_type, m.object_key, m.captured_at
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(e.plan->'shots') = 'array' THEN e.plan->'shots' ELSE '[]'::jsonb END)
          WITH ORDINALITY AS shot(value, position)
        JOIN app.media_object AS m
          ON m.organization_id = e.organization_id AND m.environment_id = e.environment_id
          AND m.id::text = shot.value->>'captureId' AND m.status = 'available' AND m.media_kind IN ('still', 'clip')
        ORDER BY shot.position LIMIT 1
      ) AS cover ON true
      WHERE e.organization_id = $1 AND e.environment_id = $2 AND e.local_date < $3::date
        AND e.status IN ('draft', 'approved') AND e.day_number IS NOT NULL
      ORDER BY e.local_date DESC LIMIT 3
    `, [org, environmentId, localDate]);

    return {
      environment: {
        id: environmentId, organizationId: org, name: String(env.name),
        description: typeof env.description === "string" ? env.description : "",
        scenario: typeof director.scenario === "string" ? director.scenario : "",
        timeZone,
      },
      day,
      crew,
      members,
      lines,
      thoughts,
      actions,
      observations: observations.rows.map((row) => ({
        id: String(row.id),
        at: iso(row.received_at),
        providerAlias: String(row.display_alias),
        observationType: String(row.observation_type),
        fact: row.fact,
        media: (Array.isArray(row.media_ids) ? row.media_ids.map(String) : [])
          .flatMap((id) => { const item = mediaById.get(id); return item ? [item] : []; }),
      })),
      excludedObservationIds: [...excludedIds],
      excludedLineIds,
      citedMemories,
      facts,
      memories,
      beliefs,
      summaryAtStart,
      previousEpisodes: previous.rows.reverse().map((row) => ({
        localDate: String(row.local_date),
        dayNumber: Number(row.day_number),
        title: String(row.title ?? ""),
        summary: String(row.summary ?? ""),
        openQuestions: (Array.isArray(row.open_questions) ? row.open_questions : []).flatMap((question: unknown) => {
          const text = typeof question === "string" ? question : isRecord(question) && typeof question.text === "string" ? question.text : "";
          return text.trim() === "" ? [] : [text];
        }),
        cover: row.cover_id === null ? null : toMedia({ ...row, id: row.cover_id }),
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

/**
 * A day's Memories and Beliefs from each Mate's continuity: the Memories kept that day, up to MEMORIES_BEARING_PER_MATE of
 * the most important earlier ones that cite something of the day, every active Belief not formed after it, and the
 * sources of any other Memory the day's Thoughts cite. Pure, so the Episode_Eval reads an in-memory World the same way.
 */
export function dayContinuity(input: Readonly<{
  mates: readonly Readonly<{ id: string; continuity: unknown }>[];
  day: Readonly<{ from: string; to: string }>;
  /** The ids of the day's Observations and lines. */
  dayIds: ReadonlySet<string>;
  /** Everything the day's Thoughts cite. */
  citedByThoughts: ReadonlySet<string>;
}>): Readonly<{ memories: DayMemory[]; beliefs: DayBelief[]; citedMemories: DayRecords["citedMemories"][number][] }> {
  const inDay = (at: string | null) => at !== null && at >= input.day.from && at < input.day.to;
  const memories: DayMemory[] = [];
  const citedMemories: DayRecords["citedMemories"][number][] = [];
  const beliefs: DayBelief[] = [];
  for (const row of input.mates) {
    const continuity = isRecord(row.continuity) ? row.continuity : {};
    const mateId = row.id;
    const held = (Array.isArray(continuity.memories) ? continuity.memories : []).flatMap((value): DayMemory[] => {
      if (!isRecord(value) || value.retired !== undefined || typeof value.id !== "string" || typeof value.createdAt !== "string") return [];
      const createdAt = isoOrNull(value.createdAt);
      if (createdAt === null || createdAt >= input.day.to) return [];
      const recollection = Array.isArray(value.recollection) ? value.recollection : [];
      const textOf = (item: unknown) => (isRecord(item) && typeof item.text === "string" ? item.text : null);
      const cited = citedIds(value.sources);
      return [{
        id: value.id, mateId, title: typeof value.title === "string" ? value.title : "",
        account: textOf(recollection[0]) ?? "", take: textOf(recollection[1]),
        importance: typeof value.importance === "number" ? value.importance : 3,
        createdAt, keptToday: inDay(createdAt), ...cited,
      }];
    });
    const bearing = held
      .filter((memory) => !memory.keptToday && [...memory.observationIds, ...memory.lineIds].some((id) => input.dayIds.has(id)))
      .sort((left, right) => right.importance - left.importance || right.createdAt.localeCompare(left.createdAt))
      .slice(0, MEMORIES_BEARING_PER_MATE);
    memories.push(...held.filter((memory) => memory.keptToday), ...bearing);
    const given = new Set(memories.map((memory) => memory.id));
    for (const value of Array.isArray(continuity.memories) ? continuity.memories : []) {
      if (isRecord(value) && typeof value.id === "string" && input.citedByThoughts.has(value.id) && !given.has(value.id)) {
        citedMemories.push({ id: value.id, ...citedIds(value.sources) });
      }
    }
    for (const value of Array.isArray(continuity.beliefs) ? continuity.beliefs : []) {
      if (!isRecord(value) || value.retired !== undefined || typeof value.id !== "string") continue;
      const formedAt = isoOrNull(value.formedAt);
      const changedAt = isoOrNull(value.changedAt);
      if (formedAt !== null && formedAt >= input.day.to) continue;
      beliefs.push({
        id: value.id, mateId,
        summary: typeof value.summary === "string" ? value.summary : "",
        disposition: typeof value.disposition === "string" ? value.disposition : "",
        formedAt, changedAt,
        earlier: (Array.isArray(value.earlier) ? value.earlier : []).flatMap((entry) => {
          const until = isRecord(entry) ? isoOrNull(entry.until) : null;
          return isRecord(entry) && typeof entry.summary === "string" && typeof entry.disposition === "string" && until !== null
            ? [{ summary: entry.summary, disposition: entry.disposition, until }] : [];
        }),
        changedToday: inDay(changedAt) || inDay(formedAt),
        ...citedIds(value.sources),
      });
    }
  }
  memories.sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id));
  return { memories, beliefs, citedMemories };
}

/**
 * Reads one World's day for a plan-only episode run with an administrator's connection, in a single READ ONLY transaction
 * that is always rolled back, so nothing can be written. It runs `loadDay` itself: every query names the World, and the
 * heard and hidden filters are in its SQL, so the same day is read as under the runtime role, without relying on row
 * security (a database before migration 096 has no policy that lets the runtime role read Thoughts for an episode). The
 * role must bypass row security; one that does not is refused, since it would read nothing. With no date, the World's
 * today so far.
 */
export async function loadDayReadOnly(
  client: Pick<PoolClient, "query">, organizationId: string, environmentId: string, localDate?: string,
): Promise<DayRecords | null> {
  await client.query("SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY");
  await client.query("BEGIN TRANSACTION READ ONLY");
  try {
    const readOnly = await client.query<Row>("SHOW transaction_read_only");
    if (readOnly.rows[0]?.transaction_read_only !== "on") throw new Error("The transaction is not read-only; nothing was read.");
    const role = await client.query<Row>("SELECT rolsuper OR rolbypassrls AS bypasses FROM pg_roles WHERE rolname = current_user");
    if (role.rows[0]?.bypasses !== true) throw new Error("This connection's role does not bypass row security; use the administrator's URL.");
    const today = await client.query<Row>(`
      SELECT (now() AT TIME ZONE time_zone)::date::text AS today FROM app.environment WHERE organization_id = $1 AND id = $2
    `, [organizationId, environmentId]);
    const date = localDate ?? (today.rows[0]?.today === undefined ? undefined : String(today.rows[0].today));
    if (date === undefined) return null;
    const context: VerifiedPrincipalContext = {
      principalId: "00000000-0000-0000-0000-000000000000", principalType: "background_agent", organizationId,
      environmentIds: [environmentId], operation: "episode_write",
    };
    return await new PgEpisodeRepository(client as unknown as RepositoryTransactionClient, context).loadDay(environmentId, date);
  } finally {
    await client.query("ROLLBACK");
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
    story: !isRecord(row.story) ? null : {
      throughline: typeof row.story.throughline === "string" ? row.story.throughline : "",
      noThroughline: row.story.noThroughline === true,
      openQuestions: (Array.isArray(row.open_questions) ? row.open_questions : []).flatMap((question: unknown) => {
        const text = typeof question === "string" ? question : isRecord(question) && typeof question.text === "string" ? question.text : "";
        return text.trim() === "" ? [] : [text];
      }),
    },
  };
}

function toMedia(row: Row): DayMedia {
  return {
    id: String(row.id),
    kind: row.media_kind === "clip" ? "clip" : "still",
    mimeType: String(row.mime_type),
    objectKey: String(row.object_key),
    capturedAt: row.captured_at === null ? null : iso(row.captured_at),
  };
}

/** The Observation and Channel_Line ids a Memory's, Belief's or World_Fact's stored sources cite. */
export function citedIds(sources: unknown): Readonly<{ observationIds: readonly string[]; lineIds: readonly string[] }> {
  const observationIds: string[] = [];
  const lineIds: string[] = [];
  for (const source of Array.isArray(sources) ? sources : []) {
    if (!isRecord(source)) continue;
    if (typeof source.observationId === "string") observationIds.push(source.observationId);
    if (typeof source.messageId === "string") lineIds.push(source.messageId);
    if (isRecord(source.from)) {
      observationIds.push(...stringList(source.from.observationIds));
      lineIds.push(...stringList(source.from.messageIds));
    }
  }
  return { observationIds: [...new Set(observationIds)], lineIds: [...new Set(lineIds)] };
}

function optionalString(value: unknown): string | null {
  return value === null || value === undefined ? null : String(value);
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.flatMap((item) => (typeof item === "string" ? [item] : [])) : [];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** An ISO time from a stored value, or null when it is missing or not a time. */
function isoOrNull(value: unknown): string | null {
  if (typeof value !== "string" && !(value instanceof Date)) return null;
  const time = new Date(value);
  return Number.isNaN(time.getTime()) ? null : time.toISOString();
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
