-- Up Migration

-- Task group 3: direct Agent Connection creation and credential lifecycle.
--
-- Migration 1762100000026 granted INSERT on agent_credential and
-- agent_security_event and UPDATE on agent_credential, but with forced RLS and
-- no matching policy those writes were denied. This migration adds only the
-- policies the creation, rotation, revocation and expiry flows need. It does
-- not change any existing policy or function.
--
-- Every new policy requires an Interactive User who is a current
-- administrator of the row's Organization, under the same
-- `agent_connection_manage` operation that already guards agent_connection.
-- An agent_client gets no access to credential or security event rows.

CREATE POLICY agent_credential_insert_interactive ON app.agent_credential
  FOR INSERT TO dead_reckoning_runtime
  WITH CHECK (
    app.interactive_role_allows(organization_id, ARRAY['administrator'])
    AND app.operation_is('agent_connection_manage')
  );

CREATE POLICY agent_credential_update_interactive ON app.agent_credential
  FOR UPDATE TO dead_reckoning_runtime
  USING (
    app.interactive_role_allows(organization_id, ARRAY['administrator'])
    AND app.operation_is('agent_connection_manage')
  )
  WITH CHECK (
    app.interactive_role_allows(organization_id, ARRAY['administrator'])
    AND app.operation_is('agent_connection_manage')
  );

CREATE POLICY agent_security_event_insert_interactive ON app.agent_security_event
  FOR INSERT TO dead_reckoning_runtime
  WITH CHECK (
    app.interactive_role_allows(organization_id, ARRAY['administrator'])
    AND app.operation_is('agent_connection_manage')
  );

-- At most one current (not invalidated) credential generation per connection.
CREATE UNIQUE INDEX agent_credential_one_current_idx
  ON app.agent_credential (connection_id)
  WHERE invalidated_at IS NULL;

-- Credential metadata is immutable except for being invalidated, once.
-- The runtime role already holds a table-wide UPDATE grant from migration
-- 023; this trigger narrows what an UPDATE can change without altering it.
CREATE FUNCTION app.agent_credential_immutable_guard()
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

CREATE TRIGGER agent_credential_immutable
  BEFORE UPDATE ON app.agent_credential
  FOR EACH ROW EXECUTE FUNCTION app.agent_credential_immutable_guard();

-- Down Migration
--
-- DROP TRIGGER agent_credential_immutable ON app.agent_credential;
-- DROP FUNCTION app.agent_credential_immutable_guard();
-- DROP INDEX app.agent_credential_one_current_idx;
-- DROP POLICY agent_security_event_insert_interactive ON app.agent_security_event;
-- DROP POLICY agent_credential_update_interactive ON app.agent_credential;
-- DROP POLICY agent_credential_insert_interactive ON app.agent_credential;
