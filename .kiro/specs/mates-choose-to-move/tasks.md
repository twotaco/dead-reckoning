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

- [x] 10. Final checkpoint: supervised Roomba check
  - Run `npm run build`, `npm run lint` and `npm test`, and report the counts.
  - Repeat the rhino run through the Channel, as described in the design's "Supervised Roomba check".

- [x] 11. Report refused proposals (added by GoodVibes)
  - When the database refuses a Mate's proposal, the Director says so in the Channel with the real reason, and the Mate is told on its next turn. Built in 64d49fb.
  - _Requirements: 6.6_

- [x] 12. Steps the Body accepts, and the next turn after a Look_Again (24 November 2026)
  - `stepRules` in `apps/api/src/movement-loop-view.ts` reads the Body's movement policy and the owner's active settings into the Moving_Mate's `movement.steps`; `mateTurnSchema` then offers only those directions, units and ranges for `propose.sequence.steps`, with each direction's own limit in the step's description.
  - In `perceive`, a Look_Again for a Mate whose loop is open gives that Mate the turn whatever its Urge. A guard: in the scenes every Look_Again Thought already had an Urge of 0.7 or more, so it did not fire there. The turn it gives still needs a Channel line for its move, as 6.6's proposals do.
  - The scene tool's in-memory World gains the repository calls added since (`learnBodyFact`, `mateSaveView`, `claimExploreInvitation`, `capabilityDefinitions`); without them a Thought that learned a Body_Fact failed the whole Perception.
  - Measured with scenes replaying the live moment (the Moving_Mate on its dock, Live, its real Body and memories; three requests from vague to step by step): before, 9 runs gave 6 moves, 2 refused for a word or unit and 1 model timeout; after, 12 runs gave 11 moves, none refused and 1 timeout. `moving-search`, 3 runs after the tool fix: every Look_Again answered with a next move (4 proposals a run, none ignored); before the tool fix, the Perceptions whose Thought learned a Body_Fact failed.
  - The board agent (0.6.2) reads `cameraRotation` (0 or 180) from its configuration and takes every still with `--rotation 180` when the camera is fitted upside down. The cottage Pi's configuration now says `cameraRotation: 180` and `cameraFacing: forward` (it had no facing since its configuration was rewritten on 19 November, and the camera was refitted when the ReSpeaker went on).
  - Tests: the response format for known step rules, `stepRules` from the Roomba 960 policy, the turn after a Look_Again with and without an open loop, and the agent's still command with and without rotation.
  - _Requirements: 1.6, 4.2, 4.8_

- [x] 13. A loop that keeps going (24 November 2026)
  - A guard stop on the way out stops the sequence, saves the causal reading and blocks its further propulsion (`guardStopped`); `movement_ended` with `loop="continue"` then waits for `guard_stop` as for `complete`. A stop that did not take always returns. Outside a loop, return is as before.
  - A Look_Again whose picture failed is reported (`lookFailed`) and the loop goes on; an undelivered one is retried once and then ends the wait. `settleLookAgain` closes the loop only for a terminal reason other than `completed` or `guard_failure`.
  - A new sequence that starts on the Home Base always undocks first: 250 mm straight reverse and a 180° turn at 100 mm/s as steps of their own, reported under `undock` (the first-step-reverse exception was removed after a supervised check swung the Body onto its dock). In a session that began on the Home Base, the Home zone (200 mm) stops any turn, and any straight move toward home, as a `guard_stop` with the `homeZone` condition; the agent passes a continuation the session's route so far (`return_home.route_so_far`, `note_departed_home`). The movement check drives forward, turn, forward after the undock, and checks `clear of home`. Each Look_Again says `dock: "close"` or `"in view"` from the dock's infrared, sampled 5 times, and its summary says when the Body undocked and when a step was measured part-way.
  - Migration `1762100000083_a_mate_roams_freely.sql`: a photo or other non-movement action leaves the open loop as it is; the dock action ends it (`ended_by_mate`); a loop continues after `complete` or `guard_stop` within 300 seconds (was 120); a loop started in a live World covers its next moves; Move_Budget 1 to 50, default 20 (was 1 to 20, default 10), and the World page field allows 1 to 50.
  - The dock action while a session waits ends the wait through Safe Return Home instead of sending its own command. `bodyState` reports `stuck` for an alerted session. `asksToStop` keeps only plain stop and come-home words. `MATE_SYSTEM_MOVING` says what Requirement 1.7 lists. Board agent 0.7.0.
  - Tests: `test_movement_loop.py` (a guard stop leaves the loop waiting; a failed still says so and the loop goes on; the dock, undock and part-way wording), `test_bounded_movement_executor.py` (undocking, no undock away from Home or after a first reverse, a guard stop while undocking), `channel-work.test.ts` (which terminal reasons close the loop), `movement-loop.integration.test.ts` (the loop stays open for a photo and after a guard stop, and ends when the Mate goes home).
  - After deploy: the policy change gives a new validation key, so a supervised Movement Validation must be run again before the Body can move (see Safe Return Home task 12).
  - _Requirements: 1.2, 1.7, 4.3, 4.7, 4.9, 4.10, 5.6, 5.8-5.11, 6.5, 6.7, 9.2, 9.7, 9.8_

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster first version.
- Task 5 builds the Safe Return Home and Bounded Movement changes listed in the requirements introduction (5.0) before the loop itself. Tasks 1 to 4 do not need them.
  - A Moving_Mate's turn after a Look_Again in its open loop carries `mate.movement.mustMove`; `mateTurnSchema` then offers only the movement action, and `MATE_SYSTEM_MOVING` says to send the next move or end the loop with a short line (Requirement 4.12). `inviteToExplore` skips a Mate whose Body has an open loop (4.13). Replay of `moving-search`: every look in an open loop ended in a move or an end of the loop.
  - `keepLoopGoing`: after the Look_Again turn, if the loop is open and no movement action is waiting, one `mate_turn` on the same Look_Again with `KEEP_MOVING_REQUEST` (dedupe `keep-moving:<look id>`); the retry never retries itself (4.12). The board's `ActionRunner.run` calls `return_home.note_movement` before and after any non-moving action, so a picture between moves resets the Idle_Timeout (4.14).
  - Fixed 2026-11-24: `movementFor` read the board's movement and return reports straight from `app.movement_capability_configuration` and `app.return_policy_state`, which only members and the board may read, so every Moving_Mate was told "Movement is not ready (not_reported)" and a Body state of `unknown`. It now reads them as the Mate's own proposal does: `app.movement_proposal_inputs` (`stateFromInputs`) and the new definer function `app.mate_return_status` (migration 085). A database test shows the table read finds nothing for the character agent and the functions do.
  - From a live outing on 2026-11-24 (20 moves in 7 minutes, then the automatic way home started under a shelf among cables and the Roomba's own docking got stuck): the Look_Again counts down the last 3 moves and says when a move was the last the search allows; a move refused because Safe Return Home is taking the Body home says so (terminal `returning`, "its wheels were not tried") instead of "Nothing moved", which the Mate had read as jammed wheels; and the dock action answers at once when Safe Return Home is already taking it home, instead of holding every other action for 4 minutes (`return_home.returning_session`).
  - The moving instructions say to go far over open floor (longest steps, several in a row), since the Body's sensors stop it before it hits anything and the Mate replans from there; short steps are for tight spots.
