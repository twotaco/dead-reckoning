#!/usr/bin/env node
// Copy the epic-layer skills from .kiro/skills/ into the kiro-epics power.
// .kiro/skills/ is the source of truth; the power folder is generated.
// Run it with `npm run power:build`. A test fails if the two drift apart.
import { cpSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { repoRoot } from "./evidence-lib.mjs";

export const POWER_DIR = "powers/kiro-epics";
export const POWER_SKILLS = ["epic-page", "story", "good-vibes"];

const root = repoRoot();
for (const skill of POWER_SKILLS) {
  const from = join(root, ".kiro/skills", skill);
  const to = join(root, POWER_DIR, "skills", skill);
  if (!existsSync(from)) throw new Error(`Missing skill: ${from}`);
  rmSync(to, { recursive: true, force: true });
  cpSync(from, to, { recursive: true });
}
console.log(`Copied ${POWER_SKILLS.join(", ")} into ${POWER_DIR}/skills.`);
