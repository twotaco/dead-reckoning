-- Up Migration

-- Pass on readings that changed (database group): the registry check for a definition's `trigger`, the corrected
-- trigger entries, the last judgement each installed device keeps per capability, and the owner's trigger settings.
--
-- Read before writing this (none is changed):
--   catalog.check_verb_entries()                           1762100000066  (the trigger the trigger check is written like)
--   catalog.check_gateway_ways()                           1762100000094  (already checks `reports`, when present, is
--                                                                          "state" or "event" on every definition)
--   app.set_capability_switch(uuid, uuid, text, boolean)   1762100000057  (the owner-only check app.set_trigger_setting
--   app.set_capability_hidden(uuid, uuid, text, boolean)   1762100000062   copies, and the wording of its refusals)
--   app.learn_body_fact(...)                               1762100000080  (the character agent's check the two judgement
--                                                                          functions copy)
--   app.installed_device.trigger_settings                  1762100000011  (written here for the first time)
--   every curated model's capability_definitions, read from a database with 001 to 095 applied. Each definition with a
--   trigger, as it was before this migration:
--     adxl345                    i2c.event.knocked, .tipped, .lifted, .carried       event, no `reports`
--     tplink-tapo-c200, -c520ws  onvif.event-observation                             event, no `reports`
--     tapo-p105, tapo-l530e      tapo.reading.power                                  event, no `reports`
--     tuya-smoke-alarm           tuya.reading.alarm-state                            event, no `reports`
--     respeaker-2mics-hat-v2     respeaker.microphone.transcript                     event, no `reports`
--     irobot-roomba-960          local.telemetry.robot-state                         event, `reports` "state" (075's); it is
--                                a state its board sends only when something happens, so it keeps `reports` "state"
--                                and its trigger says `sent: "when-something-happens"` (the owner's choice)
--     tuya-door-lock             tuya.event.* (nine)                                 event, `reports` "event"
--     dht22, bme280, bmp280, ds18b20, tuya-temperature-humidity: temperature and humidity, threshold
--     raspberry-pi-zero-w        pi.sound.level                                      threshold, above 70 (nothing sends it)
--
-- No row-level security policy is created, changed or dropped, no table is added, and no grant is added on a table.

-- ── The registry check for `trigger` ────────────────────────────────────────
-- Runs on catalog.device_model.capability_definitions only. A definition with no `trigger` passes.
CREATE FUNCTION catalog.check_trigger_entries()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, catalog
AS $$
DECLARE
  definition jsonb;
  entry jsonb;
  who text;
  list_name text;
  item jsonb;
  watched text[];
  offered text[];
BEGIN
  FOR definition IN SELECT element.value FROM pg_catalog.jsonb_array_elements(NEW.capability_definitions) AS element(value) LOOP
    CONTINUE WHEN pg_catalog.jsonb_typeof(definition) IS DISTINCT FROM 'object' OR NOT (definition ? 'trigger');
    entry := definition->'trigger';
    who := coalesce(definition->>'name', 'a capability');

    IF pg_catalog.jsonb_typeof(entry) IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the trigger of ' || who || ' must be an object';
    END IF;
    IF pg_catalog.jsonb_typeof(entry->'kind') IS DISTINCT FROM 'string' OR entry->>'kind' NOT IN ('event', 'threshold', 'value') THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the trigger of ' || who || ' must be of kind event, threshold or value';
    END IF;

    IF entry ? 'sent' AND entry->>'kind' <> 'event' THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'only an event trigger says when it is sent; the ' || (entry->>'kind') || ' trigger of ' || who || ' does not take "sent"';
    END IF;
    IF entry ? 'sent' AND entry->'sent' IS DISTINCT FROM '"when-something-happens"'::jsonb THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the "sent" of the trigger of ' || who || ' can only be "when-something-happens"';
    END IF;

    IF entry->>'kind' = 'event' THEN
      -- An event trigger fires on every reading, so only a capability whose device sends a reading only when something
      -- happens may have it: one that reports events, or a state whose trigger says it is sent only then.
      IF definition->'reports' IS DISTINCT FROM '"event"'::jsonb AND entry->'sent' IS DISTINCT FROM '"when-something-happens"'::jsonb THEN
        RAISE EXCEPTION USING ERRCODE = '23514',
          MESSAGE = who || ' has an event trigger but reports a state: mark it reports "event", or say "sent": "when-something-happens" if the device sends it only when something happens';
      END IF;

    ELSIF entry->>'kind' = 'threshold' THEN
      IF NOT (entry ? 'below') AND NOT (entry ? 'above') THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the threshold trigger of ' || who || ' needs a below or an above limit';
      END IF;
      IF (entry ? 'below' AND pg_catalog.jsonb_typeof(entry->'below') <> 'number')
         OR (entry ? 'above' AND pg_catalog.jsonb_typeof(entry->'above') <> 'number') THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the limits of the threshold trigger of ' || who || ' must be numbers';
      END IF;

    ELSE
      FOREACH list_name IN ARRAY ARRAY['watch', 'options'] LOOP
        IF entry ? list_name AND pg_catalog.jsonb_typeof(entry->list_name) <> 'array' THEN
          RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the ' || list_name || ' of the value trigger of ' || who || ' must be a list of text';
        END IF;
        FOR item IN SELECT element.value FROM pg_catalog.jsonb_array_elements(coalesce(entry->list_name, '[]'::jsonb)) AS element(value) LOOP
          IF pg_catalog.jsonb_typeof(item) <> 'string' OR pg_catalog.btrim(item #>> '{}') = '' THEN
            RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the ' || list_name || ' of the value trigger of ' || who || ' must be a list of text';
          END IF;
        END LOOP;
      END LOOP;
      SELECT coalesce(pg_catalog.array_agg(pg_catalog.lower(pg_catalog.btrim(element.value))), ARRAY[]::text[]) INTO watched
        FROM pg_catalog.jsonb_array_elements_text(coalesce(entry->'watch', '[]'::jsonb)) AS element(value);
      IF entry ? 'options' THEN
        SELECT coalesce(pg_catalog.array_agg(pg_catalog.lower(pg_catalog.btrim(element.value))), ARRAY[]::text[]) INTO offered
          FROM pg_catalog.jsonb_array_elements_text(entry->'options') AS element(value);
        IF NOT (watched <@ offered) THEN
          RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the value trigger of ' || who || ' watches for a value that is not one of its options';
        END IF;
      END IF;
      IF pg_catalog.cardinality(watched) > 0 THEN
        -- Words for entering and for leaving, because "It changed." would not be true of a named value.
        IF pg_catalog.jsonb_typeof(entry->'summary') IS DISTINCT FROM 'string' OR pg_catalog.btrim(entry->>'summary') = ''
           OR pg_catalog.jsonb_typeof(entry->'cleared') IS DISTINCT FROM 'string' OR pg_catalog.btrim(entry->>'cleared') = '' THEN
          RAISE EXCEPTION USING ERRCODE = '23514',
            MESSAGE = 'the value trigger of ' || who || ' watches for values, so it needs a summary and a cleared sentence';
        END IF;
      ELSIF entry ? 'summary' OR entry ? 'cleared' THEN
        RAISE EXCEPTION USING ERRCODE = '23514',
          MESSAGE = 'the value trigger of ' || who || ' watches for any change, so it takes no summary or cleared sentence';
      END IF;
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION catalog.check_trigger_entries() FROM PUBLIC;

-- ── The corrected entries ───────────────────────────────────────────────────
-- Curated models only, by slug and capability name; the order of the definitions and every other key are kept. A
-- proposed model is never touched.
UPDATE catalog.device_model AS model SET capability_definitions = (
  SELECT pg_catalog.jsonb_agg(definition.value || coalesce(change.patch, '{}'::jsonb) ORDER BY definition.position)
  FROM pg_catalog.jsonb_array_elements(model.capability_definitions) WITH ORDINALITY AS definition(value, position)
  LEFT JOIN (VALUES
    ('tuya-smoke-alarm', 'tuya.reading.alarm-state',
     '{"trigger":{"kind":"value","watch":["alarm"],"options":["alarm","normal"],"summary":"The alarm is sounding.","cleared":"The alarm stopped."}}'::jsonb),
    ('tuya-smoke-alarm', 'tuya.reading.smoke-level',        '{"trigger":{"kind":"threshold","above":0}}'::jsonb),
    ('tuya-smoke-alarm', 'tuya.reading.battery',
     '{"trigger":{"kind":"value","watch":["low"],"options":["low","middle","high"],"summary":"The battery is low.","cleared":"The battery is no longer low."}}'::jsonb),
    ('tuya-smoke-alarm', 'tuya.reading.battery-percentage', '{"trigger":{"kind":"threshold","below":20}}'::jsonb),
    ('tapo-p105',  'tapo.reading.power', '{"trigger":{"kind":"value"}}'::jsonb),
    ('tapo-l530e', 'tapo.reading.power', '{"trigger":{"kind":"value"}}'::jsonb),
    ('adxl345', 'i2c.event.knocked', '{"reports":"event"}'::jsonb),
    ('adxl345', 'i2c.event.tipped',  '{"reports":"event"}'::jsonb),
    ('adxl345', 'i2c.event.lifted',  '{"reports":"event"}'::jsonb),
    ('adxl345', 'i2c.event.carried', '{"reports":"event"}'::jsonb),
    ('tplink-tapo-c200',   'onvif.event-observation', '{"reports":"event"}'::jsonb),
    ('tplink-tapo-c520ws', 'onvif.event-observation', '{"reports":"event"}'::jsonb),
    ('respeaker-2mics-hat-v2', 'respeaker.microphone.transcript', '{"reports":"event"}'::jsonb),
    ('irobot-roomba-960', 'local.telemetry.robot-state',
     '{"trigger":{"kind":"event","sent":"when-something-happens","summary":"Started, stuck, an error, bin full, or back on the dock."}}'::jsonb)
  ) AS change(slug, name, patch) ON change.slug = model.slug AND change.name = definition.value->>'name')
WHERE model.origin = 'curated'
  AND model.slug IN ('tuya-smoke-alarm', 'tapo-p105', 'tapo-l530e', 'adxl345', 'tplink-tapo-c200', 'tplink-tapo-c520ws',
                     'respeaker-2mics-hat-v2', 'irobot-roomba-960');

-- The check is installed after the entries are corrected, and checks every curated model now: an entry left with an
-- event trigger on a state fails the migration as a whole.
CREATE TRIGGER device_model_trigger_entries
  BEFORE INSERT OR UPDATE OF capability_definitions ON catalog.device_model
  FOR EACH ROW EXECUTE FUNCTION catalog.check_trigger_entries();

UPDATE catalog.device_model SET capability_definitions = capability_definitions WHERE origin = 'curated';

-- ── The owner's settings that no longer apply ───────────────────────────────
-- For each installed device carrying a capability whose trigger kind changed above, the owner's setting for it is
-- dropped, except that a trigger the owner turned off stays off. Nothing wrote trigger_settings before this migration,
-- so this changes no row today; it is here so the rule holds on any database.
UPDATE app.installed_device AS device SET trigger_settings = coalesce((
  SELECT pg_catalog.jsonb_object_agg(setting.key, setting.value)
  FROM (
    SELECT entry.key,
           CASE WHEN entry.key = ANY (changed.names)
                THEN CASE WHEN entry.value->'enabled' = 'false'::jsonb THEN '{"enabled":false}'::jsonb END
                ELSE entry.value END AS value
    FROM pg_catalog.jsonb_each(device.trigger_settings) AS entry(key, value)
  ) AS setting
  WHERE setting.value IS NOT NULL), '{}'::jsonb)
FROM (SELECT ARRAY['tuya.reading.alarm-state', 'tuya.reading.smoke-level', 'tuya.reading.battery',
                   'tuya.reading.battery-percentage', 'tapo.reading.power'] AS names) AS changed
WHERE device.trigger_settings ?| changed.names
  AND EXISTS (SELECT 1 FROM catalog.device_model AS model
              WHERE model.slug IN ('tuya-smoke-alarm', 'tapo-p105', 'tapo-l530e') AND model.origin = 'curated'
                AND (model.id = device.device_model_id
                     OR model.id IN (SELECT part.device_model_id FROM app.installed_device_part AS part
                                     WHERE part.provider_id = device.provider_id)));

-- ── The last judgement ──────────────────────────────────────────────────────
ALTER TABLE app.installed_device
  ADD COLUMN trigger_state jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD CONSTRAINT installed_device_trigger_state_check CHECK (pg_catalog.jsonb_typeof(trigger_state) = 'object');

COMMENT ON COLUMN app.installed_device.trigger_state IS
  'Per capability name, the last reading judged against its threshold or value trigger: {inCondition, value, at}, and, when the judgement said, fired (whether that reading fired the trigger), id (its Observation) and recent (up to 20 readings judged before it, as {id, fired}). Written only by app.record_trigger_judgement and cleared only by app.set_trigger_setting; read only by app.take_trigger_judgement. Not part of any World view.';

-- The character agent's observation job takes the entry under a lock on the device's row (FOR NO KEY UPDATE), decides,
-- and records the new entry in the same transaction, so two jobs for one device take turns.
CREATE FUNCTION app.take_trigger_judgement(target_environment_id uuid, target_provider_id uuid, capability_name text)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  device_organization uuid;
  taken jsonb;
BEGIN
  SELECT d.organization_id INTO device_organization FROM app.installed_device AS d
  WHERE d.environment_id = target_environment_id AND d.provider_id = target_provider_id;
  IF NOT FOUND OR NOT (app.current_principal_type() = 'background_agent'
                       AND app.principal_has_environment_scope(device_organization, target_environment_id)
                       AND app.operation_is('character_write')) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'only the World''s character agent judges its devices'' readings';
  END IF;
  IF capability_name IS NULL OR pg_catalog.btrim(capability_name) = '' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'a judgement is for one capability, by name';
  END IF;
  SELECT d.trigger_state->capability_name INTO taken FROM app.installed_device AS d
  WHERE d.organization_id = device_organization AND d.environment_id = target_environment_id AND d.provider_id = target_provider_id
  -- Not FOR UPDATE: that would also hold back the inserts of the tables whose foreign keys reference this row.
  FOR NO KEY UPDATE;
  RETURN taken;
END;
$$;

REVOKE ALL ON FUNCTION app.take_trigger_judgement(uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.take_trigger_judgement(uuid, uuid, text) TO dead_reckoning_runtime;

-- Writes the entry only when its reading reached Animates after the one recorded, or at the same moment but is another
-- reading (another `id`), so a late job never replaces a newer judgement. The entry may also say whether the reading
-- fired (`fired`), which reading it was (`id`, an Observation id) and the readings judged just before it (`recent`, at
-- most 20 of {id, fired}); each is kept only when given.
CREATE FUNCTION app.record_trigger_judgement(target_environment_id uuid, target_provider_id uuid, capability_name text,
                                             judgement jsonb)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  device_organization uuid;
  judged_at timestamptz;
  item jsonb;
  kept jsonb;
  uuid_text constant text := '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
BEGIN
  SELECT d.organization_id INTO device_organization FROM app.installed_device AS d
  WHERE d.environment_id = target_environment_id AND d.provider_id = target_provider_id;
  IF NOT FOUND OR NOT (app.current_principal_type() = 'background_agent'
                       AND app.principal_has_environment_scope(device_organization, target_environment_id)
                       AND app.operation_is('character_write')) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'only the World''s character agent judges its devices'' readings';
  END IF;
  IF capability_name IS NULL OR pg_catalog.btrim(capability_name) = '' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'a judgement is for one capability, by name';
  END IF;
  IF pg_catalog.jsonb_typeof(judgement) IS DISTINCT FROM 'object'
     OR pg_catalog.jsonb_typeof(judgement->'inCondition') IS DISTINCT FROM 'boolean'
     OR pg_catalog.jsonb_typeof(judgement->'value') IS DISTINCT FROM 'string'
     OR pg_catalog.jsonb_typeof(judgement->'at') IS DISTINCT FROM 'string'
     OR (judgement ? 'fired' AND pg_catalog.jsonb_typeof(judgement->'fired') IS DISTINCT FROM 'boolean') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'a judgement is {inCondition, value, at} and, if it says, whether it fired (true or false)';
  END IF;
  BEGIN
    judged_at := (judgement->>'at')::timestamptz;
  EXCEPTION WHEN others THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'a judgement''s at is a time';
  END;
  IF judgement ? 'id' AND (pg_catalog.jsonb_typeof(judgement->'id') IS DISTINCT FROM 'string' OR (judgement->>'id') !~ uuid_text) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'a judgement''s id is the id of the Observation judged';
  END IF;
  IF judgement ? 'recent' THEN
    IF pg_catalog.jsonb_typeof(judgement->'recent') IS DISTINCT FROM 'array' OR pg_catalog.jsonb_array_length(judgement->'recent') > 20 THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'a judgement''s recent is a list of at most 20 readings';
    END IF;
    FOR item IN SELECT element.value FROM pg_catalog.jsonb_array_elements(judgement->'recent') AS element(value) LOOP
      IF pg_catalog.jsonb_typeof(item) IS DISTINCT FROM 'object' OR (item - 'id' - 'fired') <> '{}'::jsonb
         OR pg_catalog.jsonb_typeof(item->'id') IS DISTINCT FROM 'string' OR (item->>'id') !~ uuid_text
         OR pg_catalog.jsonb_typeof(item->'fired') IS DISTINCT FROM 'boolean' THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'each of a judgement''s recent readings is {id, fired}: an Observation id and true or false';
      END IF;
    END LOOP;
  END IF;
  kept := pg_catalog.jsonb_build_object('inCondition', judgement->'inCondition', 'value', judgement->'value', 'at', judgement->'at')
    || CASE WHEN judgement ? 'fired' THEN pg_catalog.jsonb_build_object('fired', judgement->'fired') ELSE '{}'::jsonb END
    || CASE WHEN judgement ? 'id' THEN pg_catalog.jsonb_build_object('id', judgement->'id') ELSE '{}'::jsonb END
    || CASE WHEN judgement ? 'recent' THEN pg_catalog.jsonb_build_object('recent', judgement->'recent') ELSE '{}'::jsonb END;
  UPDATE app.installed_device AS d
  SET trigger_state = pg_catalog.jsonb_set(d.trigger_state, ARRAY[capability_name], kept)
  WHERE d.organization_id = device_organization AND d.environment_id = target_environment_id AND d.provider_id = target_provider_id
    AND (NOT (d.trigger_state ? capability_name)
         OR (d.trigger_state->capability_name->>'at')::timestamptz < judged_at
         OR ((d.trigger_state->capability_name->>'at')::timestamptz = judged_at
             AND (judgement->'id') IS DISTINCT FROM (d.trigger_state->capability_name->'id')));
END;
$$;

REVOKE ALL ON FUNCTION app.record_trigger_judgement(uuid, uuid, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.record_trigger_judgement(uuid, uuid, text, jsonb) TO dead_reckoning_runtime;

-- ── The owner's trigger settings ────────────────────────────────────────────
-- One capability's setting: {enabled?, below?, above?, values?}. '{}' or null puts it back to the registry's default.
-- Every save and reset forgets the capability's last judgement, so its next reading is judged as a first reading.
CREATE FUNCTION app.set_trigger_setting(target_environment_id uuid, target_provider_id uuid, capability_name text,
                                        setting jsonb)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  device app.provider%ROWTYPE;
  entry jsonb;
  allowed text[];
  given text;
  item jsonb;
  offered text[];
  lower_limit jsonb;
  upper_limit jsonb;
BEGIN
  SELECT * INTO device FROM app.provider
  WHERE environment_id = target_environment_id AND id = target_provider_id AND removed_at IS NULL;
  IF NOT FOUND OR NOT (app.interactive_role_allows(device.organization_id, ARRAY['administrator'])
                       AND app.principal_has_environment_scope(device.organization_id, device.environment_id)
                       AND app.operation_is('action_approval')) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'only the owner changes when a device tells the World';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app.provider_capability AS c
                 WHERE c.organization_id = device.organization_id AND c.environment_id = device.environment_id
                   AND c.provider_id = device.id AND c.name = capability_name AND c.removed_at IS NULL) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'this device has no capability by that name';
  END IF;
  -- The registry's trigger for it: the device's own model first, then its parts.
  SELECT item_value->'trigger' INTO entry
  FROM app.installed_device AS d
  JOIN catalog.device_model AS m
    ON m.id = d.device_model_id
    OR m.id IN (SELECT part.device_model_id FROM app.installed_device_part AS part WHERE part.provider_id = d.provider_id)
  CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(m.capability_definitions) AS definition(item_value)
  WHERE d.provider_id = device.id AND item_value->>'name' = capability_name
    AND pg_catalog.jsonb_typeof(item_value->'trigger') = 'object'
  ORDER BY (m.id = d.device_model_id) DESC, m.id
  LIMIT 1;
  IF entry IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = capability_name || ' has no trigger to change';
  END IF;

  IF setting IS NOT NULL AND setting <> '{}'::jsonb THEN
    IF pg_catalog.jsonb_typeof(setting) <> 'object' THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'a trigger setting is an object';
    END IF;
    allowed := CASE entry->>'kind' WHEN 'threshold' THEN ARRAY['enabled', 'below', 'above']
                                   WHEN 'value' THEN ARRAY['enabled', 'values']
                                   ELSE ARRAY['enabled'] END;
    FOR given IN SELECT key FROM pg_catalog.jsonb_object_keys(setting) AS key LOOP
      IF NOT (given = ANY (allowed)) THEN
        RAISE EXCEPTION USING ERRCODE = '22023',
          MESSAGE = format('%s does not fit a %s trigger; it takes %s', given, entry->>'kind', pg_catalog.array_to_string(allowed, ', '));
      END IF;
    END LOOP;
    IF setting ? 'enabled' AND pg_catalog.jsonb_typeof(setting->'enabled') <> 'boolean' THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'a trigger is turned on or off';
    END IF;
    IF (setting ? 'below' AND pg_catalog.jsonb_typeof(setting->'below') <> 'number')
       OR (setting ? 'above' AND pg_catalog.jsonb_typeof(setting->'above') <> 'number') THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'a limit must be a number';
    END IF;
    -- The limits in force: the owner's where given, the registry's otherwise.
    lower_limit := coalesce(setting->'below', entry->'below');
    upper_limit := coalesce(setting->'above', entry->'above');
    IF (setting ? 'below' OR setting ? 'above') AND lower_limit IS NOT NULL AND upper_limit IS NOT NULL
       AND (lower_limit #>> '{}')::numeric >= (upper_limit #>> '{}')::numeric THEN
      RAISE EXCEPTION USING ERRCODE = '22023',
        MESSAGE = format('the lower limit (%s) must be under the upper one (%s)', lower_limit #>> '{}', upper_limit #>> '{}');
    END IF;
    IF setting ? 'values' THEN
      IF pg_catalog.jsonb_typeof(setting->'values') <> 'array' OR pg_catalog.jsonb_array_length(setting->'values') = 0 THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'choose at least one value to watch for';
      END IF;
      SELECT coalesce(pg_catalog.array_agg(pg_catalog.lower(pg_catalog.btrim(element.value))), ARRAY[]::text[]) INTO offered
        FROM pg_catalog.jsonb_array_elements_text(coalesce(entry->'options', '[]'::jsonb)) AS element(value);
      FOR item IN SELECT element.value FROM pg_catalog.jsonb_array_elements(setting->'values') AS element(value) LOOP
        IF pg_catalog.jsonb_typeof(item) <> 'string' OR pg_catalog.btrim(item #>> '{}') = '' THEN
          RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'each value to watch for is a word or number, as text';
        END IF;
        IF entry ? 'options' AND NOT (pg_catalog.lower(pg_catalog.btrim(item #>> '{}')) = ANY (offered)) THEN
          RAISE EXCEPTION USING ERRCODE = '22023',
            MESSAGE = format('%s is not a value this device reports; choose from %s', item #>> '{}',
                             pg_catalog.array_to_string(ARRAY(SELECT pg_catalog.jsonb_array_elements_text(entry->'options')), ', '));
        END IF;
      END LOOP;
    END IF;
  END IF;

  UPDATE app.installed_device AS d
  SET trigger_settings = CASE WHEN setting IS NULL OR setting = '{}'::jsonb THEN d.trigger_settings - capability_name
                              ELSE pg_catalog.jsonb_set(d.trigger_settings, ARRAY[capability_name], setting) END,
      trigger_state = d.trigger_state - capability_name,
      updated_at = now()
  WHERE d.organization_id = device.organization_id AND d.environment_id = device.environment_id AND d.provider_id = device.id;
END;
$$;

REVOKE ALL ON FUNCTION app.set_trigger_setting(uuid, uuid, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_trigger_setting(uuid, uuid, text, jsonb) TO dead_reckoning_runtime;

-- Down Migration

-- The owner's settings stay in trigger_settings, which 011 added; the settings the backfill dropped are not restored.
DROP FUNCTION app.set_trigger_setting(uuid, uuid, text, jsonb);
DROP FUNCTION app.record_trigger_judgement(uuid, uuid, text, jsonb);
DROP FUNCTION app.take_trigger_judgement(uuid, uuid, text);
ALTER TABLE app.installed_device DROP CONSTRAINT installed_device_trigger_state_check, DROP COLUMN trigger_state;

-- The check goes first, so the entries can go back to their event triggers.
DROP TRIGGER device_model_trigger_entries ON catalog.device_model;
DROP FUNCTION catalog.check_trigger_entries();

-- Each changed definition as 096 left it (096 changes no definition, so as 095 left it): the keys this migration set are taken out, and those it replaced put back.
UPDATE catalog.device_model AS model SET capability_definitions = (
  SELECT pg_catalog.jsonb_agg((definition.value - coalesce(change.removed, ARRAY[]::text[])) || coalesce(change.restored, '{}'::jsonb)
                              ORDER BY definition.position)
  FROM pg_catalog.jsonb_array_elements(model.capability_definitions) WITH ORDINALITY AS definition(value, position)
  LEFT JOIN (VALUES
    ('tuya-smoke-alarm', 'tuya.reading.alarm-state', ARRAY['trigger'],
     '{"trigger":{"kind":"event","summary":"The alarm state changed."}}'::jsonb),
    ('tuya-smoke-alarm', 'tuya.reading.smoke-level',        ARRAY['trigger'], NULL::jsonb),
    ('tuya-smoke-alarm', 'tuya.reading.battery',            ARRAY['trigger'], NULL::jsonb),
    ('tuya-smoke-alarm', 'tuya.reading.battery-percentage', ARRAY['trigger'], NULL::jsonb),
    ('tapo-p105',  'tapo.reading.power', ARRAY['trigger'], '{"trigger":{"kind":"event","summary":"The plug was turned on or off."}}'::jsonb),
    ('tapo-l530e', 'tapo.reading.power', ARRAY['trigger'], '{"trigger":{"kind":"event","summary":"The light was turned on or off."}}'::jsonb),
    ('adxl345', 'i2c.event.knocked', ARRAY['reports'], NULL::jsonb),
    ('adxl345', 'i2c.event.tipped',  ARRAY['reports'], NULL::jsonb),
    ('adxl345', 'i2c.event.lifted',  ARRAY['reports'], NULL::jsonb),
    ('adxl345', 'i2c.event.carried', ARRAY['reports'], NULL::jsonb),
    ('tplink-tapo-c200',   'onvif.event-observation', ARRAY['reports'], NULL::jsonb),
    ('tplink-tapo-c520ws', 'onvif.event-observation', ARRAY['reports'], NULL::jsonb),
    ('respeaker-2mics-hat-v2', 'respeaker.microphone.transcript', ARRAY['reports'], NULL::jsonb),
    ('irobot-roomba-960', 'local.telemetry.robot-state', ARRAY['trigger'],
     '{"trigger":{"kind":"event","summary":"Started, stuck, an error, bin full, or back on the dock."}}'::jsonb)
  ) AS change(slug, name, removed, restored) ON change.slug = model.slug AND change.name = definition.value->>'name')
WHERE model.origin = 'curated'
  AND model.slug IN ('tuya-smoke-alarm', 'tapo-p105', 'tapo-l530e', 'adxl345', 'tplink-tapo-c200', 'tplink-tapo-c520ws',
                     'respeaker-2mics-hat-v2', 'irobot-roomba-960');
