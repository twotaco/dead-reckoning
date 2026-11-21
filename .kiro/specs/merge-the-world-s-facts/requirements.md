# Requirements Document

## Introduction

A World keeps a shared list of facts its cast has settled from evidence, such as "The deck light is off" or "The owner usually walks past the shelf at 7:40". Every Mate is given the list on every turn. Measuring Grounded memory showed the list growing into a log of every device trigger. On one turn every Mate was given 37 facts, most of them near-identical, and their wording came back as repeated phrases in the Channel.

This story keeps the list short and true. A fact the cast settles again is counted instead of added again. Facts that say the same thing about the same place, device or routine are merged into one that keeps the latest wording and how often it was seen. A fact nothing has borne out for a long time is retired. Each Mate is given only the few facts that matter most. It is the same idea as Consolidation of a Mate's memories, applied to the World.

The story is in the epic [Mates and the Channel](../../../docs/epics/mates-and-the-channel.md). It builds on "Grounded memory and continuity" (`.kiro/specs/grounded-memory-and-continuity/`), which added World facts.

Replaces no Dead Reckoning requirements. It changes one behaviour of "Grounded memory and continuity", Requirement 6.3 ("THE system SHALL give the active World_Facts to every Mate turn, after the running World summary"). Requirement 8.3 below replaces it: the Mate is given the Facts_Given, not every active fact. Requirements 6.1, 6.2, 6.4, 6.5 and 6.6 of that story still hold.

## Scope

This story includes:

- a count and a last-seen time on each World fact;
- counting a fact again when a wrap-up finds the Exchange bore it out, in place of adding a copy;
- a Merge_Job that merges facts saying the same thing and retires Stale_Facts, started when a wrap-up adds a fact to a World that holds many, and when a Heartbeat finds a Stale_Fact;
- the facts each Mate is given: at most Facts_Given, the best first, each with how often it was seen;
- a check in code and a measure of the live World, before and after.

This story excludes:

- editing a fact's words by hand, or showing facts in the web app;
- changing how a fact is first added, its Sources, or when it is retired for being contradicted (Grounded memory Requirement 6);
- merging Mates' memories (Consolidation already does that) or the running World summary;
- any new setting, and any change to who may read or write facts;
- a model scene eval run for this story's own sake: the existing scene evals are the check, and the owner runs them.

## Glossary

- **World_Fact**: As defined in Grounded memory and continuity: a fact the cast established from evidence about its home, devices or routines, with its Sources, shared by every Mate in the World.
- **Seen_Count**: How many times the cast has settled a World_Fact: 1 when it is added, and one more each time an Exchange bears it out or a merge folds a copy into it.
- **Last_Seen**: The time a World_Fact was last added, borne out again, or merged into.
- **Borne_Out**: An Exchange bore a held World_Fact out when a line or reading in it, cited as a Source the same way a new fact's Sources are, settles the same thing again.
- **Same_Fact**: Two active World_Facts that say the same thing about the same place, device or routine, even in different words. A fact that differs in place, device, time of day or value is not the same.
- **Merge_Job**: One run of the worker for one World that retires Stale_Facts and merges Same_Facts.
- **Merge_Threshold**: The number of active World_Facts, 10, at which a wrap-up starts a Merge_Job.
- **Stale_Fact**: An active World_Fact whose Last_Seen is more than 30 days before now.
- **Facts_Given**: The most World_Facts one Mate turn is given: 12.
- **Fact_Rank**: The order in which Facts_Given are chosen: higher Seen_Count first, then later Last_Seen, then later establishing time.

## Requirements

### Requirement 1: A fact settled again is counted, not added again

**User Story:** As an owner, I want a routine the cast sees again to strengthen one fact, so that the list does not grow with every visit.

#### Acceptance Criteria

1. WHEN a wrap-up finds that the Exchange bore out a World_Fact the World holds, THE system SHALL raise its Seen_Count by one and set its Last_Seen to the time of the wrap-up, and SHALL NOT add a second fact.
2. THE system SHALL accept a Borne_Out claim only when it names a fact the World holds and at least one Source that passes the same check as a new fact's Sources (Grounded memory Requirement 6.2). A claim with no Source left is dropped.
3. THE system SHALL raise a fact's Seen_Count by at most one for one wrap-up, however many claims name it.
4. THE system SHALL still add a fact the Exchange settled that no held fact says, as before.
5. THE instructions for establishing facts SHALL tell the model to name a held fact as borne out instead of adding a fact that says the same thing, and SHALL keep the rule that it never invents a reading or a visitor.
6. IF a Borne_Out claim cannot be saved, THEN THE system SHALL leave the rest of the wrap-up unaffected and SHALL log it, as a failure to update facts is logged today.

### Requirement 2: Facts that say the same thing are merged

**User Story:** As an owner, I want near-identical facts to become one, so that the Mates stop repeating the same sentence.

#### Acceptance Criteria

1. WHEN a wrap-up adds a World_Fact and leaves the World holding at least the Merge_Threshold active World_Facts, THE system SHALL start one Merge_Job for it, and SHALL start no second while one is waiting. A wrap-up that adds no fact SHALL NOT start one, so a World whose facts are all different is not asked again and again.
2. WHEN a World's Heartbeat runs and the World holds a Stale_Fact, THE system SHALL start one Merge_Job for it, with the same rule against a second.
3. THE Merge_Job SHALL show the model each active fact (its id, words, Seen_Count and Last_Seen) and ask for groups of ids that are Same_Facts. THE instructions SHALL say that a difference in place, device, time of day or value makes two facts different, and that when in doubt the facts stay apart.
4. THE system SHALL accept a group only when it has at least two ids, every id is an active fact the World holds, and no id is in another group. It SHALL drop anything else and log it.
5. FOR each accepted group, THE system SHALL keep the fact with the latest Last_Seen (the later establishing time on a tie) with its words unchanged, SHALL give it the group's total Seen_Count, and SHALL add the other facts' Sources to it, keeping at most 20, newest first.
6. THE system SHALL retire each other fact in the group with the reason "Merged into a newer fact that says the same.", and a retired fact SHALL be kept and SHALL never again be given to a Mate.
7. THE merge of a group SHALL be one all-or-nothing change: either the kept fact is updated and the others are retired, or nothing changes.
8. IF the model is unavailable or returns nothing usable, THEN THE system SHALL change no fact on its account and SHALL log it. A failed Merge_Job SHALL NOT stop a wrap-up, a Mate's turn or the next Merge_Job.

### Requirement 3: A fact nothing has borne out is retired

**User Story:** As an owner, I want a fact that stopped being true or mattered to leave the list, so that Mates are not told old news.

#### Acceptance Criteria

1. WHEN a Merge_Job runs, THE system SHALL first retire each Stale_Fact with the reason "Nothing has borne it out for 30 days.", without asking a model. THE system SHALL ask the model to merge only when the World still holds at least the Merge_Threshold active facts after that.
2. THE system SHALL NOT retire a fact for being old alone: a fact whose Last_Seen is within 30 days stays however long ago it was established.
3. A fact retired as a Stale_Fact SHALL be kept with its reason and time, and SHALL never again be given to a Mate.
4. IF the same routine is settled again after its fact was retired, THEN THE system SHALL add it as a new fact, as for any fact the World does not hold.

### Requirement 4: The facts keep their guarantees

**User Story:** As an owner, I want merging to change nothing about how facts are protected, so that a fact never gives a Mate something the Channel did not hold.

#### Acceptance Criteria

1. A fact's words, id, World and establishing time SHALL never change. Its Sources SHALL only grow. Its Seen_Count SHALL only rise. Its Last_Seen SHALL only move forward. A fact SHALL be retired at most once, and a retired fact SHALL NOT change at all.
2. THE database SHALL refuse any other change to a World fact with an error, whatever wrote it.
3. WHERE a merge adds Sources to the kept fact, EACH SHALL be a Source the other fact already held, so no merge creates a Source that no check approved.
4. THE system SHALL keep World facts private to their World and organization exactly as before, and SHALL NOT weaken, replace or loosen any row-level security policy, grant or function that guards them.
5. A Merge_Job SHALL read and change only the facts of the World it was started for.
6. THE WORLD_FACTS_MAX limit of 40 active facts SHALL stay as the last guard when a fact is added.

### Requirement 5: Existing facts are brought along

**User Story:** As an owner, I want the facts my World already holds to work with the new rules, so that nothing has to be redone by hand.

#### Acceptance Criteria

1. WHEN the story is deployed, EACH existing World fact SHALL have a Seen_Count of 1 and a Last_Seen equal to when it was established.
2. THE first Merge_Job on a World that already holds near-identical facts SHALL merge them under Requirement 2, with no other action by the owner.
3. THE migration SHALL have a Down section that removes what it adds and restores the former protection exactly.

### Requirement 6: Each Mate is given the few that matter

**User Story:** As an owner, I want a Mate's turn to carry only the facts that matter, so that its lines stop echoing a log.

#### Acceptance Criteria

1. THE system SHALL give each Mate turn at most Facts_Given active World_Facts, chosen in Fact_Rank order.
2. THE system SHALL tell the Mate, with each fact, how often it was seen, in plain words, such as "(seen 9 times, last at 14:02)", with the time in the World's own clock. A fact seen once SHALL be given with no count.
3. THE facts SHALL be given in the same place, after the running World summary, and SHALL still be listed, each with its kind, in the turn's input record.
4. THE system SHALL give a Mate the same facts for the same state of the World, so that a retried turn is given what the first try was.
5. WHERE the World holds no more than Facts_Given active facts, THE system SHALL give all of them.

### Requirement 7: The result is measured

**User Story:** As an owner, I want proof that fewer, better facts changed what the Mates say, so that I can trust the change.

#### Acceptance Criteria

1. THE story SHALL include a check in code that, over a seeded run of the same trigger many times, the World holds one fact for it with a Seen_Count above one, not many.
2. THE story SHALL include a check in code that no turn is given more than Facts_Given facts.
3. THE owner SHALL record the live freshness measure (`npm run channel:freshness`) and the number of facts given per turn (read through the Animates MCP's turn facts) before the story is deployed and after a day live, so the change can be read.
4. THE owner SHALL run the scene evals after the change and compare them with the last run, as the epic says.
5. A measure that cannot be taken SHALL be reported as not taken, with the reason, and SHALL NOT be reported as passed.
