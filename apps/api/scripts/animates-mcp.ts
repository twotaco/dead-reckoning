/**
 * A small client for a live World's Animates MCP, for the maker's scripts that read a World
 * (channel-freshness, channel-day-fixture). Read-only; needs an Agent Connection with read_channel.
 *
 * The credential is read from --token-file (default ~/.animates-agent-token) and never printed.
 * The MCP address comes from --url, else ANIMATES_MCP_URL, else https://animates.world/mcp.
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** One event from read_events_since, with the fields the scripts use. */
export type WorldEvent = Readonly<{
  type: string;
  seq: number;
  at: string;
  // channel_entry
  entryId?: string;
  text?: string;
  wakeReason?: string;
  speaker?: Readonly<{ kind: string; name: string; mateId: string | null }>;
  /** The Channel_Case the message is linked to, and its role in it ({ id, role, event?, outcome?, reason?, repeatsChallenge? }). */
  caseId?: string | null;
  caseNote?: Readonly<{ id?: string; role?: string; event?: string; outcome?: string; reason?: string; question?: string; repeatsChallenge?: string }> | null;
  // observation
  device?: string;
  observationType?: string;
  summary?: string;
  fact?: Readonly<Record<string, unknown>>;
}>;

/** One input a Mate was given on a turn, from read_turn_facts. */
export type TurnInput = Readonly<{ kind: string; text: string; label?: string }>;

export type AnimatesMcp = Readonly<{
  /** Every event the World has, oldest first. The cursor only moves forward, so callers keep the window they want. */
  events(): Promise<WorldEvent[]>;
  /** What a Mate was given on the turn that produced a Channel message. */
  turnInputs(entryId: string): Promise<TurnInput[]>;
}>;

/** Parses `--name value` pairs from the command line. */
export function commandArgs(): Map<string, string> {
  const args = new Map<string, string>();
  for (let index = 2; index < process.argv.length; index += 2) args.set(process.argv[index]!.replace(/^--/u, ""), process.argv[index + 1] ?? "");
  return args;
}

export async function connectAnimatesMcp(args: ReadonlyMap<string, string>, clientName: string): Promise<AnimatesMcp> {
  const url = args.get("url") ?? process.env.ANIMATES_MCP_URL ?? "https://animates.world/mcp";
  const token = readFileSync(args.get("token-file") ?? join(homedir(), ".animates-agent-token"), "utf8").trim();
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

  async function tool(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const result = await rpc("tools/call", { name, arguments: args });
    if (result.isError === true) throw new Error(`${name} was refused: does the connection hold read_channel?`);
    return result.structuredContent as Record<string, unknown>;
  }

  const hello = await rpc("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: clientName, version: "1" } });
  protocolVersion = String(hello.protocolVersion ?? "2025-11-25");

  return {
    async events() {
      const events: WorldEvent[] = [];
      let cursor: string | undefined;
      for (;;) {
        const page = await tool("read_events_since", { limit: 500, ...(cursor ? { cursor } : {}) }) as { events: WorldEvent[]; cursor: string; more: boolean };
        events.push(...page.events);
        if (!page.more) return events;
        cursor = page.cursor;
      }
    },
    async turnInputs(entryId) {
      const facts = await tool("read_turn_facts", { entryId }) as { inputs?: TurnInput[] };
      return facts.inputs ?? [];
    },
  };
}
