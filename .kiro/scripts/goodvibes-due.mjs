#!/usr/bin/env node
// GoodVibes: decide when to offer a spec sync, and offer it.
//
// It counts the captured requests in .goodvibes/inbox.jsonl newer than
// .goodvibes/synced-through. Once that passes 10, 20, 30 and so on, it offers a
// sync once; .goodvibes/offered-at remembers the count it last offered at.
// Usually it prints nothing. It never fails a turn and always exits 0.
//
//   kiro-confirm  Kiro Stop hook confirmCommand: {"skip":true}, or the question.
//   kiro-run      Kiro Stop hook command, run when the user says yes.
//   claude-stop   Claude Code Stop hook: asks Claude to propose the updates.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseJson, readStdin, repoRoot } from "./evidence-lib.mjs";

const STEP = 10;
const SKILL = ".kiro/skills/good-vibes/SKILL.md";

function readText(file) {
  try { return readFileSync(file, "utf8").trim(); } catch { return ""; }
}

export function pendingCount(root) {
  const inbox = join(root, ".goodvibes/inbox.jsonl");
  if (!existsSync(inbox)) return 0;
  const syncedThrough = readText(join(root, ".goodvibes/synced-through"));
  return readFileSync(inbox, "utf8").split("\n").filter(Boolean).filter((line) => {
    try { return !syncedThrough || JSON.parse(line).time > syncedThrough; } catch { return false; }
  }).length;
}

// True when a sync should be offered now; records the offer.
export function dueNow(root) {
  const pending = pendingCount(root);
  const markerFile = join(root, ".goodvibes/offered-at");
  const offeredAt = Number(readText(markerFile) || 0);
  if (pending < offeredAt) {
    writeFileSync(markerFile, String(pending));
    return { due: false, pending };
  }
  if (pending >= STEP && Math.floor(pending / STEP) > Math.floor(offeredAt / STEP)) {
    writeFileSync(markerFile, String(pending));
    return { due: true, pending };
  }
  return { due: false, pending };
}

const mode = process.argv[2];
try {
  const context = parseJson(await readStdin());
  const root = repoRoot(typeof context.cwd === "string" ? context.cwd : process.cwd());

  if (mode === "kiro-confirm") {
    const { due, pending } = dueNow(root);
    console.log(JSON.stringify(due
      ? {
          question: `GoodVibes: ${pending} requests since the specs were last brought up to date. Review the spec changes they imply now?`,
          options: [
            { id: "sync", label: "Yes, propose spec updates", run: true },
            { id: "later", label: "Not now", run: false },
          ],
        }
      : { skip: true }));
  } else if (mode === "kiro-run") {
    console.log(`The user asked to bring the specs up to date. Follow the good-vibes skill (${SKILL}) now: gather the waiting requests and propose spec updates for their approval.`);
  } else if (mode === "claude-stop") {
    // Never block a stop that this hook already caused.
    if (context.stop_hook_active !== true) {
      const { due, pending } = dueNow(root);
      if (due) {
        console.log(JSON.stringify({
          decision: "block",
          reason: `GoodVibes: ${pending} requests since the specs were last brought up to date. Follow ${SKILL}: propose the spec updates they imply and wait for the user's approval. If the user is in the middle of other work, ask whether to do it now instead.`,
        }));
      }
    }
  }
} catch {
  if (mode === "kiro-confirm") console.log(JSON.stringify({ skip: true }));
}
process.exit(0);
