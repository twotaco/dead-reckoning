# Requirements Document

## Introduction

A board's voice and sense of motion gives a Mate three more ways to meet the world through its own Body: it can speak aloud, it can hear a person talking to it, and it can feel being moved. Today Moulder's Body is a Roomba, a Raspberry Pi Zero W and a small camera. Everything he says stays in the Channel, as text on a web page. He cannot hear the cottage, and he cannot tell when someone picks him up.

After this story the same board can carry a two-microphone audio HAT with a small speaker and a three-axis accelerometer. These parts belong to the board, so they belong to the same Device and the same Mate. The speaker says the Mate's Channel lines in the Mate's own voice. The microphones listen only when the owner has turned listening on and a person holds the board's button, or when the owner has also chosen to let it listen all the time. What they hear reaches the Mate as a transcript it perceives, and no recording is kept unless the owner says so. The accelerometer reports being knocked, tipped, lifted or carried, and the Mate perceives each like any other reading. The coloured lights on the board show when it is listening or speaking.

A Pi Zero W cannot make speech or understand it at a useful speed, so the World's speech service does both: it turns a line into audio and a recording into a transcript. The board plays what it is sent, records what it is told to, and reads its accelerometer and button itself.

Replaces no Dead Reckoning requirements. This story adds senses and one action to a registry entry. It does not change who approves an action, how an action is bounded or recorded, or how a Perception reaches a Mate.

This story builds on, and does not redefine:

- **V2 Mates choose to move** (`.kiro/specs/v2-mates-choose-to-move/`). It owns the Action_Entry in a registry capability, the claim, run and report path, and the Result_Observation. Speaking a line is an action on that path.
- **Mates choose when to speak** (`.kiro/specs/mates-choose-when-to-speak/`). It owns Perceptions, who receives them, and when a Mate chooses to speak. This story does not change who speaks or when. It only says a line aloud once it has been spoken.
- **Tuya devices through the gateway** (`.kiro/specs/tuya-devices-through-the-gateway/`). It owns the Control_Switch (`owner_enabled`) and the rule that a capability marked `sensitive` starts off.
- **Tidy device cards** and **Device cards at a glance** (`.kiro/specs/tidy-device-cards/`, `.kiro/specs/device-cards-at-a-glance/`). They own what a card shows and the grouping of senses; the new capabilities are shown as they show any others.
- **Safe return home** and **Bounded movement from Mates**. The board's USB port stays with the Roomba; nothing here touches movement.

First hardware, from `docs/devices/respeaker-2mic-hat-v2-on-pi-zero-w.md`: a ReSpeaker 2-Mics Pi HAT V2.0, a Grove ADXL345 accelerometer on the HAT's I2C socket, and a 3 W speaker, all on Moulder's Pi Zero W. The parts arrive on 21 November 2026 and none is installed yet, so every hardware fact is "to check" until the owner's live check (task 7).

## Glossary

- **Board**: A controller such as Moulder's Raspberry Pi Zero W, running the Animates device agent (`packages/device-agent/animates_agent.py`).
- **Voice_Part**: The ReSpeaker 2-Mics HAT as the registry describes it: the speaker, the two microphones, the button and the coloured lights.
- **Motion_Part**: The accelerometer, a registry model of its own on the board's I2C bus.
- **Speech_Service**: The World's service that turns text into audio (Synthesis) and a short recording into text (Transcription). The board never does either.
- **Spoken_Line**: A line a Mate posted in the Channel, as it is said aloud by the Mate's board.
- **Speak_Action**: The action the board runs to play one Spoken_Line. It is an action in the sense of V2 Mates choose to move, with an Action_Entry, and it is not proposed by the Mate or approved by a person: the Mate's line is the request, and the owner's switch and quiet hours are the approval.
- **Speak_Switch**: The Control_Switch on the speak capability.
- **Listen_Switch**: The Control_Switch on the listen capability. It starts off.
- **Listening_Mode**: The owner's choice, once the Listen_Switch is on, of `button` (the default) or `always`.
- **Hold_To_Talk**: Listening while a person holds the board's button.
- **Heard_Line**: The transcript of one recording, delivered to the Mate as a Perception of kind `told`.
- **Quiet_Hours**: A daily span in the World's time zone in which a board does not speak.
- **Motion_Event**: A `knocked`, `tipped`, `lifted` or `carried` report from the Motion_Part.
- **Control_Switch**, **Action_Entry**, **Action_Record**, **Perception**, **Observation**, **Live World**: As defined in the Tuya, V2 Mates choose to move, Mates choose when to speak, and frozen Dead Reckoning specs.

## Requirements

### Requirement 1: The Parts Are Registry Entries on the Same Body

**User Story:** As a maker, I want the speaker, microphones, lights and accelerometer to be registry entries on my board, so that the Mate in that board hears, speaks and feels through its own Body and nothing is written for one device.

#### Acceptance Criteria

1. THE registry SHALL have a Device Model for the Voice_Part and one for the Motion_Part, each describing its capabilities, how a board finds it, and the owner-facing notes.
2. THE Voice_Part SHALL declare these capabilities: speak (a physical action), listen (a sense that gives transcripts), button (a reading that wakes no one), and lights (a physical action for the owner's Try it only).
3. THE Motion_Part SHALL declare four event senses: knocked, tipped, lifted and carried.
4. WHEN a board reports one of these parts, THE existing part-matching path SHALL attach it to the same Device and the same Mate as the board's other parts, and SHALL NOT create a second Device or a second Mate.
5. THE Voice_Part's listen capability SHALL be marked `sensitive`, so that it starts off as the lock's unlock does.
6. EACH capability SHALL have its own check, defined in Requirement 9, and SHALL show as working only after its own check passes.
7. THE two Device Models SHALL hold no secret, no household detail and no wording specific to one World, and SHALL need no code to add another board with the same parts.
8. WHERE an Action_Entry says it is not for a Mate, THE Channel SHALL NOT give that action to the Mate, and THE owner's Try it SHALL still offer it. THE lights capability SHALL use this.

### Requirement 2: A Mate's Lines Are Spoken Aloud

**User Story:** As a maker standing in the room, I want Moulder to say his lines out loud in his own voice, so that the Mate in the board feels present and I can follow the Channel without a screen.

#### Acceptance Criteria

1. WHEN a Mate posts a line to the Channel and its Body has a working speak capability that the Speak_Switch allows, THE Dead_Reckoning_System SHALL make that line a Speak_Action for that Mate's own board.
2. THE Dead_Reckoning_System SHALL speak only a Mate's own lines, on that Mate's own board. A line from a member, the Director or a card SHALL NOT be spoken, and a Mate without a speaker SHALL NOT be spoken for.
3. THE Dead_Reckoning_System SHALL ask the Speech_Service for the audio, in the voice set for that Mate, and SHALL queue the Speak_Action only after the audio exists.
4. THE Mate's voice SHALL be a setting of the Mate. WHERE it has none, a platform default SHALL be used.
5. WHEN a line is longer than 400 characters, THE Dead_Reckoning_System SHALL speak up to the last sentence end within 400 characters and SHALL NOT speak the rest. The Channel SHALL keep the whole line.
6. THE Dead_Reckoning_System SHALL NOT speak links, markup or a line with no words in it.
7. THE Speak_Action SHALL expire ten minutes after it is queued. A line that has not been played by then SHALL NOT be played later.
8. THE audio SHALL be kept in the World's private storage only until the Speak_Action finishes or expires, and SHALL then be deleted.
9. A Speak_Action SHALL NOT count as the device's one open action. A Mate's line SHALL queue while the Roomba is running, and a run SHALL NOT be refused because a line is waiting.
10. WHEN a Speak_Action finishes, THE Dead_Reckoning_System SHALL record it as an Action_Record with the outcome the board reported, and SHALL NOT post an Outcome_Line to the Channel and SHALL NOT wake the Mate. A failed line SHALL show on the device's card.
11. THE board SHALL NOT report a spoken line as heard by anyone. Its outcome SHALL say only that the board played the audio, or why it did not.

### Requirement 3: The Owner Controls Speaking

**User Story:** As an owner, I want to turn speaking off or give a board quiet hours, so that a Mate never speaks when I do not want it to.

#### Acceptance Criteria

1. THE Speak_Switch SHALL turn speaking on or off for one board. WHILE it is off, THE Dead_Reckoning_System SHALL queue no Speak_Action and SHALL ask the Speech_Service for nothing.
2. THE owner SHALL be able to set Quiet_Hours for a board, as a start time and an end time that may cross midnight, in the World's time zone.
3. DURING Quiet_Hours, THE Dead_Reckoning_System SHALL queue no Speak_Action and SHALL ask the Speech_Service for nothing. A line posted then SHALL NOT be spoken afterwards.
4. THE owner SHALL be able to set a Mate's voice from a short list the Speech_Service offers.
5. THE Speak_Switch, Quiet_Hours and voice SHALL be settable only by the World's owner, and SHALL change nothing in another World.
6. WHEN the owner turns the Speak_Switch off, THE Dead_Reckoning_System SHALL cancel Speak_Actions that are queued and have not been claimed, and SHALL tell the board to stop one that is playing.
7. THE owner's changes SHALL take effect within one minute on the board and at once on the server.

### Requirement 4: The Microphones Listen Only When Allowed

**User Story:** As an owner, I want the microphones to listen only when I have allowed it and only when a person asks, so that nothing in my house is recorded by surprise.

#### Acceptance Criteria

1. WHILE the Listen_Switch is off, THE board SHALL NOT open the microphones, and THE Dead_Reckoning_System SHALL NOT accept audio from the board. It SHALL start off.
2. WHEN the Listen_Switch is on and the Listening_Mode is `button`, THE board SHALL record only while a person holds the board's button, and SHALL stop when it is released.
3. WHEN the Listen_Switch is on and the Listening_Mode is `always`, THE board SHALL listen for speech and record each phrase it finds, AND THE Dead_Reckoning_System SHALL pass a phrase to the Mate only when its transcript names that Mate, the way a person wakes a speaker by its name; a phrase that does not name it SHALL make no Observation and SHALL be kept nowhere. The Listening_Mode SHALL start as `button`, and `always` SHALL be a separate choice the owner makes.
4. A recording SHALL be at most 15 seconds. WHEN it reaches the limit, THE board SHALL stop it, send it, and begin a new one only after a new button press (in `button`) or at the next phrase (in `always`).
5. THE board SHALL NOT record while it is playing a Speak_Action or for one second afterwards, so a Mate does not hear its own voice.
6. THE Dead_Reckoning_System SHALL accept a recording only from a board whose Listen_Switch is on at that moment, only up to a stated size, and only in the format the board is told to send.
7. WHEN the owner turns the Listen_Switch off, THE board SHALL stop listening within one minute and SHALL discard a recording that is not yet sent.
8. THE card SHALL show whether listening is on, and in which mode.

### Requirement 5: What Is Heard Reaches the Mate as a Transcript

**User Story:** As a follower of a World, I want a Mate to hear a person speak to it as words it can think about, so that I can talk to Moulder and he answers from what he heard.

#### Acceptance Criteria

1. WHEN a recording arrives, THE Dead_Reckoning_System SHALL ask the Speech_Service for its transcript and SHALL make the transcript an Observation from the Mate's own device, with the capability `respeaker.microphone.transcript`, its time, and its length in seconds.
2. THE Heard_Line SHALL reach only the Mate whose Body heard it, as a Perception of kind `told`, by the existing reading path. Other Mates SHALL learn of it only if the Mate says it in the Channel.
3. WHEN the transcript is empty or the Speech_Service finds no speech, THE Dead_Reckoning_System SHALL make no Observation and SHALL wake no Mate.
4. THE Dead_Reckoning_System SHALL NOT keep the audio. It SHALL hold it in memory only while it is transcribed, and SHALL write it to no file or storage, unless the owner has turned on Keep_Audio for that board.
5. WHERE Keep_Audio is on, THE audio SHALL be stored in the World's private storage as media of kind `audio`, linked to the Observation, with the same access rules as a picture. Keep_Audio SHALL start off and SHALL be separate from the Listen_Switch.
6. THE transcript SHALL be labelled in the Observation as made by the Speech_Service, as the picture's note is labelled as interpretation, and SHALL NOT be stated as what the person certainly said.
7. WHEN the Speech_Service fails, THE recording SHALL be dropped and an error SHALL be logged without its text. THE Dead_Reckoning_System SHALL NOT make a transcript up.
8. THE Mate SHALL perceive a Heard_Line as something it heard through its Body, and SHALL be able to answer it in the Channel like any other Perception.

### Requirement 6: Being Moved Is a Reading

**User Story:** As a maker, I want a Mate to notice being knocked, tipped, lifted or carried, so that picking up the Roomba is something that happens to Moulder.

#### Acceptance Criteria

1. THE board SHALL read the Motion_Part and report a Motion_Event as an Observation with the capability for that event, its time, and the measured peak acceleration and duration.
2. A `knocked` event SHALL mean a short spike above the board's threshold. A `tipped` event SHALL mean the board's orientation changed by more than 45 degrees and stayed so for one second. A `lifted` event SHALL mean a sustained change in vertical acceleration while it stays level. A `carried` event SHALL mean motion with changing acceleration for at least three seconds.
3. THE four capabilities SHALL declare an event trigger, on unless the owner turns it off, as the registry's other event triggers are.
4. THE board SHALL send at most one Motion_Event of each kind every ten seconds.
5. THE board SHALL send no Motion_Event while its own Roomba is moving, while a Speak_Action is playing, or for three seconds after either, since its own motion and sound shake the board. It SHALL send nothing in their place.
6. THE board SHALL report only what it measured. It SHALL NOT report a Motion_Event it did not measure, and SHALL NOT say who moved the board.
7. WHERE the Motion_Part is not found, THE board SHALL report no Motion_Events, and its capabilities SHALL show as not working.

### Requirement 7: The Lights Show What the Board Is Doing

**User Story:** As an owner, I want the board's lights to show when it is listening or speaking, so that I can see at a glance whether it can hear me.

#### Acceptance Criteria

1. WHILE the microphones are recording, THE lights SHALL show one colour. WHILE a Speak_Action is playing, THE lights SHALL show another. OTHERWISE THEY SHALL be off.
2. THE lights SHALL show recording whenever the microphones are open, with no other setting, and SHALL NOT be turned off by a setting while listening is on.
3. THE owner's Try it SHALL be able to show each colour for a few seconds, so the owner can check the lights.
4. A Mate SHALL NOT be given the lights as an action (Requirement 1.8).

### Requirement 8: Honest About Limits and Failures

**User Story:** As a maker, I want these new parts to fail in plain sight and to leave the Roomba working, so that nothing a judge sees is invented and nothing breaks.

#### Acceptance Criteria

1. WHEN a part is missing or fails, THE rest of the board SHALL keep working, including the Roomba's control, Safe Return Home and the camera.
2. WHEN the Speech_Service is slow or fails, THE Channel SHALL be unaffected. A line SHALL be posted whether or not it is spoken, and a failed or late Speak_Action SHALL simply not be played.
3. THE board SHALL report a Speak_Action as `not_sent` with a plain reason when the speaker is missing or the audio could not be fetched, and as `sent` with outcome `successful` only when the player exited without error.
4. THE Dead_Reckoning_System SHALL NOT claim a person heard a line, and SHALL NOT claim a transcript is exact.
5. THE Mates SHALL be given only what the registry entry says: the speak capability's words, that a heard line may be wrong, and that a motion report is a measurement of the board, not a cause.
6. THE Dead_Reckoning_System SHALL keep no audio, transcript or speech text in a log.

### Requirement 9: Each Capability Has Its Own Check

**User Story:** As an owner, I want to see each part work on its own, so that I know the speaker, the microphones, the lights and the accelerometer are really there.

#### Acceptance Criteria

1. THE speak capability's check SHALL play a short fixed sound and SHALL pass only when the player exits without error. A pass SHALL say it played, not that it was heard.
2. THE listen capability's check SHALL open the microphones for one second and SHALL pass only when audio frames were read. It SHALL run only while the Listen_Switch is on, and SHALL otherwise report "turned off by the owner" and change nothing.
3. THE button capability's check SHALL pass only when the board's button can be read.
4. THE lights capability's check SHALL set a colour, and SHALL pass when the write succeeds. It SHALL say it was sent to the lights, not that a colour was seen.
5. THE Motion_Part's checks SHALL read the accelerometer and pass only when the reading's total acceleration is near one g while the board is still.
6. THE owner SHALL be able to run each check with Check now, and the lights with Try it, through the existing path.
7. A check that cannot reach the board at all SHALL change nothing, as in Tidy device cards.

### Requirement 10: What Stays As It Is

**User Story:** As an owner of a working World, I want nothing I use today to change.

#### Acceptance Criteria

1. THE approval path, the one-open-action rule for every action but a Speak_Action, the command ledger, bounded movement, Safe Return Home, the Gateway and every row-level security policy SHALL be unchanged.
2. A board with no Voice_Part or Motion_Part SHALL behave as it does today, and no Mate SHALL be spoken for or asked to hear without one.
3. THE existing tests of those behaviours SHALL pass unchanged.
4. THE existing Daily Episode voices (`packages/episodes/src/voice.ts`) SHALL be unchanged.
