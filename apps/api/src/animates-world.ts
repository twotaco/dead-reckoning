import { isOlderVersion, PAN_TILT_GATEWAY_VERSION, servedGatewayVersion } from "./gateway-version.js";
import type {
  ChannelMessageRecord,
  ConnectionProtocolRecord,
  DeviceActionSummary,
  DeviceTrigger,
  TenantRepositories,
  TenantTransactionRunner,
  TimelineRecord,
  VerifiedPrincipalContext,
  WorkspaceSnapshot,
} from "@dead-reckoning/postgres";

import { parseWorldTheme, SPEECH_VOICES } from "@dead-reckoning/application";
import { actionEntryOf, splitReason, type ActionEntry } from "@dead-reckoning/domain";
import { isImageId, publicClipPath, publicImagePath, publicStillPath, themeView, type SkinImage, type SkinImageStore, type ThemeView } from "./skin-images.js";

import type { MissionControlView } from "./mission-control.js";
import type { EpisodeMedia } from "./episodes.js";

export type ConnectionType = "direct" | "vendor_cloud" | "local_bridge";
export type CapabilityStatus = "available" | "unverified" | "unavailable" | "not_connected";
type Kind = "sense" | "action";

export type WorldView = Readonly<{
  /** The World's id and its fixed address name (/worlds/<slug>). */
  worldId: string;
  worldSlug: string;
  /** The World's own time zone (IANA), for showing its times as its day runs; null when none is known. */
  timeZone: string | null;
  /** A board's voice: the voices a Mate's lines may be said aloud in. */
  speechVoices?: readonly string[];
  platform: Readonly<{ name: string; tagline: string }>;
  /** The world's skin, or null for the default look. */
  theme: ThemeView | null;
  worlds: readonly Readonly<{
    id: string;
    name: string;
    status: "live" | "planned";
    featured: boolean;
    route: string | null;
    summary: string;
  }>[];
  smallWorld: Readonly<{
    name: string;
    description: string;
    mates: readonly Readonly<{
      id: string;
      name: string;
      identitySummary: string;
      traits: readonly string[];
      /** 0.5 (quiet) to 1.5 (chatty). */
      talkativeness: number;
      /** A board's voice: the voice its lines are said aloud in, or null for the default. */
      speechVoice?: string | null;
      /** Its voice, background and sample lines for the Mate page; null for the public. */
      character?: Readonly<{ voice: string; background: string; sampleLines: readonly string[] }> | null;
      /** The device this Mate is, or null while its Body is not connected. */
      bodyDeviceId: string | null;
      /** Where the Mate's portrait loads from, or null when it has none. */
      portraitUrl: string | null;
    }>[];
    devices: readonly Readonly<{
      id: string;
      alias: string;
      placement: string;
      model: Readonly<{ id: string; manufacturer: string; model: string; category: string; connection: ConnectionType | null }>;
      /** Further registry parts the device is built from. */
      parts: readonly Readonly<{ id: string; manufacturer: string; model: string }>[];
      /** The Mate that is this device, or null for a Shared Tool. */
      mateId: string | null;
      /** Paused by the owner: it wakes no one, nothing acts through it, and its Mate sleeps. */
      paused: boolean;
      capabilities: readonly Readonly<{
        name: string; kind: Kind; summary: string; status: CapabilityStatus; detail: string;
        /** The owner's On or Off for an action; true for a sense. */
        enabled: boolean;
        /** The device's own time of its latest Reading, or null if it has none. */
        readingAt: string | null;
        /** True when the device gave no time of its own: readingAt is when it was read, and is never called old. */
        readingTimeUnknown: boolean;
        /** From the registry: a Control marked sensitive starts Off, and an event is a moment, not a state. */
        sensitive: boolean;
        reports: "state" | "event";
        /** For an action: what its registry entry says (label, what it does, its settings and what it returns). */
        action?: ActionEntry;
        /** For a sense: its group on the card, from the registry entry. */
        card?: CardEntry;
        /** The owner hid this sense: the card lists it under Hidden senses and no Mate is given it. */
        hidden: boolean;
        /** The owner's one choice for it: hidden first (Not on this device), then the switch (Not using). */
        use: "in_use" | "not_using" | "not_on_device";
        /** What it does, in up to three plain verbs, from its registry entry; empty for a battery or status reading. */
        verbs: readonly string[];
        /** The value of its latest Observation, for a group row; null when there is none. */
        latestValue: string | null;
      }>[];
      /** Whether the card shows its capabilities as they are: a board's device is active, a Gateway's device is reachable and has passed a check. */
      connected: boolean;
      /** When the device last sent an Observation, or null if it never has. */
      lastReportedAt: string | null;
      /** The board it runs from, when one is paired. */
      board: Readonly<{
        name: string | null;
        online: boolean;
        lastSeenAt: string | null;
        /** Where to open its terminal, as it reported when pairing; owners only. */
        reach: Readonly<{ host: string; login: string | null }> | null;
        /** A different board that paired while this one was online, waiting for the owner; owners only. */
        held: Readonly<{ name: string | null; host: string | null; since: string }> | null;
      }> | null;
      /** What that board found on it; owners only. */
      found: FoundParts | null;
      /** The Gateway that reaches it, in place of a board. */
      gateway?: GatewayLink | null;
      /** The latest physical action on it (Try it, or a Mate's); members only. */
      lastAction?: DeviceActionView | null;
      /**
       * Pass on readings that changed: each capability on it with a trigger, what it watches for, the registry's default
       * and the owner's setting; members only, and never in the public view.
       */
      triggers?: readonly DeviceTrigger[];
      /** Steer gateway cameras: where a device that turns may look; null for any other device. */
      steering?: SteeringView | null;
      /** A board's voice and sense of motion: speaking and listening on a device with a speaker or microphones; null otherwise, and for the public. */
      voice?: VoiceView | null;
      /** A Mate learns its own Body: what its Mate has learned about it, newest first; null for a device with no Mate, and for the public. */
      bodyKnowledge?: readonly BodyFactView[] | null;
      /** A Mate searches with its Body: all Searches on this device, newest first; null for a device with no Mate, and for the public. */
      bodySearch?: readonly BodySearchView[] | null;
    }>[];
    timeline: readonly TimelineEntry[];
    /**
     * Whether this reader sees the Channel: always for a member; for a visitor, only while the owner has made it public
     * (Choose when the Channel is public, Requirement 3.1).
     */
    channelPublic: boolean;
    /** The World's Channel, oldest first. */
    channel: readonly ChannelEntry[];
    /** The World's people: each member who chose a name here, with their portrait. */
    people: readonly PersonView[];
    episodes: readonly PublicEpisode[];
  }>;
  registry: readonly Readonly<{
    id: string;
    manufacturer: string;
    model: string;
    category: string;
    /** The short type the registry filters by. */
    type: string;
    connection: ConnectionType | null;
    connectionDetail: string;
    /** Ways to connect, such as Wi-Fi through the gateway or a serial cable from a board. */
    connections: readonly Readonly<{ via: string; summary: string; reachedBy?: readonly string[]; protocol?: string }>[];
    capabilities: readonly Readonly<{
      name: string; kind: Kind; summary: string;
      command?: Readonly<{ code: string; value: unknown }>; sensitive?: boolean; reports?: "state" | "event"; action?: ActionEntry;
      /** What it does, in up to three plain verbs; empty for a battery or status reading. */
      verbs?: readonly string[];
    }>[];
    notes: string;
    origin: "curated" | "proposed";
    /** Capabilities that passed a test on at least one real device. */
    provenCapabilities: number;
  }>[];
  /** The protocols a Gateway can speak, from the registry. */
  protocols?: readonly ConnectionProtocolRecord[];
}>;

/** A read capability's place on the card, copied from its registry entry. */
export type CardEntry = Readonly<{ group?: string; groupLabel?: string; method?: string; more?: boolean }>;

/** The Gateway that reaches a device, as the device's card shows it. */
export type GatewayLink = Readonly<{
  id: string;
  name: string;
  /** Seen within the last 10 minutes. */
  online: boolean;
  lastSeenAt: string | null;
  /** The Gateway doesn't speak the protocol, at the version, its device's model needs. */
  needsUpdate: boolean;
  /** The program version the Gateway last reported for this device, or null when it reported none. */
  version: string | null;
  /** Animates offers a newer program than the one the Gateway last reported. */
  updateAvailable: boolean;
  /** Steer gateway cameras: the device turns, and the Gateway's reported program is older than the first that turns one. */
  turnsNeedUpdate?: boolean;
}>;

/** Steer gateway cameras: a device that turns to saved views or a free position, as its card and page show it. */
/** A board's voice: what the card shows of a device's speaker and microphones, and the owner's settings for them. */
export type VoiceView = Readonly<{
  /** The device has a speaker (an action that does `speak`), and its capability's name. */
  speaker: string | null;
  /** The device has microphones (a read marked heard), and its capability's name. */
  microphones: string | null;
  /** Listening as it is now: off until the owner turns the listen capability on, then by button or all the time. */
  listening: "off" | "button" | "always";
  /** The owner's chosen mode, kept while listening is off. */
  mode: "button" | "always";
  keepAudio: boolean;
  quietFrom: string | null;
  quietTo: string | null;
  /** The latest line the board was to say aloud and did not, with why; null when the last one played or none has. */
  lastFailed: Readonly<{ at: string; reason: string }> | null;
}>;

export type SteeringView = Readonly<{
  /** The device's Saved_Views. */
  views: readonly Readonly<{
    id: string; name: string; pan: number; tilt: number;
    /** Saved from a still, or read from one of the camera's own presets (named `presetName` there). */
    source: "still" | "camera_preset"; presetName: string | null;
    /** The still it was saved from, when there is one. */
    stillUrl: string | null;
    /** A Mate learns its own Body: the display name of the Mate that named it, when a Mate did. */
    namedBy?: string;
  }>[];
  /** The range the owner allows for each ownerRange setting. */
  ranges: readonly Readonly<{ capability: string; setting: string; smallest: number; largest: number }>[];
  /** Where it last read it points, from its position reading; null before the first. */
  position: Readonly<{ pan: number; tilt: number }> | null;
  /** When it was last read to have moved on its own, or null. */
  lastOwnMoveAt: string | null;
  /** It moved on its own in the last 24 hours (its maker's patrol or tracking), so a view a Mate asks for will not last. */
  movesOnItsOwn: boolean;
  /** Its latest stills that say where it pointed, newest first: each can be saved as a view. */
  recentStills: readonly Readonly<{ observationId: string; at: string; pan: number; tilt: number; url: string }>[];
}>;

/** One thing a device's Mate has learned about its Body and still holds, as its device page shows it. */
export type BodyFactView = Readonly<{
  id: string;
  /** The capability it is about, by name, and as the device page names it. */
  capability: string;
  label: string;
  /** The Mate's own words. */
  fact: string;
  learnedAt: string;
  /** The first picture among the Observations it cites, when one has one. */
  pictureUrl: string | null;
}>;

/** One Search a Mate ran with this device, for the device page activity list. */
export type BodySearchView = Readonly<{
  id: string;
  mateId: string;
  goal: string;
  status: string;
  endedReason: string | null;
  uses: number;
  startedAt: string;
  endedAt: string | null;
}>;

/**
 * A capability as a Body_Fact's heading: the first sentence of its summary without the full stop, as "What it can do"
 * names it; its name when the registry no longer gives it.
 */
function factLabel(name: string, definition: Readonly<{ summary?: unknown }> | undefined): string {
  const summary = typeof definition?.summary === "string" ? definition.summary.trim() : "";
  const first = (/^.*?[.!?](?=\s|$)/u.exec(summary)?.[0] ?? summary).replace(/[.\s]+$/u, "");
  return first === "" ? name : first.charAt(0).toUpperCase() + first.slice(1);
}

/** A device turns when one of its actions takes a view or a setting limited by the owner (Steer gateway cameras). */
export function steersByView(definitions: readonly unknown[]): boolean {
  return definitions.some((definition) => Object.values(actionEntryOf(definition)?.settings ?? {})
    .some((setting) => setting.type === "view" || (setting.type === "number" && setting.ownerRange === true)));
}

const OWN_MOVE_MS = 24 * 3_600_000;

/**
 * A board's voice: the card's view of a device's speaker and microphones, found by what their registry entries say (an
 * action that does `speak`, a read marked `"heard": true`), never by a model's name; null for a device with neither.
 */
export function voiceView(
  device: WorkspaceSnapshot["devices"][number],
  defined: readonly Readonly<{ name: string; kind?: unknown; action?: unknown; heard?: unknown }>[],
  capabilities: readonly WorkspaceSnapshot["capabilities"][number][],
): VoiceView | null {
  const present = (name: string) => capabilities.find((capability) => capability.name === name && capability.hidden !== true);
  const speaker = defined.find((item) => actionEntryOf(item)?.do === "speak" && present(item.name) !== undefined)?.name ?? null;
  const microphones = defined.find((item) => item.kind === "read" && item.heard === true && present(item.name) !== undefined)?.name ?? null;
  if (speaker === null && microphones === null) return null;
  const settings = device.voice?.settings ?? {};
  const mode = settings.listening === "always" ? "always" as const : "button" as const;
  const listening = microphones !== null && present(microphones)?.ownerEnabled === true ? mode : "off" as const;
  const last = device.voice?.lastSpoken ?? null;
  return {
    speaker, microphones, listening, mode,
    keepAudio: settings.keepAudio === true,
    quietFrom: settings.quietFrom ?? null,
    quietTo: settings.quietTo ?? null,
    // A line the owner's own switch cancelled did not fail; one the board didn't take or couldn't play did.
    lastFailed: last === null || last.commandStatus === "sent" || (last.blockedReason ?? "").startsWith("the owner") ? null
      : { at: last.at, reason: sentenceOf(last.blockedReason ?? last.summary ?? "It wasn't played.") },
  };
}

function sentenceOf(text: string): string {
  const trimmed = text.trim();
  const capital = trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
  return /[.!?]$/u.test(capital) ? capital : `${capital}.`;
}

function steeringView(
  steering: NonNullable<WorkspaceSnapshot["devices"][number]["steering"]> | undefined,
  definitions: readonly Readonly<{ name: string; kind?: string; action?: unknown }>[],
  latest: (capability: string) => string | null,
  stillPath: (mediaId: string) => string,
  now: Date,
): SteeringView | null {
  if (!steersByView(definitions)) return null;
  // The reading every turning action expects is where the device points.
  const reading = definitions.map((definition) => actionEntryOf(definition)?.expect?.reading).find((name) => name !== undefined);
  let position: SteeringView["position"] = null;
  try {
    const value: unknown = reading === undefined ? null : JSON.parse(latest(reading) ?? "null");
    if (typeof value === "object" && value !== null && typeof (value as { pan?: unknown }).pan === "number"
      && typeof (value as { tilt?: unknown }).tilt === "number") {
      position = { pan: (value as { pan: number }).pan, tilt: (value as { tilt: number }).tilt };
    }
  } catch {
    position = null;
  }
  const lastOwnMoveAt = steering?.lastOwnMoveAt ?? null;
  return {
    views: (steering?.views ?? []).map((view) => ({
      id: view.id, name: view.name, pan: view.pan, tilt: view.tilt, source: view.source, presetName: view.presetName,
      stillUrl: view.stillMediaId === null ? null : stillPath(view.stillMediaId),
      ...(view.namedBy === undefined ? {} : { namedBy: view.namedBy }),
    })),
    ranges: steering?.ranges ?? [],
    position,
    lastOwnMoveAt,
    movesOnItsOwn: lastOwnMoveAt !== null && now.getTime() - Date.parse(lastOwnMoveAt) < OWN_MOVE_MS,
    recentStills: (steering?.recentStills ?? []).map((still) => ({
      observationId: still.observationId, at: still.at, pan: still.pan, tilt: still.tilt, url: stillPath(still.mediaId),
    })),
  };
}

type ModelLabel = Readonly<{ id: string; manufacturer: string; model: string }>;

export type FoundParts = Readonly<{
  reportedAt: string;
  /** True until the owner confirms this set of parts. */
  needsConfirming: boolean;
  parts: readonly Readonly<{
    model: ModelLabel | null;
    /** Models it could be, for the owner to choose. */
    candidates: readonly ModelLabel[];
    description: string;
    checks: readonly Readonly<{ summary: string; ok: boolean; result: string; reason?: "unreachable" | "login" }>[];
  }>[];
}>;


/** What a settled outcome rests on, for the owner to check (Classify outcomes from post-action evidence, Requirement 7). */
export type OutcomeEvidenceView = Readonly<{
  /** Why the outcome is what it is, in plain words. */
  reason: string;
  /** For an inconclusive outcome: what would have settled it. */
  missing: string | null;
  /** The Observations it cites: which reading, when it was taken, and what it said. */
  cited: readonly Readonly<{ reading: string; at: string; summary: string | null }>[];
}>;

/** The evidence behind an action's settled outcome, or null before it is settled. */
export function outcomeEvidenceView(action: DeviceActionSummary): OutcomeEvidenceView | null {
  if (action.reason === null) return null;
  return {
    ...splitReason(action.reason, action.outcome),
    cited: action.cited.map((cited) => ({ reading: cited.capability, at: cited.at, summary: cited.summary })),
  };
}

/** Where a device's latest physical action stands, in words the card can show. */
export type DeviceActionView = Readonly<{
  id: string;
  capability: string;
  requestedBy: "mate" | "owner";
  state: "waiting" | "running" | "done" | "lapsed";
  outcome: "successful" | "failed" | "inconclusive" | null;
  summary: string;
  at: string;
  /** What the settled outcome rests on; null until it is settled. */
  evidence: OutcomeEvidenceView | null;
}>;

/** What the continuity endpoint returns for one Mate. */
export type MateContinuityView = Readonly<{
  thoughts: readonly Readonly<{ text: string; reason: string; spoke: boolean; at: string; }>[];
  beliefs: readonly Readonly<{ summary: string; disposition: string; reason: string; }>[];
  relationships: readonly Readonly<{ otherName: string; summary: string; reason: string; }>[];
  people: readonly Readonly<{ name: string; learned: readonly string[]; }>[];
  memories: readonly Readonly<{ title: string; createdAt: string; }>[];
  embodiment: Readonly<{ label: string; status: "available" | "unavailable" | "unverified"; reason: string; }>;
  actions: readonly Readonly<{
    capability: string; state: DeviceActionView["state"]; outcome: DeviceActionView["outcome"];
    summary: string; at: string;
  }>[];
}>;

export function deviceActionView(action: DeviceActionSummary): DeviceActionView {
  const response = action.response ?? {};
  const said = typeof response.summary === "string" ? response.summary : null;
  const run = action.label;
  const [state, summary]: [DeviceActionView["state"], string] =
    action.approvalStatus === "expired" || action.approvalStatus === "rejected"
      ? ["lapsed", action.blockedReason === null ? "It didn't run." : `It didn't run: ${action.blockedReason}.`]
      : action.finishedAt !== null
        ? ["done", said ?? (action.outcome === "successful" ? "It worked." : action.outcome === "failed" ? "It didn't work." : "Not sure it worked.")]
        : action.commandStatus === "claimed"
          ? ["running", `The board is doing ${run}.`]
          : ["waiting", `Waiting for the board to pick up ${run}.`];
  return {
    id: action.id, capability: action.capability, requestedBy: action.requestedBy,
    state, outcome: action.outcome, summary, at: action.finishedAt ?? action.createdAt, evidence: outcomeEvidenceView(action),
  };
}

/** A board that reported within this long is online; it reports every five minutes. */
const ONLINE_MS = 12 * 60_000;

/** A Gateway asks for its devices every five minutes, so one seen in the last ten is online. */
export const GATEWAY_ONLINE_MS = 10 * 60_000;

/** One of a World's people, as the Channel and the Crew list show them. */
export type PersonView = Readonly<{
  userId: string;
  displayName: string;
  /** Where their portrait loads from, or null when they have none. */
  portraitUrl: string | null;
}>;

export type ChannelEntry = Readonly<{
  id: string;
  /** Its place in the Channel; the earlier-lines read takes the lines before it. */
  sequence: number;
  at: string;
  /** Mate speech, a member, the Director's direction, or a device card. */
  kind: "mate" | "member" | "director" | "card";
  speaker: string;
  mateId: string | null;
  /** The member who said it, on a member's line; null on any other. */
  senderUserId: string | null;
  /** The words; empty on a member's line that only shows a picture. */
  text: string;
  addressedTo: readonly string[];
  wake: "trigger" | "mention" | "member" | "heartbeat" | "director" | "none";
  showedPicture: boolean;
  /** The picture it showed (a Mate's still or a member's picture), when it showed one. */
  pictureUrl: string | null;
  /** The URL path for the first available clip in this entry's mediaIds, or null when none. */
  clipUrl: string | null;
  /** An action this message proposed, and where it stands; members only. */
  proposal?: ProposalView | null;
  /**
   * The public view of a Mate line's action once it is past approval: what it did and how it went, and nothing more.
   * Only in the public view; members read `proposal`.
   */
  action?: PublicActionView | null;
  /**
   * The id the reader's browser gave the line, so it knows its own line once stored; null when it gave none. Only in
   * the member view, and only on the reader's own lines: never in the public view or on anyone else's line.
   */
  clientId?: string | null;
  /** A Mate knows its Body: true on a Mate's words said aloud through its Body's speaker; absent on any other line. */
  saidAloud?: true;
}>;

/** A Mate's proposed action in the Channel. */
export type ProposalView = Readonly<{
  actionId: string;
  /** What it would do, e.g. "a 45-second run, then back to the dock". */
  what: string;
  state: "waiting_for_approval" | "approved" | "running" | "done" | "declined" | "lapsed";
  outcome: "successful" | "failed" | "inconclusive" | null;
  summary: string;
  /** The picture the device sent back for it, once one is linked. */
  pictureUrl: string | null;
  /** What the settled outcome rests on; null until it is settled. */
  evidence: OutcomeEvidenceView | null;
  /** Steer gateway cameras: for a look at a saved view, the still that view was saved from, so the approver sees where. */
  viewPictureUrl?: string | null;
}>;

/** A Mate's action as the public sees it: no evidence, summary, command, pictures or id. */
export type PublicActionView = Readonly<{
  what: string;
  state: Exclude<ProposalView["state"], "waiting_for_approval">;
  outcome: ProposalView["outcome"];
}>;

/** The public view of an action; null while it waits for approval, since visitors don't see requests. */
export function publicActionView(action: DeviceActionSummary): PublicActionView | null {
  const { what, state, outcome } = proposalView(action);
  return state === "waiting_for_approval" ? null : { what, state, outcome };
}

/** The public actions of the Mate lines among these, by line. */
export async function publicActionsOf(
  lines: readonly Pick<ChannelMessageRecord, "id" | "senderKind">[],
  read: (messageIds: readonly string[]) => Promise<readonly DeviceActionSummary[]>,
): Promise<ReadonlyMap<string, PublicActionView>> {
  const mateLines = lines.filter((line) => line.senderKind === "mate").map((line) => line.id);
  const actions = mateLines.length === 0 ? [] : await read(mateLines);
  return new Map(actions.flatMap((action) => {
    const line = action.channelMessageId;
    const view = line === null ? null : publicActionView(action);
    return line === null || view === null ? [] : [[line, view] as const];
  }));
}

/** The still of the saved view a look asks for, from the device's own views; null when there is none. */
export function viewPicture(
  action: Pick<DeviceActionSummary, "command">,
  steering: Readonly<{ views: readonly Readonly<{ name: string; stillUrl: string | null }>[] }> | null | undefined,
): string | null {
  const name = typeof action.command?.view === "string" ? action.command.view.toLowerCase() : null;
  if (name === null || steering == null) return null;
  return steering.views.find((view) => view.name.toLowerCase() === name)?.stillUrl ?? null;
}

export function proposalView(action: DeviceActionSummary, stillPath: (mediaId: string) => string = publicStillPath): ProposalView {
  const what = action.label;
  const said = typeof action.response?.summary === "string" ? action.response.summary : null;
  const [state, summary]: [ProposalView["state"], string] =
    action.approvalStatus === "pending" ? ["waiting_for_approval", "Waiting for someone to approve it."]
      : action.approvalStatus === "rejected" ? ["declined", "Declined."]
        : action.approvalStatus === "expired" ? ["lapsed", action.blockedReason === null ? "It lapsed." : `It lapsed: ${action.blockedReason}.`]
          : action.finishedAt !== null ? ["done", said ?? "Done."]
            : action.commandStatus === "claimed" ? ["running", "Running now."]
              : ["approved", "Approved; waiting for the board to pick it up."];
  const picture = action.resultMediaIds[0];
  return { actionId: action.id, what, state, outcome: action.outcome, summary, pictureUrl: picture === undefined ? null : stillPath(picture),
    evidence: outcomeEvidenceView(action) };
}

export type PublicEpisode = Readonly<{
  id: string;
  dayNumber: number;
  title: string;
  summary: string;
  status: string;
  localDate: string;
  seconds: number | null;
}>;

export type TimelineEntry = Readonly<{
  id: string;
  at: string;
  /** A device report, or one typed in by hand. */
  genuine: boolean;
  source: string;
  summary: string;
  lines: readonly Readonly<{ mateName: string; text: string }>[];
}>;

/**
 * Experiences are product features shipped with Animates, so they are code.
 * Which one a workspace runs is workspace data (environment.experience).
 */
const EXPERIENCES = [
  {
    id: "dead_reckoning",
    name: "Dead Reckoning",
    route: "/world",
    summary: "A Halloween mystery in a forest cottage, starring Moulder, a retired Roomba, and Deep Focus, the deck camera. Follow along as they work out what is happening outside.",
  },
  {
    id: "home_guardian",
    name: "Home Guardian",
    route: null,
    summary: "A good-humoured Mate who minds the house while you're out and tells you what changed, and what the cat got up to.",
  },
] as const;

export interface WorldService {
  getWorld(authentication: MissionControlView["authentication"]): Promise<WorldView>;
  /** A short-lived link to an approved episode of the public world. */
  episodeVideo?(episodeId: string, download: boolean): Promise<Readonly<{ url: string; expiresInSeconds: number }>>;
  /** The public world's saved skin picture, and nothing else. */
  skinImage?(imageId: string): Promise<SkinImage | null>;
  /** A still a Mate or a member showed in the public world's Channel. */
  still?(mediaId: string): Promise<SkinImage | null>;
  /** A short-lived link to a clip a public line of the public world's Channel shows, or null for any other. */
  clip?(clipId: string): Promise<Readonly<{ url: string; expiresInSeconds: number; startsAfterSeconds: number | null }> | null>;
  /** Up to 60 of the public world's Channel lines before a sequence, oldest first. */
  channelBefore?(before: number): Promise<ChannelPageView>;
}

/** A page of earlier Channel lines, oldest first, and whether any line before them is left. */
export type ChannelPageView = Readonly<{ entries: readonly ChannelEntry[]; more: boolean }>;

/** How many earlier lines one read gives. */
export const CHANNEL_PAGE = 60;

/** The sequence an earlier-lines read starts before: a whole positive number, or null for anything else. */
export function channelCursor(value: unknown): number | null {
  const text = typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "";
  if (!/^[1-9][0-9]{0,15}$/u.test(text)) return null;
  const sequence = Number(text);
  return Number.isSafeInteger(sequence) ? sequence : null;
}

/** The sequence a newer-lines read starts after: a whole number, 0 for an empty Channel, or null for anything else (A quick Channel). */
export function channelAfterCursor(value: unknown): number | null {
  if (value === "0" || value === 0) return 0;
  return channelCursor(value);
}

export class WorkspaceUnavailableError extends Error {
  constructor() {
    super("The workspace is not available to this viewer.");
    this.name = "WorkspaceUnavailableError";
  }
}

/** Reads one workspace from PostgreSQL under row-level security. */
export class PgWorldService implements WorldService {
  constructor(
    private readonly runner: TenantTransactionRunner,
    private readonly viewer: VerifiedPrincipalContext,
    private readonly environmentId: string,
    private readonly media?: EpisodeMedia,
    private readonly images?: SkinImageStore,
  ) {}

  async getWorld(): Promise<WorldView> {
    const { snapshot, episodes, actions, clipMedia } = await this.runner.run(this.viewer, async (repositories) => {
      const snapshot = await repositories.world.loadWorkspace(this.environmentId);
      const from = snapshot === null ? null : publicFrom(snapshot.environment);
      return {
        // Which of the public lines' media are clips, so a visitor plays them as a member does (Requirement 9).
        clipMedia: await clipsOf(repositories, this.environmentId, from === null ? [] : publicLines(snapshot!.channel, from)),
        snapshot,
        // The public only sees episodes the owner approved, and only while the Channel is public.
        episodes: from === null ? [] : await repositories.episodes.list(this.environmentId, { approvedOnly: true }),
        // Only the public lines' actions are read.
        actions: await publicActionsOf(from === null ? [] : publicLines(snapshot!.channel, from), (messageIds) =>
          repositories.deviceActions.proposals(this.environmentId, messageIds)),
      };
    });
    if (snapshot === null) throw new WorkspaceUnavailableError();
    const world = projectWorld(snapshot, publicImagePath);
    const from = publicFrom(snapshot.environment);
    const fromDate = publicFromDate(snapshot.environment);
    const isPublic = (at: string) => from !== null && Date.parse(at) >= from.getTime();
    const messages = new Map(snapshot.channel.map((message) => [message.id, message]));
    const clips: ClipMedia = { ...clipMedia, path: publicClipPath };
    return {
      ...world,
      smallWorld: {
        ...world.smallWorld,
        // Choose when the Channel is public: a visitor sees the lines and earlier turns from the owner's chosen time, and
        // none while the Channel is private.
        channelPublic: from !== null,
        channel: world.smallWorld.channel.filter((entry) => isPublic(entry.at)).map((entry) => {
          const message = messages.get(entry.id);
          return withPublicAction(message === undefined ? entry
            : { ...entry, ...entryMedia(message.mediaIds, publicStillPath, clips, message.senderKind === "mate" ? message : undefined) }, actions);
        }),
        timeline: world.smallWorld.timeline.filter((entry) => isPublic(entry.at)),
        // A Mate's background is its owner's notes, for the World's members.
        mates: world.smallWorld.mates.map((mate) => ({ ...mate, character: null })),
        // What a board found is for the owner's setup screen.
        devices: world.smallWorld.devices.map((device) => ({
          ...device,
          found: null,
          // The name of a computer in someone's home is for the owner's setup screen too.
          gateway: null,
          board: device.board === null ? null : { ...device.board, reach: null, held: null },
          // Where a camera in someone's home may look is for its members.
          steering: null,
          // So are a home's quiet hours and whether its microphones listen.
          voice: null,
          // And what a Mate learned about its Body, with pictures from inside the home.
          bodyKnowledge: null,
          // And its Searches, whose goals can repeat what members asked in the Channel.
          bodySearch: null,
        })),
        // An episode follows the setting by its day (Requirement 4.1): approved, and of the setting's date or later.
        episodes: episodes.flatMap((episode) => (episode.dayNumber === null || episode.title === null
          || fromDate === null || episode.localDate < fromDate ? [] : [{
          id: episode.id,
          dayNumber: episode.dayNumber,
          title: episode.title,
          summary: episode.summary ?? "",
          status: episode.status,
          localDate: episode.localDate,
          seconds: episode.seconds,
        }])),
      },
    };
  }

  async skinImage(imageId: string): Promise<SkinImage | null> {
    if (this.images === undefined) return null;
    const snapshot = await this.runner.run(this.viewer, (repositories) => repositories.world.loadWorkspace(this.environmentId));
    const theme = parseWorldTheme(snapshot?.environment.theme ?? null);
    // Only the pictures kept: the skin's backdrop, each Mate's portrait and each member's. Previews never become public.
    const kept = theme?.backdrop?.imageId === imageId
      || (snapshot?.mates ?? []).some((mate) => mate.portraitImageId === imageId)
      || (snapshot?.people ?? []).some((person) => person.portraitImageId === imageId);
    if (!kept) return null;
    return this.images.read(
      { organizationId: this.viewer.organizationId, environmentId: this.environmentId, imageId },
      { includeDraft: false },
    );
  }

  async still(mediaId: string): Promise<SkinImage | null> {
    if (this.images?.readStill === undefined || !isImageId(mediaId)) return null;
    // Only a still a public line shows (Choose when the Channel is public, Requirement 3.6); any other is not found.
    const key = await this.runner.run(this.viewer, async (repositories) => {
      const setting = await repositories.world.readChannelSetting(this.environmentId);
      const from = setting === null ? null : publicFrom(setting);
      return from === null ? null : repositories.channel.publicStillKey(this.environmentId, mediaId, from.toISOString());
    });
    return key === null ? null : this.images.readStill(key);
  }

  async channelBefore(before: number): Promise<ChannelPageView> {
    const result = await this.runner.run(this.viewer, async (repositories) => {
      const setting = await repositories.world.readChannelSetting(this.environmentId);
      const from = setting === null ? null : publicFrom(setting);
      // A private Channel has no earlier lines for a visitor.
      if (from === null) return null;
      // Only lines at or after the time, and `more` from the same filtered read, so paging never shows older lines exist.
      const page = await repositories.channel.channelBefore(this.environmentId, before, CHANNEL_PAGE, from.toISOString());
      const lines = publicLines(page.lines, from);
      return {
        lines,
        more: page.more,
        mates: await repositories.channel.crew(this.environmentId),
        clipMedia: await clipsOf(repositories, this.environmentId, lines),
        // Only the actions made on this page's Mate lines.
        actions: await publicActionsOf(lines, (messageIds) => repositories.deviceActions.proposals(this.environmentId, messageIds)),
      };
    });
    if (result === null) return { entries: [], more: false };
    const mateNames = new Map(result.mates.map((mate) => [mate.id, mate.name]));
    return {
      entries: result.lines.map((message) => withPublicAction(
        channelEntry(message, mateNames, publicStillPath, { ...result.clipMedia, path: publicClipPath }), result.actions)),
      more: result.more,
    };
  }

  async clip(clipId: string): Promise<Readonly<{ url: string; expiresInSeconds: number; startsAfterSeconds: number | null }> | null> {
    if (this.media === undefined || !isImageId(clipId)) return null;
    // Only a clip a public line shows (Camera detections with clips, Requirement 9); any other is not found.
    const clip = await this.runner.run(this.viewer, async (repositories) => {
      const setting = await repositories.world.readChannelSetting(this.environmentId);
      const from = setting === null ? null : publicFrom(setting);
      return from === null ? null : repositories.channel.publicClipKey(this.environmentId, clipId, from.toISOString());
    });
    if (clip === null) return null;
    // The file stays private: the visitor gets a link that lasts five minutes, as a member does (Requirement 9.5).
    return { url: await this.media.signedLink(clip.objectKey, 300, "video/mp4"), expiresInSeconds: 300, startsAfterSeconds: clip.startsAfterSeconds };
  }

  async episodeVideo(episodeId: string, download: boolean): Promise<Readonly<{ url: string; expiresInSeconds: number }>> {
    const { record, fromDate } = await this.runner.run(this.viewer, async (repositories) => {
      const setting = await repositories.world.readChannelSetting(this.environmentId);
      return {
        fromDate: setting === null ? null : publicFromDate(setting),
        record: await repositories.episodes.find(this.environmentId, episodeId),
      };
    });
    // Not a Public_Episode is answered as an unknown one (Choose when the Channel is public, Requirement 4.2).
    if (record === null || record.status !== "approved" || record.videoKey === null || this.media === undefined
      || fromDate === null || record.localDate < fromDate) {
      throw new WorkspaceUnavailableError();
    }
    return { url: await this.media.videoUrl(record.videoKey, download), expiresInSeconds: 300 };
  }
}

/** Builds a read-only viewer context for a public workspace from configuration. */
export function publicViewerFromEnvironment(environment: NodeJS.ProcessEnv): Readonly<{
  viewer: VerifiedPrincipalContext;
  environmentId: string;
}> | undefined {
  const principalId = environment.ANIMATES_VIEWER_USER_ID;
  const organizationId = environment.ANIMATES_ORGANIZATION_ID;
  const environmentId = environment.ANIMATES_ENVIRONMENT_ID;
  if (!principalId || !organizationId || !environmentId) return undefined;
  return {
    environmentId,
    viewer: {
      principalId,
      principalType: "interactive_user",
      organizationRole: "observer",
      organizationId,
      environmentIds: [environmentId],
      operation: "tenant_read",
    },
  };
}

/** Projects a workspace for a page; `imagePath` says where this viewer loads the skin's picture. */
export function projectWorld(
  snapshot: WorkspaceSnapshot,
  imagePath: (imageId: string) => string,
  now: Date = new Date(),
  stillPath: (mediaId: string) => string = publicStillPath,
): WorldView {
  const models = new Map(snapshot.registry.map((model) => [model.id, model]));
  const bySlug = new Map(snapshot.registry.flatMap((model) => (model.slug === null ? [] : [[model.slug, model] as const])));
  const label = (slug: unknown): ModelLabel | null => {
    const model = typeof slug === "string" ? bySlug.get(slug) : undefined;
    return model === undefined ? null : { id: model.slug ?? model.id, manufacturer: model.manufacturer, model: model.model };
  };
  const capabilitySummaries = new Map(snapshot.registry.flatMap((model) => model.capabilities)
    .map((capability) => [capability.name, capability.summary ?? capability.name]));
  const summaryOf = (capability: string) => capabilitySummaries.get(capability) ?? capability;
  const lastReports = new Map(snapshot.deviceReports.map((report) => [report.providerId, report.lastReportedAt]));
  const mateNames = new Map(snapshot.mates.map((mate) => [mate.id, mate.name]));
  const mateByDevice = new Map(snapshot.mates.flatMap((mate) => (mate.bodyProviderId === null ? [] : [[mate.bodyProviderId, mate.id] as const])));
  const devices = snapshot.devices.map((device) => {
    const model = models.get(device.modelId);
    const parts = device.partModelIds.flatMap((id) => {
      const part = models.get(id);
      return part === undefined ? [] : [part];
    });
    const defined = [model, ...parts].flatMap((item) => item?.capabilities ?? []);
    const summaries = new Map(defined.map((capability) => [capability.name, capability.summary ?? capability.name]));
    const definitionOf = new Map(defined.map((capability) => [capability.name, capability]));
    const connected = deviceConnected(device, now);
    return {
      id: device.providerId,
      alias: device.alias,
      placement: device.placement ?? "",
      model: {
        id: model?.slug ?? device.modelId,
        manufacturer: model?.manufacturer ?? "Unknown",
        model: model?.model ?? "Unknown model",
        category: model?.category ?? "",
        connection: model?.connectionType ?? null,
      },
      parts: parts.map((part) => ({ id: part.slug ?? part.id, manufacturer: part.manufacturer, model: part.model })),
      mateId: mateByDevice.get(device.providerId) ?? null,
      paused: device.paused,
      capabilities: snapshot.capabilities
        .filter((capability) => capability.providerId === device.providerId)
        .map((capability) => ({
          name: capability.name,
          kind: toKind(capability.kind),
          summary: summaries.get(capability.name) ?? capability.name,
          status: connected ? capability.status : "not_connected" as CapabilityStatus,
          detail: connected
            ? capability.observedResult ?? ""
            : "Not connected to Animates yet.",
          enabled: capability.ownerEnabled,
          readingAt: capability.readingAt,
          readingTimeUnknown: capability.readingTimeUnknown,
          sensitive: definitionOf.get(capability.name)?.sensitive === true,
          reports: definitionOf.get(capability.name)?.reports === "event" ? "event" as const : "state" as const,
          ...(actionEntryOf(definitionOf.get(capability.name)) === undefined ? {} : { action: actionEntryOf(definitionOf.get(capability.name))! }),
          ...(definitionOf.get(capability.name)?.card === undefined ? {} : { card: definitionOf.get(capability.name)!.card! }),
          hidden: capability.hidden === true,
          use: capability.hidden === true ? "not_on_device" as const : capability.ownerEnabled === false ? "not_using" as const : "in_use" as const,
          verbs: definitionOf.get(capability.name)?.verbs ?? [],
          latestValue: capability.latestValue ?? null,
        })),
      connected,
      lastReportedAt: lastReports.get(device.providerId) ?? null,
      board: device.controller === null ? null : {
        name: device.controller.board,
        lastSeenAt: device.controller.lastSeenAt,
        online: device.controller.lastSeenAt !== null
          && now.getTime() - Date.parse(device.controller.lastSeenAt) < ONLINE_MS,
        reach: device.controller.host === null ? null : { host: device.controller.host, login: device.controller.login },
        held: device.heldController === null ? null : {
          name: device.heldController.board, host: device.heldController.host, since: device.heldController.since,
        },
      },
      found: device.found === null ? null : projectFound(device.found, label, summaryOf, device.gateway != null),
      gateway: device.gateway === undefined || device.gateway === null ? null : {
        id: device.gateway.id,
        name: device.gateway.name,
        online: device.gateway.lastSeenAt !== null && now.getTime() - Date.parse(device.gateway.lastSeenAt) < GATEWAY_ONLINE_MS,
        lastSeenAt: device.gateway.lastSeenAt,
        needsUpdate: gatewayNeedsUpdate(device.gateway, model, snapshot.protocols ?? []),
        ...gatewayVersion(device.found),
        ...(steersByView(defined) ? { turnsNeedUpdate: turnsNeedUpdate(device.found) } : {}),
      },
      steering: steeringView(device.steering, defined, (capability) =>
        snapshot.capabilities.find((item) => item.providerId === device.providerId && item.name === capability)?.latestValue ?? null,
      stillPath, now),
      voice: voiceView(device, defined, snapshot.capabilities.filter((capability) => capability.providerId === device.providerId)),
      bodyKnowledge: mateByDevice.has(device.providerId)
        ? (device.bodyFacts ?? []).map((fact) => ({
          id: fact.id, capability: fact.capability, label: factLabel(fact.capability, definitionOf.get(fact.capability)), fact: fact.fact,
          learnedAt: fact.createdAt, pictureUrl: fact.pictureMediaId === null ? null : stillPath(fact.pictureMediaId),
        }))
        : null,
      bodySearch: mateByDevice.has(device.providerId)
        ? (device.bodySearches ?? []).map((s) => ({
          id: s.id, mateId: s.mateId, goal: s.goal, status: s.status, endedReason: s.endedReason,
          uses: s.uses, startedAt: s.startedAt, endedAt: s.endedAt,
        }))
        : null,
    };
  });

  const experience = snapshot.environment.experience;
  return {
    worldId: snapshot.environment.id,
    worldSlug: snapshot.environment.slug,
    timeZone: snapshot.environment.timeZone ?? null,
    speechVoices: SPEECH_VOICES,
    theme: themeView(parseWorldTheme(snapshot.environment.theme), imagePath),
    platform: {
      name: "Animates",
      tagline: "Animates turns the cameras, robots, and sensors you already own into characters with their own voices and memories. They chat with each other and with you about what they notice.",
    },
    worlds: EXPERIENCES.map((item) => ({
      id: item.id,
      name: item.name,
      status: item.route !== null && item.id === experience ? "live" as const : "planned" as const,
      featured: item.id === experience,
      route: item.id === experience ? item.route : null,
      summary: item.summary,
    })),
    smallWorld: {
      name: snapshot.environment.name,
      description: snapshot.environment.description ?? "",
      mates: snapshot.mates.map((mate) => ({
        id: mate.id,
        name: mate.name,
        identitySummary: mate.identitySummary,
        traits: mate.traits,
        talkativeness: mate.talkativeness,
        speechVoice: mate.speechVoice ?? null,
        character: mate.character ?? null,
        bodyDeviceId: mate.bodyProviderId,
        portraitUrl: mate.portraitImageId === null ? null : imagePath(mate.portraitImageId),
      })),
      devices,
      timeline: snapshot.timeline.flatMap((item) => toTimelineEntry(item, mateNames)),
      // A member always sees the whole Channel; the public service says otherwise for a visitor.
      channelPublic: true,
      channel: snapshot.channel.map((message) => channelEntry(message, mateNames, stillPath)),
      people: (snapshot.people ?? []).map((person) => ({
        userId: person.userId,
        displayName: person.displayName,
        portraitUrl: person.portraitImageId === null ? null : imagePath(person.portraitImageId),
      })),
      episodes: [],
    },
    registry: snapshot.registry.map((model) => ({
      id: model.slug ?? model.id,
      manufacturer: model.manufacturer,
      model: model.model,
      category: model.category ?? "",
      type: model.type,
      connection: model.connectionType,
      connectionDetail: model.connectionDetail ?? "",
      connections: model.connections.map((connection) => ({
        via: connection.via,
        summary: connection.summary ?? connection.via,
        ...(connection.reachedBy === undefined ? {} : { reachedBy: connection.reachedBy }),
        ...(connection.protocol === undefined ? {} : { protocol: connection.protocol }),
      })),
      capabilities: model.capabilities.map((capability) => ({
        name: capability.name,
        kind: toKind(capability.kind),
        summary: capability.summary ?? capability.name,
        ...(capability.command === undefined ? {} : { command: capability.command }),
        ...(capability.sensitive === true ? { sensitive: true } : {}),
        ...(capability.reports === undefined ? {} : { reports: capability.reports }),
        ...(actionEntryOf(capability) === undefined ? {} : { action: actionEntryOf(capability)! }),
        ...(capability.verbs === undefined ? {} : { verbs: capability.verbs }),
      })),
      notes: model.notes ?? "",
      origin: model.origin,
      provenCapabilities: model.provenCapabilities,
    })),
    protocols: snapshot.protocols ?? [],
  };
}

/** A public line with its action, when it is a Mate's line with one past approval. */
function withPublicAction(entry: ChannelEntry, actions: ReadonlyMap<string, PublicActionView>): ChannelEntry {
  const action = entry.kind === "mate" ? actions.get(entry.id) : undefined;
  return action === undefined ? entry : { ...entry, action };
}

/**
 * The time from which a visitor sees the World's Channel, or null while it is private (Choose when the Channel is public).
 * Anything that is not a time is private.
 */
export function publicFrom(setting: Readonly<{ channelPublicFrom?: string | null }>): Date | null {
  const value: unknown = setting.channelPublicFrom;
  if (typeof value !== "string") return null;
  const time = Date.parse(value);
  return Number.isNaN(time) ? null : new Date(time);
}

/** The lines at or after the time. */
function publicLines<T extends Pick<ChannelMessageRecord, "createdAt">>(lines: readonly T[], from: Date): T[] {
  return lines.filter((line) => Date.parse(line.createdAt) >= from.getTime());
}

/**
 * The date, YYYY-MM-DD in the World's time zone, from which approved episodes are public; null while the Channel is
 * private (Requirement 4.1). A time zone that can't be read is taken as UTC.
 */
export function publicFromDate(setting: Readonly<{ channelPublicFrom?: string | null; timeZone: string }>): string | null {
  const from = publicFrom(setting);
  if (from === null) return null;
  return dateIn(setting.timeZone, from) ?? dateIn("UTC", from);
}

function dateIn(timeZone: string, at: Date): string | null {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(at);
    const part = (type: string) => parts.find((item) => item.type === type)?.value ?? "";
    return `${part("year")}-${part("month")}-${part("day")}`;
  } catch {
    return null;
  }
}

/**
 * One Channel line as a page shows it. A member's picture is a still like a device's, so it loads from the same place.
 * A line keeps the name it was sent under.
 */
export function channelEntry(
  message: ChannelMessageRecord,
  mateNames: ReadonlyMap<string, string>,
  stillPath: (mediaId: string) => string,
  /** Which of the line's media are clips, and the members' path to play one; without it the line shows no clip. */
  clips?: ClipMedia,
): ChannelEntry {
  return {
    id: message.id,
    sequence: message.sequence,
    at: message.createdAt,
    kind: message.senderKind,
    speaker: message.senderLabel,
    mateId: message.senderMateId,
    senderUserId: message.senderKind === "member" ? message.senderUserId ?? null : null,
    text: message.body,
    addressedTo: message.addresseeMateIds.flatMap((id) => {
      const name = mateNames.get(id);
      return name === undefined ? [] : [name];
    }),
    wake: message.wakeReason,
    showedPicture: message.mediaIds.length > 0,
    ...entryMedia(message.mediaIds, stillPath, clips, message.senderKind === "mate" ? message : undefined),
    ...(message.senderKind === "mate" && message.request?.saidAloud === true ? { saidAloud: true as const } : {}),
  };
}

/**
 * Which of the lines' media are clips, and the clip of each detection a Mate's line cites, so the line plays it once it
 * has arrived (Camera detections with clips, Requirement 5.5); nothing to look up for lines that carry or cite nothing.
 */
export async function clipsOf(repositories: TenantRepositories, environmentId: string, lines: readonly ChannelMessageRecord[]): Promise<Readonly<{
  ids: ReadonlySet<string>; ofDetection: NonNullable<ClipMedia["ofDetection"]>;
}>> {
  const mediaIds = lines.flatMap((line) => line.mediaIds);
  const cited = lines.filter((line) => line.senderKind === "mate").flatMap((line) => line.observationIds);
  return {
    ids: mediaIds.length === 0 ? new Set() : await repositories.channel.clipIds(environmentId, mediaIds),
    ofDetection: cited.length === 0 ? new Map() : await repositories.channel.detectionClips(environmentId, cited),
  };
}

/** Which of a line's media are clips, and the path a member or visitor plays one through (Camera detections with clips). */
export type ClipMedia = Readonly<{
  ids: ReadonlySet<string>;
  path: (mediaId: string) => string;
  /** Each cited detection's newest clip, with the Mate whose Body took it (Requirement 5.5). */
  ofDetection?: ReadonlyMap<string, Readonly<{ clipId: string; mateId: string | null }>>;
}>;

/** The line a clip may follow: what it cites, and the Mate that said it. */
export type ClipLine = Readonly<{ observationIds: readonly string[]; senderMateId: string | null }>;

/**
 * A line's picture and clip. A clip is played, never shown as a picture, so the picture is the first of its media that
 * is not a clip; without `clips` the line shows no clip.
 */
export function entryMedia(
  mediaIds: readonly string[],
  stillPath: (mediaId: string) => string,
  clips?: ClipMedia,
  /** A line by the Mate whose Body took a detection it cites plays that detection's clip when it carries none of its own. */
  line?: ClipLine,
): Readonly<{ pictureUrl: string | null; clipUrl: string | null }> {
  const picture = mediaIds.find((id) => clips?.ids.has(id) !== true);
  const own = clips === undefined ? undefined : mediaIds.find((id) => clips.ids.has(id));
  const clip = own ?? detectionClip(clips, line);
  return { pictureUrl: picture === undefined ? null : stillPath(picture), clipUrl: clip === undefined ? null : clips!.path(clip) };
}

/** The clip of the first detection the line cites that its own Mate's Body took; a clip arrives after its line, so it is found when the line is read. */
function detectionClip(clips: ClipMedia | undefined, line: ClipLine | undefined): string | undefined {
  if (clips?.ofDetection === undefined || line === undefined || line.senderMateId === null) return undefined;
  for (const observationId of line.observationIds) {
    const found = clips.ofDetection.get(observationId);
    if (found !== undefined && found.mateId === line.senderMateId) return found.clipId;
  }
  return undefined;
}

/**
 * True when the device's model is reached through a protocol that its Gateway
 * has not said it speaks at that version or later. A Gateway that has never
 * been seen hasn't said anything, so it isn't asked to update.
 */
/** The program version a Gateway reported with its checks, and whether Animates offers a newer one. */
function gatewayVersion(found: WorkspaceSnapshot["devices"][number]["found"]): { version: string | null; updateAvailable: boolean } {
  const reported = (found?.inventory as { agentVersion?: unknown } | null | undefined)?.agentVersion;
  const version = typeof reported === "string" && reported.length > 0 ? reported : null;
  const current = servedGatewayVersion();
  return { version, updateAvailable: version !== null && current !== null && isOlderVersion(version, current) };
}

/** The Gateway last reported a program older than the first that turns a camera; one that reported none is not asked. */
function turnsNeedUpdate(found: WorkspaceSnapshot["devices"][number]["found"]): boolean {
  const { version } = gatewayVersion(found);
  return version !== null && isOlderVersion(version, PAN_TILT_GATEWAY_VERSION);
}

function gatewayNeedsUpdate(
  gateway: NonNullable<WorkspaceSnapshot["devices"][number]["gateway"]>,
  model: WorkspaceSnapshot["registry"][number] | undefined,
  protocols: readonly ConnectionProtocolRecord[],
): boolean {
  if (gateway.lastSeenAt === null) return false;
  const slug = model?.connections.find((way) => way.reachedBy?.includes("gateway") === true)?.protocol;
  const needed = protocols.find((protocol) => protocol.slug === slug);
  if (needed === undefined) return false;
  return !gateway.speaks.some((spoken) => spoken.protocol === needed.slug && spoken.version >= needed.version);
}

function toTimelineEntry(item: TimelineRecord, mateNames: ReadonlyMap<string, string>): TimelineEntry[] {
  if (item.kind === "observation") {
    return [{
      id: item.id,
      at: item.at,
      genuine: true,
      source: item.providerAlias,
      summary: item.summary ?? `${item.observationType.replaceAll("_", " ")} from ${item.providerAlias}`,
      lines: [],
    }];
  }
  // Turn records were validated when written; skip any that no longer parse.
  const record = item.record as {
    observation?: { summary?: unknown; provider?: { displayAlias?: unknown } };
    interpretations?: { mateId?: unknown; content?: { text?: unknown }[] }[];
  } | null;
  const summary = record?.observation?.summary;
  if (typeof summary !== "string") return [];
  const genuine = item.inputKind === "genuine_physical";
  const alias = record?.observation?.provider?.displayAlias;
  return [{
    id: item.id,
    at: item.at,
    genuine,
    source: genuine && typeof alias === "string" ? alias : "Typed in by hand",
    summary,
    lines: (record?.interpretations ?? []).flatMap((interpretation) => {
      const text = interpretation.content?.[0]?.text;
      return typeof text === "string"
        ? [{ mateName: mateNames.get(String(interpretation.mateId)) ?? "A Mate", text }]
        : [];
    }),
  }];
}

function projectFound(
  found: NonNullable<WorkspaceSnapshot["devices"][number]["found"]>,
  label: (slug: unknown) => ModelLabel | null,
  summaryOf: (capability: string) => string,
  viaGateway = false,
): FoundParts {
  const inventory = (found.inventory ?? {}) as { parts?: unknown };
  const parts = Array.isArray(inventory.parts) ? inventory.parts as Record<string, unknown>[] : [];
  return {
    reportedAt: found.reportedAt,
    // The owner chose a Gateway device's model when adding it, so there is nothing to confirm.
    needsConfirming: !viaGateway && found.confirmedAt === null,
    parts: parts.map((part) => ({
      model: label(part.model),
      candidates: (Array.isArray(part.candidates) ? part.candidates : []).flatMap((slug) => {
        const model = label(slug);
        return model === null ? [] : [model];
      }),
      description: typeof part.description === "string" ? part.description : "",
      checks: (Array.isArray(part.checks) ? part.checks as Record<string, unknown>[] : []).map((item) => ({
        summary: summaryOf(String(item.capability ?? "")),
        ok: item.ok === true,
        result: typeof item.result === "string" ? item.result : "",
        ...(item.reason === "unreachable" || item.reason === "login" ? { reason: item.reason } : {}),
      })),
    })),
  };
}

/**
 * A board's device is connected as it always was: its board is paired and active. A Gateway's device is connected
 * while its Gateway is online and its last Check_Round had a passing check. Decided from what is stored, with no flag.
 */
export function deviceConnected(device: WorkspaceSnapshot["devices"][number], now: Date): boolean {
  if (device.gateway === undefined || device.gateway === null) return device.status === "active";
  const online = device.gateway.lastSeenAt !== null && now.getTime() - Date.parse(device.gateway.lastSeenAt) < GATEWAY_ONLINE_MS;
  const inventory = (device.found?.inventory ?? {}) as { parts?: unknown };
  const parts = Array.isArray(inventory.parts) ? inventory.parts as { checks?: unknown }[] : [];
  return online && parts.some((part) => Array.isArray(part.checks) && part.checks.some((check) => (check as { ok?: unknown })?.ok === true));
}

function toKind(kind: string): Kind {
  return kind === "read" || kind === "query" ? "sense" : "action";
}
