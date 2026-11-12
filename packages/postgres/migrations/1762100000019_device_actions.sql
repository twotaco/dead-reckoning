-- Up Migration

-- Device actions in the Channel era: a physical action is asked for (by the
-- owner with Try it now, by a Mate later), carries its bounds, is approved,
-- and is run at most once by the device's own board. One Action Record holds
-- all of it. Investigations are optional now: most actions don't belong to one.
ALTER TABLE app.action_record
  ALTER COLUMN investigation_id DROP NOT NULL,
  ALTER COLUMN mate_id DROP NOT NULL,
  ADD COLUMN requested_by text NOT NULL DEFAULT 'mate' CHECK (requested_by IN ('mate', 'owner')),
  ADD COLUMN command jsonb CHECK (command IS NULL OR jsonb_typeof(command) = 'object'),
  ADD COLUMN expires_at timestamptz,
  ADD COLUMN finished_at timestamptz;

COMMENT ON COLUMN app.action_record.command IS
  'The bounded command the board runs, e.g. {"action":"bounded-run","seconds":60}. Set when it is approved.';

-- One action in flight per device: asked or approved, not yet finished.
CREATE UNIQUE INDEX action_record_one_open_per_device_idx ON app.action_record (provider_id)
  WHERE finished_at IS NULL AND approval_status IN ('pending', 'approved');

-- Known bounded actions, by capability. The command's limits live here, not in the request.
CREATE OR REPLACE FUNCTION app.bounded_command(capability_name text, requested jsonb)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog
AS $$
  SELECT CASE capability_name
    WHEN 'local.action.bounded-start-stop' THEN jsonb_build_object(
      'action', 'bounded-run',
      -- A short run: at least 10 seconds, at most 2 minutes, then home.
      'seconds', least(120, greatest(10, coalesce((requested->>'seconds')::int, 45))))
    ELSE NULL
  END
$$;

-- The owner tries an action on a device: asking is the approval. Runs as the
-- signed-in owner; the database checks the role, the device, and the bounds.
CREATE FUNCTION app.try_device_action(target_environment_id uuid, target_provider_id uuid,
                                      capability_name text, requested jsonb DEFAULT '{}'::jsonb)
RETURNS uuid
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  device app.provider%ROWTYPE;
  capability app.provider_capability%ROWTYPE;
  bounded jsonb;
  action_id uuid;
BEGIN
  SELECT * INTO device FROM app.provider
  WHERE environment_id = target_environment_id AND id = target_provider_id AND removed_at IS NULL;
  IF NOT FOUND OR NOT (app.interactive_role_allows(device.organization_id, ARRAY['administrator'])
                       AND app.principal_has_environment_scope(device.organization_id, device.environment_id)
                       AND app.operation_is('action_approval')) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'only the owner tries a device''s actions';
  END IF;
  IF device.paused_at IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'this device is paused, so nothing acts through it';
  END IF;
  SELECT * INTO capability FROM app.provider_capability AS c
  WHERE c.provider_id = device.id AND c.name = capability_name AND c.kind = 'physical_action' AND c.removed_at IS NULL;
  bounded := app.bounded_command(capability_name, coalesce(requested, '{}'::jsonb));
  IF capability.id IS NULL OR bounded IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'this device has no action by that name that can be tried yet';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app.controller AS board
                 WHERE board.provider_id = device.id AND board.revoked_at IS NULL AND board.held_at IS NULL) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'connect the device''s board first';
  END IF;

  -- An earlier try that the board never picked up gives way to this one.
  UPDATE app.action_record SET approval_status = 'expired', finished_at = now(), updated_at = now(),
         blocked_reason = 'replaced by a newer try', version = version + 1
  WHERE provider_id = device.id AND finished_at IS NULL AND command_status = 'not_claimed';
  IF EXISTS (SELECT 1 FROM app.action_record WHERE provider_id = device.id AND finished_at IS NULL) THEN
    RAISE EXCEPTION USING ERRCODE = '55006', MESSAGE = 'the device is still doing the last action';
  END IF;

  INSERT INTO app.action_record (organization_id, environment_id, provider_id, capability_id, requested_by,
                                 purpose, parameters, stopping_condition, intended_result,
                                 approval_status, approval, command, expires_at)
  VALUES (device.organization_id, device.environment_id, device.id, capability.id, 'owner',
          'Try it from the device card', coalesce(requested, '{}'::jsonb), bounded, jsonb_build_object('capability', capability_name),
          'approved', jsonb_build_object('by', app.context_uuid('app.principal_id'), 'at', now(), 'how', 'try_it'),
          bounded, now() + interval '10 minutes')
  RETURNING id INTO action_id;
  RETURN action_id;
END;
$$;

-- The board takes the next approved action for its own device, once.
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
  -- Approved actions nobody picked up in time lapse.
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

-- The board says how it went. Only the claim it was given can finish it, and only once.
CREATE FUNCTION app.finish_device_action(target_action_id uuid, given_claim_id uuid, sent text,
                                         response jsonb, result text)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  device_id uuid := app.current_controller_provider();
  finished app.action_record%ROWTYPE;
BEGIN
  IF device_id IS NULL OR NOT app.operation_is('action_result') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'only a device''s board reports its actions';
  END IF;
  IF sent NOT IN ('sent', 'not_sent', 'uncertain') OR result NOT IN ('successful', 'failed', 'inconclusive')
     OR (response IS NOT NULL AND jsonb_typeof(response) <> 'object') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'that isn''t a result this action can have';
  END IF;
  UPDATE app.action_record AS a
  SET command_status = sent, device_response = response, outcome = result,
      finished_at = now(), updated_at = now(), version = version + 1
  WHERE a.id = target_action_id AND a.provider_id = device_id AND a.claim_id = given_claim_id
    AND a.command_status = 'claimed' AND a.finished_at IS NULL
  RETURNING * INTO finished;
  IF finished.id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'no such action is waiting for this board''s result';
  END IF;
  -- Trying it is how an action gets tested.
  IF finished.requested_by = 'owner' AND result <> 'inconclusive' THEN
    UPDATE app.provider_capability
    SET status = CASE WHEN result = 'successful' THEN 'available' ELSE 'unavailable' END,
        behavior_checked = 'Tried from the device card',
        observed_result = left(coalesce(response->>'summary', result), 500),
        updated_at = now()
    WHERE id = finished.capability_id;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION app.bounded_command(text, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.try_device_action(uuid, uuid, text, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.claim_device_action() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.finish_device_action(uuid, uuid, text, jsonb, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.bounded_command(text, jsonb) TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.try_device_action(uuid, uuid, text, jsonb) TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.claim_device_action() TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.finish_device_action(uuid, uuid, text, jsonb, text) TO dead_reckoning_runtime;

-- Down Migration

DROP FUNCTION app.finish_device_action(uuid, uuid, text, jsonb, text);
DROP FUNCTION app.claim_device_action();
DROP FUNCTION app.try_device_action(uuid, uuid, text, jsonb);
DROP FUNCTION app.bounded_command(text, jsonb);
DROP INDEX app.action_record_one_open_per_device_idx;
DELETE FROM app.action_record WHERE investigation_id IS NULL OR mate_id IS NULL;
ALTER TABLE app.action_record
  DROP COLUMN finished_at,
  DROP COLUMN expires_at,
  DROP COLUMN command,
  DROP COLUMN requested_by,
  ALTER COLUMN mate_id SET NOT NULL,
  ALTER COLUMN investigation_id SET NOT NULL;
