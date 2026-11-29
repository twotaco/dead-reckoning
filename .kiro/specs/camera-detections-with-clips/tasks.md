# Implementation Plan: Camera Detections with Clips

## Overview

Tasks 1 to 2 build the whole story and need no camera, no deploy and no live account. Task 3 is for the owner, needs the cottage camera, and is the last group. Each group ends with `npm run build`, `npm run lint`, `npm test` (with `POSTGRES_TEST_DATABASE_URL` forwarded on the command line so database tests run), and `npm run test:gateway`; the report names the count of tests that ran, with none skipped. If a check fails, stop and fix before continuing.

Rules for every group:

- **Prerequisite: confirm the base.** Run `git log origin/main --oneline -5` and confirm the latest commit is merged. If work you depend on is in an open branch, stop and ask.
- **Migration number.** Before adding the migration, confirm `1762100000088` is the next free number on `origin/main` and in every open story branch. Never edit an existing migration. Update `packages/postgres/MIGRATIONS.md` in the same commit.
- **Existing tests.** Do not modify or delete an existing test to make a build pass. If any existing test fails, stop and ask. List every changed test, helper, export and script in the pull request.
- **RLS.** Never weaken or replace an existing row-level security policy. New tables and operations get their own policies.
- **Program version.** Increment `GATEWAY_PROGRAM_VERSION` in `packages/gateway/animates_gateway.py` and `packages/gateway/program-version.txt` any time the Gateway program changes. A test already enforces this.
- **Pull before commit.** Run `git fetch origin && git merge origin/main` before the final commit in each group.

## Tasks

- [x] 1. Database, API, and Gateway
  - [x] 1.1 Read the current `rtsp-onvif` row in `catalog.connection_protocol` from the latest migration that touches it. Write down its current `version`, `settings` keys, and the form of the Down Migration section in that migration. Confirm `1762100000088` is the next free migration number.
    - _Design: Architecture / Database_
  - [x] 1.2 Add `packages/postgres/migrations/1762100000088_camera_detections_with_clips.sql`:
    - `UPDATE catalog.connection_protocol SET version = 2, settings = settings || '{"clipStreamPath":{"unit":"path","default":"stream2"},"clipSeconds":{"unit":"seconds","min":10,"max":300,"default":10},"maxClipMegabytes":{"unit":"megabytes","min":1,"max":100,"default":10},"clipMegabytesPerDay":{"unit":"megabytes","min":0,"max":2000,"default":200}}'::jsonb WHERE slug = 'rtsp-onvif'`
    - `ALTER TABLE app.media_object ADD COLUMN observation_id uuid REFERENCES app.observation(id) ON DELETE SET NULL`
    - Create an index `media_object_observation_idx ON app.media_object (observation_id) WHERE observation_id IS NOT NULL`
    - `REVOKE` / `GRANT` are not needed: the existing INSERT grant and RLS policy on `app.media_object` already cover the gateway; application code verifies the `observation_id` belongs to the same device.
    - A `-- Down Migration` section that undoes each change: drops the index, drops the column, and restores the `rtsp-onvif` row to its previous version and settings.
    - _Requirements: 2.1, 2.3, 2.4, 3.3, 7.1–7.4_
  - [x] 1.3 Update `packages/postgres/MIGRATIONS.md` with one entry for migration 088. Update `packages/postgres/src/migrations.test.ts` where it asserts the migration list or table count; list every change in the pull request.
  - [x] 1.4 Add `clipKey(environmentId: string, mediaIds: readonly string[]): Promise<string | null>` and `clipKeyForObservation(environmentId: string, observationId: string): Promise<string | null>` to `PgChannelRepository` in `packages/postgres/src/channel-repository.ts`. `clipKey` returns the first available clip's `mediaId` for the given array (by `media_kind = 'clip'` and `status = 'available'`). `clipKeyForObservation` returns the first available clip's `mediaId` for the given observation by querying `media_object WHERE observation_id = $observationId AND media_kind = 'clip' AND status = 'available' LIMIT 1`. Add both to the `ChannelRepository` interface.
    - _Design: Components / channel-repository.ts_
  - [x] 1.5 Write database integration tests in `packages/postgres/src/camera-detections.integration.test.ts`:
    - Insert a clip with `observation_id` pointing to an observation in the same World: succeeds.
    - Verify `clipKeyForObservation()` returns the clip's key; returns null when no clip is linked.
    - Verify that `observation_id` from a different World/environment cannot be queried by `clipKeyForObservation()` (tenant isolation).
    - The migration applies on a fresh database; the Down section is verified in a rolled-back transaction and restores the previous state.
    - Existing tenant-isolation, transaction-runner, and gateway-scope tests pass unchanged.
    - _Requirements: 2.3, 2.4, Property 1_
  - [x] 1.6 Add `addClip(token, deviceId, observationId, mp4)` to `GatewayService` in `apps/api/src/gateways.ts`:
    - Authenticates the gateway, verifies the device is assigned; if `observationId` is provided, queries `app.observation WHERE id = observationId AND provider_id = deviceId` to confirm ownership; uploads the mp4 bytes to S3 at `org/{org}/env/{env}/clips/{mediaId}.mp4`; registers the clip in `app.media_object` via `registerClip` (new repository method); returns `mediaId`.
    - Add `registerClip` to `ControllerRepository` mirroring `registerStill` but for `media_kind = 'clip'`, `mime_type = 'video/mp4'`, and including `observation_id` as an optional parameter.
    - _Design: Components / gateways.ts; Requirements: 3.1, 3.5_
  - [x] 1.7 Add routes to `apps/api/src/app.ts`:
    - `POST /api/gateway/devices/:deviceId/clips` (content-type `video/mp4`, body limit `MAX_CLIP_BYTES = 100 * 1024 * 1024`, optional query param `observationId`) → `gateways.addClip`
    - `GET /api/worlds/:environmentId/clips/:clipId` → returns `{ url, expiresInSeconds: 300 }` via a 300-second pre-signed S3 `GetObject` URL; 404 when the clip is not found in that environment; 404 ("World not found") when the caller is not an environment member, as on every member route.
    - `GET /api/world/clips/:clipId` (agent-authenticated, same logic) for the agent MCP path.
    - _Design: API section; Requirements: 3.1, 4.1, 4.2, 6.2_
  - [x] 1.8 Write API tests in `apps/api/src/camera-detections.test.ts` and `apps/api/src/camera-detections.integration.test.ts`:
    - Clip upload: a valid gateway token and assigned device returns `mediaId`; a bad token is refused; a body over 100 MiB is refused with 413; the S3 key follows `org/.../clips/...mp4`; the registered row has `media_kind = 'clip'` and `status = 'available'`.
    - Clip upload with valid `observationId`: the `media_object` row has `observation_id` set; refused when observation belongs to a different device; refused when observation is in a different environment.
    - Clip play route: a member receives a signed URL; a non-member receives 404 ("World not found", as on every member route); a non-existent clip receives 404.
    - `channelEntry()` returns `clipUrl: null` when no clip is in `mediaIds`; returns the URL path when one is.
    - _Requirements: 2.3, 3.1–3.5, 4.1, 4.2, 4.7, Property 2_
  - [x] 1.9 Add `ClipRecorder` class to `packages/gateway/animates_gateway.py`:
    - Constructor: takes `device_id`, `clip_stream_path`, `clip_seconds`, `max_clip_megabytes`, `clip_megabytes_per_day`, `address`, `username`, `password`, `stream_port`, `server`, `token`, `report` callback (for outbox), `is_steering` callable (returns bool).
    - `detection(obs_id)`: if `is_steering()`, do nothing; if daily budget exhausted, do nothing (log once per day); if no open recording, start ffmpeg using `clip_stream_path` and set `_end_at = now + clip_seconds`, save obs_id; if open, extend `_end_at = min(now + clip_seconds, _start_at + 5 * clip_seconds)`.
    - Watchdog thread: checks every second, stops ffmpeg when `now >= _end_at`, calls `_finish()`.
    - `_finish()`: truncate temp file to `max_clip_megabytes * 1_048_576` if oversized; set `captured_at` to ffmpeg launch time; call `upload_clip_for_device()` with `obs_id`; on success, add byte count to daily counter; on failure, retry via outbox for up to 6 hours then delete and log; delete temp file on success.
    - `stop()`: sends SIGTERM to any running ffmpeg; deletes temp file.
    - `upload_clip_for_device(server, token, device_id, obs_id, mp4_path)`: POST `/api/gateway/devices/{device_id}/clips?observationId={obs_id}` with `video/mp4` body; returns `mediaId`.
    - Bump `GATEWAY_PROGRAM_VERSION`.
    - _Design: Architecture / Gateway; Requirements: 1.1–1.9, 2.1, 2.5, 7.3, 8.1–8.4_
  - [x] 1.10 Wire `ClipRecorder` into `RtspOnvifDriver`: construct it in `__init__` from the device's protocol settings (`clip_stream_path`, `clip_seconds`, `max_clip_megabytes`, `clip_megabytes_per_day`); in `_on_detection_start`, after sending the observation, call `self._clip_recorder.detection(obs_id)` where `obs_id` is returned from the observation send; in `stop()`, call `self._clip_recorder.stop()`.
    - _Requirements: 1.1, 2.1, 2.2_
  - [x] 1.11 Write gateway unit tests in `packages/gateway/test_animates_gateway.py` (or `test_camera_detections.py`):
    - `ClipRecorder.detection()`: starts ffmpeg on first call using `clip_stream_path`; extends `_end_at` on second call within `clip_seconds`; does not exceed 5 × `clip_seconds`; does nothing when pan-tilt hold is active; does nothing when daily budget is exhausted (logs once per day).
    - `upload_clip_for_device()`: sends `Content-Type: video/mp4` POST to the right path with `?observationId=` query param; returns `mediaId` from the response.
    - Settings command accepts and rejects `clipStreamPath`, `clipSeconds`, `maxClipMegabytes`, and `clipMegabytesPerDay` values.
    - _Requirements: 1.1–1.9, 2.1, 7.3, Property 3_
  - [x] 1.12 Run the checks. Report: `npm run build`, `npm run lint`, `npm test POSTGRES_TEST_DATABASE_URL=...`, `npm run test:gateway`. Name the test files that prove tasks 1.5, 1.8, and 1.11. Say whether the database tests ran (not skipped). Name which migration tests changed and why.
  - Proved by: `packages/postgres/src/camera-detections.integration.test.ts`, `apps/api/src/camera-detections.test.ts`, `apps/api/src/camera-detections.integration.test.ts`, `packages/gateway/test_animates_gateway.py` (or `test_camera_detections.py`).

- [x] 2. Mission Control and Channel view
  - [x] 2.1 Extend `ChannelEntry` in `apps/api/src/animates-world.ts` with `clipUrl: string | null`. Extend `channelEntry()` to call `clipKey()` on the message's `mediaIds` and populate `clipUrl` with the clips route path (`/api/worlds/{environmentId}/clips/{mediaId}`) when a clip is found; `null` otherwise.
    - _Design: Channel view; Requirements: 4.4, 5.1, 5.2_
  - [x] 2.2 Extend the device-page observation view in the same file (or the endpoint that returns the device page's observations) with `clipUrl: string | null`, using `clipKeyForObservation()` to look up the clip via `media_object.observation_id`.
    - _Design: Channel view; Requirements: 4.3_
  - [x] 2.3 Extend `read_events_since` in `apps/api/src/mcp/read-tools.ts`: when an Observation event's `mediaIds` includes a clip (found via `clipKeyForObservation()`) and the connection has `see_pictures`, add its signed URL to the event under a `clips` key alongside any still URL.
    - _Requirements: 6.1, 6.2, 6.3_
  - [x] 2.4 Add `ClipPlayer.tsx` to `apps/mission-control/src/`:
    - Props: `link: () => Promise<{ url: string }>`, `label?: string`.
    - Shows a "Play clip" button (or thumbnail overlay) until `link()` is called; calls `link()` on click; sets `src` on the `<video>` element.
    - Respects `prefers-reduced-motion`; never autoplays.
    - Styled as a full-width block below the still, within the existing card width.
    - _Requirements: 4.5, 4.6_
  - [x] 2.5 Render `ClipPlayer` in `ChannelTab.tsx` and `Platform.tsx` (and any shared `ChannelLine` component): when `entry.clipUrl !== null`, render `<ClipPlayer link={() => apiRequest(entry.clipUrl)} />` below the picture or in the picture's position.
    - _Requirements: 4.4, 5.2_
  - [x] 2.6 Render `ClipPlayer` in `DevicePage.tsx`: in the observation card/list, when `observation.clipUrl !== null`, render `<ClipPlayer .../>` below the still.
    - _Requirements: 4.3_
  - [x] 2.7 Write Mission Control tests:
    - `ClipPlayer` renders a "Play clip" control before the URL is fetched; renders a `<video>` after.
    - A `ChannelEntry` with `clipUrl` renders a clip player; one without does not.
    - A device observation with `clipUrl` renders a clip player.
    - Existing Platform, channel, and device-page tests pass unchanged.
    - _Requirements: 4.3, 4.4, 4.5, 4.6_
  - [x] 2.8 Run the checks. Report: `npm run build`, `npm run lint`, `npm test POSTGRES_TEST_DATABASE_URL=...`. Confirm all tests pass. Name the test files that prove tasks 2.4–2.6.
  - [x] 2.9 A Mate shows one of its own clips (Requirement 5, which no earlier task covered):
    - `ChannelRepository.deviceClips(environmentId, providerId, limit)` lists a device's latest available clips with their detection Observation, still and recorded delay; it also feeds the device page (2.6).
    - The Thought and the turn are both given `clips` (its own Body's latest three from the last 24 hours, each by media id with the detection it belongs to and what was reported, never from a sense the owner hid or switched off), with a system note that it cannot watch them; the turn is offered a `clip` field only when there are some, and a clip it was not offered, or one without a line, is dropped. It never receives a clip's frames.
    - The posted line's `mediaIds` carry the still it showed first, then the clip; `channelEntry()` takes the picture from the first media that is not a clip, so a clip is never shown as a picture.
    - _Requirements: 5.1–5.4_
  - [x] 2.10 Close the gaps found while building this group:
    - The clip upload refuses another device's Observation with 403 (Requirement 2.3), and dates the clip from its detection plus the recorded delay, not from the upload (Requirement 1.9).
    - The clip play route tells a non-member the World isn't found (404, as every member route does; Requirement 4.7) and returns `startsAfterSeconds`; the Clip_Player says how long after the detection the clip starts. The unused public `clipVideo` service is removed.
    - `read_events_since` gets clip ids and keys from the database (migration `1762100000093_agent_reads_see_clips.sql`), because agent reads run only through definer functions (Requirement 6).
    - The Gateway starts a clip the moment a detection fires, before its still is taken and its Observation sent, and links it to the Observation once sent, waiting for it within the six hours rather than uploading a clip without it (Requirements 1.1, 2.1); only from a camera whose still check has passed (Requirement 8.2). It measures the delay from the detection to the clip's first frame, and sends how long the Observation took to reach Animates, so Animates dates the clip by its own clock (Requirement 1.9). Its `settings` command keeps `clipStreamPath` as text (Requirement 7.5); a registry entry may set a text default for a `path` setting (Requirement 7.7). `VERSION` 0.5.8.
    - _Requirements: 1.9, 2.3, 4.7, 6.1–6.3, 7.5, 7.7, 8.2_
  - [x] 2.11 Fixes from the independent review of group 2:
    - Clips are stored as `video/mp4` and their links are signed to serve `video/mp4`; an agent's clip link lasts five minutes (Requirement 4.2).
    - Migration `1762100000094_a_path_setting_takes_text.sql` lets a registry entry give a `path` setting (`clipStreamPath`) a non-empty text default (Requirement 7.7).
    - The Gateway's recorder polls ffmpeg every tick, never extends a dead one, discards a clip whose ffmpeg failed, terminates then kills an ffmpeg that won't stop, keeps `-fs` below the cap with `-movflags +faststart`, logs the size limit and the once-a-day budget line, deletes its camera's leftover temp clips when it starts, stops retrying when its driver stops or Animates refuses the upload (logging why), and reads its clip settings again on each sync pass.
    - _Requirements: 1.4–1.8, 2.5, 3.3, 4.2, 7.7, 8.1, 8.4_
  - Proved by: `apps/mission-control/src/clip-player.test.tsx`, `apps/api/src/camera-detections.test.ts`, `apps/api/src/channel-work.test.ts` ("a Mate shows one of its own clips"), `apps/api/src/mcp/clips-read.integration.test.ts`, `packages/application/src/camera-detections-with-clips.test.ts`, `packages/postgres/src/clips-in-the-channel.integration.test.ts`, `packages/gateway/test_animates_gateway.py` (`TestClipsOnlyFromACameraThatAnswers`, `TestClipTiming`, `TestClipSettingsEachPass`, `TestSettingsCommandStreamPath`), and the existing channel and device tests passing.

- [x] 3. Live check (owner, needs the cottage camera) — **needs owner**
  - [x] 3.1 Deploy to production. Confirm `story/camera-detections-with-clips` is merged and deployed.
    - Deployed on 27 November 2026. Two fixes followed on 28 November: Gateway 0.5.10 re-encodes only a camera's G.711 sound to AAC, and a clip upload reads its detection under the Gateway's own context, which ends the 403.
  - [x] 3.2 Update the Gateway program on the cottage Mac remotely (the owner is away from the cottage): run the Gateway's `update` command from the owner's remote session and confirm it reports the new version. To turn clips off for a camera, run the Gateway's `settings` command on that computer (in the same remote session) and set `clipMegabytesPerDay` to 0: Gateway 0.5.8 reads it again on its next sync pass, and an older Gateway needs a restart. Mission Control has no switch for it.
    - The cottage Mac runs Gateway 0.5.10 since 28 November 2026, with both camera drivers running.
  - [x] 3.3 On the deck camera (Deep Focus, Tapo C520WS), confirm:
    - A nightly visitor (or a hand in front of the camera) triggers a detection.
    - A clip appears on the device page below the still.
    - The clip plays through the Clip_Player.
    - The Daily Episode assembled the next morning includes the clip.
  - [x] 3.4 Confirm a Mate can share the clip in the Channel: open the Channel, find the detection Observation, and ask Deep Focus to share the clip; confirm it plays inline.
    - 3.3 and 3.4 checked by the owner on 29 November 2026: Deep Focus took four clips of a deck visitor between 04:56 and 05:07 JST. Each uploaded 2–3 seconds into the detection, shows under its still, and plays, and a Mate shared one inline in the Channel. The first Daily Episode that can include a clip is the one for 29 November, built at 00:11 JST on the 30th.
  - [x] 3.5 Confirm no credentials appear in the Gateway log or in any request the Gateway sent.
    - Checked on 28 November 2026: the Gateway log has no camera address with a login, no password, and no authorization header. A clip upload sends only the Gateway's own token, the device and Observation ids, timings and the MP4. None of the 1,619 Observations of the last three days holds anything login-like.
  - _Requirements: 1.1–1.9, 2.1, 3.1–3.5, 4.3–4.6, 5.1–5.4_
  - Proved by: live observation, the owner's confirmation in this chat.

- [x] 4. A detection's clip plays on its line (Requirement 5.5, added by the owner on 29 November 2026)
  - [x] 4.1 Add `ChannelRepository.detectionClips(environmentId, observationIds)`: each detection's newest available clip and the Mate whose Body took it, never from a sense the owner hid or switched off.
  - [x] 4.2 Give `ClipMedia` an `ofDetection` map. `entryMedia()` and `channelEntry()` play it on a Mate's line that cites the detection, when the Mate's Body took it and the line has no clip of its own. Both member views fetch it with the clip ids.
  - [x] 4.3 Tests: `packages/postgres/src/clips-in-the-channel.integration.test.ts` (the read, in the World only, newest available, hidden senses) and `apps/api/src/camera-detections.test.ts` (which lines play it).
  - [x] 4.4 Run the checks.
  - [x] 4.5 Owner: after deploy, open the Channel and confirm the next detection's line plays its clip.
    - Confirmed by the owner on 29 November 2026, after deploying 9a6f14c: Deep Focus's 04:56 line plays the clip that arrived a second after it.

- [ ] 5. A visitor plays a clip on a public line (Requirement 9, added by the owner on 30 November 2026)
  - [x] 5.1 Add `ChannelRepository.publicClipKey(environmentId, clipId, from)` as in the design, and its database tests in `packages/postgres/src/public-clips.integration.test.ts`: a shared clip on a public line, a detection's clip on its Mate's public line, and none for a clip on an earlier line, another World's clip, an older clip of the same detection, a clip from a hidden sense, a line by another Mate, or a still.
  - [x] 5.2 Move `clipsOf` to `animates-world.ts`. Give the public World view and the public earlier-lines page `ClipMedia` with `publicClipPath`. Add `PgWorldService.clip(clipId)` and `GET /api/world/clips/:clipId`.
  - [x] 5.3 API tests in `apps/api/src/choose-when-the-channel-is-public.test.ts`: a public line's clip has a `clipUrl` and no `pictureUrl`; the route gives a link for it, and 404 "Not found." for a clip not on a public line and while the Channel is private.
  - [x] 5.4 Run the checks.
    - 30 November 2026: build and lint pass; on a fresh database migrated from nothing, 3,362 tests ran with the database tests, and the one fake the new lookups broke (`people-in-the-channel.test.ts`) was given them and passes.
  - [ ] 5.5 Owner: after deploy, open the World signed out and play the clip a Mate shared on a public line.
  - _Requirements: 3, 4.7, 5.5, 9.1–9.6_

