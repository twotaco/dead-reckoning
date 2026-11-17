# Implementation Plan: Complete Channel Decisions and Investigation Openings

## Overview

Tasks 1 and 2 stand alone. Task 4 wires them through Channel work, task 5 ends cases and adds retries, task 7 adds the spend alarm, and task 8 measures the result. Each group ends with a checkpoint, and each group is built on its own branch from `main`, after the one before it is merged.

## Tasks

- [x] 1. Give the Channel case, challenge, and decision shapes
  - [x] 1.1 Add the pure helpers
    - Add `packages/application/src/case.ts` with `sameWords`, `matchesClosedCase`, `repeatsClaim` and `linksToCase`, exported from `packages/application/src/index.ts`. Add optional `observationIds` to `ChannelLine`.
    - _Requirements: 1.6, 1.9, 3.7_
  - [x] 1.2 Extend the Channel types and validators
    - In `packages/application/src/channel.ts`, add `case`, `endedCases` and `shown` to `MateTurnInput` and `DirectorInput`, `case`, `propose.addresses` and `pictureLabel` to `MateTurn`, and `case` to `DirectorChoice`, all optional and present in output only when used.
    - In `validateMateTurn` and `validateDirectorChoice`, keep an opening only with a question and given Grounds (and, for a matching Closed_Case, a Grounds id outside its records), a challenge only against another Mate's recent line with given Grounds and Settling_Evidence, a settle only with a later Observation or a later member message (recording which kind, as `evidenceKind`), a withdraw only by the challenger, a decision only with a reason and given ids, a close only with its outcome's required fields, and a proposal only when it addresses an open Challenge. Count each drop as one Validator_Rescue.
    - _Requirements: 1.2, 1.6, 1.7, 2.3, 2.4, 3.2, 3.5, 3.6, 3.9, 3.10, 4.2, 4.3, 5.1_
  - [x] 1.3 Write property tests
    - **Property 1: A case opening survives only with a question and Grounds the opener was given**
    - **Property 2: A closed question stays closed without new evidence**
    - **Property 3: A challenge names another Mate's line, cites given Grounds, and says what would settle it**
    - **Property 4: A challenge ends only by settling evidence (an Observation or a member message, with its kind recorded), withdrawal by its challenger, or the case ending**
    - **Property 5: A physical proposal in a case with an open challenge always addresses one**
    - **Property 6: A message is linked to a case only for a case action, an answer, or a cited record**
    - **Validates: Requirements 1.2, 1.6, 1.7, 1.9, 3.2, 3.4, 3.5, 3.6, 3.9, 3.10**
  - [x] 1.4 Update the instructions and output schemas
    - Add a paragraph each to `MATE_SYSTEM`, `DIRECTOR_NEXT_SYSTEM` and `DIRECTOR_HEARTBEAT_SYSTEM`, and the new optional fields to `MATE_TURN_SCHEMA` and `DIRECTOR_SCHEMA` with `additionalProperties: false`, using only objects, strings, arrays of strings and enums.
    - _Requirements: 1.1, 2.3, 3.2, 3.7, 3.9, 5.1_

- [x] 2. Let a case open from the Channel in the database
  - [x] 2.1 Add migration A
    - Add one new migration with the next free number at build time (the latest today is `1762100000044`). Never edit an existing migration. Make `app.investigation.initiating_observation_id` nullable, add the partial unique index `investigation_one_open_channel_case`, and add `app.set_case_outcome`, granted to `dead_reckoning_runtime` and revoked from `PUBLIC`.
    - Add no policy or grant change on the existing tables, and do not weaken or replace any row-level security policy.
    - Include a `-- Down Migration` section that drops the function, clears the links to NULL-observation cases, deletes their checkpoints and investigations, drops the index, and restores `NOT NULL`. Write the file with the file-editing tool, not a shell heredoc.
    - Update `packages/postgres/MIGRATIONS.md` in the same commit. Apply the migration only to the test database.
    - _Requirements: 1.3, 1.4, 5.5_
  - [x] 2.2 Extend the repositories and types
    - Make `initiatingObservationId` `string | null` in `CaseHistoryState` and `InvestigationCheckpointRecord`, accept `null` in `mapCaseHistory`, and add `outcome`, `outcomeReason` and `positions` to `CaseHistoryState`.
    - Add `openFromChannel`, `appendCaseEntry`, `setCaseOutcome`, `recordRetry`, `openChannelCase` and `closedChannelCases` to `InvestigationRepository`. Add `investigationId` to `NewChannelMessage` and `ChannelMessageRecord`.
    - Leave Channel_Cases out of `listPendingForGateway`.
    - _Requirements: 1.1, 1.3-1.5, 1.10, 3.3, 4.1, 5.2-5.5, 7.2-7.4_
  - [x] 2.3 Write property tests
    - **Property 8: Each Case_Outcome ends in its status and stays distinct**
    - **Property 10: A World never has two open Channel_Cases**
    - **Validates: Requirements 1.3, 5.2-5.6**
  - [x] 2.4 Write database integration tests
    - Cover the cases in the design's "Database integration tests" for migration A with `POSTGRES_TEST_DATABASE_URL` set, on a freshly recreated database and on the existing one. Ask the owner to drop and recreate the database; do not do it from the shell.
    - _Requirements: 1.3-1.10, 5.2-5.5, 7.2-7.4_

- [x] 3. Checkpoint: build, lint, and test
  - Run `npm run build`, `npm run lint` and `npm test` with `POSTGRES_TEST_DATABASE_URL` forwarded in the command line, and report the counts, including that the database tests ran.

- [x] 4. Wire cases through Channel work
  - [x] 4.1 Load and give the case
    - In `loadScene`, read the open Channel_Case, its entries, the Closed_Cases of the Closed_Window and the newest shown picture, and give `case`, `endedCases` and `shown` to `mate_turn`, `director_turn` and `heartbeat`. Compute the `repeated` note with `repeatsClaim`.
    - _Requirements: 1.5, 1.8, 2.2, 3.7, 5.9_
  - [x] 4.2 Open, challenge, settle, withdraw, decide, close and link
    - In `mate_turn`, link each saved message to the open case only when `linksToCase` says so, record `request.case`, then apply the case block and the proposal, each in its own transaction. Make `director` turns apply their block with the same function. Record a `response` entry when a turn answers another Mate's line, and pass `answers` from `director_turn` to `mate_turn`.
    - Post the Director's line when a case opens, and give a dropped reopening's opener the old case's outcome. When a refused opening, entry, or close happens, say why in the Channel through the Director.
    - _Requirements: 1.1-1.9, 3.1, 3.3-3.8, 4.1-4.4, 5.1, 5.10_
  - [x] 4.3 Share a shown picture and label its description
    - Read the newest shown picture with `channel.stillKey` and `StillReader.read` and give it to later Mate turns and the Director. Keep the label with the description. Add an `evidence_shown` entry to the open case.
    - _Requirements: 2.1, 2.2, 2.4, 2.5_
  - [x] 4.4 Write property test for image sharing
    - **Property 7: Image bytes reach only the capturer, then only what was shown**
    - **Validates: Requirements 2.1, 2.2**
  - [x] 4.5 Write Channel work tests
    - Cover the cases in the design's "Unit and example tests" for `channel-work.test.ts`. Do not change an existing test.
    - _Requirements: 1.1-1.11, 2.1-2.5, 3.1-3.10, 4.1-4.4_

- [x] 5. End cases honestly
  - [x] 5.1 End a case with one Memory_Decision per participant
    - Move the wrap-up's per-Mate reflection into `reflectMate` with no change to what the wrap-up does, and add `endChannelCase`: reflect once per participant for Concluded and Unresolved, validate and merge with the existing `validateDecision`, `checkSources` and `mergeDecision`, write `positions`, `memoryDecisions` and `stillUnknown` with `setCaseOutcome`, then advance to the end status. Record a failed reflection as keeping nothing, with the reason.
    - Do not edit `packages/application/src/memory.ts`.
    - _Requirements: 5.2-5.5, 5.7, 5.8_
  - [x] 5.2 Add the worker's failure hook
    - Add `onFailure` to `WorkerOptions` in `apps/api/src/worker.ts`, called once after a failed attempt and tolerant of its own failure. Pass the hook from `channelWorkHandlers` through `apps/api/src/server.ts`.
    - For `mate_turn`, `director_turn`, `wrap_up` and `heartbeat` jobs in a World with an open Channel_Case, write `recordRetry` on each failure, and end the case Incomplete with the failed step and reason, and no Memory_Decisions, when the job fails for good.
    - _Requirements: 5.4, 7.1-7.7_
  - [x] 5.3 Write property test and worker tests
    - **Property 9: A job that fails past the Retry_Bound ends the open case Incomplete, and no sooner**
    - Add tests that the hook runs once per failed attempt and that a throwing hook does not stop the worker. Do not change an existing worker test.
    - **Validates: Requirements 7.1, 7.2, 7.5, 7.6**
  - [x] 5.4 Settle cases on the Heartbeat
    - On each Heartbeat, end a case with no Case_Link for the Case_Idle_Limit Unresolved, and settle a `waiting_for_approval` case from its Action_Record. Give the Director the open case in its review.
    - Move a case with a proposal that needs approval to `waiting_for_approval` when the proposal is stored.
    - _Requirements: 5.6, 5.9, 6.1-6.4_

- [x] 6. Checkpoint: build, lint, and test
  - Run `npm run build`, `npm run lint` and `npm test` with `POSTGRES_TEST_DATABASE_URL` forwarded, and report the counts, including that the database tests ran.

- [x] 7. Add the daily spend alarm
  - [x] 7.1 Add migration B
    - Add one new migration with the next free number at build time: table `app.spend_alarm` with its unique key, forced row-level security, `SELECT` grant only, and the one administrator-only `SELECT` policy, and function `app.raise_spend_alarms()`. Never edit an existing migration. Include a `-- Down Migration` section that drops the function and the table. Update `packages/postgres/MIGRATIONS.md` in the same commit and apply it only to the test database.
    - _Requirements: 8.1, 8.2, 8.5_
  - [x] 7.2 Add the setting, the upkeep and the warning
    - Accept `dailySpendAlarmTokens` in `PUT /api/worlds/:environmentId/director` and `setDirector`, validated as in Requirement 8.6. Call `app.raise_spend_alarms()` from the worker's `idleTask` in `apps/api/src/server.ts`, in the existing upkeep list. Add `spendAlarm` to the world snapshot in `apps/api/src/user-worlds.ts`, and the setting field and the warning to `apps/mission-control/src/MakerPages.tsx`.
    - _Requirements: 8.1-8.6_
  - [x] 7.3 Write property test and tests
    - **Property 11: A spend alarm is raised at most once a day, only over the limit, and changes no work**
    - Add database tests for `raise_spend_alarms()` and tenant isolation of `spend_alarm`, and tests in `apps/api/src/user-worlds.test.ts` and a component test for the warning (shown to an administrator, hidden from others).
    - **Validates: Requirements 8.2-8.6**

- [x] 8. Measure it
  - [x] 8.1 Add migration C
    - Add one new migration with the next free number at build time that replaces `app.agent_read_events(bigint, integer)` with the same signature and body as migration 39 plus `caseId` and `caseNote` in the `channel_entry` detail. Never edit migration 39. Its Down section restores migration 39's body exactly. Update `packages/postgres/MIGRATIONS.md` in the same commit and apply it only to the test database.
    - Pass `caseId` and `caseNote` through `apps/api/src/mcp/read-tools.ts` and add them to `WorldEvent` in `apps/api/scripts/animates-mcp.ts`.
    - _Requirements: 9.5_
  - [x] 8.2 Add the scene and its checks
    - Add `apps/api/scripts/scenes/disagreement.json`, with seeded Observations only. Give the scene runner's in-memory World the case methods, and add the Code_Checks in `apps/api/scripts/scene-test.ts`: a case opens, the challenge is answered or stays open, the case ends, and every Case_Decision cites only ids the Mate was given. Add a fixture-shape test in the style of `apps/api/src/scene-fixtures.test.ts`.
    - Do NOT run `npm run scene:eval` or anything that calls Bedrock. The owner's side (Claude) runs the scene.
    - _Requirements: 9.1, 9.2, 9.6_
  - [x] 8.3 Add the live count
    - Add `apps/api/scripts/channel-cases.ts`, in the style of `channel-freshness.ts`, reporting cases opened, Concluded, Unresolved and Incomplete, the share of Mate-to-Mate replies inside a case that belong to a case that reached a Case_Decision, and claims repeated against an Open_Challenge. Add an npm script for it beside `channel:freshness`.
    - The owner's side runs it against the live World over a day and records the result in the Mates and the Channel epic page beside the 16 November baseline.
    - _Requirements: 9.3, 9.4_
  - [x] 8.4 Write database test and script test
    - Test that the MCP's events carry `caseId` and `caseNote`, and test the counting in `channel-cases.ts` on a fixed event list.
    - _Requirements: 9.3, 9.5_

- [x] 9. Record the replaced requirements
  - Done in the spec pull request: one row each for 3.13 (spending-alarm sentence), 5.9, 5.11, 5.12, 5.13, 5.14, 8.10, 18.10 and 18.11 in the frozen Dead Reckoning spec's "Replaced requirements" table, naming this story and the date. Make no other edit there.
  - _Requirements: 10.1-10.3_

- [x] 10. Final checkpoint: build, lint, and test
  - Run `npm run build`, `npm run lint` and `npm test` with `POSTGRES_TEST_DATABASE_URL` forwarded, and report the counts, including that the database tests ran. Do not run `npm run scene:eval` or anything else that calls Bedrock.

- [x] 11. Fix round 2: conclude only on a record, reopen on new evidence, say when nothing is new
  - [x] 11.1 Require a record for Concluded, add `bestGuess` for Unresolved, and say both in the Mate and Director instructions and the close schema.
    - _Requirements: 5.2, 5.3_
  - [x] 11.2 Tell Mates and the Director to reopen a Closed_Case when new evidence bears on it.
    - _Requirements: 1.12_
  - [x] 11.3 Add `nothingNewSince` and give a Mate `case.nothingNew` on its turn.
    - _Requirements: 3.11_
  - [x] 11.4 Add scene checks: no Concluded close before the settling frame, and the final answer mentions it. Write the tests.
    - _Requirements: 9.2_

## Notes

- Every task, including the test tasks, is required. The story ships with its tests.
- No existing test is expected to change. If one must, list it in the pull request with the requirement that replaces the behaviour it checks, and stop to ask if the behaviour should still hold. The tests nearest to this work are `packages/application/src/channel.test.ts`, `apps/api/src/channel-work.test.ts` (the shown-picture note test near line 317), `apps/api/src/worker.test.ts`, `apps/api/src/user-worlds.test.ts`, `apps/api/src/mcp/read-tools.test.ts` and `read-tools.integration.test.ts` (both match event detail with `toMatchObject`, which new keys do not break), `packages/postgres/src/investigation-checkpoint.test.ts`, `packages/postgres/src/migrations.test.ts`, `packages/environment-gateway/src/checkpoint-driver.test.ts` and `apps/api/src/gateway-restart.integration.test.ts`. The existing tenant-isolation and transaction-runner tests must pass unchanged.
- Task 5.1 moves existing wrap-up code. The existing wrap-up tests in `apps/api/src/channel-work.test.ts` and `channel-memory.test.ts` must pass unchanged.
- The owner decided on 2026-11-17 that Channel cases start at the decision step for good, and that case-end Memory_Decisions are built here and not deferred.
