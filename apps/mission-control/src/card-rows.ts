import type { WorldView } from "./Platform.js";

export type CardCapability = WorldView["smallWorld"]["devices"][number]["capabilities"][number];

/** One line on a device card: a capability on its own, or one Card_Group of related senses. */
export type CardRow =
  | Readonly<{ kind: "plain"; capability: CardCapability }>
  | Readonly<{
      kind: "group";
      group: string;
      label: string;
      members: readonly CardCapability[];
      /** "by password, member 1", or "Nothing reported yet". */
      text: string;
      /** When the newest event among the group was reported, or null for none. */
      at: string | null;
    }>;

export type CardLayout = Readonly<{
  rows: readonly CardRow[];
  /** Senses the registry entry puts under More, one row each. */
  more: readonly CardCapability[];
  /** Senses the owner hid, listed only so they can be shown again. */
  hidden: readonly CardCapability[];
}>;

/**
 * Lays out a device card from what each capability's registry entry says. No device, model or group is
 * named here: a sense in a group joins its group's one row, a `more` sense goes under More, a hidden
 * sense is listed only as hidden, and anything else is its own row, as before.
 */
export function cardRows(capabilities: readonly CardCapability[]): CardLayout {
  const rows: CardRow[] = [];
  const more: CardCapability[] = [];
  const hidden: CardCapability[] = [];
  const groups = new Map<string, CardCapability[]>();
  for (const capability of capabilities) {
    if (capability.hidden === true) {
      hidden.push(capability);
      continue;
    }
    const group = capability.card?.group;
    if (group !== undefined && group !== "") {
      const members = groups.get(group);
      if (members !== undefined) {
        members.push(capability);
        continue;
      }
      const started = [capability];
      groups.set(group, started);
      // A placeholder at the place of the group's first sense, filled in below.
      rows.push({ kind: "group", group, label: "", members: started, text: "", at: null });
      continue;
    }
    if (capability.card?.more === true) more.push(capability);
    else rows.push({ kind: "plain", capability });
  }
  return {
    rows: rows.map((row) => (row.kind === "plain" ? row : groupRow(row.group, row.members))),
    more,
    hidden,
  };
}

function groupRow(group: string, members: readonly CardCapability[]): CardRow {
  const label = members.find((member) => member.card?.groupLabel)?.card?.groupLabel ?? group;
  const newest = members
    .filter((member) => typeof member.readingAt === "string")
    .reduce<CardCapability | null>((best, member) =>
      best === null || Date.parse(member.readingAt!) > Date.parse(best.readingAt!) ? member : best, null);
  if (newest === null) return { kind: "group", group, label, members, text: "Nothing reported yet", at: null };
  const method = newest.card?.method ?? newest.summary;
  const value = newest.latestValue;
  return {
    kind: "group", group, label, members, at: newest.readingAt ?? null,
    text: value !== undefined && value !== null && value !== "" ? `by ${method}, member ${value}` : `by ${method}`,
  };
}
