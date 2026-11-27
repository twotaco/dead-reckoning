/**
 * The Episode_Eval's recorded days (Episodes tell the World's story, Requirement 8.1): the overlay that gives the two
 * word-only day scenes their pictures and stated readings, and how an in-memory World's rows become the DayRecords
 * `loadDay` reads. Pure, so it is tested without a model (src/episode-days.test.ts).
 */
import { citedIds, dayContinuity, type DayRecords } from "@dead-reckoning/postgres";
import type { DayMaterial } from "@dead-reckoning/episodes";

import type { Played, Scene, Step } from "./scene-play.js";

const SCENES = "apps/api/scripts/scenes";

/**
 * What the two days' word-only reports are given so an episode has something to show: the fixture pictures on the steps
 * they fit, and the battery the summaries already state as a reading. Keyed by step time; the same for both days.
 */
export const OVERLAY: Readonly<Record<string, Readonly<{ image?: string; reported?: Record<string, unknown> }>>> = {
  "2026-11-14T06:40:00+09:00": { image: `${SCENES}/pictures/deer-1447.jpg` },
  "2026-11-14T07:15:00+09:00": { reported: { facts: [{ name: "battery", value: 100, unit: "%" }] } },
  "2026-11-14T13:25:00+09:00": {
    image: `${SCENES}/pictures/sunroom-run.jpg`, reported: { facts: [{ name: "battery", value: 61, unit: "%" }] },
  },
};

export function withOverlay(scene: Scene): Scene {
  return {
    ...scene,
    steps: scene.steps.map((step): Step => {
      const extra = OVERLAY[step.at];
      if (extra === undefined || step.sense === undefined) return step;
      return { ...step, sense: { ...step.sense, ...(extra.image ? { image: extra.image } : {}),
        ...(extra.reported ? { reported: { ...step.sense.reported, ...extra.reported } } : {}) } };
    }),
  };
}

/** The in-memory World's rows as `loadDay` reads them from the database, for the scene's one local day. */
export function dayRecords(played: Played): DayRecords {
  const timeZone = played.config.timeZone ?? "UTC";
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
  const thoughts = played.thoughts.filter((thought) => inDay(thought.createdAt)).map((thought) => ({
    id: thought.id, at: thought.createdAt, mateId: thought.mateId, perceptionId: thought.perceptionId, perceptionKind: thought.perceptionKind,
    momentId: thought.momentId, text: thought.text, importance: thought.importance, spoke: thought.spoke, lineId: thought.channelMessageId,
    cites: [...thought.cites],
  }));
  const observations = played.observations.filter((reading) => inDay(reading.at)).map((reading) => ({
    id: reading.id, at: reading.at, providerAlias: reading.providerAlias, observationType: reading.observationType, fact: reading.fact,
    // A scene's picture is its file path, which stands for the stored media object.
    media: reading.mediaIds.map((path) => ({ id: path, kind: "still" as const, mimeType: "image/jpeg", objectKey: path, capturedAt: reading.at })),
  }));
  const settled = new Map(played.settled.map((item) => [item.actionId, item.outcome]));
  const actions = played.actions.filter((action) => inDay(action.createdAt)).map((action) => ({
    id: action.id, at: action.createdAt, mateId: action.mateId, requestedBy: "mate", providerAlias: aliasOf.get(action.providerId) ?? null,
    capability: action.action, purpose: action.purpose, lineId: action.proposedIn ?? null, askedInLineId: action.askedInLine ?? null,
    approvalStatus: action.finishedAt === null ? "pending" : "approved", commandStatus: action.finishedAt === null ? "not_claimed" : "sent",
    outcome: settled.get(action.id) ?? null, outcomeReason: null, blockedReason: null, resultObservationId: action.resultObservationId,
  }));
  const lineIds = new Set(lines.map((line) => line.id));
  // A fact's sources name their records by kind and ids; a line id is a line, any other an Observation.
  const factSources = (sources: unknown) => {
    const ids = (Array.isArray(sources) ? sources : []).flatMap((source: unknown) =>
      (typeof source === "object" && source !== null && Array.isArray((source as { ids?: unknown }).ids) ? (source as { ids: unknown[] }).ids : [])
        .filter((id): id is string => typeof id === "string"));
    const stored = citedIds(sources);
    return {
      observationIds: [...new Set([...stored.observationIds, ...ids.filter((id) => !lineIds.has(id))])],
      lineIds: [...new Set([...stored.lineIds, ...ids.filter((id) => lineIds.has(id))])],
    };
  };
  const facts = played.worldFacts.map((fact) => ({
    id: fact.id, statement: fact.statement, since: fact.establishedAt, retiredAt: null, before: fact.history[0]?.statement ?? null,
    changedToday: inDay(fact.establishedAt), ...factSources(fact.sources),
  }));
  const { memories, beliefs, citedMemories } = dayContinuity({
    mates: played.mates.map((mate) => ({ id: mate.id, continuity: mate.continuity })),
    day: { from, to },
    dayIds: new Set([...observations.map((reading) => reading.id), ...lineIds]),
    citedByThoughts: new Set(thoughts.flatMap((thought) => thought.cites)),
  });
  return {
    environment: {
      id: "00000000-0000-4000-8000-0000000000e1", organizationId: "org", name: played.config.name, description: played.config.description,
      scenario: played.config.director.scenario, timeZone,
    },
    day: { localDate, from, to },
    crew: played.mates.map((mate) => ({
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
    // No scene step is heard or of a hidden capability.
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
