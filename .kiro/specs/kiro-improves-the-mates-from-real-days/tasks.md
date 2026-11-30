# Implementation Plan: Kiro Improves the Mates from Real Days

## Overview

The story delivers a Kiro skill and one test addition. No migration, no new compiled code. The skill is a markdown file; most of the work happens at runtime when the owner starts it. The build adds the skill, strengthens the existing generic-instructions test with a negative case, and updates the epic page.

One branch (`story/kiro-improves-the-mates-from-real-days`), one pull request. Group 2 is marked as needing the owner: it is the first Improvement_Run, started by the owner after the spec merges.

## Tasks

- [x] 1. The skill, the test, and the epic page
  - [x] 1.1 Write the Kiro skill
    - Write `.kiro/skills/kiro-improves-mates/SKILL.md` with the procedure described in the design: say the cost, read the day, find slips, ask which to fix, write Slip_Scenes, change the Shared_Instructions, commit before and after, measure, keep or revert, open a PR or report no change, write evidence. Include the freeze check (Requirement 10.4): if the code is frozen, write the report and stop before changing any file.
    - The skill's `name` is `kiro-improves-mates`. Its `description` says it runs only when the owner asks by name, and that it reads the day read-only and changes only the shared Mate instructions.
    - _Requirements: 1.1–1.4, 2.1–2.5, 3.1–3.5, 4.1–4.4, 5.1–5.4, 7.1–7.5, 8.1–8.4, 9.1–9.2, 10.1–10.4, 11.1–11.4_
  - [x] 1.2 Write a shared `worldWordsIn` function and update the generic-instructions test
    - Write a `worldWordsIn(text, nameWords, substringWords): string[]` function. Name words (World, Mate, device names) use case-insensitive whole-word matching. Substring words (genre prefixes and phrases) use case-insensitive substring matching. Build the name word list from `apps/api/scripts/scenes/*.json` and `workspaces/*.json`, plus fixed names (Roomba, Braava, Tapo, Yamanakako, cottage) that the data-driven scan does not reach. A new World or cast is covered without editing the test.
    - Refactor the existing generic-name test at `channel.test.ts` to use `worldWordsIn` and expect an empty list for `THINK_SYSTEM` and `mateSystem(...)`.
    - Add negative cases: one for a whole-word name ("Moulder says hello" → "Moulder") and one for a genre prefix ("an investigation" → "investigat").
    - Add a coverage test that the combined list holds every word the old test had.
    - _Requirements: 6.1–6.4_
  - [x] 1.3 Update the epic page
    - In `docs/epics/mates-and-the-channel.md`, change the story's line to link to `.kiro/specs/kiro-improves-the-mates-from-real-days/` and set its status to in progress.
    - _Requirements: none (project convention)_
  - [x] 1.4 Checks
    - Run `npm run build`, `npm run lint`, `npm test`. The skill is markdown, so only the new test assertion is exercised. The existing generic-name tests must still pass, and the negative cases must pass. Report the number of tests that ran, passed, and were skipped.
    - Tests that prove this group: the existing generic-name test at `channel.test.ts` still passes; the negative-case tests pass; the coverage test passes.
    - _Requirements: 6.1–6.4_

- [ ] 2. The first Improvement_Run (needs the owner)
  - The owner starts the skill by name in a Kiro Crew session, chooses a day, and reviews the slips. This group is not built by the worker; it happens when the owner runs the skill after the spec and skill are merged. The skill's pull request (with Slip_Scenes, instruction change, Scorecards, and evidence) goes through the Release Gate.
  - If the first day finds nothing worth fixing, the owner may choose a second day (at most two, Requirement 10.1).
  - _Requirements: 1.1, 3.5, 7.1–7.4, 8.1–8.4, 9.1–9.2, 10.1–10.3_

## Notes

- The skill's runtime work (reading a day, finding slips, writing scenes, changing instructions, measuring, opening a PR) is described in the design's "The Skill's Procedure" section. The tasks above describe what to build and commit, not what the skill does when it runs.
- No database tests are needed. The story does not touch the database.
- The scene evals themselves are not part of `npm test` (Scene evals Requirement 7.1); they run by hand when the skill runs.
