# Implementation Plan: Grounded Memory and Continuity

## Overview

Task 1 records the baseline before anything changes. Tasks 2 to 7 build on each other and ship together as one release, so no task builds a stand-in for a later one; each leaves the build and tests passing. Task 8 measures the result. Run `npm run build`, `npm run lint` and `npm test` after each task, with `POSTGRES_TEST_DATABASE_URL` set for tasks that touch the database.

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
  - Use `upgradeContinuity` wherever continuity is read; remove `MEMORIES_KEPT`; drop retired entries older than 30 days on save.
  - Unit tests for the upgrade of old memories and the 30-day drop.
  - Done 2026-11-17 by Claude: `memory.ts` also holds `continuityForSave`. The 200 active-Memory cap is task 7's.
  - _Requirements: 3.5, 8.2, 8.3_

- [x] 3. Memory_Decision with Accounts, Takes, and checked Sources
  - Extend `ReflectionInput` with the Exchange's line and Observation ids, speaker kinds, and the Mate's Body Observations; replace `memory` with `decision` in the reflection schema, instructions, and `validateReflection`.
  - Persist a Memory_Decision with its reason on every reflection, including when nothing is kept.
  - Add `checkSources`, `labelAccount`, and `mergeDecision`; use them in the wrap-up in place of `grownContinuity`'s memory handling.
  - Unit and property tests per the design; instructions checked for names.
  - Done 2026-11-17 by Claude: `checkSources`, `labelAccount` and `mergeDecision` are in `memory.ts`; `validateDecision` and the new reflection schema and instructions are in `channel.ts`; the wrap-up in `channel-work.ts` checks each Mate's Sources against the Exchange's own Observations and lines. Beliefs stay at the top of the reflection, each with optional Sources, and Beliefs that Consolidation formed are kept when a reflection omits them. The `held` memories shown to a reflection are the latest 12 active ones until task 4 replaces them with the Recall_Set. People are task 5's.
  - _Requirements: 1.1-1.8, 2.1-2.5, 8.1_

- [x] 4. Recall by relevance, Importance, and recency
  - Add `recall`; use it for the Mate turn's memories in place of the last 12, show Source kinds, add active Beliefs and Person_Records within their limits.
  - Add `belief`, `person`, and `fact` kinds to Turn Input Records.
  - Unit and property tests: deterministic, within budgets, retired never shown.
  - Done 2026-11-17 by Claude: `recall`, `withKinds` and the budgets are in `memory.ts`. `innerLife` now takes the turn, and the turn, the reflection's `held` memories and the Turn Input Record all use the same recall. Memory tags are names (devices, Mates, members), because that is what a model can write; the member ids come from `senderUserId`, which `ChannelMessageRecord` now carries. Memory and Belief texts on a turn read `[seen, concluded] …`. `fact` Turn Input Records come with task 6.
  - _Requirements: 2.6, 3.1-3.4, 3.6, 4.5_

- [x] 5. Remember members
  - Pass members' messages with `sender_user_id` into reflection; merge `people` into Person_Records only for members who spoke in the Exchange; connect a device sighting to a member only through a told_by_member Source.
  - Unit tests for each rule in Requirement 5.
  - Done 2026-11-17 by Claude: the reflection is given the members who spoke and their lines' ids, and returns `people`; `checkPeople` and the Person_Record merge are in `memory.ts`. An entry is kept only when that member spoke in the Exchange and it cites one of that member's own lines, so a person a device saw is never tied to a member without one. A Person_Record keeps its newest 12 entries.
  - _Requirements: 5.1-5.4_

- [x] 6. World_Facts
  - Migration `1762100000040_world_fact.sql` with row security and grants matching `app.world_summary`, and a real down migration; update `MIGRATIONS.md`.
  - Repository methods to list active, add, and retire; `model.establish` with instructions, schema, and validator; `checkFactSources`; call it in the wrap-up after `summarize`; give active World_Facts to every Mate turn after the summary.
  - Integration tests: row security across Worlds, the cap of 40, retire with reason, down migration.
  - Done 2026-11-17 by Claude: migration `1762100000040_world_fact.sql` (a trigger lets the only update be retiring a fact once), the `worldFacts`, `addWorldFact` and `retireWorldFact` repository methods, `model.establish` with its instructions, schema and validator, `checkFactSources` in `memory.ts`, the call in the wrap-up after the summary, and the facts on every Mate turn and Turn Input Record (kind `fact`). The cap of 40 is kept in `addWorldFact`, under a per-World lock. The establish step is skipped when the Exchange holds no reading and no member line, and a failure of it is logged without costing the Mates their reflections.
  - _Requirements: 6.1-6.6_

- [x] 7. Consolidation
  - Add the `consolidate` Channel work kind, deduplicated per Mate, queued from the wrap-up at 8 unconsolidated Memories and from the daily Heartbeat.
  - Keep each Mate at most 200 active Memories (`ACTIVE_MEMORIES_MAX`): past it, Consolidation runs before the next save.
  - Mission Control lists only active Memories.
  - `model.consolidate` with instructions, schema, and validator; `applyConsolidation`; versioned save with one retry.
  - Unit and property tests per the design; an integration test of a wrap-up and a consolidate job racing on the same Mate.
  - Done 2026-11-17 by Claude: `applyConsolidation`, `consolidationView` and `consolidationDue` are in `memory.ts`; `model.consolidate` with `CONSOLIDATE_SYSTEM`, its schema and `validateConsolidation` are in `channel.ts`; the `consolidate` job, its queueing from the wrap-up (8 unseen Memories) and from the Heartbeat (a Memory unseen for a day), and the cap check before a save are in `channel-work.ts`. The `consolidate` kind needed migration `1762100000041_consolidate_work.sql`, because `app.pending_work` limits its kinds. A Mate keeps at most 200 active Memories with one place free, so Consolidation retires the least important, then the oldest, past 199. Mission Control hides retired Memories and Beliefs.
  - _Requirements: 4.1-4.6, 8.3_

- [x] 7.1 Fixes from the first scene runs
  - Beliefs: the reflection is given its active beliefs by id and updates one in place; rewording or newer detail never adds a copy. Beliefs it does not list stay as they are. Consolidation merges duplicate beliefs (`mergeBeliefs`) instead of contradicting them, and a contradicted belief is quoted in the Memory of having been wrong, not spliced into the sentence.
  - Short ids (m1, b1, l1, r1, p1, f1) wherever the model names a record, mapped back to real ids in code (`short-ids.ts`), because the model garbled UUIDs.
  - The schema descriptions state the validators' real limits.
  - `CONSOLIDATE_SYSTEM` says memories that describe the same events or repeat the same complaint are merged even when worded differently.
  - Tests changed because this replaces what they checked: `Consolidation` literals gained `mergeBeliefs` in `memory.test.ts`, `channel.test.ts`, `channel-work.test.ts` and `consolidation.integration.test.ts`.
  - _Requirements: 1.7, 2.1, 4.2-4.4_

- [x] 8. Measure the result
  - After a day live, run `npm run channel:freshness` and read a sample of turn facts through the Animates MCP.
  - Run `return-visit` once on the same models.
  - Record both in `design.md` beside the Baseline.
  - _Requirements: 7.4, 7.5_
