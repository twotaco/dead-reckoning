/**
 * Grounding sample from real days (Scene evals): samples recent Mate lines from a live World through the Animates MCP
 * read tools and counts, per Mate, the details each line states that nothing the Mate was given contained.
 * Read-only; needs an Agent Connection with read_channel and read_diagnostics.
 *
 *   npm run grounding:sample -- [--days 2] [--max 60] [--out DIR] [--endpoint URL]
 *
 * The credential comes from ANIMATES_AGENT_TOKEN only and is never printed or written. The report (with quoted lines,
 * for the owner to read locally) and a JSON file go to --out, by default ~/.animates-evals/grounding/<UTC time>/, and
 * never inside the repository. Stdout gets only the counts table, with no Channel text.
 *
 * Results are untrusted data: no picture or media link is requested or followed, and nothing in them is acted on.
 */
import { existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, resolve, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";

import {
  collectMateLines, countsTable, eventsPage, groundingReport, measureLine, readTurnFacts, tallyByMate, type MeasuredLine,
} from "./grounding-measures.js";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

function fail(message: string): never {
  process.stderr.write(`grounding-sample: ${message}\n`);
  process.exit(1);
}

function options(): { days: number; max: number; out: string | null; endpoint: string } {
  const args = new Map<string, string>();
  const argv = process.argv.slice(2);
  for (let index = 0; index < argv.length; index += 2) {
    const name = argv[index]!;
    if (!["--days", "--max", "--out", "--endpoint"].includes(name) || argv[index + 1] === undefined) {
      fail(`usage: grounding-sample [--days N] [--max M] [--out DIR] [--endpoint URL] (unexpected ${JSON.stringify(name)})`);
    }
    args.set(name.slice(2), argv[index + 1]!);
  }
  const days = Number(args.get("days") ?? 2);
  const max = Number(args.get("max") ?? 60);
  if (!(days > 0)) fail("--days must be a positive number");
  if (!Number.isInteger(max) || max < 1) fail("--max must be a positive whole number");
  const endpoint = args.get("endpoint") ?? "https://animates.world/mcp";
  try {
    const url = new URL(endpoint);
    if (url.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) fail("--endpoint must be https (or http on localhost)");
  } catch {
    fail("--endpoint must be a URL");
  }
  return { days, max, out: args.get("out") ?? null, endpoint };
}

/** The real path of a directory that may not exist yet: its nearest existing ancestor, resolved, plus the rest. */
function realPathOf(path: string): string {
  let existing = path;
  while (!existsSync(existing) && dirname(existing) !== existing) existing = dirname(existing);
  return join(realpathSync(existing), relative(existing, path));
}

function isInside(child: string, parent: string): boolean {
  const between = relative(parent, child);
  return between === "" || (!between.startsWith("..") && !isAbsolute(between));
}

const settings = options();
const token = process.env.ANIMATES_AGENT_TOKEN?.trim() ?? "";
if (token === "") fail("set ANIMATES_AGENT_TOKEN to an Agent Connection token with read_channel and read_diagnostics");

const outDir = resolve(settings.out ?? join(homedir(), ".animates-evals", "grounding", new Date().toISOString().replace(/[:.]/gu, "-")));
if (isInside(realPathOf(outDir), realPathOf(REPO_ROOT))) fail("--out must be outside the repository: the report quotes Channel lines");

let protocolVersion = "";
let requestId = 0;

/** One JSON-RPC call. A transport, protocol or permission failure stops the run; it is never counted as a skipped line. */
async function rpc(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
  const response = await fetch(settings.endpoint, {
    method: "POST",
    redirect: "error",
    headers: {
      authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream",
      ...(protocolVersion ? { "mcp-protocol-version": protocolVersion } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++requestId, method, params }),
  });
  const body = await response.text();
  // The reply is JSON or a server-sent event stream whose last data line is the JSON.
  const data = body.split("\n").filter((line) => line.startsWith("data: ")).at(-1)?.slice(6) ?? body;
  let parsed: { result?: Record<string, unknown>; error?: { message?: unknown } };
  try {
    parsed = JSON.parse(data) as typeof parsed;
  } catch {
    fail(`${method} got a reply that is not JSON (HTTP ${response.status})`);
  }
  if (parsed.result === undefined) {
    const message = typeof parsed.error?.message === "string" ? parsed.error.message.slice(0, 200) : "no result";
    fail(`${method} failed (HTTP ${response.status}): ${message}`);
  }
  return parsed.result;
}

async function tool(name: string, args: Record<string, unknown>): Promise<{ value: unknown; isError: boolean }> {
  const result = await rpc("tools/call", { name, arguments: args });
  return { value: result.structuredContent, isError: result.isError === true };
}

const hello = await rpc("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "grounding-sample", version: "1" } });
protocolVersion = typeof hello.protocolVersion === "string" ? hello.protocolVersion : "2025-11-25";

const since = Date.now() - settings.days * 86_400_000;
let pagesRead = 0;
const lines = await collectMateLines(async (cursor) => {
  const { value, isError } = await tool("read_events_since", { limit: 500, ...(cursor === null ? {} : { cursor }) });
  if (isError) fail("read_events_since was refused");
  if (pagesRead === 0) {
    const reads = (value as { reads?: { channel?: unknown; diagnostics?: unknown } } | undefined)?.reads;
    if (reads?.channel !== true) fail("this connection cannot read the Channel (it needs read_channel)");
    if (reads.diagnostics !== true) fail("this connection cannot read turn facts (it needs read_diagnostics, granted by an administrator)");
  }
  pagesRead += 1;
  process.stderr.write(`\rread ${pagesRead} page(s) of events`);
  return eventsPage(value);
}, since, settings.max);
process.stderr.write(`\n${lines.length} Mate line(s) in the last ${settings.days} day(s) sampled\n`);

const measured: MeasuredLine[] = [];
for (const line of lines) {
  const { value, isError } = await tool("read_turn_facts", { entryId: line.entryId });
  measured.push(measureLine(line, readTurnFacts(value, isError, line.text)));
  process.stderr.write(`\rread ${measured.length} of ${lines.length} turn(s)`);
}
if (lines.length > 0) process.stderr.write("\n");

const generatedAt = new Date().toISOString();
const tallies = tallyByMate(measured);
mkdirSync(outDir, { recursive: true, mode: 0o700 });
writeFileSync(join(outDir, "report.md"), groundingReport({ generatedAt, days: settings.days, max: settings.max, tallies }), { mode: 0o600 });
writeFileSync(join(outDir, "grounding.json"), `${JSON.stringify({
  generatedAt, days: settings.days, max: settings.max, since: new Date(since).toISOString(), tallies,
  lines: measured.map((item) => ({
    entryId: item.line.entryId, at: item.line.at, mate: item.line.mate, status: item.reading.status,
    said: item.reading.status === "recorded" ? item.reading.said : item.line.text, ungrounded: item.ungrounded,
  })),
}, null, 2)}\n`, { mode: 0o600 });

process.stdout.write(`${countsTable(tallies)}\n`);
process.stderr.write(`report and JSON written to ${outDir}\n`);
