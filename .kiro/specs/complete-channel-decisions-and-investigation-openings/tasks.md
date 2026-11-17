# Implementation Plan: Complete Channel Decisions and Investigation Openings

## Overview

Tasks 1 and 2 stand alone. Task 3 wires them through Channel work, and task 4 adds retries and the Heartbeat's settling. Each group ends with a checkpoint, and each group is built on its own branch from `main`.

## Tasks

- [ ] 1. Give the Channel case, challenge, and decision shapes
  - [ ] 1.1 Extend the Channel types and validators
    - In `packages/application/src/channel.ts`, add `case` and `shown` to `MateTurnInput` and `DirectorInput`, `case`, `propose.addresses` and `pictureLabel` to `MateTurn`, and `case` to `DirectorChoice`, all optional and present in output only when used.
    - In `validateMateTurn` and `validateDirectorChoice`, keep an opening only with a question and given Grounds, a challenge only against another Mate's recent line with given Grounds, a decision only with a reason, and a proposal only when it addresses an open Challenge. Count each drop as one Validator_Rescue.
    - _Requirements: 1.2, 2.3, 2.4, 3.2, 3.5, 3.6, 4.2, 5.1, 5.2_
  - [ ]* 1.2 Write property tests
    - **Property 1: A case opening survives only with a question and Grounds the opener was given**
    - **Property 2: A challenge names another Mate's line and cites given Grounds**
    - **Property 3: A physical proposal in a case with an open challenge always addresses one**
    - **Validates: Requirements 1.2, 3.2, 3.5, 3.6, 5.1**
  - [ ] 1.3 Update the instructions and output schemas
    - Add a paragraph each to `MATE_SYSTEM`, `DIRECTOR_NEXT_SYSTEM` and `DIRECTOR_HEARTBEAT_SYSTEM`, and the new optional fields to `MATE_TURN_SCHEMA` and `DIRECTOR_SCHEMA` with `additionalProperties: false`, using only objects, strings, arrays of strings and enums.
    - _Requirements: 1.1, 2.3, 3.2, 3.5, 5.1, 5.2_

- [ ] 2. Let a case open from the Channel in the database
  - [ ] 2.1 Add the migration
    - Add one new migration with the next free number at build time (the latest today is `1762100000043`). Never edit an existing migration. Make `app.investigation.initiating_observation_id` nullable and add the partial unique index `investigation_one_open_channel_case`.
    - Add no policy or grant change, and do not weaken or replace any row-level security policy.
    - Include a `-- Down Migration` section that clears the links to NULL-observation cases, deletes their checkpoints and investigations, drops the index, and restores `NOT NULL`. Write the file with the file-editing tool, not a shell heredoc.
    - Update `packages/postgres/MIGRATIONS.md` in the same commit. Apply the migration only to the test database.
    - _Requirements: 1.3, 1.4_
  - [ ] 2.2 Extend the repositories and types
    - Make `initiatingObservationId` `string | null` in `CaseHistoryState` and `InvestigationCheckpointRecord`, and accept `null` in `mapCaseHistory`.
    - Add `openFromChannel`, `appendCaseEntry`, `recordRetry` and `openChannelCase` to `InvestigationRepository`. Add `investigationId` to `NewChannelMessage` and `ChannelMessageRecord`.
    - Leave Channel_Cases out of `listPendingForGateway`.
    - _Requirements: 1.1, 1.3-1.6, 3.3, 4.1, 7.2-7.4_
  - [ ]* 2.3 Write property test for one open case
    - **Property 6: A World never has two open Channel_Cases**
    - **Validates: Requirements 1.3**
  - [ ]* 2.4 Write database integration tests
    - Cover the cases in the design's "Database integration tests" with `POSTGRES_TEST_DATABASE_URL` set, on a freshly recreated database and on the existing one. Ask the owner to drop and recreate the database; do not do it from the shell.
    - _Requirements: 1.3-1.7, 7.2-7.4_

- [ ] 3. Checkpoint: build, lint, and test
  - Run `npm run build`, `npm run lint` and `npm test` with `POSTGRES_TEST_DATABASE_URL` forwarded in the command line, and report the counts, including that the database tests ran.

- [ ] 4. Wire cases through Channel work
  - [ ] 4.1 Load and give the case
    - In `loadScene`, read the open Channel_Case, its entries and the newest shown picture, and give `case` and `shown` to `mate_turn`, `director_turn` and `heartbeat`.
    - _Requirements: 1.5, 2.2, 5.5_
  - [ ] 4.2 Open, challenge, decide, close and link
    - In `mate_turn`, link each saved message to the open case, then apply the case block and the proposal, each in its own transaction. Make `director` turns apply their block with the same function. Record a `response` entry when a turn answers another Mate's line, and pass `answers` from `director_turn` to `mate_turn`.
    - When a refused opening, entry, or close happens, say why in the Channel through the Director.
    - _Requirements: 1.1-1.5, 3.1, 3.3, 3.4, 4.1-4.4, 5.1-5.3_
  - [ ] 4.3 Share a shown picture and label its description
    - Read the newest shown picture with `channel.stillKey` and `StillReader.read` and give it to later Mate turns and the Director. Keep the label with the description. Add an `evidence_shown` entry to the open case.
    - _Requirements: 2.1, 2.2, 2.4, 2.5_
  - [ ]* 4.4 Write property test for image sharing
    - **Property 4: Image bytes reach only the capturer, then only what was shown**
    - **Validates: Requirements 2.1, 2.2**
  - [ ]* 4.5 Write Channel work tests
    - Cover the cases in the design's "Unit and example tests" for `channel-work.test.ts`. Do not change an existing test.
    - _Requirements: 1.1-1.7, 2.1-2.5, 3.1-3.6, 4.1-4.4, 5.1-5.3_

- [ ] 5. End cases honestly
  - [ ] 5.1 Add the worker's failure hook
    - Add `onFailure` to `WorkerOptions` in `apps/api/src/worker.ts`, called once after a failed attempt and tolerant of its own failure. Pass the hook from `channelWorkHandlers` through `apps/api/src/server.ts`.
    - For `mate_turn`, `director_turn`, `wrap_up` and `heartbeat` jobs in a World with an open Channel_Case, write `recordRetry` on each failure and end the case Incomplete with the failed step and reason when the job fails for good.
    - _Requirements: 7.1-7.6_
  - [ ]* 5.2 Write property test and worker tests
    - **Property 5: A job that fails past the Retry_Bound ends the open case Incomplete, and no sooner**
    - Add tests that the hook runs once per failed attempt and that a throwing hook does not stop the worker. Do not change an existing worker test.
    - **Validates: Requirements 7.1, 7.2, 7.5, 7.6**
  - [ ] 5.3 Settle cases on the Heartbeat
    - On each Heartbeat, end a case with no linked message for the Case_Idle_Limit as Incomplete, and settle a `waiting_for_approval` case from its Action_Record. Give the Director the open case in its review.
    - Move a case with a proposal that needs approval to `waiting_for_approval` when the proposal is stored.
    - _Requirements: 5.4, 5.5, 6.1-6.4_

- [ ] 6. Record the replaced requirements
  - Add one row each for 5.9, 5.11, 5.12, 5.13, 5.14, 8.10, 18.10 and 18.11 to the frozen Dead Reckoning spec's "Replaced requirements" table, naming this story and the date. Make no other edit there.
  - _Requirements: 8.1-8.3_

- [ ] 7. Final checkpoint: build, lint, and test
  - Run `npm run build`, `npm run lint` and `npm test` with `POSTGRES_TEST_DATABASE_URL` forwarded, and report the counts, including that the database tests ran. Do not run `npm run scene:eval` or anything else that calls Bedrock.

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster first version.
- No existing test is expected to change. If one must, list it in the pull request with the requirement that replaces the behaviour it checks, and stop to ask if the behaviour should still hold. The tests nearest to this work are `packages/application/src/channel.test.ts`, `apps/api/src/channel-work.test.ts` (the shown-picture note test near line 317), `apps/api/src/worker.test.ts`, `packages/postgres/src/investigation-checkpoint.test.ts`, `packages/postgres/src/migrations.test.ts`, `packages/environment-gateway/src/checkpoint-driver.test.ts` and `apps/api/src/gateway-restart.integration.test.ts`. The existing tenant-isolation and transaction-runner tests must pass unchanged.
- The design leaves two questions for the owner: whether a case may skip `gathering` and `interpreting` for ever (Key Decision 1), and whether cases may complete before Grounded memory and continuity finalizes Memory Decisions per case (Key Decision 4).
