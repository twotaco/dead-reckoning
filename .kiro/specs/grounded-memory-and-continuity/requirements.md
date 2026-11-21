# Requirements Document

## Introduction

Grounded Memory and Continuity changes what a Mate remembers, how those memories grow into beliefs, and what it is given when it speaks, so that a conversation can build on what the cast already knows instead of restating it.

Today a Mate reflects after each exchange and may keep one memory, written in its own voice. It keeps its last 30 and is shown its last 12 on every turn. Nothing merges them, nothing says where they came from, and nothing marks a question as settled. A live World read through the Animates MCP on 16 November 2026 showed the result: a Mate's twelve memories each restated the same complaint, that line returned in almost every message it spoke, hours of the same visits never became a belief, and no thread reached a conclusion (see the story's entry in the [Mates and the Channel](../../../docs/epics/mates-and-the-channel.md) epic).

This story makes four changes:

- memories record what happened, where it came from, and what the Mate made of it, apart from the Mate's voice;
- each turn is given the memories that matter for what is happening now;
- a regular step merges repeated episodes into beliefs and retires memories that say the same thing; and
- the cast has a shared record of established facts and remembers the members it has really met.

Each change is measured before and after.

It builds on the Channel, Director, running World summary, and Mate reflection in the frozen Dead Reckoning spec (Requirements 3.12, 4.15, and 8), on the Turn Input Records from [Read and Watch a Running World](../read-and-watch-a-running-world/), and on [Scene Evals](../scene-evals/). It implements the frozen spec's Requirement 8.3 for memory. Opening, advancing, and closing cases belong to the Complete Channel decisions and investigation openings story. When that story closes a case, it uses the Memory Decision defined here.

## Relationship to Replaced Dead Reckoning Requirements

| Replaced requirement | In spec | Replaced by |
|---|---|---|
| Requirement 4 criterion 9 (a Memory_Decision without numeric scoring) | [Dead Reckoning](../dead-reckoning/requirements.md) | Requirement 1 criterion 4 of this story |

The frozen spec decided memories without numeric scoring. Recall by importance needs a number. The same considerations still decide it: novelty, relevance to the Mate's beliefs, goals, and relationships, emotional or narrative significance, and likely future usefulness. The Dead Reckoning spec records this row in its own Replaced requirements table. Everything else there still holds. In particular, this story keeps its rules that a Memory cites what grounds it (4.10), that the fact, interpretation, and speculation labels are preserved (4.11, 8.10), that every Memory_Decision is persisted with its reason (4.6–4.8, 4.15), and that a Mate learns what another Body senses only through the Channel (Requirement 3).

## Glossary

- **Mate**: A character in a World, with a profile, an inner life, and at most one Body.
- **Exchange**: The run of Channel messages that a wrap-up folds into the running World summary.
- **Memory**: As in the Dead Reckoning spec: a persisted recollection with labeled, cited content. This story divides its content into an Account and a Take.
- **Account**: The part of a Memory that says what happened, in plain words, with its Sources.
- **Take**: The part of a Memory that says what the Mate made of what happened.
- **Source**: Where a Memory, Belief, or World_Fact came from, with the stored records that support it. The kinds are:
  - **sensed**: the Mate's own Body reported it, in an Observation;
  - **told_by_mate**: another Mate said or showed it, in a Channel message;
  - **told_by_member**: a member said it, in a Channel message;
  - **concluded**: the Mate inferred it, citing the records it reasoned from.
- **Importance**: A whole number from 1 to 5, set when a Memory is kept, for how much the Memory should shape the Mate later.
- **Memory_Decision**: As in the Dead Reckoning spec: the persisted outcome of one Mate's reflection on an Exchange, or of a closed Investigation, with the character-specific reason. It keeps a new Memory, updates a held one, or keeps nothing.
- **Belief**: As in the Dead Reckoning spec, with the same dispositions (suspected, supported, disputed, rejected, unresolved). This story adds its Sources and the Memories it was formed from.
- **Consolidation**: The regular step that merges repeated Memories into Beliefs, retires Memories that say the same thing, and revises Beliefs that later evidence contradicts.
- **Recall_Set**: The Memories, Beliefs, and Person_Records a Mate is given on one turn.
- **Recall_Budget**: The most Memories a Recall_Set may hold. It is 12, the same number shown today.
- **Person_Record**: What a Mate has learned about one member it has really met.
- **World_Fact**: A fact the cast has established in the Channel from evidence about its home, devices, or routines, with its Sources. It is shared by every Mate in the World. It is learned, unlike the established facts a maker writes into a Character_Profile.

## Requirements

### Requirement 1: Keep What Happened Apart From the Voice

**User Story:** As an owner, I want a Mate's memories to record what happened and what it learned, so that its next lines build on them instead of repeating how it sounded.

#### Acceptance Criteria

1. WHEN a Mate keeps a Memory, THE system SHALL store its Account and its Take as separate fields.
2. THE Account SHALL describe events, readings, and words from the Exchange without the Mate's catchphrases, feelings, or repeated complaints.
3. THE Take SHALL hold at most two sentences.
4. WHEN a Mate keeps a Memory, THE system SHALL store its Importance and the time of the events it describes. The Importance SHALL weigh novelty, relevance to the Mate's current beliefs, goals, and relationships, emotional or narrative significance, and likely future usefulness.
5. WHEN a Mate reflects on an Exchange in which nothing new happened for it, THE Memory_Decision SHALL keep no Memory.
6. WHEN a Mate reflects on an Exchange, THE system SHALL persist its Memory_Decision with the character-specific reason, including when it keeps no Memory.
7. IF a new Memory says the same thing as a Memory the Mate already holds, THEN THE Memory_Decision SHALL update the held Memory's time span and Importance instead of keeping a second one.
8. THE system SHALL label the Account `fact` only where every Source is sensed, `character_interpretation` where it rests on what another character or a member said, and `speculation` where it was concluded; it SHALL label the Take `character_interpretation`.

### Requirement 2: Record Where Each Memory Came From

**User Story:** As an owner, I want to know where everything a Mate remembers came from, so that a guess never becomes something that happened.

#### Acceptance Criteria

1. WHEN a Mate keeps a Memory, Belief, or World_Fact, THE system SHALL store at least one Source for it.
2. THE system SHALL accept a sensed Source only when it cites an Observation from the Mate's own Body that was in the Exchange.
3. THE system SHALL accept a told_by_mate or told_by_member Source only when it cites a Channel message in the Exchange from that speaker.
4. IF a Source cites a record that was not in the Exchange or does not match its kind, THEN THE system SHALL drop that record. IF no valid record is left, THE system SHALL store a concluded Source citing the Exchange's records.
5. THE system SHALL never turn a concluded Source into a sensed, told_by_mate, or told_by_member Source.
6. WHEN a Mate is given a Memory or Belief on a turn, THE system SHALL show its Source kinds, so the Mate can tell what it saw from what it was told or concluded.

### Requirement 3: Recall by What Matters Now

**User Story:** As an owner, I want a Mate given the memories that fit the moment, so that an important memory is not lost just because it is old.

#### Acceptance Criteria

1. WHEN a Mate takes a turn, THE system SHALL choose its Recall_Set from all the Memories it holds, using relevance to the turn's events and messages, Importance, and recency together.
2. THE Recall_Set SHALL hold at most Recall_Budget Memories.
3. THE system SHALL put every active Belief and every Person_Record for a member present in the turn's messages in the Recall_Set, up to a size limit given in the design.
4. THE system SHALL choose the same Recall_Set for the same Memories and the same turn.
5. THE system SHALL keep a Memory until Consolidation retires it, not drop it when a newer one arrives.
6. WHEN the system records a Turn Input Record, THE Turn Input Record SHALL list each Memory, Belief, Person_Record, and World_Fact given, with its kind.

### Requirement 4: Consolidate Episodes Into Beliefs

**User Story:** As an owner, I want many similar moments to become one understanding, so that a Mate learns what usually happens and moves on to what is new.

#### Acceptance Criteria

1. THE system SHALL run Consolidation for a Mate when its unconsolidated Memories reach a threshold, and at least once a day while it has any.
2. WHEN Consolidation finds several Memories that describe the same pattern, THE system SHALL form or strengthen one Belief that cites them, and SHALL lower their Importance or retire them.
3. WHEN Consolidation finds Memories that say the same thing, THE system SHALL keep one and retire the rest.
4. WHEN later evidence contradicts a Belief, THE system SHALL revise or retire the Belief with the reason and the evidence, and SHALL keep a Memory, in the Mate's Take, that it had been wrong.
5. THE system SHALL keep a retired Memory or Belief with its retirement time and reason, and SHALL not show it to the Mate on any turn.
6. THE system SHALL change a Mate's personality traits only from what its Memories and Beliefs support, and never during Consolidation alone.

### Requirement 5: Remember the Members a Mate Has Met

**User Story:** As an owner, I want my Mates to know me from what really happened, so that my ordinary visits are not a mystery to them.

#### Acceptance Criteria

1. WHEN a member speaks in the Channel, THE system SHALL add what the Mates who took part learned about that member to their Person_Records, with told_by_member Sources.
2. WHEN a member tells the Channel that something a device saw was them, THE system SHALL let the Mates connect that member to the event, with a told_by_member Source.
3. THE system SHALL never connect a person seen by a device to a member without a told_by_member Source.
4. THE system SHALL never create a Person_Record for a visit or a member that no stored record supports.

### Requirement 6: Share What the World Has Established

**User Story:** As an owner, I want the cast to share what they have settled, so that no Mate argues an established fact again from scratch.

#### Acceptance Criteria

1. WHEN a wrap-up finds that the Exchange established a fact about the home, its devices, or its routines, with sensed or told_by_member Sources, THE system SHALL add it as a World_Fact.
   - [Merge the World's facts](../merge-the-world-s-facts/requirements.md) Requirement 1 narrows a World_Fact to a State: something that stays true until something changes it, never a single event.
2. THE system SHALL accept a sensed Source for a World_Fact only when a Channel message in the Exchange cited that Observation, so a World_Fact never gives a Mate a reading that did not reach the Channel.
3. THE system SHALL give the active World_Facts to every Mate turn, after the running World summary.
   - Replaced by [Merge the World's facts](../merge-the-world-s-facts/requirements.md) Requirement 4: each Mate is given at most 12 facts, as fields with their history.
4. WHEN later evidence contradicts a World_Fact, THE system SHALL retire it with its reason, and SHALL keep it out of every later turn.
5. THE system SHALL let Mates disagree about what a World_Fact means, and SHALL not let an inference become a World_Fact.
6. THE running World summary SHALL continue as it is, and World_Facts SHALL add to it rather than replace it.

### Requirement 7: Measure Before and After

**User Story:** As a maker, I want the change measured on the same scenes before and after, so that we know whether the dialogue got better and not just different.

#### Acceptance Criteria

1. THE Scene_Eval SHALL report, per Mate, a freshness score: the share of its messages in a Run that do not repeat a phrase of five or more words from its earlier messages in the same Run.
2. THE Scene_Eval SHALL include a Scene_Fixture whose later Steps can only be answered well by recalling an earlier Step, and the Judge SHALL score continuity on it.
3. THE Judge_Rubric SHALL add: continuity (earlier events brought up correctly), growth (beliefs change with evidence), relationships (consistent towards other Mates and members), and progress (a thread reaches a conclusion or a next step).
4. THE maker SHALL record the same measures before the first change in this story and after the last: live freshness where a live World is connected, and a Scene_Eval run of the same Scene_Fixture on the same models.
5. WHERE a live World is connected through the Animates MCP, THE maker SHALL compare a day of Channel messages and turn facts from before and after, using the same freshness measure.

### Requirement 8: Work for Any World

**User Story:** As a maker, I want memory to work the same for every World, Mate, and device, so that nothing depends on one character.

#### Acceptance Criteria

1. THE system SHALL apply the same rules to every Mate, with nothing written for a named Mate, World, or device.
2. WHEN this story is deployed, THE system SHALL keep each Mate's existing Memories, marked with Importance 2 and a concluded Source, until Consolidation merges or retires them.
3. THE system SHALL keep a Mate's memory changes in a single write with a version check, as reflection does today, so two wrap-ups cannot overwrite each other.
