# Design Document: Prove Moulder's Body on the Real Path

## Overview

Most of the real path exists. This story adds one switch and one proof. The switch makes fixture data an explicit local choice. The proof is a single integration test that follows a board's Observation from the HTTP request through PostgreSQL and the worker to the capturing Mate, and shows that a typed Observation can never take its place. The owner then runs the same path on Moulder's real Pi and Roomba and keeps the record.

No migration, table, grant, policy, endpoint or page is added.

## What already exists

- **The board's report route.** `POST /api/controller/observations` in `apps/api/src/app.ts` (`registerControllerRoutes`) calls `ControllerService.observe` in `apps/api/src/controllers.ts`, which authenticates the board's token (`observation_ingest`), then `observeFor` builds an envelope with `providerKind: "installed_device"`, the board's own `providerId` and an idempotency key, and calls `ObservationIngestService.ingest`.
- **The queue in the same commit.** `ObservationIngestService.ingest` (`packages/postgres/src/observation-ingest.ts`) stores the Observation and, only for `disposition: "created"`, enqueues an `observation` job with dedupe key `observation:<id>` in the same transaction. A repeat returns `existing` and queues nothing.
- **The worker.** `PendingWorkWorker` (`apps/api/src/worker.ts`) claims jobs from PostgreSQL. The `observation` handler in `channelWorkHandlers` (`apps/api/src/channel-work.ts`) loads the Observation, finds the provider's routing, evaluates the trigger, and, for a Mate's own device, delivers it as a perception to that Mate only (queuing `perceive` work). The Mate's Thought decides whether it speaks (`perceive` handler); a line is stored in `app.channel_message` with the Observation cited.
- **Typed Observations.** `POST /api/observations` calls `LocalMissionControlService.submitObservation` (`apps/api/src/mission-control.ts`). It builds an Observation from the "Local fixture source" provider (`LOCAL_FIXTURE_PROVIDER_ID`, source `manual.local-fixture`), always labelled `deterministic_fixture` in its response through `isManualObservation`. A stored turn keeps `input_kind` `manual` or `genuine_physical` in `app.character_turn`, and the World view's timeline reads that (`packages/postgres/src/world-repository.ts`).
- **The silent fallback.** `authenticateRequest` in `app.ts` returns `"local_fixture"` when no `InteractiveAuthenticationBoundary` is configured. `server.ts` never configures one, so on a deploy with no `users` the route answers any caller as fixture. When `users` and `showcaseEnvironmentId` are set, the route already requires a member.
- **Test patterns.** `apps/api/src/gateways.integration.test.ts` pairs a device and reports against PostgreSQL. `apps/api/src/perceive.integration.test.ts` runs `channelWorkHandlers` with a stubbed `ChannelModel` and checks `app.mate_thought` and `app.channel_message`. `apps/api/src/app.test.ts` has the `apiWith` helper and the tests of `/api/observations`.
- **Hardware record.** `docs/devices/roomba-960-usb-open-interface.md` holds what was measured on 13 November 2026.

What is new:

- `fixtureMode` on `CreateApiOptions`, read from `ANIMATES_FIXTURE_MODE` in `server.ts`, with the 401, the config field and the start-up log line (Requirement 1). Task 1.
- `apps/api/src/real-path.integration.test.ts`, the end-to-end proof (Requirements 2 and 3), and unit tests for the switch in `apps/api/src/app.test.ts`. Tasks 1.5 and 2.2.
- `docs/devices/moulder-real-path-check.md`, written by the owner's run (Requirement 4). Task 3.4.

## The fixture switch

`CreateApiOptions` gains `fixtureMode?: boolean`, default off.

`authenticateRequest(request, boundary, operation)` today returns `"local_fixture"` when `boundary === undefined`. It gains a `fixtureMode` argument:

- `boundary === undefined` and `fixtureMode` true: `"local_fixture"` (as today).
- `boundary === undefined` and `fixtureMode` false: `undefined`, so the caller answers 401.

The `POST /api/observations` route has two paths. With `users` and `showcaseEnvironmentId`, it asks the member check (unchanged). Otherwise it calls `authenticateRequest`. Only the second path changes. A request that fails a configured boundary keeps today's generic 401. For the no-boundary, not-fixture case the route returns a 401 with the text "Typed observations need a signed-in member." so the cause is plain. The Mission Control service is not called in either case.

`server.ts` sets `fixtureMode` to `process.env.ANIMATES_FIXTURE_MODE === "1"`, passes it to `createApi`, and logs once: `FIXTURE MODE ON: typed observations are accepted without sign-in and are not from a real device.`

`GET /api/config` returns `{ auth, fixtureMode: true }` only when the mode is on. The key is left out when off, so the existing `/api/config` and `/health` tests pass unchanged.

The web app is not changed. It does not call `/api/observations`, and the field is there for a future banner and for anyone checking a deploy with `curl`.

## Proving the Real_Path

One integration test file, `apps/api/src/real-path.integration.test.ts`, skipped without `POSTGRES_TEST_DATABASE_URL` like the others. It uses the seeded World, a device whose model is a board with a Mate, and a stubbed `ChannelModel` like `perceive.integration.test.ts`. Its steps:

1. Create the device and Mate in the test World and pair a board with `ControllerService.pair` using a pairing code (as `gateways.integration.test.ts` does for its device).
2. `createApi({ controllers })` with no `missionControl` and no `fixtureMode`. Inject `POST /api/controller/observations` with the board's token. Expect 201, `disposition: "created"`.
3. Read `app.observation` (provider, World, device) and `app.pending_work` (one `observation` job, dedupe `observation:<id>`).
4. Post the same report again. Expect 200, `existing`, still one job.
5. Run `channelWorkHandlers(...).observation` for the job, then the queued `perceive` job. Expect the receiver list to be only the capturing Mate. With a stub Thought that speaks, expect one `app.channel_message` from that Mate with the Observation id cited. With a stub that stays silent, expect an `app.mate_thought` row and no line.
6. Restart: build a second `PgPendingWorkQueue` and runner over the same pool, claim the job that was never run, run it once. It is claimed once, and a second claim finds nothing.
7. Typed path: with `fixtureMode: true`, inject `POST /api/observations`. Expect `deterministic_fixture` and `countsAsGenuinePhysicalObservation: false`. With `fixtureMode` off, expect 401. A turn written for it has `input_kind` `manual`, and the World view timeline, read through `PgWorldService` as in `animates-world.test.ts`, shows `manual`, while the board's Observation shows no manual turn.
8. A board cannot report for another device or World: post with a second board's token and confirm the Observation lands on the second board's own provider, and that a body naming another provider or World is ignored by the parser or refused. The test asserts what the code does. If it accepts a foreign provider id, the group stops and asks.

The test needs no model call, no network and no hardware.

## The live Board_Check

The owner's run, after the group 1 and 2 code is deployed with `ANIMATES_FIXTURE_MODE` unset:

1. On Moulder's card, confirm the Pi is paired and "Check now" passes for its own capabilities.
2. Make the Roomba produce a real reading: bump the front bumper by hand, or lift a wheel, which the board reports. Note the time.
3. Read the Observation and the Mate's perception through the Animates MCP read tools or the World page.
4. Write `docs/devices/moulder-real-path-check.md` with what Requirement 4.2 lists, and what was not proved.

The old hardware probes and `artifacts/capability-manifest/` are not re-run. Their findings are all `attempted: false` because the work moved from a probe gate to a paired board. They belong to the frozen design.

## Decisions the epic did not settle

- **No new "start an Investigation" route.** The epic line asks for a route that starts an Investigation from a real Observation. The Channel design replaced Investigations, so the Observation_Job the ingest already queues is that start, and a second route would give two ways in. The story proves the existing path instead. If the owner wants a route anyway, it is a separate small story.
- **The in-memory path stays, behind the flag.** The frozen task 6.7 said to remove it. It still runs local development and the tests that make `LocalMissionControlService` with no database, and no deployed route can reach it without sign-in once the flag is off. Removing it is a larger change to those tests and is left for a story that wants it. The existing tests that post a typed Observation with no boundary pass `fixtureMode: true` (see Testing).
- **A typed Observation from a signed-in member is unchanged.** It is allowed, and always labelled manual. Whether to keep it on a public World is a product choice, not part of this story.
- **The unwired gateway routes stay.** `PUT /api/gateway/observations` and `/api/gateway/investigations/*` answer 401 because `server.ts` never passes their boundaries. They are not fixture data and are left alone.
- **Offline deterministic model.** Without `BEDROCK_MODEL_ID`, a member's typed Observation still runs the offline deterministic model, which is the existing behaviour. Its turn is labelled manual. Not changed here.

## Error handling

- Fixture mode off, no sign-in: 401, a plain message, nothing stored, no model call.
- A report with the same key and different contents keeps today's answer (`ControllerError invalid_input`, "That report was already sent with different contents.").
- A worker failure after the POST leaves the Observation and the job in PostgreSQL. The job retries by the worker's existing rules.

## Testing

- `apps/api/src/app.test.ts`: new tests for Requirement 1 (401 without the flag and with no boundary, 200 with the flag, `fixtureMode` in `/api/config` only when on, unchanged `/health`). The tests that post a typed Observation with no boundary pass `fixtureMode: true`. These are the only existing tests changed, and the pull request lists each with Requirement 1.1.
- `apps/api/src/real-path.integration.test.ts`: Requirements 2.2, 2.3 and 3.1 to 3.6 as described above.
- The tenant-isolation and transaction-runner tests pass unchanged.
- Python tests are not touched, because no agent code changes.
