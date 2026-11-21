# Requirements Document

## Introduction

Classify Outcomes From Post-Action Evidence gives every device one way to say whether an action worked. Today the outcome of an action is whatever the board or Gateway writes in its result: `finish_device_action` stores the `outcome` word it is given. The Roomba's board, the Tuya driver and the camera each judge their own evidence in their own code. The server never checks that a "successful" has any evidence behind it, and the evidence is not recorded with the outcome.

After this story one pure function decides the outcome from three things: how far the command got, what the device answered, and the fresh Observations that came after. A command that was sent, or that the device acknowledged, is never an outcome on its own. The outcome is `successful` or `failed` only when an Observation (or a before-and-after reading the device reports) shows the intended result did or did not happen, and it is `inconclusive` with the missing evidence named in every other case. The Observations that decided it are stored with the action and cited in the Channel line. The story also finishes the proof that the command ledger is safe: concurrent claims and a lost response are tested for every action, such as Find and Send home, where the earlier stories do not already cover them.

Replaces dead-reckoning requirements 7.3, 7.4 and 7.5. Each is restated in full below (Requirements 2, 3 and 4). Requirements 7.1, 7.2, 7.6 and 7.7 still hold as written, and Requirement 1 below adds the tests that prove 7.1 and 7.2 for every action.

The epic page lists this story under frozen requirements 7.4, 7.5, 8.1 and 8.2. Frozen Requirement 8 is about facts and fiction, not the command ledger, so the story does not replace 8.1 or 8.2. The ledger proof it adds (Requirement 6) is new behaviour, described here without a frozen number. See "Decisions the epic did not settle" in the design.

This story builds on, and does not redefine:

- **V2 Mates choose to move** (`.kiro/specs/v2-mates-choose-to-move/`). It owns the Action_Entry, the `action_outcome` job and the Outcome_Line. This story adds one optional field to the Action_Entry and changes what decides the outcome the line reports.
- **Tuya devices through the gateway**, **Safe return home** and **Bounded movement from Mates**. They own the Gateway and board programs and their own ledger tests. This story adds the evidence field to the Tuya result and leaves the other programs' outcome code alone.
- **Mates choose when to speak** (`.kiro/specs/mates-choose-when-to-speak/`). It owns Perceptions, which the Outcome_Line uses as it does today.

## Glossary

- **Action_Record**: One action's lifecycle row, `app.action_record`, with its `command_status` (`not_claimed`, `claimed`, `not_sent`, `sent`, `uncertain`) and its `outcome` (`successful`, `failed`, `inconclusive`).
- **Device_Answer**: What the board or Gateway says about a command in its result: the `sent` word and the `response` object. It is a record of what the device said, never of what happened.
- **Expectation**: An optional `expect` object in an action's registry entry that says what a fresh reading must show for the action to have worked. It is one of `{ "reading": <capability name>, "becomes": <value>, "tolerance"?: <number> }`, `{ "reading": <capability name>, "matches": { <field>: <value>, ... }, "tolerance"?: <number> }` or `{ "reading": <capability name>, "changes": true }`, where a value may be `"{setting}"`, the value the command asked for in that setting. (Placeholders, `tolerance` and `matches` were added at review.)
- **Evidence_Item**: One fresh fact the classifier may use: an Observation of the action's own device taken after the command was claimed, or a before-and-after reading the device reports in its Device_Answer (`response.evidence`).
- **Classification**: The classifier's result: the outcome, a plain reason, the Evidence_Items it cites, and, for `inconclusive`, the evidence that was missing.
- **Outcome_Line**: The one Channel line that says how an action went, as the V2 Mates choose to move story defines it.
- **Command_Ledger**: The rows and files that make an action run once: the server's claim and finish of an Action_Record, and the board's or Gateway's own record of a claim it has taken.

## Requirements

### Requirement 1: Sending a command, or its acknowledgment, is never an outcome

**User Story:** As an owner, I want to be told an action worked only when something showed it worked, so that "the device said OK" never counts as success.

#### Acceptance Criteria

1. WHEN a command is sent, THE Action_Record SHALL record that it was sent, and THE system SHALL NOT use the sending as evidence that the intended result occurred.
2. WHEN a device acknowledges a command, THE Action_Record SHALL record the acknowledgment as the Device_Answer, and THE system SHALL NOT use the acknowledgment as evidence that the intended result occurred.
3. THE classifier SHALL return `successful` only when it holds at least one Evidence_Item that shows the intended result, and SHALL cite it.
4. A Device_Answer that says `successful` with no Evidence_Item SHALL be stored as `inconclusive`, with the reason "the device said it worked, but nothing showed it".
5. THE tests SHALL show, for every kind of action in the registry, that a sent command with an acknowledgment and no Evidence_Item is `inconclusive`, never `successful`.

### Requirement 2: A shown result is a successful outcome

*Replaces dead-reckoning requirement 7.3.*

**User Story:** As an owner, I want a successful outcome to cite what showed it, so that I can check it myself.

#### Acceptance Criteria

1. WHEN post-action Evidence_Items show that the intended result occurred, THE system SHALL report a successful outcome and cite those Evidence_Items.
2. WHERE the action's registry entry has an Expectation, THE intended result SHALL be that a fresh reading of the named capability, taken after the command was claimed, becomes the stated value (the command's own value for a `"{setting}"`, within the stated tolerance for a number), has each named field at its stated value when the Expectation says `matches`, or differs from the reading taken before the command when the Expectation says `changes`. A reading that does not show it SHALL never make the outcome successful, and a matching reading SHALL win over one that does not match.
3. WHERE the action's entry has no Expectation and returns a picture, a reading or a path, THE intended result SHALL be that the device's own answer to this action (its linked result), or a fresh Observation of the read capability the entry names as what answers it (`answeredBy`), arrived after the command was claimed. Any other Observation of the device SHALL NOT count. (Narrowed at review: before it, any fresh Observation of the device counted.)
4. A reading taken before the command was claimed SHALL NOT count as evidence of the result, whatever its value, with one exception: the action's own linked answer (the Observation that names this action as the one it answers), dated by the device up to 5 seconds before the claim and received by the server after the claim, SHALL count, because a board's clock may run a little slow. No other reading gets this grace. Nor SHALL a reading count that names another action as the one it answers, or that was taken after the action's window, which ends at its result time plus its `within`. (The grace and the window were added at review; the time used is the device's own when it gives one, else the time the server received it.)
5. A reading the device reports as already having the intended value before the command SHALL NOT make the outcome successful, because it does not show the command did anything. WHEN the device's own report shows the reading already had the intended value before the command, THE outcome SHALL be inconclusive with the reason "It already showed that before the command.", whatever other reading came after it. (Changed by Steer gateway cameras, Requirement 8.2 c and 8.6: before it, the report was only dropped, and a later matching Observation could still make the outcome successful.)

### Requirement 3: A shown miss is a failed outcome

*Replaces dead-reckoning requirement 7.4.*

**User Story:** As an owner, I want a failed outcome only when something showed it failed, or when nothing was sent, so that a quiet device is not called broken.

#### Acceptance Criteria

1. WHEN post-action Evidence_Items show that the intended result did not occur, THE system SHALL report a failed outcome and cite those Evidence_Items.
2. WHEN the command was not sent, THE system SHALL report a failed outcome with the reason that nothing was sent, and SHALL NOT cite any Evidence_Item.
3. WHEN the device's `within` time since the claim has passed at the time of judging, the latest fresh reading of the named capability in the action's window, if its value is not the expected one, SHALL show a miss. Before `within` has passed, no reading SHALL show a miss, because the device may still be moving. (Changed at review: the miss was first decided by when the reading was taken, which left a stuck relay inconclusive, since its only reading is the answer a few seconds after the command.)
4. THE system SHALL NOT report a failed outcome because evidence is missing. Missing evidence is Requirement 4.

### Requirement 4: Missing or insufficient evidence is inconclusive, and says what is missing

*Replaces dead-reckoning requirement 7.5.*

**User Story:** As an owner, I want to be told plainly when nobody can say what happened, and what would settle it.

#### Acceptance Criteria

1. IF post-action Evidence_Items are missing or insufficient, THEN THE system SHALL report an inconclusive outcome and SHALL name the missing evidence in plain words, such as "no reading of the door state after the command".
2. WHEN connectivity is lost after the command was sent, so that `command_status` is `uncertain`, THE system SHALL report an inconclusive outcome until an Evidence_Item supports another conclusion, as dead-reckoning Requirement 7.7 says.
3. WHERE the action's entry returns nothing and has no Expectation (Find, for example), THE system SHALL report an inconclusive outcome with the reason that this action has nothing the device can sense to show it. It SHALL NOT report it successful.
4. WHEN an Evidence_Item arrives after an outcome was stored, THE system SHALL NOT change the stored outcome. It stays as classified when the action was settled (Requirement 5.3).

### Requirement 5: One classifier decides, for every device

**User Story:** As a maker, I want the Roomba, Tuya, Tapo and camera stories to share one judge, so that none of them grades its own evidence.

#### Acceptance Criteria

1. THE classifier SHALL be one pure function with no database, clock, network or model call. It SHALL take the command status, the Device_Answer, the Expectation, the Evidence_Items and the time, and return one Classification.
2. WHEN a board or Gateway finishes an action, THE system SHALL store the outcome the classifier returns for what is known then, and SHALL NOT store the `outcome` word the board sent as the outcome. The board's word is kept in the Device_Answer.
3. WHEN the `action_outcome` job runs after the action's `within` time (or at once when it returns nothing), THE system SHALL classify again with every fresh Evidence_Item of the device in the action's window (from the claim to its result time plus its `within`), store the result once, and then post the Outcome_Line from it.
4. THE stored Action_Record SHALL carry the ids of the cited Observations (`post_observation_ids`, which exists and is unused) and the Classification's plain reason. WHEN an action whose entry returns a picture, a reading or a path is successful by its Expectation, THE Classification SHALL also cite the action's own linked Result_Observation, when it came after the claim, after the reading that decided it. (Added by Steer gateway cameras, Requirement 8.2 b.)
5. THE Outcome_Line SHALL say the reason and show the cited Observations and pictures beside it.
6. A device's own check, such as the Tuya driver's reading before and after a command, SHALL reach the classifier as an Evidence_Item in the Device_Answer's `evidence` object, and SHALL be treated like an Observation: it counts only if it shows a value the Expectation names or, without one, a change to the value the command asked for (the report's `wanted`), and only when `wanted` agrees with the stored command: it equals one of the command's values, or the command carries no value but its operation and `wanted` is true. (The comparison with the asked-for value, and its check against the stored command, were added at review.) Its `value`, `before` and `wanted` may each be a plain value or a reading of 1 to 10 named plain fields, such as a camera's pan and tilt, compared field by field; anything nested is dropped. (Fields added by Steer gateway cameras, Requirement 8.2 a.)
7. THE Roomba board's, the Gateway's and the camera's own `outcome` words SHALL keep being sent unchanged for older programs; the server SHALL ignore them as described in 5.2 and SHALL NOT refuse a result for carrying one.

### Requirement 6: The command ledger is proved safe for every action

**User Story:** As an owner, I want to know a command is never sent twice and never lost silently, for every action and not only the ones I tried.

#### Acceptance Criteria

1. WHEN two boards or two passes of one board claim at the same time, THE system SHALL give one claim to exactly one of them for each Action_Record, for every action kind in the registry.
2. WHEN a result is reported twice, or reported with another claim's id, THE system SHALL accept the first and refuse the rest, and SHALL NOT change the stored outcome.
3. WHEN a board or Gateway loses its response after sending a command, so that the result is never reported, THE system SHALL close the action as inconclusive within the time the ledger already allows, and the program SHALL NOT send the command again.
4. WHEN a board or Gateway restarts after taking a claim, THE program SHALL report the claim uncertain and SHALL NOT send it again, for Find and Send home as for the other actions.
5. THE tests SHALL cover 6.1 to 6.4 for every action kind the earlier stories do not already cover. Each test that an earlier story already has is named in the tasks and not repeated.
6. This story SHALL add no new way for a command to be sent or repeated. It adds tests, and changes code only where a test finds a gap.

### Requirement 7: The owner sees the evidence behind an outcome

**User Story:** As an owner, I want to see what an outcome rests on, so that I can trust or question it.

#### Acceptance Criteria

1. THE action's entry on the Device_Card and in the Channel SHALL show the outcome, the reason, and the cited Observations with their source and time.
2. WHERE the outcome is inconclusive, THE entry SHALL show what was missing.
3. THE Mates SHALL get the same Outcome_Line they get today, with the reason in place of the board's summary where the two differ. No Mate is given a "successful" the classifier did not return.
