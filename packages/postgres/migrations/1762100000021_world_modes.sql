-- Up Migration

-- A World is either being set up or live, with optional operating hours, both
-- kept in environment.director ("mode": "setup" | "live", "hours": {"from":
-- "HH:MM", "to": "HH:MM"} in the World's time zone; no hours means all day).
--  * Heartbeats run only inside the operating hours.
--  * Setting up: a Mate's own proposal waits for an owner or operator.
--  * Live, inside the hours: a Mate's proposal of a tested action runs on its own.
--  * Either way, a person who can approve and asks a Mate to act has already said
--    yes: the proposal answering that message runs; one message, one action.
--  * Unasked, a Mate proposes at most once per heartbeat interval (30 minutes
--    without a heartbeat), counted from its body's last approved action.
ALTER TABLE app.action_record ADD COLUMN asked_in_message_id uuid UNIQUE;

CREATE FUNCTION app.director_in_hours(director jsonb, time_zone text)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = pg_catalog, app
AS $$
  SELECT CASE
    WHEN coalesce(director->'hours'->>'from', '') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
      OR coalesce(director->'hours'->>'to', '') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
      OR director->'hours'->>'from' = director->'hours'->>'to' THEN true
    WHEN (director->'hours'->>'from')::time < (director->'hours'->>'to')::time THEN
      (now() AT TIME ZONE time_zone)::time >= (director->'hours'->>'from')::time
      AND (now() AT TIME ZONE time_zone)::time < (director->'hours'->>'to')::time
    ELSE
      (now() AT TIME ZONE time_zone)::time >= (director->'hours'->>'from')::time
      OR (now() AT TIME ZONE time_zone)::time < (director->'hours'->>'to')::time
  END
$$;
REVOKE ALL ON FUNCTION app.director_in_hours(jsonb, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.director_in_hours(jsonb, text) TO dead_reckoning_runtime;

CREATE OR REPLACE FUNCTION app.enqueue_due_heartbeats()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  queued integer := 0;
  world record;
BEGIN
  FOR world IN
    SELECT environment.organization_id, environment.id
    FROM app.environment AS environment
    WHERE environment.status = 'active'
      AND (environment.director->>'heartbeatMinutes') ~ '^[0-9]+$'
      AND (environment.director->>'heartbeatMinutes')::integer > 0
      AND app.director_in_hours(environment.director, environment.time_zone)
      AND (
        environment.director->>'lastHeartbeatAt' IS NULL
        OR (environment.director->>'lastHeartbeatAt')::timestamptz
          <= now() - make_interval(mins => (environment.director->>'heartbeatMinutes')::integer)
      )
    FOR UPDATE SKIP LOCKED
  LOOP
    INSERT INTO app.pending_work (organization_id, environment_id, kind, dedupe_key)
    VALUES (world.organization_id, world.id, 'heartbeat', 'heartbeat')
    ON CONFLICT (organization_id, environment_id, dedupe_key)
      WHERE dedupe_key IS NOT NULL AND status IN ('pending', 'running')
      DO NOTHING;
    UPDATE app.environment
    SET director = director || jsonb_build_object('lastHeartbeatAt', now())
    WHERE organization_id = world.organization_id AND id = world.id;
    queued := queued + 1;
  END LOOP;
  RETURN queued;
END;
$$;

DROP FUNCTION app.propose_device_action(uuid, uuid, text, jsonb, text, uuid);
CREATE FUNCTION app.propose_device_action(target_environment_id uuid, proposing_mate_id uuid, capability_name text,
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

-- Down Migration

DROP FUNCTION app.propose_device_action(uuid, uuid, text, jsonb, text, uuid, uuid);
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
REVOKE ALL ON FUNCTION app.propose_device_action(uuid, uuid, text, jsonb, text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.propose_device_action(uuid, uuid, text, jsonb, text, uuid) TO dead_reckoning_runtime;
CREATE OR REPLACE FUNCTION app.enqueue_due_heartbeats()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  queued integer := 0;
  world record;
BEGIN
  FOR world IN
    SELECT environment.organization_id, environment.id
    FROM app.environment AS environment
    WHERE environment.status = 'active'
      AND (environment.director->>'heartbeatMinutes') ~ '^[0-9]+$'
      AND (environment.director->>'heartbeatMinutes')::integer > 0
      AND (
        environment.director->>'lastHeartbeatAt' IS NULL
        OR (environment.director->>'lastHeartbeatAt')::timestamptz
          <= now() - make_interval(mins => (environment.director->>'heartbeatMinutes')::integer)
      )
    FOR UPDATE SKIP LOCKED
  LOOP
    INSERT INTO app.pending_work (organization_id, environment_id, kind, dedupe_key)
    VALUES (world.organization_id, world.id, 'heartbeat', 'heartbeat')
    ON CONFLICT (organization_id, environment_id, dedupe_key)
      WHERE dedupe_key IS NOT NULL AND status IN ('pending', 'running')
      DO NOTHING;
    UPDATE app.environment
    SET director = director || jsonb_build_object('lastHeartbeatAt', now())
    WHERE organization_id = world.organization_id AND id = world.id;
    queued := queued + 1;
  END LOOP;
  RETURN queued;
END;
$$;

DROP FUNCTION app.director_in_hours(jsonb, text);
ALTER TABLE app.action_record DROP COLUMN asked_in_message_id;
