import { readFileSync } from "node:fs";

import { assembleDay } from "@dead-reckoning/episodes";
import { describe, expect, it } from "vitest";

import { dayRecords, OVERLAY, withOverlay, zonedMidnight } from "../scripts/episode-days.js";
import type { Played, Scene } from "../scripts/scene-play.js";

const DAYS = ["day-story-cottage", "day-calm-home"];
const sceneOf = (day: string) => JSON.parse(readFileSync(`apps/api/scripts/scenes/${day}.json`, "utf8")) as Scene;

describe("the Episode_Eval's recorded days (Requirement 8.1)", () => {
  it("gives both day scenes the same pictures and stated readings, and leaves the scene files as they are", () => {
    for (const day of DAYS) {
      const before = readFileSync(`apps/api/scripts/scenes/${day}.json`, "utf8");
      const scene = sceneOf(day);
      const overlaid = withOverlay(scene);
      // Every overlay time is a device report of the day, and only those steps change.
      for (const at of Object.keys(OVERLAY)) expect(scene.steps.some((step) => step.at === at && step.sense !== undefined), `${day} ${at}`).toBe(true);
      const changed = overlaid.steps.filter((step, index) => JSON.stringify(step) !== JSON.stringify(scene.steps[index]));
      expect(changed.map((step) => step.at)).toEqual(Object.keys(OVERLAY));
      expect(overlaid.steps.filter((step) => step.sense?.image !== undefined).map((step) => step.sense!.image)).toEqual([
        "apps/api/scripts/scenes/pictures/deer-1447.jpg", "apps/api/scripts/scenes/pictures/sunroom-run.jpg",
      ]);
      // The readings added are the battery levels the summaries already state.
      for (const step of overlaid.steps.filter((item) => item.sense?.reported !== undefined)) {
        const level = (step.sense!.reported as { facts: { value: number }[] }).facts[0]!.value;
        expect(step.sense!.summary).toContain(`${level}%`);
      }
      expect(readFileSync(`apps/api/scripts/scenes/${day}.json`, "utf8")).toBe(before);
    }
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
      settled: [],
      worldFacts: [{ id: "fact-1", statement: "A deer visits at dawn.", sources: [{ kind: "sensed", ids: ["obs-1"] }], establishedAt: at("06:50"),
        importance: 3, history: [], changes: 0, firstAt: at("06:50") }],
      summary: null,
    } as unknown as Played;

    const records = dayRecords(played);
    expect(records.day).toEqual({ localDate: "2026-11-14", from: "2026-11-13T15:00:00.000Z", to: "2026-11-14T15:00:00.000Z" });
    expect(records.lines.map((line) => line.id)).toEqual(["m1", "m2"]);
    expect(records.lines[0]).toMatchObject({ mateId: "mate-0", picture: "A deer among trees.", observationIds: ["obs-1"] });
    expect(records.thoughts[0]).toMatchObject({ lineId: "m1", cites: ["obs-1"], momentId: "moment-1" });
    expect(records.actions[0]).toMatchObject({ lineId: "m1", askedInLineId: "m2", providerAlias: "Moulder's chassis", approvalStatus: "pending" });
    expect(records.facts[0]).toMatchObject({ observationIds: ["obs-1"], lineIds: [], changedToday: true });
    expect(records.members).toEqual([{ userId: "owner", name: "Owner" }]);

    const assembled = await assembleDay(records, { dayNumber: 1, fetchMedia: async (media) => media.objectKey });
    expect(assembled.kind).toBe("ready");
    const captures = assembled.material.moments.flatMap((moment) => moment.captures);
    expect(captures.map((capture) => [capture.kind, capture.text])).toEqual([["still", "A deer."], ["reading", "Battery: 100%"]]);
    expect(captures[0]!.mediaPath).toBe("apps/api/scripts/scenes/pictures/deer-1447.jpg");
    const deer = assembled.material.moments.find((moment) => moment.lines.some((line) => line.storedId === "m1"))!;
    expect(deer.actions.map((action) => action.storedId)).toEqual(["action-1"]);
  });
});
