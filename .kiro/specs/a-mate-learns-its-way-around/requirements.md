# Requirements Document

## Introduction

A Mate learns its way around gives a World a map of its space that its Mates build together and read in their own words. It starts as a rough sketch from what the cameras see, and becomes more certain as Mates look again and a Body that moves drives through it and measures it.

Today a World knows its space only in pieces. A camera's Mate names Saved_Views, but a view is one device's angle with a name. A moving Mate starts every outing from nothing: asked to go to the kitchen, it leaves Home, looks, moves, looks again and may find it. Asked again an hour later, it searches the same way, because nothing it found was kept. Nothing says how big the living room is, which doorway leads to the kitchen, or that the "Kitchen" view of one camera and the kitchen a moving Mate found are the same room.

So a World keeps a **World_Map**: its rooms, hallways and other spaces, how big each one is, what is in it, where its openings lead, which cameras see it, where Home is, and the Ways a moving Body has driven between them. It is written in short words and numbers, for a Mate to read and reason about. Every part of it says how it is known:

- **guessed**: from one picture or one estimate. A camera's picture of a room gives a rough size and its doorways.
- **seen**: several pictures or a person agree.
- **measured**: a Body drove it. "From Home, ahead 2.1 m, turn left, ahead 1.4 m reaches the kitchen doorway" was measured by the wheels, and a bump found the chair the cameras could not see.

Mates add what they notice as Map_Notes, each citing what showed it. A Map_Keeper folds the notes and the moving Body's trips into the map, the way the wrap-up keeps the World's facts. The owner sees the map drawn as it is revealed: unknown space dark, guessed space dim, seen space brighter and measured space lit, with each trip's trail.

Nothing here gives a Mate a new kind of movement or more freedom to move. The map grows from what Mates already look at and the trips they already make. Every move is still an Ordered_Bounded_Sequence under today's limits, approvals, guards and return home. What changes is what a Mate knows before it moves.

**Replaced requirements:**

| Story | Requirement | Now |
|---|---|---|
| Mates choose to move | Design: "The loop row and the action columns above are the only new persistent data … The cloud only knows the loop and its actions, never the route." | Animates also keeps each outing as a Trip and folds it into the World_Map (Requirement 3). The board stores nothing new. |
| Bounded movement from Mates | Requirement 3.13, what a Sequence_Execution_Result contains | It also reports what the Body's bumpers, light bumper and cliff sensors found along each step (Requirement 3.1). |

This story builds on, and does not redefine:

- **Bounded movement from Mates**, **Mates choose to move** and **Safe return home** (`.kiro/specs/…`). They own every move, the Movement_Loop and its Look_Again, Move_Grounds, the Move_Budget, Home, and what the board stores.
- **Steer gateway cameras** and **A Mate learns its own Body**. They own Saved_Views, a Mate naming its own views, Search and Risk. Driving stays Risk `high` and is never used in a Search.
- **Classify outcomes from post-action evidence**. It owns an action's outcome. Nothing on the map is an outcome.
- **Grounded memory and continuity** and **Merge the World's facts**. They own memories, beliefs and World_Facts, and the wrap-up the Map_Keeper is modelled on. Where a small thing is ("the stool is in the hallway") stays a World_Fact. The map holds the space and what shapes it: walls, openings and large furniture.

## Glossary

- **World_Map**: The World's shared map of its space, made of Places and Ways. Every item in it carries a How_Known and the evidence it stands on.
- **Place**: A named part of the World's space, such as a room, a hallway or a corner of a deck. It has an estimated size, what is in it, its openings and where they lead, and the Saved_Views that show it.
- **Way**: How a moving Body got from Home, or from one Place, to a Place or an opening: the moves it drove as its wheels measured them, and what it found along them.
- **How_Known**: `guessed`, `seen` or `measured`, as in the Introduction.
- **Map_Note**: What a Mate noticed about the space, in its own words, citing a picture it was given or a member's words.
- **Trip**: One outing of a moving Body from Home, as its board measured it: each move, what its sensors found along it, the pictures of its looks, and the Places its Mate recognized in them.
- **Map_Keeper**: The step that folds new Map_Notes and Trips into the World_Map.
- **Go_To**: A person's ask, or a Mate's own choice, to take a moving Body to a Place.

## Requirements

### Requirement 1: The World_Map

**User Story:** As a maker, I want my World to keep one map of its space that every Mate shares and can read, so that what one Mate learns about the space helps the others.

#### Acceptance Criteria

1. THE World_Map SHALL hold the World's Places and Ways, shared by every Mate of the World. Each Place SHALL have a name, unique in the World, and MAY have an estimated size, a short description of what is in it, its openings and where each leads, and the Saved_Views that show it.
2. Every size, opening, Way and item in the World_Map SHALL carry its How_Known and the evidence it stands on. A size or distance that is not `measured` SHALL be given as an estimate.
3. THE World_Map SHALL be written in words and numbers that a Mate reads in its turn, and SHALL fit within a fixed size (set in the design) when given to a Mate.
4. Nothing in the World_Map SHALL come from a device's private setup, such as its placement or address. It comes only from what Mates sensed and noted, what their Bodies measured, and what members said.
5. THE World_Map SHALL belong to one World under row-level security, and SHALL never appear in a registry entry.
6. Every Body of a World SHALL be treated as being in one shared space.

### Requirement 2: Mates Note What They See

**User Story:** As a maker, I want my Mates to sketch the space from what their cameras show, so that the World has a rough map before anything has driven anywhere.

#### Acceptance Criteria

1. A Mate given a picture of the space, whether its own camera's still, a Look_Again, or a picture shown in the Channel, SHALL be able to add a Map_Note in its turn or Thought, citing that picture. Examples: a room's rough size, its doorways and what they seem to lead to, its large furniture, or that a view shows a Place.
2. A Mate SHALL be able to add a Map_Note citing a member's words in the Channel about the space.
3. A Map_Note SHALL be the Mate's reading of what it was given, never an outcome. It SHALL be given to the Map_Keeper with its citation.
4. Noting the map SHALL NOT start a Look, a move or a Search. Mates note what they already see.

### Requirement 3: Moving Bodies Measure

**User Story:** As a maker, I want my moving Mate's trips to measure the space and find what the cameras could not see, so that the rough sketch becomes a map I can trust.

#### Acceptance Criteria

1. THE board SHALL report, with each step's measurement, where along the step its bumpers, light bumper or cliff sensors found something and on which side. Reporting SHALL change no guard, stop, limit or return. The board SHALL store nothing new. Every step's measurement SHALL be kept within the result's size limit before any of these reports is.
2. WHEN an outing that started at Home ends, THE system SHALL keep it as a Trip: its moves as measured, what was found along each, its looks' pictures, and the Places its Mate recognized in them, in order.
3. A Mate given a Look_Again SHALL be able to say which Place its picture shows, citing that picture. Only a picture SHALL say where the Body is. A distance driven SHALL NOT.
4. Each Trip SHALL be given to the Map_Keeper.

### Requirement 4: The Map_Keeper

**User Story:** As a maker, I want the map kept tidy and honest as notes and trips come in, so that it gets more certain over time without anyone drawing it.

#### Acceptance Criteria

1. THE Map_Keeper SHALL fold new Map_Notes and Trips into the World_Map, adding, refining or correcting Places and Ways. Each change SHALL cite the notes or Trips it rests on.
2. An item SHALL become `seen` only when two or more pictures, or a member, agree. It SHALL become `measured` only from a Trip. A measurement SHALL outrank an estimate from a picture.
3. WHEN evidence disagrees, THE Map_Keeper SHALL keep the item marked unsure with both readings, rather than choose one silently. A later measurement settles it.
4. A Way SHALL be kept from a Trip whose Mate recognized a Place in a look's picture, together with the measured moves that got it there. A shorter measured Way to the same Place SHALL replace a longer one. A Way that two Go_Tos in a row failed to follow SHALL be marked unsure.
5. THE Map_Keeper SHALL NOT invent a Place, size, opening or Way that no cited evidence shows.
6. THE Map_Keeper SHALL run only when there are new notes or Trips, and at most once in a set interval (set in the design). Its calls SHALL be counted in the World's spend like the wrap-up's.

### Requirement 5: Mates Use the Map

**User Story:** As a maker, I want my Mates to plan from the map, so that the next time I say "go to the kitchen" my moving Mate goes straight there.

#### Acceptance Criteria

1. Each Mate turn and Thought SHALL be given the World_Map (Requirement 1.3). It SHALL outrank a memory or belief about where a space is.
2. A moving Mate with a Go_To SHALL be able to cite the World_Map's Way or layout as Move_Grounds (Mates choose to move Requirement 2.1), and plan its sequences from it.
3. Every sequence of a Go_To SHALL be an Ordered_Bounded_Sequence under today's rules: approval, the Move_Budget, the step limits and guards, and return home. A Way SHALL NOT be driven in any other way. The Mate SHALL be able to change course at any Look_Again when its picture shows the way differs.
4. WHEN the World_Map has no Way to the Place, THE Mate SHALL look for it in an ordinary Movement_Loop, using what the map holds: rough layout, openings, which cameras see the Place.
5. Only a picture SHALL say a Go_To arrived.
6. No instruction of this story SHALL name a particular Mate, World or device.

### Requirement 6: The Owner Watches the Map Revealed and Corrects It

**User Story:** As a maker, I want to watch the map light up as my Mates explore, and fix what they got wrong, without having to draw it myself.

#### Acceptance Criteria

1. THE World's page SHALL draw the World_Map:
   - each Place as a shape of its estimated size, placed by its openings and Ways;
   - shaded by its How_Known, with unknown space dark, `guessed` dim, `seen` brighter and `measured` lit;
   - Home;
   - each Trip's trail, newest first.
2. THE World's page SHALL list each Place and Way with its How_Known and evidence (pictures shown).
3. A member who may change the World's setup SHALL be able to rename, merge or remove a Place, correct or remove an item or a Way, and clear the World_Map. A member's correction SHALL count as `seen` evidence and outrank a Mate's note. Each correction SHALL be told to the Mates privately.
4. Nothing SHALL need the owner to set up the map first. The Mates build it; the owner corrects it.

### Requirement 7: The Map Is Shown to Help

**User Story:** As a maker, I want to know whether the map helps, so that "the next time it goes straight there" is shown, not assumed.

#### Acceptance Criteria

1. Each Go_To SHALL record the Place asked for, whether the World_Map held a Way to it, the number of sequences used, and whether it arrived.
2. The live check SHALL:
   - start from an empty World_Map;
   - report the map after the cameras alone have sketched it;
   - ask a moving Mate to go to the same Place at least twice;
   - report each Go_To and the map after each.
3. The story SHALL count as working when:
   - the cameras' sketch holds the rooms they can see;
   - the Go_Tos that had a Way arrived in fewer sequences, on average, than the first, and arrived at least as often.

## Not in this story

- A precise grid or measured floor plan of every centimetre. The map is as exact as its evidence, and says so.
- A survey or wall-following action, or any outing or Look made only to map (owner, 25 November 2026).
- Correcting wheel drift by matching what is sensed against what the map already holds.
- Storing positions, poses or the map on the board.
- Any new movement, freedom to move, approval rule or limit.
- A Mate using another Mate's Body or camera.
- Where a small thing is. That stays a World_Fact.
- A World whose Bodies are in more than one space, such as two buildings, or Worlds connected to each other. For now a World is one space.
