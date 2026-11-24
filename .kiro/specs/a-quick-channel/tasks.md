# Implementation Plan: A quick Channel

## Overview

Groups 1 to 4 build the whole story; group 5 needs the owner. Every group ends with `npm run build`, `npm run lint` and `npm test`, with `POSTGRES_TEST_DATABASE_URL` pointing at a throwaway local PostgreSQL that has every migration applied, never production.

Rules:

- The Mates' instructions, model, thinking level, pictures, and the order of thinking and speaking are not touched.
- No row-level security policy changes.
- Name no real Mate, device or World in code or tests.

## Tasks

- [x] 1. Measure
  - [x] 1.1 Read the live World's statement statistics, queue and logs (read-only) and record the Baseline in the design.
  - [x] 1.2 `job timing` lines in the worker, `perceive timing` steps in the Perception handler, and the `[api] slow request` hook.
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5_

- [x] 2. The action reads
  - [x] 2.1 Look up cited readings by id in `SUMMARY_COLUMNS`; choose actions first in `latest` and `proposals`.
    - _Requirements: 2.1, 2.2_
  - [x] 2.2 Check on production, as the app's role, in a read-only transaction: the same rows (md5), and the time before and after.
  - [x] 2.3 Quick retry on a connection wait; pool of 8 with `DATABASE_POOL_MAX`.
    - _Requirements: 2.3, 2.4_

- [x] 3. Worker lanes
  - [x] 3.1 Migration `1762100000081_a_quick_channel.sql`: `claim_pending_work` with a lane and `ready_at`; tested down and up again.
    - _Requirements: 3.2, 3.3, 3.4_
  - [x] 3.2 Two workers in `server.ts`.
    - _Requirements: 3.1_

- [x] 4. Send and new lines
  - [x] 4.1 `channelAfter` in the repository and the service, `speakAndRead`, and the `after` on the post and read routes.
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 5.1_
  - [x] 4.2 The page posts with `after`, merges the answer, and asks for new lines every 2 s while the Mates reply.
    - _Requirements: 5.2, 5.3, 5.4, 5.5_

- [x] 5. Live (owner)
  - [x] 5.1 Apply the migration to production, then deploy. (Done 24 November 2026.)
  - [x] 5.2 Post a line in the live World; check that it shows as sent within a second or two, and that each Mate's reply appears within a few seconds of being posted. (Done 24 November 2026: a member's post took 1.6 s, and each Mate's think 3.4–5.1 s after Priority PayGo; see the design's live test.)
  - [x] 5.3 After a day, compare the logs with the Baseline (the design's "After deploying" list) and record the results in the design. (Closed by the owner on 24 November 2026 without the day's comparison: the live test in the design already shows the Channel quick, and the owner found it "totally different".)

- [x] 6. Property tests: Property 1 (`apps/mission-control/src/a-quick-channel.property.test.ts`) and Property 2 (`apps/api/src/a-quick-channel.property.test.ts`).
