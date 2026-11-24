-- Up Migration

-- A Mate roams freely (Mates Choose to Move, bounded movement and Safe Return Home, 2026-11-24). Outings were cut
-- short by rules that ended them for things that were not failures, and actions were marked broken by moments that
-- said nothing about them:
--   * A photo or any other action between moves no longer ends the Body's open loop; going home does.
--   * A sequence a guard stopped leaves its loop open: the Body stopped where it was and the Mate chooses the next move.
--   * A loop waits up to 300 seconds for its next move (was 120); the board's own Idle_Timeout decides first.
--   * A loop started in a live World needs no new approval for its next moves, as a Loop_Request's doesn't.
--   * The Move_Budget is 1 to 50 moves (was 1 to 20), 20 when the World doesn't say (was 10).
--   * Only a run the board sent tests an action: one it didn't send (low battery, out of date, already docked, busy)
--     no longer marks the action unavailable. A movement whose every step finished marks it available again.
--   * Actions marked unavailable by a run the board didn't send are untested again.

-- ── The Move_Budget ──
ALTER TABLE app.environment DROP CONSTRAINT environment_move_budget_range;
ALTER TABLE app.environment
  ADD CONSTRAINT environment_move_budget_range CHECK (
    director->'moveBudget' IS NULL
    OR (jsonb_typeof(director->'moveBudget') = 'number'
        AND director->>'moveBudget' ~ '^[0-9]{1,2}$'
        AND CASE WHEN director->>'moveBudget' ~ '^[0-9]{1,2}$'
                 THEN (director->>'moveBudget')::integer BETWEEN 1 AND 50 ELSE false END)
  );
ALTER TABLE app.movement_loop DROP CONSTRAINT movement_loop_budget_check;
ALTER TABLE app.movement_loop ADD CONSTRAINT movement_loop_budget_check CHECK (budget BETWEEN 1 AND 50);

CREATE OR REPLACE FUNCTION app.move_budget(director jsonb)
RETURNS integer
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog
AS $$
  SELECT CASE WHEN director->>'moveBudget' ~ '^[0-9]{1,2}$' AND (director->>'moveBudget')::integer BETWEEN 1 AND 50
              THEN (director->>'moveBudget')::integer ELSE 20 END
$$;


-- ── Loops that keep going ──
-- A copy of 1762100000080's, with the changed lines marked.
CREATE OR REPLACE FUNCTION app.propose_device_action(target_environment_id uuid, proposing_mate_id uuid, capability_name text,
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
  -- A board's voice and sense of motion: an action whose entry says it is not for a Mate is never a Mate's proposal.
  IF bounded->>'action' = 'speak' OR EXISTS (
       SELECT 1 FROM app.installed_device AS placed
       JOIN catalog.device_model AS model
         ON model.id = placed.device_model_id
         OR model.id IN (SELECT part.device_model_id FROM app.installed_device_part AS part WHERE part.provider_id = placed.provider_id)
       CROSS JOIN LATERAL jsonb_array_elements(model.capability_definitions) AS definition(value)
       WHERE placed.provider_id = body.id
         AND definition.value->>'name' = capability_name AND definition.value->'action'->'mate' = 'false'::jsonb) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'that action is not one a Mate asks for';
  END IF;
  IF NOT capability.owner_enabled THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'that action is switched off';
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
      AND coalesce(command->>'action', '') NOT IN ('dock', 'end-movement-loop', 'speak');
  END IF;
  IF EXISTS (SELECT 1 FROM app.action_record WHERE provider_id = body.id AND finished_at IS NULL
             AND coalesce(command->>'action', '') <> 'speak'
             AND (NOT (homeward OR ending) OR command->>'action' IN ('dock', 'end-movement-loop'))) THEN
    RAISE EXCEPTION USING ERRCODE = '55006', MESSAGE = CASE WHEN homeward THEN 'it is already on its way home'
                                                         ELSE 'the device already has an action waiting or running' END;
  END IF;

  SELECT * INTO world FROM app.environment WHERE organization_id = body.organization_id AND id = body.environment_id;
  live := world.director->>'mode' = 'live' AND app.director_in_hours(world.director, world.time_zone);

  -- The Body's open loop, if it can still be continued: its last sequence completed every step, or a guard
  -- stopped it (the Body stopped where it was and waits for the Mate's next move), and the Body has not been
  -- waiting longer than LOOP_WAIT (300 seconds, more than the longest Idle_Timeout: Safe Return Home owns the
  -- real one and has already sent the Body home by then). A photo or any other action between moves leaves the
  -- loop open (changed); going home ends it; a movement that can't continue it starts a new loop.
  SELECT * INTO lp FROM app.movement_loop WHERE provider_id = body.id AND ended_at IS NULL FOR UPDATE;
  IF FOUND THEN
    SELECT * INTO previous FROM app.action_record
    WHERE movement_loop_id = lp.id AND command->>'action' = 'bounded-movement-sequence'  -- changed: its movements only
    ORDER BY created_at DESC LIMIT 1;
    IF ending THEN
      NULL;
    ELSIF NOT moving AND NOT homeward THEN
      lp.id := NULL;  -- changed: a photo or another action fits inside the loop and leaves it as it is
      previous.id := NULL;
    ELSIF homeward OR previous.id IS NULL
       -- The board reports a movement as inconclusive however it went; its Sequence Execution Result says how it ended.
       OR coalesce(previous.device_response->'sequenceExecutionResult'->>'terminalReason', '') NOT IN ('complete', 'guard_stop')  -- changed
       OR previous.finished_at <= now() - interval '300 seconds' THEN  -- changed: 120
      UPDATE app.movement_loop SET ended_at = now(),
             end_reason = CASE WHEN homeward THEN 'ended_by_mate'
                               WHEN previous.device_response->'sequenceExecutionResult'->>'terminalReason' IN ('complete', 'guard_stop') THEN 'idle_timeout'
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
  -- Loop_Request, or started in a live World, needs no new approval for its next moves (changed).
  loop_covers := moving AND lp.id IS NOT NULL AND lp.approval IN ('loop_request', 'live_world');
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
  live := asker IS NULL AND NOT loop_covers AND (homeward OR ending OR (live AND (capability.status = 'available' OR app.action_risk(body.id, capability_name) IN ('none', 'low'))));  -- changed: a none or low Risk action runs on its own, tested or not
  approved := asker IS NOT NULL OR live OR loop_covers;
  how := CASE WHEN loop_covers AND lp.approval = 'live_world' THEN jsonb_build_object('at', now(), 'how', 'covered by its loop, started in a live World')
              WHEN loop_covers THEN jsonb_build_object('at', now(), 'how', 'covered by the Loop_Request', 'message', lp.loop_request_message_id)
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
          CASE WHEN moving OR ending THEN lp.id END, CASE WHEN moving THEN previous.id END, grounds, left(nullif(btrim(intended), ''), 400))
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

-- ── Only a sent run tests an action ──
-- A copy of 1762100000080's, with the changed lines marked.
CREATE OR REPLACE FUNCTION app.finish_device_action(target_action_id uuid, given_claim_id uuid, sent text,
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
  -- Trying it is how an action gets tested: only a run the board sent (changed). One the board didn't send (low battery,
  -- out of date, already docked, busy) says something about the moment, not about the action. A movement whose every step
  -- finished shows it works, though the board reports how it went as inconclusive (changed).
  IF sent = 'sent' AND (result <> 'inconclusive' OR response->'sequenceExecutionResult'->>'terminalReason' = 'complete')
     AND (finished.requested_by = 'owner' OR NOT app.owner_tests_only(finished.capability_id)) THEN
    UPDATE app.provider_capability
    SET status = CASE WHEN result = 'failed' THEN 'unavailable' ELSE 'available' END,
        behavior_checked = CASE WHEN finished.requested_by = 'owner' THEN 'Tried from the device card' ELSE 'Used by its Mate' END,  -- changed
        observed_result = left(coalesce(response->>'summary', result), 500),
        updated_at = now()
    WHERE id = finished.capability_id;
  END IF;
END;
$$;

-- A copy of 1762100000080's, with the changed line marked.
CREATE OR REPLACE FUNCTION app.settle_action_outcome(target_action_id uuid, given_outcome text, given_reason text,
                                          observation_ids uuid[])
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  settled app.action_record%ROWTYPE;
  cited uuid[] := coalesce(observation_ids, ARRAY[]::uuid[]);
BEGIN
  IF NOT (app.current_principal_type() = 'background_agent' AND app.operation_is('character_write')) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'only the character agent settles how an action went';
  END IF;
  IF given_outcome IS NULL OR given_outcome NOT IN ('successful', 'failed', 'inconclusive')
     OR given_reason IS NULL OR pg_catalog.length(pg_catalog.btrim(given_reason)) NOT BETWEEN 1 AND 500
     OR pg_catalog.array_position(cited, NULL) IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'that isn''t an outcome this action can have';
  END IF;
  SELECT * INTO settled FROM app.action_record WHERE id = target_action_id FOR UPDATE;
  IF NOT FOUND OR NOT app.principal_has_environment_scope(settled.organization_id, settled.environment_id) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'no such action in this World';
  END IF;
  IF settled.finished_at IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'that action has not finished yet';
  END IF;
  IF settled.outcome_reason IS NOT NULL THEN
    RETURN false;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.unnest(cited) AS given(id)
             WHERE NOT EXISTS (SELECT 1 FROM app.observation AS o WHERE o.id = given.id
                               AND o.organization_id = settled.organization_id AND o.environment_id = settled.environment_id
                               AND o.provider_id = settled.provider_id)) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'no such reading from this action''s device';
  END IF;
  UPDATE app.action_record
  SET outcome = given_outcome, outcome_reason = pg_catalog.btrim(given_reason),
      post_observation_ids = pg_catalog.to_jsonb(ARRAY(SELECT DISTINCT pg_catalog.unnest(cited)::text ORDER BY 1)),
      updated_at = now(), version = version + 1
  WHERE id = settled.id;
  -- Trying it is how an action gets tested, now by what showed it.
  IF given_outcome <> 'inconclusive' AND settled.outcome IS DISTINCT FROM given_outcome  -- any run is a test, whoever asked,
     AND settled.command_status = 'sent'  -- changed: one the board didn't send says nothing about the action
     AND (settled.requested_by = 'owner' OR NOT app.owner_tests_only(settled.capability_id)) THEN  -- changed: unless only the owner tests it
    UPDATE app.provider_capability
    SET status = CASE WHEN given_outcome = 'successful' THEN 'available' ELSE 'unavailable' END,
        behavior_checked = CASE WHEN settled.requested_by = 'owner' THEN 'Tried from the device card' ELSE 'Used by its Mate' END,  -- changed
        observed_result = pg_catalog.left(pg_catalog.btrim(given_reason), 500),
        updated_at = now()
    WHERE id = settled.capability_id;
  END IF;
  RETURN true;
END;
$$;

-- Actions marked unavailable by a run the board didn't send: untested again, so they can be tried.
UPDATE app.provider_capability AS c
SET status = 'unverified', updated_at = now()
WHERE c.status = 'unavailable' AND c.removed_at IS NULL
  AND (SELECT a.command_status FROM app.action_record AS a
       WHERE a.capability_id = c.id AND a.finished_at IS NOT NULL
       ORDER BY a.finished_at DESC LIMIT 1) IN ('not_sent', 'uncertain');

-- Down Migration

-- The repaired statuses stay: they were never a fact about the actions.
CREATE OR REPLACE FUNCTION app.finish_device_action(target_action_id uuid, given_claim_id uuid, sent text,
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
  IF result <> 'inconclusive' AND (finished.requested_by = 'owner' OR NOT app.owner_tests_only(finished.capability_id)) THEN  -- changed: any run is a test, whoever asked, unless only the owner tests it
    UPDATE app.provider_capability
    SET status = CASE WHEN result = 'successful' THEN 'available' ELSE 'unavailable' END,
        behavior_checked = CASE WHEN finished.requested_by = 'owner' THEN 'Tried from the device card' ELSE 'Used by its Mate' END,  -- changed
        observed_result = left(coalesce(response->>'summary', result), 500),
        updated_at = now()
    WHERE id = finished.capability_id;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION app.settle_action_outcome(target_action_id uuid, given_outcome text, given_reason text,
                                          observation_ids uuid[])
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  settled app.action_record%ROWTYPE;
  cited uuid[] := coalesce(observation_ids, ARRAY[]::uuid[]);
BEGIN
  IF NOT (app.current_principal_type() = 'background_agent' AND app.operation_is('character_write')) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'only the character agent settles how an action went';
  END IF;
  IF given_outcome IS NULL OR given_outcome NOT IN ('successful', 'failed', 'inconclusive')
     OR given_reason IS NULL OR pg_catalog.length(pg_catalog.btrim(given_reason)) NOT BETWEEN 1 AND 500
     OR pg_catalog.array_position(cited, NULL) IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'that isn''t an outcome this action can have';
  END IF;
  SELECT * INTO settled FROM app.action_record WHERE id = target_action_id FOR UPDATE;
  IF NOT FOUND OR NOT app.principal_has_environment_scope(settled.organization_id, settled.environment_id) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'no such action in this World';
  END IF;
  IF settled.finished_at IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'that action has not finished yet';
  END IF;
  IF settled.outcome_reason IS NOT NULL THEN
    RETURN false;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.unnest(cited) AS given(id)
             WHERE NOT EXISTS (SELECT 1 FROM app.observation AS o WHERE o.id = given.id
                               AND o.organization_id = settled.organization_id AND o.environment_id = settled.environment_id
                               AND o.provider_id = settled.provider_id)) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'no such reading from this action''s device';
  END IF;
  UPDATE app.action_record
  SET outcome = given_outcome, outcome_reason = pg_catalog.btrim(given_reason),
      post_observation_ids = pg_catalog.to_jsonb(ARRAY(SELECT DISTINCT pg_catalog.unnest(cited)::text ORDER BY 1)),
      updated_at = now(), version = version + 1
  WHERE id = settled.id;
  -- Trying it is how an action gets tested, now by what showed it.
  IF given_outcome <> 'inconclusive' AND settled.outcome IS DISTINCT FROM given_outcome  -- changed: any run is a test, whoever asked,
     AND (settled.requested_by = 'owner' OR NOT app.owner_tests_only(settled.capability_id)) THEN  -- changed: unless only the owner tests it
    UPDATE app.provider_capability
    SET status = CASE WHEN given_outcome = 'successful' THEN 'available' ELSE 'unavailable' END,
        behavior_checked = CASE WHEN settled.requested_by = 'owner' THEN 'Tried from the device card' ELSE 'Used by its Mate' END,  -- changed
        observed_result = pg_catalog.left(pg_catalog.btrim(given_reason), 500),
        updated_at = now()
    WHERE id = settled.capability_id;
  END IF;
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION app.propose_device_action(target_environment_id uuid, proposing_mate_id uuid, capability_name text,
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
  -- A board's voice and sense of motion: an action whose entry says it is not for a Mate is never a Mate's proposal.
  IF bounded->>'action' = 'speak' OR EXISTS (
       SELECT 1 FROM app.installed_device AS placed
       JOIN catalog.device_model AS model
         ON model.id = placed.device_model_id
         OR model.id IN (SELECT part.device_model_id FROM app.installed_device_part AS part WHERE part.provider_id = placed.provider_id)
       CROSS JOIN LATERAL jsonb_array_elements(model.capability_definitions) AS definition(value)
       WHERE placed.provider_id = body.id
         AND definition.value->>'name' = capability_name AND definition.value->'action'->'mate' = 'false'::jsonb) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'that action is not one a Mate asks for';
  END IF;
  IF NOT capability.owner_enabled THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'that action is switched off';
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
      AND coalesce(command->>'action', '') NOT IN ('dock', 'end-movement-loop', 'speak');
  END IF;
  IF EXISTS (SELECT 1 FROM app.action_record WHERE provider_id = body.id AND finished_at IS NULL
             AND coalesce(command->>'action', '') <> 'speak'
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
  live := asker IS NULL AND NOT loop_covers AND (homeward OR ending OR (live AND (capability.status = 'available' OR app.action_risk(body.id, capability_name) IN ('none', 'low'))));  -- changed: a none or low Risk action runs on its own, tested or not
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

CREATE OR REPLACE FUNCTION app.move_budget(director jsonb)
RETURNS integer
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog
AS $$
  SELECT CASE WHEN director->>'moveBudget' ~ '^[0-9]{1,2}$' AND (director->>'moveBudget')::integer BETWEEN 1 AND 20
              THEN (director->>'moveBudget')::integer ELSE 10 END
$$;


ALTER TABLE app.movement_loop DROP CONSTRAINT movement_loop_budget_check;
ALTER TABLE app.movement_loop ADD CONSTRAINT movement_loop_budget_check CHECK (budget BETWEEN 1 AND 20) NOT VALID;
ALTER TABLE app.environment DROP CONSTRAINT environment_move_budget_range;
ALTER TABLE app.environment
  ADD CONSTRAINT environment_move_budget_range CHECK (
    director->'moveBudget' IS NULL
    OR (jsonb_typeof(director->'moveBudget') = 'number'
        AND director->>'moveBudget' ~ '^[0-9]{1,2}$'
        AND CASE WHEN director->>'moveBudget' ~ '^[0-9]{1,2}$'
                 THEN (director->>'moveBudget')::integer BETWEEN 1 AND 20 ELSE false END)
  ) NOT VALID;

