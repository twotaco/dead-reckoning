# Requirements Document

## Introduction

Home Gateway gives a World a Gateway: a computer in the home that reaches devices that cannot reach Animates themselves, and speaks for them. Its first use is a Wi-Fi camera, which joins its World through the Gateway with its own device card and can have its own Mate.

A Gateway and a Controller are different things.

- **A Controller** is a board inside one device, such as a Raspberry Pi wired into a robot vacuum. Everything wired to it is one device, one Body, and at most one Mate.
- **A Gateway** belongs to the World, not to any device. It is never a device, never a Body, and never a Mate. It reaches each of its devices over the home network, and each of those devices stays its own device with its own card, capabilities, and possible Mate.

How a Gateway reaches a kind of device comes from the shared registry, not from code written for one model. There are three layers:

- **A Connection_Protocol** is code, written once and shipped in the Gateway. It declares what it can provide (its Protocol_Features), what it needs to reach one device (its Connection_Fields), and its settings.
- **A registry entry** is data that anyone can contribute without code. It names the protocol, maps each Protocol_Feature it uses to one of its own capabilities, and gives defaults for its model.
- **The World's actual device** supplies the real connection details. The owner enters them on the Gateway's computer, and they never leave it.

A new model that uses a protocol the Gateway already speaks is a registry entry. A new protocol is a driver written once, after which every model using it is a registry entry.

The first protocol is for network cameras. The first version only looks: it never moves a camera that can pan or tilt.

Replaces nothing. It builds the "local edge" that the frozen Dead Reckoning design describes as one Environment Gateway on the household computer, for devices reached over the home network. The Gateway starts with Network_Cameras and is made to take other kinds of device later.

This story builds on, and does not redefine:

- **Controllers** in the frozen Dead Reckoning design. The Gateway is a separate concept, and nothing about a Controller changes.
- **Devices and Mates** in the same design: a device without a Mate is a Shared Tool, and a Mate wraps exactly one device.
- **The Channel**: a capability with an event trigger wakes the device's Mate, and a Mate looks at the picture its own device sent.

## Glossary

- **Gateway**: A program on a computer in the home, paired with one World, that reaches that World's Gateway_Devices over the home network and reports for them. It is not a device, a Body, or a Mate.
- **Gateway_Computer**: The computer a Gateway runs on.
- **Gateway_Device**: A device in a World that is assigned to one Gateway, because its registry entry lists a way to connect through a Gateway.
- **Controller**: A board inside one device that puts that device on the network, as defined in the frozen Dead Reckoning design.
- **Network_Camera**: A Gateway_Device that is a camera, reached by its local stream and its local control and event protocol.
- **Connection_Protocol**: A way of reaching a kind of device over the home network that the Gateway's code speaks, defined in the registry with its Protocol_Features, Connection_Fields, and Protocol_Settings.
- **Protocol_Feature**: Something a Connection_Protocol can provide from a device, such as a still picture or a motion event, with its kind (a reading or an event) and whether it carries a picture.
- **Connection_Field**: One detail a Connection_Protocol needs to reach one device, with its name, label, whether it is secret, whether it is required, and an optional default.
- **Protocol_Setting**: One adjustable value of a Connection_Protocol, such as how often to take a still, with its unit, range, and default.
- **Device_Login**: The values of a Gateway_Device's Connection_Fields, such as a camera's address and local camera account.
- **Still**: One JPEG frame taken from a Network_Camera's stream.
- **Routine_Still**: A Still taken on a schedule, with nothing happening.
- **Motion_Episode**: One stretch of motion as a Network_Camera reports it, from its first motion report until it has reported no motion for the Episode_Gap. A camera's own "motion stopped" report does not end it: cameras send one between moments of the same visit.
- **Episode_Gap**: How long without a report of motion ends a Motion_Episode.
- **Device_Card**: A device's card in Mission Control.
- **Gateways_Panel**: The part of a World's setup in Mission Control that lists its Gateways.

## Requirements

### Requirement 1: Keep a Gateway apart from devices and Mates

**User Story:** As an owner, I want my home computer to be a gateway for my World rather than one of its devices, so that it never becomes a character and each device it reaches can be its own.

#### Acceptance Criteria

1. THE Gateway SHALL belong to one World and to no device.
2. THE Gateway SHALL never appear as a device, a Body, a Shared Tool, or a Mate, and SHALL have no capabilities of its own.
3. THE Gateways_Panel SHALL list the World's Gateways, each with its name, whether it is online, and the devices it reaches.
4. A device SHALL be reached either through its own Controller or through one Gateway, never both.
5. WHEN a Gateway_Device has a Mate, THE Mate SHALL sense and act only through that one device, exactly as a Mate does with any other device.
6. A Gateway SHALL be able to reach more than one Gateway_Device, and each SHALL keep its own Device_Card, capabilities, status, and Mate or none.
7. Adding Gateways SHALL leave unchanged how a Controller recognizes and reaches the parts of its device, including a part it reaches over Wi-Fi, so an existing Body keeps every part and capability it has.

### Requirement 2: Pair a Gateway with a World

**User Story:** As an owner, I want to add a gateway with one line pasted on my home computer, so that setting it up is as simple as connecting a board.

#### Acceptance Criteria

1. WHEN the owner chooses to add a Gateway in the Gateways_Panel and names it, THE Gateways_Panel SHALL show one line to paste on the Gateway_Computer, with a one-time code that expires and can be used once.
2. THE line SHALL install and pair the Gateway on macOS and on Linux.
3. WHEN pairing succeeds, THE Gateway SHALL receive a token that only it keeps, and Animates SHALL store only the token's hash.
4. THE Gateway's token SHALL let it read and report only for its own World's devices that are assigned to it, and nothing else.
5. WHEN pairing succeeds, THE Gateway SHALL keep running in the background and start again when the owner logs in to the Gateway_Computer.
6. WHEN the owner removes a Gateway, THE Gateway's token SHALL stop working at once, and its devices SHALL show that nothing reaches them.
7. IF a tool the Gateway needs for one of its kinds of device is missing on the Gateway_Computer, THEN THE Gateway SHALL say which tool and how to install it.
8. WHEN the Gateway the line was made for has connected, THE Gateways_Panel SHALL stop showing the line.

### Requirement 3: Assign devices to a Gateway

**User Story:** As an owner, I want to say which gateway reaches each of my Wi-Fi devices, so that each one connects without a board of its own.

#### Acceptance Criteria

1. WHERE a device's registry entry lists a way to connect through a Gateway, THE device setup SHALL let the owner choose which of the World's Gateways reaches it.
2. IF the World has no Gateway, THEN THE device setup SHALL say that one is needed and link to the Gateways_Panel.
3. THE Device_Card SHALL say which Gateway reaches the device and whether the device is reachable.
4. WHEN the owner assigns a device to a different Gateway, or to none, THE previous Gateway SHALL stop being able to report for it at once.
5. THE Gateway SHALL learn its assigned devices from Animates: each device's id, name, and registry model with its way to connect, and no Device_Login.

### Requirement 4: Keep device logins on the Gateway's computer

**User Story:** As an owner, I want my devices' passwords to stay on my own computer, so that Animates never holds a key to my home network.

#### Acceptance Criteria

1. WHEN a Gateway_Device assigned to the Gateway has no Device_Login yet, THE Gateway SHALL let the owner enter it on the Gateway_Computer, asking for exactly the Connection_Fields of the device's Connection_Protocol, offering the defaults its registry entry gives, and hiding every secret field as it is typed.
2. THE Gateway SHALL store each Device_Login only on the Gateway_Computer, in files that only the owner's account can read.
3. THE Gateway SHALL never send a Device_Login, or any part of it, to Animates, and SHALL leave it out of every log line, error message, Observation, and check result.
4. WHEN the owner enters a device's Device_Login again, THE Gateway SHALL replace the stored one, and a running Gateway SHALL start using it within seconds, without being restarted.
5. WHEN a device stops being assigned to the Gateway, THE Gateway SHALL delete that device's Device_Login.
6. IF a device refuses its Device_Login, THEN THE Gateway SHALL report a failed check that says the login was refused, without the login itself.

### Requirement 5: Check what each device can do

**User Story:** As an owner, I want each device's card to show which of its abilities really work, so that its Mate only claims what the device can do.

#### Acceptance Criteria

1. THE Gateway SHALL report checks for each Gateway_Device separately, one for each capability its registry entry maps to a Protocol_Feature, each passed or failed with what happened. For a Network_Camera, a Still taken checks the still feature, and an event subscription opened checks the motion feature.
2. THE Gateway SHALL report a capability that no Protocol_Feature provides, including one that moves a device, as not checked, and SHALL send no movement command. (Changed by [Steer gateway cameras](../steer-gateway-cameras/requirements.md), Requirements 1 and 7: the Gateway turns a Pan_Tilt_Camera only to run a claimed, approved look and to turn it back afterwards.)
3. WHEN a Check_Round is reported for a Gateway_Device, THE system SHALL record each check on its capability directly, so passed capabilities become Available and failed ones Unavailable, as a Controller's checks do, and the owner SHALL NOT be asked to confirm a Gateway_Device. A passing Control is recorded but becomes Available only once tried. (Changed by [Tidy device cards](../tidy-device-cards/requirements.md), Requirement 2.)
4. THE Gateway SHALL repeat its checks on a fixed schedule, and THE Gateways_Panel and each Device_Card SHALL show from those when the Gateway and each device were last reachable.

### Requirement 6: Network cameras: send motion with a picture

**User Story:** As an owner, I want a camera's own motion detection to reach its Mate with a picture of the moment, so that the Mate reacts to what really crossed its view.

#### Acceptance Criteria

1. WHILE a Network_Camera's motion check has passed, THE Gateway SHALL listen for that camera's own motion reports.
2. WHEN a Motion_Episode starts, THE Gateway SHALL take a Still at once and send one Observation of the capability its registry entry maps to the motion feature, with that Still.
3. THE Gateway SHALL send at most one motion Observation per Motion_Episode, and none for its end.
4. IF the Still cannot be taken, THEN THE Gateway SHALL send the motion Observation without a picture and say so in its summary.
5. IF a camera's event subscription drops, THEN THE Gateway SHALL open a new one, waiting longer between tries while it keeps failing, and report the failure in that camera's next checks.
6. THE Episode_Gap SHALL be a Protocol_Setting with a stated default, which a registry entry may override for its model.

### Requirement 7: Network cameras: send a still from time to time

**User Story:** As an owner, I want each camera to send a recent picture now and then, so that its Mate knows what its view looks like even when nothing moves.

#### Acceptance Criteria

1. WHILE a Network_Camera's still check has passed, THE Gateway SHALL send a Routine_Still for it as an Observation of the capability its registry entry maps to the still feature, at an interval set by a Protocol_Setting with a stated default, which a registry entry may override for its model.
2. A Routine_Still SHALL not wake any Mate by itself.
3. WHEN a motion Observation was sent for that camera within the interval, THE Gateway SHALL skip that interval's Routine_Still.
4. THE Gateway SHALL take one Still at a time from each camera, and close its connection to the stream after each.

### Requirement 8: Keep a Gateway's failures from breaking the World

**User Story:** As an owner, I want the World to carry on when my computer sleeps or a device drops off the network, so that a gap in looking is only a gap.

#### Acceptance Criteria

1. WHILE Animates cannot be reached, THE Gateway SHALL hold unsent Observations and send them when Animates can be reached again.
2. WHILE a Gateway_Device cannot be reached, THE Gateway SHALL send no Observation for it, keep trying at a growing interval, and report a failed check for it, while its other devices carry on.
3. THE Gateway SHALL never invent an Observation, a Still, or a report it did not receive from a device.

### Requirement 9: Connect any registry device a Gateway's protocols cover

**User Story:** As a registry contributor, I want to describe how a new kind of device connects through a gateway without writing code, so that any World owner who has one can add it and have it work.

#### Acceptance Criteria

1. THE registry SHALL define each Connection_Protocol a Gateway speaks, with its Protocol_Features, Connection_Fields, and Protocol_Settings, and with no household value.
2. A Connection_Protocol SHALL be added to the registry only with the Gateway code that speaks it.
3. WHERE a registry entry has a way to connect reached by a Gateway, THE entry SHALL name one Connection_Protocol, map each Protocol_Feature it uses to one of its own capabilities, and MAY give its own defaults for that protocol's Connection_Fields and Protocol_Settings.
4. THE registry SHALL refuse an entry that names an unknown Connection_Protocol, maps an unknown Protocol_Feature, maps a feature to a capability the entry doesn't have, maps a feature to a capability of a different kind, or gives a default outside a setting's range.
5. WHEN a contributor adds a device model in Mission Control, THE form SHALL let them choose a Connection_Protocol, map its features to the model's capabilities, and set defaults, without code.
6. THE Gateway SHALL send each Observation and check under the capability name that the device's registry entry maps, never under a name fixed in its code.
7. THE Gateway SHALL report which Connection_Protocols, at which versions, it speaks.
8. IF a Gateway_Device's Connection_Protocol is one its Gateway doesn't speak, THEN THE Device_Card SHALL say that the Gateway needs updating and show the command that updates it.
9. WHEN the owner runs the Gateway's update command, THE Gateway SHALL replace its program with the current one, keep its token and every Device_Login, and start again.
10. WHEN the program version a Gateway last reported with a device's checks is older than the program Animates offers, THE Device_Card SHALL say that a newer gateway program is available, name the version the Gateway runs, and show the command that updates it.
11. THE Gateway program SHALL declare its version, and every change to the program SHALL raise that version, so that a Gateway running an older program can tell. A test SHALL fail when the program changes and its version does not.

## Changes from iteration

Requirements updated by GoodVibes from requests made while building.

| Date | Requirement | Change | Request | Commit |
|---|---|---|---|---|
| 2026-11-16 | 2.8 | New: the Gateways_Panel stops showing the install line once its Gateway connects. | "I would like that it now would hide that curl URL" | 253afcd |
| 2026-11-16 | 4.4 | A running Gateway uses a replaced Device_Login within seconds, without a restart. | "can you use the animates mcp to see why our Deck cam… is not connected?" | 88e9c65 |
| 2026-11-20 | 9.10, 9.11 | New: the card says when a newer gateway program is available, and every program change must raise its version. Gateway 0.2.1 changed twice without a new version, so the Mac never knew to update. | "rather than add a story for version stuff can you just do it now" | 3db31b5 |
