-- Up Migration

-- A board's voice and sense of motion, group 1: the database and the registry.
--
-- A board can carry a speaker, two microphones, a button, coloured lights and an accelerometer. They are two new
-- Device Models, the Voice_Part (respeaker-2mics-hat-v2) and the Motion_Part (adxl345), attached to the board's own
-- Device by the existing part-matching path, so they belong to the same Body and the same Mate. A Mate's line is
-- said aloud as a Speak_Action: an action the board claims and runs, queued already approved by the system (the
-- Mate's line is the request; the owner's switch and quiet hours are the approval), never counted as the device's
-- one open action. The owner's quiet hours, listening mode and Keep_Audio choice are one column on the device.
--
-- Numbered 074: the spec named 067, which main took (device cards at a glance), as it did 068 to 073.
--
-- Functions, indexes and checks read first, and the migration each one's latest form came from:
--   catalog.check_action_entries()            1762100000072  (replaced: a copy with one rule added, `mate`, when
--                                                             present, is true or false; nothing else changed)
--   catalog.check_gateway_ways()              1762100000068  (replaced: a copy in which a read, as well as a physical
--                                                             action, may be marked sensitive, so the listen
--                                                             capability starts Off; nothing else changed)
--   app.try_device_action(uuid, uuid, text, jsonb)
--                                             1762100000057  (replaced: a copy in which a Speak_Action neither gives way
--                                                             to a try nor keeps one waiting, and a speak action cannot
--                                                             be tried; nothing else changed)
--   app.propose_device_action(... 14 arguments)
--                                             1762100000057  (replaced: a copy in which a waiting Speak_Action does not
--                                                             make the device busy and is not replaced by going home,
--                                                             and an action whose entry says `mate: false` is refused;
--                                                             nothing else changed. The 7- and 11-argument forms call it
--                                                             and are unchanged)
--   action_record_one_open_per_device_idx     1762100000022  (rebuilt with Speak_Actions left out of it)
--   app.agent_read_events(bigint, integer), app.agent_read_health(integer)
--                                             1762100000039  (replaced, never redefined since: copies in which an
--                                                             Observation marked heard (fact.heard, set only by the
--                                                             server's transcription) has its words and kept
--                                                             recording's id taken out; nothing else changed)
--   app.claim_device_action()                 1762100000072  (read, not changed: it claims the oldest approved action,
--                                                             expires one not picked up in time, and closes one taken
--                                                             and never reported after 15 minutes, all as a
--                                                             Speak_Action needs)
--   app.set_capability_switch(...)            1762100000057  (read, not changed: switching a capability off already
--                                                             expires its waiting, unclaimed actions, which for the
--                                                             speak capability are its Speak_Actions)
--   app.set_capability_use(...)               1762100000067  (read, not changed: the same for Not using and Not on
--                                                             this device, which is how the card switches it)
--   app.pending_work kind check               1762100000070  (replaced: `speak` added)
--   app.media_object media_kind, mime_type checks
--                                             1762100000009  (replaced: `audio` and `audio/L16` added; 073 did not
--                                                             change them)
-- The Daily Episode reads every media kind of an Observation (packages/postgres/src/episode-repository.ts), so it now
-- selects `still` and `clip` only, in code; the agent read tools already select `still` only (1762100000039), and the
-- Channel's still reader `still` only (channel-repository.ts).
--
-- No table is created. No row-level security policy is created, changed or dropped, and no grant is added on a
-- table. Each new function is revoked from PUBLIC and granted to the runtime role, as 059 and 072 do.

-- ── The registry check for an Action_Entry, with `mate` ────────────────────
-- A copy of 1762100000072's, with: `mate`, when present, must be true or false. An entry with `mate: false` is not
-- given to a Mate (the Channel leaves it out of a Body's actions) and is still offered by the owner's Try it.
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

-- ── A read may start Off ─────────────────────────────────────────────────────
-- A copy of 1762100000068's, in which `sensitive` may be on a read as well as on a physical action: the
-- microphones' transcript is a read the owner turns on (Requirement 1.5).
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

-- ── The two Device Models ───────────────────────────────────────────────────
-- The Voice_Part is found by its sound card, which the board lists with `aplay -l`; the card's name, the button's
-- pin, the lights' SPI device and their count are in its way's `match` and `wiring`, not in the board's code, and a
-- board's own settings may override them (each is "to check" on the real board, task 7). The Motion_Part is found
-- on the I2C bus at either of its two addresses. A capability with `"heard": true` gives what the board heard: its
-- switch is the Listen_Switch, and its readings reach the Mate as something told to it.
INSERT INTO catalog.device_model (
  slug, manufacturer, model, name, adapter_kind, category, connection_type, connection_detail, device_type,
  capability_definitions, connections, public_notes
) VALUES (
  'respeaker-2mics-hat-v2', 'Seeed Studio', 'ReSpeaker 2-Mics Pi HAT V2.0', 'ReSpeaker 2-Mics Pi HAT', 'alsa_audio',
  'Audio HAT', 'direct', 'On a board''s 40-pin header; the board finds it by its sound card.', 'other',
  $$[
    {"name":"respeaker.speaker.speak","kind":"physical_action","verbs":["sounds"],"summary":"Say a line aloud.",
     "action":{"label":"saying a line aloud","does":"Plays one line its Mate said through the board's speaker.",
               "do":"speak","settings":{},"returns":"nothing","mate":false}},
    {"name":"respeaker.microphone.transcript","kind":"read","verbs":["hears"],"sensitive":true,"heard":true,
     "summary":"What a person said to the board, as words the speech service made from a short recording. They may be wrong.",
     "trigger":{"kind":"event","summary":"Someone spoke to the board."}},
    {"name":"respeaker.button.press","kind":"read","verbs":["measures"],"summary":"The board's button was pressed."},
    {"name":"respeaker.leds.show","kind":"physical_action","verbs":["switches"],"summary":"Show a colour on the board's lights.",
     "action":{"label":"showing the {colour} colour","does":"Lights the board's LEDs in one colour for a few seconds.",
               "do":"show-light",
               "settings":{"colour":{"type":"choice","label":"Colour","choices":["listening","speaking"],"default":"listening"}},
               "returns":"nothing","mate":false}}
  ]$$::jsonb,
  $$[{"via":"audio","summary":"On the board's 40-pin header, found by its sound card.",
      "match":{"soundCard":"seeed2micvoicec"},
      "wiring":{"buttonGpio":17,"ledSpi":"/dev/spidev0.0","ledCount":3}}]$$::jsonb,
  'Two microphones, a speaker socket, three coloured lights and a button. The board plays what the World''s speech service makes and records only while the owner allows it; it never makes speech or transcripts itself.'
), (
  'adxl345', 'Analog Devices', 'ADXL345', 'ADXL345 three-axis accelerometer', 'i2c_accelerometer',
  'Accelerometer', 'direct', 'On a board''s I2C bus.', 'sensor',
  $$[
    {"name":"i2c.event.knocked","kind":"read","verbs":["measures"],"summary":"The board measured a knock: a short, sharp jolt. It does not say what caused it.","trigger":{"kind":"event","summary":"Knocked."}},
    {"name":"i2c.event.tipped","kind":"read","verbs":["measures"],"summary":"The board measured being tipped: it leaned over by more than 45 degrees and stayed there. It does not say what caused it.","trigger":{"kind":"event","summary":"Tipped."}},
    {"name":"i2c.event.lifted","kind":"read","verbs":["measures"],"summary":"The board measured being lifted: it rose while staying level. It does not say what caused it.","trigger":{"kind":"event","summary":"Lifted."}},
    {"name":"i2c.event.carried","kind":"read","verbs":["measures"],"summary":"The board measured being carried: it kept moving for a few seconds. It does not say what caused it.","trigger":{"kind":"event","summary":"Carried."}}
  ]$$::jsonb,
  $$[{"via":"i2c","summary":"On the board's I2C bus.","match":{"i2cAddresses":[83,29]}}]$$::jsonb,
  'Measures how the board moves. 0x53 is its usual address, 0x1D with its address pin high. The board reports what it measured, never what moved it.'
);

-- No installed device has either part yet: both models are new in this migration, so there is no capability row to
-- add. A board that reports one gets its rows through the existing part-matching path, the listen capability Off.

-- ── The owner's voice and hearing settings ─────────────────────────────────
-- quietFrom and quietTo (HH:MM, both or neither, in the World's time zone, and may cross midnight), listening
-- (button or always) and keepAudio (true or false). The Mate's voice is not here: it belongs to the Mate.
ALTER TABLE app.installed_device ADD COLUMN voice_settings jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE app.installed_device ADD CONSTRAINT installed_device_voice_settings_check CHECK (
  jsonb_typeof(voice_settings) = 'object'
  AND (voice_settings - 'quietFrom' - 'quietTo' - 'listening' - 'keepAudio') = '{}'::jsonb
  AND (voice_settings ? 'quietFrom') = (voice_settings ? 'quietTo')
  AND (NOT voice_settings ? 'quietFrom' OR (jsonb_typeof(voice_settings->'quietFrom') = 'string'
       AND voice_settings->>'quietFrom' ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'))
  AND (NOT voice_settings ? 'quietTo' OR (jsonb_typeof(voice_settings->'quietTo') = 'string'
       AND voice_settings->>'quietTo' ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'))
  AND (NOT voice_settings ? 'listening' OR voice_settings->'listening' IN ('"button"'::jsonb, '"always"'::jsonb))
  AND (NOT voice_settings ? 'keepAudio' OR jsonb_typeof(voice_settings->'keepAudio') = 'boolean'));

COMMENT ON COLUMN app.installed_device.voice_settings IS
  'The owner''s voice and hearing settings for a board with a speaker or microphones: quietFrom and quietTo (HH:MM in the World''s time zone, both or neither), listening (button or always) and keepAudio (true or false). Written only by app.set_voice_settings.';

-- Private helper: the device's capability that a registry entry marks as its speaker (an action that does `speak`)
-- or as what it hears (a read with "heard": true), looked up in its model and its parts' models.
CREATE FUNCTION app.voice_capability(target_provider_id uuid, which text)
RETURNS app.provider_capability
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
  SELECT c.* FROM app.provider_capability AS c
  WHERE c.provider_id = target_provider_id AND c.removed_at IS NULL
    AND EXISTS (
      SELECT 1 FROM app.installed_device AS d
      JOIN catalog.device_model AS m
        ON m.id = d.device_model_id
        OR m.id IN (SELECT part.device_model_id FROM app.installed_device_part AS part WHERE part.provider_id = d.provider_id)
      CROSS JOIN LATERAL jsonb_array_elements(m.capability_definitions) AS item(value)
      WHERE d.provider_id = c.provider_id AND item.value->>'name' = c.name
        AND CASE which WHEN 'speak' THEN c.kind = 'physical_action' AND item.value->'action'->>'do' = 'speak'
                       WHEN 'heard' THEN c.kind = 'read' AND item.value->'heard' = 'true'::jsonb
                       ELSE false END)
  ORDER BY c.name
  LIMIT 1
$$;

REVOKE ALL ON FUNCTION app.voice_capability(uuid, text) FROM PUBLIC;

-- The owner sets a board's voice and hearing settings, as a whole. Same rule for who may as the capability switches.
CREATE FUNCTION app.set_voice_settings(target_environment_id uuid, target_provider_id uuid, settings jsonb)
RETURNS void
LANGUAGE plpgsql
VOLATILE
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
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'only the owner sets how a device speaks and listens';
  END IF;
  IF settings IS NULL OR jsonb_typeof(settings) <> 'object' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'voice settings are an object';
  END IF;
  IF (settings - 'quietFrom' - 'quietTo' - 'listening' - 'keepAudio') <> '{}'::jsonb THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'voice settings are only quiet hours, the listening mode and whether recordings are kept';
  END IF;
  IF (settings ? 'quietFrom') <> (settings ? 'quietTo') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'quiet hours need both a start and an end';
  END IF;
  IF settings ? 'quietFrom' AND (jsonb_typeof(settings->'quietFrom') <> 'string' OR jsonb_typeof(settings->'quietTo') <> 'string'
     OR settings->>'quietFrom' !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' OR settings->>'quietTo' !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'quiet hours start and end at a time such as 22:00';
  END IF;
  IF settings ? 'quietFrom' AND settings->>'quietFrom' = settings->>'quietTo' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'quiet hours start and end at different times';
  END IF;
  IF settings ? 'listening' AND settings->'listening' NOT IN ('"button"'::jsonb, '"always"'::jsonb) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'listening is either while the button is held or all the time';
  END IF;
  IF settings ? 'keepAudio' AND jsonb_typeof(settings->'keepAudio') <> 'boolean' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'keeping recordings is on or off';
  END IF;
  UPDATE app.installed_device SET voice_settings = settings, updated_at = now()
  WHERE organization_id = device.organization_id AND environment_id = device.environment_id AND provider_id = device.id;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'this device has no settings of its own';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION app.set_voice_settings(uuid, uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_voice_settings(uuid, uuid, jsonb) TO dead_reckoning_runtime;

-- What the board's agent reads for its own device: the speak and listen switches, whether the speaker works, the
-- listening mode and Keep_Audio, whether it is quiet hours now in the World's time zone, whether the device is a
-- Mate's Body (what is heard is only for its own Mate), and that Mate's name (in `always`, a phrase must name it). A switch is on only while the owner has it In use and the
-- device is not paused.
CREATE FUNCTION app.board_voice_settings()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  device_id uuid := app.current_controller_provider();
  device app.provider%ROWTYPE;
  placed app.installed_device%ROWTYPE;
  speak app.provider_capability;
  heard app.provider_capability;
  zone text;
  local_now time;
  quiet_from time;
  quiet_to time;
BEGIN
  IF device_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'only a device''s board reads its voice settings';
  END IF;
  SELECT * INTO device FROM app.provider WHERE id = device_id AND removed_at IS NULL;
  SELECT * INTO placed FROM app.installed_device WHERE provider_id = device_id;
  IF device.id IS NULL OR placed.provider_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'this board has no installed device';
  END IF;
  speak := app.voice_capability(device_id, 'speak');
  heard := app.voice_capability(device_id, 'heard');
  SELECT e.time_zone INTO zone FROM app.environment AS e WHERE e.organization_id = device.organization_id AND e.id = device.environment_id;
  local_now := (now() AT TIME ZONE coalesce(zone, 'UTC'))::time;
  quiet_from := (placed.voice_settings->>'quietFrom')::time;
  quiet_to := (placed.voice_settings->>'quietTo')::time;
  RETURN jsonb_build_object(
    'speak', jsonb_build_object(
      'present', speak.id IS NOT NULL,
      'enabled', coalesce(speak.owner_enabled AND NOT speak.hidden_by_owner, false) AND device.paused_at IS NULL,
      'working', coalesce(speak.status = 'available', false)),
    'listen', jsonb_build_object(
      'present', heard.id IS NOT NULL, 'capability', heard.name,
      'enabled', coalesce(heard.owner_enabled AND NOT heard.hidden_by_owner, false) AND device.paused_at IS NULL),
    'listening', coalesce(placed.voice_settings->>'listening', 'button'),
    'keepAudio', coalesce((placed.voice_settings->'keepAudio')::boolean, false),
    'quietFrom', placed.voice_settings->'quietFrom',
    'quietTo', placed.voice_settings->'quietTo',
    'quietNow', coalesce(CASE WHEN quiet_from = quiet_to THEN false
                              WHEN quiet_from < quiet_to THEN local_now >= quiet_from AND local_now < quiet_to
                              ELSE local_now >= quiet_from OR local_now < quiet_to END, false),
    'embodied', EXISTS (SELECT 1 FROM app.embodiment AS e WHERE e.provider_id = device_id),
    'mateName', (SELECT m.display_name FROM app.embodiment AS e JOIN app.mate AS m ON m.id = e.mate_id
                 WHERE e.provider_id = device_id));
END;
$$;

REVOKE ALL ON FUNCTION app.board_voice_settings() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.board_voice_settings() TO dead_reckoning_runtime;

-- ── Speaking a line ─────────────────────────────────────────────────────────
-- A Speak_Action never counts as the device's one open action, so a line queues while the Roomba runs and never
-- keeps a run from being proposed (Requirement 2.9). Built as 1762100000022's with one more condition.
DROP INDEX app.action_record_one_open_per_device_idx;
CREATE UNIQUE INDEX action_record_one_open_per_device_idx ON app.action_record (provider_id)
  WHERE finished_at IS NULL AND approval_status IN ('pending', 'approved') AND coalesce(command->>'action', '') <> 'dock'
    AND coalesce(command->>'action', '') <> 'speak';

-- The worker queues one line to be said aloud, after the speech service made its audio and stored it. The database
-- holds the rule: only a Mate's own Body, not paused, with a speak capability that works and that the owner has In
-- use. It is approved by the system and expires ten minutes after it is queued (Requirement 2.7).
CREATE FUNCTION app.queue_speech(target_environment_id uuid, speaking_mate_id uuid, audio_id uuid, audio_bytes integer,
                                 line_id uuid)
RETURNS uuid
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  body app.provider%ROWTYPE;
  speaker app.provider_capability;
  queued uuid;
BEGIN
  SELECT p.* INTO body
  FROM app.embodiment AS e
  JOIN app.provider AS p ON p.id = e.provider_id AND p.organization_id = e.organization_id
  WHERE e.mate_id = speaking_mate_id AND p.environment_id = target_environment_id AND p.removed_at IS NULL;
  IF NOT FOUND OR NOT (app.current_principal_type() = 'background_agent'
                       AND app.principal_has_environment_scope(body.organization_id, body.environment_id)
                       AND app.operation_is('character_write')) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'a line is said aloud only on its own Mate''s body';
  END IF;
  IF body.paused_at IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'this device is paused, so nothing acts through it';
  END IF;
  speaker := app.voice_capability(body.id, 'speak');
  IF speaker.id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'its body has no speaker';
  END IF;
  IF NOT speaker.owner_enabled OR speaker.hidden_by_owner THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'speaking is switched off';
  END IF;
  IF speaker.status IS DISTINCT FROM 'available' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'its speaker is not working';
  END IF;
  IF audio_id IS NULL OR audio_bytes IS NULL OR audio_bytes NOT BETWEEN 2 AND 16000000 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'a spoken line needs its audio';
  END IF;
  -- A line is said aloud once: a retried job never queues it again (the index below holds this under concurrency too).
  IF line_id IS NULL OR EXISTS (SELECT 1 FROM app.action_record AS a
                                WHERE a.provider_id = body.id AND a.command->>'action' = 'speak' AND a.parameters->>'line' = line_id::text) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'that line is already queued to be said aloud';
  END IF;
  INSERT INTO app.action_record (organization_id, environment_id, provider_id, capability_id, mate_id, requested_by,
                                 purpose, parameters, stopping_condition, intended_result,
                                 approval_status, approval, command, expires_at)
  VALUES (body.organization_id, body.environment_id, body.id, speaker.id, speaking_mate_id, 'mate',
          'Saying its line aloud', jsonb_build_object('line', line_id),
          jsonb_build_object('action', 'speak', 'audio', audio_id, 'bytes', audio_bytes),
          jsonb_build_object('capability', speaker.name),
          'approved', jsonb_build_object('at', now(), 'how', 'its Mate said it in the Channel', 'line', line_id),
          jsonb_build_object('action', 'speak', 'audio', audio_id, 'bytes', audio_bytes), now() + interval '10 minutes')
  RETURNING id INTO queued;
  RETURN queued;
END;
$$;

CREATE UNIQUE INDEX action_record_one_speech_per_line_idx ON app.action_record ((parameters->>'line'))
  WHERE command->>'action' = 'speak';

REVOKE ALL ON FUNCTION app.queue_speech(uuid, uuid, uuid, integer, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.queue_speech(uuid, uuid, uuid, integer, uuid) TO dead_reckoning_runtime;

-- The board fetches the audio of a Speak_Action it has claimed and not yet finished, and of no other.
CREATE FUNCTION app.claimed_speech(target_action_id uuid)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
  SELECT (a.command->>'audio')::uuid
  FROM app.action_record AS a
  WHERE a.id = target_action_id AND a.provider_id = app.current_controller_provider()
    AND a.command->>'action' = 'speak' AND a.command->>'audio' ~ '^[0-9a-f-]{36}$'
    AND a.command_status = 'claimed' AND a.finished_at IS NULL
    AND a.claimed_at > now() - interval '10 minutes'
    -- Never later than its line's ten minutes, however late a board took it (Requirement 2.7).
    AND a.created_at > now() - interval '10 minutes'
$$;

REVOKE ALL ON FUNCTION app.claimed_speech(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.claimed_speech(uuid) TO dead_reckoning_runtime;

-- ── Trying an action, and a Mate proposing one, around a waiting line ─────
-- A copy of 1762100000057's: a Speak_Action is not replaced by a try and does not keep one waiting, and a speak
-- action is not tried.
CREATE OR REPLACE FUNCTION app.try_device_action(target_environment_id uuid, target_provider_id uuid,
                                      capability_name text, requested jsonb DEFAULT '{}'::jsonb)
RETURNS uuid
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  device app.provider%ROWTYPE;
  capability app.provider_capability%ROWTYPE;
  bounded jsonb;
  action_id uuid;
  homeward boolean;
BEGIN
  SELECT * INTO device FROM app.provider
  WHERE environment_id = target_environment_id AND id = target_provider_id AND removed_at IS NULL;
  IF NOT FOUND OR NOT (app.interactive_role_allows(device.organization_id, ARRAY['administrator'])
                       AND app.principal_has_environment_scope(device.organization_id, device.environment_id)
                       AND app.operation_is('action_approval')) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'only the owner tries a device''s actions';
  END IF;
  IF device.paused_at IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'this device is paused, so nothing acts through it';
  END IF;
  SELECT * INTO capability FROM app.provider_capability AS c
  WHERE c.provider_id = device.id AND c.name = capability_name AND c.kind = 'physical_action' AND c.removed_at IS NULL;
  bounded := app.bounded_command(capability_name, coalesce(requested, '{}'::jsonb));
  IF capability.id IS NULL OR bounded IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'this device has no action by that name that can be tried yet';
  END IF;
  IF NOT capability.owner_enabled THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'that action is switched off';
  END IF;
  homeward := bounded->>'action' = 'dock';
  -- A line is said aloud only when its Mate says it in the Channel; Check now plays the speaker's test sound.
  IF bounded->>'action' = 'speak' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'a line is said aloud only when its Mate says it; Check now tests the speaker';
  END IF;
  -- A device is reached by its own board or by the World's Gateway, never both.
  IF NOT EXISTS (SELECT 1 FROM app.controller AS board
                 WHERE board.provider_id = device.id AND board.revoked_at IS NULL AND board.held_at IS NULL)
     AND NOT EXISTS (SELECT 1 FROM app.installed_device AS placed
                     JOIN app.gateway AS home ON home.organization_id = placed.organization_id
                                             AND home.environment_id = placed.environment_id
                                             AND home.id = placed.gateway_id AND home.removed_at IS NULL
                     WHERE placed.provider_id = device.id) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'connect the device''s board first';
  END IF;

  -- An earlier try that the board never picked up gives way to this one.
  UPDATE app.action_record SET approval_status = 'expired', finished_at = now(), updated_at = now(),
         blocked_reason = 'replaced by a newer try', version = version + 1
  WHERE provider_id = device.id AND finished_at IS NULL AND command_status = 'not_claimed'
    AND coalesce(command->>'action', '') <> 'speak';
  -- Going home may cut a running action short; anything else waits for it.
  IF EXISTS (SELECT 1 FROM app.action_record WHERE provider_id = device.id AND finished_at IS NULL
             AND coalesce(command->>'action', '') <> 'speak'
             AND (NOT homeward OR command->>'action' = 'dock')) THEN
    RAISE EXCEPTION USING ERRCODE = '55006', MESSAGE = CASE WHEN homeward THEN 'it is already on its way home'
                                                         ELSE 'the device is still doing the last action' END;
  END IF;

  INSERT INTO app.action_record (organization_id, environment_id, provider_id, capability_id, requested_by,
                                 purpose, parameters, stopping_condition, intended_result,
                                 approval_status, approval, command, expires_at)
  VALUES (device.organization_id, device.environment_id, device.id, capability.id, 'owner',
          'Try it from the device card', coalesce(requested, '{}'::jsonb), bounded, jsonb_build_object('capability', capability_name),
          'approved', jsonb_build_object('by', app.context_uuid('app.principal_id'), 'at', now(), 'how', 'try_it'),
          bounded, now() + interval '10 minutes')
  RETURNING id INTO action_id;
  RETURN action_id;
END;
$$;

-- A copy of 1762100000057's 14-argument form: a waiting Speak_Action does not make the device busy and is not
-- replaced when it goes home, and an action whose entry says `mate: false` is not a Mate's to propose.
CREATE OR REPLACE FUNCTION app.propose_device_action(target_environment_id uuid, proposing_mate_id uuid, capability_name text,
                                          requested jsonb, reason text, message_id uuid, asked_in uuid,
                                          proposal_id uuid, bounds_id uuid, approved_json text, approved_sha text,
                                          grounds jsonb, intended text, end_loop boolean)
RETURNS uuid
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  body app.provider%ROWTYPE;
  capability app.provider_capability%ROWTYPE;
  bounded jsonb;
  stored_command jsonb;
  action_id uuid;
  asker uuid;
  world app.environment%ROWTYPE;
  live boolean;
  homeward boolean;
  ending boolean := coalesce(end_loop, false);
  moving boolean := approved_json IS NOT NULL;
  lp app.movement_loop%ROWTYPE;
  previous app.action_record%ROWTYPE;
  world_budget integer;
  loop_covers boolean := false;
  approved boolean;
  how jsonb;
BEGIN
  SELECT p.* INTO body
  FROM app.embodiment AS e
  JOIN app.provider AS p ON p.id = e.provider_id AND p.organization_id = e.organization_id
  WHERE e.mate_id = proposing_mate_id AND p.environment_id = target_environment_id AND p.removed_at IS NULL;
  IF NOT FOUND OR NOT (app.current_principal_type() = 'background_agent'
                       AND app.principal_has_environment_scope(body.organization_id, body.environment_id)
                       AND app.operation_is('character_write')) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'a Mate proposes actions only for its own body';
  END IF;
  IF body.paused_at IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'this device is paused, so nothing acts through it';
  END IF;
  SELECT * INTO capability FROM app.provider_capability AS c
  WHERE c.provider_id = body.id AND c.name = capability_name AND c.kind = 'physical_action' AND c.removed_at IS NULL;
  IF ending THEN
    IF capability_name <> 'local.action.bounded-movement-sequence' OR moving THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'only a movement loop can be ended';
    END IF;
    bounded := jsonb_build_object('action', 'end-movement-loop');
  ELSIF approved_json IS NULL THEN
    IF approved_sha IS NOT NULL OR bounds_id IS NOT NULL OR proposal_id IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'a stored movement command needs its bytes';
    END IF;
    bounded := app.bounded_command(capability_name, coalesce(requested, '{}'::jsonb));
  ELSE
    -- A movement proposal: the same approval rules below, with its exact bytes kept as proposed.
    bounded := app.check_bounded_movement_command(body, proposing_mate_id, capability_name, proposal_id, bounds_id,
                                                  approved_json, approved_sha);
  END IF;
  IF capability.id IS NULL OR bounded IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'its body has no action by that name that can run yet';
  END IF;
  -- A board's voice and sense of motion: an action whose entry says it is not for a Mate is never a Mate's proposal.
  IF bounded->>'action' = 'speak' OR EXISTS (
       SELECT 1 FROM app.installed_device AS placed
       JOIN catalog.device_model AS model
         ON model.id = placed.device_model_id
         OR model.id IN (SELECT part.device_model_id FROM app.installed_device_part AS part WHERE part.provider_id = placed.provider_id)
       CROSS JOIN LATERAL jsonb_array_elements(model.capability_definitions) AS definition(value)
       WHERE placed.provider_id = body.id
         AND definition.value->>'name' = capability_name AND definition.value->'action'->'mate' = 'false'::jsonb) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'that action is not one a Mate asks for';
  END IF;
  IF NOT capability.owner_enabled THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'that action is switched off';
  END IF;
  IF grounds IS NOT NULL AND (jsonb_typeof(grounds) <> 'array' OR jsonb_array_length(grounds) > 8) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'the grounds of a move are a short list';
  END IF;
  homeward := bounded->>'action' = 'dock';
  UPDATE app.action_record SET approval_status = 'expired', finished_at = now(), updated_at = now(),
         blocked_reason = 'nobody answered in time', version = version + 1
  WHERE provider_id = body.id AND finished_at IS NULL AND approval_status = 'pending' AND expires_at <= now();
  IF homeward OR ending THEN
    -- Going home, or ending the loop, replaces anything not yet started, and may cut a running action short.
    UPDATE app.action_record SET approval_status = 'expired', finished_at = now(), updated_at = now(),
           blocked_reason = CASE WHEN ending THEN 'the loop was ended instead' ELSE 'it was sent home instead' END,
           version = version + 1
    WHERE provider_id = body.id AND finished_at IS NULL AND command_status = 'not_claimed'
      AND coalesce(command->>'action', '') NOT IN ('dock', 'end-movement-loop', 'speak');
  END IF;
  IF EXISTS (SELECT 1 FROM app.action_record WHERE provider_id = body.id AND finished_at IS NULL
             AND coalesce(command->>'action', '') <> 'speak'
             AND (NOT (homeward OR ending) OR command->>'action' IN ('dock', 'end-movement-loop'))) THEN
    RAISE EXCEPTION USING ERRCODE = '55006', MESSAGE = CASE WHEN homeward THEN 'it is already on its way home'
                                                         ELSE 'the device already has an action waiting or running' END;
  END IF;

  SELECT * INTO world FROM app.environment WHERE organization_id = body.organization_id AND id = body.environment_id;
  live := world.director->>'mode' = 'live' AND app.director_in_hours(world.director, world.time_zone);

  -- The Body's open loop, if it can still be continued: its last sequence completed every step
  -- and the Body has not been waiting longer than the longest Idle_Timeout (120 seconds; Safe
  -- Return Home owns the real one and has already sent the Body home by then). Anything else ends it.
  SELECT * INTO lp FROM app.movement_loop WHERE provider_id = body.id AND ended_at IS NULL FOR UPDATE;
  IF FOUND THEN
    SELECT * INTO previous FROM app.action_record
    WHERE movement_loop_id = lp.id AND coalesce(command->>'action', '') <> 'end-movement-loop'
    ORDER BY created_at DESC LIMIT 1;
    IF ending THEN
      NULL;
    ELSIF NOT moving OR previous.id IS NULL
       -- The board reports a movement as inconclusive however it went; "complete" in its Sequence Execution Result
       -- is how the loop knows every step finished.
       OR previous.command_status IS DISTINCT FROM 'sent'
       OR previous.device_response->'sequenceExecutionResult'->>'terminalReason' IS DISTINCT FROM 'complete'
       OR previous.finished_at <= now() - interval '120 seconds' THEN
      UPDATE app.movement_loop SET ended_at = now(),
             end_reason = CASE WHEN NOT moving THEN 'ended_by_mate'
                               WHEN previous.command_status = 'sent'
                                    AND previous.device_response->'sequenceExecutionResult'->>'terminalReason' = 'complete' THEN 'idle_timeout'
                               ELSE 'not_completed' END
      WHERE id = lp.id;
      lp.id := NULL;
      previous.id := NULL;
    END IF;
  END IF;
  IF ending AND lp.id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'there is no open movement loop to end';
  END IF;

  IF moving THEN
    world_budget := app.move_budget(world.director);
    IF lp.id IS NOT NULL AND lp.used >= lp.budget THEN
      RAISE EXCEPTION USING ERRCODE = '42501',
        MESSAGE = format('its movement loop has reached its limit of %s moves', lp.budget);
    END IF;
  END IF;

  -- Who asked, if the message is a recent one from a member who can approve,
  -- and it hasn't already authorized something. A loop already covered by its own
  -- Loop_Request needs no new one.
  loop_covers := moving AND lp.id IS NOT NULL AND lp.approval = 'loop_request';
  IF asked_in IS NOT NULL AND NOT loop_covers THEN
    SELECT m.sender_user_id INTO asker
    FROM app.channel_message AS m
    JOIN app.membership AS ms ON ms.organization_id = m.organization_id AND ms.user_id = m.sender_user_id
    WHERE m.id = asked_in AND m.organization_id = body.organization_id AND m.environment_id = body.environment_id
      AND m.sender_kind = 'member' AND m.created_at >= now() - interval '15 minutes'
      AND ms.status = 'active' AND ms.role IN ('administrator', 'operator')
      AND NOT EXISTS (SELECT 1 FROM app.action_record AS used WHERE used.asked_in_message_id = asked_in);
  END IF;
  -- Live, a tested action needs nobody; going home and ending a loop never do.
  live := asker IS NULL AND NOT loop_covers AND (homeward OR ending OR (live AND capability.status = 'available'));
  approved := asker IS NOT NULL OR live OR loop_covers;
  how := CASE WHEN loop_covers THEN jsonb_build_object('at', now(), 'how', 'covered by the Loop_Request', 'message', lp.loop_request_message_id)
              WHEN asker IS NOT NULL THEN jsonb_build_object('by', asker, 'at', now(), 'how', 'asked in the Channel', 'message', asked_in)
              WHEN homeward THEN jsonb_build_object('at', now(), 'how', 'going home needs nobody')
              WHEN ending THEN jsonb_build_object('at', now(), 'how', 'ending a loop needs nobody')
              WHEN live THEN jsonb_build_object('at', now(), 'how', 'the World is live') END;

  IF moving THEN
    IF lp.id IS NULL THEN
      INSERT INTO app.movement_loop (organization_id, environment_id, provider_id, mate_id, budget, used,
                                     loop_request_message_id, investigation_id, approval)
      VALUES (body.organization_id, body.environment_id, body.id, proposing_mate_id, world_budget, 1,
              CASE WHEN asker IS NOT NULL THEN asked_in END,
              (SELECT i.id FROM app.investigation AS i
               WHERE i.organization_id = body.organization_id AND i.environment_id = body.environment_id AND i.ended_at IS NULL
               ORDER BY i.started_at DESC LIMIT 1),
              CASE WHEN asker IS NOT NULL THEN 'loop_request' WHEN live THEN 'live_world' ELSE 'per_sequence' END)
      RETURNING * INTO lp;
    ELSE
      UPDATE app.movement_loop SET used = used + 1 WHERE id = lp.id RETURNING * INTO lp;
    END IF;
    stored_command := bounded || jsonb_build_object('loop', jsonb_build_object(
      'id', lp.id, 'sequence', lp.used, 'budget', lp.budget, 'continuesActionId', previous.id));
  ELSIF ending THEN
    UPDATE app.movement_loop SET ended_at = now(), end_reason = 'ended_by_mate' WHERE id = lp.id;
    stored_command := bounded || jsonb_build_object('loop', jsonb_build_object('id', lp.id));
  ELSE
    stored_command := bounded;
  END IF;

  INSERT INTO app.action_record (id, organization_id, environment_id, provider_id, capability_id, mate_id, requested_by,
                                 purpose, parameters, stopping_condition, intended_result,
                                 approval_status, approval, command, expires_at, channel_message_id, asked_in_message_id,
                                 action_bounds_id, approved_command_json, approved_command_sha256,
                                 movement_loop_id, continues_action_id, move_grounds, move_intended_result)
  VALUES (coalesce(proposal_id, gen_random_uuid()), body.organization_id, body.environment_id, body.id, capability.id, proposing_mate_id, 'mate',
          left(coalesce(nullif(btrim(reason), ''), 'Proposed in the Channel'), 500), coalesce(requested, '{}'::jsonb),
          bounded, jsonb_build_object('capability', capability_name),
          CASE WHEN approved THEN 'approved' ELSE 'pending' END,
          how,
          stored_command, now() + CASE WHEN approved THEN interval '10 minutes' ELSE interval '30 minutes' END, message_id,
          CASE WHEN asker IS NULL THEN NULL ELSE asked_in END,
          bounds_id, approved_json, approved_sha,
          lp.id, CASE WHEN moving THEN previous.id END, grounds, left(nullif(btrim(intended), ''), 400))
  RETURNING id INTO action_id;
  IF moving AND lp.investigation_id IS NOT NULL THEN
    PERFORM app.append_case_history(lp.investigation_id, jsonb_build_object(
      'kind', 'movement_proposal', 'actionId', action_id, 'mateId', proposing_mate_id, 'sequence', lp.used,
      'purpose', left(coalesce(nullif(btrim(reason), ''), 'Proposed in the Channel'), 500),
      'grounds', coalesce(grounds, '[]'::jsonb), 'intendedResult', left(nullif(btrim(intended), ''), 400),
      'at', now()), NULL);
  END IF;
  RETURN action_id;
END;
$$;

-- ── What a board heard stays out of the agent read tools ─────────────────
-- Copies of 1762100000039's: an Observation marked heard keeps its summary, length and time for diagnostics, but its
-- words and a kept recording's id are its own Mate's only (Requirement 5.2).
CREATE OR REPLACE FUNCTION app.agent_read_events(after_seq bigint, max_events integer)
RETURNS TABLE (kind text, seq bigint, at timestamptz, detail jsonb)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = app, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  s record;
BEGIN
  SELECT * INTO s FROM app.agent_read_scope('read_events_since');
  IF NOT (s.can_read_channel OR s.can_read_diagnostics) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'this connection may read no events';
  END IF;
  IF after_seq IS NULL OR after_seq < 0 OR max_events IS NULL OR max_events < 1 OR max_events > 500 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'read after a position of 0 or more, at most 500 events';
  END IF;
  RETURN QUERY
  SELECT e.kind, e.seq, e.at, e.detail FROM (
    SELECT 'channel_entry'::text AS kind, m.world_event_seq AS seq, m.created_at AS at,
      pg_catalog.jsonb_build_object(
        'entryId', m.id,
        'speakerKind', m.sender_kind,
        'mateId', m.sender_mate_id,
        'speaker', m.sender_label,
        'addressedTo', coalesce((
          SELECT pg_catalog.jsonb_agg(a.display_name ORDER BY a.display_name)
            FROM app.mate AS a
           WHERE a.organization_id = m.organization_id AND a.environment_id = m.environment_id
             AND a.id = ANY (m.addressee_mate_ids)), '[]'::jsonb),
        'wakeReason', m.wake_reason,
        'text', m.body,
        'observationIds', pg_catalog.to_jsonb(m.observation_ids),
        'pictureNote', m.request ->> 'picture',
        'pictureKeys', CASE WHEN s.can_see_pictures
          THEN app.agent_picture_keys(m.organization_id, m.environment_id, pg_catalog.to_jsonb(m.media_ids))
          ELSE '[]'::jsonb END,
        'hasPicture', pg_catalog.cardinality(m.media_ids) > 0,
        'timing', t.turn_timing
      ) AS detail
      FROM app.channel_message AS m
      LEFT JOIN app.turn_input_record AS t ON t.channel_entry_id = m.id AND t.organization_id = m.organization_id
     WHERE s.can_read_channel
       AND m.organization_id = s.organization_id AND m.environment_id = s.environment_id
       AND m.world_event_seq > after_seq
    UNION ALL
    SELECT 'observation', o.world_event_seq, o.received_at,
      pg_catalog.jsonb_build_object(
        'observationId', o.id,
        'deviceId', o.provider_id,
        'device', p.display_alias,
        'observationType', o.observation_type,
        -- A board's voice: what a board heard is its own Mate's; the words and a kept recording's id stay out.
        'fact', CASE WHEN o.fact->'heard' = 'true'::jsonb THEN o.fact - 'words' - 'keptAudioId' ELSE o.fact END,
        'sourceTime', o.source_time,
        'pictureKeys', CASE WHEN s.can_see_pictures
          THEN app.agent_picture_keys(o.organization_id, o.environment_id, o.media_ids)
          ELSE '[]'::jsonb END,
        'hasPicture', pg_catalog.jsonb_array_length(o.media_ids) > 0)
      FROM app.observation AS o
      JOIN app.provider AS p ON p.organization_id = o.organization_id AND p.environment_id = o.environment_id AND p.id = o.provider_id
     WHERE s.can_read_diagnostics
       AND o.organization_id = s.organization_id AND o.environment_id = s.environment_id
       AND o.world_event_seq > after_seq
    UNION ALL
    SELECT 'check_result', c.world_event_seq, coalesce(c.evidence_time, c.updated_at),
      pg_catalog.jsonb_build_object(
        'deviceId', c.provider_id,
        'device', p.display_alias,
        'capability', c.name,
        'outcome', c.status,
        'reason', c.observed_result)
      FROM app.provider_capability AS c
      JOIN app.provider AS p ON p.organization_id = c.organization_id AND p.environment_id = c.environment_id AND p.id = c.provider_id
     WHERE s.can_read_diagnostics
       AND c.organization_id = s.organization_id AND c.environment_id = s.environment_id
       AND c.world_event_seq > after_seq
    UNION ALL
    SELECT 'gateway_status', g.world_event_seq, g.event_time,
      pg_catalog.jsonb_build_object('gatewayId', g.gateway_id, 'gateway', w.name, 'status', g.status)
      FROM app.gateway_status_event AS g
      JOIN app.gateway AS w ON w.organization_id = g.organization_id AND w.environment_id = g.environment_id AND w.id = g.gateway_id
     WHERE s.can_read_diagnostics
       AND g.organization_id = s.organization_id AND g.environment_id = s.environment_id
       AND g.world_event_seq > after_seq
  ) AS e
  ORDER BY e.seq
  LIMIT max_events;
END;
$$;

CREATE OR REPLACE FUNCTION app.agent_read_health(observations_per_device integer)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = app, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  s record;
BEGIN
  SELECT * INTO s FROM app.agent_read_scope('read_diagnostics_health');
  IF NOT s.can_read_diagnostics THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'health needs read_diagnostics';
  END IF;
  IF observations_per_device IS NULL OR observations_per_device < 0 OR observations_per_device > 50 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'ask for 0 to 50 observations per device';
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    'devices', coalesce((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'deviceId', p.id,
          'device', p.display_alias,
          'model', dm.slug,
          'capabilities', coalesce((
            SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                'capability', c.name, 'kind', c.kind, 'status', c.status,
                'lastCheckedAt', c.evidence_time, 'checkResult', c.observed_result) ORDER BY c.name)
              FROM app.provider_capability AS c
             WHERE c.organization_id = p.organization_id AND c.environment_id = p.environment_id
               AND c.provider_id = p.id AND c.removed_at IS NULL), '[]'::jsonb),
          'recentObservations', coalesce((
            SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                'observedAt', r.received_at, 'observationType', r.observation_type, 'fact', r.fact) ORDER BY r.received_at DESC)
              -- A board's voice: what a board heard is its own Mate's; the words and a kept recording's id stay out.
              FROM (SELECT o.received_at, o.observation_type, CASE WHEN o.fact->'heard' = 'true'::jsonb THEN o.fact - 'words' - 'keptAudioId' ELSE o.fact END AS fact
                      FROM app.observation AS o
                     WHERE o.organization_id = p.organization_id AND o.environment_id = p.environment_id AND o.provider_id = p.id
                     ORDER BY o.received_at DESC
                     LIMIT observations_per_device) AS r), '[]'::jsonb)
        ) ORDER BY p.display_alias, p.id)
        FROM app.provider AS p
        LEFT JOIN app.installed_device AS d ON d.organization_id = p.organization_id AND d.environment_id = p.environment_id AND d.provider_id = p.id
        LEFT JOIN catalog.device_model AS dm ON dm.id = d.device_model_id
       WHERE p.organization_id = s.organization_id AND p.environment_id = s.environment_id
         AND p.kind = 'installed_device' AND p.removed_at IS NULL), '[]'::jsonb),
    'gateways', coalesce((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'gatewayId', g.id,
          'gateway', g.name,
          'lastSeenAt', g.last_seen_at,
          'latestStatus', (SELECT e.status FROM app.gateway_status_event AS e
                            WHERE e.organization_id = g.organization_id AND e.gateway_id = g.id
                            ORDER BY e.world_event_seq DESC LIMIT 1),
          'latestStatusAt', (SELECT e.event_time FROM app.gateway_status_event AS e
                              WHERE e.organization_id = g.organization_id AND e.gateway_id = g.id
                              ORDER BY e.world_event_seq DESC LIMIT 1)
        ) ORDER BY g.name, g.id)
        FROM app.gateway AS g
       WHERE g.organization_id = s.organization_id AND g.environment_id = s.environment_id
         AND g.removed_at IS NULL), '[]'::jsonb));
END;
$$;

-- ── New kinds ───────────────────────────────────────────────────────────────
-- `speak` work turns a Mate's posted line into a Speak_Action, and later deletes its audio.
ALTER TABLE app.pending_work DROP CONSTRAINT pending_work_kind_check;
ALTER TABLE app.pending_work ADD CONSTRAINT pending_work_kind_check
  CHECK (kind IN ('observation', 'mate_turn', 'director_turn', 'heartbeat', 'investigation_step', 'diary', 'wrap_up', 'consolidate', 'perceive', 'action_outcome',
                  'social_post', 'social_post_check', 'social_refresh', 'speak'));

-- A recording the owner chose to keep is `audio` media: raw 16-bit mono PCM, as the board sends it.
ALTER TABLE app.media_object DROP CONSTRAINT media_object_media_kind_check;
ALTER TABLE app.media_object ADD CONSTRAINT media_object_media_kind_check CHECK (media_kind IN ('still', 'clip', 'audio'));
ALTER TABLE app.media_object DROP CONSTRAINT media_object_mime_type_check;
ALTER TABLE app.media_object ADD CONSTRAINT media_object_mime_type_check
  CHECK (mime_type IN ('image/jpeg', 'image/png', 'video/mp4', 'audio/L16'));

-- Down Migration

-- What only this story added goes first: its work, its kept recordings' rows (their stored files are not deleted
-- here), and its lines still waiting, which the original index would not allow side by side.
DELETE FROM app.pending_work WHERE kind = 'speak';
ALTER TABLE app.pending_work DROP CONSTRAINT pending_work_kind_check;
ALTER TABLE app.pending_work ADD CONSTRAINT pending_work_kind_check
  CHECK (kind IN ('observation', 'mate_turn', 'director_turn', 'heartbeat', 'investigation_step', 'diary', 'wrap_up', 'consolidate', 'perceive', 'action_outcome',
                  'social_post', 'social_post_check', 'social_refresh'));

DELETE FROM app.media_object WHERE media_kind = 'audio' OR mime_type = 'audio/L16';
ALTER TABLE app.media_object DROP CONSTRAINT media_object_mime_type_check;
ALTER TABLE app.media_object ADD CONSTRAINT media_object_mime_type_check CHECK (mime_type IN ('image/jpeg', 'image/png', 'video/mp4'));
ALTER TABLE app.media_object DROP CONSTRAINT media_object_media_kind_check;
ALTER TABLE app.media_object ADD CONSTRAINT media_object_media_kind_check CHECK (media_kind IN ('still', 'clip'));

UPDATE app.action_record SET approval_status = 'expired', finished_at = now(), updated_at = now(),
       blocked_reason = 'the speaker''s actions were removed', version = version + 1
WHERE finished_at IS NULL AND command->>'action' = 'speak';

-- The index exactly as 1762100000022 made it.
DROP INDEX app.action_record_one_open_per_device_idx;
CREATE UNIQUE INDEX action_record_one_open_per_device_idx ON app.action_record (provider_id)
  WHERE finished_at IS NULL AND approval_status IN ('pending', 'approved') AND coalesce(command->>'action', '') <> 'dock';

DROP INDEX app.action_record_one_speech_per_line_idx;
DROP FUNCTION app.claimed_speech(uuid);
DROP FUNCTION app.queue_speech(uuid, uuid, uuid, integer, uuid);
DROP FUNCTION app.board_voice_settings();
DROP FUNCTION app.set_voice_settings(uuid, uuid, jsonb);
DROP FUNCTION app.voice_capability(uuid, text);
ALTER TABLE app.installed_device DROP CONSTRAINT installed_device_voice_settings_check;
ALTER TABLE app.installed_device DROP COLUMN voice_settings;

-- The two models go, as Tuya's and Tapo's did: a World that added one of these parts removes it first.
DELETE FROM catalog.device_model WHERE slug IN ('respeaker-2mics-hat-v2', 'adxl345');

-- app.agent_read_events and app.agent_read_health exactly as 1762100000039 has them.
CREATE OR REPLACE FUNCTION app.agent_read_events(after_seq bigint, max_events integer)
RETURNS TABLE (kind text, seq bigint, at timestamptz, detail jsonb)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = app, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  s record;
BEGIN
  SELECT * INTO s FROM app.agent_read_scope('read_events_since');
  IF NOT (s.can_read_channel OR s.can_read_diagnostics) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'this connection may read no events';
  END IF;
  IF after_seq IS NULL OR after_seq < 0 OR max_events IS NULL OR max_events < 1 OR max_events > 500 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'read after a position of 0 or more, at most 500 events';
  END IF;
  RETURN QUERY
  SELECT e.kind, e.seq, e.at, e.detail FROM (
    SELECT 'channel_entry'::text AS kind, m.world_event_seq AS seq, m.created_at AS at,
      pg_catalog.jsonb_build_object(
        'entryId', m.id,
        'speakerKind', m.sender_kind,
        'mateId', m.sender_mate_id,
        'speaker', m.sender_label,
        'addressedTo', coalesce((
          SELECT pg_catalog.jsonb_agg(a.display_name ORDER BY a.display_name)
            FROM app.mate AS a
           WHERE a.organization_id = m.organization_id AND a.environment_id = m.environment_id
             AND a.id = ANY (m.addressee_mate_ids)), '[]'::jsonb),
        'wakeReason', m.wake_reason,
        'text', m.body,
        'observationIds', pg_catalog.to_jsonb(m.observation_ids),
        'pictureNote', m.request ->> 'picture',
        'pictureKeys', CASE WHEN s.can_see_pictures
          THEN app.agent_picture_keys(m.organization_id, m.environment_id, pg_catalog.to_jsonb(m.media_ids))
          ELSE '[]'::jsonb END,
        'hasPicture', pg_catalog.cardinality(m.media_ids) > 0,
        'timing', t.turn_timing
      ) AS detail
      FROM app.channel_message AS m
      LEFT JOIN app.turn_input_record AS t ON t.channel_entry_id = m.id AND t.organization_id = m.organization_id
     WHERE s.can_read_channel
       AND m.organization_id = s.organization_id AND m.environment_id = s.environment_id
       AND m.world_event_seq > after_seq
    UNION ALL
    SELECT 'observation', o.world_event_seq, o.received_at,
      pg_catalog.jsonb_build_object(
        'observationId', o.id,
        'deviceId', o.provider_id,
        'device', p.display_alias,
        'observationType', o.observation_type,
        'fact', o.fact,
        'sourceTime', o.source_time,
        'pictureKeys', CASE WHEN s.can_see_pictures
          THEN app.agent_picture_keys(o.organization_id, o.environment_id, o.media_ids)
          ELSE '[]'::jsonb END,
        'hasPicture', pg_catalog.jsonb_array_length(o.media_ids) > 0)
      FROM app.observation AS o
      JOIN app.provider AS p ON p.organization_id = o.organization_id AND p.environment_id = o.environment_id AND p.id = o.provider_id
     WHERE s.can_read_diagnostics
       AND o.organization_id = s.organization_id AND o.environment_id = s.environment_id
       AND o.world_event_seq > after_seq
    UNION ALL
    SELECT 'check_result', c.world_event_seq, coalesce(c.evidence_time, c.updated_at),
      pg_catalog.jsonb_build_object(
        'deviceId', c.provider_id,
        'device', p.display_alias,
        'capability', c.name,
        'outcome', c.status,
        'reason', c.observed_result)
      FROM app.provider_capability AS c
      JOIN app.provider AS p ON p.organization_id = c.organization_id AND p.environment_id = c.environment_id AND p.id = c.provider_id
     WHERE s.can_read_diagnostics
       AND c.organization_id = s.organization_id AND c.environment_id = s.environment_id
       AND c.world_event_seq > after_seq
    UNION ALL
    SELECT 'gateway_status', g.world_event_seq, g.event_time,
      pg_catalog.jsonb_build_object('gatewayId', g.gateway_id, 'gateway', w.name, 'status', g.status)
      FROM app.gateway_status_event AS g
      JOIN app.gateway AS w ON w.organization_id = g.organization_id AND w.environment_id = g.environment_id AND w.id = g.gateway_id
     WHERE s.can_read_diagnostics
       AND g.organization_id = s.organization_id AND g.environment_id = s.environment_id
       AND g.world_event_seq > after_seq
  ) AS e
  ORDER BY e.seq
  LIMIT max_events;
END;
$$;

CREATE OR REPLACE FUNCTION app.agent_read_health(observations_per_device integer)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = app, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  s record;
BEGIN
  SELECT * INTO s FROM app.agent_read_scope('read_diagnostics_health');
  IF NOT s.can_read_diagnostics THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'health needs read_diagnostics';
  END IF;
  IF observations_per_device IS NULL OR observations_per_device < 0 OR observations_per_device > 50 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'ask for 0 to 50 observations per device';
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    'devices', coalesce((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'deviceId', p.id,
          'device', p.display_alias,
          'model', dm.slug,
          'capabilities', coalesce((
            SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                'capability', c.name, 'kind', c.kind, 'status', c.status,
                'lastCheckedAt', c.evidence_time, 'checkResult', c.observed_result) ORDER BY c.name)
              FROM app.provider_capability AS c
             WHERE c.organization_id = p.organization_id AND c.environment_id = p.environment_id
               AND c.provider_id = p.id AND c.removed_at IS NULL), '[]'::jsonb),
          'recentObservations', coalesce((
            SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                'observedAt', r.received_at, 'observationType', r.observation_type, 'fact', r.fact) ORDER BY r.received_at DESC)
              FROM (SELECT o.received_at, o.observation_type, o.fact
                      FROM app.observation AS o
                     WHERE o.organization_id = p.organization_id AND o.environment_id = p.environment_id AND o.provider_id = p.id
                     ORDER BY o.received_at DESC
                     LIMIT observations_per_device) AS r), '[]'::jsonb)
        ) ORDER BY p.display_alias, p.id)
        FROM app.provider AS p
        LEFT JOIN app.installed_device AS d ON d.organization_id = p.organization_id AND d.environment_id = p.environment_id AND d.provider_id = p.id
        LEFT JOIN catalog.device_model AS dm ON dm.id = d.device_model_id
       WHERE p.organization_id = s.organization_id AND p.environment_id = s.environment_id
         AND p.kind = 'installed_device' AND p.removed_at IS NULL), '[]'::jsonb),
    'gateways', coalesce((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'gatewayId', g.id,
          'gateway', g.name,
          'lastSeenAt', g.last_seen_at,
          'latestStatus', (SELECT e.status FROM app.gateway_status_event AS e
                            WHERE e.organization_id = g.organization_id AND e.gateway_id = g.id
                            ORDER BY e.world_event_seq DESC LIMIT 1),
          'latestStatusAt', (SELECT e.event_time FROM app.gateway_status_event AS e
                              WHERE e.organization_id = g.organization_id AND e.gateway_id = g.id
                              ORDER BY e.world_event_seq DESC LIMIT 1)
        ) ORDER BY g.name, g.id)
        FROM app.gateway AS g
       WHERE g.organization_id = s.organization_id AND g.environment_id = s.environment_id
         AND g.removed_at IS NULL), '[]'::jsonb));
END;
$$;

-- app.propose_device_action (14 arguments) exactly as 1762100000057 has it.
CREATE OR REPLACE FUNCTION app.propose_device_action(target_environment_id uuid, proposing_mate_id uuid, capability_name text,
                                          requested jsonb, reason text, message_id uuid, asked_in uuid,
                                          proposal_id uuid, bounds_id uuid, approved_json text, approved_sha text,
                                          grounds jsonb, intended text, end_loop boolean)
RETURNS uuid
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  body app.provider%ROWTYPE;
  capability app.provider_capability%ROWTYPE;
  bounded jsonb;
  stored_command jsonb;
  action_id uuid;
  asker uuid;
  world app.environment%ROWTYPE;
  live boolean;
  homeward boolean;
  ending boolean := coalesce(end_loop, false);
  moving boolean := approved_json IS NOT NULL;
  lp app.movement_loop%ROWTYPE;
  previous app.action_record%ROWTYPE;
  world_budget integer;
  loop_covers boolean := false;
  approved boolean;
  how jsonb;
BEGIN
  SELECT p.* INTO body
  FROM app.embodiment AS e
  JOIN app.provider AS p ON p.id = e.provider_id AND p.organization_id = e.organization_id
  WHERE e.mate_id = proposing_mate_id AND p.environment_id = target_environment_id AND p.removed_at IS NULL;
  IF NOT FOUND OR NOT (app.current_principal_type() = 'background_agent'
                       AND app.principal_has_environment_scope(body.organization_id, body.environment_id)
                       AND app.operation_is('character_write')) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'a Mate proposes actions only for its own body';
  END IF;
  IF body.paused_at IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'this device is paused, so nothing acts through it';
  END IF;
  SELECT * INTO capability FROM app.provider_capability AS c
  WHERE c.provider_id = body.id AND c.name = capability_name AND c.kind = 'physical_action' AND c.removed_at IS NULL;
  IF ending THEN
    IF capability_name <> 'local.action.bounded-movement-sequence' OR moving THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'only a movement loop can be ended';
    END IF;
    bounded := jsonb_build_object('action', 'end-movement-loop');
  ELSIF approved_json IS NULL THEN
    IF approved_sha IS NOT NULL OR bounds_id IS NOT NULL OR proposal_id IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'a stored movement command needs its bytes';
    END IF;
    bounded := app.bounded_command(capability_name, coalesce(requested, '{}'::jsonb));
  ELSE
    -- A movement proposal: the same approval rules below, with its exact bytes kept as proposed.
    bounded := app.check_bounded_movement_command(body, proposing_mate_id, capability_name, proposal_id, bounds_id,
                                                  approved_json, approved_sha);
  END IF;
  IF capability.id IS NULL OR bounded IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'its body has no action by that name that can run yet';
  END IF;
  IF NOT capability.owner_enabled THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'that action is switched off';
  END IF;
  IF grounds IS NOT NULL AND (jsonb_typeof(grounds) <> 'array' OR jsonb_array_length(grounds) > 8) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'the grounds of a move are a short list';
  END IF;
  homeward := bounded->>'action' = 'dock';
  UPDATE app.action_record SET approval_status = 'expired', finished_at = now(), updated_at = now(),
         blocked_reason = 'nobody answered in time', version = version + 1
  WHERE provider_id = body.id AND finished_at IS NULL AND approval_status = 'pending' AND expires_at <= now();
  IF homeward OR ending THEN
    -- Going home, or ending the loop, replaces anything not yet started, and may cut a running action short.
    UPDATE app.action_record SET approval_status = 'expired', finished_at = now(), updated_at = now(),
           blocked_reason = CASE WHEN ending THEN 'the loop was ended instead' ELSE 'it was sent home instead' END,
           version = version + 1
    WHERE provider_id = body.id AND finished_at IS NULL AND command_status = 'not_claimed'
      AND coalesce(command->>'action', '') NOT IN ('dock', 'end-movement-loop');
  END IF;
  IF EXISTS (SELECT 1 FROM app.action_record WHERE provider_id = body.id AND finished_at IS NULL
             AND (NOT (homeward OR ending) OR command->>'action' IN ('dock', 'end-movement-loop'))) THEN
    RAISE EXCEPTION USING ERRCODE = '55006', MESSAGE = CASE WHEN homeward THEN 'it is already on its way home'
                                                         ELSE 'the device already has an action waiting or running' END;
  END IF;

  SELECT * INTO world FROM app.environment WHERE organization_id = body.organization_id AND id = body.environment_id;
  live := world.director->>'mode' = 'live' AND app.director_in_hours(world.director, world.time_zone);

  -- The Body's open loop, if it can still be continued: its last sequence completed every step
  -- and the Body has not been waiting longer than the longest Idle_Timeout (120 seconds; Safe
  -- Return Home owns the real one and has already sent the Body home by then). Anything else ends it.
  SELECT * INTO lp FROM app.movement_loop WHERE provider_id = body.id AND ended_at IS NULL FOR UPDATE;
  IF FOUND THEN
    SELECT * INTO previous FROM app.action_record
    WHERE movement_loop_id = lp.id AND coalesce(command->>'action', '') <> 'end-movement-loop'
    ORDER BY created_at DESC LIMIT 1;
    IF ending THEN
      NULL;
    ELSIF NOT moving OR previous.id IS NULL
       -- The board reports a movement as inconclusive however it went; "complete" in its Sequence Execution Result
       -- is how the loop knows every step finished.
       OR previous.command_status IS DISTINCT FROM 'sent'
       OR previous.device_response->'sequenceExecutionResult'->>'terminalReason' IS DISTINCT FROM 'complete'
       OR previous.finished_at <= now() - interval '120 seconds' THEN
      UPDATE app.movement_loop SET ended_at = now(),
             end_reason = CASE WHEN NOT moving THEN 'ended_by_mate'
                               WHEN previous.command_status = 'sent'
                                    AND previous.device_response->'sequenceExecutionResult'->>'terminalReason' = 'complete' THEN 'idle_timeout'
                               ELSE 'not_completed' END
      WHERE id = lp.id;
      lp.id := NULL;
      previous.id := NULL;
    END IF;
  END IF;
  IF ending AND lp.id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'there is no open movement loop to end';
  END IF;

  IF moving THEN
    world_budget := app.move_budget(world.director);
    IF lp.id IS NOT NULL AND lp.used >= lp.budget THEN
      RAISE EXCEPTION USING ERRCODE = '42501',
        MESSAGE = format('its movement loop has reached its limit of %s moves', lp.budget);
    END IF;
  END IF;

  -- Who asked, if the message is a recent one from a member who can approve,
  -- and it hasn't already authorized something. A loop already covered by its own
  -- Loop_Request needs no new one.
  loop_covers := moving AND lp.id IS NOT NULL AND lp.approval = 'loop_request';
  IF asked_in IS NOT NULL AND NOT loop_covers THEN
    SELECT m.sender_user_id INTO asker
    FROM app.channel_message AS m
    JOIN app.membership AS ms ON ms.organization_id = m.organization_id AND ms.user_id = m.sender_user_id
    WHERE m.id = asked_in AND m.organization_id = body.organization_id AND m.environment_id = body.environment_id
      AND m.sender_kind = 'member' AND m.created_at >= now() - interval '15 minutes'
      AND ms.status = 'active' AND ms.role IN ('administrator', 'operator')
      AND NOT EXISTS (SELECT 1 FROM app.action_record AS used WHERE used.asked_in_message_id = asked_in);
  END IF;
  -- Live, a tested action needs nobody; going home and ending a loop never do.
  live := asker IS NULL AND NOT loop_covers AND (homeward OR ending OR (live AND capability.status = 'available'));
  approved := asker IS NOT NULL OR live OR loop_covers;
  how := CASE WHEN loop_covers THEN jsonb_build_object('at', now(), 'how', 'covered by the Loop_Request', 'message', lp.loop_request_message_id)
              WHEN asker IS NOT NULL THEN jsonb_build_object('by', asker, 'at', now(), 'how', 'asked in the Channel', 'message', asked_in)
              WHEN homeward THEN jsonb_build_object('at', now(), 'how', 'going home needs nobody')
              WHEN ending THEN jsonb_build_object('at', now(), 'how', 'ending a loop needs nobody')
              WHEN live THEN jsonb_build_object('at', now(), 'how', 'the World is live') END;

  IF moving THEN
    IF lp.id IS NULL THEN
      INSERT INTO app.movement_loop (organization_id, environment_id, provider_id, mate_id, budget, used,
                                     loop_request_message_id, investigation_id, approval)
      VALUES (body.organization_id, body.environment_id, body.id, proposing_mate_id, world_budget, 1,
              CASE WHEN asker IS NOT NULL THEN asked_in END,
              (SELECT i.id FROM app.investigation AS i
               WHERE i.organization_id = body.organization_id AND i.environment_id = body.environment_id AND i.ended_at IS NULL
               ORDER BY i.started_at DESC LIMIT 1),
              CASE WHEN asker IS NOT NULL THEN 'loop_request' WHEN live THEN 'live_world' ELSE 'per_sequence' END)
      RETURNING * INTO lp;
    ELSE
      UPDATE app.movement_loop SET used = used + 1 WHERE id = lp.id RETURNING * INTO lp;
    END IF;
    stored_command := bounded || jsonb_build_object('loop', jsonb_build_object(
      'id', lp.id, 'sequence', lp.used, 'budget', lp.budget, 'continuesActionId', previous.id));
  ELSIF ending THEN
    UPDATE app.movement_loop SET ended_at = now(), end_reason = 'ended_by_mate' WHERE id = lp.id;
    stored_command := bounded || jsonb_build_object('loop', jsonb_build_object('id', lp.id));
  ELSE
    stored_command := bounded;
  END IF;

  INSERT INTO app.action_record (id, organization_id, environment_id, provider_id, capability_id, mate_id, requested_by,
                                 purpose, parameters, stopping_condition, intended_result,
                                 approval_status, approval, command, expires_at, channel_message_id, asked_in_message_id,
                                 action_bounds_id, approved_command_json, approved_command_sha256,
                                 movement_loop_id, continues_action_id, move_grounds, move_intended_result)
  VALUES (coalesce(proposal_id, gen_random_uuid()), body.organization_id, body.environment_id, body.id, capability.id, proposing_mate_id, 'mate',
          left(coalesce(nullif(btrim(reason), ''), 'Proposed in the Channel'), 500), coalesce(requested, '{}'::jsonb),
          bounded, jsonb_build_object('capability', capability_name),
          CASE WHEN approved THEN 'approved' ELSE 'pending' END,
          how,
          stored_command, now() + CASE WHEN approved THEN interval '10 minutes' ELSE interval '30 minutes' END, message_id,
          CASE WHEN asker IS NULL THEN NULL ELSE asked_in END,
          bounds_id, approved_json, approved_sha,
          lp.id, CASE WHEN moving THEN previous.id END, grounds, left(nullif(btrim(intended), ''), 400))
  RETURNING id INTO action_id;
  IF moving AND lp.investigation_id IS NOT NULL THEN
    PERFORM app.append_case_history(lp.investigation_id, jsonb_build_object(
      'kind', 'movement_proposal', 'actionId', action_id, 'mateId', proposing_mate_id, 'sequence', lp.used,
      'purpose', left(coalesce(nullif(btrim(reason), ''), 'Proposed in the Channel'), 500),
      'grounds', coalesce(grounds, '[]'::jsonb), 'intendedResult', left(nullif(btrim(intended), ''), 400),
      'at', now()), NULL);
  END IF;
  RETURN action_id;
END;
$$;

-- app.try_device_action exactly as 1762100000057 has it.
CREATE OR REPLACE FUNCTION app.try_device_action(target_environment_id uuid, target_provider_id uuid,
                                      capability_name text, requested jsonb DEFAULT '{}'::jsonb)
RETURNS uuid
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  device app.provider%ROWTYPE;
  capability app.provider_capability%ROWTYPE;
  bounded jsonb;
  action_id uuid;
  homeward boolean;
BEGIN
  SELECT * INTO device FROM app.provider
  WHERE environment_id = target_environment_id AND id = target_provider_id AND removed_at IS NULL;
  IF NOT FOUND OR NOT (app.interactive_role_allows(device.organization_id, ARRAY['administrator'])
                       AND app.principal_has_environment_scope(device.organization_id, device.environment_id)
                       AND app.operation_is('action_approval')) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'only the owner tries a device''s actions';
  END IF;
  IF device.paused_at IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'this device is paused, so nothing acts through it';
  END IF;
  SELECT * INTO capability FROM app.provider_capability AS c
  WHERE c.provider_id = device.id AND c.name = capability_name AND c.kind = 'physical_action' AND c.removed_at IS NULL;
  bounded := app.bounded_command(capability_name, coalesce(requested, '{}'::jsonb));
  IF capability.id IS NULL OR bounded IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'this device has no action by that name that can be tried yet';
  END IF;
  IF NOT capability.owner_enabled THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'that action is switched off';
  END IF;
  homeward := bounded->>'action' = 'dock';
  -- A device is reached by its own board or by the World's Gateway, never both.
  IF NOT EXISTS (SELECT 1 FROM app.controller AS board
                 WHERE board.provider_id = device.id AND board.revoked_at IS NULL AND board.held_at IS NULL)
     AND NOT EXISTS (SELECT 1 FROM app.installed_device AS placed
                     JOIN app.gateway AS home ON home.organization_id = placed.organization_id
                                             AND home.environment_id = placed.environment_id
                                             AND home.id = placed.gateway_id AND home.removed_at IS NULL
                     WHERE placed.provider_id = device.id) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'connect the device''s board first';
  END IF;

  -- An earlier try that the board never picked up gives way to this one.
  UPDATE app.action_record SET approval_status = 'expired', finished_at = now(), updated_at = now(),
         blocked_reason = 'replaced by a newer try', version = version + 1
  WHERE provider_id = device.id AND finished_at IS NULL AND command_status = 'not_claimed';
  -- Going home may cut a running action short; anything else waits for it.
  IF EXISTS (SELECT 1 FROM app.action_record WHERE provider_id = device.id AND finished_at IS NULL
             AND (NOT homeward OR command->>'action' = 'dock')) THEN
    RAISE EXCEPTION USING ERRCODE = '55006', MESSAGE = CASE WHEN homeward THEN 'it is already on its way home'
                                                         ELSE 'the device is still doing the last action' END;
  END IF;

  INSERT INTO app.action_record (organization_id, environment_id, provider_id, capability_id, requested_by,
                                 purpose, parameters, stopping_condition, intended_result,
                                 approval_status, approval, command, expires_at)
  VALUES (device.organization_id, device.environment_id, device.id, capability.id, 'owner',
          'Try it from the device card', coalesce(requested, '{}'::jsonb), bounded, jsonb_build_object('capability', capability_name),
          'approved', jsonb_build_object('by', app.context_uuid('app.principal_id'), 'at', now(), 'how', 'try_it'),
          bounded, now() + interval '10 minutes')
  RETURNING id INTO action_id;
  RETURN action_id;
END;
$$;

-- catalog.check_gateway_ways() exactly as 1762100000068 has it.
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

-- catalog.check_action_entries() exactly as 1762100000072 has it.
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
