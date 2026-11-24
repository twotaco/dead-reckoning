# Design Document: Safe Return Home

## Overview

Safe Return Home is the reusable Animates contract for every movement initiated through Animates. It separates three authorities:

1. The **Device Model Registry Entry** owns movement and return methods, fixed model-safe values, value relations, directional guards, battery rules, timing rules, Home evidence, retry rules, and the local alert signal.
2. The **Driver** owns model-specific sensor acquisition, measurement, movement, stopping, return commands, route operations, Home detection, sound, and lights. It applies registry policy and does not invent policy.
3. The **Local Device Agent**, through one **ReturnSupervisor**, owns local admission, the sole durable Movement Session, serialized effect authorization, persistence ordering, return supervision, Home confirmation, missed-return alert creation, and durable cloud delivery.

The cloud stores owner requests and the status last reported by the Local Device Agent. It cannot weaken or bypass local policy. A Mate, sibling movement module, action payload, browser, or cloud response cannot directly invoke a Driver movement method.

Every admitted movement has exactly one Movement Session. Safe Return Home creates and owns it. Sibling movement modules receive its identifier and use the complete `ReturnSupervisor` interface defined here. Because the modules run in the same Python process, terminal movement calls `movement_ended` directly. That operation durably saves the final shared-session transition and begins return processing.

The design supports two return strategies:

- **Self-returning movement** uses the model's own return command and Home-contact evidence. It stores no Departure Point or route record.
- **Route-based movement** establishes a model-independent, session-relative zero Departure Point before first propulsion. Return is reconstructed only from that zero origin and ordered durable Step Completions containing measured linear distance and measured turn. Raw encoder values, device counters, sampled poses, and derived waypoints are never durable route inputs.

Routine battery and guard readings stay in memory. Durable operational data is limited to Movement Session creation and state transitions, a route-based Departure Point, required Step Completions, the immutable Absolute Return Deadline, one Missed Return Alert, and readings that caused refusal or a Stop Effect. A guard failure causes a Stop Effect before its causal reading or transition is written.

### Scope

This story adds:

- registry-driven movement and return policy with fixed model-safe ranges;
- owner-selected values within those ranges;
- semantic compatibility validation for the registry entry, Driver, and return capability;
- locally authoritative movement admission and return supervision while offline;
- one shared durable Movement Session per admitted movement;
- one complete in-process `ReturnSupervisor` interface for sibling movement modules;
- self-returning and route-based return strategies;
- restart-safe return under the original absolute deadline;
- Home confirmation from model-valid evidence only;
- one missed-return alert for a blocked path or elapsed deadline;
- a model-declared, restart-capped local sound/light signal;
- durable idempotent alert delivery to Animates; and
- owner-facing policy, movement, Home, and alert status.

This story does not add mapping, arbitrary navigation, a generalized plugin system, a second local database, mobile notifications, or a new cloud workflow. The existing proposal, approval, authorization, action-ledger, single-execution, hard-time-limit, Safe Stop, and factual-outcome behavior remain dependencies.

## Architecture

### Context

```mermaid
flowchart LR
    Request[Mate or owner movement request]
    API[TypeScript API and action ledger]
    Agent[Python Local Device Agent]
    Supervisor[ReturnSupervisor]
    Registry[Validated local registry snapshot]
    Store[(Atomic local state)]
    Sibling[Sibling movement module]
    Driver[Model-specific Driver]
    Body[Body]
    DB[(PostgreSQL)]
    World[World page]

    Request --> API
    API --> Agent
    Agent --> Supervisor
    Supervisor --> Registry
    Supervisor <--> Store
    Supervisor <--> Sibling
    Supervisor --> Driver
    Driver <--> Body
    Supervisor -->|status and idempotent alert| API
    API <--> DB
    DB --> World
```

Every Animates-initiated movement follows one path:

```text
approved and claimed action
  -> existing ActionRunner ledger
  -> ReturnSupervisor.admit
  -> exactly one committed Movement Session
  -> ReturnSupervisor.authorize_effect
  -> Driver effect under the movement lock
```

A sibling movement module may append facts and end movement only through the same supervisor. It cannot create, replace, fork, or write a Movement Session directly.

### Runtime placement

```text
packages/device-agent/
  animates_agent.py       existing process, polling, ActionRunner, Safe Stop integration
  return_home.py          policy validation, ReturnSupervisor, state machine, persistence, delivery
  device_driver.py        model-neutral Driver protocol and shared value objects
  roomba_960_driver.py    first model-specific implementation

apps/api/src/
  controllers.ts          controller policy/status routes and idempotent alert ingest
  user-worlds.ts          owner policy request and World projection

apps/mission-control/src/
  MakerPages.tsx          Return safety settings, status, and alert
```

Production device-agent code remains standard-library-only and uses Python 3.7-compatible syntax and annotations. Existing source files that already defer annotation evaluation do not need annotation-only rewrites as part of this story.

### Concurrency and effect serialization

One `ReturnSupervisor` instance governs one Body and owns one re-entrant movement lock. The following operations serialize under that lock:

- admission and active-session selection;
- final immediate guard evaluation;
- every Driver Movement Effect;
- in-memory terminal marking after a guard failure;
- Step Completion and state-transition append barriers;
- terminal movement processing; and
- return strategy advancement.

A routine sensor poll may run outside the lock, but the reading must be revalidated for identity, freshness, and timing when used. The optional guard check passed to `authorize_effect` executes under the movement lock immediately before the Driver effect, with no intervening operation.

## Components and Interfaces

### Registry Policy and Settings

#### Device Model Registry Entry

The registry entry is global, reusable, and secret-free. A movement/return section has this conceptual TypeScript shape:

```ts
type RegistryValueDefinition = Readonly<{
  unit: string;
  safeMinimum: number;
  modelDefault: number;
  modelCeiling: number;
}>;

type MovementReturnPolicy = Readonly<{
  schemaVersion: 1;
  deviceModelId: string;
  movementMethods: readonly string[];
  returnMethods: readonly Readonly<{
    id: string;
    kind: "self_returning" | "route_based";
    compatibleMovementMethods: readonly string[];
  }>[];
  homeContact: Readonly<{
    method: string;
    validity: Readonly<Record<string, unknown>>;
  }>;
  values: Readonly<Record<string, RegistryValueDefinition>>;
  relations: readonly Readonly<{
    id: string;
    expression: string;
    valueNames: readonly string[];
  }>[];
  battery: Readonly<{
    readMethod: string;
    responseTimeValue: string;
    pollingIntervalValue: string;
    floorValue: string;
    validity: Readonly<Record<string, unknown>>;
  }>;
  directionalGuards: Readonly<Record<string, Readonly<{
    readMethods: readonly string[];
    responseTimeValue: string;
    freshnessValue: string;
    monitoringIntervalValue: string;
    classification: Readonly<Record<string, unknown>>;
  }>>>;
  timing: Readonly<{
    idleTimeoutValue: string;
    sleepUnavailabilityTimeValue: string;
    maximumIdleDetectionDelayValue: string;
    maximumReturnStartDelayValue: string;
    returnDeadlineValue: string;
    awayFromHomeIdleWaitValues: readonly string[];
  }>;
  returnRetries: Readonly<{
    countValue: string;
    intervalValue: string;
  }>;
  localAlertSignal: Readonly<{
    patternId: string;
    outputs: readonly ("sound" | "lights")[];
    repetitionCapValue: string;
    repetitionGapValue: string;
  }>;
  cloudDelivery: Readonly<{
    initialRetryDelays: readonly [number, number, number];
    recurringRetryInterval: number;
    unit: "seconds";
    attemptCap: null;
  }>;
}>;
```

Application validation resolves named values and relations into an immutable local policy snapshot. It rejects:

- a missing method, rule, signal, timing field, or value required by the selected strategy;
- an unknown value reference;
- a non-finite bound;
- `Safe Minimum > Model Default` or `Model Default > Model Ceiling`;
- unit disagreement within a relation unless the registry declares the conversion;
- an unsupported guard direction or Home-evidence method;
- `Idle Timeout Model Ceiling + Maximum Idle Detection Delay + Maximum Return Start Delay >= Sleep Unavailability Time`, after conversion to one registry-defined time unit; or
- any declared away-from-Home idle-wait Model Ceiling that is greater than or equal to Sleep Unavailability Time.

The final rule applies to every idle wait while away from Home, not only the main Idle Timeout. The registry must enumerate each such wait in `awayFromHomeIdleWaitValues`. The self-return retry interval is always included for a self-returning strategy. Adding a new away-from-Home idle wait without adding it to this validation list invalidates the policy.

#### Owner settings

Owner settings may select only finite values in the descriptor's declared unit, inside its inclusive range, and satisfying every registry relation. An absent selection resolves to Model Default. An invalid selection leaves the last accepted active value unchanged and reports:

- Safe Minimum and Model Ceiling;
- Model Default;
- active value;
- required and supplied units; and
- every violated relation.

The Local Device Agent atomically replaces the complete accepted settings snapshot. A failed write leaves the preceding snapshot authoritative. No request contains a disable, override, or per-movement bypass.

#### Fixed ceilings and semantic validation

Model Ceilings belong to the Device Model definition. Exact-unit calibration or validation may prove that a mechanism enforces the definition, but it cannot derive or modify a ceiling.

The Local Device Agent stores validation under a semantic key:

```text
movementReturnValidationKey = hash(
  deviceModelId,
  movement/return-relevant registry section,
  Driver movement/return mechanism manifest,
  compatible return-capability manifest
)
```

Initial configuration and every relevant movement/return change require a new passed result. Relevant changes include movement, measurement, stopping, guards, battery handling, return behavior, Home evidence, timing, units, or the policy rules applied to them. Changes to UI text, logging, character prompts, unrelated code, metadata, or an agent version string alone retain the existing result.

A passed result records the semantic key, exact Body, checks, evidence summary, time, and limitations. Admission requires a valid registry entry, a matching Driver, a compatible return capability, and a passed result for the active key.

## Complete ReturnSupervisor Interface

`ReturnSupervisor` is the only movement-session and movement-effect interface exposed to sibling movement modules. Its public contract contains exactly these six methods:

```python
from typing import Any, Callable, Dict, Optional

GuardCheck = Callable[[], Dict[str, Any]]


class ReturnSupervisor(object):
    def admit(
        self,
        action_context: Dict[str, Any],
        movement_method: str,
        return_method: str,
    ) -> str:
        """Admit movement and return the sole committed Movement Session ID."""

    def authorize_effect(
        self,
        movement_session_id: str,
        effect: Dict[str, Any],
        guard_check: Optional[GuardCheck] = None,
    ) -> Dict[str, Any]:
        """Validate and perform one Driver effect under the movement lock."""

    def append_step_completion(
        self,
        movement_session_id: str,
        completion: Dict[str, Any],
    ) -> Dict[str, Any]:
        """Durably append one ordered measured Step Completion."""

    def append_state_transition(
        self,
        movement_session_id: str,
        transition: Dict[str, Any],
    ) -> Dict[str, Any]:
        """Durably append an allowed nonterminal shared-session transition."""

    def record_guard_stop(
        self,
        movement_session_id: str,
        guard_reading: Dict[str, Any],
        resulting_phase: str,
    ) -> Dict[str, Any]:
        """Stop first, then durably record the causal guard and transition."""

    def movement_ended(
        self,
        movement_session_id: str,
        reason: str,
    ) -> Dict[str, Any]:
        """Durably enter return for the shared session and begin return processing."""
```

The methods have these contracts.

### `admit`

- Acquires the movement lock and rejects concurrent admission for the Body.
- Requires valid local policy, active settings, matching Driver, compatible return capability, and passed semantic validation.
- Obtains a fresh admission Battery Reading within registry timing.
- On battery refusal, commits the causal reading before reporting refusal and requests no propulsion.
- Creates and commits exactly one Movement Session bound to the action and sibling modules.
- For route-based movement, commits the session-relative zero Departure Point before returning.
- For self-returning movement, stores no Departure Point or route state.
- Returns only after every admission persistence barrier has committed.
- Repeated admission for the same claimed action returns the existing bound session or the same refusal; it never creates a second session.

### `authorize_effect`

- Acquires the movement lock and verifies that the supplied session is the active session.
- Applies the active registry bounds, session phase, return kind, and effect classification.
- Rejects non-return propulsion while `Return_In_Progress` and rejects every propulsion effect while blocked, returned, or alerted.
- If `guard_check` is supplied, invokes it under the movement lock immediately before the effect. No other read, write, callback, or Driver effect may intervene.
- If the immediate guard fails, marks propulsion unavailable in memory, performs a Stop Effect as the next Movement Effect, and then commits the causal guard and resulting transition using the same stop-first behavior as `record_guard_stop`. It does not perform the requested propulsion.
- If authorization and the optional guard pass, invokes the Driver effect before releasing the movement lock and returns a factual effect response.
- Stop Effects need no permissive guard and remain available when policy state permits only Safe Stop.

### `append_step_completion`

- Accepts only the active shared session.
- Validates the next sequence number, registry units, finite measured linear distance, and finite measured turn.
- Atomically appends exactly one completion in order.
- Treats an identical retry as idempotent and rejects conflicting reuse of a sequence number.
- Returns only after durable commit, creating the barrier required before later propulsion.
- Stores no raw encoder value, sampled pose, derived waypoint, or model-specific counter.

### `append_state_transition`

- Accepts only an allowed transition for the active shared session.
- Atomically appends the transition before returning.
- Treats an identical retry as idempotent and rejects conflicting or regressive transitions.
- Provides the persistence barrier before later propulsion.
- Does not replace `movement_ended` for completion, failure, hard-limit, or other terminal movement causes.

### `record_guard_stop`

- Acquires the movement lock and marks the active operation stopped or terminal in memory so no competing propulsion can begin.
- Invokes the Driver Stop Effect as the next Movement Effect.
- Performs no durable write between detecting the supplied Guard Reading and attempting Stop Effect.
- After Stop Effect completes, fails, or exceeds its response time, atomically commits the causal Guard Reading and resulting session transition.
- Changed 2026-11-24: on the way out, the resulting phase may be `moving`. The session then stays moving with `guardStopped` set, so `authorize_effect` refuses further propulsion in that sequence, and `movement_ended` decides whether a loop waits or the Body returns (Mates Choose to Move Requirement 9.7). A stop that did not take is recorded as `return_in_progress` instead, so it never leaves a loop waiting. On the way home, the resulting phase is `alerted` (a Blocked Return Path), as before.
- If the reading establishes a Blocked Return Path, permits no later return propulsion and creates the session's one Missed Return Alert immediately after Stop Effect.
- Treats an identical repeated call as the same stop record and transition.

### `movement_ended`

- Acquires the movement lock and accepts completion, failure, hard-limit, or another terminal movement reason for the existing session.
- With `loop="continue"` and a reason of `complete` or `guard_stop`, saves a `loop_waiting` transition and keeps the session away from Home instead of returning (Mates Choose to Move Requirement 9; `guard_stop` added 2026-11-24).
- Idempotently maps repeated terminal notifications to the same first return transition.
- Atomically commits `Return_In_Progress`, the terminal reason, first return time, and the one Absolute Return Deadline before return propulsion.
- Begins or resumes the selected return strategy in the same process after that commit.
- Returns factual return state. It does not claim Home contact or physical success.

Timer ticks, startup recovery, alert retries, and status projection are internal Local Device Agent operations over the same state machine and store. They are not additional sibling-facing `ReturnSupervisor` methods.

## Driver Interface

The model-specific Driver receives policy and returns factual readings/effect results. A representative Python 3.7-compatible protocol is:

```python
class DeviceDriver(object):
    def manifest(self) -> Dict[str, Any]:
        """Return supported model, methods, guards, outputs, and units."""

    def read_battery(
        self,
        rule: Dict[str, Any],
        timeout_seconds: float,
    ) -> Dict[str, Any]:
        """Return a fresh Battery Reading or explicit unavailability."""

    def read_guards(
        self,
        direction: str,
        rule: Dict[str, Any],
        timeout_seconds: float,
    ) -> Dict[str, Any]:
        """Return all required directional Guard Readings."""

    def perform_effect(self, effect: Dict[str, Any]) -> Dict[str, Any]:
        """Perform one supervisor-authorized movement or Stop Effect."""

    def begin_step_measurement(
        self,
        measurement_rule: Dict[str, Any],
    ) -> Dict[str, Any]:
        """Create transient model-specific measurement state."""

    def measure_step_completion(
        self,
        measurement_state: Dict[str, Any],
        measurement_rule: Dict[str, Any],
    ) -> Dict[str, Any]:
        """Return measured linear distance and turn in registry units."""

    def reconstruct_return(
        self,
        departure_point: Dict[str, Any],
        ordered_step_completions: list,
        policy: Dict[str, Any],
    ) -> Dict[str, Any]:
        """Derive the next bounded route operation from durable route facts.

        Changed 2026-11-24: the operation may be the Device Model's own return
        command (``self_return``), sent from wherever the Body is. The Driver
        still checks that the route facts can be read, and plans nothing when
        they cannot.
        """

    def read_home_contact(
        self,
        rule: Dict[str, Any],
        timeout_seconds: float,
    ) -> Dict[str, Any]:
        """Return session-associated Home evidence or explicit absence."""

    def play_local_alert(
        self,
        pattern: Dict[str, Any],
        outputs: list,
    ) -> Dict[str, Any]:
        """Attempt one model-declared signal repetition."""

    def wake(self) -> Dict[str, Any]:
        """Open and wake the device's link if needed, before a timed reading. Moves nothing."""

    def rest_at_home(self) -> Dict[str, Any]:
        """At Home with nothing moving, return the device to the state in which it charges."""
```

`wake` and `rest_at_home` have do-nothing defaults, so a Driver whose device needs neither leaves them alone. The supervisor calls `wake` just before the admission Battery Reading, so the registry response time measures the reading and not a link that had to be opened after a reboot or replug (Requirement 3.1). The agent calls `rest_at_home` every few seconds. A Driver whose device stops charging in the mode it uses for movement returns it to its charging mode only when Home Contact holds, nothing is driving, and the movement mode has been unused for a short settle time. Away from Home it keeps the movement mode, because an idle device there could fall asleep beyond the Driver's reach. The Roomba 960 is such a device: Safe mode stops charging and Passive resumes it (verified 2026-11-21).

The Driver does not persist sessions, choose owner values, decide that Home is confirmed, or expose raw movement to another module. The supervisor owns the Driver instance, so `authorize_effect` can execute the optional guard and effect consecutively under one lock.

## Data Models

### Atomic local store

A single versioned JSON file beside `ANIMATES_CONFIG`, such as `return-home.json`, is sufficient for the Pi Zero W. The store writes a mode-`0600` temporary file, flushes and `fsync`s it, atomically replaces the target, and `fsync`s the parent directory. In-memory authoritative state changes only after a successful write, except for the in-memory terminal mark required to prevent propulsion before a guard-caused Stop Effect.

The file contains:

- the validated registry policy snapshot and semantic revision;
- last accepted Model Settings and owner request result;
- Movement Return Validation result and key;
- at most one active Movement Session for the Body;
- retained terminal summaries needed for status; and
- pending or acknowledged missed-return alerts.

It is not an event-sourcing system or general outbox.

### Movement Session

```python
class MovementSession(object):
    session_id = None
    action_id = None
    body_id = None
    movement_method = None
    return_method = None
    return_kind = None              # self_returning | route_based
    policy_revision = None
    validation_key = None
    phase = None                    # admitted | moving | return_in_progress | returned | alerted
    transitions = None              # ordered durable transition facts
    departure_point = None          # route_based session-relative zero only
    step_completions = None         # ordered measured distance/turn facts
    absolute_return_deadline = None
    home_contact = None
    alert_id = None
```

A route-based Departure Point is always this model-independent origin:

```json
{
  "kind": "movement_session_zero",
  "establishedAt": "UTC timestamp",
  "linearDistance": {"value": 0, "unit": "millimetres"},
  "turn": {"value": 0, "unit": "degrees"}
}
```

The active registry entry supplies the units. The record never contains an encoder count, wrap epoch, device pose, vendor counter, or other value that can reset across sleep or reboot. A Driver may capture transient encoder baselines to measure a step, but only the completed measured displacement is durable.

Each Step Completion is model-neutral:

```json
{
  "sequence": 3,
  "completedAt": "UTC timestamp",
  "linearDistance": {"value": 487.2, "unit": "millimetres"},
  "turn": {"value": 89.1, "unit": "degrees"}
}
```

The registry defines signs, units, measurement validity, and whether a completion is required before later movement. Route reconstruction receives only:

```text
session-relative zero Departure Point
+ ordered durable Step Completions with measured linear distance and turn
+ active registry policy
```

Temporary encoder samples, device poses, sampled paths, and derived geometry are not stored and cannot become recovery dependencies.

### Operational persistence whitelist

Per-movement durable operational writes are limited to:

1. Movement Session creation and state transitions;
2. the session-relative zero Departure Point for route-based movement;
3. required ordered Step Completions with measured linear distance and measured turn;
4. the first Absolute Return Deadline;
5. one Missed Return Alert, including local-signal and cloud-delivery state; and
6. a Battery Reading or Guard Reading only when it caused movement refusal or a Stop Effect.

Routine battery and guard readings, successful immediate guard checks, retry timers, transient measurement baselines, derived return operations, and harmless device status remain in memory. Owner-facing current status may be reported without turning each reading into a durable local event.

A failed required write leaves the preceding snapshot authoritative. If movement may still be active, Safe Stop runs and propulsion remains frozen until the required state commits. Guard and battery conditions that require immediate stopping follow stop-first ordering rather than write-first ordering.

## State and Effect Ordering

### State machine

```mermaid
stateDiagram-v2
    [*] --> Admission
    Admission --> Refused: readiness / battery / persistence failure
    Admission --> MovingSelf: session committed, no route state
    Admission --> MovingRoute: session + zero Departure Point committed

    MovingSelf --> ReturnInProgress: movement_ended / idle / battery
    MovingRoute --> ReturnInProgress: movement_ended / idle / battery
    MovingSelf --> ReturnInProgress: restart after Safe Stop
    MovingRoute --> ReturnInProgress: restart after Safe Stop

    ReturnInProgress --> ReturnInProgress: bounded self-return retry
    ReturnInProgress --> ReturnInProgress: reconstructed guarded route effect
    ReturnInProgress --> Returned: valid Home Contact committed
    ReturnInProgress --> Alerted: blocked path after Stop Effect
    ReturnInProgress --> Alerted: Absolute Return Deadline reached
```

`Returned` and `Alerted` are terminal session phases. Alert delivery may remain pending after the session is `Alerted`.

### Admission sequence

1. Acquire the movement lock and reject a different active session.
2. Require the valid local policy, settings, Driver match, compatible return capability, and passed semantic validation.
3. Obtain a fresh Battery Reading within the registry response time.
4. If unavailable, invalid, or below the active floor, commit the causal refusal reading before reporting; request no propulsion.
5. Create one session and bind it to the action and sibling modules.
6. For route-based movement, add the session-relative zero Departure Point. For self-returning movement, leave route fields absent.
7. Atomically commit the admitted session before returning its ID.
8. The caller may then request the first effect through `authorize_effect`.

### Step and transition barriers

A sibling movement module calls `append_step_completion` after Stop Effect succeeds for every completed bounded step, including the final step. Each completion must commit before later propulsion. The final completion also commits before `movement_ended`, so route return sees the complete measured outward sequence.

Nonterminal state changes use `append_state_transition` and commit before dependent propulsion. Completion, failure, hard limit, and other terminal movement causes use `movement_ended`, which commits the final transition into return.

### Return transition and idle timing

Completion, failure, or the existing hard time limit calls `movement_ended`. A local timer also enters return when the active Idle Timeout expires while away from Home. Detection occurs within Maximum Idle Detection Delay, and the first return Propulsive Movement Effect is requested within Maximum Return Start Delay after detection.

The first return transition atomically saves:

- `Return_In_Progress` and its reason;
- first return-transition time; and
- `Absolute_Return_Deadline = first return-transition time + active return-deadline value`.

This commits before return propulsion. Repeated causes, settings changes, retries, and restarts never replace the deadline. While returning, non-return propulsion is rejected.

### Restart recovery

On startup, the Local Device Agent loads the active Movement Session. If incomplete:

1. invoke Safe Stop as the next Movement Effect;
2. perform no durable write before that Stop Effect;
3. enter or resume `Return_In_Progress`;
4. retain the saved Absolute Return Deadline, creating it only if this is the first return transition; and
5. continue the selected return strategy from durable session state.

If required policy or session state is invalid, the agent remains stopped and blocked. It never replaces corrupt initialized state with defaults.

## Return Strategies

### Self-returning movement

The supervisor issues the registry-declared model return command while Home Contact is unconfirmed. It retries only within the registry-defined count, interval, and return bounds. The retry interval is a declared away-from-Home idle wait, so its Model Ceiling must be strictly shorter than Sleep Unavailability Time.

A command acknowledgment, operation end, or generic charging status is not Home Contact. The session stays in return until valid Home evidence is committed, a Blocked Return Path is established, or the Absolute Return Deadline is reached.

### Route-based movement

At admission, the supervisor saves only the session-relative zero Departure Point. During outward movement, sibling modules append each required ordered Step Completion after stopping and measuring the step.

At first return and after interruption or restart, the Driver derives the next return operation from only the zero origin, ordered durable measured distance/turn completions, and policy. A typical implementation reverses completion order and inverts the measured transformations, but the mechanism remains model-specific. Every resulting operation stays within registry movement bounds and directional guard rules.

Changed 2026-11-24: a Driver may hand the return to the Device Model's own return command from wherever the Body is, as one `self_return` operation, after checking that the route facts can be read. The supervisor then resends it on the self-return retry count and interval. The Roomba 960 Driver does this (see First Implementation).

If completions are missing, malformed, out of order, use incompatible units, or cannot produce a permitted guarded operation, the Driver does not guess. When no permitted return propulsion can proceed, the supervisor performs Stop Effect, commits the causal state, and creates the one Missed Return Alert immediately afterward.

## Battery and Guard Supervision

### Battery

Admission always uses a fresh Battery Reading. While away from Home, the agent polls within registry intervals and keeps routine results in memory. A low, invalid, late, or unavailable reading during non-return movement causes a durable transition to return before another propulsion effect.

Changed 2026-11-24 (Requirement 2.10): a late, unavailable or invalid reading, at admission, at a continuation's admission or while polling, is read once more (`_checked_battery`) before it refuses or stops anything, and the second reading decides. A reading below the floor is not read again.

When registry policy requires an immediate battery stop, order is:

```text
Battery failure detected
  -> Stop Effect
  -> durable causal Battery Reading and state transition
```

### Directional guards

Before every Propulsive Movement Effect, all guards required for its direction are obtained and evaluated under registry response, freshness, identity, and classification rules. The optional final `guard_check` in `authorize_effect` closes the race between an earlier check and the effect by running under the movement lock immediately before Driver execution.

A safe reading authorizes only the pending bounded effect and remains in memory. On any unavailable, invalid, late, stale, mismatched, or unsafe required reading:

```text
Guard failure detected
  -> mark propulsion unavailable in memory under the movement lock
  -> Stop Effect is the next Movement Effect
  -> no intervening durable write or propulsion
  -> save causal Guard Reading and resulting transition
```

A later safe reading cannot erase the causal record or revive a terminal sequence. A Blocked Return Path permits no later return propulsion and creates the one alert after Stop Effect.

Changed 2026-11-24 (Requirement 3.15): a guard stop on the way out leaves the session moving with `guardStopped` set rather than entering return; see `record_guard_stop`.

## Home Contact and Missed Return Alerts

### Home confirmation

Possible Home Contact is accepted only when it:

- came from the active session's Driver after the relevant return request;
- identifies the current Body and Movement Session;
- uses the registry-declared method; and
- satisfies registry validity, freshness, and timing rules.

Valid evidence and the `returned` transition commit atomically. An operation ending without valid evidence leaves the session in `Return_In_Progress`.

### Alert creation

One alert is keyed by Movement Session ID and created either:

- immediately after Stop Effect establishes a Blocked Return Path; or
- when Home Contact remains unconfirmed at the Absolute Return Deadline.

Repeated ticks, repeated blocked reports, restarts, and races resolve to the same alert. The alert and associated session transition commit before local signaling or cloud delivery.

```json
{
  "alertId": "return-alert:<movement-session-id>",
  "movementSessionId": "uuid",
  "reason": "blocked_return_path | return_deadline_reached",
  "absoluteReturnDeadline": "UTC timestamp",
  "returnStatus": "blocked | deadline_reached",
  "homeStatus": "unconfirmed",
  "createdAt": "UTC timestamp",
  "localSignal": {
    "patternId": "registry pattern",
    "declaredOutputs": ["sound", "lights"],
    "reservedRepetitions": 0,
    "cap": "registry value",
    "lastAttemptAt": null
  },
  "cloudDelivery": {
    "status": "pending",
    "attempts": 0,
    "nextAttemptAt": "UTC timestamp",
    "acknowledgedAt": null
  }
}
```

### Restart-capped local signal

The registry declares the pattern, available outputs, and cumulative repetition cap. Before each repetition, the supervisor atomically reserves one repetition in the durable alert, then asks the Driver to play it. A crash may omit a reserved repetition but can never exceed the cap across restarts. Both declared outputs are used when both are available; a sound-only or lights-only model uses its sole declared output.

### Durable idempotent cloud delivery

The agent sends the alert through the existing authenticated controller Observation endpoint as `local.safety.return-alert`, using `return-alert:<movement-session-id>` as the stable idempotency key. Alert delivery does not use the bounded, droppable `ObservationSender` queue.

A transport error, timeout, non-success response, or lost response leaves the same alert pending. Retries preserve identity and factual contents and follow registry timing. After service acknowledgment, the agent atomically records acknowledgment and stops only after that write succeeds. Restart resumes the same pending alert. The service commits before returning success and deduplicates equivalent deliveries; conflicting key reuse is rejected.

## Cloud API, PostgreSQL, and World Page

### Narrow API additions

```text
PATCH /api/worlds/:worldId/devices/:deviceId/return-policy
GET   /api/controller/return-policy
PUT   /api/controller/return-policy/status
POST  /api/controller/observations              existing alert delivery
```

The owner route accepts only registry-exposed setting names, finite values, declared units, and a bounded request ID. It verifies ownership under the existing World/RLS boundary. Server validation improves feedback, but the Local Device Agent remains authoritative.

The controller can read requests and write status only for its paired device. Existing controller authentication and Provider binding remain the trust boundary.

### PostgreSQL representation

Use bounded request/status JSON on the installed device or an equivalent one-row-per-device table:

```text
return_policy_request       latest owner request and server revision
return_policy_status        latest device-reported policy/session/alert status
return_policy_reported_at   device report time
```

Status contains no credentials, local paths, raw sensor history, raw route counters, or derived route geometry. The immutable alert arrives as an Observation, reusing existing provenance, timestamping, idempotency, RLS, and World projection behavior.

### Reported status

```ts
type ReportedReturnStatus = Readonly<{
  policyState: "ready" | "blocked";
  policyFailure: string | null;
  validation: Readonly<{
    state: "passed" | "required" | "failed";
    checkedAt: string | null;
    limitations: readonly string[];
  }>;
  values: readonly Readonly<{
    name: string;
    unit: string;
    safeMinimum: number;
    modelDefault: number;
    modelCeiling: number;
    activeValue: number;
  }>[];
  movement: Readonly<{
    movementSessionId: string;
    phase: "admitted" | "moving" | "return_in_progress" | "returned" | "alerted";
    returnKind: "self_returning" | "route_based";
    returnReason: string | null;
    homeStatus: "unknown" | "away" | "confirmed";
    absoluteReturnDeadline: string | null;
  }> | null;
  alert: Readonly<{
    alertId: string;
    reason: string;
    absoluteReturnDeadline: string;
    homeStatus: string;
    localSignalStatus: string;
    cloudDeliveryStatus: "pending" | "acknowledged";
  }> | null;
  reportedAt: string;
}>;
```

### World page

The Body card includes a **Return safety** section showing:

- every owner-adjustable Safe Minimum, Model Default, Model Ceiling, active value, unit, and device report time;
- pending owner requests separately from active device values;
- validation and local-policy readiness;
- current movement, return, and Home status; and
- the immutable deadline while returning.

An active Missed Return Alert appears before movement controls. It uses `role="alert"` or equivalent semantics and text independent of color. It names the Body, reason, Absolute Return Deadline, Home status, local-signal status, and cloud-delivery status.

An alert resolves itself (Requirement 4.13). Once Animates has acknowledged it, and while no Movement Session is out, the supervisor checks Home Contact at most once a minute, waking the Driver's link first. Valid Home Contact moves the alert from `pendingAlerts` to a short `resolvedAlerts` record (the last 10, each with its resolution time and `resolvedBy: "home_contact"`). The board's next status report then carries no alert, so the card clears. An unacknowledged alert stays active even at Home, because Animates must hear of it first.

## First Implementation: Roomba 960

The Roomba 960 is the first registry entry and Driver, not platform policy. The fixture and supervised validation use `docs/devices/roomba-960-usb-open-interface.md`.

### Complete approved proof values

The first Device Model Registry Entry is fully specified. Its owner-adjustable descriptors are:

| Registry value | Unit | Safe Minimum | Model Default | Model Ceiling |
|---|---|---:|---:|---:|
| Battery floor | percent | 20 | 30 | 80 |
| Idle Timeout | seconds | 10 | 120 | 180 |
| Return deadline | seconds | 120 | 300 | 300 |

Changed 2026-11-24: the Idle Timeout was 10/60/120 and the return-deadline ceiling 300. A Mate's next move after each look takes two model calls, often 20 to 90 seconds; Seek Dock from about 1.2 m took 23 seconds, and a larger home may take minutes.

Its fixed, non-owner-adjustable descriptors use equal Safe Minimum, Model Default, and Model Ceiling values:

| Fixed registry value | Unit | Safe Minimum | Model Default | Model Ceiling |
|---|---|---:|---:|---:|
| Battery-reading response time | milliseconds | 500 | 500 | 500 |
| Battery polling interval while away from Home | seconds | 10 | 10 | 10 |
| Guard-reading response time | milliseconds | 50 | 50 | 50 |
| Self-return retry count | retries | 3 | 3 | 3 |
| Self-return retry interval | seconds | 30 | 30 | 30 |
| Local-alert repetition cap | repetitions | 3 | 3 | 3 |
| Gap between local-alert repetitions | seconds | 20 | 20 | 20 |

The proof also fixes these model timing values:

| Timing rule | Value |
|---|---:|
| Sleep Unavailability Time | 300 seconds |
| Maximum Idle Detection Delay | 5 seconds |
| Maximum Return Start Delay | 5 seconds |
| Guard freshness | 100 milliseconds |
| Moving guard monitoring interval | 50 milliseconds |

The cloud alert delivery schedule is also fixed. After the Missed Return Alert has been created and durably saved, cloud delivery begins. A failed delivery is retried after 10 seconds, 30 seconds, and 60 seconds, then every 300 seconds without an attempt cap until acknowledgment. Cloud delivery starts after missed-return alert creation and is not a physical away-from-Home movement wait, so its recurring 300-second interval is not part of the strict sleep-unavailability bound.

The Requirement 1.6 invariant is:

```text
Idle Timeout Model Ceiling
+ Maximum Idle Detection Delay
+ Maximum Return Start Delay
= 180 s + 5 s + 5 s
= 190 s < 300 s Sleep Unavailability Time
```

The fixed time descriptors are also bounded against Sleep Unavailability Time:

```text
Battery-reading response time:             500 ms = 0.5 s < 300 s
Battery polling interval away from Home:                 10 s < 300 s
Guard-reading response time:                 50 ms = 0.05 s < 300 s
Self-return retry interval:                                30 s < 300 s
Gap between local-alert repetitions:                       20 s < 300 s
```

The self-return retry schedule fits within the fixed Return Deadline:

```text
3 retries × 30 s = 90 s < 300 s Return Deadline
```

Every declared physical away-from-Home idle-wait ceiling is checked independently against 300 seconds. The self-return retry interval is 30 seconds and therefore passes this strict rule. The same rule automatically applies to any later physical away-from-Home idle wait added to the model. The complete owner-adjustable descriptors, fixed descriptors, timing rules, retry schedules, methods, guards, and Home evidence above make the first registry entry ready for Movement Return Validation without any unapproved numeric values.

### Verified Driver mechanisms

The first Driver uses:

- `/dev/ttyACM0`, 115200 baud 8N1 Open Interface over USB;
- Start/Passive for sensor access and Safe mode for direct movement;
- Drive Direct opcode 145 for bounded wheel movement;
- encoder packets 43 and 44 at 0.4446 mm per tick and the measured 235 mm wheelbase for transient step measurement;
- Seek Dock opcode 143 and the existing local Wi-Fi dock command as declared return methods; since 2026-11-24, Seek Dock is also how direct-drive route return gets home (below);
- infrared packets 17 and 53 for dock visibility;
- charging-sources packet 34 home-base bit for Home Contact;
- front bumper, light-bumper, wheel-drop, and front-cliff sensors as forward guards;
- bumper, wheel-drop and front-cliff sensors, without the light bumper, as the `turn` guard for turning in place (added 2026-11-24; the manifest maps left and right to `turn`, Driver revision `roomba-960-oi-2`);
- rear floor packets 60 and 61 as reverse drop guards, without claiming rear obstacle detection;
- songs opcode 140/141 and LEDs opcode 139 for the local alert signal; and
- zero wheel speed plus model stop behavior for Stop Effects.

Encoder values may initialize transient per-step measurement state. They are not the Departure Point and are not durable route facts. Direct-drive route return checks the session-relative zero origin plus ordered measured linear-distance/turn Step Completions, then hands the way home to Seek Dock.

Changed 2026-11-24: `reconstruct_return` no longer drives the measured route back (the forward-first planner and `DOCK_APPROACH_MM` are gone). In supervised tests that day, the route was stopped when the light bumper saw the dock, a wall or a cable, and a turn stopped part-way was missing from the route, so the Body ended beside the dock. Seek Dock docked every time: sent in Safe mode from 20 cm facing away (49 s), from about 1.2 m with the dock out of sight (23 s), and resent mid-dock (35 s). So from anywhere the Driver plans one `self_return` operation, and the fixed retries (3 × 30 s) resend it. The registry's return method id stays `drive_direct_return` (route-based). Wi-Fi cleaning may use the self-returning strategy and stores no route state. Packet 34 remains the required physical Home evidence for both.

The Driver fails closed if the Roomba drops from Safe to Passive, a required sensor is unavailable, route facts are insufficient, or a guarded operation cannot proceed. It never uses Full mode to defeat cliff or wheel-drop protection.

Movement Return Validation runs on the exact Roomba, Driver behavior, return capability, and registry policy initially and after each semantically relevant change. Logging, UI, character, metadata, or unrelated revision changes retain the prior result. Validation never rewrites proof values or ceilings.

## Error Handling

| Failure | Required behavior |
|---|---|
| Registry entry missing or invalid | Permit only Safe Stop; show the blocked section. |
| R1.6 aggregate timing fails | Reject the policy snapshot. |
| Any away-from-Home idle-wait ceiling reaches/exceeds sleep time | Reject the policy snapshot and identify the wait, including self-return retry when applicable. |
| Driver/model/return mismatch | Admit no movement; show validation required or failed. |
| Relevant movement/return change | Require a new matching validation result. |
| Irrelevant change | Retain the passed semantic validation result. |
| Invalid owner setting | Keep the last accepted value and report range, default, active value, unit, and relation. |
| Policy update cannot persist | Keep the complete prior policy snapshot. |
| Cloud unavailable | Continue local admission, return, deadline, signal, and alert behavior. |
| Admission battery unavailable/invalid/low | Persist the causal reading before refusal; request no propulsion. |
| Session creation fails | Request no propulsion. |
| Route zero origin cannot persist | Request no propulsion; create no substitute route state. |
| Required completion cannot persist | Safe Stop if needed; block later propulsion. |
| Routine battery/guard read is safe | Keep it in memory only. |
| Transition/deadline write fails | Safe Stop and freeze propulsion. |
| Restart with incomplete session | Safe Stop as the next effect before any write; resume the original deadline. |
| Immediate or active guard fails | Stop next with no intervening write; then persist the causal reading and transition. |
| Guard establishes blocked return | Stop, persist the unique alert, and permit no later return propulsion. |
| Battery requires immediate stop | Stop before persisting the causal battery reading and transition. |
| Self-return command ends without Home evidence | Stay in return and retry within registry policy. |
| Route completions are missing or invalid | Do not guess; stop and classify blocked when no permitted operation remains. |
| Possible Home evidence is invalid or belongs to another session | Ignore it as completion evidence. |
| Home Contact commit fails | Remain in return. |
| Deadline arrives without Home Contact | Persist one alert and alerted transition before signaling or delivery. |
| Local signal fails | Retain the reserved count and never exceed the cap. |
| Alert delivery fails or its response is lost | Retain and retry the same alert identity and contents. |
| Acknowledgment cannot persist locally | Keep pending and redeliver safely. |
| Initialized local state is corrupt | Do not reset to defaults; Safe Stop and block. |

No error path treats a sent movement/return command, completed sequence, Wi-Fi phase, operation acknowledgment, or cloud acknowledgment as physical Home Contact.

## Correctness Properties

*A property is a behavior that must hold across all valid generated executions. These properties cover pure policy and state-machine logic. UI rendering, PostgreSQL wiring, real Driver I/O, and service deduplication also require focused example and integration tests.*

The property reflection consolidates acceptance criteria that exercise one invariant: registry structure and both sleep bounds form one policy-validity property; settings resolution forms one atomic selection property; semantic readiness forms one change-sensitive lifecycle property; offline and corrupt-state handling form one local-authority property; admission and strategy preparation form one session property; persistence minimization and barriers form one operational-write property; all return causes and recovery share one immutable-deadline property; return strategies share one durable-input separation property; battery and guard behavior share one stop-first supervision property; Home evidence and alert creation share one terminal-state property; local signaling and cloud retry remain separate because they have different durable counters and completion conditions. Service deduplication and World-page criteria remain integration/example tests.

### Property 1: Registry policy is complete and satisfies every sleep bound

For any Device Model Registry Entry, validation succeeds only when every required method, Home rule, guard, battery rule, timing rule, signal, relation, and Registry Value Definition is present; every value uses one unit and finite `Safe Minimum <= Model Default <= Model Ceiling`; the Idle Timeout ceiling plus both maximum delays is strictly below Sleep Unavailability Time; and every declared away-from-Home idle-wait ceiling, including the self-return retry interval, is independently strictly below Sleep Unavailability Time.

**Validates: Requirements 1.1, 1.2, 1.6, 1.7**

### Property 2: Owner setting resolution is bounded, defaulted, and atomic

For any valid registry policy, owner selections, last accepted settings, and persistence result, every finite same-unit inclusive-range selection satisfying all relations becomes active only after the complete snapshot commits, every absent selection resolves to Model Default, and every invalid or unpersisted selection preserves the last accepted value and reports the range, default, active value, unit, and violated relations.

**Validates: Requirements 1.3, 1.4, 1.5**

### Property 3: Readiness follows semantic movement and return changes only

For any registry policy, Driver manifest, return capability, validation result, and change set, admission readiness requires a valid mutually compatible combination and a passed result for its semantic key; every movement- or return-affecting change requires a new passing result, while every unrelated change preserves the existing result and no validation evidence changes a fixed registry ceiling.

**Validates: Requirements 1.8, 1.9, 1.10**

### Property 4: Local authority is connectivity-independent and fail-closed

For any connectivity state, local policy snapshot, Model Settings, and requested Movement Effect, the Local Device Agent makes the same policy decision online and offline, and missing or invalid required local state permits only Safe Stop until valid state is restored.

**Validates: Requirements 1.11, 1.12**

### Property 5: Admission creates one strategy-correct shared session before propulsion

For any movement request, Battery Reading result and timing, persistence schedule, and selected return strategy, no first Propulsive Movement Effect occurs unless a timely valid battery at or above the active floor has been obtained and exactly one shared Movement Session has committed; a route-based session also commits a session-relative zero Departure Point containing no raw counter state, a self-returning session stores no route state, and every battery refusal commits its causal reading before it is reported.

**Validates: Requirements 2.1, 2.2, 2.3, 2.4, 2.5**

### Property 6: Operational persistence is minimal and ordered

For any active session and sequence of routine readings, measured completions, state changes, and later effects, routine noncausal Battery Readings and Guard Readings cause no durable operational write; each required ordered Step Completion contains measured linear distance and measured turn and commits before dependent propulsion; and each state transition commits before subsequent propulsion.

**Validates: Requirements 2.6, 2.7, 2.8, 2.9**

### Property 7: Every return cause commits one immutable deadline and restart stops first

For any admitted movement, completion, failure, hard-limit, idle-expiry, runtime battery event, repeated cause, interruption, and restart schedule, the session durably enters `Return_In_Progress`; idle detection and first return propulsion respect their maximum delays; the first return transition commits exactly one Absolute Return Deadline before return propulsion; repeated causes and restarts retain it; non-return propulsion is rejected while returning; and restart recovery makes Safe Stop the next Movement Effect before any durable write.

**Validates: Requirements 3.1, 3.2, 3.3, 3.4, 3.7, 3.9**

### Property 8: Each return strategy uses only its declared durable inputs and bounds

For any valid return session, a self-returning strategy issues and retries only its model return command within registry count, timing, and bounds without route state, while a route-based strategy reconstructs equivalent bounded guarded return work before and after restart from only the session-relative zero Departure Point and ordered durable Step Completions containing measured linear distance and turn.

**Validates: Requirements 3.5, 3.6**

### Property 9: Battery and guard supervision stops before causal persistence

For any away-from-Home session, direction, battery/guard policy, timed reading sequence, and pending effect, battery polling remains within registry intervals; every required directional guard is evaluated before propulsion, including an optional final check immediately before the effect under the movement lock; any stop-causing battery or guard result makes Stop Effect the next Movement Effect with no intervening durable write or propulsion; causal data and state commit only afterward; and a Blocked Return Path permits no later return propulsion and creates one alert immediately after Stop Effect.

**Validates: Requirements 3.8, 3.10, 3.11, 3.12, 3.13, 3.14**

### Property 10: Home completion and missed-return alerting are evidence-based and unique

For any active session, possible Home evidence, return-operation outcome, clock sequence, blocked-path event, persistence schedule, and repeated creation attempts, only active-session evidence satisfying the registry Home rule can commit `returned`; otherwise return remains active until valid Home Contact, blocked path, or deadline, and every blocked-path or deadline trigger maps to exactly one durable Missed Return Alert and associated transition before cloud delivery.

**Validates: Requirements 4.1, 4.2, 4.3, 4.4, 4.5**

### Property 11: The local alert signal never exceeds its restart-safe cap

For any model-declared sound/light availability, signal pattern, repetition cap, Driver outcome sequence, and number of Local Device Agent restarts, each attempted repetition uses every declared available output or the sole declared output, and cumulative durable reservations never exceed the cap.

**Validates: Requirements 4.6, 4.7, 4.8**

### Property 12: Alert retries preserve identity until acknowledgment is durable

For any Missed Return Alert and finite sequence of connectivity failures, timeouts, non-success responses, lost responses, acknowledgment-write failures, and restarts, every retry uses the same durable alert identity and factual contents within registry timing, restart resumes that same alert, and retries end only after service acknowledgment is durably recorded locally.

**Validates: Requirements 4.9, 4.10, 4.11**

## Testing Strategy

Testing combines focused examples, property tests with at least 100 generated cases per property, PostgreSQL/API integration, fake-Driver state-machine integration, component tests, and supervised exact-device checks. Generated tests never operate physical hardware or paid services.

Each property test includes:

```text
Feature: safe-return-home, Property {number}: {property title}
```

### Property tests

Generate complete/incomplete registry entries, finite/nonfinite bounds, units, relations, named away-from-Home waits, valid and invalid owner selections, semantic relevant/irrelevant changes, online/offline states, malformed snapshots, battery/guard timing boundaries, persistence failures, both return strategies, ordered completions, repeated return causes, restarts, Home evidence, alert races, output manifests, and delivery failure prefixes.

Use a fake monotonic/wall clock, fake Driver, atomic-store fake, and reference reducer. Compare committed state and effect/write order rather than sleeping.

### Unit and contract tests

Cover:

- the complete approved Roomba proof table and `180 + 5 + 5 < 300`;
- rejection when any declared away-from-Home idle-wait ceiling reaches 300 seconds;
- strict registry diagnostics and atomic settings retention;
- six-method `ReturnSupervisor` sibling contract;
- optional guard execution immediately before effect under the lock;
- session-relative zero Departure Point serialization with no raw counter fields;
- route reconstruction from zero plus ordered measured completions only; for the Roomba 960, Seek Dock from anywhere, resent on the fixed retries, and no plan from unreadable route facts;
- a late or unavailable battery reading read once more before it refuses or stops anything;
- self-returning sessions with absent route fields;
- one guard failure proving Stop Effect precedes the first write;
- one blocked-path alert and one deadline alert;
- sound-only, lights-only, and combined signal examples; and
- stable alert identity and serialization.

### API and database integration tests

With migrations applied to a throwaway PostgreSQL database and `POSTGRES_TEST_DATABASE_URL` set, verify owner/controller scope, RLS, atomic request/status projection, and service alert deduplication. Deliver the same alert several times and verify one Observation and acknowledgment; reject conflicting reuse of its idempotency key.

### Sibling and recovery integration tests

Run the real `ReturnSupervisor`, atomic store, existing `ActionRunner`, and sibling bounded executor against fake Drivers. Cover one shared session, no direct session writes, every completion barrier including the final step, direct `movement_ended`, return transition before return propulsion, restart after every persistence barrier, Safe Stop as the first restart effect, both return strategies, routine readings absent from storage, guard/battery stop-first ordering, blocked path, deadline, and delivery retry after response loss.

### Component tests

Render default and selected values, pending versus active values, policy readiness, movement/return/Home states, and the immutable deadline. Render an active alert before controls and assert programmatic alert semantics plus Body, reason, deadline, Home, signal, and delivery text.

### Supervised Roomba 960 validation

With manual stop access and bounded indoor conditions:

1. Confirm USB identity, 115200 baud, and fresh required battery, guard, encoder, infrared, and charging-source packets.
2. Confirm packet 34 home-base contact independently of Wi-Fi phase or command acknowledgment.
3. Confirm transient paired-encoder measurement produces valid linear-distance/turn Step Completions without persisting raw counters.
4. Confirm the stored Departure Point is the session-relative zero origin.
5. Confirm forward guards and rear floor guards stop before a deliberately delayed persistence operation.
6. Confirm Wi-Fi cleaning uses self-return with no route state.
7. Confirm a short direct-drive sequence returns after process reconstruction from zero plus ordered measured completions only.
8. Confirm direct-drive return hands the way home to Seek Dock from where the Body stopped, and that reverse steps claim no rear obstacle detection. (changed 2026-11-24: was forward-first retracing)
9. Remove cloud access and confirm local policy, deadlines, and return continue.
10. Restart during movement and confirm Safe Stop precedes every write and return resumes under the original deadline.
11. In a supervised blocked-dock setup, confirm one durable alert, capped sound/light signal, and idempotent delivery after connectivity returns.

Any failed mechanism keeps the affected movement/return combination unavailable. It does not modify registry values or select an undeclared fallback.

## Requirements Traceability

| Requirement | Design coverage | Primary validation |
|---|---|---|
| 1.1–1.2 | Registry schema and finite ordered value definitions | Property 1; schema tests |
| 1.3–1.5 | Owner resolution, defaults, atomic application, diagnostics | Property 2; settings tests |
| 1.6 | Aggregate Idle Timeout/detection/start bound | Property 1; proof fixture |
| 1.7 | Every away-from-Home idle wait, including self-return retry | Property 1; generated named-wait tests |
| 1.8–1.10 | Compatibility and semantic relevant-change validation | Property 3; change-set fixtures |
| 1.11–1.12 | Offline local authority and fail-closed state | Property 4; offline/recovery integration |
| 2.1–2.5 | Battery admission, one session, zero origin, strategy separation | Property 5; admission integration |
| 2.6–2.9 | In-memory routine readings and ordered persistence barriers | Property 6; effect/write trace tests |
| 3.1–3.4 | Return causes, timing, deadline, effect rejection | Property 7; fake-clock tests |
| 3.5–3.6 | Durable route inputs and bounded self-return retries | Property 8; restart round trips |
| 3.7 | Safe Stop before every restart write | Property 7; recovery integration |
| 3.8–3.14 | Battery/guard monitoring, immediate guard seam, stop-first ordering, blocked path | Property 9; Driver trace tests |
| 2.10, 3.15 | The one battery re-read; a guard stop on the way out blocks the sequence and leaves the choice to `movement_ended` (added 2026-11-24) | `test_return_supervisor.py`, `test_guard_supervision.py` |
| 4.1–4.5 | Home evidence, return retention, unique alert persistence | Property 10; race/idempotence tests |
| 4.6–4.8 | Model-declared local signal and restart-safe cap | Property 11; Driver fake and supervised check |
| 4.9–4.11 | Durable retry, acknowledgment, and restart | Property 12; transport state tests |
| 4.12 | Service deduplication and acknowledgment | PostgreSQL/API integration |
| 5.1 | Reported ranges, defaults, active values, units, report time | World component examples |
| 5.2 | Current movement, return, and Home status | World component examples |
| 5.3 | Prominent accessible alert before movement controls | Component/accessibility tests |

## Key Decisions and Risks

| Decision or risk | Choice | Consequence |
|---|---|---|
| Platform boundary | Registry owns policy, Driver owns mechanisms, supervisor owns local enforcement and session | New Device Models reuse one state machine without inheriting Roomba mechanisms. |
| Sibling interface | Exactly six public methods on one in-process `ReturnSupervisor` | Movement modules share one lock, session, store, and return transition. |
| Session ownership | Exactly one durable Movement Session per admitted movement | Sibling modules cannot fork recovery state. |
| Departure Point | Session-relative zero origin only | Raw counters and poses cannot become fragile restart dependencies. |
| Route durability | Ordered measured linear-distance/turn Step Completions only | Return reconstruction is minimal and restart-testable. |
| Terminal movement | `movement_ended` commits return and begins processing | No second terminal workflow or retry state exists between in-process modules. |
| Guard race | Optional final check runs immediately before effect under the movement lock | An earlier safe reading cannot authorize an effect after conditions change. |
| Reading durability | Routine battery/guard reads stay in memory | Lower write load while causal safety evidence remains reviewable. |
| Stop ordering | Guard and immediate-stop battery failures stop before recording | Storage latency cannot delay stopping. |
| Sleep validation | R1.6 aggregate bound plus independent bound for every away idle wait | New retry/wait settings cannot strand a sleeping Body by omission. |
| Validation scope | Semantic movement/return key only | Relevant changes are rechecked without unrelated outages. |
| Alert signaling | Persist reservation before each repetition | Restarts cannot exceed the cap, though a crash may skip a reserved repetition. |
| Alert transport | Existing idempotent Observation ingest | No new queue or cloud workflow is required. |
| Local storage | One atomic JSON snapshot | Fits the Pi; corruption blocks rather than resets. |

The main engineering risk is preserving one serialized effect order among the foundation deadline, sibling movement execution, guard monitoring, and return processing. One movement lock and the complete supervisor interface make that order explicit. The main physical risk is insufficient route evidence. The required response is a bounded Stop Effect, honest status, and a missed-return alert, never guessed navigation.
