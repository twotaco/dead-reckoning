# Implementation Plan: Device Cards at a Glance

## Overview

Tasks 1 to 6 build the whole story and need no hardware, no deploy and no live account. The build runs in one go, with a review after each top-level group. Every group from 1 to 6 ends with `npm run build`, `npm run lint` and `npm test`, with `POSTGRES_TEST_DATABASE_URL` forwarded on the command line from `~/dead-reckoning-test.env` (sourcing the file alone has not been enough in a worker's shell), and it reports the count of tests that ran, with none skipped. A group's checks must pass before the next group starts.

Task 7 needs the owner and is the last group. Nothing in tasks 1 to 6 touches production or a real device.

Rules that hold for every group:

- **Base first.** This story reads the `verbs` that Find a device model adds (migration `1762100000066`, `VERBS` in `apps/mission-control/src/registry-find.ts`). Before task 1, run `git fetch origin` and confirm that story's build is merged into `origin/main`, and that Mates choose when to speak group 11 (migration `...065`) is merged. If either is not, stop and ask. Do not build on a stale base.
- Before task 1, confirm the migration number: the next free number on `origin/main` and in every open story branch. It is 1762100000067 at the time of writing. Add one migration. Never edit an existing one. Update `packages/postgres/MIGRATIONS.md` in the same commit, and give the migration a `-- Down Migration` section.
- Never weaken or replace a row-level security policy, and add no grant on a table.
- Do not change an existing test unless this story replaces the behaviour it checks. Those are the Tidy device cards tests of Requirement 5 (hide links, "Hidden senses") in `apps/mission-control/src/tidy-device-cards.test.tsx` and `packages/postgres/src/tidy-device-cards.integration.test.ts`, any card test that checks the board line, the Gateway line or the long capability list, and any Return safety or bounded movement component test that asserts the old Allowed, In force and Yours table or where the "Let its Mate propose short moves" checkbox is drawn (its requests, validation and saving stay tested unchanged). List each in the pull request with the requirement that replaces it. The tenant-isolation and transaction-runner tests, and the Tuya, Gateway, Safe Return Home and bounded movement tests pass unchanged. If any other test fails, stop and ask.
- Before the pull request is updated, run `git fetch origin` and merge `origin/main`.

## Tasks

- [x] 1. The database: one Use_State
  - [x] 1.1 Read the latest form of `app.set_capability_switch` (`...057`), `app.set_capability_hidden` (`...062`), `app.apply_device_checks` (`...063`), the Channel's filters in `packages/postgres/src/channel-repository.ts` (the `hidden_by_owner` matches near lines 460, 575, 607 and 628) and the match in `episode-repository.ts` near line 105. List in the migration's header comment which migration each function came from.
  - [x] 1.2 Add the migration `1762100000067_device_cards_at_a_glance.sql`:
    - `app.set_capability_use(target_environment_id, target_provider_id, capability_name, use)` as the design says: owner only, three allowed values, a plain error for anything else, both columns set, waiting unclaimed actions for that capability expired when the result is not In use, `REVOKE ... FROM PUBLIC`, `GRANT EXECUTE ... TO dead_reckoning_runtime`.
    - `app.apply_device_checks` replaced as a copy of `...063` that skips a capability with `hidden_by_owner`, and nothing else changed.
    - Down: drop `app.set_capability_use`, and restore `app.apply_device_checks` exactly as `...063` has it.
    - _Requirements: 7.1, 7.2, 7.4, 7.6, 7.9, 7.10, 9.3_
  - [x] 1.3 Change the Channel's capability read to `NOT c.hidden_by_owner AND (c.kind NOT IN ('read', 'query') OR c.owner_enabled)`, and make the observation filters and `episode-repository.ts` also match a read capability with `owner_enabled` false, so a Not using sense is given to no Mate as an ability, trigger, latest reading or unreported reading. Observations are still stored.
    - _Requirements: 7.3, 7.6_
  - [x] 1.4 Update `packages/postgres/MIGRATIONS.md` with one entry, and `packages/postgres/src/migrations.test.ts` only where it asserts a list this migration changes, listing each change.
  - [x]* 1.5 Write the property test in `packages/postgres/src/device-cards-at-a-glance.property.test.ts`
    - **Property 1: For any capability and any sequence of Use_States, the two columns always read back as exactly one of the three states in the design's table**
    - **Validates: Requirements 7.1, 7.2**
  - [x] 1.6 Write database integration tests in `packages/postgres/src/device-cards-at-a-glance.integration.test.ts`, with `POSTGRES_TEST_DATABASE_URL` set:
    - The owner sets each state on a sense and on an action and reads it back.
    - A member who is not the owner, another device, another World and a missing capability are refused, with the plain message.
    - Setting an action Not using or Not on this device expires its waiting, unclaimed actions; setting it In use does not bring them back.
    - A Not using sense is absent from a Mate's abilities, triggers, latest readings and unreported readings, its Observation is still stored, and a Not on this device sense is the same.
    - A Not on this device capability is not changed by a Check_Round that names it; a Not using one is.
    - The state survives a new board report.
    - Running the Down section in a rolled-back transaction restores `app.apply_device_checks`.
    - The existing row-level security and tenant-isolation tests pass.
    - _Requirements: 7.3, 7.4, 7.6, 7.8, 7.9, 7.10_
  - [x] 1.7 Run the checks. Run the migration on a freshly recreated throwaway database as well as on the existing one, and say which was done. Ask the owner to drop a database; never run a drop from a shell.
  - Proved by: `packages/postgres/src/device-cards-at-a-glance.property.test.ts`, `packages/postgres/src/device-cards-at-a-glance.integration.test.ts`, `packages/postgres/src/migrations.test.ts`, and the unchanged tenant-isolation tests.

- [x] 2. The API: the route, `use` and `verbs`
  - [x] 2.1 Add `WorldSetupRepository.setCapabilityUse` in `packages/postgres/src/world-setup-repository.ts` and the route `PUT /api/worlds/:environmentId/devices/:providerId/capabilities/:name/use` with `{ use }` in `apps/api/src/app.ts` and `apps/api/src/user-worlds.ts`, written like the switch and hidden routes beside it. A value that is not one of the three is refused with a plain message.
    - _Requirements: 7.1, 7.10_
  - [x] 2.2 In `apps/api/src/animates-world.ts` `projectDevice`, send `use` (`in_use`, `not_using`, `not_on_device`, from `hidden` first, then `enabled`) and `verbs` (from the registry definition, none when absent) on each capability. Keep `enabled` and `hidden`. Add both fields to the web app's `WorldView` capability type in `apps/mission-control/src/Platform.tsx`.
    - _Requirements: 3.2, 3.5, 7.2, 7.11_
  - [x] 2.3 Write tests in `apps/api/src/device-cards-at-a-glance.test.ts`: the route sets and reads back each state, refuses a non-owner and a bad value, and does not reveal another World's device; the snapshot carries `use` and `verbs`; a hidden sense from before this story reads `not_on_device`; a sensitive action reads `not_using`.
  - [x] 2.4 Run the checks.
  - Proved by: `apps/api/src/device-cards-at-a-glance.test.ts`, and the unchanged API tests for the switch and hidden routes.

- [x] 3. The summary, as pure functions
  - [x] 3.1 Add `apps/mission-control/src/device-summary.ts` with `useOf`, `cardSummary(device, now)` and `isDefaultLimits(settings)`, as the design says. Import `VERBS` from `registry-find.ts`. Name no device, model or capability.
    - _Requirements: 1.2 to 1.6, 3.2 to 3.5, 4.1 to 4.4, 8.3, 8.4_
  - [x]* 3.2 Write the property tests in `apps/mission-control/src/device-summary.property.test.ts`
    - **Property 2: `allowed <= actions <= all` and `tested <= all` for any capability list**
    - **Property 3: The chips are the distinct verbs of In use capabilities, in `VERBS` order, and a Not using or Not on this device capability adds none**
    - **Property 4: The Status_Line depends only on paused, connected and the newest time**
    - **Property 5: The last event is never a reading from a capability with no verbs or one that is Not on this device**
    - **Validates: Requirements 1.2 to 1.5, 3.2 to 3.4, 4.1, 4.2, 4.4**
  - [x] 3.3 Write unit tests in `apps/mission-control/src/device-summary.test.ts` for each Status_Line, the Count_Line with no actions and with none at all, the last-event line (action newer than a reading, reading newer, neither, a battery reading newer than both left out, a Not on this device reading left out, a Not using reading kept), and a device whose registry entry has no verbs.
  - [x] 3.4 Run the checks.
  - Proved by: `apps/mission-control/src/device-summary.property.test.ts` and `apps/mission-control/src/device-summary.test.ts`.

- [x] 4. The card
  - [x] 4.1 Export `MissedReturnAlert` from `apps/mission-control/src/ReturnSafety.tsx` as the alert block `ReturnSafetyPanel` draws, and make `ReturnSafetyPanel` use it, with the text unchanged. Add `DeviceAlerts` (the same `return-policy` request, only the alert), and the login line from `needsLogin`. No offline line: the Status_Line says it.
    - _Requirements: 2.1 to 2.5_
  - [x] 4.2 Rebuild `DeviceCard` in `apps/mission-control/src/MakerPages.tsx` as the summary: Alert_Strip, icon, name and model, Status_Line, the Mate or "Shared tool", Verb_Chips, Count_Line, the last-event line, and Try it, Send home and Open. Remove from the card the board line, the Gateway lines, the capability list and its Hide links, the safety sections and the Edit, Pause, More and Remove buttons. Keep Try it's and Send home's reasons; hide Send home when its action is Not on this device and show it unavailable with "Switched off" when it is Not using. Draw the card only for a Member; the public World page keeps its Mate cards. A card that needs the owner (a held board, a part to confirm, a waiting connect line) says "Needs you: open it" in the strip.
    - _Requirements: 1.1, 1.7, 2, 3, 4, 5.1 to 5.3, 5.6, 5.7, 7.11_
  - [x] 4.3 Write component tests in `apps/mission-control/src/device-cards-at-a-glance.test.tsx`: the card shows only the summary and the three buttons; a missed return shows the strip first; a login refusal shows its link; an offline device has no strip line; no Hide link, board line or Gateway line is drawn; Send home is hidden or switched off by its action's state; a public visitor sees Mate cards and no Device_Card; Not using and Not on this device capabilities add no chip; a viewer who is not the owner sees no changing button. Update `apps/mission-control/src/tidy-device-cards.test.tsx` and any card test only where the design says, listing each.
  - [x] 4.4 Run the checks.
  - Proved by: `apps/mission-control/src/device-cards-at-a-glance.test.tsx`, `apps/mission-control/src/ReturnSafety.test.tsx` unchanged, and the updated tests listed in the pull request.

- [x] 5. The device page, and Advanced
  - [x] 5.1 In `apps/mission-control/src/Platform.tsx`, add `DEVICE_PAGE`, `deviceAddress`, the `Route` form and the `routeFor` match, and show `DevicePage` for it inside the World page's frame, so it wears the World's skin, backdrop and top bar. Open on the card links to the page with `navigate`.
    - _Requirements: 5.5, 6.9_
  - [x] 5.2 Add `apps/mission-control/src/DevicePage.tsx` with the back link and the five sections in order, using only the World template's classes and tokens. Move the Edit form, connect line, held-board and Found panels, Pause or Resume, Reconnect board, Detach, Remove and Give it a character onto it, unchanged in behaviour. Export from `MakerPages.tsx` the pieces it reuses.
    - _Requirements: 5.4, 6.1, 6.4, 6.5, 6.9_
  - [x] 5.3 What it can do: `cardRows` over capabilities that are not Not on this device, one Use_Switch on every row (the Control_Switch on an action, "Its Mates notice this" on a sense), and a menu with the one choice "This device doesn't have it". Both call the `use` route. Move Bounded movement's "Let its Mate propose short moves" here, beside the movement capability, unchanged in behaviour.
    - _Requirements: 6.2, 6.3, 6.8, 7.1, 7.4, 7.5, 7.7, 7.8_
  - [x] 5.4 Advanced: a closed fold with the safety limits ("Using safe defaults" and Change limits, or the changed limits; one labelled field per limit with its unit and its range and default as a hint; "Waiting for the device: N now" only when the value in force differs; the three-column table removed), each capability's technical name, and the Not on this device list with Put back. Move the Return safety and Bounded movement status lines to Activity and checks. Keep both panels' requests, validation and save buttons. Remove the "Hidden senses" fold.
    - _Requirements: 7.5, 7.11, 8.1 to 8.6_
  - [x] 5.5 A device that is missing, that the viewer may not see, or opened by a public visitor, shows one "not found" state, the same for all three, with a link back to the Crew list for a Member and to the public World page for a visitor.
    - _Requirements: 6.6_
  - [x] 5.6 Write component tests in `apps/mission-control/src/device-page.test.tsx`: the back link and the five sections are in order; each row has one switch and a one-choice menu, each calling the route with the right state; the movement permission is in What it can do and not in Advanced; a Not on this device capability is gone from What it can do, the counts and the chips, and is in the Advanced list with Put back; Advanced is closed by default, says "Using safe defaults" and draws no field until Change limits is pressed, shows one field per limit with its hint, and says "Waiting for the device" only when the values differ; the missing, forbidden and public-visitor cases look the same; the layout is the same for a camera-shaped, a lock-shaped and a robot-shaped registry entry with no device named in the code. Test `routeFor` and `deviceAddress` for the new address and for the old ones unchanged.
  - [x] 5.7 Run the checks.
  - Proved by: `apps/mission-control/src/device-page.test.tsx`, `apps/mission-control/src/Platform.test.tsx` (route cases added, existing ones unchanged), `apps/mission-control/src/BoundedMovement.test.tsx` and `ReturnSafety.test.tsx` unchanged where they test requests, validation and saving and updated only where they assert the old table's markup (each listed in the pull request), and the screenshots in Design, Testing.

- [x] 6. Close the story in the docs
  - [x] 6.1 In `.kiro/specs/tidy-device-cards/requirements.md`, add one line under Requirement 5's heading: "Replaced by Device cards at a glance, Requirement 7 (`.kiro/specs/device-cards-at-a-glance/`)." Change nothing else there. (Done in the spec pull request, so this task only checks it is still true.)
  - [x] 6.2 Record the group results in this file's checkboxes and, in the epic page `docs/epics/animates-look.md`, set the story's line to done with the build pull request's number once it is merged.
  - [x] 6.3 Run `npm run build`, `npm run lint` and `npm test` once more on the merged branch and report the counts.
  - Proved by: the full run, reported with its test count.

- [x] 7. Owner: look at it on the real devices (needs the owner)
  - [x] 7.1 Needs the owner. Deploy the build to the owner's environment, and apply migration `1762100000067` there. The owner does this, or asks for it.
  - [x] 7.2 Needs the owner. Open Moulder's card and the Tuya lock's card on the live World. Check the card reads in a moment, the Status_Line is true, the Count_Line matches what is switched on, and Open reaches the page.
  - [x] 7.3 Needs the owner. On the lock, set the doorbell Not on this device and the card, the counts and the Mates stop showing it; put it back. Set a sense Not using and check readings still show on the page and no Mate is told.
  - [x] 7.4 Needs the owner. A missed-return alert on a real or replayed run shows at the top of Moulder's card.
  - [x] 7.5 Needs the owner. On Moulder's page, open Advanced: it says "Using safe defaults"; press Change limits, change one limit, save, and check the page lists it as changed. Check "Let its Mate propose short moves" is under the movement capability.
  - [x] 7.6 Needs the owner. Look at the screenshots in Design, Testing, and open the public World signed out and check it shows Mate cards only.
  - [x] 7.7 Needs the owner. Decide whether the old `switch` and `hidden` routes can be removed in a later story.
  - **Owner's results, 21 November 2026, on animates.world.** Every check passed.
    - 7.1: deployed, and migration `1762100000067` applied to production.
    - 7.2: the cards read at a glance and Open reaches the page. The owner asked for the page's layout to change; done on main:
      - 12b129c: a way back at the top and the bottom; the sections on their own panels; a clearer Advanced bar; the limit fields side by side; spacing before the technical names.
      - 9f5d928: the card full width, with Pause, More and Remove on it and the Mate's portrait as a button; editing the device and its Mate in a fold on the page instead of a separate view; every section folded by default.
    - 7.3: the doorbell set Not on this device and put back; a sense set Not using kept its readings on the page, and no Mate mentioned it.
    - 7.4: the missed-return alert shows at the top of Moulder's card.
    - 7.5: Advanced says "Using safe defaults", a changed limit is listed, and "Let its Mate propose short moves" is under the movement capability.
    - 7.6: the screenshots looked right, and the public World signed out shows Mate cards only.
    - 7.7: the owner chose to remove them now. The `switch` and `hidden` routes and their service methods are gone (9f5d928); the database functions behind them stay.
