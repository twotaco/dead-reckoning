# Implementation Plan: Safe Return Home

## Overview

This plan implements Safe Return Home as the single reusable local authority for Animates-initiated movement. The Python 3.7-compatible device agent owns one durable Movement Session, serializes every movement effect, supervises both self-returning and route-based return, confirms Home from model-valid evidence, and creates and delivers one missed-return alert when return is blocked or late. Cloud work is limited to registry and setting contracts, bounded request/status persistence, idempotent alert ingest, and the existing World device card.

Safe Return Home supplies the one authoritative `ReturnSupervisor`. Its sibling-facing API has exactly six operations: `admit`, `authorize_effect`, `append_step_completion`, `append_state_transition`, `record_guard_stop`, and `movement_ended`. Timer ticks, startup recovery, return advancement, Home checks, alert signaling, delivery retries, and status projection remain internal operations. There is no separate handoff record, API, queue, or state machine. Bounded Movement remains responsible for its own sequence validation and execution and is not duplicated here.

## Tasks

- [x] 1. Implement generic movement-and-return policy and local durable state
  - [x] 1.1 Add the generic registry schema, rule validator, and Roomba 960 policy fixture
    - Create reusable TypeScript movement/return policy contracts and strict validators for required methods, return strategies, Home evidence, directional guards, battery rules, timing rules, local alert outputs, retry rules, named values, units, and cross-value relations.
    - Enforce finite fixed `Safe Minimum <= Model Default <= Model Ceiling` definitions, compatible-unit relations, the aggregate Idle Timeout ceiling rule, and independent strict checks that every named away-from-Home idle-wait ceiling, including self-return retry intervals, is below Sleep Unavailability Time.
    - Encode the fully specified Roomba proof values exactly: battery floor `20/30/80 percent`, Idle Timeout `10/60/120 seconds`, return deadline `120/300/300 seconds`, battery-reading response time `500/500/500 milliseconds`, away-from-Home battery polling interval `10/10/10 seconds`, guard-reading response time `50/50/50 milliseconds`, self-return retry count `3/3/3 retries`, self-return retry interval `30/30/30 seconds`, local-alert repetition cap `3/3/3 repetitions`, local-alert repetition gap `20/20/20 seconds`, Sleep Unavailability Time `300 seconds`, Maximum Idle Detection Delay `5 seconds`, Maximum Return Start Delay `5 seconds`, guard freshness `100 milliseconds`, and moving guard monitoring `50 milliseconds`.
    - Encode cloud alert delivery retries separately as `10 seconds`, `30 seconds`, `60 seconds`, then every `300 seconds` without an attempt cap after the Missed Return Alert is durably created; this post-alert delivery schedule is not a physical away-from-Home movement wait.
    - Validate equal Safe Minimum, Model Default, and Model Ceiling for each fixed registry value; every physical away-from-Home wait strictly below `300 seconds`; `120 + 5 + 5 = 130 < 300`; and `3 × 30 = 90 < 300`. Mark the first registry entry fully specified when its complete approved methods, guards, Home evidence, values, and retry schedules pass validation.
    - _Requirements: 1.1, 1.2, 1.6, 1.7_

  - [x] 1.2 Implement Python policy parsing, owner-setting resolution, and semantic validation
    - Create `packages/device-agent/return_home.py` with strict versioned parsing for the validated registry snapshot and Python 3.7-compatible immutable value objects.
    - Resolve absent owner selections to Model Defaults; accept only finite, same-unit, inclusive-range values satisfying every relation; and preserve the complete last accepted snapshot with range, default, active value, unit, and relation diagnostics on rejection or persistence failure.
    - Calculate a semantic validation key from movement/return-relevant registry, Driver, and compatible-return manifests; require a matching passed result after initial setup or a relevant change while retaining it across unrelated changes.
    - Keep registry ceilings fixed and independent of exact-device calibration evidence, and make online and offline policy decisions from the same local snapshot.
    - _Requirements: 1.3-1.5, 1.8-1.12_

  - [x] 1.3 Implement the atomic local store and safety-state models
    - Add strict models for one active Movement Session, transitions, a route-based session-relative zero Departure Point, ordered measured Step Completions, causal battery/guard records, the immutable Absolute Return Deadline, terminal summaries, and one Missed Return Alert per session.
    - Persist one versioned JSON snapshot beside `ANIMATES_CONFIG` through mode-`0600` temporary files, file and directory `fsync`, and atomic replacement; update authoritative memory only after commit except for the stop-first in-memory propulsion block.
    - Reject corrupt or unknown initialized state without replacing it with defaults, expose only Safe Stop while required state is invalid, and store no raw encoder counts, sampled poses, derived waypoints, routine sensor history, or second local ledger.
    - _Requirements: 1.11, 1.12, 2.3-2.9, 3.3, 4.4-4.11_

  - [x]* 1.4 Write the property test for complete registry policy and sleep bounds
    - **Property 1: Registry policy is complete and satisfies every sleep bound**
    - Generate complete and incomplete policies, units, finite and nonfinite ranges, timing boundaries, and named away-from-Home waits; compare validation results and diagnostics with a small reference validator.
    - Run at least 100 generated cases and include the exact fully specified Roomba fixture: fixed descriptors have equal minimum/default/ceiling values, every physical wait is `< 300 seconds`, `120 + 5 + 5 = 130 < 300`, and `3 × 30 = 90 < 300`; verify the post-alert `10/30/60/then 300 seconds uncapped` cloud schedule is accepted as a non-physical-wait exception.
    - **Validates: Requirements 1.1, 1.2, 1.6, 1.7**

  - [x]* 1.5 Write the property test for bounded atomic owner settings
    - **Property 2: Owner setting resolution is bounded, defaulted, and atomic**
    - Generate absent, boundary, invalid-unit, nonfinite, out-of-range, relation-violating, and persistence-failing selections; verify defaults, last-accepted retention, and complete diagnostics.
    - Run at least 100 generated cases against a reference reducer.
    - **Validates: Requirements 1.3, 1.4, 1.5**

  - [x]* 1.6 Write the property test for semantic readiness changes
    - **Property 3: Readiness follows semantic movement and return changes only**
    - Generate registry, Driver, return-capability, validation-result, and relevant/unrelated change combinations; verify exact-key readiness and unchanged fixed ceilings.
    - Run at least 100 generated cases.
    - **Validates: Requirements 1.8, 1.9, 1.10**

  - [x]* 1.7 Write the property test for offline fail-closed local authority
    - **Property 4: Local authority is connectivity-independent and fail-closed**
    - Generate connectivity and valid, missing, corrupt, and unsupported local snapshots; verify identical online/offline decisions and Safe-Stop-only behavior for invalid required state.
    - Run at least 100 generated cases.
    - **Validates: Requirements 1.11, 1.12**

- [x] 2. Implement the authoritative Driver and ReturnSupervisor contracts
  - [x] 2.1 Add the model-neutral Driver protocol and shared effect value objects
    - Create `packages/device-agent/device_driver.py` with the model-neutral manifest, battery, directional-guard, effect, transient step-measurement, route-reconstruction, Home-evidence, and local-alert operations defined by the design.
    - Keep policy selection, session persistence, Home confirmation, and direct sibling access to raw movement out of the Driver; represent unavailable, invalid, late, and model-specific responses as factual values for supervisor evaluation.
    - _Requirements: 1.1, 1.8, 2.1, 3.5, 3.6, 3.10, 4.1, 4.6-4.8_

  - [x] 2.2 Implement the one six-operation ReturnSupervisor API
    - Implement the authoritative `ReturnSupervisor` in `return_home.py` with exactly these public sibling-facing operations: `admit`, `authorize_effect`, `append_step_completion`, `append_state_transition`, `record_guard_stop`, and `movement_ended`.
    - Own one re-entrant movement lock per Body and serialize admission, active-session selection, immediate guard evaluation, every Driver Movement Effect, persistence barriers, terminal marking, and return advancement under that authority.
    - Make `authorize_effect` accept the optional immediate guard callback and run it under the movement lock directly before the requested Driver effect with no intervening read, write, callback, or effect.
    - Keep timers, startup recovery, return advancement, Home checks, alert work, and status projection private; add no handoff operation, alternate wrapper, direct Driver movement seam, or sibling store writer.
    - _Requirements: 2.3, 2.8, 2.9, 3.4, 3.10-3.12_
    - Note: `movement_ended` commits `Return_In_Progress` and the one Absolute Return Deadline, then takes the first return step (task 3.1). An incomplete session found at startup blocks all propulsion until `recover_after_restart` runs.

  - [x] 2.3 Implement movement admission and strategy-correct session creation
    - In `admit`, require valid local policy/settings, a matching Driver, a compatible return capability, passed semantic validation, and a fresh Battery Reading returned within the fixed `500 milliseconds` response time at or above the active floor.
    - Commit a battery refusal's causal reading before reporting it; for accepted movement, create exactly one action-bound shared Movement Session before propulsion and return the existing session on an idempotent retry.
    - For route-based movement, commit the model-independent zero Departure Point before first propulsion; for self-returning movement, persist no Departure Point or route state.
    - Reject concurrent admission and all first propulsion when any required read or persistence barrier fails.
    - _Requirements: 2.1-2.5_

  - [x] 2.4 Implement ordered completion and transition persistence barriers
    - Make `append_step_completion` accept only the active session, exact next sequence, finite measured linear distance and turn, and registry units; make identical retries idempotent and conflicting sequence reuse invalid.
    - Make `append_state_transition` accept only allowed nonterminal transitions, preserve monotonic state, and treat identical retries idempotently.
    - Return from either operation only after durable commit, freeze later propulsion after a failed required write, and keep all routine battery and guard readings in memory unless they caused refusal or Stop Effect.
    - _Requirements: 2.6-2.9_

  - [x]* 2.5 Write the property test for admission and one shared session
    - **Property 5: Admission creates one strategy-correct shared session before propulsion**
    - Generate battery results at, below, and beyond the fixed `500 milliseconds` response boundary, readiness states, persistence failures, retries, and both strategies; verify refusal ordering, exactly one session, the route-only zero origin, and no propulsion before commit.
    - Run at least 100 generated cases with a fake Driver and effect/write trace.
    - **Validates: Requirements 2.1, 2.2, 2.3, 2.4, 2.5**

  - [x]* 2.6 Write the property test for minimal ordered operational persistence
    - **Property 6: Operational persistence is minimal and ordered**
    - Generate routine and causal readings, completions, transitions, retries, write failures, and later effects; verify the persistence whitelist and every completion/transition barrier.
    - Run at least 100 generated cases.
    - **Validates: Requirements 2.6, 2.7, 2.8, 2.9**

  - [x]* 2.7 Add focused contract and atomic-store tests
    - Assert that introspection exposes exactly the six sibling-facing methods and that no separate handoff, direct raw-movement, session-construction, or store-writing API exists.
    - Test atomic snapshot round trips, mode, initialization, corrupt/unknown schema refusal, failed replacement, session and alert idempotency, zero Departure Point serialization, and exclusion of prohibited route and routine-reading fields.
    - _Requirements: 1.12, 2.3-2.9, 3.4, 4.4, 4.12_

- [x] 3. Implement local return transitions, recovery, and both return strategies
  - [x] 3.1 Implement return causes, immutable deadlines, idle timing, and restart recovery
    - Make `movement_ended` idempotently commit `Return_In_Progress`, the first terminal reason/time, and one Absolute Return Deadline before beginning return in the same process; reject non-return propulsion while returning.
    - Add internal timer handling for completion, failure, existing hard limit, low/invalid/unavailable runtime battery, and Idle Timeout, respecting Maximum Idle Detection Delay and Maximum Return Start Delay.
    - Poll battery every fixed `10 seconds` while away from Home without persisting routine readings.
    - On startup with an incomplete session, invoke existing Safe Stop as the next Movement Effect before any durable write, then resume the saved return phase and original deadline; block rather than reset malformed recovery state.
    - _Requirements: 3.1-3.4, 3.7-3.9_

  - [x] 3.2 Implement bounded self-returning strategy supervision
    - Issue only the registry-declared model return command while Home remains unconfirmed, using exactly `3` retries at `30-second` intervals within the active return bounds; enforce `3 × 30 = 90 seconds < 300 seconds` Return Deadline.
    - Keep self-return independent of Departure Point and route records, preserve `Return_In_Progress` after command acknowledgment or operation end without valid Home Contact, and stop retrying only at Home, blocked path, or deadline.
    - _Requirements: 2.5, 3.6, 4.3_

  - [x] 3.3 Implement route-return reconstruction from durable measured facts
    - Ask the Driver to reconstruct each bounded guarded return operation from only the session-relative zero Departure Point, ordered durable Step Completions containing measured linear distance and turn, and active registry policy.
    - Reconstruct on first return and after restart, enforce active movement bounds and directional guards on every operation, and never persist or depend on raw counters, sampled poses, derived waypoints, or transient measurement baselines.
    - Stop without guessing when route facts are missing, malformed, out of order, use incompatible units, or cannot produce a permitted guarded operation; classify a blocked path when no permitted return propulsion remains.
    - _Requirements: 2.4, 2.8, 3.5, 3.13_
    - Note: the Local Device Agent drives timers and recovery through two module functions, `supervise(supervisor)` (call at least once a second; task 6.3 wires it) and `recover_after_restart(supervisor)` (once at startup); they are not sibling operations. Each route return operation names the registry guard it runs under (`guardDirection`, defaulting to its direction), so turn guards come from the Driver rather than platform code; an operation with no registry guard halts return. Return steps are saved as measured Step Completions like outward ones, so reconstruction after a restart starts from where the Body actually is.

  - [x]* 3.4 Write the property test for immutable return and stop-first recovery
    - **Property 7: Every return cause commits one immutable deadline and restart stops first**
    - Generate terminal causes, idle boundaries, fixed `10-second` away-from-Home battery polls, runtime battery events, repeated causes, persistence failures, interruptions, and restarts with fake clocks; verify timing bounds, deadline immutability, effect rejection, and Safe Stop as the first recovery effect.
    - Run at least 100 generated cases.
    - **Validates: Requirements 3.1, 3.2, 3.3, 3.4, 3.7, 3.9**

  - [x]* 3.5 Write the property test for strategy-specific durable inputs
    - **Property 8: Each return strategy uses only its declared durable inputs and bounds**
    - Generate strategy manifests, the exact `3` self-return retries at `30-second` intervals, ordered measured completions, restarts, malformed route facts, and bounded Driver operations; verify `3 × 30 = 90 < 300`, self-return has no route dependency, and route return uses only permitted durable inputs.
    - Run at least 100 generated cases.
    - **Validates: Requirements 3.5, 3.6**

  - [x]* 3.6 Add deterministic fake-Driver return and recovery tests
    - Exercise the real supervisor and atomic store with fake clocks and two fake model Drivers, one self-returning and one route-based.
    - Cover every return cause, exact idle-detection/start boundaries, fixed `10-second` away-from-Home battery polling, restart after each persistence barrier, Safe Stop before the first recovery write, immutable deadlines, non-return rejection, exactly `3` self-return retries at `30-second` intervals within the `300-second` deadline, route reconstruction, and malformed-route refusal.
    - Keep this as one focused state-machine integration suite and send no command to physical hardware.
    - _Requirements: 3.1-3.9_

- [x] 4. Implement battery and directional-guard stop-first supervision
  - [x] 4.1 Implement guarded effect authorization and causal-only safety persistence
    - Before each Propulsive Movement Effect, obtain every registry-required directional Guard Reading within the fixed `50 milliseconds` response time and evaluate identity, freshness, validity, and classification; use the optional immediate callback for the final check under the movement lock.
    - Keep safe routine guard and battery readings in memory. On a stop-causing guard or battery result, mark propulsion unavailable in memory, make Stop Effect the next Movement Effect, and perform no intervening durable write or propulsion.
    - After Stop Effect completes, fails, or times out, atomically save only the causal reading and resulting transition; make `record_guard_stop` idempotent and prevent later safe readings from reviving a terminal operation.
    - If a guard establishes Blocked Return Path, prohibit all later return propulsion and create the session's one alert immediately after Stop Effect.
    - _Requirements: 3.8, 3.10-3.14_
    - Note: a reading is safe only if it arrives within the guard response time, is available and valid, names the guard's direction, carries an `ageSeconds` within guard freshness, and lists none of the registry's `classification.stopConditions` among its `conditions`; a rule with no stop conditions fails closed. The supervisor reads the guards itself before every propulsion, then runs the sibling's optional final check. An unsafe guard while moving out ends the movement and starts return; an unsafe guard on return movement is a Blocked Return Path (stop, then save the cause, the alerted transition, and the one `return-alert:<session>` alert). Signalling and delivering that alert are tasks 5.2 and 5.3.

  - [x]* 4.2 Write the property test for stop-before-write supervision
    - **Property 9: Battery and guard supervision stops before causal persistence**
    - Generate fixed `10-second` battery polling schedules, guard results at, below, and beyond the fixed `50-millisecond` response boundary, guard classification outcomes, pending directions, immediate-guard races, stop outcomes, later safe readings, and blocked-path results.
    - Run at least 100 generated cases and assert the exact effect/write trace, routine-reading absence, terminal monotonicity, and one blocked-path alert.
    - **Validates: Requirements 3.8, 3.10, 3.11, 3.12, 3.13, 3.14**

  - [x]* 4.3 Add deterministic immediate-guard and stop-order tests
    - Use a blocking fake Driver and concurrent callers to prove the optional immediate guard runs directly before the effect while the movement lock excludes competing propulsion.
    - Cover Guard Readings at, below, and beyond the fixed `50-millisecond` response boundary, plus stale, unavailable, mismatched, invalid, and unsafe readings; cover Stop Effect success/failure/timeout, battery-caused stop, blocked return, and persistence failure after stopping.
    - Assert that the first post-failure durable write follows Stop Effect and no later reading restarts movement.
    - _Requirements: 3.10-3.14_

- [x] 5. Implement Home confirmation, missed-return alerts, and durable delivery
  - [x] 5.1 Implement evidence-based Home completion and unique alert creation
    - Accept Home Contact only when fresh Driver evidence names the active Body and Movement Session, follows the registry-declared method, and satisfies its validity and timing rules; atomically commit evidence and the returned transition.
    - Keep return active after command or route completion without valid evidence.
    - At a blocked path or Absolute Return Deadline, map every creation attempt to `return-alert:<movement-session-id>` and atomically commit one immutable Missed Return Alert plus the alerted transition before signaling or delivery.
    - _Requirements: 4.1-4.5_

  - [x] 5.2 Implement restart-capped local alert signaling
    - Read the pattern and available sound/light outputs from the registry entry, and enforce the fixed cumulative cap of `3` repetitions with a fixed `20-second` gap between repetitions.
    - Atomically reserve each repetition before asking the Driver to play it, use both declared outputs or the sole available output, and resume after restart without exceeding `3` total reserved repetitions across the initial execution and all restarts, even when a reserved attempt was interrupted.
    - _Requirements: 4.6-4.8_

  - [x] 5.3 Implement durable idempotent cloud alert delivery
    - Deliver the immutable alert directly through the existing authenticated controller Observation endpoint as `local.safety.return-alert`, with the stable alert ID as the idempotency key; do not use the bounded droppable telemetry queue or add a generalized outbox.
    - Preserve the same identity and factual contents across transport failures, timeouts, non-success responses, lost responses, and restarts; retry after exactly `10 seconds`, `30 seconds`, and `60 seconds`, then every `300 seconds` without an attempt cap until acknowledgment.
    - Treat this schedule as post-alert cloud delivery rather than a physical away-from-Home movement wait, so its recurring `300-second` interval is exempt from the strict `< 300 seconds` physical-wait validation.
    - Stop retries only after the service acknowledgment is durably written into the same local alert, and redeliver safely if that local write fails.
    - _Requirements: 4.9-4.12_
    - Note: the registry declares no Home-contact timing, so Home evidence is bounded by the battery-read response time (`500 milliseconds`) for both the read and the evidence's `ageSeconds`; add a dedicated registry value if a model needs a different bound. The supervisor takes an injected `alert_sender`; `controller_alert_sender(post)` builds it from the agent's authenticated POST helper, and task 6.3 wires it. The retry schedule counts attempts whose result was saved, so after an acknowledgment that could not be saved, retries run sooner (the service de-duplicates). Server-side de-duplication and the alert's Observation type are task 8.3.

  - [x]* 5.4 Write the property test for evidence-based unique terminal state
    - **Property 10: Home completion and missed-return alerting are evidence-based and unique**
    - Generate active/foreign/stale Home evidence, return outcomes, blocked events, deadline boundaries, repeated triggers, and persistence failures; verify only valid evidence returns and every alert trigger resolves to one pre-delivery durable alert.
    - Run at least 100 generated cases.
    - **Validates: Requirements 4.1, 4.2, 4.3, 4.4, 4.5**

  - [x]* 5.5 Write the property test for the restart-safe local signal cap
    - **Property 11: The local alert signal never exceeds its restart-safe cap**
    - Generate sound-only, lights-only, combined-output, Driver-failure, interrupted `20-second` gap, crash, and restart schedules; verify output selection, the exact gap, and no more than `3` cumulative durable reservations across the initial execution and all restarts.
    - Run at least 100 generated cases.
    - **Validates: Requirements 4.6, 4.7, 4.8**

  - [x]* 5.6 Write the property test for stable alert delivery
    - **Property 12: Alert retries preserve identity until acknowledgment is durable**
    - Generate finite failure prefixes including offline transport, timeout, response loss, non-success, restart, and acknowledgment-write failure; verify stable contents, retries after exactly `10`, `30`, and `60 seconds` then every `300 seconds` without an attempt cap, restart resumption, and durable acknowledgment as the only completion condition.
    - Verify the `300-second` recurring cloud interval begins only after durable alert creation and is not rejected as a physical away-from-Home wait.
    - Run at least 100 generated cases.
    - **Validates: Requirements 4.9, 4.10, 4.11**

  - [x]* 5.7 Add deterministic Home, signal, and delivery tests
    - Cover active versus foreign Home evidence, command completion without contact, deadline and blocked-path races, one alert across restart, sound-only/lights-only/combined output declarations, exactly `3` signal reservations separated by `20 seconds`, response loss after service commit, and failed acknowledgment persistence.
    - Assert alert persistence precedes signaling and delivery, stable idempotency survives retries after `10`, `30`, and `60 seconds` then every `300 seconds` without a cap, the recurring cloud interval is treated as post-alert delivery rather than a physical wait, and safety delivery never enters `ObservationSender`.
    - _Requirements: 4.1-4.12_

- [x] 6. Implement the first Roomba 960 Driver and local-agent integration
  - [x] 6.1 Implement the Roomba 960 Open Interface transport and Driver mechanisms
    - Create `packages/device-agent/roomba_960_driver.py` with one shared `/dev/ttyACM0` Open Interface connection at 115200 baud 8N1, strict response lengths, timeouts, and factual unavailable/invalid results.
    - Implement Start/Passive sensor access, Safe-mode Drive Direct, zero-wheel Stop Effect, Seek Dock, battery reads with the fixed `500-millisecond` response limit, paired encoder measurement, infrared dock visibility, charging-sources Home evidence, directional guard reads with the fixed `50-millisecond` response limit, songs, and LEDs according to the active registry policy.
    - Use packet 34's home-base bit as Home Contact; never treat Wi-Fi `charge`, a dock command acknowledgment, command completion, or generic charging state as Home evidence.
    - Fail closed on unexpected Passive mode, malformed or missing required packets, implausible measurement, or unsupported policy, and never use Full mode to bypass built-in protection.
    - _Requirements: 1.8, 2.1, 3.5, 3.6, 3.10, 4.1, 4.6-4.8_

  - [x] 6.2 Implement Roomba route measurement, directional guards, and return operations
    - Convert transient paired encoder samples into measured linear distance and turn using the accepted model scale and wheelbase, but return only model-neutral Step Completions for persistence.
    - Apply front bumper, light-bumper, wheel-drop, and front-cliff guards to forward operations; apply rear floor guards only to the registry-bounded reverse exception without claiming rear obstacle detection.
    - Prefer the declared self-return command where selected; for route return, reconstruct bounded forward-first operations from zero plus ordered measured completions and use short reverse only when explicitly permitted by registry bounds and guards.
    - Use infrared visibility only to choose a permitted docking operation and require packet 34 contact for completion.
    - _Requirements: 2.8, 3.5, 3.6, 3.10-3.13, 4.1-4.3_

  - [x] 6.3 Wire one supervisor into the existing device-agent process
    - Construct one Driver, atomic store, and `ReturnSupervisor` in `animates_agent.py`; preserve the existing action claim, action ledger, hard-time-limit, Safe Stop, and factual result behavior.
    - Route existing Animates-initiated movement and sibling movement calls through the supervisor's six operations, keep non-movement `find` outside Movement Sessions, and make startup Safe Stop precede supervisor recovery writes.
    - Feed watcher observations into internal supervision without allowing the watcher or cloud to mutate local safety state directly, and report terminal facts without claiming physical return until valid Home Contact commits.
    - Do not add Bounded Movement sequence parsing, normalization, aggregate validation, step execution, or a separate movement handoff in this story.
    - _Requirements: 1.11, 1.12, 2.3, 3.1-3.10, 4.1-4.5_
    - Note: the supervisor is built only when the companion modules are installed, a Roomba is found on USB by its ID, and the board holds a passed validation for its policy (`policySnapshot` and `validationResult` in the local store, synchronized by task 10.1); otherwise the agent runs exactly as before. Restart recovery runs before the ActionRunner's own. A supervised Wi-Fi run is admitted as `wifi_cleaning` with `seek_dock`, every ending goes through `movement_ended`, and the result is successful only once Home Contact commits. The watcher's run phase feeds the idle timer through `note_movement` (memory only). The server serves the three modules by name from a fixed list and the installer fetches them; agent version 0.2.0. Must check on the Roomba before enabling (task 6.5): whether opening the Open Interface (Start, which enters Passive) during a Wi-Fi cleaning run stops that run; the supervisor polls the battery over USB every 10 seconds while away.

  - [x]* 6.4 Add focused deterministic Roomba Driver tests
    - Use scripted byte responses and command logs for exact packet lengths, signed/unsigned parsing, battery validity, encoder wrap and plausibility, dock beacon values, packet 34 bits, front guards, rear floor guards, Safe/Passive transitions, zero-wheel Stop Effect, songs, and LEDs.
    - Test self-return and route-return Driver results through the real supervisor while preventing any serial, Wi-Fi, cloud, or physical-hardware access.
    - Assert all fixed descriptors reach the Driver unchanged with equal Safe Minimum, Model Default, and Model Ceiling values, including the `500-millisecond` battery response, `10-second` away battery poll, `50-millisecond` guard response, `3` self-return retries at `30-second` intervals, and `3` local-alert repetitions separated by `20 seconds`; assert no raw counter or model-specific route state enters the local store.
    - _Requirements: 1.8, 2.1, 2.8, 3.5, 3.6, 3.10-3.13, 4.1-4.8_

  - [x]* 6.5 Add a bounded supervised Roomba validation command
    - Add a non-moving sensor mode for fresh battery, encoder, infrared, charging-source, guard, sound, and light checks plus explicitly armed, hard-capped modes for Stop Effect, one bounded route operation, return command, and local alert output.
    - Reuse the production Driver and supervisor paths, verify the fully specified registry fixture and exact fixed retry/signal behavior, emit machine-readable evidence for the semantic validation key, and leave the capability unavailable after any incomplete or failed required exact-device check.
    - Include an immediate local zero-speed control in every mode that can move; never derive or rewrite registry ranges from observed calibration.
    - _Requirements: 1.7-1.10, 3.5, 3.6, 3.10-3.13, 4.1, 4.2, 4.6-4.8_
    - Note: `python3 roomba_960_driver.py sensors` never moves; `stop`, `step` (50 mm at 50 mm/s, 3-second cap, forward guards checked every 50 ms), `return`, and `alert` need `--arm`; Ctrl-C sets both wheels to zero. Built and tested against a simulated Roomba; not yet run on the real one. The supervised run must also confirm the dock's infrared codes on packets 17 and 53 (the Driver assumes the 600-series 160-255 range) and the rear floor threshold (500).
    - Note (2026-11-15, supervised run on the real Roomba 960): `all --arm` passed: stop, a 52.2 mm step with 0.1° of drift, the alert, and Seek Dock confirmed Home by packet 34 after 20 s. Answers: opening the Open Interface (Start) does not stop a Wi-Fi cleaning run; the dock broadcasts 161 and 172 on packets 17 and 53, within the assumed range; the rear floor reads about 2,100 over the floor and under 100 lifted, so 500 holds. Fixed from what the run showed: (1) a zero-wheel stop is ignored in Passive, where the Roomba's own runs happen, so the Stop Effect now enters Safe, zeroes both wheels, and switches the cleaning motors off (`138 0`, the only motor command ever sent); (2) after Start the Driver waits up to 2 s for the Roomba to answer; (3) after a late reply it waits 100 ms and discards the stray bytes, which had made one reading report "not home" while docked; (4) `sensors` no longer sends a stop, and `return` passes only once Home is confirmed (up to 180 s). (5) the alert enters Safe and waits 0.2 s before the song and LEDs: in Passive the Roomba ignores both, and right after the mode change it dropped the song (an alert-only run was silent; with the fix the owner heard the tune and saw the red light). Open: the cliff sensors read as drops while the Roomba sleeps on the dock, so a movement that starts on the dock is refused (a Bounded Movement concern); saving the validation (`all --arm --store`) waits for the deployed server and the owner's saved return settings.

- [x] 7. Checkpoint - Build and run the focused local safety tests
  - Run the focused Python unit/property test command, `npm run build`, `npm run lint`, and `npm test`.
  - Ensure all tests pass, ask the user if questions arise, and report the number of Python and Vitest tests that ran plus any skipped database tests.

- [x] 8. Add bounded cloud persistence, APIs, and alert deduplication
  - [x] 8.1 Add installed-device return-policy request and status persistence
    - Create the next PostgreSQL migration and repository methods for one bounded owner request, monotonic revision, latest device-reported policy/session/alert status, and report time on the installed device or an equivalent one-row-per-device table.
    - Preserve Organization, World, membership, controller pairing, and RLS boundaries: authorized owners write requests, and paired controllers read and report only for their own installed device.
    - Store no credentials, local paths, raw sensor history, raw route counters, sampled poses, or derived return geometry.
    - _Requirements: 5.1-5.3_

  - [x] 8.2 Implement strict owner/controller return-policy routes and status contracts
    - Add closed TypeScript DTOs and bounded parsers for `PATCH /api/worlds/:worldId/devices/:deviceId/return-policy`, `GET /api/controller/return-policy`, and `PUT /api/controller/return-policy/status`.
    - Accept only registry-exposed finite values, explicit units, and bounded request IDs; reject unknown, disable, override, bypass, malformed, and oversized fields rather than ignoring them.
    - Project pending owner requests separately from active device-reported values, and expose policy readiness, semantic validation, movement phase, return kind/reason, Home state, immutable deadline, alert, local-signal, cloud-delivery, and report-time fields without implying cloud authority.
    - _Requirements: 1.3-1.5, 1.8-1.12, 5.1-5.3_
    - Note: a `GET /api/worlds/:worldId/devices/:deviceId/return-policy` for members sits beside the PATCH, for the World page (task 9). The owner request stores only the values the owner chose; the board resolves the rest to Model Defaults and stays the authority. Bounds shown to the owner always come from the registry, whatever a board reports.

  - [x] 8.3 Make existing Observation ingest idempotent for return alerts
    - Accept `local.safety.return-alert` through the existing authenticated controller Observation route, commit before acknowledgment, and deduplicate equivalent deliveries by the stable `return-alert:<movement-session-id>` key.
    - Return the existing acknowledgment for an equivalent retry and reject conflicting reuse of the same key while preserving World provenance and tenant isolation.
    - _Requirements: 4.9-4.12_
    - Note: the existing ingest already committed before acknowledging, returned the stored Observation for an equivalent retry, and refused a conflicting reuse of a key, so this task is covered by integration tests rather than new code. The board's idempotency key is `controller:<board principal>:return-alert:<session>`.

  - [x]* 8.4 Add migrated PostgreSQL and API integration tests
    - Require a migrated throwaway PostgreSQL database and a set `POSTGRES_TEST_DATABASE_URL`; never run these tests against production or a developer's non-throwaway database.
    - Verify owner/controller scope, cross-World and cross-device denial, forced RLS, request revision ordering, bounded status projection, pending-versus-active values, and absence of prohibited local details.
    - Deliver the same alert repeatedly and verify one Observation plus acknowledgment; reject conflicting idempotency-key reuse.
    - _Requirements: 4.12, 5.1-5.3_

- [x] 9. Add Return safety status and settings to the World device card
  - [x] 9.1 Implement the owner-facing Return safety section and alert
    - Extend the shared World projection and owned Body card to show each adjustable Safe Minimum, Model Default, Model Ceiling, active value, registry unit, source, and device report time, with pending owner requests separate from applied values.
    - Show local-policy and semantic-validation readiness, current movement/return/Home state, return kind/reason, and the immutable deadline while returning.
    - Render an active Missed Return Alert before movement controls with programmatically determinable alert semantics and text naming the Body, reason, deadline, Home status, local-signal status, and cloud-delivery status.
    - Provide only bounded owner setting controls; add no disable, bypass, per-session override, direct movement control, or sent-home success claim.
    - _Requirements: 5.1-5.3_
    - Note: the section (`apps/mission-control/src/ReturnSafety.tsx`) loads its own view from `GET .../return-policy` rather than extending the shared World projection, so the World snapshot stays unchanged; it renders on the owner's device card before Try it and Send home. Deadlines show as clock times. Setting names are the registry's, read as plain words, so nothing is device-specific.

  - [x]* 9.2 Add focused World-page component and accessibility tests
    - Render defaults, owner selections, pending-versus-active values, rejection diagnostics, blocked readiness, movement phases, return, confirmed Home, and missed return.
    - Assert every range/value/unit/report time is present, the alert precedes controls, status meaning does not depend on color, and private route/controller details are absent.
    - _Requirements: 5.1-5.3_

- [x] 10. Wire and verify the complete Safe Return Home slice
  - [x] 10.1 Wire policy synchronization, local status reporting, and terminal action results
    - Poll the paired device's latest owner request, apply it only through local validation and atomic persistence, and report the active local snapshot and request outcome through the controller status route.
    - Advance internal timers, recovery, return, Home checks, signal reservations, and alert delivery from the existing device-agent process without adding another worker or service.
    - Map confirmed durable Home Contact to factual successful return, a durable Missed Return Alert to inconclusive return, and admission refusal to not sent while preserving the existing command ledger and claim-once result delivery.
    - _Requirements: 1.3-1.12, 2.1-2.9, 3.1-3.14, 4.1-4.12, 5.1-5.3_
    - Note: Safe Return Home is opt-in per device: the board applies a policy only once the owner has saved return settings (request revision 1 or more); until then the device behaves as before. After that, movement is refused until a supervised check of that exact policy passes: `python3 roomba_960_driver.py all --arm --store ~/.animates/return-home.json`, with the agent stopped so the serial port is free. Only the full `all` check can be saved. A new policy is applied only while no movement is under way. One `SafeReturnHome` in the agent syncs and reports every 60 seconds and supervises every second in the existing process.

  - [x]* 10.2 Add one cross-stack fake integration suite
    - Exercise an owner setting request through migrated PostgreSQL/API, local atomic application, one admitted movement from a fake sibling, terminal `movement_ended`, self-return and route-return cases with exactly `3` retries at `30-second` intervals, Home confirmation or an alert with at most `3` signal repetitions separated by `20 seconds`, response loss, cloud retries after `10/30/60/then 300 seconds` without a cap, idempotent retry, status projection, and World-card rendering.
    - Verify exactly one Movement Session and one six-operation supervisor are used, no separate handoff exists, routine readings are absent from durable state, and all persistence/effect ordering remains intact across restart.
    - Require migrated throwaway PostgreSQL and `POSTGRES_TEST_DATABASE_URL` for database cases; use fake Drivers and transports and contact no physical hardware or paid service.
    - _Requirements: 1.1-1.12, 2.1-2.9, 3.1-3.14, 4.1-4.12, 5.1-5.3_
    - Note: Python and TypeScript share one golden file, `packages/device-agent/fixtures/return-status-alerted.json`, written by the agent's own reporter at the end of the missed-return scenario. The TypeScript API parser, the PostgreSQL store, and the World card all consume it, so the contract can't drift unnoticed.

- [x] 11. Final checkpoint - Run all required repository checks
  - Run the focused Python unit/property test command, `npm run build`, `npm run lint`, and `npm test` after applying migrations to the throwaway test database.
  - Ensure all tests pass, ask the user if questions arise, and report the exact number of Python and Vitest tests that ran, confirmation that database tests ran with `POSTGRES_TEST_DATABASE_URL`, and any skips.
  - Note (2026-11-15): on a fresh scratch PostgreSQL with migrations 1–36 applied, `npm run build`, `npm run lint`, and the full `npm test` with `POSTGRES_TEST_DATABASE_URL` set ran 834 tests, all passed, none skipped; `npm run test:device-agent` ran 186, all passed. The supervised check (task 6.5) has since run on the real Roomba and passed (see 6.5); saving it as the device's validation is still to do.

- [x] 12. Return with the model's own return command, and let a guard stop wait in a loop (2026-11-24)
  - In `roomba_960_driver.py`, `reconstruct_return` checks that the route facts can be read and then plans one `self_return` operation (Seek Dock, op 143) from wherever the Body is; the fixed retries (3 × 30 s) resend it. The forward-first planner and `DOCK_APPROACH_MM` are removed. The registry's return method stays `drive_direct_return` (route-based). Driver revision `roomba-960-oi-2`.
  - In `return_home.py`, a guard stop on the way out records the causal reading with the resulting phase `moving` and sets `guardStopped`, which refuses further propulsion in that sequence; `movement_ended` then waits for `guard_stop` in a continuing loop, as for `complete`, or returns. A stop that did not take is recorded as `return_in_progress`. On the way home a guard problem is still a Blocked Return Path.
  - `_checked_battery` reads a late, unavailable or invalid battery reading once more before it refuses or stops anything, at admission, at a continuation's admission and while polling. A reading below the floor is not read again.
  - The return policy gains a `turn` directional guard (bumper, wheel drop, cliff; no light bumper). Idle Timeout 10/120/180 s (was 10/60/120); return deadline unchanged (default and ceiling 300 s: past that a Body left idle away from Home could fall asleep, Requirement 1.7).
  - Tests: `test_roomba_960_driver.py` (Seek Dock from anywhere, resent on the fixed retries, unreadable route facts not planned, `dock_nearby` and `on_home_base`), `test_bounded_movement_roomba.py` (Seek Dock takes it home; a step a cliff stopped is saved as a partial completion), `test_return_supervisor.py` (the battery re-read, a guard stop that blocks propulsion and returns on `movement_ended`), `test_guard_supervision.py` (a stopped guard leaves `guardStopped`; a failed stop returns), `movement-return-policy.test.ts` (`180 + 5 + 5 = 190 < 300`), `return-policy.test.ts` (the new range).
  - After deploy: the policy change gives a new validation key, so supervised Movement Return Validation must be run again on the device before it can move.
  - _Requirements: 2.2, 2.10, 3.5, 3.6, 3.9, 3.12, 3.15_

## Notes

- Tasks marked with `*` are optional test or supervised-validation-tooling tasks and can be skipped for a faster implementation. Production policy, persistence, movement, stop-ordering, return, Home, and alert behavior is never optional.
- The twelve property tasks correspond exactly to the twelve correctness properties in the accepted design. Add them incrementally to one compact `packages/device-agent/test_return_home_properties.py` module, run at least 100 generated cases per property, and label failures `Feature: safe-return-home, Property {number}: {property title}`.
- Extend one focused `packages/device-agent/test_return_home.py` fake-Driver/state-machine module for the deterministic supervisor, recovery, guard, Home, signal, and delivery cases. Keep Roomba byte/protocol tests in `packages/device-agent/test_roomba_960_driver.py`. These tests use fake clocks, stores, Drivers, serial responses, and transports; they must not open real hardware, move the Roomba, contact paid services, or sleep on wall-clock time.
- Safe Return Home owns the sole Movement Session and the only sibling-facing movement supervisor. Bounded Movement may call the six operations but remains responsible for its separate sequence proposal, validation, normalization, execution, and factual sequence result behavior.
- The Roomba fixture is fully specified by the accepted requirements and design. It must encode every approved adjustable and fixed descriptor exactly, require equal Safe Minimum, Model Default, and Model Ceiling for fixed values, enforce all physical away-from-Home wait bounds and retry equations, and keep the post-alert cloud-delivery schedule separate from physical-wait validation.
- Every database test requires all migrations applied to a throwaway PostgreSQL database and `POSTGRES_TEST_DATABASE_URL` set.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "2.1"] },
    { "id": 1, "tasks": ["1.2"] },
    { "id": 2, "tasks": ["1.3"] },
    { "id": 3, "tasks": ["2.2"] },
    { "id": 4, "tasks": ["2.3"] },
    { "id": 5, "tasks": ["2.4"] },
    { "id": 6, "tasks": ["3.1"] },
    { "id": 7, "tasks": ["3.2"] },
    { "id": 8, "tasks": ["3.3"] },
    { "id": 9, "tasks": ["4.1"] },
    { "id": 10, "tasks": ["5.1"] },
    { "id": 11, "tasks": ["5.2"] },
    { "id": 12, "tasks": ["5.3"] },
    { "id": 13, "tasks": ["6.1"] },
    { "id": 14, "tasks": ["6.2"] },
    { "id": 15, "tasks": ["6.3"] },
    { "id": 16, "tasks": ["1.4"] },
    { "id": 17, "tasks": ["1.5"] },
    { "id": 18, "tasks": ["1.6"] },
    { "id": 19, "tasks": ["1.7"] },
    { "id": 20, "tasks": ["2.5"] },
    { "id": 21, "tasks": ["2.6"] },
    { "id": 22, "tasks": ["2.7", "6.5"] },
    { "id": 23, "tasks": ["3.4", "6.4"] },
    { "id": 24, "tasks": ["3.5"] },
    { "id": 25, "tasks": ["3.6"] },
    { "id": 26, "tasks": ["4.2"] },
    { "id": 27, "tasks": ["4.3"] },
    { "id": 28, "tasks": ["5.4"] },
    { "id": 29, "tasks": ["5.5"] },
    { "id": 30, "tasks": ["5.6"] },
    { "id": 31, "tasks": ["5.7"] },
    { "id": 32, "tasks": ["7"] },
    { "id": 33, "tasks": ["8.1"] },
    { "id": 34, "tasks": ["8.2"] },
    { "id": 35, "tasks": ["8.3", "9.1"] },
    { "id": 36, "tasks": ["8.4", "9.2"] },
    { "id": 37, "tasks": ["10.1"] },
    { "id": 38, "tasks": ["10.2"] },
    { "id": 39, "tasks": ["11"] },
    { "id": 40, "tasks": ["12"] }
  ]
}
```
  - Changed again on 2026-11-24 after a live outing: Seek Dock alone found the dock only from within about 1.2 m; from 6 m it searched blind and gave up 2 to 3 m short, because a Roomba driven over the Open Interface keeps no map. The Roomba Driver's `reconstruct_return` now retraces the outing: it drives back through the outing's own waypoints (`route_poses`, `retrace_path`, using `outwardSteps`, which `_enter_return` records as `returnFromStep`), facing forward under the forward guard (turns under the `turn` guard when the policy has it), and hands over to Seek Dock within `HANDOVER_MM` (1000 mm) of the start. A guard that blocks the route (`_route_blocked`) stops, records the cause, sets `routeBlocked`, and hands the rest to Seek Dock when the registry declares a self-returning method (Requirement 3.13); the deadline alert still follows if that fails.
  - Fixed the same night: a Movement_Loop's `loopStepOffset` stayed on the session after return began, so the first route return step was refused as out of order and the return halted where it stood (seen live: "the next Step Completion is sequence 28"). `_enter_return` clears it; a regression test runs a two-sequence loop, then the route home.
  - Recovering with nobody there (2026-11-24): every "error" seen that night was the missed-return alert's own red lights in Safe mode, which also ignore the Roomba's buttons. Idle away from the dock (no session, alert finished), the Driver's `settle_away` puts the lights back to the normal green power light and keeps Safe mode, because an idle Passive Roomba off its dock falls asleep. Asleep, it answered nothing on USB, not even Start; one Wi-Fi "stop" woke it without moving it and Start then worked (verified on the real Roomba with nobody near it). The Driver's `wake` now checks the Roomba answers and, if not, calls `wake_by_other` (the agent's `wake_roomba_by_wifi`, never during the Roomba's own mission), waits `WAKE_BY_OTHER_SECONDS`, and takes it back with Start.
  - 2026-11-25, after a live retrace was halted 14 cm in by its light bumper: return drives use the guard turns use (bumper, wheel drop, cliff; no light bumper); a bump alone is backed off `ROUTE_BACK_OFF_MM` (100 mm) under the reverse guard and the route tried again, up to `ROUTE_BUMP_RETRIES` (3) times, before Seek Dock takes over (an edge or a lifted wheel is never retried); and the retrace takes the furthest-along waypoint or leg of the route within `RETRACE_SHORTCUT_MM` (600 mm), so an outing that wandered out and back isn't driven out and back again. Replaying that night's real 2.9 m outing: home in 5 return steps, Seek Dock from 78 cm, with or without the light bumper lit and with a bump on the way.
  - 2026-11-25 morning, after a live outing ended 96 cm beside the dock: inside `HANDOVER_MM` it skipped the retrace and Seek Dock searched for 5 minutes without finding the dock (its beams point out of the dock's front), until the deadline alert. `HANDOVER_MM` is gone: the retrace always drives back to where the outing began. When the outing began with the undock (back straight out at least `UNDOCK_BACK_OUT_MM`, then turn round at least `UNDOCK_TURN_MIN_DEG`, read from the Step Completions alone), it ends where the back-out ended, in front of the dock, turns to the heading it had on the dock, and only then hands over to Seek Dock. Replaying that outing: 5 return steps, handed over 16 mm from the end of the back-out, facing the dock to within 1.2°.
  - Rescue with nobody there (2026-11-25): after a missed-return alert the board's record of where the Body is can't be trusted (Seek Dock drove it about for 5 minutes, unmeasured). `rescue.py` uses only what the Roomba senses now: a full circle looking for the dock's infrared, Seek Dock once it is seen, otherwise short exploring legs (bumper, edge and wheel-drop guarded, never the light bumper) and look again, and last the Roomba's own Wi-Fi dock, left to finish. The agent runs a round by itself 60 s after it finds the Body stranded (an alert pending, idle, off the dock), then every 15 minutes up to 8 rounds, never below 15% battery, and at once when `~/.animates/rescue-now` appears; a rescue and a Mate's movement never run together. First live run: round 1 explored about 3.5 m without seeing the dock and its own Wi-Fi dock run was cut off at 3 minutes (now left to finish, up to 10); round 1 after the fix saw the dock at once and Seek Dock docked it in 11 s, and the alert cleared by itself on Home Contact.
  - Steering from afar (2026-11-25), the last resort when the rescue can't find the dock: a maintainer with ssh to the board writes up to 6 moves (forward up to 1000 mm, reverse up to 300 mm, a turn up to 180°) to `~/.animates/drive.json`, optionally then Seek Dock or a rescue round. The agent drives each with the rescue's guards (bump, edge, lifted wheel; never the light bumper), stops at the first that doesn't finish, and writes `drive-result.json` (each move as measured, the dock's infrared, whether it's on the dock, the battery) and a photo from its own camera beside it. It refuses while a Mate's outing, the Roomba's own run or a rescue moves the Body, and a Mate's move is refused while it steers. It is not a Mate's movement: no approval, Move_Budget or Movement_Loop, and nothing reaches the cloud. First live run: back 150 mm from the dock (measured 156.5 mm), then Seek Dock docked it in 11 s.
  - Rescue order changed the same day after three practice rescues: the infrared search never heard the dock from further than about a metre, while the Roomba's own Wi-Fi dock brought it home from across a cleared room in 2 min 40 s (and once gave up at once, "stuck", in a cluttered one). A round now asks its own Wi-Fi dock first (left to finish, up to 10 minutes, and never ended by the board), then the infrared search and exploring, then its own Wi-Fi dock again. Bumps now always turn it the same way, so it never swings back into the same obstacle. The Roomba's own run isn't measured, so after one the board doesn't know where the Body is; finding it is the cameras' job (see A Mate learns its way around).
  - Edges (2026-11-25, at a hearth): a step put a front cliff sensor over a ledge; the Roomba left Safe mode by itself, and every later move was refused because the registry's reverse guard also stops on the front cliff sensors, so even backing away was refused. Seek Dock then met the same edge (the Roomba's Error 6: a drop, dirty cliff sensors or a very dark floor). A straight 150 mm reverse sent by hand worked with the cliff still lit. A rescue round now backs straight away from an edge first (rear floor and wheel-drop guarded, at most twice, then stays put and says so), counts a cliff named by a reading as an edge even when the Roomba has dropped to Passive, goes straight to Seek Dock when the dock is already in view, and runs whenever the Roomba itself reports it is stuck while nothing of ours moves it. Open: whether the registry's reverse guard should stop on the front cliff sensors at all (owner's decision; it needs a cloud deploy and a supervised movement check).
