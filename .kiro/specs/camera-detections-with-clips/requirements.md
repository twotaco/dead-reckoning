# Requirements Document

## Introduction

Camera detections with clips adds a short video clip to each detection event a network camera sends. Today the Gateway already reports every detection—motion, person, line crossing, intrusion, tampering, and the camera's own smart events—as an Observation with a still of the moment. This story adds the clip. When a detection starts, the Gateway records a short segment from the camera's sub-stream without re-encoding, and uploads it to the World's private storage with a reference to the detection Observation. A detection that fires while a clip is already recording extends that recording instead of starting a second one. The maker can play the clip from the device page and from any Channel message that includes it. An agent connection with read access can see which Observations carry clips and get a signed URL for each. Mates keep perceiving the still, not the clip; a Mate can choose to share a clip in the Channel the way it shares a picture. Because the clip is stored as `clip` media for the World and day, the Daily Episode assembler already picks it up with no further work.

This story builds on, and does not redefine:

- **Home gateway** and **Steer gateway cameras**: the Gateway, its driver contract, the `rtsp-onvif` protocol, and the existing detection-event and still paths. Nothing in those stories changes.
- **A board's voice and sense of motion**: `media_kind` and the `media_object` table schema, which already includes `clip` and `video/mp4` values.
- **Daily episodes**: the assembler and daily-job already handle `clip` media. No change is needed there.

## Glossary

- **Detection**: a camera event the Gateway reports as an Observation—today `IsMotion` and other ONVIF topics; the same path that fires this story's clip also fires for any event the `detections()` parser recognises.
- **Clip**: a short MP4 video segment recorded from the camera's RTSP sub-stream without re-encoding, stored as `media_kind = 'clip'` in `app.media_object`.
- **Clip_Recording**: an in-progress ffmpeg capture that belongs to exactly one detection Observation; a new detection fires while one is open extends its duration instead of starting a second one.
- **Clip_Seconds**: how long a Clip_Recording runs in seconds, measured from the first detection; a device-level Protocol_Setting, 10 to 300, default 10.
- **Clip_Stream_Path**: the RTSP sub-stream path used for clip recording; a Protocol_Setting with no range restriction, default `stream2`. Distinct from the main `stream_path` used for stills.
- **Max_Clip_Megabytes**: the size cap for one clip in megabytes, a Protocol_Setting, 1 to 100, default 10. A clip that reaches this limit is stopped early and uploaded as-is.
- **Clip_Megabytes_Per_Day**: the total bytes of clips the Gateway may upload per camera per calendar day, a Protocol_Setting, 0 to 2000, default 200. When 0, clip recording is disabled.
- **Clip_Player**: an HTML `<video>` element that plays a clip through a time-limited signed URL. The same pattern the existing episode player uses.

## Requirements

### Requirement 1: Record a clip when a detection starts

**User Story:** As an owner, I want a clip recorded every time my camera detects something, so that I can see what actually happened, not just a still of the first moment.

#### Acceptance Criteria

1. WHEN a detection fires and no Clip_Recording is open for that camera, THE Gateway SHALL start a Clip_Recording for that camera at once, unless the daily Clip_Megabytes_Per_Day budget for that camera has already been reached, in which case the detection is still reported with its still but no clip is started.
2. THE Clip_Recording SHALL be recorded with ffmpeg from the camera's Clip_Stream_Path with its video copied unchanged (`-c:v copy`, no re-encoding), and its sound re-encoded to AAC (`-c:a aac`), since a camera's G.711 sound can't be stored in an MP4 as it is.
3. THE Clip_Recording SHALL run for Clip_Seconds, measured from when it starts.
4. IF a detection fires while a Clip_Recording is already open for that camera, THEN THE Gateway SHALL extend the recording end to Clip_Seconds from that new detection's time, up to 5 × Clip_Seconds from the first detection; a new Clip_Recording is not started.
5. WHEN a Clip_Recording reaches Max_Clip_Megabytes before its time expires, THE Gateway SHALL stop it at once and upload what it has, noting the size limit in its log.
6. THE Clip_Recording SHALL be stored temporarily in the Gateway's working directory. The Gateway SHALL keep the temp file and retry the upload with the growing-delay outbox for up to 6 hours after recording finishes; after 6 hours without a successful upload, it SHALL delete the temp file and log a warning. Daily budget is not deducted for failed uploads.
7. THE Gateway SHALL never start a Clip_Recording while a pan-tilt move is in progress for that camera, because the camera is not yet settled; the detection is still reported with its still.
8. WHEN the Clip_Megabytes_Per_Day budget for a camera is reached, THE Gateway SHALL log a one-per-day message and skip further clips for that camera until the next calendar day.
9. THE clip's `captured_at` SHALL be set to the time ffmpeg was launched, not the time of upload; readers SHOULD note that the clip may start 1–3 seconds after the detection timestamp in `app.observation.created_at`, due to ffmpeg RTSP connection time.

### Requirement 2: Link the clip to its Observation

**User Story:** As an owner, I want each clip attached to the detection it belongs to, so that I can play it from the same place I see the detection.

#### Acceptance Criteria

1. WHEN a Clip_Recording uploads successfully, THE Gateway SHALL pass the detection Observation's `id` as a query parameter to the clip upload endpoint, so the clip's `media_object` row records the Observation it belongs to.
2. THE detection Observation SHALL be sent immediately when the detection fires, with the still; the clip upload follows after recording finishes. The Observation is never modified after it is written.
3. THE clip upload endpoint SHALL verify that the Observation belongs to the same device as the uploading Gateway principal before recording `observation_id`; it SHALL refuse with 403 if it does not.
4. THE clip upload endpoint SHALL refuse to record `observation_id` for a media item that is not of `media_kind = 'clip'` or that belongs to a different World.
5. WHEN the clip upload fails (network, server error), THE Gateway SHALL retry with the growing-delay outbox as described in Requirement 1.6, and log a warning but not fail the detection.

### Requirement 3: Upload the clip to private storage

**User Story:** As an owner, I want clips stored privately with a size cap, so that my storage stays bounded and no clip's file is public. A clip is only ever played through a short-lived link (Requirements 4 and 9).

#### Acceptance Criteria

1. THE Gateway SHALL upload a finished Clip_Recording as `video/mp4` to `POST /api/gateway/devices/:deviceId/clips?observationId=:observationId`, which the Gateway calls the same way it calls the stills endpoint.
2. THE endpoint SHALL store the clip in the World's private evidence bucket under a server-generated key in the form `org/{org}/env/{env}/clips/{mediaId}.mp4`, never under a key the client supplies.
3. THE endpoint SHALL register the clip in `app.media_object` with `media_kind = 'clip'`, `mime_type = 'video/mp4'`, `status = 'available'`, `observation_id` set to the given Observation, and the World's `organization_id` and `environment_id`.
4. THE endpoint SHALL enforce a maximum body size of Max_Clip_Megabytes × 1 048 576 bytes at the HTTP layer; a request over that limit is refused with 413.
5. THE endpoint SHALL be authenticated with the Gateway's token and the same `media_upload` operation that the stills endpoint uses.

### Requirement 4: Play a clip

**User Story:** As an owner or member, I want to play a clip from the device page and from any Channel message that shows it, so that I can see the footage without leaving Animates.

#### Acceptance Criteria

1. THE API SHALL provide a clip play route, `GET /api/worlds/:environmentId/clips/:clipId`, that returns a time-limited signed URL for the clip's S3 object when the caller has environment access.
2. THE signed URL SHALL be valid for 5 minutes (the same as the episode video URL).
3. FROM the device page, WHEN an Observation has a clip, THE owner SHALL see a Clip_Player below the still for that Observation.
4. FROM the Channel, WHEN a message carries a clip (via its `mediaIds`), THE Clip_Player SHALL be shown inline in the message, in the same position as a picture.
5. THE Clip_Player SHALL be an HTML `<video>` element that requests the signed URL on demand (not on page load), loads it via the same fetch-and-proxy pattern the episode player uses, and respects `prefers-reduced-motion` for its play/pause control.
6. THE Clip_Player SHALL never autoplay; the maker or member taps or clicks to play.
7. A MEMBER or OWNER calling the clip play route SHALL receive the signed URL. A caller without environment access SHALL receive 404 ("World not found"), as on every other member route, so a non-member cannot tell whether the World exists. A visitor plays a clip on a public line through the public World's own route instead (Requirement 9).

### Requirement 5: Share a clip in the Channel

**User Story:** As a Mate, I want to share a clip with the crew the same way I share a picture, so that everyone can see the footage.

#### Acceptance Criteria

1. WHEN a Mate sends a Channel message that includes a clip's `mediaId` in its message's `mediaIds` field, THE Channel SHALL store and return that mediaId as it does for a still.
2. A CHANNEL entry that carries a clip SHALL show the Clip_Player in the same position as a picture, using the same inline sizing.
3. MATES SHALL continue to perceive the still of a detection, not the clip; the clip's mediaId does not reach a Mate's perception unless the Mate explicitly includes it in a message it sends.
4. THE channel-work module's character prompt SHALL list the clip's mediaId alongside the still's when both are associated with the detection's Observation (the still via `observation.media_ids`, the clip via `media_object.observation_id`), so a Mate can choose to share it. THE Demo_Set SHALL run three times and pass before this requirement is marked done in deploy.
5. WHEN a detection's clip becomes available, THE member's Channel SHALL play it on the line the Mate whose Body took it said citing that detection, in the same position as a clip the Mate shared, unless that line already carries a clip. IT SHALL be found when the Channel is read, so a clip that arrives after its line still plays there, and the stored line, what any Mate is given, and the public Channel's lines stay as they are; a visitor plays it on a public line as Requirement 9 says. A detection that no line of that Mate cites keeps its clip on the device page.

### Requirement 6: Agent connections can list clips

**User Story:** As an agent, I want to know which Observations have clips and get a URL for each, so that I can read and report on what the camera captured.

#### Acceptance Criteria

1. WHEN `read_events_since` returns an Observation event that has a clip, THE clip's `mediaId` SHALL appear in the event's `mediaIds` list (found by querying `app.media_object WHERE observation_id = obs_id AND media_kind = 'clip' AND status = 'available'`).
2. WHEN an agent connection has the `see_pictures` permission and reads an Observation event with a clip, THE response SHALL include a signed URL for the clip, alongside any still URL, using the same `clips` route.
3. AN agent connection with `read_channel` permission but without `see_pictures` SHALL receive the `mediaId` in the event but no URL.

### Requirement 7: Clip settings live with the device's protocol

**User Story:** As an owner, I want to change how long my camera records per detection, so that clips are as long as I need and no longer.

#### Acceptance Criteria

1. `clipSeconds` SHALL be a Protocol_Setting on `rtsp-onvif`, with a range of 10 to 300, a default of 10, and a unit of `seconds`.
2. `maxClipMegabytes` SHALL be a Protocol_Setting on `rtsp-onvif`, with a range of 1 to 100, a default of 10, and a unit of `megabytes`.
3. `clipStreamPath` SHALL be a Protocol_Setting on `rtsp-onvif`, with no range restriction (any non-empty string), a default of `stream2`, and a unit of `path`. The Gateway records clips from this sub-stream path, not from the main `stream_path` used for stills.
4. `clipMegabytesPerDay` SHALL be a Protocol_Setting on `rtsp-onvif`, with a range of 0 to 2000, a default of 200, and a unit of `megabytes`. When set to 0, no clips are recorded.
5. THE Gateway's `settings` command SHALL let the owner set `clipSeconds`, `maxClipMegabytes`, `clipStreamPath`, and `clipMegabytesPerDay` for a device within their allowed values, as it does for `stillMinutes` and `episodeGapSeconds`.
6. THE `GET /api/gateway/devices` response SHALL include `clipSeconds`, `maxClipMegabytes`, `clipStreamPath`, and `clipMegabytesPerDay` for each camera device.
7. A REGISTRY entry MAY override the defaults for its model, within the allowed ranges.

### Requirement 8: Gateway resilience

**User Story:** As an owner, I want clips to upload reliably even when Animates is briefly unreachable, so that I don't lose footage.

#### Acceptance Criteria

1. WHEN Animates is unreachable after recording finishes, THE Gateway SHALL retry the clip upload with the growing-delay outbox it uses for other requests, keeping the temp file for up to 6 hours before giving up and deleting it.
2. WHEN a device is not reachable or its still check has not passed, THE Gateway SHALL not attempt to record a clip for it.
3. ONE failing device's clip recording SHALL never stop other devices' clips or detections.
4. THE Gateway SHALL never upload a clip for a device that has since been unassigned from it.

### Requirement 9: A visitor plays a clip on a public line

Added by the owner on 30 November 2026. A visitor to a public Channel saw a broken picture where a Mate had shared a clip, because the public Channel did not know the media was a clip. A clip follows the same rule as a picture: a visitor sees it only on a line they can already see.

**User Story:** As a visitor to a World whose Channel is public, I want to play a clip a Mate shared on a public line, so that I see the same footage the members see on that line.

#### Acceptance Criteria

1. THE public Channel, in the World view and in its earlier-lines page, SHALL show a clip in the Clip_Player on a public line that carries it, and SHALL play a detection's clip on a public Mate line as Requirement 5.5 says, in the same position as for a member. A clip SHALL never be shown as a picture.
2. THE public API SHALL provide `GET /api/world/clips/:clipId`, which returns a time-limited signed URL for the clip, valid for 5 minutes, with the seconds before its first frame, as the members' route does.
3. THE route SHALL give the link only for an available clip that a public line shows: one in the `mediaIds` of a line at or after the Channel's public time, or the newest available clip of a detection that a Mate line at or after that time cites, when that Mate's Body took it and the sense is not hidden or switched off by the owner.
4. FOR any other clip, any clip while the Channel is private, or any id that is not a clip, THE route SHALL answer 404 "Not found.", the same as for a still a visitor may not see, so a visitor cannot tell a hidden clip from a missing one.
5. THE clip's file SHALL stay in the World's private storage; the visitor gets only the short-lived link, and only when they press play.
6. WHEN the owner makes the Channel private or moves its public time later, THE route SHALL stop giving links for the clips of the lines no longer public, on the next request.
