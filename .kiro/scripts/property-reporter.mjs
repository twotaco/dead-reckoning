// Vitest reporter that records what the property-based tests catch.
//
// When a fast-check property fails, it appends one line to
// docs/kiroween-2026/evidence/property-catches.jsonl with the property, the
// shrunk counterexample, the seed, the commit and the agent that ran the
// tests. It never changes a test result and never fails a run.
import { existsSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { appendJsonLine, detectAgent, gitState, repoRoot } from "./evidence-lib.mjs";

const LOG = "docs/kiroween-2026/evidence/property-catches.jsonl";
const MAX_COUNTEREXAMPLE = 2000;

// fast-check failure text looks like:
//   Property failed after 3 tests
//   { seed: -1819918769, path: "2:1:0", endOnFailure: true }
//   Counterexample: [7]
//   Shrunk 2 time(s)
export function parseFastCheckFailure(message) {
  if (typeof message !== "string" || !/Property failed (after|by)/.test(message)) return null;
  const runs = message.match(/Property failed after (\d+) tests?/);
  const seed = message.match(/seed:\s*(-?\d+)/);
  const path = message.match(/path:\s*"([^"]*)"/);
  const shrunk = message.match(/Shrunk (\d+) time/);
  const counter = message.match(/Counterexample:\s*([\s\S]*?)\n(?:Shrunk|Got|Hint|Stack|\s*at )/);
  let counterexample = counter ? counter[1].trim() : null;
  if (counterexample && counterexample.length > MAX_COUNTEREXAMPLE) {
    counterexample = `${counterexample.slice(0, MAX_COUNTEREXAMPLE)}… (truncated)`;
  }
  const cause = message.match(/\n(?:Got error|Got|Error):?\s*([^\n]+)/);
  return {
    failedAfterRuns: runs ? Number(runs[1]) : null,
    seed: seed ? Number(seed[1]) : null,
    path: path ? path[1] : null,
    shrinks: shrunk ? Number(shrunk[1]) : null,
    counterexample,
    cause: cause ? cause[1].trim().slice(0, 300) : null,
  };
}

// Property tests carry a comment such as
//   // Feature: dead-reckoning, Property 6: Physical authorization ...
// Find the one that belongs to the failing test.
export function findPropertyTag(source, testName, line) {
  const lines = source.split("\n");
  let start = typeof line === "number" ? line - 1 : -1;
  if (start < 0 && testName) {
    start = lines.findIndex((text) => text.includes(testName));
  }
  if (start < 0) return null;
  for (let index = start; index < Math.min(lines.length, start + 8); index += 1) {
    const tag = lines[index].match(/Feature:\s*([^,]+),\s*Property\s+(\d+):\s*(.+?)\s*$/);
    if (tag) return { feature: tag[1].trim(), property: Number(tag[2]), title: tag[3].trim() };
  }
  return null;
}

export default class PropertyEvidenceReporter {
  onInit(vitest) {
    this.root = repoRoot(vitest?.config?.root ?? process.cwd());
  }

  onTestCaseResult(testCase) {
    try {
      const result = testCase.result();
      if (result.state !== "failed") return;
      const root = this.root ?? repoRoot();
      for (const error of result.errors ?? []) {
        const failure = parseFastCheckFailure(error?.message);
        if (!failure) continue;
        const moduleId = testCase.module?.moduleId ?? "";
        let tag = null;
        if (moduleId && existsSync(moduleId)) {
          tag = findPropertyTag(readFileSync(moduleId, "utf8"), testCase.name, testCase.location?.line);
        }
        appendJsonLine(join(root, LOG), {
          time: new Date().toISOString(),
          agent: detectAgent(),
          ...gitState(root),
          file: moduleId ? relative(root, moduleId) : null,
          test: testCase.fullName,
          feature: tag?.feature ?? null,
          property: tag?.property ?? null,
          propertyTitle: tag?.title ?? null,
          ...failure,
          cause: failure.cause ?? (typeof error?.cause?.message === "string" ? error.cause.message.slice(0, 300) : null),
        });
      }
    } catch {
      // Evidence logging must never break a test run.
    }
  }
}
