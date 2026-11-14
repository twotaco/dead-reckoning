-- Up Migration

-- An action the board took but never reported (it restarted mid-action, say)
-- kept its device busy forever, so every later action was refused. Each time
-- the board checks for work, such an action is closed as inconclusive.
CREATE OR REPLACE FUNCTION app.claim_device_action()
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
  -- Taken but never reported, long past the longest action (a run, then home, is
  -- about six minutes): the board lost it, perhaps restarting mid-action. Close it
  -- as inconclusive so the device isn't busy forever.
  UPDATE app.action_record SET command_status = 'uncertain', outcome = 'inconclusive', finished_at = now(), updated_at = now(),
         device_response = jsonb_build_object('summary', 'The board took it but never said how it went, so nobody knows.'),
         version = version + 1
  WHERE provider_id = device_id AND finished_at IS NULL AND command_status = 'claimed' AND claimed_at <= now() - interval '15 minutes';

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

-- Down Migration

CREATE OR REPLACE FUNCTION app.claim_device_action()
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
