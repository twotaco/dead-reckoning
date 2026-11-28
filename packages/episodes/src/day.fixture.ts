import type { Capture, DayMaterial, EpisodePlan, Shot } from "./types.js";

/**
 * A fixture Day_Material for the writer's tests: a Crew of two Mates and one member, a Moment where a picture began a
 * conversation and an action, a reading told about later, and a Director's card. Test support only; not built.
 */
const capture = (key: string, kind: Capture["kind"], text: string, storedId = `stored-${key}`): Capture => ({
  key, kind, storedId, observationId: `obs-${key}`, at: "2026-11-20T00:00:00.000Z", localTime: "09:00", source: "Gate cam", text,
  ...(kind === "reading" ? { reading: { label: "Battery", value: "61", unit: "%" } } : { mediaPath: `/tmp/${key}.jpg` }),
});

export function fixtureMaterial(): DayMaterial {
  return {
    world: { name: "Fixture World", description: "A gate, watched.", scenario: "Autumn.", timeZone: "Asia/Tokyo", localDate: "2026-11-20", dayNumber: 3 },
    crew: [
      { key: "m1", mateId: "mate-1", name: "Watcher", profile: { identity: "Keeps watch.", traits: [], voice: "Dry.", background: "", sampleLines: [] },
        body: "Gate cam.", voice: "Amy" },
      { key: "m2", mateId: "mate-2", name: "Wanderer", profile: { identity: "Restless.", traits: [], voice: "", background: "", sampleLines: [] },
        body: "", voice: "Matthew" },
    ],
    members: [{ key: "y1", memberId: "user-1", name: "Sam" }],
    summaryAtStart: "The gate was shut yesterday.",
    previousEpisodes: [{ dayNumber: 2, title: "The Gate", summary: "It was shut.", openQuestions: [], cover: capture("c9", "still", "The Gate") }],
    facts: [{ key: "f1", storedId: "fact-1", text: "The gate is open.", since: "2026-11-20T00:15:00.000Z", changedToday: true, holds: true }],
    beliefs: [
      { key: "b1", storedId: "belief-1", mateKey: "m1", summary: "The deer comes at dawn.", disposition: "suspects", changedToday: true },
      { key: "b2", storedId: "belief-2", mateKey: "m1", summary: "The gate sticks.", disposition: "believes", changedToday: false },
    ],
    memories: [
      { key: "e1", storedId: "memory-1", mateKey: "m1", account: "A deer came.", take: "", keptToday: true },
      { key: "e2", storedId: "memory-2", mateKey: "m2", account: "Rain last week.", take: "", keptToday: false },
    ],
    moments: [
      {
        key: "k1", startedAt: "2026-11-20T00:00:00.000Z", localTime: "09:00",
        began: { kind: "sensed", captureKeys: ["c1"] },
        captures: [capture("c1", "still", "A deer by the gate."), capture("c2", "still", "The camera turned.")],
        thoughts: [
          { key: "t1", storedId: "thought-1", mateKey: "m1", text: "A deer, right at the gate.", spoke: true, importance: 4, lineKey: "l1" },
          { key: "t2", storedId: "thought-2", mateKey: "m2", text: "I would chase it.", spoke: false, importance: 3 },
        ],
        lines: [
          { key: "l1", storedId: "line-1", by: { kind: "mate", key: "m1", label: "Watcher" }, text: "A deer, right by the gate.",
            pictureNote: "A deer looking at the camera.", captureKeys: ["c1"] },
          { key: "l2", storedId: "line-2", by: { kind: "member", key: "y1", label: "Sam" }, text: "Follow it!", captureKeys: [] },
        ],
        actions: [{ key: "a1", storedId: "action-1", mateKey: "m1", asked: "Turn to follow it", lineKey: "l1", outcome: "successful", resultCaptureKeys: ["c2"] }],
      },
      {
        key: "k2", startedAt: "2026-11-20T04:00:00.000Z", localTime: "13:00",
        began: { kind: "sensed", captureKeys: ["c3"] },
        captures: [capture("c3", "reading", "Battery: 61%", "obs-c3")],
        thoughts: [{ key: "t3", storedId: "thought-3", mateKey: "m2", text: "Down to sixty-one.", spoke: true, importance: 2, lineKey: "l3" }],
        lines: [{ key: "l3", storedId: "line-3", by: { kind: "mate", key: "m2", label: "Wanderer" }, text: "Battery's at sixty-one.", captureKeys: ["c3"] }],
        actions: [],
      },
      {
        key: "k3", startedAt: "2026-11-20T06:00:00.000Z", localTime: "15:00",
        began: { kind: "told", captureKeys: [], lineKey: "l4" },
        captures: [],
        thoughts: [],
        lines: [{ key: "l4", storedId: "line-4", by: { kind: "card", label: "Gate cam" }, text: "Turned left.", captureKeys: [] }],
        actions: [],
      },
    ],
    leftOut: null,
  };
}

const shot = (part: Shot["part"], captureKey: string, speaker = "", kind: Shot["kind"] = "none", line = "", sources: string[] = [], seconds = 3): Shot =>
  ({ part, captureKey, speaker, kind, line, sources, seconds });

/** A plan that passes every check against fixtureMaterial(). */
export function fixturePlan(): EpisodePlan {
  return {
    story: {
      throughline: "The Watcher spotted a deer and turned to follow it.", noThroughline: false,
      moments: [{ momentKey: "k1", why: "The deer and the turn.", cites: ["l1", "a1"] }, { momentKey: "k2", why: "The battery after.", cites: ["l3"] }],
      centre: ["m1"], changed: [{ text: "The camera now faces left.", cites: ["a1"] }], open: [{ text: "Will it come back?", cites: ["t2"] }],
      tone: "story",
    },
    title: "The Deer at the Gate",
    summary: "A deer came to the gate; the Watcher turned to follow it.",
    openQuestions: [{ text: "Will the deer come back?", cites: ["l1"] }],
    postCaption: "A deer at the gate.",
    hashtags: ["gate"],
    shots: [
      shot("hook", "c1", "m1", "said", "A deer, right by the gate.", ["l1"], 3),
      shot("title", "", "", "none", "", [], 4),
      shot("previously", "c9", "m1", "said", "A deer came, like before.", ["e1"], 3),
      shot("moment", "c1", "m2", "thought", "I would chase it.", ["t2"], 3),
      shot("moment", "c2", "y1", "member_text", "Follow it!", ["l2"], 3),
      shot("action", "c2", "m1", "said", "The deer comes at dawn.", ["b1"], 3),
      shot("close", "c3", "m2", "said", "Battery's at sixty-one.", ["l3"], 3),
      shot("end_card", "", "", "none", "", [], 4),
    ],
  };
}
