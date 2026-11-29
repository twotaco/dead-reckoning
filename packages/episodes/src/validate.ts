import { shotSeconds } from "./timing.js";
import { PARTS, type Capture, type DayMaterial, type DayStory, type EpisodePlan } from "./types.js";

/** The shortest and longest an episode may be, in seconds (Requirement 7.1). */
export const MIN_EPISODE_SECONDS = 20;
export const MAX_EPISODE_SECONDS = 60;
/** The Line_Limit: the most words a line may have. The instructions ask for 4 to 14. */
export const MAX_LINE_WORDS = 24;
export const MAX_LINE_SENTENCES = 2;
/** The most Moments a Day_Story may name as carrying it. */
export const MAX_STORY_MOMENTS = 3;

const CARD_PARTS = new Set(["title", "end_card"]);

/** What one short key of the Day_Material names, for the checks and the writer's schemas. */
export type KeyedItem =
  | Readonly<{ kind: "moment" }>
  | Readonly<{ kind: "capture"; capture: Capture; cover: boolean }>
  | Readonly<{ kind: "line"; by: "mate" | "member" | "director" | "card"; speaker?: string; text: string; captureKeys: readonly string[];
      momentCaptures: readonly string[] }>
  | Readonly<{ kind: "thought"; mateKey: string; spoke: boolean; text: string; momentCaptureKeys: readonly string[]; momentCaptures: readonly string[] }>
  | Readonly<{ kind: "action" }>
  | Readonly<{ kind: "fact" }>
  | Readonly<{ kind: "belief"; mateKey: string; changedToday: boolean; text: string }>
  | Readonly<{ kind: "memory"; mateKey: string; keptToday: boolean; text: string }>;

/** Every key of the Day_Material, and what it names. */
export function dayKeys(material: DayMaterial): Map<string, KeyedItem> {
  const keys = new Map<string, KeyedItem>();
  for (const moment of material.moments) {
    keys.set(moment.key, { kind: "moment" });
    for (const capture of moment.captures) keys.set(capture.key, { kind: "capture", capture, cover: false });
    const momentCaptures = moment.captures.map((capture) => capture.key);
    for (const line of moment.lines) {
      keys.set(line.key, { kind: "line", by: line.by.kind, ...(line.by.key === undefined ? {} : { speaker: line.by.key }), text: line.text,
        captureKeys: line.captureKeys, momentCaptures });
    }
    for (const thought of moment.thoughts) {
      keys.set(thought.key, { kind: "thought", mateKey: thought.mateKey, spoke: thought.spoke, text: thought.text,
        momentCaptureKeys: moment.began.captureKeys, momentCaptures });
    }
    for (const action of moment.actions) keys.set(action.key, { kind: "action" });
  }
  for (const episode of material.previousEpisodes) {
    if (episode.cover !== undefined) keys.set(episode.cover.key, { kind: "capture", capture: episode.cover, cover: true });
  }
  for (const fact of material.facts) keys.set(fact.key, { kind: "fact" });
  for (const belief of material.beliefs) {
    keys.set(belief.key, { kind: "belief", mateKey: belief.mateKey, changedToday: belief.changedToday, text: `${belief.summary} ${belief.before ?? ""}` });
  }
  for (const memory of material.memories) {
    keys.set(memory.key, { kind: "memory", mateKey: memory.mateKey, keptToday: memory.keptToday, text: `${memory.account} ${memory.take}` });
  }
  return keys;
}

/** The keys a Day_Story or an Open_Question may cite: any record of the day, but not an earlier episode's cover. */
export function citableKeys(material: DayMaterial): string[] {
  return [...dayKeys(material)].filter(([, item]) => !(item.kind === "capture" && item.cover)).map(([key]) => key);
}

/** The parts that tell what settled the day and what changed or is still open. */
export const CLOSING_PARTS: ReadonlySet<string> = new Set(["settled", "close"]);

/** What a part of the script may show and cite: captures, and lines and Thoughts as sources. */
export type Scope = Readonly<{ captures: Set<string>; lines: Set<string> }>;

/**
 * What the script may use once the Day_Story has chosen its Moments: their captures, and their lines and Thoughts as
 * sources. The settled and close parts may also use what the story's `changed` and `open` items cite: a cited line or
 * Thought, a cited capture, and the captures of the Moments those come from. Memories, Beliefs and earlier episodes'
 * covers stay open to every part. A story with no Moments leaves the whole day open (null).
 */
export function chosenScope(material: DayMaterial, story: DayStory): Readonly<{ moments: Scope; closing: Scope }> | null {
  const chosen = new Set(story.moments.map((moment) => moment.momentKey));
  const moments = material.moments.filter((moment) => chosen.has(moment.key));
  if (moments.length === 0) return null;
  const scopeOf = (from: typeof moments): Scope => ({
    captures: new Set(from.flatMap((moment) => moment.captures.map((capture) => capture.key))),
    lines: new Set(from.flatMap((moment) => [...moment.lines.map((line) => line.key), ...moment.thoughts.map((thought) => thought.key)])),
  });
  const base = scopeOf(moments);
  const cited = new Set([...story.changed, ...story.open].flatMap((item) => item.cites));
  const closing: Scope = { captures: new Set(base.captures), lines: new Set(base.lines) };
  for (const moment of material.moments) {
    const items = [...moment.lines, ...moment.thoughts].filter((item) => cited.has(item.key));
    for (const item of items) closing.lines.add(item.key);
    const shows = moment.captures.filter((capture) => cited.has(capture.key));
    for (const capture of shows) closing.captures.add(capture.key);
    if (cited.has(moment.key) || items.length > 0) for (const capture of moment.captures) closing.captures.add(capture.key);
  }
  return { moments: base, closing };
}


/** A Line_Source of a Mate: its own line or Thought of the day, a Memory it kept that day, or a Belief formed or changed that day. */
export function isLineSourceOf(item: KeyedItem | undefined, mateKey: string): boolean {
  if (item === undefined) return false;
  switch (item.kind) {
    case "line": return item.by === "mate" && item.speaker === mateKey;
    case "thought": return item.mateKey === mateKey;
    case "memory": return item.mateKey === mateKey && item.keptToday;
    case "belief": return item.mateKey === mateKey && item.changedToday;
    default: return false;
  }
}

const NUMBER_WORDS: Readonly<Record<string, number>> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30,
  forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, hundred: 100,
};

/**
 * The numbers a text states, as values: digits ("61", "06:40" gives 6 and 40, "7.5"), and number words from zero to a
 * hundred, joined ("sixty-one", "sixty one") or not ("a hundred", "one hundred").
 */
export function numbersIn(text: string): Set<number> {
  const found = new Set<number>();
  for (const match of text.matchAll(/\d+(?:\.\d+)?/gu)) found.add(Number(match[0]));
  const words = text.toLowerCase().match(/[a-z]+/gu) ?? [];
  for (let at = 0; at < words.length; at += 1) {
    const value = NUMBER_WORDS[words[at]!];
    if (value === undefined) continue;
    const next = NUMBER_WORDS[words[at + 1] ?? ""];
    if (value >= 20 && value < 100 && value % 10 === 0 && next !== undefined && next > 0 && next < 10) {
      found.add(value + next);
      at += 1;
    } else if (value === 1 && words[at + 1] === "hundred") {
      found.add(100);
      at += 1;
    } else {
      found.add(value);
    }
  }
  return found;
}

const STOPWORDS = new Set(("the a an and or but of to in on at by for with from into onto over under up down out off is are was were be been "
  + "being am it its it's this that these those there here then than so as if not no nor too very just only also all any some "
  + "i me my mine we us our you your he him his she her they them their what which who whom whose when where why how do does did "
  + "done have has had can could will would shall should may might must about again more most much many such own same now one "
  + "get got let like still yet even ever never").split(" "));

/** The content words of a text: lower case, no stopwords, a plural's s dropped. */
export function contentWords(text: string): Set<string> {
  return new Set((text.toLowerCase().match(/[\p{L}]+/gu) ?? []).filter((word) => word.length > 2 && !STOPWORDS.has(word))
    .map((word) => (word.length > 3 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word)));
}

/** A line's words with whitespace and punctuation trimmed from both ends, for comparing a member's words. */
function trimmed(text: string): string {
  return text.trim().replace(/^[\s\p{P}]+|[\s\p{P}]+$/gu, "");
}

/** A label that marks a line as opinion or fiction, at its start or in brackets (Requirement 4.7). */
const FICTION_LABEL = /^\s*[[(]?\s*(?:opinion|fiction|fictional|satire|parody|just a story|dramati[sz]ed|not real|for fun)\b|[[(]\s*(?:opinion|fiction|fictional|satire|parody|just a story|dramati[sz]ed|not real|for fun)\b[^)\]]*[)\]]/iu;

/** A clock time such as 06:40 or 7:15: never voiced, since the shot's stamp shows the time. */
const CLOCK_TIME = /\b(?:[01]?\d|2[0-3]):[0-5]\d\b/u;

/** Words in a line. */
export function wordCount(line: string): number {
  return line.trim() === "" ? 0 : line.trim().split(/\s+/u).length;
}

/** Sentences in a line: runs of words ended by ., ! or ? (or the end of the line). */
export function sentenceCount(line: string): number {
  return line.split(/[.!?…]+(?:["'”’)\]]*)(?=\s|$)/u).filter((part) => /[\p{L}\p{N}]/u.test(part)).length;
}

/**
 * The problems with a Day_Story, or an empty list (Requirements 3.1, 3.7, 7.1). A story with a throughline names one to
 * three of the day's Moments, each citing records of the day; every change and open thread cites one too. A story that
 * says the day has no throughline needs no Moments.
 */
export function validateDayStory(story: DayStory, material: DayMaterial): string[] {
  const problems: string[] = [];
  const keys = dayKeys(material);
  const citable = new Set(citableKeys(material));
  const crew = new Set(material.crew.map((mate) => mate.key));
  const checkCites = (where: string, cites: readonly string[]) => {
    if (cites.length === 0) problems.push(`${where} cites nothing; cite the keys of the records it rests on (lines l…, Thoughts t…, captures c…).`);
    for (const key of cites) if (!citable.has(key)) problems.push(`${where} cites ${key}, which is not in the day's material; cite only keys you were given.`);
  };
  if (story.noThroughline) {
    if (story.throughline.trim() !== "") problems.push("The Day_Story says noThroughline but has a throughline; empty the throughline, or set noThroughline to false.");
  } else {
    if (story.throughline.trim() === "") problems.push("The Day_Story's throughline is empty; write one, or set noThroughline to true if the day has none.");
    if (story.moments.length === 0) problems.push("The Day_Story has a throughline but names no Moment; name one to three Moments (k…) that carry it.");
  }
  // Every shot but the cards shows a capture of the chosen Moments, so a day with anything to show chooses one that has it.
  const pictured = new Set(material.moments.filter((moment) => moment.captures.length > 0).map((moment) => moment.key));
  if (pictured.size > 0 && story.moments.length > 0 && !story.moments.some((moment) => pictured.has(moment.momentKey))) {
    problems.push(`None of the chosen Moments has a capture to show, so no shot could show anything; choose at least one of ${[...pictured].join(", ")}.`);
  }
  if (story.moments.length > MAX_STORY_MOMENTS) problems.push(`The Day_Story names ${story.moments.length} Moments; keep the ${MAX_STORY_MOMENTS} that carry the throughline best.`);
  story.moments.forEach((moment, index) => {
    if (keys.get(moment.momentKey)?.kind !== "moment") problems.push(`Story moment ${index + 1} names ${moment.momentKey}, which is not a Moment of the day; use a Moment key (k…).`);
    checkCites(`Story moment ${index + 1} (${moment.momentKey})`, moment.cites);
  });
  for (const key of story.centre) if (!crew.has(key)) problems.push(`The centre names ${key}, which is not a Mate of the Crew; use the keys of the crew (m…).`);
  story.changed.forEach((item, index) => checkCites(`What changed ${index + 1}`, item.cites));
  story.open.forEach((item, index) => checkCites(`What is open ${index + 1}`, item.cites));
  return problems;
}

/**
 * The problems with an Episode_Plan, or an empty list (Requirement 7.1). The same rules for every World (7.3): parts in
 * the Episode_Shape's order; every shot but the title and end cards shows a capture of the day, or an earlier episode's
 * cover for "previously"; every spoken line is a Mate's, from its own Line_Sources, marked as a Thought when it cites an
 * unsaid one; a member's words are text only, from that member's own line; a line about a picture shows that picture;
 * lines within the Line_Limit; the Day_Story and the Open_Questions cite the day; 20 to 60 seconds in all.
 */
export function validateEpisodePlan(plan: EpisodePlan, material: DayMaterial, story: DayStory = plan.story): string[] {
  const problems: string[] = [...validateDayStory(story, material)];
  const keys = dayKeys(material);
  const citable = new Set(citableKeys(material));
  const crew = new Set(material.crew.map((mate) => mate.key));
  const members = new Set(material.members.map((member) => member.key));
  const scope = chosenScope(material, story);
  if (plan.title.trim() === "") problems.push("The title is empty; give the episode a title of 2 to 6 words.");
  if (plan.shots.length === 0) problems.push("The plan has no shots; write the episode's shots.");
  plan.openQuestions.forEach((question, index) => {
    if (question.cites.length === 0) problems.push(`Open question ${index + 1} cites nothing; cite the keys of what left it open.`);
    for (const key of question.cites) if (!citable.has(key)) problems.push(`Open question ${index + 1} cites ${key}, which is not in the day's material; cite only keys you were given.`);
  });

  let lastPart = -1;
  let total = 0;
  plan.shots.forEach((shot, index) => {
    const at = `Shot ${index + 1} (${shot.part})`;
    const partIndex = PARTS.indexOf(shot.part);
    if (partIndex < 0) problems.push(`${at} has an unknown part; use one of ${PARTS.join(", ")}.`);
    else if (partIndex < lastPart) problems.push(`${at} comes after a later part; put the shots in the episode's order (${PARTS.join(", ")}), moving this one earlier or changing its part.`);
    lastPart = Math.max(lastPart, partIndex);

    // What is on screen.
    const shown = shot.captureKey === "" ? undefined : keys.get(shot.captureKey);
    const capture = shown?.kind === "capture" ? shown : undefined;
    if (CARD_PARTS.has(shot.part)) {
      if (shot.captureKey !== "") problems.push(`${at} shows ${shot.captureKey}, but a title or end card shows no capture; leave its captureKey empty.`);
    } else if (capture === undefined) {
      problems.push(`${at} shows ${shot.captureKey || "nothing"}; every shot but the title and end cards shows a capture (c…) of the day.`);
    } else if (shot.part === "previously" && !capture.cover) {
      problems.push(`${at} shows ${shot.captureKey}, but a "previously" shot shows an earlier episode's cover; use the cover's key, or change the part.`);
    } else if (shot.part !== "previously" && capture.cover) {
      problems.push(`${at} shows an earlier episode's cover (${shot.captureKey}); only a "previously" shot shows one, so show a capture of today.`);
    } else if (!capture.cover && scope !== null && !(CLOSING_PARTS.has(shot.part) ? scope.closing : scope.moments).captures.has(capture.capture.key)) {
      problems.push(`${at} shows ${capture.capture.key}, which is not a capture of the Moments the Day_Story chose${CLOSING_PARTS.has(shot.part) ? " or of what its changed and open items cite" : ""}; show one of those.`);
    }

    // Who speaks, and from what.
    const words = wordCount(shot.line);
    const sources = shot.sources.map((key) => ({ key, item: keys.get(key) }));
    for (const source of sources) {
      if (source.item === undefined) problems.push(`${at} cites ${source.key}, which is not in the day's material; cite only keys you were given.`);
      else if ((source.item.kind === "line" || source.item.kind === "thought") && scope !== null
        && !(CLOSING_PARTS.has(shot.part) ? scope.closing : scope.moments).lines.has(source.key)) {
        problems.push(`${at} cites ${source.key}, which is not a line or Thought of the Moments the Day_Story chose${CLOSING_PARTS.has(shot.part) ? " or of what its changed and open items cite" : ""}; cite one of those, or a Memory or Belief.`);
      }
    }
    if (shot.kind === "none") {
      if (words > 0 || shot.speaker !== "" || shot.sources.length > 0) problems.push(`${at} has kind none but a line, speaker or sources; empty them, or give the line a kind and its sources.`);
    } else if (shot.kind === "said" || shot.kind === "thought") {
      if (!crew.has(shot.speaker)) problems.push(`${at} is spoken by ${shot.speaker || "nobody"}, who is not a Mate of the Crew; give it a Mate's key (m…), or make a member's words member_text.`);
      if (words === 0) problems.push(`${at} has a speaker but no line; write the line, or make the shot kind none.`);
      if (shot.sources.length === 0) problems.push(`${at} cites no source; cite the speaker's own line, Thought, Memory kept today or Belief changed today that the line comes from.`);
      for (const source of sources) {
        if (source.item !== undefined && !isLineSourceOf(source.item, shot.speaker)) {
          problems.push(`${at} cites ${source.key}, which is not ${shot.speaker}'s own line, Thought, Memory kept today or Belief changed today; cite the speaker's own, or give the line to whoever said or thought it.`);
        }
      }
      // A Thought is shown as a thought: a said line cites the line the Thought became, never the Thought.
      if (shot.kind === "said" && sources.some((source) => source.item?.kind === "thought")) {
        problems.push(`${at} is marked said but cites a Thought; mark it thought, or keep it said and cite the Mate's line (l…) instead of the Thought.`);
      }
      // Only a Thought is shown as thinking: a line from what a Mate said is never labelled as its thought.
      if (shot.kind === "thought" && !sources.some((source) => source.item?.kind === "thought")) {
        problems.push(`${at} is marked thought but cites no Thought; cite the Mate's Thought (t…), or mark it said and cite their line (l…).`);
      }
      // Nothing its sources do not hold: every number in the line is in them, and it shares a word with them.
      const told = sources.flatMap((source) => (source.item !== undefined && "text" in source.item ? [source.item.text] : [])).join(" ");
      if (words > 0 && told !== "") {
        const held = numbersIn(told);
        const added = [...numbersIn(shot.line)].filter((value) => !held.has(value));
        if (added.length > 0) problems.push(`${at} says ${added.join(", ")}, which its sources do not; use only the numbers its sources state, or cite the source that states it.`);
        const shared = contentWords(told);
        if (![...contentWords(shot.line)].some((word) => shared.has(word))) problems.push(`${at} shares no word with its sources, so it does not say what they say; keep their words for things, or cite the source the line comes from.`);
      }
      if (FICTION_LABEL.test(shot.line)) problems.push(`${at} carries a label such as opinion or fiction; take the label out.`);
      if (CLOCK_TIME.test(shot.line)) problems.push(`${at} says a clock time; the shot's stamp shows the time, so take the time out of the line.`);
      // A line about a picture shows that picture.
      if (capture !== undefined && capture.capture.kind !== "reading") {
        const pictures = new Set(sources.flatMap((source) => (source.item?.kind === "line" ? source.item.captureKeys
          : source.item?.kind === "thought" ? source.item.momentCaptureKeys : []))
          .filter((key) => { const item = keys.get(key); return item?.kind === "capture" && item.capture.kind !== "reading"; }));
        if (pictures.size > 0 && !pictures.has(capture.capture.key)) {
          problems.push(`${at} shows ${capture.capture.key}, but its line is about ${[...pictures].join(" or ")}; show that picture.`);
        }
      }
    } else if (shot.kind === "member_text") {
      if (!members.has(shot.speaker)) problems.push(`${at} is member_text from ${shot.speaker || "nobody"}, who is not a member; give it the member's key (y…), or make it a Mate's said line.`);
      const only = sources.length === 1 ? sources[0]!.item : undefined;
      if (only?.kind !== "line" || only.by !== "member" || only.speaker !== shot.speaker) {
        problems.push(`${at} is member_text but does not cite exactly one line of that member; cite only the member's own line (l…).`);
      } else if (trimmed(shot.line) === "" || !only.text.includes(trimmed(shot.line))) {
        problems.push(`${at} rewords the member's line; show their own words as they wrote them, or a part of them.`);
      }
    } else {
      problems.push(`${at} has an unknown kind; use said, thought, member_text or none.`);
    }
    // Every captured shot with a line shows a capture of its sources' Moments, when they have any: a line about the deer is
    // never shown over the battery's card. Sources in a Moment with no capture, and Memories and Beliefs, leave it open.
    if (capture !== undefined && !capture.cover && shot.kind !== "none") {
      const own = new Set(sources.flatMap((source) => (source.item?.kind === "line" || source.item?.kind === "thought" ? source.item.momentCaptures : [])));
      if (own.size > 0 && !own.has(capture.capture.key)) {
        problems.push(`${at} shows ${capture.capture.key}, but its sources are of a Moment that shows ${[...own].join(" or ")}; show one of those.`);
      }
    }
    if (shot.kind !== "member_text" && members.has(shot.speaker)) problems.push(`${at} gives a member's words a voice; make it member_text.`);
    if (words > MAX_LINE_WORDS) problems.push(`${at} has ${words} words; shorten it to ${MAX_LINE_WORDS} at most (4 to 14 is best).`);
    if (sentenceCount(shot.line) > MAX_LINE_SENTENCES) problems.push(`${at} has more than ${MAX_LINE_SENTENCES} sentences; cut it to ${MAX_LINE_SENTENCES} at most.`);
    if (!(shot.seconds > 0)) problems.push(`${at} has no length; give it seconds above 0.`);
    // The length is estimated as the render times it: a voiced line by its words, a member's words as long as they take to read.
    total += shotSeconds(shot);
  });

  const count = (part: string) => plan.shots.filter((shot) => shot.part === part).length;
  if (plan.shots.length > 0) {
    if (count("title") !== 1) problems.push(`The plan has ${count("title")} title cards; keep exactly one, after the hook.`);
    if (count("end_card") !== 1) problems.push(`The plan has ${count("end_card")} end cards; keep exactly one, as the last shot.`);
    if (count("hook") > 1) problems.push(`The plan has ${count("hook")} hooks; keep one at most, the first shot.`);
    if (plan.shots.at(-1)!.part !== "end_card") problems.push("The last shot is not the end card; end with one end card.");
  }
  if (plan.shots.length > 0 && (total < MIN_EPISODE_SECONDS || total > MAX_EPISODE_SECONDS)) {
    problems.push(`The shots come to about ${total.toFixed(1)}s as rendered; ${total > MAX_EPISODE_SECONDS ? "drop shots or shorten lines" : "add shots or lines"} to land between ${MIN_EPISODE_SECONDS} and ${MAX_EPISODE_SECONDS}s.`);
  }
  return problems;
}
