# Requirements Document

## Introduction

Steer Gateway Cameras lets a Mate turn a camera that can pan and tilt to look somewhere, and lets the owner decide where it may look. Today the camera protocol of the Home Gateway declares a `pan-tilt` feature so a model can say it has one, and the Gateway has no code behind it: a camera's Mate can only see what is already in frame.

After this story the owner saves named views of a camera, such as "the gate" or "the deck", and a Mate asks for a view by name. The camera turns there, the Gateway reads where it now points and takes a still from the new view, and after the time the Mate asked for it turns back to where it was just before. Free pan and tilt, to a position given as numbers, is a separate capability that stays off until the owner turns it on, and then only inside a range the owner sets. Both go through the existing proposal, approval and command-ledger path, so a look needs approval whenever any other physical action would.

Three facts shape the rest:

- **A command is not an outcome.** A camera that accepts a move may not have moved, or may have stopped short. The Gateway reads the camera's position before and after each move, and the outcome is judged by the one shared outcome classifier from that reading, never by the camera's acknowledgment and never by camera code.
- **Cameras move on their own.** A camera may run its maker's patrol or motion tracking, which moves it between looks. So the camera returns to the position read just before the move, not to a remembered one, and a look asked for while the camera moves on its own holds only until its next move of its own. The card says so.
- **Presets belong to the maker's app.** A camera's own presets are often what its patrol uses. Animates reads them and offers them as views, and never writes, changes or deletes one.

The first device and the acceptance proof is the TP-Link Tapo C520WS. On 19 November 2026 it was checked by hand from the Gateway computer: it offers absolute, relative and continuous pan and tilt over its local control protocol, in generic spaces from -1 to 1 on each axis, up to 8 presets with none saved, no home position and no zoom. Both test moves were accepted and the position it reported changed as asked, while the owner watched (`artifacts/capability-manifest/tapo-c520ws.json`). Its tilt read -1 throughout, and an earlier test on 4 November saw tilt commands accepted with no movement, so whether its tilt moves is still unproven.

Replaces nothing in the frozen Dead Reckoning spec. It changes two requirements of other stories, each in place, as `tasks.md` says:

- **Home Gateway Requirement 5.2** says the Gateway sends no movement command. Requirements 1 and 7 below make an exception for an approved look and the turn back after it, and 5.2 is edited in place, in this spec's pull request, to say so.
- **Classify outcomes from post-action evidence Requirements 2 and 5** already give an Expectation the `matches` form, with values from the command's settings (`"{setting}"`) and a tolerance, and let a matching reading win. Requirement 8 below needs three things more: a device's own before-and-after report whose value is a reading of named fields (a pan and a tilt), the action's picture cited beside the reading that decided it, and the reason "it already showed that before the command". Those are added to that spec in place, by task 1, so the classifier stays the one place that judges outcomes.

It builds on, and does not redefine:

- **Home Gateway**: a Gateway belongs to a World, is never a device or a Mate, keeps every Device_Login on its own computer, and reaches a Network_Camera with the `rtsp-onvif` Connection_Protocol (stills and motion events).
- **Tuya devices through the Gateway**: the Gateway claims and runs approved actions for its own devices, one at a time per device, and a restart never sends a claimed action again. The Control_Switch and the Sensitive_Control are used as they are.
- **Tapo plugs and lights through the Gateway**: a driver may take the claimed action's id and send a Result_Observation that names it.
- **V2 Mates choose to move**: a physical action's Action_Entry gives a Mate its label, settings and result, its settings are checked in the database, and a Result_Observation is linked to the action it answers.
- **Classify outcomes from post-action evidence**: one pure classifier decides every action's outcome from the command status, the Device_Answer, the action's Expectation and the fresh Evidence_Items, and stores the Observations it cites. This story's outcome is judged by it. That story must be merged before this one is built.
- **Tidy device cards** and **Device cards at a glance**: a passing check marks a capability working and a failing one not working, a check that could not reach the device changes nothing, and each device has a card and a device page.
- **Device actions**: a physical action is proposed, approved, claimed once, run and reported, with one open action per device. Approval follows the rules that exist today (Ask while a World is setting up or the action is untested; on its own in a Live World inside its hours once tested). This story changes none of them.

**Changed after the first live try (23 November 2026).** The owner plugged in a new camera and could test nothing for 30 minutes: the first still waited a whole routine interval, a Look needed a Saved_View, a view needed a still, and Free_Look needed its switch and an Owner_Range before even the owner could try it. Requirement 12 makes testing a camera a ladder, simplest first: take a picture, turn and come back, then look at a view. Free_Look's switch and range now limit Mates, not the owner's own Try it.

**Changed again on 24 November 2026.** A Mate asked to look around and was refused because no Owner_Range was set, which the owner had no way to know. With no Owner_Range saved, Free_Look now takes the whole range the camera can turn; the owner saves a range only to narrow it (Requirement 4.5).

Out of scope, and kept for later: pausing the maker's patrol while a Mate is looking, where a camera allows it; a Mate ending a look early; zoom; writing presets to a camera; relative moves ("a bit to the left"); steering a camera reached by a board rather than a Gateway; and measuring how many degrees a camera's generic numbers cover.

## Glossary

- **Gateway**, **Gateway_Computer**, **Gateway_Device**, **Network_Camera**, **Connection_Protocol**, **Protocol_Feature**, **Protocol_Setting**, **Device_Login**, **Still**, **Routine_Still**, **Device_Card**: as in Home Gateway.
- **Control_Switch**, **Sensitive_Control**, **Claim**: as in Tuya devices through the Gateway.
- **Action_Entry**, **Action_Setting**, **Action_Label**, **Result_Observation**, **Outcome_Line**: as in V2 Mates choose to move.
- **Expectation**, **Evidence_Item**, **Device_Answer**, **Classification**: as in Classify outcomes from post-action evidence.
- **Device_Page**: a device's page, opened from its Device_Card, as in Device cards at a glance.
- **Pan_Tilt_Camera**: a Network_Camera whose registry entry maps the `pan-tilt` Protocol_Feature.
- **Position**: where a Pan_Tilt_Camera points, as the pan and tilt numbers it reports in its own generic space.
- **Camera_Preset**: a Position the camera itself stores, made in its maker's app, with the camera's own token and name.
- **Saved_View**: a named Position of one device, saved by the owner from a Still or taken from a Camera_Preset.
- **Look**: the action of turning a Pan_Tilt_Camera to a Saved_View, taking a Still there, holding for the time asked, and turning back.
- **Free_Look**: the action of turning a Pan_Tilt_Camera to a Position given as numbers, then the same Still, hold and return as a Look.
- **Owner_Range**: the smallest and largest pan and tilt the owner allows for Free_Look on one device.
- **Hold**: how long the camera stays at the Position a Look or Free_Look turned it to, in seconds, as the action asked.
- **Return_Position**: the Position the Gateway read just before the first move of a Look or Free_Look.
- **Own_Move**: a change of Position the Gateway did not make, such as the maker's patrol, motion tracking, or someone using the maker's app.
- **Position_Tolerance**: how far a Position read back may be from the one asked for and still count as the same, given per model in the registry.

## Requirements

### Requirement 1: The camera protocol can turn a camera

**User Story:** As an owner of a camera that can pan and tilt, I want my home computer to be able to turn it, so that a Mate can look somewhere other than where it happens to point.

#### Acceptance Criteria

1. THE `rtsp-onvif` Connection_Protocol SHALL declare three Protocol_Features for turning a camera: `pan-tilt` (an action: turn to a Saved_View), `free-pan-tilt` (an action: turn to a Position given as numbers) and `position` (a reading: where it points). It SHALL declare Protocol_Settings for how often the Position is read, how often a routine Position is sent, the longest a move may take, the settle time after a move, and the longest Hold, each with a stated default, and SHALL hold no household value.
2. THE Gateway SHALL turn a camera only through its local control protocol on the home network, signed in with the Device_Login it already holds for that camera, and SHALL need no new Connection_Field.
3. THE Gateway SHALL send a camera a movement command only to run a Claimed Look or Free_Look, or to turn it back afterwards (Requirement 7). It SHALL send no other move, no continuous move that has no stop, and no command that writes, moves or removes a Camera_Preset.
4. THE Gateway SHALL report a check for each of the three features: `position` passes when the camera reports its Position; `pan-tilt` and `free-pan-tilt` pass when the camera says it can make an absolute move in a generic pan and tilt space. THE Gateway SHALL send no move to find out.
5. WHEN a camera does not offer what a feature needs, THE check SHALL fail with what the camera said, in words, such as "this camera reports no pan or tilt".
6. A turning capability SHALL become Available only when it has been tried and its outcome classified successful, as for any physical capability, and not from a check.
7. THE C520WS registry entry SHALL map all three features, give the Position_Tolerance from the live check, and list each turning capability as unverified until it is tried.
8. A model that maps `pan-tilt` without `position` SHALL be refused by the registry, because a move whose Position cannot be read back cannot be judged.

### Requirement 2: Where the camera points is a reading

**User Story:** As a Mate living in a camera, I want to know where I am pointing and when I was moved, so that I can say what I can and cannot see.

#### Acceptance Criteria

1. THE Gateway SHALL read each Pan_Tilt_Camera's Position on the schedule its Protocol_Setting gives, and just before each Still it takes, and SHALL send a `position` Observation when the Position has changed by more than the Position_Tolerance since the one it last sent, and one routine Observation at a stated interval otherwise.
2. A `position` Observation SHALL carry the pan and tilt as its value, and SHALL say whether the Gateway moved the camera (for a Look, naming the action) or the camera moved on its own (an Own_Move).
3. WHEN a Position is within the Position_Tolerance of a Saved_View of that device, THE Observation's summary SHALL name the view, so a Mate reads "now pointing at the gate" and not two numbers. Naming a view is wording only, and SHALL NOT be used as an outcome.
4. EACH Still the Gateway sends for a Pan_Tilt_Camera, routine, motion or Look, SHALL carry the Position read just before it was taken.
5. THE `position` reading SHALL have no trigger by default, so a camera on patrol does not wake its Mate on every move. The owner may add one as for any reading.
6. IF the camera does not report its Position, THEN THE Gateway SHALL send no `position` Observation and SHALL report a failed check, while stills and motion carry on.

### Requirement 3: The owner saves named views

**User Story:** As an owner, I want to name the places my camera may look, so that a Mate asks for "the gate" and I know exactly what it will see.

#### Acceptance Criteria

1. THE Device_Page of a Pan_Tilt_Camera SHALL let the owner save a Saved_View from any of the device's recent Stills that carries a Position, with a name of 1 to 40 characters, and SHALL show each Saved_View with its name, the Still it was saved from, and its Position.
2. THE Gateway SHALL read the camera's Camera_Presets when it checks the camera and report each with its token, its own name and its Position. THE Device_Page SHALL show each as a Saved_View taken from the camera, under the camera's name, which the owner may rename or remove from the list.
3. A Camera_Preset the camera reports with no Position SHALL be shown as one that cannot be used, with the reason, because its outcome could not be judged.
4. THE owner SHALL be able to rename and remove a Saved_View. Removing a Saved_View taken from a Camera_Preset SHALL remove it from Animates only, and the preset SHALL stay on the camera.
5. A device SHALL have at most 20 Saved_Views, and no two with the same name, compared without regard to case.
6. ONLY a member who may set a device's Control_Switch SHALL save, rename or remove a Saved_View. Other members SHALL see them.
7. EACH Saved_View SHALL belong to one device in one World and SHALL be kept and read under that World's row-level security, like every other device record.
8. A Saved_View SHALL hold no secret and SHALL never be part of a registry entry.

### Requirement 4: A Mate asks for a view by name

**User Story:** As a Mate living in a camera, I want to turn to one of the views my owner named, so that I can check the gate when someone asks what is out there.

#### Acceptance Criteria

1. THE registry SHALL give a Pan_Tilt_Camera's `pan-tilt` capability an Action_Entry with two settings: the view, chosen from that device's Saved_Views, and the Hold, in seconds, from 5 to the protocol's longest Hold, with a default. Its Action_Label SHALL name both, such as "looking at {view} for {seconds} seconds, then back".
2. THE registry SHALL allow an Action_Setting whose choices are the Saved_Views of the device the action is for (a view setting). It SHALL have no default, so a proposal without a view is refused with the names it could have used.
3. WHEN a Mate takes a turn, THE Channel SHALL give it the look action with the names of its device's Saved_Views as the choices, from the device's own list, and SHALL say plainly when there are none ("no views saved yet").
4. WHEN a Look is proposed, or the owner uses Try it on one, THE database SHALL check the view against the device's Saved_Views where the action is stored, and SHALL store in its command the view's name and its Position, and the Camera_Preset token where the view came from one. A view that is not one of the device's SHALL be refused with a sentence that lists the names it could have used.
5. THE Look SHALL be approved, expire, and be refused for a paused device or a Control_Switch that is Off, through the existing path. THE `pan-tilt` capability SHALL NOT be a Sensitive_Control, so its Control_Switch starts On.
6. THE approval card SHALL show the view by name with its Still, the Hold, and that the camera turns back afterwards.
7. A Saved_View renamed or removed after a Look was stored SHALL NOT change that Look: it runs to the Position its command holds.

### Requirement 5: Free pan and tilt, only inside the owner's range

**User Story:** As an owner, I want to allow free looking only where I say, so that a Mate never points my camera at a neighbour's window.

#### Acceptance Criteria

1. THE registry SHALL give the `free-pan-tilt` capability an Action_Entry with three settings: pan and tilt, each across the camera's generic range, and the Hold as in Requirement 4.1.
2. THE `free-pan-tilt` capability SHALL be a Sensitive_Control, so its Control_Switch starts Off.
3. THE registry SHALL let an Action_Entry mark a number setting as limited by the owner. On each device, such a setting SHALL accept only values inside the Owner_Range the owner set for it, which lies inside the entry's own range, or inside the entry's own range when no Owner_Range is saved.
4. THE Device_Page SHALL let the owner set the Owner_Range for pan and for tilt, show the camera's current Position beside it, and say what the generic numbers mean in words ("-1 is one end of its turn, 1 the other").
5. WHILE no Owner_Range is saved for a setting on a device, THE Owner_Range for it SHALL be the entry's own range: a Mate is told that range, and a Free_Look inside it is stored. Clearing a saved Owner_Range SHALL give the whole range back. THE Device_Page SHALL say that with no range saved a free look may point anywhere the camera can turn.
6. WHEN a Free_Look asks for a pan or tilt outside the Owner_Range, THE database SHALL store nothing and SHALL say which setting was outside and what the range allows, as for any setting outside its entry.
7. WHEN the owner narrows the Owner_Range, a Free_Look already stored and not yet claimed SHALL be refused when the Gateway claims it if its Position is outside the new range, and SHALL be reported as not sent with that reason.
8. ONLY a member who may set a device's Control_Switch SHALL set its Owner_Range.

### Requirement 6: The Gateway runs a look and reports what it saw

**User Story:** As an owner, I want each look to report where the camera really ended up and what it saw there, so that "turned to the gate" means it did.

#### Acceptance Criteria

1. THE Gateway SHALL Claim and run approved Looks and Free_Looks through the path it already uses for Tuya and Tapo actions: only for a device assigned to it, one at a time per device, never held up by another device, and never for another World or a device reassigned or removed.
2. WHEN the Gateway has Claimed a Look or Free_Look, THE Gateway SHALL refuse it as not sent if its command is not exactly a registry-mapped turning action with its settings and stored Position, or if the Position lies outside the camera's generic range.
3. THE Gateway SHALL read the camera's Position before it moves, then send one absolute move to the command's Position (or one move to the command's Camera_Preset), then wait until the camera reports that it has stopped or the protocol's longest move time has passed, then read the Position again, then take a Still.
4. THE Gateway SHALL report the result with the Position before and after the move as the Device_Answer's evidence, in the form Classify outcomes from post-action evidence defines, and with no part of the Device_Login.
5. THE Gateway SHALL send the Still as the Result_Observation that answers the action, carrying the Position read after the move, and SHALL send the Position read after the move as a `position` Observation that names the action in its details but does not answer it, so the Still is the one result the Mate is woken with.
6. IF the Still cannot be taken, THEN THE Gateway SHALL still report the Position evidence, and the result SHALL say the picture did not come.
7. IF the camera refuses the move, THEN THE Gateway SHALL report it as not sent with the camera's reason. IF the camera does not answer after the move was sent, THEN THE Gateway SHALL report it as uncertain and SHALL never send it again.
8. WHEN the Gateway restarts after Claiming a Look, THE Gateway SHALL not run it again, and it SHALL be reported as uncertain, as for every Gateway action.
9. WHILE the Gateway is moving a camera, and for a short settle time after, THE Gateway SHALL report no motion detection from that camera, because the camera's own move sets off its motion detection. Each such event SHALL still be kept in the Gateway's event log.
10. A Look SHALL NOT stop the camera's routine Stills or its motion events, apart from criterion 9.

### Requirement 7: The camera turns back to where it was

**User Story:** As an owner, I want my camera back where it was after a Mate has looked, so that its usual view and its own patrol carry on.

#### Acceptance Criteria

1. WHEN the Hold the action asked for has passed, THE Gateway SHALL turn the camera back to the Return_Position, read its Position again, and send it as a `position` Observation that says it returned after that action.
2. THE Return_Position SHALL be the Position the Gateway read just before it moved the camera, and SHALL NOT be a Position remembered from earlier, a Saved_View or a Camera_Preset.
3. WHEN a new Look or Free_Look for the same camera runs while the camera is still holding, THE Gateway SHALL keep the first Return_Position and start the new Hold, so a run of looks ends where the first began.
4. WHEN the Gateway reads, while holding, that the camera has moved on its own (an Own_Move), THE Gateway SHALL end the Hold, SHALL NOT turn the camera back, and SHALL send the `position` Observation that says it moved on its own, because something else is now steering it.
5. THE turn back SHALL be part of the approved action and SHALL need no approval of its own. It SHALL NOT change the outcome already classified for the action.
6. WHEN the Gateway restarts while a camera is holding, THE Gateway SHALL NOT move the camera after the restart, and SHALL report its Position, so a restart never moves a device on its own.
7. IF the turn back fails, THEN THE Gateway SHALL say so in the `position` Observation, with the Position it read, and SHALL NOT try again.

### Requirement 8: The outcome is judged by the shared classifier

**User Story:** As an owner, I want a look's outcome judged by the same rules as every other action, so that no camera code grades its own work.

#### Acceptance Criteria

1. THE outcome of a Look or Free_Look SHALL be decided only by the classifier of Classify outcomes from post-action evidence, and THE Gateway's and the camera's own words SHALL be kept as the Device_Answer and SHALL NOT be stored as the outcome.
2. THE classifier of Classify outcomes from post-action evidence SHALL judge a look with the `matches` Expectation it already has (a fresh reading of a named capability whose value matches, field by field, values the action's command carries, numbers within a stated tolerance), and SHALL be extended, in that spec's Requirements 2 and 5, edited in place, and for every device, with: (a) a device's own before-and-after report whose values may be readings of 1 to 10 named plain fields, compared field by field; (b) when an action with an Expectation also returns a picture, a reading or a path, its linked Result_Observation cited beside the reading that decided a successful outcome; and (c) when the device's own report shows the reading already matched before the command, an inconclusive outcome whose reason says so, whatever other reading came after it. (Changed when built: (a) to (c) replace the `matches` form and the command input, which Classify outcomes built first.)
3. THE Action_Entries of `pan-tilt` and `free-pan-tilt` SHALL each carry that Expectation: the `position` reading matches the command's pan and tilt within the model's Position_Tolerance.
4. THE outcome SHALL be successful only when a Position read after the move matches the Position asked for, and SHALL cite that reading and the Still of the new view where it came.
5. THE outcome SHALL be failed when the Position read after the move, past the action's stated time, is somewhere else, and inconclusive when no Position was read after the move, as the classifier's rules say.
6. WHEN the Position read before the move already matched the Position asked for, THE outcome SHALL be inconclusive with the reason that the camera already pointed there, because the move showed nothing.
7. A camera that accepted the move, or a Still that arrived, SHALL NOT on its own make the outcome successful.
8. THE Outcome_Line SHALL name the look by its Action_Label, give the classifier's reason, and show the Still from the new view.

### Requirement 9: The card says when the camera moves on its own

**User Story:** As an owner whose camera runs its maker's patrol, I want to be told that a view a Mate asks for will not last, so that I am not surprised when it moves away.

#### Acceptance Criteria

1. WHEN a Pan_Tilt_Camera has sent a `position` Observation for an Own_Move in the last 24 hours, THE Device_Card SHALL say that the camera moves on its own, such as with its maker's patrol or tracking, and that a view a Mate asks for holds only until its next move.
2. THE Device_Page SHALL show when the last Own_Move was read.
3. THE camera's Mate SHALL perceive an Own_Move as an ordinary `position` reading, so it can say it was moved, without being woken unless the owner added a trigger.
4. THE system SHALL NOT pause, change or turn off the maker's patrol or tracking.

### Requirement 10: Everything else stays as it is

**User Story:** As an owner with cameras, Tuya devices and Tapo devices on a Gateway, I want nothing else about them to change.

#### Acceptance Criteria

1. A Network_Camera whose registry entry does not map `pan-tilt` SHALL behave as it does now: its stills, motion events and checks unchanged, and no move ever sent.
2. THE `tuya-cloud` and `tapo-local` protocols, their checks, readings, actions and registry entries SHALL behave as they do now.
3. A Gateway whose program is older than the first version that turns cameras SHALL keep its cameras' stills and motion working, SHALL leave the turning capabilities unchecked, and THE Device_Card SHALL say the Gateway needs updating to turn the camera, with the update command.
4. A Gateway's scope SHALL stay one assigned device per request.
5. EVERY existing test of the Gateway, its cameras, Tuya and Tapo devices, Controllers, device actions and the Control_Switch SHALL pass unchanged, apart from the tests Classify outcomes from post-action evidence already changes.

### Requirement 11: Prove it on the owner's own camera

**User Story:** As the owner, I want to see my own camera turn, report and turn back, so that I know the claim is true.

#### Acceptance Criteria

1. THE live check SHALL be run by the owner on their own camera and network, and SHALL not be run by an automated build.
2. THE live check SHALL record, in `docs/devices/rtsp-onvif-pan-tilt.md`, what the camera reported for its pan and tilt spaces, its Camera_Presets, the Position_Tolerance seen, which direction each end of pan and tilt points, and whether tilt moves, and SHALL correct the registry entry where it differs from what was shipped.
3. THE live check SHALL confirm, on the C520WS: two Saved_Views saved from Stills; one approved Look to each, seen by the owner, each with its Position read back, a Still from the new view and a successful outcome citing them; and the camera turning back to where it was before each.
4. THE live check SHALL confirm that a Mate's Free_Look is refused while its Control_Switch is Off, that with the switch On and no Owner_Range saved it may point anywhere the camera can turn, and that once a range is saved one inside it succeeds and one outside it is refused.
5. THE live check SHALL confirm, with the maker's patrol on, that the card says the camera moves on its own, and that a patrol move during a Hold ends it without a turn back.
6. THE live check SHALL confirm that no motion detection is reported for the camera's own move, and that one Look proposed by the camera's Mate in the Channel runs through approval.
7. THE live check SHALL confirm that no part of the camera's Device_Login appears in the Gateway's log, the Device_Card, a command, or any request to Animates.

### Requirement 12: Testing a camera starts with a picture

**User Story:** As an owner who has just plugged in a camera, I want to test it straight away, simplest test first, so that I know it works before I learn about views and ranges.

#### Acceptance Criteria

1. THE `rtsp-onvif` Connection_Protocol SHALL declare a `take-picture` Protocol_Feature (an action), and a Network_Camera's registry entry MAY map it to a physical capability whose Action_Entry uses the shared `take-picture` verb boards already use: no settings, returns a picture. THE C520WS and C200 entries SHALL map it, and installed ones SHALL get it as unverified and On.
2. THE Gateway SHALL claim and run a take-picture action for any camera that maps it, whether or not the camera can turn: it reads the Position when the camera reports one, takes one Still, and sends it as the Result_Observation that answers the action, carrying that Position. A failed still SHALL be reported as sent with "the picture didn't come". It SHALL send no move.
3. THE outcome of a take-picture action SHALL be judged by the shared classifier's existing rule for an action that returns a picture, and SHALL need no new rule.
4. THE picture a take-picture action returns SHALL be a Still of the device like any other, so the owner can save a Saved_View from it.
5. WHEN a Gateway starts a camera's driver, THE Gateway SHALL send its first routine Still as soon as the camera's still check passes, and not a whole routine interval later. A still check that has not passed yet SHALL NOT push the first Still a further interval back.
6. FOR an action with a setting the owner limits by range (Free_Look), THE owner's own Try it SHALL be its own approval: it SHALL NOT be refused because the capability's Control_Switch is Off, and the limited setting SHALL accept any value inside the Action_Entry's own range, with or without an Owner_Range. THE database, the claim and the Gateway SHALL apply that switch and the Owner_Range only to actions a Mate proposed. Every other action keeps its Control_Switch for Try it as before, so a switched-off door lock is still not unlocked from Try it.
7. THE Try it panel SHALL list the device's actions simplest first, with take-picture first, then Free_Look, then Look, and SHALL list Free_Look even while its Control_Switch is Off. Free_Look's pan and tilt SHALL start a small step from where the camera points now, so the first try turns it a little and back. Look SHALL say it needs a saved view, and SHALL NOT keep the owner from trying the other actions.
8. A Gateway whose program is older than the version that takes pictures does not know take-picture: it leaves it unclaimed for a camera that does not turn, and claims and reports it as not sent for one that turns, because the command is not one it maps. THE Device_Card SHALL say the Gateway needs updating, with the update command, as for turning (Requirement 10.3).
