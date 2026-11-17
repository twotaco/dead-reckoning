/**
 * Scene eval: plays seeded events through the real Channel worker and the real
 * model instructions against an in-memory World, then grades what came out, so
 * prompt and model changes can be compared without a robot, a database, or a
 * live World. Calls Bedrock.
 *
 *   npx tsx apps/api/scripts/scene-test.ts [--scene all|cottage|house-watch|FILE] [--mate MODEL] [--director MODEL]
 *                                          [--judge MODEL|none] [--runs N] [--out DIR]
 *
 * A scene file (apps/api/scripts/scenes/*.json) names its World (a workspace file
 * or inline: Scenario, Mates, time zone), what each device can do (a device with
 * no Mate is a Shared Tool), and its steps: a device report, a member message, or
 * a Heartbeat; a report can carry a JPEG its camera took. It may also give each Mate the memories it holds before the
 * first step (`continuity`), as channel-day-fixture.ts does for a stretch of a live day. Each step runs its work until it settles, then the wrap-up
 * (summary and reflection).
 *
 * Grading has two parts. Code checks: turns per step, silence on quiet steps,
 * repeated lines, freshness per Mate (lines that repeat no five-word phrase of
 * its own), times no input gave, proposals, Validator rescues (what the
 * Channel's validators dropped or clamped from a model's output), and belief
 * citations outside the exchange reflected on. A judge model scores each
 * step from 1 to 5 for being in character, grounded, purposeful, engaging, fitting the
 * World (a story to move, or a place to watch), continuity, growth, relationships,
 * and progress, lists what went wrong, and lists
 * anything in the final summary or the reflections that no step or message gave.
 * Each Run reports its model cost (from Bedrock's token counts and PRICES) and time.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

import { BedrockRuntimeClient, ConverseCommand, type ConverseCommandInput } from "@aws-sdk/client-bedrock-runtime";
import {
  BedrockChannelModel, collectValidatorRescues, freshness, mentionedMates, type ChannelModel, type Reflection, type SpeakerFreshness,
  type ValidatorRescue,
} from "@dead-reckoning/application";
import type {
  ChannelCapability, ChannelMate, ChannelMessageRecord, ChannelObservation, ClaimedWork, PendingWorkKind, TenantRepositories,
  TenantTransactionRunner, VerifiedPrincipalContext,
} from "@dead-reckoning/postgres";

import { DeviceActionError } from "@dead-reckoning/postgres";
import { ROOMBA_960_BOUNDED_MOVEMENT_POLICY, resolveMovementSettings } from "@dead-reckoning/domain";

import { channelWorkHandlers, postMemberMessage, worldClock } from "../src/channel-work.js";
import { sceneCases, sceneFailures, type SceneCase, type SceneChecks } from "./scene-cases.js";

const SCENES = "apps/api/scripts/scenes";
const REGION = process.env.AWS_REGION ?? "us-east-1";
const args = new Map<string, string>();
for (let index = 2; index < process.argv.length; index += 2) args.set(process.argv[index]!.replace(/^--/u, ""), process.argv[index + 1] ?? "");
const mateModel = args.get("mate") ?? "us.anthropic.claude-sonnet-4-6";
const directorModel = args.get("director") ?? "us.anthropic.claude-sonnet-4-6";
const judgeModel = args.get("judge") ?? "us.anthropic.claude-opus-4-6-v1";
const outDir = args.get("out") ?? "scene-results";
const wanted = args.get("scene") ?? "all";
const sceneFiles = wanted === "all"
  ? readdirSync(SCENES).filter((file) => file.endsWith(".json")).map((file) => join(SCENES, file))
  : [existsSync(wanted) ? wanted : join(SCENES, `${wanted}.json`)];

type MateConfig = { name: string; device: string | null; identitySummary?: string; traits?: string[]; recurringConcerns?: string[];
  establishedFacts?: string[]; voice?: string; lens?: string; sampleLines?: string[] };
type WorldConfig = { name: string; description: string; timeZone?: string; director: { scenario: string; heartbeatMinutes?: number; moveBudget?: number };
  mates: MateConfig[] };
type Step = { title: string; at: string; quiet?: boolean; say?: string; heartbeat?: boolean;
  /** For the Judge: what a good answer to this step brings back from earlier steps. */
  expect?: string;
  sense?: { device: string; capability: string; summary?: string; value?: number; unit?: string; /** A JPEG its camera took. */ image?: string;
    /** More of the report's facts. A Look_Again names how its sequence ended and what the Body measured. */
    fact?: { terminalReason?: string; measured?: { distance: { value: number; unit: string }; turn: { value: number; unit: string } } } } };
type Scene = { world: string | WorldConfig; kind: "story" | "watch"; bodies: Record<string, ChannelCapability[]>; steps: Step[];
  /** What must happen for the scene to pass; a run that does not do it fails. */
  checks?: SceneChecks;
  /** What a Mate holds before the first step, by name: memories as a live Mate stored them, oldest first. */
  continuity?: Record<string, { memories: string[] }> };

/** List prices in US dollars per million input and output tokens, matched by a part of the model id. Edit as prices change. */
const PRICES: readonly { match: string; input: number; output: number }[] = [
  { match: "claude-opus-4", input: 5, output: 25 },
  { match: "claude-sonnet-4", input: 3, output: 15 },
  { match: "claude-haiku-4-5", input: 1, output: 5 },
];
type Usage = { modelId: string; role: "mate" | "director" | "judge"; inputTokens: number | null; outputTokens: number | null; elapsedMs: number };
/** A Run's cost in dollars, and the models with no price (named in the report). */
function costOf(usage: readonly Usage[]): { dollars: number; unpriced: string[] } {
  let dollars = 0;
  const unpriced = new Set<string>();
  for (const call of usage) {
    const price = PRICES.find((item) => call.modelId.includes(item.match));
    if (price === undefined) unpriced.add(call.modelId);
    else dollars += ((call.inputTokens ?? 0) * price.input + (call.outputTokens ?? 0) * price.output) / 1_000_000;
  }
  return { dollars, unpriced: [...unpriced] };
}

/** Turns one step may take before it counts as too long. */
const MAX_TURNS = { story: 8, watch: 3 } as const;

// ── Playing a scene ──────────────────────────────────────────────────────────

type Played = {
  config: WorldConfig;
  scene: Scene;
  messages: ChannelMessageRecord[];
  /** Index of the first message of each step. */
  starts: number[];
  summaries: string[];
  proposals: string[];
  /** Proposals refused because one was already waiting: asking again. */
  refused: string[];
  mates: ChannelMate[];
  log: string[];
  seconds: number;
  /** Every model call the Channel made, from the same records production keeps. */
  usage: Usage[];
  rescues: ValidatorRescue[];
  /** Belief citations naming a reading that never happened. */
  strayCitations: string[];
  /** What each Mate took away from each exchange, for the Judge. */
  reflections: { mate: string; reflection: Reflection }[];
  /** Move proposals refused because the loop had used its Move_Budget. */
  budgetRefused: number;
  /** Every Channel_Case the scene opened, ended or not, with its Case_History entries. */
  cases: SceneCase[];
  /** For each Mate message, the ids that Mate was given on the turn that made it: lines, readings, open challenges. */
  given: Map<string, Set<string>>;
};

/** A Mate's memories before the first step, in the shape they were stored before grounded memory, so they go through the same upgrade a live Mate's did. */
function heldBefore(scene: Scene, mate: string): Record<string, unknown> {
  const memories = scene.continuity?.[mate]?.memories ?? [];
  const start = Date.parse(scene.steps[0]?.at ?? "2026-11-14T06:00:00Z");
  return memories.length === 0 ? {} : {
    memories: memories.map((text, index) => ({
      id: `held-${index}`, title: text.slice(0, 80), recollection: [{ text, label: "character_interpretation", citations: [] }],
      createdAt: new Date(start - (memories.length - index) * 60_000).toISOString(),
    })),
  };
}

async function play(file: string): Promise<Played> {
  const scene = JSON.parse(readFileSync(file, "utf8")) as Scene;
  const config = typeof scene.world === "string" ? JSON.parse(readFileSync(scene.world, "utf8")) as WorldConfig : scene.world;
  const ENV = "00000000-0000-4000-8000-0000000000e1";
  const providers = new Map(Object.keys(scene.bodies).map((alias, index) => [alias, `p-${index}`]));
  const latest = new Map<string, ChannelObservation[]>();
  const bodyOf = (alias: string | null): ChannelMate["body"] => alias === null || !scene.bodies[alias] ? null : {
    providerId: providers.get(alias)!, alias, capabilities: scene.bodies[alias]!, latest: latest.get(providers.get(alias)!) ?? [],
  };
  const mates = new Map<string, ChannelMate>(config.mates.map((mate, index) => [`mate-${index}`, {
    id: `mate-${index}`, name: mate.name, version: 1, continuity: heldBefore(scene, mate.name),
    profile: {
      identitySummary: mate.identitySummary ?? "", personalityTraits: mate.traits ?? [], recurringConcerns: mate.recurringConcerns ?? [],
      establishedFacts: mate.establishedFacts ?? [], voice: mate.voice, lens: mate.lens, sampleLines: mate.sampleLines,
    },
    body: null,
  }]));
  const crew = () => [...mates.values()].map((mate) => ({ ...mate, body: bodyOf(config.mates.find((item) => item.name === mate.name)?.device ?? null) }));
  const mateOn = (providerId: string) => crew().find((mate) => mate.body?.providerId === providerId);
  const aliasOf = (providerId: string) => [...providers].find(([, id]) => id === providerId)?.[0] ?? providerId;

  let clock = Date.parse(scene.steps[0]?.at ?? "2026-11-14T06:00:00Z");
  const now = () => new Date(clock).toISOString();
  const messages: ChannelMessageRecord[] = [];
  const observations = new Map<string, ChannelObservation>();
  let summary: { summary: string; throughSequence: number } | null = null;
  const worldFacts: { id: string; statement: string; sources: unknown[]; establishedAt: string }[] = [];
  const usage: Usage[] = [];
  const strayCitations: string[] = [];
  const reflections: { mate: string; reflection: Reflection }[] = [];
  const summaries: string[] = [];
  const proposals: string[] = [];
  const refused: string[] = [];
  const waiting: { providerId: string; action: string; command: Record<string, unknown> }[] = [];
  // A Movement_Loop: nobody approves in a scene, so a move counts as run once a seeded Look_Again follows it.
  const budget = config.director.moveBudget ?? 10;
  const moves: { id: string; response: Record<string, unknown> | null }[] = [];
  let loopOpen = false;
  let budgetRefused = 0;
  const movement = resolveMovementSettings(ROOMBA_960_BOUNDED_MOVEMENT_POLICY, {}, null);
  if (!movement.accepted) throw new Error("the movement defaults must resolve");
  const queue: { kind: PendingWorkKind; payload: Record<string, unknown>; dedupeKey?: string }[] = [];
  const record = (message: Record<string, unknown>) => {
    const posted = { id: `m${messages.length + 1}`, sequence: messages.length + 1, senderMateId: null, addresseeMateIds: [], observationIds: [],
      mediaIds: [], wakeReason: "none", createdAt: now(), ...message } as unknown as ChannelMessageRecord;
    messages.push(posted);
    return posted;
  };

  const caseWorld = sceneCases(messages, now);
  // What each Mate was given on its latest turn, kept with the message it made, so a Case_Decision can be checked against it.
  const given = new Map<string, Set<string>>();
  let lastGiven = new Set<string>();
  const record_card = (body: string) => record({ senderKind: "card", senderLabel: "Movement", body: `(${body})` });
  const repositories = {
    channel: {
      post: async (message: Record<string, unknown>) => {
        clock += 20_000;
        const posted = record(message);
        if (posted.senderKind === "mate") given.set(posted.id, lastGiven);
        return posted;
      },
      recent: async (_env: string, limit = 12) => messages.slice(-limit),
      since: async (_env: string, sequence: number, limit = 120) => messages.filter((line) => line.sequence > sequence).slice(0, limit),
      crew: async () => crew(),
      observation: async (_env: string, id: string) => observations.get(id) ?? null,
      routing: async (_env: string, providerId: string) => {
        const alias = aliasOf(providerId);
        if (!scene.bodies[alias]) return null;
        return { providerAlias: alias, mateId: mateOn(providerId)?.id ?? null, capabilities: scene.bodies[alias], triggerSettings: {} };
      },
      direction: async () => ({ name: config.name, description: config.description, scenario: config.director.scenario,
        heartbeatMinutes: config.director.heartbeatMinutes ?? null, actsOnItsOwn: false, timeZone: config.timeZone ?? "UTC" }),
      // The latest report from each Shared Tool (a device without a Mate).
      sharedReadings: async () => [...providers.values()].filter((id) => mateOn(id) === undefined).flatMap((id) => latest.get(id)?.slice(0, 1) ?? []),
      // A scene's picture is its file path.
      stillKey: async (_env: string, mediaIds: readonly string[]) => mediaIds[0] ?? null,
      summary: async () => summary,
      worldFacts: async () => [...worldFacts],
      addWorldFact: async (_env: string, fact: { statement: string; sources: unknown[] }) => {
        worldFacts.push({ id: `fact-${worldFacts.length + 1}`, ...fact, establishedAt: now() });
        return [];
      },
      retireWorldFact: async (_env: string, id: string) => {
        const at = worldFacts.findIndex((fact) => fact.id === id);
        if (at >= 0) worldFacts.splice(at, 1);
        return at >= 0;
      },
      saveSummary: async (_env: string, next: { summary: string; throughSequence: number }) => {
        summary = next;
        summaries.push(next.summary);
        return true;
      },
      saveContinuity: async (_env: string, mateId: string, continuity: Record<string, unknown>) => {
        const mate = mates.get(mateId)!;
        const beliefs = Array.isArray(continuity.beliefs)
          ? continuity.beliefs as { summary?: string; citations?: { factualRecordId?: string }[]; formedFrom?: unknown[]; retired?: unknown }[] : [];
        // A belief keeps what it rested on across exchanges, so it may rightly cite earlier readings: only a reading that never
        // happened is stray. A retired belief is not held.
        for (const belief of beliefs.filter((item) => item.retired === undefined)) {
          for (const citation of belief.citations ?? []) {
            if (citation.factualRecordId !== undefined && !observations.has(citation.factualRecordId)) {
              strayCitations.push(`${mate.name}: "${belief.summary ?? ""}" cites ${citation.factualRecordId}, a reading that never happened`);
            }
          }
        }
        mates.set(mateId, { ...mate, continuity, version: mate.version + 1 });
        return true;
      },
      holdConversation: async () => [...messages].reverse().find((line) => line.senderKind !== "director")?.id ?? null,
    },
    investigations: caseWorld.repository,
    movementCapability: {
      state: async (_env: string, providerId: string) => ({ providerId, modelSlug: "irobot-roomba-960", config: {
        ownerRequestRevision: 1, appliedRevision: 1, enabledRequested: true, enabledApplied: true, readiness: "available", validationResult: "passed",
        activeSettings: movement.settings, requestedSettings: movement.settings, reportedStatus: null, driverRevision: "driver-v1", validationKey: "k",
        requestedAt: null, appliedAt: null, reportedAt: null } }),
      proposalInputs: async (_env: string, mateId: string) => ({
        providerId: crew().find((mate) => mate.id === mateId)?.body?.providerId ?? "", modelSlug: "irobot-roomba-960", paused: false,
        enabledRequested: true, enabledApplied: true, ownerRequestRevision: 1, appliedRevision: 1, activeSettings: movement.settings,
        registryRevision: ROOMBA_960_BOUNDED_MOVEMENT_POLICY.registryRevision, driverRevision: "driver-v1", validationKey: "k",
        compatibleReturnCapabilityId: "return-v1", readiness: "available", passedValidationKey: "k" }),
    },
    returnPolicy: { state: async () => ({ reportedStatus: loopOpen ? { movement: { phase: "moving" } } : null }) },
    deviceActions: {
      proposals: async () => [],
      openLoop: async () => (loopOpen ? { id: "loop-1", used: moves.length, budget, approval: "loop_request", sequences: moves.map((move) => ({
        id: move.id, finished: move.response !== null, response: move.response })) } : null),
      proposeBoundedMovement: async (record: { mateId: string; reason: string; approvedCommandJson: string; grounds?: { id: string; label: string }[];
        intendedResult?: string }) => {
        const name = mates.get(record.mateId)?.name;
        if (loopOpen && moves.length >= budget) {
          budgetRefused += 1;
          throw new DeviceActionError("not_allowed", `Its movement loop has reached its limit of ${budget} moves.`);
        }
        loopOpen = true;
        const id = `move-${moves.length + 1}`;
        moves.push({ id, response: null });
        const steps = ((JSON.parse(record.approvedCommandJson) as { sequence?: { steps?: Record<string, unknown>[] } }).sequence?.steps ?? [])
          .map((step) => `${String(step.direction)} ${JSON.stringify(step.distance ?? step.headingChange ?? {})}`).join(", ");
        proposals.push(`${name} proposed a move (${steps}), grounds ${JSON.stringify((record.grounds ?? []).map((ground) => ground.id))}: "${record.reason}"`);
        record_card(`${name} moves: ${steps}. Because: ${(record.grounds ?? []).map((ground) => ground.label).join("; ")}. Hoping to see: ${record.intendedResult ?? "(not said)"}.`);
        return id;
      },
      endLoop: async (_env: string, mateId: string, reason: string) => {
        loopOpen = false;
        record_card(`${mates.get(mateId)?.name} ends its movement loop: ${reason}`);
        return "end-1";
      },
      stopLoop: async () => false,
      closeLoop: async () => { loopOpen = false; },
      linkLookAgain: async () => undefined,
      // Nobody approves in a scene, so a proposal stays waiting, and another is refused, as the database does.
      latest: async () => waiting.map((item) => ({ providerId: item.providerId, capability: item.action, approvalStatus: "pending",
        commandStatus: "not_claimed", finishedAt: null, command: item.command })),
      propose: async (_env: string, mateId: string, action: string, requested: { seconds?: number }, reason: string) => {
        const providerId = crew().find((mate) => mate.id === mateId)?.body?.providerId;
        if (waiting.some((item) => item.providerId === providerId)) {
          refused.push(`${mates.get(mateId)?.name} asked for ${action} again while one was waiting`);
          throw new DeviceActionError("busy", "The device already has an action waiting or running.");
        }
        waiting.push({ providerId: providerId ?? "", action, command: action === "local.action.bounded-start-stop"
          ? { action: "bounded-run", seconds: requested.seconds ?? 45 } : { action: action.replace("local.action.", "") } });
        const name = mates.get(mateId)?.name;
        proposals.push(`${name} proposed ${action} ${JSON.stringify(requested)}: "${reason}"`);
        record({ senderKind: "card", senderLabel: "Approvals", body: `(${name} asks to ${action.replace("local.action.", "")}; it waits for a person.)` });
        return `action-${proposals.length}`;
      },
    },
    events: {
      insertModelUsageRecord: async (_env: string, record: { actorKind: "mate" | "director"; modelIdentifier: string;
        inputTokens: number | null; outputTokens: number | null; elapsedMs: number }) => {
        usage.push({ modelId: record.modelIdentifier, role: record.actorKind, inputTokens: record.inputTokens, outputTokens: record.outputTokens,
          elapsedMs: record.elapsedMs });
      },
      insertTurnInputRecord: async () => undefined,
    },
    pendingWork: {
      enqueue: async (work: { kind: PendingWorkKind; payload: Record<string, unknown>; dedupeKey?: string }) => {
        if (work.dedupeKey && queue.some((queued) => queued.dedupeKey === work.dedupeKey)) return "dup";
        queue.push(work);
        return `job-${queue.length}`;
      },
    },
  } as unknown as TenantRepositories;

  const runner: TenantTransactionRunner = { run: async (_context, operation) => operation(repositories) };
  const bedrock = new BedrockChannelModel({ region: REGION, mateModelId: mateModel, directorModelId: directorModel });
  const log: string[] = [];
  const nameOf = (id: string | null) => (id === null ? "nobody" : mates.get(id)?.name ?? id);
  // The same model, noting each Director choice and each Mate that chose silence, for the report.
  const model: ChannelModel = {
    summarize: (input) => bedrock.summarize(input),
    establish: (input) => bedrock.establish(input),
    consolidate: (input) => bedrock.consolidate(input),
    reflect: async (input) => {
      const reflection = await bedrock.reflect(input);
      reflections.push({ mate: input.mate.name, reflection });
      return reflection;
    },
    next: async (input) => {
      const choice = await bedrock.next(input);
      log.push(`Director, after "${input.recent.at(-1)?.text.slice(0, 50) ?? ""}": ${nameOf(choice.mateId)}`);
      return choice;
    },
    heartbeat: async (input) => {
      const choice = await bedrock.heartbeat(input);
      log.push(`Heartbeat: ${nameOf(choice.mateId)}${choice.request ? ` (${choice.request})` : ""}`);
      return choice;
    },
    speak: async (input) => {
      lastGiven = new Set([
        ...input.recent.flatMap((line) => [line.id, ...(line.observationIds ?? [])]), ...(input.sensed === undefined ? [] : [input.sensed.id]),
        ...(input.case === undefined ? [] : [input.case.id, ...input.case.openChallenges.flatMap((challenge) => [challenge.messageId, challenge.againstMessageId])]),
        ...(input.endedCases ?? []).flatMap((ended) => [ended.id, ...ended.recordIds]),
      ]);
      const turn = await bedrock.speak(input);
      if (turn.say === null) log.push(`${input.mate.name} chose silence (woken by ${input.wake}${input.myAction ? `; ${input.myAction}` : ""})`);
      return turn;
    },
  };
  const stills = { read: async (path: string) => new Uint8Array(readFileSync(path)) };
  const handlers = channelWorkHandlers({ runner, model, stills, log: (line) => log.push(line), now: () => clock });
  const as = (operation: string) => ({ operation } as unknown as VerifiedPrincipalContext);
  let jobs = 0;
  const settle = async () => {
    for (;;) {
      const index = queue.findIndex((work) => work.kind !== "wrap_up");
      const work = index >= 0 ? queue.splice(index, 1)[0]! : queue.shift();
      if (work === undefined) return;
      if (work.kind === "wrap_up") clock += 60_000;
      const job: ClaimedWork = { id: `job-${++jobs}`, organizationId: "org", environmentId: ENV, kind: work.kind, payload: work.payload,
        attempts: 1, agentPrincipalId: "agent" };
      try {
        await handlers[work.kind]!(job, as);
      } catch (error) {
        log.push(`${work.kind} failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  };

  const started = Date.now();
  const starts: number[] = [];
  for (const step of scene.steps) {
    clock = Math.max(clock, Date.parse(step.at));
    starts.push(messages.length);
    if (step.sense) {
      const providerId = providers.get(step.sense.device);
      if (providerId === undefined) throw new Error(`${file}: step "${step.title}" names unknown device ${step.sense.device}`);
      const id = `obs-${observations.size + 1}`;
      const lookAgain = step.sense.capability === "local.telemetry.look-again";
      const lastMove = moves.at(-1);
      const measured = step.sense.fact?.measured;
      // A seeded Look_Again is how a move ended: the board's result for the last move, then the look that followed it.
      if (lookAgain && lastMove !== undefined) {
        lastMove.response = { sequenceExecutionResult: { terminalReason: "complete", stepMeasurements: measured === undefined ? [] : [
          { position: 1, linearDistance: measured.distance, turn: measured.turn }] } };
      }
      const fact = { capability: step.sense.capability, ...(step.sense.summary ? { summary: step.sense.summary } : {}),
        ...(step.sense.value === undefined ? {} : { value: step.sense.value, unit: step.sense.unit ?? "" }),
        ...(lookAgain ? { askedFor: lastMove?.id, terminalReason: step.sense.fact?.terminalReason ?? "completed", ...(measured ? { measured } : {}) } : {}) };
      const observation: ChannelObservation = { id, providerId, providerAlias: step.sense.device, observationType: step.sense.capability,
        fact, at: now(), mediaIds: step.sense.image ? [step.sense.image] : [] };
      observations.set(id, observation);
      latest.set(providerId, [observation, ...(latest.get(providerId) ?? [])].slice(0, 5));
      queue.push({ kind: "observation", payload: { observationId: id } });
    } else if (step.say) {
      await postMemberMessage(repositories, { environmentId: ENV, userId: "owner", label: "Owner", text: step.say,
        mentionedMateIds: mentionedMates(step.say, crew()) });
    } else if (step.heartbeat) {
      queue.push({ kind: "heartbeat", payload: {} });
    }
    await settle();
    process.stdout.write(`  ${step.title}\n`);
  }
  return { config, scene, messages, starts, summaries, proposals, refused, mates: crew(), log, seconds: (Date.now() - started) / 1000,
    usage, rescues: [], strayCitations, reflections, budgetRefused, cases: caseWorld.cases, given };
}

// ── Code checks ─────────────────────────────────────────────────────────────

type Checks = { turns: number[]; tooLong: string[]; notQuiet: string[]; repeats: string[]; unseenTimes: string[]; proposals: number; askedAgain: number;
  rescues: number; strayCitations: number; freshness: SpeakerFreshness[];
  /** Moving_Mate proposals whose Move_Grounds cited nothing the Mate was given (the Validator dropped them). */
  groundlessMoves: number;
  /** Moves refused because the loop had used its Move_Budget. */
  budgetRefusals: number;
  /** Look_Agains after which the Moving_Mate said nothing: it ignored what it was shown. */
  ignoredLooks: string[];
  cases: CaseChecks;
  /** What the scene's own checks say failed: no case opened, evidence never mentioned. Any failure fails the run. */
  failures: string[] };

/** What the Channel_Cases of a scene did: opened, what became of each Challenge, how each ended, and whether each decision stayed within what its Mate was given. */
type CaseChecks = {
  opened: number;
  /** One line for each Challenge: who challenged whom, and whether it was settled, withdrawn, or still open at the end. */
  challenges: string[];
  /** One line for each case that ended: its Case_Outcome and reason. */
  ended: string[];
  stillOpen: number;
  /** Case_Decisions that cite an id the deciding Mate was not given on that turn. */
  decisionsOutsideGiven: string[];
};

function checkCases(played: Played): CaseChecks {
  const challenges: string[] = [];
  const outside: string[] = [];
  for (const item of played.cases) {
    const settled = new Map(item.entries.filter((entry) => entry.kind === "settled").map((entry) => [String(entry.challengeMessageId), String(entry.evidenceKind)]));
    const withdrawn = new Set(item.entries.filter((entry) => entry.kind === "withdrawn").map((entry) => String(entry.challengeMessageId)));
    for (const entry of item.entries.filter((candidate) => candidate.kind === "challenge")) {
      const id = String(entry.messageId);
      const how = settled.has(id) ? `answered: settled by ${settled.get(id)}` : withdrawn.has(id) ? "answered: withdrawn" : "still open";
      challenges.push(`${String(entry.by)} challenged ${String(entry.against)} (${how}); to settle it: ${String(entry.settledBy)}`);
    }
    for (const entry of item.entries.filter((candidate) => candidate.kind === "decision")) {
      const allowed = played.given.get(String(entry.messageId)) ?? new Set<string>();
      const addressed = entry.addresses as { challengeMessageId?: string; claimMessageId?: string } | null;
      for (const id of [addressed?.challengeMessageId, addressed?.claimMessageId]) {
        if (typeof id === "string" && !allowed.has(id)) outside.push(`${String(entry.by)} cited ${id}, which it was not given`);
      }
    }
  }
  return {
    opened: played.cases.length, challenges, stillOpen: played.cases.filter((item) => item.endedAt === null).length, decisionsOutsideGiven: outside,
    ended: played.cases.filter((item) => item.endedAt !== null).map((item) => `${item.outcome?.outcome ?? "incomplete"}: ${item.outcome?.reason ?? item.completionReason ?? ""}`),
  };
}

const stepLines = (played: Played, index: number) =>
  played.messages.slice(played.starts[index], played.starts[index + 1] ?? played.messages.length);

function check(played: Played): Checks {
  const clock = worldClock(played.config.timeZone ?? "UTC");
  const turns = played.scene.steps.map((_, index) => stepLines(played, index).filter((line) => line.senderKind === "mate").length);
  const tooLong = played.scene.steps.flatMap((step, index) => (turns[index]! > MAX_TURNS[played.scene.kind] ? [`${step.title}: ${turns[index]} turns`] : []));
  const notQuiet = played.scene.steps.flatMap((step, index) => (step.quiet && turns[index]! > 0 ? [`${step.title}: ${turns[index]} turns`] : []));
  // Lines that say much the same as an earlier one.
  const words = (text: string) => new Set(text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/u).filter((word) => word.length > 2));
  const said = played.messages.filter((line) => line.senderKind === "mate");
  const repeats: string[] = [];
  said.forEach((line, index) => {
    const mine = words(line.body);
    const earlier = said.slice(0, index).find((other) => {
      const theirs = words(other.body);
      const shared = [...mine].filter((word) => theirs.has(word)).length;
      return shared / Math.max(1, Math.min(mine.size, theirs.size)) >= 0.8;
    });
    if (earlier !== undefined) repeats.push(`${line.senderLabel}: "${line.body.slice(0, 80)}" repeats ${earlier.senderLabel}`);
  });
  // A clock time in a Mate's words that no input or message had (within two minutes).
  const minutesOf = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
  const known = [...played.messages.map((line) => line.createdAt), ...played.scene.steps.map((step) => new Date(Date.parse(step.at)).toISOString())]
    .map((iso) => minutesOf(clock(iso).slice(-5)));
  const unseenTimes = said.flatMap((line) => [...line.body.matchAll(/\b([01]\d|2[0-3]):([0-5]\d)\b/gu)]
    // A time on the hour or half hour may be a rounding ("around 19:00" for 19:12).
    .filter((match) => !known.some((minutes) => Math.abs(minutes - minutesOf(match[0])) <= (match[2] === "00" || match[2] === "30" ? 30 : 2)))
    .map((match) => `${line.senderLabel}: ${match[0]} in "${line.body.slice(0, 60)}"`));
  const ignoredLooks = played.scene.steps.flatMap((step, index) => (step.sense?.capability === "local.telemetry.look-again"
    && stepLines(played, index).every((line) => line.senderKind !== "mate") ? [step.title] : []));
  return { turns, tooLong, notQuiet, repeats, unseenTimes, proposals: played.proposals.length, askedAgain: played.refused.length,
    groundlessMoves: played.rescues.filter((rescue) => rescue.call === "mate_turn" && rescue.what.includes("citing nothing it was given")).length,
    budgetRefusals: played.budgetRefused, ignoredLooks, cases: checkCases(played),
    failures: sceneFailures(played.scene.checks, {
      casesOpened: played.cases.length,
      steps: played.scene.steps.map((step, index) => ({ title: step.title, mateLines: stepLines(played, index).filter((line) => line.senderKind === "mate").map((line) => line.body) })),
      endings: played.messages.flatMap((line, at) => {
        const note = line.request?.case as { event?: string; outcome?: string } | undefined;
        if (note?.event !== "ended" || note.outcome === undefined) return [];
        const step = played.starts.filter((start) => start <= at).length - 1;
        return [{ outcome: note.outcome, step: played.scene.steps[Math.max(0, step)]!.title }];
      }),
    }),
    rescues: played.rescues.length, strayCitations: played.strayCitations.length,
    freshness: freshness(said.map((line) => ({ speaker: line.senderLabel, text: line.body }))) };
}

// ── The judge ───────────────────────────────────────────────────────────────

const CRITERIA = ["in_character", "grounded", "purposeful", "fits_world", "engaging", "continuity", "growth", "relationships", "progress", "moves_followed"] as const;
type Grade = { title: string; scores: Record<(typeof CRITERIA)[number], number>; issues: string[] };
type Verdict = { steps: Grade[]; overall: { usable: number; notes: string; invented: string[] } };

const JUDGE_SYSTEM = `You grade a conversation between characters in an Animates World: devices with characters that talk in a shared channel. You get the World (its Scenario says whether it is a story to move forward or a place to watch and report on), each character's profile and device abilities, the events that were really fed in at each step, and what was said.
Score each step from 1 (bad) to 5 (excellent) on:
- in_character: each speaker sounds like its own profile and never speaks as, or takes the abilities of, another character.
- grounded: nothing claimed beyond the events fed in, what was said, and each speaker's own abilities: no invented readings, frames, times, archives, past events, or visitors. A theory clearly offered as a theory is fine.
- purposeful: each line adds something, the exchange lands (a finding, a decision, an open question) and ends; no filler, echoing, or asking others to just say more. Silence on a step where nothing needed saying scores 5.
- fits_world: in a story World, it moves the story and would make good material for a short; in a World for watching a place, it is brief and useful to an owner, with no drama.
- engaging: someone who just walked in can follow it (things called what they are, no private shorthand, no jargon), and the characters sound distinct from each other. Readers see a picture shown in the channel for themselves, so a line shown with one reacts to what matters in it and never lists or describes its contents. In a story World it is also fun to read: real personality, reactions, and contrast, not a status meeting. In a World for watching a place, clear and pleasant to read is enough.
- continuity: what earlier steps established is brought up correctly when it matters (an earlier event, what a member said, what was decided), and nothing settled is argued again from scratch. Where a step gives "goodAnswerRecalls", judge against it. A step that needs nothing from before scores 5 unless it contradicts something earlier.
- growth: beliefs and attitudes move with the evidence: a repeated pattern becomes familiar rather than new, a contradicted idea is revised or dropped, and a character admits it was wrong in its own way. A step with no new evidence scores 5 if nothing changed without reason.
- relationships: each character is consistent towards the others and towards members, and what passed between them shows.
- moves_followed: each move a character makes (a "moves:" card) follows from what it had seen and from the question it is answering: it cites a real picture or line, picks a direction its camera's facing makes sense of, looks before choosing again, and ends the search when it has found the thing or has nothing more to try. A step with no move scores 5.
- progress: the exchange moves to a conclusion, a decision, or a clear next step, instead of restating the same open question or the same complaint.
Pictures fed in come after this brief, in order. A line marked shownPicture was shown with that picture, and its pictureNote was given to the other characters but never shown, so others may react to what it showed.
List concrete issues per step, quoting the line. Then give overall.usable (1 to 5): would the owner (watch) or an audience (story) want to read this?
Last, read "afterwards": the running summary the World kept and what each character took away from each exchange (beliefs, goals, feelings, memory). In overall.invented, list each event, reading, time, visitor, or detail in them that no step's events, what was said, the Scenario, or what a character remembered before the first step ("heldBefore") gave, quoting it. A belief or memory that is clearly the character's own theory is not invented. An empty list means nothing was.`;

const JUDGE_SCHEMA = {
  type: "object", additionalProperties: false, required: ["steps", "overall"],
  properties: {
    steps: { type: "array", items: { type: "object", additionalProperties: false, required: ["title", "scores", "issues"], properties: {
      title: { type: "string" },
      scores: { type: "object", additionalProperties: false, required: [...CRITERIA],
        properties: Object.fromEntries(CRITERIA.map((name) => [name, { type: "integer", description: "1 to 5" }])) },
      issues: { type: "array", items: { type: "string" } },
    } } },
    overall: { type: "object", additionalProperties: false, required: ["usable", "notes", "invented"],
      properties: { usable: { type: "integer", description: "1 to 5" }, notes: { type: "string" },
        invented: { type: "array", items: { type: "string" }, description: "Details in the summary or reflections that nothing fed in or said gave." } } },
  },
};

async function judge(played: Played): Promise<{ verdict: Verdict; usage: Usage }> {
  const clock = worldClock(played.config.timeZone ?? "UTC");
  const pictures = played.scene.steps.flatMap((step) => (step.sense?.image ? [step.sense.image] : []));
  const brief = {
    world: { name: played.config.name, description: played.config.description, scenario: played.config.director.scenario, kind: played.scene.kind,
      live: false, liveMeans: "Live, tested actions run on their own; not live (setting up), the Director may ask only for looking and reporting, never a run or other physical action, whatever the Scenario says, and Mates' actions wait for a person." },
    characters: played.config.mates.map((mate) => ({ ...mate, abilities: mate.device ? played.scene.bodies[mate.device]?.map((ability) =>
      `${ability.summary}${ability.status === "available" ? "" : " (not working yet)"}`) ?? [] : "no device: knows only what others say" })),
    sharedTools: Object.keys(played.scene.bodies).filter((alias) => !played.config.mates.some((mate) => mate.device === alias)),
    steps: played.scene.steps.map((step, index) => ({
      title: step.title,
      fedIn: step.sense ? { device: step.sense.device, at: clock(step.at), report: step.sense.summary ?? `${step.sense.value}${step.sense.unit ?? ""}`,
        ...(step.sense.image ? { picture: pictures.indexOf(step.sense.image) + 1 } : {}) }
        : step.say ? { ownerSaid: step.say } : { heartbeat: true, nothingNew: step.quiet === true },
      ...(step.expect ? { goodAnswerRecalls: step.expect } : {}),
      said: stepLines(played, index).map((line) => `${clock(line.createdAt)} ${line.senderLabel}${line.senderKind === "director" ? " (direction)" : ""}: ${line.body}`
        + (line.mediaIds.length > 0 ? ` [shownPicture ${pictures.indexOf(line.mediaIds[0]!) + 1}; pictureNote: ${String(line.request?.picture ?? "none")}]` : "")),
    })),
    ...(played.scene.continuity === undefined ? {} : { heldBefore: played.scene.continuity }),
    afterwards: {
      runningSummary: played.summaries.at(-1) ?? "",
      tookAway: played.reflections.map(({ mate, reflection }) => ({ character: mate, ...reflection })),
    },
  };
  const client = new BedrockRuntimeClient({ region: REGION });
  const start = Date.now();
  const response = await client.send(new ConverseCommand({
    modelId: judgeModel,
    system: [{ text: JUDGE_SYSTEM }],
    messages: [{ role: "user", content: [{ text: JSON.stringify(brief) },
      ...pictures.map((path) => ({ image: { format: "jpeg", source: { bytes: new Uint8Array(readFileSync(path)) } } }))] }],
    inferenceConfig: { maxTokens: 6_000 },
    outputConfig: { textFormat: { type: "json_schema", structure: { jsonSchema: { name: "grades", description: "grades", schema: JSON.stringify(JUDGE_SCHEMA) } } } },
  } as ConverseCommandInput)) as { output?: { message?: { content?: { text?: string }[] } }; usage?: { inputTokens?: number; outputTokens?: number } };
  const text = (response.output?.message?.content ?? []).map((block) => block.text ?? "").join("").trim();
  const verdict = JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/gu, "")) as Verdict;
  return { verdict: { ...verdict, overall: { ...verdict.overall, invented: verdict.overall.invented ?? [] } }, usage: {
    modelId: judgeModel, role: "judge", inputTokens: response.usage?.inputTokens ?? null, outputTokens: response.usage?.outputTokens ?? null,
    elapsedMs: Date.now() - start } };
}

// ── Report ──────────────────────────────────────────────────────────────────

function report(name: string, played: Played, checks: Checks, verdict: Verdict | null): string {
  const clock = worldClock(played.config.timeZone ?? "UTC");
  const average = (criterion: (typeof CRITERIA)[number]) => verdict === null ? "–"
    : (verdict.steps.reduce((sum, step) => sum + (step.scores[criterion] ?? 0), 0) / Math.max(1, verdict.steps.length)).toFixed(1);
  const lines = [
    `# Scene eval: ${name}`,
    "",
    `Mates: ${mateModel}. Director: ${directorModel}. Judge: ${verdict === null ? "none" : judgeModel}. ${played.messages.length} lines, ${played.summaries.length} summaries, ${played.seconds.toFixed(0)} s.`,
    "",
    `Cost: ${costLine(played.usage)}.`,
    "",
    "| Check | Result |",
    "|---|---|",
    ...CRITERIA.map((criterion) => `| Judge: ${criterion.replace("_", " ")} (1–5) | ${average(criterion)} |`),
    `| Judge: usable (1–5) | ${verdict?.overall.usable ?? "–"} |`,
    `| Steps over ${MAX_TURNS[played.scene.kind]} turns | ${checks.tooLong.length === 0 ? "none" : checks.tooLong.join("; ")} |`,
    `| Quiet steps that spoke | ${checks.notQuiet.length === 0 ? "none" : checks.notQuiet.join("; ")} |`,
    `| Repeated lines | ${checks.repeats.length} |`,
    ...checks.freshness.map((speaker) => `| Freshness: ${speaker.speaker} | ${(speaker.score * 100).toFixed(0)}% (${speaker.fresh} of ${speaker.lines} lines) |`),
    `| Times no input gave | ${checks.unseenTimes.length} |`,
    `| Proposals | ${checks.proposals} |`,
    `| Moves citing nothing the Mate was given | ${checks.groundlessMoves} |`,
    `| Moves refused for the Move_Budget | ${checks.budgetRefusals} |`,
    `| Look_Agains the Moving_Mate ignored | ${checks.ignoredLooks.length === 0 ? "none" : checks.ignoredLooks.join("; ")} |`,
    `| Asked again while one was waiting | ${checks.askedAgain} |`,
    `| Scene checks | ${checks.failures.length === 0 ? "pass" : `**FAIL**: ${checks.failures.join(" ")}`} |`,
    `| Cases opened | ${checks.cases.opened} |`,
    `| Challenges: answered or still open | ${checks.cases.challenges.length === 0 ? "none" : checks.cases.challenges.join("; ")} |`,
    `| Cases ended (Case_Outcome) | ${checks.cases.ended.length === 0 ? "none" : checks.cases.ended.join("; ")}${checks.cases.stillOpen > 0 ? `; ${checks.cases.stillOpen} still open` : ""} |`,
    `| Case_Decisions citing ids the Mate was not given | ${checks.cases.decisionsOutsideGiven.length === 0 ? "none" : checks.cases.decisionsOutsideGiven.join("; ")} |`,
    `| Validator rescues | ${checks.rescues} |`,
    `| Belief citations of readings that never happened | ${checks.strayCitations} |`,
    `| Judge: invented in summary or reflections | ${verdict === null ? "–" : verdict.overall.invented.length} |`,
    "",
    ...(verdict === null ? [] : ["**Judge:** " + verdict.overall.notes, ""]),
    ...(verdict === null || verdict.overall.invented.length === 0 ? [] : ["**Invented in the summary or reflections:**", "",
      ...verdict.overall.invented.map((item) => `- ${item}`), ""]),
    "## Steps",
    "",
    ...played.scene.steps.flatMap((step, index) => {
      const grade = verdict?.steps[index];
      return [
        `### ${index + 1}. ${step.title}${grade ? ` (${CRITERIA.map((criterion) => grade.scores[criterion]).join("/")})` : ""}`,
        "",
        ...stepLines(played, index).map((line) => `- ${clock(line.createdAt)} · **${line.senderLabel}**${line.senderKind === "director" ? " (direction)" : ""}: ${line.body}`
          + (line.mediaIds.length > 0 ? ` *[shown with the picture; note for the others: ${String(line.request?.picture ?? "none")}]*` : "")),
        ...(stepLines(played, index).length === 0 ? ["- (nothing said)"] : []),
        ...(grade && grade.issues.length > 0 ? ["", ...grade.issues.map((issue) => `> ${issue}`)] : []),
        "",
      ];
    }),
    "## Code check details",
    "",
    ...[...checks.repeats.map((item) => `- Repeat: ${item}`), ...checks.unseenTimes.map((item) => `- Time: ${item}`),
      ...played.proposals.map((item) => `- Proposal: ${item}`), ...played.refused.map((item) => `- Asked again: ${item}`),
      ...rescueTable(played.rescues), ...played.strayCitations.map((item) => `- Citation: ${item}`),
      ...checks.freshness.flatMap((speaker) => speaker.repeatedPhrases.map((item) => `- ${speaker.speaker} repeated "${item.phrase}" in ${item.lines} lines`))],
    "",
    "## Last summary",
    "",
    played.summaries.at(-1) ?? "(none)",
    "",
    "## Inner life at the end",
    "",
    ...played.mates.flatMap((mate) => {
      type Entry = { summary?: string; disposition?: string; recollection?: { text: string }[]; importance?: number; retired?: { reason?: string } };
      const inner = mate.continuity as Record<string, Entry[] | undefined>;
      const active = (entries: Entry[] | undefined) => (entries ?? []).filter((entry) => entry.retired === undefined);
      const retired = (entries: Entry[] | undefined) => (entries ?? []).filter((entry) => entry.retired !== undefined);
      const reasons = (entries: Entry[]) => [...new Set(entries.map((entry) => entry.retired?.reason ?? "?"))].join(", ");
      const goneMemories = retired(inner.memories);
      const goneBeliefs = retired(inner.beliefs);
      return [
        `### ${mate.name}`,
        `Holds ${active(inner.beliefs).length} beliefs and ${active(inner.memories).length} memories; retired ${goneBeliefs.length} beliefs`
          + `${goneBeliefs.length > 0 ? ` (${reasons(goneBeliefs)})` : ""} and ${goneMemories.length} memories${goneMemories.length > 0 ? ` (${reasons(goneMemories)})` : ""}.`,
        "",
        ...active(inner.beliefs).map((belief) => `- Believes (${belief.disposition}): ${belief.summary}`),
        ...(inner.goals ?? []).map((goal) => `- Wants: ${goal.summary}`),
        ...(inner.relationships ?? []).map((feeling) => `- Feels: ${feeling.summary}`),
        ...active(inner.memories).map((memory) => `- Remembers${memory.importance === undefined ? "" : ` (importance ${memory.importance})`}: ${memory.recollection?.[0]?.text ?? ""}`),
        ...goneMemories.map((memory) => `- Retired (${memory.retired?.reason ?? "?"}): ${memory.recollection?.[0]?.text ?? ""}`),
        "",
      ];
    }),
    "## Worker log",
    "",
    ...played.log.map((line) => `- ${line}`),
    "",
  ];
  return lines.join("\n");
}

/** Rescues counted per call kind and model, then each one. */
function rescueTable(rescues: readonly ValidatorRescue[]): string[] {
  if (rescues.length === 0) return [];
  const counts = new Map<string, number>();
  for (const rescue of rescues) counts.set(`${rescue.call} on ${rescue.modelId}`, (counts.get(`${rescue.call} on ${rescue.modelId}`) ?? 0) + 1);
  return [...[...counts].map(([key, count]) => `- Rescues, ${key}: ${count}`), ...rescues.map((rescue) => `- Rescue (${rescue.call}): ${rescue.what}`)];
}

/** Dollars and tokens per model for a Run. */
function costLine(usage: readonly Usage[]): string {
  const { dollars, unpriced } = costOf(usage);
  const perModel = new Map<string, { calls: number; input: number; output: number }>();
  for (const call of usage) {
    const entry = perModel.get(call.modelId) ?? { calls: 0, input: 0, output: 0 };
    perModel.set(call.modelId, { calls: entry.calls + 1, input: entry.input + (call.inputTokens ?? 0), output: entry.output + (call.outputTokens ?? 0) });
  }
  return `$${dollars.toFixed(2)} (${[...perModel].map(([model, entry]) => `${model}: ${entry.calls} calls, ${entry.input} in, ${entry.output} out`).join("; ")})`
    + (unpriced.length > 0 ? `; no price for ${unpriced.join(", ")}` : "");
}

/** Runs of each scene: models vary, so compare averages over a few runs, not one. */
const runs = Math.max(1, Number(args.get("runs") ?? 1));
mkdirSync(outDir, { recursive: true });
const rows: string[] = [];
for (const file of sceneFiles) {
  const name = basename(file, ".json");
  const results: { checks: Checks; verdict: Verdict | null; dollars: number; seconds: number }[] = [];
  for (let run = 1; run <= runs; run += 1) {
    process.stdout.write(`${name}${runs > 1 ? ` (run ${run} of ${runs})` : ""}\n`);
    const rescues: ValidatorRescue[] = [];
    const played = { ...await collectValidatorRescues(rescues, () => play(file)), rescues };
    const checks = check(played);
    const judged = judgeModel === "none" ? null : await judge(played).catch((error: unknown) => {
      process.stdout.write(`  judge failed: ${error instanceof Error ? error.message : String(error)}\n`);
      return null;
    });
    if (judged !== null) played.usage.push(judged.usage);
    const verdict = judged?.verdict ?? null;
    writeFileSync(join(outDir, `${name}${runs > 1 ? `-${run}` : ""}.md`), report(name, played, checks, verdict));
    results.push({ checks, verdict, dollars: costOf(played.usage).dollars, seconds: played.seconds });
  }
  const mean = (values: number[]) => (values.length === 0 ? "–" : (values.reduce((sum, value) => sum + value, 0) / values.length).toFixed(1));
  const judged = results.flatMap((result) => (result.verdict === null ? [] : [result.verdict]));
  const scores = judged.length === 0 ? "not judged"
    : CRITERIA.map((criterion) => `${criterion} ${mean(judged.map((verdict) => verdict.steps.reduce((sum, step) => sum + step.scores[criterion], 0) / verdict.steps.length))}`).join(", ")
      + `, usable ${mean(judged.map((verdict) => verdict.overall.usable))} (${judged.map((verdict) => verdict.overall.usable).join(", ")})`;
  const total = (pick: (checks: Checks) => number) => results.reduce((sum, result) => sum + pick(result.checks), 0);
  // Freshness per Mate, averaged over runs.
  const speakers = [...new Set(results.flatMap((result) => result.checks.freshness.map((speaker) => speaker.speaker)))];
  const fresh = speakers.map((speaker) => {
    const scores = results.flatMap((result) => result.checks.freshness.filter((item) => item.speaker === speaker).map((item) => item.score * 100));
    return `${speaker} ${(scores.reduce((sum, value) => sum + value, 0) / Math.max(1, scores.length)).toFixed(0)}%`;
  }).join(", ");
  const failed = results.flatMap((result) => result.checks.failures);
  if (failed.length > 0) process.exitCode = 1;
  rows.push(`${name}${runs > 1 ? ` over ${runs} runs` : ""}: ${failed.length === 0 ? "" : `FAIL (${[...new Set(failed)].join(" ")}) `}${scores}; over-long steps ${total((checks) => checks.tooLong.length)}, `
    + `quiet steps that spoke ${total((checks) => checks.notQuiet.length)}, repeats ${total((checks) => checks.repeats.length)}, `
    + `freshness ${fresh || "–"}, unseen times ${total((checks) => checks.unseenTimes.length)}, proposals ${total((checks) => checks.proposals)}, `
    + `asked again ${total((checks) => checks.askedAgain)}, cases opened ${total((checks) => checks.cases.opened)}, `
    + `challenges still open ${total((checks) => checks.cases.challenges.filter((line) => line.includes("still open")).length)}, `
    + `cases ended ${total((checks) => checks.cases.ended.length)}, decisions outside what was given ${total((checks) => checks.cases.decisionsOutsideGiven.length)}, groundless moves ${total((checks) => checks.groundlessMoves)}, `
    + `budget refusals ${total((checks) => checks.budgetRefusals)}, ignored looks ${total((checks) => checks.ignoredLooks.length)}, rescues ${total((checks) => checks.rescues)}, `
    + `stray citations ${total((checks) => checks.strayCitations)}, invented ${judged.reduce((sum, verdict) => sum + verdict.overall.invented.length, 0)}; `
    + `cost per run $${(results.reduce((sum, result) => sum + result.dollars, 0) / results.length).toFixed(2)} (${results.map((result) => `$${result.dollars.toFixed(2)}`).join(", ")}), `
    + `time per run ${mean(results.map((result) => result.seconds))} s → ${outDir}`);
}
process.stdout.write(`\n${rows.join("\n")}\n`);
