# Implementation Plan: Agent World Permissions

## Overview

This plan implements the accepted TypeScript design as an additive, World-scoped authority boundary in the existing Animates web/API service. Work proceeds from closed domain and protocol contracts through PostgreSQL authority records and forced RLS, direct Active connection creation, opaque static-bearer credential lifecycle, current Effective Authorization, Access Manifests, the stateless MCP endpoint, and maker-facing management screens.

The plan preserves the accepted transport decisions: JSON-only Streamable HTTP at exactly `POST /mcp`; `GET /mcp` returns 405; no `MCP-Session-Id`, SSE response, shared lifecycle state, or shared SDK instance; explicit initialization and `MCP-Protocol-Version` handling; exact `@modelcontextprotocol/sdk@1.32.2`; and fresh request-scoped server and stateless transport objects for every POST. Supabase Auth remains limited to human web authentication. Animates creates finite-lived opaque credentials directly after an Administrator confirms one named Agent Connection, one World, and one explicit non-empty permission set.

## Tasks

- [x] 1. Establish closed authority and protocol contracts
  - [x] 1.1 Pin the MCP dependency and define immutable transport configuration
    - Add `@modelcontextprotocol/sdk` as an exact production dependency at version `1.32.2`, update the lockfile, and add build/startup checks that reject any other resolved version.
    - Define the canonical `/mcp` resource, supported protocol-version set, JSON-only transport limits, trusted public origin, and request-dispatch factory without adding protocol sessions, SSE, or shared MCP server/transport state.
    - _Requirements: 7.3, 7.4, 7.9, 7.10_

  - [x] 1.2 Define Agent Client, permission, operation, manifest, and lifecycle types
    - Add the distinct `agent_client` principal discriminant, exactly-one-World request context, the three connection states, the exact six-value `SetupPermission` union, credential metadata types, lifecycle event types, and Access Manifest DTOs.
    - Define the immutable operation registry separately from grants. Keep all six setup operations `Unavailable` in this story and keep Connection Introspection outside the permission catalog.
    - Add exhaustive fail-closed parsing and startup catalog checks that reject unknown values, duplicates, omissions, additions, wildcard values, and database/application catalog drift.
    - _Requirements: 1.26, 1.27, 3.4, 3.5, 3.11, 3.12, 3.17, 6.10, 6.12, 7.1, 8.16, 8.21_

  - [x]* 1.3 Add contract tests for the closed catalog and fail-closed types
    - Verify the six permission identifiers occur exactly once, every setup operation is unavailable, Connection Introspection is not a seventh permission, and wildcard or aggregate scope values never add authority.
    - Verify unknown connection state, permission, operation, principal, and World scope values deny rather than fall back, and verify dependency/protocol configuration drift fails startup.
    - _Requirements: 1.3, 3.5, 3.11, 3.12, 6.10, 6.12, 8.16, 8.21_

- [x] 2. Add Agent Connection persistence and forced-RLS boundaries
  - [x] 2.1 Create the agent authority migration
    - Add tenant-owned `agent_connection`, `agent_connection_permission`, `agent_credential`, and append-only `agent_security_event` tables using UUIDs, UTC timestamps, non-null Organization and World ownership, composite same-scope references, lifecycle versions, per-connection event sequences, and idempotency keys.
    - Enforce one non-null World per connection, trimmed name length 1–100, only Active/Revoked/Expired states, the closed permission domain, unique grants, unique credential lookup IDs and generations, `/mcp` route binding, and credential lifetime bounds of 1 minute through 30 days.
    - Store only nonrecoverable credential metadata. Enable and force RLS on every new tenant table without broad runtime DML grants.
    - _Requirements: 1.7-1.11, 1.17-1.21, 1.26, 1.27, 2.2, 2.30-2.32, 7.11-7.13, 8.7-8.9, 8.21, 8.22_

  - [x] 2.2 Extend transaction-local principal context for Agent Clients
    - Extend runtime context parsing and `app.validate_runtime_context()` with an explicit `agent_client` branch requiring the Agent Connection ID, persisted Organization, exactly one persisted World, no Organization Role assertion, and one registered operation.
    - Keep Interactive User, Background Agent, and Environment Gateway meanings unchanged. Reject absent, malformed, stale, mismatched, foreign, substituted, and prior-request Agent Client context.
    - Ensure commit, rollback, callback failure, cancellation, and pool release remove all Agent Client and operation settings before connection reuse.
    - _Requirements: 3.13, 3.17, 3.18, 7.1, 7.4-7.10, 7.14, 7.15_

  - [x] 2.3 Add least-privilege Agent Client RLS policies and repository entry points
    - Add explicit Agent Client policies and a narrow introspection function or view limited to the authenticated connection's own manifest source and grants; do not make credential or Security Event rows directly readable by an Agent Client.
    - Require matching principal ID, Organization, exact World, and operation context for every allowed read, write, and reference. Add no World, registry, setup mutation, approval, Device Check, or physical-action access merely because a permission is granted.
    - Bind Agent repositories only after validated transaction-local context and prevent them from accepting a bare pooled database client.
    - _Requirements: 3.5, 4.6, 4.10, 6.1, 7.7-7.18_

  - [x]* 2.4 Add migration, forced-RLS, and pooled-context integration tests
    - Apply the complete migrations to isolated PostgreSQL and run Agent Client access as the non-owner `dead_reckoning_runtime` role.
    - Verify same-scope introspection works while cross-Organization, cross-World, cross-principal, missing-context, stale-context, and direct-reference attempts return or change nothing.
    - Reuse pooled connections after commit, rollback, thrown callbacks, cancellation, and validation failure and prove that prior request context grants no later access.
    - _Requirements: 7.1-7.15, 7.18_

- [x] 3. Implement direct connection creation and credential lifecycle
  - [x] 3.1 Implement opaque credential generation and verification primitives
    - Generate a versioned bearer credential with a random non-secret lookup identifier and at least 32 cryptographically random secret bytes. Persist only the lookup identifier, generation, issue/expiry times, `/mcp` route binding, invalidation time, and fixed-length server-peppered keyed digest.
    - Bound token parsing before cryptographic work, execute the same fixed-length digest comparison path for unknown lookup identifiers, compare digests in constant time, and fail closed when the application pepper is absent.
    - Keep raw credentials out of return types except the one-use request-local holder consumed by successful creation or rotation responses.
    - _Requirements: 1.16, 1.20, 2.2, 2.7-2.10, 2.30-2.34_

  - [x] 3.2 Implement direct atomic Active connection creation and one-time delivery
    - Build an Interactive User service that derives owner and Organization from the authenticated session, trims and validates the agent name, accepts exactly one owned World, validates a non-empty subset of the six permissions, validates expiry against the server clock, and rechecks current Administrator Membership inside the creation transaction.
    - In that transaction, create exactly one Active connection, the exact confirmed grants, one credential metadata row, one connection-created event, and one connection-activated event with consecutive sequence numbers. Roll back every record and reveal no credential on validation, authority, or write failure.
    - Use a unique setup submission identifier for idempotency. After commit, allow only the original handler to consume the request-local raw credential; retries and later reads return committed metadata without the secret and direct the maker to rotate if delivery was lost.
    - Apply no-store response headers, clear the request-local holder after serialization attempt, and provide no recovery, redisplay, or reissue path for a lost raw credential.
    - _Requirements: 1.6-1.27, 2.24-2.30, 2.33, 2.40, 8.1, 8.12_

  - [x] 3.3 Implement atomic rotation, expiry finalization, and revocation
    - Recheck current Administrator Membership inside rotation, lock the Active connection, generate replacement metadata, invalidate every prior generation, update expiry, preserve connection identity/scope/grants and `last_successful_use_at`, and append exactly one rotation event in one transaction.
    - Reveal the replacement credential only from the original successful post-commit response. On pre-commit failure preserve the prior credential and expiry, persist no replacement metadata or event, and reveal no replacement; on response loss keep the committed replacement authoritative and require a fresh rotation.
    - At `now >= expires_at`, deny the credential even before idempotent expiry finalization succeeds. Revoke by atomically setting the absorbing Revoked state, invalidating every generation, and appending one revocation event without requiring the credential; reject later rotation and create a new connection ID for reconnection.
    - _Requirements: 2.10-2.29, 2.41, 5.2-5.10, 8.2-8.4, 8.13-8.15, 8.20, 8.22_

  - [x]* 3.4 Write the property test for normalized connection creation
    - **Property 1: Connection setup normalizes to one explicit authority boundary**
    - Generate names, ownership and Membership graphs, World selections, expiry values, permission arrays, and invalid commands; compare with the validity oracle and require no partial authority or credential output from invalid input.
    - Run at least 100 cases and retain the failing seed using the design's required property comment format.
    - **Validates: Requirements 1.6-1.11, 1.19, 1.23, 1.26, 1.27**

  - [x]* 3.5 Write the property test for finite and monotonic credential lifecycle
    - **Property 2: Credential lifecycle and one-time delivery are finite, atomic, and monotonic**
    - Generate create, delivery, retry, reload, successful use, time advance, rotation, revocation, and injected pre-commit failure sequences against a small reference model, including expiry equality, prior-generation rejection, response loss, last-use preservation, and absorbing revocation.
    - Run at least 100 cases and retain the failing seed using the design's required property comment format.
    - **Validates: Requirements 1.16, 1.17, 2.2, 2.10, 2.11, 2.14, 2.16, 2.19, 2.21, 2.23-2.26, 2.31, 2.32, 2.40, 2.41, 5.4-5.6**

  - [x]* 3.6 Add lifecycle transaction, one-time-response, and restart integration tests
    - Inject failure at each creation, grant, credential, event, rotation, revocation, and expiry-finalization write and verify the required all-or-nothing result under the runtime role.
    - Cover idempotent setup and rotation retries, one-time post-commit display, simulated lost responses, inability to recover a raw token, old-token rejection after rotation, unchanged last-use on rotation, repeated revocation, revoked rotation rejection, and new-ID reconnection.
    - Recreate application services and database pools after creation, rotation, expiry, and revocation and verify authority comes only from committed PostgreSQL state.
    - _Requirements: 1.14-1.25, 2.11-2.30, 2.40, 2.41, 5.2-5.10, 7.19, 7.20, 8.12-8.15, 8.18-8.22_

- [x] 4. Enforce current Effective Authorization in one tenant transaction
  - [x] 4.1 Implement exact Authorization header parsing
    - Inspect raw HTTP header entries before framework normalization and accept a credential only from exactly one `Authorization` header containing exactly one case-sensitive `Bearer <credential>` value.
    - Reject absent headers, duplicate raw entries, comma-lists, empty values, extra authentication values, malformed schemes, and overlong tokens before creating an Agent Client Principal.
    - Return the same fixed generic authentication result for all failures without exposing tenant, World, connection, or operation existence and without logging the header value.
    - _Requirements: 2.3-2.7, 2.31, 2.34, 7.2, 7.3_

  - [x] 4.2 Implement in-transaction credential and current-authority evaluation
    - In one locked committed snapshot, verify credential digest, route binding, current generation, invalidation, expiry, connection state, exact persisted World, grants, current owner Membership and role, requested operation, equivalent web authority, and current availability.
    - Authorize exactly one operation against exactly one persisted World only when every required input is current and valid. Give caller-supplied owner, Organization, wildcard, all-World, multi-World, substituted, malformed, stale, unknown, and unavailable values no authority.
    - Handle Connection Introspection through the same credential, connection, World, owner-Membership, transaction, and RLS path without requiring a setup permission.
    - _Requirements: 2.8-2.10, 3.1-3.18, 4.6, 4.13, 6.12, 7.4-7.8_

  - [x] 4.3 Implement the Agent tenant transaction runner and request bookkeeping
    - Resolve credential and Effective Authorization before binding repositories, set the local runtime role plus Agent Client principal, Organization, one-element World array, and operation, then invoke context validation before the first tenant-owned query.
    - Execute the registered operation under RLS, update `last_successful_use_at` before reporting success, and persist one non-secret denial event before returning a post-verification denial.
    - Deactivate repositories and clear or discard context on commit, rollback, callback failure, cancellation, and uncertain cleanup; keep browser interaction and unrelated network work outside the transaction.
    - _Requirements: 3.1, 3.5, 3.13-3.17, 7.4-7.10, 7.14, 7.15, 8.5, 8.6_

  - [x] 4.4 Implement indistinguishable World-scope denial
    - Parse a bounded requested World UUID into fixed bytes, compare it only with the authenticated connection's persisted World using a constant-time comparison, and do not query whether the requested World exists.
    - Persist the same `scope_denied` event shape and serialize one immutable 403 response with identical application-controlled status, headers, length, code, message, and body for inaccessible and nonexistent Worlds.
    - Release the response through the configured monotonic floor and fixed deadline buckets while omitting dynamic timing and protected identifiers.
    - _Requirements: 3.7, 3.9, 8.9, 8.17_

  - [x]* 4.5 Write the property test for the exact authorization intersection
    - **Property 3: Effective Authorization is the exact current intersection**
    - Generate credential/header, connection, World, operation, grant, availability, owner Membership/role, principal kind, substitution, and malformed-value cross-products and compare the result with a conjunction oracle.
    - Run at least 100 cases and retain the failing seed using the design's required property comment format.
    - **Validates: Requirements 2.3-2.6, 2.9, 2.34, 3.2-3.6, 3.9-3.12, 3.17, 3.18, 6.10, 6.12, 7.1, 7.2, 7.4-7.8**

  - [x]* 4.6 Write the property test for indistinguishable World denials
    - **Property 4: Inaccessible and nonexistent World denials are application-indistinguishable**
    - Generate paired inaccessible and nonexistent valid UUIDs with equal remaining request bytes, a fake monotonic clock and sleeper, and fixed authorization results; compare status, headers, content length, serialized body bytes, denial category, and release deadline exactly.
    - Run at least 100 cases and retain the failing seed using the design's required property comment format.
    - **Validates: Requirements 3.7, 3.9, 8.17**

  - [x]* 4.7 Add current-authority, timing, and transaction integration tests
    - Cover owner Membership removal and role downgrade between requests, concurrent revocation and rotation around the authorization linearization point, prior-token rejection, unknown values, unavailable operations, scope substitution, and denial-event persistence failure.
    - Compare matched inaccessible/nonexistent requests over loopback under controlled load for identical application bytes, bucket assignment, and predeclared distribution tolerance; calibrate the floor above measured local p99 and record only aggregate over-floor metrics.
    - Verify last-success persistence and denial-event persistence complete before their corresponding responses and that no denied operation handler runs.
    - _Requirements: 3.5-3.16, 5.4, 7.7-7.10, 8.5, 8.6, 8.15-8.17, 8.22_

- [x] 5. Project current access, audit lifecycle, and preserve approval boundaries
  - [x] 5.1 Implement web and Agent Client Access Manifest projections
    - Load the latest committed connection, owner display data, World, grants, credential expiry, lifecycle timestamps, revocation state, last-success timestamp, and ordered events through authorized repositories, then combine each grant with current operation availability.
    - Produce separate web and MCP DTOs. MCP returns only its own connection and no management controls or Security Events; web returns authorized owner/history/control data.
    - Set `lastSuccessfulUseLabel` to exactly `Never used` if and only if `last_successful_use_at` is absent. Preserve the timestamp through rotation, include manifest generation time, and return an explicit unavailable state when a current read fails.
    - _Requirements: 2.40, 2.41, 4.1-4.13, 5.1, 5.7_

  - [x] 5.2 Implement append-only Security Event history and restoration checks
    - Allocate immutable event times, strictly increasing per-connection sequences, deterministic lifecycle idempotency keys, and non-secret actor/outcome fields; present web history by ascending event time and then sequence.
    - Validate connection state against the greatest committed state-bearing event during restoration, apply the timestamp expiry guard, and reject requests when state or event history cannot be loaded or reconciled.
    - Exclude raw and derived credentials, request payload secrets, foreign requested World identifiers, Sensitive Configuration, private installation details, and transaction context from events.
    - _Requirements: 5.2, 5.3, 5.7, 5.8, 7.19, 7.20, 8.1-8.22_

  - [x] 5.3 Implement explicit allowlist safe-projection infrastructure
    - Construct every agent-facing DTO from authorized rows through an explicit operation-specific schema rather than deleting fields from broad objects; reject unknown source shapes instead of returning partial or broad data.
    - Exclude direct, nested, aliased, and referenced credentials, digests, secret references, private addresses, installation details, signed URLs, provider configuration, unrelated records, request secrets, error internals, and transaction context.
    - Require a projector before any future setup operation can be registered as Implemented.
    - _Requirements: 4.10, 7.16, 7.17, 8.9_

  - [x] 5.4 Add future Review Request policy ports and unavailable-control guards
    - Define immutable proposal, revision, digest, exact approval-binding, and originating-operation interfaces without adding a Review Request table or implementing a setup tool in this story.
    - Add pure validators for one-new-Mate drafts and one-device/one-capability check requests, plus guards that deny Agent Client setup application, Review Request decisions, Device Check execution/approval, Human Approval, physical actions, and every Excluded Control.
    - Require any changed requesting agent, World, target, current/proposed value, revision, or digest to invalidate stale approval with no effect or automatic replacement.
    - _Requirements: 6.1-6.9, 6.11, 6.13, 6.14_

  - [x]* 5.5 Write the property test for Access Manifest locality and neutrality
    - **Property 5: Access Manifests are current, connection-local, and authority-neutral**
    - Generate histories, grants, availability, last-use states, unrelated connections and Memberships, credential metadata, and sensitive canaries; assert exact locality, latest state, `Never used` equivalence, grant/availability separation, `approvalsGranted: false`, and output allowlisting.
    - Run at least 100 cases and retain the failing seed using the design's required property comment format.
    - **Validates: Requirements 2.30, 2.31, 2.40, 2.41, 4.2, 4.3, 4.6-4.10, 4.12**

  - [x]* 5.6 Write the property test for approval and excluded-control immutability
    - **Property 6: Agent proposals cannot approve themselves and stale approval has no effect**
    - Generate every bound proposal-field mutation and Agent Client attempt at decision, application, Device Check approval, Human Approval, and Excluded Control; assert protected state and replacement-request count remain unchanged.
    - Run at least 100 cases and retain the failing seed using the design's required property comment format.
    - **Validates: Requirements 6.1, 6.2, 6.4-6.9, 6.11, 6.13, 6.14**

  - [x]* 5.7 Write the property test for setup-safe projection allowlists
    - **Property 8: Setup-safe projections contain only operation-allowlisted fields**
    - Recursively generate source aggregates with sensitive aliases and canaries in direct, nested, array, and referenced records; assert output keys are a subset of the declared schema and no canary reaches DTOs, MCP content, events, errors, or logs.
    - Run at least 100 cases and retain the failing seed using the design's required property comment format.
    - **Validates: Requirements 4.10, 7.16, 7.17, 8.9**

  - [x]* 5.8 Write the property test for security-history ordering and failure behavior
    - **Property 9: Security history and restored lifecycle are ordered, scope-bound, and fail-closed**
    - Generate lifecycle and request histories, tied timestamps, retries, persistence failures, expiry, restart, and unknown values against a reference reducer; assert event uniqueness/order/scope, last-use ordering, atomic failure, expiry denial, and restoration behavior.
    - Run at least 100 cases and retain the failing seed using the design's required property comment format.
    - **Validates: Requirements 5.4-5.6, 8.7-8.11, 8.16-8.21**

- [x] 6. Expose an isolated JSON-only MCP resource
  - [x] 6.1 Add the exact Fastify MCP route and bounded public boundary
    - Register exactly `POST /mcp`; return 405 with fixed `Allow: POST` for `GET /mcp`; accept JSON only; never open SSE, emit `MCP-Session-Id`, or add protocol-session storage.
    - Enforce trusted HTTPS context, canonical Host, exact allowlisted Origin when present, the required dual-value Streamable HTTP Accept input while selecting JSON output, UTF-8 JSON, 1 MiB raw body, bounded headers/token/depth/method/name/arguments, and one non-batch JSON-RPC message before tenant access.
    - Integrate the exact-one Authorization header parser and redact Authorization values and request bodies from access logs, parser errors, telemetry, and error responses.
    - _Requirements: 2.3-2.7, 2.31, 2.32, 2.34, 7.3, 7.4, 7.10_

  - [x] 6.2 Implement request-scoped SDK construction and disposal
    - Create a fresh `McpServer` or protocol dispatcher and fresh stateless `StreamableHTTPServerTransport` with `sessionIdGenerator: undefined`, or an equivalently isolated adapter, for every POST after boundary validation.
    - Keep no server, transport, handler extra, callback, abort controller, request-ID map, protocol-version map, or mutable SDK state across requests; dispose request-owned objects in `finally` after success, notification, denial, parse failure, handler failure, or cancellation.
    - Fail closed when safe construction or disposal cannot be established and never pool an SDK object.
    - _Requirements: 3.1, 3.5, 7.3-7.5, 7.9, 7.10_

  - [x] 6.3 Implement stateless initialization and protocol-version handling
    - Handle authenticated `initialize`, negotiate only the finite reviewed version set, and advertise only tools without list-change notifications, resources, prompts, logging, sampling, elicitation, tasks, subscriptions, sessions, or server-initiated features.
    - Schema-validate `notifications/initialized`, require a supported `MCP-Protocol-Version`, return 202 with no body, and persist no lifecycle state.
    - Require a supported `MCP-Protocol-Version` on every operation-phase POST and return bounded stateless failures for missing, malformed, or unsupported versions without remembered negotiation state.
    - _Requirements: 3.1, 3.5, 6.1, 7.3, 7.4, 7.10_

  - [x] 6.4 Register only Connection Introspection
    - Implement `ping`, `tools/list`, and `tools/call` with exactly one advertised tool, `animates_access_manifest`, accepting only an empty argument object.
    - Route every introspection call through independent credential verification, current owner Membership, the Agent tenant transaction runner, RLS, and the MCP Access Manifest projector.
    - Reject unknown methods, tools, capabilities, notifications, client-sent responses, batches, and non-empty arguments without World data or effects; advertise none of the six unavailable setup operations.
    - _Requirements: 3.1-3.6, 4.6-4.13, 6.1, 6.10-6.12, 7.3-7.9_

  - [x]* 6.5 Add MCP lifecycle, boundary, credential, and capability contract tests
    - Exercise authenticated initialize → initialized → operation sequences and operation-phase messages without prior in-memory state, verifying the explicit protocol-version contract and absence of process-memory or database protocol sessions.
    - Verify POST-only handling, fixed GET 405, JSON-only responses, no session ID/SSE/unsolicited messages, exact capability snapshot, boundary limits, exact-one Authorization header behavior, generic pre-principal 401 versus post-verification 403, and no handler invocation after denial.
    - Instrument construction and disposal and require one fresh server and stateless transport per POST with no live object after completion.
    - _Requirements: 2.3-2.7, 2.34, 3.5, 4.13, 6.1, 7.3-7.10, 8.17_

  - [x]* 6.6 Write the property test for request, principal, and pool isolation
    - **Property 7: MCP and Agent Client request context remain distinct and isolated**
    - Generate concurrent and sequential request sets with different credentials and Worlds, identical and overlapping JSON-RPC identifiers, reversed completion, handler errors, cancellation, and PostgreSQL pool reuse across all principal kinds.
    - Assert response IDs, bodies, errors, aborts, SDK objects, Agent Client/RLS context, and allowed rows remain request-local; assert no unsolicited message is emitted and absent, stale, malformed, foreign, or prior context authorizes nothing.
    - Run at least 100 bounded cases against isolated PostgreSQL with the production migrations/runtime role and retain the failing seed using the design's required property comment format.
    - **Validates: Requirements 7.1, 7.3-7.10, 7.14, 7.15**

  - [x]* 6.7 Add static-credential cross-client concurrency integration tests
    - Use the real Fastify route and exact SDK version with two Animates-issued static credentials, then send simultaneous requests with overlapping JSON-RPC IDs, different Worlds, mixed success and failure, cancellation, and reversed completion.
    - Prove each HTTP response, Agent Client, tenant context, error, abort, callback, and event remains with its originating request and that no SDK instance handles more than one POST.
    - Verify route binding, token non-passthrough, six unavailable permissions, introspection-only discovery, expiry, rotation, old-token rejection, revocation, and generic denial behavior.
    - _Requirements: 2.8-2.11, 3.1-3.18, 4.6, 4.10, 5.4, 7.1-7.20, 8.17_

- [x] 7. Add maker-facing API and web access management
  - [x] 7.1 Implement Interactive User management API routes
    - Add Supabase-session-authenticated routes for setup validation and confirmation, connection list/history, current manifest, rotation confirmation, and idempotent revocation using current Membership checks.
    - Derive owner, Organization, and World authority server-side; recheck Administrator authority in creation, rotation, and revocation transactions; allow current owners with active Membership to view their connection and current Organization Administrators to inspect and revoke according to policy.
    - Return field-safe validation, explicit current-manifest unavailable state, and raw credentials only in the original successful post-commit creation or rotation response with no-store headers; omit the secret from retries and every other response.
    - _Requirements: 1.6-1.27, 2.12-2.34, 4.1-4.5, 4.11-4.13, 5.1-5.10, 6.11_

  - [x] 7.2 Build connection setup, confirmation, and one-time credential views
    - Add the Agent access section to the existing World page with a separate agent-name field, exactly-one-World selector, the six unique permissions initially unchecked, expiry control bounded to 1 minute through 30 days, and a revocation notice.
    - Render the final confirmation summary with the trimmed name, one World, selected permissions, and expiry date/time/timezone plus an explicit confirmation control.
    - After committed creation or rotation, hold the raw token only in ephemeral component state and show the non-recovery warning, copy control, and instructions to store it as `ANIMATES_AGENT_TOKEN`, send `Authorization: Bearer ${ANIMATES_AGENT_TOKEN}` to `https://animates.world/mcp`, keep it out of committed configuration, reload changed environment or configuration values, and reconnect the MCP client.
    - Clear the token on navigation or reload and direct makers who lose it to perform a fresh rotation.
    - _Requirements: 1.1-1.5, 1.12, 1.13, 2.1, 2.24-2.29, 2.35-2.39_

  - [x] 7.3 Build connection history, manifest, rotation, and revocation views
    - Show Active, Revoked, and Expired entries with owner, World, state, grants, availability, creation/expiry/revocation/generated/last-use times, current revocation status, and authorized rotation/revocation controls.
    - Display exactly `Never used` only when the committed last-success timestamp is absent; otherwise display that timestamp. Preserve inactive history and show `Access manifest unavailable` rather than cached data when the current read fails.
    - Render Security Events in ascending event-time order with sequence as the tie-breaker, and distinguish granted permissions from approvals using semantic labels and keyboard-accessible controls.
    - _Requirements: 2.40, 2.41, 4.1-4.5, 4.7-4.12, 5.1, 5.7, 6.3, 8.10, 8.11_

  - [x]* 7.4 Add API authorization and web component tests
    - Cover Administrator create/rotate/revoke, owner viewing, another Organization Administrator management, and Operator/Observer/inactive/foreign denials using verified Supabase session fixtures and real Membership rows.
    - Verify every setup field, unchecked catalog controls, timezone display, final confirmation, one-time credential state, exact static-header instructions, no-recovery and commit warnings, reload/reconnect guidance, unavailable manifest state, inactive history, sorted events, exact `Never used` behavior, approval distinction, and accessible labels.
    - Scan API/UI snapshots, errors, navigation state, storage, and logs for raw credentials, private addresses, secret references, signed URLs, installation details, and transaction context canaries.
    - _Requirements: 1.1-1.27, 2.1, 2.24-2.41, 4.1-4.12, 5.1-5.10, 6.3, 8.9-8.11, 8.17_

- [ ] 8. Integrate and validate the complete static-bearer boundary
  - [x]* 8.1 Add the complete automated restart and fail-closed scenario
    - Drive confirmed Active connection creation, one-time token capture, initialization, initialized notification, tool discovery, introspection, current-role change, rotation, expiry, revocation, and service/database-pool recreation using the real API, migrations, runtime role, and web authorization path.
    - Verify PostgreSQL alone restores connection scope, grants, credential expiry and invalidation, lifecycle/event order, last-success time, and inactive history; unreadable or inconsistent records must deny before tenant World access.
    - _Requirements: 2.8-2.11, 2.40, 2.41, 3.1-3.18, 4.6-4.13, 5.2-5.9, 7.19, 7.20, 8.1-8.22_

  - [x]* 8.2 Add final secret-exclusion and operation-surface validation
    - Scan persisted rows, application and HTTP logs, URLs, headers, JSON/MCP bodies, Access Manifests, Security Events, snapshots, browser persistence, and errors after successful, failed, retried, and lost-response flows; require raw credentials to occur only in an original successful creation or rotation response.
    - Assert that the MCP surface exposes no setup mutation, approval, Device Check execution, physical action, direct database access, protocol session, SSE, or unadvertised capability and that all six setup operations remain unavailable.
    - _Requirements: 2.25-2.34, 4.10, 6.1, 6.6-6.12, 7.16-7.18, 8.9, 8.17_

  - [ ]* 8.3 Run repository validation in single-run mode
    - Run migrations from a clean isolated database, then run build, type-check, lint, all selected Vitest/property/integration/contract suites, and lockfile/version checks without watch mode.
    - Fail validation if the resolved MCP SDK is not exactly `1.32.2`, any request-scoped instance or database context leaks or is reused, an unavailable operation is advertised, a credential leaks, or existing Interactive User, Background Agent, and Environment Gateway tests regress.
    - _Requirements: 3.5, 6.1, 7.1-7.20, 8.9, 8.16, 8.17_

  - [ ]* 8.4 Add and run the live Kiro static-header interoperability smoke test
    - Add a repeatable smoke harness and secret-free Kiro configuration template for the current selected Kiro IDE or CLI build, using `ANIMATES_AGENT_TOKEN` outside committed configuration and the static header `Authorization: Bearer ${ANIMATES_AGENT_TOKEN}` for `https://animates.world/mcp`.
    - Create an Agent Connection through the Animates web flow, capture its one-time token, initialize, send the initialized notification, list tools, and call Connection Introspection.
    - Rotate through Animates, verify the old token is denied, replace the environment value, reload changed environment or configuration, reconnect Kiro, and verify the replacement token succeeds without changing the earlier last-success timestamp until that successful request commits.
    - Revoke through Animates and verify the replacement token is denied after reconnect and after service restart. Record the Kiro build, protocol version, and redacted results without recording credentials.
    - _Requirements: 2.3-2.11, 2.14-2.20, 2.31-2.39, 2.41, 3.1-3.18, 4.6-4.13, 5.2-5.4, 7.19, 7.20_

- [x] 9. Final checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- The implementation language is TypeScript, as specified by the accepted design.
- This story implements the Agent Client authority boundary, static-bearer management surfaces, and Connection Introspection only. The six setup permissions remain grantable but `Unavailable`; later stories implement their setup tools.
- MCP OAuth onboarding is deferred to a later story and has no implementation or test task in this plan.
- Supabase Auth authenticates humans only. Agent Clients use separately generated opaque Animates credentials whose current one-World authority remains in PostgreSQL.
- Raw credentials are available only to the original successful post-commit creation or rotation response. Animates persists no recoverable representation and cannot redisplay or recover a lost credential.
- Every MCP POST is independently authenticated and authorized. No SDK server, transport, request map, protocol negotiation map, abort controller, database context, or session state is shared between requests.
- Property tasks use `fast-check`, at least 100 generated cases, retained failure seeds, and the exact design comment `Feature: agent-world-permissions, Property {number}: {property title}`.
- Tasks marked with `*` are test tasks and may be skipped for a faster implementation pass. Security-boundary, lifecycle/RLS, request-isolation, restart, and live Kiro tests remain necessary before the feature can be treated as verified.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2"] },
    { "id": 1, "tasks": ["1.3", "2.1"] },
    { "id": 2, "tasks": ["2.2"] },
    { "id": 3, "tasks": ["2.3"] },
    { "id": 4, "tasks": ["2.4", "3.1"] },
    { "id": 5, "tasks": ["3.2"] },
    { "id": 6, "tasks": ["3.3", "3.4"] },
    { "id": 7, "tasks": ["3.5", "3.6", "4.1"] },
    { "id": 8, "tasks": ["4.2"] },
    { "id": 9, "tasks": ["4.3", "4.5"] },
    { "id": 10, "tasks": ["4.4"] },
    { "id": 11, "tasks": ["4.6", "4.7", "5.1"] },
    { "id": 12, "tasks": ["5.2", "5.3"] },
    { "id": 13, "tasks": ["5.4", "5.5"] },
    { "id": 14, "tasks": ["5.6", "5.7", "5.8", "6.1"] },
    { "id": 15, "tasks": ["6.2"] },
    { "id": 16, "tasks": ["6.3"] },
    { "id": 17, "tasks": ["6.4"] },
    { "id": 18, "tasks": ["6.5", "6.6"] },
    { "id": 19, "tasks": ["6.7", "7.1"] },
    { "id": 20, "tasks": ["7.2"] },
    { "id": 21, "tasks": ["7.3"] },
    { "id": 22, "tasks": ["7.4", "8.1"] },
    { "id": 23, "tasks": ["8.2"] },
    { "id": 24, "tasks": ["8.3"] },
    { "id": 25, "tasks": ["8.4"] }
  ]
}
```
