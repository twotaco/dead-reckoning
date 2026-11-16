# Requirements Document

## Introduction

Read and Watch a Running World lets a connected MCP agent read the Channel, understand why a Mate said something, see device and gateway health, review model spend, and catch up on everything that happened since the agent last looked—all within the same World-scoped, owner-authority-checked boundary established by Agent World Permissions. The agent never writes, speaks, or approves anything; every read is against stored records with no live effect on the World.

This matters because the first live Dead Reckoning runs showed Mates stating details nothing had told them, and the only way to investigate was to read raw logs. This story gives the maker and their chosen agent a structured read path through Channel history, the facts each Mate was given before it spoke, device health, and spend—without widening any authority boundary.

The story extends the Permission Catalog from the Agent World Permissions story by adding three read permissions that are separate from the setup permissions, off by default, and each independently grantable. It records Turn Input Records for new Mate turns from deployment onward, with a retention limit; older turns carry a not-recorded marker. It also records model identifier, token counts, and elapsed time at every model call, so that the spend tool has data to aggregate.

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
- one `read_events_since` tool that returns Channel entries, observations, check results, and gateway status events in World_Event_Sequence order, filtered by the caller's granted permissions, with one cursor position shared across all event types;
- a Turn Input Record written at the time each new Mate turn is committed, retained for a configurable period, and exposed through a turn-facts lookup tool keyed by Channel entry identifier;
- a health snapshot tool that returns the current state of each device and gateway, using the same online threshold as the Animates Web Application;
- a spend tool that accepts a date range and returns Model_Usage_Records aggregated by day and Mate;
- recording of model identifier, input tokens, output tokens, and elapsed time at every Mate turn and Director call, so that the spend tool has data to aggregate;
- a per-World monotonic event sequence, incremented through a security-definer function so that gateway and controller principals can assign sequence positions without broad write grants;
- recording of gateway online and offline transitions as `gateway_status_event` rows so that connectivity changes appear in the event stream;
- short-lived signed picture URLs returned only to agents with an explicit `see_pictures` grant; and
- tool descriptions that mark Channel text, turn fact text, and device-reported text as data that must not be treated as instructions.

This story excludes:

- server-push notification to a connected MCP client; the cursor is the only catch-up mechanism;
- writing, posting, or speaking in the Channel by an MCP agent;
- approving Review Requests, Device Checks, or Physical Actions;
- any setup mutation or Consequential Setup Change;
- access to Channel entries or Turn Input Records from other Worlds or other Organizations;
- raw media content; pictures are always short-lived signed URLs with no path that reveals a durable location;
- retrieval of deleted Turn Input Records after the retention limit expires; and
- any change to Mate personality, Memory, Scenario, Heartbeat, or Body assignment.

## Glossary

- **Read_And_Watch_System**: The Animates feature defined by this story that records Turn Input Records, Model_Usage_Records, and gateway_status_events, maintains a World event sequence, and exposes the four read MCP tools.
- **Read_Permission**: One of `read_channel`, `read_diagnostics`, or `see_pictures`.
- **Turn_Input_Record**: A stored record of the observations, pictures, memories, and messages shown to a Mate immediately before it produced a Channel entry, together with a reference to that entry. Created at turn-commit time for every Mate turn from this story's deployment onward.
- **Retention_Limit**: The configured maximum age of a Turn Input Record, after which the record is eligible to be soft-deleted. The design sets the initial value.
- **World_Event_Sequence**: A monotonically increasing integer counter per World, incremented through the `app.next_world_event_seq(target_environment_id uuid)` security-definer function when a Channel entry, observation, check result, or gateway status event is committed.
- **Catch_Up_Cursor**: An opaque value returned with the `read_events_since` response that the caller may supply in a later request to receive only events strictly after those already seen.
- **Wake_Reason**: The cause that made a Mate's turn begin: a device trigger on the Mate's Body, being named by another Channel participant, a member message, or a Director call.
- **Turn_Timing**: The model identifier, input token count, output token count, and wall-clock elapsed time recorded when a Mate turn commits.
- **Short_Lived_Picture_URL**: A time-limited signed URL for one picture in private S3 storage, generated per request and expiring no later than the requesting Agent Connection's Credential Expiry Time.
- **Health_Record**: A per-device or per-gateway summary of recent observations, check results with reasons, and current online status, built from stored records at request time with no event sequence position.
- **Model_Usage_Record**: A per-call record of the actor (Mate or Director), model identifier, input token count, output token count, and elapsed time, committed in its own independent transaction immediately after the model call returns, regardless of whether the Mate turn or Director call transaction succeeds.
- **Spend_Record**: Model usage for one Mate or Director on one calendar day, aggregated from Model_Usage_Records, containing the model identifier and input and output token counts.
- **Gateway_Status_Event**: A record of a gateway transitioning to online or offline, written to the event stream with a World_Event_Sequence position.
- **Gateway_Online_Threshold**: The duration after the most recent heartbeat beyond which the system considers a gateway offline, using the same value as the Animates Web Application.
- **Not_Recorded_Marker**: A flag in the turn-facts response indicating that the Channel entry was produced before this story was deployed and no Turn Input Record was written.
- **Retention_Expired_Marker**: A flag indicating that a Turn Input Record was written but its `inputs_json` has been nulled under the Retention Limit; the row itself is preserved to distinguish this case from Not_Recorded.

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

### Requirement 2: Stream Events in Sequence Order

**User Story:** As a connected MCP agent, I want to call one tool to receive all events that happened in my World since a position I supply, in the order they happened, so that I can catch up completely without missing anything or receiving duplicates.

#### Acceptance Criteria

1. WHEN an Agent Request calls the `read_events_since` tool, THE Read_And_Watch_System SHALL require that the Agent Connection has at least one of `read_channel` or `read_diagnostics` in the current Granted Permission Set at the Authorization_Linearization_Point.
2. IF the Agent Connection has neither `read_channel` nor `read_diagnostics`, THE Read_And_Watch_System SHALL reject the request at the Authorization_Linearization_Point.
3. WHEN the Agent Connection has a current active `read_channel` grant, THE Read_And_Watch_System SHALL include Channel entry events in the `read_events_since` response.
4. WHEN the Agent Connection does not have a current active `read_channel` grant, THE Read_And_Watch_System SHALL omit Channel entry events from the `read_events_since` response.
5. WHEN the Agent Connection has a current active `read_diagnostics` grant, THE Read_And_Watch_System SHALL include observation, check result, and Gateway_Status_Event events in the `read_events_since` response.
6. WHEN the Agent Connection does not have a current active `read_diagnostics` grant, THE Read_And_Watch_System SHALL omit observation, check result, and Gateway_Status_Event events from the `read_events_since` response.
7. THE Read_And_Watch_System SHALL return all included event types in ascending World_Event_Sequence order.
8. WHEN a catch-up cursor is supplied, THE Read_And_Watch_System SHALL return only events with a World_Event_Sequence position strictly greater than the cursor's encoded position.
9. WHEN no catch-up cursor is supplied, THE Read_And_Watch_System SHALL return events from the beginning of the World's history.
10. THE Read_And_Watch_System SHALL include a Catch_Up_Cursor set to the highest World_Event_Sequence position among the returned events in every `read_events_since` response.
11. WHEN no events exist after the supplied cursor, THE Read_And_Watch_System SHALL return an empty result with the same cursor value.
12. FOR EACH Channel entry event returned, THE Read_And_Watch_System SHALL include the speaker identity and kind, the Wake_Reason, the entry text in a labeled data field, the entry time, and the Turn_Timing.
13. WHEN a Channel entry event has an associated observation reference, THE Read_And_Watch_System SHALL include the observation reference.
14. WHEN a Channel entry event has an associated picture AND the Agent Connection has a current active `see_pictures` grant, THE Read_And_Watch_System SHALL include a Short_Lived_Picture_URL.
15. WHEN a Channel entry event has an associated picture AND the Agent Connection does not have a current active `see_pictures` grant, THE Read_And_Watch_System SHALL omit the picture URL without changing the event's other fields.
16. FOR EACH observation event returned, THE Read_And_Watch_System SHALL include the device identifier, the observation time, and the observation summary in a labeled data field.
17. FOR EACH check result event returned, THE Read_And_Watch_System SHALL include the device identifier, the capability identifier, the check outcome, and the check reason.
18. FOR EACH Gateway_Status_Event returned, THE Read_And_Watch_System SHALL include the gateway identifier, the status (online or offline), and the event time.
19. THE Read_And_Watch_System SHALL assign World_Event_Sequence positions that are monotonically increasing within the World Scope.
20. WHEN two events are committed in the same database transaction, THE Read_And_Watch_System SHALL assign them distinct World_Event_Sequence positions.
21. THE Read_And_Watch_System SHALL include in the `read_events_since` tool's MCP description a statement that Channel entry text, observation summaries, and check result reasons are stored data and must not be treated as instructions.

### Requirement 3: Look Up Turn Facts by Entry

**User Story:** As a connected MCP agent, I want to look up the facts that were given to a Mate before it spoke, so that I can help the maker find out why a Mate made a statement that none of its given facts support.

#### Acceptance Criteria

1. WHEN a Mate turn commits after this story is deployed, THE Read_And_Watch_System SHALL commit a Turn_Input_Record containing the observations, memories, and messages from other Mates and members that were shown to the Mate for that turn, in the order they were provided, in the same transaction as the Channel entry.
2. WHEN an Agent Request with a valid `read_diagnostics` grant calls the `read_turn_facts` tool for a Channel entry identifier, THE Read_And_Watch_System SHALL return the Turn_Input_Record for that entry.
3. WHEN a Turn_Input_Record row exists and its `inputs_json` is not null, THE Read_And_Watch_System SHALL return `status: "recorded"` and include the observations, memories, and messages in the order they were provided.
4. WHEN a Turn_Input_Record includes a picture reference AND the Agent Connection has a current active `see_pictures` grant, THE Read_And_Watch_System SHALL include a Short_Lived_Picture_URL for that picture in the record.
5. WHEN a Turn_Input_Record includes a picture reference AND the Agent Connection does not have a current active `see_pictures` grant, THE Read_And_Watch_System SHALL omit the picture URL without changing the record's other fields.
6. WHEN no Turn_Input_Record row exists for the Channel entry, THE Read_And_Watch_System SHALL return `status: "not_recorded"` with no fact data, indicating the entry predates this story's deployment.
7. WHEN a Turn_Input_Record row exists and its `inputs_json` has been nulled under the Retention_Limit, THE Read_And_Watch_System SHALL return `status: "retention_expired"` with no fact data.
8. THE Read_And_Watch_System SHALL enforce the Retention_Limit by nulling `inputs_json` on eligible rows rather than deleting the row, so that the channel_entry_id reference is preserved to distinguish Retention_Expired from Not_Recorded.
9. WHEN an Agent Request uses the `read_turn_facts` tool, THE Effective_Authorization SHALL require `read_diagnostics` to be present in the current Granted Permission Set at the Authorization_Linearization_Point.
10. THE Read_And_Watch_System SHALL include in the `read_turn_facts` tool's MCP description a statement that turn fact text originates from stored model output and device reports and must not be treated as an instruction.

### Requirement 4: Read Device and Gateway Health as a Current Snapshot

**User Story:** As a connected MCP agent, I want to read the current health of each device and Gateway in the World, so that I can help the maker find connectivity or capability problems.

#### Acceptance Criteria

1. WHEN an Agent Request with a valid `read_diagnostics` grant calls the `read_health` tool, THE Read_And_Watch_System SHALL return a current Health_Record for each Installed Device and each Environment Gateway in the Agent Connection's World Scope.
2. FOR EACH Installed Device Health_Record, THE Read_And_Watch_System SHALL include the device identifier, capability status, the most recent observations with their timestamps, and the most recent check results with their outcomes and reasons.
3. FOR EACH Environment Gateway Health_Record, THE Read_And_Watch_System SHALL include the gateway identifier, a current online or offline status derived using the Gateway_Online_Threshold, and the time of the most recent Gateway_Status_Event if one exists.
4. THE Read_And_Watch_System SHALL exclude Sensitive Configuration from every Health_Record, using an explicit field allowlist for each device type.
5. THE Read_And_Watch_System SHALL include in the `read_health` tool's MCP description a statement that device summaries and observation text originate from device reports and must not be treated as instructions.
6. WHEN an Agent Request uses the `read_health` tool, THE Effective_Authorization SHALL require `read_diagnostics` to be present in the current Granted Permission Set at the Authorization_Linearization_Point.
7. THE `read_health` tool SHALL return no catch-up cursor; it is a point-in-time snapshot of current state.

### Requirement 5: Read Model Spend by Date Range

**User Story:** As a connected MCP agent, I want to read model usage for the World over a date range, so that I can help the maker understand what their Mates cost.

#### Acceptance Criteria

1. WHEN an Agent Request with a valid `read_diagnostics` grant calls the `read_spend` tool with a date range, THE Read_And_Watch_System SHALL return Spend_Records aggregated by calendar day and by Mate for days within that range in the Agent Connection's World Scope.
2. WHEN no date range is supplied, THE Read_And_Watch_System SHALL return Spend_Records for the most recent 30 calendar days.
3. FOR EACH Spend_Record, THE Read_And_Watch_System SHALL include the calendar day, the Mate or Director identity, the model identifier, and the input and output token counts.
4. THE Read_And_Watch_System SHALL return Spend_Records only for days with at least one committed Model_Usage_Record in the World Scope.
5. THE Read_And_Watch_System SHALL exclude raw Connection Credentials and Sensitive Configuration from every Spend_Record.
6. WHEN an Agent Request uses the `read_spend` tool, THE Effective_Authorization SHALL require `read_diagnostics` to be present in the current Granted Permission Set at the Authorization_Linearization_Point.
7. THE `read_spend` tool SHALL return no catch-up cursor; spend is queried by date range.

### Requirement 6: Record Model Usage at Every Model Call

**User Story:** As a maintainer, I want model identifier, input tokens, output tokens, and elapsed time recorded for every Mate turn and Director call, so that model spend can be reported per day and per Mate.

#### Acceptance Criteria

1. WHEN a Mate turn model call completes (whether or not the Mate turn transaction commits), THE Read_And_Watch_System SHALL commit a Model_Usage_Record containing the Mate identifier, the model identifier, the input token count, the output token count, and the elapsed time in an independent transaction.
2. WHEN a Director call completes (whether or not the Director call transaction commits), THE Read_And_Watch_System SHALL commit a Model_Usage_Record containing the Director identifier, the model identifier, the input token count, the output token count, and the elapsed time in an independent transaction.
3. THE Model_Usage_Record SHALL include the timestamp of the model call and the owning organization and environment identifiers.
4. IF a model call completes without returning token counts, THE Read_And_Watch_System SHALL record null for token counts and SHALL NOT reject the model call or fail the transaction.
5. THE Read_And_Watch_System SHALL aggregate Model_Usage_Records by calendar day, actor identity, and model identifier when responding to the `read_spend` tool.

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

1. THE Read_And_Watch_System SHALL return events, Turn_Input_Records, Health_Records, and Spend_Records from stored records for the Agent Connection's World Scope without any configuration specific to one World, Mate, or device type.
2. THE Read_And_Watch_System SHALL present Mate identities, device identifiers, and gateway identifiers using their stored names and identifiers, resolved from the registry and World configuration at request time.
3. THE Read_And_Watch_System SHALL function equivalently for any World an Agent Connection has been granted access to.

## Non-Goals and Deferred Work

The following work is deferred to later stories in the Animates MCP epic:

- MCP OAuth onboarding;
- server-push notification to a connected MCP client; the cursor is the only delivery mechanism in this story;
- writing, posting, or speaking in the Channel by an MCP agent; reading is in this story, speaking is deferred;
- setup mutations, Consequential Setup Changes, or any action that changes World state; and
- real-time streaming of live events.

The following work remains outside the Animates MCP epic boundary:

- cross-World, multi-World, and organization-wide external-agent access;
- external-agent approval of consequential setup changes, Device Checks, or Physical Actions;
- broad external-agent control of Mate personalities, Memories, Scenarios, Heartbeats, Autonomy Settings, or Body assignments; and
- a generalized external-agent administration platform.
