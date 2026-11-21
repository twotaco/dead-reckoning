import { formatWhen, type WorldView } from "./Platform.js";
import { VERBS } from "./registry-find.js";

export type SummaryDevice = WorldView["smallWorld"]["devices"][number];
export type SummaryCapability = SummaryDevice["capabilities"][number];

/** How the owner uses one capability. */
export type Use = "in_use" | "not_using" | "not_on_device";

/**
 * The owner's choice for one capability. The API sends `use`; a snapshot without it is read from the two
 * columns it comes from: hidden first (Not on this device), then a switched-off capability (Not using).
 */
export function useOf(capability: Pick<SummaryCapability, "use" | "hidden" | "enabled">): Use {
  if (capability.use !== undefined) return capability.use;
  if (capability.hidden === true) return "not_on_device";
  return capability.enabled === false ? "not_using" : "in_use";
}

export type CardSummary = Readonly<{
  /** "Paused", "Online, heard 3 min ago", "Offline, last heard 2 h ago" or "Not connected yet". */
  status: string;
  online: boolean;
  /** The distinct verbs of the capabilities that are In use, in the order of VERBS. */
  chips: readonly string[];
  /** "4 of 6 actions allowed, 6 of 10 tested"; null when the device has no capabilities. */
  count: string | null;
  /** The newest Notable_Event as one line, or null for none. */
  last: Readonly<{ text: string; at: string }> | null;
}>;

const newest = (times: readonly (string | null | undefined)[]): string | null =>
  times.reduce<string | null>((best, time) => (time && (best === null || Date.parse(time) > Date.parse(best)) ? time : best), null);

/** What a Device_Card shows, from the snapshot alone. It names no device, model or capability. */
export function cardSummary(device: SummaryDevice, now: Date = new Date()): CardSummary {
  const heard = newest([device.board?.lastSeenAt, device.gateway?.lastSeenAt, device.lastReportedAt]);
  const online = device.connected === true || device.board?.online === true;
  const status = device.paused ? "Paused"
    : online ? `Online, heard ${heard === null ? "just now" : formatWhen(heard, now)}`
      : heard !== null ? `Offline, last heard ${formatWhen(heard, now)}` : "Not connected yet";

  const visible = device.capabilities.filter((capability) => useOf(capability) !== "not_on_device");
  const held = new Set(visible.filter((capability) => useOf(capability) === "in_use").flatMap((capability) => capability.verbs ?? []));
  const chips = VERBS.filter((verb) => held.has(verb.slug)).map((verb) => verb.slug);

  const actions = visible.filter((capability) => capability.kind === "action");
  const allowed = actions.filter((capability) => useOf(capability) === "in_use").length;
  const tested = visible.filter((capability) => capability.status === "available").length;
  const parts = [
    ...(actions.length === 0 ? [] : [`${allowed} of ${actions.length} actions allowed`]),
    `${tested} of ${visible.length} tested`,
  ];
  const count = visible.length === 0 ? null : parts.join(", ");

  // A Notable_Event is the last action, or a reading from a capability that has a verb. Housekeeping readings are left out.
  const events: { text: string; at: string }[] = [];
  if (device.lastAction) events.push({ text: device.lastAction.summary, at: device.lastAction.at });
  for (const capability of visible) {
    if ((capability.verbs ?? []).length === 0 || capability.readingAt == null) continue;
    events.push({
      text: capability.latestValue ? `${capability.summary}: ${capability.latestValue}` : capability.summary,
      at: capability.readingAt,
    });
  }
  const last = events.reduce<{ text: string; at: string } | null>((best, event) => (best === null || Date.parse(event.at) > Date.parse(best.at) ? event : best), null);
  return { status, online, chips, count, last };
}

type Limit = Readonly<{ modelDefault: number; activeValue?: number | null; requestedValue?: number | null; pendingValue?: number | null }>;

/** True while the owner has changed none of the limits from the model's. */
export function isDefaultLimits(settings: readonly Limit[]): boolean {
  return settings.every((setting) => [setting.requestedValue, setting.pendingValue, setting.activeValue]
    .every((value) => value === null || value === undefined || value === setting.modelDefault));
}
