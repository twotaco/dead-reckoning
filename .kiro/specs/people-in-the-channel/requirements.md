# Requirements Document

## Introduction

A World's people talk in the same Channel as its Mates, but their lines don't look like part of the story. A Mate's line has a portrait, a speech bubble and any picture it showed. A member's line has the word "Owner" or "Member", a time and plain text, the same weight as a Director note or a device card, so it reads like system output. The box to speak in sits above a list with the newest line first, so it looks like a command field. A member can't show the Mates a picture, though pictures are what Mates talk about most.

This story puts the World's people into the World as themselves. Each member has a name and a portrait in each World they belong to. Their lines are drawn like the cast's, with their portrait and a bubble. They can show the Mates a picture from their phone or computer, and the Mates take it in as something a member showed them, not something they sensed. The Channel reads like a chat: oldest at the top, newest at the bottom, opened at the newest line, with the box to speak in fixed at the bottom of the Channel and an attach button beside it.

The story is in the epic [Mates and the Channel](../../../docs/epics/mates-and-the-channel.md). It builds on Mates choose when to speak (`.kiro/specs/mates-choose-when-to-speak/`), which makes a member's line a perception every Mate hears, and Grounded memory and continuity (`.kiro/specs/grounded-memory-and-continuity/`), whose `told_by_member` source records what a member said.

Replaces no Dead Reckoning requirements.

Requirements here that later work has taken over. The place named in a row is the only place that requirement is now edited.

| Requirement | Replaced by | Date |
|---|---|---|
| 3.8 (an observer can't upload a picture or send a line) and the scope line "an observer still can't" | [World Management](../../../docs/epics/world-management.md), Judges' account: every member may speak and show a picture, an observer too; a public visitor still can't | 2026-12-01 |

A World has one member today, its owner, and the hackathon keeps it that way. Everything here works for any number of members, because the database already allows many: `app.membership` links any number of people to a World, and each Channel line records the person who sent it.

## Scope

This story includes:

- a name and a portrait for each member in each World, set by that member;
- members' lines drawn with their portrait and a bubble, the signed-in member's own lines on the right;
- a member showing a picture in the Channel, with or without words;
- the Mates perceiving that picture, and remembering it as shown by a member;
- the Channel as a chat: oldest at the top, opened at the newest line, earlier lines loaded on scrolling up, and the box to speak in fixed at the bottom;
- the same Channel order and look for public visitors, who read but can't speak.

This story excludes:

- inviting a second member to a World, or any change to roles or who may speak (an observer still can't);
- any privacy control over pictures. A picture shown in a public World's Channel is public, like the Mates' own pictures (owner's decision, 21 November 2026). Privacy comes in a later story;
- more than one picture on a line, video, voice notes, reactions, replies to a line, editing or deleting a line;
- using a member's picture in a Daily Episode, or any change to how Episodes choose pictures;
- giving the Mates a member's portrait. A Mate learns about a person from what they say and show;
- telling the Mates which speakers are people. The Channel already tells them a line came from a member, and that doesn't change;
- live delivery by push. The Channel still refreshes on the World page's timer.

## Glossary

- **Member**: A signed-in person the World's owner has let into the World. A public visitor is not a Member.
- **Member_Profile**: One Member's name and portrait in one World.
- **Display_Name**: The name a Member chooses for one World, 1 to 40 characters. Mates hear lines under it.
- **Member_Portrait**: A Member's picture in one World, square, kept in the World's image store like a Mate's portrait.
- **Member_Picture**: A picture a Member shows in the Channel, attached to one of their lines.
- **Composer**: The box to speak in, with its attach button and Send.
- **Channel_Pane**: The part of the Channel tab that holds the lines and scrolls by itself, with the Composer under it.
- **At_Newest**: The Channel_Pane is scrolled to within one line of its bottom.
- **Own_Line**: A line sent by the Member who is reading the page.
- **Mate**, **Channel**, **Perception**, **Director**, **Card**: As defined in Mates choose when to speak.

## Requirements

### Requirement 1: A Member has a name and a portrait in each World

**User Story:** As a member, I want the Mates and everyone reading the Channel to know me by my name and face, so that I'm part of the World and not a label.

#### Acceptance Criteria

1. THE platform SHALL keep at most one Member_Profile for each Member in each World, holding a Display_Name and an optional Member_Portrait.
2. WHEN a Member who has no Member_Profile in a World first opens the Composer, THE Composer SHALL ask "What should the Mates call you?" before the first line is sent, and SHALL send nothing until a Display_Name is saved.
3. THE Display_Name SHALL be 1 to 40 characters after trimming, and THE platform SHALL refuse any other value with a plain message.
4. A Member SHALL be able to change their own Display_Name and Member_Portrait at any time, and SHALL NOT be able to change another Member's.
5. A Member SHALL be able to set a Member_Portrait by painting one from a short description, in the World's look, the same way a Mate's portrait is painted, or by choosing a photo, which is cropped to a square.
6. A Member SHALL be able to remove their Member_Portrait. Without one, their lines show the same initial-letter avatar a Mate without a portrait shows.
7. THE Crew list SHALL show a People section above the Mates, with each Member's portrait and Display_Name. The signed-in Member's own entry SHALL carry a pencil on the portrait and a way to change the name, the same way a Mate's card does.
8. A Member_Profile SHALL be readable by anyone who can read the World, and writable only by its own Member, under row-level security.

### Requirement 2: A Member's line looks like a cast line

**User Story:** As a member, I want my lines to look like the Mates' lines, so that what I say is part of the story.

#### Acceptance Criteria

1. THE Channel SHALL draw a Member's line with their Member_Portrait or initial avatar, their Display_Name and a bubble, the same as a Mate's line.
2. THE Channel SHALL draw each Own_Line on the right, in a bubble of the World's accent colour, with the reader's Member_Portrait or initial avatar beside it and no name, and every other line on the left. A public visitor has no Own_Lines. (The portrait was added at the owner's request, 23 November 2026.)
3. A line SHALL show the name it was sent under. Changing a Display_Name SHALL change the name on later lines only.
4. Mates SHALL hear a Member's line under the Display_Name it was sent under, in place of "Owner" or "Member".
5. Director notes and device Cards SHALL stay as narrow lines across the middle, set apart from the speakers' bubbles.
6. WHEN two or more lines in a row come from the same speaker within five minutes, THE Channel SHALL show the portrait and name on the first one only.
7. THE Channel SHALL show a day divider ("Today", "Yesterday", or the date) before the first line of each day, in the World's own time zone.

### Requirement 3: A Member can show a picture

**User Story:** As a member, I want to show the Mates a photo, a moth on the window or a muddy pawprint, so that they have something real to talk about.

#### Acceptance Criteria

1. THE Composer SHALL have an attach button that opens the device's photo picker or camera, and SHALL accept one picture per line.
2. WHEN a picture is chosen, THE Composer SHALL show it as a thumbnail with a way to remove it before sending.
3. A Member SHALL be able to send a line that has a picture and no words, and a line with words and no picture, but not a line with neither.
4. THE browser SHALL shrink the picture so that its longer side is at most 1600 pixels and save it as a JPEG before upload. This also drops the photo's location and other embedded details.
5. THE platform SHALL refuse a picture that is not a JPEG or is over the size limit for stills, with a plain message, and SHALL send no line.
6. THE platform SHALL keep a Member_Picture in the World's own store, like a still from a device, readable only by those who can read the World.
7. THE Channel SHALL draw a Member_Picture in the line's bubble, opening full size when tapped, with the caption "Shown by <Display_Name>".
8. An observer, and a public visitor, SHALL NOT be able to upload a picture or send a line.

### Requirement 4: The Mates see what a Member showed them

**User Story:** As an owner, I want the Mates to react to the picture itself, and to remember that I showed it to them, so that it becomes part of their story without being mistaken for something they sensed.

#### Acceptance Criteria

1. WHEN a Member's line has a Member_Picture, THE platform SHALL give the picture to every Mate that thinks about that line, the same way a picture another Mate showed is given.
2. THE Mates SHALL be told the picture was shown by that Member, by Display_Name, and SHALL NOT be told it came from their own senses or any device.
3. A memory, belief or fact formed from a Member_Picture SHALL have the source `told_by_member`, citing that line, and SHALL NEVER have the source `sensed`.
4. WHEN a Mate describes what a Member_Picture shows, THE honesty rules SHALL apply as they do to any picture: what it shows is described as the Mate's reading of it, not as fact.
5. A Member's line with a picture and no words SHALL wake the Mates the same as any Member's line.
6. A Member_Picture SHALL be given only with the line that carries it, and SHALL NOT be given again with later lines.

### Requirement 5: The Channel reads like a chat

**User Story:** As a member or a visitor, I want the Channel to open at the newest line with the box to speak in at the bottom, so that I can follow and join the conversation without scrolling through it.

#### Acceptance Criteria

1. THE Channel SHALL list lines oldest at the top and newest at the bottom, for Members and public visitors alike.
2. THE Channel_Pane SHALL scroll by itself and SHALL fill the height of the screen below the World's header and tabs, with the Composer fixed under it, on phones and on desktop. Where the screen is shorter than a minimum height, the page scrolls instead.
3. WHEN the Channel tab opens, THE Channel_Pane SHALL show the newest line with no scrolling.
4. WHILE the Channel_Pane is At_Newest, new lines SHALL appear at the bottom and stay in view.
5. WHILE the reader has scrolled up, new lines SHALL NOT move what the reader sees, and a "New lines" button SHALL appear at the bottom with their count, taking the reader to the newest line when pressed.
6. WHEN the reader scrolls to the top, THE Channel SHALL load the 60 lines before the oldest shown, without moving what the reader sees, until there are none left. A "Show earlier" button SHALL do the same for keyboard and screen-reader users.
7. WHEN a Member sends a line, THE Channel_Pane SHALL scroll to it, show it at once as sending, and mark it as not sent, with a way to try again, if it fails.
8. ON desktop, Enter SHALL send and Shift+Enter SHALL start a new line. ON a phone, Enter SHALL start a new line and the Send button SHALL send.
9. THE Composer SHALL grow with its text to five lines, then scroll.
10. ON a phone, THE Composer SHALL stay above the on-screen keyboard and clear of the home indicator.
11. THE empty Channel SHALL still invite a Member to say hello, with the Composer under it.
12. New lines SHALL be announced to screen readers politely, and the Channel_Pane SHALL be reachable and scrollable by keyboard.

### Requirement 6: Nothing else changes

**User Story:** As an owner, I want this change to leave how the World runs as it is, so that only how people appear in it changes.

#### Acceptance Criteria

1. THE Director, Cards, proposals with Approve and Decline, the Mates' pictures and the Earlier turns fold SHALL work as before in the new order.
2. Who may speak, approve or read SHALL NOT change.
3. Lines sent before this story SHALL keep the name they were sent under ("Owner" or "Member").
4. THE tenant-isolation and row-level security tests SHALL pass unchanged, and the new table SHALL be added to the World isolation manifest.
