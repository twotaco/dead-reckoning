import {
  ACTIVE_MEMORIES_MAX,
  activeMemoryCount,
  applyConsolidation,
  checkDecisionSources,
  checkFactSources,
  givenDecisions,
  givenFacts,
  checkPeople,
  consolidationDue,
  consolidationView,
  checkSources,
  continuityForSave,
  stampBeliefs,
  chooseSpeaker,
  MOMENT_CAP,
  evaluateTrigger,
  judgedCapability,
  recentJudged,
  readingAge,
  agoWords,
  scaleUrge,
  mergeDecision,
  type CheckedDecision,
  type AccountLabel,
  type ExchangeRecords,
  isRetired,
  upgradeContinuity,
  proposeBoundedMovement,
  recall,
  withKinds,
  originsOf,
  type RecallSet,
  type RecallTurn,
  type CapabilityDeclaration,
  type ChannelLine,
  type ChannelModel,
  type MateThought,
  SILENT_SPEAKER_MARK,
  type MateTurn,
  isSilent,
  type OwnClip,
  type OwnReading,
  type ThoughtInput,
  type UrgeStep,
  URGE_STEPS,
  URGE_STEP_VALUES,
  type CrewMember,
  type InnerLife,
  type TurnInnerLife,
  type MateTurnInput,
  type BodyKnowledgeEntry,
  collectModelUsage,
  noteValidatorRescue,
  type ModelCallUsage,
  type Reflection,
  type TriggerJudgement,
  type TriggerSettings,
  inQuietHours,
  capabilityBriefs,
  type BodyBriefs,
  speechObjectKey,
  speechVoiceFor,
  voiceLatencyLine,
  spokenText,
  type SpeechService,
  bodyChangesOf,
  bodyChangeText,
  netBodyChanges,
  type SearchStepInput,
} from "@dead-reckoning/application";
import { randomUUID } from "node:crypto";
import type {
  ChannelCapability,
  ChannelMate,
  ChannelMessageRecord,
  ChannelObservation,
  ClaimedWork,
  DeviceActionSummary,
  ForItselfUse,
  MateSpeechState,
  ObservationRouting,
  PendingWorkKind,
  PerceivePayload,
  TenantRepositories,
  TenantTransactionRunner,
  VerifiedPrincipalContext,
} from "@dead-reckoning/postgres";
import {
  actionLabel, BOUNDED_MOVEMENT_CAPABILITY, classifyOutcome, DEVICE_TIME_UNKNOWN, OLD_READING_MINUTES, citedObservationIds, deviceReportOf, expectationOf, forMate, NO_APPROVAL_VERBS,
  SPEAK_VERB, type ActionOutcome, type CommandStatus, type EvidenceItem,
} from "@dead-reckoning/domain";
import { DeviceActionError, MovementCapabilityError, readTalkativeness, VoiceError } from "@dead-reckoning/postgres";

import { movementPolicyFor } from "./movement-capability.js";
import { LOOK_AGAIN, askPointer, asksToStop, groundLabels, movementFor } from "./movement-loop-view.js";
import { citedObservations, deliver, deliverMessage, lineText, platformPerceptionId, readingsTheLinesCover, receiversOf, untoldReadings } from "./perceptions.js";
import { socialWorkHandlers, type SocialWorkDependencies } from "./social-post-work.js";
import type { WorkHandler } from "./worker.js";

/**
 * The worker's log line for a chosen speaker whose turn came back with no line (a model can end its turn empty after a
 * Thought that wanted to speak): who, what it perceived, its Thought's urge and reason, how the model ended, and the start
 * of its answer. The scene eval counts these lines by SILENT_SPEAKER_MARK.
 */
export function silentSpeaker(name: string, turn: MateTurn, perceived: string, thought?: Readonly<{ urge: number; reason: string }>): string {
  const why = thought === undefined ? "" : ` Its Thought: urge ${thought.urge}, "${thought.reason}".`;
  const ended = turn.silence === undefined ? "" : ` The model ended with ${turn.silence.stopReason ?? "no stop reason"}; it answered ${JSON.stringify(turn.silence.answer)}.`;
  return `${name} ${SILENT_SPEAKER_MARK} about ${perceived}.${why}${ended}`;
}

/** The latest lines everyone sees word for word, after the World's running summary. */
const RECENT_LINES = 12;
/** How long after an exchange ends it is folded into the summary and reflected on. */
export const WRAP_UP_DELAY_MS = 45_000;
/** Fewer new lines than this since the summary, and the wrap-up waits for more. */
const WRAP_UP_MIN_LINES = 3;
/** A Heartbeat lets a conversation this recent carry on rather than starting another. */
const CONVERSATION_QUIET_MS = 120_000;
/** A failing step is retried by the worker this many times in all; the last attempt gives up on a Mate's Thought or line and goes on. */
export const MAX_ATTEMPTS = 3;
/** The newest lines the told-check reads for a member with no earlier message (the most `recent` returns). */
const TOLD_WINDOW = 200;
/** One page of lines after a member's previous message, and the most pages read. shortcut: past 10,000 lines after a member's previous line the newest are not read, so a reading cited only there may show as untold; upgrade if a World runs that long between one member's lines. */
const TOLD_WINDOW_PAGE = 500;
const TOLD_PAGES = 20;
/** Reads a private still so a Mate can look at what its own device captured. */
export interface StillReader {
  read(objectKey: string): Promise<Uint8Array | null>;
}

/** Where a spoken line's audio waits in the World's private storage until its Speak_Action ends (A board's voice). */
export interface SpeechAudioStore {
  put(objectKey: string, audio: Uint8Array): Promise<void>;
  delete(objectKey: string): Promise<void>;
}

/** A line posted longer ago than this is not said aloud: the room has moved on. */
export const SPEAK_FRESH_MS = 5 * 60_000;
/** When the worker first looks to delete a line's audio: just after its Speak_Action would have expired. */
const SPEECH_SWEEP_MS = 11 * 60_000;
/** A line still playing when the sweep looks is looked at again this much later, a few times. */
const SPEECH_SWEEP_AGAIN_MS = 5 * 60_000;
const SPEECH_SWEEPS = 6;

type Dependencies = Readonly<{
  runner: TenantTransactionRunner;
  model: ChannelModel;
  /** The current time, in milliseconds; the real clock unless a test plays a scene. */
  now?: () => number;
  stills?: StillReader;
  /** What sending a post to a social account needs; when given, the worker also sends, checks and renews. */
  social?: Omit<SocialWorkDependencies, "runner" | "log">;
  /** A board's voice: the World's speech service and where a line's audio waits. Without both, no line is said aloud. */
  speech?: SpeechService;
  speechAudio?: SpeechAudioStore;
  log?: (message: string) => void;
}>;

/**
 * Times the steps of one job, each from the end of the one before (A quick Channel, Requirement 1). The line it writes
 * names only steps and durations, never what was said.
 */
export function stepTimes(clock: () => number): { mark: (name: string, note?: string) => void; line: (prefix: string) => string } {
  let last = clock();
  const steps: string[] = [];
  return {
    mark(name, note = "") {
      const at = clock();
      steps.push(`${name} ${Math.round(at - last)}ms${note}`);
      last = at;
    },
    line: (prefix) => `${prefix}: ${steps.length === 0 ? "nothing timed" : steps.join(", ")}`,
  };
}

/** The worker's handlers for a living World: routing, Mate turns, the Director, and the Heartbeat. */
export function channelWorkHandlers(dependencies: Dependencies): Partial<Record<PendingWorkKind, WorkHandler>> {
  const { runner, model } = dependencies;
  const log = dependencies.log ?? (() => undefined);
  const now = dependencies.now ?? Date.now;

  /**
   * Makes one model call for a Mate (its id) or the Director (null) and records
   * what it cost, in its own transaction, even when the call fails. Only the
   * calls made inside this one are recorded here, so nothing is ever booked to
   * another job, Mate or World.
   */
  async function metered<T>(
    as: (operation: string) => VerifiedPrincipalContext,
    environmentId: string,
    mateId: string | null,
    call: () => Promise<T>,
    /** Also receives each call's usage, for a caller that keeps it with what the call produced. */
    calls: ModelCallUsage[] = [],
  ): Promise<T> {
    try {
      return await collectModelUsage(calls, call);
    } finally {
      for (const usage of calls) {
        await runner.run(as("character_write"), (repositories) =>
          repositories.events.insertModelUsageRecord(environmentId, {
            actorId: mateId, actorKind: mateId === null ? "director" : "mate", modelIdentifier: usage.modelId,
            inputTokens: usage.inputTokens, outputTokens: usage.outputTokens,
            elapsedMs: usage.elapsedMs, calledAt: new Date(),
          }),
        ).catch((error: unknown) =>
          log(`model usage wasn't recorded: ${error instanceof Error ? error.message : String(error)}`));
      }
    }
  }

  /**
   * Consolidates one Mate's memories. It reads the Mate, asks the model once, and saves what the model said with a
   * version check. If the Mate changed meanwhile (a wrap-up saved), it reads again and applies the same answer to what
   * is there now, once; then it gives up until the next trigger. Returns whether anything was saved.
   */
  async function consolidateMate(job: ClaimedWork, as: (operation: string) => VerifiedPrincipalContext, mateId: string): Promise<boolean> {
    const read = () => runner.run(as("character_write"), async (repositories) => ({
      mate: (await repositories.channel.crew(job.environmentId)).find((member) => member.id === mateId),
      direction: await repositories.channel.direction(job.environmentId),
    }));
    const first = await read();
    if (first.mate === undefined) return false;
    const view = consolidationView(first.mate.continuity);
    if (view.unconsolidated.length === 0 && view.memories.length < ACTIVE_MEMORIES_MAX) return false;
    const profile = first.mate.profile;
    const clock = worldClock(first.direction?.timeZone ?? "UTC");
    const consolidation = await metered(as, job.environmentId, mateId, () => model.consolidate({
      world: { name: first.direction?.name ?? "", description: first.direction?.description ?? "", now: clock(new Date(now()).toISOString()) },
      mate: {
        name: first.mate!.name,
        identitySummary: typeof profile.identitySummary === "string" ? profile.identitySummary : "",
        traits: strings(profile.personalityTraits),
        ...(typeof profile.voice === "string" ? { voice: profile.voice } : {}),
        ...(typeof profile.lens === "string" ? { lens: profile.lens } : {}),
        ...(typeof profile.background === "string" ? { background: profile.background } : {}),
      },
      memories: view.memories, unconsolidated: view.unconsolidated, beliefs: view.beliefs,
    }));
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const mate = attempt === 0 ? first.mate : (await read()).mate;
      if (mate === undefined) return false;
      const at = new Date(now());
      const applied = applyConsolidation(mate.continuity, consolidation, {
        at: at.toISOString(), newId: randomUUID, organizationId: job.organizationId, environmentId: job.environmentId, seenThrough: view.seenThrough,
      });
      const saved = await runner.run(as("character_write"), (repositories) =>
        repositories.channel.saveContinuity(job.environmentId, mateId, continuityForSave(stampBeliefs(mate.continuity, applied.continuity, at.toISOString()), at), mate.version));
      if (saved) return true;
    }
    log(`${first.mate.name}'s memories weren't consolidated: its profile kept changing`);
    return false;
  }

  /** A member who may approve asks a Mate's loop to stop: it ends and its waiting sequence is declined. */
  async function stopOnRequest(
    job: ClaimedWork, as: (operation: string) => VerifiedPrincipalContext, mate: ChannelMate, said: string, messageId: string,
  ): Promise<void> {
    if (mate.body === null || !asksToStop(said)) return;
    await runner.run(as("character_write"), (repositories) => repositories.deviceActions.stopLoop(job.environmentId, mate.body!.providerId, messageId))
      .catch((error: unknown) => {
        if (!(error instanceof DeviceActionError)) throw error;
        log(`${mate.name}'s loop wasn't stopped: ${error.message}`);
      });
  }

  /**
   * Posts a Mate's lines with what it was given, then makes the proposal it asked for, in its own transaction so a refused
   * proposal never costs the Mate its words. A Mate knows its Body: a turn may hold words said aloud (posted first, as
   * that Mate's line marked said aloud, and the only line queued to be spoken), a Channel line, both, or neither (a use
   * of an action for itself, which posts nothing). `afterPost` runs in the posting transaction, after the lines are
   * saved, with the last of them; it does not run when nothing is posted.
   */
  async function postTurn(
    job: ClaimedWork,
    as: (operation: string) => VerifiedPrincipalContext,
    input: Readonly<{
      scene: Scene; mate: ChannelMate; turn: MateTurn; wake: MateTurnInput["wake"]; askedIn: string | null;
      sensed: ChannelObservation | null; recalled: RecallSet; spoke: ModelCallUsage | undefined;
      /** The Moment the line belongs to, with its Mate lines so far (this one included), so a refusal note stays inside its cap. */
      moment?: Readonly<{ momentId: string; mateLines: number }>;
      /** The Observations the line cites; the sensed reading alone when not given. */
      observationIds?: readonly string[];
      /** Recorded with the last line, such as the Moment's cap. */
      record?: Readonly<Record<string, unknown>>;
      afterPost: (repositories: TenantRepositories, message: ChannelMessageRecord) => Promise<void>;
    }>,
  ): Promise<void> {
    const { scene, mate, turn, wake, askedIn, sensed, recalled, spoke } = input;
    const aloud = turn.sayAloud ?? null;
    const posted: ChannelMessageRecord[] = [];
    if (aloud !== null || turn.say !== null) {
      await runner.run(as("character_write"), async (repositories) => {
        const cited = input.observationIds ?? (sensed === null ? [] : [sensed.id]);
        if (aloud !== null) {
          // Said aloud: its own line, so the Channel stays the whole record, marked so it is never spoken a second time.
          posted.push(await repositories.channel.post({
            environmentId: job.environmentId,
            senderKind: "mate",
            senderMateId: mate.id,
            senderLabel: mate.name,
            addresseeMateIds: [],
            wakeReason: wake,
            body: aloud,
            observationIds: turn.say === null ? cited : [],
            mediaIds: [],
            request: { saidAloud: true, ...(turn.say === null ? input.record : {}) },
          }));
        }
        if (turn.say !== null) {
          posted.push(await repositories.channel.post({
            environmentId: job.environmentId,
            senderKind: "mate",
            senderMateId: mate.id,
            senderLabel: mate.name,
            addresseeMateIds: turn.addressMateIds,
            wakeReason: wake,
            body: turn.say,
            observationIds: cited,
            // The picture it sensed, then a clip of its own it chose to show (Camera detections with clips, Requirement 5.1).
            mediaIds: [...(turn.showImage && sensed !== null ? sensed.mediaIds.slice(0, 1) : []), ...(turn.clip === undefined ? [] : [turn.clip])],
            // What the Mate says the picture shows, for the other Mates and the Director; people see the picture itself.
            // It is that Mate's interpretation, stored and passed on as one, never as a record of what the picture holds.
            ...(turn.showImage && turn.picture !== null ? { request: { picture: turn.picture, pictureLabel: PICTURE_LABEL, ...input.record } } : input.record === undefined ? {} : { request: input.record }),
          }));
        }
        // What this Mate was given for the turn, kept with each line it said.
        for (const message of posted) {
          await repositories.events.insertTurnInputRecord(job.environmentId, {
            channelEntryId: message.id,
            mateId: mate.id,
            inputsJson: turnInputsJson(scene, mate, sensed, recalled),
            timing: spoke === undefined ? null : {
              model: spoke.modelId, inputTokens: spoke.inputTokens, outputTokens: spoke.outputTokens, elapsedMs: spoke.elapsedMs,
            },
          });
        }
        await input.afterPost(repositories, posted.at(-1)!);
      });
    }
    // Only the line said aloud is ever spoken (Requirement 4.1).
    const saidAloud = aloud === null ? undefined : posted[0];
    if (saidAloud !== undefined) await queueSpeaking(job, as, mate, saidAloud.id);
    if (turn.sayAloudRefused !== undefined) await tellUnsaid(job, as, mate, turn.sayAloudRefused);
    // What it learned about its own Body and the view it named, after its words and before its proposal, whose refusal may
    // end this turn early; a look it proposes now may already ask for the view it just named.
    await learnAndName(job, as, mate, turn, input.moment);
    // A Mate searches with its Body: starts a Search and proposes the first use in one transaction.
    if (turn.search !== undefined) {
      const { action, goal, first } = turn.search;
      try {
        await runner.run(as("character_write"), async (repositories) => {
          // A person's ask lets it run when the World isn't live or inside its hours, and covers each of its uses.
          const searchId = await repositories.deviceActions.startBodySearch(job.environmentId, mate.id, action, goal, first, askedIn);
          log(`${mate.name} started Search ${searchId} for "${goal}" using ${action}`);
        });
      } catch (error) {
        if (!(error instanceof DeviceActionError)) throw error;
        log(`${mate.name}'s search didn't start: ${error.message}`);
        await runner.run(as("character_write"), async (repositories) => {
          const told = { id: randomUUID(), kind: "result" as const, source: mate.body?.alias ?? mate.name, at: new Date(now()).toISOString(), from: "card" as const,
            summary: `Search for "${goal}" didn't start. ${error.message}` };
          if (input.moment === undefined) await deliver(repositories, job.environmentId, told, [mate.id]);
          else if (input.moment.mateLines < MOMENT_CAP) await deliver(repositories, job.environmentId, told, [mate.id], input.moment);
        });
      }
      return;
    }
    // The proposal goes with the Channel line, else with the line said aloud; a use for itself may have neither.
    const proposedIn: string | null = posted.at(-1)?.id ?? null;
    const reason = turn.say ?? aloud ?? "Used for itself, to find something out.";
    if (turn.propose !== null) {
      // Its own transaction, after the message is saved: a refused proposal never costs the Mate its words.
      // The database checks it's this Mate's own body, within bounds, and nothing else is waiting or running;
      // it approves it when an owner or operator asked, or when it is a tested action in a live World inside its hours.
      const proposal = turn.propose;
      const messageId = proposedIn;
      try {
        if (proposal.action === BOUNDED_MOVEMENT_CAPABILITY && proposal.endLoop === true && messageId !== null) {
          await runner.run(as("character_write"), (repositories) => repositories.deviceActions.endLoop(job.environmentId, mate.id, reason, messageId));
        } else if (proposal.action === BOUNDED_MOVEMENT_CAPABILITY && proposal.sequence !== undefined && messageId !== null) {
          const labels = groundLabels(scene.lines, sensed === null ? null : { id: sensed.id, summary: observationSummary(sensed) });
          // Readiness is read and the proposal stored in one transaction, so a disable cannot slip between them.
          const outcome = await runner.run(as("character_write"), (repositories) => proposeBoundedMovement({
            proposalInputs: (environmentId, mateId) => repositories.movementCapability.proposalInputs(environmentId, mateId),
            store: (record) => repositories.deviceActions.proposeBoundedMovement(record),
          }, movementPolicyFor, {
            environmentId: job.environmentId, mateId: mate.id, reason, channelMessageId: messageId,
            askedIn, sequence: proposal.sequence, newId: randomUUID,
            grounds: (proposal.grounds ?? []).map((id) => ({ id, label: labels.get(id) ?? id })),
            ...(proposal.intendedResult === undefined ? {} : { intendedResult: proposal.intendedResult }),
          }));
          if ("eligibleForApproval" in outcome) throw new DeviceActionError("invalid_input", outcome.reasons.join(" "));
        } else if (proposal.action !== BOUNDED_MOVEMENT_CAPABILITY) {
          await runner.run(as("character_write"), (repositories) => proposal.forItself === true
            ? repositories.deviceActions.propose(job.environmentId, mate.id, proposal.action, proposal.settings ?? {}, reason, messageId, askedIn, { forItself: true })
            : repositories.deviceActions.propose(job.environmentId, mate.id, proposal.action, proposal.settings ?? {}, reason, messageId, askedIn));
        }
      } catch (error) {
        if (!(error instanceof DeviceActionError) && !(error instanceof MovementCapabilityError)) throw error;
        log(`${mate.name}'s proposal wasn't recorded: ${error.message}`);
        // A loop that has used its budget is over; Safe Return Home takes the Body home when its last sequence ended.
        if (error instanceof DeviceActionError && error.code === "not_allowed" && /reached its limit/u.test(error.message) && mate.body !== null) {
          await runner.run(as("character_write"), (repositories) =>
            repositories.deviceActions.closeLoop(job.environmentId, mate.body!.providerId, "budget")).catch(() => undefined);
        }
        // Said in the Channel, so the owner sees why nothing happened, and kept so the Mate hears it next turn.
        const own = mate.body?.capabilities.find((capability) => capability.name === proposal.action);
        const what = actionLabel({ name: proposal.action, ...(own === undefined ? {} : { summary: own.summary, action: own.action }) },
          proposal.settings ?? {});
        // A use for itself is told to the Mate alone, as the result of its own action from its own device, and never shown
        // in the Channel. It is not addressed (not from the Director), so its Talkativeness holds it back like any reading,
        // and inside a Moment it counts toward the cap like any line.
        if (proposal.forItself === true) {
          await runner.run(as("character_write"), async (repositories) => {
            const told = { id: randomUUID(), kind: "result" as const, source: mate.body?.alias ?? mate.name, at: new Date(now()).toISOString(), from: "card" as const,
              summary: `${what} didn't go ahead. ${error.message}` };
            if (input.moment === undefined) await deliver(repositories, job.environmentId, told, [mate.id]);
            else if (input.moment.mateLines < MOMENT_CAP) await deliver(repositories, job.environmentId, told, [mate.id], input.moment);
          });
          return;
        }
        // It is also a Perception for the Mate it names: the result of its own action.
        await runner.run(as("character_write"), async (repositories) => {
          const note = await repositories.channel.post({
            environmentId: job.environmentId,
            senderKind: "director",
            senderLabel: "Director",
            addresseeMateIds: [mate.id],
            wakeReason: "none",
            body: `${mate.name}: ${what} didn't go ahead. ${error.message}`,
            request: { refused: { what, reason: error.message } },
          });
          // In the same Moment, so a Mate that proposes, is refused and proposes again meets the cap; at the cap, nobody hears it.
          if (input.moment === undefined) await deliverMessage(repositories, job.environmentId, note);
          else if (input.moment.mateLines < MOMENT_CAP) await deliverMessage(repositories, job.environmentId, note, input.moment);
        });
      }
    }
  }

  /**
   * A Mate learns its own Body: what it learned and the view it named in one step (a turn, or a Thought), each recorded in
   * its own transaction, so a refusal never costs it its words, its other fact or its proposal. Every refusal of the step
   * is told to the Mate alone in one Perception, as the result of its own action from its own device, the way a refused
   * use for itself is, and never shown in the Channel; inside a Moment it counts toward the cap like any line.
   */
  async function learnAndName(
    job: ClaimedWork, as: (operation: string) => VerifiedPrincipalContext, mate: ChannelMate,
    turn: Readonly<{ learned?: MateTurn["learned"]; saveView?: MateTurn["saveView"] }>,
    moment?: Readonly<{ momentId: string; mateLines: number }>,
  ): Promise<void> {
    const refused = [...await learnFrom(job, as, mate, turn), ...await nameViewFrom(job, as, mate, turn)];
    if (refused.length === 0) return;
    await runner.run(as("character_write"), async (repositories) => {
      const told = { id: randomUUID(), kind: "result" as const, source: mate.body?.alias ?? mate.name, at: new Date(now()).toISOString(), from: "card" as const,
        summary: refused.join(" ") };
      if (moment === undefined) await deliver(repositories, job.environmentId, told, [mate.id]);
      else if (moment.mateLines < MOMENT_CAP) await deliver(repositories, job.environmentId, told, [mate.id], moment);
    });
  }

  /**
   * A Mate learns its own Body: each thing it learned is recorded in its own transaction, so a refused fact never costs
   * it its other fact. Returns what to tell the Mate about each refusal.
   */
  async function learnFrom(
    job: ClaimedWork, as: (operation: string) => VerifiedPrincipalContext, mate: ChannelMate, turn: Readonly<{ learned?: MateTurn["learned"] }>,
  ): Promise<string[]> {
    const refused: string[] = [];
    for (const learned of turn.learned ?? []) {
      try {
        await runner.run(as("character_write"), (repositories) => repositories.deviceActions.learnBodyFact(job.environmentId, {
          mateId: mate.id, capability: learned.capability, fact: learned.fact, observationIds: learned.cites, replaces: learned.replaces ?? null,
        }));
      } catch (error) {
        if (!(error instanceof DeviceActionError)) throw error;
        log(`${mate.name} didn't keep what it learned about ${learned.capability}: ${error.message}`);
        const own = mate.body?.capabilities.find((capability) => capability.name === learned.capability);
        const what = actionLabel({ name: learned.capability, ...(own === undefined ? {} : { summary: own.summary, action: own.action }) }, {});
        refused.push(`What you learned about ${what} wasn't kept. ${error.message}`);
      }
    }
    return refused;
  }

  /**
   * A Mate learns its own Body (Requirement 5): the view a Mate named from a still of its own Body is saved in its own
   * transaction. Returns what to tell the Mate when it is refused (20 views, a name taken, a name too long, outside the
   * owner's range).
   */
  async function nameViewFrom(
    job: ClaimedWork, as: (operation: string) => VerifiedPrincipalContext, mate: ChannelMate, turn: Readonly<{ saveView?: MateTurn["saveView"] }>,
  ): Promise<string[]> {
    const view = turn.saveView;
    if (view === undefined) return [];
    try {
      await runner.run(as("character_write"), (repositories) => repositories.deviceActions.mateSaveView(job.environmentId, {
        mateId: mate.id, name: view.name, observationId: view.picture,
      }));
      return [];
    } catch (error) {
      if (!(error instanceof DeviceActionError)) throw error;
      log(`${mate.name} didn't name a view: ${error.message}`);
      return [`The view you named "${view.name.slice(0, 40)}" wasn't saved. ${error.message}`];
    }
  }

  /**
   * Mates Choose to Move (Requirement 4.12): after the turn a Look_Again gave its Mate, the loop must have its next move
   * waiting (or have ended). If it has neither (the model call failed, or the move was dropped or refused), the Mate gets
   * one more turn on the same Look_Again, with its refusal in its input, before the Body's Idle_Timeout sends it home. Only
   * once per Look_Again: the retry is a mate_turn, which never retries itself.
   */
  async function keepLoopGoing(job: ClaimedWork, as: (operation: string) => VerifiedPrincipalContext, mate: ChannelMate,
    look: ChannelObservation): Promise<void> {
    const providerId = mate.body?.providerId;
    if (providerId === undefined) return;
    await runner.run(as("character_write"), async (repositories) => {
      if (await repositories.deviceActions.openLoop(job.environmentId, providerId) === null) return;
      const waiting = (await repositories.deviceActions.latest(job.environmentId)).some((action) =>
        action.providerId === providerId && action.capability === BOUNDED_MOVEMENT_CAPABILITY && action.finishedAt === null
        && (action.approvalStatus === "pending" || action.approvalStatus === "approved"));
      if (waiting) return;
      log(`${mate.name}'s turn after ${look.id} left its movement loop with no next move: one more turn`);
      await enqueue(repositories, job, "mate_turn", {
        mateId: mate.id, wake: "trigger", observationId: look.id, request: KEEP_MOVING_REQUEST,
      }, `keep-moving:${look.id}`);
    });
  }

  /**
   * A Mate learns its own Body (Requirement 4.3): on each heartbeat of a World that acts on its own, each Mate with an
   * Unexplored action it can explore now and none of its actions waiting or running is given one private Perception
   * naming one, inviting it to explore it, at most once in EXPLORE_INVITATION_HOURS. It comes from the platform: no
   * Channel line is posted and no other Mate receives it. Like the Director's pointer it is addressed to that Mate (its
   * Urge is not scaled) and is given as the turn's request, which the Mate may ignore. The invitation is claimed in the
   * database (`app.claim_explore_invitation`) in the same transaction it is delivered in, so a retried heartbeat, or two
   * at once, invites once. It runs whether or not the Director's own heartbeat goes ahead.
   */
  async function inviteToExplore(
    job: ClaimedWork, as: (operation: string) => VerifiedPrincipalContext,
    scene: Readonly<{ crew: readonly ChannelMate[]; actions: readonly DeviceActionSummary[]; actsOnItsOwn: boolean; now: number }>,
  ): Promise<void> {
    if (explorations({ ...scene, uses: [] }).size === 0) return;
    await runner.run(as("character_write"), async (repositories) => {
      // Its uses for itself this hour, read only when some Mate may be invited: an action explored 10 times is spent.
      const invited = explorations({ ...scene, uses: await repositories.deviceActions.forItselfUses(job.environmentId) });
      for (const [mateId, action] of invited) {
        const mate = scene.crew.find((member) => member.id === mateId)!;
        // Never in the middle of an outing: exploring there took a Mate away from its next move (2026-11-24).
        if (mate.body !== null && await repositories.deviceActions.openLoop(job.environmentId, mate.body.providerId) !== null) continue;
        if (!await repositories.deviceActions.claimExploreInvitation(job.environmentId, mateId)) continue;
        await deliver(repositories, job.environmentId, {
          id: platformPerceptionId("explore", job.id, mateId), kind: "told", source: mate.body?.alias ?? mate.name,
          summary: exploreInvitation(action.label), at: new Date(now()).toISOString(), from: "director",
        }, [mateId], undefined, true);
        log(`heartbeat in ${job.environmentId}: invited ${mate.name} to explore ${action.id}`);
      }
    });
  }

  /**
   * A Mate knows its Body: words its speaker did not say are told to the Mate in its next turn (as `myRefusal`), and
   * shown in the Channel so the owner sees why, but they wake no one: nothing new happened in the room.
   */
  async function tellUnsaid(job: ClaimedWork, as: (operation: string) => VerifiedPrincipalContext, mate: Readonly<{ id: string; name: string }>, reason: string): Promise<void> {
    await runner.run(as("character_write"), (repositories) => repositories.channel.post({
      environmentId: job.environmentId,
      senderKind: "director",
      senderLabel: "Director",
      addresseeMateIds: [mate.id],
      wakeReason: "none",
      body: `${mate.name}: ${UNSAID} didn't go ahead. ${reason}`,
      request: { refused: { what: UNSAID, reason } },
    })).catch((error: unknown) => log(`${mate.name} wasn't told its words weren't said aloud: ${error instanceof Error ? error.name : "unknown"}`));
  }

  /**
   * A board's voice: once a Mate's line is posted, it is said aloud at once, in the same turn, so the board does not wait
   * behind the next Mate's turn in the queue. Only a Mate whose Body has a speaker is spoken for. An unexpected failure
   * leaves one `speak` job to try again (keyed by the line, and a line already queued is never queued twice); nothing here
   * ever touches the line or fails the turn.
   */
  async function queueSpeaking(job: ClaimedWork, as: (operation: string) => VerifiedPrincipalContext, mate: ChannelMate, messageId: string): Promise<void> {
    if (!(mate.body?.capabilities ?? []).some((capability) => capability.action?.do === SPEAK_VERB)) return;
    // Without the speech service and the audio store no line is said aloud, so there is nothing to do or try again.
    if (dependencies.speech === undefined || dependencies.speechAudio === undefined) return;
    try {
      await sayLineAloud(job, as, messageId);
      return;
    } catch (error) {
      // Only the error's name: its message could carry the words.
      log(`${mate.name}'s line ${messageId} wasn't said aloud at once (${error instanceof Error ? error.name : "unknown"}); it will be tried again.`);
    }
    try {
      await runner.run(as("character_write"), (repositories) => repositories.pendingWork.enqueue({
        environmentId: job.environmentId, kind: "speak", payload: { messageId }, dedupeKey: `speak:${messageId}`,
      }));
    } catch (error) {
      log(`${mate.name}'s line ${messageId} wasn't queued to be said aloud: ${error instanceof Error ? error.name : "unknown"}`);
    }
  }

  /**
   * A Mate's posted line becomes a Speak_Action on its own Body, or nothing. A refusal its limits explain is told to the
   * Mate; any other failure is thrown, for the caller to try again. The text and the audio are never logged.
   */
  async function sayLineAloud(job: ClaimedWork, as: (operation: string) => VerifiedPrincipalContext, messageId: string): Promise<void> {
    const { speech, speechAudio } = dependencies;
    if (speech === undefined || speechAudio === undefined || messageId === "") return;
    const line = await runner.run(as("character_write"), (repositories) => repositories.voice.spokenLine(job.environmentId, messageId));
    // A Mate knows its Body: only words a Mate chose to say aloud are ever spoken, and only on its own Body.
    if (line === null || line.senderKind !== "mate" || line.mateId === null || line.providerId === null || !line.saidAloud) return;
    // A line is said aloud once: already queued (in its turn, or by an earlier try), there is nothing more to do or tell.
    if (line.queued) return;
    // Its limits changed since its turn: it is told in its next turn that its words were not said (Requirement 4.3).
    const unsaid = (reason: string) => tellUnsaid(job, as, { id: line.mateId!, name: line.mateName ?? "" }, reason);
    if (!line.speakEnabled) return unsaid("The owner has turned it off.");
    if (!line.speakWorking) return unsaid("It is not working now.");
    const at = new Date(now());
    if (at.getTime() - Date.parse(line.createdAt) > SPEAK_FRESH_MS) return unsaid("It waited too long; the room has moved on.");
    if (inQuietHours(at, line.settings, line.timeZone)) return unsaid("It is quiet hours, so nothing is said aloud now.");
    const words = spokenText(line.body);
    if (words === "") return;
    const started = now();
    const audio = await speech.synthesize(words, speechVoiceFor(line.speechVoice, speech.voices()));
    if (audio === null) {
      log(`Line ${messageId} wasn't said aloud: the speech service made no audio.`);
      return unsaid("The speech service made no audio.");
    }
    // How long the audio took to make, with no words (Requirement 7.1).
    log(`voice audio: line ${messageId} made in ${now() - started}ms`);
    const audioId = randomUUID();
    const objectKey = speechObjectKey(job.organizationId, job.environmentId, audioId);
    await speechAudio.put(objectKey, audio);
    try {
      const actionId = await runner.run(as("character_write"), async (repositories) => {
        const queued = await repositories.voice.queueSpeech({
          environmentId: job.environmentId, mateId: line.mateId!, audioId, bytes: audio.byteLength, lineId: messageId,
        });
        // Its audio is deleted once the action is over, whether a board played it or not.
        await repositories.pendingWork.enqueue({
          environmentId: job.environmentId, kind: "speak", payload: { sweep: queued, round: 0 },
          dedupeKey: `speak-sweep:${queued}:0`, runAfter: new Date(now() + SPEECH_SWEEP_MS),
        });
        return queued;
      });
      log(`Line ${messageId} is queued to be said aloud as ${actionId}.`);
    } catch (error) {
      await speechAudio.delete(objectKey);
      if (!(error instanceof VoiceError)) throw error;
      log(`Line ${messageId} wasn't said aloud: ${error.message}`);
      await unsaid(error.message);
    }
  }

  /** Deletes a spoken line's audio once its Speak_Action has finished, expired or been lost; otherwise looks again later. */
  async function sweepSpeech(job: ClaimedWork, as: (operation: string) => VerifiedPrincipalContext, actionId: string, round: number): Promise<void> {
    const store = dependencies.speechAudio;
    if (store === undefined) return;
    const state = await runner.run(as("character_write"), (repositories) => repositories.voice.speechState(job.environmentId, actionId));
    if (state === null) return;
    if (!state.done) {
      if (round + 1 >= SPEECH_SWEEPS) return;
      await runner.run(as("character_write"), (repositories) => repositories.pendingWork.enqueue({
        environmentId: job.environmentId, kind: "speak", payload: { sweep: actionId, round: round + 1 },
        dedupeKey: `speak-sweep:${actionId}:${round + 1}`, runAfter: new Date(now() + SPEECH_SWEEP_AGAIN_MS),
      }));
      return;
    }
    await store.delete(speechObjectKey(job.organizationId, job.environmentId, state.audioId));
  }

  return {
    ...(dependencies.social === undefined ? {} : socialWorkHandlers({ ...dependencies.social, runner, log })),

    // A board's voice: a line its turn could not say aloud at once is tried again here; and a line's audio is deleted
    // once its action is over. The text and the audio are never logged.
    speak: async (job, as) => {
      const sweep = text(job.payload.sweep);
      if (sweep !== "") {
        await sweepSpeech(job, as, sweep, typeof job.payload.round === "number" ? job.payload.round : 0);
        return;
      }
      await sayLineAloud(job, as, text(job.payload.messageId));
    },
    // One Perception: every Mate that receives it thinks, and the one that most wants to speak, if any, does.
    perceive: async (job, as) => {
      // How long each step took, so the logs show where a reply's time went (A quick Channel, Requirement 1).
      const steps = stepTimes(now);
      try {
      const { perception, receiverMateIds, momentId, mateLines, heartbeat } = job.payload as unknown as PerceivePayload;
      const lastAttempt = job.attempts >= MAX_ATTEMPTS;
      const scene = await runner.run(as("character_write"), async (repositories) => {
        const base = await loadScene(repositories, job.environmentId, perception.from === "reading" ? perception.id : null, now());
        const receivers = base.crew.filter((member) => receiverMateIds.includes(member.id));
        const loaded = {
          ...base,
          actions: await repositories.deviceActions.latest(job.environmentId),
          bodies: await bodyStates(repositories, job.environmentId, receivers),
          thoughts: await repositories.channel.thoughtsAbout(job.environmentId, perception.id),
        };
        const movements = new Map<string, Awaited<ReturnType<typeof movementFor>>>();
        const lastSaid = new Map<string, string | null>();
        // Camera detections with clips: each Mate's own Body's recent clips, for its Thought and its line alike.
        const clips = new Map<string, readonly OwnClip[]>();
        for (const mate of receivers) {
          movements.set(mate.id, await movementFor(repositories, job.environmentId, mate));
          lastSaid.set(mate.id, await repositories.channel.lastSaidBy(job.environmentId, mate.id));
          clips.set(mate.id, await ownClips(repositories, job.environmentId, mate, base));
        }
        // A member's line: whom it names (and, for readings they were not told, where their previous line stands).
        const member = perception.from === "member" ? await repositories.channel.memberMessageContext(job.environmentId, perception.id) : null;
        // What each Mate's own Body reported since that member's previous line. The Mate decides whether it answers anything.
        const own = new Map<string, readonly ChannelObservation[]>();
        if (member !== null) {
          const readings = new Map<string, readonly ChannelObservation[]>();
          for (const mate of receivers) {
            if (mate.body === null) continue;
            readings.set(mate.id, await repositories.channel.readingsBetween(
              job.environmentId, mate.body.providerId, member.previous?.at ?? null, perception.at));
          }
          // Leave out what the member was already told: a line after their previous one cites it, or it was posted as a card.
          // The told-check must see every line a reading could be cited by, whatever the readings window is: with a previous
          // line, read every line after it, a page at a time; with none, only the newest TOLD_WINDOW lines are read, so a
          // reading older than that window is left out rather than shown as untold.
          const after: ChannelMessageRecord[] = [];
          if ([...readings.values()].some((list) => list.length > 0)) {
            if (member.previous === null) after.push(...await repositories.channel.recent(job.environmentId, TOLD_WINDOW));
            else {
              let from = member.previous.sequence;
              for (let page = 0; page < TOLD_PAGES; page += 1) {
                const lines = await repositories.channel.since(job.environmentId, from, TOLD_WINDOW_PAGE);
                after.push(...lines);
                if (lines.length < TOLD_WINDOW_PAGE) break;
                from = lines[lines.length - 1]!.sequence;
              }
            }
          }
          for (const [mateId, list] of readings) {
            const judged = member.previous === null ? readingsTheLinesCover(list, after, TOLD_WINDOW) : list;
            own.set(mateId, untoldReadings(judged, after));
          }
        }
        // A picture shown in the Channel with this line: by another Mate (its line says what it showed) or by a member.
        // Given only with the line that carries it, and with who showed it.
        const said = perception.from === "mate" || perception.from === "member"
          ? loaded.messages.find((message) => message.id === perception.id) : undefined;
        const showsPicture = said !== undefined
          && (said.senderKind === "member" || (said.senderKind === "mate" && typeof said.request?.picture === "string"))
          && (said.mediaIds as readonly string[] | undefined ?? []).length > 0;
        const shownKey = showsPicture ? await repositories.channel.stillKey(job.environmentId, said.mediaIds) : null;
        const shownBy = shownKey === null ? null : said!.senderLabel;
        return { ...loaded, receivers, movements, lastSaid, clips, member, own, shownKey, shownBy };
      });
      steps.mark("scene");
      // Someone already spoke for this Perception (a retry): no one speaks twice from one Perception.
      if (scene.thoughts.some((thought) => thought.spoke)) return;
      if (perception.from === "member") {
        for (const mate of scene.receivers) await stopOnRequest(job, as, mate, perception.summary, perception.id);
      }

      // Every Mate that has no Thought yet thinks, at the same time; a Mate that already has one is skipped.
      const had = new Set(scene.thoughts.map((thought) => thought.mateId));
      // Whom the line names, from a member or from another Mate: each named Mate's Thought is told it was spoken to.
      const spokenToIds = scene.member?.addresseeMateIds
        ?? (perception.from === "mate" ? scene.messages.find((message) => message.id === perception.id)?.addresseeMateIds : undefined) ?? [];
      const thinking = await Promise.all(scene.receivers.filter((mate) => !had.has(mate.id)).map(async (mate) => {
        try {
          const sensed = sensedBy(scene, mate);
          // Its own Body's picture, or one another Mate has shown in the Channel; never one that has not been shown.
          const own = sensed !== null && scene.stillKey !== null;
          const shown = own ? scene.stillKey : scene.shownKey;
          const image = shown !== null && dependencies.stills ? await dependencies.stills.read(shown) : null;
          const recalled = recall(mate.continuity, sceneRecallTurn(now(), scene, mate, sensed));
          const thought = await metered(as, job.environmentId, mate.id, () => model.think(thoughtInput(scene, mate, recalled, perception, image, {
            ...(!own && image !== null && scene.shownBy !== null ? { shownBy: scene.shownBy } : {}),
            movement: scene.movements.get(mate.id), lastSaid: scene.lastSaid.get(mate.id) ?? null,
            spokenTo: spokenToIds.includes(mate.id),
            unreported: ownReadings(scene, mate),
            clips: scene.clips.get(mate.id) ?? [],
          })));
          return { mate, thought, failed: false };
        } catch (error) {
          log(`${mate.name} could not think about ${perception.id}: ${error instanceof Error ? error.message : String(error)}`);
          return { mate, thought: null as MateThought | null, failed: true };
        }
      }));
      steps.mark("think", ` (${thinking.length} Mates)`);
      const held: HeldThought[] = scene.thoughts.map((thought) => ({ ...thought }));
      await runner.run(as("character_write"), async (repositories) => {
        for (const { mate, thought } of thinking) {
          if (thought === null) continue;
          // Only the platform scales an Urge; the Mate is never told its own Talkativeness. A Perception addressed to the
          // Mate is not scaled: a member's message, the Director's request, or what a person near its Body said to it (a
          // Heard_Line). Another Mate naming it is a reason to listen, not a call, so it is scaled (A Mate knows its Body,
          // Requirement 6.1); it is still told it was named.
          const addressed = perception.from === "member" || perception.from === "director" || (perception.from === "reading" && perception.kind === "told");
          const saved = { ...thought, mateId: mate.id, scaledUrge: scaleUrge(thought.urge, readTalkativeness(mate.profile), addressed) };
          await repositories.channel.recordThought({
            environmentId: job.environmentId, mateId: mate.id, perceptionId: perception.id, perceptionKind: perception.kind, momentId,
            urgeStep: saved.urgeStep, urge: saved.urge, scaledUrge: saved.scaledUrge, importance: saved.importance, reason: saved.reason, text: saved.text,
            cites: saved.cites, channelMessageId: null,
          });
          held.push({ ...saved, text: saved.text });
        }
      });
      // A Mate learns its own Body (task 3.6): what each Mate learned in its Thought is kept whether or not it speaks, right
      // after the Thought is, since a retry thinks again only for the Mates with no Thought. A refusal is told to that Mate
      // alone, inside this Moment.
      // The same holds for a view it named (Requirement 5).
      const learnedInThought = new Set<string>();
      const namedInThought = new Set<string>();
      for (const { mate, thought } of thinking) {
        if (thought === null) continue;
        if ((thought.learned ?? []).length > 0) learnedInThought.add(mate.id);
        if (thought.saveView !== undefined) namedInThought.add(mate.id);
        await learnAndName(job, as, mate, thought, { momentId, mateLines: mateLines + 1 });
      }
      // The Thoughts that worked are kept; the job fails so the worker thinks again only for the Mates that failed.
      const failed = thinking.filter((result) => result.failed).map((result) => result.mate.name);
      if (failed.length > 0 && !lastAttempt) throw new Error(`${failed.join(", ")} could not think about ${perception.id}`);
      if (failed.length > 0) log(`${failed.join(", ")} kept ${perception.id} with no Thought after ${job.attempts} attempts`);

      // Lines each Mate has spoken in this Moment: the second tie-break, after importance.
      const spoken = new Map<string, number>();
      for (const kept of await runner.run(as("character_write"), (repositories) => repositories.channel.thoughtsInMoment(job.environmentId, momentId))) {
        if (kept.spoke) spoken.set(kept.mateId, (spoken.get(kept.mateId) ?? 0) + 1);
      }
      // A Look_Again in an open Movement_Loop is its Body waiting where it stopped for the next move: its own Mate always
      // gets the turn, whatever its Urge to speak, since the Body goes home if nobody decides in time.
      const waitingMover = scene.observation?.observationType === LOOK_AGAIN
        ? scene.receivers.find((member) => member.body?.providerId === scene.observation!.providerId
          && scene.movements.get(member.id)?.loop != null && held.some((candidate) => candidate.mateId === member.id))
        : undefined;
      const speakerId = waitingMover?.id ?? chooseSpeaker(held, spoken);
      steps.mark("record");
      const mate = scene.receivers.find((member) => member.id === speakerId);
      const thought = held.find((candidate) => candidate.mateId === speakerId);
      if (mate === undefined || thought === undefined) {
        await runner.run(as("character_write"), (repositories) => wrapUpLater(repositories, job));
        return;
      }
      const sensed = sensedBy(scene, mate);
      const image = sensed !== null && scene.stillKey !== null && dependencies.stills ? await dependencies.stills.read(scene.stillKey) : null;
      // A member's picture goes with the line it answers, as it went to the Thought, and says who showed it.
      const shownImage = sensed === null && perception.from === "member" && scene.shownKey !== null && dependencies.stills
        ? await dependencies.stills.read(scene.shownKey) : null;
      const recalled = recall(mate.continuity, sceneRecallTurn(now(), scene, mate, sensed));
      const wake = wakeFor(perception, heartbeat === true);
      const speaking: ModelCallUsage[] = [];
      let turn: MateTurn;
      // The readings of its own Body it was given beyond what it just sensed: a line may cite these and nothing else.
      const unreported = ownReadings(scene, mate);
      const clips = scene.clips.get(mate.id) ?? [];
      try {
        turn = await metered(as, job.environmentId, mate.id, () => model.speak(speakInput(scene, mate, recalled, scene.movements.get(mate.id), sensed, image, {
          unreported, wake, clips, thought: { urgeStep: thought.urgeStep ?? stepOf(thought.urge), urge: thought.urge, importance: thought.importance as MateThought["importance"], reason: thought.reason, text: thought.text, cites: thought.cites },
          ...(shownImage === null || scene.shownBy === null ? {} : { shown: { by: scene.shownBy, image: shownImage } }),
          ...(heartbeat === true ? { request: perception.summary } : {}),
        })), speaking);
        steps.mark("speak");
      } catch (error) {
        if (!lastAttempt) throw error;
        log(`${mate.name} kept ${perception.id} with no line after ${job.attempts} attempts: ${error instanceof Error ? error.message : String(error)}`);
        await runner.run(as("character_write"), (repositories) => wrapUpLater(repositories, job));
        if (waitingMover !== undefined && sensed !== null) await keepLoopGoing(job, as, mate, sensed);
        return;
      }
      // One step learns from one Perception: when the speaker's Thought already recorded what it learned, the line's
      // `learned` is left out, so the same fact in other words is not kept twice (task 3.6).
      if (learnedInThought.has(mate.id) && (turn.learned ?? []).length > 0) {
        log(`${mate.name}'s line learned again what its Thought about ${perception.id} learned, so the line's was left out`);
        turn = withoutLearned(turn);
      }
      if (namedInThought.has(mate.id) && turn.saveView !== undefined) {
        log(`${mate.name}'s line named a view again after its Thought about ${perception.id} named one, so the line's was left out`);
        turn = withoutSaveView(turn);
      }
      if (isSilent(turn)) {
        // What a board heard is never logged (Requirement 8.6): only which Perception it was.
        log(silentSpeaker(mate.name, turn, perception.kind === "told" && perception.from === "reading"
          ? `${perception.id} (something its board heard)` : `${perception.id}: ${perception.summary}`, thought));
        if (turn.sayAloudRefused !== undefined) await tellUnsaid(job, as, mate, turn.sayAloudRefused);
        // A turn that only learned something or named a view says nothing, but what it learned and named is kept. It counts
        // as one line toward the Moment's cap, as a use for itself with no line does, so a Mate refused again and again stops.
        await learnAndName(job, as, mate, turn, { momentId, mateLines: mateLines + 1 });
        await runner.run(as("character_write"), (repositories) => wrapUpLater(repositories, job));
        if (waitingMover !== undefined && sensed !== null) await keepLoopGoing(job, as, mate, sensed);
        return;
      }
      // A Moment holds at most MOMENT_CAP Mate lines, each line counted: words said aloud and a Channel line are two, and a
      // use for itself with no line counts as one, so a Mate that keeps looking still meets the cap. With room for only
      // one more line, a turn with both keeps only the words said aloud. The last one is not delivered, and the cap is
      // recorded with it.
      if (turn.say !== null && (turn.sayAloud ?? null) !== null && mateLines + 2 > MOMENT_CAP) {
        log(`moment cap: ${mate.name}'s Channel line was left out, its words said aloud kept, in ${job.environmentId}`);
        turn = { ...turn, say: null, addressMateIds: [], showImage: false, picture: null };
      }
      const posted = (turn.say === null ? 0 : 1) + ((turn.sayAloud ?? null) === null ? 0 : 1);
      const lines = Math.max(posted, 1);
      const capped = posted > 0 && mateLines + lines >= MOMENT_CAP;
      await postTurn(job, as, {
        scene, mate, turn, wake, askedIn: perception.from === "member" ? perception.id : null, sensed, recalled, spoke: speaking.at(-1),
        observationIds: citedObservations(sensed?.id ?? null, thought.cites, unreported.map((reading) => reading.id)),
        moment: { momentId, mateLines: mateLines + lines },
        ...(capped ? { record: { momentCapped: true } } : {}),
        afterPost: async (repositories, message) => {
          // The Thought is marked spoke in the posting transaction: a Thought is spoken exactly when its line exists.
          if (!await repositories.channel.markThoughtSpoke(job.environmentId, mate.id, perception.id, message.id)) {
            throw new Error(`${mate.name} already spoke about ${perception.id}`);
          }
          if (capped) {
            log(`moment cap: ${mate.name}'s line ended a Moment in ${job.environmentId} after ${mateLines + lines} Mate lines`);
            await wrapUpLater(repositories, job);
            return;
          }
          // Its last line is the next Perception, in the same Moment; the others read the one before it in the Channel.
          await deliverMessage(repositories, job.environmentId, message, { momentId, mateLines: mateLines + lines });
        },
      });
      steps.mark("post");
      // A use of an action for itself posts nothing: the exchange winds down until what it gives back arrives.
      if (posted === 0) await runner.run(as("character_write"), (repositories) => wrapUpLater(repositories, job));
      if (waitingMover !== undefined && sensed !== null) await keepLoopGoing(job, as, mate, sensed);
      } finally {
        log(steps.line(`perceive timing: ${job.id}`));
      }
    },

    // Left over from before Mates chose to speak: a queued director_turn only makes sure the member's message it followed was
    // delivered as a Perception (the dedupe key perceive:<id> keeps that from happening twice), and chooses no speaker.
    director_turn: async (job, as) => {
      const after = text(job.payload.afterMessageId);
      if (after === "") return;
      await runner.run(as("character_write"), async (repositories) => {
        const message = (await repositories.channel.recent(job.environmentId, 20)).find((line) => line.id === after && line.senderKind === "member");
        if (message !== undefined) await deliverMessage(repositories, job.environmentId, message);
      });
    },

    // Merges a Mate's repeated memories into beliefs and retires the ones that say the same thing.
    consolidate: async (job, as) => {
      await consolidateMate(job, as, text(job.payload.mateId));
    },

    // An action has finished: judge how it went from what showed it, settle that once, say it once, and wake the Mate that
    // asked once, never twice and never not at all.
    action_outcome: async (job, as) => {
      const actionId = text(job.payload.actionId);
      const continueSearch = await runner.run(as("character_write"), async (repositories): Promise<{
        searchId: string; mateId: string; capability: string; settings: Record<string, string | number>; goal: string; source: string;
      } | undefined> => {
        const out = await repositories.deviceActions.outcomeOf(job.environmentId, actionId);
        // A movement sequence reports through its Look_Again; a line is posted once.
        if (out === null || out.movement || out.lineExists || out.action.finishedAt === null) return;
        const { action, entry } = out;
        // A board's voice: a line said aloud is settled by the one classifier, from the board's own reading of its speaker
        // (the player finished the line without an error: "played"), never as heard by anyone; then it posts nothing,
        // wakes no Mate, and its audio is deleted.
        if (action.command?.action === SPEAK_VERB) {
          const finishedAt = action.finishedAt ?? new Date(now()).toISOString();
          const report = deviceReportOf(action.response, finishedAt);
          await repositories.deviceActions.settleOutcome(actionId, classifyOutcome({
            commandStatus: action.commandStatus === "sent" || action.commandStatus === "uncertain" ? action.commandStatus : "not_sent",
            claimedAt: out.claimedAt, finishedAt, now: new Date(now()).toISOString(), within: 0, returns: "nothing",
            expect: { reading: action.capability, becomes: SPEAKER_PLAYED },
            evidence: report === null ? [] : [report],
            deviceSaid: typeof action.response?.outcome === "string" ? action.response.outcome : null,
          }));
          // How long each step took, with no words (A Mate knows its Body, Requirement 7.1): the Mate's choice is its line,
          // the audio was made just before the action was queued, then the board's claim and its own start of play.
          log(`${voiceLatencyLine({
            choice: out.lineAt ?? null, audio: action.createdAt, claim: out.claimedAt,
            play: typeof action.response?.startedAt === "string" ? action.response.startedAt : null,
          })} (action ${actionId})`);
          const audioId = typeof action.command.audio === "string" ? action.command.audio : "";
          if (dependencies.speechAudio !== undefined && /^[0-9a-f-]{36}$/u.test(audioId)) {
            await dependencies.speechAudio.delete(speechObjectKey(job.organizationId, job.environmentId, audioId));
          }
          return;
        }
        const returns = entry?.returns ?? "nothing";
        const expectation = expectationOf(entry?.expect);
        const since = out.claimedAt ?? action.createdAt;
        const at = new Date(now()).toISOString();
        const finishedAt = action.finishedAt ?? at;
        const routing = await repositories.channel.routing(job.environmentId, action.providerId);
        // Every fresh reading of the device since the claim, and its linked result, is evidence the classifier may use.
        const readings = (returns === "nothing" && expectation === undefined) || routing === null ? []
          // Up to the end of the action's window (its finish plus its `within`), never to now: a later action's reading,
          // or a person's, is not evidence for this one.
          : await repositories.channel.readingsBetween(job.environmentId, action.providerId, since,
            new Date(Math.min(Date.parse(at), Date.parse(finishedAt) + (entry?.within ?? 0) * 1_000)).toISOString(), 10);
        const linkedResult = out.resultObservationId === null || readings.some((reading) => reading.id === out.resultObservationId) ? null
          : await repositories.channel.observation(job.environmentId, out.resultObservationId);
        const observed = linkedResult === null ? readings : [...readings, linkedResult];
        const report = deviceReportOf(action.response, finishedAt);
        const commandStatus: CommandStatus = action.commandStatus === "sent" || action.commandStatus === "uncertain" ? action.commandStatus : "not_sent";
        const classification = classifyOutcome({
          commandStatus,
          claimedAt: out.claimedAt,
          finishedAt,
          now: at,
          within: entry?.within ?? 0,
          returns,
          expect: expectation,
          answeredBy: typeof entry?.answeredBy === "string" ? entry.answeredBy : undefined,
          settings: action.command ?? {},
          evidence: [...observed.map((reading) => evidenceOf(reading, actionId, out.resultObservationId)), ...(report === null ? [] : [report])],
          deviceSaid: typeof action.response?.outcome === "string" ? action.response.outcome : null,
        });
        // Not shown yet, and the device may still show it: wait once, until its time has passed.
        const mayStillShow = classification.outcome === "inconclusive" && commandStatus === "sent" && (returns !== "nothing" || expectation !== undefined);
        if (mayStillShow) {
          const deadline = Date.parse(finishedAt) + ((entry?.within ?? 0) + 30) * 1_000;
          if (now() < deadline && job.payload.waited !== true) {
            await repositories.pendingWork.enqueue({
              environmentId: job.environmentId, kind: "action_outcome", payload: { actionId, waited: true },
              dedupeKey: `outcome:${actionId}:wait`, runAfter: new Date(deadline),
            });
            return;
          }
        }
        // Did one of the device's own readings already wake its Mate? Asked before the action is settled, so this job
        // takes the device's row lock before the action's, in the order the observation job takes them.
        const firing = action.forItself !== true && out.mateId !== null && returns !== "nothing" && returns !== "picture"
          && routing !== null && await anyReadingFired(repositories, job.environmentId, action.providerId, readings, routing, now());
        // The first settlement stays. If another run settled it first, say what was stored, not what this run found.
        let settled: Readonly<{ outcome: ActionOutcome; reason: string; observationIds: readonly string[] }> = {
          outcome: classification.outcome, reason: classification.reason, observationIds: citedObservationIds(classification),
        };
        if (!await repositories.deviceActions.settleOutcome(actionId, classification)) {
          const stored = await repositories.deviceActions.outcomeOf(job.environmentId, actionId);
          if (stored === null || stored.lineExists) return;
          settled = {
            outcome: stored.action.outcome ?? classification.outcome, reason: stored.action.reason ?? classification.reason,
            observationIds: stored.action.cited.map((cited) => cited.id),
          };
        }
        // A Mate knows its Body: a use for itself posts no Outcome_Line and wakes no one else (Requirement 3.4). A picture
        // or reading it gave back already reached its Mate alone, with its own picture, when it was linked; otherwise
        // the Mate alone is told how it went, as the result of its own action.
        if (action.forItself === true) {
          if (out.mateId === null) return;
          // A Mate searches with its Body: when a running Search claims this use, route it through the Search.
          const search = await repositories.deviceActions.runningBodySearch(
            job.environmentId, out.mateId, action.providerId, action.capability);
          if (search !== null) {
            if (settled.outcome === "failed") {
              await repositories.deviceActions.endBodySearch(search.id, "stopped", "A use of the action failed.");
              await deliver(repositories, job.environmentId, {
                id: platformPerceptionId("search-end", search.id),
                kind: "told", from: "director",
                source: out.deviceAlias,
                summary: `Your search for "${search.goal}" ended: stopped. The action failed.`,
                at: new Date(now()).toISOString(),
              }, [out.mateId]);
              return;
            }
            // What the use gave back is what the Search judges: until it arrives, wait once for it, until its time has
            // passed. Its arrival reports the action again, and then the wait does; the first of them counts the use.
            if (returns !== "nothing" && out.resultObservationId === null && commandStatus === "sent" && job.payload.waited !== true) {
              await repositories.pendingWork.enqueue({
                environmentId: job.environmentId, kind: "action_outcome", payload: { actionId, waited: true },
                dedupeKey: `outcome:${actionId}:wait`, runAfter: new Date(Date.parse(finishedAt) + ((entry?.within ?? 0) + 30) * 1_000),
              });
              return;
            }
            const obs = out.resultObservationId !== null
              ? await repositories.channel.observation(job.environmentId, out.resultObservationId) : null;
            const saw = obs !== null ? observationSummary(obs) : outcomeBody(action, settled.outcome, settled.reason);
            // An action is reported more than once; the Search counts it as one use once, and a repeat does nothing.
            const advance = await repositories.deviceActions.advanceBodySearchUse(
              search.id, out.resultObservationId ?? null, saw.slice(0, 200), actionId);
            if ("continue" in advance && advance.continue) {
              // propose runs in its own transaction after this one commits; return the info needed.
              return {
                searchId: search.id, mateId: out.mateId!, capability: action.capability,
                settings: advance.nextSettings as Record<string, string | number>,
                goal: search.goal, source: out.deviceAlias,
              };
            } else if ("complete" in advance && advance.complete) {
              await repositories.pendingWork.enqueue({
                environmentId: job.environmentId, kind: "search_step",
                payload: { searchId: search.id, mateId: out.mateId, results: advance.results },
                dedupeKey: `search_step:${search.id}`,
              });
            }
            return;
          }
          const answered = commandStatus === "sent" && settled.outcome !== "failed" && out.resultObservationId !== null;
          if (answered) return;
          await deliver(repositories, job.environmentId, {
            id: actionId, kind: "result", source: out.deviceAlias, summary: outcomeBody(action, settled.outcome, settled.reason),
            at: new Date(now()).toISOString(), from: "card",
          }, [out.mateId]);
          return;
        }
        const pictures = [...new Set([...action.resultMediaIds,
          ...observed.filter((reading) => settled.observationIds.includes(reading.id)).flatMap((reading) => reading.mediaIds)])];
        const line = await repositories.channel.post({
          environmentId: job.environmentId,
          senderKind: "card",
          senderLabel: out.deviceAlias,
          addresseeMateIds: out.mateId === null ? [] : [out.mateId],
          wakeReason: "trigger",
          body: outcomeBody(action, settled.outcome, settled.reason),
          observationIds: settled.observationIds,
          mediaIds: pictures,
          request: { outcomeOf: actionId, ...(out.askedIn === null ? {} : { askedIn: out.askedIn }) },
        });
        if (out.mateId === null) return;
        // Did the device's own report wake the Mate? A linked result always does; any other reading does when its trigger fires.
        // A failed action, one not sent, or one the device is unsure of has no report to rely on: the line is the perception.
        const reported = commandStatus === "sent" && settled.outcome !== "failed";
        const woke = reported && (out.resultObservationId !== null || firing);
        if (woke) return;
        await deliver(repositories, job.environmentId, {
          id: line.id, kind: "result", source: out.deviceAlias, summary: line.body, at: line.createdAt, from: "card",
        }, [out.mateId]);
      });
      // A Mate searches with its Body: propose the next Search use in its own transaction so a refusal does not abort the
      // advance that already committed. Catch only DeviceActionError (a connection error must still retry the job).
      if (continueSearch !== undefined) {
        try {
          await runner.run(as("character_write"), (repositories) =>
            repositories.deviceActions.propose(
              job.environmentId, continueSearch.mateId, continueSearch.capability,
              continueSearch.settings, `Search for: ${continueSearch.goal}`, null, null, { forItself: true }
            )
          );
        } catch (error) {
          if (!(error instanceof DeviceActionError)) throw error;
          const isLimit = /reached its limit/u.test(error.message);
          await runner.run(as("character_write"), async (repositories) => {
            await repositories.deviceActions.endBodySearch(
              continueSearch.searchId, isLimit ? "limit" : "stopped", error.message
            );
            await deliver(repositories, job.environmentId, {
              id: platformPerceptionId("search-end", continueSearch.searchId),
              kind: "told", from: "director", source: continueSearch.source,
              summary: isLimit
                ? `Your search for "${continueSearch.goal}" ended: the Search has reached its limit.`
                : `Your search for "${continueSearch.goal}" ended: stopped. The next use could not run.`,
              at: new Date(now()).toISOString(),
            }, [continueSearch.mateId]);
          });
        }
      }
    },

    // A new Observation: does it wake anyone, and who?
    observation: async (job, as) => {
      const observationId = text(job.payload.observationId);
      await runner.run(as("character_write"), async (repositories) => {
        const observation = await repositories.channel.observation(job.environmentId, observationId);
        if (observation === null) return;
        const routing = await repositories.channel.routing(job.environmentId, observation.providerId);
        if (routing === null) return;
        let capabilities = routing.capabilities as unknown as CapabilityDeclaration[];
        let settings = routing.triggerSettings as TriggerSettings;
        // A State is judged against what was last judged of it, taken under the device's row lock so that two jobs for
        // one device take turns, and the new judgement is recorded in the same transaction: each change is passed on once.
        const judged = judgedCapability(observation, capabilities, settings);
        const last = judged === null ? null : await repositories.channel.takeTriggerJudgement(job.environmentId, observation.providerId, judged);
        if (judged !== null) {
          // The owner may have saved a change after the routing was read and before the lock: judge with what is saved now.
          const locked = await repositories.channel.routing(job.environmentId, observation.providerId);
          if (locked !== null) {
            capabilities = locked.capabilities as unknown as CapabilityDeclaration[];
            settings = locked.triggerSettings as TriggerSettings;
          }
        }
        const decision = evaluateTrigger(observation, last, capabilities, settings, now());
        if (judged !== null && decision.judgement !== undefined) {
          await repositories.channel.recordTriggerJudgement(job.environmentId, observation.providerId, judged, decision.judgement);
        }
        // A Look_Again always wakes its own Mate, whatever the owner's trigger settings say: its loop depends on it.
        const lookAgain = observation.observationType === LOOK_AGAIN;
        if (lookAgain) await settleLookAgain(repositories, job.environmentId, observation);
        // A result that names its own device's action always wakes its Mate too, with its own picture: the answer to a request.
        const answered = lookAgain ? false : await linkActionResult(repositories, job.environmentId, observation);
        if (!decision.fires && !lookAgain && !answered) return;
        // What a board heard is for the Mate whose Body heard it, and no one else: with no Mate, it goes nowhere.
        const heard = isHeard(observation) || routing.capabilities.some((capability) => capability.heard === true && capability.name === observation.observationType);
        if (heard && routing.mateId === null) return;
        if (routing.mateId !== null) {
          // Its own device sensed it: only that Mate perceives it, and it need not speak. What its Body heard said to it
          // (a read marked "heard") is a person near it speaking to it, not a reading and not something overheard.
          const crew = await repositories.channel.crew(job.environmentId);
          const sense = routing.capabilities.find((capability) => capability.name === observation.observationType);
          const aloud = heard && await canSayAloud(repositories, job.environmentId, routing.mateId, routing.capabilities);
          await deliver(repositories, job.environmentId, {
            id: observation.id, kind: heard ? "told" : "sensed",
            source: heard ? HEARD_SOURCE : routing.providerAlias,
            summary: heard ? heardSummary(observation, { ...(sense?.reachesAs === undefined ? {} : { reachesAs: sense.reachesAs }), aloud }) : observationSummary(observation),
            ...deviceOutput(observation), at: observation.at, from: "reading",
          }, receiversOf({ kind: "reading", mateId: routing.mateId }, crew.map((mate) => mate.id)));
          return;
        }
        // A Shared Tool: everyone can read it, so it goes in the Channel as a card, which every Mate perceives.
        const card = await repositories.channel.post({
          environmentId: job.environmentId,
          senderKind: "card",
          senderLabel: routing.providerAlias,
          wakeReason: "trigger",
          body: cardText(observation, decision.reason),
          observationIds: [observation.id],
        });
        await deliverMessage(repositories, job.environmentId, card);
      });
    },

    mate_turn: async (job, as) => {
      const mateId = text(job.payload.mateId);
      const wake = text(job.payload.wake) as MateTurnInput["wake"];
      // The member's message this turn answers, if any: their asking counts as approving.
      const askedIn = text(job.payload.askedIn) || null;
      const scene = await runner.run(as("character_write"), async (repositories) => {
        const base = await loadScene(repositories, job.environmentId, text(job.payload.observationId) || null, now());
        return {
          ...base,
          actions: await repositories.deviceActions.latest(job.environmentId),
          bodies: await bodyStates(repositories, job.environmentId, base.crew.filter((member) => member.id === mateId)),
        };
      });
      const mate = scene.crew.find((member) => member.id === mateId);
      if (mate === undefined) return;

      // A member who may approve asks it to stop: its loop ends and its waiting sequence is declined, before it answers.
      const asking = askedIn === null ? undefined : scene.lines.find((line) => line.id === askedIn);
      if (asking !== undefined && asking.kind === "member") await stopOnRequest(job, as, mate, asking.text, askedIn!);
      const { movement, clips } = await runner.run(as("character_write"), async (repositories) => ({
        movement: await movementFor(repositories, job.environmentId, mate),
        clips: await ownClips(repositories, job.environmentId, mate, scene),
      }));

      const sensed = scene.observation !== null && scene.observation.providerId === mate.body?.providerId
        ? scene.observation
        : null;
      const image = sensed !== null && scene.stillKey !== null && dependencies.stills
        ? await dependencies.stills.read(scene.stillKey)
        : null;
      // Recalled once: the prompt and the Turn Input Record both use this result.
      const recalled = recall(mate.continuity, sceneRecallTurn(now(), scene, mate, sensed));
      const speaking: ModelCallUsage[] = [];
      const turn = await metered(as, job.environmentId, mate.id, () => model.speak(speakInput(scene, mate, recalled, movement, sensed, image, {
        wake: ["trigger", "mention", "member", "heartbeat", "director"].includes(wake) ? wake : "director",
        clips,
        ...(job.payload.request ? { request: text(job.payload.request) } : {}),
        ...(job.payload.addressedBy ? { addressedBy: text(job.payload.addressedBy) } : {}),
      })), speaking);
      if (isSilent(turn)) {
        log(silentSpeaker(mate.name, turn, text(job.payload.request) || `woken by ${wake}`));
        if (turn.sayAloudRefused !== undefined) await tellUnsaid(job, as, mate, turn.sayAloudRefused);
        // A turn that only learned something or named a view says nothing, but what it learned and named is kept.
        await learnAndName(job, as, mate, turn);
        // Nothing to add: this exchange is winding down.
        await runner.run(as("character_write"), (repositories) => wrapUpLater(repositories, job));
        return;
      }
      await postTurn(job, as, {
        scene, mate, turn, wake, askedIn, sensed, recalled, spoke: speaking.at(-1),
        afterPost: (repositories) => wrapUpLater(repositories, job),
      });
      // A use of an action for itself posts nothing, so nothing above wound the exchange down.
      if (turn.say === null && (turn.sayAloud ?? null) === null) await runner.run(as("character_write"), (repositories) => wrapUpLater(repositories, job));
    },

    // An exchange wound down: fold it into the World's summary, then let each Mate who spoke reflect.
    wrap_up: async (job, as) => {
      const gathered = await runner.run(as("character_write"), async (repositories) => {
        const summary = await repositories.channel.summary(job.environmentId);
        const through = summary?.throughSequence ?? 0;
        return {
          summary,
          lines: await repositories.channel.since(job.environmentId, through, 120),
          direction: await repositories.channel.direction(job.environmentId),
          crew: await repositories.channel.crew(job.environmentId),
          // What the Mates thought about what they perceived and no wrap-up has reflected on yet, spoken or not.
          // A reading leaves no line, so what is new is told by the Thought's own time, not by the Channel position.
          unreflected: await repositories.channel.unreflectedThoughts(job.environmentId),
        };
      });
      const said = gathered.lines.filter((line) => line.senderKind !== "director");
      const last = gathered.lines.at(-1);
      // shortcut: past 120 new lines, Thoughts about the lines not folded in yet are reflected on now; split by Channel position if that matters.
      const thoughts = gathered.unreflected;
      if (last === undefined && thoughts.length === 0) return;
      // The Observations the Exchange's lines cited are shared. What a Mate sensed and never said stays its own: only its reflection sees it (Requirement 1.1).
      const told = [...new Set(said.flatMap((line) => line.observationIds))];
      const sensedIds = (mateId: string) => thoughts.filter((thought) => thought.mateId === mateId && thought.perceptionKind === "sensed").map((thought) => thought.perceptionId);
      const everyId = [...new Set([...told, ...thoughts.filter((thought) => thought.perceptionKind === "sensed").map((thought) => thought.perceptionId)])];
      const found = (await runner.run(as("character_write"), async (repositories) =>
        Promise.all(everyId.map((id) => repositories.channel.observation(job.environmentId, id)))))
        .filter((reading): reading is ChannelObservation => reading !== null);
      const readings = found.filter((reading) => told.includes(reading.id));
      if (said.length < WRAP_UP_MIN_LINES && thoughts.length === 0) return;
      const clock = worldClock(gathered.direction?.timeZone ?? "UTC");
      const world = { name: gathered.direction?.name ?? "", description: gathered.direction?.description ?? "", now: clock(new Date(now()).toISOString()) };
      const scenario = gathered.direction?.scenario ?? "";
      const lines = said.map((line) => ({ ...toLine(line), at: clock(line.createdAt) }));
      // An exchange of readings only has no lines to fold in: the summary stands as it was.
      const situation = said.length === 0 ? gathered.summary?.summary ?? "" : await metered(as, job.environmentId, null, () => model.summarize({
        world, scenario, crew: gathered.crew.map((mate) => mate.name), previous: gathered.summary?.summary ?? "", lines,
      }));
      const throughSequence = last?.sequence ?? gathered.summary?.throughSequence ?? 0;
      const thoughtsThroughId = thoughts.at(-1)?.id ?? null;
      const saved = await runner.run(as("character_write"), (repositories) =>
        repositories.channel.saveSummary(job.environmentId, { summary: situation, throughSequence, ...(thoughtsThroughId === null ? {} : { thoughtsThroughId }) }));
      if (!saved) return; // Another wrap-up got there first.

      // What the Exchange settled about the World itself. A failure here must not cost the Mates their reflections.
      const citedReadings: ExchangeRecords = {
        observations: readings.map((reading) => ({ id: reading.id, own: true })),
        lines: said.map((line) => ({ id: line.id, speakerKind: line.senderKind, own: false })),
      };
      if (readings.length > 0 || said.some((line) => line.senderKind === "member")) {
        try {
          const held = await runner.run(as("character_write"), (repositories) => repositories.channel.worldFacts(job.environmentId));
          const established = await metered(as, job.environmentId, null, () => model.establish({
            world, scenario, lines,
            exchange: { ...citedReadings, readings: readings.map((reading) => ({ id: reading.id, at: clock(reading.at), summary: observationSummary(reading, now()) })) },
            facts: held.map((fact) => ({ id: fact.id, statement: fact.statement })),
          }));
          const add = established.add.flatMap((fact) => {
            const sources = checkFactSources(fact.sources, citedReadings);
            return sources.length === 0 ? [] : [{ statement: fact.statement, sources, importance: fact.importance, replaces: fact.replaces }];
          });
          const retire = established.retire.filter((fact) => checkFactSources(fact.sources, citedReadings).length > 0);
          await runner.run(as("character_write"), async (repositories) => {
            for (const fact of retire) await repositories.channel.retireWorldFact(job.environmentId, fact.id, fact.reason);
            for (const { replaces, ...fact } of add) {
              if (!replaces) { await repositories.channel.addWorldFact(job.environmentId, fact); continue; }
              // Another wrap-up may have retired the held fact since it was read: nothing changes, and it is logged.
              if (!await repositories.channel.replaceWorldFact(job.environmentId, replaces, fact)) log(`the World's fact ${replaces} was no longer held, so its new state was not saved`);
            }
          });
        } catch (error) {
          log(`the World's facts weren't updated: ${error instanceof Error ? error.message : String(error)}`);
        }
      }

      // What the Exchange decided for the World: agreements, open questions, and withdrawn decisions.
      if (readings.length > 0 || said.some((line) => line.senderKind === "member" || line.senderKind === "mate")) {
        try {
          const heldDecisions = await runner.run(as("character_write"), (repositories) => repositories.channel.worldDecisions(job.environmentId));
          const decideCalls: ModelCallUsage[] = [];
          const decided = await metered(as, job.environmentId, null, () => model.decide({
            worldDescription: world.description, worldScenario: scenario,
            lines,
            exchange: { ...citedReadings, readings: readings.map((reading) => ({ id: reading.id, at: clock(reading.at), summary: observationSummary(reading, now()) })) },
            decisions: heldDecisions.map((d) => ({ id: d.id, statement: d.statement, status: d.status, agreedBy: d.agreedBy })),
          }), decideCalls);
          // What the worker changes of the answer counts as a Validator_Rescue of the decide call (Requirement 2.2).
          const rescued = (what: string) => noteValidatorRescue({ call: "decide", modelId: decideCalls.at(-1)?.modelId ?? "", what });
          const held = new Set(heldDecisions.map((d) => d.id));
          // Only someone who spoke in the Exchange can have voiced agreement in it.
          const speakers = new Map(lines.map((line) => [line.speaker.trim().toLowerCase(), line.speaker]));
          const spokenBy = new Map(lines.map((line) => [line.id, line.speaker]));
          const addDecisions = decided.add.flatMap((decision) => {
            if (decision.supersedes !== "" && !held.has(decision.supersedes)) { rescued("superseded a decision the World does not hold"); return []; }
            const sources = checkDecisionSources(decision.sources, citedReadings);
            if (sources.length === 0) { rescued("a decision with no valid source dropped"); return []; }
            const agreedBy = decision.agreedBy.filter((name) => {
              if (speakers.has(name.trim().toLowerCase())) return true;
              rescued("an agreed_by name that did not speak in the exchange dropped");
              return false;
            });
            // A standing decision needs two distinct participants, Mates or members alike: who agreed, and who spoke in its line sources.
            // With fewer it is kept as an open question, with its words and sources (it is given under the open cap like any other).
            const participants = new Set([
              ...agreedBy.map((name) => name.trim().toLowerCase()),
              ...sources.flatMap((source) => (source.kind === "told_by_mate" || source.kind === "told_by_member" ? [spokenBy.get(source.messageId)?.trim().toLowerCase() ?? ""] : [])).filter((name) => name !== ""),
            ]);
            if (decision.status === "standing" && participants.size < 2) {
              rescued("a standing decision with fewer than two participants kept as open");
              return [{ statement: decision.statement, status: "open" as const, agreedBy: [], sources, importance: decision.importance, supersedes: decision.supersedes }];
            }
            return [{ statement: decision.statement, status: decision.status, agreedBy, sources, importance: decision.importance, supersedes: decision.supersedes }];
          });
          const withdraw = decided.withdraw.flatMap((item) => {
            if (held.has(item.id)) return [item];
            rescued("withdrew a decision the World does not hold");
            return [];
          });
          const refused = await runner.run(as("character_write"), async (repositories) => {
            const gone: string[] = [];
            for (const { supersedes, ...decision } of addDecisions) {
              if (!supersedes) { await repositories.channel.addWorldDecision(job.environmentId, decision); continue; }
              // Another wrap-up may have retired the held decision since it was read: nothing changes, and it is logged.
              if (!await repositories.channel.supersedWorldDecision(job.environmentId, supersedes, decision)) gone.push(supersedes);
            }
            for (const item of withdraw) await repositories.channel.retireWorldDecision(job.environmentId, item.id, item.reason);
            return gone;
          });
          // Counted only once the change is saved: a rolled-back transaction refused nothing.
          for (const supersedes of refused) {
            log(`the World's decision ${supersedes} was no longer held, so the new decision was not saved`);
            rescued("superseded a decision that was no longer held");
          }
        } catch (error) {
          log(`the World's decisions weren't updated: ${error instanceof Error ? error.message : String(error)}`);
        }
      }

      // Every Mate that spoke, and every Mate that thought about something, reflects.
      const speakers = new Set([...said.flatMap((line) => (line.senderMateId === null ? [] : [line.senderMateId])), ...thoughts.map((thought) => thought.mateId)]);
            const exchangeFrom = said[0]?.createdAt ?? thoughts[0]!.createdAt;
      const exchangeTo = said.at(-1)?.createdAt ?? thoughts.at(-1)!.createdAt;
      for (const listed of gathered.crew.filter((member) => speakers.has(member.id))) {
        // A Mate at its limit of memories is consolidated before this save, so the new one has room.
        let mate = listed;
        if (activeMemoryCount(upgradeContinuity(listed.continuity)) >= ACTIVE_MEMORIES_MAX) {
          try {
            if (await consolidateMate(job, as, listed.id)) {
              mate = (await runner.run(as("character_write"), (repositories) => repositories.channel.crew(job.environmentId)))
                .find((member) => member.id === listed.id) ?? listed;
            }
          } catch (error) {
            log(`${listed.name}'s memories weren't consolidated: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
        const profile = mate.profile;
        // The shared readings, and this Mate's own sensed ones that no line cited.
        const mine = new Set(sensedIds(mate.id));
        const readings = found.filter((reading) => told.includes(reading.id) || mine.has(reading.id));
        const exchange: ExchangeRecords = {
          observations: readings.map((reading) => ({ id: reading.id, own: mate.body !== null && reading.providerId === mate.body.providerId })),
          lines: said.map((line) => ({
            id: line.id, speakerKind: line.senderKind, own: line.senderMateId === mate.id,
            ...(line.senderKind === "member" && line.senderUserId !== undefined ? { memberUserId: line.senderUserId, speaker: line.senderLabel } : {}),
          })),
        };
        const members = [...new Map(exchange.lines.flatMap((line) => (line.memberUserId === undefined
          ? [] : [[line.memberUserId, { memberUserId: line.memberUserId, name: line.speaker ?? "" }] as const]))).values()];
        // What it is reminded of by this Exchange: the same recall a turn uses, so it can say a memory repeats one it holds.
        const aboutExchange = recallTurnFor(now(), {
          tags: [mate.body?.alias, ...readings.map((reading) => reading.providerAlias), ...said.filter((line) => line.senderKind !== "card").map((line) => line.senderLabel)],
          texts: [...said.map((line) => line.body), ...readings.map((reading) => observationSummary(reading))],
          memberIds: [...new Set(said.flatMap((line) => (line.senderUserId === undefined ? [] : [line.senderUserId])))],
        });
        const recalledForExchange = recall(mate.continuity, aboutExchange);
        const held = recalledForExchange.memories.map((memory) => ({ id: memory.id, account: memory.text }));
        const reflection = await metered(as, job.environmentId, mate.id, () => model.reflect({
          world, scenario, situation,
          mate: {
            name: mate.name,
            identitySummary: typeof profile.identitySummary === "string" ? profile.identitySummary : "",
            body: mate.body?.alias ?? null,
            traits: strings(profile.personalityTraits),
            ...(typeof profile.voice === "string" ? { voice: profile.voice } : {}),
            ...(typeof profile.lens === "string" ? { lens: profile.lens } : {}),
            ...(typeof profile.background === "string" ? { background: profile.background } : {}),
            ...innerLife(mate.continuity, gathered.crew, recalledForExchange),
            // By id, so the reflection updates a belief in place instead of adding a copy of it.
            beliefs: recalledForExchange.beliefs.map(({ id, summary, disposition }) => ({
              id, summary, disposition: disposition as InnerLife["beliefs"][number]["disposition"],
            })),
          },
          others: gathered.crew.filter((other) => other.id !== mate.id).map((other) => other.name),
          thoughts: thoughts.filter((thought) => thought.mateId === mate.id).map(({ text, importance, spoke }) => ({ text, importance, spoke })),
          lines,
          exchange: {
            ...exchange,
            members,
            readings: readings.map((reading, index) => ({
              id: reading.id, at: clock(reading.at), summary: observationSummary(reading, now()), own: exchange.observations[index]!.own,
            })),
          },
          held,
        }));
        const reflectedAt = new Date(now()).toISOString();
        // When each belief formed and changed is kept beside it, for episodes; no Mate or Director is given it.
        const continuity = stampBeliefs(mate.continuity, grownContinuity(mate.continuity, reflection, gathered.crew, {
          organizationId: job.organizationId, environmentId: job.environmentId, cited: [...new Set([...told, ...mine])].slice(0, 5), at: reflectedAt,
          exchange, exchangeThrough: throughSequence, from: exchangeFrom, to: exchangeTo,
        }), reflectedAt);
        const kept = await runner.run(as("character_write"), (repositories) =>
          repositories.channel.saveContinuity(job.environmentId, mate.id, continuity, mate.version));
        if (!kept) log(`${mate.name}'s reflection wasn't saved: its profile changed meanwhile`);
        // Enough new memories since Consolidation last looked: one job per Mate, collapsed while one waits.
        else if (consolidationDue(continuity, now())) {
          await runner.run(as("character_write"), (repositories) => enqueue(repositories, job, "consolidate", { mateId: mate.id }, `consolidate:${mate.id}`));
        }
      }
      // More waiting than one wrap-up takes: carry on with the rest.
      if (gathered.lines.length === 120) await runner.run(as("character_write"), (repositories) => wrapUpLater(repositories, job, 0));
    },

    // A Mate learns its own Body (Requirement 6): each Mate of a Body is told privately what changed in it, whoever changed
    // it (its own run too, 6.3). One job holds every change to one device in one transaction, so a check or a new part
    // that changes many capabilities at once is one Perception. Like any Perception it is thought about, and the Mate
    // decides whether to say anything (6.2); nothing is posted in the Channel. Its id comes from the job and the Mate, so
    // a retried job tells it once.
    body_change: async (job, as) => {
      const read = bodyChangesOf(job.payload);
      if (read === null) {
        log(`body_change ${job.id} names no device`);
        return;
      }
      const changes = netBodyChanges(read.changes);
      if (changes.length === 0) return;
      await runner.run(as("character_write"), async (repositories) => {
        const mates = (await repositories.channel.crew(job.environmentId)).filter((mate) => mate.body?.providerId === read.providerId);
        if (mates.length === 0) return;
        // A Mate searches with its Body: end any running Search whose capability was turned off or removed.
        for (const mate of mates) {
          for (const change of changes.filter((c) => c.change === "off" || c.change === "removed" || c.change === "stopped")) {
            const search = await repositories.deviceActions.runningBodySearch(
              job.environmentId, mate.id, read.providerId, change.capability);
            if (search !== null) {
              await repositories.deviceActions.endBodySearch(search.id, "stopped", `The capability was ${change.change}.`);
              await deliver(repositories, job.environmentId, {
                id: platformPerceptionId("search-end", search.id),
                kind: "told", from: "director",
                source: mate.body?.alias ?? change.capability,
                summary: `Your search for "${search.goal}" ended: stopped. ${change.capability} was ${change.change}.`,
                at: new Date(now()).toISOString(),
              }, [mate.id]);
              log(`body_change: ended search ${search.id} for ${mate.name} (${change.capability} ${change.change})`);
            }
          }
        }
        // A removed capability is not in a Mate's Body any more: the registry still names it.
        const given = new Set(mates.flatMap((mate) => mate.body!.capabilities.map((capability) => capability.name)));
        const missing = [...new Set(changes.map((change) => change.capability).filter((name) => !given.has(name)))];
        const definitions = missing.length === 0 ? [] : await repositories.channel.capabilityDefinitions(job.environmentId, read.providerId, missing);
        for (const mate of mates) {
          const labelled = changes.map((change) => {
            const known = mate.body!.capabilities.find((capability) => capability.name === change.capability)
              ?? definitions.find((definition) => definition.name === change.capability);
            return { ...change, label: actionLabel({ name: change.capability, ...(known === undefined ? {} : { summary: known.summary, action: known.action }) }) };
          });
          await deliver(repositories, job.environmentId, {
            id: platformPerceptionId("body-change", job.id, mate.id), kind: "told", source: mate.body!.alias,
            summary: bodyChangeText(labelled), at: new Date(now()).toISOString(), from: "director",
          }, [mate.id]);
          log(`body change in ${job.environmentId}: told ${mate.name} ${changes.map((change) => `${change.capability} ${change.change}`).join(", ")}`);
        }
      });
    },

    // A Mate searches with its Body: when a Search step is complete, the model decides found/next/give_up privately.
    search_step: async (job, as) => {
      const searchId = text(job.payload.searchId);
      const mateId = text(job.payload.mateId);
      if (searchId === "" || mateId === "") return;
      const rawResults = Array.isArray(job.payload.results) ? job.payload.results : [];
      const results = rawResults.map((r) => {
        const rec = typeof r === "object" && r !== null ? r as Record<string, unknown> : {};
        return { observationId: typeof rec.observationId === "string" ? rec.observationId : null, saw: typeof rec.saw === "string" ? rec.saw : "" };
      });
      const { search, mate } = await runner.run(as("character_write"), async (repositories) => {
        const s = await repositories.deviceActions.bodySearch(job.environmentId, searchId);
        const m = s !== null ? (await repositories.channel.crew(job.environmentId)).find((c) => c.id === mateId) : undefined;
        return { search: s, mate: m };
      });
      if (search === null || mate === undefined) return;
      const ownCapability = mate.body?.capabilities.find((c) => c.name === search.capabilityName);
      const capabilityKnowledge = (mate.body?.knowledge ?? [])
        .filter((f) => f.capability === search.capabilityName)
        .map((f) => ({ id: f.id, capability: f.capability, fact: f.fact, ago: agoWords(Date.parse(f.at), now()) }));
      const input: SearchStepInput = {
        mate: { name: mate.name },
        search: {
          goal: search.goal,
          action: search.capabilityName,
          actionSummary: ownCapability?.summary ?? search.capabilityName,
          steps: search.steps as readonly Readonly<{ saw: readonly string[]; outcome: string; note: string }>[],
          results,
        },
        ...(capabilityKnowledge.length > 0 ? { bodyKnowledge: capabilityKnowledge } : {}),
      };
      const decision = await metered(as, job.environmentId, mateId, () => model.searchStep(input));
      // Write the step outcome. propose (when outcome is "next") runs in its own transaction after this commits, so a
      // refused propose does not abort the recordSearchStep that already committed (Requirement 8.4).
      const needsPropose = await runner.run(as("character_write"), async (repositories): Promise<boolean> => {
        // Re-read under write lock: body_change may have ended the Search between the model call and now.
        const current = await repositories.deviceActions.bodySearch(job.environmentId, searchId);
        if (current === null) return false;
        if (decision.outcome === "found" || decision.outcome === "give_up") {
          const status = decision.outcome === "found" ? "found" : "gave_up";
          const foundObs = decision.outcome === "found" ? (decision.observationId ?? null) : null;
          await repositories.deviceActions.endBodySearch(searchId, status, decision.note, foundObs);
          // Deliver the found picture as a sensed Perception so the Mate may share it (Requirement 8.4).
          if (foundObs !== null) {
            const foundObservation = await repositories.channel.observation(job.environmentId, foundObs);
            if (foundObservation !== null) {
              await deliver(repositories, job.environmentId, {
                id: foundObservation.id, kind: "sensed",
                source: mate.body?.alias ?? search.capabilityName,
                summary: observationSummary(foundObservation),
                ...deviceOutput(foundObservation),
                at: foundObservation.at, from: "reading",
              }, [mateId]);
            }
          }
          const summary = decision.outcome === "found"
            ? `Your search for "${search.goal}" found what you were looking for. ${decision.note}`
            : `Your search for "${search.goal}" ended without finding it. ${decision.note}`;
          await deliver(repositories, job.environmentId, {
            id: platformPerceptionId("search-end", searchId),
            kind: "told", from: "director",
            source: mate.body?.alias ?? search.capabilityName,
            summary, at: new Date(now()).toISOString(),
          }, [mateId]);
          log(`search_step ${searchId}: ${status} — ${decision.note}`);
          return false;
        }
        // outcome === "next": record the step and signal that the next use needs proposing.
        await repositories.deviceActions.recordSearchStep(
          searchId,
          { saw: results.map((r) => r.saw), outcome: "next", note: decision.note },
          decision.nextSettings,
        );
        return true;
      });
      if (needsPropose && decision.outcome === "next") {
        try {
          await runner.run(as("character_write"), (repositories) =>
            repositories.deviceActions.propose(
              job.environmentId, mateId, search.capabilityName,
              decision.nextSettings[0] ?? {},
              `Search for: ${search.goal}`, null, null, { forItself: true },
            )
          );
          log(`search_step ${searchId}: next — ${decision.note}`);
        } catch (error) {
          if (!(error instanceof DeviceActionError)) throw error;
          const isLimit = /reached its limit/u.test(error.message);
          await runner.run(as("character_write"), async (repositories) => {
            await repositories.deviceActions.endBodySearch(searchId, isLimit ? "limit" : "stopped", error.message);
            await deliver(repositories, job.environmentId, {
              id: platformPerceptionId("search-end", searchId),
              kind: "told", from: "director",
              source: mate.body?.alias ?? search.capabilityName,
              summary: isLimit
                ? `Your search for "${search.goal}" ended: the Search has reached its limit.`
                : `Your search for "${search.goal}" ended: stopped. The next use could not run.`,
              at: new Date(now()).toISOString(),
            }, [mateId]);
          });
        }
      }
      await learnAndName(job, as, mate, decision);
    },

    // The World's periodic check under its Scenario. Usually nothing happens.
    heartbeat: async (job, as) => {
      const scene = await runner.run(as("character_write"), async (repositories) => ({
        ...await loadScene(repositories, job.environmentId, null, now()),
        readings: await repositories.channel.sharedReadings(job.environmentId),
        actions: await repositories.deviceActions.latest(job.environmentId),
      }));
      // Each day, a Mate with memories Consolidation has not seen for a day gets one.
      const overdue = scene.crew.filter((member) => consolidationDue(upgradeContinuity(member.continuity), now(), false));
      if (overdue.length > 0) {
        await runner.run(as("character_write"), async (repositories) => {
          for (const member of overdue) await enqueue(repositories, job, "consolidate", { mateId: member.id }, `consolidate:${member.id}`);
        });
      }
      await inviteToExplore(job, as, scene);
      if (scene.scenario === "" || scene.crew.length === 0) return;
      // A conversation is going on: let it carry on instead of starting another beside it.
      const spoken = scene.lines.filter((line) => line.kind !== "director").at(-1);
      if (spoken !== undefined && now() - Date.parse(spoken.at) < CONVERSATION_QUIET_MS) {
        log(`heartbeat in ${job.environmentId}: a conversation is going on, so it waits`);
        return;
      }
      const choice = await metered(as, job.environmentId, null, () => model.heartbeat({
        world: scene.world,
        scenario: scene.scenario,
        situation: scene.situation,
        crew: scene.crew.map((member) => crewMember(member, scene.actions)),
        recent: scene.told,
        actsOnItsOwn: scene.actsOnItsOwn,
        readings: scene.readings.map((reading) => ({
          id: reading.id, source: reading.providerAlias, summary: observationSummary(reading, now()), at: scene.clock(reading.at),
        })),
      }));
      const asked = scene.crew.find((member) => member.id === choice.mateId);
      log(`heartbeat in ${job.environmentId}: ${asked === undefined ? "nothing needed doing" : `asked ${asked.name}: ${choice.request ?? "(no request)"}`}`);
      const labels = groundLabels(scene.lines, null);
      for (const reading of scene.readings) labels.set(reading.id, `${reading.providerAlias}: ${observationSummary(reading)}`.slice(0, 120));
      // A move or look the Director asks for is a pointer in plain words; the Mate decides.
      const request = askPointer(choice, labels) ?? choice.request;
      if (asked === undefined || request === null) return;
      await runner.run(as("character_write"), async (repositories) => {
        // Direction is visible, so the owner can see why a Mate was asked.
        const direction = await repositories.channel.post({
          environmentId: job.environmentId,
          senderKind: "director",
          senderLabel: "Director",
          addresseeMateIds: [asked.id],
          wakeReason: "heartbeat",
          // The model often names the Mate itself; don't name it twice.
          body: request.toLowerCase().startsWith(asked.name.toLowerCase()) ? request : `${asked.name}: ${request}`,
        });
        // The request reaches only that Mate, as a new Moment's Perception it may think about and ignore. No turn is forced.
        await deliver(repositories, job.environmentId, {
          id: direction.id, kind: "told", source: "Director", summary: request, at: direction.createdAt, from: "director",
        }, [asked.id], undefined, true);
      });
    },
  };
}

/**
 * A Mate learns its own Body (Requirement 4.3): what one heartbeat may invite a Mate to explore, by Mate id. Only in a
 * World that acts on its own, only a Mate with an Unexplored action in its brief and none of its actions waiting or
 * running, and one action each: the first by id that it can explore now, so it is not told about all of them at once. An
 * action whose last run failed is not offered (its brief asks the Mate to try it again), nor one it has already used for
 * itself LEARNING_USES_PER_HOUR times in the last hour, which app.mark_for_itself would refuse. Whether the Mate was
 * invited in the last EXPLORE_INVITATION_HOURS is the database's to say, when the invitation is claimed.
 */
export function explorations(
  scene: Readonly<{ crew: readonly ChannelMate[]; actions: readonly DeviceActionSummary[]; actsOnItsOwn: boolean; now: number; uses: readonly ForItselfUse[] }>,
): Map<string, Readonly<{ id: string; label: string }>> {
  const invited = new Map<string, Readonly<{ id: string; label: string }>>();
  if (!scene.actsOnItsOwn) return invited;
  const hourAgo = scene.now - 3_600_000;
  for (const mate of scene.crew) {
    if (mate.body === null || openAction(scene.actions, mate).myAction !== undefined) continue;
    const body = mate.body;
    const spent = (capability: string) => scene.uses.filter((use) => use.mateId === mate.id && use.providerId === body.providerId
      && use.capability === capability && Date.parse(use.createdAt) > hourAgo).length >= LEARNING_USES_PER_HOUR;
    const failed = (capability: string) => body.capabilities.some((own) => own.name === capability && own.status === "unavailable");
    const unexplored = ownBody(mate, { actions: scene.actions, actsOnItsOwn: scene.actsOnItsOwn, now: scene.now }).actions
      .filter((action): action is typeof action & { id: string } => action.unexplored === true && typeof action.id === "string")
      .filter((action) => !failed(action.id) && !spent(action.id))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const first = unexplored[0];
    if (first !== undefined) invited.set(mate.id, { id: first.id, label: first.label ?? first.what });
  }
  return invited;
}

/** A Mate learns its own Body (Requirement 4.4): the Learning_Uses of one action a Mate may make in any hour; app.mark_for_itself holds the same number. */
export const LEARNING_USES_PER_HOUR = 10;

/** A Mate learns its own Body (Requirement 4.3): a Mate is invited to explore at most once in this many hours; app.claim_explore_invitation holds the same number. */
export const EXPLORE_INVITATION_HOURS = 6;

/** A turn without the view it named. */
function withoutSaveView(turn: MateTurn): MateTurn {
  const kept: { -readonly [K in keyof MateTurn]?: MateTurn[K] } = { ...turn };
  delete kept.saveView;
  return kept as MateTurn;
}

/** A turn without what it learned. */
function withoutLearned(turn: MateTurn): MateTurn {
  const kept: { -readonly [K in keyof MateTurn]?: MateTurn[K] } = { ...turn };
  delete kept.learned;
  return kept as MateTurn;
}

/** The words of the private Explore Perception (Requirement 4.3). */
export function exploreInvitation(label: string): string {
  return `Your Body has something you have not explored yet: ${label}. Explore it for yourself when nothing more pressing is going on.`;
}

/** Speaking in the Channel as a member: everyone hears it, and each Mate chooses whether to answer. It starts a new Moment. */
export async function postMemberMessage(
  repositories: TenantRepositories,
  input: Readonly<{
    environmentId: string; userId: string; label: string; text: string; mentionedMateIds: readonly string[];
    /** The picture the member showed with it, already checked as theirs. */
    mediaIds?: readonly string[];
    /** The id the member's browser gave the line, so a retry finds it instead of posting it again. */
    clientId?: string;
  }>,
): Promise<ChannelMessageRecord> {
  const message = await repositories.channel.post({
    environmentId: input.environmentId,
    senderKind: "member",
    senderUserId: input.userId,
    senderLabel: input.label,
    addresseeMateIds: input.mentionedMateIds,
    wakeReason: "member",
    body: input.text,
    ...(input.mediaIds === undefined || input.mediaIds.length === 0 ? {} : { mediaIds: input.mediaIds }),
    ...(input.clientId === undefined ? {} : { request: { clientId: input.clientId } }),
  });
  await deliverMessage(repositories, input.environmentId, message);
  return message;
}

/** Links an Observation that names its own device's action to that action. True only when the database linked it. */
async function linkActionResult(repositories: TenantRepositories, environmentId: string, observation: ChannelObservation): Promise<boolean> {
  const fact = typeof observation.fact === "object" && observation.fact !== null ? observation.fact as Record<string, unknown> : {};
  if (typeof fact.answersAction !== "string") return false;
  try {
    await repositories.deviceActions.recordActionResult(fact.answersAction, observation.id);
  } catch (error) {
    // Not this device's action, not in this World, or not picked up yet: an ordinary reading.
    if (error instanceof DeviceActionError) return false;
    throw error;
  }
  // The result is here: report the action now, if it has finished, instead of waiting out its time.
  await repositories.pendingWork.enqueue({
    environmentId, kind: "action_outcome", payload: { actionId: fact.answersAction, waited: true },
    dedupeKey: `outcome:${fact.answersAction}:result`,
  });
  return true;
}

/**
 * How an action went: the classifier's reason, in place of the device's own summary (Classify outcomes, Requirement 7.3).
 * Only an action that did not go ahead keeps the device's words too, because they say why it was not sent.
 */
function outcomeBody(action: DeviceActionSummary, outcome: ActionOutcome, reason: string): string {
  const said = typeof action.response?.summary === "string" && action.response.summary.trim() !== "" ? action.response.summary.trim() : null;
  const label = action.label.charAt(0).toUpperCase() + action.label.slice(1);
  if (action.commandStatus === "not_sent") return `${label} didn't go ahead. ${reason}${said === null ? "" : ` ${said}`}`;
  if (outcome === "failed") return `${label} failed. ${reason}`;
  if (outcome === "inconclusive") return `${label}: not sure it happened. ${reason}`;
  return `${label}: ${reason}`;
}

/** A reading of the action's own device as an Evidence_Item: taken at the device's own time when it gave one. */
function evidenceOf(reading: ChannelObservation, actionId: string, resultObservationId: string | null): EvidenceItem {
  const fact = typeof reading.fact === "object" && reading.fact !== null ? reading.fact as Record<string, unknown> : {};
  return {
    id: reading.id, capability: reading.observationType, value: "value" in fact ? fact.value : null,
    at: reading.sourceTime ?? reading.at, receivedAt: reading.at, source: "observation",
    answersAction: reading.id === resultObservationId,
    answersOtherAction: typeof fact.answersAction === "string" && fact.answersAction !== actionId,
  };
}

/** The one more turn a Moving_Mate gets when its turn after a look left its open loop with no next move. */
export const KEEP_MOVING_REQUEST = "Your movement loop is still open and your device is waiting where it stopped, but your last answer did not move it. Send your next move now, or end the loop and say why. If your last move was refused, myRefusal says why.";

/** How a sequence may end and leave its loop open, as the board's Look_Again names it. */
const LOOP_GOES_ON: ReadonlySet<string> = new Set(["completed", "guard_failure"]);

/**
 * A Look_Again links to the sequence it followed, and ends the loop when the sequence ended any way but completing
 * every step or being stopped by a guard (the Body stopped where it was and waits for the Mate's next move). A failed
 * look leaves the loop open: the Mate can move or look again. The Moving_Mate is woken either way, so it can say what
 * happened.
 */
async function settleLookAgain(repositories: TenantRepositories, environmentId: string, observation: ChannelObservation): Promise<void> {
  const fact = typeof observation.fact === "object" && observation.fact !== null ? observation.fact as Record<string, unknown> : {};
  try {
    if (typeof fact.askedFor === "string") await repositories.deviceActions.linkLookAgain(fact.askedFor, observation.id);
    const why = fact.terminalReason === "stale" ? "stale"
      : typeof fact.terminalReason === "string" && !LOOP_GOES_ON.has(fact.terminalReason) ? "not_completed" : null;
    if (why !== null) await repositories.deviceActions.closeLoop(environmentId, observation.providerId, why);
  } catch (error) {
    if (!(error instanceof DeviceActionError)) throw error;
  }
}

const enqueue = async (
  repositories: TenantRepositories,
  job: ClaimedWork,
  kind: PendingWorkKind,
  payload: Record<string, unknown>,
  dedupeKey?: string,
) => {
  await repositories.pendingWork.enqueue({ environmentId: job.environmentId, kind, payload, ...(dedupeKey ? { dedupeKey } : {}) });
};

async function loadScene(repositories: TenantRepositories, environmentId: string, observationId: string | null, now = Date.now()) {
  const direction = await repositories.channel.direction(environmentId);
  const crew = await repositories.channel.crew(environmentId);
  const recent = await repositories.channel.recent(environmentId, RECENT_LINES);
  const summary = await repositories.channel.summary(environmentId);
  const facts = await repositories.channel.worldFacts(environmentId);
  const worldDecisions = await repositories.channel.worldDecisions(environmentId);
  const observation = observationId === null ? null : await repositories.channel.observation(environmentId, observationId);
  const stillKey = observation === null ? null : await repositories.channel.stillKey(environmentId, observation.mediaIds);
  const clock = worldClock(direction?.timeZone ?? "UTC");
  return {
    world: { name: direction?.name ?? "", description: direction?.description ?? "", now: clock(new Date(now).toISOString()) },
    now,
    clock,
    scenario: direction?.scenario ?? "",
    situation: summary?.summary ?? "",
    facts: givenFacts(facts, clock),
    decisions: givenDecisions(worldDecisions, clock),
    actsOnItsOwn: direction?.actsOnItsOwn ?? false,
    crew,
    /** Times in the World's own clock, for the models; `at` stays exact for the code's own checks. */
    lines: recent.map(toLine),
    /** Proposals the database refused, newest last, from the notes the worker posted. */
    refusals: recent.filter((message) => message.senderKind === "director" && isRefusal(message.request?.refused))
      .map((message) => ({ mateIds: message.addresseeMateIds, at: message.createdAt, ...(message.request!.refused as Refusal) })),
    told: recent.map((message) => ({ ...toLine(message), at: clock(message.createdAt) })),
    /** Who spoke in the latest lines: names for recall tags, and the members, by id. */
    speakers: {
      names: [...new Set(recent.filter((message) => message.senderKind === "mate" || message.senderKind === "member").map((message) => message.senderLabel))],
      memberIds: [...new Set(recent.flatMap((message) => (message.senderUserId === undefined ? [] : [message.senderUserId])))],
    },
    observation,
    stillKey,
    /** The raw lines, for what a line carries beyond what the models are told. */
    messages: recent,
  };
}

type Scene = Awaited<ReturnType<typeof loadScene>> & {
  actions: readonly DeviceActionSummary[];
  /** A Mate knows its Body: what else limits each speaking Mate's Body now. */
  bodies?: ReadonlyMap<string, BodyState>;
};

/** What limits a Mate's Body now beyond its capabilities' own state: its speaker, and its For_Itself uses. */
type BodyState = Readonly<{ speech: MateSpeechState | null; uses: readonly ForItselfUse[] }>;

/**
 * Each Mate's speaker state and For_Itself uses, read only for a Body that has a speaker, or an action that gives
 * something back: a Body with neither needs nothing more than its capabilities.
 */
async function bodyStates(repositories: TenantRepositories, environmentId: string, mates: readonly ChannelMate[]): Promise<Map<string, BodyState>> {
  const states = new Map<string, BodyState>();
  const gives = (mate: ChannelMate) => (mate.body?.capabilities ?? []).some((capability) =>
    capability.kind === "physical_action" && forMate(capability.action) && capability.action !== undefined && capability.action.returns !== "nothing");
  const speaks = (mate: ChannelMate) => (mate.body?.capabilities ?? []).some((capability) => capability.action?.do === SPEAK_VERB);
  const uses = mates.some(gives) ? await repositories.deviceActions.forItselfUses(environmentId) : [];
  for (const mate of mates) {
    if (mate.body === null) continue;
    states.set(mate.id, {
      speech: speaks(mate) ? await repositories.voice.mateSpeechState(environmentId, mate.id) : null,
      uses: uses.filter((use) => use.mateId === mate.id && use.providerId === mate.body!.providerId),
    });
  }
  return states;
}

/** A Mate's own Body as Capability_Briefs (Requirement 1): every capability, what it is for, and what limits it now. */
export function ownBody(
  mate: ChannelMate,
  context: Readonly<{ actions: readonly DeviceActionSummary[]; actsOnItsOwn: boolean; now: number; state?: BodyState }>,
): BodyBriefs {
  const readings = new Map((mate.body?.senseReadings ?? []).map((reading) => [reading.observationType, reading]));
  const capabilities = (mate.body?.capabilities ?? []).map((capability) => {
    const reading = capability.ownerEnabled === false ? undefined : readings.get(capability.name);
    const latest = reading === undefined ? null : latestOf(capability, reading, context.now);
    return latest === null ? capability : { ...capability, latest };
  });
  return capabilityBriefs(capabilities, {
    actsOnItsOwn: context.actsOnItsOwn,
    busy: openAction(context.actions, mate).myAction !== undefined,
    speech: context.state?.speech ?? null,
    uses: (context.state?.uses ?? []).map((use) => ({ capability: use.capability, at: use.createdAt })),
    now: context.now,
  });
}

/**
 * How long ago an event sense's latest reading may be and still be told as "last happened" (A Mate knows its Body,
 * Requirement 1.7): the age past which a reading is called old (OLD_READING_MINUTES, three hours).
 */
export const LATEST_EVENT_MINUTES = OLD_READING_MINUTES;

/** "just now", "5 minutes ago", "3 hours ago", "2 days ago". */
export function agoText(at: string, now: number): string {
  const minutes = Math.max(0, Math.floor((now - Date.parse(at)) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  return `${Math.floor(hours / 24)} days ago`;
}

/**
 * A sense's latest reading as its brief gives it (Requirement 1.7), or null when there is nothing to give. A state:
 * its latest value and how old it is. An event (its entry reports events, or its trigger is an event and its entry does
 * not say it reports a state), a picture, or something heard: only when it last happened, and nothing once that is older
 * than LATEST_EVENT_MINUTES. Never the words heard, and never the picture.
 */
export function latestOf(capability: ChannelCapability, reading: ChannelObservation, now: number): string | null {
  const at = reading.sourceTime ?? reading.at;
  const ago = agoText(at, now);
  const recent = now - Date.parse(at) <= LATEST_EVENT_MINUTES * 60_000;
  if (capability.heard === true || isHeard(reading)) return recent ? `Someone last spoke to you ${ago}.` : null;
  if (/frame-observation$/u.test(capability.name)) return recent ? `Last picture taken ${ago}.` : null;
  const trigger = typeof capability.trigger === "object" && capability.trigger !== null ? capability.trigger as { kind?: unknown } : {};
  if (capability.reports === "event" || (trigger.kind === "event" && capability.reports !== "state")) return recent ? `Last happened ${ago}.` : null;
  return `Latest: ${readingSays(reading).replace(/[.\s]+$/u, "")} (${ago}).`;
}

/** A Thought as the speaker needs it: what it thought and how much it wanted to speak. */
type HeldThought = Readonly<{
  mateId: string; urgeStep: UrgeStep | null; urge: number; scaledUrge: number; importance: number; reason: string; text: string; cites: readonly string[];
}>;

/** The highest Urge_Step whose number the Urge reaches: for a Thought kept before steps existed, which has only the number. */
function stepOf(urge: number): UrgeStep {
  return URGE_STEPS.filter((step) => URGE_STEP_VALUES[step] <= urge).at(-1) ?? "nothing";
}

/** The reading a Mate's own Body sensed, if that is what the scene is about. */
function sensedBy(scene: Scene, mate: ChannelMate): ChannelObservation | null {
  return scene.observation !== null && scene.observation.providerId === mate.body?.providerId ? scene.observation : null;
}

/** Why a Mate is speaking, from what it perceived. */
function wakeFor(perception: PerceivePayload["perception"], heartbeat: boolean): MateTurnInput["wake"] {
  return heartbeat ? "heartbeat" : perception.from === "reading" ? "trigger" : perception.from === "member" ? "member"
    : perception.from === "mate" ? "mention" : "director";
}

/** What a Mate is, believes, and has just sensed: the part of a turn or a Thought that is its own. */
function mateSide(scene: Scene, mate: ChannelMate, recalled: RecallSet, movement: Awaited<ReturnType<typeof movementFor>>) {
  const profile = mate.profile;
  return {
    ...crewMember(mate),
    // Its own Body, brief by brief; another Mate's Body is never given this way (Requirement 1.5).
    ...ownBody(mate, { actions: scene.actions, actsOnItsOwn: scene.actsOnItsOwn, now: scene.now, ...withState(scene.bodies?.get(mate.id)) }),
    ...turnInnerLife(mate.continuity, scene.crew, recalled),
    traits: strings(profile.personalityTraits),
    recurringConcerns: strings(profile.recurringConcerns),
    establishedFacts: strings(profile.establishedFacts),
    ...(typeof profile.voice === "string" && profile.voice.trim() ? { voice: profile.voice.trim() } : {}),
    ...(typeof profile.lens === "string" && profile.lens.trim() ? { lens: profile.lens.trim() } : {}),
    ...(typeof profile.background === "string" && profile.background.trim() ? { background: profile.background.trim() } : {}),
    ...(strings(profile.sampleLines).length > 0 ? { sampleLines: strings(profile.sampleLines) } : {}),
    latestReports: (mate.body?.latest ?? []).map((report) => ({ at: scene.clock(report.at), summary: observationSummary(report, scene.now), ...deviceOutput(report) })),
    ...bodyKnowledge(mate, scene.now),
    ...(movement === undefined ? {} : { movement }),
  };
}

/** A Mate learns its own Body: what it learned about the Body it has now and still holds, newest first; absent when nothing. */
function bodyKnowledge(mate: ChannelMate, now: number): { bodyKnowledge?: BodyKnowledgeEntry[] } {
  const held = mate.body?.knowledge ?? [];
  return held.length === 0 ? {} : {
    bodyKnowledge: held.map((fact) => ({ id: fact.id, capability: fact.capability, fact: fact.fact, ago: agoWords(Date.parse(fact.at), now) })),
  };
}

/** The sense of a Mate's own Body that heard this Observation, or null when it is not what a person said to it. */
function heardBy(mate: ChannelMate, observation: ChannelObservation): Pick<ChannelCapability, "reachesAs"> | null {
  const sense = (mate.body?.capabilities ?? []).find((capability) => capability.name === observation.observationType && capability.kind === "read");
  return isHeard(observation) || sense?.heard === true ? sense ?? {} : null;
}

/** A Heard_Line as the Mate is given it in its turn: in its sense's words, and reminded it can answer aloud when it can. */
function heardSaid(scene: Scene, mate: ChannelMate, observation: ChannelObservation): string | null {
  const sense = heardBy(mate, observation);
  if (sense === null) return null;
  const briefs = ownBody(mate, { actions: scene.actions, actsOnItsOwn: scene.actsOnItsOwn, now: scene.now, ...withState(scene.bodies?.get(mate.id)) });
  const aloud = briefs.actions.some((action) => action.sayAloud === true && (action.limits ?? []).length === 0);
  return heardSummary(observation, { ...(sense.reachesAs === undefined ? {} : { reachesAs: sense.reachesAs }), aloud });
}

/** Whether a Mate can say something aloud now: its Body has a speaker that works, that the owner has on, outside quiet hours. */
async function canSayAloud(repositories: TenantRepositories, environmentId: string, mateId: string, capabilities: readonly ChannelCapability[]): Promise<boolean> {
  const speaker = capabilities.find((capability) => capability.kind === "physical_action" && capability.action?.do === SPEAK_VERB);
  if (speaker === undefined || speaker.status !== "available" || speaker.ownerEnabled === false) return false;
  const state = await repositories.voice.mateSpeechState(environmentId, mateId);
  return state !== null && state.speakEnabled && state.speakWorking && !state.quietNow;
}

function withState(state: BodyState | undefined): { state?: BodyState } {
  return state === undefined ? {} : { state };
}

/** What a Mate is given to take its turn. */
function speakInput(
  scene: Scene, mate: ChannelMate, recalled: RecallSet, movement: Awaited<ReturnType<typeof movementFor>>,
  sensed: ChannelObservation | null, image: Uint8Array | null,
  more: Readonly<{
    wake: MateTurnInput["wake"]; request?: string; addressedBy?: string; thought?: MateThought; unreported?: readonly OwnReading[];
    shown?: MateTurnInput["shown"]; clips?: readonly OwnClip[];
  }>,
): MateTurnInput {
  return {
    world: scene.world,
    scenario: scene.scenario,
    situation: scene.situation,
    facts: scene.facts,
    decisions: scene.decisions,
    // After a Look_Again in its own open loop, its answer must carry its next move or end the loop.
    mate: mateSide(scene, mate, recalled, movement !== undefined && movement.loop !== null
      && sensed?.observationType === LOOK_AGAIN && sensed.providerId === mate.body?.providerId ? { ...movement, mustMove: true } : movement),
    crew: scene.crew.filter((member) => member.id !== mate.id).map((member) => crewMember(member, scene.actions)),
    // Direction is for the owner to see; to the Mates it is private stage direction.
    recent: scene.told.filter((line) => line.kind !== "director"),
    wake: more.wake,
    actsOnItsOwn: scene.actsOnItsOwn,
    ...openAction(scene.actions, mate),
    ...refusedAction(scene.refusals, scene.actions, mate, scene.messages),
    ...(more.request ? { request: more.request } : {}),
    ...(more.addressedBy ? { addressedBy: more.addressedBy } : {}),
    ...(more.thought === undefined ? {} : { thought: more.thought }),
    ...(more.unreported === undefined || more.unreported.length === 0 ? {} : { unreported: more.unreported }),
    ...(more.shown === undefined ? {} : { shown: more.shown }),
    ...(more.clips === undefined || more.clips.length === 0 ? {} : { clips: more.clips }),
    ...(sensed === null ? {} : {
      sensed: {
        id: sensed.id, source: heardBy(mate, sensed) === null ? sensed.providerAlias : HEARD_SOURCE, at: scene.clock(sensed.at),
        summary: heardSaid(scene, mate, sensed) ?? observationSummary(sensed, scene.now), ...deviceOutput(sensed),
        ...(image === null ? {} : { image }),
      },
    }),
  };
}

/** How many of its own Body's clips a Mate is offered, and how old the oldest may be. */
const OWN_CLIPS = 3;
const OWN_CLIP_HOURS = 24;

/**
 * Camera detections with clips: the latest clips its own Body recorded, which it may show the Channel. Only their ids
 * and what each detection reported reach the Mate, never the clip itself (Requirement 5.3).
 */
async function ownClips(
  repositories: TenantRepositories, environmentId: string, mate: ChannelMate,
  scene: Readonly<{ clock: (iso: string) => string; now: number }>,
): Promise<readonly OwnClip[]> {
  if (mate.body === null) return [];
  const clips = await repositories.channel.deviceClips(environmentId, mate.body.providerId, OWN_CLIPS);
  return clips
    .filter((clip) => scene.now - Date.parse(clip.at) <= OWN_CLIP_HOURS * 3_600_000)
    .map((clip) => ({ id: clip.id, of: clip.observationId, at: scene.clock(clip.at), summary: clip.summary }));
}

/** The readings only this Mate's own Body reported since the member's previous line that the member has not been told. */
function ownReadings(scene: Readonly<{ own: ReadonlyMap<string, readonly ChannelObservation[]>; clock: (iso: string) => string; now: number }>, mate: ChannelMate): OwnReading[] {
  return (scene.own.get(mate.id) ?? []).map((reading) => ({
    id: reading.id, source: reading.providerAlias, at: scene.clock(reading.at), summary: observationSummary(reading, scene.now), ...deviceOutput(reading),
  }));
}

/** What a Mate is given to think about one Perception. */
function thoughtInput(
  scene: Scene, mate: ChannelMate, recalled: RecallSet, perception: PerceivePayload["perception"], image: Uint8Array | null,
  more: Readonly<{
    movement: Awaited<ReturnType<typeof movementFor>>; lastSaid: string | null; spokenTo?: boolean; unreported?: readonly OwnReading[];
    /** Who showed the Channel the picture given as `image`, when someone did. */
    shownBy?: string;
    /** Its own Body's recent clips, which its line may show. */
    clips?: readonly OwnClip[];
  }>,
): ThoughtInput {
  const side = mateSide(scene, mate, recalled, more.movement);
  return {
    world: scene.world,
    scenario: scene.scenario,
    situation: scene.situation,
    facts: scene.facts,
    decisions: scene.decisions,
    mate: side,
    crew: scene.crew.filter((member) => member.id !== mate.id).map((member) => crewMember(member, scene.actions)),
    recent: scene.told.filter((line) => line.kind !== "director"),
    perception: {
      id: perception.id, kind: perception.kind, at: scene.clock(perception.at), source: perception.source,
      // A reading's age is worked out now, when the Mate reads it, not when it was delivered. A Heard_Line keeps the words
      // it was delivered with: a person near its Body speaking to it.
      summary: perception.from === "reading" && perception.kind !== "told" && scene.observation?.id === perception.id
        ? observationSummary(scene.observation, scene.now) : perception.summary,
      ...(perception.reported === undefined ? {} : { reported: perception.reported }),
      ...(image === null ? {} : { image }),
      ...(image === null || more.shownBy === undefined ? {} : { shownBy: more.shownBy }),
    },
    lastSaid: more.lastSaid,
    ...(more.spokenTo === true ? { spokenTo: true } : {}),
    ...(more.unreported === undefined || more.unreported.length === 0 ? {} : { unreported: more.unreported }),
    ...(more.clips === undefined || more.clips.length === 0 ? {} : { clips: more.clips }),
  };
}

/** How a Mate's description of a picture is labeled (Requirement 4.4): the label memory gives what a character says it means. */
const PICTURE_LABEL: AccountLabel = "character_interpretation";

function toLine(message: ChannelMessageRecord): ChannelLine {
  // Kept only with a shown picture.
  const picture = message.request?.picture;
  return {
    id: message.id, speaker: message.senderLabel, kind: message.senderKind, text: lineText(message), at: message.createdAt,
    // A description of a picture is always its speaker's interpretation, whatever the line was stored with.
    ...(typeof picture === "string" ? { picture, pictureLabel: PICTURE_LABEL } : {}),
    // Words a Mate said aloud, so the others know the room heard them.
    ...(message.senderKind === "mate" && message.request?.saidAloud === true ? { saidAloud: true as const } : {}),
  };
}

export function crewMember(mate: ChannelMate, actions: readonly DeviceActionSummary[] = []): CrewMember {
  const capabilities = mate.body?.capabilities ?? [];
  const underway = openAction(actions, mate).myAction;
  return {
    ...(underway === undefined ? {} : { underway }),
    id: mate.id,
    name: mate.name,
    identitySummary: typeof mate.profile.identitySummary === "string" ? mate.profile.identitySummary : "",
    body: mate.body?.alias ?? null,
    // Another Mate's Body is told only by what it can sense in use (a sense that is Off is its own Mate's to know).
    senses: capabilities.filter((capability) => (capability.kind === "read" || capability.kind === "query") && capability.ownerEnabled !== false)
      .map((capability) => ({
        what: capability.summary, working: capability.status === "available",
        ...(/frame-observation$/u.test(capability.name) ? { takesPictures: true } : {}),
        ...(isFacing(capability.facing) ? { facing: capability.facing } : {}),
      })),
    actions: capabilities.filter((capability) => capability.kind === "physical_action" && forMate(capability.action))
      .map((capability) => ({
        what: capability.action?.does ?? capability.summary, working: capability.status === "available", id: capability.name,
        ...(capability.action !== undefined && NO_APPROVAL_VERBS.includes(capability.action.do) ? { noApproval: true } : {}),
        ...(capability.action === undefined ? {} : {
          label: actionLabel({ name: capability.name, summary: capability.summary, action: capability.action }),
          settings: capability.action.settings ?? {},
          returns: capability.action.returns,
          ...(capability.action.within === undefined ? {} : { within: capability.action.within }),
        }),
      })),
  };
}

function isFacing(value: unknown): value is NonNullable<CrewMember["senses"][number]["facing"]> {
  return typeof value === "string" && ["forward", "rear", "left", "right", "up", "down"].includes(value);
}

/** How what a Body heard reaches its Mate when its sense entry gives no words of its own (`reachesAs`). */
export const HEARD_REACHES_AS = "A person near your Body spoke to you";

/**
 * What a Body heard, as its Mate is told it (A Mate knows its Body, Requirement 5.1): a person near it speaking to it,
 * in its sense entry's own words, with the words as the speech service made them out, which may be wrong. Never a log,
 * a record or something overheard, and never who the person is. With `aloud`, it is reminded it can answer aloud.
 */
export function heardSummary(observation: Pick<ChannelObservation, "fact">, how: Readonly<{ reachesAs?: string; aloud?: boolean }> = {}): string {
  const fact = typeof observation.fact === "object" && observation.fact !== null ? observation.fact as Record<string, unknown> : {};
  const words = typeof fact.words === "string" ? fact.words.trim() : "";
  const opening = (how.reachesAs?.trim() || HEARD_REACHES_AS).replace(/[.\s]+$/u, "");
  const said = words === "" ? `${opening}, but the speech service made out no words.`
    : `${opening}. As the speech service made it out, they said (it may be wrong): "${words}"`;
  return how.aloud === true ? `${said} You can answer aloud.` : said;
}

/** Where a Heard_Line comes from, as its Mate is told it: someone near it, never a device or a name. */
export const HEARD_SOURCE = "a person near you";

/** What a board's speaker reads after it played a line through to the end without an error. */
const SPEAKER_PLAYED = "played";

/** An Observation of what a board heard, as the server's transcription marks it. */
export function isHeard(observation: Pick<ChannelObservation, "fact">): boolean {
  return typeof observation.fact === "object" && observation.fact !== null && (observation.fact as Record<string, unknown>).heard === true;
}

/**
 * What a reading says, as the Mates are given it; with `now`, a Tuya reading also says how long ago its device reported
 * it, and when that is old. What a board heard is the words, labelled as the speech service's and possibly wrong.
 */
export function observationSummary(observation: ChannelObservation, now?: number): string {
  if (isHeard(observation)) return heardSummary(observation);
  const said = readingSays(observation);
  const age = now === undefined ? null : readingAge(observation, now);
  return age === null ? said : `${said} (${age.old ? "old reading, " : ""}reported ${age.text})`;
}

function readingSays(observation: ChannelObservation): string {
  const fact = typeof observation.fact === "object" && observation.fact !== null ? observation.fact as Record<string, unknown> : {};
  if (typeof fact.summary === "string" && fact.summary.trim()) return fact.summary.trim();
  const value = fact.value === undefined ? "" : ` ${String(fact.value)}${typeof fact.unit === "string" ? fact.unit : ""}`;
  return `${observation.observationType.replaceAll("_", " ")}${value}`.trim();
}

/** The longest a device's own output is given to a Mate; a run's path, for one, can be long. */
const DEVICE_OUTPUT_MAX = 1_500;

/**
 * What the device itself sent for a reading, apart from its summary, as it sent it: whatever the device or its
 * driver put in the fact, with no wording of ours, so any device's output reaches its Mate the same way.
 */
export function deviceOutput(observation: Pick<ChannelObservation, "fact">): { reported?: string } {
  if (typeof observation.fact !== "object" || observation.fact === null || Array.isArray(observation.fact)) return {};
  // The capability is our routing, not what the device sent.
  const rest = Object.fromEntries(Object.entries(observation.fact as Record<string, unknown>)
    .filter(([key]) => key !== "summary" && key !== "capability" && key !== "keptAudioId"));
  if (Object.keys(rest).length === 0) return {};
  const text = JSON.stringify(rest);
  return { reported: text.length <= DEVICE_OUTPUT_MAX ? text : `${text.slice(0, DEVICE_OUTPUT_MAX - 1)}…` };
}

/**
 * Whether any reading an action brought back fired its trigger, and so already reached the device's Mate. A reading its
 * own observation job already judged is in the recorded judgement's `recent`, which says whether it fired. Any other is
 * predicted as its own job will judge it, from the recorded judgement on, in the order the readings arrived. Nothing is
 * recorded here: each reading's own observation job judges and records it.
 */
async function anyReadingFired(
  repositories: TenantRepositories, environmentId: string, providerId: string,
  readings: readonly ChannelObservation[], routing: ObservationRouting, at: number,
): Promise<boolean> {
  const capabilities = routing.capabilities as unknown as CapabilityDeclaration[];
  const settings = routing.triggerSettings as TriggerSettings;
  const last = new Map<string, TriggerJudgement | null>();
  for (const reading of [...readings].sort((a, b) => Date.parse(a.at) - Date.parse(b.at))) {
    const judged = judgedCapability(reading, capabilities, settings);
    if (judged !== null && !last.has(judged)) last.set(judged, await repositories.channel.takeTriggerJudgement(environmentId, providerId, judged));
    const recorded = judged === null ? null : last.get(judged) ?? null;
    const known = recentJudged(recorded).find((each) => each.id === reading.id);
    if (known !== undefined) {
      if (known.fired) return true;
      continue;
    }
    const decision = evaluateTrigger(reading, recorded, capabilities, settings, at);
    if (decision.fires) return true;
    if (judged !== null && decision.judgement !== undefined) last.set(judged, decision.judgement);
  }
  return false;
}

export function cardText(observation: ChannelObservation, reason: string): string {
  let said = observationSummary(observation);
  // A Card does not repeat that the device's own time was not available: it tells a reader nothing.
  const fact = typeof observation.fact === "object" && observation.fact !== null ? observation.fact as Record<string, unknown> : {};
  if (fact.deviceTime === "unknown" && said.endsWith(DEVICE_TIME_UNKNOWN)) said = said.slice(0, -DEVICE_TIME_UNKNOWN.length).trimEnd();
  // A summary may already end in a full stop, as a Tuya event's does: one stop between the two, never two.
  return `${said.replace(/\.$/, "")}. ${reason}`.slice(0, 2_000);
}

/** One of the Mate's own actions that is still waiting for a person or running, told plainly. */
function openAction(actions: readonly DeviceActionSummary[], mate: ChannelMate): { myAction?: string } {
  const open = actions.find((action) => action.providerId === mate.body?.providerId && action.finishedAt === null
    && (action.approvalStatus === "pending" || action.approvalStatus === "approved"));
  if (open === undefined) return {};
  const what = open.label;
  return { myAction: open.approvalStatus === "pending" ? `${what}: waiting for a person to approve it`
    : open.commandStatus === "claimed" ? `${what}: running now` : `${what}: approved, about to start` };
}

type Refusal = { what: string; reason: string };

function isRefusal(value: unknown): value is Refusal {
  return typeof value === "object" && value !== null
    && typeof (value as Refusal).what === "string" && typeof (value as Refusal).reason === "string";
}

/** Its latest refused proposal, unless it has had an action recorded since or one is still open. */
function refusedAction(
  refusals: readonly (Refusal & { mateIds: readonly string[]; at: string })[],
  actions: readonly DeviceActionSummary[],
  mate: ChannelMate,
  lines: readonly ChannelMessageRecord[] = [],
): { myRefusal?: string } {
  const refused = refusals.filter((refusal) => refusal.mateIds.includes(mate.id)).at(-1);
  if (refused === undefined || mate.body === null) return {};
  // Words not said aloud: told until the Mate's words are said aloud again, whatever else its Body does.
  if (refused.what === UNSAID) {
    const spokenSince = lines.some((line) => line.senderKind === "mate" && line.senderMateId === mate.id
      && line.request?.saidAloud === true && line.createdAt > refused.at);
    return spokenSince ? {} : { myRefusal: `${refused.what}: ${refused.reason}` };
  }
  const since = actions.some((action) => action.providerId === mate.body?.providerId && action.createdAt > refused.at);
  const open = Object.keys(openAction(actions, mate)).length > 0;
  return since || open ? {} : { myRefusal: `${refused.what}: ${refused.reason}` };
}

/** What a note about words that were not said aloud calls them. */
const UNSAID = "saying it aloud";

/** Folds the World's lines in later, once the exchange has had a moment to finish. */
async function wrapUpLater(repositories: TenantRepositories, job: ClaimedWork, delayMs = WRAP_UP_DELAY_MS): Promise<void> {
  await repositories.pendingWork.enqueue({
    environmentId: job.environmentId, kind: "wrap_up", payload: {}, dedupeKey: "wrap_up",
    runAfter: new Date(Date.now() + delayMs),
  });
}

/**
 * What a Mate believes, wants, feels about the others, and remembers, from its stored continuity, for its reflection. Its
 * memories are the ones that fit the turn, each marked in its text with where it came from.
 */
export function innerLife(
  stored: Readonly<Record<string, unknown>>,
  crew: readonly ChannelMate[],
  /** What was recalled for this turn. A caller that also records what the Mate was given passes the one result it used. */
  recalled: RecallSet = recall(stored, { now: new Date().toISOString(), tags: [], words: [], memberIds: [] }),
): InnerLife {
  const continuity = upgradeContinuity(stored);
  const records = (key: string) => (Array.isArray(continuity[key]) ? continuity[key] as unknown[] : [])
    .filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null && !isRetired(item));
  const names = new Map(crew.map((mate) => [mate.id, mate.name]));
  return {
    beliefs: recalled.beliefs.map((belief) => ({
      summary: belief.summary,
      disposition: belief.disposition as InnerLife["beliefs"][number]["disposition"],
    })),
    goals: records("goals").flatMap((goal) => (typeof goal.summary === "string" && goal.status === "active" ? [goal.summary] : [])),
    feelings: records("relationships").flatMap((relationship) => {
      const about = names.get(String(relationship.otherMateId));
      return about !== undefined && typeof relationship.summary === "string" ? [{ about, summary: relationship.summary }] : [];
    }),
    memories: recalled.memories.flatMap((memory) => (memory.text === "" ? [] : [withKinds(memory.text, memory.kinds)])),
    ...(recalled.people.length === 0 ? {} : { people: recalled.people.map(({ name, learned }) => ({ name, learned })) }),
  };
}

/** What a Mate's turn or Thought is given of its inner life: as `innerLife`, but each memory and belief carries where it came from as a field. */
export function turnInnerLife(stored: Readonly<Record<string, unknown>>, crew: readonly ChannelMate[], recalled: RecallSet): TurnInnerLife {
  const { goals, feelings, people } = innerLife(stored, crew, recalled);
  return {
    beliefs: recalled.beliefs.map((belief) => ({
      summary: belief.summary, disposition: belief.disposition as TurnInnerLife["beliefs"][number]["disposition"], from: originsOf(belief.kinds),
    })),
    goals,
    feelings,
    memories: recalled.memories.filter((memory) => memory.text !== "").map((memory) => ({ id: memory.id, text: memory.text, from: originsOf(memory.kinds) })),
    ...(people === undefined ? {} : { people }),
  };
}

/** What a turn is about, so recall can choose what fits: the devices, Mates, and members in it and the words said. */
function recallTurnFor(now: number, parts: Readonly<{ tags: readonly (string | null | undefined)[]; texts: readonly string[]; memberIds: readonly string[] }>): RecallTurn {
  return {
    now: new Date(now).toISOString(),
    tags: parts.tags.filter((tag): tag is string => typeof tag === "string" && tag !== ""),
    words: parts.texts,
    memberIds: parts.memberIds,
  };
}

/** What a Mate's turn is about: its own device and what it sensed or was last told, who is talking, and what was said. */
function sceneRecallTurn(
  now: number,
  scene: Readonly<{ told: readonly ChannelLine[]; speakers: Readonly<{ names: readonly string[]; memberIds: readonly string[] }> }>,
  mate: ChannelMate,
  sensed: ChannelObservation | null,
): RecallTurn {
  return recallTurnFor(now, {
    tags: [mate.body?.alias, sensed?.providerAlias, ...(mate.body?.latest ?? []).map((report) => report.providerAlias), ...scene.speakers.names],
    texts: [
      ...scene.told.filter((line) => line.kind !== "director").map((line) => line.text),
      ...(sensed === null ? [] : [observationSummary(sensed)]),
      ...(mate.body?.latest ?? []).map((report) => observationSummary(report)),
    ],
    memberIds: scene.speakers.memberIds,
  });
}

/**
 * A Mate's continuity after it reflected on an exchange: its beliefs, goals,
 * and feelings as it now holds them, and the memory, if any, added to the rest.
 * Beliefs cite the Observations the exchange was about.
 */
export function grownContinuity(
  stored: Readonly<Record<string, unknown>>,
  reflection: Reflection,
  crew: readonly ChannelMate[],
  context: Readonly<{
    organizationId: string; environmentId: string; cited: readonly string[]; at: string;
    /** What the Exchange holds, for this Mate, so every Source is checked against it. */
    exchange: ExchangeRecords;
    /** The Channel sequence the Exchange ended at, and the time it covers. */
    exchangeThrough: number; from: string; to: string;
  }>,
): Record<string, unknown> {
  const continuity = upgradeContinuity(stored);
  const earlier = (key: string) => (Array.isArray(continuity[key]) ? continuity[key] as Record<string, unknown>[] : []);
  const idFor = (key: string, match: (item: Record<string, unknown>) => boolean) => {
    const found = earlier(key).find(match);
    return typeof found?.id === "string" ? found.id : randomUUID();
  };
  const citations = context.cited.map((factualRecordId) => ({ kind: "factual_record", factualRecordId }));
  const ids = new Map(crew.map((mate) => [mate.name, mate.id]));
  const day = context.at.slice(0, 10);
  const keep = reflection.decision.keep;
  const decision: CheckedDecision = {
    reason: reflection.decision.reason,
    sameAs: reflection.decision.sameAs,
    keep: keep === null ? null : {
      account: keep.account, take: keep.take, importance: keep.importance, about: keep.about,
      sources: checkSources(keep.sources, context.exchange).sources,
    },
    // Only members who spoke in the Exchange, and only from their own lines (Requirement 5).
    people: checkPeople(reflection.decision.people, context.exchange).people,
  };
  const merged = mergeDecision(continuity, decision, {
    organizationId: context.organizationId, environmentId: context.environmentId, at: context.at,
    from: context.from, to: context.to, exchangeThrough: context.exchangeThrough, newId: randomUUID,
  }).continuity;
  // A belief it lists by id is updated in place (so is one with exactly the same words); any other is new.
  // Beliefs it does not list stay as they are: Consolidation and later reflections revise them.
  const listed = new Map<string, Record<string, unknown>>();
  for (const belief of reflection.beliefs) {
    const active = earlier("beliefs").filter((item) => !isRetired(item));
    const found = active.find((item) => belief.id !== undefined && item.id === belief.id) ?? active.find((item) => item.summary === belief.summary);
    const id = typeof found?.id === "string" ? found.id : randomUUID();
    const earlierOf = (key: string) => (Array.isArray(found?.[key]) ? found[key] as unknown[] : []);
    const unique = (items: unknown[]) => [...new Map(items.map((item) => [JSON.stringify(item), item])).values()];
    listed.set(id, {
      id,
      summary: belief.summary,
      disposition: belief.disposition,
      reason: `As it stood after the Channel on ${day}.`,
      citations: unique([...earlierOf("citations"), ...citations]),
      sources: unique([...earlierOf("sources"), ...checkSources(belief.sources ?? [], context.exchange).sources]),
      formedFrom: earlierOf("formedFrom"),
    });
  }
  return continuityForSave({
    ...merged,
    beliefs: [...earlier("beliefs").filter((belief) => !listed.has(String(belief.id))), ...listed.values()],
    goals: reflection.goals.map((summary) => ({
      id: idFor("goals", (item) => item.summary === summary), summary, status: "active", reason: `Set in the Channel on ${day}.`, citations: [],
    })),
    relationships: reflection.feelings.flatMap((feeling) => {
      const otherMateId = ids.get(feeling.about);
      return otherMateId === undefined ? [] : [{
        id: idFor("relationships", (item) => item.otherMateId === otherMateId),
        otherMateId, summary: feeling.summary, reason: `As it stood after the Channel on ${day}.`, citations: [],
      }];
    }),
  }, new Date(context.at));
}

/** What the Mate was shown, in order: the running summary, observations, memories and messages, without Sensitive Configuration or binary data. */
function turnInputsJson(
  scene: ReturnType<typeof loadScene> extends Promise<infer T> ? T : never,
  mate: ChannelMate,
  sensed: ChannelObservation | null,
  /** The recall the Mate's prompt was built from: what is recorded is exactly what it was given. */
  recalled: RecallSet,
): unknown[] {
  const items: unknown[] = [];
  // The running summary comes first: it is where a detail from earlier turns reaches this one.
  if (scene.situation.trim() !== "") items.push({ kind: "summary", text: scene.situation });
  // What the whole cast has established comes right after it (Requirement 6.3).
  for (const fact of scene.facts) items.push({ kind: "fact", text: fact.text });
  for (const decision of scene.decisions) items.push({ kind: "decision", status: decision.status, text: decision.text });
  if (sensed !== null) {
    items.push({ kind: "observation", label: sensed.providerAlias, text: observationSummary(sensed) });
  }
  for (const report of mate.body?.latest ?? []) {
    items.push({ kind: "observation", label: report.providerAlias, text: observationSummary(report) });
  }
  for (const memory of recalled.memories) items.push({ kind: "memory", text: memory.text, from: originsOf(memory.kinds) });
  for (const belief of recalled.beliefs) items.push({ kind: "belief", text: belief.summary, from: originsOf(belief.kinds) });
  for (const person of recalled.people) items.push({ kind: "person", label: person.name, text: person.learned.join(" ") });
  for (const line of scene.told.filter((l) => l.kind !== "director")) {
    items.push({ kind: "message", label: line.speaker, text: line.text });
  }
  return items;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** Tells a time in the World's own clock, e.g. "Sat 14 Nov 06:12". */
export function worldClock(timeZone: string): (iso: string) => string {
  let format: Intl.DateTimeFormat;
  try {
    format = new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  } catch {
    format = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  }
  return (iso) => {
    const time = Date.parse(iso);
    return Number.isNaN(time) ? iso : format.format(time).replace(",", "");
  };
}
