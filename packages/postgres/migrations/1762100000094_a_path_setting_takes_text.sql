-- Up Migration

-- Camera detections with clips (Requirement 7.7): a registry entry may give its own default for a setting whose unit is
-- `path`, such as `clipStreamPath`, as non-empty text without spaces (at most 200 characters). Every other setting still
-- takes a number within its range. catalog.check_gateway_ways is an exact copy of 1762100000080's with the changed lines
-- marked; the Down section restores 080's. No table, policy or grant changes.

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
        OR coalesce(definition->>'kind', '') NOT IN ('physical_action', 'read')
      THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'only a physical action or a read can be marked sensitive, with true or false: ' || coalesce(definition->>'name', '?');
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
    -- A Mate knows its Body: what a capability is for (`purpose`, on any capability) and, for a read, how what it
    -- senses reaches its Mate (`reachesAs`), each one line of plain text.
    IF definition ? 'purpose' AND (pg_catalog.jsonb_typeof(definition->'purpose') IS DISTINCT FROM 'string'
                                   OR pg_catalog.btrim(definition->>'purpose') = ''
                                   OR pg_catalog.length(definition->>'purpose') > 200
                                   OR (definition->>'purpose') ~ '[\r\n]') THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'what ' || coalesce(definition->>'name', '?') || ' is for must be one line of 1 to 200 characters';
    END IF;
    -- changed: A Mate learns its own Body: what can go wrong when a physical action runs (`risk`), none, low or high.
    IF definition ? 'risk' AND (definition->>'kind' IS DISTINCT FROM 'physical_action'  -- changed
                                OR pg_catalog.jsonb_typeof(definition->'risk') IS DISTINCT FROM 'string'  -- changed
                                OR definition->>'risk' NOT IN ('none', 'low', 'high')) THEN  -- changed
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'only a physical action has a risk, and it is none, low or high: ' || coalesce(definition->>'name', '?');  -- changed
    END IF;  -- changed
    IF definition ? 'reachesAs' AND (definition->>'kind' IS DISTINCT FROM 'read'
                                     OR pg_catalog.jsonb_typeof(definition->'reachesAs') IS DISTINCT FROM 'string'
                                     OR pg_catalog.btrim(definition->>'reachesAs') = ''
                                     OR pg_catalog.length(definition->>'reachesAs') > 120
                                     OR (definition->>'reachesAs') ~ '[\r\n]') THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'only a read says how it reaches its Mate, in one line of 1 to 120 characters: ' || coalesce(definition->>'name', '?');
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
        -- Camera detections with clips (Requirement 7.7): a stream path setting takes a non-empty text default.
        ELSIF protocol.settings ? given.key AND protocol.settings->given.key->>'unit' = 'path' THEN
          IF pg_catalog.jsonb_typeof(given.value) <> 'string' OR pg_catalog.btrim(given.value #>> '{}') = ''
             OR (given.value #>> '{}') ~ '\s' OR pg_catalog.length(given.value #>> '{}') > 200 THEN
            RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the default for ' || given.key || ' must be a path: short text without spaces';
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

-- Down Migration

-- catalog.check_gateway_ways exactly as 1762100000080 has it.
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
        OR coalesce(definition->>'kind', '') NOT IN ('physical_action', 'read')
      THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'only a physical action or a read can be marked sensitive, with true or false: ' || coalesce(definition->>'name', '?');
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
    -- A Mate knows its Body: what a capability is for (`purpose`, on any capability) and, for a read, how what it
    -- senses reaches its Mate (`reachesAs`), each one line of plain text.
    IF definition ? 'purpose' AND (pg_catalog.jsonb_typeof(definition->'purpose') IS DISTINCT FROM 'string'
                                   OR pg_catalog.btrim(definition->>'purpose') = ''
                                   OR pg_catalog.length(definition->>'purpose') > 200
                                   OR (definition->>'purpose') ~ '[\r\n]') THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'what ' || coalesce(definition->>'name', '?') || ' is for must be one line of 1 to 200 characters';
    END IF;
    -- changed: A Mate learns its own Body: what can go wrong when a physical action runs (`risk`), none, low or high.
    IF definition ? 'risk' AND (definition->>'kind' IS DISTINCT FROM 'physical_action'  -- changed
                                OR pg_catalog.jsonb_typeof(definition->'risk') IS DISTINCT FROM 'string'  -- changed
                                OR definition->>'risk' NOT IN ('none', 'low', 'high')) THEN  -- changed
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'only a physical action has a risk, and it is none, low or high: ' || coalesce(definition->>'name', '?');  -- changed
    END IF;  -- changed
    IF definition ? 'reachesAs' AND (definition->>'kind' IS DISTINCT FROM 'read'
                                     OR pg_catalog.jsonb_typeof(definition->'reachesAs') IS DISTINCT FROM 'string'
                                     OR pg_catalog.btrim(definition->>'reachesAs') = ''
                                     OR pg_catalog.length(definition->>'reachesAs') > 120
                                     OR (definition->>'reachesAs') ~ '[\r\n]') THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'only a read says how it reaches its Mate, in one line of 1 to 120 characters: ' || coalesce(definition->>'name', '?');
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
