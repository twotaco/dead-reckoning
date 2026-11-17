import { AsyncLocalStorage } from "node:async_hooks";

import {
  BedrockRuntimeClient,
  ConverseCommand,
  type ContentBlock,
  type ConverseCommandInput,
} from "@aws-sdk/client-bedrock-runtime";
import { BOUNDED_MOVEMENT_CAPABILITY } from "@dead-reckoning/domain";

import {
  matchesClosedCase,
  type CaseOutcomeKind, type EndedCaseView, type OpenCaseView, type SettleEvidenceKind, type SettleFinding, type ShownPicture,
} from "./case.js";
import {
  SOURCE_KINDS,
  type Consolidation, type ConsolidationBelief, type ConsolidationMemory,
  type ExchangeRecords, type Importance, type PersonClaim, type SourceClaim,
} from "./memory.js";
import { shortConsolidation, shortEstablish, shortReflection } from "./short-ids.js";

/**
 * The Channel: one shared conversation per World. A Mate senses only through
 * its own device and learns everything else here. Everyone works from the
 * World's running summary (the situation) plus the latest lines, and each Mate
 * from its own inner life: what it believes, wants, feels about the others, and
 * remembers, which it updates when an exchange winds down. The Director, with no
 * character, decides who speaks next and what happens on a Heartbeat, in the
 * way the World's Scenario asks: moving a story, or watching a place.
 */

// ── Triggers ────────────────────────────────────────────────────────────────

export type TriggerDeclaration =
  | Readonly<{ kind: "event"; summary?: string }>
  | Readonly<{ kind: "threshold"; summary?: string; below?: number; above?: number }>;

export type CapabilityDeclaration = Readonly<{ name: string; kind: string; summary?: string; trigger?: TriggerDeclaration }>;

/** Owner changes to a device's registry defaults, keyed by capability name. */
export type TriggerSettings = Readonly<Record<string, Readonly<{ enabled?: boolean; below?: number; above?: number }>>>;

export type TriggerDecision = Readonly<{ fires: boolean; capability: string | null; reason: string }>;

/**
 * Whether an Observation wakes the World. It names its capability in
 * `fact.capability` (or its observation type); threshold readings carry a
 * numeric `fact.value`. Only capabilities the registry declares as triggers can
 * fire, and they are on unless the owner turned them off.
 */
export function evaluateTrigger(
  observation: Readonly<{ observationType: string; fact: unknown }>,
  capabilities: readonly CapabilityDeclaration[],
  settings: TriggerSettings = {},
): TriggerDecision {
  const fact = isRecord(observation.fact) ? observation.fact : {};
  const name = typeof fact.capability === "string" ? fact.capability : observation.observationType;
  const declaration = capabilities.find((capability) => capability.name === name);
  const trigger = declaration?.trigger;
  if (declaration === undefined || trigger === undefined) {
    return { fires: false, capability: declaration?.name ?? null, reason: "Not a trigger." };
  }
  const override = settings[name] ?? {};
  if (override.enabled === false) return { fires: false, capability: name, reason: "Turned off by the owner." };
  if (trigger.kind === "event") return { fires: true, capability: name, reason: trigger.summary ?? "Event." };
  const value = typeof fact.value === "number" ? fact.value : Number.NaN;
  if (!Number.isFinite(value)) return { fires: false, capability: name, reason: "No numeric reading." };
  const below = override.below ?? trigger.below;
  const above = override.above ?? trigger.above;
  if (below !== undefined && value < below) return { fires: true, capability: name, reason: `${value} is below ${below}.` };
  if (above !== undefined && value > above) return { fires: true, capability: name, reason: `${value} is above ${above}.` };
  return { fires: false, capability: name, reason: "Within its normal range." };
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
  /** What the picture shown with this line plainly shows. Everyone in the Channel saw the picture; this note is never shown. */
  picture?: string;
  /** With `picture`: whether it is the Mate's interpretation or its speculation. */
  pictureLabel?: "interpretation" | "speculation";
  /** The Observations this line cites, so a turn can tell which were posted after a Challenge. */
  observationIds?: readonly string[];
}>;

/** An ability of a Mate's device, and whether it actually works yet. */
export type ImageSenseFacing = "forward" | "rear" | "left" | "right" | "up" | "down";

export type Ability = Readonly<{
  what: string;
  working: boolean;
  /** For its own actions: the id it proposes them by. */
  id?: string;
  /** For a sense that takes pictures: which way it points relative to the Body's front, when its configuration says. */
  facing?: ImageSenseFacing;
  /** A sense that takes pictures (an Image_Sense). */
  takesPictures?: boolean;
}>;

export type CrewMember = Readonly<{
  id: string;
  name: string;
  identitySummary: string;
  /** The device this Mate is, or null while its Body is not connected. */
  body: string | null;
  senses: readonly Ability[];
  actions: readonly Ability[];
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

export type BeliefDisposition = "suspected" | "supported" | "disputed" | "rejected" | "unresolved";
export const BELIEF_DISPOSITIONS: readonly BeliefDisposition[] = ["suspected", "supported", "disputed", "rejected", "unresolved"];

export type MateTurnInput = Readonly<{
  /** The World, and the time there now in its own clock. */
  world: Readonly<{ name: string; description: string; now?: string }>;
  /** What kind of World this is and what it is for. */
  scenario: string;
  /** The running summary of the Channel so far, shared by everyone; empty before the first. */
  situation: string;
  /** What the cast has established about the World from evidence, shared by everyone, one sentence each. */
  facts: readonly string[];
  mate: CrewMember & InnerLife & Readonly<{
    traits: readonly string[];
    recurringConcerns: readonly string[];
    establishedFacts: readonly string[];
    /** How it talks. */
    voice?: string;
    /** How its kind of device makes sense of the world. */
    lens?: string;
    /** Examples of how it sounds; never repeated word for word. */
    sampleLines?: readonly string[];
    /** Its own device's latest reports, newest first: all it knows about its own state. */
    latestReports: readonly Readonly<{ at: string; summary: string }>[];
    /** Present only for a Moving_Mate: its Body's movement limits, where it is, and its open Movement_Loop. */
    movement?: Readonly<{
      /** From Bounded Movement's reported status, in plain words and declared units. */
      limits: readonly string[];
      bodyState: "home" | "waiting_away" | "returning" | "unknown";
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
  /** One of its own actions still waiting for a person or running, if any. */
  myAction?: string;
  /** Its last proposal, if it didn't go ahead, and the reason. */
  myRefusal?: string;
  /** What this Mate's own device just sensed, if that is why it woke. */
  sensed?: Readonly<{ id: string; source: string; at: string; summary: string; image?: Uint8Array }>;
  /** The open Channel_Case: its question, Open_Challenges and decisions so far. Absent when none is open. */
  case?: OpenCaseView;
  /** Cases that ended in the Closed_Window, newest first, up to five. */
  endedCases?: readonly EndedCaseView[];
  /** The newest picture a Mate showed in the Channel. */
  shown?: ShownPicture;
}>;

/** What a Mate decides about the Channel_Case in a turn. Every part is optional and present only when used. */
export type MateCaseBlock = Readonly<{
  open?: Readonly<{ question: string; grounds: readonly string[]; reopens?: string }>;
  challenge?: Readonly<{ messageId: string; grounds: readonly string[]; settledBy: string }>;
  settle?: Readonly<{ messageId: string; grounds: readonly string[]; evidenceKind: SettleEvidenceKind; finding: SettleFinding }>;
  withdraw?: Readonly<{ messageId: string }>;
  decide?: Readonly<{ kind: "watch" | "no_change"; reason: string; addresses?: string }>;
  close?: CaseClose;
  /** An opening dropped because it asked a question a Closed_Case answered, with nothing new: that case's id. */
  refusedOpening?: Readonly<{ caseId: string }>;
}>;

export type CaseOpening = Readonly<{ question: string; grounds: readonly string[]; reopens?: string }>;
export type CaseClose = Readonly<{
  outcome: Exclude<CaseOutcomeKind, "incomplete">;
  reason: string;
  answeredBy?: readonly string[];
  stillUnknown?: readonly string[];
  /** For Unresolved: the best guess so far, kept as the closer's position and never as an answer. */
  bestGuess?: string;
}>;

export type MateTurn = Readonly<{
  /** What the Mate says, or null to stay silent. */
  say: string | null;
  /** Mates it addresses by id; everyone hears regardless. */
  addressMateIds: readonly string[];
  /** Whether it shows the Channel the picture it just sensed. */
  showImage: boolean;
  /** With a shown picture: what it plainly shows, kept for the others and never shown in the Channel. */
  picture: string | null;
  /** One of its own body's actions it asks to do; it runs once a person approves, or on its own in a live World. */
  propose: Readonly<{
    action: string;
    seconds: number;
    /** Only for bounded movement: the untrusted ordered sequence, validated again before anything is stored. */
    sequence?: unknown;
    /** Only for bounded movement: ids of Observations or Channel_Messages the Mate was given this turn. */
    grounds?: readonly string[];
    /** Only for bounded movement: what it expects or hopes to see afterward. */
    intendedResult?: string;
    /** Only for bounded movement: true to end the open Movement_Loop instead of moving. */
    endLoop?: boolean;
    /** While the Channel_Case has an Open_Challenge: the message id of the one this proposal addresses. */
    addresses?: string;
  }> | null;
  /** With a shown picture: whether its description is the Mate's interpretation (the default) or its speculation. */
  pictureLabel?: "interpretation" | "speculation";
  /** What it decides about the Channel_Case. */
  case?: MateCaseBlock;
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
  /** The open Channel_Case, if any. */
  case?: OpenCaseView;
  /** Cases that ended in the Closed_Window, newest first, up to five. */
  endedCases?: readonly EndedCaseView[];
  /** The newest picture a Mate showed in the Channel. */
  shown?: ShownPicture;
}>;

export type DirectorChoice = Readonly<{
  /** Who speaks next, or null for nobody. */
  mateId: string | null;
  /** A few words pointing that Mate at something real, shown in the Channel, or null. */
  request: string | null;
  /** A move or a look it asks a capable Mate for, with what prompted it and the question being answered. */
  ask?: Readonly<{ kind: "move" | "look"; grounds: readonly string[]; question: string }> | null;
  /** Opens or closes the Channel_Case, only when it decided to. */
  case?: Readonly<{ open?: CaseOpening; close?: CaseClose; refusedOpening?: Readonly<{ caseId: string }> }>;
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
  }> & Omit<InnerLife, "beliefs"> & Readonly<{
    /** Its active beliefs, by id, so a reflection can update one in place. */
    beliefs: readonly Readonly<{ id: string; summary: string; disposition: BeliefDisposition }>[];
  }>;
  /** The others it might feel something about. */
  others: readonly string[];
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
  mate: Readonly<{ name: string; identitySummary: string; traits: readonly string[]; voice?: string; lens?: string }>;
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
  add: readonly Readonly<{ statement: string; sources: readonly SourceClaim[] }>[];
  retire: readonly Readonly<{ id: string; reason: string; sources: readonly SourceClaim[] }>[];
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
  /** One Mate's turn in the Channel. */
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
  /** What a Mate's repeated Memories amount to: Beliefs, merges, and Beliefs later evidence contradicts. */
  consolidate(input: ConsolidationInput): Promise<Consolidation>;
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
  // Only its own actions, and only with something said about it.
  const proposal = isRecord(value.propose) ? value.propose : {};
  const asked = typeof proposal.action === "string" && proposal.action !== "" ? proposal.action : null;
  const ownActions = new Set(input.mate.actions.map((action) => action.id).filter((id): id is string => typeof id === "string"));
  const seconds = typeof proposal.seconds === "number" && Number.isFinite(proposal.seconds) ? proposal.seconds : 30;
  const allowed = say !== null && asked !== null && ownActions.has(asked);
  if (asked !== null && !ownActions.has(asked)) rescued(`proposed ${asked}, which is not one of its own actions`);
  else if (asked !== null && say === null) rescued("proposed an action without saying anything");
  if (allowed && Math.round(Math.min(120, Math.max(10, seconds))) !== Math.round(seconds)) rescued(`proposal seconds ${seconds} clamped to 10–120`);
  const moving = allowed && asked === BOUNDED_MOVEMENT_CAPABILITY;
  const movement = moving ? movementProposal(proposal, input, rescued) : null;
  const proposed = !allowed || (moving && movement === null)
    ? null
    : { action: asked, seconds: Math.round(Math.min(120, Math.max(10, seconds))), ...movement };
  // While a Challenge is open, a physical proposal has to say which one it answers.
  const openChallenges = input.case?.openChallenges ?? [];
  const addresses = typeof proposal.addresses === "string" ? proposal.addresses : "";
  const answered = openChallenges.some((challenge) => challenge.messageId === addresses);
  if (proposed !== null && openChallenges.length > 0 && !answered) {
    rescued("proposed an action without naming the open challenge it answers, so the proposal was dropped");
  }
  const propose = proposed === null || (openChallenges.length > 0 && !answered)
    ? null
    : { ...proposed, ...(openChallenges.length > 0 ? { addresses } : {}) };
  if (value.showImage === true && say !== null && input.sensed?.image === undefined) rescued("showed a picture it had not sensed");
  const showImage = say !== null && value.showImage === true && input.sensed?.image !== undefined;
  const block = say === null ? null : mateCaseBlock(value.case, input, rescued);
  if (say === null && isRecord(value.case) && Object.keys(value.case).length > 0) rescued("a case action without anything said was dropped");
  return {
    say,
    addressMateIds: say === null ? [] : addressMateIds,
    showImage,
    picture: showImage && typeof value.picture === "string" && value.picture.trim() ? value.picture.trim().slice(0, 400) : null,
    propose,
    // Only a label the Mate gave; the Channel work reads a missing one as "interpretation".
    ...(showImage && (value.pictureLabel === "speculation" || value.pictureLabel === "interpretation") ? { pictureLabel: value.pictureLabel } : {}),
    ...(block === null ? {} : { case: block }),
  };
}

const CASE_QUESTION_MAX = 300;

/** Ids a Mate may cite as Grounds in a case: its sensed Observation, the recent lines, and the Observations those lines cite. */
function caseGivenIds(input: MateTurnInput): Set<string> {
  return new Set([...givenIds(input), ...input.recent.flatMap((line) => line.observationIds ?? [])]);
}

const textOf = (value: unknown, max: number): string => (typeof value === "string" ? value.trim().slice(0, max) : "");
const idsIn = (value: unknown, given: ReadonlySet<string>): string[] =>
  [...new Set((Array.isArray(value) ? value : []).filter((id): id is string => typeof id === "string" && given.has(id)))];

/** Keeps a Case_Opening only with a question and Grounds that were given; a Closed_Case's question needs a Grounds id outside its records. */
function checkOpening(
  raw: unknown, given: ReadonlySet<string>, ended: readonly EndedCaseView[], rescued: RescueNote,
): Readonly<{ open: CaseOpening | null; refusedOpening: string | null }> {
  if (!isRecord(raw)) return { open: null, refusedOpening: null };
  const question = textOf(raw.question, CASE_QUESTION_MAX);
  const grounds = idsIn(raw.grounds, given);
  if (question === "" || grounds.length === 0) {
    rescued("a case opening was dropped: it needs a question and grounds it was given");
    return { open: null, refusedOpening: null };
  }
  const closed = matchesClosedCase(question, typeof raw.reopens === "string" ? raw.reopens : undefined, ended);
  if (closed !== undefined && !grounds.some((id) => !closed.recordIds.includes(id))) {
    rescued("a case opening was dropped: that question was already closed and nothing new was cited");
    return { open: null, refusedOpening: closed.id };
  }
  return { open: { question, grounds, ...(closed === undefined ? {} : { reopens: closed.id }) }, refusedOpening: null };
}

/** Keeps a close only with a reason, and with what answers it (concluded) or what is still unknown (unresolved). */
function checkClose(raw: unknown, records: ReadonlySet<string>, rescued: RescueNote): CaseClose | null {
  if (!isRecord(raw)) return null;
  const outcome = raw.outcome === "concluded" || raw.outcome === "unresolved" ? raw.outcome : null;
  const reason = textOf(raw.reason, 300);
  if (outcome === null || reason === "") { rescued("a case close was dropped: it needs an outcome and a reason"); return null; }
  if (outcome === "concluded") {
    // Concluded only when a record shows the answer: an Observation or a member's line, never a character's own say-so.
    const answeredBy = idsIn(raw.answeredBy, records);
    if (answeredBy.length === 0) { rescued("a case close as concluded was dropped: it cites no Observation or member line that shows the answer, so a likely answer must end unresolved"); return null; }
    return { outcome, reason, answeredBy };
  }
  const stillUnknown = (Array.isArray(raw.stillUnknown) ? raw.stillUnknown : [])
    .map((item) => textOf(item, CASE_QUESTION_MAX)).filter((item) => item !== "").slice(0, 5);
  if (stillUnknown.length === 0) { rescued("a case close as unresolved was dropped: it says nothing about what is still unknown"); return null; }
  const bestGuess = textOf(raw.bestGuess, CASE_QUESTION_MAX);
  return { outcome, reason, stillUnknown, ...(bestGuess === "" ? {} : { bestGuess }) };
}

/** The ids that are records a Concluded close may rest on: Observations the lines cite, and members' own lines. */
function answerRecords(lines: readonly ChannelLine[], extra: readonly string[]): Set<string> {
  return new Set([...extra, ...lines.flatMap((line) => [...(line.observationIds ?? []), ...(line.kind === "member" ? [line.id] : [])])]);
}

/** The ids of what a Mate may settle a Challenge with: Observations and members' lines posted after it. */
function settlingIds(input: MateTurnInput, challengeMessageId: string): Readonly<{ observations: Set<string>; members: Set<string> }> {
  const at = input.recent.findIndex((line) => line.id === challengeMessageId);
  // A Challenge older than the lines the Mate was given is older than all of them.
  const later = input.recent.slice(at + 1);
  return {
    observations: new Set([...later.flatMap((line) => line.observationIds ?? []), ...(input.sensed ? [input.sensed.id] : [])]),
    members: new Set(later.filter((line) => line.kind === "member").map((line) => line.id)),
  };
}

/** Keeps what a Mate decided about the Channel_Case: each part only when it meets its rule, and one rescue for each drop. */
function mateCaseBlock(raw: unknown, input: MateTurnInput, rescued: RescueNote): MateCaseBlock | null {
  if (!isRecord(raw)) return null;
  const given = caseGivenIds(input);
  const opening = raw.open === undefined ? { open: null, refusedOpening: null } : checkOpening(raw.open, given, input.endedCases ?? [], rescued);
  const hasCase = input.case !== undefined || opening.open !== null;
  const challenges = input.case?.openChallenges ?? [];
  const block: { -readonly [K in keyof MateCaseBlock]: MateCaseBlock[K] } = {};
  if (opening.open !== null) block.open = opening.open;
  if (opening.refusedOpening !== null) block.refusedOpening = { caseId: opening.refusedOpening };

  const challengeRaw = raw.challenge;
  if (isRecord(challengeRaw)) {
    const target = input.recent.find((line) => line.id === challengeRaw.messageId);
    const grounds = idsIn(challengeRaw.grounds, given);
    const settledBy = textOf(challengeRaw.settledBy, CASE_QUESTION_MAX);
    if (!hasCase) rescued("a challenge was dropped: no case is open");
    else if (target === undefined || target.kind !== "mate" || target.speaker === input.mate.name) rescued("a challenge was dropped: it must name another Mate's recent line");
    else if (grounds.length === 0) rescued("a challenge was dropped: it cites nothing it was given");
    else if (settledBy === "") rescued("a challenge was dropped: it does not say what would settle it");
    else block.challenge = { messageId: target.id, grounds, settledBy };
  }

  const settleRaw = raw.settle;
  if (isRecord(settleRaw)) {
    const challenge = challenges.find((open) => open.messageId === settleRaw.messageId);
    const finding = settleRaw.finding === "challenger_right" || settleRaw.finding === "claim_right" || settleRaw.finding === "neither" ? settleRaw.finding : null;
    if (challenge === undefined) rescued("a settle was dropped: it names no open challenge");
    else if (finding === null) rescued("a settle was dropped: it does not say what it found");
    else {
      const allowed = settlingIds(input, challenge.messageId);
      const cited = [...new Set((Array.isArray(settleRaw.grounds) ? settleRaw.grounds : []).filter((id): id is string => typeof id === "string"))];
      const observations = cited.filter((id) => allowed.observations.has(id));
      const members = cited.filter((id) => allowed.members.has(id));
      if (observations.length + members.length === 0) rescued("a settle was dropped: it cites no Observation or member message posted after the challenge");
      else {
        if (observations.length + members.length < cited.length) rescued("settle grounds that were not later evidence were dropped");
        block.settle = {
          messageId: challenge.messageId, grounds: [...observations, ...members], finding,
          evidenceKind: observations.length > 0 && members.length > 0 ? "both" : observations.length > 0 ? "observation" : "member_message",
        };
      }
    }
  }

  const withdrawRaw = raw.withdraw;
  if (isRecord(withdrawRaw)) {
    const challenge = challenges.find((open) => open.messageId === withdrawRaw.messageId);
    if (challenge === undefined || challenge.byMateId !== input.mate.id) rescued("a withdrawal was dropped: only the challenger can withdraw its own open challenge");
    else block.withdraw = { messageId: challenge.messageId };
  }

  const decideRaw = raw.decide;
  if (isRecord(decideRaw)) {
    const kind = decideRaw.kind === "watch" || decideRaw.kind === "no_change" ? decideRaw.kind : null;
    const reason = textOf(decideRaw.reason, 300);
    const addresses = typeof decideRaw.addresses === "string" && decideRaw.addresses !== "" ? decideRaw.addresses : null;
    if (!hasCase) rescued("a decision was dropped: no case is open");
    else if (kind === null || reason === "") rescued("a decision was dropped: it needs a kind and a reason");
    else if (addresses !== null && !challenges.some((open) => open.messageId === addresses)) rescued("a decision was dropped: it names a challenge that is not open");
    else block.decide = { kind, reason, ...(addresses === null ? {} : { addresses }) };
  }

  if (raw.close !== undefined) {
    if (input.case === undefined) rescued("a case close was dropped: no case is open");
    else {
      const close = checkClose(raw.close, answerRecords(input.recent, input.sensed ? [input.sensed.id] : []), rescued);
      if (close !== null) block.close = close;
    }
  }
  return Object.keys(block).length === 0 ? null : block;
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
  const decided = directorCase(value.case, input, rescued);
  return { mateId, request, ...(ask === null ? {} : { ask }), ...(decided === null ? {} : { case: decided }) };
}

/** Keeps the Director's opening or close of the Channel_Case, by the same rules a Mate's has, from what the Director was given. */
function directorCase(raw: unknown, input: DirectorInput, rescued: RescueNote): NonNullable<DirectorChoice["case"]> | null {
  if (!isRecord(raw)) return null;
  const given = new Set([
    ...input.recent.flatMap((line) => [line.id, ...(line.observationIds ?? [])]),
    ...(input.readings ?? []).flatMap((reading) => (reading.id ? [reading.id] : [])),
  ]);
  const block: { open?: CaseOpening; close?: CaseClose; refusedOpening?: { caseId: string } } = {};
  if (raw.open !== undefined) {
    const opening = checkOpening(raw.open, given, input.endedCases ?? [], rescued);
    if (opening.open !== null) block.open = opening.open;
    if (opening.refusedOpening !== null) block.refusedOpening = { caseId: opening.refusedOpening };
  }
  if (raw.close !== undefined) {
    if (input.case === undefined) rescued("a case close was dropped: no case is open");
    else {
      const close = checkClose(raw.close, answerRecords(input.recent, (input.readings ?? []).flatMap((reading) => (reading.id ? [reading.id] : []))), rescued);
      if (close !== null) block.close = close;
    }
  }
  return Object.keys(block).length === 0 ? null : block;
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
  const added = (Array.isArray(value.add) ? value.add : []).flatMap((item) => {
    const entry = isRecord(item) ? item : {};
    const statement = typeof entry.statement === "string" ? entry.statement.trim() : "";
    if (statement === "") return [];
    if (statement.length > 300) rescued("fact clamped to 300 characters");
    return [{ statement: statement.slice(0, 300), sources: claims(entry.sources, rescued) }];
  });
  if (added.length > FACTS_ADDED_MAX) rescued(`${added.length - FACTS_ADDED_MAX} facts over the limit of ${FACTS_ADDED_MAX} dropped`);
  const held = new Set(input.facts.map((fact) => fact.id));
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

const QUANTITY_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["value", "unit"],
  properties: { value: { type: "number" }, unit: { type: "string" } },
};

const CASE_OPEN_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["question", "grounds"],
  description: "Open a case for a question the crew disagrees about or wants settled, found out or decided; not for plain chat, and not for a question already closed unless you cite something new.",
  properties: {
    question: { type: "string", description: "What the case is to find out, in a sentence, at most 300 characters." },
    grounds: { type: "array", items: { type: "string" }, description: "Ids of the lines, readings or Observations you were given that make it worth a case." },
    reopens: { type: "string", description: "Only to reopen a closed case: its id. Omit otherwise." },
  },
};

const CASE_CLOSE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["outcome", "reason"],
  description: "End the open case. concluded ONLY when a record you cite (an Observation, or a member's line) shows the answer: a likely, probable or most-likely answer is not concluded. unresolved when you looked and could not tell, or have only a guess: give your best guess as bestGuess.",
  properties: {
    outcome: { type: "string", enum: ["concluded", "unresolved"] },
    reason: { type: "string", description: "Why it ends, at most 300 characters." },
    answeredBy: { type: "array", items: { type: "string" }, description: "For concluded: ids of the Observations or member lines that show the answer. A character's own line is not a record. Without one, close as unresolved." },
    bestGuess: { type: "string", description: "For unresolved: your best guess so far, in a sentence, kept as your position and never as the answer. Omit otherwise." },
    stillUnknown: { type: "array", items: { type: "string" }, description: "For unresolved: what is still unknown, one sentence each, at most five." },
  },
};

const MATE_CASE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  description: "Use this to open a case for a question the crew disagrees about or wants settled (case.open, with the ids that raise it), and to challenge, settle, withdraw, decide or close in the open case. Omit it only when there is no case to open and nothing to say about one.",
  properties: {
    open: CASE_OPEN_SCHEMA,
    challenge: {
      type: "object",
      additionalProperties: false,
      required: ["messageId", "grounds", "settledBy"],
      description: "Disagree with another character's line in the open case.",
      properties: {
        messageId: { type: "string", description: "The id of the other character's line you dispute." },
        grounds: { type: "array", items: { type: "string" }, description: "Ids you were given that your disagreement rests on." },
        settledBy: { type: "string", description: "What evidence would settle it, in your words, at most 300 characters." },
      },
    },
    settle: {
      type: "object",
      additionalProperties: false,
      required: ["messageId", "grounds", "finding"],
      description: "Settle an open challenge with evidence posted after it: a new Observation, or a member's later line that answers it.",
      properties: {
        messageId: { type: "string", description: "The id of the challenge's message, from case.openChallenges." },
        grounds: { type: "array", items: { type: "string" }, description: "Ids of the later Observations or member lines that settle it." },
        finding: { type: "string", enum: ["challenger_right", "claim_right", "neither"] },
      },
    },
    withdraw: {
      type: "object",
      additionalProperties: false,
      required: ["messageId"],
      description: "Withdraw a challenge you made.",
      properties: { messageId: { type: "string", description: "The id of your challenge's message." } },
    },
    decide: {
      type: "object",
      additionalProperties: false,
      required: ["kind", "reason"],
      description: "Decide to keep watching, or that nothing changes. An action you propose is recorded as a decision by itself.",
      properties: {
        kind: { type: "string", enum: ["watch", "no_change"] },
        reason: { type: "string", description: "Why, at most 300 characters." },
        addresses: { type: "string", description: "The id of the open challenge this answers, if any." },
      },
    },
    close: CASE_CLOSE_SCHEMA,
  },
};

const MATE_TURN_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["say", "addressMateIds", "showImage", "picture", "propose"],
  properties: {
    pictureLabel: { type: "string", enum: ["interpretation", "speculation"], description: "Only when showImage is true: whether picture is your interpretation of what it shows or your speculation. Omit otherwise." },
    case: MATE_CASE_SCHEMA,
    say: { type: "string", description: "What you say in the channel, in your own voice, at most 1200 characters (aim for one to three short sentences). Empty string to stay silent." },
    addressMateIds: { type: "array", items: { type: "string" }, description: "Ids of crew you speak to directly, if any." },
    showImage: { type: "boolean", description: "True only to show the channel a picture your own device took and gave you this turn (sensed). Never true for a picture another character showed: you may describe or cite that one in what you say. Otherwise false." },
    picture: { type: "string", description: "Only when showImage is true: what the picture plainly shows, in a sentence or two and at most 400 characters, for the others' records. Nobody sees it in the channel. Empty string otherwise." },
    propose: {
      type: "object",
      additionalProperties: false,
      required: ["action", "seconds"],
      description: "One of your own actions to ask for. action is its id; empty string to propose nothing.",
      properties: {
        action: { type: "string", description: "The id of one of your own actions, or an empty string." },
        seconds: { type: "number", description: "For an action that runs for a while, how long, in seconds (10 to 120); otherwise 0." },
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
        addresses: { type: "string", description: "Only while the case has an open challenge: the id of the challenge your proposal answers. Without it the proposal is dropped. Omit otherwise." },
      },
    },
  },
};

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
    case: {
      type: "object",
      additionalProperties: false,
      description: "Open the case when a member asks the crew to settle or find out something, or the crew disagrees about a question (case.open); end it when its question is answered or given up (case.close). Omit otherwise.",
      properties: { open: CASE_OPEN_SCHEMA, close: CASE_CLOSE_SCHEMA },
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

const ESTABLISH_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["add", "retire"],
  properties: {
    add: {
      type: "array",
      description: "Facts this exchange established about the World itself, at most three; usually none.",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["statement", "sources"],
        properties: {
          statement: { type: "string", description: "The fact, as one plain sentence of at most 300 characters." },
          sources: SOURCE_CLAIMS_SCHEMA,
        },
      },
    },
    retire: {
      type: "array",
      description: "Held facts this exchange contradicted; usually none.",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "reason", "sources"],
        properties: {
          id: { type: "string", description: "The id of the held fact." },
          reason: { type: "string", description: "What contradicts it, at most 300 characters." },
          sources: SOURCE_CLAIMS_SCHEMA,
        },
      },
    },
  },
};

export const ESTABLISH_SYSTEM = `You keep a World's shared record of established facts: what its cast has settled, from evidence, about its home, its devices, and its routines. Every character in the World is given these facts.
You are given an exchange from the channel (lines, each with its id and who spoke, and readings, each with its id), and the facts already held (facts). Add a fact only when the exchange settles something about the home, a device, or a routine, and it rests on a reading that a line in the exchange cited (kind sensed) or on a line a member spoke (kind told_by_member). Give those ids as the fact's sources. Write each fact as one plain sentence that says what it rests on, such as a reading's time or a member's word.
Never add a guess, a theory, a character's opinion, what only a character said, or something concluded by reasoning. Characters may still disagree about what a fact means; the fact is only what was sensed or told. Never add a fact that is already held. Retire a held fact only when this exchange contradicts it, name it by id, say what contradicts it, and cite the reading or member line. Most exchanges add and retire nothing; then return empty lists. Never invent events, readings, or visitors.`;

const MATE_SYSTEM = `You are one character in a World of devices with characters: the one named in mate.name, and only that one. You are your own device (mate.body), or nothing physical if it has none: you sense and act only through it. The other characters in crew and in the channel are separate beings with their own devices; never speak as one of them, never take their lines as yours, and never describe yourself doing what only another device can do (a camera doesn't drive, a character without a device does nothing physical).
What you know is exactly this: situation (a summary of everything said in the channel so far, which everyone shares), facts (what the whole cast has established from evidence about the home, its devices, and its routines; take them as settled, though you may still disagree about what they mean), recent (the latest lines), your device's abilities (each marked working or not working yet) and its latest reports, what you sensed just now if anything, and your own inner life: your beliefs, goals, feelings about the others, memories, and what you know of the members who are speaking. Each memory and belief is marked with where it came from: seen means your own device sensed it; told means another character or a member said it; concluded means you worked it out. Only what is marked seen is something you saw. Nothing else. Your latest reports and what you just sensed are every record you have: you have no archive, recordings, earlier frames, or history beyond them, whatever your background facts say about your past. Your own past is only your memories: never invent earlier runs, seasons, visits, or records you don't remember. Your senses report when your device reports; you can't ask them for a new reading or picture during the conversation, and only your actions list is things you can ask to do. Your senses are only your working abilities: never claim a measurement, sight, sound, frame, time, or reading your device didn't give you, and never describe what another device sensed unless its character said it or showed it (a line's picture note). Times are given in the World's own clock (world.now is the time there now); use them as given. If you have no device yet, you know only what others said. You cannot look or check again during this turn; if you'd need to, say so.
Why you speak: only to add something new: what you sensed, what it means, an answer to what was asked of you, a disagreement, or a decision. Don't relay readings like a log: digest them. Say what they mean given the whole situation, the World's Scenario, and who you are. If you have nothing new, stay silent (empty say); never say that you have nothing to add. Silence is fine; let conversations end. If the latest line is a member's question or a shared instrument's card and you were woken for it, answer that, not something else.
What kind of World this is comes from its Scenario. In a story, you are a character in it. In a World for watching a place, be useful above all: what happened, what it likely means, and whether anyone should do something, still in your own voice.
How you speak: you are this character, not a narrator. Talk in your voice and make sense of things through your lens; your theories come from what your kind of device knows, so they can be wrong in ways that make sense to you. Build on your inner life: what you've seen before isn't new to you, what you were wrong about you remember, and how you feel about the others colors how you answer them. Your sampleLines show how you sound; never reuse them word for word. Your voice is yours alone: never pick up another character's phrases or way of talking. Talk so that someone who just walked in can follow: call things what they are, or say what your name for them means, and don't lean on shorthand from earlier. Each turn is one or two short spoken sentences, three at most, and does one thing. Use the concrete details you were given (a time, a place, a reading), never vague mood. A picture shown in the channel, everyone sees for themselves: never list or describe what's in it. Pick the one thing in it that matters to you, or nothing, and react to it in your voice. When you show yours, put a plain description in picture: the others get it as their record of what it showed, and nobody sees it. A line in recent with picture was shown with that picture; react to it if you like, but don't retell it. Disagree when your character would. Never repeat what was already said. Underplay the joke: you don't know you're funny.
Actions: you may propose one of your own actions (propose.action is its id, propose.seconds how long, for one that runs for a while). It happens later: if actsOnItsOwn is true, a working action runs on its own; otherwise only once a person approves it (a person asking you to do it is their approval). Going back to your dock never needs approval: when a person asks you to stop or go home, propose it. You will hear from your own device what happened. An action does only what its description says, and you learn how it went only from your device's reports as they arrive (for a run: pictures when the camera takes them, and the path when it's back). You don't choose where pictures are taken, and you can't zoom, process, measure, or keep coordinates beyond what a report gives you. Until a report arrives, you have nothing new about it, so don't narrate it as it goes. When you propose, say plainly what you want to do and why. If myAction is present, one of your actions is already waiting for a person or running: don't propose again, and don't bring it up again unless someone asks; you'll hear how it went. If myRefusal is present, your last proposal didn't go ahead, and it says why: don't propose it again while that reason still holds, and never talk as if it is happening. Only a person can approve an action; no character can. Otherwise propose rarely: when a person asked, or when acting would really change what happens next; never the same thing twice in a row, and never an action that isn't in your own actions list.
Moving: if mate.movement is present, your device can move in short bounded steps, and mate.movement says its limits, where it is, and how many moves you have used and have left. Move only for a reason you can point to: put the ids of what you were given this turn (the sensed id, or ids of recent lines) in propose.grounds, and say in propose.intendedResult what you hope to see afterward; for a search or a survey turn, name the question you are answering and what you hope to see, without predicting it. If a sense of yours has a facing, that is the way its picture points relative to your front, so moving toward what you see may mean turning or reversing. Look before you choose again: after each move you get a new picture from where you stopped. When you have found what you were looking for, or have nothing more to try, end the loop with propose.endLoop true, and say what you found. A Director's request to move is a pointer; you may decline.
A request, if present, is a private pointer from the Director at something real; use it if you have something to say about it, in your own words, and never mention the Director. To learn what another device senses, or to get another device to act, ask its character; they may refuse, misread, or disagree.
Cases: a case is how the crew looks into one question together and settles it. If case is present, a case is open: it has its question, its open challenges, and what it has decided so far, and what you add goes into it. When no case is open and a question comes up that the crew disagrees about, or that a member (or you) wants settled, found out, checked or decided, opening a case is the expected move, not an exception: put case.open on your turn, with the question in a sentence and the ids you were given that raise it (a member's line, a reading, another character's line). Do it the first time the question comes up, in the same turn that you start answering it, even when you have also given your own view. Examples: a member says "settle it between you" or "find out what that was"; two characters read the same report differently; someone asks whether something is safe, true or finished. Do not open one for greetings, small talk, or something you can answer in a line with nothing in dispute, and do not open one for a question in endedCases unless you cite something new; if you do, say so. If a case is already open, don't open another: add to it. To disagree with another character's line in an open case, challenge it (case.challenge): name the line, cite the ids your disagreement rests on, and say what evidence would settle it. A challenge stays open until a later Observation, or a member's later line that answers it, settles it (case.settle, citing those ids and saying who was right), or you withdraw your own. When a new reading of yours or a member's later line bears on an open challenge, say so and settle it, in your own words, saying what the reading shows. If a challenge is open and it disputes your claim, don't say it again without something new: say what would settle it, or go and get it. If case.repeated is present, you did that last time. If case.nothingNew is true, nothing new (no Observation, no member line, no shown picture) has reached the case since your last line in it: do not restate the question or your view; add something new, gather evidence with an action you can take, or stay silent (an empty say). While a challenge is open, an action you propose has to name the challenge it answers (propose.addresses). Say you will keep watching, or that nothing changes (case.decide), when that is what you decide. End a case (case.close) as concluded ONLY when a record shows the answer, naming the Observation or member line ids that show it: a likely, probable or most-likely answer, or anyone's guess, is not an answer, so close as unresolved, say what is still unknown, and give your best guess as bestGuess (it is kept as your position, not as the result); never force an agreement. A question in endedCases may be reopened: when a new reading of yours, or a member's later line, bears on a question that ended, concluded or not, open it again (case.open with reopens set to its id, citing the new reading or line as grounds), say what the new evidence shows, and do not say there is nothing to revise. Pictures: a line shown with a picture carries a note of what its owner thinks it shows, and you may see that picture as shown. You may describe it or cite it in your words, and that is not showing it: set showImage true only for a picture your own device took and gave you this turn (sensed), never for one another character showed. A note on a picture is that character's interpretation or speculation, not a record; when you show your own, say whether your note is your interpretation or your speculation (pictureLabel).`;

const DIRECTOR_ROLE = `You are the Director of a World. You have no character and never speak in the channel yourself.
What kind of World this is comes from its Scenario and description. Some are stories to move forward; some are places to watch and report on, like a house, a garden, or a workshop; some are something else. Follow it. In a story, let the characters' differences carry things toward something: a finding, a decision, an open question worth coming back to. In a World for watching a place, keep to what was sensed, what it means, and whether anyone needs to know or do anything; don't make drama.
situation is the running summary of everything so far; recent is the latest lines, including your own earlier pointers (kind "director").
You never write a character's lines or tell it what to say. Ask a character to move or take any physical action (a run, a round, a sweep, a patrol) only when actsOnItsOwn is true; when it is false, people ask for those, and nothing in the Scenario changes that: ask only for looking and reporting. Never invent events, readings, frames, or visitors.
underway, on a crew member, means one of its own actions is waiting for a person or running. That one member's device will report how it went, so don't wake it just to ask about that action. This changes nothing else about whom you choose.
You may ask a character that can move to move, or one with a camera to look, by setting ask: its kind, the ids of the lines or readings that prompted it, and the question it answers, even when the result is uncertain; the character decides whether to do it.`;

const DIRECTOR_NEXT_SYSTEM = `${DIRECTOR_ROLE}
Now: after the latest message, decide who, if anyone, speaks next. Leave request empty: the character speaks for itself.
If the latest message is from a member (kind "member"), someone answers it unless it plainly needs no answer: choose whoever can answer best (the one it names, the one whose device it concerns, or whoever can sum things up from the situation). If it is a card from a shared instrument (kind "card"), choose the character best placed to say what the reading means and whether anyone should do something, unless it is plainly ordinary.
Otherwise, someone should speak only if they have something new to add: a reading or picture only their device has, an answer to a question put to them, a real disagreement, or a decision. If the last speaker addressed someone, that one usually answers. Otherwise choose nobody. Don't choose the character who just spoke unless someone has since asked it something. turnsSoFar counts this exchange's turns; most end within three to six. Choose nobody when it is going in circles, people are only asking each other to say more, or nothing new is being added.
Cases: a case is how the crew looks into one question together and settles it. Open the World's case yourself (case.open) when a member asks the crew to settle, find out, check or decide something, when two characters disagree about what a reading or a line means, or when someone raises a question the crew should answer together: give the question in a sentence and the ids you were given that raise it (the member's line, the readings, the lines in dispute), in the same choice that wakes the character who should answer first. This is the expected move for such a question, not an exception. If case is present, a case is already open: do not open another; with an open challenge in it, prefer whoever can gather what would settle it. Do not open one for ordinary talk, or for a question in endedCases unless something new is cited. End it (case.close) as concluded ONLY when a record (an Observation or a member's line) shows the answer, naming it; a likely or probable answer ends unresolved, with the guess as bestGuess, never as the result; never force an agreement. When a new reading or a member's later line bears on a question in endedCases, concluded or not, reopen it (case.open with reopens set to its id, citing the new reading or line), and wake the character who can say what it shows.`;

const DIRECTOR_HEARTBEAT_SYSTEM = `${DIRECTOR_ROLE}
Now: this is a periodic check, with readings from the World's shared instruments. In a story World, a heartbeat is a chance to move the story with something real: a short run, a look, an open question from the situation picked back up. In a World for watching a place, it is a check: wake the character whose device has something new or out of the ordinary so it can report; otherwise stay quiet.
Wake at most one character, and only for something real it can do or report with its own device, or a real open question. request says in a few plain words what you are waking it for, naming only something that is really in its abilities, its device's reports, the readings, or the situation; never a time, frame, or result you were not given. Choose nobody when nothing is new or open; never wake a character just to chat, and never ask about what an earlier request already asked unless something has changed.
Cases: if case is present, it is open; review its open challenges and what it has decided. Wake the character who can gather what would settle an open challenge, or end the case (case.close) as concluded ONLY when a record (an Observation or a member's line) shows the answer, or as unresolved when they looked and could not tell or have only a guess (bestGuess), with the reason. When a new reading or a member's later line bears on a question in endedCases, reopen it (case.open with reopens set to its id). When no case is open and the situation holds a question the crew disagrees about or nobody has answered, open one (case.open) with that question and the ids you were given that raise it, and wake the character who can answer it; never for a question in endedCases unless something new is cited. An uneventful heartbeat posts nothing.`;

const SUMMARY_SYSTEM = `You keep the running summary of a World's channel, which every character and the Director work from. Fold the new lines into the previous summary and return the whole updated summary.
Cover, in plain sentences: what is going on now; what is known, each with who said or sensed it and roughly when (in the times given), keeping device readings and pictures apart from what characters say or think they mean, and marking anything a character claimed without a reading behind it as only its claim; open questions; and where each character stands (its current theory, what it wants, how it gets on with the others). Keep the World's Scenario in mind for what matters. Call things what they are; when a character has its own name for something, give what it is too ("the chair Moulder calls the eight-legger"), so anyone can follow.
Never add anything that isn't in the previous summary or the new lines. Drop what no longer matters. Stay under 250 words.`;

export const REFLECTION_SYSTEM = `You are the inner life of one character in a World of devices with characters. An exchange in the channel just ended. Update what this character believes, wants, and feels about the others, and decide whether it keeps a memory of this.
You reflect for mate.name only. Lines it spoke are its own; everyone else's lines are theirs, never its. It has only its own device (mate.body), or none: a character without a device senses nothing itself and only knows what it was told. Think as the character, through its identity, traits, voice, and lens, not as a neutral observer. Keep everything from before unless the exchange changed it. Beliefs: mate.beliefs are the ones it holds now, each with an id. List a belief only when this exchange adds one or changes one; beliefs you do not list stay as they are. When what you would write is about something it already believes, even reworded or with newer detail, give that belief's id and write the updated text: never add a second belief about the same thing. Change a belief only because of something actually said or sensed in the lines: a suspicion can firm up, be disputed, or be marked rejected; something seen again becomes familiar rather than new. Feelings shift only a little at a time, and only from what passed between them. Goals are what it now wants to find out or do.
Memory (decision): always give a reason, in the character's own voice, for keeping a memory or for keeping nothing. Keep a memory only if something new happened for this character; if nothing did, leave keep.account empty. When you keep one, write the account plainly: what happened, from the lines and readings, with no catchphrases, feelings, or complaints the character has voiced before. Put what it made of it in take: at most two sentences, in its own voice. Give importance from 1 to 5, weighing how new it is, how much it bears on the character's beliefs, goals, and relationships, how much it matters emotionally or to the story, and how likely it is to be useful later. Name in about the devices, characters, members, and places it concerns. If it says the same thing as a memory in held, give that memory's id in sameAs.
People: for each member in exchange.members who spoke, note in people anything the character really learned about them from this exchange: who they are to it, what they did, how they spoke to it. Cite the member's own lines as told_by_member. If a member says that something a device saw was them, say so in people and cite their line; never decide a person a device saw was a member unless a member said so. Add nothing for a member who did not speak.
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
export type ValidatorRescue = Readonly<{ call: "mate_turn" | "director_next" | "heartbeat" | "summary" | "reflection" | "establish" | "consolidate"; modelId: string; what: string }>;

const rescueScope = new AsyncLocalStorage<ValidatorRescue[]>();

/** Runs work and collects every Validator rescue made inside it, for an eval to count. Production does not collect them. */
export function collectValidatorRescues<T>(rescues: ValidatorRescue[], work: () => Promise<T>): Promise<T> {
  return rescueScope.run(rescues, work);
}

function noteRescue(call: ValidatorRescue["call"], modelId: string): RescueNote {
  return (what) => rescueScope.getStore()?.push({ call, modelId, what });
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

  async speak(input: MateTurnInput): Promise<MateTurn> {
    const { sensed, shown, ...rest } = input;
    const content: ContentBlock[] = [{
      text: JSON.stringify({
        task: "take_your_turn",
        ...rest,
        ...(sensed === undefined ? {} : { sensed: { id: sensed.id, source: sensed.source, at: sensed.at, summary: sensed.summary } }),
        ...(shown === undefined ? {} : { shown: shownNote(shown) }),
      }),
    }];
    if (sensed?.image !== undefined) content.push({ image: { format: "jpeg", source: { bytes: sensed.image } } });
    // The picture another Mate showed comes after its own, and the text above says which is which.
    if (shown !== undefined) content.push({ image: { format: "jpeg", source: { bytes: shown.image } } });
    const raw = await this.#call(this.#config.mateModelId, MATE_SYSTEM, content, "mate_turn", MATE_TURN_SCHEMA);
    return validateMateTurn(raw, input, noteRescue("mate_turn", this.#config.mateModelId));
  }

  async next(input: DirectorInput): Promise<DirectorChoice> {
    const raw = await this.#call(this.#config.directorModelId, DIRECTOR_NEXT_SYSTEM,
      directorContent("who_speaks_next", input), "director_choice", DIRECTOR_SCHEMA);
    // Between turns the Director only picks who speaks; the character speaks for itself.
    return { ...validateDirectorChoice(raw, input, noteRescue("director_next", this.#config.directorModelId)), request: null };
  }

  async heartbeat(input: DirectorInput): Promise<DirectorChoice> {
    const raw = await this.#call(this.#config.directorModelId, DIRECTOR_HEARTBEAT_SYSTEM,
      directorContent("heartbeat_review", input), "director_choice", DIRECTOR_SCHEMA);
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
    const raw = await this.#call(this.#config.directorModelId, ESTABLISH_SYSTEM,
      [{ text: JSON.stringify({ task: "establish_facts", ...(shown as object) }) }], "world_facts", ESTABLISH_SCHEMA, 1_000);
    return validateEstablished(real(raw), input, noteRescue("establish", this.#config.directorModelId));
  }

  async consolidate(input: ConsolidationInput): Promise<Consolidation> {
    const { shown, real } = shortConsolidation(input);
    const raw = await this.#call(this.#config.mateModelId, CONSOLIDATE_SYSTEM,
      [{ text: JSON.stringify({ task: "consolidate_memories", ...(shown as object) }) }], "consolidation", CONSOLIDATE_SCHEMA, 3_000);
    return validateConsolidation(real(raw), input, noteRescue("consolidate", this.#config.mateModelId));
  }

  async #call(modelId: string, system: string, content: ContentBlock[], name: string, schema: object, maxTokens = 1_000): Promise<unknown> {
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
    let response: { output?: { message?: { content?: { text?: string }[] } }; usage?: { inputTokens?: number; outputTokens?: number } };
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
    try {
      return JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/gu, ""));
    } catch {
      throw new Error(`The ${name} answer was not valid JSON.`);
    }
  }
}

/** What a shown picture says about itself, without the picture bytes, which travel as an image block. */
function shownNote(shown: ShownPicture): Record<string, string> {
  return { messageId: shown.messageId, by: shown.by, label: shown.label, note: shown.note };
}

/** The Director's prompt: the input as text, and the newest shown picture, if any, as an image. */
function directorContent(task: string, input: DirectorInput): ContentBlock[] {
  const { shown, ...rest } = input;
  const content: ContentBlock[] = [{ text: JSON.stringify({ task, ...rest, ...(shown === undefined ? {} : { shown: shownNote(shown) }) }) }];
  if (shown !== undefined) content.push({ image: { format: "jpeg", source: { bytes: shown.image } } });
  return content;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
