# Design Document: Remove the old Mission Control page

## Overview

This story deletes code that nothing reaches. The old page `App` (`apps/mission-control/src/App.tsx`) is imported by no file except its own test. `Platform.tsx` stopped routing it in "One page for every World", and `main.tsx` renders only `Platform`. The route `GET /api/mission-control` (`apps/api/src/app.ts`) is called only by that page's client (`createMissionControlApiClient`) and by six API tests. The story removes the page, its test, the route, and the route's use in tests. It adds no code, no table, no endpoint and no migration.

## Decided Points

1. **Delete, do not deprecate.** The owner decided on 2026-11-18 (Design of "One page for every World", Decided Point 8) to delete the page and the route and to keep `POST /api/observations`. Nothing else calls the route (checked by search below), so no stub or redirect is left.
2. **The service stays.** `LocalMissionControlService` still builds the observation response for `POST /api/observations`, `PUT /api/gateway/observations` calls `acceptGenuineObservation`, and `projectWorld` uses its `authentication` type. Its `getView` method is no longer called by the app, but its own tests (`mission-control-store.test.ts`, `mission-control-memories.test.ts`) and the rewritten API tests read it. Removing it would grow the story.
3. **Keep coverage by reading the service directly.** Tests that used the route only as a window onto the service read the same view from the service. Tests that proved the sign-in rule move to the route that keeps it, `POST /api/observations`.
4. **No folder rename, no stylesheet cleanup, no message rewording.** See the Non-Goals in the requirements.

## What exists already

- `apps/mission-control/src/App.tsx` (365 lines): exports `ContentLabel`, `MissionControlView`, `MissionControlScreenState`, `MissionControlApiClient`, `createMissionControlApiClient` and `App`. `App.test.tsx` (196 lines) imports only from `./App.js`. A search of `apps` finds no other importer.
- `apps/mission-control/src/main.tsx` renders `Platform`. `Platform.tsx` has no import of `App` and routes `/dead-reckoning` to the World page.
- `apps/api/src/app.ts` line 158 registers `GET /api/mission-control`, which calls `authenticateRequest(..., "tenant_read")` and then `missionControl.getView`. The same file's `missionControl` option, `MissionControlView["authentication"]` type and `missionControl.submitObservation` / `acceptGenuineObservation` calls are used by other routes and stay.
- `apps/api/src/mission-control.ts`: the service and its types. Unchanged.
- `apps/api/src/app.test.ts`: tests that call the route, listed in the next section.
- The `Dockerfile`, `package.json` workspaces and `README.md` name the folder `apps/mission-control`, which stays.

## What is new

Nothing is added. The changes are deletions and test edits.

### Deleted

- `apps/mission-control/src/App.tsx`
- `apps/mission-control/src/App.test.tsx` (its tests check only the deleted page and client)
- In `apps/api/src/app.ts`, the `api.get("/api/mission-control", ...)` block. After it goes, check that every import in the file is still used (`LocalMissionControlService`, `MissionControlInputError`, `MissionControlService`, `MissionControlView` all are, by the observation and gateway routes). Remove an import only if lint says it is unused.

### Changed tests in `apps/api/src/app.test.ts`

Each line below is an existing test this story changes, with what replaces it. They are listed in the pull request.

| Test (by name) | Today | After |
|---|---|---|
| "exposes seeded Mate continuity and an explicit unavailable Observation state" | `GET /api/mission-control`, checks the view | Build the same service (`apiWith` uses `new LocalMissionControlService()` by default; construct one and pass it), call `getView("local_fixture")` and check the same fields |
| "projects the selected adapter's unavailable state without claiming physical evidence" | `GET` with an unavailable live source | Call `missionControl.getView("local_fixture")` on the same service and check the same fields, including that `"countsAsGenuinePhysicalObservation":true` does not appear |
| "restores the fixed first experience after API and browser restart" | `POST /api/observations`, then `GET` on a restarted API | `POST` as today, then a new `LocalMissionControlService` with the same store calls `getView("local_fixture")` and the result equals the first view; the canary strings stay absent from its JSON |
| "uses the approved interactive authentication boundary when configured" | Calls `GET` without and with a token | Calls `POST /api/observations` with a valid body without a token (401, same message) and with a token (200, `authentication: "authenticated"`), and checks the boundary was called with the same Organization, World and operation. The operation is `observation_ingest`, which is what `POST` passes today, so the expected call changes from `tenant_read` to `observation_ingest` |
| "rejects malformed submissions and redacts internal service failures" | The malformed `POST` check, then a failing service through `GET` | The malformed `POST` check stays. The failing service is exercised through `POST /api/observations` (its `submitObservation` throws), checking the same 503 body and that "password" and "token" are absent |
| "authenticates gateway ingest and acknowledges created and equivalent retry results" | Ends with `GET` to read the view after the gateway ingest | Ends with `missionControl.getView("authenticated")` on the service passed in, checking the same `status` and `observationSources.live` fields |

The test "does not route persisted gateway data as genuine while the selected live path is unavailable" never calls the route and does not change. No other test file calls the route.

One thing to check when writing the "interactive authentication" change: the `POST` handler uses `options.users` when both `users` and `showcaseEnvironmentId` are set, and `authenticateRequest(..., "observation_ingest")` otherwise. The test builds `apiWith({ authentication })` with neither of the first two, so it takes the second path. Read the existing `apiWith` helper before editing and confirm.

### Checks that nothing still points at the deleted code

A task runs these searches and reports the results:

- `grep -rn "api/mission-control" apps packages Dockerfile package.json README.md AGENTS.md` returns nothing outside `.kiro/specs/`, `docs/` and `node_modules`.
- `grep -rn "from \"./App" apps/mission-control/src` returns nothing.
- `grep -rn "createMissionControlApiClient\|MissionControlScreenState\|MissionControlApiClient" apps packages` returns nothing.

Earlier specs that name the route (`one-page-for-every-world`, the frozen `dead-reckoning` spec, others) are history and stay as written.

## Security

- The change removes an authenticated read route. It adds none and relaxes no check.
- `POST /api/observations` keeps its sign-in rule, input checks and redaction. The rewritten sign-in test checks this on the route that keeps it.
- The route removed needed `tenant_read`. Nothing else depended on that path, so no permission becomes unused or loosened.
- No row-level security policy, migration or database function changes.

## Testing Strategy

No generated test sweeps. The proof is:

- `npm run build`, `npm run lint` and `npm test` pass. Lint matters here because deleting a route can leave an unused import.
- The six changed tests in the table pass, and the tests named in Requirement 3 still check what they checked.
- `App.test.tsx` is gone, and the web app's other tests (`Platform.test.tsx` and the rest) pass unchanged.
- The three searches above return nothing.
- Before each test run, load `~/dead-reckoning-test.env` and pass `POSTGRES_TEST_DATABASE_URL` on the `npm test` command line. Report the full test count, and that the database tests ran and were not skipped. The count falls by the number of tests in the deleted `App.test.tsx`; the report gives both numbers.
- Existing tests this story changes: only the six above and the deleted `App.test.tsx`. Each is listed in the pull request with the requirement that replaces it (Requirements 1.3, 2 and 3). The tenant-isolation and transaction-runner tests pass unchanged.

## Open Questions for the Owner

None block the build.

- The two messages that still say "Mission Control" (`Typed in Mission Control` and the gateway reconnect text) are left alone. If the owner wants them reworded to say "World page", that is a separate small story, because the first one is stored in the Channel and old records would still carry the old text.
- The final group asks the owner to confirm the deploy shows no change. Merging does not deploy.
