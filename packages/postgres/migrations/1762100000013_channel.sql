-- Up Migration

-- Each World's Channel: one shared conversation every Mate and member hears.
-- Senders are Mates, members, the Director (direction, never a character), or
-- cards from Shared Tools and External Sources.
CREATE TABLE app.channel_message (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  sequence bigint GENERATED ALWAYS AS IDENTITY,
  sender_kind text NOT NULL CHECK (sender_kind IN ('mate', 'member', 'director', 'card')),
  sender_mate_id uuid,
  sender_user_id uuid REFERENCES app.app_user(id),
  sender_label text NOT NULL CHECK (btrim(sender_label) <> '' AND length(sender_label) <= 80),
  addressee_mate_ids uuid[] NOT NULL DEFAULT '{}',
  wake_reason text NOT NULL DEFAULT 'none'
    CHECK (wake_reason IN ('trigger', 'mention', 'member', 'heartbeat', 'director', 'none')),
  body text NOT NULL CHECK (btrim(body) <> '' AND length(body) <= 2000),
  observation_ids uuid[] NOT NULL DEFAULT '{}',
  media_ids uuid[] NOT NULL DEFAULT '{}',
  request jsonb CHECK (request IS NULL OR jsonb_typeof(request) = 'object'),
  investigation_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, environment_id) REFERENCES app.environment (organization_id, id),
  FOREIGN KEY (organization_id, environment_id, sender_mate_id) REFERENCES app.mate (organization_id, environment_id, id),
  CHECK ((sender_kind = 'mate') = (sender_mate_id IS NOT NULL)),
  CHECK ((sender_kind = 'member') = (sender_user_id IS NOT NULL))
);

CREATE INDEX channel_message_recent_idx ON app.channel_message (organization_id, environment_id, sequence DESC);

GRANT SELECT, INSERT ON app.channel_message TO dead_reckoning_runtime;
ALTER TABLE app.channel_message ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.channel_message FORCE ROW LEVEL SECURITY;

CREATE POLICY channel_message_select ON app.channel_message
  FOR SELECT TO dead_reckoning_runtime
  USING (app.principal_has_environment_scope(organization_id, environment_id));
-- The World's character agent writes Mate turns, direction, and cards; members
-- who may operate the World speak as themselves.
CREATE POLICY channel_message_insert ON app.channel_message
  FOR INSERT TO dead_reckoning_runtime
  WITH CHECK (
    app.principal_has_environment_scope(organization_id, environment_id)
    AND (
      (app.current_principal_type() = 'background_agent'
        AND sender_kind IN ('mate', 'director', 'card')
        AND app.operation_is('character_write'))
      OR (sender_kind = 'member'
        AND sender_user_id = app.context_uuid('app.principal_id')
        AND app.interactive_role_allows(organization_id, ARRAY['administrator', 'operator'])
        AND app.operation_is('channel_speak'))
    )
  );

-- The Director's brief for a World: { "scenario": text, "heartbeatMinutes": n,
-- "lastHeartbeatAt": time }. Empty means no Scenario and no Heartbeat.
ALTER TABLE app.environment
  ADD COLUMN director jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(director) = 'object');

-- Queues a Heartbeat for every World whose interval has passed. Called by the
-- web service's worker between jobs; the dedupe key keeps one per World queued.
CREATE OR REPLACE FUNCTION app.enqueue_due_heartbeats()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  queued integer := 0;
  world record;
BEGIN
  FOR world IN
    SELECT environment.organization_id, environment.id
    FROM app.environment AS environment
    WHERE environment.status = 'active'
      AND (environment.director->>'heartbeatMinutes') ~ '^[0-9]+$'
      AND (environment.director->>'heartbeatMinutes')::integer > 0
      AND (
        environment.director->>'lastHeartbeatAt' IS NULL
        OR (environment.director->>'lastHeartbeatAt')::timestamptz
          <= now() - make_interval(mins => (environment.director->>'heartbeatMinutes')::integer)
      )
    FOR UPDATE SKIP LOCKED
  LOOP
    INSERT INTO app.pending_work (organization_id, environment_id, kind, dedupe_key)
    VALUES (world.organization_id, world.id, 'heartbeat', 'heartbeat')
    ON CONFLICT (organization_id, environment_id, dedupe_key)
      WHERE dedupe_key IS NOT NULL AND status IN ('pending', 'running')
      DO NOTHING;
    UPDATE app.environment
    SET director = director || jsonb_build_object('lastHeartbeatAt', now())
    WHERE organization_id = world.organization_id AND id = world.id;
    queued := queued + 1;
  END LOOP;
  RETURN queued;
END;
$$;

REVOKE ALL ON FUNCTION app.enqueue_due_heartbeats() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.enqueue_due_heartbeats() TO dead_reckoning_runtime;

-- The registry declares which capabilities can wake a World, with defaults.
-- "event": every report wakes it. "threshold": a numeric reading outside the
-- bounds wakes it; owners may change the bounds per device.
UPDATE catalog.device_model SET capability_definitions = $$[
  {"name":"local.telemetry.robot-state","kind":"read","summary":"Battery, charging, bumpers, and mission state.","trigger":{"kind":"event","summary":"Stuck, bumped, bin full, or docked."}},
  {"name":"local.action.bounded-start-stop","kind":"physical_action","summary":"Start, then stop after a short bounded time."}
]$$::jsonb WHERE slug = 'irobot-roomba-960';
UPDATE catalog.device_model SET capability_definitions = $$[
  {"name":"rtsp.frame-observation","kind":"read","summary":"Capture a still frame."},
  {"name":"onvif.event-observation","kind":"read","summary":"Receive motion events.","trigger":{"kind":"event","summary":"Motion in view."}},
  {"name":"onvif.ptz-control","kind":"physical_action","summary":"Pan and tilt to look somewhere else."}
]$$::jsonb WHERE slug = 'tplink-tapo-c520ws';
UPDATE catalog.device_model SET capability_definitions = $$[
  {"name":"tuya.reading.temperature","kind":"read","summary":"Temperature reading.","trigger":{"kind":"threshold","summary":"Too cold or too warm.","below":2,"above":30}},
  {"name":"tuya.reading.humidity","kind":"read","summary":"Humidity reading.","trigger":{"kind":"threshold","summary":"Very damp or very dry.","below":20,"above":80}}
]$$::jsonb WHERE slug = 'tuya-temperature-humidity';
UPDATE catalog.device_model SET capability_definitions = $$[
  {"name":"tuya.reading.lock-state","kind":"read","summary":"Whether the door is locked.","trigger":{"kind":"event","summary":"Locked or unlocked."}}
]$$::jsonb WHERE slug = 'tuya-door-lock';
UPDATE catalog.device_model SET capability_definitions = $$[
  {"name":"pi.camera.frame-observation","kind":"read","summary":"Capture a still from an attached camera."},
  {"name":"pi.usb.serial-relay","kind":"physical_action","summary":"Relay commands to a USB-attached device."},
  {"name":"pi.sound.level","kind":"read","summary":"Sound level from an attached microphone.","trigger":{"kind":"threshold","summary":"A loud sound.","above":70}}
]$$::jsonb WHERE slug = 'raspberry-pi-zero-w';

-- Down Migration

UPDATE catalog.device_model SET capability_definitions = (
  SELECT jsonb_agg(definition - 'trigger') FROM jsonb_array_elements(capability_definitions) AS definition
) WHERE slug IN ('irobot-roomba-960', 'tplink-tapo-c520ws', 'tuya-temperature-humidity', 'tuya-door-lock', 'raspberry-pi-zero-w');
UPDATE catalog.device_model SET capability_definitions = (
  SELECT jsonb_agg(definition) FROM jsonb_array_elements(capability_definitions) AS definition
  WHERE definition->>'name' <> 'pi.sound.level'
) WHERE slug = 'raspberry-pi-zero-w';
DROP FUNCTION app.enqueue_due_heartbeats();
ALTER TABLE app.environment DROP COLUMN director;
DROP TABLE app.channel_message;
