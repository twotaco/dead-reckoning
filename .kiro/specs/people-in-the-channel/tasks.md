# Implementation Plan: People in the Channel

## Overview

Tasks 1 to 6 build the whole story and need no hardware, no deploy and no live account. The build runs in one go, with a review after each top-level group. Every group from 1 to 6 ends with `npm run build`, `npm run lint` and `npm test`, with `POSTGRES_TEST_DATABASE_URL` pointing at a throwaway local PostgreSQL with every migration applied, never production. Each group reports the count of tests that ran, with none skipped. A group's checks must pass before the next group starts.

Task 7 needs the owner and is the last group. Nothing in tasks 1 to 6 touches production or a real device.

Rules that hold for every group:

- **Base first.** Before task 1, run `git fetch origin` and build on the newest `origin/main`.
- Before task 1, confirm the migration number: the next free number on `origin/main` and in every open story branch. It is 1762100000071 at the time of writing. Add one migration. Never edit an existing one. Update `packages/postgres/MIGRATIONS.md` in the same commit, and give the migration a `-- Down Migration` section.
- Never weaken or replace an existing row-level security policy. The only new grants are on the new table.
- Name no Mate, device or World in code, instructions or tests. Use made-up names in tests.
- Do not change an existing test unless this story replaces the behaviour it checks:
  - the Channel's newest-first order, and the speak box drawn above it (`Platform.test.tsx`, `WorldTemplate.test.tsx`);
  - a member line labelled "Owner" or "Member" on new lines;
  - `showedPicture` and `pictureUrl` being only for Mates' lines.

  List each in the pull request with the requirement that replaces it. If any other test fails, stop and ask.
- Before the pull request is updated, run `git fetch origin` and merge `origin/main`.

## Tasks

- [x] 1. The database: profiles, member stills and picture lines
  - [x] 1.1 Read `app.channel_message` and its policies (`...013`), `app.media_object` and its policies (`...009`, `...032`), `app.membership` (`...000`), how `share_episodes` (`...070`) added the `social_account_manage` operation, and `app.operation_is`. Write in the migration's header which migration each piece came from.
  - [x] 1.2 Add the migration as the design says:
    - `app.member_profile`, with row-level security forced, select by World scope and insert and update of one's own row only;
    - the `member_profile` operation;
    - the policy `media_object_insert_member`;
    - the body check widened to allow an empty body with a picture, after finding the constraint's real name.

    Down: drop what was added, restore the body check as `...013` has it, and refuse with a plain message if a line with an empty body exists.
    - _Requirements: 1.1, 1.3, 1.4, 1.8, 3.3, 3.6, 3.8, 6.4_
  - [x] 1.3 Add `member_profile` to `packages/postgres/src/world-isolation-manifest.ts`, add the repository methods (`profiles`, `saveProfile`, `setPortrait`, `addMemberStill`, `channelBefore`), and update `MIGRATIONS.md` and `migrations.test.ts` only where it asserts a list this changes.
    - _Requirements: 1.1, 3.6, 5.6, 6.4_
  - [x]* 1.4 Property test in `packages/postgres/src/people-in-the-channel.property.test.ts`
    - **Property 1: For any string, the Display_Name is accepted exactly when its trimmed length is 1 to 40**
    - **Validates: Requirements 1.3**
  - [x] 1.5 Database integration tests in `packages/postgres/src/people-in-the-channel.integration.test.ts`, with every case the design's Testing section lists for the database.

- [x] 2. The API: profiles, pictures and paging
  - [x] 2.1 Add `PUT …/me`, the `me/portrait` design and save routes (painted draft, uploaded photo, or null), reusing the Mate portrait code and `S3SkinImageStore`. Add the `member_profile` operation to `contextFor`.
    - _Requirements: 1.4, 1.5, 1.6_
  - [x] 2.2 Add `POST …/channel/pictures`: administrator or operator only, JPEG marker check, `MAX_STILL_BYTES`, stored as a still in the World's store. Return `{ mediaId }`.
    - _Requirements: 3.5, 3.6, 3.8_
  - [x] 2.3 Change `speak` to take `{ text, mediaId? }`:
    - a profile is needed;
    - a line needs words or a picture;
    - the `mediaId` checks are as the design says;
    - `sender_label` is the Display_Name.
    - _Requirements: 1.2, 2.4, 3.3_
  - [x] 2.4 Add `people`, `me`, `senderUserId`, `sequence` and a member line's `pictureUrl` to the member and public snapshots, and add the `before` read for both.
    - _Requirements: 2.1, 2.3, 5.6, 6.3_
  - [x] 2.5 API tests: every case the design's Testing section lists for the API.

- [x] 3. The Mates perceive a member's picture
  - [x] 3.1 Widen `shownKey` in `apps/api/src/channel-work.ts` to a Member's line with a picture, with `shownBy` set to the line's label. Reword the shown-picture instruction to name who showed it. Give a picture-only line as "<name> showed a picture".
    - _Requirements: 4.1, 4.2, 4.4, 4.5, 4.6_
  - [x] 3.2 Tests: the image goes to every thinking Mate with "shown by" and the name, and is not given again on a later line. A memory formed from it has `told_by_member` citing the line, and a `sensed` claim for it is dropped by the source check.
    - _Requirements: 4.3_
  - [x] 3.3 Add the scene eval `member-shows-a-picture` beside the existing scene evals, with its code check (shown, never sensed) and judge question (reacts to what the picture shows). Run it three times and record the averages in this file.
    - _Requirements: 4.1, 4.2, 4.4_
    - Result, 22 November 2026, three runs (`npx tsx apps/api/scripts/scene-test.ts --scene member-shows-a-picture --runs 3`; Mates and Director gemini-3.8-flash, Judge us.anthropic.claude-opus-4-6-v1): code check, Mate lines that claimed a member's picture as sensed **0**; lines answering a picture that say it was shown 5 of 7 (the other two react to the picture without saying who showed it, and claim nothing). Judge, averages: reacts_to_picture **4.7** (4, 5, 5); in_character 4.5, grounded 4.4, purposeful 4.0, fits_world 4.2, engaging 4.2, continuity 4.8, growth 5.0, relationships 4.5, progress 3.8, moves_followed 5.0, usable 4.0 (4, 4, 4). 10 Mate lines, 34 Thoughts, no repeats, no ungrounded details, 1 Validator rescue. About $0.14 and 91 s a run.

- [x] 4. The Channel as a chat
  - [x] 4.1 Rebuild `Channel` in `Platform.tsx`:
    - oldest first;
    - member lines with portrait and bubble;
    - Own_Lines on the right in the accent colour;
    - runs from one speaker grouped;
    - day dividers in the World's time zone;
    - Director and Card lines narrow and centred;
    - a member's picture captioned "Shown by <name>";
    - proposals unchanged.
    - _Requirements: 2.1, 2.2, 2.3, 2.5, 2.6, 2.7, 3.7, 5.1, 6.1_
  - [x] 4.2 Add `useChannelScroll`: open at the bottom, stay at the bottom only when At_Newest, the "New lines" button with its count, earlier lines on reaching the top with the view held still, and "Show earlier". Write the scroll rules as pure functions and test them on a fake pane.
    - _Requirements: 5.3, 5.4, 5.5, 5.6_
  - [x] 4.3 Lay out the Channel_Pane and pinned Composer: full height below the head and tabs, measured with a `ResizeObserver`, with a minimum height. Add the safe-area padding and `dvh` on phones. Move Earlier turns to a link in the Channel's header that opens a dialog. Add polite announcements of new lines and a focusable pane (see the design's Scrolling section).
    - _Requirements: 5.2, 5.10, 5.12, 6.1_
  - [x] 4.4 Component tests: every case the design's Testing section lists for components.

- [x] 5. The Composer and the People section
  - [x] 5.1 Rebuild `SpeakBox` as the Composer:
    - the name-first step;
    - the attach button with `shrinkPicture`, a thumbnail and remove;
    - upload, then send;
    - the line shown at once as sending, or not sent with Try again;
    - Enter behaviour by pointer;
    - the text area growing to five lines;
    - the empty Channel's "Say hello".
    - _Requirements: 1.2, 3.1, 3.2, 3.3, 3.4, 5.7, 5.8, 5.9, 5.11_
  - [x] 5.2 Add the People section above the Mates in the Crew list, with the pencil on one's own portrait (`PortraitDialog` with "Use a photo") and Change name. Show it with no controls on a public World.
    - _Requirements: 1.5, 1.6, 1.7_
  - [x] 5.3 Tests for `shrinkPicture` (longer side, JPEG, a file that can't be decoded) with a stubbed canvas, and component tests for the Composer and the People section.

- [x] 6. Look at it
  - [x] 6.1 Screenshots of the Channel tab at 1440 and 390 pixels wide, in the light and dark skins, with a long Channel, a member's picture, a run of grouped lines and a day divider. Also screenshot a public World signed out. Put them in the pull request.
  - [x] 6.2 Update the epic's story line for People in the Channel to "built in PR #<n>".

- [x] 7. Owner: try it on the live World (needs the owner)
  - [x] 7.1 Needs the owner. Deploy, and apply the migration to production.
  - [x] 7.2 Needs the owner. Set a name and a portrait (painted, then a photo) and send a line. It shows on the right with no portrait, and on a public view on the left with the portrait and name.
  - [x] 7.3 Needs the owner. On a phone, show a photo from the camera. The Mates react to what it shows and say it was shown to them, not that they saw it.
  - [x] 7.4 Needs the owner. On a long Channel, the tab opens at the newest line, scrolling up loads earlier lines without jumping, and a line arriving while scrolled up shows "New lines".
  - [x] 7.5 Needs the owner. On a phone, the Composer stays above the keyboard while typing.
  - **Owner's results, 23 November 2026, on the live World.** Every check passed.
    - 7.1: migration `1762100000073` applied to production and deployed.
    - 7.2: the name, portrait and lines work. The owner asked for their portrait beside their own lines, like the Mates' on the left; done on main, with Requirement 2.2 and the design updated.
    - 7.3: the Mates reacted to the photo and said it was shown to them.
    - 7.4: the tab opens at the newest line, scrolling up loads earlier lines, and "New lines" shows.
    - 7.5: the Composer stays above the phone's keyboard.
    - The owner found the Channel too small under the site bar, the World's head and the tabs. Done on main: the panel's own "Channel" title bar is gone, Earlier turns moved under the crew, and the spacing above the panel and between lines is tighter. At 1440 by 900 the lines start about 60 pixels higher and each line is about 10 pixels shorter.
