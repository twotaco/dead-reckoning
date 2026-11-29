# Implementation Plan: A World keeps its decisions

## Overview

Groups 1 to 4 build the whole story on one branch and end in one pull request. They need no deploy, no live World and no hardware. Every group ends with `npm run build`, `npm run lint` and `npm test`, with `POSTGRES_TEST_DATABASE_URL` forwarded on the command line from `~/dead-reckoning-test.env` (sourcing the file alone has not been enough in a worker's shell), and reports the count of tests that ran, with none skipped. A group's checks must pass before the next group starts.

Group 5 needs the owner and is the last.

Rules that hold for every group:

- The worker SHALL NOT call a real model. Every model call in tests uses a stub `ChannelModel`, as `apps/api/src/channel-work.test.ts` does.
- Before group 1, confirm the migration number: the next free number on `origin/main` and in every open story branch. It is 1762100000087 at the time of writing. Add one migration. Never edit an existing one. Update `packages/postgres/MIGRATIONS.md` in the same commit, and give the migration a `-- Down Migration` section.
- Never weaken or replace a row-level security policy, and add no new grant beyond what mirrors `app.world_fact`.
- Existing tests change only where this story replaces what they check. The pull request lists each changed test and the requirement that replaces it. A test of behaviour that should still hold must pass unchanged. If one fails, stop and ask.
- No test is optional.
- Before the pull request is opened, run `git fetch origin` and merge `origin/main`.
- Do not run `DROP DATABASE`. Name any throwaway database `dr_awki_…` and leave it for the owner to drop.

## Tasks

- [x] 1. The database
  - [x] 1.1 Read `app.world_fact` in migrations `1762100000040_world_fact.sql` and `1762100000069_world_fact_history.sql`, and `1762100000064_world_scoped_references.sql` for the style of a World-scoped reference. Confirm no migration between 069 and the latest changed `app.world_fact`.
  - [x] 1.2 Confirm the next free migration number on `origin/main` and every open story branch; it should be 1762100000087. Add migration `1762100000087_world_decisions.sql` following the design's order, with the `-- Down Migration` section. The Down section drops the trigger, the function, then the table (cascade removes the index, keys and constraint).
    - _Requirements: 2.3, 2.6, 5.1, 5.2_
  - [x] 1.3 Update `packages/postgres/MIGRATIONS.md` with one entry.
  - [x] 1.4 Write database integration tests in `packages/postgres/src/world-decision.integration.test.ts`, as in Design, Testing, Database section.
    - _Requirements: 2.3, 2.6, 5.2_
  - [x] 1.5 Add `world_decision` to the isolation manifest in `packages/postgres/src/world-isolation-manifest.ts`, mirroring the `world_fact` entry.
    - _Requirements: 5.2_
  - [x] 1.6 Run the checks on a database with every migration applied from nothing, with `POSTGRES_TEST_DATABASE_URL` forwarded, and report the counts and that the database tests ran.

- [x] 2. The repository and the given decisions
  - [x] 2.1 In `packages/postgres/src/channel-repository.ts`, add `WorldDecisionBefore`, `WorldDecision`, `NewWorldDecision`, and `worldDecisions`, `addWorldDecision`, `supersedWorldDecision`, `retireWorldDecision` to `ChannelRepository` and its Postgres class, mirroring the fact functions. `worldDecisions` reads the chain with one recursive query scoped to Organization and World, at most `DECISION_HISTORY_GIVEN_D` steps.
    - _Requirements: 2.1, 2.3, 4.2, 4.6, 4.7, 5.1_
  - [x] 2.2 In `packages/application/src/memory.ts`, add `DECISIONS_GIVEN_MAX = 8`, `OPEN_DECISIONS_GIVEN = 3`, `DECISION_HISTORY_GIVEN_D = 3`, `StoredDecision`, `checkDecisionSources`, and `givenDecisions`. `givenDecisions` skips `open` decisions once 3 have been selected.
    - _Requirements: 3.1, 3.2, 3.3, 4.1, 4.2, 4.5, 4.6_
  - [x] 2.3 Write the property tests for `givenDecisions` in `packages/application/src/world-decisions.property.test.ts`, as in Design, Testing.
    - **Validates: Requirements 4.1, 4.2, 4.5**
  - [x] 2.4 Write the database integration tests for `supersedWorldDecision` and the chain in `world-decision.integration.test.ts`.
    - _Requirements: 2.1, 2.3, 4.2, 5.1_
  - [x] 2.5 Add `worldDecisions`, `addWorldDecision`, `supersedWorldDecision`, `retireWorldDecision` and the chain to every in-memory stand-in of `ChannelRepository`, including the one in `apps/api/scripts/scene-test.ts`, and list each in the pull request.
  - [x] 2.6 Run checks and report.

- [x] 3. The instructions, the inputs and the worker
  - [x] 3.1 In `packages/application/src/channel.ts`, add `GivenDecision`, add `decisions: readonly GivenDecision[]` to `ThoughtInput` and `MateTurnInput`, and add the `decisions` clause to `HONESTY` with the design's text word for word. Change `.kiro/specs/mates-choose-when-to-speak/prompts.md` in the same commit.
    - _Requirements: 4.2, 4.3_
  - [x] 3.2 In `channel.ts`, add `DecideInput`, `DecisionAdd`, `Decided`, `validateDecided`, `decideSchema`, `shortDecide`, and `DECIDE_SYSTEM` with the design's text word for word.
    - _Requirements: 1.1 to 1.7, 2.5_
  - [x] 3.3 Add `decide(input: DecideInput): Promise<Decided>` to the `ChannelModel` interface and to the stub and real implementations. The real implementation calls `this.#call` on the Director's model with `DECIDE_SYSTEM` and `decideSchema`.
    - _Requirements: 1.7_
  - [x] 3.4 Write the property tests for `decideSchema` in `world-decisions.property.test.ts`.
    - **Validates: Requirements 1.5, 1.6, 2.5**
  - [x] 3.5 In `apps/api/src/channel-work.ts`, add `givenDecisions` to `loadScene`, add each given decision as `{ kind: "decision", status, text }` to `turnInputsJson`, and add the decide step after the facts step in the wrap-up. The decide step runs `model.decide`, calls `checkDecisionSources`, routes adds to `addWorldDecision` or `supersedWorldDecision`, routes withdraws to `retireWorldDecision`, logs a false return from `supersedWorldDecision`, and has its own `try`.
    - _Requirements: 2.1, 2.2, 2.4, 2.7, 3.1, 3.2, 4.1, 4.4_
  - [x] 3.6 Write the worker tests as in Design, Testing, Unit section, including the seeded run of a question raised and settled 15 times, the check that no Thought or turn input carries more than 8 decisions, and the check that no more than 3 of those have status `open`.
    - _Requirements: 2.1, 2.2, 2.4, 4.1, 4.2, 6.1, 6.2_
  - [x] 3.7 Run checks and report.

- [x] 4. Close the story in the docs
  - [x] 4.1 Set the story's line in `docs/epics/mates-and-the-channel.md` to link to `.kiro/specs/a-world-keeps-its-decisions/` and show status in progress.
  - [x] 4.2 Run `git fetch origin` and `git merge origin/main`, resolve any conflicts, and re-run the checks.
  - [x] 4.3 Before the pull request, list every table, column, function, file, setting, endpoint and command the change adds or relies on, each marked existing (with its file) or new (with the task that creates it). Put the list in the pull request description.
  - [x] 4.4 Open the pull request for groups 1 to 3. The pull request description ends with: Built with Kiro Crew, started from Epic Board · Story: A World keeps its decisions · <harness>, <model>. Checks for this group were skipped because only Markdown changed. If code changed, include the check results.

- [x] 5. Owner: measure it on the live World (needs the owner)
  - [x] 5.1 Run the Demo_Set scene evals three times and confirm all pass. Record the extra wrap-up model call in calls and cost per day for the live World before deploy.
    - _Requirements: 6.3, 6.4_
    - Run on 28 November 2026, after deploy rather than before: the story was deployed on 27 November before the evals ran. All 8 scenes passed 3 of 3, with no broken run and no action claimed to work after it failed. The first attempt broke every scene, because the scene runner lacked the Channel's clip read and the Body Search reads; both were added to `scene-test.ts`, and `ask-for-a-still` was run again 3 of 3. Before deploy the wrap-up made no decide call: 0 calls and $0 a day.
  - [x] 5.2 Before deploying, for a day of the cottage World, record the number of active decisions and open questions from the Animates MCP's turn facts.
    - _Requirements: 6.5_
    - Not taken before deploy. The World had no decisions then, because the store did not exist, so the count was 0 active, 0 open and 0 standing.
  - [x] 5.3 Deploy the story and apply the migration.
    - Migration 087 applied and the story deployed on 27 November 2026, 15:28 UTC.
  - [x] 5.4 After a day live, record the same measures and compare. Read the new decisions in the database: each active decision should be one of standing or open.
    - _Requirements: 6.5, 6.7_
    - Read from the database on 29 November 2026, about 44 hours after deploy, rather than through the MCP's turn facts. The World recorded 2 decisions, both standing, against 0 before. One is still active (the smoke detector beeps every two hours with no smoke). The other was retired when the search it planned ended (Moulder and Breezy found no bug by the window). That leaves 1 active, 0 open and 1 standing. No wrap-up logged a decisions failure.
  - [x] 5.5 Run the full scene evals after deploy and compare with the last run. Record the extra wrap-up model call in calls and cost per day after deploy.
    - _Requirements: 6.4, 6.6, 6.7_
    - All 19 scenes ran once on 28 November 2026 ($5.68): none broke, and none claimed an action worked after it failed. No earlier run of all 19 exists, so the comparison is with the Demo_Set three times on 25 November: judge scores within a few tenths, Gemini calls and cost per scene the same within noise. `usable` fell from 4.67 to 4.0 on `deer-visit` and `house-watch`. Three scenes outside the Demo_Set scored 3 for `usable` (`hears-the-owner`, `knocked-and-carried`, `member-shows-a-picture`): Mates stated details no input gave, and one question went unanswered. None is about decisions, and none had been run before.
    - The extra call after deploy, from production model usage matched to wrap-up times over the 13.5 hours after deploy: about 64 wrap-ups a day, each adding about 0.9 Director calls of about 2,100 input and 90 output tokens. That is about 57 calls and $0.12 a day on Gemini 3.8 Flash. It is an estimate: model usage is not tagged by step, and other work overlaps the wrap-ups.
