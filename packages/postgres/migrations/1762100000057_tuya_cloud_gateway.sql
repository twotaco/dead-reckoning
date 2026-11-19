-- Up Migration

-- Tuya devices through the Gateway, group 1: the database.
--
-- Adds the `tuya-cloud` protocol, extends the registry check for pattern
-- features and Controls, gives the three first Tuya models their entries, adds
-- the owner's per-capability switch (`owner_enabled`), and lets a home Gateway
-- claim and report actions for the one device its request names.
--
-- Functions replaced here, and the migration each came from (read first):
--   app.bounded_command(text, jsonb)            1762100000022  (IMMUTABLE -> STABLE, plus a registry lookup)
--   app.try_device_action(uuid, uuid, text, jsonb)
--                                               1762100000022  (owner_enabled refusal, board-or-Gateway check)
--   app.propose_device_action(... 14 arguments) 1762100000042  (owner_enabled refusal; the 7 and 11 argument
--                                                               forms wrap it and are not changed)
--   app.validate_runtime_context()              1762100000032  (action_claim and action_result for a home
--                                                               Gateway only when app.device_id is set)
--   app.list_gateway_devices(bytea)             1762100000033  (adds the model's capability definitions)
--   catalog.check_gateway_ways()                1762100000031  (pattern features, Controls, one command per name)
-- Read and not changed: app.claim_device_action() (1762100000035), app.finish_device_action() (1762100000019).
-- They run as definer and take their device from app.current_controller_provider(), which already names a
-- Gateway's one assigned device.
--
-- No row-level security policy is created, changed or dropped. The restrictive
-- policy action_record_update_home_gateway (1762100000032) stays: it refuses a
-- Gateway any direct update of an action record, and claim and finish are definer
-- functions that do not run under it.

-- ── The owner's switch for each physical capability ─────────────────────────
-- On by default. A capability whose definition says "sensitive" is created Off
-- (by the code that creates capability rows, and below for existing devices).
-- It decides only whether the capability can be used: approval is not touched.
ALTER TABLE app.provider_capability ADD COLUMN owner_enabled boolean NOT NULL DEFAULT true;

COMMENT ON COLUMN app.provider_capability.owner_enabled IS
  'The owner''s On or Off for a physical capability. Off refuses a proposal and Try it. It does not change who approves a use.';

-- ── The registry's view of a Tuya feature map ───────────────────────────────
-- The Door_Lock_Operation a model's ways map to a capability, from a feature
-- named "operation:<name>". Null when none does.
CREATE FUNCTION catalog.mapped_operation(model_connections jsonb, capability_name text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog
AS $$
  SELECT substr(f.key, length('operation:') + 1)
  FROM jsonb_array_elements(CASE WHEN jsonb_typeof(model_connections) = 'array' THEN model_connections ELSE '[]'::jsonb END) AS w(value)
  CROSS JOIN LATERAL jsonb_each_text(
    CASE WHEN jsonb_typeof(w.value) = 'object' AND jsonb_typeof(w.value->'features') = 'object'
         THEN w.value->'features' ELSE '{}'::jsonb END) AS f(key, value)
  WHERE f.key LIKE 'operation:%' AND f.value = capability_name
  ORDER BY f.key
  LIMIT 1
$$;

REVOKE ALL ON FUNCTION catalog.mapped_operation(jsonb, text) FROM PUBLIC;

-- ── The tuya-cloud protocol ─────────────────────────────────────────────────
-- A feature name ending in ":*" is a pattern: a way may map "status:va_temperature"
-- or "command:unlock". "operation:door-lock-remote-unlock" is an exact feature.
-- The camera protocol has no patterns and is untouched.
COMMENT ON TABLE catalog.connection_protocol IS
  'Ways a Gateway can reach a kind of device. features: {name: {kind: reading|event|action, picture?, summary}}; a name ending in ":*" is a pattern a way may fill with any code after its prefix. connection_fields: {name: {label, required?, secret?, default?}}. settings: {name: {label, unit, min, max, default}}. Added only by a migration that ships the driver.';

INSERT INTO catalog.connection_protocol (slug, version, name, summary, features, connection_fields, settings) VALUES (
  'tuya-cloud', 1,
  'Tuya cloud (Smart Life devices)',
  'A device in the Tuya (Smart Life) app, reached through Tuya''s cloud from the home computer with the owner''s own Tuya cloud project.',
  $$ {
    "status:*": {"kind": "reading", "summary": "A Tuya status code: one value the device reports."},
    "command:*": {"kind": "action", "summary": "A Tuya command code with one fixed value."},
    "operation:door-lock-remote-unlock": {"kind": "action", "summary": "Remote unlock without a password, through Tuya's door-lock API. Works only while the lock is awake."}
  } $$::jsonb,
  $$ {
    "dataCenter": {"label": "Tuya data center", "required": true, "default": "us", "choices": ["us", "eu", "cn", "in", "sg"]},
    "accessId": {"label": "Access ID", "required": true},
    "accessSecret": {"label": "Access secret", "required": true, "secret": true},
    "deviceId": {"label": "Tuya device id", "required": true}
  } $$::jsonb,
  $$ {
    "readMinutes": {"label": "Minutes between reads", "unit": "minutes", "min": 1, "max": 120, "default": 10},
    "routineMinutes": {"label": "Minutes between routine readings", "unit": "minutes", "min": 15, "max": 1440, "default": 120},
    "eventLookbackMinutes": {"label": "Furthest back to read events after a gap", "unit": "minutes", "min": 10, "max": 1440, "default": 120},
    "oldAfterMinutes": {"label": "Minutes after which a reading is old", "unit": "minutes", "min": 5, "max": 2880, "default": 180}
  } $$::jsonb
);

-- ── The registry check ──────────────────────────────────────────────────────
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


-- ── The three first Tuya models ─────────────────────────────────────────────
-- Their way to connect becomes a tuya-cloud way reached by a gateway. None has a
-- "match", so the recognition rules a board receives do not change.
UPDATE catalog.device_model SET
  connection_detail = 'Tuya cloud API, reached by a gateway at home.',
  connections = $$[{
    "via": "cloud", "reachedBy": ["gateway"], "protocol": "tuya-cloud",
    "summary": "Through the Tuya cloud, reached by a gateway at home.",
    "features": {"status:va_temperature": "tuya.reading.temperature", "status:va_humidity": "tuya.reading.humidity"}
  }]$$::jsonb
WHERE slug = 'tuya-temperature-humidity';

-- The B509 gives events and a battery word, no locked or unlocked state, and no remote lock.
-- Its remote unlock is a sensitive Control: Off until the owner turns it on.
UPDATE catalog.device_model SET
  connection_detail = 'Tuya cloud API, reached by a gateway at home.',
  public_notes = 'Reports unlocks by method, alarms, the doorbell and its battery. It reports no locked or unlocked state. Remote unlock is off until the owner turns it on, and works only while someone is at the lock with its keypad awake.',
  capability_definitions = $$[
    {"name":"tuya.event.unlock-fingerprint","kind":"read","reports":"event","summary":"The door was unlocked by fingerprint; the value is the member's number.","trigger":{"kind":"event","summary":"Unlocked by fingerprint."}},
    {"name":"tuya.event.unlock-password","kind":"read","reports":"event","summary":"The door was unlocked by password; the value is the member's number.","trigger":{"kind":"event","summary":"Unlocked by password."}},
    {"name":"tuya.event.unlock-temporary","kind":"read","reports":"event","summary":"The door was unlocked by a temporary code; the value is the code's number.","trigger":{"kind":"event","summary":"Unlocked by a temporary code."}},
    {"name":"tuya.event.unlock-card","kind":"read","reports":"event","summary":"The door was unlocked by card; the value is the card's number.","trigger":{"kind":"event","summary":"Unlocked by card."}},
    {"name":"tuya.event.unlock-app","kind":"read","reports":"event","summary":"The door was unlocked from the app; the value is the member's number.","trigger":{"kind":"event","summary":"Unlocked from the app."}},
    {"name":"tuya.event.lock-alarm","kind":"read","reports":"event","summary":"The lock raised an alarm.","trigger":{"kind":"event","summary":"The lock raised an alarm."}},
    {"name":"tuya.event.doorbell","kind":"read","reports":"event","summary":"Someone pressed the doorbell.","trigger":{"kind":"event","summary":"The doorbell was pressed."}},
    {"name":"tuya.event.hijack","kind":"read","reports":"event","summary":"The lock reported an unlock under duress.","trigger":{"kind":"event","summary":"An unlock under duress was reported."}},
    {"name":"tuya.event.unlock-request","kind":"read","reports":"event","summary":"Someone at the door asked for a remote unlock; the value is the seconds left to answer.","trigger":{"kind":"event","summary":"A remote unlock was asked for at the door."}},
    {"name":"tuya.reading.battery-state","kind":"read","summary":"The battery level: high, medium, low or poweroff."},
    {"name":"tuya.action.remote-unlock","kind":"physical_action","sensitive":true,"summary":"Unlock the door remotely without a password. Works only while someone is at the lock with its keypad awake."}
  ]$$::jsonb,
  connections = $$[{
    "via": "cloud", "reachedBy": ["gateway"], "protocol": "tuya-cloud",
    "summary": "Through the Tuya cloud, reached by a gateway at home.",
    "features": {
      "status:unlock_fingerprint": "tuya.event.unlock-fingerprint",
      "status:unlock_password": "tuya.event.unlock-password",
      "status:unlock_temporary": "tuya.event.unlock-temporary",
      "status:unlock_card": "tuya.event.unlock-card",
      "status:unlock_app": "tuya.event.unlock-app",
      "status:alarm_lock": "tuya.event.lock-alarm",
      "status:doorbell": "tuya.event.doorbell",
      "status:hijack": "tuya.event.hijack",
      "status:unlock_request": "tuya.event.unlock-request",
      "status:battery_state": "tuya.reading.battery-state",
      "operation:door-lock-remote-unlock": "tuya.action.remote-unlock"
    }
  }]$$::jsonb
WHERE slug = 'tuya-door-lock';

-- The smoke or fire alarm. Its codes are the likely standard ones, not facts: the live check
-- records what a real unit lists and the entry is corrected from it. It reports what the alarm
-- said and claims no protection. No siren Control: that code is not known.
INSERT INTO catalog.device_model (
  slug, manufacturer, model, name, adapter_kind, category, connection_type, connection_detail,
  capability_definitions, connections, public_notes
) VALUES (
  'tuya-smoke-alarm', 'Tuya', 'Smoke or fire alarm', 'Tuya smoke or fire alarm', 'tuya_cloud',
  'Smoke or fire alarm', 'vendor_cloud', 'Tuya cloud API, reached by a gateway at home.',
  $$[
    {"name":"tuya.reading.alarm-state","kind":"read","summary":"What the alarm reported: alarm or normal.","trigger":{"kind":"event","summary":"The alarm state changed."}},
    {"name":"tuya.reading.battery","kind":"read","summary":"What the alarm reported for its battery: low, middle or high."},
    {"name":"tuya.action.alarm-test","kind":"physical_action","summary":"Ask the alarm to run its self test.","command":{"code":"self_checking","value":true}},
    {"name":"tuya.action.alarm-mute","kind":"physical_action","summary":"Ask the alarm to stop sounding.","command":{"code":"muffling","value":true}}
  ]$$::jsonb,
  $$[{
    "via": "cloud", "reachedBy": ["gateway"], "protocol": "tuya-cloud",
    "summary": "Through the Tuya cloud, reached by a gateway at home.",
    "features": {
      "status:smoke_sensor_status": "tuya.reading.alarm-state",
      "status:battery_state": "tuya.reading.battery",
      "command:self_checking": "tuya.action.alarm-test",
      "command:muffling": "tuya.action.alarm-mute"
    }
  }]$$::jsonb,
  'Reports what the alarm said. It is not protection. Its codes are the likely standard ones and are confirmed on a real unit.'
);

-- backfill: begin
-- Devices already carrying the lock: the lock-state capability goes (this model cannot say whether
-- the door is locked), and the new capabilities start unverified, the remote unlock Off.
UPDATE app.provider_capability AS c SET removed_at = now(), updated_at = now()
FROM app.installed_device AS d
JOIN catalog.device_model AS lock ON lock.slug = 'tuya-door-lock'
WHERE c.organization_id = d.organization_id AND c.environment_id = d.environment_id AND c.provider_id = d.provider_id
  AND c.name = 'tuya.reading.lock-state' AND c.removed_at IS NULL
  AND (d.device_model_id = lock.id OR EXISTS (SELECT 1 FROM app.installed_device_part AS part
                                              WHERE part.provider_id = d.provider_id AND part.device_model_id = lock.id));

INSERT INTO app.provider_capability (organization_id, environment_id, provider_id, name, kind, status, owner_enabled)
SELECT d.organization_id, d.environment_id, d.provider_id, definition.value->>'name', definition.value->>'kind', 'unverified',
       NOT coalesce((definition.value->>'sensitive')::boolean, false)
FROM app.installed_device AS d
JOIN app.provider AS p ON p.organization_id = d.organization_id AND p.environment_id = d.environment_id
                      AND p.id = d.provider_id AND p.removed_at IS NULL
JOIN catalog.device_model AS lock ON lock.slug = 'tuya-door-lock'
CROSS JOIN LATERAL jsonb_array_elements(lock.capability_definitions) AS definition(value)
WHERE d.device_model_id = lock.id
   OR EXISTS (SELECT 1 FROM app.installed_device_part AS part
              WHERE part.provider_id = d.provider_id AND part.device_model_id = lock.id)
ON CONFLICT (organization_id, environment_id, provider_id, name) DO NOTHING;
-- backfill: end

-- ── Actions: Control_Switch, and the Gateway's claim and result ─────────────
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

-- The owner turns one physical capability On or Off. Turning it Off expires the device's
-- waiting, unclaimed actions for it. Same rule for who may as Try it.
CREATE FUNCTION app.set_capability_switch(target_environment_id uuid, target_provider_id uuid,
                                          capability_name text, enabled boolean)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  device app.provider%ROWTYPE;
  switched_id uuid;
BEGIN
  SELECT * INTO device FROM app.provider
  WHERE environment_id = target_environment_id AND id = target_provider_id AND removed_at IS NULL;
  IF NOT FOUND OR NOT (app.interactive_role_allows(device.organization_id, ARRAY['administrator'])
                       AND app.principal_has_environment_scope(device.organization_id, device.environment_id)
                       AND app.operation_is('action_approval')) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'only the owner switches a device''s actions';
  END IF;
  IF enabled IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'a capability is switched on or off';
  END IF;
  UPDATE app.provider_capability AS c SET owner_enabled = enabled, updated_at = now(), version = c.version + 1
  WHERE c.organization_id = device.organization_id AND c.environment_id = device.environment_id
    AND c.provider_id = device.id AND c.name = capability_name AND c.kind = 'physical_action' AND c.removed_at IS NULL
  RETURNING c.id INTO switched_id;
  IF switched_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'this device has no action by that name';
  END IF;
  IF NOT enabled THEN
    UPDATE app.action_record SET approval_status = 'expired', finished_at = now(), updated_at = now(),
           blocked_reason = 'the owner switched it off', version = version + 1
    WHERE provider_id = device.id AND capability_id = switched_id AND finished_at IS NULL
      AND command_status = 'not_claimed' AND approval_status IN ('pending', 'approved');
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION app.set_capability_switch(uuid, uuid, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_capability_switch(uuid, uuid, text, boolean) TO dead_reckoning_runtime;

CREATE OR REPLACE FUNCTION app.validate_runtime_context()
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  context_organization_id uuid := app.context_uuid('app.organization_id');
  context_principal_type  text := app.current_principal_type();
  claimed_role            text := NULLIF(
    pg_catalog.btrim(pg_catalog.current_setting('app.organization_role', true)),
    ''
  );
  environment_scope  jsonb;
  environment_text   text;
  environment_id     uuid;
  agent_environment_id uuid;
  device_setting text := NULLIF(pg_catalog.btrim(pg_catalog.current_setting('app.device_id', true)), '');
  device_uuid uuid := app.context_uuid('app.device_id');
BEGIN
  -- Common guards: organization, principal type, operation, and org scope must all be set.
  IF context_organization_id IS NULL
    OR context_principal_type IS NULL
    OR app.current_operation() IS NULL
    OR (
      context_principal_type <> 'agent_client'
      AND NOT app.principal_has_organization_scope(context_organization_id)
    )
  THEN
    RAISE EXCEPTION USING
      ERRCODE = '42501',
      MESSAGE = 'runtime context validation failed';
  END IF;

  BEGIN
    environment_scope := pg_catalog.current_setting('app.environment_ids', true)::jsonb;
  EXCEPTION
    WHEN OTHERS THEN
      RAISE EXCEPTION USING
        ERRCODE = '42501',
        MESSAGE = 'runtime context validation failed';
  END;

  IF pg_catalog.jsonb_typeof(environment_scope) <> 'array'
    OR pg_catalog.jsonb_array_length(environment_scope) = 0
  THEN
    RAISE EXCEPTION USING
      ERRCODE = '42501',
      MESSAGE = 'runtime context validation failed';
  END IF;

  -- A request may name one device only when it comes from a Gateway, and only
  -- one that Gateway reaches. Nothing else may carry a device id.
  IF device_setting IS NOT NULL AND (
    device_uuid IS NULL
    OR context_principal_type <> 'environment_gateway'
    OR NOT EXISTS (
      SELECT 1 FROM app.gateway AS gateway
      WHERE gateway.service_principal_id = app.context_uuid('app.principal_id')
        AND gateway.organization_id = context_organization_id
        AND gateway.removed_at IS NULL
    )
    OR app.current_controller_provider() IS DISTINCT FROM device_uuid
  ) THEN
    RAISE EXCEPTION USING
      ERRCODE = '42501',
      MESSAGE = 'runtime context validation failed';
  END IF;

  -- A home Gateway claims and reports actions only for the one device its request names.
  IF context_principal_type = 'environment_gateway'
    AND app.current_operation() IN ('action_claim', 'action_result')
    AND app.current_principal_is_home_gateway()
    AND device_uuid IS NULL
  THEN
    RAISE EXCEPTION USING
      ERRCODE = '42501',
      MESSAGE = 'runtime context validation failed';
  END IF;

  -- ── Branch: interactive_user ──────────────────────────────────────────────
  IF context_principal_type = 'interactive_user' THEN
    IF claimed_role NOT IN ('administrator', 'operator', 'observer')
      OR NOT EXISTS (
        SELECT 1
        FROM app.membership AS membership
        WHERE membership.organization_id = context_organization_id
          AND membership.user_id = app.context_uuid('app.principal_id')
          AND membership.status = 'active'
          AND membership.role = claimed_role
      )
    THEN
      RAISE EXCEPTION USING
        ERRCODE = '42501',
        MESSAGE = 'runtime context validation failed';
    END IF;

  -- ── Branch: background_agent / environment_gateway ────────────────────────
  ELSIF context_principal_type IN ('background_agent', 'environment_gateway') THEN
    IF claimed_role IS NOT NULL THEN
      RAISE EXCEPTION USING
        ERRCODE = '42501',
        MESSAGE = 'runtime context validation failed';
    END IF;

  -- ── Branch: agent_client ──────────────────────────────────────────────────
  ELSIF context_principal_type = 'agent_client' THEN
    -- No organization_role allowed.
    IF claimed_role IS NOT NULL THEN
      RAISE EXCEPTION USING
        ERRCODE = '42501',
        MESSAGE = 'runtime context validation failed';
    END IF;

    -- Exactly one environment_id required.
    IF pg_catalog.jsonb_array_length(environment_scope) <> 1 THEN
      RAISE EXCEPTION USING
        ERRCODE = '42501',
        MESSAGE = 'runtime context validation failed';
    END IF;

    -- The connection must be active in this org and this exact environment.
    BEGIN
      agent_environment_id := (environment_scope ->> 0)::uuid;
    EXCEPTION
      WHEN invalid_text_representation THEN
        RAISE EXCEPTION USING
          ERRCODE = '42501',
          MESSAGE = 'runtime context validation failed';
    END;

    IF NOT EXISTS (
      SELECT 1
      FROM app.agent_connection AS ac
      WHERE ac.id              = app.context_uuid('app.principal_id')
        AND ac.organization_id = context_organization_id
        AND ac.environment_id  = agent_environment_id
        AND ac.state           = 'active'
    ) THEN
      RAISE EXCEPTION USING
        ERRCODE = '42501',
        MESSAGE = 'runtime context validation failed';
    END IF;

  ELSE
    RAISE EXCEPTION USING
      ERRCODE = '42501',
      MESSAGE = 'runtime context validation failed';
  END IF;

  -- ── Per-environment scope check (all principal types except agent_client) ──
  -- agent_client's single environment was already verified above via the
  -- agent_connection row.  For other principals, walk every element.
  IF context_principal_type <> 'agent_client' THEN
    FOR environment_text IN
      SELECT scope.value
      FROM pg_catalog.jsonb_array_elements_text(environment_scope) AS scope(value)
    LOOP
      BEGIN
        environment_id := environment_text::uuid;
      EXCEPTION
        WHEN invalid_text_representation THEN
          RAISE EXCEPTION USING
            ERRCODE = '42501',
            MESSAGE = 'runtime context validation failed';
      END;

      IF NOT app.principal_has_environment_scope(
        context_organization_id,
        environment_id
      ) THEN
        RAISE EXCEPTION USING
          ERRCODE = '42501',
          MESSAGE = 'runtime context validation failed';
      END IF;
    END LOOP;

    IF context_principal_type = 'environment_gateway'
      AND pg_catalog.jsonb_array_length(environment_scope) <> 1
    THEN
      RAISE EXCEPTION USING
        ERRCODE = '42501',
        MESSAGE = 'runtime context validation failed';
    END IF;
  END IF;
END;
$$;

-- ── The device list gives the Gateway each model's capability definitions ───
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

-- Down Migration

-- Devices carrying the lock: the new capabilities go and lock-state comes back (unverified, as a part that
-- returns is a different part).
UPDATE app.provider_capability AS c SET removed_at = now(), updated_at = now()
FROM app.installed_device AS d
JOIN catalog.device_model AS lock ON lock.slug = 'tuya-door-lock'
WHERE c.organization_id = d.organization_id AND c.environment_id = d.environment_id AND c.provider_id = d.provider_id
  AND c.removed_at IS NULL
  AND (c.name LIKE 'tuya.event.%' OR c.name IN ('tuya.reading.battery-state', 'tuya.action.remote-unlock'))
  AND (d.device_model_id = lock.id OR EXISTS (SELECT 1 FROM app.installed_device_part AS part
                                              WHERE part.provider_id = d.provider_id AND part.device_model_id = lock.id));

UPDATE app.provider_capability AS c SET removed_at = NULL, status = 'unverified', updated_at = now()
FROM app.installed_device AS d
JOIN catalog.device_model AS lock ON lock.slug = 'tuya-door-lock'
WHERE c.organization_id = d.organization_id AND c.environment_id = d.environment_id AND c.provider_id = d.provider_id
  AND c.name = 'tuya.reading.lock-state' AND c.removed_at IS NOT NULL
  AND (d.device_model_id = lock.id OR EXISTS (SELECT 1 FROM app.installed_device_part AS part
                                              WHERE part.provider_id = d.provider_id AND part.device_model_id = lock.id));

-- Waiting actions for a Tuya device have no meaning once the protocol is gone.
UPDATE app.action_record SET approval_status = 'expired', finished_at = now(), updated_at = now(),
       blocked_reason = 'the Tuya protocol was removed', version = version + 1
WHERE finished_at IS NULL AND command_status = 'not_claimed' AND approval_status IN ('pending', 'approved')
  AND command->>'action' IN ('tuya-command', 'tuya-operation');

-- The models as migrations 5, 13 and 16 left them.
UPDATE catalog.device_model SET
  connection_detail = 'Tuya cloud API; no bridge needed.',
  connections = $$[
  {"via":"cloud","protocol":"tuya","summary":"Through the Tuya cloud."}
]$$::jsonb
WHERE slug = 'tuya-temperature-humidity';

UPDATE catalog.device_model SET
  connection_detail = 'Tuya cloud API; no bridge needed.',
  public_notes = 'Read-only in Animates: reporting state is useful, and AI does not unlock doors.',
  capability_definitions = $$[
  {"name":"tuya.reading.lock-state","kind":"read","summary":"Whether the door is locked.","trigger":{"kind":"event","summary":"Locked or unlocked."}}
]$$::jsonb,
  connections = $$[
  {"via":"cloud","protocol":"tuya","summary":"Through the Tuya cloud."}
]$$::jsonb
WHERE slug = 'tuya-door-lock';

DELETE FROM catalog.device_model WHERE slug = 'tuya-smoke-alarm';
DELETE FROM catalog.connection_protocol WHERE slug = 'tuya-cloud';

-- Functions back as they were.
DROP FUNCTION app.list_gateway_devices(bytea);
CREATE OR REPLACE FUNCTION app.list_gateway_devices(token_digest bytea)
RETURNS TABLE (provider_id uuid, device_name text, model_slug text, way jsonb, protocol jsonb)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
  SELECT device.provider_id, provider.display_alias, model.slug, way.value,
    jsonb_build_object(
      'slug', protocol.slug, 'version', protocol.version, 'features', protocol.features,
      'connectionFields', protocol.connection_fields, 'settings', protocol.settings)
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

CREATE OR REPLACE FUNCTION app.validate_runtime_context()
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  context_organization_id uuid := app.context_uuid('app.organization_id');
  context_principal_type  text := app.current_principal_type();
  claimed_role            text := NULLIF(
    pg_catalog.btrim(pg_catalog.current_setting('app.organization_role', true)),
    ''
  );
  environment_scope  jsonb;
  environment_text   text;
  environment_id     uuid;
  agent_environment_id uuid;
  device_setting text := NULLIF(pg_catalog.btrim(pg_catalog.current_setting('app.device_id', true)), '');
  device_uuid uuid := app.context_uuid('app.device_id');
BEGIN
  -- Common guards: organization, principal type, operation, and org scope must all be set.
  IF context_organization_id IS NULL
    OR context_principal_type IS NULL
    OR app.current_operation() IS NULL
    OR (
      context_principal_type <> 'agent_client'
      AND NOT app.principal_has_organization_scope(context_organization_id)
    )
  THEN
    RAISE EXCEPTION USING
      ERRCODE = '42501',
      MESSAGE = 'runtime context validation failed';
  END IF;

  BEGIN
    environment_scope := pg_catalog.current_setting('app.environment_ids', true)::jsonb;
  EXCEPTION
    WHEN OTHERS THEN
      RAISE EXCEPTION USING
        ERRCODE = '42501',
        MESSAGE = 'runtime context validation failed';
  END;

  IF pg_catalog.jsonb_typeof(environment_scope) <> 'array'
    OR pg_catalog.jsonb_array_length(environment_scope) = 0
  THEN
    RAISE EXCEPTION USING
      ERRCODE = '42501',
      MESSAGE = 'runtime context validation failed';
  END IF;

  -- A request may name one device only when it comes from a Gateway, and only
  -- one that Gateway reaches. Nothing else may carry a device id.
  IF device_setting IS NOT NULL AND (
    device_uuid IS NULL
    OR context_principal_type <> 'environment_gateway'
    OR NOT EXISTS (
      SELECT 1 FROM app.gateway AS gateway
      WHERE gateway.service_principal_id = app.context_uuid('app.principal_id')
        AND gateway.organization_id = context_organization_id
        AND gateway.removed_at IS NULL
    )
    OR app.current_controller_provider() IS DISTINCT FROM device_uuid
  ) THEN
    RAISE EXCEPTION USING
      ERRCODE = '42501',
      MESSAGE = 'runtime context validation failed';
  END IF;

  -- A home Gateway never claims or runs device actions.
  IF context_principal_type = 'environment_gateway'
    AND app.current_operation() IN ('action_claim', 'action_result')
    AND app.current_principal_is_home_gateway()
  THEN
    RAISE EXCEPTION USING
      ERRCODE = '42501',
      MESSAGE = 'runtime context validation failed';
  END IF;

  -- ── Branch: interactive_user ──────────────────────────────────────────────
  IF context_principal_type = 'interactive_user' THEN
    IF claimed_role NOT IN ('administrator', 'operator', 'observer')
      OR NOT EXISTS (
        SELECT 1
        FROM app.membership AS membership
        WHERE membership.organization_id = context_organization_id
          AND membership.user_id = app.context_uuid('app.principal_id')
          AND membership.status = 'active'
          AND membership.role = claimed_role
      )
    THEN
      RAISE EXCEPTION USING
        ERRCODE = '42501',
        MESSAGE = 'runtime context validation failed';
    END IF;

  -- ── Branch: background_agent / environment_gateway ────────────────────────
  ELSIF context_principal_type IN ('background_agent', 'environment_gateway') THEN
    IF claimed_role IS NOT NULL THEN
      RAISE EXCEPTION USING
        ERRCODE = '42501',
        MESSAGE = 'runtime context validation failed';
    END IF;

  -- ── Branch: agent_client ──────────────────────────────────────────────────
  ELSIF context_principal_type = 'agent_client' THEN
    -- No organization_role allowed.
    IF claimed_role IS NOT NULL THEN
      RAISE EXCEPTION USING
        ERRCODE = '42501',
        MESSAGE = 'runtime context validation failed';
    END IF;

    -- Exactly one environment_id required.
    IF pg_catalog.jsonb_array_length(environment_scope) <> 1 THEN
      RAISE EXCEPTION USING
        ERRCODE = '42501',
        MESSAGE = 'runtime context validation failed';
    END IF;

    -- The connection must be active in this org and this exact environment.
    BEGIN
      agent_environment_id := (environment_scope ->> 0)::uuid;
    EXCEPTION
      WHEN invalid_text_representation THEN
        RAISE EXCEPTION USING
          ERRCODE = '42501',
          MESSAGE = 'runtime context validation failed';
    END;

    IF NOT EXISTS (
      SELECT 1
      FROM app.agent_connection AS ac
      WHERE ac.id              = app.context_uuid('app.principal_id')
        AND ac.organization_id = context_organization_id
        AND ac.environment_id  = agent_environment_id
        AND ac.state           = 'active'
    ) THEN
      RAISE EXCEPTION USING
        ERRCODE = '42501',
        MESSAGE = 'runtime context validation failed';
    END IF;

  ELSE
    RAISE EXCEPTION USING
      ERRCODE = '42501',
      MESSAGE = 'runtime context validation failed';
  END IF;

  -- ── Per-environment scope check (all principal types except agent_client) ──
  -- agent_client's single environment was already verified above via the
  -- agent_connection row.  For other principals, walk every element.
  IF context_principal_type <> 'agent_client' THEN
    FOR environment_text IN
      SELECT scope.value
      FROM pg_catalog.jsonb_array_elements_text(environment_scope) AS scope(value)
    LOOP
      BEGIN
        environment_id := environment_text::uuid;
      EXCEPTION
        WHEN invalid_text_representation THEN
          RAISE EXCEPTION USING
            ERRCODE = '42501',
            MESSAGE = 'runtime context validation failed';
      END;

      IF NOT app.principal_has_environment_scope(
        context_organization_id,
        environment_id
      ) THEN
        RAISE EXCEPTION USING
          ERRCODE = '42501',
          MESSAGE = 'runtime context validation failed';
      END IF;
    END LOOP;

    IF context_principal_type = 'environment_gateway'
      AND pg_catalog.jsonb_array_length(environment_scope) <> 1
    THEN
      RAISE EXCEPTION USING
        ERRCODE = '42501',
        MESSAGE = 'runtime context validation failed';
    END IF;
  END IF;
END;
$$;

DROP FUNCTION app.set_capability_switch(uuid, uuid, text, boolean);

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
  homeward := bounded->>'action' = 'dock';
  IF NOT EXISTS (SELECT 1 FROM app.controller AS board
                 WHERE board.provider_id = device.id AND board.revoked_at IS NULL AND board.held_at IS NULL) THEN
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

CREATE OR REPLACE FUNCTION app.bounded_command(capability_name text, requested jsonb)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog
AS $$
  SELECT CASE capability_name
    WHEN 'local.action.bounded-start-stop' THEN jsonb_build_object(
      'action', 'bounded-run',
      -- A short run: at least 10 seconds, at most 2 minutes, then home.
      'seconds', least(120, greatest(10, coalesce((requested->>'seconds')::int, 45))))
    WHEN 'local.action.find' THEN jsonb_build_object('action', 'find')
    WHEN 'local.action.dock' THEN jsonb_build_object('action', 'dock')
    ELSE NULL
  END
$$;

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
  spec jsonb;
  capability jsonb;
  amount numeric;
BEGIN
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
  RETURN NEW;
END;
$$;

COMMENT ON TABLE catalog.connection_protocol IS
  'Ways a Gateway can reach a kind of device. features: {name: {kind: reading|event|action, picture?, summary}}. connection_fields: {name: {label, required?, secret?, default?}}. settings: {name: {label, unit, min, max, default}}. Added only by a migration that ships the driver.';

DROP FUNCTION catalog.mapped_operation(jsonb, text);
ALTER TABLE app.provider_capability DROP COLUMN owner_enabled;
