# Implementation Plan: One page for every World

## Overview

This plan gives every World one page at `/worlds/<slug>`, with a short fixed slug made from its name. It adds a `slug` column and one migration, carries the slug through the API, turns the older addresses into redirects, merges the owner's page and the public page into one component with a read-only mode for visitors, and stops routing the older Mission Control page. No new table, endpoint or policy.

Work goes from the database, to the API, to the routes, to the page. The whole story can be built in one run, with a review after each top-level group. Every group ends with `npm run build`, `npm run lint` and `npm test` passing. Before each test run, load `~/dead-reckoning-test.env` and pass `POSTGRES_TEST_DATABASE_URL` explicitly on the `npm test` command line. Report the full test count and say that the database tests ran and were not skipped. Do not edit an existing test except where Design, Testing Strategy lists it. Never edit an existing migration and never weaken or replace an existing row-level security policy. Do not edit the frozen spec beyond the Replaced requirements table row this story's pull request adds.

## Tasks

- [x] 1. Database: a fixed slug for every World
  - [x] 1.1 Write the migration
    - Add `packages/postgres/migrations/1762100000049_world_slug.sql` (numbers 046 to 048 are unused). Do not edit any existing migration.
    - Add `app.reserved_world_slug(text)` and `app.make_world_slug(text)` as the Design describes (reserved list, hyphen rules, 36-character base, `world` fallback, first free `-2`, `-3`...).
    - Add `app.environment.slug` nullable, backfill every existing World in `created_at, id` order with the same rule, then `NOT NULL`, `UNIQUE`, and the CHECK (2 to 40 characters, `^[a-z0-9]+(-[a-z0-9]+)*$`, not UUID-shaped, not reserved).
    - Add the `BEFORE INSERT` trigger that fills an empty slug and the `BEFORE UPDATE` trigger that refuses a changed slug.
    - Drop and recreate `app.list_user_worlds(text)` with the added `slug` column. Drop `app.create_owned_world(text, text, text)` and create the four-argument version with `world_slug text DEFAULT NULL`. Keep every existing check and the grants (`REVOKE ... FROM PUBLIC`, `GRANT EXECUTE ... TO dead_reckoning_runtime`).
    - Add no policy and change no policy.
    - Include a `-- Down Migration` section that drops the triggers, the new functions and the column, and recreates `list_user_worlds(text)` and `create_owned_world(text, text, text)` exactly as in `1762100000007_owned_worlds.sql`, with their grants. Write the Down SQL with the file-editing tool, not a shell heredoc.
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.6, 4.7, 4.8, 4.9, 4.10_

  - [x] 1.2 Record the migration
    - In the same commit as 1.1, add the entry for `1762100000049_world_slug.sql` to `packages/postgres/MIGRATIONS.md`, in the style of the entries above it.
    - Apply the migration to the test database only. If the test database already holds migrations from an unmerged branch that clash, say so and ask the owner to recreate it; do not drop it.
    - _Requirements: 4.8_

  - [x] 1.3 Test the migration
    - Add database tests in `packages/postgres/src` (for example `world-slug.integration.test.ts`), run with `POSTGRES_TEST_DATABASE_URL` set: every World made before the migration has a unique, valid slug, oldest first; two Worlds with the same name get `name` and `name-2`; a name with no a to z or digits gets `world-2`, then `world-3`; a World named `New` gets `new-2`; an explicit slug that is invalid, reserved, UUID-shaped or taken is refused with a message and creates nothing; an explicit valid slug is kept as typed; renaming leaves the slug alone; an update of `slug` is refused; a direct insert with no slug still works; `app.list_user_worlds` returns `slug` for the user's own Worlds and no one else's; the Down section restores the old function signatures.
    - Existing tenant-isolation and transaction-runner tests pass unchanged.
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.6, 4.7, 4.8, 4.9, 4.10_

  - [x] 1.4 Run the checks
    - Run `npm run build`, `npm run lint` and `npm test` as the Overview says. Group 1 is done when all three pass; the tests that prove it are those in 1.3. Say whether the migration was also verified on a freshly recreated test database, or that it could not be.

- [x] 2. API: carry the slug
  - [x] 2.1 Read the slug and add the response fields
    - In `packages/postgres/src/world-repository.ts`, select `slug` in `loadWorkspace` and add `slug` to `WorkspaceSnapshot.environment`.
    - In `apps/api/src/animates-world.ts`, add `worldId` and `worldSlug` to `WorldView` and set them in `projectWorld`.
    - _Requirements: 5.1, 5.3, 5.5_

  - [x] 2.2 Carry the slug through the maker's list and creation
    - In `apps/api/src/user-worlds.ts`, add `slug` to `MemberWorld` and read it in `PgWorldDirectory.listWorlds`. Add an optional `slug` to `WorldDirectory.createWorld`, `PgWorldDirectory.createWorld` (call the four-argument function) and `UserWorldsService.createWorld`; trim it and pass `null` when empty. Make a `22023` message an `invalid_input` error with that message, as other definer errors already are.
    - In `apps/api/src/app.ts`, read an optional `slug` string from the `POST /api/worlds` body. Add no route.
    - _Requirements: 4.4, 5.2, 5.4_

  - [x] 2.3 Test the API
    - In `animates-world.test.ts`, assert that `projectWorld` and the public `GET /api/world` response carry `worldId` and `worldSlug` of the snapshot's environment and no other new key.
    - In `user-worlds.test.ts`, assert that `listWorlds` returns `slug`, that `createWorld` passes a typed slug, passes `null` for an empty one, and that a `22023` message becomes `invalid_input`.
    - Add a database-backed test in `packages/postgres/src` or `apps/api/src` that `GET /api/me/worlds` shows `slug` only for the caller's Worlds, and that `GET /api/worlds/:id` still refuses a non-Member.
    - Update the hand-built `MemberWorld`, `WorkspaceSnapshot` and `WorldView` fixtures in existing tests only by adding the new field, and list each in the pull request.
    - _Requirements: 4.4, 5.1, 5.2, 5.3, 5.4, 5.5_

  - [x] 2.4 Run the checks
    - Run `npm run build`, `npm run lint` and `npm test` as the Overview says. Group 2 is done when all three pass; the tests that prove it are those in 2.3.

- [x] 3. Route every World to `/worlds/<slug>`
  - [x] 3.1 Change the routes
    - In `apps/mission-control/src/Platform.tsx`, add `` `/worlds/${string}` `` to `Route` and the `WORLD_PAGE` pattern that matches a slug or an id, with an `isWorldId` helper. Remove `/dead-reckoning` and `/my-worlds/${string}` from the type, and `OWNED_WORLD`.
    - Change `routeFor`: `/dead-reckoning` gives `/world`, `/my-worlds/<uuid>` gives `/worlds/<uuid>`, `/worlds/<slug-or-uuid>` stays, anything unknown gives `/`.
    - Add the pure helper `canonicalPath(route, worlds)` from the Design, so the rule in Requirement 2 lives in one place.
    - _Requirements: 2.1, 2.2, 2.3, 2.6_

  - [x] 3.2 Redirect in the browser
    - Add an effect to `Platform` that, for `/world`, calls `loadWorld()` and replaces the address with `/worlds/<worldSlug>`, keeping the hash. For an id address, it replaces the address once the World page has found the World (task 4.1). On failure of `loadWorld()` on `/world`, show the existing "The Animates world is unavailable right now." message and leave the address.
    - Keep `/world` in `usesPublicWorld`, so its one load of the public World, with the existing loading and error text, is reused. Remove the 30-second refresh for `/world`; the World page refreshes itself (group 4).
    - Done: until group 4 lands, `/worlds/<address>` renders the existing owner page with the address as the World's id, so only id addresses open; group 4 replaces that.
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5_

  - [x] 3.3 Point the app's own links at the new address, and add the address field
    - In `apps/mission-control/src/MakerPages.tsx`, change the `MyWorlds` Open link and the `pushState` after creating a World to `/worlds/<slug>`. Keep the "My worlds" breadcrumb and `/my-worlds` list.
    - Add an optional address field to the create form, with a suggestion made from the name as the maker types, labelled as a suggestion, and show the API's message when the address is refused. Write the suggestion rule once, as a small function, to match the database rule.
    - Remove the `MissionControl` import and the `/dead-reckoning` branch from `Platform.tsx`. Leave `App.tsx`, `App.test.tsx`, `/api/mission-control` and `/api/observations` in place.
    - _Requirements: 2.7, 2.8, 4.4, 4.5, 6.1, 6.2_

  - [x] 3.4 Test the routes
    - In `Platform.test.tsx`, update the `routeFor` test (the one Design lists) and add cases: `/my-worlds/<uuid>` gives `/worlds/<uuid>`, `/dead-reckoning` gives `/world`, `/world/` gives `/world`, `/worlds/dead-reckoning` stays, `/worlds/<uuid>/` gives `/worlds/<uuid>`, `/worlds/x` and `/nope` give `/`.
    - Test `canonicalPath`: it keeps the hash, returns `null` when the address is already `/worlds/<slug>`, turns an id in the list into its slug, returns nothing for an id not in the list, and never returns another World's path.
    - Test the suggestion function against the database rule's sample names (spaces, punctuation, capitals, a reserved name, a name with no a to z).
    - _Requirements: 2.1, 2.2, 2.3, 2.5, 2.6, 4.5_

  - [x] 3.5 Run the checks
    - Run `npm run build`, `npm run lint` and `npm test` as the Overview says. Group 3 is done when all three pass; the tests that prove it are those in 3.4. List each existing test changed in 3.4 with the requirement that replaces it, for the pull request.

- [x] 4. Merge the pages into one World page
  - [x] 4.1 Make `OwnedWorld` the World page
    - In `MakerPages.tsx`, rename `OwnedWorld` to `WorldPage`. It takes the address part (slug or id) and an optional `initialWorld` (the public response) that skips the request.
    - Member mode: for a signed-in viewer, read `GET /api/me/worlds`, find the World by `slug` (or by `environmentId` for an id), then ask `GET /api/worlds/:id` as today. When the address was an id, replace it with `/worlds/<slug>`.
    - Visitor mode: when the viewer is signed out, or no World in their list matches, ask `GET /api/world` and show the read-only view only when its `worldSlug` (or `worldId`) equals the address. The view has the header, the tabs Channel, Mates & devices and Episodes, `Channel` without `speak` or `decide`, `MateCards`, `DeviceCards` and `WorldEpisodes`; no Agent access or Settings tab and no `EpisodeReview`.
    - If neither applies, show the sign-in prompt (signed out) or one "World not found" message (signed in), the same for a slug that does not exist and one the viewer may not open. Send no request for private records without a session. Keep the refresh every `WORLD_REFRESH_MS` for whichever request produced the view.
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 2.1, 2.5, 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7_

  - [x] 4.2 Use it from `Platform` and drop the stacked layout
    - In `Platform.tsx`, render `WorldPage` for `/worlds/<slug>`, passing `initialWorld` through. Delete `SmallWorld` and the `route === "/world"` rendering paths it served. Keep `Skinned`, `WorldHead`, `Channel`, `MateCards`, `DeviceCards`, `WorldEpisodes` and `EarlierTurns`.
    - Change the home fixture's `route` in `Platform.test.tsx` from `/dead-reckoning` to `/world`.
    - _Requirements: 1.1, 6.1, 6.3_

  - [x] 4.3 Test the page in both modes
    - Update the `Platform.test.tsx` render tests that use `initialRoute="/world"` (crew and devices, and the skin test) to render `/worlds/<slug>` with `initialWorld`. The assertions on content, honest capability status, skin and refused pictures stay the same.
    - Add: Visitor view has the Channel entries and device cards, no `Send to World`, no Approve or Decline, no Settings or Agent access tab, and lists only approved episodes.
    - Not added: a static-markup test of Member mode. Member mode loads its World with requests that static markup does not run, and the project has no browser test setup. The pieces it uses keep their existing tests (`SpeakBox`, the Channel's Approve and Decline for those who decide, `WorldSetup`, `modeLine`), and the owner checks Member mode in a browser (task 5.3).
    - Add: a slug in no list shows the sign-in prompt signed out and the one "World not found" message signed in, with none of the World's names or messages.
    - Add: a hash such as `#episodes` opens that tab, and `#settings` for a viewer who may not edit opens Channel.
    - _Requirements: 1.3, 1.4, 1.5, 1.6, 3.1, 3.2, 3.3, 3.5, 3.6_

  - [x] 4.4 Run the checks
    - Run `npm run build`, `npm run lint` and `npm test` as the Overview says. Group 4 is done when all three pass; the tests that prove it are those in 4.3. Check that no code imports `SmallWorld` or `MissionControl` from `Platform.tsx`. Report the totals and list every existing test changed.

- [x] 5. Owner checks and production (needs the owner)
  - [x] 5.1 Check the cottage World's name before the migration reaches production (needs the owner)
    - The migration gives the live cottage World the slug its stored name makes. The owner reads that name, confirms it will give `dead-reckoning` (or picks another way, such as renaming it first), and says so. A slug can never be changed afterwards, so this is done before 5.2.
    - Done (2026-11-18): the owner renamed the cottage World to "Dead Reckoning" before the deploy, and its slug is /worlds/dead-reckoning.
    - _Requirements: 4.6, 4.7, 4.8_

  - [x] 5.2 Apply the migration to production (needs the owner)
    - The owner (or the owner's deploy step) applies `1762100000049_world_slug.sql` to the production database and confirms every World has a slug. Back up first, as for any migration. A worker does not touch production.
    - _Requirements: 4.8_

  - [x] 5.3 Look at the page in a browser (needs the owner)
    - With the app running, the owner opens `/world`, `/dead-reckoning`, `/my-worlds/<id>` and `/worlds/<id>` and confirms each ends at `/worlds/<slug>` and shows the same page. The owner checks `/worlds/<slug>` signed out (read-only), signed in as a Member (speak box, approvals, tabs), and signed in as a non-Member of a private World (the "World not found" message, no data), and creates a World with and without a typed address, including one that is taken.
    - _Requirements: 1, 2, 3, 4_

  - [x] 5.4 Decide what happens to the older Mission Control code (needs the owner)
    - The owner chooses between leaving `App.tsx` and `/api/mission-control` in place or deleting them in a follow-up story. Design, Decided Point 8 recommends leaving them for now.
    - Done (2026-11-18): the owner decided: "Delete the page and /api/mission-control in a follow-up; keep /api/observations." The owner also reported 5.2 (migration applied to production) and 5.3 (browser check) done, with success.
    - _Requirements: 6.1, 6.2_

  - [x] 5.5 Deploy (needs the owner)
    - Merging does not deploy. The owner decides when to deploy the web service, after 5.2, as with other stories.
    - Done (2026-11-18): the deploy is live and tested.
