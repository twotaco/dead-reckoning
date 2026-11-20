# Requirements Document

## Introduction

A device's card is hard to read. Moulder's card runs to a full screen: a status badge, a board line, a Gateway line, two "last reported" lines, the Mate's strip, one row for every sense and action each with its own switch and Hide link, the Return safety and Bounded movement tables, and a row of buttons. The owner has to read all of it to learn the two things they came for: is it working, and does it need me.

This story makes the card readable in a moment and puts everything else one step away. The card shows what is true and what needs the owner: the name and model, one status line ("Online, heard 3 min ago"), any alert at the top (a missed return), the Mate living in it, what it can do as plain verb chips, one count line ("4 of 6 actions allowed, 6 of 10 tested"), the last thing that happened, and Try it, Send home where it applies, and Open. Open shows the device page: What it can do, Activity and checks, and Connection, with Advanced folded inside it. Each capability is In use, Not using or Not on this device, set from its menu on the device page.

The story is in the epic [The Animates Look](../../../docs/epics/animates-look.md). It builds on Tidy device cards (`.kiro/specs/tidy-device-cards/`), whose Requirements 1 to 4 and 6 stay as they are, and on Find a device model (`.kiro/specs/find-a-device-model/`), which gives each capability its verb tags.

Replaces no Dead Reckoning requirements.

This story replaces **Tidy device cards Requirement 5, "The owner can hide a sense this unit does not have"**. That requirement covered only senses, put a Hide link on the card for each, and refused to hide an action. Requirement 7 below restates what survives of it (a hidden sense is given to no Mate, is still stored, and is kept per device under row-level security) for all three states. Tidy device cards is an ordinary story, not the frozen spec, so Requirement 5 is edited there in place, in this story's spec pull request: it gets one line that says which story owns it now. The Tidy device cards tests that check Requirement 5 are replaced by the tests named in `tasks.md`, and the pull request lists each with the requirement here that replaces it.

## Scope

This story includes:

- the device card in the World's Crew list, rebuilt as a short summary;
- a device page for each device, with What it can do, Activity and checks, Connection and an Advanced fold;
- the three capability states and the menu that sets them, for senses and actions;
- one status line in place of the board line, the Gateway line and the two "last" lines;
- the same layout for every device, from its registry entry and the owner's choices.

This story excludes:

- any change to what a device does, how checks are run or what a Gateway or board reports, apart from skipping the checks of a capability that is Not on this device;
- the Control_Switch's meaning, approval, claiming, finishing and bounded actions (Tidy device cards Requirement 6.1 still holds);
- the Safe Return Home and Bounded movement rules and settings themselves: they move to the Advanced fold and are not changed;
- editing a device model's registry entry, its groups or its verbs;
- the registry page, the World page's other tabs, and the Mate cards.

## Glossary

- **Device_Card**: One device as the Crew list shows it.
- **Device_Page**: The page for one device, at `/worlds/<slug>/devices/<device id>`.
- **Status_Line**: The one line on a Device_Card that says whether the device is online and when it was last heard.
- **Alert_Strip**: The top of a Device_Card where anything that needs the owner is shown, such as a missed return.
- **Verb_Chip**: A short word on the card for a thing the device can do (Sees, Hears, Moves, Measures, Unlocks, Alerts, Switches), taken from the capability's `verbs` in its registry entry.
- **Count_Line**: The one line "N of M actions allowed, X of Y tested".
- **Use_State**: One of `in_use`, `not_using` or `not_on_device`, set by the owner for one capability of one device.
- **Not_Using**: The Use_State that keeps a capability and its readings but gives it to no Mate. For an action it is the same as switching it off.
- **Not_On_Device**: The Use_State that folds a capability away, gives it to no Mate and skips its checks.
- **Advanced_Fold**: The folded section of the Device_Page that holds the safety limits, the capability names and the Not on this device list.
- **Safe_Defaults**: The limits a device's model gives when the owner has changed none.
- **Capability**, **Sense**, **Action**, **Card_Group**, **Group_Row**, **More_List**, **Gateway_Device**, **Check_Round**, **Control_Switch**: As defined in the Tidy device cards and Home gateway specs. A sense is a read capability and an action is a physical action.

## Requirements

### Requirement 1: The card says what is true in one line

**User Story:** As an owner, I want one line that says whether a device is working and when it last spoke, so that I do not piece it together from four lines.

#### Acceptance Criteria

1. THE Device_Card SHALL show one Status_Line, and SHALL NOT show a board line, a Gateway line, a "Last reachable" line or a "Last reported" line, nor a second status badge.
2. WHILE the device is paused, THE Status_Line SHALL say "Paused".
3. WHILE the device is connected as Tidy device cards Requirement 1 defines it, or its board is online, or it is reporting directly, THE Status_Line SHALL say "Online, heard N ago", where N is the time since the newest of its board's or Gateway's last visit and its last report, in the words the cards already use for a time.
4. WHILE the device is not connected and has been heard before, THE Status_Line SHALL say "Offline, last heard N ago".
5. WHILE the device has never been heard, THE Status_Line SHALL say "Not connected yet".
6. THE Status_Line SHALL come from facts the card already has. THE system SHALL NOT add a stored status.
7. WHERE the Gateway or the board is the reason for the status, the Device_Page's Connection section SHALL say which one. The card SHALL NOT.

### Requirement 2: What needs the owner comes first

**User Story:** As an owner, I want a missed return or a failed login at the top of the card, so that I see it before anything else.

#### Acceptance Criteria

1. THE Device_Card SHALL show an Alert_Strip above everything else when the device has a missed-return alert, and SHALL show nothing there when it has none.
2. THE Alert_Strip SHALL say what the Return safety section says about the alert today: who missed it, why, the deadline, whether home is confirmed, and the alarm on the device.
3. WHEN the device's last Check_Round carried the Reach_Reason `login`, THE Alert_Strip SHALL say its login was refused, with a link that opens the Connection section of the Device_Page.
4. WHEN the device's Gateway is offline or its board is offline for longer than the cards call online today, THE Alert_Strip SHALL say so in one line.
5. THE Alert_Strip SHALL NOT show anything that is only informational. Informational facts belong to the Status_Line or the Device_Page.

### Requirement 3: What it can do, in a few words

**User Story:** As an owner, I want to see that a device sees, moves and measures, and how much of that is switched on, so that I know what the crew has to work with.

#### Acceptance Criteria

1. THE Device_Card SHALL show the Mate living in the device, with its name and portrait, or "Shared tool" when it has none, as it does today, without the portrait button or the long description.
2. THE Device_Card SHALL show one Verb_Chip for each distinct verb among the capabilities that are In use, in the order the verbs are listed in the Find a device model spec, and none for a capability that is Not_Using or Not_On_Device.
3. THE Device_Card SHALL show a Count_Line "A of B actions allowed, T of C tested", where B is the device's actions that are not Not_On_Device, A is those among them that are In use, C is all its capabilities that are not Not_On_Device, and T is those among them whose status is `available` (shown today as "Tested").
4. WHEN the device has no actions, THE Count_Line SHALL leave out the actions part. WHEN it has no capabilities, THE Count_Line SHALL NOT be shown.
5. A capability whose registry entry has no `verbs` SHALL add no chip and SHALL still be counted.
6. THE Device_Card SHALL NOT list capabilities, their switches or their statuses.

### Requirement 4: The last thing that happened

**User Story:** As an owner, I want to see the latest event on the card, so that I know the device is alive without opening it.

#### Acceptance Criteria

1. THE Device_Card SHALL show one line for the newest of the device's last action and its newest reading, with when it happened: for an action, the line the card shows today ("Moulder was asked to … and it …"), and for a reading, its capability's summary and value where it has one.
2. WHEN the device has neither, THE line SHALL say "Nothing has happened yet." and SHALL NOT invent an event.
3. A reading from a capability that is Not_On_Device SHALL NOT be shown. A reading from a capability that is Not_Using SHALL be shown.

### Requirement 5: The card's buttons

**User Story:** As an owner, I want the few buttons I use all the time on the card and the rest behind Open, so that the card is not a row of controls.

#### Acceptance Criteria

1. THE Device_Card SHALL show Try it, Send home where the device has that action, and Open.
2. THE Device_Card SHALL keep Try it's and Send home's reasons for being unavailable, as the card gives them today.
3. WHEN Try it is pressed, THE Try it panel SHALL open on the card as it does today.
4. Edit, Pause or Resume, Reconnect board, Detach, Remove and Give it a character SHALL be on the Device_Page, and SHALL work as they do today.
5. WHEN Open is pressed, THE system SHALL show the Device_Page at its own address, so that it can be linked, reloaded and reached with the browser's back button.
6. A device a viewer who is not the World's owner can see SHALL show no button that changes it, as the card does today.

### Requirement 6: The device page

**User Story:** As an owner, I want one page for a device with everything about it, so that I know where to look.

#### Acceptance Criteria

1. THE Device_Page SHALL show, in order: the Device_Card's summary, What it can do, Activity and checks, Connection, and the Advanced_Fold.
2. WHAT it can do SHALL list the device's actions and senses that are not Not_On_Device, with Card_Groups, the More_List and each capability's status as Tidy device cards Requirements 1 and 4 describe, and SHALL show on each action its "Its Mate may do this" switch, which is the Control_Switch.
3. EACH capability in What it can do SHALL have a menu that sets its Use_State (Requirement 7).
4. Activity and checks SHALL show the last action and its outcome, the device's recent readings with their times, and each check of the last Check_Round with its result and Reach_Reason, and the Try it panel.
5. Connection SHALL show how the device is reached (board, Gateway or direct), whether that is online, when it was last visited, the update command where the Gateway needs one, and the login command and setup steps only when Tidy device cards Requirement 3 says they are needed.
6. A Device_Page for a device that does not exist in the World, or that the viewer may not see, SHALL say so and link back to the Crew list. It SHALL NOT reveal whether the device exists in another World.
7. THE Device_Page SHALL be laid out in the same way for every device, from its registry entry and the owner's choices. No code SHALL name a device, a model or a capability. A test SHALL show it on a camera-shaped, a lock-shaped and a robot-shaped entry.

### Requirement 7: In use, Not using, Not on this device

**User Story:** As an owner, I want to stop using a capability without losing it, or fold away one my unit does not have, so that the crew only works with what is real.

#### Acceptance Criteria

1. THE owner SHALL be able to set the Use_State of any capability of one of their devices, sense or action, from its menu on the Device_Page, and to set it back.
2. A capability SHALL start In use, except that a sensitive action starts Not_Using, as it starts Off today (Tuya devices through the gateway).
3. A capability that is Not_Using SHALL be given to no Mate: not as an ability, not as a trigger that wakes it, not as a latest reading and not as an unreported reading. Its Observations SHALL still be stored, and its readings SHALL still show on the Device_Page.
4. FOR an action, Not_Using SHALL mean the same as its Control_Switch being Off: it cannot be tried or asked for, and its waiting actions that are not yet claimed expire as they do when the switch is turned Off. The switch on the page and the menu SHALL always agree.
5. A capability that is Not_On_Device SHALL be folded away: it SHALL NOT appear in What it can do, in a Group_Row, in the More_List, in the Count_Line, in the Verb_Chips or in the last-event line, and it SHALL be listed only in the Advanced_Fold's "Not on this device" list, each with a way to put it back.
6. A capability that is Not_On_Device SHALL be given to no Mate, as Not_Using is, and its checks SHALL be skipped: a Check_Round that names it SHALL change nothing on it.
7. WHEN every sense of a Card_Group is Not_On_Device, THE Device_Page SHALL NOT show the group's row.
8. A capability that is put back to In use SHALL take its status from the next Check_Round, and SHALL keep the readings stored while it was away.
9. THE system SHALL keep each device's Use_States separate from every other device and World, under the same row-level security as the capability itself, and SHALL record them in the capability's row so they survive a restart and a new board or Gateway report.
10. A Use_State SHALL be changed only by the World's owner. A member who is not the owner SHALL be refused.
11. THE Hide and Show links on the card and the "Hidden senses" fold from Tidy device cards Requirement 5 SHALL be removed. A sense hidden before this story SHALL be Not_On_Device.

### Requirement 8: Advanced is folded inside the device page

**User Story:** As an owner, I want the safety limits and technical names out of the way until I want them.

#### Acceptance Criteria

1. THE Device_Page SHALL hold the Advanced_Fold closed by default, with these in it: the device's safety limits, the capabilities' technical names (such as `tuya.event.unlock-card`), and the "Not on this device" list.
2. THE safety limits SHALL be the Return safety and Bounded movement settings, with one field for each limit and its range as a hint, as they are today.
3. WHILE the owner has changed none of a device's limits from the model's, THE Advanced_Fold's safety part SHALL say "Using safe defaults", and SHALL still show each limit's field and range.
4. WHEN the owner has changed any limit, THE safety part SHALL say which limits are changed and SHALL NOT say "Using safe defaults".
5. THE Return safety and Bounded movement rules, settings, validation, ranges and approvals SHALL NOT change. Only where they are shown changes.
6. A missed-return alert SHALL NOT be shown only inside the Advanced_Fold. It is shown in the Alert_Strip (Requirement 2) and may be repeated in Activity and checks.

### Requirement 9: Behaviour that stays as it is

**User Story:** As an owner, I want nothing else on my devices to change, so that the crew still works.

#### Acceptance Criteria

1. THE Control_Switch, approval, claiming, finishing and bounded actions SHALL NOT change.
2. THE Gateway's and board's checks, readings, events and schedule SHALL NOT change.
3. NO row-level security policy SHALL be weakened or replaced.
4. THE tenant-isolation tests and the transaction-runner tests SHALL pass unchanged.
5. Tidy device cards Requirements 1 to 4 and 6 SHALL still hold: connected, "Looks right", login help only when needed, groups, and the unchanged parts.
6. A device with no verbs in its registry entry SHALL still show a card, with no chips.
