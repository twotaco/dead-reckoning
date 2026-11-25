# Requirements Document

## Introduction

Safe Return Home ensures that every movement initiated through Animates ends with the moving Body attempting to return to Home under one locally enforced policy. The policy admits movement only when the Device Model has a valid registry entry, a matching Driver, and a compatible return capability. The registry entry supplies fixed model-safe ranges and return rules; the Driver supplies model-specific movement, route, guard, return, and Home-detection mechanisms.

The Safe Return Home System owns exactly one Movement Session for each admitted movement and shares that session with sibling capabilities. The Local Device Agent keeps routine battery and guard readings in memory. Durable persistence is limited to Movement Session state transitions, Step Completion with measured linear distance and turn when later movement depends on the completed step, the Departure Point zero origin when a route is needed, Absolute Return Deadline, Missed Return Alert, and a battery or guard reading that caused a refusal or stop. A guard failure causes a Stop Effect before any durable write.

Replaces nothing.

### Replaced requirements

Requirements here that a later story has taken over. The story named in a row is the only place that requirement is now edited.

| Requirement | Replaced by | Date |
|---|---|---|
| 2.3 | [Mates choose to move](../mates-choose-to-move/requirements.md), Requirement 9.1 | 2026-11-17 |
| 3.1 | [Mates choose to move](../mates-choose-to-move/requirements.md), Requirements 9.2 to 9.5 | 2026-11-17 |

This story builds on the existing command-ledger, Safe Stop, hard-time-limit, authorization, and single-execution requirements. Those requirements remain unchanged. Delivery beyond the Animates Service is outside this story.

## Glossary

- **Safe_Return_Home_System**: The reusable Animates platform behavior that admits agent-initiated movement, enforces local return policy, supervises return, confirms Home contact, raises missed-return alerts, and reports owner-facing status.
- **Animates_Service**: The cloud service that stores World records, accepts Missed_Return_Alerts, and presents the World_Page.
- **Device_Model**: A reusable description of one hardware type.
- **Device_Model_Registry_Entry**: The shared, secret-free definition of one Device_Model's movement limits, return methods, Home evidence, guards, alert signal, and Registry_Value_Definitions.
- **Driver**: The model-specific adapter that reads sensors and performs movement, Stop_Effects, route operations, return commands, Home detection, sound, and lights according to the Device_Model_Registry_Entry.
- **Body**: An installed device wrapped by a Mate in one World.
- **Owner**: A person authorized by existing Animates behavior to configure and view a Body.
- **Local_Device_Agent**: Software running on a Body's local Controller that enforces the Safe_Return_Home_System policy and communicates with the Animates_Service.
- **Durable_Persistence**: Storage that retains a saved record across Local_Device_Agent and Controller restarts.
- **Registry_Value_Definition**: A registry definition for one numeric movement or return policy value containing a unit, Safe_Minimum, Model_Default, and Model_Ceiling.
- **Safe_Minimum**: The inclusive lowest value permitted by a Registry_Value_Definition.
- **Model_Default**: The value selected when the Owner has not selected another value.
- **Model_Ceiling**: The inclusive highest value permitted by a Registry_Value_Definition.
- **Idle_Timeout**: The value in Model_Settings that limits how long an admitted Body may remain idle away from Home before return processing is due.
- **Sleep_Unavailability_Time**: The model-declared elapsed idle time after which a Body may become unable to start return movement.
- **Maximum_Idle_Detection_Delay**: The model-declared maximum elapsed time between expiration of Idle_Timeout and local detection of that expiration.
- **Maximum_Return_Start_Delay**: The model-declared maximum elapsed time between local detection of expired Idle_Timeout and the first requested return Propulsive_Movement_Effect.
- **Model_Settings**: The active Owner-selected or default values for one Body.
- **Compatible_Return_Capability**: A return capability whose declared methods, bounds, guard requirements, and Home_Contact evidence satisfy the matching Device_Model_Registry_Entry.
- **Movement_Return_Validation**: Validation that a Device_Model_Registry_Entry, matching Driver, and Compatible_Return_Capability work together under the registry entry's fixed rules and ceilings.
- **Relevant_Change**: A change to the Device_Model, Driver, or Device_Model_Registry_Entry that affects movement or return behavior.
- **Agent_Initiated_Movement**: Physical movement requested through Animates rather than through a device's local physical controls.
- **Movement_Effect**: A Driver effect that starts, continues, changes, or ends physical movement.
- **Propulsive_Movement_Effect**: A Movement_Effect that starts, continues, or changes physical movement.
- **Stop_Effect**: A Movement_Effect that ends current physical movement and produces no subsequent propulsion.
- **Safe_Stop**: The existing idempotent behavior that requests a Stop_Effect for movement that may still be active.
- **Movement_Session**: The sole durable state record owned by the Safe_Return_Home_System for one admitted Agent_Initiated_Movement, from admission through confirmed return or a Missed_Return_Alert.
- **Step_Completion**: A durable ordered fact in a Movement_Session that records the measured linear distance and measured turn of a completed bounded movement step in registry-defined units when later movement depends on the completed step. A step a guard stopped part-way is also measured after the stop and saved as one (Bounded Movement from Mates Requirement 3.15). (changed 2026-11-24)
- **Departure_Point**: The stable model-independent zero origin established and durably saved at admission for a Route_Based_Movement Movement_Session, independent of any device counter, raw encoder count, or other model-specific value that can wrap or reset across sleep or reboot.
- **Self_Returning_Movement**: Agent_Initiated_Movement for which the Device_Model supplies its own return command and Home_Contact evidence without a route record.
- **Route_Based_Movement**: Agent_Initiated_Movement for which the Driver uses the Device_Model's route mechanism to return toward Home.
- **Battery_Reading**: A Driver response or recorded response absence evaluated under registry-defined battery validity and timing rules.
- **Guard_Reading**: A Driver response or recorded response absence evaluated under registry-defined directional-guard validity, timing, and safety rules.
- **Blocked_Return_Path**: A registry-rule determination that no permitted return Propulsive_Movement_Effect can proceed because a required guard identifies an unsafe path.
- **Return_In_Progress**: The Movement_Session state in which only return movement and Stop_Effects are permitted.
- **Home**: The model-defined location where the Body can enter the Device_Model's intended resting or powered state.
- **Home_Contact**: Driver-obtained evidence that satisfies the Device_Model_Registry_Entry rules for physical contact with or arrival at Home.
- **Absolute_Return_Deadline**: The immutable timestamp calculated from the first transition to Return_In_Progress and the active return-deadline setting.
- **Missed_Return_Alert**: One durable alert for a Movement_Session that records the alert reason, Absolute_Return_Deadline, return and Home status, local-signal status, and cloud-delivery status. It is active from its creation until it is resolved under Requirement 4.13.
- **Local_Alert_Signal**: The distinctive model-declared sound and light pattern played by a Body when a Missed_Return_Alert is created.
- **World_Page**: The owner-facing page for one World.

## Requirements

### Requirement 1: Establish Registry Policy and Capability Readiness

**User Story:** As an owner, I want movement and return governed by fixed model-safe registry values and compatible device support, so that the Body operates within explicit limits without unnecessary revision coupling.

#### Acceptance Criteria

1. THE Device_Model_Registry_Entry SHALL define the movement methods, return methods, Home_Contact evidence, directional guards, battery rules, timing rules, Local_Alert_Signal, local-signal repetition cap, Sleep_Unavailability_Time, Maximum_Idle_Detection_Delay, Maximum_Return_Start_Delay, and every Registry_Value_Definition required by the Safe_Return_Home_System.
2. THE Registry_Value_Definition SHALL specify one unit and fixed finite values, independent of per-device calibration results, satisfying Safe_Minimum less than or equal to Model_Default and Model_Default less than or equal to Model_Ceiling.
3. WHEN the Owner selects a value within the inclusive range from Safe_Minimum through Model_Ceiling that satisfies every registry-defined relation, THE Safe_Return_Home_System SHALL apply the selected value to Model_Settings.
4. WHEN the Owner has no active selection for a Registry_Value_Definition, THE Safe_Return_Home_System SHALL apply the Model_Default to Model_Settings.
5. IF the Owner selects a value below Safe_Minimum, above Model_Ceiling, nonfinite, expressed in a different unit, or violating a registry-defined relation, THEN THE Safe_Return_Home_System SHALL retain the last accepted value and report the permitted range, Model_Default, active value, and violated relation.
6. THE Device_Model_Registry_Entry SHALL set the Idle_Timeout Model_Ceiling so the sum of the Idle_Timeout Model_Ceiling, Maximum_Idle_Detection_Delay, and Maximum_Return_Start_Delay, expressed in one registry-defined time unit, is strictly less than Sleep_Unavailability_Time.
7. THE Device_Model_Registry_Entry SHALL set the Model_Ceiling for every declared idle wait while a Body is away from Home, including the interval between Self_Returning_Movement retries, strictly below Sleep_Unavailability_Time.
8. WHEN Agent_Initiated_Movement is evaluated for admission, THE Safe_Return_Home_System SHALL require a valid Device_Model_Registry_Entry, a Driver matching the Device_Model, a Compatible_Return_Capability, and passed Movement_Return_Validation.
9. WHEN a Relevant_Change becomes active, THE Safe_Return_Home_System SHALL withhold new Agent_Initiated_Movement until Movement_Return_Validation passes for the changed Device_Model, Driver, and Device_Model_Registry_Entry combination.
10. WHEN a change does not affect movement or return behavior, THE Safe_Return_Home_System SHALL retain the existing Movement_Return_Validation result.
11. WHILE cloud connectivity is unavailable, THE Local_Device_Agent SHALL enforce the active registry policy and Model_Settings locally.
12. IF local policy state required for safe movement or return is missing or invalid, THEN THE Local_Device_Agent SHALL permit only Safe_Stop until valid local policy state is restored.

### Requirement 2: Admit Movement and Persist Only Safety-Critical State

**User Story:** As an owner, I want movement admitted with current battery evidence and only safety-critical records written durably, so that the Body remains safe without excessive read-by-read persistence.

#### Acceptance Criteria

1. WHEN the Safe_Return_Home_System evaluates Agent_Initiated_Movement for admission, THE Local_Device_Agent SHALL obtain a Battery_Reading within the registry-defined response time, measured from the request for the reading after the Driver has woken the device's link; time spent waking the link is not part of the response time.
2. IF the admission Battery_Reading is unavailable, invalid, or below the active battery-floor setting, THEN THE Local_Device_Agent SHALL refuse Agent_Initiated_Movement and durably save the Battery_Reading that caused the refusal before reporting the refusal. A reading that is late, unavailable or invalid SHALL first be read once more under criterion 10, and only the second reading decides. (changed 2026-11-24)
3. WHEN Agent_Initiated_Movement passes admission, THE Safe_Return_Home_System SHALL durably create and own exactly one Movement_Session for that movement before requesting the first Propulsive_Movement_Effect and designate that Movement_Session as the sole session referenced by every sibling capability.
4. WHEN Route_Based_Movement passes admission, THE Local_Device_Agent SHALL establish and durably save the Departure_Point as zero before requesting the first Propulsive_Movement_Effect, using no device counter, raw encoder count, or other model-specific value that can wrap or reset across sleep or reboot.
5. WHEN Self_Returning_Movement begins, THE Safe_Return_Home_System SHALL require neither a route record nor a Departure_Point.
6. WHILE a Movement_Session is active, THE Local_Device_Agent SHALL keep routine Battery_Readings and Guard_Readings in memory for the current operation.
7. WHEN a routine Battery_Reading or Guard_Reading causes neither a refusal nor a Stop_Effect, THE Local_Device_Agent SHALL process the reading without durable persistence.
8. WHEN later movement, including a Route_Based_Movement return, depends on a completed bounded movement step, THE Local_Device_Agent SHALL durably save in the Movement_Session one ordered Step_Completion containing the measured linear distance and measured turn for the completed step in registry-defined units before requesting the later Propulsive_Movement_Effect.
9. WHEN a Movement_Session changes state, THE Local_Device_Agent SHALL durably save the state transition before requesting a subsequent Propulsive_Movement_Effect.
10. IF a Battery_Reading is late, unavailable or invalid, THEN THE Local_Device_Agent SHALL read the battery once more before the reading causes a refusal or a Stop_Effect, and SHALL act on the second reading. A reading below the active battery-floor setting SHALL NOT be read again. (new 2026-11-24)

### Requirement 3: Transition Every Movement to Locally Supervised Return

**User Story:** As an owner, I want every agent-initiated movement to enter bounded return processing and recover after interruption, so that the Body attempts to reach Home without depending on the cloud.

#### Acceptance Criteria

1. WHEN Agent_Initiated_Movement completes, fails, or reaches the existing hard time limit, THE Local_Device_Agent SHALL durably transition the Movement_Session to Return_In_Progress.
2. WHEN the active Idle_Timeout expires while a Movement_Session is away from Home, THE Local_Device_Agent SHALL detect the expiration and durably transition the Movement_Session to Return_In_Progress within Maximum_Idle_Detection_Delay and request the first return Propulsive_Movement_Effect within Maximum_Return_Start_Delay after detection.
3. WHEN a Movement_Session first transitions to Return_In_Progress, THE Local_Device_Agent SHALL calculate and durably save one Absolute_Return_Deadline before requesting a return Propulsive_Movement_Effect.
4. WHILE a Movement_Session is Return_In_Progress, THE Local_Device_Agent SHALL reject non-return Propulsive_Movement_Effects.
5. WHEN Route_Based_Movement first enters Return_In_Progress or resumes Return_In_Progress after interruption or restart, THE Driver SHALL derive the next return operation from the Departure_Point zero origin and only the ordered durable Step_Completions containing measured linear distance and measured turn, and use the Device_Model's model-specific route mechanism within the active registry bounds and guard rules. That mechanism MAY be the Device_Model's own return command, sent from wherever the Body is; the Driver SHALL still check that the durable route facts can be read, and SHALL plan no return when they cannot. Criterion 6's retry count, retry timing and return bounds then apply to that command. (changed 2026-11-24)
6. WHILE Self_Returning_Movement is Return_In_Progress without confirmed Home_Contact, THE Driver SHALL issue and retry the Device_Model's own return command within the registry-defined retry count, retry timing, and return bounds independently of Departure_Point or route-record state.
7. WHEN the Local_Device_Agent resumes an incomplete Movement_Session after interruption or restart, THE Local_Device_Agent SHALL invoke Safe_Stop as the next Movement_Effect and before any durable write, then continue Return_In_Progress with the saved Absolute_Return_Deadline.
8. WHILE a Movement_Session remains away from Home, THE Local_Device_Agent SHALL poll the battery within registry-defined intervals and retain routine Battery_Readings in memory.
9. IF a Battery_Reading during non-return movement is unavailable, invalid, or below the active battery-floor setting after the one re-read of Requirement 2.10, THEN THE Local_Device_Agent SHALL durably transition the Movement_Session to Return_In_Progress before permitting another Propulsive_Movement_Effect. (changed 2026-11-24)
10. WHEN a Propulsive_Movement_Effect is pending, THE Driver SHALL obtain and evaluate every Guard_Reading required for the pending direction under the registry-defined timing and classification rules.
11. IF a required Guard_Reading is unavailable, invalid, late, or classified as unsafe, THEN THE Driver SHALL issue a Stop_Effect as the next Movement_Effect before any durable write. During bounded movement, a reading that is not unsafe is first read once more, as Bounded Movement from Mates Requirement 4.12 states. (changed 2026-11-24)
12. WHEN the Driver has issued a Stop_Effect because of a Guard_Reading, THE Local_Device_Agent SHALL durably save the causal Guard_Reading and the resulting Movement_Session state. During non-return movement, a Stop_Effect that succeeded leaves the Movement_Session moving with no further propulsion permitted for that sequence (criterion 15); a Stop_Effect that failed transitions it to Return_In_Progress. (changed 2026-11-24)
13. IF a Guard_Reading establishes a Blocked_Return_Path, THEN THE Safe_Return_Home_System SHALL permit no further route return Propulsive_Movement_Effect. WHERE the Device_Model_Registry_Entry declares a Self_Returning_Movement method, it SHALL hand the rest of the return to that method after the Stop_Effect, under the same Absolute_Return_Deadline; otherwise it SHALL create the one Missed_Return_Alert for the Movement_Session immediately after issuing the Stop_Effect. (changed 2026-11-24: a chair or a person in the way no longer ends the return at once. Changed 2026-11-25: on a route return, a bump alone is backed off and the route tried again up to three times before the hand-over, and the light bumper does not stop a return drive along a route already driven.)
14. IF a Battery_Reading causes a Stop_Effect, THEN THE Local_Device_Agent SHALL issue the Stop_Effect before durably saving the causal Battery_Reading and resulting Movement_Session state transition.
15. WHEN a Guard_Reading stops non-return movement and the Stop_Effect succeeds, THE Local_Device_Agent SHALL permit no further Propulsive_Movement_Effect for that sequence and SHALL leave the choice between waiting and returning to `ReturnSupervisor.movement_ended`, as Mates Choose to Move Requirement 9.7 states. A Guard_Reading that stops return movement remains a Blocked_Return_Path under criterion 13. (new 2026-11-24)

### Requirement 4: Confirm Home or Raise and Deliver One Missed-Return Alert

**User Story:** As an owner, I want return completion based on model-valid Home evidence and missed returns announced locally and delivered durably, so that return status remains factual and visible after disconnection or restart.

#### Acceptance Criteria

1. WHEN the Driver reports possible Home_Contact, THE Safe_Return_Home_System SHALL validate that the evidence was produced for the active Movement_Session and satisfies the Device_Model_Registry_Entry rules.
2. WHEN valid Home_Contact is confirmed for the active Movement_Session, THE Local_Device_Agent SHALL durably transition the Movement_Session to returned.
3. IF a return command or route operation ends without valid Home_Contact, THEN THE Safe_Return_Home_System SHALL retain Return_In_Progress until Home_Contact is confirmed, a Blocked_Return_Path is established, or Absolute_Return_Deadline is reached.
4. IF Home_Contact remains unconfirmed when Absolute_Return_Deadline is reached or a Blocked_Return_Path is established, THEN THE Safe_Return_Home_System SHALL map every creation attempt for the Movement_Session to one durable Missed_Return_Alert.
5. WHEN the Safe_Return_Home_System creates a Missed_Return_Alert, THE Local_Device_Agent SHALL durably save the Missed_Return_Alert and the associated Movement_Session state transition before attempting cloud delivery.
6. WHEN a Missed_Return_Alert is created, THE Driver SHALL cause the Body to play the Local_Alert_Signal using sound and lights declared as available by the Device_Model_Registry_Entry.
7. WHILE the Local_Alert_Signal is active, THE Driver SHALL limit cumulative signal repetitions across the initial execution and all Local_Device_Agent restarts to the registry-defined repetition cap.
8. IF the Device_Model_Registry_Entry declares only sound or only lights as available, THEN THE Driver SHALL play the Local_Alert_Signal through the declared available output.
9. WHEN cloud delivery of a Missed_Return_Alert fails or connectivity is unavailable, THE Local_Device_Agent SHALL retain the same durable Missed_Return_Alert and retry delivery within the registry-defined retry timing.
10. WHEN the Animates_Service acknowledges a Missed_Return_Alert, THE Local_Device_Agent SHALL durably update the cloud-delivery status within the Missed_Return_Alert before ending delivery retries.
11. WHEN the Local_Device_Agent restarts with an undelivered Missed_Return_Alert, THE Local_Device_Agent SHALL resume delivery of the same Missed_Return_Alert.
12. WHEN the Animates_Service receives repeated deliveries of the same Missed_Return_Alert, THE Animates_Service SHALL retain one alert record for the Movement_Session and acknowledge the existing alert.
13. WHEN the Animates_Service has acknowledged a Missed_Return_Alert and the Safe_Return_Home_System then confirms valid Home_Contact for the Body while no Movement_Session is admitted, moving, or Return_In_Progress, THE Local_Device_Agent SHALL resolve the Missed_Return_Alert: durably remove it from the active alerts, keep a record of its resolution with the time and the Home_Contact that resolved it, and stop reporting it as active.

### Requirement 5: Show Return Policy and Status to the Owner

**User Story:** As an owner, I want the World page to show return settings, current status, and missed-return alerts, so that I can understand the Body's active limits and return state.

#### Acceptance Criteria

1. WHEN the Owner views a Body on the World_Page, THE Animates_Service SHALL show each owner-adjustable registry range, Model_Default, and active value last reported by the Local_Device_Agent with the registry-defined unit and report time.
2. WHEN the Owner views a Body on the World_Page, THE Animates_Service SHALL show the current movement, return, and Home status.
3. WHILE a Missed_Return_Alert is active, THE Animates_Service SHALL show the Missed_Return_Alert before the affected Body's movement controls with programmatically determinable alert semantics, text labels that do not depend on color, the affected Body, alert reason, Absolute_Return_Deadline, Home status, and cloud-delivery status.

## Initial Acceptance Proof

This section is non-normative. The first Device_Model registry entry and Driver cover Moulder's Roomba 960 and use the exact-device evidence in `docs/devices/roomba-960-usb-open-interface.md`.

The initial registry entry sets the battery floor Safe_Minimum to 20%, Model_Default to 30%, and Model_Ceiling to 80%; the Idle_Timeout Safe_Minimum to 10 seconds, Model_Default to 120 seconds, and Model_Ceiling to 180 seconds; and the return-deadline Safe_Minimum to 120 seconds (it must exceed the self-return retry count times its interval, 3 × 30 = 90 seconds), Model_Default to 300 seconds, and Model_Ceiling to 300 seconds. (changed 2026-11-24: the Idle_Timeout was 60 and 120 seconds, because a Mate's next move after each look often takes 20 to 90 seconds. The return deadline stays at 300 seconds: the model's own return command docked in under a minute in every supervised test, and a longer deadline would leave a Body idle away from Home past Sleep_Unavailability_Time.) The initial registry entry sets Maximum_Idle_Detection_Delay to 5 seconds, Maximum_Return_Start_Delay to 5 seconds, guard freshness to 100 milliseconds, and the moving guard monitoring interval to 50 milliseconds.

The initial registry entry also defines these fixed, non-owner-adjustable values, represented by equal Safe_Minimum, Model_Default, and Model_Ceiling values:

| Fixed registry value | Safe_Minimum | Model_Default | Model_Ceiling |
|---|---:|---:|---:|
| Battery-reading response time | 500 ms | 500 ms | 500 ms |
| Battery polling interval while away from Home | 10 s | 10 s | 10 s |
| Guard-reading response time | 50 ms | 50 ms | 50 ms |
| Self-return retry count | 3 retries | 3 retries | 3 retries |
| Self-return retry interval | 30 s | 30 s | 30 s |
| Local-alert repetition cap | 3 repetitions | 3 repetitions | 3 repetitions |
| Gap between local-alert repetitions | 20 s | 20 s | 20 s |

After a Missed_Return_Alert is created, the initial registry entry fixes cloud alert delivery retries at 10 seconds, 30 seconds, 60 seconds, and then every 300 seconds until acknowledgement, with no attempt cap. This cloud delivery schedule is not a physical away-from-Home movement wait.

The initial model declares a Sleep_Unavailability_Time of 300 seconds, deliberately below the measured 6–8 minute sleep range. The battery-reading response time of 500 milliseconds, battery polling interval of 10 seconds, guard-reading response time of 50 milliseconds, self-return retry interval of 30 seconds, and local-alert repetition gap of 20 seconds are each below the 300-second Sleep_Unavailability_Time. Three self-return retries at a 30-second interval fit within the 300-second Return_Deadline because 3 × 30 = 90 seconds, which is less than 300 seconds. The Requirement 1.6 bound is 180 + 5 + 5 = 190 seconds, which is less than 300 seconds (changed 2026-11-24: was 120 + 5 + 5 = 130).

These adjustable ranges, fixed values, methods, guards, timing rules, and retry schedules fully specify the first Device_Model_Registry_Entry. The registry entry also records the model's sleep behavior, movement and return bounds, directional guards (including a turn-in-place guard), fixed model-defined defaults and ceilings, and owner-selectable ranges. Supervised exact-device validation confirms the Device_Model_Registry_Entry, matching Driver, and Compatible_Return_Capability combination after each Relevant_Change.

The initial Driver uses the verified docking methods to return to Home and confirm dock contact. The Driver uses the verified wheel encoders to measure steps, the verified infrared receivers to determine dock visibility, the verified front bumper, light-bumper, and front-cliff sensors as forward guards, the bumper, wheel-drop and front-cliff sensors without the light bumper as the turn guard, and the verified rear floor sensors as reverse guards. (changed 2026-11-24)

Changed 2026-11-24: the initial Driver no longer drives the measured route back. From anywhere, it hands the return to the model's own Seek Dock command, and the fixed self-return retries (3 × 30 seconds) resend it. In supervised tests on 24 November 2026, the measured route was stopped by the light bumper seeing the dock, a wall or a cable, and a turn stopped part-way was missing from the route, so the Body ended beside the dock. Seek Dock docked every time: from Safe mode 20 cm from the dock facing away (49 seconds), about 1.2 m out with the dock out of sight (23 seconds), and resent while docking (35 seconds). The return method stays the route-based direct-drive method in the registry, and Departure_Point and Step_Completions are still saved and checked. A turn in place has its own guard: bumper, wheel drop and cliff stop it, and the light bumper does not, because a round Body turning in place sweeps no new floor. Changing the registry entry changes the validation key, so supervised Movement_Return_Validation must be run again after this change is deployed. This proof establishes one concrete implementation of the platform split without making those mechanisms requirements for another Device_Model registry entry or Driver.
