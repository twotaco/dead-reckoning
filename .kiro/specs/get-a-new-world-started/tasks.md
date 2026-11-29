# Implementation Plan

- [x] 1. The steps and the tab
  - [x] 1.1 Add `GetStarted.tsx` with `startSteps` and `startShown`
    - The six Steps in order, each worked out from the member's view and the Gateways; Steps 2 and 5 optional
    - _Requirements: 1.4, 1.5_
  - [x] 1.2 Move `rename`, `uploadPortrait` and `savePortrait` into `useOwnProfile` in `own-profile.ts`, and use it from `ChannelTab`
    - _Requirements: 2.2_
  - [x] 1.3 Render the Get started tab
    - The welcome, the Steps with ticks, "Optional" and a button to each Step's tab; `NameFirst` and the portrait dialog at Step 1; the Agent access line; the Gateways from `useGateways`
    - _Requirements: 1.3, 1.6, 1.7, 1.8, 1.9, 2.1, 2.2_
  - [x] 1.4 Add the tab to the World page
    - `"start"` first in `WORLD_TABS`, shown only when `startShown`; `useWorldTab` returns null when the address names no tab; `openingTab` chooses the tab once the World is loaded
    - _Requirements: 1.1, 1.2, 3.1, 3.2, 3.3, 3.4_
  - [x] 1.5 Style the tab with the world-template tokens
    - _Requirements: 1.3_

- [x] 2. A Channel with no Mates
  - [x] 2.1 Show the empty-World note at the top of the Channel, with the link for Editors
    - _Requirements: 4.1, 4.2_
  - [x] 2.2 Check back for replies only when `expectsReplies` holds for the view after the line is stored
    - _Requirements: 4.3, 4.4, 4.5_

- [x] 3. Tests and checks
  - [x] 3.1 Write `get-a-new-world-started.test.tsx` as the design's Testing section lists
    - _Requirements: 1–4_
  - [x] 3.2 Run `npm run build`, `npm run lint` and `npm test`
  - [x] 3.3 Count, read-only in production, which Worlds will show Get started to their editors on deploy
