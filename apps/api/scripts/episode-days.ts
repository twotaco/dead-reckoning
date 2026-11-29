/**
 * The Episode_Eval's recorded days (Episodes tell the World's story, Requirement 8.1): the overlay that gives the two
 * word-only day scenes their pictures and stated readings, and how an in-memory World's rows become the DayRecords
 * `loadDay` reads. Pure, so it is tested without a model (src/episode-days.test.ts).
 */
import { existsSync } from "node:fs";

import { citedIds, dayContinuity, type DayRecords } from "@dead-reckoning/postgres";
import type { DayMaterial } from "@dead-reckoning/episodes";

import type { Played, Scene, Step } from "./scene-play.js";

const SCENES = "apps/api/scripts/scenes";

/**
 * What the two days' word-only reports are given so an episode has something to show; the same for both days. A reading
 * the summary already states (the battery level) is added to that report. A picture goes where production puts it: a
 * camera's motion detection carries its own still (the Gateway's `_on_detection_start` reports the detection with the
 * still it took), so the deer still is on the Deck cam's 06:40 detection; robot telemetry cannot carry a picture, so the
 * couch still is its own step at the same time from the chassis camera, summarised as the scene's capability summary says.
 */
export const OVERLAY: Readonly<{
  readings: Readonly<Record<string, Record<string, unknown>>>;
  pictures: readonly Readonly<{ at: string; device: string; capability: string; summary: string; image: string;
    /** On the report of that time itself, as a detection carries its still; otherwise its own step. */ onReport: boolean;
    /** Used only when its file is there: a generated test still the owner may add, so a day looks like production. */ optional?: true }>[];
}> = {
  readings: {
    "2026-11-14T07:15:00+09:00": { facts: [{ name: "battery", value: 100, unit: "%" }] },
    "2026-11-14T13:25:00+09:00": { facts: [{ name: "battery", value: 61, unit: "%" }] },
  },
  pictures: [
    { at: "2026-11-14T06:40:00+09:00", device: "Deck cam", capability: "onvif.event-observation",
      summary: "", image: `${SCENES}/pictures/deer-1447.jpg`, onReport: true },
    { at: "2026-11-14T13:25:00+09:00", device: "Moulder's chassis", capability: "pi.camera.frame-observation",
      summary: "Capture a still from the camera.", image: `${SCENES}/pictures/sunroom-run.jpg`, onReport: false },
    // In production every Deck cam detection carries a still. These are used only once their files are added.
    ...([
      ["2026-11-14T08:05:00+09:00", "owner-deck-0805.jpg"], ["2026-11-14T11:20:00+09:00", "delivery-1120.jpg"],
      ["2026-11-14T16:30:00+09:00", "crow-1630.jpg"], ["2026-11-14T20:05:00+09:00", "owner-home-2005.jpg"],
      ["2026-11-14T22:30:00+09:00", "night-animal-2230.jpg"],
    ] as const).map(([at, file]) => ({ at, device: "Deck cam", capability: "onvif.event-observation", summary: "",
      image: `${SCENES}/pictures/${file}`, onReport: true, optional: true as const })),
  ],
};

/**
 * Lines of a playthrough's log that mean its day did not play as written: the wrap-up could not update the World's facts,
 * a Mate's memories were not consolidated, or a Mate kept a Perception with no Thought.
 */
export const BROKEN_DAY: readonly RegExp[] = [
  /the World's facts weren't updated/u, /was no longer held, so its new state was not saved/u, /memories weren't consolidated/u,
  /with no Thought after/u,
];

/** The overlay's pictures whose files are there: every required one, and each optional one only once it is added. */
export function overlayPictures(exists: (path: string) => boolean = existsSync): typeof OVERLAY.pictures {
  return OVERLAY.pictures.filter((picture) => picture.optional !== true || exists(picture.image));
}

/** What the overlay adds that the scenes' words do not say, for each day file's `$comment`. */
export function overlayNote(exists: (path: string) => boolean = existsSync): string {
  const extra = overlayPictures(exists).filter((picture) => picture.optional === true);
  return "Its OVERLAY adds the battery readings the 07:15 and 13:25 reports already state, and fixture pictures: deer-1447.jpg on the "
    + "Deck cam's 06:40 detection, as a detection carries its still, and sunroom-run.jpg as its own step from Moulder's chassis camera "
    + `at 13:25${extra.length === 0 ? "" : `, and generated test stills on the Deck cam's detections: ${extra.map((picture) =>
      `${picture.image.split("/").at(-1)} at ${picture.at.slice(11, 16)}`).join(", ")}`}. `
    + "A picture shows more than the report's words: deer-1447.jpg has 2026-11-19 14:47 burned into it, not the scene's 06:40 on "
    + "14 November, and sunroom-run.jpg shows a room with a couch and a rhino-shaped stool that no report names.";
}

export function withOverlay(scene: Scene, exists: (path: string) => boolean = existsSync): Scene {
  const pictured = overlayPictures(exists);
  const steps = scene.steps.flatMap((step): Step[] => {
    const reading = OVERLAY.readings[step.at];
    const onReport = pictured.find((picture) => picture.onReport && picture.at === step.at && picture.device === step.sense?.device
      && picture.capability === step.sense?.capability);
    const own = step.sense === undefined || (reading === undefined && onReport === undefined) ? step : { ...step, sense: {
      ...step.sense, ...(reading === undefined ? {} : { reported: { ...step.sense.reported, ...reading } }),
      ...(onReport === undefined ? {} : { image: onReport.image }) } };
    const pictures = pictured.filter((picture) => !picture.onReport && picture.at === step.at && step.sense !== undefined).map((picture): Step => ({
      title: `${step.title.slice(0, 5)} ${picture.device}: a still (Episode_Eval overlay)`, at: picture.at,
      sense: { device: picture.device, capability: picture.capability, summary: picture.summary, image: picture.image },
    }));
    return [own, ...pictures];
  });
  return { ...scene, steps };
}

export function dayRecords(played: Played): DayRecords {
  // The exclusions below are empty, which holds only for a scene with nothing heard, hidden, turned off or shown by a member.
  for (const [device, capabilities] of Object.entries(played.scene.bodies)) {
    for (const capability of capabilities) {
      if (capability.heard === true || capability.ownerEnabled === false) {
        throw new Error(`${device}'s ${capability.name} is heard or turned off; a recorded day cannot leave its readings out yet`);
      }
    }
  }
  if (played.scene.steps.some((step) => step.show !== undefined)) throw new Error("A member shows a picture in this scene; a recorded day cannot leave it out yet");
  const timeZone = played.config.timeZone ?? "UTC";
  // As loadDay orders them: Mates by name, then id.
  const mates = [...played.mates].sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id));
  const localDate = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" })
    .format(new Date(played.scene.steps[0]!.at));
  const from = zonedMidnight(localDate, timeZone);
  const to = zonedMidnight(new Date(Date.parse(`${localDate}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10), timeZone);
  const inDay = (at: string) => at >= from && at < to;
  const aliasOf = new Map(played.observations.map((reading) => [reading.providerId, reading.providerAlias]));
  for (const mate of played.mates) if (mate.body !== null) aliasOf.set(mate.body.providerId, mate.body.alias);

  const lines = played.messages.filter((line) => inDay(line.createdAt)).map((line) => ({
    id: line.id, sequence: line.sequence, at: line.createdAt, senderKind: line.senderKind,
    mateId: line.senderMateId ?? null, memberId: line.senderUserId ?? null, label: line.senderLabel, body: line.body,
    mediaIds: [...line.mediaIds], observationIds: [...(line.observationIds ?? [])],
    picture: typeof line.request?.picture === "string" && line.request.picture.trim() !== "" ? line.request.picture : null,
  }));
  // By time, as loadDay orders them; Thoughts saved at the same moment keep the order the scene saved them in.
  const thoughts = played.thoughts.map((thought, index) => ({ thought, index }))
    .sort((left, right) => left.thought.createdAt.localeCompare(right.thought.createdAt) || left.index - right.index)
    .map(({ thought }) => thought).filter((thought) => inDay(thought.createdAt)).map((thought) => ({
    id: thought.id, at: thought.createdAt, mateId: thought.mateId, perceptionId: thought.perceptionId, perceptionKind: thought.perceptionKind,
    momentId: thought.momentId, text: thought.text, importance: thought.importance, spoke: thought.spoke, lineId: thought.channelMessageId,
    cites: [...thought.cites],
  }));
  const observations = played.observations.filter((reading) => inDay(reading.at)).map((reading) => ({
    id: reading.id, at: reading.at, providerAlias: reading.providerAlias, observationType: reading.observationType, fact: reading.fact,
    // A scene's picture is its file path, which stands for the stored media object.
    media: reading.mediaIds.map((path) => ({ id: path, kind: "still" as const, mimeType: "image/jpeg", objectKey: path, capturedAt: reading.at })),
  }));
  const settled = new Map(played.settled.map((item) => [item.actionId, item]));
  const actions = played.actions.filter((action) => inDay(action.createdAt)).map((action) => ({
    id: action.id, at: action.createdAt, mateId: action.mateId, requestedBy: "mate", providerAlias: aliasOf.get(action.providerId) ?? null,
    capability: action.action, purpose: action.purpose, lineId: action.proposedIn ?? null, askedInLineId: action.askedInLine ?? null,
    approvalStatus: action.finishedAt === null ? "pending" : "approved", commandStatus: action.finishedAt === null ? "not_claimed" : "sent",
    outcome: settled.get(action.id)?.outcome ?? null, outcomeReason: settled.get(action.id)?.reason ?? null, blockedReason: null, resultObservationId: action.resultObservationId,
  }));
  // As loadDay reads them: those holding at the end of the day, and those that began during it, with the fact each replaced.
  const statementOf = new Map(played.worldFacts.map((fact) => [fact.id, fact.statement]));
  const facts = played.worldFacts
    .filter((fact) => (fact.establishedAt < to && (fact.retiredAt === null || fact.retiredAt >= to)) || inDay(fact.establishedAt))
    .map((fact) => ({
      id: fact.id, statement: fact.statement, since: fact.establishedAt, retiredAt: fact.retiredAt,
      before: fact.replaces === null ? null : statementOf.get(fact.replaces) ?? null,
      changedToday: inDay(fact.establishedAt), ...citedIds(fact.sources),
    }));
  const { memories, beliefs, citedMemories } = dayContinuity({
    mates: mates.map((mate) => ({ id: mate.id, continuity: mate.continuity })),
    day: { from, to },
    dayIds: new Set([...observations.map((reading) => reading.id), ...lines.map((line) => line.id)]),
    citedByThoughts: new Set(thoughts.flatMap((thought) => thought.cites)),
  });
  return {
    environment: {
      id: "00000000-0000-4000-8000-0000000000e1", organizationId: "org", name: played.config.name, description: played.config.description,
      scenario: played.config.director.scenario, timeZone,
    },
    day: { localDate, from, to },
    crew: mates.map((mate) => ({
      id: mate.id, name: mate.name, profile: mate.profile,
      body: mate.body === null ? null : {
        alias: mate.body.alias,
        capabilities: mate.body.capabilities.filter((capability) => capability.ownerEnabled !== false || !["read", "query"].includes(capability.kind))
          .map((capability) => ({ name: capability.name, kind: capability.kind, summary: capability.summary })),
      },
    })),
    members: [{ userId: "owner", name: played.scene.member ?? "Owner" }],
    lines,
    thoughts,
    actions,
    observations,
    // Checked above: no capability is heard or turned off, and no member shows a picture.
    excludedObservationIds: [],
    excludedLineIds: [],
    citedMemories,
    facts,
    memories,
    beliefs,
    // The day is the scene's first: no summary stood before it, and no episode came before it.
    summaryAtStart: "",
    previousEpisodes: [],
  };
}

/** Midnight at the start of a local date in a time zone, as an ISO time. */
export function zonedMidnight(localDate: string, timeZone: string): string {
  const guess = Date.parse(`${localDate}T00:00:00Z`);
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(guess).map((part) => [part.type, part.value]));
  const shown = Date.parse(`${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}Z`);
  return new Date(guess - (shown - guess)).toISOString();
}

export function describeMaterial(material: DayMaterial): string {
  const count = (pick: (moment: DayMaterial["moments"][number]) => number) => material.moments.reduce((sum, moment) => sum + pick(moment), 0);
  return `${material.moments.length} Moments, ${count((moment) => moment.lines.length)} lines, ${count((moment) => moment.thoughts.length)} Thoughts `
    + `(${count((moment) => moment.thoughts.filter((thought) => !thought.spoke).length)} unsaid), ${count((moment) => moment.actions.length)} actions, `
    + `${new Set(material.moments.flatMap((moment) => moment.captures.map((capture) => capture.key))).size} captures, `
    + `${material.facts.length} facts, ${material.memories.length} Memories, ${material.beliefs.length} Beliefs`;
}
