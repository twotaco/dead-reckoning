import { describe, expect, it } from "vitest";

import { measureScene, questionsAnswered, share, type MeasuredLine, type MeasuredMate } from "../scripts/scene-measures.js";

const at = (minute: number) => new Date(Date.UTC(2026, 10, 14, 6, minute)).toISOString();
const line = (sequence: number, senderKind: string, senderMateId: string | null, body: string, minute: number, observationIds: string[] = []): MeasuredLine =>
  ({ id: `m${sequence}`, sequence, senderKind, senderLabel: senderKind === "member" ? "Owner" : senderMateId ?? senderKind, senderMateId, body, createdAt: at(minute), observationIds });
const mates: MeasuredMate[] = [{ id: "deck", name: "Deep Focus", providerId: "p-cam" }, { id: "floor", name: "Moulder", providerId: null }];
const reading = (id: string, providerId: string, minute: number) => ({ id, providerId, at: at(minute) });

describe("the Scene Eval measures (Requirement 8.1)", () => {
  it("counts lines, readings spoken about, Thoughts against lines, and repeated phrases", () => {
    const lines = [
      line(1, "mate", "deck", "A deer is standing by the east rail and looking at the glass.", 1, ["r1"]),
      line(2, "mate", "floor", "Something is at the glass and it is looking this way, I think.", 2),
      line(3, "mate", "deck", "A deer is standing by the east rail and looking at the glass.", 3),
    ];
    const measures = measureScene({
      lines, mates,
      readings: [reading("r1", "p-cam", 0), reading("r2", "p-cam", 2), reading("r3", "p-cam", 3)],
      // r2's Thought led to a line (the Mate spoke), r3's stayed silent.
      thoughts: [
        { mateId: "deck", perceptionId: "r1", spoke: true }, { mateId: "deck", perceptionId: "r2", spoke: true },
        { mateId: "deck", perceptionId: "r3", spoke: false }, { mateId: "floor", perceptionId: "m1", spoke: true },
      ],
    });
    expect(measures).toMatchObject({ mateLines: 3, readings: 3, readingsSpokenAbout: 2, thoughts: 4, thoughtsSpoke: 3 });
    expect(measures.repeatedPhrases).toBeGreaterThan(0);
    expect(share(measures.readingsSpokenAbout, measures.readings)).toBe("2 of 3 (67%)");
    expect(share(0, 0)).toBe("–");
  });

  it("counts a member's question answered only by a Mate that perceived what they were not told", () => {
    const readings = [reading("r1", "p-cam", 5)];
    // Moulder has no Body: only Deep Focus perceived the reading.
    const answeredByDeck = [line(1, "member", null, "What did I miss?", 10), line(2, "mate", "deck", "A deer at 5 past.", 11), line(3, "mate", "floor", "Alarming.", 12)];
    expect(questionsAnswered({ lines: answeredByDeck, readings, mates })).toEqual({ answerable: 1, answered: 1 });
    const onlyMoulder = [line(1, "member", null, "What did I miss?", 10), line(2, "mate", "floor", "I saw nothing.", 11)];
    expect(questionsAnswered({ lines: onlyMoulder, readings, mates })).toEqual({ answerable: 1, answered: 0 });
  });

  it("leaves out a question whose reading the member was told or an earlier message covered, and a line after the next question", () => {
    // Told: a line before the question cites r1.
    const told = [line(1, "mate", "deck", "A deer.", 6, ["r1"]), line(2, "member", null, "Anything?", 10)];
    expect(questionsAnswered({ lines: told, readings: [reading("r1", "p-cam", 5)], mates })).toEqual({ answerable: 0, answered: 0 });
    // The reading came before the same member's previous message: that one covered it.
    const earlier = [line(1, "member", null, "First", 4), line(2, "member", null, "Second", 10)];
    expect(questionsAnswered({ lines: earlier, readings: [reading("r1", "p-cam", 3)], mates })).toEqual({ answerable: 1, answered: 0 });
    // A Mate line after the next question belongs to that one: the first goes unanswered, and the second has nothing untold.
    const late = [line(1, "member", null, "First", 10), line(2, "member", null, "Second", 11), line(3, "mate", "deck", "Deer.", 12)];
    expect(questionsAnswered({ lines: late, readings: [reading("r1", "p-cam", 5)], mates })).toEqual({ answerable: 1, answered: 0 });
  });
});
