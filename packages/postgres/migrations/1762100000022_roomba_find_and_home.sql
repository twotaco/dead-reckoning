-- Up Migration

-- Find and Send home for the Roomba 960. Find plays its sound (only off the
-- dock). Send home is how to stop it: it needs nobody's approval, replaces
-- anything not yet started, cuts a running action short, and doesn't count
-- toward the quiet time between a Mate's actions.
UPDATE catalog.device_model SET capability_definitions = capability_definitions || $$[
  {"name":"local.action.find","kind":"physical_action","summary":"Play a sound so it can be found (only off the dock)."},
  {"name":"local.action.dock","kind":"physical_action","summary":"Stop and go back to the dock."}
]$$::jsonb WHERE slug = 'irobot-roomba-960';

-- Devices already carrying a Roomba 960 get the new actions, untested.
INSERT INTO app.provider_capability (organization_id, environment_id, provider_id, name, kind, status)
SELECT d.organization_id, d.environment_id, d.provider_id, action.name, 'physical_action', 'unverified'
FROM app.installed_device AS d
JOIN app.provider AS p ON p.id = d.provider_id AND p.removed_at IS NULL
JOIN catalog.device_model AS roomba ON roomba.slug = 'irobot-roomba-960'
CROSS JOIN (VALUES ('local.action.find'), ('local.action.dock')) AS action (name)
WHERE d.device_model_id = roomba.id
   OR EXISTS (SELECT 1 FROM app.installed_device_part AS part
              WHERE part.provider_id = d.provider_id AND part.device_model_id = roomba.id)
ON CONFLICT (organization_id, environment_id, provider_id, name) DO NOTHING;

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
    WHEN 'local.action.find' THEN jsonb_build_object('action', 'find')
    WHEN 'local.action.dock' THEN jsonb_build_object('action', 'dock')
    ELSE NULL
  END
$$;

-- One action in flight per device, besides one trip home.
DROP INDEX app.action_record_one_open_per_device_idx;
CREATE UNIQUE INDEX action_record_one_open_per_device_idx ON app.action_record (provider_id)
  WHERE finished_at IS NULL AND approval_status IN ('pending', 'approved') AND coalesce(command->>'action', '') <> 'dock';
CREATE UNIQUE INDEX action_record_one_open_dock_idx ON app.action_record (provider_id)
  WHERE finished_at IS NULL AND approval_status IN ('pending', 'approved') AND command->>'action' = 'dock';

CREATE OR REPLACE FUNCTION app.try_device_action(target_environment_id uuid, target_provider_id uuid,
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
  homeward boolean;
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
  homeward := bounded->>'action' = 'dock';
  IF NOT EXISTS (SELECT 1 FROM app.controller AS board
                 WHERE board.provider_id = device.id AND board.revoked_at IS NULL AND board.held_at IS NULL) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'connect the device''s board first';
  END IF;

  -- An earlier try that the board never picked up gives way to this one.
  UPDATE app.action_record SET approval_status = 'expired', finished_at = now(), updated_at = now(),
         blocked_reason = 'replaced by a newer try', version = version + 1
  WHERE provider_id = device.id AND finished_at IS NULL AND command_status = 'not_claimed';
  -- Going home may cut a running action short; anything else waits for it.
  IF EXISTS (SELECT 1 FROM app.action_record WHERE provider_id = device.id AND finished_at IS NULL
             AND (NOT homeward OR command->>'action' = 'dock')) THEN
    RAISE EXCEPTION USING ERRCODE = '55006', MESSAGE = CASE WHEN homeward THEN 'it is already on its way home'
                                                         ELSE 'the device is still doing the last action' END;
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

CREATE OR REPLACE FUNCTION app.propose_device_action(target_environment_id uuid, proposing_mate_id uuid, capability_name text,
                                          requested jsonb, reason text, message_id uuid, asked_in uuid)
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
  asker uuid;
  world app.environment%ROWTYPE;
  live boolean;
  quiet_minutes integer;
  homeward boolean;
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
  homeward := bounded->>'action' = 'dock';
  UPDATE app.action_record SET approval_status = 'expired', finished_at = now(), updated_at = now(),
         blocked_reason = 'nobody answered in time', version = version + 1
  WHERE provider_id = body.id AND finished_at IS NULL AND approval_status = 'pending' AND expires_at <= now();
  IF homeward THEN
    -- Going home replaces anything not yet started, and may cut a running action short.
    UPDATE app.action_record SET approval_status = 'expired', finished_at = now(), updated_at = now(),
           blocked_reason = 'it was sent home instead', version = version + 1
    WHERE provider_id = body.id AND finished_at IS NULL AND command_status = 'not_claimed'
      AND coalesce(command->>'action', '') <> 'dock';
  END IF;
  IF EXISTS (SELECT 1 FROM app.action_record WHERE provider_id = body.id AND finished_at IS NULL
             AND (NOT homeward OR command->>'action' = 'dock')) THEN
    RAISE EXCEPTION USING ERRCODE = '55006', MESSAGE = CASE WHEN homeward THEN 'it is already on its way home'
                                                         ELSE 'the device already has an action waiting or running' END;
  END IF;

  SELECT * INTO world FROM app.environment WHERE organization_id = body.organization_id AND id = body.environment_id;
  live := world.director->>'mode' = 'live' AND app.director_in_hours(world.director, world.time_zone);
  quiet_minutes := CASE WHEN (world.director->>'heartbeatMinutes') ~ '^[0-9]+$'
                         AND (world.director->>'heartbeatMinutes')::integer > 0
                        THEN (world.director->>'heartbeatMinutes')::integer ELSE 30 END;

  -- Who asked, if the message is a recent one from a member who can approve,
  -- and it hasn't already authorized something.
  IF asked_in IS NOT NULL THEN
    SELECT m.sender_user_id INTO asker
    FROM app.channel_message AS m
    JOIN app.membership AS ms ON ms.organization_id = m.organization_id AND ms.user_id = m.sender_user_id
    WHERE m.id = asked_in AND m.organization_id = body.organization_id AND m.environment_id = body.environment_id
      AND m.sender_kind = 'member' AND m.created_at >= now() - interval '15 minutes'
      AND ms.status = 'active' AND ms.role IN ('administrator', 'operator')
      AND NOT EXISTS (SELECT 1 FROM app.action_record AS used WHERE used.asked_in_message_id = asked_in);
  ELSIF NOT homeward AND EXISTS (SELECT 1 FROM app.action_record
                WHERE provider_id = body.id AND approval_status = 'approved'
                  AND coalesce(command->>'action', '') <> 'dock'
                  AND created_at > now() - make_interval(mins => quiet_minutes)) THEN
    RAISE EXCEPTION USING ERRCODE = '55006', MESSAGE = 'its body acted recently; a person can still ask';
  END IF;
  -- Live, a tested action needs nobody; going home never does.
  live := asker IS NULL AND (homeward OR (live AND capability.status = 'available'));

  INSERT INTO app.action_record (organization_id, environment_id, provider_id, capability_id, mate_id, requested_by,
                                 purpose, parameters, stopping_condition, intended_result,
                                 approval_status, approval, command, expires_at, channel_message_id, asked_in_message_id)
  VALUES (body.organization_id, body.environment_id, body.id, capability.id, proposing_mate_id, 'mate',
          left(coalesce(nullif(btrim(reason), ''), 'Proposed in the Channel'), 500), coalesce(requested, '{}'::jsonb),
          bounded, jsonb_build_object('capability', capability_name),
          CASE WHEN asker IS NOT NULL OR live THEN 'approved' ELSE 'pending' END,
          CASE WHEN asker IS NOT NULL
                 THEN jsonb_build_object('by', asker, 'at', now(), 'how', 'asked in the Channel', 'message', asked_in)
               WHEN homeward THEN jsonb_build_object('at', now(), 'how', 'going home needs nobody')
               WHEN live THEN jsonb_build_object('at', now(), 'how', 'the World is live') END,
          bounded, now() + CASE WHEN asker IS NOT NULL OR live THEN interval '10 minutes' ELSE interval '30 minutes' END, message_id,
          CASE WHEN asker IS NULL THEN NULL ELSE asked_in END)
  RETURNING id INTO action_id;
  RETURN action_id;
END;
$$;
REVOKE ALL ON FUNCTION app.propose_device_action(uuid, uuid, text, jsonb, text, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.propose_device_action(uuid, uuid, text, jsonb, text, uuid, uuid) TO dead_reckoning_runtime;

-- Down Migration

CREATE OR REPLACE FUNCTION app.propose_device_action(target_environment_id uuid, proposing_mate_id uuid, capability_name text,
                                          requested jsonb, reason text, message_id uuid, asked_in uuid)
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
  asker uuid;
  world app.environment%ROWTYPE;
  live boolean;
  quiet_minutes integer;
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
  UPDATE app.action_record SET approval_status = 'expired', finished_at = now(), updated_at = now(),
         blocked_reason = 'nobody answered in time', version = version + 1
  WHERE provider_id = body.id AND finished_at IS NULL AND approval_status = 'pending' AND expires_at <= now();
  IF EXISTS (SELECT 1 FROM app.action_record WHERE provider_id = body.id AND finished_at IS NULL) THEN
    RAISE EXCEPTION USING ERRCODE = '55006', MESSAGE = 'the device already has an action waiting or running';
  END IF;

  SELECT * INTO world FROM app.environment WHERE organization_id = body.organization_id AND id = body.environment_id;
  live := world.director->>'mode' = 'live' AND app.director_in_hours(world.director, world.time_zone);
  quiet_minutes := CASE WHEN (world.director->>'heartbeatMinutes') ~ '^[0-9]+$'
                         AND (world.director->>'heartbeatMinutes')::integer > 0
                        THEN (world.director->>'heartbeatMinutes')::integer ELSE 30 END;

  -- Who asked, if the message is a recent one from a member who can approve,
  -- and it hasn't already authorized something.
  IF asked_in IS NOT NULL THEN
    SELECT m.sender_user_id INTO asker
    FROM app.channel_message AS m
    JOIN app.membership AS ms ON ms.organization_id = m.organization_id AND ms.user_id = m.sender_user_id
    WHERE m.id = asked_in AND m.organization_id = body.organization_id AND m.environment_id = body.environment_id
      AND m.sender_kind = 'member' AND m.created_at >= now() - interval '15 minutes'
      AND ms.status = 'active' AND ms.role IN ('administrator', 'operator')
      AND NOT EXISTS (SELECT 1 FROM app.action_record AS used WHERE used.asked_in_message_id = asked_in);
  ELSIF EXISTS (SELECT 1 FROM app.action_record
                WHERE provider_id = body.id AND approval_status = 'approved'
                  AND created_at > now() - make_interval(mins => quiet_minutes)) THEN
    RAISE EXCEPTION USING ERRCODE = '55006', MESSAGE = 'its body acted recently; a person can still ask';
  END IF;
  -- Live, a tested action needs nobody.
  live := asker IS NULL AND live AND capability.status = 'available';

  INSERT INTO app.action_record (organization_id, environment_id, provider_id, capability_id, mate_id, requested_by,
                                 purpose, parameters, stopping_condition, intended_result,
                                 approval_status, approval, command, expires_at, channel_message_id, asked_in_message_id)
  VALUES (body.organization_id, body.environment_id, body.id, capability.id, proposing_mate_id, 'mate',
          left(coalesce(nullif(btrim(reason), ''), 'Proposed in the Channel'), 500), coalesce(requested, '{}'::jsonb),
          bounded, jsonb_build_object('capability', capability_name),
          CASE WHEN asker IS NOT NULL OR live THEN 'approved' ELSE 'pending' END,
          CASE WHEN asker IS NOT NULL
                 THEN jsonb_build_object('by', asker, 'at', now(), 'how', 'asked in the Channel', 'message', asked_in)
               WHEN live THEN jsonb_build_object('at', now(), 'how', 'the World is live') END,
          bounded, now() + CASE WHEN asker IS NOT NULL OR live THEN interval '10 minutes' ELSE interval '30 minutes' END, message_id,
          CASE WHEN asker IS NULL THEN NULL ELSE asked_in END)
  RETURNING id INTO action_id;
  RETURN action_id;
END;
$$;
REVOKE ALL ON FUNCTION app.propose_device_action(uuid, uuid, text, jsonb, text, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.propose_device_action(uuid, uuid, text, jsonb, text, uuid, uuid) TO dead_reckoning_runtime;

CREATE OR REPLACE FUNCTION app.try_device_action(target_environment_id uuid, target_provider_id uuid,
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

DROP INDEX app.action_record_one_open_dock_idx;
DROP INDEX app.action_record_one_open_per_device_idx;
CREATE UNIQUE INDEX action_record_one_open_per_device_idx ON app.action_record (provider_id)
  WHERE finished_at IS NULL AND approval_status IN ('pending', 'approved');

UPDATE app.provider_capability SET removed_at = now(), updated_at = now()
WHERE name IN ('local.action.find', 'local.action.dock') AND removed_at IS NULL;

UPDATE catalog.device_model SET capability_definitions = (
  SELECT coalesce(jsonb_agg(definition), '[]'::jsonb) FROM jsonb_array_elements(capability_definitions) AS definition
  WHERE definition->>'name' NOT IN ('local.action.find', 'local.action.dock'))
WHERE slug = 'irobot-roomba-960';
