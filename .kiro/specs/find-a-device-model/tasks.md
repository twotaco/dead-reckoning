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

- [ ] 1. The database: verbs in the registry
  - [ ] 1.1 Read the latest form of `catalog.check_card_entries` (`...062`), `app.agent_inspect_registry` (`...043`, and confirm no later migration replaced it), and the capability names of every curated model on `origin/main`. Add any name missing from the design's table.
  - [ ] 1.2 Add the migration `1762100000065_capability_verbs.sql`:
    - `catalog.capability_verbs()`, an immutable function returning the seven Verbs as `text[]`, with `REVOKE ... FROM PUBLIC` and `GRANT EXECUTE ... TO dead_reckoning_runtime`.
    - `catalog.check_verb_entries()` and the trigger `device_model_verb_entries` (`BEFORE INSERT OR UPDATE OF capability_definitions`), refusing each case in the design with `23514` and a message that names the capability, and passing a definition with no `verbs`.
    - The backfill: `verbs` on every capability of every curated model, from the design's table, order kept.
    - `app.agent_inspect_registry(text, integer)` replaced as a copy of `...043` with `verbs` added to each capability and nothing else changed.
    - Down: restore the `...043` function exactly, drop the trigger and both functions, and remove `verbs` from every capability definition.
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 7.1, 7.2_
  - [ ] 1.3 Update `packages/postgres/MIGRATIONS.md` with one entry, and `packages/postgres/src/migrations.test.ts` only where it asserts a list this migration changes, listing each change in the pull request.
  - [ ]* 1.4 Write the property test
    - **Property 6: A definition with no `verbs` is accepted; `verbs` that is not one to three distinct known Verbs is refused**
    - **Validates: Requirements 3.1, 3.2**
  - [ ] 1.5 Write database integration tests with `POSTGRES_TEST_DATABASE_URL` set, in `packages/postgres/src/capability-verbs.integration.test.ts`:
    - the check accepts none and refuses each malformed form, naming the capability (3.1, 3.2);
    - every capability of every curated model has a known Verb (3.4);
    - a proposal through `catalog.propose_device_model` with `verbs` stores them, and with a bad Verb is refused (3.6);
    - `app.agent_inspect_registry` returns `verbs` on each capability, an empty list for none, and no other new field (7.1, 7.2).
    - _Requirements: 3.1, 3.2, 3.4, 3.6, 7.1, 7.2_
  - [ ] 1.6 Run the checks on a database with the migrations applied from nothing, and on the existing one. Report both counts.
  - Proved by: `packages/postgres/src/capability-verbs.integration.test.ts` and `packages/postgres/src/migrations.test.ts`, and the build, lint and test counts.

- [ ] 2. The view: verbs reach the page and the agent
  - [ ] 2.1 Add `verbs?: readonly string[]` to the capability type in `RegistryDeviceModel` (`packages/postgres/src/world-repository.ts`), to the registry capability type and the registry map in `apps/api/src/animates-world.ts`, and to `DeviceModel` in `apps/mission-control/src/Platform.tsx`.
    - _Requirements: 3.1, 4.1_
  - [ ] 2.2 Pass `verbs` through in `UserWorldsService.proposeModel` (`apps/api/src/user-worlds.ts`), as `action` is.
    - _Requirements: 3.6_
  - [ ] 2.3 Add `verbs` to `RegistryView` and `inspectRegistryProjector` (`packages/domain/src/agent-connection/setup-projectors.ts`), and one sentence to the `inspect_registry` description in `apps/api/src/mcp/setup-tools.ts`.
    - _Requirements: 7.1, 7.3, 7.4_
  - [ ] 2.4 Write the API and MCP tests in Design, Testing: the registry in `getWorld` carries `verbs`; `proposeModel` passes them; `inspect_registry` returns them and its description mentions them; the projector cuts a fourth and a long Verb. Add a case to `apps/api/src/mcp/read-tools.integration.test.ts` without changing its existing cases.
    - _Requirements: 3.6, 7.1, 7.3, 7.4_
  - Proved by: `apps/api/src/user-worlds.test.ts`, `apps/api/src/animates-world.test.ts`, `apps/api/src/mcp/read-tools.integration.test.ts` and a new projector test, and the build, lint and test counts.

- [ ] 3. Finding, and the page
  - [ ] 3.1 Add `apps/mission-control/src/registry-find.ts` as in Design, Finding in the browser: `VERBS`, `Finder`, `NO_FINDER`, `findModels`, `modelVerbs`, `modelTypes`, `verbsPresent`, `isFiltered`.
    - _Requirements: 1.2, 1.3, 1.5, 2.2, 2.3, 2.4, 2.5, 2.6, 5.1, 5.2_
  - [ ] 3.2 Write the property tests in `apps/mission-control/src/registry-find.property.test.ts`
    - **Property 1: filter soundness. Property 2: an empty finder returns every model. Property 3: order. Property 4: search is case and order blind. Property 5: the type list.**
    - **Validates: Requirements 1.2, 1.3, 2.2 to 2.6, 5.1, 5.2**
  - [ ] 3.3 Rebuild `Registry` in `Platform.tsx`: the search box, the three selects and the proven checkbox, the count line and Clear, the card as a `<details>` with the short summary and the opened body, the kicker with the type only and the small "Proposed by a maker" label, the proven badge, and the empty result with Add a device model. Add `.pp-find`, `.pp-verbs` and the summary layout to `plain-pages.css`, in both modes, with contrast of at least 4.5:1 and no sideways scrolling at 390 pixels.
    - _Requirements: 1.1, 1.4, 2.1, 2.7, 4.1 to 4.6, 5.1, 6.1, 6.2, 6.4, 6.5, 8.2, 8.3_
  - [ ] 3.4 In `MakerPages.tsx`, add the optional `startName` prop to `ProposeModel` (used for the model field when `?found=` is absent), render it with a `key` that the empty result's button changes, and make the button scroll the form's title into view.
    - _Requirements: 6.3_
  - [ ] 3.5 In `ProposeModel`, add `verbs` to `CapabilityDraft` and `capabilityBody`, the "What it does" checkboxes for each capability, and the refusal to submit a capability with none or more than three.
    - _Requirements: 3.5, 3.6_
  - [ ] 3.6 Write the rendering tests in Design, Testing in `apps/mission-control/src/find-a-device-model.test.tsx`. Add no change to `Platform.test.tsx`.
    - _Requirements: 1.1, 2.1 to 2.7, 3.5, 4.1 to 4.6, 5.1, 6.1 to 6.5_
  - Proved by: `apps/mission-control/src/registry-find.property.test.ts` and `apps/mission-control/src/find-a-device-model.test.tsx`, with `apps/mission-control/src/Platform.test.tsx` passing unchanged, and the build, lint and test counts.

- [ ] 4. Close the story in the docs
  - [ ] 4.1 Set the story's line in `docs/epics/animates-look.md` to done, with the build pull request number, once groups 1 to 3 are reviewed. Group 5 stays the owner's to tick.
  - [ ] 4.2 Run the checks. If only Markdown changed in this group, say they were skipped for it.
  - Proved by: a diff showing only those lines changed.

- [ ] 5. Owner: look at it on the live registry (needs the owner)
  - [ ] 5.1 Deploy the story, as the owner does for any story. This step is the owner's.
  - [ ] 5.2 Open `/registry` on animates.world, signed out and signed in. Search "temperature" and "doorbell" and check each finds a model. Set the Unlocks filter and proven, and check the door lock shows.
  - [ ] 5.3 Search for something that is not there, press Add a device model, and check the model name is what was typed. Propose one model with Verbs, and check it appears with its tags.
  - [ ] 5.4 Look at the screenshots listed in Design, Testing in both modes.
  - [ ] 5.5 Ask a connected agent to read the registry and check each capability has `verbs`.
  - [ ] 5.6 Record what was seen in the pull request and say which of these was not done.
  - _Requirements: 1 to 7_
