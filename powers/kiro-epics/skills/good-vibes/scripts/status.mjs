#!/usr/bin/env node
// List GoodVibes sessions and how many of their requests are not yet synced.
// Run from the project root: node <this skill>/scripts/status.mjs [text]
// With text, only sessions whose file name contains it are listed.
// A session's sync mark is <session file>.synced, holding the time of the
// last request synced from it.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const dir = ".goodvibes/sessions";
const filter = process.argv[2] ?? "";
if (!existsSync(dir)) {
  console.log("No GoodVibes sessions yet.");
  process.exit(0);
}

const rows = [];
for (const name of readdirSync(dir).filter((file) => file.endsWith(".jsonl") && file.includes(filter)).sort()) {
  const path = join(dir, name);
  const requests = readFileSync(path, "utf8").split("\n").filter(Boolean).flatMap((line) => {
    try { return [JSON.parse(line)]; } catch { return []; }
  });
  let synced = "";
  try { synced = readFileSync(`${path}.synced`, "utf8").trim(); } catch { /* never synced */ }
  const waiting = requests.filter((request) => !synced || request.time > synced);
  if (requests.length === 0) continue;
  rows.push({ path, requests, waiting, synced });
}

if (rows.length === 0) {
  console.log(filter ? `No GoodVibes session matches "${filter}".` : "No GoodVibes sessions yet.");
  process.exit(0);
}
for (const { path, requests, waiting, synced } of rows) {
  const first = requests[0];
  const last = requests.at(-1);
  const snippet = String(first.prompt ?? "").replace(/\s+/gu, " ").slice(0, 70);
  console.log(`${path}`);
  console.log(`  ${waiting.length} of ${requests.length} requests not synced; ${first.time.slice(0, 16)} to ${last.time.slice(0, 16)} UTC${synced ? `; last synced ${synced.slice(0, 16)}` : ""}`);
  console.log(`  starts: "${snippet}"`);
}
