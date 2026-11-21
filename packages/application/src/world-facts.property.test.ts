import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { ESTABLISH_SYSTEM, establishSchema, validateEstablished, type EstablishInput } from "./channel.js";
import { FACT_HISTORY_GIVEN, FACTS_GIVEN_MAX, givenFacts, type StoredFact } from "./memory.js";
import { shortEstablish } from "./short-ids.js";

const clock = (iso: string) => `at ${iso}`;
const time = fc.integer({ min: 0, max: 400 }).map((day) => new Date(Date.parse("2026-11-01T00:00:00.000Z") + day * 3_600_000).toISOString());

const storedFact = fc.record({
  id: fc.uuid(),
  statement: fc.string({ minLength: 1, maxLength: 40 }),
  establishedAt: time,
  importance: fc.integer({ min: 1, max: 5 }),
  changes: fc.integer({ min: 0, max: 40 }),
  firstAt: time,
  history: fc.array(fc.record({ statement: fc.string({ minLength: 1, maxLength: 40 }), establishedAt: time, retiredAt: time }), { maxLength: FACT_HISTORY_GIVEN }),
}) satisfies fc.Arbitrary<StoredFact>;
// The tests below find a fact again by its words, because a given fact carries no id. Two held facts with the same
// words are indistinguishable there, so each fact's words end with its own id and no two can match.
const manyFacts = fc.uniqueArray(storedFact, { selector: (fact) => fact.id, maxLength: 40 })
  .map((facts) => facts.map((fact) => ({ ...fact, statement: `${fact.statement} ${fact.id}` })));

describe("the facts a Mate is given", () => {
  it("never gives more than 12, and all of them when there are 12 or fewer", () => {
    fc.assert(fc.property(manyFacts, (facts) => {
      const given = givenFacts(facts, clock);
      expect(given.length).toBe(Math.min(facts.length, FACTS_GIVEN_MAX));
    }));
  });

  it("never leaves out a fact for one that matters less, and orders by importance, then the latest", () => {
    fc.assert(fc.property(manyFacts, (facts) => {
      const given = givenFacts(facts, clock);
      const chosen = new Set(given.map((item) => item.text));
      const left = facts.filter((fact) => !chosen.has(fact.statement));
      const lowestGiven = Math.min(...given.map((item) => item.importance));
      for (const fact of left) expect(fact.importance).toBeLessThanOrEqual(lowestGiven);
      for (let n = 1; n < given.length; n += 1) expect(given[n - 1]!.importance).toBeGreaterThanOrEqual(given[n]!.importance);
    }));
  });

  it("is the same for any order of the same facts", () => {
    fc.assert(fc.property(manyFacts, fc.integer(), (facts, seed) => {
      const shuffled = [...facts].sort((a, b) => ((a.id.charCodeAt(0) * seed) % 7) - ((b.id.charCodeAt(0) * seed) % 7));
      expect(givenFacts(shuffled, clock)).toEqual(givenFacts(facts, clock));
    }));
  });

  it("gives each fact its chain's length and at most five earlier States, newest first as stored", () => {
    fc.assert(fc.property(manyFacts, (facts) => {
      for (const item of givenFacts(facts, clock)) {
        const fact = facts.find((held) => held.statement === item.text)!;
        expect(item.changes).toBe(fact.changes);
        expect(item.before.length).toBeLessThanOrEqual(FACT_HISTORY_GIVEN);
        expect(item.before.map((earlier) => earlier.text)).toEqual(fact.history.map((earlier) => earlier.statement).slice(0, FACT_HISTORY_GIVEN));
        expect(item.first).toBe(fact.changes === 0 ? item.since : clock(fact.firstAt));
      }
    }));
  });

  it("says since when for a fact with no earlier State", () => {
    const [only] = givenFacts([{
      id: "f1", statement: "The deck light is on.", establishedAt: "2026-11-02T00:00:00.000Z", importance: 3, changes: 0, firstAt: "2026-11-02T00:00:00.000Z", history: [],
    }], clock);
    expect(only).toEqual({ text: "The deck light is on.", importance: 3, since: "at 2026-11-02T00:00:00.000Z", changes: 0, first: "at 2026-11-02T00:00:00.000Z", before: [] });
  });
});

const input = (ids: readonly string[]): EstablishInput => ({
  world: { name: "Cottage", description: "" }, scenario: "", lines: [],
  exchange: { observations: [], lines: [], readings: [] },
  facts: ids.map((id) => ({ id, statement: `Fact ${id}.` })),
});

describe("the format of a wrap-up's facts", () => {
  type Schema = {
    properties: {
      add: { items: { properties: { replaces: { enum: string[] }; importance: { enum: number[] } } } };
      retire: { maxItems?: number; items: { properties: { id: { enum?: string[] } } } };
    };
  };

  it("allows exactly the empty string and the held ids as replaces, exactly the held ids to retire, and only 1 to 5 as importance", () => {
    fc.assert(fc.property(fc.uniqueArray(fc.uuid(), { maxLength: 20 }), (ids) => {
      const schema = establishSchema(input(ids)) as Schema;
      expect(schema.properties.add.items.properties.replaces.enum).toEqual(["", ...ids]);
      expect(schema.properties.add.items.properties.importance.enum).toEqual([1, 2, 3, 4, 5]);
      if (ids.length === 0) expect(schema.properties.retire.maxItems).toBe(0);
      else expect(schema.properties.retire.items.properties.id.enum).toEqual(ids);
    }));
  });

  it("is built from the short ids the model is shown, and its answer is mapped back", () => {
    const real = ["8a1f0000-0000-4000-8000-000000000001", "8a1f0000-0000-4000-8000-000000000002"];
    const { shown, real: back } = shortEstablish(input(real));
    const shownIds = (shown as EstablishInput).facts.map((fact) => fact.id);
    expect(shownIds).toEqual(["f1", "f2"]);
    expect((establishSchema({ facts: (shown as EstablishInput).facts }) as Schema).properties.add.items.properties.replaces.enum).toEqual(["", "f1", "f2"]);
    expect(back({ add: [{ statement: "S.", replaces: "f2", importance: 2, sources: [] }, { statement: "T.", replaces: "", importance: 2, sources: [] }], retire: [] }))
      .toMatchObject({ add: [{ replaces: real[1] }, { replaces: "" }] });
  });
});

describe("what a wrap-up returns", () => {
  const add = (more: Record<string, unknown>) => ({ add: [{ statement: "The deck light is on.", sources: [], ...more }], retire: [] });

  it("keeps a replaced fact only when the World holds it, and an importance only from 1 to 5", () => {
    const held = input(["f1"]);
    expect(validateEstablished(add({ replaces: "f1", importance: 2 }), held).add).toEqual([{ statement: "The deck light is on.", replaces: "f1", importance: 2, sources: [] }]);
    const heard: string[] = [];
    expect(validateEstablished(add({ replaces: "f9", importance: 2 }), held, (what) => heard.push(what)).add).toEqual([]);
    expect(heard).toEqual(["replaced a fact it does not hold"]);
    expect(validateEstablished(add({ importance: 9 }), held, (what) => heard.push(what)).add).toEqual([expect.objectContaining({ replaces: "", importance: 3 })]);
    expect(heard.at(-1)).toBe("an importance outside 1 to 5 kept at 3");
  });

  it("asks for states, with no time in a fact's words", () => {
    expect(ESTABLISH_SYSTEM).toContain("Never put a time or a date in a fact's words");
  });
});
