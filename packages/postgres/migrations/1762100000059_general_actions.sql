-- Up Migration

-- V2 Mates choose to move, group 1: the database.
--
-- A physical action's registry definition gains an optional `action` object (its Action_Entry): a label,
-- what it does, its settings, what it returns, and the verb a board runs. The database checks a
-- proposal's settings against that entry, stores the command from it, links a result Observation to
-- the action it answers, and lets the worker know when an action has finished.
--
-- Functions read first, and the migration each one's latest form came from:
--   app.bounded_command(text, jsonb)            1762100000057  (replaced: the registry entry first, the three
--                                                               hard-coded Roomba branches removed, the Tuya
--                                                               branches after it unchanged; earlier 022, 019)
--   app.try_device_action(uuid, uuid, text, jsonb)
--                                               1762100000057  (read, not changed: it calls app.bounded_command,
--                                                               and an invalid setting is 22023 already)
--   app.propose_device_action(... 14 arguments) 1762100000057  (read, not changed, for the same reason;
--                                                               earlier 042, 035, 030, 022, 021, 020)
--   app.claim_device_action()                   1762100000035  (read, not changed)
--   app.finish_device_action(...)               1762100000019  (read, not changed)
--   app.record_look_again(uuid, uuid)           1762100000042  (read: app.record_action_result copies its pattern)
--   catalog.check_gateway_ways()                1762100000057  (read, not changed: the new check is its own trigger)
--
-- No row-level security policy is created, changed or dropped, and no grant is added on a table.

-- ── The registry check for an Action_Entry ──────────────────────────────────
-- Runs on catalog.device_model.capability_definitions only. A definition with no `action` passes.
CREATE FUNCTION catalog.check_action_entries()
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

REVOKE ALL ON FUNCTION catalog.check_action_entries() FROM PUBLIC;

CREATE TRIGGER device_model_action_entries
  BEFORE INSERT OR UPDATE OF capability_definitions ON catalog.device_model
  FOR EACH ROW EXECUTE FUNCTION catalog.check_action_entries();

-- ── Checking settings and building the command ──────────────────────────────
-- Given an entry (a definition's `action` object) and the requested values, returns
-- {"action": <do>, <setting>: <value>, ...} with every setting present (the default where none was given),
-- or raises 22023 with a sentence that says which setting was wrong and what the entry allows.
-- A null value counts as not given, as a null duration did before.
CREATE FUNCTION app.action_command(definition jsonb, requested jsonb)
RETURNS jsonb
LANGUAGE plpgsql
IMMUTABLE
SET search_path = pg_catalog
AS $$
DECLARE
  given jsonb := CASE WHEN requested IS NULL OR jsonb_typeof(requested) = 'null' THEN '{}'::jsonb ELSE requested END;
  declared jsonb := coalesce(definition->'settings', '{}'::jsonb);
  given_name text;
  setting record;
  picked jsonb;
  stored jsonb := '{}'::jsonb;
BEGIN
  IF jsonb_typeof(given) <> 'object' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'the settings must be names with values';
  END IF;
  FOR given_name IN SELECT jsonb_object_keys(given) LOOP
    IF NOT (declared ? given_name) THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = format('this action has no setting called %s', left(given_name, 40));
    END IF;
  END LOOP;
  FOR setting IN SELECT s.key, s.value AS spec FROM jsonb_each(declared) AS s(key, value) LOOP
    picked := given->setting.key;
    IF picked IS NULL OR jsonb_typeof(picked) = 'null' THEN
      picked := setting.spec->'default';
    ELSIF setting.spec->>'type' = 'number' THEN
      IF jsonb_typeof(picked) <> 'number'
         OR (picked #>> '{}')::numeric < (setting.spec->>'min')::numeric
         OR (picked #>> '{}')::numeric > (setting.spec->>'max')::numeric THEN
        RAISE EXCEPTION USING ERRCODE = '22023',
          MESSAGE = format('%s must be a number from %s to %s (it was %s)', setting.key,
                           setting.spec->>'min', setting.spec->>'max', left(picked #>> '{}', 40));
      END IF;
    ELSIF NOT ((setting.spec->'choices') @> jsonb_build_array(picked)) THEN
      RAISE EXCEPTION USING ERRCODE = '22023',
        MESSAGE = format('%s isn''t one of: %s', setting.key,
                         (SELECT string_agg(c.value #>> '{}', ', ' ORDER BY c.position)
                          FROM jsonb_array_elements(setting.spec->'choices') WITH ORDINALITY AS c(value, position)));
    END IF;
    stored := stored || jsonb_build_object(setting.key, picked);
  END LOOP;
  -- The verb goes last so no setting can replace it.
  RETURN stored || jsonb_build_object('action', definition->>'do');
END;
$$;

REVOKE ALL ON FUNCTION app.action_command(jsonb, jsonb) FROM PUBLIC;

-- The registry's entry for a capability first, found by name as the Tuya command is; the Tuya
-- branches after it are as they were.
CREATE OR REPLACE FUNCTION app.bounded_command(capability_name text, requested jsonb)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, catalog
AS $$
  SELECT coalesce(
    (SELECT app.action_command(found.entry, requested)
     FROM (SELECT definition.value->'action' AS entry
           FROM catalog.device_model AS model
           CROSS JOIN LATERAL jsonb_array_elements(model.capability_definitions) AS definition(value)
           WHERE definition.value->>'name' = capability_name AND jsonb_typeof(definition.value->'action'->'do') = 'string'
           ORDER BY model.slug
           LIMIT 1) AS found),
    (SELECT jsonb_build_object('action', 'tuya-command', 'code', definition.value#>>'{command,code}',
                               'value', definition.value#>'{command,value}')
     FROM catalog.device_model AS model
     CROSS JOIN LATERAL jsonb_array_elements(model.capability_definitions) AS definition(value)
     WHERE definition.value->>'name' = capability_name AND jsonb_typeof(definition.value->'command') = 'object'
     ORDER BY model.slug
     LIMIT 1),
    (SELECT jsonb_build_object('action', 'tuya-operation', 'operation', catalog.mapped_operation(model.connections, capability_name))
     FROM catalog.device_model AS model
     WHERE catalog.mapped_operation(model.connections, capability_name) IS NOT NULL
     ORDER BY model.slug
     LIMIT 1))
$$;

-- ── The Roomba's three actions move onto entries ────────────────────────────
-- Every model that lists one of these three names gets its entry (the Braava lists the run). The commands
-- stored are the ones the removed branches built: {"action":"bounded-run","seconds":45}, {"action":"find"},
-- {"action":"dock"}.
UPDATE catalog.device_model AS model
SET capability_definitions = (
  SELECT jsonb_agg(CASE WHEN entries.name IS NULL THEN definition.value
                        ELSE definition.value || jsonb_build_object('action', entries.entry) END
                   ORDER BY definition.position)
  FROM jsonb_array_elements(model.capability_definitions) WITH ORDINALITY AS definition(value, position)
  LEFT JOIN (VALUES
    ('local.action.bounded-start-stop', $entry${
      "label": "a {seconds}-second run, then back to the dock",
      "does": "Starts cleaning, stops after the number of seconds, then goes back to the dock.",
      "do": "bounded-run",
      "settings": {"seconds": {"type": "number", "label": "How long", "unit": "seconds", "min": 10, "max": 120, "default": 45}},
      "returns": "path",
      "within": 240
    }$entry$::jsonb),
    ('local.action.find', $entry${
      "label": "playing its sound",
      "does": "Plays its sound so it can be found (only off the dock).",
      "do": "find",
      "settings": {},
      "returns": "nothing"
    }$entry$::jsonb),
    ('local.action.dock', $entry${
      "label": "going back to the dock",
      "does": "Stops and goes back to the dock.",
      "do": "dock",
      "settings": {},
      "returns": "nothing"
    }$entry$::jsonb)
  ) AS entries (name, entry) ON entries.name = definition.value->>'name')
WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(model.capability_definitions) AS listed(value)
              WHERE listed.value->>'name' IN ('local.action.bounded-start-stop', 'local.action.find', 'local.action.dock'));

-- ── The camera can take a picture when asked ────────────────────────────────
UPDATE catalog.device_model SET capability_definitions = capability_definitions || $$[
  {"name":"pi.camera.take-picture","kind":"physical_action","summary":"Take a picture now.",
   "action":{"label":"take a picture","does":"Takes one still from the board's camera when asked and sends it.",
             "do":"take-picture","settings":{},"returns":"picture","within":30}}
]$$::jsonb WHERE slug = 'raspberry-pi-camera';

-- backfill: begin
-- Devices that already have the camera, as the device or as a part, get the action, untested.
INSERT INTO app.provider_capability (organization_id, environment_id, provider_id, name, kind, status)
SELECT d.organization_id, d.environment_id, d.provider_id, 'pi.camera.take-picture', 'physical_action', 'unverified'
FROM app.installed_device AS d
JOIN app.provider AS p ON p.organization_id = d.organization_id AND p.environment_id = d.environment_id
                      AND p.id = d.provider_id AND p.removed_at IS NULL
JOIN catalog.device_model AS camera ON camera.slug = 'raspberry-pi-camera'
WHERE d.device_model_id = camera.id
   OR EXISTS (SELECT 1 FROM app.installed_device_part AS part
              WHERE part.provider_id = d.provider_id AND part.device_model_id = camera.id)
ON CONFLICT (organization_id, environment_id, provider_id, name) DO NOTHING;
-- backfill: end

-- ── Linking a result to the action it answers ───────────────────────────────
ALTER TABLE app.action_record
  ADD COLUMN result_observation_id uuid REFERENCES app.observation (id);

COMMENT ON COLUMN app.action_record.result_observation_id IS
  'The Observation from the acting device that answered this action (its fact.answersAction), once linked.';

-- The character agent links an Observation that names an action. Only the action's own device's
-- Observation, in the action's own World, on an action already claimed or finished; the first link
-- stays. Anything else raises and the Observation is an ordinary reading.
CREATE FUNCTION app.record_action_result(target_action_id uuid, target_observation_id uuid)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  linked app.action_record%ROWTYPE;
BEGIN
  IF NOT (app.current_principal_type() = 'background_agent' AND app.operation_is('character_write')) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'only the character agent links a result to its action';
  END IF;
  SELECT * INTO linked FROM app.action_record WHERE id = target_action_id;
  IF NOT FOUND OR NOT app.principal_has_environment_scope(linked.organization_id, linked.environment_id) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'no such action in this World';
  END IF;
  IF linked.command_status = 'not_claimed' THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'that action has not been picked up yet';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app.observation WHERE id = target_observation_id
                 AND organization_id = linked.organization_id AND environment_id = linked.environment_id
                 AND provider_id = linked.provider_id) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'no such result from this action''s device';
  END IF;
  UPDATE app.action_record SET result_observation_id = target_observation_id, updated_at = now(), version = version + 1
  WHERE id = linked.id AND result_observation_id IS NULL;
END;
$$;

REVOKE ALL ON FUNCTION app.record_action_result(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.record_action_result(uuid, uuid) TO dead_reckoning_runtime;

-- ── The worker's new kind of job ────────────────────────────────────────────
ALTER TABLE app.pending_work DROP CONSTRAINT pending_work_kind_check;
ALTER TABLE app.pending_work ADD CONSTRAINT pending_work_kind_check
  CHECK (kind IN ('observation', 'mate_turn', 'director_turn', 'heartbeat', 'investigation_step', 'diary', 'wrap_up', 'consolidate', 'perceive', 'action_outcome'));

-- Down Migration

DROP TRIGGER device_model_action_entries ON catalog.device_model;

DELETE FROM app.pending_work WHERE kind = 'action_outcome';
ALTER TABLE app.pending_work DROP CONSTRAINT pending_work_kind_check;
ALTER TABLE app.pending_work ADD CONSTRAINT pending_work_kind_check
  CHECK (kind IN ('observation', 'mate_turn', 'director_turn', 'heartbeat', 'investigation_step', 'diary', 'wrap_up', 'consolidate', 'perceive'));

DROP FUNCTION app.record_action_result(uuid, uuid);
ALTER TABLE app.action_record DROP COLUMN result_observation_id;

-- The take-a-picture capability goes from every device (kept as a removed row so an action that used it stays whole)
-- and from the camera's definition; the three Roomba definitions lose their entry.
UPDATE app.provider_capability SET removed_at = now(), updated_at = now()
WHERE name = 'pi.camera.take-picture' AND removed_at IS NULL;

UPDATE catalog.device_model AS model
SET capability_definitions = coalesce((
  SELECT jsonb_agg(definition.value ORDER BY definition.position)
  FROM jsonb_array_elements(model.capability_definitions) WITH ORDINALITY AS definition(value, position)
  WHERE definition.value->>'name' <> 'pi.camera.take-picture'), '[]'::jsonb)
WHERE slug = 'raspberry-pi-camera';

UPDATE catalog.device_model AS model
SET capability_definitions = (
  SELECT jsonb_agg(CASE WHEN definition.value->>'name' IN ('local.action.bounded-start-stop', 'local.action.find', 'local.action.dock')
                        THEN definition.value - 'action' ELSE definition.value END
                   ORDER BY definition.position)
  FROM jsonb_array_elements(model.capability_definitions) WITH ORDINALITY AS definition(value, position))
WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(model.capability_definitions) AS listed(value)
              WHERE listed.value->>'name' IN ('local.action.bounded-start-stop', 'local.action.find', 'local.action.dock'));

-- app.bounded_command as 1762100000057 had it.
CREATE OR REPLACE FUNCTION app.bounded_command(capability_name text, requested jsonb)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, catalog
AS $$
  SELECT CASE capability_name
    WHEN 'local.action.bounded-start-stop' THEN jsonb_build_object(
      'action', 'bounded-run',
      -- A short run: at least 10 seconds, at most 2 minutes, then home.
      'seconds', least(120, greatest(10, coalesce((requested->>'seconds')::int, 45))))
    WHEN 'local.action.find' THEN jsonb_build_object('action', 'find')
    WHEN 'local.action.dock' THEN jsonb_build_object('action', 'dock')
    -- Any other name: the registry's one command for it, or its fixed operation. Request values are ignored.
    ELSE coalesce(
      (SELECT jsonb_build_object('action', 'tuya-command', 'code', definition.value#>>'{command,code}',
                                 'value', definition.value#>'{command,value}')
       FROM catalog.device_model AS model
       CROSS JOIN LATERAL jsonb_array_elements(model.capability_definitions) AS definition(value)
       WHERE definition.value->>'name' = capability_name AND jsonb_typeof(definition.value->'command') = 'object'
       ORDER BY model.slug
       LIMIT 1),
      (SELECT jsonb_build_object('action', 'tuya-operation', 'operation', catalog.mapped_operation(model.connections, capability_name))
       FROM catalog.device_model AS model
       WHERE catalog.mapped_operation(model.connections, capability_name) IS NOT NULL
       ORDER BY model.slug
       LIMIT 1))
  END
$$;

DROP FUNCTION app.action_command(jsonb, jsonb);
DROP FUNCTION catalog.check_action_entries();
