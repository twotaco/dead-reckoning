import {
  ACTIVE_MEMORIES_MAX,
  activeMemoryCount,
  applyConsolidation,
  checkFactSources,
  checkPeople,
  consolidationDue,
  consolidationView,
  checkSources,
  continuityForSave,
  evaluateTrigger,
  mergeDecision,
  type CheckedDecision,
  type ExchangeRecords,
  isRetired,
  upgradeContinuity,
  proposeBoundedMovement,
  recall,
  withKinds,
  type RecallSet,
  type RecallTurn,
  type CapabilityDeclaration,
  type ChannelLine,
  type ChannelModel,
  type CrewMember,
  type DirectorChoice,
  type InnerLife,
  type MateTurnInput,
  collectModelUsage,
  type ModelCallUsage,
  type Reflection,
  type TriggerSettings,
} from "@dead-reckoning/application";
import { randomUUID } from "node:crypto";
import type {
  ChannelMate,
  ChannelMessageRecord,
  ChannelObservation,
  ClaimedWork,
  DeviceActionSummary,
  PendingWorkKind,
  TenantRepositories,
  TenantTransactionRunner,
  VerifiedPrincipalContext,
} from "@dead-reckoning/postgres";
import { BOUNDED_MOVEMENT_CAPABILITY } from "@dead-reckoning/domain";
import { DeviceActionError, MovementCapabilityError } from "@dead-reckoning/postgres";

import { movementPolicyFor } from "./movement-capability.js";
import { LOOK_AGAIN, askPointer, asksToStop, groundLabels, movementFor } from "./movement-loop-view.js";
import type { WorkHandler } from "./worker.js";

/**
 * A fuse: turns in one exchange before it's stopped, whatever the Director
 * says. An exchange that runs this long is almost certainly going in circles.
 */
export const RUNAWAY_FUSE = 10;
/** The latest lines everyone sees word for word, after the World's running summary. */
const RECENT_LINES = 12;
/** How long after an exchange ends it is folded into the summary and reflected on. */
export const WRAP_UP_DELAY_MS = 45_000;
/** Fewer new lines than this since the summary, and the wrap-up waits for more. */
const WRAP_UP_MIN_LINES = 3;
/** A Heartbeat lets a conversation this recent carry on rather than starting another. */
const CONVERSATION_QUIET_MS = 120_000;
/** Reads a private still so a Mate can look at what its own device captured. */
export interface StillReader {
  read(objectKey: string): Promise<Uint8Array | null>;
}

type Dependencies = Readonly<{
  runner: TenantTransactionRunner;
  model: ChannelModel;
  /** The current time, in milliseconds; the real clock unless a test plays a scene. */
  now?: () => number;
  stills?: StillReader;
  log?: (message: string) => void;
}>;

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
        repositories.channel.saveContinuity(job.environmentId, mateId, continuityForSave(applied.continuity, at), mate.version));
      if (saved) return true;
    }
    log(`${first.mate.name}'s memories weren't consolidated: its profile kept changing`);
    return false;
  }

  return {
    // Merges a Mate's repeated memories into beliefs and retires the ones that say the same thing.
    consolidate: async (job, as) => {
      await consolidateMate(job, as, text(job.payload.mateId));
    },

    // A new Observation: does it wake anyone, and who?
    observation: async (job, as) => {
      const observationId = text(job.payload.observationId);
      await runner.run(as("character_write"), async (repositories) => {
        const observation = await repositories.channel.observation(job.environmentId, observationId);
        if (observation === null) return;
        const routing = await repositories.channel.routing(job.environmentId, observation.providerId);
        if (routing === null) return;
        const decision = evaluateTrigger(observation, routing.capabilities as unknown as CapabilityDeclaration[],
          routing.triggerSettings as TriggerSettings);
        // A Look_Again always wakes its own Mate, whatever the owner's trigger settings say: its loop depends on it.
        const lookAgain = observation.observationType === LOOK_AGAIN;
        if (lookAgain) await settleLookAgain(repositories, job.environmentId, observation);
        if (!decision.fires && !lookAgain) return;
        if (routing.mateId !== null) {
          // Its own device sensed it: only that Mate knows, until it says so.
          await enqueue(repositories, job, "mate_turn",
            { mateId: routing.mateId, observationId, wake: "trigger", chain: 0 },
            `turn:${routing.mateId}:observation:${observationId}`);
          return;
        }
        // A Shared Tool: everyone can read it, so it goes in the Channel as a card.
        const card = await repositories.channel.post({
          environmentId: job.environmentId,
          senderKind: "card",
          senderLabel: routing.providerAlias,
          wakeReason: "trigger",
          body: cardText(observation, decision.reason),
          observationIds: [observation.id],
        });
        await enqueue(repositories, job, "director_turn", { afterMessageId: card.id, chain: 0 });
      });
    },

    mate_turn: async (job, as) => {
      const mateId = text(job.payload.mateId);
      const chain = Number(job.payload.chain ?? 0);
      const wake = text(job.payload.wake) as MateTurnInput["wake"];
      // The member's message this turn answers, if any: their asking counts as approving.
      const askedIn = text(job.payload.askedIn) || null;
      const scene = await runner.run(as("character_write"), async (repositories) => ({
        ...await loadScene(repositories, job.environmentId, text(job.payload.observationId) || null, now()),
        actions: await repositories.deviceActions.latest(job.environmentId),
      }));
      const mate = scene.crew.find((member) => member.id === mateId);
      if (mate === undefined) return;

      // A member who may approve asks it to stop: its loop ends and its waiting sequence is declined, before it answers.
      const asking = askedIn === null ? undefined : scene.lines.find((line) => line.id === askedIn);
      if (asking !== undefined && asking.kind === "member" && mate.body !== null && asksToStop(asking.text)) {
        await runner.run(as("character_write"), (repositories) => repositories.deviceActions.stopLoop(job.environmentId, mate.body!.providerId, askedIn))
          .catch((error: unknown) => {
            if (!(error instanceof DeviceActionError)) throw error;
            log(`${mate.name}'s loop wasn't stopped: ${error.message}`);
          });
      }
      const movement = await runner.run(as("character_write"), (repositories) => movementFor(repositories, job.environmentId, mate));

      const sensed = scene.observation !== null && scene.observation.providerId === mate.body?.providerId
        ? scene.observation
        : null;
      const image = sensed !== null && scene.stillKey !== null && dependencies.stills
        ? await dependencies.stills.read(scene.stillKey)
        : null;
      const profile = mate.profile;
      // Recalled once: the prompt and the Turn Input Record both use this result.
      const recalled = recall(mate.continuity, sceneRecallTurn(now(), scene, mate, sensed));
      const speaking: ModelCallUsage[] = [];
      const turn = await metered(as, job.environmentId, mate.id, () => model.speak({
        world: scene.world,
        scenario: scene.scenario,
        situation: scene.situation,
        facts: scene.facts,
        mate: {
          ...crewMember(mate),
          ...innerLife(mate.continuity, scene.crew, recalled, true),
          traits: strings(profile.personalityTraits),
          recurringConcerns: strings(profile.recurringConcerns),
          establishedFacts: strings(profile.establishedFacts),
          ...(typeof profile.voice === "string" && profile.voice.trim() ? { voice: profile.voice.trim() } : {}),
          ...(typeof profile.lens === "string" && profile.lens.trim() ? { lens: profile.lens.trim() } : {}),
          ...(strings(profile.sampleLines).length > 0 ? { sampleLines: strings(profile.sampleLines) } : {}),
          latestReports: (mate.body?.latest ?? []).map((report) => ({ at: scene.clock(report.at), summary: observationSummary(report) })),
          ...(movement === undefined ? {} : { movement }),
        },
        crew: scene.crew.filter((member) => member.id !== mate.id).map((member) => crewMember(member, scene.actions)),
        // Direction is for the owner to see; to the Mates it is private stage direction.
        recent: scene.told.filter((line) => line.kind !== "director"),
        wake: ["trigger", "mention", "member", "heartbeat", "director"].includes(wake) ? wake : "director",
        actsOnItsOwn: scene.actsOnItsOwn,
        ...openAction(scene.actions, mate),
        ...refusedAction(scene.refusals, scene.actions, mate),
        ...(job.payload.request ? { request: text(job.payload.request) } : {}),
        ...(job.payload.addressedBy ? { addressedBy: text(job.payload.addressedBy) } : {}),
        ...(sensed === null ? {} : {
          sensed: {
            id: sensed.id, source: sensed.providerAlias, at: scene.clock(sensed.at), summary: observationSummary(sensed),
            ...(image === null ? {} : { image }),
          },
        }),
      }), speaking);
      const spoke = speaking.at(-1);
      if (turn.say === null) {
        // Nothing to add: this exchange is winding down.
        await runner.run(as("character_write"), (repositories) => wrapUpLater(repositories, job));
        return;
      }

      let proposedIn: string | null = null;
      await runner.run(as("character_write"), async (repositories) => {
        const message = await repositories.channel.post({
          environmentId: job.environmentId,
          senderKind: "mate",
          senderMateId: mate.id,
          senderLabel: mate.name,
          addresseeMateIds: turn.addressMateIds,
          wakeReason: wake,
          body: turn.say!,
          observationIds: sensed === null ? [] : [sensed.id],
          mediaIds: turn.showImage && sensed !== null ? sensed.mediaIds.slice(0, 1) : [],
          // What the picture shows, for the other Mates and the Director; people see the picture itself.
          ...(turn.showImage && turn.picture !== null ? { request: { picture: turn.picture } } : {}),
        });
        proposedIn = message.id;
        // What this Mate was given for the turn, kept with what it said.
        await repositories.events.insertTurnInputRecord(job.environmentId, {
          channelEntryId: message.id,
          mateId: mate.id,
          inputsJson: turnInputsJson(scene, mate, sensed, recalled),
          timing: spoke === undefined ? null : {
            model: spoke.modelId, inputTokens: spoke.inputTokens, outputTokens: spoke.outputTokens, elapsedMs: spoke.elapsedMs,
          },
        });
        if (chain + 1 >= RUNAWAY_FUSE) {
          log(`fuse: stopped an exchange in ${job.environmentId} after ${chain + 1} turns`);
          await wrapUpLater(repositories, job);
          return;
        }
        // The Director paces Mates talking to each other: the one named is
        // usually next, but an exchange that has run its course can end.
        await enqueue(repositories, job, "director_turn", {
          afterMessageId: message.id, chain: chain + 1,
          ...(turn.addressMateIds.length > 0 ? { addressed: [...turn.addressMateIds], addressedBy: mate.name } : {}),
        }, `director:after:${message.id}`);
      });
      if (turn.propose !== null && proposedIn !== null) {
        // Its own transaction, after the message is saved: a refused proposal never costs the Mate its words.
        // The database checks it's this Mate's own body, within bounds, and nothing else is waiting or running;
        // it approves it when an owner or operator asked, or when it is a tested action in a live World inside its hours.
        const proposal = turn.propose;
        const messageId: string = proposedIn;
        try {
          if (proposal.action === BOUNDED_MOVEMENT_CAPABILITY && proposal.endLoop === true) {
            await runner.run(as("character_write"), (repositories) => repositories.deviceActions.endLoop(job.environmentId, mate.id, turn.say!, messageId));
          } else if (proposal.action === BOUNDED_MOVEMENT_CAPABILITY && proposal.sequence !== undefined) {
            const labels = groundLabels(scene.lines, sensed === null ? null : { id: sensed.id, summary: observationSummary(sensed) });
            // Readiness is read and the proposal stored in one transaction, so a disable cannot slip between them.
            const outcome = await runner.run(as("character_write"), (repositories) => proposeBoundedMovement({
              proposalInputs: (environmentId, mateId) => repositories.movementCapability.proposalInputs(environmentId, mateId),
              store: (record) => repositories.deviceActions.proposeBoundedMovement(record),
            }, movementPolicyFor, {
              environmentId: job.environmentId, mateId: mate.id, reason: turn.say!, channelMessageId: messageId,
              askedIn, sequence: proposal.sequence, newId: randomUUID,
              grounds: (proposal.grounds ?? []).map((id) => ({ id, label: labels.get(id) ?? id })),
              ...(proposal.intendedResult === undefined ? {} : { intendedResult: proposal.intendedResult }),
            }));
            if ("eligibleForApproval" in outcome) throw new DeviceActionError("invalid_input", outcome.reasons.join(" "));
          } else {
            await runner.run(as("character_write"), (repositories) => repositories.deviceActions.propose(
              job.environmentId, mate.id, proposal.action, { seconds: proposal.seconds }, turn.say!, messageId, askedIn));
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
          const what = proposedWhat(proposal.action, proposal.seconds);
          await runner.run(as("character_write"), (repositories) => repositories.channel.post({
            environmentId: job.environmentId,
            senderKind: "director",
            senderLabel: "Director",
            addresseeMateIds: [mate.id],
            wakeReason: "none",
            body: `${mate.name}: ${what} didn't go ahead. ${error.message}`,
            request: { refused: { what, reason: error.message } },
          }));
        }
      }
    },

    // After a message: who, if anyone, speaks next.
    director_turn: async (job, as) => {
      const chain = Number(job.payload.chain ?? 0);
      const scene = await runner.run(as("character_write"), async (repositories) => ({
        ...await loadScene(repositories, job.environmentId, null, now()),
        actions: await repositories.deviceActions.latest(job.environmentId),
      }));
      if (scene.crew.length === 0) return;
      // One conversation at a time: if someone spoke since this message, the newer exchange carries on instead.
      const after = text(job.payload.afterMessageId);
      const newest = scene.lines.filter((line) => line.kind !== "director").at(-1);
      if (after !== "" && newest !== undefined && newest.id !== after) return;
      const addressed = Array.isArray(job.payload.addressed) ? job.payload.addressed.map(String) : [];
      const choice = await metered(as, job.environmentId, null, () => model.next({
        world: scene.world,
        scenario: scene.scenario,
        situation: scene.situation,
        crew: scene.crew.map((member) => crewMember(member, scene.actions)),
        recent: scene.told,
        actsOnItsOwn: scene.actsOnItsOwn,
        turnsSoFar: chain,
        memberAsked: text(job.payload.askedIn) !== "",
        ...(addressed.length > 0 ? { addressed } : {}),
      }));
      const answering = choice.mateId !== null && addressed.includes(choice.mateId);
      await direct(job, as, choice, answering ? "mention" : "director", chain, scene.crew, groundLabels(scene.lines, null),
        answering ? text(job.payload.addressedBy) : undefined, text(job.payload.askedIn) || undefined, after || undefined);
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
        };
      });
      const said = gathered.lines.filter((line) => line.senderKind !== "director");
      // The Observations the Exchange's lines cited: the only readings a memory from it may rest on.
      const cited = [...new Set(said.flatMap((line) => line.observationIds))];
      const readings = (await runner.run(as("character_write"), async (repositories) =>
        Promise.all(cited.map((id) => repositories.channel.observation(job.environmentId, id)))))
        .filter((reading): reading is ChannelObservation => reading !== null);
      if (said.length < WRAP_UP_MIN_LINES) return;
      const clock = worldClock(gathered.direction?.timeZone ?? "UTC");
      const world = { name: gathered.direction?.name ?? "", description: gathered.direction?.description ?? "", now: clock(new Date(now()).toISOString()) };
      const scenario = gathered.direction?.scenario ?? "";
      const lines = said.map((line) => ({ ...toLine(line), at: clock(line.createdAt) }));
      const situation = await metered(as, job.environmentId, null, () => model.summarize({
        world, scenario, crew: gathered.crew.map((mate) => mate.name), previous: gathered.summary?.summary ?? "", lines,
      }));
      const throughSequence = gathered.lines.at(-1)!.sequence;
      const saved = await runner.run(as("character_write"), (repositories) =>
        repositories.channel.saveSummary(job.environmentId, { summary: situation, throughSequence }));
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
            exchange: { ...citedReadings, readings: readings.map((reading) => ({ id: reading.id, at: clock(reading.at), summary: observationSummary(reading) })) },
            facts: held.map((fact) => ({ id: fact.id, statement: fact.statement })),
          }));
          const add = established.add.flatMap((fact) => {
            const sources = checkFactSources(fact.sources, citedReadings);
            return sources.length === 0 ? [] : [{ statement: fact.statement, sources }];
          });
          const retire = established.retire.filter((fact) => checkFactSources(fact.sources, citedReadings).length > 0);
          await runner.run(as("character_write"), async (repositories) => {
            for (const fact of retire) await repositories.channel.retireWorldFact(job.environmentId, fact.id, fact.reason);
            for (const fact of add) await repositories.channel.addWorldFact(job.environmentId, fact);
          });
        } catch (error) {
          log(`the World's facts weren't updated: ${error instanceof Error ? error.message : String(error)}`);
        }
      }

      const speakers = new Set(said.flatMap((line) => (line.senderMateId === null ? [] : [line.senderMateId])));
      const beliefCitations = cited.slice(0, 5);
      const exchangeFrom = said[0]!.createdAt;
      const exchangeTo = said.at(-1)!.createdAt;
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
            ...innerLife(mate.continuity, gathered.crew, recalledForExchange),
            // By id, so the reflection updates a belief in place instead of adding a copy of it.
            beliefs: recalledForExchange.beliefs.map(({ id, summary, disposition }) => ({
              id, summary, disposition: disposition as InnerLife["beliefs"][number]["disposition"],
            })),
          },
          others: gathered.crew.filter((other) => other.id !== mate.id).map((other) => other.name),
          lines,
          exchange: {
            ...exchange,
            members,
            readings: readings.map((reading, index) => ({
              id: reading.id, at: clock(reading.at), summary: observationSummary(reading), own: exchange.observations[index]!.own,
            })),
          },
          held,
        }));
        const continuity = grownContinuity(mate.continuity, reflection, gathered.crew, {
          organizationId: job.organizationId, environmentId: job.environmentId, cited: beliefCitations, at: new Date().toISOString(),
          exchange, exchangeThrough: throughSequence, from: exchangeFrom, to: exchangeTo,
        });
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
          id: reading.id, source: reading.providerAlias, summary: observationSummary(reading), at: scene.clock(reading.at),
        })),
      }));
      const asked = scene.crew.find((member) => member.id === choice.mateId);
      log(`heartbeat in ${job.environmentId}: ${asked === undefined ? "nothing needed doing" : `asked ${asked.name}: ${choice.request ?? "(no request)"}`}`);
      const labels = groundLabels(scene.lines, null);
      for (const reading of scene.readings) labels.set(reading.id, `${reading.providerAlias}: ${observationSummary(reading)}`.slice(0, 120));
      await direct(job, as, choice, "heartbeat", 0, scene.crew, labels);
    },
  };

  async function direct(
    job: ClaimedWork,
    as: (operation: string) => VerifiedPrincipalContext,
    choice: DirectorChoice,
    wake: "director" | "heartbeat" | "mention",
    chain: number,
    crew: readonly ChannelMate[],
    labels: ReadonlyMap<string, string>,
    addressedBy?: string,
    askedIn?: string,
    afterMessageId?: string,
  ): Promise<void> {
    if (choice.mateId === null || chain >= RUNAWAY_FUSE) {
      if (chain >= RUNAWAY_FUSE) log(`fuse: stopped an exchange in ${job.environmentId} after ${chain} turns`);
      // The exchange is over (a Heartbeat that wakes nobody had none).
      if (wake !== "heartbeat") await runner.run(as("character_write"), (repositories) => wrapUpLater(repositories, job));
      return;
    }
    const mate = crew.find((member) => member.id === choice.mateId);
    // A move or look the Director asks for is a pointer in plain words; the Mate decides.
    const request = askPointer(choice, labels) ?? choice.request;
    await runner.run(as("character_write"), async (repositories) => {
      // One conversation at a time, decided under the World's conversation hold:
      // if anyone spoke since this exchange's last message, the newer one carries on.
      const newest = await repositories.channel.holdConversation(job.environmentId);
      if (afterMessageId !== undefined && newest !== null && newest !== afterMessageId) return;
      // Direction is visible, so the owner can see why a Mate spoke.
      if (request !== null && mate !== undefined) {
        await repositories.channel.post({
          environmentId: job.environmentId,
          senderKind: "director",
          senderLabel: "Director",
          addresseeMateIds: [mate.id],
          wakeReason: wake,
          // The model often names the Mate itself; don't name it twice.
          body: request.toLowerCase().startsWith(mate.name.toLowerCase()) ? request : `${mate.name}: ${request}`,
        });
      }
      await enqueue(repositories, job, "mate_turn", {
        mateId: choice.mateId, wake, chain,
        ...(request === null ? {} : { request }),
        ...(addressedBy ? { addressedBy } : {}),
        ...(askedIn ? { askedIn } : {}),
      }, `turn:${choice.mateId}:${job.id}`);
    });
  }
}

/** Speaking in the Channel as a member: everyone hears it; named Mates answer, otherwise the Director decides. */
export async function postMemberMessage(
  repositories: TenantRepositories,
  input: Readonly<{ environmentId: string; userId: string; label: string; text: string; mentionedMateIds: readonly string[] }>,
): Promise<ChannelMessageRecord> {
  const message = await repositories.channel.post({
    environmentId: input.environmentId,
    senderKind: "member",
    senderUserId: input.userId,
    senderLabel: input.label,
    addresseeMateIds: input.mentionedMateIds,
    wakeReason: "member",
    body: input.text,
  });
  if (input.mentionedMateIds.length > 0) {
    for (const mateId of input.mentionedMateIds) {
      await repositories.pendingWork.enqueue({
        environmentId: input.environmentId, kind: "mate_turn",
        payload: { mateId, wake: "member", chain: 0, askedIn: message.id }, dedupeKey: `turn:${mateId}:after:${message.id}`,
      });
    }
  } else {
    await repositories.pendingWork.enqueue({
      environmentId: input.environmentId, kind: "director_turn",
      payload: { afterMessageId: message.id, chain: 0, askedIn: message.id }, dedupeKey: `director:after:${message.id}`,
    });
  }
  return message;
}

/**
 * A Look_Again links to the sequence it followed, and ends the loop when the sequence did not complete or the
 * look failed. The Moving_Mate is woken either way, so it can say what happened.
 */
async function settleLookAgain(repositories: TenantRepositories, environmentId: string, observation: ChannelObservation): Promise<void> {
  const fact = typeof observation.fact === "object" && observation.fact !== null ? observation.fact as Record<string, unknown> : {};
  try {
    if (typeof fact.askedFor === "string") await repositories.deviceActions.linkLookAgain(fact.askedFor, observation.id);
    const why = fact.terminalReason === "stale" ? "stale"
      : typeof fact.terminalReason === "string" && fact.terminalReason !== "completed" ? "not_completed"
      : fact.lookFailed === true ? "look_failed" : null;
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
  const observation = observationId === null ? null : await repositories.channel.observation(environmentId, observationId);
  const stillKey = observation === null ? null : await repositories.channel.stillKey(environmentId, observation.mediaIds);
  const clock = worldClock(direction?.timeZone ?? "UTC");
  return {
    world: { name: direction?.name ?? "", description: direction?.description ?? "", now: clock(new Date(now).toISOString()) },
    clock,
    scenario: direction?.scenario ?? "",
    situation: summary?.summary ?? "",
    facts: facts.map((fact) => fact.statement),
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
  };
}

function toLine(message: ChannelMessageRecord): ChannelLine {
  // Kept only with a shown picture.
  const picture = message.request?.picture;
  return {
    id: message.id, speaker: message.senderLabel, kind: message.senderKind, text: message.body, at: message.createdAt,
    ...(typeof picture === "string" ? { picture } : {}),
  };
}

function crewMember(mate: ChannelMate, actions: readonly DeviceActionSummary[] = []): CrewMember {
  const capabilities = mate.body?.capabilities ?? [];
  const underway = openAction(actions, mate).myAction;
  return {
    ...(underway === undefined ? {} : { underway }),
    id: mate.id,
    name: mate.name,
    identitySummary: typeof mate.profile.identitySummary === "string" ? mate.profile.identitySummary : "",
    body: mate.body?.alias ?? null,
    senses: capabilities.filter((capability) => (capability.kind === "read" || capability.kind === "query"))
      .map((capability) => ({
        what: capability.summary, working: capability.status === "available",
        ...(/frame-observation$/u.test(capability.name) ? { takesPictures: true } : {}),
        ...(isFacing(capability.facing) ? { facing: capability.facing } : {}),
      })),
    actions: capabilities.filter((capability) => capability.kind === "physical_action")
      .map((capability) => ({ what: capability.summary, working: capability.status === "available", id: capability.name })),
  };
}

function isFacing(value: unknown): value is NonNullable<CrewMember["senses"][number]["facing"]> {
  return typeof value === "string" && ["forward", "rear", "left", "right", "up", "down"].includes(value);
}

function observationSummary(observation: ChannelObservation): string {
  const fact = typeof observation.fact === "object" && observation.fact !== null ? observation.fact as Record<string, unknown> : {};
  if (typeof fact.summary === "string" && fact.summary.trim()) return fact.summary.trim();
  const value = fact.value === undefined ? "" : ` ${String(fact.value)}${typeof fact.unit === "string" ? fact.unit : ""}`;
  return `${observation.observationType.replaceAll("_", " ")}${value}`.trim();
}

function cardText(observation: ChannelObservation, reason: string): string {
  return `${observationSummary(observation)}. ${reason}`.slice(0, 2_000);
}

/** One of the Mate's own actions that is still waiting for a person or running, told plainly. */
function openAction(actions: readonly DeviceActionSummary[], mate: ChannelMate): { myAction?: string } {
  const open = actions.find((action) => action.providerId === mate.body?.providerId && action.finishedAt === null
    && (action.approvalStatus === "pending" || action.approvalStatus === "approved"));
  if (open === undefined) return {};
  const what = proposalWhat(open);
  return { myAction: open.approvalStatus === "pending" ? `${what}: waiting for a person to approve it`
    : open.commandStatus === "claimed" ? `${what}: running now` : `${what}: approved, about to start` };
}

function proposalWhat(action: DeviceActionSummary): string {
  return proposedWhat(action.capability, typeof action.command?.seconds === "number" ? action.command.seconds : null);
}

function proposedWhat(capability: string, seconds: number | null): string {
  return capability === "local.action.bounded-start-stop" && seconds !== null ? `a ${seconds}-second run`
    : capability === "local.action.dock" ? "going back to the dock"
      : capability === "local.action.find" ? "playing its sound"
        : capability;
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
): { myRefusal?: string } {
  const refused = refusals.filter((refusal) => refusal.mateIds.includes(mate.id)).at(-1);
  if (refused === undefined || mate.body === null) return {};
  const since = actions.some((action) => action.providerId === mate.body?.providerId && action.createdAt > refused.at);
  const open = Object.keys(openAction(actions, mate)).length > 0;
  return since || open ? {} : { myRefusal: `${refused.what}: ${refused.reason}` };
}

/** Folds the World's lines in later, once the exchange has had a moment to finish. */
async function wrapUpLater(repositories: TenantRepositories, job: ClaimedWork, delayMs = WRAP_UP_DELAY_MS): Promise<void> {
  await repositories.pendingWork.enqueue({
    environmentId: job.environmentId, kind: "wrap_up", payload: {}, dedupeKey: "wrap_up",
    runAfter: new Date(Date.now() + delayMs),
  });
}

/**
 * What a Mate believes, wants, feels about the others, and remembers, from its stored continuity. Its memories are the
 * ones that fit the turn, each marked with where it came from; beliefs are marked too when they are for a turn.
 */
export function innerLife(
  stored: Readonly<Record<string, unknown>>,
  crew: readonly ChannelMate[],
  /** What was recalled for this turn. A caller that also records what the Mate was given passes the one result it used. */
  recalled: RecallSet = recall(stored, { now: new Date().toISOString(), tags: [], words: [], memberIds: [] }),
  forTurn = false,
): InnerLife {
  const continuity = upgradeContinuity(stored);
  const records = (key: string) => (Array.isArray(continuity[key]) ? continuity[key] as unknown[] : [])
    .filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null && !isRetired(item));
  const names = new Map(crew.map((mate) => [mate.id, mate.name]));
  return {
    beliefs: recalled.beliefs.map((belief) => ({
      summary: forTurn ? withKinds(belief.summary, belief.kinds) : belief.summary,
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
  for (const fact of scene.facts) items.push({ kind: "fact", text: fact });
  if (sensed !== null) {
    items.push({ kind: "observation", label: sensed.providerAlias, text: observationSummary(sensed) });
  }
  for (const report of mate.body?.latest ?? []) {
    items.push({ kind: "observation", label: report.providerAlias, text: observationSummary(report) });
  }
  for (const memory of recalled.memories) items.push({ kind: "memory", text: withKinds(memory.text, memory.kinds) });
  for (const belief of recalled.beliefs) items.push({ kind: "belief", text: withKinds(belief.summary, belief.kinds) });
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
