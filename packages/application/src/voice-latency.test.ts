import { describe, expect, it } from "vitest";

import { voiceLatencyLine } from "./speech.js";

describe("the voice latency log line (A Mate knows its Body, Requirement 7.1)", () => {
  it("says how long each step took, from the Mate's choice to the board starting to play", () => {
    expect(voiceLatencyLine({
      choice: "2026-11-23T10:00:00.000Z", audio: "2026-11-23T10:00:01.200Z", claim: "2026-11-23T10:00:01.700Z", play: "2026-11-23T10:00:02.050Z",
    })).toBe("voice latency: choice→audio 1200ms, audio→claim 500ms, claim→play 350ms, total 2050ms");
  });

  it("marks a step it does not know, such as an older board's start of play", () => {
    expect(voiceLatencyLine({ choice: "2026-11-23T10:00:00.000Z", audio: "2026-11-23T10:00:01.000Z", claim: null, play: null }))
      .toBe("voice latency: choice→audio 1000ms, audio→claim ?, claim→play ?, total ?");
  });
});
