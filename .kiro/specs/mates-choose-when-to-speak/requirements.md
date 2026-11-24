# Requirements Document

## Introduction

"Mates Choose When to Speak" changes what makes a Mate talk. Today a reading wakes the Mate whose Body sensed it, the Mate takes a turn, and the turn usually speaks. After each Channel message, the Director picks who speaks next. Every reading becomes a conversation, and similar readings make similar conversations. On a live World on 16 November 2026, 710 of 1,550 messages were Mates answering one another.

In this story a reading, a Channel line, and the result of a Mate's own action are each a Perception. A Mate has a short private thought about each Perception, and says how much it wants to share that thought now. It speaks only when that want passes a threshold; when it speaks unprompted, the want is first scaled by its own talkativeness. Most Perceptions end in a kept thought and no line. Nothing chooses speakers for the Mates: the platform delivers Perceptions, orders Mates who want to speak at the same moment, and keeps the honesty rules.

The design, the research behind it, and a first simulated day are in `docs/research/how-mates-live-in-a-world.md` and `docs/research/characters-in-a-shared-world.md`. The simulated day ran the same code on two Worlds:

- A calm home World said 6 lines all day and mentioned none of 11 readings.
- A story World said 21 lines and built its own small arc.

The configuration alone made that difference. The same run showed two faults this story must fix:

- Mates invented sensor details when only a one-line honesty rule held them.
- A member's "what did I miss?" went unanswered by the one Mate who had seen what was missed.

This story builds on and does not redefine:

- **Grounded memory and continuity**: Memories, Sources, recall, Consolidation, Person_Records, World_Facts. A Perception is kept in memory by those rules.
- **Bounded movement from Mates**, **Safe Return Home**, **Mates choose to move**, and the frozen spec's Requirement 6: actions, approval, and bounds, unchanged.
- **Scene evals**, which measure this story.

It leaves to the next story in this epic, **A Mate's day**: day plans, quiet moments, reflection that updates goals and tomorrow's plan, and the replacement of the Director's Heartbeat. Until that story ships, the Heartbeat runs as it does now and wakes a Mate through this story's Perceptions.

## Glossary

- **Perception**: Something a Mate perceives. There are three kinds:
  - a reading from its own Body;
  - a Channel_Message posted by anyone, including members;
  - the result of its own action.
  Shared instruments and External_Sources post to the Channel as today, so every Mate perceives their cards.
- **Thought**: A Mate's short private reaction to one Perception, in its own voice. It records the Mate's Urge, the reason for it, and the ids it rests on. A Thought is kept whether or not the Mate speaks.
- **Urge**: How much a Mate can add by speaking now, judged only from what it holds. The Mate gives it with its Thought as an Urge_Step, and the platform turns the step into a number from 0 to 1.
- **Urge_Step**: One of four steps a Mate picks for its Urge: nothing; small; new (something it holds that the Channel hasn't heard); and new and matters now. Each step has one fixed number, a platform value.
- **Talkativeness**: A per-Mate setting that scales its Urge when the Mate speaks unprompted, not when the Perception is addressed to that Mate (a member's Channel_Message, a Director's request to it, or a line that names it). A new Mate starts at the middle value, and a member who may edit the World's setup can change it.
- **Speak_Threshold**: The scaled Urge (the Urge itself, for a Perception addressed to the Mate) at or above which a Mate speaks. One platform value.
- **Moment**: One Perception and everything the Mates say in answer to it, before the World receives anything new from outside: a reading, a member's line, or an action result.
- **Moment_Cap**: The most Mate lines one Moment may hold.
- **Spend_Alarm**: An owner-set daily model-use limit for a World, in tokens. Passing it warns the owner and stops nothing.
- **Channel_Message**, **Observation**, **Visual_Evidence**, **Memory**, **Source**, **Person_Record**, **World_Fact**, **Validator_Rescue**: As defined in the frozen Dead Reckoning spec and Grounded memory and continuity.

## Requirements

### Requirement 1: Perceptions, Not Turns

**User Story:** As a follower of a World, I want a Mate to notice things without talking about every one of them, so that the Channel sounds like characters living together and not a sensor log.

Replaces dead-reckoning requirement 3.11: "THE Dead_Reckoning_System SHALL wake a Mate when a Trigger on its Body fires, when it is named in the Channel, or when the Director gives it a turn or a request, and a woken Mate MAY speak or stay silent."

#### Acceptance Criteria

1. WHEN an Installed_Device produces an Observation, THE Dead_Reckoning_System SHALL deliver it as a Perception only to the Mate whose Body it is.
2. WHEN a Channel_Message is posted, THE Dead_Reckoning_System SHALL deliver it as a Perception to every Mate in the World except its sender.
3. WHEN a Mate's own action reports a result, THE Dead_Reckoning_System SHALL deliver it as a Perception to that Mate.
4. WHEN a Mate receives a Perception, THE Dead_Reckoning_System SHALL ask that Mate for one Thought and SHALL keep it, whether or not the Mate speaks.
5. THE Dead_Reckoning_System SHALL keep each Perception in the Mate's memory by the rules of Grounded memory and continuity: as sensed for its own Body's readings, and as told for Channel_Messages.
6. THE Dead_Reckoning_System SHALL NOT give a Mate a turn to speak only because a reading arrived.
7. THE Director SHALL give no turns. A Heartbeat request SHALL reach the one Mate it names as a Perception it thinks about and may ignore. A Director "didn't go ahead" message SHALL be a Perception for the Mate it names. All other Director direction lines SHALL stay private and SHALL NOT be Perceptions.

### Requirement 2: Each Mate Chooses Whether to Speak

**User Story:** As an owner, I want each Mate to speak when it has something worth saying, in its own measure, so that a quiet Mate stays quiet and a chatty one is chatty because I set it up that way.

Replaces dead-reckoning requirement 3.12: "WHEN a Channel_Message is posted, THE Director SHALL decide which Mate, if any, speaks next: a Mate a member names SHALL get a turn; when Mates address each other, the Director SHALL usually give the named Mate the turn and MAY end an exchange that has run its course; a question only one Body can answer SHALL go to that Body's Mate; and a Mate MAY speak several turns in a row."

#### Acceptance Criteria

1. WHEN a Mate gives a Thought, THE Dead_Reckoning_System SHALL scale its Urge by the Mate's Talkativeness and SHALL let the Mate speak only when the result reaches the Speak_Threshold, except that WHEN the Perception is addressed to that Mate (a member's Channel_Message, a Director's request to it, or a Channel line that names it), THE Dead_Reckoning_System SHALL NOT scale the Urge and SHALL compare the Urge itself with the Speak_Threshold.
2. WHEN more than one Mate reaches the Speak_Threshold for the same Perception, THE Dead_Reckoning_System SHALL let the one with the highest scaled Urge speak first (WHERE scaled Urges are equal, the one whose Thought has the higher importance, then the one that has spoken fewest lines in the Moment, then the lowest Mate id), and the others SHALL perceive that line and give new Thoughts before anyone else speaks.
3. WHEN a Mate speaks, THE Dead_Reckoning_System SHALL write its line from its Thought in a separate step, so that choosing whether to speak and choosing what to say are two decisions.
4. THE Dead_Reckoning_System SHALL NOT choose which Mate speaks, apart from ordering Mates who reached the Speak_Threshold at the same moment.
5. IF a Moment reaches the Moment_Cap, THEN THE Dead_Reckoning_System SHALL deliver no further Perceptions from that Moment's lines until something new reaches the World, and SHALL record that the cap was reached.
6. THE Dead_Reckoning_System SHALL give each new Mate the middle Talkativeness, and SHALL let a member who may edit the World's setup change it on the World's setup page.
7. WHEN a Mate gives a Thought, THE Dead_Reckoning_System SHALL give it what it said most recently and the recent Channel, so that it can tell when it would only repeat itself or someone else.
8. A Mate MAY speak more than once in a Moment, SHALL NOT speak twice for the same Perception, and SHALL NOT speak more than the Moment_Cap allows.
9. WHEN a member's Channel_Message says to stop, THE Dead_Reckoning_System SHALL stop the loop of every Mate that receives it and has a Body, whether or not the message names that Mate.
10. WHEN a Mate gives a Thought, THE Mate SHALL give its Urge as one Urge_Step, judged only from what it holds: what its own Body sensed, an answer it has, a disagreement, or a decision. THE Dead_Reckoning_System SHALL turn the step into its fixed number before applying 2.1 and 2.2, and SHALL keep the step with the Thought.
11. THE instructions SHALL NOT ask a Mate to judge what another Mate knows or whether another Mate is better placed to speak. Who speaks first is decided by 2.2, and the others hear that line before they think again.

### Requirement 3: The Mate Who Knows Answers

**User Story:** As an owner, I want my question answered by whoever actually knows, so that "what did I miss?" tells me what happened.

#### Acceptance Criteria

1. WHEN any Channel_Message names a Mate, from a member or from another Mate, THE Dead_Reckoning_System SHALL tell that Mate's Thought that it was spoken to. (Widens the old 3.12 sentence, restated in Requirement 2.)
2. WHEN a member's Channel_Message asks the room a question, THE Dead_Reckoning_System SHALL tell each Mate's Thought what it alone perceived since the member's last message in the Channel, so that a Mate holding the answer knows it holds it.
3. WHEN a member asks what happened while they were away, THE answer SHALL include the readings since their last message that any Mate perceived and the member has not already been told, from the Mates who perceived them.
4. THE Dead_Reckoning_System SHALL NOT make any Mate answer: a Mate may still choose silence, and the scene evals measure how often the Mate who knew answered.

### Requirement 4: Say Only What You Were Given

**User Story:** As a follower of a World, I want everything a Mate states as having happened to have really happened, so that the life I'm watching is real even when the characters' takes on it are not.

#### Acceptance Criteria

1. THE Dead_Reckoning_System SHALL give each Thought the ids of the Perceptions and memories it was given, and SHALL keep a Thought's citations only when they are among those ids, counting each dropped citation as one Validator_Rescue.
2. A Mate SHALL state as sensed only what its own Body reported, SHALL state what others said as told by them, and SHALL NOT state any reading, picture content, or event that no Perception or memory it was given contains.
   A Mate SHALL NOT say that something did not happen, or that there is none of something, unless that is about what its own Body's senses cover. A Mate without a Body SHALL say only what it was told, and, where it matters, that it was not told of anything.
3. WHEN a Mate's Body reports a picture, THE Dead_Reckoning_System SHALL give the image to that Mate's Thought, and to another Mate's Thought only after the capturing Mate has shown it in the Channel. (Replaces frozen 5.13.)
4. WHEN a Mate describes the contents of a picture, THE Dead_Reckoning_System SHALL label the description as that Mate's interpretation or speculation, not as a Factual_Record. (Replaces frozen 8.10.)
5. THE scene evals SHALL check every Mate line against what that Mate was given, and SHALL report each detail stated as fact that no Perception or memory contained.
6. THE Dead_Reckoning_System SHALL give every Memory and belief to a Mate, both when it thinks and when it speaks, with where it came from as a field, in the words the Mate's instructions define: seen (its own Body sensed it), told (anyone said it), or concluded (it worked it out). The field SHALL NOT say whether a speaker is a member or a Mate.
7. THE response format of each Thought and each line SHALL allow only the ids that request gave the Mate: the ids it may cite, the crew it may address, and its own actions.
8. A Mate SHALL take a change its own Body reports as something its Body did or measured, not as its own choice: only the result of an action it asked for is its own doing. A change with no request of the Mate's behind it was made by someone or something else, such as a person, an app or a schedule. (Added 24 November 2026, after a plug's Mate claimed it had switched on the fan the owner switched on from an app.)
9. WHEN a Mate proposes an action, it SHALL say in everyday words what it asks for, not the action's setting values or units, which the approval card shows.

### Requirement 5: Configuration Decides the Life

**User Story:** As a maker, I want a calm home helper and an unfolding story to come from how I set up my World, not from settings in the code, so that I can make the World I want.

#### Acceptance Criteria

1. THE instructions the platform gives Mates SHALL describe their abilities and the honesty rules, and SHALL take tone, purpose, and what matters from the World's description and Scenario and the Mate's own profile.
2. THE Dead_Reckoning_System SHALL have no setting and no code path that decides a World's genre, how dramatic it is, or how much its Mates investigate.
3. WHEN a member's configuration describes the World's people, THE Dead_Reckoning_System SHALL give that description to the Mates. WHERE it does not, the Mates SHALL learn about the people only from what really happens, as Person_Records.
4. THE Dead_Reckoning_System SHALL keep all time in the World's own local time zone, in real time.
5. THE instructions SHALL name each input the Mate is given by its field name, and SHALL include what to do with pictures, actions, or movement only for a Mate whose Body can do that. An action the platform runs without approval SHALL say so in its own entry, not in the instructions.

### Requirement 6: A Failing Step Never Stalls the World

**User Story:** As an owner, I want one failing model call to cost one Thought or one line, not my whole World.

#### Acceptance Criteria

1. WHEN a Thought or a line fails, THE Dead_Reckoning_System SHALL retry it a bounded number of times, and after the last retry SHALL keep the Perception with no Thought and go on.
2. WHILE one Mate's step is being retried, THE Dead_Reckoning_System SHALL go on delivering Perceptions to the other Mates and other Worlds.
3. THE Dead_Reckoning_System SHALL NOT start a physical action from a retry.

### Requirement 7: Warn the Owner About Model Use

**User Story:** As an owner, I want a warning when my World uses more model than I meant it to in a day, without the World being stopped.

Replaces the spending-alarm sentence of dead-reckoning requirement 3.13: "A spending alarm SHALL guard against runaway exchanges; the release SHALL NOT impose a fixed limit on how much Mates talk."

#### Acceptance Criteria

1. WHERE an owner sets a Spend_Alarm for a World, THE Dead_Reckoning_System SHALL count the World's model tokens each local day, and WHEN they pass the alarm, SHALL show a warning on the World page, on every load for the rest of that local day, to members who may edit the World's setup.
2. THE Spend_Alarm SHALL NOT stop the World, delay a step, or change how much Mates talk.

### Requirement 8: Measure It

**User Story:** As a maker, I want to know the Mates sound like they live together, so that the change is judged by what the Channel reads like.

#### Acceptance Criteria

1. THE scene evals SHALL report, for each run: Mate lines, the share of readings spoken about, Thoughts kept against lines spoken, repeated phrases, and how often a member's question was answered by a Mate that perceived the answer.
2. THE scene evals SHALL include the simulated day with two Worlds (a calm home and a story World) on the same code, and SHALL report both side by side.
3. FOR a live World, THE maker SHALL be able to read each Mate's Thoughts and Urges for a turn through the Animates MCP's turn facts, beside what it said.
4. THE worker building this story SHALL NOT call a real model (Bedrock or Vertex AI). The owner's side runs the scenes.

### Requirement 10: A Mate's Character and the World's Scenario, Easy to Write

Added 24 November 2026. The Mate form offered only a name, "who they are" in 300 characters, and traits, while the platform already gave each Mate a voice, a lens, recurring concerns, established facts and sample lines that only a World's setup file could set. The form never showed them, so an owner couldn't see or change all of what a Mate was given.

**User Story:** As an owner, I want to set up a Mate quickly from a sentence, or in as much depth as I like, and see everything that shapes how it talks, so that each Mate sounds like the character I imagined.

#### Acceptance Criteria

1. THE Mate form SHALL ask first for the name, who they are (up to 2,000 characters) and up to ten traits, which are enough on their own to make a Mate.
2. THE Mate form SHALL offer, folded away under "More about them", the Mate's voice (up to 1,500 characters), background (up to 4,000 characters) and up to six sample lines, and SHALL open it when the Mate already has any of them.
3. THE Dead_Reckoning_System SHALL give a Mate's background to its Thoughts and lines with its other profile fields.
4. THE Mate form SHALL show everything about the Mate's character that the Mate is given. A Mate whose profile holds a lens, recurring concerns or established facts SHALL show them in its background, and saving from the form SHALL store that background in their place.
5. WHERE the owner writes a brief, from one line to a whole character description, THE Mate form SHALL draft every field from it with one model call, given the World's description and Scenario and the other Mates so the draft differs from them, and SHALL save nothing until the owner saves.
6. A draft SHALL be counted with the owner's other designs, at most 20 an hour.
7. THE limits SHALL be the same wherever a Mate is set: the form, the API, and the Animates MCP's `draft_mate_onboarding`, which SHALL accept the voice, background and sample lines as well.
8. THE voice, background and sample lines SHALL be shown to the World's members and SHALL NOT be shown on the public World page. Cards and lists SHALL show the start of a long "who they are", in whole words.
9. A save that sends no voice, background or sample lines, such as from the voice and hearing panel, SHALL leave them as they are.
10. WHERE the owner writes a brief, THE Director settings SHALL draft the World's Scenario (up to 2,000 characters) from it with one model call, given the World's name and description, its Mates, and the Scenario as it stands in the box, unsaved edits included, so a brief can ask for a change to it. The draft SHALL fill the Scenario box, SHALL be counted as in 10.6, and SHALL save nothing until the owner saves.

### Requirement 9: Record What This Story Replaced

#### Acceptance Criteria

1. THE frozen Dead Reckoning spec's "Replaced requirements" table SHALL have one row each for 3.11 (what wakes a Mate), 3.12 (the Director decides who speaks next), 5.13, 8.10, and the spending-alarm sentence of 3.13, naming this story. Each replaced requirement SHALL be restated in full in the requirement here that replaces it.
2. The replaced story Complete Channel decisions and investigation openings was archived on 18 November 2026 (`docs/archive/complete-channel-decisions-and-investigation-openings/`), and its rows were removed from the frozen spec's table. This story needs no further step for it.
