# Implementation Plan: Home Gateway

## Overview

Tasks 1 to 5 can be built and tested without the camera. Task 6 needs a migration and a deploy. Task 7 needs the owner, their computer and the camera.

## Tasks

- [x] 1. Gateways in the database
  - [x] 1.1 Add a migration with:
    - The `gateway` and `gateway_pairing` tables, and `installed_device.gateway_id`.
    - The one-way-in trigger.
    - Row-level security and the owner functions to add, rename, reconnect and remove.
    - `app.pair_gateway` and `app.resolve_gateway_device`.
    - `app.current_controller_provider()` redefined to cover a Gateway's named device.
    - `app.device_id` in `validate_runtime_context`.
    - `catalog.connection_protocol`, with the `rtsp-onvif` row.
    - The registry check on gateway ways to connect, in a trigger and in the proposal path.
    - The camera model's Wi-Fi way to connect: `reachedBy`, `protocol`, its feature map and its defaults. No other registry change.
    - _Requirements: 1.1, 1.2, 1.4, 1.7, 2.3, 2.4, 2.6, 3.4, 9.1-9.4_
  - [x] 1.2 Repository methods for Gateways and device assignment.
    - _Requirements: 1.3, 3.1, 3.5_
  - [x] 1.3 Database tests:
    - Scope: an assigned device is allowed. An unassigned device, another World, and a device after reassignment or removal are refused.
    - One way in.
    - Removal.
    - Existing controller tests unchanged.
    - The recognition rules a board receives are the same before and after the migration.
    - The registry check refuses each bad way to connect, and accepts the camera's.
    - _Requirements: 1.4, 1.7, 2.4, 2.6, 3.4, 9.4_

- [x] 2. Gateway API
  - [x] 2.1 The owner routes to add, reconnect and remove a Gateway, and `gatewayId` in device setup.
    - _Requirements: 2.1, 2.6, 3.1_
  - [x] 2.2 The gateway routes:
    - `/gateway` and `/api/gateway/gateway.py`.
    - `pair`, recording the protocols the Gateway speaks.
    - `devices`, merging each device's protocol definition with its model's defaults and feature map.
    - The per-device `checks`, `observations` and `stills`, run through the existing controller handlers in the Gateway's device scope.
    - _Requirements: 2.2, 2.3, 3.5, 5.1, 5.4, 9.6, 9.7_
  - [x] 2.3 API tests, including that the device list carries no login fields and merges defaults.
    - _Requirements: 3.5, 4.3, 9.3_

- [x] 3. Mission Control
  - [x] 3.1 The Gateways_Panel: list, add with the line, reconnect, remove, and online status.
    - _Requirements: 1.3, 2.1, 2.6_
  - [x] 3.2 "Reached through" in device setup, and "Add a gateway first" when the World has none.
    - _Requirements: 3.1, 3.2_
  - [x] 3.3 The card for a device behind a Gateway: "Reached through <name>", last reachable, the login command, no board Connect, and "needs updating" with the update command.
    - _Requirements: 3.3, 5.4, 9.8_
  - [x] 3.4 "Through a gateway at home" in "Add a device model": pick a protocol, map its features to capabilities of the matching kind, and set defaults.
    - _Requirements: 9.5_
  - [x] 3.5 Tests.
    - _Requirements: 1.3, 3.2, 3.3, 9.5, 9.8_

- [x] 4. Gateway program and installer
  - [x] 4.1 `packages/gateway/animates_gateway.py`:
    - `pair`, `run`, `login` (asking the declared fields), `settings`, `status` and `update`.
    - `~/.animates-gateway/` with mode `0600` files, `SECRETS` and `redact()`.
    - The device list loop, login cleanup, and the outbox.
    - The driver contract, the feature-to-capability mapping before sending, and the unknown-protocol check.
    - _Requirements: 2.3, 2.5, 4.1-4.5, 5.4, 8.1, 8.2, 9.6, 9.7, 9.9_
  - [x] 4.2 `gateway-install.sh`: pair, log in from `/dev/tty`, then a LaunchAgent on macOS or a systemd unit on Linux.
    - _Requirements: 2.2, 2.5_
  - [x] 4.3 The `rtsp-onvif` driver, dealing only in its own feature names:
    - Stills, and the frame and motion checks, with no movement code.
    - The motion listener and `Episodes`.
    - Routine_Stills.
    - The ffmpeg-missing check.
    - _Requirements: 2.7, 4.6, 5.1, 5.2, 6.1-6.6, 7.1-7.4, 8.3_
  - [x] 4.4 `test_animates_gateway.py` and `npm run test:gateway`, including the mapped capability names and declared-field login.
    - _Requirements: 4.1, 4.3, 4.5, 6.2, 6.3, 7.3, 9.6_

- [x] 5. Checkpoint: build, lint and test
  - Run `npm run build`, `npm run lint`, `npm test` with the database tests, and `npm run test:gateway`.

- [x] 6. The owner migrates and deploys.

- [x] 7. Live check with the owner's camera
  - Add a Gateway on the owner's computer, and assign the camera to it.
  - Enter its login, then press "Looks right".
  - Confirm the motion topic names the camera really sends, and adjust the parsing if they differ.
  - Walk in front of the camera, then confirm:
    - One motion Observation with a picture.
    - The camera's Mate wakes and reacts.
    - A Routine_Still after the interval.
    - No password in the log, the card or any request.
  - _Requirements: 1-8_

- [x] 8. Put the install line away once the Gateway connects (added by GoodVibes)
  - The Gateways_Panel stops showing the line when its Gateway is online. Built in 253afcd.
  - _Requirements: 2.8_

- [x] 9. Adopt a changed login without a restart (added by GoodVibes)
  - A running Gateway uses a replaced Device_Login within seconds. Built in 88e9c65 as Gateway 0.1.7.
  - _Requirements: 4.4_

- [x] 10. Say when a newer gateway program is available (added by the owner's request, 20 November 2026)
  - `apps/api/src/gateway-version.ts` reads the served program's VERSION once and compares versions number by number. The World view's gateway link carries the version the Gateway last reported with its checks and `updateAvailable`; the Device_Card shows the update command when it is true.
  - `src/gateway-program-version.test.ts` fails when `packages/gateway/animates_gateway.py` changes without a new VERSION, using `packages/gateway/program-version.txt` (the VERSION and a hash of the rest). Gateway 0.2.2.
  - _Requirements: 9.10, 9.11_
