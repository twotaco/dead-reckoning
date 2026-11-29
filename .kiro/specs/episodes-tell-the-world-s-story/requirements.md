# Requirements Document

Replaces dead-reckoning requirements 21.1, 21.2, 21.4 and 21.5.

## Introduction

A Daily Episode is meant to be the next chapter of a World's continuing life: what its Mates saw, said, wanted and found that day, cut into a short video. The pipeline built under the frozen Dead Reckoning spec renders a video most days, but what it tells is thin. The code, read on 27 November 2026, shows why:

- **It never reads the Channel.** It builds a day from device Observations and from `app.character_turn`, the record of the proof of concept's investigation turn. Only that old flow writes those records, and the flow is switched off on the live path. The Channel's lines (`app.channel_message`) and the Mates' Thoughts (`app.mate_thought`) are never read. The episode gets each capture's device summary and its readings, and nothing any Mate said, thought, asked for or concluded, so it can only restate what the sensors reported.
- **Its cast, premise and voices are written in code.** The writer's instructions describe one World's premise and two of its characters as they were first written. Only those two can speak, in two fixed voices. Every other Mate is silent, including the Mate whose camera saw what is on screen. A World set up for another purpose would be told as that World's story.
- **Nothing the World is configured with reaches it:** not its description or Scenario, not its Mates' profiles, not the running summary, the World's facts or what the Mates remember.
- **An unreadable model answer is never asked for again.** The frozen design asks for one retry on an invalid plan, but an answer that is not valid JSON fails the draft at once. The episodes of 24 and 25 November failed that way.

This story makes the episode from the day the World actually lived. That means the Channel's lines and the Mates' Thoughts around each capture, the actions they asked for and what came of them, and what they came to know. The day is told the way the World's own configuration asks. Where the description and Scenario ask for a story, the episode finds the day's story and tells it with the tension that was really there. Where they ask for a home to be watched, the episode is a plain account of what happened and what matters. Every Mate can appear, in the voice its settings give it. The drama comes from choosing and ordering real moments and from the Mates' own words and Thoughts, never from inventing them.

The story is in the epic [Feed Management](../../../docs/epics/feed-management.md). It builds on these stories and changes none of them:

- the Channel, Perceptions, Thoughts and Moments of Mates choose when to speak (`.kiro/specs/mates-choose-when-to-speak/`);
- the Memories and Beliefs of Grounded memory and continuity;
- the World_Facts of Merge the World's facts;
- each Mate's voice setting from A board's voice and sense of motion (Requirements 2.4 and 3.4);
- the Story_World, Watching_World, Scene_Fixtures, Judge and Scorecard of Scene evals.

Requirements 1, 3, 4, 5 and 6 below restate the four replaced requirements in full:

| Replaced | Restated in |
|---|---|
| 21.1 | Requirement 1 |
| 21.2 | Requirement 3 |
| 21.4 | Requirement 4 (lines) and Requirement 5 (voices) |
| 21.5 | Requirement 6 |

Two things change from the frozen text, on purpose:

- **Voices.** 21.4 asked for a distinct voice for each Mate. A Mate's voice is now its owner's choice, from a short list (A board's voice and sense of motion, Requirement 3.4), so two Mates may share a voice. The episode tells them apart by showing each speaker's name.
- **What the writer is given.** 21.5 supplied earlier episodes and Mate memories. Requirement 6 supplies the Memories and Beliefs that bear on the day, the World_Facts that hold, and each earlier episode's Open_Questions.

Requirements 21.3, 21.6, 21.7, 21.9 and 21.10 stand unchanged. Requirement 21.8 belongs to Share Daily Episodes to Instagram.

## Scope

This story includes:

- reading a World's day as Day_Material: Channel_Lines, Thoughts said and unsaid, the pictures shown with lines and what their speaker said they show, actions asked for and their outcomes, World_Facts that began or changed, the Memories kept and the Beliefs formed or changed that day, and the Captures, kept together by Moment;
- a kept history of the running World summary, and when each Belief formed and changed, with its earlier versions, for episodes, remakes and debugging (Requirement 9);
- a read policy so that the job making an episode can read the World's Thoughts;
- giving the Episode_Writer the World's name, description and Scenario, its Crew's profiles, its members' names, and the story so far;
- settling the Day_Story before any shot is written, and keeping it with the plan;
- lines drawn from each Mate's own words and Thoughts, each citing its sources, with the rules checked in code;
- every Mate able to speak, in the voice its settings name;
- continuity across episodes: earlier episodes' summaries and Open_Questions, and their real pictures for a "previously" shot;
- asking the model once more when its answer cannot be read;
- an Episode_Eval on fixture days of a Story_World and a Watching_World, comparing before and after, which also chooses the Episode_Writer's model;
- `.kiro/steering/daily-episodes.md` and the docs site's page on episodes rewritten for any World, with the cottage as their example.

This story excludes:

- **Any change to what the Mates are given, decide or say.** The Channel, Thoughts, Memories and World_Facts are read, never written. The only writes this story adds to what the Mates' work stores are the history of Requirement 9, which no Mate or Director is given; a test proves their inputs are unchanged.
- Any setting for genre, drama, tone or episode shape. The World's description, Scenario and Mate profiles decide, and nothing in code does.
- Generated or altered imagery, music, and portraits of the Mates on screen. Requirement 21.3 stands.
- The look of the video, such as palette, fonts and layout, beyond showing the speaker's name and marking a Thought as unsaid.
- The World's decisions (A World keeps its decisions) and its places and routes (A Mate learns its way around). A later change can add them to the Day_Material.
- When episodes run, where they are stored, how they are reviewed, approved and posted, and who may watch them. These are Requirements 21.6 to 21.10, Share Daily Episodes to Instagram, and Choose when the Channel is public.
- Remaking episodes that already exist. Regenerate on a draft works as it does today, with the new Episode_Writer.

## Glossary

- **World**, **Mate**: As in the frozen spec.
- **Crew**: The World's Mates when the episode is made.
- **Member**: A person in the World's organization. Each member has a name in each World (People in the Channel).
- **Channel_Line**: One row of `app.channel_message`: a Mate's line, a member's message, a Director's note, or a card.
- **Perception**, **Thought**, **Moment**: As in Mates choose when to speak.
- **Unsaid_Thought**: A Thought after which its Mate did not speak.
- **Memory**, **Belief**, **World_Fact**: As in Grounded memory and continuity and Merge the World's facts.
- **Story_World**, **Watching_World**, **Scene_Fixture**, **Judge**, **Scorecard**: As in Scene evals.
- **Capture**: A still, clip or reading that a device of the World recorded.
- **Day_Material**: Everything about one local day of a World that an episode may draw on (Requirement 1).
- **Episode_Writer**: The instructions and model calls that turn Day_Material into an Episode_Plan.
- **Day_Story**: What the Episode_Writer settles before it writes any shot: the throughline, the moments that carry it, the Mates at its centre, what changed and what is still open.
- **Episode_Shape**: The order of parts every episode follows (Requirement 3.3).
- **Episode_Plan**: The Day_Story, the shots, the title, the summary, the Open_Questions and the post text.
- **Line_Source**: A record a Mate's line may come from: one of that Mate's own Channel_Lines or Thoughts from the day, a Memory it kept that day, or a Belief of its that formed or changed that day.
- **Summary_Version**: One saved version of the running World summary, with the Channel position and time it covered (Requirement 9).
- **Belief_History**: When a Belief formed, when it last changed, and its earlier wordings and dispositions (Requirement 9).
- **Line_Limit**: The most words a line may have: 24, the check in code today. The instructions ask for less (Requirement 4.2).
- **Open_Question**: Something the day left unsettled, as the records show it, kept with the episode for the next one.
- **Mate_Voice**: The speaking voice set for a Mate, or the platform's default when none is set (A board's voice and sense of motion, Requirements 2.4 and 3.4).
- **Episode_Eval**: The command that makes Episode_Plans for fixed Day_Material, checks and judges them, and writes a Scorecard (Requirement 8).

## Requirements

### Requirement 1: The Day as the World Lived It

**User Story:** As a follower of a World, I want its episode made from what its Mates actually said, thought and did that day, so that the episode follows their story instead of a list of sensor reports.

#### Acceptance Criteria

1. WHEN a day ends in the World's local time, or WHEN the owner requests it, THE system SHALL assemble that day's Day_Material, which holds:
   - the Channel_Lines;
   - each Mate's Thoughts, said and unsaid;
   - the pictures shown with Channel_Lines, with what the speaker said each one shows;
   - the actions Mates asked for, and their outcomes;
   - the World_Facts that began or changed;
   - the Memories each Mate kept, and the Beliefs that formed or changed, that day;
   - the Captures.
2. EACH item of the Day_Material SHALL carry its stored id, who or what it came from, and its local time.
3. THE Day_Material SHALL keep together what belongs together: a Capture with the Moment it began, the Thoughts and Channel_Lines of that Moment, and an action with the line that asked for it and with its outcome.
4. THE Day_Material SHALL leave out what a device heard, the readings of capabilities the owner hid or turned off, and pictures a member showed, as the pipeline does today.
5. WHEN a Moment began with something that Requirement 1.4 leaves out other than a member's picture, THE whole Moment SHALL be left out, with its Thoughts and its Channel_Lines, so that what was heard or hidden never reaches an episode in a Mate's words. WHEN a Moment began with a member's picture, only the picture SHALL be left out.
6. WHEN the Day_Material is more than the Episode_Writer can take at once, THE system SHALL keep whole Moments, first those with a Capture, an action or the most important Thoughts, AND SHALL record how many Moments it left out.
7. THE system SHALL read the Day_Material as the World's character agent under row-level security, AND SHALL write nothing that the Mates or the Director read.
8. THE World's character agent SHALL be able to read the World's Thoughts while making an episode. No other principal SHALL gain any access, and no other World's Thoughts SHALL be readable.

### Requirement 2: The World's Configuration Decides How the Day Is Told

**User Story:** As an owner, I want my World's episodes told the way I set the World up, so that a World made for a story gets a story and a World that watches my home gets a plain account.

#### Acceptance Criteria

1. THE Episode_Writer SHALL be given:
   - the World's name, description and Scenario;
   - for each Mate in the Crew, its name, its profile (who it is, its traits, how it talks, its background and its sample lines), and what its Body can sense and do;
   - the names members use in the World;
   - the running World summary as it stood when the day began, from its Summary_Versions, or as it stands now for a day before the history began; as background only, never as a Line_Source or a Capture.
2. THE platform's code and instructions SHALL name no World, Mate, member, premise or cast. Each Mate's voice SHALL come from its setting, and the only voice code names SHALL be the platform's default. The series name on the title and end cards SHALL be the World's name.
3. THE Episode_Writer's instructions SHALL tell the day the way the World's description and Scenario ask: as a story, in the tone they set, WHEN they ask for a story; as a plain account of what happened and what matters WHEN they ask for a place to be watched or reported on; and as they ask in any other case.
4. NO setting, kind of World or code path SHALL choose a genre or a tone, or decide how dramatic an episode is.
5. THE Episode_Writer SHALL NOT give a day any conflict, mystery or stakes that its Day_Material does not show, in any World.

### Requirement 3: Find the Day's Story, Then Tell It

**User Story:** As a follower, I want each episode to be about something, such as what someone wanted, what went wrong or what changed, so that I care what happens next.

#### Acceptance Criteria

1. BEFORE it writes any shot, THE Episode_Writer SHALL settle the Day_Story from the Day_Material: one throughline, one to three moments that carry it, the Mates at its centre, what changed by the end of the day, and what is still open, each citing the records it rests on.
2. THE throughline SHALL come from the records. It may be, for example:
   - what a Mate wanted or asked for;
   - where Mates disagreed, or where a Mate's Unsaid_Thought differed from what was said;
   - what a Mate misread, and whether anyone corrected it;
   - an action, and what came of it;
   - a World_Fact, Memory or Belief that changed;
   - a thread from an earlier episode that the day moved on.
3. THE Episode_Plan SHALL follow the Episode_Shape, skipping any part the Day_Material has nothing real for:
   1. a hook;
   2. the title card, with the World's name and the day number;
   3. "previously" (optional);
   4. the day's moments;
   5. what settled it, or failed to (when something did);
   6. the action and its outcome (when one happened);
   7. a close, with what changed and what is still open;
   8. the end card.
4. EVERY shot except the title and end cards SHALL show a Capture from the Day_Material, or from an earlier episode for a "previously" shot.
5. THE Episode_Writer SHALL prefer moments where something moved, such as a visitor, a change, an action, a disagreement or a Belief that changed, over moments that only repeat a reading. It SHALL treat what has happened before, as earlier episodes, World_Facts and Beliefs show, as familiar rather than new.
6. THE episode's tension SHALL come only from choosing, ordering and setting side by side real moments, and from the Mates' own words and Thoughts. THE Episode_Writer SHALL NOT invent an event, visitor, reading, action, outcome, conversation, motive or feeling that no record shows.
7. WHEN the Day_Material holds no throughline, THE Day_Story SHALL say so, and the episode SHALL be the short episode that Requirement 21.7 allows.
8. THE Day_Story SHALL be stored with the Episode_Plan, so the owner can see why the episode tells what it tells.

### Requirement 4: Lines Come From the Mates' Own Words and Thoughts

**User Story:** As an owner, I want every line in an episode to be something that Mate really said or thought that day, so that the episode stays true to the World and is still worth watching.

#### Acceptance Criteria

1. EVERY spoken line SHALL belong to a Mate in the Crew AND SHALL cite one or more Line_Sources of that same Mate from the day.
2. A line MAY shorten, join or reword its Line_Sources for speech, in the Mate's own voice. The instructions SHALL ask for four to fourteen words and at most two sentences, and no line SHALL be longer than the Line_Limit. A line SHALL NOT add an event, reading, claim or feeling that its Line_Sources do not hold.
3. A line that cites an Unsaid_Thought SHALL be shown on screen as a Thought, AND SHALL NOT be presented as something said in the Channel.
4. A member's words MAY appear only as on-screen text, under the name the member uses in the World and citing that member's Channel_Line, AND SHALL NEVER be given a voice.
5. THE Director's notes and cards MAY inform the Day_Story, AND SHALL NEVER be voiced or shown as a Mate's line.
6. WHEN a shot shows a picture and its line is about a picture, THE picture shown SHALL be the one that the line's Line_Source was about.
7. Lines SHALL carry no viewer-facing opinion or fiction labels.

### Requirement 5: Every Mate Speaks in Its Own Voice

**User Story:** As a follower, I want to hear each Mate in its own voice and see its name, so that I can tell the cast apart.

#### Acceptance Criteria

1. ANY Mate in the Crew MAY speak in an episode.
2. EACH line SHALL be voiced in its Mate's Mate_Voice, the same voice the Mate speaks aloud in, or in the platform's default voice WHEN the Mate has none or its voice cannot be used.
3. EACH spoken line and Thought SHALL show its Mate's name as the World names it.
4. A Mate's voice SHALL stay the same from episode to episode while its setting does.

### Requirement 6: The Story Continues Across Days

**User Story:** As a follower, I want each episode to pick up where the last one left off, so that a recurring visitor or an open question carries over.

#### Acceptance Criteria

1. THE system SHALL number episodes per World.
2. THE Episode_Writer SHALL be given the titles, summaries and Open_Questions of the World's most recent earlier episodes, the World_Facts that hold, and each Mate's Memories and Beliefs that bear on the day, so that recurring visitors and threads are treated as recurring and the storyline moves forward.
3. EACH Episode_Plan SHALL keep the day's Open_Questions, each citing what in the Day_Material left it open, for the next episode.
4. A "previously" shot SHALL show a Capture from the earlier episode it recalls, with that episode's day number on screen.
5. EACH Episode_Plan SHALL keep the stored id of every Capture it shows, so that a later episode or a remake can find it.

### Requirement 7: The Rules Are Checked in Code

**User Story:** As an owner, I want every plan checked before it is voiced and rendered, so that a plan that breaks the rules never becomes a draft.

#### Acceptance Criteria

1. THE system SHALL reject an Episode_Plan when any of these is true:
   - a shot shows anything other than what Requirement 3.4 allows;
   - a speaker is not in the Crew;
   - a line cites no Line_Source, or cites one that is not the speaker's own or is not in the Day_Material;
   - a line that cites an Unsaid_Thought is not marked as a Thought;
   - a member's words are voiced;
   - a line is longer than the Line_Limit or more than two sentences;
   - the Day_Story's throughline or moments, or an Open_Question, cite nothing in the Day_Material (a Day_Story that says the day has no throughline cites nothing and passes);
   - the episode is shorter than 20 seconds or longer than 60.
2. WHEN a plan is rejected, or WHEN the model's answer cannot be read as a plan, THE system SHALL ask once more with the problems found, AND WHEN that answer fails too, SHALL leave a failed draft with the reasons.
3. THE checks SHALL be the same for every World.

### Requirement 8: Measured Before and After

**User Story:** As the maker of Animates, I want to measure whether episodes got better and which model writes them best, so that the change rests on a measurement rather than an impression.

#### Acceptance Criteria

1. THE Episode_Eval SHALL have Day_Material for at least one Story_World day and one Watching_World day, made by playing Scene_Fixtures through the real Channel once and saved in the repository, with no real person's words or pictures.
2. THE Episode_Eval SHALL make Episode_Plans without voicing or rendering them, three times for each day, AND SHALL apply the checks of Requirement 7 to each.
3. THE Judge SHALL score each plan for:
   - following the day's story as the records show it;
   - fitting the World: a story in a Story_World, a plain account in a Watching_World;
   - each Mate in character;
   - grounding, quoting any line that adds what its Line_Sources do not hold;
   - being easy to follow, and worth watching, for someone who has never seen the World.
4. THE Scorecard SHALL compare plans made by the pipeline as it was before this story with plans made after it, from the same Day_Material.
5. THE Episode_Writer's model SHALL be chosen with the Episode_Eval, from the models the hosted service can reach, AND THE Scorecard SHALL say why it was chosen.
6. BEFORE the change is deployed, THE owner SHALL read the before and after plans for the Story_World day, and a plan made without rendering from a recent day of the live World, and decide whether it ships.

### Requirement 9: Keep the History of the Summary and the Beliefs

**User Story:** As an owner, I want the World to keep how its summary and its Mates' Beliefs stood at each point, so that an episode can be remade for any day and I can see what changed and when.

#### Acceptance Criteria

1. EACH time the running World summary is saved, THE system SHALL keep the new version as a Summary_Version, with the Channel position it covered and when it was saved. Summary_Versions SHALL only be added, never changed.
2. EACH Belief SHALL record when it formed and when its wording or disposition last changed. WHEN either changes, THE Belief SHALL keep its earlier wording and disposition with the time until which it held, newest first, at most 5.
3. A Belief stored before this story SHALL get no invented time. Its times begin at its next change.
4. Summary_Versions and Belief_History SHALL NOT be given to any Mate or to the Director. A test SHALL show that what a Mate's Thought, line, reflection and Consolidation are given, and what the Director is given, is the same with and without them.
5. Summary_Versions SHALL be private to their World under row-level security, as the summary is, AND SHALL be in the checks that prove each World's data stays separate.
6. WHATEVER clears a World's summary or a Mate's Beliefs SHALL also clear their history.

