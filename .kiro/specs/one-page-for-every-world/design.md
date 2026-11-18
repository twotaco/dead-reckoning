# Design Document: One page for every World

## Overview

The owner's page (`OwnedWorld` in `apps/mission-control/src/MakerPages.tsx`) is already the better page: tabs, the Channel with approvals, Mates and devices, episodes, setup and settings. This story makes it the only World page. It gives the page one address, `/worlds/:id`, lets it show a read-only view of the public World to visitors, and turns the three older addresses into links that lead to it.

Nothing moves in the database or the API routes. The web app changes, and the public World response gains one field.

## Decided Points

1. **Address.** `/worlds/:id`, as the epic says. `/my-worlds` (the list) stays, since the story is about the World page and not the list.
2. **Old addresses redirect in the browser.** `/my-worlds/:id` becomes `/worlds/:id`. `/world` and `/dead-reckoning` read the public World's id and become `/worlds/<id>`. The browser keeps the hash. The redirect replaces the history entry, so Back does not return to the old address. The server already returns the web app for any non-API path (`web-fallback.ts`), so no server redirect is needed.
3. **Who sees what, decided by the API as today.** The page asks for the Member view first when a session exists. `GET /api/worlds/:id` already answers 401, 403 or 404 for anyone who is not a Member. If that fails, the page asks `GET /api/world` and shows the read-only view only when that response's `worldId` equals the address. Otherwise it shows the error or the sign-in prompt. The browser never decides Membership.
4. **The older Mission Control page is unrouted, not deleted.** `App.tsx` and `/api/mission-control` stay in the code. Deleting them is a separate, safe change once the owner agrees nothing else uses them, and this story keeps its diff to what the merge needs. The page's observation form and continuity panels disappear from the web app; the continuity story in the Mates and the Channel epic brings continuity back on the World page.
5. **`worldId` is not a secret.** The public World is open to anyone already, and its id appears in no existing public response. Exposing it adds nothing a visitor cannot already read from the page.
6. **Home card keeps `route: "/world"`.** The home page's featured card already comes from the API as `/world`. Keeping that value avoids an API change and the redirect finishes the job.

## What exists already

- `apps/mission-control/src/Platform.tsx`: `Route`, `ROUTES`, `OWNED_WORLD` (`/my-worlds/<uuid>`), `routeFor`, `usesPublicWorld`, `loadWorld` (`GET /api/world`), the `Platform` shell (nav, popstate, refresh every `WORLD_REFRESH_MS`), `Skinned`, `Home`, and the shared pieces `Channel`, `MateCards`, `DeviceCards`, `WorldEpisodes`, `EarlierTurns`, `WorldHead`. `SmallWorld` is the stacked public layout. It also renders the older `MissionControl` (`App.tsx`) at `/dead-reckoning`.
- `apps/mission-control/src/MakerPages.tsx`: `OwnedWorld` with `WORLD_TABS`, `useWorldTab` (the tab in the hash), `WorldSetup`, `WorldSettings`, `SkinDesigner`, `SpeakBox`; `MyWorlds` with links and a `pushState` to `/my-worlds/<id>` after creating a World; `SignedOutPrompt`.
- `apps/mission-control/src/Episodes.tsx`: `EpisodeReview` for members (by World id) and `PublicEpisodes` for visitors.
- `apps/mission-control/src/skin.ts`: accepts both the public image and still paths (`/api/world/...`) and the member paths (`/api/worlds/<id>/...`), so both views draw their pictures.
- `apps/mission-control/src/session.ts`: `useSession`, `apiRequest` (attaches the session token, throws `ApiError`).
- `apps/api/src/animates-world.ts`: `WorldView`, `projectWorld`, `PgWorldService.getWorld`, the public viewer. `apps/api/src/user-worlds.ts`: `getWorld` returns `WorldView` plus `world: { id, role, canEdit, canSpeak, canApprove, ... }`.
- `apps/api/src/app.ts`: `GET /api/world`, `GET /api/worlds/:environmentId` (401, 403 or 404 for non-members), and the fallback that serves the web app for other paths.
- Tests: `apps/mission-control/src/Platform.test.tsx`, `apps/api/src/animates-world.test.ts`.

## What is new

### API: `worldId` on the World response

`WorldView` gains `worldId: string`. `projectWorld` sets it from `snapshot.environment.id`, so the public response and the Member response both carry it. No route, query or grant changes.

### Routes (`Platform.tsx`)

- `Route` gains `` `/worlds/${string}` `` and loses the `/dead-reckoning` and `/my-worlds/${string}` members. `WORLD_PAGE = /^\/worlds\/([0-9a-f-]{36})$/iu` replaces `OWNED_WORLD`.
- `routeFor` keeps `/world`, still maps `/world/` to `/world`, maps `/dead-reckoning` to `/world`, and maps `/my-worlds/<uuid>` to `/worlds/<uuid>`. Anything else still falls back to `/`.
- A small effect in `Platform` replaces the address when the path the browser shows is not the route it resolved to (`window.history.replaceState`, hash kept). For `/world` it first waits for `loadWorld()` and uses its `worldId`. If that fails it shows the existing error and leaves the address.
- `usesPublicWorld` no longer includes `/world`; only `/` and `/registry` use the shared state. `/world` triggers the one-off lookup above. The 30-second refresh for `/world` moves into the World page, which already refreshes itself.
- `MissionControl` and its import are removed from `Platform.tsx`. `MyWorlds` and "create a World" use `/worlds/<id>`.

### The World page (`MakerPages.tsx`)

`OwnedWorld` becomes `WorldPage`. It takes the World's id and works in one of two modes.

1. **Member**, when `GET /api/worlds/:id` succeeds. Everything is as today.
2. **Visitor**, when that fails or there is no session, and `GET /api/world` returns the same `worldId`. The page renders the same header, tabs and sections from that response, with these differences: no speak box, no `decide`, no Settings or Agent access tab, the Mates and devices tab shows `MateCards` and `DeviceCards` (the same as the non-editing Member sees), and the Episodes tab shows `WorldEpisodes` (approved episodes only) in place of `EpisodeReview`.

If neither mode applies, the page shows the signed-out prompt (no session) or the API's message (signed in, not a Member).

Loading order for a signed-in viewer is: Member request, then, only on failure, the public request. For a signed-out viewer the Member request is skipped and the public request runs. The refresh interval repeats whichever request produced the view.

Tab and role logic stay as they are: `tabs` hides Settings and Agent access unless `canEdit`; the shown tab falls back to Channel.

The stacked public layout `SmallWorld` is deleted, since nothing renders it any more. `Skinned`, `WorldHead`, `Channel`, `MateCards`, `DeviceCards`, `WorldEpisodes` and `EarlierTurns` stay where they are and are reused.

### Not changed

`apps/mission-control/src/App.tsx`, `App.test.tsx`, `/api/mission-control` and `/api/observations`. The skin and still path checks in `skin.ts`. The public image, still and video routes.

## Security

- The Visitor view uses only `GET /api/world`, which already limits itself to the read-only viewer on the one configured World and to approved episodes. The page compares `worldId` for display only. The API still decides what is returned, so a wrong `worldId` in the address shows nothing.
- A non-Member cannot read a private World: `GET /api/worlds/:id` already refuses them under the same checks and row-level security as before, and the page treats any failure as "not a Member".
- `worldId` returns the id of the World the response already describes and adds no data.
- The redirect only ever writes a path built from a UUID the page matched or the API returned.

## Testing Strategy

All of this story's tests run with the project's existing tools (vitest, `renderToStaticMarkup`, the API test helpers). No new database test is needed, since no table or policy changes.

- `animates-world.test.ts`: the public response and the Member response carry `worldId` equal to the environment id.
- `Platform.test.tsx`: `routeFor` maps `/my-worlds/<uuid>` to `/worlds/<uuid>`, `/dead-reckoning` to `/world`, a trailing slash, and an unknown path to `/`. A pure helper that says whether to replace the address (and with what) is tested directly.
- World page, Member mode: tabs, speak box and Approve buttons as today (the existing owner-page tests, moved to the new component name, still prove it).
- World page, Visitor mode: no speak box, no Approve or Decline, no Settings or Agent access tab, approved episodes only, the Channel and device cards present; a non-public id with no session shows the sign-in prompt and none of the World's data.
- Static markup does not run effects, so a test of the Visitor view renders `Platform` at `/worlds/<id>` with `initialWorld` set to the public response. `Platform` passes `initialWorld` down to `WorldPage`, which then skips its own request, as `Platform` already does for the shared state.
- Existing tests this story changes, each listed in the pull request with the requirement that replaces it: the `routeFor` test (it expects `/dead-reckoning` to stay a route; Requirement 2.3 replaces that) and the render tests that use `initialRoute="/world"` in `Platform.test.tsx` (the page is now at `/worlds/<id>`; Requirements 1 and 3). The home fixture's `route: "/dead-reckoning"` becomes `"/world"` so it matches the API. No tenant-isolation or transaction-runner test changes.

## Open Questions for the Owner

None block the build. Decided Point 4 (leave the older Mission Control code in place) is a recommendation the owner can overrule at review; the cleanup is one deletion.
