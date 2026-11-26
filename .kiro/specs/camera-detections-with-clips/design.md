# Design Document

## Overview

The story adds one recording loop per camera to the Gateway's existing detection path, a clip upload endpoint that parallels the existing stills endpoint, a link-clip API to append the clip's `mediaId` to its Observation, a signed-URL playback route, and clip rendering in Mission Control.

What stays the same:

- **Detection observation path.** The Gateway sends the still and the Observation the moment a detection fires, exactly as now. The clip is linked afterwards and does not delay the Mate's wake.
- **`app.media_object` schema.** The table already carries `media_kind IN ('still', 'clip', 'audio')` and `mime_type IN ('image/jpeg', 'image/png', 'video/mp4', 'audio/L16')`, so no column or constraint change is needed.
- **Daily Episode assembly.** The episodes repository already queries `media_kind IN ('still', 'clip')` and the assembler already renders clip items. A registered available clip is automatically available to the next episode.
- **Agent read path.** The `read_events_since` tool already returns `mediaIds` on Observation events. A clip mediaId in that array is returned like any other, and the `see_pictures` permission already extends to include signed URLs for media the response lists.

What is new:

- One Protocol_Setting pair on `rtsp-onvif` (`clipSeconds`, `maxClipMegabytes`), and the Gateway's handling of them.
- A `ClipRecorder` class in `animates_gateway.py` that uses ffmpeg to capture a fixed-length segment from the RTSP stream.
- `POST /api/gateway/devices/:deviceId/clips` — clip upload, symmetric with the stills endpoint.
- `POST /api/gateway/devices/:deviceId/observations/:observationId/clips` — link a clip to an Observation.
- `GET /api/worlds/:environmentId/clips/:clipId` — time-limited signed URL for playback.
- `clipUrl: string | null` on `ChannelEntry` and on the device-page observation view, computed at read time.
- `Clip_Player` component in Mission Control.
- DB function `app.link_clip_to_observation` and its RLS grant.

## Architecture

### Clip recording in the Gateway

The `RtspOnvifDriver` already calls `_on_detection_start` when a detection fires. This story adds a `ClipRecorder` instance per driver. When `_on_detection_start` fires, the driver hands the event to `ClipRecorder.detection()`.

`ClipRecorder` behaviour:

- **No open recording:** start ffmpeg in the background (`subprocess.Popen`), set `_end_at = time.monotonic() + clip_seconds`, save the detection's Observation id.
- **Open recording:** extend `_end_at = min(time.monotonic() + clip_seconds, _start_at + 5 * clip_seconds)`; no new ffmpeg process.
- **A watchdog thread** (one per driver, already running in the motion-event thread group) checks every second: if `time.monotonic() >= _end_at`, it sends SIGTERM to ffmpeg, waits up to 5 s, then calls `_finish()`.

`_finish()`:
1. Checks the clip's byte size; if it exceeds `max_clip_megabytes * 1_048_576`, truncates the file (by moving to a size-capped copy) and logs.
2. Calls `upload_clip_for_device()` → `POST /api/gateway/devices/:deviceId/clips` → returns `mediaId`.
3. Calls `link_clip_to_observation()` → `POST /api/gateway/devices/:deviceId/observations/:observationId/clips` → no body, returns `{ status: "ok" }`.
4. Both calls go through the outbox on failure, same as Observations.
5. Deletes the temp file.

**ffmpeg command for clip recording:**
```
ffmpeg -rtsp_transport tcp -i rtsp://USERNAME:PASSWORD@ADDRESS:STREAMPORT/STREAMPATH
       -t CLIP_SECONDS -c copy -movflags +faststart -y /tmp/animates-gateway/clip-DEVICE_ID-TIMESTAMP.mp4
```

- `-c copy`: no re-encode (Requirement 1.2).
- `-movflags +faststart`: places the MP4 index at the front so playback starts quickly.
- `-t CLIP_SECONDS`: stops at the target duration; the watchdog also stops it if the size limit is hit first (Requirement 1.5).
- The URL carries the camera credentials; the same redact path that guards stills applies here (Requirement 4.3 of Home Gateway).
- ffmpeg is already a declared dependency; no new tool check is needed (Requirement 2.7 of Home Gateway).

Pan-tilt guard: `ClipRecorder.detection()` checks the driver's `_steering_hold` flag (already set during pan-tilt moves). If the flag is set, the clip is not started (Requirement 1.7).

### Database (migration 087)

**`catalog.connection_protocol` update:**
```sql
UPDATE catalog.connection_protocol
SET version = 2,
    settings = settings
      || '{"clipSeconds":{"unit":"seconds","min":10,"max":300,"default":10},
           "maxClipMegabytes":{"unit":"megabytes","min":1,"max":100,"default":50}}'::jsonb
WHERE slug = 'rtsp-onvif';
```

The `check_gateway_ways()` trigger validates that model-level defaults for new settings are in range, so no trigger change is required.

**`app.link_clip_to_observation`:**
```sql
CREATE FUNCTION app.link_clip_to_observation(
  p_token_hash bytea,
  p_device_id  uuid,
  p_obs_id     uuid,
  p_media_id   uuid
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER ...
```

The function:
1. Calls `app.resolve_gateway_device(p_token_hash, p_device_id)` and checks the result is non-null.
2. Checks `app.media_object WHERE id = p_media_id AND media_kind = 'clip' AND status = 'available' AND environment_id = (resolved environment)`.
3. Checks `app.observation WHERE id = p_obs_id AND provider_id = (resolved device)`.
4. `UPDATE app.observation SET media_ids = array_append(media_ids, p_media_id) WHERE id = p_obs_id`.
5. Raises `22023` if any check fails.

Row-level security on `app.observation` already allows `environment_gateway` principals to INSERT observations. The UPDATE for appending a clip `mediaId` is a narrower operation and is added as a separate `media_upload` policy on UPDATE, so existing insert policies are unchanged.

**Migration number:** `1762100000087_camera_detections_with_clips.sql`. Confirm this is the next free number on `origin/main` before writing the migration.

### API

#### `POST /api/gateway/devices/:deviceId/clips`

Symmetric with `POST /api/gateway/devices/:deviceId/stills`. 

- Content-type: `video/mp4`.
- Body limit: `MAX_CLIP_BYTES = maxClipMegabytes * 1_048_576`. Because `maxClipMegabytes` is a per-device setting, a fixed server-side cap of 100 MiB (the maximum allowed value) is used for the HTTP body limit; the Gateway enforces the per-device cap before uploading.
- Handler: `gateways.addClip(token, deviceId, mp4Bytes)`.
- `addClip` mirrors `addStill` but uses `media_kind = 'clip'` and stores under `org/{org}/env/{env}/clips/{mediaId}.mp4`.
- Returns `{ mediaId: string }`.

```
POST /api/gateway/devices/:deviceId/clips
Content-Type: video/mp4
← 200 { mediaId: "..." }
```

#### `POST /api/gateway/devices/:deviceId/observations/:observationId/clips`

Links a clip to an Observation. No request body.

- Path params: `deviceId` (UUID), `observationId` (UUID).
- Query param: `clipId` (UUID of the uploaded clip's mediaId).
- Handler calls `app.link_clip_to_observation(tokenHash, deviceId, observationId, clipId)`.
- Returns `{ status: "ok" }` on success; 404 when the observation or clip is not found; 403 when the gateway doesn't own the device.

```
POST /api/gateway/devices/:deviceId/observations/:observationId/clips?clipId=<uuid>
← 200 { status: "ok" }
```

#### `GET /api/worlds/:environmentId/clips/:clipId`

Returns a time-limited signed URL. Available to environment members. 

- Checks `app.media_object WHERE id = clipId AND environment_id = environmentId AND media_kind = 'clip' AND status = 'available'`.
- Generates a pre-signed S3 `GetObject` URL valid for 300 seconds (5 minutes, same as episodes).
- Returns `{ url: string; expiresInSeconds: number }`.
- 404 when the clip is not found in that environment; 403 when the caller is not a member.

The same route exists on the agent-connection side under `/api/world/clips/:clipId` (without `:environmentId`) for the authenticated-to-one-world pattern the agent MCP uses.

### Channel view: `clipUrl` on entries and observations

`channelEntry` in `animates-world.ts` already calls `stillKey()` to get the first available JPEG from the message's `mediaIds`. A parallel `clipKey()` function looks for the first available MP4:

```ts
async clipKey(environmentId: string, mediaIds: readonly string[]): Promise<string | null>
  // SELECT object_key FROM app.media_object
  // WHERE organization_id = $1 AND environment_id = $2 AND id = ANY($3::uuid[])
  //   AND media_kind = 'clip' AND mime_type = 'video/mp4' AND status = 'available'
  // LIMIT 1
```

`ChannelEntry` gains an optional field:
```ts
clipUrl: string | null;
```
computed by calling the new `GET /api/worlds/:environmentId/clips/:clipId` route with the first clip mediaId found in the message's `mediaIds`.

The device-page Observation view similarly gets a `clipUrl` field.

The `read_events_since` response already returns `mediaIds` on Observation events. With `see_pictures`, the event's picture URL is a signed still URL. Clip URLs are added alongside it, via the same `clips` route, also under `see_pictures`.

### Mission Control: `ClipPlayer` component

A `ClipPlayer` component wraps a `<video>` element. It is styled like the `EpisodePlayer` in `Episodes.tsx`: it takes a `link()` async function that fetches the signed URL on demand, shows a "Play" button until the URL is loaded, then hands the URL to `<video src=... controls playsInline />`.

It respects `prefers-reduced-motion` by showing static controls without auto-advance animation.

**Device page:** in the observation list, below the still thumbnail, when `observation.clipUrl !== null`, a `<ClipPlayer>` is rendered.

**Channel:** in `ChannelTab` and `Platform.tsx`, when `entry.clipUrl !== null`, a `<ClipPlayer>` is rendered below the picture (or in the picture's position when there is no still).

A message that shows a clip also sets `showedPicture = true` for the existing "showed something" indicator if no still is present, so no existing rendering path breaks.

## Components and Interfaces

### `packages/gateway/animates_gateway.py`

| Addition | Description |
|---|---|
| `ClipRecorder` class | Per-device clip recording state machine; `detection(obs_id)`, `extend()`, `_finish()`, `stop()` |
| `upload_clip_for_device()` | Like `upload_still_for_device()` but POST to `/clips` with `video/mp4` |
| `link_clip_to_observation()` | POST to `/observations/:id/clips?clipId=:mediaId` |
| `RtspOnvifDriver._on_detection_start` | Calls `self._clip_recorder.detection(obs_id)` after sending the observation |
| `GATEWAY_PROGRAM_VERSION` bump | Required any time the program changes (Requirement 9.11 of Home Gateway) |

### `packages/postgres/migrations/1762100000087_camera_detections_with_clips.sql`

| Change | Reason |
|---|---|
| `UPDATE catalog.connection_protocol ... SET settings += {clipSeconds, maxClipMegabytes}` | Requirement 7.1, 7.2 |
| `CREATE FUNCTION app.link_clip_to_observation(...)` | Requirement 2.1, 2.3 |
| `CREATE POLICY observation_update_clip ON app.observation FOR UPDATE ...` | Authorises the gateway to append a clip mediaId |

### `packages/postgres/src/channel-repository.ts`

| Addition | Description |
|---|---|
| `clipKey(environmentId, mediaIds)` | Finds the first available clip's object key |

### `apps/api/src/gateways.ts`

| Addition | Description |
|---|---|
| `addClip(token, deviceId, mp4)` | Uploads clip to S3 and registers it |
| `linkClip(token, deviceId, observationId, clipId)` | Calls `app.link_clip_to_observation` |

### `apps/api/src/app.ts`

| Addition | Description |
|---|---|
| `POST /api/gateway/devices/:deviceId/clips` | Clip upload route |
| `POST /api/gateway/devices/:deviceId/observations/:observationId/clips` | Link-clip route |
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
| `DevicePage.tsx` | Renders `<ClipPlayer>` on observation cards with a clip |
| `Platform.tsx` / related tests | Updated to include `clipUrl` field in fixture data |

## Data Models

### `app.media_object` (unchanged)

Already supports `media_kind = 'clip'` and `mime_type = 'video/mp4'`. Clips are stored with `status = 'available'` and `captured_at` from the ffmpeg start time.

### `app.observation.media_ids` (unchanged column, new update path)

An existing `uuid[]` column. The new `app.link_clip_to_observation` function appends a clip's `mediaId` to it after recording. The existing insert path still sets `media_ids` from the initial still upload; the array may contain both a still mediaId and a clip mediaId after linking.

### `catalog.connection_protocol` (updated, not new)

The `rtsp-onvif` row's `settings` JSONB is extended with `clipSeconds` and `maxClipMegabytes`. The row's `version` is incremented to 2.

## Correctness Properties

### Property 1: A clip only links to an Observation the same Gateway owns

For any Gateway token, any device, and any observation id, `app.link_clip_to_observation` succeeds only when the observation belongs to the same device the Gateway is currently assigned to, the clip belongs to the same World, and the clip is `available`.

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
- **Clip upload fails:** retried via the outbox; the Observation is already sent; the clip is simply absent from the Observation until the retry succeeds.
- **Link-clip call fails:** retried via the outbox; the Observation and its still remain visible.
- **Size limit hit:** clip is stopped early, uploaded as-is, logged.
- **Pan-tilt move in progress:** clip not started; detection Observation still sent with still (Requirement 1.7).
- **Device unassigned after recording starts:** `ClipRecorder.stop()` is called by the driver's `stop()`; ongoing ffmpeg is terminated; temp file deleted (Requirement 8.4).
- **403 on clip play route:** returned when the caller has no environment access.
- **404 on clip play route:** returned when no available clip with that id exists in that environment.

## Testing Strategy

**Database** (`POSTGRES_TEST_DATABASE_URL` required):
- `app.link_clip_to_observation` links successfully for an observation and clip in the same World assigned to the same Gateway; refuses for a clip in another World; refuses a still-kind media item; refuses a non-available clip; refuses an observation from a different device.
- The observation `UPDATE` policy denies a non-gateway principal.
- The migration applies on a fresh database; the Down section restores the earlier state.
- `packages/postgres/MIGRATIONS.md` and `migrations.test.ts` are updated; existing tests pass.

**API** (`apps/api/src/camera-detections.test.ts`, `apps/api/src/camera-detections.integration.test.ts`):
- Clip upload: authenticated gateway returns `mediaId`; refused for bad token; refused for 413 on over-size body; correct S3 key form; `media_kind = 'clip'` and `status = 'available'` after upload.
- Link-clip: succeeds for a valid observation and clip; refused for a clip not in the World; refused for an observation from a different device.
- Clip play: member gets a signed URL; non-member gets 403; non-existent clip gets 404.
- `channelEntry()` returns `clipUrl: null` when no clip is in `mediaIds`; returns a URL when one is.

**Gateway** (`packages/gateway/test_animates_gateway.py`):
- `ClipRecorder.detection()` starts ffmpeg on first call, extends `_end_at` on second call, does not exceed 5 × `clip_seconds`.
- `ClipRecorder` does not start when pan-tilt hold is active.
- `upload_clip_for_device()` sends a `video/mp4` POST and returns the `mediaId`.
- `link_clip_to_observation()` sends the right route with the right query param.
- The settings command accepts `clipSeconds` and `maxClipMegabytes` within range and refuses out-of-range values.

**Mission Control** (`apps/mission-control/src/`):
- `ClipPlayer` renders a `<video>` after the link is fetched; shows "Play" before the fetch.
- Channel entry with `clipUrl` renders the player; one without does not.
- Device observation card with `clipUrl` renders the player.

**Live check** (Group 3, owner only):
- Confirm on the deck camera that a nightly visitor triggers a Clip_Recording.
- Verify the clip appears on the device page below the detection still.
- Verify the clip appears in the Daily Episode assembled the following morning.
- Verify a Mate can share the clip in the Channel and it plays inline.
