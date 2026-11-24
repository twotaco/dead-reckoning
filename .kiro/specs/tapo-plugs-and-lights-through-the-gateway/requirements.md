# Requirements Document

## Replaced requirements

Requirements here that a later story has taken over. The story named in a row is the only place that requirement is now edited. Stories add their own rows; nothing else in this spec changes.

| Requirement | Replaced by | Date |
|---|---|---|
| 2.8 (a contributor adds a Tapo model in the "Add a device model" form) | The registry fills itself, item (1), in the [Devices and bodies epic](../../../docs/epics/devices-and-bodies.md): the form is removed, and a model enters the registry from the device itself. That story has no spec yet. | 2026-11-21 |

## Introduction

Tapo Plugs and Lights Through the Gateway lets a maker bring their TP-Link Tapo smart plugs and bulbs into a World. A Mate can switch a plug, and set a light's power, brightness, white temperature and colour. Each device is an ordinary device with its own card and capabilities, and it can have its own Mate or stay a plain tool. The first two devices are a colour bulb (Tapo L530E) and a plug (Tapo P105). The colour bulb is the new device the hackathon video shows joining the crew through Kiro.

Tapo has no public cloud API. Each plug and bulb answers on the home network, in the maker's own encrypted local protocol, the one its phone app uses there. Open-source libraries already speak it. So this builds on the Home Gateway and on Tuya devices through the Gateway, and adds a third Connection_Protocol, `tapo-local`. From the home computer, the Gateway calls each device by its address on the home network, signed in with the owner's Tapo account. The account login stays on that computer, like every other Device_Login.

The three layers from Home Gateway stay as they are:

- **A Connection_Protocol** is code, written once and shipped in the Gateway: here, one driver that speaks the Tapo local protocol.
- **A registry entry** is data. It maps a device's state fields to read capabilities and a control to a physical action capability, with its settings. Another Tapo plug or bulb needs a registry entry and no code.
- **The World's actual device** supplies the real details: the owner's Tapo account and the device's address, entered on the Gateway's computer.

Two facts shape the rest:

- **A command is not an outcome.** Each Tapo device reports its own state. After every command the Gateway reads the state once, and the action succeeded only when that fresh reading shows the change.
- **Local access can break.** A firmware update has broken local access for Tapo devices before. The setup steps say how to avoid it, and a device that stops answering says so on its card.

Replaces nothing. It builds on, and does not redefine:

- **Home Gateway**: a Gateway belongs to a World, is never a device or a Mate, and keeps every Device_Login on its own computer.
- **Tuya devices through the Gateway**: the Gateway claims and runs approved actions for its own devices, one at a time per device, and a restart never sends a claimed action again. The Control_Switch (On or Off per physical capability) is used as it is.
- **V2 Mates choose to move**: a physical action's registry entry (its Action_Entry) gives a Mate the label, settings and result of the action, and a result Observation that names the action it answers is linked to it.
- **Tidy device cards**: a passing check marks a capability working and a failing one not working directly, a check that could not reach the device at all changes nothing, and a Gateway device never asks "Looks right".
- **Devices, Mates, Shared Tools and the Channel**: a device without a Mate is a Shared Tool every Mate can read. A trigger on a Mate's device wakes that Mate.
- **Device actions**: a physical action is proposed, approved, claimed once, run, and reported, with one open action per device. Approval follows the rules that exist today, and this story changes none of them.

Out of scope, and kept for later: plugs that report power use, such as the Tapo P110, as readings; Tapo cameras (the C520WS is already a camera through the `rtsp-onvif` protocol); a Tapo cloud sign-in from the Animates server; and finding Tapo devices on the network automatically.

## Glossary

- **Gateway**, **Gateway_Computer**, **Gateway_Device**, **Connection_Protocol**, **Protocol_Feature**, **Connection_Field**, **Protocol_Setting**, **Device_Login**, **Device_Card**: as in Home Gateway.
- **Control_Switch**, **Sensitive_Control**, **Claim**, **Reading_Age**: as in Tuya devices through the Gateway.
- **Action_Entry**, **Action_Label**: as in V2 Mates choose to move.
- **Tapo_Account**: The owner's TP-Link account that the Tapo app signs in with. Its email and password are Device_Login values. The password is secret.
- **Device_Address**: The address of one plug or bulb on the home network, which the owner reserves in the router so it does not change.
- **Third_Party_Compatibility**: A setting in the Tapo app that newer firmware asks to be turned on before another program may use the device on the home network.
- **Device_State**: The set of named fields a Tapo device reports about itself, such as whether it is on, its brightness, its white temperature, its hue and its saturation.
- **State_Field**: One named field of a Device_State.
- **Set_Template**: In a control's registry definition, the State_Fields the control sets, each with a fixed value or the name of one of the control's settings.
- **Reading**: One State_Field's value reported as an Observation.
- **Fresh_Reading**: A Device_State the Gateway reads from the device after sending a command.
- **Silent_Device**: A device that does not answer the Gateway, because it is off, moved, or its firmware stopped allowing local access.
- **Tapo_Library**: The open-source program the Gateway uses to speak the Tapo local protocol.

## Requirements

### Requirement 1: Connect a Tapo account and a device to the Gateway

**User Story:** As an owner, I want to give my home computer my Tapo account and my device's address, so that my plugs and lights can join my World without Animates ever holding my Tapo login.

#### Acceptance Criteria

1. THE Gateway SHALL speak a Connection_Protocol named `tapo-local`, declared in the registry with its Protocol_Features, Connection_Fields and Protocol_Settings, and with no household value.
2. THE `tapo-local` Connection_Fields SHALL be the Device_Address, the Tapo_Account email, and the Tapo_Account password (secret).
3. THE Gateway's `login` command SHALL ask for exactly those fields for a Tapo device, offer each default its registry entry gives, and hide the password as it is typed.
4. THE Gateway SHALL store each Tapo Device_Login only on the Gateway_Computer, and SHALL never send any part of it to Animates or put it in a log line, error message, Observation or check result. THE Device_Address SHALL be treated the same way, because it says where in the owner's home the device is.
5. WHEN more than one device in a World uses the same Tapo_Account, THE Gateway SHALL let the owner enter the account's email and password once on that computer and reuse them for each device, asking only for each device's Device_Address after that.
6. THE Gateway SHALL speak to each device only on the home network, at its Device_Address, and SHALL call no Tapo or TP-Link cloud service to read or control a device.
7. IF a device refuses the Tapo_Account, THEN THE Gateway SHALL report a failed check for that device saying the Tapo login was refused, with the reason `login`, and without the login itself. THE message SHALL say that newer firmware may need Third_Party_Compatibility turned on in the Tapo app.
8. THE Device_Card for a Tapo device SHALL show the steps the owner does outside Animates: add the device in the Tapo app, turn on Third_Party_Compatibility in the app where newer firmware asks for it, reserve the device's address in the router, and turn off the device's automatic firmware updates, with the reason that an update has broken local access before.
9. THE Gateway SHALL ask the Tapo_Library for nothing the registry entry does not map, and SHALL send the device nothing except the reads and commands this story describes.

### Requirement 2: Describe each Tapo model in the registry

**User Story:** As a registry contributor, I want to say which state fields and controls a Tapo model has, so that anyone with that model can add it without code.

#### Acceptance Criteria

1. WHERE a registry entry has a way to connect reached by a Gateway with the protocol `tapo-local`, THE entry SHALL map each State_Field it uses to one of its own read capabilities.
2. WHERE the entry offers a control, THE entry SHALL give its physical action capability an Action_Entry with its settings, and a Set_Template, and SHALL map the control to its capability.
3. THE registry SHALL refuse an entry that maps a State_Field to a capability that is not a read, maps a control to a capability that is not a physical action, gives a control no Set_Template, gives a Set_Template a placeholder that is not one of the control's settings, or leaves a setting of the control out of its Set_Template.
4. THE registry SHALL refuse two entries that give the same physical action capability name different Set_Templates, so a capability name always means one command.
5. THE registry SHALL let an entry mark a control as a Sensitive_Control, which starts Off. A control that is not marked starts On.
6. THE registry SHALL ship entries for the first two devices: the Tapo L530E colour bulb and the Tapo P105 plug. A model whose controls are not yet proven on a real unit SHALL list them as unverified until a check passes and an action is tried.
7. THE L530E entry SHALL offer the controls switch, set brightness, set white temperature and set colour, with the settings and limits in the design, and the readings power, brightness, white temperature and colour. THE P105 entry SHALL offer the control switch and the reading power.
8. WHEN a contributor adds a Tapo model in Mission Control, THE "Add a device model" form SHALL let them choose `tapo-local`, map State_Fields to read capabilities, and write a control's settings and Set_Template, and mark it sensitive, without code.
9. WHEN a World owner adds a device whose model has a `tapo-local` way, THE device setup SHALL let them choose the Gateway that reaches it, as it does for a camera and a Tuya device.
10. EVERY Tapo capability SHALL carry the Verbs `switches` or `measures`, as the registry requires, so it can be found by what it does.

### Requirement 3: Readings as Observations

**User Story:** As an owner, I want my plug's and light's state to reach the World, so that a Mate knows whether a light is on without guessing.

#### Acceptance Criteria

1. THE Gateway SHALL read each device's mapped State_Fields on a schedule set by a Protocol_Setting with a stated default, which a registry entry may override.
2. WHEN a State_Field's value is new or has changed, THE Gateway SHALL send one Observation of the capability the entry maps to it, with its value and unit.
3. THE Observation's source time SHALL be the time the Gateway read the device, because a Tapo device gives no time of its own, and the Observation SHALL say so.
4. THE Gateway SHALL send no Observation for a value that has not changed since the one it last sent, apart from one routine Observation at an interval set by a Protocol_Setting, so a quiet device still shows it is being read.
5. WHEN the owner switches a device with the Tapo app or the device's own button, THE next read SHALL report the change as an ordinary Reading, so a Mate learns of a change it did not make.
6. A Reading that crosses a trigger the registry declares SHALL wake the device's Mate, or appear in the Channel for the Director when the device has no Mate, as it does for any device.
7. THE Gateway SHALL never invent a Reading, and SHALL send nothing for a State_Field the device did not report.
8. IF a device does not answer, THEN THE Gateway SHALL send no Observation for it, keep trying at a growing interval with a stated limit, and report a failed check with the reason `unreachable`, while its other devices carry on.
9. THE Gateway SHALL call each device no more often than a limit set by a Protocol_Setting, so many devices or many commands never flood the home network.

### Requirement 4: Check what each Tapo device can do

**User Story:** As an owner, I want each Tapo device's card to show what really works, so that a Mate only claims what the device can do.

#### Acceptance Criteria

1. THE Gateway SHALL report a check for each read capability of a Tapo device: passed when its State_Field was in the device's reply, failed with the reason when it was not.
2. THE Gateway SHALL report each control as passed when its State_Fields are all in the device's reply, and SHALL send no command to find out.
3. A control SHALL become Available only when it has been tried and its outcome confirmed, as for any physical capability, and not from a check.
4. WHEN a device model has a State_Field the registry maps but a device's reply lacks it, THE Gateway SHALL report that capability as failed with the words "this device does not report that", so a plug entered with a bulb's model shows what is wrong.
5. THE Gateway SHALL repeat its checks on a fixed schedule, so the card shows when the device was last reachable.
6. WHEN a device that has been answering stops answering, THE Device_Card SHALL say that the device does not answer, and that a firmware update or a changed address are the usual causes. THE card SHALL say so only for a device that answered before.
7. WHEN the Tapo_Library is not installed on the Gateway_Computer, THE Gateway SHALL report a failed check with the reason `unreachable` saying what to install and how, and SHALL send no other message about it for the next hour. THE reason `unreachable` means a cause outside the capability, so this SHALL change no capability's status, as Tidy device cards already decides.
8. WHEN the Gateway_Computer's Python is older than 3.11, which the pinned Tapo_Library needs, THE Gateway SHALL report one failed check for each Tapo device with the reason `unreachable`, in one message that says Python 3.11 or later is needed and how to install it on that computer, and that changes no capability's status. THE Gateway SHALL keep running, and its cameras and Tuya devices SHALL behave as they do now. THE Gateway SHALL still start on Python 3.9, and SHALL not import the Tapo_Library on a Python older than 3.11.

### Requirement 5: Run approved Tapo controls through the Gateway

**User Story:** As an owner, I want a Tapo control to go through the same approval as any physical action, so that a Mate never switches something in my house on its own say-so.

#### Acceptance Criteria

1. THE Gateway SHALL Claim and run approved Tapo actions through the path it already uses for Tuya: only for a device assigned to it, one at a time per device, and none for another World, an unassigned device, or a device reassigned or removed.
2. WHEN a Mate proposes a Tapo control, or the owner uses Try it on one, THE action SHALL be recorded, approved and expire through the existing path, with its settings checked against its Action_Entry, its fixed command, its time limit, and one open action per device.
3. WHEN the Gateway has Claimed an action, THE Gateway SHALL send exactly the State_Fields that the registry's Set_Template gives for that capability, filled with the action's settings, and no other field. THE Gateway SHALL check each setting against the Action_Entry's limits again before sending.
4. THE Gateway SHALL report each Claimed action as sent, not sent, or uncertain, with the outcome it saw and no part of the Device_Login.
5. AFTER sending a command, THE Gateway SHALL read the device's Device_State once, and SHALL report a successful outcome only when the Fresh_Reading shows every field the command set at the value it asked for. THE Gateway SHALL never treat the device's answer that it took the command as the outcome.
6. IF the Fresh_Reading does not show the change, or the device does not answer, THEN THE Gateway SHALL report the outcome as inconclusive, and the record SHALL say that the device took the command without proof that it acted, or did not answer. An inconclusive outcome SHALL NOT mark the capability Unavailable.
7. WHEN the device refuses the command, THE Gateway SHALL report it as not sent with the device's reason.
8. WHEN the action's capability returns a reading, THE Gateway SHALL send the Fresh_Reading as an Observation that names the action it answers, so the proposing Mate is told what became of its request once, as for any action that returns a result.
9. WHEN the Gateway restarts, THE Gateway SHALL not run again an action it had already Claimed. An action Claimed and never reported SHALL be recorded as lost, as it is for a board and a Tuya device.
10. A paused device SHALL run no control.
11. A Tapo control SHALL be refused while its Control_Switch is Off, with the message the Control_Switch already gives.
12. A device's own value limits SHALL hold: brightness from 1 to 100, white temperature in the range the model's entry gives, hue from 0 to 360 and saturation from 0 to 100. A request outside them SHALL be refused with a sentence, as any setting outside its entry is.
13. THE system SHALL make no safety claim from a plug or light. A plug SHALL be described as switching what is plugged into it, and the system SHALL not know what that is.

### Requirement 6: The two first devices

**User Story:** As an owner, I want my bulb and my plug to work as far as each one allows, so that I get real use from what I own.

#### Acceptance Criteria

1. THE Tapo L530E SHALL report whether it is on, its brightness, its white temperature and its colour, and SHALL offer the controls switch, set brightness, set white temperature and set colour.
2. THE set colour control SHALL set hue and saturation together, and SHALL leave brightness as it is. THE set white temperature control SHALL set the temperature only. A control SHALL never change a field its Set_Template does not name.
3. THE Tapo P105 SHALL report whether it is on and SHALL offer the control switch, as a Sensitive_Control. It SHALL report no power use, because this model gives none.
4. THE Action_Label of each control SHALL say what it does in the Mate's own words, with its settings, such as "turning the light on" or "setting the light to {brightness} percent".
5. A device's Mate SHALL perceive a state change the owner made by hand as a reading, so it can remark on a light it did not switch.
6. THE bulb's controls SHALL start On. THE plug's switch SHALL be a Sensitive_Control, so it starts Off, because a plug switches whatever is plugged into it and the system cannot know what that is. THE owner can switch any control On or Off from the card.

### Requirement 7: Keep the Gateway's behaviour for cameras and Tuya devices

**User Story:** As an owner with a camera or a Tuya device on the Gateway, I want nothing about it to change.

#### Acceptance Criteria

1. THE `rtsp-onvif` and `tuya-cloud` protocols, their checks, readings, actions and registry entries SHALL behave as they do now.
2. A Gateway that does not speak `tapo-local` SHALL show a Tapo device's card saying the Gateway needs updating, with the update command, and SHALL run nothing for it.
3. THE Gateway SHALL report all three protocols and their versions when it pairs and on every device list read.
4. A Gateway's scope SHALL stay one assigned device per request. Claiming and reporting an action SHALL be allowed only for the device the request names, and for nothing else the Gateway could reach before.
5. A Gateway that has no Tapo device SHALL need the Tapo_Library for nothing, and SHALL start and run as it does today without it.
6. EVERY existing test of Controllers, boards, the Gateway's scope, Tuya devices, and the Control_Switch SHALL pass unchanged.

### Requirement 8: Prove it on the owner's own devices

**User Story:** As the owner, I want to see my own bulb and plug work through the Gateway, so that I know the claim is true.

#### Acceptance Criteria

1. THE live check SHALL be run by the owner on their own devices and network, and SHALL not be run by an automated build.
2. THE live check SHALL record, for each device, the Device_State fields it reported and the Tapo_Library version and firmware it worked with, in `docs/devices/tapo-local.md`, and SHALL correct the registry entry where it differs from what was shipped.
3. THE live check SHALL confirm, for the bulb, a Reading of its state, then one approved switch, one brightness change, one white temperature change and one colour change, each shown by a Fresh_Reading and seen by the owner on the bulb. FOR the plug, it SHALL confirm a Reading and one approved switch, seen by the owner on what is plugged in or by the plug's click.
4. THE live check SHALL confirm that a change the owner makes with the Tapo app appears as a Reading, and that a Mate hears of it.
5. THE live check SHALL confirm that no part of the Tapo login or a Device_Address appears in the Gateway's log, the Device_Card or any request to Animates.
6. THE live check SHALL confirm what the card says when the device is unplugged, and that it recovers when the device is plugged back in.
