# Implementation Plan: Merge the World's Facts

## Overview

Tasks 1 to 4 build the whole story and need no deploy, no live World and no hardware. The build runs in one go, with a review after each top-level group. Every group from 1 to 4 ends with `npm run build`, `npm run lint` and `npm test`, with `POSTGRES_TEST_DATABASE_URL` forwarded on the command line from `~/dead-reckoning-test.env` (sourcing the file alone has not been enough in a worker's shell), and it reports the count of tests that ran, with none skipped. A group's checks must pass before the next group starts.

Task 5 needs the owner and is the last group. Nothing in tasks 1 to 4 touches production, a live World or a real device.

Rules that hold for every group:

- Before task 1, confirm the migration number: the next free number on `origin/main` and in every open story branch. It is 1762100000068 at the time of writing (Device cards at a glance holds 1762100000067). Add one migration. Never edit an existing one. Update `packages/postgres/MIGRATIONS.md` in the same commit, and give the migration a `-- Down Migration` section.
- Never weaken or replace a row-level security policy, and add no grant and no policy. The existing ones cover every write here.
- Do not change an existing test. This story replaces no behaviour an existing test checks. The tenant-isolation and transaction-runner tests, `world-fact.integration.test.ts` and `channel-work.test.ts` pass unchanged; only their stand-ins may gain the new methods, and every such change is listed in the pull request. If any existing test fails, stop and ask.
- Before the pull request is updated, run `git fetch origin` and merge `origin/main`.
- Do not run `DROP DATABASE`. Use a fresh database name for a clean run and leave it for the owner to drop.
- Leave the Baseline section of any design alone; the owner records measures.

## Tasks

- [ ] 1. The database: count, last seen, and the merge work kind
  - [ ] 1.1 Read the latest form of `pending_work_kind_check` on `origin/main`, and `app.world_fact_retire_only` in `1762100000040_world_fact.sql`. Confirm no later migration changed either.
  - [ ] 1.2 Add the migration `1762100000068_merge_world_facts.sql`, in the order the design gives (trigger first, then columns, backfill, default and not null, work kind, comment), with a Down section that restores the old trigger function exactly.
    - _Requirements: 4.1, 4.2, 5.1, 5.3_
  - [ ] 1.3 Update `packages/postgres/MIGRATIONS.md` with one entry, and `packages/postgres/src/migrations.test.ts` only where it asserts a list this migration changes, listing each change in the pull request.
  - [ ] 1.4 Write the database integration tests in `packages/postgres/src/world-fact-merge.integration.test.ts` for the trigger, the backfill and the Down migration, as in Design, Testing.
    - _Requirements: 4.1, 4.2, 5.1, 5.3_
  - [ ] 1.5 Run the checks on a database with the migrations applied from nothing, and on the existing one. Report both counts.
  - Proved by: `packages/postgres/src/world-fact-merge.integration.test.ts`, `packages/postgres/src/world-fact.integration.test.ts` unchanged and `packages/postgres/src/migrations.test.ts`, and the build, lint and test counts.

- [ ] 2. The repository and the pure rules
  - [ ] 2.1 Add `seenCount` and `lastSeenAt` to `WorldFact` and to `worldFacts`, and add `bumpWorldFacts`, `retireStaleWorldFacts` and `mergeWorldFacts` to `ChannelRepository` and its Postgres class (`packages/postgres/src/channel-repository.ts`). Add `"merge_facts"` to `PendingWorkKind` (`packages/postgres/src/pending-work.ts`). Export what `packages/postgres/src/index.ts` exports for its neighbours.
    - _Requirements: 1.1, 1.3, 2.5, 2.6, 2.7, 3.1, 4.3, 4.5_
  - [ ] 2.2 In `packages/application/src/memory.ts` add `FACTS_GIVEN_MAX`, `FACTS_MERGE_AT`, `FACT_STALE_MS`, `FACT_SOURCES_MAX`, `factsGiven` and the keeper choice for a group.
    - _Requirements: 2.5, 6.1, 6.2, 6.4, 6.5_
  - [ ]* 2.3 Write the property tests
    - **Property 1: `factsGiven` returns at most 12, all when there are 12 or fewer, in Fact_Rank order, the same for any input order, with no count for a fact seen once.**
    - **Property 2: the keeper of a group has the greatest `lastSeenAt` and the merged count is the sum.**
    - **Validates: Requirements 2.5, 6.1, 6.2, 6.4, 6.5**
  - [ ] 2.4 Write the database integration tests for the three repository methods in `packages/postgres/src/world-fact-merge.integration.test.ts`: only the caller's World and organization change, a merge naming another World's or a retired fact changes nothing, a merge is all or nothing, Sources are kept newest first and capped at 20, and a bump never lowers a count.
    - _Requirements: 2.5, 2.6, 2.7, 4.3, 4.5_
  - [ ] 2.5 Add the three methods to the in-memory stand-ins that implement `ChannelRepository` in the existing tests, and list each in the pull request.
  - Proved by: `packages/application/src/memory.property.test.ts` (or the file the other memory property tests use), `packages/postgres/src/world-fact-merge.integration.test.ts`, and the build, lint and test counts.

- [ ] 3. The model and the worker
  - [ ] 3.1 In `packages/application/src/channel.ts` add `seenAgain` to `Established`, `validateEstablished`, `ESTABLISH_SCHEMA` and `ESTABLISH_SYSTEM`, and map it in `shortEstablish` (`packages/application/src/short-ids.ts`).
    - _Requirements: 1.1, 1.2, 1.5_
  - [ ] 3.2 Add `ChannelModel.mergeFacts`, its input and output types, schema, `FACT_MERGE_SYSTEM`, `shortFactMerge`, `validateFactMerge`, the Bedrock implementation beside `establish`, and `"merge_facts"` in the rescue-note call names. Add the same method to every other `ChannelModel` implementation and stand-in so the build stays clean.
    - _Requirements: 2.3, 2.4_
  - [ ]* 3.3 Write the property test
    - **Property 3: `validateFactMerge` never returns an id twice, an id not held, or a group of fewer than two.**
    - **Validates: Requirements 2.4**
  - [ ] 3.4 In `apps/api/src/channel-work.ts`: count Borne_Out claims in the wrap-up's facts step (checked with `checkFactSources`, once per fact, in the same transaction as the add and retire), enqueue `merge_facts` after an add that leaves 10 or more active, add the `merge_facts` handler, and add the stale check to `heartbeat`. Use `factsGiven` in `loadScene`.
    - _Requirements: 1.1 to 1.4, 1.6, 2.1 to 2.8, 3.1 to 3.4, 6.1 to 6.5_
  - [ ] 3.5 Write the worker tests in Design, Testing, in `apps/api/src/channel-work.test.ts` as new `it` cases, or a new `channel-work.facts.test.ts`, without changing an existing case.
    - _Requirements: 1.1 to 1.6, 2.1 to 2.8, 3.1 to 3.4, 6.3_
  - [ ] 3.6 Add the code check for the seeded repeated trigger (30 repeats end with one fact, count above one) and the check that no turn input lists more than 12 facts, on the code's own stand-in model, so it costs nothing.
    - _Requirements: 7.1, 7.2_
  - Proved by: `apps/api/src/channel-work.test.ts` (and `channel-work.facts.test.ts` if added) with its existing cases unchanged, and the build, lint and test counts.

- [ ] 4. Close the story in the docs
  - [ ] 4.1 In `.kiro/specs/grounded-memory-and-continuity/requirements.md`, add one line under Requirement 6.3 saying that [Merge the World's facts](../merge-the-world-s-facts/requirements.md) Requirement 6 replaces it. Do not touch the frozen `dead-reckoning` spec.
  - [ ] 4.2 Set the story's line in `docs/epics/mates-and-the-channel.md` to done, with the build pull request number, once groups 1 to 3 are reviewed. Group 5 stays the owner's to tick.
  - [ ] 4.3 Run the checks. If only Markdown changed in this group, say they were skipped for it.
  - Proved by: a diff showing only those lines changed.

- [ ] 5. Owner: measure it on the live World (needs the owner)
  - [ ] 5.1 Before deploying, record the live freshness (`npm run channel:freshness`) and the number of facts given per turn, read through the Animates MCP's turn facts, for a day of the cottage World.
    - _Requirements: 7.3_
  - [ ] 5.2 Deploy the story, as the owner does for any story, and apply the migration. This step is the owner's.
  - [ ] 5.3 After a day live, record the same two measures and compare. Check that no turn lists more than 12 facts, that the repeated facts are fewer, and read a sample of merged and retired facts in the database for wrong merges.
    - _Requirements: 7.3_
  - [ ] 5.4 Run the scene evals and compare with the last run. The owner decides whether the 12, the 10 and the 30 days stand.
    - _Requirements: 7.4, 7.5_
