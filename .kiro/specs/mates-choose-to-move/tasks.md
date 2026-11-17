# Implementation Plan: Mates Choose to Move

## Overview

Tasks 1 to 4 do not depend on the Safe Return Home and Bounded Movement changes listed in the requirements introduction. Task 5.0 builds those changes in this story (owner decision, 2026-11-17; Requirement 9), and the rest of task 5 builds on them.

## Tasks

- [x] 1. Give the Channel movement awareness and grounded proposals
  - [x] 1.1 Extend the Channel types and validators
    - Add `facing` to `Ability`, the `movement` block to `MateTurnInput.mate`, and `sequence`, `grounds`, `intendedResult` and `endLoop` to `MateTurn.propose` in `packages/application/src/channel.ts`.
    - In `validateMateTurn`, keep a movement proposal only with given grounds and an intended result, never edit `sequence`, keep `endLoop` only with an open loop, and count each drop as one Validator_Rescue.
    - _Requirements: 1.1-1.5, 2.1-2.5_
  - [x]* 1.2 Write property test for grounded proposals
    - **Property 1: A move proposal survives only with grounds the Mate was given**
    - **Validates: Requirements 2.1, 2.2, 2.3, 2.5**
  - [x] 1.3 Add the Director's move and look asks
    - Add `ask` to `DirectorChoice`. In `validateDirectorChoice`, keep it only for a capable Mate with given grounds and a question, and count each drop as one Validator_Rescue.
    - _Requirements: 3.1-3.3, 3.5_
  - [x]* 1.4 Write property test for Director asks
    - **Property 2: A Director ask survives only for a capable Mate with grounds and a question**
    - **Validates: Requirements 3.1, 3.2, 3.3, 3.5**
  - [x] 1.5 Update the instructions and output schemas
    - Add the Moving_Mate paragraph and the Director sentence to `BedrockChannelModel`'s instructions. Add the new optional fields to both output schemas with `additionalProperties: false`.
    - _Requirements: 2.3, 2.4, 3.2, 3.4, 4.5_

- [x] 2. Link sequences into loops in the database
  - [x] 2.1 Add the migration
    - Add the `movement_loop` table, the action columns, the one-open-loop partial unique index, and the World's `move_budget` setting with its range check.
    - _Requirements: 5.1, 5.3, 7.1_
  - [x] 2.2 Extend `app.propose_device_action` and the repository
    - Start or continue the Body's loop, refuse at the budget, and approve by Loop_Request, Live World, or per sequence.
    - Add `stopLoop` and `endLoop` to `DeviceActionRepository`.
    - _Requirements: 5.2, 5.3, 5.8, 6.1-6.5, 7.1_
  - [x]* 2.3 Write property test for loop limits
    - **Property 3: A loop never exceeds its budget or overlaps another**
    - **Validates: Requirements 5.1, 5.2, 5.3, 5.8**
  - [x]* 2.4 Write property test for loop approval
    - **Property 4: A Loop_Request approves exactly its own loop**
    - **Validates: Requirements 6.1, 6.2, 6.3, 6.4, 6.5**
  - [x]* 2.5 Write database integration tests
    - Cover the cases in the design's "Database integration tests" with `POSTGRES_TEST_DATABASE_URL` set.
    - _Requirements: 5.1-5.3, 5.8, 6.1-6.5_

- [x] 3. Wire the loop through Channel work
  - Build the `movement` block in `mate_turn` from reported movement and return status and the open loop. Pass the new proposal fields to `deviceActions.propose`.
  - Pass the Director's `ask` to the woken Mate as its request.
  - Wake the Moving_Mate on `local.telemetry.look-again` with its own picture, with an always-fire trigger.
  - Treat a member's stop request to a Moving_Mate as `stopLoop`.
  - _Requirements: 1.1-1.4, 3.4, 3.6, 4.4-4.6, 5.8_

- [x] 4. Checkpoint: build, lint, and test
  - Run `npm run build`, `npm run lint` and `npm test`, and report the counts, including whether the database tests ran.

- [x] 5. Run loops on the device
  - [x] 5.0 Let a Movement_Session wait between the sequences of a loop
    - In `ReturnSupervisor`, `movement_ended` takes `loop` ("continue" or "end"). Only a sequence that completed every step with its completion saved and "continue" waits away from Home; everything else returns as before. While waiting, no movement effect is allowed, and the Idle_Timeout, battery polling and restart recovery apply unchanged.
    - `admit` with `continuesActionId` joins the waiting session for the same Body after a fresh battery check, creates no session, and numbers its Step_Completions on from the loop's earlier ones. Anything else is refused as stale.
    - In `BoundedSequenceExecutor.execute`, pass the continuation, the loop intent and the Look_Again hook through, using only the six supervisor operations.
    - Keep every existing Safe Return Home and Bounded Movement test unchanged.
    - _Requirements: 9.1-9.7_
  - [x] 5.1 Add `packages/device-agent/movement_loop.py`
    - Check for stale continuations before `ReturnSupervisor.admit`, pass continue or end to `movement_ended`, take one Look_Again after every sequence, and handle `endLoop` with no movement.
    - Keep production code standard-library-only and Python 3.7-compatible, with the file's existing deferred annotations.
    - _Requirements: 4.1-4.3, 4.7, 5.4-5.7_
  - [x]* 5.2 Write property test for stale continuations
    - **Property 5: A stale continuation never moves**
    - **Validates: Requirements 5.4, 5.5**
  - [x]* 5.3 Write property test for Look_Agains
    - **Property 6: Every sequence in a loop is followed by exactly one Look_Again**
    - **Validates: Requirements 4.1, 4.2, 4.3, 4.7, 5.6**
  - [x] 5.4 Record the camera's facing in the Body configuration
    - Report each camera's `facing` from the device's configuration in its inventory, and carry it to the Mate's `Ability`.
    - _Requirements: 1.4_

- [x] 6. Show the loop on the World page
  - Add the Movement_Loop line to the Body card and the Move_Budget field to World settings.
  - Add component tests for open, ended, and stopped loops.
  - _Requirements: 5.1, 7.3, 7.4_

- [x] 7. Add loop records to the Case_History
  - When an Investigation is open at loop start, add each sequence's proposal, result, and Look_Again to its Case_History.
  - _Requirements: 7.2_

- [x] 8. Measure Moving Mates in Scene Evals
  - Add the `moving-search` fixture with seeded Look_Agains from `docs/kiroween-2026/evidence/2026-11-13-moulder-finds-rhino/`.
  - Add the Code_Checks and the Judge criterion.
  - _Requirements: 8.1-8.3_

- [x] 9. Record the replaced requirements
  - Add the row for Dead Reckoning requirement 6.15 to the frozen spec's "Replaced requirements" table, naming this story and the date, beside the row for 6.16.
  - Add rows for Safe Return Home requirements 2.3 and 3.1 and Bounded Movement from Mates requirements 5.1 and 5.4 to "Replaced requirements" tables in those specs, naming Requirement 9 of this story.
  - _Requirements: 6.1-6.5_

- [ ] 10. Final checkpoint: supervised Roomba check
  - Run `npm run build`, `npm run lint` and `npm test`, and report the counts.
  - Repeat the rhino run through the Channel, as described in the design's "Supervised Roomba check".

- [x] 11. Report refused proposals (added by GoodVibes)
  - When the database refuses a Mate's proposal, the Director says so in the Channel with the real reason, and the Mate is told on its next turn. Built in 64d49fb.
  - _Requirements: 6.6_

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster first version.
- Task 5 builds the Safe Return Home and Bounded Movement changes listed in the requirements introduction (5.0) before the loop itself. Tasks 1 to 4 do not need them.
