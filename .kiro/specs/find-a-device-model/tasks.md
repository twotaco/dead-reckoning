# Implementation Plan: Find a Device Model

## Overview

Tasks 1 to 4 build the whole story and need no hardware, no deploy and no live account. The build runs in one go, with a review after each top-level group. Every group from 1 to 4 ends with `npm run build`, `npm run lint` and `npm test`, with `POSTGRES_TEST_DATABASE_URL` forwarded on the command line from `~/dead-reckoning-test.env` (sourcing the file alone has not been enough in a worker's shell), and it reports the count of tests that ran, with none skipped. A group's checks must pass before the next group starts.

Task 5 needs the owner and is the last group. Nothing in tasks 1 to 4 touches production or a real device.

Rules that hold for every group:

- Before task 1, confirm the migration number: the next free number on `origin/main` and in every open story branch. It is 1762100000065 at the time of writing (open pull request 107 holds 1762100000064). Add one migration. Never edit an existing one. Update `packages/postgres/MIGRATIONS.md` in the same commit, and give the migration a `-- Down Migration` section.
- Never weaken or replace a row-level security policy, and add no grant on a table.
- Do not change an existing test. This story replaces no behaviour an existing test checks. The tenant-isolation and transaction-runner tests pass unchanged. If any existing test fails, stop and ask.
- Read a component's real props from its source before using it. Toggle a checkbox from the current state, not from `event.target.checked`.
- Before the pull request is updated, run `git fetch origin` and merge `origin/main`.
- Do not run `DROP DATABASE`. Use a fresh database name for a clean run and leave it for the owner to drop.

## Tasks

- [x] 1. The database: verbs and types in the registry
  - [x] 1.1 Read the latest form of `catalog.check_card_entries` (`...062`), `app.agent_inspect_registry` (`...043`, and confirm no later migration replaced it), `catalog.propose_device_model` (nine-argument form, `...034`), and the slugs and capability names of every curated model on `origin/main`. Add any model or capability name missing from the design's tables.
  - [x] 1.2 Add the migration `1762100000066_capability_verbs.sql`:
    - `catalog.capability_verbs()`, an immutable function returning the eight Verbs as `text[]`, with `REVOKE ... FROM PUBLIC` and `GRANT EXECUTE ... TO dead_reckoning_runtime`.
    - `catalog.check_verb_entries()` and the trigger `device_model_verb_entries` (`BEFORE INSERT OR UPDATE OF capability_definitions`), refusing each case in the design with `23514` and a message that names the capability, and passing a definition with no `verbs` or an empty list.
    - The backfill: `verbs` on every capability of every curated model, from the design's table, order kept, with `[]` for the housekeeping capabilities.
    - `catalog.device_types()`, the column `catalog.device_model.device_type` (`NOT NULL DEFAULT 'other'`, checked against the function), and its backfill from the design's table.
    - The ten-argument `catalog.propose_device_model`, as in Design, The type, with the same security settings, revoke and grant as the nine-argument form.
    - `app.agent_inspect_registry(text, integer)` replaced as a copy of `...043` with `type` added to each model and `verbs` to each capability, and nothing else changed.
    - Down: restore the `...043` function exactly, drop the ten-argument propose function, the trigger, the column and the three new functions, and remove `verbs` from every capability definition.
    - _Requirements: 3.1 to 3.5, 7.1, 7.2, 9.1, 9.2_
  - [x] 1.3 Update `packages/postgres/MIGRATIONS.md` with one entry, and `packages/postgres/src/migrations.test.ts` only where it asserts a list this migration changes, listing each change in the pull request.
  - [x]* 1.4 Write the property test
    - **Property 6: A definition with no `verbs`, or zero to three distinct known Verbs, is accepted; anything else is refused**
    - **Validates: Requirements 3.1, 3.2**
  - [x] 1.5 Write database integration tests with `POSTGRES_TEST_DATABASE_URL` set, in `packages/postgres/src/capability-verbs.integration.test.ts`, covering every database case in Design, Testing:
    - the check accepts none and an empty list, and refuses each malformed form, naming the capability (3.1, 3.2);
    - every curated capability has `verbs`, every curated model has a Verb, and the housekeeping capabilities have none (3.4, 3.5);
    - every curated model has its type, and a type outside the list is refused (9.1, 9.2);
    - a proposal through the ten-argument function stores its type and `verbs`, a bad type or Verb is refused, and the nine-argument form gives `other` (3.7, 9.4);
    - `app.agent_inspect_registry` returns `type` and `verbs`, an empty list for none, and no other new field (7.1, 7.2).
    - _Requirements: 3.1, 3.2, 3.4, 3.5, 3.7, 7.1, 7.2, 9.1, 9.2, 9.4_
  - [x] 1.6 Run the checks on a database with the migrations applied from nothing, and on the existing one. Report both counts.
  - Proved by: `packages/postgres/src/capability-verbs.integration.test.ts` and `packages/postgres/src/migrations.test.ts`, and the build, lint and test counts.

- [x] 2. The view: verbs and types reach the page and the agent
  - [x] 2.1 Add `type` (from `device_type`) to the model and `verbs?: readonly string[]` to the capability type in `RegistryDeviceModel` (`packages/postgres/src/world-repository.ts`) and its query, to the registry types and the registry map in `apps/api/src/animates-world.ts`, and to `DeviceModel` in `apps/mission-control/src/Platform.tsx`.
    - _Requirements: 3.1, 4.1, 9.1_
  - [x] 2.2 In `UserWorldsService.proposeModel` (`apps/api/src/user-worlds.ts`), pass `verbs` through as `action` is, accept `type`, and call the ten-argument `catalog.propose_device_model`.
    - _Requirements: 3.7, 9.4_
  - [x] 2.3 Add `type` and `verbs` to `RegistryView` and `inspectRegistryProjector` (`packages/domain/src/agent-connection/setup-projectors.ts`), and one sentence to the `inspect_registry` description in `apps/api/src/mcp/setup-tools.ts`.
    - _Requirements: 7.1, 7.3, 7.4_
  - [x] 2.4 Write the API and MCP tests in Design, Testing: the registry in `getWorld` carries `type` and `verbs`; `proposeModel` passes them to the ten-argument function; `inspect_registry` returns them and its description mentions them; the projector cuts a fourth and a long Verb. Add a case to `apps/api/src/mcp/read-tools.integration.test.ts` without changing its existing cases.
    - _Requirements: 3.7, 7.1, 7.3, 7.4, 9.4_
  - Proved by: `apps/api/src/user-worlds.test.ts`, `apps/api/src/animates-world.test.ts`, `apps/api/src/mcp/read-tools.integration.test.ts` and a new projector test, and the build, lint and test counts.

- [x] 3. Finding, and the page
  - [x] 3.1 Add `apps/mission-control/src/registry-find.ts` as in Design, Finding in the browser: `VERBS`, `DEVICE_TYPES`, `Finder`, `NO_FINDER`, `findModels`, `modelVerbs`, `modelTypes`, `verbsPresent`, `isFiltered`.
    - _Requirements: 1.2, 1.3, 1.5, 2.2, 2.3, 2.4, 2.5, 2.6, 5.1, 5.2_
  - [x] 3.2 Write the property tests in `apps/mission-control/src/registry-find.property.test.ts`
    - **Property 1: filter soundness. Property 2: an empty finder returns every model. Property 3: order. Property 4: search is case and order blind. Property 5: the type list.**
    - **Validates: Requirements 1.2, 1.3, 2.2 to 2.6, 5.1, 5.2**
  - [x] 3.3 Rebuild `Registry` in `Platform.tsx`: the search box, the Verb chips, the type and connection selects and the proven checkbox, the count line and Clear, the card as a `<details>` with the short summary and the opened body, the kicker with the type label only, the category under the name when it differs, the small "Proposed by a maker" label, the proven badge, and the empty result with Add a device model. In `plain-pages.css`, change `.pp-model-grid` from `columns` to the row grid in Design, and add `.pp-find`, `.pp-verbs` and the summary layout, in both modes, with contrast of at least 4.5:1 and no sideways scrolling at 390 pixels.
    - _Requirements: 1.1, 1.4, 2.1 to 2.7, 4.1 to 4.7, 5.1, 6.1, 6.2, 6.4, 6.5, 8.2, 8.3_
  - [x] 3.4 In `MakerPages.tsx`, add the optional `startName` prop to `ProposeModel`: when it changes and the model field is empty, set the model field to it. Do not remount the form. Make the empty result's button set it and scroll the form's title into view.
    - _Requirements: 6.3_
  - [x] 3.5 In `ProposeModel`, add the required Type select and relabel the category field, add `verbs` to `CapabilityDraft` and `capabilityBody` and `type` to the body, add the "What it does" checkboxes for each capability, and refuse to submit a capability with more than three or a model with none at all.
    - _Requirements: 3.6, 3.7, 9.3, 9.4_
  - [x] 3.6 Write the rendering tests in Design, Testing in `apps/mission-control/src/find-a-device-model.test.tsx`. Add no change to `Platform.test.tsx`.
    - _Requirements: 1.1, 2.1 to 2.7, 3.6, 4.1 to 4.7, 5.1, 6.1 to 6.5, 9.3_
  - Proved by: `apps/mission-control/src/registry-find.property.test.ts` and `apps/mission-control/src/find-a-device-model.test.tsx`, with `apps/mission-control/src/Platform.test.tsx` passing unchanged, and the build, lint and test counts.

- [x] 4. Close the story in the docs
  - [x] 4.1 Set the story's line in `docs/epics/animates-look.md` to done, with the build pull request number, once groups 1 to 3 are reviewed. Group 5 stays the owner's to tick.
  - [x] 4.2 Run the checks. If only Markdown changed in this group, say they were skipped for it.
  - Proved by: a diff showing only those lines changed.

- [x] 5. Owner: look at it on the live registry (needs the owner)
  - [x] 5.1 Deploy the story, as the owner does for any story. This step is the owner's.
  - [x] 5.2 Open `/registry` on animates.world, signed out and signed in. Search "temperature", "doorbell" and "I2C" and check each finds a model. Choose the Unlocks chip and proven, and check the door lock shows. Choose Camera, and check both cameras show. Choose Measures, and check the lock and the smoke alarm's battery do not bring them in. Open a card in the middle of the list and check no other card moves column.
  - [x] 5.3 Replaced by The registry fills itself (Devices and bodies epic), which removes the propose form. Search for something that is not there, press Add a device model, and check the model name is what was typed. Type something into the form first, then search again and press the button, and check nothing typed was lost. Propose one model with a type and Verbs, and check it appears with its type and tags.
  - [x] 5.4 Look at the screenshots listed in Design, Testing in both modes.
  - [x] 5.5 Ask a connected agent to read the registry and check each model has a `type` and each capability has `verbs`.
  - [x] 5.6 Record what was seen in the pull request and say which of these was not done.
  - _Requirements: 1 to 7, 9_
  - **Owner's results, 21 November 2026, on animates.world.** 5.2, 5.4 and 5.5 passed; 5.3 passed in part and is replaced.
    - Searching "temperature", "doorbell" and "I2C" each found a model.
    - Unlocks with proven showed the door lock.
    - Camera showed both cameras. The Raspberry Pi camera shows as unproven: it has sent photos to the Channel, but has not passed a device check.
    - Measures included the smoke alarm, correctly, through its smoke level. The battery readings alone bring no device in.
    - Opening a card moves no other card between columns. Its row grows to the open card's height, which the owner accepted.
    - 5.3: Add a device model starts with the searched words. Keeping typed text, and a submitted proposal with its type and Verbs, were not checked: the owner filled in a proposal but did not submit it, and found the form asks for what a person can't know and lets anyone publish junk. The owner chose to remove it: The registry fills itself (Devices and bodies epic) registers models from what devices report at setup.
    - 5.4: 28 screenshots of the public registry, shots 1 to 7 at 1440 and 390 pixels wide in daytime and Kiroween, taken from animates.world; the owner found them good. Shot 8, the propose form, was not taken, because the form is being removed.
    - 5.5: a connected agent's `inspect_registry` returned a type for every model and `verbs` for every capability, with empty lists only for the battery readings, `local.telemetry.robot-state` and `pi.usb.serial-relay`. It reported 15 models in its header but listed 14; which one it left out was not found.
