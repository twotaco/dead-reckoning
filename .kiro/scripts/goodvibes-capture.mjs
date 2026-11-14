#!/usr/bin/env node
// GoodVibes capture: save each request made to an agent, one file per session,
// so a later sync can tell a changed requirement from drifted code.
//
//   node goodvibes-capture.mjs <source>                  Prompt Submit hook
//   node goodvibes-capture.mjs <source> --session-start  Session Start hook
//
// Requests go to .goodvibes/sessions/<source>-<session>.jsonl, which is local
// and ignored by git because it holds raw chat. On Prompt Submit it prints
// nothing. On Session Start it prints one line naming the session's file, so
// the agent knows which file is its own. It always exits 0.
import { join } from "node:path";
import { appendJsonLine, detectAgent, gitState, parseJson, readStdin, repoRoot } from "./evidence-lib.mjs";

export function sessionFile(source, session) {
  const safe = (text) => String(text).replace(/[^A-Za-z0-9_-]/gu, "_").slice(0, 80);
  return `.goodvibes/sessions/${safe(source)}-${safe(session || `unknown-${new Date().toISOString().slice(0, 10)}`)}.jsonl`;
}

try {
  const source = (process.argv[2] && !process.argv[2].startsWith("--") ? process.argv[2] : null) || detectAgent();
  const sessionStart = process.argv.includes("--session-start");
  const context = parseJson(await readStdin());
  const session = context.session_id ?? context.sessionId ?? null;
  const root = repoRoot(typeof context.cwd === "string" ? context.cwd : process.cwd());
  const file = sessionFile(source, session);

  if (sessionStart) {
    if (session) console.log(`GoodVibes: this session's requests are saved to ${file}. Run /good-vibes to sync them into the specs.`);
  } else {
    // Kiro passes the prompt in USER_PROMPT; other hosts put it in the JSON on stdin.
    const prompt = process.env.USER_PROMPT ?? context.prompt ?? context.user_prompt ?? "";
    if (typeof prompt === "string" && prompt.trim()) {
      appendJsonLine(join(root, file), { time: new Date().toISOString(), source, session, ...gitState(root), prompt });
    }
  }
} catch {
  // Capture is best effort.
}
process.exit(0);
