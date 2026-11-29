# Implementation Plan: Pass On Readings That Changed

## Overview

Tasks 1 to 5 build the whole story. They need no hardware, no deploy and no live account. The build runs in one go, with a review after each top-level group. Every group from 1 to 5 ends with `npm run build`, `npm run lint` and `npm test`, with `POSTGRES_TEST_DATABASE_URL` set for any group that touches the database, and the report says how many tests ran and that the database tests ran.

Task 6 needs the owner and is the last group. Nothing in tasks 1 to 5 touches production or a real device.

Rules that hold for every group:

- Before task 1, confirm the migration number: the next free number on `origin/main` and in every open story branch. It is 1762100000096 at the time of writing. Add one migration. Never edit an existing one. Update `packages/postgres/MIGRATIONS.md`.
- Never weaken or replace a row-level security policy, and add no grant on a table.
- No model call is added anywhere. Every trigger decision is a comparison of values, and every word on a Card is put together by code.
- Nothing limits how often the Channel has lines or a Mate speaks. This story changes only which readings are passed on, and their words.
- Do not change an existing test unless this story replaces the behaviour it checks. Expected: the tests of `evaluateTrigger` and `cardText` that assert an `event` trigger on a State, a threshold firing on every out-of-range reading, or the device-time sentence on a Card. List each one in the pull request with the requirement that replaces it.
- Before the pull request is updated, run `git fetch origin` and merge `origin/main`.

## Tasks

- [x] 1. The decision: the reading before, the `value` kind, and true reasons
  - [x] 1.1 In `packages/application/src/channel.ts`:
    - extend `TriggerDeclaration` and `TriggerSettings` as in the design;
    - add `TriggerJudgement`;
    - give `evaluateTrigger` the `last` argument, the decision table, the out-of-order rule, `inCondition`, `normalise` and the reason words;
    - add `judgement` and `transition` to `TriggerDecision`.
    Keep the old-reading rule first and the Event_Trigger path as it is. Update every caller in the same change so the build passes.
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.6, 1.8, 2.1, 2.2, 2.3, 3.1, 3.2, 4.8_
  - [x] 1.2 Export `DEVICE_TIME_UNKNOWN` from `@dead-reckoning/domain`. In `cardText`, drop that sentence from the end of the reading words when `fact.deviceTime === "unknown"`. Leave `observationSummary` and `readingAge` as they are.
    - _Requirements: 3.3_
  - [x] 1.3 Write unit tests for every row of the design's decision table and reason table, both limits, both value forms, owner overrides, the registry words versus the generated words, `true`/`false`, case and spaces, a non-numeric reading as Leaving, the old-reading rule, a reading not after `last.at`, `enabled: false` (no judgement returned), and Event_Triggers firing on every reading with no judgement.
    - _Requirements: 1.1–1.4, 1.6, 1.8, 2.2, 2.3, 3.1, 3.2, 4.8, 6.1_
  - [x]* 1.4 Write the property test
    - **Property 1: Over any sequence of readings of one capability, firings equal the number of changes of `inCondition`, plus one when the first reading is in the condition. Equal consecutive values never fire.**
    - **Validates: Requirements 1.1–1.4, 2.3**
  - [x] 1.5 Write a test that reads the device-time sentence the Gateway's own test asserts (`packages/gateway/test_animates_gateway.py`) and fails if it differs from `DEVICE_TIME_UNKNOWN`.
    - _Requirements: 3.3_
  - [x] 1.6 Run the checks.

- [x] 2. The database: the registry check, the corrected entries, the reading before, and the owner's function
  - [x] 2.1 Read:
    - the latest form of `catalog.check_gateway_ways` (`...094`) and `catalog.check_verb_entries` (`...066`);
    - `app.set_capability_switch` and `app.set_capability_hidden` (`...057`, `...062`);
    - every curated model's capability definitions.
    From a database with every migration applied, list each definition with an `event` trigger and no `reports: "event"`, and each definition with a `threshold` trigger. If any event is not in the design's table, or any threshold is sent per occurrence rather than as a State, stop and take it to the owner. Confirm whether anything sends `pi.sound.level`, and tell the owner either way.
  - [x] 2.2 Add the migration, with a `-- Down Migration` section that removes what it added and restores every changed definition exactly as it was:
    - `catalog.check_trigger_entries` and its trigger, with a plain message for each rule in the design;
    - the corrected definitions in the design's table;
    - the `trigger_settings` backfill;
    - `app.installed_device.trigger_state`, with a comment saying only the three functions below write it;
    - `app.take_trigger_judgement` and `app.record_trigger_judgement`, as in the design;
    - `app.set_trigger_setting`, owner only, with each refusal in the design, clearing the capability's judgement on every save and reset;
    - for each function, `REVOKE ALL … FROM PUBLIC` and a grant to the runtime role only.
    - _Requirements: 1.5, 1.6, 2.1, 2.4, 4.3, 4.4, 4.5, 4.6, 4.7, 4.9, 5.1, 5.2, 5.3, 5.4_
  - [x] 2.3 Add `ChannelRepository.takeTriggerJudgement` and `recordTriggerJudgement`, calling the two functions, scoped to the World like the repository's other calls.
    - _Requirements: 1.5, 1.6_
  - [x] 2.4 Update `packages/postgres/MIGRATIONS.md` with one entry. Update `packages/postgres/src/migrations.test.ts` only where it asserts the list, listing each change.
  - [x] 2.5 Write database integration tests with `POSTGRES_TEST_DATABASE_URL` set:
    - the registry check refuses each malformed form with its message, and every curated model passes;
    - the smoke alarm, plug, light, board, camera and Roomba models carry the corrected definitions;
    - `take_trigger_judgement` returns null at first and the recorded entry after; ignores other devices, other capabilities and other Worlds; a later `at` replaces the entry and an earlier one does not; a second transaction on the same device waits for the first;
    - `app.set_trigger_setting` lets the owner save and reset, clears the capability's judgement each time, and refuses a non-owner, another World, a capability with no trigger, a key of the wrong kind, `below` not under `above`, a limit that is not a number, and empty or unknown `values`;
    - running the Down section in a rolled-back transaction restores every changed definition;
    - the existing row-level security and tenant-isolation tests pass.
    - _Requirements: 1.5, 1.6, 2.4, 4.3–4.7, 4.9, 5.1–5.4, 6.1_
  - [x] 2.6 Run the checks. Run the migration on a freshly recreated throwaway database as well as on the existing one, and say which was done. Ask the owner to drop a database; never run a drop from a shell.

- [x] 3. The worker: pass on only what changed
  - [x] 3.1 In `apps/api/src/channel-work.ts`, the observation job takes the last judgement, only for `threshold` and `value` triggers, passes it to `evaluateTrigger`, and records the judgement it returns, all in the transaction it already runs in. The action outcome job reads the last judgement for each reading it evaluates and records nothing. Routing to a Mate or the Channel is unchanged, and so are the words of a Perception for a Mate's own Body. A failed take or record rolls back the transaction and the job retries.
    - _Requirements: 1.1–1.6, 1.9, 3.5_
  - [x] 3.2 Write API tests with a fake repository:
    - a routine repeat posts no Card and gives no Perception;
    - a change posts one Card with the design's words and no device-time sentence;
    - Leaving posts one Card;
    - a Mate's own device gets a Perception on the change, in today's words, and nothing on the repeat;
    - a Gateway-restart burst of equal values posts nothing;
    - after an owner's change, the next reading is judged as a first reading;
    - an Event still posts every time;
    - the reading is stored in every case.
    - _Requirements: 1.1–1.9, 3.1–3.3, 3.5, 4.9, 6.1_
  - [x] 3.3 Check `apps/api/scripts/scene-test.ts` still runs with the new argument (`last: null` is a first reading), and say whether its fixtures needed a change.
  - [x] 3.4 Run the checks.

- [x] 4. The owner's settings: the API and the World view
  - [x] 4.1 Add `UserWorlds.setTriggerSetting` and `PUT /api/worlds/:environmentId/devices/:providerId/triggers/:capability`, following `setCapabilityUse`. The function's refusal becomes `invalid_input` with its message.
    - _Requirements: 4.3, 4.4, 4.5, 4.6, 4.7_
  - [x] 4.2 Add `triggers` to the member World view's device in `world-repository.ts`, with `label`, `kind`, the `watches` sentence, `default`, `yours`, `options` and `enabled`. Add nothing to the public World view.
    - _Requirements: 4.1, 4.4_
  - [x] 4.3 Write API tests:
    - the route saves, resets and returns the new view;
    - a member who is not the owner, and a signed-out visitor, are refused;
    - bad input gets the function's message;
    - the public view has no `triggers`.
    - _Requirements: 4.3–4.7, 6.1_
  - [x] 4.4 Run the checks.

- [x] 5. The page: When it tells the World
  - [x] 5.1 Add `WhenItTellsTheWorld` to `apps/mission-control/src/DevicePage.tsx`, rendered by `AdvancedFold` just after `SafetyLimits`. Include:
    - the defaults line;
    - Change;
    - one row per trigger kind, using `LimitFields` for numbers, checkboxes from `options` or a short text list without them;
    - Save, "Back to default", and the server's message on a refused save;
    - no buttons for a non-owner.
    Wire it in `MakerPages.tsx` like `useReturnPolicy`. Update the Advanced fold's hint to mention it.
    - _Requirements: 4.1–4.7_
  - [x] 5.2 Write page tests:
    - nothing is shown for a device with no triggers;
    - the defaults line, and Change;
    - each row kind;
    - a refused save keeps what was typed;
    - the reset;
    - the non-owner view.
    - _Requirements: 4.1–4.7, 6.1_
  - [x] 5.3 Update `apps/docs` where it describes triggers or the device page's Advanced section, in the docs site's own voice. Update nothing else.
  - [x] 5.4 Run the checks.

- [ ] 6. The owner's live check (needs the owner)
  - [ ] 6.1 After the deploy and the production migration, the owner opens the smoke alarm's device page. Advanced shows "When it tells the World", with the alarm state, smoke level, battery and battery percentage and their defaults.
    - _Requirements: 4.1, 4.2, 5.1_
  - [x] 6.2 A day later, the owner reads the World's Channel with Device activity on, and confirms no Card was posted for the smoke alarm reading normal, no smoke and a high battery. The agent may read the World's events with the `animates` read tools to help, and quotes only the lines it needs.
    - _Requirements: 6.2_
  - [ ] 6.3 With the owner present, a plug or light is switched by hand. One Card is posted for the change, and none for the routine readings that follow.
    - _Requirements: 5.2, 6.3_
  - [ ] 6.4 The owner adds the battery's current value (such as `high`) to the battery state's watched values. One Card is posted on the next reading. The owner presses "Back to default", and the next reading posts none. No smoke alarm is set off.
    - _Requirements: 4.3, 4.5, 4.9, 6.4_
  - [x] 6.5 Record what was seen in the epic's story line. Nothing in this check limits the Channel; it is observation only.
    - 29 November 2026: the owner saw no smoke alarm Card in the Channel since the deploy (6.2), and it is recorded in the epic.
    - _Requirements: 6.5_
