-- Up Migration

-- Find a device model (database group): what each capability does (`verbs`), a short type for each model,
-- and both in what the Animates MCP's inspect_registry returns.
--
-- Read before writing this (none is changed, except where stated):
--   catalog.check_card_entries()                     1762100000062  (the trigger the verb check is written like)
--   app.agent_inspect_registry(text, integer)        1762100000043  (replaced below as a copy with two additions)
--   catalog.propose_device_model(... 9 arguments)    1762100000034  (called by the new 10 argument form)
--   curated models and capability names              1762100000001 to 063, read from a database with all of them applied

-- ── The Verbs ───────────────────────────────────────────────────────────────
-- The authority for the list. The web app holds the labels (registry-find.ts); a test compares the two.
CREATE FUNCTION catalog.capability_verbs()
RETURNS text[]
LANGUAGE sql
IMMUTABLE
AS $$ SELECT ARRAY['sees', 'hears', 'moves', 'measures', 'unlocks', 'alerts', 'switches', 'sounds']::text[] $$;

REVOKE ALL ON FUNCTION catalog.capability_verbs() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION catalog.capability_verbs() TO dead_reckoning_runtime;

-- ── The registry check for `verbs` ──────────────────────────────────────────
-- Runs on catalog.device_model.capability_definitions only. A definition with no `verbs` passes.
CREATE FUNCTION catalog.check_verb_entries()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, catalog
AS $$
DECLARE
  definition jsonb;
  verbs jsonb;
  item jsonb;
  who text;
  seen text[];
BEGIN
  FOR definition IN SELECT element.value FROM pg_catalog.jsonb_array_elements(NEW.capability_definitions) AS element(value) LOOP
    CONTINUE WHEN pg_catalog.jsonb_typeof(definition) IS DISTINCT FROM 'object' OR NOT (definition ? 'verbs');
    verbs := definition->'verbs';
    who := coalesce(definition->>'name', 'a capability');

    IF pg_catalog.jsonb_typeof(verbs) <> 'array' THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the verbs of ' || who || ' must be a list';
    END IF;
    IF pg_catalog.jsonb_array_length(verbs) > 3 THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = who || ' has more than three verbs';
    END IF;
    seen := ARRAY[]::text[];
    FOR item IN SELECT element.value FROM pg_catalog.jsonb_array_elements(verbs) AS element(value) LOOP
      IF pg_catalog.jsonb_typeof(item) <> 'string' OR NOT ((item #>> '{}') = ANY (catalog.capability_verbs())) THEN
        RAISE EXCEPTION USING ERRCODE = '23514',
          MESSAGE = who || ' has a verb that is not one of: ' || pg_catalog.array_to_string(catalog.capability_verbs(), ', ');
      END IF;
      IF (item #>> '{}') = ANY (seen) THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = who || ' repeats a verb';
      END IF;
      seen := seen || (item #>> '{}');
    END LOOP;
  END LOOP;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION catalog.check_verb_entries() FROM PUBLIC;

CREATE TRIGGER device_model_verb_entries
  BEFORE INSERT OR UPDATE OF capability_definitions ON catalog.device_model
  FOR EACH ROW EXECUTE FUNCTION catalog.check_verb_entries();

-- ── The backfill: verbs on every curated capability ─────────────────────────
-- By capability name, order kept. A housekeeping capability gets []. A name not listed is left as it was.
UPDATE catalog.device_model AS model SET capability_definitions = (
  SELECT pg_catalog.jsonb_agg(
           CASE WHEN tag.verbs IS NOT NULL AND NOT (definition.value ? 'verbs')
                THEN definition.value || pg_catalog.jsonb_build_object('verbs', tag.verbs)
                ELSE definition.value END
           ORDER BY definition.position)
    FROM pg_catalog.jsonb_array_elements(model.capability_definitions) WITH ORDINALITY AS definition(value, position)
    LEFT JOIN (VALUES
      ('rtsp.frame-observation',          '["sees"]'::jsonb),
      ('onvif.event-observation',         '["sees"]'::jsonb),
      ('pi.camera.frame-observation',     '["sees"]'::jsonb),
      ('pi.camera.take-picture',          '["sees"]'::jsonb),
      ('onvif.ptz-control',               '["moves"]'::jsonb),
      ('local.action.bounded-start-stop', '["moves"]'::jsonb),
      ('local.action.dock',               '["moves"]'::jsonb),
      ('local.telemetry.robot-path',      '["moves"]'::jsonb),
      ('pi.sound.level',                  '["hears"]'::jsonb),
      ('gpio.reading.temperature',        '["measures"]'::jsonb),
      ('gpio.reading.humidity',           '["measures"]'::jsonb),
      ('i2c.reading.temperature',         '["measures"]'::jsonb),
      ('i2c.reading.humidity',            '["measures"]'::jsonb),
      ('i2c.reading.pressure',            '["measures"]'::jsonb),
      ('onewire.reading.temperature',     '["measures"]'::jsonb),
      ('tuya.reading.temperature',        '["measures"]'::jsonb),
      ('tuya.reading.humidity',           '["measures"]'::jsonb),
      ('tuya.reading.smoke-level',        '["measures"]'::jsonb),
      ('tuya.event.unlock-fingerprint',   '["unlocks"]'::jsonb),
      ('tuya.event.unlock-password',      '["unlocks"]'::jsonb),
      ('tuya.event.unlock-temporary',     '["unlocks"]'::jsonb),
      ('tuya.event.unlock-card',          '["unlocks"]'::jsonb),
      ('tuya.event.unlock-app',           '["unlocks"]'::jsonb),
      ('tuya.event.unlock-request',       '["unlocks"]'::jsonb),
      ('tuya.action.remote-unlock',       '["unlocks"]'::jsonb),
      ('tuya.event.lock-alarm',           '["alerts"]'::jsonb),
      ('tuya.event.hijack',               '["alerts"]'::jsonb),
      ('tuya.event.doorbell',             '["alerts"]'::jsonb),
      ('tuya.reading.alarm-state',        '["alerts"]'::jsonb),
      ('tuya.action.alarm-mute',          '["alerts"]'::jsonb),
      ('local.action.bounded-on-then-off','["switches"]'::jsonb),
      ('local.action.find',               '["sounds"]'::jsonb),
      ('tuya.reading.battery',            '[]'::jsonb),
      ('tuya.reading.battery-percentage', '[]'::jsonb),
      ('tuya.reading.battery-state',      '[]'::jsonb),
      ('local.telemetry.robot-state',     '[]'::jsonb),
      ('pi.usb.serial-relay',             '[]'::jsonb)
    ) AS tag(name, verbs) ON tag.name = definition.value ->> 'name'
)
WHERE model.origin = 'curated'
  AND pg_catalog.jsonb_typeof(model.capability_definitions) = 'array'
  AND pg_catalog.jsonb_array_length(model.capability_definitions) > 0;

-- ── The type of a model ─────────────────────────────────────────────────────
CREATE FUNCTION catalog.device_types()
RETURNS text[]
LANGUAGE sql
IMMUTABLE
AS $$ SELECT ARRAY['sensor', 'camera', 'lock', 'alarm', 'robot', 'switch', 'light', 'board', 'other']::text[] $$;

REVOKE ALL ON FUNCTION catalog.device_types() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION catalog.device_types() TO dead_reckoning_runtime;

ALTER TABLE catalog.device_model
  ADD COLUMN device_type text NOT NULL DEFAULT 'other',
  ADD CONSTRAINT device_model_device_type_check CHECK (device_type = ANY (catalog.device_types()));

COMMENT ON COLUMN catalog.device_model.device_type IS
  'One of catalog.device_types(): the short type the registry filters by. category stays the exact description.';

UPDATE catalog.device_model AS model SET device_type = typed.device_type
  FROM (VALUES
    ('bme280', 'sensor'), ('bmp280', 'sensor'), ('dht22', 'sensor'), ('ds18b20', 'sensor'),
    ('tuya-temperature-humidity', 'sensor'),
    ('raspberry-pi-camera', 'camera'), ('tplink-tapo-c520ws', 'camera'),
    ('tuya-door-lock', 'lock'),
    ('tuya-smoke-alarm', 'alarm'),
    ('irobot-roomba-960', 'robot'), ('irobot-braava-jet-m6', 'robot'),
    ('smart-light-switch', 'switch'),
    ('raspberry-pi-zero-w', 'board')
  ) AS typed(slug, device_type)
 WHERE model.slug = typed.slug;

-- ── Proposing a model with a type ───────────────────────────────────────────
CREATE FUNCTION catalog.propose_device_model(
  verified_subject text,
  model_manufacturer text,
  model_name text,
  model_category text,
  model_connection_type text,
  model_connection_detail text,
  model_capabilities jsonb,
  model_notes text,
  model_connections jsonb,
  model_type text
)
RETURNS uuid
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app, catalog
AS $$
DECLARE
  new_id uuid;
BEGIN
  IF model_type IS NULL OR NOT (model_type = ANY (catalog.device_types())) THEN
    RAISE EXCEPTION USING ERRCODE = '23514',
      MESSAGE = 'the type must be one of: ' || pg_catalog.array_to_string(catalog.device_types(), ', ');
  END IF;
  new_id := catalog.propose_device_model(
    verified_subject, model_manufacturer, model_name, model_category, model_connection_type,
    model_connection_detail, model_capabilities, model_notes, model_connections);
  UPDATE catalog.device_model SET device_type = model_type WHERE id = new_id;
  RETURN new_id;
END;
$$;

REVOKE ALL ON FUNCTION catalog.propose_device_model(text, text, text, text, text, text, jsonb, text, jsonb, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION catalog.propose_device_model(text, text, text, text, text, text, jsonb, text, jsonb, text) TO dead_reckoning_runtime;

-- ── inspect_registry returns the type and the verbs ─────────────────────────
-- A copy of the form in 1762100000043 with `type` on each model and `verbs` on each capability, and nothing else changed.
CREATE OR REPLACE FUNCTION app.agent_inspect_registry(search text, max_rows integer)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = app, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  s record;
  v_search text := nullif(pg_catalog.lower(pg_catalog.btrim(coalesce(search, ''))), '');
BEGIN
  SELECT * INTO s FROM app.agent_read_scope('inspect_registry');
  IF max_rows IS NULL OR max_rows < 1 OR max_rows > 50 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'ask for 1 to 50 models';
  END IF;
  IF pg_catalog.char_length(coalesce(search, '')) > 80 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'a search is at most 80 characters';
  END IF;
  RETURN (
    WITH matched AS (
      SELECT m.*, row_number() OVER (ORDER BY m.origin, m.manufacturer, m.model, m.id) AS position
        FROM catalog.device_model AS m
       WHERE v_search IS NULL
          OR pg_catalog.strpos(pg_catalog.lower(m.manufacturer), v_search) > 0
          OR pg_catalog.strpos(pg_catalog.lower(m.model), v_search) > 0
          OR pg_catalog.strpos(pg_catalog.lower(coalesce(m.category, '')), v_search) > 0
       ORDER BY m.origin, m.manufacturer, m.model, m.id
       LIMIT max_rows + 1
    )
    SELECT pg_catalog.jsonb_build_object(
      'models', coalesce((
        SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
            'slug', coalesce(x.slug, x.id::text),
            'manufacturer', x.manufacturer,
            'model', x.model,
            'category', x.category,
            'connection', x.connection_type,
            'origin', x.origin,
            'type', x.device_type,
            'proven', coalesce(proof.proven_capabilities, 0) > 0,
            'capabilities', coalesce((
              SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                  'name', cap.value ->> 'name', 'kind', cap.value ->> 'kind', 'summary', cap.value ->> 'summary',
                  'verbs', coalesce(cap.value -> 'verbs', '[]'::jsonb)
                ) ORDER BY cap.ordinality)
                FROM pg_catalog.jsonb_array_elements(
                  CASE WHEN pg_catalog.jsonb_typeof(x.capability_definitions) = 'array' THEN x.capability_definitions ELSE '[]'::jsonb END
                ) WITH ORDINALITY AS cap(value, ordinality)), '[]'::jsonb)
          ) ORDER BY x.position)
          FROM matched AS x
          LEFT JOIN catalog.device_model_proof() AS proof ON proof.device_model_id = x.id
         WHERE x.position <= max_rows), '[]'::jsonb),
      'more', (SELECT pg_catalog.count(*) FROM matched) > max_rows)
  );
END;
$$;

-- Down Migration

-- Restore app.agent_inspect_registry exactly as 1762100000043 had it.
CREATE OR REPLACE FUNCTION app.agent_inspect_registry(search text, max_rows integer)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = app, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  s record;
  v_search text := nullif(pg_catalog.lower(pg_catalog.btrim(coalesce(search, ''))), '');
BEGIN
  SELECT * INTO s FROM app.agent_read_scope('inspect_registry');
  IF max_rows IS NULL OR max_rows < 1 OR max_rows > 50 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'ask for 1 to 50 models';
  END IF;
  IF pg_catalog.char_length(coalesce(search, '')) > 80 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'a search is at most 80 characters';
  END IF;
  RETURN (
    WITH matched AS (
      SELECT m.*, row_number() OVER (ORDER BY m.origin, m.manufacturer, m.model, m.id) AS position
        FROM catalog.device_model AS m
       WHERE v_search IS NULL
          OR pg_catalog.strpos(pg_catalog.lower(m.manufacturer), v_search) > 0
          OR pg_catalog.strpos(pg_catalog.lower(m.model), v_search) > 0
          OR pg_catalog.strpos(pg_catalog.lower(coalesce(m.category, '')), v_search) > 0
       ORDER BY m.origin, m.manufacturer, m.model, m.id
       LIMIT max_rows + 1
    )
    SELECT pg_catalog.jsonb_build_object(
      'models', coalesce((
        SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
            'slug', coalesce(x.slug, x.id::text),
            'manufacturer', x.manufacturer,
            'model', x.model,
            'category', x.category,
            'connection', x.connection_type,
            'origin', x.origin,
            'proven', coalesce(proof.proven_capabilities, 0) > 0,
            'capabilities', coalesce((
              SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                  'name', cap.value ->> 'name', 'kind', cap.value ->> 'kind', 'summary', cap.value ->> 'summary'
                ) ORDER BY cap.ordinality)
                FROM pg_catalog.jsonb_array_elements(
                  CASE WHEN pg_catalog.jsonb_typeof(x.capability_definitions) = 'array' THEN x.capability_definitions ELSE '[]'::jsonb END
                ) WITH ORDINALITY AS cap(value, ordinality)), '[]'::jsonb)
          ) ORDER BY x.position)
          FROM matched AS x
          LEFT JOIN catalog.device_model_proof() AS proof ON proof.device_model_id = x.id
         WHERE x.position <= max_rows), '[]'::jsonb),
      'more', (SELECT pg_catalog.count(*) FROM matched) > max_rows)
  );
END;
$$;

DROP FUNCTION catalog.propose_device_model(text, text, text, text, text, text, jsonb, text, jsonb, text);
DROP TRIGGER device_model_verb_entries ON catalog.device_model;

UPDATE catalog.device_model AS model SET capability_definitions = (
  SELECT pg_catalog.jsonb_agg(definition.value - 'verbs' ORDER BY definition.position)
    FROM pg_catalog.jsonb_array_elements(model.capability_definitions) WITH ORDINALITY AS definition(value, position)
)
WHERE pg_catalog.jsonb_typeof(model.capability_definitions) = 'array'
  AND pg_catalog.jsonb_array_length(model.capability_definitions) > 0;

ALTER TABLE catalog.device_model DROP CONSTRAINT device_model_device_type_check, DROP COLUMN device_type;
DROP FUNCTION catalog.device_types();
DROP FUNCTION catalog.check_verb_entries();
DROP FUNCTION catalog.capability_verbs();
