import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { applyConsolidation, EARLIER_BELIEFS_KEPT, stampBeliefs } from "./memory.js";

type Stored = Record<string, unknown>;

const HISTORY = ["formedAt", "changedAt", "earlier"] as const;
const strip = (belief: unknown): unknown => {
  if (typeof belief !== "object" || belief === null) return belief;
  const copy: Stored = { ...(belief as Stored) };
  for (const key of HISTORY) delete copy[key];
  return copy;
};
const beliefsOf = (continuity: Stored): Stored[] => continuity.beliefs as Stored[];
const historyOf = (belief: Stored | undefined): Stored => Object.fromEntries(HISTORY.flatMap((key) => (belief !== undefined && key in belief ? [[key, belief[key]]] : [])));

const ids = ["b1", "b2", "b3", "b4"];
/** Few wordings and dispositions, so the same one comes back often and a change is common too. */
const belief = (id: string) => fc.record({
  id: fc.constant(id),
  summary: fc.constantFrom("A deer uses the rail.", "Something uses the rail.", "The rail is quiet."),
  disposition: fc.constantFrom("suspected", "supported", "disputed"),
  reason: fc.string({ maxLength: 8 }),
}, { requiredKeys: ["id", "summary", "disposition", "reason"] });
/** Beliefs as a save gives them: some ids dropped, a few with stale history fields that must never be trusted. */
const beliefs = fc.subarray(ids).chain((chosen) => fc.tuple(...chosen.map((id) => fc.tuple(belief(id), fc.boolean())))).map((entries) =>
  entries.map(([held, stale]) => (stale ? { ...held, formedAt: "1999-01-01T00:00:00.000Z", earlier: [{ summary: "x", disposition: "y", until: "1999" }] } : held)));
const steps = fc.array(beliefs, { minLength: 1, maxLength: 14 });

describe("Belief_History", () => {
  it("adds history only on a change of wording or disposition, at most 5 newest first, and never invents a time for an older belief", () => {
    fc.assert(fc.property(beliefs, steps, (start, saves) => {
      // Stored before Belief_History: no times at all.
      let previous: Stored = { beliefs: start.map((held) => strip(held)), goals: ["kept"] };
      const preStory = new Set(start.map((held) => String(held.id)));
      saves.forEach((next, index) => {
        const at = new Date(Date.parse("2026-11-20T00:00:00.000Z") + index * 60_000).toISOString();
        const saved = stampBeliefs(previous, { beliefs: next, goals: ["kept"] }, at);
        // Nothing but the three fields changes: every other key, every belief's other fields, the order and the count.
        expect(saved.goals).toEqual(["kept"]);
        expect(beliefsOf(saved).map(strip)).toEqual(next.map(strip));
        const held = new Map(beliefsOf(previous).map((item) => [String(item.id), item]));
        for (const stamped of beliefsOf(saved)) {
          const before = held.get(String(stamped.id));
          const earlier = (stamped.earlier ?? []) as Stored[];
          expect(earlier.length).toBeLessThanOrEqual(EARLIER_BELIEFS_KEPT);
          // Newest first.
          expect(earlier.map((entry) => String(entry.until))).toEqual([...earlier.map((entry) => String(entry.until))].sort().reverse());
          if (before === undefined) {
            expect(historyOf(stamped)).toEqual({ formedAt: at, changedAt: at });
            preStory.delete(String(stamped.id));
          } else if (before.summary === stamped.summary && before.disposition === stamped.disposition) {
            // Unchanged: exactly the history it held, absent fields staying absent.
            expect(historyOf(stamped)).toEqual(historyOf(before));
          } else {
            const was = (before.earlier ?? []) as Stored[];
            expect(stamped.changedAt).toBe(at);
            expect(earlier).toEqual([{ summary: before.summary, disposition: before.disposition, until: at }, ...was].slice(0, EARLIER_BELIEFS_KEPT));
            expect("formedAt" in stamped).toBe("formedAt" in before);
            if ("formedAt" in before) expect(stamped.formedAt).toBe(before.formedAt);
          }
          // A belief stored before Belief_History, held ever since, never gets a time it formed.
          if (preStory.has(String(stamped.id))) expect(stamped).not.toHaveProperty("formedAt");
        }
        // An id that leaves and comes back is a new belief; one that left is no longer the older one.
        for (const id of ids) if (!beliefsOf(saved).some((item) => item.id === id)) preStory.delete(id);
        previous = saved;
      });
    }), { numRuns: 300 });
  });

  it("gives a belief stored without times a changedAt and its earlier wording on its first change, and no formedAt", () => {
    const old = { id: "b1", summary: "A deer uses the rail.", disposition: "suspected", reason: "r" };
    const changed = stampBeliefs({ beliefs: [old] }, { beliefs: [{ ...old, disposition: "supported" }] }, "2026-11-27T01:00:00.000Z");
    expect(beliefsOf(changed)).toEqual([{
      ...old, disposition: "supported", changedAt: "2026-11-27T01:00:00.000Z",
      earlier: [{ summary: "A deer uses the rail.", disposition: "suspected", until: "2026-11-27T01:00:00.000Z" }],
    }]);
    const same = stampBeliefs({ beliefs: [old] }, { beliefs: [{ ...old, reason: "Strengthened." }] }, "2026-11-27T01:00:00.000Z");
    expect(beliefsOf(same)).toEqual([{ ...old, reason: "Strengthened." }]);
  });

  it("keeps the 5 newest earlier wordings of a belief changed 7 times, newest first", () => {
    const wording = (n: number) => ({ id: "b1", summary: `Wording ${n}.`, disposition: "suspected" });
    const time = (n: number) => `2026-11-2${n}T00:00:00.000Z`;
    let continuity: Stored = stampBeliefs({}, { beliefs: [wording(0)] }, time(0));
    for (let n = 1; n <= 7; n += 1) continuity = stampBeliefs(continuity, { beliefs: [wording(n)] }, time(n));
    const [held] = beliefsOf(continuity);
    expect(held).toMatchObject({ summary: "Wording 7.", formedAt: time(0), changedAt: time(7) });
    // Wordings 6 down to 2; 1 and 0 are gone.
    expect(held!.earlier).toEqual([6, 5, 4, 3, 2].map((n) => ({ summary: `Wording ${n}.`, disposition: "suspected", until: time(n + 1) })));
  });

  it("keeps the history of a belief a save retires without changing its words", () => {
    const formed = stampBeliefs({ beliefs: [] }, { beliefs: [{ id: "b1", summary: "S", disposition: "supported" }] }, "2026-11-27T01:00:00.000Z");
    const retired = stampBeliefs(formed, { beliefs: [{ id: "b1", summary: "S", disposition: "supported", retired: { at: "2026-11-27T02:00:00.000Z", reason: "merged" } }] }, "2026-11-27T02:00:00.000Z");
    expect(beliefsOf(retired)[0]).toMatchObject({ formedAt: "2026-11-27T01:00:00.000Z", changedAt: "2026-11-27T01:00:00.000Z" });
    expect(beliefsOf(retired)[0]).not.toHaveProperty("earlier");
  });

  it("gives a belief Consolidation merged another into the earlier of their formedAt times, and none when neither has one", () => {
    const merge = { beliefs: [], mergeBeliefs: [{ keep: "keep", retire: ["gone"] }], merge: [], lower: [], contradicted: [] };
    const context = { at: "2026-11-27T00:00:00.000Z", newId: () => "new", organizationId: "o", environmentId: "e" };
    const held = (id: string, formedAt?: string) => ({
      id, summary: `Belief ${id}.`, disposition: "supported", reason: "r", citations: [], sources: [], formedFrom: [],
      ...(formedAt === undefined ? {} : { formedAt, changedAt: formedAt }),
    });
    const merged = (keep?: string, gone?: string) => {
      const previous = { memories: [], beliefs: [held("keep", keep), held("gone", gone)] };
      const saved = stampBeliefs(previous, applyConsolidation(previous, merge, context).continuity, context.at);
      return beliefsOf(saved).find((item) => item.id === "keep")!;
    };
    expect(merged("2026-11-10T00:00:00.000Z", "2026-11-02T00:00:00.000Z")).toMatchObject({ formedAt: "2026-11-02T00:00:00.000Z", changedAt: "2026-11-10T00:00:00.000Z" });
    expect(merged("2026-11-02T00:00:00.000Z", "2026-11-10T00:00:00.000Z").formedAt).toBe("2026-11-02T00:00:00.000Z");
    expect(merged(undefined, "2026-11-02T00:00:00.000Z").formedAt).toBe("2026-11-02T00:00:00.000Z");
    expect(merged()).not.toHaveProperty("formedAt");
    // Only the history changes: the merge's own result, without it, is untouched.
    const previous = { memories: [], beliefs: [held("keep", "2026-11-10T00:00:00.000Z"), held("gone", "2026-11-02T00:00:00.000Z")] };
    const applied = applyConsolidation(previous, merge, context).continuity;
    expect(beliefsOf(stampBeliefs(previous, applied, context.at)).map(strip)).toEqual(beliefsOf(applied).map(strip));
  });

  it("leaves a belief with no id, and a continuity with no beliefs, as they are", () => {
    expect(stampBeliefs({}, { beliefs: [{ summary: "No id." }] }, "2026-11-27T01:00:00.000Z")).toEqual({ beliefs: [{ summary: "No id." }] });
    expect(stampBeliefs({ beliefs: [] }, { goals: [] }, "2026-11-27T01:00:00.000Z")).toEqual({ goals: [] });
  });
});
