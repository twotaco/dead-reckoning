/**
 * Live count of Channel_Cases: reads a live World's Channel through the Animates MCP and counts the cases opened and
 * how they ended, how many Mate-to-Mate replies inside a case belong to a case that reached a decision, and the claims
 * repeated against an open challenge (Complete Channel decisions and investigation openings, Requirement 9.3). The
 * result goes in the Mates and the Channel epic page beside the 16 November 2026 baseline. Read-only; needs an Agent
 * Connection with read_channel.
 *
 *   npm run channel:cases -- [--hours 24] [--since ISO] [--until ISO] [--url URL] [--token-file PATH]
 *
 * The credential is read from --token-file (default ~/.animates-agent-token) and never printed.
 * The MCP address comes from --url, else ANIMATES_MCP_URL, else https://animates.world/mcp.
 */
import { commandArgs, connectAnimatesMcp } from "./animates-mcp.js";
import { countCases, describeCount } from "./channel-cases-count.js";

const args = commandArgs();
const until = args.has("until") ? Date.parse(args.get("until")!) : Date.now();
const since = args.has("since") ? Date.parse(args.get("since")!) : until - Number(args.get("hours") ?? 24) * 3_600_000;
if (Number.isNaN(since) || Number.isNaN(until)) throw new Error("--since and --until must be ISO times");

const mcp = await connectAnimatesMcp(args, "channel-cases");
process.stdout.write(`${describeCount(countCases(await mcp.events(), since, until), since, until)}\n`);
