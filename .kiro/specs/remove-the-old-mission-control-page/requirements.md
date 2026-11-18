# Requirements Document

Replaces no dead-reckoning requirements.

## Introduction

Remove the old Mission Control page deletes code that nothing uses any more. The story "One page for every World" gave every World one page at `/worlds/<slug>` and stopped routing the older cottage-only Mission Control page. The page's code is still in the repository: `apps/mission-control/src/App.tsx` and its test, and the `GET /api/mission-control` route that only that page called. The owner decided on 2026-11-18 to delete them in a follow-up story, and to keep `POST /api/observations`. This is that story.

Nothing a person can see or do changes. No address, page, button or response the web app uses today is touched. The story removes one page component, one test file, one API route, and the API tests that reach the route, and it keeps what those tests proved by checking the same things another way.

No frozen requirement is replaced. Requirement 22.4 was already replaced by "One page for every World", and no other requirement in the frozen spec describes this page or this route. The "Replaced requirements" table in the frozen spec gets no new row.

## Scope

This story includes:

- deleting `apps/mission-control/src/App.tsx` and `apps/mission-control/src/App.test.tsx`;
- deleting the `GET /api/mission-control` route from `apps/api/src/app.ts`;
- changing the API tests in `apps/api/src/app.test.ts` that call that route, so they no longer call it and still check what they checked; and
- a check that nothing in the repository still imports the deleted files or calls the deleted route.

This story excludes:

- `POST /api/observations`, which stays, with its checks and behaviour unchanged;
- `apps/api/src/mission-control.ts` and `mission-control-store.ts` (the service that makes the observation response, which `POST /api/observations`, the gateway ingest and the World view still use), and their tests;
- the name of the `apps/mission-control` folder and package, which hold the whole Animates web app;
- styles in `styles.css` that only the old page used, which stay in the shared stylesheet;
- the wording "Mission Control" in two messages the API still sends (the source label "Typed in Mission Control" and the gateway reconnect message);
- any database change, migration, row-level security policy, new endpoint or new permission; and
- the other stories in the World Management epic.

## Glossary

- **Old_Mission_Control_Page**: The React component `App` in `apps/mission-control/src/App.tsx`, with its types, its `createMissionControlApiClient` and its observation form. Nothing routes to it.
- **Mission_Control_Route**: `GET /api/mission-control`, which returns the older single-page view. Only the Old_Mission_Control_Page calls it.
- **Observation_Route**: `POST /api/observations`, which accepts one typed observation and returns the characters' responses.
- **Mission_Control_Service**: `LocalMissionControlService` and its `MissionControlService` interface in `apps/api/src/mission-control.ts`. It stays.
- **Animates_Web_App**: The React application in `apps/mission-control`, entered at `main.tsx` and `Platform.tsx`.

## Requirements

### Requirement 1: Remove the Old Page's Code

**User Story:** As the owner, I want the unused cottage-only page gone from the code, so that nobody mistakes it for the World page or has to maintain it.

#### Acceptance Criteria

1. THE repository SHALL NOT contain `apps/mission-control/src/App.tsx` or `apps/mission-control/src/App.test.tsx`.
2. THE Animates_Web_App SHALL NOT import, export or render the Old_Mission_Control_Page or anything defined in the deleted files.
3. THE Animates_Web_App SHALL still build, type-check and pass all its remaining tests, with no existing test other than the deleted `App.test.tsx` changed.
4. THE Animates_Web_App SHALL render the same pages at the same addresses as before the change.

### Requirement 2: Remove the Old Route

**User Story:** As the owner, I want the API to stop offering a view that no page reads, so that the API shows only what the product uses.

#### Acceptance Criteria

1. THE API SHALL NOT register `GET /api/mission-control`, and a request to it SHALL receive the same answer as any other unknown path.
2. THE API SHALL keep the Observation_Route, with the same sign-in rule, input checks, responses and error messages as before.
3. THE API SHALL keep every other route unchanged, including `GET /api/world`, the gateway observation route and the worker.
4. THE Mission_Control_Service SHALL stay unchanged, and `POST /api/observations`, `PUT /api/gateway/observations` and the World view SHALL still use it as before.

### Requirement 3: Keep What the Tests Proved

**User Story:** As a maintainer, I want the deleted route's tests replaced by checks of the same behaviour, so that removing the route does not lose coverage of the service or the `tenant_read` sign-in rule.

#### Acceptance Criteria

1. THE API tests SHALL NOT call `/api/mission-control`.
2. WHEN an API test used the route only to read the service's view, THE test SHALL read the same view from the Mission_Control_Service directly and check the same fields, so that the unavailable state, the seeded continuity, the restart restore and the gateway-ingest result stay checked.
3. THE API tests SHALL still check that a read route that asks for `tenant_read` (`GET /api/world`) refuses a request without a valid sign-in when the interactive boundary is configured, accepts one with it, and passes the same Organization, World and operation to the boundary.
4. THE API tests SHALL still check that an internal failure in the Mission_Control_Service reaches the caller of the Observation_Route as the same safe 503 message, with no secret text in the body.
5. EVERY existing test this story changes or deletes SHALL be listed in the pull request with the requirement here that replaces it, and no other existing test SHALL change. The tenant-isolation and transaction-runner tests SHALL pass unchanged.

### Requirement 4: Leave No Dangling Reference

**User Story:** As a maintainer, I want proof that nothing still points at the deleted code, so that the removal cannot break a build, a script or a document.

#### Acceptance Criteria

1. NO source file, script, Dockerfile or `package.json` SHALL import `App.js` from the Animates_Web_App, or call `/api/mission-control`.
2. THE epic page and the story's own spec SHALL be the only current documents that name the deleted route, apart from earlier specs that record it as history, which stay as written.
3. THE `README.md` and `AGENTS.md` SHALL stay correct: the folder `apps/mission-control` still holds the web app.

## Non-Goals and Deferred Work

- Renaming the `apps/mission-control` folder or the `@dead-reckoning/mission-control` package. It holds the whole web app, and a rename touches the Dockerfile, the workspace list and every import path for no user benefit.
- Removing `getView` from the Mission_Control_Service. The service's own tests and the API tests in Requirement 3 still read it, and removing it is a larger change than this story.
- Removing the stylesheet rules (`.observation-form`, `.response-card`, `.masthead` and similar) that only the old page used. They are harmless, and the stylesheet is shared by the whole web app.
- Changing the two messages that still say "Mission Control" (`Typed in Mission Control` in `apps/api/src/animates-world.ts` and the reconnect message in `apps/api/src/gateways.ts`). The first is stored and shown in the Channel, and both are covered by tests. Rewording them is a separate, small story if the owner wants it.
