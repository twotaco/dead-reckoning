// Shared helpers for the evidence scripts. No dependencies beyond Node.
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

export function git(args, cwd) {
  try {
    return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}

export function repoRoot(cwd = process.cwd()) {
  return git(["rev-parse", "--show-toplevel"], cwd) || cwd;
}

export function gitState(cwd) {
  return {
    commit: git(["rev-parse", "--short", "HEAD"], cwd) || null,
    branch: git(["rev-parse", "--abbrev-ref", "HEAD"], cwd) || null,
  };
}

// Best guess at which agent is running. EVIDENCE_AGENT always wins, so a
// person or a hook can state it outright.
export function detectAgent(env = process.env) {
  if (env.EVIDENCE_AGENT) return env.EVIDENCE_AGENT;
  const keys = Object.keys(env);
  if (keys.some((key) => key.startsWith("KIROCREW"))) return "kiro-crew";
  if (env.CLAUDECODE || keys.some((key) => key.startsWith("CLAUDE_CODE"))) return "claude-code";
  if (keys.some((key) => key.startsWith("KIRO"))) return "kiro";
  return "unknown";
}

export function appendJsonLine(file, record) {
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${JSON.stringify(record)}\n`);
}

export async function readStdin(limitMs = 300) {
  if (process.stdin.isTTY) return "";
  return new Promise((resolve) => {
    let data = "";
    const done = () => resolve(data);
    const timer = setTimeout(done, limitMs);
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => { data += chunk; });
    process.stdin.on("end", () => { clearTimeout(timer); done(); });
    process.stdin.on("error", () => { clearTimeout(timer); done(); });
  });
}

export function parseJson(text) {
  try {
    const value = JSON.parse(text);
    return value && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
}
