#!/usr/bin/env node
// GoodVibes capture: save each request made to an agent, so a later sync can
// tell a changed requirement from drifted code.
//
// Runs as a Prompt Submit hook. It writes to .goodvibes/inbox.jsonl, which is
// local and ignored by git because it holds raw chat. It prints nothing and
// always exits 0, so it can never block or alter a prompt.
import { join } from "node:path";
import { appendJsonLine, detectAgent, gitState, parseJson, readStdin, repoRoot } from "./evidence-lib.mjs";

try {
  const source = process.argv[2] || detectAgent();
  const context = parseJson(await readStdin());
  // Kiro passes the prompt in USER_PROMPT; other hosts put it in the JSON on stdin.
  const prompt = process.env.USER_PROMPT ?? context.prompt ?? context.user_prompt ?? "";
  if (typeof prompt === "string" && prompt.trim()) {
    const root = repoRoot(typeof context.cwd === "string" ? context.cwd : process.cwd());
    appendJsonLine(join(root, ".goodvibes/inbox.jsonl"), {
      time: new Date().toISOString(),
      source,
      session: context.session_id ?? context.sessionId ?? null,
      ...gitState(root),
      prompt,
    });
  }
} catch {
  // Capture is best effort.
}
process.exit(0);
