# Requirements Document

## Introduction

Complete Channel Decisions and Investigation Openings finishes the path from a conversation in the Channel to a case that is honestly opened, argued, decided, and ended. Today the Channel has Mate turns, the Director's choice of who speaks, Heartbeats, and one shared picture note. It never opens an Investigation: a case exists only if a gateway starts one from a physical Observation, and no Channel turn is ever recorded in one. This story lets a Mate or the Director open a case from the Channel, lets a Mate challenge another Mate's line with cited grounds, makes a physical proposal answer an open challenge, records each decision in the case's Case_History, and ends a case as Completed or Incomplete, including when a model step keeps failing.

Replaces Dead Reckoning requirements 5.9, 5.11, 5.12, 5.13, 5.14, 8.10, 18.10, and 18.11. Requirements 1 to 7 below restate each of them in full.

### What the epic's `[6.8, 17.4]` means

The epic page ends this story's line with `[6.8, 17.4]`. Those are task numbers in the frozen spec's `tasks.md`: task 6.8 ("Add Mate conversations and the decision rule") and task 17.4 ("Add the Director, Scenario, and Heartbeat"). They are not requirement numbers. Those two tasks cite these requirements, and this story decides each one:

| Requirement | Decision | Why |
|---|---|---|
| 5.9, 5.11, 5.12, 5.13, 5.14 | Replaced here | Not built for the Channel: no case opens from it, no response or challenge is recorded, and only the picture note reaches other Mates. |
| 8.10 | Replaced here | The picture note is kept for other Mates but not labelled as interpretation or speculation. |
| 18.10, 18.11 | Replaced here | No retry state is ever written, and a step that keeps failing leaves no case Incomplete. |
| 3.12, 3.15 | Left out, already built | The Director's next-speaker choice and Heartbeat review are in `apps/api/src/channel-work.ts` (`director_turn`, `heartbeat`), and task 17.4 records them as done. This story relies on them and changes neither. |
| 22.13, 22.14 | Left out, already built | The Scenario, Heartbeat setting and defaults are built in World setup, and task 17.4 records them as done. |
| 4.14 | Left out, already built | A Mate may stay silent or say it does not know; no forced agreement is made. This story keeps that and adds nothing to it. |
| 5.4 | Left out, still holds | A difference must show how it affects a decision, or why none changed. Requirements 3 and 4 below are how this story meets it, and 5.12 is the part it replaces. 5.4 itself is not reworded. |
| 4.11 | Left out, already built | Memories keep their fact, interpretation, and speculation labels. Grounded memory and continuity relies on it, and so does this story. |

Frozen requirements 5.10 (keep what is known when a step fails), 4.6 to 4.8 (a Memory_Decision per participant), and 5.7 and 5.8 (a Case_History for every Investigation, updated when it ends) are relied on, not replaced. Memory Decisions are still written by each exchange's wrap-up (frozen 4.15, built). Finalizing them per case belongs to Grounded memory and continuity.

### What this story builds on and leaves alone

- **Mates choose to move** (`.kiro/specs/mates-choose-to-move/`) already links a movement loop to the newest open Investigation and adds each sequence to its Case_History through `app.append_case_history`. This story is what makes such a case exist. It does not change how loops run.
- **Grounded memory and continuity** owns memories, beliefs, and the shared World facts.
- **Character continuity and case views** (planned, in this epic) owns showing cases in Mission Control. This story adds no page.
- **Complete character voice validation** (planned, in this epic) owns narrative temperature and the production schema check.

## Glossary

- **Channel_Case**: An Investigation opened from the Channel, as opposed to one a gateway starts from a physical Observation. It has `payload.origin = 'channel'`.
- **Case_Opening**: A Mate's or the Director's decision, with a question and grounds, to open a Channel_Case.
- **Grounds**: ids of Observations or Channel_Messages the deciding Mate or Director was given in that turn.
- **Challenge**: A Mate's disagreement with another Mate's Channel_Message in an open Channel_Case, citing that message and its own Grounds.
- **Open_Challenge**: A Challenge that no later decision in the case has addressed.
- **Case_Decision**: An entry in a Case_History that says what the case decided: a physical action, to keep watching, or that nothing changed, with the reason and any Challenge it addresses.
- **Shown_Picture**: Visual_Evidence a Mate showed in the Channel, with the media it names.
- **Retry_Bound**: The most times one pending-work job may be attempted before it fails for good (`pending_work.max_attempts`, 3 today).
- **Case_Idle_Limit**: How long a Channel_Case may go with no new Channel_Message linked to it before it ends Incomplete (24 hours).
- **Investigation**, **Case_History**, **Observation**, **Evidence_Item**, **Visual_Evidence**, **Waiting_For_Approval**, **Completed**, **Incomplete**, **Human_Approval**: As defined in the frozen Dead Reckoning spec.

## Requirements

### Requirement 1: Open a Case Only When Someone Decides To

**User Story:** As an owner, I want a case to open only when a Mate or the Director decides something needs looking into or acting on, so that ordinary chatter stays chatter.

Replaces Dead Reckoning requirement 5.14. It read: "THE Dead_Reckoning_System SHALL open an Investigation only when a Mate or the Director decides something needs looking into or acting on; ordinary chatter SHALL remain Channel_Messages."

#### Acceptance Criteria

1. THE Dead_Reckoning_System SHALL open an Investigation from the Channel only when a Mate or the Director makes a Case_Opening, and ordinary chatter SHALL remain Channel_Messages. (Replaces 5.14.)
2. THE Dead_Reckoning_System SHALL keep a Case_Opening only when it has a question and at least one Grounds id the opener was given in that turn, and SHALL drop it otherwise and count each drop as one Validator_Rescue.
3. WHEN a Channel_Case is open in a World, THE Dead_Reckoning_System SHALL NOT open a second one, and a later Case_Opening SHALL join the open one.
4. WHEN a Mate opens a Channel_Case in a turn woken by an Observation from that Mate's own Body, THE Dead_Reckoning_System SHALL record that Observation as the case's initiating Observation, and WHEN there is none, THE Dead_Reckoning_System SHALL open the case with no initiating Observation.
5. WHEN a Channel_Case is open, THE Dead_Reckoning_System SHALL link each Channel_Message posted in the World to it, and SHALL give each Mate's turn and each Director choice the case's question, its open Challenges, and its decisions so far.
6. THE Dead_Reckoning_System SHALL NOT let a gateway's pending-Investigation work list or advance a Channel_Case.
7. WHEN an Investigation is already open from a physical Observation, THE Dead_Reckoning_System SHALL leave it as it is, and a Case_Opening in that World SHALL still open its own Channel_Case.

### Requirement 2: Share Evidence Honestly

**User Story:** As a viewer, I want a Mate to see only what its Body captured or what another Mate showed it, and to know a description of a picture is someone's reading of it, so that no Mate learns what no one gave it.

Replaces Dead Reckoning requirements 5.13 and 8.10. They read: 5.13, "WHEN an initiating Observation includes authorized Visual_Evidence, THE Dead_Reckoning_System SHALL make the image available to the turn of the Mate whose Body captured it, and to other Mates' turns only after that Mate shows it in the Channel." 8.10, "WHEN a Mate describes the contents of Visual_Evidence, THE Dead_Reckoning_System SHALL label the description as character interpretation or speculation rather than as a Factual_Record."

#### Acceptance Criteria

1. WHEN an Observation includes authorized Visual_Evidence, THE Dead_Reckoning_System SHALL give the image bytes to the turn of the Mate whose Body captured it, and to another Mate's turn only after the capturing Mate has shown that picture in the Channel. (Replaces 5.13.)
2. WHEN a Mate shows a picture, THE Dead_Reckoning_System SHALL give the image bytes of the newest Shown_Picture in the recent Channel to each later Mate turn and to the Director's choice, and SHALL give no image bytes of a picture that was not shown.
3. WHEN a Mate describes the contents of Visual_Evidence, THE Dead_Reckoning_System SHALL label the description as character interpretation or speculation rather than as a Factual_Record. (Replaces 8.10.)
4. THE Dead_Reckoning_System SHALL keep the description a Mate gives of a Shown_Picture with its label, and SHALL give both to other Mates with the line, with "interpretation" when the Mate gave no label.
5. WHEN a Channel_Case is open and a picture is shown, THE Dead_Reckoning_System SHALL add an entry to its Case_History naming the Mate, the message, and the media.

### Requirement 3: Respond and Challenge with Cited Grounds

**User Story:** As an owner, I want a disagreement between Mates to name what is disputed and what it rests on, so that I can see why a decision went one way.

Replaces Dead Reckoning requirements 5.11 and 5.12. They read: 5.11, "WHEN an Investigation involves more than one Mate, THE Dead_Reckoning_System SHALL give at least one Mate one turn that responds to another Mate's persisted Channel_Message." 5.12, "WHEN an Investigation_Decision follows a disagreement, THE Dead_Reckoning_System SHALL record which Mate's position or challenge the decision addresses."

#### Acceptance Criteria

1. WHEN a Channel_Case involves more than one Mate, THE Dead_Reckoning_System SHALL give at least one Mate one turn that responds to another Mate's persisted Channel_Message, and SHALL record in the case which message it answers. (Replaces 5.11.)
2. WHEN a Mate disagrees with another Mate's line in an open Channel_Case, THE Dead_Reckoning_System SHALL let it make a Challenge that names that line and cites at least one Grounds id it was given, and SHALL drop a Challenge that names no other Mate's line or cites nothing it was given, counting each drop as one Validator_Rescue.
3. WHEN a Challenge is kept, THE Dead_Reckoning_System SHALL add it to the Case_History with the challenging Mate, the challenged Mate and message, and the Grounds.
4. WHEN a Case_Decision follows a Challenge, THE Dead_Reckoning_System SHALL record which Mate's position and which message the decision addresses. (Replaces 5.12.)
5. WHILE a Channel_Case has an Open_Challenge, THE Dead_Reckoning_System SHALL keep a physical proposal from a Mate in that case only when it names an Open_Challenge it addresses, and SHALL drop it otherwise, keep the Mate's words, and count one Validator_Rescue.
6. WHEN a Mate's proposal or decision names an Open_Challenge, THE Dead_Reckoning_System SHALL treat that Challenge as addressed.

### Requirement 4: Record What Each Decision Was, Including No Change

**User Story:** As an owner, I want to see what a case decided and why, and also when it decided nothing, so that a quiet outcome is as honest as an action.

#### Acceptance Criteria

1. WHEN a Mate proposes a physical action in a Channel_Case, THE Dead_Reckoning_System SHALL add a Case_Decision to its Case_History with the proposing Mate, its reason, the Action_Record, and any Challenge it addresses.
2. WHEN a Mate decides in a Channel_Case to keep watching or that nothing changes, THE Dead_Reckoning_System SHALL add a Case_Decision with its reason and any Challenge it addresses, and SHALL keep it only with a reason.
3. WHEN a Channel_Case ends, THE Dead_Reckoning_System SHALL end it with its Case_History holding every entry above, and a case with a disagreement and no Case_Decision SHALL say in its unresolved questions that no decision changed.
4. THE Dead_Reckoning_System SHALL NOT record a Case_Decision, Challenge, or response for a message that is not in the case's World.

### Requirement 5: Let the Director Open, Direct, and Close Cases

**User Story:** As an owner, I want the Director to open a case when something needs looking into and to close it when it has run its course, so that cases do not stay open for ever.

#### Acceptance Criteria

1. WHEN the Director chooses who speaks, THE Director MAY make a Case_Opening with a question and Grounds it was given, and the same rule as Requirement 1 criterion 2 SHALL apply.
2. WHEN a Channel_Case is open, THE Director MAY close it as concluded or unresolved with a reason, and a Mate MAY say in its turn that the case has run its course, with a reason.
3. WHEN a Channel_Case concludes, THE Dead_Reckoning_System SHALL end it as Completed with the reason, and WHEN it is closed unresolved, THE Dead_Reckoning_System SHALL end it as Incomplete with the reason and keep the unresolved question.
4. WHEN a Channel_Case has had no new linked Channel_Message for the Case_Idle_Limit, THE Heartbeat SHALL end it as Incomplete with the reason that it went quiet.
5. WHEN a Heartbeat is due and a Channel_Case is open, THE Director's review SHALL be given the case and its Open_Challenges, and an uneventful Heartbeat SHALL still post nothing.

### Requirement 6: Wait for Approval, or Conclude Without the Action

**User Story:** As an owner, I want a case whose action needs my approval to wait for it honestly, and to end honestly if I never give it.

Replaces Dead Reckoning requirement 18.10. It read: "IF an unattended Investigation cannot proceed without Human_Approval, THEN THE Dead_Reckoning_System SHALL remain Waiting_For_Approval, conclude without the action when the evidence supports a conclusion, or persist an incomplete state with the blocking reason."

#### Acceptance Criteria

1. WHEN a Mate's physical proposal in a Channel_Case needs Human_Approval, THE Dead_Reckoning_System SHALL put the case in Waiting_For_Approval until the Action_Record is approved, rejected, or has expired. (Replaces 18.10.)
2. IF the Action_Record is rejected or has expired, THEN THE Dead_Reckoning_System SHALL end the case as Completed without the action when a Mate or the Director has concluded from the evidence, and otherwise SHALL end it as Incomplete with the blocking reason.
3. WHEN the Action_Record runs, THE Dead_Reckoning_System SHALL keep the case open for the post-action Observation, and the case SHALL NOT report a successful outcome from the command alone (Requirement 7 of the frozen spec).
4. THE Dead_Reckoning_System SHALL NOT send or hold back any physical command because of a case's state. Authorization stays with the Action_Record.

### Requirement 7: Bound Retries and End Honestly When a Step Keeps Failing

**User Story:** As an owner, I want a model step that keeps failing to end the case as Incomplete with the reason, so that a case never hangs silently and one stuck case never holds up the others.

Replaces Dead Reckoning requirements 5.9 and 18.11. They read: 5.9, "IF a required Vertical_Slice step cannot complete, THEN THE Dead_Reckoning_System SHALL identify the Vertical_Slice as incomplete and report the failed step and reason." 18.11, "WHEN a Bounded_Processing_Invocation advances an Investigation, THE Dead_Reckoning_System SHALL persist a Processing_Checkpoint containing the committed progress, pending work, completed effects, and retry state."

#### Acceptance Criteria

1. IF a step of a Channel_Case cannot complete after the Retry_Bound, THEN THE Dead_Reckoning_System SHALL end the case as Incomplete and report the failed step and reason in its Case_History. (Replaces 5.9.)
2. WHEN a Mate turn or Director choice in a World with an open Channel_Case fails, THE Dead_Reckoning_System SHALL persist the step, the attempt count, the last error, and the time in the case's checkpoint retry state before the job is tried again. (Replaces 18.11 for Channel_Cases.)
3. WHEN a Channel_Case advances, THE Dead_Reckoning_System SHALL persist a Processing_Checkpoint containing the committed progress, pending work, completed effects, and retry state. (Replaces 18.11.)
4. WHEN a job fails for good, THE Dead_Reckoning_System SHALL keep every Channel_Message, Challenge, Case_Decision, and Action_Record the case had.
5. WHILE one Channel_Case's job is waiting to be retried, THE Dead_Reckoning_System SHALL go on with other Worlds' jobs, and a failed job SHALL NOT stop the worker.
6. THE Dead_Reckoning_System SHALL NOT retry a step beyond the Retry_Bound, and SHALL NOT start a physical action from a retry.

### Requirement 8: Keep the Records of What This Story Replaced

**User Story:** As a maintainer, I want each requirement to be edited in one place, so that no two specs disagree.

#### Acceptance Criteria

1. THE frozen Dead Reckoning spec's "Replaced requirements" table SHALL have one row each for 5.9, 5.11, 5.12, 5.13, 5.14, 8.10, 18.10, and 18.11, naming this story.
2. THE frozen spec SHALL receive no other edit.
3. THE epic page SHALL link this story and state its status.
