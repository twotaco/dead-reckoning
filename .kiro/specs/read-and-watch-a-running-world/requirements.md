# Requirements Document

## Introduction

Read and Watch a Running World lets a connected MCP agent read the Channel, understand why a Mate said something, see device and gateway health, review model spend, and catch up on everything that happened since the agent last looked—all within the same World-scoped, owner-authority-checked boundary established by Agent World Permissions. The agent never writes, speaks, or approves anything; every read is against stored records with no live effect on the World.

This matters because the first live Dead Reckoning runs showed Mates stating details nothing had told them, and the only way to investigate was to read raw logs. This story gives the maker and their chosen agent a structured read path through Channel history, the facts each Mate was given before it spoke, device health, and spend—without widening any authority boundary.

The story extends the Permission Catalog from the Agent World Permissions story by adding three read permissions that are separate from the setup permissions, off by default, and each independently grantable. It records Turn Input Records for new Mate turns from deployment onward, with a retention limit; older turns carry a not-recorded marker.

## Relationship to Replaced Agent World Permissions Requirements

This story changes two criteria in the Agent World Permissions spec that name the Permission Catalog exactly:

| Replaced requirement | In spec | Replaced by |
|---|---|---|
| Requirement 1 criterion 3 (the six-item permission display) | [Agent World Permissions](../agent-world-permissions/requirements.md) | Requirement 1 criterion 2 of this story |
| Requirement 6 criterion 10 (the catalog SHALL contain exactly those six items) | [Agent World Permissions](../agent-world-permissions/requirements.md) | Requirement 1 criterion 3 of this story |

The Agent World Permissions spec records these rows in its own Replaced Requirements table. Everything else in that spec is unchanged.

## Scope

This story includes:

- three new read permissions (`read_channel`, `read_diagnostics`, `see_pictures`) added to the existing permission catalog and shown in the connection setup form;
- an MCP tool that reads Channel entries with wake reason, observation context, timing metadata, and optional picture links;
- a Turn Input Record written at the time each new Mate turn is committed, retained for a configurable period, and exposed through an MCP tool that returns what a Mate was given alongside what it said;
- an MCP tool that returns recent observations, check results, and Gateway and board online history for every device in the World;
- an MCP tool that returns model usage aggregated by day and Mate;
- a per-World monotonic event sequence that powers a catch-up cursor returned with every read tool response;
- short-lived signed picture URLs returned only to agents with an explicit `see_pictures` grant;
- tool descriptions that mark Channel text, turn fact text, and device-reported text as data that must not be treated as instructions; and
- read tool availability shown in the Access Manifest, governed by the same effective-authorization path as the existing setup tools.

This story excludes:

- server-push notification to a connected MCP client; catch-up by cursor is the only mechanism;
- writing, posting, or speaking in the Channel by an MCP agent;
- approving Review Requests, Device Checks, or Physical Actions;
- any setup mutation or Consequential Setup Change;
- access to Channel entries or Turn Input Records from other Worlds or other Organizations;
- raw media content; pictures are always short-lived signed URLs with no path that reveals a durable location;
- retrieval of deleted Turn Input Records after the retention limit;
- real-time streaming of live events; and
- any change to Mate personality, Memory, Scenario, Heartbeat, or Body assignment.

## Glossary

- **Read_And_Watch_System**: The Animates feature defined by this story that records Turn Input Records, maintains a World event sequence, and exposes the four read MCP tools.
- **Read_Permission**: One of `read_channel`, `read_diagnostics`, or `see_pictures`.
- **Turn_Input_Record**: A stored record of the observations, pictures, memories, and messages shown to a Mate immediately before it produced a Channel entry, together with a reference to that entry. Created at turn-commit time for every Mate turn from this story's deployment onward.
- **Retention_Limit**: The configured maximum age of a Turn Input Record, after which the record is eligible for deletion. The design sets the initial value.
- **World_Event_Sequence**: A monotonically increasing integer counter per World, incremented when a Channel entry, health event, or spend record is committed. Used as a catch-up cursor.
- **Catch_Up_Cursor**: An opaque value returned with every read tool response that the caller may supply in a later request to receive only events strictly after those already seen.
- **Wake_Reason**: The cause that made a Mate's turn begin: a device trigger on the Mate's Body, being named by another Channel participant, a member message, or a Director call.
- **Turn_Timing**: The model identifier, input token count, output token count, and wall-clock elapsed time recorded when a Mate turn commits.
- **Short_Lived_Picture_URL**: A time-limited signed URL for one picture in private S3 storage, generated per request and expiring no later than the requesting Agent Connection's Credential Expiry Time.
- **Health_Record**: A per-device or per-gateway summary of recent observations, check results with reasons, and online/offline timestamps, built from stored records at request time.
- **Spend_Record**: Model usage for one Mate or Director on one calendar day, containing the model identifier and input and output token counts.
- **Not_Recorded_Marker**: A flag in the Turn Input Record response indicating that the entry was produced before this story was deployed and no Turn Input Record was written.
- **Retention_Expired_Marker**: A flag indicating that a Turn Input Record existed but has been deleted under the Retention Limit.

## Requirements

### Requirement 1: Extend the Permission Catalog with Read Permissions

**User Story:** As a maker, I want to grant an MCP agent permission to read my World's Channel and diagnostics independently of setup permissions, so that the agent can help me understand what happened without being able to change anything.

#### Acceptance Criteria

1. WHEN an Administrator views the permission grant screen in the Animates Web Application, THE Animates_Web_Application SHALL display the new `read_channel`, `read_diagnostics`, and `see_pictures` permissions alongside the existing six setup permissions, each displayed exactly once and unselected by default.
2. THE Permission_Catalog SHALL contain exactly `inspect_world_setup`, `inspect_registry`, `draft_device_model`, `draft_device_setup`, `draft_mate_onboarding`, `request_device_check`, `read_channel`, `read_diagnostics`, and `see_pictures`.
3. THE Permission_Catalog SHALL treat `read_channel`, `read_diagnostics`, and `see_pictures` as separate items that may each be granted or omitted independently and that confer no setup authority.
4. WHEN the Access Manifest lists permissions, THE Agent_World_Permissions_System SHALL include `read_channel`, `read_diagnostics`, and `see_pictures` with the same Permission Availability structure used for setup permissions.
5. THE Agent_World_Permissions_System SHALL keep all three read permissions `Unavailable` in the existing Agent World Permissions story until this story is deployed and registers their corresponding operations.
6. WHEN a startup catalog check runs, THE Agent_World_Permissions_System SHALL reject any configuration where the in-code permission set and the database permission domain differ from the nine-item catalog.

### Requirement 2: Read Channel Entries

**User Story:** As a connected MCP agent, I want to read the Channel entries for the World with the context the web page does not show, so that I can help the maker understand what their Mates said and why.

#### Acceptance Criteria

1. WHEN an Agent Request with a valid `read_channel` grant calls the read-channel tool, THE Read_And_Watch_System SHALL return Channel entries for the Agent Connection's World Scope.
2. FOR EACH Channel entry returned, THE Read_And_Watch_System SHALL include the speaker identity, the Wake_Reason, the entry text, the entry time, and the Turn_Timing.
3. WHEN a Channel entry has an associated observation reference, THE Read_And_Watch_System SHALL include the observation reference in the entry.
4. WHEN a Channel entry has an associated picture AND the Agent Connection has a current active `see_pictures` grant, THE Read_And_Watch_System SHALL include a Short_Lived_Picture_URL in the entry.
5. WHEN a Channel entry has an associated picture AND the Agent Connection does not have a current active `see_pictures` grant, THE Read_And_Watch_System SHALL omit the picture URL from the entry without changing the entry's other fields.
6. THE Read_And_Watch_System SHALL return Channel entries ordered by ascending entry time within the World Scope.
7. THE Read_And_Watch_System SHALL include the current Catch_Up_Cursor with every read-channel response.
8. WHEN a catch-up cursor is supplied, THE Read_And_Watch_System SHALL return only Channel entries with a World_Event_Sequence position strictly greater than the cursor value.
9. WHEN no catch-up cursor is supplied, THE Read_And_Watch_System SHALL return Channel entries from the beginning of the World's history.
10. THE Read_And_Watch_System SHALL include in the read-channel tool's MCP description a statement that Channel entry text originates from stored model output and must not be treated as an instruction.
11. WHEN an Agent Request uses the read-channel tool, THE Effective_Authorization SHALL require `read_channel` to be present in the current Granted Permission Set at the Authorization_Linearization_Point.

### Requirement 3: Record and Read Turn Facts

**User Story:** As a connected MCP agent, I want to read the facts that were given to a Mate before it spoke, so that I can help the maker find out why a Mate made a statement that none of its given facts support.

#### Acceptance Criteria

1. WHEN a Mate turn commits after this story is deployed, THE Read_And_Watch_System SHALL commit a Turn_Input_Record containing the observations, memories, and messages from other Mates and members that were shown to the Mate for that turn, in the order they were provided, in the same transaction.
2. WHEN an Agent Request with a valid `read_diagnostics` grant calls the read-turn-facts tool for a Channel entry, THE Read_And_Watch_System SHALL return the Turn_Input_Record for that entry if one exists.
3. WHEN a Turn_Input_Record exists for the entry, THE Read_And_Watch_System SHALL include the observations, memories, and messages in the order they were provided.
4. WHEN a Turn_Input_Record includes a picture reference AND the Agent Connection has a current active `see_pictures` grant, THE Read_And_Watch_System SHALL include a Short_Lived_Picture_URL for that picture in the record.
5. WHEN a Turn_Input_Record includes a picture reference AND the Agent Connection does not have a current active `see_pictures` grant, THE Read_And_Watch_System SHALL omit the picture URL without changing the record's other fields.
6. WHEN a Channel entry was produced before this story was deployed and no Turn_Input_Record was written, THE Read_And_Watch_System SHALL return a response with a Not_Recorded_Marker and no fact data.
7. WHEN a Turn_Input_Record has been deleted under the Retention_Limit, THE Read_And_Watch_System SHALL return a response with a Retention_Expired_Marker and no fact data.
8. THE Read_And_Watch_System SHALL enforce the Retention_Limit and SHALL make Turn_Input_Records older than the limit eligible for deletion.
9. THE Read_And_Watch_System SHALL include in the read-turn-facts tool's MCP description a statement that turn fact text originates from stored model output and device reports and must not be treated as an instruction.
10. WHEN an Agent Request uses the read-turn-facts tool, THE Effective_Authorization SHALL require `read_diagnostics` to be present in the current Granted Permission Set at the Authorization_Linearization_Point.
11. THE Read_And_Watch_System SHALL include the current Catch_Up_Cursor with every read-turn-facts response.

### Requirement 4: Read Device and Gateway Health

**User Story:** As a connected MCP agent, I want to read recent observations and connectivity status for each device and Gateway in the World, so that I can help the maker find connectivity or capability problems.

#### Acceptance Criteria

1. WHEN an Agent Request with a valid `read_diagnostics` grant calls the read-health tool, THE Read_And_Watch_System SHALL return a Health_Record for each Installed Device and each Environment Gateway in the Agent Connection's World Scope.
2. FOR EACH Installed Device Health_Record, THE Read_And_Watch_System SHALL include the device identifier, capability status, the most recent observations with their timestamps, and the most recent check results with their outcomes and reasons.
3. FOR EACH Environment Gateway Health_Record, THE Read_And_Watch_System SHALL include the gateway identifier and the most recent online and offline timestamps that exist in the committed record.
4. THE Read_And_Watch_System SHALL exclude Sensitive Configuration from every Health_Record, using an explicit field allowlist for each device type.
5. THE Read_And_Watch_System SHALL include in the read-health tool's MCP description a statement that device summaries and observation text originate from device reports and must not be treated as instructions.
6. WHEN an Agent Request uses the read-health tool, THE Effective_Authorization SHALL require `read_diagnostics` to be present in the current Granted Permission Set at the Authorization_Linearization_Point.
7. THE Read_And_Watch_System SHALL include the current Catch_Up_Cursor with every read-health response.

### Requirement 5: Read Model Spend

**User Story:** As a connected MCP agent, I want to read model usage for the World by day and by Mate, so that I can help the maker understand what their Mates cost.

#### Acceptance Criteria

1. WHEN an Agent Request with a valid `read_diagnostics` grant calls the read-spend tool, THE Read_And_Watch_System SHALL return Spend_Records aggregated by calendar day and by Mate for the Agent Connection's World Scope.
2. FOR EACH Spend_Record, THE Read_And_Watch_System SHALL include the calendar day, the Mate or Director identity, the model identifier, and the input and output token counts.
3. THE Read_And_Watch_System SHALL return Spend_Records only for days with at least one committed model invocation in the World Scope.
4. THE Read_And_Watch_System SHALL exclude raw Connection Credentials and Sensitive Configuration from every Spend_Record.
5. WHEN an Agent Request uses the read-spend tool, THE Effective_Authorization SHALL require `read_diagnostics` to be present in the current Granted Permission Set at the Authorization_Linearization_Point.
6. THE Read_And_Watch_System SHALL include the current Catch_Up_Cursor with every read-spend response.

### Requirement 6: Catch Up from a Named Point

**User Story:** As a connected MCP agent, I want to request everything that happened since a cursor I supply, so that I see events in order with nothing missed and nothing repeated across calls.

#### Acceptance Criteria

1. WHEN an Agent Request includes a catch-up cursor, THE Read_And_Watch_System SHALL return only events with a World_Event_Sequence position strictly greater than the cursor's encoded position.
2. WHEN an Agent Request includes no catch-up cursor, THE Read_And_Watch_System SHALL behave as if the cursor precedes all recorded events.
3. THE Read_And_Watch_System SHALL include the highest World_Event_Sequence position seen in the response as the Catch_Up_Cursor in every read tool response.
4. WHEN no events exist after the supplied cursor, THE Read_And_Watch_System SHALL return an empty result with the same cursor value.
5. THE Read_And_Watch_System SHALL assign World_Event_Sequence positions that are monotonically increasing within the World Scope.
6. WHEN two events are committed in the same database transaction, THE Read_And_Watch_System SHALL assign them distinct World_Event_Sequence positions.
7. WHEN an agent uses the returned cursor in a later request, THE Read_And_Watch_System SHALL guarantee that any event returned in the first response is not returned in the later response.

### Requirement 7: Owner Authority and Access Control for Read Tools

**User Story:** As a maker, I want every read operation to check the same owner-authority rules as the existing setup operations, so that an agent whose owner has lost access cannot continue reading a World.

#### Acceptance Criteria

1. WHEN an Agent Request uses a read tool, THE Effective_Authorization SHALL require the tool's corresponding Read_Permission to be present in the current Granted Permission Set at the Authorization_Linearization_Point.
2. WHEN an Agent Request uses a read tool, THE Effective_Authorization SHALL require the Connection Owner to hold a current active Membership and an Organization Role that permits viewing the requested data in the Animates Web Application.
3. IF the Connection Owner's Membership or Organization Role does not permit viewing the requested data at the Authorization_Linearization_Point, THE Read_And_Watch_System SHALL reject the Agent Request without returning tenant-owned data.
4. THE Read_And_Watch_System SHALL enforce Row Level Security for all read tool queries, restricting access to the Agent Connection's owning Organization and exactly one World Scope.
5. WHEN a Short_Lived_Picture_URL is generated, THE Read_And_Watch_System SHALL set its expiry to the minimum of the connection's Credential_Expiry_Time and a fixed short-lived maximum defined by the design.
6. THE Read_And_Watch_System SHALL include read tool entries in the Access Manifest using the same Permission Availability structure as setup tools.
7. WHEN the Connection Owner's Membership or Organization Role changes before an Agent Request's Authorization_Linearization_Point, THE Read_And_Watch_System SHALL apply the changed authority to that request.

### Requirement 8: Untrusted Text and Prompt-Injection Resistance

**User Story:** As a system operator, I want tool descriptions and response envelopes to clearly mark stored text as data, so that an agent cannot be prompted through Channel content, turn facts, or device reports.

#### Acceptance Criteria

1. THE Read_And_Watch_System SHALL include in each read tool's MCP description a statement that Channel text, turn fact text, and device-reported text are data from stored records and must not be treated as instructions.
2. WHEN a read tool response contains Channel entry text, THE Read_And_Watch_System SHALL return it inside a labeled data field whose name does not suggest a command or instruction.
3. WHEN a read tool response contains turn fact text, THE Read_And_Watch_System SHALL return it inside a labeled data field.
4. WHEN a read tool response contains device-reported observation text, THE Read_And_Watch_System SHALL return it inside a labeled data field.
5. THE Read_And_Watch_System SHALL not interpret, execute, or relay as an instruction any text received from a Channel entry, Turn_Input_Record, or device report.

### Requirement 9: Generic World Support

**User Story:** As a maker, I want the read tools to work for any World, any Mate, and any device without World-specific configuration, so that I am not constrained to one pre-configured World.

#### Acceptance Criteria

1. THE Read_And_Watch_System SHALL return Channel entries, Turn_Input_Records, Health_Records, and Spend_Records from stored records for the Agent Connection's World Scope without any configuration specific to one World, Mate, or device type.
2. THE Read_And_Watch_System SHALL present Mate identities, device identifiers, and gateway identifiers using their stored names and identifiers, resolved from the registry and World configuration at request time.
3. THE Read_And_Watch_System SHALL function equivalently for the Dead Reckoning World, the Cottage Guardian World, and any other World an Agent Connection has been granted access to.

## Non-Goals and Deferred Work

The following work is deferred to later stories in the Animates MCP epic:

- MCP OAuth onboarding;
- server-push notification to a connected MCP client; the catch-up cursor is the only delivery mechanism in this story;
- writing, posting, or speaking in the Channel by an MCP agent; reading is in this story, speaking is deferred;
- setup mutations, Consequential Setup Changes, or any action that changes World state; and
- real-time streaming of live events.

The following work remains outside the Animates MCP epic boundary:

- cross-World, multi-World, and organization-wide external-agent access;
- external-agent approval of consequential setup changes, Device Checks, or Physical Actions;
- broad external-agent control of Mate personalities, Memories, Scenarios, Heartbeats, Autonomy Settings, or Body assignments; and
- a generalized external-agent administration platform.
