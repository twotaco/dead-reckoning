# Implementation Plan: A Board's Voice and Sense of Motion

## Overview

Tasks 1 to 6 build the whole story and need no hardware, no deploy and no live model account. Groups 1 to 6 are built in one go, each group's checks passing before the next; the owner reviews after each top-level group. Every group from 1 to 6 ends with `npm run build`, `npm run lint` and `npm test`, with `POSTGRES_TEST_DATABASE_URL` forwarded on the command line from `~/dead-reckoning-test.env` (sourcing the file alone has not been enough in a worker's shell), and reports the count of tests that ran, with none skipped. Where the board program changed it also runs `npm run test:device-agent`. A group's checks must pass before the next group starts.

Task 7 needs the owner and is the last group. Nothing in tasks 1 to 6 touches production or a real device.

Rules that hold for every group:

- Before task 1, confirm the migration number: the next free number on `origin/main` and in every open story branch. It was 1762100000067 at the time of writing; main took 067 to 073 before the build, so the build uses 1762100000074. Add one migration. Never edit an existing one. Update `packages/postgres/MIGRATIONS.md` in the same commit. Every migration has a `-- Down Migration` section.
- Never weaken or replace a row-level security policy, and add no grant on a table.
- Do not change an existing test unless this story replaces the behaviour it checks. List every changed test in the pull request with the requirement that replaces its behaviour. The tenant-isolation and transaction-runner tests, the bounded movement and movement loop tests, and the Tuya and Gateway tests pass unchanged. A test that checks the list of media kinds, work kinds or Device Models (for example `packages/postgres/src/migrations.test.ts`) may need one new entry; list each such edit.
- Bounded movement, the Gateway program, approval rules and the Daily Episode voices are not changed.
- No audio, transcript or speech text goes in a log.

## Tasks

- [x] 1. The database and the registry
  - [x] 1.1 Read the latest form of `app.set_capability_switch`, `action_record_one_open_per_device_idx`, `app.claim_device_action`, `catalog.check_action_entries` and the `pending_work` and `media_kind` checks, and list in the migration's header which migration each came from. Confirm that `packages/episodes` and the agent read tools select media only by `clip` and `still`.
  - [x] 1.2 Add the migration `1762100000074_board_voice_and_motion.sql`, with a `-- Down Migration` that restores each replaced function, index and constraint exactly:
    - Two Device Models, `respeaker-2mics-hat-v2` and `adxl345`, with the capabilities and recognition rules in the design, and an untested capability row for each installed device that already has either part.
    - `catalog.check_action_entries` accepts `mate` as a boolean and refuses any other value.
    - `app.installed_device.voice_settings` with its check, and `app.set_voice_settings`.
    - `app.set_capability_switch` cancels unclaimed Speak_Actions when the speak capability is switched off.
    - The one-open index rebuilt without Speak_Actions, and `app.queue_speech`.
    - The `speak` work kind, and the `audio` media kind with its `audio/L16` mime type on `app.media_object`.
    - `REVOKE ... FROM PUBLIC` and `GRANT EXECUTE ... TO dead_reckoning_runtime` on each new function, as `...042` and `...059` do.
    - _Requirements: 1.1-1.8, 2.1, 2.7, 2.9, 3.1-3.6, 5.5_
  - [x] 1.3 Update `packages/postgres/MIGRATIONS.md`, and `packages/postgres/src/migrations.test.ts` where it asserts a list, listing each change.
  - [x]* 1.4 Property test: for any set of open and queued actions on a device, at most one non-speak action is open, and a Speak_Action never changes whether another can be proposed.
    - **Validates: Requirements 2.9, 10.1**
  - [x] 1.5 Database integration tests with `POSTGRES_TEST_DATABASE_URL` set:
    - `queue_speech` is refused with the Speak_Switch off or the capability not working, and accepted otherwise, with a ten-minute expiry.
    - A Speak_Action does not block an open run, and a second open run is still refused.
    - `set_voice_settings` refuses another World's device, a non-owner, an unknown key, a bad time and a bad mode.
    - Switching speak off cancels unclaimed Speak_Actions only, and leaves a claimed one.
    - The listen capability starts off for a device that has the part.
    - A definition with `mate: "yes"` is refused by the registry check.
    - Migrating down restores the original index, constraints and function bodies.
  - [x] 1.6 Run `npm run build`, `npm run lint`, `npm test`, and report the counts.
  - _Tests that prove it: the property test 1.4 and the integration tests 1.5._

- [x] 2. The Speech_Service and speaking a line
  - [x] 2.1 Add `packages/application/src/speech.ts` with the `SpeechService` type, the short voice list, the line cleaner (markup, links, 400-character cut at a sentence end) and the Quiet_Hours test, as pure functions with no I/O.
  - [x] 2.2 Add the implementations in `apps/api`: Polly synthesis (raw 16 kHz PCM, generative engine, region from the existing setting) and Gemini transcription (same project and sign-in as `vertex-channel.ts`), behind the interface, with no text or audio in any log line.
  - [x] 2.3 Queue a `speak` work item from the place a Mate's line is posted, with the dedupe key `speak:<messageId>`, never failing the post. Add the `speak` handler in `apps/api/src/channel-work.ts` as in the design, and the sweep that deletes audio once its action finishes or expires.
  - [x] 2.4 Make the `action_outcome` job return early for a Speak_Action, and make the Channel's list of a Body's actions drop an action whose entry has `mate: false`.
  - [x] 2.5 Add `GET /api/controller/speech/:key` and `GET /api/controller/voice-settings` to the board's routes, and `PUT /api/worlds/:environmentId/devices/:providerId/voice-settings` for the owner, and accept `profile.speechVoice` on a Mate's edit, checked against the voice list.
  - [x]* 2.6 Property tests
    - **Property 1: The cleaned line is at most 400 characters, ends at a sentence end or is the whole line, and is empty only if the input has no words**
    - **Property 2: A time is in Quiet_Hours exactly when it falls in the span, including a span across midnight**
    - **Validates: Requirements 2.5, 2.6, 3.2, 3.3**
  - [x] 2.7 API tests with a stand-in Speech_Service:
    - A Mate's line queues one `speak` item; a member's, the Director's and a card's queue none; a Mate with no speaker queues none.
    - The handler queues no Speak_Action with the switch off, in Quiet_Hours, on a failed synthesis, or for a line with no words, and asks the service for nothing in those cases.
    - A queued Speak_Action carries the audio key and is claimed once.
    - The speech route serves only that board's unfinished, unexpired action.
    - The sweep deletes audio after finish and after expiry.
    - The `action_outcome` job posts nothing and wakes no Mate for a Speak_Action, and still does for every other action.
    - A Mate is not given an action whose entry says `mate: false`.
    - The Mate's voice, and the owner's voice settings, are refused when another World's or invalid.
  - [x] 2.8 Run `npm run build`, `npm run lint`, `npm test`, and report the counts.
  - _Tests that prove it: 2.6 and 2.7._

- [x] 3. Listening and transcripts
  - [x] 3.1 Add `POST /api/controller/audio`, shaped like the stills route: content type `audio/L16;rate=16000`, a 480,000-byte limit, the Listen_Switch checked at that moment, one recording at a time per board (429 for a second), 202 on success.
  - [x] 3.2 Transcribe the recording in memory. With words, post one Observation from the Mate's own device with the capability `respeaker.microphone.transcript` through the existing observation path, labelled as made by the Speech_Service, so it reaches that one Mate as a `told` Perception. With Keep_Audio on, store the audio as `audio` media linked to the Observation. With it off, write nothing.
  - [x] 3.3 API tests:
    - Refused with the Listen_Switch off, an oversize body, a wrong content type, and a board that is not paired.
    - With it on, one Observation to the right Mate only, and no other Mate perceives it.
    - An empty or failed transcript makes no Observation and wakes no one, and logs no text.
    - With Keep_Audio off, nothing is written to storage (checked with a recording stand-in for the storage client); with it on, one `audio` media row exists, linked.
    - A second recording while one is being transcribed gets 429.
    - A Heard_Line takes the reading path and appears to the Mate as `told`.
  - [x] 3.4 Run `npm run build`, `npm run lint`, `npm test`, and report the counts.
  - _Requirements: 4.1, 4.6, 5.1-5.8, 8.2, 8.4, 8.6_
  - _Tests that prove it: 3.3._

- [x] 4. The board program
  - [x] 4.1 Add `packages/device-agent/voice_and_motion.py` with `find_audio`, `Speaker`, `Listener`, `MotionReader`, `Lights` and the shared suppression lock, using only the standard library, `aplay` and `arecord`. Wire it into `animates_agent.py` (the handler table, the inventory finders, the Roomba run's start and end, the settings poll), and add the module to `install.sh` and the agent's module route. Everything starts only when its part is found.
  - [x] 4.2 Add the accelerometer to `I2C_DRIVERS` so `find_i2c` identifies and checks it, and give the five checks in the design.
  - [x] 4.3 Write `packages/device-agent/test_voice_and_motion.py`:
    - `find_audio` finds the card in a captured `aplay -l` listing, and finds nothing without it.
    - Each classifier on recorded sample sequences: knock, tip, lift, carry, a Roomba run, and a still board; each gives the right event or none.
    - The ten-second rate limit, and no event during a run, during playback, or for three seconds after either.
    - The loudness phrase finder on synthetic frames: a phrase, a pause inside a phrase, a 15-second limit.
    - No recorder starts with the Listen_Switch off, none starts while playing or within a second after, and the button starts and stops one.
    - The APA102 frame bytes for each colour.
    - The `speak` handler reports `successful` when the player exits 0, `not_sent` when the audio cannot be fetched or the player exits non-zero, and never says "heard".
    - The `show-light` handler.
    - A board with neither part starts none of this, and an exception in any part does not stop the Roomba's agent.
  - [x] 4.4 Run `npm run build`, `npm run lint`, `npm test`, `npm run test:device-agent`, and report the counts.
  - _Requirements: 1.4, 2.11, 4.1-4.7, 6.1-6.7, 7.1-7.4, 8.1, 8.3, 9.1-9.5_
  - _Tests that prove it: 4.3._

- [x] 5. The web app
  - [x] 5.1 On a board's card, add the Voice and hearing block (quiet hours, listening mode, keep recordings), shown only when the board has the part, and the Mate's voice choice on its settings. Read the real props of each Crew component from source before using it.
  - [x] 5.2 Show whether listening is on and in which mode, and a failed Speak_Action's reason, on the card.
  - [x] 5.3 Offer the lights action in Try it with its two colours, from its entry.
  - [x] 5.4 Component tests: the block shows only for a board with the part; saving sends one request; the listening mode shows only with the switch on; Try it offers lights and not speak; a card with no part is unchanged.
  - [x] 5.5 Run `npm run build`, `npm run lint`, `npm test`, and report the counts.
  - _Requirements: 3.2, 3.4, 4.8, 7.3, 9.6_

- [x] 6. The scenes, the epic and the notes
  - [x] 6.1 Add the scenes `hears-the-owner` and `knocked-and-carried` to `apps/api/scripts/scenes/`, and the scene runner's play of a Heard_Line and a Motion_Event through the same reading path. Run only the offline path; do not call a model.
  - [x] 6.2 Add a section on the board's voice and motion setup to `docs/devices/respeaker-2mic-hat-v2-on-pi-zero-w.md`, listing which facts stay "to check" until task 7.
  - [x] 6.3 Record the results of groups 1 to 6 in `design.md`, tick the tasks, and keep the epic line at "in progress".
  - [x] 6.4 Run `npm run build`, `npm run lint`, `npm test`, `npm run test:device-agent`, and report the counts, with none skipped.
  - _Tests that prove it: the offline scene run, and the full suite._

- [ ] 7. Needs the owner: the hardware, the deploy and the live check
  - [ ] 7.1 **Owner:** Fit the parts in the order in `docs/devices/respeaker-2mic-hat-v2-on-pi-zero-w.md` (back up, hold the kernel, enable I2C and SPI, build the codec module for kernel 6.18, power off, fit, enable the overlay), and confirm after each reboot that `/dev/ttyACM0` and `animates-agent` are up.
  - [ ] 7.2 **Owner:** Deploy the server, run the migration, update the agent on Moulder's board, and confirm the Roomba's control and Safe Return Home still work.
  - [ ] 7.3 **Owner:** Check each part on the real board and record the results in `docs/devices/respeaker-2mic-hat-v2-on-pi-zero-w.md`: the card name, the speaker socket, the Grove socket, the accelerometer's address, and each of the five checks.
  - [ ] 7.4 **Owner:** Tune the motion thresholds and the loudness threshold on the board, with the Roomba running and still.
  - [ ] 7.5 **Owner:** Turn on the Listen_Switch, hold the button, and say a sentence to Moulder; confirm that he answers from what he heard and that nothing is stored with Keep_Audio off.
  - [ ] 7.6 **Owner:** Decide the open points in the design (Decision 2, the transcription service) and run the two new scenes against the live models if wanted.
