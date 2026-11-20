import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { actionLabel, validateMateTurn, type MateTurnInput } from "./channel.js";

const base: MateTurnInput = {
  mate: {
    id: "moulder", name: "Moulder", identitySummary: "Suspicious.", body: "Moulder's chassis", senses: [], actions: [],
    beliefs: [], goals: [], feelings: { mood: "wary", toward: [] }, memories: [], members: [],
  } as unknown as MateTurnInput["mate"],
  crew: [],
  recent: [],
  situation: "",
  facts: [],
  actsOnItsOwn: false,
} as unknown as MateTurnInput;

const id = fc.stringMatching(/^[a-z]{1,6}\.[a-z]{1,8}$/);

describe("Property 3: a Mate proposes only an action its Body has", () => {
  // Validates: Requirements 2.1, 2.2, 2.5
  it("keeps a proposal only for one of its own action ids, and only with something said", () => {
    fc.assert(fc.property(
      fc.uniqueArray(id, { maxLength: 4 }), id, fc.boolean(),
      (own, asked, speaks) => {
        const input: MateTurnInput = { ...base, mate: { ...base.mate, actions: own.map((action) => ({ what: "x", working: true, id: action })) } };
        const turn = validateMateTurn({ say: speaks ? "Go." : "", addressMateIds: [], showImage: false, propose: { action: asked, settings: [] } }, input);
        expect(turn.propose !== null).toBe(speaks && own.includes(asked));
      },
    ), { numRuns: 100 });
  });

  it("names an action by its entry's label with its settings filled in, else its summary, else its name", () => {
    fc.assert(fc.property(fc.integer({ min: 10, max: 120 }), fc.string({ minLength: 1 }).filter((text) => text.trim() !== ""), id, (seconds, summary, name) => {
      const entry = { label: "a {seconds}-second run", do: "bounded-run", settings: { seconds: { type: "number" as const, min: 10, max: 120, default: 45 } }, returns: "path" as const };
      expect(actionLabel({ name, summary, action: entry }, { seconds })).toBe(`a ${seconds}-second run`);
      expect(actionLabel({ name, summary, action: entry })).toBe("a 45-second run");
      expect(actionLabel({ name, summary })).toBe(summary);
      expect(actionLabel({ name })).toBe(name);
    }), { numRuns: 100 });
  });
});
