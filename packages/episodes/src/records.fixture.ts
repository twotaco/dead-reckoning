import type { DayRecords } from "@dead-reckoning/postgres";

import type { StoredEpisodePlan } from "./types.js";

/** A small stored day for the daily job's tests: one Mate on a camera, a picture it talked about, and a reading. Not built. */
export function fixtureRecords(overrides: Partial<DayRecords> = {}): DayRecords {
  return {
    environment: { id: "env-1", organizationId: "org-1", name: "Fixture World", description: "A gate, watched.", scenario: "Autumn.", timeZone: "Asia/Tokyo" },
    day: { localDate: "2026-11-06", from: "2026-11-05T15:00:00.000Z", to: "2026-11-06T15:00:00.000Z" },
    crew: [{ id: "mate-1", name: "Watcher", profile: { identitySummary: "Keeps watch.", speechVoice: "Amy" },
      body: { alias: "Gate cam", capabilities: [{ name: "gate.see", kind: "read", summary: "Takes a picture" }] } }],
    members: [],
    lines: [{ id: "line-1", sequence: 1, at: "2026-11-05T22:15:00.000Z", senderKind: "mate", mateId: "mate-1", memberId: null, label: "Watcher",
      body: "Something crossed the gate.", mediaIds: ["m1"], observationIds: ["o1"], picture: "A deer, I think." }],
    thoughts: [{ id: "thought-1", at: "2026-11-05T22:14:30.000Z", mateId: "mate-1", perceptionId: "o1", perceptionKind: "sensed", momentId: "moment-1",
      text: "Something crossed.", importance: 4, spoke: true, lineId: "line-1", cites: ["o1"] }],
    actions: [],
    observations: [
      { id: "o1", at: "2026-11-05T22:14:00.000Z", providerAlias: "Gate cam", observationType: "gate.see", fact: { summary: "Something crossed the gate." },
        media: [{ id: "m1", kind: "still", mimeType: "image/jpeg", objectKey: "org/x/env/y/media/m1", capturedAt: "2026-11-05T22:14:00.000Z" }] },
      { id: "o2", at: "2026-11-06T03:00:00.000Z", providerAlias: "Sunroom sensor", observationType: "reading", fact: { temperature: 7.25 }, media: [] },
    ],
    excludedObservationIds: [],
    excludedLineIds: [],
    citedMemories: [],
    facts: [],
    memories: [],
    beliefs: [],
    summaryAtStart: "",
    previousEpisodes: [{ localDate: "2026-11-05", dayNumber: 2, title: "The Gate", summary: "It was shut.", openQuestions: [], cover: null }],
    ...overrides,
  };
}

/** A stored plan as produce returns it. */
export const fixtureStoredPlan: StoredEpisodePlan = {
  story: { throughline: "", noThroughline: true, moments: [], centre: [], changed: [], open: [], tone: "account" },
  title: "The Gate at Night", summary: "Something crossed the gate.", openQuestions: [], postCaption: "Day 3.", hashtags: ["gate"],
  shots: [], leftOut: null, modelId: "m",
};
