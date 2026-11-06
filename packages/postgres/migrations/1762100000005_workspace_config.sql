-- Up Migration

-- Workspace (Environment) configuration lives in data, so each user's small
-- world is configured rather than coded. Placement and descriptions belong to
-- the owner's tenant rows; the global catalog stays free of household details.
ALTER TABLE app.environment
  ADD COLUMN description text,
  ADD COLUMN experience text CHECK (experience IS NULL OR btrim(experience) <> '');

ALTER TABLE app.provider
  ADD COLUMN placement text;

ALTER TABLE app.mate
  ADD COLUMN embodiment_label text;

ALTER TABLE catalog.device_model
  ADD COLUMN slug text UNIQUE CHECK (slug IS NULL OR slug ~ '^[a-z0-9-]+$'),
  ADD COLUMN category text,
  ADD COLUMN connection_type text
    CHECK (connection_type IS NULL OR connection_type IN ('direct', 'vendor_cloud', 'local_bridge')),
  ADD COLUMN connection_detail text;

COMMENT ON COLUMN catalog.device_model.capability_definitions IS
  'Candidate capabilities: [{"name", "kind": "read"|"physical_action", "summary"}]. Exact-device status lives in app.provider_capability.';

-- The shared registry: public knowledge of device types only.
INSERT INTO catalog.device_model (
  id, slug, manufacturer, model, name, adapter_kind, category,
  connection_type, connection_detail, capability_definitions, public_notes
) VALUES
  ('c71ebd3e-896e-4c07-8cd1-e975cfe9f63a', 'irobot-roomba-960', 'iRobot', 'Roomba 960', 'Retired Roomba 960',
   'roomba_960', 'Robot vacuum', 'local_bridge',
   'Local Wi-Fi protocol through the bridge; the USB port is being tested for direct driving.',
   $$[{"name":"local.telemetry.robot-state","kind":"read","summary":"Battery, charging, bumpers, and mission state."},
      {"name":"local.action.bounded-start-stop","kind":"physical_action","summary":"Start, then stop after a short bounded time."}]$$::jsonb,
   'Sources suggest the 900 series lacks the serial Open Interface, so direct driving is unproven.'),
  ('0b7e4f0a-5f0c-4c67-9a4e-3d7c2f1a9b01', 'tplink-tapo-c520ws', 'TP-Link', 'Tapo C520WS', 'Tapo C520WS outdoor camera',
   'tapo_rtsp_onvif', 'Outdoor pan-tilt camera', 'local_bridge',
   'RTSP stills and ONVIF events on the local network, through the bridge.',
   $$[{"name":"rtsp.frame-observation","kind":"read","summary":"Capture a still frame."},
      {"name":"onvif.event-observation","kind":"read","summary":"Receive motion events."},
      {"name":"onvif.ptz-control","kind":"physical_action","summary":"Pan and tilt to look somewhere else."}]$$::jsonb,
   'Stills, events, and pan-tilt are validated separately.'),
  ('2c9a6d1e-7b3f-4e85-8f21-6a0d4c3b2e02', 'tuya-temperature-humidity', 'Tuya', 'Temperature and humidity sensor', 'Tuya climate sensor',
   'tuya_cloud', 'Environment sensor', 'vendor_cloud', 'Tuya cloud API; no bridge needed.',
   $$[{"name":"tuya.reading.temperature","kind":"read","summary":"Temperature reading."},
      {"name":"tuya.reading.humidity","kind":"read","summary":"Humidity reading."}]$$::jsonb,
   'Humidity alone cannot forecast rain.'),
  ('3d1b7e2f-8c4a-4f96-9a32-7b1e5d4c3f03', 'tuya-door-lock', 'Tuya', 'Smart door lock', 'Tuya door lock',
   'tuya_cloud', 'Door lock', 'vendor_cloud', 'Tuya cloud API; no bridge needed.',
   $$[{"name":"tuya.reading.lock-state","kind":"read","summary":"Whether the door is locked."}]$$::jsonb,
   'Read-only in Animates: reporting state is useful, and AI does not unlock doors.'),
  ('4e2c8f3a-9d5b-4a07-8b43-8c2f6e5d4a04', 'smart-light-switch', 'Generic', 'Smart light switch', 'Smart light switch',
   'home_assistant_rest', 'Switch', 'local_bridge', 'Home Assistant REST through the bridge.',
   $$[{"name":"local.action.bounded-on-then-off","kind":"physical_action","summary":"Turn on, then off after a bounded time."}]$$::jsonb,
   'A simple first action for a new crew.'),
  ('5f3d9a4b-ae6c-4b18-9c54-9d3a7f6e5b05', 'raspberry-pi-zero-w', 'Raspberry Pi', 'Zero W (rev 1.1)', 'Raspberry Pi Zero W',
   'pi_direct', 'Single-board computer', 'direct', 'Runs its own code and calls Animates directly.',
   $$[{"name":"pi.camera.frame-observation","kind":"read","summary":"Capture a still from an attached camera."},
      {"name":"pi.usb.serial-relay","kind":"physical_action","summary":"Relay commands to a USB-attached device."}]$$::jsonb,
   'Low resources: a bridge and sensor host, not a model host.'),
  ('6a4e0b5c-bf7d-4c29-8d65-ae4b8a7f6c06', 'irobot-braava-jet-m6', 'iRobot', 'Braava jet m6', 'Braava jet m6 robot mop',
   'braava_local', 'Robot mop', 'local_bridge', 'Expected to follow the Roomba''s local Wi-Fi path.',
   $$[{"name":"local.action.bounded-start-stop","kind":"physical_action","summary":"Start, then stop after a short bounded time."}]$$::jsonb,
   'A possible future body for Scullery.')
ON CONFLICT (manufacturer, model) DO UPDATE SET
  slug = EXCLUDED.slug,
  name = EXCLUDED.name,
  category = EXCLUDED.category,
  connection_type = EXCLUDED.connection_type,
  connection_detail = EXCLUDED.connection_detail,
  capability_definitions = EXCLUDED.capability_definitions,
  public_notes = EXCLUDED.public_notes,
  updated_at = now();

-- Down Migration

DELETE FROM catalog.device_model
WHERE slug IN (
  'tplink-tapo-c520ws', 'tuya-temperature-humidity', 'tuya-door-lock',
  'smart-light-switch', 'raspberry-pi-zero-w', 'irobot-braava-jet-m6'
);
ALTER TABLE catalog.device_model
  DROP COLUMN connection_detail,
  DROP COLUMN connection_type,
  DROP COLUMN category,
  DROP COLUMN slug;
ALTER TABLE app.mate DROP COLUMN embodiment_label;
ALTER TABLE app.provider DROP COLUMN placement;
ALTER TABLE app.environment DROP COLUMN experience, DROP COLUMN description;
