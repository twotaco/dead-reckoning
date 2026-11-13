#!/usr/bin/env node
// Record the end of each agent turn, for the Kiro usage log.
//
// Runs as a Stop hook. It writes to .goodvibes/turns.jsonl, which is local and
// ignored by git. `npm run kiro:usage` rolls it up into a document that can be
// committed. It prints nothing and always exits 0.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appendJsonLine, detectAgent, git, gitState, parseJson, readStdin, repoRoot } from "./evidence-lib.mjs";

try {
  const source = process.argv[2] || detectAgent();
  const context = parseJson(await readStdin());
  const root = repoRoot(typeof context.cwd === "string" ? context.cwd : process.cwd());
  const changed = git(["status", "--porcelain"], root).split("\n").filter(Boolean).map((line) => line.slice(3));
  const specs = [...new Set(changed.map((path) => path.match(/^\.kiro\/specs\/([^/]+)\//)?.[1]).filter(Boolean))];
  const epics = changed.filter((path) => /^docs\/epics\/.+\.md$/.test(path));
  appendJsonLine(join(root, ".goodvibes/turns.jsonl"), {
    time: new Date().toISOString(),
    source,
    session: context.session_id ?? context.sessionId ?? null,
    ...gitState(root),
    changedFiles: changed.length,
    specsTouched: specs,
    epicsTouched: epics,
    // Field names only, so we can learn what the host provides without storing chat.
    contextKeys: Object.keys(context).sort(),
  });
  nudgeIfDue(root);
} catch {
  // Logging is best effort.
}
process.exit(0);

// GoodVibes nudge: once the requests waiting for a sync pass 10, 20, 30 and so
// on, say so once. The line goes into the agent's context; otherwise silent.
function nudgeIfDue(root) {
  const inbox = join(root, ".goodvibes/inbox.jsonl");
  if (!existsSync(inbox)) return;
  const syncedThrough = readText(join(root, ".goodvibes/synced-through"));
  const pending = readFileSync(inbox, "utf8").split("\n").filter(Boolean).filter((line) => {
    try { return !syncedThrough || JSON.parse(line).time > syncedThrough; } catch { return false; }
  }).length;
  const markerFile = join(root, ".goodvibes/nudged-at");
  const nudgedAt = Number(readText(markerFile) || 0);
  if (Math.floor(pending / 10) > Math.floor(nudgedAt / 10) || pending < nudgedAt) {
    writeFileSync(markerFile, String(pending));
    if (pending >= 10) {
      console.log(`GoodVibes: ${pending} requests since the last spec sync. At a natural pause, offer the user /good-vibes to bring the specs up to date.`);
    }
  }
}

function readText(file) {
  try { return readFileSync(file, "utf8").trim(); } catch { return ""; }
}
