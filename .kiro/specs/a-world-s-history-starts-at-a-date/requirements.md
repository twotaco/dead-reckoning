# Requirements Document

Replaces no dead-reckoning requirements.

## Introduction

A World's history starts at a date lets a World's owner choose the day its history begins. Nothing before that day is read again, by visitors, members, the Mates or the Daily Episodes, and nothing is deleted. Moving the date back brings the old history back.

Most of a World's history is rows with a time: Channel lines, pictures and clips, Observations, Action Records, Thoughts, each Mate's memories, the established facts and the decisions. Those are filtered by their own time. A few things are one record rewritten over time, with no time of their own: each Mate's beliefs, goals and relationships, and the World's running summary. They cannot be filtered, so when the owner moves the date later they are reset once, after a snapshot. Moving the date back restores the snapshot. The Mates then rebuild them from the memories that remain.

The setting is a date in the World's time zone, not a time of day: the history starts at local midnight, so the whole first day is included. It is separate from the Channel's public-from time, which only controls what visitors see. The later of the two is what a visitor gets.

This story is in the epic [World Management](../../../docs/epics/world-management.md). It is a non-destructive way to do most of what "Prepare the cottage World for launch" would otherwise do by deleting.

## Scope

This story includes:

- one `history_starts_on` date on each World, null meaning the beginning, and the owner's setting for it on the World's Settings tab;
- filtering every read of a time-stamped record by that date, for visitors, members, the Mates, the legacy character-turn path and the Daily Episodes;
- the snapshot and reset of each Mate's beliefs, goals and relationships and of the running summary when the date moves later, and their restore when it moves back;
- keeping every memory and every Person_Record entry, and preserving them when a Mate's continuity is saved, so moving the date back brings them back;
- the Daily Episodes: no episode of a day before the date, no record from before it inside an episode, and no summary version from before it;
- the interaction with Channel_Public_From, which does not change;
- the code checks and tests, and the Demo_Set run three times before deploy.

This story excludes:

- deleting any record, picture, clip or episode;
- hiding one line, one kind of line, one device or one Mate;
- changing Channel_Public_From, who may set it, or what it means;
- changing how a World's time zone is set;
- a time of day for the start, or a different start for each reader;
- editing a Mate's beliefs, goals, relationships or memories by hand;
- the frozen investigation-checkpoint path (`packages/postgres/src/repositories.ts`), which no current work queue fills;
- posting episodes to social accounts, which follows the episode's visibility in the app and is not changed here.

## Glossary

- **World**: One `app.environment` row, with its Mates, devices, Channel and episodes.
- **Member**: A signed-in person with a membership in the World's Organization. The owner is the member whose role is `administrator`.
- **Visitor**: Anyone reading a World through the public World routes (`/api/world` and the routes under it), signed in or not.
- **History_Starts_On**: The World's stored first day, a date in the World's time zone, or none. None means the beginning of the World's records.
- **History_Start_Instant**: Local midnight at the start of History_Starts_On in the World's time zone, as an instant. Every time-stamped record at or after it is visible; every earlier one is hidden.
- **Visible**: A record whose own time is at or after History_Start_Instant, or any record when History_Starts_On is none.
- **Time_Stamped_Record**: A record with a time of its own that this story filters: a Channel_Line, a still or clip, an Observation, an Action_Record, a Thought, a character turn, a World_Fact, a World_Decision, a Memory, a Person_Record entry, a Body_Fact, a Body_Search, a summary version, or an Episode's local date.
- **Derived_Continuity**: The parts of a Mate's continuity that are one record rewritten over time: beliefs, goals and relationships.
- **Running_Summary**: The World's `app.world_summary` row.
- **Snapshot**: The copy of every Mate's Derived_Continuity and of the Running_Summary taken before a reset, tagged with the History_Starts_On that caused it.
- **Reset**: Replacing every Mate's beliefs, goals and relationships with empty lists and the Running_Summary with an empty summary, once, when History_Starts_On moves later.
- **Channel_Public_From**: The existing visitor-only setting from Choose when the Channel is public. It is unchanged.
- **Effective_Public_From**: The later of Channel_Public_From and History_Start_Instant when both are set; Channel_Public_From when History_Starts_On is none; none when Channel_Public_From is none.
- **Episode**: One `app.episode` row for one local date of the World.

## Requirements

### Requirement 1: One Date, Stored on the World

**User Story:** As an owner, I want my World to remember the day its history starts, so that everyone sees the same history every time.

#### Acceptance Criteria

1. EACH World SHALL store one History_Starts_On: a date, or none.
2. WHEN this story's migration runs, EVERY World that already exists SHALL get none, and every World created later SHALL start with none.
3. THE migration SHALL add no row-level security policy and no grant on an existing table, and SHALL weaken none.
4. History_Starts_On SHALL be separate from Channel_Public_From, and setting one SHALL NOT change the other.
5. THE stored value SHALL be a date, and History_Start_Instant SHALL be local midnight of that date in the World's time zone, so the whole first day is visible.

### Requirement 2: The Owner Sets It

**User Story:** As an owner, I want to choose the first day of my World's history, so that old test runs stop being read without my deleting them.

#### Acceptance Criteria

1. THE World's Settings tab SHALL show the owner a "History starts" date, empty when History_Starts_On is none.
2. WHEN the owner saves a date, THE World's History_Starts_On SHALL become that date; WHEN the owner clears it, History_Starts_On SHALL become none.
3. WHEN anyone other than the owner tries to change History_Starts_On, THE change SHALL be refused, as every other setup change is.
4. WHEN the value sent is not a real date in `YYYY-MM-DD` form, THE change SHALL be refused with a message saying so, and the stored value SHALL stay as it was.
5. THE member's view of the World SHALL carry History_Starts_On, so the Settings tab can show it.
6. WHEN the owner changes History_Starts_On, THE next read by a Visitor, a Member or a Mate SHALL follow the new value.
7. THE Settings tab SHALL say that nothing is deleted, that moving the date back brings the old history back, and that moving it later resets the Mates' beliefs, goals and relationships and the running summary.

### Requirement 3: Every Reader Sees Only What Came After

**User Story:** As an owner, I want the date to hold for everyone and everything that reads the World, so that nothing from before it is read again.

#### Acceptance Criteria

1. A Visitor SHALL read only Visible Channel_Lines, earlier turns, actions, stills, clips and Episodes.
2. A Member SHALL read only Visible Channel_Lines, including every page of earlier and later lines; only Visible timeline entries, device latest readings, device Cards, device clips and Action_Records; and only Visible Thoughts, memories, Person_Record entries and actions in a Mate's inner life.
3. A Mate SHALL be given only Visible Channel_Lines, Observations, World_Facts, World_Decisions, memories, Person_Record entries, Body_Facts, Body_Searches and the Running_Summary.
4. A Daily Episode SHALL contain only Visible records, and its summary at the start of the day SHALL come only from a Visible summary version, or be empty when no Visible version exists.
5. A record SHALL be filtered by its own time, not by the time of a line that cites it: a Visible line SHALL NOT make a pre-start Observation, action or still Visible.
6. A direct request for a pre-start still, clip or Episode video SHALL be answered as Not found, the same answer as for an unknown one.
7. THE legacy character-turn path used by `POST /api/observations` SHALL also read only Visible memories, and SHALL preserve hidden memories when it saves.
8. No record SHALL be deleted, hidden in storage or changed by filtering. Moving History_Starts_On back SHALL make every Time_Stamped_Record before it readable again.

### Requirement 4: Memories and People Are Kept, Not Reset

**User Story:** As an owner, I want the Mates' memories of the time before the date kept but unread, so that moving the date back restores them exactly.

#### Acceptance Criteria

1. A Mate's memories SHALL be filtered by `createdAt`, and a Person_Record's `learned` entries by their `at`, for every reader.
2. A memory or Person_Record entry with no readable time SHALL be treated as before History_Start_Instant.
3. WHEN a Mate's continuity is saved while History_Starts_On is set, THE save SHALL keep every memory and Person_Record entry from before History_Start_Instant that the writer was not given, so a filtered read never deletes them.
4. Consolidation, reflection and the legacy character-turn path SHALL all follow criterion 3.
5. Person_Records SHALL keep the person's name; only the `learned` entries are filtered.

### Requirement 5: The Reset When the Date Moves Later

**User Story:** As an owner, I want the things that cannot be filtered to start fresh when I move the date later, so that the Mates are not still shaped by what I hid.

#### Acceptance Criteria

1. WHEN History_Starts_On moves later, or is set for the first time, THE system SHALL take one Snapshot and then perform one Reset in the same transaction as the change.
2. THE Snapshot SHALL hold, for each Mate, its beliefs, goals and relationships, and the Running_Summary's summary, through-sequence and thoughts cursor, tagged with the new History_Starts_On.
3. THE Reset SHALL replace every Mate's beliefs, goals and relationships with empty lists and the Running_Summary with an empty summary, through-sequence 0 and no thoughts cursor.
4. THE Reset SHALL NOT change memories, Person_Records, profiles, devices, Channel_Lines, Observations, Action_Records, World_Facts, World_Decisions or Episodes.
5. WHEN History_Starts_On is set to the value it already has, THE system SHALL do nothing and SHALL NOT take another Snapshot or Reset.
6. WHEN History_Starts_On moves earlier or becomes none, THE system SHALL NOT Reset.
7. After a Reset, the Mates SHALL rebuild beliefs, goals and relationships from the memories that remain, through the reflection and consolidation that already exist.

### Requirement 6: Moving the Date Back Restores

**User Story:** As an owner, I want moving the date back to undo the reset, so that a date I chose by mistake costs nothing.

#### Acceptance Criteria

1. WHEN History_Starts_On moves earlier or becomes none, THE system SHALL restore the Snapshot tagged with the earliest History_Starts_On later than the new value, when one exists.
2. THE restore SHALL put back each Mate's beliefs, goals and relationships and the Running_Summary from that Snapshot, and SHALL delete every Snapshot tagged later than the new value, including the one restored.
3. A Mate that exists now but not in the Snapshot SHALL keep its current beliefs, goals and relationships. A Mate in the Snapshot that no longer exists SHALL be skipped.
4. THE restore SHALL NOT change memories or Person_Records, which were never removed.
5. WHEN no Snapshot is tagged later than the new value, THE system SHALL only change History_Starts_On.
6. WHEN History_Starts_On next moves later, THE system SHALL take a fresh Snapshot of the restored state before it resets.
7. Time_Stamped_Records SHALL need no restore: they become readable again through Requirement 3.

### Requirement 7: Daily Episodes Follow the Date

**User Story:** As an owner, I want the daily episodes to start with the rest of the World's history, so that no episode tells of the hidden time.

#### Acceptance Criteria

1. THE member's and Visitor's episode lists SHALL include only Episodes whose local date is on or after History_Starts_On, and every Episode when it is none.
2. AN Episode of a day before History_Starts_On SHALL answer its video as Not found, the same as an unknown Episode.
3. THE daily episode job SHALL skip a day before History_Starts_On without making an Episode, and a manual request to make one SHALL be refused with a message.
4. THE records loaded for an Episode's day SHALL exclude every record before History_Start_Instant, including Observations, media, Channel_Lines, Thoughts, Action_Records, World_Facts, memories, Person_Record entries, earlier lines and summary versions.
5. THE Episode's previous-episode list SHALL exclude days before History_Starts_On.
6. CHANGING History_Starts_On SHALL NOT make an Episode again or change an Episode already made.
7. THE day of History_Starts_On SHALL be included whole, because History_Start_Instant is its local midnight.

### Requirement 8: Visitors Get the Later of the Two Dates

**User Story:** As an owner, I want the history date and the public Channel date to work together, so that a visitor never sees something the history date hides.

#### Acceptance Criteria

1. WHEN Channel_Public_From is none, THE Channel SHALL stay private to Visitors, whatever History_Starts_On is.
2. WHEN Channel_Public_From is a time and History_Starts_On is none, THE Visitor SHALL read from Channel_Public_From, as today.
3. WHEN both are set, THE Visitor SHALL read from Effective_Public_From, the later of the two.
4. THE Visitor's episode list and episode video SHALL use the local date of Effective_Public_From.
5. THE `channelPublic` flag SHALL stay based on Channel_Public_From alone, so a public Channel with every line hidden still shows its tab.
6. History_Starts_On SHALL NOT change Channel_Public_From, and Channel_Public_From SHALL NOT change History_Starts_On.

### Requirement 9: The Snapshot Is Private and Only the Function Writes It

**User Story:** As an owner, I want the snapshots protected like the rest of the World, so that one World's history cannot leak into another.

#### Acceptance Criteria

1. THE Snapshot table SHALL have row-level security enabled and forced, a select policy for the World's members, and no insert, update or delete grant to the runtime role.
2. THE Snapshot table SHALL be written only by the definer function that sets History_Starts_On.
3. THE function SHALL refuse any caller who is not the World's owner in the setup operation, and any World outside the caller's scope.
4. THE Snapshot table SHALL be added to the World isolation manifest, with a seed and a reader, so the isolation suite proves its scope.
5. THE function SHALL be revoked from PUBLIC and granted only to the runtime role.

### Requirement 10: The Web App

**User Story:** As an owner, I want to set the date where I set the rest of the World's details, so that I need no new screen.

#### Acceptance Criteria

1. THE Settings tab's Details form SHALL carry a "History starts" date input beside the Public Channel setting.
2. THE form SHALL send the date only when the owner changed it, so saving the name or the Public Channel time does not move it.
3. THE line under the input SHALL say that nothing is deleted, that moving the date back brings the old history back, and that moving it later resets the Mates' beliefs, goals and relationships and the running summary.
4. THE input SHALL show and take a date, not a time, and SHALL be empty when History_Starts_On is none.

### Requirement 11: Tests and Checks

**User Story:** As a maintainer, I want the suite to prove the date holds for every reader and that nothing is lost, so that the story can be trusted on the live World.

#### Acceptance Criteria

1. NEW database tests SHALL cover the migration's defaults, setting the date forward with its Snapshot and Reset, setting the same date with no second Reset, moving it back with the restore, moving it forward again, the owner-only rule, and the Snapshot table's isolation.
2. NEW tests SHALL cover each reader in Requirement 3: the public service, the member service, the Mate inputs, the legacy character-turn path, and the Daily Episodes.
3. NEW tests SHALL show that a save made from a filtered continuity keeps the hidden memories and Person_Record entries, and that moving the date back makes them readable again.
4. NEW tests SHALL show that an Episode of a day before the date is not listed, not readable and not made, and that a day on or after it holds no earlier record.
5. EVERY existing test this story changes SHALL be listed in the pull request with the requirement that replaces it, and no other existing test SHALL change. If a test of behaviour that should still hold fails, the builder SHALL stop and ask.
6. `npm run build`, `npm run lint` and `npm test` SHALL pass, with `POSTGRES_TEST_DATABASE_URL` forwarded on the command line from `~/dead-reckoning-test.env`, and the report SHALL give the number of tests that ran, passed and were skipped, and that the database tests ran.

### Requirement 12: The Demo_Set Before Deploy

**User Story:** As an owner, I want the change to what the Mates are given checked against the demo scenes before it goes live, so that hiding history does not dull them.

#### Acceptance Criteria

1. THE owner SHALL run the Demo_Set scene evals three times and confirm all pass before the story is deployed.
2. THE run SHALL be recorded in this story's tasks, with the command, the result and the cost.
3. THE story SHALL NOT be marked done in the epic until that run and the live checks in the last task group are recorded.
