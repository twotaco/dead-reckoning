/**
 * Live freshness: reads a live World's Channel through the Animates MCP and
 * scores each Mate's freshness the same way the Scene_Eval does, so a real day
 * can be compared before and after a change (Grounded memory and continuity,
 * Requirement 7.5). Read-only; needs an Agent Connection with read_channel.
 *
 *   npm run channel:freshness -- [--hours 24] [--since ISO] [--until ISO] [--url URL] [--token-file PATH]
 *
 * The credential is read from --token-file (default ~/.animates-agent-token) and never printed.
 * The MCP address comes from --url, else ANIMATES_MCP_URL, else https://animates.world/mcp.
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { freshness } from "@dead-reckoning/application";

const args = new Map<string, string>();
for (let index = 2; index < process.argv.length; index += 2) args.set(process.argv[index]!.replace(/^--/u, ""), process.argv[index + 1] ?? "");
const url = args.get("url") ?? process.env.ANIMATES_MCP_URL ?? "https://animates.world/mcp";
const token = readFileSync(args.get("token-file") ?? join(homedir(), ".animates-agent-token"), "utf8").trim();
const until = args.has("until") ? Date.parse(args.get("until")!) : Date.now();
const since = args.has("since") ? Date.parse(args.get("since")!) : until - Number(args.get("hours") ?? 24) * 3_600_000;
if (Number.isNaN(since) || Number.isNaN(until)) throw new Error("--since and --until must be ISO times");

type Event = { type: string; at: string; text?: string; wakeReason?: string; speaker?: { kind: string; name: string } };
let protocolVersion = "";
let id = 0;

async function rpc(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream",
      ...(protocolVersion ? { "mcp-protocol-version": protocolVersion } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }),
  });
  const body = await response.text();
  // The reply is JSON or a server-sent event stream whose last data line is the JSON.
  const data = body.split("\n").filter((line) => line.startsWith("data: ")).at(-1)?.slice(6) ?? body;
  const parsed = JSON.parse(data) as { result?: Record<string, unknown>; error?: { message?: string } };
  if (parsed.result === undefined) throw new Error(`${method} failed (${response.status}): ${parsed.error?.message ?? "no result"}`);
  return parsed.result;
}

const hello = await rpc("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "channel-freshness", version: "1" } });
protocolVersion = String(hello.protocolVersion ?? "2025-11-25");

// The cursor only moves forward, so read from the start and keep the window.
const events: Event[] = [];
let cursor: string | undefined;
for (;;) {
  const result = await rpc("tools/call", { name: "read_events_since", arguments: { limit: 500, ...(cursor ? { cursor } : {}) } });
  if (result.isError === true) throw new Error("read_events_since was refused: does the connection hold read_channel?");
  const content = result.structuredContent as { events: Event[]; cursor: string; more: boolean };
  events.push(...content.events);
  if (!content.more) break;
  cursor = content.cursor;
}

const said = events.filter((event) => event.type === "channel_entry" && event.speaker?.kind === "mate"
  && Date.parse(event.at) >= since && Date.parse(event.at) < until);
const reasons = new Map<string, number>();
for (const event of said) reasons.set(event.wakeReason ?? "unknown", (reasons.get(event.wakeReason ?? "unknown") ?? 0) + 1);

process.stdout.write(`${new Date(since).toISOString()} to ${new Date(until).toISOString()}: ${said.length} Mate lines`
  + ` (woken by ${[...reasons].map(([reason, count]) => `${reason} ${count}`).join(", ") || "nothing"})\n`);
for (const speaker of freshness(said.map((event) => ({ speaker: event.speaker!.name, text: event.text ?? "" })))) {
  process.stdout.write(`\n${speaker.speaker}: ${(speaker.score * 100).toFixed(0)}% fresh (${speaker.fresh} of ${speaker.lines} lines)\n`);
  for (const phrase of speaker.repeatedPhrases) process.stdout.write(`  repeated "${phrase.phrase}" in ${phrase.lines} lines\n`);
}
