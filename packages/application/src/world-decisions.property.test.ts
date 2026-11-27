import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { DECISION_HISTORY_GIVEN, DECISIONS_GIVEN_MAX, givenDecisions, OPEN_DECISIONS_GIVEN, type StoredDecision } from "./memory.js";
import { decideSchema, validateDecided, type DecideInput } from "./channel.js";
import { shortDecide } from "./short-ids.js";

const clock = (iso: string) => `at ${iso}`;
const time = fc.integer({ min: 0, max: 400 }).map((day) => new Date(Date.parse("2026-11-01T00:00:00.000Z") + day * 3_600_000).toISOString());

const storedDecision = fc.record({
  id: fc.uuid(),
  statement: fc.string({ minLength: 1, maxLength: 40 }),
  status: fc.constantFrom("open" as const, "standing" as const),
  agreedBy: fc.array(fc.string({ minLength: 1, maxLength: 20 }), { maxLength: 4 }),
  establishedAt: time,
  importance: fc.integer({ min: 1, max: 5 }),
  changes: fc.integer({ min: 0, max: 40 }),
  firstAt: time,
  history: fc.array(
    fc.record({
      statement: fc.string({ minLength: 1, maxLength: 40 }),
      status: fc.constantFrom("open" as const, "standing" as const),
      establishedAt: time,
      retiredAt: fc.option(time, { nil: null }),
    }),
    { maxLength: DECISION_HISTORY_GIVEN },
  ),
}) satisfies fc.Arbitrary<StoredDecision>;
// Tests find a decision again by its words, so each statement ends with its own id to stay unique.
const manyDecisions = fc.uniqueArray(storedDecision, { selector: (d) => d.id, maxLength: 40 })
  .map((decisions) => decisions.map((d) => ({ ...d, statement: `${d.statement} ${d.id}` })));

describe("the decisions a Mate is given", () => {
  // Property 1: A Mate is never given more than Decisions_Given decisions
  it("never gives more than 8, and all of them when there are 8 or fewer", () => {
    fc.assert(fc.property(manyDecisions, (decisions) => {
      const given = givenDecisions(decisions, clock);
      expect(given.length).toBeLessThanOrEqual(DECISIONS_GIVEN_MAX);
      const eligible = decisions.filter((d) => d.status === "standing").length
        + Math.min(decisions.filter((d) => d.status === "open").length, OPEN_DECISIONS_GIVEN);
      if (decisions.length <= DECISIONS_GIVEN_MAX && decisions.filter((d) => d.status === "open").length <= OPEN_DECISIONS_GIVEN) {
        expect(given.length).toBe(decisions.length);
      }
      if (eligible >= DECISIONS_GIVEN_MAX) {
        expect(given.length).toBe(DECISIONS_GIVEN_MAX);
      }
    }));
  });

  // Property 2: A Mate is never given more than Open_Decisions_Given open decisions
  it("never gives more than 3 open decisions", () => {
    fc.assert(fc.property(manyDecisions, (decisions) => {
      const given = givenDecisions(decisions, clock);
      const openGiven = given.filter((d) => d.status === "open").length;
      expect(openGiven).toBeLessThanOrEqual(OPEN_DECISIONS_GIVEN);
    }));
  });

  // Property 3: A standing decision that matters more is never left out for one that matters less
  it("never leaves out a standing decision for one that matters less, and orders by importance then the latest", () => {
    fc.assert(fc.property(manyDecisions.map((ds) => ds.filter((d) => d.status === "standing")), (decisions) => {
      const given = givenDecisions(decisions, clock);
      const chosen = new Set(given.map((item) => item.text));
      const left = decisions.filter((d) => !chosen.has(d.statement));
      const lowestGiven = Math.min(...given.map((item) => item.importance));
      for (const d of left) expect(d.importance).toBeLessThanOrEqual(lowestGiven);
      for (let n = 1; n < given.length; n += 1) expect(given[n - 1]!.importance).toBeGreaterThanOrEqual(given[n]!.importance);
    }));
  });

  // Property 4: A standing decision is never dropped to make room for an open one
  it("never drops a standing decision for a lower-importance open one", () => {
    fc.assert(fc.property(manyDecisions, (decisions) => {
      const given = givenDecisions(decisions, clock);
      const givenTexts = new Set(given.map((item) => item.text));
      const standingLeft = decisions.filter((d) => d.status === "standing" && !givenTexts.has(d.statement));
      const openGiven = given.filter((d) => d.status === "open");
      for (const left of standingLeft) {
        for (const open of openGiven) {
          expect(left.importance).toBeLessThanOrEqual(open.importance);
        }
      }
    }));
  });

  // Property 5: The same decisions give the same Given_Decisions, in whatever order they are read
  it("is the same for any order of the same decisions", () => {
    fc.assert(fc.property(manyDecisions, fc.integer(), (decisions, seed) => {
      const hash = (id: string) => [...id].reduce((h, c) => ((h * 2654435761 + c.charCodeAt(0)) | 0), seed);
      const shuffled = [...decisions].sort((a, b) => hash(a.id) - hash(b.id));
      expect(givenDecisions(shuffled, clock)).toEqual(givenDecisions(decisions, clock));
    }));
  });

  // Property 6: Each Given_Decision's history is at most History_Given earlier states, newest first as stored
  it("gives each decision at most three earlier states, newest first as stored", () => {
    fc.assert(fc.property(manyDecisions, (decisions) => {
      for (const item of givenDecisions(decisions, clock)) {
        const decision = decisions.find((held) => held.statement === item.text)!;
        expect(item.changes).toBe(decision.changes);
        expect(item.before.length).toBeLessThanOrEqual(DECISION_HISTORY_GIVEN);
        expect(item.before.map((earlier) => earlier.text)).toEqual(
          decision.history.map((earlier) => earlier.statement).slice(0, DECISION_HISTORY_GIVEN),
        );
        expect(item.first).toBe(decision.changes === 0 ? item.since : clock(decision.firstAt));
      }
    }));
  });

  it("says since when and first for a decision with no earlier state", () => {
    const [only] = givenDecisions([{
      id: "d1", statement: "We will not use the main road at night.", status: "standing", agreedBy: ["Ash", "River"],
      establishedAt: "2026-11-02T00:00:00.000Z", importance: 4, changes: 0, firstAt: "2026-11-02T00:00:00.000Z", history: [],
    }], clock);
    expect(only).toEqual({
      text: "We will not use the main road at night.", status: "standing", agreed_by: ["Ash", "River"],
      importance: 4, since: "at 2026-11-02T00:00:00.000Z", changes: 0, first: "at 2026-11-02T00:00:00.000Z", before: [],
    });
  });
});

const heldDecision = fc.record({
  id: fc.uuid(),
  statement: fc.string({ minLength: 1, maxLength: 40 }),
  status: fc.constantFrom("open" as const, "standing" as const),
  agreedBy: fc.array(fc.string({ minLength: 1, maxLength: 20 }), { maxLength: 4 }),
});
const manyHeld = fc.uniqueArray(heldDecision, { selector: (d) => d.id, maxLength: 20 });

describe("the decide schema", () => {
  // Property 7: supersedes and withdraw name only the held ids, plus empty for supersedes
  it("allows exactly the held ids as supersedes (plus empty) and to withdraw", () => {
    fc.assert(fc.property(manyHeld, (decisions) => {
      const schema = decideSchema({ decisions }) as Record<string, unknown>;
      const props = (schema as { properties: Record<string, unknown> }).properties as Record<string, { items: Record<string, unknown> }>;
      const addItem = props.add.items as { properties: Record<string, { enum?: unknown[] }> };
      const withdrawItem = props.withdraw.items as { properties: Record<string, { enum?: unknown[] }> };
      const ids = decisions.map((d) => d.id);
      expect(addItem.properties.supersedes.enum).toEqual(["", ...ids]);
      if (ids.length === 0) {
        expect(props.withdraw).toHaveProperty("maxItems", 0);
      } else {
        expect(withdrawItem.properties.id.enum).toEqual(ids);
      }
    }));
  });

  // Property 8: importance is only 1 to 5 and status is only open/standing
  it("allows only 1 to 5 as importance and only open/standing as status", () => {
    fc.assert(fc.property(manyHeld, (decisions) => {
      const schema = decideSchema({ decisions }) as Record<string, unknown>;
      const props = (schema as { properties: Record<string, unknown> }).properties as Record<string, { items: Record<string, unknown> }>;
      const addItem = props.add.items as { properties: Record<string, { enum?: unknown[] }> };
      expect(addItem.properties.importance.enum).toEqual([1, 2, 3, 4, 5]);
      expect(addItem.properties.status.enum).toEqual(["open", "standing"]);
    }));
  });
});

describe("validateDecided", () => {
  const baseInput: DecideInput = {
    worldDescription: "A cottage.", worldScenario: "Watch it.",
    lines: [],
    exchange: { observations: [], lines: [], readings: [] },
    decisions: [{ id: "d1", statement: "Stay inside.", status: "standing", agreedBy: ["Ash"] }],
  };

  it("drops a supersedes id the World does not hold", () => {
    const raw = { add: [{ statement: "Go out.", status: "standing", agreedBy: ["Ash"], supersedes: "unknown-id", importance: 3, sources: [] }], withdraw: [] };
    const result = validateDecided(raw, baseInput);
    expect(result.add).toHaveLength(0);
  });

  it("drops a withdraw id the World does not hold", () => {
    const raw = { add: [], withdraw: [{ id: "unknown-id", reason: "Gone." }] };
    const result = validateDecided(raw, baseInput);
    expect(result.withdraw).toHaveLength(0);
  });

  it("keeps a valid supersedes", () => {
    const raw = { add: [{ statement: "Go out.", status: "standing", agreedBy: ["Ash"], supersedes: "d1", importance: 4, sources: [{ kind: "told_by_mate", ids: ["l1"] }] }], withdraw: [] };
    const result = validateDecided(raw, baseInput);
    expect(result.add).toHaveLength(1);
    expect(result.add[0]!.supersedes).toBe("d1");
  });

  it("drops a decision whose status is not open or standing, or is missing, with a rescue", () => {
    const rescues: string[] = [];
    const raw = { add: [
      { statement: "Maybe go out.", status: "pending", agreedBy: ["Ash"], supersedes: "", importance: 3, sources: [] },
      { statement: "Go out.", agreedBy: ["Ash"], supersedes: "", importance: 3, sources: [] },
    ], withdraw: [] };
    const result = validateDecided(raw, baseInput, (what) => rescues.push(what));
    expect(result.add).toEqual([]);
    expect(rescues).toHaveLength(2);
  });

  it("clears an open question's agreed_by, with a rescue, and keeps a standing decision's", () => {
    const rescues: string[] = [];
    const raw = { add: [
      { statement: "What is on the deck?", status: "open", agreedBy: ["Ash"], supersedes: "", importance: 3, sources: [] },
      { statement: "Stay in.", status: "standing", agreedBy: ["Ash", "Owner"], supersedes: "", importance: 3, sources: [] },
    ], withdraw: [] };
    const result = validateDecided(raw, baseInput, (what) => rescues.push(what));
    expect(result.add.map((decision) => [decision.status, decision.agreedBy])).toEqual([["open", []], ["standing", ["Ash", "Owner"]]]);
    expect(rescues).toEqual(["an open question's agreed_by cleared"]);
  });

  it("keeps a valid withdraw", () => {
    const raw = { add: [], withdraw: [{ id: "d1", reason: "No longer needed." }] };
    const result = validateDecided(raw, baseInput);
    expect(result.withdraw).toEqual([{ id: "d1", reason: "No longer needed." }]);
  });
});

describe("what a decide call is shown", () => {
  it("shows the lines' words and the readings' summaries under short ids, and maps the answer back", () => {
    const real = { line: "8a1f0000-0000-4000-8000-0000000000a1", reading: "8a1f0000-0000-4000-8000-0000000000b1", decision: "8a1f0000-0000-4000-8000-0000000000c1" };
    const input: DecideInput = {
      worldDescription: "A cottage.", worldScenario: "Watch it.",
      lines: [{ id: real.line, speaker: "Owner", kind: "member", text: "Let's stay inside.", at: "Sat 7 Nov 02:20" }],
      exchange: {
        observations: [{ id: real.reading, own: true }],
        lines: [{ id: real.line, speakerKind: "member", own: false }],
        readings: [{ id: real.reading, at: "Sat 7 Nov 02:14", summary: "Motion on the east rail." }],
      },
      decisions: [{ id: real.decision, statement: "Leave the light on.", status: "standing", agreedBy: ["Owner"] }],
    };
    const { shown, real: back } = shortDecide(input);
    const view = shown as DecideInput;
    expect(view.lines).toEqual([{ id: "l1", speaker: "Owner", kind: "member", text: "Let's stay inside.", at: "Sat 7 Nov 02:20" }]);
    expect(view.exchange.lines[0]!.id).toBe("l1");
    expect(view.exchange.readings).toEqual([{ id: "r1", at: "Sat 7 Nov 02:14", summary: "Motion on the east rail." }]);
    expect(view.exchange.observations[0]!.id).toBe("r1");
    expect(view.decisions[0]!.id).toBe("d1");
    expect(JSON.stringify(shown)).not.toContain("8a1f0000");
    expect(back({
      add: [{ statement: "Stay in.", status: "standing", agreedBy: ["Owner"], supersedes: "d1", importance: 3, sources: [{ kind: "told_by_member", ids: ["l1"] }, { kind: "sensed", ids: ["r1"] }] }],
      withdraw: [{ id: "d1", reason: "Settled." }],
    })).toMatchObject({
      add: [{ supersedes: real.decision, sources: [{ kind: "told_by_member", ids: [real.line] }, { kind: "sensed", ids: [real.reading] }] }],
      withdraw: [{ id: real.decision }],
    });
  });
});
