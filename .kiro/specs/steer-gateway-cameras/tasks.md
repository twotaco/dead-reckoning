# Implementation Plan: Steer Gateway Cameras

## Overview

Tasks 1 to 5 build the whole story and need no camera, no deploy and no live account. The build runs in one go, with a review after each top-level group. Every group from 1 to 5 ends with `npm run build`, `npm run lint` and `npm test`, with `POSTGRES_TEST_DATABASE_URL` pointing at the throwaway local database that runs every migration, forwarded on the command line, and it reports the count of tests that ran, with none skipped. Where the Gateway program changed it also runs `npm run test:gateway` and reports its count. A group's checks must pass before the next group starts.

Task 6 needs the owner and is the last group. Nothing in tasks 1 to 5 touches a real camera.

Rules that hold for every group:

- **Prerequisite: Classify outcomes from post-action evidence is merged on `origin/main`** (`classifyOutcome`, `expect`, `response.evidence`, `app.settle_action_outcome`, migration 071). Confirm with `git log origin/main` before task 1 and say so. If it is not merged, stop and ask: this story's outcome depends on it, and nothing here builds a stand-in for it. (When built: it was not merged yet, and the owner chose to build this story on its build branch, `story/classify-outcomes-from-post-action-evidence-build`, PR #135, merged into this story's branch; this story's pull request carries those commits until #135 merges.)
- Before task 2, confirm the migration number: the next free number on `origin/main` and in every open story branch. It is `1762100000072` at the time of writing (071 belongs to Classify outcomes). Add one migration. Never edit an existing one. Update `packages/postgres/MIGRATIONS.md` in the same commit.
- Never weaken or replace an existing row-level security policy. The two new tables get their own policies and a select grant only, written like `app.social_account`'s in `…070`. Every new function is `REVOKE ALL … FROM PUBLIC` and granted to the runtime role.
- Do not change an existing test unless this story replaces the behaviour it checks. None is expected to change. The tenant-isolation and transaction-runner tests, and the Gateway, camera, Tuya, Tapo, Control_Switch, action and classifier tests, pass unchanged. If any other test fails, stop and ask. List every changed test, helper, export and script in the pull request.
- Never run a drop of a database from a shell. Ask the owner to drop and recreate the throwaway database, with exact steps.
- Before the pull request is updated, run `git fetch origin` and merge `origin/main`.

## Tasks

- [x] 1. Read first, and extend the shared classifier
  - [x] 1.1 Read the merged Classify outcomes spec and `packages/domain/src/outcome-classifier.ts`. Write down in the task's notes whether it already has an Expectation that matches values from the action's command with a tolerance, a cited Result_Observation beside the deciding reading, and the "already showed that before the command" reason. Read the ONVIF PTZ and Media service definitions for `GetStatus`, `AbsoluteMove`, `GotoPreset`, `GetPresets`, `GetNodes`, `GetConfigurationOptions` and `GetProfiles`, and record the exact element names and namespaces in `docs/devices/rtsp-onvif-pan-tilt.md`, with the facts from `artifacts/capability-manifest/tapo-c520ws.json` and the 4 November note in the Home Gateway design.
  - [x] 1.2 Read, and list in the migration's header comment, the migration each function's latest form came from: `catalog.check_gateway_ways()` (`…068`), `catalog.check_action_entries()` (`…071`, check `…060`), `app.action_command(jsonb, jsonb)` (`…059`), `app.list_gateway_devices(bytea)` (`…057` or later), `app.set_capability_switch` (`…057`, for its member check). Confirm where `app.try_device_action` and `app.propose_device_action` set `command` and `stopping_condition`, and that nothing hashes `command` before the insert for a non-movement action.
  - [x] 1.3 Read `GatewayService.mergeDevice`, `checks` and `observe` in `apps/api/src/gateways.ts` and the observation parser they use. Write down whether an object `fact.value` is accepted today. Read `RtspOnvifDriver`, `claim_pass`, `_claim_one`, `make_reporter` and `post_checks` in `packages/gateway/animates_gateway.py`, and where `PgChannelRepository` gives a Mate its actions' settings.
  - [x] 1.4 Extend the classifier in its own module, `packages/domain/src/outcome-classifier.ts`, as the design's "The classifier" says. Change only what task 1.1 found missing: the `matches` form, its tolerance, the command's settings as input, and a match winning over a miss came with Classify outcomes and are used as they are; this story adds a device report whose values are named fields, the already-there rule and reason, and the cited Result_Observation. In the same commit, edit Classify outcomes from post-action evidence's `requirements.md` in place (Requirements 2.5, 5.4 and 5.6) and its `design.md`, saying which story changed them.
    - Notes (1.1): the classifier on the Classify outcomes build has the `matches` form with `tolerance` and `"{setting}"` placeholders (filled from `settings`, the stored command), and a matching reading wins. It has no cited Result_Observation beside the deciding reading, no already-there reason (a report whose `before` matched was dropped and the outcome fell to "Nothing showed whether it happened"), and refused a device report whose value is an object. The ONVIF element names are in `docs/devices/rtsp-onvif-pan-tilt.md`.
    - Notes (1.2): `catalog.check_gateway_ways()` latest in `…068`; `catalog.check_action_entries()` in `…071` (from `…060`); `app.action_command(jsonb, jsonb)` in `…060` (first `…059`); `app.list_gateway_devices(bytea)` in `…057`; `app.set_capability_switch` in `…057` (an administrator of the World, operation `action_approval`). `app.try_device_action` and `app.propose_device_action` (`…057`) set `command` and `stopping_condition` from `app.bounded_command`, which calls `app.action_command` with the first model by slug that names the capability; only a movement proposal carries a hash (`approved_command_sha256`), so a trigger may add fields to a look's command.
    - Notes (1.3): the observation parser (`parseControllerObservation`) accepts any object `fact`, so an object `fact.value` is accepted today and needs no change. `mergeDevice` puts an action feature in `controls` only for the `command:`, `operation:` and `set:` prefixes. `RtspOnvifDriver` has no `has_controls`, so `claim_pass` never claims for a camera today. `PgChannelRepository.crew` (through its private `#capabilities`) gives a Mate its device's capability definitions with their Action_Entries.
    - _Requirements: 8.1, 8.2, 8.4 to 8.7_
  - [x]* 1.5 Write the property tests, in the classifier's own property test file
    - **Property 1: A look is successful only when the Position read back matches**: over generated commands, before and after positions and tolerances, `successful` needs an after-reading after the claim within tolerance and a before-reading that did not match; acceptance or a still alone never gives it. The existing three properties hold for the new form.
    - **Validates: Requirements 8.4, 8.6, 8.7**
  - [x] 1.6 Write table tests beside the existing classifier tests: match; miss before and after `within`; already there; no after-reading; a placeholder the command lacks; a match after a miss; the cited still; and every existing table test unchanged.
    - _Requirements: 8.2 to 8.7_
  - [x] 1.7 Run the checks. Name in the report the test files that prove 1.5 and 1.6.
  - Proved by: the classifier's test and property test files, and `docs/devices/rtsp-onvif-pan-tilt.md` with the facts read.

- [x] 2. The database: the protocol, the entry, views, ranges and the trigger
  - [x] 2.1 Add the migration `1762100000072_steer_gateway_cameras.sql` (confirm the number first), with a `-- Down Migration` section that restores everything it replaced:
    - The `rtsp-onvif` row's features (`pan-tilt` reworded, `free-pan-tilt`, `position`) and its five new Protocol_Settings, version 1.
    - `catalog.check_gateway_ways()` as a copy of its latest form with the one rule: a way that maps `pan-tilt` or `free-pan-tilt` must map `position`.
    - `catalog.check_action_entries()` as a copy of its latest form with the `view` type (label only, no default, at most one, no `pan`, `tilt` or `preset` setting beside it), the `ownerRange` flag on number settings, and the `matches` form's rule (placeholders name a setting or a field a view fills; `tolerance` from 0 to 1), unless task 1.4 put the `matches` rule in the classifier's own migration.
    - `app.action_command(jsonb, jsonb)` as a copy of its latest form with the `view` branch.
    - `app.device_view` and `app.action_setting_range`, with row-level security enabled and forced, a select policy for the World's members, and a select grant to the runtime role.
    - `app.save_device_view`, `app.rename_device_view`, `app.remove_device_view`, `app.set_action_setting_range` and `app.record_camera_presets`, as the design says, each checking the caller may set the device's Control_Switch (or, for presets, the Gateway's scope) and the device's World.
    - The trigger `app.resolve_device_settings`, BEFORE INSERT on `app.action_record`, which does nothing for an action without a `view` or `ownerRange` setting.
    - `app.list_gateway_devices(bytea)` as a copy of its latest form with `views` and `ranges` added for a device that maps `pan-tilt`.
    - The C520WS model's three capability definitions, Action_Entries with `expect`, verbs and way, with `onvif.ptz-free` marked `sensitive`, and a `-- backfill` block that gives installed C520WS cameras the two new capabilities as unverified.
    - _Requirements: 1.1, 1.7, 1.8, 2.5, 3.1 to 3.8, 4.1, 4.2, 4.4, 4.5, 4.7, 5.1 to 5.3, 5.5, 5.6, 5.8, 8.3_
  - [x] 2.2 Update `packages/postgres/MIGRATIONS.md` with one entry, and `packages/postgres/src/migrations.test.ts` only where it asserts the list or the tables, listing each change in the pull request.
  - [x] 2.3 Add the repository functions the API needs in `packages/postgres/src/` (views, ranges, presets, and `views`, `ranges` and `lastOwnMoveAt` on the device detail the card reads), and the `view` variant and `ownerRange` flag on `ActionSettingEntry` in `packages/domain/src/action-entry.ts`.
    - _Requirements: 3.1, 3.2, 5.4, 9.1, 9.2_
  - [x]* 2.4 Write the property test
    - **Property 2 (database half): Nothing outside the owner's range or the saved views is ever stored**: over generated views, names, ranges and requested values, an action is stored only when its view is one of the device's and every `ownerRange` value is inside the range, and its stored command carries the view's Position.
    - **Validates: Requirements 4.4, 5.5, 5.6**
  - [x] 2.5 Write database integration tests in new files, with `POSTGRES_TEST_DATABASE_URL` set:
    - The registry accepts the C520WS entry and refuses: a `pan-tilt` way without `position`; a `view` setting with a default or choices, two of them, or one beside a `pan` setting; `ownerRange` on a choice; a `matches` placeholder that names nothing; a tolerance outside 0 to 1.
    - Views: saved from a still Observation with a Position and refused from one without; 21st view refused; a duplicate name refused regardless of case; renamed and removed; another World's device refused; a member who may not set the switch refused; another World's members cannot read them.
    - Presets: added with the camera's names, made unique; one already listed is updated; one gone is not removed; one with no Position is not added.
    - The trigger: a Look stores the view's pan, tilt and preset in `command` and `stopping_condition`; an unknown view is refused with the names; a Free_Look is refused with no range, outside it, and stored inside it; a Tuya, Tapo and Roomba action's command is unchanged.
    - The Control_Switch: a new camera's Look starts On and its Free_Look Off; both refused while Off, as for every action; approval follows the existing rules.
    - The device list carries views and ranges, and no secret.
    - The migration applies to a fresh database, and its Down section restores the earlier state in a rolled-back transaction.
    - Existing tenant-isolation, transaction-runner, Gateway-scope, Tuya, Tapo and classifier tests pass unchanged.
    - _Requirements: 1.7, 1.8, 3.1 to 3.8, 4.2, 4.4, 4.5, 4.7, 5.2, 5.3, 5.5, 5.6, 5.8, 10.2, 10.4, 10.5_
  - [x] 2.6 Run the checks. Run the migration on a freshly recreated throwaway database as well as on the existing one, and say which was done. Name in the report the test files that prove 2.4 and 2.5.
  - Proved by: `packages/postgres/src/steer-cameras.integration.test.ts`, `packages/postgres/src/steer-cameras.property.test.ts` and `packages/postgres/src/migrations.test.ts`.

- [x] 3. The API and the Channel
  - [x] 3.1 In `apps/api/src/gateways.ts`: `mergeDevice` puts `pan-tilt` and `free-pan-tilt` in `controls`; `checks` accepts an optional `presets` list for a device that maps `pan-tilt` and calls the presets function; `observe` accepts a `position` value of two numbers and a `forAction` string (only if task 1.3 found it refused today).
    - _Requirements: 1.4, 1.6, 2.2, 3.2, 3.3, 10.4_
  - [x] 3.2 Add the member routes for views and ranges, and `views`, `ranges` and `lastOwnMoveAt` to the device detail. Add `PAN_TILT_GATEWAY_VERSION` to `gateway-version.ts` and the "needs updating to turn the camera" state for a Pan_Tilt_Camera on an older Gateway.
    - _Requirements: 3.1, 3.4, 3.6, 5.4, 5.8, 9.1, 9.2, 10.3_
  - [x] 3.3 Where `PgChannelRepository` gives a Mate its actions, give a `view` setting the device's Saved_View names as its choices, or "no views saved yet", and an `ownerRange` setting the device's range, or "the owner has not set where it may look yet". Add nothing else about cameras to the prompt.
    - _Requirements: 4.3, 9.3_
  - [x] 3.4 Write the tests, in new files (`apps/api/src/steer-cameras.test.ts`, `apps/api/src/steer-cameras.integration.test.ts`):
    - A claim and a result for an assigned camera's Look work, and are refused for a device not assigned, a bad token and a bad id.
    - A turning capability's passing check stores its text and does not make it Available.
    - Presets in a checks report are stored; a malformed list is refused; a list for a camera without `pan-tilt` is refused.
    - A position Observation is accepted and one with a bad value refused.
    - The views and range routes, for the owner and refused for others.
    - A Mate's turn lists the views as choices, and says when there are none.
    - The Outcome_Line of a Look names it by its label, gives the classifier's reason and shows the still.
    - A camera on an older Gateway shows the update note.
    - The camera, Tuya and Tapo API tests pass unchanged.
    - _Requirements: 1.4, 1.6, 2.2, 3.2, 3.6, 4.3, 6.1, 8.8, 10.3, 10.4, 10.5_
  - [x] 3.5 Run the checks. Name in the report the test files that prove 3.4.
  - Proved by: `apps/api/src/steer-cameras.test.ts` and `apps/api/src/steer-cameras.integration.test.ts`.

- [x] 4. The Gateway program
  - [x] 4.1 In `RtspOnvifDriver`, for a device that maps a turning feature: the PTZ and Media calls the design lists, with the `tptz` and `trt` namespaces, under a per-device lock, and no call that writes a preset or a home position, changes the camera's patrol or tracking, or makes a continuous move; the three checks with no move; the presets in the checks report; the position loop with own-move detection and the routine interval; the Position in every still's details; and the view name in a position summary.
    - _Requirements: 1.2 to 1.5, 2.1 to 2.4, 2.6, 3.2, 3.3, 9.4, 10.1_
  - [x] 4.2 `has_controls`, `wants_action_id`, `background_actions`, and `run_action(command, action_id)` as the design's steps say: the refusals, the before read, one move, the wait, the after read, the still as the result with `answers_action`, the `position` Observation with `forAction`, the evidence in `response.evidence`, the outcome word always `inconclusive`, `uncertain` after a lost answer, and the Hold file. Motion detections kept in the event log and not reported while moving and for `settleSeconds` after.
    - _Requirements: 5.7, 6.1 to 6.10, 8.1_
  - [x] 4.3 The Hold: reads every 5 seconds while holding; an Own_Move ends it with no turn back; at its end one move to the Return_Position, a read, and the `position` Observation with `returnedAfter`; a chained look keeps the first Return_Position; a failed turn back is said and not retried; a restart deletes the Hold file and moves nothing; `stop()` cancels the timer without a move. Clamp a Hold to the device's `holdSeconds` and say so.
    - _Requirements: 7.1 to 7.7, 9.3_
  - [x] 4.4 Raise the program's version and update `packages/gateway/program-version.txt` by the repository's own rule, in the same commit, and set `PAN_TILT_GATEWAY_VERSION` to it.
    - _Requirements: 10.3_
  - [x]* 4.5 Write the property tests
    - **Property 2 (Gateway half): no move is sent for a command outside the camera's range, the owner's range in the device list, or the entry's settings**.
    - **Property 3: The camera never moves except for a claimed look and its turn back**: over generated runs of checks, reads, stills, looks, own moves and restarts against a fake camera, the only movement calls are one per claimed look and at most one turn back per Hold, none after a restart or an Own_Move, and none that writes a preset or changes the patrol.
    - **Validates: Requirements 1.3, 5.7, 6.2, 7.4, 7.6, 9.4**
  - [x] 4.6 Write the Gateway tests in `packages/gateway/test_animates_gateway.py` (new test classes; none of the existing tests change), with a fake ONVIF camera:
    - Checks: a camera with an absolute generic space passes; one without fails with words; one with no Position fails `position`; no move is sent.
    - The position loop: a change beyond the tolerance is sent, a smaller one is not, an own move is marked, the routine interval, the view name in the summary, the Position in a still's details.
    - A look by position and by preset: the evidence, the still with `answersAction`, the position with `forAction`, the outcome word; a refused move is `not_sent`; a lost answer is `uncertain`; a failed still keeps the evidence.
    - Refusals: an unmapped action, an extra key, a value outside -1 to 1, a Free_Look outside the device list's range.
    - Motion detections during a move and the settle time are logged and not reported; one after it is reported.
    - The Hold: the turn back at its end, a chained look, an Own_Move ending it with no turn back, a failed turn back, the clamp, a restart that moves nothing, a restart after a claim reported `uncertain` and never sent again.
    - Nothing sent or logged contains the camera's login (Property 4).
    - The camera tests for stills and motion, and the Tuya and Tapo tests, pass unchanged.
    - _Requirements: 1.2 to 1.5, 2.1 to 2.6, 5.7, 6.1 to 6.10, 7.1 to 7.7, 10.1, 10.2, 11.7_
  - [x] 4.7 Run the checks, including `npm run test:gateway`. Name in the report the test classes that prove 4.5 and 4.6.
  - Proved by: the classes added to `packages/gateway/test_animates_gateway.py`.

- [x] 5. Mission Control
  - [x] 5.1 On a Pan_Tilt_Camera's Device_Page (`DevicePage.tsx`): the Views section with each view's name, still, Position and source, Rename and Remove for the owner; "Save as a view" on each still that carries a Position; and "Where it may look" under the free-look row, with the current Position and the plain words for the numbers.
    - _Requirements: 3.1 to 3.6, 5.4, 5.8_
  - [x] 5.2 On the Device_Card (`MakerPages.tsx`): the "moves on its own" line while an Own_Move was read in the last 24 hours, the time of the last on the page, and the "needs updating to turn the camera" note with the update command.
    - _Requirements: 9.1, 9.2, 10.3_
  - [x] 5.3 Try it and the approval card: a choice of the device's views for a `view` setting, number fields bounded by the Owner_Range for an `ownerRange` setting, and the view's name and still, the Hold and "then turns back" on the approval card.
    - _Requirements: 4.6, 5.4_
  - [x] 5.4 Write the tests in new files (`apps/mission-control/src/steer-cameras.test.tsx`): the Views section and its owner-only controls; Save as a view only on a still with a Position; the range fields; each card note shown only when it should be; Try it for both actions; the approval card.
    - _Requirements: 3.1, 3.4, 3.6, 4.6, 5.4, 9.1, 9.2, 10.3_
  - [x] 5.5 Run the checks. Name in the report the test files that prove 5.4.
  - Proved by: `apps/mission-control/src/steer-cameras.test.tsx`.

- [x] 7. The test ladder (Requirement 12, added after the first live try on 23 November 2026)
  - [x] 7.1 Migration `1762100000077_camera_test_ladder.sql`: the `take-picture` feature, `rtsp.take-picture` on the C520WS and C200 with the backfill, and the copies of `app.try_device_action`, `app.resolve_device_settings` and `app.claim_device_action()` that let the owner's Try it skip the switch and the Owner_Range. `MIGRATIONS.md` in the same commit.
    - _Requirements: 12.1, 12.6_
  - [x] 7.2 The Gateway program 0.5.0: take-picture for any camera that maps it, the requester passed to the driver and the Owner_Range applied only to a Mate's action, and the first routine still as soon as the still check passes. `PAN_TILT_GATEWAY_VERSION` 0.5.0.
    - _Requirements: 12.2, 12.4, 12.5, 12.6, 12.8_
  - [x] 7.3 Mission Control's Try it: simplest first, switched-off actions listed, no range block, Free_Look starting a small step from where the camera points.
    - _Requirements: 12.7_
  - [x] 7.4 Tests for each, and the checks with the database tests on.

- [x] 8. No saved range is the whole range (Requirement 4.5, changed 24 November 2026)
  - [x] 8.1 Migration `1762100000079_free_look_full_range.sql`: copies of `app.owner_range_refusal` (072's) and `app.resolve_device_settings` (077's) in which no saved range means the entry's own. `MIGRATIONS.md` in the same commit.
    - _Requirements: 4.3, 4.5_
  - [x] 8.2 `entryForDevice` with no note for a setting with no range; the Gateway 0.5.1 with no refusal for it; `PAN_TILT_GATEWAY_VERSION` 0.5.1; "Where it may look" says the whole range is allowed until narrowed. The Gateway waits after a move until the camera gets there or stops, not for its IDLE.
    - _Requirements: 4.4, 4.5_
  - [x] 8.3 Tests for each, and the checks with the database tests on.

- [x] 6. Needs the owner: the live check, simplest test first
  - [x] 6.1 **Needs the owner.** Deploy, run the migrations on production by the usual command, and on the Gateway computer run `update`, then `status`, and confirm 0.5.1. Within a minute or two of the camera connecting, a first still appears on its page. (Done 23 and 24 November on the cottage iMac, now Gateway 0.5.4; both cameras send stills.)
  - [x] 6.2 **Needs the owner.** Try it → Take a picture, on each camera. Confirm the picture appears and the outcome is successful. (Done 24 November: Indoor cottage camera 00:24, Deck cam 08:58, both successful.)
  - [x] 6.3 **Needs the owner.** Try it → Free look with its starting values (a small step from where it points). Watch it turn a little, take a still, hold and turn back; the outcome is successful from the Position read back. Record which way each end of pan and tilt points, whether tilt moves, and the Position_Tolerance seen. (24 November: both cameras turned and read back within about 0.02; tilt moves, 1 is down. Left: which way each end of pan points.) Owner confirmed the rest on 24 November.
  - [x] 6.4 **Needs the owner.** Save a view from a picture, name it, and Try it → Look at it. Confirm it turns there, the still is from the view, and it turns back. (Done 24 November: Kitchen on the Indoor camera, The hill and Backyard on the Deck cam, each turned there and back.)
  - [x] 6.5 **Needs the owner.** Ask the camera's Mate in the Channel to look at the view. Confirm a Mate's Free_Look is still refused while its switch is Off, may point anywhere once it is On with no range saved, and stays inside a range once one is saved. (24 November: Mates' looks and views worked from the Channel. Left: refused with the switch Off, and kept inside a narrowed range.) Owner confirmed both on 24 November.
  - [x] 6.6 **Needs the owner.** With the Tapo patrol on, confirm the card says the camera moves on its own, and that a patrol move during a Hold ends it without a turn back. Confirm no motion detection is reported for the camera's own turns. (24 November: a patrol move during a hold ended it with no turn back, and no motion was reported for the camera's own turns. Left: the card's note.) Owner confirmed the card's note on 24 November.
  - [x] 6.7 **Needs the owner.** Confirm no part of the camera's login appears in the Gateway's log, the Device_Card, a command, or any request to Animates. (Done 24 November: no login value in the Gateway's log or camera events, and none on either card.)
  - [x] 6.8 Record the results in `docs/devices/rtsp-onvif-pan-tilt.md`, and change the story's line in `docs/epics/devices-and-bodies.md` to done with what the live check showed, once it is true. (Done 24 November 2026.)
