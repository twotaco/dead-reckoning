# Requirements Document

## Introduction

Tuya Devices Through the Gateway lets a maker bring the devices they already own in the Tuya (Smart Life) app into a World, and use whatever each device allows: its readings, and its controls where the model has them. The first devices are an indoor temperature and humidity sensor, a smoke or fire alarm, and a smart door lock. Each one is an ordinary device with its own card and capabilities, and it can have its own Mate or stay a plain tool.

It builds on the Home Gateway, which already reaches Wi-Fi cameras for a World. The Gateway gets a second Connection_Protocol, `tuya-cloud`. From the home computer, it calls Tuya's cloud with the owner's own Tuya cloud project credentials. Those credentials stay on that computer, like every other Device_Login.

The three layers from Home Gateway stay as they are:

- **A Connection_Protocol** is code, written once and shipped in the Gateway: here, one driver that speaks Tuya's cloud API.
- **A registry entry** is data. It maps Tuya status codes to read capabilities and Tuya commands to physical actions. Another Tuya model needs a registry entry and no code.
- **The World's actual device** supplies the real details: the owner's Tuya cloud credentials and the device's Tuya id, entered on the Gateway's computer.

Two things are new beyond a second driver:

- **The Gateway runs approved actions for its own devices.** Today only a board claims and runs approved actions, and the Gateway is refused. Tuya commands need the Gateway to claim an approved action for a device assigned to it, run it, and report how it went, through the same approval, claim and result path a board uses.
- **An owner can switch a physical capability off, and set it to Ask or Auto.** Today an action asks for approval unless the World is live and the capability is tested. Tuya controls, the lock above all, need a setting on the capability itself.

Replaces dead-reckoning requirements 6.11. It restates that requirement in Requirement 7.5, because a physical capability's Control_Setting now decides whether a tested action in a Live World runs without approval. It also edits Requirement 6.3 of [Mates choose to move](../mates-choose-to-move/requirements.md) in place, so that an unasked action runs without approval only when the capability's Control_Setting allows it. The frozen requirements also say that the cottage's gateway connects every cottage device, Tuya devices included, and this story is where that happens. It builds on, and does not redefine:

- **Home Gateway**: a Gateway belongs to a World, is never a device or a Mate, and keeps every Device_Login on its own computer.
- **Devices, Mates, Shared Tools and the Channel**: a device without a Mate is a Shared Tool that every Mate can read. A trigger on a Mate's device wakes that Mate, and one on a Shared Tool appears in the Channel for the Director.
- **Device actions**: a physical action is proposed, approved, claimed once, run, and reported, with one open action per device.

Out of scope, and kept for later: a Smart Life QR sign-in once Tuya grants Animates its own app registration, and running the same protocol from the Animates server so a cloud device needs no home computer.

## Glossary

- **Gateway**, **Gateway_Computer**, **Gateway_Device**, **Connection_Protocol**, **Protocol_Feature**, **Connection_Field**, **Protocol_Setting**, **Device_Login**, **Device_Card**: as in Home Gateway.
- **Tuya_Cloud_Project**: The owner's project on Tuya's developer platform, with the Smart Life account linked to it. It gives an Access_ID, an Access_Secret and a Data_Center.
- **Access_ID**, **Access_Secret**: The credentials of the Tuya_Cloud_Project. The Access_Secret is secret.
- **Data_Center**: The Tuya region the owner's account is served from. It decides the address the Gateway calls.
- **Tuya_Device_Id**: The id Tuya gives one device. It is a Connection_Field, so it stays on the Gateway_Computer.
- **Status_Code**: The name Tuya gives one value a device reports, such as a temperature or a battery level. Each comes with a type and, for numbers, a scale.
- **Command_Code**: The name Tuya gives one thing a device can be told to do, with the value to send.
- **Door_Lock_Operation**: One fixed operation of Tuya's door-lock API that the Gateway's code knows by name and that takes no parameters, such as remote unlock without a password. It is not a plain command.
- **State**: A Status_Code whose value says how things are now, such as a temperature. Only its changes matter.
- **Event**: A Status_Code whose value records a moment, such as an unlock by fingerprint, a doorbell press or an alarm. Each occurrence matters, even when its value repeats.
- **Event_Log**: Tuya's per-device list of Events with their times, read since a given time.
- **Read_Point**: The time up to which the Gateway has read a device's Event_Log, kept on the Gateway_Computer.
- **Household_Data**: What a device's values say about who comes and goes, such as member numbers and alarm history. The device's local key, address and location are private device details.
- **Device_Capability_List**: A device's own list of its Status_Codes and Command_Codes, which Tuya's cloud gives for each linked device.
- **Reading**: One Status_Code's value reported as an Observation, with the time the device last reported it.
- **Reading_Age**: How long ago the device reported a Reading, shown as a plain phrase such as "12 minutes ago".
- **Sleepy_Device**: A battery device that reports only when it wakes, so its latest Reading can be old.
- **Control**: A physical action that sends one Command_Code with a fixed value to a Tuya device.
- **Control_Setting**: The owner's choice for one physical capability: On or Off, and when On, Ask or Auto.
- **Ask**: Each use of the capability waits for a member to approve it.
- **Auto**: A use of the capability goes ahead without asking, while its status is Available.
- **Sensitive_Control**: A Control whose registry entry says it starts Off, such as remotely unlocking a door.
- **Claim**: A Gateway taking the next approved action for one of its devices, once.

## Requirements

### Requirement 1: Connect a Tuya account to the Gateway

**User Story:** As an owner, I want to give my home computer my Tuya cloud project, so that my Tuya devices can join my World without Animates ever holding my Tuya keys.

#### Acceptance Criteria

1. THE Gateway SHALL speak a Connection_Protocol named `tuya-cloud`, declared in the registry with its Protocol_Features, Connection_Fields and Protocol_Settings, and with no household value.
2. THE `tuya-cloud` Connection_Fields SHALL be the Data_Center, the Access_ID, the Access_Secret (secret), and the Tuya_Device_Id.
3. THE Gateway's `login` command SHALL ask for exactly those fields for a Tuya device, offer each default its registry entry gives, and hide the Access_Secret as it is typed.
4. THE Gateway SHALL store each Tuya Device_Login only on the Gateway_Computer, and SHALL never send any part of it to Animates or put it in a log line, error message, Observation or check result. THE device list Tuya returns, with each device's local key, address and location, SHALL never leave the Gateway or appear in a log, and the Gateway SHALL keep from it only a device's id and name.
5. WHEN more than one device in a World uses the same Tuya_Cloud_Project, THE Gateway SHALL let the owner enter the project's Access_ID, Access_Secret and Data_Center once on that computer and reuse them for each device, asking only for each device's Tuya_Device_Id after that.
6. THE Gateway SHALL sign in to Tuya's cloud with the Access_ID and Access_Secret, keep the sign-in only in memory, and renew it before it ends.
7. IF Tuya's cloud refuses the Access_ID or Access_Secret, THEN THE Gateway SHALL report a failed check for that device saying the Tuya login was refused, without the login itself.
8. IF Tuya's cloud says the Tuya_Cloud_Project's service has ended, THEN THE Gateway SHALL report a failed check that says the owner's Tuya cloud project needs renewing, in words the owner can act on.
9. THE Device_Card for a Tuya device SHALL show the steps the owner does outside Animates: create a Tuya developer account and cloud project, link the Smart Life account to it, and note that Tuya's free trial must be renewed every few months.

### Requirement 2: Describe each Tuya model in the registry

**User Story:** As a registry contributor, I want to say which Tuya status codes and commands a model has, so that anyone with that model can add it without code.

#### Acceptance Criteria

1. WHERE a registry entry has a way to connect reached by a Gateway with the protocol `tuya-cloud`, THE entry SHALL map each Status_Code it uses to one of its own read capabilities.
2. WHERE the entry offers a Control, THE entry SHALL map either one Command_Code and one fixed value, or one Door_Lock_Operation the Gateway's code knows, to one of its own physical action capabilities.
3. THE registry SHALL refuse an entry that maps a Status_Code to a capability that is not a read, maps a Command_Code or Door_Lock_Operation to a capability that is not a physical action, gives a Control neither a Command_Code with a value nor a known Door_Lock_Operation, or names a Door_Lock_Operation the protocol does not declare.
4. THE registry SHALL refuse two entries that give the same physical action capability name different commands, so a capability name always means one command.
5. THE registry SHALL let an entry mark a Control as a Sensitive_Control, which starts Off.
6. THE registry SHALL let an entry mark each read capability's Status_Code as a State or an Event, with State as the default.
7. THE registry SHALL ship entries for the first three devices: the temperature and humidity sensor, the smoke or fire alarm, and the door lock. A model whose Controls are not yet proven on a real unit SHALL list them as unverified until a check passes.
8. WHEN a contributor adds a Tuya model in Mission Control, THE "Add a device model" form SHALL let them choose `tuya-cloud`, map Status_Codes to read capabilities, map Command_Codes to physical action capabilities, and mark a Control as sensitive, without code. The form SHALL let them mark a Status_Code as an Event and choose a known Door_Lock_Operation.
9. WHEN a World owner adds a device whose model has a `tuya-cloud` way, THE device setup SHALL let them choose the Gateway that reaches it, as it does for a camera.

### Requirement 3: Help write a new registry entry

**User Story:** As a contributor adding a Tuya model, I want to see what my own device offers, so that I do not have to guess its codes.

#### Acceptance Criteria

1. THE Gateway SHALL have a command that, for one linked Tuya device, prints its Device_Capability_List: each Status_Code with its type, scale and unit where Tuya gives them, and each Command_Code with the values it accepts.
2. THE command SHALL print no part of the Device_Login, and none of the device's local key, address or location.
3. THE Gateway SHALL send no command to the device to build that list.
4. WHEN a device's registry entry maps a Status_Code or Command_Code its own Device_Capability_List does not have, THE Gateway SHALL report a failed check for that capability saying the device does not offer that code.

### Requirement 4: Readings as Observations

**User Story:** As an owner, I want my sensors' readings to reach the World with an honest age, so that a Mate does not treat an old reading as a current one.

#### Acceptance Criteria

1. THE Gateway SHALL read each device's mapped Status_Codes on a schedule set by a Protocol_Setting with a stated default, which a registry entry may override.
2. WHEN a Status_Code's value is new or has changed, THE Gateway SHALL send one Observation of the capability the entry maps to it, with the value converted by the code's scale and its unit.
3. THE Observation's source time SHALL be the time the device last reported that value, as Tuya gives it, and not the time the Gateway asked.
4. IF Tuya does not give the time the device last reported, THEN THE Gateway SHALL use the time it asked and SHALL say in the Observation that the device's own time was not available.
5. FOR a State, THE Gateway SHALL send no Observation for a value that has not changed since the one it last sent, apart from one routine Observation at an interval set by a Protocol_Setting, so a quiet sensor still shows it is being read. This rule does not apply to an Event.
6. THE Device_Card and the facts a Mate is given SHALL show each Reading with its Reading_Age.
7. WHEN a State Reading is older than a limit set by a Protocol_Setting for a Sleepy_Device, THE Device_Card and the facts a Mate is given SHALL say it is old, and a trigger SHALL NOT wake anyone for it as if it were new.
8. A Reading that crosses a threshold the registry declares, or a change the registry declares as an event, SHALL wake the device's Mate, or appear in the Channel for the Director when the device has no Mate, as it does for any device.
9. THE Gateway SHALL never invent a Reading, and SHALL send nothing for a Status_Code the device did not report.
10. IF Tuya's cloud cannot be reached, or the device is offline in Tuya, THEN THE Gateway SHALL send no Observation for it, keep trying at a growing interval, and report a failed check, while its other devices carry on.
11. FOR each Event Status_Code a device's registry entry maps, THE Gateway SHALL read the device's Event_Log since the Read_Point and send each Event as its own Observation, with the device's own event time as the source time, even when the value repeats an earlier one.
12. THE Gateway SHALL keep the Read_Point on the Gateway_Computer across restarts, so that no Event is missed and none is sent twice. After a long absence, THE Gateway SHALL read back no further than a limit set by a Protocol_Setting with a stated default, and SHALL say in a log line that older Events were not read.
13. THE Observation for an Event SHALL carry the Event's value, such as the number of the fingerprint, code or card, as World data. THE registry SHALL never hold a member number or an alarm history.

### Requirement 5: Check what each Tuya device can do

**User Story:** As an owner, I want each Tuya device's card to show what really works, so that a Mate only claims what the device can do.

#### Acceptance Criteria

1. THE Gateway SHALL report a check for each read capability of a Tuya device: passed when its Status_Code was read, failed with the reason when it was not.
2. THE Gateway SHALL report each Control as passed when the device's own Device_Capability_List offers its Command_Code with that value, and SHALL send no command to find out.
3. A Control SHALL become Available only when it has been tried and its outcome confirmed, as for any physical capability, and not from a check that the command is listed.
4. WHEN the owner presses "Looks right", THE Device_Card SHALL record the checks as it does for a camera.
5. THE Gateway SHALL repeat its checks on a fixed schedule, so the card shows when the device was last reachable.

### Requirement 6: Run approved Controls through the Gateway

**User Story:** As an owner, I want a Tuya control to go through the same approval as any physical action, so that a Mate never switches something in my house on its own say-so.

#### Acceptance Criteria

1. THE Gateway SHALL Claim approved actions only for devices assigned to it, one at a time per device, and no action for another World, an unassigned device, or after a device is reassigned or removed.
2. WHEN a Mate proposes a Control, or the owner uses Try it on one, THE action SHALL be recorded, approved and expire through the existing path, with its fixed command, its time limit, and one open action per device.
3. WHEN the Gateway has Claimed an action, THE Gateway SHALL send exactly the Command_Code and value the registry maps to that capability, and no other command.
4. THE Gateway SHALL report each Claimed action as sent, not sent, or uncertain, with the outcome it saw and no part of the Device_Login.
5. AFTER sending a command, THE Gateway SHALL read the device's relevant Status_Code again once, and SHALL report a successful outcome only when the new Reading shows the change. For a Door_Lock_Operation that unlocks, THE Gateway SHALL read the Event_Log after the operation and SHALL report a successful outcome only when an `unlock_app` Event is logged after the command.
6. IF the new Reading or Event does not show the change, or cannot be read, THEN THE Gateway SHALL report the outcome as inconclusive, and the record SHALL say that Tuya accepted the command without proof that the device acted.
7. WHEN Tuya's cloud refuses the command, THE Gateway SHALL report it as not sent with Tuya's reason.
8. WHEN the Gateway restarts, THE Gateway SHALL not run again an action it had already Claimed. An action Claimed and never reported SHALL be recorded as lost, as it is for a board.
9. A paused device SHALL run no Control.
10. A Gateway SHALL never Claim or run an action for a device through a board, and a board SHALL never be able to Claim for a Gateway_Device.

### Requirement 7: Let the owner switch each physical capability Off, Ask or Auto

**User Story:** As an owner, I want to decide for each control whether it exists at all, and whether a Mate can use it without asking, so that a lock never moves without my say.

#### Acceptance Criteria

1. EACH physical capability of a device SHALL have a Control_Setting the owner can change on the Device_Card.
2. WHEN a capability is Off, THE system SHALL refuse a proposal or a Try it for it with a message saying it is switched off, and SHALL offer no way to run it.
3. A Sensitive_Control SHALL start Off. Any other Control SHALL start On, as Ask.
4. WHEN the owner turns a Sensitive_Control On, THE Control_Setting SHALL start as Ask.
5. WHEN a Mate in a Live World, inside its Operating_Hours, proposes a tested physical action, THE Dead_Reckoning_System SHALL allow the action without Human_Approval only within recorded Action_Bounds, and SHALL record it in an Action_Record, unless the capability's Control_Setting is Off, which refuses it, or Ask, which waits for a member who may approve to approve each use even when the World is live and the capability is Available. This restates frozen Dead Reckoning Requirement 6.11 with the Control_Setting added. A capability with no Control_Setting of its own keeps the rule as 6.11 states it.
6. WHEN a capability is On and Auto, AND its status is Available, THE system SHALL let a Mate's proposal go ahead without asking, and the record SHALL say it ran on the owner's Auto setting.
7. THE owner SHALL be able to set Auto only for a capability that is Available.
8. WHEN a capability stops being Available, or the owner turns it Off, THE system SHALL stop using Auto for it and expire its waiting, unclaimed actions.
9. A physical capability that has no Control_Setting of its own, such as the Roomba's today, SHALL keep the approval it has now.
10. THE Device_Card SHALL show each physical capability with its Control_Setting and its status.

### Requirement 8: The three first devices

**User Story:** As an owner, I want my sensor, smoke alarm and lock to work as far as each one allows, so that I get real use from what I own.

#### Acceptance Criteria

1. THE temperature and humidity sensor SHALL report its temperature and humidity as Readings, with their threshold triggers from the registry, and SHALL offer no Control.
2. THE smoke or fire alarm SHALL report its alarm state as a Reading that wakes the Mate or the Channel when it changes to an alarm, and SHALL offer a test, a mute or a siren Control only where its model offers one.
3. THE smoke or fire alarm's Controls SHALL start On, as Ask, and a siren Control SHALL be a Sensitive_Control.
4. THE door lock SHALL report no locked or unlocked state, because this model gives none, and its registry entry SHALL NOT offer a lock-state capability. It SHALL report these as Events, each with the device's own time: an unlock by fingerprint, password, temporary code, card or app, with the member's number; an alarm; a doorbell press; an unlock under duress; and a request at the door for a remote unlock with the seconds left to answer. It SHALL report its battery as a State from the battery level word, and SHALL NOT use the percentage code, which was seen to disagree with it.
5. THE door lock's remote unlock without a password SHALL be a Control that names a Door_Lock_Operation, and a Sensitive_Control: Off until the owner turns it on, then Ask. THE entry SHALL offer no lock Control, because the model has no remote lock.
6. WHERE a lock model has no remote unlock switched on, THE registry entry SHALL list its Events and battery only and say so, and SHALL still offer them as readings.
7. THE system SHALL make no safety claim from a Tuya smoke or fire alarm Reading, and SHALL describe it as what the device reported, not as protection.

### Requirement 9: Keep the Gateway's behaviour for cameras

**User Story:** As an owner with a camera on the Gateway, I want nothing about it to change.

#### Acceptance Criteria

1. THE `rtsp-onvif` protocol, its checks, motion, stills, and its registry entry SHALL behave as they do now.
2. A Gateway that does not speak `tuya-cloud` SHALL show a Tuya device's card saying the Gateway needs updating, with the update command, and SHALL run nothing for it.
3. THE Gateway SHALL report both protocols and their versions when it pairs and on every device list read.
4. A Gateway's scope SHALL stay one assigned device per request. Claiming and reporting an action SHALL be allowed only for the device the request names, and for nothing else the Gateway could reach before.
5. EVERY existing test of Controllers, boards and the Gateway's scope SHALL pass unchanged.

### Requirement 10: Prove it on the owner's own devices

**User Story:** As the owner, I want to see my own sensor, alarm and lock work through the Gateway, so that I know the claim is true.

#### Acceptance Criteria

1. THE live check SHALL be run by the owner on their own devices and Tuya cloud project, and SHALL not be run by an automated build.
2. THE live check SHALL record, for each device, which Status_Codes and Command_Codes its own Device_Capability_List listed, and SHALL correct the registry entry where it differs from what was shipped.
3. THE live check SHALL confirm, for the sensor, a Reading with its real age, and for the alarm, its state. For the lock, it SHALL confirm that an unlock with the owner's temporary keypad code shows as an `unlock_temporary` Event, that a doorbell press shows as an Event, and, after the owner turns the Control on, that one Ask-approved remote unlock is confirmed by an `unlock_app` Event.
4. THE live check SHALL confirm that no part of the Tuya login appears in the Gateway's log, the Device_Card or any request to Animates.
