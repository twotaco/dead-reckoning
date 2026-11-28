import { ShortIds, speechVoiceFor, speechVoicesFor } from "@dead-reckoning/application";
import type { DayLine, DayMedia, DayRecords, DayThought } from "@dead-reckoning/postgres";

import type {
  Capture, CrewMate, CrewProfile, DayBelief, DayFact, DayMaterial, DayMemory, Member, Moment, MomentAction, MomentLine,
  MomentThought, PreviousEpisode,
} from "./types.js";

/** Fetches one media object to a local file and returns its path. */
export type MediaFetcher = (media: DayMedia) => Promise<string>;

/** How long before a lone capture a Moment may have begun for the capture to join it. */
export const MERGE_WINDOW_MS = 10 * 60_000;

/** An episode needs at least this many things to show (Requirement 21.7). */
export const MIN_VISUAL_ITEMS = 2;

/** The most characters of Day_Material, as the JSON the Episode_Writer is sent, before whole Moments are left out (Requirement 1.6). */
export const DAY_MATERIAL_BUDGET = 100_000;

export type AssembledDay =
  | Readonly<{ kind: "ready"; material: DayMaterial }>
  | Readonly<{ kind: "insufficient"; reason: string; material: DayMaterial }>;

export type AssembleOptions = Readonly<{
  dayNumber: number;
  fetchMedia: MediaFetcher;
  /** The budget in characters; DAY_MATERIAL_BUDGET unless a test sets it. */
  budget?: number;
}>;

type Draft = {
  startedAt: string;
  /** The time of its latest Thought, line or action. */
  endedAt: string;
  began: { kind: "sensed" | "told" | "result"; captureKeys: string[]; lineKey?: string };
  captures: Capture[];
  thoughts: MomentThought[];
  lines: MomentLine[];
  actions: MomentAction[];
  dropped: boolean;
};

/**
 * Turns a stored day into Day_Material (Requirement 1): the Channel's lines, the Thoughts said and unsaid, the actions
 * and what came of them, the facts, Memories and Beliefs, and the captures, kept together by Moment. What a device
 * heard and what the owner hid stay out, with the whole Moment they began; a member's pictures stay out and their words
 * stay in. Assembly reads only the rows it is given and writes nothing; the one side effect is fetching the media of the
 * captures it keeps. The same rows always give the same keys.
 */
export async function assembleDay(day: DayRecords, options: AssembleOptions): Promise<AssembledDay> {
  const clock = new Intl.DateTimeFormat("en-GB", { timeZone: day.environment.timeZone, hour: "2-digit", minute: "2-digit" });
  const localTime = (iso: string) => clock.format(new Date(iso));
  const ids = new ShortIds();
  const excluded = new Set(day.excludedObservationIds);
  const citesExcluded = (observationIds: readonly string[]) => observationIds.some((id) => excluded.has(id));

  // Keys, in a fixed order, before anything is left out: Mates, members, captures, lines, Thoughts, actions, facts,
  // Beliefs, Memories, then Moments in time order.
  const voices = speechVoicesFor("generative");
  const crew: CrewMate[] = day.crew.map((mate) => ({
    key: ids.short("m", mate.id),
    mateId: mate.id,
    name: mate.name,
    profile: crewProfile(mate.profile),
    body: bodyText(mate.body),
    voice: speechVoiceFor(mate.profile.speechVoice, voices),
  }));
  const mateKey = new Map(crew.map((mate) => [mate.mateId, mate.key]));
  const mateName = new Map(crew.map((mate) => [mate.mateId, mate.name]));
  const members: Member[] = day.members.map((member) => ({ key: ids.short("y", member.userId), memberId: member.userId, name: member.name }));
  // A member who wrote with no name in this World is named as the line was labelled.
  for (const line of day.lines) {
    if (line.senderKind === "member" && line.memberId !== null && !members.some((member) => member.memberId === line.memberId)) {
      members.push({ key: ids.short("y", line.memberId), memberId: line.memberId, name: line.label });
    }
  }
  const memberOf = new Map(members.map((member) => [member.memberId, member]));

  const captures: Capture[] = [];
  const capturesOf = new Map<string, Capture[]>();
  const mediaOf = new Map<string, DayMedia>();
  for (const observation of day.observations) {
    if (excluded.has(observation.id)) continue;
    const fact = isRecord(observation.fact) ? observation.fact : {};
    const text = typeof fact.summary === "string" && fact.summary.trim()
      ? fact.summary.trim()
      : `${observation.observationType.replaceAll("_", " ")} from ${observation.providerAlias}`;
    const own: Capture[] = [];
    for (const media of observation.media) {
      const at = media.capturedAt ?? observation.at;
      mediaOf.set(media.id, media);
      own.push({
        key: ids.short("c", `media:${media.id}`), kind: media.kind, storedId: media.id, observationId: observation.id,
        at, localTime: localTime(at), source: observation.providerAlias, text,
      });
    }
    readingsOf(fact).forEach((reading, index) => {
      own.push({
        key: ids.short("c", `reading:${observation.id}:${index}`), kind: "reading", storedId: observation.id, observationId: observation.id,
        at: observation.at, localTime: localTime(observation.at), source: observation.providerAlias,
        text: `${reading.label}: ${reading.value}${reading.unit ?? ""}`, reading,
      });
    });
    captures.push(...own);
    capturesOf.set(observation.id, own);
  }
  const captureByMedia = new Map(captures.filter((capture) => capture.kind !== "reading").map((capture) => [capture.storedId, capture]));
  const captureByKey = new Map(captures.map((capture) => [capture.key, capture]));

  const lineKey = new Map(day.lines.map((line) => [line.id, ids.short("l", line.id)]));
  const lineById = new Map(day.lines.map((line) => [line.id, line]));
  const thoughtKey = new Map(day.thoughts.map((thought) => [thought.id, ids.short("t", thought.id)]));
  const actionKey = new Map(day.actions.map((action) => [action.id, ids.short("a", action.id)]));
  // A line's captures: the pictures it showed and the captures it cited. A member's pictures are never captures.
  const lineCaptures = (line: DayLine): Capture[] => {
    if (line.senderKind === "member") return [];
    const shown = line.mediaIds.flatMap((id) => { const capture = captureByMedia.get(id); return capture ? [capture] : []; });
    const cited = line.observationIds.flatMap((id) => capturesOf.get(id) ?? []);
    return unique([...shown, ...cited]);
  };
  const momentLine = (line: DayLine): MomentLine => {
    const key = line.senderKind === "mate" && line.mateId !== null ? mateKey.get(line.mateId)
      : line.senderKind === "member" && line.memberId !== null ? memberOf.get(line.memberId)?.key : undefined;
    const label = line.senderKind === "mate" && line.mateId !== null ? mateName.get(line.mateId) ?? line.label
      : line.senderKind === "member" && line.memberId !== null ? memberOf.get(line.memberId)?.name ?? line.label : line.label;
    // A member's line that only showed a picture keeps what the Mates were told of it.
    const text = line.senderKind === "member" && line.body.trim() === "" && line.mediaIds.length > 0 ? `${label} showed a picture` : line.body;
    return {
      key: lineKey.get(line.id)!, storedId: line.id,
      by: { kind: line.senderKind, ...(key === undefined ? {} : { key }), label },
      text,
      // Only a line that shows a still or clip carries what its speaker said the picture shows.
      ...(line.senderKind !== "member" && line.picture !== null && line.mediaIds.some((id) => captureByMedia.has(id)) ? { pictureNote: line.picture } : {}),
      captureKeys: lineCaptures(line).map((capture) => capture.key),
    };
  };

  // Grouping into Moments: each Thought belongs to its Moment, which begins with the Perception of its earliest Thought.
  const byMoment = new Map<string, DayThought[]>();
  for (const thought of day.thoughts) {
    if (!mateKey.has(thought.mateId)) continue;
    byMoment.set(thought.momentId, [...(byMoment.get(thought.momentId) ?? []), thought]);
  }
  const drafts = new Map<string, Draft>();
  const momentOfLine = new Map<string, string>();
  for (const [momentId, thoughts] of byMoment) {
    const first = thoughts[0]!;
    const beganLine = lineById.get(first.perceptionId);
    const beganCaptures = capturesOf.get(first.perceptionId) ?? [];
    // A Moment starts when its Perception arrived, when that is known, so a card posted for it before the first Thought joins it.
    const perceivedAt = beganLine?.at ?? day.observations.find((observation) => observation.id === first.perceptionId)?.at;
    drafts.set(momentId, {
      startedAt: perceivedAt !== undefined && perceivedAt < first.at ? perceivedAt : first.at,
      endedAt: thoughts.at(-1)!.at,
      began: {
        kind: first.perceptionKind,
        captureKeys: beganCaptures.map((capture) => capture.key),
        ...(beganLine === undefined ? {} : { lineKey: lineKey.get(beganLine.id)! }),
      },
      captures: [...beganCaptures],
      thoughts: thoughts.map((thought) => ({
        key: thoughtKey.get(thought.id)!, storedId: thought.id, mateKey: mateKey.get(thought.mateId)!, text: thought.text,
        spoke: thought.spoke, importance: thought.importance,
        ...(thought.lineId !== null && lineKey.has(thought.lineId) ? { lineKey: lineKey.get(thought.lineId)! } : {}),
      })),
      lines: [],
      actions: [],
      dropped: false,
    });
    // A Mate's line belongs to the Moment of the Thought it came from.
    for (const thought of thoughts) {
      if (thought.lineId !== null && lineById.has(thought.lineId)) momentOfLine.set(thought.lineId, momentId);
    }
  }
  // A member's line, or any other line that no Thought became, belongs to the Moment it began.
  for (const [momentId, thoughts] of byMoment) {
    const began = lineById.get(thoughts[0]!.perceptionId);
    if (began !== undefined && !momentOfLine.has(began.id)) momentOfLine.set(began.id, momentId);
  }

  // Exclusions (Requirement 1.5): a Moment about anything heard or hidden goes whole, with every line it holds; so does a
  // Moment with a Thought citing it, a Moment that began with or cites a line that went, a Moment holding a line citing
  // something heard or hidden, and a Moment holding an action whose result was. Repeated until nothing more goes. Lines of
  // earlier days that rest on something heard or hidden count as lines that went.
  const droppedLines = new Set([
    ...day.lines.filter((line) => citesExcluded(line.observationIds)).map((line) => line.id),
    ...day.excludedLineIds,
  ]);
  // A Memory a Thought cites, kept or not, goes when it rests on something heard or hidden or on a line that went.
  const memorySources = new Map([...day.memories, ...day.citedMemories].map((memory) => [memory.id, memory]));
  const memoryDropped = (id: string) => {
    const memory = memorySources.get(id);
    return memory !== undefined && (citesExcluded(memory.observationIds) || memory.lineIds.some((lineId) => droppedLines.has(lineId)));
  };
  const excludedResult = (action: DayRecords["actions"][number]) => action.resultObservationId !== null && excluded.has(action.resultObservationId);
  for (let changed = true; changed;) {
    changed = false;
    for (const [momentId, thoughts] of byMoment) {
      const draft = drafts.get(momentId)!;
      if (draft.dropped) continue;
      const holds = (lineId: string | null) => lineId !== null && momentOfLine.get(lineId) === momentId;
      const holdsDropped = [...droppedLines].some(holds) || day.actions.some((action) => excludedResult(action) && holds(action.lineId));
      const restsOnDropped = (id: string) => excluded.has(id) || droppedLines.has(id) || memoryDropped(id);
      if (holdsDropped || thoughts.some((thought) => restsOnDropped(thought.perceptionId) || thought.cites.some(restsOnDropped))) {
        draft.dropped = true;
        changed = true;
        for (const [lineId, owner] of momentOfLine) if (owner === momentId) droppedLines.add(lineId);
      }
    }
  }

  // A fact, Belief or Memory resting on something heard or hidden, or on a line that went with it, stays out too (Requirement 1.4).
  const restsOnDropped = (cited: Readonly<{ observationIds: readonly string[]; lineIds: readonly string[] }>) =>
    citesExcluded(cited.observationIds) || cited.lineIds.some((id) => droppedLines.has(id));
  const facts: DayFact[] = day.facts.flatMap((fact) => (restsOnDropped(fact) ? [] : [{
    key: ids.short("f", fact.id), storedId: fact.id, text: fact.statement, since: fact.since,
    ...(fact.before === null ? {} : { before: fact.before }), changedToday: fact.changedToday,
    // A fact retired or replaced before the day ended is no longer true, and says so.
    holds: fact.retiredAt === null || fact.retiredAt >= day.day.to,
    ...(fact.retiredAt === null || fact.retiredAt >= day.day.to ? {} : { retiredAt: fact.retiredAt }),
  }]));
  const beliefs: DayBelief[] = day.beliefs.flatMap((belief) => {
    const owner = mateKey.get(belief.mateId);
    if (owner === undefined || restsOnDropped(belief)) return [];
    const before = belief.changedToday ? belief.earlier[0]?.summary : undefined;
    return [{
      key: ids.short("b", belief.id), storedId: belief.id, mateKey: owner, summary: belief.summary, disposition: belief.disposition,
      changedToday: belief.changedToday, ...(before === undefined ? {} : { before }),
    }];
  });
  const memories: DayMemory[] = day.memories.flatMap((memory) => {
    const owner = mateKey.get(memory.mateId);
    if (owner === undefined || restsOnDropped(memory)) return [];
    return [{
      key: ids.short("e", memory.id), storedId: memory.id, mateKey: owner, account: memory.account, take: memory.take ?? "",
      keptToday: memory.keptToday,
    }];
  });

  // Lines in time order: each joins its Moment; one with no Moment joins the latest that started before it, or starts its own.
  const startOwn = (record: string, at: string, began: Draft["began"]): string => {
    const momentId = `own:${record}`;
    drafts.set(momentId, { startedAt: at, endedAt: at, began, captures: [], thoughts: [], lines: [], actions: [], dropped: false });
    return momentId;
  };
  const latestBefore = (at: string): string | undefined => [...drafts.entries()]
    .filter(([, draft]) => !draft.dropped && draft.startedAt <= at)
    .sort(([leftId, left], [rightId, right]) => right.startedAt.localeCompare(left.startedAt) || rightId.localeCompare(leftId))[0]?.[0];
  for (const line of day.lines) {
    if (droppedLines.has(line.id)) continue;
    let momentId = momentOfLine.get(line.id) ?? latestBefore(line.at);
    if (momentId === undefined) momentId = startOwn(`line:${line.id}`, line.at, { kind: "told", captureKeys: [], lineKey: lineKey.get(line.id)! });
    momentOfLine.set(line.id, momentId);
    const draft = drafts.get(momentId)!;
    if (draft.dropped) continue;
    const shown = momentLine(line);
    draft.lines.push(shown);
    if (line.at > draft.endedAt) draft.endedAt = line.at;
    draft.captures = unique([...draft.captures, ...shown.captureKeys.map((key) => captureByKey.get(key)!)]);
  }

  // An action joins the Moment of the line that proposed it, with its result's captures.
  for (const action of day.actions) {
    const result = action.resultObservationId === null ? [] : capturesOf.get(action.resultObservationId) ?? [];
    const proposed = action.lineId === null ? undefined : momentOfLine.get(action.lineId);
    // An action whose result was heard or hidden goes, with the Moment it belongs to (above).
    if (excludedResult(action)) continue;
    if (action.lineId !== null && lineById.has(action.lineId) && (proposed === undefined || drafts.get(proposed)!.dropped)) continue;
    const momentId = proposed ?? startOwn(`action:${action.id}`, action.at, { kind: "result", captureKeys: result.map((capture) => capture.key) });
    const draft = drafts.get(momentId)!;
    const owner = action.mateId === null ? undefined : mateKey.get(action.mateId);
    const reason = action.outcomeReason ?? action.blockedReason;
    if (action.at > draft.endedAt) draft.endedAt = action.at;
    draft.actions.push({
      key: actionKey.get(action.id)!, storedId: action.id,
      ...(owner === undefined ? {} : { mateKey: owner }),
      asked: action.purpose,
      ...(action.lineId !== null && lineKey.has(action.lineId) ? { lineKey: lineKey.get(action.lineId)! } : {}),
      outcome: action.outcome ?? (action.approvalStatus === "approved" ? "no outcome yet" : action.approvalStatus),
      ...(reason === null ? {} : { reason }),
      resultCaptureKeys: result.map((capture) => capture.key),
    });
    draft.captures = unique([...draft.captures, ...result]);
  }

  // Captures in no Moment, such as readings nobody remarked on, form a Moment for each Observation they came from. The
  // captures of a Moment that was left out go with it: those it began with, its lines' and its actions' results.
  const placed = new Set([...drafts.values()].flatMap((draft) => draft.captures.map((capture) => capture.key)));
  for (const [lineId, momentId] of momentOfLine) {
    const line = lineById.get(lineId);
    if (line !== undefined && drafts.get(momentId)?.dropped === true) for (const capture of lineCaptures(line)) placed.add(capture.key);
  }
  for (const action of day.actions) {
    const momentId = action.lineId === null ? undefined : momentOfLine.get(action.lineId);
    if (momentId !== undefined && drafts.get(momentId)?.dropped === true && action.resultObservationId !== null) {
      for (const capture of capturesOf.get(action.resultObservationId) ?? []) placed.add(capture.key);
    }
  }
  // A lone capture (one no Thought, line or action took) joins the Moment it falls inside; failing that, the nearest Moment
  // that began up to MERGE_WINDOW_MS before it with something from the same device, or a Thought or line of the Mate whose
  // Body that device is. Only then is it a Moment of its own. So a still a camera took while its Mates talked about what it
  // saw shows with that talk, and a lone reading is not an episode of one card.
  const aliasOfMate = new Map(day.crew.flatMap((mate) => (mate.body === null ? [] : [[mateKey.get(mate.id)!, mate.body.alias] as const])));
  const talking = [...drafts.entries()].filter(([, draft]) => !draft.dropped && (draft.thoughts.length > 0 || draft.lines.length > 0));
  const homeOf = (capture: Capture): string | undefined => {
    const inside = talking.filter(([, draft]) => draft.startedAt <= capture.at && capture.at <= draft.endedAt)
      .sort(([, left], [, right]) => right.startedAt.localeCompare(left.startedAt))[0];
    if (inside !== undefined) return inside[0];
    const sameDevice = (draft: Draft) => draft.captures.some((held) => held.source === capture.source)
      || draft.thoughts.some((thought) => aliasOfMate.get(thought.mateKey) === capture.source)
      || draft.lines.some((line) => line.by.kind === "mate" && line.by.key !== undefined && aliasOfMate.get(line.by.key) === capture.source);
    return talking.filter(([, draft]) => draft.startedAt <= capture.at && Date.parse(capture.at) - Date.parse(draft.startedAt) <= MERGE_WINDOW_MS
      && sameDevice(draft))
      .sort(([, left], [, right]) => right.startedAt.localeCompare(left.startedAt))[0]?.[0];
  };
  for (const [observationId, own] of capturesOf) {
    const unplaced = own.filter((capture) => !placed.has(capture.key));
    if (unplaced.length === 0) continue;
    const home = homeOf(unplaced[0]!);
    if (home !== undefined) {
      const draft = drafts.get(home)!;
      draft.captures = unique([...draft.captures, ...unplaced]);
      continue;
    }
    const momentId = startOwn(`observation:${observationId}`, unplaced[0]!.at, { kind: "sensed", captureKeys: unplaced.map((capture) => capture.key) });
    drafts.get(momentId)!.captures.push(...unplaced);
  }

  const ordered = [...drafts.entries()]
    .filter(([, draft]) => !draft.dropped)
    .map(([momentId, draft]) => ({ momentId, draft, startedAt: earliest(draft) }))
    .sort((left, right) => left.startedAt.localeCompare(right.startedAt) || left.momentId.localeCompare(right.momentId));
  const moments: Moment[] = ordered.map(({ momentId, draft, startedAt }) => ({
    key: ids.short("k", momentId),
    startedAt,
    localTime: localTime(startedAt),
    began: draft.began,
    captures: [...draft.captures].sort((left, right) => left.at.localeCompare(right.at) || left.key.localeCompare(right.key)),
    thoughts: draft.thoughts,
    lines: draft.lines,
    actions: draft.actions,
  }));

  const previousEpisodes = day.previousEpisodes.map((episode): { episode: PreviousEpisode; media: DayMedia | null } => ({
    episode: {
      dayNumber: episode.dayNumber, title: episode.title, summary: episode.summary, openQuestions: episode.openQuestions,
      ...(episode.cover === null ? {} : {
        cover: {
          key: ids.short("c", `media:${episode.cover.id}`), kind: episode.cover.kind, storedId: episode.cover.id, observationId: "",
          at: episode.cover.capturedAt ?? "", localTime: episode.cover.capturedAt === null ? "" : localTime(episode.cover.capturedAt),
          source: `Day ${episode.dayNumber}`, text: episode.title,
        },
      }),
    },
    media: episode.cover,
  }));

  const base: DayMaterial = {
    world: {
      name: day.environment.name, description: day.environment.description, scenario: day.environment.scenario,
      timeZone: day.environment.timeZone, localDate: day.day.localDate, dayNumber: options.dayNumber,
    },
    crew,
    members,
    summaryAtStart: day.summaryAtStart,
    previousEpisodes: previousEpisodes.map((entry) => entry.episode),
    facts,
    beliefs,
    memories,
    moments,
    leftOut: null,
  };
  // Which Moments each Memory and Belief belongs with: one that cites, or is cited by, something a Moment holds.
  const citesOf = new Map(day.thoughts.map((thought) => [thought.id, thought.cites]));
  const heldBy = moments.map((moment) => ({
    key: moment.key,
    ids: new Set([
      ...moment.lines.map((line) => line.storedId), ...moment.captures.map((capture) => capture.observationId),
      ...moment.thoughts.flatMap((thought) => citesOf.get(thought.storedId) ?? []),
    ]),
  }));
  const sourcesOf = new Map([...day.memories, ...day.beliefs].map((item) => [item.id, [...item.observationIds, ...item.lineIds]]));
  const related = new Map([...memories, ...beliefs].map((item) => [item.key, heldBy
    .filter((moment) => moment.ids.has(item.storedId) || (sourcesOf.get(item.storedId) ?? []).some((id) => moment.ids.has(id)))
    .map((moment) => moment.key)]));
  // How new each Memory and Belief is: a Memory by when it was kept, a Belief by when it changed or formed, and a Belief
  // with neither by its place in the continuity, below any with a time.
  const time = (iso: string | null) => (iso === null ? Number.NaN : Date.parse(iso));
  const newest = new Map<string, number>([
    ...memories.map((memory): [string, number] => [memory.key, time(day.memories.find((item) => item.id === memory.storedId)?.createdAt ?? null)]),
    ...beliefs.map((belief): [string, number] => {
      const index = day.beliefs.findIndex((item) => item.id === belief.storedId);
      const stored = day.beliefs[index];
      const at = time(stored?.changedAt ?? stored?.formedAt ?? null);
      return [belief.key, Number.isNaN(at) ? -1e15 + index : at];
    }),
  ].map(([key, value]) => [key, Number.isNaN(value) ? -1e15 : value]));
  const budgeted = withinBudget(base, options.budget ?? DAY_MATERIAL_BUDGET, related, newest);
  if (budgeted.moments.length === 0 && moments.length > 0) {
    return { kind: "insufficient", reason: budgeted.leftOut?.reason ?? "Nothing of the day fit the Episode_Writer's budget.", material: budgeted };
  }

  // Only now is any media fetched: that of the captures kept, and the earlier episodes' covers.
  const paths = new Map<string, string>();
  const fetch = async (media: DayMedia) => {
    if (!paths.has(media.id)) paths.set(media.id, await options.fetchMedia(media));
    return paths.get(media.id)!;
  };
  const withPath = async (capture: Capture, media: DayMedia | undefined): Promise<Capture> =>
    (capture.kind === "reading" || media === undefined ? capture : { ...capture, mediaPath: await fetch(media) });
  const material: DayMaterial = {
    ...budgeted,
    moments: await Promise.all(budgeted.moments.map(async (moment) => ({
      ...moment,
      captures: await Promise.all(moment.captures.map((capture) => withPath(capture, mediaOf.get(capture.storedId)))),
    }))),
    // The earlier episodes the budget kept, each with its cover fetched.
    previousEpisodes: await Promise.all(budgeted.previousEpisodes.map(async (episode) => {
      const media = previousEpisodes.find((entry) => entry.episode.dayNumber === episode.dayNumber)?.media ?? null;
      return episode.cover === undefined || media === null ? episode : { ...episode, cover: await withPath(episode.cover, media) };
    })),
  };

  const visuals = new Set(material.moments.flatMap((moment) => moment.captures.map((capture) => capture.key))).size;
  return visuals >= MIN_VISUAL_ITEMS
    ? { kind: "ready", material }
    : {
        kind: "insufficient",
        reason: visuals === 0
          ? "Nothing was captured that day: no stills, clips, or readings."
          : `Only ${visuals} captured item that day; an episode needs at least ${MIN_VISUAL_ITEMS}.`,
        material,
      };
}

/** What the Episode_Writer is never sent: local file paths and stored ids. It names everything by its short key. */
const NOT_SHOWN = new Set(["mediaPath", "storedId", "observationId", "mateId", "memberId"]);

/** A stored id's shape, wherever it appears in words: a uuid. */
const STORED_ID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/giu;

/**
 * The Day_Material as the Episode_Writer is sent it: everything but local file paths and stored ids. The id fields are
 * dropped by name, and any uuid left in free text (a note that quotes one) is replaced, in one pass over the JSON.
 */
export function shownMaterial(material: DayMaterial): unknown {
  const strip = (value: unknown): unknown => (Array.isArray(value) ? value.map(strip)
    : value !== null && typeof value === "object"
      ? Object.fromEntries(Object.entries(value).filter(([key]) => !NOT_SHOWN.has(key)).map(([key, item]) => [key, strip(item)]))
      : value);
  return JSON.parse(JSON.stringify(strip(material)).replace(STORED_ID, "[id]"));
}

/** What the budget keeps first, when the day's other parts alone are over it: their trims, in order. */
type Trim = Readonly<{ what: string; apply: (material: DayMaterial) => DayMaterial }>;

/**
 * Keeps the Day_Material within the budget (Requirement 1.6). The day's fixed parts (the World, Crew, members, facts,
 * earlier episodes and the summary) are counted first; if they alone are over, the summary goes, then the oldest earlier
 * episodes, then the facts that no longer hold, each named in `leftOut.trimmed`. Moments come next: whole ones, ranked by
 * having an action, then a still or clip, then the most important Thought, then the most lines, the earlier first on a tie,
 * kept from the top until the next would not fit. Memories and Beliefs fill what room is left: first those that belong with
 * a kept Moment (`related`, by item key), then those kept or changed that day, then the newest (`newest`, by item key,
 * larger is newer), ties by kind and key. A Memory or Belief never pushes out a Moment. When no Moment fits at all,
 * `leftOut` says so and assembleDay skips the day.
 */
export function withinBudget(
  material: DayMaterial, budget: number, related: ReadonlyMap<string, readonly string[]> = new Map(),
  newest: ReadonlyMap<string, number> = new Map(),
): DayMaterial {
  const size = (value: unknown) => JSON.stringify(value).length;
  if (size(shownMaterial(material)) <= budget) return material;
  const longest = { moments: material.moments.length, memories: material.memories.length, beliefs: material.beliefs.length };
  // The note of what was left out counts too, at its longest.
  const note = (trimmed: readonly string[]) => ({ ...longest, trimmed, reason: leftOutReason(longest, trimmed) });
  const fixedSize = (fixed: DayMaterial, trimmed: readonly string[]) =>
    size(shownMaterial({ ...fixed, moments: [], memories: [], beliefs: [], leftOut: note(trimmed) }));

  // The day's fixed parts first; trimmed only when they alone are over.
  const trims: Trim[] = [
    ...(material.summaryAtStart === "" ? [] : [{ what: "the World summary as it stood when the day began", apply: (fixed: DayMaterial) => ({ ...fixed, summaryAtStart: "" }) }]),
    ...material.previousEpisodes.map((episode): Trim => ({
      what: `earlier episode Day ${episode.dayNumber}`,
      apply: (fixed) => ({ ...fixed, previousEpisodes: fixed.previousEpisodes.filter((item) => item.dayNumber !== episode.dayNumber) }),
    })),
    ...material.facts.filter((fact) => !fact.holds).map((fact): Trim => ({
      what: `fact ${fact.key}, which no longer holds`, apply: (fixed) => ({ ...fixed, facts: fixed.facts.filter((item) => item.key !== fact.key) }),
    })),
  ];
  let fixed = material;
  const trimmed: string[] = [];
  for (const trim of trims) {
    if (fixedSize(fixed, trimmed) <= budget) break;
    fixed = trim.apply(fixed);
    trimmed.push(trim.what);
  }

  const rank = (moment: Moment) => [
    moment.actions.length > 0 ? 1 : 0,
    moment.captures.some((capture) => capture.kind !== "reading") ? 1 : 0,
    Math.max(0, ...moment.thoughts.map((thought) => thought.importance)),
    moment.lines.length,
  ];
  const ranked = material.moments.map((moment, index) => ({ moment, index, rank: rank(moment) })).sort((left, right) => {
    for (let at = 0; at < left.rank.length; at += 1) {
      if (left.rank[at] !== right.rank[at]) return right.rank[at]! - left.rank[at]!;
    }
    return left.index - right.index;
  });
  const empty: DayMaterial = { ...fixed, moments: [], memories: [], beliefs: [], leftOut: null };
  // Each item adds its JSON and a comma.
  const costOf = (part: Partial<DayMaterial>) => size(shownMaterial({ ...empty, ...part })) - size(shownMaterial(empty)) + 1;
  let used = fixedSize(fixed, trimmed);
  const kept = new Set<number>();
  for (const { moment, index } of ranked) {
    const cost = costOf({ moments: [moment] });
    if (used + cost > budget) break;
    used += cost;
    kept.add(index);
  }
  const keptMoments = new Set(material.moments.filter((_, index) => kept.has(index)).map((moment) => moment.key));
  const belongs = (key: string) => (related.get(key) ?? []).some((moment) => keptMoments.has(moment));
  type Item = Readonly<{ kind: "memory" | "belief"; key: string; today: boolean }>;
  const items: Item[] = [
    ...material.memories.map((memory) => ({ kind: "memory" as const, key: memory.key, today: memory.keptToday })),
    ...material.beliefs.map((belief) => ({ kind: "belief" as const, key: belief.key, today: belief.changedToday })),
  ];
  const age = (item: Item) => newest.get(item.key) ?? Number.NEGATIVE_INFINITY;
  items.sort((left, right) => Number(belongs(right.key)) - Number(belongs(left.key)) || Number(right.today) - Number(left.today)
    || (age(right) === age(left) ? 0 : age(right) > age(left) ? 1 : -1)
    || left.kind.localeCompare(right.kind) || left.key.localeCompare(right.key, "en", { numeric: true }));
  const keptItems = new Set<string>();
  if (keptMoments.size > 0) {
    for (const item of items) {
      const cost = item.kind === "memory"
        ? costOf({ memories: material.memories.filter((memory) => memory.key === item.key) })
        : costOf({ beliefs: material.beliefs.filter((belief) => belief.key === item.key) });
      if (used + cost > budget) continue;
      used += cost;
      keptItems.add(item.key);
    }
  }
  const memories = material.memories.filter((memory) => keptItems.has(memory.key));
  const beliefs = material.beliefs.filter((belief) => keptItems.has(belief.key));
  const counts = {
    moments: material.moments.length - keptMoments.size,
    memories: material.memories.length - memories.length,
    beliefs: material.beliefs.length - beliefs.length,
  };
  return {
    ...fixed,
    moments: material.moments.filter((_, index) => kept.has(index)),
    memories,
    beliefs,
    leftOut: { ...counts, trimmed, reason: leftOutReason(counts, trimmed, keptMoments.size === 0 && material.moments.length > 0) },
  };
}

function leftOutReason(counts: Readonly<{ moments: number; memories: number; beliefs: number }>, trimmed: readonly string[], none = false): string {
  if (none) {
    return "Nothing of the day fit: the World, its Crew, facts and earlier episodes alone fill the Episode_Writer's budget"
      + `${trimmed.length > 0 ? `, even without ${trimmed.join(", ")}` : ""}, so every Moment was left out.`;
  }
  return `The day was more than the Episode_Writer can take at once, so ${counts.moments} whole Moments, ${counts.memories} Memories `
    + `and ${counts.beliefs} Beliefs were left out${trimmed.length > 0 ? `, and so were ${trimmed.join(", ")}` : ""}. Moments were kept `
    + "first: those with an action, then a still or clip, then the most important Thoughts, then the most lines. Memories and "
    + "Beliefs filled what room was left, those of a kept Moment first.";
}

const READING_PATTERN = /temp|humid|pressure|lux|light|battery|co2|wind|rain|noise|motion|pixels|percent/iu;

/** Numeric facts that read well on screen, e.g. temperature or humidity. */
export function readingsOf(fact: Record<string, unknown>): { label: string; value: string; unit?: string }[] {
  const listed = Array.isArray(fact.facts)
    ? fact.facts.flatMap((entry) => (isRecord(entry) && typeof entry.name === "string" ? [entry] : []))
    : Object.entries(fact).map(([name, value]) => ({ name, value }));
  return listed.flatMap((entry) => {
    const value = (entry as { value?: unknown }).value;
    const name = String((entry as { name: unknown }).name);
    if (typeof value !== "number" || !Number.isFinite(value) || !READING_PATTERN.test(name)) return [];
    const unit = (entry as { unit?: unknown }).unit;
    return [{
      label: humanize(name),
      value: Number.isInteger(value) ? String(value) : value.toFixed(1),
      ...(typeof unit === "string" ? { unit } : {}),
    }];
  }).slice(0, 4);
}

function crewProfile(profile: Readonly<Record<string, unknown>>): CrewProfile {
  const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
  const list = (value: unknown) => (Array.isArray(value) ? value.flatMap((item) => (typeof item === "string" && item.trim() ? [item.trim()] : [])) : []);
  // A profile written before `background` folds in its lens, concerns and facts, as the Mate page does.
  const background = text(profile.background)
    || [text(profile.lens), ...list(profile.recurringConcerns), ...list(profile.establishedFacts)].filter(Boolean).join(" ");
  return {
    identity: text(profile.identitySummary),
    traits: list(profile.personalityTraits),
    voice: text(profile.voice),
    background,
    sampleLines: list(profile.sampleLines),
  };
}

function bodyText(body: DayRecords["crew"][number]["body"]): string {
  if (body === null) return "";
  const senses = body.capabilities.filter((capability) => capability.kind === "read" || capability.kind === "query");
  const does = body.capabilities.filter((capability) => capability.kind !== "read" && capability.kind !== "query");
  const named = (items: typeof senses) => items.map((capability) => capability.summary).join("; ");
  return [
    `${body.alias}.`,
    ...(senses.length > 0 ? [`Senses: ${named(senses)}.`] : []),
    ...(does.length > 0 ? [`Does: ${named(does)}.`] : []),
  ].join(" ");
}

function earliest(draft: Draft): string {
  return [draft.startedAt, ...draft.captures.map((capture) => capture.at)].filter(Boolean).sort()[0]!;
}

function unique(captures: readonly Capture[]): Capture[] {
  const seen = new Set<string>();
  return captures.filter((capture) => (seen.has(capture.key) ? false : (seen.add(capture.key), true)));
}

function humanize(name: string): string {
  const words = name.replace(/([a-z])([A-Z])/gu, "$1 $2").replaceAll("_", " ").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
