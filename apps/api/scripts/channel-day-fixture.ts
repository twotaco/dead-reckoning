/**
 * Turns a stretch of a live World's day into a Scene_Fixture (Scene evals, Requirement 1.4), so a day that went
 * wrong live can be replayed in minutes on new code. Read-only; reads the World through the Animates MCP.
 *
 *   npx tsx apps/api/scripts/channel-day-fixture.ts --since ISO --until ISO --bodies-from SCENE.json --out FILE.json
 *                                                   [--merge-minutes 3] [--max-steps 20] [--url URL] [--token-file PATH]
 *
 * Steps are the stretch's device readings, member messages, and the Director's Heartbeat picks, in order; the
 * Mates' own lines are left out, since the replay makes them anew. Readings of the same kind from the same device
 * within --merge-minutes of the one before are folded into it. Each Mate starts with the memories it was given on
 * its first turn in the stretch, as they were stored then, so the replay starts from the same memory a live Mate had.
 * The fixture's comment records the stretch's live freshness per Mate, to compare the replay with.
 *
 * Pictures are not carried over: the MCP gives a reading's summary, not its image.
 */
import { readFileSync, writeFileSync } from "node:fs";

import { freshness } from "@dead-reckoning/application";

import { commandArgs, connectAnimatesMcp, type WorldEvent } from "./animates-mcp.js";

const args = commandArgs();
const since = Date.parse(args.get("since") ?? "");
const until = Date.parse(args.get("until") ?? "");
if (Number.isNaN(since) || Number.isNaN(until) || since >= until) throw new Error("--since and --until must be ISO times, since first");
const bodiesFrom = args.get("bodies-from");
const out = args.get("out");
if (bodiesFrom === undefined || out === undefined) throw new Error("--bodies-from and --out are required");
const mergeMs = Number(args.get("merge-minutes") ?? 3) * 60_000;
const maxSteps = Number(args.get("max-steps") ?? 20);

type Capability = { name: string; kind: string; summary: string; status: string; trigger?: unknown };
type Step = { title: string; at: string; say?: string; heartbeat?: boolean; sense?: { device: string; capability: string; summary?: string } };
const base = JSON.parse(readFileSync(bodiesFrom, "utf8")) as { world: unknown; kind: string; bodies: Record<string, Capability[]> };

const mcp = await connectAnimatesMcp(args, "channel-day-fixture");
const inStretch = (await mcp.events()).filter((event) => Date.parse(event.at) >= since && Date.parse(event.at) < until);

const clockOf = (at: string) => at.slice(11, 16);
const short = (text: string, length: number) => (text.length <= length ? text : `${text.slice(0, length - 1).trimEnd()}…`);

// ── Steps ────────────────────────────────────────────────────────────────────
const steps: Step[] = [];
const merged = new Map<Step, number>();
let lastSense: { step: Step; device: string; type: string; at: number } | null = null;
const bodies = structuredClone(base.bodies);
const added: string[] = [];
for (const event of inStretch) {
  if (event.type === "observation" && event.device !== undefined && event.observationType !== undefined) {
    const at = Date.parse(event.at);
    if (lastSense !== null && lastSense.device === event.device && lastSense.type === event.observationType && at - lastSense.at <= mergeMs) {
      merged.set(lastSense.step, (merged.get(lastSense.step) ?? 1) + 1);
      lastSense.at = at;
      continue;
    }
    const summary = event.summary ?? "";
    const step: Step = { title: `${clockOf(event.at)} ${event.device}: ${short(summary, 60)}`, at: event.at,
      sense: { device: event.device, capability: event.observationType, ...(summary ? { summary } : {}) } };
    steps.push(step);
    lastSense = { step, device: event.device, type: event.observationType, at };
    // A reading of a kind the body file does not list becomes a plain read, with no trigger of its own.
    const body = bodies[event.device] ?? (bodies[event.device] = []);
    if (!body.some((capability) => capability.name === event.observationType)) {
      body.push({ name: event.observationType, kind: "read", summary: short(summary || event.observationType, 80), status: "available" });
      added.push(`${event.device}: ${event.observationType}`);
    }
  } else if (event.type === "channel_entry" && event.speaker?.kind === "member") {
    steps.push({ title: `${clockOf(event.at)} ${event.speaker.name}: ${short(event.text ?? "", 60)}`, at: event.at, say: event.text ?? "" });
    lastSense = null;
  } else if (event.type === "channel_entry" && event.speaker?.kind === "director" && event.wakeReason === "heartbeat") {
    // One Heartbeat per Director pick, folding picks within --merge-minutes; the Director chooses again in the replay.
    const previous = steps.at(-1);
    if (previous?.heartbeat !== true || Date.parse(event.at) - Date.parse(previous.at) > mergeMs) {
      steps.push({ title: `${clockOf(event.at)} Heartbeat`, at: event.at, heartbeat: true });
    }
    lastSense = null;
  }
}
for (const [step, count] of merged) step.title += ` (×${count})`;
if (steps.length === 0) throw new Error("the stretch has no readings, member messages, or Heartbeats");
if (steps.length > maxSteps) {
  throw new Error(`the stretch makes ${steps.length} steps, over --max-steps ${maxSteps}: narrow it, raise --merge-minutes, or raise --max-steps`);
}

// ── Each Mate's memory at the start of the stretch ───────────────────────────
const mateLines = inStretch.filter((event): event is WorldEvent & { entryId: string } =>
  event.type === "channel_entry" && event.speaker?.kind === "mate" && event.entryId !== undefined);
const firstTurns = new Map<string, string>();
for (const line of mateLines) if (!firstTurns.has(line.speaker!.name)) firstTurns.set(line.speaker!.name, line.entryId);
const continuity: Record<string, { memories: string[] }> = {};
for (const [mate, entryId] of firstTurns) {
  const memories = (await mcp.turnInputs(entryId)).filter((input) => input.kind === "memory").map((input) => input.text);
  if (memories.length > 0) continuity[mate] = { memories };
}

// ── What the stretch looked like live, to compare the replay with ───────────
const live = freshness(mateLines.map((line) => ({ speaker: line.speaker!.name, text: line.text ?? "" })))
  .map((speaker) => `${speaker.speaker} ${(speaker.score * 100).toFixed(0)}% (${speaker.fresh} of ${speaker.lines})`).join(", ");

const fixture = {
  $comment: `A live stretch, ${new Date(since).toISOString()} to ${new Date(until).toISOString()}, made by channel-day-fixture.ts. `
    + `Live it had ${mateLines.length} Mate lines; freshness ${live || "none"}. Each Mate starts with the memories it was given on its first turn `
    + `in the stretch, as stored then. Pictures are not carried over.${added.length > 0 ? ` Readings added as plain reads: ${added.join("; ")}.` : ""}`,
  world: base.world,
  kind: base.kind,
  bodies,
  continuity,
  steps,
};
writeFileSync(out, `${JSON.stringify(fixture, null, 2)}\n`);
process.stdout.write(`${out}: ${steps.length} steps, ${Object.entries(continuity).map(([mate, held]) => `${mate} ${held.memories.length} memories`).join(", ") || "no memories"}; `
  + `live: ${mateLines.length} Mate lines, ${live || "none"}\n`);
if (added.length > 0) process.stdout.write(`Readings added as plain reads: ${added.join("; ")}\n`);
