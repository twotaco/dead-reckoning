# Requirements Document

## Introduction

Bounded Movement from Mates lets a Mate propose one bounded, ordered sequence of straight-drive and turn steps for the Mate's own Body. The reusable Animates platform keeps model policy in the registry, model-specific mechanisms in the Driver, and execution within the existing proposal, approval, authorization, action-ledger, hard-time-limit, and factual-outcome path.

The feature validates each sequence against active registry ranges and owner-selected values, preserves immutable approval and action-ledger contents, receives and references the single Movement Session created and owned by Safe Return Home at movement admission, and supervises measured execution and directional guards. The Python Local Device Agent verifies the approved command digest and independently validates every step and sequence total against active registry and owner-selected limits before movement. Durable writes to the existing Movement Session cover state transitions, every Step Completion including the final step, and causal guard failures; ordinary guard readings remain in memory. The final state transition through `ReturnSupervisor.movement_ended` on the shared Movement Session transfers terminal control to Safe Return Home.

Replaces nothing.

### Replaced requirements

Requirements here that a later story has taken over. The story named in a row is the only place that requirement is now edited.

| Requirement | Replaced by | Date |
|---|---|---|
| 5.1 | [Mates choose to move](../mates-choose-to-move/requirements.md), Requirement 9.6 | 2026-11-17 |
| 5.4 | [Mates choose to move](../mates-choose-to-move/requirements.md), Requirement 9.7 | 2026-11-17 |

This story builds on the existing proposal, approval, authorization, action-ledger, single-execution, hard-time-limit, Safe Stop, and factual outcome-classification behavior. Safe Return Home continues to own movement admission, battery policy, the sole Movement Session, return movement, Home contact, interrupted recovery, and missed-return alerts.

## Glossary

- **Bounded_Movement_System**: The reusable Animates platform behavior that exposes, validates, executes, supervises, records, and hands off bounded movement.
- **Device_Model**: A reusable description of a hardware type.
- **Device_Model_Registry_Entry**: The shared, secret-free definition of one Device_Model's movement settings, directions, guard rules, timing rules, and compatible return requirements.
- **Registry_Revision**: The immutable revision identifier for a Device_Model_Registry_Entry.
- **Installed_Device**: A particular owned device registered in one World.
- **Mate**: A persistent AI identity that can propose movement only for the Mate's own Body.
- **Body**: The Installed_Device wrapped by one Mate.
- **Owner**: A person authorized by existing Animates behavior to configure a Body.
- **Driver**: The model-specific adapter that performs movement, measurement, guard acquisition, and stopping under the active Device_Model_Registry_Entry.
- **Driver_Revision**: The immutable revision identifier for Driver behavior.
- **Compatible_Return_Capability**: A Safe Return Home capability whose methods, bounds, guard requirements, and Home evidence satisfy the active Device_Model_Registry_Entry.
- **Durable_Owner_Enablement**: The Owner's persisted choice to expose bounded movement for one Body.
- **Movement_Validation**: A supervised check that the Device_Model, Driver, and Device_Model_Registry_Entry work together for movement, measurement, guards, stopping, and return integration.
- **Movement_Affecting_Change**: A change to the Device_Model, Driver, or Device_Model_Registry_Entry that changes movement, measurement, guard, stopping, or return behavior.
- **Movement_Setting**: One registry-defined limit used to validate or supervise movement.
- **Movement_Settings**: The complete set of active owner-selected or default Movement_Settings, including per-step travel, speed, step count, Aggregate_Distance, Planned_Movement_Time, guard timing, and registry-defined relations.
- **Safe_Minimum**: The inclusive lowest value permitted for a Movement_Setting.
- **Model_Default**: The registry value applied when the Owner has no selected value for a Movement_Setting.
- **Model_Ceiling**: The inclusive highest value permitted for a Movement_Setting.
- **Declared_Unit**: The registry-defined unit for a numeric value.
- **Ordered_Bounded_Sequence**: One ordered, nonempty list of Straight_Drive_Steps and Turn_Steps in one Mate proposal.
- **Bounded_Step**: One Straight_Drive_Step or Turn_Step.
- **Straight_Drive_Step**: A Bounded_Step with a registry-enabled linear direction, distance, speed, and required Declared_Units.
- **Turn_Step**: A Bounded_Step with a registry-enabled turn direction, heading change, speed, and required Declared_Units.
- **Normalized_Movement_Plan**: The complete Driver-independent representation of an Ordered_Bounded_Sequence, including each step's position, kind, direction, planned travel, speed, time, and Declared_Units.
- **Aggregate_Distance**: The registry-defined sum of distance contributions from the Normalized_Movement_Plan.
- **Planned_Movement_Time**: The sum of planned movement time across the Normalized_Movement_Plan.
- **Foundation_Action_Path**: The existing proposal, approval, authorization, action-bounds, action-ledger, single-execution, hard-time-limit, and factual-outcome behavior.
- **Canonical_Binding**: The immutable approval and action-ledger association among the proposal, action bounds, Body, Registry_Revision, Driver_Revision, Compatible_Return_Capability, active Movement_Settings, Ordered_Bounded_Sequence, Normalized_Movement_Plan, and Command_Digest.
- **Command_Digest**: The immutable digest recorded with the approved Canonical_Binding and used to verify that a dispatched command matches the approved command contents.
- **Local_Device_Agent**: The Python process that verifies dispatched commands, independently validates movement bounds, and coordinates the Driver and ReturnSupervisor for one Body.
- **Movement_Effect**: A Driver effect that starts, continues, changes, or ends physical movement.
- **Propulsive_Movement_Effect**: A Movement_Effect that starts, continues, or changes physical movement.
- **Stop_Effect**: A Movement_Effect that ends current physical movement and produces no subsequent propulsion.
- **Step_Completion**: The end of one Bounded_Step after measurements meet or cross planned travel and a Stop_Effect succeeds; the durable ordered fact includes measured linear distance and measured turn in registry-defined units. A step a Guard_Failure stopped part-way is also measured after the stop and saved as a Step_Completion, marked partial in the Sequence_Execution_Result (Requirement 3.15). (changed 2026-11-24)
- **Movement_Session**: The sole durable state record created and owned by the Safe_Return_Home_System at movement admission, received and referenced by the Bounded_Movement_System throughout one admitted movement.
- **Directional_Guard_Rule**: A registry-owned definition of required guards, directions, value rules, freshness, response timing, monitoring timing, and safety classification.
- **Guard_Reading**: A Driver-obtained guard value or response absence evaluated under a Directional_Guard_Rule.
- **Guard_Failure**: A required Guard_Reading that is unavailable, stale, mismatched, invalid, late, or classified as unsafe.
- **Movement_Safety_Stop**: A Stop_Effect requested because of a Guard_Failure, followed by termination of the complete Ordered_Bounded_Sequence.
- **Terminal_Sequence**: An Ordered_Bounded_Sequence ended by completion, hard-time-limit interruption, execution failure, Guard_Failure, failed Stop_Effect, or another Foundation_Action_Path terminal condition.
- **Sequence_Execution_Result**: Factual execution data containing requested and observed effects, measurements, persisted causal Guard_Readings, state transitions, times, and terminal reason.
- **Safe_Return_Home_System**: The sibling Animates behavior that creates and owns exactly one Movement_Session at movement admission and owns return movement, Home contact, interrupted recovery, and missed-return alerts.
- **ReturnSupervisor**: The in-process Safe_Return_Home_System component whose `movement_ended` operation saves the final Movement_Session transition and starts or resumes return processing from shared session state.
- **Owner_View**: The owner-facing World interface for bounded movement settings and status.

## Requirements

### Requirement 1: Define Registry Policy, Owner Values, and Capability Readiness

**User Story:** As an owner, I want bounded movement governed by explicit model ranges and enabled only for a supported Body, so that I can choose permitted limits without making model definitions depend on per-device calibration.

#### Acceptance Criteria

1. THE Device_Model_Registry_Entry SHALL define every movement number, Declared_Unit, enabled direction, Directional_Guard_Rule, timing rule, setting relation, and compatible return requirement used by the Bounded_Movement_System.
2. THE Device_Model_Registry_Entry SHALL define one finite Safe_Minimum, Model_Default, and Model_Ceiling for every Movement_Setting such that Safe_Minimum is less than or equal to Model_Default and Model_Default is less than or equal to Model_Ceiling.
3. THE Movement_Settings SHALL include every per-step, speed, step-count, Aggregate_Distance, Planned_Movement_Time, guard-timing, and cross-setting limit required by the Device_Model_Registry_Entry.
4. WHEN the Owner selects a finite value with the required Declared_Unit within the inclusive range from Safe_Minimum through Model_Ceiling and satisfying registry-defined relations, THE Bounded_Movement_System SHALL durably apply the selected value.
5. WHEN the Owner has no active selected value for a Movement_Setting, THE Bounded_Movement_System SHALL apply the Model_Default.
6. IF an Owner-selected value has an invalid type, is nonfinite, uses a different Declared_Unit, falls outside the inclusive range, or violates a registry-defined relation, THEN THE Bounded_Movement_System SHALL retain the last accepted value and report the permitted range, Model_Default, active value, and violated relation.
7. THE Bounded_Movement_System SHALL apply each fixed Model_Ceiling as a Device_Model definition independently of per-device calibration results.
8. THE Driver SHALL own model-specific movement, measurement, guard-acquisition, and stopping mechanisms while applying every number, direction, guard rule, and classification rule from the active Device_Model_Registry_Entry.
9. WHEN bounded movement is first configured for a Device_Model, Driver, and Device_Model_Registry_Entry combination, THE Bounded_Movement_System SHALL require passed Movement_Validation before dispatching movement.
10. WHEN a Movement_Affecting_Change becomes active, THE Bounded_Movement_System SHALL require new Movement_Validation before dispatching movement under the changed combination.
11. WHEN a change affects neither the Device_Model, Driver, nor Device_Model_Registry_Entry movement behavior, THE Bounded_Movement_System SHALL retain the existing Movement_Validation result.
12. WHEN the Bounded_Movement_System evaluates capability readiness, THE Bounded_Movement_System SHALL require a valid Device_Model_Registry_Entry for the Body's Device_Model, a matching Driver, a Compatible_Return_Capability, and Durable_Owner_Enablement for the Body.
13. WHEN every capability-readiness requirement is present for a Body, THE Bounded_Movement_System SHALL expose bounded movement only to the Mate whose Body is that Body.
14. IF any capability-readiness requirement is absent or invalid, THEN THE Bounded_Movement_System SHALL withhold bounded movement from every Mate.
15. WHEN the Owner changes Durable_Owner_Enablement, THE Bounded_Movement_System SHALL persist the changed enablement before reporting the change as complete.

### Requirement 2: Validate and Bind One Ordered Sequence

**User Story:** As an owner, I want each proposal checked step by step and in aggregate and preserved through approval, so that dispatch cannot substitute or expand the approved movement.

#### Acceptance Criteria

1. WHEN a Mate proposes bounded movement for the Mate's own Body, THE Bounded_Movement_System SHALL accept exactly one Ordered_Bounded_Sequence.
2. IF a Mate proposes bounded movement for a Body other than the Mate's own Body, THEN THE Bounded_Movement_System SHALL reject the complete Ordered_Bounded_Sequence before approval.
3. WHEN the Bounded_Movement_System receives an Ordered_Bounded_Sequence, THE Bounded_Movement_System SHALL require a nonempty sequence containing no more steps than the active step-count value.
4. WHEN the Bounded_Movement_System validates a Bounded_Step, THE Bounded_Movement_System SHALL require exactly one Straight_Drive_Step or Turn_Step with a registry-enabled direction and positive finite travel and speed values in the required Declared_Units.
5. IF a Bounded_Step exceeds an active owner-selected or default per-step, speed, direction, or relational limit, THEN THE Bounded_Movement_System SHALL reject the complete Ordered_Bounded_Sequence before approval.
6. WHEN every Bounded_Step passes validation, THE Bounded_Movement_System SHALL create one Normalized_Movement_Plan that preserves every step exactly once and in the proposed order.
7. WHEN the Bounded_Movement_System creates a Normalized_Movement_Plan, THE Bounded_Movement_System SHALL calculate Aggregate_Distance and Planned_Movement_Time under the active Device_Model_Registry_Entry.
8. IF Aggregate_Distance, Planned_Movement_Time, or a cross-setting relation exceeds or violates an active owner-selected or default limit, THEN THE Bounded_Movement_System SHALL reject the complete Ordered_Bounded_Sequence before approval.
9. WHEN an Ordered_Bounded_Sequence passes every step, aggregate, unit, direction, and relation check, THE Bounded_Movement_System SHALL create one Canonical_Binding and Command_Digest before the Foundation_Action_Path accepts the proposal for approval.
10. THE Canonical_Binding SHALL preserve immutable proposal, action-bounds, Body, Registry_Revision, Driver_Revision, Compatible_Return_Capability, active Movement_Settings, Ordered_Bounded_Sequence, Normalized_Movement_Plan, and Command_Digest contents through approval and action-ledger recording.
11. WHEN the Foundation_Action_Path dispatches an approved command, THE Local_Device_Agent SHALL verify the dispatched command contents against the approved Command_Digest before requesting a Propulsive_Movement_Effect.
12. WHEN Command_Digest verification passes, THE Local_Device_Agent SHALL independently validate each Bounded_Step, Aggregate_Distance, Planned_Movement_Time, Declared_Unit, direction, registry-defined relation, capability-readiness requirement, and required Movement_Validation against the active Device_Model_Registry_Entry and Movement_Settings.
13. IF Command_Digest verification fails or local validation finds an invalid bound, unit, direction, relation, capability-readiness requirement, or Movement_Validation result, THEN THE Local_Device_Agent SHALL request no Propulsive_Movement_Effect and report every failed check.

### Requirement 3: Execute Measured Steps in the Existing Movement Session

**User Story:** As an owner, I want approved steps measured and executed in order with narrowly scoped durable writes to the existing Movement Session, so that Safe Return Home can reconstruct route-based return after restart from the saved departure point and ordered Step Completions.

#### Acceptance Criteria

1. WHEN local Command_Digest verification and independent movement validation pass and the Safe_Return_Home_System admits movement and durably creates and owns exactly one Movement_Session, THE Bounded_Movement_System SHALL receive and reference that existing Movement_Session before requesting the first Propulsive_Movement_Effect.
2. WHEN the Foundation_Action_Path dispatches a verified Canonical_Binding, THE Driver SHALL execute only the Bounded_Steps in the bound order and within the bound values. The one exception is undocking under Mates Choose to Move Requirement 4.9: a new sequence that starts on Home first runs a straight reverse and a turn as measured steps of their own, under the same guards, reported apart from the bound steps. (changed 2026-11-24)
3. WHILE a Bounded_Step is active, THE Driver SHALL measure travel using the model-specific mechanism and registry-defined units and rules.
4. WHEN Driver measurements first meet or cross the planned travel for the active Bounded_Step, THE Driver SHALL request a Stop_Effect as the next Movement_Effect.
5. WHEN a Stop_Effect succeeds after planned travel, THE Bounded_Movement_System SHALL classify the Bounded_Step as Step_Completion.
6. WHEN any Bounded_Step, including the final Bounded_Step, reaches Step_Completion, THE Bounded_Movement_System SHALL durably save in the existing Movement_Session one ordered Step_Completion containing measured linear distance and measured turn in registry-defined units.
7. WHEN the Bounded_Movement_System prepares to request a Propulsive_Movement_Effect after a Step_Completion, THE Bounded_Movement_System SHALL complete the durable Step_Completion save before requesting the Propulsive_Movement_Effect.
8. WHEN the final Bounded_Step reaches Step_Completion, THE Bounded_Movement_System SHALL complete the durable Step_Completion save before classifying the Ordered_Bounded_Sequence as terminal and before calling `ReturnSupervisor.movement_ended`.
9. WHEN the existing Movement_Session changes state, THE Bounded_Movement_System SHALL durably save the state transition before requesting a subsequent Propulsive_Movement_Effect.
10. WHEN every Bounded_Step reaches Step_Completion, THE Driver SHALL complete a Stop_Effect before the Bounded_Movement_System classifies the sequence as terminal.
11. WHEN the Foundation_Action_Path interrupts movement at the hard time limit or execution fails, THE Driver SHALL request a Stop_Effect as the next Movement_Effect before terminal processing.
12. IF a requested Stop_Effect fails or does not complete before the existing foundation hard deadline, THEN THE Bounded_Movement_System SHALL permit no later Propulsive_Movement_Effect for the Ordered_Bounded_Sequence and classify the sequence as terminal.
13. WHEN an Ordered_Bounded_Sequence becomes terminal, THE Bounded_Movement_System SHALL produce a Sequence_Execution_Result containing factual requests, responses, effects, measurements, saved causal Guard_Readings, state transitions, times, and terminal reason.
14. THE Sequence_Execution_Result SHALL leave physical success, failure, or uncertainty to the existing factual outcome-classification behavior.
15. WHEN a Guard_Failure stops a Bounded_Step part-way, THE Bounded_Movement_System SHALL measure what the step did after the Stop_Effect, add it to the Sequence_Execution_Result marked partial, and save it in the existing Movement_Session as the step's Step_Completion, so that nothing after it plans from a guess. A failed save SHALL leave the measurement in the result and SHALL NOT permit further propulsion. (new 2026-11-24)

### Requirement 4: Stop on Directional Guard Failure Before Persistence

**User Story:** As an owner, I want directional guards checked before and during movement and stopping to precede durable recording of a detected hazard, so that storage latency cannot delay a safety stop.

#### Acceptance Criteria

1. THE Device_Model_Registry_Entry SHALL define one Directional_Guard_Rule for every enabled movement direction.
2. WHEN a Propulsive_Movement_Effect is pending, THE Driver SHALL obtain and evaluate every Guard_Reading required for the pending direction before performing the effect.
3. IF a required pre-movement Guard_Reading is unavailable, stale, mismatched, invalid, late, or classified as unsafe, after the one re-read of criterion 12, THEN THE Driver SHALL perform no pending Propulsive_Movement_Effect. (changed 2026-11-24)
4. WHEN a pre-movement Guard_Reading causes movement refusal, THE Bounded_Movement_System SHALL durably save the causal Guard_Reading and refusal state before reporting the refusal.
5. WHILE a Propulsive_Movement_Effect is active, THE Driver SHALL complete and evaluate every required Guard_Reading within the registry-defined monitoring interval.
6. WHILE a Propulsive_Movement_Effect is active, THE Bounded_Movement_System SHALL retain ordinary Guard_Readings in memory without durable persistence.
7. WHILE a Propulsive_Movement_Effect is active, IF a Guard_Failure occurs after the one re-read of criterion 12, THEN THE Driver SHALL request a Stop_Effect as the next Movement_Effect without an intervening durable write or Propulsive_Movement_Effect. (changed 2026-11-24)
8. WHEN the Stop_Effect for a Guard_Failure completes or fails, THE Bounded_Movement_System SHALL durably save the causal Guard_Reading and resulting Movement_Session state transition.
9. WHEN a Guard_Failure occurs, THE Bounded_Movement_System SHALL terminate the complete Ordered_Bounded_Sequence and permit no later Bounded_Step or Propulsive_Movement_Effect for the sequence.
10. IF a later Guard_Reading becomes valid or safe after a Guard_Failure, THEN THE Bounded_Movement_System SHALL retain the Ordered_Bounded_Sequence in the terminal state.
11. THE Bounded_Movement_System SHALL durably persist only a Guard_Reading that causes movement refusal or Movement_Safety_Stop.
12. IF a required Guard_Reading is late, stale, unavailable, mismatched, or invalid, THEN THE Driver SHALL read it once more before it refuses or stops movement, and SHALL act on the second reading. A Guard_Reading classified as unsafe SHALL NOT be read again. (new 2026-11-24)
13. WHERE the Device_Model_Registry_Entry defines a turn-in-place guard, a Turn_Step SHALL use it; otherwise a Turn_Step SHALL use the forward guard. (new 2026-11-24)

### Requirement 5: End Terminal Sequences Through the Shared Movement Session and Show Owner Status

**User Story:** As an owner, I want every terminal movement transferred to return processing through the shared Movement Session and its limits and state shown clearly, so that I can understand the Body's movement and return status.

#### Acceptance Criteria

1. WHEN an Ordered_Bounded_Sequence first becomes a Terminal_Sequence, THE Bounded_Movement_System SHALL call `ReturnSupervisor.movement_ended` exactly once for the existing Movement_Session.
2. WHEN a completed final Bounded_Step causes a Terminal_Sequence, THE Bounded_Movement_System SHALL complete the durable final Step_Completion save before calling `ReturnSupervisor.movement_ended`.
3. WHEN a Guard_Failure, failed Stop_Effect, hard-time-limit interruption, execution failure, or another terminal condition causes a Terminal_Sequence, THE Bounded_Movement_System SHALL complete every required causal Guard_Reading and causal Movement_Session state save before calling `ReturnSupervisor.movement_ended`.
4. WHEN `ReturnSupervisor.movement_ended` processes a Terminal_Sequence, THE ReturnSupervisor SHALL durably save the final Movement_Session transition before return processing requests a Propulsive_Movement_Effect.
5. WHEN return processing retries or resumes after an interruption or process restart, THE ReturnSupervisor SHALL determine return work using only the durable Movement_Session state.
6. WHEN the Owner views bounded movement for a Body, THE Owner_View SHALL show each registry Safe_Minimum, Model_Default, Model_Ceiling, Declared_Unit, active owner-selected or default value, and Durable_Owner_Enablement state.
7. WHEN the Owner views bounded movement for a Body, THE Owner_View SHALL show the current movement, step, Stop_Effect, terminal, and return state, with the time the Body's board last updated that movement when the board reports it.
8. WHILE the Safe_Return_Home_System reports an active missed-return alert for a Body, THE Owner_View SHALL show the sibling alert with the affected Body, alert reason, return deadline, and Home status.

## Initial Acceptance Proof

This section is non-normative. The first Device_Model_Registry_Entry and Driver cover Moulder's Roomba 960 using the exact-device evidence in `docs/devices/roomba-960-usb-open-interface.md`.

The initial registry values are:

| Movement setting | Safe_Minimum | Model_Default | Model_Ceiling |
|---|---:|---:|---:|
| Forward step distance | 50 mm | 1,500 mm | 3,000 mm |
| Reverse step distance | 50 mm | 200 mm | 300 mm |
| Turn heading change | 5 degrees | 180 degrees | 180 degrees |
| Speed | 50 mm/s | 150 mm/s | 150 mm/s |
| Steps per sequence | 1 step | 5 steps | 6 steps |
| Aggregate_Distance | 50 mm | 4,000 mm | 6,000 mm |
| Planned_Movement_Time | 1 second | 45 seconds | 60 seconds |

(changed 2026-11-25: forward step 500/1,000 mm, Aggregate_Distance 2,000/2,000 mm and Planned_Movement_Time 30/30 seconds were raised to the values above. The guards stop the Body at any distance, so these limits only set how far it drives between pictures; reverse distance and speed stay, because backing up is half-blind and a faster Body hits harder. The owner sees Steps per sequence, Aggregate_Distance and Planned_Movement_Time as Steps per move, Distance per move and Time per move. The board's per-step travel sanity limit rose from 2,000 to 4,000 mm. A new supervised Movement Validation is needed.)

The initial Directional_Guard_Rules set guard freshness to 100 milliseconds and the moving monitoring interval to 50 milliseconds. The Owner may select each Movement_Setting from Safe_Minimum through Model_Ceiling, inclusive.

The shared first registry entry also defines these fixed, non-owner-adjustable values, represented by equal Safe_Minimum, Model_Default, and Model_Ceiling values:

| Fixed registry value | Safe_Minimum | Model_Default | Model_Ceiling |
|---|---:|---:|---:|
| Battery-reading response time | 500 ms | 500 ms | 500 ms |
| Battery polling interval while away from Home | 10 s | 10 s | 10 s |
| Guard-reading response time | 50 ms | 50 ms | 50 ms |
| Self-return retry count | 3 retries | 3 retries | 3 retries |
| Self-return retry interval | 30 s | 30 s | 30 s |
| Local-alert repetition cap | 3 repetitions | 3 repetitions | 3 repetitions |
| Gap between local-alert repetitions | 20 s | 20 s | 20 s |

After a Missed_Return_Alert is created, the shared first registry entry fixes cloud alert delivery retries at 10 seconds, 30 seconds, 60 seconds, and then every 300 seconds without an attempt cap until acknowledgment. This cloud alert retry schedule applies only after a Missed_Return_Alert and is not a physical movement wait.

The shared first registry entry declares a Sleep_Unavailability_Time of 300 seconds. Each physical wait of 500 milliseconds, 10 seconds, 50 milliseconds, 30 seconds, and 20 seconds is less than 300 seconds. Three self-return retries at 30-second intervals use 90 seconds, which is less than the 300-second return deadline. The idle bound is 180 + 5 + 5 = 190 seconds, which is less than 300 seconds (changed 2026-11-24: the Idle_Timeout ceiling was 120 seconds; Safe Return Home's Initial Acceptance Proof gives the new return ranges). Together with the adjustable movement ranges, return ranges, methods, guards, timing rules, and retry schedules, these values fully specify the shared first Roomba registry entry.

The initial Driver uses the verified USB Open Interface connection for movement, verified wheel encoders for measurement, and verified front and rear sensors for directional guards. Since 2026-11-24 its turns use a turn-in-place guard (bumper, wheel drop and cliff, without the light bumper, since a round Body turning in place sweeps no new floor), and its Driver revision changed, so Movement_Validation must run again. The example can show Moulder completing one bounded ordered sequence before the Safe_Return_Home_System begins return processing in the same Movement_Session. The example establishes one concrete registry entry and Driver without making the device model, vendor mechanisms, packets, paths, or model-specific numbers normative platform requirements.
