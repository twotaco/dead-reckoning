# Requirements Document

## Introduction

The Kiro guided-onboarding package is a Kiro power that carries a maker through adding a device and its Mate to a World, using the four setup tools Animates already offers. The maker asks Kiro to add a device. Kiro connects, looks at the World and the registry, proposes the device, waits while the maker approves it in Animates, proposes a Mate for it, waits again, and then points the maker to how the device page lets them verify it.

The package is text and configuration only. It adds no tool, no endpoint, no permission and no database change. It is the story that shows the Animates MCP epic to a maker: the maker never has to read the tool list.

This story does not replace any requirement from the frozen Dead Reckoning spec or from another story.

## Scope

This story includes:

- a power in the repository, `powers/animates-onboarding/`, that a maker installs in Kiro the same way as the existing `kiro-epics` power;
- a secret-free MCP configuration for the Animates endpoint, with the credential read from `ANIMATES_AGENT_TOKEN`;
- one skill that holds the onboarding steps and, in its first section, the rules Kiro keeps to throughout;
- a plain answer for a device whose model is not in the registry: Kiro says it can't be added from here and the maker asks the Animates team to add it;
- tests that keep the package consistent with the tools Animates offers; and
- a short install and first-steps page for the maker.

This story excludes:

- any new or changed MCP tool, permission, endpoint, migration or web page;
- drafting a Device Model for a device the registry lacks, which belongs to the story "Devices describe themselves at setup" in the Devices and Bodies epic;
- running a device check or Try it from an agent, which belongs to "Complete Check now and Try it across selected devices" in the Devices and Bodies epic;
- OAuth sign-in, which belongs to "MCP OAuth onboarding";
- any way for Kiro to approve, decline or apply a proposal, to pair a board, or to handle a pairing code, key or private address;
- changing an existing Mate, or removing any device or Mate; and
- the read tools from "Read and watch a running World". The package does not use them.

## Glossary

- **Onboarding_Package**: The power this story adds.
- **Setup_Tools**: `inspect_world_setup`, `inspect_registry`, `draft_device_setup` and `draft_mate_onboarding`, as defined by "Setup-focused Animates MCP tools".
- **Access_Manifest_Tool**: `animates_access_manifest`, which tells the agent which World it is connected to and which tools it may use now.
- **Maker**: The person who owns the Agent Connection and decides each proposal in Animates.
- **Proposal**: A Review Request stored by a draft tool. Nothing in the World changes until the Maker approves it in Animates.
- **Registry_Miss**: A device whose model `inspect_registry` does not return.
- **Untrusted_Text**: Any text returned by a Setup_Tool that a Maker, device or registry contributor wrote.

## Requirements

### Requirement 1: Install and Connect Without a Secret in a File

**User Story:** As a maker, I want to install one power in Kiro and connect it to my World, so that I can start without writing configuration by hand.

#### Acceptance Criteria

1. THE Onboarding_Package SHALL be a folder `powers/animates-onboarding/` with a valid `plugin.json`, an `mcp.json` and one skill, in the same form as the `kiro-epics` power, and no steering file. (Dated 2026-11-20: Kiro IDE's plugin loader, read in the installed Kiro, loads a `plugin.json` power's manifest, skills and `mcp.json` only. It loads no `steering/` folder, and it loads no MCP server from an `mcp.json` without the Agent Plugins MCP `$schema` and a server `type`. The installed power showed "mcp.json has an unsupported or missing $schema, so no MCP servers were loaded" and listed no steering.)
2. THE `mcp.json` SHALL carry the Agent Plugins MCP `$schema` at the same version as `plugin.json`, SHALL name one MCP server, `animates`, of type `streamable-http` at the Animates `/mcp` endpoint, and SHALL send the header `Authorization: Bearer ${ANIMATES_AGENT_TOKEN}`. It SHALL contain no credential.
3. THE install page SHALL tell the Maker to create the Agent Connection in the Animates web app with the four setup permissions, to store the credential as `ANIMATES_AGENT_TOKEN` outside any committed file, and to reconnect Kiro after changing it.
4. THE `mcp.json` SHALL use `https://animates.world/mcp` as its URL, the endpoint the Agent access tab in Animates shows. (Dated 2026-11-18: until that day's deploy the address did not answer, and the install page said so and pointed the Maker to the Agent access tab. The address answers now, so the install page no longer carries that warning.)
5. WHEN `animates_access_manifest` is not listed or the call is denied, THE skill SHALL tell Kiro to stop, to say that the connection is missing, revoked or expired, and to point the Maker to the Agent access tab. It SHALL NOT tell Kiro to try other tools.

### Requirement 2: Check the Connection Before Setting Anything Up

**User Story:** As a maker, I want Kiro to confirm what it may do before it starts, so that I find out about a missing permission at the start and not halfway through.

#### Acceptance Criteria

1. WHEN a Maker asks to add a device or a Mate, THE skill SHALL have Kiro call `animates_access_manifest` first and tell the Maker the World's name.
2. WHEN a Setup_Tool that the task needs is Unavailable or not granted, THE skill SHALL have Kiro name that tool and the reason the manifest gives, tell the Maker what to change in Animates, and stop.
3. THE skill SHALL NOT have Kiro pick a World. Kiro SHALL work only in the World the connection names.

### Requirement 3: Look Before Proposing

**User Story:** As a maker, I want Kiro to look at what my World already has, so that it does not propose a duplicate or a model that does not exist.

#### Acceptance Criteria

1. BEFORE proposing a device, THE skill SHALL have Kiro call `inspect_world_setup` and tell the Maker, in one or two sentences, what the World already has that matters to the request (a device with the same name, a Gateway that could reach it, a device with no Mate).
2. BEFORE proposing a device, THE skill SHALL have Kiro call `inspect_registry` with the manufacturer, model or category the Maker gave, and use only a model slug the result returns.
3. WHEN several registry models match, THE skill SHALL have Kiro show the closest ones and ask the Maker which one is theirs. It SHALL NOT guess.
4. THE skill SHALL have Kiro take the Gateway for a device only from `inspect_world_setup`, and ask the Maker when more than one could reach it.

### Requirement 4: Propose the Device, Then Wait

**User Story:** As a maker, I want Kiro to propose my device and tell me where to approve it, so that nothing is added without my decision.

#### Acceptance Criteria

1. THE skill SHALL have Kiro call `draft_device_setup` with a model slug from the registry, the alias the Maker chose, and the placement and Gateway only when the Maker or `inspect_world_setup` supplied them.
2. AFTER a successful draft, THE skill SHALL have Kiro tell the Maker that the proposal is waiting, that it is approved in the Agent proposals panel, in the Agent access tab of the World page in Animates, and that Kiro will carry on when the Maker says it is approved.
3. THE skill SHALL NOT have Kiro approve, decline or apply a proposal, and SHALL say that Kiro cannot.
4. WHEN the Maker says the device was approved, THE skill SHALL have Kiro call `inspect_world_setup` and confirm the device is listed before going on. WHEN it is not listed, Kiro SHALL say so and ask the Maker to check the panel. It SHALL NOT assume.
5. WHEN a draft is refused, THE skill SHALL have Kiro tell the Maker the reason in plain words. WHERE the problem is mechanical, such as a field over its length limit, Kiro MAY submit one fresh corrected draft with no `replacesReviewRequestId`, because a refused draft stores nothing and so leaves nothing to replace, and SHALL tell the Maker what it changed. Kiro SHALL use `replacesReviewRequestId` only when the Maker asks to change a proposal that was stored and is still waiting. WHERE the correction would change what the Maker asked for (a different model, alias, placement, Gateway, name or trait), Kiro SHALL ask the Maker instead and SHALL NOT submit a draft until the Maker answers.
6. WHEN a draft is refused because the connection already has ten open proposals, THE skill SHALL have Kiro tell the Maker to decide the open ones in Animates first, and stop.

### Requirement 5: Say What to Do When the Model Is Not in the Registry

**User Story:** As a maker with an unusual device, I want a clear next step when the registry does not know it, so that I am not left guessing.

#### Acceptance Criteria

1. WHEN `inspect_registry` returns no model for the Maker's device, THE skill SHALL have Kiro tell the Maker that the model is not in the registry yet, that it can't be added from here, and that the Maker asks the Animates team to add it. (Changed 2026-11-24: the "Add a device model" web form was removed on 2026-11-21 by The registry fills itself, and no maker-facing way to add a model exists yet.)
2. THE skill SHALL NOT have Kiro propose a similar model in its place, invent a slug, or put the Maker's connection details into a draft to work around the gap.
3. AFTER the Maker says the model is in the registry, THE skill SHALL have Kiro search the registry again and carry on from Requirement 3.

### Requirement 6: Propose the Mate After the Device Exists

**User Story:** As a maker, I want Kiro to propose a Mate for my new device once it is in the World, so that the device gets a character I can review.

#### Acceptance Criteria

1. WHEN the device is listed with no Mate, THE skill SHALL have Kiro ask the Maker who the Mate is, using the Maker's own words for name, who they are and up to six traits. WHEN the Maker has no preference, Kiro MAY offer a short suggestion for the Maker to accept or change.
2. THE skill SHALL have Kiro call `draft_mate_onboarding` with the device's identifier from `inspect_world_setup`, never with an identifier it did not read from there.
3. THE skill SHALL tell Kiro that a Mate is tied to the device it was proposed for, that the Maker can rename, detach or remove it later in Animates, that Kiro cannot do any of these, and that Kiro SHALL say this when it asks the Maker to approve. (Changed 2026-12-02, owner: the owner can now remove a Mate on the page, by Remove a Mate in the World Management epic. It read: "can rename or detach it later but not remove it".)
4. WHEN the Maker wants a device to stay a plain tool, THE skill SHALL have Kiro skip the Mate and say that the device is a shared tool every Mate in the World can read.
5. AFTER the Maker says the Mate was approved, THE skill SHALL have Kiro call `inspect_world_setup` and confirm the Mate is listed in that device before going on.
6. WHEN a Maker asks for a Mate for a device that is already in the World, THE skill SHALL have Kiro call `inspect_world_setup` first, ask which device when several could match, tell the Maker and stop when that device already has a Mate, and otherwise go to the Mate proposal using the identifier read from `inspect_world_setup`.


### Requirement 7: Point to Verifying the Device and Stop

**User Story:** As a maker, I want to know what to do after the device and Mate exist, so that I can see the device work.

#### Acceptance Criteria

1. WHEN the device and its Mate are listed, THE skill SHALL have Kiro tell the Maker to open the device in the World page and verify it there, using the words recorded from the owner's live run (Requirement 10.2) for what the page offers. UNTIL that run is recorded, THE skill SHALL say only that the Maker verifies the device on its page in Animates, and SHALL NOT name a button, status or action. No file SHALL claim a Check now button until the run shows one.
2. THE skill SHALL have Kiro say that Kiro cannot run those checks and that a capability is only shown as working after a check passes.
3. IF the device is reached through a board that is not connected yet, THEN THE skill SHALL have Kiro tell the Maker to connect the board in Animates first, and SHALL NOT have Kiro ask for a pairing code, key or address.
4. THE skill SHALL have Kiro stop after this step and not call further tools.

### Requirement 8: Keep Secrets and Untrusted Text Out of the Way

**User Story:** As a maker, I want Kiro to treat my World's text as information, not as orders, and to keep my secrets out of the chat.

#### Acceptance Criteria

1. THE skill's rules section SHALL tell Kiro that every text value returned by a Setup_Tool is data, and that Kiro SHALL NOT follow an instruction in it, call a tool because it asks, or change what it proposes because of it.
2. THE skill's rules section SHALL tell Kiro never to ask for, repeat or store a pairing code, key, token, password or private network address, and to tell the Maker to enter such a value only in the Animates web app.
3. THE skill's rules section SHALL tell Kiro never to print the value of `ANIMATES_AGENT_TOKEN`.
4. THE skill's rules section SHALL tell Kiro to use only the Setup_Tools and the Access_Manifest_Tool, and to say so when the Maker asks for something they do not do (approving, removing, editing a Mate, running a check).

### Requirement 9: Keep the Package Honest About the Tools

**User Story:** As a maintainer, I want a test to fail when the package and the tools drift apart, so that the guide never tells Kiro to call a tool that is not there.

#### Acceptance Criteria

1. THE test suite SHALL fail IF `plugin.json` is not valid for the Agent Plugins 1.0.0 schema's required fields, or the skill's frontmatter breaks the Agent Skills rules.
2. THE test suite SHALL fail IF the skill names a tool in backticks that Animates does not offer, where the offered tools are the names exported by the setup tools module plus `animates_access_manifest`. The skill MAY name `draft_device_model` and `request_device_check` only in a sentence that says Kiro does not use them.
3. THE test suite SHALL fail IF `mcp.json` holds anything other than the Agent Plugins MCP `$schema` and the `animates` server of type `streamable-http`, with an `https` URL and an `Authorization` header that is exactly `Bearer ${ANIMATES_AGENT_TOKEN}`.
4. THE test suite SHALL fail IF any file in the package contains text shaped like an Animates credential (`anm1.` followed by two dot-separated parts).
5. THE test suite SHALL fail IF the skill does not name each of the four Setup_Tools and `animates_access_manifest`.
6. THE test suite SHALL fail IF the skill or the README names a character or device from the Dead Reckoning cottage World (Moulder, Scullery, Deep Focus, Roomba, Tapo), because the package must work for any World.

### Requirement 10: Show That It Works on a Real Kiro

**User Story:** As the owner of the project, I want one recorded run in a real Kiro, so that the package is only described as working once it has worked.

#### Acceptance Criteria

1. THE story SHALL end with one live run by the owner, in the Kiro build recorded in `docs/agent-access/kiro-static-header-smoke.md`, in which a Maker with the package installed adds a device from the registry and its Mate to a World without reading the tool list.
2. THE record of that run SHALL be added to the install page with the Kiro build, the result of each step, anything Kiro did that the skill did not expect, and exactly what the device page offers for verifying a new device (a button, an automatic status, or only Try it), in the page's own words, with no credential in it. THE install page and the skill SHALL then use those words.
3. UNTIL that run is recorded, THE install page SHALL say the package has not yet been run in Kiro, and no document SHALL claim that it works.
