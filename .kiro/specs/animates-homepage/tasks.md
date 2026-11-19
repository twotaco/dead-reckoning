# Implementation Plan: Animates homepage

## Overview

This plan builds the new homepage to the approved board, adds the Kiroween switch and its remembered choice, and gives the Platform_Nav the Platform_Look. It changes only `apps/mission-control`. Every group ends with `npm run build`, `npm run lint` and `npm test` passing; report the test count. Do not edit an existing test except the homepage assertions named in Design, Testing Strategy.

## Tasks

- [x] 1. Kiroween mode
  - [x] 1.1 Add `src/kiroween.ts`
    - `KIROWEEN_DEFAULT`, `KIROWEEN_KEY`, `readChoice`, `kiroweenOn` and `useKiroween` as the Design describes. Wrap every `localStorage` call in `try`.
    - _Requirements: 5.1, 5.2, 5.3, 5.5_
  - [x] 1.2 Set the mode before React starts
    - In `index.html`, add the inline script that sets `data-kiroween` on `<html>` and, on `/`, preloads the matching hero, with the `%KIROWEEN_DEFAULT%` placeholder and its `transformIndexHtml` plugin in `vite.config.ts`. Add the Google Fonts preconnect and stylesheet links.
    - _Requirements: 5.4, 6.2, 6.5_
  - [x] 1.3 Test it
    - `src/kiroween.test.ts` with Properties 1 to 3, using `fast-check`. Add `fast-check` as a dev dependency of the web app if the workspace does not have it.
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5_

- [ ] 2. The Platform_Look and the Platform_Nav
  - [ ] 2.1 Add `src/platform-look.css`
    - The tokens and the Kiroween tokens from the Design, imported in `main.tsx` after `styles.css`.
    - _Requirements: 4.2, 6.5_
  - [ ] 2.2 Restyle the Platform_Nav and add the Kiroween_Switch
    - In `Platform.tsx`, add the switch (a `<button aria-pressed>` with the ghost icon from the board, labelled "Kiroween" or "Lights on") to the nav on every route that does not render `Skinned`. Style the nav with the Platform_Look; inside `.world-skin` keep its current dark bar.
    - _Requirements: 4.1, 4.4, 6.3_

- [ ] 3. The homepage
  - [ ] 3.1 Add the art
    - Copy the pictures listed in Design, Data Models, from `docs/design/animates-look/images/` to `apps/mission-control/public/art/` with the names given there. Take `channel-still.jpg` from the Featured_World's public still the board uses, at 640 by 360.
    - _Requirements: 6.1_
  - [ ] 3.2 Build `src/Home.tsx` and `src/home.css`
    - Move `Home` out of `Platform.tsx`. Build every section to `docs/design/animates-look/boards/Home.dc.html`: spacing, type sizes, corner sizes, shadows and copy as on the board, moved from inline styles into `home.css`, which reads the Platform_Look tokens.
    - Hero cross-fade, lazy second hero, reduced motion, World cards with the Featured_World's skin picture through `backdropOf`, Idea_Cards, steps as an `<ol>`, the error fallback from Design, Error Handling.
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 2.1, 2.2, 2.3, 3.1, 3.2, 3.3, 3.4, 3.5, 4.2, 4.3, 6.1, 6.2, 6.3, 6.4_
  - [ ] 3.3 Test it
    - `src/Home.test.tsx` as Design, Testing Strategy lists, and update the old homepage assertions in `Platform.test.tsx`.
    - _Requirements: 1.2, 2.1, 2.3, 3.1, 3.2, 3.3, 3.4, 3.5, 4.1, 4.2_

- [ ] 4. Owner checks (needs the owner)
  - [ ] 4.1 Review the screenshots at 1280 and 390 pixels in both modes, and try the switch on a phone.
  - [ ] 4.2 Deploy with `infra/aws/cloud-deploy.sh`, then check animates.world in a private window (Kiroween first) and again after switching it off (daytime remembered).
