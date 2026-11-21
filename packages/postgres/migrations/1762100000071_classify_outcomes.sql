-- Up Migration

-- Classify outcomes from post-action evidence, group 2: the database.
--
-- The outcome of an action is now decided by one classifier (packages/domain/src/outcome-classifier.ts), not by
-- the word the board or Gateway sends. This migration adds what that needs: an optional `expect` on an action
-- entry, checked when a model is saved; the plain reason for an outcome; and the one-time settlement of the
-- outcome, with the Observations that decided it, by the character agent after the action's `within` time.
--
-- Numbered 071: 067 to 070 were taken on main after the spec was written, and 072 is reserved for another story.
--
-- Functions read first, and the migration each one's latest form came from:
--   catalog.check_action_entries()                  1762100000060 (first form 1762100000059)
--                                                   (replaced: a copy of the 060 form with the `expect` rules added
--                                                    after the `within` rules, and nothing else changed)
--   app.finish_device_action(uuid, uuid, text, jsonb, text)
--                                                   1762100000019 (read, not changed: the server now passes the
--                                                    classifier's outcome in place of the board's word, and the
--                                                    function still checks it is one of the three)
--   app.record_action_result(uuid, uuid)            1762100000059 (read, not changed: app.settle_action_outcome
--                                                    copies its pattern)
--   app.claim_device_action()                       1762100000035 (read, not changed: it still closes an action
--                                                    taken and never reported as inconclusive after 15 minutes)
--
-- After review, the Tapo controls get an `expect` whose value comes from the command's own setting, and the Roomba's
-- run names its path reading as what it returns (`answeredBy`). No row-level security policy is created, changed or
-- dropped, and no grant is added on a table.

-- ── The reason for an outcome ───────────────────────────────────────────────
ALTER TABLE app.action_record ADD COLUMN outcome_reason text
  CHECK (outcome_reason IS NULL OR pg_catalog.length(outcome_reason) BETWEEN 1 AND 500);

COMMENT ON COLUMN app.action_record.outcome_reason IS
  'Why the outcome is what it is, in plain words, from the outcome classifier when the character agent settled it after the action''s within time. Null until settled; once set, the outcome, this reason and post_observation_ids (the Observations it cites) never change.';

-- ── The registry check for an Action_Entry, with `expect` ───────────────────
-- An entry may carry an `expect`, one of
--   {"reading": <a read capability of the same model>, "becomes": <value>, "tolerance"?: <number at least 0>}
--   {"reading": ..., "matches": {<field>: <value>, ...}, "tolerance"?: ...}   (1 to 10 fields)
--   {"reading": ..., "changes": true}
-- where a value is text, a number, true or false, or "{setting}" naming one of the entry's settings; an entry with
-- an expect needs its `within`. It may also carry `answeredBy`, a read capability of the same model whose
-- Observation is what the action returns. Anything else is refused with its own message; none of them passes.
CREATE OR REPLACE FUNCTION catalog.check_action_entries()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, catalog
AS $$
DECLARE
  definition jsonb;
  entry jsonb;
  who text;
  declared jsonb;
  setting record;
  spec jsonb;
  placeholder text;
  expected jsonb;
  wanted jsonb;
BEGIN
  FOR definition IN SELECT element.value FROM pg_catalog.jsonb_array_elements(NEW.capability_definitions) AS element(value) LOOP
    CONTINUE WHEN pg_catalog.jsonb_typeof(definition) IS DISTINCT FROM 'object' OR NOT (definition ? 'action');
    entry := definition->'action';
    who := coalesce(definition->>'name', 'a capability');

    IF definition->>'kind' IS DISTINCT FROM 'physical_action' THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = who || ' is not a physical action, so it cannot have an action entry';
    END IF;
    IF pg_catalog.jsonb_typeof(entry) <> 'object' THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the action entry of ' || who || ' must be an object';
    END IF;
    IF pg_catalog.jsonb_typeof(entry->'label') IS DISTINCT FROM 'string' OR pg_catalog.btrim(entry->>'label') = '' THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the action entry of ' || who || ' needs a label';
    END IF;
    IF entry ? 'does' AND pg_catalog.jsonb_typeof(entry->'does') <> 'string' THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'what ' || who || ' does must be text';
    END IF;
    IF pg_catalog.jsonb_typeof(entry->'do') IS DISTINCT FROM 'string' OR (entry->>'do') !~ '^[a-z][a-z0-9-]{0,39}$' THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the verb of ' || who || ' must be a short lowercase name';
    END IF;

    declared := coalesce(entry->'settings', '{}'::jsonb);
    IF pg_catalog.jsonb_typeof(declared) <> 'object' THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the settings of ' || who || ' must be an object';
    END IF;
    FOR setting IN SELECT s.key, s.value FROM pg_catalog.jsonb_each(declared) AS s(key, value) LOOP
      spec := setting.value;
      IF setting.key !~ '^[a-z][A-Za-z0-9]{0,29}$' OR setting.key = 'action' THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the setting name ' || setting.key || ' of ' || who || ' is not allowed';
      END IF;
      IF pg_catalog.jsonb_typeof(spec) <> 'object' OR coalesce(spec->>'type', '') <> ALL (ARRAY['number', 'choice']) THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the setting ' || setting.key || ' of ' || who || ' needs a type of number or choice';
      END IF;
      IF spec ? 'label' AND pg_catalog.jsonb_typeof(spec->'label') <> 'string' THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the label of the setting ' || setting.key || ' of ' || who || ' must be text';
      END IF;
      IF spec ? 'unit' AND pg_catalog.jsonb_typeof(spec->'unit') <> 'string' THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the unit of the setting ' || setting.key || ' of ' || who || ' must be text';
      END IF;
      IF spec->>'type' = 'number' THEN
        IF pg_catalog.jsonb_typeof(spec->'min') IS DISTINCT FROM 'number'
           OR pg_catalog.jsonb_typeof(spec->'max') IS DISTINCT FROM 'number'
           OR pg_catalog.jsonb_typeof(spec->'default') IS DISTINCT FROM 'number' THEN
          RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the number setting ' || setting.key || ' of ' || who || ' needs a min, a max and a default';
        END IF;
        IF (spec->>'min')::numeric > (spec->>'max')::numeric THEN
          RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the setting ' || setting.key || ' of ' || who || ' has a smallest value above its largest';
        END IF;
        IF (spec->>'default')::numeric < (spec->>'min')::numeric OR (spec->>'default')::numeric > (spec->>'max')::numeric THEN
          RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the default of the setting ' || setting.key || ' of ' || who || ' is outside its range';
        END IF;
        IF spec ? 'step' THEN
          IF pg_catalog.jsonb_typeof(spec->'step') IS DISTINCT FROM 'number' OR (spec->>'step')::numeric <= 0 THEN
            RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the step of the setting ' || setting.key || ' of ' || who || ' must be a number above zero';
          END IF;
          IF (spec->>'min')::numeric % (spec->>'step')::numeric <> 0
             OR (spec->>'max')::numeric % (spec->>'step')::numeric <> 0
             OR (spec->>'default')::numeric % (spec->>'step')::numeric <> 0 THEN
            RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the min, max and default of the setting ' || setting.key || ' of ' || who || ' must each be a multiple of its step';
          END IF;
        END IF;
      ELSE
        IF pg_catalog.jsonb_typeof(spec->'choices') IS DISTINCT FROM 'array' THEN
          RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the choice setting ' || setting.key || ' of ' || who || ' needs 1 to 20 short text choices';
        END IF;
        IF pg_catalog.jsonb_array_length(spec->'choices') NOT BETWEEN 1 AND 20
           OR EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(spec->'choices') AS c(value)
                      WHERE pg_catalog.jsonb_typeof(c.value) <> 'string' OR pg_catalog.length(c.value #>> '{}') NOT BETWEEN 1 AND 40) THEN
          RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the choice setting ' || setting.key || ' of ' || who || ' needs 1 to 20 short text choices';
        END IF;
        IF pg_catalog.jsonb_typeof(spec->'default') IS DISTINCT FROM 'string'
           OR NOT ((spec->'choices') @> pg_catalog.jsonb_build_array(spec->'default')) THEN
          RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the default of the setting ' || setting.key || ' of ' || who || ' is not one of its choices';
        END IF;
      END IF;
    END LOOP;

    FOR placeholder IN SELECT m[1] FROM pg_catalog.regexp_matches(entry->>'label', '\{([^}]*)\}', 'g') AS m LOOP
      IF NOT (declared ? placeholder) THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the label of ' || who || ' uses {' || placeholder || '}, which is not one of its settings';
      END IF;
    END LOOP;

    IF coalesce(entry->>'returns', '') <> ALL (ARRAY['picture', 'reading', 'path', 'nothing']) THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'what ' || who || ' returns must be picture, reading, path or nothing';
    END IF;
    IF entry->>'returns' <> 'nothing' THEN
      IF pg_catalog.jsonb_typeof(entry->'within') IS DISTINCT FROM 'number' THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = who || ' returns something, so it needs the time it takes, in seconds';
      END IF;
      IF (entry->>'within')::numeric <= 0 OR (entry->>'within')::numeric > 3600 THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the time ' || who || ' takes must be from 1 to 3600 seconds';
      END IF;
    END IF;

    -- What a fresh reading must show for the action to have worked (Classify outcomes from post-action evidence).
    IF entry ? 'expect' THEN
      expected := entry->'expect';
      IF pg_catalog.jsonb_typeof(expected) <> 'object' THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'what ' || who || ' expects must be an object';
      END IF;
      IF (expected - 'reading' - 'becomes' - 'matches' - 'changes' - 'tolerance') <> '{}'::jsonb THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'what ' || who || ' expects may only name a reading, what it becomes, matches or that it changes, and a tolerance';
      END IF;
      IF pg_catalog.jsonb_typeof(expected->'reading') IS DISTINCT FROM 'string'
         OR NOT EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(NEW.capability_definitions) AS other(value)
                        WHERE pg_catalog.jsonb_typeof(other.value) = 'object'
                          AND other.value->>'name' = expected->>'reading' AND other.value->>'kind' = 'read') THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'what ' || who || ' expects must name a reading of the same model';
      END IF;
      IF (expected ? 'becomes')::int + (expected ? 'matches')::int + (expected ? 'changes')::int <> 1 THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'what ' || who || ' expects needs exactly one of what the reading becomes, what it matches, or that it changes';
      END IF;
      IF expected ? 'changes' AND expected->'changes' IS DISTINCT FROM 'true'::jsonb THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'what ' || who || ' expects can only say that the reading changes: true';
      END IF;
      IF expected ? 'tolerance' AND (expected ? 'changes' OR pg_catalog.jsonb_typeof(expected->'tolerance') IS DISTINCT FROM 'number'
                                     OR (expected->>'tolerance')::numeric < 0) THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the tolerance of what ' || who || ' expects must be a number of at least zero, beside becomes or matches';
      END IF;
      IF expected ? 'matches' AND (pg_catalog.jsonb_typeof(expected->'matches') IS DISTINCT FROM 'object'
                                   OR (SELECT count(*) FROM pg_catalog.jsonb_object_keys(expected->'matches')) NOT BETWEEN 1 AND 10
                                   OR EXISTS (SELECT 1 FROM pg_catalog.jsonb_object_keys(expected->'matches') AS f(key)
                                              WHERE f.key !~ '^[A-Za-z][A-Za-z0-9_]{0,39}$')) THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'what ' || who || ' expects its reading to match must name 1 to 10 fields';
      END IF;
      FOR wanted IN
        SELECT expected->'becomes' WHERE expected ? 'becomes'
        UNION ALL
        SELECT f.value FROM pg_catalog.jsonb_each(CASE WHEN expected ? 'matches' THEN expected->'matches' ELSE '{}'::jsonb END) AS f(key, value)
      LOOP
        IF pg_catalog.jsonb_typeof(wanted) NOT IN ('string', 'number', 'boolean') THEN
          RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the value ' || who || ' expects its reading to show must be text, a number, true or false, or a {setting}';
        END IF;
        IF pg_catalog.jsonb_typeof(wanted) = 'string' AND (wanted #>> '{}') ~ '[{}]' THEN
          IF (wanted #>> '{}') !~ '^\{[a-z][A-Za-z0-9]{0,29}\}$'
             OR NOT (declared ? pg_catalog.substr(wanted #>> '{}', 2, pg_catalog.length(wanted #>> '{}') - 2)) THEN
            RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'what ' || who || ' expects uses ' || (wanted #>> '{}') || ', which is not one of its settings';
          END IF;
        END IF;
      END LOOP;
      IF pg_catalog.jsonb_typeof(entry->'within') IS DISTINCT FROM 'number' THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = who || ' expects a reading, so it needs the time it takes, in seconds';
      END IF;
      IF (entry->>'within')::numeric <= 0 OR (entry->>'within')::numeric > 3600 THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the time ' || who || ' takes must be from 1 to 3600 seconds';
      END IF;
    END IF;

    -- The read capability whose Observation is what the action returns.
    IF entry ? 'answeredBy' AND (
         pg_catalog.jsonb_typeof(entry->'answeredBy') IS DISTINCT FROM 'string'
         OR NOT EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(NEW.capability_definitions) AS other(value)
                        WHERE pg_catalog.jsonb_typeof(other.value) = 'object'
                          AND other.value->>'name' = entry->>'answeredBy' AND other.value->>'kind' = 'read')) THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'what answers ' || who || ' must be a reading of the same model';
    END IF;
    IF entry ? 'answeredBy' AND entry->>'returns' = 'nothing' THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = who || ' returns nothing, so no reading answers it';
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;


-- ── The registry entries that can say what shows them ──────────────────────
-- Each Tapo control is shown by its answer reading taking the value the command asked for: the switch by the power
-- reading becoming its {power} word (on and off match a reading of true and false), the others by their reading
-- within 1 of the setting, the tolerance the Gateway's own check uses. Colour is judged by its hue.
UPDATE catalog.device_model AS model
SET capability_definitions = (
  SELECT jsonb_agg(CASE WHEN expectations.expect IS NULL THEN definition.value
                        ELSE jsonb_set(definition.value, '{action,expect}', expectations.expect) END
                   ORDER BY definition.position)
  FROM jsonb_array_elements(model.capability_definitions) WITH ORDINALITY AS definition(value, position)
  LEFT JOIN (VALUES
    ('tapo.action.switch', '{"reading":"tapo.reading.power","becomes":"{power}"}'::jsonb),
    ('tapo.action.set-brightness', '{"reading":"tapo.reading.brightness","becomes":"{brightness}","tolerance":1}'::jsonb),
    ('tapo.action.set-white-temperature', '{"reading":"tapo.reading.white-temperature","becomes":"{kelvin}","tolerance":1}'::jsonb),
    ('tapo.action.set-colour', '{"reading":"tapo.reading.hue","becomes":"{hue}","tolerance":1}'::jsonb)
  ) AS expectations (name, expect) ON expectations.name = definition.value->>'name' AND definition.value ? 'action')
WHERE model.slug IN ('tapo-l530e', 'tapo-p105');

-- The Roomba's run returns its path: a fresh path reading answers it, and no other reading of the robot does.
UPDATE catalog.device_model AS model
SET capability_definitions = (
  SELECT jsonb_agg(CASE WHEN definition.value->>'name' = 'local.action.bounded-start-stop' AND definition.value ? 'action'
                        THEN jsonb_set(definition.value, '{action,answeredBy}', '"local.telemetry.robot-path"'::jsonb)
                        ELSE definition.value END
                   ORDER BY definition.position)
  FROM jsonb_array_elements(model.capability_definitions) WITH ORDINALITY AS definition(value, position))
WHERE model.slug = 'irobot-roomba-960';

-- ── Settling an outcome, once ───────────────────────────────────────────────
-- The character agent stores the classifier's outcome for a finished action, with its reason and the
-- Observations it cites, written like app.record_action_result: only the character agent, the action's own World,
-- the action finished, the outcome one of the three, the cited Observations its own device's in the same World.
-- The first settlement stays: a second one returns false and changes nothing (it does not raise, so the caller's
-- transaction stays usable). True when this call settled it.
-- An owner's Try it is tested by its settled outcome, as app.finish_device_action tests it by the outcome at finish.
CREATE FUNCTION app.settle_action_outcome(target_action_id uuid, given_outcome text, given_reason text,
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
  IF settled.requested_by = 'owner' AND given_outcome <> 'inconclusive' AND settled.outcome IS DISTINCT FROM given_outcome THEN
    UPDATE app.provider_capability
    SET status = CASE WHEN given_outcome = 'successful' THEN 'available' ELSE 'unavailable' END,
        behavior_checked = 'Tried from the device card',
        observed_result = pg_catalog.left(pg_catalog.btrim(given_reason), 500),
        updated_at = now()
    WHERE id = settled.capability_id;
  END IF;
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION app.settle_action_outcome(uuid, text, text, uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.settle_action_outcome(uuid, text, text, uuid[]) TO dead_reckoning_runtime;

-- Down Migration

DROP FUNCTION app.settle_action_outcome(uuid, text, text, uuid[]);

-- The entries lose what this migration gave them (before the 060 check comes back, which would not refuse them).
UPDATE catalog.device_model AS model
SET capability_definitions = (
  SELECT jsonb_agg(CASE WHEN definition.value ? 'action'
                        THEN jsonb_set(definition.value, '{action}', (definition.value->'action') - 'expect' - 'answeredBy')
                        ELSE definition.value END
                   ORDER BY definition.position)
  FROM jsonb_array_elements(model.capability_definitions) WITH ORDINALITY AS definition(value, position))
WHERE model.slug IN ('tapo-l530e', 'tapo-p105', 'irobot-roomba-960');

-- catalog.check_action_entries() exactly as 1762100000060 has it. A model saved with an `expect` keeps the key,
-- which the 060 check ignores.
CREATE OR REPLACE FUNCTION catalog.check_action_entries()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, catalog
AS $$
DECLARE
  definition jsonb;
  entry jsonb;
  who text;
  declared jsonb;
  setting record;
  spec jsonb;
  placeholder text;
BEGIN
  FOR definition IN SELECT element.value FROM pg_catalog.jsonb_array_elements(NEW.capability_definitions) AS element(value) LOOP
    CONTINUE WHEN pg_catalog.jsonb_typeof(definition) IS DISTINCT FROM 'object' OR NOT (definition ? 'action');
    entry := definition->'action';
    who := coalesce(definition->>'name', 'a capability');

    IF definition->>'kind' IS DISTINCT FROM 'physical_action' THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = who || ' is not a physical action, so it cannot have an action entry';
    END IF;
    IF pg_catalog.jsonb_typeof(entry) <> 'object' THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the action entry of ' || who || ' must be an object';
    END IF;
    IF pg_catalog.jsonb_typeof(entry->'label') IS DISTINCT FROM 'string' OR pg_catalog.btrim(entry->>'label') = '' THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the action entry of ' || who || ' needs a label';
    END IF;
    IF entry ? 'does' AND pg_catalog.jsonb_typeof(entry->'does') <> 'string' THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'what ' || who || ' does must be text';
    END IF;
    IF pg_catalog.jsonb_typeof(entry->'do') IS DISTINCT FROM 'string' OR (entry->>'do') !~ '^[a-z][a-z0-9-]{0,39}$' THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the verb of ' || who || ' must be a short lowercase name';
    END IF;

    declared := coalesce(entry->'settings', '{}'::jsonb);
    IF pg_catalog.jsonb_typeof(declared) <> 'object' THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the settings of ' || who || ' must be an object';
    END IF;
    FOR setting IN SELECT s.key, s.value FROM pg_catalog.jsonb_each(declared) AS s(key, value) LOOP
      spec := setting.value;
      IF setting.key !~ '^[a-z][A-Za-z0-9]{0,29}$' OR setting.key = 'action' THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the setting name ' || setting.key || ' of ' || who || ' is not allowed';
      END IF;
      IF pg_catalog.jsonb_typeof(spec) <> 'object' OR coalesce(spec->>'type', '') <> ALL (ARRAY['number', 'choice']) THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the setting ' || setting.key || ' of ' || who || ' needs a type of number or choice';
      END IF;
      IF spec ? 'label' AND pg_catalog.jsonb_typeof(spec->'label') <> 'string' THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the label of the setting ' || setting.key || ' of ' || who || ' must be text';
      END IF;
      IF spec ? 'unit' AND pg_catalog.jsonb_typeof(spec->'unit') <> 'string' THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the unit of the setting ' || setting.key || ' of ' || who || ' must be text';
      END IF;
      IF spec->>'type' = 'number' THEN
        IF pg_catalog.jsonb_typeof(spec->'min') IS DISTINCT FROM 'number'
           OR pg_catalog.jsonb_typeof(spec->'max') IS DISTINCT FROM 'number'
           OR pg_catalog.jsonb_typeof(spec->'default') IS DISTINCT FROM 'number' THEN
          RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the number setting ' || setting.key || ' of ' || who || ' needs a min, a max and a default';
        END IF;
        IF (spec->>'min')::numeric > (spec->>'max')::numeric THEN
          RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the setting ' || setting.key || ' of ' || who || ' has a smallest value above its largest';
        END IF;
        IF (spec->>'default')::numeric < (spec->>'min')::numeric OR (spec->>'default')::numeric > (spec->>'max')::numeric THEN
          RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the default of the setting ' || setting.key || ' of ' || who || ' is outside its range';
        END IF;
        IF spec ? 'step' THEN
          IF pg_catalog.jsonb_typeof(spec->'step') IS DISTINCT FROM 'number' OR (spec->>'step')::numeric <= 0 THEN
            RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the step of the setting ' || setting.key || ' of ' || who || ' must be a number above zero';
          END IF;
          IF (spec->>'min')::numeric % (spec->>'step')::numeric <> 0
             OR (spec->>'max')::numeric % (spec->>'step')::numeric <> 0
             OR (spec->>'default')::numeric % (spec->>'step')::numeric <> 0 THEN
            RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the min, max and default of the setting ' || setting.key || ' of ' || who || ' must each be a multiple of its step';
          END IF;
        END IF;
      ELSE
        IF pg_catalog.jsonb_typeof(spec->'choices') IS DISTINCT FROM 'array' THEN
          RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the choice setting ' || setting.key || ' of ' || who || ' needs 1 to 20 short text choices';
        END IF;
        IF pg_catalog.jsonb_array_length(spec->'choices') NOT BETWEEN 1 AND 20
           OR EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(spec->'choices') AS c(value)
                      WHERE pg_catalog.jsonb_typeof(c.value) <> 'string' OR pg_catalog.length(c.value #>> '{}') NOT BETWEEN 1 AND 40) THEN
          RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the choice setting ' || setting.key || ' of ' || who || ' needs 1 to 20 short text choices';
        END IF;
        IF pg_catalog.jsonb_typeof(spec->'default') IS DISTINCT FROM 'string'
           OR NOT ((spec->'choices') @> pg_catalog.jsonb_build_array(spec->'default')) THEN
          RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the default of the setting ' || setting.key || ' of ' || who || ' is not one of its choices';
        END IF;
      END IF;
    END LOOP;

    FOR placeholder IN SELECT m[1] FROM pg_catalog.regexp_matches(entry->>'label', '\{([^}]*)\}', 'g') AS m LOOP
      IF NOT (declared ? placeholder) THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the label of ' || who || ' uses {' || placeholder || '}, which is not one of its settings';
      END IF;
    END LOOP;

    IF coalesce(entry->>'returns', '') <> ALL (ARRAY['picture', 'reading', 'path', 'nothing']) THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'what ' || who || ' returns must be picture, reading, path or nothing';
    END IF;
    IF entry->>'returns' <> 'nothing' THEN
      IF pg_catalog.jsonb_typeof(entry->'within') IS DISTINCT FROM 'number' THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = who || ' returns something, so it needs the time it takes, in seconds';
      END IF;
      IF (entry->>'within')::numeric <= 0 OR (entry->>'within')::numeric > 3600 THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the time ' || who || ' takes must be from 1 to 3600 seconds';
      END IF;
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;

ALTER TABLE app.action_record DROP COLUMN outcome_reason;
