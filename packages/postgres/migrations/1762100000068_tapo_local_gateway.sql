-- Up Migration

-- Tapo plugs and lights through the Gateway, group 2: the database.
--
-- Adds the `tapo-local` protocol, extends the registry check for the `tapo` template (the Set_Template)
-- and gives the first two Tapo models their entries: the L530E colour bulb and the P105 plug.
--
-- Functions replaced here, and the migration each came from (read first, tasks 1.3 and 2.1):
--   catalog.check_gateway_ways()   1762100000057  (latest form; first form 1762100000031; not changed by 059 to 066)
-- Read and not changed:
--   app.list_gateway_devices(bytea)   1762100000057  (carries model.capability_definitions whole, so the `tapo` and `action` keys reach the Gateway)
--   catalog.check_action_entries()    1762100000059, last form 1762100000060  (a control's `action` is an ordinary entry)
--   catalog.check_verb_entries()      1762100000066
--   app.bounded_command(), app.action_command()  (a proposal for a control is stored as {"action": <do>, <setting>: <value>})
--
-- No table, column, grant or row-level security policy is added, changed or dropped.

-- ── The tapo-local protocol ─────────────────────────────────────────────────
-- A feature ending in ":*" is a pattern, as for tuya-cloud: a way may map "state:device_on" (a field the
-- device reports) or "set:brightness" (a control, with its Set_Template on the capability definition).
-- It holds no household value: the address, email and password are asked for on the Gateway's computer.
INSERT INTO catalog.connection_protocol (slug, version, name, summary, features, connection_fields, settings) VALUES (
  'tapo-local', 1,
  'Tapo (local network)',
  'A TP-Link Tapo plug or bulb, reached on the home network from the home computer with the owner''s own Tapo account.',
  $$ {
    "state:*": {"kind": "reading", "summary": "One field the device reports about itself, such as whether it is on."},
    "set:*": {"kind": "action", "summary": "A change to one or more of the device's fields."}
  } $$::jsonb,
  $$ {
    "address": {"label": "Device address on your network", "required": true},
    "email": {"label": "Tapo account email", "required": true},
    "password": {"label": "Tapo account password", "required": true, "secret": true}
  } $$::jsonb,
  $$ {
    "readSeconds": {"label": "Seconds between reads", "unit": "seconds", "min": 15, "max": 3600, "default": 60},
    "routineMinutes": {"label": "Minutes between routine readings", "unit": "minutes", "min": 15, "max": 1440, "default": 120},
    "settleSeconds": {"label": "Seconds to wait before reading after a command", "unit": "seconds", "min": 1, "max": 10, "default": 2},
    "minGapMillis": {"label": "Shortest time between calls to one device", "unit": "milliseconds", "min": 200, "max": 5000, "default": 500}
  } $$::jsonb
);

-- ── The registry check ──────────────────────────────────────────────────────
-- A copy of its latest form (1762100000057) with the `tapo` template rules added and nothing else:
-- a `tapo` key only on a physical action with an action entry; its fields each a fixed value or exactly one
-- {setting}; every {setting} naming a setting of the entry and every setting used; an `answer` that is one of
-- the fields and a State_Field the way reads (`state:<field>`); a `set:` feature that needs its entry and
-- template; two models may not give one capability name different templates; a template no way maps is refused.
CREATE OR REPLACE FUNCTION catalog.check_gateway_ways()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, catalog
AS $$
DECLARE
  way jsonb;
  protocol catalog.connection_protocol%ROWTYPE;
  mapped record;
  given record;
  other record;
  spec jsonb;
  capability jsonb;
  definition jsonb;
  command jsonb;
  amount numeric;
  tapo jsonb;
  field record;
  declared jsonb;
  setting_names text[];
  used text[];
  placeholder text;
BEGIN
  -- What a capability definition may say about Controls: one command with a value,
  -- sensitive (starts Off), and whether a read reports a state or an event.
  FOR definition IN SELECT element.value FROM pg_catalog.jsonb_array_elements(NEW.capability_definitions) AS element(value) LOOP
    CONTINUE WHEN pg_catalog.jsonb_typeof(definition) IS DISTINCT FROM 'object';
    IF definition ? 'command' THEN
      command := definition->'command';
      IF definition->>'kind' IS DISTINCT FROM 'physical_action' THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'only a physical action can carry a command: ' || coalesce(definition->>'name', '?');
      END IF;
      IF pg_catalog.jsonb_typeof(command) IS DISTINCT FROM 'object'
        OR (command - 'code' - 'value') <> '{}'::jsonb
        OR pg_catalog.jsonb_typeof(command->'code') IS DISTINCT FROM 'string'
        OR pg_catalog.btrim(command->>'code') = ''
        OR pg_catalog.length(command->>'code') > 80
        OR NOT (command ? 'value')
        OR coalesce(pg_catalog.jsonb_typeof(command->'value'), '') NOT IN ('boolean', 'number', 'string')
        OR (pg_catalog.jsonb_typeof(command->'value') = 'string' AND pg_catalog.length(command->>'value') > 80)
      THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'a command is one code and one fixed value (true or false, a number, or short text): ' || coalesce(definition->>'name', '?');
      END IF;
    END IF;
    IF definition ? 'sensitive' THEN
      IF pg_catalog.jsonb_typeof(definition->'sensitive') IS DISTINCT FROM 'boolean'
        OR definition->>'kind' IS DISTINCT FROM 'physical_action'
      THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'only a physical action can be marked sensitive, with true or false: ' || coalesce(definition->>'name', '?');
      END IF;
    END IF;
    IF definition ? 'reports' THEN
      IF definition->>'reports' IS NULL OR definition->>'reports' NOT IN ('state', 'event')
        OR pg_catalog.jsonb_typeof(definition->'reports') <> 'string'
        OR definition->>'kind' IS DISTINCT FROM 'read'
      THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'only a read can report a state or an event: ' || coalesce(definition->>'name', '?');
      END IF;
    END IF;
    -- A Tapo control's Set_Template: the State_Fields it sets, each a fixed value or one of its own settings,
    -- and the one State_Field whose reading answers the action.
    IF definition ? 'tapo' THEN
      tapo := definition->'tapo';
      IF definition->>'kind' IS DISTINCT FROM 'physical_action' THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'only a physical action can carry a tapo template: ' || coalesce(definition->>'name', '?');
      END IF;
      IF pg_catalog.jsonb_typeof(tapo) IS DISTINCT FROM 'object'
        OR (tapo - 'fields' - 'answer') <> '{}'::jsonb
        OR pg_catalog.jsonb_typeof(tapo->'fields') IS DISTINCT FROM 'object'
        OR tapo->'fields' = '{}'::jsonb
        OR pg_catalog.jsonb_typeof(tapo->'answer') IS DISTINCT FROM 'string'
      THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'a tapo template is its fields and the one field that answers: ' || coalesce(definition->>'name', '?');
      END IF;
      IF pg_catalog.jsonb_typeof(definition->'action') IS DISTINCT FROM 'object' THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'a control with a tapo template needs an action entry: ' || coalesce(definition->>'name', '?');
      END IF;
      IF NOT ((tapo->'fields') ? (tapo->>'answer')) THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the answer of ' || coalesce(definition->>'name', '?') || ' is not one of its fields';
      END IF;
      declared := coalesce(definition->'action'->'settings', '{}'::jsonb);
      setting_names := CASE WHEN pg_catalog.jsonb_typeof(declared) = 'object'
        THEN ARRAY(SELECT pg_catalog.jsonb_object_keys(declared)) ELSE ARRAY[]::text[] END;
      used := ARRAY[]::text[];
      FOR field IN SELECT f.key, f.value FROM pg_catalog.jsonb_each(tapo->'fields') AS f(key, value) LOOP
        IF field.key !~ '^[a-z][a-z0-9_]{0,39}$' THEN
          RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the field name ' || pg_catalog.left(field.key, 40) || ' of ' || coalesce(definition->>'name', '?') || ' is not allowed';
        END IF;
        IF pg_catalog.jsonb_typeof(field.value) NOT IN ('string', 'number', 'boolean') THEN
          RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the field ' || field.key || ' of ' || coalesce(definition->>'name', '?') || ' must be true or false, a number, or short text';
        END IF;
        IF pg_catalog.jsonb_typeof(field.value) = 'string' THEN
          IF pg_catalog.length(field.value #>> '{}') > 80 THEN
            RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the field ' || field.key || ' of ' || coalesce(definition->>'name', '?') || ' is too long';
          END IF;
          IF (field.value #>> '{}') ~ '[{}]' THEN
            IF (field.value #>> '{}') !~ '^\{[a-z][A-Za-z0-9]{0,29}\}$' THEN
              RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the field ' || field.key || ' of ' || coalesce(definition->>'name', '?') || ' must be a fixed value or exactly one {setting}';
            END IF;
            placeholder := pg_catalog.substr(field.value #>> '{}', 2, pg_catalog.length(field.value #>> '{}') - 2);
            IF NOT (placeholder = ANY (setting_names)) THEN
              RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the template of ' || coalesce(definition->>'name', '?') || ' uses {' || placeholder || '}, which is not one of its settings';
            END IF;
            used := used || placeholder;
          END IF;
        END IF;
      END LOOP;
      IF EXISTS (SELECT 1 FROM pg_catalog.unnest(setting_names) AS s(name) WHERE NOT (s.name = ANY (used))) THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'a setting of ' || coalesce(definition->>'name', '?') || ' is left out of its template';
      END IF;
    END IF;
    -- A capability name means one command in the whole registry.
    IF definition->>'kind' = 'physical_action' AND definition->>'name' IS NOT NULL THEN
      FOR other IN
        SELECT m.slug, d.value AS def, m.connections
        FROM catalog.device_model AS m
        CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(m.capability_definitions) AS d(value)
        WHERE m.id IS DISTINCT FROM NEW.id
          AND pg_catalog.jsonb_typeof(d.value) = 'object'
          AND d.value->>'name' = definition->>'name'
          AND d.value->>'kind' = 'physical_action'
      LOOP
        IF coalesce(other.def->'command', pg_catalog.to_jsonb(catalog.mapped_operation(other.connections, definition->>'name')))
           IS DISTINCT FROM
           coalesce(definition->'command', pg_catalog.to_jsonb(catalog.mapped_operation(NEW.connections, definition->>'name')))
        THEN
          RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the capability ' || (definition->>'name') || ' already means a different command in another model';
        END IF;
        IF (other.def->'tapo') IS DISTINCT FROM (definition->'tapo') THEN
          RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the capability ' || (definition->>'name') || ' already means a different command in another model';
        END IF;
      END LOOP;
    END IF;
  END LOOP;

  FOR way IN SELECT element.value FROM pg_catalog.jsonb_array_elements(NEW.connections) AS element(value) LOOP
    CONTINUE WHEN pg_catalog.jsonb_typeof(way) IS DISTINCT FROM 'object' OR NOT (way ? 'reachedBy');

    IF pg_catalog.jsonb_typeof(way->'reachedBy') <> 'array'
      OR pg_catalog.jsonb_array_length(way->'reachedBy') = 0
      OR EXISTS (
        SELECT 1 FROM pg_catalog.jsonb_array_elements(way->'reachedBy') AS reached(value)
        WHERE pg_catalog.jsonb_typeof(reached.value) <> 'string' OR (reached.value #>> '{}') NOT IN ('board', 'gateway')
      )
    THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'reachedBy must list board, gateway, or both';
    END IF;
    CONTINUE WHEN NOT ((way->'reachedBy') ? 'gateway');

    SELECT p.* INTO protocol FROM catalog.connection_protocol AS p WHERE p.slug = way->>'protocol';
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'a way to connect through a gateway must name a known protocol';
    END IF;

    IF way ? 'features' THEN
      IF pg_catalog.jsonb_typeof(way->'features') <> 'object' THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'features must map protocol features to capabilities';
      END IF;
      FOR mapped IN SELECT f.key, f.value FROM pg_catalog.jsonb_each(way->'features') AS f(key, value) LOOP
        spec := protocol.features -> mapped.key;
        IF spec IS NULL OR pg_catalog.right(mapped.key, 2) = ':*' THEN
          -- A pattern feature ("status:*") takes any code after its prefix.
          spec := NULL;
          SELECT p.value INTO spec
          FROM pg_catalog.jsonb_each(protocol.features) AS p(key, value)
          WHERE pg_catalog.right(p.key, 2) = ':*'
            AND pg_catalog.left(mapped.key, pg_catalog.length(p.key) - 1) = pg_catalog.left(p.key, pg_catalog.length(p.key) - 1)
            AND pg_catalog.length(mapped.key) > pg_catalog.length(p.key) - 1
            AND pg_catalog.right(mapped.key, 2) <> ':*'
          LIMIT 1;
        END IF;
        IF spec IS NULL THEN
          RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the ' || protocol.slug || ' protocol has no feature ' || mapped.key;
        END IF;
        IF pg_catalog.jsonb_typeof(mapped.value) <> 'string' THEN
          RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'feature ' || mapped.key || ' must map to a capability name';
        END IF;
        SELECT c.value INTO capability
        FROM pg_catalog.jsonb_array_elements(NEW.capability_definitions) AS c(value)
        WHERE c.value->>'name' = (mapped.value #>> '{}')
        LIMIT 1;
        IF capability IS NULL THEN
          RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'feature ' || mapped.key || ' maps to a capability this model does not have';
        END IF;
        IF (spec->>'kind' IN ('reading', 'event')) IS DISTINCT FROM (capability->>'kind' = 'read') THEN
          RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'feature ' || mapped.key || ' maps to a capability of a different kind';
        END IF;
        -- A tapo-local control (set:<name>) needs its action entry and template, and the State_Field that
        -- answers it must be one this way reads (state:<field>).
        IF protocol.slug = 'tapo-local' AND pg_catalog.left(mapped.key, 4) = 'set:' THEN
          IF capability->>'kind' IS DISTINCT FROM 'physical_action' THEN
            RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'feature ' || mapped.key || ' maps to a capability of a different kind';
          END IF;
          IF NOT (capability ? 'tapo') OR NOT (capability ? 'action') THEN
            RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'feature ' || mapped.key || ' needs a capability with its action entry and its tapo template';
          END IF;
          IF pg_catalog.jsonb_typeof(capability->'tapo'->'answer') = 'string'
             AND NOT ((way->'features') ? ('state:' || (capability->'tapo'->>'answer'))) THEN
            RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the answer of ' || (capability->>'name') || ' is not a field this way reads';
          END IF;
        END IF;
        -- A feature with a colon names a Status_Code, a Command_Code or a Door_Lock_Operation.
        IF spec->>'kind' = 'action' AND pg_catalog.strpos(mapped.key, ':') > 0 THEN
          IF capability->>'kind' IS DISTINCT FROM 'physical_action' THEN
            RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'feature ' || mapped.key || ' maps to a capability of a different kind';
          END IF;
          IF pg_catalog.left(mapped.key, 8) = 'command:' AND NOT (capability ? 'command') THEN
            RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'feature ' || mapped.key || ' needs a capability with its command code and value';
          END IF;
          IF pg_catalog.left(mapped.key, 10) = 'operation:' AND capability ? 'command' THEN
            RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'feature ' || mapped.key || ' is a fixed operation and takes no command';
          END IF;
        END IF;
      END LOOP;
    END IF;

    IF way ? 'defaults' THEN
      IF pg_catalog.jsonb_typeof(way->'defaults') <> 'object' THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'defaults must be an object';
      END IF;
      FOR given IN SELECT d.key, d.value FROM pg_catalog.jsonb_each(way->'defaults') AS d(key, value) LOOP
        IF protocol.connection_fields ? given.key THEN
          IF coalesce((protocol.connection_fields->given.key->>'secret')::boolean, false) THEN
            RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'a registry entry cannot give a default for the secret field ' || given.key;
          END IF;
          IF pg_catalog.jsonb_typeof(given.value) NOT IN ('string', 'number') THEN
            RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the default for ' || given.key || ' must be text or a number';
          END IF;
        ELSIF protocol.settings ? given.key THEN
          IF pg_catalog.jsonb_typeof(given.value) <> 'number' THEN
            RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the default for ' || given.key || ' must be a number';
          END IF;
          amount := (given.value #>> '{}')::numeric;
          IF amount < (protocol.settings->given.key->>'min')::numeric OR amount > (protocol.settings->given.key->>'max')::numeric THEN
            RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the default for ' || given.key || ' is outside its range';
          END IF;
        ELSE
          RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the ' || protocol.slug || ' protocol has no field or setting ' || given.key;
        END IF;
      END LOOP;
    END IF;
  END LOOP;

  -- A command that no way maps would never run: refuse it rather than keep it.
  FOR definition IN SELECT element.value FROM pg_catalog.jsonb_array_elements(NEW.capability_definitions) AS element(value) LOOP
    CONTINUE WHEN pg_catalog.jsonb_typeof(definition) IS DISTINCT FROM 'object' OR NOT (definition ? 'command');
    IF NOT EXISTS (
      SELECT 1
      FROM pg_catalog.jsonb_array_elements(NEW.connections) AS w(value)
      CROSS JOIN LATERAL pg_catalog.jsonb_each_text(
        CASE WHEN pg_catalog.jsonb_typeof(w.value->'features') = 'object' THEN w.value->'features' ELSE '{}'::jsonb END) AS f(key, value)
      WHERE pg_catalog.jsonb_typeof(w.value) = 'object' AND f.key LIKE 'command:%' AND f.value = definition->>'name'
    ) THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the command of ' || coalesce(definition->>'name', '?') || ' is not mapped by any way to connect';
    END IF;
  END LOOP;
  -- A template that no way maps would never run: refuse it rather than keep it.
  FOR definition IN SELECT element.value FROM pg_catalog.jsonb_array_elements(NEW.capability_definitions) AS element(value) LOOP
    CONTINUE WHEN pg_catalog.jsonb_typeof(definition) IS DISTINCT FROM 'object' OR NOT (definition ? 'tapo');
    IF NOT EXISTS (
      SELECT 1
      FROM pg_catalog.jsonb_array_elements(NEW.connections) AS w(value)
      CROSS JOIN LATERAL pg_catalog.jsonb_each_text(
        CASE WHEN pg_catalog.jsonb_typeof(w.value->'features') = 'object' THEN w.value->'features' ELSE '{}'::jsonb END) AS f(key, value)
      WHERE pg_catalog.jsonb_typeof(w.value) = 'object' AND f.key LIKE 'set:%' AND f.value = definition->>'name'
    ) THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the tapo template of ' || coalesce(definition->>'name', '?') || ' is not mapped by any way to connect';
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;

-- ── The two first models ────────────────────────────────────────────────────
-- Names, ranges and State_Fields are those recorded in docs/devices/tapo-local.md (read from python-kasa
-- 0.12.0 and its supported-devices page). Not yet verified on a real unit: each State_Field name, the
-- white temperature range (2500 to 6500 K is the library's default) and whether a device that is off takes a
-- brightness or colour change (the set controls also send device_on: true). The live check corrects them.
-- A control's switch value is the word on or off; the Gateway turns it into true or false for device_on.
-- Set colour names color_temp 0 in its template: the bulb takes a colour only when no white temperature is set
-- (python-kasa's set_hsv sends color_temp 0 for the same reason), so the Gateway sends exactly the template and adds nothing.
-- Every control returns a reading, so the Mate that proposed it is told the fresh state once.
INSERT INTO catalog.device_model (
  slug, manufacturer, model, name, adapter_kind, category, connection_type, connection_detail, device_type,
  capability_definitions, connections, public_notes
) VALUES (
  'tapo-l530e', 'TP-Link', 'Tapo L530E', 'Tapo L530E colour bulb', 'tapo_local',
  'Smart colour bulb', 'local_bridge', 'The Tapo local protocol on the home network, reached by a gateway at home.', 'light',
  $$[
    {"name":"tapo.reading.power","kind":"read","verbs":["measures"],"summary":"Whether the light is on or off.","trigger":{"kind":"event","summary":"The light was turned on or off."}},
    {"name":"tapo.reading.brightness","kind":"read","verbs":["measures"],"summary":"How bright the light is, from 1 to 100 percent."},
    {"name":"tapo.reading.white-temperature","kind":"read","verbs":["measures"],"summary":"The light's white temperature in kelvin; 0 when it shows a colour."},
    {"name":"tapo.reading.hue","kind":"read","verbs":["measures"],"summary":"The light's colour as a hue from 0 to 360 degrees."},
    {"name":"tapo.reading.saturation","kind":"read","verbs":["measures"],"summary":"How strong the light's colour is, from 0 to 100 percent."},
    {"name":"tapo.action.switch","kind":"physical_action","verbs":["switches"],"summary":"Turn the light on or off.",
     "action":{"label":"turning the light {power}","does":"Turns the light on or off.","do":"tapo-switch",
               "settings":{"power":{"type":"choice","label":"Power","choices":["on","off"],"default":"on"}},
               "returns":"reading","within":10},
     "tapo":{"fields":{"device_on":"{power}"},"answer":"device_on"}},
    {"name":"tapo.action.set-brightness","kind":"physical_action","verbs":["switches"],"summary":"Set how bright the light is, from 1 to 100 percent. Turns the light on.",
     "action":{"label":"setting the light to {brightness} percent","does":"Sets the brightness and turns the light on.","do":"tapo-set-brightness",
               "settings":{"brightness":{"type":"number","label":"Brightness","unit":"percent","min":1,"max":100,"step":1,"default":50}},
               "returns":"reading","within":10},
     "tapo":{"fields":{"device_on":true,"brightness":"{brightness}"},"answer":"brightness"}},
    {"name":"tapo.action.set-white-temperature","kind":"physical_action","verbs":["switches"],"summary":"Set the light's white temperature, from warm (low) to cool (high). Turns the light on.",
     "action":{"label":"setting the light's white temperature to {kelvin} kelvin","does":"Sets the white temperature and turns the light on.","do":"tapo-set-white-temperature",
               "settings":{"kelvin":{"type":"number","label":"White temperature","unit":"kelvin","min":2500,"max":6500,"step":100,"default":2700}},
               "returns":"reading","within":10},
     "tapo":{"fields":{"device_on":true,"color_temp":"{kelvin}"},"answer":"color_temp"}},
    {"name":"tapo.action.set-colour","kind":"physical_action","verbs":["switches"],"summary":"Set the light's colour as a hue and a saturation. Turns the light on and leaves its brightness as it is.",
     "action":{"label":"setting the light's colour to hue {hue}, saturation {saturation}","does":"Sets the colour and turns the light on.","do":"tapo-set-colour",
               "settings":{"hue":{"type":"number","label":"Hue","unit":"degrees","min":0,"max":360,"step":1,"default":120},
                           "saturation":{"type":"number","label":"Saturation","unit":"percent","min":0,"max":100,"step":1,"default":100}},
               "returns":"reading","within":10},
     "tapo":{"fields":{"device_on":true,"hue":"{hue}","saturation":"{saturation}","color_temp":0},"answer":"hue"}}
  ]$$::jsonb,
  $$[{
    "via": "wifi", "reachedBy": ["gateway"], "protocol": "tapo-local",
    "summary": "Over Wi-Fi on the home network, reached by a gateway at home.",
    "features": {
      "state:device_on": "tapo.reading.power",
      "state:brightness": "tapo.reading.brightness",
      "state:color_temp": "tapo.reading.white-temperature",
      "state:hue": "tapo.reading.hue",
      "state:saturation": "tapo.reading.saturation",
      "set:switch": "tapo.action.switch",
      "set:brightness": "tapo.action.set-brightness",
      "set:white-temperature": "tapo.action.set-white-temperature",
      "set:colour": "tapo.action.set-colour"
    }
  }]$$::jsonb,
  'Reports whether it is on, its brightness, white temperature and colour. Setting brightness, white temperature or colour also turns the light on. Its State_Fields and ranges are read from the library and confirmed on a real unit.'
);

-- The plug reports whether it is on and nothing else (this model gives no power use). Its switch is
-- sensitive, so it starts Off: a plug switches whatever is plugged into it, which the system cannot know.
INSERT INTO catalog.device_model (
  slug, manufacturer, model, name, adapter_kind, category, connection_type, connection_detail, device_type,
  capability_definitions, connections, public_notes
) VALUES (
  'tapo-p105', 'TP-Link', 'Tapo P105', 'Tapo P105 smart plug', 'tapo_local',
  'Smart plug', 'local_bridge', 'The Tapo local protocol on the home network, reached by a gateway at home.', 'switch',
  $$[
    {"name":"tapo.reading.power","kind":"read","verbs":["measures"],"summary":"Whether the plug is on or off.","trigger":{"kind":"event","summary":"The plug was turned on or off."}},
    {"name":"tapo.action.switch","kind":"physical_action","sensitive":true,"verbs":["switches"],"summary":"Turn the plug on or off. It switches whatever is plugged into it.",
     "action":{"label":"turning the plug {power}","does":"Turns the plug on or off, and so whatever is plugged into it.","do":"tapo-switch",
               "settings":{"power":{"type":"choice","label":"Power","choices":["on","off"],"default":"on"}},
               "returns":"reading","within":10},
     "tapo":{"fields":{"device_on":"{power}"},"answer":"device_on"}}
  ]$$::jsonb,
  $$[{
    "via": "wifi", "reachedBy": ["gateway"], "protocol": "tapo-local",
    "summary": "Over Wi-Fi on the home network, reached by a gateway at home.",
    "features": {
      "state:device_on": "tapo.reading.power",
      "set:switch": "tapo.action.switch"
    }
  }]$$::jsonb,
  'Reports whether it is on. It reports no power use. Its switch is off until the owner turns it on, because it switches whatever is plugged into it.'
);

-- Down Migration

-- A Tapo device is removed with its model, as for Tuya: the model rows cannot be deleted while a device uses
-- them, so a World that added one removes it first.
DELETE FROM catalog.device_model WHERE slug IN ('tapo-l530e', 'tapo-p105');
DELETE FROM catalog.connection_protocol WHERE slug = 'tapo-local';

-- The check function, as it was in 1762100000057.
CREATE OR REPLACE FUNCTION catalog.check_gateway_ways()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, catalog
AS $$
DECLARE
  way jsonb;
  protocol catalog.connection_protocol%ROWTYPE;
  mapped record;
  given record;
  other record;
  spec jsonb;
  capability jsonb;
  definition jsonb;
  command jsonb;
  amount numeric;
BEGIN
  -- What a capability definition may say about Controls: one command with a value,
  -- sensitive (starts Off), and whether a read reports a state or an event.
  FOR definition IN SELECT element.value FROM pg_catalog.jsonb_array_elements(NEW.capability_definitions) AS element(value) LOOP
    CONTINUE WHEN pg_catalog.jsonb_typeof(definition) IS DISTINCT FROM 'object';
    IF definition ? 'command' THEN
      command := definition->'command';
      IF definition->>'kind' IS DISTINCT FROM 'physical_action' THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'only a physical action can carry a command: ' || coalesce(definition->>'name', '?');
      END IF;
      IF pg_catalog.jsonb_typeof(command) IS DISTINCT FROM 'object'
        OR (command - 'code' - 'value') <> '{}'::jsonb
        OR pg_catalog.jsonb_typeof(command->'code') IS DISTINCT FROM 'string'
        OR pg_catalog.btrim(command->>'code') = ''
        OR pg_catalog.length(command->>'code') > 80
        OR NOT (command ? 'value')
        OR coalesce(pg_catalog.jsonb_typeof(command->'value'), '') NOT IN ('boolean', 'number', 'string')
        OR (pg_catalog.jsonb_typeof(command->'value') = 'string' AND pg_catalog.length(command->>'value') > 80)
      THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'a command is one code and one fixed value (true or false, a number, or short text): ' || coalesce(definition->>'name', '?');
      END IF;
    END IF;
    IF definition ? 'sensitive' THEN
      IF pg_catalog.jsonb_typeof(definition->'sensitive') IS DISTINCT FROM 'boolean'
        OR definition->>'kind' IS DISTINCT FROM 'physical_action'
      THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'only a physical action can be marked sensitive, with true or false: ' || coalesce(definition->>'name', '?');
      END IF;
    END IF;
    IF definition ? 'reports' THEN
      IF definition->>'reports' IS NULL OR definition->>'reports' NOT IN ('state', 'event')
        OR pg_catalog.jsonb_typeof(definition->'reports') <> 'string'
        OR definition->>'kind' IS DISTINCT FROM 'read'
      THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'only a read can report a state or an event: ' || coalesce(definition->>'name', '?');
      END IF;
    END IF;
    -- A capability name means one command in the whole registry.
    IF definition->>'kind' = 'physical_action' AND definition->>'name' IS NOT NULL THEN
      FOR other IN
        SELECT m.slug, d.value AS def, m.connections
        FROM catalog.device_model AS m
        CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(m.capability_definitions) AS d(value)
        WHERE m.id IS DISTINCT FROM NEW.id
          AND pg_catalog.jsonb_typeof(d.value) = 'object'
          AND d.value->>'name' = definition->>'name'
          AND d.value->>'kind' = 'physical_action'
      LOOP
        IF coalesce(other.def->'command', pg_catalog.to_jsonb(catalog.mapped_operation(other.connections, definition->>'name')))
           IS DISTINCT FROM
           coalesce(definition->'command', pg_catalog.to_jsonb(catalog.mapped_operation(NEW.connections, definition->>'name')))
        THEN
          RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the capability ' || (definition->>'name') || ' already means a different command in another model';
        END IF;
      END LOOP;
    END IF;
  END LOOP;

  FOR way IN SELECT element.value FROM pg_catalog.jsonb_array_elements(NEW.connections) AS element(value) LOOP
    CONTINUE WHEN pg_catalog.jsonb_typeof(way) IS DISTINCT FROM 'object' OR NOT (way ? 'reachedBy');

    IF pg_catalog.jsonb_typeof(way->'reachedBy') <> 'array'
      OR pg_catalog.jsonb_array_length(way->'reachedBy') = 0
      OR EXISTS (
        SELECT 1 FROM pg_catalog.jsonb_array_elements(way->'reachedBy') AS reached(value)
        WHERE pg_catalog.jsonb_typeof(reached.value) <> 'string' OR (reached.value #>> '{}') NOT IN ('board', 'gateway')
      )
    THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'reachedBy must list board, gateway, or both';
    END IF;
    CONTINUE WHEN NOT ((way->'reachedBy') ? 'gateway');

    SELECT p.* INTO protocol FROM catalog.connection_protocol AS p WHERE p.slug = way->>'protocol';
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'a way to connect through a gateway must name a known protocol';
    END IF;

    IF way ? 'features' THEN
      IF pg_catalog.jsonb_typeof(way->'features') <> 'object' THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'features must map protocol features to capabilities';
      END IF;
      FOR mapped IN SELECT f.key, f.value FROM pg_catalog.jsonb_each(way->'features') AS f(key, value) LOOP
        spec := protocol.features -> mapped.key;
        IF spec IS NULL OR pg_catalog.right(mapped.key, 2) = ':*' THEN
          -- A pattern feature ("status:*") takes any code after its prefix.
          spec := NULL;
          SELECT p.value INTO spec
          FROM pg_catalog.jsonb_each(protocol.features) AS p(key, value)
          WHERE pg_catalog.right(p.key, 2) = ':*'
            AND pg_catalog.left(mapped.key, pg_catalog.length(p.key) - 1) = pg_catalog.left(p.key, pg_catalog.length(p.key) - 1)
            AND pg_catalog.length(mapped.key) > pg_catalog.length(p.key) - 1
            AND pg_catalog.right(mapped.key, 2) <> ':*'
          LIMIT 1;
        END IF;
        IF spec IS NULL THEN
          RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the ' || protocol.slug || ' protocol has no feature ' || mapped.key;
        END IF;
        IF pg_catalog.jsonb_typeof(mapped.value) <> 'string' THEN
          RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'feature ' || mapped.key || ' must map to a capability name';
        END IF;
        SELECT c.value INTO capability
        FROM pg_catalog.jsonb_array_elements(NEW.capability_definitions) AS c(value)
        WHERE c.value->>'name' = (mapped.value #>> '{}')
        LIMIT 1;
        IF capability IS NULL THEN
          RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'feature ' || mapped.key || ' maps to a capability this model does not have';
        END IF;
        IF (spec->>'kind' IN ('reading', 'event')) IS DISTINCT FROM (capability->>'kind' = 'read') THEN
          RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'feature ' || mapped.key || ' maps to a capability of a different kind';
        END IF;
        -- A feature with a colon names a Status_Code, a Command_Code or a Door_Lock_Operation.
        IF spec->>'kind' = 'action' AND pg_catalog.strpos(mapped.key, ':') > 0 THEN
          IF capability->>'kind' IS DISTINCT FROM 'physical_action' THEN
            RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'feature ' || mapped.key || ' maps to a capability of a different kind';
          END IF;
          IF pg_catalog.left(mapped.key, 8) = 'command:' AND NOT (capability ? 'command') THEN
            RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'feature ' || mapped.key || ' needs a capability with its command code and value';
          END IF;
          IF pg_catalog.left(mapped.key, 10) = 'operation:' AND capability ? 'command' THEN
            RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'feature ' || mapped.key || ' is a fixed operation and takes no command';
          END IF;
        END IF;
      END LOOP;
    END IF;

    IF way ? 'defaults' THEN
      IF pg_catalog.jsonb_typeof(way->'defaults') <> 'object' THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'defaults must be an object';
      END IF;
      FOR given IN SELECT d.key, d.value FROM pg_catalog.jsonb_each(way->'defaults') AS d(key, value) LOOP
        IF protocol.connection_fields ? given.key THEN
          IF coalesce((protocol.connection_fields->given.key->>'secret')::boolean, false) THEN
            RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'a registry entry cannot give a default for the secret field ' || given.key;
          END IF;
          IF pg_catalog.jsonb_typeof(given.value) NOT IN ('string', 'number') THEN
            RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the default for ' || given.key || ' must be text or a number';
          END IF;
        ELSIF protocol.settings ? given.key THEN
          IF pg_catalog.jsonb_typeof(given.value) <> 'number' THEN
            RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the default for ' || given.key || ' must be a number';
          END IF;
          amount := (given.value #>> '{}')::numeric;
          IF amount < (protocol.settings->given.key->>'min')::numeric OR amount > (protocol.settings->given.key->>'max')::numeric THEN
            RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the default for ' || given.key || ' is outside its range';
          END IF;
        ELSE
          RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the ' || protocol.slug || ' protocol has no field or setting ' || given.key;
        END IF;
      END LOOP;
    END IF;
  END LOOP;

  -- A command that no way maps would never run: refuse it rather than keep it.
  FOR definition IN SELECT element.value FROM pg_catalog.jsonb_array_elements(NEW.capability_definitions) AS element(value) LOOP
    CONTINUE WHEN pg_catalog.jsonb_typeof(definition) IS DISTINCT FROM 'object' OR NOT (definition ? 'command');
    IF NOT EXISTS (
      SELECT 1
      FROM pg_catalog.jsonb_array_elements(NEW.connections) AS w(value)
      CROSS JOIN LATERAL pg_catalog.jsonb_each_text(
        CASE WHEN pg_catalog.jsonb_typeof(w.value->'features') = 'object' THEN w.value->'features' ELSE '{}'::jsonb END) AS f(key, value)
      WHERE pg_catalog.jsonb_typeof(w.value) = 'object' AND f.key LIKE 'command:%' AND f.value = definition->>'name'
    ) THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the command of ' || coalesce(definition->>'name', '?') || ' is not mapped by any way to connect';
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;
