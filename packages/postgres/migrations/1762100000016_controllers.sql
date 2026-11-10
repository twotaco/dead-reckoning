-- Up Migration

-- A Controller is the board a built device runs from, such as the Raspberry Pi
-- wired into Moulder's Roomba. Everything wired to it is one device and at most
-- one Mate. The owner pairs it with a one-time code; the board then holds a
-- random controller token, stored here only as a hash, that lets it report
-- for that one device and nothing else.

-- Ways to connect: how a model is reached (Wi-Fi through the gateway, a serial
-- cable from a Controller, ...) and how a Controller recognizes it.
ALTER TABLE catalog.device_model
  ADD COLUMN connections jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(connections) = 'array');

COMMENT ON COLUMN catalog.device_model.connections IS
  'Ways to connect: [{"via", "protocol"?, "summary", "match"?}]. "match" is the public rule a Controller uses to recognize the part (board name, camera, USB ids, I2C addresses, 1-Wire family, serial protocol). No addresses or credentials.';

UPDATE catalog.device_model SET connections = $$[
  {"via":"wifi","protocol":"irobot-local-mqtt","summary":"Over Wi-Fi, through the World's gateway."},
  {"via":"serial","protocol":"irobot-open-interface","summary":"By serial cable from a board, in iRobot's Open Interface.","match":{"serial":"irobot-open-interface"}}
]$$::jsonb WHERE slug = 'irobot-roomba-960';
UPDATE catalog.device_model SET connections = $$[
  {"via":"board","summary":"Runs the Animates device agent.","match":{"board":"Raspberry Pi Zero W"}}
]$$::jsonb WHERE slug = 'raspberry-pi-zero-w';
UPDATE catalog.device_model SET connections = $$[
  {"via":"wifi","protocol":"rtsp-onvif","summary":"Over Wi-Fi, through the World's gateway."}
]$$::jsonb WHERE slug = 'tplink-tapo-c520ws';
UPDATE catalog.device_model SET connections = $$[
  {"via":"cloud","protocol":"tuya","summary":"Through the Tuya cloud."}
]$$::jsonb WHERE slug IN ('tuya-temperature-humidity', 'tuya-door-lock');
UPDATE catalog.device_model SET connections = $$[
  {"via":"wifi","protocol":"home-assistant","summary":"Through Home Assistant on the World's gateway."}
]$$::jsonb WHERE slug = 'smart-light-switch';

-- Parts a board commonly carries, and a starting model for something built
-- before its board has reported.
INSERT INTO catalog.device_model (
  id, slug, manufacturer, model, name, adapter_kind, category,
  connection_type, connection_detail, capability_definitions, connections, public_notes
) VALUES
  ('7b5f1c6d-c08e-4d3a-9e76-bf5c9b8a7d07', 'something-built', 'Maker', 'Something I built', 'Something I built',
   'controller', 'Built device', 'direct', 'Runs from its own board, which reports what is attached.',
   '[]'::jsonb,
   $$[{"via":"board","summary":"Its board reports what is attached."}]$$::jsonb,
   'A starting point until the board reports its parts.'),
  ('8c6a2d7e-d19f-4e4b-8f87-c06dac9b8e08', 'raspberry-pi-camera', 'Raspberry Pi', 'Camera Module', 'Raspberry Pi Camera Module',
   'pi_camera', 'Camera', 'direct', 'On a board''s camera connector.',
   $$[{"name":"pi.camera.frame-observation","kind":"read","summary":"Capture a still from the camera."}]$$::jsonb,
   $$[{"via":"camera","protocol":"libcamera","summary":"On the board's camera connector.","match":{"camera":"any"}}]$$::jsonb,
   'Any camera the board''s camera stack lists.'),
  ('9d7b3e8f-e2a0-4f5c-9a98-d17ebdac9f09', 'ds18b20', 'Maxim', 'DS18B20', 'DS18B20 temperature probe',
   'onewire_temperature', 'Temperature sensor', 'direct', 'On a board''s 1-Wire pin.',
   $$[{"name":"onewire.reading.temperature","kind":"read","summary":"Temperature reading.",
       "trigger":{"kind":"threshold","above":30,"below":2,"summary":"Too cold or too warm."}}]$$::jsonb,
   $$[{"via":"one-wire","summary":"On the board's 1-Wire pin.","match":{"oneWireFamily":"28"}}]$$::jsonb,
   'Waterproof versions work outdoors and in soil.'),
  ('ae8c4f90-f3b1-4a6d-8ba9-e28fcebda010', 'bme280', 'Bosch', 'BME280', 'BME280 climate sensor',
   'i2c_climate', 'Environment sensor', 'direct', 'On a board''s I2C bus.',
   $$[{"name":"i2c.reading.temperature","kind":"read","summary":"Temperature reading.",
       "trigger":{"kind":"threshold","above":30,"below":2,"summary":"Too cold or too warm."}},
      {"name":"i2c.reading.humidity","kind":"read","summary":"Humidity reading.",
       "trigger":{"kind":"threshold","above":80,"below":20,"summary":"Very damp or very dry."}},
      {"name":"i2c.reading.pressure","kind":"read","summary":"Air pressure reading."}]$$::jsonb,
   $$[{"via":"i2c","summary":"On the board's I2C bus.","match":{"i2cAddresses":[118,119]}}]$$::jsonb,
   'Shares its addresses with the BMP280, so the owner picks which one it is.'),
  ('bf9d5a01-04c2-4b7e-9cba-f390dfcea111', 'bmp280', 'Bosch', 'BMP280', 'BMP280 pressure sensor',
   'i2c_climate', 'Environment sensor', 'direct', 'On a board''s I2C bus.',
   $$[{"name":"i2c.reading.temperature","kind":"read","summary":"Temperature reading.",
       "trigger":{"kind":"threshold","above":30,"below":2,"summary":"Too cold or too warm."}},
      {"name":"i2c.reading.pressure","kind":"read","summary":"Air pressure reading."}]$$::jsonb,
   $$[{"via":"i2c","summary":"On the board's I2C bus.","match":{"i2cAddresses":[118,119]}}]$$::jsonb,
   'Like the BME280 without humidity.'),
  ('c0ae6b12-15d3-4c8f-8dcb-04a1e0dfb212', 'dht22', 'Aosong', 'DHT22', 'DHT22 temperature and humidity sensor',
   'gpio_dht', 'Environment sensor', 'direct', 'On one of a board''s GPIO pins.',
   $$[{"name":"gpio.reading.temperature","kind":"read","summary":"Temperature reading.",
       "trigger":{"kind":"threshold","above":30,"below":2,"summary":"Too cold or too warm."}},
      {"name":"gpio.reading.humidity","kind":"read","summary":"Humidity reading.",
       "trigger":{"kind":"threshold","above":80,"below":20,"summary":"Very damp or very dry."}}]$$::jsonb,
   $$[{"via":"gpio","summary":"On a GPIO pin. A board can't find it, so add it with Edit."}]$$::jsonb,
   'Cheap and common; read on a plain GPIO pin.')
ON CONFLICT (manufacturer, model) DO NOTHING;

-- One-time pairing codes. Only the code's hash is kept.
CREATE TABLE app.controller_pairing (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  provider_id uuid NOT NULL,
  code_hash bytea NOT NULL UNIQUE CHECK (octet_length(code_hash) = 32),
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, environment_id, provider_id)
    REFERENCES app.installed_device (organization_id, environment_id, provider_id)
);
CREATE INDEX controller_pairing_device_idx ON app.controller_pairing (organization_id, environment_id, provider_id);

-- A device's paired board. At most one active board per device.
CREATE TABLE app.controller (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  provider_id uuid NOT NULL,
  service_principal_id uuid NOT NULL,
  token_hash bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
  board text CHECK (board IS NULL OR length(board) <= 120),
  last_seen_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, environment_id, provider_id)
    REFERENCES app.installed_device (organization_id, environment_id, provider_id),
  FOREIGN KEY (organization_id, service_principal_id)
    REFERENCES app.service_principal (organization_id, id)
);
CREATE UNIQUE INDEX controller_active_device_idx ON app.controller (provider_id) WHERE revoked_at IS NULL;
CREATE INDEX controller_scope_idx ON app.controller (organization_id, environment_id);

COMMENT ON COLUMN app.controller.token_hash IS
  'SHA-256 of the controller token. The token itself is only ever on the board.';

-- What a Controller last found on its device, waiting for the owner to confirm.
CREATE TABLE app.device_inventory (
  organization_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  provider_id uuid PRIMARY KEY,
  inventory jsonb NOT NULL CHECK (jsonb_typeof(inventory) = 'object'),
  reported_at timestamptz NOT NULL DEFAULT now(),
  confirmed_at timestamptz,
  FOREIGN KEY (organization_id, environment_id, provider_id)
    REFERENCES app.installed_device (organization_id, environment_id, provider_id)
);

GRANT SELECT, INSERT, DELETE ON app.controller_pairing TO dead_reckoning_runtime;
GRANT SELECT ON app.controller TO dead_reckoning_runtime;
GRANT UPDATE (revoked_at, last_seen_at, board) ON app.controller TO dead_reckoning_runtime;
GRANT SELECT, INSERT ON app.device_inventory TO dead_reckoning_runtime;
GRANT UPDATE (inventory, reported_at, confirmed_at) ON app.device_inventory TO dead_reckoning_runtime;

ALTER TABLE app.controller_pairing ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.controller_pairing FORCE ROW LEVEL SECURITY;
ALTER TABLE app.controller ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.controller FORCE ROW LEVEL SECURITY;
ALTER TABLE app.device_inventory ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.device_inventory FORCE ROW LEVEL SECURITY;

-- The device the current Controller principal is paired to, or null.
CREATE OR REPLACE FUNCTION app.current_controller_provider()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
  SELECT controller.provider_id
  FROM app.controller AS controller
  WHERE app.current_principal_type() = 'environment_gateway'
    AND controller.service_principal_id = app.context_uuid('app.principal_id')
    AND controller.revoked_at IS NULL
$$;

-- Owners create and clear pairing codes for devices in Worlds they administer.
CREATE POLICY controller_pairing_select ON app.controller_pairing
  FOR SELECT TO dead_reckoning_runtime
  USING (
    app.interactive_role_allows(organization_id, ARRAY['administrator'])
    AND app.principal_has_environment_scope(organization_id, environment_id)
  );
CREATE POLICY controller_pairing_insert ON app.controller_pairing
  FOR INSERT TO dead_reckoning_runtime
  WITH CHECK (
    app.interactive_role_allows(organization_id, ARRAY['administrator'])
    AND app.principal_has_environment_scope(organization_id, environment_id)
    AND app.operation_is('tenant_admin')
  );
CREATE POLICY controller_pairing_delete ON app.controller_pairing
  FOR DELETE TO dead_reckoning_runtime
  USING (
    app.interactive_role_allows(organization_id, ARRAY['administrator'])
    AND app.principal_has_environment_scope(organization_id, environment_id)
    AND app.operation_is('tenant_admin')
  );

-- Members see whether a device's board is online; the owner can revoke it; the
-- board itself updates only its own row.
CREATE POLICY controller_select ON app.controller
  FOR SELECT TO dead_reckoning_runtime
  USING (
    app.principal_has_environment_scope(organization_id, environment_id)
    AND (
      app.current_principal_type() = 'interactive_user'
      OR provider_id = app.current_controller_provider()
    )
  );
CREATE POLICY controller_update ON app.controller
  FOR UPDATE TO dead_reckoning_runtime
  USING (
    app.principal_has_environment_scope(organization_id, environment_id)
    AND (
      (app.interactive_role_allows(organization_id, ARRAY['administrator']) AND app.operation_is('tenant_admin'))
      OR (provider_id = app.current_controller_provider() AND app.operation_is('controller_report'))
    )
  )
  WITH CHECK (
    app.principal_has_environment_scope(organization_id, environment_id)
    AND (
      (app.interactive_role_allows(organization_id, ARRAY['administrator']) AND app.operation_is('tenant_admin'))
      OR (provider_id = app.current_controller_provider() AND revoked_at IS NULL AND app.operation_is('controller_report'))
    )
  );

-- Only a device's own board writes what it found; the owner confirms it.
CREATE POLICY device_inventory_select ON app.device_inventory
  FOR SELECT TO dead_reckoning_runtime
  USING (
    app.principal_has_environment_scope(organization_id, environment_id)
    AND (
      app.current_principal_type() = 'interactive_user'
      OR provider_id = app.current_controller_provider()
    )
  );
CREATE POLICY device_inventory_insert ON app.device_inventory
  FOR INSERT TO dead_reckoning_runtime
  WITH CHECK (
    app.principal_has_environment_scope(organization_id, environment_id)
    AND provider_id = app.current_controller_provider()
    AND confirmed_at IS NULL
    AND app.operation_is('controller_report')
  );
CREATE POLICY device_inventory_update ON app.device_inventory
  FOR UPDATE TO dead_reckoning_runtime
  USING (
    app.principal_has_environment_scope(organization_id, environment_id)
    AND (
      (app.interactive_role_allows(organization_id, ARRAY['administrator']) AND app.operation_is('tenant_admin'))
      OR (provider_id = app.current_controller_provider() AND app.operation_is('controller_report'))
    )
  )
  WITH CHECK (
    app.principal_has_environment_scope(organization_id, environment_id)
    AND (
      (app.interactive_role_allows(organization_id, ARRAY['administrator']) AND app.operation_is('tenant_admin'))
      OR (provider_id = app.current_controller_provider() AND app.operation_is('controller_report'))
    )
  );

-- Exchanges a one-time code for a controller token. The caller has no session
-- yet, so this runs as definer and takes only hashes. A code works once and
-- for 15 minutes; pairing replaces the device's previous board.
CREATE OR REPLACE FUNCTION app.pair_controller(code_hash bytea, new_token_hash bytea, board_name text)
RETURNS TABLE (environment_id uuid, provider_id uuid, world_name text, device_alias text)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  pairing app.controller_pairing%ROWTYPE;
  principal_id uuid;
BEGIN
  IF octet_length(code_hash) <> 32 OR octet_length(new_token_hash) <> 32 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'that code has expired or was already used';
  END IF;

  SELECT * INTO pairing
  FROM app.controller_pairing AS candidate
  WHERE candidate.code_hash = pair_controller.code_hash
    AND candidate.used_at IS NULL
    AND candidate.expires_at > now()
  FOR UPDATE;
  IF NOT FOUND OR NOT EXISTS (
    SELECT 1 FROM app.provider AS device
    JOIN app.environment AS world ON world.organization_id = device.organization_id AND world.id = device.environment_id
    JOIN app.organization AS org ON org.id = device.organization_id
    WHERE device.organization_id = pairing.organization_id AND device.environment_id = pairing.environment_id
      AND device.id = pairing.provider_id AND device.removed_at IS NULL
      AND world.status = 'active' AND org.status = 'active'
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'that code has expired or was already used';
  END IF;

  UPDATE app.controller_pairing SET used_at = now() WHERE id = pairing.id;

  UPDATE app.service_principal AS old SET status = 'revoked', updated_at = now()
  FROM app.controller AS previous
  WHERE previous.provider_id = pairing.provider_id AND previous.revoked_at IS NULL
    AND old.id = previous.service_principal_id;
  UPDATE app.controller AS previous SET revoked_at = now()
  WHERE previous.provider_id = pairing.provider_id AND previous.revoked_at IS NULL;

  INSERT INTO app.service_principal (organization_id, kind, token_subject)
  VALUES (pairing.organization_id, 'environment_gateway', 'controller:' || gen_random_uuid()::text)
  RETURNING id INTO principal_id;
  INSERT INTO app.service_principal_environment (organization_id, service_principal_id, environment_id)
  VALUES (pairing.organization_id, principal_id, pairing.environment_id);
  INSERT INTO app.controller (organization_id, environment_id, provider_id, service_principal_id, token_hash, board, last_seen_at)
  VALUES (pairing.organization_id, pairing.environment_id, pairing.provider_id, principal_id, new_token_hash,
          nullif(left(btrim(coalesce(board_name, '')), 120), ''), now());

  -- The device is connected from now on.
  UPDATE app.provider AS device SET status = 'active', updated_at = now()
  WHERE device.organization_id = pairing.organization_id AND device.environment_id = pairing.environment_id
    AND device.id = pairing.provider_id;

  RETURN QUERY
  SELECT world.id, device.id, world.name, device.display_alias
  FROM app.provider AS device
  JOIN app.environment AS world ON world.organization_id = device.organization_id AND world.id = device.environment_id
  WHERE device.id = pairing.provider_id;
END;
$$;

-- Resolves a controller token's hash to its principal and device.
CREATE OR REPLACE FUNCTION app.resolve_controller(token_hash bytea)
RETURNS TABLE (principal_id uuid, organization_id uuid, environment_id uuid, provider_id uuid)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
  SELECT controller.service_principal_id, controller.organization_id, controller.environment_id, controller.provider_id
  FROM app.controller AS controller
  JOIN app.service_principal AS principal
    ON principal.organization_id = controller.organization_id AND principal.id = controller.service_principal_id
  JOIN app.service_principal_environment AS scope
    ON scope.service_principal_id = principal.id AND scope.environment_id = controller.environment_id
  JOIN app.provider AS device
    ON device.organization_id = controller.organization_id AND device.environment_id = controller.environment_id
   AND device.id = controller.provider_id
  JOIN app.environment AS world ON world.organization_id = controller.organization_id AND world.id = controller.environment_id
  JOIN app.organization AS org ON org.id = controller.organization_id
  WHERE octet_length(resolve_controller.token_hash) = 32
    AND controller.token_hash = resolve_controller.token_hash
    AND controller.revoked_at IS NULL
    AND principal.kind = 'environment_gateway'
    AND principal.status = 'active'
    AND device.removed_at IS NULL
    AND world.status = 'active'
    AND org.status = 'active'
$$;

REVOKE ALL ON FUNCTION app.current_controller_provider() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.pair_controller(bytea, bytea, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.resolve_controller(bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.current_controller_provider() TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.pair_controller(bytea, bytea, text) TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.resolve_controller(bytea) TO dead_reckoning_runtime;

-- Down Migration

DROP FUNCTION app.resolve_controller(bytea);
DROP FUNCTION app.pair_controller(bytea, bytea, text);
DROP TABLE app.device_inventory;
DROP TABLE app.controller;
DROP FUNCTION app.current_controller_provider();
DROP TABLE app.controller_pairing;
DELETE FROM catalog.device_model
WHERE slug IN ('something-built', 'raspberry-pi-camera', 'ds18b20', 'bme280', 'bmp280', 'dht22')
  AND NOT EXISTS (SELECT 1 FROM app.installed_device AS d WHERE d.device_model_id = catalog.device_model.id)
  AND NOT EXISTS (SELECT 1 FROM app.installed_device_part AS p WHERE p.device_model_id = catalog.device_model.id);
ALTER TABLE catalog.device_model DROP COLUMN connections;
