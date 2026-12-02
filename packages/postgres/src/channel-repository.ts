import type { QueryResultRow } from "pg";
import { actionEntryOf, entryForDevice, riskiest, riskOf, type ActionEntry, type Risk } from "@dead-reckoning/domain";

import type { RepositoryTransactionClient } from "./repositories.js";
import type { VerifiedPrincipalContext } from "./transaction-runner.js";

export type ChannelSenderKind = "mate" | "member" | "director" | "card";
export type ChannelWakeReason = "trigger" | "mention" | "member" | "heartbeat" | "director" | "none";

export type ChannelMessageRecord = Readonly<{
  id: string;
  sequence: number;
  senderKind: ChannelSenderKind;
  senderMateId: string | null;
  /** The member who sent it, when a member did. */
  senderUserId?: string;
  senderLabel: string;
  addresseeMateIds: readonly string[];
  wakeReason: ChannelWakeReason;
  body: string;
  observationIds: readonly string[];
  mediaIds: readonly string[];
  /** Structured detail the code reads back, such as a refused proposal; never shown to models as-is. */
  request?: Readonly<Record<string, unknown>> | null;
  createdAt: string;
}>;

export type NewChannelMessage = Readonly<{
  environmentId: string;
  senderKind: ChannelSenderKind;
  senderMateId?: string | null;
  senderUserId?: string | null;
  senderLabel: string;
  addresseeMateIds?: readonly string[];
  wakeReason?: ChannelWakeReason;
  body: string;
  observationIds?: readonly string[];
  mediaIds?: readonly string[];
  request?: Readonly<Record<string, unknown>> | null;
}>;

/** A capability as a Mate understands it: a sense or an action, with its registry summary and trigger. */
export type ChannelCapability = Readonly<{
  name: string;
  kind: string;
  summary: string;
  /** Tested status on this exact device: only "available" works. */
  status: "available" | "unavailable" | "unverified";
  trigger?: unknown;
  /** For a sense that takes pictures with a camera on the board: which way it points relative to the Body's front. */
  facing?: string;
  /** For a physical action: its registry entry (label, what it does, settings, what it returns). */
  action?: ActionEntry;
  /** A board's voice: a read whose entry says `"heard": true` gives what the Body heard said to it. */
  heard?: true;
  /** A Mate knows its Body: what its registry entry says a Mate may use it for. */
  purpose?: string;
  /** A Mate knows its Body: for a read, how what it senses reaches its Mate, as the start of a sentence. */
  reachesAs?: string;
  /**
   * A Mate learns its own Body: for a physical action, what can go wrong when it runs, from its registry entries (the
   * riskiest when more than one gives it; `high` when none gives one).
   */
  risk?: Risk;
  /**
   * A Mate learns its own Body: on a Mate's own Body (`crew`), how many active Body_Facts that Mate holds about this
   * capability of this Body. Absent means none.
   */
  bodyFacts?: number;
  /**
   * A Mate knows its Body: its registry entry says it moves the Body through space (verbs include "moves" and not
   * "sees"; a camera that only turns to look counts as looking). Such an action is never used For_Itself.
   */
  travels?: true;
  /** Its registry entry says it reports a state or an event (`reports`). */
  reports?: "state" | "event";
  /**
   * False when the owner has it Off (Not using). A Mate's own Body (`crew`) lists a sense that is Off, so its Mate is
   * told it is off, never its readings; routing still leaves it out. Absent means On.
   */
  ownerEnabled?: boolean;
}>;

export type ChannelMate = Readonly<{
  id: string;
  name: string;
  profile: Readonly<Record<string, unknown>>;
  continuity: Readonly<Record<string, unknown>>;
  /** Changes with every save of its profile or continuity. */
  version: number;
  /** The device this Mate is, or null while its Body is not connected. */
  body: Readonly<{
    providerId: string;
    alias: string;
    capabilities: readonly ChannelCapability[];
    /** The device's latest reports, newest first: all the Mate knows about its own state. */
    latest: readonly ChannelObservation[];
    /** A Mate knows its Body: the newest reading of each sense In use, one per sense. Absent from an older reader. */
    senseReadings?: readonly ChannelObservation[];
    /**
     * A Mate learns its own Body: its Body_Knowledge, what it learned about this Body and still holds, newest first, at
     * most BODY_KNOWLEDGE_GIVEN. Absent from an older reader.
     */
    knowledge?: readonly BodyKnowledgeFact[];
  }> | null;
}>;

/** What the registry says of one capability, for naming it. */
export type CapabilityDefinition = Readonly<{ name: string; summary?: string; action?: ActionEntry }>;

/** One Body_Fact a Mate holds about a capability of its own Body, as its turn is given it. */
export type BodyKnowledgeFact = Readonly<{ id: string; capability: string; fact: string; at: string }>;

/** The most Body_Facts a Mate is given in a turn (A Mate learns its own Body, Requirement 3.4). */
export const BODY_KNOWLEDGE_GIVEN = 24;

/** A clip a device recorded, with the detection Observation it belongs to (Camera detections with clips). */
/** A detection's clip and the Mate whose Body took it (null when no Mate has that Body). */
export type DetectionClip = Readonly<{ clipId: string; mateId: string | null }>;

export type DeviceClip = Readonly<{
  /** The clip's media id. */
  id: string;
  observationId: string;
  /** When the detection was received. */
  at: string;
  /** What the detection reported. */
  summary: string;
  /** The detection's still, when it has one. */
  stillId: string | null;
  /** Seconds from the detection to the clip's first frame, when the Gateway recorded them. */
  startsAfterSeconds: number | null;
}>;

export type ChannelObservation = Readonly<{
  id: string;
  providerId: string;
  providerAlias: string;
  observationType: string;
  fact: unknown;
  at: string;
  /** When the device itself reported it, if it said (a Tuya reading's own time). */
  sourceTime?: string;
  /** A moment the device recorded (an unlock, a doorbell), not a state. */
  event?: true;
  mediaIds: readonly string[];
}>;

export type ObservationRouting = Readonly<{
  providerAlias: string;
  /** The Mate whose Body this device is, or null for a Shared Tool. */
  mateId: string | null;
  capabilities: readonly ChannelCapability[];
  triggerSettings: Readonly<Record<string, unknown>>;
}>;

/**
 * Pass on readings that changed: the last reading of one capability judged against its threshold or value trigger. The
 * same shape as the application's TriggerJudgement, kept here so this package depends on the application only in tests.
 */
export type TriggerJudgementRecord = Readonly<{
  inCondition: boolean; value: string; at: string; fired?: boolean;
  /** The Observation judged. */
  id?: string;
  /** The readings judged just before it, newest first as the caller keeps them; at most 20. */
  recent?: readonly Readonly<{ id: string; fired: boolean }>[];
}>;

export type WorldDirection = Readonly<{
  name: string;
  description: string;
  scenario: string;
  heartbeatMinutes: number | null;
  /** Live and inside its operating hours: Mates' tested actions run without anyone approving them. */
  actsOnItsOwn: boolean;
  /** The World's own clock (IANA); times are told in it. */
  timeZone: string;
}>;

/** The World's running summary of its Channel, and the last message folded into it. */
export type WorldSummary = Readonly<{ summary: string; throughSequence: number }>;

/** An earlier State of a fact: the fact it replaced, with when it was established and when it was retired. */
export type WorldFactBefore = Readonly<{ statement: string; establishedAt: string; retiredAt: string | null }>;

/**
 * A State the World's cast established from evidence, with the records it rests on. `history` is the States it
 * replaced, newest first, at most FACT_HISTORY_GIVEN; `changes` is how many there are in all, and `firstAt` when the
 * first began (its own `establishedAt` when it replaced none).
 */
export type WorldFact = Readonly<{
  id: string; statement: string; sources: readonly unknown[]; establishedAt: string;
  importance: number; history: readonly WorldFactBefore[]; changes: number; firstAt: string;
}>;

/** The most earlier States read with one fact. */
export const FACT_HISTORY_GIVEN = 5;

/** What a new fact is saved with; importance (1 to 5) is 3 when not given. */
export type NewWorldFact = Readonly<{ statement: string; sources: readonly unknown[]; importance?: number }>;

/** Active World facts a World holds at most. */
export const WORLD_FACTS_MAX = 40;

/** An earlier state of a decision: its words, status, when it began, and when it was retired. */
export type WorldDecisionBefore = Readonly<{ statement: string; status: "open" | "standing"; establishedAt: string; retiredAt: string | null }>;

/** An active World decision: an agreement or open question the cast settled, with its chain. */
export type WorldDecision = Readonly<{
  id: string; statement: string; status: "open" | "standing"; agreedBy: readonly string[]; sources: unknown;
  establishedAt: string; importance: number; changes: number; firstAt: string;
  history: readonly WorldDecisionBefore[];
}>;

/** What a new decision is saved with; importance is 3 when not given. */
export type NewWorldDecision = Readonly<{
  statement: string; status: "open" | "standing"; agreedBy: readonly string[]; sources: readonly unknown[];
  importance?: number;
}>;

/** Active World decisions a World holds at most. */
export const WORLD_DECISIONS_MAX = 20;

/** Earlier decision states given with one decision. */
export const DECISION_HISTORY_GIVEN = 3;

/** What a Mate thought about one Perception, as it is saved. */
export type NewMateThought = Readonly<{
  environmentId: string;
  mateId: string;
  perceptionId: string;
  perceptionKind: "sensed" | "told" | "result";
  momentId: string;
  /** The step the Mate picked for its Urge; null for a Thought kept before steps. */
  urgeStep: "nothing" | "small" | "new" | "new_and_matters_now" | null;
  urge: number;
  /** The Urge after the Mate's Talkativeness scaled it. */
  scaledUrge: number;
  importance: number;
  reason: string;
  text: string;
  cites: readonly string[];
  /** The line the Thought led to; null when the Mate stayed silent. */
  channelMessageId: string | null;
}>;

export type MateThoughtRecord = Readonly<NewMateThought & {
  id: string;
  /** The newest Channel message when the Thought was saved. */
  afterSequence: number;
  spoke: boolean;
  createdAt: string;
}>;

export interface ChannelRepository {
  post(message: NewChannelMessage): Promise<ChannelMessageRecord>;
  recent(environmentId: string, limit?: number): Promise<readonly ChannelMessageRecord[]>;
  /**
   * Up to `limit` lines before a sequence, oldest first, and whether any earlier line is left. With `from`, only lines at
   * or after that time, and `more` is false once the next earlier line is before it (Choose when the Channel is public,
   * Requirement 3.2).
   */
  channelBefore(environmentId: string, before: number, limit?: number, from?: string): Promise<ChannelPage>;
  /** Up to `limit` lines after a sequence, oldest first; `more` says whether newer lines remain (A quick Channel). */
  channelAfter(environmentId: string, after: number, limit?: number): Promise<ChannelPage>;
  crew(environmentId: string): Promise<readonly ChannelMate[]>;
  /** A single Mate by ID, including those whose device is paused; null if not found in this World, or removed from it. */
  mateById(environmentId: string, mateId: string): Promise<ChannelMate | null>;
  /**
   * A Mate learns its own Body (Requirement 5.5): what the registry says of each named capability of one device, removed or
   * not, so a Body_Change can name it as a brief does. From the device's own model and parts first; a capability whose
   * part was taken off is read from any model that gives it; one no model gives is left out.
   */
  capabilityDefinitions(environmentId: string, providerId: string, names: readonly string[]): Promise<readonly CapabilityDefinition[]>;
  observation(environmentId: string, observationId: string): Promise<ChannelObservation | null>;
  routing(environmentId: string, providerId: string): Promise<ObservationRouting | null>;
  /** The capability's last judgement, or null, with the device's row locked until the transaction ends. */
  takeTriggerJudgement(environmentId: string, providerId: string, capability: string): Promise<TriggerJudgementRecord | null>;
  /** Records the capability's new judgement, kept only when its reading is later than the one recorded. */
  recordTriggerJudgement(environmentId: string, providerId: string, capability: string, judgement: TriggerJudgementRecord): Promise<void>;
  direction(environmentId: string): Promise<WorldDirection | null>;
  /** The latest report from each Shared Tool, for the Director's Heartbeat. */
  sharedReadings(environmentId: string): Promise<readonly ChannelObservation[]>;
  /** The private storage key of an available still, for showing a Mate its own picture. */
  stillKey(environmentId: string, mediaIds: readonly string[]): Promise<string | null>;
  /**
   * The private storage key of an available still that a line at or after `from` shows: one of the line's own pictures,
   * or the picture of an action on that line, when it is a Mate's line and the action is not waiting for approval. Null for any other still (Choose when the
   * Channel is public, Requirement 3.6).
   */
  publicStillKey(environmentId: string, mediaId: string, from: string): Promise<string | null>;
  /**
   * An available clip that a line at or after `from` shows, with the seconds from its detection to its first frame: one
   * the line carries, or the newest clip of a detection a Mate's line cites when that Mate's Body took it and the sense is
   * not hidden or switched off. Null for any other clip (Camera detections with clips, Requirement 9).
   */
  publicClipKey(environmentId: string, clipId: string, from: string): Promise<Readonly<{ objectKey: string; startsAfterSeconds: number | null }> | null>;
  /** The object key of the first available clip among the given media ids, or null. */
  clipKey(environmentId: string, mediaIds: readonly string[]): Promise<string | null>;
  /** The object key of the first available clip linked to a detection Observation via observation_id, or null. */
  clipKeyForObservation(environmentId: string, observationId: string): Promise<string | null>;
  /** Which of the given media IDs are available clips; for batch channel enrichment. */
  clipIds(environmentId: string, mediaIds: readonly string[]): Promise<ReadonlySet<string>>;
  /**
   * The newest available clip of each of these detections, with the Mate whose Body took it, so a line that Mate said
   * about the detection can play it (Camera detections with clips, Requirement 5.5). Never from a sense the owner hid or switched off.
   */
  detectionClips(environmentId: string, observationIds: readonly string[]): Promise<ReadonlyMap<string, DetectionClip>>;
  /** An available clip by its media id: its private key, and the seconds from its detection to its first frame when known. */
  clip(environmentId: string, clipId: string): Promise<Readonly<{ objectKey: string; startsAfterSeconds: number | null }> | null>;
  /** A device's latest available clips, each with the detection Observation it belongs to, newest first. */
  deviceClips(environmentId: string, providerId: string, limit?: number): Promise<readonly DeviceClip[]>;
  /** The World's running summary, or null before the first one. */
  summary(environmentId: string): Promise<WorldSummary | null>;
  /**
   * Saves a newer summary, or one that reflects on newer Thoughts (`thoughtsThroughId`: the newest Thought reflected on);
   * false if neither is newer than what was saved meanwhile.
   */
  saveSummary(environmentId: string, summary: WorldSummary & Readonly<{ thoughtsThroughId?: string | null }>): Promise<boolean>;
  /** The World's active facts, oldest first, each with its latest earlier States. */
  worldFacts(environmentId: string): Promise<readonly WorldFact[]>;
  /** Adds a fact; with 40 active, retires the oldest with the fewest Sources first. Returns the ids it retired to make room. */
  addWorldFact(environmentId: string, fact: NewWorldFact): Promise<readonly string[]>;
  /**
   * Retires an active fact as replaced and adds the fact that changed its State, as one change; false, changing
   * nothing, when the replaced fact is not active in this World.
   */
  replaceWorldFact(environmentId: string, replacedId: string, fact: NewWorldFact): Promise<boolean>;
  /** Retires an active fact with its reason; false if it was not active. */
  retireWorldFact(environmentId: string, factId: string, reason: string): Promise<boolean>;
  /** The World's active decisions, oldest first, each with its latest earlier states. */
  worldDecisions(environmentId: string): Promise<readonly WorldDecision[]>;
  /** Adds a decision; with 20 active, retires the lowest-importance oldest first. Returns the ids it retired to make room. */
  addWorldDecision(environmentId: string, decision: NewWorldDecision): Promise<readonly string[]>;
  /**
   * Retires the superseded decision and adds the new one with its chain, as one change; false, changing
   * nothing, when the superseded decision is not active in this World.
   */
  supersedWorldDecision(environmentId: string, supersededId: string, decision: NewWorldDecision): Promise<boolean>;
  /** Retires an active decision with its reason; false if it was not active. */
  retireWorldDecision(environmentId: string, decisionId: string, reason: string): Promise<boolean>;
  /** Messages after a point in the Channel, oldest first. */
  since(environmentId: string, sequence: number, limit?: number): Promise<readonly ChannelMessageRecord[]>;
  /** Saves what a Mate has come to believe; false if it changed meanwhile. */
  saveContinuity(environmentId: string, mateId: string, continuity: Readonly<Record<string, unknown>>, expectedVersion: number): Promise<boolean>;
  /**
   * Holds the World's conversation until this transaction ends, so only one
   * exchange goes on at a time, and returns the newest message that isn't direction.
   */
  holdConversation(environmentId: string): Promise<string | null>;
  /** Saves a Thought; false when the Mate already has one for that Perception (a retried job). */
  recordThought(thought: NewMateThought): Promise<boolean>;
  /** Marks a saved Thought as spoken, with its line; false when it is not there or already marked. */
  markThoughtSpoke(environmentId: string, mateId: string, perceptionId: string, messageId: string): Promise<boolean>;
  /** Every Mate's Thought about one Perception, so a retried job knows who already thought and who spoke. */
  thoughtsAbout(environmentId: string, perceptionId: string): Promise<readonly MateThoughtRecord[]>;
  /** The Thoughts kept in one Moment, oldest first. */
  thoughtsInMoment(environmentId: string, momentId: string): Promise<readonly MateThoughtRecord[]>;
  /** A Mate's Thoughts saved after a Channel message, oldest first. */
  thoughtsFor(environmentId: string, mateId: string, sinceSequence: number): Promise<readonly MateThoughtRecord[]>;
  /** A Mate's most recent Thoughts, newest first, up to `limit`. */
  recentThoughtsFor(environmentId: string, mateId: string, limit: number): Promise<readonly MateThoughtRecord[]>;
  /** The World's Thoughts no wrap-up has reflected on yet (newer than the summary's `thoughts_through`), oldest first. */
  unreflectedThoughts(environmentId: string): Promise<readonly MateThoughtRecord[]>;
  /** The last thing a Mate said in the Channel, or null if it has said nothing. */
  lastSaidBy(environmentId: string, mateId: string): Promise<string | null>;
  /**
   * What a member's message names and where it stands: the Mates it names, and the same member's previous message
   * in the Channel, or null when it is their first. Null as a whole when the message is not a member's.
   */
  memberMessageContext(environmentId: string, messageId: string): Promise<MemberMessageContext | null>;
  /**
   * What one device reported after a time (exclusive, or from the start when null) up to a time (inclusive): at most
   * `limit` of the newest, oldest first.
   */
  readingsBetween(environmentId: string, providerId: string, after: string | null, upTo: string, limit?: number): Promise<readonly ChannelObservation[]>;
  /**
   * One device's Cards, newest first, at most `limit` (1 to 50): the Cards that cite one of its readings or report the
   * outcome of one of its actions. Null when the World has no such device.
   */
  deviceCards(environmentId: string, providerId: string, limit?: number): Promise<readonly ChannelMessageRecord[] | null>;
}

/** A page of earlier lines, oldest first, and whether any line before them is left. */
export type ChannelPage = Readonly<{ lines: readonly ChannelMessageRecord[]; more: boolean }>;

/** A member's message: the Mates it names, and the same member's previous message. */
export type MemberMessageContext = Readonly<{
  addresseeMateIds: readonly string[];
  previous: Readonly<{ sequence: number; at: string }> | null;
}>;

type Row = QueryResultRow & Record<string, unknown>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export class PgChannelRepository implements ChannelRepository {
  constructor(
    private readonly client: RepositoryTransactionClient,
    private readonly context: VerifiedPrincipalContext,
  ) {}

  async post(message: NewChannelMessage): Promise<ChannelMessageRecord> {
    this.#assertScope(message.environmentId);
    const result = await this.client.query<Row>(`
      INSERT INTO app.channel_message (
        organization_id, environment_id, sender_kind, sender_mate_id, sender_user_id, sender_label,
        addressee_mate_ids, wake_reason, body, observation_ids, media_ids, request
      ) VALUES ($1, $2, $3, $4, $5, $6, $7::uuid[], $8, $9, $10::uuid[], $11::uuid[], $12::jsonb)
      RETURNING *
    `, [
      this.context.organizationId, message.environmentId, message.senderKind,
      message.senderMateId ?? null, message.senderUserId ?? null, message.senderLabel.slice(0, 80),
      [...(message.addresseeMateIds ?? [])], message.wakeReason ?? "none", message.body.slice(0, 2_000),
      [...(message.observationIds ?? [])], [...(message.mediaIds ?? [])],
      message.request ? JSON.stringify(message.request) : null,
    ]);
    return toMessage(result.rows[0]!);
  }

  async recent(environmentId: string, limit = 30): Promise<readonly ChannelMessageRecord[]> {
    this.#assertScope(environmentId);
    const result = await this.client.query<Row>(`
      SELECT * FROM app.channel_message
      WHERE organization_id = $1 AND environment_id = $2
      ORDER BY sequence DESC LIMIT $3
    `, [this.context.organizationId, environmentId, Math.max(1, Math.min(limit, 200))]);
    return result.rows.map(toMessage).reverse();
  }

  async channelBefore(environmentId: string, before: number, limit = 60, from?: string): Promise<ChannelPage> {
    this.#assertScope(environmentId);
    const size = Math.max(1, Math.min(limit, 200));
    const result = await this.client.query<Row>(`
      SELECT * FROM app.channel_message
      WHERE organization_id = $1 AND environment_id = $2 AND sequence < $3
        AND ($5::timestamptz IS NULL OR created_at >= $5::timestamptz)
      ORDER BY sequence DESC LIMIT $4
    `, [this.context.organizationId, environmentId, before, size + 1, from ?? null]);
    return { lines: result.rows.slice(0, size).map(toMessage).reverse(), more: result.rows.length > size };
  }

  async channelAfter(environmentId: string, after: number, limit = 60): Promise<ChannelPage> {
    this.#assertScope(environmentId);
    const size = Math.max(1, Math.min(limit, 200));
    const result = await this.client.query<Row>(`
      SELECT * FROM app.channel_message
      WHERE organization_id = $1 AND environment_id = $2 AND sequence > $3
      ORDER BY sequence ASC LIMIT $4
    `, [this.context.organizationId, environmentId, after, size + 1]);
    return { lines: result.rows.slice(0, size).map(toMessage), more: result.rows.length > size };
  }

  async summary(environmentId: string): Promise<WorldSummary | null> {
    this.#assertScope(environmentId);
    const result = await this.client.query<Row>(`
      SELECT summary, through_sequence FROM app.world_summary WHERE organization_id = $1 AND environment_id = $2
    `, [this.context.organizationId, environmentId]);
    const row = result.rows[0];
    return row === undefined ? null : { summary: String(row.summary), throughSequence: Number(row.through_sequence) };
  }

  async worldFacts(environmentId: string): Promise<readonly WorldFact[]> {
    this.#assertScope(environmentId);
    const result = await this.client.query<Row>(`
      SELECT id, statement, sources, established_at, importance, changes, first_at FROM app.world_fact
      WHERE organization_id = $1 AND environment_id = $2 AND retired_at IS NULL
      ORDER BY established_at, id
    `, [this.context.organizationId, environmentId]);
    // Each fact's latest earlier States: at most FACT_HISTORY_GIVEN steps along `replaces`, every step in this World.
    const chains = await this.client.query<Row>(`
      WITH RECURSIVE chain AS (
        SELECT a.id AS root, p.statement, p.established_at, p.retired_at, p.replaces, 1 AS depth
        FROM app.world_fact a
        JOIN app.world_fact p ON p.organization_id = a.organization_id AND p.environment_id = a.environment_id AND p.id = a.replaces
        WHERE a.organization_id = $1 AND a.environment_id = $2 AND a.retired_at IS NULL
        UNION ALL
        SELECT c.root, p.statement, p.established_at, p.retired_at, p.replaces, c.depth + 1
        FROM chain c
        JOIN app.world_fact p ON p.organization_id = $1 AND p.environment_id = $2 AND p.id = c.replaces
        WHERE c.depth < $3
      )
      SELECT root, statement, established_at, retired_at FROM chain ORDER BY root, depth
    `, [this.context.organizationId, environmentId, FACT_HISTORY_GIVEN]);
    const before = new Map<string, WorldFactBefore[]>();
    for (const row of chains.rows) {
      const list = before.get(String(row.root)) ?? [];
      list.push({ statement: String(row.statement), establishedAt: isoTime(row.established_at), retiredAt: row.retired_at === null ? null : isoTime(row.retired_at) });
      before.set(String(row.root), list);
    }
    return result.rows.map((row) => ({
      id: String(row.id), statement: String(row.statement), sources: Array.isArray(row.sources) ? row.sources : [],
      establishedAt: isoTime(row.established_at), importance: Number(row.importance),
      history: before.get(String(row.id)) ?? [], changes: Number(row.changes), firstAt: isoTime(row.first_at),
    }));
  }

  async addWorldFact(environmentId: string, fact: NewWorldFact): Promise<readonly string[]> {
    this.#assertScope(environmentId);
    // One add at a time per World, so the cap holds.
    await this.#lockFacts(environmentId);
    const made = await this.#makeRoom(environmentId);
    await this.client.query(`
      INSERT INTO app.world_fact (organization_id, environment_id, statement, sources, importance) VALUES ($1, $2, $3, $4::jsonb, $5)
    `, [this.context.organizationId, environmentId, fact.statement, JSON.stringify(fact.sources), fact.importance ?? 3]);
    return made;
  }

  async replaceWorldFact(environmentId: string, replacedId: string, fact: NewWorldFact): Promise<boolean> {
    this.#assertScope(environmentId);
    await this.#lockFacts(environmentId);
    const replaced = await this.client.query<Row>(`
      UPDATE app.world_fact SET retired_at = now(), retired_reason = 'Replaced by a newer state.'
      WHERE organization_id = $1 AND environment_id = $2 AND id = $3 AND retired_at IS NULL
      RETURNING changes, first_at::text AS first_at
    `, [this.context.organizationId, environmentId, replacedId]);
    const row = replaced.rows[0];
    if (row === undefined) return false;
    await this.#makeRoom(environmentId);
    await this.client.query(`
      INSERT INTO app.world_fact (organization_id, environment_id, statement, sources, importance, replaces, changes, first_at)
      VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $8::timestamptz)
    `, [this.context.organizationId, environmentId, fact.statement, JSON.stringify(fact.sources), fact.importance ?? 3,
      replacedId, Number(row.changes) + 1, row.first_at]);
    return true;
  }

  async #lockFacts(environmentId: string): Promise<void> {
    await this.client.query("SELECT pg_advisory_xact_lock(hashtextextended('world_fact:' || $1::text, 0))", [environmentId]);
  }

  /** With WORLD_FACTS_MAX active, retires the oldest with the fewest Sources first, so one more fits; returns their ids. */
  async #makeRoom(environmentId: string): Promise<readonly string[]> {
    const active = await this.client.query<Row>(`
      SELECT id FROM app.world_fact
      WHERE organization_id = $1 AND environment_id = $2 AND retired_at IS NULL
      ORDER BY jsonb_array_length(sources), established_at, id
    `, [this.context.organizationId, environmentId]);
    // The oldest with the fewest Sources: fewest first, then oldest.
    const room = Math.max(0, active.rows.length - (WORLD_FACTS_MAX - 1));
    const made = active.rows.slice(0, room).map((row) => String(row.id));
    if (made.length > 0) {
      await this.client.query(`
        UPDATE app.world_fact SET retired_at = now(), retired_reason = 'Made room for a newer fact.'
        WHERE organization_id = $1 AND environment_id = $2 AND id = ANY($3::uuid[]) AND retired_at IS NULL
      `, [this.context.organizationId, environmentId, made]);
    }
    return made;
  }

  async retireWorldFact(environmentId: string, factId: string, reason: string): Promise<boolean> {
    this.#assertScope(environmentId);
    const result = await this.client.query(`
      UPDATE app.world_fact SET retired_at = now(), retired_reason = $4
      WHERE organization_id = $1 AND environment_id = $2 AND id = $3 AND retired_at IS NULL
    `, [this.context.organizationId, environmentId, factId, reason.slice(0, 300)]);
    return result.rowCount === 1;
  }

  async worldDecisions(environmentId: string): Promise<readonly WorldDecision[]> {
    this.#assertScope(environmentId);
    const result = await this.client.query<Row>(`
      SELECT id, statement, status, agreed_by, sources, established_at, importance, changes, first_at FROM app.world_decision
      WHERE organization_id = $1 AND environment_id = $2 AND retired_at IS NULL
      ORDER BY established_at, id
    `, [this.context.organizationId, environmentId]);
    const chains = await this.client.query<Row>(`
      WITH RECURSIVE chain AS (
        SELECT a.id AS root, p.statement, p.status, p.established_at, p.retired_at, p.supersedes, 1 AS depth
        FROM app.world_decision a
        JOIN app.world_decision p ON p.organization_id = a.organization_id AND p.environment_id = a.environment_id AND p.id = a.supersedes
        WHERE a.organization_id = $1 AND a.environment_id = $2 AND a.retired_at IS NULL
        UNION ALL
        SELECT c.root, p.statement, p.status, p.established_at, p.retired_at, p.supersedes, c.depth + 1
        FROM chain c
        JOIN app.world_decision p ON p.organization_id = $1 AND p.environment_id = $2 AND p.id = c.supersedes
        WHERE c.depth < $3
      )
      SELECT root, statement, status, established_at, retired_at FROM chain ORDER BY root, depth
    `, [this.context.organizationId, environmentId, DECISION_HISTORY_GIVEN]);
    const before = new Map<string, WorldDecisionBefore[]>();
    for (const row of chains.rows) {
      const list = before.get(String(row.root)) ?? [];
      list.push({
        statement: String(row.statement), status: row.status as "open" | "standing",
        establishedAt: isoTime(row.established_at), retiredAt: row.retired_at === null ? null : isoTime(row.retired_at),
      });
      before.set(String(row.root), list);
    }
    return result.rows.map((row) => ({
      id: String(row.id), statement: String(row.statement), status: row.status as "open" | "standing",
      agreedBy: Array.isArray(row.agreed_by) ? row.agreed_by.map(String) : [],
      sources: Array.isArray(row.sources) ? row.sources : [],
      establishedAt: isoTime(row.established_at), importance: Number(row.importance),
      history: before.get(String(row.id)) ?? [], changes: Number(row.changes), firstAt: isoTime(row.first_at),
    }));
  }

  async addWorldDecision(environmentId: string, decision: NewWorldDecision): Promise<readonly string[]> {
    this.#assertScope(environmentId);
    await this.#lockDecisions(environmentId);
    const made = await this.#makeDecisionRoom(environmentId);
    await this.client.query(`
      INSERT INTO app.world_decision (organization_id, environment_id, statement, status, agreed_by, sources, importance, established_at, first_at)
      SELECT $1, $2, $3, $4, $5::text[], $6::jsonb, $7, stamp.at, stamp.at FROM (SELECT clock_timestamp() AS at) AS stamp
    `, [this.context.organizationId, environmentId, decision.statement, decision.status,
      decision.agreedBy, JSON.stringify(decision.sources), decision.importance ?? 3]);
    return made;
  }

  async supersedWorldDecision(environmentId: string, supersededId: string, decision: NewWorldDecision): Promise<boolean> {
    this.#assertScope(environmentId);
    await this.#lockDecisions(environmentId);
    const superseded = await this.client.query<Row>(`
      UPDATE app.world_decision SET retired_at = clock_timestamp(), retired_reason = 'Superseded by a newer decision.'
      WHERE organization_id = $1 AND environment_id = $2 AND id = $3 AND retired_at IS NULL
      RETURNING changes, first_at::text AS first_at
    `, [this.context.organizationId, environmentId, supersededId]);
    const row = superseded.rows[0];
    if (row === undefined) return false;
    await this.#makeDecisionRoom(environmentId);
    await this.client.query(`
      INSERT INTO app.world_decision (organization_id, environment_id, statement, status, agreed_by, sources, importance, supersedes, changes, first_at)
      VALUES ($1, $2, $3, $4, $5::text[], $6::jsonb, $7, $8, $9, $10::timestamptz)
    `, [this.context.organizationId, environmentId, decision.statement, decision.status,
      decision.agreedBy, JSON.stringify(decision.sources), decision.importance ?? 3,
      supersededId, Number(row.changes) + 1, row.first_at]);
    return true;
  }

  async #lockDecisions(environmentId: string): Promise<void> {
    await this.client.query("SELECT pg_advisory_xact_lock(hashtextextended('world_decision:' || $1::text, 0))", [environmentId]);
  }

  async #makeDecisionRoom(environmentId: string): Promise<readonly string[]> {
    const active = await this.client.query<Row>(`
      SELECT id FROM app.world_decision
      WHERE organization_id = $1 AND environment_id = $2 AND retired_at IS NULL
      ORDER BY importance, established_at, id
    `, [this.context.organizationId, environmentId]);
    const room = Math.max(0, active.rows.length - (WORLD_DECISIONS_MAX - 1));
    const made = active.rows.slice(0, room).map((row) => String(row.id));
    if (made.length > 0) {
      await this.client.query(`
        UPDATE app.world_decision SET retired_at = clock_timestamp(), retired_reason = 'Made room for a newer decision.'
        WHERE organization_id = $1 AND environment_id = $2 AND id = ANY($3::uuid[]) AND retired_at IS NULL
      `, [this.context.organizationId, environmentId, made]);
    }
    return made;
  }

  async retireWorldDecision(environmentId: string, decisionId: string, reason: string): Promise<boolean> {
    this.#assertScope(environmentId);
    const result = await this.client.query(`
      UPDATE app.world_decision SET retired_at = clock_timestamp(), retired_reason = $4
      WHERE organization_id = $1 AND environment_id = $2 AND id = $3 AND retired_at IS NULL
    `, [this.context.organizationId, environmentId, decisionId, reason.slice(0, 300)]);
    return result.rowCount === 1;
  }

  async saveSummary(environmentId: string, summary: WorldSummary & Readonly<{ thoughtsThroughId?: string | null }>): Promise<boolean> {
    this.#assertScope(environmentId);
    const result = await this.client.query(`
      INSERT INTO app.world_summary (organization_id, environment_id, summary, through_sequence, thoughts_through)
      VALUES ($1, $2, $3, $4, (SELECT created_at FROM app.mate_thought WHERE organization_id = $1 AND environment_id = $2 AND id = $5))
      ON CONFLICT (organization_id, environment_id) DO UPDATE
        SET summary = EXCLUDED.summary, through_sequence = GREATEST(app.world_summary.through_sequence, EXCLUDED.through_sequence),
            thoughts_through = GREATEST(app.world_summary.thoughts_through, EXCLUDED.thoughts_through), updated_at = now()
        WHERE app.world_summary.through_sequence < EXCLUDED.through_sequence
          OR (EXCLUDED.thoughts_through IS NOT NULL
              AND (app.world_summary.thoughts_through IS NULL OR app.world_summary.thoughts_through < EXCLUDED.thoughts_through))
    `, [this.context.organizationId, environmentId, summary.summary.slice(0, 4_000), summary.throughSequence, summary.thoughtsThroughId ?? null]);
    return result.rowCount === 1;
  }

  async since(environmentId: string, sequence: number, limit = 120): Promise<readonly ChannelMessageRecord[]> {
    this.#assertScope(environmentId);
    const result = await this.client.query<Row>(`
      SELECT * FROM app.channel_message
      WHERE organization_id = $1 AND environment_id = $2 AND sequence > $3
      ORDER BY sequence LIMIT $4
    `, [this.context.organizationId, environmentId, sequence, Math.max(1, Math.min(limit, 500))]);
    return result.rows.map(toMessage);
  }

  async saveContinuity(environmentId: string, mateId: string, continuity: Readonly<Record<string, unknown>>,
    expectedVersion: number): Promise<boolean> {
    this.#assertScope(environmentId);
    const result = await this.client.query(`
      UPDATE app.mate SET continuity = $4::jsonb, version = version + 1, updated_at = now()
      WHERE organization_id = $1 AND environment_id = $2 AND id = $3 AND version = $5
    `, [this.context.organizationId, environmentId, mateId, JSON.stringify(continuity), expectedVersion]);
    return result.rowCount === 1;
  }

  async holdConversation(environmentId: string): Promise<string | null> {
    this.#assertScope(environmentId);
    await this.client.query("SELECT pg_advisory_xact_lock(hashtextextended('channel:' || $1::text, 0))", [environmentId]);
    const result = await this.client.query<Row>(`
      SELECT id FROM app.channel_message
      WHERE organization_id = $1 AND environment_id = $2 AND sender_kind <> 'director'
      ORDER BY sequence DESC LIMIT 1
    `, [this.context.organizationId, environmentId]);
    return result.rows[0] === undefined ? null : String(result.rows[0].id);
  }

  async recordThought(thought: NewMateThought): Promise<boolean> {
    this.#assertScope(thought.environmentId);
    const result = await this.client.query(`
      INSERT INTO app.mate_thought (
        organization_id, environment_id, mate_id, perception_id, perception_kind, moment_id, after_sequence,
        urge_step, urge, scaled_urge, importance, reason, thought, cited_ids, spoke, channel_message_id
      ) VALUES (
        $1, $2, $3, $4, $5, $6,
        (SELECT coalesce(max(sequence), 0) FROM app.channel_message WHERE organization_id = $1 AND environment_id = $2),
        $15, $7, $8, $9, $10, $11, $12::text[], $13, $14
      )
      ON CONFLICT (mate_id, perception_id) DO NOTHING
    `, [
      this.context.organizationId, thought.environmentId, thought.mateId, thought.perceptionId, thought.perceptionKind, thought.momentId,
      thought.urge, thought.scaledUrge, thought.importance, thought.reason, thought.text, [...thought.cites],
      thought.channelMessageId !== null, thought.channelMessageId, thought.urgeStep,
    ]);
    return result.rowCount === 1;
  }

  async markThoughtSpoke(environmentId: string, mateId: string, perceptionId: string, messageId: string): Promise<boolean> {
    this.#assertScope(environmentId);
    const result = await this.client.query(`
      UPDATE app.mate_thought SET spoke = true, channel_message_id = $5
      WHERE organization_id = $1 AND environment_id = $2 AND mate_id = $3 AND perception_id = $4 AND channel_message_id IS NULL
    `, [this.context.organizationId, environmentId, mateId, perceptionId, messageId]);
    return result.rowCount === 1;
  }

  async thoughtsAbout(environmentId: string, perceptionId: string): Promise<readonly MateThoughtRecord[]> {
    this.#assertScope(environmentId);
    const result = await this.client.query<Row>(`
      SELECT * FROM app.mate_thought
      WHERE organization_id = $1 AND environment_id = $2 AND perception_id = $3
      ORDER BY created_at, id
    `, [this.context.organizationId, environmentId, perceptionId]);
    return result.rows.map(toThought);
  }

  async thoughtsInMoment(environmentId: string, momentId: string): Promise<readonly MateThoughtRecord[]> {
    this.#assertScope(environmentId);
    const result = await this.client.query<Row>(`
      SELECT * FROM app.mate_thought
      WHERE organization_id = $1 AND environment_id = $2 AND moment_id = $3
      ORDER BY created_at, id
    `, [this.context.organizationId, environmentId, momentId]);
    return result.rows.map(toThought);
  }

  async thoughtsFor(environmentId: string, mateId: string, sinceSequence: number): Promise<readonly MateThoughtRecord[]> {
    this.#assertScope(environmentId);
    const result = await this.client.query<Row>(`
      SELECT * FROM app.mate_thought
      WHERE organization_id = $1 AND environment_id = $2 AND mate_id = $3 AND after_sequence > $4
      ORDER BY created_at, id
    `, [this.context.organizationId, environmentId, mateId, sinceSequence]);
    return result.rows.map(toThought);
  }

  async recentThoughtsFor(environmentId: string, mateId: string, limit: number): Promise<readonly MateThoughtRecord[]> {
    this.#assertScope(environmentId);
    const result = await this.client.query<Row>(`
      SELECT * FROM app.mate_thought
      WHERE organization_id = $1 AND environment_id = $2 AND mate_id = $3
      ORDER BY after_sequence DESC, created_at DESC, id DESC
      LIMIT $4
    `, [this.context.organizationId, environmentId, mateId, limit]);
    return result.rows.map(toThought);
  }

  async unreflectedThoughts(environmentId: string): Promise<readonly MateThoughtRecord[]> {
    this.#assertScope(environmentId);
    const result = await this.client.query<Row>(`
      SELECT t.* FROM app.mate_thought AS t
      LEFT JOIN app.world_summary AS w ON w.organization_id = t.organization_id AND w.environment_id = t.environment_id
      WHERE t.organization_id = $1 AND t.environment_id = $2 AND (w.thoughts_through IS NULL OR t.created_at > w.thoughts_through)
      ORDER BY t.created_at, t.id
    `, [this.context.organizationId, environmentId]);
    return result.rows.map(toThought);
  }

  async lastSaidBy(environmentId: string, mateId: string): Promise<string | null> {
    this.#assertScope(environmentId);
    const result = await this.client.query<Row>(`
      SELECT body FROM app.channel_message
      WHERE organization_id = $1 AND environment_id = $2 AND sender_kind = 'mate' AND sender_mate_id = $3
      ORDER BY sequence DESC LIMIT 1
    `, [this.context.organizationId, environmentId, mateId]);
    return result.rows[0] === undefined ? null : String(result.rows[0].body);
  }

  async memberMessageContext(environmentId: string, messageId: string): Promise<MemberMessageContext | null> {
    this.#assertScope(environmentId);
    const result = await this.client.query<Row>(`
      SELECT m.addressee_mate_ids, p.sequence AS previous_sequence, p.created_at AS previous_at
      FROM app.channel_message AS m
      LEFT JOIN LATERAL (
        SELECT q.sequence, q.created_at FROM app.channel_message AS q
        WHERE q.organization_id = m.organization_id AND q.environment_id = m.environment_id
          AND q.sender_kind = 'member' AND q.sender_user_id = m.sender_user_id AND q.sequence < m.sequence
        ORDER BY q.sequence DESC LIMIT 1
      ) AS p ON true
      WHERE m.organization_id = $1 AND m.environment_id = $2 AND m.id = $3 AND m.sender_kind = 'member'
    `, [this.context.organizationId, environmentId, messageId]);
    const row = result.rows[0];
    if (row === undefined) return null;
    return {
      addresseeMateIds: uuidArray(row.addressee_mate_ids),
      previous: row.previous_sequence === null ? null : { sequence: Number(row.previous_sequence), at: isoTime(row.previous_at) },
    };
  }

  async readingsBetween(environmentId: string, providerId: string, after: string | null, upTo: string, limit = 10): Promise<readonly ChannelObservation[]> {
    this.#assertScope(environmentId);
    const result = await this.client.query<Row>(`
      SELECT o.id, o.provider_id, p.display_alias, o.observation_type, o.fact, o.received_at, o.source_time, o.media_ids,
        CASE WHEN o.fact ? 'deviceTime' THEN EXISTS (
          SELECT 1 FROM app.installed_device AS d
          JOIN catalog.device_model AS m
            ON m.id = d.device_model_id
            OR m.id IN (SELECT part.device_model_id FROM app.installed_device_part AS part WHERE part.provider_id = d.provider_id)
          CROSS JOIN LATERAL jsonb_array_elements(m.capability_definitions) AS item
          WHERE d.provider_id = o.provider_id AND item->>'name' = o.observation_type AND item->>'reports' = 'event') ELSE false END AS is_event
      FROM app.observation AS o
      JOIN app.provider AS p ON p.id = o.provider_id AND p.organization_id = o.organization_id AND p.environment_id = o.environment_id
      WHERE o.organization_id = $1 AND o.environment_id = $2 AND o.provider_id = $3
        AND ($4::timestamptz IS NULL OR o.received_at > $4::timestamptz) AND o.received_at <= $5::timestamptz
        AND NOT EXISTS (SELECT 1 FROM app.provider_capability AS h
          WHERE h.provider_id = o.provider_id AND h.name = o.observation_type
            AND (h.hidden_by_owner OR (NOT h.owner_enabled AND h.kind IN ('read', 'query'))) AND h.removed_at IS NULL)
      ORDER BY o.received_at DESC LIMIT $6
    `, [this.context.organizationId, environmentId, providerId, after, upTo, Math.max(1, Math.min(limit, 50))]);
    return result.rows.map(toObservation).reverse();
  }

  async deviceCards(environmentId: string, providerId: string, limit = 20): Promise<readonly ChannelMessageRecord[] | null> {
    this.#assertScope(environmentId);
    if (!UUID.test(providerId)) return null;
    const device = await this.client.query<Row>(`
      SELECT 1 FROM app.provider AS p
      JOIN app.installed_device AS d ON d.provider_id = p.id AND d.organization_id = p.organization_id AND d.environment_id = p.environment_id
      WHERE p.organization_id = $1 AND p.environment_id = $2 AND p.id = $3 AND p.removed_at IS NULL
    `, [this.context.organizationId, environmentId, providerId]);
    if (device.rows.length === 0) return null;
    // Walks the World's Channel newest first (channel_message_recent_idx) and stops at the limit.
    const result = await this.client.query<Row>(`
      SELECT m.* FROM app.channel_message AS m
      WHERE m.organization_id = $1 AND m.environment_id = $2 AND m.sender_kind = 'card'
        AND (EXISTS (SELECT 1 FROM app.observation AS o
                     WHERE o.organization_id = m.organization_id AND o.environment_id = m.environment_id
                       AND o.provider_id = $3 AND o.id = ANY (m.observation_ids))
             OR EXISTS (SELECT 1 FROM app.action_record AS a
                        WHERE a.organization_id = m.organization_id AND a.environment_id = m.environment_id
                          AND a.provider_id = $3 AND a.id::text = m.request->>'outcomeOf'))
      ORDER BY m.sequence DESC LIMIT $4
    `, [this.context.organizationId, environmentId, providerId, Math.max(1, Math.min(limit, 50))]);
    return result.rows.map(toMessage);
  }

  async crew(environmentId: string): Promise<readonly ChannelMate[]> {
    this.#assertScope(environmentId);
    const mates = await this.client.query<Row>(`
      SELECT m.id, m.display_name, m.profile, m.continuity, m.version, e.provider_id, p.display_alias
      FROM app.mate AS m
      LEFT JOIN app.embodiment AS e ON e.mate_id = m.id
      LEFT JOIN app.provider AS p ON p.id = e.provider_id AND p.removed_at IS NULL
      WHERE m.organization_id = $1 AND m.environment_id = $2 AND m.removed_at IS NULL
        -- A Mate whose device is paused sleeps: it is not part of the conversation.
        AND (p.id IS NULL OR p.paused_at IS NULL)
      ORDER BY m.display_name
    `, [this.context.organizationId, environmentId]);
    const crew: ChannelMate[] = [];
    for (const row of mates.rows) {
      const providerId = row.provider_id === null || row.display_alias === null ? null : String(row.provider_id);
      crew.push({
        id: String(row.id),
        name: String(row.display_name),
        profile: isRecord(row.profile) ? row.profile : {},
        continuity: isRecord(row.continuity) ? row.continuity : {},
        version: Number(row.version ?? 0),
        body: providerId === null ? null : {
          providerId,
          alias: String(row.display_alias),
          // A Mate knows its Body: a sense that is Off is listed too, so its Mate is told it is off (the owner's decision,
          // replacing Device cards at a glance 7.3's "not as an ability"); its readings never are.
          capabilities: await this.#withFactCounts(environmentId, String(row.id), providerId, await this.#capabilities(environmentId, providerId, true)),
          latest: await this.#latest(environmentId, providerId),
          senseReadings: await this.#senseReadings(environmentId, providerId),
          knowledge: await this.#knowledge(environmentId, String(row.id), providerId),
        },
      });
    }
    return crew;
  }

  async mateById(environmentId: string, mateId: string): Promise<ChannelMate | null> {
    this.#assertScope(environmentId);
    const result = await this.client.query<Row>(`
      SELECT m.id, m.display_name, m.profile, m.continuity, m.version, e.provider_id, p.display_alias
      FROM app.mate AS m
      LEFT JOIN app.embodiment AS e ON e.mate_id = m.id
      LEFT JOIN app.provider AS p ON p.id = e.provider_id AND p.removed_at IS NULL
      WHERE m.organization_id = $1 AND m.environment_id = $2 AND m.id = $3 AND m.removed_at IS NULL
    `, [this.context.organizationId, environmentId, mateId]);
    if (result.rows.length === 0) return null;
    const row = result.rows[0]!;
    const providerId = row.provider_id === null || row.display_alias === null ? null : String(row.provider_id);
    return {
      id: String(row.id),
      name: String(row.display_name),
      profile: isRecord(row.profile) ? row.profile : {},
      continuity: isRecord(row.continuity) ? row.continuity : {},
      version: Number(row.version ?? 0),
      body: providerId === null ? null : {
        providerId,
        alias: String(row.display_alias),
        capabilities: await this.#capabilities(environmentId, providerId),
        latest: [],
      },
    };
  }

  async capabilityDefinitions(environmentId: string, providerId: string, names: readonly string[]): Promise<readonly CapabilityDefinition[]> {
    this.#assertScope(environmentId);
    if (names.length === 0) return [];
    const result = await this.client.query<Row>(`
      SELECT wanted.name, coalesce(own.definition, anywhere.definition) AS definition
      FROM unnest($4::text[]) AS wanted(name)
      LEFT JOIN LATERAL (
        SELECT item AS definition
        FROM app.installed_device AS d
        JOIN catalog.device_model AS m
          ON m.id = d.device_model_id
          OR m.id IN (SELECT part.device_model_id FROM app.installed_device_part AS part WHERE part.provider_id = d.provider_id)
        CROSS JOIN LATERAL jsonb_array_elements(m.capability_definitions) AS item
        WHERE d.organization_id = $1 AND d.environment_id = $2 AND d.provider_id = $3 AND item->>'name' = wanted.name
        ORDER BY m.slug
        LIMIT 1
      ) AS own ON true
      LEFT JOIN LATERAL (
        SELECT item AS definition
        FROM catalog.device_model AS m
        CROSS JOIN LATERAL jsonb_array_elements(m.capability_definitions) AS item
        WHERE item->>'name' = wanted.name
        ORDER BY m.slug
        LIMIT 1
      ) AS anywhere ON own.definition IS NULL
      WHERE coalesce(own.definition, anywhere.definition) IS NOT NULL
    `, [this.context.organizationId, environmentId, providerId, [...names]]);
    return result.rows.map((row) => {
      const definition = isRecord(row.definition) ? row.definition : {};
      const entry = actionEntryOf(definition);
      return {
        name: String(row.name),
        ...(typeof definition.summary === "string" && definition.summary.trim() !== "" ? { summary: definition.summary } : {}),
        ...(entry === undefined ? {} : { action: entry }),
      };
    });
  }

  async observation(environmentId: string, observationId: string): Promise<ChannelObservation | null> {
    this.#assertScope(environmentId);
    const result = await this.client.query<Row>(`
      SELECT o.id, o.provider_id, p.display_alias, o.observation_type, o.fact, o.received_at, o.source_time, o.media_ids,
        CASE WHEN o.fact ? 'deviceTime' THEN EXISTS (
          SELECT 1 FROM app.installed_device AS d
          JOIN catalog.device_model AS m
            ON m.id = d.device_model_id
            OR m.id IN (SELECT part.device_model_id FROM app.installed_device_part AS part WHERE part.provider_id = d.provider_id)
          CROSS JOIN LATERAL jsonb_array_elements(m.capability_definitions) AS item
          WHERE d.provider_id = o.provider_id AND item->>'name' = o.observation_type AND item->>'reports' = 'event') ELSE false END AS is_event
      FROM app.observation AS o
      JOIN app.provider AS p ON p.id = o.provider_id AND p.organization_id = o.organization_id AND p.environment_id = o.environment_id
      WHERE o.organization_id = $1 AND o.environment_id = $2 AND o.id = $3
    `, [this.context.organizationId, environmentId, observationId]);
    const row = result.rows[0];
    return row === undefined ? null : toObservation(row);
  }

  async routing(environmentId: string, providerId: string): Promise<ObservationRouting | null> {
    this.#assertScope(environmentId);
    const result = await this.client.query<Row>(`
      SELECT p.display_alias, d.trigger_settings, e.mate_id
      FROM app.provider AS p
      JOIN app.installed_device AS d ON d.provider_id = p.id
      LEFT JOIN app.embodiment AS e ON e.provider_id = p.id
      WHERE p.organization_id = $1 AND p.environment_id = $2 AND p.id = $3 AND p.removed_at IS NULL
        AND p.paused_at IS NULL
    `, [this.context.organizationId, environmentId, providerId]);
    const row = result.rows[0];
    if (row === undefined) return null;
    return {
      providerAlias: String(row.display_alias),
      mateId: row.mate_id === null ? null : String(row.mate_id),
      capabilities: await this.#capabilities(environmentId, providerId),
      triggerSettings: isRecord(row.trigger_settings) ? row.trigger_settings : {},
    };
  }

  /**
   * Pass on readings that changed: the capability's last judgement, or null when there is none, with the device's row
   * locked until this transaction ends, so two jobs for one device take turns.
   */
  async takeTriggerJudgement(environmentId: string, providerId: string, capability: string): Promise<TriggerJudgementRecord | null> {
    this.#assertScope(environmentId);
    const result = await this.client.query<Row>(
      "SELECT app.take_trigger_judgement($1, $2, $3) AS judgement", [environmentId, providerId, capability]);
    const judgement = result.rows[0]?.judgement;
    if (!isRecord(judgement) || typeof judgement.inCondition !== "boolean" || typeof judgement.value !== "string"
      || typeof judgement.at !== "string") return null;
    const recent = Array.isArray(judgement.recent)
      ? judgement.recent.filter((item): item is { id: string; fired: boolean } =>
        isRecord(item) && typeof item.id === "string" && typeof item.fired === "boolean").map((item) => ({ id: item.id, fired: item.fired }))
      : undefined;
    return { inCondition: judgement.inCondition, value: judgement.value, at: judgement.at,
      ...(typeof judgement.fired === "boolean" ? { fired: judgement.fired } : {}),
      ...(typeof judgement.id === "string" ? { id: judgement.id } : {}),
      ...(recent === undefined ? {} : { recent }) };
  }

  /** Records the capability's new judgement; the database keeps it only when its reading is later than the one recorded. */
  async recordTriggerJudgement(environmentId: string, providerId: string, capability: string, judgement: TriggerJudgementRecord): Promise<void> {
    this.#assertScope(environmentId);
    await this.client.query("SELECT app.record_trigger_judgement($1, $2, $3, $4::jsonb)", [
      environmentId, providerId, capability,
      JSON.stringify({ inCondition: judgement.inCondition, value: judgement.value, at: judgement.at,
        ...(judgement.fired === undefined ? {} : { fired: judgement.fired }),
        ...(judgement.id === undefined ? {} : { id: judgement.id }),
        ...(judgement.recent === undefined ? {} : { recent: judgement.recent.map((item) => ({ id: item.id, fired: item.fired })) }) }),
    ]);
  }

  async direction(environmentId: string): Promise<WorldDirection | null> {
    this.#assertScope(environmentId);
    const result = await this.client.query<Row>(`
      SELECT name, description, director, time_zone,
        director->>'mode' = 'live' AND app.director_in_hours(director, time_zone) AS acts_on_its_own
      FROM app.environment WHERE organization_id = $1 AND id = $2
    `, [this.context.organizationId, environmentId]);
    const row = result.rows[0];
    if (row === undefined) return null;
    const director = isRecord(row.director) ? row.director : {};
    const minutes = Number(director.heartbeatMinutes);
    return {
      name: String(row.name),
      description: typeof row.description === "string" ? row.description : "",
      scenario: typeof director.scenario === "string" ? director.scenario : "",
      heartbeatMinutes: Number.isInteger(minutes) && minutes > 0 ? minutes : null,
      actsOnItsOwn: row.acts_on_its_own === true,
      timeZone: typeof row.time_zone === "string" && row.time_zone ? row.time_zone : "UTC",
    };
  }

  async sharedReadings(environmentId: string): Promise<readonly ChannelObservation[]> {
    this.#assertScope(environmentId);
    const result = await this.client.query<Row>(`
      SELECT DISTINCT ON (o.provider_id)
        o.id, o.provider_id, p.display_alias, o.observation_type, o.fact, o.received_at, o.source_time, o.media_ids,
        CASE WHEN o.fact ? 'deviceTime' THEN EXISTS (
          SELECT 1 FROM app.installed_device AS d
          JOIN catalog.device_model AS m
            ON m.id = d.device_model_id
            OR m.id IN (SELECT part.device_model_id FROM app.installed_device_part AS part WHERE part.provider_id = d.provider_id)
          CROSS JOIN LATERAL jsonb_array_elements(m.capability_definitions) AS item
          WHERE d.provider_id = o.provider_id AND item->>'name' = o.observation_type AND item->>'reports' = 'event') ELSE false END AS is_event
      FROM app.observation AS o
      JOIN app.provider AS p ON p.id = o.provider_id AND p.organization_id = o.organization_id AND p.environment_id = o.environment_id
      WHERE o.organization_id = $1 AND o.environment_id = $2 AND p.removed_at IS NULL AND p.paused_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM app.embodiment AS e WHERE e.provider_id = o.provider_id)
        AND NOT EXISTS (SELECT 1 FROM app.provider_capability AS h
          WHERE h.provider_id = o.provider_id AND h.name = o.observation_type
            AND (h.hidden_by_owner OR (NOT h.owner_enabled AND h.kind IN ('read', 'query'))) AND h.removed_at IS NULL)
      ORDER BY o.provider_id, o.received_at DESC
    `, [this.context.organizationId, environmentId]);
    return result.rows.map(toObservation);
  }

  async stillKey(environmentId: string, mediaIds: readonly string[]): Promise<string | null> {
    this.#assertScope(environmentId);
    if (mediaIds.length === 0) return null;
    const result = await this.client.query<Row>(`
      SELECT object_key FROM app.media_object
      WHERE organization_id = $1 AND environment_id = $2 AND id = ANY($3::uuid[])
        AND media_kind = 'still' AND mime_type = 'image/jpeg' AND status = 'available'
      ORDER BY captured_at DESC NULLS LAST LIMIT 1
    `, [this.context.organizationId, environmentId, [...mediaIds]]);
    return result.rows[0] ? String(result.rows[0].object_key) : null;
  }

  async publicStillKey(environmentId: string, mediaId: string, from: string): Promise<string | null> {
    this.#assertScope(environmentId);
    if (!UUID.test(mediaId)) return null;
    const result = await this.client.query<Row>(`
      SELECT s.object_key FROM app.media_object AS s
      WHERE s.organization_id = $1 AND s.environment_id = $2 AND s.id = $3::uuid
        AND s.media_kind = 'still' AND s.mime_type = 'image/jpeg' AND s.status = 'available'
        AND (
          EXISTS (SELECT 1 FROM app.channel_message AS m
            WHERE m.organization_id = $1 AND m.environment_id = $2 AND m.created_at >= $4::timestamptz
              AND $3::uuid = ANY (m.media_ids))
          OR EXISTS (SELECT 1 FROM app.action_record AS a
            JOIN app.channel_message AS m ON m.id = a.channel_message_id
            JOIN app.observation AS o ON o.id = a.result_observation_id
            WHERE a.organization_id = $1 AND a.environment_id = $2 AND a.approval_status <> 'pending'
              AND m.organization_id = $1 AND m.environment_id = $2 AND m.created_at >= $4::timestamptz
              -- Only a Mate's line shows an action, as the public view gives it.
              AND m.sender_kind = 'mate'
              AND o.organization_id = $1 AND o.environment_id = $2 AND o.media_ids @> jsonb_build_array($5::text))
        )
      LIMIT 1
    `, [this.context.organizationId, environmentId, mediaId, from, mediaId.toLowerCase()]);
    return result.rows[0] ? String(result.rows[0].object_key) : null;
  }

  async publicClipKey(environmentId: string, clipId: string, from: string): Promise<Readonly<{ objectKey: string; startsAfterSeconds: number | null }> | null> {
    this.#assertScope(environmentId);
    if (!UUID.test(clipId)) return null;
    const result = await this.client.query<Row>(`
      SELECT c.object_key, c.captured_offset_seconds FROM app.media_object AS c
      WHERE c.organization_id = $1 AND c.environment_id = $2 AND c.id = $3::uuid
        AND c.media_kind = 'clip' AND c.mime_type = 'video/mp4' AND c.status = 'available'
        AND (
          -- A clip a public line carries.
          EXISTS (SELECT 1 FROM app.channel_message AS m
            WHERE m.organization_id = $1 AND m.environment_id = $2 AND m.created_at >= $4::timestamptz
              AND $3::uuid = ANY (m.media_ids))
          -- A detection's newest clip, on a public line its own Mate said citing it (Requirement 5.5), as detectionClips finds it.
          OR EXISTS (SELECT 1 FROM app.observation AS o
            JOIN app.embodiment AS e
              ON e.organization_id = o.organization_id AND e.environment_id = o.environment_id AND e.provider_id = o.provider_id
            JOIN app.channel_message AS m
              ON m.organization_id = o.organization_id AND m.environment_id = o.environment_id
             AND m.sender_kind = 'mate' AND m.sender_mate_id = e.mate_id AND o.id = ANY (m.observation_ids)
            WHERE o.organization_id = $1 AND o.environment_id = $2 AND o.id = c.observation_id
              AND m.created_at >= $4::timestamptz
              AND NOT EXISTS (SELECT 1 FROM app.provider_capability AS h
                WHERE h.provider_id = o.provider_id AND h.name = o.observation_type
                  AND (h.hidden_by_owner OR (NOT h.owner_enabled AND h.kind IN ('read', 'query'))) AND h.removed_at IS NULL)
              AND NOT EXISTS (SELECT 1 FROM app.media_object AS newer
                WHERE newer.organization_id = c.organization_id AND newer.environment_id = c.environment_id
                  AND newer.observation_id = c.observation_id AND newer.media_kind = 'clip' AND newer.status = 'available'
                  AND (newer.created_at > c.created_at OR (newer.created_at = c.created_at AND newer.id < c.id))))
        )
    `, [this.context.organizationId, environmentId, clipId, from]);
    const row = result.rows[0];
    if (row === undefined) return null;
    return { objectKey: String(row.object_key), startsAfterSeconds: row.captured_offset_seconds === null ? null : Number(row.captured_offset_seconds) };
  }

  async clipKey(environmentId: string, mediaIds: readonly string[]): Promise<string | null> {
    this.#assertScope(environmentId);
    if (mediaIds.length === 0) return null;
    const result = await this.client.query<Row>(`
      SELECT object_key FROM app.media_object
      WHERE organization_id = $1 AND environment_id = $2 AND id = ANY($3::uuid[])
        AND media_kind = 'clip' AND mime_type = 'video/mp4' AND status = 'available'
      ORDER BY captured_at DESC NULLS LAST LIMIT 1
    `, [this.context.organizationId, environmentId, [...mediaIds]]);
    return result.rows[0] ? String(result.rows[0].object_key) : null;
  }

  async clipKeyForObservation(environmentId: string, observationId: string): Promise<string | null> {
    this.#assertScope(environmentId);
    const result = await this.client.query<Row>(`
      SELECT object_key FROM app.media_object
      WHERE organization_id = $1 AND environment_id = $2
        AND observation_id = $3 AND media_kind = 'clip' AND status = 'available'
      LIMIT 1
    `, [this.context.organizationId, environmentId, observationId]);
    return result.rows[0] ? String(result.rows[0].object_key) : null;
  }

  async clipIds(environmentId: string, mediaIds: readonly string[]): Promise<ReadonlySet<string>> {
    this.#assertScope(environmentId);
    if (mediaIds.length === 0) return new Set();
    const result = await this.client.query<Row>(`
      SELECT id FROM app.media_object
      WHERE organization_id = $1 AND environment_id = $2 AND id = ANY($3::uuid[])
        AND media_kind = 'clip' AND status = 'available'
    `, [this.context.organizationId, environmentId, [...mediaIds]]);
    return new Set(result.rows.map((row) => String(row.id)));
  }

  async detectionClips(environmentId: string, observationIds: readonly string[]): Promise<ReadonlyMap<string, DetectionClip>> {
    this.#assertScope(environmentId);
    const ids = [...new Set(observationIds.filter((id) => UUID.test(id)))];
    if (ids.length === 0) return new Map();
    const result = await this.client.query<Row>(`
      SELECT DISTINCT ON (c.observation_id) c.observation_id, c.id, e.mate_id
      FROM app.media_object AS c
      JOIN app.observation AS o
        ON o.organization_id = c.organization_id AND o.environment_id = c.environment_id AND o.id = c.observation_id
      LEFT JOIN app.embodiment AS e
        ON e.organization_id = o.organization_id AND e.environment_id = o.environment_id AND e.provider_id = o.provider_id
      WHERE c.organization_id = $1 AND c.environment_id = $2 AND c.observation_id = ANY($3::uuid[])
        AND c.media_kind = 'clip' AND c.status = 'available'
        AND NOT EXISTS (SELECT 1 FROM app.provider_capability AS h
          WHERE h.provider_id = o.provider_id AND h.name = o.observation_type
            AND (h.hidden_by_owner OR (NOT h.owner_enabled AND h.kind IN ('read', 'query'))) AND h.removed_at IS NULL)
      ORDER BY c.observation_id, c.created_at DESC, c.id
    `, [this.context.organizationId, environmentId, ids]);
    return new Map(result.rows.map((row) => [String(row.observation_id),
      { clipId: String(row.id), mateId: row.mate_id === null || row.mate_id === undefined ? null : String(row.mate_id) }]));
  }

  async clip(environmentId: string, clipId: string): Promise<Readonly<{ objectKey: string; startsAfterSeconds: number | null }> | null> {
    this.#assertScope(environmentId);
    if (!UUID.test(clipId)) return null;
    const result = await this.client.query<Row>(`
      SELECT object_key, captured_offset_seconds FROM app.media_object
      WHERE organization_id = $1 AND environment_id = $2 AND id = $3
        AND media_kind = 'clip' AND mime_type = 'video/mp4' AND status = 'available'
    `, [this.context.organizationId, environmentId, clipId]);
    const row = result.rows[0];
    if (row === undefined) return null;
    return { objectKey: String(row.object_key), startsAfterSeconds: row.captured_offset_seconds === null ? null : Number(row.captured_offset_seconds) };
  }

  async deviceClips(environmentId: string, providerId: string, limit = 10): Promise<readonly DeviceClip[]> {
    this.#assertScope(environmentId);
    if (!UUID.test(providerId)) return [];
    const result = await this.client.query<Row>(`
      SELECT c.id, c.observation_id, c.captured_offset_seconds, o.received_at, o.fact,
        (SELECT s.id FROM app.media_object AS s
          WHERE s.organization_id = o.organization_id AND s.environment_id = o.environment_id AND s.media_kind = 'still'
            AND s.status = 'available' AND s.id::text IN (SELECT jsonb_array_elements_text(o.media_ids))
          ORDER BY s.created_at, s.id LIMIT 1) AS still_id
      FROM app.media_object AS c
      JOIN app.observation AS o
        ON o.organization_id = c.organization_id AND o.environment_id = c.environment_id AND o.id = c.observation_id
      WHERE c.organization_id = $1 AND c.environment_id = $2 AND o.provider_id = $3
        AND c.media_kind = 'clip' AND c.status = 'available'
        -- Never from a sense the owner hid or switched off, as for its readings.
        AND NOT EXISTS (SELECT 1 FROM app.provider_capability AS h
          WHERE h.provider_id = o.provider_id AND h.name = o.observation_type
            AND (h.hidden_by_owner OR (NOT h.owner_enabled AND h.kind IN ('read', 'query'))) AND h.removed_at IS NULL)
      ORDER BY o.received_at DESC, c.id LIMIT $4
    `, [this.context.organizationId, environmentId, providerId, Math.max(1, Math.min(limit, 50))]);
    return result.rows.map((row) => {
      const fact = row.fact !== null && typeof row.fact === "object" ? row.fact as Record<string, unknown> : {};
      return {
        id: String(row.id),
        observationId: String(row.observation_id),
        at: (row.received_at instanceof Date ? row.received_at : new Date(String(row.received_at))).toISOString(),
        summary: typeof fact.summary === "string" && fact.summary.trim() !== "" ? fact.summary.trim() : "A detection.",
        stillId: row.still_id === null ? null : String(row.still_id),
        startsAfterSeconds: row.captured_offset_seconds === null ? null : Number(row.captured_offset_seconds),
      };
    });
  }

  async #latest(environmentId: string, providerId: string): Promise<ChannelObservation[]> {
    const result = await this.client.query<Row>(`
      SELECT o.id, o.provider_id, p.display_alias, o.observation_type, o.fact, o.received_at, o.source_time, o.media_ids,
        CASE WHEN o.fact ? 'deviceTime' THEN EXISTS (
          SELECT 1 FROM app.installed_device AS d
          JOIN catalog.device_model AS m
            ON m.id = d.device_model_id
            OR m.id IN (SELECT part.device_model_id FROM app.installed_device_part AS part WHERE part.provider_id = d.provider_id)
          CROSS JOIN LATERAL jsonb_array_elements(m.capability_definitions) AS item
          WHERE d.provider_id = o.provider_id AND item->>'name' = o.observation_type AND item->>'reports' = 'event') ELSE false END AS is_event
      FROM app.observation AS o
      JOIN app.provider AS p ON p.id = o.provider_id AND p.organization_id = o.organization_id AND p.environment_id = o.environment_id
      WHERE o.organization_id = $1 AND o.environment_id = $2 AND o.provider_id = $3
        AND NOT EXISTS (SELECT 1 FROM app.provider_capability AS h
          WHERE h.provider_id = o.provider_id AND h.name = o.observation_type
            AND (h.hidden_by_owner OR (NOT h.owner_enabled AND h.kind IN ('read', 'query'))) AND h.removed_at IS NULL)
      ORDER BY o.received_at DESC LIMIT 5
    `, [this.context.organizationId, environmentId, providerId]);
    return result.rows.map(toObservation);
  }

  /** A Mate's active Body_Facts about the Body it has now, newest first. */
  async #knowledge(environmentId: string, mateId: string, providerId: string): Promise<BodyKnowledgeFact[]> {
    const result = await this.client.query<Row>(`
      SELECT f.id, f.capability_name, f.fact, f.created_at
      FROM app.body_fact AS f
      WHERE f.organization_id = $1 AND f.environment_id = $2 AND f.mate_id = $3 AND f.provider_id = $4 AND f.retired_at IS NULL
      ORDER BY f.created_at DESC, f.id DESC
      LIMIT $5
    `, [this.context.organizationId, environmentId, mateId, providerId, BODY_KNOWLEDGE_GIVEN]);
    return result.rows.map((row) => ({
      id: String(row.id), capability: String(row.capability_name), fact: String(row.fact), at: new Date(row.created_at as string).toISOString(),
    }));
  }

  /**
   * A Mate learns its own Body: each capability with how many active Body_Facts the Mate holds about it on this Body,
   * counted over all of them (not only the newest it is given), so an older capability's facts still count.
   */
  async #withFactCounts(environmentId: string, mateId: string, providerId: string, capabilities: ChannelCapability[]): Promise<ChannelCapability[]> {
    const result = await this.client.query<Row>(`
      SELECT f.capability_name, count(*)::int AS facts
      FROM app.body_fact AS f
      WHERE f.organization_id = $1 AND f.environment_id = $2 AND f.mate_id = $3 AND f.provider_id = $4 AND f.retired_at IS NULL
      GROUP BY f.capability_name
    `, [this.context.organizationId, environmentId, mateId, providerId]);
    const counts = new Map(result.rows.map((row) => [String(row.capability_name), Number(row.facts)]));
    return capabilities.map((capability) => counts.has(capability.name) ? { ...capability, bodyFacts: counts.get(capability.name)! } : capability);
  }

  /**
   * A Mate knows its Body (Requirement 1.7): the newest reading of each of the Body's senses that is In use and not
   * folded away, so a quiet sense (a battery, a lock) is not pushed out by a busy one.
   */
  async #senseReadings(environmentId: string, providerId: string): Promise<ChannelObservation[]> {
    const result = await this.client.query<Row>(`
      SELECT o.id, o.provider_id, p.display_alias, o.observation_type, o.fact, o.received_at, o.source_time, o.media_ids, false AS is_event
      FROM app.provider_capability AS c
      JOIN app.provider AS p ON p.id = c.provider_id AND p.organization_id = c.organization_id
      CROSS JOIN LATERAL (
        SELECT * FROM app.observation AS latest
        WHERE latest.organization_id = c.organization_id AND latest.environment_id = c.environment_id
          AND latest.provider_id = c.provider_id AND latest.observation_type = c.name
        ORDER BY latest.received_at DESC LIMIT 1
      ) AS o
      WHERE c.organization_id = $1 AND c.environment_id = $2 AND c.provider_id = $3 AND c.removed_at IS NULL
        AND c.kind IN ('read', 'query') AND c.owner_enabled AND NOT c.hidden_by_owner
      ORDER BY c.name
    `, [this.context.organizationId, environmentId, providerId]);
    return result.rows.map(toObservation);
  }

  async #capabilities(environmentId: string, providerId: string, withOff = false): Promise<ChannelCapability[]> {
    const result = await this.client.query<Row>(`
      SELECT c.name, c.kind, c.status, c.owner_enabled, definition AS definition, risked.risks AS risks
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
      LEFT JOIN LATERAL (
        SELECT coalesce(jsonb_agg(jsonb_build_object('risk', item->'risk')), '[]'::jsonb) AS risks
        FROM app.installed_device AS d
        JOIN catalog.device_model AS m
          ON m.id = d.device_model_id
          OR m.id IN (SELECT part.device_model_id FROM app.installed_device_part AS part WHERE part.provider_id = d.provider_id)
        CROSS JOIN LATERAL jsonb_array_elements(m.capability_definitions) AS item
        WHERE d.provider_id = c.provider_id AND item->>'name' = c.name AND item->>'kind' = 'physical_action'
      ) AS risked ON c.kind = 'physical_action'
      WHERE c.organization_id = $1 AND c.environment_id = $2 AND c.provider_id = $3 AND c.removed_at IS NULL
        AND NOT c.hidden_by_owner AND (c.kind NOT IN ('read', 'query') OR c.owner_enabled OR $4)
      ORDER BY c.name
    `, [this.context.organizationId, environmentId, providerId, withOff]);
    // The board reports which way its camera faces; the Body's pictures point that way.
    const inventory = await this.client.query<Row>(`
      SELECT inventory FROM app.device_inventory WHERE organization_id = $1 AND environment_id = $2 AND provider_id = $3
    `, [this.context.organizationId, environmentId, providerId]);
    const parts = isRecord(inventory.rows[0]?.inventory) && Array.isArray(inventory.rows[0]!.inventory.parts) ? inventory.rows[0]!.inventory.parts : [];
    const camera = parts.find((part): part is Record<string, unknown> => isRecord(part) && part.via === "camera" && typeof part.facing === "string");
    const facing = typeof camera?.facing === "string" ? camera.facing : undefined;
    // Steer gateway cameras: a view setting's choices are this device's views, and a setting the owner limits takes
    // this device's range. Read only for a device that has such a setting.
    const steers = result.rows.some((row) => Object.values(actionEntryOf(row.definition)?.settings ?? {})
      .some((setting) => setting.type === "view" || (setting.type === "number" && setting.ownerRange === true)));
    const viewNames = !steers ? [] : (await this.client.query<Row>(`
      SELECT name FROM app.device_view WHERE organization_id = $1 AND environment_id = $2 AND provider_id = $3 AND removed_at IS NULL
      ORDER BY lower(name)
    `, [this.context.organizationId, environmentId, providerId])).rows.map((row) => String(row.name));
    const ranges = !steers ? [] : (await this.client.query<Row>(`
      SELECT capability_name, setting, smallest::float AS smallest, largest::float AS largest FROM app.action_setting_range
      WHERE organization_id = $1 AND environment_id = $2 AND provider_id = $3
    `, [this.context.organizationId, environmentId, providerId])).rows;
    const rangesOf = (capability: string) => Object.fromEntries(ranges.filter((range) => range.capability_name === capability)
      .map((range) => [String(range.setting), { smallest: Number(range.smallest), largest: Number(range.largest) }]));
    return result.rows.map((row) => {
      const definition = isRecord(row.definition) ? row.definition : {};
      const entry = actionEntryOf(definition);
      return {
        name: String(row.name),
        kind: String(row.kind),
        summary: typeof definition.summary === "string" ? definition.summary : String(row.name),
        status: row.status === "available" || row.status === "unavailable" ? row.status : "unverified" as const,
        ...(definition.trigger === undefined ? {} : { trigger: definition.trigger }),
        ...(entry === undefined ? {} : { action: steers ? entryForDevice(entry, viewNames, rangesOf(String(row.name))) : entry }),
        ...(facing !== undefined && String(row.name).startsWith("pi.camera.") ? { facing } : {}),
        ...(definition.heard === true && String(row.kind) === "read" ? { heard: true as const } : {}),
        ...(typeof definition.purpose === "string" && definition.purpose.trim() !== "" ? { purpose: definition.purpose.trim() } : {}),
        ...(typeof definition.reachesAs === "string" && definition.reachesAs.trim() !== "" && String(row.kind) === "read"
          ? { reachesAs: definition.reachesAs.trim() } : {}),
        ...(row.owner_enabled === false ? { ownerEnabled: false } : {}),
        ...(Array.isArray(definition.verbs) && definition.verbs.includes("moves") && !definition.verbs.includes("sees") ? { travels: true as const } : {}),
        ...(definition.reports === "state" || definition.reports === "event" ? { reports: definition.reports } : {}),
        ...(String(row.kind) === "physical_action"
          ? { risk: riskiest((Array.isArray(row.risks) ? row.risks : []).map((given: unknown) => riskOf(given))) } : {}),
      };
    });
  }

  #assertScope(environmentId: string): void {
    if (!this.context.environmentIds.includes(environmentId)) {
      throw new Error("That World is outside the current principal scope.");
    }
  }
}

function toMessage(row: Row): ChannelMessageRecord {
  return {
    id: String(row.id),
    sequence: Number(row.sequence),
    senderKind: row.sender_kind as ChannelSenderKind,
    senderMateId: row.sender_mate_id === null ? null : String(row.sender_mate_id),
    ...(row.sender_user_id === null || row.sender_user_id === undefined ? {} : { senderUserId: String(row.sender_user_id) }),
    senderLabel: String(row.sender_label),
    addresseeMateIds: uuidArray(row.addressee_mate_ids),
    wakeReason: row.wake_reason as ChannelWakeReason,
    body: String(row.body),
    observationIds: uuidArray(row.observation_ids),
    mediaIds: uuidArray(row.media_ids),
    request: isRecord(row.request) ? row.request : null,
    createdAt: isoTime(row.created_at),
  };
}

function toThought(row: Row): MateThoughtRecord {
  return {
    id: String(row.id),
    environmentId: String(row.environment_id),
    mateId: String(row.mate_id),
    perceptionId: String(row.perception_id),
    perceptionKind: row.perception_kind as MateThoughtRecord["perceptionKind"],
    momentId: String(row.moment_id),
    afterSequence: Number(row.after_sequence),
    urgeStep: row.urge_step === null || row.urge_step === undefined ? null : String(row.urge_step) as MateThoughtRecord["urgeStep"],
    urge: Number(row.urge),
    scaledUrge: Number(row.scaled_urge),
    importance: Number(row.importance),
    reason: String(row.reason),
    text: String(row.thought),
    cites: Array.isArray(row.cited_ids) ? row.cited_ids.map(String) : [],
    spoke: row.spoke === true,
    channelMessageId: row.channel_message_id === null ? null : String(row.channel_message_id),
    createdAt: isoTime(row.created_at),
  };
}

function toObservation(row: Row): ChannelObservation {
  return {
    id: String(row.id),
    providerId: String(row.provider_id),
    providerAlias: String(row.display_alias),
    observationType: String(row.observation_type),
    fact: row.fact,
    at: isoTime(row.received_at),
    ...(row.source_time === null || row.source_time === undefined ? {} : { sourceTime: isoTime(row.source_time) }),
    ...(row.is_event === true ? { event: true } : {}),
    mediaIds: Array.isArray(row.media_ids) ? row.media_ids.filter((id): id is string => typeof id === "string") : [],
  };
}

function uuidArray(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String);
  if (typeof value === "string" && value.startsWith("{")) return value.slice(1, -1).split(",").filter(Boolean);
  return [];
}

function isoTime(value: unknown): string {
  return value instanceof Date ? value.toISOString() : new Date(String(value)).toISOString();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
