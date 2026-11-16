# Implementation Plan: Read and Watch a Running World

## Overview

This plan extends the existing Agent World Permissions boundary with read-only MCP access to a World's event stream, turn facts, device health, and spend. Work proceeds from the permission catalog extension through the data model changes needed to record events and sequence them, then to the four MCP tools, and finally to the connection setup UI update.

The plan preserves the accepted transport and authorization decisions: stateless `POST /mcp`; JSON only; no SSE, server-push, or shared lifecycle state; fresh request-scoped dispatch per POST; and Effective Authorization evaluated at the Authorization Linearization Point for every request.

## Tasks

- [x] 1. Extend the permission catalog to nine items
  - [x] 1.1 Extend domain types and startup checks
    - Add `read_channel`, `read_diagnostics`, and `see_pictures` to the `SetupPermission` union type in `packages/domain`.
    - Register five new operations (`read_channel_events`, `read_diagnostics_events`, `read_diagnostics_facts`, `read_diagnostics_health`, `read_diagnostics_spend`) as `Unavailable`; they become `Implemented` when their tool handlers are registered in task 3.
    - Update the startup catalog drift check to expect exactly nine permission identifiers and five new operations (one per new registered operation).
    - _Requirements: 1.2, 1.5, 1.6_

  - [x] 1.2 Update contract tests for the nine-item catalog
    - Update the contract test that asserts the six-item catalog to assert the nine-item catalog.
    - Add assertions that `read_channel`, `read_diagnostics`, and `see_pictures` are present, non-duplicated, and carry no setup authority.
    - Verify that drift detection fails on eight-item or ten-item catalogs.
    - _Requirements: 1.2, 1.3, 1.6_

  - [x] 1.3 Update the connection setup form
    - Add a "Read permissions" section to the Agent Connection setup form in the Animates Web Application, below the existing "Setup permissions" section.
    - Render `read_channel`, `read_diagnostics`, and `see_pictures` as unselected checkboxes with labels describing their purpose.
    - Confirm the new permissions appear in the Final Confirmation Summary and in the Access Manifest.
    - _Requirements: 1.1, 1.4_

- [x] 2. Add the data infrastructure for recording and sequencing events
  - [x] 2.1 Create the migration
    - Add the `world_event_sequence` table (one row per World: `environment_id`, `organization_id`, `last_seq`).
    - Create the `app.next_world_event_seq(target_environment_id uuid)` SECURITY DEFINER function as described in design.md. Grant `dead_reckoning_runtime` EXECUTE on this function only; grant no direct INSERT, UPDATE, or DELETE on `world_event_sequence`.
    - Backfill one `world_event_sequence` row for every existing World (environment) in the migration, so the first call for any pre-existing environment succeeds without relying on the function's INSERT ON CONFLICT path.
    - Add the `turn_input_record` table with columns: `id`, `organization_id`, `environment_id`, `channel_entry_id` (unique), `mate_id`, `inputs_json` (nullable), `created_at`, `deleted_at` (nullable). The `deleted_at` column is null for recorded rows and set by the retention job for soft-deleted rows. No `world_event_seq` column; this table is a lookup record, not a stream event.
    - Add the `model_usage_record` table with columns: `id`, `organization_id`, `environment_id`, `actor_id`, `actor_kind`, `model_identifier`, `input_tokens` (nullable), `output_tokens` (nullable), `elapsed_ms`, `called_at`.
    - Add the `gateway_status_event` table with columns: `id`, `organization_id`, `environment_id`, `gateway_id`, `status`, `event_time`, `world_event_seq`.
    - Add `world_event_seq` bigint (nullable, assigned on write) to the Channel entry table, the device observation table, and the check result table.
    - Enable and force RLS on all new tables. Add Agent Client read policies restricted to matching environment and operation context. Add no broad runtime DML grants.
    - Update `packages/postgres/MIGRATIONS.md`.
    - _Requirements: 2.19, 2.20, 3.1, 3.8, 6.1–6.3, 7.4_

  - [x] 2.2 Write Turn Input Records at Mate-turn commit time
    - In the Mate-turn commit path, before the transaction commits: call `app.next_world_event_seq(environment_id)` to get the next sequence value, assign it as `world_event_seq` on the Channel entry, and insert a `turn_input_record` row with the ordered observations, memories, and messages shown to the Mate, with Sensitive Configuration excluded and `deleted_at` null.
    - Confirm that the `turn_input_record` insertion is part of the same transaction as the Channel entry; on rollback neither row is committed. The `turn_input_record` row gets no `world_event_seq`; it is a lookup record keyed by `channel_entry_id`.
    - _Requirements: 2.19, 2.20, 3.1_

  - [x] 2.3 Write Model_Usage_Records at Mate-turn and Director-call commit time
    - After every Mate-turn model call completes, commit a `model_usage_record` row (actor kind `mate`, actor identifier, model identifier, input tokens, output tokens, elapsed time) in its own independent transaction, regardless of whether the Mate-turn transaction commits or rolls back.
    - After every Director-call model call completes, commit a matching `model_usage_record` row (actor kind `director`) in its own independent transaction.
    - Confirm that a model call that fails before producing a Channel entry still produces a committed `model_usage_record`.
    - _Requirements: 6.1–6.4_

  - [x] 2.4 Assign sequence numbers to observations, check results, and gateway status events
    - In the device observation write path, call `app.next_world_event_seq(environment_id)` and assign the result to `world_event_seq`.
    - In the check result write path, call `app.next_world_event_seq(environment_id)` and assign the result to `world_event_seq`.
    - In the gateway heartbeat handler: when a heartbeat arrives and `last_seen_at` was more than the Gateway_Online_Threshold ago, call `app.next_world_event_seq(environment_id)`, insert a `gateway_status_event` row with status `online`, and assign the sequence value to it.
    - In the background gateway checker: when a gateway's `last_seen_at` has crossed the Gateway_Online_Threshold and no prior `offline` event exists for the current absence period, call `app.next_world_event_seq(environment_id)`, insert a `gateway_status_event` row with status `offline`, and assign the sequence value.
    - _Requirements: 2.5, 2.19, 2.20_

  - [x] 2.5 Add data infrastructure integration tests
    - Apply the new migration to isolated PostgreSQL.
    - Verify that a Mate turn commit writes the Channel entry and a matching `turn_input_record` in the same transaction; rollback commits neither row.
    - Verify that `world_event_seq` values are strictly increasing across concurrent inserts for the same World.
    - Verify that Agent Client read with the correct operation context returns the row; cross-World and missing-context reads return nothing.
    - Verify that the SECURITY DEFINER function rejects a call where `target_environment_id` is not in the caller's `app.environment_ids` scope.
    - Verify that the first observation for a brand-new World (no pre-existing `world_event_sequence` row and no backfill row) succeeds and returns sequence value 1.
    - _Requirements: 2.19, 2.20, 3.1, 7.4_

  - [x] 2.6 Add Turn Input Record retention job
    - Add a background task that soft-deletes `turn_input_record` rows where `created_at < now() - retention_days * interval '1 day'` and `deleted_at IS NULL`, by setting `deleted_at = now()` and `inputs_json = NULL`.
    - Use `TURN_INPUT_RECORD_RETENTION_DAYS` from environment (default 30).
    - _Requirements: 3.8_

- [x] 3. Implement the read MCP tools
  - [x] 3.1 Implement the `read_events_since` tool
    - Register the `read_events_since` tool on the existing `POST /mcp` endpoint.
    - At the Authorization Linearization Point, check for at least one of `read_channel` or `read_diagnostics`; reject if neither is present.
    - Accept optional `cursor` and `limit` parameters.
    - Query Channel entry, observation, check result, and gateway_status_event rows where `world_event_seq > cursor` (or from the beginning if no cursor), filtered by granted permissions, merged and ordered by ascending `world_event_seq`, up to the limit.
    - For each Channel entry include speaker identity and kind, wake reason, entry text in a labeled data field, entry time, and Turn_Timing fields. Apply the `see_pictures` gate for picture URLs.
    - For each observation include device identifiers, observation time, and summary in a labeled data field.
    - For each check result include device identifiers, capability identifiers, outcome, and reason in labeled data fields.
    - For each gateway status include gateway identifiers, status, and event time.
    - Return `cursor` set to the highest `world_event_seq` among returned events.
    - Add the untrusted-text advisory to the tool description.
    - Mark the `read_channel_events` and `read_diagnostics_events` operations as `Implemented`.
    - _Requirements: 2.1–2.21_

  - [x] 3.2 Implement Short_Lived_Picture_URL generation
    - Add a service that generates a signed S3 URL for a given picture key, expiring at `min(credential_expiry_time, now + 15 minutes)`.
    - Reuse this service for picture links in `read_events_since` and `read_turn_facts`.
    - Ensure raw S3 paths or long-lived URLs are never returned directly.
    - _Requirements: 2.14, 3.4, 7.5_

  - [x] 3.3 Implement the `read_turn_facts` tool
    - Register the `read_turn_facts` tool on `POST /mcp`.
    - Authorize with `read_diagnostics`.
    - Accept a `channel_entry_id` parameter. Look up the matching `turn_input_record` row.
    - Return `status: "recorded"` with ordered inputs when the row exists and `deleted_at IS NULL`; `status: "retention_expired"` when the row exists and `deleted_at IS NOT NULL`; `status: "not_recorded"` when no row exists.
    - Apply the `see_pictures` gate for picture URLs in input items.
    - Add the untrusted-text advisory to the tool description.
    - Mark the `read_diagnostics_facts` operation as `Implemented`.
    - _Requirements: 3.2–3.10_

  - [x] 3.4 Implement the `read_health` tool
    - Register the `read_health` tool on `POST /mcp`.
    - Authorize with `read_diagnostics`.
    - For each Installed Device in the World Scope: query capability status, the most recent N observations, and the most recent check results with outcomes and reasons. Apply the explicit field allowlist to exclude Sensitive Configuration.
    - For each Environment Gateway: derive current online status from `last_seen_at` vs. `Gateway_Online_Threshold` (same threshold the web app uses). Include the time of the most recent `gateway_status_event` row if one exists.
    - Return no cursor.
    - Add the untrusted-text advisory to the tool description.
    - Mark the `read_diagnostics_health` operation as `Implemented`.
    - _Requirements: 4.1–4.7_

  - [x] 3.5 Implement the `read_spend` tool
    - Register the `read_spend` tool on `POST /mcp`.
    - Authorize with `read_diagnostics`.
    - Accept optional `from_date` and `to_date` parameters (ISO 8601 dates). Default to the most recent 30 calendar days.
    - Aggregate `model_usage_record` rows by calendar day and actor for the World Scope within the date range. Sum non-null token counts; return null if all records for a day-actor-model combination have null tokens.
    - Return no cursor.
    - Mark the `read_diagnostics_spend` operation as `Implemented`.
    - _Requirements: 5.1–5.7, 6.5_

  - [x] 3.6 Add read tool authorization and isolation tests
    - For each tool, verify that a request without the required permission is rejected at the Authorization Linearization Point.
    - Verify that a request with the permission but a revoked or expired connection is rejected.
    - Verify that the tool returns no data from other Worlds or other Organizations.
    - For `read_events_since`: verify that the cursor prevents duplicate events across sequential calls; verify that an empty result returns the same cursor; verify that a connection with only `read_channel` sees only channel_entry events, and one with only `read_diagnostics` sees only observation, check_result, and gateway_status events.
    - Verify that the `see_pictures` gate causes picture URLs to be omitted from `read_events_since` and `read_turn_facts` responses when the grant is absent.
    - _Requirements: 2.1–2.6, 2.8, 2.11, 3.9, 4.6, 5.6, 7.1–7.4_

- [x] 4. Update Access Manifest and integration
  - [x] 4.1 Add read permissions to the Access Manifest
    - Update the Access Manifest response to include `read_channel`, `read_diagnostics`, and `see_pictures` with their current Permission Availability alongside the existing six setup permissions.
    - Confirm that Connection Introspection returns the nine-permission manifest for a connection holding one or more read permissions.
    - _Requirements: 1.4_

  - [x] 4.2 Add an end-to-end test for a read-only connection
    - Create a test Agent Connection with only `read_channel` granted. Confirm that `read_turn_facts`, `read_health`, and `read_spend` are denied. Confirm that `read_events_since` returns only channel_entry events. Confirm that adding `see_pictures` to the grant causes picture URLs to appear in channel_entry events. Confirm that revoking the connection causes all read tool calls to be rejected.
    - Grants are fixed when a connection is created, so the test adds `see_pictures` by creating a second connection that holds `read_channel` and `see_pictures`.
    - _Requirements: 1.3, 2.3, 2.4, 2.14, 2.15, 7.1_
