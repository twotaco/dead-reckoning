# Requirements Document

## Replaced requirements

Requirements here that a later story has taken over. The story named in a row is the only place that requirement is now edited. Stories add their own rows; nothing else in this spec changes.

| Requirement | Replaced by | Date |
|---|---|---|
| 1.3 (the six-item permission display in setup) | [Read and watch a running World](../read-and-watch-a-running-world/requirements.md), Requirement 1 | 2026-11-16 |
| 6.10 (the catalog SHALL contain exactly those six items) | [Read and watch a running World](../read-and-watch-a-running-world/requirements.md), Requirement 1 | 2026-11-16 |
| 4.8 (availability shown as Implemented or Unavailable, with no reason) | [Setup-focused Animates MCP tools](../setup-focused-animates-mcp-tools/requirements.md), Requirement 1 | 2026-11-17 |
| 1.27 (the Granted Permission Set is the one confirmed at setup) | [Setup-focused Animates MCP tools](../setup-focused-animates-mcp-tools/requirements.md), Requirement 12 | 2026-11-24 |
| 4.11 (a Revoked or Expired connection stays in the list) | [Setup-focused Animates MCP tools](../setup-focused-animates-mcp-tools/requirements.md), Requirement 14 | 2026-11-24 |

## Introduction

Agent World Permissions lets a maker connect a named MCP-compatible agent to Animates, grant an explicit set of setup permissions for exactly one World, inspect the resulting authority, and revoke access. The feature establishes the authority boundary for later Animates MCP setup tools. The feature does not itself add device onboarding, Mate onboarding, Device Model drafting, setup mutation, or Device Check execution tools.

Animates remains the complete web experience and the authoritative place where a maker creates connections, reviews access, reviews proposed setup changes, and approves consequential setup changes or physical actions. An MCP agent receives no authority from connection alone. Every later setup operation must map to an explicit grant, the connection owner's current authority, the selected World, and an implemented Animates operation.

This story uses manually configured static bearer credentials. Animates displays each raw credential exactly once through the successful web response that creates or rotates the credential. MCP OAuth onboarding is deferred to a planned story in the Animates MCP epic.

The feature extends the accepted Dead Reckoning authentication and authorization model without replacing existing Interactive User, Background Agent, or Environment Gateway principals. Tenant-owned records remain in Supabase PostgreSQL, database access remains subject to PostgreSQL row-level security, and the Hosted Web Service remains the application boundary.

## Relationship to the Approved Baseline

The approved Dead Reckoning requirements and design currently define Runtime Principal and Service Principal kinds as Interactive User, Background Agent, and Environment Gateway principals. This story requires one additive Agent Client principal kind and corresponding transaction context. The design phase must extend the principal model, runtime operation vocabulary, row-level-security policies, and isolation tests without repurposing an existing principal kind or weakening existing policies.

The approved design also lists a generalized agent platform as a non-goal. This story does not change that decision. The feature is limited to named, revocable, single-World connections and setup-specific grants for Animates MCP. Cross-World access, organization-wide authority, autonomous approval, character-life control, and general external-agent control remain outside scope.

The approved setup model authorizes setup changes through an Interactive User with a current Administrator role. This story preserves that decision for creating connections, changing grants, reviewing consequential setup proposals, and approving setup changes. No conflict with the accepted physical-action approval rules is resolved by this story; MCP agents remain ineligible to provide Human Approval.

## Scope

This story includes:

- a maker-facing Animates flow for naming and authorizing one MCP agent for one World;
- an explicit setup permission catalog with no permissions selected by default;
- a distinct, revocable Agent Client principal and finite-lived connection credentials;
- per-request Effective Authorization based on the connection, current owner authority, one World, one permission, and one implemented operation;
- human-readable and machine-readable access inspection;
- durable revocation and security history; and
- fail-closed integration with the existing Hosted Web Service, tenant transaction, and row-level-security boundaries.

This story excludes:

- implementation of the later MCP setup tools authorized by the permission catalog;
- cross-World, multi-World, or organization-wide agent access;
- implicit, inherited, wildcard, or default setup grants;
- permanent or non-revocable credentials;
- approval by an MCP agent of a consequential setup change, Device Check with a physical effect, or physical action;
- direct control of existing Mate personalities, Memories, the Channel, Scenario, Heartbeat, Autonomy Setting, or Body assignment;
- direct database access by an MCP agent;
- replacement of Animates web review and approval surfaces;
- MCP OAuth onboarding, authorization-server discovery, authorization codes, Proof Key for Code Exchange, redirects, client registration, Dynamic Client Registration, Client ID Metadata Documents, and automatic client reauthentication;
- recovery or redisplay of a raw Connection Credential after the one successful creation or rotation response; and
- a delayed credential exchange or separate connection activation step.

## Glossary

- **Agent_World_Permissions_System**: The Animates feature that creates, inspects, authorizes, expires, and revokes named MCP agent connections for one World.
- **Animates_Web_Application**: The maker-facing web experience hosted by the Hosted Web Service and used to create connections, inspect access, review requests, and make approvals.
- **MCP_Agent**: A named external MCP-compatible client connected by a maker. An MCP Agent is not a Mate, Director, Background Agent, Environment Gateway, or human User.
- **Agent_Connection**: A tenant-owned authorization record that binds one MCP Agent, one Connection Owner, one Organization, exactly one World Scope, an explicit Granted Permission Set, a lifecycle state, and credential metadata.
- **Connection_Identifier**: A stable identifier for one Agent Connection.
- **Connection_Owner**: The User who explicitly authorizes an Agent Connection through the Animates Web Application.
- **Connection_State**: One of Active, Revoked, or Expired.
- **Connection_Credential**: A finite-lived, manually configured static bearer secret whose generated secret component contains at least 256 bits of entropy, accepted only while the associated Agent Connection remains Active and Effective Authorization succeeds.
- **Credential_Metadata**: Persisted non-secret verification and management data from which Animates cannot recover the raw Connection Credential.
- **One_Time_Credential_Response**: The one successful Animates Web Application response that displays a newly created or replacement raw Connection Credential exactly once after the corresponding transaction commits; a retry, reload, later view, or other response cannot reproduce the raw Connection Credential.
- **Final_Confirmation_Summary**: The maker-facing summary of the trimmed MCP Agent name, exactly one World Scope, selected Setup Permissions, and Credential Expiry Time as date, time, and timezone shown immediately before connection creation.
- **Last_Successful_Use_Time**: The latest committed timestamp for a successful Agent Request; absence of the timestamp means that no successful Agent Request has been recorded.
- **Credential_Setup_Instructions**: Maker-facing directions for storing a raw Connection Credential outside committed configuration, configuring the MCP client request, and reloading or reconnecting the MCP client.
- **Authorization_Header**: The HTTP request header that carries a Connection Credential in the form `Authorization: Bearer <credential>`.
- **Credential_Expiry_Time**: The persisted time after which a Connection Credential grants no access.
- **Credential_Rotation**: Administrator-initiated replacement of the active Connection Credential through the Animates Web Application, with atomic invalidation of every previous credential and one-time display of the replacement raw Connection Credential.
- **World**: A maker's self-contained Animates environment of devices, sources, Mates, records, and permissions, stored as an Environment under the approved baseline.
- **World_Scope**: The exactly one World that an Agent Connection may address.
- **Organization**: An Animates tenant that owns Worlds, Memberships, Agent Connections, and private records.
- **User**: A person authenticated through Supabase Auth under the approved baseline.
- **Membership**: The association between one User and one Organization with one current Organization Role.
- **Organization_Role**: Administrator, Operator, or Observer as defined by the approved Dead Reckoning specification.
- **Setup_Permission**: One explicit authorization identifier from the Permission Catalog. A Setup Permission does not make an unimplemented Agent Operation available and does not constitute approval of a proposed change or action.
- **Permission_Catalog**: The closed set of setup permissions supported by this story: `inspect_world_setup`, `inspect_registry`, `draft_device_model`, `draft_device_setup`, `draft_mate_onboarding`, and `request_device_check`.
- **Granted_Permission_Set**: The non-empty set of Setup Permissions explicitly selected and confirmed by the Connection Owner. The set contains no wildcard and grants no permission omitted from the set.
- **Agent_Operation**: An MCP operation implemented by Animates that declares exactly one required Setup Permission and applies the existing Animates authorization path for the corresponding operation.
- **Connection_Introspection**: The built-in operation that returns the active Agent Connection's own Access Manifest. Connection Introspection does not read World content or change World state.
- **Permission_Availability**: The current state showing whether an Agent Operation corresponding to a granted Setup Permission is Implemented or Unavailable.
- **Effective_Authorization**: The intersection of an Active Agent Connection, the exact World Scope, the Granted Permission Set, the Connection Owner's current active Membership and Organization Role, the requested Agent Operation's authorization rules, and current Permission Availability.
- **Authorization_Linearization_Point**: The locked database snapshot within one Agent Request transaction at which the system evaluates the credential, Agent Connection, Connection Owner Membership, Organization Role, World Scope, Granted Permission Set, requested Agent Operation, and Permission Availability against one committed state.
- **Request_Authorization_Context**: Request-local state binding exactly one verified Connection Credential, Agent Connection, Agent Client Principal, owning Organization, World Scope, and requested Agent Operation.
- **Access_Manifest**: A current human-readable and machine-readable description of an Agent Connection's name, World Scope, Connection State, Granted Permission Set, Permission Availability, Credential Expiry Time, Last_Successful_Use_Time state, and revocation status.
- **Agent_Request**: One authenticated request from an MCP Agent for Connection Introspection or one Agent Operation against one World.
- **Agent_Client_Principal**: A non-human Runtime Principal derived from a verified Active Agent Connection and constrained to the Agent Connection's Organization, one World Scope, and one requested Agent Operation.
- **Interactive_User_Principal**: A Runtime Principal derived from an authenticated User and active Membership under the approved baseline.
- **Background_Agent_Principal**: The existing non-human Runtime Principal used by Animates to process unattended work for assigned Worlds.
- **Environment_Gateway_Principal**: The existing non-human Runtime Principal used by one outbound local gateway for one World.
- **Hosted_Web_Service**: The approved Animates web and API container that authenticates principals, runs authorized application operations, and establishes tenant database context.
- **Tenant_Data_Store**: The approved Supabase PostgreSQL storage for tenant-owned records.
- **Row_Level_Security**: PostgreSQL policies that restrict tenant-owned record access according to verified principal, Organization, World, and operation context.
- **Sensitive_Configuration**: Credentials, private network addresses, private installation details, secret references, signed URLs, and other private provider configuration excluded from agent-facing data.
- **Setup_Safe_Projection**: The minimum World or registry data required by an authorized setup operation after Sensitive Configuration and unrelated tenant data are removed.
- **Consequential_Setup_Change**: A setup change that creates, removes, connects, disconnects, or changes an Installed Device, External Source, Controller, Mate, capability, Trigger, or other persisted World configuration.
- **Review_Request**: A persisted proposal from an MCP Agent that an authorized User must review in the Animates Web Application before a Consequential Setup Change occurs.
- **Device_Check**: The approved Check now or Try it flow for evaluating a capability on one exact Installed Device.
- **Physical_Action**: A bounded request that may change a physical device or environment under the approved action model.
- **Human_Approval**: The approved decision by an authorized Interactive User Principal for one bounded physical action.
- **Excluded_Control**: Direct external-agent control of an existing Mate's personality or continuity, Memories, Channel participation, Scenario, Heartbeat, Autonomy Setting, Body assignment, Consequential Setup Change approval, Device Check approval, or Physical Action approval.
- **Security_Event**: An immutable tenant-owned, World-scoped factual record of an Agent Connection lifecycle event or authorization decision, containing actor, event kind, event time, Connection Identifier, a strictly increasing per-connection sequence number, and non-secret outcome details.
- **State_Bearing_Security_Event**: A connection-activated, connection-revoked, or connection-expired Security Event that establishes the corresponding Active, Revoked, or Expired Connection State.

## Requirements

### Requirement 1: Create a Named Single-World Agent Connection

**User Story:** As a maker, I want to connect a named MCP agent to one World with only the setup permissions I choose, so that the agent starts with a clear and limited authority boundary.

#### Acceptance Criteria

1. WHEN an Administrator starts Agent Connection setup, THE Animates_Web_Application SHALL display a separate field for the MCP Agent name.
2. WHEN an Administrator starts Agent Connection setup, THE Animates_Web_Application SHALL display a separate selector that accepts exactly one World Scope.
3. WHEN an Administrator starts Agent Connection setup, THE Animates_Web_Application SHALL display `inspect_world_setup`, `inspect_registry`, `draft_device_model`, `draft_device_setup`, `draft_mate_onboarding`, and `request_device_check` exactly once each and as unselected Setup Permissions.
4. WHEN an Administrator starts Agent Connection setup, THE Animates_Web_Application SHALL display a separate Credential Expiry Time control constrained to at least 1 minute and at most 30 days after credential creation.
5. WHEN an Administrator starts Agent Connection setup, THE Animates_Web_Application SHALL display a separate notice that an Active Agent Connection can be revoked through the Animates Web Application.
6. WHEN an Administrator submits Agent Connection setup, THE Agent_World_Permissions_System SHALL trim leading and trailing whitespace from the MCP Agent name.
7. WHEN an Administrator submits Agent Connection setup, THE Agent_World_Permissions_System SHALL validate that the trimmed MCP Agent name contains from 1 through 100 characters.
8. WHEN an Administrator submits Agent Connection setup, THE Agent_World_Permissions_System SHALL validate that the World Scope identifies exactly one existing World in the Administrator's Organization.
9. WHEN an Administrator submits Agent Connection setup, THE Agent_World_Permissions_System SHALL validate that the User has a current active Membership with the Administrator Organization Role in the World Scope's Organization.
10. WHEN an Administrator submits Agent Connection setup, THE Agent_World_Permissions_System SHALL validate that the Granted Permission Set is non-empty and contains only Setup Permissions from the Permission Catalog.
11. WHEN an Administrator submits Agent Connection setup, THE Agent_World_Permissions_System SHALL validate that the Credential Expiry Time is at least 1 minute and at most 30 days after credential creation.
12. WHEN Agent Connection setup passes validation, THE Animates_Web_Application SHALL display a Final_Confirmation_Summary containing the trimmed MCP Agent name, exactly one World Scope, the selected Setup Permissions, and the Credential Expiry Time as date, time, and timezone.
13. WHEN Agent Connection setup passes validation, THE Animates_Web_Application SHALL display an explicit confirmation control for the summarized Agent Connection setup.
14. WHEN a User activates the explicit confirmation control, THE Agent_World_Permissions_System SHALL validate the User's current active Administrator Membership in the World Scope's Organization within the Agent Connection creation transaction.
15. IF confirmation-time Administrator Membership validation fails, THEN THE Agent_World_Permissions_System SHALL create no Agent Connection, Credential Metadata, grant, or Security Event and reveal no raw Connection Credential.
16. WHEN confirmation-time Administrator Membership validation succeeds, THE Agent_World_Permissions_System SHALL generate one raw Connection Credential whose generated secret component contains at least 256 bits of entropy.
17. WHEN confirmation-time Administrator Membership validation succeeds, THE Agent_World_Permissions_System SHALL commit exactly one Agent Connection with a unique Connection Identifier and an Active Connection State in the Agent Connection creation transaction.
18. WHEN confirmation-time Administrator Membership validation succeeds, THE Agent_World_Permissions_System SHALL commit the Connection Owner, owning Organization, exactly one World Scope, trimmed MCP Agent name, creation time, and Credential Expiry Time in the Agent Connection creation transaction.
19. WHEN confirmation-time Administrator Membership validation succeeds, THE Agent_World_Permissions_System SHALL commit exactly the Granted Permission Set shown in the Final_Confirmation_Summary in the Agent Connection creation transaction.
20. WHEN confirmation-time Administrator Membership validation succeeds, THE Agent_World_Permissions_System SHALL commit the Credential Metadata for the generated Connection Credential in the Agent Connection creation transaction.
21. WHEN confirmation-time Administrator Membership validation succeeds, THE Agent_World_Permissions_System SHALL commit exactly one connection-created Security Event and exactly one connection-activated Security Event in the Agent Connection creation transaction.
22. WHEN the Agent Connection creation transaction commits successfully, THE Animates_Web_Application SHALL expose the raw Connection Credential through exactly one One-Time Credential Response.
23. IF Agent Connection setup validation fails, THEN THE Agent_World_Permissions_System SHALL create no Agent Connection, Credential Metadata, grant, or Security Event and reveal no raw Connection Credential.
24. IF any Agent Connection creation transaction operation fails before commit, THEN THE Agent_World_Permissions_System SHALL leave no Agent Connection, Credential Metadata, grant, or Security Event from the failed transaction.
25. IF any Agent Connection creation transaction operation fails before commit, THEN THE Agent_World_Permissions_System SHALL reveal no raw Connection Credential.
26. THE Agent_World_Permissions_System SHALL represent each Agent Connection as authorization for exactly one World Scope.
27. THE Agent_World_Permissions_System SHALL limit each Agent Connection to the explicitly confirmed Granted Permission Set.

### Requirement 2: Display Finite-Lived and Revocable Credentials Once

**User Story:** As a maker, I want each MCP agent credential displayed once, configured manually, expired on schedule, and revocable, so that access cannot outlive my decision to grant access.

#### Acceptance Criteria

1. WHEN the Animates Web Application presents a Credential Expiry Time for confirmation, THE Animates_Web_Application SHALL display the expiry date, time, and timezone.
2. WHEN the Agent Connection creation transaction or Credential Rotation transaction creates a Connection Credential, THE Agent_World_Permissions_System SHALL set the Credential Expiry Time from 1 minute through 30 days after credential creation.
3. WHEN an Agent Request begins, THE Hosted_Web_Service SHALL obtain the Connection Credential only from exactly one Authorization Header containing exactly one bearer value in the form `Bearer <credential>`.
4. IF an Agent Request contains no Authorization Header, THEN THE Hosted_Web_Service SHALL reject the Agent Request before creating an Agent Client Principal.
5. IF an Agent Request contains a malformed bearer value, THEN THE Hosted_Web_Service SHALL reject the Agent Request before creating an Agent Client Principal.
6. IF an Agent Request contains more than one Authorization Header or more than one bearer value, THEN THE Hosted_Web_Service SHALL reject the Agent Request before creating an Agent Client Principal.
7. IF a bearer value cannot be verified as a current Connection Credential, THEN THE Hosted_Web_Service SHALL reject the Agent Request before creating an Agent Client Principal.
8. WHEN an Agent Request begins, THE Agent_World_Permissions_System SHALL validate the verified Connection Credential against the current persisted Agent Connection state before accessing tenant-owned World data.
9. IF an Agent Connection is Revoked or Expired, THEN THE Agent_World_Permissions_System SHALL reject the associated Connection Credential without tenant-owned World access or Agent Operation effects.
10. IF the current time is equal to or later than the Credential Expiry Time, THEN THE Agent_World_Permissions_System SHALL reject the associated Connection Credential as Expired for every subsequent Agent Request.
11. WHEN revocation of an Agent Connection commits, THE Agent_World_Permissions_System SHALL invalidate every Connection Credential associated with the Agent Connection.
12. WHEN a User confirms Credential Rotation through the Animates Web Application, THE Agent_World_Permissions_System SHALL validate the User's current active Administrator Membership in the Agent Connection's owning Organization within the Credential Rotation transaction.
13. IF confirmation-time Administrator Membership validation for Credential Rotation fails, THEN THE Agent_World_Permissions_System SHALL preserve the current credential generation without creating replacement Credential Metadata or a credential-rotated Security Event.
14. WHEN confirmation-time Administrator Membership validation for Credential Rotation succeeds, THE Agent_World_Permissions_System SHALL generate one replacement raw Connection Credential whose generated secret component contains at least 256 bits of entropy.
15. WHEN an authorized User confirms Credential Rotation, THE Agent_World_Permissions_System SHALL commit replacement Credential Metadata validity in the Credential Rotation transaction.
16. WHEN an authorized User confirms Credential Rotation, THE Agent_World_Permissions_System SHALL commit every prior credential's invalidity in the Credential Rotation transaction.
17. WHEN an authorized User confirms Credential Rotation, THE Agent_World_Permissions_System SHALL commit the updated Credential Expiry Time in the Credential Rotation transaction.
18. WHEN an authorized User confirms Credential Rotation, THE Agent_World_Permissions_System SHALL commit exactly one credential-rotated Security Event in the Credential Rotation transaction.
19. WHEN Credential Rotation commits, THE Agent_World_Permissions_System SHALL preserve the Agent Connection's Connection Identifier, Connection Owner, owning Organization, World Scope, and Granted Permission Set.
20. WHEN Credential Rotation commits successfully, THE Animates_Web_Application SHALL expose the replacement raw Connection Credential through exactly one One-Time Credential Response after the commit.
21. IF Credential Rotation fails before the transaction commits, THEN THE Agent_World_Permissions_System SHALL preserve the previously committed credential state.
22. IF Credential Rotation fails before the transaction commits, THEN THE Agent_World_Permissions_System SHALL persist no replacement Credential Metadata or credential-rotated Security Event from the failed transaction.
23. IF Credential Rotation fails before the transaction commits, THEN THE Agent_World_Permissions_System SHALL reveal no replacement raw Connection Credential.
24. WHEN Agent Connection creation or Credential Rotation commits successfully, THE Animates_Web_Application SHALL display the corresponding raw Connection Credential exactly once in exactly one One-Time Credential Response.
25. IF a One-Time Credential Response is retried, reloaded, or revisited, THEN THE Animates_Web_Application SHALL omit the raw Connection Credential from the resulting response.
26. IF any response other than the original One-Time Credential Response is produced, THEN THE Agent_World_Permissions_System SHALL omit the raw Connection Credential from the response.
27. IF delivery of a One-Time Credential Response is interrupted or lost after the corresponding transaction commits, THEN THE Agent_World_Permissions_System SHALL preserve the committed Connection Credential validity.
28. IF delivery of a One-Time Credential Response is interrupted or lost after the corresponding transaction commits, THEN THE Agent_World_Permissions_System SHALL neither recover, redisplay, nor reissue the raw Connection Credential.
29. IF a maker loses a raw Connection Credential or the One-Time Credential Response, THEN THE Animates_Web_Application SHALL direct an Administrator to initiate a fresh Credential Rotation through the Animates Web Application.
30. THE Agent_World_Permissions_System SHALL persist only Credential Metadata from which Animates cannot recover the raw Connection Credential.
31. THE Agent_World_Permissions_System SHALL exclude raw Connection Credentials from persisted records, subsequent web views, Access Manifests, World views, Security Events, application logs, telemetry, and error responses.
32. THE Agent_World_Permissions_System SHALL exclude raw Connection Credentials from URLs, including URL paths, query strings, fragments, and redirects.
33. THE Agent_World_Permissions_System SHALL create Connection Credentials only through an authorized Agent Connection setup or authorized Credential Rotation flow in the Animates Web Application.
34. IF Connection Credential verification fails, THEN THE Agent_World_Permissions_System SHALL reject the Agent Request with a result that reveals no requested Organization, World, Agent Connection, or Agent Operation existence.
35. WHEN the Animates Web Application displays a raw Connection Credential, THE Animates_Web_Application SHALL state that Animates cannot recover or redisplay the raw Connection Credential after the One-Time Credential Response.
36. WHEN the Animates Web Application displays a raw Connection Credential, THE Animates_Web_Application SHALL display Credential Setup Instructions that direct the maker to store the raw Connection Credential in a secret or environment variable such as `ANIMATES_AGENT_TOKEN`.
37. WHEN the Animates Web Application displays a raw Connection Credential, THE Animates_Web_Application SHALL display Credential Setup Instructions that direct the maker to configure the MCP client to send `Authorization: Bearer ${ANIMATES_AGENT_TOKEN}` to the Animates `/mcp` endpoint.
38. WHEN the Animates Web Application displays a raw Connection Credential, THE Animates_Web_Application SHALL display Credential Setup Instructions that direct the maker to keep the raw Connection Credential out of committed configuration files.
39. WHEN the Animates Web Application displays a raw Connection Credential, THE Animates_Web_Application SHALL display Credential Setup Instructions that direct the maker to reload changed environment or configuration values and reconnect the MCP client.
40. WHEN Agent Connection creation displays a raw Connection Credential, THE Agent_World_Permissions_System SHALL leave the Last_Successful_Use_Time absent for the new Agent Connection.
41. WHEN Credential Rotation displays a raw Connection Credential, THE Agent_World_Permissions_System SHALL leave the latest committed Last_Successful_Use_Time unchanged.

### Requirement 3: Enforce Current Effective Authorization for Every Agent Request

**User Story:** As a maker, I want every MCP agent request checked against the current connection, permission, and World authority, so that an old grant cannot bypass later access changes.

#### Acceptance Criteria

1. WHEN an Agent Request reaches the Authorization_Linearization_Point, THE Agent_World_Permissions_System SHALL evaluate the verified Connection Credential, current persisted Agent Connection, Connection State, Credential Expiry Time, World Scope, Granted Permission Set, Connection Owner Membership, Connection Owner Organization Role, requested Agent Operation, and Permission Availability from one committed state.
2. WHEN an Agent Request requests an Agent Operation, THE Effective_Authorization SHALL grant the Agent Operation only when the corresponding Setup Permission is present in the current Granted Permission Set.
3. WHEN an Agent Request requests an Agent Operation, THE Effective_Authorization SHALL grant the Agent Operation only when the Connection Owner currently may perform the corresponding operation through the existing Animates authorization path.
4. WHEN an Agent Request requests an Agent Operation, THE Effective_Authorization SHALL grant the Agent Operation only when Permission Availability for the Agent Operation is Implemented.
5. IF any Effective Authorization input is missing, inactive, expired, revoked, unavailable, malformed, or inconsistent, THEN THE Agent_World_Permissions_System SHALL reject the Agent Request without returning tenant-owned World data or producing Agent Operation effects.
6. IF the Connection Owner lacks a current active Membership or sufficient current Organization Role in the owning Organization, THEN THE Agent_World_Permissions_System SHALL reject the Agent Request without returning tenant-owned World data or producing Agent Operation effects.
7. IF an Agent Request identifies a nonexistent World or a World inaccessible to the Agent Connection, THEN THE Agent_World_Permissions_System SHALL return denial responses that are byte-for-byte identical in error code, message text, and application-controlled timing characteristics.
8. WHEN the Connection Owner's Membership or Organization Role change commits before an Agent Request's Authorization_Linearization_Point, THE Agent_World_Permissions_System SHALL use the changed Membership or Organization Role for that Agent Request.
9. IF an MCP Agent requests a World outside the Agent Connection's World Scope, THEN THE Agent_World_Permissions_System SHALL reject the Agent Request without revealing whether the requested World exists.
10. IF an MCP Agent requests an Agent Operation outside the current Granted Permission Set, THEN THE Agent_World_Permissions_System SHALL reject the Agent Request without producing Agent Operation effects.
11. IF an MCP Agent requests an unavailable or unimplemented Agent Operation, THEN THE Agent_World_Permissions_System SHALL reject the Agent Request without producing Agent Operation effects.
12. IF an Agent Request contains a wildcard, all-World, multi-World, or organization-wide scope assertion, THEN THE Agent_World_Permissions_System SHALL give the scope assertion no authorization effect.
13. WHEN an Agent Request establishes an Authorization_Linearization_Point, THE Agent_World_Permissions_System SHALL use one locked committed snapshot for every Effective Authorization input in that request.
14. WHEN a revocation, Credential Rotation, Membership change, or Organization Role change commits before an Agent Request's Authorization_Linearization_Point, THE Agent_World_Permissions_System SHALL apply the committed change to that Agent Request.
15. WHEN an Agent Request reaches the Authorization_Linearization_Point before a concurrent revocation, Credential Rotation, Membership change, or Organization Role change commits, THE Agent_World_Permissions_System SHALL complete authorization from the committed state at the Authorization_Linearization_Point.
16. WHEN a concurrent revocation, Credential Rotation, Membership change, or Organization Role change commits after an Agent Request's Authorization_Linearization_Point, THE Agent_World_Permissions_System SHALL apply the committed change to each later Agent Request that has not reached an Authorization_Linearization_Point.
17. WHEN the Agent_World_Permissions_System authorizes an Agent Request, THE Agent_World_Permissions_System SHALL authorize exactly one Agent Operation against exactly one World Scope.
18. IF an Agent Request attempts to substitute a principal, Connection Owner, Organization, or World Scope, THEN THE Agent_World_Permissions_System SHALL reject the Agent Request without changing persisted authorization context or producing Agent Operation effects.

### Requirement 4: Let Makers and Agents Inspect Current Access

**User Story:** As a maker, I want to inspect exactly what a connected MCP agent may do, so that I can understand the grant before relying on the agent.

#### Acceptance Criteria

1. WHEN an Administrator views an Agent Connection in the Animates Web Application, THE Animates_Web_Application SHALL display the MCP Agent name, World Scope, Connection State, Connection Owner, Granted Permission Set, Permission Availability, Credential Expiry Time, creation time, revocation status, Access Manifest generation time, and revocation control.
2. WHEN the latest committed Last_Successful_Use_Time exists for an Agent Connection, THE Animates_Web_Application SHALL display the Last_Successful_Use_Time in the current Access Manifest.
3. WHEN the latest committed Last_Successful_Use_Time is absent for an Agent Connection, THE Animates_Web_Application SHALL display `Never used` in the current Access Manifest.
4. WHEN a Connection Owner with a current active Membership views an owned Agent Connection, THE Animates_Web_Application SHALL display the current Access Manifest for the Agent Connection.
5. IF retrieval of current Agent Connection data fails, THEN THE Animates_Web_Application SHALL identify the Access Manifest as unavailable and refrain from presenting cached or previously retrieved data as current.
6. WHEN an Active MCP Agent requests Connection Introspection, THE Agent_World_Permissions_System SHALL return only the current Access Manifest for the requesting Agent Connection.
7. WHEN an Access Manifest includes a granted Setup Permission, THE Access_Manifest SHALL identify the Setup Permission as Granted independently of Permission Availability.
8. WHEN an Access Manifest includes a granted Setup Permission, THE Access_Manifest SHALL identify Permission Availability for the corresponding Agent Operation as Implemented or Unavailable.
9. THE Access_Manifest SHALL distinguish a Granted Setup Permission from approval of a Review Request, Device Check, or Physical Action.
10. THE Access_Manifest SHALL exclude raw Connection Credentials, Sensitive Configuration, out-of-scope World records, unrelated Membership details, and unrelated Agent Connection records.
11. WHEN an Agent Connection becomes Revoked or Expired, THE Animates_Web_Application SHALL retain the Agent Connection in connection history and identify the Agent Connection as inactive.
12. WHEN an Access Manifest is generated, THE Agent_World_Permissions_System SHALL use the latest committed Agent Connection record and include the Access Manifest generation time.
13. IF Connection Introspection cannot establish current Effective Authorization, THEN THE Agent_World_Permissions_System SHALL return neither an Access Manifest nor tenant-owned World data.

### Requirement 5: Revoke Agent Access Durably

**User Story:** As a maker, I want to revoke an MCP agent connection from Animates, so that the agent loses access without requiring possession of the agent's credential.

#### Acceptance Criteria

1. WHEN a User with a current active Administrator Membership views an Agent Connection owned by the User's Organization, THE Animates_Web_Application SHALL display a revocation control for the Agent Connection.
2. WHEN an authorized User confirms revocation, THE Agent_World_Permissions_System SHALL commit the Revoked Connection State and exactly one corresponding Security Event before reporting revocation as successful.
3. WHEN the Hosted Web Service restarts after revocation commits, THE Agent_World_Permissions_System SHALL restore the Revoked Connection State before accepting an Agent Request for the Agent Connection.
4. WHEN Agent Connection revocation commits, THE Agent_World_Permissions_System SHALL reject every subsequent authentication attempt using a Connection Credential for the revoked Agent Connection without producing Agent Operation effects.
5. WHEN Agent Connection revocation commits, THE Agent_World_Permissions_System SHALL reject Credential Rotation and credential renewal for the revoked Agent Connection.
6. WHEN an authorized User repeats revocation for a Revoked Agent Connection, THE Agent_World_Permissions_System SHALL preserve the Revoked Connection State without creating another active credential or duplicate revocation Security Event.
7. WHEN an Agent Connection is revoked, THE Agent_World_Permissions_System SHALL preserve the Agent Connection history and Security Event history for review.
8. IF persistence of the Revoked Connection State or corresponding Security Event fails, THEN THE Agent_World_Permissions_System SHALL preserve the previously committed Connection State and report that revocation did not complete.
9. WHEN a maker reconnects a previously revoked MCP Agent, THE Agent_World_Permissions_System SHALL create a new Agent Connection through a new explicit Agent Connection setup in the Animates Web Application with a new Connection Identifier.
10. WHEN an authorized User revokes an Agent Connection through the Animates Web Application, THE Agent_World_Permissions_System SHALL require neither possession of the Connection Credential nor access to the MCP Agent.

### Requirement 6: Keep Review and Approval in Animates

**User Story:** As a maker, I want consequential setup changes and physical actions to remain under Animates review, so that an external agent cannot approve its own work or gain broad control of a World.

#### Acceptance Criteria

1. THE Agent_World_Permissions_System SHALL keep direct Consequential Setup Change application, Device Check execution, Physical Action execution, Review Request decision, and Human Approval operations Unavailable to every MCP Agent.
2. WHERE a later Agent Operation can propose a Consequential Setup Change, WHEN the Agent Operation accepts one valid proposal, THE Agent_World_Permissions_System SHALL create exactly one Review Request without applying the Consequential Setup Change.
3. WHEN the Animates Web Application presents a Review Request, THE Animates_Web_Application SHALL display the requesting MCP Agent, affected World, requested Agent Operation, affected targets, current values, proposed values, and authorized human decision controls.
4. WHEN an authorized Interactive User Principal approves a Review Request, THE Agent_World_Permissions_System SHALL bind the approval to the exact Review Request, requesting MCP Agent, World Scope, affected targets, and proposed values displayed for the decision.
5. IF a Review Request's requesting MCP Agent, World Scope, affected targets, or proposed values change after presentation, THEN THE Agent_World_Permissions_System SHALL reject the prior approval, apply no change, create no replacement Review Request automatically, and require submission of a new proposal through the originating Agent Operation.
6. IF an MCP Agent attempts to decide or apply a Review Request, THEN THE Agent_World_Permissions_System SHALL reject the attempt without changing World state.
7. IF an MCP Agent attempts to provide Human Approval for a Device Check or Physical Action, THEN THE Agent_World_Permissions_System SHALL reject the attempt without creating or changing Human Approval.
8. WHERE a later Agent Operation requests a Device Check with a physical effect, THE Agent_World_Permissions_System SHALL hold the Device Check without execution until an authorized Interactive User Principal approves the Device Check through the Animates Web Application.
9. IF an MCP Agent requests an Excluded Control, THEN THE Agent_World_Permissions_System SHALL reject the request without changing Mate, Memory, Channel, Scenario, Heartbeat, Autonomy Setting, Body, Device Check, or Physical Action state.
10. THE Permission_Catalog SHALL contain exactly `inspect_world_setup`, `inspect_registry`, `draft_device_model`, `draft_device_setup`, `draft_mate_onboarding`, and `request_device_check`.
11. THE Agent_World_Permissions_System SHALL keep Agent Connection creation, permission review, revocation, Review Request decisions, Device Check approval, and Human Approval available only through the Animates Web Application.
12. IF an Agent Operation lacks an equivalent authorized operation in the Animates Web Application, THEN THE Agent_World_Permissions_System SHALL keep Permission Availability for the Agent Operation Unavailable.
13. WHERE the `draft_mate_onboarding` Setup Permission is granted, WHEN an MCP Agent submits a valid Mate onboarding draft, THE Agent_World_Permissions_System SHALL limit the draft to exactly one new Mate without changing any existing Mate's Character Profile or continuity.
14. WHERE the `request_device_check` Setup Permission is granted, WHEN an MCP Agent submits a valid Device Check request, THE Agent_World_Permissions_System SHALL limit the request to exactly one Installed Device and one capability without approving or executing the Device Check.

### Requirement 7: Preserve Existing Principal, Data, and Isolation Boundaries

**User Story:** As a maintainer, I want MCP agent access to use the accepted authorization architecture, so that the new principal cannot bypass tenant isolation or existing runtime roles.

#### Acceptance Criteria

1. THE Agent_World_Permissions_System SHALL represent an Agent Client Principal as distinct from and non-interchangeable with Interactive User, Background Agent, Environment Gateway, Mate, and Director identities.
2. IF an MCP Agent presents a credential assigned to an Interactive User Principal, Background Agent Principal, or Environment Gateway Principal, THEN THE Hosted_Web_Service SHALL reject the credential without exposing an Agent Client Principal.
3. THE Hosted_Web_Service SHALL authenticate every Agent Request before invoking an Agent Operation or exposing an Agent Client Principal to application operations.
4. WHEN the Hosted Web Service verifies one Connection Credential for an Agent Request, THE Hosted_Web_Service SHALL create one Request_Authorization_Context used only by that Agent Request.
5. WHEN the Hosted Web Service creates a Request_Authorization_Context, THE Hosted_Web_Service SHALL bind exactly one verified Connection Credential, Agent Connection, Agent Client Principal, owning Organization, World Scope, and requested Agent Operation to the Request_Authorization_Context.
6. WHEN the Hosted Web Service authenticates an Agent Request, THE Hosted_Web_Service SHALL derive the owning Organization and exactly one World Scope from the current persisted Agent Connection rather than MCP Agent supplied scope fields.
7. WHEN the Hosted Web Service performs tenant data access for an Agent Client Principal, THE Hosted_Web_Service SHALL establish transaction-local context for the Agent Client Principal, owning Organization, exactly one World Scope, and requested Agent Operation before the first tenant-owned query.
8. IF transaction-local Agent Client Principal context is absent, malformed, stale, or mismatched to the Request_Authorization_Context, THEN THE Hosted_Web_Service SHALL reject the Agent Request before the first tenant-owned query.
9. WHEN two or more Agent Requests execute concurrently, THE Hosted_Web_Service SHALL keep each request's Connection Credential, Agent Connection, Agent Client Principal, owning Organization, World Scope, requested Agent Operation, tenant data, and response confined to that request's Request_Authorization_Context.
10. WHEN an Agent Request ends through success, denial, error, or cancellation, THE Hosted_Web_Service SHALL discard the Request_Authorization_Context before processing another Agent Request with the same request-handling resources.
11. THE Tenant_Data_Store SHALL enforce Organization and World ownership through Row Level Security for every Agent Client Principal read, write, and reference.
12. IF an Agent Client Principal requests a cross-Organization read, write, or reference, THEN THE Tenant_Data_Store SHALL reject the operation without returning or changing the protected record.
13. IF an Agent Client Principal requests a read, write, or reference outside the Agent Connection's one World Scope, THEN THE Tenant_Data_Store SHALL reject the operation without returning or changing the protected record.
14. WHEN a pooled database connection is returned for reuse, THE Hosted_Web_Service SHALL remove the prior Agent Client Principal, Organization, World Scope, and Agent Operation context before reusing the connection.
15. IF a pooled database connection contains absent, malformed, stale, or prior-request Agent Client Principal context, THEN THE Tenant_Data_Store SHALL reject tenant-owned record access through the connection.
16. WHEN an authorized Agent Operation reads World or registry data, THE Agent_World_Permissions_System SHALL construct the Setup Safe Projection from an explicit field allowlist defined for that Agent Operation.
17. THE Agent_World_Permissions_System SHALL exclude Sensitive Configuration from direct, nested, and referenced records in every MCP Agent response, Access Manifest, Review Request, Security Event, and error response.
18. THE Agent_World_Permissions_System SHALL prevent an MCP Agent from connecting directly to the Tenant Data Store with an Animates runtime or migration credential.
19. WHEN the Hosted Web Service restarts or is replaced, THE Agent_World_Permissions_System SHALL restore Agent Connection state, World Scope, Granted Permission Set, Credential Expiry Time, revocation state, and Security Event history from the Tenant Data Store before authorizing an Agent Request.
20. IF persisted Agent Connection state or Security Event history cannot be loaded or validated, THEN THE Agent_World_Permissions_System SHALL reject the Agent Request without tenant-owned data access or Agent Operation effects.

### Requirement 8: Keep a Reviewable Security History and Fail Closed

**User Story:** As a maker, I want a factual history of connection and authorization events, so that I can understand when an agent gained, used, lost, or was denied access.

#### Acceptance Criteria

1. WHEN an Administrator explicitly confirms a valid Agent Connection setup, THE Agent_World_Permissions_System SHALL persist exactly one connection-created Security Event and exactly one connection-activated Security Event in the Agent Connection creation transaction.
2. WHEN Credential Rotation commits, THE Agent_World_Permissions_System SHALL persist exactly one credential-rotated Security Event in the Credential Rotation transaction.
3. WHEN Agent Connection revocation commits, THE Agent_World_Permissions_System SHALL persist exactly one connection-revoked Security Event in the revocation transaction.
4. WHEN an Agent Connection is first treated as Expired, THE Agent_World_Permissions_System SHALL persist exactly one connection-expired Security Event before reporting the lifecycle event as successful.
5. WHEN an Agent Request succeeds, THE Agent_World_Permissions_System SHALL persist the Agent Connection's Last_Successful_Use_Time before reporting the Agent Request as successful.
6. WHEN an Agent Request is denied after successful Connection Credential verification, THE Agent_World_Permissions_System SHALL persist a Security Event with a non-secret denial category.
7. THE Agent_World_Permissions_System SHALL associate every Security Event with the Agent Connection's owning Organization and exactly one World Scope.
8. WHEN the Agent_World_Permissions_System persists a Security Event, THE Agent_World_Permissions_System SHALL assign an immutable event time and a unique, strictly increasing sequence number within the Agent Connection.
9. THE Agent_World_Permissions_System SHALL exclude raw and derived credentials, Sensitive Configuration, request payload secrets, private installation details, and internal authorization context from Security Events.
10. WHEN an Administrator inspects an Agent Connection in the Animates Web Application, THE Animates_Web_Application SHALL display Security Events in ascending event-time order.
11. WHEN displayed Security Events have the same event time, THE Animates_Web_Application SHALL order those Security Events by ascending persisted sequence number.
12. IF either Security Event required for Agent Connection creation cannot be persisted, THEN THE Agent_World_Permissions_System SHALL leave the Agent Connection creation transaction uncommitted and reveal no raw Connection Credential.
13. IF the Security Event required for Credential Rotation cannot be persisted, THEN THE Agent_World_Permissions_System SHALL leave the Credential Rotation transaction uncommitted and report that Credential Rotation did not complete.
14. IF the Security Event required for revocation cannot be persisted, THEN THE Agent_World_Permissions_System SHALL leave the revocation transaction uncommitted and report that revocation did not complete.
15. IF an expiry Security Event cannot be persisted after the current time reaches the Credential Expiry Time, THEN THE Agent_World_Permissions_System SHALL reject the expired Connection Credential and preserve the prior committed lifecycle record until the expiry Security Event persists.
16. IF authorization evaluation encounters an unknown Connection State, Setup Permission, Agent Operation, principal type, or World Scope value, THEN THE Agent_World_Permissions_System SHALL reject the Agent Request without tenant-owned data access or Agent Operation effects.
17. IF an authorization failure occurs, THEN THE Agent_World_Permissions_System SHALL return a generic error that reveals no protected record existence, raw or derived credential, Sensitive Configuration, denial-rule detail, or transaction context.
18. WHEN Agent Connection records are restored after a restart, THE Agent_World_Permissions_System SHALL restore committed Security Events in ascending per-connection sequence-number order.
19. WHEN Agent Connection records are restored after a restart, THE Agent_World_Permissions_System SHALL derive the Connection State from the committed State_Bearing_Security_Event with the greatest per-connection sequence number.
20. IF the current time is equal to or later than the restored Credential Expiry Time, THEN THE Agent_World_Permissions_System SHALL treat the restored Agent Connection as Expired before authorizing an Agent Request.
21. THE Agent_World_Permissions_System SHALL persist only Active, Revoked, or Expired as an Agent Connection's Connection State.
22. WHEN concurrent lifecycle operations target the same Agent Connection, THE Agent_World_Permissions_System SHALL commit lifecycle states, credential validity, and Security Events in a result equivalent to one serial order of those operations.

## Non-Goals and Deferred Work

The following work is deferred to later stories in the Animates MCP epic:

- MCP OAuth onboarding, including authorization-server discovery, authorization codes, Proof Key for Code Exchange, redirects, client registration, Dynamic Client Registration, Client ID Metadata Documents, and automatic client reauthentication;
- MCP tools that inspect World setup or the registry;
- MCP tools that draft Device Models, Installed Device setup, or new Mate onboarding;
- MCP tools that create Review Requests for reversible setup changes;
- MCP tools that request Check now or bounded Try it flows;
- connector-specific setup guidance and registry contribution workflows; and
- verification of exact Installed Device capabilities.

The following work remains outside the Animates MCP epic boundary:

- cross-World, multi-World, and organization-wide external-agent access;
- implicit, wildcard, inherited, and non-revocable grants;
- external-agent approval of consequential setup changes, Device Checks with physical effects, or Physical Actions;
- broad external-agent control of existing Mate personalities, continuity, Memories, the Channel, Scenario, Heartbeat, Autonomy Setting, or Body reassignment; and
- a generalized external-agent administration platform.
