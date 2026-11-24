# Implementation Plan: Classify Outcomes From Post-Action Evidence

## Overview

Tasks 1 to 6 build the whole story and need no hardware, no deploy and no live account. The build runs in one go, with a review after each top-level group. Every group from 1 to 6 ends with `npm run build`, `npm run lint` and `npm test`, with `POSTGRES_TEST_DATABASE_URL` forwarded on the command line from `~/dead-reckoning-test.env` (sourcing the file alone has not been enough in a worker's shell), and it reports the count of tests that ran, with none skipped. Where the Gateway program changed it also runs `npm run test:gateway`, and where the device agent's tests changed it runs `npm run test:device-agent`. A group's checks must pass before the next group starts.

Task 7 needs the owner and is the last group. Nothing in tasks 1 to 6 touches production or a real device.

Rules that hold for every group:

- Before task 2, confirm the migration number: the next free number on `origin/main` and in every open story branch. It was 1762100000067 when the spec was written; main had taken 067 to 070 by the build, and 072 is reserved for another story, so the build uses 1762100000071. Add one migration. Never edit an existing one. Every migration has a `-- Down Migration` section. Update `packages/postgres/MIGRATIONS.md` in the same commit.
- Never weaken or replace a row-level security policy. Add no grant on a table. New functions are `REVOKE ... FROM PUBLIC` and `GRANT EXECUTE ... TO dead_reckoning_runtime`.
- Do not change an existing test unless this story replaces the behaviour it checks (the board's word as the outcome). List each changed test in the pull request with the requirement that replaces it. The tenant-isolation and transaction-runner tests, and the Tuya, Gateway, Safe return home and bounded movement tests, pass unchanged. If any other test fails, stop and ask.
- Run a migration on a freshly recreated throwaway database as well as on the existing one, and say which was done. Ask the owner to drop a database; never run a drop from a shell.
- Before the pull request is updated, run `git fetch origin` and merge `origin/main`.

## Tasks

- [x] 1. The classifier, in the domain package
  - [x] 1.1 Read `packages/domain/src/action-entry.ts`, `actionEntryOf`, and each action entry in `1762100000059_general_actions.sql` and `1762100000057_tuya_cloud_gateway.sql`. List, for each action, its `returns`, `within` and the read capability that could show it. Write the list in the design's `expect` section, and leave `expect` off any action where no read capability fits.
  - [x] 1.2 Add `expect` to the `ActionEntry` type, and add `packages/domain/src/outcome-classifier.ts` with `classifyOutcome` and its types as the design says. Export it from `packages/domain/src/index.ts`. Pure: no clock, database or network. `now` is a parameter.
    - _Requirements: 1.3, 2.1 to 2.5, 3.1 to 3.4, 4.1 to 4.3, 5.1_
  - [x]* 1.3 Write the property tests
    - **Property 1: `successful` always cites at least one Evidence_Item**
    - **Property 2: `failed` never comes from missing evidence; it comes only from `not_sent` or a shown miss**
    - **Property 3: an Evidence_Item taken before the claim never changes the Classification**
    - **Validates: Requirements 1.3, 2.4, 3.4**
  - [x] 1.4 Write table tests in `packages/domain/src/outcome-classifier.test.ts`, one for each rule in the design, with a fixed `now`: not sent; uncertain with and without later evidence; `becomes` met, missed before and after `within`; `changes` met and not; a device report whose `before` already equals the value; returns a picture and one arrives; returns nothing; sent and acknowledged with no evidence for every `returns` value (Requirement 1.5).
  - [x] 1.5 Run the checks.
  - Proved by: `packages/domain/src/outcome-classifier.test.ts` and the property tests in `packages/domain/src/outcome-classifier.property.test.ts`.

- [x] 2. The database: `expect`, the reason, and settling an outcome
  - [x] 2.1 Read the latest forms of `catalog.check_action_entries` (`...059`), `app.finish_device_action` (`...019`), and `app.record_action_result` (`...059`). List in the migration's header comment which migration each came from.
  - [x] 2.2 Add the migration `1762100000071_classify_outcomes.sql`, with a `-- Down Migration` section that removes what it added and restores `catalog.check_action_entries` exactly:
    - `app.action_record.outcome_reason text`, with a comment.
    - `catalog.check_action_entries` extended to check `expect`, with a plain message for each rule in the design.
    - `app.settle_action_outcome(target_action_id, given_outcome, given_reason, observation_ids)`: only the character agent (`character_write`), the action's own World, the action finished, not yet settled, an outcome of the three, the cited Observations in the same World and from the action's own device. The first settlement stays.
    - The `expect` objects from task 1.1's list, only for actions where it found a fit.
    - _Requirements: 2.2, 4.4, 5.3, 5.4_
  - [x] 2.3 In `packages/postgres/src/device-action-repository.ts`, make `finish` classify with `classifyOutcome` before calling `app.finish_device_action`, and pass the classifier's outcome in place of the board's word. Add `settleOutcome(actionId, classification)` beside `recordActionResult`. Add `reason` to `DeviceActionSummary`. Keep accepting `outcome` in `DeviceActionResult`, and ignore it.
    - _Requirements: 1.4, 5.2, 5.4, 5.7_
  - [x] 2.4 Update `packages/postgres/MIGRATIONS.md` with one entry, and update `packages/postgres/src/migrations.test.ts` only where it asserts the list or the columns, listing each change.
  - [x] 2.5 Update the existing tests that sent `outcome: "successful"` and expected it stored, and list each one in the pull request with Requirement 1.4. Do not touch any other.
  - [x] 2.6 Write database integration tests with `POSTGRES_TEST_DATABASE_URL` set:
    - The registry check accepts none and refuses each malformed `expect`, with its message.
    - Finish stores `failed` for not sent, `inconclusive` for uncertain, and `inconclusive` for a board that says `successful` with no evidence.
    - `app.settle_action_outcome`: once only; another World, an unfinished action, another device's Observation and a made-up outcome are refused; the ids and reason are stored.
    - The existing row-level security and tenant-isolation tests pass.
    - _Requirements: 1.4, 2.2, 4.4, 5.2 to 5.4_
  - [x] 2.7 Run the checks, on a freshly recreated throwaway database and on the existing one, and say which was done.
  - Proved by: `packages/postgres/src/classify-outcomes.integration.test.ts`, the changed tests listed in the pull request, and `packages/postgres/src/migrations.test.ts`.

- [x] 3. The Channel: classify, settle, then say it
  - [x] 3.1 In `apps/api/src/channel-work.ts`, make the `action_outcome` job read the device's fresh Observations since the claim, the linked result and the Device_Answer's `evidence`, call `classifyOutcome`, call `settleOutcome`, then post the line. Keep the one wait, the once-only guard and the proposing-Mate delivery exactly as they are. Treat "already settled" as success.
  - [x] 3.2 Change `outcomeBody` to say the reason, and pass the cited Observation ids as the line's `observationIds`.
    - _Requirements: 5.3, 5.5, 7.3_
  - [x] 3.3 Write the tests, in `apps/api/src/channel-work.test.ts` or the file beside the existing outcome tests:
    - An action with an `expect` met by a fresh Observation posts "successful" citing it.
    - The same action with no reading after `within` posts "inconclusive" naming what was missing.
    - A reading before the claim is not cited.
    - A job that runs twice posts one line and settles once.
    - The proposing Mate is woken once, and no Mate is told "successful" the classifier did not return.
  - [x] 3.4 Run the checks.
  - Proved by: the tests in 3.3 and the existing `action_outcome` tests, which pass unchanged except those listed in 2.5.

- [x] 4. The Gateway program: the device's own before-and-after
  - [x] 4.1 In `packages/gateway/animates_gateway.py`, make `_send_command` and `_remote_unlock` add `response.evidence` (`capability`, `value`, `before`, `at`) when the device's reading was read both before and after. Add none when the before-reading failed. Keep `outcome` in the result unchanged. Change the program version only if the repository's rule for a changed Gateway program says so, and then in the same commit.
  - [x] 4.2 In `apps/api/src/gateways.ts` and `controllers.ts`, pass `evidence` through to the Device_Answer after validating its shape; drop a malformed one.
    - _Requirements: 5.6, 5.7_
  - [x] 4.3 Write the tests: the Tuya result carries `evidence` when both readings exist; none when the before-reading failed; a malformed `evidence` is dropped by the server and the result is still accepted. The existing Tuya tests pass unchanged.
  - [x] 4.4 Run the checks, including `npm run test:gateway`.
  - Proved by: `packages/gateway/test_animates_gateway.py` and `apps/api/src/gateways.test.ts`.

- [x] 5. The command ledger: prove it for every action
  - [x] 5.1 For each action kind (bounded run, Find, Send home, take a picture, a Tuya command, the Tuya unlock), list in the pull request which of four properties are already tested and in which file and test: one winner for concurrent claims; a second result refused; a lost response closed inconclusive and not resent; a restart after a claim reported uncertain and not resent. Start from `device-action.integration.test.ts`, `test_animates_gateway.py`, `test_bounded_movement_agent.py` and `test_home_and_alerts.py`.
  - [x] 5.2 Add a test for each gap the list shows, for example: two simultaneous `app.claim_device_action` calls for one Find action give one claim; a second `finish` with the same claim is refused and the outcome is unchanged; a claimed Send home never reported is closed inconclusive; the device agent reports a claim it took before a restart as uncertain for Find and Send home and does not run it again.
  - [x] 5.3 If a test finds a gap in the ledger itself, report it with the failing test and stop for the owner's decision. Do not fix the ledger in this story without it.
  - [x] 5.4 Run the checks, including `npm run test:device-agent`.
    - _Requirements: 6.1 to 6.6_
  - Proved by: the new tests, named in the pull request next to the old ones that already prove the rest.
  - As built: `packages/postgres/src/command-ledger.integration.test.ts` proves 6.1 to 6.3 for all seven action kinds (the six above and the Tapo control, which reached main after the spec). `packages/gateway/test_animates_gateway.py` adds the restart test for the unlock. `packages/device-agent/test_command_ledger.py` found the one gap (5.3): the board kept no ledger entry for Find, Send home or Take a picture, so a restart between the claim and the result was never resent but was not reported uncertain either. At the owner's decision, the board now writes its ledger entry before each of the three acts (the pattern the bounded run uses), and `recover()` reports such an entry uncertain and sends nothing, so the command is not repeated. A Send home that ends a run keeps the run's own entry.

- [x] 6. Show the evidence, and close the story in the docs
  - [x] 6.1 In `apps/mission-control/src/`, show the outcome, its reason and the cited Observations (source and time) on the device's action entry, and what was missing when it is inconclusive. Read the exact component and its props from source first.
  - [x] 6.2 Write the component tests: successful with a cited Observation; inconclusive with what was missing; a failed outcome for a command not sent.
    - _Requirements: 7.1, 7.2_
  - [x] 6.3 Set the story's line in `docs/epics/devices-and-bodies.md` to done once built. The frozen spec's "Replaced requirements" table already has its rows from the spec pull request; check they still match what was built.
  - [x] 6.4 Run the checks. If only Markdown changed in this part, say they were skipped for it.
  - Proved by: the component tests and a diff showing only the story's line changed in the epic page.

- [x] 7. Owner: try it on the real devices (needs the owner). Checked on 23 and 24 November 2026 from the World's action records and the Gateway's log; the owner accepted each result on 24 November.
  - [x] 7.1 Deploy the story, as the owner does for any story. This step is the owner's. (Live since 23 November 2026, 14:29 Tokyo time: the first action settled with a reason.)
  - [x] 7.2 On the Tuya plug or lock, send a command the device acts on, and check the Channel line says successful and cites the reading. Send one where the device already has that state, and check it says inconclusive. (Shown on the Tapo devices through the same Gateway path, as no Tuya command was sent after the deploy: the bulb's switch, brightness, colour and white temperature, the Room Fan's and Night Light's switches, each "A reading after the command showed …". Already in that state: the Deck cam's look at tilt -1 on 24 November, 18:57, "It already showed that before the command.")
  - [x] 7.3 An action that nothing the device senses can show (the Roomba's Find, a sound, was the example; it is asked for through Try it or a Mate, not a button on the Roomba) says inconclusive because nothing it can sense shows it. A command whose response is lost says inconclusive and is not sent again. (Shown by the board's LED ring on 23 November, 20:45: "The device said it worked, but nothing showed it. Missing: a sense that can show it." Find goes through the same rule and was not run separately. Lost response: a Roomba run on 23 November, 20:45, claimed by its board and never reported, closed inconclusive with its command uncertain and not sent again. The owner accepted the board's case in place of turning a Gateway off.)
  - [x] 7.4 Record what the owner saw. Decide whether a late reading should be able to upgrade an inconclusive outcome (design decision 3). (The owner kept decision 3 on 24 November: the job waits once, for the action's window plus 30 seconds, and the first settlement stays. No case was found in which a late reading would have changed one.)
    - Settled with no reason, seen in the check and accepted by the owner: Roomba movement sequences, which report through their own Look_Again and skip the classifier by design (one on 24 November, 15:54, reads inconclusive though its board said it went home safely; Bounded movement owns that); a run whose board never reported, closed inconclusive by the lost-action path; and one Room Fan switch on 23 November, 18:01, which the Gateway said worked, stored inconclusive by `finish`, and never settled by its action_outcome job, with nothing in the logs. The same switch at 18:03 was settled with a reason. Left as a one-off.
  - _Requirements: 1 to 7_

## Review fixes (PR #135)

- [x] R1 Rule 5 counts only the linked result or the entry's `answeredBy` reading; expectations take `"{setting}"`, `tolerance` and `matches`; the Tapo controls and the Roomba's run get them in 1762100000071.
- [x] R2 `app.settle_action_outcome` returns false when already settled, tested with a query after it in the same transaction.
- [x] R3 The device's before-and-after carries `wanted`; without an `expect` it counts only when it changed to it.
- [x] R4 A reading dated up to 5 seconds before the claim counts when it arrived after it.
- [x] R5 An `expect` needs `within`; reasons stay within 500 characters.
- [x] R6 A device report for a capability the device's registry entry does not name is dropped at finish.
- [x] R7 A miss is decided at judging time from the latest fresh reading in the window (the stuck relay is failed, not inconclusive).
- [x] R8 Evidence has a window (result time plus `within`); another action's answer is never evidence.
- [x] R9 The clock grace applies only to the action's own linked answer.
- [x] R10 A device report's `wanted` must agree with the stored command.
- [x] R11 `answeredBy` is refused on an entry that returns nothing.

## Notes

- Tasks marked with `*` are optional property tests. They are included in this plan.
- Task 5.3 is the only place the story may stop for a decision before task 7.
