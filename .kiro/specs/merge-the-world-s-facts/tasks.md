# Implementation Plan: Merge the World's Facts

## Overview

Groups 1 to 4 build the whole story on one branch and end in one pull request. They need no deploy, no live World and no hardware. Every group ends with `npm run build`, `npm run lint` and `npm test`, with `POSTGRES_TEST_DATABASE_URL` forwarded on the command line from `~/dead-reckoning-test.env` (sourcing the file alone has not been enough in a worker's shell), and reports the count of tests that ran, with none skipped. A group's checks must pass before the next group starts.

Group 5 needs the owner and is the last.

Rules that hold for every group:

- The worker SHALL NOT call a real model. Every model call in tests uses a stub `ChannelModel`, as `apps/api/src/channel-work.test.ts` does.
- Before group 1, confirm the migration number: the next free number on `origin/main` and in every open story branch. It is 1762100000068 at the time of writing. Add one migration. Never edit an existing one. Update `packages/postgres/MIGRATIONS.md` in the same commit, and give the migration a `-- Down Migration` section.
- Never weaken or replace a row-level security policy, and add no grant and no policy.
- Existing tests change only where this story replaces what they check. The pull request lists each changed test and the requirement that replaces it. A test of behaviour that should still hold must pass unchanged. If one fails, stop and ask.
- No test is optional.
- Before the pull request is updated, run `git fetch origin` and merge `origin/main`.
- Do not run `DROP DATABASE`. Name any throwaway database `dr_mwf_…` and leave it for the owner to drop.

## Tasks

- [ ] 1. The database: the link and the clean start
  - [ ] 1.1 Read `app.world_fact` and `app.world_fact_retire_only` in `1762100000040_world_fact.sql`, and migration `1762100000064_world_scoped_references.sql` for the style of a reference inside one World. Confirm no later migration changed `app.world_fact`.
  - [ ] 1.2 Add the migration `1762100000068_world_fact_history.sql` (or the number confirmed), in the order the design gives, with the Down section it gives.
    - _Requirements: 2.3, 2.6, 3.1, 3.2, 3.3, 5.1, 5.2_
  - [ ] 1.3 Update `packages/postgres/MIGRATIONS.md` with one entry, and `packages/postgres/src/migrations.test.ts` only where it lists what this migration changes.
  - [ ] 1.4 Write the database integration tests for the migration, the keys, the trigger and the Down in `packages/postgres/src/world-fact-history.integration.test.ts`, as in Design, Testing.
    - _Requirements: 2.3, 2.6, 3.1, 3.3, 5.2_
  - [ ] 1.5 Run the checks on a database with every migration applied from nothing, and report the counts and that the database tests ran.

- [ ] 2. The repository and the given facts
  - [ ] 2.1 In `packages/postgres/src/channel-repository.ts`, give `WorldFact` its `history`, `changes` and `firstAt`, read with one recursive query over `replaces` scoped to the Organization and World, and add `replaceWorldFact` to `ChannelRepository` and its Postgres class.
    - _Requirements: 2.1, 2.3, 4.2, 4.6, 4.7, 5.1_
  - [ ] 2.2 In `packages/application/src/memory.ts`, add `FACTS_GIVEN_MAX`, `FACT_HISTORY_GIVEN` and `givenFacts`.
    - _Requirements: 4.1, 4.2, 4.5, 4.6_
  - [ ] 2.3 Write the property test for `givenFacts`, as in Design, Testing.
    - **Validates: Requirements 4.1, 4.2, 4.5**
  - [ ] 2.4 Write the database integration tests for `replaceWorldFact` and the chain in `world-fact-history.integration.test.ts`.
    - _Requirements: 2.1, 2.3, 4.2, 5.1_
  - [ ] 2.5 Add `replaceWorldFact` and the chain to every in-memory stand-in of `ChannelRepository`, including the one in `apps/api/scripts/scene-test.ts`, and list each in the pull request.

- [ ] 3. The instructions, the inputs and the worker
  - [ ] 3.1 In `packages/application/src/channel.ts`, add `replaces` to `Established`, build the schema per request with `establishSchema(input)`, keep `validateEstablished`'s check of held ids, and map `replaces` in `shortEstablish` (`packages/application/src/short-ids.ts`).
    - _Requirements: 1.5, 2.2, 2.5_
  - [ ] 3.2 Replace `ESTABLISH_SYSTEM` with the design's text, word for word.
    - _Requirements: 1.1 to 1.6_
  - [ ] 3.3 Add `GivenFact`, change `ThoughtInput.facts` and `MateTurnInput.facts` to it, and change the facts clause of `HONESTY` to the design's text, word for word, in `channel.ts` and in `.kiro/specs/mates-choose-when-to-speak/prompts.md` in the same commit.
    - _Requirements: 4.2, 4.3_
  - [ ] 3.4 Write the property test for `establishSchema`.
    - **Validates: Requirements 2.5**
  - [ ] 3.5 In `apps/api/src/channel-work.ts`, use `givenFacts` in `loadScene`, keep each fact in `turnInputsJson` as `{ kind: "fact", text }`, and save a replacing add with `replaceWorldFact` in the facts step's transaction, logging a false return.
    - _Requirements: 2.1, 2.2, 2.4, 2.7, 4.1, 4.4_
  - [ ] 3.6 Write the worker tests in Design, Testing, including the seeded run of one State changing 30 times and the check that no Thought or turn input carries more than 12 facts.
    - _Requirements: 2.1, 2.2, 2.4, 4.1, 4.2, 6.1, 6.2_

- [ ] 4. Close the story in the docs
  - [ ] 4.1 In `.kiro/specs/grounded-memory-and-continuity/requirements.md`, add one line under Requirement 6.1 saying that [Merge the World's facts](../merge-the-world-s-facts/requirements.md) Requirement 1 narrows a World_Fact to a State, and one under 6.3 saying its Requirement 4 replaces it. Do not touch the frozen `dead-reckoning` spec.
  - [ ] 4.2 Set the story's line in `docs/epics/mates-and-the-channel.md` to built, with the pull request number. Group 5 stays the owner's to tick.
  - [ ] 4.3 Open the pull request for groups 1 to 4. If only Markdown changed in this group, say the checks were skipped for it.

- [ ] 5. Owner: measure it on the live World (needs the owner)
  - [ ] 5.1 Before deploying, for a day of the cottage World, record the live freshness (`npm run channel:freshness`), the facts given per turn (Animates MCP turn facts), and how many active facts have a time of day in their words.
    - _Requirements: 6.3_
  - [ ] 5.2 Deploy the story and apply the migration.
  - [ ] 5.3 After a day live, record the same three measures and compare. Read the new facts and their chains in the database: each should be a State, one active fact per thing.
    - _Requirements: 6.3, 6.5_
  - [ ] 5.4 Run the scene evals and compare with the last run. The owner decides whether 12 and 5 stand.
    - _Requirements: 6.4, 6.5_
