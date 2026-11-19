# Design Document: One page for every World

## Overview

The owner's page (`OwnedWorld` in `apps/mission-control/src/MakerPages.tsx`) is already the better page: tabs, the Channel with approvals, Mates and devices, episodes, setup and settings. This story makes it the only World page. It gives every World a short, fixed address made from its name, `/worlds/<slug>`, lets the page show a read-only view of the public World to visitors, and turns every older address into a link that leads to it.

The database gains one column, `app.environment.slug`, one migration, and a changed signature for two existing functions. The API gains fields on three existing responses and one optional input. No new table, no new endpoint, no policy change.

## Architecture

This story adds no new service, endpoint or table. The changed pieces are described in Components and Interfaces (API, routes, the World page) and Data Models (the migration).

## Components and Interfaces

### What exists already

- `apps/mission-control/src/Platform.tsx`: `Route`, `ROUTES`, `OWNED_WORLD` (`/my-worlds/<uuid>`), `routeFor`, `usesPublicWorld`, `loadWorld` (`GET /api/world`), the `Platform` shell (nav, popstate, refresh every `WORLD_REFRESH_MS`), `Skinned`, `Home`, and the shared pieces `Channel`, `MateCards`, `DeviceCards`, `WorldEpisodes`, `EarlierTurns`, `WorldHead`. `SmallWorld` is the stacked public layout. It also renders the older `MissionControl` (`App.tsx`) at `/dead-reckoning`.
- `apps/mission-control/src/MakerPages.tsx`: `OwnedWorld` with `WORLD_TABS`, `useWorldTab`, `WorldSetup`, `WorldSettings`, `SkinDesigner`, `SpeakBox`; `MyWorlds` (the list from `GET /api/me/worlds`, the create form, links and a `pushState` to `/my-worlds/<id>` after creating); `SignedOutPrompt`.
- `apps/mission-control/src/Episodes.tsx`: `EpisodeReview` for members and `PublicEpisodes` for visitors. `skin.ts` accepts both the public and the member image and still paths. `session.ts`: `useSession`, `apiRequest`, `ApiError`.
- `apps/api/src/animates-world.ts`: `WorldView`, `projectWorld`, `PgWorldService.getWorld`. `apps/api/src/user-worlds.ts`: `MemberWorld`, `WorldDirectory`, `PgWorldDirectory.listWorlds` and `createWorld`, `UserWorldsService.getWorld` and `createWorld`, `UserWorldsError`.
- `apps/api/src/app.ts`: `GET /api/world`, `GET /api/me/worlds`, `POST /api/worlds`, `GET /api/worlds/:environmentId` (401, 403 or 404 for non-members), and the fallback that serves the web app for other paths.
- `packages/postgres/src/world-repository.ts`: `loadWorkspace` selects the environment row (`WorkspaceSnapshot.environment`).
- Database: `app.environment` (id, organization_id, name, description, experience, time_zone, theme, director, ...; unique `(organization_id, name)`), `app.list_user_worlds(text)` and `app.create_owned_world(text, text, text)` from migration `1762100000007_owned_worlds.sql` (both SECURITY DEFINER, executable by `dead_reckoning_runtime`, a maker may own at most 10 Worlds, a repeated name in one Organization is refused with message `you already have a world with that name`). Definer-function errors with code `22023` already reach the user as their own message (`user-worlds.ts`). The `slug` CHECK pattern on `catalog.device_model` is in `1762100000005_workspace_config.sql`.
- Insert paths for Worlds: `1762100000001_hackathon_seed.sql`, `app.create_owned_world`, `packages/postgres/scripts/apply-workspace.ts`, and test fixtures.
- Tests: `Platform.test.tsx`, `animates-world.test.ts`, `user-worlds.test.ts`, and the database tests in `packages/postgres/src`.

### API

- `packages/postgres/src/world-repository.ts`: `loadWorkspace` also selects `slug`, and `WorkspaceSnapshot.environment` gains `slug: string`.
- `apps/api/src/animates-world.ts`: `WorldView` gains `worldId: string` and `worldSlug: string`, set in `projectWorld` from `snapshot.environment`. Both the public response and the Member response carry them.
- `apps/api/src/user-worlds.ts`: `MemberWorld` gains `slug`; `PgWorldDirectory.listWorlds` reads it from `app.list_user_worlds`. `WorldDirectory.createWorld`, `PgWorldDirectory.createWorld` and `UserWorldsService.createWorld` take an optional `slug`; the service trims it and passes `null` when empty. A `22023` error becomes `invalid_input` with the function's message, as other definer errors do today.
- `apps/api/src/app.ts`: `POST /api/worlds` reads an optional `slug` string from the body and passes it on. Nothing else about the routes changes.

### Routes (`Platform.tsx`)

- `Route` gains `` `/worlds/${string}` `` and loses `/dead-reckoning` and `/my-worlds/${string}` as typed routes. `WORLD_PAGE = /^\/worlds\/([a-z0-9-]{2,40}|[0-9a-f-]{36})$/iu` matches a slug or an id. A helper `isWorldId(value)` tells them apart by UUID shape.
- `routeFor` keeps `/world` (and `/world/`), maps `/dead-reckoning` to `/world`, maps `/my-worlds/<uuid>` to `/worlds/<uuid>`, keeps `/worlds/<slug-or-uuid>`, and sends anything else to `/`.
- A pure helper `canonicalPath(route, worlds)` says what address to show. It returns `null` when the address is already `/worlds/<slug>`. It returns `/worlds/<slug>` when given an id and the id's World is in `worlds` (the Member's list or the public response). For `/world` it uses the public response's `worldSlug`. It never returns a path for a World the viewer cannot open.
- `Platform` runs the redirect effect: for `/world` it waits for `loadWorld()`; for an id it asks the Member list and then the public response (see the next section). It calls `window.history.replaceState` with the hash kept. If `loadWorld()` fails on `/world` it shows the existing error and leaves the address.
- `usesPublicWorld` still includes `/world`, so its one load of the public World, with the existing loading and error text, is reused; the redirect happens once that has loaded. The 30-second refresh for `/world` moves into the World page. `MissionControl` and its import are removed from `Platform.tsx`.
- `MyWorlds` links and the `pushState` after creating a World use `/worlds/<slug>`. The create form gets an optional address field with a live suggestion (the same rule as the database, written once as a small function in the web app and used only for the hint), and shows the refusal message from the API.

### The World page (`MakerPages.tsx`)

`OwnedWorld` becomes `WorldPage`. It takes the address part (a slug or an id) and an optional `initialWorld` (the public response) that skips the request, as `Platform` does. It works in one of two modes.

1. **Member.** A signed-in viewer's page reads `GET /api/me/worlds` and finds the World whose `slug` (or, for an id, `environmentId`) matches. If found, it asks `GET /api/worlds/:id` as today. Everything after that is as the owner's page is today. When the address was an id, the page redirects to `/worlds/<slug>`.
2. **Visitor.** When the viewer is signed out, or no World in their list matches, the page asks `GET /api/world` and shows the read-only view only when its `worldSlug` (or `worldId`) equals the address. The view uses the header, tabs Channel, Mates & devices and Episodes, `Channel` without `speak` or `decide`, `MateCards`, `DeviceCards` and `WorldEpisodes`. No Agent access or Settings tab, no `EpisodeReview`.

If neither applies, the page shows the sign-in prompt (signed out) or one "World not found" message (signed in), the same for a slug that does not exist and one the viewer may not open. A signed-out viewer never sends a request for private records. The refresh every `WORLD_REFRESH_MS` repeats whichever request produced the view. Tab and role logic stay as they are.

The stacked public layout `SmallWorld` is deleted. `Skinned`, `WorldHead`, `Channel`, `MateCards`, `DeviceCards`, `WorldEpisodes` and `EarlierTurns` stay and are reused.

### Not changed

`apps/mission-control/src/App.tsx`, `App.test.tsx`, `/api/mission-control` and `/api/observations`. The skin and still path checks in `skin.ts`. The public image, still and video routes. Every row-level security policy.

## Data Models

### Migration `1762100000049_world_slug.sql`

Number 049: numbers 046 to 048 are unused. One new migration, no edit to an existing one, with a `-- Down Migration` section. `packages/postgres/MIGRATIONS.md` gains its entry in the same commit.

- `app.reserved_world_slug(text)`: immutable, returns true for the Reserved_Words.
- `app.make_world_slug(world_name text)`: lowercases the name, turns each run of characters outside a to z and 0 to 9 into one hyphen, trims hyphens, cuts to 36 characters, uses `world` (itself reserved, so the result is `world-2` or later) when nothing is left, and then returns the first free candidate from the base, `base-2`, `base-3`, and so on, skipping reserved words. It reads `app.environment` as its owner so it sees every World. It is `SECURITY DEFINER` with a fixed `search_path`, and no role other than the table owner and the trigger can run it.
- `app.environment.slug text`, added nullable, backfilled in `created_at, id` order by calling the same rule, then set `NOT NULL`, with `UNIQUE`, and a CHECK that the slug is 2 to 40 characters, matches `^[a-z0-9]+(-[a-z0-9]+)*$`, does not match the UUID shape, and is not reserved.
- `BEFORE INSERT` trigger `app.environment_slug_default`: when `NEW.slug IS NULL`, set it to `app.make_world_slug(NEW.name)`.
- `BEFORE UPDATE` trigger `app.environment_slug_fixed`: raises (`23514`, message "a World's address cannot be changed") when `NEW.slug` differs from `OLD.slug`.
- `app.list_user_worlds(text)`: dropped and created again with one more returned column, `slug`, because a function's returned columns cannot change in place. Same body otherwise, same grants (`REVOKE ... FROM PUBLIC`, `GRANT EXECUTE ... TO dead_reckoning_runtime`).
- `app.create_owned_world(text, text, text, text)`: the three-argument function is dropped and a four-argument one replaces it with `world_slug text DEFAULT NULL`. It keeps every existing check. When `world_slug` is given it is trimmed, lowercased and checked; an invalid, reserved or taken one raises `22023` with a message that names the problem (for example `that address is already taken`), and nothing is created. When it is empty, the insert leaves `slug` null and the trigger makes it. Same grants. The function returns the same two columns and nothing changes in who may call it.
- No row-level security policy is created, changed or dropped. `app.environment` keeps its existing policies; the column is read through the same policies as the rest of the row.
- Down: drop the two triggers, the four-argument function, the new `list_user_worlds`; recreate `list_user_worlds(text)` and `create_owned_world(text, text, text)` exactly as in `1762100000007`, with their grants; drop the column and the helper functions.

## Correctness Properties

### Property 1: A World's address never changes once made

For any World, its Slug after creation equals its Slug at creation: renaming the World keeps it, and the Tenant_Data_Store rejects any update that changes it.

**Validates: Requirements 4.6, 4.7.**

Not yet a property-based test; checked by `packages/postgres/src/world-slug.integration.test.ts`, "keeps the slug when the World is renamed and refuses any change to it".

### Property 2: Every Slug is valid and unique

For any World stored, its Slug is 2 to 40 characters of lowercase a to z, 0 to 9 and single inner hyphens, is not UUID-shaped, is not a Reserved_Word, and no other World in any Organization has it.

**Validates: Requirement 4.1.**

Not yet a property-based test; checked by `packages/postgres/src/world-slug.integration.test.ts`, "has given every World that exists a unique, valid slug" and "refuses a UUID-shaped, reserved or malformed slug at the table".

### Property 3: A read-only World offers no way to act

Whenever the World_Page shows a World read-only, it shows no box to speak in the Channel, no Approve or Decline buttons, no setup controls and no episode review controls.

**Validates: Requirement 3.2.**

Not yet a property-based test; checked by `apps/mission-control/src/Platform.test.tsx`, "shows a visitor the public World read-only: no box to speak, no Approve or Decline, no setup tabs". That test does not yet check the episode review controls.

## Error Handling

- `app.create_owned_world` with an invalid, reserved or taken `world_slug` raises `22023` with a message that names the problem, and nothing is created; the API turns it into `invalid_input` with that message, and the create form shows it.
- An update of `slug` raises `23514` with the message "a World's address cannot be changed".
- If `loadWorld()` fails on `/world`, the page shows the existing error and leaves the address.
- A slug that does not exist and one the viewer may not open give the same result: the sign-in prompt when signed out, one "World not found" message when signed in.

## Testing Strategy

No generated test sweeps. Each group names the tests that prove it.

- Database tests (run with `POSTGRES_TEST_DATABASE_URL` set, in `packages/postgres/src`): the backfill gives every existing World a unique, valid slug, oldest first; a new World with the same name gets `-2`; a name with no a to z or digits gets `world-2`; a reserved name such as `New` gets `new-2`; an explicit invalid, reserved or taken slug is refused and creates nothing; an update of `slug` is refused while an update of `name` leaves it alone; the CHECK refuses a UUID-shaped slug; `list_user_worlds` returns `slug`; a direct insert with no slug (the way existing fixtures insert) still works. The existing tenant-isolation and transaction-runner tests pass unchanged.
- The migration is verified on a freshly recreated test database in addition to the existing one, and the report says so or says it could not be done. A full drop of the test database is done by the owner, not the worker.
- `animates-world.test.ts`: `projectWorld` and the public response carry `worldId` and `worldSlug` for the snapshot's environment.
- `user-worlds.test.ts`: `listWorlds` passes `slug` through; `createWorld` passes an optional slug, passes `null` when empty, and a `22023` message becomes `invalid_input`.
- `Platform.test.tsx`: `routeFor` and `canonicalPath` (see the tasks); the World page in Member mode (tabs, speak box, approvals as today) and Visitor mode (no speak box, no Approve or Decline, no Settings or Agent access tab, approved episodes only); a slug that no list contains shows the same message signed in, and the sign-in prompt signed out, with none of the World's data; the create form's suggestion matches the database rule for the same sample names.
- Static markup does not run effects, so a test of the Visitor view renders `Platform` at `/worlds/<slug>` with `initialWorld` set to the public response. `Platform` passes `initialWorld` down to `WorldPage`, which then skips its own request.
- Existing tests this story changes, each listed in the pull request with the requirement that replaces it: the `routeFor` test (it expects `/dead-reckoning` to stay a route; Requirement 2 replaces that), the render tests that use `initialRoute="/world"` in `Platform.test.tsx` (the page is now at `/worlds/<slug>`; Requirements 1 and 3), and any test fixture that builds a `MemberWorld`, `WorkspaceSnapshot` or `WorldView` by hand and needs the new field (Requirement 5). The home fixture's `route: "/dead-reckoning"` becomes `"/world"` so it matches the API. No tenant-isolation or transaction-runner test changes.

## Decided Points

1. **Address.** `/worlds/<slug>`, for example `/worlds/dead-reckoning`. `/my-worlds` (the list) stays.
2. **The id stays the key.** No table refers to a slug. The slug is a unique, fixed name on `app.environment`, used only to find a World from the address bar.
3. **No new endpoint.** A Member's page finds the World for a slug from `GET /api/me/worlds`, which already lists only that user's Worlds and now includes each World's slug. A Visitor's page uses `GET /api/world`, which now includes `worldId` and `worldSlug`. A slug-to-id endpoint was rejected: it would answer for any World, so it would tell a stranger which slugs exist and give them a World's id, and it would need its own access rules. The two existing lists need no new rule, and they answer the same way for a slug that does not exist and one that belongs to someone else.
4. **Who may type an address.** Self-service creation offers an optional address field, filled with a suggestion from the name as the maker types. If the maker types one and it is invalid, reserved or taken, creation is refused with a message and the maker picks another. If the maker leaves it as suggested, the function adds `-2`, `-3` and so on when the name is taken. A typed address never gets a number added behind the maker's back. After creation nobody edits it.
5. **Fixed once made.** A trigger rejects any update of `slug`. Renaming a World changes its name and nothing else. Old slugs are never kept, because they never change.
6. **Where the slug is made.** In the database, in one function, `app.make_world_slug(name)`, and a `BEFORE INSERT` trigger on `app.environment` that fills `slug` when it is empty. Every insert path then works with no change: the cottage seed, `workspace:apply`, `create_owned_world`, and the existing tests that insert Worlds directly. The column is `NOT NULL` after the backfill.
7. **Old addresses redirect in the browser.** `/my-worlds/<id>`, `/worlds/<id>`, `/world` and `/dead-reckoning` all end at `/worlds/<slug>`. The browser keeps the hash, and the redirect replaces the history entry. The server already returns the web app for any non-API path (`web-fallback.ts`), so no server redirect is needed. A slug cannot be shaped like a UUID, so the page can tell an id from a slug by its shape.
8. **The older Mission Control page is unrouted, and the owner decided (2026-11-18) that it is deleted in a follow-up story.** `App.tsx`, `App.test.tsx` and `/api/mission-control` stay in the code until that story; `/api/observations` stays for good. This story does not delete them. The page's observation form and continuity panels disappear from the web app; the continuity story in the Mates and the Channel epic brings continuity back on the World page.
9. **The slug is not a secret and not an authority.** The public World is open to anyone already. Membership and row-level security decide access exactly as before.
10. **Slug rules.** 2 to 40 characters, lowercase a to z, digits, single hyphens between them. This follows the existing device `slug` CHECK (`^[a-z0-9-]+$`, migration `1762100000005`) and is stricter: no leading, trailing or doubled hyphen, a length limit, no UUID shape, and a reserved list. The reserved list is `new`, `edit`, `create`, `settings`, `admin`, `api`, `registry`, `sign-in`, `my-worlds`, `world`, `worlds`. `dead-reckoning` is allowed. Names with no letters or digits a to z (for example a Japanese name) start from `world`, which is reserved, so they get `world-2`, `world-3` and so on, and a maker who wants a better address types one.

## Security

- The slug is a lookup name with no authority. The page finds a Member's World only in that user's own list, which `app.list_user_worlds` already limits to their active Memberships. It finds the public World only in the response of `GET /api/world`, which is limited to the read-only viewer on the one configured World and to approved episodes.
- No endpoint turns a slug into an id for a stranger. A slug that does not exist and a slug of a private World the viewer cannot open give the same message.
- `GET /api/worlds/:id` still refuses non-Members under the same checks and row-level security. No policy is created, changed or dropped.
- The new SQL functions use a fixed `search_path`, take no dynamic SQL, and run the name through string functions only. The slug is a validated value everywhere it is used, in the database CHECK and again in the web app's route pattern, before it is placed in a path.
- The redirect only writes a path built from a slug the database returned.
- Slugs are unique across all Organizations, so a maker can learn that an address is taken. That is the cost of a global address. Reserved words keep platform paths free.

## Open Questions for the Owner

None block the build.

- Decided Point 8 is settled: the owner decided on 2026-11-18 to delete the older Mission Control page and `/api/mission-control` in a follow-up story, and to keep `/api/observations`.
- The cottage World's slug comes from its stored name by the backfill. If its name is not "Dead Reckoning", its slug will not be `dead-reckoning`; the owner checks it in the last group, before deploy. Because a slug can never be changed, a wrong one means a new migration. The check is cheap, so do it first.