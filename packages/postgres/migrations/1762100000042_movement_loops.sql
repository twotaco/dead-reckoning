-- Up Migration

-- Mates Choose to Move: a Movement_Loop links one Moving_Mate's bounded movement
-- sequences into a search (look, move, look again) and the database holds its
-- rules: at most one open loop per Body, a Move_Budget, and approval by one
-- Loop_Request, a Live World, or each sequence. Steps are still validated by
-- Bounded Movement (migration 35); nothing here decides what a valid sequence is.

-- The World's Move_Budget lives with its other settings in environment.director
-- ("moveBudget", whole sequences, 1 to 20; absent means 10).
CREATE FUNCTION app.move_budget(director jsonb)
RETURNS integer
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog
AS $$
  SELECT CASE WHEN director->>'moveBudget' ~ '^[0-9]{1,2}$' AND (director->>'moveBudget')::integer BETWEEN 1 AND 20
              THEN (director->>'moveBudget')::integer ELSE 10 END
$$;

ALTER TABLE app.environment
  ADD CONSTRAINT environment_move_budget_range CHECK (
    director->'moveBudget' IS NULL
    OR (jsonb_typeof(director->'moveBudget') = 'number'
        AND director->>'moveBudget' ~ '^[0-9]{1,2}$'
        AND CASE WHEN director->>'moveBudget' ~ '^[0-9]{1,2}$'
                 THEN (director->>'moveBudget')::integer BETWEEN 1 AND 20 ELSE false END)
  );

CREATE TABLE app.movement_loop (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  provider_id uuid NOT NULL,
  mate_id uuid NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  end_reason text,
  -- The World's Move_Budget when the loop started, and the sequences proposed so far.
  budget integer NOT NULL CHECK (budget BETWEEN 1 AND 20),
  used integer NOT NULL DEFAULT 1 CHECK (used >= 0 AND used <= budget),
  -- The member's message that asked for the loop, when one did.
  loop_request_message_id uuid,
  -- The Investigation that was open in the World when the loop started, if any; its Case_History gets each sequence.
  investigation_id uuid REFERENCES app.investigation (id) ON DELETE SET NULL,
  approval text NOT NULL CHECK (approval IN ('loop_request', 'live_world', 'per_sequence')),
  CHECK ((ended_at IS NULL) = (end_reason IS NULL)),
  CHECK (end_reason IS NULL OR end_reason IN
    ('ended_by_mate', 'budget', 'stopped', 'look_failed', 'not_completed', 'idle_timeout', 'stale', 'returned')),
  CHECK (approval <> 'loop_request' OR loop_request_message_id IS NOT NULL),
  FOREIGN KEY (organization_id, environment_id) REFERENCES app.environment (organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, mate_id) REFERENCES app.mate (organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, environment_id, provider_id)
    REFERENCES app.provider (organization_id, environment_id, id) ON DELETE CASCADE
);

-- One open loop per Body.
CREATE UNIQUE INDEX movement_loop_one_open_per_body_idx ON app.movement_loop (provider_id) WHERE ended_at IS NULL;
CREATE INDEX movement_loop_world_idx ON app.movement_loop (organization_id, environment_id, started_at DESC);

GRANT SELECT ON app.movement_loop TO dead_reckoning_runtime;
ALTER TABLE app.movement_loop ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.movement_loop FORCE ROW LEVEL SECURITY;
-- Rows are written only by the definer functions below.
CREATE POLICY movement_loop_select ON app.movement_loop
  FOR SELECT TO dead_reckoning_runtime
  USING (app.principal_has_environment_scope(organization_id, environment_id));

COMMENT ON TABLE app.movement_loop IS
  'One Moving_Mate''s series of bounded movement sequences, from its first until it ends; at most one open per Body.';

ALTER TABLE app.action_record
  ADD COLUMN movement_loop_id uuid REFERENCES app.movement_loop (id) ON DELETE SET NULL,
  ADD COLUMN continues_action_id uuid REFERENCES app.action_record (id),
  ADD COLUMN move_grounds jsonb CHECK (move_grounds IS NULL OR jsonb_typeof(move_grounds) = 'array'),
  ADD COLUMN move_intended_result text,
  ADD COLUMN look_again_observation_id uuid REFERENCES app.observation (id);

COMMENT ON COLUMN app.action_record.move_grounds IS
  'For a movement sequence: the ids and short labels of what the Mate cited as its reason.';
COMMENT ON COLUMN app.action_record.move_intended_result IS
  'For a movement sequence: what the Mate hoped to see afterward, in its words.';

CREATE INDEX action_record_movement_loop_idx ON app.action_record (movement_loop_id) WHERE movement_loop_id IS NOT NULL;

-- Adds one entry to an open Investigation's Case_History: a decision, and the evidence it rests on.
-- The Investigation and its checkpoint move to the next version together, as every checkpoint write
-- does, so a step that read the old version is refused and starts again from this one.
CREATE FUNCTION app.append_case_history(target_investigation_id uuid, entry jsonb, evidence_id uuid)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  stamp text := to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
BEGIN
  IF app.current_principal_type() IS DISTINCT FROM 'background_agent' OR NOT app.operation_is('character_write') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'only the character agent adds to a Case_History';
  END IF;
  UPDATE app.investigation SET
    case_history = jsonb_set(jsonb_set(jsonb_set(case_history,
      '{decisions}', coalesce(case_history->'decisions', '[]'::jsonb) || jsonb_build_array(entry)),
      '{evidenceItemIds}', coalesce(case_history->'evidenceItemIds', '[]'::jsonb)
        || CASE WHEN evidence_id IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(evidence_id) END),
      '{updatedAt}', to_jsonb(stamp)),
    version = version + 1, updated_at = now()
  WHERE id = target_investigation_id AND ended_at IS NULL
    AND app.principal_has_environment_scope(organization_id, environment_id);
  IF FOUND THEN
    UPDATE app.processing_checkpoint SET
      version = version + 1,
      pending_work = CASE WHEN jsonb_typeof(pending_work) = 'object' AND pending_work ? 'expectedVersion'
                          THEN jsonb_set(pending_work, '{expectedVersion}', to_jsonb(version + 1)) ELSE pending_work END,
      updated_at = now()
    WHERE investigation_id = target_investigation_id;
  END IF;
END;
$$;

-- A Mate proposes an action for its own Body. The 14 argument form adds, for a
-- movement sequence, its grounds and intended result, and a way to end the loop
-- instead of moving. Every other proposal is exactly what it was.
CREATE FUNCTION app.propose_device_action(target_environment_id uuid, proposing_mate_id uuid, capability_name text,
                                          requested jsonb, reason text, message_id uuid, asked_in uuid,
                                          proposal_id uuid, bounds_id uuid, approved_json text, approved_sha text,
                                          grounds jsonb, intended text, end_loop boolean)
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
  stored_command jsonb;
  action_id uuid;
  asker uuid;
  world app.environment%ROWTYPE;
  live boolean;
  homeward boolean;
  ending boolean := coalesce(end_loop, false);
  moving boolean := approved_json IS NOT NULL;
  lp app.movement_loop%ROWTYPE;
  previous app.action_record%ROWTYPE;
  world_budget integer;
  loop_covers boolean := false;
  approved boolean;
  how jsonb;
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
  IF ending THEN
    IF capability_name <> 'local.action.bounded-movement-sequence' OR moving THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'only a movement loop can be ended';
    END IF;
    bounded := jsonb_build_object('action', 'end-movement-loop');
  ELSIF approved_json IS NULL THEN
    IF approved_sha IS NOT NULL OR bounds_id IS NOT NULL OR proposal_id IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'a stored movement command needs its bytes';
    END IF;
    bounded := app.bounded_command(capability_name, coalesce(requested, '{}'::jsonb));
  ELSE
    -- A movement proposal: the same approval rules below, with its exact bytes kept as proposed.
    bounded := app.check_bounded_movement_command(body, proposing_mate_id, capability_name, proposal_id, bounds_id,
                                                  approved_json, approved_sha);
  END IF;
  IF capability.id IS NULL OR bounded IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'its body has no action by that name that can run yet';
  END IF;
  IF grounds IS NOT NULL AND (jsonb_typeof(grounds) <> 'array' OR jsonb_array_length(grounds) > 8) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'the grounds of a move are a short list';
  END IF;
  homeward := bounded->>'action' = 'dock';
  UPDATE app.action_record SET approval_status = 'expired', finished_at = now(), updated_at = now(),
         blocked_reason = 'nobody answered in time', version = version + 1
  WHERE provider_id = body.id AND finished_at IS NULL AND approval_status = 'pending' AND expires_at <= now();
  IF homeward OR ending THEN
    -- Going home, or ending the loop, replaces anything not yet started, and may cut a running action short.
    UPDATE app.action_record SET approval_status = 'expired', finished_at = now(), updated_at = now(),
           blocked_reason = CASE WHEN ending THEN 'the loop was ended instead' ELSE 'it was sent home instead' END,
           version = version + 1
    WHERE provider_id = body.id AND finished_at IS NULL AND command_status = 'not_claimed'
      AND coalesce(command->>'action', '') NOT IN ('dock', 'end-movement-loop');
  END IF;
  IF EXISTS (SELECT 1 FROM app.action_record WHERE provider_id = body.id AND finished_at IS NULL
             AND (NOT (homeward OR ending) OR command->>'action' IN ('dock', 'end-movement-loop'))) THEN
    RAISE EXCEPTION USING ERRCODE = '55006', MESSAGE = CASE WHEN homeward THEN 'it is already on its way home'
                                                         ELSE 'the device already has an action waiting or running' END;
  END IF;

  SELECT * INTO world FROM app.environment WHERE organization_id = body.organization_id AND id = body.environment_id;
  live := world.director->>'mode' = 'live' AND app.director_in_hours(world.director, world.time_zone);

  -- The Body's open loop, if it can still be continued: its last sequence completed every step
  -- and the Body has not been waiting longer than the longest Idle_Timeout (120 seconds; Safe
  -- Return Home owns the real one and has already sent the Body home by then). Anything else ends it.
  SELECT * INTO lp FROM app.movement_loop WHERE provider_id = body.id AND ended_at IS NULL FOR UPDATE;
  IF FOUND THEN
    SELECT * INTO previous FROM app.action_record
    WHERE movement_loop_id = lp.id AND coalesce(command->>'action', '') <> 'end-movement-loop'
    ORDER BY created_at DESC LIMIT 1;
    IF ending THEN
      NULL;
    ELSIF NOT moving OR previous.id IS NULL
       -- The board reports a movement as inconclusive however it went; "complete" in its Sequence Execution Result
       -- is how the loop knows every step finished.
       OR previous.command_status IS DISTINCT FROM 'sent'
       OR previous.device_response->'sequenceExecutionResult'->>'terminalReason' IS DISTINCT FROM 'complete'
       OR previous.finished_at <= now() - interval '120 seconds' THEN
      UPDATE app.movement_loop SET ended_at = now(),
             end_reason = CASE WHEN NOT moving THEN 'ended_by_mate'
                               WHEN previous.command_status = 'sent'
                                    AND previous.device_response->'sequenceExecutionResult'->>'terminalReason' = 'complete' THEN 'idle_timeout'
                               ELSE 'not_completed' END
      WHERE id = lp.id;
      lp.id := NULL;
      previous.id := NULL;
    END IF;
  END IF;
  IF ending AND lp.id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'there is no open movement loop to end';
  END IF;

  IF moving THEN
    world_budget := app.move_budget(world.director);
    IF lp.id IS NOT NULL AND lp.used >= lp.budget THEN
      RAISE EXCEPTION USING ERRCODE = '42501',
        MESSAGE = format('its movement loop has reached its limit of %s moves', lp.budget);
    END IF;
  END IF;

  -- Who asked, if the message is a recent one from a member who can approve,
  -- and it hasn't already authorized something. A loop already covered by its own
  -- Loop_Request needs no new one.
  loop_covers := moving AND lp.id IS NOT NULL AND lp.approval = 'loop_request';
  IF asked_in IS NOT NULL AND NOT loop_covers THEN
    SELECT m.sender_user_id INTO asker
    FROM app.channel_message AS m
    JOIN app.membership AS ms ON ms.organization_id = m.organization_id AND ms.user_id = m.sender_user_id
    WHERE m.id = asked_in AND m.organization_id = body.organization_id AND m.environment_id = body.environment_id
      AND m.sender_kind = 'member' AND m.created_at >= now() - interval '15 minutes'
      AND ms.status = 'active' AND ms.role IN ('administrator', 'operator')
      AND NOT EXISTS (SELECT 1 FROM app.action_record AS used WHERE used.asked_in_message_id = asked_in);
  END IF;
  -- Live, a tested action needs nobody; going home and ending a loop never do.
  live := asker IS NULL AND NOT loop_covers AND (homeward OR ending OR (live AND capability.status = 'available'));
  approved := asker IS NOT NULL OR live OR loop_covers;
  how := CASE WHEN loop_covers THEN jsonb_build_object('at', now(), 'how', 'covered by the Loop_Request', 'message', lp.loop_request_message_id)
              WHEN asker IS NOT NULL THEN jsonb_build_object('by', asker, 'at', now(), 'how', 'asked in the Channel', 'message', asked_in)
              WHEN homeward THEN jsonb_build_object('at', now(), 'how', 'going home needs nobody')
              WHEN ending THEN jsonb_build_object('at', now(), 'how', 'ending a loop needs nobody')
              WHEN live THEN jsonb_build_object('at', now(), 'how', 'the World is live') END;

  IF moving THEN
    IF lp.id IS NULL THEN
      INSERT INTO app.movement_loop (organization_id, environment_id, provider_id, mate_id, budget, used,
                                     loop_request_message_id, investigation_id, approval)
      VALUES (body.organization_id, body.environment_id, body.id, proposing_mate_id, world_budget, 1,
              CASE WHEN asker IS NOT NULL THEN asked_in END,
              (SELECT i.id FROM app.investigation AS i
               WHERE i.organization_id = body.organization_id AND i.environment_id = body.environment_id AND i.ended_at IS NULL
               ORDER BY i.started_at DESC LIMIT 1),
              CASE WHEN asker IS NOT NULL THEN 'loop_request' WHEN live THEN 'live_world' ELSE 'per_sequence' END)
      RETURNING * INTO lp;
    ELSE
      UPDATE app.movement_loop SET used = used + 1 WHERE id = lp.id RETURNING * INTO lp;
    END IF;
    stored_command := bounded || jsonb_build_object('loop', jsonb_build_object(
      'id', lp.id, 'sequence', lp.used, 'budget', lp.budget, 'continuesActionId', previous.id));
  ELSIF ending THEN
    UPDATE app.movement_loop SET ended_at = now(), end_reason = 'ended_by_mate' WHERE id = lp.id;
    stored_command := bounded || jsonb_build_object('loop', jsonb_build_object('id', lp.id));
  ELSE
    stored_command := bounded;
  END IF;

  INSERT INTO app.action_record (id, organization_id, environment_id, provider_id, capability_id, mate_id, requested_by,
                                 purpose, parameters, stopping_condition, intended_result,
                                 approval_status, approval, command, expires_at, channel_message_id, asked_in_message_id,
                                 action_bounds_id, approved_command_json, approved_command_sha256,
                                 movement_loop_id, continues_action_id, move_grounds, move_intended_result)
  VALUES (coalesce(proposal_id, gen_random_uuid()), body.organization_id, body.environment_id, body.id, capability.id, proposing_mate_id, 'mate',
          left(coalesce(nullif(btrim(reason), ''), 'Proposed in the Channel'), 500), coalesce(requested, '{}'::jsonb),
          bounded, jsonb_build_object('capability', capability_name),
          CASE WHEN approved THEN 'approved' ELSE 'pending' END,
          how,
          stored_command, now() + CASE WHEN approved THEN interval '10 minutes' ELSE interval '30 minutes' END, message_id,
          CASE WHEN asker IS NULL THEN NULL ELSE asked_in END,
          bounds_id, approved_json, approved_sha,
          lp.id, CASE WHEN moving THEN previous.id END, grounds, left(nullif(btrim(intended), ''), 400))
  RETURNING id INTO action_id;
  IF moving AND lp.investigation_id IS NOT NULL THEN
    PERFORM app.append_case_history(lp.investigation_id, jsonb_build_object(
      'kind', 'movement_proposal', 'actionId', action_id, 'mateId', proposing_mate_id, 'sequence', lp.used,
      'purpose', left(coalesce(nullif(btrim(reason), ''), 'Proposed in the Channel'), 500),
      'grounds', coalesce(grounds, '[]'::jsonb), 'intendedResult', left(nullif(btrim(intended), ''), 400),
      'at', now()), NULL);
  END IF;
  RETURN action_id;
END;
$$;

-- The 11 argument form is the 14 argument one without loop details.
CREATE OR REPLACE FUNCTION app.propose_device_action(target_environment_id uuid, proposing_mate_id uuid, capability_name text,
                                          requested jsonb, reason text, message_id uuid, asked_in uuid,
                                          proposal_id uuid, bounds_id uuid, approved_json text, approved_sha text)
RETURNS uuid
LANGUAGE sql
VOLATILE
AS $$
  SELECT app.propose_device_action(target_environment_id, proposing_mate_id, capability_name, requested, reason,
                                   message_id, asked_in, proposal_id, bounds_id, approved_json, approved_sha,
                                   NULL::jsonb, NULL::text, false)
$$;

-- Ends a Body's open loop for a reason the Channel work knows: the Look_Again failed,
-- a sequence did not complete, the budget is used up, or the Mate or session ended it.
CREATE FUNCTION app.end_movement_loop(target_environment_id uuid, target_provider_id uuid, why text)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  body app.provider%ROWTYPE;
BEGIN
  SELECT * INTO body FROM app.provider WHERE id = target_provider_id AND environment_id = target_environment_id;
  IF NOT FOUND OR NOT (app.current_principal_type() = 'background_agent'
                       AND app.principal_has_environment_scope(body.organization_id, body.environment_id)
                       AND app.operation_is('character_write')) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'only the character agent ends a movement loop';
  END IF;
  IF why NOT IN ('ended_by_mate', 'budget', 'look_failed', 'not_completed', 'idle_timeout', 'stale') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'that is not a reason a movement loop ends';
  END IF;
  UPDATE app.movement_loop SET ended_at = now(), end_reason = why
  WHERE provider_id = body.id AND ended_at IS NULL;
END;
$$;

-- A member who may approve actions asks a Mate to stop moving: the loop ends and its
-- waiting continuation, if any, is declined. A sequence already running finishes under
-- Bounded Movement's own stop rules. The character agent acts for the member's message
-- (asked_in), which must be a recent one from a member who may approve, as for a proposal.
CREATE FUNCTION app.stop_movement_loop(target_environment_id uuid, target_provider_id uuid, asked_in uuid DEFAULT NULL)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  body app.provider%ROWTYPE;
  ended uuid;
  member_may boolean;
BEGIN
  SELECT * INTO body FROM app.provider WHERE id = target_provider_id AND environment_id = target_environment_id;
  IF FOUND AND app.current_principal_type() = 'background_agent' AND asked_in IS NOT NULL THEN
    member_may := EXISTS (
      SELECT 1 FROM app.channel_message AS m
      JOIN app.membership AS ms ON ms.organization_id = m.organization_id AND ms.user_id = m.sender_user_id
      WHERE m.id = asked_in AND m.organization_id = body.organization_id AND m.environment_id = body.environment_id
        AND m.sender_kind = 'member' AND m.created_at >= now() - interval '15 minutes'
        AND ms.status = 'active' AND ms.role IN ('administrator', 'operator'));
  END IF;
  IF NOT FOUND OR NOT (
       app.principal_has_environment_scope(body.organization_id, body.environment_id)
       AND ((app.interactive_role_allows(body.organization_id, ARRAY['administrator', 'operator'])
             AND app.operation_is('action_approval'))
            OR (app.current_principal_type() = 'background_agent' AND app.operation_is('character_write')
                AND coalesce(member_may, false)))) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'only a member who may approve actions stops a movement loop';
  END IF;
  UPDATE app.movement_loop SET ended_at = now(), end_reason = 'stopped'
  WHERE provider_id = body.id AND ended_at IS NULL
  RETURNING id INTO ended;
  IF ended IS NULL THEN RETURN false; END IF;
  UPDATE app.action_record SET approval_status = CASE WHEN approval_status = 'pending' THEN 'rejected' ELSE approval_status END,
         command_status = CASE WHEN approval_status = 'approved' THEN 'not_sent' ELSE command_status END,
         finished_at = now(), updated_at = now(), blocked_reason = 'the loop was stopped', version = version + 1
  WHERE movement_loop_id = ended AND finished_at IS NULL AND command_status = 'not_claimed';
  RETURN true;
END;
$$;

-- A board's movement status says its Body is returning or back: Safe Return Home ended the
-- session (Idle_Timeout, battery, restart, a failed look), so the Body's open loop is over.
-- Only the board, for its own Body. Returns whether a loop was open.
CREATE FUNCTION app.close_returned_movement_loop(return_state text)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  device_id uuid := app.current_controller_provider();
BEGIN
  IF device_id IS NULL OR NOT app.operation_is('controller_report') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'only a device''s board reports its movement';
  END IF;
  IF return_state IS NULL OR return_state NOT IN ('return_in_progress', 'returned', 'alerted') THEN
    RETURN false;
  END IF;
  UPDATE app.movement_loop SET ended_at = now(), end_reason = 'returned'
  WHERE provider_id = device_id AND ended_at IS NULL
    -- A sequence still waiting or running keeps the loop; it ends with that sequence's own result.
    AND NOT EXISTS (SELECT 1 FROM app.action_record AS a WHERE a.movement_loop_id = movement_loop.id AND a.finished_at IS NULL);
  RETURN FOUND;
END;
$$;

-- The Look_Again that followed a sequence, linked to its Action_Record once it arrives.
CREATE FUNCTION app.record_look_again(target_action_id uuid, target_observation_id uuid)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  linked app.action_record%ROWTYPE;
BEGIN
  SELECT * INTO linked FROM app.action_record WHERE id = target_action_id AND movement_loop_id IS NOT NULL;
  IF NOT FOUND OR NOT (app.current_principal_type() = 'background_agent'
                       AND app.principal_has_environment_scope(linked.organization_id, linked.environment_id)
                       AND app.operation_is('character_write')) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'only the character agent links a Look_Again to its sequence';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app.observation WHERE id = target_observation_id
                 AND organization_id = linked.organization_id AND environment_id = linked.environment_id
                 AND provider_id = linked.provider_id) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'no such Look_Again from this body';
  END IF;
  UPDATE app.action_record SET look_again_observation_id = target_observation_id, updated_at = now(), version = version + 1
  WHERE id = linked.id AND look_again_observation_id IS NULL;
  IF FOUND THEN
    -- The sequence's result and its Look_Again go into the Case_History of the Investigation the loop began in.
    PERFORM app.append_case_history(l.investigation_id, jsonb_build_object(
      'kind', 'movement_result', 'actionId', linked.id,
      'terminalReason', linked.device_response->'sequenceExecutionResult'->>'terminalReason',
      'summary', linked.device_response->>'summary', 'lookAgainObservationId', target_observation_id, 'at', now()),
      target_observation_id)
    FROM app.movement_loop AS l WHERE l.id = linked.movement_loop_id AND l.investigation_id IS NOT NULL;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION app.close_returned_movement_loop(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.close_returned_movement_loop(text) TO dead_reckoning_runtime;
REVOKE ALL ON FUNCTION app.append_case_history(uuid, jsonb, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.append_case_history(uuid, jsonb, uuid) TO dead_reckoning_runtime;
REVOKE ALL ON FUNCTION app.move_budget(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.propose_device_action(uuid, uuid, text, jsonb, text, uuid, uuid, uuid, uuid, text, text, jsonb, text, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.end_movement_loop(uuid, uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.stop_movement_loop(uuid, uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.record_look_again(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.move_budget(jsonb) TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.propose_device_action(uuid, uuid, text, jsonb, text, uuid, uuid, uuid, uuid, text, text, jsonb, text, boolean) TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.end_movement_loop(uuid, uuid, text) TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.stop_movement_loop(uuid, uuid, uuid) TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.record_look_again(uuid, uuid) TO dead_reckoning_runtime;

-- Down Migration

DROP FUNCTION app.record_look_again(uuid, uuid);
DROP FUNCTION app.append_case_history(uuid, jsonb, uuid);
DROP FUNCTION app.close_returned_movement_loop(text);
DROP FUNCTION app.stop_movement_loop(uuid, uuid, uuid);
DROP FUNCTION app.end_movement_loop(uuid, uuid, text);

CREATE OR REPLACE FUNCTION app.propose_device_action(target_environment_id uuid, proposing_mate_id uuid, capability_name text,
                                          requested jsonb, reason text, message_id uuid, asked_in uuid,
                                          proposal_id uuid, bounds_id uuid, approved_json text, approved_sha text)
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
  IF approved_json IS NULL THEN
    IF approved_sha IS NOT NULL OR bounds_id IS NOT NULL OR proposal_id IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'a stored movement command needs its bytes';
    END IF;
    bounded := app.bounded_command(capability_name, coalesce(requested, '{}'::jsonb));
  ELSE
    -- A movement proposal: the same approval rules below, with its exact bytes kept as proposed.
    bounded := app.check_bounded_movement_command(body, proposing_mate_id, capability_name, proposal_id, bounds_id,
                                                  approved_json, approved_sha);
  END IF;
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
  END IF;
  -- Live, a tested action needs nobody; going home never does.
  live := asker IS NULL AND (homeward OR (live AND capability.status = 'available'));

  INSERT INTO app.action_record (id, organization_id, environment_id, provider_id, capability_id, mate_id, requested_by,
                                 purpose, parameters, stopping_condition, intended_result,
                                 approval_status, approval, command, expires_at, channel_message_id, asked_in_message_id,
                                 action_bounds_id, approved_command_json, approved_command_sha256)
  VALUES (coalesce(proposal_id, gen_random_uuid()), body.organization_id, body.environment_id, body.id, capability.id, proposing_mate_id, 'mate',
          left(coalesce(nullif(btrim(reason), ''), 'Proposed in the Channel'), 500), coalesce(requested, '{}'::jsonb),
          bounded, jsonb_build_object('capability', capability_name),
          CASE WHEN asker IS NOT NULL OR live THEN 'approved' ELSE 'pending' END,
          CASE WHEN asker IS NOT NULL
                 THEN jsonb_build_object('by', asker, 'at', now(), 'how', 'asked in the Channel', 'message', asked_in)
               WHEN homeward THEN jsonb_build_object('at', now(), 'how', 'going home needs nobody')
               WHEN live THEN jsonb_build_object('at', now(), 'how', 'the World is live') END,
          bounded, now() + CASE WHEN asker IS NOT NULL OR live THEN interval '10 minutes' ELSE interval '30 minutes' END, message_id,
          CASE WHEN asker IS NULL THEN NULL ELSE asked_in END,
          bounds_id, approved_json, approved_sha)
  RETURNING id INTO action_id;
  RETURN action_id;
END;
$$;

DROP FUNCTION app.propose_device_action(uuid, uuid, text, jsonb, text, uuid, uuid, uuid, uuid, text, text, jsonb, text, boolean);
DROP INDEX app.action_record_movement_loop_idx;
ALTER TABLE app.action_record
  DROP COLUMN look_again_observation_id,
  DROP COLUMN move_intended_result,
  DROP COLUMN move_grounds,
  DROP COLUMN continues_action_id,
  DROP COLUMN movement_loop_id;
DROP TABLE app.movement_loop;
ALTER TABLE app.environment DROP CONSTRAINT environment_move_budget_range;
DROP FUNCTION app.move_budget(jsonb);
