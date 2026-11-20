import type { ConnectionType, DeviceModel } from "./Platform.js";

/**
 * Finding a device model in the registry: the search, the filters and the order, as plain functions over
 * the list the page already loaded. No React and no clock.
 */

/**
 * What a capability does, in the words a maker searches for. `catalog.capability_verbs()` in the database
 * refuses anything else, and a test compares the two lists. To add one, change both.
 */
export const VERBS: readonly Readonly<{ slug: string; label: string }>[] = Object.freeze([
  { slug: "sees", label: "Sees" },
  { slug: "hears", label: "Hears" },
  { slug: "moves", label: "Moves" },
  { slug: "measures", label: "Measures" },
  { slug: "unlocks", label: "Unlocks" },
  { slug: "alerts", label: "Alerts" },
  { slug: "switches", label: "Switches" },
  { slug: "sounds", label: "Sounds" },
]);

/** The short type of a model. `catalog.device_types()` is the authority, and a test compares the two lists. */
export const DEVICE_TYPES: readonly Readonly<{ slug: string; label: string }>[] = Object.freeze([
  { slug: "sensor", label: "Sensor" },
  { slug: "camera", label: "Camera" },
  { slug: "lock", label: "Lock" },
  { slug: "alarm", label: "Alarm" },
  { slug: "robot", label: "Robot" },
  { slug: "switch", label: "Switch" },
  { slug: "light", label: "Light" },
  { slug: "board", label: "Board" },
  { slug: "other", label: "Other" },
]);

export type Finder = Readonly<{
  /** What the maker typed. */
  query: string;
  type: string | null;
  verb: string | null;
  connection: ConnectionType | null;
  proven: boolean;
}>;

export const NO_FINDER: Finder = Object.freeze({ query: "", type: null, verb: null, connection: null, proven: false });

const verbLabel = new Map(VERBS.map((verb) => [verb.slug, verb.label]));
const typeLabel = new Map(DEVICE_TYPES.map((type) => [type.slug, type.label]));

/** The model's type; one the web app doesn't know, or none from an older server, is Other. */
export function modelType(model: Pick<DeviceModel, "type">): string {
  return model.type !== undefined && typeLabel.has(model.type) ? model.type : "other";
}

export const typeLabelOf = (slug: string): string => typeLabel.get(slug) ?? "Other";
export const verbLabelOf = (slug: string): string => verbLabel.get(slug) ?? slug;

/** Each Verb the model's capabilities carry, once, in the order of VERBS. Anything not in VERBS is dropped. */
export function modelVerbs(model: Pick<DeviceModel, "capabilities">): readonly string[] {
  const held = new Set(model.capabilities.flatMap((capability) => capability.verbs ?? []));
  return VERBS.filter((verb) => held.has(verb.slug)).map((verb) => verb.slug);
}

/** Each type that at least one model has, in the order of DEVICE_TYPES. */
export function modelTypes(models: readonly Pick<DeviceModel, "type">[]): readonly string[] {
  const held = new Set(models.map(modelType));
  return DEVICE_TYPES.filter((type) => held.has(type.slug)).map((type) => type.slug);
}

/** Each Verb that at least one model has, in the order of VERBS. */
export function verbsPresent(models: readonly Pick<DeviceModel, "capabilities">[]): readonly string[] {
  const held = new Set(models.flatMap(modelVerbs));
  return VERBS.filter((verb) => held.has(verb.slug)).map((verb) => verb.slug);
}

export function isFiltered(finder: Finder): boolean {
  return finder.query.trim() !== "" || finder.type !== null || finder.verb !== null || finder.connection !== null || finder.proven;
}

/**
 * What a search looks in, in lower case: the maker, the model, its type, category, how it connects and what its
 * capabilities do. Capability names and notes are left out on purpose.
 */
function modelText(model: DeviceModel): string {
  return [
    model.manufacturer, model.model, typeLabelOf(modelType(model)), model.category, model.connectionDetail,
    ...(model.connections ?? []).map((way) => way.summary),
    ...model.capabilities.map((capability) => capability.summary),
    ...modelVerbs(model).map(verbLabelOf),
  ].join("\n").toLowerCase();
}

const compareText = (a: string, b: string): number => a.localeCompare(b, undefined, { sensitivity: "base" });

/** Proven models first, then by manufacturer and model; the id settles a tie so the order never depends on the input. */
function compareModels(a: DeviceModel, b: DeviceModel): number {
  const proven = Number(b.provenCapabilities > 0) - Number(a.provenCapabilities > 0);
  if (proven !== 0) return proven;
  return compareText(a.manufacturer, b.manufacturer) || compareText(a.model, b.model) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** The models that satisfy the search and every filter, in order. */
export function findModels(models: readonly DeviceModel[], finder: Finder): readonly DeviceModel[] {
  const words = finder.query.toLowerCase().split(/\s+/u).filter((word) => word !== "");
  return models
    .filter((model) => {
      if (finder.type !== null && modelType(model) !== finder.type) return false;
      if (finder.verb !== null && !modelVerbs(model).includes(finder.verb)) return false;
      if (finder.connection !== null && model.connection !== finder.connection) return false;
      if (finder.proven && model.provenCapabilities <= 0) return false;
      if (words.length === 0) return true;
      const text = modelText(model);
      return words.every((word) => text.includes(word));
    })
    .sort(compareModels);
}

/** Choosing the chosen Verb again clears it. */
export const toggleVerb = (finder: Finder, verb: string): Finder => ({ ...finder, verb: finder.verb === verb ? null : verb });

/**
 * The model name the propose form starts with after "Add a device model": what was typed, but only into an empty
 * field, so nothing the maker already typed is replaced.
 */
export const startingModel = (current: string, typed: string): string => (current === "" ? typed.trim().slice(0, 80) : current);
