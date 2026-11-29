# Design Document

## Overview

The story adds one recording loop per camera to the Gateway's existing detection path, a clip upload endpoint that parallels the existing stills endpoint, a signed-URL playback route, and clip rendering in Mission Control.

What stays the same:

- **Detection observation path.** The Gateway sends the still and the Observation the moment a detection fires, exactly as now. The clip is uploaded afterwards and does not delay the Mate's wake. The Observation is never modified after it is written.
- **`app.media_object` schema.** The table already carries `media_kind IN ('still', 'clip', 'audio')` and `mime_type IN ('image/jpeg', 'image/png', 'video/mp4', 'audio/L16')`, so no column or constraint change to those values is needed.
- **Daily Episode assembly.** The episodes repository already queries `media_kind IN ('still', 'clip')` and the assembler already renders clip items. A registered available clip is automatically available to the next episode.
- **Agent read path.** The `read_events_since` tool already returns `mediaIds` on Observation events. Clips are added to this list by querying `app.media_object WHERE observation_id = obs_id AND media_kind = 'clip' AND status = 'available'`.

What is new:

- Three Protocol_Settings on `rtsp-onvif` (`clipStreamPath`, `clipSeconds`, `maxClipMegabytes`) and two new ones (`clipMegabytesPerDay`), handled by the Gateway.
- An `observation_id` nullable column on `app.media_object`, linking a clip to its detection Observation without modifying the Observation after it is written.
- A `ClipRecorder` class in `animates_gateway.py` that uses ffmpeg to capture a fixed-length segment from the camera's sub-stream.
- `POST /api/gateway/devices/:deviceId/clips?observationId=:id` — clip upload, symmetric with the stills endpoint.
- `GET /api/worlds/:environmentId/clips/:clipId` — time-limited signed URL for playback.
- `clipUrl: string | null` on `ChannelEntry` and on the device-page observation view, computed at read time.
- `Clip_Player` component in Mission Control.

## Architecture

### Clip recording in the Gateway

The `RtspOnvifDriver` already calls `_on_detection_start` when a detection fires. This story adds a `ClipRecorder` instance per driver. When `_on_detection_start` fires, the driver hands the event to `ClipRecorder.detection()`.

`ClipRecorder` behaviour:

- **No open recording:** check the daily budget (`_bytes_today >= clip_megabytes_per_day * 1_048_576`); if over budget, skip clip (log once per day) and return. Otherwise start ffmpeg in the background (`subprocess.Popen`), set `_end_at = time.monotonic() + clip_seconds`, save the detection's Observation id.
- **Open recording:** extend `_end_at = min(time.monotonic() + clip_seconds, _start_at + 5 * clip_seconds)`; no new ffmpeg process.
- **A watchdog thread** (one per driver, already running in the motion-event thread group) checks every second: if `time.monotonic() >= _end_at`, it sends SIGTERM to ffmpeg, waits up to 5 s, then calls `_finish()`.

`_finish()`:
1. Checks the clip's byte size; if it exceeds `max_clip_megabytes * 1_048_576`, truncates the file (by moving to a size-capped copy) and logs.
2. Calls `upload_clip_for_device()` → `POST /api/gateway/devices/:deviceId/clips?observationId=<obs_id>` → returns `mediaId`.
3. On success, adds the clip's byte size to the per-camera daily counter.
4. Both the upload and any retry go through the outbox on failure, same as Observations. The temp file is kept for up to 6 hours; after that it is deleted and a warning is logged.
5. Deletes the temp file on success.

**To turn clips off:** on the Gateway's computer (in person or in a remote session), run the Gateway's `settings` command and set `clipMegabytesPerDay` to 0 for the camera. The settings live in the Gateway's own settings file; Mission Control has no switch for them. From Gateway 0.5.8 the Gateway reads a camera's clip settings again on every sync pass, so the change holds within a pass; an older Gateway reads them only when it starts, so restart it after the change. A value of 0 means no clips are recorded for that camera.

**ffmpeg command for clip recording:**
```
ffmpeg -y -rtsp_transport tcp -i rtsp://USERNAME:PASSWORD@ADDRESS:STREAMPORT/CLIPSTREAMPATH
       -t 5×CLIP_SECONDS -fs 0.95×MAX_CLIP_BYTES -c:v copy -c:a aac -movflags +faststart CONFIG_DIR/clips/clip-DEVICE_ID-RANDOM.mp4
```

- `-c:v copy -c:a aac`: the video is not re-encoded; the sound is, because a camera's G.711 sound (A-law or mu-law) can't be stored in an MP4 as it is, and ffmpeg would refuse the whole clip (Requirement 1.2).
- `-movflags +faststart`: places the MP4 index at the front so playback starts quickly.
- `-t 5×CLIP_SECONDS`: the longest a clip may run once extended (Requirement 1.4); the watchdog asks ffmpeg to finish (`q`) at the recording's end time, then terminates and at last kills it if it won't. It polls ffmpeg every second: a process that ended by itself is finished at once and never extended, and one that ended with a non-zero code is discarded.
- `-fs`: ffmpeg stops itself at 95% of Max_Clip_Megabytes, so the finished file stays under the cap and under Animates' own 100 MiB limit (Requirements 1.5, 3.4); the Gateway logs that the clip stopped at its size limit.
- `CLIPSTREAMPATH` comes from the `clipStreamPath` Protocol_Setting (default `stream2`), not from the main `stream_path` used for stills.
- The URL carries the camera credentials; the same redact path that guards stills applies here (Requirement 4.3 of Home Gateway).
- ffmpeg is already a declared dependency; no new tool check is needed (Requirement 2.7 of Home Gateway).

**ffmpeg connection delay.** ffmpeg needs 1–3 seconds to connect to the RTSP stream after launch, so the clip does not start at the exact moment of detection. The Gateway starts ffmpeg the moment the detection fires, before its still and its Observation, and measures `captured_offset_seconds`: from the detection to the clip's first frame (the first second its file has anything in it). It also sends how long the Observation took to reach Animates. `captured_at` on `app.media_object` is the clip's first frame by Animates' clock: the Observation's `received_at`, less the time it took to arrive, plus the offset. The Clip_Player says how long after the detection the clip starts, so neither the Channel nor the device page implies it shows the moment of detection.

**Daily bandwidth sizing (Dead Reckoning World, Nov 25 2026):** Production logs showed 146 total observation worker jobs and 128 slow still uploads (>1 s) in one day. Gateway detection observation POSTs complete in under 1 second and do not appear in the slow-request log, so the exact camera detection count is not directly observable from logs; estimated at ~40 camera ONVIF detections per day for the cottage deck camera. The Tapo C520WS sub-stream runs at approximately 512 Kbps at 640×360, yielding ~640 KB per 10-second clip. At 40 detections per day: 40 × 640 KB ≈ 25 MB, well within the 200 MB daily budget default. Setting `clipMegabytesPerDay = 0` with the Gateway's `settings` command turns clips off for that camera.

Pan-tilt guard: `ClipRecorder.detection()` checks the driver's `_steering_hold` flag (already set during pan-tilt moves). If the flag is set, the clip is not started (Requirement 1.7).

### Database (migration 1762100000088)

**`catalog.connection_protocol` update:**
```sql
UPDATE catalog.connection_protocol
SET version = 2,
    settings = settings
      || '{"clipStreamPath":{"unit":"path","default":"stream2"},
           "clipSeconds":{"unit":"seconds","min":10,"max":300,"default":10},
           "maxClipMegabytes":{"unit":"megabytes","min":1,"max":100,"default":10},
           "clipMegabytesPerDay":{"unit":"megabytes","min":0,"max":2000,"default":200}}'::jsonb
WHERE slug = 'rtsp-onvif';
```

The `check_gateway_ways()` trigger validates that model-level defaults for new settings are in range, so no trigger change is required.

**`observation_id` column on `app.media_object`:**
```sql
ALTER TABLE app.media_object
  ADD COLUMN observation_id uuid REFERENCES app.observation(id) ON DELETE SET NULL;
```

This column is nullable. Stills and periodic media objects leave it null. When a clip is uploaded with an `?observationId` query parameter, the API validates that the observation belongs to the same device as the uploading gateway token and stores the value. The existing INSERT RLS policy on `app.media_object` already permits the gateway to INSERT rows; no new RLS policy on the Observation table is needed.

**Migration number:** `1762100000088_camera_detections_with_clips.sql`. Confirm this is the next free number on `origin/main` before writing the migration.

### API

#### `POST /api/gateway/devices/:deviceId/clips?observationId=:observationId`

Symmetric with `POST /api/gateway/devices/:deviceId/stills`.

- Content-type: `video/mp4`.
- Body limit: `MAX_CLIP_BYTES = 100 * 1024 * 1024`. The Gateway enforces the per-device cap before uploading.
- Query param `observationId` (UUID, optional — if present, the endpoint verifies the observation belongs to the device before storing it).
- Handler: `gateways.addClip(token, deviceId, observationId, mp4Bytes)`.
- `addClip` mirrors `addStill` but uses `media_kind = 'clip'` and stores under `org/{org}/env/{env}/clips/{mediaId}.mp4`.
- Returns `{ mediaId: string }`.

```
POST /api/gateway/devices/:deviceId/clips?observationId=<uuid>
Content-Type: video/mp4
← 200 { mediaId: "..." }
```

#### `GET /api/worlds/:environmentId/clips/:clipId`

Returns a time-limited signed URL. Available to environment members.

- Checks `app.media_object WHERE id = clipId AND environment_id = environmentId AND media_kind = 'clip' AND status = 'available'`.
- Generates a pre-signed S3 `GetObject` URL valid for 300 seconds (5 minutes, same as episodes).
- Returns `{ url: string; expiresInSeconds: number }`.
- 404 when the clip is not found in that environment, and 404 ("World not found") when the caller is not a member, as on every member route.

A visitor to a public Channel plays a clip through `GET /api/world/clips/:clipId` instead (Requirement 9, below).

### Channel view: `clipUrl` on entries and observations

`channelEntry` in `animates-world.ts` already calls `stillKey()` to get the first available JPEG from the message's `mediaIds`. A parallel `clipKey()` function looks for the first available MP4 among the message's `mediaIds`:

```ts
async clipKey(environmentId: string, mediaIds: readonly string[]): Promise<string | null>
  // SELECT object_key FROM app.media_object
  // WHERE organization_id = $1 AND environment_id = $2 AND id = ANY($3::uuid[])
  //   AND media_kind = 'clip' AND mime_type = 'video/mp4' AND status = 'available'
  // LIMIT 1
```

For the **device-page observation view**, clips are found differently: by querying `app.media_object WHERE observation_id = obs_id AND media_kind = 'clip' AND status = 'available' LIMIT 1`. This uses the new `observation_id` column.

`ChannelEntry` gains an optional field:
```ts
clipUrl: string | null;
```
computed by calling the new `GET /api/worlds/:environmentId/clips/:clipId` route with the first clip mediaId found in the message's `mediaIds`.

The `read_events_since` response already returns `mediaIds` on Observation events. Clip mediaIds are added to this array by looking up `app.media_object WHERE observation_id = obs_id AND media_kind = 'clip' AND status = 'available'`. With `see_pictures`, the event's picture URL is a signed still URL; clip URLs are added alongside it via the same `clips` route, also under `see_pictures`.

### A detection's clip follows its line (Requirement 5.5)

A clip arrives about ten seconds after its detection, usually after the camera's Mate has posted its line. Channel lines are append-only, so the clip is joined to the line when the Channel is read, not written into it. `ChannelRepository.detectionClips(environmentId, observationIds)` returns, for each detection, its newest available clip and the Mate embodied in the device that took it, under the same hidden-sense rule as `deviceClips`. The members' World and Channel page views pass it in `ClipMedia.ofDetection`. `entryMedia()` then gives a Mate's line the clip of the first detection it cites whose Mate it is, when the line carries no clip of its own. The public Channel passes the same `ClipMedia` for its public lines, with the visitors' path (Requirement 9).

### A visitor plays a clip on a public line (Requirement 9)

Added on 30 November 2026. The public Channel passed no `ClipMedia`, so `entryMedia()` took a shared clip's id for a picture and the page asked `/api/world/stills/{id}.jpg` for it, which answered 404.

- `clipsOf(repositories, environmentId, lines)` moves from `user-worlds.ts` to `animates-world.ts` and is exported, so both views use it. `PgWorldService.getWorld()` and `channelBefore()` call it with the public lines only, and pass `{ ...clipMedia, path: publicClipPath }` to `entryMedia()` / `channelEntry()`. `publicClipPath` (`/api/world/clips/{id}`) sits beside `publicStillPath` in `skin-images.ts`.
- `ChannelRepository.publicClipKey(environmentId, clipId, from)` returns the clip's object key and offset only when the clip is available and either a line at or after `from` carries it in `media_ids`, or a Mate line at or after `from` cites its detection, the Mate is embodied in the device that took it, the sense is not hidden or switched off, and no newer available clip of that detection exists (the one `detectionClips` gives). It is written like `publicStillKey`.
- `PgWorldService.clip(clipId)` reads the Channel setting and `publicClipKey`, then signs a 300-second link with `EpisodeMedia.signedLink(key, 300, "video/mp4")`, as `clipVideo` does for members. The route `GET /api/world/clips/:clipId` answers 404 "Not found." whenever it returns null, and sends `Cache-Control: no-store`, since the link expires.
- Mission Control needs no change: the public page renders the same Channel line, and `ClipPlayer` asks for the link with `apiRequest`, which sends no token when signed out.

### Mission Control: `ClipPlayer` component

A `ClipPlayer` component wraps a `<video>` element. It is styled like the `EpisodePlayer` in `Episodes.tsx`: it takes a `link()` async function that fetches the signed URL on demand, shows a "Play" button until the URL is loaded, then hands the URL to `<video src=... controls playsInline />`.

It respects `prefers-reduced-motion` by showing static controls without auto-advance animation.

**Device page:** in the observation list, below the still thumbnail, when a clip exists for the observation (found via `observation_id`), a `<ClipPlayer>` is rendered.

**Channel:** in `ChannelTab` and `Platform.tsx`, when `entry.clipUrl !== null`, a `<ClipPlayer>` is rendered below the picture (or in the picture's position when there is no still).

A message that shows a clip also sets `showedPicture = true` for the existing "showed something" indicator if no still is present, so no existing rendering path breaks.

## Components and Interfaces

### `packages/gateway/animates_gateway.py`

| Addition | Description |
|---|---|
| `ClipRecorder` class | Per-device clip recording state machine; `detection(obs_id)`, `extend()`, `_finish()`, `stop()` |
| `upload_clip_for_device()` | Like `upload_still_for_device()` but POST to `/clips?observationId=...` with `video/mp4` |
| `RtspOnvifDriver._on_detection_start` | Calls `self._clip_recorder.detection(obs_id)` after sending the observation |
| `GATEWAY_PROGRAM_VERSION` bump | Required any time the program changes (Requirement 9.11 of Home Gateway) |

### `packages/postgres/migrations/1762100000088_camera_detections_with_clips.sql`

| Change | Reason |
|---|---|
| `UPDATE catalog.connection_protocol ... SET settings += {clipStreamPath, clipSeconds, maxClipMegabytes, clipMegabytesPerDay}` | Requirements 7.1–7.4 |
| `ALTER TABLE app.media_object ADD COLUMN observation_id uuid REFERENCES app.observation(id) ON DELETE SET NULL` | Requirements 2.1, 2.3; observation immutability |

### `packages/postgres/src/channel-repository.ts`

| Addition | Description |
|---|---|
| `clipKey(environmentId, mediaIds)` | Finds the first available clip's object key from a media_ids array |
| `clipKeyForObservation(environmentId, observationId)` | Finds the first available clip via `observation_id` column |

### `apps/api/src/gateways.ts`

| Addition | Description |
|---|---|
| `addClip(token, deviceId, observationId, mp4)` | Uploads clip to S3, verifies observationId if present, registers it |

### `apps/api/src/app.ts`

| Addition | Description |
|---|---|
| `POST /api/gateway/devices/:deviceId/clips` | Clip upload route (accepts optional `?observationId`) |
| `GET /api/worlds/:environmentId/clips/:clipId` | Clip play route (member) |
| `GET /api/world/clips/:clipId` | Clip play route (agent MCP) |

### `apps/api/src/animates-world.ts`

| Change | Description |
|---|---|
| `ChannelEntry.clipUrl: string \| null` | Optional; `null` when the entry carries no clip |
| `channelEntry()` | Extended to call `clipKey()` and populate `clipUrl` |

### `apps/mission-control/src/`

| Addition | Description |
|---|---|
| `ClipPlayer.tsx` | Shared clip player component |
| `ChannelTab.tsx` | Renders `<ClipPlayer>` when `entry.clipUrl !== null` |
| `DevicePage.tsx` | Renders `<ClipPlayer>` on observation cards with a clip (found via `observation_id`) |
| `Platform.tsx` / related tests | Updated to include `clipUrl` field in fixture data |

## Data Models

### `app.media_object` (new column only)

Already supports `media_kind = 'clip'` and `mime_type = 'video/mp4'`. Clips are stored with `status = 'available'`, `captured_at` at the clip's first frame by Animates' clock, and `captured_offset_seconds` from the detection to that frame. The new `observation_id` column (nullable uuid FK to `app.observation`) is set at clip upload time when the gateway passes `?observationId`.

### `app.observation.media_ids` (unchanged)

An existing `uuid[]` column. Stills continue to be linked here via the existing insert path. The clip is **not** appended to this array; it is found via `media_object.observation_id` instead, keeping the Observation immutable after it is first written.

### `catalog.connection_protocol` (updated, not new)

The `rtsp-onvif` row's `settings` JSONB is extended with `clipStreamPath`, `clipSeconds`, `maxClipMegabytes`, and `clipMegabytesPerDay`. The row's `version` is incremented to 2.

## Correctness Properties

### Property 1: A clip only links to an Observation the same Gateway owns

For any Gateway token, any device, and any observation id, the clip upload endpoint stores `observation_id` only when the observation belongs to the same device the Gateway is currently assigned to and the clip belongs to the same World.

**Validates: Requirement 2.3, 2.4.**

### Property 2: A clip upload is accepted only from an authenticated Gateway for an assigned device

For any token and any device id, the clip upload route is refused for a bad token, a device not assigned to that Gateway, and a device in another World.

**Validates: Requirement 3.5.**

### Property 3: Clip recording does not block detection reporting

For any detection, the Observation and its still are sent before clip recording finishes. A clip recording failure does not suppress the Observation.

**Validates: Requirements 1 (implicit) and 2.2.**

## Error Handling

- **ffmpeg missing:** existing `tool_missing_message` path; every still check and clip attempt fails with the install line. Already covered by Home Gateway Requirement 2.7.
- **ffmpeg crash during recording:** `ClipRecorder._finish()` notices the process returned non-zero; logs the error; does not upload; deletes the temp file.
- **Clip upload fails:** retried via the outbox for up to 6 hours; the Observation and its still remain visible. After 6 hours the temp file is deleted and a warning is logged.
- **Size limit hit:** clip is stopped early, uploaded as-is, logged.
- **Pan-tilt move in progress:** clip not started; detection Observation still sent with still (Requirement 1.7).
- **Daily budget reached:** clip not started; detection Observation still sent with still; logged once per day (Requirement 1.8).
- **To turn clips off:** set `clipMegabytesPerDay` to 0 with the Gateway's `settings` command on its computer. Gateway 0.5.8 and later read it again on each sync pass; an older Gateway needs a restart. Mission Control has no switch for it.
- **Device unassigned after recording starts:** `ClipRecorder.stop()` is called by the driver's `stop()`; ongoing ffmpeg is terminated; temp file deleted (Requirement 8.4).
- **404 on clip play route for a non-member:** "World not found", as on every member route, when the caller has no environment access.
- **404 on clip play route:** returned when no available clip with that id exists in that environment.

## Testing Strategy

**Database** (`POSTGRES_TEST_DATABASE_URL` required):
- The `observation_id` column is nullable; inserting a clip with and without it succeeds; inserting with an `observation_id` from a different environment fails at the application-verification layer.
- The migration applies on a fresh database; the Down section restores the earlier state.
- `packages/postgres/MIGRATIONS.md` and `migrations.test.ts` are updated; existing tests pass.

**API** (`apps/api/src/camera-detections.test.ts`, `apps/api/src/camera-detections.integration.test.ts`):
- Clip upload: authenticated gateway returns `mediaId`; refused for bad token; refused for 413 on over-size body; correct S3 key form; `media_kind = 'clip'` and `status = 'available'` after upload.
- Clip upload with valid `observationId`: stores `observation_id` in `app.media_object`; refuses when observation belongs to a different device.
- Clip play: member gets a signed URL; non-member gets 404 ("World not found"); non-existent clip gets 404.
- `channelEntry()` returns `clipUrl: null` when no clip is in `mediaIds`; returns a URL when one is.
- `clipKeyForObservation()` returns the clip's key when one is linked via `observation_id`.

**Gateway** (`packages/gateway/test_animates_gateway.py`):
- `ClipRecorder.detection()` starts ffmpeg on first call, extends `_end_at` on second call, does not exceed 5 × `clip_seconds`.
- `ClipRecorder` does not start when pan-tilt hold is active.
- `ClipRecorder` does not start when daily budget is exhausted; logs once per day.
- `upload_clip_for_device()` sends a `video/mp4` POST with `?observationId=...` and returns the `mediaId`.
- The settings command accepts `clipStreamPath`, `clipSeconds`, `maxClipMegabytes`, and `clipMegabytesPerDay` within range and refuses out-of-range values.

**Mission Control** (`apps/mission-control/src/`):
- `ClipPlayer` renders a `<video>` after the link is fetched; shows "Play" before the fetch.
- Channel entry with `clipUrl` renders the player; one without does not.
- Device observation card with a linked clip renders the player.

**Live check** (Group 3, owner only):
- Confirm on the deck camera that a nightly visitor triggers a Clip_Recording.
- Verify the clip appears on the device page below the detection still.
- Verify the clip appears in the Daily Episode assembled the following morning.
- Verify a Mate can share the clip in the Channel and it plays inline.
