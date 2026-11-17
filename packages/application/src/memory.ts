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

/** Active Memories a Mate holds at most. Past it, the least important and oldest are retired on save. */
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
function concludedFrom(observationIds: readonly string[]): Source {
  return { kind: "concluded", from: { observationIds: [...observationIds], messageIds: [] } };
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

/**
 * Continuity ready to save: upgraded, with retired entries older than 30 days dropped, and with
 * the least important, oldest active Memories retired when more than 200 are active.
 */
export function continuityForSave(continuity: Readonly<Record<string, unknown>>, now: Date): Record<string, unknown> {
  const upgraded = upgradeContinuity(continuity);
  const cutoff = now.getTime() - RETIRED_KEPT_MS;
  const memories = (upgraded.memories as unknown[]).filter((memory) => !retiredBefore(memory, cutoff));
  const beliefs = (upgraded.beliefs as unknown[]).filter((belief) => !retiredBefore(belief, cutoff));
  const active = memories.flatMap((memory, index) => (isRecord(memory) && !isRetired(memory) ? [{ memory, index }] : []));
  const excess = active.length - ACTIVE_MEMORIES_MAX;
  if (excess > 0) {
    const importance = (memory: Record_) => (typeof memory.importance === "number" ? memory.importance : UPGRADED_IMPORTANCE);
    const when = (memory: Record_) => String(memory.to ?? memory.createdAt ?? "");
    const drop = new Set(
      [...active]
        .sort((a, b) => importance(a.memory) - importance(b.memory)
          || when(a.memory).localeCompare(when(b.memory))
          || a.index - b.index)
        .slice(0, excess)
        .map((item) => item.index),
    );
    const retired: Retirement = { at: now.toISOString(), reason: "consolidated" };
    return { ...upgraded, memories: memories.map((memory, index) => (drop.has(index) ? { ...(memory as Record_), retired } : memory)), beliefs };
  }
  return { ...upgraded, memories, beliefs };
}
