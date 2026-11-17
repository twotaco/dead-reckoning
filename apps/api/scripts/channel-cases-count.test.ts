import { describe, expect, it } from "vitest";

import type { WorldEvent } from "./animates-mcp.js";
import { countCases, describeCount } from "./channel-cases-count.js";

const at = (minutes: number) => new Date(Date.parse("2026-11-17T00:00:00.000Z") + minutes * 60_000).toISOString();
let seq = 0;
const line = (minutes: number, kind: "mate" | "director" | "member", caseId: string | null, note: WorldEvent["caseNote"] = null): WorldEvent => ({
  type: "channel_entry", seq: ++seq, at: at(minutes), speaker: { kind, name: kind, mateId: null }, caseId, caseNote: note,
});
const since = Date.parse(at(0));
const until = Date.parse(at(600));

// Three cases: A concluded after a decision, B unresolved with no decision, C still open. Plus lines outside any case and outside the window.
const events: WorldEvent[] = [
  line(-30, "director", "old", { id: "old", event: "opened" }),
  line(1, "director", "A", { id: "A", role: "opened", event: "opened" }),
  line(2, "mate", "A", { id: "A", role: "challenge" }),
  line(3, "mate", "A", { id: "A", role: "response" }),
  line(4, "mate", "A", { id: "A", role: "repeat" }),
  line(5, "mate", "A", { id: "A", role: "settle" }),
  line(6, "mate", "A", { id: "A", role: "decision" }),
  line(7, "director", "A", { id: "A", role: "ended", event: "ended", outcome: "concluded" }),
  line(10, "director", "B", { id: "B", role: "opened", event: "opened" }),
  line(11, "mate", "B", { id: "B", role: "challenge" }),
  line(12, "mate", "B", { id: "B", role: "response" }),
  line(13, "mate", "B", { id: "B", role: "shown" }),
  line(14, "director", "B", { id: "B", role: "ended", event: "ended", outcome: "unresolved" }),
  line(20, "director", "C", { id: "C", role: "opened", event: "opened" }),
  line(21, "mate", "C", { id: "C", role: "response" }),
  line(30, "mate", null),
  line(31, "member", null),
  line(700, "director", "late", { id: "late", event: "opened" }),
  { type: "observation", seq: ++seq, at: at(40) },
];

describe("the live count of Channel_Cases", () => {
  it("counts cases opened and how each ended, from the Director's lines in the window", () => {
    expect(countCases(events, since, until)).toMatchObject({ opened: 3, concluded: 1, unresolved: 1, incomplete: 0 });
    expect(countCases([...events, line(50, "director", "C", { id: "C", event: "ended", outcome: "incomplete" })], since, until)).toMatchObject({ incomplete: 1 });
  });

  it("counts Mate replies inside a case, and the share in a case that reached a decision", () => {
    // Replies (response, challenge, settle, repeat): A has 4 and a decision, B has 2 and none, C has 1 and none.
    expect(countCases(events, since, until)).toMatchObject({ replies: 7, repliesInDecidedCases: 4 });
  });

  it("counts claims repeated against an open challenge", () => {
    expect(countCases(events, since, until).repeatedClaims).toBe(1);
  });

  it("counts nothing outside the window, or for lines that belong to no case", () => {
    expect(countCases(events, Date.parse(at(60)), until)).toEqual({
      opened: 0, concluded: 0, unresolved: 0, incomplete: 0, replies: 0, repliesInDecidedCases: 0, repeatedClaims: 0,
    });
    expect(countCases([], since, until).opened).toBe(0);
  });

  it("says it plainly, including when there were no replies", () => {
    const text = describeCount(countCases(events, since, until), since, until);
    expect(text).toContain("Cases opened: 3");
    expect(text).toContain("Cases ended: 1 concluded, 1 unresolved, 0 incomplete");
    expect(text).toContain("4 of 7 (57%)");
    expect(text).toContain("Claims repeated against an open challenge: 1");
    expect(describeCount(countCases([], since, until), since, until)).toContain("no replies inside a case");
  });
});
