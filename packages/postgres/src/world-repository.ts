import type { QueryResultRow } from "pg";
import { characterDetail, type ActionEntry, type CharacterDetail } from "@dead-reckoning/domain";

import { PgChannelRepository, type ChannelMessageRecord } from "./channel-repository.js";
import { PgPeopleRepository, type MemberProfileRecord } from "./people-repository.js";
import type { RepositoryTransactionClient } from "./repositories.js";
import type { VerifiedPrincipalContext } from "./transaction-runner.js";

import { operatingHours, worldMode } from "./director-settings.js";
import { MOVE_BUDGET_DEFAULT, MOVE_BUDGET_MOST, readSpendAlarm, readTalkativeness, type OperatingHours, type WorldMode } from "./world-setup-repository.js";
import { NOT_HEARD_SQL, settingsOf, type VoiceSettings } from "./voice-repository.js";

/** A board's voice: the owner's settings on a device, and how its latest line said aloud ended. */
export type DeviceVoice = Readonly<{
  settings: VoiceSettings;
  /** The latest Speak_Action that ended, with what the board or the database said; null before any. */
  lastSpoken: Readonly<{ at: string; commandStatus: string; summary: string | null; blockedReason: string | null }> | null;
}>;
export type RegistryDeviceModel = Readonly<{
  id: string;
  slug: string | null;
  manufacturer: string;
  model: string;
  category: string | null;
  /** The short type the registry filters by: sensor, camera, lock, alarm, robot, switch, light, board or other. */
  type: string;
  connectionType: "direct" | "vendor_cloud" | "local_bridge" | null;
  connectionDetail: string | null;
  /** Ways to connect, and how a board recognizes the model. */
  connections: readonly Readonly<{ via: string; protocol?: string; summary?: string; reachedBy?: readonly string[] }>[];
  capabilities: readonly Readonly<{
    name: string; kind: string; summary?: string;
    /** A Control's one Tuya command, or whether a read is an event; neither holds a login. */
    command?: Readonly<{ code: string; value: unknown }>; sensitive?: boolean; reports?: "state" | "event";
    /** A physical action's entry: label, what it does, settings, what it returns. */
    action?: ActionEntry;
    /** A read capability's place on the device card: its group, the words for this sense, and whether it is under More. */
    card?: Readonly<{ group?: string; groupLabel?: string; method?: string; more?: boolean }>;
    /** What the capability does, in up to three plain verbs; empty for a battery or status reading. */
    verbs?: readonly string[];
    /** When a reading of it is passed on: `event`, `threshold` or `value` (Pass on readings that changed). */
    trigger?: unknown;
  }>[];
  notes: string | null;
  /** Curated by Animates, or proposed by a maker. */
  origin: "curated" | "proposed";
  /** Distinct capabilities that have passed a test on at least one real device. */
  provenCapabilities: number;
}>;

/** A way a Gateway can reach a kind of device, from the shared registry. It holds nothing household. */
export type ConnectionProtocolRecord = Readonly<{
  slug: string;
  version: number;
  name: string;
  summary: string;
  features: Readonly<Record<string, Readonly<{ kind?: string; picture?: boolean; summary?: string }>>>;
  connectionFields: Readonly<Record<string, Readonly<{ label?: string; required?: boolean; secret?: boolean; default?: unknown }>>>;
  settings: Readonly<Record<string, Readonly<{ label?: string; unit?: string; min?: number; max?: number; default?: number }>>>;
}>;

/** A camera's Saved_View, as the card shows it. */
export type DeviceViewRecord = Readonly<{
  id: string;
  name: string;
  pan: number;
  tilt: number;
  /** Saved from a still, or read from one of the camera's own presets. */
  source: "still" | "camera_preset";
  /** The preset's own name on the camera, for a view taken from one. */
  presetName: string | null;
  stillMediaId: string | null;
  /** A Mate learns its own Body: the name of the Mate that saved it, when a Mate did. */
  namedBy?: string;
}>;

/** The range the owner allows for one setting marked ownerRange. */
export type SettingRangeRecord = Readonly<{ capability: string; setting: string; smallest: number; largest: number }>;

export type DeviceSteering = Readonly<{
  views: readonly DeviceViewRecord[];
  ranges: readonly SettingRangeRecord[];
  /** When the camera was last read to have moved on its own (its maker's patrol, say). */
  lastOwnMoveAt: string | null;
  /** Its latest stills that carry the position they were taken at, newest first: what the owner saves a view from. */
  recentStills?: readonly Readonly<{ observationId: string; at: string; pan: number; tilt: number; mediaId: string }>[];
}>;

/** One active Body_Fact of a device's Mate, as its device page shows it. */
export type DeviceBodyFact = Readonly<{
  id: string;
  capability: string;
  fact: string;
  /** The first picture among the Observations it cites, when one has one. */
  pictureMediaId: string | null;
  createdAt: string;
}>;

function bodyFactsOf(value: unknown): DeviceBodyFact[] {
  return Array.isArray(value) ? value.flatMap((item: unknown) => {
    if (typeof item !== "object" || item === null) return [];
    const fact = item as Record<string, unknown>;
    return [{
      id: String(fact.id), capability: String(fact.capability), fact: String(fact.fact),
      pictureMediaId: typeof fact.pictureMediaId === "string" ? fact.pictureMediaId : null,
      createdAt: new Date(fact.createdAt as string).toISOString(),
    }];
  }) : [];
}

/** One Search a Mate ran with this device, for the device page activity list. */
export type DeviceBodySearch = Readonly<{
  id: string;
  mateId: string;
  goal: string;
  status: string;
  endedReason: string | null;
  uses: number;
  startedAt: string;
  endedAt: string | null;
}>;

function bodySearchesOf(value: unknown): DeviceBodySearch[] {
  return Array.isArray(value) ? value.flatMap((item: unknown) => {
    if (typeof item !== "object" || item === null) return [];
    const s = item as Record<string, unknown>;
    return [{
      id: String(s.id), mateId: String(s.mateId), goal: String(s.goal), status: String(s.status),
      endedReason: typeof s.endedReason === "string" ? s.endedReason : null,
      uses: Number(s.uses), startedAt: new Date(s.startedAt as string).toISOString(),
      endedAt: s.endedAt === null || s.endedAt === undefined ? null : new Date(s.endedAt as string).toISOString(),
    }];
  }) : [];
}

function voiceOf(row: Record<string, unknown>): DeviceVoice {
  const last = typeof row.last_spoken === "object" && row.last_spoken !== null ? row.last_spoken as Record<string, unknown> : null;
  return {
    settings: settingsOf(row.voice_settings),
    lastSpoken: last === null || typeof last.at !== "string" ? null : {
      at: new Date(last.at).toISOString(),
      commandStatus: String(last.commandStatus),
      summary: typeof last.summary === "string" ? last.summary : null,
      blockedReason: typeof last.blockedReason === "string" ? last.blockedReason : null,
    },
  };
}

function steeringOf(row: Record<string, unknown>): DeviceSteering {
  const list = (value: unknown) => Array.isArray(value)
    ? value.filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null) : [];
  return {
    views: list(row.views).map((view) => ({
      id: String(view.id), name: String(view.name), pan: Number(view.pan), tilt: Number(view.tilt),
      source: view.source === "camera_preset" ? "camera_preset" as const : "still" as const,
      presetName: typeof view.presetName === "string" ? view.presetName : null,
      stillMediaId: typeof view.stillMediaId === "string" ? view.stillMediaId : null,
      ...(typeof view.namedBy === "string" ? { namedBy: view.namedBy } : {}),
    })),
    ranges: list(row.ranges).map((range) => ({
      capability: String(range.capability), setting: String(range.setting), smallest: Number(range.smallest), largest: Number(range.largest),
    })),
    lastOwnMoveAt: row.last_own_move_at === null || row.last_own_move_at === undefined
      ? null : new Date(row.last_own_move_at as string).toISOString(),
    recentStills: list(row.recent_stills).flatMap((still) => {
      const position = typeof still.position === "object" && still.position !== null ? still.position as Record<string, unknown> : {};
      return typeof position.pan === "number" && typeof position.tilt === "number" && typeof still.mediaId === "string"
        ? [{ observationId: String(still.id), at: new Date(still.at as string).toISOString(), pan: position.pan, tilt: position.tilt, mediaId: still.mediaId }]
        : [];
    }),
  };
}

/** The owner's change to one trigger, as kept in `trigger_settings` (Pass on readings that changed). */
export type DeviceTriggerSetting = Readonly<{ enabled?: boolean; below?: number; above?: number; values?: readonly string[] }>;

/**
 * Pass on readings that changed: one capability's trigger as the device page shows it. `watches` says what it watches
 * for in plain words with the owner's settings in force; `default` is the registry's own (`{below, above}` for a
 * threshold, `{values}` for a value trigger, `{}` for an event); `yours` is the owner's setting, or null for none.
 */
export type DeviceTrigger = Readonly<{
  capability: string;
  label: string;
  kind: "event" | "threshold" | "value";
  watches: string;
  default: Readonly<{ below?: number; above?: number; values?: readonly string[] }>;
  yours: DeviceTriggerSetting | null;
  /** The values the registry lists for a value trigger, for the owner to choose from; absent when it lists none. */
  options?: readonly string[];
  enabled: boolean;
}>;

type TriggerDefinition = Readonly<{ name: string; summary?: string; trigger?: unknown }>;

/**
 * Pass on readings that changed: a device's triggers, from its definitions (its own model's first, then its parts') and
 * the owner's `trigger_settings`, for each capability `shown` on the device (on it, and not hidden by the owner). A
 * setting that does not fit its trigger's kind, or is malformed, is ignored, as when a reading is judged.
 */
export function deviceTriggers(
  definitions: readonly TriggerDefinition[],
  settings: unknown,
  shown: ReadonlySet<string>,
): DeviceTrigger[] {
  const stored = record(settings);
  const seen = new Set<string>();
  return definitions.flatMap((definition): DeviceTrigger[] => {
    const trigger = record(definition.trigger);
    const kind = trigger.kind;
    if (seen.has(definition.name) || !shown.has(definition.name)) return [];
    if (kind !== "event" && kind !== "threshold" && kind !== "value") return [];
    seen.add(definition.name);
    const entry = stored[definition.name];
    const yours = entry !== null && typeof entry === "object" && !Array.isArray(entry) ? entry as DeviceTriggerSetting : null;
    const own = record(yours);
    const label = typeof definition.summary === "string" && definition.summary ? definition.summary : definition.name;
    const base = { capability: definition.name, label, kind, yours, enabled: own.enabled !== false } as const;
    if (kind === "event") return [{ ...base, watches: "Every time", default: {} }];
    if (kind === "threshold") {
      const defaults = { ...limit("below", trigger.below), ...limit("above", trigger.above) };
      const below = finite(own.below) ?? defaults.below;
      const above = finite(own.above) ?? defaults.above;
      const watches = below !== undefined && above !== undefined ? `Below ${below} or above ${above}`
        : below !== undefined ? `Below ${below}` : above !== undefined ? `Above ${above}` : "Never";
      return [{ ...base, watches, default: defaults }];
    }
    const watch = textList(trigger.watch) ?? [];
    const options = textList(trigger.options);
    const values = textList(own.values) ?? watch;
    return [{
      ...base,
      watches: values.length === 0 ? "When it changes" : `When it is ${values.map((value) => value.trim()).join(" or ")}`,
      default: { values: watch },
      ...(options === undefined ? {} : { options }),
    }];
  });
}

function record(value: unknown): Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function finite(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function limit(key: "below" | "above", value: unknown): Readonly<{ below?: number; above?: number }> {
  const number = finite(value);
  return number === undefined ? {} : { [key]: number };
}

/** A non-empty list of strings, or undefined for anything else. */
function textList(value: unknown): readonly string[] | undefined {
  return Array.isArray(value) && value.length > 0 && value.every((each) => typeof each === "string") ? value as string[] : undefined;
}

export type WorkspaceSnapshot = Readonly<{
  environment: Readonly<{
    id: string;
    /** The World's fixed address name, /worlds/<slug>. */
    slug: string;
    name: string;
    description: string | null;
    experience: string | null;
    timeZone: string;
    /** Stored skin tokens, unvalidated here; the application parses them. */
    theme: unknown;
    themePrompt: string | null;
    /** The Director's Scenario and Heartbeat interval in minutes. */
    scenario: string;
    heartbeatMinutes: number | null;
    /** Most sequences one Movement_Loop may use (1 to 20); 10 until the owner chooses. */
    moveBudget: number;
    /** Input plus output tokens a day before the owner is warned; null when no alarm is set. */
    spendAlarm: number | null;
    mode: WorldMode;
    hours: OperatingHours;
    /** When the World was created. */
    createdAt: string;
    /** The time from which visitors see the Channel, or null while it is private (Choose when the Channel is public). */
    channelPublicFrom: string | null;
  }>;
  /** The World's Channel, oldest first. */
  channel: readonly ChannelMessageRecord[];
  /** The World's people: each member who chose a name here, with their portrait. Absent means none. */
  people?: readonly MemberProfileRecord[];
  mates: readonly Readonly<{
    id: string;
    name: string;
    identitySummary: string;
    traits: readonly string[];
    /** 0.5 (quiet) to 1.5 (chatty); 1.0 when its profile has none. */
    talkativeness: number;
    /** The device this Mate wraps, or null while its Body is not connected. */
    bodyProviderId: string | null;
    /** The Mate's portrait in the World's image store, or null for none. */
    portraitImageId: string | null;
    /** A board's voice: the voice its lines are said aloud in, or null for the default. */
    speechVoice?: string | null;
    /** Its voice, background and sample lines, as the Mate page shows them (older profiles' lens and lists folded into the background). */
    character?: CharacterDetail;
  }>[];
  devices: readonly Readonly<{
    providerId: string;
    alias: string;
    placement: string | null;
    status: "active" | "inactive" | "unavailable";
    /** Paused by the owner: it wakes no one and nothing acts through it. */
    paused: boolean;
    modelId: string;
    /** Further registry parts the device is built from. */
    partModelIds: readonly string[];
    /** The board it runs from, when one is paired. */
    controller: Readonly<{ board: string | null; host: string | null; login: string | null; lastSeenAt: string | null }> | null;
    /** A different board that paired while this one was online, waiting for the owner. */
    heldController: Readonly<{ board: string | null; host: string | null; since: string }> | null;
    /** What that board last found, and whether the owner has confirmed it. */
    found: Readonly<{ inventory: unknown; reportedAt: string; confirmedAt: string | null }> | null;
    /** The Gateway that reaches it, when one does. Never its token. */
    gateway?: Readonly<{
      id: string;
      name: string;
      lastSeenAt: string | null;
      /** Protocols, with versions, as the Gateway last said it speaks them. */
      speaks: readonly Readonly<{ protocol: string; version: number }>[];
    }> | null;
    /** Steer gateway cameras: where a camera that turns may look. Absent from older snapshots. */
    steering?: DeviceSteering;
    /** A board's voice and sense of motion: the owner's voice and hearing settings. Absent from older snapshots. */
    voice?: DeviceVoice;
    /**
     * A Mate learns its own Body: what the device's Mate has learned about it and still holds, newest first. Only its
     * Mate now: a Mate that left keeps its facts, but they are not about the Body it has. Absent from older snapshots.
     */
    bodyFacts?: readonly DeviceBodyFact[];
    /** A Mate searches with its Body: all Searches on this device, newest first. Absent from older snapshots. */
    bodySearches?: readonly DeviceBodySearch[];
    /**
     * Pass on readings that changed: each of its capabilities with a trigger, with the owner's settings, for its members.
     * Absent from older snapshots.
     */
    triggers?: readonly DeviceTrigger[];
  }>[];
  capabilities: readonly Readonly<{
    providerId: string;
    name: string;
    kind: string;
    status: "available" | "unavailable" | "unverified";
    observedResult: string | null;
    /** The owner's On or Off for a physical capability; true for anything else. */
    ownerEnabled: boolean;
    /** The device's own time of its latest Reading of this capability, or null if it has none. */
    readingAt: string | null;
    /** True when the device gave no time of its own, so readingAt is when the Gateway asked. */
    readingTimeUnknown: boolean;
    /** The owner hid this read capability: it is off the card and no Mate is given it. Absent means shown. */
    hidden?: boolean;
    /** The value of its latest Observation, when that Observation carries one. */
    latestValue?: string | null;
  }>[];
  registry: readonly RegistryDeviceModel[];
  /** The protocols a Gateway can speak, from the registry. */
  protocols?: readonly ConnectionProtocolRecord[];
  /** When each device last sent an Observation. */
  deviceReports: readonly Readonly<{ providerId: string; lastReportedAt: string }>[];
  /** Most recent first: character turns, and Observations no turn answered yet. */
  timeline: readonly TimelineRecord[];
}>;

export type TimelineRecord =
  | Readonly<{ kind: "turn"; id: string; at: string; inputKind: "genuine_physical" | "manual"; record: unknown }>
  | Readonly<{
      kind: "observation";
      id: string;
      at: string;
      providerAlias: string;
      observationType: string;
      summary: string | null;
    }>;

const TIMELINE_LIMIT = 20;
const CHANNEL_LIMIT = 60;

export interface WorldRepository {
  /** Everything the platform views need for one authorized workspace. */
  loadWorkspace(environmentId: string): Promise<WorkspaceSnapshot | null>;
  /** The World's saved theme as stored, or null when it has none or is outside this session. */
  readTheme(environmentId: string): Promise<unknown>;
  /**
   * Just the World's Channel_Public_From and time zone, for a visitor's still or episode video (Choose when the Channel
   * is public); null when the World is outside this session or not there.
   */
  readChannelSetting(environmentId: string): Promise<ChannelSetting | null>;
}

/** When a World's Channel is public from (null while private), and the time zone its episode days are in. */
export type ChannelSetting = Readonly<{ channelPublicFrom: string | null; timeZone: string }>;

type Row = QueryResultRow & Record<string, unknown>;

export class PgWorldRepository implements WorldRepository {
  constructor(
    private readonly client: RepositoryTransactionClient,
    private readonly context: VerifiedPrincipalContext,
  ) {}

  async readTheme(environmentId: string): Promise<unknown> {
    if (!this.context.environmentIds.includes(environmentId)) return null;
    const result = await this.client.query<Row>(
      "SELECT theme FROM app.environment WHERE organization_id = $1 AND id = $2",
      [this.context.organizationId, environmentId],
    );
    return result.rows[0]?.theme ?? null;
  }

  async readChannelSetting(environmentId: string): Promise<ChannelSetting | null> {
    if (!this.context.environmentIds.includes(environmentId)) return null;
    const result = await this.client.query<Row>(
      "SELECT channel_public_from, time_zone FROM app.environment WHERE organization_id = $1 AND id = $2",
      [this.context.organizationId, environmentId],
    );
    const row = result.rows[0];
    if (row === undefined) return null;
    return {
      channelPublicFrom: row.channel_public_from === null || row.channel_public_from === undefined ? null : isoTime(row.channel_public_from),
      timeZone: String(row.time_zone ?? "UTC"),
    };
  }

  async loadWorkspace(environmentId: string): Promise<WorkspaceSnapshot | null> {
    if (!this.context.environmentIds.includes(environmentId)) return null;
    const org = this.context.organizationId;
    const scope = [org, environmentId];

    const environment = await this.client.query<Row>(`
      SELECT id, slug, name, description, experience, time_zone, theme, theme_prompt, director, created_at, channel_public_from
      FROM app.environment WHERE organization_id = $1 AND id = $2
    `, scope);
    const environmentRow = environment.rows[0];
    if (!environmentRow) return null;

    // One connection runs one query at a time, so these run in sequence.
    const mates = await this.client.query<Row>(`
        SELECT m.id, m.display_name, m.profile, m.portrait_image_id, e.provider_id AS body_provider_id
        FROM app.mate AS m
        LEFT JOIN app.embodiment AS e ON e.mate_id = m.id
        WHERE m.organization_id = $1 AND m.environment_id = $2 AND m.removed_at IS NULL ORDER BY m.display_name, m.id
      `, scope);
    const devices = await this.client.query<Row>(`
        SELECT p.id, p.display_alias, p.placement, p.status, p.paused_at, d.device_model_id,
               coalesce((SELECT array_agg(part.device_model_id::text ORDER BY part.created_at)
                 FROM app.installed_device_part AS part WHERE part.provider_id = p.id), '{}') AS part_model_ids,
               c.id AS controller_id, c.board, c.host, c.login, c.last_seen_at,
               h.id AS held_id, h.board AS held_board, h.host AS held_host, h.held_at,
               i.inventory, i.reported_at AS inventory_reported_at, i.confirmed_at AS inventory_confirmed_at,
               g.id AS gateway_id, g.name AS gateway_name, g.last_seen_at AS gateway_last_seen_at, g.speaks AS gateway_speaks,
               -- A board's voice: the owner's settings and how the latest line said aloud ended.
               d.voice_settings,
               -- Pass on readings that changed: the owner's trigger settings. Never trigger_state.
               d.trigger_settings,
               (SELECT jsonb_build_object('at', a.finished_at, 'commandStatus', a.command_status,
                                          'summary', a.device_response->>'summary', 'blockedReason', a.blocked_reason)
                FROM app.action_record AS a
                WHERE a.provider_id = p.id AND a.command->>'action' = 'speak' AND a.finished_at IS NOT NULL
                ORDER BY a.finished_at DESC LIMIT 1) AS last_spoken,
               -- Steer gateway cameras: the device's Saved_Views, the ranges its owner set, and its last move of its own.
               (SELECT jsonb_agg(jsonb_build_object('id', v.id, 'name', v.name, 'pan', v.pan, 'tilt', v.tilt, 'source', v.source,
                                                    'presetName', v.preset_name, 'stillMediaId', v.still_media_id,
                                                    -- A Mate learns its own Body: the Mate that named it, when one did.
                                                    'namedBy', (SELECT m.display_name FROM app.mate AS m
                                                                WHERE m.organization_id = v.organization_id AND m.environment_id = v.environment_id
                                                                  AND m.id = v.saved_by_mate_id)) ORDER BY v.name)
                FROM app.device_view AS v WHERE v.provider_id = p.id AND v.removed_at IS NULL) AS views,
               (SELECT jsonb_agg(jsonb_build_object('capability', r.capability_name, 'setting', r.setting,
                                                    'smallest', r.smallest, 'largest', r.largest) ORDER BY r.capability_name, r.setting)
                FROM app.action_setting_range AS r WHERE r.provider_id = p.id) AS ranges,
               -- A Mate learns its own Body: what the device's Mate now has learned about it and still holds.
               (SELECT jsonb_agg(jsonb_build_object('id', f.id, 'capability', f.capability_name, 'fact', f.fact,
                                                    'createdAt', f.created_at,
                                                    'pictureMediaId', (SELECT o.media_ids->>0
                                                      FROM unnest(f.observation_ids) WITH ORDINALITY AS cited(id, position)
                                                      JOIN app.observation AS o ON o.organization_id = f.organization_id
                                                        AND o.environment_id = f.environment_id AND o.id = cited.id
                                                      WHERE jsonb_typeof(o.media_ids->0) = 'string'
                                                      ORDER BY cited.position LIMIT 1))
                                 ORDER BY f.created_at DESC, f.id DESC)
                FROM app.body_fact AS f
                JOIN app.embodiment AS em ON em.provider_id = f.provider_id AND em.mate_id = f.mate_id
                WHERE f.organization_id = p.organization_id AND f.environment_id = p.environment_id AND f.provider_id = p.id
                  AND f.retired_at IS NULL) AS body_facts,
               -- A Mate searches with its Body: all Searches on this device, newest first.
               (SELECT jsonb_agg(jsonb_build_object('id', s.id, 'mateId', s.mate_id, 'goal', s.goal, 'status', s.status,
                                                    'endedReason', s.ended_reason, 'uses', s.uses,
                                                    'startedAt', s.started_at, 'endedAt', s.ended_at)
                                 ORDER BY s.started_at DESC)
                FROM app.body_search AS s
                WHERE s.organization_id = p.organization_id AND s.environment_id = p.environment_id
                  AND s.provider_id = p.id) AS body_searches,
               -- Read only for a device that turns (an action of its own or its parts' models takes a view or an owner
               -- range); each walks a small index of its own (migration 72).
               CASE WHEN st.steers THEN (SELECT max(o.received_at) FROM app.observation AS o
                WHERE o.organization_id = p.organization_id AND o.environment_id = p.environment_id AND o.provider_id = p.id
                  AND o.fact->>'movedBy' = 'itself') END AS last_own_move_at,
               CASE WHEN st.steers THEN (SELECT jsonb_agg(jsonb_build_object('id', s.id, 'at', s.received_at, 'position', s.fact->'position', 'mediaId', s.media_ids->>0)
                                 ORDER BY s.received_at DESC)
                FROM (SELECT o.id, o.received_at, o.fact, o.media_ids FROM app.observation AS o
                      WHERE o.organization_id = p.organization_id AND o.environment_id = p.environment_id AND o.provider_id = p.id
                        AND jsonb_typeof(o.fact->'position') = 'object' AND jsonb_typeof(o.media_ids->0) = 'string'
                      ORDER BY o.received_at DESC LIMIT 6) AS s) END AS recent_stills
        FROM app.provider AS p
        JOIN app.installed_device AS d
          ON d.provider_id = p.id AND d.organization_id = p.organization_id AND d.environment_id = p.environment_id
        CROSS JOIN LATERAL (SELECT EXISTS (
          SELECT 1 FROM catalog.device_model AS m
          CROSS JOIN LATERAL jsonb_array_elements(m.capability_definitions) AS item
          CROSS JOIN LATERAL jsonb_each(CASE WHEN jsonb_typeof(item->'action'->'settings') = 'object'
                                             THEN item->'action'->'settings' ELSE '{}'::jsonb END) AS setting
          WHERE (m.id = d.device_model_id
                 OR m.id IN (SELECT part.device_model_id FROM app.installed_device_part AS part WHERE part.provider_id = p.id))
            AND (setting.value->>'type' = 'view' OR setting.value->'ownerRange' = 'true'::jsonb)) AS steers) AS st
        LEFT JOIN app.controller AS c ON c.provider_id = p.id AND c.revoked_at IS NULL AND c.held_at IS NULL
        LEFT JOIN app.controller AS h ON h.provider_id = p.id AND h.revoked_at IS NULL AND h.held_at IS NOT NULL
        LEFT JOIN app.device_inventory AS i ON i.provider_id = p.id
        LEFT JOIN app.gateway AS g
          ON g.id = d.gateway_id AND g.organization_id = d.organization_id AND g.environment_id = d.environment_id AND g.removed_at IS NULL
        WHERE p.organization_id = $1 AND p.environment_id = $2 AND p.removed_at IS NULL
        ORDER BY p.created_at, p.display_alias
      `, scope);
    const capabilities = await this.client.query<Row>(`
        SELECT c.provider_id, c.name, c.kind, c.status, c.observed_result, c.owner_enabled,
               c.hidden_by_owner, latest.reading_at, latest.time_unknown AS reading_time_unknown, latest.value AS reading_value
        FROM app.provider_capability AS c
        JOIN app.provider AS p
          ON p.id = c.provider_id AND p.organization_id = c.organization_id AND p.environment_id = c.environment_id
        LEFT JOIN LATERAL (
          SELECT coalesce(o.source_time, o.received_at) AS reading_at, o.fact->>'deviceTime' = 'unknown' AS time_unknown,
                 o.fact->>'value' AS value
          FROM app.observation AS o
          WHERE o.organization_id = c.organization_id AND o.environment_id = c.environment_id
            AND o.provider_id = c.provider_id AND o.observation_type = c.name
          ORDER BY coalesce(o.source_time, o.received_at) DESC LIMIT 1
        ) AS latest ON true
        WHERE c.organization_id = $1 AND c.environment_id = $2 AND p.removed_at IS NULL AND c.removed_at IS NULL
        ORDER BY c.provider_id, c.name
      `, scope);
    const registry = await this.client.query<Row>(`
        SELECT m.id, m.slug, m.manufacturer, m.model, m.category, m.connection_type, m.connection_detail,
               m.connections, m.capability_definitions, m.public_notes, m.origin, m.device_type, coalesce(proof.proven_capabilities, 0) AS proven
        FROM catalog.device_model AS m
        LEFT JOIN catalog.device_model_proof() AS proof ON proof.device_model_id = m.id
        ORDER BY m.origin, m.manufacturer, m.model
      `);

    const protocols = await this.client.query<Row>(`
        SELECT slug, version, name, summary, features, connection_fields, settings
        FROM catalog.connection_protocol ORDER BY slug
      `);

    const reports = await this.client.query<Row>(`
        SELECT provider_id, max(received_at) AS last_reported_at
        FROM app.observation WHERE organization_id = $1 AND environment_id = $2
        GROUP BY provider_id
      `, scope);
    const turns = await this.client.query<Row>(`
        SELECT id, input_kind, created_at, record
        FROM app.character_turn WHERE organization_id = $1 AND environment_id = $2
        ORDER BY created_at DESC, id DESC LIMIT ${TIMELINE_LIMIT}
      `, scope);
    const unanswered = await this.client.query<Row>(`
        SELECT o.id, o.received_at, o.observation_type, o.fact->>'summary' AS summary, p.display_alias
        FROM app.observation AS o
        JOIN app.provider AS p
          ON p.id = o.provider_id AND p.organization_id = o.organization_id AND p.environment_id = o.environment_id
        WHERE o.organization_id = $1 AND o.environment_id = $2
          AND NOT EXISTS (SELECT 1 FROM app.character_turn AS t WHERE t.observation_id = o.id)
          -- What a board heard is for its own Mate only (a board's voice, Requirement 5.2).
          AND ${NOT_HEARD_SQL}
        ORDER BY o.received_at DESC, o.id DESC LIMIT ${TIMELINE_LIMIT}
      `, scope);
    const channel = await new PgChannelRepository(this.client, this.context).recent(environmentId, CHANNEL_LIMIT);
    const people = await new PgPeopleRepository(this.client, this.context).profiles(environmentId);
    const director = (environmentRow.director ?? {}) as { scenario?: unknown; heartbeatMinutes?: unknown; moveBudget?: unknown; spendAlarmTokens?: unknown; mode?: unknown; hours?: unknown };
    const timeline: TimelineRecord[] = [
      ...turns.rows.map((row): TimelineRecord => ({
        kind: "turn",
        id: String(row.id),
        at: isoTime(row.created_at),
        inputKind: row.input_kind === "genuine_physical" ? "genuine_physical" : "manual",
        record: row.record,
      })),
      ...unanswered.rows.map((row): TimelineRecord => ({
        kind: "observation",
        id: String(row.id),
        at: isoTime(row.received_at),
        providerAlias: String(row.display_alias),
        observationType: String(row.observation_type),
        summary: nullableText(row.summary),
      })),
    ].sort((left, right) => right.at.localeCompare(left.at)).slice(0, TIMELINE_LIMIT);

    // Pass on readings that changed: each device's triggers, for the capabilities on it that the owner has not hidden.
    // Its own model's definition comes first, then its parts' by id, as app.set_trigger_setting finds the trigger.
    const definitionsOf = new Map(registry.rows.map((row) => [String(row.id), Array.isArray(row.capability_definitions)
      ? (row.capability_definitions as unknown[]).filter((item): item is TriggerDefinition =>
        typeof item === "object" && item !== null && typeof (item as { name?: unknown }).name === "string")
      : []]));
    const shownOn = new Map<string, Set<string>>();
    for (const row of capabilities.rows) {
      if (row.hidden_by_owner === true) continue;
      const names = shownOn.get(String(row.provider_id)) ?? new Set<string>();
      names.add(String(row.name));
      shownOn.set(String(row.provider_id), names);
    }
    const triggersOf = (row: Row): DeviceTrigger[] => {
      const parts = Array.isArray(row.part_model_ids) ? row.part_model_ids.map(String).sort() : [];
      return deviceTriggers([String(row.device_model_id), ...parts].flatMap((id) => definitionsOf.get(id) ?? []),
        row.trigger_settings, shownOn.get(String(row.id)) ?? new Set());
    };

    return {
      deviceReports: reports.rows.map((row) => ({
        providerId: String(row.provider_id),
        lastReportedAt: isoTime(row.last_reported_at),
      })),
      timeline,
      environment: {
        id: String(environmentRow.id),
        slug: String(environmentRow.slug),
        name: String(environmentRow.name),
        description: nullableText(environmentRow.description),
        experience: nullableText(environmentRow.experience),
        timeZone: String(environmentRow.time_zone ?? "UTC"),
        theme: environmentRow.theme ?? null,
        themePrompt: nullableText(environmentRow.theme_prompt),
        scenario: typeof director.scenario === "string" ? director.scenario : "",
        heartbeatMinutes: Number.isInteger(director.heartbeatMinutes) ? Number(director.heartbeatMinutes) : null,
        moveBudget: Number.isInteger(director.moveBudget) && Number(director.moveBudget) >= 1 && Number(director.moveBudget) <= MOVE_BUDGET_MOST ? Number(director.moveBudget) : MOVE_BUDGET_DEFAULT,
        spendAlarm: readSpendAlarm(director),
        mode: worldMode(director.mode),
        hours: operatingHours(director.hours),
        createdAt: isoTime(environmentRow.created_at),
        channelPublicFrom: environmentRow.channel_public_from === null || environmentRow.channel_public_from === undefined
          ? null : isoTime(environmentRow.channel_public_from),
      },
      channel,
      people,
      mates: mates.rows.map((row) => {
        const profile = (row.profile ?? {}) as { identitySummary?: unknown; personalityTraits?: unknown };
        return {
          id: String(row.id),
          name: String(row.display_name),
          identitySummary: typeof profile.identitySummary === "string" ? profile.identitySummary : "",
          traits: Array.isArray(profile.personalityTraits) ? profile.personalityTraits.map(String) : [],
          talkativeness: readTalkativeness(profile),
          bodyProviderId: row.body_provider_id === null || row.body_provider_id === undefined ? null : String(row.body_provider_id),
          portraitImageId: row.portrait_image_id === null || row.portrait_image_id === undefined ? null : String(row.portrait_image_id),
          speechVoice: typeof (profile as { speechVoice?: unknown }).speechVoice === "string" ? String((profile as { speechVoice: string }).speechVoice) : null,
          character: characterDetail(profile as Record<string, unknown>),
        };
      }),
      devices: devices.rows.map((row) => ({
        providerId: String(row.id),
        alias: String(row.display_alias),
        placement: nullableText(row.placement),
        status: row.status as "active" | "inactive" | "unavailable",
        paused: row.paused_at !== null && row.paused_at !== undefined,
        modelId: String(row.device_model_id),
        partModelIds: Array.isArray(row.part_model_ids) ? row.part_model_ids.map(String) : [],
        controller: row.controller_id === null || row.controller_id === undefined ? null : {
          board: nullableText(row.board),
          host: nullableText(row.host),
          login: nullableText(row.login),
          lastSeenAt: row.last_seen_at === null || row.last_seen_at === undefined ? null : isoTime(row.last_seen_at),
        },
        heldController: row.held_id === null || row.held_id === undefined ? null : {
          board: nullableText(row.held_board),
          host: nullableText(row.held_host),
          since: isoTime(row.held_at),
        },
        gateway: row.gateway_id === null || row.gateway_id === undefined ? null : {
          id: String(row.gateway_id),
          name: String(row.gateway_name),
          lastSeenAt: row.gateway_last_seen_at === null || row.gateway_last_seen_at === undefined ? null : isoTime(row.gateway_last_seen_at),
          speaks: speaksList(row.gateway_speaks),
        },
        steering: steeringOf(row),
        voice: voiceOf(row),
        bodyFacts: bodyFactsOf(row.body_facts),
        bodySearches: bodySearchesOf(row.body_searches),
        triggers: triggersOf(row),
        found: row.inventory === null || row.inventory === undefined ? null : {
          inventory: row.inventory,
          reportedAt: isoTime(row.inventory_reported_at),
          confirmedAt: row.inventory_confirmed_at === null || row.inventory_confirmed_at === undefined
            ? null : isoTime(row.inventory_confirmed_at),
        },
      })),
      capabilities: capabilities.rows.map((row) => ({
        providerId: String(row.provider_id),
        name: String(row.name),
        kind: String(row.kind),
        status: row.status as "available" | "unavailable" | "unverified",
        observedResult: nullableText(row.observed_result),
        ownerEnabled: row.owner_enabled !== false,
        readingAt: row.reading_at === null || row.reading_at === undefined ? null : isoTime(row.reading_at),
        readingTimeUnknown: row.reading_time_unknown === true,
        hidden: row.hidden_by_owner === true,
        latestValue: nullableText(row.reading_value),
      })),
      registry: registry.rows.map((row) => ({
        id: String(row.id),
        slug: nullableText(row.slug),
        manufacturer: String(row.manufacturer),
        model: String(row.model),
        category: nullableText(row.category),
        type: String(row.device_type ?? "other"),
        connectionType: nullableText(row.connection_type) as RegistryDeviceModel["connectionType"],
        connectionDetail: nullableText(row.connection_detail),
        connections: Array.isArray(row.connections)
          ? (row.connections as Record<string, unknown>[]).map((item) => ({
              via: String(item.via ?? ""),
              ...(typeof item.protocol === "string" ? { protocol: item.protocol } : {}),
              ...(typeof item.summary === "string" ? { summary: item.summary } : {}),
              ...(Array.isArray(item.reachedBy) ? { reachedBy: item.reachedBy.filter((who): who is string => typeof who === "string") } : {}),
            }))
          : [],
        capabilities: Array.isArray(row.capability_definitions)
          ? (row.capability_definitions as RegistryDeviceModel["capabilities"])
          : [],
        notes: nullableText(row.public_notes),
        origin: row.origin === "proposed" ? "proposed" as const : "curated" as const,
        provenCapabilities: Number(row.proven ?? 0),
      })),
      protocols: protocols.rows.map((row) => ({
        slug: String(row.slug),
        version: Number(row.version),
        name: String(row.name),
        summary: String(row.summary),
        features: objectOf(row.features),
        connectionFields: objectOf(row.connection_fields),
        settings: objectOf(row.settings),
      })),
    };
  }
}

/** The protocols a Gateway said it speaks, keeping only well-formed entries. */
function speaksList(value: unknown): readonly Readonly<{ protocol: string; version: number }>[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const { protocol, version } = (item ?? {}) as { protocol?: unknown; version?: unknown };
    return typeof protocol === "string" && typeof version === "number" ? [{ protocol, version }] : [];
  });
}

function objectOf<T>(value: unknown): Readonly<Record<string, T>> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, T> : {};
}

function isoTime(value: unknown): string {
  return value instanceof Date ? value.toISOString() : new Date(String(value)).toISOString();
}

function nullableText(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}
