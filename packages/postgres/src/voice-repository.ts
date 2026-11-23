import type { QueryResultRow } from "pg";

import type { RepositoryTransactionClient } from "./repositories.js";
import type { VerifiedPrincipalContext } from "./transaction-runner.js";

/**
 * A board's voice and hearing: the owner's settings on a device, what its board reads of them, a Mate's line queued to
 * be said aloud, and the audio a board may fetch. Every rule is the database's (migration 1762100000074); this only
 * calls its functions and reads what the caller may read under row-level security.
 */

/** The owner's voice and hearing settings on one device, as stored. Every key is optional. */
export type VoiceSettings = Readonly<{
  quietFrom?: string;
  quietTo?: string;
  listening?: "button" | "always";
  keepAudio?: boolean;
}>;

/** What a board reads for its own device. A switch is on only while the owner has it In use and the device is not paused. */
export type BoardVoiceSettings = Readonly<{
  speak: Readonly<{ present: boolean; enabled: boolean; working: boolean }>;
  /** `capability` is the read that gives what the board heard (its entry says `"heard": true`), or null without one. */
  listen: Readonly<{ present: boolean; enabled: boolean; capability: string | null }>;
  listening: "button" | "always";
  keepAudio: boolean;
  quietFrom: string | null;
  quietTo: string | null;
  /** It is quiet hours now, in the World's time zone. */
  quietNow: boolean;
  /** The device is a Mate's Body: only then is what it hears taken, since it is only for that Mate. */
  embodied: boolean;
  /** The name of the Mate whose Body it is, or null: in the `always` Listening_Mode a phrase must name it to be heard. */
  mateName: string | null;
}>;

/**
 * SQL that keeps out an Observation `o` of a read whose registry entry says `"heard": true`: what a board heard is for its
 * own Mate only, never the World's timeline, a Daily Episode, or anyone else (Requirement 5.2).
 */
export const NOT_HEARD_SQL = `coalesce(o.fact->'heard', 'false'::jsonb) <> 'true'::jsonb AND NOT EXISTS (SELECT 1 FROM app.installed_device AS heard_on
          JOIN catalog.device_model AS heard_model
            ON heard_model.id = heard_on.device_model_id
            OR heard_model.id IN (SELECT part.device_model_id FROM app.installed_device_part AS part WHERE part.provider_id = heard_on.provider_id)
          CROSS JOIN LATERAL jsonb_array_elements(heard_model.capability_definitions) AS heard_item
          WHERE heard_on.provider_id = o.provider_id AND heard_item->>'name' = o.observation_type AND heard_item->'heard' = 'true'::jsonb)`;

/** Everything saying a posted line aloud needs, in its turn or from a `speak` job: whether it is said, and how. */
export type SpokenLineContext = Readonly<{
  messageId: string;
  /** When the line was posted, ISO. */
  createdAt: string;
  body: string;
  senderKind: string;
  mateId: string | null;
  /** The Mate's name, for a note that tells it its words were not said. */
  mateName: string | null;
  /** A Mate knows its Body: the line is words its Mate chose to say aloud (`request.saidAloud`); no other line is spoken. */
  saidAloud: boolean;
  /** A Speak_Action for this line already exists: it is said aloud once, so nothing more is done for it. */
  queued: boolean;
  /** The voice the Mate's settings name (`profile.speechVoice`), or null. */
  speechVoice: string | null;
  /** The Mate's own Body, when it has one. */
  providerId: string | null;
  /** The Body has a speak capability, the owner has it In use and the Body is not paused. */
  speakEnabled: boolean;
  /** Its speak capability's last check passed. */
  speakWorking: boolean;
  settings: VoiceSettings;
  timeZone: string;
}>;

/**
 * A Mate knows its Body: what limits a Mate's Body's speaker now, for its Capability_Briefs. Read under the caller's
 * row-level security; the database still decides when a line is queued.
 */
export type MateSpeechState = Readonly<{
  /** The Body has a speak capability. */
  present: boolean;
  /** The owner has it In use and the Body is not paused. */
  speakEnabled: boolean;
  /** Its last check passed. */
  speakWorking: boolean;
  /** It is the owner's quiet hours now, in the World's time zone. */
  quietNow: boolean;
  /** The owner's Listening_Mode for the microphones. */
  listening: "button" | "always";
}>;

/** A Speak_Action's audio and whether it may be deleted: finished, expired before a board took it, or lost by its board. */
export type SpeechState = Readonly<{ audioId: string; done: boolean }>;

export class VoiceError extends Error {
  constructor(readonly code: "not_allowed" | "invalid_input" | "not_found", message: string) {
    super(message);
    this.name = "VoiceError";
  }
}

export interface VoiceRepository {
  /** The owner replaces a device's voice and hearing settings. */
  setSettings(environmentId: string, providerId: string, settings: VoiceSettings): Promise<void>;
  /** A board's own device's settings; only its board may read them. */
  boardSettings(): Promise<BoardVoiceSettings>;
  /** The audio id of a Speak_Action this board claimed and has not finished, or null for any other action. */
  claimedSpeech(actionId: string): Promise<string | null>;
  /** The character agent queues a Mate's line to be said aloud on its own Body; refused unless it can be. */
  queueSpeech(input: Readonly<{ environmentId: string; mateId: string; audioId: string; bytes: number; lineId: string }>): Promise<string>;
  /** A posted Channel line and what saying it aloud depends on, or null when it is not in this World. */
  spokenLine(environmentId: string, messageId: string): Promise<SpokenLineContext | null>;
  /** What limits a Mate's speaker now, or null when the Mate has no Body in this World. */
  mateSpeechState(environmentId: string, mateId: string): Promise<MateSpeechState | null>;
  /** A Speak_Action's audio and whether it may be deleted, or null when the action is not one. */
  speechState(environmentId: string, actionId: string): Promise<SpeechState | null>;
  /** The names of a device's reads whose registry entries say `"heard": true`: only the server's transcription reports them. */
  heardCapabilities(providerId: string): Promise<readonly string[]>;
}

type Row = QueryResultRow & Record<string, unknown>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export class PgVoiceRepository implements VoiceRepository {
  constructor(
    private readonly client: RepositoryTransactionClient,
    private readonly context: VerifiedPrincipalContext,
  ) {}

  async setSettings(environmentId: string, providerId: string, settings: VoiceSettings): Promise<void> {
    this.#assertScope(environmentId);
    if (!UUID.test(providerId)) throw new VoiceError("not_found", "Device not found.");
    await this.#call("SELECT app.set_voice_settings($1, $2, $3::jsonb)", [environmentId, providerId, JSON.stringify(settings)]);
  }

  async boardSettings(): Promise<BoardVoiceSettings> {
    const result = await this.#call<{ settings: Record<string, unknown> }>("SELECT app.board_voice_settings() AS settings", []);
    return boardSettingsOf(result.rows[0]?.settings ?? {});
  }

  async claimedSpeech(actionId: string): Promise<string | null> {
    if (!UUID.test(actionId)) return null;
    const result = await this.#call<{ audio: string | null }>("SELECT app.claimed_speech($1) AS audio", [actionId]);
    const audio = result.rows[0]?.audio;
    return typeof audio === "string" ? audio : null;
  }

  async queueSpeech(input: Readonly<{ environmentId: string; mateId: string; audioId: string; bytes: number; lineId: string }>): Promise<string> {
    this.#assertScope(input.environmentId);
    const result = await this.#call<{ id: string }>("SELECT app.queue_speech($1, $2, $3, $4, $5) AS id",
      [input.environmentId, input.mateId, input.audioId, input.bytes, input.lineId]);
    return String(result.rows[0]!.id);
  }

  async spokenLine(environmentId: string, messageId: string): Promise<SpokenLineContext | null> {
    this.#assertScope(environmentId);
    if (!UUID.test(messageId)) return null;
    const result = await this.client.query<Row>(`
      SELECT m.id, m.created_at, m.body, m.sender_kind, m.sender_mate_id, mate.profile->>'speechVoice' AS speech_voice,
             mate.display_name AS mate_name, coalesce(m.request->'saidAloud' = 'true'::jsonb, false) AS said_aloud,
             e.time_zone, p.id AS provider_id, p.paused_at, d.voice_settings,
             c.owner_enabled AND NOT c.hidden_by_owner AND p.paused_at IS NULL AS speak_enabled,
             c.status = 'available' AS speak_working,
             EXISTS (SELECT 1 FROM app.action_record AS a
                     WHERE a.organization_id = m.organization_id AND a.environment_id = m.environment_id
                       AND a.command->>'action' = 'speak' AND a.parameters->>'line' = m.id::text) AS queued
      FROM app.channel_message AS m
      JOIN app.environment AS e ON e.organization_id = m.organization_id AND e.id = m.environment_id
      LEFT JOIN app.mate AS mate ON mate.organization_id = m.organization_id AND mate.id = m.sender_mate_id
      LEFT JOIN app.embodiment AS b ON b.organization_id = m.organization_id AND b.mate_id = m.sender_mate_id
      LEFT JOIN app.provider AS p ON p.organization_id = b.organization_id AND p.id = b.provider_id
                                 AND p.environment_id = m.environment_id AND p.removed_at IS NULL
      LEFT JOIN app.installed_device AS d ON d.provider_id = p.id
      LEFT JOIN LATERAL (
        SELECT c.* FROM app.provider_capability AS c
        WHERE c.provider_id = p.id AND c.removed_at IS NULL AND c.kind = 'physical_action'
          AND EXISTS (
            SELECT 1 FROM catalog.device_model AS model
            CROSS JOIN LATERAL jsonb_array_elements(model.capability_definitions) AS item(value)
            WHERE (model.id = d.device_model_id
                   OR model.id IN (SELECT part.device_model_id FROM app.installed_device_part AS part WHERE part.provider_id = p.id))
              AND item.value->>'name' = c.name AND item.value->'action'->>'do' = 'speak')
        ORDER BY c.name LIMIT 1
      ) AS c ON true
      WHERE m.organization_id = $1 AND m.environment_id = $2 AND m.id = $3
    `, [this.context.organizationId, environmentId, messageId]);
    const row = result.rows[0];
    if (row === undefined) return null;
    return {
      messageId: String(row.id),
      createdAt: new Date(row.created_at as string).toISOString(),
      body: String(row.body ?? ""),
      senderKind: String(row.sender_kind),
      mateId: row.sender_mate_id === null || row.sender_mate_id === undefined ? null : String(row.sender_mate_id),
      mateName: typeof row.mate_name === "string" ? row.mate_name : null,
      saidAloud: row.said_aloud === true,
      queued: row.queued === true,
      speechVoice: typeof row.speech_voice === "string" && row.speech_voice !== "" ? row.speech_voice : null,
      providerId: row.provider_id === null || row.provider_id === undefined ? null : String(row.provider_id),
      speakEnabled: row.speak_enabled === true,
      speakWorking: row.speak_working === true,
      settings: settingsOf(row.voice_settings),
      timeZone: typeof row.time_zone === "string" && row.time_zone !== "" ? row.time_zone : "UTC",
    };
  }

  async mateSpeechState(environmentId: string, mateId: string): Promise<MateSpeechState | null> {
    this.#assertScope(environmentId);
    if (!UUID.test(mateId)) return null;
    const result = await this.client.query<Row>(`
      SELECT c.id IS NOT NULL AS present,
             coalesce(c.owner_enabled AND NOT c.hidden_by_owner, false) AND p.paused_at IS NULL AS speak_enabled,
             coalesce(c.status = 'available', false) AS speak_working,
             d.voice_settings,
             to_char(now() AT TIME ZONE coalesce(nullif(e.time_zone, ''), 'UTC'), 'HH24:MI') AS local_now
      FROM app.embodiment AS b
      JOIN app.provider AS p ON p.organization_id = b.organization_id AND p.id = b.provider_id AND p.removed_at IS NULL
      JOIN app.environment AS e ON e.organization_id = p.organization_id AND e.id = p.environment_id
      LEFT JOIN app.installed_device AS d ON d.provider_id = p.id
      LEFT JOIN LATERAL (
        SELECT c.* FROM app.provider_capability AS c
        WHERE c.provider_id = p.id AND c.removed_at IS NULL AND c.kind = 'physical_action'
          AND EXISTS (
            SELECT 1 FROM catalog.device_model AS model
            CROSS JOIN LATERAL jsonb_array_elements(model.capability_definitions) AS item(value)
            WHERE (model.id = d.device_model_id
                   OR model.id IN (SELECT part.device_model_id FROM app.installed_device_part AS part WHERE part.provider_id = p.id))
              AND item.value->>'name' = c.name AND item.value->'action'->>'do' = 'speak')
        ORDER BY c.name LIMIT 1
      ) AS c ON true
      WHERE b.organization_id = $1 AND p.environment_id = $2 AND b.mate_id = $3
    `, [this.context.organizationId, environmentId, mateId]);
    const row = result.rows[0];
    if (row === undefined) return null;
    const settings = settingsOf(row.voice_settings);
    return {
      present: row.present === true,
      speakEnabled: row.speak_enabled === true,
      speakWorking: row.speak_working === true,
      quietNow: typeof row.local_now === "string" && quietAt(row.local_now, settings),
      listening: settings.listening ?? "button",
    };
  }

  async speechState(environmentId: string, actionId: string): Promise<SpeechState | null> {
    this.#assertScope(environmentId);
    if (!UUID.test(actionId)) return null;
    const result = await this.client.query<Row>(`
      SELECT a.command->>'audio' AS audio,
             a.finished_at IS NOT NULL
               OR (a.command_status = 'not_claimed' AND a.expires_at <= now())
               OR (a.command_status = 'claimed' AND a.claimed_at <= now() - interval '15 minutes') AS done
      FROM app.action_record AS a
      WHERE a.organization_id = $1 AND a.environment_id = $2 AND a.id = $3 AND a.command->>'action' = 'speak'
    `, [this.context.organizationId, environmentId, actionId]);
    const row = result.rows[0];
    if (row === undefined || typeof row.audio !== "string" || !UUID.test(row.audio)) return null;
    return { audioId: row.audio, done: row.done === true };
  }

  async heardCapabilities(providerId: string): Promise<readonly string[]> {
    if (!UUID.test(providerId)) return [];
    const result = await this.client.query<Row>(`
      SELECT DISTINCT item->>'name' AS name
      FROM app.installed_device AS d
      JOIN catalog.device_model AS m
        ON m.id = d.device_model_id
        OR m.id IN (SELECT part.device_model_id FROM app.installed_device_part AS part WHERE part.provider_id = d.provider_id)
      CROSS JOIN LATERAL jsonb_array_elements(m.capability_definitions) AS item
      WHERE d.provider_id = $1 AND item->'heard' = 'true'::jsonb
    `, [providerId]);
    return result.rows.map((row) => String(row.name));
  }

  async #call<T extends QueryResultRow>(sql: string, values: readonly unknown[]): Promise<{ rows: T[] }> {
    try {
      return await this.client.query<T>(sql, values as unknown[]);
    } catch (error) {
      const code = (error as { code?: string }).code;
      const message = error instanceof Error ? sentence(error.message) : "That can't be done.";
      if (code === "42501") throw new VoiceError("not_allowed", message);
      if (code === "22023") throw new VoiceError("invalid_input", message);
      if (code === "P0002") throw new VoiceError("not_found", message);
      if (code === "23505") throw new VoiceError("invalid_input", "That line is already queued to be said aloud.");
      throw error;
    }
  }

  #assertScope(environmentId: string): void {
    if (!this.context.environmentIds.includes(environmentId)) {
      throw new VoiceError("not_allowed", "That world is outside this request's scope.");
    }
  }
}

/**
 * Whether a time of day (HH:MM) falls inside the owner's quiet hours: from quietFrom up to just before quietTo, across
 * midnight when quietTo is earlier, as the board and the speak work read them. No span, or a span of nothing, is never quiet.
 */
export function quietAt(time: string, settings: VoiceSettings): boolean {
  const minutes = (text: string) => Number(text.slice(0, 2)) * 60 + Number(text.slice(3, 5));
  if (settings.quietFrom === undefined || settings.quietTo === undefined || !/^\d{2}:\d{2}$/u.test(time)) return false;
  const now = minutes(time);
  const from = minutes(settings.quietFrom);
  const to = minutes(settings.quietTo);
  return from === to ? false : from < to ? now >= from && now < to : now >= from || now < to;
}

/** Stored settings, keeping only the keys and values the database allows. */
export function settingsOf(value: unknown): VoiceSettings {
  const stored = typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const time = (text: unknown) => typeof text === "string" && /^([01]\d|2[0-3]):[0-5]\d$/u.test(text) ? text : undefined;
  const quietFrom = time(stored.quietFrom);
  const quietTo = time(stored.quietTo);
  return {
    ...(quietFrom !== undefined && quietTo !== undefined ? { quietFrom, quietTo } : {}),
    ...(stored.listening === "button" || stored.listening === "always" ? { listening: stored.listening } : {}),
    ...(typeof stored.keepAudio === "boolean" ? { keepAudio: stored.keepAudio } : {}),
  };
}

function boardSettingsOf(value: Record<string, unknown>): BoardVoiceSettings {
  const part = (name: string) => (typeof value[name] === "object" && value[name] !== null ? value[name] : {}) as Record<string, unknown>;
  const speak = part("speak");
  const listen = part("listen");
  return {
    speak: { present: speak.present === true, enabled: speak.enabled === true, working: speak.working === true },
    listen: {
      present: listen.present === true, enabled: listen.enabled === true,
      capability: typeof listen.capability === "string" ? listen.capability : null,
    },
    listening: value.listening === "always" ? "always" : "button",
    keepAudio: value.keepAudio === true,
    quietFrom: typeof value.quietFrom === "string" ? value.quietFrom : null,
    quietTo: typeof value.quietTo === "string" ? value.quietTo : null,
    quietNow: value.quietNow === true,
    embodied: value.embodied === true,
    mateName: typeof value.mateName === "string" && value.mateName.trim() !== "" ? value.mateName : null,
  };
}

function sentence(text: string): string {
  const trimmed = text.trim();
  if (trimmed === "") return trimmed;
  const capital = trimmed[0]!.toUpperCase() + trimmed.slice(1);
  return /[.!?]$/u.test(capital) ? capital : `${capital}.`;
}
