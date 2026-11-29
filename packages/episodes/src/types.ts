/**
 * Day_Material: everything about one local day of a World that its episode may draw on, grouped by Moment, and the
 * Episode_Plan made from it. The model sees short keys (`c3`, `t12`, `l7`, `m1`, …); every item keeps its stored id
 * beside its key, so a saved plan can name what it showed and cited (Requirement 6.5).
 */

/** A still, clip or reading that a device of the World recorded. */
export type Capture = Readonly<{
  key: string;
  kind: "still" | "clip" | "reading";
  /** The stored media object's id for a still or clip; the Observation's id for a reading. */
  storedId: string;
  /** The Observation it came from. */
  observationId: string;
  /** ISO time it was captured. */
  at: string;
  /** Wall-clock time in the World, e.g. "07:14", for on-screen stamps. */
  localTime: string;
  /** The device it came from, as its World names it. */
  source: string;
  /** What it shows, in plain words, as the device reported it. */
  text: string;
  /** Local file for a still or clip, once fetched; never shown to the model. */
  mediaPath?: string;
  reading?: Readonly<{ label: string; value: string; unit?: string }>;
}>;

/** Who a Mate is, from its profile, for the Episode_Writer. */
export type CrewProfile = Readonly<{
  identity: string;
  traits: readonly string[];
  /** How it talks. */
  voice: string;
  background: string;
  sampleLines: readonly string[];
}>;

export type CrewMate = Readonly<{
  key: string;
  mateId: string;
  /** Its name as the World names it. */
  name: string;
  profile: CrewProfile;
  /** What its Body can sense and do, in plain words; empty when it has no Body. */
  body: string;
  /** Its Mate_Voice: its speaking voice setting, or the platform's default. */
  voice: string;
}>;

export type Member = Readonly<{ key: string; memberId: string; name: string }>;

export type PreviousEpisode = Readonly<{
  dayNumber: number;
  title: string;
  summary: string;
  openQuestions: readonly string[];
  /** A still or clip it showed, for a "previously" shot. */
  cover?: Capture;
}>;

export type DayFact = Readonly<{
  key: string;
  storedId: string;
  text: string;
  /** ISO time it began to hold. */
  since: string;
  /** The fact it replaced, when it changed one. */
  before?: string;
  changedToday: boolean;
  /** False for a fact that stopped holding during the day: it was retired or replaced, and is no longer true. */
  holds: boolean;
  /** ISO time it stopped holding, when it did. */
  retiredAt?: string;
}>;

export type DayBelief = Readonly<{
  key: string;
  storedId: string;
  mateKey: string;
  summary: string;
  disposition: string;
  changedToday: boolean;
  /** Its wording before it changed today. */
  before?: string;
}>;

export type DayMemory = Readonly<{
  key: string;
  storedId: string;
  mateKey: string;
  account: string;
  take: string;
  keptToday: boolean;
}>;

export type MomentThought = Readonly<{
  key: string;
  storedId: string;
  mateKey: string;
  text: string;
  /** False for an Unsaid_Thought. */
  spoke: boolean;
  importance: number;
  /** The line it became, when it was said. */
  lineKey?: string;
}>;

export type MomentLine = Readonly<{
  key: string;
  storedId: string;
  by: Readonly<{ kind: "mate" | "member" | "director" | "card"; key?: string; label: string }>;
  text: string;
  /** What the speaker said a picture it showed shows: its interpretation, not a record of the picture. */
  pictureNote?: string;
  /** The captures it showed or cited. A member's pictures are never among them. */
  captureKeys: readonly string[];
}>;

export type MomentAction = Readonly<{
  key: string;
  storedId: string;
  /** The Mate that asked for it; absent for an action the owner asked for directly. */
  mateKey?: string;
  asked: string;
  /** The line that proposed it. */
  lineKey?: string;
  outcome: string;
  reason?: string;
  resultCaptureKeys: readonly string[];
}>;

export type Moment = Readonly<{
  key: string;
  startedAt: string;
  localTime: string;
  /** What it began with: something sensed, a line told, or an action's result. */
  began: Readonly<{ kind: "sensed" | "told" | "result"; captureKeys: readonly string[]; lineKey?: string }>;
  captures: readonly Capture[];
  thoughts: readonly MomentThought[];
  lines: readonly MomentLine[];
  actions: readonly MomentAction[];
}>;

export type DayMaterial = Readonly<{
  world: Readonly<{
    name: string; description: string; scenario: string; timeZone: string;
    /** YYYY-MM-DD. */
    localDate: string;
    dayNumber: number;
  }>;
  crew: readonly CrewMate[];
  members: readonly Member[];
  /** The running World summary when the day began: background only, never a Line_Source or a Capture. */
  summaryAtStart: string;
  previousEpisodes: readonly PreviousEpisode[];
  facts: readonly DayFact[];
  beliefs: readonly DayBelief[];
  memories: readonly DayMemory[];
  moments: readonly Moment[];
  /** How many whole Moments, Memories and Beliefs were left out to fit the Episode_Writer, or null when nothing was. */
  leftOut: Readonly<{
    moments: number; memories: number; beliefs: number;
    /** The day's fixed parts trimmed because they alone were over the budget, in the order they went. */
    trimmed: readonly string[];
    reason: string;
  }> | null;
}>;

/** The Episode_Shape: the parts of an episode, in order. */
export const PARTS = ["hook", "title", "previously", "moment", "settled", "action", "close", "end_card"] as const;
export type Part = (typeof PARTS)[number];

/** How a shot's line is given: said aloud, thought aloud, a member's words shown as text, or no line. */
export const LINE_KINDS = ["said", "thought", "member_text", "none"] as const;
export type LineKind = (typeof LINE_KINDS)[number];

/** Something the writer states, with the keys of the records it rests on. */
export type Cited = Readonly<{ text: string; cites: readonly string[] }>;

/** What the Episode_Writer settles before it writes any shot. */
export type DayStory = Readonly<{
  /** Empty when `noThroughline`. */
  throughline: string;
  noThroughline: boolean;
  /** One to three Moments that carry it. */
  moments: readonly Readonly<{ momentKey: string; why: string; cites: readonly string[] }>[];
  /** Crew keys of the Mates at its centre. */
  centre: readonly string[];
  changed: readonly Cited[];
  open: readonly Cited[];
  /** The writer's own reading of the World's configuration, recorded for the owner; no code branches on it. */
  tone: "story" | "account" | "other";
}>;

export type Shot = Readonly<{
  part: Part;
  /** The capture on screen; empty only for the title and end cards. */
  captureKey: string;
  /** A Crew key for `said` and `thought`, a member key for `member_text`, empty for `none`. */
  speaker: string;
  kind: LineKind;
  /** Empty when nobody speaks. */
  line: string;
  /** The keys of its Line_Sources. */
  sources: readonly string[];
  /** Suggested length; the voice length sets the final length. */
  seconds: number;
}>;

export type EpisodePlan = Readonly<{
  story: DayStory;
  title: string;
  /** One paragraph remembered for later episodes. */
  summary: string;
  openQuestions: readonly Cited[];
  postCaption: string;
  hashtags: readonly string[];
  shots: readonly Shot[];
}>;

/**
 * A shot as the stored plan keeps it: with the stored id of its capture (the media object's for a still or clip, the
 * Observation's for a reading) and of each source. An earlier episode's cover is the first shot whose `captureId` is a
 * still or clip that is still available (`loadDay`).
 */
export type StoredShot = Shot & Readonly<{ captureId: string | null; sourceIds: readonly string[] }>;

/** The plan as `app.episode.plan` and `plan.json` keep it. */
export type StoredEpisodePlan = Omit<EpisodePlan, "shots"> & Readonly<{
  shots: readonly StoredShot[];
  leftOut: DayMaterial["leftOut"];
  /** The Episode_Writer's model. */
  modelId: string;
}>;
