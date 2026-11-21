# Implementation Plan: Prove Moulder's Body on the Real Path

## Overview

Groups 1 and 2 build the whole story and need no hardware, no deploy and no live account. The build runs in one go, with a review after each top-level group. Each group ends with `npm run build`, `npm run lint` and `npm test`, with `POSTGRES_TEST_DATABASE_URL` set (load `~/dead-reckoning-test.env`, and confirm the database tests ran, not skipped). Report the full counts.

Group 3 needs the owner and is the last group. Nothing in groups 1 and 2 touches production or a real device.

Rules that hold for every group:

- This story adds no migration. If one turns out to be needed, stop and ask.
- Never weaken or replace a row-level security policy, and add no grant.
- Change an existing test only where the design says so (the `fixtureMode` option in `app.test.ts`), and list each changed test in the pull request with the requirement that replaces it. The tenant-isolation and transaction-runner tests pass unchanged. If any other existing test fails, stop and ask.
- Before the pull request is updated, run `git fetch origin` and merge `origin/main`.
- Never drop a database. Use a fresh database name for a clean run and leave it for the owner to remove.
- Never merge a pull request or push to main.

## Tasks

- [x] 1. Fixture data is a choice
  - [x] 1.1 Read `authenticateRequest` and the `/api/observations` route in `apps/api/src/app.ts`, the `createApi` options, and every test that posts to `/api/observations` (`app.test.ts`, `user-worlds.test.ts`). List the tests that post with no boundary.
    - _Requirements: 1.1, 1.2, 1.3_
  - [x] 1.2 Add `fixtureMode?: boolean` to `CreateApiOptions`. Give `authenticateRequest` the flag: with no boundary it returns `"local_fixture"` only when the flag is on, otherwise `undefined`. In the `/api/observations` route, answer 401 "Typed observations need a signed-in member." when the no-boundary path finds the flag off, before the Mission Control service is called.
    - _Requirements: 1.1, 1.2, 1.3_
  - [x] 1.3 Return `fixtureMode: true` from `GET /api/config` only when the flag is on. Leave `/health` as it is.
    - _Requirements: 1.5, 1.7_
  - [x] 1.4 In `apps/api/src/server.ts`, set the flag from `process.env.ANIMATES_FIXTURE_MODE === "1"`, pass it to `createApi`, and log one line at start when it is on.
    - _Requirements: 1.4, 1.6_
  - [x] 1.5 Update `apps/api/src/app.test.ts`: the tests that post a typed Observation with no boundary pass `fixtureMode: true`. Add tests for: 401 and no service call with the flag off and no boundary; 200 with the flag on; the member path unchanged; `fixtureMode` in `/api/config` only when on; `/health` unchanged.
    - _Requirements: 1.1 to 1.3, 1.5, 1.7, 2.1_
  - [x]* 1.6 Write the property test
    - **Property 1: a fixture answer comes only when the boundary is absent and the flag is on, or the boundary passes**
    - **Validates: Requirements 1.1, 1.2, 1.3**
  - [x] 1.7 Add a small test that `ANIMATES_FIXTURE_MODE` is on only for the exact value `1`. If `server.ts` reads it inline, move the read to a small exported function so the test can reach it.
    - _Requirements: 1.4_
  - [x] 1.8 Run `npm run build`, `npm run lint`, `npm test`.
  - Proved by: `apps/api/src/app.test.ts` (the new tests and the changed option use), `apps/api/src/user-worlds.test.ts` unchanged, and the build, lint and test counts.

- [ ] 2. The real path, proved over HTTP and PostgreSQL
  - [ ] 2.1 Read `ControllerService.pair` and `observeFor` (`apps/api/src/controllers.ts`), the `observation` and `perceive` handlers in `apps/api/src/channel-work.ts`, `gateways.integration.test.ts` and `perceive.integration.test.ts`, and how `PgWorldService` builds the timeline. Say in the pull request which setup helpers the new test copies.
    - _Requirements: 3.1 to 3.6_
  - [ ] 2.2 Write `apps/api/src/real-path.integration.test.ts` as in Design, Proving the Real_Path, steps 1 to 8, skipped without `POSTGRES_TEST_DATABASE_URL`:
    - a board's POST stores the Observation for its own device and World, answers 201 and queues one job (3.1, 3.4);
    - the same report again answers 200 and queues no second job (3.2);
    - the `observation` handler delivers only to the capturing Mate; a speaking stub leaves one cited line, a silent stub leaves a Thought and no line (3.3);
    - a job left unrun survives a new runner and queue, runs once, and cannot be claimed twice (3.5);
    - the route and worker run with no `missionControl` service and no session (3.6);
    - a typed Observation is `deterministic_fixture` with the flag on, 401 with it off, and the World view marks its turn `manual` while the board's Observation has none (2.1, 2.2);
    - nothing on the real path carries the "Local fixture source" provider (2.3).
    - _Requirements: 2.1 to 2.3, 3.1 to 3.6_
  - [ ] 2.3 If step 8 shows a board can report for a provider or World that is not its own, stop and report it. Do not change the ingest in this story.
    - _Requirements: 3.4_
  - [ ] 2.4 Run the checks on a database with the migrations applied from nothing, and on the existing one. Report both counts.
  - Proved by: `apps/api/src/real-path.integration.test.ts`, and the build, lint and test counts with the database tests shown as run.

- [ ] 3. The owner runs it on Moulder's Body (needs the owner)
  - [ ] 3.1 **Owner:** merge the group 1 and 2 pull request and deploy. Confirm `ANIMATES_FIXTURE_MODE` is not set on the service, and that `GET /api/config` has no `fixtureMode` field.
    - _Requirements: 1.4, 1.5, 4.1_
  - [ ] 3.2 **Owner, on the hardware:** with Moulder's Pi paired and the Roomba 960 on USB, cause one real reading (the front bumper by hand, or a lifted wheel). Note the time. Hardware capabilities are unproven until tested on this exact unit, so record only what happens.
    - _Requirements: 4.1, 4.2_
  - [ ] 3.3 **Owner or a connected agent:** read the Observation, the Observation job's effect, the Mate that perceived it, and any line, through the World page or the Animates MCP read tools.
    - _Requirements: 4.2_
  - [ ] 3.4 Write `docs/devices/moulder-real-path-check.md` with the items in Requirements 4.2 and 4.3, and no token, address or household detail. Change the story's line in `docs/epics/devices-and-bodies.md` to done, with one sentence on what the run showed.
    - _Requirements: 4.2 to 4.4_
  - Proved by: the record at `docs/devices/moulder-real-path-check.md`. No code changes, so the build, lint and tests are not rerun unless 3.4 touches code.
