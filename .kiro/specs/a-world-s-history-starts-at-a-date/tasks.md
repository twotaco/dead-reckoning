# Implementation Plan: A World's history starts at a date

## Overview

Groups 1 to 5 build the whole story on one branch and end in one pull request. They need no deploy, no live World and no hardware. Every group ends with `npm run build`, `npm run lint` and `npm test`, with `POSTGRES_TEST_DATABASE_URL` forwarded on the command line from `~/dead-reckoning-test.env` (sourcing the file alone has not been enough in a worker's shell), and reports how many tests ran, passed and were skipped, and that the database tests ran. A group's checks must pass before the next group starts.

Each group ends with a review of its own diff against `requirements.md` and `design.md`: what it added, what it changed, which tests prove it, and anything the spec did not settle. Fix what the review finds before moving on.

Group 6 needs the owner and is the last.

Rules that hold for every group:

- Before group 1, confirm the migration number: the next free number on `origin/main` and in every open story branch (`git ls-tree -r --name-only origin/<branch> packages/postgres/migrations`). It is 098 on `origin/main` at the time of writing. Add one migration. Never edit an existing one. Update `packages/postgres/MIGRATIONS.md` in the same commit, and give the migration a `-- Down Migration` section.
- Never weaken or replace a row-level security policy. Add no grant on an existing table. The only new grant is EXECUTE on `app.set_history_start`, and the only new table grant is SELECT on `app.world_history_reset`.
- No test calls a real model. Every model call in tests uses a stub `ChannelModel`, as `apps/api/src/channel-work.test.ts` does.
- Existing tests change only where this story replaces what they check, and the pull request lists each with the requirement. A test of behaviour that should still hold must pass unchanged. If one fails, stop and ask.
- No test is optional.
- Do not run `DROP DATABASE`. Name any throwaway database `dr_awhs_…` and leave it for the owner to drop.
- Before the pull request, run `git fetch origin` and `git merge origin/main` in the worktree, resolve conflicts, and rerun the checks.

## Tasks

- [ ] 1. The database and the pure helpers
  - [ ] 1.1 Confirm the next free migration number. Add `1762100000NNN_a_world_s_history_starts_at_a_date.sql` exactly as the design's migration section gives it: `app.environment.history_starts_on`, `app.world_history_reset` with its index, SELECT grant, forced RLS and select policy, `app.set_history_start(uuid, date)` with its checks, Snapshot, Reset, restore and consume, the revoke and grant, and the Down section. Add its `packages/postgres/MIGRATIONS.md` entry in the same commit.
    - _Requirements: 1.1 to 1.5, 5.1 to 5.7, 6.1 to 6.7, 9.1 to 9.5_
  - [ ] 1.2 Add `packages/domain/src/history.ts` with `continuitySince` and `mergeContinuitySince`, export them from `packages/domain/src/index.ts`, and write `packages/domain/src/history.test.ts` with Property 2, missing times, people's names, and beliefs, goals and relationships passing through unchanged.
    - _Requirements: 4.1 to 4.5_
  - [ ] 1.3 Add `world_history_reset` to `packages/postgres/src/world-isolation-manifest.ts` after `world_summary`, with a seed, `read("administrator")`, no writer and the `definerOnly` note.
    - _Requirements: 9.1, 9.4_
  - [ ] 1.4 Write `packages/postgres/src/world-history-start.integration.test.ts`: the migration leaves every World at null; a forward move snapshots and resets beliefs, goals, relationships and the summary while memories and people stay; the same date does nothing; a second forward move snapshots the rebuilt state; a move back restores and consumes the right snapshots; a move to null restores the first; a forward move after that snapshots the restored state; a non-owner and a background agent are refused; the Snapshot table's RLS and grants. Run it against a database with every migration applied from nothing.
    - _Requirements: 1.2, 5.1 to 5.7, 6.1 to 6.7, 9.1 to 9.5_
  - [ ] 1.5 Run `npm run build`, `npm run lint` and `npm test` with the database environment forwarded, and report the counts and that the database tests ran.
  - [ ] 1.6 Review group 1: read the migration and the helpers against Requirements 1, 4, 5, 6 and 9; confirm the Down section restores the schema; report what the review found and fix it.

- [ ] 2. The setting and the read filters
  - [ ] 2.1 In `packages/postgres/src/world-setup-repository.ts`, add `validHistoryStartsOn`, `WorldSetupRepository.setHistoryStart` and its implementation calling `app.set_history_start`, and export `validHistoryStartsOn` from `packages/postgres/src/index.ts`.
    - _Requirements: 2.2, 2.3, 2.4_
  - [ ] 2.2 In `packages/postgres/src/world-repository.ts`, add `historyStartsOn` and `historyStartsAt` to `WorkspaceSnapshot.environment`, read them in `loadWorkspace`, and filter the queries the design lists: `reports`, `turns`, `unanswered`, `channel`, device `last_spoken`, `body_facts`, `body_searches`, `last_own_move_at`, `recent_stills`, and the capability `latest` lateral. Add the same fields to `ChannelSetting` and `readChannelSetting`.
    - _Requirements: 3.1, 3.2, 3.3_
  - [ ] 2.3 In `packages/postgres/src/channel-repository.ts`, add `WorldDirection.historyStartsAt` and the `from` parameter to every method in the design's table, including the visible-chain `changes` and `firstAt` for `worldFacts` and `worldDecisions`, and the media-time filter on `publicStillKey`, `publicClipKey`, `clipIds` and `detectionClips`. In `packages/postgres/src/device-action-repository.ts`, add `from` to `latest`, `proposals` and `recentActionsForMate`.
    - _Requirements: 3.1 to 3.6_
  - [ ] 2.4 In `apps/api/src/app.ts`, accept `historyStartsOn` in `PATCH /api/worlds/:environmentId` (absent unchanged, null cleared, a valid date, anything else 400 with nothing saved). In `apps/api/src/user-worlds.ts`, add `historyStartsOn` to `MemberWorldView.world`, pass the history start in `getWorld`, `channelBefore`, `channelAfter`, `getMateInnerLife`, `still`, `clipVideo`, `deviceActivity` and `deviceClips`, and filter the Mate inner life with `continuitySince`. In `apps/api/src/animates-world.ts`, pass the effective public time through `clipsOf` into `clipIds` and `detectionClips`, and the history start through the member `clipsOf` calls.
    - _Requirements: 2.1 to 2.6, 3.1, 3.2, 3.6_
  - [ ] 2.5 Write `packages/postgres/src/history-reads.integration.test.ts` for every filtered repository read, including the visible chain and the `loadWorkspace` filters, and `apps/api/src/world-history-start.test.ts` for the PATCH, the member view, Channel pages, timeline, device activity, clips, stills, Mate inner life and direct media. Include moving the date back so the earlier records return.
    - _Requirements: 2.2 to 2.6, 3.1, 3.2, 3.6, 3.8_
  - [ ] 2.6 Run the checks and report.
  - [ ] 2.7 Review group 2: walk every read in Requirement 3.1 and 3.2 to the `from` that filters it; confirm no read was missed and no existing test changed outside the list; report and fix.

- [ ] 3. What the Mates are given, and the legacy path
  - [ ] 3.1 In `packages/application/src/memory.ts`, add `historyStartsAt` to `RecallTurn` and start `recall` from `continuitySince(upgradeContinuity(continuity), turn.historyStartsAt ?? null)`. In `apps/api/src/channel-work.ts`, give `loadScene` the history start from `direction`, pass it to `crew`, `recent`, `worldFacts`, `worldDecisions`, `observation` and `stillKey`, set it in `sceneRecallTurn` and `recallTurnFor`, and pass it in every job the design's table lists: `perceive`, `director_turn`, `action_outcome`, `observation`, `mate_turn`, `wrap_up`, `body_change`, `search_step`, `heartbeat`, and `ownClips`.
    - _Requirements: 3.3, 3.5_
  - [ ] 3.2 In `consolidateMate`, filter `consolidationView` and `applyConsolidation` with `continuitySince`, merge with `mergeContinuitySince` before `stampBeliefs` and `continuityForSave`, and use `continuitySince` for `activeMemoryCount`, `consolidationDue` and the heartbeat's overdue check. Leave reflection's `grownContinuity` on the full continuity.
    - _Requirements: 4.3, 4.4_
  - [ ] 3.3 In `packages/postgres/src/character-turn-repository.ts`, read the history start with `loadMates` and return `continuitySince(continuity, from)`; in `persistTurn`, read the stored continuity `FOR UPDATE` and save `mergeContinuitySince(stored, mate.continuity, from)`.
    - _Requirements: 3.7, 4.3, 4.4_
  - [ ] 3.4 Write `apps/api/src/channel-work-history.test.ts`: a Mate is given only post-start lines, observations, facts, decisions, memories, people entries, Body_Facts and Body_Searches; the summary is empty after a reset; consolidation saves hidden memories and people entries back; reflection keeps them; the legacy character-turn path reads filtered memories and preserves them on save. Use stub models only.
    - _Requirements: 3.3, 3.7, 4.1 to 4.5_
  - [ ] 3.5 Run the checks and report.
  - [ ] 3.6 Review group 3: trace one turn and one wrap-up from `direction` to every read, and one consolidation from the filtered view to the merged save; confirm no save can drop a hidden memory; report and fix.

- [ ] 4. The Daily Episodes
  - [ ] 4.1 In `packages/postgres/src/episode-repository.ts`, add `fromLocalDate` to `list`; make `loadDay` read `history_starts_on` and `history_starts_at`, return null for a day before the date, filter facts and the `earlier` join by `historyFrom`, add `historyFrom` to `dayContinuity` and filter its memories and cited memories, filter `world_summary_version` by `saved_at` (empty rather than the current summary when the date is set and no version qualifies), filter previous episodes by `historyStartsOn` and their covers by media time, filter the media query and both branches of the excluded-observations query by `historyFrom`, and filter earlier lines by it. Update `apps/api/scripts/episode-days.ts` to pass `historyFrom: null`.
    - _Requirements: 7.1 to 7.7_
  - [ ] 4.2 In `packages/episodes/src/daily-job.ts`, read `workspace.environment.historyStartsOn`, skip a day before it without `beginEpisode`, and make `DailyJobResult.episodeId` `string | null`. In `apps/api/src/user-worlds.ts`, filter `listEpisodes` by `historyStartsOn`, answer `episodeVideo` Not found for a day before it, and refuse `makeEpisode` for one.
    - _Requirements: 7.1, 7.2, 7.3_
  - [ ] 4.3 Write `packages/postgres/src/episode-history-start.integration.test.ts` and `packages/episodes/src/daily-history.test.ts`: a day before the date is null and skipped; the list excludes it; the start day is included whole; a visible day excludes earlier facts, memories, cited memories, summary versions and previous episodes; an episode already made is not changed.
    - _Requirements: 7.1 to 7.7_
  - [ ] 4.4 Run the checks and report.
  - [ ] 4.5 Review group 4: read `loadDay` query by query against Requirement 7.4 and 7.5, and confirm the daily job and the API refuse a pre-start day; report and fix.

- [ ] 5. The web app, the epic and the pull request
  - [ ] 5.1 In `apps/mission-control/src/MakerPages.tsx`, add optional `historyStartsOn` to the member world type, the Details form and `detailsBody`, with the date input and the explanatory line. Extend `apps/mission-control/src/Platform.test.tsx`: the tab shows the date, sends it only when changed, sends null when cleared, and shows the line.
    - _Requirements: 2.1, 10.1 to 10.4_
  - [ ] 5.2 Set the story's line in `docs/epics/world-management.md` to link to `.kiro/specs/a-world-s-history-starts-at-a-date/` and status in progress.
  - [ ] 5.3 Run `git fetch origin` and `git merge origin/main` in the worktree, resolve any conflicts, and rerun `npm run build`, `npm run lint` and `npm test` with the database environment forwarded. Report the counts and that the database tests ran.
  - [ ] 5.4 Before the pull request, complete the design's inventory: list every table, column, function, file, setting, endpoint and command the change adds or relies on, each existing (with its file) or new (with its task), and put the list in the pull request description. Fix anything that is neither found nor created.
  - [ ] 5.5 Commit, push `story/a-world-s-history-starts-at-a-date`, and open one pull request into `main`. End each commit message with `Built-with: Kiro Crew, Epic Board (story: A World's history starts at a date)`. End the pull request description with `Built with Kiro Crew, started from Epic Board · Story: A World's history starts at a date · <harness>, <model>`, writing "unknown" for either unless the brief or Crew states it. Do not merge.
  - [ ] 5.6 Review group 5: check the Settings form against Requirement 10, the epic line, the inventory and the pull request description; report and fix.

- [ ] 6. Owner: the Demo_Set, deploy and the live World (needs the owner)
  - [ ] 6.1 Run the Demo_Set scene evals three times before deploy (`npm run scene:eval -- --scene demo --runs 3`) and confirm all pass. Record the command, the result and the cost here.
    - _Requirements: 12.1, 12.2_
  - [ ] 6.2 Merge the pull request, deploy, and apply the migration.
  - [ ] 6.3 On the live World, set the history date. In a private window, check that visitors see no Channel line, earlier turn, still, clip or episode from before it; as a member, check the Channel, timeline, device readings, clips and Mate inner life; ask a Mate what it remembers; check the Daily Episodes list.
    - _Requirements: 3.1, 3.2, 3.3, 7.1_
  - [ ] 6.4 Move the date back and check that the old history returns, including the Mates' beliefs, goals and relationships and the running summary; then set the final date. Record what was checked.
    - _Requirements: 6.1 to 6.7_
  - [ ] 6.5 Set the story's line in `docs/epics/world-management.md` to built, with the pull request number, and record the Demo_Set and live checks here.
    - _Requirements: 12.3_
