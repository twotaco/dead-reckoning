-- Up Migration

-- A Mate learns its own Body, group 1: every run is a test, and Risk decides what runs on its own.
--
-- Any settled outcome of an action, whoever asked for it, now marks its capability Available or Not working, and the
-- record says how it was tested: "Tried from the device card" for the owner's Try it, "Used by its Mate" for any other
-- run. An action whose entry says it is not a Mate's to ask for (`mate: false`, such as a line said aloud) is still
-- tested only by the owner's Try it. A registry entry's physical action may give a Risk (`risk`: none, low or high; none given means high), and in a
-- Live World inside its hours a Mate's proposal of a none or low action runs without a person, tested or not. A high
-- action keeps today's rule. Nothing here is written for one device model, one Mate or one World; only the backfill
-- below names the models it set.
--
-- Functions replaced, each an exact copy of its latest form with only the lines marked "-- changed" different, and the
-- migration that latest form came from:
--   catalog.check_gateway_ways()                 1762100000075  (a `risk`, when present, is on a physical action and
--                                                               is none, low or high)
--   app.finish_device_action(uuid, uuid, text, jsonb, text)
--                                                1762100000019  (CREATE became CREATE OR REPLACE; any requester's
--                                                               successful or failed outcome sets the status, except
--                                                               for an action whose entry says `mate: false`, which
--                                                               only the owner's Try it tests)
--   app.settle_action_outcome(uuid, text, text, uuid[])
--                                                1762100000071  (CREATE became CREATE OR REPLACE; the same)
--   app.propose_device_action(... 14 arguments)  1762100000074  (live, a none or low Risk action needs nobody)
-- New: app.action_risk(uuid, text), the Risk of a capability on one device, used by app.propose_device_action (and,
--      from group 3, app.mark_for_itself) only;
--      app.owner_tests_only(uuid), whether an entry of the capability's device says `mate: false`, used by the two
--      functions above only.
--
-- The Risk each shipped model's physical actions were given (Requirement 2.2, the design's table):
--   irobot-braava-jet-m6    local.action.bounded-start-stop     high  it drives the Body
--   irobot-roomba-960       local.action.bounded-start-stop     high  it drives the Body
--   irobot-roomba-960       local.action.dock                   high  it drives the Body home
--   irobot-roomba-960       local.action.find                   low   a sound so it can be found
--   raspberry-pi-camera     pi.camera.take-picture              none  a picture
--   raspberry-pi-zero-w     pi.usb.serial-relay                 high  everything else (no action entry)
--   respeaker-2mics-hat-v2  respeaker.leds.show                 high  everything else (and not a Mate's: mate false)
--   respeaker-2mics-hat-v2  respeaker.speaker.speak             high  everything else (and not a Mate's: mate false)
--   smart-light-switch      local.action.bounded-on-then-off    high  everything else (no action entry)
--   tapo-l530e              tapo.action.set-brightness          low   a light's brightness
--   tapo-l530e              tapo.action.set-colour              low   a light's colour
--   tapo-l530e              tapo.action.set-white-temperature   low   a light's white temperature
--   tapo-l530e              tapo.action.switch                  low   a light's switch
--   tapo-p105               tapo.action.switch                  high  a plug's switch, which may power anything
--   tplink-tapo-c200        onvif.ptz-control                   low   a camera look that turns back
--   tplink-tapo-c200        onvif.ptz-free                      low   a camera free look that turns back
--   tplink-tapo-c200        rtsp.take-picture                   none  a picture
--   tplink-tapo-c520ws      onvif.ptz-control                   low   a camera look that turns back
--   tplink-tapo-c520ws      onvif.ptz-free                      low   a camera free look that turns back
--   tplink-tapo-c520ws      rtsp.take-picture                   none  a picture
--   tuya-door-lock          tuya.action.remote-unlock           high  everything else (no action entry)
--   tuya-smoke-alarm        tuya.action.alarm-mute              high  everything else (no action entry)
-- The backfill is a rule, not this list, so a model that exists only in one database gets its Risk the same way: a Tuya
-- model whose category is a light and whose action only switches is low, any other Tuya action high. A model saved
-- later without a `risk` is high.
--
-- Group 1 creates no table, policy or grant on a table. Its new functions are revoked from PUBLIC and granted to nobody:
-- only definer functions call them.
--
-- Group 2, Body_Knowledge: a Mate keeps what it learned about its own Body, each fact citing Observations from that Body.
-- New table app.body_fact, forced row-level security with one select policy for members of the World (like
-- app.device_view in 1762100000072) and a select grant only: no direct writes. New definer functions, revoked from
-- PUBLIC and granted to the runtime role: app.learn_body_fact(uuid, uuid, text, text, uuid[], uuid) (the character
-- agent, under character_write) and app.remove_body_fact(uuid, uuid) (an administrator of the World, under
-- action_approval). No existing policy changes.
--
-- Group 3, Explore. Function replaced, an exact copy of its latest form with only the lines marked "-- changed"
-- different:
--   app.mark_for_itself(uuid, uuid, uuid)        1762100000075  (CREATE became CREATE OR REPLACE; a Learning_Use, while
--                                                               the Mate holds fewer than 3 Body_Facts about a none
--                                                               or low Risk capability, skips useInterval and is
--                                                               refused past 10 uses for itself of that action in an
--                                                               hour)
-- app.embodiment gains explore_invited_at, when the heartbeat last invited the Mate to explore, so a Mate is invited at
-- most once in 6 hours. New definer function, revoked from PUBLIC and granted to the runtime role:
-- app.claim_explore_invitation(uuid, uuid) (the character agent, under character_write), its only writer. No policy or
-- grant on a table changes.
--
-- Group 4, a Mate names its own views. app.device_view gains saved_by_mate_id (nullable, a foreign key to the Mate in the
-- same World). New definer function, revoked from PUBLIC and granted to the runtime role:
-- app.mate_save_device_view(uuid, uuid, text, uuid) (the character agent, under character_write). No function is
-- replaced: app.save_device_view, app.rename_device_view and app.remove_device_view stay the owner's, and
-- app.list_gateway_devices already gives the Gateway every live view of a device, whoever saved it. No policy or grant on
-- a table changes. The Down Migration removes the views Mates saved with the column.
--
-- Group 5, Body changes reach the Mate. The `pending_work` kind check (latest 1762100000074) gains `body_change`. New
-- trigger function app.queue_body_change() (definer, revoked from PUBLIC, granted to nobody: only its trigger runs it)
-- and trigger provider_capability_body_change on app.provider_capability, created last in this migration. Function
-- replaced, an exact copy of its latest form with only the lines marked "-- changed" different:
--   app.resolve_device_settings()                1762100000079  (a view the device does not have: a Mate is told it can
--                                                               name one from a picture it took, the owner that its
--                                                               Mate can)
-- No table, policy or grant on a table changes.

-- ── The registry check, with `risk` ─────────────────────────────────────────
-- A copy of 1762100000075's, with: `risk`, when present, is on a physical action and is none, low or high.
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

-- ── Risk for every model already in the registry ────────────────────────────
-- By what each action does (`action.do`), its verbs and the model's category, as the design's table says, so a model
-- that exists only in one database is covered too. Only a physical action without a `risk` is given one; nothing else
-- in an entry changes. The Down Migration takes `risk` out of every entry again: no entry had one before.
UPDATE catalog.device_model AS model
SET capability_definitions = (
  SELECT pg_catalog.jsonb_agg(
           CASE WHEN pg_catalog.jsonb_typeof(t.item) = 'object' AND t.item->>'kind' = 'physical_action' AND NOT (t.item ? 'risk')
                THEN t.item || pg_catalog.jsonb_build_object('risk',
                  CASE
                    -- A picture, or anything that gives back a picture or a reading and only sees: narrower than
                    -- "neither moves nor switches", so an action that unlocks or alerts and returns a reading stays high.
                    WHEN t.item->'action'->>'do' = 'take-picture'
                         OR (t.item->'action'->>'returns' IN ('picture', 'reading')
                             AND pg_catalog.jsonb_typeof(t.item->'verbs') = 'array'
                             AND pg_catalog.jsonb_array_length(t.item->'verbs') > 0
                             AND t.item->'verbs' <@ '["sees"]'::jsonb) THEN 'none'
                    -- A camera look and free look turn back; a sound so it can be found.
                    WHEN t.item->'action'->>'do' IN ('camera-look', 'camera-free-look', 'find') THEN 'low'
                    -- A light's switch, brightness, white temperature and colour: a light's action that only switches.
                    WHEN model.device_type = 'light'
                         AND pg_catalog.jsonb_typeof(t.item->'verbs') = 'array'
                         AND pg_catalog.jsonb_array_length(t.item->'verbs') > 0
                         AND t.item->'verbs' <@ '["switches"]'::jsonb THEN 'low'
                    -- Driving, docking, a plug's or a socket's switch, and everything else.
                    ELSE 'high'
                  END)
                ELSE t.item
           END ORDER BY t.position)
  FROM pg_catalog.jsonb_array_elements(model.capability_definitions) WITH ORDINALITY AS t(item, position))
WHERE EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(model.capability_definitions) AS item(value)
              WHERE pg_catalog.jsonb_typeof(item.value) = 'object' AND item.value->>'kind' = 'physical_action'
                AND NOT (item.value ? 'risk'));

-- ── An action's Risk on one Body ────────────────────────────────────────────
-- The Risk the registry gives a capability on one device: from the entries of the device's own model and its parts'
-- models. When more than one entry gives the capability, the riskiest holds; with none, or one that gives no Risk, it
-- is high. Called only from app.propose_device_action and app.mark_for_itself (definer functions), so it is granted to
-- nobody.
CREATE FUNCTION app.action_risk(target_provider_id uuid, capability_name text)
RETURNS text
LANGUAGE sql
STABLE
SET search_path = pg_catalog, app
AS $$
  SELECT CASE WHEN pg_catalog.count(*) = 0
                   OR pg_catalog.bool_or(coalesce(definition.value->>'risk', 'high') NOT IN ('none', 'low')) THEN 'high'
              WHEN pg_catalog.bool_or(definition.value->>'risk' = 'low') THEN 'low'
              ELSE 'none' END
  FROM app.installed_device AS placed
  JOIN catalog.device_model AS model
    ON model.id = placed.device_model_id
    OR model.id IN (SELECT part.device_model_id FROM app.installed_device_part AS part WHERE part.provider_id = placed.provider_id)
  CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(model.capability_definitions) AS definition(value)
  WHERE placed.provider_id = target_provider_id
    AND pg_catalog.jsonb_typeof(definition.value) = 'object'
    AND definition.value->>'name' = capability_name AND definition.value->>'kind' = 'physical_action'
$$;

REVOKE ALL ON FUNCTION app.action_risk(uuid, text) FROM PUBLIC;

-- ── An action only the owner tests ──────────────────────────────────────────
-- True when a registry entry of the capability's device (its model or a part's) says the action is not a Mate's to ask
-- for (`mate: false`): the system queues it, as a line said aloud, or only the owner uses it; or when the entry's action
-- speaks (`do: speak`), since a spoken line is never a test, whatever the entry says of `mate`. Only the owner's Try it
-- tests such an action (Requirement 1.5). Called only from app.finish_device_action and app.settle_action_outcome
-- (definer functions), so it is granted to nobody.
CREATE FUNCTION app.owner_tests_only(target_capability_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = pg_catalog, app
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM app.provider_capability AS c
    JOIN app.installed_device AS placed ON placed.provider_id = c.provider_id
    JOIN catalog.device_model AS model
      ON model.id = placed.device_model_id
      OR model.id IN (SELECT part.device_model_id FROM app.installed_device_part AS part WHERE part.provider_id = placed.provider_id)
    CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(model.capability_definitions) AS definition(value)
    WHERE c.id = target_capability_id
      AND pg_catalog.jsonb_typeof(definition.value) = 'object'
      AND definition.value->>'name' = c.name
      AND (definition.value->'action'->'mate' = 'false'::jsonb OR definition.value->'action'->>'do' = 'speak'))
$$;

REVOKE ALL ON FUNCTION app.owner_tests_only(uuid) FROM PUBLIC;

-- ── Every run is a test ─────────────────────────────────────────────────────
-- A copy of 1762100000019's: any requester's successful or failed outcome tests the action; the record says how.
CREATE OR REPLACE FUNCTION app.finish_device_action(target_action_id uuid, given_claim_id uuid, sent text,
                                         response jsonb, result text)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  device_id uuid := app.current_controller_provider();
  finished app.action_record%ROWTYPE;
BEGIN
  IF device_id IS NULL OR NOT app.operation_is('action_result') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'only a device''s board reports its actions';
  END IF;
  IF sent NOT IN ('sent', 'not_sent', 'uncertain') OR result NOT IN ('successful', 'failed', 'inconclusive')
     OR (response IS NOT NULL AND jsonb_typeof(response) <> 'object') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'that isn''t a result this action can have';
  END IF;
  UPDATE app.action_record AS a
  SET command_status = sent, device_response = response, outcome = result,
      finished_at = now(), updated_at = now(), version = version + 1
  WHERE a.id = target_action_id AND a.provider_id = device_id AND a.claim_id = given_claim_id
    AND a.command_status = 'claimed' AND a.finished_at IS NULL
  RETURNING * INTO finished;
  IF finished.id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'no such action is waiting for this board''s result';
  END IF;
  -- Trying it is how an action gets tested.
  IF result <> 'inconclusive' AND (finished.requested_by = 'owner' OR NOT app.owner_tests_only(finished.capability_id)) THEN  -- changed: any run is a test, whoever asked, unless only the owner tests it
    UPDATE app.provider_capability
    SET status = CASE WHEN result = 'successful' THEN 'available' ELSE 'unavailable' END,
        behavior_checked = CASE WHEN finished.requested_by = 'owner' THEN 'Tried from the device card' ELSE 'Used by its Mate' END,  -- changed
        observed_result = left(coalesce(response->>'summary', result), 500),
        updated_at = now()
    WHERE id = finished.capability_id;
  END IF;
END;
$$;

-- A copy of 1762100000071's: the same, by the settled outcome.
CREATE OR REPLACE FUNCTION app.settle_action_outcome(target_action_id uuid, given_outcome text, given_reason text,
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
  IF given_outcome <> 'inconclusive' AND settled.outcome IS DISTINCT FROM given_outcome  -- changed: any run is a test, whoever asked,
     AND (settled.requested_by = 'owner' OR NOT app.owner_tests_only(settled.capability_id)) THEN  -- changed: unless only the owner tests it
    UPDATE app.provider_capability
    SET status = CASE WHEN given_outcome = 'successful' THEN 'available' ELSE 'unavailable' END,
        behavior_checked = CASE WHEN settled.requested_by = 'owner' THEN 'Tried from the device card' ELSE 'Used by its Mate' END,  -- changed
        observed_result = pg_catalog.left(pg_catalog.btrim(given_reason), 500),
        updated_at = now()
    WHERE id = settled.capability_id;
  END IF;
  RETURN true;
END;
$$;

-- ── Risk decides what runs on its own ───────────────────────────────────────
-- A copy of 1762100000074's 14-argument form: live, a none or low Risk action runs without a person, tested or not.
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
  live := asker IS NULL AND NOT loop_covers AND (homeward OR ending OR (live AND (capability.status = 'available' OR app.action_risk(body.id, capability_name) IN ('none', 'low'))));  -- changed: a none or low Risk action runs on its own, tested or not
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

-- ── Body_Knowledge (group 2) ────────────────────────────────────────────────
-- What a Mate learned about one capability of its own Body, in its own words, citing Observations from that Body that
-- showed it. It is not a memory or a belief: nothing in a Mate's continuity changes it. Kept per Body (`provider_id`), so a
-- Mate given another Body is not given what it learned about the old one. A fact is never deleted or edited: it is
-- retired, once, when a newer fact replaces it, when the capability has more than 8 active facts, or when the owner
-- removes it. Written only by the definer functions below; members of the World read it.
CREATE TABLE app.body_fact (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  mate_id uuid NOT NULL,
  provider_id uuid NOT NULL,
  capability_name text NOT NULL CHECK (btrim(capability_name) <> ''),
  fact text NOT NULL CHECK (char_length(fact) BETWEEN 1 AND 300 AND fact = btrim(fact)),
  observation_ids uuid[] NOT NULL CHECK (cardinality(observation_ids) BETWEEN 1 AND 8),
  replaces uuid,
  retired_at timestamptz,
  retired_reason text CHECK (retired_reason IN ('replaced', 'limit', 'removed')),
  -- clock_timestamp, so two facts learned in one transaction still have an order.
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((retired_at IS NULL) = (retired_reason IS NULL)),
  UNIQUE (organization_id, environment_id, id),
  FOREIGN KEY (organization_id, environment_id, mate_id) REFERENCES app.mate (organization_id, environment_id, id),
  FOREIGN KEY (organization_id, environment_id, provider_id) REFERENCES app.provider (organization_id, environment_id, id),
  FOREIGN KEY (organization_id, environment_id, replaces) REFERENCES app.body_fact (organization_id, environment_id, id)
);
CREATE INDEX body_fact_active ON app.body_fact (mate_id, provider_id, capability_name, created_at DESC) WHERE retired_at IS NULL;
CREATE INDEX body_fact_world ON app.body_fact (organization_id, environment_id);

COMMENT ON TABLE app.body_fact IS
  'A Mate learns its own Body: one thing a Mate learned about one capability of its own Body, in its own words, citing Observations from that Body. Not a memory or a belief. Retired, never deleted. Written only by definer functions.';

ALTER TABLE app.body_fact ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.body_fact FORCE ROW LEVEL SECURITY;

CREATE POLICY body_fact_select ON app.body_fact
  FOR SELECT TO dead_reckoning_runtime
  USING (app.principal_has_environment_scope(organization_id, environment_id));

GRANT SELECT ON app.body_fact TO dead_reckoning_runtime;

-- The character agent records what a Mate learned about one capability of its own Body. The Mate must be embodied in a
-- live device that has the capability; every Observation it cites must be that device's own, from the last 24 hours (by
-- when it was received). `replaced`, when given, must be an active fact of the same Mate, Body and capability; it is
-- retired as replaced. Past 8 active facts for that capability, the oldest are retired as limit. A refusal raises with a
-- plain reason the Mate is told.
CREATE FUNCTION app.learn_body_fact(target_environment_id uuid, learning_mate_id uuid, capability text, words text,
                                    cited uuid[], replaced uuid)
RETURNS uuid
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  body app.embodiment%ROWTYPE;
  clean text := btrim(coalesce(words, ''));
  given uuid[];
  cite uuid;
  seen app.observation%ROWTYPE;
  learned uuid;
BEGIN
  SELECT e.* INTO body FROM app.embodiment AS e
  WHERE e.environment_id = target_environment_id AND e.mate_id = learning_mate_id
  FOR UPDATE;
  IF NOT FOUND OR NOT (app.current_principal_type() = 'background_agent'
                       AND app.principal_has_environment_scope(body.organization_id, body.environment_id)
                       AND app.operation_is('character_write')) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'only a Mate with a Body records what it learned about it';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app.provider AS p WHERE p.id = body.provider_id AND p.removed_at IS NULL) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'your Body is not connected';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app.provider_capability AS c
                 WHERE c.provider_id = body.provider_id AND c.name = capability AND c.removed_at IS NULL) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = format('your Body has no %s', coalesce(capability, 'such capability'));
  END IF;
  IF length(clean) NOT BETWEEN 1 AND 300 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = CASE WHEN length(clean) = 0 THEN 'what you learned is 1 to 300 characters'
      ELSE format('what you learned is %s characters; say it in at most 300', length(clean)) END;
  END IF;
  SELECT coalesce(array_agg(DISTINCT c), '{}') INTO given FROM unnest(coalesce(cited, '{}')) AS c WHERE c IS NOT NULL;
  IF cardinality(given) = 0 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'cite at least one Observation from your own Body that showed it';
  END IF;
  IF cardinality(given) > 8 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'cite at most 8 Observations';
  END IF;
  FOREACH cite IN ARRAY given LOOP
    SELECT o.* INTO seen FROM app.observation AS o
    WHERE o.organization_id = body.organization_id AND o.environment_id = body.environment_id AND o.id = cite;
    IF NOT FOUND OR seen.provider_id <> body.provider_id THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = format('%s is not an Observation from your own Body', cite);
    END IF;
    IF seen.received_at < now() - interval '24 hours' THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = format('%s is more than 24 hours old; cite what you sensed since', cite);
    END IF;
  END LOOP;
  -- The same words about the same capability, already held, are not kept twice (a retried job, or a Thought and its
  -- line): the fact it holds is the answer, and nothing changes.
  SELECT f.id INTO learned FROM app.body_fact AS f
  WHERE f.mate_id = body.mate_id AND f.provider_id = body.provider_id AND f.capability_name = capability
    AND f.retired_at IS NULL AND f.fact = clean
  LIMIT 1;
  IF FOUND THEN
    RETURN learned;
  END IF;
  IF replaced IS NOT NULL THEN
    UPDATE app.body_fact AS f SET retired_at = now(), retired_reason = 'replaced'
    WHERE f.id = replaced AND f.mate_id = body.mate_id AND f.provider_id = body.provider_id
      AND f.capability_name = capability AND f.retired_at IS NULL;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = '22023',
        MESSAGE = 'the fact it replaces is not one you still hold about that capability';
    END IF;
  END IF;
  INSERT INTO app.body_fact (organization_id, environment_id, mate_id, provider_id, capability_name, fact, observation_ids, replaces)
  VALUES (body.organization_id, body.environment_id, body.mate_id, body.provider_id, capability, clean, given, replaced)
  RETURNING id INTO learned;
  UPDATE app.body_fact AS f SET retired_at = now(), retired_reason = 'limit'
  WHERE f.id IN (SELECT kept.id FROM app.body_fact AS kept
                 WHERE kept.mate_id = body.mate_id AND kept.provider_id = body.provider_id
                   AND kept.capability_name = capability AND kept.retired_at IS NULL
                 ORDER BY kept.created_at DESC, kept.id DESC
                 OFFSET 8);
  RETURN learned;
END;
$$;

REVOKE ALL ON FUNCTION app.learn_body_fact(uuid, uuid, text, text, uuid[], uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.learn_body_fact(uuid, uuid, text, text, uuid[], uuid) TO dead_reckoning_runtime;

-- The owner removes one thing a Mate learned: an administrator of the World, under action_approval, the check
-- app.steerable_device makes. The fact is retired as removed.
CREATE FUNCTION app.remove_body_fact(target_environment_id uuid, target_fact_id uuid)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  held app.body_fact%ROWTYPE;
BEGIN
  SELECT f.* INTO held FROM app.body_fact AS f
  WHERE f.environment_id = target_environment_id AND f.id = target_fact_id
  FOR UPDATE;
  IF FOUND AND NOT (app.interactive_role_allows(held.organization_id, ARRAY['administrator'])
                    AND app.principal_has_environment_scope(held.organization_id, held.environment_id)
                    AND app.operation_is('action_approval')) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'only the owner removes what a Mate learned';
  END IF;
  IF NOT FOUND OR held.retired_at IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'that is not something a Mate still holds about its Body';
  END IF;
  UPDATE app.body_fact SET retired_at = now(), retired_reason = 'removed' WHERE id = held.id;
END;
$$;

REVOKE ALL ON FUNCTION app.remove_body_fact(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.remove_body_fact(uuid, uuid) TO dead_reckoning_runtime;

-- ── Group 3, Explore: a Learning_Use ────────────────────────────────────────
-- A copy of 1762100000075's app.mark_for_itself, with: while the Mate holds fewer than 3 active Body_Facts about the
-- capability on this Body, and the action's Risk is none or low, its use for itself is a Learning_Use, which the entry's
-- useInterval does not hold back; instead it is refused once the Mate has used that action for itself 10 times in the
-- last hour (Requirement 4.4). Its other checks, every use once it holds 3 facts, and every use of a high Risk action,
-- are as before.
CREATE OR REPLACE FUNCTION app.mark_for_itself(target_environment_id uuid, mate uuid, action uuid)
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
  learning boolean;                                                                                        -- changed
  explored integer;                                                                                        -- changed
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
  SELECT count(*) < 3 AND app.action_risk(proposed.provider_id, c.name) IN ('none', 'low')                -- changed
  INTO learning FROM app.provider_capability AS c                                                          -- changed
  LEFT JOIN app.body_fact AS f ON f.mate_id = mate AND f.provider_id = proposed.provider_id                -- changed
    AND f.capability_name = c.name AND f.retired_at IS NULL                                                -- changed
  WHERE c.id = proposed.capability_id GROUP BY c.name;                                                     -- changed
  IF learning THEN                                                                                         -- changed
    SELECT count(*) INTO explored FROM app.action_record AS a                                              -- changed
    WHERE a.provider_id = proposed.provider_id AND a.mate_id = mate AND a.capability_id = proposed.capability_id -- changed
      AND a.for_itself AND a.id <> proposed.id AND a.created_at > now() - interval '1 hour';               -- changed
    IF explored >= 10 THEN                                                                                 -- changed
      RAISE EXCEPTION USING ERRCODE = '22023',                                                             -- changed
        MESSAGE = 'you have explored it 10 times this hour; record what you learned';                      -- changed
    END IF;                                                                                                -- changed
  END IF;                                                                                                  -- changed
  SELECT max(a.created_at) INTO last_use FROM app.action_record AS a
  WHERE a.provider_id = proposed.provider_id AND a.mate_id = mate AND a.capability_id = proposed.capability_id
    AND a.for_itself AND a.id <> proposed.id AND a.created_at > now() - make_interval(secs => wait_seconds);
  IF last_use IS NOT NULL AND NOT learning THEN                                                            -- changed
    RAISE EXCEPTION USING ERRCODE = '22023',
      MESSAGE = format('you used it for yourself less than %s seconds ago; you can again in %s seconds', wait_seconds,
                       greatest(1, ceil(wait_seconds - extract(epoch FROM now() - last_use)))::integer);
  END IF;
  UPDATE app.action_record SET for_itself = true, updated_at = now(), version = version + 1 WHERE id = proposed.id;
END;
$$;

REVOKE ALL ON FUNCTION app.mark_for_itself(uuid, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.mark_for_itself(uuid, uuid, uuid) TO dead_reckoning_runtime;

-- ── Group 3, Explore: at most one invitation in 6 hours ─────────────────────
-- When the heartbeat last invited this Mate, in this Body, to explore. A new Body starts with none. Written only by
-- app.claim_explore_invitation; the runtime role keeps the select it has on the table and gets no update.
ALTER TABLE app.embodiment ADD COLUMN explore_invited_at timestamptz;

-- The character agent claims one Explore invitation for a Mate: true, and the time is stamped, when the Mate has not been
-- invited in the last 6 hours; false otherwise. The claim and the invitation's delivery are one transaction, so a retried
-- heartbeat, or two at once, invites once.
CREATE FUNCTION app.claim_explore_invitation(target_environment_id uuid, target_mate_id uuid)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  body app.embodiment%ROWTYPE;
BEGIN
  SELECT e.* INTO body FROM app.embodiment AS e
  WHERE e.environment_id = target_environment_id AND e.mate_id = target_mate_id
  FOR UPDATE;
  IF NOT FOUND OR NOT (app.current_principal_type() = 'background_agent'
                       AND app.principal_has_environment_scope(body.organization_id, body.environment_id)
                       AND app.operation_is('character_write')) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'only the character agent invites a Mate with a Body to explore';
  END IF;
  IF body.explore_invited_at IS NOT NULL AND body.explore_invited_at > now() - interval '6 hours' THEN
    RETURN false;
  END IF;
  UPDATE app.embodiment SET explore_invited_at = now() WHERE id = body.id;
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION app.claim_explore_invitation(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.claim_explore_invitation(uuid, uuid) TO dead_reckoning_runtime;

-- ── Group 4, a Mate names its own views ─────────────────────────────────────
-- A Saved_View records the Mate that saved it, when a Mate did. The owner renames and removes it as any other view;
-- app.rename_device_view and app.remove_device_view do not change. A plain foreign key, as app.body_fact's: a Mate is
-- not deleted while what it made is kept.
ALTER TABLE app.device_view ADD COLUMN saved_by_mate_id uuid;
ALTER TABLE app.device_view ADD CONSTRAINT device_view_saved_by_mate
  FOREIGN KEY (organization_id, environment_id, saved_by_mate_id) REFERENCES app.mate (organization_id, environment_id, id);

-- The character agent saves a view for a Mate from a still of the Mate's own Body that says where it pointed. The Body
-- must be live and have an action whose registry entry takes a view (a setting of type view), whether or not the owner
-- has it on. Then the checks and the insert of app.save_device_view (1762100000072): the still is the device's own and
-- carries a position, at most 20 views, no two names alike regardless of case. `saved_by` is a person's principal, so it
-- is null here, as for a view read from a camera preset. The same name from the same still, already saved by this Mate,
-- is the answer and nothing changes (a retried job). A still whose pan or tilt is outside a range the owner saved for a
-- setting of that name (an ownerRange setting) is refused, so a view never takes a look past the Owner_Range. A refusal
-- raises with a plain reason the Mate is told.
CREATE FUNCTION app.mate_save_device_view(target_environment_id uuid, saving_mate_id uuid, view_name text, from_observation_id uuid)
RETURNS uuid
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  body app.embodiment%ROWTYPE;
  device app.provider%ROWTYPE;
  still app.observation%ROWTYPE;
  saved uuid;
  clean text := btrim(coalesce(view_name, ''));
BEGIN
  SELECT e.* INTO body FROM app.embodiment AS e
  WHERE e.environment_id = target_environment_id AND e.mate_id = saving_mate_id;
  IF NOT FOUND OR NOT (app.current_principal_type() = 'background_agent'
                       AND app.principal_has_environment_scope(body.organization_id, body.environment_id)
                       AND app.operation_is('character_write')) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'only a Mate with a Body names its views';
  END IF;
  SELECT p.* INTO device FROM app.provider AS p
  WHERE p.id = body.provider_id AND p.removed_at IS NULL
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'your Body is not connected';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app.provider_capability AS c
                 CROSS JOIN LATERAL jsonb_each(CASE WHEN jsonb_typeof(app.device_definition(device.id, c.name)->'action'->'settings') = 'object'
                                                    THEN app.device_definition(device.id, c.name)->'action'->'settings' ELSE '{}'::jsonb END) AS s(key, value)
                 WHERE c.provider_id = device.id AND c.removed_at IS NULL AND s.value->>'type' = 'view') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'your Body has no action that looks at a view, so it has no views to name';
  END IF;
  IF length(clean) NOT BETWEEN 1 AND 40 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'a view''s name is 1 to 40 characters';
  END IF;
  SELECT * INTO still FROM app.observation AS o
  WHERE o.organization_id = device.organization_id AND o.environment_id = device.environment_id
    AND o.provider_id = device.id AND o.id = from_observation_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'that picture is not one your own Body took';
  END IF;
  IF jsonb_typeof(still.fact->'position'->'pan') IS DISTINCT FROM 'number' OR jsonb_typeof(still.fact->'position'->'tilt') IS DISTINCT FROM 'number'
     OR (still.fact->'position'->>'pan')::numeric NOT BETWEEN -1 AND 1 OR (still.fact->'position'->>'tilt')::numeric NOT BETWEEN -1 AND 1 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'that picture does not say where you pointed, so it cannot be a view';
  END IF;
  -- A view is looked at without its numbers being checked again, so one outside a saved Owner_Range would let a look go
  -- where the owner does not allow: its pan and tilt must be inside every range the owner saved for a setting of that
  -- name on this device. With none saved, the entry's whole range holds (Steer gateway cameras, Requirement 4.5).
  IF EXISTS (SELECT 1 FROM app.action_setting_range AS r
             WHERE r.provider_id = device.id AND r.setting IN ('pan', 'tilt')
               AND app.device_definition(device.id, r.capability_name)->'action'->'settings'->r.setting->'ownerRange' = 'true'::jsonb
               AND (still.fact->'position'->>r.setting)::numeric NOT BETWEEN r.smallest AND r.largest) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'that picture is outside where the owner allows it to look';
  END IF;
  SELECT v.id INTO saved FROM app.device_view AS v
  WHERE v.provider_id = device.id AND v.removed_at IS NULL AND lower(v.name) = lower(clean)
    AND v.saved_by_mate_id = body.mate_id AND v.still_observation_id = still.id;
  IF FOUND THEN
    RETURN saved;
  END IF;
  IF (SELECT count(*) FROM app.device_view WHERE provider_id = device.id AND removed_at IS NULL) >= 20 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'a device has at most 20 views; the owner removes one first';
  END IF;
  IF EXISTS (SELECT 1 FROM app.device_view WHERE provider_id = device.id AND removed_at IS NULL AND lower(name) = lower(clean)) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = format('this device already has a view called %s', clean);
  END IF;
  INSERT INTO app.device_view (organization_id, environment_id, provider_id, name, pan, tilt, source,
                               still_observation_id, still_media_id, saved_by, saved_by_mate_id)
  VALUES (device.organization_id, device.environment_id, device.id, clean,
          (still.fact->'position'->>'pan')::numeric, (still.fact->'position'->>'tilt')::numeric, 'still', still.id,
          CASE WHEN jsonb_typeof(still.media_ids->0) = 'string' AND (still.media_ids->>0) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
               THEN (still.media_ids->>0)::uuid END,
          NULL, body.mate_id)
  RETURNING id INTO saved;
  RETURN saved;
END;
$$;

REVOKE ALL ON FUNCTION app.mate_save_device_view(uuid, uuid, text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.mate_save_device_view(uuid, uuid, text, uuid) TO dead_reckoning_runtime;

-- ── Group 5: a view a Mate asks for that the device does not have ──────────
-- A copy of 1762100000079's app.resolve_device_settings(), with only the lines marked "-- changed" different: the refusal
-- tells a Mate it can name a view itself from a picture it took, and the owner that its Mate can.
CREATE OR REPLACE FUNCTION app.resolve_device_settings()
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
        -- changed: a Mate is told it can name a view itself from a picture it took, and the owner that its Mate can
        -- changed: (A Mate learns its own Body, Requirement 5 and replaced requirement 3.6).
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = CASE WHEN names IS NULL
          THEN 'no views are saved on this device yet; the owner saves them on its page' -- changed
            || CASE WHEN NEW.requested_by = 'mate' THEN ', and you can name one from a picture you took that says where you pointed' -- changed
                    ELSE ', and its Mate can name one from a picture it took' END -- changed
          ELSE format('there is no view called %s on this device; its views are: %s', left(given, 40), names) -- changed
            || CASE WHEN NEW.requested_by = 'mate' THEN '; you can also name one from a picture you took that says where you pointed' ELSE '' END END; -- changed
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
      -- changed: the owner's own Try it takes the registry default inside the entry's own range (Requirement 12.6).
      -- changed: with no Owner_Range saved, a Mate's free look also takes the default inside the entry's range (4.5).
      amount := CASE WHEN NEW.requested_by = 'owner' OR NOT FOUND
                     THEN app.owner_range_default(setting.spec, (setting.spec->>'min')::numeric, (setting.spec->>'max')::numeric)
                     ELSE app.owner_range_default(setting.spec, bounds.smallest, bounds.largest) END;
      IF amount IS NOT NULL THEN
        NEW.command := NEW.command || jsonb_build_object(setting.key, amount);
        IF NEW.stopping_condition->>'action' = entry->>'do' THEN
          NEW.stopping_condition := NEW.stopping_condition || jsonb_build_object(setting.key, amount);
        END IF;
      END IF;
    END IF;
  END LOOP;
  -- changed: the Owner_Range limits Mates; the owner's own Try it is held only to the entry's own range (Requirement 12.6).
  refusal := CASE WHEN NEW.requested_by = 'owner' THEN NULL
                  ELSE app.owner_range_refusal(NEW.provider_id, NEW.capability_id, NEW.command) END;
  IF refusal IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = refusal;
  END IF;
  RETURN NEW;
END;
$$;

-- ── Group 5: Body changes reach the Mate ────────────────────────────────────
-- `body_change` work tells each Mate of a Body, privately, what changed in it.
ALTER TABLE app.pending_work DROP CONSTRAINT pending_work_kind_check;
ALTER TABLE app.pending_work ADD CONSTRAINT pending_work_kind_check
  CHECK (kind IN ('observation', 'mate_turn', 'director_turn', 'heartbeat', 'investigation_step', 'diary', 'wrap_up', 'consolidate', 'perceive', 'action_outcome',
                  'social_post', 'social_post_check', 'social_refresh', 'speak', 'body_change'));

-- A Body_Change (Requirement 6.1): a capability of a Mate's Body that starts or stops working, becomes untried, is turned
-- on or off, or is added or removed. Each real change (IS DISTINCT FROM) is one entry in `changes`:
-- {capability, change, reason?}, change one of works, stopped (with the outcome's reason), untried, on, off, added,
-- removed. A row added back, or taken off, says only that, whatever else the same statement set; otherwise on or off
-- comes before how it works. A capability that is removed, hidden by the owner, or not a sense or action is no change to
-- tell, and nor is anything on a device no Mate is (a device being set up before it gets its Mate tells no one).
-- Every change to one device in one transaction goes into one job (its dedupe key names the transaction, which no
-- worker can have claimed before it commits), so a check or a setup that changes many capabilities at once is one
-- Perception, not one each. Whoever made the change, it is told: a Mate's own run too (Requirement 6.3).
CREATE FUNCTION app.queue_body_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  changes jsonb := '[]'::jsonb;
  was_live boolean := false;
BEGIN
  IF NEW.kind NOT IN ('read', 'query', 'physical_action') OR NEW.hidden_by_owner THEN
    RETURN NULL;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    was_live := OLD.removed_at IS NULL;
  END IF;
  IF NEW.removed_at IS NULL AND NOT was_live THEN
    changes := jsonb_build_array(jsonb_build_object('capability', NEW.name, 'change', 'added'));
  ELSIF NEW.removed_at IS NOT NULL AND was_live THEN
    changes := jsonb_build_array(jsonb_build_object('capability', NEW.name, 'change', 'removed'));
  ELSIF NEW.removed_at IS NULL THEN
    IF OLD.owner_enabled IS DISTINCT FROM NEW.owner_enabled THEN
      changes := changes || jsonb_build_array(jsonb_build_object('capability', NEW.name,
                                                                 'change', CASE WHEN NEW.owner_enabled THEN 'on' ELSE 'off' END));
    END IF;
    IF OLD.status IS DISTINCT FROM NEW.status THEN
      changes := changes || jsonb_build_array(jsonb_build_object('capability', NEW.name,
                                                                 'change', CASE NEW.status WHEN 'available' THEN 'works'
                                                                                           WHEN 'unavailable' THEN 'stopped'
                                                                                           ELSE 'untried' END)
        || CASE WHEN NEW.status = 'unavailable' AND nullif(btrim(coalesce(NEW.observed_result, '')), '') IS NOT NULL
                THEN jsonb_build_object('reason', left(btrim(NEW.observed_result), 300)) ELSE '{}'::jsonb END);
    END IF;
  END IF;
  IF jsonb_array_length(changes) = 0 OR NOT EXISTS (
       SELECT 1 FROM app.embodiment AS e
       WHERE e.organization_id = NEW.organization_id AND e.environment_id = NEW.environment_id AND e.provider_id = NEW.provider_id) THEN
    RETURN NULL;
  END IF;
  INSERT INTO app.pending_work (organization_id, environment_id, kind, payload, dedupe_key)
  VALUES (NEW.organization_id, NEW.environment_id, 'body_change',
          jsonb_build_object('providerId', NEW.provider_id, 'changes', changes),
          'body_change:' || NEW.provider_id::text || ':' || pg_current_xact_id()::text)
  ON CONFLICT (organization_id, environment_id, dedupe_key)
    WHERE dedupe_key IS NOT NULL AND status IN ('pending', 'running')
    DO UPDATE SET payload = jsonb_set(app.pending_work.payload, '{changes}',
                                      (app.pending_work.payload->'changes') || (EXCLUDED.payload->'changes')),
                  updated_at = now();
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION app.queue_body_change() FROM PUBLIC;

-- Created last, so nothing this migration changed above is told as a Body_Change. It names no columns, so an older
-- migration's Down can still drop one it added; the function itself tells a real change from any other update.
CREATE TRIGGER provider_capability_body_change
AFTER INSERT OR UPDATE ON app.provider_capability
FOR EACH ROW EXECUTE FUNCTION app.queue_body_change();

-- Down Migration

-- Group 5: Body changes stop being queued, and their work goes before the kind does.
DROP TRIGGER provider_capability_body_change ON app.provider_capability;
DROP FUNCTION app.queue_body_change();
DELETE FROM app.pending_work WHERE kind = 'body_change';
ALTER TABLE app.pending_work DROP CONSTRAINT pending_work_kind_check;
ALTER TABLE app.pending_work ADD CONSTRAINT pending_work_kind_check
  CHECK (kind IN ('observation', 'mate_turn', 'director_turn', 'heartbeat', 'investigation_step', 'diary', 'wrap_up', 'consolidate', 'perceive', 'action_outcome',
                  'social_post', 'social_post_check', 'social_refresh', 'speak'));

-- Group 5: 1762100000079's app.resolve_device_settings(), exactly.
CREATE OR REPLACE FUNCTION app.resolve_device_settings()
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
      -- changed: the owner's own Try it takes the registry default inside the entry's own range (Requirement 12.6).
      -- changed: with no Owner_Range saved, a Mate's free look also takes the default inside the entry's range (4.5).
      amount := CASE WHEN NEW.requested_by = 'owner' OR NOT FOUND
                     THEN app.owner_range_default(setting.spec, (setting.spec->>'min')::numeric, (setting.spec->>'max')::numeric)
                     ELSE app.owner_range_default(setting.spec, bounds.smallest, bounds.largest) END;
      IF amount IS NOT NULL THEN
        NEW.command := NEW.command || jsonb_build_object(setting.key, amount);
        IF NEW.stopping_condition->>'action' = entry->>'do' THEN
          NEW.stopping_condition := NEW.stopping_condition || jsonb_build_object(setting.key, amount);
        END IF;
      END IF;
    END IF;
  END LOOP;
  -- changed: the Owner_Range limits Mates; the owner's own Try it is held only to the entry's own range (Requirement 12.6).
  refusal := CASE WHEN NEW.requested_by = 'owner' THEN NULL
                  ELSE app.owner_range_refusal(NEW.provider_id, NEW.capability_id, NEW.command) END;
  IF refusal IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = refusal;
  END IF;
  RETURN NEW;
END;
$$;

-- Group 4: a Mate's views go with the column; the owner's and the camera's stay.
DROP FUNCTION app.mate_save_device_view(uuid, uuid, text, uuid);
DELETE FROM app.device_view WHERE saved_by_mate_id IS NOT NULL;
ALTER TABLE app.device_view DROP COLUMN saved_by_mate_id;

-- Group 3: the Explore invitations' time goes with its function.
DROP FUNCTION app.claim_explore_invitation(uuid, uuid);
ALTER TABLE app.embodiment DROP COLUMN explore_invited_at;

-- Group 3: 1762100000075's app.mark_for_itself, exactly (CREATE became CREATE OR REPLACE).
CREATE OR REPLACE FUNCTION app.mark_for_itself(target_environment_id uuid, mate uuid, action uuid)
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

-- Group 2: Body_Knowledge, removed first.
DROP FUNCTION app.remove_body_fact(uuid, uuid);
DROP FUNCTION app.learn_body_fact(uuid, uuid, text, text, uuid[], uuid);
DROP TABLE app.body_fact;

-- 1762100000074's 14-argument form, exactly.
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

DROP FUNCTION app.action_risk(uuid, text);

-- 1762100000071's, exactly (as CREATE OR REPLACE).
CREATE OR REPLACE FUNCTION app.settle_action_outcome(target_action_id uuid, given_outcome text, given_reason text,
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

-- 1762100000019's, exactly (as CREATE OR REPLACE).
CREATE OR REPLACE FUNCTION app.finish_device_action(target_action_id uuid, given_claim_id uuid, sent text,
                                         response jsonb, result text)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  device_id uuid := app.current_controller_provider();
  finished app.action_record%ROWTYPE;
BEGIN
  IF device_id IS NULL OR NOT app.operation_is('action_result') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'only a device''s board reports its actions';
  END IF;
  IF sent NOT IN ('sent', 'not_sent', 'uncertain') OR result NOT IN ('successful', 'failed', 'inconclusive')
     OR (response IS NOT NULL AND jsonb_typeof(response) <> 'object') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'that isn''t a result this action can have';
  END IF;
  UPDATE app.action_record AS a
  SET command_status = sent, device_response = response, outcome = result,
      finished_at = now(), updated_at = now(), version = version + 1
  WHERE a.id = target_action_id AND a.provider_id = device_id AND a.claim_id = given_claim_id
    AND a.command_status = 'claimed' AND a.finished_at IS NULL
  RETURNING * INTO finished;
  IF finished.id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'no such action is waiting for this board''s result';
  END IF;
  -- Trying it is how an action gets tested.
  IF finished.requested_by = 'owner' AND result <> 'inconclusive' THEN
    UPDATE app.provider_capability
    SET status = CASE WHEN result = 'successful' THEN 'available' ELSE 'unavailable' END,
        behavior_checked = 'Tried from the device card',
        observed_result = left(coalesce(response->>'summary', result), 500),
        updated_at = now()
    WHERE id = finished.capability_id;
  END IF;
END;
$$;

DROP FUNCTION app.owner_tests_only(uuid);

-- No entry had a `risk` before this migration.
UPDATE catalog.device_model AS model
SET capability_definitions = (
  SELECT pg_catalog.jsonb_agg(CASE WHEN pg_catalog.jsonb_typeof(t.item) = 'object' THEN t.item - 'risk' ELSE t.item END ORDER BY t.position)
  FROM pg_catalog.jsonb_array_elements(model.capability_definitions) WITH ORDINALITY AS t(item, position))
WHERE EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(model.capability_definitions) AS item(value)
              WHERE pg_catalog.jsonb_typeof(item.value) = 'object' AND item.value ? 'risk');

-- 1762100000075's, exactly.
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
