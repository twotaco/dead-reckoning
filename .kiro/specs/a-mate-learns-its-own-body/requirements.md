# Requirements Document

## Introduction

A Mate learns its own Body turns a Mate from something that waits to be told what its device can do into something that finds out for itself. It tries its own actions, watches what happens, writes down what it learned, names the places it can see, and is told when its Body changes. The owner corrects what it learned; the owner does not have to configure it first.

On 24 November 2026 a camera Mate whose Body could turn told its owner three times that its "pan actuators remain offline". Its look action was offered to it, but:

- **Only the owner's Try it made an action tested.** The Mate's own look ran and succeeded, and the action still said "It has not been tried yet, so a person approves it first." Nothing the Mate did ever counted.
- **Its memory said it could not move.** A day earlier, before the camera could turn, it had said so, and that became a memory. Nothing it held about its Body was tied to evidence, so the old belief won.
- **It was given numbers, not knowledge.** Free look was offered as pan and tilt from −1 to 1, with no unit and no direction. It argued with another Mate about which sign is left and asked its owner for coordinates. A saved view with a name ("The hill"), it used at once.
- **Nothing it saw became its own.** It looked at the hill and the woods, but only the owner can save a view, so every look started from nothing.
- **It was never told its Body changed.** When the owner's Try it succeeded, the Mate only found out by chance, from a line in the Channel.

None of this is particular to one camera or one Mate. Any device has actions whose numbers only mean something once they are tried in their place. So this story is about every Body: an action's **Risk**, from its registry entry, decides whether a Mate may run it on its own, not whether the owner has tried it first; a Mate tests its own actions; and what it learns is kept as **Body_Knowledge**, evidence-backed and apart from its story memory.

**Added later on 24 November 2026 (Requirement 8).** Once its camera could turn freely, a Mate asked to find the fireplace did find it, the hard way. Every look was its own Channel turn, with the other Mates joining in and every picture posted. The camera swung back to where it started after each look, so each step began from nothing. And it asked the owner for "bounds" that were not needed. It looked once in one direction, reasoned that the fireplace must be the other way, and looked again: the judgement was there, and the platform made it slow, public and forgetful. A person should be able to ask a Mate to look for something and have it search with its Body: act, look at what came back, decide, act again, privately, until it finds it or gives up, and then say once what it found.

**Replaced requirements:**

| Story | Requirement | Now |
|---|---|---|
| V2 Mates choose to move | 8.1, "a Live World inside its hours for a tested action" | A Live World inside its hours for a tested action, **or for an action whose Risk is `none` or `low`, tested or not** (Requirement 2). |
| V2 Mates choose to move | 6.3, the owner's Try it marks the picture action Available | Any successful run the board sent marks it Available, whoever asked (Requirement 1). |
| Steer gateway cameras | 3.6, only a member who may set the Control_Switch saves a Saved_View | That member, **or the device's own Mate**, saves one; only that member renames or removes one (Requirement 5). |
| A Mate knows its Body | Design, limit "It has not been tried yet, so a person approves it first." | Kept for an action whose Risk is `high`. An untried `none` or `low` action gets the Explore limit instead (Requirement 2.4). |

This story builds on, and does not redefine:

- **A Mate knows its Body** (`.kiro/specs/a-mate-knows-its-body/`). It owns the Capability_Brief, the limits, For_Itself and `useInterval`. This story adds Risk, Explore and Body_Knowledge to what a Mate is given.
- **Classify outcomes from post-action evidence** (`.kiro/specs/classify-outcomes-from-post-action-evidence/`). It owns how an outcome is judged. This story changes who an outcome counts for, not how it is judged.
- **Steer gateway cameras** (`.kiro/specs/steer-gateway-cameras/`). It owns Saved_Views, Positions, the Owner_Range and the Gateway's camera code. Nothing in the Gateway changes.
- **Mates choose when to speak** (`.kiro/specs/mates-choose-when-to-speak/`). It owns Perceptions, Thoughts and the Urge.
- **Grounded memory and continuity** (`.kiro/specs/grounded-memory-and-continuity/`). It owns a Mate's memories and beliefs. Body_Knowledge is kept apart from them.

## Glossary

- **Risk**: what can go wrong when a capability's action runs, from its registry entry. `none`: it changes nothing in the world (a picture, a reading). `low`: it changes something harmless that is put back or easily undone (a camera that turns and turns back, a light's colour). `high`: it could cause harm or cannot be safely undone by the device itself (moving a robot, switching a plug that may power anything). An entry that gives no Risk is `high`.
- **Explore**: a Mate using its own action for itself to learn what it does: which way is which, where its range ends, what it sees there.
- **Learning_Use**: a For_Itself use of an action whose Risk is `none` or `low` by a Mate that has fewer than three Body_Facts about that action.
- **Body_Fact**: one thing a Mate learned about one capability of its own Body, in its own words, citing at least one Observation from its own Body that showed it, with the time it was learned.
- **Body_Knowledge**: a Mate's active Body_Facts. It is not a memory or a belief of Grounded memory and continuity, and those never change it.
- **Body_Change**: a capability of a Mate's own Body that starts or stops working, becomes untried again, is turned on or off, or is added or removed.
- **Unexplored**: an action of a Mate's own Body, in use, whose Risk is `none` or `low`, that gives something back, and about which the Mate has no Body_Fact.
- **Search**: a Mate using one action of its own Body for itself, again and again, toward a Goal it states, deciding each next use from what the last ones gave back, until it finds what it is looking for, gives up, or reaches a Search_Limit.
- **Goal**: what a Search is looking for, in the Mate's own words, 1 to 200 characters ("the fireplace", "whether the back door is open").
- **Search_Step**: one decision inside a Search: one to six uses of the action, chosen together by the Mate and run one after another with no decision between them, whose results reach it together. A step of several uses spread across the action's range is a sweep.
- **Search_Limit**: at most 12 uses and 4 minutes per Search, and at most 3 Searches per Mate per hour.

## Requirements

### Requirement 1: Every Run the Board Sent Is a Test

**User Story:** As a maker, I want any run of an action that its device carried out to count as testing it, so that a Mate's own use proves its Body works without waiting for me, and a run that never reached the device says nothing about it.

#### Acceptance Criteria

1. WHEN an action that the board sent is settled as `successful` or `failed`, THE Dead_Reckoning_System SHALL mark its capability Available or Not working, whoever asked for it: the owner's Try it, a Mate, a person in the Channel or a Live World. A run the board did not send, or is not sure it sent (for example a low battery, an out-of-date command, already docked, or busy), SHALL NOT change its capability's status. (changed 2026-11-24: any settled run counted, sent or not)
2. THE capability's record SHALL say how it was tested: "Tried from the device card" for the owner's Try it, and "Used by its Mate" for any other run, with the outcome's reason.
3. AN `inconclusive` outcome SHALL change nothing, as today, except that a sent movement whose Sequence_Execution_Result says every step completed SHALL mark its capability Available, since the board reports every movement as `inconclusive`. (changed 2026-11-24)
4. A Movement Validation SHALL still test movement as it does today.
5. AN action whose registry entry says it is not a Mate's to ask for (`mate: false`), or whose entry speaks (`do: speak`, since a spoken line is never a test), SHALL be tested only by the owner's Try it: no other run of it SHALL change its capability's status.

### Requirement 2: Risk Decides What Runs on Its Own

**User Story:** As a maker, I want what a Mate may do on its own to depend on what could go wrong, not on whether I tried it first, so that harmless actions just work and only risky ones wait for me.

#### Acceptance Criteria

1. THE registry SHALL let each `physical_action` capability give a Risk of `none`, `low` or `high`. An entry without one SHALL be `high`. The registry SHALL refuse any other value.
2. THE registry SHALL give the Risk of every capability already in it, from what it does: a picture `none`; a camera look or free look that turns back `low`; a light's switch, brightness, white temperature and colour `low`; a sound to be found `low`; driving, docking, a plug's switch and anything else `high`.
3. IN a Live World inside its hours, a Mate's proposal of an action whose Risk is `none` or `low` SHALL run without a person, whether the action is tested, untried or Not working. An action whose Risk is `high` SHALL keep today's rule: tested, or a person asks or approves.
4. THE Capability_Brief of a `none` or `low` action that is untried SHALL carry the limit "It has not been tried yet: use it for yourself to learn what it does.", and of one that is Not working "Its last run failed: try it again for yourself to see whether it works now." Neither SHALL say a person approves it while the Mate's World acts on its own.
5. A World that is not Live, or is outside its hours, SHALL keep today's rules for every Risk.
6. THE owner's Use switch, the Owner_Range, `useInterval` (except as Requirement 4.4 says), busy, the move budget and the expiry rules SHALL hold as they do today for every Risk.

### Requirement 3: A Mate Keeps What It Learned About Its Body

**User Story:** As a maker, I want each Mate to keep what it learned about its own Body, with the evidence, so that it knows its Body from experience and an old story belief can't override it.

#### Acceptance Criteria

1. IN a turn, a Mate SHALL be able to record up to two Body_Facts, each naming one capability of its own Body, in its own words of 1 to 300 characters, citing one or more Observations. Words over 300 characters SHALL be refused and the Mate told why, not cut short.
2. THE Dead_Reckoning_System SHALL keep a Body_Fact only if every Observation it cites came from the Mate's own Body in the last 24 hours. Otherwise it SHALL refuse it and tell the Mate why, privately.
3. A Body_Fact MAY name an earlier Body_Fact of the same Mate and capability that it replaces. THE replaced fact SHALL stop being active. A capability SHALL have at most 8 active Body_Facts per Mate; a ninth SHALL retire the oldest.
4. IN every turn, THE Dead_Reckoning_System SHALL give a Mate its Body_Knowledge: up to 24 active Body_Facts, newest first, each with its capability, its words and how long ago it was learned.
5. THE Mate's instructions, for its Thoughts and for its lines, SHALL say that Body_Knowledge is what it learned by using its own Body, that it outranks its memories, beliefs and its character's picture of itself, and that only its Body as given now outranks it.
6. THE owner SHALL see each Mate's Body_Knowledge on the device page of its Body, with the capability, the words, when it was learned and a picture it cites where there is one, and SHALL be able to remove a Body_Fact.
7. A Body_Fact SHALL be kept and read under its World's row-level security, and SHALL never be part of a registry entry.
8. A Mate's Thought about a Perception SHALL be able to record Body_Facts by the same rules as a turn, about one of its actions or one of its senses, and they SHALL be kept whether or not it speaks. When the Thought recorded any, the line that follows from the same Perception SHALL NOT record more. The same words about the same capability, already held, SHALL NOT be kept twice.

### Requirement 4: A Mate Explores What It Has Not Learned

**User Story:** As a maker, I want a Mate to try out the parts of its Body it doesn't know yet, by itself, so that it learns its range and its place without my help.

#### Acceptance Criteria

1. THE Capability_Brief of an Unexplored action SHALL say so.
2. THE Mate's instructions SHALL say: an Unexplored action is one you have not learned yet; when nothing more pressing is going on, use it for yourself several times with different settings, to learn what it does, which way is which, where its limits are and what you can see or change with it, and record what you learned as Body_Facts.
3. ON each heartbeat of a Live World inside its hours, THE Dead_Reckoning_System SHALL give each Mate that has an Unexplored action and no action waiting or running one private Perception naming one Unexplored action and inviting it to explore it. It SHALL NOT name an action whose last run failed (Not working), nor one whose 10 Learning_Uses this hour are spent, and SHALL invite each Mate at most once in 6 hours. It SHALL NOT post a Channel line, and SHALL NOT send it to any other Mate.
4. A Learning_Use SHALL NOT be held back by `useInterval`. A Mate SHALL make at most 10 Learning_Uses of one action in any hour; the 11th SHALL be refused with "you have explored it 10 times this hour; record what you learned". A For_Itself use of a `high` action is never a Learning_Use: `useInterval` holds it as today.
5. AN Explore SHALL use the For_Itself path: what comes back reaches the Mate alone and nothing is posted in the Channel.

### Requirement 5: A Mate Names Its Own Views

**User Story:** As a maker, I want a camera Mate to name the places it can look at, so that it builds its own map and I only rename or remove what I want.

#### Acceptance Criteria

1. IN a turn, a Mate whose Body has an action with a view setting SHALL be able to save a Saved_View from a Still of its own Body that carries a Position, with a name of 1 to 40 characters.
2. THE Saved_View SHALL record the Mate that saved it, and THE device page SHALL show "Named by" with that Mate's name.
3. THE Saved_View rules SHALL hold: at most 20 per device, and no two with the same name regardless of case. A Mate SHALL NOT save a view from a Still whose pan or tilt is outside an Owner_Range the owner saved on that device; with none saved, the entry's whole range holds. A refused save SHALL be told to the Mate privately, with the reason. Every refusal of one turn or Thought (what it learned and the view it named) SHALL reach the Mate as one private Perception.
4. THE owner SHALL rename and remove a Saved_View a Mate saved, as any other. A Mate SHALL NOT rename or remove a Saved_View.
5. A Saved_View a Mate saves SHALL be one of the choices its look action offers from the next turn.

### Requirement 6: A Mate Is Told When Its Body Changes

**User Story:** As a maker, I want a Mate to notice when its Body changes, so that it stops believing what is no longer true.

#### Acceptance Criteria

1. WHEN a Body_Change happens, THE Dead_Reckoning_System SHALL give each Mate of that Body one private Perception that says, in plain words, which capability changed and how: it works now, it stopped working and why, it has not been tried yet, it is on, it is off, it is new, or it is gone. It SHALL never say who turned it on or off.
2. THE Perception SHALL NOT be posted in the Channel and SHALL be thought about like any other, so the Mate decides whether to say anything.
3. A Body_Change that a Mate's own run caused SHALL still reach it, so it knows the run counted.

### Requirement 7: What Stays As It Is

#### Acceptance Criteria

1. THE Gateway and the board agent SHALL NOT change.
2. THE proposal, approval, claim and outcome path, the Saved_View and Owner_Range rules except as above, and row-level security SHALL stay as they are.
3. THE Capability_Brief budget of A Mate knows its Body SHALL hold. Body_Knowledge is given beside the briefs, not inside them.
4. Every rule in this story SHALL be stated in terms of Bodies, capabilities, Risk and registry entries, never one device model, one Mate or one World.

### Requirement 8: A Mate Searches With Its Body

**User Story:** As a maker, I want to ask a Mate to look for something and have it work out how with its Body, so that I never have to tell it which numbers to use.

#### Acceptance Criteria

1. IN a turn, a Mate SHALL be able to start a Search, naming a Goal, one action of its own Body, and its first Search_Step. A Search SHALL start only for an action the Mate may use for itself (it gives something back and does not move the Body), that is in use, whose Risk is `none` or `low`, and that would run without a person now (Requirement 2.3) or that a person asked for in the Channel, as a proposal a person asks for may run, while the Body has no action waiting or running and no other Search. Otherwise it SHALL be refused, and the Mate told why, privately.
2. EACH use in a Search SHALL be a For_Itself use: what comes back SHALL reach the Mate alone, and nothing SHALL be posted in the Channel until the Search ends. The uses of a Search SHALL NOT be held back by `useInterval` and SHALL NOT count as Learning_Uses; the Search_Limit holds them instead.
3. WHEN every use of a Search_Step has come back, THE Dead_Reckoning_System SHALL ask the Mate, privately and with nothing posted, for its next decision. It SHALL give the Mate its Goal, the action as its Capability_Brief gives it, its Body_Knowledge, each earlier step's settings with the Mate's own note of what it saw, and what this step gave back, pictures included. The Mate SHALL answer with a note of what it saw (at most 200 characters), and either that it found the Goal, or its next Search_Step, or that it gives up.
4. WHILE a Search runs, its uses SHALL follow one another without a person and without the Channel's turn order. An action that holds the Body and then puts it back SHALL be used so that the Body is put back once, after the last use, not between uses.
5. A Search SHALL end when the Mate finds the Goal, gives up, or reaches its Search_Limit; when a use of it fails or is refused; or when the action is switched off, set Not using, or its Body is paused. Its other uses SHALL then not run.
6. WHEN a Search ends, THE Dead_Reckoning_System SHALL give the Mate one private Perception saying how it ended, in plain words, with the Goal, how many uses it made, its last note, and the picture or reading that showed the Goal when it found it. The Mate SHALL decide what to say from it like any other Perception, and MAY share that picture in its line.
7. IN its decisions and when its Search ends, a Mate SHALL be able to record Body_Facts (Requirement 3) and name a Saved_View (Requirement 5) from what its Search gave back, by the same rules, so that what it found is kept.
8. THE Mate's instructions SHALL say: when a person asks you to look for something, or you want to find something with your Body, start a Search rather than proposing one use at a time; begin with a sweep across the range you may use when you do not yet know where to look; use what you have learned about your Body to choose each next step.
9. THE device page SHALL list each Search in its Body's activity: its Goal, its Mate, how it ended and how many uses it made, with the picture that showed the Goal where there is one.
10. A Search SHALL be kept and read under its World's row-level security.
