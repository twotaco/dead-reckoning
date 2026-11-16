# Implementation Plan: Read and Watch a Running World

## Overview

This plan extends the existing Agent World Permissions boundary with read-only MCP access to a World's Channel, turn facts, device health, and spend. Work proceeds from the permission catalog extension through the data model changes needed to record and sequence events, then to the four MCP tools, and finally to the connection setup UI update.

The plan preserves the accepted transport and authorization decisions: stateless `POST /mcp`; JSON only; no SSE, server-push, or shared lifecycle state; fresh request-scoped dispatch per POST; and Effective Authorization evaluated at the Authorization Linearization Point for every request.

## Tasks

- [ ] 1. Extend the permission catalog to nine items
  - [ ] 1.1 Extend domain types and startup checks
    - Add `read_channel`, `read_diagnostics`, and `see_pictures` to the `SetupPermission` union type in `packages/domain`.
    - Register three new operations (`read_channel`, `read_diagnostics_facts`, `read_diagnostics_health`, `read_diagnostics_spend`) as `Unavailable`; they become `Implemented` when their tool handlers are registered in task 3.
    - Update the startup catalog drift check to expect exactly nine permission identifiers and four new operations.
    - _Requirements: 1.2, 1.5, 1.6_

  - [ ] 1.2 Update contract tests for the nine-item catalog
    - Update the contract test that asserts the six-item catalog to assert the nine-item catalog.
    - Add assertions that `read_channel`, `read_diagnostics`, and `see_pictures` are present, non-duplicated, and carry no setup authority.
    - Verify that drift detection fails on eight-item or ten-item catalogs.
    - _Requirements: 1.2, 1.3, 1.6_

  - [ ] 1.3 Update the connection setup form
    - Add a "Read permissions" section to the Agent Connection setup form in the Animates Web Application, below the existing "Setup permissions" section.
    - Render `read_channel`, `read_diagnostics`, and `see_pictures` as unselected checkboxes with labels describing their purpose.
    - Confirm the new permissions appear in the Final Confirmation Summary and in the Access Manifest.
    - _Requirements: 1.1, 1.4_

- [ ] 2. Add the Turn Input Record and World event sequence
  - [ ] 2.1 Create the migration
    - Add the `turn_input_record` table with the columns described in design.md: `id`, `organization_id`, `environment_id`, `channel_entry_id` (unique), `mate_id`, `inputs_json`, `created_at`.
    - Add the `world_event_sequence` table with one row per World (`environment_id`, `last_seq` bigint).
    - Add a `world_event_seq` bigint column (nullable, default null) to the Channel entry table, the device observation table, and the spend record table.
    - Enable and force RLS on `turn_input_record` and `world_event_sequence`; add Agent Client read policies restricted to the matching environment and operation context. Add no broad runtime DML grants.
    - Update `packages/postgres/MIGRATIONS.md`.
    - _Requirements: 3.1, 6.5, 6.6, 7.4_

  - [ ] 2.2 Write Turn Input Records at Mate-turn commit time
    - In the Mate-turn commit path, before the transaction commits: increment the World's `last_seq` with `SELECT ... FOR UPDATE`, assign the new value as `world_event_seq` on the Channel entry, and insert a `turn_input_record` row with the ordered observations, memories, and messages shown to the Mate, with Sensitive Configuration excluded.
    - Confirm that the insertion is part of the same transaction as the Channel entry; on rollback neither row is committed.
    - _Requirements: 3.1, 6.6_

  - [ ] 2.3 Assign sequence numbers to observations and spend records
    - In the device observation write path, assign `world_event_seq` using the same per-World `SELECT ... FOR UPDATE` increment.
    - In the spend aggregation write path, assign or update `world_event_seq` using the same increment.
    - _Requirements: 6.5, 6.6_

  - [ ]* 2.4 Add Turn Input Record and sequence integration tests
    - Apply the new migration to isolated PostgreSQL and verify that a Mate turn commit writes both the Channel entry and a matching `turn_input_record` in the same transaction; rollback writes neither.
    - Verify that `world_event_seq` values are strictly increasing across concurrent inserts for the same World.
    - Verify that Agent Client read with the correct operation context returns the row; cross-World and missing-context reads return nothing.
    - _Requirements: 3.1, 6.5, 6.6, 7.4_

  - [ ] 2.5 Add Turn Input Record retention job
    - Add a background task that deletes `turn_input_record` rows where `created_at < now() - retention_days * interval '1 day'`, using `TURN_INPUT_RECORD_RETENTION_DAYS` from environment (default 30).
    - _Requirements: 3.8_

- [ ] 3. Implement the read MCP tools
  - [ ] 3.1 Implement the `read_channel` tool
    - Register the `read_channel` tool on the existing `POST /mcp` endpoint.
    - Authorize the tool with Effective Authorization requiring `read_channel` in the Granted Permission Set and the Connection Owner's current viewing authority.
    - Query Channel entries for the World Scope where `world_event_seq > cursor` (or from the beginning if no cursor), ordered ascending, up to the page limit.
    - For each entry include speaker identity and kind, wake reason, entry text in a labeled data field, entry time, Turn_Timing fields, and observation reference.
    - For picture links: generate a Short_Lived_Picture_URL only if the Agent Connection has a current active `see_pictures` grant; otherwise omit the field.
    - Return the cursor set to the highest `world_event_seq` among returned rows.
    - Add the untrusted-text advisory to the tool description.
    - Mark the `read_channel` operation as `Implemented` in the operation registry.
    - _Requirements: 2.1–2.11_

  - [ ] 3.2 Implement Short_Lived_Picture_URL generation
    - Add a service that generates a signed S3 URL for a given picture key, expiring at `min(credential_expiry_time, now + 15 minutes)`.
    - Reuse this service for picture links in `read_channel`, `read_turn_facts`, and future tools.
    - Ensure raw S3 paths or long-lived URLs are never returned directly.
    - _Requirements: 2.4, 3.4, 7.5_

  - [ ] 3.3 Implement the `read_turn_facts` tool
    - Register the `read_turn_facts` tool on `POST /mcp`.
    - Authorize with `read_diagnostics`.
    - Accept a `channel_entry_id` parameter. Look up the matching `turn_input_record` row.
    - Return `status: "recorded"` with the ordered inputs when a row exists, `status: "not_recorded"` when the entry predates this story's deployment, or `status: "retention_expired"` when the row has been deleted.
    - For picture references in inputs: apply `see_pictures` gate and generate Short_Lived_Picture_URL.
    - Return the current cursor.
    - Add the untrusted-text advisory to the tool description.
    - Mark the `read_diagnostics_facts` operation as `Implemented`.
    - _Requirements: 3.2–3.11_

  - [ ] 3.4 Implement the `read_health` tool
    - Register the `read_health` tool on `POST /mcp`.
    - Authorize with `read_diagnostics`.
    - For each Installed Device in the World Scope: query capability status, the most recent N observations, and the most recent check results with outcomes and reasons. Apply the explicit field allowlist to exclude Sensitive Configuration.
    - For each Environment Gateway: query the most recent online and offline timestamps from committed records.
    - Return the results with `world_event_seq` on each record and the cursor set to the highest value.
    - Add the untrusted-text advisory to the tool description.
    - Mark the `read_diagnostics_health` operation as `Implemented`.
    - _Requirements: 4.1–4.7_

  - [ ] 3.5 Implement the `read_spend` tool
    - Register the `read_spend` tool on `POST /mcp`.
    - Authorize with `read_diagnostics`.
    - Aggregate model usage by calendar day and Mate or Director from stored records for the World Scope. Filter to days with at least one committed invocation. Apply cursor filtering.
    - Return records with `world_event_seq` and the cursor.
    - _Requirements: 5.1–5.6_

  - [ ]* 3.6 Add read tool authorization and isolation tests
    - For each tool, verify that a request without the required permission is rejected at the Authorization Linearization Point.
    - Verify that a request with the permission but a revoked or expired connection is rejected.
    - Verify that the tool returns no data from other Worlds or other Organizations.
    - Verify that the cursor prevents duplicate events across sequential calls and that an empty result returns the same cursor.
    - Verify that the `see_pictures` gate causes picture URLs to be omitted from `read_channel` and `read_turn_facts` responses when the grant is absent.
    - _Requirements: 2.5, 2.8, 2.11, 3.10, 3.11, 4.6, 5.5, 7.1–7.4_

- [ ] 4. Update Access Manifest and integration
  - [ ] 4.1 Add read permissions to the Access Manifest
    - Update the Access Manifest response to include `read_channel`, `read_diagnostics`, and `see_pictures` with their current Permission Availability alongside the existing six setup permissions.
    - Confirm that Connection Introspection returns the nine-permission manifest for a connection holding one or more read permissions.
    - _Requirements: 1.4_

  - [ ]* 4.2 Add an end-to-end test for a read-only connection
    - Create a test Agent Connection with only `read_channel` granted. Confirm that `read_turn_facts`, `read_health`, and `read_spend` are denied. Confirm that `read_channel` returns Channel entries. Confirm that adding `see_pictures` to the grant causes picture URLs to appear. Confirm that revoking the connection causes all read tool calls to be rejected.
    - _Requirements: 1.3, 2.11, 7.1_
