# Requirements Document

## Introduction

Tidy Device Cards makes a device's card say what is true and show only what matters. The Tuya live check on 20 November 2026 found five things that do not hold up on the cards owners already have:

1. Every device reached through a Gateway shows "Not connected" on every capability, because only a board pairing marks a device active.
2. "Looks right" asks about test results, not about what is attached. The board report's signature includes whether each check passed, so one flaky check (a camera still that fails once) asks the owner again, as Moulder's card does.
3. A gateway device's login and setup help is on its card all the time, even when the login works.
4. A lock with many related senses shows every one as its own row.
5. A sense the unit does not have, such as a lock's doorbell, cannot be removed from the card or from what the Mates are given.

After this story the card says a gateway device is connected while its Gateway is online and its last check passed. "Looks right" asks only about what is attached. A passing check marks a capability working and a failing one not working, directly. Login help shows only when it is needed. Related senses are shown in groups that the registry entry describes, and the owner can hide a sense the unit does not have.

Replaces no Dead Reckoning requirements. Dead Reckoning Requirement 18.17 (an owner confirms which parts belong to a board's device before their capabilities are added) still holds as written: Requirement 2 below only narrows when a board asks again.

This story edits two requirements in place, in stories that are still in progress, because it changes their behaviour:

- **Tuya devices through the gateway**, Requirement 5.4 (see Requirement 2.7 below).
- **Home gateway**, Requirement 3.3, which says the same about a Gateway_Device's "Looks right" (see Requirement 2.7 below).

This story builds on, and does not redefine:

- **Home gateway** (`.kiro/specs/home-gateway/`) and **Tuya devices through the gateway** (`.kiro/specs/tuya-devices-through-the-gateway/`). They own the Gateway, the checks it posts, the Control_Switch and the lock's registry entry. This story changes what the server does with a check and what the card shows.
- **Mates choose when to speak** (`.kiro/specs/mates-choose-when-to-speak/`). It owns Perceptions and triggers. A hidden sense is simply not given to a Mate.
- **V2 Mates choose to move** (`.kiro/specs/v2-mates-choose-to-move/`). It owns the Action_Entry. This story adds a second, separate object to a capability definition and leaves the Action_Entry alone.

## Glossary

- **Gateway_Device**: A device reached through a Gateway, in place of a board.
- **Check_Round**: One set of checks a board or Gateway reports for a device, as one report.
- **Reach_Reason**: An optional word on a reported check that says why it failed when the cause was not the capability itself: `unreachable` (the device or its cloud could not be reached) or `login` (the device's login was refused).
- **Attachment_Signature**: The fingerprint of what a board found attached: each part's way of connecting and its model, or, for an unknown part, its description. It holds no check result.
- **Card_Group**: A named set of related senses of one device that the card shows as one row. A Card_Group is described in the registry entry, in the `card` object of each capability definition that belongs to it.
- **Group_Row**: The one line the card shows for a Card_Group: its label, and the latest event among its senses with that event's method and member.
- **More_List**: The folded list on a card that holds the senses a registry entry marks as secondary.
- **Hidden_Sense**: A read capability the owner has hidden for one installed device. It stays in the record but is not shown on the card and is not given to any Mate.
- **Device_Card**, **Gateway**, **Control_Switch**, **Observation**, **Perception**, **Registry entry**: As defined in the Home gateway, Tuya, and Mates choose when to speak specs.

## Requirements

### Requirement 1: A Gateway device is connected while it can be reached

**User Story:** As an owner, I want a gateway device's card to say it is connected when it works, so that I do not read "Not connected" on a lock that is reporting.

#### Acceptance Criteria

1. THE Device_Card SHALL show a Gateway_Device as connected while its Gateway is online and the device's last Check_Round had at least one passing check.
2. WHILE a Gateway_Device is connected, THE Device_Card SHALL show each capability's own status and last result, as it does for a board's device.
3. WHILE its Gateway is offline, or its device has never had a Check_Round, or its last Check_Round had no passing check, THE Device_Card SHALL show "Not connected" on each capability, with the reason the card already gives for the Gateway or the failed checks.
4. THE system SHALL decide this from what it already stores about the Gateway and the device's last report. It SHALL NOT add a stored flag that must be kept in step with them.
5. A board's device SHALL be shown as connected exactly as it is today.

### Requirement 2: "Looks right" asks about what is attached, never about test results

**User Story:** As an owner, I want to be asked to confirm a device only when its parts change, so that one failed camera still does not send me back to confirm again.

#### Acceptance Criteria

1. THE Attachment_Signature SHALL be built from each part's way of connecting and its model, or its description when the model is unknown, and SHALL NOT include any check or its result.
2. WHEN a board reports parts whose Attachment_Signature equals the one the owner confirmed, THE device SHALL stay confirmed, whatever its checks say.
3. WHEN a board reports a part added, a part removed, or a part recognised as a different model, THE Device_Card SHALL ask the owner to press "Looks right" again.
4. THE Device_Card SHALL NOT ask the owner to confirm a Gateway_Device. The owner chose its model when adding it.
5. WHEN a Check_Round is reported, for a board's device or a Gateway_Device, THE system SHALL mark each capability it names working when its check passed and not working when its check failed, at once, without waiting for the owner.
6. A check that carries the Reach_Reason `unreachable` SHALL change no capability's status. It SHALL still be shown on the card, with its reason.
7. WHERE a Gateway_Device's capability is a physical action, a passing check SHALL record the check's result but SHALL NOT make the action Available. It becomes Available only when it has been tried and its outcome confirmed, as Tuya Requirement 5.3 says. This story edits **Tuya devices through the gateway** Requirement 5.4 to read: "WHEN a Check_Round is reported, THE system SHALL record each check on its capability directly, as for a camera, and the owner SHALL NOT be asked to confirm a Gateway_Device." It edits **Home gateway** Requirement 3.3 the same way. Both edits are made in this story's spec pull request.
8. WHEN the owner presses "Looks right" on a board's device, THE system SHALL still add the capabilities of the chosen parts, as it does today, and SHALL apply the checks already reported to the capabilities that are new.
9. A device already confirmed before this story SHALL be asked once more at most, when its board next reports, because its stored signature was built the old way.

### Requirement 3: Login and setup help shows only when it is needed

**User Story:** As an owner, I want a working device's card to be quiet, so that I see login help only when the login is the problem.

#### Acceptance Criteria

1. THE Gateway SHALL put the Reach_Reason `login` on each failed check of a Check_Round that failed because the device's login was refused, and `unreachable` on each that failed because the device or its cloud could not be reached.
2. THE Device_Card of a Gateway_Device SHALL show the login command and the setup steps, such as the Tuya steps, only while no Check_Round has been reported for it, or while its last Check_Round carried the Reach_Reason `login`.
3. WHILE the last Check_Round had passing checks or only other failures, THE Device_Card SHALL NOT show the login command, the "Enter its login again" fold, or the setup steps.
4. THE Device_Card SHALL keep showing the Gateway line, the last-reachable line, each failing check with its reason, and the update commands exactly as they are, whenever they apply.
5. THE system SHALL NOT keep a login in Animates or send one to it. The login command stays a command run on the Gateway's computer.

### Requirement 4: A device with many related senses shows them grouped

**User Story:** As an owner, I want a lock's card to show one Unlocks line, not one row for each way of unlocking, so that I can read it.

#### Acceptance Criteria

1. THE registry SHALL let a read capability's definition carry a `card` object with: `group` (a short slug), `groupLabel` (the words shown), `method` (the words for this sense within its group, such as "password"), and `more` (true when the sense belongs in the More_List).
2. THE registry SHALL refuse a malformed `card` object with a plain message for each rule, and SHALL accept a definition with none. A capability with none SHALL be shown as it is today.
3. THE Device_Card SHALL show one Group_Row for each Card_Group that has at least one shown sense: the group label, and the latest event among the group's senses, as its method and member, such as "Unlocks: by password, member 1", with when it was reported.
4. A Group_Row for a group with no event yet SHALL say so ("Nothing reported yet") and SHALL NOT invent one.
5. THE Device_Card SHALL show the senses a registry entry marks `more` under a More_List, each on its own row.
6. THE Mates SHALL still be given every event on its own, with its own capability name, summary and trigger. Only the card groups them.
7. THE tuya-door-lock registry entry SHALL describe: one Unlocks group (fingerprint, password, temporary code, card and app unlocks), one Alarms group (the lock alarm), its battery, and its remote unlock shown as their own rows, and the doorbell, the duress report and the unlock request under More.
8. Grouping SHALL come only from the registry entry. No code SHALL name a device, a model or a group. The same `card` object SHALL work for a camera's or the Roomba's senses, and a test SHALL show it on a camera-shaped entry.

### Requirement 5: The owner can hide a sense this unit does not have

*Replaced by Device cards at a glance, Requirement 7 (`.kiro/specs/device-cards-at-a-glance/`).*

**User Story:** As an owner, I want to hide the doorbell on a lock that has none, so that it is not on the card and the Mates are not told about it.

#### Acceptance Criteria

1. THE owner SHALL be able to hide a read capability of one of their devices from its card, and to show it again.
2. A Hidden_Sense SHALL NOT appear on the card, in a Group_Row, or in the More_List, and the card SHALL list hidden senses in one folded "Hidden senses" line with a "Show" control for each.
3. A Hidden_Sense SHALL NOT be given to any Mate: not as an ability, not as a trigger that wakes it, not as a latest reading, and not as an unreported reading.
4. A Hidden_Sense SHALL still be kept if it reports: an Observation is stored as it is now, so showing the sense again loses nothing.
5. THE system SHALL NOT let the owner hide a physical action. A Control is switched off with its Control_Switch.
6. THE system SHALL keep each device's hidden senses separate from every other device and World, under the same row-level security as the capability itself.
7. Hiding and showing SHALL be recorded in the device's capability row, so they survive a restart and a board's or Gateway's new report.
8. WHEN every sense of a Card_Group is hidden, THE Device_Card SHALL NOT show the group's row.

### Requirement 6: Behaviour that stays as it is

**User Story:** As an owner, I want nothing else on my devices to change, so that the cards I know still work.

#### Acceptance Criteria

1. THE Control_Switch, approval, claiming, finishing and bounded actions SHALL NOT change.
2. THE Gateway's checks, readings, events and schedule SHALL NOT change, except that each failed check carries a Reach_Reason where Requirement 3.1 says.
3. NO row-level security policy SHALL be weakened or replaced.
4. THE tenant-isolation tests and the transaction-runner tests SHALL pass unchanged.
5. A device with no `card` object, no hidden sense and a board SHALL look and behave as it does today, apart from the confirmation rule in Requirement 2.
