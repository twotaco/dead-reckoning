# Implementation Plan: Dead Reckoning

> **Frozen on 2026-11-13.** This spec records the Dead Reckoning proof of concept as built to that date, and is the one story in the [Foundation epic](../../../docs/epics/foundation.md). The implementation moved from the gateway and Investigation design described here to a board and Channel design; the dated notes in `tasks.md` say where.
>
> Do not edit it. Open work now lives in the epics under `docs/epics/`. A change to anything described here becomes a story in an epic; that story says which requirements it replaces, and the "Replaced requirements" table in `requirements.md` records it. Adding a row to that table is the only edit this spec receives.

## Overview

This plan implements the approved TypeScript design in fast experiential increments. Work starts with hardware and cloud truth, a minimal forced-RLS tenant foundation, and a small local experience in which seeded Moulder and Scullery respond separately to one fixed or manually supplied Observation through Amazon Bedrock and appear in Mission Control with persisted continuity. The next increments connect one validated real Observation, add browser-independent checkpoint driving, execute one exactly approved bounded physical action, and classify its result from independent post-action evidence.

The plan deliberately avoids holding PostgreSQL transactions or row locks across Bedrock, S3, gateway, network, or physical-device I/O. External calls use frozen snapshots and expected checkpoint versions, followed by short compare-and-swap transactions. Early tests concentrate on tenant isolation, pooled context reuse, exact approval and single execution, stale inference protection, and evidence-based outcomes. Broader generated, UI-combination, adapter-substitution, persistence-combination, and submission-validator suites are optional hardening after the vertical slice works.

## Tasks

- [ ] 1. Establish the workspace, service viability, and immediate hardware truth
  - [x] 1.1 Create the minimal TypeScript workspace and single-run developer commands
    - Create focused packages for domain/application code, Fastify API, React/Vite Mission Control, PostgreSQL access, Environment Gateway, narrow hardware probes, and test support.
    - Add build, type-check, lint, migration, and `vitest --run` commands without queues, schedulers, resident web service workers, microservices, IoT Core, or generic connector infrastructure.
    - _Requirements: 12.4, 16.3, 16.4, 18.19_
  - [x] 1.2 Implement executable cloud-baseline smoke checks
    - Add small commands that verify Supabase PostgreSQL connectivity, Supabase Auth token verification prerequisites, web service runtime assumptions, Bedrock model/region access and structured response viability, and private S3 credentials/IAM assumptions.
    - Fail closed with redacted output and record explicit go/no-go findings without building full service integrations yet.
    - _Requirements: 1.4, 16.1-16.8, 17.14_
  - [x] 1.3 Implement the host and local-network baseline probe
    - Add a narrow executable probe that records host runtime, outbound HTTPS, local-network reachability, restart behavior, and sanitized limitations needed by the Environment Gateway.
    - Emit a machine-readable Capability Manifest result without credentials, private addresses, or installation details.
    - _Requirements: 1.3, 2.1-2.4, 16.8_
  - [x] 1.4 Implement and run a narrow Roomba 960 viability probe
    - Probe telemetry and one bounded command candidate independently using a disposable script with supervised stop, timeout, disconnect, and no-retry safeguards.
    - Record Available, Unavailable, or Unverified findings and limitations promptly; do not build a complete adapter before protocol and exact-device viability are known.
    - _Requirements: 2.1-2.4, 2.7, 6.1, 7.6, 7.7_
  - [x] 1.5 Implement and run a narrow Tapo C520WS frame-observation probe
    - Test one frame capture path, source/receive timing, reconnect behavior, and sanitized evidence output; treat stream, event, and PTZ capabilities separately.
    - Record fast go/no-go findings in the Capability Manifest without promoting unverified capabilities.
    - _Requirements: 2.1-2.4, 2.7, 19.7, 19.8_
  - [x] 1.6 Implement and run a narrow owned smart-light or switch fallback probe
    - Test one allowlisted low-risk state transition and an independent observation path with manual stop, timeout, and no-silent-retry behavior.
    - Emit Unavailable or Unverified when no suitable owned device is configured or the observed behavior is insufficient.
    - _Requirements: 2.1-2.5, 2.7, 6.1, 7.3-7.5_
  - [x] 1.7 Implement the observation/action selection gate and focused adapter promotion
    - Consume the probe results and select one validated Observation path plus one independently observable bounded action path; allow Roomba, Tapo, or smart-device combinations, including a disclosed fallback in which Moulder asks another Mate whose Body can act.
    - Promote only the selected viable paths into narrow adapter modules. If no pair is viable, keep fake input enabled and record the real-device slice as Incomplete rather than simulating success.
    - _Requirements: 2.5-2.7, 5.5, 5.9, 11.2, 12.1, 12.5_
  - [ ] 1.8 Run the probes on the real devices and tighten what counts as proof
    - Moved on 2026-11-13 to the Devices and Bodies epic, story "Prove Moulder’s Body on the real path" (`docs/epics/devices-and-bodies.md`).
    - Run `packages/hardware-probes/scripts/roomba_usb_check.py` on the Pi to learn whether the USB port accepts Open Interface commands. Then run Roomba telemetry, the Tapo frame capture, and the supervised bounded command with real configuration, and commit the sanitized manifests. Tasks 1.4 to 1.6 built the probes, but every recorded finding is still `attempted: false`.
    - Require the command check to demonstrate that the robot stopped, using telemetry or direct observation. Disclose a fallback only when Moulder actually asks another Mate's Body to act instead of his own.
    - _Requirements: 2.1-2.4, 2.8, 12.1_

- [x] 2. Build the minimal tenant, identity, and forced-RLS foundation
  - [x] 2.1 Write the initial compact PostgreSQL migrations and hackathon seed
    - Create only the records needed for the first increments: global Device Model, Organization, Environment, app User, Membership, service principals, Mates, Provider/capability/Permission identity, Observation, Investigation, Processing Checkpoint, Action Record, and compact JSON continuity/Case History fields.
    - Seed one Organization, one Environment, one Administrator or Operator Membership, Moulder, Scullery, one Background Agent principal, and one Environment Gateway principal with stable IDs and no tenant-administration UI.
    - _Requirements: 1.1-1.5, 3.1-3.3, 10.2-10.4, 17.1-17.9, 17.18, 17.19, 18.15, 19.1, 19.2_
  - [x] 2.2 Implement least-privilege runtime roles, forced RLS, and same-scope references
    - Use non-owner `NOBYPASSRLS` runtime roles, enable and force RLS on tenant tables, and add fail-closed policy helpers for Interactive User, Background Agent, and Environment Gateway scopes.
    - Add matching Organization and applicable Environment constraints for the initial schema while keeping global Device Models read-only and tenant-free.
    - _Requirements: 17.10-17.18, 17.20, 17.21, 19.4-19.6_
  - [x] 2.3 Implement the short contextual transaction runner and minimal repositories
    - Establish verified principal, Organization, authorized Environments, role/scope, and operation with transaction-local settings before exposing repositories.
    - Ensure commit, rollback, callback failure, and pooled connection reuse clear context; prohibit tenant repositories from accepting bare pooled clients.
    - _Requirements: 17.14, 17.20, 17.22-17.24_
  - [x] 2.4 Implement Supabase user authentication and separate service-principal resolution
    - Verify Supabase access-token signature, issuer, audience, expiry, and subject before mapping to the internal User and active Membership.
    - Verify short-lived gateway identity separately, load its persisted scope, and select the Background Agent server-side for Investigation work.
    - _Requirements: 6.8, 16.2, 17.2, 17.3, 17.10-17.13, 18.2, 18.3_
  - [x] 2.5 Add the focused tenant-isolation and pooled-context integration test
    - Reuse pooled connections across two Organizations, multiple Environments, user roles, Background Agent, Environment Gateway, commit, rollback, missing context, and thrown callbacks.
    - Verify cross-tenant reads/writes/references reveal or change nothing, prior context never authorizes the next transaction, and same-scope operations still work.
    - _Requirements: 17.10-17.17, 17.20-17.24, 19.4-19.6_

- [x] 3. Deliver the first local Moulder-and-Scullery experience
  - [x] 3.1 Implement minimal character, Observation, interpretation, and continuity schemas
    - Define stable Mate IDs, compact seeded profiles, beliefs, goals, relationship state, Memories, factual Observations, citations, and explicit fact/character-interpretation/speculation labels.
    - Keep Provider, Observation, action, Environment, and Mate identities distinct and exclude private configuration from all character/model-facing shapes.
    - _Requirements: 1.1, 1.4-1.8, 3.1-3.5, 8.1-8.4, 19.1-19.3_
  - [x] 3.2 Implement the portable CharacterModel and Bedrock adapter
    - Add separate interpretation calls for Moulder and Scullery with application-side schema/citation validation, bounded timeout handling, and a deterministic fake for local iteration.
    - Keep Bedrock-specific request formatting, model selection, response extraction, and errors behind the provider-independent interface.
    - _Requirements: 3.4, 3.5, 5.2, 5.3, 16.5, 16.6, 16.10, 16.11_
  - [x] 3.3 Implement a fixed or manually supplied Observation character flow
    - Accept one safe local factual Observation, load both seeded characters, invoke separate character turns, persist attributed responses and one basic grounded continuity update or explicit unchanged state.
    - Use compact JSON aggregates and deterministic validation; do not require S3, a generalized Provider registry, unattended execution, or a physical action for this increment.
    - _Requirements: 3.3-3.7, 4.1-4.5, 4.13, 4.14, 5.2-5.4, 8.2-8.4_
  - [x] 3.4 Implement the minimal Fastify API and Mission Control page
    - Expose the seeded Mates, submitted Observation, separate responses, fact/interpretation/speculation labels, current continuity, and explicit unavailable/error states in one small runnable page.
    - Authenticate through the approved boundary when configured, while supporting deterministic local fixtures for rapid iteration and no direct privileged browser database access.
    - _Requirements: 3.7, 3.8, 8.5-8.8, 9.1-9.4, 9.8, 16.2, 16.3_
  - [x] 3.5 Add a deterministic first-experience and restart smoke test
    - Exercise one fixed Observation through both character turns and verify attribution, citations, basic continuity persistence, redacted projections, and restoration after API/browser restart.
    - Keep the test small and deterministic; do not build broad generated continuity, UI-combination, or adapter-substitution suites yet.
    - _Requirements: 1.4, 3.6, 3.8, 8.7-8.9, 10.5-10.8_

- [ ] 4. Checkpoint - Ensure the first character experience works
  - Moved on 2026-11-13 to the Hackathon Submission epic, story "Apply the Release Gate and final checkpoints" (`docs/epics/hackathon-submission.md`).
  - Ensure all tests pass, ask the user if questions arise.

- [x] 5. Connect one validated real Observation source
  - [x] 5.1 Implement the selected narrow Observation adapter
    - Convert only the Observation path selected by the Capability Manifest gate into a focused gateway adapter with sanitized configuration and explicit unavailable behavior.
    - Keep unselected probes disposable and avoid a generalized discovery or connector framework.
    - _Requirements: 2.5-2.7, 10.2, 16.9, 19.2, 19.3, 19.14_
  - [x] 5.2 Implement idempotent normalized Observation ingest
    - Derive ownership from the authenticated gateway and persisted Provider, validate provider kind/source identity/source-time status, assign receive time, and persist the immutable fact before acknowledging.
    - Return the existing Observation for equivalent retries and reject conflicting idempotency-key reuse or cross-scope references atomically.
    - _Requirements: 18.1, 19.3-19.8_
  - [x] 5.3 Route the real Observation through the character experience
    - Replace only the local Observation boundary with the selected adapter and show the genuine physical Observation, source/time provenance, and separate Moulder/Scullery interpretations in Mission Control.
    - Retain the deterministic input path for development and clearly label unavailable or unverified live data.
    - _Requirements: 5.1-5.4, 8.5-8.8, 9.3, 9.8, 9.9_
  - [x] 5.4 Implement explicit fallback and incomplete behavior
    - Select a disclosed validated fallback when the preferred Observation path is unavailable; otherwise persist the failed step, reason, available evidence, and incomplete Case History state.
    - Never upgrade a capability based only on connectivity or replace genuine evidence with generated data.
    - _Requirements: 2.5-2.7, 5.9, 5.10, 13.8_

- [ ] 6. Add browser-independent checkpoint driving with short external-call transactions
  - [x] 6.1 Implement the minimal Investigation and Processing Checkpoint state machine
    - Create an Investigation and open Case History from a qualifying Observation, persist one pending step and expected version at a time, and model durable Waiting For Approval, Completed, and Incomplete outcomes.
    - Keep resumable progress in PostgreSQL rather than browser state, web service process memory, or a resident worker.
    - _Requirements: 5.7, 10.3, 16.4, 16.15, 18.2, 18.3, 18.11, 18.15, 18.17-18.19_
  - [x] 6.2 Implement the snapshot-infer-compare-and-swap pattern
    - Open a short contextual transaction to authorize the principal and load a frozen inference input snapshot, evidence IDs, effect identity, and checkpoint version; commit and close it before calling Bedrock.
    - Call Bedrock with no PostgreSQL transaction or row lock held, then open a new short contextual transaction to validate citations/output and apply it only through an expected-version compare-and-swap update.
    - Discard or re-evaluate stale responses without overwriting newer state, and use the same accepted effect identity on safe retry.
    - _Requirements: 10.6-10.8, 16.4, 18.4, 18.5, 18.11, 18.13, 18.16, 18.20, 18.22_
  - [x] 6.3 Implement bounded advance and pending-work API routes
    - Authorize the gateway trigger, select the Background Agent server-side, attempt at most one checkpoint-defined model or deterministic transition, and return success only after the short apply transaction commits.
    - Make duplicate or concurrent expected-version requests idempotent and persist terminal/waiting state before reporting it.
    - _Requirements: 16.4, 16.15, 18.2-18.4, 18.10-18.12, 18.16-18.20, 18.22_
  - [x] 6.4 Implement the outbound gateway spool and checkpoint driver
    - Persist outbound envelopes before transmission, deliver them idempotently with bounded backoff, query pending work after restart, and issue one bounded advance request at a time until a durable terminal/waiting state is returned.
    - Accept no public inbound control connection and keep character/tenant-authoritative state, credentials, and private addresses out of the spool.
    - _Requirements: 10.5, 16.8, 18.1, 18.2, 18.12, 18.18, 18.19_
  - [x] 6.5 Add the focused delayed-inference and stale-response integration test
    - Delay a fake CharacterModel call and prove the authorizing/load transaction has committed and its row locks are absent while inference is pending.
    - Advance the checkpoint concurrently, then prove the delayed stale response fails compare-and-swap and cannot overwrite or duplicate newer work.
    - _Requirements: 10.6-10.8, 18.13, 18.16, 18.20, 18.22_
  - [x] 6.6 Add a practical gateway restart and duplicate-delivery integration test
    - Cover offline spooling, equivalent replay, lost API response after commit, gateway restart, and reconstruction from PostgreSQL without an open browser or web service background loop.
    - Verify the committed checkpoint prefix and character effects are not duplicated.
    - _Requirements: 10.5, 18.11-18.13, 18.18-18.20_
  - [-] 6.7 Connect one thin real path over HTTP
    - Moved on 2026-11-13 to the Devices and Bodies epic, story "Prove Moulder’s Body on the real path" (`docs/epics/devices-and-bodies.md`).
    - Checked against the code on 2026-11-13: partly done. The board path delivers real Observations over HTTP. Missing: an explicit fixture flag (the API falls back silently), removal of the in-memory path, and a route that starts an Investigation.
    - Wire the server to PostgreSQL, authentication, Bedrock, and the bounded coordinator, requiring an explicit local flag for fixture mode. Add a runnable gateway process with an HTTP client, gateway token issuance, seeded Provider and capability records, and a route that starts an Investigation from a qualifying Observation.
    - Show the result on the World page from PostgreSQL through Supabase sign-in and ordinary polling, then remove the in-memory path. Target: a real Observation reaches the Mate whose Body captured it and appears in the hosted UI by November 15.
    - Done so far: the hosted Mission Control keeps Mate continuity and every character turn in PostgreSQL (`app.character_turn`), written by the workspace's character agent under RLS. Turns record whether the input was a genuine Observation or typed in Mission Control. The in-memory path remains for local runs without a database.
    - _Requirements: 5.1-5.3, 10.5, 16.1-16.5, 18.1-18.4, 18.19_
  - [-] 6.8 Add Mate conversations and the decision rule
    - Moved on 2026-11-13 to the Mates and the Channel epic, story "Complete Channel decisions and investigation openings" (`docs/epics/mates-and-the-channel.md`).
    - Checked against the code on 2026-11-13: partly done. `channel-work.ts` runs the capturing Mate first and the Director one turn at a time. Missing: `make_decision` with a cited challenge, image bytes for Mates an image is shared with, interpretation and speculation labels, and an Incomplete state.
    - Run cases inside the Channel from tasks 17.3 and 17.4: the capturing Mate says what it sensed, the Director gives the next turns one message at a time, and `make_decision` runs for the Mate whose Body or Shared Tool would act, requiring a physical proposal to address another Mate's cited challenge when they disagree. Send Visual Evidence as image bytes only to the capturing Mate and to Mates it shares the image with, and label any description of it as interpretation or speculation.
    - Persist bounded retry state so a repeatedly failing model step reaches Incomplete, and let one stuck Investigation not block others during pending-work recovery.
    - _Requirements: 4.14, 5.4, 5.9, 5.11-5.13, 8.10, 18.10, 18.11_
  - [-] 6.9 Develop character voice and a provider-valid schema
    - Moved on 2026-11-13 to the Mates and the Channel epic, story "Complete character voice validation" (`docs/epics/mates-and-the-channel.md`).
    - Checked against the code on 2026-11-13: partly done. Voice, lens and sample lines are in `packages/application/src/channel.ts`. Missing: temperature on Channel calls, and a smoke check that sends the real schema.
    - Align the seeded profiles and continuity with `.kiro/steering/dead-reckoning-world.md`, including each Mate's worldview and voice. Write profile-driven voice guidance and use a non-zero temperature for narrative turns. Review output by hand against a small fixed set of Observations.
    - Restrict the Bedrock schema to its supported subset, keep the removed constraints in application validation, set a 120-second model timeout, and make the smoke check send the production schema.
    - _Requirements: 3.2, 3.4, 3.7, 8.4, 16.10_

- [ ] 7. Add one exactly approved bounded physical action
  - [x] 7.1 Implement the minimal capability, Permission, and Action Record policy
    - Require the selected physical Installed Device, exact Available capability, same-scope Mate/Provider/Environment, explicit Permission, schema-valid parameters, hard limits, stopping condition, purpose, and intended observable result.
    - Persist a concise proposal and blocked reason without exposing private Provider configuration.
    - _Requirements: 2.5, 5.5, 6.1, 6.4, 6.7, 10.4, 11.4, 19.10, 19.11_
  - [x] 7.2 Implement exact Human Approval and rejection endpoints
    - Checked against the code on 2026-11-13: done. `decide_device_action` (migration 20) with role, expiry and pending-only checks; the route is in `apps/api/src/app.ts`. It covers Channel proposals; the command is fixed when proposed.
    - Add simple approve and reject endpoints for capabilities set to Ask, verifying an active Administrator or Operator Membership and storing the decision with the action's bounds, expiry, and one execution.
    - Refuse a claim when approval is absent, expired, already used, or the action changed. No canonical hashing is needed.
    - _Requirements: 6.1-6.4, 6.6, 6.8, 18.7, 18.8_
  - [x] 7.3 Implement atomic command claim without spanning network or device I/O
    - Checked against the code on 2026-11-13: done. `claim_device_action` (migration 19) claims in one statement with `SKIP LOCKED`; a claim is never issued twice, and a restart reports the action as uncertain.
    - Use one short contextual compare-and-swap transaction to authorize and persist a one-time server claim, then commit and close before returning the bounded command to the gateway.
    - Never hold a PostgreSQL transaction or row lock while waiting on gateway polling, network delivery, device response, or physical execution; resume uncertain/transmitted commands with observation instead of retransmission.
    - _Requirements: 6.5, 6.6, 7.6, 7.7, 18.14, 18.21_
  - [-] 7.4 Implement the gateway command ledger and selected physical adapter execution
    - Moved on 2026-11-13 to the Devices and Bodies epic, story "Complete the gateway command ledger and safety proof" (`docs/epics/devices-and-bodies.md`).
    - Checked against the code on 2026-11-13: partly done, nearly complete. The device agent writes a ledger before any device I/O, clamps runs to 10-120 seconds and docks on restart. Missing: the ledger covers the bounded run only, not Find or Send home; the Safe Stop result is not confirmed; result reporting gives up after 20 tries.
    - Persist the command ID and a pre-execution marker before device I/O, and enforce a hard time limit on the action at the gateway.
    - Perform physical-device I/O outside every PostgreSQL transaction, execute a command ID at most once, and spool the sanitized response or uncertainty after the call returns.
    - On restart with a started command and no durable result, attempt one Safe Stop before other work for that device, record the result, and tell the operator to use the physical controls if it is unconfirmed.
    - _Requirements: 6.4-6.6, 6.9, 6.10, 7.1, 7.2, 7.6, 7.7, 18.14, 18.21_
  - [-] 7.5 Add the focused single-execution safety test
    - Moved on 2026-11-13 to the Devices and Bodies epic, story "Complete the gateway command ledger and safety proof" (`docs/epics/devices-and-bodies.md`).
    - Checked against the code on 2026-11-13: partly done. `device-action.integration.test.ts` covers claimed-once, no approval, busy and wrong board. Missing: concurrent claims, a lost response, restart with Safe Stop, and an unavailable capability.
    - Use a fake device to exercise a concurrent claim, a lost response, and gateway restart with one Safe Stop, plus an Ask action with no approval and an unavailable capability.
    - Prove device I/O occurs at most once per command, with no transaction or row lock held during delayed fake device I/O.
    - _Requirements: 2.5, 6.3, 6.6, 6.9, 18.14, 18.21_
  - [-] 7.6 Implement the minimal approval sheet and action timeline
    - Moved on 2026-11-13 to the Devices and Bodies epic, story "Complete approvals and mobile alerting" (`docs/epics/devices-and-bodies.md`).
    - Checked against the code on 2026-11-13: partly done. The Channel shows a proposal with what, state, outcome and summary. Missing: Provider, capability status, Permission, parameters, stop condition, expiry, the one-execution limit and the separate stages.
    - Display the requesting Mate, Provider, capability status/limitations, Permission, purpose, parameters, stopping condition, intended result, expiry, one-execution limit, approval status, claim, and blocked/unavailable reason.
    - Keep command transmission, device response, post-action Observation, and outcome as visibly separate stages.
    - _Requirements: 2.6, 6.1, 9.5-9.8_
  - [x] 7.7 Add the World's Autonomy Setting and Operating Hours
    - Checked against the code on 2026-11-13: done. Every bullet is built and tested (migration 21, the Director form, `device-action.integration.test.ts`).
    - Store Setting up or Live, and optional Operating Hours, with the World's Director settings, defaulting to Setting up and all day. Live runs a Mate's proposal on its own only for an Available capability tested on the exact device, inside the hours. A request from a member who may approve counts as approval for the one action proposed in answer.
    - Expose smart door locks as read-only state with no unlock action. Show the settings in Mission Control.
    - Done (2026-11-12): migration 21; mode and hours in the Director form; Heartbeats only inside the hours; the Director asks for actions only when the World acts on its own; unasked, a Body acts at most once per Heartbeat interval. Investigation-era checkpoint transitions are untouched; Channel proposals don't use them.
    - _Requirements: 6.11-6.16_
  - [ ] 7.8 Add the approval alert
    - Moved on 2026-11-13 to the Devices and Bodies epic, story "Complete approvals and mobile alerting" (`docs/epics/devices-and-bodies.md`).
    - After Waiting For Approval commits, attempt one email or push notification containing only a link to Mission Control. Make the approval sheet usable at phone width.
    - _Requirements: 9.11, 18.23, 18.24_

- [ ] 8. Observe the result and complete the compelling vertical slice
  - [-] 8.1 Implement post-action Observation ingest and the pure outcome classifier
    - Moved on 2026-11-13 to the Devices and Bodies epic, story "Classify outcomes from post-action evidence" (`docs/epics/devices-and-bodies.md`).
    - Checked against the code on 2026-11-13: partly done. The board judges an outcome from Roomba telemetry and `finish_device_action` stores it. Missing: a pure classifier, a preference for evidence from a different source, and a link from Observations to the Action Record. Find reports `successful` once the command is sent, with no evidence, which Property 7 forbids.
    - Ingest post-action evidence, preferring a different source than the commanded device, through the normalized Observation boundary after network/device calls have completed.
    - Return Successful only for sufficient matching evidence, Failed only for sufficient contradictory evidence, and Inconclusive for missing, stale, ambiguous, or insufficient evidence.
    - _Requirements: 7.1-7.7, 18.14_
  - [ ] 8.2 Add the focused acknowledgment-versus-outcome safety test
    - Moved on 2026-11-13 to the Devices and Bodies epic, story "Classify outcomes from post-action evidence" (`docs/epics/devices-and-bodies.md`).
    - Generate concise deterministic cases for no transmission, transmission only, acknowledgment only, matching evidence, contradictory evidence, missing evidence, and post-send connectivity loss.
    - Prove transmission or device acknowledgment alone can never produce Successful or Failed.
    - _Requirements: 7.1-7.7_
  - [ ] 8.3 Implement grounded continuity, per-Mate Memory Decisions, and Case History finalization
    - Moved on 2026-11-13 to the Mates and the Channel epic, story "Grounded memory and continuity" (`docs/epics/mates-and-the-channel.md`).
    - Validate known citations, Mate attribution, allowed Belief/Goal/Relationship changes, prior-Memory influence, uncertainty, and fact/interpretation/speculation labels.
    - Persist exactly one qualitative Memory Decision per participant, create a Memory only for `create_memory`, and atomically finalize completed or incomplete Case History, continuity, Investigation, and checkpoint state in a short transaction.
    - _Requirements: 4.1-4.14, 5.6-5.10, 10.3, 10.6-10.8, 18.5, 18.6, 18.13, 18.17_
  - [ ] 8.4 Wire the fake-backed and selected-hardware vertical-slice runners
    - Moved on 2026-11-13 to the Hackathon Submission epic, story "Run the complete demonstration and build real history" (`docs/epics/hackathon-submission.md`).
    - Exercise genuine Observation, separate Mate turns, disagreement/decision, the action's Ask or Auto path, one command attempt, result Observation, honest outcome, Case History, both Memory Decisions, and at least one grounded continuity outcome.
    - Preserve the same workflow with deterministic fakes; when selected hardware becomes unavailable, disclose fallback or finalize Incomplete instead of simulating success.
    - _Requirements: 5.1-5.10, 12.1-12.3, 13.1-13.8, 16.15, 18.1-18.9_
  - [ ] 8.5 Run at home and build real history
    - Moved on 2026-11-13 to the Hackathon Submission epic, story "Run the complete demonstration and build real history" (`docs/epics/hackathon-submission.md`).
    - Keep the gateway running at home so genuine Investigations accumulate, and capture one later Investigation on a separate day that visibly uses a Memory from an earlier one. This cannot be recreated in the final days.
    - _Requirements: 4.5, 9.4, 12.7, 13.3_

- [ ] 9. Checkpoint - Ensure the vertical slice works end to end
  - Moved on 2026-11-13 to the Hackathon Submission epic, story "Apply the Release Gate and final checkpoints" (`docs/epics/hackathon-submission.md`).
  - Ensure all tests pass, ask the user if questions arise.

- [ ] 10. Harden tenancy, references, media, and safe projections
  - [-] 10.1 Complete the lean schema and same-scope reference constraints needed by the working slice
    - Moved on 2026-11-13 to the Keeping Worlds Private epic, story "Close database and media privacy constraints" (`docs/epics/keeping-worlds-private.md`).
    - Checked against the code on 2026-11-13: partly done. `media_object`, `embodiment` and `external_source` exist with composite Organization and Environment keys. Missing: a foreign key from media to Observations, and immutability guards.
    - Add evidence/media metadata, embodiments, external-source subtype, remaining ownership columns, immutable factual-record guards, and compact validated Investigation/continuity aggregates only where the working flow uses them.
    - Enforce matching Organization and applicable Environment across Observations, evidence/media, permissions, embodiments, investigations, checkpoints, and actions.
    - _Requirements: 1.1-1.3, 10.3, 17.5-17.9, 17.16-17.18, 19.1-19.6_
  - [-]* 10.2 Extend the focused RLS integration matrix to all implemented tenant tables
    - Moved on 2026-11-13 to the Keeping Worlds Private epic, story "Complete tenancy and redaction coverage" (`docs/epics/keeping-worlds-private.md`).
    - Checked against the code on 2026-11-13: partly done. Isolation tests cover organization, environment, mate, provider and observation. Missing: media, episodes, the Channel, embodiments, pending work, controllers and actions.
    - Reuse the existing pooled-context test across the completed schema and verify unauthorized reads, writes, ownership changes, deletes, and references fail atomically for all three principal types.
    - Keep this suite focused on database-boundary isolation rather than broad generated application combinations.
    - _Requirements: 17.10-17.17, 17.20-17.24_
  - [-] 10.3 Implement private S3 evidence-media flows with no transaction spanning transfer (moved earlier)
    - Moved on 2026-11-13 to the Keeping Worlds Private epic, story "Close database and media privacy constraints" (`docs/epics/keeping-worlds-private.md`).
    - Checked against the code on 2026-11-13: partly done. Stills are stored in S3 and served, and no transaction spans the transfer. Missing: the pending-then-finalize flow, presigned transfer, and the unavailable state.
    - Add only the media metadata table this flow needs. This runs before the vertical slice because the Tapo capability cannot be marked Available without evidence upload, and the Mates need the frames.
    - In one short contextual transaction, authorize and create server-keyed pending metadata, then commit before issuing or using a short-lived constrained presigned transfer.
    - After S3 transfer completes outside PostgreSQL, use a new short contextual transaction to verify/finalize metadata; retain explicit unavailable-artifact state and never expose bucket listing, object keys, credentials, or signed URLs in model/public/log projections.
    - _Requirements: 1.4, 9.8, 9.9, 10.3, 16.7, 17.6_
  - [-] 10.4 Implement centralized redacted projections and privacy smoke checks
    - Moved on 2026-11-13 to the Keeping Worlds Private epic, story "Complete tenancy and redaction coverage" (`docs/epics/keeping-worlds-private.md`).
    - Checked against the code on 2026-11-13: partly done. Redaction and canary tests exist in several places. Missing: one central projection, and coverage of Action Records, Case Histories, logs and exports.
    - Produce safe DTOs for Device Models, Mates, Providers, Observations, Action Records, Case Histories, logs, Bedrock requests, Mission Control, and demo exports.
    - Add canary smoke checks for credentials, private addresses, installation details, secret references, and presigned URLs without creating a broad generated suite.
    - _Requirements: 1.2-1.4, 8.1, 8.9, 17.18_

- [ ] 11. Polish continuity, Mission Control, deployment, and the Release Gate
  - [-] 11.1 Complete the character-centered Mission Control views
    - Moved on 2026-11-13 to the Mates and the Channel epic, story "Character continuity and case views" (`docs/epics/mates-and-the-channel.md`).
    - Checked against the code on 2026-11-13: partly done. Mate cards, the timeline and Bodies are built. Missing: the active Investigation, prior-Memory influence, the action timeline and the Case History views.
    - Add the Mate cards, Bodies, goals, salient beliefs, relationships, recent Memories, active Investigation, prior-Memory influence, unavailable states, action timeline, and completed/incomplete/routine Case History views.
    - Distinguish fact cards from attributed speech by form and text, not color alone, and restore all views from persisted API projections after restart.
    - _Requirements: 3.7, 3.8, 8.5-8.8, 9.1-9.10, 10.5_
  - [ ] 11.2 Write the Release Gate checklist
    - Moved on 2026-11-13 to the Hackathon Submission epic, story "Apply the Release Gate and final checkpoints" (`docs/epics/hackathon-submission.md`).
    - Keep a reviewed written checklist rather than executable evaluation: genuine physical Observation, separate Mate participation, approved bounded action, cited Observed Outcome, persisted and restorable Case History, one Memory Decision per Mate, at least one grounded continuity outcome, and two Investigations on separate days.
    - Record the scope test for new work: it must appear in the video, protect physical safety or honesty, or be needed for judge access. Honest `no_memory` decisions remain valid when another meaningful continuity outcome exists.
    - _Requirements: 12.1-12.8_
  - [-] 11.3 Add the ECS Express Mode deployment and managed-service smoke automation
    - Moved on 2026-11-13 to the Keeping Worlds Private epic, story "Verify deployed recovery and private media" (`docs/epics/keeping-worlds-private.md`).
    - Checked against the code on 2026-11-13: still partly done. `infra/aws/deploy.sh` now wires the Supabase values, so that is no longer remaining. Missing: a budget alert, and deployed-service smoke checks for restart restoration and the media flow.
    - Package Mission Control and the Fastify API as one container in ECR, deployed on ECS Express Mode in `us-east-1` within the existing AWS account under its own IAM deployment role and task role, with resources named and tagged `Project=animates` and a budget alert on that tag. Do not touch faxi's resources. Use non-bypass PostgreSQL runtime credentials and least-privilege workload permissions for Bedrock and the private S3 evidence prefix. Rename the App Runner references in the README, `.env.example`, and cloud-baseline checks.
    - Done: `Dockerfile`, `infra/aws/bootstrap.sh` (bucket, ECR, log group, `animates/web` secret, execution/infrastructure/task roles, cluster), `infra/aws/deploy.sh`, Mission Control served by the API, App Runner references renamed. Remaining: a Supabase project and its values in the `animates/web` secret wired into the service, the budget alert, and the smoke checks below.
    - Verify bounded request behavior, restart restoration, Supabase Auth, contextual transactions, Bedrock validation, and private media flow, with no progress held only in process memory.
    - _Requirements: 10.5, 16.1-16.8, 18.12, 18.18, 18.19_
  - [-] 11.4 Add the final practical browserless restart smoke scenario
    - Moved on 2026-11-13 to the Keeping Worlds Private epic, story "Verify deployed recovery and private media" (`docs/epics/keeping-worlds-private.md`).
    - Checked against the code on 2026-11-13: partly done. `gateway-restart.integration.test.ts` covers the gateway. Missing: replacing the web service, restoring Memory Decisions and Case History, and the uncertain-command check.
    - Run the working slice with the browser closed, restart the gateway and replace the web/API process at safe boundaries, and verify PostgreSQL restores checkpoints, Mates, continuity, Memory Decisions, and Case History.
    - Verify an uncertain physical command is never repeated and remains Inconclusive until evidence supports another result.
    - _Requirements: 3.6, 5.9, 5.10, 10.5-10.8, 12.2, 18.10-18.22_
  - [ ] 11.5 Provide judge access without household hardware
    - Moved on 2026-11-13 to the Hackathon Submission epic, story "Provide judge access" (`docs/epics/hackathon-submission.md`).
    - Provide a read-only Observer login to a persisted genuine Case History and keep the hosted service available through January 29, 2027. Document this in the private Devpost instructions.
    - _Requirements: 14.4, 14.5, 14.14_

- [ ] 12. Add lean extensibility and submission evidence support
  - [ ] 12.1 Implement the configured External Source extensibility proof
    - Moved on 2026-11-13 to the World Management epic, story "External Sources in the registry and Worlds" (`docs/epics/world-management.md`).
    - Add one non-device Provider subtype, explicit read Permission, and example normalized earthquake or fire alert Observation for the Yamanakako cottage through seed/test configuration without a live connector, write method, marketplace, or generic plugin framework.
    - Verify existing Mate IDs, Device Models, Installed Devices, histories, ownership, and Provider-kind distinctions remain unchanged.
    - _Requirements: 11.1-11.6, 16.12-16.14, 19.2, 19.3, 19.9, 19.10, 19.13, 19.14_
  - [ ] 12.2 Implement the Kiro Usage Record and redacted demo-evidence export
    - Moved on 2026-11-13 to the Hackathon Submission epic, story "Produce the Kiro record and evidence export" (`docs/epics/hackathon-submission.md`).
    - Keep the record as a short Markdown document rather than a schema: each used capability, development activity, artifact/code/test/verification reference, observed effect, claim link, and explored-but-excluded reason.
    - Export reviewable evidence for the real Observation, separate character turns, approval/bounds, command-versus-outcome distinction, Case History, Memory Decisions, meaningful continuity, and disclosed fallback without private data.
    - _Requirements: 13.1-13.8, 13.11, 15.1-15.6_
  - [ ] 12.3 Write the submission checklist
    - Moved on 2026-11-13 to the Hackathon Submission epic, story "Finish the submission checklist and future framing" (`docs/epics/hackathon-submission.md`).
    - Keep a reviewed written checklist covering the public repository, `.kiro`, license, setup and operating instructions, category and bonus declarations, URL and video duration, third-party names and marks in the video, third-party and pre-existing-work disclosures, access notes, English materials, and a dated live-rules review.
    - Do not claim that publication, rights, eligibility, credentials, live rules, or hardware access were automatically verified.
    - _Requirements: 13.9, 13.10, 14.1-14.13_
  - [-] 12.4 Add the Kiro steering and hooks actually used
    - Closed on 2026-11-13: superseded by `docs/kiroween-2026/kiro-checkpoint-2026-11-13.md`, which plans how we use Kiro from here.
    - Checked against the code on 2026-11-13: partly done and superseded. Four steering documents and two hook files are in use, and Kiro Crew delivered its first pull request. The hooks that run the database tests and check capability claims are superseded by `docs/kiroween-2026/kiro-checkpoint-2026-11-13.md`, which keeps hooks few and decided against a claim-check hook.
    - Keep the steering documents in use and add agent hooks that run the database-backed tests and check capability claims. Use Kiro Crew where it genuinely helps development, and only claim what was actually used, so the write-up reports real effects.
    - _Requirements: 15.1-15.3, 15.6, 15.7_
  - [ ] 12.6 Show a second World
    - Moved on 2026-11-13 to the World Management epic, story "Cottage Guardian as a second World" (`docs/epics/world-management.md`).
    - Owner task, configuration only: set up Cottage Guardian as its own World with its own sensors and data, a plain-spoken Mate, and a "keep the house safe" Scenario. Development only fixes anything that stops a configured World from working. Cut this first if time runs short.
    - _Requirements: 19.3, 19.13, 20.1-20.7_
  - [ ] 12.5 Present the future without building it
    - Moved on 2026-11-13 to the Hackathon Submission epic, story "Finish the submission checklist and future framing" (`docs/epics/hackathon-submission.md`).
    - Add the README table with Built, Designed for, and Vision columns, a one-paragraph audience and problem statement, and one architecture diagram. Plan the closing 15 seconds of the video around more devices, external signals, and characters that move between homes.
    - _Requirements: 11.5, 13.11, 13.12_

- [ ] 13. Add optional post-slice hardening
  - [ ]* 13.1 Add broader continuity, persistence, and checkpoint combination tests
    - Moved on 2026-11-13 to the Keeping Worlds Private epic, story "Add optional broad release hardening" (`docs/epics/keeping-worlds-private.md`).
    - Expand deterministic/generated coverage for routine and no-change cases, invalid model proposals, commit failures, many participant/citation combinations, web service replacement timing, and restart boundaries.
    - Keep physical hardware and paid model calls out of generated tests.
    - _Requirements: 4.6-4.14, 5.7-5.10, 10.5-10.8, 18.10-18.22_
  - [ ]* 13.2 Add broader UI, adapter-substitution, and accessibility regression tests
    - Moved on 2026-11-13 to the Keeping Worlds Private epic, story "Add optional broad release hardening" (`docs/epics/keeping-worlds-private.md`).
    - Cover keyboard/focus behavior, reduced motion, grayscale distinction, missing-data combinations, Provider/model adapter substitution, and safe projections across less common states.
    - _Requirements: 1.6-1.8, 3.6-3.8, 8.5-8.9, 9.1-9.10, 16.11-16.14_
  - [ ]* 13.3 Add comprehensive clean-checkout and submission-validator CI
    - Moved on 2026-11-13 to the Keeping Worlds Private epic, story "Add optional broad release hardening" (`docs/epics/keeping-worlds-private.md`).
    - Run install, migration, build, type-check, full single-run tests, tracked-file checks, secret/private-canary scans, and submission-manifest validation from a clean checkout.
    - Keep actual video recording, publication, Devpost submission, credential entry, rights decisions, and live-rules review as human release activities.
    - _Requirements: 14.3-14.13, 15.2, 15.5_

- [ ] 15. Tell the continuing story as Daily Episodes
  - [x] 15.1 Write the episode format and template
    - `.kiro/steering/daily-episodes.md` defines the format, ground rules, beats, voices, and an example; Requirement 21 and the design's Daily Episodes section define the engineering.
    - _Requirements: 21.2-21.4, 21.6_
  - [x] 15.2 Generate and validate the episode plan
    - In `packages/episodes`, define the episode material and plan types. Generate the plan with one Bedrock structured-output call following the template, and validate material references, durations, and line length; regenerate once on an invalid plan.
    - _Requirements: 21.2, 21.4, 21.5, 21.7_
  - [x] 15.3 Voice and render the episode
    - Synthesize lines with Polly (Moulder `Matthew`, Scullery `Amy`) and render the 9:16 MP4 with ffmpeg: stamped real clips and stills, reading, title, and end cards, and burned-in captions. Add a local command that renders an episode from a folder of sample material.
    - Done in `packages/episodes`: `npx tsx packages/episodes/scripts/render-folder.ts <folder>` renders from a `material.json` and its media (`--reuse-plan` re-renders without a new model call). The renderer uses ffmpeg's `drawtext` `text_align`, so the container needs ffmpeg 6.1 or later (Debian trixie or newer).
    - _Requirements: 21.3, 21.4, 21.6_
  - [x] 15.4 Assemble the day's material from the database and S3
    - Collect the Environment's Observations, media, readings, Mate exchanges, actions, outcomes, memory changes, and earlier episode summaries for a local day.
    - Done: `loadDay` in `packages/postgres/src/episode-repository.ts` reads the day in the world's time zone; `assembleDay` in `packages/episodes` builds the material from device captures only, leaving out anything typed into Mission Control, and reports a day with fewer than two things to show as skipped. Actions and outcomes join when physical actions record them.
    - _Requirements: 21.1, 21.5_
  - [x] 15.5 Run daily and keep drafts
    - Add the episode command to the image, an ECS task definition, and an EventBridge Scheduler entry at the Environment's local midnight. Store the MP4, plan, and post text in S3 with an episode record; add `polly:SynthesizeSpeech` to the task role. A failed render leaves a failed draft.
    - Done: `packages/episodes/dist/cli/daily.js` runs as the `animates-episodes` Fargate task (trixie image with ffmpeg 7.1), started at 00:10 local time by the `animates-episodes-<world>` schedule that `infra/aws/deploy.sh` maintains.
    - _Requirements: 21.1, 21.9_
  - [x] 15.6 Review drafts
    - List episodes; watch, download, approve, regenerate, or discard a draft. Never post automatically.
    - Done on the world's page under My worlds; approved episodes appear on the public Small World page.
    - _Requirements: 21.8_
  - [ ] 15.7 Capture short clips at the gateway
    - Moved on 2026-11-13 to the Feed Management epic, story "Capture event clips for Daily Episodes" (`docs/epics/feed-management.md`).
    - For a qualifying camera event, record about 10 seconds of video alongside the still and upload it through the media flow.
    - _Requirements: 21.1, 21.3_

- [ ] 16. Present the Animates platform
  - [x] 16.1 Add the read-only world projection
    - Add `GET /api/world` with the platform summary, worlds, Small World (Environment, Mates, Installed Devices with connection type and tested capability status), registry Device Models, and episodes, read from PostgreSQL under RLS, with no private configuration. The cottage is applied from `workspaces/yamanakako-cottage.json` by `npm run workspace:apply`.
    - _Requirements: 22.2, 22.3, 22.5, 22.7_
  - [x] 16.2 Build the Animates shell and routes
    - Turn the web app into Animates: shared navigation, the home page at `/`, and Mission Control moved to `/dead-reckoning` unchanged.
    - _Requirements: 22.1, 22.4_
  - [x] 16.3 Build the Small World and Registry views
    - Show the crew, devices, capabilities, connections, and episodes, and the registry of Device Models, read-only, with plain unavailable states.
    - _Requirements: 22.2, 22.3, 22.5-22.7_
  - [ ] 16.4 Serve the platform at animates.world
    - Moved on 2026-11-13 to the World Management epic, story "Serve Animates at its domain" (`docs/epics/world-management.md`).
    - Point the domain at the ECS Express Mode service with a certificate, once the owner provides DNS access.
    - _Requirements: 22.1_
  - [x] 16.5 Add sign-in and owned worlds
    - Supabase Auth email sign-in, My worlds, world creation, and owner setup for Mates, devices from the registry, and grants, all under RLS. The grants grid is replaced by Bodies in task 17.5. Gate showcase Observations to members. Verified live by `apps/api/scripts/live-owned-world-check.ts`.
    - _Requirements: 22.6, 22.10_
  - [x] 16.6 Add the world timeline
    - Show recent Observations, character turns, and each device's last report on the Small World view, refreshed every 30 seconds while open.
    - _Requirements: 22.8_
  - [x] 16.7 Accept registry proposals
    - Let signed-in makers propose a Device Model, shown as unproven until a device of that model passes a capability test. Proof is counted from `provider_capability` status across worlds, exposing counts only.
    - _Requirements: 22.9_
  - [x] 16.8 Let owners skin their world pages
    - AI-designed skins from a description: a painted background picture (Stable Diffusion 3.5), a palette matched to it by a vision model, and any Google Fonts, stored as validated data (`environment.theme`), previewed, saved, or reset by the owner; contrast checked and repaired.
    - _Requirements: 22.11_

- [ ] 17. Turn Worlds into living, configurable Worlds
  - [x] 17.1 Model devices, Mates, and Shared Tools
    - Let a registered device combine several registry parts (`installed_device_part`) with the capabilities of all of them. Make `embodiment` one row per Mate, unique per Mate and per device; a device with no Mate is a Shared Tool. Give `mate` an `environment_id` so each Mate lives in one World. Retire per-Mate `permission` grants: a Mate may use its own Body and its World's Shared Tools and External Sources, never another Mate's Body.
    - Update `workspace:apply` and the cottage World: Moulder's device is the Roomba with its Pi and camera; Scullery has no Body until the Braava; Deep Focus is the deck camera; the indoor humidity sensor (renamed from "Sunroom sensor") and the door lock are Shared Tools; the iMac is the gateway only.
    - Done: migration `1762100000011_bodies.sql`; setup routes to register a device with parts, put a Mate in it (`PUT /api/worlds/:id/mates/:mateId/body`), or leave it as a Shared Tool; the action check derives permission from Bodies; the cottage World file uses the new shape. Verified on a fresh local PostgreSQL: all migrations, the database integration tests, `workspace:apply` twice, and `apps/api/scripts/live-owned-world-check.ts` under the runtime role. Not yet applied to the live database.
    - _Requirements: 1.6, 1.7, 3.9, 3.14, 17.6, 17.7, 19.10_
  - [x] 17.2 Add pending work and the worker
    - Add `pending_work` and a small worker in the web service that claims one step at a time with `FOR UPDATE SKIP LOCKED` and commits before taking the next, so container replacement loses nothing. Move Investigation advancement from gateway calls to the worker; the gateway keeps delivering Observations and executing commands.
    - Done: migration `1762100000012_pending_work.sql`, `PgPendingWorkRepository`/`PgPendingWorkQueue`, and `PendingWorkWorker` started by the web service (`ANIMATES_WORKER=off` disables it). It runs each job as the World's character agent. Handlers arrive with tasks 17.3 to 17.5. The gateway's advance routes were never wired in production; Investigation steps move to the worker with task 6.8. Verified on a fresh local PostgreSQL under the runtime role.
    - _Requirements: 16.4, 18.2, 18.12, 18.19_
  - [x] 17.3 Add the Channel and Triggers
    - Add `channel_message` under RLS: one ordered, attributed log per World, heard by every Mate and member, with device and source cards. Route a device Observation only to the Mate whose Body it is; post Shared Tool and External Source readings as cards. Replace `interpretSeededMatesSeparately` with per-Mate turns for any configured Mates, each given the recent Channel and its own Memories.
    - Let Device Models declare which capabilities can be Triggers with default parameters; Triggers are on by default, with owner changes in `trigger_settings`.
    - Done: migration `1762100000013_channel.sql` (`app.channel_message`, Trigger declarations in the registry), `PgChannelRepository`, routing through an `observation` job queued at ingest, per-Mate turns (`BedrockChannelModel.speak`), and the Channel on the World page with a box for members to speak. Checked live against Bedrock on a local database.
    - _Requirements: 1.7, 3.9-3.11, 3.13, 3.16, 5.3, 5.5, 5.11, 5.13_
  - [-] 17.4 Add the Director, Scenario, and Heartbeat
    - Moved on 2026-11-13 to the Mates and the Channel epic, story "Complete Channel decisions and investigation openings" (`docs/epics/mates-and-the-channel.md`).
    - After each Channel message, the Director picks who speaks next, if anyone; a named Mate always gets a turn, and a Mate may speak several times in a row. On each Heartbeat, the Director reviews the World against its Scenario and either asks a Mate to do something or lets it pass silently. The worker checks which Worlds' Heartbeats are due. A case (Investigation) opens only when a Mate or the Director decides something needs looking into or acting on.
    - Write the Dead Reckoning Scenario and Heartbeat in the cottage World's configuration, including Moulder's rounds. Add a spending alarm; set no fixed limit on talk until real runs show what to tune.
    - Done: the Director's next-speaker and Heartbeat decisions, `environment.director` (Scenario and Heartbeat) set from the owner's setup page and the cottage World file, `app.enqueue_due_heartbeats()`, and the fuse. Remaining: opening a case from the Channel (with task 6.8) and the spending alarm.
    - _Requirements: 3.12, 3.15, 5.14, 22.13, 22.14_
  - [x] 17.5 Give the Channel a running summary and each Mate a growing inner life
    - When an exchange winds down, fold it into the World's running summary and let each Mate that took part reflect on it, persisting its Memory Decisions and grounded Belief, Goal, or Relationship changes. Every turn works from the summary, the latest lines, and the Mate's inner life; the Director takes its role from the Scenario and never writes a Mate's lines; one exchange goes on at a time.
    - Done (2026-11-13): migration 23 (`world_summary`, the `wrap_up` job). This replaces the nightly diary.
    - _Requirements: 4.15_
  - [-] 17.6 One World page for every World
    - Moved on 2026-11-13 to the World Management epic, story "One page for every World" (`docs/epics/world-management.md`).
    - Checked against the code on 2026-11-13: partly done. The owned World page has Channel, Crew, Episodes and Settings tabs. Missing: the merge into one `/worlds/:id` route; `/dead-reckoning`, `/world` and `/my-worlds/:id` are still separate pages.
    - Merge `/dead-reckoning`, `/world`, and `/my-worlds/:id` into one World page at `/worlds/:id`: the Channel at the center with fact cards and attributed Mate speech, the Mates and devices beside it, members speaking in the Channel, episodes, approvals, and owner setup. `/world` opens the Dead Reckoning World.
    - _Requirements: 8.5-8.7, 9.1, 9.12, 22.2, 22.4, 22.5, 22.8, 22.10_
  - [-] 17.7 One list for devices and Mates
    - Moved on 2026-11-13 to the Devices and Bodies epic, story "Finish character creation from the device list" (`docs/epics/devices-and-bodies.md`).
    - Checked against the code on 2026-11-13: still partly done. Try it is now live (task 17.9), so the note that it is disabled is out of date. Missing: the AI-drafted Mate name and personality.
    - Replace the separate "Register a device" and "Put a Mate in a device" sections with one list of the World's devices. Each card shows the device's parts and place, its Mate or that it is a Shared Tool, each capability's status and latest reading, and Edit, Give it a character / Edit / Take out, and Remove. Mates without a device sit in a "Waiting for a device" strip.
    - Add editing: a device's name, placement, and parts, and a Mate's name and personality. Replace the parts checkboxes with an "Add a part" search that shows chosen parts as removable chips.
    - The AI-drafted Mate name and personality from the device and its placement are still to come.
    - Done: `WorldSetup` in `MakerPages.tsx` is one list of device cards with editing, and a "Waiting for a device" list; `PATCH /api/worlds/:id/devices/:deviceId` and `PATCH /api/worlds/:id/mates/:mateId`; migration `1762100000014_device_editing.sql` marks a removed part's capabilities removed, and a part put back starts unverified. Each card has one action row: Try it (disabled until task 17.9), Edit (the device and its Mate's character together), Pause or Resume (`1762100000015_device_pause.sql`), Detach, and Remove. Verified on a fresh local PostgreSQL with `apps/api/scripts/live-owned-world-check.ts`. Remaining: the AI-drafted Mate.
    - _Requirements: 22.2, 22.6, 22.13-22.15_
  - [ ] 17.8 Add External Sources to the registry and Worlds
    - Moved on 2026-11-13 to the World Management epic, story "External Sources in the registry and Worlds" (`docs/epics/world-management.md`).
    - Let the registry describe External Source types reached as an HTTP API (pushed alerts become cards in the Channel) or an MCP server (a Mate looks something up), and let an owner add one to a World. Builds on task 12.1.
    - _Requirements: 19.2, 19.10, 20.2, 22.12_
  - [-] 17.9 Check now and Try it
    - Moved on 2026-11-13 to the Devices and Bodies epic, story "Complete Check now and Try it across selected devices" (`docs/epics/devices-and-bodies.md`).
    - Checked against the code on 2026-11-13: partly done. Try it is built end to end for the Roomba through its board (migration 19, the device card, the agent). Missing: Check now and the `device_check` table, and Try it for the smart light and the deck camera.
    - Add `device_check` and `POST /api/worlds/:id/devices/:deviceId/checks`. Check now asks the gateway for a fresh reading; Try it creates an Action Record for the registry's test action, approved by the press for one execution, and runs through tasks 7.3 and 7.4. Show the result on the device card; a pass marks the capability Available with its evidence, and a failure records why.
    - Start with the smart light through Home Assistant, the deck camera's frame, and the Roomba's telemetry, then the Roomba's start-and-stop once task 7.4 is in place. No unlock is ever offered.
    - _Requirements: 2.1-2.4, 2.8, 6.4-6.6, 22.16_
  - [x] 17.10 Controllers report their parts
    - Checked against the code on 2026-11-13: done in code. The "Remaining" items below are now built: the board sends readings and stills as Observations and runs approved actions. Pairing the real Pi is a hardware step the code cannot prove.
    - Add `controller_pairing`, `controller`, and `device_inventory`, and `connections` (ways to connect and recognition rules) on `catalog.device_model`. Pair with a one-time code from Connect on the device card; the board gets a controller token bound to that device, kept only as a hash. Reconnect replaces it; removing the device revokes it.
    - Write the Animates device agent as one Python 3 file (it runs on Moulder's Pi Zero W): find the board, camera, USB, I²C, 1-Wire, and a Roomba on serial using the registry's rules, check each part once, and post the inventory every few minutes. The owner confirms the parts on the card; checked capabilities start Available. Unknown parts link to a prefilled registry proposal.
    - Done: migration `1762100000016_controllers.sql`, `PgControllerRepository`, `ControllerService` with `/pi`, `/api/controller/{agent.py,pair,recognition,inventory}`, Connect, Reconnect, and "Found on this device" on the card, and `packages/device-agent/` (`animates_agent.py`, `install.sh`). Verified on a fresh local PostgreSQL (all tests, `apps/api/scripts/live-owned-world-check.ts`, migration down and up) and by running the real agent against a fake board tree.
    - Done (2026-11-12): migrations 16 and 17 are live, the owned-world check passes live, and e816313 is deployed. The agent loads under Python 3.7 (checked in a container). Moulder's Pi Zero W (`moulder.local`, 192.168.11.43) runs Raspberry Pi OS 13 with Python 3.13 and OpenSSL 3.5, and its agent code reached the Roomba over Wi-Fi.
    - Remaining: pair Moulder's real Pi from the device card and confirm what it found; the agent sends readings and stills as Observations and runs approved actions (tasks 6.7, 7.3, 7.4, 17.9).
    - _Requirements: 19.10, 22.9, 22.17_
  - [-] 17.11 Connect Moulder's Roomba 960
    - Moved on 2026-11-13 to the Devices and Bodies epic, story "Prove Moulder’s Body on the real path" (`docs/epics/devices-and-bodies.md`).
    - Done (2026-11-11): the Roomba 960 (R960060, firmware v2.4.6-3, discovery protocol "3") is on the home Wi-Fi at 192.168.11.50 without the iRobot app or cloud, and answers locally: MQTT over TLS on port 8883 with its robot id `3117440C10925780` as username and client id, reporting its full state (battery, mission phase, firmware). The iRobot app's own setup failed on two routers. `packages/device-agent/roomba_wifi_setup.py` does the setup and records what this robot needed: OpenSSL 3 needs `OP_LEGACY_SERVER_CONNECT` and `SECLEVEL=0`; the Wi-Fi name goes hex-encoded and the password as plain text; one connection at a time. The robot's local login is in `~/.animates/roomba-local.json` (mode 600) on the MacBook, not in git; move it to AWS Secrets Manager when the gateway uses it.
    - Done (2026-11-12): local control works from the MacBook with `packages/device-agent/roomba_control.py` (state, find, start, pause, resume, stop, dock): a QoS 0 PUBLISH to topic `cmd` with `{"command", "time", "initiator": "localApp"}`. Tested: state, start, and dock; find plays a sound only off the dock. A first failed return home (Error 9) was a jammed bumper, now fixed. An Error 15 (internal communication error) was also seen once; watch whether it recurs with our connection.
    - Decided (2026-11-12): the Roomba is part of Moulder's body together with the Pi Zero W riding on it: one device, one Mate. Its Wi-Fi connection is a second way into that same body.
    - Done (2026-11-12): a short run recorded its position (`roomba_control.py path 45`): 27 updates in 70 seconds, in centimetres from where the run started just off the dock, with the heading in degrees; the origin resets when a run starts. It went three rows about 1.1 m long and 13 cm apart, then docked on command.
    - Done (2026-11-12): the device agent holds the Roomba's one local connection when `~/.animates/roomba-local.json` is on the board, lists it as a part reached over Wi-Fi (`via: "wifi"`, recognized by the registry's `{"wifi": "irobot-local-mqtt"}` match), and sends Observations through `POST /api/controller/observations`, which records them for the board's own device only, under the board's principal with the `observation_ingest` operation (no migration needed for that). Observations: `local.telemetry.robot-state` (a trigger) when it starts, gets stuck, has a new error, fills its bin, or docks, one Observation for changes that come together; `local.telemetry.robot-status` (not a trigger) on connecting, heading home, and every 30 minutes; `local.telemetry.robot-path` after each run, at most 300 positions. `animates_agent.py roomba` prints what it would send. Migration `1762100000017_roomba_wifi.sql` adds the Wi-Fi match, the tested notes, and the path capability to the 960's registry entry.
    - Done (2026-11-12), end to end from the website: the owner signed in, pressed Reconnect on Moulder's chassis, pasted the line on the Pi, which paired, found the Pi Zero W and the Roomba over Wi-Fi, and installed the service, then confirmed the parts. A run started and ended with the Roomba's buttons sent "Started cleaning", "heading home" (status), "Back on the dock", and the path (19.6 m over 5.1 × 1.1 m), and the Channel showed them.
    - Gap: an owner can't yet put a Roomba on Wi-Fi from the website. Today `roomba_wifi_setup.py` runs on a computer and its login is copied to the board by hand. A guided "Connect your Roomba's Wi-Fi" step on the device card, run by the agent, closes it.
    - Done (2026-11-12), first step of actions: Try it on the device card asks for a bounded run (10 to 120 seconds, then home); migration 19 records it as an owner-approved Action Record, the board claims it once (`POST /api/controller/actions/claim`), runs it over its one Roomba connection, enforces the time itself, docks, and reports once (`/api/controller/actions/:id/result`); a ledger on the board makes a restart mid-action send the Roomba home first and report it as uncertain. The card follows it live and the capability becomes tested or didn't work. Covers the core of tasks 7.3 and 7.4 for boards.
    - Done (2026-11-12): the board's camera sees for the Roomba. When the Roomba starts, gets stuck, has an error, fills its bin, or docks, the agent takes a 1024×768 still (about 2 s on the Pi Zero W), uploads it (`POST /api/controller/stills`, raw JPEG up to 1.5 MB, stored in the World's evidence bucket and registered under the board's `media_upload` operation), and puts its id on the Observation, so Moulder sees it on his turn and the daily episode can use it. A run asked for with Try it says so in its Observations, so Moulder knows who started it.
    - Done (2026-11-12): a Mate proposes one of its own body's actions in its turn (`propose: {action, seconds}`, validated to its own actions and 10 to 120 seconds); migration 20 records it under its Channel message, waiting for approval; the Channel shows "Asks to do: a 45-second run" with Approve and Decline for owners and operators; approved, the board runs it as with Try it, and the Roomba's reports say the Mate asked for it. A refused proposal never costs the Mate its message.
    - Done (2026-11-12): a picture a Mate shows appears in the Channel itself, public in the showcase world for now (task 17.12).
    - Done (2026-11-13): Find and Send home are actions (migration 22). Send home is the stop: it needs no approval, cuts a running clean short, and doesn't count toward a Mate's quiet time; the device card has a Send home button that works mid-run. Pause was left out: on Wi-Fi a paused Roomba sits mid-floor and can't be steered, so Send home covers stopping.
    - Next: while the agent runs it holds the robot's one connection, so other local control goes through it. Wi-Fi has no steering. The 960 has no 7-pin port, but forum reports say its micro-USB port shows up as a 115200-baud serial port and that the 980 accepts Open Interface commands through it (drive, motors, bump, cliff and light-bump sensors); our first try showed nothing on the Mac with a cable not known to carry data. Test it from the Pi Zero W through an OTG adapter and a data cable, then keep or drop the 960's serial way.
    - _Requirements: 19.10, 22.3, 22.17_

  - [ ] 17.12 Get the Yamanakako cottage ready for the real launch
    - Moved on 2026-11-13 to the World Management epic, story "Prepare the cottage World for launch" (`docs/epics/world-management.md`).
    - While the MVP is tested at home in Tokyo, pictures Mates show in the cottage's Channel are public (`/api/world/stills/:id.jpg`), and the Channel and timeline hold test runs, test photos of people at home, and the Mates' guesses about them.
    - Before launch: delete the test stills (S3 `org/<org>/env/<env>/stills/` and their `app.media_object` rows), clear the test Channel, timeline, Observations, Action Records, and unapproved episodes, and reset the Mates' continuity to their seeded profiles; then decide whether public pictures stay public or become members-only, and whether Mates may describe people they see.
    - _Requirements: 19.10, 22.3_

- [ ] 14. Final checkpoint - Ensure all tests pass
  - Moved on 2026-11-13 to the Hackathon Submission epic, story "Apply the Release Gate and final checkpoints" (`docs/epics/hackathon-submission.md`).
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- The implementation language is TypeScript, as specified by the approved design.
- Hardware truth starts in the first execution wave. Narrow probes produce fast Capability Manifest decisions; only the selected validated Observation and action paths become focused adapters.
- PostgreSQL transactions remain short. No transaction or row lock spans Bedrock inference, S3 transfer, gateway/network waiting, or physical-device I/O. Frozen snapshots, idempotency identities, expected versions, and compare-and-swap updates protect external-call results.
- Safety-critical tests are required rather than optional: pooled RLS/context isolation, delayed/stale inference protection, single execution, and outcome classification independent of command acknowledgment.
- Tasks marked with `*` are optional hardening after the working vertical slice. Early development uses deterministic fakes, smoke tests, practical integration tests, and supervised hardware verification instead of a large property-based suite.
- EventBridge Scheduler starts only the once-a-day Daily Episode render (task 15.5). Everything else is pending work in PostgreSQL, claimed by the web service's worker (task 17.2): device events, members speaking, and each World's Heartbeat.
- The plan keeps one web/API container on ECS Express Mode with its worker, Supabase PostgreSQL/Auth, Bedrock, private S3, and one outbound local gateway per World. It does not add queues, microservices, IoT Core, Edge Functions, invitations, billing, tenant-administration UI, or generalized connectors.
- Anything specific to one World is configuration. If Dead Reckoning needs a behavior, it comes from settings every maker has, never from code for the cottage.
- The submission deadline is December 4, 2:00 p.m. PT (December 5, 7:00 a.m. in Tokyo), and any Kiro credit request is due by December 1 at noon PT. Building is fast; plan around hardware testing and iteration, not estimated build time. Move the camera and Roomba to the cottage once the thin real path works at home.
- New work must appear in the video, protect physical safety or honesty, or be needed for judge access. Anything else is deferred.
- Human eligibility checks, rights decisions, device supervision, video recording, public posting, credential entry, and final live-rules review are not coding tasks and remain outside this task list.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2", "1.3", "1.4", "1.5", "1.6"] },
    { "id": 1, "tasks": ["1.7", "2.1", "3.1"] },
    { "id": 2, "tasks": ["2.2", "3.2", "5.1"] },
    { "id": 3, "tasks": ["2.3", "2.4", "3.3"] },
    { "id": 4, "tasks": ["2.5", "3.4"] },
    { "id": 5, "tasks": ["3.5", "5.2"] },
    { "id": 6, "tasks": ["5.3", "5.4", "6.1"] },
    { "id": 7, "tasks": ["6.2", "6.4"] },
    { "id": 8, "tasks": ["6.3", "6.5"] },
    { "id": 9, "tasks": ["6.6", "7.1"] },
    { "id": 10, "tasks": ["1.8", "12.4"] },
    { "id": 11, "tasks": ["6.7"] },
    { "id": 12, "tasks": ["10.3", "11.3"] },
    { "id": 13, "tasks": ["6.8", "6.9", "7.7"] },
    { "id": 14, "tasks": ["7.2", "7.6"] },
    { "id": 15, "tasks": ["7.3", "7.8"] },
    { "id": 16, "tasks": ["7.4"] },
    { "id": 17, "tasks": ["7.5", "8.1"] },
    { "id": 18, "tasks": ["8.2", "8.3"] },
    { "id": 19, "tasks": ["8.4"] },
    { "id": 20, "tasks": ["8.5", "10.1", "11.2"] },
    { "id": 21, "tasks": ["10.4", "11.1", "11.5"] },
    { "id": 22, "tasks": ["11.4", "12.1", "12.2"] },
    { "id": 23, "tasks": ["12.3", "12.5", "12.6"] },
    { "id": 24, "tasks": ["10.2", "13.1", "13.2"] },
    { "id": 25, "tasks": ["13.3"] },
    { "id": 26, "tasks": ["15.1", "15.2"] },
    { "id": 27, "tasks": ["15.3", "15.4", "15.7"] },
    { "id": 28, "tasks": ["15.5"] },
    { "id": 29, "tasks": ["15.6"] },
    { "id": 30, "tasks": ["16.1", "16.2"] },
    { "id": 31, "tasks": ["16.3", "16.4"] },
    { "id": 32, "tasks": ["17.1", "17.2"] },
    { "id": 33, "tasks": ["17.3", "17.7"] },
    { "id": 34, "tasks": ["17.4", "17.6", "17.8"] },
    { "id": 35, "tasks": ["17.5", "6.8"] }
  ]
}
```
