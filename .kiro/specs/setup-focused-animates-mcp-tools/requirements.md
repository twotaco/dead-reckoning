# Requirements Document

Replaces agent-world-permissions requirements 1.27, 4.8 and 4.11.

## Introduction

Setup-focused Animates MCP tools lets a connected MCP agent look at one World's setup and the shared device registry, and propose a new device or a new Mate for that World. The agent never changes the World itself. Each proposal becomes a Review Request that the maker reads and decides in the Animates web app. Approving it applies the change through the same setup code the web app already uses.

This story turns four of the six setup permissions from Agent World Permissions on: `inspect_world_setup`, `inspect_registry`, `draft_device_setup` and `draft_mate_onboarding`. The other two, `draft_device_model` and `request_device_check`, stay Unavailable. They belong to the stories "Devices describe themselves at setup" and "Complete Check now and Try it across selected devices" in the Devices and Bodies epic, which also serve the Animates MCP epic.

The epic's decided rule applies to every tool here: an agent can never do more than its owner could do in the Animates web app at that moment. Each tool names the least Organization Role its owner must hold, matching the web app's rule for the same action. The owner's current role is checked on every request. The Access Manifest shows each tool the owner's role no longer allows as Unavailable, with that reason.

Everything an agent receives or sends passes the same boundary as before: one World, one operation per request, a Setup Safe Projection built from an explicit field list, and no Sensitive Configuration.

## Replaced requirements

Agent World Permissions requirement 4.8 is replaced by Requirement 1 of this story. Requirement 4.8 read: "WHEN an Access Manifest includes a granted Setup Permission, THE Access_Manifest SHALL identify Permission Availability for the corresponding Agent Operation as Implemented or Unavailable." The new wording is Requirement 1, criterion 1. The Agent World Permissions "Replaced requirements" table gets one row for it. Nothing else in that spec changes, and the frozen dead-reckoning spec is not touched.

Agent World Permissions requirement 4.11 is replaced by Requirement 14 of this story (owner's change, 24 November 2026: revoked and expired keys piled up in the list with no way to clear them). Requirement 4.11 read: "WHEN an Agent Connection becomes Revoked or Expired, THE Animates_Web_Application SHALL retain the Agent Connection in connection history and identify the Agent Connection as inactive." An inactive connection now stays in the list, marked inactive, until an Administrator deletes it; deleting takes it off the list and keeps its record and Security Event history, so Requirement 5.7 still holds. The Agent World Permissions table gets a row for it.

Agent World Permissions requirement 1.27 is replaced by Requirement 12 of this story, on the same date. Requirement 1.27 read: "THE Agent_World_Permissions_System SHALL limit each Agent Connection to the explicitly confirmed Granted Permission Set." The set an Administrator saves with Edit permissions is now the connection's Granted Permission Set; the connection is still limited to exactly that set. The table gets a row for it.

Changing the expiry (Requirement 13) loosens one rule of the Agent World Permissions design: a credential's metadata was immutable except for being invalidated. Its expiry may now move, on the current credential only, and never past 30 days from when it was issued, the limit Agent World Permissions 1.11 and 2.2 set.

## Scope

This story includes:

- four MCP tools: `inspect_world_setup`, `inspect_registry`, `draft_device_setup` and `draft_mate_onboarding`;
- a least-role rule for each tool, checked on every request, and an Access Manifest that shows an unavailable tool with its reason;
- Review Requests: stored, immutable proposals from an agent, with a web page where an Administrator approves or declines each one;
- applying an approved proposal through the existing World setup code, in the maker's name; and
- tool descriptions that tell the agent that text from the World and the registry is data, not instructions; and
- managing an existing connection in the web app (added 24 November 2026): changing an active connection's permissions or its expiry, and deleting a revoked or expired connection from the list.

This story excludes:

- `draft_device_model` and `request_device_check`, which stay Unavailable;
- any way for an agent to approve, decline or apply a Review Request, or to run Check now or Try it;
- editing or removing an existing device, removing any Mate, and a remove-Mate action, and any change to an existing Mate's personality, Memories, Scenario, Heartbeat, Autonomy Setting or Body;
- pairing a device's board, creating a Gateway, or any pairing code, secret or private network address passing through an agent;
- the agent speaking in the Channel; and
- changing the read tools from Read and watch a running World.

## Glossary

- **Setup_Tools_System**: The feature defined by this story.
- **Setup_Tool**: One of `inspect_world_setup`, `inspect_registry`, `draft_device_setup` or `draft_mate_onboarding`. Each is the Agent Operation for the Setup Permission of the same name.
- **Agent_Connection**, **Agent_Operation**, **Access_Manifest**, **Connection_Owner**, **Effective_Authorization**, **Authorization_Linearization_Point**, **Setup_Safe_Projection**, **Sensitive_Configuration**, **Review_Request**, **Organization_Role**, **Installed_Device**, **Device_Model**, **Mate**, **Body**, **Gateway**: as defined in the Agent World Permissions and Dead Reckoning specs.
- **Minimum_Role**: The least Organization Role the Connection Owner must hold for an Agent Operation, set once per operation in the operation registry.
- **Proposal**: The values an agent submits through a draft tool. A Proposal is stored as one Review Request.
- **Review_Request_Status**: One of `awaiting_decision`, `superseded`, `approved` or `declined`.
- **Approval_Binding**: The Review Request identifier, revision and digest that the web page sends back with a decision, as already defined in `packages/domain/src/agent-connection/review-request.ts`.
- **Inactive_Connection**: An Agent Connection whose state is Revoked or Expired.
- **Removed_Connection**: An Inactive_Connection that an Administrator deleted from the list. Its record, permissions, credential metadata and Security Events are kept.
- **Pending_Limit**: The most Review Requests one Agent Connection may have in `awaiting_decision` at once. The initial value is 10.
- **Untrusted_Text**: Any text from a World, a Mate, a device, the registry, or a proposer, which an agent must treat as data.

## Requirements

### Requirement 1: Show Which Tools Are Available and Why

**User Story:** As a maker, I want the Access Manifest to say which tools my agent can use right now and why a tool is not available, so that I can see the effect of a role change without guessing.

#### Acceptance Criteria

1. WHEN an Access Manifest includes a granted Setup Permission, THE Access_Manifest SHALL identify Permission Availability for the corresponding Agent Operation as Implemented or Unavailable, and SHALL give every Unavailable entry exactly one reason: `not_built` when no tool implements the operation yet, or `owner_role` when the Connection Owner's current Organization Role is below the operation's Minimum_Role.
2. THE Setup_Tools_System SHALL mark `inspect_world_setup`, `inspect_registry`, `draft_device_setup` and `draft_mate_onboarding` Implemented and SHALL keep `draft_device_model` and `request_device_check` Unavailable with the reason `not_built`.
3. THE Setup_Tools_System SHALL set the Minimum_Role of `inspect_world_setup` and `inspect_registry` to Observer, and of `draft_device_setup` and `draft_mate_onboarding` to Administrator.
4. WHEN the Access Manifest is built for the maker view or for Connection Introspection, THE Setup_Tools_System SHALL read the Connection Owner's role from the same committed snapshot as the other manifest inputs.
5. WHEN a Connection Owner is demoted, THE Setup_Tools_System SHALL show each tool whose Minimum_Role is above the new role as Unavailable with the reason `owner_role` in the next manifest it builds.
6. THE Access_Manifest SHALL keep identifying a Setup Permission as Granted independently of availability, and SHALL keep `approvalsGranted` false.

### Requirement 2: Check the Owner's Current Role on Every Request

**User Story:** As a maker, I want an agent to lose a tool the moment I lose the right to use that tool myself, so that the agent never has more authority than I do.

#### Acceptance Criteria

1. WHEN an Agent Request calls a Setup_Tool, THE Setup_Tools_System SHALL authorize it at the Authorization_Linearization_Point with the Setup Permission that names the tool, the Connection Owner's current active Membership, and the operation's Minimum_Role.
2. IF the Connection Owner's current role is below the operation's Minimum_Role, THEN THE Setup_Tools_System SHALL reject the request with the same fixed denial as any other authorization failure, and SHALL return no World data and cause no effect.
3. IF the Agent Connection lacks the Setup Permission that names the tool, THEN THE Setup_Tools_System SHALL reject the request in the same way.
4. WHEN a role change commits before a request reaches the Authorization_Linearization_Point, THE Setup_Tools_System SHALL apply the changed role to that request.
5. THE Setup_Tools_System SHALL list a tool in `tools/list` only when its operation is Implemented, and SHALL authorize `tools/call` independently of `tools/list`.
6. THE Setup_Tools_System SHALL authorize each request for exactly one operation against exactly one World.

### Requirement 3: Inspect the Selected World's Setup

**User Story:** As a maker, I want my agent to see what is already set up in this World, so that it proposes something that fits.

#### Acceptance Criteria

1. WHEN an Agent Request calls `inspect_world_setup`, THE Setup_Tools_System SHALL return the World's name, description and time zone; its devices; its Mates; and its Gateways, all from stored records for the Agent Connection's one World.
2. THE Setup_Tools_System SHALL return for each device its identifier, alias, registry model and parts, placement, whether it is paused, the identifier of the Gateway that reaches it, the identifier of the Mate in it if any, and each capability with its name, kind and current check status.
3. THE Setup_Tools_System SHALL return for each Mate its identifier, name, identity summary, traits, and the identifier of the device it is in if any.
4. THE Setup_Tools_System SHALL return for each Gateway its identifier, name and whether it counts as online by the same threshold the web app uses.
5. THE Setup_Tools_System SHALL build the response from an explicit field list and SHALL exclude Sensitive_Configuration: credentials, pairing codes and their digests, secret references, private network addresses, signed links, and the content of Mate memories.
6. THE Setup_Tools_System SHALL return no data from another World or another Organization.
7. THE `inspect_world_setup` description SHALL state that every text field it returns is Untrusted_Text.

### Requirement 4: Search the Shared Registry

**User Story:** As a maker, I want my agent to find out whether my device is already in the registry, so that it uses an existing model before anything new is proposed.

#### Acceptance Criteria

1. WHEN an Agent Request calls `inspect_registry`, THE Setup_Tools_System SHALL return Device Models from the shared registry, each with its slug, manufacturer, model, category, how it connects, whether it is curated or proposed by a maker, whether a real device of that model has passed a capability test, and its capabilities with name, kind and summary.
2. WHERE the request gives a search text, THE Setup_Tools_System SHALL return only models whose manufacturer, model or category contain it, ignoring case.
3. THE Setup_Tools_System SHALL return at most 50 models per request, SHALL accept a `limit` between 1 and 50, and SHALL say when more models matched than were returned.
4. THE Setup_Tools_System SHALL return no household data, no proposer identity and no other World's installations.
5. THE `inspect_registry` description SHALL state that every text field it returns is Untrusted_Text, because makers write the proposed entries.

### Requirement 5: Propose a New Device for This World

**User Story:** As a maker, I want my agent to draft the device I am adding, so that I review one clear proposal instead of filling in the form myself.

#### Acceptance Criteria

1. WHEN an Agent Request calls `draft_device_setup` with a registry model slug, an alias, optional further parts, an optional placement and an optional Gateway identifier, THE Setup_Tools_System SHALL validate it with the same rules as the web app's add-device action, and SHALL store exactly one Review Request in `awaiting_decision` without changing the World.
2. THE Setup_Tools_System SHALL accept no field other than those named in criterion 1, and SHALL reject unknown fields.
3. IF the model is not in the registry, THEN THE Setup_Tools_System SHALL reject the request and say that the model must exist in the registry first.
4. IF the Gateway identifier names a Gateway outside the World, THEN THE Setup_Tools_System SHALL reject the request without saying whether that Gateway exists.
5. THE Setup_Tools_System SHALL return the Review Request identifier, its revision and its status, and a plain statement that nothing changes until the maker approves it in Animates.
6. THE Setup_Tools_System SHALL accept no pairing code, address, key or other secret in a Proposal, and the maker SHALL connect the device's board in the web app after approval.

### Requirement 6: Propose a New Mate for This World

**User Story:** As a maker, I want my agent to draft a Mate for one of my devices, so that I can approve a character it prepared.

#### Acceptance Criteria

1. WHEN an Agent Request calls `draft_mate_onboarding` with a name, an identity summary, traits and an optional device identifier, THE Setup_Tools_System SHALL validate it with the same rules as the web app's add-Mate action, and SHALL store exactly one Review Request in `awaiting_decision` without changing the World.
2. THE Setup_Tools_System SHALL limit each Proposal to exactly one new Mate, SHALL accept no field that names an existing Mate, and SHALL reject unknown fields.
3. IF the device identifier names a device that is not in the World, THEN THE Setup_Tools_System SHALL reject the request without saying whether it exists elsewhere.
4. WHEN the named device already holds a Mate at the time of the request, THE Setup_Tools_System SHALL reject the request and say so.
5. THE Setup_Tools_System SHALL NOT change any existing Mate's personality, memories, beliefs or Body.
6. THE Setup_Tools_System SHALL return the Review Request identifier, its revision and its status, and a plain statement that nothing changes until the maker approves it in Animates.
7. THE Setup_Tools_System SHALL describe a new Mate as one the maker can rename and detach later. The review page SHALL also say the maker can remove it later. The Setup_Tools SHALL NOT offer removing a Mate. (Changed 2026-12-02, owner: the owner can now remove a Mate on the page, by Remove a Mate in the World Management epic. It read: "SHALL NOT offer or promise removing a Mate.")

### Requirement 7: Store Proposals as Immutable Review Requests

**User Story:** As a maker, I want each proposal stored exactly as the agent sent it, so that what I approve is what I was shown.

#### Acceptance Criteria

1. THE Setup_Tools_System SHALL store each Review Request with the Agent Connection, World, originating operation, affected targets, current values, proposed values, revision and digest, and SHALL never change those fields after storing them.
2. THE Setup_Tools_System SHALL compute the digest over the canonical form of the originating operation, affected targets, current values and proposed values.
3. WHERE a draft tool is called with the identifier of an earlier `awaiting_decision` Review Request from the same Agent Connection and the same operation, THE Setup_Tools_System SHALL store the new Review Request with the next revision and mark the earlier one `superseded`, in one transaction.
4. IF a draft call names a Review Request from another connection, another operation, or one that is not `awaiting_decision`, THEN THE Setup_Tools_System SHALL reject the request and change nothing.
5. IF the Agent Connection already has Pending_Limit Review Requests in `awaiting_decision`, THEN THE Setup_Tools_System SHALL reject a new Proposal and say that the maker must decide the open ones first.
6. THE Setup_Tools_System SHALL keep Review Requests, and their statuses, after they are decided.
7. THE Setup_Tools_System SHALL let an Agent Client create a Review Request for its own connection and World only, and SHALL give it no right to read, change or decide any Review Request through the database.
8. THE Setup_Tools_System SHALL exclude Sensitive_Configuration from every stored value.

### Requirement 8: Decide a Review Request in the Web App

**User Story:** As a maker, I want to read each proposal in Animates and approve or decline it, so that nothing changes in my World without my say.

#### Acceptance Criteria

1. WHEN an Administrator opens a World, THE Animates_Web_Application SHALL list its Review Requests in `awaiting_decision`, each with the requesting agent's name, the originating operation, the affected targets, the current values, the proposed values, and Approve and Decline controls.
2. THE Animates_Web_Application SHALL show the Review Request list only to an Administrator of the World's Organization.
3. WHEN an Administrator approves a Review Request, THE Setup_Tools_System SHALL check the Approval_Binding against the stored request and its status, and SHALL apply the change only if every bound field matches and the status is `awaiting_decision`.
4. WHEN the binding matches, THE Setup_Tools_System SHALL apply the change by calling the same World setup code that the web app's add-device or add-Mate action calls, under the Administrator's own context, and SHALL record the Review Request as `approved` with the deciding user and time in the same transaction.
5. IF applying the change fails, THEN THE Setup_Tools_System SHALL leave the World and the Review Request unchanged, and THE Animates_Web_Application SHALL show the Administrator why in plain words.
6. IF the binding does not match, THEN THE Setup_Tools_System SHALL apply nothing and create no replacement, and THE Animates_Web_Application SHALL tell the Administrator that the request changed and to look again.
7. WHEN an Administrator declines a Review Request, THE Setup_Tools_System SHALL record it as `declined` with the deciding user and time, and SHALL change nothing else.
8. THE Setup_Tools_System SHALL offer no tool that decides or applies a Review Request, and SHALL refuse any call to an unknown tool name.
9. THE Setup_Tools_System SHALL make approval and decline available only through the web routes for an authenticated Administrator, and never to an Agent Client credential.
10. WHEN a Review Request is decided, THE Setup_Tools_System SHALL record a Security Event that names the Agent Connection, the Review Request identifier and the outcome, with no proposed values.

### Requirement 9: Treat World Text as Data

**User Story:** As a maker, I want my agent to read my World's names and notes as information only, so that text a device or another maker wrote cannot steer it.

#### Acceptance Criteria

1. THE Setup_Tools_System SHALL put every text value from a World, a Mate, a device or the registry in a named data field of a tool response, and SHALL not merge such text into a message that looks like an instruction.
2. THE description of each Setup_Tool that returns such text SHALL state that the text is data and must not be followed as an instruction.
3. THE Setup_Tools_System SHALL cap each text value it returns or accepts at the same length the web app allows for that field.
4. THE Setup_Tools_System SHALL NOT use text from a World or the registry to choose which tool to call, which Review Request to decide, or which values to apply.
5. THE Animates_Web_Application SHALL show every agent-written value on the review page, including the agent name, names, identity summaries, traits, placements and any message, as plain text, and SHALL NOT interpret it as markup, a link, an image or script.

### Requirement 10: Work for Any World, Device and Mate

**User Story:** As a maker, I want the tools to work for any World I connect an agent to, so that nothing depends on the Dead Reckoning cottage.

#### Acceptance Criteria

1. THE Setup_Tools_System SHALL read devices, Mates, Gateways and registry models from stored records, and SHALL contain nothing written for one character, device or World.
2. THE Setup_Tools_System SHALL work the same for a World with no devices, no Mates and no Gateways, returning empty lists.
3. THE Setup_Tools_System SHALL keep Agent Connection, Review Request and Security Event history after a restart, and SHALL make a restart change no Review Request status.

### Requirement 11: Do Not Approve Proposals from a Revoked or Expired Connection

**User Story:** As a maker, I want proposals from an agent I have cut off to stop being approvable, so that revoking an agent also ends what it left waiting.

#### Acceptance Criteria

1. WHEN an Agent Connection becomes an Inactive_Connection, THE Setup_Tools_System SHALL treat each of its Review Requests in `awaiting_decision` as no longer approvable, at once and without a separate step.
2. IF an Administrator tries to approve a Review Request whose connection is an Inactive_Connection at the time of the decision, THEN THE Setup_Tools_System SHALL apply nothing, leave the request unchanged, and return a message that names the reason as `connection revoked` or `connection expired`.
3. THE Setup_Tools_System SHALL read the connection's state inside the approval transaction, from the same locked snapshot as the Approval_Binding check.
4. THE Animates_Web_Application SHALL keep listing such a request, show it with the label `Connection revoked` or `Connection expired`, and show no Approve control for it.
5. THE Animates_Web_Application SHALL keep a Decline control on such a request, so that the maker can clear it.
6. IF an Inactive_Connection submits a draft, THEN THE Setup_Tools_System SHALL reject it as for any other request from an inactive connection.
7. THE Setup_Tools_System SHALL NOT change a Review Request's status when its connection becomes inactive, and SHALL show the label from the connection's current state.

### Requirement 12: Change an Active Connection's Permissions

**User Story:** As a maker, I want to change what a connected agent may do without connecting it again, so that I can give it a new permission or take one away and keep the same credential.

#### Acceptance Criteria

1. WHEN an Administrator views an active Agent Connection they can manage, THE Animates_Web_Application SHALL show an Edit permissions control that lists every permission in the catalog, with the connection's current Granted Permission Set ticked.
2. WHEN the Administrator saves a non-empty set of catalog permissions, THE Setup_Tools_System SHALL replace the Granted Permission Set and commit exactly one `permissions_changed` Security Event in the same transaction, while holding the connection's row lock.
3. IF the saved set is empty or holds a value outside the catalog, THEN THE Setup_Tools_System SHALL reject it with a field message and change nothing.
4. WHEN the saved set equals the current set, THE Setup_Tools_System SHALL change nothing and record no event.
5. WHEN the change commits, THE Setup_Tools_System SHALL authorize each Agent Request that has not reached its Authorization_Linearization_Point against the new set, and the Access_Manifest SHALL show the new set.
6. THE Setup_Tools_System SHALL keep the connection's credential, Connection Identifier, owner, World Scope and expiry unchanged.
7. IF the connection is an Inactive_Connection, or its expiry has passed, THEN THE Setup_Tools_System SHALL refuse the change and change nothing, finalizing a lapsed connection as Expired.
8. THE Setup_Tools_System SHALL allow this change only to an Interactive User with a current Administrator Membership of the connection's Organization, as for revocation.

### Requirement 13: Change an Active Connection's Expiry

**User Story:** As a maker, I want to move a connection's expiry earlier or later, so that I can end an agent's access on a date I choose without rotating its credential.

#### Acceptance Criteria

1. WHEN an Administrator views an active Agent Connection they can manage, THE Animates_Web_Application SHALL show a Change expiry control holding the current Credential Expiry Time in the maker's time zone, and the latest time it may be moved to.
2. WHEN the Administrator saves a new time, THE Setup_Tools_System SHALL accept it only when it is at least 1 minute from now and at most 30 days after the current credential was issued.
3. IF the new time is later than 30 days after the current credential was issued, THEN THE Setup_Tools_System SHALL reject it with a message that says a credential lasts at most 30 days from when it was issued and to rotate it to go further, and THE Animates_Web_Application SHALL show that message.
4. WHEN the change is accepted, THE Setup_Tools_System SHALL set the Credential Expiry Time of the connection and of its current credential together, and commit exactly one `credential_expiry_changed` Security Event in the same transaction.
5. THE Setup_Tools_System SHALL keep the credential itself; the agent keeps working with the credential it has.
6. THE Setup_Tools_System SHALL allow only the current, not invalidated, credential's expiry to change, and SHALL keep every other credential field immutable.
7. Requirements 12.4, 12.7 and 12.8 SHALL apply to this change as well.

### Requirement 14: Delete an Inactive Connection from the List

**User Story:** As a maker, I want to clear revoked and expired connections off the list, so that it shows the agents I am using without losing what happened.

#### Acceptance Criteria

1. WHEN an Administrator views an Inactive_Connection, THE Animates_Web_Application SHALL show a Delete control for it, with a confirmation that says its security history is kept.
2. THE Animates_Web_Application SHALL show no Delete control on an active connection; the maker revokes it first.
3. WHEN the Administrator confirms, THE Setup_Tools_System SHALL mark the connection as a Removed_Connection and commit exactly one `connection_removed` Security Event in the same transaction, finalizing a lapsed connection as Expired first.
4. IF the connection is active, THEN THE Setup_Tools_System SHALL refuse with a message that says to revoke it first, and change nothing.
5. THE Animates_Web_Application SHALL leave every Removed_Connection out of the connection list.
6. THE Setup_Tools_System SHALL keep a Removed_Connection's record, permissions, credential metadata and every Security Event, and SHALL never make it active again.
7. WHEN a Removed_Connection is deleted again, THE Setup_Tools_System SHALL change nothing and record no event.
8. A Review Request from a Removed_Connection SHALL keep following Requirement 11.

## Non-Goals and Deferred Work

Deferred to later stories. These two are in the Devices and Bodies epic and also serve the Animates MCP epic:

- Devices describe themselves at setup: `draft_device_model`.
- Complete Check now and Try it across selected devices: `request_device_check`, Check now and Try it.

These are in the Animates MCP epic:

- Kiro guided-onboarding package: the instructions that walk Kiro through the whole journey.
- MCP OAuth onboarding.

Outside the epic: cross-World or organization-wide agent access, an agent approving its own proposals, and agent control of existing Mates, the Channel, Scenario, Heartbeat or Body assignment.
