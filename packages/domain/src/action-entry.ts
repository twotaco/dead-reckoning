/**
 * An Action_Entry: the part of a physical capability's registry definition that describes the action
 * (the `action` object beside its name, kind and summary). The database checks it when it is saved
 * (`catalog.check_action_entries`) and checks a proposal's settings against it (`app.action_command`).
 */
export type ActionSettingEntry =
  | Readonly<{
    type: "number"; label?: string; unit?: string; min: number; max: number; step?: number; default: number;
    /** Steer gateway cameras: on each device the setting accepts only values inside the range its owner set. */
    ownerRange?: boolean;
    /** Filled in for a Mate from its own device, never in the registry: why it cannot use the setting yet. */
    note?: string;
  }>
  | Readonly<{ type: "choice"; label?: string; choices: readonly string[]; default: string }>
  /**
   * Steer gateway cameras: one of the device's own Saved_Views, by name. It has no choices and no default in the
   * registry: the device's views are its choices, and the stored command gains the view's `pan`, `tilt` and `preset`.
   */
  | Readonly<{
    type: "view"; label?: string;
    /** Filled in for a Mate from its own device, never in the registry: the names of the device's views. */
    choices?: readonly string[];
    /** Filled in for a Mate when the device has no views yet. */
    note?: string;
  }>;

/** What a Mate is told when its device has no views yet. Its own Mate names views too (A Mate learns its own Body, 5.1). */
export const NO_VIEWS_NOTE = "no views saved yet; the owner saves them on the device's page, and you can name one from a picture of yours that says where you pointed";

/**
 * An entry as one device's Mate is given it (Steer gateway cameras, Requirement 4.3): a view setting gets that
 * device's view names as its choices, and a setting the owner limits gets that device's range as its smallest and
 * largest, or keeps the entry's own range when none is saved (Requirement 4.5); a view setting says plainly when there
 * are no views. Any other setting, and an entry with neither, is unchanged.
 */
export function entryForDevice(
  entry: ActionEntry,
  viewNames: readonly string[],
  ranges: Readonly<Record<string, Readonly<{ smallest: number; largest: number }>>>,
): ActionEntry {
  if (entry.settings === undefined) return entry;
  const settings = Object.fromEntries(Object.entries(entry.settings).map(([name, setting]): [string, ActionSettingEntry] => {
    if (setting.type === "view") {
      return [name, viewNames.length === 0 ? { type: "view", ...labelOf(setting), choices: [], note: NO_VIEWS_NOTE }
        : { type: "view", ...labelOf(setting), choices: [...viewNames] }];
    }
    if (setting.type === "number" && setting.ownerRange === true) {
      const range = ranges[name];
      if (range === undefined) return [name, setting];
      const fallback = ownerRangeDefault(setting, range.smallest, range.largest);
      return [name, fallback === null
        ? { ...setting, min: range.smallest, max: range.largest, note: NO_STEP_IN_RANGE_NOTE }
        : { ...setting, min: range.smallest, max: range.largest, default: fallback }];
    }
    return [name, setting];
  }));
  return { ...entry, settings };
}

/** What a Mate is told when the owner's range is narrower than one step of the setting. */
export const NO_STEP_IN_RANGE_NOTE = "the owner's range holds no value it can be set to";

/**
 * The value a setting the owner limits takes when a proposal leaves it out: the registry default moved inside the
 * owner's range and onto its step, as the database fills it (`app.owner_range_default`, migration 72). Null when the
 * range holds no step at all.
 */
export function ownerRangeDefault(setting: Readonly<{ default: number; step?: number }>, smallest: number, largest: number): number | null {
  let amount = Math.min(largest, Math.max(smallest, setting.default));
  const step = typeof setting.step === "number" && setting.step > 0 ? setting.step : undefined;
  if (step === undefined) return amount;
  // Whole numbers of steps, written with the step's own decimals, so 0.3 is 0.3 and not 0.30000000000000004.
  const decimals = (String(step).split(".")[1] ?? "").length;
  const onStep = (count: number) => Number((count * step).toFixed(decimals));
  // Halves away from zero, as PostgreSQL's round() does.
  const ratio = amount / step;
  amount = onStep(Math.sign(ratio) * Math.round(Math.abs(ratio) + 1e-9));
  if (amount < smallest) amount = onStep(Math.ceil(smallest / step - 1e-9));
  if (amount > largest) amount = onStep(Math.floor(largest / step + 1e-9));
  return amount >= smallest && amount <= largest ? amount : null;
}

function labelOf(setting: Readonly<{ label?: string }>): { label?: string } {
  return setting.label === undefined ? {} : { label: setting.label };
}

/** The names of a view setting's command fields that the view fills when the action is stored. */
export const VIEW_FILLS: readonly string[] = ["pan", "tilt", "preset"];

import type { Expectation } from "./outcome-classifier.js";

export type ActionReturns = "picture" | "reading" | "path" | "nothing";

export type ActionEntry = Readonly<{
  label: string;
  does?: string;
  do: string;
  settings?: Readonly<Record<string, ActionSettingEntry>>;
  returns: ActionReturns;
  /** Roughly how many seconds until the result, when `returns` is not `nothing`. */
  within?: number;
  /**
   * What a fresh reading must show for the action to have worked: a read capability of the same model that
   * `becomes` a value, or `changes`. Without one, the outcome rests on what the action returns arriving.
   */
  expect?: Expectation;
  /**
   * The read capability of the same model whose fresh Observation is what the action returns, such as a robot's path
   * reading for a run. Without one, only the device's own linked answer to the action counts as what it returned.
   */
  answeredBy?: string;
  /**
   * A board's voice and sense of motion: false when the action is not a Mate's to ask for, such as saying a line aloud
   * (the system queues it) or showing a colour (the owner's Try it). Absent means a Mate is given it.
   */
  mate?: boolean;
  /**
   * A Mate knows its Body: for an action that gives something back, the shortest time in whole seconds between two uses
   * of it by one Mate for itself (For_Itself). Without one, DEFAULT_USE_INTERVAL_SECONDS applies.
   */
  useInterval?: number;
}>;

/** The shortest time between two For_Itself uses of one action by one Mate, when its entry gives none (app.mark_for_itself). */
export const DEFAULT_USE_INTERVAL_SECONDS = 60;

/**
 * A Mate learns its own Body: what can go wrong when a physical action runs, from its registry definition (`risk`).
 * `none` changes nothing in the world, `low` changes something harmless that is put back or easily undone, `high` could
 * cause harm or cannot be safely undone by the device itself.
 */
export type Risk = "none" | "low" | "high";

const RISKS: readonly Risk[] = ["none", "low", "high"];

/** A capability definition's Risk: the one it gives, or `high` when it gives none (or one that is not a Risk). */
export function riskOf(definition: unknown): Risk {
  const risk = isRecord(definition) ? definition.risk : undefined;
  return typeof risk === "string" && (RISKS as readonly string[]).includes(risk) ? risk as Risk : "high";
}

/** The riskiest of several Risks, as when more than one entry gives one capability; none given is `high`. */
export function riskiest(risks: readonly Risk[]): Risk {
  if (risks.length === 0 || risks.includes("high")) return "high";
  return risks.includes("low") ? "low" : "none";
}

/** Whether a Mate may run an action of this Risk on its own in a live World inside its hours, tested or not. */
export function actsWithoutAPerson(risk: Risk): boolean {
  return risk === "none" || risk === "low";
}

/** Whether a Mate is given this action: every entry is, unless it says `mate: false`. */
export function forMate(entry: ActionEntry | undefined): boolean {
  return entry?.mate !== false;
}

/** The `do` verb of the action a board runs to say a Mate's line aloud; the system queues it, never a Mate. */
export const SPEAK_VERB = "speak";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Reads an `action` object off a registry definition, or undefined when it has none (or an unusable one). */
export function actionEntryOf(definition: unknown): ActionEntry | undefined {
  if (!isRecord(definition) || !isRecord(definition.action)) return undefined;
  const entry = definition.action;
  return typeof entry.label === "string" && typeof entry.do === "string" ? entry as unknown as ActionEntry : undefined;
}

/**
 * The one name for an action, wherever it is shown: the entry's label with each `{setting}` filled from the
 * settings given (else the entry's default), else the definition's summary, else its capability name.
 */
export function actionLabel(
  definition: Readonly<{ name?: unknown; summary?: unknown; action?: unknown }> | null | undefined,
  settings: Readonly<Record<string, unknown>> = {},
): string {
  const entry = actionEntryOf(definition);
  if (entry !== undefined) {
    return entry.label.replace(/\{([^{}]*)\}/gu, (whole, name: string) => {
      const given = settings[name];
      if (typeof given === "string" || typeof given === "number") return String(given);
      const setting = entry.settings?.[name];
      // A view has no default: unnamed, it reads "a view".
      if (setting?.type === "view") return "a view";
      const fallback = setting?.default;
      return fallback === undefined ? whole : String(fallback);
    });
  }
  if (typeof definition?.summary === "string" && definition.summary.trim() !== "") return definition.summary;
  return typeof definition?.name === "string" ? definition.name : "the action";
}

/** The `do` verbs the platform runs without anyone's approval: going back to the dock (migration 022). */
export const NO_APPROVAL_VERBS: readonly string[] = ["dock"];
