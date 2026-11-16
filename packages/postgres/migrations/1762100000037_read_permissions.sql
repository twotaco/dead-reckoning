-- Up Migration

-- ─────────────────────────────────────────────────────────────────────────────
-- Task 1.1: Extend the permission catalog from six to nine values
-- ─────────────────────────────────────────────────────────────────────────────
-- Adds read_channel, read_diagnostics, and see_pictures to the CHECK constraint
-- on agent_connection_permission.permission. The constraint was added in
-- migration 026 as an inline CHECK with the auto-generated name.

ALTER TABLE app.agent_connection_permission
  DROP CONSTRAINT agent_connection_permission_permission_check;

ALTER TABLE app.agent_connection_permission
  ADD CONSTRAINT agent_connection_permission_permission_check
  CHECK (
    permission IN (
      'inspect_world_setup',
      'inspect_registry',
      'draft_device_model',
      'draft_device_setup',
      'draft_mate_onboarding',
      'request_device_check',
      'read_channel',
      'read_diagnostics',
      'see_pictures'
    )
  );

COMMENT ON TABLE app.agent_connection_permission IS
  'Explicit permission grants for one Agent Connection. Exactly the closed nine-value catalog: six setup permissions plus read_channel, read_diagnostics, and see_pictures. No wildcard or aggregate values.';
