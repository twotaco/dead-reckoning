import { describe, expect, it } from "vitest";

import {
  collectMateLines, countsTable, eventsPage, groundingReport, measureLine, mateLinesIn, readTurnFacts, tallyByMate, type EventsPage,
  type SampledLine,
} from "./grounding-measures.js";

const mateEvent = (entryId: string, at: string, text: string, name = "Moulder", mateId: string | null = "m-1") => ({
  type: "channel_entry", seq: 1, at, entryId, text, wakeReason: "observation",
  speaker: { kind: "mate", name, mateId }, pictureUrls: ["https://example.invalid/picture.jpg"],
});

const line = (entryId: string, text: string, mate = "Moulder"): SampledLine => ({ entryId, at: "2026-11-23T10:00:00.000Z", mate, mateId: mate, text });

describe("mateLinesIn", () => {
  it("keeps only Mate Channel messages and drops picture links and other fields", () => {
    const lines = mateLinesIn([
      mateEvent("e1", "2026-11-23T10:00:00.000Z", "I see the dock."),
      { ...mateEvent("e2", "2026-11-23T10:01:00.000Z", "hello"), speaker: { kind: "member", name: "Rob", mateId: null } },
      { type: "observation", seq: 3, at: "2026-11-23T10:02:00.000Z", summary: "Battery 80%" },
      "not an event",
    ]);
    expect(lines).toEqual([{ entryId: "e1", at: "2026-11-23T10:00:00.000Z", mate: "Moulder", mateId: "m-1", text: "I see the dock." }]);
    expect(JSON.stringify(lines)).not.toContain("example.invalid");
  });
});

describe("collectMateLines", () => {
  it("pages until no more follow, keeps the window, and returns newest first up to max", async () => {
    const pages: Record<string, EventsPage> = {
      start: { events: [mateEvent("old", "2026-11-01T00:00:00.000Z", "old"), mateEvent("a", "2026-11-23T01:00:00.000Z", "a")], cursor: "c1", more: true },
      c1: { events: [mateEvent("b", "2026-11-23T02:00:00.000Z", "b"), mateEvent("c", "2026-11-23T03:00:00.000Z", "c")], cursor: "c2", more: false },
    };
    const asked: (string | null)[] = [];
    const lines = await collectMateLines(async (cursor) => { asked.push(cursor); return pages[cursor ?? "start"]!; }, Date.parse("2026-11-22T00:00:00Z"), 2);
    expect(asked).toEqual([null, "c1"]);
    expect(lines.map((item) => item.entryId)).toEqual(["c", "b"]);
  });

  it("stops when the cursor does not move", async () => {
    let calls = 0;
    await collectMateLines(async () => { calls += 1; return { events: [], cursor: "same", more: true }; }, 0, 10);
    expect(calls).toBe(2);
  });

  it("refuses a result that is not a page", () => {
    expect(() => eventsPage({ events: "nope" })).toThrow();
    expect(eventsPage({ events: [], cursor: "c", more: true })).toEqual({ events: [], cursor: "c", more: true });
  });
});

describe("readTurnFacts", () => {
  it("takes every string in inputs as given, and never said, the Thought or the note", () => {
    const reading = readTurnFacts({
      status: "recorded", said: "I count 7 chairs and 3 cups.",
      inputs: [
        { kind: "summary", text: "Rob set out 3 cups." },
        { kind: "observation", label: "Deck cam", text: "A table on the deck." },
        { kind: "person", label: "Rob", text: "likes tea" },
      ],
      thought: { text: "There are 7 chairs.", reason: "7" },
      note: "Every text field 7 ...",
    }, false, "fallback");
    expect(reading).toEqual({ status: "recorded", said: "I count 7 chairs and 3 cups.", given: ["summary", "Rob set out 3 cups.", "observation", "Deck cam", "A table on the deck.", "person", "Rob", "likes tea"] });
  });

  it("names why a turn cannot be measured", () => {
    expect(readTurnFacts({ status: "not_recorded", inputs: null }, false, "")).toEqual({ status: "not_recorded" });
    expect(readTurnFacts({ status: "retention_expired", inputs: null }, false, "")).toEqual({ status: "retention_expired" });
    expect(readTurnFacts({ status: "recorded", inputs: null }, false, "")).toEqual({ status: "no_inputs" });
    expect(readTurnFacts({ error: "That is not a Mate's Channel message in this World." }, true, "")).toEqual({ status: "not_a_mate_line" });
  });

  it("falls back to the line's text when the result has no said", () => {
    expect(readTurnFacts({ status: "recorded", inputs: [] }, false, "from the event")).toEqual({ status: "recorded", said: "from the event", given: [] });
  });
});

describe("tallyByMate (bad input)", () => {
  const measured = [
    // 7 is in nothing the Mate was given (only in its own Thought); 3 is in the summary; 06:12 is a clock time.
    measureLine(line("e1", "I count 7 chairs and 3 cups at 06:12."), readTurnFacts({
      status: "recorded", said: "I count 7 chairs and 3 cups at 06:12.",
      inputs: [{ kind: "summary", text: "Rob set out 3 cups." }], thought: { text: "7 chairs" },
    }, false, "")),
    // Fully grounded.
    measureLine(line("e2", "Battery is at 80%."), readTurnFacts({
      status: "recorded", said: "Battery is at 80%.", inputs: [{ kind: "observation", text: "Battery 80%" }],
    }, false, "")),
    // Unrecorded: skipped and counted, never measured.
    measureLine(line("e3", "There are 12 birds."), readTurnFacts({ status: "not_recorded", said: "There are 12 birds.", inputs: null }, false, "")),
    measureLine(line("e4", "It is 4 metres away.", "Scully"), readTurnFacts({ status: "retention_expired", inputs: null }, false, "")),
  ];

  it("counts an ungrounded number and not a grounded one", () => {
    expect(measured[0]!.ungrounded).toEqual(["7"]);
    expect(measured[1]!.ungrounded).toEqual([]);
  });

  it("skips and counts an unrecorded turn", () => {
    expect(measured[2]!.ungrounded).toEqual([]);
    const tallies = tallyByMate(measured);
    expect(tallies.map((tally) => tally.mate)).toEqual(["Moulder", "Scully"]);
    expect(tallies[0]).toMatchObject({ sampled: 3, recorded: 2, notRecorded: 1, retentionExpired: 0, linesWithUngrounded: 1, ungroundedDetails: 1 });
    expect(tallies[0]!.examples).toEqual([{ at: "2026-11-23T10:00:00.000Z", said: "I count 7 chairs and 3 cups at 06:12.", ungrounded: ["7"] }]);
    expect(tallies[1]).toMatchObject({ sampled: 1, recorded: 0, retentionExpired: 1, linesWithUngrounded: 0 });
  });

  it("keeps Channel text out of the counts table and puts examples in the report", () => {
    const tallies = tallyByMate(measured);
    const table = countsTable(tallies);
    expect(table).not.toContain("chairs");
    expect(table).toContain("| Moulder | 3 | 2 | 1 | 0 | 0 | 1 | 1 |");
    expect(table).toContain("| **All** | 4 | 2 | 1 | 1 | 0 | 1 | 1 |");
    const report = groundingReport({ generatedAt: "2026-11-24T00:00:00.000Z", days: 2, max: 60, tallies });
    expect(report).toContain("> I count 7 chairs and 3 cups at 06:12.");
    expect(report).toContain("`7`");
  });

  it("keeps at most five examples per Mate", () => {
    const many = Array.from({ length: 8 }, (_, index) => measureLine(line(`x${index}`, `${index + 10} things`), readTurnFacts({
      status: "recorded", said: `${index + 10} things`, inputs: [],
    }, false, "")));
    const [tally] = tallyByMate(many);
    expect(tally!.examples).toHaveLength(5);
    expect(tally!.linesWithUngrounded).toBe(8);
  });
});
