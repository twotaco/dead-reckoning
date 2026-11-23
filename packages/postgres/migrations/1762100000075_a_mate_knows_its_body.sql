-- Up Migration

-- A Mate knows its Body, group 1: the registry and the database.
--
-- A registry capability may say what a Mate may use it for (`purpose`), a read may say how what it senses reaches its
-- Mate (`reachesAs`), and an action that gives something back may say how often one Mate may use it for itself
-- (`action.useInterval`). A Mate's proposal may be For_Itself: its result reaches only that Mate and no Outcome_Line is
-- posted. The Channel reads all of this; nothing here is written for one device model, one Mate or one World.
--
-- Functions read first, and the migration each one's latest form came from:
--   catalog.check_action_entries()            1762100000074  (replaced: a copy with one rule added, `useInterval`, when
--                                                             present, is a whole number of seconds from 10 to 3600 on
--                                                             an action that returns something; nothing else changed)
--   catalog.check_gateway_ways()              1762100000074  (replaced: a copy with one rule added, `purpose` and
--                                                             `reachesAs` are each one short line of text, and only a
--                                                             read has `reachesAs`; nothing else changed)
--   app.propose_device_action(... 14 arguments)
--                                             1762100000074  (read, not changed: app.mark_for_itself is called after it
--                                                             in the same transaction. Its message_id may be NULL, which
--                                                             a For_Itself use with no Channel line stores)
--   app.claim_device_action()                 1762100000072  (read, not changed. Beside it, a new overload
--                                                             app.claim_device_action(which text): an exact copy of
--                                                             072's body with one condition added, so a board's speech
--                                                             loop claims only Speak_Actions ('speak') and its main loop
--                                                             everything else (any other value); NULL claims as the
--                                                             0-argument form does. The long-poll claim calls either
--                                                             again every half second, each call its own transaction)
--
-- No table is created. No row-level security policy is created, changed or dropped, and no grant is added on a
-- table. The new function is revoked from PUBLIC and granted to the runtime role, as 074's are.

-- ── The registry check for an Action_Entry, with `useInterval` ───────────────
-- A copy of 1762100000074's, with: `useInterval`, when present, is a whole number of seconds from 10 to 3600, on an
-- action that returns something.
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
    -- A board's voice and sense of motion: `mate`, when present, says whether a Mate is given the action.
    IF entry ? 'mate' AND pg_catalog.jsonb_typeof(entry->'mate') IS DISTINCT FROM 'boolean' THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'whether a Mate is given ' || who || ' must be true or false';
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

    -- A Mate knows its Body: `useInterval`, when present, is the shortest time in whole seconds between two uses of the
    -- action by one Mate for itself, and only an action that gives something back is used that way.
    IF entry ? 'useInterval' THEN
      IF pg_catalog.jsonb_typeof(entry->'useInterval') IS DISTINCT FROM 'number'
         OR (entry->>'useInterval')::numeric <> pg_catalog.trunc((entry->>'useInterval')::numeric)
         OR (entry->>'useInterval')::numeric < 10 OR (entry->>'useInterval')::numeric > 3600 THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'how often a Mate may use ' || who || ' for itself must be a whole number of seconds from 10 to 3600';
      END IF;
      IF entry->>'returns' = 'nothing' THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = who || ' returns nothing, so a Mate never uses it for itself';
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

-- ── A capability's purpose, and how a read reaches its Mate ────────────────
-- A copy of 1762100000074's, with: `purpose` (any capability) and `reachesAs` (a read only) are each one line of text,
-- at most 200 and 120 characters. Whether a purpose names one World, Mate or household is held by review and by a test
-- of every shipped entry; code cannot tell a name from a word.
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

-- ── Purposes for the shipped entries ───────────────────────────────────────
-- Each entry gains its words in place; nothing else in it changes. A name that appears in more than one model gets the
-- same words in each. The Down Migration takes the three keys out again, which restores every entry exactly: no shipped
-- entry had any of them before.
WITH given(name, purpose, reaches_as, use_interval) AS (VALUES
  ('respeaker.speaker.speak',
   'Say something aloud to the people near your Body: to answer someone who spoke to you, or to tell the room something it should hear. Your Channel lines are not heard in the room.',
   NULL, NULL),
  ('respeaker.microphone.transcript', 'Hear the people near your Body when they speak to you.', 'A person near your Body spoke to you', NULL),
  ('respeaker.button.press', 'Notice when a person near your Body presses its button.', NULL, NULL),
  ('respeaker.leds.show', 'Shown by the owner''s Try it; you cannot use them.', NULL, NULL),
  ('i2c.event.knocked', 'Notice when your Body is knocked, tipped, lifted or carried.', NULL, NULL),
  ('i2c.event.tipped', 'Notice when your Body is knocked, tipped, lifted or carried.', NULL, NULL),
  ('i2c.event.lifted', 'Notice when your Body is knocked, tipped, lifted or carried.', NULL, NULL),
  ('i2c.event.carried', 'Notice when your Body is knocked, tipped, lifted or carried.', NULL, NULL),
  ('pi.camera.frame-observation', 'Look at where you are and what is around you.', NULL, NULL),
  ('rtsp.frame-observation', 'Look at where you are and what is around you.', NULL, NULL),
  ('pi.camera.take-picture',
   'Look at where you are and what is around you; use it for yourself to check, and share a picture only when it matters.',
   NULL, 60),
  ('onvif.ptz-control',
   'Turn to look at one of the places the owner saved; use it for yourself to check, and share a picture only when it matters.',
   NULL, 60),
  ('onvif.ptz-free',
   'Turn to look somewhere the owner allows; use it for yourself to check, and share a picture only when it matters.',
   NULL, 60),
  ('local.action.bounded-start-stop', 'Run for a short, bounded time and see the path your Body took.', NULL, NULL),
  ('local.action.dock', 'Go back to the dock to charge, or to stop what your Body is doing and be safe.', NULL, NULL),
  ('local.action.find', 'Make a sound so the people near your Body can find it.', NULL, NULL)
)
UPDATE catalog.device_model AS model
SET capability_definitions = (
  SELECT pg_catalog.jsonb_agg(
           CASE WHEN g.name IS NULL THEN t.item
                ELSE t.item || pg_catalog.jsonb_build_object('purpose', g.purpose)
                     || CASE WHEN g.reaches_as IS NULL THEN '{}'::jsonb ELSE pg_catalog.jsonb_build_object('reachesAs', g.reaches_as) END
                     || CASE WHEN g.use_interval IS NULL THEN '{}'::jsonb
                             ELSE pg_catalog.jsonb_build_object('action', (t.item->'action') || pg_catalog.jsonb_build_object('useInterval', g.use_interval)) END
           END ORDER BY t.position)
  FROM pg_catalog.jsonb_array_elements(model.capability_definitions) WITH ORDINALITY AS t(item, position)
  LEFT JOIN given AS g ON g.name = t.item->>'name')
WHERE EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(model.capability_definitions) AS item(value)
              JOIN given AS g ON g.name = item.value->>'name');

-- A Mate is told each sense's latest reading, and a sense whose trigger is an event is told only when it last happened.
-- The robot's state reading wakes its Mate on events (started, stuck, back on the dock) but is a state (battery, phase):
-- it says so, so its latest value is always given. No entry had `reports` here before; Down takes it out again.
UPDATE catalog.device_model AS model
SET capability_definitions = (
  SELECT pg_catalog.jsonb_agg(CASE WHEN t.item->>'name' = 'local.telemetry.robot-state' AND NOT (t.item ? 'reports')
                                   THEN t.item || '{"reports":"state"}'::jsonb ELSE t.item END ORDER BY t.position)
  FROM pg_catalog.jsonb_array_elements(model.capability_definitions) WITH ORDINALITY AS t(item, position))
WHERE EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(model.capability_definitions) AS item(value)
              WHERE item.value->>'name' = 'local.telemetry.robot-state');

-- ── For_Itself ──────────────────────────────────────────────────────────────
-- A Mate's use of an action to find something out for itself: its result reaches only that Mate, and no Outcome_Line is
-- posted. Set only by app.mark_for_itself, in the transaction that made the proposal.
ALTER TABLE app.action_record ADD COLUMN for_itself boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN app.action_record.for_itself IS
  'A Mate''s use of the action for itself: its result reaches only that Mate and no Outcome_Line is posted. Set only by app.mark_for_itself.';

-- The character agent marks a Mate's proposal, made just before in the same transaction, as For_Itself. Only that
-- Mate's own action, not yet claimed, made in this transaction, of an entry that gives something back and does not move
-- the Body through space (its verbs say it moves and not that it sees: people see such movement in the Channel; a
-- camera that only turns to look counts as looking); never one waiting for a person with no Channel line to approve it
-- under; and not within the entry's useInterval (60 seconds without one) of the same Mate's last For_Itself use of the
-- same action. Where the Body's models give the capability more than one entry, any that gives nothing back or moves
-- refuses it, and the longest interval holds. A refusal rolls the proposal back with it. Its approval stays what
-- app.propose_device_action gave it.
CREATE FUNCTION app.mark_for_itself(target_environment_id uuid, mate uuid, action uuid)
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
  SELECT max(a.created_at) INTO last_use FROM app.action_record AS a
  WHERE a.provider_id = proposed.provider_id AND a.mate_id = mate AND a.capability_id = proposed.capability_id
    AND a.for_itself AND a.id <> proposed.id AND a.created_at > now() - make_interval(secs => wait_seconds);
  IF last_use IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023',
      MESSAGE = format('you used it for yourself less than %s seconds ago; you can again in %s seconds', wait_seconds,
                       greatest(1, ceil(wait_seconds - extract(epoch FROM now() - last_use)))::integer);
  END IF;
  UPDATE app.action_record SET for_itself = true, updated_at = now(), version = version + 1 WHERE id = proposed.id;
END;
$$;

REVOKE ALL ON FUNCTION app.mark_for_itself(uuid, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.mark_for_itself(uuid, uuid, uuid) TO dead_reckoning_runtime;

-- ── A claim for one kind of action ──────────────────────────────────────────
-- A Mate knows its Body, the owner's decision: a board's line said aloud is claimed while the board runs a long action,
-- by a second loop that claims only Speak_Actions; the main loop then claims everything else. 072's 0-argument form is
-- unchanged for older boards. FOR UPDATE SKIP LOCKED, as there, keeps two loops from claiming one action twice.
CREATE FUNCTION app.claim_device_action(which text)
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
      AND (which IS NULL OR (which = 'speak') = (coalesce(candidate.command->>'action', '') = 'speak'))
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


REVOKE ALL ON FUNCTION app.claim_device_action(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.claim_device_action(text) TO dead_reckoning_runtime;

-- Down Migration

DROP FUNCTION app.claim_device_action(text);
DROP FUNCTION app.mark_for_itself(uuid, uuid, uuid);
ALTER TABLE app.action_record DROP COLUMN for_itself;

-- The robot's state reading without the `reports` this migration gave it.
UPDATE catalog.device_model AS model
SET capability_definitions = (
  SELECT pg_catalog.jsonb_agg(CASE WHEN t.item->>'name' = 'local.telemetry.robot-state' THEN t.item - 'reports' ELSE t.item END
                              ORDER BY t.position)
  FROM pg_catalog.jsonb_array_elements(model.capability_definitions) WITH ORDINALITY AS t(item, position))
WHERE EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(model.capability_definitions) AS item(value)
              WHERE item.value->>'name' = 'local.telemetry.robot-state');

-- The shipped entries without their purpose, reachesAs and useInterval: exactly as they were, since none had them.
UPDATE catalog.device_model AS model
SET capability_definitions = (
  SELECT pg_catalog.jsonb_agg(
           CASE WHEN pg_catalog.jsonb_typeof(t.item) <> 'object' THEN t.item
                WHEN pg_catalog.jsonb_typeof(t.item->'action') = 'object' AND t.item->'action' ? 'useInterval'
                  THEN (t.item - 'purpose' - 'reachesAs') || pg_catalog.jsonb_build_object('action', (t.item->'action') - 'useInterval')
                ELSE t.item - 'purpose' - 'reachesAs' END
           ORDER BY t.position)
  FROM pg_catalog.jsonb_array_elements(model.capability_definitions) WITH ORDINALITY AS t(item, position))
WHERE EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(model.capability_definitions) AS item(value)
              WHERE pg_catalog.jsonb_typeof(item.value) = 'object'
                AND (item.value ? 'purpose' OR item.value ? 'reachesAs' OR coalesce(item.value->'action' ? 'useInterval', false)));

-- 1762100000074's check_gateway_ways and check_action_entries, exactly.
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
    -- A board's voice and sense of motion: `mate`, when present, says whether a Mate is given the action.
    IF entry ? 'mate' AND pg_catalog.jsonb_typeof(entry->'mate') IS DISTINCT FROM 'boolean' THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'whether a Mate is given ' || who || ' must be true or false';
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
