# Design Document

## Overview

A Mate is told about its Body in one place: `crewMember()` in `apps/api/src/channel-work.ts` turns the Body's capabilities into `senses` and `actions` (`Ability` in `packages/application/src/channel.ts`), and `mateSystem()` adds instruction sections for pictures, actions and moving. Today an `Ability` holds a few words (`what`), `working`, and for an action its id, label, settings and returns. Actions marked `mate: false` (the speaker, the lights) are left out entirely, and nothing says what a capability is for or what limits it now.

This design keeps that one place and makes it say everything (Requirement 1). Each `Ability` becomes a Capability_Brief: what it is, what it gives or does, its Purpose, how the Mate can use it, and its Current_Limits as short plain sentences. Everything comes from the registry entry and stored state, never from a device model's name.

On top of that, four changes to the turn flow:

1. **Say_Aloud** (Requirement 4) is a new field of a Mate's turn, `sayAloud`, beside `say`. It is posted as the Mate's own Channel line marked `saidAloud`, and only such a line is queued to the existing `speak` job. A plain Channel line is never spoken again.
2. **For_Itself** (Requirement 3) is a flag on a proposal. Its result reaches only the Mate, and no Outcome_Line is posted.
3. **A Heard_Line** (Requirement 5) is worded from its sense entry's `reachesAs` and counts as addressed.
4. **Another Mate naming a Mate** (Requirement 6) no longer counts as addressed.

Then the voice is made fast enough (Requirement 7): every step is timed, the engine can be chosen and is measured, and a board's claim becomes a long poll so a queued line is picked up at once.

## Architecture

```
registry entry (purpose, reachesAs, useInterval)        stored state (status, switch, quiet hours, approval, busy)
                 \                                         /
                  crewMember()  →  Ability = Capability_Brief  →  mateSystem() + turn input
                                                                        │
                       Mate's turn: say, sayAloud, propose{ action, settings, forItself }
                        │              │                    │
              Channel line      Channel line marked    proposal (+ app.mark_for_itself)
              (silent)          saidAloud → speak job      │
                                 → Speak_Action        action_outcome: forItself → no Outcome_Line,
                                                       result reaches only the Mate
```

## Components and Interfaces

### 1. The registry: Purpose, reachesAs, useInterval (Requirement 2)

A registry capability definition (in `catalog.device_model.capability_definitions`) may carry:

- `purpose`: a string, 1 to 200 characters, for a sense or an action. What a Mate may use it for, written for any World.
- `reachesAs`: a string, 1 to 120 characters, for a sense only. How what it senses reaches the Mate, as the start of a sentence, for example "A person near your Body spoke to you".
- `action.useInterval`: whole seconds, 10 to 3600, for an action that returns something. The shortest time between two For_Itself uses by one Mate. Without one, `DEFAULT_USE_INTERVAL_SECONDS` = 60 applies.

Migration `1762100000075_a_mate_knows_its_body.sql` does the following:

- It replaces the catalog checks that refuse unknown keys so they allow these three keys and check their types and lengths. `catalog.check_action_entries` is replaced with its latest body (074) plus `useInterval`. The sense key check (`catalog.check_gateway_ways`, latest 074) is replaced with its latest body plus `purpose` and `reachesAs`.
- The check refuses a `purpose` or `reachesAs` that holds a newline or is longer than its limit. Naming a World, Mate or household cannot be checked by code, so that part of Requirement 2.3 is held by review and by a test that every shipped entry's Purpose is free of names.
- It gives Purposes to the shipped entries, by updating `capability_definitions` in place. Down restores them.
  - **Speaker (`respeaker.speaker.speak`):** "Say something aloud to the people near your Body: to answer someone who spoke to you, or to tell the room something it should hear. Your Channel lines are not heard in the room."
  - **Transcript (`respeaker.microphone.transcript`):** `reachesAs` "A person near your Body spoke to you"; purpose "Hear the people near your Body when they speak to you."
  - **Motion events:** "Notice when your Body is knocked, tipped, lifted or carried."
  - **Camera frame observation and picture-now actions:** "Look at where you are and what is around you; use it for yourself to check, and share a picture only when it matters." These get `useInterval` 60.
  - **Roomba run, dock and sound, and bounded movement:** their purpose in plain words.
  - **Lights:** "Shown by the owner's Try it; you cannot use them."

Every replaced function is its latest form plus one change, and Down restores each exactly. The test compares the function bodies after Down with their source migrations, as 074's test does.

### 2. For_Itself on an action record (Requirement 3)

- `app.action_record` gains `for_itself boolean NOT NULL DEFAULT false`.
- A new SECURITY DEFINER function, `app.mark_for_itself(target_environment_id uuid, mate uuid, action uuid)`, is called by the repository right after `propose_device_action`, in the same transaction. It:
  - checks that the action is that Mate's own, not yet claimed, and that its entry returns something;
  - checks the Use_Interval: no other `for_itself` action by the same Mate on the same capability created within `useInterval` seconds. If one exists it raises `22023` with "You looked less than N seconds ago." in the entry's own words ("used"), and the proposal rolls back with it;
  - sets `for_itself`.

  `propose_device_action` itself is not replaced.
- `DeviceActionSummary` gains `forItself`.

### 3. Capability_Brief (Requirement 1)

`Ability` (channel.ts) gains these fields:

```ts
purpose?: string;                 // the entry's purpose
reachesAs?: string;               // senses only
use: "yourself" | "propose" | "owner_only" | "automatic";
limits: readonly string[];        // Current_Limits, plain sentences; empty when nothing limits it now
forItself?: boolean;              // an action that returns something: may be used For_Itself
sayAloud?: boolean;               // the speak capability: used through sayAloud, not propose
```

- **`what` stays.** It is the entry's `action.does` or summary.
- **`CrewMember` gains `others: Ability[]`**: actions the Mate cannot use itself (`mate: false` other than speak). It always carries `use: "owner_only"`.
- **The speak capability** becomes an Ability in `actions` with `use: "yourself"` and `sayAloud: true`. It has no `id`, so it can never be proposed.

`crewMember()` builds `limits` from what the Channel already loads (the Body's capabilities, the latest actions, the World's live state). For speak, it also uses the Body's voice settings, read by a new `repositories.voice.mateSpeechState(environmentId, mateId)`: `{ speakEnabled, speakWorking, quietNow, listening }`. The limits are fixed sentences in the platform's words:

| Condition | Limit sentence |
|---|---|
| status unavailable (tried and failed), or a sense not available | "It is not working now." |
| an action's status unverified (nobody has tried it yet) | "It has not been tried yet, so a person approves it first." |
| owner switch off | "The owner has turned it off." |
| needs approval (not `noApproval`, not `actsOnItsOwn`) | "It runs only once a person approves it." |
| speak in quiet hours | "It is quiet hours, so nothing is said aloud now." |
| another action of the Body is open (`underway`) | "Your Body is busy with another action." |
| used For_Itself less than its interval ago | "You used it N seconds ago; you can again in M seconds." |

A Capability_Brief is at most about 60 words, and a Body's briefs are listed senses first, then actions, then `others`. With more than 12 capabilities, the `others` are left out first, then senses that are not working (Requirement 1.6).

`mateSystem()` loses its picture-only and action-only gates in favour of one **"Your Body"** section, always present for a Mate with a Body. It says that `mate.senses`, `mate.actions` and `mate.others` describe everything the Body has, with each capability's purpose and its limits now, and that a limit is real: a Mate does not try what its limits rule out, and says so plainly if asked. It also says the Body as given now outranks the Mate's memory, its own earlier lines and its picture of itself: an action listed with no limit ruling it out can be used even if it once couldn't, and one not listed can't be used even if it once could (Requirement 1.8; added 24 November 2026 after a camera Mate whose memory and character said "fixed mount" refused to turn while its brief offered the turn). The section for actions stays; it describes `propose` and now `forItself`. A new **"Speaking aloud"** section is present only when an action has `sayAloud`. It says:

- `sayAloud` is said through the Body's speaker to the people near it;
- `say` is only in the Channel and is not heard in the room;
- use `sayAloud` to answer a person who spoke to you, or to tell the room something it should hear, in one or two short sentences;
- never read your Channel conversation aloud;
- when a limit rules it out, don't use it.

The think step (THINK_SYSTEM) gets the same Body context it already gets through `mate`. Its wording changes only for a Heard_Line (section 5).

### 4. The turn: `sayAloud` and `propose.forItself` (Requirements 3 and 4)

`MateTurn` gains `sayAloud: string | null`, and `propose` gains `forItself?: boolean`. `validateMateTurn`:

- **`sayAloud`** is kept only when the Mate has a `sayAloud` Ability with no limits. It is trimmed and cut to 400 characters (the spoken limit). Otherwise it is null, with a rescue note.
- **A proposal** may now stand without `say` when it is `forItself`. A proposal that is not `forItself` still needs `say`.
- **`forItself`** is kept only for an action with `forItself: true`.
- **A turn** with `say`, `sayAloud` and `propose` all null is a silent turn, as today.

`mateTurnSchema` adds both fields, and the system prompt's closing is unchanged.

`postTurn` posts up to two lines, in this order, both in the Moment:

1. If `sayAloud`: a Mate line with body `sayAloud` and `request.saidAloud = true`. The `speak` job is queued for this line only. The web draws it with a "said aloud" mark.
2. If `say`: the Channel line, as today.

The Moment cap counts each line. The proposal is attached to the `say` line when there is one, otherwise to the said-aloud line. A `forItself` proposal with neither has no Channel line: `message_id` is null.

`queueSpeaking` is called only for a said-aloud line, and the `speak` job refuses any line without `request.saidAloud` (Requirement 4.1). `spokenLine()` returns the flag.

### 5. A Heard_Line is being spoken to (Requirement 5)

- **The words.** `heardSummary()` becomes `${reachesAs}. As the speech service made it out, they said (it may be wrong): "${words}"`. It falls back to "A person near your Body spoke to you" when the sense has no `reachesAs`. When the Mate can say aloud now, it adds " You can answer aloud." The perception `source` becomes "a person near you" instead of "someone <device> heard".
- **Addressed.** In `perceive`, `addressed` becomes:
  ```
  perception.from === "member" || perception.from === "director"
    || (perception.from === "reading" && perception.kind === "told")          // a Heard_Line (Requirement 5.2)
    || (perception.from === "member" && spokenToIds.includes(mate.id))
  ```
  A Mate line naming another Mate no longer counts (Requirement 6.1). `spokenTo` is still passed to the Thought for both, so a named Mate knows it was named, and the think instruction already says being named raises the Urge only as far as it holds an answer.
- **The think instruction.** It adds one sentence: a perception from a person near your Body is someone speaking to you, not something you overheard; answer them, aloud if you can, rather than reporting it to others.

### 6. For_Itself results (Requirement 3)

`action_outcome`, for an action with `forItself`, does the following:

- It settles the outcome with the classifier as today.
- It never posts an Outcome_Line.
- When the result Observation is linked, the `observation` handler already wakes the Mate with its own picture (`linkActionResult`), and that stays.
- When nothing came back, or the action failed, it delivers a `result` Perception to that Mate only, with id = the action's id, source = the device alias, and summary = the outcome's words ("Your look didn't come back: …").

A For_Itself result never reaches another Mate. The `sensed` Perception it makes is only that Mate's, as any own-Body reading is.

Sharing (Requirement 3.5) uses the existing `showImage` path. The result arrives as a `sensed` Perception with its picture, so on that turn the Mate may show it with its line, and `picture` is its interpretation.

### 7. Fast enough to talk (Requirement 7)

**Timing.** Each step of a Say_Aloud is recorded:

| Step | Where it is recorded |
|---|---|
| The Mate's choice | the said-aloud line's `created_at` |
| Audio made | `command.madeAt` and `command.synthMs` |
| Queued | the action's `created_at` |
| Claimed | `claimed_at` |
| Playing | the board's report, as `response.startedAt` (board 0.6.0) |

The `action_outcome` speak branch logs one line, `voice latency: choice→audio Xms, audio→claim Yms, claim→play Zms, total Tms`, with no words.

**Engine.** `synthesizePcm` takes an `engine` ("generative" or "neural"), from `SPEECH_ENGINE`, defaulting to `neural`. Each listed voice is checked to have the chosen engine, and a voice without it falls back to the default voice. The live check measures both engines on the same board and records the medians below, then sets the target.

**Claiming at once.** `POST /api/controller/actions/claim` takes `wait` (0 to 50 seconds; 20 until 2026-11-25, raised to save the board's power: the board keeps one encrypted connection open and the load balancer closes a quiet one after 60 seconds). With `wait`, the server checks for a claimable action every 500 ms until one is found or the time is up. It holds no lock and no transaction between checks. The board (0.6.0) sends `wait: 20` in its idle loop instead of sleeping five seconds, so a queued line is claimed within about half a second. Older boards send no `wait` and work as before.

## Data Models

- `app.action_record.for_itself boolean NOT NULL DEFAULT false`.
- Registry keys: `purpose`, `reachesAs`, `action.useInterval`.
- `channel_message.request.saidAloud: true` on a said-aloud line.
- `action_record.command.madeAt` and `.synthMs` on a Speak_Action; `device_response.startedAt` from the board.

## Error Handling

- **A refused Say_Aloud** (limits changed between the turn and the job): the `speak` job skips it and records a Director note to the Mate, "Your words weren't said aloud: <reason>", as a refused proposal is told today. The note is delivered in the Moment.
- **A refused For_Itself use** (the interval, or busy): the existing refused-proposal path posts the Director note to the Mate. For a For_Itself proposal it is delivered to the Mate only and is not shown as a Channel line. Its `wakeReason` stays `none`.
- **A long-poll claim** that fails mid-wait answers as a claim with nothing found. The board then waits as it does today.

## Testing Strategy

- **Unit (application):**
  - Capability_Brief building and ordering, and the budget.
  - Limit sentences for each condition.
  - `validateMateTurn` for `sayAloud` and `forItself`, with property tests that nothing outside the Mate's own Abilities passes.
  - `mateSystem` sections.
  - `heardSummary`.
  - `scaleUrge` called with the new addressed rule.
- **Database (`POSTGRES_TEST_DATABASE_URL`):**
  - 075 Up and Down, with the function bodies compared to their source migrations.
  - The catalog checks refuse bad `purpose`, `reachesAs` and `useInterval`.
  - `mark_for_itself` enforces the interval, ownership and returns, and rolls back the proposal.
  - Every shipped Purpose is free of World, Mate and household names.
- **API integration:**
  - A said-aloud line is spoken, and a plain line never is.
  - A For_Itself picture reaches only its Mate, with no Outcome_Line.
  - A Heard_Line is addressed, and its words are framed as a person speaking.
  - A Mate naming another is scaled by Talkativeness.
  - The long-poll claim returns at once when a line is queued.
- **Board (pytest):** the idle loop uses `wait`, `startedAt` is reported, and older servers still work.
- **Scene evals:**
  - `hears-the-owner` now expects a `sayAloud` answer to the person, not a report to another Mate.
  - A new `mates-name-each-other` scene expects the exchange to end within a few lines (Requirement 6.4).
  - A new `looks-for-itself` scene expects a For_Itself look with no Outcome_Line.

## Measured on the live World (live check on 23 November 2026, 20:12-23:00 JST)

From 102 voice latency log lines (`/ecs/animates-web`); claim->play and total from the 99 that finished playing.

| | generative | neural |
|---|---|---|
| choice -> audio (median) | not measured | 13.4 s |
| audio -> claim (median) | not measured | 0.3 s |
| claim -> play (median) | not measured | 4.1 s |
| total (median) | not measured | 18.2 s |

Middle half: choice->audio 10.6-20.9 s, total 15.0-26.1 s. Generative was never deployed, so its column is not measured. The audio itself is made in about 0.1 s (93-132 ms, from the `voice audio ... made in` lines); the 13.4 s of choice->audio is almost all the Mate's turn before the speech step, and claim->play is the board's playback buffer. Switching to generative would change very little. Voice_Latency target and engine selection are tracked in a separate performance thread.

## Build record

- **Group 1, the registry and the database.** Migration `1762100000075_a_mate_knows_its_body.sql` replaces `catalog.check_action_entries()` and `catalog.check_gateway_ways()`, each 074's body with one block added (a test checks that, and that Down restores 074's bodies exactly); adds `app.action_record.for_itself` and `app.mark_for_itself`; and gives Purposes to the shipped entries in place (Down strips the three keys, which restores every entry exactly; a test compares the two models 074 inserted with 074's own text). The repository gains `forItself` on `DeviceActionSummary`, `propose(…, { forItself })`, `voice.mateSpeechState`, and `purpose`, `reachesAs` and `ownerEnabled` on a Body's capabilities. Deviations:
  - Neither catalog check refused unknown keys (074 added `heard` without touching them), so "allow these three keys" became "check these three keys": `purpose` (any capability, one line, 1 to 200 characters), `reachesAs` (a read only, one line, 1 to 120) and `useInterval` (a whole number from 10 to 3600, only on an action that returns something).
  - `propose_device_action`'s `message_id` already takes NULL (the column is nullable and the function never checks it), so no fix was needed for a For_Itself use with no line.
  - `mark_for_itself` refuses with "you used it for yourself less than N seconds ago; you can again in M seconds", one sentence for every entry, rather than words from each entry: no entry has words for it.
  - A new `deviceActions.forItselfUses(environmentId)` reads each Mate's For_Itself uses in the last hour, so a Capability_Brief can say when the Mate may use one again; `latest` keeps only each device's newest action and could miss it.
  - `ActionOutcomeInput.lineAt` (when a Speak_Action's line was posted) is added for the latency log line (group 5).
  - Purposes are also given to the board's button and the lights; the bounded movement action has no registry entry (Bounded Movement adds its capability row itself), so it has no Purpose and its brief keeps the platform's moving section.
  - A sense the owner has set to Not using stays out of the Mate's Body, as Device cards at a glance requires (its test holds this), so "the owner has turned it off" is said of actions and of the speaker, not of senses. (Superseded by the owner's decision Q1, below.)
- **Group 2, Capability_Briefs.** The briefs are built by one pure function, `capabilityBriefs()` in `packages/application/src/capability-brief.ts`, from each capability's registry entry and stored state and from what the Channel already loads (the latest actions, whether the World acts on its own, the speaker's state, the Mate's For_Itself uses). `ownBody()` in `channel-work.ts` feeds it, and the Mate's own side of a turn and a Thought carries its `senses`, `actions` and `others`. `mateSystem()` gains the "Your Body" section, the For_Itself paragraph in the actions section, and the "Speaking aloud" section. Deviations:
  - `use`, `limits` and the other new `Ability` fields are optional in the type: another Mate's Body in `crew` (and the Director's) keeps today's short list and never carries a brief (Requirement 1.5), so only the Mate's own Body has them. `crewMember()` is unchanged; `ownBody()` is new beside it.
  - The pictures, actions and moving sections keep their gates rather than folding into "Your Body": their words are about `showImage`, `propose` and `mate.movement`, which a Body without them has no use for. The actions section now needs an action the Mate may propose (the speaker alone gives only "Speaking aloud").
  - The budget is applied by cutting `what`, then `purpose`, to their first sentence when a brief passes 60 words; limits are never cut. Past 12 briefs the owner's actions are left out first, then senses that do not work.
  - A sense's `use` is `automatic`; an action the Mate proposes is `propose`; the speaker is `yourself`; an action whose entry says `mate: false` (other than the speaker) is `owner_only`.
- **Group 3, the turn.** `MateTurn` gains `sayAloud` and `propose.forItself`; `validateMateTurn` and `mateTurnSchema` take them (the schema offers `sayAloud` only to a Mate with a speaker, and `forItself` only to one with an action that gives something back). `postTurn` posts the words said aloud first, as the Mate's own line with `request.saidAloud`, then the Channel line; queues only the said-aloud line to the `speak` job; and makes the proposal on the Channel line, else the said-aloud line, else no line. The `speak` job refuses any line without `saidAloud`. `action_outcome` posts no Outcome_Line for a For_Itself action. Deviations:
  - A For_Itself proposal may stand without a line only when its brief has no "runs only once a person approves it" limit. A use that needs approval keeps its line, because the owner approves a proposal under the line that made it; with no line it could never be approved and would only lapse.
  - `sayAloud` is left out of a turn (rather than `null`) when there is nothing said aloud, and `isSilent()` is the one test of a silent turn (no line, nothing aloud, no proposal), so existing turns and fixtures read as before.
  - A Say_Aloud refused at the turn (its limits ruled it out) or by the `speak` job (switched off, not working, quiet hours, too late, no audio, or the database refused it) is a Director note in the Channel with `request.refused`, as a refused proposal is, so the owner sees why and the Mate's next turn has it as `myRefusal`. It is not delivered as a Perception: nothing new happened in the room, and the `speak` job does not know the Moment.
  - A refused For_Itself use is delivered to that Mate alone as a `result` Perception (from the Director, with a new id) inside its Moment's cap, and posted nowhere.
  - The said-aloud line names no addressee, and cites the turn's Observations only when there is no Channel line. Each line gets its own turn input record. When a turn has both, only the last line is handed on as the next Perception; the others read the first in `recent`. The Moment cap counts both.
  - A For_Itself result with no linked Observation (nothing came back, or it failed) reaches the Mate as a `result` Perception whose id is the action's, from the device, worded as an Outcome_Line would be.
- **Group 4, being spoken to, and naming.** `heardSummary()` words a Heard_Line from its sense entry's `reachesAs` (else "A person near your Body spoke to you"), with the words as the speech service made them out and "it may be wrong", and adds "You can answer aloud." while the Mate's speaker works, is on and it is not quiet hours. Its source is "a person near you". The think instruction gains the sentence about a person near your device. In `perceive`, a Heard_Line is addressed and another Mate's line that names a Mate is not; `spokenTo` still reaches the named Mate's Thought. Deviations:
  - With no words made out, a Heard_Line says "…, but the speech service made out no words." in the same opening, rather than the old "Someone spoke to the board" wording.
  - The Thought and the turn keep the Heard_Line's wording as it was delivered (a heard Observation's summary is not worked out again the way a reading's age is), and the turn's `sensed` for it carries the same words and source, so the device's name never stands in for the person.
  - `spokenTo` is not set for a Heard_Line: the words already say a person spoke to the Mate, and `spokenTo` means a line named it.
- **Group 5, fast enough to talk.** The `speak` job logs how long the audio took to make (`voice audio: line … made in Xms`), and `action_outcome`'s speak branch logs `voice latency: choice→audio Xms, audio→claim Yms, claim→play Zms, total Tms (action …)`, with no words. `synthesizePcm` takes an `engine`; the API reads `SPEECH_ENGINE` (neural unless it says generative; `infra/aws/deploy.sh` passes it, default neural), and `voices()` lists only the voices that have that engine. `POST /api/controller/actions/claim` takes `wait` (0 to 20 seconds) and looks every 500 ms, each look its own transaction. Board agent 0.6.0 sends `wait: 20` from its idle loop and reports `response.startedAt` (to the millisecond) for a line it played. Deviations:
  - The audio's time is not stored as `command.madeAt` and `command.synthMs`: that would mean replacing `app.queue_speech`, and the audio is made immediately before the Speak_Action is queued in the same job, so the action's `created_at` is when the audio was made and the `speak` job's log line gives how long it took. "Queued" and "audio made" are therefore one step in the latency line.
  - `SPEECH_VOICE_ENGINES` lists both engines for all six voices, from Polly's published voice list as known at build time; it is to check at the live check.
  - The long poll lives in `ControllerService.claimAction` (the Gateway's claim is unchanged). A look that fails after the first answers nothing; a failing first look refuses as before. The board asks again at once after a long poll that waited and found nothing, and pauses five seconds as before when the answer came back at once (an older server, or an error), so a server that ignores `wait` is not hammered.
  - `startedAt` is the board's clock and `claimed_at` the database's, so `claim→play` includes any clock difference between them (the Pi keeps time by NTP).
- **Group 6, the web, scenes and notes.** A Channel entry carries `saidAloud` on a Mate's said-aloud line; the web draws it as that Mate's line with "said aloud" beside its name and its words in italics, and a screen reader hears "Name, aloud: …". The other Mates see it in `recent` as `saidAloud`, and the speaking section says what that means. `hears-the-owner` now asks whether the Mate answers the person aloud rather than reporting the words; `mates-name-each-other` and `looks-for-itself` are new. The epic line and the voice story's design (a "Replaced by" section) are updated. Deviations:
  - The scene runner gained what the new scenes need: `director.actsOnItsOwn` in a scene's World (so a look for itself needs nobody), For_Itself proposals and `forItselfUses` in its stand-in database, a speaker state, and two measures, Mate lines said aloud and Outcome_Lines. Rewriting `hears-the-owner.json` also re-laid out its JSON.
  - The scenes are not run here: they need the model and are the owner's, with the live check.
- **Group 6, deploy setting.** `infra/aws/cloud-deploy.sh` passes `SPEECH_ENGINE` to the deploy when it is set, so the owner can deploy once with each engine to fill in the table above. Not run here.

### Fixes after review

- **A refused For_Itself use can no longer loop.** A turn whose only act is a use for itself counts as one Mate line toward the Moment's cap, and its refusal is delivered as a `result` from the Mate's own device (`from: "card"`), not from the Director, so Talkativeness scales it and the cap holds it.
- **The Moment cap is never passed.** With room for one more line, a turn with both words said aloud and a Channel line keeps only the words said aloud, marked `momentCapped`.
- **The long poll stops when the board hangs up.** The claim route aborts when its connection closes before the answer, and `claimAction` makes no further look once aborted. A look already under way when the board leaves can still claim an action; the board's restart recovery and the 15-minute close handle that, as for any lost answer.
- **Words meant to be said aloud are never logged.** A silent turn's raw answer is logged through `loggableAnswer()`, which replaces a `sayAloud` with its length, or gives only the answer's length when it cannot be read.
- **A quiet For_Itself use cannot wait for approval with no line.** `app.mark_for_itself` refuses an action that is `pending` with no `channel_message_id`, and the proposal is rolled back.
- **The unsaid-line refusal clears.** It shows as `myRefusal` until the Mate's next line said aloud, whatever else its Body does; the speaking section explains it, so a Body whose only action is the speaker understands it.
- **The think instruction** defines told as "a line someone said in the channel, or a person near your device speaking to you".
- **A proposal goes with words said aloud** when there is no Channel line, and only when those words will be posted.
- **An action that moves the Body is never For_Itself.** A capability whose entry's verbs include `moves`, and bounded movement, get no `forItself` in its brief; validation drops `forItself` for them; `app.mark_for_itself` refuses them. People see movement in the Channel. This takes in the PTZ cameras (`moves`, `sees`): their Purposes no longer say "use it for yourself", and they have no `useInterval`. Only the board camera's picture-now action is For_Itself among the shipped entries.
- **`app.mark_for_itself` is deterministic.** It reads every entry the Body's models give the capability, in slug order; any entry that gives nothing back or moves refuses it, and the longest `useInterval` holds. It marks only a proposal made in the same transaction (`created_at = now()`).
- **(Superseded by the owner's decision Q2, below.) Accepted deviation: a line queued while the board runs a long action** (a Roomba run or a movement sequence) waits until that action ends, because the agent's action loop is busy, and this build does not restructure the board's action thread. Requirement 7.3 holds while the board is idle, which is when a person is usually talking to it. An owner question.
- Not changed, as directed: senses set to Not using stay hidden from their Mate (the owner's call), and `app.queue_speech` is not given a second check of `saidAloud` (left for later).

### The owner's decisions, and each sense's latest reading

- **Requirement 1.7, each sense's latest reading.** `channel.crew()` gives each Body `senseReadings`: the newest Observation of each of its senses that is In use and not folded away (one `LATERAL … LIMIT 1` per sense, so a busy sense never pushes out a quiet one). `latestOf()` in `channel-work.ts` words it for the sense's brief (`latest`):
  - a state: "Latest: <its summary> (<age>)." always;
  - an event (its entry says `reports: "event"`, or its trigger is an event and its entry does not say `reports: "state"`): "Last happened <age>.";
  - something heard: "Someone last spoke to you <age>." (never the words);
  - a picture sense (a frame read): "Last picture taken <age>." (never the picture).
  An event, speech or picture is given only while it is at most `LATEST_EVENT_MINUTES` old, set to `OLD_READING_MINUTES` (three hours), the age past which the platform already calls a reading old. Ages are "just now", minutes, hours (under two days), then days, from the device's own time when it gave one. The brief's words count `latest`, and it is cut last, after `what` and `purpose`. It is built when the turn is, so it never wakes anyone.
  - Migration 075 gives the robot's state read `reports: "state"` (it wakes its Mate on events, but it is a state: battery, phase), so its value is always given; Down removes it. No other entry needed a key.
  - `latestReports` (the five newest reports overall) is kept as it was: it carries what the device itself sent (`reported`) and the order things happened in, which the briefs do not; they overlap for a busy sense, which costs a few lines of input.
- **Q1, a sense that is off.** A sense the owner set to Not using is now given to its own Mate, with the limit "It is off.", and never its readings (it has no `latest`, and `senseReadings`, `latestReports`, routing and unreported readings still leave it out). The same words replace "The owner has turned it off." for actions and the speaker. This replaces "not as an ability" in Device cards at a glance Requirement 7.3, for a sense; `device-cards-at-a-glance.integration.test.ts` now checks that a Not using sense is listed as off with no reading. A capability that is Not on this device (`hidden_by_owner`) stays hidden, and another Mate's Body in `crew` is never told a sense that is off.
- **Q2, a line said aloud during a long action.** Migration 075 adds `app.claim_device_action(which text)`, an exact copy of 072's `app.claim_device_action()` with one condition added: `'speak'` claims only Speak_Actions, any other value everything else, NULL as before. The 0-argument form is unchanged for older boards. A test compares the new body with 072's plus that line, and checks Down drops it. Its `FOR UPDATE SKIP LOCKED`, as in 072, keeps the two loops from claiming one action twice. The claim route and `claimAction` take `only` ("speak" or "other"); `GET /api/controller/voice-settings` says `speechClaim: true`. Board 0.6.0 starts a second loop, `speech_forever`, in its own thread, but runs it only while the server's voice settings say `speechClaim`: it long-polls `only: "speak"`, hands each line to the existing speaker path (which reports with `keep_ledger`, so it never touches the ledger or the Roomba), and refuses unsent anything else it is ever given. While it runs, the main loop (and a Wi-Fi run's checks) claim `only: "other"`; against an older server the speech loop never claims and the main loop takes everything, as before. The accepted deviation and its owner question are removed.
- **Q3, a camera that only turns to look.** "Moves the Body through space" is read from the entry's verbs: an action whose verbs include `moves` and not `sees` (a run, the dock) is never For_Itself, nor is bounded movement; one that `moves` and `sees` (a camera turning to look) counts as looking. The verbs are already on every entry and say what an action does, so no new key was needed; the cost is that a future action that both moves the Body through space and sees must not list `sees`, or must be given an explicit key then. `ChannelCapability.travels` carries it to the brief and validation, and `app.mark_for_itself` reads the same rule. The PTZ cameras' "use it for yourself" Purposes and `useInterval: 60` are restored.
