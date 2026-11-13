/**
 * Scene test: plays seeded events through the real Channel worker and the real
 * model instructions against an in-memory World, so storytelling can be judged
 * and compared across models without a robot, a database, or a live World.
 *
 *   npx tsx apps/api/scripts/scene-test.ts [--mate MODEL] [--director MODEL] [--world FILE] [--out FILE]
 *
 * Uses the workspace file's Scenario and Mate profiles. Each step adds an event
 * (a device report, a member message, or a Heartbeat), then runs the queued work
 * until it settles, then the wrap-up (summary and reflection). It writes the
 * transcript, each summary, and every Mate's inner life at the end. Calls Bedrock.
 */
import { readFileSync, writeFileSync } from "node:fs";

import { BedrockChannelModel, mentionedMates } from "@dead-reckoning/application";
import type {
  ChannelMate, ChannelMessageRecord, ChannelObservation, ClaimedWork, PendingWorkKind, TenantRepositories,
  TenantTransactionRunner, VerifiedPrincipalContext,
} from "@dead-reckoning/postgres";

import { channelWorkHandlers, postMemberMessage } from "../src/channel-work.js";

const args = new Map<string, string>();
for (let index = 2; index < process.argv.length; index += 2) args.set(process.argv[index]!.replace(/^--/u, ""), process.argv[index + 1] ?? "");
const mateModel = args.get("mate") ?? "qwen.qwen3-vl-235b-a22b";
const directorModel = args.get("director") ?? mateModel;
const worldFile = args.get("world") ?? "workspaces/yamanakako-cottage.json";
const out = args.get("out") ?? `scene-test-${mateModel.replace(/[^a-z0-9]+/giu, "-")}.md`;

type WorldConfig = {
  name: string;
  timeZone?: string;
  description: string;
  director: { scenario: string; heartbeatMinutes?: number };
  mates: { name: string; device: string | null; identitySummary?: string; traits?: string[]; recurringConcerns?: string[];
    establishedFacts?: string[]; voice?: string; lens?: string; sampleLines?: string[] }[];
};
const config = JSON.parse(readFileSync(worldFile, "utf8")) as WorldConfig;
const ENV = "00000000-0000-4000-8000-0000000000e1";

// ── The cottage's bodies, as tested on the real devices ──────────────────────
const bodies: Record<string, NonNullable<ChannelMate["body"]>> = {
  "Moulder's chassis": {
    providerId: "p-roomba", alias: "Moulder's chassis", latest: [],
    capabilities: [
      { name: "local.telemetry.robot-state", kind: "read", summary: "Battery, mission phase, errors, and bin.", status: "available",
        trigger: { kind: "event", summary: "Started, stuck, an error, bin full, or back on the dock." } },
      { name: "local.telemetry.robot-path", kind: "read", summary: "The path of a run, as positions from the dock.", status: "available" },
      { name: "pi.camera.frame-observation", kind: "read", summary: "Capture a still from the camera.", status: "available" },
      { name: "local.action.bounded-start-stop", kind: "physical_action", summary: "Start, then stop after a short bounded time.", status: "available" },
      { name: "local.action.dock", kind: "physical_action", summary: "Stop and go back to the dock.", status: "available" },
      { name: "local.action.find", kind: "physical_action", summary: "Play a sound so it can be found (only off the dock).", status: "unverified" },
    ],
  },
  "Deck cam": {
    providerId: "p-deck", alias: "Deck cam", latest: [],
    capabilities: [
      { name: "onvif.event-observation", kind: "read", summary: "Motion events.", status: "available", trigger: { kind: "event", summary: "Motion in view." } },
      { name: "rtsp.frame-observation", kind: "read", summary: "A still frame of the deck and tree line.", status: "available" },
    ],
  },
};
const mates = new Map<string, ChannelMate>(config.mates.map((mate, index) => {
  const id = `mate-${index}`;
  return [id, {
    id, name: mate.name, version: 1, continuity: {},
    profile: {
      identitySummary: mate.identitySummary ?? "", personalityTraits: mate.traits ?? [], recurringConcerns: mate.recurringConcerns ?? [],
      establishedFacts: mate.establishedFacts ?? [], voice: mate.voice, lens: mate.lens, sampleLines: mate.sampleLines,
    },
    body: mate.device === null ? null : bodies[mate.device] ?? null,
  }];
}));
const mateOf = (providerId: string) => [...mates.values()].find((mate) => mate.body?.providerId === providerId);

// ── An in-memory World ──────────────────────────────────────────────────────
let clock = Date.parse("2026-11-14T06:00:00+09:00");
const now = () => new Date(clock).toISOString();
const messages: ChannelMessageRecord[] = [];
const observations = new Map<string, ChannelObservation>();
let summary: { summary: string; throughSequence: number } | null = null;
const summaries: string[] = [];
const proposals: string[] = [];
const queue: { kind: PendingWorkKind; payload: Record<string, unknown>; dedupeKey?: string }[] = [];

const repositories = {
  channel: {
    post: async (message: Record<string, unknown>) => {
      clock += 20_000;
      const record = {
        id: `m${messages.length + 1}`, sequence: messages.length + 1, senderMateId: null, addresseeMateIds: [], observationIds: [], mediaIds: [],
        wakeReason: "none", createdAt: now(), ...message,
      } as unknown as ChannelMessageRecord;
      messages.push(record);
      return record;
    },
    recent: async (_env: string, limit = 12) => messages.slice(-limit),
    since: async (_env: string, sequence: number, limit = 120) => messages.filter((line) => line.sequence > sequence).slice(0, limit),
    crew: async () => [...mates.values()],
    observation: async (_env: string, id: string) => observations.get(id) ?? null,
    routing: async (_env: string, providerId: string) => {
      const mate = mateOf(providerId);
      return mate?.body ? { providerAlias: mate.body.alias, mateId: mate.id, capabilities: mate.body.capabilities, triggerSettings: {} } : null;
    },
    direction: async () => ({ name: config.name, description: config.description, scenario: config.director.scenario,
      heartbeatMinutes: config.director.heartbeatMinutes ?? null, actsOnItsOwn: false, timeZone: config.timeZone ?? "UTC" }),
    sharedReadings: async () => [],
    stillKey: async () => null,
    summary: async () => summary,
    saveSummary: async (_env: string, next: { summary: string; throughSequence: number }) => {
      summary = next;
      summaries.push(next.summary);
      return true;
    },
    saveContinuity: async (_env: string, mateId: string, continuity: Record<string, unknown>) => {
      const mate = mates.get(mateId)!;
      mates.set(mateId, { ...mate, continuity, version: mate.version + 1 });
      return true;
    },
    holdConversation: async () => [...messages].reverse().find((line) => line.senderKind !== "director")?.id ?? null,
  },
  deviceActions: {
    propose: async (_env: string, mateId: string, action: string, requested: unknown, reason: string) => {
      proposals.push(`${mates.get(mateId)?.name} proposed ${action} ${JSON.stringify(requested)}: "${reason}"`);
      messages.push({ id: `m${messages.length + 1}`, sequence: messages.length + 1, senderKind: "card", senderMateId: null,
        senderLabel: "Approvals", addresseeMateIds: [], wakeReason: "none", observationIds: [], mediaIds: [], createdAt: now(),
        body: `(${mates.get(mateId)?.name} asks to ${action.replace("local.action.", "")}; it waits for a person.)` } as unknown as ChannelMessageRecord);
      return `action-${proposals.length}`;
    },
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
const model = new BedrockChannelModel({ region: process.env.AWS_REGION ?? "us-east-1", mateModelId: mateModel, directorModelId: directorModel });
const log: string[] = [];
const handlers = channelWorkHandlers({ runner, model, log: (line) => log.push(line), now: () => clock });
const as = (operation: string) => ({ operation } as unknown as VerifiedPrincipalContext);
let jobs = 0;

/** Runs queued work until only the wrap-up is left, then the wrap-up. */
async function settle(): Promise<void> {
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
}

// ── Seeded events ───────────────────────────────────────────────────────────
type Step = { title: string; at: string; run: () => Promise<void> };
const sense = (providerId: string, capability: string, summaryText: string) => async () => {
  const id = `obs-${observations.size + 1}`;
  const mate = mateOf(providerId)!;
  const observation: ChannelObservation = { id, providerId, providerAlias: mate.body!.alias, observationType: capability,
    fact: { capability, summary: summaryText }, at: now(), mediaIds: [] };
  observations.set(id, observation);
  mates.set(mate.id, { ...mate, body: { ...mate.body!, latest: [observation, ...mate.body!.latest].slice(0, 5) } });
  queue.push({ kind: "observation", payload: { observationId: id } });
};
const say = (text: string) => async () => {
  await postMemberMessage(repositories, { environmentId: ENV, userId: "owner", label: "Owner", text,
    mentionedMateIds: mentionedMates(text, [...mates.values()]) });
};
const heartbeat = async () => { queue.push({ kind: "heartbeat", payload: {} }); };

const steps: Step[] = [
  { title: "Deep Focus sees a large animal on the deck", at: "2026-11-14T06:12:00+09:00",
    run: sense("p-deck", "onvif.event-observation", "Motion by the east rail: a large four-legged animal, head down near the planter, for about 40 seconds, then gone toward the trees.") },
  { title: "The owner asks about it", at: "2026-11-14T08:30:00+09:00", run: say("What was that on the deck this morning?") },
  { title: "Moulder comes back from a run", at: "2026-11-14T10:05:00+09:00",
    run: sense("p-roomba", "local.telemetry.robot-state", "Back on the dock after a 45-second run of the sunroom. Bumped twice near the couch. Battery 92%. No errors.") },
  { title: "A quiet Heartbeat", at: "2026-11-14T13:00:00+09:00", run: heartbeat },
  { title: "The animal again, the next morning", at: "2026-11-15T06:20:00+09:00",
    run: sense("p-deck", "onvif.event-observation", "Motion by the east rail: a large four-legged animal at the planter again, about a minute, then toward the trees.") },
  { title: "The owner asks Scullery", at: "2026-11-15T08:00:00+09:00", run: say("Scullery, what do you make of all this?") },
];

const started = Date.now();
/** Where each step starts in the transcript; kept out of the Channel itself. */
const markers: { before: number; title: string }[] = [];
for (const step of steps) {
  clock = Math.max(clock, Date.parse(step.at));
  markers.push({ before: messages.length, title: step.title });
  await step.run();
  await settle();
  process.stdout.write(`${step.title}: done\n`);
}

// ── Report ──────────────────────────────────────────────────────────────────
const time = (at: string) => new Date(at).toLocaleString("en-GB", { timeZone: "Asia/Tokyo", weekday: "short", hour: "2-digit", minute: "2-digit" });
const report = [
  `# Scene test: ${mateModel}${directorModel === mateModel ? "" : ` (Director: ${directorModel})`}`,
  "",
  `World: ${config.name}. ${messages.length} lines, ${summaries.length} summaries, ${proposals.length} proposals, ${((Date.now() - started) / 1000).toFixed(0)} s.`,
  "",
  "## Channel",
  "",
  ...messages.flatMap((line, index) => [
    ...markers.filter((marker) => marker.before === index).map((marker) => `\n**▶ ${marker.title}**\n`),
    `- ${time(line.createdAt)} · **${line.senderLabel}**${line.senderKind === "director" ? " (direction)" : ""}: ${line.body}`,
  ]),
  ...markers.filter((marker) => marker.before >= messages.length).map((marker) => `\n**▶ ${marker.title}**\n`),
  "",
  "## Summaries, in order",
  "",
  ...summaries.flatMap((text, index) => [`### ${index + 1}`, "", text, ""]),
  "## Inner life at the end",
  "",
  ...[...mates.values()].flatMap((mate) => ["### " + mate.name, "", "```json", JSON.stringify({
    beliefs: mate.continuity.beliefs, goals: mate.continuity.goals, relationships: mate.continuity.relationships,
    memories: (mate.continuity.memories as { recollection?: { text: string }[] }[] | undefined)?.map((memory) => memory.recollection?.[0]?.text),
  }, null, 2), "```", ""]),
  "## Worker log",
  "",
  ...log.map((line) => `- ${line}`),
  "",
];
writeFileSync(out, report.join("\n"));
process.stdout.write(`Wrote ${out}\n`);
