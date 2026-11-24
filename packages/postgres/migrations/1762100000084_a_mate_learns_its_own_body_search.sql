-- Up Migration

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
