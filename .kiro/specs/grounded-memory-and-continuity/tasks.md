# Implementation Plan: Grounded Memory and Continuity

## Overview

Task 1 records the baseline before anything changes. Tasks 2 to 7 each leave the World working and can ship on their own. Task 8 measures the result. Run `npm run build`, `npm run lint` and `npm test` after each task, with `POSTGRES_TEST_DATABASE_URL` set for tasks that touch the database.

## Tasks

- [x] 1. Record the baseline
  - Add the freshness Code_Check and the `continuity`, `growth`, `relationships`, and `progress` Judge criteria to the Scene_Eval.
  - Write the `return-visit` Scene_Fixture.
  - Add `npm run channel:freshness` (`apps/api/scripts/channel-freshness.ts`) and record one live day's freshness per Mate.
  - Run `return-visit` once on the current code and record it, with the live freshness, in `design.md` under "Baseline". No three-run Scorecard; the design says why.
  - Done 2026-11-16 by Claude: the code in #44/#45, the Baseline in `design.md`.
  - _Requirements: 7.1-7.5_

- [x] 2. New memory shapes and the upgrade of existing memories
  - Add `packages/application/src/memory.ts` with `GroundedMemory`, `GroundedBelief`, `MemoryDecisionRecord`, `PersonRecord`, and `Source`, extending the domain types in `character-schemas.ts`, and `upgradeContinuity`.
  - Use `upgradeContinuity` wherever continuity is read; remove `MEMORIES_KEPT`; cap active Memories at 200 and drop retired entries older than 30 days on save.
  - Unit tests for the upgrade of old memories and the caps.
  - Done 2026-11-17 by Claude: `memory.ts` also holds `continuityForSave` (the caps); over 200 active, the least important and oldest are retired as `consolidated`, not deleted.
  - _Requirements: 3.5, 8.2, 8.3_

- [ ] 3. Memory_Decision with Accounts, Takes, and checked Sources
  - Extend `ReflectionInput` with the Exchange's line and Observation ids, speaker kinds, and the Mate's Body Observations; replace `memory` with `decision` in the reflection schema, instructions, and `validateReflection`.
  - Persist a Memory_Decision with its reason on every reflection, including when nothing is kept.
  - Add `checkSources`, `labelAccount`, and `mergeDecision`; use them in the wrap-up in place of `grownContinuity`'s memory handling.
  - Unit and property tests per the design; instructions checked for names.
  - _Requirements: 1.1-1.8, 2.1-2.5, 8.1_

- [ ] 4. Recall by relevance, Importance, and recency
  - Add `recall`; use it for the Mate turn's memories in place of the last 12, show Source kinds, add active Beliefs and Person_Records within their limits.
  - Add `belief`, `person`, and `fact` kinds to Turn Input Records.
  - Unit and property tests: deterministic, within budgets, retired never shown.
  - _Requirements: 2.6, 3.1-3.4, 3.6, 4.5_

- [ ] 5. Remember members
  - Pass members' messages with `sender_user_id` into reflection; merge `people` into Person_Records only for members who spoke in the Exchange; connect a device sighting to a member only through a told_by_member Source.
  - Unit tests for each rule in Requirement 5.
  - _Requirements: 5.1-5.4_

- [ ] 6. World_Facts
  - Migration `1762100000040_world_fact.sql` with row security and grants matching `app.world_summary`, and a real down migration; update `MIGRATIONS.md`.
  - Repository methods to list active, add, and retire; `model.establish` with instructions, schema, and validator; `checkFactSources`; call it in the wrap-up after `summarize`; give active World_Facts to every Mate turn after the summary.
  - Integration tests: row security across Worlds, the cap of 40, retire with reason, down migration.
  - _Requirements: 6.1-6.6_

- [ ] 7. Consolidation
  - Add the `consolidate` Channel work kind, deduplicated per Mate, queued from the wrap-up at 8 unconsolidated Memories and from the daily Heartbeat.
  - `model.consolidate` with instructions, schema, and validator; `applyConsolidation`; versioned save with one retry.
  - Unit and property tests per the design; an integration test of a wrap-up and a consolidate job racing on the same Mate.
  - _Requirements: 4.1-4.6, 8.3_

- [ ] 8. Measure the result
  - After a day live, run `npm run channel:freshness` and read a sample of turn facts through the Animates MCP.
  - Run `return-visit` once on the same models.
  - Record both in `design.md` beside the Baseline.
  - _Requirements: 7.4, 7.5_
