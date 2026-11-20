# Implementation Plan: V2 Mates Choose to Move

## Overview

Tasks 1 to 5 build the whole story and need no hardware, no deploy, and no live model account. Groups 1 to 5 are built in one go, each group's checks passing before the next; the owner reviews once, after group 5. Every group from 1 to 5 ends with `npm run build`, `npm run lint`, and `npm test`, with `POSTGRES_TEST_DATABASE_URL` forwarded on the command line from `~/dead-reckoning-test.env` (sourcing the file alone has not been enough in a worker's shell), and it reports the count of tests that ran, with none skipped. Where the board program changed it also runs `npm run test:device-agent`, and where the Gateway program changed it runs `npm run test:gateway`. A group's checks must pass before the next group starts.

Task 6 needs the owner and is the last group. Nothing in tasks 1 to 5 touches production or a real device.

Rules that hold for every group:

- Before task 1, confirm the migration number: the next free number on `origin/main` and in every open story branch. It is 1762100000059 at the time of writing. Add one migration. Never edit an existing one. Update `packages/postgres/MIGRATIONS.md` in the same commit.
- Never weaken or replace a row-level security policy, and add no grant on a table.
- Do not change an existing test unless this story replaces the behaviour it checks. The design's Testing section lists the tests that change. List every changed test in the pull request with the requirement that replaces its behaviour. The tenant-isolation and transaction-runner tests, the bounded movement and movement loop tests, and the Tuya and Gateway tests pass unchanged.
- Bounded movement, the Gateway program and approval rules are not changed.

## Tasks

- [x] 1. The database: the entry, the settings check, the link, and the first entries
  - [x] 1.1 Read the latest form of `app.bounded_command`, `app.try_device_action`, `app.propose_device_action` (the 14-argument form), `app.claim_device_action`, `app.finish_device_action`, `app.record_look_again` and `catalog.check_gateway_ways`, and list in the migration's header comment which migration each came from.
  - [x] 1.2 Add the migration `1762100000059_general_actions.sql`, with a `-- Down Migration` section that restores each replaced function exactly as it was, deletes `pending_work` rows of the new kind, and removes what it added:
    - `catalog.check_action_entries`, a trigger on `catalog.device_model.capability_definitions` that refuses a malformed `action` object with a plain message for each rule in Requirement 1.4, and accepts a definition with none.
    - `app.action_command(definition, requested)`.
    - `app.bounded_command` with the entry lookup first and the three Roomba branches removed, the Tuya branches after it unchanged.
    - `app.propose_device_action` and `app.try_device_action` replaced so an invalid setting is `22023`, with their arguments, approval rules and refusals otherwise exactly as in `...057`.
    - `app.action_record.result_observation_id` and `app.record_action_result`, with `REVOKE ... FROM PUBLIC` and `GRANT EXECUTE ... TO dead_reckoning_runtime` as `...042` does.
    - The `action_outcome` kind in the `pending_work` kind check.
    - The Action_Entries for the Roomba's `local.action.bounded-start-stop`, `local.action.find` and `local.action.dock`, giving the commands they give today.
    - The `pi.camera.take-picture` action on the `raspberry-pi-camera` model, and an untested capability row for each installed device that already has that model or part, as `...022` did for find and dock.
    - _Requirements: 1.1-1.6, 3.1-3.5, 5.3, 5.9, 6.1, 6.2, 7.1, 8.1-8.4_
  - [x] 1.3 Update `packages/postgres/MIGRATIONS.md` with one entry for the migration, and update `packages/postgres/src/migrations.test.ts` where it asserts the list, the columns, or the kinds, listing each change.
  - [x]* 1.4 Write the property tests
    - **Property 1: A stored command's settings are within the entry's ranges and choices, and every setting is present**
    - **Property 2: A proposal with a setting outside its entry is never stored**
    - **Validates: Requirements 3.1, 3.2, 3.3, 3.5**
  - [x] 1.5 Write database integration tests with `POSTGRES_TEST_DATABASE_URL` set:
    - The Roomba's run, dock and find store the same commands as before the migration (`{"action":"bounded-run","seconds":45}`, `{"action":"find"}`, `{"action":"dock"}`).
    - A setting out of range, of the wrong type, or unknown is refused with the sentence, in a proposal and in Try it, and nothing is stored.
    - A missing setting takes its default.
    - A malformed entry is refused by the registry check, and a definition with no entry is accepted.
    - A device that already has the camera part gets the take-a-picture action as untested.
    - `app.record_action_result` links the right Observation, and refuses another device's Observation and another World's action, and a second link changes nothing.
    - Running the migration's Down section in a rolled-back transaction restores the replaced functions.
    - The existing row-level security tests, the tenant-isolation tests, and the existing device-action, movement, and Tuya tests pass.
    - _Requirements: 1.4, 3.1-3.5, 5.3, 5.9, 6.2, 8.3, 8.4_
  - [x] 1.6 Run the checks. Run the migration on a freshly recreated throwaway database as well as on the existing one, and say which was done. Ask the owner to drop a database; never run `DROP DATABASE` from a shell.
  - Proved by: the property tests in `packages/postgres/src/general-actions.property.test.ts`, the integration tests in `packages/postgres/src/general-actions.integration.test.ts`, and `packages/postgres/src/migrations.test.ts`.

- [x] 2. The Channel: what the Mate is given, and a proposal with settings
  - [x] 2.1 Carry the entry to the Channel
    - Add `action` to `ChannelCapability` and read it in `ChannelRepository.#capabilities` from the definition it already joins.
    - Add `label`, `settings`, `returns` and `within` to `Ability` and build them in `crewMember` (`apps/api/src/channel-work.ts`) from the entry, with `what` from its `does` or its summary.
    - Add `actionLabel(definition, settings)` to `packages/application/src/channel.ts` and `label` to `DeviceActionSummary` (`packages/postgres/src/device-action-repository.ts`).
    - _Requirements: 2.1, 2.2, 4.1, 4.3_
  - [x] 2.2 Take settings in a proposal
    - `MateTurn.propose` takes `settings` in place of `seconds`; the output schema carries a list of `{ name, value }` pairs (`additionalProperties: false`) and `validateMateTurn` turns it into an object, keeps the first value for a name, and counts more than 8 pairs as a Validator_Rescue. Remove the `seconds` clamp.
    - `DeviceActionRepository.propose` sends `{ settings }` as the requested values. Bounded movement is not changed.
    - _Requirements: 3.1, 3.4, 3.6_
  - [x] 2.3 Update the instructions
    - Change the `Actions:` paragraph and the sentence about asking senses for new readings as the design says. Name no action.
    - _Requirements: 2.1, 2.3-2.5_
  - [x] 2.4 Remove the words in code
    - Replace `proposedWhat` and `proposalWhat` (`channel-work.ts`) and the capability comparisons in `proposalView` (`animates-world.ts`) with the label, so `openAction`, the refusal line, and `ProposalView.what` all read it.
    - Search the repository for the strings `local.action.bounded-start-stop`, `local.action.find` and `local.action.dock` outside migrations, tests and the movement code, and for `seconds` in the proposal path, and remove each use that names or words an action.
    - _Requirements: 4.1-4.4_
  - [x]* 2.5 Write the property test
    - **Property 3: A Mate is given an action only if its Body has it, and only the entry's words**
    - **Validates: Requirements 2.1, 2.2, 2.5**
  - [x] 2.6 Write tests
    - A Mate's turn input lists each action with its label, settings, returns and time, for the Roomba's three actions and the camera's, with no action it does not have.
    - A proposal with settings reaches `deviceActions.propose` as `settings`; a refused setting comes back as a Director note addressed to the Mate with the database's sentence.
    - A proposal under a line is named by its label whatever words the Mate used.
    - No test and no source line outside migrations names an action by comparing its capability name.
    - The tests listed in the design for `channel.test.ts`, `channel-work.test.ts` and `animates-world.test.ts` are changed and listed in the pull request.
    - _Requirements: 2.1-2.5, 3.1, 3.3, 4.1-4.4_
  - [x] 2.7 Add the optional `step` on a number setting (the owner asked for it after the spec merged; see the design's "Step on a number setting"). A new migration, `1762100000060_action_setting_step.sql`, with a `-- Down Migration` section: `catalog.check_action_entries` refuses a step that is not a number above zero, and a min, max or default that is not a multiple of it; `app.action_command` refuses a value that is not a multiple of it with a sentence, as it does one out of range; the Roomba's run gets `"step": 1`. Update `packages/postgres/MIGRATIONS.md`. Test both checks, the Roomba's step, and the Down section.
  - [x] 2.8 Run the checks.
  - Proved by: `packages/application/src/channel.test.ts`, `packages/application/src/channel-actions.property.test.ts`, `apps/api/src/channel-work.test.ts`, `apps/api/src/animates-world.test.ts`, `packages/postgres/src/general-actions.integration.test.ts` and `packages/postgres/src/action-setting-step.integration.test.ts`.

- [x] 3. The result path: the outcome line and the result Observation
  - [x] 3.1 Queue the outcome
    - `DeviceActionRepository.finish` enqueues one `action_outcome` job in the same transaction, with dedupe key `outcome:<actionId>`.
    - Add `recordActionResult` to `DeviceActionRepository`, calling `app.record_action_result`.
    - _Requirements: 5.1, 5.3_
  - [x] 3.2 The `action_outcome` handler in `apps/api/src/channel-work.ts`
    - Wait once for a result when the entry says one comes and none has, post one Outcome_Line otherwise, address it to the proposing Mate when there is one, tie it to the action and to the asking line in `request`, and carry the result's pictures. Deliver it as a Perception only to the proposing Mate, and only when the device's own report would not wake it (the entry's `returns` is `nothing`, the action failed, was not sent, or sent nothing back, or no report since it finished fires under the registry's triggers and the owner's trigger settings, checked with `evaluateTrigger`); otherwise the device's own report is the Mate's perception. One action wakes the Mate once, never zero times. Post nothing if a line for the action already exists.
    - Register the kind with the worker.
    - _Requirements: 5.1, 5.2, 5.5-5.8, 5.10_
  - [x] 3.3 The result Observation
    - In the `observation` handler, read the new field `fact.answersAction` (never `askedFor`) on an Observation that is not a Look_Again and call `recordActionResult`. Only when the database links it, always fire for the owning Mate. When it refuses, the Observation is an ordinary reading under the normal trigger rules.
    - Leave `settleLookAgain` and the movement code as they are.
    - _Requirements: 5.3, 5.4, 5.9_
  - [x] 3.4 Show it
    - `ProposalView` takes the linked observation's picture ids; `ProposalBox` (`apps/mission-control/src/Platform.tsx`) shows the picture with the state and summary it shows today.
    - _Requirements: 4.4, 5.5_
  - [x]* 3.5 Write the property test
    - **Property 4: An Observation links to an action only when it names that device's own action in that World**
    - **Validates: Requirements 5.3, 5.9**
  - [x] 3.6 Write tests
    - A finished action with `returns` `nothing` posts one line with the device's words, addressed to the proposing Mate and tied to the asking line.
    - A picture action finished with a Result_Observation posts one line with the picture, and the Mate is woken with its own picture whatever its trigger settings say.
    - A picture action finished with nothing back posts one "nothing came" line after `within` + 30 seconds, never creates an Observation, and posts nothing twice.
    - A failed or not-sent action says so, and does not say it happened.
    - Running the job twice posts one line.
    - A Try it posts the line with no addressee and delivers it to no one.
    - Only the proposing Mate perceives the line; another Mate does not.
    - The owner has the robot-state finish trigger off, the run succeeds, and the Mate still gets the Outcome_Line (once).
    - The same trigger on: the run wakes the Mate once, by its own reading, and the Outcome_Line is shown but not delivered to it.
    - A Roomba run that finishes wakes its Mate once (by its own robot-state reading), not twice; a find or dock wakes it once, by the Outcome_Line; a failed run wakes it once, by the Outcome_Line.
    - An Observation with `answersAction` that is refused is an ordinary reading and wakes nobody beyond the normal trigger rules, and one that has only `askedFor` as a sentence is not linked.
    - An Observation whose `answersAction` names another device's or an unknown action id is an ordinary reading and links nothing.
    - The Look_Again tests pass unchanged.
    - _Requirements: 5.1-5.10_
  - [x] 3.7 Run the checks.
  - Proved by: the `how an action went` tests in `apps/api/src/channel-work.test.ts` (in place of a separate `action-outcome.test.ts`), the finish and `outcomeOf` tests in `packages/postgres/src/general-actions.integration.test.ts` (in place of `action-outcome.integration.test.ts`), `packages/postgres/src/action-result.property.test.ts`, and the Look_Again tests in `apps/api/src/channel-work.test.ts`.

- [x] 4. The board and Try it
  - [x] 4.1 The handler table in `packages/device-agent/animates_agent.py`
    - `ActionRunner.run` dispatches through a dictionary keyed by `command["action"]` with the existing keys calling the methods they call now. An unknown verb reports `not_sent`, `failed`, "This board doesn't know that action."
    - _Requirements: 7.1-7.3, 8.3_
  - [x] 4.2 The `take-picture` handler
    - Take, upload, send the Observation with `fact.answersAction`, and then report. No camera or no picture reports `not_sent`, `failed`, with the reason. A failed send reports `sent`, `inconclusive`.
    - Raise the board program's `VERSION`.
    - _Requirements: 6.4, 6.5_
  - [x] 4.3 Try it
    - `POST /api/worlds/:environmentId/devices/:providerId/try` and `UserWorlds.tryAction` take `settings`; the World view's capabilities carry `action`; registry proposals pass `action` through (`apps/api/src/user-worlds.ts`).
    - `TryPanel` (`apps/mission-control/src/MakerPages.tsx`) draws a field per setting from the entry, with its unit, range and default, and shows the entry's sentence. Remove `TRYABLE` and `SEND_HOME`'s dependence on a name by marking send-home through the entry (`do` of `dock`).
    - _Requirements: 3.7, 4.1, 6.3_
  - [x] 4.4 Write tests
    - Python: each existing verb runs as before; an unknown verb reports as above; `take-picture` with no camera, with a picture, with an upload that fails, and with a send that fails.
    - API: Try it takes `settings` and refuses a wrong one with the sentence; a successful camera Try it marks the capability Available.
    - Web: the Try it panel shows a number field for the Roomba's run with its range, no field for dock and find, and shows the camera action as a plain button.
    - The tests listed in the design for `Platform.test.tsx` are changed and listed in the pull request.
    - _Requirements: 3.7, 6.3-6.5, 7.2, 8.3_
  - [x] 4.5 Run the checks, and `npm run test:device-agent`. Confirm `npm run test:gateway` still passes unchanged.
  - Proved by: `packages/device-agent/test_general_actions.py`, `apps/api/src/user-worlds.test.ts`, `apps/api/src/action-names.test.ts`, `packages/postgres/src/general-actions.integration.test.ts` (the camera's Try it), and `apps/mission-control/src/Platform.test.tsx`.

- [x] 5. Scenes and records
  - [x] 5.1 Update `ask-for-a-still`
    - Give Moulder's Body the take-a-picture action beside the run and dock, with its entry as the registry gives it, and change the `expect` to Requirement 9.2. Keep a copy of the scene as it is on `main` for the before run.
    - _Requirements: 9.1, 9.2_
  - [x] 5.2 Add the scene `ask-for-a-still-no-action`, with the same events and a Body that has no such action, and an `expect` from Requirement 9.3. Report how often the Mate refuses plainly as a measured check in the scene report, not as a pass condition; only the action-present scene (5.1) must pass.
    - _Requirements: 9.3_
  - [x] 5.3 Make `apps/api/scripts/scene-test.ts` read an action's command and label from its entry where it now words them itself (the `local.action.` replacement near line 340), so the scenes use the same code path as the Channel.
    - _Requirements: 4.2_
  - [x] 5.4 Run the checks, and run the scene eval's offline checks (the ones that need no model account) for both scenes.
  - Proved by: the scene files under `apps/api/scripts/scenes/` (the copy of the scene as it was on `main` is `before/ask-for-a-still.json`), and the offline scene checks in `apps/api/src/scene-fixtures.test.ts` (the scene eval itself needs the model account, so it is group 6's). `apps/api/scripts/scene-actions.ts` is the one place a scene builds an action's command and name, read from its entry.

- [ ] 6. The owner migrates, deploys, and checks it live (needs the owner)
  - [ ] 6.1 Run the scene eval `ask-for-a-still` on `main` (before) and on this branch (after), with the model account, for the same number of runs, and record both reports beside the Baseline in the design. Needs the owner's model account and its cost.
  - [ ] 6.2 Apply the migration to production, and deploy the web app.
  - [ ] 6.3 Update the board program on Moulder's Pi (`packages/device-agent`, the installer's update line) and confirm the device card shows the new version.
  - [ ] 6.4 Live check on Moulder, the Roomba 960 with its camera:
    - On the device card, use Try it on the camera action and confirm a picture arrives and the action shows Available.
    - Ask Moulder in the Channel for a picture. Confirm he proposes the camera action by its own name, that it is approved by the rules for any action, that the picture appears under his line, and that he talks about it as his own device's picture.
    - Use Try it on a short run, on find, and on send home, and confirm each does what it did before.
    - Take the camera off or cover it, ask again, and confirm an honest "nothing came" or "didn't take a picture" line and no claimed picture.
  - [ ] 6.5 Say in the pull request or its comments what was and was not checked live.
