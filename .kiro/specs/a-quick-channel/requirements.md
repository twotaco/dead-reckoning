# Requirements Document

## Introduction

When a member speaks in the Channel, their line said "Sending…" for about 30 seconds, and a Mate's reply could take a minute or more to appear. Measured on the live World on 24 November 2026, most of that time was not the Mates thinking:

- **Two database reads took seconds each.** Every device's latest action took 5.4 s on average (up to 38 s), and the actions proposed on recent lines took 3.2 s (up to 26 s). Both run whenever a member posts, the page loads, or a Mate takes a turn. For each action, the read went through every reading the World had ever received (about 1,900), and the row-level access check runs on each one.
- **The connection pool ran dry.** With those reads holding connections for seconds, the worker failed to get a database connection 32 times in 3 days. Each time, the Mates' turn was tried again 30 seconds later.
- **Saying a line aloud took 13 s at the median** (31 s at the 90th percentile). Making the audio itself took 0.1 s; the rest was database waits. Until it finished, the next Mate could not start.
- **One worker did every job, one at a time, oldest first.** A member's line waited behind any wrap-up, consolidation, Heartbeat or social post queued before it.
- **The page checked for replies only at 6, 15, 30 and 60 seconds** after a member spoke, and each check loaded the whole World. A reply ready at 16 s appeared at 30 s.
- **Posting returned the whole World**, so "Sending…" lasted as long as the slow reads above.

The Mates' two model calls per line (every Mate thinks at once, then one speaks) take about 10 seconds. That stays: this story changes nothing the Mates are given, how they decide, or what they say. It removes the waiting around those calls.

The story is in the epic [Mates and the Channel](../../../docs/epics/mates-and-the-channel.md).

## Scope

This story includes:

- timing logs for each job and each step of a Mate's turn, and for slow web requests;
- fixing the slow action reads, and trying a job again quickly when it failed only for want of a database connection;
- separate worker lanes for conversation work and background work;
- answering a member's line with the new lines instead of the whole World;
- showing the Mates' replies as they arrive.

This story excludes:

- any change to the Mates' instructions, the model, its thinking level, the pictures they are given, or the order of thinking and speaking;
- any change to row-level security policies or to who may read what;
- pushing lines to the page (server-sent events or WebSockets); the page asks for new lines instead;
- the boards' own movement-settings read (577 ms on average), which is not on the Channel's path.

## Glossary

- **Conversation_Work**: the jobs a conversation waits on: `perceive`, `speak`, `action_outcome`, `observation`, `body_change`, and the two kinds left from before Mates chose to speak (`mate_turn`, `director_turn`).
- **Background_Work**: every other job: `wrap_up`, `consolidate`, `heartbeat`, `social_post`, `social_post_check`, `social_refresh`, `diary`, `investigation_step`.
- **New_Lines**: the Channel lines after a given position, oldest first, at most 60, with whether more remain.

## Requirements

### Requirement 1: Where the time goes is in the logs

**User Story:** As the owner, I want the logs to show where a reply's time went, so that the next slowdown is found from the logs and not by guessing.

#### Acceptance Criteria

1. WHEN the worker finishes a `perceive` job, THE worker SHALL log how long the job waited after it was ready, and how long it ran.
2. WHEN any other job waited or ran for 3 seconds or more, THE worker SHALL log the same line for it.
3. WHEN a `perceive` job ends, however it ends, THE worker SHALL log how long each step took: loading the scene, thinking (with how many Mates thought), recording the Thoughts, speaking, and posting.
4. WHEN a web request takes 1 second or more, THE API SHALL log its method, route pattern, status and time. A claim that waits for work on purpose is not logged.
5. THE logs SHALL hold no words from the Channel, no ids from a request's path, and no token.

### Requirement 2: The Channel's reads do not hold the database

**User Story:** As a member, I want my line and the Mates' turns never to wait for a free database connection.

#### Acceptance Criteria

1. THE reads of each device's latest action, and of the actions proposed on lines, SHALL look up the readings an action cites by their ids, and SHALL build the full summary only for the actions they return.
2. THE reads SHALL return exactly what they returned before.
3. WHEN a job fails only because no database connection came free in time, or a connection dropped, THE worker SHALL try it again after 2 seconds instead of the usual backoff.
4. THE web service's connection pool SHALL hold 8 connections unless `DATABASE_POOL_MAX` says otherwise.

### Requirement 3: A conversation never waits behind background work

**User Story:** As a member, I want the Mates to take their turns at once, even while the World is busy wrapping up or posting.

#### Acceptance Criteria

1. THE web service SHALL run two workers: one that takes only Conversation_Work and looks for it every half second, and one that takes only Background_Work and runs the queue's upkeep.
2. WHEN a worker takes jobs from both lanes, THE queue SHALL give it Conversation_Work before Background_Work. Within a lane, the oldest ready job goes first, as before.
3. THE queue SHALL refuse an unknown lane.
4. Each job SHALL still be claimed once, run as its World's character agent, and retried as before.

### Requirement 4: Sending shows at once

**User Story:** As a member, I want my line to show as sent as soon as it is stored.

#### Acceptance Criteria

1. WHEN a member posts a line with `after` (the newest line their page has, 0 for none), THE API SHALL answer with the New_Lines after it, their own line among them, without building the whole World.
2. WHEN `after` is not a whole number, THE API SHALL refuse the line and post nothing.
3. WHEN a post has no `after`, THE API SHALL answer with the whole World, as a page loaded before this change expects.
4. Posting SHALL otherwise work as before: the name rule, pictures, a repeated line not posted twice, and the Mates perceiving it.

### Requirement 5: The Mates' replies show as they come

**User Story:** As a member, I want each Mate's reply to appear within moments of being posted.

#### Acceptance Criteria

1. THE API SHALL give any member of a World its New_Lines after a position, with the same entries and proposals as earlier lines.
2. WHILE the Mates are replying to a member's line, THE page SHALL ask for New_Lines every 2 seconds and add each new line to the Channel once, in order. A newer copy of a line replaces the older one.
3. WHEN 45 seconds pass with no new line, or 5 minutes after the member's last line, THE page SHALL stop asking, stop showing that the Mates are thinking, and load the whole World once more.
4. WHEN the member sends another line, THE page SHALL follow that one instead.
5. A failed ask SHALL count as one that found nothing, and the page keeps asking.
