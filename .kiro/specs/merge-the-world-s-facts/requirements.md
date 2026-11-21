# Requirements Document

## Introduction

A World keeps a shared list of facts its cast has settled from evidence, and every Mate is given the list on every turn. Measuring Grounded memory showed the list growing into a log of every device trigger. On one turn every Mate was given 37 facts, most of them near-identical, and their wording came back as repeated phrases in the Channel.

The cause is one instruction. The model that keeps the facts is told to write each fact as a sentence "that says what it rests on, such as a reading's time". So each trigger becomes a new sentence ("At 07:40 the hallway sensor fired", "At 07:42 the hallway sensor fired"), and the rule "never add a fact that is already held" can never match. The facts became a second copy of the reading history, which is already kept in full, each reading with its time.

This story makes a fact what it was meant to be: a state that stays true until something changes it, such as "The deck light is off" or "The stool is in the hallway". When the state changes, the new fact names the one it replaces, so each fact carries its own history. A Mate is given each fact with when it became so and what it was before, as named fields. That history is the trend: how often a state has changed and since when, read from facts the cast settled, not from how often anyone talked about them.

The story is in the epic [Mates and the Channel](../../../docs/epics/mates-and-the-channel.md). It builds on "Grounded memory and continuity" (`.kiro/specs/grounded-memory-and-continuity/`), which added World facts, and follows Decision 12 of "Mates choose when to speak" (`.kiro/specs/mates-choose-when-to-speak/`): what the instructions talk about is a named field, and the ids a model may return are limited by each request's response format.

Replaces no Dead Reckoning requirements. It changes two of "Grounded memory and continuity": Requirement 6.1 (what a World_Fact is, now a State) is narrowed by Requirement 1 below, and Requirement 6.3 ("THE system SHALL give the active World_Facts to every Mate turn") is replaced by Requirement 4 below. Requirements 6.2, 6.4, 6.5 and 6.6 of that story still hold.

## Scope

This story includes:

- the instructions for keeping facts: a fact is a State, never an event, and carries no time in its words;
- a link from a fact to the one it replaces, so a State keeps its history;
- the facts each Mate is given, as fields, with their history, at most Facts_Given;
- retiring the facts written as events before this story, once, at deploy;
- checks in code, and a measure of the live World before and after.

This story excludes:

- patterns found from the reading history itself, such as "someone passes the hallway around 7:40 most mornings". Readings are kept in full with their times; finding patterns in them is its own story;
- a Mate's own beliefs about what usually happens, which Consolidation already forms from its memories;
- editing a fact by hand, or showing facts or their history in the web app;
- merging facts with a model, counting how often a fact was talked about, or retiring facts for age;
- any new setting, and any change to who may read or write facts.

## Glossary

- **World_Fact**: As defined in Grounded memory and continuity, narrowed by this story to a State, with its Sources, shared by every Mate in the World.
- **State**: Something about the World's home, its devices or the people it knows that stays true until something changes it: where a thing is, whether a device is on or off, who is away, or a routine a member said is so. A single event (a motion, a visit, one reading at one time) is not a State.
- **Replaces**: The link from a World_Fact to the earlier World_Fact whose State it changed, in the same World.
- **Fact_History**: The chain of World_Facts a World_Fact replaced, through each one's Replaces, newest first.
- **Fact_Importance**: How much a World_Fact matters to the World's home and the people it knows, from 1 to 5. It uses the same range as a Memory's importance but is weighed differently: a Memory for its character, a fact for its World (Requirement 1.4). How a Memory's importance is given does not change. It is judged for the whole World, once, by the wrap-up that adds the fact (one model call on the Director's model), and again for each fact that replaces it. It is not judged by each Mate, nor by the device or its registry entry, because what matters depends on the World.
- **Given_Fact**: What a Mate is given for one active World_Fact: `text`, `importance`, `since`, `changes`, `first` and `before` (Requirement 4.2).
- **Facts_Given**: The most World_Facts one Mate's Thought or line is given: 12.
- **History_Given**: The most earlier States given with one fact: 5.

## Requirements

### Requirement 1: A fact is a State

**User Story:** As an owner, I want the World's facts to say how things are, not what just happened, so that the Mates are not given a log of every trigger.

#### Acceptance Criteria

1. THE instructions for keeping facts SHALL say that a fact is a State, that a single event is not a fact, and that a fact's words never carry a time, because its Sources and its `since` carry the time.
2. THE instructions SHALL say to add a fact only when the Exchange settles a State that no held fact says.
3. THE instructions SHALL keep every rule they hold today: Sources from a reading a line cited or a member's line, no guess, theory, opinion or conclusion, never invent events, readings or visitors, and most Exchanges add and retire nothing.
4. THE instructions SHALL ask for a Fact_Importance for each fact added, weighed against the World's own description and scenario, which the request already carries: how much the state bears on the home and the people the World knows, on what the World is for, and how likely the cast is to need it later. A state that changes often and bears on little SHALL be described as low. THE instructions SHALL NOT name a kind of device, reading or event.
5. THE response format SHALL allow only the whole numbers 1 to 5 as a Fact_Importance.
6. THE exact instructions SHALL be the text in the design, so a change to them is a change to this spec.

### Requirement 2: A changed State replaces the fact it changed

**User Story:** As an owner, I want a fact that changed to keep what it was before, so that the history of the World's states is never lost.

#### Acceptance Criteria

1. WHEN a wrap-up finds that the Exchange changed the State of a held fact, THE system SHALL add the new fact with Replaces naming the held fact, and SHALL retire the held fact with the reason "Replaced by a newer state.", as one all-or-nothing change.
2. THE system SHALL accept a Replaces only when it names a fact the World holds, active, and when the new fact has at least one Source that passes the check of Grounded memory Requirement 6.2. Otherwise it SHALL add nothing and retire nothing for that entry, and SHALL count one Validator_Rescue.
3. A World_Fact SHALL be replaced at most once, and SHALL only replace a fact of its own World. THE database SHALL refuse anything else with an error, whatever wrote it.
4. WHEN later evidence shows a held fact was never true, or no longer holds and nothing takes its place, THE system SHALL retire it with its reason, as today (Grounded memory Requirement 6.4), without a new fact.
5. THE response format of each request SHALL allow, as Replaces and as a fact to retire, only the ids of the facts that request was given.
6. A fact's words, Sources, World, establishing time, Replaces, Fact_Importance, `changes` and `first` SHALL never change. A fact SHALL be retired at most once, and a retired fact SHALL be kept with its reason and time.
7. IF the change cannot be saved, THEN THE system SHALL leave the rest of the wrap-up unaffected and SHALL log it, as a failure to update facts is logged today.

### Requirement 3: The facts written as events are retired once

**User Story:** As an owner, I want the log-like facts my World already holds out of the Mates' way, without losing them, so that the new rules start clean.

#### Acceptance Criteria

1. WHEN the story is deployed, THE system SHALL retire every active World_Fact once, with the reason "Kept before facts were states.", and SHALL keep each with its words, Sources and times.
2. THE readings, Channel lines, summaries, memories and beliefs SHALL be untouched.
3. THE migration's Down section SHALL return exactly the facts it retired to active, and SHALL remove what it adds.

### Requirement 4: Each Mate is given the facts as fields, with their history

**User Story:** As an owner, I want each Mate to know how things stand, since when, and how they have changed, so that it can notice a trend without anyone writing one for it.

#### Acceptance Criteria

1. THE system SHALL give each Mate's Thought and each Mate's line at most Facts_Given active World_Facts, the higher Fact_Importance first, then the latest `since`, then by id, and all of them when there are no more than Facts_Given. A fact that matters more is never left out for one that matters less.
2. EACH Given_Fact SHALL have these fields, with every time in the World's own clock:
   - `text`: the fact's words;
   - `importance`: its Fact_Importance;
   - `since`: when it was established;
   - `changes`: how many facts its Fact_History holds, 0 when it replaced none;
   - `first`: when the oldest fact of its Fact_History was established, and `since` when it has none;
   - `before`: at most History_Given of its Fact_History, newest first, each with `text`, `from` (when it was established) and `until` (when it was retired).
3. THE instructions every Mate is given SHALL name these fields where they name the facts, with the exact text in the design.
4. THE facts SHALL be given in the same place, after the running World summary, and SHALL still be listed in the turn's input record, each with its kind and its `text`.
5. THE system SHALL give a Mate the same Given_Facts for the same state of the World, so a retried turn is given what the first try was.
6. THE system SHALL compute `changes`, `first` and `before` from the stored facts only, and SHALL NOT ask a model for them.
7. THE work to give a Mate its facts SHALL NOT grow with the length of any Fact_History: `changes` and `first` SHALL be stored on each fact when it is added, from the fact it replaces, and only the History_Given newest of a chain SHALL be read.

### Requirement 5: The facts keep their guarantees

**User Story:** As an owner, I want this change to leave how facts are protected exactly as it is.

#### Acceptance Criteria

1. THE system SHALL keep World facts private to their World and Organization exactly as before, and SHALL NOT weaken, replace or loosen any row-level security policy, grant or function that guards them.
2. Replaces SHALL be a reference that includes the Organization and the World, in the style of "Prove every World's data stays separate", so a fact can never point at another World's fact.
3. THE WORLD_FACTS_MAX limit of 40 active facts SHALL stay as the last guard when a fact is added.

### Requirement 6: The result is measured

**User Story:** As an owner, I want proof that the facts became states and that the Mates use their history.

#### Acceptance Criteria

1. THE story SHALL include a check in code that, over a seeded run of the same State changing back and forth many times, the World holds one active fact for it, whose `changes` counts every earlier State, and whose `before` holds at most History_Given.
2. THE story SHALL include a check in code that no Thought or line is given more than Facts_Given facts.
3. THE owner SHALL record, for a day of the live World before deploy and a day after: the live freshness measure (`npm run channel:freshness`), the facts given per turn (read through the Animates MCP's turn facts), and how many active facts have a time of day in their words.
4. THE owner SHALL run the scene evals after the change and compare them with the last run.
5. A measure that cannot be taken SHALL be reported as not taken, with the reason, and SHALL NOT be reported as passed.
