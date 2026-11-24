# Implementation Plan: A quiet Channel

## Overview

Tasks 1 to 4 build the whole story and need no hardware, no deploy and no live account. Groups 1 and 2 can run side by side. Group 3 needs both of them, and group 4 needs group 3. Every group ends with:

- `npm run build`, `npm run lint` and `npm test`;
- `POSTGRES_TEST_DATABASE_URL` pointing at a throwaway local PostgreSQL with every migration applied, never production;
- a report of the count of tests that ran, with none skipped.

Task 5 needs the owner and is the last group.

Rules that hold for every group:

- **Base first.** Build on the newest `origin/main`.
- **No migration.** If the public viewer can't read `app.action_record`, or any other step seems to need a policy or table change, stop and ask.
- Never weaken a row-level security policy.
- Name no real Mate, device or World in code, instructions or tests. Use made-up names.
- **Changing existing tests.** Do not change an existing test unless this story replaces the behaviour it checks:
  - Cards and Director notes drawn in the Channel by default;
  - the action box drawn on a Mate's line once the action is no longer waiting.

  List each such test in the pull request, with the requirement that replaces it. If any other test fails, stop and ask.
- The Mates' instructions, posting and perceiving are not touched.

## Tasks

- [x] 1. The API: the public action and the device's activity
  - [x] 1.1 Confirm the public viewer's context can read `app.action_record` under row-level security. If it can't, stop and ask.
  - [x] 1.2 Add `action` to the public snapshot's entries and to the public earlier-lines read, as the design says. Add it only for Actions not waiting for approval, with no evidence, summary, command or picture.
    - _Requirements: 1.1, 1.2_
  - [x] 1.3 Add `channel.deviceCards` and `GET /api/worlds/:environmentId/devices/:deviceId/activity`.
    - _Requirements: 4.1, 4.2, 4.3_
  - [x] 1.4 Tests: the API and database cases the design's Testing section lists.

- [x] 2. The Channel: shown lines, chips and the switch
  - [x] 2.1 Add `isShown` and the state words to `channel-lines.ts`. Feed `channelRows`, the unseen count, announcements and the empty check with the shown lines only. Keep loading earlier pages while a page adds no shown line, up to five.
    - _Requirements: 2.1, 2.2, 2.3, 2.4_
  - [x] 2.2 Add the Action_Chip and its dialog:
    - the plain sentence for everyone;
    - `ProposalBox`'s details for members;
    - waiting_for_approval in full, as today.
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6_
  - [x] 2.3 Add the Owner's "Show device activity" switch under the crew panel, remembered per World in the browser and off by default.
    - _Requirements: 3.1, 3.2, 3.3, 3.4_
  - [x] 2.4 Make the crew list's Mate names links to their devices, for the Owner only.
    - _Requirements: 5.1, 5.2, 5.3_
  - [x] 2.5 Tests: the pure-function and component cases the design's Testing section lists.

- [x] 3. The device page's feed
  - [x] 3.1 Add the "In the Channel" Device_Feed to the device page, with its empty and failed states.
    - _Requirements: 4.1, 4.4_
  - [x] 3.2 Component tests for the feed.

- [x] 4. Look at it
  - [x] 4.1 Take screenshots in the harness at 1440 and 390 wide, light and dark:
    - the switch off and on;
    - a chip, and its dialog open as a member and as a visitor;
    - the device page's feed.

    Check that a long run of hidden Cards still loads earlier lines.
    - Done 23 November 2026, in the screenshot harness. Chips read in both skins at both widths; on a phone the words are cut and the state stays. The dialog gives a visitor one sentence and a member the details. Escape returns focus to the chip. With 200 hidden Cards before the newest page, Show earlier read three pages in a row and stopped at the first with talk.
    - Beyond the design: when every loaded line is hidden there is nothing to scroll, so the Channel reads one earlier page by itself on opening, before showing the empty invitation.
    - Checks on the combined work, on a fresh local database: build and lint clean, 224 test files and 2603 tests passed, none skipped, after the review fixes.
  - [x] 4.2 Update the epic's story line to "built in PR #141".

- [x] 5. Owner: try it on the live World (needs the owner)
  - [x] 5.1 Needs the owner. Deploy.
  - [x] 5.2 Needs the owner. Signed out, the Channel shows only the talk. A Mate's action is a chip, and pressing it says what it did in one sentence.
  - [x] 5.3 Needs the owner. Signed in, the chip shows the details. Show device activity brings the Cards back in place, and stays on after a reload.
  - [x] 5.4 Needs the owner. Pressing a Mate in the crew list opens its device. Its page lists the Cards it sent.
  - **Owner's results, 23 November 2026, on the live World.** Every check passed: chips inline and opening to what the Mate did, the Channel showing only talk when signed out, Show device activity bringing the Cards back and staying on after a reload, and the crew list opening a Mate's device with its Cards. On the same day the owner found the phone's site bar and breadcrumb took too much of the screen; fixed on main (b648c26) with a Menu button on phones and no breadcrumb on the Channel tab, which gives the Channel about 120 more pixels of height.

- [x] 6. Property tests: Property 1 and Property 2 (`apps/mission-control/src/a-quiet-channel.property.test.ts`).
