# Requirements Document

## Introduction

A Mate learns its way around lets a World remember its space with the memory it already has. Places become a kind of World fact, and the way to a place becomes a kind of Body_Fact for a moving Mate. Each kind is counted, kept tidy and given to the Mates in its own lane, so it never pushes out the World's other facts or a Mate's other Body_Facts.

Today a World knows its space only in pieces. A camera's Mate names Saved_Views, but a view is one device's angle with a name. A World_Fact can say where a small thing is. A moving Mate starts every outing from nothing: asked to go to the kitchen, it leaves Home, looks, moves, looks again and may find it. Asked again an hour later, it searches the same way, because nothing it found was kept.

So:

- **Places** are World_Facts of their own kind: a place's name, what is in it, how it connects to other places, and which Saved_View shows it. The wrap-up that already keeps the World's facts keeps them, from the pictures and words the Mates were given.
- **Routes** are Body_Facts of their own kind. When a moving Mate's look shows it has reached a place, the system writes the route from Home to there from the moves the Body measured on that outing. The Mate names the place; the numbers come from the Body.
- **Camera views** are named after the place they show, where they show one, so a place's name means the same thing to every Mate.

Nothing here gives a Mate a new kind of movement or more freedom to move. Every move is still an Ordered_Bounded_Sequence under today's limits, approvals, guards and return home. What changes is what a Mate knows before it moves. There is no drawn map and no new screen.

Replaces no Dead Reckoning requirements.

**Replaced requirements:**

| Story | Requirement | Now |
|---|---|---|
| Merge the World's facts | 4.1, at most Facts_Given World_Facts given to each Thought and line | Place_Facts are not counted in Facts_Given. They are given in their own block, at most Places_Given (Requirement 3). |
| A Mate learns its own Body | 3.3, at most 8 active Body_Facts per capability, a ninth retiring the oldest | Route_Facts are not counted in those 8 and follow their own rules (Requirement 4). |
| A Mate learns its own Body | 3.4, up to 24 active Body_Facts given in every turn | Route_Facts are not counted in those 24. They are given to the moving Mate in their own block (Requirement 5). |
| Mates choose to move | Move_Grounds: the Observations and Channel_Messages a move cites | A move MAY also cite one of the Mate's Route_Facts (Requirement 5.2). |
| Mates choose to move | Design: "The cloud only knows the loop and its actions, never the route." | The cloud keeps a Route_Fact, written from the measured results it already holds. The board stores nothing new. |

This story builds on, and does not redefine:

- **Merge the World's facts** and **Grounded memory and continuity**. They own World_Facts: a fact is a State, a changed State replaces the fact it changed, its Fact_Importance, its history and its evidence rules. A Place_Fact is a World_Fact and keeps every one of those rules unless a requirement below says otherwise.
- **A Mate learns its own Body**. It owns Body_Facts, Body_Knowledge, Saved_Views and a Mate naming its own views. A Route_Fact is a Body_Fact and keeps every rule not changed above.
- **Bounded movement from Mates**, **Mates choose to move** and **Safe return home**. They own every move, the Movement_Loop and its Look_Again, Move_Grounds, the Move_Budget, Home and what the board stores.
- **Classify outcomes from post-action evidence**. It owns an action's outcome. An Arrival is not an outcome.

## Glossary

- **Place_Fact**: A World_Fact of kind `place`: a State about one named part of the World's space, such as "The kitchen is through the doorway left of the sofa; the Kitchen view shows it." It may say what is in the place, its rough size, how it connects to other places and which Saved_Views show it.
- **Place**: A named part of the World's space that a Place_Fact describes. Its name is unique in the World, regardless of case.
- **Home_Fact**: Any World_Fact that is not a Place_Fact. Today's World_Facts are all Home_Facts.
- **Places_Added**: The most Place_Facts one wrap-up adds or replaces. Set in the design, apart from the limit on Home_Facts.
- **Places_Max**: The most active Place_Facts a World holds. Set in the design.
- **Places_Given**: The most Place_Facts one Mate's Thought or line is given. Set in the design.
- **Arrival**: A moving Mate saying, in a Look_Again during an outing that started at Home, that the picture shows it has reached a named Place, citing that picture.
- **Route_Fact**: A Body_Fact of kind `route` about a moving Mate's drive capability: the measured moves from Home to a Place, written by the system at an Arrival.
- **Go_To**: A person's ask, or a Mate's own choice, to take a moving Body to a Place.

## Requirements

### Requirement 1: Places Are Their Own Kind of World Fact

**User Story:** As a maker, I want what my Mates learn about the rooms of my home kept as facts every Mate shares, so that one Mate's discovery helps the others.

#### Acceptance Criteria

1. THE wrap-up that keeps the World's facts SHALL be able to add, replace and retire Place_Facts, by the rules of Merge the World's facts. Its instructions SHALL describe a Place_Fact in words that name no kind of World, room or device.
2. A Place_Fact SHALL rest only on what the Mates were given: a picture, a member's words in the Channel, an Arrival, or a Saved_View's name. It SHALL cite them as a World_Fact does, and SHALL NOT come from a device's private setup, such as its placement or address.
3. A Place_Fact SHALL name exactly one Place. A Place_Fact whose Place is already named by an active Place_Fact SHALL replace that fact, so a Place has one active Place_Fact with its history.
4. A size or distance in a Place_Fact that no Route_Fact measured SHALL be worded as an estimate.
5. THE wrap-up SHALL add or replace at most Places_Added Place_Facts each time it runs. This limit SHALL be separate from the limit on Home_Facts: neither kind SHALL count against the other's.
6. A member's words about the space SHALL outrank a picture's reading when the two disagree, as for any World_Fact.

### Requirement 2: Places Are Kept Tidy in Their Own Lane

**User Story:** As a maker, I want the list of places kept short and tidy, so that it never crowds out my World's other facts.

#### Acceptance Criteria

1. A World SHALL hold at most Places_Max active Place_Facts.
2. WHEN the wrap-up would go over Places_Max, IT SHALL first merge Place_Facts that name the same space under two names, then retire the Place_Facts of lowest Fact_Importance, before it adds another.
3. Curating Place_Facts SHALL NEVER retire or replace a Home_Fact, and curating Home_Facts SHALL NEVER retire or replace a Place_Fact.
4. THE instructions SHALL ask the wrap-up to keep two names for one space as one Place, and to name it by the name the Mates and members already use, such as a Saved_View's name.

### Requirement 3: Every Mate Is Given the Places

**User Story:** As a maker, I want every Mate to know the layout of my home, so that what they say and plan fits the real space.

#### Acceptance Criteria

1. Each Mate's Thought and line SHALL be given the World's active Place_Facts in their own block, after the World_Facts, as Given_Facts with the same fields, at most Places_Given, the higher Fact_Importance first, then the latest `since`, then by id.
2. Place_Facts SHALL NOT be counted in Facts_Given, and the Home_Facts a Mate is given SHALL be the same as they would be with no Place_Facts held.
3. THE instructions every Mate is given SHALL say that the places are what the World has settled about its space, that an estimate is an estimate, and that its own Body as given now outranks them.

### Requirement 4: A Moving Mate Keeps Its Routes

**User Story:** As a maker, I want my moving Mate to remember how it got somewhere, so that the next time it is asked it goes straight there.

#### Acceptance Criteria

1. A moving Mate given a Look_Again during an outing that started at Home SHALL be able to make an Arrival: name the Place its picture shows, citing that picture. Only a picture SHALL say where the Body is; a distance driven SHALL NOT.
2. AT an Arrival, THE system SHALL write a Route_Fact for that Mate and Place from the outing's measured Sequence_Execution_Results, in order from Home to the Look_Again that showed the Place, in short words and numbers in the Body's declared units. The Mate SHALL NOT write a Route_Fact's moves itself.
3. A Route_Fact SHALL cite the Look_Again picture and the Action_Records of the moves it holds, and SHALL keep the Body_Fact rules of A Mate learns its own Body, except those Requirement 4.4 and 5.1 replace.
4. A Mate SHALL hold at most one active Route_Fact per Place, and at most Places_Max in all. A new Arrival at a Place SHALL replace its Route_Fact when the new route drove a shorter total distance, or when the kept route was followed in a Go_To that did not arrive. Otherwise the kept one SHALL stay.
5. Route_Facts SHALL NOT be counted in the 8 active Body_Facts per capability, and recording one SHALL NEVER retire another kind of Body_Fact.
6. AN Arrival naming a Place that no Place_Fact names SHALL be given to the wrap-up as evidence for a new Place_Fact (Requirement 1.2).
7. THE board SHALL store nothing new.

### Requirement 5: A Moving Mate Uses Its Routes

**User Story:** As a maker, I want my moving Mate to plan from what it already knows, while still checking with its eyes.

#### Acceptance Criteria

1. Each Thought and line of a moving Mate SHALL be given its active Route_Facts in their own block, beside its Body_Knowledge and not counted in its 24. Other Mates SHALL NOT be given them.
2. A moving Mate with a Go_To SHALL be able to cite the Route_Fact to that Place as Move_Grounds and plan its sequences from it.
3. Every sequence of a Go_To SHALL be an Ordered_Bounded_Sequence under today's rules: approval, the Move_Budget, the step limits and guards, and return home. A route SHALL NOT be driven in any other way. The Mate SHALL be able to change course at any Look_Again when its picture shows the way differs.
4. WHEN the Mate has no Route_Fact to the Place, IT SHALL look for it in an ordinary Movement_Loop, using the Place_Facts.
5. Only a picture SHALL say a Go_To arrived.

### Requirement 6: Camera Views Are Named After Places

**User Story:** As a maker, I want a camera's views and the places my moving Mate reaches to share one name, so that every Mate means the same room.

#### Acceptance Criteria

1. THE instructions for a Mate saving a Saved_View (A Mate learns its own Body, Requirement 5) SHALL ask it to use the name of the Place the view shows, as the Place_Facts name it, when the view shows one.
2. THE Saved_View rules SHALL NOT change.

### Requirement 7: The Owner Corrects Without a New Screen

**User Story:** As a maker, I want to fix a wrong place or route without drawing or configuring anything.

#### Acceptance Criteria

1. THE device page SHALL list a moving Mate's Route_Facts with its other Body_Facts, marked as routes, with the Place, the moves, when it was learned and the picture it cites, and the owner SHALL be able to remove one, as any Body_Fact.
2. A member SHALL correct a Place by saying so in the Channel; the wrap-up SHALL treat it as a member's words (Requirement 1.6).
3. Nothing SHALL need the owner to set anything up first. The Mates learn the space; the owner corrects it.

### Requirement 8: It Is Shown to Help

**User Story:** As a maker, I want to know that remembering the way helps, so that "the next time it goes straight there" is shown, not assumed.

#### Acceptance Criteria

1. Each Go_To SHALL record the Place asked for, whether the Mate held a Route_Fact to it, the number of sequences used, and whether it arrived.
2. THE story SHALL include scene evals, run through the real Channel with seeded pictures and movement results:
   - pictures of rooms and a member's words become Place_Facts, with no Home_Fact retired to make room;
   - an outing ends in an Arrival and a Route_Fact whose moves match the seeded measurements;
   - a second Go_To to the same Place cites the Route_Fact and uses fewer sequences than the first;
   - over a seeded run with more places than Places_Max, the World holds at most Places_Max Place_Facts and the same Home_Facts it would hold with none.
3. THE story SHALL pass the Demo_Set three times before it is deployed, since it changes what every Mate is given.
4. THE live check SHALL ask a moving Mate to go to the same Place at least twice, and report each Go_To and the Place_Facts and Route_Facts after each.
5. No instruction of this story SHALL name a particular Mate, World or device.

## Not in this story

- A drawn map, a map page, or any new screen beyond listing routes on the device page.
- A store of its own for the map, a Map_Keeper, Trips, or guessed, seen and measured levels.
- The board reporting where along a move it bumped, or any change to the board.
- A survey or wall-following action, or any outing or look made only to learn the space.
- A camera saying where a moving Body is in its picture. That is A camera shows a moving Body where it is, after judging.
- Correcting wheel drift, or storing positions, poses or routes on the board.
- Any new movement, freedom to move, approval rule or limit.
- A Mate using another Mate's Body or camera.
- A World whose Bodies are in more than one space. For now a World is one space.
