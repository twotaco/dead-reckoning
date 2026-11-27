# Requirements Document

Replaces no dead-reckoning requirements.

## Introduction

Choose when the Channel is public lets a World's owner decide whether visitors see its Channel, and from which moment. A visitor is anyone who reads a World without being one of its members: today, someone who opens the showcase World without signing in.

Before 26 November 2026 a visitor saw the whole Channel. A quick change for a live demo (commit 00c54d0) then hid it from every visitor and hid the Channel tab, and six tests that expect a public Channel have failed since. This story replaces that quick change with an owner's setting.

The setting is one value, the Channel_Public_From time:

- **Private:** no time is set, and visitors see no Channel.
- **Public from a time:** visitors see the Channel lines posted at or after that time. "Every line public" is that time set to when the World was created.

A new World is public from the moment it was created. A World that exists when this story ships starts private, as it is today, so no older test lines appear until its owner chooses a time. Members always see the whole Channel.

No frozen requirement is replaced. The frozen spec never said who outside a World may read its Channel, so the "Replaced requirements" table gets no new row.

## Scope

This story includes:

- the Channel_Public_From value on each World, its default for new Worlds, and private for existing ones;
- the owner's setting for it on the World's Settings tab;
- applying it to everything a visitor can read that comes from the Channel: the lines in the World view, the earlier lines a visitor pages back to, the actions shown on those lines, the earlier turns list, and the stills those lines show; and
- applying it to the daily episodes visitors can watch, by the episode's day, on top of the owner's approval they need today; and
- the Channel tab for visitors when the Channel is public, and the six tests the quick change broke, rewritten for the new rule.

This story excludes:

- choosing whether a World itself is visible to visitors, and which Worlds are (the epic's story "Choose who can see a World");
- hiding single lines, or one kind of line such as members' messages;
- letting visitors speak, approve or change anything;
- members' and owners' views, which do not change;
- how and when episodes are made, what they contain, and making an episode again; an episode is never remade because of this setting;
- posting episodes to Instagram, which stays the owner's own choice for each post; and
- the failing Down check in `tapo-local.integration.test.ts`, which has nothing to do with the Channel.

## Glossary

- **World**: One `app.environment` row, with its Mates, devices and Channel.
- **Member**: A signed-in person with a membership in the World's Organization. The owner is the member whose role is `administrator`.
- **Visitor**: Anyone reading a World through the public World routes (`/api/world` and the routes under it), signed in or not.
- **Channel_Line**: One row of `app.channel_message`: a Mate's line, a member's message, or a line the system posts. Its time is its `created_at`.
- **Channel_Public_From**: The World's stored time from which Channel_Lines are public, or none, meaning the Channel is private.
- **Public_Line**: A Channel_Line whose time is at or after the World's Channel_Public_From. When Channel_Public_From is none, no line is a Public_Line.
- **Earlier_Turn**: One entry of the World view's `timeline`, which the Channel tab shows under "Earlier turns".
- **Public_Still**: A still that a Public_Line shows: one of the line's `media_ids`, or the picture of the action shown on that line.
- **Episode**: One `app.episode` row: the daily video of one local date of the World, which visitors see today only after the owner approves it.
- **Public_Episode**: An Episode that the owner approved, of a World whose Channel_Public_From is a time, whose local date is on or after the date of Channel_Public_From in the World's time zone. When Channel_Public_From is none, no Episode is a Public_Episode.

## Requirements

### Requirement 1: One Setting, Stored on the World

**User Story:** As an owner, I want my World to remember from when its Channel is public, so that visitors see what I chose every time.

#### Acceptance Criteria

1. EACH World SHALL store one Channel_Public_From: a time, or none.
2. WHEN a World is created, THE World SHALL get its creation time as its Channel_Public_From.
3. WHEN this story's migration runs, EVERY World that already exists SHALL get none as its Channel_Public_From.
4. THE migration SHALL add no row-level security policy and no grant, and SHALL weaken none.

### Requirement 2: The Owner Sets It

**User Story:** As an owner, I want to make the Channel private, public from a time I pick, or fully public, so that old test lines stay out of what visitors read.

#### Acceptance Criteria

1. THE World's Settings tab SHALL show the owner a "Public Channel" switch and, while it is on, a "Show lines from" date and time in the World's time zone.
2. WHEN the owner turns the switch on, THE date and time SHALL start at the World's creation time, and the owner MAY change it.
3. WHEN the owner saves, THE World's Channel_Public_From SHALL become the chosen time, or none when the switch is off.
4. WHEN anyone other than the owner tries to change Channel_Public_From, THE change SHALL be refused, as every other setup change is.
5. WHEN the time sent is not a valid date and time, THE change SHALL be refused with a message saying so, and the stored value SHALL stay as it was.
6. THE member's view of the World SHALL carry the World's Channel_Public_From and its creation time, so the Settings tab can show them.

### Requirement 3: What a Visitor Sees

**User Story:** As a visitor, I want to read the public part of a World's Channel, so that I can follow what its Mates get up to.

#### Acceptance Criteria

1. THE World view a Visitor reads SHALL carry only Public_Lines as its Channel lines, and SHALL say whether the Channel is public.
2. WHEN a Visitor pages back to earlier lines, THE page SHALL carry only Public_Lines, AND it SHALL report no more lines once the next earlier line is not a Public_Line, so paging never shows that older lines exist.
3. A Public_Line from a Mate SHALL carry the same public view of its action as before 26 November 2026, and no other line SHALL carry one.
4. Members' messages on Public_Lines SHALL show as before 26 November 2026: the name they were sent under, the member's portrait and the words.
5. THE Earlier_Turns a Visitor reads SHALL be only those at or after Channel_Public_From, and none when it is none.
6. THE public stills route SHALL serve a still only when it is a Public_Still, AND SHALL answer any other still as Not found, the same answer as for an unknown still.
7. WHEN the Channel is public, THE web app SHALL show a Visitor the Channel tab, read-only, as before 26 November 2026; WHEN it is private, THE web app SHALL not show it.
8. WHEN the owner changes Channel_Public_From, THE next read by a Visitor SHALL follow the new value.

### Requirement 4: Episodes Follow the Setting by Their Day

**User Story:** As an owner, I want the daily episodes visitors can watch to follow the same choice, so that making the Channel private, or starting it at a time, also covers its episodes, without remaking any video.

#### Acceptance Criteria

1. THE World view a Visitor reads SHALL list only Public_Episodes.
2. WHEN a Visitor asks for an Episode's video, and the Episode is not a Public_Episode, THE answer SHALL be the same Not found as for an unknown Episode.
3. AN Episode whose local date is the date of Channel_Public_From SHALL be a Public_Episode once the owner approves it, even though it may tell of lines before that time; the owner's approval is the check for that day.
4. WHEN Channel_Public_From changes, NO Episode SHALL be made again or changed, and the next read by a Visitor SHALL follow the new value.
5. THE Settings tab's line under the setting SHALL say that approved episodes from that day on are public too.

### Requirement 5: Members See Everything

**User Story:** As a member, I want the whole Channel whatever the owner chose for visitors, so that the setting never hides anything from the people who run the World.

#### Acceptance Criteria

1. THE member's World view, its earlier lines, its later lines, its stills and its episodes SHALL be unchanged by Channel_Public_From.

### Requirement 6: Tests Follow the New Rule

**User Story:** As a maintainer, I want the tests that the quick change broke to check the new rule, so that the suite is green and proves what visitors can see.

#### Acceptance Criteria

1. THE six tests that expect a public Channel SHALL be rewritten to check Requirement 3 with the Channel public from the creation time, and none of them SHALL be deleted.
2. NEW tests SHALL check that a Visitor sees no line, no Earlier_Turn, no action and no still before Channel_Public_From, including when paging back, no Episode before its date or unapproved, and nothing from the Channel and no Episode when it is private.
3. EVERY existing test this story changes SHALL be listed in the pull request with the requirement that replaces it, and no other existing test SHALL change.
