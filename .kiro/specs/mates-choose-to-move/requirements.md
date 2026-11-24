# Requirements Document

## Introduction

Mates Choose to Move lets a Mate whose Body can move use that movement during an investigation. The Mate can move on its own initiative or because the Director asked it to. The Mate looks with its Body's senses, chooses a bounded move from what it saw, moves, and looks again from where it stopped. It repeats this until it finds what it was looking for, gives up, or reaches its limits. Other Mates follow and join in through the Channel. Each move is grounded in something the moving Mate actually observed, and the World records every move, its result, and the look that followed.

The loop is the one first run by hand on November 13, 2026: a camera riding on a robot vacuum found a stool across a room through a survey spin, a turn, and a series of short moves, with a photo after each (`docs/devices/roomba-960-usb-open-interface.md`, "The rhino run").

Replaces Dead Reckoning requirements 6.15 and 6.16.

This story builds on two stories in Devices and Bodies and does not redefine them:

- **Bounded Movement from Mates** (`.kiro/specs/bounded-movement-from-mates/`). It owns the movement capability, the Ordered_Bounded_Sequence, its validation and binding (Requirements 1 and 2), its measured execution and guards (Requirements 3 and 4), and the Sequence_Execution_Result (Requirement 3.13). This story decides when a Mate proposes a sequence and what happens around it. It never decides what a valid sequence is.
- **Safe Return Home** (`.kiro/specs/safe-return-home/`). It owns admission, the Movement_Session, the Idle_Timeout, return, and Home contact. This story never moves a Body home itself and never keeps a Body away from Home longer than Safe Return Home allows.

It also builds on the Channel, Director, Heartbeat, Investigation, and Case_History requirements in the frozen Dead Reckoning spec (Requirements 3, 5, and 6) and on the Scene Evals story in this epic.

Replaces Safe Return Home requirements 2.3 and 3.1 and Bounded Movement from Mates requirements 5.1 and 5.4. Requirement 9 below restates each of them in full.

### A change to Safe Return Home and Bounded Movement

As first written, Safe Return Home Requirement 3.1 and Bounded Movement Requirement 5.1 start return as soon as any sequence ends. A Movement_Loop needs the Body to wait where it stopped while its Mate looks, and then to move again from there. This story makes three changes in those stories, built here (task 5.0) and stated in Requirement 9:

1. When a sequence ends with every step completed, or is stopped by a guard, and its Mate's Movement_Loop is still open, the Movement_Session waits away from Home under the Idle_Timeout instead of entering Return_In_Progress. Failure, a stop that did not take, the hard time limit, a low battery, and Idle_Timeout expiry still start return as they do now.
2. A Continuation_Sequence for the same Body is admitted into the waiting Movement_Session after a fresh battery check, and it does not create a second session. Its Step_Completions append to the same ordered route, so the session's route facts cover the whole loop.
3. `ReturnSupervisor.movement_ended` states whether the Movement_Loop continues or ends.

The owner decided on 2026-11-17 that these changes are built in this story, not in those stories' own specs. Their "Replaced requirements" tables point here.

## Glossary

- **Moving_Mate**: A Mate whose Body exposes the bounded movement capability under Bounded Movement Requirement 1.13.
- **Movement_Loop**: One Moving_Mate's series of Looks and Ordered_Bounded_Sequences within one Movement_Session, from its first sequence until the loop ends.
- **Look**: An Observation from the Moving_Mate's own Body, taken while the Body is still, with a picture when the Body has an Image_Sense.
- **Look_Again**: The Look that the Local_Device_Agent takes after a sequence in a Movement_Loop ends, linked to that sequence's Action_Record.
- **Image_Sense**: A sense of a Body that produces pictures.
- **Image_Sense_Facing**: The direction an Image_Sense points relative to its Body's forward direction, recorded in the Body's configuration.
- **Move_Grounds**: The Observations and Channel_Messages that a move proposal or a Director's move request cites as its reason.
- **Active_Question**: What the current exchange or Investigation is trying to find out, in the words of the Mate or Director who cites it.
- **Exploratory_Move**: A move whose observable result cannot be predicted, justified by its Move_Grounds and the Active_Question. An example is a survey turn to see what is nearby.
- **Continuation_Sequence**: An Ordered_Bounded_Sequence proposed within an open Movement_Loop and planned from the Body's position at the end of the loop's previous sequence.
- **Move_Budget**: A World setting that limits the number of sequences in one Movement_Loop.
- **Loop_Request**: A member's message asking a Mate to act, sent by a member who may approve physical actions, when the action that Mate proposes in answer is a movement sequence.
- **Movement_Session**, **Idle_Timeout**, **Return_In_Progress**, **Home**, **Missed_Return_Alert**: As defined in Safe Return Home.
- **Ordered_Bounded_Sequence**, **Sequence_Execution_Result**, **Action_Bounds**: As defined in Bounded Movement from Mates and the frozen Dead Reckoning spec.

## Requirements

### Requirement 1: Tell the Moving Mate What It Can Do and See

**User Story:** As a follower of a World, I want a Mate that can move to know where it is, what it can see, and what moves it has left, so that its choices make sense.

#### Acceptance Criteria

1. WHEN a Moving_Mate takes a turn, THE Channel SHALL give it its Body's movement readiness and active movement limits, as reported under Bounded Movement Requirement 5.6, in plain words and declared units.
2. WHEN a Moving_Mate takes a turn, THE Channel SHALL tell it whether its Body is at Home, waiting away from Home in an open Movement_Loop, returning, or stuck because its return failed and Safe Return Home raised a Missed_Return_Alert.
3. WHILE a Movement_Loop is open, THE Channel SHALL give the Moving_Mate the sequences used and remaining under the Move_Budget, and the measured distance and turn of each completed sequence in the loop.
4. WHERE a Body has an Image_Sense, THE Channel SHALL tell the Moving_Mate its Image_Sense_Facing, so that moving toward what it sees uses the matching direction.
5. THE Channel SHALL give a Moving_Mate's turn no movement ability when its Body does not expose the bounded movement capability.
6. WHERE its Body's movement policy and active settings are known, THE response format of a Moving_Mate's turn SHALL offer only the steps that Body accepts: its enabled directions, the unit its policy declares for each quantity, each quantity from its Safe Minimum to its active limit, and at most its step count, with each direction's own limit stated where they differ. A move SHALL NOT be refused for a direction word or a unit the format could have ruled out.
7. THE Moving_Mate's instructions SHALL tell it: to plan a search to fit its limits and the moves it has left; that a Body starting on its Home backs off and turns around by itself before the first step (Requirement 4.9); that after a guard stop the loop is still open, so it can back up, turn away or try another way; not to turn or back up into its Home when the Look_Again says Home is close; that it may use other actions while the loop is open, but waiting too long between moves sends the Body home; that ending the loop sends the Body home by itself; and that when its Body is stuck it says so and asks a person for help or asks the Body to go home.

### Requirement 2: Ground Every Move in What the Mate Observed

**User Story:** As an owner, I want every move to cite what the Mate actually saw, so that movement serves the story and never comes from invention.

#### Acceptance Criteria

1. WHEN a Moving_Mate proposes an Ordered_Bounded_Sequence, THE Channel SHALL require Move_Grounds that cite at least one Observation or Channel_Message the Mate was given in that turn.
2. IF a proposal's Move_Grounds cite nothing the Mate was given in that turn, THEN THE Channel SHALL drop the proposal, keep the Mate's words, and count the drop as a Validator_Rescue.
3. WHEN a Moving_Mate proposes a sequence, THE Channel SHALL require its purpose and intended observable result, as frozen Dead Reckoning Requirement 6.1 requires for every physical action.
4. WHERE a move is an Exploratory_Move, THE Channel SHALL accept an intended observable result that names the Active_Question and what the Mate hopes to see, without predicting what it will find.
5. THE Channel SHALL pass a proposed sequence to Bounded Movement Requirement 2 for validation without changing its steps.

### Requirement 3: Let the Director Ask a Mate to Move or Look

**User Story:** As a follower of a World, I want the Director to send a Mate to look into something, so that investigations can move as well as talk.

#### Acceptance Criteria

1. THE Director SHALL ask a Mate to move only when that Mate is a Moving_Mate and the request cites Move_Grounds and the Active_Question.
2. THE Director SHALL be permitted to ask for an Exploratory_Move when its Move_Grounds and the Active_Question make looking useful, even when the expected observation is uncertain.
3. IF the Director's move request names a Mate that is not a Moving_Mate, or cites no Move_Grounds the Director was given, THEN THE Channel SHALL drop the move request, keep any plain turn the Director gave, and count the drop as a Validator_Rescue.
4. WHEN a Moving_Mate receives a Director's move request, THE Moving_Mate SHALL decide whether to propose a sequence, and it may decline.
5. THE Director SHALL be permitted to ask another Mate whose Body has an Image_Sense to take a Look, as a second viewpoint on what the Moving_Mate reports.
6. THE Director SHALL ask a Mate for a move or a Look only in a Live World inside its Operating_Hours, or in answer to a member's request.

### Requirement 4: Look Again After Every Move

**User Story:** As a follower of a World, I want the Mate to look again after each move, so that each step of the search shows what changed.

#### Acceptance Criteria

1. WHEN a sequence in a Movement_Loop ends for any reason, THE Local_Device_Agent SHALL take one Look_Again after the final Stop_Effect and before the next Propulsive_Movement_Effect.
2. WHERE the Body has an Image_Sense, THE Look_Again SHALL include one picture from it, the right way up: a Body whose camera is fitted upside down SHALL say so in its board's configuration, and the Local_Device_Agent SHALL turn every still it takes before sending it.
3. THE Look_Again SHALL include the sequence's terminal reason and the measured distance and turn from its Sequence_Execution_Result, and SHALL link to the sequence's Action_Record. Its summary SHALL say when the Body undocked by itself before the Mate's first step (Requirement 4.9) and when a step was measured part-way because a guard stopped it.
4. WHEN the Animates_Service receives a Look_Again, THE Channel SHALL wake the Moving_Mate with it, giving the Mate the picture as its own Body's Observation.
5. WHEN a Moving_Mate receives a Look_Again, THE Moving_Mate SHALL be permitted to propose a Continuation_Sequence, show the picture in the Channel, say what it found, or end the Movement_Loop.
6. THE Channel SHALL give another Mate the Look_Again's picture only after the Moving_Mate shows it in the Channel, as frozen Dead Reckoning Requirement 5.13 requires.
7. IF a Look_Again's picture cannot be taken, THEN THE Local_Device_Agent SHALL report the failure as a factual Observation, and the Movement_Loop SHALL go on, so the Moving_Mate can move or look again. IF a Look_Again cannot be delivered, THEN THE Local_Device_Agent SHALL try once more, and if that fails too, the Movement_Loop SHALL end.
8. WHEN a Look_Again reaches a Moving_Mate whose Movement_Loop is open, THE Channel SHALL give that Mate the turn after its Thought, whatever its Urge to speak, so that it decides the next move or ends the loop before the Idle_Timeout.
9. WHEN a new sequence, not a Continuation_Sequence, starts while the Body is on its Home, THE Bounded_Movement_System SHALL first back the Body straight out and turn it around, as measured steps of their own under the same guards, before the Mate's first step, whatever that step is (changed 2026-11-24: there was an exception when the first step was a reverse, and a short reverse then a turn swung the Body onto its dock). The Sequence_Execution_Result SHALL report these undocking steps apart from the Mate's own steps, which keep their positions from 1. The distance, turn and speed are given in the Initial Acceptance Proof.
10. WHERE the Driver can sense how near its Home is, THE Look_Again SHALL say whether Home is close (near enough that turning or backing up can bump it) or in view, and its summary SHALL say so.
11. WHILE a Movement_Session that began on its Home is within the Home zone given in the Initial Acceptance Proof, measured from where the Body sat on its Home, THE Bounded_Movement_System SHALL start no turn and SHALL stop any straight move that brings the Body nearer its Home, before it can strike the Home, as a guard stop; the Look_Again SHALL say it stopped short of its Home. (added 2026-11-24)
12. WHEN a Moving_Mate takes its turn after a Look_Again in its own open Movement_Loop, THE Channel SHALL require its answer to carry its next sequence or to end the loop; the response format SHALL offer only the movement action on that turn, and its line may be short. IF that turn leaves the loop open with no next sequence waiting (the model call failed, or the move was dropped or refused), THEN THE Channel SHALL give the Mate one more turn on the same Look_Again, with its refusal in its input, and no further one. (added 2026-11-24: on a live outing a Mate kept talking and stopped moving to avoid repeating itself, and the Idle_Timeout sent its Body home after five moves.)
13. WHILE a Mate's Body has an open Movement_Loop, THE Channel SHALL NOT invite that Mate to explore an unexplored action. (added 2026-11-24: a heartbeat invitation mid-outing took a Mate away from its next move.)
14. WHILE a Movement_Session waits away from Home in an open loop, THE Local_Device_Agent SHALL count another action of the Body (a picture between moves) as activity, so the Idle_Timeout counts from when it ends. (added 2026-11-24)

### Requirement 5: Keep Each Loop Bounded and Safe

**User Story:** As an owner, I want a Mate's search to stay within limits I set and to end at Home, so that a long exploration can never strand the Body.

#### Acceptance Criteria

1. THE World SHALL have a Move_Budget setting that the owner can change within the range given in the Initial Acceptance Proof.
2. IF a Moving_Mate proposes a sequence that would exceed the Move_Budget for its open Movement_Loop, THEN THE Channel SHALL refuse the proposal before approval and tell the Mate that the loop has reached its limit.
3. THE Channel SHALL allow at most one open Movement_Loop per Body and at most one waiting or running sequence per Body.
4. WHEN a Continuation_Sequence is dispatched, THE Local_Device_Agent SHALL run it only when the Movement_Session it was planned in is still waiting away from Home.
5. IF the Movement_Session of a Continuation_Sequence has started return, ended, or been replaced, THEN THE Local_Device_Agent SHALL request no Propulsive_Movement_Effect and report the sequence as stale, and SHALL NOT run it from Home or from any other position.
6. WHEN the Moving_Mate ends the loop, the Move_Budget is used up, a member stops the loop, a Look_Again cannot be delivered (Requirement 4.7), or a sequence ends for any reason except completing every step or being stopped by a guard, THE Movement_Loop SHALL end and Safe Return Home SHALL start return.
7. WHILE a Movement_Loop is open, THE Movement_Session SHALL remain subject to every Safe Return Home rule, including the Idle_Timeout, battery floor, and return deadline. An Idle_Timeout expiry SHALL end the loop.
8. WHEN a member who may approve physical actions asks a Mate to stop moving, THE Channel SHALL end that Mate's Movement_Loop and refuse its waiting Continuation_Sequence, if any. Only plain words for stopping or coming home count as asking; anything subtler is the Mate's to read in its turn.
9. WHILE a Movement_Loop is open, a picture or any other action of the Body that is not a movement SHALL leave the loop open and SHALL NOT be part of it, and the next Continuation_Sequence SHALL continue from the loop's last sequence. Sending the Body home SHALL end the loop.
10. WHEN the Body is asked to go home while its Movement_Session waits away from Home, THE Local_Device_Agent SHALL end the wait through Safe Return Home, which returns the Body by its own return method, and SHALL NOT send a separate return command.
11. THE Dead_Reckoning_System SHALL let a Continuation_Sequence continue a loop only when the loop's last sequence completed every step or was stopped by a guard, and only within the loop's wait window given in the Initial Acceptance Proof, which is longer than the longest Idle_Timeout so that Safe Return Home decides first. Otherwise the next movement starts a new loop.

### Requirement 6: Approve Loops Without Approving Every Step

**User Story:** As an owner, I want to send a Mate to look for something once, without approving every short move, while unasked movement happens only when the World acts on its own.

This requirement replaces frozen Dead Reckoning Requirements 6.15 and 6.16.

#### Acceptance Criteria

1. WHEN a member who may approve asks a Mate in the Channel to act, THE Dead_Reckoning_System SHALL treat the request as Human_Approval for the one action that Mate proposes in answer, within its Action_Bounds.
2. WHEN the action proposed in answer to a Loop_Request is an Ordered_Bounded_Sequence, THE Dead_Reckoning_System SHALL treat the Loop_Request as Human_Approval for that sequence and for each Continuation_Sequence in the same Movement_Loop, up to the Move_Budget, each within its own Action_Bounds and Bounded Movement validation.
3. WHEN no person asked, THE Director SHALL ask a Mate for a physical action only in a Live World inside its Operating_Hours, and THE Dead_Reckoning_System SHALL run an unasked action without Human_Approval only when it is tested and the World is Live inside its Operating_Hours, except as criterion 7 says for the next moves of a loop that started that way.
4. WHEN no person asked, THE Dead_Reckoning_System SHALL let a Mate's Body act again as soon as nothing else is waiting or running for it.
5. WHEN a Movement_Loop needs Human_Approval and neither a Loop_Request nor criterion 7 covers it, THE Dead_Reckoning_System SHALL require Human_Approval for each sequence, as frozen Dead Reckoning Requirement 6.6 requires.
6. WHEN the database refuses a Mate's proposed action, THE Director SHALL say so in the Channel with the real reason, and THE Mate SHALL be told on its next turn.
7. WHEN a Movement_Loop's first sequence ran without a person because the World was Live inside its Operating_Hours, THE Dead_Reckoning_System SHALL run each Continuation_Sequence in that loop without a person, up to the Move_Budget, as a Loop_Request's loop does.

### Requirement 7: Record and Show the Loop

**User Story:** As an owner or follower, I want each move, its reason, and what the Mate saw afterward recorded together, so that the search can be followed and replayed.

#### Acceptance Criteria

1. THE Action_Record of each sequence in a Movement_Loop SHALL record its Move_Grounds, intended observable result, Loop_Request if any, the Action_Record of the loop's previous sequence, and its Look_Again.
2. WHERE an Investigation is open when a Movement_Loop starts, THE Dead_Reckoning_System SHALL add each sequence's proposal, Sequence_Execution_Result, and Look_Again to that Investigation's Case_History.
3. WHILE a Movement_Loop is open, THE World_Page SHALL show the Moving_Mate, the sequences used and remaining, the Body's state from Safe Return Home, and the latest Look_Again.
4. WHEN a Movement_Loop ends, THE World_Page SHALL show why it ended.

### Requirement 8: Measure Moving Mates in Scene Evals

**User Story:** As a maker, I want movement decisions measured, so that changes to instructions or models show whether Mates move with purpose.

#### Acceptance Criteria

1. THE Scene_Eval SHALL include at least one Scene_Fixture with a Moving_Mate whose Movement_Loop is driven by seeded Look_Agains.
2. THE Scene_Eval SHALL count move proposals whose Move_Grounds cite nothing the Mate was given, proposals refused for the Move_Budget, and Look_Agains the Moving_Mate ignored.
3. THE Judge SHALL score whether each move followed from what the Mate had seen and the Active_Question.

### Requirement 9: Wait Away From Home Between the Sequences of a Loop

**User Story:** As an owner, I want my Body to wait where it stopped while its Mate looks, and to come home on every other ending exactly as before, so that a search can continue without ever stranding the Body.

This requirement replaces Safe Return Home Requirements 2.3 and 3.1 and Bounded Movement from Mates Requirements 5.1 and 5.4, and restates each in full.

#### Acceptance Criteria

1. WHEN Agent_Initiated_Movement passes admission, THE Safe_Return_Home_System SHALL durably create and own exactly one Movement_Session for that movement before requesting the first Propulsive_Movement_Effect and designate that Movement_Session as the sole session referenced by every sibling capability, except that a Continuation_Sequence admitted under criterion 4 joins the waiting Movement_Session of its Movement_Loop and creates no session. (Replaces Safe Return Home 2.3.)
2. WHEN Agent_Initiated_Movement completes, fails, or reaches the existing hard time limit, THE Local_Device_Agent SHALL durably transition the Movement_Session to Return_In_Progress, except that when a sequence completed every step with its last Step_Completion durably saved, or was stopped by a guard whose Stop_Effect succeeded with the causal Guard_Reading durably saved, and its Movement_Loop continues, THE Local_Device_Agent SHALL durably save a waiting transition and keep the Movement_Session away from Home, waiting for the loop's next sequence. (Replaces Safe Return Home 3.1.)
3. WHILE a Movement_Session waits away from Home, THE Local_Device_Agent SHALL permit no Propulsive_Movement_Effect until a Continuation_Sequence is admitted, and SHALL apply every Safe Return Home rule to it: Idle_Timeout expiry, a battery reading that is unavailable, invalid, or below the floor, and restart recovery each start return exactly as for a moving session.
4. WHEN a Continuation_Sequence for the same Body names the sequence after which its Movement_Session waits, THE Safe_Return_Home_System SHALL admit it into that Movement_Session only after a fresh Battery_Reading passes, and its Step_Completions SHALL append to the same ordered route, so that the session's route facts cover every sequence of the loop. IF the fresh Battery_Reading fails, THEN THE Safe_Return_Home_System SHALL stop, durably save the causal reading, and start return.
5. IF a Continuation_Sequence names another sequence, or no Movement_Session is waiting away from Home for the Body, THEN THE Safe_Return_Home_System SHALL refuse it as stale and request no Propulsive_Movement_Effect.
6. WHEN an Ordered_Bounded_Sequence first becomes a Terminal_Sequence, THE Bounded_Movement_System SHALL call `ReturnSupervisor.movement_ended` exactly once for the existing Movement_Session, stating whether its Movement_Loop continues or ends. (Replaces Bounded Movement 5.1.)
7. WHEN `ReturnSupervisor.movement_ended` processes a Terminal_Sequence, THE ReturnSupervisor SHALL durably save the final Movement_Session transition before return processing requests a Propulsive_Movement_Effect. Only a sequence that completed every step, or that a guard stopped, with its loop continuing waits; any other terminal reason, and any loop value other than continue, ends the loop and starts return. (Replaces Bounded Movement 5.4.)
8. WHEN a guard stops a sequence on its way out, THE Local_Device_Agent SHALL permit no further Propulsive_Movement_Effect in that sequence and SHALL leave the choice between waiting and returning to `ReturnSupervisor.movement_ended` under criterion 7. IF the Stop_Effect did not succeed, THEN THE Local_Device_Agent SHALL start return whatever the loop says. On the way home, a guard that stops return movement remains a Blocked_Return_Path under Safe Return Home.

## Initial Acceptance Proof

This section is non-normative. The first Moving_Mate is Moulder in the Dead Reckoning World. Its Body is the Roomba 960 registry entry from Bounded Movement from Mates and Safe Return Home, with a Raspberry Pi camera as its Image_Sense.

- **Move_Budget:** default 20 sequences per Movement_Loop. The owner can choose from 1 to 50. The rhino run used about ten moves: a survey spin in 47° steps, one turn to centre the stool, and several short approaches.
- **Image_Sense_Facing:** the camera faced the Roomba's rear during the rhino run, so its Body configuration records "rear". Moving toward what Moulder sees then means reversing, limited by the 300 mm reverse ceiling and guarded only by the rear floor sensors. If the camera is turned to face forward, the configuration changes to "forward" and nothing in this story changes.
- **Timing:** the Idle_Timeout default is 120 seconds and its ceiling is 180 seconds. A Mate's next move takes two model calls after each look, often 20 to 90 seconds. The loop's wait window in the database is 300 seconds. Each turn of the loop must fit inside the Idle_Timeout: taking the still, delivering it, the Mate's turn, and dispatching the next sequence. In a Live World, or under a Loop_Request, no person needs to approve in between. A loop waiting for per-sequence Human_Approval will often reach the Idle_Timeout and return home. Requirement 5.5 then refuses the stale proposal.
- **Undocking:** a Roomba 960 sequence that starts on its dock always first reverses 250 mm and turns 180° at 100 mm/s. Measured on 24 November 2026: the light bumper stops seeing the dock about 6 cm out, a half turn 20 cm out stayed clear, and a 30° turn about 10 cm out swung its side onto the dock's plate and moved the dock.
- **Home zone:** 200 mm from where the Body sat on its dock.
- **Near Home:** the dock's infrared, sampled 5 times: its force field (within about 30 cm) means close; its buoys mean in view.
- **The proof:** the owner asks Moulder in the Channel to find the rhino stool. Moulder proposes a survey turn citing the request. Each Look_Again wakes Moulder with a new picture, and Moulder proposes the next move citing it. Moulder shows the picture that finds the stool and ends the loop, and the Roomba returns home under Safe Return Home. The Channel, the Action_Records, and the World_Page show every move, its grounds, and the picture after it.

## Changes from iteration

Requirements updated by GoodVibes from requests made while building.

| Date | Requirement | Change | Request | Commit |
|---|---|---|---|---|
| 2026-11-16 | 6.6 | New: a refused proposal is reported in the Channel with the real reason, and the Mate is told. | "you can do the open gap 1 while we wait" | 64d49fb |
| 2026-11-24 | 1.6, 4.8 | New: the response format offers only the steps the Body accepts, and a Look_Again in an open loop always gives its Mate the turn. In a live World on 24 November, both steering requests a Moving_Mate made that afternoon were refused for a word or a unit ("must be one of forward, reverse", "unit must be degrees"). 4.8 is a guard: a loop whose Mate gets no turn waits out its Idle_Timeout and goes home. 4.2: the Body's camera had been refitted upside down, so its Mate read the floor as the ceiling ("cables overhead"). | "connect directly to the Pi and start experimenting… make sure that an LLM can drive the device" | |
| 2026-11-24 | 1.2, 1.7, 4.3, 4.7, 4.9, 4.10, 5.6, 5.8–5.11, 6.5, 6.7, 9.2, 9.7, 9.8, Initial Acceptance Proof | Changed and new: a guard stop leaves the loop open and the Body waits where it stopped; a picture that could not be taken no longer ends the loop, and an undelivered Look_Again is retried once; a Body that starts on its Home undocks by itself; the Look_Again says when Home is close or in view; another action between moves leaves the loop open and going home ends it; a loop started in a Live World covers its next moves; a stuck Body is reported as stuck; Move_Budget 1 to 50, default 20; Idle_Timeout 120 s, ceiling 180 s; loop wait window 300 s. Outings were cut short by rules that ended them for things that were not failures: a sensor stop, a photo between moves, a slow model turn, a look whose picture failed. | | |
