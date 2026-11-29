# Implementation Plan: Episodes tell the World's story

## Overview

Groups 1 to 7 build the whole story on one branch and end in one pull request. Groups 5 and 8 call hosted models and are run by hand, never by `npm test`. Group 9 needs the owner.

Every group ends with `npm run build`, `npm run lint` and `npm test`, with `POSTGRES_TEST_DATABASE_URL` forwarded on the command line from `~/dead-reckoning-test.env`. Each report gives the count of tests that ran, with none skipped. A group's checks must pass before the next group starts.

Rules that hold for every group:

- No test calls a real model. Model calls in tests use a stub client with the `send(ConverseCommand)` shape that `plan.ts` already accepts.
- **Migration number.** Before group 1, confirm the next free migration number on `origin/main` and on every open story branch. At the time of writing, 087 (A World keeps its decisions), 088 (Camera detections with clips), 089 (A Mate learns its way around) and 090 (Character continuity views) are taken on open branches, and 091 is claimed by Choose when the Channel is public, so this story was written as `1762100000092`. When main merged in, it had taken 087 to 095 (095 is Choose when the Channel is public's, which took 095, not 091), and no open branch claimed 096 or higher, so the migration was renumbered `1762100000096`.
  - Add one migration and never edit an existing one.
  - Update `packages/postgres/MIGRATIONS.md` in the same commit.
  - Give the migration a `-- Down Migration` section.
- Never weaken or replace a row-level security policy. Add no grant beyond what the design lists.
- Nothing the Mates or the Director are given may change. Group 2's identity test is the proof, and it must stay green in every later group.
- Existing tests change only where this story replaces what they check. The pull request lists each changed test and the requirement that replaces it.
- No Mate, World or member name appears in `packages/episodes/src` outside tests and fixtures.
- Before the pull request is opened, run `git fetch origin` and merge `origin/main`.
- Do not run `DROP DATABASE`. Name any throwaway database `dr_etws_…` and leave it for the owner to drop.

## Tasks

- [x] 1. The database
  - [x] 1.1 Add migration `1762100000096_episodes_tell_the_world_s_story.sql` as in the design's Migration section: the `mate_thought_select_episode` policy, then `app.world_summary_version` with its grant (SELECT only), RLS, read policy, the `SECURITY DEFINER` append trigger on insert or update of `app.world_summary`, and the delete trigger. Add the Down section.
    - _Requirements: 1.8, 9.1, 9.5, 9.6_
  - [x] 1.2 Add one entry to `packages/postgres/MIGRATIONS.md`.
  - [x] 1.3 Add `world_summary_version` to `packages/postgres/src/world-isolation-manifest.ts`, mirroring `world_summary`.
    - _Requirements: 9.5_
  - [x] 1.4 Write database tests in `packages/postgres/src/episodes-history.integration.test.ts`. The character agent:
    - reads Thoughts under `episode_write`;
    - still reads them under `character_write`;
    - reads none of another World's;
    - cannot insert, update or delete a Summary_Version.

    A member reads no Thoughts. Saving the summary twice keeps two versions in order. Deleting the summary deletes its versions.
    - _Requirements: 1.8, 9.1, 9.5, 9.6_
  - [x] 1.5 Run the checks on a database with every migration applied from nothing, and report the counts and that the database tests ran.

- [x] 2. Belief_History
  - [x] 2.1 Add `stampBeliefs(previous, next, at)` to `packages/application/src/memory.ts`, as in the design.
    - _Requirements: 9.2, 9.3_
  - [x] 2.2 Call it at the two places `apps/api/src/channel-work.ts` saves a Mate's continuity: after Consolidation and after reflection.
    - _Requirements: 9.2_
  - [x] 2.3 Property test: `earlier` changes only when the wording or disposition changes, holds at most 5 entries newest first, and keeps `formedAt` absent for a belief stored without it.
    - _Requirements: 9.2, 9.3_
  - [x] 2.4 Identity test (Requirement 9.4): build the inputs of a Mate's Thought, line, reflection and Consolidation, and the Director's input, from a continuity with and without the new fields, and assert the JSON is identical. Do the same with and without Summary_Versions present.
    - _Requirements: 9.4_

- [x] 3. Load the day
  - [x] 3.1 Extend `DayRecords` and `loadDay` in `packages/postgres/src/episode-repository.ts` with every row in the design's "Loading the day" table, and stop reading `app.character_turn`. Keep today's Observation filters exactly as they are, and also return the ids of the day's Observations that fail them.
    - _Requirements: 1.1, 1.2, 1.4, 1.7, 2.1, 6.2_
  - [x] 3.2 Database tests: a seeded day returns its lines, Thoughts (said and unsaid), actions linked to their lines, facts changed that day, Memories kept that day, Beliefs with their history, the Summary_Version from before local midnight (or the current summary when no version is that old), the Crew with profiles and voices, members' names, and earlier episodes' Open_Questions and covers. A heard reading and a hidden capability appear only among the excluded ids. Nothing is written.
    - _Requirements: 1.1, 1.4, 1.7, 2.1, 6.2_

- [x] 4. Day_Material
  - [x] 4.1 Replace the types in `packages/episodes/src/types.ts` with Day_Material, Moment, Episode_Plan and Shot as in the design. Remove `SPEAKERS`.
  - [x] 4.2 Rewrite `assembleDay` in `packages/episodes/src/assemble.ts`: short keys from `short-ids.ts`, grouping into Moments, whole-Moment exclusions, member pictures dropped with their words kept, the budget with `leftOut`, and the skip rule of 21.7 unchanged.
    - _Requirements: 1.1–1.6_
  - [x] 4.3 Tests in `assemble.test.ts` for each grouping rule and each exclusion, the budget order, and that the same rows always give the same keys.
    - _Requirements: 1.3–1.6_

- [x] 5. Record the eval days and the before plans (by hand: calls models)
  - [x] 5.1 Add `apps/api/scripts/episode-eval.ts` and `npm run episode:eval`, with `--record`. It plays `scenes/day-story-cottage.json` and `scenes/day-calm-home.json` once through the scene-test machinery, turns the in-memory World's rows into `DayRecords`, and saves `apps/api/scripts/episodes/<scene>.day.json` (the `DayRecords`, plus the Day_Material from `assembleDay`).
    - _Requirements: 8.1_
  - [x] 5.2 Add `--before`, which runs the planner as it is today on what today's `loadDay` would return for the same day: the Observations and no Channel. That is exactly what production does now. Run it three times per day and save the plans under `apps/api/scripts/episodes/before/`. Commit the day files and the before plans. They are fixture data with no real person in them.
    - _Requirements: 8.4_

- [x] 6. The Episode_Writer
  - [x] 6.1 Rewrite `packages/episodes/src/plan.ts`. Write the generic instructions in the design's Instructions section, with no premise or name. Add the story call and the script call, each with schemas whose enums are built from the day's keys, and parse inside the retry loop. Each call gets one retry carrying the problems, and the episode fails with the reasons after that. `EPISODE_MODEL_ID` selects the model.
    - _Requirements: 2.1–2.5, 3.1–3.8, 4.1–4.7, 6.2, 6.3, 7.2_
  - [x] 6.2 Rewrite `packages/episodes/src/validate.ts` with every check in the design's checks section.
    - _Requirements: 3.3, 3.4, 4.1–4.6, 7.1, 7.3_
  - [x] 6.3 Tests:
    - `validate.test.ts`: a passing plan, and a failing plan for each rule;
    - `plan.test.ts`: unparseable then valid gives a plan; invalid twice fails with reasons; a story-call failure is retried; enums hold only the day's keys.
    - _Requirements: 7.1–7.3_
  - [x] 6.4 Move `plan.ts` and `validate.ts` off the old types that groups 1 to 4 kept in `legacy-types.ts`, once task 5.2's `--before` run has been run with the old planner. `legacy-types.ts` itself is deleted in 7.6, because `render.ts`, `produce.ts`, `voice.ts` and `daily-job.ts` still use it until then.

- [ ] 7. Voice, render, store and review
  - [x] 7.1 `voice.ts`: drop `VOICES` and choose the voice with `speechVoiceFor(profile.speechVoice, speechVoicesFor("generative"))`. `@dead-reckoning/application` is already a dependency of `packages/episodes` (group 4), and `assembleDay` already sets each Crew member's `voice` this way.
    - _Requirements: 2.2, 5.1–5.4_
  - [x] 7.2 `produce.ts` and `render.ts`:
    - the speaker's name comes from the Crew;
    - a Thought gets its own label and caption style;
    - member text is shown with no voice, for the time the design gives;
    - the series is the World's name;
    - "previously" uses the earlier episode's cover;
    - delete `EXPERIENCE_SERIES` from `daily-job.ts`.
    - _Requirements: 2.2, 4.3, 4.4, 5.3, 6.4_
  - [x] 7.3 `daily-job.ts`: store the plan with stored ids, the Day_Story, `openQuestions`, `leftOut` and the model id. An `EpisodePlanError` from the writer ends the episode `failed`, with its problems as the reason (Requirement 7.2). Add `--plan-only --out DIR` to `cli/daily.ts`, which writes `plan.json` and `day.json` locally and stores and renders nothing.
    - _Requirements: 3.8, 6.3, 6.5, 8.6_
  - [x] 7.4 `apps/mission-control/src/Episodes.tsx`: show reviewers the throughline (or "No story today") and the Open_Questions under the summary.
    - _Requirements: 3.8_
  - [x] 7.5 Rewrite the tests that pin two speakers with fixture Crews. Add the no-names test, the voice tests, and a render test with a Thought and a member line.
    - _Requirements: 2.2, 5.2, 7.3_
  - [x] 7.6 Delete the old path that groups 1 to 4 kept:
    - `packages/episodes/src/legacy-types.ts`: the old `EpisodeMaterial`, `MaterialItem`, `MaterialKind`, `PreviousEpisode`, `SPEAKERS`, `Speaker`, `BEATS`, `Beat`, `Shot` and `EpisodePlan`;
    - `packages/episodes/src/legacy-plan.ts` (the old `generateEpisodePlan`, exported as `generateLegacyEpisodePlan`) and `legacy-validate.ts` (the old checks and `visualItems`), which `produce.ts`, `render.ts` and the Episode_Eval's `--before` still use until then;
    - `packages/episodes/src/legacy-assemble.ts` (`assembleLegacyDay`, `LegacyDayInput`, `LegacyAssembledDay`, `LegacyMediaFetcher`) and its export from `packages/episodes/src/index.ts`;
    - in `daily-job.ts`, the `assembleLegacyDay` call, the old `EpisodeMaterial` type and `EXPERIENCE_SERIES`, moving the job to `assembleDay` and Day_Material;
    - `render.ts`, `produce.ts` and `voice.ts` imports from `./legacy-types.js`;
    - the tests still on the old path: `daily.test.ts` (it tests `assembleLegacyDay`), `episodes.test.ts` and `social/daily-drafts.test.ts` (types from `legacy-types.js`), rewritten with fixture Crews in 7.5.
  - [ ] 7.7 Open the pull request. It lists each changed test and the requirement that replaces it.

- [x] 8. Choose the model (by hand: calls models)
  - [x] 8.1 Run `npm run episode:eval -- --runs 3 --judge <judge>` for each candidate writer: Kimi K3, a Claude model on Bedrock and a Gemini model on Vertex. Save the Scorecard beside the before plans, as `apps/api/scripts/episodes/scorecard.md`, and say which model wins and why.
    - _Requirements: 8.2–8.5_
  - [x] 8.2 Set `EPISODE_MODEL_ID` for the `animates-episodes` task in `infra/aws/deploy.sh`, replacing its `BEDROCK_MODEL_ID`.
    - _Requirements: 8.5_
  - [x] 8.3 Only if 8.1 chose a Gemini model (not needed: 8.1 chose Kimi K3):
    - move `VertexChannelClient` and `googleTokens` to `packages/application`, with `apps/api` importing them from there;
    - give the episode CLI the same client for `gemini-` ids;
    - add `animates-episodes-task` to the Google Workload Identity binding the web task role has. The owner applies that binding change.
    - _Requirements: 8.5_

- [ ] 9. The owner decides and it ships
  - [ ] 9.1 The owner reads the before and after plans for the story day in the Scorecard. They then run `--plan-only` for a recent day of the live World on the Mac, read that plan, and decide whether it ships. The live plan stays on the Mac.
    - _Requirements: 8.6_
  - [ ] 9.2 After the merge: apply migration 096 to production with the owner's migrate command, deploy, and press Regenerate on the latest draft to check one real rendered episode.
  - [ ] 9.3 Update `apps/docs/src/content/docs/channel-and-episodes.mdx` to match the rewritten `.kiro/steering/daily-episodes.md`, once the other open edit to that page is committed.
  - [ ] 9.4 Set the story to `done` in `docs/epics/feed-management.md`.
