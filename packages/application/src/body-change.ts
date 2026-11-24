/**
 * A Mate learns its own Body (Requirement 6): a Body_Change is a capability of a Mate's own Body that starts or stops
 * working, becomes untried, is turned on or off, or is added or removed. Each Mate of that Body is told privately, in
 * plain words, which capability changed and how. It is never told who made the change.
 */

/** How a capability changed. */
export const BODY_CHANGE_KINDS = ["works", "stopped", "untried", "on", "off", "added", "removed"] as const;
export type BodyChangeKind = (typeof BODY_CHANGE_KINDS)[number];

/** One change to one capability, as the database records it: `reason` only for `stopped`, the outcome's own words. */
export type BodyChange = Readonly<{ capability: string; change: BodyChangeKind; reason?: string }>;

/** What one `body_change` job carries: every change to one device in one transaction, in order. */
export type BodyChanges = Readonly<{ providerId: string; changes: readonly BodyChange[] }>;

/** The most changes one Perception names; past them it says how many more there are. */
export const BODY_CHANGES_TOLD = 8;

/** The longest reason a Perception gives for a capability that stopped working. */
const REASON_CHARACTERS = 200;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A `body_change` job's payload, or null when it has no device; any change it cannot read is left out. */
export function bodyChangesOf(payload: unknown): BodyChanges | null {
  if (!isRecord(payload) || typeof payload.providerId !== "string" || payload.providerId === "") return null;
  const changes: BodyChange[] = [];
  for (const item of Array.isArray(payload.changes) ? payload.changes : []) {
    if (!isRecord(item) || typeof item.capability !== "string" || item.capability === "") continue;
    const change = BODY_CHANGE_KINDS.find((kind) => kind === item.change);
    if (change === undefined) continue;
    const reason = change === "stopped" && typeof item.reason === "string" && item.reason.trim() !== "" ? item.reason.trim() : undefined;
    changes.push({ capability: item.capability, change, ...(reason === undefined ? {} : { reason }) });
  }
  return { providerId: payload.providerId, changes };
}

/** Which part of a capability a change is about: whether it is there, whether it is on, and how it works. */
function aspectOf(change: BodyChangeKind): "there" | "switch" | "works" {
  return change === "added" || change === "removed" ? "there" : change === "on" || change === "off" ? "switch" : "works";
}

/**
 * What is left to tell of changes made together: for each capability, only the last change of each part (whether it is
 * there, whether it is on, how it works), and when the last says it is gone, only that. Capabilities keep the order in
 * which they first changed.
 */
export function netBodyChanges(changes: readonly BodyChange[]): BodyChange[] {
  const byCapability = new Map<string, Map<string, BodyChange>>();
  for (const change of changes) {
    const parts = byCapability.get(change.capability) ?? new Map<string, BodyChange>();
    parts.delete(aspectOf(change.change));
    parts.set(aspectOf(change.change), change);
    byCapability.set(change.capability, parts);
  }
  const net: BodyChange[] = [];
  for (const parts of byCapability.values()) {
    const there = parts.get("there");
    if (there?.change === "removed") net.push(there);
    else net.push(...parts.values());
  }
  return net;
}

/**
 * A label as the start of a sentence: its first sentence only (a sense, or an action with no entry, is named by its
 * summary, which may say more), its first letter upper case, without a closing full stop.
 */
function asSubject(label: string): string {
  const first = /^.*?[.!?](?=\s|$)/u.exec(label.trim())?.[0] ?? label.trim();
  const trimmed = first.replace(/[.\s]+$/u, "");
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

/** One change in plain words. It says what changed and how, never who changed it. */
function changeSentence(change: BodyChange & Readonly<{ label: string }>): string {
  const what = asSubject(change.label);
  switch (change.change) {
    case "works": return `${what} works now.`;
    case "stopped": {
      const reason = change.reason === undefined ? "" : change.reason.slice(0, REASON_CHARACTERS).replace(/[.\s]+$/u, "");
      return reason === "" ? `${what} stopped working.` : `${what} stopped working: ${reason}.`;
    }
    case "untried": return `${what} has not been tried yet.`;
    case "on": return `${what} is on now.`;
    case "off": return `${what} is off now.`;
    case "added": return `${what} is new: your Body has it now.`;
    case "removed": return `${what} is gone: your Body no longer has it.`;
  }
}

/**
 * The words of the private Perception a Body_Change gives its Mate (Requirement 6.1), each change named by its
 * capability's label as its brief names it: "Your Body changed. Taking a picture works now." At most BODY_CHANGES_TOLD
 * changes are named; the rest are counted.
 */
export function bodyChangeText(changes: readonly (BodyChange & Readonly<{ label: string }>)[]): string {
  const named = changes.slice(0, BODY_CHANGES_TOLD).map(changeSentence);
  const more = changes.length - named.length;
  return ["Your Body changed.", ...named, ...(more > 0 ? [`${more} more of your Body changed too.`] : [])].join(" ");
}
