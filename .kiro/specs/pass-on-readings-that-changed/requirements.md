# Requirements Document

## Introduction

This story passes a device's reading on to the Mates only when the reading says something new. A smoke alarm that reads "normal" every two hours, a plug that is still on, or a room that is still warm says nothing new, and the Mates should not be told that it does.

Found on the cottage World on 28 November 2026. Every two hours its smoke alarm posted a Card: "Smoke sensor status: normal. The device's own time was not available. The alarm state changed." Nothing had changed. Three things cause it:

1. **A routine reading fires a trigger.** For a State, the Gateway resends an unchanged value once per routine interval, so a quiet device still shows it is being read (Tuya devices through the gateway, Requirement 4.5). That is right for the device's page. But the alarm state's registry entry declares an `event` trigger, and an event trigger fires on every reading, whatever its value. A plug's or light's power reading has the same entry, so it fires on every routine reading too.
2. **The Card says something that did not happen.** The Card ends with the trigger's fixed sentence, "The alarm state changed.", on every reading, so the Mates are told the alarm did something. The note that the device's own time was not available makes the line longer and tells a reader nothing.
3. **The readings that matter are passed on to no one.** The alarm's smoke level, battery state and battery percentage have no trigger. If smoke rose or the battery ran low, no Mate would be told.

Tuya devices through the gateway, Requirement 8.2, already asks for the alarm state to be passed on "when it changes to an alarm". This story makes the platform able to do that for any device, and corrects the registry entries that need it.

After this story:

- A reading about how things are (a State) is passed on when it enters the condition its trigger watches, and once more when it leaves it. While it stays the same, it is passed on to no one.
- A trigger can watch for named values, such as "alarm" or "low", as well as for numbers above or below a limit.
- A Card says what the reading is and why it was posted, in words that are true of that reading.
- The owner can see each of a device's triggers in the device page's Advanced section, turn one off, and change its limits or values.
- A smoke alarm tells the World when it reports an alarm, any smoke, or a low battery, and is otherwise quiet.

Readings that change for their own sake, such as temperature and humidity, stay as they are: their threshold triggers pass a reading on when it goes outside the range, and the device page shows every reading.

Replaces no Dead Reckoning requirements. It builds the owner's half of Dead Reckoning Requirement 22.13 ("a World's owner SHALL be able to adjust Triggers and thresholds") for a device's triggers, as written. The Dead Reckoning glossary's Trigger ("an event … or a reading crossing a threshold") still holds: this story makes "crossing" mean what it says.

This story builds on, and does not redefine:

- **Tuya devices through the gateway** (`.kiro/specs/tuya-devices-through-the-gateway/`). It owns State, Event, the routine reading (Requirement 4.5), the old reading that is passed on to no one (Requirement 4.7), when a Reading is passed on (Requirement 4.8, which this story makes exact without changing its words), the smoke alarm's registry entry and its "no safety claim" rule (Requirement 8.7). This story changes nothing the Gateway sends.
- **Mates choose when to speak** (`.kiro/specs/mates-choose-when-to-speak/`). It owns Perceptions and what a Mate does with one. This story changes only which readings become Perceptions and Cards, and their words.
- **A quiet channel** (`.kiro/specs/a-quiet-channel/`). It owns how a Card is shown in the Channel and on the device's feed.
- **Tidy device cards** (`.kiro/specs/tidy-device-cards/`). A Hidden_Sense is given to no Mate, so its triggers never fire.

## Scope

This story includes:

- when a State's trigger fires, for every device, however it is connected;
- a trigger that watches for named values;
- the words of a Card posted for a trigger;
- the owner seeing and changing a device's triggers on its page;
- correcting the registry entries whose States declare an `event` trigger, and adding triggers to a smoke alarm's readings.

This story excludes:

- any change to the Gateway, a board agent, or what or how often a device reports. The routine reading stays;
- any change to Events (`reports: "event"`, a board's knock or tip, a camera's motion): each occurrence still fires;
- a robot's state reading. Its board sends one only when something happens (stuck, an error, bin full, back on the dock), so it fires every time, as now. It stays a State, so its Mate is still told its latest battery and phase (A Mate knows its Body, Requirement 1.7), and its trigger says the device sends it only when something happens (Requirement 2.5);
- reminders while a reading stays in its condition, such as a low battery repeated each day;
- alerts that reach a person outside Animates (Complete approvals and mobile alerting);
- an agent changing triggers through the Animates MCP;
- any safety claim from a reading.

## Glossary

- **Trigger**: A registry entry's declaration that a capability's reading is passed on, with the owner's changes to it. As in the Dead Reckoning glossary, which calls this waking the World.
- **Passed_On**: What happens to a reading when its Trigger fires, as it does today: the reading goes to the Mate whose Body the device is, as a Perception, or, for a device that is no Mate's Body, into the Channel as a Card that every Mate perceives. Each Mate then decides for itself, through its own turn, whether and how to answer (Mates choose when to speak). A reading whose Trigger does not fire is stored and shown on the device page, and is Passed_On to no one. Whether a Trigger fires is decided by comparing values, with no model call.
- **Event_Trigger**: A Trigger of kind `event`. It fires on every reading of its capability.
- **Threshold_Trigger**: A Trigger of kind `threshold`, with a `below` limit, an `above` limit, or both.
- **Value_Trigger**: A Trigger that names the values it watches for, such as `alarm` or `low`. A Value_Trigger that names no values watches for any change.
- **Watched_Condition**: What a Trigger watches for: a value outside a Threshold_Trigger's limits, or one of a Value_Trigger's named values.
- **State_Capability**: A read capability whose reading says how things are now, such as an alarm state, a battery level, a power state or a temperature. A capability whose definition says `reports: "event"`, or a board's or camera's event, is not a State_Capability.
- **Previous_Reading**: The last reading of the same State_Capability on the same installed device that the platform judged against its Trigger: while the Trigger was on, and since the owner last changed it. The platform records, for it, whether it was in the Watched_Condition and its value. An old reading, or one that arrives after a newer one was judged, is not judged.
- **Entering**: A reading that is in the Watched_Condition when its Previous_Reading was not, or that has no Previous_Reading.
- **Leaving**: A reading that is not in the Watched_Condition when its Previous_Reading was.
- **Trigger_Settings**: The owner's changes to one installed device's Triggers, kept for that device.
- **Card**, **Perception**, **State**, **Event**, **Routine reading**, **Device page**, **Owner**: As defined in Mates choose when to speak, Tuya devices through the gateway, A quiet channel and Tidy device cards.

## Requirements

### Requirement 1: A State is passed on when it changes, not when it repeats

**User Story:** As an owner, I want a device's reading to be passed on only when it says something new, so that the Mates are not told about a smoke alarm that is still quiet.

#### Acceptance Criteria

1. WHEN a reading of a State_Capability with a Threshold_Trigger or a Value_Trigger is Entering, THE Dead_Reckoning_System SHALL fire its Trigger.
2. WHEN such a reading is Leaving, THE Dead_Reckoning_System SHALL fire its Trigger once, and the Card or Perception SHALL say the reading is back within its range, or no longer one of the watched values.
3. WHEN such a reading is neither Entering nor Leaving, THE Dead_Reckoning_System SHALL NOT fire its Trigger. A Routine reading that repeats the Previous_Reading's value SHALL therefore be Passed_On to no one.
4. WHEN a State_Capability has no Previous_Reading, such as the first reading after a device is added or after the owner changes its Trigger, THE Dead_Reckoning_System SHALL fire its Trigger only if the reading is in the Watched_Condition.
5. THE Dead_Reckoning_System SHALL compare a reading with the Previous_Reading it has recorded, not with what a Gateway or board remembers, so a Gateway or board that restarts and resends every value is Passed_On to no one.
6. A reading Passed_On to no one because it is old (Tuya devices through the gateway, Requirement 4.7), or because it arrived after a newer reading was judged, SHALL still be stored, and SHALL NOT become the Previous_Reading.
7. THE rules in this requirement SHALL apply to every device, however it is connected, and SHALL NOT name a device model or a protocol.
8. THE Dead_Reckoning_System SHALL fire an Event_Trigger on every reading of its capability, as it does now.
9. THE reading SHALL be stored and shown on the device page whether or not its Trigger fires, as now.

### Requirement 2: A trigger can watch for named values

**User Story:** As an owner, I want a device to tell the World when its alarm sounds or its battery is low, so that a reading in words can be passed on as a number can.

#### Acceptance Criteria

1. A registry entry SHALL be able to declare a Value_Trigger on a read capability, with the values it watches for and a short summary of what it watches for.
2. A reading SHALL be in a Value_Trigger's Watched_Condition when its value equals one of the named values. Values SHALL be compared as text, ignoring case and surrounding spaces.
3. WHEN a Value_Trigger names no values, THE Dead_Reckoning_System SHALL fire it whenever a reading's value differs from the Previous_Reading's, and SHALL NOT fire it for the first reading.
4. A registry entry SHALL NOT declare an Event_Trigger on a State_Capability, except as Requirement 2.5 allows. THE registry's checks SHALL refuse an entry that does.
5. An Event_Trigger MAY be declared on a State_Capability whose device sends a reading only when something happens, when the trigger itself says so. THE registry's checks SHALL accept it only with that statement. (Owner, 28 November 2026: chosen for a robot's state reading, so its Mate keeps being told its latest state.)

### Requirement 3: A Card says what is true of its reading

**User Story:** As a Mate in the Channel, I want a device's Card to say what it read and why it was posted, so that I don't believe something happened that did not.

#### Acceptance Criteria

1. A Card posted for a fired Trigger SHALL say the reading and the reason it fired, put together by code from the reading's value and the Trigger, with no model call, as the Card's words are today: for example "Smoke sensor value: 12. That is above 0.", "Smoke sensor status: alarm. The alarm is sounding." or "Smoke sensor status: normal. The alarm stopped."
2. A Card for a Threshold_Trigger or a Value_Trigger SHALL NOT end with a fixed sentence that claims a change, and SHALL NOT say a change happened when the value did not change.
3. A Card SHALL NOT repeat, in its words, that the device's own time was not available. The reading's age SHALL still be shown on the device page, and given to the Mates, as Tuya devices through the gateway, Requirement 4.6, asks.
4. THE Card SHALL make no safety claim (Tuya devices through the gateway, Requirement 8.7).
5. A reading from a Mate's own Body SHALL reach that Mate as a Perception in the words it is given now. Mates choose when to speak owns those words, and this story does not change them.

### Requirement 4: The owner sees and changes a device's triggers

**User Story:** As an owner, I want to see what makes each device tell the World, and change it, so that I can choose which of its readings are passed on without asking anyone.

#### Acceptance Criteria

1. THE device page's Advanced section SHALL have a "When it tells the World" part, beside the Safety limits, that lists each capability of the device with a Trigger: its name, what it watches for in plain words, and whether it is on.
2. WHILE the owner has changed none of a device's Triggers, THE part SHALL show one line saying it uses the registry's settings, and a "Change" button for the owner, as the Safety limits do.
3. THE owner SHALL be able to turn each Trigger off and on, change a Threshold_Trigger's limits, and change a Value_Trigger's values, choosing from the values the registry entry lists for that capability where it lists them.
4. THE owner's changes SHALL be kept as that device's Trigger_Settings, SHALL take effect for the next reading, and SHALL be shown with the registry's default beside each one.
5. THE owner SHALL be able to put a Trigger back to the registry's default.
6. WHEN the owner saves a limit that is not a number, a lower limit that is not under the upper one, or a value that is not among the registry's listed values for that capability, THE page SHALL say so and SHALL NOT save it.
7. ONLY the World's owner SHALL be able to change Trigger_Settings. Other members SHALL see the part and SHALL NOT see the Change button.
8. A Trigger the owner turned off SHALL fire for no reading, as now.
9. WHEN the owner changes a Trigger, turns it on, or puts it back to the default, THE next reading SHALL be judged as one with no Previous_Reading.

### Requirement 5: The registry entries that need it are corrected

**User Story:** As an owner with a smoke alarm, a plug or a light, I want each one's readings passed on only when they say something new, so that the World hears about smoke, a low battery or a light switched off, and nothing else.

#### Acceptance Criteria

1. A smoke alarm's registry entry SHALL declare:
   - on its alarm state, a Value_Trigger watching for `alarm`;
   - on its smoke level, a Threshold_Trigger above 0;
   - on its battery state, a Value_Trigger watching for `low`;
   - on its battery percentage, a Threshold_Trigger below 20.
2. A plug's or light's power reading SHALL declare a Value_Trigger that names no values, so it is Passed_On when the power goes on or off and not on a routine reading.
3. EVERY other registry entry that declares an Event_Trigger on a State_Capability SHALL be corrected in the same way. A capability whose device sends a reading only when something happens, such as a board's knock, a camera's motion or what a board heard, is an Event, and its entry SHALL say so. A robot's state reading is handled by Requirement 2.5.
4. THE correction SHALL reach the devices already installed, and SHALL keep each device's Trigger_Settings, except a setting that no longer applies to its corrected Trigger, which SHALL be dropped.

### Requirement 6: It is proved on the real World

**User Story:** As the owner, I want to watch the cottage World after the deploy and see that routine readings no longer reach the Mates while changes still do, so that I know the claim is true.

#### Acceptance Criteria

1. Tests SHALL cover: an unchanged Routine reading is Passed_On to no one; Entering and Leaving each fire once; a first reading fires only in the Watched_Condition; a Gateway restart that resends every value is Passed_On to no one; a Value_Trigger with named values and one with none; an Event_Trigger still fires on every reading; the Card's words for each case; the owner's changes and their checks; and the registry's refusal of an Event_Trigger on a State_Capability.
2. AFTER the deploy, the owner SHALL read a day of the live World's Channel and confirm that no Card was posted for a smoke alarm reading "normal" with no smoke and a high battery.
3. THE live check SHALL confirm, with the owner present, that a plug or light switched by hand posts one Card for the change, and none for the routine readings that follow.
4. THE live check SHALL NOT set off a smoke alarm. An alarm, smoke or low-battery Card SHALL be shown by the tests, and by the owner adding the battery's current value (such as `high`) to the battery state's watched values: the next reading SHALL post one Card. After the owner puts it back to the default, the next reading SHALL post none.
5. THESE checks SHALL be observations only. Nothing in this story SHALL limit how often the Channel has lines, or how often a Mate speaks: a Mate that is passed a reading still decides for itself whether to say anything.
