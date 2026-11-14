-- Up Migration

-- Task group 5: project current access.
--
-- Connection Introspection must return the requesting connection's own Access
-- Manifest. Migration 023's introspection function omits the World name, the
-- timestamps, the revocation time and the last successful use, and an
-- agent_client has no SELECT on World or Security Event rows. This adds one
-- narrow SECURITY DEFINER function that returns exactly those facts for the
-- caller's own connection. It takes no arguments: the connection, Organization
-- and World all come from the validated transaction context. It returns no
-- credential, digest, lookup id or Security Event row. Nothing existing is
-- changed.

CREATE FUNCTION app.agent_manifest_source()
RETURNS TABLE (
  connection_id          uuid,
  agent_name             text,
  state                  text,
  latest_state_event     text,
  created_at             timestamptz,
  expires_at             timestamptz,
  revoked_at             timestamptz,
  last_successful_use_at timestamptz,
  world_id               uuid,
  world_name             text,
  permissions            text[]
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  v_connection   uuid := app.context_uuid('app.principal_id');
  v_organization uuid := app.context_uuid('app.organization_id');
  v_environment  uuid;
BEGIN
  -- Only a validated agent_client running Connection Introspection.
  IF app.current_principal_type() IS DISTINCT FROM 'agent_client'
    OR v_connection IS NULL
    OR v_organization IS NULL
    OR app.current_operation() IS DISTINCT FROM 'connection_introspection'
  THEN
    RETURN;
  END IF;

  BEGIN
    PERFORM app.validate_runtime_context();
    v_environment :=
      (pg_catalog.current_setting('app.environment_ids', true)::jsonb ->> 0)::uuid;
  EXCEPTION
    WHEN OTHERS THEN
      RETURN;
  END;

  RETURN QUERY
    SELECT
      ac.id,
      ac.name,
      ac.state,
      (
        SELECT ev.event_kind
          FROM app.agent_security_event AS ev
         WHERE ev.connection_id = ac.id
           AND ev.event_kind IN (
             'connection_activated', 'connection_revoked', 'connection_expired'
           )
         ORDER BY ev.sequence DESC
         LIMIT 1
      ),
      ac.created_at,
      ac.expires_at,
      ac.revoked_at,
      ac.last_successful_use_at,
      e.id,
      e.name,
      ARRAY(
        SELECT p.permission
          FROM app.agent_connection_permission AS p
         WHERE p.connection_id = ac.id
         ORDER BY p.permission
      )
    FROM app.agent_connection AS ac
    JOIN app.environment AS e
      ON e.id = ac.environment_id AND e.organization_id = ac.organization_id
   WHERE ac.id = v_connection
     AND ac.organization_id = v_organization
     AND ac.environment_id = v_environment;
END;
$$;

REVOKE ALL ON FUNCTION app.agent_manifest_source() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.agent_manifest_source() TO dead_reckoning_runtime;

-- Down Migration
--
-- DROP FUNCTION app.agent_manifest_source();
