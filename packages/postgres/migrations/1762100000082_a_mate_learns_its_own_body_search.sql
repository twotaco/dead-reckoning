-- ── Group 6, Search: a Mate uses one of its own actions again and again, privately, toward a goal ──────────────────────────────────
--
-- app.body_search tracks each search a Mate runs: the goal, the action used, the step decisions, and how it ended.
-- app.start_body_search opens a search after checking all conditions; app.advance_body_search_use records each use's
-- result and advances the step; app.record_search_step stores the model's decision after a step and sets up the next
-- one; app.end_body_search closes the search with its outcome. app.mark_for_itself is replaced so a use inside a
-- running Search of this Mate, provider and capability skips the useInterval check and the Learning_Use count; refused
-- once the Search has 12 uses or is 4 minutes old, ending it as limit (Requirement 8.2).

CREATE TABLE app.body_search (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  mate_id uuid NOT NULL,
  provider_id uuid NOT NULL,
  capability_name text NOT NULL,
  goal text NOT NULL,
  status text NOT NULL DEFAULT 'running',
  ended_reason text,
  uses integer NOT NULL DEFAULT 0,
  steps jsonb NOT NULL DEFAULT '[]'::jsonb,
  current_step jsonb,
  found_observation_id uuid,
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT body_search_goal_length CHECK (char_length(btrim(goal)) >= 1 AND char_length(btrim(goal)) <= 200),
  CONSTRAINT body_search_status_values CHECK (status IN ('running', 'found', 'gave_up', 'limit', 'stopped')),
  FOREIGN KEY (organization_id, environment_id) REFERENCES app.environment(organization_id, id),
  FOREIGN KEY (organization_id, environment_id, mate_id) REFERENCES app.mate(organization_id, environment_id, id),
  FOREIGN KEY (organization_id, environment_id, provider_id) REFERENCES app.provider(organization_id, environment_id, id)
);

CREATE UNIQUE INDEX body_search_one_running_per_provider
  ON app.body_search (organization_id, environment_id, provider_id) WHERE status = 'running';

ALTER TABLE app.body_search ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.body_search FORCE ROW LEVEL SECURITY;

CREATE POLICY body_search_select ON app.body_search FOR SELECT
  USING (app.principal_has_environment_scope(organization_id, environment_id));

GRANT SELECT ON app.body_search TO dead_reckoning_runtime;

-- ── start_body_search ────────────────────────────────────────────────────────
-- Opens a Search for a Mate: validates all conditions, inserts the row, and
-- returns its id so the caller may propose the first use immediately.
CREATE FUNCTION app.start_body_search(
  target_environment_id uuid,
  p_mate_id uuid,
  p_capability_name text,
  p_goal text,
  p_first jsonb
)
RETURNS uuid
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  embodiment app.embodiment%ROWTYPE;
  cap app.provider_capability%ROWTYPE;
  world app.environment%ROWTYPE;
  entries jsonb;
  search_count integer;
  new_id uuid;
BEGIN
  SELECT e.* INTO embodiment FROM app.embodiment AS e
  WHERE e.environment_id = target_environment_id AND e.mate_id = p_mate_id
  FOR UPDATE;
  IF NOT FOUND OR NOT (app.current_principal_type() = 'background_agent'
                       AND app.principal_has_environment_scope(embodiment.organization_id, target_environment_id)
                       AND app.operation_is('character_write')) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'a Mate starts its own searches';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app.provider AS p WHERE p.id = embodiment.provider_id AND p.removed_at IS NULL) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'your Body is not connected';
  END IF;
  SELECT c.* INTO cap FROM app.provider_capability AS c
  WHERE c.provider_id = embodiment.provider_id AND c.name = p_capability_name
    AND c.removed_at IS NULL AND c.owner_enabled IS DISTINCT FROM false;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'that capability is not on this Body or is switched off';
  END IF;
  -- forItself-eligible: returns != 'nothing', no moves without sees.
  SELECT jsonb_agg(definition.value ORDER BY model.slug) INTO entries
  FROM app.installed_device AS placed
  JOIN catalog.device_model AS model
    ON model.id = placed.device_model_id
    OR model.id IN (SELECT part.device_model_id FROM app.installed_device_part AS part WHERE part.provider_id = placed.provider_id)
  CROSS JOIN LATERAL jsonb_array_elements(model.capability_definitions) AS definition(value)
  WHERE placed.provider_id = cap.provider_id AND definition.value->>'name' = cap.name;
  IF entries IS NULL OR EXISTS (SELECT 1 FROM jsonb_array_elements(entries) AS e(value)
                                WHERE coalesce(e.value->'action'->>'returns', 'nothing') = 'nothing') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'it gives nothing back, so there is nothing to search for with it';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(entries) AS e(value)
             WHERE jsonb_typeof(e.value->'verbs') = 'array' AND e.value->'verbs' ? 'moves' AND NOT (e.value->'verbs' ? 'sees')) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'it moves the Body without seeing, so a Search cannot use it';
  END IF;
  -- Risk: none or low only.
  IF app.action_risk(embodiment.provider_id, p_capability_name) NOT IN ('none', 'low') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'only none or low risk actions may be used in a Search';
  END IF;
  -- Would run without a person: live World and inside its hours.
  SELECT * INTO world FROM app.environment WHERE organization_id = embodiment.organization_id AND id = target_environment_id;
  IF NOT (world.director->>'mode' = 'live' AND app.director_in_hours(world.director, world.time_zone)) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'the World must be live and inside its hours for a Search';
  END IF;
  -- At most one running Search per provider (the unique index enforces this, but a friendly message helps).
  IF EXISTS (SELECT 1 FROM app.body_search AS s
             WHERE s.organization_id = embodiment.organization_id AND s.environment_id = target_environment_id
               AND s.provider_id = embodiment.provider_id AND s.status = 'running') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'that device already has a running Search';
  END IF;
  -- No open non-for_itself action_record on this provider. For_itself actions (Search uses) do not block.
  IF EXISTS (SELECT 1 FROM app.action_record AS a
             WHERE a.organization_id = embodiment.organization_id AND a.environment_id = target_environment_id
               AND a.provider_id = embodiment.provider_id AND a.finished_at IS NULL
               AND coalesce(a.command->>'action', '') <> 'speak'
               AND NOT a.for_itself) THEN
    RAISE EXCEPTION USING ERRCODE = '55006', MESSAGE = 'the device already has an action waiting or running';
  END IF;
  -- At most 3 Searches per Mate per hour.
  SELECT count(*) INTO search_count FROM app.body_search AS s
  WHERE s.organization_id = embodiment.organization_id AND s.environment_id = target_environment_id
    AND s.mate_id = p_mate_id AND s.started_at > now() - interval '1 hour';
  IF search_count >= 3 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'at most 3 searches per hour; try again later';
  END IF;
  -- Validate first: 1 to 6 steps.
  IF jsonb_typeof(p_first) <> 'array' OR jsonb_array_length(p_first) < 1 OR jsonb_array_length(p_first) > 6 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'first must be an array of 1 to 6 settings objects';
  END IF;
  -- Validate goal length.
  IF char_length(btrim(p_goal)) < 1 OR char_length(btrim(p_goal)) > 200 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'goal must be 1 to 200 characters';
  END IF;
  -- Insert: current_step starts with pending = first[1:] (element 0 is proposed right away by the caller).
  INSERT INTO app.body_search (organization_id, environment_id, mate_id, provider_id, capability_name, goal, current_step)
  VALUES (embodiment.organization_id, target_environment_id, p_mate_id, embodiment.provider_id,
          p_capability_name, btrim(p_goal),
          jsonb_build_object(
            'pending',
            (SELECT coalesce(jsonb_agg(e.value ORDER BY e.pos), '[]'::jsonb)
             FROM jsonb_array_elements(p_first) WITH ORDINALITY AS e(value, pos)
             WHERE e.pos > 1),
            'results', '[]'::jsonb))
  RETURNING id INTO new_id;
  RETURN new_id;
END;
$$;

REVOKE ALL ON FUNCTION app.start_body_search(uuid, uuid, text, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.start_body_search(uuid, uuid, text, text, jsonb) TO dead_reckoning_runtime;

-- ── advance_body_search_use ──────────────────────────────────────────────────
-- Records the result of one action use inside a Search step. Returns
-- {"continue": true, "nextSettings": {...}} when the step has more uses pending,
-- or {"complete": true, "results": [...]} when the step is done.
CREATE FUNCTION app.advance_body_search_use(
  p_search_id uuid,
  p_observation_id uuid,
  p_saw text
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  search app.body_search%ROWTYPE;
  new_result jsonb;
  all_results jsonb;
  next_settings jsonb;
  new_pending jsonb;
BEGIN
  SELECT s.* INTO search FROM app.body_search AS s WHERE s.id = p_search_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'search not found';
  END IF;
  IF search.status <> 'running' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'the Search is not running';
  END IF;
  IF NOT (app.current_principal_type() = 'background_agent'
          AND app.principal_has_environment_scope(search.organization_id, search.environment_id)
          AND app.operation_is('character_write')) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'only the character agent advances a Search';
  END IF;
  new_result := jsonb_build_object('observationId', p_observation_id, 'saw', coalesce(p_saw, ''));
  all_results := coalesce(search.current_step->'results', '[]'::jsonb) || jsonb_build_array(new_result);
  IF jsonb_array_length(coalesce(search.current_step->'pending', '[]'::jsonb)) > 0 THEN
    next_settings := search.current_step->'pending'->0;
    new_pending := (SELECT coalesce(jsonb_agg(e.value ORDER BY e.pos), '[]'::jsonb)
                    FROM jsonb_array_elements(search.current_step->'pending') WITH ORDINALITY AS e(value, pos)
                    WHERE e.pos > 1);
    UPDATE app.body_search
    SET current_step = jsonb_build_object('pending', new_pending, 'results', all_results),
        uses = uses + 1,
        updated_at = now()
    WHERE id = p_search_id;
    RETURN jsonb_build_object('continue', true, 'nextSettings', next_settings);
  ELSE
    UPDATE app.body_search
    SET current_step = NULL,
        uses = uses + 1,
        updated_at = now()
    WHERE id = p_search_id;
    RETURN jsonb_build_object('complete', true, 'results', all_results);
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION app.advance_body_search_use(uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.advance_body_search_use(uuid, uuid, text) TO dead_reckoning_runtime;

-- ── record_search_step ───────────────────────────────────────────────────────
-- Appends the model's step decision to steps. When p_next_settings is given,
-- sets current_step for the next step (pending = next[1:], results = []),
-- ready for the caller to propose next[0].
CREATE FUNCTION app.record_search_step(
  p_search_id uuid,
  p_step jsonb,
  p_next_settings jsonb DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  search app.body_search%ROWTYPE;
BEGIN
  SELECT s.* INTO search FROM app.body_search AS s WHERE s.id = p_search_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'search not found';
  END IF;
  IF NOT (app.current_principal_type() = 'background_agent'
          AND app.principal_has_environment_scope(search.organization_id, search.environment_id)
          AND app.operation_is('character_write')) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'only the character agent records search steps';
  END IF;
  IF search.status <> 'running' THEN                                                                      -- changed
    RETURN;                                                                                               -- changed
  END IF;                                                                                                 -- changed
  UPDATE app.body_search
  SET steps = steps || jsonb_build_array(p_step),
      current_step = CASE
        WHEN p_next_settings IS NOT NULL AND jsonb_typeof(p_next_settings) = 'array' AND jsonb_array_length(p_next_settings) >= 1
          THEN jsonb_build_object(
                 'pending',
                 (SELECT coalesce(jsonb_agg(e.value ORDER BY e.pos), '[]'::jsonb)
                  FROM jsonb_array_elements(p_next_settings) WITH ORDINALITY AS e(value, pos)
                  WHERE e.pos > 1),
                 'results', '[]'::jsonb)
        ELSE NULL
      END,
      updated_at = now()
  WHERE id = p_search_id;
END;
$$;

REVOKE ALL ON FUNCTION app.record_search_step(uuid, jsonb, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.record_search_step(uuid, jsonb, jsonb) TO dead_reckoning_runtime;

-- ── end_body_search ──────────────────────────────────────────────────────────
-- Closes a Search with its final status and reason.
CREATE FUNCTION app.end_body_search(
  p_search_id uuid,
  p_status text,
  p_ended_reason text,
  p_found_observation_id uuid DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  search app.body_search%ROWTYPE;
BEGIN
  SELECT s.* INTO search FROM app.body_search AS s WHERE s.id = p_search_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'search not found';
  END IF;
  IF NOT (app.current_principal_type() = 'background_agent'
          AND app.principal_has_environment_scope(search.organization_id, search.environment_id)
          AND app.operation_is('character_write')) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'only the character agent ends a Search';
  END IF;
  IF p_status NOT IN ('found', 'gave_up', 'limit', 'stopped') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'status must be found, gave_up, limit or stopped';
  END IF;
  IF search.status <> 'running' THEN                                                                      -- changed
    RETURN;                                                                                               -- changed
  END IF;                                                                                                 -- changed
  UPDATE app.body_search
  SET status = p_status,
      ended_reason = p_ended_reason,
      found_observation_id = p_found_observation_id,
      ended_at = now(),
      current_step = NULL,
      updated_at = now()
  WHERE id = p_search_id;
END;
$$;

REVOKE ALL ON FUNCTION app.end_body_search(uuid, text, text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.end_body_search(uuid, text, text, uuid) TO dead_reckoning_runtime;

-- ── Group 6, Search: a Search skips useInterval and Learning_Use ─────────────────────────────────────────────────────
-- A copy of 1762100000080's app.mark_for_itself, with: a use with a running Search of this Mate, provider and
-- capability skips the useInterval check and the Learning_Use count; refused once the Search has 12 uses or is 4
-- minutes old, ending it as limit (Requirement 8.2).
CREATE OR REPLACE FUNCTION app.mark_for_itself(target_environment_id uuid, mate uuid, action uuid)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  proposed app.action_record%ROWTYPE;
  entries jsonb;
  wait_seconds integer;
  last_use timestamptz;
  learning boolean;                                                                                        -- changed
  explored integer;                                                                                        -- changed
  search_id uuid;                                                                                          -- changed
  search_uses integer;                                                                                     -- changed
  search_expired boolean;                                                                                  -- changed
BEGIN
  SELECT a.* INTO proposed FROM app.action_record AS a
  WHERE a.id = action AND a.environment_id = target_environment_id AND a.mate_id = mate AND a.requested_by = 'mate'
  FOR UPDATE;
  IF NOT FOUND OR NOT (app.current_principal_type() = 'background_agent'
                       AND app.principal_has_environment_scope(proposed.organization_id, proposed.environment_id)
                       AND app.operation_is('character_write')) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'a Mate uses only its own actions for itself';
  END IF;
  IF proposed.finished_at IS NOT NULL OR proposed.command_status <> 'not_claimed' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'that action has already started';
  END IF;
  IF proposed.created_at <> now() THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'only a proposal made just now can be used for itself';
  END IF;
  IF proposed.approval_status = 'pending' AND proposed.channel_message_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'it needs a person''s approval, so ask for it in the Channel';
  END IF;
  -- Every entry the Body's models give this capability, in a fixed order.
  SELECT jsonb_agg(definition.value ORDER BY model.slug) INTO entries
  FROM app.provider_capability AS c
  JOIN app.installed_device AS placed ON placed.provider_id = c.provider_id
  JOIN catalog.device_model AS model
    ON model.id = placed.device_model_id
    OR model.id IN (SELECT part.device_model_id FROM app.installed_device_part AS part WHERE part.provider_id = placed.provider_id)
  CROSS JOIN LATERAL jsonb_array_elements(model.capability_definitions) AS definition(value)
  WHERE c.id = proposed.capability_id AND definition.value->>'name' = c.name;
  IF entries IS NULL OR EXISTS (SELECT 1 FROM jsonb_array_elements(entries) AS e(value)
                                WHERE coalesce(e.value->'action'->>'returns', 'nothing') = 'nothing') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'it gives nothing back, so there is nothing to find out with it';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(entries) AS e(value)
             WHERE jsonb_typeof(e.value->'verbs') = 'array' AND e.value->'verbs' ? 'moves' AND NOT (e.value->'verbs' ? 'sees')) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'it moves the Body, so it is asked for in the Channel, where people see it';
  END IF;
  SELECT max(CASE WHEN jsonb_typeof(e.value->'action'->'useInterval') = 'number' THEN (e.value->'action'->>'useInterval')::integer ELSE 60 END)
  INTO wait_seconds FROM jsonb_array_elements(entries) AS e(value);
  -- Search lookup first so a Search use skips the Learning_Use cap (Requirement 8.2).        -- changed
  SELECT s.id, s.uses, s.started_at < now() - interval '4 minutes'                                        -- changed
  INTO search_id, search_uses, search_expired                                                              -- changed
  FROM app.body_search AS s                                                                                -- changed
  WHERE s.environment_id = target_environment_id AND s.mate_id = mate                                     -- changed
    AND s.provider_id = proposed.provider_id                                                              -- changed
    AND s.capability_name = (SELECT c2.name FROM app.provider_capability AS c2                            -- changed
                              WHERE c2.id = proposed.capability_id)                                       -- changed
    AND s.status = 'running' LIMIT 1 FOR UPDATE;                                                          -- changed
  IF search_id IS NOT NULL THEN                                                                            -- changed
    IF search_uses >= 12 OR search_expired IS TRUE THEN                                                   -- changed
      RAISE EXCEPTION USING ERRCODE = '22023',                                                            -- changed
        MESSAGE = 'the Search has reached its limit';                                                     -- changed
    END IF;                                                                                               -- changed
    UPDATE app.action_record SET for_itself = true, updated_at = now(), version = version + 1 WHERE id = proposed.id; -- changed
    RETURN;                                                                                               -- changed
  END IF;                                                                                                 -- changed
  SELECT count(*) < 3 AND app.action_risk(proposed.provider_id, c.name) IN ('none', 'low')                -- changed
  INTO learning FROM app.provider_capability AS c                                                          -- changed
  LEFT JOIN app.body_fact AS f ON f.mate_id = mate AND f.provider_id = proposed.provider_id                -- changed
    AND f.capability_name = c.name AND f.retired_at IS NULL                                                -- changed
  WHERE c.id = proposed.capability_id GROUP BY c.name;                                                     -- changed
  IF learning THEN                                                                                         -- changed
    SELECT count(*) INTO explored FROM app.action_record AS a                                              -- changed
    WHERE a.provider_id = proposed.provider_id AND a.mate_id = mate AND a.capability_id = proposed.capability_id -- changed
      AND a.for_itself AND a.id <> proposed.id AND a.created_at > now() - interval '1 hour';               -- changed
    IF explored >= 10 THEN                                                                                 -- changed
      RAISE EXCEPTION USING ERRCODE = '22023',                                                             -- changed
        MESSAGE = 'you have explored it 10 times this hour; record what you learned';                      -- changed
    END IF;                                                                                                -- changed
  END IF;                                                                                                  -- changed
  SELECT max(a.created_at) INTO last_use FROM app.action_record AS a
  WHERE a.provider_id = proposed.provider_id AND a.mate_id = mate AND a.capability_id = proposed.capability_id
    AND a.for_itself AND a.id <> proposed.id AND a.created_at > now() - make_interval(secs => wait_seconds);
  IF last_use IS NOT NULL AND NOT learning THEN                                                            -- changed
    RAISE EXCEPTION USING ERRCODE = '22023',
      MESSAGE = format('you used it for yourself less than %s seconds ago; you can again in %s seconds', wait_seconds,
                       greatest(1, ceil(wait_seconds - extract(epoch FROM now() - last_use)))::integer);
  END IF;
  UPDATE app.action_record SET for_itself = true, updated_at = now(), version = version + 1 WHERE id = proposed.id;
END;
$$;

REVOKE ALL ON FUNCTION app.mark_for_itself(uuid, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.mark_for_itself(uuid, uuid, uuid) TO dead_reckoning_runtime;

ALTER TABLE app.pending_work DROP CONSTRAINT pending_work_kind_check;
ALTER TABLE app.pending_work ADD CONSTRAINT pending_work_kind_check
  CHECK (kind IN ('observation', 'mate_turn', 'director_turn', 'heartbeat', 'investigation_step', 'diary', 'wrap_up',
                  'consolidate', 'perceive', 'action_outcome', 'social_post', 'social_post_check', 'social_refresh',
                  'speak', 'body_change', 'search_step'));

-- ── Group 6, Search: index restored to original — only one open non-for-itself action per device ─────
-- Requirement 8 does not need to bypass this invariant; each Search step runs its use to completion
-- before proposing the next, so there is never more than one open for-itself action at a time.
DROP INDEX app.action_record_one_open_per_device_idx;
CREATE UNIQUE INDEX action_record_one_open_per_device_idx ON app.action_record (provider_id)
  WHERE finished_at IS NULL AND approval_status IN ('pending', 'approved') AND coalesce(command->>'action', '') <> 'dock'
    AND coalesce(command->>'action', '') <> 'speak';

-- ── Group 6, Search: propose_device_action restored — busy check reverted to include for-itself actions ─────────────
-- Each step uses one action at a time (run to completion before proposing the next), so the original invariant holds.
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

-- Down Migration

-- Group 6: 1762100000074's action_record_one_open_per_device_idx, exactly.
DROP INDEX app.action_record_one_open_per_device_idx;
CREATE UNIQUE INDEX action_record_one_open_per_device_idx ON app.action_record (provider_id)
  WHERE finished_at IS NULL AND approval_status IN ('pending', 'approved') AND coalesce(command->>'action', '') <> 'dock'
    AND coalesce(command->>'action', '') <> 'speak';

-- Group 6: a running Search is no longer possible; its jobs go before its kind does.
DELETE FROM app.pending_work WHERE kind = 'search_step';
ALTER TABLE app.pending_work DROP CONSTRAINT pending_work_kind_check;
ALTER TABLE app.pending_work ADD CONSTRAINT pending_work_kind_check
  CHECK (kind IN ('observation', 'mate_turn', 'director_turn', 'heartbeat', 'investigation_step', 'diary', 'wrap_up',
                  'consolidate', 'perceive', 'action_outcome', 'social_post', 'social_post_check', 'social_refresh',
                  'speak', 'body_change'));

DROP FUNCTION app.end_body_search(uuid, text, text, uuid);
DROP FUNCTION app.record_search_step(uuid, jsonb, jsonb);
DROP FUNCTION app.advance_body_search_use(uuid, uuid, text);
DROP FUNCTION app.start_body_search(uuid, uuid, text, text, jsonb);

-- Group 6: 1762100000080's app.propose_device_action(), exactly.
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

-- Group 6: 1762100000080's app.mark_for_itself(), exactly.
CREATE OR REPLACE FUNCTION app.mark_for_itself(target_environment_id uuid, mate uuid, action uuid)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  proposed app.action_record%ROWTYPE;
  entries jsonb;
  wait_seconds integer;
  last_use timestamptz;
  learning boolean;                                                                                        -- changed
  explored integer;                                                                                        -- changed
BEGIN
  SELECT a.* INTO proposed FROM app.action_record AS a
  WHERE a.id = action AND a.environment_id = target_environment_id AND a.mate_id = mate AND a.requested_by = 'mate'
  FOR UPDATE;
  IF NOT FOUND OR NOT (app.current_principal_type() = 'background_agent'
                       AND app.principal_has_environment_scope(proposed.organization_id, proposed.environment_id)
                       AND app.operation_is('character_write')) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'a Mate uses only its own actions for itself';
  END IF;
  IF proposed.finished_at IS NOT NULL OR proposed.command_status <> 'not_claimed' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'that action has already started';
  END IF;
  IF proposed.created_at <> now() THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'only a proposal made just now can be used for itself';
  END IF;
  IF proposed.approval_status = 'pending' AND proposed.channel_message_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'it needs a person''s approval, so ask for it in the Channel';
  END IF;
  -- Every entry the Body's models give this capability, in a fixed order.
  SELECT jsonb_agg(definition.value ORDER BY model.slug) INTO entries
  FROM app.provider_capability AS c
  JOIN app.installed_device AS placed ON placed.provider_id = c.provider_id
  JOIN catalog.device_model AS model
    ON model.id = placed.device_model_id
    OR model.id IN (SELECT part.device_model_id FROM app.installed_device_part AS part WHERE part.provider_id = placed.provider_id)
  CROSS JOIN LATERAL jsonb_array_elements(model.capability_definitions) AS definition(value)
  WHERE c.id = proposed.capability_id AND definition.value->>'name' = c.name;
  IF entries IS NULL OR EXISTS (SELECT 1 FROM jsonb_array_elements(entries) AS e(value)
                                WHERE coalesce(e.value->'action'->>'returns', 'nothing') = 'nothing') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'it gives nothing back, so there is nothing to find out with it';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(entries) AS e(value)
             WHERE jsonb_typeof(e.value->'verbs') = 'array' AND e.value->'verbs' ? 'moves' AND NOT (e.value->'verbs' ? 'sees')) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'it moves the Body, so it is asked for in the Channel, where people see it';
  END IF;
  SELECT max(CASE WHEN jsonb_typeof(e.value->'action'->'useInterval') = 'number' THEN (e.value->'action'->>'useInterval')::integer ELSE 60 END)
  INTO wait_seconds FROM jsonb_array_elements(entries) AS e(value);
  SELECT count(*) < 3 AND app.action_risk(proposed.provider_id, c.name) IN ('none', 'low')                -- changed
  INTO learning FROM app.provider_capability AS c                                                          -- changed
  LEFT JOIN app.body_fact AS f ON f.mate_id = mate AND f.provider_id = proposed.provider_id                -- changed
    AND f.capability_name = c.name AND f.retired_at IS NULL                                                -- changed
  WHERE c.id = proposed.capability_id GROUP BY c.name;                                                     -- changed
  IF learning THEN                                                                                         -- changed
    SELECT count(*) INTO explored FROM app.action_record AS a                                              -- changed
    WHERE a.provider_id = proposed.provider_id AND a.mate_id = mate AND a.capability_id = proposed.capability_id -- changed
      AND a.for_itself AND a.id <> proposed.id AND a.created_at > now() - interval '1 hour';               -- changed
    IF explored >= 10 THEN                                                                                 -- changed
      RAISE EXCEPTION USING ERRCODE = '22023',                                                             -- changed
        MESSAGE = 'you have explored it 10 times this hour; record what you learned';                      -- changed
    END IF;                                                                                                -- changed
  END IF;                                                                                                  -- changed
  SELECT max(a.created_at) INTO last_use FROM app.action_record AS a
  WHERE a.provider_id = proposed.provider_id AND a.mate_id = mate AND a.capability_id = proposed.capability_id
    AND a.for_itself AND a.id <> proposed.id AND a.created_at > now() - make_interval(secs => wait_seconds);
  IF last_use IS NOT NULL AND NOT learning THEN                                                            -- changed
    RAISE EXCEPTION USING ERRCODE = '22023',
      MESSAGE = format('you used it for yourself less than %s seconds ago; you can again in %s seconds', wait_seconds,
                       greatest(1, ceil(wait_seconds - extract(epoch FROM now() - last_use)))::integer);
  END IF;
  UPDATE app.action_record SET for_itself = true, updated_at = now(), version = version + 1 WHERE id = proposed.id;
END;
$$;

REVOKE ALL ON FUNCTION app.mark_for_itself(uuid, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.mark_for_itself(uuid, uuid, uuid) TO dead_reckoning_runtime;

DROP TABLE app.body_search;
