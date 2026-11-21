import type { SummaryCapability, SummaryDevice } from "./device-summary.js";

/** Test fixtures: one capability and one device, with every field the summary reads. */
export function capability(name: string, extra: Partial<SummaryCapability> = {}): SummaryCapability {
  return {
    name, kind: "sense", summary: `${name} summary`, status: "available", detail: "", enabled: true, readingAt: null,
    readingTimeUnknown: false, sensitive: false, reports: "state", hidden: false, use: "in_use", verbs: [], latestValue: null, ...extra,
  } as SummaryCapability;
}
export function device(extra: Partial<SummaryDevice> = {}): SummaryDevice {
  return {
    id: "d", alias: "Device", placement: "", model: { id: "m", manufacturer: "M", model: "X", category: "", connection: null },
    parts: [], mateId: null, paused: false, capabilities: [], connected: false, lastReportedAt: null, board: null, found: null, gateway: null,
    lastAction: null, ...extra,
  } as unknown as SummaryDevice;
}
