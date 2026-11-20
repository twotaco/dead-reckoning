# Implementation Plan: Tidy Device Cards

## Overview

Tasks 1 to 5 build the whole story and need no hardware, no deploy and no live account. The build runs in one go, with a review after each top-level group. Every group from 1 to 5 ends with `npm run build`, `npm run lint` and `npm test`, with `POSTGRES_TEST_DATABASE_URL` forwarded on the command line from `~/dead-reckoning-test.env` (sourcing the file alone has not been enough in a worker's shell), and it reports the count of tests that ran, with none skipped. Where the Gateway program changed it also runs `npm run test:gateway`. A group's checks must pass before the next group starts.

Task 6 needs the owner and is the last group. Nothing in tasks 1 to 5 touches production or a real device.

Rules that hold for every group:

- Before task 1, confirm the migration number: the next free number on `origin/main` and in every open story branch. It is 1762100000062 at the time of writing. Add one migration. Never edit an existing one. Update `packages/postgres/MIGRATIONS.md` in the same commit.
- Never weaken or replace a row-level security policy, and add no grant on a table.
- Do not change an existing test unless this story replaces the behaviour it checks. The only one is `apps/api/src/controllers.test.ts` line 41, replaced by Requirement 2.1. List it in the pull request with that requirement. The tenant-isolation and transaction-runner tests, and the Tuya, Gateway and bounded movement tests pass unchanged. If any other test fails, stop and ask.
- Before the pull request is updated, run `git fetch origin` and merge `origin/main`.

## Tasks

- [x] 1. The database: hidden senses, the registry check, and the lock's groups
  - [x] 1.1 Read the latest form of `app.set_capability_switch` (`...057`), `catalog.check_action_entries` (the V2 migration `...059`), and the `tuya-door-lock` capability definitions (`...057`, `...061`). Note the doorbell and duress capability names. List in the migration's header comment which migration each came from.
  - [x] 1.2 Add the migration `1762100000062_tidy_device_cards.sql`, with a `-- Down Migration` section that removes what it added and restores the lock's definitions exactly as they were:
    - `app.provider_capability.hidden_by_owner boolean NOT NULL DEFAULT false`, with a comment.
    - `app.set_capability_hidden(target_environment_id, target_provider_id, capability_name, hidden)`, like `app.set_capability_switch`: owner only, `kind = 'read'` only, a plain error for anything else, `REVOKE ... FROM PUBLIC`, `GRANT EXECUTE ... TO dead_reckoning_runtime`.
    - `catalog.check_card_entries`, a trigger on `catalog.device_model.capability_definitions` that refuses a malformed `card` object with a plain message for each rule in the design, and accepts a definition with none.
    - The `card` objects on the `tuya-door-lock` model in the design's table.
    - _Requirements: 4.1, 4.2, 4.7, 5.1, 5.5, 5.6, 5.7, 6.3_
  - [x] 1.3 Update `packages/postgres/MIGRATIONS.md` with one entry, and update `packages/postgres/src/migrations.test.ts` only where it asserts the list or the columns, listing each change.
  - [x]* 1.4 Write the property test
    - **Property 1: A definition with no `card` is always accepted, and a `card` with a non-boolean `more` or a non-slug `group` is always refused**
    - **Validates: Requirements 4.1, 4.2**
  - [x] 1.5 Write database integration tests with `POSTGRES_TEST_DATABASE_URL` set:
    - The registry check accepts none and refuses each malformed form, with its message.
    - The lock model carries the groups; the doorbell, duress and unlock request are `more`.
    - `app.set_capability_hidden`: the owner hides and shows a read capability; a physical action, a missing name, another device and another World are refused; a member who is not the owner is refused; a new board report does not clear it.
    - Running the Down section in a rolled-back transaction restores the lock's definitions.
    - The existing row-level security and tenant-isolation tests pass.
    - _Requirements: 4.1, 4.2, 4.7, 5.1, 5.5, 5.6, 5.7_
  - [x] 1.6 Run the checks. Run the migration on a freshly recreated throwaway database as well as on the existing one, and say which was done. Ask the owner to drop a database; never run a drop from a shell.
  - Proved by: the property test in `packages/postgres/src/tidy-device-cards.property.test.ts`, the integration tests in `packages/postgres/src/tidy-device-cards.integration.test.ts`, and `packages/postgres/src/migrations.test.ts`.

- [x] 2. Checks: the signature, direct status, and reasons
  - [x] 2.1 In `apps/api/src/controllers.ts`, build the signature from each part's way, model or candidates, and description for an unknown part, with no checks. Accept `reason` on a check only when it is `unreachable` or `login`. Add `reason?` to `InventoryPart.checks` in `packages/postgres/src/controller-repository.ts`. Change `apps/api/src/controllers.test.ts` line 41 as the design says, and list it in the pull request.
  - [x] 2.2 In `packages/postgres/src/world-setup-repository.ts`, move the rule `confirmFound` applies to a check into one function that `confirmFound` and `ControllerRepository.report` both call. A check with reason `unreachable` changes nothing. A Gateway device's passing physical action records the result only. Add the call to `report`, after the inventory row is written.
    - Built as the definer function `app.apply_device_checks` in migration `1762100000063_apply_device_checks.sql`: a board's principal may not write capability rows under their policies, so both calls go through it. The spec said one migration; this is the second.
  - [x] 2.3 In `packages/gateway/animates_gateway.py`, put `reason` on each failed check as the design says (Tuya `login`, `network`, `token`, `ended`, offline; the camera's login and connection errors), in `post_checks`. A check for a feature the device did not report has none. Bump nothing else; the program version is changed only if the repository's rule for a changed Gateway program says so, and then in the same commit.
  - [x]* 2.4 Write the property test
    - **Property 2: The signature is the same for any two reports with the same parts, whatever their checks say, and differs when a part's model, way, or presence differs**
    - **Validates: Requirements 2.1 to 2.3**
  - [x] 2.5 Write the tests:
    - Signature: a flaky check does not change it; a part added, removed or another model does.
    - Database: `confirmed_at` is kept after a report whose checks differ and cleared after a part changes. A pass sets `available`, a fail `unavailable`, `unreachable` changes nothing. A Gateway action's pass records its result without `available`. `confirmFound` still adds capabilities and applies the checks to them. A Gateway device's checks are applied without "Looks right".
    - `npm run test:gateway`: a refused login gives `login`, an unreachable cloud gives `unreachable`, a missing status code gives no reason.
    - The existing Gateway, Tuya, board and tenant-isolation tests pass unchanged.
    - _Requirements: 2.1 to 2.9, 3.1, 6.2_
  - [x] 2.6 Run the checks, including `npm run test:gateway`.
  - Proved by: `apps/api/src/controllers.test.ts`, `packages/postgres/src/tidy-device-cards.integration.test.ts`, `apps/api/src/tidy-device-cards.property.test.ts`, and `packages/gateway/test_animates_gateway.py`.

- [x] 3. The snapshot, the Channel, and the routes
  - [x] 3.1 Find every place a Mate is given a capability or a reading: `#capabilities`, `#latest`, `sharedReadings`, the unreported-readings read, and `routing` in `packages/postgres/src/channel-repository.ts`, and anything in `apps/api/src/channel-work.ts` that reads a capability without them. List them in the PR. Skip a Hidden_Sense in each.
  - [x] 3.2 In `apps/api/src/animates-world.ts`, add a `connected` value for each device (a Gateway device: its Gateway online and its last round has a passing check; a board's device as today), use it for each capability's status and detail, and send it with the device. Send `card`, `hidden` and `latestValue` on each capability. `projectFound` gives `needsConfirming: false` for a device with a Gateway, and each check carries `reason`. Read `hidden_by_owner` and the latest `fact->>'value'` in `packages/postgres/src/world-repository.ts`.
  - [x] 3.3 Add `WorldSetupRepository.setCapabilityHidden`, the `setCapabilityHidden` call in `apps/api/src/user-worlds.ts`, and the route `PUT /api/worlds/:environmentId/devices/:providerId/capabilities/:name/hidden` in `apps/api/src/app.ts`, written as the switch route is, with `{ hidden: boolean }`.
  - [x]* 3.4 Write the property test
    - **Property 3: No Mate is ever given a Hidden_Sense, as an ability, a trigger, a latest reading or an unreported reading**
    - **Validates: Requirements 5.3**
  - [x] 3.5 Write the tests:
    - The projection, with a fixed clock: Gateway device online with a pass, online with only failures, offline, never checked; a board's device unchanged; the same fixture gives the same answer as the card's `lastReachable`.
    - Channel: a hidden event does not wake a Mate and is not an ability, a latest reading or an unreported reading; its Observation is stored; showing it again gives it back; each event of the lock is still its own capability for the Mates.
    - The route: owner only, a physical action refused, another World refused.
    - Existing `animates-world`, Channel, switch and tenant-isolation tests pass unchanged.
    - _Requirements: 1.1 to 1.5, 2.4, 4.6, 5.1 to 5.8_
  - [x] 3.6 Run the checks.
    - The projection and route tests are in `apps/api/src/tidy-device-cards.test.ts`, and the Channel tests in `packages/postgres/src/tidy-device-cards.integration.test.ts`. `animates-world.test.ts` is unchanged.
  - Proved by: `apps/api/src/animates-world.test.ts`, `apps/api/src/tidy-device-cards.integration.test.ts`, `packages/postgres/src/tidy-device-cards.integration.test.ts`, and the property test in `apps/api/src/tidy-device-cards.property.test.ts`.

- [x] 4. The card
  - [x] 4.1 In `apps/mission-control/src/Platform.tsx`, add `connected`, and `card`, `hidden`, `latestValue` on a capability, and `reason` on a check, to the types.
  - [x] 4.2 Add the pure function `cardRows(capabilities)` and draw it in `DeviceCard` in `apps/mission-control/src/MakerPages.tsx`: plain rows, Group_Rows, the More_List, and the folded "Hidden senses" line with "Show". Each shown plain and grouped sense has a "Hide" control for a read capability that calls the new route. A Control gets none.
  - [x] 4.3 In `apps/mission-control/src/Gateways.tsx`, add `needsLogin(device)` and use it in `GatewayReach` for the login command and the "Enter its login again" fold, and in `DeviceCard` for `TuyaSteps`. A Gateway device is never offered `FoundPanel`.
  - [x]* 4.4 Write the property test
    - **Property 4: In `cardRows`, every shown sense appears exactly once, and no hidden sense appears**
    - **Validates: Requirements 4.3, 4.5, 5.2, 5.8**
  - [x] 4.5 Write the component tests:
    - A connected Gateway device shows each capability's own status.
    - No login help with a passing or `unreachable` round; the help with no round and with a `login` round. The existing test "says which gateway reaches it and asks for its login with one command" in `Gateways.test.tsx` passes unchanged (its device has no round).
    - The lock shows Unlocks as "by password, member 1", Alarms, the battery and the remote unlock, and the doorbell, duress and unlock request under More. A group with no event says "Nothing reported yet". A camera-shaped entry groups too.
    - Hiding the doorbell moves it to Hidden senses; "Show" brings it back.
    - A Gateway device shows no "Looks right"; a board whose checks changed but whose parts did not shows none; a board whose parts changed does.
    - _Requirements: 1.2, 1.3, 2.3, 2.4, 3.2 to 3.4, 4.3 to 4.5, 4.8, 5.2_
  - [x] 4.6 Run the checks.
    - `cardRows` is in `apps/mission-control/src/card-rows.ts`. The component and property tests are in `apps/mission-control/src/tidy-device-cards.test.tsx`; `Gateways.test.tsx` and `TuyaDevices.test.tsx` are unchanged.
  - Proved by: `apps/mission-control/src/Gateways.test.tsx`, `apps/mission-control/src/TuyaDevices.test.tsx`, `apps/mission-control/src/tidy-device-cards.test.tsx`, and the property test in the same folder.

- [x] 5. Close the story in the docs
  - [x] 5.1 Set the story's line in `docs/epics/devices-and-bodies.md` to done. The edits to Tuya Requirement 5.4 and Home gateway Requirement 3.3 are already in the spec pull request; check they still match what was built, and change them only if the build differs.
  - [x] 5.2 Run the checks. If only Markdown changed in this group, say they were skipped for it.
  - Proved by: a diff showing only those lines changed.

- [x] 6. Owner: look at it on the real devices (needs the owner)
  - [x] 6.1 Deploy the story, as the owner does for any story. This step is the owner's.
    - Result: done. Production runs the story, deployed at 22:44, with migrations 062 and 063 applied. The Study Mac runs gateway 0.2.4.
  - [x] 6.2 Open the front door lock's card with the gateway online. Check it says connected, shows Unlocks and Alarms, and shows no login help. Hide the doorbell and check it leaves the card, then show it again.
    - Result: the Front door says connected and shows Unlocks ("by password, member 1") and Alarms, with More (3) and no login help. Hiding the doorbell moved it to Hidden senses, and Show brought it back. The owner confirmed.
  - [x] 6.3 Open Moulder's card, press "Looks right" if asked, and check a failed camera still does not ask again on the next report.
    - Result: Moulder's card no longer shows "Looks right" after its reports. The owner confirmed from the page.
  - [x] 6.4 Turn the gateway off and check the lock's card shows "Not connected", and that its login help does not appear.
    - Result: the gateway was stopped from 23:42 to 00:19. The cards for Front door, Smokey and Humidity sensor showed "Gateway offline · offline since 40 min ago" and "Not connected" on every line, with no login help. The cards recovered after the restart.
  - [x] 6.5 Record what the owner saw
    - Everything in 6.1 to 6.4 was done on the owner's devices on 20 and 21 November 2026. Nothing was left undone.
    - Also seen: after the gateway update, Smokey's senses became Available from its checks, with no "Looks right". Its mute stays unverified, because it has never been tried. Remote unlock stayed Available. The cottage gateway's devices show "A newer gateway program is available. Yamanakako iMac runs 0.2.1" (Home gateway 9.10).
  - _Requirements: 1, 2, 3, 4, 5_
