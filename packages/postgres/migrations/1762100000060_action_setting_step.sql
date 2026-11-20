-- Up Migration

-- V2 Mates choose to move: an optional "step" on a number setting. The registry check refuses a step that
-- is not above zero, and a min, max or default that is not a multiple of it; app.action_command refuses a
-- value that is not a multiple of it, with a sentence, as it refuses one out of range. The run's seconds
-- get a step of 1. Added after the spec was written, at the owner's request.
--
-- Functions replaced, each as a copy of its latest form with the stated change only:
--   catalog.check_action_entries()   1762100000059  (the step rules)
--   app.action_command(jsonb, jsonb) 1762100000059  (the step rule)
-- No row-level security policy or grant is created, changed or dropped.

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

CREATE OR REPLACE FUNCTION app.action_command(definition jsonb, requested jsonb)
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
      IF setting.spec ? 'step' AND (picked #>> '{}')::numeric % (setting.spec->>'step')::numeric <> 0 THEN
        RAISE EXCEPTION USING ERRCODE = '22023',
          MESSAGE = format('%s must be a multiple of %s (it was %s)', setting.key, setting.spec->>'step', left(picked #>> '{}', 40));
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

UPDATE catalog.device_model AS model
SET capability_definitions = (
  SELECT jsonb_agg(CASE WHEN definition.value->>'name' = 'local.action.bounded-start-stop'
                        THEN jsonb_set(definition.value, '{action,settings,seconds,step}', '1'::jsonb)
                        ELSE definition.value END
                   ORDER BY definition.position)
  FROM jsonb_array_elements(model.capability_definitions) WITH ORDINALITY AS definition(value, position))
WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(model.capability_definitions) AS listed(value)
              WHERE listed.value->>'name' = 'local.action.bounded-start-stop' AND listed.value#>'{action,settings,seconds}' IS NOT NULL);

-- The camera's action is named as the others are ("playing its sound", "going back to the dock"), so the Channel
-- reads "Taking a picture didn't go ahead." Migration 059 gave it "take a picture".
UPDATE catalog.device_model AS model
SET capability_definitions = (
  SELECT jsonb_agg(CASE WHEN definition.value->>'name' = 'pi.camera.take-picture'
                        THEN jsonb_set(definition.value, '{action,label}', '"taking a picture"'::jsonb)
                        ELSE definition.value END
                   ORDER BY definition.position)
  FROM jsonb_array_elements(model.capability_definitions) WITH ORDINALITY AS definition(value, position))
WHERE slug = 'raspberry-pi-camera';

-- Down Migration

UPDATE catalog.device_model AS model
SET capability_definitions = (
  SELECT jsonb_agg(CASE WHEN definition.value->>'name' = 'pi.camera.take-picture'
                        THEN jsonb_set(definition.value, '{action,label}', '"take a picture"'::jsonb)
                        ELSE definition.value END
                   ORDER BY definition.position)
  FROM jsonb_array_elements(model.capability_definitions) WITH ORDINALITY AS definition(value, position))
WHERE slug = 'raspberry-pi-camera';

UPDATE catalog.device_model AS model
SET capability_definitions = (
  SELECT jsonb_agg(CASE WHEN definition.value->>'name' = 'local.action.bounded-start-stop'
                              AND definition.value#>'{action,settings,seconds}' IS NOT NULL
                        THEN definition.value #- '{action,settings,seconds,step}'
                        ELSE definition.value END
                   ORDER BY definition.position)
  FROM jsonb_array_elements(model.capability_definitions) WITH ORDINALITY AS definition(value, position))
WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(model.capability_definitions) AS listed(value)
              WHERE listed.value->>'name' = 'local.action.bounded-start-stop');

-- The two functions as 1762100000059 had them.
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

CREATE OR REPLACE FUNCTION app.action_command(definition jsonb, requested jsonb)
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
