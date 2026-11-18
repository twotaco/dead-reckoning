# Implementation Plan: Mates Choose When to Speak

## Overview

The requirements have no design document yet, so each group names the files it changes and what it adds. Each group is one reviewable pull request, built in this order. Groups 1 and 2 add things nothing uses yet. Group 3 switches the Channel over to Perceptions, so the World's behaviour changes there. Groups 4 to 7 build on it.

The worker building any group SHALL NOT run Bedrock (Requirement 8.4). Every model call in tests uses a stub `ChannelModel`, as the existing `apps/api/src/channel-work.test.ts` does. Existing tests change only where this story replaces the behaviour they check (Requirement 9). The PR lists each changed test and the requirement that replaces it. A test of behaviour that should still hold must pass unchanged.

Names for new things are working names and are settled when each group is built. The open questions at the end are not decided here.

## Tasks

- [ ] 1. Give the model contract Perceptions, Thoughts, and Urges
  - [ ] 1.1 Add the Thought types and the validator
    - In `packages/application/src/channel.ts`, add `Perception`, `MateThought` (Urge from 0 to 1, a reason, kept ids, and a short private text) and `validateThought` beside `validateMateTurn`. Export them from `packages/application/src/index.ts`.
    - `validateThought` clamps the Urge to 0 to 1, keeps only citations among the ids the Mate was given, and counts each dropped citation as one Validator_Rescue through `RescueNote`.
    - _Requirements: 1.4, 2.1, 4.1_
  - [ ] 1.2 Write the property test for citations
    - **Property 1: A Thought keeps a citation only when it is among the ids the Mate was given**
    - **Validates: Requirements 4.1**
  - [ ] 1.3 Split choosing from saying in `ChannelModel`
    - Add `think(input)` (one Thought for one Perception) to `ChannelModel`. Keep `speak` for the line, now written from the Thought and returning the line only, with no decision to stay silent.
    - Add the `think` call name to `ValidatorRescue["call"]`.
    - Keep `next`, `heartbeat`, `summarize`, `reflect`, `establish` and `consolidate` unchanged.
    - _Requirements: 2.3_
  - [ ] 1.4 Add the Thought step and the Say-only-what-you-were-given instructions to `BedrockChannelModel`
    - Add a `THINK_SYSTEM` prompt beside `CONSOLIDATE_SYSTEM` and `REFLECTION_SYSTEM`, and an output schema with `additionalProperties: false`. It describes abilities and honesty, and takes tone, purpose and what matters from the World's description and Scenario and the Mate's own profile.
    - The prompt carries what was said most recently by this Mate and the recent Channel, so the Mate can tell when it would repeat itself or someone else.
    - The prompt has the three-way rule: sensed (only its own Body's reports), told (what others said, as told by them), and nothing else may be stated as having happened.
    - Remove any text in the existing `speak` instructions that names a genre, a story, or investigating.
    - _Requirements: 2.7, 4.2, 5.1, 5.2_
  - [ ] 1.5 Write a test that no instruction names a genre
    - Check the assembled `THINK_SYSTEM` and `speak` instructions contain no World-specific word from the cottage fixtures (character names, "cottage", "lightning").
    - _Requirements: 5.1, 5.2_
  - [ ] 1.6 Write unit tests for the Thought and line steps
    - With a stub model: a Thought with an Urge below the threshold produces no `speak` call; a malformed Thought is repaired or dropped by the validator and counted.
    - _Requirements: 1.4, 2.1, 2.3_

- [ ] 2. Store Thoughts, Talkativeness and the Spend_Alarm
  - [ ] 2.1 Add the migration
    - One new migration with the next free number (the latest on main is `1762100000045`; check open PRs when building). It adds:
      - `app.mate_thought`: one row per Thought, with the Mate, the Perception's id and kind, the Urge, the scaled Urge, the reason, the text, the cited ids, whether the Mate spoke, and the Channel message it led to. Row level security by organization and World like `app.turn_input_record`. The character agent may insert and select. No update, no delete.
      - A `spend_alarm_tokens` setting and a `spend_alarm_day` (the last local day it warned) on the World, kept in `environment.director` like `moveBudget`, if the design chooses that. Otherwise a new column with a range check.
      - A `talkativeness` value on each Mate, kept in `mate.profile`. No column needed.
    - The Down Migration section restores the previous state exactly. Update `packages/postgres/MIGRATIONS.md` in the same commit.
    - _Requirements: 1.4, 2.6, 7.1_
  - [ ] 2.2 Add `ThoughtRepository` methods to `packages/postgres/src/channel-repository.ts`
    - `recordThought`, `thoughtsFor(mateId, sinceSequence)`, and `lastSpokenBy(mateId)` returning what it said most recently. Wire them in `packages/postgres/src/repositories.ts` and export the types from `packages/postgres/src/index.ts`.
    - _Requirements: 1.4, 2.7_
  - [ ] 2.3 Write database integration tests
    - With `POSTGRES_TEST_DATABASE_URL` set: a Thought is saved and read back for its own World only; another organization cannot read it; an update and a delete are refused.
    - Run the migration on a freshly created database as well as the existing one.
    - _Requirements: 1.4_
  - [ ] 2.4 Read and write the World's Spend_Alarm and each Mate's Talkativeness
    - In `packages/postgres/src/world-setup-repository.ts`, extend `DirectorSettings` and its validation with the Spend_Alarm, as `moveBudget` is done. Carry it through `packages/postgres/src/world-repository.ts` and `apps/api/src/user-worlds.ts`.
    - Add a Talkativeness setter for a Mate that only a member who may edit the World's setup can call, and give every new Mate the middle value when it is created.
    - _Requirements: 2.6, 7.1_
  - [ ] 2.5 Write tests for the settings
    - An out-of-range Talkativeness or Spend_Alarm is refused; a member who cannot edit the setup is refused; a new Mate has the middle value.
    - _Requirements: 2.6, 7.1_

- [ ] 3. Deliver Perceptions and let each Mate choose
  - [ ] 3.1 Add the `perceive` kind of pending work
    - Add `perceive` to `PendingWorkKind` in `packages/postgres/src/pending-work.ts` and to the `app.pending_work` kind check, in the group's migration (the next free number, after task 2.1's). Down Migration restores the previous check.
    - _Requirements: 1.1-1.3_
  - [ ] 3.2 Add `apps/api/src/perceptions.ts`
    - `perceptionsFor` (new) says who receives a Perception: a reading goes to the Mate whose Body it is; a Channel_Message goes to every Mate except its sender; an action result goes to its own Mate. Director direction and cards follow the same rules as the lines they are today (`toLine` and the `told` filter in `loadScene`).
    - `deliver` (new) enqueues one `perceive` job per receiving Mate, with a dedupe key per Mate and Perception.
    - _Requirements: 1.1-1.3, 1.6_
  - [ ] 3.3 Replace what `observation` and `postMemberMessage` enqueue
    - In `apps/api/src/channel-work.ts`, the `observation` handler enqueues `perceive` for the Mate that owns the Body, no longer `mate_turn`, and a Shared Tool's card is posted as before and delivered to every Mate. `evaluateTrigger` and a Look_Again's `settleLookAgain` stay.
    - `postMemberMessage` delivers the member's message to every Mate and no longer enqueues `mate_turn` for the named Mates or `director_turn` otherwise.
    - A Mate's posted line is delivered the same way, from the `perceive` handler (task 3.4), not from `director_turn`.
    - _Requirements: 1.1-1.3, 1.6, 2.4_
  - [ ] 3.4 Add the `perceive` handler
    - For one Mate and one Perception: build the Thought input from the same scene `mate_turn` loads today (`loadScene`, `innerLife`, `recall`, `crewMember`), call `think` through `metered`, save the Thought, and keep the Perception in the Mate's memory (task 3.6).
    - When the scaled Urge (Urge times Talkativeness) reaches the Speak_Threshold, call `speak` and post the line as `mate_turn` does today (message, `insertTurnInputRecord`, proposal handling, refused proposals). Move that part of `mate_turn` into a function both can use, so the physical proposal rules are untouched.
    - _Requirements: 1.4, 2.1, 2.3, 2.4_
  - [ ] 3.5 Order Mates who want to speak at the same moment, and cap the Moment
    - Collect each receiving Mate's Thought for a Perception, then let the highest scaled Urge speak first. The others think again after hearing that line, as new Perceptions, before anyone else speaks.
    - Track the Moment from the Perception that began it, and stop delivering the Mates' own lines as Perceptions at the Moment_Cap, recording that the cap was reached. This replaces `RUNAWAY_FUSE`.
    - A member's line, a new reading, or an action result starts a new Moment.
    - _Requirements: 2.2, 2.4, 2.5_
  - [ ] 3.6 Keep each Perception in memory
    - Keep each Perception with the Source from Grounded memory and continuity: sensed for its own Body's readings, told for Channel_Messages. Use `continuityForSave` and the Source types in `packages/application/src/memory.ts`. Do not add a second memory path.
    - _Requirements: 1.5_
  - [ ] 3.7 Retry a failing step and go on
    - A `think` or `speak` call that fails is retried a bounded number of times by the existing worker backoff (`apps/api/src/worker.ts`). After the last retry the Perception is kept with no Thought and the job is closed, not left to fail for good with the World waiting.
    - One Mate's retry does not hold up another Mate's `perceive` job or another World's jobs.
    - A retry never calls `deviceActions.propose` or any physical action path: a proposal is made only from the first successful `speak` of a Thought, and a retried job that finds its line already posted does nothing.
    - _Requirements: 6.1-6.3_
  - [ ] 3.8 Take the Director out of choosing speakers
    - Remove the `director_turn` handler's choice of who speaks next and its `RUNAWAY_FUSE` and `wrapUpLater` calls from the chain. Keep the Director's other jobs: the Heartbeat and the refusal message in the Channel. `wrap_up` still runs after a quiet period and still folds lines into the summary and reflection.
    - When the Heartbeat's choice names a Mate, deliver the Director's request to that Mate as a Perception, so it thinks about it before it speaks (see the open question on this).
    - _Requirements: 2.4, intro_
  - [ ] 3.9 Write the property tests
    - **Property 2: A reading reaches only the Mate whose Body sensed it, and a Channel line reaches every Mate except its sender**
    - **Validates: Requirements 1.1, 1.2, 1.3**
    - **Property 3: A Mate speaks exactly when its scaled Urge reaches the Speak_Threshold**
    - **Validates: Requirements 2.1, 1.6**
    - **Property 4: A Moment never holds more Mate lines than the Moment_Cap, and a cap reached is recorded**
    - **Validates: Requirements 2.5**
  - [ ] 3.10 Write unit and integration tests for the loop
    - Cover, with a stub model and `POSTGRES_TEST_DATABASE_URL` set: a reading yields a kept Thought and no line when the Urge is low; two Mates above the threshold speak in order of scaled Urge and the second thinks again after the first; a failing `think` leaves a Perception with no Thought and the other Mate still gets its Perception; a retried `speak` posts one line and proposes no action twice.
    - Update the existing `apps/api/src/channel-work.test.ts` and `apps/api/src/channel-memory.test.ts` cases that expect a reading to start a turn or the Director to pick the next speaker. List each in the PR with the requirement (3.11 or 3.12 of the frozen spec, replaced by Requirements 1 and 2 here).
    - _Requirements: 1.1-1.6, 2.1-2.5, 6.1-6.3_

- [ ] 4. Checkpoint: build, lint, and test
  - Run `npm run build`, `npm run lint` and `npm test` with `POSTGRES_TEST_DATABASE_URL` set, and report the counts, including whether the database tests ran.

- [ ] 5. Let the Mate who knows answer
  - [ ] 5.1 Tell a Thought it was spoken to
    - When a member's message names a Mate (`mentionedMates` in `packages/application/src/channel.ts`, `addresseeMateIds` on the message), the `think` input for that Mate says it was spoken to. It may still stay silent.
    - _Requirements: 3.1, 3.4_
  - [ ] 5.2 Tell each Thought what only its Mate perceived since the member's last message
    - When a member asks the room a question, add to each Mate's `think` input the readings its own Body reported since that member's last message in the Channel (the same `latestReports` data `mate_turn` already builds), marked as the Mate's alone.
    - _Requirements: 3.2_
  - [ ] 5.3 Answer "what happened while I was away"
    - Give each Mate's `think` input the readings it perceived since the member's last message that the member has not already been told (not cited by a Channel message after that point), so the Mates who perceived them can say them. Do not write the answer in code.
    - _Requirements: 3.3_
  - [ ] 5.4 Write the tests
    - With a stub model: a message that names a Mate marks that Mate's input; a question to the room gives each Mate only its own Body's readings since the member's last message; a reading already cited in a later message is left out; no Mate is forced to speak.
    - **Property 5: A Mate's "perceived since" list contains only readings its own Body reported**
    - **Validates: Requirements 3.2, 3.3, 1.1**
    - _Requirements: 3.1-3.4_

- [ ] 6. Keep to what was given: pictures and labels
  - [ ] 6.1 Give a picture to the right Thought
    - A Mate's `think` input carries the image from its own Body's still (through the existing `StillReader` in `apps/api/src/channel-work.ts`, `sceneRecallTurn` and the `sensed` block). Another Mate's input carries it only after the capturing Mate has shown it: its message has `mediaIds` and a `picture` request, which `mate_turn` already writes when `showImage` is true.
    - _Requirements: 4.3_
  - [ ] 6.2 Label a description of a picture as interpretation
    - A Mate's description of a picture is stored and passed on as that Mate's interpretation or speculation, never as a Factual_Record. Reuse the labels in `packages/application/src/memory.ts` (`Source`, "concluded") and the `picture` request field.
    - _Requirements: 4.4_
  - [ ] 6.3 Keep a Thought from stating what it was not given
    - The `think` and `speak` instructions say a Mate states as sensed only its own Body's reports, as told what others said, and nothing else as having happened. The validator in task 1.1 already drops citations it was not given; this task adds the check that a line citing an Observation id (`observationIds` on the posted message) cites only ones the Mate was given.
    - _Requirements: 4.1, 4.2_
  - [ ] 6.4 Write the tests
    - Another Mate's input has no image before the capturing Mate shows it, and has it after; a picture description is labeled as interpretation; a line may cite only Observation ids its Mate was given.
    - **Property 6: A Mate is never given a picture its own Body did not capture before the capturing Mate shows it**
    - **Validates: Requirements 4.3**
    - _Requirements: 4.1-4.4_

- [ ] 7. Let the owner set the life: Talkativeness and the Spend_Alarm
  - [ ] 7.1 Add the Talkativeness setting to the World's setup page
    - In `apps/mission-control/src/MakerPages.tsx`, add a Talkativeness control for each Mate, shown to members who may edit the World's setup, saved through the setter from task 2.4. Read the host components' real props from source before using them.
    - _Requirements: 2.6_
  - [ ] 7.2 Add the Spend_Alarm field and warning
    - Add the Spend_Alarm field next to the Move_Budget field in World settings (`MakerPages.tsx`, saved through the route in `apps/api/src/app.ts` that already carries `moveBudget`).
    - Count the World's model tokens each local day from `app.model_usage_record` (written by `insertModelUsageRecord` in `metered`), in the World's own time zone. When the total passes the alarm, show the warning on the World page, once that local day, to members who may edit the World's setup. It stops nothing and delays nothing.
    - _Requirements: 7.1, 7.2_
  - [ ] 7.3 Write the tests
    - Component tests for both fields and the warning (shown to an editor, hidden from others, shown once per local day). A unit test that passing the alarm changes no job's timing and no Mate's Urge.
    - _Requirements: 2.6, 7.1, 7.2_

- [ ] 8. Let a maker read Thoughts and Urges
  - [ ] 8.1 Add Thoughts to the turn facts
    - Extend `app.agent_read_turn_facts` and `turnFacts` in `packages/postgres/src/agent-read-repository.ts` (new migration, next free number) so the facts for a Channel entry include the Thought and Urge behind it, beside what the Mate said. Keep the tool's current fields.
    - _Requirements: 8.3_
  - [ ] 8.2 Write the tests
    - Extend `apps/api/src/mcp/read-tools.test.ts` and `apps/api/src/mcp/read-tools.integration.test.ts` for the new fields, and check an agent connection of another World still cannot read them.
    - _Requirements: 8.3_

- [ ] 9. Measure it in Scene Evals
  - [ ] 9.1 Add the new measures to `apps/api/scripts/scene-test.ts`
    - Report for each run: Mate lines, the share of readings spoken about, Thoughts kept against lines spoken, repeated phrases, and how often a member's question was answered by a Mate that perceived the answer. Use `freshness` from `packages/application/src/freshness.ts` for repeated phrases.
    - _Requirements: 8.1_
  - [ ] 9.2 Check every Mate line against what that Mate was given
    - Add a code check beside the existing ones that lists each detail stated as fact that no Perception or memory the Mate was given contained.
    - _Requirements: 4.5_
  - [ ] 9.3 Add the two-World simulated day
    - Add a calm home scene and a story scene under `apps/api/scripts/scenes/`, with the day's readings and one member question, built from `apps/api/scripts/prototype/simulated-day.ts` and `apps/api/scripts/channel-day-fixture.ts`. Run both on the same code and report them side by side.
    - _Requirements: 8.2_
  - [ ] 9.4 Update the existing scenes and write the tests
    - Update `cottage.json`, `house-watch.json`, `live-repeats.json`, `moving-search.json` and `return-visit.json` only where a Perception changes how a scene is played, and keep their checks. Extend `apps/api/src/scene-fixtures.test.ts` for the new scenes and measures. The worker does not run `npm run scene:eval`; the owner's side runs it.
    - _Requirements: 4.5, 8.1, 8.2, 8.4_

- [ ] 10. Record the replaced requirements
  - Add one row each to the frozen spec's "Replaced requirements" table for 3.11, 3.12, 5.13, 8.10, and the spending-alarm sentence of 3.13, naming this story and the date. This is the only edit the frozen spec receives.
  - Check that each replaced requirement is restated in full in the requirement here that replaces it (3.11 and 3.12 in Requirements 1 and 2, 5.13 and 8.10 in Requirement 4, 3.13's sentence in Requirement 7).
  - _Requirements: 9.1_

- [ ] 11. Final checkpoint
  - Run `npm run build`, `npm run lint` and `npm test` with `POSTGRES_TEST_DATABASE_URL` set, and report the counts, including whether the database tests ran.
  - Ask the owner's side to run the two-World day and the existing scenes, and compare the numbers from task 9.1 with the results in `docs/research/how-mates-live-in-a-world.md`.

## Notes

- Groups 1 and 2 can be built in either order. Group 3 needs both.
- Group 3 changes how the whole Channel behaves. It is built last of the three database and model groups so the earlier ones can be reviewed on their own.
- Every group adds its own tests. No test is optional.

## Open questions

The requirements do not settle these and the code cannot answer them. They need the owner before the group that depends on them.

1. **Speak_Threshold, Moment_Cap, the middle Talkativeness, and the retry count** (tasks 2.4, 3.4, 3.5, 3.7). The requirements say "one platform value" and "a bounded number" and give no numbers. The research day shows 41 Thoughts for 6 lines and 71 for 21, but does not say what threshold produced them.
2. **How a Heartbeat wakes a Mate** (task 3.8). The introduction says the Heartbeat "wakes a Mate through this story's Perceptions". Today the Director's Heartbeat choice names a Mate and gives it a request. Is that request delivered as a Perception that the Mate thinks about (and may ignore), or does the named Mate still get a turn that speaks?
3. **Which Thoughts become Memories** (task 3.6). Requirement 1.5 keeps each Perception in memory by the Grounded memory rules, and 1.4 keeps every Thought. With about 70 Thoughts a day, are all of them Memories, or only those above an importance? And who gives the importance: the Thought step, as the research note says, or the existing reflection?
4. **What counts as "asks the room a question"** (task 5.2). Does code detect a question (a question mark, or no Mate named), or does the Thought decide? Detecting it in code risks a rule that does not fit every language.
5. **What "has not already been told" means** (task 5.3). Is a reading "told" when any Channel message cites it, or only when a message after the member's last one does? A card from a Shared Tool is cited as soon as it is posted.
6. **Where Talkativeness is stored** (task 2.1). In the Mate's `profile` JSON, which the existing profile editing and `mission-control.ts` already carry, or a new column? A column makes the range check simple, and the profile needs no migration.
7. **What the Spend_Alarm counts** (task 7.2). Input plus output tokens, or output only? What unit does the owner type, and is a World with no alarm set simply never warned?
8. **Direction and refusal lines** (task 3.2). Today the Director's direction lines are private stage direction and are filtered from what Mates are told (`scene.told`). Are the Director's refusal messages (a proposal that did not go ahead) Perceptions for the Mate it names? The requirements list three kinds and this fits the third, but it is not said.
9. **A Mate with no Body** (task 3.2). It perceives Channel lines but no readings. The requirements do not say whether it thinks about every line or is exempt. Taken literally, it does.
