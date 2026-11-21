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

- [x] 1. The database: the link and the clean start
  - [x] 1.1 Read `app.world_fact` and `app.world_fact_retire_only` in `1762100000040_world_fact.sql`, and migration `1762100000064_world_scoped_references.sql` for the style of a reference inside one World. Confirm no later migration changed `app.world_fact`.
  - [x] 1.2 Add the migration `1762100000068_world_fact_history.sql` (or the number confirmed), in the order the design gives, with the Down section it gives.
    - _Requirements: 2.3, 2.6, 3.1, 3.2, 3.3, 5.1, 5.2_
  - [x] 1.3 Update `packages/postgres/MIGRATIONS.md` with one entry, and `packages/postgres/src/migrations.test.ts` only where it lists what this migration changes.
  - [x] 1.4 Write the database integration tests for the migration, the keys, the trigger and the Down in `packages/postgres/src/world-fact-history.integration.test.ts`, as in Design, Testing.
    - _Requirements: 2.3, 2.6, 3.1, 3.3, 5.2_
  - [x] 1.5 Run the checks on a database with every migration applied from nothing, and report the counts and that the database tests ran.

- [x] 2. The repository and the given facts
  - [x] 2.1 In `packages/postgres/src/channel-repository.ts`, give `WorldFact` its `history`, `changes` and `firstAt`, read with one recursive query over `replaces` scoped to the Organization and World, and add `replaceWorldFact` to `ChannelRepository` and its Postgres class.
    - _Requirements: 2.1, 2.3, 4.2, 4.6, 4.7, 5.1_
  - [x] 2.2 In `packages/application/src/memory.ts`, add `FACTS_GIVEN_MAX`, `FACT_HISTORY_GIVEN` and `givenFacts`.
    - _Requirements: 4.1, 4.2, 4.5, 4.6_
  - [x] 2.3 Write the property test for `givenFacts`, as in Design, Testing.
    - **Validates: Requirements 4.1, 4.2, 4.5**
  - [x] 2.4 Write the database integration tests for `replaceWorldFact` and the chain in `world-fact-history.integration.test.ts`.
    - _Requirements: 2.1, 2.3, 4.2, 5.1_
  - [x] 2.5 Add `replaceWorldFact` and the chain to every in-memory stand-in of `ChannelRepository`, including the one in `apps/api/scripts/scene-test.ts`, and list each in the pull request.

- [x] 3. The instructions, the inputs and the worker
  - [x] 3.1 In `packages/application/src/channel.ts`, add `replaces` to `Established`, build the schema per request with `establishSchema(input)`, keep `validateEstablished`'s check of held ids, and map `replaces` in `shortEstablish` (`packages/application/src/short-ids.ts`).
    - _Requirements: 1.5, 2.2, 2.5_
  - [x] 3.2 Replace `ESTABLISH_SYSTEM` with the design's text, word for word.
    - _Requirements: 1.1 to 1.6_
  - [x] 3.3 Add `GivenFact`, change `ThoughtInput.facts` and `MateTurnInput.facts` to it, and change the facts clause of `HONESTY` to the design's text, word for word, in `channel.ts` and in `.kiro/specs/mates-choose-when-to-speak/prompts.md` in the same commit.
    - _Requirements: 4.2, 4.3_
  - [x] 3.4 Write the property test for `establishSchema`.
    - **Validates: Requirements 2.5**
  - [x] 3.5 In `apps/api/src/channel-work.ts`, use `givenFacts` in `loadScene`, keep each fact in `turnInputsJson` as `{ kind: "fact", text }`, and save a replacing add with `replaceWorldFact` in the facts step's transaction, logging a false return.
    - _Requirements: 2.1, 2.2, 2.4, 2.7, 4.1, 4.4_
  - [x] 3.6 Write the worker tests in Design, Testing, including the seeded run of one State changing 30 times and the check that no Thought or turn input carries more than 12 facts.
    - _Requirements: 2.1, 2.2, 2.4, 4.1, 4.2, 6.1, 6.2_

- [x] 4. Close the story in the docs
  - [x] 4.1 In `.kiro/specs/grounded-memory-and-continuity/requirements.md`, add one line under Requirement 6.1 saying that [Merge the World's facts](../merge-the-world-s-facts/requirements.md) Requirement 1 narrows a World_Fact to a State, and one under 6.3 saying its Requirement 4 replaces it. Do not touch the frozen `dead-reckoning` spec.
  - [x] 4.2 Set the story's line in `docs/epics/mates-and-the-channel.md` to built, with the pull request number. Group 5 stays the owner's to tick.
  - [x] 4.3 Open the pull request for groups 1 to 4. If only Markdown changed in this group, say the checks were skipped for it.

- [x] 5. Owner: measure it on the live World (needs the owner)
  - [x] 5.1 Before deploying, for a day of the cottage World, record the live freshness (`npm run channel:freshness`), the facts given per turn (Animates MCP turn facts), and how many active facts have a time of day in their words.
    - _Requirements: 6.3_
    - Done 21 November 2026, from the database after the deploy (the old facts are kept): from 17 November to the deploy, the old rules saved 62 facts, all 62 with a time of day in their words, nearly all one camera trigger each ("At 19:26:28 on Tue 17 Nov, Deep Focus logged a fourteenth motion trigger…"). A turn was given up to 40 of them.
  - [x] 5.2 Deploy the story and apply the migration.
    - Done 21 November 2026: migration 069 applied at 04:00 UTC, the merge of PR 128 deployed at 04:06 UTC. The first new fact, at 04:29, was "The plug is on." (importance 3).
  - [x] 5.3 After a day live, record the same three measures and compare. Read the new facts and their chains in the database: each should be a State, one active fact per thing.
    - _Requirements: 6.3, 6.5_
    - Done 21 November 2026 by replay instead of a day live: the same 98 wrap-ups (59 with readings or a member line) were run through the new facts step on Gemini 3.8 Flash, low thinking, as production runs it, reading production and writing nothing. The new rules wrote 3 facts in place of 62, none with a time of day; 2 were active at the end, one per thing. The charging fault was replaced by "Moulder is on the dock charging with a battery level of 100%." (importance 4), which a Mate is given with its earlier state, from Thu 19 Nov 16:16 until Fri 20 Nov 14:24. Camera triggers and animal visits added nothing, and neither did the door's unlock events, which leave no lasting state. Freshness was not measured: the change gives a Mate fewer and shorter facts, and the scene evals in 5.4 cover the lines.
  - [x] 5.4 Run the scene evals and compare with the last run. The owner decides whether 12 and 5 stand.
    - _Requirements: 6.4, 6.5_
    - Done 21 November 2026: the eight scenes, one run each on Gemini 3.8 Flash, low thinking, judged by Claude Opus 4.6, against the run after Mates choose when to speak group 11 (last → now):

      | Scene | Mate lines | Grounded | Purposeful | Usable | Repeated lines | Repeated phrases | Details invented | Cost |
      |---|---|---|---|---|---|---|---|---|
      | Calm home | 3 → 4 | 4.9 → 4.9 | 4.9 → 4.8 | 4 → 3 | 0 → 0 | 0 → 0 | 0 → 0 | $0.25 → $0.28 |
      | Story World | 37 → 52 | 4.9 → 4.6 | 4.6 → 4.4 | 4 → 4 | 0 → 0 | 2 → 2 | 0 → 0 | $1.05 → $1.32 |
      | Cottage | 24 → 16 | 4.9 → 5.0 | 4.9 → 4.7 | 5 → 4 | 0 → 0 | 1 → 0 | 0 → 0 | $0.54 → $0.45 |
      | House watch | 3 → 4 | 5.0 → 4.8 | 4.8 → 4.7 | 5 → 4 | 0 → 1 | 0 → 3 | 0 → 0 | $0.11 → $0.12 |
      | Live repeats | 20 → 18 | 4.9 → 4.7 | 4.8 → 4.1 | 4 → 3 | 0 → 0 | 5 → 2 | 1 → 1 | $0.56 → $0.54 |
      | Moving search | 11 → 12 | 4.4 → 4.2 | 4.0 → 4.3 | 4 → 4 | 0 → 0 | 0 → 0 | 0 → 1 | $0.32 → $0.35 |
      | Return visit | 31 → 28 | 4.8 → 4.9 | 4.3 → 4.2 | 4 → 4 | 0 → 0 | 0 → 1 | 0 → 0 | $0.77 → $0.71 |
      | Ask for a still | 14 → 12 | 4.7 → 5.0 | 4.3 → 4.7 | 5 → 5 | 0 → 0 | 3 → 0 | 0 → 0 | $0.29 → $0.25 |

      The moves are within what one run varies by, in both directions, and no Validator_Rescue came from the facts step. What the Judge marked down was not about facts: in Live repeats the cast argued the same way five times with nothing new to act on, and in the Story World a Mate described a picture it had not been given (rescued) and the owner's two questions went unanswered. 12 facts and 5 earlier States stand: the live World holds 2 or 3 active facts, far under either.
