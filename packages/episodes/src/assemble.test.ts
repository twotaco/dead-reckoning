import type { DayAction, DayLine, DayRecords, DayThought } from "@dead-reckoning/postgres";
import { describe, expect, it, vi } from "vitest";

import { assembleDay, shownMaterial, withinBudget, type AssembledDay } from "./assemble.js";
import type { DayMaterial, Moment } from "./types.js";

// A fixture World: a Mate on a camera, a Mate with no Body, and one member. Times are in Tokyo, on 20 November 2026.
const at = (hhmm: string) => new Date(`2026-11-20T${hhmm}:00+09:00`).toISOString();
const WATCHER = "mate-watcher";
const WANDERER = "mate-wanderer";
const SAM = "user-sam";

const still = (id: string, capturedAt: string) => ({ id, kind: "still" as const, mimeType: "image/jpeg", objectKey: `media/${id}.jpg`, capturedAt });
const observation = (id: string, time: string, fact: unknown, media: ReturnType<typeof still>[] = []) => ({
  id, at: at(time), providerAlias: "Gate cam", observationType: "gate.see", fact, media,
});
const line = (id: string, time: string, overrides: Partial<DayLine> = {}): DayLine => ({
  id, sequence: Number(time.replace(":", "")), at: at(time), senderKind: "mate", mateId: WATCHER, memberId: null, label: "Watcher",
  body: `Line ${id}`, mediaIds: [], observationIds: [], picture: null, ...overrides,
});
const thought = (id: string, time: string, overrides: Partial<DayThought> = {}): DayThought => ({
  id, at: at(time), mateId: WATCHER, perceptionId: "obs-deer", perceptionKind: "sensed", momentId: "moment-deer", text: `Thought ${id}`,
  importance: 3, spoke: false, lineId: null, cites: [], ...overrides,
});
const action = (id: string, time: string, overrides: Partial<DayAction> = {}): DayAction => ({
  id, at: at(time), mateId: WATCHER, requestedBy: "mate", providerAlias: "Gate cam", capability: "gate.turn", purpose: "Turn to follow it",
  lineId: null, askedInLineId: null, approvalStatus: "approved", commandStatus: "sent", outcome: "successful", outcomeReason: "It turned.",
  blockedReason: null, resultObservationId: null, ...overrides,
});

/** A day with one Moment of each kind the grouping rules name. */
function day(overrides: Partial<DayRecords> = {}): DayRecords {
  return {
    environment: { id: "env", organizationId: "org", name: "Fixture World", description: "A gate, watched.", scenario: "Autumn.", timeZone: "Asia/Tokyo" },
    day: { localDate: "2026-11-20", from: "2026-11-19T15:00:00.000Z", to: "2026-11-20T15:00:00.000Z" },
    crew: [
      { id: WANDERER, name: "Wanderer", profile: { identitySummary: "Restless.", speechVoice: "Nobody" }, body: null },
      {
        id: WATCHER, name: "Watcher",
        profile: { identitySummary: "Keeps watch.", personalityTraits: ["patient"], voice: "Dry.", sampleLines: ["Still there."], speechVoice: "Amy" },
        body: { alias: "Gate cam", capabilities: [{ name: "gate.see", kind: "read", summary: "Takes a picture" }, { name: "gate.turn", kind: "physical_action", summary: "Turns" }] },
      },
    ],
    members: [{ userId: SAM, name: "Sam" }],
    observations: [
      observation("obs-deer", "09:00", { summary: "A deer by the gate." }, [still("media-deer", at("09:00"))]),
      observation("obs-turned", "09:10", { summary: "The camera turned." }, [still("media-turned", at("09:10"))]),
      observation("obs-temp", "12:00", { temperature: 7.25, humidity: 81 }),
    ],
    excludedObservationIds: ["obs-heard"],
    excludedLineIds: [],
    citedMemories: [],
    lines: [
      // The Watcher's line about the deer, with its picture.
      line("line-deer", "09:02", { mediaIds: ["media-deer"], observationIds: ["obs-deer"], picture: "A deer looking at the camera." }),
      // Sam asks, with a picture of their own.
      line("line-sam", "09:03", { senderKind: "member", mateId: null, memberId: SAM, label: "Sam", body: "Follow it!", mediaIds: ["media-sam"] }),
      // A card with no Thought joins the latest Moment before it.
      line("line-card", "09:11", { senderKind: "card", mateId: null, label: "Gate cam", body: "Turned left.", observationIds: ["obs-turned"] }),
      // A Director note before any Moment starts its own.
      line("line-early", "06:00", { senderKind: "director", mateId: null, label: "Director", body: "Morning." }),
      // The heard Moment's line, and a line told from it that began another Moment.
      line("line-heard", "10:01", { body: "I heard something." }),
      line("line-echo", "10:05", { mateId: WANDERER, label: "Wanderer", body: "So did I." }),
    ],
    thoughts: [
      thought("t-deer", "09:01", { spoke: true, lineId: "line-deer", importance: 4 }),
      thought("t-wander", "09:02", { mateId: WANDERER, perceptionId: "line-deer", perceptionKind: "told", text: "I would chase it." }),
      thought("t-sam", "09:04", { perceptionId: "line-sam", perceptionKind: "told", momentId: "moment-sam", text: "Sam wants me to turn." }),
      thought("t-heard", "10:00", { perceptionId: "obs-heard", momentId: "moment-heard", spoke: true, lineId: "line-heard", importance: 5 }),
      thought("t-echo", "10:04", {
        mateId: WANDERER, perceptionId: "line-heard", perceptionKind: "told", momentId: "moment-echo", spoke: true, lineId: "line-echo",
      }),
    ],
    actions: [
      action("act-turn", "09:05", { lineId: "line-deer", askedInLineId: "line-sam", resultObservationId: "obs-turned" }),
      action("act-heard", "10:02", { lineId: "line-heard" }),
    ],
    facts: [{ id: "fact-gate", statement: "The gate is open.", since: at("09:15"), retiredAt: null, before: "The gate is shut.", changedToday: true,
      observationIds: [], lineIds: [] }],
    memories: [
      { id: "mem-deer", mateId: WATCHER, title: "The deer", account: "A deer came.", take: "It looked lost.", importance: 3, createdAt: at("09:20"),
        keptToday: true, observationIds: ["obs-deer"], lineIds: [] },
      { id: "mem-heard", mateId: WATCHER, title: "Heard", account: "Something was said.", take: null, importance: 5, createdAt: at("10:10"),
        keptToday: true, observationIds: ["obs-heard"], lineIds: [] },
    ],
    beliefs: [
      { id: "belief-dawn", mateId: WATCHER, summary: "The deer comes at dawn.", disposition: "suspects", formedAt: null, changedAt: at("09:30"),
        earlier: [{ summary: "Something comes at night.", disposition: "wonders", until: at("09:30") }], changedToday: true, observationIds: [], lineIds: [] },
      { id: "belief-heard", mateId: WATCHER, summary: "Someone talks at ten.", disposition: "believes", formedAt: null, changedAt: null, earlier: [],
        changedToday: false, observationIds: ["obs-heard"], lineIds: [] },
    ],
    summaryAtStart: "The gate was shut yesterday.",
    previousEpisodes: [{ localDate: "2026-11-19", dayNumber: 2, title: "The Gate", summary: "It was shut.", openQuestions: ["Who opened it?"],
      cover: still("media-cover", at("08:00")) }],
    ...overrides,
  };
}

const fetchMedia = vi.fn(async (media: { id: string }) => `/tmp/${media.id}.jpg`);
const assemble = (records: DayRecords = day(), budget?: number) =>
  assembleDay(records, { dayNumber: 3, fetchMedia, ...(budget === undefined ? {} : { budget }) });
const ready = (result: AssembledDay): DayMaterial => {
  expect(result.kind).toBe("ready");
  return result.material;
};
const momentWithLine = (material: DayMaterial, storedId: string): Moment | undefined =>
  material.moments.find((moment) => moment.lines.some((item) => item.storedId === storedId));
const keyOf = (material: DayMaterial, storedId: string): string | undefined => material.moments
  .flatMap((moment) => [...moment.captures, ...moment.thoughts, ...moment.lines, ...moment.actions])
  .find((item) => item.storedId === storedId)?.key;

describe("assembleDay: the World and its Crew", () => {
  it("gives the World's configuration, the Crew with profiles, Bodies and voices, the members and the summary", async () => {
    const material = ready(await assemble());
    expect(material.world).toEqual({
      name: "Fixture World", description: "A gate, watched.", scenario: "Autumn.", timeZone: "Asia/Tokyo", localDate: "2026-11-20", dayNumber: 3,
    });
    expect(material.crew).toEqual([
      { key: "m1", mateId: WANDERER, name: "Wanderer", profile: { identity: "Restless.", traits: [], voice: "", background: "", sampleLines: [] },
        body: "", voice: "Matthew" },
      { key: "m2", mateId: WATCHER, name: "Watcher",
        profile: { identity: "Keeps watch.", traits: ["patient"], voice: "Dry.", background: "", sampleLines: ["Still there."] },
        body: "Gate cam. Senses: Takes a picture. Does: Turns.", voice: "Amy" },
    ]);
    expect(material.members).toEqual([{ key: "y1", memberId: SAM, name: "Sam" }]);
    expect(material.summaryAtStart).toBe("The gate was shut yesterday.");
    expect(material.facts).toEqual([
      { key: "f1", storedId: "fact-gate", text: "The gate is open.", since: at("09:15"), before: "The gate is shut.", changedToday: true, holds: true },
    ]);
    expect(material.previousEpisodes[0]).toMatchObject({
      dayNumber: 2, openQuestions: ["Who opened it?"], cover: { kind: "still", storedId: "media-cover", mediaPath: "/tmp/media-cover.jpg" },
    });
  });
});

describe("assembleDay: facts that stopped holding", () => {
  it("marks a fact retired or replaced during the day as no longer true, and one retired after it as holding", async () => {
    const records = day({ facts: [
      ...day().facts,
      { id: "fact-shut", statement: "The gate is shut.", since: "2026-11-18T23:00:00.000Z", retiredAt: at("09:15"), before: null, changedToday: false,
        observationIds: [], lineIds: [] },
      { id: "fact-later", statement: "The lamp is on.", since: at("08:00"), retiredAt: "2026-11-21T01:00:00.000Z", before: null, changedToday: true,
        observationIds: [], lineIds: [] },
    ] });
    const facts = ready(await assemble(records)).facts;
    expect(facts.find((fact) => fact.storedId === "fact-shut")).toMatchObject({ holds: false, retiredAt: at("09:15") });
    expect(facts.find((fact) => fact.storedId === "fact-later")).toMatchObject({ holds: true });
    expect(facts.find((fact) => fact.storedId === "fact-later")).not.toHaveProperty("retiredAt");
    expect(facts.find((fact) => fact.storedId === "fact-gate")).toMatchObject({ holds: true });
  });
});

describe("assembleDay: grouping into Moments (Requirement 1.3)", () => {
  it("keeps a capture with the Moment it began, with that Moment's Thoughts and its Mate's line", async () => {
    const material = ready(await assemble());
    const deer = momentWithLine(material, "line-deer")!;
    expect(deer.began).toEqual({ kind: "sensed", captureKeys: [keyOf(material, "media-deer")] });
    expect(deer.thoughts.map((item) => [item.storedId, item.spoke, item.lineKey])).toEqual([
      ["t-deer", true, keyOf(material, "line-deer")], ["t-wander", false, undefined],
    ]);
    const shown = deer.lines.find((item) => item.storedId === "line-deer")!;
    expect(shown).toMatchObject({ by: { kind: "mate", key: "m2", label: "Watcher" }, pictureNote: "A deer looking at the camera." });
    expect(shown.captureKeys).toEqual([keyOf(material, "media-deer")]);
    expect(deer.captures[0]).toMatchObject({ kind: "still", storedId: "media-deer", observationId: "obs-deer", localTime: "09:00", mediaPath: "/tmp/media-deer.jpg" });
  });

  it("puts a member's line in the Moment it began, with its words and without its picture", async () => {
    const material = ready(await assemble());
    const sam = momentWithLine(material, "line-sam")!;
    expect(sam.began).toEqual({ kind: "told", captureKeys: [], lineKey: keyOf(material, "line-sam") });
    expect(sam.thoughts.map((item) => item.storedId)).toEqual(["t-sam"]);
    expect(sam.lines[0]).toEqual({ key: keyOf(material, "line-sam"), storedId: "line-sam", by: { kind: "member", key: "y1", label: "Sam" }, text: "Follow it!", captureKeys: [] });
    expect(JSON.stringify(material)).not.toContain("media-sam");
    expect(fetchMedia).not.toHaveBeenCalledWith(expect.objectContaining({ id: "media-sam" }));
  });

  it("keeps an action with the line that proposed it and with its result's captures", async () => {
    const material = ready(await assemble());
    const deer = momentWithLine(material, "line-deer")!;
    const turned = keyOf(material, "media-turned")!;
    expect(deer.actions).toEqual([{
      key: "a1", storedId: "act-turn", mateKey: "m2", asked: "Turn to follow it", lineKey: keyOf(material, "line-deer"), outcome: "successful",
      reason: "It turned.", resultCaptureKeys: [turned],
    }]);
    expect(deer.captures.map((capture) => capture.key)).toContain(turned);
  });

  it("puts a card with no Thought in the latest Moment before it, and a note before any Moment in a Moment of its own", async () => {
    const material = ready(await assemble());
    expect(momentWithLine(material, "line-card")?.key).toBe(momentWithLine(material, "line-sam")?.key);
    const early = momentWithLine(material, "line-early")!;
    expect(early).toMatchObject({ began: { kind: "told", captureKeys: [], lineKey: keyOf(material, "line-early") }, localTime: "06:00", thoughts: [] });
    expect(material.moments[0]).toBe(early);
  });

  it("gives the captures no Moment took a Moment for each Observation, in time order", async () => {
    const material = ready(await assemble());
    const last = material.moments.at(-1)!;
    expect(last.began.kind).toBe("sensed");
    expect(last.captures.map((capture) => capture.text)).toEqual(["Temperature: 7.3", "Humidity: 81"]);
    expect(last.captures.every((capture) => capture.kind === "reading" && capture.storedId === "obs-temp")).toBe(true);
    expect(material.moments.map((moment) => moment.startedAt)).toEqual([...material.moments.map((moment) => moment.startedAt)].sort());
  });
});

describe("assembleDay: where a line or capture goes when no Thought places it", () => {
  it("gives two unremarked Observations of the same moment a Moment each", async () => {
    const records = day({ observations: [...day().observations,
      { ...observation("obs-a", "13:00", { humidity: 70 }), providerAlias: "Porch sensor" },
      { ...observation("obs-b", "13:00", { humidity: 60 }), providerAlias: "Shed sensor" }] });
    const material = ready(await assemble(records));
    const at13 = material.moments.filter((moment) => moment.localTime === "13:00");
    expect(at13.map((moment) => moment.captures.map((capture) => capture.observationId))).toEqual([["obs-a"], ["obs-b"]]);
  });

  it("starts a Moment when its Perception arrived, so a card posted before the first Thought joins it", async () => {
    const records = day({
      observations: [...day().observations, observation("obs-fox", "14:00", { summary: "A fox." }, [still("media-fox", at("14:00"))])],
      lines: [...day().lines, line("line-fox-card", "14:01", { senderKind: "card", mateId: null, label: "Gate cam", body: "Picture taken." })],
      thoughts: [...day().thoughts, thought("t-fox", "14:03", { perceptionId: "obs-fox", momentId: "moment-fox" })],
    });
    const material = ready(await assemble(records));
    const fox = momentWithLine(material, "line-fox-card")!;
    expect(fox.thoughts.map((item) => item.storedId)).toEqual(["t-fox"]);
    expect(fox).toMatchObject({ startedAt: at("14:00"), began: { kind: "sensed" } });
  });

  it("puts a lone capture in the Moment it falls inside, or one begun up to ten minutes before by its device, or else alone", async () => {
    const records = day({
      observations: [...day().observations,
        observation("obs-fox", "14:00", { summary: "A fox." }),
        observation("obs-inside", "09:01", { summary: "A frame of the gate." }, [still("media-inside", at("09:01"))]),
        observation("obs-after", "14:06", { summary: "Another frame." }, [still("media-after", at("14:06"))]),
        observation("obs-late", "14:15", { summary: "A later frame." }, [still("media-late", at("14:15"))]),
        { ...observation("obs-porch", "14:05", { humidity: 70 }), providerAlias: "Porch sensor" }],
      thoughts: [...day().thoughts, thought("t-fox", "14:03", { perceptionId: "obs-fox", momentId: "moment-fox" })],
    });
    const material = ready(await assemble(records));
    const momentOf = (storedId: string) => material.moments.find((moment) => moment.captures.some((capture) => capture.storedId === storedId));
    // Inside the deer Moment's span (09:00 to its last line): it joins, and counts for its scope and picture check.
    expect(momentOf("media-inside")?.key).toBe(momentWithLine(material, "line-deer")?.key);
    // After the fox Moment's last Thought, but within ten minutes of its start and from the same camera: it joins.
    const fox = material.moments.find((moment) => moment.thoughts.some((item) => item.storedId === "t-fox"))!;
    expect(momentOf("media-after")?.key).toBe(fox.key);
    // Fifteen minutes on, or from a device no Mate of the Moment has, it stays alone.
    expect(momentOf("media-late")?.thoughts).toEqual([]);
    expect(momentOf("obs-porch")?.thoughts).toEqual([]);
  });

  it("puts a Director's line that began a Moment in that Moment", async () => {
    const records = day({
      lines: [...day().lines, line("line-refused", "15:00", { senderKind: "director", mateId: null, label: "Director", body: "That was refused." })],
      thoughts: [...day().thoughts, thought("t-refused", "15:01", { perceptionId: "line-refused", perceptionKind: "result", momentId: "moment-refused" })],
    });
    const material = ready(await assemble(records));
    const refused = momentWithLine(material, "line-refused")!;
    expect(refused.thoughts.map((item) => item.storedId)).toEqual(["t-refused"]);
    expect(refused.began).toEqual({ kind: "result", captureKeys: [], lineKey: keyOf(material, "line-refused") });
  });

  it("puts a line after a left-out Moment in the latest Moment kept before it", async () => {
    const records = day({ lines: [...day().lines, line("line-later", "10:30", { senderKind: "member", mateId: null, memberId: SAM, label: "Sam", body: "Anyone?" })] });
    const material = ready(await assemble(records));
    // The heard Moments (10:00, 10:04) are left out; the latest kept before 10:30 is Sam's.
    expect(momentWithLine(material, "line-later")?.key).toBe(momentWithLine(material, "line-sam")?.key);
  });
});

describe("assembleDay: what stays out (Requirements 1.4, 1.5)", () => {
  it("leaves out a Moment that began with something heard, whole: its Thoughts, lines and actions, and a Moment told from it", async () => {
    const material = ready(await assemble());
    const text = JSON.stringify(material);
    for (const gone of ["t-heard", "line-heard", "act-heard", "t-echo", "line-echo", "obs-heard", "I heard something", "So did I"]) {
      expect(text).not.toContain(gone);
    }
  });

  it("leaves out a Moment with any Thought about something hidden, and any line, Memory or Belief citing it", async () => {
    const records = day({
      excludedObservationIds: ["obs-heard", "obs-hidden"],
      thoughts: [...day().thoughts, thought("t-hidden", "09:03", { mateId: WANDERER, perceptionId: "obs-hidden" })],
      lines: [...day().lines, line("line-cites", "13:00", { senderKind: "card", mateId: null, label: "Gate cam", observationIds: ["obs-hidden"] })],
    });
    const material = ready(await assemble(records));
    const text = JSON.stringify(material);
    // The deer Moment held a Thought about the hidden Observation, so it goes whole, with its action.
    for (const gone of ["t-hidden", "t-deer", "t-wander", "line-deer", "act-turn", "line-cites", "mem-heard", "belief-heard"]) {
      expect(text).not.toContain(gone);
    }
    // The captures it began with went with it, and do not come back as Moments of their own.
    expect(text).not.toContain("media-deer");
    expect(material.memories.map((memory) => memory.storedId)).toEqual(["mem-deer"]);
    expect(material.beliefs).toEqual([{
      key: "b1", storedId: "belief-dawn", mateKey: "m2", summary: "The deer comes at dawn.", disposition: "suspects", changedToday: true,
      before: "Something comes at night.",
    }]);
  });

  it("leaves out a Memory resting on a line that went, and never names a line it left out", async () => {
    const records = day({ memories: [...day().memories, {
      id: "mem-echo", mateId: WANDERER, title: "Echo", account: "The Watcher heard something.", take: null, importance: 4, createdAt: at("10:06"),
      keptToday: true, observationIds: [], lineIds: ["line-heard"],
    }] });
    const material = ready(await assemble(records));
    expect(material.memories.map((memory) => memory.storedId)).toEqual(["mem-deer"]);
    const lineKeys = new Set(material.moments.flatMap((moment) => moment.lines.map((item) => item.key)));
    const named = material.moments.flatMap((moment) => [
      ...moment.thoughts.flatMap((item) => (item.lineKey === undefined ? [] : [item.lineKey])),
      ...moment.actions.flatMap((item) => (item.lineKey === undefined ? [] : [item.lineKey])),
      ...(moment.began.lineKey === undefined ? [] : [moment.began.lineKey]),
    ]);
    expect(named.length).toBeGreaterThan(0);
    expect(named.every((key) => lineKeys.has(key))).toBe(true);
  });

  it("leaves out a Moment whose unsaid Thought cites something heard", async () => {
    const records = day({ thoughts: day().thoughts.map((item) => (item.id === "t-wander" ? { ...item, cites: ["obs-heard"] } : item)) });
    const text = JSON.stringify(ready(await assemble(records)));
    for (const gone of ["t-wander", "t-deer", "line-deer", "act-turn", "I would chase it"]) expect(text).not.toContain(gone);
  });

  it("leaves out a fact resting on something heard or on a line that went", async () => {
    const records = day({ facts: [
      ...day().facts,
      { id: "fact-heard", statement: "Someone talks at ten.", since: at("10:10"), retiredAt: null, before: null, changedToday: true,
        observationIds: ["obs-heard"], lineIds: [] },
      { id: "fact-echo", statement: "Both heard it.", since: at("10:10"), retiredAt: null, before: null, changedToday: true,
        observationIds: [], lineIds: ["line-echo"] },
    ] });
    expect(ready(await assemble(records)).facts.map((fact) => fact.storedId)).toEqual(["fact-gate"]);
  });

  it("leaves out an action whose result was heard or hidden, with its Moment", async () => {
    const records = day({ actions: day().actions.map((item) => (item.id === "act-turn" ? { ...item, resultObservationId: "obs-heard" } : item)) });
    const text = JSON.stringify(ready(await assemble(records)));
    for (const gone of ["act-turn", "It turned.", "line-deer", "t-deer"]) expect(text).not.toContain(gone);
  });

  it("treats a line of an earlier day that rested on something heard as a line that went", async () => {
    const records = day({
      excludedLineIds: ["line-yesterday"],
      thoughts: [...day().thoughts, thought("t-recall", "16:00", { perceptionId: "line-yesterday", perceptionKind: "told", momentId: "moment-recall" })],
      memories: [...day().memories, { id: "mem-yesterday", mateId: WATCHER, title: "Yesterday", account: "What was said.", take: null, importance: 4,
        createdAt: at("16:05"), keptToday: true, observationIds: [], lineIds: ["line-yesterday"] }],
    });
    const material = ready(await assemble(records));
    const text = JSON.stringify(material);
    expect(text).not.toContain("t-recall");
    expect(material.memories.map((memory) => memory.storedId)).toEqual(["mem-deer"]);
  });

  it("gives a line a picture note only when it shows a still or clip", async () => {
    const records = day({ lines: day().lines.map((item) => (item.id === "line-deer" ? { ...item, mediaIds: ["media-gone"] } : item)) });
    const material = ready(await assemble(records));
    expect(momentWithLine(material, "line-deer")!.lines.find((item) => item.storedId === "line-deer")).not.toHaveProperty("pictureNote");
  });

  it("leaves out a Moment whose Thought cites a Memory resting on something heard, given or only cited", async () => {
    // mem-heard is among the day's Memories and is left out; mem-old is an older Memory the day only cites.
    for (const memory of ["mem-heard", "mem-old"]) {
      const records = day({
        thoughts: day().thoughts.map((item) => (item.id === "t-wander" ? { ...item, cites: [memory] } : item)),
        citedMemories: [{ id: "mem-old", observationIds: [], lineIds: ["line-heard"] }],
      });
      const text = JSON.stringify(ready(await assemble(records)));
      for (const gone of ["t-wander", "t-deer", "line-deer", "mem-old"]) expect(text).not.toContain(gone);
    }
    // A Thought citing a Memory that stays is kept.
    const kept = day({ thoughts: day().thoughts.map((item) => (item.id === "t-wander" ? { ...item, cites: ["mem-deer"] } : item)) });
    expect(JSON.stringify(ready(await assemble(kept)))).toContain("t-wander");
  });

  it("writes nothing and changes nothing it is given", async () => {
    const records = day();
    const before = structuredClone(records);
    await assemble(records);
    expect(records).toEqual(before);
  });
});

describe("assembleDay: keys", () => {
  it("gives the same rows the same keys every time", async () => {
    const first = ready(await assemble());
    const second = ready(await assemble());
    expect(second).toEqual(first);
    // Short keys only, one per item: no stored id is left for the model to copy.
    const keys = first.moments.flatMap((moment) => [moment.key, ...moment.thoughts.map((item) => item.key), ...moment.lines.map((item) => item.key),
      ...moment.actions.map((item) => item.key)]);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.every((key) => /^[ktla]\d+$/u.test(key))).toBe(true);
    expect(JSON.stringify(first)).not.toMatch(/"key":"[^"]*-/u);
  });
});

describe("assembleDay: the budget (Requirement 1.6)", () => {
  it("keeps whole Moments in rank order, in time order, and records how many it left out", async () => {
    const full = ready(await assemble());
    expect(full.leftOut).toBeNull();
    const size = (material: DayMaterial) => JSON.stringify(material).length;
    // Room for every Moment but the cheapest few: those with an action and a still go first.
    const trimmed = withinBudget(full, size({ ...full, moments: full.moments.slice(0, 2) }) + 200);
    expect(trimmed.leftOut).toMatchObject({ moments: full.moments.length - trimmed.moments.length });
    expect(trimmed.leftOut!.moments).toBeGreaterThan(0);
    const deer = momentWithLine(full, "line-deer")!;
    expect(trimmed.moments[0]).toEqual(deer);
    // Kept Moments keep their keys and their time order.
    expect(trimmed.moments.map((moment) => moment.key)).toEqual(full.moments.filter((moment) => trimmed.moments.includes(moment)).map((moment) => moment.key));
  });

  it("ranks by action, then a still or clip, then the most important Thought, then the most lines", () => {
    const moment = (key: string, startedAt: string, extra: Partial<Moment>): Moment => ({
      key, startedAt, localTime: "", began: { kind: "sensed", captureKeys: [] }, captures: [], thoughts: [], lines: [], actions: [], ...extra,
    });
    const capture = { key: "c1", kind: "still" as const, storedId: "s", observationId: "o", at: "", localTime: "", source: "", text: "" };
    const pad = "x".repeat(400);
    const material: DayMaterial = {
      world: { name: "W", description: "", scenario: "", timeZone: "UTC", localDate: "2026-11-20", dayNumber: 1 },
      crew: [], members: [], summaryAtStart: "", previousEpisodes: [], facts: [], beliefs: [], memories: [], leftOut: null,
      moments: [
        moment("k1", "1", { lines: [1, 2].map((n) => ({ key: `l${n}`, storedId: "s", by: { kind: "card", label: "" }, text: pad, captureKeys: [] })) }),
        moment("k2", "2", { thoughts: [{ key: "t1", storedId: "s", mateKey: "m1", text: pad, spoke: false, importance: 5 }] }),
        moment("k3", "3", { captures: [{ ...capture, text: pad }] }),
        moment("k4", "4", { actions: [{ key: "a1", storedId: "s", asked: pad, outcome: "", resultCaptureKeys: [] }] }),
      ],
    };
    // Whatever the budget, what is kept is the top of the ranking, k4, k3, k2, k1, in time order, and fits.
    const ranking = ["k4", "k3", "k2", "k1"];
    const counts = new Set<number>();
    // From the smallest budget the day's other parts and the note fit in.
    const smallest = JSON.stringify(shownMaterial(withinBudget(material, 0))).length;
    for (let budget = smallest; budget < smallest + 3_500; budget += 25) {
      const kept = withinBudget(material, budget);
      const keys = kept.moments.map((item) => item.key);
      expect(keys).toEqual(ranking.slice(0, keys.length).sort());
      if (keys.length < 4) {
        expect(kept.leftOut?.moments).toBe(4 - keys.length);
        expect(JSON.stringify(shownMaterial(kept)).length).toBeLessThanOrEqual(budget);
      }
      counts.add(keys.length);
    }
    expect([...counts].sort()).toEqual([0, 1, 2, 3, 4]);
  });
});

describe("assembleDay: Moments before Memories and Beliefs in the budget", () => {
  const many = (count: number, extra: (index: number) => Partial<DayRecords["memories"][number]> = () => ({})) =>
    Array.from({ length: count }, (_, index) => ({
      id: `mem-big-${index}`, mateId: WATCHER, title: "Big", account: "x".repeat(2_000), take: null, importance: 3,
      createdAt: at("08:00"), keptToday: true, observationIds: [], lineIds: [], ...extra(index),
    }));

  it("keeps every Moment of a day whose Memories alone are over the budget, and fills what is left with Memories", async () => {
    const full = ready(await assemble());
    const budget = JSON.stringify(full).length + 6_000;
    const records = day({ memories: [...day().memories, ...many(20)] });
    const material = ready(await assemble(records, budget));
    expect(material.moments.map((moment) => moment.key)).toEqual(full.moments.map((moment) => moment.key));
    expect(material.memories.length).toBeGreaterThan(0);
    const unbudgeted = ready(await assemble(records, 1e9)).memories.length;
    expect(material.leftOut).toMatchObject({ moments: 0, memories: unbudgeted - material.memories.length, beliefs: 0 });
    expect(JSON.stringify(shownMaterial(material)).length).toBeLessThanOrEqual(budget);
  });

  it("keeps first the Memories that belong with a kept Moment", async () => {
    const full = ready(await assemble());
    const budget = JSON.stringify(full).length + 2_500;
    // One big Memory cites the deer line; the others, kept the same day, cite nothing of the day.
    const records = day({ memories: [...many(3), ...many(1, () => ({ id: "mem-of-deer", createdAt: at("07:00"), lineIds: ["line-deer"] }))] });
    const material = ready(await assemble(records, budget));
    expect(material.memories.map((memory) => memory.storedId)).toEqual(["mem-of-deer"]);
    expect(material.moments).toHaveLength(full.moments.length);
  });
});

describe("assembleDay: the budget's order for Beliefs, and the day's fixed parts", () => {
  const belief = (id: string, changedAt: string | null, formedAt: string | null = null) => ({
    id, mateId: WATCHER, summary: `${id} ${"y".repeat(1_500)}`, disposition: "believes", formedAt, changedAt, earlier: [],
    changedToday: false, observationIds: [], lineIds: [],
  });

  it("keeps the newest Beliefs first, by when they changed or formed, then by their place", async () => {
    const records = day({ beliefs: [
      belief("belief-old", "2026-11-01T00:00:00.000Z"), belief("belief-new", "2026-11-18T00:00:00.000Z"),
      belief("belief-formed", null, "2026-11-10T00:00:00.000Z"), belief("belief-untimed", null),
    ] });
    // Room for every Moment and the two newest: changed on the 18th, and formed on the 10th.
    const two = ready(await assemble(day({ beliefs: [belief("belief-new", "2026-11-18T00:00:00.000Z"), belief("belief-formed", null, "2026-11-10T00:00:00.000Z")] }), 1e9));
    const material = ready(await assemble(records, JSON.stringify(shownMaterial(two)).length + 700));
    expect(material.beliefs.map((item) => item.storedId)).toEqual(["belief-new", "belief-formed"]);
    expect(material.moments).toHaveLength(two.moments.length);
  });

  it("trims the summary, then the oldest earlier episode, when the fixed parts alone are over, and names what went", async () => {
    const episode = (dayNumber: number, length: number) => ({ localDate: `2026-11-${10 + dayNumber}`, dayNumber, title: `Day ${dayNumber}`,
      summary: "z".repeat(length), openQuestions: [], cover: null });
    const records = day({ summaryAtStart: "s".repeat(20_000), previousEpisodes: [episode(1, 20_000), episode(2, 100)] });
    const full = ready(await assemble(day({ summaryAtStart: "", previousEpisodes: [episode(2, 100)] })));
    const material = ready(await assemble(records, JSON.stringify(shownMaterial(full)).length + 600));
    expect(material.leftOut?.trimmed).toEqual(["the World summary as it stood when the day began", "earlier episode Day 1"]);
    expect(material.summaryAtStart).toBe("");
    expect(material.previousEpisodes.map((item) => item.dayNumber)).toEqual([2]);
    expect(material.moments).toHaveLength(full.moments.length);
  });

  it("skips the day, saying why, when no Moment fits at all", async () => {
    const records = day({ facts: Array.from({ length: 30 }, (_, index) => ({
      id: `fact-${index}`, statement: "f".repeat(500), since: at("08:00"), retiredAt: null, before: null, changedToday: false, observationIds: [], lineIds: [],
    })) });
    const result = await assemble(records, 5_000);
    expect(result).toMatchObject({ kind: "insufficient", reason: expect.stringContaining("every Moment was left out") });
  });
});

describe("assembleDay: too little to show (Requirement 21.7)", () => {
  it("reports a day with fewer than two captures instead of padding it", async () => {
    const empty = await assemble(day({ observations: [] }));
    expect(empty).toMatchObject({ kind: "insufficient", reason: expect.stringContaining("Nothing was captured") });
    const one = await assemble(day({ observations: [observation("obs-deer", "09:00", { summary: "A deer." }, [still("media-deer", at("09:00"))])] }));
    expect(one).toMatchObject({ kind: "insufficient", reason: expect.stringContaining("Only 1 captured item") });
  });
});
