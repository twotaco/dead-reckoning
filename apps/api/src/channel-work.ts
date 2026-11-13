import {
  evaluateTrigger,
  type CapabilityDeclaration,
  type ChannelLine,
  type ChannelModel,
  type CrewMember,
  type DirectorChoice,
  type MateTurnInput,
  type TriggerSettings,
} from "@dead-reckoning/application";
import type {
  ChannelMate,
  ChannelMessageRecord,
  ChannelObservation,
  ClaimedWork,
  PendingWorkKind,
  TenantRepositories,
  TenantTransactionRunner,
  VerifiedPrincipalContext,
} from "@dead-reckoning/postgres";
import { DeviceActionError } from "@dead-reckoning/postgres";

import type { WorkHandler } from "./worker.js";

/**
 * A fuse, not a talk limit: an exchange that has passed this many turns since
 * anything new happened (a device, a member, or a Heartbeat) is almost
 * certainly two Mates naming each other in a loop, so it stops there.
 */
/** Turns in one exchange before it's stopped, whatever the Director says. */
export const RUNAWAY_FUSE = 10;
const RECENT_LINES = 30;

/** Reads a private still so a Mate can look at what its own device captured. */
export interface StillReader {
  read(objectKey: string): Promise<Uint8Array | null>;
}

type Dependencies = Readonly<{
  runner: TenantTransactionRunner;
  model: ChannelModel;
  stills?: StillReader;
  log?: (message: string) => void;
}>;

/** The worker's handlers for a living World: routing, Mate turns, the Director, and the Heartbeat. */
export function channelWorkHandlers(dependencies: Dependencies): Partial<Record<PendingWorkKind, WorkHandler>> {
  const { runner, model } = dependencies;
  const log = dependencies.log ?? (() => undefined);

  return {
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
        if (!decision.fires) return;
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
      const scene = await runner.run(as("character_write"), (repositories) =>
        loadScene(repositories, job.environmentId, text(job.payload.observationId) || null));
      const mate = scene.crew.find((member) => member.id === mateId);
      if (mate === undefined) return;

      const sensed = scene.observation !== null && scene.observation.providerId === mate.body?.providerId
        ? scene.observation
        : null;
      const image = sensed !== null && scene.stillKey !== null && dependencies.stills
        ? await dependencies.stills.read(scene.stillKey)
        : null;
      const profile = mate.profile;
      const turn = await model.speak({
        world: scene.world,
        mate: {
          ...crewMember(mate),
          traits: strings(profile.personalityTraits),
          recurringConcerns: strings(profile.recurringConcerns),
          establishedFacts: strings(profile.establishedFacts),
          ...(typeof profile.voice === "string" && profile.voice.trim() ? { voice: profile.voice.trim() } : {}),
          ...(typeof profile.lens === "string" && profile.lens.trim() ? { lens: profile.lens.trim() } : {}),
          ...(strings(profile.sampleLines).length > 0 ? { sampleLines: strings(profile.sampleLines) } : {}),
          memories: memories(mate.continuity),
          latestReports: (mate.body?.latest ?? []).map((report) => ({ at: report.at, summary: observationSummary(report) })),
        },
        crew: scene.crew.filter((member) => member.id !== mate.id).map(crewMember),
        // Direction is for the owner to see; to the Mates it is private stage direction.
        recent: scene.lines.filter((line) => line.kind !== "director"),
        wake: ["trigger", "mention", "member", "heartbeat", "director"].includes(wake) ? wake : "director",
        actsOnItsOwn: scene.actsOnItsOwn,
        ...(job.payload.request ? { request: text(job.payload.request) } : {}),
        ...(job.payload.addressedBy ? { addressedBy: text(job.payload.addressedBy) } : {}),
        ...(sensed === null ? {} : {
          sensed: {
            id: sensed.id, source: sensed.providerAlias, at: sensed.at, summary: observationSummary(sensed),
            ...(image === null ? {} : { image }),
          },
        }),
      });
      if (turn.say === null) return;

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
        });
        proposedIn = message.id;
        if (chain + 1 >= RUNAWAY_FUSE) {
          log(`fuse: stopped an exchange in ${job.environmentId} after ${chain + 1} turns`);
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
        // it approves it when an owner or operator asked, and refuses an unasked one soon after the body last acted.
        const proposal = turn.propose;
        const messageId: string = proposedIn;
        try {
          await runner.run(as("character_write"), (repositories) => repositories.deviceActions.propose(
            job.environmentId, mate.id, proposal.action, { seconds: proposal.seconds }, turn.say!, messageId, askedIn));
        } catch (error) {
          if (!(error instanceof DeviceActionError)) throw error;
          log(`${mate.name}'s proposal wasn't recorded: ${error.message}`);
        }
      }
    },

    // After a message: who, if anyone, speaks next.
    director_turn: async (job, as) => {
      const chain = Number(job.payload.chain ?? 0);
      const scene = await runner.run(as("character_write"), (repositories) => loadScene(repositories, job.environmentId, null));
      if (scene.crew.length === 0) return;
      // One conversation at a time: if someone spoke since this message, the newer exchange carries on instead.
      const after = text(job.payload.afterMessageId);
      const newest = scene.lines.filter((line) => line.kind !== "director").at(-1);
      if (after !== "" && newest !== undefined && newest.id !== after) return;
      const addressed = Array.isArray(job.payload.addressed) ? job.payload.addressed.map(String) : [];
      const choice = await model.next({
        world: scene.world,
        scenario: scene.scenario,
        crew: scene.crew.map(crewMember),
        recent: scene.lines,
        actsOnItsOwn: scene.actsOnItsOwn,
        turnsSoFar: chain,
        ...(addressed.length > 0 ? { addressed } : {}),
      });
      const answering = choice.mateId !== null && addressed.includes(choice.mateId);
      await direct(job, as, choice, answering ? "mention" : "director", chain, scene.crew,
        answering ? text(job.payload.addressedBy) : undefined, text(job.payload.askedIn) || undefined);
    },

    // The World's periodic check under its Scenario. Usually nothing happens.
    heartbeat: async (job, as) => {
      const scene = await runner.run(as("character_write"), async (repositories) => ({
        ...await loadScene(repositories, job.environmentId, null),
        readings: await repositories.channel.sharedReadings(job.environmentId),
      }));
      if (scene.scenario === "" || scene.crew.length === 0) return;
      const choice = await model.heartbeat({
        world: scene.world,
        scenario: scene.scenario,
        crew: scene.crew.map(crewMember),
        recent: scene.lines,
        actsOnItsOwn: scene.actsOnItsOwn,
        readings: scene.readings.map((reading) => ({
          source: reading.providerAlias, summary: observationSummary(reading), at: reading.at,
        })),
      });
      const asked = scene.crew.find((member) => member.id === choice.mateId);
      log(`heartbeat in ${job.environmentId}: ${asked === undefined ? "nothing needed doing" : `asked ${asked.name}: ${choice.request ?? "(no request)"}`}`);
      await direct(job, as, choice, "heartbeat", 0, scene.crew);
    },
  };

  async function direct(
    job: ClaimedWork,
    as: (operation: string) => VerifiedPrincipalContext,
    choice: DirectorChoice,
    wake: "director" | "heartbeat" | "mention",
    chain: number,
    crew: readonly ChannelMate[],
    addressedBy?: string,
    askedIn?: string,
  ): Promise<void> {
    if (choice.mateId === null) return;
    if (chain >= RUNAWAY_FUSE) {
      log(`fuse: stopped an exchange in ${job.environmentId} after ${chain} turns`);
      return;
    }
    const mate = crew.find((member) => member.id === choice.mateId);
    await runner.run(as("character_write"), async (repositories) => {
      // Direction is visible, so the owner can see why a Mate spoke.
      if (choice.request !== null && mate !== undefined) {
        await repositories.channel.post({
          environmentId: job.environmentId,
          senderKind: "director",
          senderLabel: "Director",
          addresseeMateIds: [mate.id],
          wakeReason: wake,
          // The model often names the Mate itself; don't name it twice.
          body: choice.request.toLowerCase().startsWith(mate.name.toLowerCase()) ? choice.request : `${mate.name}: ${choice.request}`,
        });
      }
      await enqueue(repositories, job, "mate_turn", {
        mateId: choice.mateId, wake, chain,
        ...(choice.request === null ? {} : { request: choice.request }),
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

const enqueue = async (
  repositories: TenantRepositories,
  job: ClaimedWork,
  kind: PendingWorkKind,
  payload: Record<string, unknown>,
  dedupeKey?: string,
) => {
  await repositories.pendingWork.enqueue({ environmentId: job.environmentId, kind, payload, ...(dedupeKey ? { dedupeKey } : {}) });
};

async function loadScene(repositories: TenantRepositories, environmentId: string, observationId: string | null) {
  const direction = await repositories.channel.direction(environmentId);
  const crew = await repositories.channel.crew(environmentId);
  const recent = await repositories.channel.recent(environmentId, RECENT_LINES);
  const observation = observationId === null ? null : await repositories.channel.observation(environmentId, observationId);
  const stillKey = observation === null ? null : await repositories.channel.stillKey(environmentId, observation.mediaIds);
  return {
    world: { name: direction?.name ?? "", description: direction?.description ?? "" },
    scenario: direction?.scenario ?? "",
    actsOnItsOwn: direction?.actsOnItsOwn ?? false,
    crew,
    lines: recent.map(toLine),
    observation,
    stillKey,
  };
}

function toLine(message: ChannelMessageRecord): ChannelLine {
  return { id: message.id, speaker: message.senderLabel, kind: message.senderKind, text: message.body, at: message.createdAt };
}

function crewMember(mate: ChannelMate): CrewMember {
  const capabilities = mate.body?.capabilities ?? [];
  return {
    id: mate.id,
    name: mate.name,
    identitySummary: typeof mate.profile.identitySummary === "string" ? mate.profile.identitySummary : "",
    body: mate.body?.alias ?? null,
    senses: capabilities.filter((capability) => capability.kind === "read" || capability.kind === "query")
      .map((capability) => ({ what: capability.summary, working: capability.status === "available" })),
    actions: capabilities.filter((capability) => capability.kind === "physical_action")
      .map((capability) => ({ what: capability.summary, working: capability.status === "available", id: capability.name })),
  };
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

function memories(continuity: Readonly<Record<string, unknown>>): string[] {
  const items = Array.isArray(continuity.memories) ? continuity.memories : [];
  return items.flatMap((item) => {
    const memory = typeof item === "object" && item !== null ? item as Record<string, unknown> : {};
    const line = typeof memory.recollection === "string" ? memory.recollection : typeof memory.title === "string" ? memory.title : "";
    return line ? [line] : [];
  }).slice(-12);
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}
