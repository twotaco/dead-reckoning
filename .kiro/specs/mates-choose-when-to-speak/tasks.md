# Implementation Plan: Mates Choose When to Speak

## Overview

The requirements have no design document yet, so each group names the files it changes and what it adds. Names for new things are working names, settled when each group is built.

**One branch, one pull request.** The groups below are commits on one branch, `story/mates-choose-when-to-speak`, and the story ends in one pull request. They are not separate pull requests. **Nothing deploys until every group is built.** Group 3 switches the Channel to Perceptions before groups 5 and 6 add "the Mate who knows answers" and "say only what you were given". A deploy between them would ship the faults the simulated day found: invented sensor details, and a member's "what did I miss?" going unanswered. Groups 1 and 2 add things nothing uses yet.

**Group 11 came later.** It was added on 20 November 2026, after the story went live, and is built on its own branch and pull request.

**Group 13 came later still.** It was added on 24 November 2026 as an enhancement to this story rather than a story of its own: the Mate form's character fields (Requirement 10) and two instruction rules (Requirements 4.8 and 4.9). Its prompt changes were measured with scene evals before and after, so its worker did call a real model.

The worker building any group SHALL NOT call a real model (Requirement 8.4). Every model call in tests uses a stub `ChannelModel`, as `apps/api/src/channel-work.test.ts` does. Existing tests change only where this story replaces the behaviour they check (Requirement 9). The pull request lists each changed test and the requirement that replaces it. A test of behaviour that should still hold must pass unchanged.

## Decisions

Owner decisions, 18 November 2026. The tasks below use them.

1. **Numbers.** Speak_Threshold is 0.6. Talkativeness runs from 0.5 (quiet) to 1.5 (chatty), and a new Mate starts at 1.0. Talkativeness scales only unprompted speech: when the Perception is a member's Channel_Message, the Speak_Threshold applies to the unscaled Urge, and Mates answering a member are compared by their unscaled Urges (added 18 November 2026 after a quiet Mate's Urge of 0.85 scaled to 0.595 and went unspoken). Addressed Perceptions are unscaled too (added 20 November 2026 after a Director's heartbeat request of 0.85 to a 0.7 Talkativeness Mate scaled to 0.595 and went unspoken): a request addressed to one Mate, whether a Director's heartbeat request or a Channel line that names it, is compared by its unscaled Urge, like a member's message. Ties in scaled Urge go to the Thought with the higher importance, then to the Mate that has spoken fewest lines in the Moment, then to the lowest Mate id (added 20 November 2026 after Gemini's coarse Urges made ties common and Mate id gave 'What did I miss?' to the wrong Mate). Moment_Cap is 6 Mate lines. A failing step is retried by the worker's existing 3 attempts (`max_attempts` in `app.pending_work`).
2. **One job per Perception.** A `perceive` job is one Perception, not one Mate. It thinks for every receiving Mate in parallel, then lets the Mate with the highest scaled Urge speak, and the spoken line becomes the next Perception. Per-Mate jobs would need a barrier to compare Urges.
3. **A Heartbeat request** reaches its Mate as a Perception that the Mate thinks about and may ignore. No turn is forced.
4. **Thoughts are stored as Thoughts** in a new table, `app.mate_thought`, and are not Memories. Memories still come from the existing reflection at wrap-up, which is now also given the exchange's Thoughts and their importance. The Thought step gives the importance.
5. **No code detects questions.** Every member message gives each Mate's Thought what that Mate alone perceived since the same member's previous message. The Mate decides whether it answers anything.
6. **A reading counts as told** once a Channel line after the member's previous message cites it, or when it was posted as a card.
7. **Talkativeness lives in the Mate's `profile`** (`app.mate.profile`, a JSON column that already exists) and is validated in the application. No column.
8. **The Spend_Alarm** counts input plus output tokens per local day. The owner enters tokens per day. No alarm set means never warned.
9. **A Director message "didn't go ahead"** is a Perception for the Mate it names (the result of its own action). Direction lines stay private to the Director and the owner.
10. **A Mate with no Body** thinks about every Channel line like the others.
11. **Urge from what the Mate holds, as a step** (owner, 20 November 2026). The scene runs on Gemini 3.8 Flash gave inconsistent Urges, and the instructions were a general cause: they asked each Mate to judge whether someone else was better placed, which it cannot know, and asked for a decimal that Gemini gives in coarse steps anyway. A Mate now picks one of four Urge_Steps from what it holds, and the platform maps them: nothing 0.1, small 0.4, new 0.7, new and matters now 0.9. With the Speak_Threshold of 0.6 and Talkativeness from 0.5 to 1.5: an addressed Mate speaks for new or above; unprompted, new speaks at Talkativeness 0.86 and above, new and matters now at 0.67 and above, and small only at 1.5. A Mate at 0.5 does not speak unprompted. Scaling and ties are unchanged.
12. **Structure in fields, not prose** (owner, 20 November 2026). What the instructions talk about is a named field in the input: where a memory came from is a field, not a text prefix, and the ids a Mate may return are limited by the response format of each request. Free text stays free: the thought, the reason, the line and the picture note. The instructions are put together for each Mate from the sections that apply to its Body, with the exact text in `prompts.md`. Each request puts its data first and the task last, as Google's Gemini 3 guidance says. No rule is written for one situation.
13. **A character in three fields beyond the quick ones** (owner, 24 November 2026). Beyond name, who they are and traits, the form has only voice, background and sample lines; how a Mate sees things and its running jokes go in the background. The older `lens`, `recurringConcerns` and `establishedFacts` stay readable, so no data migration is needed: the form shows them folded into the background, and its first save replaces them. Owners are expected to start from a model draft and edit it, so drafting from a brief comes with the form.

## Tasks

- [x] 1. Give the model contract Perceptions, Thoughts, and Urges
  - [x] 1.1 Add the Thought types and the validator
    - In `packages/application/src/channel.ts`, add `Perception`, `MateThought` (Urge from 0 to 1, importance from 1 to 5, a reason, a short private text, and the ids it rests on) and `validateThought` beside `validateMateTurn`. Export them from `packages/application/src/index.ts`.
    - `validateThought` clamps the Urge to 0 to 1 and the importance to 1 to 5, keeps only citations among the ids the Mate was given, and counts each dropped citation as one Validator_Rescue through `RescueNote`.
    - _Requirements: 1.4, 2.1, 4.1_
  - [x] 1.2 Write the property test for citations
    - **Property 1: A Thought keeps a citation only when it is among the ids the Mate was given**
    - **Validates: Requirements 4.1**
  - [x] 1.3 Split choosing from saying in `ChannelModel`
    - Add `think(input)` (one Thought for one Perception, for one Mate) to `ChannelModel`. `speak` stays for the line, written from the Thought, and no longer decides whether to stay silent.
    - Add `think` to `ValidatorRescue["call"]`.
    - `next`, `heartbeat`, `summarize`, `reflect`, `establish` and `consolidate` stay as they are, apart from task 3.7.
    - _Requirements: 2.3_
  - [x] 1.4 Add the Thought step and the say-only-what-you-were-given rules to `BedrockChannelModel`
    - Add a `THINK_SYSTEM` prompt beside `CONSOLIDATE_SYSTEM` and `REFLECTION_SYSTEM`, and an output schema with `additionalProperties: false`. The prompt describes abilities and honesty, and takes tone, purpose and what matters from the World's description and Scenario and the Mate's own profile.
    - The input carries what this Mate said most recently and the recent Channel, so the Mate can tell when it would repeat itself or someone else.
    - The prompt has the three-way rule: sensed (only its own Body's reports), told (what others said, as told by them), and nothing else may be stated as having happened.
    - Remove any text in the existing `speak` instructions that names a genre, a story, or investigating.
    - _Requirements: 2.7, 4.2, 5.1, 5.2_
  - [x] 1.5 Write a test that no instruction names a genre
    - Check the assembled `THINK_SYSTEM` and `speak` instructions contain no World-specific word from the scene fixtures (character names, "cottage", "lightning").
    - _Requirements: 5.1, 5.2_
  - [x] 1.6 Write unit tests for the Thought and line steps
    - With a stub model: a Thought with a scaled Urge below the threshold produces no `speak` call; a malformed Thought is repaired or dropped by the validator and counted.
    - _Requirements: 1.4, 2.1, 2.3_

- [x] 2. Store Thoughts, Talkativeness and the Spend_Alarm
  - [x] 2.1 Add the migration
    - One new migration with the next free number (the latest on main is `1762100000049`; check open PRs when building). It adds `app.mate_thought`, which is new: no earlier migration has it. One row per Thought, with the organization, World and Mate, the Perception's id and kind, the Moment's id, the Urge, the scaled Urge, the importance, the reason, the text, the cited ids, whether the Mate spoke, and the Channel message it led to. The table also carries `after_sequence`, the newest Channel message when the Thought was saved, which `thoughtsFor` and `thoughtsForExchange` read by. It is unique per Mate and Perception, so a retried job cannot save a Thought twice. Row level security by organization and World like `app.turn_input_record`. The character agent may insert and select. A Thought is saved before the Mate speaks and kept for a retry, so a second migration (the next free number after the first) lets the character agent mark it as spoken: UPDATE only on `spoke` and `channel_message_id`, a policy scoped like the insert policy, and a trigger that allows only `channel_message_id` going from null to a line together with `spoke = true`, once. A third migration (the next free number) closes a gap: the foreign key to the line skips row security, so a BEFORE INSERT check (when `channel_message_id` is not null) and the once-only trigger both require that the line exists in `app.channel_message` with the same organization and World as the Thought, `sender_kind = 'mate'` and `sender_mate_id` equal to the Thought's Mate. Nothing else updates a Thought and nothing deletes one. The repository method is `markThoughtSpoke(environmentId, mateId, perceptionId, messageId)`.
    - It adds the Spend_Alarm (tokens per day) and the last local day it warned. They are kept in `environment.director` beside `moveBudget` (a JSON column that already exists, so no new column), unless the design chooses otherwise. Talkativeness needs nothing here: it lives in `app.mate.profile`.
    - The Down Migration section restores the previous state exactly. Update `packages/postgres/MIGRATIONS.md` in the same commit.
    - _Requirements: 1.4, 2.6, 7.1_
  - [x] 2.2 Add the Thought methods to `packages/postgres/src/channel-repository.ts`
    - `recordThought`, `thoughtsFor(mateId, sinceSequence)`, `thoughtsForExchange(fromSequence, toSequence)` and `lastSaidBy(mateId)`. Wire them in `packages/postgres/src/repositories.ts` and export the types from `packages/postgres/src/index.ts`.
    - _Requirements: 1.4, 2.7_
  - [x] 2.3 Write database integration tests
    - With `POSTGRES_TEST_DATABASE_URL` set: a Thought is saved and read back for its own World only; another organization cannot read it; a delete and any update other than marking it spoken are refused; marking it spoken works once, a second mark or a change of the line is refused, another World, organization or principal cannot mark it, and a Thought not marked stays unspoken; saving a second Thought for the same Mate and Perception is refused; a Thought cannot be saved with, or marked with, a line of another Mate (the Director, or a second Mate in the same World), another World or another organization, and its own Mate's line is accepted.
    - Run the migration on a freshly created database as well as the existing one.
    - _Requirements: 1.4_
  - [x] 2.4 Read and write Talkativeness and the Spend_Alarm
    - Talkativeness: add `talkativeness` (0.5 to 1.5) to the Mate profile written in `packages/postgres/src/world-setup-repository.ts` where a Mate is added (about line 115, new Mates get 1.0) and updated (about line 179), and validate it there. A Mate whose profile has no value reads as 1.0. Only a member who may edit the World's setup can change it.
    - Spend_Alarm: extend `DirectorSettings` and its validation in the same file with the alarm, as `moveBudget` is done. Carry it through `packages/postgres/src/world-repository.ts`, `apps/api/src/user-worlds.ts` and the route in `apps/api/src/app.ts` that already carries `moveBudget`.
    - _Requirements: 2.6, 7.1_
  - [x] 2.5 Write tests for the settings
    - A Talkativeness below 0.5 or above 1.5 is refused; an alarm that is not a positive whole number is refused; a member who cannot edit the setup is refused; a new Mate has 1.0; a Mate with no value reads as 1.0.
    - _Requirements: 2.6, 7.1_

- [x] 3. Deliver Perceptions and let each Mate choose
  - [x] 3.1 Add the `perceive` kind of pending work
    - Add `perceive` to `PendingWorkKind` in `packages/postgres/src/pending-work.ts` and to the kind check on `app.pending_work`, in a new migration with the next free number. The Down Migration restores the check as it was.
    - A `perceive` job carries one Perception (its kind, its id), the ids of the Mates who receive it, the Moment's id, and the number of Mate lines the Moment holds so far.
    - _Requirements: 1.1-1.3_
  - [x] 3.2 Add `apps/api/src/perceptions.ts`
    - `receiversOf` (new) says who receives a Perception: a reading goes to the Mate whose Body it is; a Channel_Message from a member, a Mate, or a card goes to every Mate except its sender; the result of a Mate's own action, and a "didn't go ahead" Director message, go to the Mate they name. Direction lines are delivered to no one.
    - `deliver` (new) enqueues one `perceive` job for the Perception, with a dedupe key per Perception.
    - A Mate with no Body receives Channel lines like the others.
    - _Requirements: 1.1-1.3, 1.6_
  - [x] 3.3 Replace what `observation` and `postMemberMessage` enqueue
    - In `apps/api/src/channel-work.ts`, the `observation` handler delivers the reading as a Perception to the Mate whose Body it is, and no longer enqueues `mate_turn`. A Shared Tool's card is posted as now and delivered through `deliver`. `evaluateTrigger` and `settleLookAgain` stay.
    - `postMemberMessage` delivers the member's message through `deliver` and no longer enqueues `mate_turn` for named Mates or `director_turn` otherwise. A member's message starts a new Moment.
    - A refused proposal's Director message in the `mate_turn` handler is delivered as a Perception to the Mate it names.
    - _Requirements: 1.1-1.3, 1.6, 2.4_
  - [x] 3.4 Add the `perceive` handler
    - Load the scene once, as `mate_turn` does today (`loadScene`, `innerLife`, `recall`, `crewMember`). Ask every receiving Mate for its Thought in parallel, each call through `metered`, and save each Thought with `recordThought`. A Mate is never told its own Talkativeness: only the platform scales the Urge.
    - Scale each Urge by the Mate's Talkativeness, except when the Perception is a member's Channel_Message: then the Urge is used unscaled (and so is the stored `scaled_urge`). If the highest scaled Urge reaches 0.6, call `speak` for that Mate only and post its line as `mate_turn` does today (the message, `insertTurnInputRecord`, the proposal handling, the refused-proposal message). Move that part of `mate_turn` into a function both use, so the rules for physical proposals are untouched.
    - The speaker's Thought is marked with `markThoughtSpoke` in the same transaction as posting the line, so a Thought is spoken exactly when its line exists. A retry that finds the Thought already marked spoke skips that Mate and posts nothing. A Mate's line is the next Perception: deliver it through `deliver` in the same transaction as the post, in the same Moment. The Mates who did not speak think again about it, and no one speaks twice from one Perception.
    - If no scaled Urge reaches 0.6, nobody speaks and the job ends. Two Mates with the same scaled Urge are ordered by Mate id.
    - _Requirements: 1.4, 2.1, 2.2, 2.3, 2.4_
  - [x] 3.5 Cap the Moment
    - A Moment ends when no Mate speaks, or when it holds 6 Mate lines. At 6, the last line is not delivered as a Perception and is marked `momentCapped` in its `request` field (a JSON field that already exists on `app.channel_message`, so no migration), so the cap is recorded. A new reading, member message or action result starts a new Moment. The note that a proposal "didn't go ahead" stays in the Moment of the line that proposed it, so a Mate that proposes, is refused and proposes again meets the cap; at the cap the note is posted but not delivered.
    - This replaces `RUNAWAY_FUSE` in `apps/api/src/channel-work.ts`.
    - _Requirements: 2.5_
  - [x] 3.6 Give the exchange's Thoughts to the reflection
    - Add the exchange's Thoughts, with their importance, to `ReflectionInput` in `packages/application/src/channel.ts` and to `REFLECTION_SYSTEM`. Read them with `unreflectedThoughts`: the Thoughts newer than `world_summary.thoughts_through` (migration 054), which each wrap-up moves forward when it saves the summary. A Channel position cannot tell them apart, because a reading's Thought is saved at the newest line's position and leaves no line. Perceptions reach memory through this reflection, as sensed for a Mate's own Body's readings and as told for Channel_Messages, by the existing `ExchangeRecords` and `grownContinuity` in `apps/api/src/channel-work.ts` and the Source types in `packages/application/src/memory.ts`. No second memory path.
    - The `wrap_up` handler reflects every Mate that has Thoughts in the exchange, not only the Mates who spoke, and runs when an exchange has Thoughts even if it has fewer than `WRAP_UP_MIN_LINES` lines. It also runs when no line follows the summary: the summary stands as it was and only the Thoughts are reflected on. A Moment's end enqueues it as `wrapUpLater` does today.
    - _Requirements: 1.5_
  - [x] 3.7 Retry a failing step and go on
    - A `think` call that fails does not fail the job at once. The Thoughts that succeeded are saved, and the job then fails so the worker retries it (`apps/api/src/worker.ts`, 30 seconds times the attempt). On a retry, a Mate that already has a Thought for this Perception is skipped. On the last of the 3 attempts, a Mate whose `think` still fails is kept with no Thought and the job goes on.
    - A failing `speak` is retried the same way, and after the last attempt that Perception ends with no line. One World's retry does not hold up another World's jobs, and a retry never calls `deviceActions.propose` or any physical action path: a proposal is made only after the line is posted, and a retried job that finds its line already posted does nothing. A retry that finds the speaker's Thought already marked spoke (`markThoughtSpoke` ran in the same transaction as the post) skips it.
    - The Director's `director_turn` no longer chooses who speaks. Remove that choice, leave `next` unused by the Channel, and keep the Heartbeat and the refusal message.
    - _Requirements: 2.4, 6.1-6.3_
  - [x] 3.8 Make a Heartbeat request a Perception
    - When the Heartbeat's choice names a Mate and a request, deliver it as a Perception to that Mate only, as a new Moment. The Mate thinks about it and may stay silent. Nothing forces a turn.
    - _Requirements: 2.4, introduction_
  - [x] 3.9 Write the property tests
    - **Property 2: A reading reaches only the Mate whose Body sensed it, and a Channel line reaches every Mate except its sender**
    - **Validates: Requirements 1.1, 1.2, 1.3**
    - **Property 3: A Mate speaks exactly when its scaled Urge is the highest and reaches the Speak_Threshold**
    - **Validates: Requirements 2.1, 2.2, 1.6**
    - **Property 4: A Moment never holds more than 6 Mate lines, and a cap reached is recorded**
    - **Validates: Requirements 2.5**
  - [x] 3.10 Write unit and integration tests for the loop
    - With a stub model and `POSTGRES_TEST_DATABASE_URL` set: a reading yields a kept Thought and no line when the Urge is low; two Mates above the threshold, the higher one speaks and the other thinks again about its line; a failing `think` is retried and, on the third attempt, leaves that Mate with no Thought while the other Mate's Thought and the line stand; a retried job posts one line and proposes no action twice; a "didn't go ahead" message reaches only the Mate it names; a Direction line reaches no one.
    - Update the existing cases in `apps/api/src/channel-work.test.ts` and `apps/api/src/channel-memory.test.ts` that expect a reading to start a turn or the Director to pick the next speaker. List each in the PR with the requirement (3.11 or 3.12 of the frozen spec, replaced by Requirements 1 and 2 here).
    - _Requirements: 1.1-1.6, 2.1-2.5, 6.1-6.3_

- [x] 4. Checkpoint: build, lint, and test
  - Run `npm run build`, `npm run lint` and `npm test` with `POSTGRES_TEST_DATABASE_URL` set, and report the counts, including whether the database tests ran. Do not deploy.

- [x] 5. Let the Mate who knows answer
  - [x] 5.1 Tell a Thought it was spoken to
    - When a member's message names a Mate (`mentionedMates` in `packages/application/src/channel.ts`, `addresseeMateIds` on the message), that Mate's `think` input says it was spoken to. It may still stay silent.
    - _Requirements: 3.1, 3.4_
  - [x] 5.2 Give every Thought what only its Mate perceived since the member's previous message
    - For every member message, no matter what it says, each receiving Mate's `think` input gets the readings its own Body reported since that member's previous message in the Channel (the data behind `latestReports` in `mate_turn`), marked as its own. No code decides whether the message is a question.
    - _Requirements: 3.2_
  - [x] 5.3 Leave out what the member has been told
    - From that list, leave out a reading once a Channel line after the member's previous message cites it (`observationIds` on `app.channel_message`), or when it was posted as a card. What is left is what the member has not been told, so the Mates who perceived it can say it. Do not write the answer in code.
    - _Requirements: 3.3_
  - [x] 5.4 Write the tests
    - With a stub model: a message that names a Mate marks that Mate's input; any member message gives each Mate only its own Body's readings since the member's previous message; a reading cited in a later line, or posted as a card, is left out; no Mate is forced to speak.
    - **Property 5: A Mate's "perceived since" list contains only readings its own Body reported and no reading the member has been told**
    - **Validates: Requirements 3.2, 3.3, 1.1**
    - _Requirements: 3.1-3.4_

- [x] 6. Say only what you were given: pictures and labels
  - [x] 6.1 Give a picture to the right Thought
    - A Mate's `think` input carries the image from its own Body's still (the `StillReader` in `apps/api/src/channel-work.ts` and the `sensed` block). Another Mate's input carries it only after the capturing Mate has shown it: its message has `mediaIds` and a `picture` request, which `mate_turn` already writes when `showImage` is true.
    - _Requirements: 4.3_
  - [x] 6.2 Label a description of a picture as interpretation
    - A Mate's description of a picture is stored and passed on as that Mate's interpretation or speculation, never as a Factual_Record. Reuse the labels and Source types in `packages/application/src/memory.ts` and the `picture` request field.
    - _Requirements: 4.4_
  - [x] 6.3 Keep a line from citing what the Mate was not given
    - The validator in task 1.1 drops Thought citations the Mate was not given. Add the same check to the `observationIds` of a posted line, so a line cites only Observation ids its Mate was given.
    - _Requirements: 4.1, 4.2_
  - [x] 6.4 Write the tests
    - Another Mate's input has no image before the capturing Mate shows it, and has it after; a picture description is labeled as interpretation; a line may cite only Observation ids its Mate was given.
    - **Property 6: A Mate is never given a picture its own Body did not capture before the capturing Mate shows it**
    - **Validates: Requirements 4.3**
    - _Requirements: 4.1-4.4_

- [x] 7. Let the owner set the life: Talkativeness and the Spend_Alarm
  - [x] 7.1 Add the Talkativeness setting to the World's setup page
    - In `apps/mission-control/src/MakerPages.tsx`, add a Talkativeness control for each Mate (0.5 quiet to 1.5 chatty), shown to members who may edit the World's setup and saved through task 2.4. Read the host components' real props from source before using them.
    - _Requirements: 2.6_
  - [x] 7.2 Add the Spend_Alarm field and warning
    - Add the Spend_Alarm field (tokens per day) next to the Move_Budget field in World settings (`MakerPages.tsx`).
    - Count the World's input plus output tokens each local day from `app.model_usage_record` (written by `insertModelUsageRecord` in `metered`), in the World's own time zone (`environment.time_zone`). When the total passes the alarm, show the warning on the World page, once that local day, to members who may edit the World's setup. With no alarm set, never warn. The alarm stops nothing and delays nothing.
    - _Requirements: 7.1, 7.2_
  - [x] 7.3 Write the tests
    - Component tests for both fields and the warning (shown to an editor, hidden from others, shown once per local day, never shown with no alarm). A unit test that passing the alarm changes no job's timing and no Mate's Urge.
    - _Requirements: 2.6, 7.1, 7.2_

- [x] 8. Let a maker read Thoughts and Urges
  - [x] 8.1 Add Thoughts to the turn facts
    - Extend `app.agent_read_turn_facts` and `turnFacts` in `packages/postgres/src/agent-read-repository.ts` (a new migration with the next free number, and a Down Migration that restores the function as it was) so the facts for a Channel entry include the Thought and Urge behind it, beside what the Mate said. Keep the tool's current fields.
    - _Requirements: 8.3_
  - [x] 8.2 Write the tests
    - Extend `apps/api/src/mcp/read-tools.test.ts` and `apps/api/src/mcp/read-tools.integration.test.ts` for the new fields, and check an agent connection of another World still cannot read them.
    - _Requirements: 8.3_

- [x] 9. Measure it in Scene Evals
  - [x] 9.1 Add the new measures to `apps/api/scripts/scene-test.ts`
    - Report for each run: Mate lines, the share of readings spoken about, Thoughts kept against lines spoken, repeated phrases, and how often a member's question was answered by a Mate that perceived the answer. Use `freshness` from `packages/application/src/freshness.ts` for repeated phrases.
    - _Requirements: 8.1_
  - [x] 9.2 Check every Mate line against what that Mate was given
    - Add a code check beside the existing ones that lists each detail stated as fact that no Perception or memory the Mate was given contained.
    - _Requirements: 4.5_
  - [x] 9.3 Add the two-World simulated day
    - Add a calm home scene and a story scene under `apps/api/scripts/scenes/`, with the day's readings and one member question, built from `apps/api/scripts/prototype/simulated-day.ts` and `apps/api/scripts/channel-day-fixture.ts`. Run both on the same code and report them side by side.
    - _Requirements: 8.2_
  - [x] 9.4 Update the existing scenes and write the tests
    - Update `cottage.json`, `house-watch.json`, `live-repeats.json`, `moving-search.json` and `return-visit.json` only where a Perception changes how a scene is played, and keep their checks. Extend `apps/api/src/scene-fixtures.test.ts` for the new scenes and measures. The worker does not run `npm run scene:eval`; the owner's side runs it.
    - The fake channel repository in `apps/api/scripts/scene-test.ts` must get `thoughtsAbout`, `recordThought`, `lastSaidBy`, `markThoughtSpoke` and `unreflectedThoughts`, and must stop using handlers for kinds that are no longer queued (such as `mate_turn` and `director_turn` for a reading or a member's message).
    - _Requirements: 4.5, 8.1, 8.2, 8.4_

- [x] 10. Record the replaced requirements
  - Add one row each to the frozen spec's "Replaced requirements" table for 3.11, 3.12, 5.13, 8.10, and the spending-alarm sentence of 3.13, naming this story and the date. This is the only edit the frozen spec receives.
  - Check that each replaced requirement is restated in full in the requirement here that replaces it (3.11 and 3.12 in Requirements 1 and 2, 5.13 and 8.10 in Requirement 4, the sentence of 3.13 in Requirement 7).
  - _Requirements: 9.1_

- [x] 11. Urge from what the Mate holds, and structure in fields
  - [x] 11.1 Urge as a step
    - In `THINK_SCHEMA` (`packages/application/src/channel.ts`), `urge` becomes `{ type: "string", enum: ["nothing", "small", "new", "new_and_matters_now"] }` with the description in `prompts.md`, and `importance` becomes `{ type: "integer", enum: [1, 2, 3, 4, 5] }`.
    - `validateThought` maps the step to its number (Decision 11) and returns both. An unknown step becomes nothing and counts as one Validator_Rescue. `scaleUrge`, `SPEAK_THRESHOLD`, the addressed rule and `chooseSpeaker` are unchanged and work on the number.
    - A new migration with the next free number adds a nullable `urge_step` to `app.mate_thought`, checked against the four steps (null for older Thoughts), and adds `urgeStep` beside `urge` in `app.agent_read_turn_facts`. Its Down Migration restores both as they were. `recordThought` stores the step.
    - _Requirements: 2.10, 8.3_
  - [x] 11.2 Where it came from, as a field
    - The `think` and `mate_turn` inputs give each memory as `{ id, text, from }` and each belief as `{ summary, disposition, from }`, where `from` is a list of `"seen"`, `"told"` and `"concluded"`. `told_by_mate` and `told_by_member` both become `"told"`. Beliefs get it in the `think` input too, which today has none (`apps/api/src/channel-work.ts`, the `forTurn` branch).
    - Stop using `withKinds` for these inputs. Consolidation and reflection keep their own Source kinds unchanged.
    - _Requirements: 4.6_
  - [x] 11.3 A response format for each request
    - Build `THINK_SCHEMA` and `MATE_TURN_SCHEMA` for each request. `cites.items` allows only the ids that request gave; `addressMateIds.items` only the crew's ids; `propose.action` only the Mate's own action ids and the empty string for proposing nothing. Where a list is empty, send no empty enum: give the array `maxItems: 0`.
    - Keep the existing validators and their Validator_Rescues as the backstop, for the Bedrock path too. Keep checking text lengths in code: Gemini does not enforce `maxLength` while it generates.
    - _Requirements: 4.7_
  - [x] 11.4 The instructions, put together for each Mate
    - Replace `SAY_ONLY_WHAT_YOU_WERE_GIVEN`, `THINK_SYSTEM` and `MATE_SYSTEM` with the text in `prompts.md`, word for word. The honesty block is shared by both. The speaking instructions are the "always" section plus the pictures, actions and movement sections, each only when the Mate's Body has it (a sense that gives pictures, any action, `mate.movement`).
    - Each action in the Mate's input carries `noApproval: true` when the platform runs it without approval. Today that is the verb migration 022 runs without approval. Nothing in the instructions names a verb or a device.
    - _Requirements: 2.11, 5.1, 5.5_
  - [x] 11.5 Data first, task last
    - Each `think` and `mate_turn` request puts `task` last in its JSON and ends with the closing line in `prompts.md`. The Director, summary, reflection, facts and consolidation calls are not changed.
    - _Requirements: 5.5_
  - [x] 11.6 Write the tests
    - The step-to-number mapping and its rescue; the stored step and `urgeStep` in turn facts; `from` on memories and beliefs in both inputs, with both told kinds as `"told"`; the per-request enums, including empty lists; the sections included and left out for a Mate with no Body, a Body that only takes pictures, and a moving Body with actions; `noApproval` on the action that needs no approval; `task` last.
    - Existing tests change only where this group replaces what they check, and the pull request lists each one.
    - The worker does not run the scenes. The owner's side runs the six scenes on the instructions before and after this group and compares them.
    - _Requirements: 2.10, 2.11, 4.6, 4.7, 5.5_

- [x] 12. Final checkpoint
  - [x] Run `npm run build`, `npm run lint` and `npm test` with `POSTGRES_TEST_DATABASE_URL` set, and report the counts, including whether the database tests ran.
  - [x] Open the pull request for group 11.
  - [x] Ask the owner's side to run the two-World day and the existing scenes, and compare the numbers from task 9.1 with the results in `docs/research/how-mates-live-in-a-world.md`. Only the owner's scene run can finish this. Done 20 November 2026: see "Results in the real Channel" in that note.

- [x] 13. A Mate's character and the World's Scenario, easy to write, and two instruction rules
  - [x] 13.1 Voice, background and sample lines on the Mate form
    - `CHARACTER_LIMITS` and `characterDetail` in `packages/domain/src/character-schemas.ts`: one set of limits, and a profile's voice, background and lines as the form shows them, with an older profile's lens, concerns and facts folded into the background.
    - `validateCharacter` and the new limits in `world-setup-repository.ts`; `createMate` and `updateMate` take an optional `character`, and an update that gives one removes `lens` and empties `recurringConcerns` and `establishedFacts`. The workspace snapshot carries `character`; the public view sets it to null.
    - `MateFields` in `MakerPages.tsx`: the quick fields first, then "More about them" with voice, background and sample lines (one per line). Long "who they are" text is shortened on cards and lists by `briefly`.
    - `mateSide` in `channel-work.ts` gives `background`; the Thought instructions name it beside identity, voice and lens.
    - _Requirements: 10.1–10.4, 10.8, 10.9_
  - [x] 13.2 Draft a Mate from a brief
    - `mate-draft.ts` in the application package holds the instructions, the JSON schema and `readMateDraft`, which clips every field to the limits. `VertexMateDrafter` asks the Channel's Gemini model in the Channel's project, in the schema, with low thinking. `POST /api/worlds/:id/mates/draft` takes `brief` (up to 12,000 characters) and an optional `name`, and is counted by `#countDesign`.
    - On the form, "Write it for me" sends the brief and fills every field for the owner to edit.
    - _Requirements: 10.5, 10.6_
  - [x] 13.3 The same fields for agents
    - `draft_mate_onboarding` takes `voice`, `background` and `sampleLines` with the same limits; an approved proposal creates the Mate with them; the review page labels them; the setup projector allows the new lengths.
    - _Requirements: 10.7_
  - [x] 13.4 Two instruction rules
    - In `HONESTY`: a change the Mate's own Body reports with no request of its own behind it was made by someone or something else. In the actions section: say a proposal in everyday words, not its settings' numbers or units. `prompts.md` keeps the same text.
    - _Requirements: 4.8, 4.9_
  - [x] 13.5 Write the tests
    - Unit tests for `characterDetail`, `validateCharacter`, `readMateDraft`, `mateDraftRequest`, `VertexMateDrafter` (with a fake fetch), the setup tool's new arguments, the form's fields and `mateBody`; the instruction rules in `channel.test.ts`. Database tests: `updateMate` keeps the character when none is sent, replaces the older fields when one is, and clears emptied parts; the API saves a character and shows it to a member.
    - _Requirements: 10.1–10.9, 4.8, 4.9_
  - [x] 13.6 Measure the instruction rules
    - Scene evals before and after, 24 November 2026: the seven-Mate cottage scene `apps/api/scripts/scenes/cast/cast-rich.json` twice each, counted in code, and `house-watch` and `deer-visit` twice each with the judge.
    - Kept: a plug's Mate claimed the owner's switch-on as its own in 2 of 2 runs before and 0 of 2 after; setting units in a proposal's line went from several to none (the approval card still shows them).
    - Tried and dropped, because they did not move their numbers: a rule against invented physical details (made-up details grew from 11 to 23 mentions in two runs), and a rule that a Mate keep to its own words (other Mates' use of one Mate's spy words went from 9 to 8 a run). A rule that a Mate speak after others only when its take really differs was dropped too: in `deer-visit` it kept the Mate whose camera saw the answer from answering the owner after another had answered from its log (recall scores 5 and 4 before, 1 and 2 with it, 5 and 3 without).
    - `house-watch` and `deer-visit` with the kept rules stay within run-to-run variation of before.
    - _Requirements: 4.8, 4.9_
  - [x] 13.7 Draft the Scenario from a brief
    - `scenario-draft.ts` in the application package holds the instructions, the JSON schema and `readScenarioDraft`, which keeps the Scenario within 2,000 characters. `VertexMateDrafter.draftScenario` makes the same one Gemini call as a Mate draft. `POST /api/worlds/:id/director/draft` takes `brief` (up to 12,000 characters), sends the World's name and description, its Mates and the Scenario box's text (`current`, unsaved edits included; the saved Scenario without it), and is counted by `#countDesign`.
    - In the Director settings, "Write it for me" above the Scenario box fills the box for the owner to edit and save.
    - Tests: `scenarioDraftRequest` and `readScenarioDraft`, `draftScenario` with a fake fetch, `UserWorlds.draftScenario` sending the box's text, and the form shows the brief.
    - _Requirements: 10.10_

## Notes

- Groups are commits on one branch, not separate pull requests. Nothing deploys until every group is built.
- Groups 1 and 2 can be built in either order. Group 3 needs both.
- Every group adds its own tests. No test is optional.
