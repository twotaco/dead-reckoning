-- Up Migration

-- Task group 4: enforce current Effective Authorization in one tenant
-- transaction.
--
-- An Agent Request arrives holding only a bearer credential, so its
-- credential has to be read before any Agent Client context exists. An
-- agent_client has (and keeps) no SELECT on credential or security event rows,
-- so three narrow SECURITY DEFINER functions do the three things the request
-- runner cannot do under RLS. None of them takes an Organization, World or
-- role from the caller, and no existing policy or function is changed.
--
--   app.lock_agent_authority_snapshot  the Authorization_Linearization_Point
--   app.record_agent_request_denial    one non-secret request_denied event
--   app.record_agent_request_success   last_successful_use_at, for the context

-- ─────────────────────────────────────────────────────────────────────────────
-- Locked snapshot
--
-- Locks, in one fixed order, every row whose change must order against the
-- request: the connection (the same row every lifecycle operation locks), its
-- credential, the owner's Membership, the World and the Organization. The data
-- is read only after the locks are held, so a revocation, rotation, Membership
-- change or role change either commits before this call and is seen, or waits
-- for this transaction and applies to the next request.
--
-- The connection is locked FOR NO KEY UPDATE so concurrent requests on one
-- connection take turns; that also makes the per-connection event sequence
-- safe to assign. Membership, World and Organization are locked FOR SHARE:
-- group 3 reads the administrator Membership without any lock, so this is the
-- only place that holds the owner's Membership steady.
--
-- The caller supplies the clock so tests can move time. The digest is returned
-- because the pepper lives outside PostgreSQL; the application compares it.
-- ─────────────────────────────────────────────────────────────────────────────

CREATE FUNCTION app.lock_agent_authority_snapshot(
  p_lookup_id text,
  p_now       timestamptz
)
RETURNS TABLE (
  credential_id             uuid,
  credential_generation     integer,
  keyed_digest              bytea,
  route_binding             text,
  credential_expires_at     timestamptz,
  credential_invalidated_at timestamptz,
  is_latest_generation      boolean,
  connection_id             uuid,
  organization_id           uuid,
  environment_id            uuid,
  owner_user_id             uuid,
  connection_state          text,
  connection_expires_at     timestamptz,
  lifecycle_version         integer,
  latest_state_event        text,
  owner_role                text,
  owner_membership_status   text,
  organization_status       text,
  environment_status        text,
  permissions               text[]
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  v_connection   uuid;
  v_organization uuid;
  v_environment  uuid;
  v_owner        uuid;
BEGIN
  IF p_lookup_id IS NULL OR p_now IS NULL THEN
    RETURN;
  END IF;

  SELECT c.connection_id
    INTO v_connection
    FROM app.agent_credential AS c
   WHERE c.lookup_id = p_lookup_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  -- 1. The connection, the row every lifecycle operation also locks first.
  SELECT ac.organization_id, ac.environment_id, ac.owner_user_id
    INTO v_organization, v_environment, v_owner
    FROM app.agent_connection AS ac
   WHERE ac.id = v_connection
     FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  -- 2. Its credential rows, then the owner's Membership, World, Organization.
  PERFORM 1 FROM app.agent_credential AS c
    WHERE c.connection_id = v_connection
      FOR SHARE;
  PERFORM 1 FROM app.membership AS m
    WHERE m.organization_id = v_organization AND m.user_id = v_owner
      FOR SHARE;
  PERFORM 1 FROM app.environment AS e
    WHERE e.id = v_environment AND e.organization_id = v_organization
      FOR SHARE;
  PERFORM 1 FROM app.organization AS o
    WHERE o.id = v_organization
      FOR SHARE;

  -- Remember which connection this transaction locked, so the denial
  -- recorder can refuse any other.
  PERFORM pg_catalog.set_config('app.authorized_agent_connection', v_connection::text, true);

  -- 3. Read everything now that nothing can change underneath it.
  RETURN QUERY
    SELECT
      cred.id,
      cred.generation,
      cred.keyed_digest,
      cred.route_binding,
      cred.expires_at,
      cred.invalidated_at,
      cred.generation = (
        SELECT MAX(latest.generation)
          FROM app.agent_credential AS latest
         WHERE latest.connection_id = v_connection
      ),
      ac.id,
      ac.organization_id,
      ac.environment_id,
      ac.owner_user_id,
      ac.state,
      ac.expires_at,
      ac.lifecycle_version,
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
      m.role,
      m.status,
      o.status,
      e.status,
      ARRAY(
        SELECT p.permission
          FROM app.agent_connection_permission AS p
         WHERE p.connection_id = ac.id
         ORDER BY p.permission
      )
    FROM app.agent_credential AS cred
    JOIN app.agent_connection AS ac ON ac.id = cred.connection_id
    JOIN app.organization     AS o  ON o.id = ac.organization_id
    JOIN app.environment      AS e  ON e.id = ac.environment_id
                                   AND e.organization_id = ac.organization_id
    LEFT JOIN app.membership  AS m  ON m.organization_id = ac.organization_id
                                   AND m.user_id = ac.owner_user_id
   WHERE cred.lookup_id = p_lookup_id
     AND ac.id = v_connection;
END;
$$;

REVOKE ALL ON FUNCTION app.lock_agent_authority_snapshot(text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.lock_agent_authority_snapshot(text, timestamptz)
  TO dead_reckoning_runtime;

-- ─────────────────────────────────────────────────────────────────────────────
-- Denial event
--
-- Appends one `request_denied` event to the connection the snapshot function
-- locked earlier in this transaction. The category is one of a fixed list; the
-- requested World, its existence and the request body are never recorded.
-- ─────────────────────────────────────────────────────────────────────────────

CREATE FUNCTION app.record_agent_request_denial(
  p_connection_id uuid,
  p_category      text,
  p_at            timestamptz
)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  v_organization uuid;
  v_environment  uuid;
  v_version      integer;
BEGIN
  IF p_connection_id IS NULL
    OR p_at IS NULL
    OR p_category IS NULL
    OR p_category NOT IN (
      'scope_denied',
      'owner_authority_denied',
      'permission_denied',
      'operation_unavailable',
      'operation_unknown'
    )
    OR pg_catalog.current_setting('app.authorized_agent_connection', true)
         IS DISTINCT FROM p_connection_id::text
  THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'agent denial not recorded';
  END IF;

  SELECT ac.organization_id, ac.environment_id, ac.lifecycle_version
    INTO v_organization, v_environment, v_version
    FROM app.agent_connection AS ac
   WHERE ac.id = p_connection_id
     AND ac.state = 'active'
     FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'agent denial not recorded';
  END IF;

  INSERT INTO app.agent_security_event (
    connection_id, organization_id, environment_id, sequence, event_time,
    event_kind, actor_kind, actor_id, outcome_category, lifecycle_version,
    idempotency_key
  )
  SELECT
    p_connection_id, v_organization, v_environment,
    COALESCE(MAX(ev.sequence), 0) + 1, p_at,
    'request_denied', 'agent_client', p_connection_id, p_category, v_version,
    'denied:' || gen_random_uuid()::text
  FROM app.agent_security_event AS ev
  WHERE ev.connection_id = p_connection_id;
END;
$$;

REVOKE ALL ON FUNCTION app.record_agent_request_denial(uuid, text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.record_agent_request_denial(uuid, text, timestamptz)
  TO dead_reckoning_runtime;

-- ─────────────────────────────────────────────────────────────────────────────
-- Success bookkeeping
--
-- Takes no connection argument: it works on the validated agent_client
-- context of this transaction, so it can only touch the caller's own
-- connection. last_successful_use_at never moves backwards.
-- ─────────────────────────────────────────────────────────────────────────────

CREATE FUNCTION app.record_agent_request_success(p_at timestamptz)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  v_connection uuid := app.context_uuid('app.principal_id');
BEGIN
  IF p_at IS NULL OR app.current_principal_type() IS DISTINCT FROM 'agent_client' THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'agent success not recorded';
  END IF;

  PERFORM app.validate_runtime_context();

  UPDATE app.agent_connection AS ac
     SET last_successful_use_at = GREATEST(COALESCE(ac.last_successful_use_at, p_at), p_at)
   WHERE ac.id = v_connection
     AND ac.organization_id = app.context_uuid('app.organization_id')
     AND ac.state = 'active';
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'agent success not recorded';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION app.record_agent_request_success(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.record_agent_request_success(timestamptz)
  TO dead_reckoning_runtime;

-- Down Migration
--
-- DROP FUNCTION app.record_agent_request_success(timestamptz);
-- DROP FUNCTION app.record_agent_request_denial(uuid, text, timestamptz);
-- DROP FUNCTION app.lock_agent_authority_snapshot(text, timestamptz);
