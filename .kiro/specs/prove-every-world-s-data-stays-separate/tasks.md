# Implementation Plan: Prove every World's data stays separate

## Overview

Tests only. One new test file and one manifest file in `packages/postgres/src/`. No migration, so `packages/postgres/MIGRATIONS.md` does not change. Existing tests are not edited. Each top-level group ends with `npm run build`, `npm run lint` and `npm test` passing, with `POSTGRES_TEST_DATABASE_URL` set (load `~/dead-reckoning-test.env` and forward the variable on the `npm test` command line), and a report of the full test count and that database tests ran, not skipped. If a probe shows a real leak, stop and report it; do not edit a policy.

## Tasks

- [ ] 1. The table list and its guard
  - [ ] 1.1 Check the test database has every migration on `main` (it must contain `app.mate_thought`). If it does not, run `npm run migrate` against it; if migrations from another branch are in it, stop and ask the owner to recreate it.
    - _Requirements: 8.4_
  - [ ] 1.2 Create `packages/postgres/src/world-isolation-manifest.ts` with one entry for each of the 44 tables: class, seed SQL for three Worlds (A1, A2 in Organization A; B1 in Organization B), reader and writer, and removal order. Parent rows come first.
    - _Requirements: 1.6, 2.1_
  - [ ] 1.3 Create `packages/postgres/src/world-isolation.integration.test.ts` with fixture creation and removal, context setup like the runner's, and the guard tests: catalog tables equal manifest tables, class matches columns, RLS enabled and forced.
    - _Requirements: 1.1 to 1.5, 2.3, 2.4_
  - [ ] 1.4 Positive control: for each table the named reader sees its own seeded row and the named writer can change it.
    - _Requirements: 2.2_
  - [ ] 1.5 Tests: guard fails on a table missing from the manifest and on a manifest name with no table (test the diff function with fake lists, not the database); class check; positive control for all tables. Run the checks. Name the tests that prove it.

- [ ] 2. Reads and writes across Worlds
  - [ ] 2.1 Build the principal matrix: administrator, operator, observer, background agent, World Gateway, home Gateway with a device id, Agent Client, each in A1, A2 and B1, with operations read from `pg_policies`.
    - _Requirements: 3.1, 3.3, 3.4, 7.1_
  - [ ] 2.2 Probes for select-all and select-by-id, insert, update and delete against a Foreign_World, each in a savepoint, with an owner-side re-read to prove nothing changed.
    - _Requirements: 3.1, 3.2, 4.1, 4.2, 4.4_
  - [ ] 2.3 Rollback probe: a valid insert and a refused foreign insert in one transaction, rolled back, both gone.
    - _Requirements: 4.3_
  - [ ] 2.4 Tests: the matrix over all 44 tables for reads; the same for writes; the rollback probe. Run the checks, report the suite's run time, and name the tests that prove it.

- [ ] 3. Ownership changes and references
  - [ ] 3.1 Probes that set `environment_id` and `organization_id` on an own-World row to foreign values, for every table that has them. Tables with no runtime update grant carry a reason in the manifest and the probe shows the statement fails.
    - _Requirements: 5.1 to 5.3_
  - [ ] 3.2 Foreign-key check from `pg_constraint`: scoped, or listed in `unscopedReferences` with a reason and covering check, else fail. A cross-World reference insert for each key, refused with nothing written.
    - _Requirements: 6.1 to 6.4_
  - [ ] 3.3 Gateway, Board and agent section: a home Gateway naming another Gateway's device; `app.resolve_controller`, `app.controller_state` and `app.pair_controller` with another World's token or code; an Agent Client of A1 against the five agent tables in A2 and B1; a revoked connection refused.
    - _Requirements: 7.2 to 7.5_
  - [ ] 3.4 Tests: ownership probes, the foreign-key check, one test each for the Gateway, Board and agent items. Confirm `tenant-isolation.integration.test.ts`, `transaction-runner.test.ts` and `agent-connection-rls.integration.test.ts` are unchanged (`git diff origin/main --stat` shows none of them) and pass. Run the checks. Name the tests that prove it.

- [ ] 4. Close the story's records
  - [ ] 4.1 Tick tasks 1 to 3 here and set the story's line in `docs/epics/keeping-worlds-private.md` to done only when the owner has merged the build PR; until then leave it in progress.
  - [ ] 4.2 In the build PR, list every table, column, function, file, setting, endpoint and command used, existing or new, and every existing test changed (expected: none). Report any decision the spec did not settle.
  - [ ] 4.3 Run the checks once more on the merged result, with `npm run build` before `npm test`, and report the full test count with database tests included.

- [ ] 5. Run on a fresh database (needs the owner)
  - The owner drops and recreates the test database, then runs `npm run migrate` and `npm test` with `POSTGRES_TEST_DATABASE_URL` set, so the proof does not rest on a database patched in place. The worker never runs `DROP DATABASE`.
  - _Requirements: 8.4_
