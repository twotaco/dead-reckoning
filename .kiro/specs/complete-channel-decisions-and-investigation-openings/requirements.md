# Requirements Document

## Introduction

Complete Channel Decisions and Investigation Openings finishes the path from a conversation in the Channel to a case that is honestly opened, argued, decided, and ended. Today the Channel has Mate turns, the Director's choice of who speaks, Heartbeats, and one shared picture note. It never opens an Investigation: a case exists only if a gateway starts one from a physical Observation, and no Channel turn is ever recorded in one. On a live World (16 November 2026) this left the dialogue circling: 710 of 1,550 messages were Mates answering one another, and none of those threads reached a conclusion.

This story lets a Mate or the Director open a case from the Channel. A Mate that disagrees makes a Challenge that says what evidence would settle it, and the Challenge stays open until that evidence arrives. A physical proposal must answer an open Challenge. A question that was answered stays answered unless new evidence appears. A case ends as Concluded, Unresolved, or Incomplete, and each Mate in it gives one Memory_Decision for it. A daily spend alarm warns the owner when a World's model use passes a limit they set. The story is measured with a Scene_Eval and a live count.

Replaces Dead Reckoning requirements 3.13 (its spending-alarm sentence only), 5.9, 5.11, 5.12, 5.13, 5.14, 8.10, 18.10, and 18.11. Requirements 1 to 8 below restate each of them in full.

### What the epic's `[6.8, 17.4]` means

The epic page ends this story's line with `[6.8, 17.4]`. Those are task numbers in the frozen spec's `tasks.md`: task 6.8 ("Add Mate conversations and the decision rule") and task 17.4 ("Add the Director, Scenario, and Heartbeat"). They are not requirement numbers. Those two tasks cite these requirements, and this story decides each one. Task 17.4 also lists the spending alarm as still owed ("Remaining: opening a case from the Channel (with task 6.8) and the spending alarm"), and 3.13 is where the frozen spec states it.

| Requirement | Decision | Why |
|---|---|---|
| 5.9, 5.11, 5.12, 5.13, 5.14 | Replaced here | Not built for the Channel: no case opens from it, no response or challenge is recorded, and only the picture note reaches other Mates. |
| 8.10 | Replaced here | The picture note is kept for other Mates but not labelled as interpretation or speculation. |
| 18.10, 18.11 | Replaced here | No retry state is ever written, and a step that keeps failing leaves no case Incomplete. |
| 3.13, spending-alarm sentence | Replaced here | The alarm is still owed (task 17.4). The rest of 3.13 (persisting every Channel_Message with order, sender, addressees, wake reason and cited Evidence_Items, and keeping pending turns in PostgreSQL) is built and stays as it is. |
| 3.12, 3.15 | Left out, already built | The Director's next-speaker choice and Heartbeat review are in `apps/api/src/channel-work.ts` (`director_turn`, `heartbeat`), and task 17.4 records them as done. This story relies on them and changes neither. |
| 22.13, 22.14 | Left out, already built | The Scenario, Heartbeat setting and defaults are built in World setup, and task 17.4 records them as done. |
| 4.14 | Left out, already built | A Mate may stay silent or say it does not know; no forced agreement is made. This story keeps that and adds nothing to it. |
| 4.6 | Left out, still holds | One Memory_Decision per participating Mate when an Investigation concludes. Requirement 5 below is how this story meets it. 4.6 is not reworded. |
| 5.4 | Left out, still holds | A difference must show how it affects a decision, or why none changed. Requirements 3 and 4 below are how this story meets it, and 5.12 is the part it replaces. 5.4 itself is not reworded. |
| 4.11 | Left out, already built | Memories keep their fact, interpretation, and speculation labels. Grounded memory and continuity relies on it, and so does this story. |

Frozen requirements 5.7 and 5.8 (a Case_History for every Investigation, updated when it ends) and 5.10 (keep what is known when a step fails) are relied on, not replaced.

### What this story builds on and leaves alone

- **Mates choose to move** (`.kiro/specs/mates-choose-to-move/`) already links a movement loop to the newest open Investigation and adds each sequence to its Case_History through `app.append_case_history`. This story is what makes such a case exist. It does not change how loops run.
- **Grounded memory and continuity** (`.kiro/specs/grounded-memory-and-continuity/`) built the Memory_Decision shape, its validation and `mergeDecision`, and says in its design that this story "calls `mergeDecision` when a case closes". Requirement 5 here does that. It adds no memory rule and changes none.
- **Character continuity and case views** (planned, in this epic) owns showing cases in Mission Control. This story adds no case page. It adds one warning to the existing World page (Requirement 8).
- **Complete character voice validation** (planned, in this epic) owns narrative temperature and the production schema check.
- **Scene evals** (`.kiro/specs/scene-evals/`) owns how a scene is played and scored. Requirement 9 adds one scene and its checks in that style.

## Glossary

- **Channel_Case**: An Investigation opened from the Channel, as opposed to one a gateway starts from a physical Observation. It has `payload.origin = 'channel'`.
- **Case_Opening**: A Mate's or the Director's decision, with a question and grounds, to open a Channel_Case.
- **Grounds**: ids of Observations or Channel_Messages the deciding Mate or Director was given in that turn.
- **Case_Records**: The Observations a Channel_Case cites and the Channel_Messages linked to it.
- **Case_Link**: The link of a Channel_Message to the open Channel_Case. A message is linked only when it carries a case action (open, challenge, settle, withdraw, decide, close), answers a linked message, or cites an Observation among the Case_Records.
- **Challenge**: A Mate's disagreement with another Mate's Channel_Message in an open Channel_Case, citing that message and its own Grounds, and stating its Settling_Evidence.
- **Settling_Evidence**: What evidence would settle a Challenge (a later Observation, or a later message from a member), in the challenger's words (for example, "a second picture from the deck camera after the light comes on").
- **Open_Challenge**: A Challenge that has not been settled, withdrawn, or ended with its case.
- **Disputed_Claim**: The challenged Mate's message that an Open_Challenge disputes.
- **Case_Decision**: An entry in a Case_History that says what the case decided: a physical action, to keep watching, or that nothing changed, with the reason and any Challenge it addresses.
- **Case_Outcome**: How a Channel_Case ended, kept in its Case_History:
  - **Concluded**: the evidence answers the question.
  - **Unresolved**: the Mates looked and could not tell. The case records what is still unknown and each Mate's position as it stood, with no forced agreement.
  - **Incomplete**: a step failed or approval blocked it.
- **Closed_Case**: A Channel_Case that has ended, with its Case_Outcome and reason.
- **Shown_Picture**: Visual_Evidence a Mate showed in the Channel, with the media it names.
- **Retry_Bound**: The most times one pending-work job may be attempted before it fails for good (`pending_work.max_attempts`, 3 today).
- **Case_Idle_Limit**: How long a Channel_Case may go with no new Case_Link before it ends Unresolved (24 hours).
- **Closed_Window**: How long after a case ends a matching Case_Opening is treated as the same question (7 days).
- **Daily_Spend_Limit**: A World's model use per local day, in tokens (input plus output), set by its owner. No price or cost record exists, so tokens are what the alarm counts.
- **Spend_Alarm**: The record, at most one per World per local day, that a World passed its Daily_Spend_Limit.
- **Investigation**, **Case_History**, **Observation**, **Evidence_Item**, **Visual_Evidence**, **Waiting_For_Approval**, **Completed**, **Incomplete**, **Human_Approval**, **Memory_Decision**, **Validator_Rescue**: As defined in the frozen Dead Reckoning spec and Grounded memory and continuity.

## Requirements

### Requirement 1: Open a Case Only When Someone Decides To, and Keep Closed Questions Closed

**User Story:** As an owner, I want a case to open only when a Mate or the Director decides something needs looking into or acting on, and not to see the same question reopened without new evidence, so that ordinary chatter stays chatter and answered questions stay answered.

Replaces Dead Reckoning requirement 5.14. It read: "THE Dead_Reckoning_System SHALL open an Investigation only when a Mate or the Director decides something needs looking into or acting on; ordinary chatter SHALL remain Channel_Messages."

#### Acceptance Criteria

1. THE Dead_Reckoning_System SHALL open an Investigation from the Channel only when a Mate or the Director makes a Case_Opening, and ordinary chatter SHALL remain Channel_Messages. (Replaces 5.14.)
2. THE Dead_Reckoning_System SHALL keep a Case_Opening only when it has a question and at least one Grounds id the opener was given in that turn, and SHALL drop it otherwise and count each drop as one Validator_Rescue.
3. WHEN a Channel_Case is open in a World, THE Dead_Reckoning_System SHALL NOT open a second one, and a later Case_Opening SHALL join the open one.
4. WHEN a Mate opens a Channel_Case in a turn woken by an Observation from that Mate's own Body, THE Dead_Reckoning_System SHALL record that Observation as the case's initiating Observation, and WHEN there is none, THE Dead_Reckoning_System SHALL open the case with no initiating Observation.
5. WHEN a Mate takes a turn or the Director chooses, THE Dead_Reckoning_System SHALL give the Closed_Cases of the Closed_Window, up to five, each with its question, Case_Outcome, reason, and what was still unknown.
6. WHEN a Case_Opening matches a Closed_Case, because it names that case or its question says the same thing, THE Dead_Reckoning_System SHALL keep the opening only when its Grounds include at least one id that is not among that case's Case_Records, and SHALL record the new case as reopening the old one.
7. WHEN a Case_Opening that matches a Closed_Case is dropped for having no new evidence, THE Dead_Reckoning_System SHALL give the opener that case's Case_Outcome and reason in the Channel, addressed to the opener, and count one Validator_Rescue.
8. WHEN a Channel_Case is open, THE Dead_Reckoning_System SHALL give each Mate's turn and each Director choice its question, its Open_Challenges, and its decisions so far.
9. WHEN a Channel_Case is open, THE Dead_Reckoning_System SHALL give a Channel_Message a Case_Link only when it carries a case action, answers a linked message, or cites an Observation among the Case_Records, and SHALL leave every other message in the World unlinked and out of the case.
10. THE Dead_Reckoning_System SHALL NOT let a gateway's pending-Investigation work list or advance a Channel_Case.
11. WHEN an Investigation is already open from a physical Observation, THE Dead_Reckoning_System SHALL leave it as it is, and a Case_Opening in that World SHALL still open its own Channel_Case.
12. THE Mates' and the Director's instructions SHALL make a Case_Opening the expected move when the crew disagrees about a question or a member asks them to settle, find out, check or decide something, and SHALL tell them that a new reading or a later member message that bears on a Closed_Case, whatever its Case_Outcome, is a reason to reopen it, with the new evidence as its Grounds (criterion 6).

### Requirement 2: Share Evidence Honestly

**User Story:** As a viewer, I want a Mate to see only what its Body captured or what another Mate showed it, and to know a description of a picture is someone's reading of it, so that no Mate learns what no one gave it.

Replaces Dead Reckoning requirements 5.13 and 8.10. They read: 5.13, "WHEN an initiating Observation includes authorized Visual_Evidence, THE Dead_Reckoning_System SHALL make the image available to the turn of the Mate whose Body captured it, and to other Mates' turns only after that Mate shows it in the Channel." 8.10, "WHEN a Mate describes the contents of Visual_Evidence, THE Dead_Reckoning_System SHALL label the description as character interpretation or speculation rather than as a Factual_Record."

#### Acceptance Criteria

1. WHEN an Observation includes authorized Visual_Evidence, THE Dead_Reckoning_System SHALL give the image bytes to the turn of the Mate whose Body captured it, and to another Mate's turn only after the capturing Mate has shown that picture in the Channel. (Replaces 5.13.)
2. WHEN a Mate shows a picture, THE Dead_Reckoning_System SHALL give the image bytes of the newest Shown_Picture in the recent Channel to each later Mate turn and to the Director's choice, and SHALL give no image bytes of a picture that was not shown.
3. WHEN a Mate describes the contents of Visual_Evidence, THE Dead_Reckoning_System SHALL label the description as character interpretation or speculation rather than as a Factual_Record. (Replaces 8.10.)
4. THE Dead_Reckoning_System SHALL keep the description a Mate gives of a Shown_Picture with its label, and SHALL give both to other Mates with the line, with "interpretation" when the Mate gave no label.
5. WHEN a Channel_Case is open and a picture is shown, THE Dead_Reckoning_System SHALL add an entry to its Case_History naming the Mate, the message, and the media.

### Requirement 3: Respond and Challenge with Cited Grounds, Until the Evidence Settles It

**User Story:** As an owner, I want a disagreement between Mates to name what is disputed, what it rests on, and what would settle it, so that it ends when the evidence arrives and not when someone gets tired.

Replaces Dead Reckoning requirements 5.11 and 5.12. They read: 5.11, "WHEN an Investigation involves more than one Mate, THE Dead_Reckoning_System SHALL give at least one Mate one turn that responds to another Mate's persisted Channel_Message." 5.12, "WHEN an Investigation_Decision follows a disagreement, THE Dead_Reckoning_System SHALL record which Mate's position or challenge the decision addresses."

#### Acceptance Criteria

1. WHEN a Channel_Case involves more than one Mate, THE Dead_Reckoning_System SHALL give at least one Mate one turn that responds to another Mate's persisted Channel_Message, and SHALL record in the case which message it answers. (Replaces 5.11.)
2. WHEN a Mate disagrees with another Mate's line in an open Channel_Case, THE Dead_Reckoning_System SHALL let it make a Challenge that names that line, cites at least one Grounds id it was given, and states its Settling_Evidence, and SHALL drop a Challenge that lacks any of the three, counting each drop as one Validator_Rescue.
3. WHEN a Challenge is kept, THE Dead_Reckoning_System SHALL add it to the Case_History with the challenging Mate, the challenged Mate and message, the Grounds, and the Settling_Evidence.
4. THE Dead_Reckoning_System SHALL keep a Challenge open until a later message settles it, the challenger withdraws it, or its case ends.
5. WHEN a later Mate message names an Open_Challenge and cites either at least one Observation posted after the Challenge, or at least one message from a member posted after the Challenge that names the Challenge or answers its Disputed_Claim (for example "that was me"), THE Dead_Reckoning_System SHALL treat the Challenge as settled by that evidence, SHALL record in the Case_History which kind of evidence settled it (Observation or member message) and which ids, and SHALL record what the message found: that the challenger was right, that the claim was right, or that neither was.
6. WHEN the challenging Mate withdraws its Challenge, THE Dead_Reckoning_System SHALL close it as withdrawn, and no other Mate SHALL be able to withdraw it.
7. WHEN a Mate repeats a Disputed_Claim of an Open_Challenge without any Grounds that were not already cited in that case, THE Dead_Reckoning_System SHALL record the repetition in the Case_History, and on that Mate's next turn SHALL tell it that the claim is already disputed and what would settle it.
8. WHEN a Case_Decision follows a Challenge, THE Dead_Reckoning_System SHALL record which Mate's position and which message the decision addresses. (Replaces 5.12.)
9. WHILE a Channel_Case has an Open_Challenge, THE Dead_Reckoning_System SHALL keep a physical proposal from a Mate in that case only when it names an Open_Challenge it addresses, and SHALL drop it otherwise, keep the Mate's words, and count one Validator_Rescue.
10. WHEN a Mate's proposal or decision names an Open_Challenge, THE Dead_Reckoning_System SHALL treat that Challenge as addressed, and an addressed Challenge SHALL stay open until criterion 4 closes it.
11. WHEN a Channel_Case is open and nothing new has reached it since a Mate's own last line in it, THE Dead_Reckoning_System SHALL tell that Mate so on its turn and keep the case's question in its input. New means a member's line, a card from a shared tool, a shown picture, or an Observation that no line up to and including that last line cited, whether in a later line or sensed on this turn. A Director line is never new. A Mate with no line in the case is not told.

### Requirement 4: Record What Each Decision Was, Including No Change

**User Story:** As an owner, I want to see what a case decided and why, and also when it decided nothing, so that a quiet outcome is as honest as an action.

#### Acceptance Criteria

1. WHEN a Mate proposes a physical action in a Channel_Case, THE Dead_Reckoning_System SHALL add a Case_Decision to its Case_History with the proposing Mate, its reason, the Action_Record, and any Challenge it addresses.
2. WHEN a Mate decides in a Channel_Case to keep watching or that nothing changes, THE Dead_Reckoning_System SHALL add a Case_Decision with its reason and any Challenge it addresses, and SHALL keep it only with a reason.
3. THE Dead_Reckoning_System SHALL keep a Case_Decision only when every id it cites is one the deciding Mate was given in that turn.
4. THE Dead_Reckoning_System SHALL NOT record a Case_Decision, Challenge, or response for a message that is not in the case's World.

### Requirement 5: End a Case as Concluded, Unresolved, or Incomplete

**User Story:** As an owner, I want a case to end in a way that says what was learned, so that "could not tell" is not mistaken for "answered" or for "failed".

#### Acceptance Criteria

1. WHEN a Channel_Case is open, THE Director MAY close it, and a Mate MAY say in its turn that the case has run its course, each with a Case_Outcome of Concluded or Unresolved and a reason.
2. WHEN a Channel_Case ends Concluded, THE Dead_Reckoning_System SHALL record the reason and the Evidence_Items that answer the question, and SHALL end it as Completed. A Mate's or the Director's Concluded close SHALL cite at least one Observation or one member's line that shows the answer, and SHALL be dropped otherwise, counting one Validator_Rescue; a likely or probable answer, and any character's own line, is not a record, and ends Unresolved.
3. WHEN a Channel_Case ends Unresolved, THE Dead_Reckoning_System SHALL record the reason, what is still unknown, and each participating Mate's position as it stood (its last line in the case and whether it holds an Open_Challenge), SHALL force no agreement, and SHALL end it as Completed. A closer MAY give its best guess, which SHALL be kept as its position and never as the result.
4. WHEN a Channel_Case ends Incomplete because a step failed or approval blocked it, THE Dead_Reckoning_System SHALL record the failed step or blocking reason and SHALL end it as Incomplete.
5. THE Dead_Reckoning_System SHALL keep the Case_Outcome in the Case_History as its own field, so that Concluded and Unresolved stay distinct although both end Completed.
6. WHEN a Channel_Case has had no new Case_Link for the Case_Idle_Limit, THE Heartbeat SHALL end it Unresolved with the reason that it went quiet, and SHALL NOT end it Incomplete.
7. WHEN a Channel_Case ends Concluded or Unresolved, THE Dead_Reckoning_System SHALL ask each participating Mate for one Memory_Decision through the Mate's reflection, record each in the Case_History, and persist each by the same rules as a reflection at the end of an exchange. (This is how frozen 4.6 is met for Channel_Cases.)
8. IF a participating Mate's reflection fails, THEN THE Dead_Reckoning_System SHALL record that Mate's Memory_Decision as keeping nothing, with the reason that the reflection failed, and the case SHALL still end.
9. WHEN a Heartbeat is due and a Channel_Case is open, THE Director's review SHALL be given the case and its Open_Challenges, and an uneventful Heartbeat SHALL still post nothing.
10. WHEN a Channel_Case opens and when it ends, THE Dead_Reckoning_System SHALL post a Director line in the Channel that says so, with the question or the Case_Outcome and reason, and SHALL keep the case id and event in that message's structured detail.

### Requirement 6: Wait for Approval, or End Without the Action

**User Story:** As an owner, I want a case whose action needs my approval to wait for it honestly, and to end honestly if I never give it.

Replaces Dead Reckoning requirement 18.10. It read: "IF an unattended Investigation cannot proceed without Human_Approval, THEN THE Dead_Reckoning_System SHALL remain Waiting_For_Approval, conclude without the action when the evidence supports a conclusion, or persist an incomplete state with the blocking reason."

#### Acceptance Criteria

1. WHEN a Mate's physical proposal in a Channel_Case needs Human_Approval, THE Dead_Reckoning_System SHALL put the case in Waiting_For_Approval until the Action_Record is approved, rejected, or has expired. (Replaces 18.10.)
2. IF the Action_Record is rejected or has expired, THEN THE Dead_Reckoning_System SHALL end the case Concluded without the action when a Mate or the Director has concluded from the evidence, Unresolved when they said they could not tell, and otherwise Incomplete with the blocking reason.
3. WHEN the Action_Record runs, THE Dead_Reckoning_System SHALL keep the case open for the post-action Observation, and the case SHALL NOT report a successful outcome from the command alone (Requirement 7 of the frozen spec).
4. THE Dead_Reckoning_System SHALL NOT send or hold back any physical command because of a case's state. Authorization stays with the Action_Record.

### Requirement 7: Bound Retries and End Honestly When a Step Keeps Failing

**User Story:** As an owner, I want a model step that keeps failing to end the case as Incomplete with the reason, so that a case never hangs silently and one stuck case never holds up the others.

Replaces Dead Reckoning requirements 5.9 and 18.11. They read: 5.9, "IF a required Vertical_Slice step cannot complete, THEN THE Dead_Reckoning_System SHALL identify the Vertical_Slice as incomplete and report the failed step and reason." 18.11, "WHEN a Bounded_Processing_Invocation advances an Investigation, THE Dead_Reckoning_System SHALL persist a Processing_Checkpoint containing the committed progress, pending work, completed effects, and retry state."

#### Acceptance Criteria

1. IF a step of a Channel_Case cannot complete after the Retry_Bound, THEN THE Dead_Reckoning_System SHALL end the case Incomplete and report the failed step and reason in its Case_History. (Replaces 5.9.)
2. WHEN a Mate turn or Director choice in a World with an open Channel_Case fails, THE Dead_Reckoning_System SHALL persist the step, the attempt count, the last error, and the time in the case's checkpoint retry state before the job is tried again. (Replaces 18.11 for Channel_Cases.)
3. WHEN a Channel_Case advances, THE Dead_Reckoning_System SHALL persist a Processing_Checkpoint containing the committed progress, pending work, completed effects, and retry state. (Replaces 18.11.)
4. WHEN a job fails for good, THE Dead_Reckoning_System SHALL keep every Channel_Message, Challenge, Case_Decision, and Action_Record the case had.
5. WHILE one Channel_Case's job is waiting to be retried, THE Dead_Reckoning_System SHALL go on with other Worlds' jobs, and a failed job SHALL NOT stop the worker.
6. THE Dead_Reckoning_System SHALL NOT retry a step beyond the Retry_Bound, and SHALL NOT start a physical action from a retry.
7. WHEN a case ends Incomplete, THE Dead_Reckoning_System SHALL NOT ask for Memory_Decisions, because the step that failed is the model call they need.

### Requirement 8: Warn the Owner When a World's Model Use Passes a Daily Limit

**User Story:** As an owner, I want a warning when my World's Mates and Director use more model than I meant to pay for, without the World being stopped or the Mates being told to talk less.

Replaces the spending-alarm sentence of Dead Reckoning requirement 3.13. It read: "A spending alarm SHALL guard against runaway exchanges; the release SHALL NOT impose a fixed limit on how much Mates talk." The rest of 3.13 is built and stays.

#### Acceptance Criteria

1. WHERE an owner sets a Daily_Spend_Limit for a World, THE Dead_Reckoning_System SHALL measure the World's model use each local day (in the World's own time zone) as the input and output tokens of its recorded model calls.
2. WHEN a World's model use for its local day passes its Daily_Spend_Limit, THE Dead_Reckoning_System SHALL record one Spend_Alarm for that World and day, with the limit, the tokens used, and the tokens used by each Mate and by the Director, and SHALL record no second Spend_Alarm for the same World and day.
3. WHEN a Spend_Alarm exists for a World's current local day, THE World_Page SHALL show a warning with those figures to members who may edit the World's setup, and SHALL NOT show it to other members.
4. THE Spend_Alarm SHALL NOT stop the World, stop a Mate or the Director, delay a job, or limit how much Mates talk. THE existing runaway fuse on one exchange's turns is not changed.
5. WHERE no Daily_Spend_Limit is set, THE Dead_Reckoning_System SHALL record no Spend_Alarm.
6. THE Dead_Reckoning_System SHALL accept a Daily_Spend_Limit only from a member who may edit the World's setup, as a whole number of tokens from 1,000 to 1,000,000,000, and SHALL refuse any other value.

### Requirement 9: Measure What Changed

**User Story:** As a maker, I want to know whether cases open, advance and close, and whether Mates stop repeating themselves against an open challenge, so that I can tell the story worked.

#### Acceptance Criteria

1. THE Scene_Evals SHALL include a scene in which two Mates disagree about a reading and one Mate can gather the Settling_Evidence, using only seeded Observations.
2. WHEN the scene is run, THE Scene_Eval SHALL check that a case opens, that the Challenge is answered or stays open and is reported as which, that the case ends with a Case_Outcome, and that every Case_Decision cites only ids the deciding Mate was given in that turn.
3. THE maker SHALL be able to count, for a live World over a day through the Animates MCP, the cases opened, the cases ended Concluded, Unresolved, and Incomplete, the share of Mate-to-Mate replies inside a case that belong to a case that reached a Case_Decision, and the claims repeated against an Open_Challenge.
4. THE maker SHALL record that live count beside the 16 November 2026 baseline in the Mates and the Channel epic page: 710 of 1,550 messages were Mates answering one another, and none of those threads reached a conclusion.
5. THE Channel messages that the MCP returns SHALL carry, for a message that belongs to a case, the case id and the role it had in it, so that the count needs no other source.
6. THE worker building this story SHALL NOT run `npm run scene:eval` or any other command that calls Bedrock. The owner's side runs the scene.

### Requirement 10: Keep the Records of What This Story Replaced

**User Story:** As a maintainer, I want each requirement to be edited in one place, so that no two specs disagree.

#### Acceptance Criteria

1. THE frozen Dead Reckoning spec's "Replaced requirements" table SHALL have one row each for 3.13 (spending-alarm sentence), 5.9, 5.11, 5.12, 5.13, 5.14, 8.10, 18.10, and 18.11, naming this story.
2. THE frozen spec SHALL receive no other edit.
3. THE epic page SHALL link this story and state its status.
