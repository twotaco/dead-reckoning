import { readFileSync } from "node:fs";

import { assembleDay } from "@dead-reckoning/episodes";
import { describe, expect, it } from "vitest";

import { BROKEN_DAY, dayRecords, OVERLAY, withOverlay, zonedMidnight } from "../scripts/episode-days.js";
import type { Played, Scene } from "../scripts/scene-play.js";

const DAYS = ["day-story-cottage", "day-calm-home"];
const sceneOf = (day: string) => JSON.parse(readFileSync(`apps/api/scripts/scenes/${day}.json`, "utf8")) as Scene;

describe("the Episode_Eval's recorded days (Requirement 8.1)", () => {
  it("gives both day scenes the same camera pictures and stated readings, and leaves the scene files as they are", () => {
    for (const day of DAYS) {
      const before = readFileSync(`apps/api/scripts/scenes/${day}.json`, "utf8");
      const scene = sceneOf(day);
      const overlaid = withOverlay(scene, () => false);
      // Each reading goes on a report whose words already state it, and changes nothing else.
      for (const [at, reported] of Object.entries(OVERLAY.readings)) {
        const step = overlaid.steps.find((item) => item.at === at && item.sense?.reported !== undefined)!;
        const original = scene.steps.find((item) => item.at === at)!;
        expect(step.sense!.summary).toBe(original.sense!.summary);
        expect(step.sense!.summary).toContain(`${(reported as { facts: { value: number }[] }).facts[0]!.value}%`);
      }
      // The deer still is on the Deck cam's own 06:40 detection, as production sends a detection with its still; the couch
      // still, which robot telemetry cannot carry, is its own step from the chassis camera at 13:25.
      const pictured = overlaid.steps.filter((step) => step.sense?.image !== undefined);
      expect(pictured.map((step) => [step.at, step.sense!.device, step.sense!.capability, step.sense!.image])).toEqual(
        OVERLAY.pictures.filter((picture) => picture.optional !== true).map((picture) => [picture.at, picture.device, picture.capability, picture.image]));
      const detection = pictured[0]!;
      expect(detection.sense!.summary).toBe(scene.steps.find((step) => step.at === detection.at)!.sense!.summary);
      const own = pictured[1]!;
      const capability = scene.bodies[own.sense!.device]!.find((item) => item.name === own.sense!.capability)!;
      expect(capability.summary).toBe(own.sense!.summary);
      expect(own.sense!.capability).toMatch(/camera|frame/u);
      expect(overlaid.steps).toHaveLength(scene.steps.length + OVERLAY.pictures.filter((picture) => !picture.onReport).length);
      // Once the generated stills are added, each goes on the Deck cam's own detection of that time, and nothing else changes.
      const withStills = withOverlay(scene, () => true);
      const optional = OVERLAY.pictures.filter((picture) => picture.optional === true);
      expect(optional.map((picture) => picture.at.slice(11, 16))).toEqual(["08:05", "11:20", "16:30", "20:05", "22:30"]);
      for (const picture of optional) {
        const step = withStills.steps.find((item) => item.at === picture.at && item.sense?.capability === "onvif.event-observation")!;
        expect(step.sense).toMatchObject({ device: "Deck cam", image: picture.image });
        expect(step.sense!.summary).toBe(scene.steps.find((item) => item.at === picture.at)!.sense!.summary);
      }
      expect(withStills.steps).toHaveLength(overlaid.steps.length);
      expect(readFileSync(`apps/api/scripts/scenes/${day}.json`, "utf8")).toBe(before);
    }
  });

  it("treats a day whose wrap-up lost facts or memories, or a Perception with no Thought, as broken", () => {
    const broken = [
      "the World's facts weren't updated: timeout", "the World's fact fact-2 was no longer held, so its new state was not saved",
      "Rumble's memories weren't consolidated: model refused", "Rumble's memories weren't consolidated: its profile kept changing",
      "Rumble, Ledger kept obs-3 with no Thought after 3 attempts",
    ];
    for (const line of broken) expect(BROKEN_DAY.some((pattern) => pattern.test(line)), line).toBe(true);
    expect(BROKEN_DAY.some((pattern) => pattern.test("Heartbeat: Rumble"))).toBe(false);
  });

  it("finds a time zone's local midnight", () => {
    expect(zonedMidnight("2026-11-14", "Asia/Tokyo")).toBe("2026-11-13T15:00:00.000Z");
    expect(zonedMidnight("2026-11-14", "UTC")).toBe("2026-11-14T00:00:00.000Z");
    expect(zonedMidnight("2026-07-01", "Europe/Lisbon")).toBe("2026-06-30T23:00:00.000Z");
  });

  it("turns an in-memory World's rows into the DayRecords loadDay reads, which assemble into Day_Material", async () => {
    const at = (hhmm: string) => new Date(`2026-11-14T${hhmm}:00+09:00`).toISOString();
    const scene = withOverlay(sceneOf("day-calm-home"));
    const played = {
      config: { name: "The cottage", description: "A small lakeside cottage.", timeZone: "Asia/Tokyo", director: { scenario: "Keep it well." }, mates: [] },
      scene,
      messages: [
        { id: "m1", sequence: 1, senderKind: "mate", senderMateId: "mate-0", senderUserId: null, senderLabel: "Rumble", body: "A deer at the rail.",
          mediaIds: ["apps/api/scripts/scenes/pictures/deer-1447.jpg"], observationIds: ["obs-1"], request: { picture: "A deer among trees." },
          createdAt: at("06:41") },
        { id: "m2", sequence: 2, senderKind: "member", senderMateId: null, senderUserId: "owner", senderLabel: "Owner", body: "Lovely.",
          mediaIds: [], observationIds: [], request: null, createdAt: at("06:45") },
        { id: "m0", sequence: 0, senderKind: "director", senderMateId: null, senderUserId: null, senderLabel: "Director", body: "Yesterday.",
          mediaIds: [], observationIds: [], request: null, createdAt: "2026-11-13T14:00:00.000Z" },
      ],
      thoughts: [{ id: "thought-1", mateId: "mate-0", perceptionId: "obs-1", perceptionKind: "sensed", momentId: "moment-1", text: "A deer.",
        importance: 3, spoke: true, channelMessageId: "m1", cites: ["obs-1"], createdAt: at("06:40") }],
      observations: [
        { id: "obs-1", providerId: "p-1", providerAlias: "Deck cam", observationType: "onvif.event-observation", at: at("06:40"),
          fact: { summary: "A deer." }, mediaIds: ["apps/api/scripts/scenes/pictures/deer-1447.jpg"] },
        { id: "obs-2", providerId: "p-0", providerAlias: "Moulder's chassis", observationType: "local.telemetry.robot-state", at: at("07:15"),
          fact: { summary: "Battery 100%.", facts: [{ name: "battery", value: 100, unit: "%" }] }, mediaIds: [] },
      ],
      mates: [{ id: "mate-0", name: "Rumble", profile: { identitySummary: "The robot vacuum." }, continuity: {}, version: 1,
        body: { providerId: "p-0", alias: "Moulder's chassis", capabilities: [{ name: "local.action.dock", kind: "physical_action", summary: "Dock.", status: "available" }],
          latest: [], knowledge: [] } }],
      actions: [{ id: "action-1", providerId: "p-0", mateId: "mate-0", action: "local.action.dock", command: {}, label: "Dock", entry: undefined,
        purpose: "Back to the dock", askedIn: null, proposedIn: "m1", askedInLine: "m2", createdAt: at("06:42"), finishedAt: null,
        resultObservationId: null, resultMediaIds: [] }],
      settled: [{ actionId: "action-1", mateId: "mate-0", outcome: "inconclusive", afterSequence: 2, reason: "No result came back." }],
      worldFacts: [
        { id: "fact-0", statement: "Nothing visits.", sources: [], establishedAt: at("06:45"), retiredAt: at("06:50"), replaces: null,
          importance: 3, history: [], changes: 0, firstAt: at("06:45") },
        { id: "fact-old", statement: "The lake is calm.", sources: [], establishedAt: "2026-11-10T00:00:00.000Z", retiredAt: at("12:00"), replaces: null,
          importance: 3, history: [], changes: 0, firstAt: "2026-11-10T00:00:00.000Z" },
        { id: "fact-1", statement: "A deer visits at dawn.", sources: [{ kind: "sensed", observationId: "obs-1" }, { kind: "told_by_member", messageId: "m2" }],
          establishedAt: at("06:50"), retiredAt: null, replaces: "fact-0", importance: 3, history: [], changes: 1, firstAt: "2026-11-10T00:00:00.000Z" },
        { id: "fact-gone", statement: "The gate is shut.", sources: [], establishedAt: "2026-11-01T00:00:00.000Z", retiredAt: "2026-11-12T00:00:00.000Z",
          replaces: null, importance: 3, history: [], changes: 0, firstAt: "2026-11-01T00:00:00.000Z" },
      ],
      summary: null,
    } as unknown as Played;

    const records = dayRecords(played);
    // Mates in name order, as loadDay reads them.
    const twoMates = { ...played, mates: [{ ...played.mates[0]!, id: "mate-1", name: "Zed", body: null }, ...played.mates] } as Played;
    expect(dayRecords(twoMates).crew.map((mate) => mate.name)).toEqual(["Rumble", "Zed"]);
    // A scene with anything heard, turned off, or shown by a member cannot be recorded, since nothing is left out.
    const withCapability = (extra: object) => ({ ...played, scene: { ...scene, bodies: { ...scene.bodies,
      "Deck cam": [...scene.bodies["Deck cam"]!, { name: "x", kind: "read", summary: "x", status: "available", ...extra }] } } }) as Played;
    expect(() => dayRecords(withCapability({ heard: true }))).toThrow(/heard or turned off/u);
    expect(() => dayRecords(withCapability({ ownerEnabled: false }))).toThrow(/heard or turned off/u);
    expect(() => dayRecords({ ...played, scene: { ...scene, steps: [...scene.steps, { title: "show", at: scene.steps[0]!.at, show: "x.jpg" }] } } as Played))
      .toThrow(/shows a picture/u);
    expect(records.day).toEqual({ localDate: "2026-11-14", from: "2026-11-13T15:00:00.000Z", to: "2026-11-14T15:00:00.000Z" });
    expect(records.lines.map((line) => line.id)).toEqual(["m1", "m2"]);
    expect(records.lines[0]).toMatchObject({ mateId: "mate-0", picture: "A deer among trees.", observationIds: ["obs-1"] });
    expect(records.thoughts[0]).toMatchObject({ lineId: "m1", cites: ["obs-1"], momentId: "moment-1" });
    expect(records.actions[0]).toMatchObject({
      lineId: "m1", askedInLineId: "m2", providerAlias: "Moulder's chassis", approvalStatus: "pending", outcome: "inconclusive", outcomeReason: "No result came back.",
    });
    // As loadDay reads them: a fact that began and was replaced during the day is kept, retired, and the new one names what
    // it replaced; one that began earlier and stopped holding before the day ended, or that was retired before the day, is not.
    expect(records.facts.map((fact) => [fact.id, fact.retiredAt, fact.before])).toEqual([
      ["fact-0", at("06:50"), null], ["fact-1", null, "Nothing visits."],
    ]);
    expect(records.facts[1]).toMatchObject({ observationIds: ["obs-1"], lineIds: ["m2"], changedToday: true });
    expect(records.members).toEqual([{ userId: "owner", name: "Owner" }]);

    const assembled = await assembleDay(records, { dayNumber: 1, fetchMedia: async (media) => media.objectKey });
    expect(assembled.kind).toBe("ready");
    const captures = assembled.material.moments.flatMap((moment) => moment.captures);
    expect(captures.map((capture) => [capture.kind, capture.text])).toEqual([["still", "A deer."], ["reading", "Battery: 100%"]]);
    expect(captures[0]!.mediaPath).toBe("apps/api/scripts/scenes/pictures/deer-1447.jpg");
    expect(assembled.material.facts.map((fact) => [fact.text, fact.holds])).toEqual([["Nothing visits.", false], ["A deer visits at dawn.", true]]);
    const deer = assembled.material.moments.find((moment) => moment.lines.some((line) => line.storedId === "m1"))!;
    expect(deer.actions.map((action) => action.storedId)).toEqual(["action-1"]);
  });
});
