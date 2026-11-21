-- Up Migration

-- Steer gateway cameras, group 2: the database.
--
-- A camera reached through a Gateway that can pan and tilt gets two actions and a reading: a Look turns it to a
-- view the owner saved, a Free_Look to a pan and tilt inside the range the owner set, and its position is a
-- reading. Views and ranges are per device, kept in two new tables written only by definer functions, and a
-- trigger on app.action_record resolves a view and checks a range wherever an action is stored.
--
-- Numbered 072: 071 is Classify outcomes from post-action evidence's, on which this story builds.
--
-- Functions read first, and the migration each one's latest form came from:
--   catalog.check_gateway_ways()              1762100000068  (read, not changed: the new rule, a way that maps
--                                                             pan-tilt or free-pan-tilt must map position, is
--                                                             its own trigger, catalog.check_pan_tilt_ways(),
--                                                             as 059, 062 and 066 added theirs)
--   catalog.check_action_entries()            1762100000071  (replaced: a copy with the `view` setting type, the
--                                                             `ownerRange` flag, and the fields a view fills
--                                                             allowed as `expect` placeholders; nothing else changed)
--   app.action_command(jsonb, jsonb)          1762100000060  (replaced: a copy with the `view` branch; first 059)
--   app.list_gateway_devices(bytea)           1762100000057  (replaced: a copy with `views` and `ranges` added)
--   app.set_capability_switch(...)            1762100000057  (read, not changed: the views and range functions
--                                                             make the same check of who may)
--   app.try_device_action, app.propose_device_action
--                                             1762100000057  (read, not changed: both set command and
--                                                             stopping_condition from app.bounded_command before
--                                                             the insert, and only a movement proposal hashes its
--                                                             command, so the trigger may add the view's fields)
--   app.apply_device_checks(...)              1762100000063  (read, not changed: a Gateway's passing check of a
--                                                             physical action records its text only)
--   app.claim_device_action()                 1762100000035  (replaced: a copy with one step before the claim, which
--                                                             closes unsent a waiting action outside the owner's
--                                                             range set now; nothing else changed)
--
-- Two tables are created, each with row-level security enabled and forced, one select policy for the World's
-- members (written like app.social_account's in 070) and a select grant to the runtime role. No other policy is
-- created, changed or dropped, and no other grant is added on a table.

-- ── The camera protocol can turn a camera ──────────────────────────────────
-- Version 1 stays, with features added, so an older Gateway keeps its cameras' stills and motion.
UPDATE catalog.connection_protocol SET
  features = features
    || $${"pan-tilt": {"kind": "action", "summary": "Turn to one of the views the owner saved, take a still, hold, then turn back."},
          "free-pan-tilt": {"kind": "action", "summary": "Turn to a pan and tilt given as numbers, inside the owner's range, then the same."},
          "position": {"kind": "reading", "summary": "Where the camera points: its pan and tilt."}}$$::jsonb,
  settings = settings
    || $${"positionSeconds": {"label": "Seconds between reads of where it points", "unit": "seconds", "min": 10, "max": 3600, "default": 60},
          "routinePositionMinutes": {"label": "Minutes between routine position readings", "unit": "minutes", "min": 15, "max": 1440, "default": 120},
          "moveSeconds": {"label": "Longest a move may take", "unit": "seconds", "min": 2, "max": 30, "default": 15},
          "settleSeconds": {"label": "Seconds after a move with no motion reported", "unit": "seconds", "min": 1, "max": 30, "default": 5},
          "holdSeconds": {"label": "Longest a look may hold", "unit": "seconds", "min": 5, "max": 600, "default": 120}}$$::jsonb
WHERE slug = 'rtsp-onvif';

-- ── A camera that turns must say where it points ───────────────────────────
-- A move whose position cannot be read back cannot be judged (Requirement 1.8).
CREATE FUNCTION catalog.check_pan_tilt_ways()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, catalog
AS $$
DECLARE
  way jsonb;
BEGIN
  FOR way IN SELECT element.value FROM pg_catalog.jsonb_array_elements(NEW.connections) AS element(value) LOOP
    CONTINUE WHEN pg_catalog.jsonb_typeof(way) IS DISTINCT FROM 'object' OR way->>'protocol' IS DISTINCT FROM 'rtsp-onvif'
      OR pg_catalog.jsonb_typeof(way->'features') IS DISTINCT FROM 'object';
    IF ((way->'features') ? 'pan-tilt' OR (way->'features') ? 'free-pan-tilt') AND NOT ((way->'features') ? 'position') THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'a camera that maps pan-tilt or free-pan-tilt must also map position, so a move can be read back';
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;

CREATE TRIGGER device_model_pan_tilt_ways
BEFORE INSERT OR UPDATE OF connections ON catalog.device_model
FOR EACH ROW EXECUTE FUNCTION catalog.check_pan_tilt_ways();

-- ── The registry check for an Action_Entry, with views and owner ranges ────
-- A copy of 1762100000071's, with: a setting of "type": "view" (label only; its choices are the device's
-- Saved_Views), at most one per entry, and no setting called pan, tilt or preset beside it, since the view fills
-- those; "ownerRange": true or false, on a number setting only; and pan, tilt and preset allowed as `expect`
-- placeholders when the entry has a view.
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
  views integer;
  filled text[];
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
      IF pg_catalog.jsonb_typeof(spec) <> 'object' OR coalesce(spec->>'type', '') <> ALL (ARRAY['number', 'choice', 'view']) THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the setting ' || setting.key || ' of ' || who || ' needs a type of number, choice or view';
      END IF;
      -- Steer gateway cameras: only a number setting may be limited by the owner, per device.
      IF spec ? 'ownerRange' AND (spec->>'type' <> 'number' OR pg_catalog.jsonb_typeof(spec->'ownerRange') IS DISTINCT FROM 'boolean') THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'only a number setting can be limited by the owner, with true or false: ' || setting.key || ' of ' || who;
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
      ELSIF spec->>'type' = 'view' THEN
        -- Steer gateway cameras: the choices are the device's own Saved_Views, so it has no choices and no default.
        IF (spec - 'type' - 'label') <> '{}'::jsonb THEN
          RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the view setting ' || setting.key || ' of ' || who || ' takes only a label: its choices are the device''s saved views';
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

    -- Steer gateway cameras: at most one view setting, and the command fields it fills are not settings of their own.
    SELECT count(*) INTO views FROM pg_catalog.jsonb_each(declared) AS s(key, value) WHERE s.value->>'type' = 'view';
    IF views > 1 THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = who || ' may have only one view setting';
    END IF;
    IF views = 1 AND (declared ? 'pan' OR declared ? 'tilt' OR declared ? 'preset') THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'a view fills pan, tilt and preset, so ' || who || ' cannot also have a setting by one of those names';
    END IF;
    filled := CASE WHEN views = 1 THEN ARRAY['pan', 'tilt', 'preset'] ELSE ARRAY[]::text[] END;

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
             OR NOT (declared ? pg_catalog.substr(wanted #>> '{}', 2, pg_catalog.length(wanted #>> '{}') - 2)
                     OR pg_catalog.substr(wanted #>> '{}', 2, pg_catalog.length(wanted #>> '{}') - 2) = ANY (filled)) THEN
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

-- ── A view setting is named, and stored as given ───────────────────────────
-- A copy of 1762100000060's app.action_command, with the `view` branch.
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
    -- Steer gateway cameras: a view is named; which views a device has is checked where the action is stored
    -- (app.resolve_device_settings), since this function knows nothing of the device.
    IF setting.spec->>'type' = 'view' THEN
      IF picked IS NULL OR jsonb_typeof(picked) = 'null' THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = format('say which view %s is', setting.key);
      END IF;
      IF jsonb_typeof(picked) <> 'string' OR length(btrim(picked #>> '{}')) NOT BETWEEN 1 AND 40 THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = format('%s must be the name of a saved view', setting.key);
      END IF;
      stored := stored || jsonb_build_object(setting.key, btrim(picked #>> '{}'));
      CONTINUE;
    END IF;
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

-- ── Saved views and owner ranges ───────────────────────────────────────────
-- A Saved_View is a named position of one device, saved by the owner from a still that carries a position, or
-- taken from one of the camera's own presets. Animates never writes a preset: removing a view taken from one only
-- marks it removed here, so a later check does not bring it back, and the preset stays on the camera.
CREATE TABLE app.device_view (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  provider_id uuid NOT NULL,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 40 AND name = btrim(name)),
  pan numeric NOT NULL CHECK (pan BETWEEN -1 AND 1),
  tilt numeric NOT NULL CHECK (tilt BETWEEN -1 AND 1),
  source text NOT NULL CHECK (source IN ('still', 'camera_preset')),
  preset_token text CHECK (preset_token IS NULL OR length(preset_token) BETWEEN 1 AND 64),
  preset_name text CHECK (preset_name IS NULL OR length(preset_name) <= 80),
  still_observation_id uuid,
  still_media_id uuid,
  saved_by uuid,
  removed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((source = 'camera_preset') = (preset_token IS NOT NULL)),
  FOREIGN KEY (organization_id, environment_id, provider_id) REFERENCES app.provider (organization_id, environment_id, id),
  FOREIGN KEY (organization_id, environment_id, still_observation_id) REFERENCES app.observation (organization_id, environment_id, id)
);
CREATE UNIQUE INDEX device_view_name ON app.device_view (provider_id, lower(name)) WHERE removed_at IS NULL;
CREATE UNIQUE INDEX device_view_preset ON app.device_view (provider_id, preset_token) WHERE preset_token IS NOT NULL;
CREATE INDEX device_view_world ON app.device_view (organization_id, environment_id);

COMMENT ON TABLE app.device_view IS
  'Steer gateway cameras: a named position (pan and tilt in the camera''s generic space) of one pan-tilt camera, saved by the owner from a still or read from one of the camera''s own presets. No secret. Written only by definer functions.';

-- The smallest and largest value the owner allows for one setting marked ownerRange, on one device.
CREATE TABLE app.action_setting_range (
  organization_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  provider_id uuid NOT NULL,
  capability_name text NOT NULL,
  setting text NOT NULL,
  smallest numeric NOT NULL,
  largest numeric NOT NULL,
  set_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider_id, capability_name, setting),
  CHECK (smallest <= largest),
  FOREIGN KEY (organization_id, environment_id, provider_id) REFERENCES app.provider (organization_id, environment_id, id)
);
CREATE INDEX action_setting_range_world ON app.action_setting_range (organization_id, environment_id);

COMMENT ON TABLE app.action_setting_range IS
  'Steer gateway cameras: the range the owner allows for one number setting marked ownerRange, on one device. A setting with no row here accepts nothing. Written only by definer functions.';

ALTER TABLE app.device_view ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.device_view FORCE ROW LEVEL SECURITY;
ALTER TABLE app.action_setting_range ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.action_setting_range FORCE ROW LEVEL SECURITY;

CREATE POLICY device_view_select ON app.device_view
  FOR SELECT TO dead_reckoning_runtime
  USING (app.principal_has_environment_scope(organization_id, environment_id));
CREATE POLICY action_setting_range_select ON app.action_setting_range
  FOR SELECT TO dead_reckoning_runtime
  USING (app.principal_has_environment_scope(organization_id, environment_id));

GRANT SELECT ON app.device_view TO dead_reckoning_runtime;
GRANT SELECT ON app.action_setting_range TO dead_reckoning_runtime;

-- Private helper: the device, when the caller may set its Control_Switch (the check app.set_capability_switch
-- makes); refuses otherwise. Not granted to the runtime role; only the functions below call it.
CREATE FUNCTION app.steerable_device(target_environment_id uuid, target_provider_id uuid)
RETURNS app.provider
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  device app.provider%ROWTYPE;
BEGIN
  SELECT * INTO device FROM app.provider
  WHERE environment_id = target_environment_id AND id = target_provider_id AND removed_at IS NULL;
  IF NOT FOUND OR NOT (app.interactive_role_allows(device.organization_id, ARRAY['administrator'])
                       AND app.principal_has_environment_scope(device.organization_id, device.environment_id)
                       AND app.operation_is('action_approval')) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'only the owner changes where a device may look';
  END IF;
  RETURN device;
END;
$$;
REVOKE ALL ON FUNCTION app.steerable_device(uuid, uuid) FROM PUBLIC;

-- Private helper: a device's own registry definition of one capability (its model's or a part's), or null.
CREATE FUNCTION app.device_definition(target_provider_id uuid, capability text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app, catalog
AS $$
  SELECT item
  FROM app.installed_device AS d
  JOIN catalog.device_model AS m
    ON m.id = d.device_model_id
    OR m.id IN (SELECT part.device_model_id FROM app.installed_device_part AS part WHERE part.provider_id = d.provider_id)
  CROSS JOIN LATERAL jsonb_array_elements(m.capability_definitions) AS item
  WHERE d.provider_id = target_provider_id AND item->>'name' = capability
  LIMIT 1
$$;
REVOKE ALL ON FUNCTION app.device_definition(uuid, text) FROM PUBLIC;

-- Private helper: a name for a view that no other live view of the device has, adding " 2", " 3" when taken.
CREATE FUNCTION app.free_view_name(target_provider_id uuid, wanted text, except_view uuid)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  base text := btrim(left(coalesce(nullif(btrim(regexp_replace(wanted, '\s+', ' ', 'g')), ''), 'Camera preset'), 40));
  candidate text := base;
  n integer := 1;
BEGIN
  WHILE EXISTS (SELECT 1 FROM app.device_view AS v
                WHERE v.provider_id = target_provider_id AND v.removed_at IS NULL AND lower(v.name) = lower(candidate)
                  AND v.id IS DISTINCT FROM except_view) LOOP
    n := n + 1;
    candidate := btrim(left(base, 40 - length(n::text) - 1)) || ' ' || n::text;
  END LOOP;
  RETURN candidate;
END;
$$;
REVOKE ALL ON FUNCTION app.free_view_name(uuid, text, uuid) FROM PUBLIC;

-- The owner saves a view from one of the device's stills that carries the position it was taken at.
CREATE FUNCTION app.save_device_view(target_environment_id uuid, target_provider_id uuid, view_name text, from_observation_id uuid)
RETURNS uuid
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  device app.provider%ROWTYPE := app.steerable_device(target_environment_id, target_provider_id);
  still app.observation%ROWTYPE;
  saved uuid;
  clean text := btrim(coalesce(view_name, ''));
BEGIN
  IF length(clean) NOT BETWEEN 1 AND 40 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'a view''s name is 1 to 40 characters';
  END IF;
  SELECT * INTO still FROM app.observation AS o
  WHERE o.organization_id = device.organization_id AND o.environment_id = device.environment_id
    AND o.provider_id = device.id AND o.id = from_observation_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'that still is not one of this device''s';
  END IF;
  IF jsonb_typeof(still.fact->'position'->'pan') IS DISTINCT FROM 'number' OR jsonb_typeof(still.fact->'position'->'tilt') IS DISTINCT FROM 'number'
     OR (still.fact->'position'->>'pan')::numeric NOT BETWEEN -1 AND 1 OR (still.fact->'position'->>'tilt')::numeric NOT BETWEEN -1 AND 1 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'that still does not say where the camera pointed, so it cannot be a view';
  END IF;
  IF (SELECT count(*) FROM app.device_view WHERE provider_id = device.id AND removed_at IS NULL) >= 20 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'a device has at most 20 views; remove one first';
  END IF;
  IF EXISTS (SELECT 1 FROM app.device_view WHERE provider_id = device.id AND removed_at IS NULL AND lower(name) = lower(clean)) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = format('this device already has a view called %s', clean);
  END IF;
  INSERT INTO app.device_view (organization_id, environment_id, provider_id, name, pan, tilt, source,
                               still_observation_id, still_media_id, saved_by)
  VALUES (device.organization_id, device.environment_id, device.id, clean,
          (still.fact->'position'->>'pan')::numeric, (still.fact->'position'->>'tilt')::numeric, 'still', still.id,
          CASE WHEN jsonb_typeof(still.media_ids->0) = 'string' AND (still.media_ids->>0) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               THEN (still.media_ids->>0)::uuid END,
          app.context_uuid('app.principal_id'))
  RETURNING id INTO saved;
  RETURN saved;
END;
$$;

CREATE FUNCTION app.rename_device_view(target_environment_id uuid, target_view_id uuid, view_name text)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  target app.device_view%ROWTYPE;
  clean text := btrim(coalesce(view_name, ''));
BEGIN
  SELECT * INTO target FROM app.device_view WHERE id = target_view_id AND environment_id = target_environment_id AND removed_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'this World has no such view';
  END IF;
  PERFORM app.steerable_device(target_environment_id, target.provider_id);
  IF length(clean) NOT BETWEEN 1 AND 40 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'a view''s name is 1 to 40 characters';
  END IF;
  IF EXISTS (SELECT 1 FROM app.device_view WHERE provider_id = target.provider_id AND removed_at IS NULL
             AND lower(name) = lower(clean) AND id <> target.id) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = format('this device already has a view called %s', clean);
  END IF;
  UPDATE app.device_view SET name = clean, updated_at = now() WHERE id = target.id;
END;
$$;

CREATE FUNCTION app.remove_device_view(target_environment_id uuid, target_view_id uuid)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  target app.device_view%ROWTYPE;
BEGIN
  SELECT * INTO target FROM app.device_view WHERE id = target_view_id AND environment_id = target_environment_id AND removed_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'this World has no such view';
  END IF;
  PERFORM app.steerable_device(target_environment_id, target.provider_id);
  -- A view from a camera preset is only marked removed, so the next check does not add it back.
  IF target.source = 'camera_preset' THEN
    UPDATE app.device_view SET removed_at = now(), updated_at = now() WHERE id = target.id;
  ELSE
    DELETE FROM app.device_view WHERE id = target.id;
  END IF;
END;
$$;

-- The owner sets the range one ownerRange setting accepts on one device, or removes it with two nulls. A waiting
-- action the new range no longer allows lapses at once, as one does when its switch is turned Off.
CREATE FUNCTION app.set_action_setting_range(target_environment_id uuid, target_provider_id uuid, capability text,
                                             setting_name text, smallest numeric, largest numeric)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  device app.provider%ROWTYPE := app.steerable_device(target_environment_id, target_provider_id);
  spec jsonb := app.device_definition(target_provider_id, capability)->'action'->'settings'->setting_name;
BEGIN
  IF spec IS NULL OR spec->>'type' IS DISTINCT FROM 'number' OR spec->'ownerRange' IS DISTINCT FROM 'true'::jsonb THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'that setting is not one the owner limits on this device';
  END IF;
  IF smallest IS NULL AND largest IS NULL THEN
    DELETE FROM app.action_setting_range WHERE provider_id = device.id AND capability_name = capability AND setting = setting_name;
  ELSE
    IF smallest IS NULL OR largest IS NULL OR smallest > largest
       OR smallest < (spec->>'min')::numeric OR largest > (spec->>'max')::numeric THEN
      RAISE EXCEPTION USING ERRCODE = '22023',
        MESSAGE = format('the range for %s must lie from %s to %s, smallest first', setting_name, spec->>'min', spec->>'max');
    END IF;
    INSERT INTO app.action_setting_range (organization_id, environment_id, provider_id, capability_name, setting, smallest, largest, set_by)
    VALUES (device.organization_id, device.environment_id, device.id, capability, setting_name, smallest, largest, app.context_uuid('app.principal_id'))
    ON CONFLICT (provider_id, capability_name, setting) DO UPDATE SET
      smallest = EXCLUDED.smallest, largest = EXCLUDED.largest, set_by = EXCLUDED.set_by, updated_at = now();
  END IF;
  UPDATE app.action_record AS a SET approval_status = 'expired', finished_at = now(), updated_at = now(),
         blocked_reason = 'the owner changed where it may look', version = a.version + 1
  FROM app.provider_capability AS c
  WHERE c.id = a.capability_id AND c.name = capability AND a.provider_id = device.id
    AND a.finished_at IS NULL AND a.command_status = 'not_claimed' AND a.approval_status IN ('pending', 'approved')
    AND (smallest IS NULL OR jsonb_typeof(a.command->setting_name) IS DISTINCT FROM 'number'
         OR (a.command->>setting_name)::numeric NOT BETWEEN smallest AND largest);
END;
$$;

-- The Gateway reports the camera's own presets with its checks. A preset not listed yet becomes a view under the
-- camera's name (made unique); one listed has its position updated; a view is never removed here, so a preset gone
-- from the camera leaves its view, which the Gateway then refuses with a plain reason. A preset with no position,
-- one the owner removed, or one past the 20 views is not added. Returns how many presets were left out.
CREATE FUNCTION app.record_camera_presets(target_provider_id uuid, presets jsonb)
RETURNS integer
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  device app.provider%ROWTYPE;
  preset jsonb;
  known app.device_view%ROWTYPE;
  left_out integer := 0;
BEGIN
  SELECT * INTO device FROM app.provider WHERE id = target_provider_id AND removed_at IS NULL;
  IF NOT FOUND OR app.current_controller_provider() IS DISTINCT FROM device.id OR NOT app.operation_is('controller_report') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'only the gateway that reaches a camera reports its presets';
  END IF;
  IF jsonb_typeof(presets) IS DISTINCT FROM 'array' OR jsonb_array_length(presets) > 16 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'presets are a list of at most 16';
  END IF;
  FOR preset IN SELECT p.value FROM jsonb_array_elements(presets) AS p(value) LOOP
    IF jsonb_typeof(preset) IS DISTINCT FROM 'object' OR jsonb_typeof(preset->'token') IS DISTINCT FROM 'string'
       OR length(preset->>'token') NOT BETWEEN 1 AND 64 THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'each preset needs its token';
    END IF;
    IF jsonb_typeof(preset->'pan') IS DISTINCT FROM 'number' OR jsonb_typeof(preset->'tilt') IS DISTINCT FROM 'number'
       OR (preset->>'pan')::numeric NOT BETWEEN -1 AND 1 OR (preset->>'tilt')::numeric NOT BETWEEN -1 AND 1 THEN
      left_out := left_out + 1;
      CONTINUE;
    END IF;
    SELECT * INTO known FROM app.device_view WHERE provider_id = device.id AND preset_token = preset->>'token';
    IF FOUND THEN
      IF known.removed_at IS NULL THEN
        UPDATE app.device_view SET pan = (preset->>'pan')::numeric, tilt = (preset->>'tilt')::numeric,
               preset_name = left(preset->>'name', 80), updated_at = now()
        WHERE id = known.id AND (pan, tilt, preset_name) IS DISTINCT FROM ((preset->>'pan')::numeric, (preset->>'tilt')::numeric, left(preset->>'name', 80));
      ELSE
        left_out := left_out + 1;
      END IF;
    ELSIF (SELECT count(*) FROM app.device_view WHERE provider_id = device.id AND removed_at IS NULL) >= 20 THEN
      left_out := left_out + 1;
    ELSE
      INSERT INTO app.device_view (organization_id, environment_id, provider_id, name, pan, tilt, source, preset_token, preset_name)
      VALUES (device.organization_id, device.environment_id, device.id, app.free_view_name(device.id, preset->>'name', NULL),
              (preset->>'pan')::numeric, (preset->>'tilt')::numeric, 'camera_preset', preset->>'token', left(preset->>'name', 80));
    END IF;
  END LOOP;
  RETURN left_out;
END;
$$;

REVOKE ALL ON FUNCTION app.save_device_view(uuid, uuid, text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.rename_device_view(uuid, uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.remove_device_view(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.set_action_setting_range(uuid, uuid, text, text, numeric, numeric) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.record_camera_presets(uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.save_device_view(uuid, uuid, text, uuid) TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.rename_device_view(uuid, uuid, text) TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.remove_device_view(uuid, uuid) TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.set_action_setting_range(uuid, uuid, text, text, numeric, numeric) TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.record_camera_presets(uuid, jsonb) TO dead_reckoning_runtime;

-- ── The owner's range, checked in one place ────────────────────────────────
-- The value a setting the owner limits takes when nobody gave one: the registry default moved inside the owner's
-- range and onto its step (the same rule entryForDevice tells a Mate). Null when the range holds no step at all.
CREATE FUNCTION app.owner_range_default(spec jsonb, smallest numeric, largest numeric)
RETURNS numeric
LANGUAGE plpgsql
IMMUTABLE
SET search_path = pg_catalog
AS $$
DECLARE
  step numeric := CASE WHEN jsonb_typeof(spec->'step') = 'number' AND (spec->>'step')::numeric > 0 THEN (spec->>'step')::numeric END;
  amount numeric := least(largest, greatest(smallest, (spec->>'default')::numeric));
BEGIN
  IF step IS NULL THEN
    RETURN amount;
  END IF;
  amount := round(amount / step) * step;
  IF amount < smallest THEN amount := ceil(smallest / step) * step; END IF;
  IF amount > largest THEN amount := floor(largest / step) * step; END IF;
  RETURN CASE WHEN amount BETWEEN smallest AND largest THEN amount END;
END;
$$;
REVOKE ALL ON FUNCTION app.owner_range_default(jsonb, numeric, numeric) FROM PUBLIC;

-- Why a stored command is outside the owner's range on its device now (no range set, or a value outside it), or
-- null when it is inside, or its entry limits nothing. Used where an action is stored and where it is claimed.
CREATE FUNCTION app.owner_range_refusal(target_provider_id uuid, target_capability_id uuid, command jsonb)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  capability text := (SELECT c.name FROM app.provider_capability AS c WHERE c.id = target_capability_id);
  entry jsonb := app.device_definition(target_provider_id, capability)->'action';
  setting record;
  bounds app.action_setting_range%ROWTYPE;
  amount numeric;
BEGIN
  IF jsonb_typeof(entry->'settings') IS DISTINCT FROM 'object' OR command->>'action' IS DISTINCT FROM entry->>'do' THEN
    RETURN NULL;
  END IF;
  FOR setting IN SELECT s.key, s.value AS spec FROM jsonb_each(entry->'settings') AS s(key, value)
                 WHERE s.value->'ownerRange' = 'true'::jsonb LOOP
    SELECT * INTO bounds FROM app.action_setting_range AS r
    WHERE r.provider_id = target_provider_id AND r.capability_name = capability AND r.setting = setting.key;
    IF NOT FOUND THEN
      RETURN 'the owner has not set where it may look yet';
    END IF;
    amount := CASE WHEN jsonb_typeof(command->setting.key) = 'number' THEN (command->>setting.key)::numeric END;
    IF amount IS NULL OR amount < bounds.smallest OR amount > bounds.largest THEN
      RETURN format('%s must be from %s to %s here, the range the owner allows (it was %s)', setting.key,
                    bounds.smallest, bounds.largest, coalesce(left(command->>setting.key, 40), 'nothing'));
    END IF;
  END LOOP;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION app.owner_range_refusal(uuid, uuid, jsonb) FROM PUBLIC;

-- ── Resolving a view and checking a range, wherever an action is stored ────
-- Does nothing for an action whose entry has no view setting and no ownerRange setting, so every other action is
-- stored exactly as before. For a view: the device's live view by name (any case), or refused with the names it
-- has; its pan, tilt and, for a preset, the preset's token go into the command and the stopping condition. For an
-- ownerRange setting: refused with no range set, or outside it.
CREATE FUNCTION app.resolve_device_settings()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  entry jsonb;
  setting record;
  given text;
  chosen app.device_view%ROWTYPE;
  names text;
  filled jsonb;
  bounds app.action_setting_range%ROWTYPE;
  amount numeric;
  refusal text;
BEGIN
  entry := app.device_definition(NEW.provider_id, (SELECT c.name FROM app.provider_capability AS c WHERE c.id = NEW.capability_id))->'action';
  IF jsonb_typeof(entry->'settings') IS DISTINCT FROM 'object' OR NOT EXISTS (
       SELECT 1 FROM jsonb_each(entry->'settings') AS s(key, value)
       WHERE s.value->>'type' = 'view' OR s.value->'ownerRange' = 'true'::jsonb) THEN
    RETURN NEW;
  END IF;
  -- Only the command made from this entry is resolved; anything else (an ended loop, say) is left as it is.
  IF NEW.command->>'action' IS DISTINCT FROM entry->>'do' THEN
    RETURN NEW;
  END IF;
  FOR setting IN SELECT s.key, s.value AS spec FROM jsonb_each(entry->'settings') AS s(key, value) LOOP
    -- A command changed after it was stored keeps its view; only its range is checked again (below).
    IF setting.spec->>'type' = 'view' AND TG_OP = 'INSERT' THEN
      given := btrim(coalesce(NEW.command->>setting.key, ''));
      SELECT * INTO chosen FROM app.device_view AS v
      WHERE v.provider_id = NEW.provider_id AND v.removed_at IS NULL AND lower(v.name) = lower(given);
      IF NOT FOUND THEN
        SELECT string_agg(v.name, ', ' ORDER BY v.name) INTO names FROM app.device_view AS v
        WHERE v.provider_id = NEW.provider_id AND v.removed_at IS NULL;
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = CASE WHEN names IS NULL
          THEN 'no views are saved on this device yet; the owner saves them on its page'
          ELSE format('there is no view called %s on this device; its views are: %s', left(given, 40), names) END;
      END IF;
      filled := jsonb_build_object(setting.key, chosen.name, 'pan', chosen.pan, 'tilt', chosen.tilt)
        || CASE WHEN chosen.preset_token IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('preset', chosen.preset_token) END;
      NEW.command := NEW.command || filled;
      IF NEW.stopping_condition->>'action' = entry->>'do' THEN
        NEW.stopping_condition := NEW.stopping_condition || filled;
      END IF;
    ELSIF setting.spec->'ownerRange' = 'true'::jsonb AND TG_OP = 'INSERT'
          AND NOT (jsonb_typeof(NEW.parameters) = 'object' AND NEW.parameters ? setting.key) THEN
      -- Not given: the registry default, moved inside the owner's range, as a Mate is told it is.
      SELECT * INTO bounds FROM app.action_setting_range AS r
      WHERE r.provider_id = NEW.provider_id AND r.setting = setting.key
        AND r.capability_name = (SELECT c.name FROM app.provider_capability AS c WHERE c.id = NEW.capability_id);
      amount := CASE WHEN FOUND THEN app.owner_range_default(setting.spec, bounds.smallest, bounds.largest) END;
      IF amount IS NOT NULL THEN
        NEW.command := NEW.command || jsonb_build_object(setting.key, amount);
        IF NEW.stopping_condition->>'action' = entry->>'do' THEN
          NEW.stopping_condition := NEW.stopping_condition || jsonb_build_object(setting.key, amount);
        END IF;
      END IF;
    END IF;
  END LOOP;
  refusal := app.owner_range_refusal(NEW.provider_id, NEW.capability_id, NEW.command);
  IF refusal IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = refusal;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER action_record_resolve_device_settings
BEFORE INSERT OR UPDATE OF command ON app.action_record
FOR EACH ROW EXECUTE FUNCTION app.resolve_device_settings();

-- ── The claim checks the owner's range again ───────────────────────────────
-- A copy of 1762100000035's app.claim_device_action() with one step added before the claim: a waiting action a
-- setting of which the owner limits, and which is outside the range set now, is closed unsent with the reason
-- (Requirement 5.7), so it never depends on how fresh the Gateway's own copy of the ranges is.
CREATE OR REPLACE FUNCTION app.claim_device_action()
RETURNS TABLE (action_id uuid, claim_id uuid, command jsonb, requested_by text, mate_name text,
               approved_command_json text, approved_command_sha256 text)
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
  UPDATE app.action_record SET approval_status = 'expired', finished_at = now(), updated_at = now(),
         blocked_reason = CASE WHEN approval_status = 'pending' THEN 'nobody answered in time'
                               ELSE 'the board didn''t pick it up in time' END,
         version = version + 1
  WHERE provider_id = device_id AND finished_at IS NULL AND command_status = 'not_claimed' AND expires_at <= now();
  -- Taken but never reported, long past the longest action (a run, then home, is
  -- about six minutes): the board lost it, perhaps restarting mid-action. Close it
  -- as inconclusive so the device isn't busy forever.
  UPDATE app.action_record SET command_status = 'uncertain', outcome = 'inconclusive', finished_at = now(), updated_at = now(),
         device_response = jsonb_build_object('summary', 'The board took it but never said how it went, so nobody knows.'),
         version = version + 1
  WHERE provider_id = device_id AND finished_at IS NULL AND command_status = 'claimed' AND claimed_at <= now() - interval '15 minutes';

  -- A movement action is dispatched only with its stored bytes and a digest that matches them.
  -- Anything else is closed unsent, never rebuilt from other data.
  UPDATE app.action_record AS r SET command_status = 'not_sent', finished_at = now(), updated_at = now(),
         blocked_reason = 'its stored movement command is missing or does not match its digest', version = r.version + 1
  WHERE r.provider_id = device_id AND r.finished_at IS NULL AND r.command_status = 'not_claimed'
    AND coalesce(r.command->>'action', '') = 'bounded-movement-sequence'
    AND (r.approved_command_json IS NULL OR r.approved_command_sha256 IS NULL
         OR r.approved_command_sha256 <> encode(sha256(convert_to(r.approved_command_json, 'UTF8')), 'hex'));

  -- Nor if the Body is no longer ready for exactly what was approved: the owner's enablement
  -- applied at their current revision, readiness available, and the same validation key,
  -- Driver revision and settings. Anything else is closed unsent.
  UPDATE app.action_record AS r SET command_status = 'not_sent', finished_at = now(), updated_at = now(),
         approval_status = CASE WHEN r.approval_status = 'pending' THEN 'expired' ELSE r.approval_status END,
         blocked_reason = 'bounded movement is no longer ready on this device', version = r.version + 1
  WHERE r.provider_id = device_id AND r.finished_at IS NULL AND r.command_status = 'not_claimed'
    AND coalesce(r.command->>'action', '') = 'bounded-movement-sequence'
    AND NOT EXISTS (
      SELECT 1 FROM app.movement_capability_configuration AS c
      WHERE c.provider_id = r.provider_id AND c.enabled_requested AND c.enabled_applied
        AND c.applied_revision = c.owner_request_revision AND c.reported_readiness = 'available'
        AND c.validation_key = r.approved_command_json::jsonb->>'validationKey'
        AND c.driver_revision = r.approved_command_json::jsonb->>'driverRevision'
        AND c.active_settings = r.approved_command_json::jsonb->'settings');

  -- Steer gateway cameras: a setting the owner limits must still be inside the range set now, whatever the device's
  -- own copy of the ranges says. Anything else is closed unsent, with the reason.
  UPDATE app.action_record AS r SET command_status = 'not_sent', finished_at = now(), updated_at = now(),
         blocked_reason = 'it is outside where the owner allows it to look now', version = r.version + 1
  WHERE r.provider_id = device_id AND r.finished_at IS NULL AND r.command_status = 'not_claimed'
    AND app.owner_range_refusal(r.provider_id, r.capability_id, r.command) IS NOT NULL;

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
  RETURN QUERY
  SELECT claimed.id, claimed.claim_id, claimed.command, claimed.requested_by,
         (SELECT m.display_name FROM app.mate AS m WHERE m.id = claimed.mate_id),
         claimed.approved_command_json, claimed.approved_command_sha256;
END;
$$;

-- ── Reading where a camera last moved on its own, and its stills with a position ──
-- The device detail reads these only for a device that turns; each has a small index of its own.
CREATE INDEX observation_position_still_idx ON app.observation (provider_id, received_at DESC)
  WHERE jsonb_typeof(fact->'position') = 'object';
CREATE INDEX observation_own_move_idx ON app.observation (provider_id, received_at DESC)
  WHERE fact->>'movedBy' = 'itself';

-- ── The device list gives the Gateway a camera's views and ranges ──────────
-- A copy of 1762100000057's, with `views` (name, pan, tilt, preset token) and `ranges` (capability, setting,
-- smallest, largest) added. Neither holds a secret.
DROP FUNCTION app.list_gateway_devices(bytea);
CREATE FUNCTION app.list_gateway_devices(token_digest bytea)
RETURNS TABLE (provider_id uuid, device_name text, model_slug text, way jsonb, protocol jsonb, capabilities jsonb,
               views jsonb, ranges jsonb)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
  SELECT device.provider_id, provider.display_alias, model.slug, way.value,
    jsonb_build_object(
      'slug', protocol.slug, 'version', protocol.version, 'features', protocol.features,
      'connectionFields', protocol.connection_fields, 'settings', protocol.settings),
    model.capability_definitions,
    coalesce((SELECT jsonb_agg(jsonb_build_object('name', v.name, 'pan', v.pan, 'tilt', v.tilt)
                               || CASE WHEN v.preset_token IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('preset', v.preset_token) END
                               ORDER BY v.name)
              FROM app.device_view AS v WHERE v.provider_id = device.provider_id AND v.removed_at IS NULL), '[]'::jsonb),
    coalesce((SELECT jsonb_agg(jsonb_build_object('capability', r.capability_name, 'setting', r.setting,
                                                  'smallest', r.smallest, 'largest', r.largest)
                               ORDER BY r.capability_name, r.setting)
              FROM app.action_setting_range AS r WHERE r.provider_id = device.provider_id), '[]'::jsonb)
  FROM app.resolve_gateway(token_digest) AS resolved
  JOIN app.installed_device AS device
    ON device.organization_id = resolved.organization_id
   AND device.environment_id = resolved.environment_id
   AND device.gateway_id = resolved.gateway_id
  JOIN app.provider AS provider
    ON provider.organization_id = device.organization_id
   AND provider.environment_id = device.environment_id
   AND provider.id = device.provider_id
  JOIN catalog.device_model AS model ON model.id = device.device_model_id
  CROSS JOIN LATERAL jsonb_array_elements(model.connections) AS way(value)
  JOIN catalog.connection_protocol AS protocol ON protocol.slug = way.value->>'protocol'
  WHERE provider.removed_at IS NULL
    AND jsonb_typeof(way.value->'reachedBy') = 'array'
    AND way.value->'reachedBy' @> '"gateway"'::jsonb
  ORDER BY provider.display_alias, device.provider_id
$$;

REVOKE ALL ON FUNCTION app.list_gateway_devices(bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.list_gateway_devices(bytea) TO dead_reckoning_runtime;

-- ── The first camera that turns: the TP-Link Tapo C520WS ───────────────────
-- onvif.ptz-control keeps its name, so installed cameras keep their row, and becomes the Look. The free look is
-- sensitive, so it starts Off. The position reading has no trigger, so the maker's patrol wakes nobody. The
-- tolerance 0.03 is a first value (the camera reported positions in steps of about 0.012); the owner's live check
-- measures it and corrects the entry.
UPDATE catalog.device_model SET
  capability_definitions = $$[
    {"name":"rtsp.frame-observation","kind":"read","verbs":["sees"],"summary":"Capture a still frame."},
    {"name":"onvif.event-observation","kind":"read","verbs":["sees"],"summary":"Receive motion events.","trigger":{"kind":"event","summary":"Motion in view."}},
    {"name":"onvif.ptz-control","kind":"physical_action","verbs":["moves","sees"],
     "summary":"Turn to one of the views the owner saved, take a still, then turn back.",
     "action":{"label":"looking at {view} for {seconds} seconds, then back",
               "does":"Turns to the view, takes a still there, holds, then turns back to where it was.",
               "do":"camera-look",
               "settings":{"view":{"type":"view","label":"View"},
                           "seconds":{"type":"number","label":"How long","unit":"seconds","min":5,"max":600,"step":1,"default":30}},
               "returns":"picture","within":40,
               "expect":{"reading":"onvif.ptz-position","matches":{"pan":"{pan}","tilt":"{tilt}"},"tolerance":0.03}}},
    {"name":"onvif.ptz-free","kind":"physical_action","verbs":["moves","sees"],"sensitive":true,
     "summary":"Turn to a pan and tilt given as numbers, inside the range the owner allows, take a still, then turn back.",
     "action":{"label":"looking at pan {pan}, tilt {tilt} for {seconds} seconds, then back",
               "does":"Turns to the pan and tilt, takes a still there, holds, then turns back to where it was.",
               "do":"camera-free-look",
               "settings":{"pan":{"type":"number","label":"Pan","unit":"","min":-1,"max":1,"step":0.01,"default":0,"ownerRange":true},
                           "tilt":{"type":"number","label":"Tilt","unit":"","min":-1,"max":1,"step":0.01,"default":0,"ownerRange":true},
                           "seconds":{"type":"number","label":"How long","unit":"seconds","min":5,"max":600,"step":1,"default":30}},
               "returns":"picture","within":40,
               "expect":{"reading":"onvif.ptz-position","matches":{"pan":"{pan}","tilt":"{tilt}"},"tolerance":0.03}}},
    {"name":"onvif.ptz-position","kind":"read","verbs":["measures"],"summary":"Where the camera points: its pan and tilt."}
  ]$$::jsonb,
  connections = $$[{
    "via": "wifi", "reachedBy": ["gateway"], "protocol": "rtsp-onvif",
    "summary": "Over Wi-Fi, through a gateway at home.",
    "defaults": {"eventPort": 2020, "streamPath": "stream2"},
    "features": {"still": "rtsp.frame-observation", "motion": "onvif.event-observation",
                 "pan-tilt": "onvif.ptz-control", "free-pan-tilt": "onvif.ptz-free", "position": "onvif.ptz-position"}
  }]$$::jsonb
WHERE slug = 'tplink-tapo-c520ws';

-- backfill: begin
-- Installed C520WS cameras get the free look (Off, as a sensitive control starts) and the position reading, both
-- unverified until checked or tried.
INSERT INTO app.provider_capability (organization_id, environment_id, provider_id, name, kind, status, owner_enabled)
SELECT d.organization_id, d.environment_id, d.provider_id, definition.value->>'name', definition.value->>'kind', 'unverified',
       NOT coalesce((definition.value->>'sensitive')::boolean, false)
FROM app.installed_device AS d
JOIN app.provider AS p ON p.organization_id = d.organization_id AND p.environment_id = d.environment_id
                      AND p.id = d.provider_id AND p.removed_at IS NULL
JOIN catalog.device_model AS camera ON camera.slug = 'tplink-tapo-c520ws'
CROSS JOIN LATERAL jsonb_array_elements(camera.capability_definitions) AS definition(value)
WHERE definition.value->>'name' IN ('onvif.ptz-free', 'onvif.ptz-position')
  AND (d.device_model_id = camera.id
       OR EXISTS (SELECT 1 FROM app.installed_device_part AS part
                  WHERE part.provider_id = d.provider_id AND part.device_model_id = camera.id))
ON CONFLICT (organization_id, environment_id, provider_id, name) DO UPDATE
  SET removed_at = NULL, status = 'unverified', owner_enabled = EXCLUDED.owner_enabled, updated_at = now()
  WHERE app.provider_capability.removed_at IS NOT NULL;
-- backfill: end

-- Down Migration

-- The two capabilities go from installed cameras (a waiting action for them lapses), and the camera's entry and
-- way return to 1762100000066's.
UPDATE app.action_record SET approval_status = 'expired', finished_at = now(), updated_at = now(),
       blocked_reason = 'the registry no longer lists that action', version = version + 1
WHERE finished_at IS NULL AND command_status = 'not_claimed' AND approval_status IN ('pending', 'approved')
  AND capability_id IN (SELECT id FROM app.provider_capability
                        WHERE name IN ('onvif.ptz-free', 'onvif.ptz-control') AND removed_at IS NULL);
UPDATE app.provider_capability SET removed_at = now(), updated_at = now()
WHERE name IN ('onvif.ptz-free', 'onvif.ptz-position') AND removed_at IS NULL;

DROP TRIGGER action_record_resolve_device_settings ON app.action_record;
DROP FUNCTION app.resolve_device_settings();
DROP INDEX app.observation_own_move_idx;
DROP INDEX app.observation_position_still_idx;
-- app.claim_device_action() exactly as 1762100000035 has it.
CREATE OR REPLACE FUNCTION app.claim_device_action()
RETURNS TABLE (action_id uuid, claim_id uuid, command jsonb, requested_by text, mate_name text,
               approved_command_json text, approved_command_sha256 text)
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
  UPDATE app.action_record SET approval_status = 'expired', finished_at = now(), updated_at = now(),
         blocked_reason = CASE WHEN approval_status = 'pending' THEN 'nobody answered in time'
                               ELSE 'the board didn''t pick it up in time' END,
         version = version + 1
  WHERE provider_id = device_id AND finished_at IS NULL AND command_status = 'not_claimed' AND expires_at <= now();
  -- Taken but never reported, long past the longest action (a run, then home, is
  -- about six minutes): the board lost it, perhaps restarting mid-action. Close it
  -- as inconclusive so the device isn't busy forever.
  UPDATE app.action_record SET command_status = 'uncertain', outcome = 'inconclusive', finished_at = now(), updated_at = now(),
         device_response = jsonb_build_object('summary', 'The board took it but never said how it went, so nobody knows.'),
         version = version + 1
  WHERE provider_id = device_id AND finished_at IS NULL AND command_status = 'claimed' AND claimed_at <= now() - interval '15 minutes';

  -- A movement action is dispatched only with its stored bytes and a digest that matches them.
  -- Anything else is closed unsent, never rebuilt from other data.
  UPDATE app.action_record AS r SET command_status = 'not_sent', finished_at = now(), updated_at = now(),
         blocked_reason = 'its stored movement command is missing or does not match its digest', version = r.version + 1
  WHERE r.provider_id = device_id AND r.finished_at IS NULL AND r.command_status = 'not_claimed'
    AND coalesce(r.command->>'action', '') = 'bounded-movement-sequence'
    AND (r.approved_command_json IS NULL OR r.approved_command_sha256 IS NULL
         OR r.approved_command_sha256 <> encode(sha256(convert_to(r.approved_command_json, 'UTF8')), 'hex'));

  -- Nor if the Body is no longer ready for exactly what was approved: the owner's enablement
  -- applied at their current revision, readiness available, and the same validation key,
  -- Driver revision and settings. Anything else is closed unsent.
  UPDATE app.action_record AS r SET command_status = 'not_sent', finished_at = now(), updated_at = now(),
         approval_status = CASE WHEN r.approval_status = 'pending' THEN 'expired' ELSE r.approval_status END,
         blocked_reason = 'bounded movement is no longer ready on this device', version = r.version + 1
  WHERE r.provider_id = device_id AND r.finished_at IS NULL AND r.command_status = 'not_claimed'
    AND coalesce(r.command->>'action', '') = 'bounded-movement-sequence'
    AND NOT EXISTS (
      SELECT 1 FROM app.movement_capability_configuration AS c
      WHERE c.provider_id = r.provider_id AND c.enabled_requested AND c.enabled_applied
        AND c.applied_revision = c.owner_request_revision AND c.reported_readiness = 'available'
        AND c.validation_key = r.approved_command_json::jsonb->>'validationKey'
        AND c.driver_revision = r.approved_command_json::jsonb->>'driverRevision'
        AND c.active_settings = r.approved_command_json::jsonb->'settings');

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
  RETURN QUERY
  SELECT claimed.id, claimed.claim_id, claimed.command, claimed.requested_by,
         (SELECT m.display_name FROM app.mate AS m WHERE m.id = claimed.mate_id),
         claimed.approved_command_json, claimed.approved_command_sha256;
END;
$$;
DROP FUNCTION app.owner_range_refusal(uuid, uuid, jsonb);
DROP FUNCTION app.owner_range_default(jsonb, numeric, numeric);
-- The look was never tried before this migration: its status goes back to untested.
UPDATE app.provider_capability SET status = 'unverified', behavior_checked = NULL, observed_result = NULL, evidence_time = NULL,
       updated_at = now(), version = version + 1
WHERE name = 'onvif.ptz-control' AND removed_at IS NULL AND status <> 'unverified';
-- The pan-tilt rule goes before the camera's way loses its position.
DROP TRIGGER device_model_pan_tilt_ways ON catalog.device_model;
DROP FUNCTION catalog.check_pan_tilt_ways();

UPDATE catalog.device_model SET
  capability_definitions = $$[
    {"name":"rtsp.frame-observation","kind":"read","verbs":["sees"],"summary":"Capture a still frame."},
    {"name":"onvif.event-observation","kind":"read","verbs":["sees"],"summary":"Receive motion events.","trigger":{"kind":"event","summary":"Motion in view."}},
    {"name":"onvif.ptz-control","kind":"physical_action","verbs":["moves"],"summary":"Pan and tilt to look somewhere else."}
  ]$$::jsonb,
  connections = $$[{
    "via": "wifi", "reachedBy": ["gateway"], "protocol": "rtsp-onvif",
    "summary": "Over Wi-Fi, through a gateway at home.",
    "defaults": {"eventPort": 2020, "streamPath": "stream2"},
    "features": {"still": "rtsp.frame-observation", "motion": "onvif.event-observation", "pan-tilt": "onvif.ptz-control"}
  }]$$::jsonb
WHERE slug = 'tplink-tapo-c520ws';

-- app.list_gateway_devices(bytea) exactly as 1762100000057 has it.
DROP FUNCTION app.list_gateway_devices(bytea);
CREATE OR REPLACE FUNCTION app.list_gateway_devices(token_digest bytea)
RETURNS TABLE (provider_id uuid, device_name text, model_slug text, way jsonb, protocol jsonb, capabilities jsonb)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
  SELECT device.provider_id, provider.display_alias, model.slug, way.value,
    jsonb_build_object(
      'slug', protocol.slug, 'version', protocol.version, 'features', protocol.features,
      'connectionFields', protocol.connection_fields, 'settings', protocol.settings),
    model.capability_definitions
  FROM app.resolve_gateway(token_digest) AS resolved
  JOIN app.installed_device AS device
    ON device.organization_id = resolved.organization_id
   AND device.environment_id = resolved.environment_id
   AND device.gateway_id = resolved.gateway_id
  JOIN app.provider AS provider
    ON provider.organization_id = device.organization_id
   AND provider.environment_id = device.environment_id
   AND provider.id = device.provider_id
  JOIN catalog.device_model AS model ON model.id = device.device_model_id
  CROSS JOIN LATERAL jsonb_array_elements(model.connections) AS way(value)
  JOIN catalog.connection_protocol AS protocol ON protocol.slug = way.value->>'protocol'
  WHERE provider.removed_at IS NULL
    AND jsonb_typeof(way.value->'reachedBy') = 'array'
    AND way.value->'reachedBy' @> '"gateway"'::jsonb
  ORDER BY provider.display_alias, device.provider_id
$$;

REVOKE ALL ON FUNCTION app.list_gateway_devices(bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.list_gateway_devices(bytea) TO dead_reckoning_runtime;

DROP FUNCTION app.record_camera_presets(uuid, jsonb);
DROP FUNCTION app.set_action_setting_range(uuid, uuid, text, text, numeric, numeric);
DROP FUNCTION app.remove_device_view(uuid, uuid);
DROP FUNCTION app.rename_device_view(uuid, uuid, text);
DROP FUNCTION app.save_device_view(uuid, uuid, text, uuid);
DROP FUNCTION app.free_view_name(uuid, text, uuid);
DROP FUNCTION app.device_definition(uuid, text);
DROP FUNCTION app.steerable_device(uuid, uuid);
DROP TABLE app.action_setting_range;
DROP TABLE app.device_view;

-- The protocol row as 1762100000031 left it.
UPDATE catalog.connection_protocol SET
  features = (features - 'free-pan-tilt' - 'position')
    || $${"pan-tilt": {"kind": "action", "summary": "Pan and tilt the camera. Declared so models can say they have it; this version has no code for it."}}$$::jsonb,
  settings = settings - 'positionSeconds' - 'routinePositionMinutes' - 'moveSeconds' - 'settleSeconds' - 'holdSeconds'
WHERE slug = 'rtsp-onvif';

-- app.action_command(jsonb, jsonb) exactly as 1762100000060 has it.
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

-- catalog.check_action_entries() exactly as 1762100000071 has it.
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
