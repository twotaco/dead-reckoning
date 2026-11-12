-- Up Migration

-- A Mate proposes one of its own body's actions in its turn; an owner or
-- operator approves or declines it in the Channel; the board runs it as with
-- Try it. The Action Record points at the Channel message that proposed it.
ALTER TABLE app.action_record ADD COLUMN channel_message_id uuid;
CREATE INDEX action_record_message_idx ON app.action_record (channel_message_id) WHERE channel_message_id IS NOT NULL;

-- The character agent records a Mate's proposal. Only the Mate's own body, only
-- an action with known bounds, never on a paused device, and one at a time.
CREATE FUNCTION app.propose_device_action(target_environment_id uuid, proposing_mate_id uuid, capability_name text,
                                          requested jsonb, reason text, message_id uuid)
RETURNS uuid
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  body app.provider%ROWTYPE;
  capability app.provider_capability%ROWTYPE;
  bounded jsonb;
  action_id uuid;
BEGIN
  SELECT p.* INTO body
  FROM app.embodiment AS e
  JOIN app.provider AS p ON p.id = e.provider_id AND p.organization_id = e.organization_id
  WHERE e.mate_id = proposing_mate_id AND p.environment_id = target_environment_id AND p.removed_at IS NULL;
  IF NOT FOUND OR NOT (app.current_principal_type() = 'background_agent'
                       AND app.principal_has_environment_scope(body.organization_id, body.environment_id)
                       AND app.operation_is('character_write')) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'a Mate proposes actions only for its own body';
  END IF;
  IF body.paused_at IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'this device is paused, so nothing acts through it';
  END IF;
  SELECT * INTO capability FROM app.provider_capability AS c
  WHERE c.provider_id = body.id AND c.name = capability_name AND c.kind = 'physical_action' AND c.removed_at IS NULL;
  bounded := app.bounded_command(capability_name, coalesce(requested, '{}'::jsonb));
  IF capability.id IS NULL OR bounded IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'its body has no action by that name that can run yet';
  END IF;
  -- A proposal nobody answered lapses; anything else still open means busy.
  UPDATE app.action_record SET approval_status = 'expired', finished_at = now(), updated_at = now(),
         blocked_reason = 'nobody answered in time', version = version + 1
  WHERE provider_id = body.id AND finished_at IS NULL AND approval_status = 'pending' AND expires_at <= now();
  IF EXISTS (SELECT 1 FROM app.action_record WHERE provider_id = body.id AND finished_at IS NULL) THEN
    RAISE EXCEPTION USING ERRCODE = '55006', MESSAGE = 'the device already has an action waiting or running';
  END IF;

  INSERT INTO app.action_record (organization_id, environment_id, provider_id, capability_id, mate_id, requested_by,
                                 purpose, parameters, stopping_condition, intended_result,
                                 approval_status, command, expires_at, channel_message_id)
  VALUES (body.organization_id, body.environment_id, body.id, capability.id, proposing_mate_id, 'mate',
          left(coalesce(nullif(btrim(reason), ''), 'Proposed in the Channel'), 500), coalesce(requested, '{}'::jsonb),
          bounded, jsonb_build_object('capability', capability_name),
          'pending', bounded, now() + interval '30 minutes', message_id)
  RETURNING id INTO action_id;
  RETURN action_id;
END;
$$;

-- An owner or operator approves or declines a Mate's proposal. Approved, the
-- board has ten minutes to pick it up.
CREATE FUNCTION app.decide_device_action(target_environment_id uuid, target_action_id uuid, approve boolean)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  proposal app.action_record%ROWTYPE;
  device app.provider%ROWTYPE;
BEGIN
  SELECT * INTO proposal FROM app.action_record
  WHERE id = target_action_id AND environment_id = target_environment_id
  FOR UPDATE;
  IF NOT FOUND OR NOT (app.interactive_role_allows(proposal.organization_id, ARRAY['administrator', 'operator'])
                       AND app.principal_has_environment_scope(proposal.organization_id, proposal.environment_id)
                       AND app.operation_is('action_approval')) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'only the world''s owner or operators approve actions';
  END IF;
  IF proposal.approval_status <> 'pending' OR proposal.finished_at IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'that proposal was already answered';
  END IF;
  IF proposal.expires_at <= now() THEN
    UPDATE app.action_record SET approval_status = 'expired', finished_at = now(), updated_at = now(),
           blocked_reason = 'nobody answered in time', version = version + 1
    WHERE id = proposal.id;
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'that proposal lapsed before it was answered';
  END IF;
  SELECT * INTO device FROM app.provider WHERE id = proposal.provider_id;
  IF approve AND device.paused_at IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'this device is paused, so nothing acts through it';
  END IF;

  UPDATE app.action_record
  SET approval_status = CASE WHEN approve THEN 'approved' ELSE 'rejected' END,
      approval = jsonb_build_object('by', app.context_uuid('app.principal_id'), 'at', now(), 'how', 'channel'),
      expires_at = CASE WHEN approve THEN now() + interval '10 minutes' ELSE expires_at END,
      finished_at = CASE WHEN approve THEN NULL ELSE now() END,
      blocked_reason = CASE WHEN approve THEN NULL ELSE 'declined in the Channel' END,
      updated_at = now(), version = version + 1
  WHERE id = proposal.id;
END;
$$;

-- The board also learns who asked, so the device's reports can say so.
DROP FUNCTION app.claim_device_action();
CREATE FUNCTION app.claim_device_action()
RETURNS TABLE (action_id uuid, claim_id uuid, command jsonb, requested_by text, mate_name text)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  device_id uuid := app.current_controller_provider();
  claimed app.action_record%ROWTYPE;
BEGIN
  IF device_id IS NULL OR NOT app.operation_is('action_claim') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'only a device''s board claims its actions';
  END IF;
  UPDATE app.action_record SET approval_status = 'expired', finished_at = now(), updated_at = now(),
         blocked_reason = CASE WHEN approval_status = 'pending' THEN 'nobody answered in time'
                               ELSE 'the board didn''t pick it up in time' END,
         version = version + 1
  WHERE provider_id = device_id AND finished_at IS NULL AND command_status = 'not_claimed' AND expires_at <= now();

  UPDATE app.action_record AS a
  SET claim_id = gen_random_uuid(), claimed_at = now(), command_status = 'claimed', updated_at = now(), version = version + 1
  WHERE a.id = (
    SELECT candidate.id FROM app.action_record AS candidate
    WHERE candidate.provider_id = device_id AND candidate.finished_at IS NULL
      AND candidate.approval_status = 'approved' AND candidate.command_status = 'not_claimed'
      AND candidate.command IS NOT NULL
    ORDER BY candidate.created_at
    LIMIT 1
    FOR UPDATE SKIP LOCKED
  )
  RETURNING * INTO claimed;
  IF claimed.id IS NULL THEN RETURN; END IF;
  RETURN QUERY
  SELECT claimed.id, claimed.claim_id, claimed.command, claimed.requested_by,
         (SELECT m.display_name FROM app.mate AS m WHERE m.id = claimed.mate_id);
END;
$$;

REVOKE ALL ON FUNCTION app.propose_device_action(uuid, uuid, text, jsonb, text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.decide_device_action(uuid, uuid, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.claim_device_action() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.propose_device_action(uuid, uuid, text, jsonb, text, uuid) TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.decide_device_action(uuid, uuid, boolean) TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.claim_device_action() TO dead_reckoning_runtime;

-- Down Migration

DROP FUNCTION app.claim_device_action();
CREATE FUNCTION app.claim_device_action()
RETURNS TABLE (action_id uuid, claim_id uuid, command jsonb)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  device_id uuid := app.current_controller_provider();
  claimed app.action_record%ROWTYPE;
BEGIN
  IF device_id IS NULL OR NOT app.operation_is('action_claim') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'only a device''s board claims its actions';
  END IF;
  UPDATE app.action_record SET approval_status = 'expired', finished_at = now(), updated_at = now(),
         blocked_reason = 'the board didn''t pick it up in time', version = version + 1
  WHERE provider_id = device_id AND finished_at IS NULL AND command_status = 'not_claimed' AND expires_at <= now();
  UPDATE app.action_record AS a
  SET claim_id = gen_random_uuid(), claimed_at = now(), command_status = 'claimed', updated_at = now(), version = version + 1
  WHERE a.id = (
    SELECT candidate.id FROM app.action_record AS candidate
    WHERE candidate.provider_id = device_id AND candidate.finished_at IS NULL
      AND candidate.approval_status = 'approved' AND candidate.command_status = 'not_claimed'
      AND candidate.command IS NOT NULL
    ORDER BY candidate.created_at
    LIMIT 1
    FOR UPDATE SKIP LOCKED
  )
  RETURNING * INTO claimed;
  IF claimed.id IS NULL THEN RETURN; END IF;
  RETURN QUERY SELECT claimed.id, claimed.claim_id, claimed.command;
END;
$$;
REVOKE ALL ON FUNCTION app.claim_device_action() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.claim_device_action() TO dead_reckoning_runtime;

DROP FUNCTION app.decide_device_action(uuid, uuid, boolean);
DROP FUNCTION app.propose_device_action(uuid, uuid, text, jsonb, text, uuid);
DROP INDEX app.action_record_message_idx;
ALTER TABLE app.action_record DROP COLUMN channel_message_id;
