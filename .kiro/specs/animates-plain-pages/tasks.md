# Implementation Plan: The plain pages in the Animates look

## Overview

This plan puts Sign-in, My worlds and the registry in the Platform_Look, using the World template's controls, and adds each World's picture to the list of a member's Worlds. Every group ends with `npm run build`, `npm run lint` and `npm test` passing. Run the tests with `POSTGRES_TEST_DATABASE_URL` pointing at a throwaway local database with the migrations applied, report the full test count, and say that the database tests ran. Edit existing tests only as Design, Testing Strategy allows, and list them in the pull request.

## Tasks

- [x] 1. The look and the pages
  - [x] 1.1 Add `plain-pages.css`: the skin variables from the Platform_Look tokens, adding any missing token to `platform-look.css` with both values, and the `pp-*` layouts. Render the plain pages in `main.platform plain-page world-skin`.
    - _Requirements: 1.1, 1.2, 1.3, 1.5_
  - [x] 1.2 Sign-in and the signed-out prompt, as Design describes.
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 5.1_
  - [x] 1.3 The registry: model cards, the grid, and the grouped propose form.
    - _Requirements: 4.1, 4.2, 4.3, 4.4_
  - [x] 1.4 My worlds: World_Cards with the World_Picture or its fallback, the add card, the empty state, and the create form in a `Dialog`.
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 6.3_
  - [x] 1.5 Remove the `styles.css` rules that only the old plain pages used.
    - _Requirements: 1.1_
  - [x] 1.6 Test: Properties 1, 2 and 3, and the rendering tests in Design, Testing Strategy; update the replaced markup assertions and list them.
    - _Requirements: 1.1, 1.2, 1.4, 2.1, 2.2, 2.4, 3.1, 3.2, 3.3, 3.4, 4.1, 4.3, 4.4, 5.1, 6.3_

- [x] 2. Each World's picture
  - [x] 2.1 `backdropUrl` on each World in `UserWorldsService.listWorlds`, read in the member's tenant context, and on the web app's `MemberWorld`.
    - _Requirements: 6.1, 6.2_
  - [x] 2.2 Test: the API test in Design, Testing Strategy.
    - _Requirements: 6.1, 6.2_

- [x] 3. Owner checks (needs the owner)
  - [x] 3.1 Review the screenshots listed in Design, Testing Strategy.
  - [x] 3.2 Deploy with `infra/aws/cloud-deploy.sh` and check the three pages on animates.world in daytime and Kiroween.
