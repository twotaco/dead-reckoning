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
import { freshness } from "@dead-reckoning/application";

import { commandArgs, connectAnimatesMcp } from "./animates-mcp.js";

const args = commandArgs();
const until = args.has("until") ? Date.parse(args.get("until")!) : Date.now();
const since = args.has("since") ? Date.parse(args.get("since")!) : until - Number(args.get("hours") ?? 24) * 3_600_000;
if (Number.isNaN(since) || Number.isNaN(until)) throw new Error("--since and --until must be ISO times");

const mcp = await connectAnimatesMcp(args, "channel-freshness");
const said = (await mcp.events()).filter((event) => event.type === "channel_entry" && event.speaker?.kind === "mate"
  && Date.parse(event.at) >= since && Date.parse(event.at) < until);
const reasons = new Map<string, number>();
for (const event of said) reasons.set(event.wakeReason ?? "unknown", (reasons.get(event.wakeReason ?? "unknown") ?? 0) + 1);

process.stdout.write(`${new Date(since).toISOString()} to ${new Date(until).toISOString()}: ${said.length} Mate lines`
  + ` (woken by ${[...reasons].map(([reason, count]) => `${reason} ${count}`).join(", ") || "nothing"})\n`);
for (const speaker of freshness(said.map((event) => ({ speaker: event.speaker!.name, text: event.text ?? "" })))) {
  process.stdout.write(`\n${speaker.speaker}: ${(speaker.score * 100).toFixed(0)}% fresh (${speaker.fresh} of ${speaker.lines} lines)\n`);
  for (const phrase of speaker.repeatedPhrases) process.stdout.write(`  repeated "${phrase.phrase}" in ${phrase.lines} lines\n`);
}
