import type { Belief, Memory } from "@dead-reckoning/domain";

/**
 * The grounded shapes of what a Mate remembers, and the pure functions that keep them
 * (Grounded memory and continuity, task 2). They extend the domain types; nothing here
 * touches the database or a model.
 */

/** Where a memory, belief or fact came from, with the stored records behind it. */
export type Source =
  | Readonly<{ kind: "sensed"; observationId: string }>
  | Readonly<{ kind: "told_by_mate" | "told_by_member"; messageId: string }>
  | Readonly<{ kind: "concluded"; from: Readonly<{ observationIds: readonly string[]; messageIds: readonly string[] }> }>;

export type Importance = 1 | 2 | 3 | 4 | 5;

export type Retirement = Readonly<{
  at: string;
  reason: "merged" | "consolidated" | "contradicted";
  into?: string;
}>;

/** recollection[0] is the Account, recollection[1], if present, is the Take. */
export type GroundedMemory = Memory & Readonly<{
  sources: readonly Source[];
  importance: Importance;
  /** Tags for recall: device aliases, member ids, Mate ids, places named. */
  about: readonly string[];
  /** The time span the Account covers (ISO). */
  from: string;
  to: string;
  retired?: Retirement;
}>;

export type GroundedBelief = Belief & Readonly<{
  sources: readonly Source[];
  /** Ids of the Memories it was formed from. */
  formedFrom: readonly string[];
  retired?: Readonly<{ at: string; reason: "contradicted" | "merged"; into?: string }>;
}>;

export type MemoryDecisionRecord = Readonly<{
  id: string;
  /** The Channel sequence the Exchange ended at. */
  exchangeThrough: number;
  /** Id of the Memory kept or updated, or null. */
  kept: string | null;
  reason: string;
  at: string;
}>;

export type PersonRecord = Readonly<{
  memberUserId: string;
  name: string;
  /** Newest last, at most 12 kept. */
  learned: readonly Readonly<{ text: string; sources: readonly Source[]; at: string }>[];
}>;

/** Active Memories a Mate holds at most. Consolidation keeps a Mate under it. */
export const ACTIVE_MEMORIES_MAX = 200;
/** Retired Memories and Beliefs are dropped on save once older than this. */
export const RETIRED_KEPT_MS = 30 * 24 * 60 * 60 * 1000;
/** Importance given to a Memory that was kept before Importance existed. */
export const UPGRADED_IMPORTANCE: Importance = 2;

type Record_ = Record<string, unknown>;

const isRecord = (value: unknown): value is Record_ => typeof value === "object" && value !== null && !Array.isArray(value);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** The ids a record cites as factual records (Observations). */
function citedIds(citations: unknown): string[] {
  return list(citations).flatMap((citation) =>
    isRecord(citation) && citation.kind === "factual_record" && typeof citation.factualRecordId === "string"
      ? [citation.factualRecordId] : []);
}

/** One concluded Source built from what an older record cited. */
function concludedFrom(observationIds: readonly string[], messageIds: readonly string[] = []): Source {
  return { kind: "concluded", from: { observationIds: [...observationIds], messageIds: [...messageIds] } };
}

/** A memory kept before grounded memory: keeps its recollection, labels and citations; gains the rest. */
function upgradeMemory(memory: Record_): Record_ {
  if (Array.isArray(memory.sources)) return memory;
  const cited = list(memory.recollection).flatMap((part) => (isRecord(part) ? citedIds(part.citations) : []));
  const at = typeof memory.createdAt === "string" ? memory.createdAt : new Date(0).toISOString();
  return {
    ...memory,
    importance: UPGRADED_IMPORTANCE,
    sources: [concludedFrom([...new Set(cited)])],
    about: [],
    from: at,
    to: at,
  };
}

function upgradeBelief(belief: Record_): Record_ {
  if (Array.isArray(belief.sources)) return belief;
  return { ...belief, sources: [concludedFrom(citedIds(belief.citations))], formedFrom: [] };
}

/**
 * A Mate's continuity with every memory and belief in its grounded shape. Pure and idempotent:
 * already grounded entries are returned as they are. Nothing is written until the next save.
 */
export function upgradeContinuity(continuity: Readonly<Record<string, unknown>>): Record<string, unknown> {
  return {
    ...continuity,
    memories: list(continuity.memories).map((memory) => (isRecord(memory) ? upgradeMemory(memory) : memory)),
    beliefs: list(continuity.beliefs).map((belief) => (isRecord(belief) ? upgradeBelief(belief) : belief)),
  };
}

/** True for a memory or belief that Consolidation or the cap has retired. */
export const isRetired = (entry: unknown): boolean => isRecord(entry) && isRecord(entry.retired);

const retiredBefore = (entry: unknown, cutoff: number): boolean =>
  isRecord(entry) && isRecord(entry.retired) && Date.parse(String(entry.retired.at)) < cutoff;

/** Continuity ready to save: upgraded, with retired entries older than 30 days dropped. */
export function continuityForSave(continuity: Readonly<Record<string, unknown>>, now: Date): Record<string, unknown> {
  const upgraded = upgradeContinuity(continuity);
  const cutoff = now.getTime() - RETIRED_KEPT_MS;
  return {
    ...upgraded,
    memories: (upgraded.memories as unknown[]).filter((memory) => !retiredBefore(memory, cutoff)),
    beliefs: (upgraded.beliefs as unknown[]).filter((belief) => !retiredBefore(belief, cutoff)),
  };
}

// ── Memory_Decision (task 3) ────────────────────────────────────────────────

export const SOURCE_KINDS = ["sensed", "told_by_mate", "told_by_member", "concluded"] as const;

/** What a model says a memory rests on: a kind and the ids of the records it cites. Checked before anything is stored. */
export type SourceClaim = Readonly<{ kind: Source["kind"]; ids: readonly string[] }>;

/** The records of the Exchange a reflection may cite, from the point of view of the Mate reflecting. */
export type ExchangeRecords = Readonly<{
  /** Observations the Exchange's lines cited; `own` when they came from this Mate's own Body. */
  observations: readonly Readonly<{ id: string; own: boolean }>[];
  /** The lines of the Exchange; `own` when this Mate said it. */
  lines: readonly Readonly<{
    id: string; speakerKind: "mate" | "member" | "director" | "card"; own: boolean;
    /** For a member's line: who spoke, and the name they go by in the Channel. */
    memberUserId?: string; speaker?: string;
  }>[];
}>;

/** Sources that cite only what the Exchange holds, and how many cited records were dropped or invented. */
export type SourceCheck = Readonly<{ sources: readonly Source[]; changes: number }>;

/** shortcut: the fallback cites at most 5 Observations and the last 10 lines, to keep a Source small; widen if a decision needs more. */
function exchangeConcluded(exchange: ExchangeRecords): Source {
  return concludedFrom(exchange.observations.slice(0, 5).map((item) => item.id), exchange.lines.slice(-10).map((item) => item.id));
}

/**
 * Keeps only Sources the Exchange supports: sensed needs an Observation from this Mate's Body, told_by_mate a line from
 * another Mate, told_by_member a line from a member, and concluded only ids the Exchange holds. A concluded claim is never
 * turned into another kind. With nothing valid left, one concluded Source cites the Exchange.
 */
export function checkSources(claims: readonly SourceClaim[], exchange: ExchangeRecords): SourceCheck {
  const observations = new Map(exchange.observations.map((item) => [item.id, item]));
  const lines = new Map(exchange.lines.map((item) => [item.id, item]));
  const sources: Source[] = [];
  let changes = 0;
  const seen = new Set<string>();
  const add = (source: Source) => {
    const key = JSON.stringify(source);
    if (!seen.has(key)) { seen.add(key); sources.push(source); }
  };
  for (const claim of claims) {
    const ids = [...new Set(claim.ids)];
    if (claim.kind === "concluded") {
      const observationIds = ids.filter((id) => observations.has(id));
      const messageIds = ids.filter((id) => lines.has(id));
      changes += ids.length - observationIds.length - messageIds.length;
      if (observationIds.length + messageIds.length > 0) add(concludedFrom(observationIds, messageIds));
      continue;
    }
    for (const id of ids) {
      const line = lines.get(id);
      if (claim.kind === "sensed" && observations.get(id)?.own === true) add({ kind: "sensed", observationId: id });
      else if (claim.kind === "told_by_mate" && line?.speakerKind === "mate" && !line.own) add({ kind: "told_by_mate", messageId: id });
      else if (claim.kind === "told_by_member" && line?.speakerKind === "member") add({ kind: "told_by_member", messageId: id });
      else changes += 1;
    }
  }
  if (sources.length === 0) {
    changes += 1;
    add(exchangeConcluded(exchange));
  }
  return { sources, changes };
}

export type AccountLabel = "fact" | "character_interpretation" | "speculation";

/**
 * How an Account is labeled: fact only where every Source is sensed, character_interpretation where any rests on what
 * another character or a member said, otherwise speculation. Its citations are the Observations the Sources name.
 */
export function labelAccount(sources: readonly Source[]): Readonly<{ label: AccountLabel; citations: readonly Readonly<{ kind: "factual_record"; factualRecordId: string }>[] }> {
  const label: AccountLabel = sources.every((source) => source.kind === "sensed") ? "fact"
    : sources.some((source) => source.kind === "told_by_mate" || source.kind === "told_by_member") ? "character_interpretation"
      : "speculation";
  const ids = [...new Set(sources.flatMap((source) =>
    source.kind === "sensed" ? [source.observationId] : source.kind === "concluded" ? source.from.observationIds : []))];
  return { label, citations: ids.map((factualRecordId) => ({ kind: "factual_record" as const, factualRecordId })) };
}

export type CheckedKeep = Readonly<{
  account: string; take: string; importance: Importance; about: readonly string[]; sources: readonly Source[];
}>;

/**
 * The Sources a World_Fact may rest on. A sensed Source needs an Observation that a Channel message in the Exchange
 * cited, so the fact never gives a Mate a reading that did not reach the Channel; a told_by_member Source needs a
 * member's line in the Exchange. Anything else (a Mate's word, a conclusion) is dropped. The exchange passed in has
 * only cited Observations, marked own. No Sources left means the fact is not kept.
 */
export function checkFactSources(claims: readonly SourceClaim[], exchange: ExchangeRecords): readonly Source[] {
  return checkSources(claims.filter((claim) => claim.kind === "sensed" || claim.kind === "told_by_member"), exchange)
    .sources.filter((source) => source.kind === "sensed" || source.kind === "told_by_member");
}

/** What a Mate learned about one member, after its Sources were checked. */
export type CheckedPerson = Readonly<{ memberUserId: string; name: string; text: string; sources: readonly Source[] }>;

/** A Memory_Decision after its Sources were checked. */
export type CheckedDecision = Readonly<{ reason: string; sameAs: string | null; keep: CheckedKeep | null; people?: readonly CheckedPerson[] }>;

/** What a model says a Mate learned about a member, before its Sources are checked. */
export type PersonClaim = Readonly<{ memberUserId: string; learned: string; sources: readonly SourceClaim[] }>;

/** The most entries a Person_Record keeps, newest last. */
export const PERSON_ENTRIES_KEPT = 12;

/**
 * Keeps what a Mate learned about a member only when that member spoke in the Exchange and the entry rests on at
 * least one of that member's own lines (a told_by_member Source). A person a device saw is never connected to a member
 * any other way. Entries that fail are dropped, and counted in changes.
 */
export function checkPeople(claims: readonly PersonClaim[], exchange: ExchangeRecords): Readonly<{ people: readonly CheckedPerson[]; changes: number }> {
  const people: CheckedPerson[] = [];
  let changes = 0;
  for (const claim of claims) {
    const spoke = exchange.lines.filter((line) => line.speakerKind === "member" && line.memberUserId === claim.memberUserId);
    const { sources } = checkSources(claim.sources, exchange);
    const own = sources.filter((source) => source.kind === "told_by_member" && spoke.some((line) => line.id === source.messageId));
    if (spoke.length === 0 || own.length === 0 || claim.learned.trim() === "") { changes += 1; continue; }
    people.push({ memberUserId: claim.memberUserId, name: spoke[0]?.speaker ?? "", text: claim.learned.trim(), sources });
  }
  return { people, changes };
}

/** Adds what was learned to each member's record, making a record only for a member that was checked; newest entries last. */
function mergePeople(held: readonly unknown[], learned: readonly CheckedPerson[], at: string): unknown[] {
  const records = held.map((item) => (isRecord(item) ? { ...item } : item)) as Record_[];
  for (const entry of learned) {
    let record = records.find((item) => isRecord(item) && item.memberUserId === entry.memberUserId);
    if (record === undefined) {
      record = { memberUserId: entry.memberUserId, name: entry.name, learned: [] };
      records.push(record);
    }
    const known = list(record.learned).filter((item) => !(isRecord(item) && item.text === entry.text));
    record.name = entry.name || record.name;
    record.learned = [...known, { text: entry.text, sources: entry.sources, at }].slice(-PERSON_ENTRIES_KEPT);
  }
  return records;
}

export type MergeContext = Readonly<{
  organizationId: string;
  environmentId: string;
  /** When the decision is made. */
  at: string;
  /** The time the Exchange covers. */
  from: string;
  to: string;
  /** The Channel sequence the Exchange ended at. */
  exchangeThrough: number;
  newId: () => string;
}>;

export const DECISIONS_KEPT = 100;

const earliest = (a: unknown, b: string) => (typeof a === "string" && a < b ? a : b);
const latest = (a: unknown, b: string) => (typeof a === "string" && a > b ? a : b);

function uniqueBy<T>(items: readonly T[], key: (item: T) => string): T[] {
  const seen = new Set<string>();
  return items.filter((item) => (seen.has(key(item)) ? false : (seen.add(key(item)), true)));
}

/**
 * Applies a decision to a Mate's continuity. With sameAs naming an active Memory, that Memory's time span widens,
 * its Importance rises to the higher of the two, and it gains the new Sources and tags; otherwise a new Memory is
 * added. It never removes a Memory. The decision is recorded with its reason, including when nothing is kept.
 */
export function mergeDecision(
  continuity: Readonly<Record<string, unknown>>,
  decision: CheckedDecision,
  context: MergeContext,
): Readonly<{ continuity: Record<string, unknown>; kept: string | null }> {
  const upgraded = upgradeContinuity(continuity);
  const memories = list(upgraded.memories) as Record_[];
  let kept: string | null = null;
  let next = memories;
  const keep = decision.keep;
  if (keep !== null) {
    const held = decision.sameAs === null ? undefined : memories.find((memory) => memory.id === decision.sameAs && !isRetired(memory));
    if (held !== undefined) {
      kept = String(held.id);
      next = memories.map((memory) => memory !== held ? memory : {
        ...memory,
        from: earliest(memory.from, context.from),
        to: latest(memory.to, context.to),
        importance: Math.max(Number(memory.importance ?? UPGRADED_IMPORTANCE), keep.importance),
        sources: uniqueBy([...list(memory.sources), ...keep.sources], (source) => JSON.stringify(source)),
        about: [...new Set([...list(memory.about).map(String), ...keep.about])],
      });
    } else {
      const { label, citations } = labelAccount(keep.sources);
      kept = context.newId();
      next = [...memories, {
        id: kept,
        organizationId: context.organizationId,
        environmentId: context.environmentId,
        title: keep.account.slice(0, 80),
        recollection: [
          { text: keep.account, label, citations },
          ...(keep.take === "" ? [] : [{ text: keep.take, label: "character_interpretation", citations }]),
        ],
        createdAt: context.at,
        sources: keep.sources,
        importance: keep.importance,
        about: keep.about,
        from: context.from,
        to: context.to,
      }];
    }
  }
  const record: MemoryDecisionRecord = { id: context.newId(), exchangeThrough: context.exchangeThrough, kept, reason: decision.reason, at: context.at };
  const people = decision.people === undefined || decision.people.length === 0 ? list(upgraded.people) : mergePeople(list(upgraded.people), decision.people, context.at);
  return {
    continuity: {
      ...upgraded, memories: next, decisions: [...list(upgraded.decisions), record].slice(-DECISIONS_KEPT),
      ...(people.length === 0 ? {} : { people }),
    },
    kept,
  };
}

// ── Recall (task 4) ─────────────────────────────────────────────────────────

/** The most Memories a Recall_Set holds. */
export const RECALL_BUDGET = 12;
/** The most active Beliefs a Recall_Set holds, newest first when there are more. */
export const BELIEFS_RECALLED = 12;
/** The most Person_Records a Recall_Set holds, and the entries of each. */
export const PEOPLE_RECALLED = 3;
export const PERSON_ENTRIES_RECALLED = 4;
/** Recency halves every this many hours. */
const RECENCY_HALF_LIFE_HOURS = 48;
/** shortcut: only words of this length or more count toward relevance, which skips most filler words; use a stop list if recall matches too loosely. */
const MIN_WORD = 5;

/** What a turn is about, for choosing what to recall. Tags and words are compared in lower case. */
export type RecallTurn = Readonly<{
  /** The time of the turn (ISO). */
  now: string;
  /** Device aliases, Mate names, and member names in the turn's events and messages, and the Mate's own device. */
  tags: readonly string[];
  /** The texts of the turn's messages and readings; recall splits them into words. */
  words: readonly string[];
  /** Members who spoke in the turn's messages. */
  memberIds: readonly string[];
}>;

export type RecalledMemory = Readonly<{ id: string; text: string; kinds: readonly Source["kind"][] }>;
export type RecalledBelief = Readonly<{ id: string; summary: string; disposition: string; kinds: readonly Source["kind"][] }>;
export type RecalledPerson = Readonly<{ memberUserId: string; name: string; learned: readonly string[] }>;

/** What a Mate is given on a turn from its own continuity. */
export type RecallSet = Readonly<{
  /** Oldest first. */
  memories: readonly RecalledMemory[];
  beliefs: readonly RecalledBelief[];
  people: readonly RecalledPerson[];
}>;

const wordsOf = (text: string): string[] =>
  text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word.length >= MIN_WORD);

const textOf = (memory: Record_): string =>
  list(memory.recollection).map((part) => (isRecord(part) ? String(part.text ?? "") : String(part))).join(" ").trim()
  || (typeof memory.title === "string" ? memory.title : "");

const kindsOf = (sources: unknown): Source["kind"][] => {
  const kinds = list(sources).flatMap((source) => (isRecord(source) && SOURCE_KINDS.some((kind) => kind === source.kind) ? [source.kind as Source["kind"]] : []));
  return SOURCE_KINDS.filter((kind) => kinds.includes(kind));
};

/**
 * Chooses what a Mate is given on a turn: the Memories that fit it best by relevance (shared tags, shared words),
 * Importance, and recency together, up to the budget; the active Beliefs; and the Person_Records of members who
 * spoke. Retired entries are never chosen. The same continuity and turn always give the same set.
 */
export function recall(continuity: Readonly<Record<string, unknown>>, turn: RecallTurn, budget: number = RECALL_BUDGET): RecallSet {
  const upgraded = upgradeContinuity(continuity);
  const tags = new Set(turn.tags.map((tag) => tag.toLowerCase()));
  const words = new Set(turn.words.flatMap(wordsOf));
  const now = Date.parse(turn.now);
  const scored = (list(upgraded.memories) as Record_[]).filter((memory) => !isRetired(memory)).map((memory) => {
    const about = list(memory.about).map((tag) => String(tag).toLowerCase());
    const shared = about.filter((tag) => tags.has(tag)).length;
    const account = list(memory.recollection)[0];
    const wordMatch = wordsOf(isRecord(account) ? String(account.text ?? "") : "").some((word) => words.has(word));
    const relevance = Math.min(1, shared / Math.max(1, about.length) + (wordMatch ? 0.25 : 0));
    const hours = Math.max(0, (now - Date.parse(String(memory.to))) / 3_600_000);
    const recency = Number.isFinite(hours) ? 0.5 ** (hours / RECENCY_HALF_LIFE_HOURS) : 0;
    const importance = Number(memory.importance ?? UPGRADED_IMPORTANCE);
    return { memory, to: String(memory.to ?? ""), id: String(memory.id ?? ""), score: 0.5 * relevance + 0.3 * (importance / 5) + 0.2 * recency };
  });
  const byOrder = (a: { to: string; id: string }, b: { to: string; id: string }) => (a.to < b.to ? -1 : a.to > b.to ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const chosen = [...scored]
    .sort((a, b) => b.score - a.score || byOrder(b, a))
    .slice(0, Math.max(0, budget))
    .sort(byOrder);
  const beliefs = (list(upgraded.beliefs) as Record_[])
    .filter((belief) => !isRetired(belief) && belief.disposition !== "rejected" && typeof belief.summary === "string")
    .slice(-BELIEFS_RECALLED);
  const present = new Set(turn.memberIds);
  const people = (list(upgraded.people) as Record_[])
    .filter((person) => typeof person.memberUserId === "string" && present.has(person.memberUserId))
    .slice(0, PEOPLE_RECALLED);
  return {
    memories: chosen.map(({ memory }) => ({ id: String(memory.id), text: textOf(memory), kinds: kindsOf(memory.sources) })),
    beliefs: beliefs.map((belief) => ({
      id: String(belief.id), summary: String(belief.summary), disposition: String(belief.disposition ?? "unresolved"), kinds: kindsOf(belief.sources),
    })),
    people: people.map((person) => ({
      memberUserId: String(person.memberUserId),
      name: String(person.name ?? ""),
      learned: list(person.learned).slice(-PERSON_ENTRIES_RECALLED).flatMap((entry) => (isRecord(entry) && typeof entry.text === "string" ? [entry.text] : [])),
    })),
  };
}

const KIND_WORDS: Record<Source["kind"], string> = {
  sensed: "seen", told_by_mate: "told by another character", told_by_member: "told by a member", concluded: "concluded",
};

/** The Source kinds of a memory or belief as the Mate reads them, for example `[seen, concluded] …`. */
export function withKinds(text: string, kinds: readonly Source["kind"][]): string {
  return kinds.length === 0 ? text : `[${kinds.map((kind) => KIND_WORDS[kind]).join(", ")}] ${text}`;
}
