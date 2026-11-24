/**
 * A Mate knows its Body: one Capability_Brief for each capability of a Mate's own Body, built only from the registry
 * entry and the stored state of that device (Requirement 1). Nothing here knows a device model, a Mate or a World: the
 * words a Mate is given are its entries' own, and the limit sentences below are the platform's, the same for every Body.
 */
import { actionLabel, actsWithoutAPerson, BOUNDED_MOVEMENT_CAPABILITY, DEFAULT_USE_INTERVAL_SECONDS, forMate, NO_APPROVAL_VERBS, SPEAK_VERB, type ActionEntry, type Risk } from "@dead-reckoning/domain";

import type { Ability, ImageSenseFacing } from "./channel.js";

/** A capability of a Mate's own Body, as the Channel reads it: its registry entry's words and its stored state. */
export type BodyCapability = Readonly<{
  name: string;
  kind: string;
  summary: string;
  status: "available" | "unavailable" | "unverified";
  facing?: string;
  action?: ActionEntry;
  purpose?: string;
  reachesAs?: string;
  /** False when the owner has it Off; absent means On. */
  ownerEnabled?: boolean;
  /** Its registry entry says it moves the Body through space (verbs "moves" without "sees"). */
  travels?: boolean;
  /** A Mate learns its own Body: for a physical action, what can go wrong when it runs. Absent means `high`. */
  risk?: Risk;
  /**
   * A Mate learns its own Body: how many Body_Facts this Mate holds about this capability of its Body now. Absent means
   * none. Below LEARNING_FACTS, a use for itself is a Learning_Use; at none, an action it may explore is Unexplored.
   */
  bodyFacts?: number;
  /**
   * A Mate knows its Body (Requirement 1.7): its latest reading, as one plain sentence with how old it is, worked out by
   * the caller from the stored reading; absent when it has none to give (none yet, an event too old, or it is Off).
   */
  latest?: string;
}>;

/** What else limits a Body's capabilities now, from what the Channel already loads. */
export type BodyNow = Readonly<{
  /**
   * The World is live and inside its operating hours: a tested action, and any action whose Risk is none or low, runs
   * without anyone approving it.
   */
  actsOnItsOwn: boolean;
  /** One of the Body's actions is waiting for a person or running. */
  busy: boolean;
  /** The speaker's state, when the Body has one: the owner's switch, its check, and quiet hours. */
  speech?: Readonly<{ speakEnabled: boolean; speakWorking: boolean; quietNow: boolean }> | null;
  /** This Mate's For_Itself uses in the last hour, by capability name, newest first. */
  uses: readonly Readonly<{ capability: string; at: string }>[];
  /** Now, in milliseconds. */
  now: number;
}>;

/** The limit sentences, in the platform's words (design, section 3). */
export const LIMITS = Object.freeze({
  notWorking: "It is not working now.",
  /** An action nobody has tried yet: not broken, only untested, so a person approves it first. */
  untried: "It has not been tried yet, so a person approves it first.",
  /** A Mate learns its own Body: an untried action whose Risk is none or low, which the Mate tries for itself. */
  explore: "It has not been tried yet: use it for yourself to learn what it does.",
  /** A Mate learns its own Body: a none or low Risk action whose last run failed, which the Mate may try again. */
  retry: "Its last run failed: try it again for yourself to see whether it works now.",
  /** The same, for an action a Mate cannot use for itself (it returns nothing, or it moves the Body). */
  exploreByTrying: "It has not been tried yet: try it to learn what it does.",
  retryByTrying: "Its last run failed: try it again to see whether it works now.",
  off: "It is off.",
  approval: "It runs only once a person approves it.",
  quiet: "It is quiet hours, so nothing is said aloud now.",
  busy: "Your Body is busy with another action.",
  /** Used For_Itself less than its interval ago. */
  recent: (ago: number, wait: number) => `You used it ${ago} seconds ago; you can again in ${wait} seconds.`,
});

/**
 * A Mate learns its own Body (Requirement 4.4): a use for itself of a none or low Risk action the Mate holds fewer
 * Body_Facts about than this is a Learning_Use, which `useInterval` does not hold back. app.mark_for_itself holds the
 * same number and the same Risk rule.
 */
export const LEARNING_FACTS = 3;

/**
 * Bounded movement is the platform's own capability (each model gives only its policy), so its words are the platform's,
 * the same for every Body that can steer itself: what it is, how steps are written, and what it is for.
 */
export const STEERING = Object.freeze({
  what: "Steer your Body yourself, step by step: a straight step goes forward or in reverse by a distance, and a turn step turns left or right by a headingChange, each at a speed. mate.movement gives the units and your limits.",
  purpose: "Explore and go where you choose: move a little, look at the new picture, and decide your next move. Afterwards your Body goes back to its dock on its own.",
});

/** The most words one Capability_Brief's own text may take (Requirement 1.6). */
export const BRIEF_WORDS = 60;
/** Past this many Capability_Briefs, the owner's actions are left out first, then senses that do not work. */
export const BRIEF_COUNT = 12;

const IMAGE_SENSE = /frame-observation$/u;
const FACINGS: readonly string[] = ["forward", "rear", "left", "right", "up", "down"];

/** A Mate's own Body, brief by brief: its senses, the actions it may use, and the actions only the owner uses. */
export type BodyBriefs = Readonly<{ senses: readonly Ability[]; actions: readonly Ability[]; others: readonly Ability[] }>;

/**
 * Every Capability_Brief of one Body, in order (senses, then actions, then the owner's), within the budget. Each says
 * what the capability is, what it is for, how the Mate uses it, and what limits it now.
 */
export function capabilityBriefs(capabilities: readonly BodyCapability[], now: BodyNow): BodyBriefs {
  const senses: Ability[] = [];
  const actions: Ability[] = [];
  const others: Ability[] = [];
  for (const capability of capabilities) {
    const working = capability.status === "available";
    const notWorking = working ? [] : [LIMITS.notWorking];
    const purpose = capability.purpose === undefined ? {} : { purpose: capability.purpose };
    if (capability.kind === "read" || capability.kind === "query") {
      // A sense that is Off is told as off, with no reading.
      const off = capability.ownerEnabled === false;
      // A Mate learns its own Body: a sense carries its id, as an action does, so what the Mate learns can name it.
      senses.push(fit({
        what: capability.summary, working, id: capability.name, ...purpose,
        ...(!off && capability.latest !== undefined ? { latest: capability.latest } : {}),
        ...(capability.reachesAs === undefined ? {} : { reachesAs: capability.reachesAs }),
        ...(IMAGE_SENSE.test(capability.name) ? { takesPictures: true } : {}),
        ...(typeof capability.facing === "string" && FACINGS.includes(capability.facing) ? { facing: capability.facing as ImageSenseFacing } : {}),
        use: "automatic", limits: [...notWorking, ...(off ? [LIMITS.off] : [])],
      }));
      continue;
    }
    if (capability.kind !== "physical_action") continue;
    const entry = capability.action;
    // Steering has no registry words of its own unless a model gives them: then it gets the platform's.
    const steering = capability.name === BOUNDED_MOVEMENT_CAPABILITY;
    const steeringWords = steering && capability.purpose === undefined ? STEERING : null;
    const off = capability.ownerEnabled === false ? [LIMITS.off] : [];
    if (entry?.do === SPEAK_VERB) {
      // The speaker: the Mate says its own words through it (Say_Aloud), never by proposing it.
      const speech = now.speech ?? null;
      const speakWorking = working && (speech === null || speech.speakWorking);
      actions.push(fit({
        what: entry.does ?? capability.summary, working: speakWorking, ...purpose, use: "yourself", sayAloud: true,
        limits: [
          ...(speakWorking ? [] : [LIMITS.notWorking]),
          ...(off.length > 0 || (speech !== null && !speech.speakEnabled) ? [LIMITS.off] : []),
          ...(speech?.quietNow === true ? [LIMITS.quiet] : []),
        ],
      }));
      continue;
    }
    // An action that has not been tried yet is not broken: only one that was tried and failed is "not working".
    const untried = capability.status === "unverified";
    const usable = working || untried;
    const actionLimits = untried ? [LIMITS.untried] : notWorking;
    if (!forMate(entry)) {
      others.push(fit({ what: entry?.does ?? capability.summary, working: usable, ...purpose, use: "owner_only", limits: [...actionLimits, ...off] }));
      continue;
    }
    const noApproval = entry !== undefined && NO_APPROVAL_VERBS.includes(entry.do);
    // An action that moves the Body is never used for itself: people see movement in the Channel.
    const gives = entry !== undefined && entry.returns !== "nothing" && capability.travels !== true && capability.name !== BOUNDED_MOVEMENT_CAPABILITY;
    // A Mate learns its own Body: while the World acts on its own, an action whose Risk is none or low runs whatever its
    // status, so an untried one is the Mate's to explore and a failed one its to try again; neither waits for a person.
    // Otherwise (a high action, or a World that does not act on its own) today's limits hold (Requirement 2.5).
    const explores = now.actsOnItsOwn && actsWithoutAPerson(capability.risk ?? "high");
    const limitsNow = !explores ? actionLimits
      : untried ? [gives ? LIMITS.explore : LIMITS.exploreByTrying]
        : working ? [] : [gives ? LIMITS.retry : LIMITS.retryByTrying];
    // A Mate learns its own Body: a use for itself of a none or low Risk action while it holds fewer than LEARNING_FACTS
    // facts about it is a Learning_Use, which its interval does not hold back (Requirement 4.4); a high one keeps its
    // interval. Unexplored: one it may explore (none or low Risk, In use, giving something back) and holds nothing about
    // yet (Requirement 4.1).
    const learning = gives && (capability.bodyFacts ?? 0) < LEARNING_FACTS && actsWithoutAPerson(capability.risk ?? "high");
    const unexplored = gives && capability.ownerEnabled !== false && (capability.bodyFacts ?? 0) === 0
      && actsWithoutAPerson(capability.risk ?? "high");
    const recent = gives && !learning ? recentUse(capability, now) : null;
    actions.push(fit({
      what: steeringWords?.what ?? entry?.does ?? capability.summary, working: explores || usable, id: capability.name,
      ...(steeringWords === null ? purpose : { purpose: steeringWords.purpose }), use: "propose",
      ...(noApproval ? { noApproval: true } : {}),
      ...(entry === undefined ? {} : {
        label: actionLabel({ name: capability.name, summary: capability.summary, action: entry }),
        settings: entry.settings ?? {},
        returns: entry.returns,
        ...(entry.within === undefined ? {} : { within: entry.within }),
      }),
      ...(gives ? { forItself: true } : {}),
      ...(unexplored ? { unexplored: true } : {}),
      limits: [
        ...limitsNow, ...off,
        // Untried, it says so itself; a tested action, or any none or low one, runs on its own only in a live World
        // inside its hours.
        ...(noApproval || explores || untried || (now.actsOnItsOwn && working) ? [] : [LIMITS.approval]),
        ...(now.busy ? [LIMITS.busy] : []),
        ...(recent === null ? [] : [recent]),
      ],
    }));
  }
  return withinCount(senses, actions, others);
}

/** "You used it N seconds ago; you can again in M seconds." while its last For_Itself use is inside its interval. */
function recentUse(capability: BodyCapability, now: BodyNow): string | null {
  const wait = typeof capability.action?.useInterval === "number" ? capability.action.useInterval : DEFAULT_USE_INTERVAL_SECONDS;
  const last = now.uses.find((use) => use.capability === capability.name);
  if (last === undefined) return null;
  const ago = Math.max(0, Math.floor((now.now - Date.parse(last.at)) / 1_000));
  return ago >= wait ? null : LIMITS.recent(ago, Math.max(1, wait - ago));
}

/** Words in a piece of text. */
function words(text: string | undefined): number {
  return text === undefined ? 0 : text.split(/\s+/u).filter((word) => word !== "").length;
}

/** The first sentence of a text, or the text itself when it has one sentence. */
function firstSentence(text: string): string {
  const match = /^.*?[.!?](?=\s|$)/u.exec(text);
  return match === null ? text : match[0];
}

/** How many words a brief's own text takes: what it is, what it is for, how it reaches the Mate, and its limits. */
export function briefWords(ability: Ability): number {
  return words(ability.what) + words(ability.purpose) + words(ability.reachesAs) + words(ability.latest)
    + (ability.limits ?? []).reduce((sum, limit) => sum + words(limit), 0);
}

/**
 * Keeps one brief within BRIEF_WORDS: first `what`, then `purpose`, is cut to its first sentence. The limits are
 * never cut: a limit is real, and the Mate must be told it.
 */
function fit(ability: Ability): Ability {
  let fitted = ability;
  if (briefWords(fitted) > BRIEF_WORDS) fitted = { ...fitted, what: firstSentence(fitted.what) };
  if (briefWords(fitted) > BRIEF_WORDS && fitted.purpose !== undefined) fitted = { ...fitted, purpose: firstSentence(fitted.purpose) };
  if (briefWords(fitted) > BRIEF_WORDS && fitted.latest !== undefined) fitted = { ...fitted, latest: cutWords(fitted.latest, Math.max(8, BRIEF_WORDS - (briefWords(fitted) - words(fitted.latest)))) };
  return fitted;
}

/** The first `count` words of a text, with an ellipsis when it is cut. */
function cutWords(text: string, count: number): string {
  const all = text.split(/\s+/u).filter((word) => word !== "");
  return all.length <= count ? text : `${all.slice(0, count).join(" ")}…`;
}

/** Past BRIEF_COUNT briefs, the owner's actions are left out first, then senses that do not work. */
function withinCount(senses: Ability[], actions: Ability[], others: Ability[]): BodyBriefs {
  const total = () => senses.length + actions.length + others.length;
  let kept = others;
  if (total() > BRIEF_COUNT) kept = [];
  let keptSenses = senses;
  if (keptSenses.length + actions.length + kept.length > BRIEF_COUNT) {
    const excess = keptSenses.length + actions.length + kept.length - BRIEF_COUNT;
    const notWorking = keptSenses.filter((sense) => !sense.working).slice(-excess);
    keptSenses = keptSenses.filter((sense) => !notWorking.includes(sense));
  }
  return { senses: keptSenses, actions, others: kept };
}
