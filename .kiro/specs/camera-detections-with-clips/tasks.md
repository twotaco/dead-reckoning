# Implementation Plan: Camera Detections with Clips

## Overview

Tasks 1 to 2 build the whole story and need no camera, no deploy and no live account. Task 3 is for the owner, needs the cottage camera, and is the last group. Each group ends with `npm run build`, `npm run lint`, `npm test` (with `POSTGRES_TEST_DATABASE_URL` forwarded on the command line so database tests run), and `npm run test:gateway`; the report names the count of tests that ran, with none skipped. If a check fails, stop and fix before continuing.

Rules for every group:

- **Prerequisite: confirm the base.** Run `git log origin/main --oneline -5` and confirm the latest commit is merged. If work you depend on is in an open branch, stop and ask.
- **Migration number.** Before adding the migration, confirm `1762100000087` is the next free number on `origin/main` and in every open story branch. Never edit an existing migration. Update `packages/postgres/MIGRATIONS.md` in the same commit.
- **Existing tests.** Do not modify or delete an existing test to make a build pass. If any existing test fails, stop and ask. List every changed test, helper, export and script in the pull request.
- **RLS.** Never weaken or replace an existing row-level security policy. New tables and operations get their own policies.
- **Program version.** Increment `GATEWAY_PROGRAM_VERSION` in `packages/gateway/animates_gateway.py` and `packages/gateway/program-version.txt` any time the Gateway program changes. A test already enforces this.
- **Pull before commit.** Run `git fetch origin && git merge origin/main` before the final commit in each group.

## Tasks

- [ ] 1. Database, API, and Gateway
  - [ ] 1.1 Read the current `rtsp-onvif` row in `catalog.connection_protocol` from the latest migration that touches it. Write down its current `version`, `settings` keys, and the form of the Down Migration section in that migration. Confirm `1762100000087` is the next free migration number.
    - _Design: Architecture / Database_
  - [ ] 1.2 Add `packages/postgres/migrations/1762100000087_camera_detections_with_clips.sql`:
    - `UPDATE catalog.connection_protocol SET version = 2, settings = settings || '{"clipSeconds":{"unit":"seconds","min":10,"max":300,"default":10},"maxClipMegabytes":{"unit":"megabytes","min":1,"max":100,"default":50}}'::jsonb WHERE slug = 'rtsp-onvif'`
    - `CREATE FUNCTION app.link_clip_to_observation(p_token_hash bytea, p_device_id uuid, p_obs_id uuid, p_media_id uuid) RETURNS void` as described in the design
    - An `observation_update_clip` UPDATE policy on `app.observation` for `environment_gateway` with `media_upload` operation, limiting updates to appending a clip mediaId (the function enforces this; the policy allows the principal)
    - `REVOKE ALL ON FUNCTION app.link_clip_to_observation FROM PUBLIC; GRANT EXECUTE ON FUNCTION app.link_clip_to_observation TO dead_reckoning_runtime`
    - A `-- Down Migration` section that undoes each change: drops the function, drops the policy, and restores the `rtsp-onvif` row to version 1 without the two new settings
    - _Requirements: 2.1, 2.3, 2.4, 3.3, 7.1, 7.2_
  - [ ] 1.3 Update `packages/postgres/MIGRATIONS.md` with one entry for migration 087. Update `packages/postgres/src/migrations.test.ts` where it asserts the migration list or table count; list every change in the pull request.
  - [ ] 1.4 Add `clipKey(environmentId: string, mediaIds: readonly string[]): Promise<string | null>` to `PgChannelRepository` in `packages/postgres/src/channel-repository.ts`, returning the first available clip's `mediaId` for the given array (by `media_kind = 'clip'` and `status = 'available'`). Add its interface to `ChannelRepository`.
    - _Design: Components / channel-repository.ts_
  - [ ] 1.5 Write database integration tests in `packages/postgres/src/camera-detections.integration.test.ts`:
    - `app.link_clip_to_observation` links a clip to an observation for an assigned device; refuses a clip in another World; refuses a `still`-kind item; refuses a non-`available` clip; refuses an observation from a different device; refuses a bad token.
    - The `observation_update_clip` policy denies a principal that is not an `environment_gateway` with `media_upload` operation.
    - The migration applies on a fresh database; the Down section is verified in a rolled-back transaction and restores the previous state.
    - Existing tenant-isolation, transaction-runner, and gateway-scope tests pass unchanged.
    - _Requirements: 2.3, 2.4, Property 1_
  - [ ] 1.6 Add `addClip(token, deviceId, mp4)` and `linkClip(token, deviceId, observationId, clipId)` to `GatewayService` in `apps/api/src/gateways.ts`:
    - `addClip`: authenticates the gateway, uploads the mp4 bytes to S3 at `org/{org}/env/{env}/clips/{mediaId}.mp4`, registers the clip in `app.media_object` via `registerClip` (new repository method), returns `mediaId`.
    - `linkClip`: authenticates the gateway, calls `app.link_clip_to_observation(tokenHash, deviceId, observationId, clipId)`.
    - Add `registerClip` to `ControllerRepository` mirroring `registerStill` but for `media_kind = 'clip'` and `mime_type = 'video/mp4'`.
    - _Design: Components / gateways.ts; Requirements: 3.1, 3.5_
  - [ ] 1.7 Add routes to `apps/api/src/app.ts`:
    - `POST /api/gateway/devices/:deviceId/clips` (content-type `video/mp4`, body limit `MAX_CLIP_BYTES = 100 * 1024 * 1024`) → `gateways.addClip`
    - `POST /api/gateway/devices/:deviceId/observations/:observationId/clips?clipId=:clipId` → `gateways.linkClip`
    - `GET /api/worlds/:environmentId/clips/:clipId` → returns `{ url, expiresInSeconds: 300 }` via a 300-second pre-signed S3 `GetObject` URL; 404 when the clip is not found in that environment; 403 when the caller is not an environment member.
    - `GET /api/world/clips/:clipId` (agent-authenticated, same logic) for the agent MCP path.
    - _Design: API section; Requirements: 3.1, 4.1, 4.2, 6.2_
  - [ ] 1.8 Write API tests in `apps/api/src/camera-detections.test.ts` and `apps/api/src/camera-detections.integration.test.ts`:
    - Clip upload: a valid gateway token and assigned device returns `mediaId`; a bad token is refused; a body over 100 MiB is refused with 413; the S3 key follows `org/.../clips/...mp4`; the registered row has `media_kind = 'clip'` and `status = 'available'`.
    - Link-clip: succeeds for a valid observation and clip in the same World; refused for a clip in a different World; refused for an observation belonging to a different device.
    - Clip play route: a member receives a signed URL; a non-member receives 403; a non-existent clip receives 404.
    - `channelEntry()` returns `clipUrl: null` when no clip is in `mediaIds`; returns the URL path when one is.
    - _Requirements: 2.3, 3.1–3.5, 4.1, 4.2, 4.7, Property 2_
  - [ ] 1.9 Add `ClipRecorder` class to `packages/gateway/animates_gateway.py`:
    - Constructor: takes `device_id`, `clip_seconds`, `max_clip_megabytes`, `address`, `username`, `password`, `stream_port`, `stream_path`, `server`, `token`, `report` callback (for outbox), `is_steering` callable (returns bool).
    - `detection(obs_id)`: if `is_steering()`, do nothing; if no open recording, start ffmpeg and set `_end_at = now + clip_seconds`, save obs_id; if open, extend `_end_at = min(now + clip_seconds, _start_at + 5 * clip_seconds)`.
    - Watchdog thread: checks every second, stops ffmpeg when `now >= _end_at`, calls `_finish()`.
    - `_finish()`: truncate temp file to `max_clip_megabytes * 1_048_576` if oversized; call `upload_clip_for_device()`; call `link_clip_to_observation()`; delete temp file.
    - `stop()`: sends SIGTERM to any running ffmpeg; deletes temp file.
    - `upload_clip_for_device(server, token, device_id, mp4_path)`: POST `/api/gateway/devices/{device_id}/clips` with `video/mp4` body; returns `mediaId`.
    - `link_clip_to_observation(server, token, device_id, obs_id, media_id)`: POST `/api/gateway/devices/{device_id}/observations/{obs_id}/clips?clipId={media_id}`; returns nothing.
    - Bump `GATEWAY_PROGRAM_VERSION`.
    - _Design: Architecture / Gateway; Requirements: 1.1–1.7, 2.1, 2.5, 7.3, 8.1–8.4_
  - [ ] 1.10 Wire `ClipRecorder` into `RtspOnvifDriver`: construct it in `__init__` from the device's protocol settings; in `_on_detection_start`, after sending the observation, call `self._clip_recorder.detection(obs_id)` where `obs_id` is returned from the observation send; in `stop()`, call `self._clip_recorder.stop()`.
    - _Requirements: 1.1, 2.1, 2.2_
  - [ ] 1.11 Write gateway unit tests in `packages/gateway/test_animates_gateway.py` (or `test_camera_detections.py`):
    - `ClipRecorder.detection()`: starts ffmpeg on first call; extends `_end_at` on second call within `clip_seconds`; does not exceed 5 × `clip_seconds`; does nothing when pan-tilt hold is active.
    - `upload_clip_for_device()`: sends `Content-Type: video/mp4` POST to the right path; returns `mediaId` from the response.
    - `link_clip_to_observation()`: sends POST with the right query param.
    - Settings command accepts and rejects `clipSeconds` and `maxClipMegabytes` values.
    - _Requirements: 1.1–1.7, 2.1, 7.3, Property 3_
  - [ ] 1.12 Run the checks. Report: `npm run build`, `npm run lint`, `npm test POSTGRES_TEST_DATABASE_URL=...`, `npm run test:gateway`. Name the test files that prove tasks 1.5, 1.8, and 1.11. Say whether the database tests ran (not skipped). Name which migration tests changed and why.
  - Proved by: `packages/postgres/src/camera-detections.integration.test.ts`, `apps/api/src/camera-detections.test.ts`, `apps/api/src/camera-detections.integration.test.ts`, `packages/gateway/test_animates_gateway.py` (or `test_camera_detections.py`).

- [ ] 2. Mission Control and Channel view
  - [ ] 2.1 Extend `ChannelEntry` in `apps/api/src/animates-world.ts` with `clipUrl: string | null`. Extend `channelEntry()` to call `clipKey()` on the message's `mediaIds` and populate `clipUrl` with the clips route path (`/api/worlds/{environmentId}/clips/{mediaId}`) when a clip is found; `null` otherwise.
    - _Design: Channel view; Requirements: 4.4, 5.1, 5.2_
  - [ ] 2.2 Extend the device-page observation view in the same file (or the endpoint that returns the device page's observations) with `clipUrl: string | null`, using the same `clipKey()` lookup.
    - _Design: Channel view; Requirements: 4.3_
  - [ ] 2.3 Extend `read_events_since` in `apps/api/src/mcp/read-tools.ts`: when an Observation event's `mediaIds` includes a clip and the connection has `see_pictures`, add its signed URL to the event under a `clips` key alongside any still URL.
    - _Requirements: 6.1, 6.2, 6.3_
  - [ ] 2.4 Add `ClipPlayer.tsx` to `apps/mission-control/src/`:
    - Props: `link: () => Promise<{ url: string }>`, `label?: string`.
    - Shows a "Play clip" button (or thumbnail overlay) until `link()` is called; calls `link()` on click; sets `src` on the `<video>` element.
    - Respects `prefers-reduced-motion`; never autoplays.
    - Styled as a full-width block below the still, within the existing card width.
    - _Requirements: 4.5, 4.6_
  - [ ] 2.5 Render `ClipPlayer` in `ChannelTab.tsx` and `Platform.tsx` (and any shared `ChannelLine` component): when `entry.clipUrl !== null`, render `<ClipPlayer link={() => apiRequest(entry.clipUrl)} />` below the picture or in the picture's position.
    - _Requirements: 4.4, 5.2_
  - [ ] 2.6 Render `ClipPlayer` in `DevicePage.tsx`: in the observation card/list, when `observation.clipUrl !== null`, render `<ClipPlayer .../>` below the still.
    - _Requirements: 4.3_
  - [ ] 2.7 Write Mission Control tests:
    - `ClipPlayer` renders a "Play clip" control before the URL is fetched; renders a `<video>` after.
    - A `ChannelEntry` with `clipUrl` renders a clip player; one without does not.
    - A device observation with `clipUrl` renders a clip player.
    - Existing Platform, channel, and device-page tests pass unchanged.
    - _Requirements: 4.3, 4.4, 4.5, 4.6_
  - [ ] 2.8 Run the checks. Report: `npm run build`, `npm run lint`, `npm test POSTGRES_TEST_DATABASE_URL=...`. Confirm all tests pass. Name the test files that prove tasks 2.4–2.6.
  - Proved by: `apps/mission-control/src/clip-player.test.tsx` (or inline test), `apps/mission-control/src/Platform.test.tsx` (updated), and the existing channel and device tests passing.

- [ ] 3. Live check (owner, needs the cottage camera) — **needs owner**
  - [ ] 3.1 Deploy to production. Confirm `story/camera-detections-with-clips` is merged and deployed.
  - [ ] 3.2 Update the Gateway program on the cottage Mac: run the Gateway's `update` command and confirm it reports the new version.
  - [ ] 3.3 On the deck camera (Deep Focus, Tapo C520WS), confirm:
    - A nightly visitor (or a hand in front of the camera) triggers a detection.
    - A clip appears on the device page below the still.
    - The clip plays through the Clip_Player.
    - The Daily Episode assembled the next morning includes the clip.
  - [ ] 3.4 Confirm a Mate can share the clip in the Channel: open the Channel, find the detection Observation, and ask Deep Focus to share the clip; confirm it plays inline.
  - [ ] 3.5 Confirm no credentials appear in the Gateway log or in any request the Gateway sent.
  - _Requirements: 1.1–1.7, 2.1, 3.1–3.5, 4.3–4.6, 5.1–5.4_
  - Proved by: live observation, the owner's confirmation in this chat.
