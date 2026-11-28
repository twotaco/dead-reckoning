import type { ConsolidationInput, DecideInput, EstablishInput, ReflectionInput } from "./channel.js";

/**
 * The prefixes a short id may take. The Channel uses m, b, l, r, p, f and d (decisions; see ShortIds); a Daily Episode's Day_Material also
 * uses c (capture), t (Thought), a (action), y (member), e (Memory) and k (Moment), with m for a Mate there.
 */
export type ShortIdPrefix = "m" | "b" | "l" | "r" | "p" | "f" | "d" | "c" | "t" | "a" | "y" | "e" | "k";

/**
 * Short ids for the model. A model copies a 36-character UUID badly, so everything it is asked to name (memories,
 * beliefs, lines, readings, members, facts) is shown as m1, b1, l1, r1, p1, f1 and mapped back to the real id here,
 * before any validator sees it. An id the model made up maps to itself, so the validators still reject it.
 */
export class ShortIds {
  readonly #toReal = new Map<string, string>();
  readonly #toShort = new Map<string, string>();
  readonly #counts = new Map<string, number>();

  short(prefix: ShortIdPrefix, id: string): string {
    const key = `${prefix}:${id}`;
    let short = this.#toShort.get(key);
    if (short === undefined) {
      const count = (this.#counts.get(prefix) ?? 0) + 1;
      this.#counts.set(prefix, count);
      short = `${prefix}${count}`;
      this.#toShort.set(key, short);
      this.#toReal.set(short, id);
    }
    return short;
  }

  real(short: string): string {
    return this.#toReal.get(short.trim()) ?? short;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** Replaces the value at `key` with its real id when it is a string; anything else is left for the validator. */
function realKey(item: unknown, key: string, ids: ShortIds): unknown {
  return isRecord(item) && typeof item[key] === "string" ? { ...item, [key]: ids.real(item[key]) } : item;
}

function realList(item: unknown, key: string, ids: ShortIds): unknown {
  return isRecord(item) && Array.isArray(item[key])
    ? { ...item, [key]: item[key].map((id: unknown) => (typeof id === "string" ? ids.real(id) : id)) }
    : item;
}

const each = (value: unknown, change: (item: unknown) => unknown): unknown => (Array.isArray(value) ? value.map(change) : value);

/** A list of `{ kind, ids }` source claims, with the ids made real. */
const realClaims = (value: unknown, ids: ShortIds): unknown => each(value, (claim) => realList(claim, "ids", ids));

/** What a reflection is shown, and the means to read its answer back. */
export function shortReflection(input: ReflectionInput): Readonly<{ shown: unknown; real: (raw: unknown) => unknown }> {
  const ids = new ShortIds();
  const line = <T extends { id: string }>(item: T) => ({ ...item, id: ids.short("l", item.id) });
  const person = <T extends { memberUserId: string }>(item: T) => ({ ...item, memberUserId: ids.short("p", item.memberUserId) });
  const shown = {
    ...input,
    mate: { ...input.mate, beliefs: input.mate.beliefs.map((belief) => ({ ...belief, id: ids.short("b", belief.id) })) },
    lines: input.lines.map(line),
    exchange: {
      observations: input.exchange.observations.map((item) => ({ ...item, id: ids.short("r", item.id) })),
      lines: input.exchange.lines.map((item) => {
        const shownLine = line(item);
        return item.memberUserId === undefined ? shownLine : person(shownLine as typeof shownLine & { memberUserId: string });
      }),
      readings: input.exchange.readings.map((item) => ({ ...item, id: ids.short("r", item.id) })),
      members: input.exchange.members.map(person),
    },
    held: input.held.map((memory) => ({ ...memory, id: ids.short("m", memory.id) })),
  };
  const real = (raw: unknown): unknown => {
    if (!isRecord(raw)) return raw;
    const decision = raw.decision;
    return {
      ...raw,
      beliefs: each(raw.beliefs, (belief) => {
        const named = realKey(belief, "id", ids);
        return isRecord(named) ? { ...named, sources: realClaims(named.sources, ids) } : named;
      }),
      decision: !isRecord(decision) ? decision : {
        ...decision,
        sameAs: typeof decision.sameAs === "string" ? ids.real(decision.sameAs) : decision.sameAs,
        keep: isRecord(decision.keep) ? { ...decision.keep, sources: realClaims(decision.keep.sources, ids) } : decision.keep,
        people: each(decision.people, (entry) => {
          const named = realKey(entry, "memberUserId", ids);
          return isRecord(named) ? { ...named, sources: realClaims(named.sources, ids) } : named;
        }),
      },
    };
  };
  return { shown, real };
}

/** What an establish call is shown, and the means to read its answer back. */
export function shortEstablish(input: EstablishInput): Readonly<{ shown: unknown; real: (raw: unknown) => unknown }> {
  const ids = new ShortIds();
  const shown = {
    ...input,
    lines: input.lines.map((item) => ({ ...item, id: ids.short("l", item.id) })),
    exchange: {
      observations: input.exchange.observations.map((item) => ({ ...item, id: ids.short("r", item.id) })),
      lines: input.exchange.lines.map((item) => ({ ...item, id: ids.short("l", item.id) })),
      readings: input.exchange.readings.map((item) => ({ ...item, id: ids.short("r", item.id) })),
    },
    facts: input.facts.map((fact) => ({ ...fact, id: ids.short("f", fact.id) })),
  };
  const real = (raw: unknown): unknown => {
    if (!isRecord(raw)) return raw;
    const withClaims = (item: unknown) => (isRecord(item) ? { ...item, sources: realClaims(item.sources, ids) } : item);
    return {
      ...raw,
      add: each(raw.add, (item) => withClaims(realKey(item, "replaces", ids))),
      retire: each(raw.retire, (item) => withClaims(realKey(item, "id", ids))),
    };
  };
  return { shown, real };
}

/** What a decide call is shown, and the means to read its answer back. */
export function shortDecide(input: DecideInput): Readonly<{ shown: unknown; real: (raw: unknown) => unknown }> {
  const ids = new ShortIds();
  const shown = {
    ...input,
    lines: input.lines.map((item) => ({ ...item, id: ids.short("l", item.id) })),
    exchange: {
      observations: input.exchange.observations.map((item) => ({ ...item, id: ids.short("r", item.id) })),
      lines: input.exchange.lines.map((item) => ({ ...item, id: ids.short("l", item.id) })),
      readings: input.exchange.readings.map((item) => ({ ...item, id: ids.short("r", item.id) })),
    },
    decisions: input.decisions.map((d) => ({ ...d, id: ids.short("d", d.id) })),
  };
  const real = (raw: unknown): unknown => {
    if (!isRecord(raw)) return raw;
    const withClaims = (item: unknown) => (isRecord(item) ? { ...item, sources: realClaims(item.sources, ids) } : item);
    return {
      ...raw,
      add: each(raw.add, (item) => withClaims(realKey(item, "supersedes", ids))),
      withdraw: each(raw.withdraw, (item) => realKey(item, "id", ids)),
    };
  };
  return { shown, real };
}

/** What a Consolidation is shown, and the means to read its answer back. */
export function shortConsolidation(input: ConsolidationInput): Readonly<{ shown: unknown; real: (raw: unknown) => unknown }> {
  const ids = new ShortIds();
  const shown = {
    ...input,
    memories: input.memories.map((memory) => ({ ...memory, id: ids.short("m", memory.id) })),
    unconsolidated: input.unconsolidated.map((id) => ids.short("m", id)),
    beliefs: input.beliefs.map((belief) => ({
      ...belief, id: ids.short("b", belief.id), formedFrom: belief.formedFrom.map((id) => ids.short("m", id)),
    })),
  };
  const real = (raw: unknown): unknown => {
    if (!isRecord(raw)) return raw;
    return {
      ...raw,
      beliefs: each(raw.beliefs, (belief) => realList(realKey(belief, "id", ids), "formedFrom", ids)),
      mergeBeliefs: each(raw.mergeBeliefs, (entry) => realList(realKey(entry, "keep", ids), "retire", ids)),
      merge: each(raw.merge, (entry) => realList(realKey(entry, "keep", ids), "retire", ids)),
      lower: each(raw.lower, (entry) => realKey(entry, "id", ids)),
      contradicted: each(raw.contradicted, (entry) => realList(realKey(entry, "beliefId", ids), "byMemoryIds", ids)),
    };
  };
  return { shown, real };
}
