# Requirements Document

Replaces no dead-reckoning requirements.

## Introduction

Dead Reckoning's claim is that Moulder's Body is real: a Raspberry Pi riding a Roomba 960 reports what it senses, the Mates react to it, and nothing a judge sees is made up. Most of that is built. The board pairs from the device card, reports Observations over HTTP, and the worker carries each one into the Channel. The Roomba's USB control is settled (`docs/devices/roomba-960-usb-open-interface.md`), and supervised bounded movement ran on the real Roomba on 16 November 2026.

Two things are left, the ones the epic [Devices and Bodies](../../../docs/epics/devices-and-bodies.md) names. First, the API can still answer with fixture data without saying so. With no sign-in boundary configured, `POST /api/observations` accepts a typed Observation from anyone, runs it through an in-memory flow with an offline deterministic model, and answers `authentication: "local_fixture"`. A deploy that forgets a setting would do this quietly. Second, nothing proves, from one test, that a real Observation sent over HTTP is stored in PostgreSQL, queued, and carried by the worker to a Mate's line in the Channel, and that a typed Observation is never counted as one.

This story makes fixture data an explicit, loud, local choice, and proves the real path from the HTTP request to the Channel against PostgreSQL. Then the owner runs it once on Moulder's own Body and keeps the record.

This story takes over two tasks of the frozen spec that moved here: tasks 1.8 and 6.7 of `.kiro/specs/dead-reckoning/tasks.md`. The requirements those tasks cite (2.1 to 2.4, 2.8, 12.1, 5.1 to 5.3, 10.5, 16.1 to 16.5, 18.1 to 18.4 and 18.19) are not replaced and stay in force. No row is added to the frozen spec's "Replaced requirements" table.

The story is in the epic [Devices and Bodies](../../../docs/epics/devices-and-bodies.md).

## Scope

This story includes:

- a fixture flag, `ANIMATES_FIXTURE_MODE`, and a `fixtureMode` option on the API, so fixture data is never a silent fallback;
- saying so in `/api/config`, in the server log, and in what a typed Observation returns;
- an integration test, against PostgreSQL, from the board's `POST /api/controller/observations` to a Mate's line in the Channel, and from a typed Observation to its "manual" label;
- one record of the live run on Moulder's real Body (owner), with its evidence.

This story excludes:

- a new route that "starts an Investigation": the Observation job the ingest already queues is the start (see Design, Decisions);
- the gateway routes `PUT /api/gateway/observations` and `/api/gateway/investigations/*`, which `server.ts` has never wired, and the bounded Investigation coordinator behind them;
- re-running the old probes in `packages/hardware-probes` or changing `artifacts/capability-manifest/`;
- any migration, new table, policy, grant or change to the web app's pages;
- changing how a signed-in member's typed Observation is made or labelled; and
- new Roomba abilities. Movement and return home belong to their own stories.

## Glossary

- **Fixture_Mode**: the API runs with `ANIMATES_FIXTURE_MODE=1`. It is for local runs and tests, and is never set on the deployed service.
- **Typed_Observation**: an Observation made by `POST /api/observations` from text a person typed. Its provider is the "Local fixture source" and its source identity is `manual.local-fixture`. `isManualObservation` in `apps/api/src/mission-control.ts` recognises it.
- **Real_Observation**: an Observation a paired board or Gateway reported for its own device, through `POST /api/controller/observations` or the Gateway's device route, stored by `ObservationIngestService`.
- **Observation_Job**: the `observation` row in `app.pending_work` that the ingest queues in the same transaction as the Observation.
- **Real_Path**: board, HTTP, PostgreSQL (Observation and Observation_Job), the worker's `observation` handler, and a Mate's line in `app.channel_message`.
- **Board_Check**: the owner's live run of the Real_Path on Moulder's Pi and Roomba.

## Requirements

### Requirement 1: Fixture data is a choice, never a fallback

**User Story:** As a maker, I want the service to say so whenever it serves fixture data, so that nothing I show anyone is fake without my knowing.

#### Acceptance Criteria

1. THE API SHALL accept a Typed_Observation with no sign-in only WHEN Fixture_Mode is on.
2. WHEN Fixture_Mode is off and the request carries no member sign-in or interactive authentication that passes, THE `POST /api/observations` route SHALL answer 401 with a message that says typed observations need a signed-in member, and SHALL NOT call the Mission Control service.
3. WHEN Fixture_Mode is off and a signed-in member of the World posts a Typed_Observation, THE API SHALL behave as it does today.
4. THE API SHALL read Fixture_Mode only from `ANIMATES_FIXTURE_MODE` being exactly `1`, and SHALL treat any other value or no value as off.
5. WHEN Fixture_Mode is on, THE `GET /api/config` response SHALL include `fixtureMode: true`. WHEN it is off, THE response SHALL NOT include the field.
6. WHEN Fixture_Mode is on, THE server SHALL write one line to its log at start that says fixture mode is on and that its data is not from a real device.
7. THE `/health` response SHALL NOT change.

### Requirement 2: A typed Observation never counts as real

**User Story:** As a judge or maker, I want typed input to be labelled as typed everywhere it appears, so that fixture data is never passed off as a real sighting.

#### Acceptance Criteria

1. THE response to `POST /api/observations` SHALL keep `inputKind: "deterministic_fixture"`, `inputLabel: "DETERMINISTIC FAKE INPUT"` and `countsAsGenuinePhysicalObservation: false` for a Typed_Observation, in Fixture_Mode and out of it.
2. WHEN a Typed_Observation is stored as a character turn, THE World view's timeline SHALL give that turn `inputKind: "manual"`, and SHALL give a turn made from a Real_Observation `inputKind: "genuine_physical"`.
3. THE Real_Path SHALL NOT produce a character turn or Channel message whose source is the "Local fixture source" provider.

### Requirement 3: A real Observation reaches the Channel over HTTP

**User Story:** As Moulder's owner, I want proof that what the Roomba's board reports is stored and answered by the Mates, so that the demo rests on a real path and not on a fake.

#### Acceptance Criteria

1. WHEN a paired board posts an Observation to `POST /api/controller/observations` with its device token, THE API SHALL store it in `app.observation` for that board's device and World, answer 201 with `disposition: "created"`, and queue one Observation_Job for it, in the same transaction.
2. WHEN the same report is posted again with the same key, THE API SHALL answer 200 with `disposition: "existing"` and SHALL NOT queue a second Observation_Job.
3. WHEN the worker runs that Observation_Job and the Observation's trigger fires, THE Channel work SHALL deliver it to the Mate whose Body captured it, and to no other Mate, as a perception. WHEN that Mate's Thought chooses to speak, THE Mate's line SHALL be stored in `app.channel_message` with the Observation cited. A Mate that chooses to stay silent leaves no line, and that is not a failure.
4. THE Observation SHALL keep the provider, World and device it was reported for. A board SHALL NOT be able to report an Observation for another device or another World.
5. WHEN the API restarts between the POST and the worker's run, THE Observation_Job SHALL still be in PostgreSQL and SHALL run once afterwards.
6. THE Real_Path SHALL run with no browser session and with no in-memory Mission Control state.

### Requirement 4: The real run is recorded

**User Story:** As the owner, I want one dated record of the real path running on Moulder's Body, so that "genuine" rests on evidence I can show.

#### Acceptance Criteria

1. THE Board_Check SHALL be run with the deployed service, Fixture_Mode off, Moulder's own Pi paired from his device card, and the Roomba 960 on USB.
2. THE record SHALL say, for one Observation that Moulder's board reported: the time the board sent it, the Observation's id, that an Observation_Job ran for it, which Mate perceived it, whether that Mate spoke and the Channel message id if it did, and that the World page showed it without a typed Observation anywhere in the chain.
3. THE record SHALL say what was not proved, such as a Roomba ability not tried, and SHALL NOT claim a capability the run did not exercise.
4. THE record SHALL be stored at `docs/devices/moulder-real-path-check.md`, with no token, private address or household detail in it.
