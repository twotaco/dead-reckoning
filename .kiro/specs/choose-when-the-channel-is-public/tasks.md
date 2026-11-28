# Implementation Plan: Choose when the Channel is public

## Overview

Groups 1 to 3 build the story on one branch and end in one pull request. They need no deploy, no live World and no hardware. Every group ends with `npm run build`, `npm run lint` and `npm test`, with `POSTGRES_TEST_DATABASE_URL` forwarded on the command line from `~/dead-reckoning-test.env`, and reports the count of tests that ran, with none skipped. A group's checks must pass before the next group starts.

Group 4 needs the owner and is the last.

Rules that hold for every group:

- Before group 1, confirm the migration number: the next free number on `origin/main` and in every open story branch. It is 1762100000087 at the time of writing. Add one migration. Never edit an existing one. Update `packages/postgres/MIGRATIONS.md` in the same commit, and give the migration a `-- Down Migration` section.
- Never weaken or replace a row-level security policy, and add no grant and no policy.
- Existing tests change only as the design's table and its note on fixtures allow. The pull request lists each changed test and the requirement that replaces it. If any other test fails, stop and ask.
- `tapo-local.integration.test.ts` fails its Down check on main today. Report it as failing before and after; do not change it.
- No test is optional.
- Before the pull request is updated, run `git fetch origin` and merge `origin/main`.
- Do not run `DROP DATABASE`. Name any throwaway database `dr_ccp_…` and leave it for the owner to drop.

## Tasks

- [x] 1. The setting in the database
  - [x] 1.1 Add `1762100000087_channel_public_from.sql` (or the number confirmed) as the design gives it, in two statements so existing Worlds stay private, with its Down section.
    - _Requirements: 1.1, 1.2, 1.3, 1.4_
    - Added as `1762100000095_channel_public_from.sql`: first numbered 091, renumbered to 095 on 28 November 2026 because 087 to 094 reached main first. `MIGRATIONS.md` has its entry.
  - [x] 1.2 Read `created_at` and `channel_public_from` in `loadWorkspace` and add them to `WorkspaceSnapshot.environment`. Add `setChannelPublicFrom` to `world-setup-repository.ts`, `from` to `channelBefore`, and `publicStillKey` to `channel-repository.ts`, and to every in-memory stand-in of these repositories.
    - _Requirements: 1.1, 3.2, 3.6_
    - The repositories have no in-memory stand-ins outside tests; the test stubs are partial and `from` is optional, so none needed changing. The time check is `validChannelPublicFrom`, shared by the repository and the API.
  - [x] 1.3 Write `packages/postgres/src/channel-public-from.integration.test.ts` as in Design, Testing Strategy, including Property 2 against the database.
    - _Requirements: 1.2, 1.3, 3.2, 3.6_
    - Six tests, run as the public viewer under row-level security. The Down runs in a transaction that is rolled back, so the shared test database keeps the column.

- [x] 2. The public service and the API
  - [x] 2.1 In `PgWorldService`, apply the setting to `getWorld`, `channelBefore` and `still` as the design gives, putting back `withPublicAction` and the earlier-lines read from before commit 00c54d0, and add `smallWorld.channelPublic`.
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.8, 5.1_
    - A missing or unreadable setting is private. The still read uses a new `readChannelSetting`, which reads only the World's setting and time zone, rather than the whole World.
  - [x] 2.2 Apply the setting to the episodes in `getWorld` and to `episodeVideo`, by the episode's local date, as the design gives.
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 5.1_
    - `episodeVideo` reads the setting with `readChannelSetting` too, in the same transaction as the episode.
  - [x] 2.3 Accept `channelPublicFrom` in `PATCH /api/worlds/:environmentId`, refuse a bad time with 400, add `channelPublicFrom` and `createdAt` to the member view, and change the public stills cache header to `public, max-age=300`.
    - _Requirements: 2.3, 2.4, 2.5, 2.6_
    - The time is checked inside the owner's setup change, so a non-owner is refused first and a bad time saves nothing.
  - [x] 2.4 Write `apps/api/src/choose-when-the-channel-is-public.test.ts` with Property 1 and Property 2, the private case, the episode tests, and the PATCH tests.
    - **Validates: Requirements 2.3 to 2.6, 3.1 to 3.6, 4.1 to 4.4, 6.2**
  - [x] 2.5 Run the failing API tests, confirm which fail because of the quick change, and rewrite them as the design's table gives.
    - _Requirements: 6.1, 6.3_
    - The four API tests pass with their fixtures public from the World's creation. Three other tests read a World as a visitor and needed the same, as fixture changes under Requirement 1.3, approved by the owner: `animates-world.test.ts` "reads the workspace as a read-only observer of the configured environment", and two in `real-path.integration.test.ts` that set the seed World public for their run and put it back after.

- [x] 3. The web app and the docs
  - [x] 3.1 Show the Channel tab to a visitor when `channelPublic` is true, read-only.
    - _Requirements: 3.7_
    - A view from an older server that doesn't say is taken as private.
  - [x] 3.2 Add the switch, the "Show lines from" time and the line under them to `WorldSettings`.
    - _Requirements: 2.1, 2.2, 2.3, 4.5_
    - They sit in the "About it" group of the Details form, with its one Save. The setting is sent only when the owner changed it, so saving the name never moves the time to the minute; turned on, the time starts at the World's creation, rounded down to the minute.
  - [x] 3.3 Rewrite the two `Platform.test.tsx` tests as the design's table gives, and add tests for the tab and the settings form.
    - _Requirements: 3.7, 6.1, 6.2, 6.3_
    - The shared visitor fixture carries `channelPublic: true`; nothing the two tests assert changed. The time zone tests pass on a machine in another zone.
  - [x] 3.4 Set the story's line in `docs/epics/world-management.md` to built, with the pull request number. Group 4 stays the owner's to tick.
  - [x] 3.5 Open the pull request for groups 1 to 3.
    - Done: #167, merged 28 November 2026 after main was merged in and the migration renumbered to 095.

- [x] 4. Owner: turn it on for the live World (needs the owner)
  - [x] 4.1 Merge, deploy and apply the migration. Check in a private window that the live World shows no Channel tab.
    - Done 28 November 2026: migration 095 applied and deployed. Signed out, the live World gave no Channel lines, earlier turns, episodes or Searches, paging back gave none, and an unknown still answered Not found.
  - [x] 4.2 In Settings, turn the Channel public and choose the time the test lines end. Check in a private window that the Channel shows only lines from that time, that paging back stops there, that a still from an earlier line answers Not found, and that only approved episodes from that day on are listed.
    - _Requirements: 3.1, 3.2, 3.6, 3.7, 4.1_
    - Done 28 November 2026: the owner turned the Channel public from 27 November and checked it signed out. The public World then gave 50 lines, the earliest at 04:00 UTC on 27 November, and no episodes, since none was approved.
