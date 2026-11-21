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
  }>
  | Readonly<{ type: "choice"; label?: string; choices: readonly string[]; default: string }>
  /**
   * Steer gateway cameras: one of the device's own Saved_Views, by name. It has no choices and no default: the
   * device's views are its choices, and the stored command gains the view's `pan`, `tilt` and `preset`.
   */
  | Readonly<{ type: "view"; label?: string }>;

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
}>;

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
