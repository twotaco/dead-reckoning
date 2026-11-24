# Requirements Document

## Introduction

A Mate knows its Body makes every capability of a Mate's Body something the Mate understands and uses on purpose: what it is, what it can do with it, what it is for, and what limits it right now. Today a Mate is given a bare list of its senses and of the actions it may propose, and some capabilities, such as a speaker, are not shown to it at all.

The first live check of A board's voice and sense of motion, on 23 November 2026, showed what that costs. A person said a Mate's name; the Mate heard the words, took a picture to see who was there, felt itself being carried, and every one of its lines was spoken aloud. But the Mate understood none of it:

- **It did not know it had a voice.** Every Channel line was spoken automatically, and the speaker was never described to the Mate. The person in the room heard the Mate's half of a conversation with another Mate, and the Mate never once answered the person.
- **It thought it was overhearing.** What it heard reached it as "Heard, as the speech service made it out", which read like an intercepted log. It reported each phrase to another Mate as surveillance instead of answering the person who spoke to it.
- **Every picture became a post.** To see who was there it had to take a picture, and every picture posted an Outcome_Line to the Channel, so looking around was a public act.
- **Two Mates kept naming each other.** A line that names a Mate counts as addressed to it, and an addressed Perception is not held back by the Mate's Talkativeness. Two Mates that name each other in every reply never stop.
- **Speech was slow.** The time from a Mate's line to the sound was too long for a conversation in the room.

None of this is particular to one Mate, one board or one kind of part. The same gap applies to any capability: a Mate cannot use well what it does not understand. So this story is about every capability of every Body, and the speaker, the microphones and the camera are its first users.

After this story each Mate is told, for every capability of its Body, what it is, what it gives or does, what the Mate may use it for, whether the Mate can use it itself, and what limits it now: the owner's switches and settings, approval, quiet hours, ranges, how often, and whether it works. All of that comes from the capability's registry entry and the stored settings, never from code written for one device. A Mate can use an action for itself, to find something out, without posting its result. A speaker becomes an action a Mate chooses, with its own words for the people near it. Something a person says to a Mate's Body reaches the Mate as being spoken to. Another Mate naming it is a reason to listen, not an order to reply. And a spoken answer starts soon enough to be a conversation.

Replaces, from A board's voice and sense of motion: Requirement 2.1 and 2.2 (every Channel line spoken), and the wording of the Heard_Line in Requirement 5. Replaces, from Mates choose when to speak: "a line that names it" in the definition of an addressed Perception (Talkativeness and Requirement 2.1), for lines from another Mate only. Replaces, from Device cards at a glance: in Requirement 7.3, "not as an ability" for a sense that is Not_Using, which is now given to its own Mate as off (Requirement 1.4); the rest of 7.3 stays, so it is still given no reading, trigger or unreported reading of that sense, and a capability that is Not_On_Device (Requirement 7.6) stays hidden.

This story builds on, and does not redefine:

- **V2 Mates choose to move** (`.kiro/specs/v2-mates-choose-to-move/`). It owns the Action_Entry, which already says what an action does, its settings and what it gives back; the proposal, claim, run and report path; and the Outcome_Line. This story adds to what an entry says and to what the Mate is given from it.
- **A board's voice and sense of motion** (`.kiro/specs/a-board-s-voice-and-sense-of-motion/`). It owns the parts, the Speech_Service, the Speak_Action, the Speak_Switch, the Listen_Switch, the Listening_Mode and its name gate, Quiet_Hours, Keep_Audio, and the privacy of what is heard. Everything except the requirements named above stays as it is.
- **Mates choose when to speak** (`.kiro/specs/mates-choose-when-to-speak/`). It owns Perceptions, Thoughts, the Urge, Talkativeness and the Speak_Threshold.
- **Classify outcomes from post-action evidence** (`.kiro/specs/classify-outcomes-from-post-action-evidence/`). It owns how an action's outcome is judged.
- **People in the Channel** (`.kiro/specs/people-in-the-channel/`). It owns how a picture is shown in the Channel.

## Glossary

- **Capability**: One sense or action of a Device, as its registry entry describes it, on a Mate's Body.
- **Capability_Brief**: What a Mate is told about one Capability of its own Body in a turn: what it is, what it gives or does, what the Mate may use it for, whether the Mate can use it itself, and its Current_Limits.
- **Purpose**: The registry entry's plain words for what a Mate may use a Capability for, written for any World and any Mate.
- **Current_Limits**: Everything that limits a Capability now: whether it works, the owner's switch and settings, whether it needs approval, Quiet_Hours, ranges and choices, how often it may be used, and anything else stored for that Device.
- **For_Itself**: A Mate's use of an action to find something out for itself. Its result reaches only that Mate.
- **Use_Interval**: The shortest time between two For_Itself uses of one action by one Mate, given by the action's entry or, without one, a platform value.
- **Say_Aloud**: A Mate's choice to say its own words through its Body's speaker, meant for the Room. It runs as a Speak_Action.
- **Room**: The people near a Mate's Body: whoever could hear its speaker or be heard by its microphones.
- **Voice_Latency**: The time from a Mate choosing Say_Aloud to the board starting to play it.
- **Heard_Line**, **Speak_Action**, **Speech_Service**, **Speak_Switch**, **Listen_Switch**, **Listening_Mode**, **Quiet_Hours**, **Perception**, **Thought**, **Urge**, **Talkativeness**, **Speak_Threshold**, **Action_Entry**, **Outcome_Line**, **Observation**, **Live World**: As defined in A board's voice and sense of motion, Mates choose when to speak, V2 Mates choose to move and the frozen Dead Reckoning spec.

## Requirements

### Requirement 1: A Mate Understands Every Capability of Its Body

**User Story:** As a maker, I want each Mate to understand every capability its Body has, what it can do with it, and what limits it, so that it uses its Body sensibly, whatever device it lives in.

#### Acceptance Criteria

1. IN every turn, THE Dead_Reckoning_System SHALL give a Mate one Capability_Brief for each Capability of its own Body: its senses, the actions it may propose, and the actions that run on its behalf or only for the owner.
2. A Capability_Brief SHALL say, in plain words: what the Capability is; what it senses or does and what it gives back; its Purpose; whether the Mate can use it itself, only through the owner, or not at all; and its Current_Limits.
3. THE Dead_Reckoning_System SHALL build every Capability_Brief from the Capability's registry entry and the stored state and settings of that Device and Mate. It SHALL NOT hold wording or rules written for one device model, one Mate or one World.
4. WHEN a Capability cannot be used now, its Capability_Brief SHALL say so and why, in plain words: it does not work, it is off (never saying who turned it off), it is Quiet_Hours, it was used too recently, the Body is busy, or approval is needed and has not been given.
5. A Mate SHALL NOT be given a Capability_Brief for a Capability of another Mate's Body.
6. THE Capability_Briefs SHALL stay short enough that a Body with many Capabilities does not crowd out what the Mate is perceiving. The design SHALL set the budget and the order.
7. IN every turn, a Mate's Capability_Brief for each of its own Body's senses SHALL carry that sense's latest reading and how old it is, whether or not that reading woke it, and giving it SHALL NOT wake the Mate.
8. A Mate's Capability_Briefs SHALL outrank its memory, its own earlier lines and its character's picture of its Body: THE Mate SHALL treat an action whose brief has no limit ruling it out as usable even if it once could not use it, and SHALL NOT claim a capability its briefs do not list.

### Requirement 2: Each Registry Entry Says What a Capability Is For

**User Story:** As a maker adding a device, I want its registry entry to say what each capability is for, so that any Mate in it understands it without anyone writing code for that device.

#### Acceptance Criteria

1. THE Action_Entry and the sense entry of a registry Capability SHALL be able to carry a Purpose. A Capability without one SHALL be described from its summary and what it gives or does.
2. A sense entry SHALL be able to say how what it senses reaches the Mate, such as a person near the Body speaking to it, a reading of its own Body, or an event it felt. THE Dead_Reckoning_System SHALL use those words when it gives the Mate a Perception from that sense.
3. THE catalog check SHALL refuse a Purpose that is empty, longer than the design's limit, or names one World, one Mate or one household.
4. THE entries already in the registry SHALL be given a Purpose where it helps a Mate, starting with the speaker, the microphones, the cameras, the movement actions and the motion readings. Adding another device model with the same parts SHALL need no code.

### Requirement 3: A Mate Can Use an Action for Itself

**User Story:** As a maker, I want a Mate to use an action just to find something out, such as looking through its camera to check where it is, so that it acts on what it learns and the Channel only shows what it chooses to share.

#### Acceptance Criteria

1. WHEN an action gives something back (a picture, a reading or a path), THE Mate MAY use it For_Itself in any turn, within its Current_Limits.
2. A For_Itself use SHALL follow the action's own approval rule. WHERE the action needs no approval today, a For_Itself use SHALL need none.
3. THE Dead_Reckoning_System SHALL refuse a For_Itself use made less than one Use_Interval after the same Mate's last one, and SHALL tell the Mate in its next turn.
4. WHEN a For_Itself result comes back, THE Dead_Reckoning_System SHALL give it to that Mate alone, as a Perception from its own Body, and SHALL NOT post an Outcome_Line to the Channel or wake any other Mate.
5. THE Mate MAY then share what it found in the Channel with a line of its own, including a picture. THE Dead_Reckoning_System SHALL show such a picture as one the Mate's own Body took, labelled as that Mate's interpretation, as People in the Channel shows a picture.
6. An action a Mate proposes for the Channel to see SHALL work as it does today, with its Outcome_Line.
7. Whatever a For_Itself use returns SHALL be kept as the World's evidence, private to the World, like anything else its devices return.

### Requirement 4: Speaking Aloud Is the Mate's Choice

**User Story:** As a maker in the room, I want a Mate to choose when to speak aloud and what to say, so that the Room hears a Mate talking to it, not one side of a conversation it cannot see.

#### Acceptance Criteria

1. THE Dead_Reckoning_System SHALL NOT speak a Mate's Channel lines aloud. This replaces Requirement 2.1 and 2.2 of A board's voice and sense of motion.
2. A speak Capability SHALL be an action the Mate may choose, as Say_Aloud with its own words, in the same turn as a Channel line, instead of one, or with none. Its Capability_Brief SHALL say that the Room hears it and that the Mate's Channel lines are not heard in the Room.
3. A Say_Aloud SHALL need no approval: the Speak_Switch and Quiet_Hours are the owner's approval. THE Dead_Reckoning_System SHALL refuse a Say_Aloud its Current_Limits rule out, and SHALL tell the Mate in its next turn that it was not said.
4. THE Dead_Reckoning_System SHALL show each Say_Aloud in the Channel as that Mate's line, marked as said aloud, with its words, so that the Channel stays the whole record. It SHALL NOT be spoken a second time.
5. A Say_Aloud SHALL keep every rule of a Speak_Action in A board's voice and sense of motion: the Mate's own voice, the 400-character limit, no links or markup, the expiry, the deletion of its audio, its place beside the device's one open action, and how its outcome is judged.

### Requirement 5: A Mate Knows When It Was Spoken To

**User Story:** As a maker talking to a Mate, I want it to understand that I am talking to it, so that it answers me instead of reporting my words to someone else.

#### Acceptance Criteria

1. THE Dead_Reckoning_System SHALL give a Heard_Line to the Mate as a person in the Room speaking to it, in the words its sense entry gives (Requirement 2.2), with the words as the Speech_Service made them out, and SHALL say that they may be wrong. It SHALL NOT present a Heard_Line as a log, a record, a recording or something overheard.
2. THE Dead_Reckoning_System SHALL treat a Heard_Line as addressed to the Mate whose Body heard it, as it treats a member's Channel_Message to that Mate, so that its Talkativeness does not hold back its answer.
3. WHEN the Mate can Say_Aloud now, the Perception SHALL remind it that it can answer aloud.
4. THE Mate SHALL NOT be told who the person is unless something it holds says so, such as a name the person said or its memory of that member. It MAY ask.
5. Everything A board's voice and sense of motion says about who receives a Heard_Line, what is kept and what is shown SHALL stay as it is.

### Requirement 6: Another Mate Naming a Mate Is Not a Call

**User Story:** As a maker, I want two Mates that keep naming each other to stop when they have nothing new to say, so that the Channel does not run on forever.

#### Acceptance Criteria

1. A Channel line from another Mate that names a Mate SHALL reach that Mate as a Perception as it does today, and SHALL count as unprompted for its Talkativeness. This replaces "a line that names it" in Mates choose when to speak, for lines from another Mate only.
2. A member's Channel_Message, a Heard_Line and a request from the Director SHALL still count as addressed.
3. THE Dead_Reckoning_System SHALL NOT cap how many lines Mates may exchange. A conversation SHALL end because each Mate's Urge, scaled by its Talkativeness, falls below the Speak_Threshold when it has nothing new to add.
4. THE scene evals SHALL include a scene in which two Mates name each other about one event, and SHALL show that the exchange ends on its own within a few lines.

### Requirement 7: Fast Enough to Talk

**User Story:** As a maker in the room, I want a Mate's spoken answer to start soon after I speak, so that talking to it feels like a conversation.

#### Acceptance Criteria

1. THE Dead_Reckoning_System SHALL record, for each Say_Aloud, the time of each step: the Mate's choice, the audio made, the Speak_Action queued, claimed by the board, and started playing.
2. THE Dead_Reckoning_System SHALL make the audio with the fastest of the Speech_Service's voices that still sounds natural, and SHALL measure Voice_Latency before and after on the same board.
3. A board SHALL claim a waiting Speak_Action within one second of it being queued while the board is connected.
4. THE median Voice_Latency on a Live World SHALL be measured and written in the design, with a target set from that measurement (to check).

### Requirement 8: What Stays As It Is

**User Story:** As a maker, I want this to change only how a Mate understands and uses its Body, so that the parts, the privacy rules, approvals and the owner's controls stay exactly as they were built.

#### Acceptance Criteria

1. Approval, the claim, run and report path, the one open action per device, bounded movement and its limits, and how outcomes are judged SHALL work as their stories say. A Capability_Brief describes them; it does not change them.
2. THE parts of A board's voice and sense of motion, their checks, the Speak_Switch, the Listen_Switch, the Listening_Mode and its name gate, Quiet_Hours and Keep_Audio SHALL work as that story says.
3. A Heard_Line's words SHALL stay private to the Mate whose Body heard it, as that story says, except where the Mate itself says them in a Channel line or a Say_Aloud.
4. THE rules SHALL be the same for every World, Mate and device, with nothing written for one character, one World or one board.
