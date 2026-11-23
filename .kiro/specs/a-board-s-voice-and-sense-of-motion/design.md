# Design Document: A Board's Voice and Sense of Motion

## Overview

Two things are new in kind: audio going out to a board and audio coming in from one, both through a Speech_Service. Everything else reuses a path that already exists: parts reported by a board, registry capabilities with triggers and a default-off switch, an action the board claims and runs, and an Observation that reaches one Mate.

```text
OUT    Mate posts a line ──▶ pending work "speak" ──▶ checks (switch, quiet hours, own board)
                                                           │
                                         Speech_Service: text ──▶ audio (PCM)  ──▶ private storage
                                                           │
                                            Speak_Action queued (approved, expires in 10 min)
                                                           │
                          board claims ──▶ fetches audio ──▶ plays it ──▶ reports sent / not_sent

IN     button held (or "always") ──▶ board records ≤ 15 s ──▶ POST audio
                                                           │
                       Listen_Switch checked ──▶ Speech_Service: audio ──▶ text (audio dropped)
                                                           │
                         Observation "transcript" from the Mate's own device ──▶ Perception to that Mate

MOTION board reads accelerometer ──▶ classifies knock / tip / lift / carry ──▶ Observation (event trigger)
```

The story changes six places:

1. **The registry** gains two Device Models (the Voice_Part and the Motion_Part) and one flag on an Action_Entry, `mate: false`.
2. **The database** gains one column of voice settings on an installed device, one function that queues a Speak_Action outside the one-open rule, one function the owner uses to change the settings, and an `audio` media kind and a `speak` work kind.
3. **The server** gains a Speech_Service with two calls, a worker handler that turns a posted line into a Speak_Action, a route a board sends a recording to, and two small board routes (fetch audio, read settings).
4. **The board program** gains an audio finder, a speak handler, a listener, an accelerometer reader and a light driver.
5. **The web app** gains a few fields on the device card.
6. **The Channel** is given the new capabilities through the registry entry as it is given any others.

Movement, approval, the Gateway and every row-level security policy are untouched.

## What already exists

| Piece | Where | What this story does with it |
|---|---|---|
| Parts a board reports, matched to registry models by rules | `find_i2c`, `find_usb`, `inventory`, `rules_for`, `part` in `packages/device-agent/animates_agent.py`; `catalog.device_model.recognition` rules; `apps/api/src/controllers.ts` (`/api/controller/inventory`, `/api/controller/recognition`) | The Motion_Part is found by `find_i2c` with its I2C addresses in its rule. The Voice_Part needs one new finder, `find_audio`, beside it. |
| Capabilities with an event trigger, on unless the owner turns them off | `TriggerDeclaration`, `evaluateTrigger` in `packages/application/src/channel.ts`; `app.installed_device.trigger_settings` (`...011_bodies.sql`) | The four motion senses and the button declare `{"trigger":{"kind":"event"}}`. Unchanged code. |
| A capability that starts off | A definition's `sensitive` flag and `owner_enabled` (`...057_tuya_cloud_gateway.sql`), `app.set_capability_switch` | The listen capability is `sensitive`. The Speak_Switch and Listen_Switch are those switches. |
| An action in a registry entry | The Action_Entry (`action` object) and `catalog.check_action_entries` in `...059_general_actions.sql`; `ActionRunner.run` and `handlers` in the board program; `app.claim_device_action`, `app.finish_device_action` (`...019`) | Speak and lights are Action_Entries. The board gets two handlers, as `take-picture` was added. |
| One open action per device | `action_record_one_open_per_device_idx` (`...019`) | Rebuilt so a Speak_Action is not counted. |
| What happens when an action finishes | The `action_outcome` job in `apps/api/src/channel-work.ts` | Returns early for a Speak_Action, as it does for a movement sequence. |
| The board posts a picture and an Observation | `take_still`, `upload_still`, `ObservationSender`, `/api/controller/stills` (`MAX_STILL_BYTES`), `/api/controller/observations` | Motion_Events and Heard_Lines use the Observation route. A recording uses a new route shaped like the stills route. |
| Posting a Mate's line | `PgChannelRepository.post` in `packages/postgres/src/channel-repository.ts` | The worker handler for `speak` is queued from the place a Mate's line is posted. |
| Pending work with kinds | `app.pending_work`, kind check (latest in `...059`), the handler table in `apps/api/src/channel-work.ts` | Adds the kind `speak`. |
| A reading reaching one Mate as a Perception | `receiversOf`, `perceptionOfMessage`, the reading path in `apps/api/src/perceptions.ts` and `channel-work.ts` | A transcript Observation takes the reading path. A Heard_Line is shown to the Mate as `told`. |
| Polly | `packages/episodes/src/voice.ts` (`synthesizeLine`, generative engine) and the `polly:SynthesizeSpeech` permission in `infra/aws/bootstrap.sh` | The same service is used for a Mate's line, asking for raw audio instead of MP3. |
| Gemini on Vertex, signed in without a key | `apps/api/src/vertex-channel.ts`, `googleTokens` in `apps/api/src/vertex-portraits.ts` | Transcription uses the same sign-in and project. |
| Private storage for evidence | S3 (`EVIDENCE_BUCKET`, `S3Client` in `apps/api/src/server.ts`), `app.media_object` with `media_kind` and `mime_type` (`...009_media_and_episodes.sql`) | Speech audio goes under a `speech/` prefix. Kept recordings are `audio` media. |
| The World's time zone | `app.environment.time_zone` (`...009`) | Quiet_Hours are read in it. |
| Owner settings on a device | `PUT /api/worlds/:environmentId/devices/:providerId/...` routes, `TryPanel` and the device card in `apps/mission-control/src/MakerPages.tsx` | A few fields are added. |
| A Mate's description of how it talks | `profile.voice` (text) in `app.mate.profile`, read in `apps/api/src/channel-work.ts` | Not used for sound. A new `profile.speechVoice` holds the voice name. |
| Install on a board | `packages/device-agent/install.sh` | Gains a note when `aplay` is missing and the new module in its download list. It does not change the kernel or `config.txt`; those steps are the owner's (task 7). |

## The registry entries

### The Voice_Part (`respeaker-2mics-hat-v2`)

```json
[
  {"name": "respeaker.speaker.speak", "kind": "physical_action", "summary": "Say a line aloud.",
   "action": {"label": "saying a line aloud", "does": "Plays one spoken line through the board's speaker.",
              "do": "speak", "settings": {}, "returns": "nothing", "mate": false}},
  {"name": "respeaker.microphone.transcript", "kind": "read", "sensitive": true,
   "summary": "What a person said to the board, as words made from a short recording.",
   "trigger": {"kind": "event", "summary": "Someone spoke to the board."}},
  {"name": "respeaker.button.press", "kind": "read", "summary": "The board's button was pressed."},
  {"name": "respeaker.leds.show", "kind": "physical_action", "summary": "Show a colour on the board's lights.",
   "action": {"label": "showing a colour", "does": "Lights the board's LEDs in one colour for a few seconds.",
              "do": "show-light",
              "settings": {"colour": {"type": "choice", "label": "Colour", "choices": ["listening", "speaking"], "default": "listening"}},
              "returns": "nothing", "mate": false}}
]
```

- The Speak_Action is not proposed by a Mate, so `mate: false` on its entry is right: the Mate does not decide to "say a line"; it posts one. Marking it not for a Mate keeps it out of the Mate's list of actions (Requirement 1.8). The system queues it (Requirement 2.1).
- The button is a sense in its own right, with no trigger: a press is recorded as a reading and wakes no one, because the transcript that follows it is what wakes the Mate. Hold_To_Talk reads it on the board.
- Listen has no action. Whether a board listens is the Listen_Switch, which is `owner_enabled` on the transcript capability, and the Listening_Mode, which is a voice setting.

### The Motion_Part (`adxl345`)

Rule: `{"via":"i2c","match":{"i2cAddresses":[83,29]}}` (0x53, or 0x1D when its address pin is high).

```json
[
  {"name": "i2c.event.knocked", "kind": "read", "summary": "The board was knocked.", "trigger": {"kind": "event", "summary": "Knocked."}},
  {"name": "i2c.event.tipped",  "kind": "read", "summary": "The board was tipped over.", "trigger": {"kind": "event", "summary": "Tipped."}},
  {"name": "i2c.event.lifted",  "kind": "read", "summary": "The board was lifted.", "trigger": {"kind": "event", "summary": "Lifted."}},
  {"name": "i2c.event.carried", "kind": "read", "summary": "The board was carried.", "trigger": {"kind": "event", "summary": "Carried."}}
]
```

No other registered I2C model uses 0x53 or 0x1D (`find_i2c` matches by address; the BME280 and BMP280 use 118 and 119). The Seeed page names no address for the codec, so the codec is not matched by I2C: `find_audio` finds the HAT by its sound card, `seeed2micvoicec`.

### Mate-facing wording

The registry's `summary` and `does` are all the Channel gives a Mate. The transcript capability's summary says "made from a short recording" so the Mate knows it may be wrong (Requirement 8.5). A motion summary says what the board measured, not who did it.

### The Action_Entry flag

`catalog.check_action_entries` (in `...059`) gains one rule: `mate`, when present, must be a boolean. The Channel's list of a Body's actions drops an action whose entry has `mate: false`. Try it's list keeps it. A definition without `mate` is unchanged, so every existing entry works as it does.

## The database

One new migration, `1762100000074_board_voice_and_motion.sql` (the spec first named 067; main took 067 to 073 before the build, so it is 074). Its header lists, for each function it replaces, the migration its last form came from. Its `-- Down Migration` restores each replaced function and constraint exactly, deletes `pending_work` rows of the new kind and removes what it added.

- **Two Device Models** and, for each installed device that already has such a part, an untested capability row, as `...022` did for find and dock. No existing device has these parts today, so the backfill is for correctness and is tested on a made-up one.
- **`app.installed_device.voice_settings jsonb`**, default `{}`, an object, holding `voice` is not here (the voice belongs to a Mate), only: `quietFrom` and `quietTo` as `HH:MM`, `listening` as `button` or `always`, and `keepAudio` as a boolean. A check constraint refuses any other key or value.
- **`app.set_voice_settings(environment, provider, settings)`**, run as the signed-in owner, checks the role and that the device belongs to the World, validates the keys, and writes the column. Cancelling queued lines is `set_capability_switch`'s job, below. Granted to `dead_reckoning_runtime` as the other owner functions are.
- **`app.set_capability_switch`** (latest form in `...057`) is extended to cancel unclaimed Speak_Actions of the device when the speak capability is switched off. This is Requirement 3.6. Its arguments and refusals are otherwise as before.
- **`action_record_one_open_per_device_idx`** is dropped and made again with `AND coalesce(command->>'action', '') <> 'speak'` added to its condition, so a spoken line never blocks a run (Requirement 2.9). The Down section makes the original index again. This needs no row-level security change.
- **`app.queue_speech(environment, mate, provider, body_len, audio_key)`** inserts an `action_record` that is already approved, `requested_by` `mate`, with the command `{"action":"speak","audio":"<key>","bytes":n}` and `expires_at` ten minutes ahead. It refuses when the device's speak capability is not working or the Speak_Switch is off, so the database holds the rule and the worker cannot get round it. Execute is granted to the runtime role.
- **`pending_work` kinds** gain `speak`.
- **`app.media_object`** gains `audio` as a `media_kind` and `audio/L16` as a `mime_type` (the checks now allow `still`, `clip` and `audio`). The agent read tools filter on `still` (`...039`), so a kept recording does not appear in them. Task 1 confirms the Daily Episode code (`packages/episodes`) selects only `clip` and `still`.
- **`app.set_mate_voice`** is not added: the voice is `profile.speechVoice`, set through the Mate's existing edit path, validated against the Speech_Service's list in the API (Requirement 3.4).

No table is added, no grant is added on a table, and no policy is changed. The one new column rides on `app.installed_device`'s existing policies.

## The Speech_Service

A small interface in `packages/application/src/speech.ts`, so tests can use a stand-in:

```ts
export type SpeechService = {
  voices(): readonly string[];
  /** Raw 16-bit mono PCM at 16 kHz, or null if it could not be made. */
  synthesize(text: string, voice: string): Promise<Uint8Array | null>;
  /** The words in a recording of raw 16-bit mono PCM at 16 kHz, or null if there were none or it failed. */
  transcribe(audio: Uint8Array): Promise<string | null>;
};
```

- **Synthesis** is Amazon Polly's generative engine with `OutputFormat: "pcm"` and `SampleRate: "16000"`. The board plays it as is, so a Pi Zero decodes nothing. The `polly:SynthesizeSpeech` permission already exists. The voices list is a short fixed list of generative English voices, starting with the three the Daily Episodes already use (Matthew, Amy, Stephen); the default is Matthew.
- **Transcription** is Gemini on Vertex, called with the same project and sign-in as the Channel (`vertex-channel.ts`). One request with the audio as inline data and a fixed instruction: return the words spoken, in the language spoken, and nothing else; return nothing if there is no speech. See Decision 2.
- Both are used from the worker and route, never from the board. Neither logs text or audio.

## Speaking a line

1. Where a Mate's line is posted (the Mate's own turn in `apps/api/src/channel-work.ts`), after the post succeeds, one `speak` work item is queued with the message id and a dedupe key `speak:<messageId>`. A failure to queue never fails the post.
2. The `speak` handler loads the line and its Mate's Body. It does nothing unless: the sender is a Mate; its device has a speak capability that is working and enabled; and the current time in the World's time zone is outside Quiet_Hours.
3. It cleans the text (Requirement 2.5, 2.6): strips markup and links, cuts to the last sentence end within 400 characters, and stops if no words remain.
4. It asks the Speech_Service for the audio in the Mate's voice, writes it to private storage under `speech/<environmentId>/<actionKey>.pcm`, and calls `app.queue_speech`.
5. A failure at any step is logged without the text, and the line stays only in the Channel.
6. The board claims the action through the existing `/api/controller/actions/claim`, fetches the audio from a new authenticated route, `GET /api/controller/speech/:key`, which serves only an unfinished, unexpired Speak_Action of that board, and plays it with `aplay -t raw -f S16_LE -r 16000 -c 1`.
7. When the action finishes or expires, a sweep in the same worker deletes the audio (Requirement 2.8). The expiry rule is the action's `expires_at`, which `claim` already honours.

A line is never spoken twice: `speak:<messageId>` is the dedupe key and an action is claimed at most once.

## Listening

The board reads its settings from a new `GET /api/controller/voice-settings`, shaped like the existing `GET /api/controller/movement-capability`. It returns the Speak_Switch, the Listen_Switch, `listening`, `keepAudio` and Quiet_Hours, and the board polls it every thirty seconds and after each claim. Offline, the board uses the last answer for speaking and treats listening as off (the safe default).

- **The button** is read on GPIO 17. Each press is sent as a `respeaker.button.press` reading. Reading the button needs no switch, since a press is not a recording.
- **Hold_To_Talk:** while the Listen_Switch is on and the button is down, the agent runs `arecord -t raw -f S16_LE -r 16000 -c 1 -D plughw:<card>,0` and stops when it is released or after 15 seconds. It never starts the recorder otherwise.
- **Always:** with the Listening_Mode `always` the agent reads frames, keeps a short ring of the last half second, and starts a phrase when the loudness rises above a threshold over a calibrated floor. It ends the phrase after 1.5 seconds of quiet or at 15 seconds. This is a plain loudness test on the board, with no speech recognition. It is the part most likely to need tuning on the real board (task 7).
- **Not while speaking:** the agent holds a lock while it plays a Speak_Action and for one second after, and does not start a recorder in that time (Requirement 4.5).
- **Sending:** the recording is posted to a new route, `POST /api/controller/audio`, with content type `audio/L16;rate=16000`, in the same shape as the stills route and with a body limit of 15 seconds of audio (480,000 bytes). The route checks the Listen_Switch at that moment (Requirement 4.6), refuses otherwise with a plain message, and answers 202.
- **The route does the rest in the request's own work item:** it hands the bytes to a `perceive`-style flow in memory, and the audio is not written anywhere unless Keep_Audio is on. It transcribes with the Speech_Service; if there are words it posts one Observation (`observationType` and `fact.capability` `respeaker.microphone.transcript`, `fact.summary` the words, `fact.seconds`, `fact.madeBy` `speech-service`) through the existing observation path, so `evaluateTrigger` fires it for that Mate only, and the existing reading path delivers it as `told`.
- The route returns before the transcript is ready. Holding the audio in memory while the transcription runs is bounded: one recording at a time per board, and a board with a recording in progress gets 429 for a second.

The audio is not queued in the database. If the server restarts mid-transcription, that one recording is lost, which is the honest outcome. See Decision 3.

## Motion

On the board, a reader polls the ADXL345 at 100 Hz in its 10-bit mode, ±4 g, through the existing `I2C` class, with its own driver added to `I2C_DRIVERS` so `find_i2c` can identify it (device ID register 0x00 reads 0xE5) and check it.

- **Knocked:** the magnitude's change between samples is above 1.5 g within 50 ms.
- **Tipped:** the gravity direction, from a one-second average, is more than 45 degrees from the direction at the last still moment, and stays so for a second.
- **Lifted:** the vertical component changes by more than 0.15 g for at least half a second while the tilt stays within 15 degrees.
- **Carried:** the magnitude's variation stays above a floor for three seconds.

Each threshold is a named constant in one place with a comment, to be tuned on the real board. Each kind is rate-limited to one a ten seconds. The reader is told by the Roomba code when a run starts and ends, and by the speaker when it plays, and discards events from three seconds after either (Requirement 6.5): the Roomba's wheels and the speaker's bass both shake the board. A suppressed event is not sent later.

Each Motion_Event is sent through the existing `ObservationSender` with `fact.capability` the event's name, `fact.summary` a plain sentence ("The board was knocked."), `fact.peakG` and `fact.ms`. It carries no cause.

## The lights

The board writes APA102 frames to `/dev/spidev0.0`: a start frame, three LED frames and an end frame. A small `Lights` class holds the current colour and sets it only when it changes. The agent sets "listening" while a recorder runs and "speaking" while it plays, then clears. The `show-light` handler (the owner's Try it) shows a colour for three seconds and finishes `sent`/`successful` when the write succeeded. SPI must be enabled by the owner (task 7); without it the writes fail and the lights capability shows as not working.

## The board program

`ActionRunner.handlers` gains `speak` and `show-light`, beside `take-picture`. A new module `packages/device-agent/voice_and_motion.py` holds `find_audio`, `Speaker`, `Listener`, `MotionReader` and `Lights`, so `animates_agent.py` gains only the wiring, as Safe Return Home's modules did. It is listed in `install.sh` and in the agent's module route, as the Safe Return Home modules are (`/api/controller/agent/:name`). Everything in it starts only when the matching part is present. A board with no Voice_Part or Motion_Part runs none of it.

`find_audio` parses the output of `aplay -l` for the card `seeed2micvoicec` and returns one `part("audio", ...)` with checks (Requirement 9). The registry rule for the Voice_Part is `{"via":"audio","match":{"soundCard":"seeed2micvoicec"}}`; `recognition` passes `match` through unchanged, as it does `i2cAddresses`.

The agent uses only the Python standard library and the command-line tools `aplay` and `arecord` (package `alsa-utils`). The accelerometer needs no `i2c-tools`, since `I2C` reads the bus directly. The button is read by `gpiomon` from `gpiod`, or by the kernel's GPIO character device through `ioctl` if `gpiomon` is absent; which one works on this board is to check.

## The checks

| Capability | Check | Passes when |
|---|---|---|
| `respeaker.speaker.speak` | plays a one-second fixed tone through `aplay` | `aplay` exits 0; says "played", not "heard" |
| `respeaker.microphone.transcript` | `arecord` for one second, only if the Listen_Switch is on | at least 90% of the expected bytes arrive; otherwise "turned off by the owner" and nothing changes |
| `respeaker.button.press` | reads GPIO 17 | the read succeeds |
| `respeaker.leds.show` | writes one frame | the write succeeds |
| `i2c.event.*` | reads the accelerometer at rest, once | total acceleration is within 0.8 to 1.2 g |

They use `part(..., checks=[check(...)])`, so the existing path (`apply_device_checks`, `...063`) marks each capability working or not working directly, and a check that could not reach the device changes nothing (Requirement 9.7). A check that fails for the owner's own switch is "not run", not a failure.

## The web app

On a board's card, in the existing capability list and settings area (`MakerPages.tsx`), only for a board that has the part:

- The speak switch and listen switch show as every capability switch does. The listen switch's help says what it does in one sentence.
- A small **Voice and hearing** block: quiet hours (two time fields, saved together), the listening mode (a choice, shown only when the listen switch is on), and "Keep recordings" (off by default, with one sentence on what it keeps).
- A Mate's voice is a choice from `voices()` on its Mate settings, where its other settings are.
- Try it offers the lights action with its two colours. It offers nothing for speak, since an action's settings are only numbers and choices and cannot carry a sentence; the owner checks the speaker with Check now, which plays a fixed tone.

The new fields call one route, `PUT /api/worlds/:environmentId/devices/:providerId/voice-settings`, which calls `app.set_voice_settings`.

## Error handling

| What fails | What happens |
|---|---|
| Speech_Service cannot make audio | The line stays in the Channel; no action is queued; one log line without the text |
| Audio expires before the board claims it | The action expires; the sweep deletes the file |
| Board has no speaker | The check shows not working; no Speak_Action is queued for it |
| Board cannot fetch the audio | `not_sent`, "Couldn't fetch the audio." on the card |
| `aplay` fails | `not_sent`, with its exit status |
| Transcription fails or finds no words | The recording is dropped; no Observation, no wake |
| Listen_Switch turned off while a recording is on its way | The route refuses it; the board discards it |
| Roomba running | Motion events are suppressed; a line waits for its turn on the board |
| Board offline | The action expires; nothing is replayed later |

## Decisions the epic did not settle

1. **Speaking a line is an action, but it needs neither a proposal nor an approval.** The epic says it is an action so that it uses the claim, run and report path. The Mate's line is the request and the owner's switch is the approval. The alternative, a Mate proposing each spoken line, would make a Mate speak twice for each thing it says. Recommendation: as written.
2. **Transcription runs on Gemini on Vertex, not Amazon Transcribe.** Transcribe's batch job needs a storage upload and a poll, which takes many seconds, and its streaming form needs a persistent connection from the web container. Gemini answers one short recording in one request, with the sign-in the Channel already uses. The cost is that audio leaves AWS for Google, which the owner should know, since the Channel's text already does. Recommendation: Gemini. The Speech_Service interface lets Transcribe replace it later.
3. **A recording in flight is not queued in the database.** The rule that all pending work lives in PostgreSQL protects work that has been decided. A recording that has not been kept is, by the owner's choice, not stored anywhere, so holding it only in memory while it is transcribed is the point. A restart loses at most one recording. Recommendation: as written.
4. **Hold_To_Talk works only once the owner turns the Listen_Switch on.** The epic says listening is off until the owner turns it on, and also says the button listens when held. Both are kept: the switch is the permission, and the button is the trigger. A button press with the switch off records nothing. Recommendation: as written.
5. **Voice and hearing settings are one column on the device, not a new table.** Three small values, written by one function. A table would need grants and policies for no gain.
6. **Spoken audio is deleted when the action ends**, even though the Channel line stays. Kept audio is only for a recording, and only if the owner turns it on.
7. **The lights are the owner's, not a Mate's.** The board lights them itself. A Mate being able to flash a colour is a separate, later story.

## Testing

- **Unit (TypeScript):** the line cleaner (markup, links, 400-character cut at a sentence end, no-words case); Quiet_Hours across midnight and in a time zone with a daylight change; the settings validator; a stand-in Speech_Service for the handler. Property: for any text and any span, the cleaner's output is at most 400 characters, ends at a sentence end or is whole, and is empty only when the input has no words.
- **Unit (Python, `packages/device-agent/test_voice_and_motion.py`):** `find_audio` on a captured `aplay -l` output with and without the card; each motion classifier on recorded sample sequences (a knock, a tip, a lift, a carry, a Roomba run, a quiet table); the rate limit; the suppression window; the loudness phrase finder on synthetic frames; the APA102 frame bytes; the handlers on a fake player that exits 0 and 1; and that no recorder starts when the Listen_Switch is off.
- **Database (with `POSTGRES_TEST_DATABASE_URL`):** `queue_speech` is refused with the switch off or the capability not working, and is accepted otherwise; a Speak_Action does not block, and is not blocked by, an open run, and a second open run is still refused; `set_voice_settings` refuses another World's device, a non-owner and a bad value; switching speak off cancels unclaimed Speak_Actions only; the `audio` media kind is accepted; the Down section restores the index and the constraints. Existing tenant-isolation and transaction-runner tests pass unchanged.
- **API:** a posted Mate line queues one `speak` item; a member's, a Director's and a card's line queue none; `POST /api/controller/audio` refuses with the Listen_Switch off, an oversize body, and a wrong content type, and with it on makes one Observation to the right Mate only and writes no storage with Keep_Audio off; an empty transcript wakes no one; `GET /api/controller/speech/:key` serves only that board's unexpired action; the `action_outcome` job posts nothing for a Speak_Action.
- **Scene eval:** one new scene, `hears-the-owner`, in `apps/api/scripts/scenes/`, in which a Heard_Line addressed to a Mate is answered by that Mate and not by a Mate with no ears, and one, `knocked-and-carried`, in which a Mate with a Motion_Event says only what was measured. These call models and are run only by the owner (task 7). The offline scene runner plays the same events through the same path without a model in the unit tests.
- **Not tested here:** that the HAT's driver builds on kernel 6.18, that the speaker plug fits, how loud anything is, how well the loudness phrase finder works in the cottage, and how good the transcripts are. These are the owner's live check.

## Replaced by A Mate knows its Body

A Mate knows its Body (`.kiro/specs/a-mate-knows-its-body/`) replaces Requirement 2.1 and 2.2 of this story: a Mate's Channel lines are no longer spoken. The speaker is an action the Mate chooses (Say_Aloud, its own words for the people near its Body), posted as its own line marked said aloud, and only such a line reaches the `speak` job, which otherwise works as built here. It also replaces the Heard_Line's wording in Requirement 5: what a Body heard reaches its Mate as a person near it speaking to it, from the sense entry's `reachesAs`, and counts as addressed. Everything else in this story stays as built.

## Build record (groups 1 to 6)

Built on 22 November 2026, on the branch `story/a-board-s-voice-and-sense-of-motion-build`. Group 7 is the owner's.

### Group 1: the database and the registry

- **Migration number.** `1762100000074_board_voice_and_motion.sql`, not 067: main took 067 to 073 before the build.
- **Replaced, each a copy of its latest form plus one change, and restored exactly by the Down section** (checked by comparing the function bodies after Down with their source migrations, in `board-voice.integration.test.ts`): `catalog.check_action_entries()` (072: `mate` must be true or false), `catalog.check_gateway_ways()` (068: a read may be marked `sensitive`), `app.try_device_action` (057) and the 14-argument `app.propose_device_action` (057), and the one-open index (022).
- **Deviation: two more functions replaced than the design named.** The design rebuilt only the index, but `app.propose_device_action` and `app.try_device_action` also refuse while *any* unfinished action exists, and a try or going home expires every unclaimed action. Without copies that leave Speak_Actions out, a waiting line would still have blocked a run (Requirement 2.9). Their copies also refuse a Mate's proposal of an entry with `mate: false` and a Try it of `speak`, so neither can be asked for from outside.
- **Deviation: `catalog.check_gateway_ways()` replaced.** Since 057 it refused `sensitive` on anything but a physical action, so the listen capability could not start Off (Requirement 1.5). One existing test row (`tuya-gateway.integration.test.ts`, "a sensitive read") is changed to check a flag that is not true or false; it is replaced by Requirement 1.5.
- **Deviation: `app.set_capability_switch` not replaced.** It already expires the switched capability's waiting, unclaimed actions, and so does `app.set_capability_use`, which is what the card calls today; a Speak_Action carries the speak capability's id, so switching speaking off cancels waiting lines with no change (Requirement 3.6, tested). Stopping a line that is playing is the board's, on its next settings read.
- **Generic markers in the registry, not names in code.** The speaker is "the capability whose entry does `speak`" and the microphones are "the read with `"heard": true`" (`app.voice_capability`), so a future board with other parts needs only a registry entry. The sound card name, the button's GPIO, the lights' SPI device and their count are in the Voice_Part's way (`match.soundCard` and `wiring`), so they are data that the owner's live check can correct.
- **No backfill.** Both models are new in this migration, so no installed device can have them yet.
- **Media.** `audio` and `audio/L16` are allowed. The Daily Episode read every media kind of an Observation (contrary to what the design assumed), so `episode-repository.ts` now selects only `still` and `clip`. A kept recording is linked from its Observation's fact (`keptAudioId`), not its `media_ids`, so nothing that shows an Observation's pictures meets it.
- **Also in this group:** `PgVoiceRepository` (`packages/postgres/src/voice-repository.ts`) for the new functions; `deviceActions.latest` leaves Speak_Actions out, so a line never shows as what a Body is doing; the two list tests that name every curated model or rule (`capability-verbs.integration.test.ts`, `gateway.integration.test.ts`) gain the two models (Requirement 1.1).

### Group 2: the Speech_Service and speaking a line

- **`packages/application/src/speech.ts`**: the `SpeechService` type, the voice list (Matthew, Amy, Stephen, Ruth, Danielle, Olivia; default Matthew), `cleanLine` and `spokenText` (links and markup out; at most 400 characters, cut after the last sentence end; with no sentence end in the first 400, the last whole word and an ellipsis, so the spoken text always ends as a sentence and is empty only with no words), `inQuietHours` (World's time zone, across midnight, an unknown zone read as UTC), and the storage keys.
- **`apps/api/src/speech-service.ts`** (`WorldSpeechService`): Polly's generative engine asked for `pcm` at 16000 Hz through a new `synthesizePcm` beside the episodes' `synthesizeLine` in `packages/episodes/src/voice.ts` (so the API takes no new dependency and the episodes' voices are untouched), and Gemini on Vertex with the Channel's sign-in (`googleTokens`), the recording sent as WAV with a fixed instruction. Transcription runs only with `GEMINI_GCP_PROJECT` and the new setting `TRANSCRIPTION_MODEL_ID`. Logs name only what failed.
- **Speaking**: after a Mate's line is posted (`postTurn`, which both the perceive and the mate turn paths use), one `speak` job keyed `speak:<messageId>` is queued only when the Mate's Body has a speak action; a failure to queue is logged and never touches the line. The handler checks the sender is a Mate whose own Body has a working speaker the owner has In use, that the line is under five minutes old (a backlog does not speak stale lines; not in the design), and that it is not quiet hours; makes the audio in the Mate's `profile.speechVoice` or the default; stores it under `org/<org>/env/<world>/speech/<audioId>.pcm`; and calls `app.queue_speech`. A refused queue deletes the audio. The same job, with `{sweep}`, deletes the audio once its action has finished, expired or been lost, looking again every five minutes, up to six times, while a board still has it.
- **Deviation: a Speak_Action's outcome is settled by the classifier, not taken from the board.** Classify outcomes from post-action evidence (merged after this spec) made the classifier the only judge, and a board's bare word is never an outcome. So the `action_outcome` job does not simply return for a Speak_Action: it settles it with the classifier (a line not sent is `failed`; see the owner's decision below for a played line), keeps the board's own words in the Device_Answer, deletes the audio, posts no Outcome_Line and wakes no Mate. This keeps Requirement 2.11 and 8.4 (never claimed as heard) and replaces the "outcome the board reported" wording of Requirement 2.10 and 8.3 with the classifier's.
- **Routes**: `GET /api/controller/voice-settings`, `GET /api/controller/speech/:actionId` (by the action's id rather than the audio key, so a board never names a storage key; served only for a Speak_Action this board claimed and has not finished), `PUT /api/worlds/:environmentId/devices/:providerId/voice-settings` (owner only; empty quiet hours clear them), and `speechVoice` on the existing `PATCH .../mates/:mateId`, checked against the list (null clears it).
- **A Mate is not given** an action whose entry says `mate: false` (`forMate` in `crewMember`), and the database refuses such a proposal (group 1).

### Group 3: listening and transcripts

- **`POST /api/controller/audio`** takes only `audio/L16;rate=16000` (a parser for `audio/L16`; any other type is 415, another rate 400), at most 480,000 bytes (larger is 413 before it is read), an even number of bytes, from a paired board whose Listen_Switch is on at that moment (`app.board_voice_settings`), and one recording per board at a time (a second while one is being heard is 429). It answers 202 and hears the recording after the reply.
- **What is heard** is transcribed in memory. With words, one Observation from the board's own device, `observationType` and `fact.capability` the board's heard read (`respeaker.microphone.transcript`), `fact.summary` "Heard, as the speech service made it out: "…"", `fact.words`, `fact.seconds` and `fact.madeBy: "speech-service"`, goes through the existing observation path, so the read's event trigger fires and only that device's Mate perceives it. With no words, or when the speech service fails, there is no Observation, nothing is written, and the log names only the step that failed.
- **A Heard_Line is `told`**: the observation job delivers a reading whose capability is marked `"heard": true` with `kind: "told"` and the source "someone <device> heard", still `from: "reading"`, so the Mate's own reading is in its scene.
- **Keep_Audio** on stores the raw PCM under `org/<org>/env/<world>/audio/<mediaId>.pcm` as `audio` media, and puts its id in the Observation's fact (`keptAudioId`, never given to the Mate). Its `media_ids` stay empty, so nothing that shows pictures meets it. No playback route for kept recordings is built: the requirement asks only that they are kept, with a picture's access rules.

### Group 4: the board program

- **`packages/device-agent/voice_and_motion.py`** (standard library, `aplay` and `arecord`): `find_audio` and `match_audio` (the sound card a rule's `match.soundCard` names, from `aplay -l`), `Speaker`, `Recorder`, `PhraseFinder`, `IoctlButton` and `GpiomonButton`, `Lights` (APA102 frames written to the SPI device), the ADXL345 driver, `MotionClassifier`, `MotionGate`, and `VoiceAndMotion`, which wires them into the agent. It is served and installed like the Safe Return Home modules (`DEVICE_AGENT_MODULES` in `server.ts`, the module list in `install.sh`), and the agent runs as before without it. The agent's version is now 0.5.0.
- **In `animates_agent.py`**, only wiring: the optional import; `find_audio` in the inventory's finders; the ADXL345 in `I2C_DRIVERS` (a driver may now give its own checks and say it is a motion sense, so `find_i2c` gained a branch, and the temperature drivers are unchanged); keys starting with `_` (which card, which bus) kept out of the inventory sent; `speak` and `show-light` in the handler table; motion held back while a movement verb runs; a line claimed during a Wi-Fi run handed to the speaker instead of refused as busy; and `VoiceAndMotion.update(found)` after each report. A board with neither part starts no thread.
- **A line plays in the speaker's own thread**, so a run never waits for it, and its result is reported without touching the action ledger (`keep_ledger=True`), so it cannot clear a running movement's entry.
- **Hardware facts are data, found at runtime, never assumed**: the card by name from `aplay -l` (registry `match.soundCard`), played and recorded as `plughw:<card>,0`; the button's line (`wiring.buttonGpio`, 17) on the SoC's GPIO chip found by its label, read through the kernel's GPIO character device or, failing that, libgpiod's `gpioget` and one long-running `gpiomon` (either version's syntax); the lights' SPI device and count (`wiring.ledSpi`, `wiring.ledCount`); the accelerometer at whichever of its addresses answers and identifies as an ADXL345 (register 0x00 is 0xE5). A board's `config.json` may override any of them under `voiceWiring` (`soundCard`, `device`, `buttonGpio`, `buttonChip`, `buttonMethod`, `buttonActiveLow`, `ledSpi`, `ledCount`).
- **Deviation: the audible and visible checks run once per agent start.** The inventory is reported every five minutes, and a test tone every five minutes is not acceptable in a home, so the speaker's tone and the lights' flash run on the first report after the agent starts and later reports repeat their result. There is no Check now for a board yet (the story "Complete Check now and Try it" is unplanned), so restarting the agent is how the owner checks the speaker again. The button is read and the accelerometer measured on every report; the microphones are checked once listening is first allowed, and never while they are recording; the accelerometer is not checked while the board moves or speaks, since it is not at rest then. A check skipped for the owner's switch, or for motion, is left out, which changes nothing (Requirement 9.2, 9.7).
- **Thresholds** are named constants with their reasons (`MotionClassifier`, `PhraseFinder`), first values for the live tuning in task 7.4. "Still" means no axis varies by more than 0.05 g for a second, and a board lying still after falling over stays tipped until the tip is reported.
- **Existing test changed**: `test_general_actions.py`, `test_the_movement_verbs_are_still_in_the_table`, lists the handler table's verbs and now includes `speak` and `show-light` (Requirement 1.2).

### Group 5: the web app

- **The world view** gains `speechVoices` (the list), each Mate's `speechVoice`, and each device's `voice` (`VoiceView`: the speaker's and microphones' capability names, `listening` as `off`, `button` or `always`, the owner's `mode`, `keepAudio`, quiet hours, and `lastFailed`, the latest line that was not played and why). It is drawn only for a device whose entries have a speaker or microphones (by what they do, not by model), and the public view strips it as it strips a camera's views: a home's quiet hours and whether its microphones listen are for its members. A line cancelled by the owner's own switch is not shown as failed.
- **`VoiceAndHearing.tsx`**, a fold on the device page beside the camera's: the listening line and the last failed line for every member; for the owner, quiet hours (two time fields), the listening mode (only while listening is on), Keep recordings, and one Save that sends one request.
- **Deviation: the Mate's voice is chosen in the same fold**, not in the Mate's own edit form, because a voice only means something for a Mate whose Body has a speaker, and this is where the owner sets how that speaker behaves. It saves through the existing `PATCH .../mates/:mateId`.
- **Try it** never offers the speaker (`tryState` leaves out an action that does `speak`; the database also refuses it) and offers the lights with their two colours from the entry. Speaking and listening are switched with the capability switches every card already has, under What it can do.
- **Tests**: `voice-and-hearing.test.tsx` (the fold shows only with the part, the mode only with listening on, members see no controls, one request on Save, Try it offers lights and not speak, a card without the part is unchanged), `voice-view.test.ts` (the view), and the world view and recognition wiring in `board-voice.integration.test.ts`.

### Group 6: the scenes, the epic and the notes

- **Scenes** `hears-the-owner.json` and `knocked-and-carried.json` in `apps/api/scripts/scenes/`, in a made-up World. The scene eval needed no change: a scene's device report is already an Observation played through the worker's observation job, so a heard line (on a capability marked `"heard": true`) and a Motion_Event take the same path as on a real board. `apps/api/src/voice-scenes.test.ts` plays both offline, with no model: each Heard_Line reaches only the Mate whose Body heard it, as `told`; each Motion_Event only its own Mate, as a reading with its measurement and no cause. The model-graded run is the owner's (task 7.6).
- **Notes**: the agent's setup, the facts still to check and where each is kept, in `docs/devices/respeaker-2mic-hat-v2-on-pi-zero-w.md`; the epic line stays in progress.
- **Infrastructure, changed but not applied** (the owner applies it in task 7): `infra/aws/bootstrap.sh` gives the web task's role `polly:SynthesizeSpeech` (only the episodes' role had it, and lines are now synthesized in the web service's worker), and `infra/aws/deploy.sh` sets `TRANSCRIPTION_MODEL_ID`, by default the Channel's Gemini model, so transcription uses the project and sign-in the Channel already has. The web role's evidence-bucket permission already covers `org/*`, where both the spoken audio and kept recordings go.

### Still to check (task 7)

The ALSA card name; the speaker socket (or the 3.5 mm jack); the Grove socket that is I2C; the accelerometer's address; which way of reading the button works (GPIO character device or libgpiod's tools, and which version); that the codec driver builds and loads on kernel 6.18; that SPI is on for the lights; that Polly's generative engine gives 16 kHz PCM in each listed voice; that the Channel's Gemini model takes a WAV recording; and every threshold.

### Fixes after review (22 November 2026)

An independent review of the pull request found the following, fixed on the same branch:

- **What a board hears stays private.** The words are no longer in an Observation's `fact.summary`, which the World's timeline and other places show; the summary is "Someone spoke to the board." and the words are in `fact.words`, which only the Mate is given (its Perception's summary is built from them, labelled as possibly wrong). A read marked `"heard": true` is also left out of the World's timeline for everyone and out of a Daily Episode's input (`NOT_HEARD_SQL`, in `world-repository.ts` and `episode-repository.ts`), so no member, the public, or an episode meets it (Requirement 5.2). Tests prove a transcript never appears in public `GET /api/world`, a member's World, or the day's episode input.
- **Only a Mate's Body hears.** `POST /api/controller/audio` refuses a device that is no Mate's Body (`embodied` in `app.board_voice_settings`), and the observation job drops a heard reading from a device with no Mate instead of posting it as a Shared Tool's card.
- **The accelerometer is light on a Pi Zero.** It is read at 50 Hz (`MOTION_HERTZ`); every window is kept incrementally (`Window`: a deque with a running sum and monotonic deques for the largest and smallest), so a sample costs a fixed small amount of work; and nothing is classified while the Roomba moves or a line plays (the classifier starts afresh after). A test bounds the cost per sample (under 40 µs on a desktop, a few percent of a Pi Zero's core at 50 Hz).
- **A line no longer delays what waits behind it.** After handing a line to the speaker the runner claims again at once, in its own loop and during a Wi-Fi run; `app.claim_device_action` is unchanged.
- **A line is queued once.** `app.queue_speech` refuses a second Speak_Action for the same Channel line, and a unique partial index holds that under concurrency.
- **Listening honours Requirements 4.2, 4.5 and 7.2.** Hold-to-talk stops when a line starts to play (what came before is sent). The microphones' check opens them only when the owner has chosen to listen all the time, with the listening colour on; listening by button, it checks only that the capture device is listed (`arecord -l`).
- **No line plays late or in quiet hours.** `app.claimed_speech` also requires the line to be under ten minutes old, and the board reads `quietNow` from its settings and does not play a line during quiet hours.
- **The test tone honours the owner.** It plays only while speaking is switched on and it is not quiet hours; otherwise there is no speaker check yet, and nothing changes.
- **`mate: false` is read from the Body's own models**, not from any model with a capability of the same name, in `app.propose_device_action`.

A second verification pass found more, also fixed:

- **The agent read tools.** `app.agent_read_events` and `app.agent_read_health` (039, never redefined) returned every Observation's whole fact to an owner's agent with read_diagnostics. Migration 074 replaces both with copies that take `words` and `keptAudioId` out of a heard Observation's fact; the agent still sees that someone spoke, when, and for how long. Down restores 039's bodies exactly. `agent_read_turn_facts` (latest 065) is not changed: a Mate's Thoughts and turn inputs about what it heard may quote the words, as its own Channel line may; whether an owner's agent should see those is an open question for the owner, in the pull request.
- **The log.** A Mate's silent turn on something its board heard logs the Perception's id and that it was heard, never its summary (Requirement 8.6).
- **What the model is given.** `observationSummary` now returns the labelled words ("Heard, as the speech service made it out (it may be wrong): …") for a heard Observation, so the Perception, the Mate's sensed reading, its latest reports and its Thought input all carry the label (Requirement 5.6, 8.5).
- **The dock's bump.** When the board stops being busy (its Roomba moving for any reason, including its own schedule, or a line playing), the motion gate starts its three quiet seconds then (`MotionGate.settle`), so the bump of docking is not reported (Requirement 6.5).
- **The board honours `embodied`.** On a device that is no Mate's Body, listening reads as off on the board too.
- **The microphones' check** never runs while a line plays or just after.
- **A heard reading comes only from the transcription.** `observeFor` refuses, from a board or a Gateway, an Observation of a heard capability or one claiming to be heard or made by the speech service; only the server's own transcription path makes one.
- **The mark is on the Observation.** The server's transcription sets `fact.heard = true`, and every filter (`NOT_HEARD_SQL`, the agent reads, `observationSummary`) checks it first, so taking the part off the device later does not bring old transcripts back into view.

### The owner's decisions (23 November 2026)

- **A played line is `successful`.** The board watches the player finish the line without an error, which is its own reading of its speaker, not an acknowledgement passed along. So the board sends it as a device report (`{capability: <the speak capability>, before: "not played", value: "played", wanted: "played"}`), and the `action_outcome` job classifies the Speak_Action with the expectation `{reading: <the speak capability>, becomes: "played"}`. The reason is "A reading after the command showed respeaker.speaker.speak as played." A board on an older program sends no report, and its played line stays `inconclusive`. It is still never "heard" (Requirement 2.11 and 8.4).
- **In `always`, a phrase must name the Mate (Requirement 4.3).** A Pi Zero W cannot run a wake-word detector, so the board still sends each phrase it finds. The server transcribes it and then drops it, before anything is kept or logged, unless the words name the Mate whose Body the board is. `app.board_voice_settings` gives that Mate's name (`mateName`). `namesTheMate` in `packages/application/src/speech.ts` counts the whole name, or a word that sounds like its first word (the same first letter and the same consonants, or one letter off for a name of five or more letters), so "Mulder" counts for "Moulder". A first name under four letters counts only as written. The transcriber is given the name, so it spells it as written. In `button` mode the press is the call, and no name is needed. A detector on the board itself, so that unnamed phrases never leave the house, is a later story.
- **An admin's connected agent may see a Mate's Thoughts that quote what it heard.** `app.agent_read_turn_facts` stays unchanged.
- **A test tone plays at each agent start outside quiet hours**, and **a Mate's voice is chosen on the device card**, as built.
