# Implementation Plan: Bounded Movement from Mates

## Overview

This plan adds one registry-governed bounded movement-sequence capability to the existing proposal, approval, authorization, Action Record, claim-once, hard-time-limit, result, and factual outcome path. TypeScript validates a Mate's own-Body proposal, stores the exact approved command bytes and their SHA-256 digest, and dispatches those stored bytes without reconstruction. Python verifies the digest before parsing, then independently validates every step, direction, unit, relation, Aggregate Distance, Planned Movement Time, readiness prerequisite, and Movement Validation result against the active local policy before movement.

Bounded Movement and Safe Return Home run in one Python process. Bounded Movement imports and directly calls the six-operation `ReturnSupervisor` defined only by Safe Return Home: `admit`, `authorize_effect` with its optional immediate guard, `append_step_completion`, `append_state_transition`, `record_guard_stop`, and `movement_ended`. This story adds no supervisor interface, wrapper, adapter, extra operation, handoff object, Movement Session constructor, session store, return route owner, Home policy, or alert implementation.

Safe Return Home creates and owns the sole Movement Session and its route-based session-relative zero Departure Point. Every bounded step, including the final step, is stopped, measured, and durably appended to that shared session with measured linear distance and measured turn before later propulsion or `movement_ended`. Only the zero origin and ordered Step Completions are durable route facts.

## Tasks

- [x] 1. Implement registry policy, owner settings, and readiness
  - [x] 1.1 Implement bounded-movement registry policy and the first Roomba policy entry
    - Create the bounded-movement policy types, closed schema validation, unit validation, direction coverage, relation-reference checks, compatible-return checks, and finite ordered range checks in the domain and registry packages.
    - Define bounded-movement limits and relations in the registry rather than in the executor or Driver. Reference the fully specified shared values from the authoritative Safe Return Home registry/Driver policy for the same Device Model: battery-reading response `500 milliseconds`, away-from-Home battery polling `10 seconds`, guard-reading response `50 milliseconds`, self-return retry count `3` with a `30-second` interval, local-alert repetition cap `3` with a `20-second` gap, and post-alert cloud delivery retries after `10`, `30`, and `60 seconds`, then every `300 seconds` without an attempt cap. Validate those references instead of creating parallel definitions or reimplementing the sibling behavior.
    - Add the Roomba 960 proof values exactly: forward step `50/500/1000 mm`, reverse step `50/200/300 mm`, turn `5/180/180 degrees`, speed `50/150/150 mm/s`, step count `1/5/6`, Aggregate Distance `50/2000/2000 mm`, and Planned Movement Time `1/30/30 seconds`, where each triple is Safe Minimum, Model Default, and Model Ceiling.
    - Preserve guard freshness of `100 milliseconds` and moving monitoring interval of `50 milliseconds` through the authoritative sibling references. Validate equal Safe Minimum, Model Default, and Model Ceiling for every fixed shared value; verify each physical wait (`500 milliseconds`, `10 seconds`, `50 milliseconds`, `30 seconds`, and `20 seconds`) is strictly below the `300-second` Sleep Unavailability Time; verify `3 × 30 seconds = 90 seconds < 300 seconds` Return Deadline; and treat the recurring `300-second` cloud retry as a post-alert delivery exception rather than a physical movement wait.
    - Keep turn normalization model-neutral in TypeScript. Resolve model geometry and device units from Device Model registry/Driver inputs owned by the Device Model and first Driver, using verified values from `docs/devices/roomba-960-usb-open-interface.md` rather than adding an unspecified bounded-movement policy value.
    - Validate that the complete shared first entry supplies every guard, timing, normalization-input, and return reference. Keep fixed Device Model definitions independent of per-device calibration, pass the active policy into the Safe Return Home-owned Driver rather than embedding values in bounded execution code, and leave battery polling, return retries, local-alert signaling, and cloud-alert delivery implemented only by Safe Return Home.
    - _Requirements: 1.1, 1.2, 1.3, 1.7, 1.8; Initial Acceptance Proof_

  - [x] 1.2 Implement atomic owner-setting resolution and semantic Movement Validation readiness
    - Implement pure resolution for finite same-unit values inside inclusive registry ranges, Model Defaults for absent selections, registry relations, and complete rejection diagnostics containing the permitted range, Model Default, active value, supplied and required units, and every violated relation.
    - Persist one complete accepted settings snapshot and Durable Owner Enablement atomically; retain the complete prior snapshot after invalid input or persistence failure and do not report enablement complete before durable application.
    - Generate the Movement Validation semantic key from movement-affecting registry policy, Driver manifest, Device Model, and Compatible Return Capability inputs. Require a matching passed result on first configuration and after movement-affecting changes, while retaining it across unrelated UI, logging, prompt, or metadata changes.
    - Implement capability readiness so only the Mate embodied by the matching Body receives `local.action.bounded-movement-sequence`, and only when registry, Driver, return compatibility, validation, settings, owner enablement, embodiment, and existing `request_action` permission all pass.
    - _Requirements: 1.4-1.6, 1.9-1.15_

  - [x] 1.3 Write property tests for registry policy and owner settings
    - **Property 1: Registry policy and owner settings are complete, bounded, and calibration-independent**
    - Generate complete and incomplete policies, finite and nonfinite ranges, inclusive endpoints, wrong units, missing directions and guards, relation failures, persistence failures, and arbitrary calibration evidence.
    - Run at least 100 cases and verify accepted snapshots commit atomically, invalid updates retain the last accepted snapshot with complete diagnostics, defaults apply when absent, and calibration never changes a fixed registry bound.
    - **Validates: Requirements 1.1-1.7**

  - [x] 1.4 Write property and focused tests for semantic readiness and exposure
    - **Property 2: Validation and capability exposure change only with relevant ready state**
    - Generate movement-affecting and unrelated changes, readiness combinations, Bodies, Mates, Driver and return manifests, validation results, and enablement persistence outcomes.
    - Run at least 100 cases and verify first/relevant configuration needs a matching pass, unrelated changes retain it, and only the matching embodied Mate receives the capability when every prerequisite is durable and current.
    - Add examples for every Roomba proof value, both inclusive endpoints, guard freshness `100 milliseconds`, moving monitoring interval `50 milliseconds`, and the fully specified shared fixed values referenced from Safe Return Home: battery response `500 milliseconds`, away battery poll `10 seconds`, guard response `50 milliseconds`, self-return count `3` and interval `30 seconds`, local alert cap `3` and gap `20 seconds`, and cloud retries after `10`, `30`, and `60 seconds`, then every `300 seconds` without an attempt cap.
    - Verify equal Safe Minimum, Model Default, and Model Ceiling for each fixed value; every physical wait is `< 300 seconds`; `3 × 30 seconds = 90 seconds < 300 seconds` Return Deadline; the recurring `300-second` cloud retry is accepted only as a post-alert delivery exception; bounded movement references rather than reimplements sibling timing behavior; registry references are valid; and owner-setting rejection details are complete.
    - **Validates: Requirements 1.8-1.15**

- [x] 2. Validate, normalize, and bind one TypeScript movement proposal
  - [x] 2.1 Implement strict sequence validation and Driver-independent normalization
    - Create `packages/domain/src/bounded-movement.ts` with immutable closed types for one nonempty ordered sequence, straight-drive and turn variants, quantities with declared units, normalized steps, Aggregate Distance, Planned Movement Time, active settings, and the Canonical Binding.
    - Reject unknown fields, overlapping or malformed variants, another Body, excessive step count, unsupported directions, nonpositive or nonfinite travel and speed, wrong units, per-step violations, arithmetic overflow, aggregate-limit violations, planned-time violations, and cross-setting relation failures before approval.
    - Preserve every accepted step exactly once and in order. Calculate model-neutral linear distance, turn, contribution, and planned time under registry rules without Open Interface opcodes, serial paths, raw encoder values, or return geometry.
    - Serialize the approved command once to stable UTF-8 JSON bytes and calculate SHA-256 over those exact bytes after all checks pass.
    - Export the new domain behavior through the existing package boundary.
    - _Requirements: 2.1-2.10_

  - [x] 2.2 Register bounded movement in the existing proposal and authorization path
    - Extend `packages/application/src/physical-action-proposal.ts` with the closed `local.action.bounded-movement-sequence` schema and call the domain validator only when current readiness exposes the capability to the proposing Mate.
    - Derive the Body from the Mate's active embodiment, reject any mismatch before an approval-eligible record exists, and bind proposal, Action Bounds, Body, Provider, Mate, registry and Driver revisions, validation key, return capability, active settings, source sequence, normalized plan, totals, and command schema version.
    - Preserve existing Ask/Auto policy, owner approval, live-World autonomy, expiry, one-open-action, and authorization behavior without introducing a movement-specific approval path.
    - Note: `prepareBoundedMovementProposal` is called from the Mate proposal path by `proposeBoundedMovement` (task 3.1), which saves its result.
    - _Requirements: 1.12-1.14, 2.1-2.10_

  - [x]* 2.3 Write the property test for strict sequence admission
    - **Property 3: Sequence admission is strict and normalization is complete**
    - Use fast-check to generate arbitrary proposal JSON, Body/Mate pairings, active settings, directions, units, relations, and arithmetic boundaries.
    - Run at least 100 cases against an independent reference calculation and verify complete rejection on any invalid step or total, exact source-step order and cardinality, inclusive endpoint acceptance, and correct Aggregate Distance and Planned Movement Time.
    - **Validates: Requirements 2.1-2.8**

- [x] 3. Persist and dispatch the immutable approved command through the existing action path
  - [x] 3.1 Add the narrow PostgreSQL schema and repositories
    - Add one migration for immutable `action_bounds_id`, `approved_command_json`, and `approved_command_sha256` fields on the existing Action Record, plus the per-Body movement configuration/status and semantic Movement Validation records described by the design.
    - Preserve the current organization, World, Provider, and installed-device RLS boundaries; keep registry entries secret-free and prevent cross-tenant or cross-Body reads and writes.
    - Add repository operations that persist the exact serialized approved command and digest in the proposal transaction, preserve them through approval and claim, atomically apply owner configuration and controller status revisions, and leave non-movement Action Records unchanged.
    - Call `prepareBoundedMovementProposal` from the Mate proposal path for `local.action.bounded-movement-sequence`, supplying the Body's actual Provider, the Mate's embodied Body, the loaded readiness inputs, and the model's sequence, and persist the returned approved command and digest in the same transaction. Only an eligible result may create an approval-eligible Action Record.
    - Do not add a movement action table, second claim mechanism, second execution ledger, or local Movement Session representation.
    - _Requirements: 1.4-1.6, 1.9-1.15, 2.9-2.11_

  - [x] 3.2 Claim and dispatch the stored approved bytes without regeneration
    - Extend the existing approval and paired-controller claim flow so movement approval records, claim responses, and retries carry the stored approved-command bytes and stored digest rather than reconstructing command JSON from mutable proposal or settings data.
    - Keep claim-once, expiry, authorization, Action Bounds, command status, one factual result, and result-retry behavior in the existing foundation action path.
    - Reject missing or inconsistent approved-command storage before dispatch and leave outcome classification to the existing evidence-based classifier.
    - _Requirements: 2.9-2.11, 3.13, 3.14_

  - [x] 3.3 Implement owner and paired-controller movement configuration APIs
    - Add the authenticated owner `PATCH /api/worlds/:worldId/devices/:deviceId/movement-capability` route and paired-controller `GET /api/controller/movement-capability` and `PUT /api/controller/movement-capability/status` routes through existing authorization contexts.
    - Use closed, size-bounded DTOs for request IDs, enablement, explicit value/unit pairs, registry and Driver revisions, validation key/result, active settings, application revision/time, readiness failures, and execution status.
    - Accept only finite registry-known settings, preserve the last accepted state on invalid or failed updates, withhold exposure until a matching durable controller application is reported, and hide new proposals immediately when disablement or a readiness invalidation begins.
    - Restrict each controller to its paired Body and return owner-visible summaries without credentials, local paths, routine guard readings, or raw route data.
    - _Requirements: 1.4-1.6, 1.9-1.15, 5.6, 5.7_

  - [x] 3.4 Add PostgreSQL and action-path integration tests
    - Require migrations on a throwaway PostgreSQL database with `POSTGRES_TEST_DATABASE_URL` set.
    - Verify RLS, owner-only configuration, paired-controller scope, atomic setting and enablement persistence, semantic validation invalidation, embodied-Mate-only exposure, and stale revision races.
    - Verify exact stored approved bytes and digest survive pending approval, approval, claim, retries, and result handling unchanged; inject proposal, approval, and claim races and confirm mutable settings cannot expand the approved command.
    - Verify existing non-movement proposals, approvals, claims, Action Records, results, and outcome classification remain unchanged.
    - _Requirements: 1.4-1.6, 1.9-1.15, 2.9-2.11, 3.13, 3.14_

- [x] 4. Verify and execute bounded movement in the Python Local Device Agent
  - [x] 4.1 Implement digest verification and independent local validation
    - Create `packages/device-agent/bounded_movement.py` using Python 3.7-compatible standard-library production code and the repository's existing deferred-annotation convention.
    - Hash the received approved-command bytes before parsing and reject a digest mismatch, malformed JSON, unsupported schema version, unknown fields, or identity/bounds/revision mismatch before calling `ReturnSupervisor.admit` or requesting propulsion.
    - Independently validate the verified source sequence against the active local registry and owner settings: every step, direction, declared unit, positive finite travel and speed, per-step limit, relation, step count, Aggregate Distance, Planned Movement Time, readiness prerequisite, and Movement Validation result.
    - Accumulate and report every failed local check. Derive execution values from the verified sequence under active policy; do not require byte-identical TypeScript/Python normalization fixtures or exact equality with the TypeScript normalized-plan representation.
    - Treat later tighter policy as a dispatch refusal and never let later looser policy expand the approved command.
    - _Requirements: 2.11-2.13_
    - Note: `packages/device-agent/bounded_movement.py` hashes the claim's `approvedCommandJson` bytes before parsing, then parses strictly (no duplicate keys, no NaN, exact fields) and checks identity, revisions, the Compatible Return Capability, readiness, and every step and total against the board's applied settings ("now:") and also against the settings the command was approved under ("as approved:"), so a later tighter setting refuses and a later looser one can't expand it. Every failure is listed. The controller configuration now carries `providerId` so the board can check the command names its own Body. `fixtures/approved-movement-command.json` is a real TypeScript-built command; `packages/domain/src/bounded-movement-fixture.test.ts` rebuilds it byte for byte.

  - [x] 4.2 Synchronize active movement policy without adding a Movement Session store
    - Extend the existing Local Device Agent policy/configuration synchronization to receive registry policy, owner settings, Durable Owner Enablement, semantic validation, and revision data for the paired Body.
    - Persist and acknowledge the complete applied configuration through the existing local policy snapshot mechanism. Keep the prior complete snapshot after malformed input or persistence failure and report cloud/local revision mismatch as unavailable.
    - Keep movement unavailable for missing, stale, invalid, mismatched, or unacknowledged state and while offline continue enforcing the last complete durable local snapshot.
    - Do not add a bounded-movement session file, direct Safe Return Home store access, or a second source of Movement Session state.
    - _Requirements: 1.4-1.6, 1.9-1.15, 2.12, 2.13_
    - Note: `MovementPolicyStore` keeps the applied configuration and the Movement Validation result in `movement-policy.json` beside the agent config (policy only; the only Movement Session stays in Safe Return Home's store). A bad request or failed write keeps the whole previous snapshot; an unreadable file is never replaced. The semantic key hashes the movement policy (without its revision name), the Driver's movement manifest (without its revision name), the compatible return method, and Safe Return Home's own validation key. Readiness is `validation_required` until a matching passed result is recorded (`record_movement_validation`; the supervised command that records it is task 5.1). `fixtures/movement-status-report.json` is the agent's real report; `apps/api/src/movement-capability.contract.test.ts` parses it.

  - [x] 4.3 Implement ordered measured execution through the imported six-operation ReturnSupervisor
    - Import the Safe Return Home `ReturnSupervisor` directly and call `admit` only after digest verification and independent local validation. Retain and use the returned sole Movement Session ID for every later supervisor call and factual result reference.
    - For each verified step in approved order, initialize transient measurement through the Safe Return Home-owned Driver, request every Propulsive Movement Effect and Stop Effect through `authorize_effect`, and never call a Driver movement method directly.
    - At the first valid measurement that meets or crosses planned travel, make Stop Effect the next Movement Effect. After a successful stop, finalize measured linear distance and measured turn in registry units and call `append_step_completion` exactly once for that position.
    - Wait for each Step Completion commit before any later propulsion. Apply the same stop, measurement, and durable append barrier to the final step, and wait for its commit before terminal classification or `movement_ended`.
    - Use `append_state_transition` for allowed nonterminal shared-session transitions and wait for each commit before dependent propulsion. Keep raw counters, transient baselines, poses, and derived waypoints out of durable state.
    - On hard-limit interruption, invalid measurement, execution failure, or failed/late stop, permit no later bounded propulsion and preserve Stop Effect as the next Movement Effect when movement may remain active.
    - _Requirements: 3.1-3.12_
    - Note: Each step: Driver baseline, pre-movement guard, `authorize_effect` with the immediate guard, sampling guards and measurement every monitoring interval (50 ms), Stop Effect at the first measurement at or past the target, a final measurement after one more interval, then `append_step_completion`. The first propulsion waits for an `append_state_transition` to `moving`. A wrong-way measurement beyond one interval of travel at the step's speed, or an invalid one, stops and fails. The Roomba Driver now serializes its serial I/O, since supervision and a sequence's monitoring run in different threads.

  - [x] 4.4 Implement directional guard supervision with stop-before-write ordering
    - Resolve every directional guard rule from the active registry and obtain all required readings before pending propulsion and within the moving monitoring interval while propulsion is active.
    - Pass the final immediate guard to `authorize_effect` so it executes under Safe Return Home's movement lock directly before propulsion.
    - Keep ordinary safe readings in memory only. On unavailable, stale, mismatched, invalid, late, or unsafe pre-movement or active readings, mark the whole sequence terminal in memory and call `record_guard_stop` so Stop Effect occurs before the causal reading and resulting shared-session transition are durably written.
    - Permit no intervening write, propulsion, later step, or revival from a later safe reading after Guard Failure.
    - Do not implement a second movement lock, stop writer, guard store, or return-path blocked policy.
    - _Requirements: 4.1-4.11_

  - [x] 4.5 Implement factual terminal results and exactly-once return transfer
    - Build one `SequenceExecutionResult` from factual requested effects, observed responses, measurements, durable Step Completion IDs, causal guard references, session transitions, times, and terminal reason, without assigning physical success, returned, or Home status.
    - Funnel completed final step, Guard Failure, failed Stop Effect, hard limit, execution failure, and other terminal signals through one monotonic terminal operation.
    - Complete every required final-completion or causal-state commit, then call `movement_ended` exactly once with the existing Movement Session ID and terminal reason. Repeated terminal signals must resolve to the same completed operation.
    - Use the factual result in the existing ActionRunner result and retry path. Add no handoff object, API, queue, retry record, or alternate terminal method between the co-located modules.
    - _Requirements: 3.8, 3.11-3.14, 5.1-5.5_

  - [x] 4.6 Integrate bounded claims with the existing ActionRunner and hard limit
    - Extend `ActionRunner` to recognize the canonical bounded-movement claim only after the existing action ledger is durable, invoke the verifier, and execute through the injected bounded executor in the same process as Safe Return Home.
    - Preserve claim-once recovery, the existing hard deadline, Safe Stop, factual result retries, and outcome-classification ownership. A restart or uncertain result must never repeat physical execution.
    - Route unsupported, malformed, stale, unready, digest-invalid, or locally out-of-bounds claims to factual `not_sent` results without admission or propulsion.
    - Keep all return processing, Home evidence, interrupted Movement Session recovery, and missed-return alert behavior inside Safe Return Home.
    - _Requirements: 2.11-2.13, 3.11-3.14, 5.1-5.5_
    - Note: The ActionRunner handles `bounded-movement-sequence` claims without the Wi-Fi link, writes its ledger (marked `boundedMovement`) before anything can move, and reports `not_sent`/`failed` for refused claims and `sent`/`inconclusive` once anything moved: facts only, trimmed to the 4,000-character result limit. A restart finds the ledger and reports `uncertain` without repeating or sending it home over Wi-Fi; Safe Return Home's recovery has already stopped it and taken over the return. The hard limit is 120 s, the same cap as a run. Agent version 0.3.0; the server and installer now also distribute `bounded_movement.py`.

  - [x]* 4.7 Write the property test for approved-command integrity and local enforcement
    - **Property 4: Approved command integrity and local enforcement fail closed**
    - Generate approved commands and mutations to bytes, digest, identity, bounds, revisions, steps, units, directions, settings, totals, relations, readiness, and Movement Validation state.
    - Run at least 100 cases and verify no admission or propulsion unless the received bytes match the digest and every independent local check passes; verify every failed check is reported without requiring cross-language normalized-plan equality.
    - **Validates: Requirements 2.9-2.13**

  - [x]* 4.8 Write the property test for sole-session admission
    - **Property 5: Admission yields one existing shared session before bounded propulsion**
    - Generate admission success, refusal, retries, and accidental session-substitution attempts with a fake imported ReturnSupervisor.
    - Run at least 100 cases and verify no first propulsion precedes committed admission and every transition, completion, guard stop, result, and terminal call uses the one returned Movement Session ID.
    - **Validates: Requirements 3.1**

  - [x]* 4.9 Write the property test for ordered measured completion barriers
    - **Property 6: Ordered measured execution commits every stopped step before dependent progress**
    - Generate one-step and multi-step plans, target samples below/at/beyond target, stop responses, measured linear distance and turn, and persistence outcomes.
    - Run at least 100 cases and verify approved order, target-crossing Stop Effect, completion only after successful stop, exactly one durable completion per completed position, and commit-before-propulsion barriers including the final completion before `movement_ended`.
    - **Validates: Requirements 3.2-3.10**

  - [x]* 4.10 Write the property test for interruption and factual results
    - **Property 7: Every interruption ends bounded propulsion and produces facts only**
    - Generate hard-limit, measurement, execution, Stop Effect failure, and Stop Effect timeout positions with arbitrary factual traces.
    - Run at least 100 cases and verify Stop Effect ordering, no later propulsion after terminal stop failure, and results containing recorded facts without physical-success, return, or Home conclusions.
    - **Validates: Requirements 3.11-3.14**

  - [x]* 4.11 Write the property test for pre-movement guard gating
    - **Property 8: Directional guards completely gate pending propulsion**
    - Generate complete and incomplete directional rules and unavailable, stale, mismatched, invalid, late, safe, and unsafe required readings.
    - Run at least 100 cases and verify complete guard coverage, no pending propulsion after any failed reading, and causal refusal persistence only after Stop Effect and before reporting.
    - **Validates: Requirements 4.1-4.4**

  - [x]* 4.12 Write the property test for active guard stop-first behavior
    - **Property 9: Active guard failure stops before persistence and never revives**
    - Generate timed monitoring streams, persistence delays, effect races, and arbitrary later safe readings.
    - Run at least 100 cases and verify monitoring intervals, no durable writes for ordinary readings, Stop Effect as the next Movement Effect with no intervening write or propulsion, causal persistence afterward, and terminal monotonicity.
    - **Validates: Requirements 4.5-4.11**

  - [x]* 4.13 Write the property test for exactly-once terminal processing
    - **Property 10: Terminal processing calls movement_ended once after every required commit**
    - Generate every terminal cause, repeated and concurrent terminal signals, completion/causal persistence schedules, and final-step positions.
    - Run at least 100 cases and verify required commits precede the one `movement_ended` call for the admitted session and no bounded propulsion follows the terminal decision.
    - **Validates: Requirements 3.8, 5.1-5.3**

  - [x]* 4.14 Add deterministic Local Device Agent state-machine tests
    - Use fake clocks, an in-memory fake of the imported six-operation ReturnSupervisor contract, and Safe Return Home-owned fake Drivers; never open serial hardware or call live services.
    - Cover digest and parse failures, tighter/looser policy drift, admission refusal, one and maximum-step sequences, overshoot, invalid and wrong-direction measurements, every completion persistence failure including final, hard limit at each phase, Stop Effect failures, guard races, routine-reading non-persistence, repeated terminal signals, and result retry after response loss.
    - Assert the exact effect/write/call trace, one shared session ID, zero-origin plus ordered completion facts only, and absence of direct Driver movement calls or direct session writes.
    - _Requirements: 2.11-2.13, 3.1-3.14, 4.1-4.11, 5.1-5.5_
    - Note: Tests: `test_bounded_movement_verify.py` (Property 4), `test_bounded_movement_executor.py` (Properties 5-10 as trace invariants over generated sequences and failure positions, plus focused cases), `test_bounded_movement_sync.py`, `test_bounded_movement_agent.py`. 22 deliberate bugs were planted one at a time; all are caught (stale guard readings only after direct guard-rule tests were added).

- [x] 5. Integrate the first Roomba execution through Safe Return Home-owned runtime components
  - [x] 5.1 Wire one shared supervisor and Driver into the Local Device Agent composition root
    - Construct bounded movement with the same in-process `ReturnSupervisor` and Safe Return Home-owned Roomba 960 Driver instance used for admission, serialized effects, return, Home evidence, recovery, and alerts.
    - Map the bounded registry directions and measurement rules to the existing Driver's declared straight, turn, encoder measurement, guard-reading, and Stop Effect mechanisms without copying Open Interface transport, packet parsing, sensor classification, battery policy, route return, docking, Home detection, or alert signaling into bounded-movement code.
    - Ensure every propulsion and stop request enters through `authorize_effect`, every guard-caused stop enters through `record_guard_stop`, and Bounded Movement calls only the six published supervisor operations.
    - Treat an absent or incompatible Safe Return Home Driver or return capability as readiness failure rather than adding a wrapper, fallback Driver, or substitute movement path.
    - _Requirements: 1.8, 1.12-1.14, 3.1-3.12, 4.1-4.11, 5.1-5.5; Initial Acceptance Proof_
    - Note: `BoundedMovement` in the agent reads Safe Return Home's current supervisor, Driver, and snapshot each time, so new return settings carry over. The supervised Movement Validation is `animates_agent.py movement-check --arm` (agent stopped, someone beside the Roomba): it drives back 100 mm, turns left 30°, drives forward 100 mm through the same executor and supervisor a Mate's movement uses, waits for Safe Return Home to bring it Home, judges each step, the stops, the route record, and Home, and records the result for the active semantic key (`limitations`: a guard stop while moving and a failed stop were checked in simulation). Hardware finding (2026-11-15): on the dock the floor sensors read as drops until Safe mode wakes them about 0.6 s later, so the Roomba Driver's `begin_step_measurement` now enters Safe and waits first, and a sequence can start from the dock. Fixed in Safe Return Home: at the origin the Driver plans its own docking (`self_return`), which the route return used to halt on for want of a guard rule; it now hands over to the self-return command and its fixed retry schedule. Also corrected a Safe Return Home test model: Home confirmed in the pass that reaches the deadline counts as returned (requirement 4.4).

  - [x]* 5.2 Add deterministic Roomba integration tests through the shared runtime
    - Run the real bounded verifier/executor and real Safe Return Home supervisor against the existing fake Roomba Driver transport, fake atomic store, and fake clock; never access physical hardware.
    - Cover straight and turn measurement, front and reverse directional guard rules, `100 ms` freshness, `50 ms` monitoring, zero Stop Effects, final-completion persistence, and movement-to-return transfer.
    - Assert Safe Return Home alone creates and owns the session and zero Departure Point, return reconstruction sees only zero origin plus ordered measured linear-distance/turn completions, and bounded code performs no return, Home, alert, raw serial, or session-store work.
    - _Requirements: 1.1-1.3, 1.8-1.14, 3.1-3.12, 4.1-4.11, 5.1-5.5; Initial Acceptance Proof_
    - Note: `test_bounded_movement_roomba.py` runs the real executor and supervisor over the byte-level simulated Roomba from the dock: zero Departure Point, measured completions only, return to the origin and docking, each direction's registry guard at 50 ms, a rear-floor drop mid-step stopping before its cause is written, and the movement check passing, failing without Home, and refusing when unready. 6 more planted bugs, all caught.

- [x] 6. Show bounded movement and sibling return status on the existing device card
  - [x] 6.1 Add the owner-facing bounded movement projection and device-card section
    - Extend the existing World projection and `DeviceCard` in `apps/mission-control/src/MakerPages.tsx` with Durable Owner Enablement, pending/applied state, every Safe Minimum, Model Default, Model Ceiling, declared unit, active value, owner/default source, registry and Driver revisions, return compatibility, semantic validation, readiness failures, and last report time.
    - Show current Movement Session, active step, movement, Stop Effect, terminal reason, and return state without implying that a sent command, completed sequence, or entered return state proves physical success or Home contact.
    - Render the Safe Return Home-owned active missed-return alert before movement controls with programmatic alert semantics and text labels for Body, reason, Absolute Return Deadline, and Home status; consume the sibling projection without creating or modifying alerts.
    - Prevent owner submission outside registry ranges and clearly show rejected-value and persistence-failure details, while keeping local paths, credentials, routine guard history, raw counters, and return geometry out of the view.
    - _Requirements: 5.6-5.8_
    - Note: `apps/mission-control/src/BoundedMovement.tsx`: the device card's `DeviceSafety` renders Safe Return Home's section (its missed-return alert first) and then the Bounded movement section: on/off and pending, readiness in words with every failure, the movement check result, the last movement's state, step, stop, ending and return in words that never claim it got home unless its board confirmed the dock, every Safe Minimum, Model Default, Model Ceiling, unit, value in force and its source, and, for the owner, the switch and inputs bounded by `min`/`max`. A refused change shows the server's complete diagnostics as an alert. Added `GET /api/worlds/:worldId/devices/:deviceId/movement-capability` for any member (read context); changes stay owner-only. Not yet looked at in a browser.

  - [x]* 6.2 Add device-card component and accessibility tests
    - Render default and owner-selected values, both inclusive endpoints, enabled/disabled and pending/applied states, unavailable and validation-required readiness, moving/step/stopping/terminal/return states, and complete rejection details.
    - Verify alert placement before movement controls, `role="alert"` or equivalent semantics, text independent of color, and required Body, reason, deadline, and Home labels.
    - Verify another Mate or Body cannot see or invoke the capability and public/member projections omit private local details and routine sensor history.
    - _Requirements: 1.13, 1.14, 5.6-5.8_
    - Note: `BoundedMovement.test.tsx`: every range and endpoint, sources, on/off, pending, validation-required and unavailable, moving, step, stopping, terminal and return lines, refused-change details, the member view without controls, no private board details, and the sibling alert (with Body, reason, deadline and Home in words) before the movement controls. The GET route's tests are in `movement-capability.test.ts`.

- [x] 7. Checkpoint - Run the complete automated validation suite
  - Require `POSTGRES_TEST_DATABASE_URL` to point to a migrated throwaway PostgreSQL database so database tests run; never use production.
  - Run `npm run build`, then `npm run lint`, then `npm test` in that order.
  - Report each command's pass/fail result and the number of tests run, explicitly confirming that database tests ran. Ensure all tests pass, ask the user if questions arise.
  - Note (2026-11-15): on the crew machine, a fresh scratch PostgreSQL with all migrations (story/bounded-movement-g6 at 3a32a16): `npm run build` passed and the full `npm test` with `POSTGRES_TEST_DATABASE_URL` set ran 847 tests, all passed, none skipped; `npm run lint` passed and 256 device-agent tests passed locally.

- [x] 8. Wire and verify the complete bounded-movement slice
  - [x] 8.1 Wire the cross-stack capability without new runtime services or ownership paths
    - Connect registry and semantic validation state, owner settings, Durable Owner Enablement, World projection, Mate capability exposure, proposal validation, immutable Action Record bytes/digest, approval, claim, local synchronization, digest verification, independent Python validation, the existing ActionRunner ledger, and factual result submission.
    - Inject the existing in-process Safe Return Home supervisor and Driver into bounded execution and keep all Movement Session, zero Departure Point, return, Home, restart recovery, and alert ownership in Safe Return Home.
    - Verify there is one route to movement effects and one terminal transfer: stored approved bytes and digest, local validation, `admit`, `authorize_effect`, stopped/measured/appended steps, and one `movement_ended` call.
    - Add no worker, second ledger, supervisor facade, handoff protocol, session repository, return route service, or generalized Driver/plugin layer.
    - _Requirements: 1.1-1.15, 2.1-2.13, 3.1-3.14, 4.1-4.11, 5.1-5.8_
    - Note: The slice was already connected by groups 1-6: the Mate's turn proposes through `proposeBoundedMovement` (`apps/api/src/channel-work.ts`), the claim carries the stored bytes and digest, and the agent's ActionRunner verifies, runs through the injected executor and Safe Return Home supervisor, and posts one factual result. No worker, ledger, facade, handoff, session repository or Driver layer was added; 8.2 and 8.3 prove the single route.

  - [x]* 8.2 Add deterministic cross-stack integration and regression tests
    - Exercise owner settings and enablement, semantic validation, embodied-Mate capability projection, proposal, Ask/Auto approval, exact approved bytes and digest, claim-once ledger, local drift validation, admission, multi-step execution, completion barriers, guard stop, factual result, return transfer, and device-card refresh with deterministic fakes.
    - Cover offline/restart boundaries, response loss, stale revisions, deactivation races, cross-tenant attempts, duplicate claims/results, final-completion write failure, repeated terminal signals, and existing non-movement action regression behavior.
    - Run database cases only with migrated throwaway PostgreSQL and `POSTGRES_TEST_DATABASE_URL` set. Assert routine guard readings are not durable and every terminal path uses the same sibling-owned session.
    - _Requirements: 1.1-1.15, 2.1-2.13, 3.1-3.14, 4.1-4.11, 5.1-5.8_
    - Note: `apps/api/src/bounded-movement.cross-stack.test.ts` (database only) drives the real stack: the owner's settings, the controller configurations exactly as the routes build them, the real Python agent (`packages/device-agent/cross_stack_board.py`: real SafeReturnHome, BoundedMovement and ActionRunner over a simulated Roomba and fake time) applying and reporting them, Mate exposure, proposal, approval, one claim with the stored bytes, the board's run and Safe Return Home's return, the factual result, a refused second result, and the card's view; then a guard stop, tampered bytes, and tighter local limits, none of which move for refused commands.

  - [x]* 8.3 Add architecture-boundary checks
    - Add static/import tests proving bounded-movement modules do not define or wrap `ReturnSupervisor`, add a seventh supervisor operation, construct or directly persist a Movement Session, create a handoff object, store a nonzero/raw-counter Departure Point, write Open Interface movement commands directly, or implement return, Home, recovery, docking, or alert behavior.
    - Assert production Python remains standard-library-only and uses the repository's existing deferred-annotation setup without annotation-rewrite work.
    - Assert the only imported sibling operations used by bounded movement are `admit`, `authorize_effect`, `append_step_completion`, `append_state_transition`, `record_guard_stop`, and `movement_ended`.
    - _Requirements: 1.8, 3.1, 3.6-3.9, 4.7-4.11, 5.1-5.5_
    - Note: `test_bounded_movement_architecture.py` reads `bounded_movement.py`: only the six supervisor operations, Driver reads only, no supervisor definition or wrapper, nothing from return_home but two phase names and AdmissionRefused, no store, session, return, docking, alert or Open Interface work, standard library only with deferred annotations; and TypeScript normalization stays model-neutral.

- [x] 9. Final checkpoint - Run the complete automated validation suite
  - Require `POSTGRES_TEST_DATABASE_URL` to point to a migrated throwaway PostgreSQL database so database tests run; never use production.
  - Run `npm run build`, then `npm run lint`, then `npm test` in that order after all selected implementation and optional test tasks are complete.
  - Report each command's pass/fail result and the number of tests run, explicitly confirming that database tests ran. Ensure all tests pass, ask the user if questions arise.
  - Note (2026-11-15): on the crew machine, a fresh scratch PostgreSQL with all migrations (story/bounded-movement-g8 at d15ca25, Python 3.9): `npm run build` passed and the full `npm test` with `POSTGRES_TEST_DATABASE_URL` set ran 849 tests, all passed, none skipped, including the cross-stack test that runs the real Python agent; `npm run lint` passed and 263 device-agent tests passed locally. Not yet run on the real Roomba: `animates_agent.py movement-check --arm` with the owner present.
  - Note (2026-11-16): first supervised Movement Validation on the real Roomba 960, agent 0.3.0, with the owner present.
    - **First run: failed.** The three moves were right: reverse 106.9 mm, left 33.1°, forward 107.6 mm.
      - It ended about 6 cm from the dock, turned. Safe Return Home's route return turned to face home, and its forward guard read `lightBumperAboveThreshold`, which was the dock itself. A silent sensor read where it stopped showed beacon 161 and the right light bumper lit.
      - The return was treated as a blocked path. It stopped and raised the missed-return alert, as designed.
    - **Fix (#38):** within 150 mm of the departure point with the dock's beacon in view, the Roomba Driver's route return hands over to Seek Dock (`self_return`). It used to do that only within 30 mm. The check's "routine readings" detail now says when a stopping reading was saved.
      - No policy, manifest, or validation key changed, so Safe Return Home's saved validation stayed valid.
      - Tests replay the real completions, and both new tests fail with the old 30 mm rule.
    - **Rerun with #38 deployed: passed.** Reverse 107.1 mm, left 33.2°, forward 107.1 mm. All 3 stops were answered, and only the zero origin and the 3 ordered completions were saved. Seek Dock docked it, and Safe Return Home ended `returned` on packet 34.
      - The board saved the result for semantic key `06dc4ac8…`.
      - The device card shows "Ready: its Mate can propose short moves for you to approve." and "Movement check on this device: passed."
    - Built by Claude (Claude Code).

- [x] 10. Turn guard, guard re-reads, partial steps and undocking (2026-11-24)
  - The return policy gains a `turn` directional guard (bumper, wheel drop, cliff; no light bumper). `TURN_GUARD` in `packages/domain/src/bounded-movement.ts`; policy validation and the semantic validation key use `turn` for turn directions when the policy has it, else `forward`, and `movement_state` in `bounded_movement.py` falls back the same way. The Roomba 960 manifest maps left and right to `turn` (Driver revision `roomba-960-oi-2`).
  - `_checked_guard` reads a late, stale, unavailable, mismatched or invalid guard reading once more before it refuses or stops anything; an unsafe one is not read again.
  - A guard stop calls `record_guard_stop` with the resulting phase `moving`; `movement_ended` then decides between waiting in a loop and returning (Mates Choose to Move Requirement 9.7).
  - `_record_partial` measures a step a guard stopped part-way after the stop, adds it to `stepMeasurements` with `partial: true`, and saves it as that step's Step Completion.
  - `_should_undock` and `_undock`: a new sequence on the Home Base always first runs a 250 mm reverse and a 180° turn at 100 mm/s as steps of their own, reported under `undock`. The Home zone (Mates Choose to Move 4.11) stops a turn, or a straight move toward home, within 200 mm of home. `validation_sequence` is now forward, turn, forward (after the undock), and `movement_check_results` adds `clear of home`. The bound steps keep positions from 1; their Step Completions number on after the undock steps.
  - Tests: `test_bounded_movement_executor.py` (undocking on the Home Base, none away from it or after a first reverse, a guard stop while undocking, the guard re-read), `test_bounded_movement_roomba.py` (a step a cliff stopped saved as a partial completion), `test_guard_supervision.py`, `bounded-movement.cross-stack.test.ts` (a guard stop with nowhere to send its Look_Again returns on `look_again_undelivered`). No test covers the turn guard's policy entry directly; `movement-return-policy.test.ts` changed only for the new timing bound.
  - After deploy: the policy and Driver revision change give a new validation key, so the supervised Movement Validation must be run again on the device.
  - _Requirements: 3.2, 3.15, 4.3, 4.7, 4.12, 4.13_

## Notes

- Tasks marked with `*` are optional automated test tasks and can be skipped for a faster implementation. Production validation, persistence, movement, safety, and ownership boundaries are not optional.
- TypeScript property tests use fast-check and Python property tests use Hypothesis as a development-only dependency. Every property runs at least 100 generated cases and includes the exact design property label.
- Deterministic tests use fakes and never open serial hardware, move a physical device, or call paid or live services.
- Database tests require all migrations on a throwaway PostgreSQL database and `POSTGRES_TEST_DATABASE_URL` set; skipped database tests do not satisfy a checkpoint.
- Bounded Movement imports the six-operation Safe Return Home `ReturnSupervisor` directly. Safe Return Home remains the only owner of the Driver implementation, Movement Session, local session store, session-relative zero Departure Point, return processing, Home evidence, interrupted recovery, and missed-return alerts.
- The approved-command digest covers the exact bytes stored by TypeScript and dispatched through the existing action path. Python verifies those bytes and then independently validates the source sequence and totals under active local policy; no byte-identical normalization corpus or exact cross-language normalized-plan equality is required.
- Every completed step, including the final step, follows the same barrier: Stop Effect, measured linear distance and turn, durable `append_step_completion`, then later propulsion or `movement_ended`.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "3.1"] },
    { "id": 1, "tasks": ["1.2"] },
    { "id": 2, "tasks": ["2.1"] },
    { "id": 3, "tasks": ["1.3", "1.4", "2.2", "2.3", "3.3"] },
    { "id": 4, "tasks": ["3.2", "4.2", "6.1"] },
    { "id": 5, "tasks": ["3.4", "4.1", "6.2"] },
    { "id": 6, "tasks": ["4.3", "4.7"] },
    { "id": 7, "tasks": ["4.4", "4.8", "4.9"] },
    { "id": 8, "tasks": ["4.5", "4.11", "4.12"] },
    { "id": 9, "tasks": ["4.6", "4.10", "4.13"] },
    { "id": 10, "tasks": ["4.14", "5.1"] },
    { "id": 11, "tasks": ["5.2"] },
    { "id": 12, "tasks": ["7"] },
    { "id": 13, "tasks": ["8.1"] },
    { "id": 14, "tasks": ["8.2", "8.3"] },
    { "id": 15, "tasks": ["9"] },
    { "id": 16, "tasks": ["10"] }
  ]
}
```
  - 2026-11-25: Roomba 960 limits raised (forward 1,500/3,000 mm, Aggregate_Distance 4,000/6,000 mm, Planned_Movement_Time 45/60 s; reverse and speed unchanged); the owner's labels read Steps per move, Distance per move, Time per move; `MAX_STEP_TRAVEL_MM` 4,000; the shared approved-command and status-report fixtures regenerated. Needs a new supervised movement check after deploy.
