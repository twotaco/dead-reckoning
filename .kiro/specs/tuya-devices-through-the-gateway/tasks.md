# Implementation Plan: Tuya Devices Through the Gateway

## Overview

Tasks 1 to 5 build the whole story and need no Tuya account or hardware. The build runs one top-level group at a time, with a review after each. Every group from 1 to 5 ends with `npm run build`, `npm run lint`, `npm test` (with `POSTGRES_TEST_DATABASE_URL` forwarded on the command line from `~/dead-reckoning-test.env`, and the count of tests that ran reported, none skipped), and, where the Gateway program changed, `npm run test:gateway`. A group's checks must pass before the next starts.

Tasks 6 and 7 need the owner and are the last groups. Nothing in tasks 1 to 5 touches a Tuya account or a real device.

Before task 1, confirm the migration number: the next free number on `origin/main` and in every open story branch. Never edit an existing migration.

## Tasks

- [x] 1. The database: protocol, registry check, Control_Switch, and Gateway actions
  - [x] 1.1 Read the latest form of `app.bounded_command`, `app.try_device_action`, `app.propose_device_action` (every argument form), `app.claim_device_action`, `app.finish_device_action`, `app.validate_runtime_context`, `app.list_gateway_devices` and `catalog.check_gateway_ways`, and list in the migration's header comment which migration each came from.
  - [x] 1.2 Add one migration with a `-- Down Migration` section that restores each replaced function exactly as it was:
    - The `tuya-cloud` row in `catalog.connection_protocol`, with pattern features.
    - `catalog.check_gateway_ways` extended for pattern features, for `command` and `sensitive` on a capability definition, and for one command per capability name.
    - The `tuya-temperature-humidity` and `tuya-door-lock` ways changed to `tuya-cloud` ways reached by a gateway, and the new `tuya-smoke-alarm` model, with Controls only where the entry says so.
    - The door lock entry from `docs/devices/tuya-cloud.md`: unlock events by method, `alarm_lock`, `doorbell`, `hijack`, `unlock_request`, `battery_state` (not `residual_electricity`), and one sensitive remote-unlock Control through `operation:door-lock-remote-unlock`. `tuya.reading.lock-state` removed from the model and marked removed on installed devices (the existing "Front door"), and migration 13's lock-state event replaced by event triggers on the unlock, alarm, doorbell, duress and unlock-request capabilities. New capabilities start unverified.
    - `reports` (state or event) and the `operation:` feature in the registry check.
    - `app.provider_capability.owner_enabled`.
    - `app.set_capability_switch`.
    - `app.bounded_command` as `STABLE`, with the same result for the names it knows and a catalog lookup for a `command`.
    - `app.propose_device_action` (the longest form) and `app.try_device_action` with the `owner_enabled` refusal and the Gateway-or-board check. Approval decisions are not changed. Argument forms that wrap them are not changed.
    - `app.validate_runtime_context` allowing `action_claim` and `action_result` for a home Gateway only when `app.device_id` is set.
    - `app.list_gateway_devices` with the model's capability definitions added.
    - No row-level security policy is created, changed or dropped, except a narrow replacement of `action_record_update_home_gateway` if 1.3 shows it blocks claim or finish. If it does, keep the refusal of direct updates and say so in the PR.
    - _Requirements: 1.1, 1.2, 2.1 to 2.7, 6.1, 6.10, 7.1 to 7.7, 8.1 to 8.6_
  - [x] 1.3 Update `packages/postgres/MIGRATIONS.md` in the same commit, with one entry in the style of the others.
  - [x] 1.4 In `packages/postgres/src/world-setup-repository.ts`, set `owner_enabled` to false when a capability row is first created from a `sensitive` definition, and leave an existing row's values alone. Add repository methods for the Gateway's claim and finish, and for `set_capability_switch`.
    - _Requirements: 7.1, 7.3_
  - [x] 1.5 Database tests, in new files only (the migration test's table or function counts may be updated only where the spec replaces them, listed in the PR):
    - A Gateway claims and finishes an action for an assigned device, and is refused for an unassigned device, another World's, a reassigned one, and a removed one.
    - A board cannot claim a Gateway device's action, and a Gateway cannot claim a board device's.
    - `owner_enabled = false` refuses a proposal and Try it.
    - Approval of an enabled capability behaves as before: the existing approval tests pass unchanged.
    - `set_capability_switch` needs an administrator, and turning a capability Off expires its waiting actions.
    - The registry check accepts the three Tuya models and pattern features, and refuses each bad entry: a read mapped to a command, a Control with no value, an unknown pattern, two commands for one capability name, an operation the protocol does not declare.
    - The lock model has no lock-state capability, an existing lock device loses it and gains the new ones as unverified, and the remote unlock starts Off.
    - The recognition rules a board receives are the same before and after.
    - Existing controller, gateway-scope, tenant-isolation and transaction-runner tests pass unchanged.
    - The migration applies to a fresh database and its down migration restores the earlier state.
    - _Requirements: 2.3, 2.4, 6.1, 6.10, 7.2 to 7.6, 9.4, 9.5_
  - [x] 1.6 Run the checks. Name in the report the test files that prove 1.5.

- [x] 2. The API
  - [x] 2.1 In `apps/api/src/gateways.ts`: `GatewayService.claim` and `finish` under the Gateway's one-device scope, pattern matching in `mergeDevice`, Controls accepted by `checks` (and refused by `observe`), and a Control's check never making it Available.
    - _Requirements: 5.1 to 5.3, 6.1, 6.3, 6.4, 9.4_
  - [x] 2.2 The routes `POST /api/gateway/devices/:deviceId/actions/claim` and `POST /api/gateway/devices/:deviceId/actions/:actionId/result` in `apps/api/src/app.ts`, and the owner route `PUT /api/worlds/:environmentId/devices/:providerId/capabilities/:capability/switch`.
    - _Requirements: 6.1 to 6.4, 7.1_
  - [x] 2.3 Carry the Control_Switch, the capability's definitions and each Reading's time through the World view the page reads, with no login field anywhere.
    - _Requirements: 1.4, 4.6, 7.7_
  - [x] 2.4 API tests: the new routes and their one-device scope, an unauthenticated and a wrong-device call, no login or secret in the device list, pattern feature merging, a Control check leaving status as it is, a failed Control check marking it Unavailable, the owner route's role check, and every existing gateway API test passing unchanged.
    - _Requirements: 1.4, 5.3, 6.1, 7.1, 9.4_
  - [x] 2.5 Run the checks. Name the test files that prove 2.4.

- [x] 3. The Gateway program
  - [x] 3.1 `TuyaCloudDriver` in `packages/gateway/animates_gateway.py`, registered in `DRIVERS` as `("tuya-cloud", 1)`: signing, sign-in and renewal in memory, the capability list, reading with scale and unit, report time as source time, change and routine reporting, and checks with each failure message. `make_reporter` and `Outbox.enqueue` gain optional `value` and `source_time`, which the camera driver does not pass.
    - _Requirements: 1.6 to 1.8, 3.4, 4.1 to 4.5, 4.9, 4.10, 5.1, 5.2, 5.5_
  - [x] 3.2 Events and running actions: reading the Event_Log with a kept Read_Point; the claim loop, the check that the claimed command is exactly the registry's, the claim file, one send, one read-back (for remote unlock, `remote_no_dp_key` then `unlock_app` within about 15 seconds, else inconclusive with "did not reach the lock, which may be asleep"), and the result as successful, inconclusive or not sent. A restart reports an unreported claim as uncertain and never sends it again.
    - _Requirements: 4.11 to 4.13, 6.3 to 6.9_
  - [x] 3.3 `login` for the Tuya fields, with the secret hidden and one project's login offered again for the next device, and `tuya-codes` printing the device's capability list. `SECRETS` and `redact()` cover every Tuya value and token. Raise the program's version.
    - _Requirements: 1.2 to 1.5, 3.1 to 3.3, 9.3_
  - [x] 3.4 Tests in `packages/gateway/test_animates_gateway.py`, with a fake clock and a fake Tuya cloud and no network:
    - The signature against a known vector.
    - Scaling, and reporting only new, changed or routine values.
    - The device's report time becoming the source time, and the unknown-time note.
    - Each failure message, with the login absent from it and from the log.
    - A claimed action sending exactly the registry's command and refusing any other.
    - Query parameters sorted in the signed path.
    - Events read from the Event_Log since the Read_Point: each sent with its own time even when the value repeats, the Read_Point kept across a restart, nothing missed or sent twice, and the look-back bound.
    - The device list's local key, address and location absent from every request, log line and `tuya-codes` output.
    - Remote unlock sent only as the fixed operation, successful only after `remote_no_dp_key` then `unlock_app` dated after it, inconclusive with "did not reach the lock, which may be asleep" after about 15 seconds, and Tuya's success answer never taken as the outcome.
    - Success only when the new reading shows the change, inconclusive otherwise, and a refused command as not sent.
    - The claim file preventing a second send after a restart.
    - Reusing one project's login for a second device.
    - `tuya-codes` sending nothing to the device.
    - Every existing camera test passing unchanged.
    - _Requirements: 1.3 to 1.8, 3.1 to 3.4, 4.2 to 4.5, 4.9, 6.3 to 6.8_
  - [x] 3.5 Run the checks, including `npm run test:gateway`. Name the tests that prove 3.4.

- [x] 4. What the owner and the Mates see
  - [x] 4.1 In `packages/application/src/channel.ts`, write each reading's age into the lines a Mate is given, mark an old Tuya reading as old, and make `evaluateTrigger` ignore a reading marked old.
    - _Requirements: 4.6, 4.7_
  - [x] 4.2 In Mission Control: the Tuya steps on the card, the lock card's note that remote unlock works only while someone is at the lock, Reading_Age and "old", the Control_Switch row, and Try it for a Tuya Control from the capability's own summary.
    - _Requirements: 1.9, 4.6, 4.7, 7.7_
  - [x] 4.3 In the "Add a device model" form: choose `tuya-cloud`, map pattern features, and write and mark a Control. The existing proposal path is the only way in.
    - _Requirements: 2.6, 2.8, 2.9_
  - [x] 4.4 Tests: age wording and an old reading not waking anyone; the Tuya steps; the lock note; the Control_Switch row; the form's pattern features and Control; a Gateway that does not speak `tuya-cloud` showing the update command; every existing Mission Control and application test passing unchanged.
    - _Requirements: 1.9, 2.7, 4.6, 4.7, 7.7, 9.2_
  - [x] 4.5 Run the checks. Name the tests that prove 4.4.

- [x] 5. Close the story's records
  - [x] 5.1 Tick tasks 1 to 4 here, set the story's line in `docs/epics/devices-and-bodies.md` to in progress while tasks 6 and 7 are open, and write in the PR the list of every table, column, function, file, setting, endpoint and command added or relied on, existing or new.
  - [x] 5.2 Run the checks once more on the merged result, with `npm run build` before `npm test`, and report the full test count with the database tests included.

- [x] 6. The owner migrates and deploys (needs the owner)
  - Apply the migration to the real database, and deploy the build.
  - Put the new Gateway program on the home computer with the Gateway's update command.
  - Done by the owner by 20 November 2026: production runs the follow-ups (pull requests 94 and 95), migration 061 is applied, and the Study Mac runs Gateway 0.2.2.
  - _Requirements: 9.3_

- [x] 7. Live check on the owner's own Tuya devices (needs the owner)
  - [x] Create a Tuya developer account and cloud project, link the Smart Life account, and note the Data_Center, Access_ID and Access_Secret. Tuya's free trial must be renewed every few months. (Done for the lock on 20 November.)
  - [x] Add the three devices in Mission Control and assign them to the Gateway. Enter each device's login on the home computer, and run `tuya-codes` for each. (All three done on 20 November. The sensor's login reused the Front door's Tuya project.)
  - [x] Record each device's real Status_Codes and Command_Codes, and correct the registry entries where they differ from what shipped (one small follow-up change, not a code change). (Lock and sensor: `tuya-codes` matched the registry entry, no correction needed. Smoke alarm: its codes match migration 061, the correction made after the first read.)
  - [x] Sensor: confirm a Reading with its real age, and that a Sleepy_Device's old reading is called old. ("Humidity sensor", model wsdcg TH08CBU. After Gateway 0.2.2, readings carry their real time from the report log: reported 18:19, received 18:35, shown as minutes old. Before the fix they carried the pairing time from 18 November. Checks confirmed, now Available. The smoke alarm's old reading is also called old: see the next item.)
  - [x] Alarm: confirm its state. ("Smokey", category `ywbj`. State normal, smoke level 0.0, battery high and 100 %. Mute shows Off, as a sensitive control. Its last report was at 14:37, when its test button woke it, so its card correctly says "old reading". The test button sends no alarm event, only a wake-up report.)
  - [ ] Alarm, mute Control: **Not run.** The mute only acts on a sounding alarm, and the owner will not create smoke. The model has no test command.
  - [ ] Lock, keypad code: unlock with the owner's temporary keypad code and confirm an `unlock_temporary` event with its time. **Unverified**: a keypad code arrived as `unlock_password` (member 1), because the owner's code is reported as a password. Do not test the doorbell: this lock has no doorbell key.
  - [x] Lock, remote unlock: turn the remote unlock on, wake the keypad by hand just before, and confirm one approved remote unlock. Also try once with the keypad asleep and confirm the honest inconclusive "did not reach the lock, which may be asleep". (Both confirmed on 20 November; see `docs/devices/tuya-cloud.md`.)
  - [x] Confirm member numbers appear only as World data, not in the registry. (No registry entry holds one; they appear only in the World's observations.)
  - [x] Confirm no part of the Tuya login appears in the Gateway's log, the Device_Card or any request to Animates. (Checked on 20 November: the Gateway log holds no Access ID, secret or device id, and the device cards and the MCP output show none.)
  - Moved, not blocking: every gateway device's card shows "Not connected" and asks "Looks right" again. The story Tidy device cards in `docs/epics/devices-and-bodies.md` owns it.
  - _Requirements: 10.1 to 10.4_
