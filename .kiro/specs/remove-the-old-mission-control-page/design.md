# Design Document: Remove the old Mission Control page

## Overview

This story deletes code that nothing reaches. The old page `App` (`apps/mission-control/src/App.tsx`) is imported by no file except its own test. `Platform.tsx` stopped routing it in "One page for every World", and `main.tsx` renders only `Platform`. The route `GET /api/mission-control` (`apps/api/src/app.ts`) is called only by that page's client (`createMissionControlApiClient`) and by six API tests. The story removes the page, its test, the route, and the route's use in tests. It adds no code, no table, no endpoint and no migration.

## Architecture

### What exists already

- `apps/mission-control/src/App.tsx` (365 lines): exports `ContentLabel`, `MissionControlView`, `MissionControlScreenState`, `MissionControlApiClient`, `createMissionControlApiClient` and `App`. `App.test.tsx` (196 lines) imports only from `./App.js`. A search of `apps` finds no other importer.
- `apps/mission-control/src/main.tsx` renders `Platform`. `Platform.tsx` has no import of `App` and routes `/dead-reckoning` to the World page.
- `apps/api/src/app.ts` line 158 registers `GET /api/mission-control`, which calls `authenticateRequest(..., "tenant_read")` and then `missionControl.getView`. The same file's `missionControl` option, `MissionControlView["authentication"]` type and `missionControl.submitObservation` / `acceptGenuineObservation` calls are used by other routes and stay.
- `apps/api/src/mission-control.ts`: the service and its types. Unchanged.
- `apps/api/src/app.test.ts`: tests that call the route, listed in the next section.
- The `Dockerfile`, `package.json` workspaces and `README.md` name the folder `apps/mission-control`, which stays.

## Components and Interfaces

### What is new

Nothing is added. The changes are deletions and test edits.

#### Deleted

- `apps/mission-control/src/App.tsx`
- `apps/mission-control/src/App.test.tsx` (its tests check only the deleted page and client)
- In `apps/api/src/app.ts`, the `api.get("/api/mission-control", ...)` block. After it goes, check that every import in the file is still used (`LocalMissionControlService`, `MissionControlInputError`, `MissionControlService`, `MissionControlView` all are, by the observation and gateway routes). Remove an import only if lint says it is unused.

#### Changed tests in `apps/api/src/app.test.ts`

Each line below is an existing test this story changes, with what replaces it. They are listed in the pull request.

| Test (by name) | Today | After |
|---|---|---|
| "exposes seeded Mate continuity and an explicit unavailable Observation state" | `GET /api/mission-control`, checks the view | Build the same service (`apiWith` uses `new LocalMissionControlService()` by default; construct one and pass it), call `getView("local_fixture")` and check the same fields |
| "projects the selected adapter's unavailable state without claiming physical evidence" | `GET` with an unavailable live source | Call `missionControl.getView("local_fixture")` on the same service and check the same fields, including that `"countsAsGenuinePhysicalObservation":true` does not appear |
| "restores the fixed first experience after API and browser restart" | `POST /api/observations`, then `GET` on a restarted API | `POST` as today, then a new `LocalMissionControlService` with the same store calls `getView("local_fixture")` and the result equals the first view; the canary strings stay absent from its JSON |
| "uses the approved interactive authentication boundary when configured" | Calls `GET` without and with a token | Calls `GET /api/world` without a token (401, same message) and with a token (200), and checks the boundary was called with the same Organization, World and operation, `tenant_read`. `GET /api/world` makes the same `authenticateRequest(..., "tenant_read")` call (`apps/api/src/app.ts`, line 179). It needs the `world` option, so the test passes a small `world` stub whose `getWorld` returns a fixed value |
| "rejects malformed submissions and redacts internal service failures" | The malformed `POST` check, then a failing service through `GET` | The malformed `POST` check stays. The failing service is exercised through `POST /api/observations` (its `submitObservation` throws), checking the same 503 body and that "password" and "token" are absent |
| "authenticates gateway ingest and acknowledges created and equivalent retry results" | Ends with `GET` to read the view after the gateway ingest | Ends with `missionControl.getView("authenticated")` on the service passed in, checking the same `status` and `observationSources.live` fields |

The test "does not route persisted gateway data as genuine while the selected live path is unavailable" never calls the route and does not change. No other test file calls the route.

One thing to check when writing the "interactive authentication" change: `GET /api/world` returns 503 when the `world` option is missing, so the test must pass one. Read the existing `apiWith` helper and the `WorldView` type before editing, and check the 200 body is the stub's value.

#### Checks that nothing still points at the deleted code

A task runs these searches and reports the results:

- `grep -rn "api/mission-control" apps packages Dockerfile package.json README.md AGENTS.md` returns nothing outside `.kiro/specs/`, `docs/` and `node_modules`.
- `grep -rn "from \"./App" apps/mission-control/src` returns nothing.
- `grep -rn "createMissionControlApiClient\|MissionControlScreenState\|MissionControlApiClient" apps packages` returns nothing.

Earlier specs that name the route (`one-page-for-every-world`, the frozen `dead-reckoning` spec, others) are history and stay as written.

## Data Models

This story adds no table, column or migration, and changes no data shape; see the Overview.

## Correctness Properties

### Property 1: The old route answers like any unknown path

A request to `GET /api/mission-control` receives the same status and body shape as a request to any path the API does not know.

**Validates: Requirement 2.1.**

Not yet a property-based test; checked by `apps/api/src/app.test.ts`, "no longer serves the old Mission Control view".

### Property 2: Nothing still reaches the deleted page or route

No source file, script, Dockerfile or `package.json` imports `App.js` from the Animates_Web_App or calls `/api/mission-control`.

**Validates: Requirements 1.2, 4.1.**

Not yet tested; the build fails on an import of a deleted file, but no test searches for the route path.

## Error Handling

This story specifies no new failure behaviour; the existing error handling of `POST /api/observations` stays as it is (see Security and Testing Strategy).

## Testing Strategy

No generated test sweeps. The proof is:

- `npm run build`, `npm run lint` and `npm test` pass. Lint matters here because deleting a route can leave an unused import.
- The six changed tests in the table pass, and the tests named in Requirement 3 still check what they checked.
- `App.test.tsx` is gone, and the web app's other tests (`Platform.test.tsx` and the rest) pass unchanged.
- The three searches above return nothing.
- Before each test run, load `~/dead-reckoning-test.env` and pass `POSTGRES_TEST_DATABASE_URL` on the `npm test` command line. Report the full test count, and that the database tests ran and were not skipped. The count falls by the number of tests in the deleted `App.test.tsx`; the report gives both numbers.
- Existing tests this story changes: only the six above and the deleted `App.test.tsx`. Each is listed in the pull request with the requirement that replaces it (Requirements 1.3, 2 and 3). The tenant-isolation and transaction-runner tests pass unchanged.

## Decided Points

1. **Delete, do not deprecate.** The owner decided on 2026-11-18 (Design of "One page for every World", Decided Point 8) to delete the page and the route and to keep `POST /api/observations`. Nothing else calls the route (checked by search below), so no stub or redirect is left.
2. **The service stays.** `LocalMissionControlService` still builds the observation response for `POST /api/observations`, `PUT /api/gateway/observations` calls `acceptGenuineObservation`, and `projectWorld` uses its `authentication` type. Its `getView` method is no longer called by the app, but its own tests (`mission-control-store.test.ts`, `mission-control-memories.test.ts`) and the rewritten API tests read it. Removing it would grow the story.
3. **Keep coverage by reading the service directly.** Tests that used the route only as a window onto the service read the same view from the service. The test that proved the interactive sign-in boundary moves to `GET /api/world`, which asks for the same `tenant_read` operation. `POST /api/observations` already has its own `observation_ingest` boundary tests.
4. **No folder rename, no stylesheet cleanup, no message rewording.** See the Non-Goals in the requirements.

## Security

- The change removes an authenticated read route. It adds none and relaxes no check.
- `POST /api/observations` keeps its sign-in rule, input checks and redaction. `POST /api/observations` has its own `observation_ingest` boundary tests, which stay. The rewritten sign-in test checks the `tenant_read` boundary on `GET /api/world`.
- The route removed needed `tenant_read`. Nothing else depended on that path, so no permission becomes unused or loosened.
- No row-level security policy, migration or database function changes.

## Open Questions for the Owner

None block the build.

- The two messages that still say "Mission Control" (`Typed in Mission Control` and the gateway reconnect text) are left alone. If the owner wants them reworded to say "World page", that is a separate small story, because the first one is stored in the Channel and old records would still carry the old text.
- The final group asks the owner to confirm the deploy shows no change. Merging does not deploy.
