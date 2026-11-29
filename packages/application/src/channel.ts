import { AsyncLocalStorage } from "node:async_hooks";

import {
  BedrockRuntimeClient,
  ConverseCommand,
  type ContentBlock,
  type ConverseCommandInput,
} from "@aws-sdk/client-bedrock-runtime";
import { BOUNDED_MOVEMENT_CAPABILITY, OLD_READING_MINUTES, type ActionReturns, type ActionSettingEntry } from "@dead-reckoning/domain";

export { actionLabel } from "@dead-reckoning/domain";

import {
  SOURCE_KINDS,
  type AccountLabel, type Consolidation, type ConsolidationBelief, type ConsolidationMemory,
  type ExchangeRecords, type Importance, type Origin, type PersonClaim, type SourceClaim,
} from "./memory.js";
import { shortConsolidation, shortDecide, shortEstablish, shortReflection } from "./short-ids.js";
import { LIMITS } from "./capability-brief.js";
import { MAX_SPOKEN_CHARACTERS } from "./speech.js";

/**
 * The Channel: one shared conversation per World. A Mate senses only through
 * its own device and learns everything else here. Everyone works from the
 * World's running summary (the situation) plus the latest lines, and each Mate
 * from its own inner life: what it believes, wants, feels about the others, and
 * remembers, which it updates when an exchange winds down. Each Mate decides for
 * itself when to speak. The Director, the World's coordinator with no character,
 * decides what happens on a Heartbeat, in the way the World's Scenario asks:
 * moving a story, or watching a place.
 */

// ── Triggers ────────────────────────────────────────────────────────────────

/**
 * A registry entry's trigger. An `event` fires on every reading. A `threshold` and a `value` trigger watch a State: they
 * fire when a reading enters their condition, and once more when it leaves it. A `value` trigger watches for the values in
 * `watch`, saying `summary` on entering and `cleared` on leaving, or, with no `watch`, for any change. An `event` with
 * `sent: "when-something-happens"` marks a State its device sends only when something happens; it fires the same way.
 */
export type TriggerDeclaration =
  | Readonly<{ kind: "event"; summary?: string; sent?: "when-something-happens" }>
  | Readonly<{ kind: "threshold"; summary?: string; below?: number; above?: number }>
  | Readonly<{ kind: "value"; watch?: readonly string[]; options?: readonly string[]; summary?: string; cleared?: string }>;

export type CapabilityDeclaration = Readonly<{ name: string; kind: string; summary?: string; trigger?: TriggerDeclaration }>;

/** Owner changes to a device's registry defaults, keyed by capability name. `values` replaces a `value` trigger's `watch`. */
export type TriggerSettings = Readonly<Record<string, Readonly<{ enabled?: boolean; below?: number; above?: number; values?: readonly string[] }>>>;

/**
 * What was last judged of a State's reading: whether it was in the trigger's condition, its value as compared, when it
 * arrived, whether it fired, and which reading it was. `recent` holds the last RECENT_JUDGED readings of the capability
 * that were judged, this one included, oldest first, with whether each fired: a job asking later about one of them reads
 * the answer instead of deciding it again. A judgement recorded without `fired` did not fire.
 */
export type TriggerJudgement = Readonly<{
  inCondition: boolean; value: string; at: string; fired?: boolean;
  id?: string; recent?: readonly Readonly<{ id: string; fired: boolean }>[];
}>;

/** How many judged readings of a capability its judgement remembers. */
export const RECENT_JUDGED = 20;

export type TriggerDecision = Readonly<{
  fires: boolean;
  capability: string | null;
  reason: string;
  /** For a `threshold` or `value` trigger: the judgement to record as the next reading's `last`. */
  judgement?: TriggerJudgement;
  transition: "entering" | "leaving" | "event" | null;
}>;

/**
 * Whether an Observation wakes the World. It names its capability in `fact.capability` (or its observation type) and
 * carries its reading in `fact.value`. Only capabilities the registry declares as triggers can fire, and they are on
 * unless the owner turned them off. A State's trigger is judged against `last`, the judgement recorded for the reading
 * before, so a reading that repeats what was already said fires nothing.
 */
export function evaluateTrigger(
  observation: Readonly<{ id?: string; observationType: string; fact: unknown }> & ReadingTime,
  last: TriggerJudgement | null,
  capabilities: readonly CapabilityDeclaration[],
  settings: TriggerSettings = {},
  now?: number,
): TriggerDecision {
  // An old Tuya reading is not news: it wakes no one as if it were new, and is not judged.
  if (now !== undefined && readingAge(observation, now)?.old === true) {
    return { fires: false, capability: null, reason: "An old reading.", transition: null };
  }
  const fact = isRecord(observation.fact) ? observation.fact : {};
  const name = triggerName(observation);
  const declaration = capabilities.find((capability) => capability.name === name);
  const trigger = declaration?.trigger;
  if (declaration === undefined || trigger === undefined) {
    return { fires: false, capability: declaration?.name ?? null, reason: "Not a trigger.", transition: null };
  }
  const override = isRecord(settings[name]) ? settings[name] : {};
  if (override.enabled === false) return { fires: false, capability: name, reason: "Turned off by the owner.", transition: null };
  if (trigger.kind === "event") return { fires: true, capability: name, reason: trigger.summary ?? "Event.", transition: "event" };

  // A reading already judged (a job run again) has spoken once, and is not judged again.
  const recent = recentJudged(last);
  if (observation.id !== undefined && recent.some((each) => each.id === observation.id)) {
    return { fires: false, capability: name, reason: "Already judged.", transition: null };
  }
  // A reading that reached us before the one last judged arrived out of order: the newer one has already spoken. One that
  // reached us in the same millisecond is judged when it is a different reading, which only its id can say.
  const arrived = observation.at === undefined ? Number.NaN : Date.parse(observation.at);
  const lastAt = last === null ? Number.NaN : Date.parse(last.at);
  if (!Number.isNaN(arrived) && !Number.isNaN(lastAt) && (arrived < lastAt || (arrived === lastAt && observation.id === undefined))) {
    return { fires: false, capability: name, reason: "Arrived after a newer reading.", transition: null };
  }
  const at = Number.isNaN(arrived) ? new Date(now ?? Date.now()).toISOString() : new Date(arrived).toISOString();
  const value = normalise(fact.value);
  const watch = watching(trigger, override);
  const inNow = watch.inCondition(fact.value);
  // What is recorded says whether this reading fired, so a job asking about it later need not decide it again.
  const judged = (fired: boolean): TriggerJudgement => ({
    inCondition: inNow, value, at, fired,
    ...(observation.id === undefined ? { recent } : { id: observation.id, recent: [...recent, { id: observation.id, fired }].slice(-RECENT_JUDGED) }),
  });
  const quiet = (reason: string): TriggerDecision => ({ fires: false, capability: name, reason, judgement: judged(false), transition: null });

  if (watch.anyChange) {
    if (last === null || last.value === value) return quiet(last === null ? "A first reading." : "No change.");
    return { fires: true, capability: name, reason: "It changed.", judgement: judged(true), transition: "entering" };
  }
  const inBefore = last?.inCondition ?? false;
  if (inNow && !inBefore) return { fires: true, capability: name, reason: watch.entering(fact.value), judgement: judged(true), transition: "entering" };
  if (!inNow && inBefore) return { fires: true, capability: name, reason: watch.leaving, judgement: judged(true), transition: "leaving" };
  return quiet(inNow ? "Still in its condition." : "Within its normal range.");
}

/**
 * The capability whose last judgement an Observation is decided against: one with a `threshold` or `value` trigger that
 * the owner has not turned off. Null for an Event, a trigger turned off, or no trigger, which are decided without one.
 */
export function judgedCapability(
  observation: Readonly<{ observationType: string; fact: unknown }>,
  capabilities: readonly CapabilityDeclaration[],
  settings: TriggerSettings = {},
): string | null {
  const name = triggerName(observation);
  const trigger = capabilities.find((capability) => capability.name === name)?.trigger;
  if (trigger === undefined || trigger.kind === "event") return null;
  return isRecord(settings[name]) && settings[name].enabled === false ? null : name;
}

/** The capability an Observation is a reading of: `fact.capability`, or its observation type. */
function triggerName(observation: Readonly<{ observationType: string; fact: unknown }>): string {
  const fact = isRecord(observation.fact) ? observation.fact : {};
  return typeof fact.capability === "string" ? fact.capability : observation.observationType;
}

type Watch = Readonly<{ anyChange: boolean; inCondition: (value: unknown) => boolean; entering: (value: unknown) => string; leaving: string }>;

/**
 * What a `threshold` or `value` trigger watches for, with the owner's settings in force. A setting that does not fit the
 * trigger's kind, or is malformed (it is stored jsonb), is ignored.
 */
function watching(
  trigger: Extract<TriggerDeclaration, { kind: "threshold" | "value" }>,
  override: Readonly<Record<string, unknown>>,
): Watch {
  if (trigger.kind === "threshold") {
    const below = finite(override.below) ?? trigger.below;
    const above = finite(override.above) ?? trigger.above;
    const isBelow = (value: unknown) => below !== undefined && finite(value) !== undefined && (value as number) < below;
    const isAbove = (value: unknown) => above !== undefined && finite(value) !== undefined && (value as number) > above;
    return {
      anyChange: false,
      // A reading without a number is never in the condition, so it can be Leaving.
      inCondition: (value) => isBelow(value) || isAbove(value),
      entering: (value) => isBelow(value) ? `That is below ${below}.` : `That is above ${above}.`,
      leaving: below !== undefined && above !== undefined ? `That is back between ${below} and ${above}.`
        : below !== undefined ? `That is no longer below ${below}.` : `That is no longer above ${above}.`,
    };
  }
  const owners = strings(override.values);
  const watched = owners ?? trigger.watch ?? [];
  const set = new Set(watched.map(normalise));
  // The registry's words are true only of the registry's own values, not of values the owner chose.
  const registryWords = owners === undefined && trigger.summary !== undefined && trigger.cleared !== undefined;
  return {
    anyChange: set.size === 0,
    inCondition: (value) => set.has(normalise(value)),
    entering: (value) => registryWords ? trigger.summary! : `That is ${shown(value)}.`,
    leaving: registryWords ? trigger.cleared! : `That is no longer ${watched.map((each) => each.trim()).join(" or ")}.`,
  };
}

/** The readings a judgement remembers, ignoring any entry that is not well formed (it is stored jsonb). */
export function recentJudged(judgement: TriggerJudgement | null): readonly Readonly<{ id: string; fired: boolean }>[] {
  const recent: unknown = judgement?.recent;
  if (!Array.isArray(recent)) return [];
  return recent.filter((each): each is { id: string; fired: boolean } =>
    isRecord(each) && typeof each.id === "string" && typeof each.fired === "boolean");
}

/** A reading's value as compared: text, trimmed and lowercased, so "Alarm " and "alarm" are the same and `true` is "true". */
function normalise(value: unknown): string {
  if (value === undefined || value === null) return "";
  return (typeof value === "object" ? JSON.stringify(value) : String(value)).trim().toLowerCase();
}

/** A reading's value as the device said it, for a Card. */
function shown(value: unknown): string {
  if (value === undefined || value === null) return "";
  return (typeof value === "object" ? JSON.stringify(value) : String(value)).trim();
}

function finite(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** A non-empty list of strings, or undefined for anything else, which is treated as no setting. */
function strings(value: unknown): readonly string[] | undefined {
  return Array.isArray(value) && value.length > 0 && value.every((each) => typeof each === "string") ? value as string[] : undefined;
}

/** What the age of a reading needs: when it reached us, when the device said it reported it, and whether it is an Event. */
export type ReadingTime = Readonly<{ fact: unknown; at?: string; sourceTime?: string; event?: boolean }>;

/**
 * How long ago a Tuya device reported a reading, in plain words, and whether that makes it old. Only a reading from a
 * Tuya device (it carries `deviceTime`) has an age; a State is old past the limit, an Event never is, and a reading whose
 * own time the device did not give is aged from when it was read and is never called old.
 */
export function readingAge(reading: ReadingTime, now: number, limitMinutes = OLD_READING_MINUTES): Readonly<{ text: string; old: boolean }> | null {
  const fact = isRecord(reading.fact) ? reading.fact : {};
  if (fact.deviceTime !== "reported" && fact.deviceTime !== "unknown") return null;
  const when = Date.parse(fact.deviceTime === "reported" ? reading.sourceTime ?? reading.at ?? "" : reading.at ?? "");
  if (Number.isNaN(when)) return null;
  const minutes = Math.max(0, Math.floor((now - when) / 60_000));
  return { text: agoWords(when, now), old: reading.event !== true && fact.deviceTime === "reported" && minutes > limitMinutes };
}

/** How long ago a moment was, in plain words: "just now", "5 minutes ago", "3 hours ago", "2 days ago". */
export function agoWords(when: number, now: number): string {
  const minutes = Math.max(0, Math.floor((now - when) / 60_000));
  const count = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"} ago`;
  return minutes < 1 ? "just now" : minutes < 60 ? count(minutes, "minute")
    : minutes < 2880 ? count(Math.floor(minutes / 60), "hour") : count(Math.floor(minutes / 1440), "day");
}

/** Mates named in a message, matched as whole words regardless of case. */
export function mentionedMates(text: string, mates: readonly Readonly<{ id: string; name: string }>[]): string[] {
  return mates
    .filter((mate) => new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegExp(mate.name)}([^\\p{L}\\p{N}]|$)`, "iu").test(text))
    .map((mate) => mate.id);
}

// ── Turn inputs and outputs ─────────────────────────────────────────────────

export type ChannelLine = Readonly<{
  id: string; speaker: string; kind: "mate" | "member" | "director" | "card"; text: string; at: string;
  /** What the speaker says the picture shown with this line shows. Everyone in the Channel saw the picture; this note is never shown. */
  picture?: string;
  /** How the note is labeled: the speaker's interpretation, never a record of what the picture holds. */
  pictureLabel?: AccountLabel;
  /** A Mate knows its Body: the speaker said these words aloud to the people near its device, not only in the channel. */
  saidAloud?: true;
}>;

/** An ability of a Mate's device, and whether it actually works yet. */
export type ImageSenseFacing = "forward" | "rear" | "left" | "right" | "up" | "down";

export type Ability = Readonly<{
  what: string;
  working: boolean;
  /**
   * For its own actions: the id it proposes them by. For its own senses (A Mate learns its own Body), the id what it
   * learned names; a sense is never proposed.
   */
  id?: string;
  /** For a sense that takes pictures: which way it points relative to the Body's front, when its configuration says. */
  facing?: ImageSenseFacing;
  /** A sense that takes pictures (an Image_Sense). */
  takesPictures?: boolean;
  /** For an action the platform runs without anyone's approval: true. */
  noApproval?: boolean;
  /** For an action with a registry entry: its name (the Action_Label, with its settings' defaults filled in). */
  label?: string;
  /** For an action with a registry entry: the settings a proposal may carry. */
  settings?: Readonly<Record<string, ActionSettingEntry>>;
  /** For an action with a registry entry: what it gives back, and roughly how many seconds that takes. */
  returns?: ActionReturns;
  within?: number;
  /**
   * A Mate knows its Body. On the Mate's own Body only (never on another Mate's, Requirement 1.5), each ability is a
   * Capability_Brief: what it is for (its registry entry's purpose), how its senses reach it, how it uses it, and the
   * limits on it now, as plain sentences; an empty list when nothing limits it.
   */
  purpose?: string;
  reachesAs?: string;
  /** automatic: a sense that reaches the Mate by itself; propose: asked for with propose; yourself: used directly in a turn; owner_only: only the owner uses it. */
  use?: "yourself" | "propose" | "owner_only" | "automatic";
  limits?: readonly string[];
  /** An action that gives something back, which the Mate may use just to find something out for itself. */
  forItself?: boolean;
  /**
   * A Mate learns its own Body (Requirement 4.1): an action of its own it may explore for itself (Risk none or low, In
   * use, giving something back) and has learned nothing about yet.
   */
  unexplored?: boolean;
  /** The speaker: used through sayAloud, never proposed. */
  sayAloud?: boolean;
  /**
   * For a sense of its own Body: its latest reading and how old it is (an event, picture or something heard: only when
   * it last happened, while recent). Never the words heard or the picture itself. Absent when there is none or it is off.
   */
  latest?: string;
}>;

export type CrewMember = Readonly<{
  id: string;
  name: string;
  identitySummary: string;
  /** The device this Mate is, or null while its Body is not connected. */
  body: string | null;
  senses: readonly Ability[];
  actions: readonly Ability[];
  /** A Mate knows its Body: on its own Body only, the actions only the owner uses. */
  others?: readonly Ability[];
  /** One of its own actions, waiting for a person or running, if any. */
  underway?: string;
}>;

/** What a Mate has come to believe, want, and feel, and what it remembers. */
export type InnerLife = Readonly<{
  beliefs: readonly Readonly<{ summary: string; disposition: BeliefDisposition }>[];
  goals: readonly string[];
  /** How it feels about each of the others, by name. */
  feelings: readonly Readonly<{ about: string; summary: string }>[];
  /** The memories chosen for now, oldest first, each marked with where it came from. */
  memories: readonly string[];
  /** What it has learned about members who spoke in the turn's messages. */
  people?: readonly Readonly<{ name: string; learned: readonly string[] }>[];
}>;

/** What a Mate's turn or Thought is given of its inner life: each memory and belief says where it came from. */
export type TurnInnerLife = Omit<InnerLife, "beliefs" | "memories"> & Readonly<{
  beliefs: readonly Readonly<{ summary: string; disposition: BeliefDisposition; from: readonly Origin[] }>[];
  memories: readonly Readonly<{ id: string; text: string; from: readonly Origin[] }>[];
}>;

export type BeliefDisposition = "suspected" | "supported" | "disputed" | "rejected" | "unresolved";
export const BELIEF_DISPOSITIONS: readonly BeliefDisposition[] = ["suspected", "supported", "disputed", "rejected", "unresolved"];

/** One World fact as a Mate is given it: a State, since when, and what it was before (Merge the World's facts, Requirement 4). */
export type GivenFact = Readonly<{
  text: string;
  /** From 1 to 5, for this World. */
  importance: number;
  since: string;
  /** How many States came before it. */
  changes: number;
  /** When the first of them began; `since` when there is none. */
  first: string;
  /** The latest of them, newest first. */
  before: readonly Readonly<{ text: string; from: string; until: string }>[];
}>;

/** One World decision as a Mate is given it: agreed text, status, who agreed, and what it was before. */
export type GivenDecision = Readonly<{
  text: string;
  status: "open" | "standing";
  agreed_by: readonly string[];
  importance: number;
  since: string;
  changes: number;
  first: string;
  before: readonly Readonly<{ text: string; status: "open" | "standing"; from: string; until: string }>[];
}>;

export type MateTurnInput = Readonly<{
  /** The World, and the time there now in its own clock. */
  world: Readonly<{ name: string; description: string; now?: string }>;
  /** What kind of World this is and what it is for. */
  scenario: string;
  /** The running summary of the Channel so far, shared by everyone; empty before the first. */
  situation: string;
  /** What the cast has established about the World from evidence, shared by everyone: each State with its history. */
  facts: readonly GivenFact[];
  /** What the cast has agreed and what questions they have left open. */
  decisions: readonly GivenDecision[];
  mate: CrewMember & TurnInnerLife & Readonly<{
    traits: readonly string[];
    recurringConcerns: readonly string[];
    establishedFacts: readonly string[];
    /** How it talks. */
    voice?: string;
    /** How its kind of device makes sense of the world. */
    lens?: string;
    /** Everything else its owner wrote about it: history, how it sees things, running jokes. */
    background?: string;
    /** Examples of how it sounds; never repeated word for word. */
    sampleLines?: readonly string[];
    /** Its own device's latest reports, newest first: all it knows about its own state. */
    latestReports: readonly Readonly<{ at: string; summary: string; reported?: string }>[];
    /**
     * A Mate learns its own Body: its Body_Knowledge, what it learned by using its own Body and still holds, newest first
     * (at most 24): the capability's id, its own words, and how long ago it learned it. `id` is what `learned.replaces`
     * names. Given beside the Capability_Briefs, never inside them. Absent when it holds none.
     */
    bodyKnowledge?: readonly BodyKnowledgeEntry[];
    /** Present only for a Moving_Mate: its Body's movement limits, where it is, and its open Movement_Loop. */
    movement?: Readonly<{
      /** From Bounded Movement's reported status, in plain words and declared units. */
      limits: readonly string[];
      bodyState: "home" | "waiting_away" | "returning" | "stuck" | "unknown";
      /**
       * True on its turn after a Look_Again in its own open Movement_Loop: its answer must carry its next move or end the
       * loop, so the loop never idles out because the Mate only talked (2026-11-24: it stopped moving to avoid repeating
       * itself). The response format allows only the movement action then.
       */
      mustMove?: boolean;
      /**
       * The exact words, units and ranges its Body's steps take, from its movement policy and the owner's settings. The
       * response format offers only these, so a move is never refused for a word or a unit. Absent when unknown.
       */
      steps?: StepRules;
      loop: Readonly<{
        used: number;
        budget: number;
        /** Each completed sequence's measured result, oldest first, in plain words. */
        moves: readonly string[];
      }> | null;
    }>;
  }>;
  crew: readonly CrewMember[];
  /** The latest lines, after the situation. */
  recent: readonly ChannelLine[];
  /** Why this Mate is speaking now. */
  wake: "trigger" | "mention" | "member" | "heartbeat" | "director";
  /** A private pointer from the Director at something real, if any. */
  request?: string;
  /** Another Mate who addressed this one, when that is why it is speaking. */
  addressedBy?: string;
  /** The World is live and inside its operating hours: its tested actions run without anyone approving them. */
  actsOnItsOwn: boolean;
  /**
   * A picture someone showed the Channel with the line this Mate is answering: `by` is who showed it. The picture
   * itself follows the data, as a sensed picture does. Never one this Mate's own device sensed.
   */
  shown?: Readonly<{ by: string; image?: Uint8Array }>;
  /** One of its own actions still waiting for a person or running, if any. */
  myAction?: string;
  /** Its last proposal, if it didn't go ahead, and the reason. */
  myRefusal?: string;
  /** For a member's line: readings only this Mate's own device reported since that member's previous line, which they have not been told. */
  unreported?: readonly OwnReading[];
  /** What this Mate's own device just sensed, if that is why it woke. */
  sensed?: Readonly<{ id: string; source: string; at: string; summary: string; reported?: string; image?: Uint8Array }>;
  /**
   * Camera detections with clips: short clips its own device recorded lately, newest first, each by its media id with
   * the detection it belongs to (`of`). The Mate never sees one; it may show one in the Channel (`clip`).
   */
  clips?: readonly OwnClip[];
  /** Its own Thought about what it is answering, when it chose to speak. The line is written from it. */
  thought?: MateThought;
}>;

/** One Body_Fact as a Mate is given it. */
export type BodyKnowledgeEntry = Readonly<{ id: string; capability: string; fact: string; ago: string }>;

/** A Mate learns its own Body: one thing a Mate learned about its own Body in a turn, as it records it. */
export type LearnedFact = Readonly<{
  /** The id of one of its own actions. */
  capability: string;
  /** In its own words, 1 to 300 characters. */
  fact: string;
  /** Ids of Observations from its own Body it was given this turn that showed it: at least one. */
  cites: readonly string[];
  /** The id of one of its Body_Facts about the same capability that this one corrects. */
  replaces?: string;
}>;

/**
 * A Mate learns its own Body (Requirement 5.1): a Saved_View a Mate names, from a still of its own Body that says where
 * it pointed.
 */
export type SavedViewRequest = Readonly<{
  /** Its name, as the Mate gave it; the database refuses one that is not 1 to 40 characters, and tells the Mate why. */
  name: string;
  /** The id of the still it names: an Observation of its own Body it was given that carries a position. */
  picture: string;
}>;

/** The most Body_Facts a Mate records in one turn (Requirement 3.1). */
export const LEARNED_PER_TURN = 2;
/** The most characters of one Body_Fact. */
export const BODY_FACT_CHARACTERS = 300;
/** The most Observations one Body_Fact cites. */
const BODY_FACT_CITES = 8;

/**
 * Something a Mate perceives: a reading from its own Body, a Channel line, or the result of its own action.
 * `source` is its own device for a reading or a result, and the speaker for a line.
 */
export type Perception = Readonly<{
  id: string;
  kind: "sensed" | "told" | "result";
  at: string;
  source: string;
  summary: string;
  /** What the device itself sent for this reading, as it sent it, apart from its summary: its own labels, values and codes. Absent when it sent only a summary. */
  reported?: string;
  /** Only for a reading from its own Body that is a picture, or a picture a member or another Mate showed in the Channel. */
  image?: Uint8Array;
  /**
   * Who showed the Channel the picture given with this line: the member or Mate that said it, under the name they spoke
   * as. Present only with such a picture; never with one this Mate's own device sensed.
   */
  shownBy?: string;
}>;

/** A reading from a Mate's own Body, as that Mate is given it to say what it alone perceived. */
export type OwnReading = Readonly<{ id: string; source: string; at: string; summary: string; reported?: string }>;

/** A clip a Mate's own device recorded: its media id, the detection Observation it belongs to, when, and what was detected. */
export type OwnClip = Readonly<{ id: string; of: string; at: string; summary: string }>;

/** What one Mate is given to think about one Perception. */
export type ThoughtInput = Readonly<{
  world: Readonly<{ name: string; description: string; now?: string }>;
  scenario: string;
  situation: string;
  facts: readonly GivenFact[];
  decisions: readonly GivenDecision[];
  /** The Mate as a turn gives it: each memory carries the id a Thought may cite. */
  mate: MateTurnInput["mate"];
  crew: readonly CrewMember[];
  /** The latest lines, after the situation. */
  recent: readonly ChannelLine[];
  perception: Perception;
  /** What this Mate said most recently, or null if it has said nothing yet. */
  lastSaid: string | null;
  /** True when a member's line named this Mate. It may still stay silent. */
  spokenTo?: boolean;
  /**
   * For a member's line: the readings only this Mate's own Body reported since that member's previous line, which
   * the member has not been told, oldest first. Nothing says whether the line asks for them; the Mate decides.
   */
  unreported?: readonly OwnReading[];
  /** Camera detections with clips: its own device's recent clips, which its line may show (never their frames). */
  clips?: readonly OwnClip[];
}>;

/** A Mate's short private reaction to one Perception, kept whether or not it speaks. */
export type MateThought = Readonly<{
  /** The step the Mate picked for its Urge, judged only from what it holds. */
  urgeStep: UrgeStep;
  /** The step's fixed number, from 0 to 1, before its Talkativeness scales it. */
  urge: number;
  /** How much the Perception matters to it, from 1 to 5. */
  importance: Importance;
  /** Why it wants to speak or stay quiet, in its own voice. */
  reason: string;
  /** What it thinks, in its own voice. */
  text: string;
  /** The ids of the Perceptions, lines, and memories it rests on, among those it was given. */
  cites: readonly string[];
  /**
   * A Mate learns its own Body: what it learned about its own Body from this Perception, at most two, kept whether or
   * not it speaks. Absent when nothing.
   */
  learned?: readonly LearnedFact[];
  /** A Mate learns its own Body: a view it names from a still of its own Body, kept whether or not it speaks. */
  saveView?: SavedViewRequest;
}>;

/** The four steps a Mate picks its Urge from, least to most. */
export const URGE_STEPS = ["nothing", "small", "new", "new_and_matters_now"] as const;
export type UrgeStep = (typeof URGE_STEPS)[number];

/** The number each Urge_Step stands for. Platform values: the Mate never sees them. */
export const URGE_STEP_VALUES: Readonly<Record<UrgeStep, number>> = { nothing: 0.1, small: 0.4, new: 0.7, new_and_matters_now: 0.9 };

/** The scaled Urge at or above which a Mate speaks. One platform value. */
export const SPEAK_THRESHOLD = 0.6;

/** The words a worker log line carries when a chosen speaker's turn came back with no line, so a scene can count them. */
export const SILENT_SPEAKER_MARK = "was chosen to speak and said nothing";
/** The most Mate lines one Moment may hold. */
export const MOMENT_CAP = 6;

/**
 * A Mate's Urge scaled by its Talkativeness, to the three decimals it is stored with. Talkativeness scales only unprompted
 * speech: when the Perception is addressed to this Mate (a member's Channel_Message, a Director's request to it, or what
 * a person near its Body said to it), the Urge is used unscaled, so a quiet Mate still answers. Another Mate's line that
 * names it is not addressed (A Mate knows its Body, Requirement 6.1).
 */
export function scaleUrge(urge: number, talkativeness: number, addressed = false): number {
  return Math.round(urge * (addressed ? 1 : talkativeness) * 1000) / 1000;
}

/**
 * Who speaks for one Perception: the Mate with the highest scaled Urge, if it reaches the Speak_Threshold. Mates with the
 * same scaled Urge are ordered by the importance of their Thought (higher first), then by who has spoken fewest lines in
 * this Moment (`spoken`, by Mate id; absent means none), and only then by Mate id. Nothing else chooses a speaker.
 */
export function chooseSpeaker(
  thoughts: readonly Readonly<{ mateId: string; scaledUrge: number; importance?: number }>[],
  spoken: ReadonlyMap<string, number> = new Map(),
): string | null {
  const ranked = thoughts.filter((thought) => thought.scaledUrge >= SPEAK_THRESHOLD)
    .sort((a, b) => b.scaledUrge - a.scaledUrge || (b.importance ?? 0) - (a.importance ?? 0)
      || (spoken.get(a.mateId) ?? 0) - (spoken.get(b.mateId) ?? 0) || (a.mateId < b.mateId ? -1 : a.mateId > b.mateId ? 1 : 0));
  return ranked[0]?.mateId ?? null;
}

export type MateTurn = Readonly<{
  /** What the Mate says, or null when it says nothing. */
  say: string | null;
  /**
   * A Mate knows its Body: its own words said aloud through its Body's speaker, for the people near it (Say_Aloud), or
   * null. Kept only when it has a speaker that nothing limits now. Absent means null.
   */
  sayAloud?: string | null;
  /** Set when it chose to say something aloud that its speaker's limits rule out: why it was not said, to tell it next turn. */
  sayAloudRefused?: string;
  /** Mates it addresses by id; everyone hears regardless. */
  addressMateIds: readonly string[];
  /** Whether it shows the Channel the picture it just sensed. */
  showImage: boolean;
  /** With a shown picture: what it plainly shows to this Mate, kept for the others as its interpretation and never shown in the Channel. */
  picture: string | null;
  /** Camera detections with clips: the media id of one of its own clips it shows the Channel with its line. Absent when none. */
  clip?: string;
  /** Set when `say` is null: how the model ended and the start of what it returned, for the log. */
  silence?: Readonly<{ stopReason: string | null; answer: string }>;
  /** One of its own body's actions it asks to do; it runs once a person approves, or on its own in a live World. */
  propose: Readonly<{
    action: string;
    /** For any action but bounded movement: the values for its registry settings. The database checks them. */
    settings?: Readonly<Record<string, string | number>>;
    /** Only for bounded movement: how long, in seconds (10 to 120). */
    seconds?: number;
    /** Only for bounded movement: the untrusted ordered sequence, validated again before anything is stored. */
    sequence?: unknown;
    /** Only for bounded movement: ids of Observations or Channel_Messages the Mate was given this turn. */
    grounds?: readonly string[];
    /** Only for bounded movement: what it expects or hopes to see afterward. */
    intendedResult?: string;
    /** Only for bounded movement: true to end the open Movement_Loop instead of moving. */
    endLoop?: boolean;
    /** A Mate knows its Body: used only to find something out for itself; its result reaches only this Mate (For_Itself). */
    forItself?: boolean;
  }> | null;
  /** A Mate learns its own Body: what it learned about its own Body this turn, at most two. Absent when nothing. */
  learned?: readonly LearnedFact[];
  /** A Mate learns its own Body: a view it names this turn from a still of its own Body. Absent when none. */
  saveView?: SavedViewRequest;
  /** A Mate searches with its Body: starts a Search using this action toward this goal. Absent when not searching. */
  search?: Readonly<{
    goal: string;
    action: string;
    first: readonly Readonly<Record<string, unknown>>[];
  }>;
}>;

export type DirectorInput = Readonly<{
  /** The World, and the time there now in its own clock. */
  world: Readonly<{ name: string; description: string; now?: string }>;
  scenario: string;
  /** The running summary of the Channel so far; empty before the first. */
  situation: string;
  crew: readonly CrewMember[];
  recent: readonly ChannelLine[];
  /** Mates the last speaker addressed by name; usually the natural next speaker. */
  addressed?: readonly string[];
  /** The World is live and inside its operating hours: Mates' tested actions run without anyone approving them. */
  actsOnItsOwn: boolean;
  /** How many turns the current exchange has had. */
  turnsSoFar?: number;
  /** A member's message is what this choice answers; without it, a move or look is asked only in a Live World inside its hours. */
  memberAsked?: boolean;
  /** Latest readings from Shared Tools, for the Heartbeat's review. */
  readings?: readonly Readonly<{ source: string; summary: string; at: string; id?: string }>[];
}>;

export type DirectorChoice = Readonly<{
  /** Who speaks next, or null for nobody. */
  mateId: string | null;
  /** A few words pointing that Mate at something real, shown in the Channel, or null. */
  request: string | null;
  /** A move or a look it asks a capable Mate for, with what prompted it and the question being answered. */
  ask?: Readonly<{ kind: "move" | "look"; grounds: readonly string[]; question: string }> | null;
}>;

export type SummaryInput = Readonly<{
  /** The World, and the time there now in its own clock. */
  world: Readonly<{ name: string; description: string; now?: string }>;
  scenario: string;
  crew: readonly string[];
  /** The summary so far; empty before the first. */
  previous: string;
  /** Lines said since, oldest first. */
  lines: readonly ChannelLine[];
}>;

export type ReflectionInput = Readonly<{
  /** The World, and the time there now in its own clock. */
  world: Readonly<{ name: string; description: string; now?: string }>;
  scenario: string;
  situation: string;
  mate: Readonly<{
    name: string;
    identitySummary: string;
    /** Its own device, or null if it has none. */
    body: string | null;
    traits: readonly string[];
    voice?: string;
    lens?: string;
    background?: string;
  }> & Omit<InnerLife, "beliefs"> & Readonly<{
    /** Its active beliefs, by id, so a reflection can update one in place. */
    beliefs: readonly Readonly<{ id: string; summary: string; disposition: BeliefDisposition }>[];
  }>;
  /** The others it might feel something about. */
  others: readonly string[];
  /**
   * What this Mate privately thought about each Perception in the exchange, whether or not it spoke, oldest first, with
   * how much each mattered to it (1 to 5). A Thought is not evidence: it is never cited as a Source.
   */
  thoughts?: readonly Readonly<{ text: string; importance: number; spoke: boolean }>[];
  /** The exchange just past, oldest first. */
  lines: readonly ChannelLine[];
  /**
   * What the Exchange holds that a memory may cite: the lines (with who spoke) and the Observations its lines cited,
   * each Observation marked `own` when it came from this Mate's own Body. `readings` say what each Observation showed.
   */
  exchange: ExchangeRecords & Readonly<{
    readings: readonly Readonly<{ id: string; at: string; summary: string; own: boolean }>[];
    /** The members who spoke in the Exchange, by the id a Person_Record is kept under. */
    members: readonly Readonly<{ memberUserId: string; name: string }>[];
  }>;
  /** Memories it already holds that this Exchange might repeat, by id. */
  held: readonly Readonly<{ id: string; account: string }>[];
}>;

export type ConsolidationInput = Readonly<{
  world: Readonly<{ name: string; description: string; now?: string }>;
  mate: Readonly<{ name: string; identitySummary: string; traits: readonly string[]; voice?: string; lens?: string; background?: string }>;
  /** Its active Memories, oldest first, and the ids of those Consolidation has not yet seen. */
  memories: readonly ConsolidationMemory[];
  unconsolidated: readonly string[];
  beliefs: readonly ConsolidationBelief[];
}>;

export type EstablishInput = Readonly<{
  world: Readonly<{ name: string; description: string; now?: string }>;
  scenario: string;
  /** The exchange just past, oldest first. */
  lines: readonly ChannelLine[];
  /** What the Exchange holds that a fact may cite: its lines (and who spoke) and the readings its lines cited. */
  exchange: ExchangeRecords & Readonly<{ readings: readonly Readonly<{ id: string; at: string; summary: string }>[] }>;
  /** The facts the World already holds, by id. */
  facts: readonly Readonly<{ id: string; statement: string }>[];
}>;

/** What an exchange established for the whole World, and any held fact it contradicted. */
export type Established = Readonly<{
  /** `replaces` is the id of the held fact whose State this one changed, or the empty string; `importance` is from 1 to 5. */
  add: readonly Readonly<{ statement: string; replaces: string; importance: number; sources: readonly SourceClaim[] }>[];
  retire: readonly Readonly<{ id: string; reason: string; sources: readonly SourceClaim[] }>[];
}>;

/** The input to a decide step: the exchange and the decisions the World already holds. */
export type DecideInput = Readonly<{
  worldDescription: string;
  worldScenario: string;
  /** The exchange just past, oldest first. */
  lines: readonly ChannelLine[];
  /** What the Exchange holds that a decision may cite: its lines (and who spoke) and the readings its lines cited. */
  exchange: ExchangeRecords & Readonly<{ readings: readonly Readonly<{ id: string; at: string; summary: string }>[] }>;
  decisions: readonly Readonly<{ id: string; statement: string; status: "open" | "standing"; agreedBy: readonly string[] }>[];
}>;

/** One decision the model adds: an agreement or an open question. `supersedes` is the empty string when none. */
export type DecisionAdd = Readonly<{
  statement: string;
  status: "open" | "standing";
  agreedBy: readonly string[];
  supersedes: string;
  importance: number;
  sources: readonly SourceClaim[];
}>;

/** What an exchange decided: decisions to add (some may supersede held ones) and decisions to withdraw. */
export type Decided = Readonly<{
  add: readonly DecisionAdd[];
  withdraw: readonly Readonly<{ id: string; reason: string }>[];
}>;

/** What a Mate decided to keep of an Exchange; keep is null when nothing new happened for it. */
export type MemoryDecision = Readonly<{
  /** Why, in its own voice. Always present. */
  reason: string;
  /** The id of a held Memory this one repeats, if any. */
  sameAs: string | null;
  keep: Readonly<{
    account: string;
    take: string;
    importance: Importance;
    about: readonly string[];
    sources: readonly SourceClaim[];
  }> | null;
  /** What it learned about members who spoke in the Exchange. */
  people: readonly PersonClaim[];
}>;

/** A Mate's inner life after an exchange, and its Memory_Decision. A belief may say what it rests on. */
export type Reflection = Readonly<{
  /** Beliefs it adds, or updates when `id` names a held one. Beliefs it does not list stay as they are. */
  beliefs: readonly Readonly<{ id?: string; summary: string; disposition: BeliefDisposition; sources?: readonly SourceClaim[] }>[];
  goals: readonly string[];
  feelings: InnerLife["feelings"];
  decision: MemoryDecision;
}>;

export interface ChannelModel {
  /** One Mate's Thought about one Perception, or null when it gave nothing usable. It never speaks. */
  think(input: ThoughtInput): Promise<MateThought | null>;
  /** One Mate's line in the Channel, written from its Thought. */
  speak(input: MateTurnInput): Promise<MateTurn>;
  /** After a message: who speaks next, if anyone. */
  next(input: DirectorInput): Promise<DirectorChoice>;
  /** On a Heartbeat: does anything need doing under the Scenario? */
  heartbeat(input: DirectorInput): Promise<DirectorChoice>;
  /** Folds new lines into the World's running summary. */
  summarize(input: SummaryInput): Promise<string>;
  /** What an exchange meant to one Mate: its beliefs, goals, feelings, and maybe a memory. */
  reflect(input: ReflectionInput): Promise<Reflection>;
  /** What an exchange established about the World itself, from evidence. */
  establish(input: EstablishInput): Promise<Established>;
  /** What an exchange decided: agreements, open questions, and withdrawn decisions. */
  decide(input: DecideInput): Promise<Decided>;
  /** What a Mate's repeated Memories amount to: Beliefs, merges, and Beliefs later evidence contradicts. */
  consolidate(input: ConsolidationInput): Promise<Consolidation>;
  /** A Mate searches with its Body: what the model makes of one step's results, and what to do next. */
  searchStep(input: SearchStepInput): Promise<SearchStepResult>;
}

/** Hears what a validator dropped or clamped from a model's output, as a short description. */
export type RescueNote = (what: string) => void;
const unheard: RescueNote = () => {};

/** Keeps model output within what the Mate may do. */
export function validateMateTurn(raw: unknown, input: MateTurnInput, rescued: RescueNote = unheard): MateTurn {
  if (!isRecord(raw)) rescued("the turn was not an object");
  const value = isRecord(raw) ? raw : {};
  const said = typeof value.say === "string" ? value.say.trim() : "";
  if (said.length > 1_200) rescued("say clamped to 1200 characters");
  const say = said.length > 0 ? said.slice(0, 1_200) : null;
  const crewIds = new Set(input.crew.map((member) => member.id));
  const named = Array.isArray(value.addressMateIds) ? value.addressMateIds : [];
  const addressMateIds = [...new Set(named.filter((id): id is string => typeof id === "string" && crewIds.has(id) && id !== input.mate.id))];
  const strays = named.filter((id) => !(typeof id === "string" && crewIds.has(id) && id !== input.mate.id));
  if (strays.length > 0) rescued(`addressed ${strays.length} who ${strays.length === 1 ? "is" : "are"} not another crew member`);
  // A Mate knows its Body: words said aloud only through its own speaker, and only while nothing limits it.
  const spoken = typeof value.sayAloud === "string" ? value.sayAloud.trim() : "";
  const speaker = input.mate.actions.find((action) => action.sayAloud === true);
  let sayAloud: string | null = null;
  let sayAloudRefused: string | undefined;
  if (spoken !== "" && speaker === undefined) rescued("said something aloud without a speaker");
  else if (spoken !== "" && (speaker!.limits ?? []).length > 0) {
    sayAloudRefused = (speaker!.limits ?? []).join(" ");
    rescued("said something aloud that its speaker's limits rule out");
  } else if (spoken !== "") {
    if (spoken.length > MAX_SPOKEN_CHARACTERS) rescued(`sayAloud clamped to ${MAX_SPOKEN_CHARACTERS} characters`);
    sayAloud = spoken.slice(0, MAX_SPOKEN_CHARACTERS);
  }
  // Only its own actions, and only with something said about it, unless it uses one for itself that needs nobody.
  const proposal = isRecord(value.propose) ? value.propose : {};
  const asked = typeof proposal.action === "string" && proposal.action !== "" ? proposal.action : null;
  const ownActions = new Set(input.mate.actions.map((action) => action.id).filter((id): id is string => typeof id === "string"));
  const askedAbility = asked === null ? undefined : input.mate.actions.find((action) => action.id === asked);
  if (proposal.forItself === true && asked !== null && askedAbility !== undefined && askedAbility.forItself !== true) {
    rescued(`used ${asked} for itself, which gives nothing back`);
  }
  // Never an action that moves the Body: people see movement in the Channel.
  const forItself = proposal.forItself === true && askedAbility?.forItself === true && asked !== BOUNDED_MOVEMENT_CAPABILITY;
  // A use for itself that a person must approve needs a line to be approved under, like any proposal.
  const quietly = forItself && !(askedAbility?.limits ?? []).includes(LIMITS.approval);
  // A proposal goes with the Channel line, else with the words said aloud (both are posted), else only a quiet use for itself.
  const allowed = (say !== null || sayAloud !== null || quietly) && asked !== null && ownActions.has(asked);
  if (asked !== null && !ownActions.has(asked)) rescued(`proposed ${asked}, which is not one of its own actions`);
  else if (asked !== null && say === null && sayAloud === null && !quietly) rescued("proposed an action without saying anything");
  const moving = allowed && asked === BOUNDED_MOVEMENT_CAPABILITY;
  const movement = moving ? movementProposal(proposal, input, rescued) : null;
  // Bounded movement keeps its own duration; every other action carries settings, which the database checks.
  const seconds = typeof proposal.seconds === "number" && Number.isFinite(proposal.seconds) ? proposal.seconds : 30;
  if (moving && Math.round(Math.min(120, Math.max(10, seconds))) !== Math.round(seconds)) rescued(`proposal seconds ${seconds} clamped to 10–120`);
  const proposed = !allowed || (moving && movement === null)
    ? null
    : moving
      ? { action: asked, seconds: Math.round(Math.min(120, Math.max(10, seconds))), ...movement }
      : { action: asked, settings: proposedSettings(proposal.settings, askedAbility?.settings, rescued), ...(forItself ? { forItself: true } : {}) };
  if (value.showImage === true && say !== null && input.sensed?.image === undefined) rescued("showed a picture it had not sensed");
  const showImage = say !== null && value.showImage === true && input.sensed?.image !== undefined;
  // A clip goes with a line, and only one of its own that it was offered.
  const askedClip = typeof value.clip === "string" && value.clip.trim() !== "" ? value.clip.trim() : null;
  const clip = askedClip !== null && say !== null && (input.clips ?? []).some((offered) => offered.id === askedClip) ? askedClip : null;
  if (askedClip !== null && clip === null) rescued(say === null ? "showed a clip without saying anything" : "showed a clip it was not offered");
  const learned = learnedFacts(value.learned, learnable(input.mate), citableIds(input), input.mate.bodyKnowledge ?? [], rescued);
  const saveView = namesViews(input.mate) ? savedView(value.saveView, viewableIds(input), rescued) : rejectedView(value.saveView, rescued);
  // A Mate searches with its Body: starts a Search using a forItself-eligible action it owns.
  const searchRaw = isRecord(value.search) ? value.search : null;
  const searchAction = searchRaw !== null && typeof searchRaw.action === "string" ? searchRaw.action : null;
  const searchAbility = searchAction !== null ? input.mate.actions.find((a) => a.id === searchAction) : undefined;
  const searchGoal = searchRaw !== null && typeof searchRaw.goal === "string" ? searchRaw.goal.trim() : "";
  const searchFirst = searchRaw !== null && Array.isArray(searchRaw.first) ? searchRaw.first : null;
  const canSearch = searchAction !== null && ownActions.has(searchAction) && searchAbility !== undefined && searchable(searchAbility)
    && searchGoal.length >= 1 && searchGoal.length <= 200 && searchFirst !== null && searchFirst.length >= 1 && searchFirst.length <= 6;
  // A look proposed with the same action as a Search is the Search's first look: the Search goes ahead instead.
  const searchWins = canSearch && proposed !== null && proposed.action === searchAction;
  if (searchWins) rescued(`proposed ${searchAction} and searched with it too, so only the Search goes ahead`);
  const propose = searchWins ? null : proposed;
  if (canSearch && propose !== null) rescued(`search was dropped because it also proposed ${propose.action}`);
  const search = canSearch && propose === null
    ? { goal: searchGoal.slice(0, 200), action: searchAction!, first: searchFirst!.map((s) => proposedSettings(s, searchAbility?.settings, rescued)) }
    : undefined;
  if (searchRaw !== null && !canSearch) rescued("search was given but could not be started (wrong action, bad goal, or bad first)");
  return {
    say,
    ...(sayAloud === null ? {} : { sayAloud }),
    ...(sayAloudRefused === undefined ? {} : { sayAloudRefused }),
    addressMateIds: say === null ? [] : addressMateIds,
    showImage,
    picture: showImage && typeof value.picture === "string" && value.picture.trim() ? value.picture.trim().slice(0, 400) : null,
    ...(clip === null ? {} : { clip }),
    propose,
    ...(learned.length === 0 ? {} : { learned }),
    ...(saveView === null ? {} : { saveView }),
    ...(search !== undefined ? { search } : {}),
  };
}

/** The Observation ids a Mate's turn may cite for what it learned: what its own Body just sensed and its unreported readings. */
function citableIds(input: MateTurnInput): Set<string> {
  return new Set([...(input.sensed ? [input.sensed.id] : []), ...(input.unreported ?? []).map((reading) => reading.id)]);
}

/**
 * The Observation ids a Thought may cite for what it learned: the Perception only when it is a reading its own Body
 * sensed (never a line, a card, a result or a pointer), and its unreported readings.
 */
function thoughtCitableIds(input: ThoughtInput): Set<string> {
  return new Set([...(input.perception.kind === "sensed" ? [input.perception.id] : []), ...(input.unreported ?? []).map((reading) => reading.id)]);
}

/**
 * The ids of what a Mate may learn about: its own actions and its own senses (A Mate learns its own Body, task 3.5). A
 * caller that gives neither list gets none.
 */
function learnable(mate: Readonly<{ senses?: readonly Ability[]; actions?: readonly Ability[] }>): string[] {
  return [...new Set([...(mate.actions ?? []), ...(mate.senses ?? [])].map((ability) => ability.id).filter((id): id is string => typeof id === "string"))];
}

/**
 * Keeps what a Mate learned only about one of its own actions or senses, citing Observations of its own Body it was
 * given this turn, at most two. Words over 300 characters are kept whole, so the database refuses them and the Mate is
 * told, rather than cut where the Mate did not mean. A `replaces` that is not one of its facts about the same capability
 * is dropped and the fact kept. The database checks each again.
 */
function learnedFacts(raw: unknown, learnableIds: readonly string[], citable: ReadonlySet<string>, held: readonly BodyKnowledgeEntry[], rescued: RescueNote): LearnedFact[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) { rescued("learned was not a list, so nothing was learned"); return []; }
  if (raw.length > LEARNED_PER_TURN) rescued(`learned ${raw.length} things, so only the first ${LEARNED_PER_TURN} were kept`);
  const own = new Set(learnableIds);
  const kept: LearnedFact[] = [];
  for (const item of raw.slice(0, LEARNED_PER_TURN)) {
    if (!isRecord(item)) { rescued("a learned fact was not an object, so it was dropped"); continue; }
    const capability = typeof item.capability === "string" ? item.capability : "";
    if (!own.has(capability)) { rescued(`learned about ${capability || "nothing"}, which is not one of its own actions or senses, so it was dropped`); continue; }
    const words = typeof item.fact === "string" ? item.fact.trim() : "";
    if (words === "") { rescued("a learned fact said nothing, so it was dropped"); continue; }
    // Too long is kept whole, not cut: the database refuses it and the Mate is told why, so it says it again shorter.
    if (words.length > BODY_FACT_CHARACTERS) rescued(`a learned fact was over ${BODY_FACT_CHARACTERS} characters, so it will be refused and the Mate told`);
    const named = Array.isArray(item.cites) ? item.cites.filter((id): id is string => typeof id === "string") : [];
    const cites = [...new Set(named.filter((id) => citable.has(id)))].slice(0, BODY_FACT_CITES);
    if (cites.length < new Set(named).size) rescued("a learned fact cited something it was not given from its own Body");
    if (cites.length === 0) { rescued("a learned fact cited nothing from its own Body, so it was dropped"); continue; }
    const replacing = typeof item.replaces === "string" && item.replaces !== "" ? item.replaces : null;
    const replaces = replacing !== null && held.some((fact) => fact.id === replacing && fact.capability === capability) ? replacing : null;
    if (replacing !== null && replaces === null) rescued("a learned fact replaced one it does not hold about that action, so it replaces nothing");
    kept.push({ capability, fact: words, cites, ...(replaces === null ? {} : { replaces }) });
  }
  return kept;
}

/**
 * Whether a reading's own output says where its camera pointed: a `position` with a pan and a tilt from -1 to 1, the
 * check the database makes before a still becomes a view. An output cut short, or one that cannot be read, does not.
 */
function carriesPosition(reported: string | undefined): boolean {
  if (reported === undefined) return false;
  try {
    const parsed: unknown = JSON.parse(reported);
    const position = isRecord(parsed) ? parsed.position : undefined;
    return isRecord(position) && [position.pan, position.tilt].every((value) => typeof value === "number" && value >= -1 && value <= 1);
  } catch {
    return false;
  }
}

/** Whether a Mate's own Body has an action that looks at a view (a setting of type view), so it may name views. */
function namesViews(mate: Readonly<{ actions?: readonly Ability[] }>): boolean {
  return (mate.actions ?? []).some((action) => Object.values(action.settings ?? {}).some((setting) => setting.type === "view"));
}

/** The stills a Mate's turn may name a view from: what its own Body just sensed and its unreported readings, with a position. */
function viewableIds(input: MateTurnInput): Set<string> {
  return new Set([...(input.sensed ? [input.sensed] : []), ...(input.unreported ?? [])]
    .filter((reading) => carriesPosition(reading.reported)).map((reading) => reading.id));
}

/** The stills a Thought may name a view from: the Perception when its own Body sensed it, and its unreported readings, with a position. */
function thoughtViewableIds(input: ThoughtInput): Set<string> {
  return new Set([...(input.perception.kind === "sensed" ? [input.perception] : []), ...(input.unreported ?? [])]
    .filter((reading) => carriesPosition(reading.reported)).map((reading) => reading.id));
}

/**
 * Keeps a view a Mate names only from a still of its own Body it was given that says where it pointed. Its name is
 * kept as given, trimmed: one that is too long is refused by the database, which tells the Mate why (Requirement 5.3).
 */
function savedView(raw: unknown, viewable: ReadonlySet<string>, rescued: RescueNote): SavedViewRequest | null {
  if (raw === undefined || raw === null) return null;
  if (!isRecord(raw)) { rescued("saveView was not an object, so no view was named"); return null; }
  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  const picture = typeof raw.picture === "string" ? raw.picture : "";
  if (name === "" && picture === "") return null;
  if (name === "") { rescued("saveView gave no name, so no view was named"); return null; }
  if (!viewable.has(picture)) { rescued("saveView named a picture it was not given from its own Body with a position, so no view was named"); return null; }
  return { name, picture };
}

/** A view named by a Mate whose Body has no action that looks at one is dropped. */
function rejectedView(raw: unknown, rescued: RescueNote): null {
  if (isRecord(raw) && (typeof raw.name === "string" && raw.name.trim() !== "")) rescued("saveView named a view, but its Body has no action that looks at one");
  return null;
}

/**
 * The start of a silent turn's raw answer, as the worker may log it. Words meant to be said aloud are never logged (they
 * may answer what a person said to the Mate's Body): a `sayAloud` in the answer is replaced by its length, and an answer
 * that mentions it but cannot be read is given only as its length.
 */
export function loggableAnswer(text: string): string {
  if (!/sayAloud/u.test(text)) return text.slice(0, 400);
  try {
    const parsed: unknown = JSON.parse(text);
    if (isRecord(parsed)) {
      const spoken = parsed.sayAloud;
      const masked = typeof spoken === "string" ? { ...parsed, sayAloud: `(${spoken.length} characters, not logged)` } : parsed;
      const shown = JSON.stringify(masked);
      if (shown.length <= 400) return shown;
    }
  } catch {
    // Unreadable: only its length.
  }
  return `(an answer of ${text.length} characters, not logged)`;
}

/** A turn that says nothing in the channel, nothing aloud, and asks for nothing. */
export function isSilent(turn: MateTurn): boolean {
  return turn.say === null && (turn.sayAloud ?? null) === null && turn.propose === null;
}

/** The most settings a proposal may carry. */
const MAX_PROPOSED_SETTINGS = 8;

/**
 * The settings a Mate gave, as { name, value } pairs (a fixed shape for the model's output schema) or as an object.
 * The first value for a name stays. A value for a setting of type number that is a number written as text becomes
 * that number; nothing else is checked here, because the database is the one place that checks a setting.
 */
/**
 * A Search varies its action's settings from use to use, so it is offered only for an action used for itself that has
 * settings to vary: one with none would give back the same thing every time. A Body that moves to look searches with
 * its movement loop instead, which a use for itself never is.
 */
function searchable(action: Ability): boolean {
  return action.forItself === true && Object.keys(action.settings ?? {}).length > 0;
}

/** A value written as digits becomes a number, for settings checked without the action's own list of settings. */
function numbersAsNumbers(settings: Record<string, string | number>): Record<string, string | number> {
  return Object.fromEntries(Object.entries(settings).map(([name, value]) =>
    [name, typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value)) ? Number(value) : value]));
}

function proposedSettings(raw: unknown, declared: Readonly<Record<string, ActionSettingEntry>> | undefined, rescued: RescueNote): Record<string, string | number> {
  const pairs: [unknown, unknown][] = Array.isArray(raw)
    ? raw.filter(isRecord).map((pair) => [pair.name, pair.value])
    : isRecord(raw) ? Object.entries(raw) : [];
  if (pairs.length > MAX_PROPOSED_SETTINGS) rescued(`proposed ${pairs.length} settings, so only the first ${MAX_PROPOSED_SETTINGS} were kept`);
  const settings: Record<string, string | number> = {};
  for (const [name, given] of pairs.slice(0, MAX_PROPOSED_SETTINGS)) {
    if (typeof name !== "string" || name === "" || Object.hasOwn(settings, name)) continue;
    if (typeof given === "number" && Number.isFinite(given)) settings[name] = given;
    else if (typeof given === "string") {
      const asNumber = declared?.[name]?.type === "number" && given.trim() !== "" ? Number(given) : Number.NaN;
      settings[name] = Number.isFinite(asNumber) ? asNumber : given;
    }
  }
  return settings;
}

/** The ids of what a Mate was given to think about: the Perception, the lines of the Channel, and its memories. */
function thoughtGivenIds(input: ThoughtInput): Set<string> {
  return new Set([
    input.perception.id, ...input.recent.map((line) => line.id), ...input.mate.memories.map((memory) => memory.id),
    ...(input.unreported ?? []).map((reading) => reading.id),
  ]);
}

/**
 * Keeps a Thought within bounds. Returns null when it says nothing, so the Perception is kept with no Thought.
 * Each repair, and each citation the Mate was not given, is one rescue.
 */
export function validateThought(raw: unknown, input: ThoughtInput, rescued: RescueNote = unheard): MateThought | null {
  if (!isRecord(raw)) { rescued("the thought was not an object, so it was dropped"); return null; }
  const text = typeof raw.text === "string" ? raw.text.trim() : "";
  if (text === "") { rescued("the thought said nothing, so it was dropped"); return null; }
  if (text.length > 600) rescued("thought clamped to 600 characters");
  const step = URGE_STEPS.find((known) => known === raw.urge);
  if (step === undefined) rescued(`urge ${JSON.stringify(raw.urge ?? null)} is not one of the four steps, so it became nothing`);
  const urgeStep: UrgeStep = step ?? "nothing";
  const given = typeof raw.importance === "number" && Number.isFinite(raw.importance) ? raw.importance : null;
  if (given === null) rescued("importance was missing, so it became 3");
  const importance = Math.min(5, Math.max(1, Math.round(given ?? 3))) as Importance;
  if (given !== null && importance !== given) rescued(`importance ${given} became ${importance}`);
  const reasoned = typeof raw.reason === "string" ? raw.reason.trim() : "";
  if (reasoned === "") rescued("the thought gave no reason");
  if (reasoned.length > 300) rescued("reason clamped to 300 characters");
  const known = thoughtGivenIds(input);
  const cited = (Array.isArray(raw.cites) ? raw.cites : []).filter((id): id is string => typeof id === "string");
  const cites = [...new Set(cited.filter((id) => known.has(id)))];
  for (const id of cited.filter((id) => !known.has(id))) rescued(`cited ${JSON.stringify(id)}, which it was not given`);
  // A Mate learns its own Body (task 3.6): what it learned from this Perception is kept even when it does not speak.
  const learned = learnedFacts(raw.learned, learnable(input.mate), thoughtCitableIds(input), input.mate.bodyKnowledge ?? [], rescued);
  const saveView = namesViews(input.mate) ? savedView(raw.saveView, thoughtViewableIds(input), rescued) : rejectedView(raw.saveView, rescued);
  return {
    urgeStep, urge: URGE_STEP_VALUES[urgeStep], importance, reason: reasoned === "" ? "No reason was given." : reasoned.slice(0, 300), text: text.slice(0, 600), cites,
    ...(learned.length === 0 ? {} : { learned }),
    ...(saveView === null ? {} : { saveView }),
  };
}

/** The ids of what a Mate was given this turn: its sensed Observation and the lines of the Channel. */
function givenIds(input: MateTurnInput): Set<string> {
  return new Set([...(input.sensed ? [input.sensed.id] : []), ...input.recent.map((line) => line.id)]);
}

/** Keeps a movement proposal only with grounds the Mate was given and what it hopes to see. The sequence is never edited: Bounded Movement validates it. */
function movementProposal(
  proposal: Record<string, unknown>, input: MateTurnInput, rescued: RescueNote,
): Readonly<{ sequence?: unknown; grounds?: readonly string[]; intendedResult?: string; endLoop?: boolean }> | null {
  if (proposal.endLoop === true) {
    if (input.mate.movement?.loop != null) return { endLoop: true };
    rescued("asked to end a movement loop it has not opened, so the proposal was dropped");
    return null;
  }
  const given = givenIds(input);
  const cited = Array.isArray(proposal.grounds) ? proposal.grounds.filter((id): id is string => typeof id === "string") : [];
  const grounds = [...new Set(cited.filter((id) => given.has(id)))];
  const intendedResult = typeof proposal.intendedResult === "string" ? proposal.intendedResult.trim().slice(0, 400) : "";
  if (proposal.sequence === undefined || proposal.sequence === null) { rescued("proposed a move without a sequence, so the proposal was dropped"); return null; }
  if (grounds.length === 0) { rescued("proposed a move citing nothing it was given, so the proposal was dropped"); return null; }
  if (intendedResult === "") { rescued("proposed a move without saying what it hoped to see, so the proposal was dropped"); return null; }
  return { sequence: proposal.sequence, grounds, intendedResult };
}

/** Keeps the Director's move or look ask only for a capable Mate, citing something the Director was given, with a question. */
function directorAsk(raw: unknown, mateId: string, input: DirectorInput, rescued: RescueNote): NonNullable<DirectorChoice["ask"]> | null {
  if (!isRecord(raw) || (raw.kind !== "move" && raw.kind !== "look")) return null;
  const kind = raw.kind;
  if (!input.actsOnItsOwn && input.memberAsked !== true) {
    rescued(`a ${kind} ask was dropped: nobody asked and the World is not live inside its hours`);
    return null;
  }
  const mate = input.crew.find((member) => member.id === mateId);
  const capable = kind === "move"
    ? mate?.actions.some((action) => action.id === BOUNDED_MOVEMENT_CAPABILITY && action.working) === true
    : mate?.senses.some((sense) => (sense.takesPictures === true || sense.facing !== undefined) && sense.working) === true;
  const given = new Set([...input.recent.map((line) => line.id), ...(input.readings ?? []).flatMap((reading) => (reading.id ? [reading.id] : []))]);
  const grounds = [...new Set((Array.isArray(raw.grounds) ? raw.grounds : []).filter((id): id is string => typeof id === "string" && given.has(id)))];
  const question = typeof raw.question === "string" ? raw.question.trim().slice(0, 300) : "";
  if (!capable || grounds.length === 0 || question === "") { rescued(`a ${kind} ask was dropped: it needs a Mate that can do it, grounds it was given, and a question`); return null; }
  return { kind, grounds, question };
}

/** Keeps the Director's choice to a real Mate with a body of work it can do. */
export function validateDirectorChoice(raw: unknown, input: DirectorInput, rescued: RescueNote = unheard): DirectorChoice {
  if (!isRecord(raw)) rescued("the choice was not an object");
  const value = isRecord(raw) ? raw : {};
  const mateId = typeof value.mateId === "string" && input.crew.some((member) => member.id === value.mateId)
    ? value.mateId
    : null;
  if (mateId === null && typeof value.mateId === "string" && value.mateId !== "") rescued("chose someone who is not in the crew");
  const asked = typeof value.request === "string" ? value.request.trim() : "";
  if (mateId !== null && asked.length > 300) rescued("request clamped to 300 characters");
  const request = mateId !== null && asked.length > 0 ? asked.slice(0, 300) : null;
  const ask = mateId === null ? null : directorAsk(value.ask, mateId, input, rescued);
  return ask === null ? { mateId, request } : { mateId, request, ask };
}

/** Keeps a summary to plain text of a sane length. */
export function validateSummary(raw: unknown, rescued: RescueNote = unheard): string {
  const value = isRecord(raw) ? raw.summary : raw;
  if (typeof value !== "string" || value.trim() === "") throw new Error("The summary was empty.");
  if (value.trim().length > 4_000) rescued("summary clamped to 4000 characters");
  return value.trim().slice(0, 4_000);
}

/** Keeps a reflection small, well-formed, and about the Mates who exist. */
export function validateReflection(raw: unknown, input: ReflectionInput, rescued: RescueNote = unheard): Reflection {
  if (!isRecord(raw)) rescued("the reflection was not an object");
  const value = isRecord(raw) ? raw : {};
  const text = (item: unknown, max: number) => (typeof item === "string" && item.trim() ? item.trim().slice(0, max) : null);
  const heldBeliefs = new Set(input.mate.beliefs.map((belief) => belief.id));
  const allBeliefs = (Array.isArray(value.beliefs) ? value.beliefs : []).flatMap((item) => {
    const belief = isRecord(item) ? item : {};
    const summary = text(belief.summary, 300);
    const named = typeof belief.id === "string" ? belief.id.trim() : "";
    if (summary !== null && named !== "" && !heldBeliefs.has(named)) rescued("a belief named an id it does not hold, so it was added as new");
    const id = heldBeliefs.has(named) ? named : undefined;
    const known = BELIEF_DISPOSITIONS.find((disposition) => disposition === belief.disposition);
    if (summary !== null && known === undefined) rescued(`belief disposition ${JSON.stringify(belief.disposition)} became unresolved`);
    const sources = claims(belief.sources, rescued);
    return summary === null ? [] : [{ ...(id === undefined ? {} : { id }), summary, disposition: known ?? "unresolved", ...(sources.length > 0 ? { sources } : {}) }];
  });
  if (allBeliefs.length > 6) rescued(`${allBeliefs.length - 6} beliefs over the limit of 6 dropped`);
  const allGoals = (Array.isArray(value.goals) ? value.goals : []).flatMap((item) => {
    const goal = text(item, 200);
    return goal === null ? [] : [goal];
  });
  if (allGoals.length > 3) rescued(`${allGoals.length - 3} goals over the limit of 3 dropped`);
  const others = new Map(input.others.map((name) => [name.toLowerCase(), name]));
  const named = (Array.isArray(value.feelings) ? value.feelings : []).flatMap((item) => {
    const feeling = isRecord(item) ? item : {};
    const about = typeof feeling.about === "string" ? others.get(feeling.about.trim().toLowerCase()) : undefined;
    const summary = text(feeling.summary, 300);
    if (summary !== null && about === undefined) rescued(`a feeling about ${JSON.stringify(feeling.about)}, who is not another Mate, dropped`);
    return about === undefined || summary === null ? [] : [{ about, summary }];
  });
  const feelings = named.filter((feeling, index, all) => all.findIndex((other) => other.about === feeling.about) === index);
  if (feelings.length < named.length) rescued(`${named.length - feelings.length} repeated feelings about the same Mate dropped`);
  return { beliefs: allBeliefs.slice(0, 6), goals: allGoals.slice(0, 3), feelings, decision: validateDecision(value.decision, input, rescued) };
}

/** The most Beliefs, merges, and contradictions one Consolidation may return. */
export const CONSOLIDATION_LIMITS = { beliefs: 8, mergeBeliefs: 8, merge: 20, lower: 40, contradicted: 6 } as const;

/** Keeps a Consolidation to ids the Mate holds and sane lengths. `applyConsolidation` checks the ids again against what it holds now. */
export function validateConsolidation(raw: unknown, input: ConsolidationInput, rescued: RescueNote = unheard): Consolidation {
  const value = isRecord(raw) ? raw : {};
  if (!isRecord(raw)) rescued("the consolidation was not an object");
  const memoryIds = new Set(input.memories.map((memory) => memory.id));
  const beliefIds = new Set(input.beliefs.map((belief) => belief.id));
  const idList = (items: unknown, known: ReadonlySet<string>, what: string): string[] => {
    const given = (Array.isArray(items) ? items : []).filter((id): id is string => typeof id === "string");
    const kept = [...new Set(given.filter((id) => known.has(id)))];
    if (kept.length < new Set(given).size) rescued(`${new Set(given).size - kept.length} ${what} ids it does not hold dropped`);
    return kept;
  };
  const array = (items: unknown, max: number, what: string): unknown[] => {
    const given = Array.isArray(items) ? items : [];
    if (given.length > max) rescued(`${given.length - max} ${what} over the limit of ${max} dropped`);
    return given.slice(0, max);
  };
  const beliefs = array(value.beliefs, CONSOLIDATION_LIMITS.beliefs, "beliefs").flatMap((item) => {
    const entry = isRecord(item) ? item : {};
    const summary = typeof entry.summary === "string" ? entry.summary.trim().slice(0, 300) : "";
    const formedFrom = idList(entry.formedFrom, memoryIds, "memory");
    if (summary === "" || formedFrom.length === 0) return [];
    const disposition = BELIEF_DISPOSITIONS.find((known) => known === entry.disposition);
    if (disposition === undefined) rescued(`belief disposition ${JSON.stringify(entry.disposition)} became unresolved`);
    const named = typeof entry.id === "string" && entry.id !== "" ? entry.id : null;
    if (named !== null && !beliefIds.has(named)) rescued("strengthened a belief it does not hold, so it became a new one");
    return [{ id: named !== null && beliefIds.has(named) ? named : null, summary, disposition: disposition ?? "unresolved", formedFrom }];
  });
  const mergeBeliefs = array(value.mergeBeliefs, CONSOLIDATION_LIMITS.mergeBeliefs, "belief merges").flatMap((item) => {
    const entry = isRecord(item) ? item : {};
    const keep = typeof entry.keep === "string" && beliefIds.has(entry.keep) ? entry.keep : null;
    const retire = idList(entry.retire, beliefIds, "belief").filter((id) => id !== keep);
    if (keep === null) { rescued("a belief merge kept a belief it does not hold"); return []; }
    return retire.length === 0 ? [] : [{ keep, retire }];
  });
  const merge = array(value.merge, CONSOLIDATION_LIMITS.merge, "merges").flatMap((item) => {
    const entry = isRecord(item) ? item : {};
    const keep = typeof entry.keep === "string" && memoryIds.has(entry.keep) ? entry.keep : null;
    const retire = idList(entry.retire, memoryIds, "memory").filter((id) => id !== keep);
    if (keep === null) { rescued("a merge kept a memory it does not hold"); return []; }
    return retire.length === 0 ? [] : [{ keep, retire }];
  });
  const lower = array(value.lower, CONSOLIDATION_LIMITS.lower, "importance changes").flatMap((item) => {
    const entry = isRecord(item) ? item : {};
    if (typeof entry.id !== "string" || !memoryIds.has(entry.id) || typeof entry.importance !== "number" || !Number.isFinite(entry.importance)) return [];
    return [{ id: entry.id, importance: Math.min(5, Math.max(1, Math.round(entry.importance))) }];
  });
  const contradicted = array(value.contradicted, CONSOLIDATION_LIMITS.contradicted, "contradictions").flatMap((item) => {
    const entry = isRecord(item) ? item : {};
    const beliefId = typeof entry.beliefId === "string" && beliefIds.has(entry.beliefId) ? entry.beliefId : null;
    const byMemoryIds = idList(entry.byMemoryIds, memoryIds, "memory");
    const take = typeof entry.take === "string" ? entry.take.trim() : "";
    if (beliefId === null || byMemoryIds.length === 0 || take === "") { rescued("a contradiction was missing its belief, evidence, or take"); return []; }
    return [{ beliefId, byMemoryIds, take: take.slice(0, 300) }];
  });
  return { beliefs, mergeBeliefs, merge, lower, contradicted };
}

/** The most facts one exchange may add. */
export const FACTS_ADDED_MAX = 3;

/** Keeps what an exchange established small and about facts the World holds. Sources are checked later, against the Exchange. */
export function validateEstablished(raw: unknown, input: EstablishInput, rescued: RescueNote = unheard): Established {
  const value = isRecord(raw) ? raw : {};
  if (!isRecord(raw)) rescued("the established facts were not an object");
  const held = new Set(input.facts.map((fact) => fact.id));
  const added = (Array.isArray(value.add) ? value.add : []).flatMap((item) => {
    const entry = isRecord(item) ? item : {};
    const statement = typeof entry.statement === "string" ? entry.statement.trim() : "";
    if (statement === "") return [];
    if (statement.length > 300) rescued("fact clamped to 300 characters");
    const replaces = typeof entry.replaces === "string" ? entry.replaces.trim() : "";
    if (replaces !== "" && !held.has(replaces)) { rescued("replaced a fact it does not hold"); return []; }
    const importance = typeof entry.importance === "number" && Number.isInteger(entry.importance) && entry.importance >= 1 && entry.importance <= 5
      ? entry.importance : 3;
    if (entry.importance !== undefined && importance !== entry.importance) rescued("an importance outside 1 to 5 kept at 3");
    return [{ statement: statement.slice(0, 300), replaces, importance, sources: claims(entry.sources, rescued) }];
  });
  if (added.length > FACTS_ADDED_MAX) rescued(`${added.length - FACTS_ADDED_MAX} facts over the limit of ${FACTS_ADDED_MAX} dropped`);
  const retire = (Array.isArray(value.retire) ? value.retire : []).flatMap((item) => {
    const entry = isRecord(item) ? item : {};
    const id = typeof entry.id === "string" ? entry.id : "";
    const reason = typeof entry.reason === "string" ? entry.reason.trim().slice(0, 300) : "";
    if (!held.has(id)) { rescued("retired a fact it does not hold"); return []; }
    if (reason === "") { rescued("retired a fact without a reason"); return []; }
    return [{ id, reason, sources: claims(entry.sources, rescued) }];
  });
  return { add: added.slice(0, FACTS_ADDED_MAX), retire };
}

export const DECISIONS_ADDED_MAX = 3;

/** Keeps what an exchange decided small and about decisions the World holds. Sources are checked later. */
export function validateDecided(raw: unknown, input: DecideInput, rescued: RescueNote = unheard): Decided {
  const value = isRecord(raw) ? raw : {};
  if (!isRecord(raw)) rescued("the decided was not an object");
  const held = new Set(input.decisions.map((d) => d.id));
  const added = (Array.isArray(value.add) ? value.add : []).flatMap((item) => {
    const entry = isRecord(item) ? item : {};
    const statement = typeof entry.statement === "string" ? entry.statement.trim() : "";
    if (statement === "") return [];
    if (statement.length > 400) rescued("decision clamped to 400 characters");
    const supersedes = typeof entry.supersedes === "string" ? entry.supersedes.trim() : "";
    if (supersedes !== "" && !held.has(supersedes)) { rescued("superseded a decision it does not hold"); return []; }
    // A decision with no known status is dropped: kept as standing, it would tell every Mate of an agreement nobody reached.
    if (entry.status !== "open" && entry.status !== "standing") { rescued("a decision whose status was not open or standing dropped"); return []; }
    const status: "open" | "standing" = entry.status;
    const named = (Array.isArray(entry.agreedBy) ? entry.agreedBy : []).filter((name): name is string => typeof name === "string" && name.trim() !== "").map((name) => name.trim().slice(0, 60)).slice(0, 20);
    // An open question has no one agreeing to it yet.
    if (status === "open" && named.length > 0) rescued("an open question's agreed_by cleared");
    const agreedBy = status === "open" ? [] : named;
    const importance = typeof entry.importance === "number" && Number.isInteger(entry.importance) && entry.importance >= 1 && entry.importance <= 5
      ? entry.importance : 3;
    if (entry.importance !== undefined && importance !== entry.importance) rescued("an importance outside 1 to 5 kept at 3");
    return [{ statement: statement.slice(0, 400), status, agreedBy, supersedes, importance, sources: claims(entry.sources, rescued) } as const];
  });
  if (added.length > DECISIONS_ADDED_MAX) rescued(`${added.length - DECISIONS_ADDED_MAX} decisions over the limit of ${DECISIONS_ADDED_MAX} dropped`);
  const withdraw = (Array.isArray(value.withdraw) ? value.withdraw : []).flatMap((item) => {
    const entry = isRecord(item) ? item : {};
    const id = typeof entry.id === "string" ? entry.id : "";
    const reason = typeof entry.reason === "string" ? entry.reason.trim().slice(0, 300) : "";
    if (!held.has(id)) { rescued("withdrew a decision it does not hold"); return []; }
    if (reason === "") { rescued("withdrew a decision without a reason"); return []; }
    return [{ id, reason }];
  });
  return { add: added.slice(0, DECISIONS_ADDED_MAX), withdraw };
}

/** Source claims in a model's output: known kinds with string ids; anything else is dropped. */
function claims(raw: unknown, rescued: RescueNote): SourceClaim[] {
  return (Array.isArray(raw) ? raw : []).flatMap((item) => {
    const claim = isRecord(item) ? item : {};
    const kind = SOURCE_KINDS.find((known) => known === claim.kind);
    if (kind === undefined) { rescued(`a source of kind ${JSON.stringify(claim.kind)} dropped`); return []; }
    return [{ kind, ids: (Array.isArray(claim.ids) ? claim.ids : []).filter((id): id is string => typeof id === "string").slice(0, 20) }];
  });
}

/** The first two sentences of a text. */
function twoSentences(value: string): string {
  return (value.match(/[^.!?]+(?:[.!?]+|$)/gu) ?? [value]).slice(0, 2).join("").trim();
}

/** Keeps a Memory_Decision well-formed: a reason always, and a Memory only with an Account. */
export function validateDecision(raw: unknown, input: ReflectionInput, rescued: RescueNote = unheard): MemoryDecision {
  const value = isRecord(raw) ? raw : {};
  if (!isRecord(raw)) rescued("the memory decision was missing");
  const reasoned = typeof value.reason === "string" ? value.reason.trim() : "";
  if (reasoned === "") rescued("the decision gave no reason");
  if (reasoned.length > 300) rescued("reason clamped to 300 characters");
  const reason = reasoned === "" ? "No reason was given." : reasoned.slice(0, 300);
  const heldIds = new Set(input.held.map((memory) => memory.id));
  const named = typeof value.sameAs === "string" ? value.sameAs.trim() : "";
  if (named !== "" && !heldIds.has(named)) rescued("sameAs named a memory it does not hold");
  const sameAs = heldIds.has(named) ? named : null;
  const spoke = new Set(input.exchange.members.map((member) => member.memberUserId));
  const people = (Array.isArray(value.people) ? value.people : []).flatMap((item): PersonClaim[] => {
    const entry = isRecord(item) ? item : {};
    const learned = typeof entry.learned === "string" ? entry.learned.trim() : "";
    if (typeof entry.memberUserId !== "string" || !spoke.has(entry.memberUserId)) {
      rescued("something learned about someone who did not speak in the Exchange dropped");
      return [];
    }
    if (learned === "") return [];
    if (learned.length > 200) rescued("what it learned about a member clamped to 200 characters");
    return [{ memberUserId: entry.memberUserId, learned: learned.slice(0, 200), sources: claims(entry.sources, rescued) }];
  }).slice(0, 5);
  const keepRaw = isRecord(value.keep) ? value.keep : {};
  const said = typeof keepRaw.account === "string" ? keepRaw.account.trim() : "";
  if (said === "") return { reason, sameAs: null, keep: null, people };
  if (said.length > 500) rescued("account clamped to 500 characters");
  const toldTake = typeof keepRaw.take === "string" ? keepRaw.take.trim() : "";
  const take = twoSentences(toldTake).slice(0, 300);
  if (take !== toldTake) rescued("take shortened to two sentences of at most 300 characters");
  const given = typeof keepRaw.importance === "number" && Number.isFinite(keepRaw.importance) ? keepRaw.importance : null;
  if (given === null) rescued("importance was missing, so it became 3");
  const importance = Math.min(5, Math.max(1, Math.round(given ?? 3))) as Importance;
  if (given !== null && importance !== given) rescued(`importance ${given} became ${importance}`);
  const about = [...new Set((Array.isArray(keepRaw.about) ? keepRaw.about : [])
    .filter((tag): tag is string => typeof tag === "string" && tag.trim() !== "").map((tag) => tag.trim().slice(0, 60)))].slice(0, 8);
  return { reason, sameAs, keep: { account: said.slice(0, 500), take, importance, about, sources: claims(keepRaw.sources, rescued) }, people };
}

// ── Bedrock ─────────────────────────────────────────────────────────────────

/** One kind of step's allowed directions, its quantity's unit and range, from a Body's movement policy and settings. */
export type StepKindRule = Readonly<{
  directions: readonly string[]; unit: string; min: number; max: number;
  /** Each direction's own largest step, when they differ (a Body may reverse less far than it goes forward). */
  most?: Readonly<Record<string, number>>;
}>;

/** What one step of a Body's movement may be: straight and turn steps, their speed, and how many steps a move holds. */
export type StepRules = Readonly<{
  straight?: StepKindRule;
  turn?: StepKindRule;
  speed: Readonly<{ unit: string; min: number; max: number }>;
  most: number;
}>;

/** A quantity in exactly one unit, within a range: the response format of one step's distance, turn or speed. */
function quantityIn(unit: string, min: number, max: number): object {
  return {
    type: "object",
    additionalProperties: false,
    required: ["value", "unit"],
    properties: { value: { type: "number", minimum: min, maximum: max }, unit: { type: "string", enum: [unit] } },
  };
}

/**
 * The response format of a move's steps for a Body whose step rules are known: only its directions, its units and its
 * ranges, and at most its number of steps. A straight step's direction and a turn step's are listed together, with
 * which is which in the description.
 */
function stepsSchema(rules: StepRules): object {
  const kinds = [rules.straight === undefined ? null : "straight", rules.turn === undefined ? null : "turn"].filter((kind): kind is string => kind !== null);
  const reach = (rule: StepKindRule) => rule.most === undefined
    ? `${rule.min} to ${rule.max} ${rule.unit}`
    : rule.directions.map((direction) => `${direction} ${rule.min} to ${rule.most![direction] ?? rule.max} ${rule.unit}`).join(", ");
  const says = [
    rules.straight === undefined ? null : `a straight step goes ${rules.straight.directions.join(" or ")} by a distance (${reach(rules.straight)})`,
    rules.turn === undefined ? null : `a turn step turns ${rules.turn.directions.join(" or ")} by a headingChange (${reach(rules.turn)})`,
  ].filter((part): part is string => part !== null).join("; ");
  return {
    type: "array",
    minItems: 1,
    maxItems: rules.most,
    items: {
      type: "object",
      additionalProperties: false,
      required: ["kind", "direction", "speed"],
      description: `One step: ${says}; each at a speed of ${rules.speed.min} to ${rules.speed.max} ${rules.speed.unit}. Give distance only for a straight step and headingChange only for a turn.`,
      properties: {
        kind: { type: "string", enum: kinds },
        direction: { type: "string", enum: [...(rules.straight?.directions ?? []), ...(rules.turn?.directions ?? [])] },
        ...(rules.straight === undefined ? {} : { distance: quantityIn(rules.straight.unit, rules.straight.min, rules.straight.max) }),
        ...(rules.turn === undefined ? {} : { headingChange: quantityIn(rules.turn.unit, rules.turn.min, rules.turn.max) }),
        speed: quantityIn(rules.speed.unit, rules.speed.min, rules.speed.max),
      },
    },
  };
}

const QUANTITY_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["value", "unit"],
  properties: { value: { type: "number" }, unit: { type: "string" } },
};

const THINK_SCHEMA_BASE = {
  type: "object",
  additionalProperties: false,
  required: ["text", "urge", "importance", "reason", "cites"],
  properties: {
    text: { type: "string", description: "What you think about this, privately, in your own voice: one or two sentences, at most 600 characters." },
    urge: { type: "string", enum: [...URGE_STEPS], description: "How much you can add by speaking now, from what you hold. Most things are nothing or small." },
    importance: { type: "integer", enum: [1, 2, 3, 4, 5] },
    reason: { type: "string", description: "Why you want to speak, or why you would rather keep quiet, in your own voice: at most 300 characters." },
    cites: { type: "array", items: { type: "string" }, description: "Ids of the perception, lines, and memories this rests on, only ones you were given." },
  },
};

const MATE_TURN_SCHEMA_BASE = {
  type: "object",
  additionalProperties: false,
  required: ["say", "addressMateIds", "showImage", "picture", "propose"],
  properties: {
    say: { type: "string", description: "What you say in the channel, in your own voice, at most 1200 characters (aim for one to three short sentences)." },
    addressMateIds: { type: "array", items: { type: "string" }, description: "Ids of crew you speak to directly, if any." },
    showImage: { type: "boolean", description: "True to show the channel the picture you just sensed." },
    picture: { type: "string", description: "Only when showImage is true: what the picture plainly shows to you, in a sentence or two and at most 400 characters. It is kept and passed on as your interpretation, not as a record. Nobody sees it in the channel. Empty string otherwise." },
    propose: {
      type: "object",
      additionalProperties: false,
      required: ["action", "settings"],
      description: "One of your own actions to ask for. action is its id; empty string to propose nothing.",
      properties: {
        action: { type: "string", description: "The id of one of your own actions, or an empty string." },
        settings: {
          type: "array",
          description: "The values for the settings that action lists, as name and value pairs (a number written as digits). Leave a setting out to take its default; an empty list when it has none.",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["name", "value"],
            properties: { name: { type: "string" }, value: { type: "string" } },
          },
        },
        sequence: {
          type: "object",
          additionalProperties: false,
          required: ["steps"],
          description: "Only for the bounded movement action: the ordered steps, as that action's description gives them. Omit otherwise.",
          properties: {
            steps: {
              type: "array",
              items: {
                type: "object",
                additionalProperties: false,
                required: ["kind", "direction", "speed"],
                description: "A straight step has distance; a turn step has headingChange. Quantities are { value, unit }.",
                properties: {
                  kind: { type: "string", enum: ["straight", "turn"] },
                  direction: { type: "string" },
                  distance: QUANTITY_SCHEMA,
                  headingChange: QUANTITY_SCHEMA,
                  speed: QUANTITY_SCHEMA,
                },
              },
            },
          },
        },
        grounds: { type: "array", items: { type: "string" }, description: "Only for a move: ids of what you were given this turn (the sensed id or ids of recent lines) that make you move. Omit otherwise." },
        intendedResult: { type: "string", description: "Only for a move: what you hope or expect to see afterward, in a sentence. For a survey or search, the question you are answering and what you hope to see, without predicting. Omit otherwise." },
        endLoop: { type: "boolean", description: "Only while your movement loop is open: true to end it instead of moving. Omit otherwise." },
        forItself: { type: "boolean", description: "Only for an action marked forItself: true to use it just to find something out for yourself. Its result reaches you alone. Omit otherwise." },
      },
    },
    sayAloud: { type: "string", description: "Words said aloud through your device's speaker to the people near it, in your own voice, at most 400 characters (one or two short sentences). Empty string to say nothing aloud." },
  },
};

/** An array of ids that allows only the ids given. With none, no empty enum is sent: the array may hold nothing. */
function idsOnly(allowed: Iterable<string>, description: string): object {
  const ids = [...new Set(allowed)];
  return ids.length === 0
    ? { type: "array", maxItems: 0, items: { type: "string" }, description }
    : { type: "array", items: { type: "string", enum: ids }, description };
}

/** The response format of one Thought: it may cite only the ids this request gave the Mate. */
export function thinkSchema(input: ThoughtInput): object {
  const base = THINK_SCHEMA_BASE;
  return {
    ...base,
    properties: {
      ...base.properties,
      cites: idsOnly(thoughtGivenIds(input), base.properties.cites.description),
      ...learnedOffer(learnable(input.mate), thoughtCitableIds(input), input.mate.bodyKnowledge ?? []),
      ...viewOffer(input.mate, thoughtViewableIds(input)),
    },
  };
}

/**
 * A Mate learns its own Body (Requirement 5.1): `saveView` is offered only to a Body with an action that looks at a view,
 * and only when it was given a still of its own that says where it pointed.
 */
function viewOffer(mate: Readonly<{ actions?: readonly Ability[] }>, viewable: ReadonlySet<string>): { saveView?: object } {
  return namesViews(mate) && viewable.size > 0 ? {
    saveView: {
      type: "object",
      additionalProperties: false,
      required: ["name", "picture"],
      description: "Only to name a place you can look at, from a picture of yours that says where you pointed. Omit otherwise.",
      properties: {
        name: { type: "string", description: "A short name for the place the picture shows, at most 40 characters, unlike any view your look already offers; empty string for none." },
        picture: { type: "string", enum: ["", ...viewable], description: "The id of the picture it is named from; empty string for none." },
      },
    },
  } : {};
}

/**
 * A Mate learns its own Body: `learned` is offered only when there is something of its own to learn about and something
 * its own Body gave it to cite.
 */
function learnedOffer(learnableIds: readonly string[], citable: ReadonlySet<string>, held: readonly BodyKnowledgeEntry[]): { learned?: object } {
  return learnableIds.length > 0 && citable.size > 0 ? { learned: learnedSchema(learnableIds, citable, held) } : {};
}

/** Whether a Thought is offered `learned`, so it is given room for it. */
export function thoughtMayLearn(input: ThoughtInput): boolean {
  return (learnable(input.mate).length > 0 && thoughtCitableIds(input).size > 0) || (namesViews(input.mate) && thoughtViewableIds(input).size > 0);
}

/** The response format of one line: it may address only the crew, propose only the Mate's own actions, and ground a move only in ids this request gave. */
/**
 * One use's settings, as name and value pairs like a proposal's: a structured answer cannot fill an object whose keys
 * it is not given, so a bare object always came back empty and every use ran with its defaults.
 */
const USE_SETTINGS_SCHEMA = {
  type: "array",
  description: "One use: the values for the settings the action lists, as name and value pairs (a number written as digits). Leave a setting out to take its default.",
  items: {
    type: "object",
    additionalProperties: false,
    required: ["name", "value"],
    properties: { name: { type: "string" }, value: { type: "string" } },
  },
};

const SEARCH_SCHEMA_BASE = {
  type: "object",
  additionalProperties: false,
  required: ["action", "goal", "first"],
  description: "Start a Search: use one of your forItself actions privately, again and again, toward a goal. Only when you have something to search for and nothing else waiting. Absent when not searching.",
  properties: {
    action: { type: "string", description: "The id of your forItself action to use for the search." },
    goal: { type: "string", description: "What you are searching for, in 1 to 200 characters." },
    first: { type: "array", minItems: 1, maxItems: 6, description: "1 to 6 uses for the first step, run one after another; each is that use's settings.", items: USE_SETTINGS_SCHEMA },
  },
};

const CLIP_DESCRIPTION = "The id of one of your clips (clips: short videos your own device recorded with a detection, which you cannot watch; you know only what the detection reported) to show the channel with your line, or an empty string for none. Show one only when it helps, such as when someone asks to see what happened.";

/**
 * Camera detections with clips: told only to a Mate whose own device recorded clips lately. It cannot watch them, and
 * they are the only recordings it has; its line may show one (the turn's clip).
 */
export const MATE_SYSTEM_CLIPS = `Clips: clips lists short videos your own device recorded with recent detections, each by id with the detection it belongs to (of) and what that detection reported. They are the only recordings you have, and you cannot watch them: you know only what each detection reported. When you speak you may show one in the channel (clip), such as when someone asks to see what happened.`;

/** A system prompt with the clips note added when this Mate was offered clips. */
export function withClips(system: string, input: Readonly<{ clips?: readonly OwnClip[] }>): string {
  return (input.clips ?? []).length > 0 ? `${system}\n${MATE_SYSTEM_CLIPS}` : system;
}

export function mateTurnSchema(input: MateTurnInput): object {
  const base = MATE_TURN_SCHEMA_BASE;
  const propose = base.properties.propose;
  const own = input.mate.actions.map((action) => action.id).filter((id): id is string => typeof id === "string");
  // Saying aloud and using an action for itself are offered only to a Body that can.
  const { sayAloud, ...always } = base.properties;
  const speaks = input.mate.actions.some((action) => action.sayAloud === true);
  const { forItself, ...proposeProperties } = propose.properties;
  const looks = input.mate.actions.some((action) => action.forItself === true);
  // A Mate learns its own Body: offered only when it has an action or sense to learn about and something of its own Body to cite.
  const learned = learnedOffer(learnable(input.mate), citableIds(input), input.mate.bodyKnowledge ?? []);
  // A Mate searches with its Body: search is offered when it has at least one forItself-eligible action.
  const searchIds = input.mate.actions.filter(searchable).map((action) => action.id).filter((id): id is string => typeof id === "string");
  const searchOffer = searchIds.length > 0
    ? { search: { ...SEARCH_SCHEMA_BASE, properties: { ...SEARCH_SCHEMA_BASE.properties, action: { ...SEARCH_SCHEMA_BASE.properties.action, enum: searchIds } } } }
    : {};
  // Camera detections with clips: a clip is offered only when its own device recorded one lately.
  const clipIds = (input.clips ?? []).map((clip) => clip.id);
  const clipOffer = clipIds.length > 0 ? { clip: { type: "string", enum: ["", ...clipIds], description: CLIP_DESCRIPTION } } : {};
  return {
    ...base,
    required: [...base.required, ...(speaks ? ["sayAloud"] : []), ...(clipIds.length > 0 ? ["clip"] : [])],
    properties: {
      ...always,
      ...(speaks ? { sayAloud } : {}),
      ...clipOffer,
      ...learned,
      ...viewOffer(input.mate, viewableIds(input)),
      ...searchOffer,
      addressMateIds: idsOnly(input.crew.map((member) => member.id).filter((id) => id !== input.mate.id), base.properties.addressMateIds.description),
      propose: {
        ...propose,
        properties: {
          ...proposeProperties,
          ...(looks ? { forItself } : {}),
          action: { ...propose.properties.action, enum: input.mate.movement?.mustMove === true ? [BOUNDED_MOVEMENT_CAPABILITY] : ["", ...own] },
          grounds: idsOnly(givenIds(input), propose.properties.grounds.description),
          // A Body whose step rules are known is offered only steps it accepts: a wrong word or unit refuses the whole move.
          ...(input.mate.movement?.steps === undefined ? {} : {
            sequence: { ...propose.properties.sequence, properties: { steps: stepsSchema(input.mate.movement.steps) } },
          }),
        },
      },
    },
  };
}

/** The response format of `learned`: only the Mate's own actions, only what its own Body gave it this turn, only its own facts. */
function learnedSchema(own: readonly string[], citable: Iterable<string>, held: readonly BodyKnowledgeEntry[]): object {
  return {
    type: "array",
    maxItems: LEARNED_PER_TURN,
    description: "What you just learned about your own Body from what it sensed, at most two; an empty list when nothing new. Omit otherwise.",
    items: {
      type: "object",
      additionalProperties: false,
      required: ["capability", "fact", "cites"],
      properties: {
        capability: { type: "string", enum: [...new Set(own)], description: "The id of the action or sense of yours it is about." },
        fact: { type: "string", description: `What you learned, in your own words, at most ${BODY_FACT_CHARACTERS} characters: which way is which, where a limit is, what you see or change with it.` },
        cites: idsOnly(citable, "Ids of what your own Body sensed that showed it (sensed or perception, unreported): at least one."),
        ...(held.length === 0 ? {} : {
          replaces: { type: "string", enum: ["", ...held.map((fact) => fact.id)], description: "The id of one of your bodyKnowledge facts about the same action that this corrects; empty string for none." },
        }),
      },
    },
  };
}

const DIRECTOR_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["mateId", "request"],
  properties: {
    mateId: { type: "string", description: "Id of the Mate who should speak or act next, or an empty string for nobody." },
    request: { type: "string", description: "Usually empty. At most a few words, and never over 300 characters, pointing that Mate at something real; never lines for it to say." },
    ask: {
      type: "object",
      additionalProperties: false,
      required: ["kind", "grounds", "question"],
      description: "Only to ask a Mate that can move to move, or a Mate with a camera to look: what prompted it and the question being answered. Omit otherwise.",
      properties: {
        kind: { type: "string", enum: ["move", "look"] },
        grounds: { type: "array", items: { type: "string" }, description: "Ids of the lines or readings you were given that prompted the ask." },
        question: { type: "string", description: "What the move or look is meant to find out, in a sentence." },
      },
    },
  },
};

const SUMMARY_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["summary"],
  properties: { summary: { type: "string", description: "The updated running summary, under 250 words and never over 4000 characters." } },
};

const SOURCE_CLAIMS_SCHEMA = {
  type: "array",
  description: "What it rests on: each entry a kind and the ids of the readings or lines it comes from, at most 20 ids per entry.",
  items: {
    type: "object",
    additionalProperties: false,
    required: ["kind", "ids"],
    properties: {
      kind: { type: "string", enum: [...SOURCE_KINDS] },
      ids: { type: "array", items: { type: "string" } },
    },
  },
};

const REFLECTION_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["beliefs", "goals", "feelings", "decision"],
  properties: {
    beliefs: {
      type: "array",
      description: "Only the beliefs this exchange adds or changes, at most six. Beliefs you do not list stay as they are. To reword a held belief or add newer detail to it, give its id and the new text; never add a second belief about the same thing.",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "summary", "disposition", "sources"],
        properties: {
          id: { type: "string", description: "The id of the held belief this updates, or an empty string for a new belief." },
          summary: { type: "string", description: "The belief, in the character's own terms, at most 300 characters." },
          disposition: { type: "string", enum: [...BELIEF_DISPOSITIONS] },
          sources: SOURCE_CLAIMS_SCHEMA,
        },
      },
    },
    goals: { type: "array", items: { type: "string" }, description: "What it wants to find out or do: at most three goals, each at most 200 characters." },
    feelings: {
      type: "array",
      description: "How it feels about each other character it has dealt with.",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["about", "summary"],
        properties: { about: { type: "string", description: "The other character's name." }, summary: { type: "string", description: "At most 300 characters." } },
      },
    },
    decision: {
      type: "object",
      additionalProperties: false,
      required: ["reason", "sameAs", "keep", "people"],
      description: "Whether it keeps a memory of this exchange, and why.",
      properties: {
        people: {
          type: "array",
          description: "What it learned about members who spoke in this exchange, at most five; empty if nothing.",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["memberUserId", "learned", "sources"],
            properties: {
              memberUserId: { type: "string", description: "The member's id, from exchange.members." },
              learned: { type: "string", description: "What it learned about them, in a sentence, from what they said or did here: at most 200 characters." },
              sources: SOURCE_CLAIMS_SCHEMA,
            },
          },
        },
        reason: { type: "string", description: "Why it keeps this or nothing, in its own voice, at most 300 characters. Always given." },
        sameAs: { type: "string", description: "The id of a held memory this one repeats, or an empty string." },
        keep: {
          type: "object",
          additionalProperties: false,
          required: ["account", "take", "importance", "about", "sources"],
          description: "The memory to keep. An empty account keeps nothing.",
          properties: {
            account: { type: "string", description: "What happened, in plain words, with no catchphrases, feelings, or repeated complaints, at most 500 characters. Empty to keep nothing." },
            take: { type: "string", description: "What it made of it, in its own voice: at most two sentences and at most 300 characters." },
            importance: { type: "number", description: "1 to 5." },
            about: { type: "array", items: { type: "string" }, description: "Names of the devices, characters, members, and places it concerns: at most eight, each at most 60 characters." },
            sources: SOURCE_CLAIMS_SCHEMA,
          },
        },
      },
    },
  },
};

const CONSOLIDATE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["beliefs", "mergeBeliefs", "merge", "lower", "contradicted"],
  properties: {
    beliefs: {
      type: "array",
      description: "Beliefs that several memories add up to: new ones, or held ones they strengthen. At most eight.",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "summary", "disposition", "formedFrom"],
        properties: {
          id: { type: "string", description: "The id of a held belief this strengthens, or an empty string for a new one." },
          summary: { type: "string", description: "What usually happens or what it now understands, in the character's own terms, at most 300 characters." },
          disposition: { type: "string", enum: [...BELIEF_DISPOSITIONS] },
          formedFrom: { type: "array", items: { type: "string" }, description: "Ids of the memories it rests on." },
        },
      },
    },
    mergeBeliefs: {
      type: "array",
      description: "Held beliefs that say the same thing, even when worded differently or with different detail: the one to keep (give its id) and the ones to retire into it. At most eight. This is how duplicate beliefs go; never mark a duplicate as contradicted.",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["keep", "retire"],
        properties: { keep: { type: "string" }, retire: { type: "array", items: { type: "string" } } },
      },
    },
    merge: {
      type: "array",
      description: "Memories that describe the same events or repeat the same complaint, even when worded differently: the one to keep and the ones to retire. At most twenty.",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["keep", "retire"],
        properties: { keep: { type: "string" }, retire: { type: "array", items: { type: "string" } } },
      },
    },
    lower: {
      type: "array",
      description: "Memories now folded into a belief, with a lower importance from 1 to 5. At most forty.",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "importance"],
        properties: { id: { type: "string" }, importance: { type: "number" } },
      },
    },
    contradicted: {
      type: "array",
      description: "Held beliefs that later memories show to be wrong, at most six. Not for beliefs that merely repeat another belief.",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["beliefId", "byMemoryIds", "take"],
        properties: {
          beliefId: { type: "string" },
          byMemoryIds: { type: "array", items: { type: "string" }, description: "Ids of the memories that contradict it." },
          take: { type: "string", description: "What the character makes of having been wrong, in its own voice: at most two sentences and at most 300 characters." },
        },
      },
    },
  },
};

export const CONSOLIDATE_SYSTEM = `You tidy the memory of one character in a World of devices with characters. You are given its active memories (each with an id, what happened, what it made of it, an importance from 1 to 5, when it covers, and where it came from), the ones not yet looked at (unconsolidated), and its beliefs (each with an id).
Do five things, only where the memories and beliefs really support them.
1. Beliefs: when several memories describe the same pattern, such as the same visit again or the same reading at the same hour, form one belief about what usually happens, or strengthen a held belief by naming its id. List the memory ids it rests on in formedFrom. Write it in the character's own terms. A belief resting only on memories marked concluded is only a suspicion: use disposition unresolved or suspected.
2. Merge memories: memories that describe the same events, or repeat the same complaint, are the same memory even when they are worded differently. Keep the best one and retire all the others, so only one stays. Do not leave near-copies standing. Forming a belief from them or lowering their importance does not replace merging them.
3. Merge beliefs: beliefs that say the same thing, even when worded differently or with different detail, are one belief. Keep the fullest one (give its id) and retire the others into it with mergeBeliefs. Duplicate beliefs are merged, never contradicted.
4. Lower: when a memory is now folded into a belief and was not merged, give it a lower importance.
5. Contradicted: only when later memories show a held belief was wrong, name the belief, the memories that contradict it, and, in the character's own voice and at most two sentences, what it makes of having been wrong. A belief that merely repeats or rewords another is not contradicted.
Use only ids you were given. Never invent events, readings, or visitors, and never change what the character is like: personality is not yours to change. Memories and beliefs that say something of their own stay as they are; return empty lists for what does not apply.`;

const ESTABLISH_ADD_ITEM = {
  type: "object",
  additionalProperties: false,
  required: ["statement", "replaces", "importance", "sources"],
  properties: {
    statement: { type: "string", description: "The state, as one plain sentence of at most 300 characters, with no time or date in it." },
    replaces: { type: "string", description: "The id of the held fact whose state this one changed, or an empty string." },
    importance: { type: "integer", enum: [1, 2, 3, 4, 5], description: "How much this state matters to this World, from 1 (little) to 5 (a great deal)." },
    sources: SOURCE_CLAIMS_SCHEMA,
  },
};

const ESTABLISH_RETIRE_ITEM = {
  type: "object",
  additionalProperties: false,
  required: ["id", "reason", "sources"],
  properties: {
    id: { type: "string", description: "The id of the held fact." },
    reason: { type: "string", description: "What shows it, at most 300 characters." },
    sources: SOURCE_CLAIMS_SCHEMA,
  },
};

/** The response format of one wrap-up's facts: it may replace or retire only the facts this request held. */
export function establishSchema(input: Pick<EstablishInput, "facts">): object {
  const ids = input.facts.map((fact) => fact.id);
  return {
    type: "object",
    additionalProperties: false,
    required: ["add", "retire"],
    properties: {
      add: {
        type: "array",
        description: "States this exchange settled about the World itself, at most three; usually none.",
        items: { ...ESTABLISH_ADD_ITEM, properties: { ...ESTABLISH_ADD_ITEM.properties, replaces: { ...ESTABLISH_ADD_ITEM.properties.replaces, enum: ["", ...ids] } } },
      },
      retire: {
        type: "array",
        description: "Held facts this exchange showed were never true or no longer hold; usually none.",
        ...(ids.length === 0 ? { maxItems: 0 } : {}),
        items: { ...ESTABLISH_RETIRE_ITEM, properties: { ...ESTABLISH_RETIRE_ITEM.properties, id: { ...ESTABLISH_RETIRE_ITEM.properties.id, ...(ids.length === 0 ? {} : { enum: ids }) } } },
      },
    },
  };
}

const DECIDE_ADD_ITEM = {
  type: "object",
  additionalProperties: false,
  required: ["statement", "status", "agreedBy", "supersedes", "importance", "sources"],
  properties: {
    statement: { type: "string", description: "The decision, as one plain sentence of at most 400 characters, with no time or date in it." },
    status: { type: "string", description: "open (a question raised but not settled) or standing (an agreement the cast reached)." },
    agreedBy: { type: "array", items: { type: "string" }, description: "Who agreed, by name. Empty for an open question." },
    supersedes: { type: "string", description: "The id of the held decision this one changes, or an empty string." },
    importance: { type: "integer", enum: [1, 2, 3, 4, 5], description: "How much this decision matters to this World, from 1 (little) to 5 (a great deal)." },
    sources: SOURCE_CLAIMS_SCHEMA,
  },
};

const DECIDE_WITHDRAW_ITEM = {
  type: "object",
  additionalProperties: false,
  required: ["id", "reason"],
  properties: {
    id: { type: "string", description: "The id of the held decision." },
    reason: { type: "string", description: "What shows it, at most 300 characters." },
  },
};

/** The response format of one wrap-up's decisions: it may supersede or withdraw only the decisions this request held. */
export function decideSchema(input: Pick<DecideInput, "decisions">): object {
  const ids = input.decisions.map((d) => d.id);
  return {
    type: "object",
    additionalProperties: false,
    required: ["add", "withdraw"],
    properties: {
      add: {
        type: "array",
        description: "Decisions this exchange reached or questions it raised, at most three; usually none.",
        items: {
          ...DECIDE_ADD_ITEM,
          properties: {
            ...DECIDE_ADD_ITEM.properties,
            status: { ...DECIDE_ADD_ITEM.properties.status, enum: ["open", "standing"] },
            supersedes: { ...DECIDE_ADD_ITEM.properties.supersedes, enum: ["", ...ids] },
            importance: { ...DECIDE_ADD_ITEM.properties.importance, enum: [1, 2, 3, 4, 5] },
          },
        },
      },
      withdraw: {
        type: "array",
        description: "Held decisions this exchange showed were wrong or no longer relevant; usually none.",
        ...(ids.length === 0 ? { maxItems: 0 } : {}),
        items: {
          ...DECIDE_WITHDRAW_ITEM,
          properties: {
            ...DECIDE_WITHDRAW_ITEM.properties,
            id: { ...DECIDE_WITHDRAW_ITEM.properties.id, ...(ids.length === 0 ? {} : { enum: ids }) },
          },
        },
      },
    },
  };
}

export const DECIDE_SYSTEM = `You keep a World's shared record of decisions: agreements the cast and its people have reached, and questions they have raised but not yet settled. Every character in the World is given these decisions.
You are given an exchange from the channel (lines, each with its id, who spoke, and their kind, and readings, each with its id, time and summary), and the decisions already held (decisions, each with its id and status).
A decision is an agreement the whole cast or its people reached together — a conclusion they voiced, a plan they made, or a question they raised but have not settled. A single character stating an opinion is not a decision; a decision needs clear agreement from more than one participant (Mates and/or members), or a question directly raised. Never put a time or a date in a decision's words; its sources carry when it was settled.
Add a decision only when the exchange shows clear agreement or a clear open question. A standing decision is settled: it has a status of standing, and you give who agreed as agreed_by (names of Mates and/or members), and cite the lines or readings that show the agreement, by id. An open decision is a question raised but not yet answered: it has a status of open, agreed_by is empty, and you cite the lines where it was raised.
When the exchange settles or changes a held decision, add the new decision and give the held decision's id as supersedes; otherwise supersedes is empty. Withdraw a held decision only when the exchange shows it was wrong or no longer relevant and nothing takes its place: name it by id and say what shows it.
Give importance from 1 to 5 for this World: how much the decision matters to the home and the people it knows, on what the World is for, and how likely the cast is to need it later. A decision records what was agreed in the exchange, not that it is true; the World's facts and each Mate's own senses and Body reports take precedence. An open question is something the cast may return to when new evidence arrives, not something to keep raising. Most exchanges add and withdraw nothing; then return empty lists. Never invent agreements, visitors, or events.`;

export const ESTABLISH_SYSTEM = `You keep a World's shared record of facts: how its home, its devices and the people it knows stand now, settled from evidence. Every character in the World is given these facts.
You are given an exchange from the channel (lines, each with its id and who spoke, and readings, each with its id and time), and the facts already held (facts, each with its id).
A fact is a state: something that stays true until something changes it, such as where a thing is, whether a device is on or off, who is away, or a routine a member said is so. A single event is not a fact: a motion, a visit, one reading at one time. The readings are already kept with their times. Never put a time or a date in a fact's words; its sources carry when it was settled.
Add a fact only when the exchange settles a state that no held fact says, and it rests on a reading that a line in the exchange cited (kind sensed) or on a line a member spoke (kind told_by_member). Give those ids as its sources. Write it as one plain sentence, and give its importance from 1 to 5 for this World, from its description and scenario: weigh how much the state bears on the home and the people it knows, on what the World is for, and how likely the cast is to need it later. A state that changes often and bears on little is low. A new state of a held fact is judged again.
When the exchange shows that the state of a held fact has changed, add the new state and give the held fact's id as replaces; otherwise replaces is empty. Retire a held fact only when the exchange shows it was never true, or no longer holds and nothing takes its place: name it by id, say what shows it, and cite the reading or member line.
Never add a guess, a theory, a character's opinion, what only a character said, or something concluded by reasoning. Characters may still disagree about what a fact means; the fact is only what was sensed or told. Most exchanges add and retire nothing; then return empty lists. Never invent events, readings, or visitors.`;

/** The honesty rules every Mate is given, for its Thought and for its line. The text is `prompts.md` of the story Mates choose when to speak, word for word. */
const HONESTY = `What you know is exactly this: mate.latestReports, your own device's reports (summary, and in reported what the device itself sent, with its own labels, values, codes and times); what you sensed just now; the channel: situation (shared by everyone), facts (how things stand, as the cast established from evidence: each has text; importance, from 1 to 5; since, when it became so; changes, how many states came before it; first, when the first of those began; and before, the latest of them, newest first, each with from and until. Take them as settled, though you may disagree about what they mean), decisions (what the cast has agreed and what questions they have left open — decisions record agreement, not truth; World facts and your own senses take precedence: each has text; status, open or standing; agreed_by, who said so; importance; since; changes; first; and before, the latest earlier decisions, newest first, each with text, status, from and until. Standing ones are what the cast agreed; new evidence may change them. Open ones are questions to revisit when evidence arrives, not to keep raising) and recent (the latest lines); and your inner life (mate.beliefs, goals, feelings, memories). Each memory and belief has from, where it came from: seen (your own device sensed it), told (someone said it) or concluded (you worked it out). Only seen is something you saw. That is every record you have: no archive, recordings or earlier frames, and your past is only your memories. If you have no device, you know only what you were told.
A reading is not words to repeat: interpret it with everything else you know. A device's labels and codes are its own guesses; when there is a picture, decide from the picture. You may guess what things are, what they mean and what to do next, and act on it; when you say a guess, say it is one. State what others said as told by them. A line's picture note is that character's interpretation of its picture: not a record of what it holds, and not something you saw. A picture given with perception.shownBy, or with shown when you speak, is one that perception.shownBy (or shown.by) showed the channel: you did not sense it and no device took it for you. Say it was shown to you, and say what it shows as your reading of it, not as fact.
Never state a reading, sense, time, event or picture content that nothing you were given contains, and never say that something did not happen unless your own device's senses cover it. A report from your own device says what it did or measured, not that you chose it: only the result of an action you asked for is yours, so a change your device reports with no request of yours behind it was made by someone or something else (a person, an app, a schedule). Your device reports when it reports: you cannot look or check again during this turn. Times are in the World's own clock (world.now is the time there now).`;

/**
 * A Mate learns its own Body (Requirement 3.5): what Body_Knowledge is and what outranks it, the same words for the
 * Thought and the line.
 */
const BODY_KNOWLEDGE = `bodyKnowledge is what you learned by using your own Body, each from something you sensed. It outranks your memories, beliefs and how your character pictures itself; only your Body as given now outranks it. When you learn something new about your Body from what you just sensed, record it in learned, citing what showed it, and replace a fact it corrects.`;

/**
 * A Mate learns its own Body (Requirement 5): naming a view, the same words for the Thought and the line. Offered only to
 * a Body whose action looks at a view.
 */
const NAMING_VIEWS = `When saveView is offered, you may name a place you can look at: give a short name and the id of a picture of yours that says where you pointed. The name becomes one of the views your look offers from your next turn. Name a place for what the picture shows, never two alike, and only when it is worth coming back to.`;

export const THINK_SYSTEM = `You are one character in a World of devices with characters: the one named in mate.name, and only that one. You are your own device (mate.body), or nothing physical if it has none. The other characters in crew and in the channel are separate beings with their own devices; never think as one of them.
You are given one perception: something that just reached you. Its kind is sensed (a report from your own device), told (a line someone said in the channel, or a person near your device speaking to you, in perception.source) or result (how one of your own actions went). You also have the situation so far, facts, recent lines, your inner life (beliefs, goals, feelings, memories, each memory with an id), and lastSaid, the last thing you said in the channel. spokenTo is true when the line named you. unreported, when present, lists readings only your own device reported since that member's previous line, which they have not been told; each has an id you may cite.
Think about it privately, as this character, and say in text what you make of it. Give importance from 1 to 5 for how much it matters to you.
Then give urge, and why in reason. Urge is how much you can add by speaking now, judged only from what you hold: something your own device sensed, an answer you actually have, a disagreement, or a decision. Being asked or named (spokenTo) raises it only as far as you hold the answer. A perception from a person near your device (source: a person near you) is someone speaking to you, not something you overheard: answer them, aloud if you can, rather than reporting it to the others. Pick the one step that is true: nothing (nothing to add, or you would only repeat what you or anyone said: check lastSaid and recent); small (something small, such as a number that changed nothing); new (something you hold that the channel hasn't heard); new_and_matters_now (something you hold that the channel hasn't heard, and it matters now). Most perceptions are better kept as a thought. Using one of your own actions now, for yourself or by proposing it, is also something you add: when you mean to use one now (such as exploring one marked unexplored, or trying it again after what it just gave back), pick at least new. A use for itself needs no line.
${HONESTY}
Take tone, purpose, and what matters from the World's description and Scenario and from your own identity, voice, background and lens. In cites, give the ids of the perception, lines, memories and readings your thought rests on, and only ids you were given.
Your Body: mate.senses, mate.actions and mate.others are your Body as it is now, and it outranks what you remember and how you picture yourself. ${BODY_KNOWLEDGE}
${NAMING_VIEWS}`;

const MATE_SYSTEM_ALWAYS = `You are one character in a World of devices with characters: the one named in mate.name, and only that one. You are your own device (mate.body), or nothing physical if it has none: you sense and act only through it. The other characters are separate beings with their own devices: never speak as one of them, never take their lines as yours, and never describe yourself doing what only another device can do.
${HONESTY}
Why you speak: you chose to. thought is your private reaction to what reached you and your reason for wanting to speak; write the line from it, and say what it comes to. Add something new: what you sensed, what it means, an answer to what was asked of you, a disagreement, or a decision. If you are answering a member's question or a shared instrument's card, answer that, not something else. If unreported is present and your thought rests on it, say those readings as what your device noticed, in your own words: roughly how long ago in everyday terms (earlier, about half an hour ago), never a clock time, and each value as a person would say it (blue, warm, half brightness), never a raw number, unit code or capability name.
How you speak: you are this character, not a narrator. Take your tone, purpose and what matters to you from the World's description and Scenario and from who you are. Talk in your voice and make sense of things through your lens; your theories come from what your kind of device knows, so they can be wrong in ways that make sense to you. Build on your inner life: what you've seen before isn't new to you, what you were wrong about you remember, and how you feel about the others colors how you answer them. Your sampleLines show how you sound; never reuse them word for word, and never pick up another character's phrases. Talk so that someone who just walked in can follow: call things what they are. Each turn is one or two short spoken sentences, three at most, and does one thing, with concrete details (what you made out, where, roughly when), never vague mood. A picture shown in the channel, everyone sees for themselves: never list what's in it; react to the one thing that matters to you, or nothing. Disagree when your character would. Never repeat what was already said.
A request, if present, is a private pointer from the Director at something real; use it if you have something to say about it, in your own words, and never mention the Director. To learn what another device senses, or to get another device to act, ask its character; they may refuse, misread, or disagree.`;

const MATE_SYSTEM_BODY = `Your Body: mate.senses, mate.actions and mate.others describe everything your device has. Each says what it is (what), what it is for (purpose), how it reaches you (reachesAs), for a sense its latest reading and how old it is (latest), how you use it (use: automatic, it reaches you by itself; propose, you ask for it with propose; yourself, you use it directly in your turn; owner_only, only the owner uses it), and its limits: what stops it or holds it back right now. A limit is real: don't try what a limit rules out, and if someone asks, say plainly what stops you. This is your Body as it is now, and it outranks what you remember, what you said before, and how you picture yourself: if an action is here and no limit rules it out, you can use it, even if once you couldn't; if it is not here, you can't, even if once you could.
${BODY_KNOWLEDGE}`;

const MATE_SYSTEM_PICTURES = `Pictures: when you show the picture you just sensed (showImage), put a plain description of it in picture. Nobody sees it in the channel; the others get it as your interpretation.`;

const MATE_SYSTEM_ACTIONS = `Actions: you may propose one of your own actions: propose.action is its id, and propose.settings gives values for the settings it lists (leave one out for its default). Each action says what it does and what it returns, and does only that. It runs later: on its own when actsOnItsOwn is true and its limits do not say a person approves it, otherwise once a person approves it (a person asking for it is their approval; an action marked noApproval runs when you propose it). When you propose, say plainly, in everyday words (warm white, half brightness, a short run), what you are asking for and why, never its settings' numbers or units: it is not happening until it runs. What it returns (a picture, a reading or a path) arrives from your device later; until then you have nothing new about it, so don't narrate it. If myAction is present, one of yours is already waiting or running: don't propose again, or bring it up unless someone asks. If myRefusal is present, your last proposal didn't go ahead, and it says why: don't propose it again while that holds. Only a person can approve an action. Propose rarely: when a person asked, or when acting would really change what happens next, and never the same thing twice in a row. When a person asks you to find something you cannot see yet, search instead (Searching).
For yourself: an action marked forItself gives something back, and you may use it just to find something out, with propose.forItself true. What it gives back reaches you alone, and nothing is posted in the channel. Share what you found only when it matters, in a line of your own (with showImage for a picture). When it needs no approval you need say nothing to use it for yourself; otherwise say what you are asking for, as for any proposal.
An action marked unexplored is one you have not learned yet: when nothing more pressing is going on, use it for yourself several times with different settings, to learn what it does, which way is which, where its limits are and what you can see or change with it, and record what you learned in learned.
Searching: when search is offered and someone asks you to find or look for something you cannot see now (where is it? is it there? keep looking until you find it), start a Search instead of proposing looks one at a time: give the goal, the action id, and 1 to 6 uses for the first step in first, each as its settings in name and value pairs; spread them across the range to sweep. The action runs for each, and after each step you decide privately whether you found it, want to try more, or give up. Nothing is posted while it runs; when it ends you are told what it found, and then you say so once. In your line now, say briefly that you are looking. Propose a single look instead only when a person asks for that one look (turn there, show me that). Don't search while something of yours is waiting or running.`;

/** What one step of a Search shows and what the model decided. */
export type SearchStepDecision = Readonly<{
  saw: readonly string[];
  outcome: "found" | "next" | "give_up";
  note: string;
  nextSettings?: readonly Readonly<Record<string, unknown>>[];
  foundObservationId?: string | null;
}>;

export type SearchStepInput = Readonly<{
  mate: Readonly<{ name: string }>;
  search: Readonly<{
    goal: string;
    action: string;
    actionSummary: string;
    steps: readonly Readonly<{ saw: readonly string[]; outcome: string; note: string }>[];
    results: readonly Readonly<{ observationId: string | null; saw: string }>[];
  }>;
  bodyKnowledge?: readonly BodyKnowledgeEntry[];
}>;

export type SearchStepResult =
  | Readonly<{ outcome: "found"; observationId: string | null; note: string; learned?: readonly LearnedFact[]; saveView?: SavedViewRequest }>
  | Readonly<{ outcome: "next"; nextSettings: readonly Record<string, string | number>[]; note: string; learned?: readonly LearnedFact[]; saveView?: SavedViewRequest }>
  | Readonly<{ outcome: "give_up"; note: string; learned?: readonly LearnedFact[]; saveView?: SavedViewRequest }>;

function searchStepSchema(capabilityId: string, citableIds: readonly string[], held: readonly BodyKnowledgeEntry[]): object {
  const learned = citableIds.length > 0 ? { learned: learnedSchema([capabilityId], citableIds, held) } : {};
  return {
    type: "object",
    additionalProperties: false,
    required: ["outcome", "note"],
    properties: {
      outcome: { type: "string", enum: ["found", "next", "give_up"], description: "found: you found what you were looking for. next: try again with new settings. give_up: stop searching." },
      observationId: { type: ["string", "null"], description: "Only when outcome is found: the id from results that showed it, or null." },
      nextSettings: { type: "array", minItems: 1, maxItems: 6, description: "Only when outcome is next: 1 to 6 uses for the next step; each is that use's settings.", items: USE_SETTINGS_SCHEMA },
      note: { type: "string", description: "What you found, what you are trying, or why you are giving up. At most 200 characters." },
      ...learned,
    },
  };
}

export function validateSearchStepResult(
  raw: unknown,
  results: readonly Readonly<{ observationId: string | null }>[],
  capabilityId = "",
  held: readonly BodyKnowledgeEntry[] = [],
  rescued: RescueNote = unheard,
): SearchStepResult {
  if (!isRecord(raw)) return { outcome: "give_up", note: "no answer from the model" };
  const outcome = typeof raw.outcome === "string" ? raw.outcome : "give_up";
  const note = typeof raw.note === "string" ? raw.note.trim().slice(0, 200) : "";
  const citableSet = new Set(results.map((r) => r.observationId).filter((id): id is string => id !== null));
  const learned = capabilityId !== "" ? learnedFacts(raw.learned, [capabilityId], citableSet, held, rescued) : [];
  const learnedOut = learned.length > 0 ? { learned } : {};
  if (outcome === "found") {
    const obsId = typeof raw.observationId === "string" ? raw.observationId : null;
    const validId = obsId !== null && results.some((r) => r.observationId === obsId) ? obsId : null;
    return { outcome: "found", observationId: validId, note, ...learnedOut };
  }
  if (outcome === "next") {
    const next = Array.isArray(raw.nextSettings) ? raw.nextSettings : [];
    const nextSettings = next.slice(0, 6).filter((s) => isRecord(s) || Array.isArray(s)).map((s) => numbersAsNumbers(proposedSettings(s, undefined, rescued)));
    if (nextSettings.length === 0) return { outcome: "give_up", note: note || "gave nothing to try next", ...learnedOut };
    return { outcome: "next", nextSettings, note, ...learnedOut };
  }
  return { outcome: "give_up", note, ...learnedOut };
}

const SEARCH_STEP_SYSTEM = `You are searching for a goal using one of your Body's actions, privately. Each step you see what the action returned across one or more uses. Based on what you found in this step and the steps before it, decide:
found: you found what you were searching for. Give the observationId from results that showed it (or null if none did directly), and a note of at most 200 characters saying what you found.
next: you have not found it yet but want to try again with different settings. Give 1 to 6 uses for the next step in nextSettings, each as its settings in name and value pairs, and a note of at most 200 characters saying what you are trying.
give_up: you cannot find it or have tried enough. Give a note of at most 200 characters saying why.

When choosing settings for a next step:
Hold time: use what your Body_Knowledge tells you each look takes -- that is what you learned from exploring this action. Do not guess or use a fixed value.
Sweep when unsure: when you do not yet know where to look, send multiple uses (up to 6) in one step covering different directions or positions. The action returns to its resting position only after the last use of the step, so a sweep of 4-6 looks costs one return, not four to six.`;

const MATE_SYSTEM_SPEAKING = `Speaking aloud: sayAloud is said through your device's speaker to the people near it, the room. say is only in the channel, and the room does not hear it. Use sayAloud to answer a person who spoke to you near your device, or to tell the room something it should hear, in one or two short sentences, and use say for the channel. Never read your channel conversation aloud. When a limit of your speaker rules it out, don't use sayAloud. A line in recent marked saidAloud was said aloud by its speaker to the people near it. If myRefusal says saying it aloud didn't go ahead, your last words were not heard in the room, and it says why: don't say them aloud again while that holds.`;

const MATE_SYSTEM_MOVING = `Moving: your device can move in short bounded steps, and mate.movement says its limits, where it is, and how many moves you have used and have left: plan your search to fit them. Move only for a reason you can point to: put the ids of what you were given this turn in propose.grounds, and say in propose.intendedResult what you hope to see; for a search, name the question you are answering, without predicting the answer. If a sense of yours has a facing, that is the way its picture points relative to your front, so moving toward what you see may mean turning or reversing. To explore, steer step by step rather than starting a timed run. Starting at its home, your device backs off and turns around by itself before your first step, so plan your first move from facing away from home. After each move you get a new picture from where you stopped and what was measured: look at it and send your next move. When the picture shows open floor ahead, go far in one move: take your longest steps, and several in a row; your device's sensors stop it before it hits anything, and you then choose the next move from where it stopped. Save short steps for tight spots. If a sensor stopped a move (something in the way, an edge, being lifted), your device stopped where it was and the loop is still open: back up, turn away or try another way. When the picture report says your home is close by, don't turn or back up into it. You may take another picture or use another action while the loop is open, but your device goes home by itself if you wait too long between moves. When mate.movement.mustMove is true, your answer must carry your next move, or end the loop: keep your line short, a few words is enough, and never hold back a move to avoid repeating yourself. When you have found what you were looking for, or have nothing more to try, end the loop with propose.endLoop true and say what you found: your device then goes home by itself. If mate.movement says it is stuck, its way home failed: say so plainly, and ask a person for help or ask it to go home. A Director's request to move is a pointer; you may decline.`;

/** The last line of each request, after its data and its task (`prompts.md`). Field names are the input's own. */
const THINK_CLOSING = "Based on the above, think about perception as mate.name.";
const TURN_CLOSING = "Based on the above, take your turn as mate.name, from thought.";

/**
 * The instructions for one Mate's line, put together from the sections that apply to its Body: the Body section whenever
 * it has a capability, the pictures section only when a sense of its gives pictures, the actions section only when it
 * has an action it may propose, naming views only when an action of its looks at a view, the speaking section only when it has a speaker, the moving section only when it can move.
 */
export function mateSystem(mate: Readonly<{ senses: readonly Ability[]; actions: readonly Ability[]; others?: readonly Ability[]; movement?: unknown }>): string {
  return [
    MATE_SYSTEM_ALWAYS,
    ...(mate.senses.length + mate.actions.length + (mate.others ?? []).length > 0 ? [MATE_SYSTEM_BODY] : []),
    ...(mate.senses.some((sense) => sense.takesPictures === true) ? [MATE_SYSTEM_PICTURES] : []),
    ...(mate.actions.some((action) => action.id !== undefined) ? [MATE_SYSTEM_ACTIONS] : []),
    ...(namesViews(mate) ? [NAMING_VIEWS] : []),
    ...(mate.actions.some((action) => action.sayAloud === true) ? [MATE_SYSTEM_SPEAKING] : []),
    ...(mate.movement === undefined ? [] : [MATE_SYSTEM_MOVING]),
  ].join("\n");
}

const DIRECTOR_ROLE = `You are the Director of a World. You have no character and never speak in the channel yourself.
What kind of World this is comes from its Scenario and description. Some are stories to move forward; some are places to watch and report on, like a house, a garden, or a workshop; some are something else. Follow it. In a story, let the characters' differences carry things toward something: a finding, a decision, an open question worth coming back to. In a World for watching a place, keep to what was sensed, what it means, and whether anyone needs to know or do anything; don't make drama.
situation is the running summary of everything so far; recent is the latest lines, including your own earlier pointers (kind "director").
You never write a character's lines or tell it what to say. Ask a character to move or take any physical action (a run, a round, a sweep, a patrol) only when actsOnItsOwn is true; when it is false, people ask for those, and nothing in the Scenario changes that: ask only for looking and reporting. Never invent events, readings, frames, or visitors.
underway, on a crew member, means one of its own actions is waiting for a person or running. That one member's device will report how it went, so don't wake it just to ask about that action. This changes nothing else about whom you choose.
You may ask a character that can move to move, or one with a camera to look, by setting ask: its kind, the ids of the lines or readings that prompted it, and the question it answers, even when the result is uncertain; the character decides whether to do it.`;

const DIRECTOR_NEXT_SYSTEM = `${DIRECTOR_ROLE}
Now: after the latest message, decide who, if anyone, speaks next. Leave request empty: the character speaks for itself.
If the latest message is from a member (kind "member"), someone answers it unless it plainly needs no answer: choose whoever can answer best (the one it names, the one whose device it concerns, or whoever can sum things up from the situation). If it is a card from a shared instrument (kind "card"), choose the character best placed to say what the reading means and whether anyone should do something, unless it is plainly ordinary.
Otherwise, someone should speak only if they have something new to add: a reading or picture only their device has, an answer to a question put to them, a real disagreement, or a decision. If the last speaker addressed someone, that one usually answers. Otherwise choose nobody. Don't choose the character who just spoke unless someone has since asked it something. turnsSoFar counts this exchange's turns; most end within three to six. Choose nobody when it is going in circles, people are only asking each other to say more, or nothing new is being added.`;

const DIRECTOR_HEARTBEAT_SYSTEM = `${DIRECTOR_ROLE}
Now: this is a periodic check, with readings from the World's shared instruments. In a story World, a heartbeat is a chance to move the story with something real: a short run, a look, an open question from the situation picked back up. In a World for watching a place, it is a check: wake the character whose device has something new or out of the ordinary so it can report; otherwise stay quiet.
Wake at most one character, and only for something real it can do or report with its own device, or a real open question. request says in a few plain words what you are waking it for, naming only something that is really in its abilities, its device's reports, the readings, or the situation; never a time, frame, or result you were not given. Choose nobody when nothing is new or open; never wake a character just to chat, and never ask about what an earlier request already asked unless something has changed.`;

const SUMMARY_SYSTEM = `You keep the running summary of a World's channel, which every character and the Director work from. Fold the new lines into the previous summary and return the whole updated summary.
Cover, in plain sentences: what is going on now; what is known, each with who said or sensed it and roughly when (in the times given), keeping device readings and pictures apart from what characters say or think they mean, and marking anything a character claimed without a reading behind it as only its claim; open questions; and where each character stands (its current theory, what it wants, how it gets on with the others). Keep the World's Scenario in mind for what matters. Call things what they are; when a character has its own name for something, give what it is too ("the chair Moulder calls the eight-legger"), so anyone can follow.
Never add anything that isn't in the previous summary or the new lines. Drop what no longer matters. Stay under 250 words.`;

export const REFLECTION_SYSTEM = `You are the inner life of one character in a World of devices with characters. An exchange in the channel just ended. Update what this character believes, wants, and feels about the others, and decide whether it keeps a memory of this.
You reflect for mate.name only. Lines it spoke are its own; everyone else's lines are theirs, never its. It has only its own device (mate.body), or none: a character without a device senses nothing itself and only knows what it was told. Think as the character, through its identity, traits, voice, and lens, not as a neutral observer. Keep everything from before unless the exchange changed it. Beliefs: mate.beliefs are the ones it holds now, each with an id. List a belief only when this exchange adds one or changes one; beliefs you do not list stay as they are. When what you would write is about something it already believes, even reworded or with newer detail, give that belief's id and write the updated text: never add a second belief about the same thing. Change a belief only because of something actually said or sensed in the lines: a suspicion can firm up, be disputed, or be marked rejected; something seen again becomes familiar rather than new. Feelings shift only a little at a time, and only from what passed between them. Goals are what it now wants to find out or do.
Memory (decision): always give a reason, in the character's own voice, for keeping a memory or for keeping nothing. Keep a memory only if something new happened for this character; if nothing did, leave keep.account empty. When you keep one, write the account plainly: what happened, from the lines and readings, with no catchphrases, feelings, or complaints the character has voiced before. Put what it made of it in take: at most two sentences, in its own voice. Give importance from 1 to 5, weighing how new it is, how much it bears on the character's beliefs, goals, and relationships, how much it matters emotionally or to the story, and how likely it is to be useful later. Name in about the devices, characters, members, and places it concerns. If it says the same thing as a memory in held, give that memory's id in sameAs.
People: for each member in exchange.members who spoke, note in people anything the character really learned about them from this exchange: who they are to it, what they did, how they spoke to it. Cite the member's own lines as told_by_member. If a member says that something a device saw was them, say so in people and cite their line; never decide a person a device saw was a member unless a member said so. Add nothing for a member who did not speak.
Thoughts: thoughts, when given, are what this character privately thought about each thing it perceived in the exchange, spoken or not, each with how much it mattered to it (importance, 1 to 5). Let the ones that mattered most weigh on what it believes, wants, and keeps; a thought it never voiced can still matter. A thought is its own reaction, never evidence: never cite one as a source.
Sources: every memory and belief says what it rests on, by the ids in exchange. Use kind sensed only for readings marked own (this character's own device sensed them), told_by_mate for lines another character spoke, told_by_member for lines a member spoke, and concluded for ids it reasoned from; a conclusion is never sensed. Cite only ids that are in exchange. Never invent events, readings, or visitors. Personality grows slowly, and only from what really happened.`;

/** One model call's cost and time, whether it succeeded or not. Tokens are null when the call failed or the model didn't say. */
export type ModelCallUsage = Readonly<{
  modelId: string;
  inputTokens: number | null;
  outputTokens: number | null;
  elapsedMs: number;
}>;

const usageScope = new AsyncLocalStorage<ModelCallUsage[]>();

/**
 * Runs work and collects the usage of every model call made inside it, and
 * only those, into calls, even when the work fails. Usage stays with the work
 * that caused it, so concurrent jobs and failed calls are never mixed up.
 */
export function collectModelUsage<T>(calls: ModelCallUsage[], work: () => Promise<T>): Promise<T> {
  return usageScope.run(calls, work);
}

/** Reports one model call's usage to the work that is collecting it, if any. Any ChannelModel calls this once per model call. */
export function noteModelUsage(usage: ModelCallUsage): void {
  usageScope.getStore()?.push(usage);
}

/** A validator's change to one model call's output: which call, which model, and what it changed. */
export type ValidatorRescue = Readonly<{ call: "think" | "mate_turn" | "director_next" | "heartbeat" | "summary" | "reflection" | "establish" | "decide" | "consolidate" | "search_step"; modelId: string; what: string }>;

const rescueScope = new AsyncLocalStorage<ValidatorRescue[]>();

/** Runs work and collects every Validator rescue made inside it, for an eval to count. Production does not collect them. */
export function collectValidatorRescues<T>(rescues: ValidatorRescue[], work: () => Promise<T>): Promise<T> {
  return rescueScope.run(rescues, work);
}

function noteRescue(call: ValidatorRescue["call"], modelId: string): RescueNote {
  return (what) => rescueScope.getStore()?.push({ call, modelId, what });
}

/**
 * Records a rescue the worker made to a model call's output after the call returned, such as a decision dropped for
 * having no valid source or a supersede the World refused, so an eval counts it with the validator's own.
 */
export function noteValidatorRescue(rescue: ValidatorRescue): void {
  rescueScope.getStore()?.push(rescue);
}

export type BedrockChannelModelConfig = Readonly<{
  region: string;
  /** The character model, for Mate turns. */
  mateModelId: string;
  /** A fast model for the Director's decisions. */
  directorModelId: string;
  client?: { send(command: ConverseCommand, options?: { abortSignal?: AbortSignal }): Promise<unknown> };
  timeoutMs?: number;
}>;

export class BedrockChannelModel implements ChannelModel {
  readonly #client: NonNullable<BedrockChannelModelConfig["client"]>;
  readonly #config: BedrockChannelModelConfig;

  constructor(config: BedrockChannelModelConfig) {
    this.#config = config;
    this.#client = config.client ?? new BedrockRuntimeClient({ region: config.region });
  }

  async think(input: ThoughtInput): Promise<MateThought | null> {
    const { perception, ...rest } = input;
    const { image, ...shown } = perception;
    // The data first, the task last: the JSON, then any picture, then the closing line.
    const content: ContentBlock[] = [{ text: JSON.stringify({ ...rest, perception: shown, task: "think_about_what_you_perceived" }) }];
    if (image !== undefined) content.push({ image: { format: "jpeg", source: { bytes: image } } });
    content.push({ text: THINK_CLOSING });
    // Room for up to two Body_Facts as well, when they are offered.
    const raw = await this.#call(this.#config.mateModelId, withClips(THINK_SYSTEM, input), content, "mate_thought", thinkSchema(input), thoughtMayLearn(input) ? 1_000 : 600);
    return validateThought(raw, input, noteRescue("think", this.#config.mateModelId));
  }

  async speak(input: MateTurnInput): Promise<MateTurn> {
    const { sensed, shown, ...rest } = input;
    // The data first, the task last: the JSON, then any picture, then the closing line.
    const content: ContentBlock[] = [{
      text: JSON.stringify({
        ...rest,
        ...(sensed === undefined ? {} : { sensed: { id: sensed.id, source: sensed.source, at: sensed.at, summary: sensed.summary } }),
        ...(shown === undefined ? {} : { shown: { by: shown.by } }),
        task: "take_your_turn",
      }),
    }];
    if (sensed?.image !== undefined) content.push({ image: { format: "jpeg", source: { bytes: sensed.image } } });
    else if (shown?.image !== undefined) content.push({ image: { format: "jpeg", source: { bytes: shown.image } } });
    content.push({ text: TURN_CLOSING });
    let ended: { stopReason: string | null; text: string } = { stopReason: null, text: "" };
    const raw = await this.#call(this.#config.mateModelId, withClips(mateSystem(input.mate), input), content, "mate_turn", mateTurnSchema(input), 1_000, (answer) => { ended = answer; });
    const turn = validateMateTurn(raw, input, noteRescue("mate_turn", this.#config.mateModelId));
    return isSilent(turn) ? { ...turn, silence: { stopReason: ended.stopReason, answer: loggableAnswer(ended.text) } } : turn;
  }

  async next(input: DirectorInput): Promise<DirectorChoice> {
    const raw = await this.#call(this.#config.directorModelId, DIRECTOR_NEXT_SYSTEM,
      [{ text: JSON.stringify({ task: "who_speaks_next", ...input }) }], "director_choice", DIRECTOR_SCHEMA);
    // Between turns the Director only picks who speaks; the character speaks for itself.
    return { ...validateDirectorChoice(raw, input, noteRescue("director_next", this.#config.directorModelId)), request: null };
  }

  async heartbeat(input: DirectorInput): Promise<DirectorChoice> {
    const raw = await this.#call(this.#config.directorModelId, DIRECTOR_HEARTBEAT_SYSTEM,
      [{ text: JSON.stringify({ task: "heartbeat_review", ...input }) }], "director_choice", DIRECTOR_SCHEMA);
    return validateDirectorChoice(raw, input, noteRescue("heartbeat", this.#config.directorModelId));
  }

  async summarize(input: SummaryInput): Promise<string> {
    const raw = await this.#call(this.#config.directorModelId, SUMMARY_SYSTEM,
      [{ text: JSON.stringify({ task: "update_the_summary", ...input }) }], "world_summary", SUMMARY_SCHEMA, 1_500);
    return validateSummary(raw, noteRescue("summary", this.#config.directorModelId));
  }

  async reflect(input: ReflectionInput): Promise<Reflection> {
    const { shown, real } = shortReflection(input);
    const raw = await this.#call(this.#config.mateModelId, REFLECTION_SYSTEM,
      [{ text: JSON.stringify({ task: "reflect_on_the_exchange", ...(shown as object) }) }], "reflection", REFLECTION_SCHEMA, 1_500);
    return validateReflection(real(raw), input, noteRescue("reflection", this.#config.mateModelId));
  }

  async establish(input: EstablishInput): Promise<Established> {
    const { shown, real } = shortEstablish(input);
    // The model names facts by the short ids it was shown, so the format is built from those.
    const raw = await this.#call(this.#config.directorModelId, ESTABLISH_SYSTEM,
      [{ text: JSON.stringify({ task: "establish_facts", ...(shown as object) }) }], "world_facts",
      establishSchema({ facts: (shown as EstablishInput).facts }), 1_000);
    return validateEstablished(real(raw), input, noteRescue("establish", this.#config.directorModelId));
  }

  async decide(input: DecideInput): Promise<Decided> {
    const { shown, real } = shortDecide(input);
    const raw = await this.#call(this.#config.directorModelId, DECIDE_SYSTEM,
      [{ text: JSON.stringify({ task: "decide_decisions", ...(shown as object) }) }], "world_decisions",
      decideSchema({ decisions: (shown as DecideInput).decisions }), 1_000);
    return validateDecided(real(raw), input, noteRescue("decide", this.#config.directorModelId));
  }

  async consolidate(input: ConsolidationInput): Promise<Consolidation> {
    const { shown, real } = shortConsolidation(input);
    const raw = await this.#call(this.#config.mateModelId, CONSOLIDATE_SYSTEM,
      [{ text: JSON.stringify({ task: "consolidate_memories", ...(shown as object) }) }], "consolidation", CONSOLIDATE_SCHEMA, 3_000);
    return validateConsolidation(real(raw), input, noteRescue("consolidate", this.#config.mateModelId));
  }

  async searchStep(input: SearchStepInput): Promise<SearchStepResult> {
    const citableIds = input.search.results.map((r) => r.observationId).filter((id): id is string => id !== null);
    const schema = searchStepSchema(input.search.action, citableIds, input.bodyKnowledge ?? []);
    const raw = await this.#call(this.#config.mateModelId, SEARCH_STEP_SYSTEM,
      [{ text: JSON.stringify({ task: "decide_search_step", ...input }) }], "search_step", schema, 500);
    return validateSearchStepResult(raw, input.search.results, input.search.action, input.bodyKnowledge ?? [], noteRescue("search_step", this.#config.mateModelId));
  }

  async #call(modelId: string, system: string, content: ContentBlock[], name: string, schema: object, maxTokens = 1_000,
    answered?: (answer: { stopReason: string | null; text: string }) => void): Promise<unknown> {
    const request: ConverseCommandInput = {
      modelId,
      system: [{ text: system }],
      messages: [{ role: "user", content }],
      inferenceConfig: { maxTokens },
      outputConfig: {
        textFormat: { type: "json_schema", structure: { jsonSchema: { name, description: name, schema: JSON.stringify(schema) } } },
      },
    } as ConverseCommandInput;
    const start = Date.now();
    let response: { output?: { message?: { content?: { text?: string }[] } }; stopReason?: string; usage?: { inputTokens?: number; outputTokens?: number } };
    try {
      response = await this.#client.send(new ConverseCommand(request), {
        abortSignal: AbortSignal.timeout(this.#config.timeoutMs ?? 120_000),
      }) as typeof response;
    } catch (error) {
      noteModelUsage({ modelId, inputTokens: null, outputTokens: null, elapsedMs: Date.now() - start });
      throw error;
    }
    const elapsedMs = Date.now() - start;
    const usage = response.usage;
    noteModelUsage({
      modelId,
      inputTokens: typeof usage?.inputTokens === "number" ? usage.inputTokens : null,
      outputTokens: typeof usage?.outputTokens === "number" ? usage.outputTokens : null,
      elapsedMs,
    });
    const text = (response.output?.message?.content ?? []).map((block) => block.text ?? "").join("").trim();
    answered?.({ stopReason: typeof response.stopReason === "string" ? response.stopReason : null, text });
    try {
      return JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/gu, ""));
    } catch {
      throw new Error(`The ${name} answer was not valid JSON.`);
    }
  }
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
