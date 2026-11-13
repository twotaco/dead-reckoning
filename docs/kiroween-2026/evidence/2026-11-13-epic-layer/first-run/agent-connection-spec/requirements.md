# Requirements Document

## Introduction

Agent Connection lets a technical maker connect an MCP-compatible client to Animates with authenticated, revocable access. The feature establishes the connection, applies existing Animates authorization, and shows the maker and client what the connection currently permits. The feature does not add agent-only product capabilities or execute World operations planned by later stories.

The accepted Dead Reckoning specification governs shared identity, Organization and World ownership, PostgreSQL row-level security, pooled database context, the Hosted Web Service, Supabase Auth, action safeguards, evidence boundaries, and factual records where those decisions apply. This specification adds no alternate authorization path and does not weaken World permissions, Ask/Auto settings, evidence requirements, or Action Records.

The confirmed first-release decisions below govern this requirements version.

## Confirmed First-Release Decisions

- Each Agent_Connection grants access to exactly one World to limit credential scope and make permission review clear.
- Only a User whose current Organization_Role is Administrator may create Agent_Connections. A Connection_Owner or a User whose current Organization_Role is Administrator in the owning Organization may revoke an Agent_Connection.
- Connection authorization uses an interactive Animates sign-in and approval flow rather than a manually generated long-lived personal token.
- The first release supports remote MCP clients through the existing Hosted_Web_Service rather than a local standard-input/output server.
- The first release exposes connection and Access_Manifest operations only. Later stories add World understanding, World configuration, Device_Check requests, and action requests.
- An Access_Manifest lists only operations implemented and currently callable through the connection. The Access_Manifest does not advertise planned operations as available.
- A Connection_Credential expires 30 days after issuance. Renewal requires another explicit interactive authorization.

## Glossary

- **Agent_Connection_System**: The Animates feature that establishes, authenticates, authorizes, describes, and revokes MCP-compatible client connections.
- **Animates**: The hosted platform that contains Organizations, Worlds, members, devices, Mates, observations, capabilities, and authorized actions.
- **MCP**: The Model Context Protocol used by a compatible client to initialize a session and discover the interface exposed by a server.
- **MCP_Client**: An external MCP-compatible application acting on behalf of an authenticated Animates member.
- **Agent_Connection**: A tenant-owned authorization record that binds one MCP_Client connection to a Connection_Owner, one Organization, the granted World_Scope, lifecycle state, and credential metadata.
- **Connection_Owner**: The authenticated Animates User who authorizes an Agent_Connection.
- **Connection_Credential**: A secret or delegated authorization artifact presented by an MCP_Client and verified by the Agent_Connection_System without storing the reusable secret in plaintext.
- **Connection_Identifier**: A stable, non-secret identifier for one Agent_Connection.
- **Connection_State**: One of Pending, Active, Revoked, or Expired.
- **World**: A maker's self-contained Animates environment of devices, data sources, Mates, records, and permissions, stored as an Environment under the accepted baseline.
- **World_Scope**: The one World that an Agent_Connection is allowed to address, subject to the Connection_Owner's current Membership and Organization_Role.
- **Organization**: An Animates tenant that owns Worlds, Memberships, Agent_Connections, and private records.
- **User**: A person authenticated through Supabase Auth under the accepted baseline.
- **Membership**: The association between one User and one Organization with one Organization_Role.
- **Organization_Role**: Administrator, Operator, or Observer as defined by the accepted Dead Reckoning specification.
- **Effective_Authorization**: The intersection of an active Agent_Connection's World_Scope, the Connection_Owner's current active Membership and Organization_Role, and the authorization rules for the requested operation.
- **Access_Manifest**: A factual, machine-readable and human-readable description of the Agent_Connection, World_Scope, Connection_State, Effective_Authorization, supported MCP features, and currently available Agent_Operations, generated from current persisted records for one request after that request begins.
- **Agent_Operation**: An operation that the Hosted_Web_Service currently exposes through MCP and that has an equivalent authorized path in the Animates web application or API.
- **Discovery_Operation**: An Agent_Operation that returns MCP server information, connection status, World_Scope, or the Access_Manifest without reading private World content or changing World state.
- **Product_Operation**: An operation that reads or changes World content, configuration, device state, investigations, evidence, or actions.
- **Hosted_Web_Service**: The accepted web and API container that hosts Animates and performs authenticated application operations.
- **Tenant_Data_Store**: The accepted Supabase PostgreSQL storage whose row-level security policies enforce Organization and World ownership.
- **Row_Level_Security**: PostgreSQL policies that restrict tenant-owned record access according to verified principal, Organization, World, and operation context.
- **Interactive_User_Principal**: A runtime principal derived from an authenticated User and active Membership under the accepted baseline.
- **Agent_Client_Principal**: A non-human runtime principal derived from a verified active Agent_Connection and constrained by Effective_Authorization.
- **Revocation**: A persisted state change that makes a Connection_Credential unusable for new authenticated requests.
- **Ask_Auto_Setting**: The existing Animates setting that determines whether a tested bounded physical action requires human approval.
- **Action_Record**: The existing persisted record for a proposed or attempted action, including approval, command, observation, and outcome information.
- **Evidence_Requirement**: An existing Animates rule that requires observations, interpretations, actions, and outcomes to retain applicable provenance and factual grounding.
- **Security_Event**: A persisted, tenant-owned factual record of Agent_Connection creation, successful activation, renewal, failed authentication threshold crossing, Revocation, or expiry, excluding raw credentials.
- **Failed_Authentication_Threshold_Crossing**: The failed authentication attempt that changes the applicable failed-authentication count from below the configured security threshold to meeting or exceeding the configured security threshold.

## Requirements

### Requirement 1: Create an Explicit Agent Connection

**User Story:** As a technical maker, I want to authorize a named client for a defined World scope, so that the client receives no implicit access to my Animates account.

#### Acceptance Criteria

1. WHEN a User whose current Organization_Role is Administrator starts an Agent_Connection setup from the Animates web application, THE Agent_Connection_System SHALL display the MCP_Client name, the one requested World, the requested Agent_Operations, the 30-day credential lifetime, and the revocation control before authorization.
2. WHEN a User whose current Organization_Role is Administrator submits an Agent_Connection setup, THE Agent_Connection_System SHALL validate that the MCP_Client name is a non-empty text value after leading and trailing whitespace is removed.
3. WHEN a User whose current Organization_Role is Administrator submits an Agent_Connection setup, THE Agent_Connection_System SHALL validate that the requested World_Scope identifies exactly one World within the User's current administrative permissions.
4. WHEN a User whose current Organization_Role is Administrator submits an Agent_Connection setup, THE Agent_Connection_System SHALL validate that every requested Agent_Operation is an implemented Discovery_Operation available for authorization in the first release.
5. WHEN an authenticated User whose current Organization_Role is Administrator authorizes a valid Agent_Connection setup, THE Agent_Connection_System SHALL create one Agent_Connection with a unique Connection_Identifier and a Pending Connection_State.
6. WHEN the Agent_Connection_System creates an Agent_Connection, THE Agent_Connection_System SHALL bind the Agent_Connection to the Connection_Owner, owning Organization, exactly one World in the World_Scope, granted Agent_Operations, creation time, credential expiry time, and Connection_State.
7. WHEN the Agent_Connection_System persists an Agent_Connection creation, THE Agent_Connection_System SHALL atomically commit the Agent_Connection and corresponding Security_Event before issuing one Connection_Credential through the authorized connection flow.
8. WHEN a Pending Agent_Connection successfully presents the issued Connection_Credential and completes supported MCP initialization, THE Agent_Connection_System SHALL atomically commit the Active Connection_State and corresponding Security_Event before reporting activation as successful.
9. IF the MCP_Client name is empty after leading and trailing whitespace is removed, THEN THE Agent_Connection_System SHALL reject Agent_Connection creation without issuing a Connection_Credential or changing persisted Agent_Connection records.
10. IF the requested World_Scope does not identify exactly one World within the Connection_Owner's current administrative permissions, THEN THE Agent_Connection_System SHALL reject Agent_Connection creation without issuing a Connection_Credential or changing persisted Agent_Connection records.
11. IF any requested Agent_Operation is not an implemented Discovery_Operation available for authorization in the first release, THEN THE Agent_Connection_System SHALL reject Agent_Connection creation without issuing a Connection_Credential or changing persisted Agent_Connection records.
12. IF the Connection_Owner lacks a current active Membership for the requested World, THEN THE Agent_Connection_System SHALL reject Agent_Connection creation without issuing a Connection_Credential or changing persisted Agent_Connection records.
13. IF the Connection_Owner's current Organization_Role is not Administrator, THEN THE Agent_Connection_System SHALL reject Agent_Connection creation without issuing a Connection_Credential or changing persisted Agent_Connection records.
14. IF credential presentation or supported MCP initialization fails for a Pending Agent_Connection, THEN THE Agent_Connection_System SHALL retain the Pending Connection_State without issuing another Connection_Credential or changing persisted Agent_Connection records.
15. THE Agent_Connection_System SHALL present the Connection_Credential only through the authorized connection flow.

### Requirement 2: Authenticate Every MCP Request

**User Story:** As a maker, I want every client request tied to a verified connection, so that possession of a server address does not grant Animates access.

#### Acceptance Criteria

1. WHEN the Agent_Connection_System creates an Agent_Client_Principal for an MCP_Client request, THE Agent_Connection_System SHALL have verified the Connection_Credential.
2. WHEN an MCP_Client sends a request, THE Agent_Connection_System SHALL verify that the persisted Connection_State is Active before creating an Agent_Client_Principal.
3. WHEN a Connection_Credential and Active Connection_State verify, THE Agent_Connection_System SHALL derive the Connection_Identifier, Connection_Owner, owning Organization, World_Scope, and granted Agent_Operations only from the persisted Agent_Connection.
4. IF a Connection_Credential is missing, malformed, expired, revoked, or unknown, THEN THE Agent_Connection_System SHALL reject the request before creating an Agent_Client_Principal, returning tenant-owned data, or performing an Agent_Operation.
5. IF the persisted Connection_State is not Active, THEN THE Agent_Connection_System SHALL reject the request before creating an Agent_Client_Principal, returning tenant-owned data, or performing an Agent_Operation.
6. IF Connection_Credential verification or Connection_State verification fails, THEN THE Agent_Connection_System SHALL leave Agent_Connection and World state unchanged.
7. THE Agent_Connection_System SHALL store no complete reusable Connection_Credential in the Tenant_Data_Store, logs, Security_Events, Access_Manifests, or web views.
8. THE Agent_Connection_System SHALL exclude complete reusable Connection_Credentials from MCP responses and errors.

### Requirement 3: Apply Existing Animates Authorization

**User Story:** As a World member, I want agent access constrained by my current Animates permissions, so that connecting a client cannot increase my authority.

#### Acceptance Criteria

1. WHEN an authenticated MCP_Client requests an Agent_Operation, THE Agent_Connection_System SHALL evaluate Effective_Authorization at the start of the request from the active Agent_Connection, current active Membership, current Organization_Role, requested World, and requested Agent_Operation.
2. THE Effective_Authorization SHALL grant only Agent_Operations that the Connection_Owner may perform through the existing Animates authorization path.
3. IF any Effective_Authorization input is unavailable, THEN THE Agent_Connection_System SHALL reject the request without returning tenant-owned data or changing Agent_Connection or World state.
4. IF the Connection_Owner's Membership is inactive, THEN THE Agent_Connection_System SHALL reject the request without revealing whether the requested World or Agent_Operation exists.
5. IF the Connection_Owner lacks current access to the requested World, THEN THE Agent_Connection_System SHALL reject the request without revealing whether the requested World exists.
6. WHEN the Connection_Owner's Organization_Role changes, THE Agent_Connection_System SHALL use the current Organization_Role for the next MCP_Client request.
7. IF an MCP_Client requests a World outside the Agent_Connection's World_Scope, THEN THE Agent_Connection_System SHALL reject the request without revealing whether the requested World exists or changing Agent_Connection or World state.
8. IF an MCP_Client requests an Agent_Operation outside Effective_Authorization, THEN THE Agent_Connection_System SHALL reject the request without revealing unavailable authorization details or performing the Agent_Operation.
9. THE Tenant_Data_Store SHALL enforce Organization and World ownership for every Agent_Client_Principal data access through Row_Level_Security.
10. WHEN the Hosted_Web_Service uses a pooled database connection for an Agent_Client_Principal, THE Hosted_Web_Service SHALL establish transaction-local context for the Agent_Client_Principal, Organization, World_Scope, and requested Agent_Operation before the first tenant-owned data access.
11. IF transaction-local context cannot be established, THEN THE Hosted_Web_Service SHALL reject the request without tenant-owned data access or state change.
12. WHEN a pooled database transaction ends, THE Hosted_Web_Service SHALL clear the prior Agent_Client_Principal transaction-local context before returning the database connection for reuse.
13. IF removal of prior Agent_Client_Principal context cannot be verified, THEN THE Hosted_Web_Service SHALL quarantine the database connection from reuse.

### Requirement 4: Discover Current Access Truthfully

**User Story:** As a technical maker, I want the client and web application to show what the connection currently permits, so that I can understand the connection before using later agent features.

#### Acceptance Criteria

1. WHEN an authenticated MCP_Client requests capability discovery, THE Agent_Connection_System SHALL generate an Access_Manifest from current persisted connection and authorization records after the capability-discovery request begins.
2. THE Access_Manifest SHALL identify the Connection_Identifier, MCP_Client name, Connection_State, Connection_Owner display identity, World_Scope, supported MCP features, credential expiry time, and generation time.
3. THE Access_Manifest SHALL express the generation time as a timestamp with an explicit timezone or UTC offset.
4. THE Access_Manifest SHALL describe every available Agent_Operation with the operation name, purpose, applicable World scope, read or write classification, approval behavior, availability status, and applicable Ask_Auto_Setting, Action_Record, or Evidence_Requirement safeguards.
5. WHEN the Agent_Connection_System generates an Access_Manifest, THE Agent_Connection_System SHALL include every implemented Agent_Operation that is callable through the connection and permitted by current Effective_Authorization.
6. IF an Agent_Operation is unimplemented, unavailable, not callable through the connection, or outside current Effective_Authorization, THEN THE Agent_Connection_System SHALL omit the Agent_Operation from the available Agent_Operations.
7. THE Access_Manifest SHALL represent the complete set of Agent_Operations available through the current Agent_Connection at the stated generation time.
8. WHEN Effective_Authorization changes, THE Agent_Connection_System SHALL apply the changed Effective_Authorization to the next generated Access_Manifest.
9. WHEN the Animates web application displays an Agent_Connection, THE Animates web application SHALL use an Access_Manifest generated after the current view request begins for the displayed World_Scope, Connection_State, expiry time, available Agent_Operations, and safeguards.
10. WHEN an available Agent_Operation is subject to an Ask_Auto_Setting, Action_Record, or Evidence_Requirement, THE Access_Manifest SHALL identify the applicable safeguard without claiming that the Agent_Connection bypasses the safeguard.

### Requirement 5: Limit the First Release to Connection and Discovery

**User Story:** As a project maintainer, I want the first story to establish a narrow connection boundary, so that later agent operations build on reviewed authentication and authorization.

#### Acceptance Criteria

1. THE Agent_Connection_System SHALL expose only Discovery_Operations through MCP in the first release.
2. IF an MCP_Client requests a Product_Operation, THEN THE Agent_Connection_System SHALL return a method-unavailable result without reading private World content or changing Agent_Connection or World state.
3. WHERE a Product_Operation is added in a later story, THE Agent_Connection_System SHALL expose the Product_Operation only after an equivalent authorized Animates web application or API path exists.
4. WHERE a Product_Operation is added in a later story, THE Agent_Connection_System SHALL apply existing Ask_Auto_Settings, Action_Records, Evidence_Requirements, World permissions, and authorization checks to the Product_Operation.
5. THE Animates web application SHALL remain the human interface for Agent_Connection setup, review, and Revocation.
6. WHEN the Agent_Connection_System creates, activates, renews, revokes, or expires an Agent_Connection, THE Agent_Connection_System SHALL leave Mate, device, Observation, Investigation, evidence, physical-action, and Action_Record content unchanged.
7. WHEN the Agent_Connection_System creates, activates, renews, revokes, or expires an Agent_Connection, THE Agent_Connection_System SHALL request no physical action.

### Requirement 6: Revoke, Expire, and Renew Access

**User Story:** As a maker, I want to revoke a client connection and rely on credential expiry, so that access ends when I no longer trust or use the client.

#### Acceptance Criteria

1. WHEN a Connection_Owner views an Agent_Connection in the Animates web application, THE Agent_Connection_System SHALL provide a Revocation control for the Agent_Connection.
2. WHEN a User whose current Organization_Role is Administrator views an Agent_Connection owned by the User's Organization, THE Agent_Connection_System SHALL provide a Revocation control for the Agent_Connection.
3. IF a User is neither the Connection_Owner nor a User whose current Organization_Role is Administrator in the owning Organization, THEN THE Agent_Connection_System SHALL reject the Revocation request without changing the Agent_Connection or Security_Events.
4. WHEN an authorized User confirms Revocation, THE Agent_Connection_System SHALL atomically commit the Revoked Connection_State and the corresponding Security_Event before reporting Revocation as successful.
5. WHEN Revocation commits, THE Agent_Connection_System SHALL reject every subsequent request that presents the revoked Agent_Connection's former Connection_Credential.
6. THE Connection_Credential SHALL expire 30 days after issuance.
7. WHEN a Connection_Credential reaches the credential expiry time, THE Agent_Connection_System SHALL atomically commit the Expired Connection_State and the corresponding Security_Event before reporting expiry as complete.
8. WHEN expiry commits, THE Agent_Connection_System SHALL reject every subsequent request that presents the expired Connection_Credential.
9. WHEN a Connection_Owner requests renewal, THE Agent_Connection_System SHALL require a new interactive Animates sign-in and approval by a User whose current Organization_Role is Administrator before issuing a replacement Connection_Credential.
10. WHEN renewal succeeds, THE Agent_Connection_System SHALL atomically commit the replacement Connection_Credential metadata, the expiry time set to 30 days after replacement issuance, and the corresponding Security_Event before reporting renewal as successful.
11. WHEN renewal succeeds, THE Agent_Connection_System SHALL reject every subsequent request that presents the replaced Connection_Credential.
12. IF persistence of a Revocation, expiry, or renewal transition or corresponding Security_Event fails, THEN THE Agent_Connection_System SHALL commit neither the transition nor the Security_Event and SHALL report no durable success.
13. WHEN an Agent_Connection is Revoked, Expired, or renewed, THE Agent_Connection_System SHALL retain only the non-secret connection metadata and Security_Events needed to explain current and former access.
14. THE Agent_Connection_System SHALL exclude complete reusable current and former Connection_Credentials from retained explanatory metadata.

### Requirement 7: Make Connection Access Reviewable in the Web Application

**User Story:** As a technical maker, I want to inspect connected clients in Animates, so that I can see who authorized each connection and what the connection can currently access.

#### Acceptance Criteria

1. WHEN an authorized member opens the Agent_Connections view, THE Animates web application SHALL list only Agent_Connections permitted by the member's current Organization and World permissions.
2. WHEN the Animates web application lists an Agent_Connection, THE Animates web application SHALL show the MCP_Client name, Connection_Owner, World_Scope, Connection_State, creation time, last successful authentication time, expiry time, and current available Agent_Operations.
3. IF an Agent_Connection has no successful authentication time, THEN THE Animates web application SHALL display the last successful authentication time as "No successful authentication".
4. WHEN an authorized member opens an Agent_Connection, THE Animates web application SHALL show an Access_Manifest generated after the current view request begins.
5. WHEN the Connection_Owner opens an Agent_Connection, THE Animates web application SHALL show the Revocation control.
6. WHEN a User whose current Organization_Role is Administrator in the owning Organization opens an Agent_Connection, THE Animates web application SHALL show the Revocation control.
7. IF an authorized member is neither the Connection_Owner nor a User whose current Organization_Role is Administrator in the owning Organization, THEN THE Animates web application SHALL omit the Revocation control.
8. IF a User directly requests an Agent_Connection outside the User's current Organization or World permissions, THEN THE Agent_Connection_System SHALL return no Agent_Connection metadata or indication whether the requested Agent_Connection exists.
9. WHEN a Connection_State or Effective_Authorization changes, THE Animates web application SHALL show the current persisted state and an Access_Manifest generated after the next view request begins.
10. THE Animates web application SHALL exclude Connection_Credentials and private World configuration from Agent_Connection views.

### Requirement 8: Preserve Tenant Isolation and Reviewable Security Events

**User Story:** As an organization member, I want connection records isolated and security-relevant lifecycle changes recorded, so that another tenant cannot inspect or use my agent connections.

#### Acceptance Criteria

1. THE Tenant_Data_Store SHALL record Organization ownership on every Agent_Connection and Security_Event.
2. THE Tenant_Data_Store SHALL record World ownership for the World_Scope of every Agent_Connection and Security_Event.
3. THE Tenant_Data_Store SHALL enforce Organization and World ownership through Row_Level_Security on every Agent_Connection and Security_Event read and write.
4. IF an Interactive_User_Principal or Agent_Client_Principal requests an unauthorized cross-Organization Agent_Connection or Security_Event read, THEN THE Tenant_Data_Store SHALL reject the operation without returning protected data.
5. IF an Interactive_User_Principal or Agent_Client_Principal requests an unauthorized cross-Organization Agent_Connection or Security_Event write, THEN THE Tenant_Data_Store SHALL reject the operation without changing persisted records.
6. IF an Agent_Connection references a World owned by another Organization, THEN THE Tenant_Data_Store SHALL reject the Agent_Connection write without changing persisted records.
7. WHEN the Agent_Connection_System persists an Agent_Connection creation, activation, renewal, Revocation, or expiry transition, THE Agent_Connection_System SHALL atomically commit the lifecycle transition and exactly one corresponding Security_Event.
8. THE Security_Event SHALL identify the Connection_Identifier, event type, acting principal, Organization, affected World_Scope, and event time.
9. IF persistence of a lifecycle Security_Event fails, THEN THE Agent_Connection_System SHALL roll back the corresponding Agent_Connection lifecycle transition.
10. WHEN a Failed_Authentication_Threshold_Crossing occurs, THE Agent_Connection_System SHALL persist one Security_Event for the Failed_Authentication_Threshold_Crossing without storing an attempted credential.
11. WHEN a failed authentication attempt does not cause a Failed_Authentication_Threshold_Crossing, THE Agent_Connection_System SHALL persist no threshold-crossing Security_Event.
12. THE Agent_Connection_System SHALL keep Connection_Credentials, household credentials, private network addresses, private installation details, and presigned media URLs out of Security_Events.

### Requirement 9: Handle Protocol and Availability Failures Without Expanding Access

**User Story:** As a client integrator, I want clear connection errors that fail closed, so that I can correct setup problems without exposing private Animates data.

#### Acceptance Criteria

1. WHEN an authenticated MCP_Client completes supported MCP initialization, THE Agent_Connection_System SHALL return the supported protocol information and Discovery_Operations.
2. IF an MCP_Client requests an unsupported MCP protocol version, THEN THE Agent_Connection_System SHALL reject initialization with a protocol-version error and no tenant-owned data or state change.
3. IF an MCP_Client sends a malformed MCP request, THEN THE Agent_Connection_System SHALL return a malformed-request error without returning tenant-owned data, performing an Agent_Operation, or changing state.
4. IF current Membership, Organization_Role, World permission, Agent_Connection, or authorization records are unavailable, THEN THE Agent_Connection_System SHALL return an availability error without returning private data or using cached broader permissions.
5. IF the Tenant_Data_Store cannot persist an Agent_Connection lifecycle transition, THEN THE Agent_Connection_System SHALL return a persistence error, report no durable success, and leave the last committed Connection_State authoritative.
6. IF capability discovery cannot calculate current Effective_Authorization, THEN THE Agent_Connection_System SHALL return an availability error without an Access_Manifest or private World content.
7. IF an MCP request exceeds the configured request-size limit, THEN THE Agent_Connection_System SHALL return a size-limit error before authentication processing, private data access, or state change.
8. WHEN authentication attempts remain within the configured authentication-rate limit, THE Agent_Connection_System SHALL process each attempt through the normal credential verification path.
9. IF authentication attempts exceed the configured authentication-rate limit, THEN THE Agent_Connection_System SHALL return a rate-limit error without private data access, Agent_Operation execution, or unauthorized state change.
10. THE Agent_Connection_System SHALL distinguish protocol-version, malformed-request, authentication, authorization, availability, persistence, size-limit, and rate-limit MCP error categories without revealing another Organization, World, Membership, Agent_Connection, or private configuration.

### Requirement 10: Use the Accepted Hosted Baseline

**User Story:** As a maintainer, I want agent connections to use the accepted Animates runtime and persistence boundaries, so that the feature does not create a second access-control system.

#### Acceptance Criteria

1. THE Hosted_Web_Service SHALL host the remote MCP endpoint and the Agent_Connections web view.
2. THE Agent_Connection_System SHALL persist Agent_Connections and Security_Events in the Tenant_Data_Store.
3. THE Agent_Connection_System SHALL authenticate Connection_Owners through Supabase Auth before Agent_Connection authorization.
4. THE Agent_Connection_System SHALL use the existing application authorization layer and transaction-local Row_Level_Security context for Interactive_User_Principals and Agent_Client_Principals.
5. IF an MCP_Client presents an Environment_Gateway credential, Background_Agent credential, device credential, or model-provider credential as a Connection_Credential, THEN THE Agent_Connection_System SHALL reject MCP authentication without creating an Agent_Client_Principal, returning tenant-owned data, or changing state.
6. WHILE an Agent_Connection is Active, THE Agent_Connection_System SHALL support authenticated MCP initialization and Discovery_Operations without requiring an open browser.
7. WHEN the Hosted_Web_Service restarts or is replaced, THE Agent_Connection_System SHALL read Agent_Connection state, Effective_Authorization inputs, and Security_Events from the Tenant_Data_Store before serving affected MCP requests or Agent_Connection views.
8. IF persisted Agent_Connection state or an Effective_Authorization input is unavailable after restart, THEN THE Agent_Connection_System SHALL reject the affected MCP request without private data access or state change.
