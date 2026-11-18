# Implementation Plan: One page for every World

## Overview

This plan gives every World one page at `/worlds/:id`. It adds `worldId` to the public World response, turns the older addresses into redirects, merges the owner's page and the public page into one component with a read-only mode for visitors, and stops routing the older Mission Control page. No table, migration, endpoint or permission changes.

Work goes from the API field, to the routes, to the page. The whole story can be built in one run, with a review after each top-level group. Every group ends with `npm run build`, `npm run lint` and `npm test` passing. Before each test run, load `~/dead-reckoning-test.env` and pass `POSTGRES_TEST_DATABASE_URL` explicitly on the `npm test` command line. Report the full test count and say that the database tests ran and were not skipped. Do not edit an existing test except where Design, Testing Strategy lists it. Do not edit the frozen spec beyond the Replaced requirements table row this story's pull request adds.

## Tasks

- [ ] 1. Put the World's id in the World response
  - [ ] 1.1 Add `worldId`
    - In `apps/api/src/animates-world.ts`, add `worldId: string` to `WorldView` and set it in `projectWorld` from `snapshot.environment.id`. Both `PgWorldService.getWorld` and `UserWorldsService.getWorld` already build on `projectWorld`, so both responses carry it.
    - Change no route, query, grant or policy.
    - _Requirements: 4.1, 4.2, 4.3_

  - [ ] 1.2 Test the field
    - In `apps/api/src/animates-world.test.ts`, assert that `projectWorld` returns `worldId` equal to the snapshot's environment id, and that the public `GET /api/world` response carries the configured environment id.
    - Assert the response has no other new key.
    - _Requirements: 4.1, 4.3_

  - [ ] 1.3 Run the checks
    - Run `npm run build`, `npm run lint` and `npm test` as the Overview says. Group 1 is done when all three pass; the tests that prove it are the two added in 1.2, with every existing test unchanged.

- [ ] 2. Route every World to `/worlds/:id`
  - [ ] 2.1 Change the routes
    - In `apps/mission-control/src/Platform.tsx`, add `` `/worlds/${string}` `` to `Route` and `WORLD_PAGE = /^\/worlds\/([0-9a-f-]{36})$/iu`. Remove `/dead-reckoning` and `/my-worlds/${string}` from the type, and `OWNED_WORLD`.
    - Change `routeFor` so `/dead-reckoning` gives `/world`, `/my-worlds/<uuid>` gives `/worlds/<uuid>`, `/worlds/<uuid>` stays, and anything unknown gives `/`.
    - Add a small pure helper, `canonicalPath(route, worldId)`, that returns the path to show or `null` when the address is already right, and use it so the rule in Requirement 2 lives in one place.
    - _Requirements: 2.1, 2.2, 2.3, 2.5_

  - [ ] 2.2 Redirect in the browser
    - Add an effect to `Platform` that, for `/world`, calls `loadWorld()`, then `window.history.replaceState` to `/worlds/<worldId>` keeping the hash, and sets the route. For a path the browser shows that differs from its resolved route (`/my-worlds/<uuid>`, `/dead-reckoning`), replace the address the same way. On failure of `loadWorld()`, show the existing "The Animates world is unavailable right now." message and leave the address.
    - Remove the `/world` case from `usesPublicWorld` and the 30-second refresh for `/world`; the World page refreshes itself (group 3).
    - _Requirements: 2.1, 2.2, 2.3, 2.4_

  - [ ] 2.3 Point the app's own links at the new address
    - In `apps/mission-control/src/MakerPages.tsx`, change the `MyWorlds` Open link and the `pushState` after creating a World from `/my-worlds/<id>` to `/worlds/<id>`. Keep the "My worlds" breadcrumb and `/my-worlds` list as they are.
    - Remove the `MissionControl` import and the `/dead-reckoning` branch from `Platform.tsx`. Leave `App.tsx`, `App.test.tsx`, `/api/mission-control` and `/api/observations` in place.
    - _Requirements: 2.6, 2.7, 5.1, 5.2_

  - [ ] 2.4 Test the routes
    - In `apps/mission-control/src/Platform.test.tsx`, update the `routeFor` test (the one Design lists) and add cases: `/my-worlds/<uuid>` gives `/worlds/<uuid>`, `/dead-reckoning` gives `/world`, `/world/` gives `/world`, `/worlds/<uuid>/` gives `/worlds/<uuid>`, `/worlds/not-a-uuid` gives `/`, and `/nope` gives `/`.
    - Test `canonicalPath`: it keeps the hash, returns `null` when the address is already canonical, and never returns another World's path for a path that is not one of the three old addresses.
    - _Requirements: 2.1, 2.2, 2.3, 2.5_

  - [ ] 2.5 Run the checks
    - Run `npm run build`, `npm run lint` and `npm test` as the Overview says. Group 2 is done when all three pass; the tests that prove it are the route and `canonicalPath` tests in 2.4. List each existing test changed in 2.4 with the requirement that replaces it, for the pull request.

- [ ] 3. Merge the pages into one World page
  - [ ] 3.1 Make `OwnedWorld` the World page
    - In `MakerPages.tsx`, rename `OwnedWorld` to `WorldPage`. Take `environmentId` from the `/worlds/:id` route and an optional `initialWorld` (the public response) that skips the request, as `Platform` does.
    - Member mode is as today. Visitor mode applies when the Member request fails or there is no session, and `GET /api/world` returns a `worldId` equal to the address. Request order: for a signed-in viewer the Member request first, then the public request only on failure; for a signed-out viewer the public request only. No request for a private World's records without a session.
    - Visitor mode shows the header, the tabs Channel, Mates & devices and Episodes, `Channel` without `speak` or `decide`, `MateCards`, `DeviceCards` and `WorldEpisodes`. It shows no Agent access or Settings tab, and no `EpisodeReview`.
    - If neither mode applies, show the signed-out prompt (no session) or the API's message (signed in, not a Member), and no World data.
    - Keep the refresh every `WORLD_REFRESH_MS` for whichever request produced the view.
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7_

  - [ ] 3.2 Use it from `Platform` and drop the stacked layout
    - In `Platform.tsx`, render `WorldPage` for `/worlds/:id`, passing `initialWorld` through. Delete `SmallWorld` and the `route === "/world"` rendering paths it served. Keep `Skinned`, `WorldHead`, `Channel`, `MateCards`, `DeviceCards`, `WorldEpisodes` and `EarlierTurns`.
    - Change the home fixture's `route` in `Platform.test.tsx` from `/dead-reckoning` to `/world`.
    - _Requirements: 1.1, 5.1, 5.3_

  - [ ] 3.3 Test the page in both modes
    - Update the `Platform.test.tsx` render tests that use `initialRoute="/world"` (crew and devices, and the skin test) to render `/worlds/<worldId>` with `initialWorld`. The assertions on content, honest capability status, skin and refused pictures stay the same.
    - Add: Visitor view has the Channel entries and device cards, no `Send to World`, no Approve or Decline, no Settings or Agent access tab, and lists only approved episodes.
    - Add: a Member view, in the existing owner-page tests, keeps the speak box, the Approve and Decline buttons for those who decide, and the tabs by role.
    - Add: a non-public id with no session shows the sign-in prompt and none of the World's names or messages.
    - Add: a hash such as `#episodes` opens that tab, and `#settings` for a viewer who may not edit opens Channel.
    - _Requirements: 1.3, 1.4, 1.5, 1.6, 3.1, 3.2, 3.3, 3.5_

  - [ ] 3.4 Run the checks
    - Run `npm run build`, `npm run lint` and `npm test` as the Overview says. Group 3 is done when all three pass; the tests that prove it are the page tests in 3.3. Check that no code imports `SmallWorld` or `MissionControl` from `Platform.tsx`. Report the totals and list every existing test changed.

- [ ] 4. Owner checks (needs the owner)
  - [ ] 4.1 Look at the page in a browser (needs the owner)
    - With the app running against the test or live database, the owner opens `/world`, `/dead-reckoning` and `/my-worlds/<id>` and confirms each ends at `/worlds/<id>` and shows the same page. The owner checks `/worlds/<id>` signed out (read-only), signed in as a Member (speak box, approvals, tabs), and signed in as a non-Member of a private World (no data).
    - This step needs a person and a running app. A worker does not do it.
    - _Requirements: 1, 2, 3_

  - [ ] 4.2 Decide what happens to the older Mission Control code (needs the owner)
    - The owner chooses between leaving `App.tsx` and `/api/mission-control` in place or deleting them in a follow-up story. Design, Decided Point 4 recommends leaving them for now.
    - _Requirements: 5.1, 5.2_

  - [ ] 4.3 Deploy (needs the owner)
    - Merging does not deploy. The owner decides when to deploy the web service, as with other stories.
