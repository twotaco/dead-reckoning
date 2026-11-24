-- Up Migration

-- A Moving_Mate is told where its Body is (Mates Choose to Move, Requirement 1.2; 24 November 2026). The board's Safe
-- Return Home status lives in app.return_policy_state, which only members and the board itself may read, so the character
-- agent always found nothing and told the Mate its Body was somewhere unknown, and never that it was stuck. This gives the
-- character agent, and only for a Mate's own Body, the board's last reported return status: the same check
-- app.movement_proposal_inputs makes (the background agent, character_write, the Mate's own embodied, unremoved device).
CREATE FUNCTION app.mate_return_status(target_environment_id uuid, mate uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  body app.provider%ROWTYPE;
  reported jsonb;
BEGIN
  SELECT p.* INTO body
  FROM app.embodiment AS e
  JOIN app.provider AS p ON p.id = e.provider_id AND p.organization_id = e.organization_id
  WHERE e.mate_id = mate AND p.environment_id = target_environment_id AND p.removed_at IS NULL;
  IF NOT FOUND OR NOT (app.current_principal_type() = 'background_agent'
                       AND app.principal_has_environment_scope(body.organization_id, body.environment_id)
                       AND app.operation_is('character_write')) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'a Mate reads only its own body''s status';
  END IF;
  SELECT s.reported_status INTO reported FROM app.return_policy_state AS s
  WHERE s.provider_id = body.id AND s.organization_id = body.organization_id;
  RETURN reported;
END;
$$;

REVOKE ALL ON FUNCTION app.mate_return_status(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.mate_return_status(uuid, uuid) TO dead_reckoning_runtime;

-- Down Migration

DROP FUNCTION app.mate_return_status(uuid, uuid);
