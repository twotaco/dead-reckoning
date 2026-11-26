import type { QueryResultRow } from "pg";
import {
  actionEntryOf, actionLabel, BOUNDED_MOVEMENT_CAPABILITY, citedObservationIds, classifyOutcome, deviceReportOf, expectationOf,
  type ActionEntry, type Classification,
} from "@dead-reckoning/domain";

import type { RepositoryTransactionClient } from "./repositories.js";
import type { VerifiedPrincipalContext } from "./transaction-runner.js";

/** A bounded command a board runs once, e.g. {"action": "bounded-run", "seconds": 45}. */
export type DeviceCommand = Readonly<Record<string, unknown>>;

export type ClaimedDeviceAction = Readonly<{
  actionId: string;
  claimId: string;
  command: DeviceCommand;
  requestedBy: "mate" | "owner";
  /** The Mate who proposed it, when one did. */
  mateName: string | null;
  /**
   * For a bounded movement sequence only: the exact approved command bytes and
   * their SHA-256, as stored when it was proposed. Dispatch them as they are.
   */
  approvedCommandJson?: string;
  approvedCommandSha256?: string;
}>;

/** A bounded movement proposal, prepared and validated by the application, ready to store. */
export type BoundedMovementProposalRecord = Readonly<{
  environmentId: string;
  mateId: string;
  reason: string;
  channelMessageId: string;
  askedIn?: string | null;
  /** Both ids are inside the approved command and must match what is stored. */
  proposalId: string;
  actionBoundsId: string;
  approvedCommandJson: string;
  approvedCommandSha256: string;
  /** What the Mate cited as its reason: ids with short labels. */
  grounds?: readonly Readonly<{ id: string; label: string }>[];
  /** What the Mate hoped to see afterward. */
  intendedResult?: string;
}>;

export type DeviceActionResult = Readonly<{
  sent: "sent" | "not_sent" | "uncertain";
  /**
   * The board's or Gateway's own word, kept for older programs and ignored: the outcome stored is the classifier's
   * (Classify outcomes from post-action evidence, Requirement 5.2).
   */
  outcome?: "successful" | "failed" | "inconclusive" | undefined;
  /** The Device_Answer. Its `evidence`, when present, is the device's own before-and-after reading. */
  response: Readonly<Record<string, unknown>>;
}>;

/** An Observation an outcome cites, for showing beside it. */
export type CitedObservation = Readonly<{
  id: string;
  /** The read capability it is a reading of. */
  capability: string;
  /** When the reading was taken: the device's own time when it gave one, else when it arrived. */
  at: string;
  summary: string | null;
  mediaIds: readonly string[];
}>;

/** The latest action on a device, for its card. */
export type DeviceActionSummary = Readonly<{
  id: string;
  providerId: string;
  capability: string;
  requestedBy: "mate" | "owner";
  approvalStatus: "pending" | "approved" | "rejected" | "expired";
  commandStatus: "not_claimed" | "claimed" | "not_sent" | "sent" | "uncertain";
  outcome: "successful" | "failed" | "inconclusive" | null;
  /** Why, in plain words, once the outcome is settled; null before. */
  reason: string | null;
  /** The Observations the settled outcome cites. */
  cited: readonly CitedObservation[];
  command: DeviceCommand | null;
  response: Readonly<Record<string, unknown>> | null;
  blockedReason: string | null;
  createdAt: string;
  finishedAt: string | null;
  /** The Channel message that proposed it, for a Mate's proposal. */
  channelMessageId: string | null;
  purpose: string;
  /** The one name for the action, from its registry entry with its settings filled in. */
  label: string;
  /** The pictures of the Observation that answered it, once one is linked. */
  resultMediaIds: readonly string[];
  /** A Mate knows its Body: a Mate's use of the action for itself; its result reaches only that Mate. Absent means false. */
  forItself?: boolean;
}>;

/** Everything the worker needs to report how one action went. */
export type ActionOutcomeInput = Readonly<{
  action: DeviceActionSummary;
  /** The device's name, for the line that reports it. */
  deviceAlias: string;
  /** The Mate that proposed it, or null for the owner's Try it. */
  mateId: string | null;
  /** The Channel line that proposed it. */
  askedIn: string | null;
  claimedAt: string | null;
  resultObservationId: string | null;
  /** A bounded movement sequence reports through its Look_Again, not through this. */
  movement: boolean;
  /** An Outcome_Line for this action is already in the Channel. */
  lineExists: boolean;
  /** A Speak_Action: when the line it says aloud was posted, which is when its Mate chose to say it; null otherwise. */
  lineAt?: string | null;
  entry: ActionEntry | undefined;
}>;

/** One Body's open Movement_Loop, as the Channel work reads it. */
export type OpenMovementLoop = Readonly<{
  id: string;
  used: number;
  budget: number;
  approval: "loop_request" | "live_world" | "per_sequence";
  /** Its movement sequences, oldest first, with what the board reported for each once it finished. */
  sequences: readonly Readonly<{ id: string; finished: boolean; response: Readonly<Record<string, unknown>> | null }>[];
}>;

/** A Body's latest Movement_Loop and the Look_Again that followed its last sequence, for showing. */
export type MovementLoopSummary = Readonly<{
  mateName: string;
  used: number;
  budget: number;
  startedAt: string;
  endedAt: string | null;
  endReason: "ended_by_mate" | "budget" | "stopped" | "look_failed" | "not_completed" | "idle_timeout" | "stale" | "returned" | null;
  lastLook: Readonly<{ summary: string; at: string; mediaId: string | null }> | null;
}>;

/** One of a camera's own presets, as its Gateway reads it: the camera's token and name, and its position if it has one. */
export type CameraPreset = Readonly<{ token: string; name: string; pan: number | null; tilt: number | null }>;

export class DeviceActionError extends Error {
  constructor(readonly code: "not_allowed" | "invalid_input" | "busy" | "not_found", message: string) {
    super(message);
    this.name = "DeviceActionError";
  }
}

/**
 * Physical actions on a device: the owner tries one, the device's own board
 * claims it once and reports how it went. The rules (who may, which bounds,
 * one at a time, at most once) are enforced by definer functions in the
 * database, so this only calls them and maps their refusals.
 */
export interface DeviceActionRepository {
  tryAction(environmentId: string, providerId: string, capability: string, requested: Readonly<Record<string, unknown>>): Promise<string>;
  /**
   * The board claims its next approved action. A Mate knows its Body: `which` limits it to Speak_Actions ("speak", the
   * board's speech loop) or to everything else ("other", its main loop while the speech loop runs).
   */
  claimNext(which?: ClaimKind): Promise<ClaimedDeviceAction | null>;
  /** The owner turns one physical capability On or Off. Off expires its waiting, unclaimed actions. */
  setSwitch(environmentId: string, providerId: string, capability: string, enabled: boolean): Promise<void>;
  /** Steer gateway cameras: the owner saves a Saved_View from one of the device's stills that carries a position. */
  saveView(environmentId: string, providerId: string, name: string, observationId: string): Promise<string>;
  renameView(environmentId: string, viewId: string, name: string): Promise<void>;
  /** A view from a camera preset is only hidden in Animates; the preset stays on the camera. */
  removeView(environmentId: string, viewId: string): Promise<void>;
  /** The owner sets the range an ownerRange setting accepts on one device, or removes it with two nulls. */
  setRange(environmentId: string, providerId: string, capability: string, setting: string,
    smallest: number | null, largest: number | null): Promise<void>;
  /**
   * A Mate learns its own Body: the character agent records one thing a Mate learned about one capability of its own
   * Body, citing Observations from that Body in the last 24 hours, optionally replacing one of its active facts about the
   * same capability. Returns the new fact's id. A refusal is a DeviceActionError with the reason the Mate is told.
   */
  learnBodyFact(environmentId: string, fact: NewBodyFact): Promise<string>;
  /** The owner removes one thing a Mate learned about its Body. */
  removeBodyFact(environmentId: string, factId: string): Promise<void>;
  /**
   * A Mate learns its own Body: the character agent saves a Saved_View for a Mate from a still of its own Body that says
   * where it pointed (Requirement 5.1). Returns the view's id; the same name from the same still, already saved by that
   * Mate, returns that one. A refusal is a DeviceActionError with the reason the Mate is told.
   */
  mateSaveView(environmentId: string, view: Readonly<{ mateId: string; name: string; observationId: string }>): Promise<string>;
  /**
   * A Mate learns its own Body (Requirement 4.3): the character agent claims one Explore invitation for a Mate. True, and
   * the time is kept, when the Mate has not been invited in the last 6 hours; false otherwise. Deliver the invitation in
   * the same transaction.
   */
  claimExploreInvitation(environmentId: string, mateId: string): Promise<boolean>;
  /** What the Mates of one device have learned about it and still hold, newest first, with what each cites. */
  bodyFacts(environmentId: string, providerId: string): Promise<readonly BodyFactRecord[]>;
  /** The Gateway reports a camera's own presets; returns how many it left out (no position, removed, or full). */
  recordPresets(providerId: string, presets: readonly CameraPreset[]): Promise<number>;
  /** A Mate proposes one of its own body's actions; it waits for an owner or operator, unless one just asked for it in askedIn. */
  propose(environmentId: string, mateId: string, capability: string, requested: Readonly<Record<string, unknown>>,
    reason: string, channelMessageId: string | null, askedIn?: string | null, options?: ProposeOptions): Promise<string>;
  /**
   * A Mate knows its Body: each Mate's For_Itself uses in the last hour, newest first, by device and capability, so a
   * Mate is told when it may use one again.
   */
  forItselfUses(environmentId: string): Promise<readonly ForItselfUse[]>;
  /**
   * A Mate proposes one bounded movement sequence for its own body. The exact approved
   * command bytes and digest are stored with the Action Record in this same transaction;
   * approval, autonomy, expiry and one-open-action rules are the ones every proposal has.
   */
  proposeBoundedMovement(record: BoundedMovementProposalRecord): Promise<string>;
  /**
   * A Mate ends its own open Movement_Loop instead of moving. Stored as a zero-step action
   * the board runs by telling Safe Return Home the loop is over. Needs nobody's approval.
   */
  endLoop(environmentId: string, mateId: string, reason: string, channelMessageId: string): Promise<string>;
  /** A member who may approve asks a Mate to stop: the loop ends and its waiting sequence is declined. Returns whether a loop was open. */
  stopLoop(environmentId: string, providerId: string, askedIn?: string | null): Promise<boolean>;
  /** A Body's open loop with each of its sequences and what the board reported for them, or null. */
  openLoop(environmentId: string, providerId: string): Promise<OpenMovementLoop | null>;
  /** A Body's open loop, or else its latest ended one, for the World page. */
  latestLoop(environmentId: string, providerId: string): Promise<MovementLoopSummary | null>;
  /** Closes a Body's open loop for a reason the Channel work knows. */
  closeLoop(environmentId: string, providerId: string, why: "ended_by_mate" | "budget" | "look_failed" | "not_completed" | "idle_timeout" | "stale"): Promise<void>;
  /** Links the Look_Again Observation to the sequence it followed. */
  linkLookAgain(actionId: string, observationId: string): Promise<void>;
  /** An owner or operator approves or declines a Mate's proposal. */
  decide(environmentId: string, actionId: string, approve: boolean): Promise<void>;
  /**
   * Mates' proposals in the Channel, newest first, for showing under the messages that made them: the latest 50, or,
   * given the ids of some lines, every proposal made on those lines.
   */
  proposals(environmentId: string, messageIds?: readonly string[]): Promise<readonly DeviceActionSummary[]>;
  /** Every device's Saved_Views in the World, by name: what a look at a view shows its approver. */
  savedViews(environmentId: string): Promise<readonly SavedViewStill[]>;
  finish(actionId: string, claimId: string, result: DeviceActionResult): Promise<void>;
  /** Links an Observation that names an action (fact.answersAction) to it; raises not_found when it does not belong. */
  recordActionResult(actionId: string, observationId: string): Promise<void>;
  /**
   * Stores a finished action's outcome, reason and cited Observations once (the character agent, after its
   * `within` time). True when this call settled it; false when it was already settled, which stays as it was.
   */
  settleOutcome(actionId: string, classification: Classification): Promise<boolean>;
  /** What the worker needs to report how an action went, or null when there is no such action. */
  outcomeOf(environmentId: string, actionId: string): Promise<ActionOutcomeInput | null>;
  latest(environmentId: string): Promise<readonly DeviceActionSummary[]>;
  /** A Mate's most recent actions (mate-initiated only), newest first, up to `limit`. */
  recentActionsForMate(environmentId: string, mateId: string, limit: number): Promise<readonly DeviceActionSummary[]>;
  /** A Mate searches with its Body: starts a Search and returns its id. */
  startBodySearch(environmentId: string, mateId: string, capability: string, goal: string, first: readonly Readonly<Record<string, unknown>>[], askedIn?: string | null): Promise<string>;
  /** The running Search for this Mate and provider's capability, or null when none is running. */
  runningBodySearch(environmentId: string, mateId: string, providerId: string, capabilityName: string): Promise<RunningBodySearch | null>;
  /** The running Search by its id, with its prior step decisions, for the search_step job. */
  bodySearch(environmentId: string, searchId: string): Promise<BodySearchRecord | null>;
  /** Records one use's result; returns whether to continue the step or the step is complete. */
  advanceBodySearchUse(searchId: string, observationId: string | null, saw: string, actionId?: string | null): Promise<AdvanceBodySearchResult>;
  /** Records the model's step decision; when nextSettings is given, sets up the next step. */
  recordSearchStep(searchId: string, step: Readonly<Record<string, unknown>>, nextSettings?: readonly Readonly<Record<string, unknown>>[]): Promise<void>;
  /** Closes the Search with its final status. */
  endBodySearch(searchId: string, status: string, endedReason: string, foundObservationId?: string | null): Promise<void>;
  /** All body_searches on a device, with their Mate's name, newest first. */
  deviceBodySearches(environmentId: string, providerId: string): Promise<readonly BodySearchActivity[]>;
}

/** Which of a board's actions one claim may take: only Speak_Actions, or everything but them. */
export type ClaimKind = "speak" | "other";

/** How a Mate's proposal is made: `forItself` marks it For_Itself in the same transaction (app.mark_for_itself). */
export type ProposeOptions = Readonly<{ forItself?: boolean }>;

/** One For_Itself use of an action by a Mate. */
export type ForItselfUse = Readonly<{ providerId: string; mateId: string; capability: string; createdAt: string }>;

/** A Mate learns its own Body: one thing a Mate learned about one capability of its own Body, as it records it. */
export type NewBodyFact = Readonly<{
  mateId: string;
  capability: string;
  /** In its own words, 1 to 300 characters. */
  fact: string;
  /** Observation ids from its own Body, in the last 24 hours: at least one. */
  observationIds: readonly string[];
  /** One of its active facts about the same capability that this one replaces. */
  replaces?: string | null;
}>;

/** One active Body_Fact of a device's Mate, as the owner sees it on the device page. */
export type BodyFactRecord = Readonly<{
  id: string;
  mateId: string;
  mateName: string;
  capability: string;
  fact: string;
  observationIds: readonly string[];
  /** The first picture among the Observations it cites, when one has one. */
  pictureMediaId: string | null;
  createdAt: string;
}>;

/** One of a device's Saved_Views, as a proposal to look at it shows: its name and the still it was saved from. */
export type SavedViewStill = Readonly<{ providerId: string; name: string; stillMediaId: string | null }>;

/** A Mate searches with its Body: a running Search that action_outcome routing uses. */
export type RunningBodySearch = Readonly<{
  id: string;
  mateId: string;
  goal: string;
  uses: number;
  startedAt: string;
  currentStep: Readonly<{
    pending: readonly Readonly<Record<string, unknown>>[];
    results: readonly Readonly<{ observationId: string | null; saw: string }>[];
  }> | null;
}>;

/** advance_body_search_use returns either continue (with next settings) or complete (with all step results). */
export type AdvanceBodySearchResult =
  | Readonly<{ continue: true; nextSettings: Readonly<Record<string, unknown>> }>
  | Readonly<{ complete: true; results: readonly Readonly<{ observationId: string | null; saw: string }>[] }>
  /** This action was already counted: an action is reported more than once, and counts as one use once. */
  | Readonly<{ duplicate: true }>;

/** One body_search entry for the device page activity list. */
export type BodySearchActivity = Readonly<{
  id: string;
  mateId: string;
  mateName: string;
  goal: string;
  status: string;
  endedReason: string | null;
  uses: number;
  startedAt: string;
  endedAt: string | null;
}>;

/** A running body_search record with its prior step decisions, for the search_step job. */
export type BodySearchRecord = Readonly<{
  id: string;
  mateId: string;
  providerId: string;
  capabilityName: string;
  goal: string;
  uses: number;
  steps: readonly Readonly<Record<string, unknown>>[];
}>;

type Row = QueryResultRow & Record<string, unknown>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

const SUMMARY_COLUMNS = `a.id, a.provider_id, c.name AS capability, a.requested_by, a.approval_status, a.command_status,
  a.outcome, a.command, a.device_response, a.blocked_reason, a.created_at, a.finished_at, a.channel_message_id, a.purpose,
  a.expires_at, found.definition, a.outcome_reason, a.for_itself,
  (SELECT o.media_ids FROM app.observation AS o WHERE o.id = a.result_observation_id) AS result_media_ids,
  (SELECT coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'capability', o.observation_type,
            'at', coalesce(o.source_time, o.received_at), 'summary', o.fact->>'summary', 'mediaIds', o.media_ids)
          ORDER BY coalesce(o.source_time, o.received_at)), '[]'::jsonb)
   FROM app.observation AS o
   WHERE o.organization_id = a.organization_id AND o.environment_id = a.environment_id
     -- Looked up by id, so only the cited readings are read. Comparing o.id as text read every reading in the World for
     -- each action, each through the row-level access check, which took seconds (A quick Channel, Requirement 2).
     AND o.id = ANY (ARRAY(SELECT cited_id::uuid FROM jsonb_array_elements_text(a.post_observation_ids) AS cited_id
                           WHERE cited_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))) AS cited`;

/** The registry definition of the action's capability, found as the Channel finds a capability's. */
const DEFINITION_JOIN = `LEFT JOIN LATERAL (
    SELECT item AS definition
    FROM app.installed_device AS d
    JOIN catalog.device_model AS m
      ON m.id = d.device_model_id
      OR m.id IN (SELECT part.device_model_id FROM app.installed_device_part AS part WHERE part.provider_id = d.provider_id)
    CROSS JOIN LATERAL jsonb_array_elements(m.capability_definitions) AS item
    WHERE d.provider_id = a.provider_id AND item->>'name' = c.name
    LIMIT 1
  ) AS found ON true`;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function citedOf(value: unknown): readonly CitedObservation[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isRecord).map((item) => ({
    id: String(item.id),
    capability: String(item.capability),
    at: new Date(String(item.at)).toISOString(),
    summary: typeof item.summary === "string" ? item.summary : null,
    mediaIds: Array.isArray(item.mediaIds) ? item.mediaIds.filter((id): id is string => typeof id === "string") : [],
  }));
}

function summary(row: Row): DeviceActionSummary {
  // A proposal nobody answered in time has lapsed, even before anything marks it.
  const lapsed = row.approval_status === "pending" && row.expires_at !== null && new Date(row.expires_at as string).getTime() <= Date.now();
  return {
    id: String(row.id),
    providerId: String(row.provider_id),
    capability: String(row.capability),
    requestedBy: row.requested_by as DeviceActionSummary["requestedBy"],
    approvalStatus: (lapsed ? "expired" : row.approval_status) as DeviceActionSummary["approvalStatus"],
    commandStatus: row.command_status as DeviceActionSummary["commandStatus"],
    outcome: (row.outcome ?? null) as DeviceActionSummary["outcome"],
    reason: typeof row.outcome_reason === "string" ? row.outcome_reason : null,
    cited: citedOf(row.cited),
    command: (row.command ?? null) as DeviceCommand | null,
    response: (row.device_response ?? null) as DeviceActionSummary["response"],
    blockedReason: lapsed ? "nobody answered in time" : typeof row.blocked_reason === "string" ? row.blocked_reason : null,
    createdAt: new Date(row.created_at as string).toISOString(),
    finishedAt: row.finished_at === null || row.finished_at === undefined ? null : new Date(row.finished_at as string).toISOString(),
    channelMessageId: row.channel_message_id === null || row.channel_message_id === undefined ? null : String(row.channel_message_id),
    purpose: String(row.purpose ?? ""),
    resultMediaIds: Array.isArray(row.result_media_ids) ? row.result_media_ids.filter((id): id is string => typeof id === "string") : [],
    label: actionLabel({ name: row.capability, ...(isRecord(row.definition) ? row.definition : {}) },
      isRecord(row.command) ? row.command : {}),
    ...(row.for_itself === true ? { forItself: true } : {}),
  };
}

export class PgDeviceActionRepository implements DeviceActionRepository {
  constructor(
    private readonly client: RepositoryTransactionClient,
    private readonly context: VerifiedPrincipalContext,
  ) {}

  async tryAction(environmentId: string, providerId: string, capability: string, requested: Readonly<Record<string, unknown>>): Promise<string> {
    this.#assertScope(environmentId);
    const result = await this.#call<{ id: string }>("SELECT app.try_device_action($1, $2, $3, $4) AS id",
      [environmentId, providerId, capability, JSON.stringify(requested)]);
    return String(result.rows[0]!.id);
  }

  async setSwitch(environmentId: string, providerId: string, capability: string, enabled: boolean): Promise<void> {
    this.#assertScope(environmentId);
    await this.#call("SELECT app.set_capability_switch($1, $2, $3, $4)", [environmentId, providerId, capability, enabled]);
  }

  async saveView(environmentId: string, providerId: string, name: string, observationId: string): Promise<string> {
    this.#assertScope(environmentId);
    const result = await this.#call<{ id: string }>("SELECT app.save_device_view($1, $2, $3, $4) AS id",
      [environmentId, providerId, name, observationId]);
    return String(result.rows[0]!.id);
  }

  async renameView(environmentId: string, viewId: string, name: string): Promise<void> {
    this.#assertScope(environmentId);
    await this.#call("SELECT app.rename_device_view($1, $2, $3)", [environmentId, viewId, name]);
  }

  async removeView(environmentId: string, viewId: string): Promise<void> {
    this.#assertScope(environmentId);
    await this.#call("SELECT app.remove_device_view($1, $2)", [environmentId, viewId]);
  }

  async setRange(environmentId: string, providerId: string, capability: string, setting: string,
    smallest: number | null, largest: number | null): Promise<void> {
    this.#assertScope(environmentId);
    await this.#call("SELECT app.set_action_setting_range($1, $2, $3, $4, $5, $6)",
      [environmentId, providerId, capability, setting, smallest, largest]);
  }

  async learnBodyFact(environmentId: string, fact: NewBodyFact): Promise<string> {
    this.#assertScope(environmentId);
    // A cited id that is not even an id is not an Observation from its Body; the database checks everything else.
    const bad = [...fact.observationIds, ...(fact.replaces == null ? [] : [fact.replaces])].find((id) => !UUID.test(id));
    if (bad !== undefined) throw new DeviceActionError("invalid_input", `${bad} is not one of your Body's Observations or facts.`);
    const result = await this.#call<{ id: string }>("SELECT app.learn_body_fact($1, $2, $3, $4, $5::uuid[], $6) AS id",
      [environmentId, fact.mateId, fact.capability, fact.fact, [...fact.observationIds], fact.replaces ?? null]);
    return String(result.rows[0]!.id);
  }

  async mateSaveView(environmentId: string, view: Readonly<{ mateId: string; name: string; observationId: string }>): Promise<string> {
    this.#assertScope(environmentId);
    if (!UUID.test(view.observationId)) throw new DeviceActionError("not_found", `${view.observationId} is not a picture your own Body took.`);
    const result = await this.#call<{ id: string }>("SELECT app.mate_save_device_view($1, $2, $3, $4) AS id",
      [environmentId, view.mateId, view.name, view.observationId]);
    return String(result.rows[0]!.id);
  }

  async claimExploreInvitation(environmentId: string, mateId: string): Promise<boolean> {
    this.#assertScope(environmentId);
    const result = await this.#call<{ claimed: boolean }>("SELECT app.claim_explore_invitation($1, $2) AS claimed", [environmentId, mateId]);
    return result.rows[0]!.claimed === true;
  }

  async removeBodyFact(environmentId: string, factId: string): Promise<void> {
    this.#assertScope(environmentId);
    if (!UUID.test(factId)) throw new DeviceActionError("not_found", "That is not something a Mate still holds about its Body.");
    await this.#call("SELECT app.remove_body_fact($1, $2)", [environmentId, factId]);
  }

  async bodyFacts(environmentId: string, providerId: string): Promise<readonly BodyFactRecord[]> {
    this.#assertScope(environmentId);
    if (!UUID.test(providerId)) return [];
    const result = await this.client.query<Row>(`
      SELECT f.id, f.mate_id, m.display_name, f.capability_name, f.fact, f.observation_ids, f.created_at,
        (SELECT o.media_ids->>0 FROM unnest(f.observation_ids) WITH ORDINALITY AS cited(id, position)
         JOIN app.observation AS o ON o.organization_id = f.organization_id AND o.environment_id = f.environment_id AND o.id = cited.id
         WHERE jsonb_typeof(o.media_ids->0) = 'string'
         ORDER BY cited.position LIMIT 1) AS picture_media_id
      FROM app.body_fact AS f
      JOIN app.mate AS m ON m.organization_id = f.organization_id AND m.environment_id = f.environment_id AND m.id = f.mate_id
      WHERE f.organization_id = $1 AND f.environment_id = $2 AND f.provider_id = $3 AND f.retired_at IS NULL
      ORDER BY f.created_at DESC, f.id DESC
    `, [this.context.organizationId, environmentId, providerId]);
    return result.rows.map((row) => ({
      id: String(row.id), mateId: String(row.mate_id), mateName: String(row.display_name), capability: String(row.capability_name),
      fact: String(row.fact), observationIds: (row.observation_ids as unknown[] | null ?? []).map(String),
      pictureMediaId: typeof row.picture_media_id === "string" ? row.picture_media_id : null,
      createdAt: new Date(row.created_at as string).toISOString(),
    }));
  }

  async recordPresets(providerId: string, presets: readonly CameraPreset[]): Promise<number> {
    const result = await this.#call<{ left_out: number }>("SELECT app.record_camera_presets($1, $2::jsonb) AS left_out",
      [providerId, JSON.stringify(presets)]);
    return Number(result.rows[0]?.left_out ?? 0);
  }

  async claimNext(which?: ClaimKind): Promise<ClaimedDeviceAction | null> {
    const result = which === undefined
      ? await this.#call<Row>("SELECT action_id, claim_id, command, requested_by, mate_name, approved_command_json, approved_command_sha256 FROM app.claim_device_action()", [])
      : await this.#call<Row>("SELECT action_id, claim_id, command, requested_by, mate_name, approved_command_json, approved_command_sha256 FROM app.claim_device_action($1::text)", [which]);
    const row = result.rows[0];
    if (row === undefined) return null;
    return {
      actionId: String(row.action_id), claimId: String(row.claim_id), command: (row.command ?? {}) as DeviceCommand,
      requestedBy: row.requested_by === "mate" ? "mate" : "owner",
      mateName: typeof row.mate_name === "string" ? row.mate_name : null,
      // Only a movement action carries stored bytes; any other claim has exactly the fields it always had.
      ...(typeof row.approved_command_json === "string" && typeof row.approved_command_sha256 === "string"
        ? { approvedCommandJson: row.approved_command_json, approvedCommandSha256: row.approved_command_sha256 }
        : {}),
    };
  }

  async propose(environmentId: string, mateId: string, capability: string, requested: Readonly<Record<string, unknown>>,
    reason: string, channelMessageId: string | null, askedIn: string | null = null, options: ProposeOptions = {}): Promise<string> {
    this.#assertScope(environmentId);
    const result = await this.#call<{ id: string }>("SELECT app.propose_device_action($1, $2, $3, $4, $5, $6, $7) AS id",
      [environmentId, mateId, capability, JSON.stringify(requested), reason, channelMessageId, askedIn]);
    const id = String(result.rows[0]!.id);
    // A Mate knows its Body: marked in this same transaction, so a refusal (too soon, or nothing to find out) takes the
    // proposal back with it.
    if (options.forItself === true) await this.#call("SELECT app.mark_for_itself($1, $2, $3)", [environmentId, mateId, id]);
    return id;
  }

  async forItselfUses(environmentId: string): Promise<readonly ForItselfUse[]> {
    this.#assertScope(environmentId);
    const result = await this.client.query<Row>(`
      SELECT a.provider_id, a.mate_id, c.name AS capability, a.created_at
      FROM app.action_record AS a
      JOIN app.provider_capability AS c ON c.id = a.capability_id
      WHERE a.organization_id = $1 AND a.environment_id = $2 AND a.for_itself AND a.mate_id IS NOT NULL
        AND a.created_at > now() - interval '1 hour'
      ORDER BY a.created_at DESC
      LIMIT 100
    `, [this.context.organizationId, environmentId]);
    return result.rows.map((row) => ({
      providerId: String(row.provider_id), mateId: String(row.mate_id), capability: String(row.capability),
      createdAt: new Date(row.created_at as string).toISOString(),
    }));
  }

  async proposeBoundedMovement(record: BoundedMovementProposalRecord): Promise<string> {
    this.#assertScope(record.environmentId);
    const result = await this.#call<{ id: string }>(
      "SELECT app.propose_device_action($1, $2, $3, '{}'::jsonb, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12, false) AS id",
      [record.environmentId, record.mateId, BOUNDED_MOVEMENT_CAPABILITY, record.reason, record.channelMessageId,
        record.askedIn ?? null, record.proposalId, record.actionBoundsId, record.approvedCommandJson,
        record.approvedCommandSha256, record.grounds === undefined ? null : JSON.stringify(record.grounds),
        record.intendedResult ?? null]);
    return String(result.rows[0]!.id);
  }

  async endLoop(environmentId: string, mateId: string, reason: string, channelMessageId: string): Promise<string> {
    this.#assertScope(environmentId);
    const result = await this.#call<{ id: string }>(
      "SELECT app.propose_device_action($1, $2, $3, '{}'::jsonb, $4, $5, NULL, NULL, NULL, NULL, NULL, NULL, NULL, true) AS id",
      [environmentId, mateId, BOUNDED_MOVEMENT_CAPABILITY, reason, channelMessageId]);
    return String(result.rows[0]!.id);
  }

  async stopLoop(environmentId: string, providerId: string, askedIn: string | null = null): Promise<boolean> {
    this.#assertScope(environmentId);
    const result = await this.#call<{ stopped: boolean }>("SELECT app.stop_movement_loop($1, $2, $3) AS stopped", [environmentId, providerId, askedIn]);
    return result.rows[0]!.stopped;
  }

  async openLoop(environmentId: string, providerId: string): Promise<OpenMovementLoop | null> {
    this.#assertScope(environmentId);
    const result = await this.client.query<Row>(`
      SELECT l.id, l.used, l.budget, l.approval,
        coalesce((SELECT jsonb_agg(jsonb_build_object('id', a.id, 'finished', a.finished_at IS NOT NULL, 'response', a.device_response)
                                   ORDER BY a.created_at)
                  FROM app.action_record AS a
                  WHERE a.movement_loop_id = l.id AND coalesce(a.command->>'action', '') = 'bounded-movement-sequence'), '[]'::jsonb) AS sequences
      FROM app.movement_loop AS l
      WHERE l.organization_id = $1 AND l.environment_id = $2 AND l.provider_id = $3 AND l.ended_at IS NULL
    `, [this.context.organizationId, environmentId, providerId]);
    const row = result.rows[0];
    if (row === undefined) return null;
    return {
      id: String(row.id), used: Number(row.used), budget: Number(row.budget),
      approval: row.approval as OpenMovementLoop["approval"],
      sequences: (row.sequences as { id: string; finished: boolean; response: Record<string, unknown> | null }[]).map((sequence) => ({
        id: String(sequence.id), finished: sequence.finished === true, response: sequence.response ?? null,
      })),
    };
  }

  async closeLoop(environmentId: string, providerId: string, why: string): Promise<void> {
    this.#assertScope(environmentId);
    await this.#call("SELECT app.end_movement_loop($1, $2, $3)", [environmentId, providerId, why]);
  }

  async latestLoop(environmentId: string, providerId: string): Promise<MovementLoopSummary | null> {
    this.#assertScope(environmentId);
    const result = await this.client.query<Row>(`
      SELECT m.display_name AS mate_name, l.used, l.budget, l.started_at, l.ended_at, l.end_reason,
             o.fact AS look_fact, o.received_at AS look_at, o.media_ids AS look_media
      FROM app.movement_loop AS l
      JOIN app.mate AS m ON m.organization_id = l.organization_id AND m.id = l.mate_id
      LEFT JOIN LATERAL (
        SELECT obs.fact, obs.received_at, obs.media_ids
        FROM app.action_record AS a
        JOIN app.observation AS obs ON obs.id = a.look_again_observation_id
        WHERE a.movement_loop_id = l.id
        ORDER BY a.created_at DESC
        LIMIT 1
      ) AS o ON true
      WHERE l.organization_id = $1 AND l.environment_id = $2 AND l.provider_id = $3
      ORDER BY (l.ended_at IS NULL) DESC, l.started_at DESC
      LIMIT 1
    `, [this.context.organizationId, environmentId, providerId]);
    const row = result.rows[0];
    if (row === undefined) return null;
    const fact = row.look_fact !== null && typeof row.look_fact === "object" ? row.look_fact as Record<string, unknown> : null;
    const media = Array.isArray(row.look_media) && typeof row.look_media[0] === "string" ? row.look_media[0] as string : null;
    return {
      mateName: String(row.mate_name), used: Number(row.used), budget: Number(row.budget),
      startedAt: new Date(row.started_at as string).toISOString(),
      endedAt: row.ended_at === null ? null : new Date(row.ended_at as string).toISOString(),
      endReason: (row.end_reason ?? null) as MovementLoopSummary["endReason"],
      lastLook: fact === null ? null : {
        summary: typeof fact.summary === "string" ? fact.summary : "Looked again.",
        at: new Date(row.look_at as string).toISOString(), mediaId: media,
      },
    };
  }

  async linkLookAgain(actionId: string, observationId: string): Promise<void> {
    await this.#call("SELECT app.record_look_again($1, $2)", [actionId, observationId]);
  }

  async decide(environmentId: string, actionId: string, approve: boolean): Promise<void> {
    this.#assertScope(environmentId);
    await this.#call("SELECT app.decide_device_action($1, $2, $3)", [environmentId, actionId, approve]);
  }

  async proposals(environmentId: string, messageIds?: readonly string[]): Promise<readonly DeviceActionSummary[]> {
    this.#assertScope(environmentId);
    const lines = messageIds?.filter((id) => UUID.test(id)) ?? null;
    if (lines !== null && lines.length === 0) return [];
    // The actions are chosen first, and only those are summarized (A quick Channel, Requirement 2).
    const result = await this.client.query<Row>(`
      SELECT ${SUMMARY_COLUMNS}
      FROM (
        SELECT a.id
        FROM app.action_record AS a
        JOIN app.provider_capability AS c ON c.id = a.capability_id
        WHERE a.organization_id = $1 AND a.environment_id = $2 AND a.channel_message_id IS NOT NULL
          AND ($3::uuid[] IS NULL OR a.channel_message_id = ANY ($3::uuid[]))
        ORDER BY a.created_at DESC
        LIMIT CASE WHEN $3::uuid[] IS NULL THEN 50 END
      ) AS chosen
      JOIN app.action_record AS a ON a.id = chosen.id
      JOIN app.provider_capability AS c ON c.id = a.capability_id
      ${DEFINITION_JOIN}
      ORDER BY a.created_at DESC
    `, [this.context.organizationId, environmentId, lines]);
    return result.rows.map(summary);
  }

  async savedViews(environmentId: string): Promise<readonly SavedViewStill[]> {
    this.#assertScope(environmentId);
    const result = await this.client.query<Row>(`
      SELECT provider_id, name, still_media_id FROM app.device_view
      WHERE organization_id = $1 AND environment_id = $2 AND removed_at IS NULL
      ORDER BY provider_id, name
    `, [this.context.organizationId, environmentId]);
    return result.rows.map((row) => ({
      providerId: String(row.provider_id),
      name: String(row.name),
      stillMediaId: row.still_media_id === null || row.still_media_id === undefined ? null : String(row.still_media_id),
    }));
  }

  async finish(actionId: string, claimId: string, result: DeviceActionResult): Promise<void> {
    // The outcome is the classifier's for what is known now: how far the command got and the device's own
    // before-and-after. The board's word is never the outcome; the Observations come later, in the action_outcome job.
    const known = await this.client.query<Row>(`
      SELECT a.claimed_at, now() AS received_at, a.command, found.definition,
        -- Every capability the device's registry entry (its model and its parts' models) names.
        ARRAY(SELECT item->>'name'
              FROM app.installed_device AS d
              JOIN catalog.device_model AS m
                ON m.id = d.device_model_id
                OR m.id IN (SELECT part.device_model_id FROM app.installed_device_part AS part WHERE part.provider_id = d.provider_id)
              CROSS JOIN LATERAL jsonb_array_elements(m.capability_definitions) AS item
              WHERE d.provider_id = a.provider_id) AS known_capabilities
      FROM app.action_record AS a
      JOIN app.provider_capability AS c ON c.id = a.capability_id
      ${DEFINITION_JOIN}
      WHERE a.id = $1
    `, [actionId]);
    const row = known.rows[0];
    const receivedAt = new Date(row === undefined ? Date.now() : row.received_at as string).toISOString();
    const entry = row === undefined ? undefined : actionEntryOf(row.definition);
    // The device's own evidence counts only for a capability its registry entry names; any other is dropped, here and
    // from the Device_Answer that is stored.
    const knownCapabilities = Array.isArray(row?.known_capabilities) ? row.known_capabilities as string[] : [];
    const given = deviceReportOf(result.response, receivedAt);
    const report = given !== null && knownCapabilities.includes(given.capability) ? given : null;
    const answer = given !== null && report === null ? withoutEvidence(result.response) : result.response;
    const classification = classifyOutcome({
      commandStatus: result.sent,
      claimedAt: row?.claimed_at === null || row?.claimed_at === undefined ? null : new Date(row.claimed_at as string).toISOString(),
      finishedAt: receivedAt,
      now: receivedAt,
      within: entry?.within ?? 0,
      returns: entry?.returns ?? "nothing",
      expect: expectationOf(entry?.expect),
      answeredBy: typeof entry?.answeredBy === "string" ? entry.answeredBy : undefined,
      settings: isRecord(row?.command) ? row.command : {},
      evidence: report === null ? [] : [report],
      deviceSaid: result.outcome ?? null,
    });
    // The board's own word is kept in the Device_Answer, where it is a record of what the device said (Requirement 5.2).
    const response = result.outcome === undefined || "outcome" in answer ? answer : { ...answer, outcome: result.outcome };
    await this.#call("SELECT app.finish_device_action($1, $2, $3, $4, $5)",
      [actionId, claimId, result.sent, JSON.stringify(response), classification.outcome]);
    // One job reports how it went, in the same transaction; the World is the one this board or Gateway is scoped to.
    const [environmentId] = this.context.environmentIds;
    if (this.context.environmentIds.length === 1 && environmentId !== undefined) {
      await this.client.query("SELECT app.enqueue_pending_work($1, $2, 'action_outcome', $3::jsonb, $4, now())",
        [this.context.organizationId, environmentId, JSON.stringify({ actionId }), `outcome:${actionId}`]);
    }
  }

  async recordActionResult(actionId: string, observationId: string): Promise<void> {
    await this.#call("SELECT app.record_action_result($1, $2)", [actionId, observationId]);
  }

  async settleOutcome(actionId: string, classification: Classification): Promise<boolean> {
    // False when it was already settled: the first settlement stays, and that is not a failure. The function returns
    // it rather than raising, so the transaction stays usable for what the caller does next.
    const result = await this.#call<{ settled: boolean }>("SELECT app.settle_action_outcome($1, $2, $3, $4::uuid[]) AS settled",
      [actionId, classification.outcome, classification.reason, citedObservationIds(classification)]);
    return result.rows[0]?.settled === true;
  }

  async outcomeOf(environmentId: string, actionId: string): Promise<ActionOutcomeInput | null> {
    this.#assertScope(environmentId);
    const result = await this.client.query<Row>(`
      SELECT ${SUMMARY_COLUMNS}, a.mate_id, a.result_observation_id, a.claimed_at, a.movement_loop_id,
             p.display_alias,
             (SELECT m.created_at FROM app.channel_message AS m
              WHERE m.organization_id = a.organization_id AND m.environment_id = a.environment_id
                AND a.command->>'action' = 'speak' AND m.id::text = a.parameters->>'line') AS line_at,
             EXISTS (SELECT 1 FROM app.channel_message AS m
                     WHERE m.organization_id = a.organization_id AND m.environment_id = a.environment_id
                       AND m.request->>'outcomeOf' = a.id::text) AS line_exists
      FROM app.action_record AS a
      JOIN app.provider_capability AS c ON c.id = a.capability_id
      JOIN app.provider AS p ON p.id = a.provider_id
      ${DEFINITION_JOIN}
      WHERE a.organization_id = $1 AND a.environment_id = $2 AND a.id = $3
    `, [this.context.organizationId, environmentId, actionId]);
    const row = result.rows[0];
    if (row === undefined) return null;
    const action = summary(row);
    return {
      action,
      deviceAlias: String(row.display_alias),
      mateId: row.mate_id === null || row.mate_id === undefined ? null : String(row.mate_id),
      askedIn: action.channelMessageId,
      claimedAt: row.claimed_at === null || row.claimed_at === undefined ? null : new Date(row.claimed_at as string).toISOString(),
      resultObservationId: row.result_observation_id === null || row.result_observation_id === undefined ? null : String(row.result_observation_id),
      movement: row.movement_loop_id !== null && row.movement_loop_id !== undefined,
      lineExists: row.line_exists === true,
      lineAt: row.line_at === null || row.line_at === undefined ? null : new Date(row.line_at as string).toISOString(),
      entry: actionEntryOf(row.definition),
    };
  }

  async latest(environmentId: string): Promise<readonly DeviceActionSummary[]> {
    this.#assertScope(environmentId);
    // Each device's latest action is chosen first, and only those are summarized (A quick Channel, Requirement 2).
    const result = await this.client.query<Row>(`
      SELECT ${SUMMARY_COLUMNS}
      FROM (
        SELECT DISTINCT ON (a.provider_id) a.id
        FROM app.action_record AS a
        JOIN app.provider_capability AS c ON c.id = a.capability_id
        WHERE a.organization_id = $1 AND a.environment_id = $2
          -- A line said aloud is not what a Body is doing: it never shows as its latest action (A board's voice).
          AND coalesce(a.command->>'action', '') <> 'speak'
        ORDER BY a.provider_id, a.created_at DESC
      ) AS chosen
      JOIN app.action_record AS a ON a.id = chosen.id
      JOIN app.provider_capability AS c ON c.id = a.capability_id
      ${DEFINITION_JOIN}
      ORDER BY a.provider_id
    `, [this.context.organizationId, environmentId]);
    return result.rows.map(summary);
  }

  async recentActionsForMate(environmentId: string, mateId: string, limit: number): Promise<readonly DeviceActionSummary[]> {
    this.#assertScope(environmentId);
    const result = await this.client.query<Row>(`
      SELECT ${SUMMARY_COLUMNS}
      FROM app.action_record AS a
      JOIN app.provider_capability AS c ON c.id = a.capability_id
      ${DEFINITION_JOIN}
      WHERE a.organization_id = $1 AND a.environment_id = $2 AND a.mate_id = $3
        AND a.requested_by = 'mate'
      ORDER BY a.created_at DESC, a.id DESC
      LIMIT $4
    `, [this.context.organizationId, environmentId, mateId, limit]);
    return result.rows.map(summary);
  }

  async startBodySearch(environmentId: string, mateId: string, capability: string, goal: string, first: readonly Readonly<Record<string, unknown>>[], askedIn: string | null = null): Promise<string> {
    this.#assertScope(environmentId);
    // The member's message the turn answered: a person's ask lets the Search run when the World isn't live or in hours.
    const result = await this.#call<{ id: string }>(
      "SELECT app.start_body_search($1, $2, $3, $4, $5::jsonb, $6::uuid) AS id",
      [environmentId, mateId, capability, goal, JSON.stringify(first), askedIn],
    );
    const id = result.rows[0]?.id;
    if (!id) throw new DeviceActionError("not_found", "Search could not be started.");
    await this.propose(environmentId, mateId, capability, (first[0] ?? {}) as Record<string, unknown>, `Search for: ${goal}`, null, null, { forItself: true });
    return id;
  }

  async runningBodySearch(environmentId: string, mateId: string, providerId: string, capabilityName: string): Promise<RunningBodySearch | null> {
    this.#assertScope(environmentId);
    const result = await this.client.query<{
      id: string; mate_id: string; goal: string; uses: number; started_at: string; current_step: unknown;
    }>(
      `SELECT s.id, s.mate_id, s.goal, s.uses, s.started_at, s.current_step
       FROM app.body_search AS s
       WHERE s.organization_id = $1 AND s.environment_id = $2
         AND s.mate_id = $3 AND s.provider_id = $4 AND s.capability_name = $5
         AND s.status = 'running'
       LIMIT 1`,
      [this.context.organizationId, environmentId, mateId, providerId, capabilityName],
    );
    const row = result.rows[0];
    if (!row) return null;
    const cs = typeof row.current_step === "object" && row.current_step !== null ? row.current_step as Record<string, unknown> : null;
    return {
      id: String(row.id),
      mateId: String(row.mate_id),
      goal: String(row.goal),
      uses: Number(row.uses),
      startedAt: new Date(row.started_at).toISOString(),
      currentStep: cs === null ? null : {
        pending: Array.isArray(cs.pending) ? cs.pending as readonly Readonly<Record<string, unknown>>[] : [],
        results: Array.isArray(cs.results) ? cs.results as readonly Readonly<{ observationId: string | null; saw: string }>[] : [],
      },
    };
  }

  async bodySearch(environmentId: string, searchId: string): Promise<BodySearchRecord | null> {
    this.#assertScope(environmentId);
    const result = await this.client.query<{
      id: string; mate_id: string; provider_id: string; capability_name: string; goal: string; uses: number; steps: unknown;
    }>(
      `SELECT s.id, s.mate_id, s.provider_id, s.capability_name, s.goal, s.uses, s.steps
       FROM app.body_search AS s
       WHERE s.organization_id = $1 AND s.environment_id = $2 AND s.id = $3 AND s.status = 'running'`,
      [this.context.organizationId, environmentId, searchId],
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      id: String(row.id),
      mateId: String(row.mate_id),
      providerId: String(row.provider_id),
      capabilityName: String(row.capability_name),
      goal: String(row.goal),
      uses: Number(row.uses),
      steps: Array.isArray(row.steps) ? (row.steps as readonly Readonly<Record<string, unknown>>[]) : [],
    };
  }

  async advanceBodySearchUse(searchId: string, observationId: string | null, saw: string, actionId: string | null = null): Promise<AdvanceBodySearchResult> {
    const result = await this.#call<{ result: unknown }>(
      "SELECT app.advance_body_search_use($1, $2, $3, $4::uuid) AS result",
      [searchId, observationId, saw, actionId],
    );
    const raw = result.rows[0]?.result;
    if (typeof raw !== "object" || raw === null) throw new DeviceActionError("not_found", "Search advance failed.");
    const r = raw as Record<string, unknown>;
    if (r.duplicate === true) return { duplicate: true };
    if (r.continue === true) {
      return { continue: true, nextSettings: (r.nextSettings ?? {}) as Readonly<Record<string, unknown>> };
    }
    return { complete: true, results: (Array.isArray(r.results) ? r.results : []) as readonly Readonly<{ observationId: string | null; saw: string }>[] };
  }

  async recordSearchStep(searchId: string, step: Readonly<Record<string, unknown>>, nextSettings?: readonly Readonly<Record<string, unknown>>[]): Promise<void> {
    await this.#call(
      "SELECT app.record_search_step($1, $2::jsonb, $3::jsonb)",
      [searchId, JSON.stringify(step), nextSettings !== undefined ? JSON.stringify(nextSettings) : null],
    );
  }

  async endBodySearch(searchId: string, status: string, endedReason: string, foundObservationId?: string | null): Promise<void> {
    await this.#call(
      "SELECT app.end_body_search($1, $2, $3, $4)",
      [searchId, status, endedReason, foundObservationId ?? null],
    );
  }

  async deviceBodySearches(environmentId: string, providerId: string): Promise<readonly BodySearchActivity[]> {
    this.#assertScope(environmentId);
    const result = await this.client.query<{
      id: string; mate_id: string; mate_name: string; goal: string; status: string;
      ended_reason: string | null; uses: number; started_at: string; ended_at: string | null;
    }>(
      `SELECT s.id, s.mate_id, m.display_name AS mate_name, s.goal, s.status, s.ended_reason,
              s.uses, s.started_at, s.ended_at
       FROM app.body_search AS s
       JOIN app.mate AS m ON m.organization_id = s.organization_id AND m.environment_id = s.environment_id AND m.id = s.mate_id
       WHERE s.organization_id = $1 AND s.environment_id = $2 AND s.provider_id = $3
       ORDER BY s.started_at DESC`,
      [this.context.organizationId, environmentId, providerId],
    );
    return result.rows.map((row) => ({
      id: String(row.id),
      mateId: String(row.mate_id),
      mateName: String(row.mate_name),
      goal: String(row.goal),
      status: String(row.status),
      endedReason: row.ended_reason === null ? null : String(row.ended_reason),
      uses: Number(row.uses),
      startedAt: new Date(row.started_at).toISOString(),
      endedAt: row.ended_at === null ? null : new Date(row.ended_at).toISOString(),
    }));
  }

  async #call<T extends QueryResultRow>(sql: string, values: readonly unknown[]): Promise<{ rows: T[] }> {
    try {
      return await this.client.query<T>(sql, values as unknown[]);
    } catch (error) {
      return refused(error);
    }
  }

  #assertScope(environmentId: string): void {
    if (!this.context.environmentIds.includes(environmentId)) {
      throw new DeviceActionError("not_allowed", "That world is outside this request's scope.");
    }
  }
}

/** A Device_Answer without its `evidence`. */
function withoutEvidence(response: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
  return Object.fromEntries(Object.entries(response).filter(([key]) => key !== "evidence"));
}

/** A database refusal as a DeviceActionError with the database's own reason; anything else is thrown as it is. */
function refused(error: unknown): never {
  const code = (error as { code?: string }).code;
  const message = error instanceof Error ? error.message : "That action can't run.";
  // The database's own reason, as a sentence: it is what the owner and the Mate are told.
  if (code === "42501") throw new DeviceActionError("not_allowed", sentence(message));
  if (code === "22023") throw new DeviceActionError("invalid_input", sentence(message));
  if (code === "55006") throw new DeviceActionError("busy", sentence(message));
  if (code === "23505") throw new DeviceActionError("busy", "The device already has an action waiting or running.");
  if (code === "P0002") throw new DeviceActionError("not_found", sentence(message));
  throw error;
}

/** "the device is busy" → "The device is busy." */
function sentence(text: string): string {
  const trimmed = text.trim();
  if (trimmed === "") return trimmed;
  const capital = trimmed[0]!.toUpperCase() + trimmed.slice(1);
  return /[.!?]$/.test(capital) ? capital : `${capital}.`;
}
