-- Up Migration

-- ─────────────────────────────────────────────────────────────────────────────
-- Setup-focused Animates MCP tools, Requirements 12 to 14: an Administrator
-- changes an active connection's permissions or its expiry, and deletes an
-- inactive connection from the list.
--
--   1. app.agent_connection.removed_at: when a revoked or expired connection
--      was deleted from the list. The row, its permissions, credentials and
--      Security Events stay, so the history can still be reviewed; the list
--      leaves it out. An active connection can't be removed.
--   2. Three Security Event kinds: permissions_changed,
--      credential_expiry_changed and connection_removed.
--   3. DELETE on app.agent_connection_permission, for an Administrator under
--      agent_connection_manage, so a grant can be taken away.
--   4. The credential guard lets expires_at change on the current credential
--      (not invalidated), and on nothing else. Every other column stays fixed.
-- The existing policies are unchanged.
-- ─────────────────────────────────────────────────────────────────────────────

ALTER TABLE app.agent_connection ADD COLUMN removed_at timestamptz;
ALTER TABLE app.agent_connection ADD CONSTRAINT agent_connection_removed_inactive
  CHECK (removed_at IS NULL OR state <> 'active');

ALTER TABLE app.agent_security_event DROP CONSTRAINT agent_security_event_event_kind_check;
ALTER TABLE app.agent_security_event ADD CONSTRAINT agent_security_event_event_kind_check
  CHECK (event_kind IN (
    'connection_created',
    'connection_activated',
    'credential_rotated',
    'connection_revoked',
    'connection_expired',
    'request_denied',
    'review_request_decided',
    'permissions_changed',
    'credential_expiry_changed',
    'connection_removed'
  ));

GRANT DELETE ON app.agent_connection_permission TO dead_reckoning_runtime;

CREATE POLICY agent_connection_permission_delete_interactive ON app.agent_connection_permission
  FOR DELETE TO dead_reckoning_runtime
  USING (
    app.interactive_role_allows(organization_id, ARRAY['administrator'])
    AND app.operation_is('agent_connection_manage')
  );

CREATE OR REPLACE FUNCTION app.agent_credential_immutable_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.id              IS DISTINCT FROM OLD.id
    OR NEW.connection_id   IS DISTINCT FROM OLD.connection_id
    OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
    OR NEW.generation      IS DISTINCT FROM OLD.generation
    OR NEW.lookup_id       IS DISTINCT FROM OLD.lookup_id
    OR NEW.keyed_digest    IS DISTINCT FROM OLD.keyed_digest
    OR NEW.route_binding   IS DISTINCT FROM OLD.route_binding
    OR NEW.issued_at       IS DISTINCT FROM OLD.issued_at
    -- The expiry of the current credential may be changed by its owner; an invalidated one's never.
    OR (NEW.expires_at IS DISTINCT FROM OLD.expires_at
        AND (OLD.invalidated_at IS NOT NULL OR NEW.invalidated_at IS NOT NULL))
    OR (OLD.invalidated_at IS NOT NULL
        AND NEW.invalidated_at IS DISTINCT FROM OLD.invalidated_at)
  THEN
    RAISE EXCEPTION USING
      ERRCODE = '42501',
      MESSAGE = 'agent credential metadata is immutable';
  END IF;
  RETURN NEW;
END;
$$;

-- Down Migration

CREATE OR REPLACE FUNCTION app.agent_credential_immutable_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.id              IS DISTINCT FROM OLD.id
    OR NEW.connection_id   IS DISTINCT FROM OLD.connection_id
    OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
    OR NEW.generation      IS DISTINCT FROM OLD.generation
    OR NEW.lookup_id       IS DISTINCT FROM OLD.lookup_id
    OR NEW.keyed_digest    IS DISTINCT FROM OLD.keyed_digest
    OR NEW.route_binding   IS DISTINCT FROM OLD.route_binding
    OR NEW.issued_at       IS DISTINCT FROM OLD.issued_at
    OR NEW.expires_at      IS DISTINCT FROM OLD.expires_at
    OR (OLD.invalidated_at IS NOT NULL
        AND NEW.invalidated_at IS DISTINCT FROM OLD.invalidated_at)
  THEN
    RAISE EXCEPTION USING
      ERRCODE = '42501',
      MESSAGE = 'agent credential metadata is immutable';
  END IF;
  RETURN NEW;
END;
$$;

DROP POLICY agent_connection_permission_delete_interactive ON app.agent_connection_permission;
REVOKE DELETE ON app.agent_connection_permission FROM dead_reckoning_runtime;

-- The new event kinds would break the old list, so remove those first.
DELETE FROM app.agent_security_event
 WHERE event_kind IN ('permissions_changed', 'credential_expiry_changed', 'connection_removed');
ALTER TABLE app.agent_security_event DROP CONSTRAINT agent_security_event_event_kind_check;
ALTER TABLE app.agent_security_event ADD CONSTRAINT agent_security_event_event_kind_check
  CHECK (event_kind IN (
    'connection_created',
    'connection_activated',
    'credential_rotated',
    'connection_revoked',
    'connection_expired',
    'request_denied',
    'review_request_decided'
  ));

ALTER TABLE app.agent_connection DROP CONSTRAINT agent_connection_removed_inactive;
ALTER TABLE app.agent_connection DROP COLUMN removed_at;
