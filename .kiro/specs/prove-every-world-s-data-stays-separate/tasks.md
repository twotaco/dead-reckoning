# Implementation Plan: Prove every World's data stays separate

## Overview

One new test file and one manifest file in `packages/postgres/src/`, and one migration (group 3) that closes the cross-World references in the requirements' Introduction. Existing tests are not edited. Each top-level group ends with `npm run build`, `npm run lint` and `npm test` passing, with `POSTGRES_TEST_DATABASE_URL` set to a throwaway migrated database on the `npm test` command line, and a report of the full test count and that database tests ran, not skipped. Until group 3 lands, groups 1 and 2 do not probe references. If a probe shows a leak not listed in the Introduction, stop and report it; do not edit a policy.

## Tasks

- [x] 1. The table list and its guard
  - [x] 1.1 Check the test database has every migration on `main` (it must contain `app.mate_thought`). If it does not, run `npm run migrate` against it; if migrations from another branch are in it, stop and ask the owner to recreate it.
    - _Requirements: 8.4_
  - [x] 1.2 Create `packages/postgres/src/world-isolation-manifest.ts` with one entry for each of the 44 tables: class, seed SQL for three Worlds (A1, A2 in Organization A; B1 in Organization B), reader and writer, and removal order. Parent rows come first.
    - _Requirements: 1.6, 2.1_
    - Tables the runtime role has no privilege on carry `noRuntimeAccess` with the reason instead of a reader and writer.
  - [x] 1.3 Create `packages/postgres/src/world-isolation.integration.test.ts` with fixture creation and removal, context setup like the runner's, and the guard tests: catalog tables equal manifest tables, class matches columns, RLS enabled and forced.
    - _Requirements: 1.1 to 1.5, 2.3, 2.4_
  - [x] 1.4 Positive control: for each table the named reader sees its own seeded row and the named writer can change it; for a `noRuntimeAccess` table, every runtime statement is refused with `42501`.
    - _Requirements: 2.2_
  - [x] 1.5 Tests: guard fails on a table missing from the manifest and on a manifest name with no table (test the diff function with fake lists, not the database); class check; positive control for all tables. Run the checks. Name the tests that prove it.

- [x] 2. Reads and writes across Worlds
  - [x] 2.1 Build the principal matrix: administrator, operator, observer, background agent, World Gateway, home Gateway with a device id, Agent Client, each in A1, A2 and B1, with operations read from `pg_policies`.
    - _Requirements: 3.1, 3.3, 3.4, 7.1_
  - [x] 2.2 Probes for select-all and select-by-id, insert, update and delete against a Foreign_World, each in a savepoint, with an owner-side re-read to prove nothing changed.
    - _Requirements: 3.1, 3.2, 4.1, 4.2, 4.4_
  - [x] 2.3 Rollback probe: a valid insert and a refused foreign insert in one transaction, rolled back, both gone.
    - _Requirements: 4.3_
  - [x] 2.4 Tests: the matrix over all 44 tables for reads; the same for writes; the rollback probe. Run the checks, report the suite's run time, and name the tests that prove it.

- [x] 3. Close the cross-World references
  - [x] 3.1 Write `packages/postgres/migrations/1762100000064_world_scoped_references.sql` as in design item 9: the target unique keys, the Scoped_References that replace the listed keys with the same delete behavior, the two same-World triggers, and a `-- Down` section. Add its line to `packages/postgres/MIGRATIONS.md`.
    - _Requirements: 8.1, 9.1 to 9.5_
  - [x] 3.2 Write the read-only production pre-check query (design item 10) into the PR description.
    - _Requirements: 9.7_
  - [x] 3.3 Apply the migration to the test database, then run the Down section and the migration again to show both work.
  - [x] 3.4 Tests: each reference in the Introduction, written by the principal that wrote it in the probe, is now refused with nothing written; the same-World triggers refuse a foreign target and allow an own one; deleting a movement loop or Investigation still sets the reference to null. Existing tests pass unchanged. Run the checks. Name the tests that prove it.
    - _Requirements: 9.3, 9.4, 9.8_

- [x] 4. Ownership changes and references
  - [x] 4.1 Probes that set `environment_id` and `organization_id` on an own-World row to foreign values, for every table that has them. Tables with no runtime update grant carry a reason in the manifest and the probe shows the statement fails.
    - _Requirements: 5.1 to 5.3_
  - [x] 4.2 Foreign-key check from `pg_constraint`: scoped, or listed in `unscopedReferences` with a reason and covering check (the two group 3 triggers, `app.mate_thought_line_is_own`, and the `app.app_user` references), else fail. A cross-World reference insert for each key, refused with nothing written.
    - _Requirements: 6.1 to 6.4_
  - [x] 4.3 Gateway, Board and agent section: a home Gateway naming another Gateway's device; `app.resolve_controller`, `app.controller_state` and `app.pair_controller` with another World's token or code; an Agent Client of A1 against the five agent tables in A2 and B1; a revoked connection refused.
    - _Requirements: 7.2 to 7.5_
  - [x] 4.4 Tests: ownership probes, the foreign-key check, one test each for the Gateway, Board and agent items. Confirm `tenant-isolation.integration.test.ts`, `transaction-runner.test.ts` and `agent-connection-rls.integration.test.ts` are unchanged (`git diff origin/main --stat` shows none of them) and pass. Run the checks. Name the tests that prove it.

- [x] 5. Close the story's records
  - [x] 5.1 Tick tasks 1 to 4 here and set the story's line in `docs/epics/keeping-worlds-private.md` to done only when the owner has merged the build PR; until then leave it in progress.
  - [x] 5.2 In the build PR, list every table, column, function, file, setting, endpoint and command used, existing or new, and every existing test changed (expected: none), and the production pre-check query. Report any decision the spec did not settle.
  - [x] 5.3 Run the checks once more on the merged result, with `npm run build` before `npm test`, and report the full test count with database tests included.

- [x] 6. Run on a fresh database (needs the owner)
  - The owner drops and recreates the test database, then runs `npm run migrate` and `npm test` with `POSTGRES_TEST_DATABASE_URL` set, so the proof does not rest on a database patched in place. The worker never runs `DROP DATABASE`.
  - Done 2026-11-21: the worker created an empty database, ran every migration through 065 and the full suite (1816 tests passed); the owner accepted that run.
  - _Requirements: 8.4_
