# Implementation Plan: Remove the old Mission Control page

## Overview

This plan deletes the unused Mission Control page and its API route. It adds nothing. Work goes from the web app to the API, then a final check for leftovers. No table, endpoint, migration or policy changes.

The whole story can be built in one run, with a review after each top-level group. Every group ends with `npm run build`, `npm run lint` and `npm test` passing. Before each test run, load `~/dead-reckoning-test.env` and pass `POSTGRES_TEST_DATABASE_URL` explicitly on the `npm test` command line. Report the full test count and say that the database tests ran and were not skipped. Do not edit an existing test except where Design, "Changed tests in app.test.ts" lists it. Never edit an existing migration. Do not edit the frozen spec; this story adds no row to its Replaced requirements table.

## Tasks

- [x] 1. Remove the old page from the web app
  - [x] 1.1 Delete the page and its test
    - Delete `apps/mission-control/src/App.tsx` and `apps/mission-control/src/App.test.tsx`.
    - Before deleting, run `grep -rn "from \"./App" apps/mission-control/src` and confirm only `App.test.tsx` imports it. If anything else does, stop and ask.
    - Do not touch `styles.css`, `main.tsx` or `Platform.tsx`.
    - _Requirements: 1.1, 1.2, 1.4_

  - [x] 1.2 Run the checks
    - Run `npm run build`, `npm run lint` and `npm test`. Group 1 is done when all three pass. The tests that prove it are the web app's remaining tests (`Platform.test.tsx`, `AgentAccess.test.tsx`, `AgentProposals.test.tsx`, `BoundedMovement.test.tsx`, `Gateways.test.tsx`, `ReturnSafety.test.tsx`, `ReturnSafety.contract.test.tsx`), which pass unchanged. Report the test total before and after, and that the difference is the tests in the deleted `App.test.tsx`.
    - _Requirements: 1.3, 1.4_

- [x] 2. Remove the old route from the API
  - [x] 2.1 Rewrite the tests that call the route
    - In `apps/api/src/app.test.ts`, change the six tests listed in Design, "Changed tests in app.test.ts", as the table says. Read `apiWith` first and confirm the sign-in test can use `GET /api/world` with a small `world` stub.
    - Write each change so the test checks the same fields as before, not fewer.
    - Do this before 2.2, so the suite shows what the route's tests proved still holds with the route in place.
    - _Requirements: 3.1, 3.2, 3.3, 3.4_

  - [x] 2.2 Delete the route
    - Remove the `api.get("/api/mission-control", ...)` block from `apps/api/src/app.ts`. Leave `POST /api/observations`, `GET /api/world`, the gateway routes and `apps/api/src/mission-control.ts` as they are.
    - Remove an import only if lint reports it unused.
    - Add one small test: `GET /api/mission-control` gives 404, the same answer as any unknown path, with no authentication.
    - _Requirements: 2.1, 2.2, 2.3, 2.4_

  - [x] 2.3 Run the checks
    - Run `npm run build`, `npm run lint` and `npm test`. Group 2 is done when all three pass. The tests that prove it are the six rewritten tests in `app.test.ts`, the new 404 test, `mission-control-store.test.ts`, `mission-control-memories.test.ts` and `gateway-mission-control.test.ts`, which pass unchanged, and the tenant-isolation and transaction-runner tests, which pass unchanged. Report the totals and list every existing test changed with the requirement that replaces it.
    - _Requirements: 2, 3.5_

- [x] 3. Check for leftovers
  - [x] 3.1 Search for references
    - Run the three searches in Design, "Checks that nothing still points at the deleted code", and report each result. Fix anything they find that is code, a script or a build file. Do not edit earlier specs or files under `docs/kiroween-2026/evidence/`.
    - Check that `README.md` and `AGENTS.md` still describe `apps/mission-control` correctly (they name the folder, not the page).
    - _Requirements: 4.1, 4.2, 4.3_

  - [x] 3.2 Run the checks
    - Run `npm run build`, `npm run lint` and `npm test` one last time and report the totals. Group 3 is done when all three pass and the searches return nothing. The tests that prove it are the whole suite, with the database tests run.
    - _Requirements: 1, 2, 3, 4_

- [x] 4. Owner checks (needs the owner)
  - [x] 4.1 Review and merge (needs the owner)
    - The owner reads the pull request, including its list of changed tests, and merges it. A worker does not merge.
    - Done (2026-11-18): the build went in as PR 71, after the spec PR 69 had already merged.
    - _Requirements: 3.5_

  - [x] 4.2 Deploy and look (needs the owner)
    - Merging does not deploy. The owner decides when to deploy the web service. After the deploy, the owner opens `/worlds/dead-reckoning` signed out and signed in, and checks that the page looks and works as before.
    - Done (2026-11-19): deployed; the owner checked the page, and the live API answers 404 for `/api/mission-control`.
    - _Requirements: 1.4, 2.2_

  - [x] 4.3 Decide on the leftover wording (needs the owner)
    - The owner says whether to reword the two messages that still say "Mission Control", as a separate small story, or leave them. Nothing in this story depends on the answer.
    - Done (2026-11-19): reworded, as a small fix rather than a story. Three messages, not two: "Typed in Mission Control" is now "Typed in by hand" (worked out when the Channel is read, not stored, so old entries change too); the gateway message now points at the World's Mates & devices tab; the shared 503 message now says "Animates is temporarily unavailable".
    - _Requirements: none_
