#!/usr/bin/env node
// Record the end of each agent turn, for the Kiro usage log.
//
// Runs as a Stop hook. It writes to .goodvibes/turns.jsonl, which is local and
// ignored by git. `npm run kiro:usage` rolls it up into a document that can be
// committed. It prints nothing and always exits 0.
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
} catch {
  // Logging is best effort.
}
process.exit(0);

