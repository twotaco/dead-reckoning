-- Up Migration

-- ─────────────────────────────────────────────────────────────────────────────
-- Setup-focused Animates MCP tools, task group 5: deciding a Review Request.
--
-- An Administrator approves or declines a proposal in the web app, under the
-- tenant_admin operation. Two things that operation could not do yet:
--   1. record the review_request_decided Security Event (the existing insert
--      policy allows only agent_connection_manage), and
--   2. lock the proposing connection's row (FOR UPDATE) so that revoking it and approving
--      its proposal cannot both win. Only a manager of connections could lock
--      that row, so a small function does it and returns the connection's state.
-- No existing policy or function is changed. Reading the connection's state to
-- list proposals needs nothing new: an Administrator already reads
-- app.agent_connection under any operation (agent_connection_select_interactive).
-- ─────────────────────────────────────────────────────────────────────────────

-- The one event kind an Administrator may record while deciding a proposal.
CREATE POLICY agent_security_event_insert_review_decision ON app.agent_security_event
  FOR INSERT TO dead_reckoning_runtime
  WITH CHECK (
    app.current_principal_type() = 'interactive_user'
    AND app.interactive_role_allows(organization_id, ARRAY['administrator'])
    AND app.principal_has_environment_scope(organization_id, environment_id)
    AND app.operation_is('tenant_admin')
    AND event_kind = 'review_request_decided'
    AND actor_kind = 'interactive_user'
    AND outcome_category IN ('approved', 'declined')
  );

-- Locks the connection behind a Review Request until the caller's transaction
-- ends, and returns its state as the runner reads it (an active connection past
-- its expiry is expired). Returns no row for a request the caller may not decide.
CREATE FUNCTION app.review_request_connection_lock(p_review_id uuid)
RETURNS TABLE (connection_id uuid, connection_name text, state text, lifecycle_version integer)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = app, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  r app.review_request%ROWTYPE;
BEGIN
  IF app.current_principal_type() IS DISTINCT FROM 'interactive_user'
     OR app.current_operation() IS DISTINCT FROM 'tenant_admin'
  THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'only an Administrator deciding a proposal can lock its connection';
  END IF;
  SELECT * INTO r FROM app.review_request AS q WHERE q.id = p_review_id;
  IF NOT FOUND
     OR NOT app.interactive_role_allows(r.organization_id, ARRAY['administrator'])
     OR NOT app.principal_has_environment_scope(r.organization_id, r.environment_id)
  THEN
    RETURN;
  END IF;
  -- FOR UPDATE, not FOR SHARE: two decisions on one connection must not both read the same
  -- MAX(sequence) for its Security Events. A revocation waits for this decision to finish too.
  RETURN QUERY
    SELECT c.id, c.name,
           CASE WHEN c.state = 'active' AND c.expires_at <= pg_catalog.now() THEN 'expired' ELSE c.state END,
           c.lifecycle_version
      FROM app.agent_connection AS c
     WHERE c.id = r.connection_id AND c.organization_id = r.organization_id
       FOR UPDATE;
END;
$$;

REVOKE ALL ON FUNCTION app.review_request_connection_lock(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.review_request_connection_lock(uuid) TO dead_reckoning_runtime;

-- Down Migration

DROP FUNCTION app.review_request_connection_lock(uuid);
DROP POLICY agent_security_event_insert_review_decision ON app.agent_security_event;
