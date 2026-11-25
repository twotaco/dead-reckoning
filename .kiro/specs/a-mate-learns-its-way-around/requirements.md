# Requirements Document

## Introduction

A Mate learns its way around gives a World a map of its places, built by its Mates from what they see, and lets a Mate whose Body moves go back to a place it has found before.

Today a Mate whose Body moves starts every outing from nothing. Asked to go to the kitchen, it leaves Home, looks, moves, looks again, and may find it. Asked again an hour later, it searches the same way, because nothing it found was kept: the cloud keeps the loop and its actions but never the route, and the board keeps only the current outing's steps, to get home. A camera's Mate is a little further on: it names Saved_Views, and A Mate learns its own Body calls that building its own map. But a view is one device's angle with a name. Nothing says that the "Kitchen" view of one camera and the kitchen a moving Mate found are the same place, or that the hallway leads to it.

So this story adds the World's **Places**: rooms, hallways and other parts of the space that every Mate of the World shares, each one standing on evidence. A camera's views can show a Place. A moving Mate that recognizes a Place in its own picture keeps the **Route** that got it there from Home, and next time it drives that Route and checks with a picture that it arrived. A Route that stops working is learned again. The first time may take several tries; after that it goes straight there.

Nothing here gives a Mate a new kind of movement or more freedom to move. Every move is still an Ordered_Bounded_Sequence under today's limits, approvals, guards and return home. What changes is what a Mate knows before it moves.

**Replaced requirements:**

| Story | Requirement | Now |
|---|---|---|
| Mates choose to move | Design, "The loop row and the action columns above are the only new persistent data … The cloud only knows the loop and its actions, never the route." | Animates also keeps a Route to a Place, built from the measured steps it already stores with each action (Requirement 5). The board stores nothing new. |

This story builds on, and does not redefine:

- **Bounded movement from Mates** (`.kiro/specs/bounded-movement-from-mates/`). It owns the Ordered_Bounded_Sequence, its step limits, its guards and the Sequence_Execution_Result with its measured steps.
- **Mates choose to move** (`.kiro/specs/mates-choose-to-move/`). It owns the Movement_Loop, Look_Again, Move_Grounds, the Move_Budget, Home and the undock. A Route is replayed through them unchanged.
- **Safe return home** (`.kiro/specs/safe-return-home/`). It owns what the board stores and how the Body gets home. Every outing in this story still ends at Home, and the board's storage rules are unchanged.
- **Steer gateway cameras** (`.kiro/specs/steer-gateway-cameras/`). It owns Saved_Views and Positions. A view showing a Place is wording only, as a view's name is (its Requirement 2.3).
- **A Mate learns its own Body** (`.kiro/specs/a-mate-learns-its-own-body/`). It owns Risk, Body_Knowledge, a Mate naming its own views (its Requirement 5) and Search (its Requirement 8). Driving stays Risk `high` and is never used in a Search.
- **Classify outcomes from post-action evidence** (`.kiro/specs/classify-outcomes-from-post-action-evidence/`). It owns an action's outcome. Recognizing a Place is never an outcome.
- **Grounded memory and continuity** and **Merge the World's facts** (`.kiro/specs/grounded-memory-and-continuity/`, `.kiro/specs/merge-the-world-s-facts/`). They own memories, beliefs and World_Facts, including where a thing is. A Place is the space itself, not where a thing is.

## Glossary

- **Place**: a named part of a World's space, such as a room, a hallway or a corner of a deck, shared by every Mate of the World and standing on Place_Evidence.
- **Place_Evidence**: what shows that a Place is what its name says: an Observation from the citing Mate's own Body, a picture another Mate showed in the Channel, or a member's words in the Channel. An inference is never Place_Evidence.
- **Arrival**: a moving Mate's reading that the picture of a Look_Again shows a Place, citing that picture. It is the Mate's reading, not an action outcome.
- **Route**: for one Body and one Place, the sequences that took that Body from Home to an Arrival at that Place, as its board measured them, with how often driving it since has ended in an Arrival there and how often it has not.
- **From_Home**: a Route's straight-line distance and direction from Home, worked out from its measured steps. It is always called an estimate, because measured wheel distances drift.
- **Connection**: two Places that lead into each other, standing on Place_Evidence.
- **Go_To**: a person's ask, or a Mate's own choice, to take a moving Body to a named Place.

## Requirements

### Requirement 1: The World's Places

**User Story:** As a maker, I want my World to know its rooms and spaces as places that all its Mates share, so that what one Mate finds helps the others.

#### Acceptance Criteria

1. A Mate SHALL be able to name a new Place in a turn, giving its name (1 to 40 characters) and an optional description (up to 200 characters), citing at least one item of Place_Evidence (Requirement 2). A Mate SHALL name at most one new Place per turn.
2. A Place's name SHALL be unique within its World, ignoring case. A Mate that names a Place whose name is taken SHALL be refused and told so privately, with the existing Place's description, so it can add its evidence to that Place (Requirement 2.3) or choose a name that tells the two apart.
3. A World SHALL hold at most 30 Places. When it is full, a Mate's new Place SHALL be refused and the Mate told privately.
4. A Place SHALL belong to one World under row-level security, and SHALL never appear in a registry entry.
5. A Place's name and description SHALL never be taken from a device's private setup, such as its placement or address. They come only from what a Mate or a member said.
6. A Mate SHALL NOT be able to rename, merge or remove a Place. Only a member who may change the World's setup can (Requirement 9).

### Requirement 2: A Place Stands on Evidence

**User Story:** As a maker, I want every place my Mates know to show why they think it is there, so that a wrong guess can be seen and corrected.

#### Acceptance Criteria

1. Each item of Place_Evidence SHALL be one of: an Observation from the citing Mate's own Body that it was given; a picture another Mate showed in the Channel; or a member's message in the Channel. Each item SHALL be kept with the Mate or member who cited it and its time.
2. A Place SHALL keep at most 6 items of Place_Evidence, newest first. A seventh SHALL replace the oldest, except that the item the Place was named with SHALL be kept.
3. A Mate SHALL be able to add Place_Evidence to an existing Place in a turn, citing it as in 2.1.
4. Every Body of a World SHALL be treated as being in one shared space, so each Place belongs to all of them. A Saved_View or a Route of any Body in the World SHALL be able to show or reach any of its Places.

### Requirement 3: A Camera's Views Show Places

**User Story:** As a maker, I want a camera's saved views to say which place they show, so that a Mate looking for the kitchen knows which camera already sees it.

#### Acceptance Criteria

1. A Mate SHALL be able to say that one of its own Body's Saved_Views shows a Place, citing an Observation taken at that view. A member who may save that view SHALL be able to say so too.
2. A Saved_View SHALL show at most one Place. A Place MAY be shown by several Saved_Views of several devices.
3. Which Place a Saved_View shows SHALL be wording only: it SHALL NOT change a Look's command, its stored view, or its outcome (Steer gateway cameras Requirements 2.3 and 4.7).
4. Removing a Saved_View SHALL remove only its tie to the Place, never the Place.

### Requirement 4: Arriving Is Read from a Picture

**User Story:** As a maker, I want a moving Mate to say where it is only from what its camera shows, so that a route it drove is never mistaken for proof that it got there.

#### Acceptance Criteria

1. WHEN a moving Mate is given a Look_Again (Mates choose to move Requirement 4.3), THE Mate SHALL be able to give an Arrival: the Place its picture shows, citing that picture.
2. An Arrival SHALL NOT be an action outcome, SHALL NOT change how the sequence was settled, and SHALL NOT be given because a Route was driven. Only a Look_Again's picture can show an Arrival.
3. A Mate SHALL be able to name a new Place with its Arrival in one turn, citing the same picture (Requirement 1.1).
4. A member SHALL be able to mark an Arrival wrong. A wrong Arrival SHALL no longer count, and any Route or Connection that stands on it SHALL be removed (Requirements 5 and 7).

### Requirement 5: A Moving Body Keeps Its Route to a Place

**User Story:** As a maker, I want my moving Mate to keep the way it found to a place, so that the next time I ask, it doesn't have to search everywhere again.

#### Acceptance Criteria

1. WHEN a Mate gives an Arrival in a Movement_Loop that started at Home, THE Dead_Reckoning_System SHALL keep a Route for that Body to that Place: each sequence of the loop up to that Look_Again, in order, as its Sequence_Execution_Result measured it (Bounded movement from Mates Requirement 3.13). A step a guard stopped SHALL be kept as measured, as `partial`.
2. A Route SHALL be kept in Animates only, from what each action already records. The board SHALL store nothing new (Safe return home Requirement 2).
3. A Body SHALL keep at most one Route per Place. A newer Route SHALL replace the kept one only when the kept one has been marked to learn again (5.6) or the newer one's measured distance is shorter.
4. A Route SHALL keep its From_Home, worked out from its measured steps, and SHALL always present it as an estimate.
5. A Route SHALL count each Go_To that drove it: one that ended in an Arrival at its Place, and one that did not.
6. A Route whose last two Go_Tos did not end in an Arrival at its Place SHALL be marked to learn again, and its Mate told privately. A Route marked to learn again SHALL still be given, as marked.
7. A Route SHALL belong to its Body and World under row-level security, and SHALL never appear in a registry entry.

### Requirement 6: Going to a Place

**User Story:** As a maker, I want to say "go to the kitchen" and have my moving Mate go straight there when it knows the way, and look for it when it does not.

#### Acceptance Criteria

1. WHEN a moving Mate has a Go_To for a Place its Body has a Route to, THE Mate SHALL be given that Route as something it may cite as Move_Grounds (Mates choose to move Requirement 2.1), and SHALL be able to propose the Route's sequences in order, one per sequence of its Movement_Loop.
2. Every sequence of a Go_To SHALL be an Ordered_Bounded_Sequence under today's rules: approval (A Mate learns its own Body Requirement 2.3), the Move_Budget (Mates choose to move Requirement 5.1), the step limits and guards (Bounded movement from Mates Requirements 2 and 4), and return home (Safe return home). A Route SHALL NOT be driven in any other way.
3. A Mate SHALL be able to change or leave a Route at any Look_Again, as in any Movement_Loop, when its picture shows the way differs.
4. WHEN a Go_To has no Route, or its Route is marked to learn again, THE Mate SHALL look for the Place in an ordinary Movement_Loop, given the World's Places, their descriptions and Connections, and which of its World's Saved_Views show the Place. No new kind of movement is added for this.
5. A Go_To SHALL end with the outing's ordinary return home.

### Requirement 7: Places That Connect

**User Story:** As a maker, I want my Mates to learn which places lead into which, so that a moving Mate can plan a way through a place it already knows.

#### Acceptance Criteria

1. WHEN one Movement_Loop has an Arrival at one Place and then, with only that loop's sequences between them, an Arrival at another, THE Dead_Reckoning_System SHALL keep a Connection between the two, standing on both Arrivals' pictures.
2. A Mate SHALL be able to give a Connection citing a member's message in the Channel that says the two Places connect.
3. A Connection SHALL be given to Mates as Place_Evidence that the two Places connect, and never as a Route.

### Requirement 8: What a Mate Is Given

**User Story:** As a maker, I want each Mate to be given the places it needs in a turn, so that it plans from what it knows without being buried in it.

#### Acceptance Criteria

1. Each Mate turn SHALL be given its World's Places: each name and description, which of the Mate's own Saved_Views show it, and its Connections, at most 20 Places, those with the newest Place_Evidence first.
2. A moving Mate's turn SHALL also be given its Body's Routes: the Place, the number of sequences, the measured distance, its From_Home estimate, its counts of Arrivals and misses, and whether it is marked to learn again; and, in a Movement_Loop, its latest Arrival in that loop.
3. Places and Routes SHALL outrank a memory or belief about where a space is (Grounded memory and continuity). A World_Fact about where a thing is SHALL stay a World_Fact.
4. No Place, Route or instruction of this story SHALL name a particular Mate, World or device (A Mate learns its own Body Requirement 7.4).

### Requirement 9: The Owner Sees and Corrects

**User Story:** As a maker, I want to see the map my Mates built and fix what is wrong, without having to draw it myself.

#### Acceptance Criteria

1. THE World's page SHALL list its Places, each with its Place_Evidence (pictures shown), the Saved_Views that show it, its Connections, and each Body's Route with its counts.
2. A member who may change the World's setup SHALL be able to rename a Place, merge two Places into one, remove a Place, remove a Connection, remove a Route, and mark an Arrival wrong (Requirement 4.4). Each change SHALL tell the affected Mates privately.
3. Nothing in this story SHALL need the owner to set up a Place, a Route or a Connection first. The Mates build the map; the owner corrects it.

### Requirement 10: Going Straight There Is Measured

**User Story:** As a maker, I want to know whether the map helps, so that "the next time it goes straight there" is shown, not assumed.

#### Acceptance Criteria

1. Each Go_To SHALL record the Place, whether a Route was given and which one, the number of sequences the outing used, and whether it ended in an Arrival at the Place.
2. The live check SHALL ask a moving Mate to go to the same Place at least twice, the first time with no Route, and SHALL report, for each Go_To, the sequences used and whether it arrived.
3. The story SHALL count as working when the Go_Tos that had a Route arrived in fewer sequences, on average, than the first ones, and arrived at least as often.

## Not in this story

- A floor plan or grid of coordinates. Measured wheel distances drift too far for one, so this story keeps places, the ways between them and the measured routes from Home.
- Storing positions, poses or routes on the board.
- Driving from one Place to another without starting at Home, or staying at a Place after an outing ends.
- Any new movement, freedom to move, approval rule or limit.
- A Mate using another Mate's Body or camera to find its way.
- Where a thing is ("the stool is in the hallway"). That stays a World_Fact.
- A World whose Bodies are in more than one space, such as two buildings, or Worlds connected to each other. For now a World is one space; knowing which space a Body is in is a later story.
