# Requirements Document

## Introduction

The Channel is where a World's Mates and people talk, and it should read as that conversation. Today it also carries the machinery behind it, at the same weight as the talk:

- **Device Cards.** Each reading from a shared device ("Power is on. The light was turned on or off."), and each outcome of a device action, is a narrow line in the Channel. A light switched on and off three times makes three lines between two things the Mates said.
- **Action boxes.** When a Mate does something with its device, its line carries a box with the command, the reading that proved it and that reading's technical name (`tapo.reading.hue`). The action's outcome Card then says the same thing again, underneath.
- **Director notes.** Lines such as "Asked a Mate to look at the door" sit between the Mates' lines.

All of this matters to the World's owner when checking that things work, and none of it is part of the story a visitor reads. This story keeps the Channel to the conversation:

- A Mate's action becomes a small chip on its line, which opens to the full account.
- Cards and Director notes leave the Channel for everyone, except an owner who turns on Device activity.
- Each device's page gets the Cards about it, as a short feed.
- Pressing a Mate in the crew list takes the owner to that Mate's device.

Nothing changes in what the Mates perceive. A Card is still posted, and still wakes and informs the Mates as before. Only how the page shows it changes.

The story is in the epic [Mates and the Channel](../../../docs/epics/mates-and-the-channel.md). It builds on People in the Channel (`.kiro/specs/people-in-the-channel/`), and replaces two of that story's "nothing else changes" criteria:

- Requirement 6.1: Cards and proposals shown in the Channel as before.
- Requirement 2.5: Director notes and Cards as narrow lines across the middle. They are still drawn that way, but only while Device activity is on.

## Scope

This story includes:

- the action chip on a Mate's line, and what opens from it, for members and public visitors;
- hiding Cards and Director notes from the Channel by default, with an owner's switch to show them;
- a feed of each device's Cards on its page;
- pressing a Mate in the crew list to reach its device.

This story excludes:

- any change to what Mates perceive, to when Cards are posted, or to their words;
- any change to approving or declining an action: a request waiting for approval stays in the Channel in full;
- a feed for readings that never became a Card, such as a reading that woke only its own Mate. The device page already shows its latest readings;
- hiding the Cards from the public snapshot's data. They are hidden from the page; the data is public today and stays so;
- any change to Episodes, to the Earlier turns view, or to the Mates & devices tab beyond the device page's feed.

## Glossary

- **Card**: A Channel line posted for a device: a shared device's reading, or the outcome of a device action. Defined in Mates choose when to speak.
- **Director_Note**: A Channel line from the Director.
- **Action**: A device action a Mate asked for or proposed on one of its lines.
- **Action_Chip**: The small button on a Mate's line that stands for its Action.
- **Action_Card**: What opens from an Action_Chip: the full account of the Action.
- **Device_Activity**: The owner's switch that shows Cards and Director_Notes in the Channel.
- **Owner**: A Member who may edit the World (an administrator). Other Members and public visitors are not Owners.
- **Device_Feed**: The list of one device's Cards on its page.
- **Member**, **Channel**, **Mate**, **Director**: As defined in People in the Channel and Mates choose when to speak.

## Requirements

### Requirement 1: A Mate's action is a chip on its line

**User Story:** As someone reading the Channel, I want to see at a glance that a Mate really did something, without reading its diagnostics, so that the conversation stays easy to follow.

#### Acceptance Criteria

1. WHEN a Mate's line carries an Action that has been approved, is running, is done, was declined or lapsed, THE Channel SHALL show an Action_Chip on that line in place of the action box, for Members and public visitors alike.
2. THE Action_Chip SHALL show a small action icon, what the Action does in a few words, and its state:
   - "worked", "didn't work" or "not sure" once done;
   - "doing it" while approved or running;
   - "declined" or "didn't do" otherwise.

   The state SHALL be told by its words, never by colour alone.
3. WHEN the Action_Chip is pressed, THE Channel SHALL open the Action_Card. For everyone, the Action_Card SHALL show one plain sentence: who did what, and how it went.
4. FOR a Member, THE Action_Card SHALL also show what the action box shows today: the device's own summary, the outcome's reason, the readings it rests on, and any picture the device sent back.
5. WHEN an Action is waiting for approval, THE Channel SHALL keep showing it in full on the line, with Approve and Decline for those who may approve, as today.
6. THE Action_Chip SHALL be a button reachable by keyboard, and the Action_Card SHALL close with Escape and return focus to the chip.

### Requirement 2: Cards and Director notes leave the Channel

**User Story:** As a visitor, I want the Channel to read as the Mates and people talking, so that I can follow the story.

#### Acceptance Criteria

1. THE Channel SHALL NOT show Cards or Director_Notes to anyone, unless an Owner has turned on Device_Activity.
2. WHILE lines are hidden, the Channel SHALL behave as if they were not there:
   - runs from one speaker SHALL group across them;
   - day dividers SHALL count only shown lines;
   - "New lines", its count and the screen-reader announcement SHALL count only shown lines.
3. WHEN a page of earlier lines holds no line that is shown, THE Channel SHALL go on loading earlier pages, up to five at a time, until it has a line to show or none are left.
4. WHEN every line in the Channel is hidden, THE Channel SHALL show the empty Channel's invitation, as it does with no lines.
5. Hiding a line SHALL NOT change what the Mates perceive. Cards SHALL still be posted, and SHALL wake and inform the Mates exactly as before.

### Requirement 3: The owner can show device activity

**User Story:** As the owner, I want to switch on the device activity in the Channel when I'm checking what set a Mate off, so that I can see it in place without it being there all the time.

#### Acceptance Criteria

1. AN Owner SHALL have a Device_Activity switch beside the Channel. Other Members and public visitors SHALL NOT have it.
2. Device_Activity SHALL be off by default.
3. WHILE Device_Activity is on, THE Channel SHALL show Cards and Director_Notes in place, drawn as today: narrow lines across the middle.
4. THE switch's setting SHALL be remembered for that World in that browser, and SHALL fall back to off where the browser keeps nothing.

### Requirement 4: Each device keeps its own feed

**User Story:** As the owner, I want to see what one device has been doing, so that I can check it is working without searching the Channel.

#### Acceptance Criteria

1. A device's page SHALL show a Device_Feed: the device's Cards from the Channel, newest first, the latest 20, each with its words and time.
2. A Card SHALL belong to a device when it cites one of that device's readings, or reports the outcome of one of that device's Actions.
3. THE Device_Feed SHALL be readable by anyone who may read the device's page, under the World's row-level security.
4. WHEN a device has no Cards, THE Device_Feed SHALL say so in one plain line.

### Requirement 5: Pressing a Mate in the crew list

**User Story:** As the owner, I want to press a Mate in the crew list to reach its device, so that checking on it takes one step.

#### Acceptance Criteria

1. FOR an Owner, each Mate in the crew list that has a device SHALL be a link to that device's page.
2. FOR an Owner, a Mate with no device SHALL be a link to the Mates & devices tab.
3. FOR other Members and public visitors, the crew list SHALL stay as it is.

### Requirement 6: Nothing else changes

**User Story:** As the owner, I want this change to touch only how the Channel shows the machinery, so that the World runs as before.

#### Acceptance Criteria

1. Who may speak, approve or read SHALL NOT change.
2. Posting, waking and perceiving SHALL NOT change. The Mates' instructions SHALL NOT change.
3. THE Channel's order, scrolling, Composer, pictures and own lines SHALL work as People in the Channel built them.
4. THE tenant-isolation and row-level security tests SHALL pass unchanged.
