# Design Document: Bounded Movement from Mates

## Overview

Bounded Movement from Mates lets a Mate propose one ordered, bounded sequence of straight-drive and turn steps for the Mate's own Body. The reusable platform keeps policy in the Device Model Registry Entry, model-specific mechanisms in the Driver, approval and immutable command contents in the existing foundation action path, and local enforcement in the Python Local Device Agent.

Safe Return Home owns movement admission, battery policy, the sole Movement Session, Departure Point, return movement, Home contact, restart recovery, and missed-return alerts. Bounded Movement imports the complete `ReturnSupervisor` interface from Safe Return Home and calls it directly because both modules run in one process. The Safe Return Home design is the only authoritative definition of that interface.

The shared-session lifecycle is:

1. TypeScript validates the Mate's proposed sequence, creates the Normalized Movement Plan, stores the immutable approved command contents and Command Digest in the existing Action Record, and carries both through approval and dispatch.
2. Python verifies the dispatched approved-command bytes against the digest, parses the command, and independently validates every step, sequence total, unit, direction, relation, readiness prerequisite, and Movement Validation result against the active registry policy and owner-selected or default limits.
3. Python calls `ReturnSupervisor.admit`. Safe Return Home durably creates and owns exactly one Movement Session and, for route-based movement, its session-relative zero Departure Point.
4. Bounded Movement references that returned Movement Session for every state transition, Step Completion, guard stop, and terminal call.
5. Every completed step, including the final step, is stopped, measured, and durably appended through `append_step_completion` before dependent progress.
6. When the sequence first becomes terminal, Bounded Movement calls `movement_ended` exactly once. The final shared Movement Session transition saved by that operation transfers control to return processing in the same process.

Guard failures preserve stop-first ordering. A failure during propulsion makes Stop Effect the next Movement Effect, with no intervening durable write or propulsion. Ordinary guard readings stay in memory. Only a reading that causes refusal or a Movement Safety Stop is durable.

### Goals

- Define bounded movement once for heterogeneous Device Models.
- Let the registry own every limit, unit, direction, relation, guard rule, timing rule, and compatible-return requirement.
- Let owners choose values within inclusive model ranges without deriving model policy from per-device calibration.
- Preserve approved command contents through the existing proposal, approval, authorization, Action Record, claim, and dispatch path.
- Independently enforce active registry and owner limits in the Local Device Agent before movement.
- Execute steps in order from measured travel, not elapsed time.
- Append every stopped Step Completion, including the final one, to Safe Return Home's sole Movement Session.
- Stop before persistence on an active guard failure.
- End every terminal sequence through `ReturnSupervisor.movement_ended` and report factual results.
- Show owner settings and the current movement, stop, terminal, return, and sibling alert state on the existing Body card.

### Non-goals

This story does not add free driving, path planning, obstacle avoidance, mapping, camera navigation, return-route reconstruction, docking policy, Home confirmation, missed-return alert creation, a second action ledger, a second Movement Session, a second local store, a generalized plugin system, or a new workflow engine. It does not let a Mate move another Mate's Body. It does not treat a sent command, target crossing, successful Stop Effect, completed sequence, return transition, or device acknowledgment as proof of physical success.

### Runtime constraints

Cloud code remains TypeScript. Local device-agent code remains Python 3.7-compatible and standard-library-only in production. Generated tests use fakes and never send commands to physical hardware. PostgreSQL remains authoritative for owner configuration and the existing Action Record. Safe Return Home's atomic local store remains authoritative for Movement Session and return-recovery state.

## Architecture

### Ownership boundaries

| Concern | Owner |
|---|---|
| Device Model ranges, defaults, ceilings, units, directions, relations, guards, timing, and compatible-return requirements | Device Model Registry Entry |
| Model-specific movement, measurement, guard acquisition, and stopping mechanisms | Driver |
| Proposal, own-Body authorization, Ask/Auto approval, Action Bounds, claim-once execution, immutable Action Record, hard time limit, result delivery, and outcome classification | Existing foundation action path |
| Sequence validation, normalization, totals, approved command construction, ordered execution supervision, and factual Sequence Execution Result | Bounded Movement System |
| Admission, battery policy, the sole Movement Session, session-relative zero Departure Point, durable session storage, serialized effect authorization, return transition, return reconstruction, Home contact, recovery, and missed-return alerts | Safe Return Home System |

Bounded Movement may write shared movement facts only by calling the imported `ReturnSupervisor`. It cannot create, replace, fork, or directly persist a Movement Session. Safe Return Home also performs the registry validation that requires every declared away-from-Home idle-wait ceiling to remain strictly below Sleep Unavailability Time. Bounded Movement depends on that result and does not duplicate or vary the rule.

### Context

```mermaid
flowchart LR
    Mate[Mate turn]
    Foundation[Existing foundation action path]
    Validator[TypeScript sequence validator]
    Action[(PostgreSQL Action Record\napproved command + digest)]
    Agent[Python Local Device Agent]
    Executor[Bounded sequence executor]
    Return[Safe Return Home\nReturnSupervisor]
    Session[(Safe Return Home atomic store\nsole Movement Session)]
    Driver[Model-specific Driver]
    Body[Body]
    World[World Body card]

    Mate --> Foundation
    Foundation --> Validator
    Validator --> Action
    Action --> Agent
    Agent --> Executor
    Executor -->|admit / authorize / append / end| Return
    Return <--> Session
    Return --> Driver
    Driver <--> Body
    Executor -->|factual result| Foundation
    Foundation --> World
    Return -->|return and alert status| World
```

The only path to a Propulsive Movement Effect is:

```text
existing claim and immutable approved command
  -> digest verification
  -> independent local registry/settings validation
  -> ReturnSupervisor.admit
  -> committed sole Movement Session
  -> ReturnSupervisor.authorize_effect
  -> model-specific Driver
```

### Runtime modules

```text
packages/domain/src/bounded-movement.ts
  registry/settings validation, strict sequence parsing, normalization,
  aggregate calculations, approved command construction

packages/application/src/physical-action-proposal.ts
  capability registration and foundation proposal integration

packages/postgres/src/device-action-repository.ts
  immutable approved command and digest in the existing Action Record

apps/api/src/controllers.ts
  owner configuration and controller status transport

apps/mission-control/src/MakerPages.tsx
  movement settings, readiness, execution, return, and sibling alert UI

packages/device-agent/bounded_movement.py
  digest verification, independent local validation, sequence executor,
  guard supervision, and factual result

packages/device-agent/return_home.py
  sibling-owned authoritative ReturnSupervisor and Movement Session store

packages/device-agent/device_driver.py
  model-neutral Driver protocol and values

packages/device-agent/roomba_960_driver.py
  first model-specific Driver using the shared Open Interface connection
```

`return_home.py`, `device_driver.py`, and the first Driver are supplied by or shared with Safe Return Home. If the sibling interface or required capability is unavailable, bounded movement remains unavailable.

## Components and Interfaces

### Registry Policy and Capability Readiness

#### Device Model Registry Entry

The movement section is reusable and secret-free:

```ts
type RegistryValueDefinition = Readonly<{
  unit: string;
  safeMinimum: number;
  modelDefault: number;
  modelCeiling: number;
}>;

type DirectionalGuardRule = Readonly<{
  direction: string;
  requiredReadMethods: readonly string[];
  responseTimeSetting: string;
  freshnessSetting: string;
  monitoringIntervalSetting: string;
  classificationRule: Readonly<Record<string, unknown>>;
}>;

type BoundedMovementPolicy = Readonly<{
  schemaVersion: 1;
  deviceModelId: string;
  registryRevision: string;
  enabledDirections: Readonly<{
    straight: readonly string[];
    turn: readonly string[];
  }>;
  values: Readonly<Record<string, RegistryValueDefinition>>;
  relations: readonly Readonly<{
    id: string;
    valueNames: readonly string[];
    expression: string;
  }>[];
  normalization: Readonly<{
    aggregateDistanceRule: string;
    plannedTimeRule: string;
  }>;
  driverExecution: Readonly<{
    geometryValues: readonly string[];
  }>;
  directionalGuards: Readonly<Record<string, DirectionalGuardRule>>;
  compatibleReturn: Readonly<{
    movementMethod: string;
    returnKind: "route_based" | "self_returning";
    requiredDriverMethods: readonly string[];
    requiredHomeEvidenceMethod: string;
  }>;
}>;
```

The registry resolves every policy number used by validation or supervision through `values`, including per-step travel, speed, step count, Aggregate Distance, Planned Movement Time, and guard timing. It may also name verified model-specific geometry for Driver execution through `driverExecution.geometryValues`. TypeScript normalization applies declarative registry rules to produce model-neutral linear-distance, turn, speed, and time values; it never uses geometry to produce wheel commands, encoder targets, vendor packets, or another model-specific representation. Every numeric definition is finite and satisfies:

```text
Safe Minimum <= Model Default <= Model Ceiling
```

Each enabled direction has one complete Directional Guard Rule. Straight directions use the rule of their own name. Turn directions use the return policy's `turn` rule when it has one, and otherwise the `forward` rule (changed 2026-11-24: turns always used `forward`; `TURN_GUARD` in `packages/domain/src/bounded-movement.ts`, and the semantic validation key uses the same choice). Relations compare compatible units or name an explicit conversion. Missing references, incomplete direction coverage, nonfinite bounds, invalid ordering, unsupported units, or an incompatible return declaration invalidate the policy.

### Fixed policy and Movement Validation

Safe Minimum, Model Default, and Model Ceiling are fixed Device Model definitions. Movement Validation proves that one Device Model, Driver revision, registry revision, and Compatible Return Capability enforce the declared movement, measurement, guard, stop, and return integration behavior. Validation cannot derive or rewrite registry bounds.

The semantic validation key includes only movement-affecting inputs:

```text
movementValidationKey = hash(
  deviceModelId,
  registry movement-affecting policy,
  Driver movement-affecting manifest,
  Compatible Return Capability manifest
)
```

First configuration requires a passed result. A new result is required after a change to movement, measurement, guard acquisition or classification, stopping, timing enforcement, units, normalization, or return compatibility. UI text, logs, character prompts, unrelated agent code, and metadata retain the matching passed result. A version string alone neither invalidates nor validates the combination.

A validation record identifies the Device Model, immutable Registry Revision, immutable Driver Revision, Compatible Return Capability, semantic key, exact Body, checks, time, result, and limitations.

### Owner settings

`resolveMovementSettings(policy, ownerSelections, lastAccepted)` is pure policy logic followed by one atomic persistence operation.

- A finite value in the declared unit, within the inclusive Safe Minimum through Model Ceiling range, and satisfying every relation is accepted.
- An absent selection resolves to Model Default.
- An invalid type, nonfinite value, wrong unit, out-of-range value, or relation violation retains the last accepted value.
- Rejection reports the inclusive range, Model Default, active value, supplied and required units, and every violated relation.
- A persistence failure leaves the complete prior settings snapshot authoritative.

Durable Owner Enablement follows the same commit boundary. Enabling is not reported complete and does not expose the capability until settings and enablement have been durably stored and acknowledged by the Local Device Agent. Disabling withholds new proposals immediately and is not reported complete until persisted. Neither transition mutates an approved command already executing.

### Capability readiness and exposure

The capability is `local.action.bounded-movement-sequence`. It is ready only when all of these match the same Body and active configuration:

- a valid registry entry for the Body's Device Model;
- a matching Driver;
- a Compatible Return Capability accepted by Safe Return Home;
- passed Movement Validation for the active semantic key;
- complete active Movement Settings;
- durable owner enablement acknowledged by the Local Device Agent; and
- existing embodiment and `request_action` permission.

The capability is exposed only to the Mate embodied by that Body. Any missing, invalid, mismatched, stale, or unpersisted prerequisite withholds it from every Mate. A device without a Mate may show owner configuration and readiness but receives no Mate ability.

## Sequence Validation and Approved Command

### Proposal contract

```ts
type BoundedMovementSequence = Readonly<{
  steps: readonly MovementStep[];
}>;

type StraightDriveStep = Readonly<{
  kind: "straight";
  direction: string;
  distance: Readonly<{ value: number; unit: string }>;
  speed: Readonly<{ value: number; unit: string }>;
}>;

type TurnStep = Readonly<{
  kind: "turn";
  direction: string;
  headingChange: Readonly<{ value: number; unit: string }>;
  speed: Readonly<{ value: number; unit: string }>;
}>;

type MovementStep = StraightDriveStep | TurnStep;
```

The model schema sets `additionalProperties: false` at every level, and application validation independently treats model output as untrusted. A proposal must contain exactly one nonempty sequence no longer than the active step-count value. Every step must be exactly one discriminated variant with a registry-enabled direction and positive finite travel and speed in the declared units. One invalid step rejects the complete sequence before approval.

The server derives the Body from the Mate's active embodiment. A supplied or resolved Body mismatch is rejected before an approval-eligible Action Record exists.

### TypeScript normalization

TypeScript creates a Driver-independent Normalized Movement Plan for validation, owner review, and immutable Action Record contents:

```ts
type NormalizedMovementStep = Readonly<{
  position: number;
  kind: "straight" | "turn";
  direction: string;
  plannedLinearDistance: Readonly<{ value: number; unit: string }>;
  plannedTurn: Readonly<{ value: number; unit: string }>;
  speed: Readonly<{ value: number; unit: string }>;
  aggregateDistanceContribution: Readonly<{ value: number; unit: string }>;
  plannedMovementTime: Readonly<{ value: number; unit: string }>;
}>;
```

Normalization preserves every source step exactly once and in order. Registry rules calculate Aggregate Distance and Planned Movement Time. Checked arithmetic rejects overflow, nonrepresentable values, nonfinite results, or incompatible units. Per-step and speed checks occur before normalization; step count, totals, and cross-setting relations are checked afterward. Inclusive endpoints are valid.

The Normalized Movement Plan contains no Open Interface opcode, serial path, packet number, raw encoder value, or vendor command.

### Immutable Canonical Binding, approved command, and digest

After all TypeScript checks pass and before approval, the system creates one Canonical Binding as the immutable approved command contents. It contains:

- proposal and Action Bounds identifiers;
- Body, Provider, and Mate identifiers;
- capability name;
- Registry and Driver revisions;
- Movement Validation key;
- Compatible Return Capability identity and kind;
- active Movement Settings snapshot;
- proposed Ordered Bounded Sequence;
- TypeScript Normalized Movement Plan;
- Aggregate Distance and Planned Movement Time; and
- command schema version.

TypeScript serializes this approved command once, stores the exact serialized command contents in the existing Action Record, calculates SHA-256 over those stored UTF-8 bytes, and stores the Command Digest. Approval, claim, and dispatch reuse the stored serialized contents and digest. They do not rebuild the command from mutable proposal data.

This is an immutable foundation action-path record, not a second ledger. The narrow Action Record extension is:

```text
action_bounds_id
approved_command_json
approved_command_sha256
```

### Python dispatch verification and independent validation

The Local Device Agent receives the stored serialized approved command and digest. Before admission or propulsion it:

1. hashes the received approved-command bytes and compares the result with the approved digest;
2. strictly parses the command and rejects unknown fields;
3. verifies action, proposal, Body, Provider, Mate, capability, and Action Bounds identity;
4. verifies Registry Revision, Driver Revision, validation key, and Compatible Return Capability;
5. independently validates every sequence step against active registry directions, units, per-step limits, speeds, and relations;
6. independently calculates Aggregate Distance and Planned Movement Time from the sequence under the active registry rules and validates both totals against active owner-selected or default limits;
7. verifies complete current readiness, durable owner enablement, and required Movement Validation; and
8. accumulates every detected failure.

Python hashes the received bytes without reserializing them, then performs its own policy calculations from the verified sequence. Digest verification protects the approved bytes. Independent local calculation protects the physical boundary from a cloud validation error or stale or looser policy. Python derives its execution values from the verified sequence under the active registry rules.

A mutation, digest mismatch, parse failure, revision mismatch, invalid step, excessive locally calculated total, relation failure, readiness failure, or validation failure requests no admission and no Propulsive Movement Effect. A later looser setting does not expand the approved command. A later tighter setting may block dispatch.

## Safe Return Home Integration

### Authoritative imported interface

Bounded Movement imports `ReturnSupervisor` from Safe Return Home. The complete interface and all method semantics are defined only in `.kiro/specs/safe-return-home/design.md`. Bounded Movement defines no interface, wrapper, adapter, extra operation, or alternate signature.

The executor calls the imported operations at these points:

- `admit` after digest and independent local validation, before any propulsion;
- `authorize_effect` for every Propulsive Movement Effect and Stop Effect, using its optional immediate guard for the final pre-effect guard under the supervisor's movement lock;
- `append_step_completion` after a successful Stop Effect for every completed step, including the final step;
- `append_state_transition` for allowed nonterminal shared-session transitions that must commit before later propulsion;
- `record_guard_stop` when a guard failure requires stop-first causal persistence; and
- `movement_ended` exactly once when the sequence first becomes terminal.

Every call uses the Movement Session identifier returned by `admit`. Bounded Movement has no Movement Session constructor and no direct access to the sibling atomic store.

### Departure Point and route facts

For route-based movement, `admit` establishes and durably saves Safe Return Home's session-relative zero Departure Point before returning. It is the only Departure Point. It contains no encoder count, vendor counter, pose, wrap epoch, or model-specific baseline.

The Driver may keep transient encoder baselines while measuring a step. The only durable outward route facts are ordered Step Completions containing measured linear distance and measured turn in registry-defined units. Safe Return Home reconstructs return from only:

```text
session-relative zero Departure Point
+ ordered durable Step Completions
+ active registry policy
```

Bounded Movement does not store sampled poses, raw counters, derived waypoints, or return geometry.

### Driver boundary

The model-specific Driver exposes mechanisms required by the sibling supervisor and bounded executor: manifest reporting, step-measurement initialization, guard acquisition, effect execution, and measured step completion. The Driver receives registry policy as input. It may translate a straight or turn step into model commands, parse sensors, and issue a zero-motion Stop Effect, but it cannot choose limits, directions, guard classifications, approval policy, session state, or return policy.

All propulsion passes through `ReturnSupervisor.authorize_effect`. Its optional immediate guard closes the race between an earlier reading and Driver execution by running under Safe Return Home's movement lock immediately before the effect. Stop Effects require no permissive guard.

## Ordered Measured Execution

### Sequence state machine

```mermaid
stateDiagram-v2
    [*] --> Verifying
    Verifying --> NotStarted: digest or local validation refused
    Verifying --> Admitting: valid
    Admitting --> NotStarted: admission refused
    Admitting --> StepReady: sole session committed
    StepReady --> Guarding
    Guarding --> Refused: guard failed, stop and cause committed
    Guarding --> Moving: guard passed and effect authorized
    Moving --> Stopping: target crossed / guard failure / hard limit / execution failure
    Stopping --> SavingCompletion: planned target and successful stop
    SavingCompletion --> StepReady: completion committed, later step exists
    SavingCompletion --> Ending: final completion committed
    Stopping --> Ending: terminal failure cause committed
    Refused --> Ending
    Ending --> ReturnInProgress: movement_ended commits final transition
```

### Step execution

For each locally validated step in approved order:

1. Select the active step position without propulsion.
2. Ask the Driver to initialize transient model-specific measurement state.
3. Resolve the Directional Guard Rule for the pending direction.
4. Obtain and evaluate every required pre-movement Guard Reading.
5. Ask `authorize_effect` to perform the bounded Propulsive Movement Effect, supplying an optional final immediate guard.
6. While moving, obtain Driver measurements and required guards within registry timing.
7. At the first valid measurement that meets or crosses planned travel, ask `authorize_effect` to perform Stop Effect as the next Movement Effect.
8. After Stop Effect succeeds, obtain or finalize measured linear distance and measured turn.
9. Build one ordered Step Completion with sequence position, completion time, measured linear distance, measured turn, and registry units.
10. Call `append_step_completion` and wait for durable commit.
11. Only after commit, start the next step or, for the final step, classify the sequence terminal and call `movement_ended`.

Changed 2026-11-24:

- **Undocking.** Before step 1 of a new sequence (not a continuation), when the Driver's `on_home_base` says the Body is on its Home Base, the policy has a reverse guard, and the first bound step is not a straight reverse, the executor runs a 200 mm straight reverse and a 180° turn at 100 mm/s through the same steps 1 to 11. Their measurements go in the result's `undock`, and the session's Step Completions for the bound steps number on after them. This is the one exception to running only the bound steps (Requirement 3.2; Mates Choose to Move Requirement 4.9).
- **Partial steps.** When a guard stops a step part-way, the executor measures it after the Stop Effect and appends it to `stepMeasurements` with `partial: true`, and to the session as that step's Step Completion. A failed save leaves the measurement in the result; the sequence is already terminal (Requirement 3.15).

A Step Completion is never based on elapsed time alone. A turn records measured turn and measured linear displacement according to the registry sign and measurement rules. A straight step records measured linear distance and any validly measurable turn or heading drift. Requested values never replace measured facts.

### Persistence barriers

- Every shared Movement Session state transition commits through `append_state_transition` before dependent propulsion.
- Every completed step commits through `append_step_completion` before later propulsion.
- The final Step Completion commits before terminal classification and before `movement_ended`.
- A failed required write permits no later propulsion and causes Safe Stop when movement may still be active.
- On non-completion terminal paths, required causal guard and shared-session state writes complete before `movement_ended`.
- `movement_ended` commits the final shared Movement Session transition before Safe Return Home requests return propulsion.

The final-step barrier is mandatory even though no later outward step exists, because route-based return depends on the complete ordered outward record.

### Hard limit and execution failure

The existing foundation hard deadline remains authoritative. The executor neither extends nor replaces it with Planned Movement Time.

On hard-limit interruption or execution failure, Stop Effect is the next Movement Effect before terminal processing. Stop Effect transport is a model-specific Driver mechanism. Bounded Movement defines no additional Stop Effect transport timeout and introduces no unapproved policy number for one. A missing or failed zero-motion response, or failure to complete stopping before the existing foundation hard deadline, leaves the complete sequence terminal and permits no later propulsion. The factual result records the requested stop and its response or absence. The registry's fixed 50-millisecond guard-reading response time applies to guard acquisition, not Stop Effect transport.

Unavailable, malformed, implausible, wrong-unit, or wrong-direction measurement is an execution failure. The executor never silently corrects movement, repeats a step, reorders steps, skips a step, or substitutes another speed.

## Directional Guard Supervision

### Pre-movement guards

Every enabled direction has one registry rule naming all required readings, response timing, freshness, monitoring timing, and classification. Before a pending Propulsive Movement Effect, the Driver obtains every required reading and the bounded guard evaluator applies the active rule.

An unavailable, stale, mismatched, malformed, late, or unsafe reading refuses the pending effect. Changed 2026-11-24 (Requirement 4.12): `_checked_guard` reads any of these except an unsafe one once more, before and during movement, and the second reading decides. Bounded Movement requests no pending propulsion and uses `record_guard_stop` so Safe Return Home performs Stop Effect before durably recording the causal reading and refusal transition. Refusal is reported only after the required write commits.

A passing earlier check does not bypass the optional immediate guard in `authorize_effect`.

### Active monitoring and stop-first ordering

While propulsion is active, each required reading completes and is evaluated within the registry monitoring interval. Ordinary safe readings remain in memory and are discarded when no longer needed.

When an active Guard Failure occurs, order is strict:

```text
Guard Failure detected
  -> mark the complete sequence terminal in memory under the movement lock
  -> call record_guard_stop
  -> Stop Effect is the next Movement Effect
  -> no intervening durable write
  -> no intervening Propulsive Movement Effect
  -> causal Guard Reading and resulting shared-session transition commit
  -> call movement_ended once
```

The movement lock and terminal flag prevent another step or competing sequence effect. A later safe reading cannot revive the sequence. Only a reading that causes pre-movement refusal or Movement Safety Stop is durably persisted.

Changed 2026-11-24: the executor calls `record_guard_stop` with the resulting phase `moving`, not `return_in_progress`. Safe Return Home sets `guardStopped`, so no further propulsion runs in this sequence, and `movement_ended` decides whether a continuing loop waits or the Body returns. A stop that did not take always returns.

## Terminal Result and Return Transfer

Every terminal path produces one factual Sequence Execution Result:

```ts
type SequenceExecutionResult = Readonly<{
  approvedCommandSha256: string;
  movementSessionId: string | null;
  startedAt: string | null;
  endedAt: string;
  requestedEffects: readonly Record<string, unknown>[];
  observedEffectResponses: readonly Record<string, unknown>[];
  stepMeasurements: readonly Record<string, unknown>[];
  durableStepCompletionIds: readonly string[];
  causalGuardReadingIds: readonly string[];
  sessionTransitions: readonly Record<string, unknown>[];
  terminalReason: string;
  /** Added 2026-11-24: the undocking steps' measurements, present only when the Body undocked first. */
  undock?: readonly Record<string, unknown>[];
}>;
```

The result contains requests, responses, measurements, durable references, times, and terminal reason. A step measured part-way after a guard stop carries `partial: true` in `stepMeasurements` (added 2026-11-24). It contains no claim that the Body physically succeeded, failed, returned, or reached Home. The existing foundation outcome classifier combines this factual result with post-action evidence.

When the sequence first becomes terminal, Bounded Movement calls `movement_ended` exactly once with the existing Movement Session and terminal reason. Repeated terminal signals resolve inside the executor to the same completed terminal operation and do not issue another call. Safe Return Home atomically saves the final session transition and starts or resumes return processing in the same process. On restart, Safe Return Home derives return work only from its durable Movement Session state.

## Data Models

### PostgreSQL

The implementation extends the existing Action Record and stores one compact per-Body movement configuration/status projection:

```text
action_record
  existing fields
  action_bounds_id
  approved_command_json
  approved_command_sha256

movement_capability_configuration
  organization_id, environment_id, provider_id
  owner_request_revision, enabled_requested
  selected_settings, requested_at, requested_by
  applied_revision, enabled_applied, active_settings
  registry_revision, driver_revision, validation_key
  applied_at, reported_at
```

Movement Validation may reuse existing device-check evidence or one narrow validation table. It preserves immutable revisions, semantic key, result, checks, exact Body, time, and limitations. It never stores calibration-derived registry bounds.

PostgreSQL does not store routine local guard streams. Controller status references causal facts without turning every sensor poll into an Observation.

### Safe Return Home local store

Bounded Movement adds no local state file. Safe Return Home's atomic store contains the sole active Movement Session, session-relative zero Departure Point for route-based movement, ordered Step Completions, transitions, causal guard facts, Absolute Return Deadline, and any sibling alert. Bounded Movement accesses them only through the imported supervisor.

The Driver may hold transient encoder baselines and ordinary guard readings in memory. No encoder count, vendor counter, pose, sampled path, or derived return geometry becomes durable.

### Reported owner status

```ts
type ReportedBoundedMovementStatus = Readonly<{
  readiness: "available" | "unavailable" | "validation_required";
  readinessFailures: readonly string[];
  enabled: boolean;
  registryRevision: string;
  driverRevision: string;
  validationKey: string | null;
  settings: readonly Readonly<{
    name: string;
    unit: string;
    safeMinimum: number;
    modelDefault: number;
    modelCeiling: number;
    activeValue: number;
    source: "owner" | "default";
  }>[];
  execution: Readonly<{
    movementSessionId: string;
    actionId: string;
    state: string;
    activeStep: number | null;
    stopState: string | null;
    terminalReason: string | null;
    returnState: string | null;
  }> | null;
  reportedAt: string;
}>;
```

The projection contains no credentials, local paths, routine sensor history, raw route counters, or private installation details.

## API and Owner View

The existing authenticated boundaries gain narrow routes:

```text
PATCH /api/worlds/:worldId/devices/:deviceId/movement-capability
GET   /api/controller/movement-capability
PUT   /api/controller/movement-capability/status
```

The owner route accepts a bounded request ID, desired enablement, and selected setting values with explicit units. It verifies existing owner authorization and Body scope. The controller reads and reports only for its paired device. Server validation gives prompt feedback, while the Local Device Agent independently validates and persists the applied snapshot before capability availability.

The existing Body card adds a **Bounded movement** section showing:

- Durable Owner Enablement, including pending versus applied state;
- every Safe Minimum, Model Default, Model Ceiling, Declared Unit, active value, and owner/default source;
- registry, Driver, return compatibility, and Movement Validation readiness;
- current Movement Session, sequence, active step, Stop Effect, terminal reason, and return state; and
- last device report time.

If Safe Return Home reports an active Missed Return Alert, the Body card shows the sibling alert before movement controls. It names the affected Body, alert reason, Absolute Return Deadline, and Home status with text and programmatically determinable alert semantics. Bounded Movement reads this projection; it does not create, deliver, or deduplicate the alert.

## First Implementation: Roomba 960

The Roomba 960 is the first Device Model Registry Entry and Driver, not platform policy. The shared first registry entry is fully specified by the movement values below together with Safe Return Home's return values, fixed values, timing rules, methods, guards, Home evidence, and retry schedules. The implementation uses the exact-device findings in `docs/devices/roomba-960-usb-open-interface.md` and the shared Driver and Return Supervisor behavior.

### Fully specified shared first registry entry

The owner-adjustable bounded-movement descriptors are:

| Movement setting | Safe_Minimum | Model_Default | Model_Ceiling |
|---|---:|---:|---:|
| Forward step distance | 50 mm | 500 mm | 1,000 mm |
| Reverse step distance | 50 mm | 200 mm | 300 mm |
| Turn heading change | 5 degrees | 180 degrees | 180 degrees |
| Speed | 50 mm/s | 150 mm/s | 150 mm/s |
| Steps per sequence | 1 step | 5 steps | 6 steps |
| Aggregate_Distance | 50 mm | 2,000 mm | 2,000 mm |
| Planned_Movement_Time | 1 second | 30 seconds | 30 seconds |

The same shared registry entry includes Safe Return Home's owner-adjustable descriptors:

| Return setting | Unit | Safe_Minimum | Model_Default | Model_Ceiling |
|---|---|---:|---:|---:|
| Battery floor | percent | 20 | 30 | 80 |
| Idle Timeout | seconds | 10 | 120 | 180 |
| Return deadline | seconds | 120 | 300 | 300 |

Changed 2026-11-24: the Idle Timeout was 10/60/120 and the return deadline was listed as 60/300/300 (the registry's Safe Minimum is 120). Safe Return Home owns these values.

The Owner may select each owner-adjustable value from Safe Minimum through Model Ceiling, inclusive. The shared entry also defines these fixed, non-owner-adjustable descriptors. Each uses an equal Safe Minimum, Model Default, and Model Ceiling:

| Fixed registry value | Unit | Safe_Minimum | Model_Default | Model_Ceiling |
|---|---|---:|---:|---:|
| Battery-reading response time | milliseconds | 500 | 500 | 500 |
| Battery polling interval while away from Home | seconds | 10 | 10 | 10 |
| Guard-reading response time | milliseconds | 50 | 50 | 50 |
| Self-return retry count | retries | 3 | 3 | 3 |
| Self-return retry interval | seconds | 30 | 30 | 30 |
| Local-alert repetition cap | repetitions | 3 | 3 | 3 |
| Gap between local-alert repetitions | seconds | 20 | 20 | 20 |

The shared entry fixes these additional model timing rules:

| Timing rule | Value |
|---|---:|
| Sleep Unavailability Time | 300 seconds |
| Maximum Idle Detection Delay | 5 seconds |
| Maximum Return Start Delay | 5 seconds |
| Guard freshness | 100 milliseconds |
| Moving guard monitoring interval | 50 milliseconds |

Guard acquisition therefore has a fixed 50-millisecond response time, a 100-millisecond freshness limit, and a 50-millisecond moving monitoring interval. These are guard timings. Stop Effect transport remains a Driver mechanism under the existing foundation hard limit and requires no additional bounded-movement policy value.

After a Missed Return Alert is created and durably saved, cloud delivery retries after 10 seconds, 30 seconds, and 60 seconds, then every 300 seconds without an attempt cap until acknowledgment. The alert identity and factual contents remain unchanged. This cloud retry schedule starts only after alert creation. It is not a physical away-from-Home movement wait, so its recurring 300-second interval is not part of the strict Sleep Unavailability Time bound.

The shared registry arithmetic is explicit:

```text
Idle Timeout Model Ceiling
+ Maximum Idle Detection Delay
+ Maximum Return Start Delay
= 180 s + 5 s + 5 s
= 190 s < 300 s Sleep Unavailability Time
```

Every declared physical away-from-Home idle-wait ceiling is independently below Sleep Unavailability Time:

```text
Battery-reading response time:             500 ms = 0.5 s < 300 s
Battery polling interval away from Home:                 10 s < 300 s
Guard-reading response time:                 50 ms = 0.05 s < 300 s
Self-return retry interval:                                30 s < 300 s
Gap between local-alert repetitions:                       20 s < 300 s
```

The fixed self-return schedule also fits within the fixed Return Deadline:

```text
3 retries × 30 s = 90 s < 300 s Return Deadline
```

The complete bounded-movement ranges, return ranges, fixed descriptors, timing rules, retry schedules, methods, directional guards, and Home-evidence rules make the shared first Roomba registry entry fully specified. Movement Validation proves that the exact Roomba, Driver revision, registry revision, and Compatible Return Capability enforce these definitions; it does not derive or modify them.

### Driver mechanisms and verified geometry

The first Driver uses:

- USB Open Interface at 115200 baud through one shared connection;
- Drive Direct for model-specific straight and turn effects;
- paired wheel encoder packets 43 and 44 at the evidence-verified 0.4446 mm per tick for transient measurement;
- the evidence-verified 235 mm wheelbase for model-specific differential-turn execution and measurement;
- zero wheel speed for Stop Effect;
- front bumper packet 7, front cliff packets 9–12, and selected light-bumper packets 45–51 for the forward guard;
- bumper, wheel-drop and front-cliff readings, without the light bumper, for the `turn` guard: a round Body turning in place sweeps no new floor, so a wall, its dock or a cable seen ahead is not in its way (changed 2026-11-24: turns used the forward guard; the manifest maps left and right to `turn`, Driver revision `roomba-960-oi-2`);
- packet 34's home-base bit for `on_home_base`, which decides undocking (added 2026-11-24);
- rear floor packets 60 and 61 for reverse floor-presence guards; and
- Safe Return Home's existing battery, session-relative zero Departure Point, route reconstruction, docking, Home-contact, recovery, and alert behavior.

The immutable registry/Driver combination supplies the verified encoder conversion and wheelbase to the Driver. The Driver uses that geometry to translate model-neutral planned linear distance and turn into model-specific wheel effects and to report measured linear distance and turn. TypeScript normalization remains model-neutral and contains no wheelbase calculation, encoder target, raw count, opcode, packet, or vendor command.

The registry owns required readings, classifications, the fixed 50-millisecond guard response time, the 100-millisecond freshness limit, and the 50-millisecond moving monitoring interval. The Driver owns packet parsing, acquisition, geometry application, and Stop Effect transport. Reverse policy may claim rear floor presence only; it must not claim rear obstacle sensing.

The Driver remains in Safe mode for movement. A drop to Passive, malformed or missing required packet, implausible encoder delta, failed zero command, or lost shared connection fails closed. Full mode is not used to bypass built-in cliff or wheel-drop protection.

### Validation scope

Initial Movement Validation covers the Roomba Device Model, active registry revision, Driver revision, and Compatible Return Capability. Changes to packets, parsing, encoder conversion, wheelbase application, command generation, stopping, guard acquisition or classification, monitoring, units, normalization, or return compatibility require new validation. Character, UI, logging, and unrelated application changes retain the prior matching result.

Safe Return Home remains authoritative for validating the `180 + 5 + 5 < 300` aggregate rule and every declared physical away-from-Home idle wait against Sleep Unavailability Time. Cloud alert delivery retries occur after alert creation and are excluded because they are not physical movement waits.

## Error Handling

| Failure | Required behavior |
|---|---|
| Registry policy validation fails | Withhold capability and report every invalid definition or reference; the fully specified shared first entry remains the acceptance fixture. |
| Safe Return Home registry validation fails, including an away-from-Home idle-wait bound | Withhold capability and rely on the sibling diagnostic; do not implement a different bounded-movement rule. |
| Driver or return capability mismatch | Withhold capability and request no admission or propulsion. |
| Initial or movement-affecting validation missing | Mark validation required; retain fixed registry ranges unchanged. |
| Unrelated change | Retain the matching passed validation. |
| Invalid owner setting | Keep the last accepted value and report range, default, active value, unit, and relations. |
| Owner configuration persistence fails | Keep the complete prior applied snapshot and do not report completion. |
| Enablement is not acknowledged locally | Keep capability hidden. |
| Proposal targets another Body | Reject before approval. |
| Malformed, empty, oversized, wrong-unit, or out-of-bounds sequence | Reject the whole sequence before approval with all validation failures. |
| Approved command or digest persistence fails | Do not make the proposal approval-eligible. |
| Digest mismatch or malformed approved command at dispatch | Request no admission or propulsion; report factual `not_sent` diagnostics. |
| Independent local step or total validation fails | Request no admission or propulsion and report every failed check. |
| Current readiness or active limits changed before dispatch | Request no movement and report all failed checks. |
| Safe Return Home admission refusal | Request no propulsion and preserve the sibling refusal reason. |
| Movement Session or route-based zero Departure Point cannot commit | Request no propulsion; create no substitute state. |
| Pre-movement guard failure | Request no pending propulsion; use `record_guard_stop` and report only after the causal reading and refusal state commit. |
| Active guard failure | Mark terminal and call `record_guard_stop`; Stop Effect occurs before any durable write, then the causal reading and transition commit. |
| Routine safe guard reading | Keep it in memory only. |
| Measurement unavailable, invalid, implausible, wrong-unit, or wrong-direction | Stop next, terminate the sequence, and record factual failure. |
| Step Completion persistence fails | Permit no later propulsion; Safe Stop if movement may remain active. |
| Final Step Completion persistence fails | Do not classify completion or call `movement_ended` until completion commits or failure terminal processing records the cause. |
| Foundation hard limit or execution failure | Stop next, persist required causal session state, and call `movement_ended` once. |
| Stop Effect fails or does not complete under the foundation hard limit | Permit no later propulsion; record the Driver transport attempt and response or absence; call `movement_ended` after required causal persistence. |
| `movement_ended` fails before final transition commit | Permit no further bounded propulsion; Safe Return Home retains authority to recover from its durable session state. |
| Return, Home confirmation, recovery, or alert fails | Safe Return Home owns handling and status; bounded movement adds no fallback behavior. |
| Factual result delivery fails | Existing ActionRunner ledger and retry behavior applies without repeating physical execution. |

No error path treats transmission, target crossing, successful stopping, sequence completion, return processing, or command acknowledgment as a successful physical outcome or confirmed Home contact.

## Correctness Properties

*A property is a behavior that must hold for all valid generated executions. The properties below cover pure policy, validation, transformation, and state-machine logic. PostgreSQL, local durability, UI rendering, Driver I/O, and sibling behavior also receive focused example and integration tests.*

The property reflection consolidated overlapping criteria. Registry completeness, setting resolution, and calibration independence form one policy property. Initial and relevant-change validation combine with readiness and embodied exposure. Sequence shape, normalization, and aggregate validation form one admission property. Approved-command immutability and independent local enforcement form one dispatch property. Completion and state persistence share one ordered-execution property. Interruption and factual results form one terminal property. Guard behavior remains split between pre-movement gating and active stop-first monitoring. Final-step ordering and all terminal causes combine in one exactly-once `movement_ended` property. UI criteria and authoritative sibling restart behavior remain example or integration tests.

### Property 1: Registry policy and owner settings are complete, bounded, and calibration-independent

For any Device Model Registry Entry, owner selections, last accepted settings, persistence outcome, and calibration evidence, policy resolution succeeds only when every required number, unit, direction, guard rule, timing rule, relation, and compatible-return requirement is defined; every numeric definition is finite with `Safe Minimum <= Model Default <= Model Ceiling`; every valid inclusive-range selection becomes active only after persistence; every absent selection uses Model Default; every invalid selection preserves the last accepted value with complete diagnostics; and no calibration result changes a fixed registry bound.

**Validates: Requirements 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7**

### Property 2: Validation and capability exposure change only with relevant ready state

For any Bodies, Mates, registry policies, Driver manifests, Compatible Return Capabilities, Movement Validation results, enablement states, and change sets, first configuration and every movement-affecting change require a matching passed semantic validation result; unrelated changes retain it; and bounded movement is exposed only to the Mate embodied by a Body for which every matching readiness prerequisite and durable owner enablement is valid, otherwise it is exposed to no Mate.

**Validates: Requirements 1.9, 1.10, 1.11, 1.12, 1.13, 1.14**

### Property 3: Sequence admission is strict and normalization is complete

For any proposal and active Movement Settings, the validator accepts exactly one sequence only for the proposing Mate's own Body, accepts it only when nonempty and within step count, accepts each entry only as exactly one registry-enabled straight or turn variant with positive finite values in exact units and within per-step and relational limits, preserves every accepted step exactly once and in order, calculates Aggregate Distance and Planned Movement Time from all contributions under the registry rules, and rejects the complete sequence when any step, total, unit, direction, or relation check fails.

**Validates: Requirements 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8**

### Property 4: Approved command integrity and local enforcement fail closed

For any accepted sequence, approved action context, active local policy, and set of command mutations or readiness changes, the stored approved command preserves every bound field through the foundation action path; Python requests no admission or propulsion unless the received approved-command bytes match the stored digest and every step, locally calculated Aggregate Distance, locally calculated Planned Movement Time, unit, direction, relation, readiness prerequisite, and Movement Validation result passes against the active registry and owner limits; and every failed check is reported.

**Validates: Requirements 2.9, 2.10, 2.11, 2.12, 2.13**

### Property 5: Admission yields one existing shared session before bounded propulsion

For any digest-valid, locally valid command and Safe Return Home admission outcome, Bounded Movement requests no first Propulsive Movement Effect unless `admit` has durably created exactly one Movement Session and returned its identifier, and every bounded transition, completion, guard stop, result, and terminal call references that same identifier without creating or substituting another session.

**Validates: Requirements 3.1**

### Property 6: Ordered measured execution commits every stopped step before dependent progress

For any admitted sequence, Driver measurement stream, Stop Effect responses, and persistence schedule, the executor requests only approved steps in order and within approved values, measures the active step through the Driver, makes Stop Effect the next Movement Effect at the first valid target crossing, classifies completion only after Stop Effect succeeds, appends exactly one ordered Step Completion containing measured linear distance and measured turn for every completed step including the final step, and permits no later propulsion before each required completion or state transition commits.

**Validates: Requirements 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.9, 3.10**

### Property 7: Every interruption ends bounded propulsion and produces facts only

For any admitted sequence and any hard-limit, execution-failure, Stop Effect failure, missing Stop Effect response, or foundation-hard-deadline position, Stop Effect is the next Movement Effect before terminal processing, no later Propulsive Movement Effect occurs after a failed stop or a stop that does not complete under the existing hard limit, and the terminal Sequence Execution Result contains requested and observed effects, measurements, causal guard references, shared-session transitions, times, and terminal reason without assigning a physical success, return, or Home outcome.

**Validates: Requirements 3.11, 3.12, 3.13, 3.14**

### Property 8: Directional guards completely gate pending propulsion

For any enabled direction, Directional Guard Rule, pending Propulsive Movement Effect, and required Guard Readings, policy validation requires one complete rule for the direction and the pending effect occurs only after every required reading is current, matching, valid, timely, and safe; any unavailable, stale, mismatched, invalid, late, or unsafe reading produces no pending propulsion and is durably recorded with refusal state before refusal is reported.

**Validates: Requirements 4.1, 4.2, 4.3, 4.4**

### Property 9: Active guard failure stops before persistence and never revives

For any active movement and timed guard-reading stream, required readings complete within the registry monitoring interval, ordinary readings produce no durable write, the first Guard Failure makes Stop Effect the next Movement Effect with no intervening write or propulsion, only after Stop Effect completes or fails does the causal reading and resulting state persist, no later step or propulsion occurs, and arbitrary later safe readings cannot revive the terminal sequence.

**Validates: Requirements 4.5, 4.6, 4.7, 4.8, 4.9, 4.10, 4.11**

### Property 10: Terminal processing calls movement_ended once after every required commit

For any completed final step, Guard Failure, failed Stop Effect, hard-limit interruption, execution failure, other terminal condition, repeated terminal signal, and persistence schedule, the final Step Completion or required causal shared-session state commits before terminal transfer, the executor calls `movement_ended` exactly once for the existing Movement Session when the sequence first becomes terminal, and no bounded propulsion occurs after that terminal decision.

**Validates: Requirements 3.8, 5.1, 5.2, 5.3**

## Testing Strategy

Testing combines focused examples, property tests with at least 100 generated cases per property, PostgreSQL/API integration, the real sibling Return Supervisor with fake Drivers, component tests, and supervised exact-device checks. Unit tests cover specific boundaries, examples, and error cases. Property tests cover universal policy and state-machine behavior.

Each property test includes:

```text
Feature: bounded-movement-from-mates, Property {number}: {property title}
```

### Property tests

Generators cover:

- structurally valid and malformed registry policies, finite and nonfinite ranges, inclusive endpoints, units, directions, guards, timing, and relations;
- movement-affecting and unrelated changes;
- every readiness prerequisite, Mate/Body pairing, owner enablement, and persistence result;
- valid, empty, oversized, malformed, mixed-variant, wrong-unit, nonpositive, and nonfinite sequences;
- arithmetic boundaries, Aggregate Distance, and Planned Movement Time;
- mutation of every approved-command field and digest;
- independent local step and total validation under equal, tighter, and looser active settings;
- admission success and refusal with accidental session-substitution attempts;
- target measurements below, at, and beyond planned travel;
- Stop Effect and persistence failures at every step, including the final step;
- guard validity, freshness, identity, classification, and timing;
- active Guard Failure at every effect position followed by arbitrary later readings; and
- repeated terminal events and every required persistence failure.

A pure reference model records effect order, durable commits, the sole session ID, and `movement_ended` calls. Assertions compare traces rather than wall-clock sleeps.

### Unit and contract tests

Focused examples verify:

- every owner-adjustable movement and return Safe Minimum, Model Default, and Model Ceiling in the fully specified shared first entry;
- every fixed descriptor with equal Safe Minimum, Model Default, and Model Ceiling, including 500 ms battery response, 10 s battery polling, 50 ms guard response, three self-return retries, 30 s retry interval, three local-alert repetitions, and 20 s repetition gap;
- 300 s Sleep Unavailability Time, 5 s Maximum Idle Detection Delay, 5 s Maximum Return Start Delay, 100 ms guard freshness, and 50 ms moving guard monitoring;
- the exact `180 + 5 + 5 = 190 < 300` sleep arithmetic, each physical wait's strict sleep bound, and `3 × 30 = 90 < 300` return-deadline arithmetic;
- the post-alert cloud delivery schedule of 10 s, 30 s, 60 s, then every 300 s without an attempt cap, and its exclusion from physical movement wait validation;
- the evidence-verified 0.4446 mm encoder conversion and 235 mm wheelbase at the registry/Driver boundary, with TypeScript output remaining model-neutral;
- exact inclusive endpoint behavior and last-accepted-value retention;
- complete diagnostics for each owner-setting rejection class;
- strict unknown-field rejection at every proposal and approved-command level;
- straight and turn normalization signs, units, totals, and overflow rejection;
- SHA-256 verification over the stored approved-command bytes;
- Python independent validation catches an excessive step or total even when command digest verification passes;
- one-step, maximum-step, and final-step completion behavior;
- Sequence Execution Result contains facts but no inferred physical outcome;
- the Driver receives registry policy and cannot replace policy values; and
- bounded-movement modules contain no session constructor, direct Safe Return Home store writer, return-route builder, dock command, or alert creator.

### PostgreSQL and API integration tests

Run with migrations applied to a throwaway database and `POSTGRES_TEST_DATABASE_URL` set. Verify:

- only an authorized owner changes movement settings or enablement for a Body;
- a controller reads and reports only for its paired Body;
- valid owner values, including both inclusive endpoints, persist atomically;
- invalid or failed updates retain the complete prior active snapshot;
- enablement is not exposed or reported applied before local acknowledgment;
- only the embodied Mate receives the capability;
- existing own-Body, Ask/Auto, one-open-action, approval, expiry, claim-once, and Action Record behavior remains intact;
- exact approved-command contents and digest survive approval and claim without regeneration;
- dispatch races reject stale readiness and newly excessive active bounds;
- reported status omits private local details and routine guard history; and
- the Body card receives bounded status and sibling return-alert projection.

### Safe Return Home and Driver integration tests

Run the bounded executor against the authoritative sibling Return Supervisor, atomic store, fake clock, and at least two fake model-specific Drivers. Cover:

- `admit` returns the sole session after its commit and before any propulsion;
- route-based admission saves only the session-relative zero Departure Point before the first step;
- Bounded Movement cannot create, substitute, or directly write a session;
- every Propulsive Movement Effect and Stop Effect uses `authorize_effect`;
- the optional immediate guard runs directly before propulsion under the sibling movement lock;
- successful multi-step execution commits each stopped completion as a barrier;
- final completion commits before terminal classification and the single `movement_ended` call;
- `movement_ended` commits the final shared-session transition before return propulsion;
- restart return uses only the durable Movement Session, zero Departure Point, and ordered Step Completions;
- completion persistence failure blocks later propulsion;
- pre-movement refusal records its cause before report;
- active guard failure performs Stop Effect before the first post-failure store write;
- routine guard readings are absent from durable storage;
- a late or unreadable guard is read once more before it stops anything, and an unsafe one is not;
- a step a guard stopped part-way is measured and saved as a partial completion;
- undocking on the Home Base, none away from Home or when the first step is a straight reverse, and a guard stop while undocking ending the sequence there;
- hard limit, measurement failure, failed or missing Stop Effect response, and Stop Effect failure to complete under the foundation hard deadline, without a separate bounded-movement Stop Effect timeout; and
- return, Home, recovery, physical away-from-Home idle-wait validation, and alert behavior remain solely in Safe Return Home, including the post-alert cloud retry schedule's exclusion from movement-wait validation.

### Component tests

Render default and owner-selected values and verify every Safe Minimum, Model Default, Model Ceiling, unit, active value, source, and enablement state. Cover unavailable, validation-required, moving, per-step, stopping, terminal, and return states.

Render an active sibling Missed Return Alert before movement controls with programmatic alert semantics and text labels for Body, reason, Absolute Return Deadline, and Home status. Verify the UI does not imply that entering return means returned.

### Supervised Roomba validation

With the exact enrolled Roomba, bounded indoor conditions, and manual stop access:

1. Confirm the shared Driver connection and immutable Driver and registry revisions.
2. Confirm every registry-enabled direction and required guard mechanism.
3. Confirm the evidence-verified 0.4446 mm-per-tick encoder conversion and 235 mm wheelbase produce measured linear distance and turn in registry units while raw counts and model-specific geometry remain outside the Normalized Movement Plan and durable route facts.
4. Confirm zero wheel speed after target crossing and on each failure path.
5. Confirm active guard failure issues zero before any deliberately delayed persistence operation.
6. Confirm routine guard reads are not durable and causal readings are.
7. Exercise approved default and ceiling endpoints without deriving new policy values from results.
8. Confirm every completed step, including the final step, appears in the sole Movement Session before later propulsion or `movement_ended`.
9. Confirm the only Departure Point is the sibling-owned session-relative zero and return uses ordered Step Completions without durable encoder counts or poses.
10. Confirm Safe Return Home commits the final return transition and remains responsible for return, Home confirmation, recovery, sleep-related idle-wait validation, and alerting.

Any failed validation withholds the affected movement combination until a matching validation passes. It does not rewrite registry ranges or select an undeclared fallback mechanism.

## Requirements Traceability

| Requirement | Design coverage | Primary validation |
|---|---|---|
| 1.1–1.7 | Complete registry policy, fixed finite ranges, owner resolution, defaults, relations, calibration independence | Property 1; schema/settings tests |
| 1.8 | Driver mechanism and registry-policy boundary | Driver contract examples |
| 1.9–1.11 | Semantic relevant-change Movement Validation | Property 2; change-set tests |
| 1.12–1.15 | Complete readiness, own-Body exposure, durable enablement | Property 2; API/store integration |
| 2.1–2.8 | Own-Body sequence contract, strict validation, normalization, totals | Property 3 |
| 2.9–2.10 | Approved command and digest stored before approval and unchanged through foundation path | Property 4; Action Record integration |
| 2.11–2.13 | Python digest verification and independent active-policy validation | Property 4; local verifier tests |
| 3.1 | Safe Return Home admission and sole existing session | Property 5; sibling integration |
| 3.2–3.10 | Approved ordered execution, measurement, target crossing, Stop Effect, every completion and transition barrier | Property 6; fake Driver traces |
| 3.8 | Final completion before terminal classification and `movement_ended` | Property 10; sibling integration |
| 3.11–3.14 | Hard-limit/failure stop, failed-stop terminal behavior, factual result | Property 7 |
| 4.1–4.4 | Complete directional rules and pre-movement refusal | Property 8; guard integration |
| 4.5–4.11 | Timed active monitoring, memory-only routine reads, stop-first causal persistence, terminal monotonicity | Property 9; effect/write trace tests |
| 3.15, 4.12–4.13 | Partial steps, the one guard re-read, the turn guard (added 2026-11-24) | `test_bounded_movement_executor.py`, `test_bounded_movement_roomba.py` |
| 5.1–5.3 | Exactly-once terminal call after final or causal commits | Property 10 |
| 5.4 | Final shared-session transition before return propulsion | Authoritative Safe Return Home integration test |
| 5.5 | Restart return from durable Movement Session state only | Authoritative Safe Return Home recovery integration |
| 5.6 | Owner ranges, values, units, and enablement | Component tests |
| 5.7 | Movement, step, stop, terminal, and return state | Component tests |
| 5.8 | Sibling missed-return alert | Safe Return Home projection integration and accessibility test |

## Key Decisions and Risks

| Decision or risk | Choice | Consequence |
|---|---|---|
| Registry versus calibration | Registry owns fixed ranges; Movement Validation proves enforcement | Exact-device evidence cannot silently redefine a Device Model. |
| Sibling contract | Import and call the authoritative Safe Return Home `ReturnSupervisor` directly | Both modules share one lock, session, store, and final return transition. |
| Session ownership | Safe Return Home creates and owns exactly one Movement Session | Bounded Movement needs no session schema, database, or recovery fork. |
| Departure Point | Safe Return Home's session-relative zero only | Encoder counts, vendor counters, and poses cannot become restart dependencies. |
| Route record | Ordered measured linear-distance/turn Step Completions only | Return is reconstructable from minimal durable facts. |
| Final completion | Same stop, measure, and commit barrier as every other step | Return sees the complete outward route before `movement_ended`. |
| Dispatch integrity | TypeScript stores exact approved command bytes and digest; Python verifies bytes then validates locally | No cross-language canonicalization or normalization parity system is needed. |
| Driver boundary | Driver owns mechanisms and receives registry policy | New models can use different commands and sensors without changing platform policy. |
| Guard persistence | Routine reads stay in memory; only causal readings are durable | Lower write load without delaying or hiding safety causes. |
| Active guard ordering | Terminal in memory and Stop Effect before any write | Storage latency cannot delay stopping. |
| Return transfer | One direct `movement_ended` call commits the final shared-session transition | No separate transfer record, protocol, API, or retry state exists. |
| Sleep-related idle waits | Safe Return Home validates every away-from-Home wait below sleep time | Bounded Movement has one authoritative dependency instead of duplicate policy. |
| Result semantics | Factual trace only | Existing evidence-based outcome classification remains authoritative. |
| Implementation size | Extend the Action Record, Body card, local executor, and sibling calls only | No second ledger, local store, route service, or workflow engine. |

The main engineering risk is preserving one serialized effect order among the foundation deadline, bounded executor, guard monitor, and Safe Return Home. The implementation uses the sibling supervisor's movement lock and a monotonic terminal flag. The main data risk is omitting the final Step Completion because no later outward step follows it. The final-step persistence barrier is explicit in the state machine, properties, integration tests, and traceability.