-- Up Migration

-- A Gateway is a computer in a World's home that reaches devices which cannot
-- reach Animates themselves, and speaks for them. It is not a device, a Body or
-- a Mate: it has no row in app.provider. It is separate from a Controller (the
-- board inside one device), whose tables and pairing are untouched here.

-- ── Connection protocols ────────────────────────────────────────────────────
-- What a Gateway's code can speak. A row ships in the same migration as the
-- driver that speaks it, so the runtime role can only read them. No household
-- values live here.
CREATE TABLE catalog.connection_protocol (
  slug text PRIMARY KEY CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  version integer NOT NULL CHECK (version >= 1),
  name text NOT NULL CHECK (btrim(name) <> ''),
  summary text NOT NULL CHECK (btrim(summary) <> ''),
  features jsonb NOT NULL CHECK (jsonb_typeof(features) = 'object'),
  connection_fields jsonb NOT NULL CHECK (jsonb_typeof(connection_fields) = 'object'),
  settings jsonb NOT NULL CHECK (jsonb_typeof(settings) = 'object')
);

COMMENT ON TABLE catalog.connection_protocol IS
  'Ways a Gateway can reach a kind of device. features: {name: {kind: reading|event|action, picture?, summary}}. connection_fields: {name: {label, required?, secret?, default?}}. settings: {name: {label, unit, min, max, default}}. Added only by a migration that ships the driver.';

GRANT SELECT ON catalog.connection_protocol TO dead_reckoning_runtime;

INSERT INTO catalog.connection_protocol (slug, version, name, summary, features, connection_fields, settings) VALUES (
  'rtsp-onvif', 1,
  'Network camera (RTSP stream and ONVIF events)',
  'A camera on the home network: stills from its local stream and motion events from its local control protocol.',
  $$ {
    "still": {"kind": "reading", "picture": true, "summary": "A still picture from the camera's stream."},
    "motion": {"kind": "event", "picture": true, "summary": "The camera's own motion detection, with a picture of the moment."},
    "pan-tilt": {"kind": "action", "summary": "Pan and tilt the camera. Declared so models can say they have it; this version has no code for it."}
  } $$::jsonb,
  $$ {
    "address": {"label": "Camera address", "required": true},
    "username": {"label": "Camera account", "required": true},
    "password": {"label": "Camera password", "required": true, "secret": true},
    "eventPort": {"label": "Event port", "default": 80},
    "streamPort": {"label": "Stream port", "default": 554},
    "streamPath": {"label": "Stream path", "default": "stream1"}
  } $$::jsonb,
  $$ {
    "stillMinutes": {"label": "Minutes between routine stills", "unit": "minutes", "min": 5, "max": 1440, "default": 30},
    "episodeGapSeconds": {"label": "Seconds without motion that end an episode", "unit": "seconds", "min": 10, "max": 600, "default": 60}
  } $$::jsonb
);

-- ── The registry check on ways to connect through a Gateway ─────────────────
-- A way to connect may say what reaches it: {"reachedBy": ["board" | "gateway"]}.
-- One reached by a gateway names a protocol, maps that protocol's features to
-- the model's own capabilities of the same kind, and may override defaults.
-- Ways without reachedBy are not looked at.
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

CREATE TRIGGER device_model_gateway_ways
  BEFORE INSERT OR UPDATE OF connections, capability_definitions ON catalog.device_model
  FOR EACH ROW EXECUTE FUNCTION catalog.check_gateway_ways();

-- The camera model's Wi-Fi way to connect is the only registry entry changed:
-- it is reached through a gateway, with its feature map and its own defaults.
-- It has no "match", so the recognition rules a board receives do not change.
UPDATE catalog.device_model SET connections = (
  SELECT jsonb_agg(
    CASE WHEN c.value->>'via' = 'wifi' THEN $$ {
      "via": "wifi", "reachedBy": ["gateway"], "protocol": "rtsp-onvif",
      "summary": "Over Wi-Fi, through a gateway at home.",
      "features": {"still": "rtsp.frame-observation", "motion": "onvif.event-observation", "pan-tilt": "onvif.ptz-control"},
      "defaults": {"eventPort": 2020, "streamPath": "stream2"}
    } $$::jsonb ELSE c.value END ORDER BY c.position)
  FROM jsonb_array_elements(catalog.device_model.connections) WITH ORDINALITY AS c(value, position)
) WHERE slug = 'tplink-tapo-c520ws';

-- ── Gateways ────────────────────────────────────────────────────────────────
CREATE TABLE app.gateway (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 60),
  service_principal_id uuid NOT NULL,
  token_hash bytea UNIQUE CHECK (token_hash IS NULL OR octet_length(token_hash) = 32),
  computer text CHECK (computer IS NULL OR char_length(computer) <= 120),
  speaks jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(speaks) = 'array'),
  last_seen_at timestamptz,
  removed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, environment_id) REFERENCES app.environment (organization_id, id),
  FOREIGN KEY (organization_id, service_principal_id) REFERENCES app.service_principal (organization_id, id),
  UNIQUE (organization_id, environment_id, id)
);
CREATE UNIQUE INDEX gateway_name_idx ON app.gateway (environment_id, lower(name)) WHERE removed_at IS NULL;

COMMENT ON COLUMN app.gateway.token_hash IS
  'SHA-256 of the gateway token, null until paired and after removal. The token itself is only ever on the Gateway.';

CREATE TABLE app.gateway_pairing (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  gateway_id uuid NOT NULL,
  code_hash bytea NOT NULL UNIQUE CHECK (octet_length(code_hash) = 32),
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, environment_id, gateway_id)
    REFERENCES app.gateway (organization_id, environment_id, id)
);

-- The Gateway that reaches a device, if any. Same organization and World.
ALTER TABLE app.installed_device ADD COLUMN gateway_id uuid;
ALTER TABLE app.installed_device
  ADD FOREIGN KEY (organization_id, environment_id, gateway_id)
    REFERENCES app.gateway (organization_id, environment_id, id);
CREATE INDEX installed_device_gateway_idx ON app.installed_device (gateway_id) WHERE gateway_id IS NOT NULL;

ALTER TABLE app.gateway ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.gateway FORCE ROW LEVEL SECURITY;
ALTER TABLE app.gateway_pairing ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.gateway_pairing FORCE ROW LEVEL SECURITY;

-- Members read their World's Gateways, never the token hash. All writes go
-- through the definer functions below. Pairing codes are never readable.
GRANT SELECT (id, organization_id, environment_id, name, computer, speaks, last_seen_at, removed_at, created_at)
  ON app.gateway TO dead_reckoning_runtime;
CREATE POLICY gateway_select ON app.gateway
  FOR SELECT TO dead_reckoning_runtime
  USING (
    app.current_principal_type() = 'interactive_user'
    AND app.principal_has_environment_scope(organization_id, environment_id)
  );

-- ── One way in ──────────────────────────────────────────────────────────────
-- A device is reached by its own Controller or through one Gateway, never both.
CREATE OR REPLACE FUNCTION app.refuse_two_ways_in()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
BEGIN
  IF TG_TABLE_NAME = 'installed_device' THEN
    IF NOT EXISTS (SELECT 1 FROM app.gateway AS g WHERE g.id = NEW.gateway_id AND g.removed_at IS NULL) THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'that gateway does not exist or was removed';
    END IF;
    IF EXISTS (SELECT 1 FROM app.controller AS c WHERE c.provider_id = NEW.provider_id AND c.revoked_at IS NULL) THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'that device has a controller, so a gateway cannot also reach it';
    END IF;
  ELSIF EXISTS (SELECT 1 FROM app.installed_device AS d WHERE d.provider_id = NEW.provider_id AND d.gateway_id IS NOT NULL) THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'that device is reached through a gateway, so it cannot have a controller';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER installed_device_one_way_in
  BEFORE INSERT OR UPDATE OF gateway_id ON app.installed_device
  FOR EACH ROW WHEN (NEW.gateway_id IS NOT NULL) EXECUTE FUNCTION app.refuse_two_ways_in();
CREATE TRIGGER controller_one_way_in
  BEFORE INSERT ON app.controller
  FOR EACH ROW EXECUTE FUNCTION app.refuse_two_ways_in();
CREATE TRIGGER controller_pairing_one_way_in
  BEFORE INSERT ON app.controller_pairing
  FOR EACH ROW EXECUTE FUNCTION app.refuse_two_ways_in();

-- ── What a Gateway may speak for ────────────────────────────────────────────
-- app.current_controller_provider() names the one device the current reporter
-- may speak for. A Controller: its own device, as before. A Gateway: the device
-- its request names in app.device_id, only while that device is assigned to it.
CREATE OR REPLACE FUNCTION app.current_controller_provider()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
  SELECT coalesce(
    (
      SELECT controller.provider_id
      FROM app.controller AS controller
      WHERE app.current_principal_type() = 'environment_gateway'
        AND controller.service_principal_id = app.context_uuid('app.principal_id')
        AND controller.revoked_at IS NULL
    ),
    (
      SELECT device.provider_id
      FROM app.gateway AS gateway
      JOIN app.installed_device AS device
        ON device.organization_id = gateway.organization_id
       AND device.environment_id = gateway.environment_id
       AND device.gateway_id = gateway.id
      JOIN app.provider AS provider
        ON provider.organization_id = device.organization_id
       AND provider.environment_id = device.environment_id
       AND provider.id = device.provider_id
      WHERE app.current_principal_type() = 'environment_gateway'
        AND gateway.service_principal_id = app.context_uuid('app.principal_id')
        AND gateway.removed_at IS NULL
        AND provider.removed_at IS NULL
        AND device.provider_id = app.context_uuid('app.device_id')
    )
  )
$$;

COMMENT ON FUNCTION app.current_controller_provider() IS
  'The one device the current reporter may speak for: a Controller''s own device, or the device a Gateway''s request names in app.device_id while it is assigned to that Gateway.';

-- validate_runtime_context as migration 26 left it, plus: app.device_id is
-- accepted only from a Gateway, and only for a device assigned to it.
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

REVOKE ALL ON FUNCTION app.validate_runtime_context() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.validate_runtime_context() TO dead_reckoning_runtime;

-- ── Owner functions ─────────────────────────────────────────────────────────
-- The caller must be an administrator of the World, under tenant_admin.
CREATE OR REPLACE FUNCTION app.assert_gateway_owner(target_environment_id uuid)
RETURNS uuid
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  context_organization uuid := app.context_uuid('app.organization_id');
BEGIN
  IF app.current_principal_type() IS DISTINCT FROM 'interactive_user'
    OR context_organization IS NULL
    OR target_environment_id IS NULL
    OR NOT app.interactive_role_allows(context_organization, ARRAY['administrator'])
    OR NOT app.principal_has_environment_scope(context_organization, target_environment_id)
    OR NOT app.operation_is('tenant_admin')
  THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'only a World owner can manage its gateways';
  END IF;
  RETURN context_organization;
END;
$$;

CREATE OR REPLACE FUNCTION app.add_gateway(
  target_environment_id uuid, gateway_name text, new_code_hash bytea, code_expires_at timestamptz
)
RETURNS uuid
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  owner_organization uuid := app.assert_gateway_owner(target_environment_id);
  clean_name text := pg_catalog.btrim(coalesce(gateway_name, ''));
  new_id uuid := gen_random_uuid();
  principal_id uuid;
BEGIN
  IF pg_catalog.char_length(clean_name) NOT BETWEEN 1 AND 60 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'a gateway needs a name of up to 60 characters';
  END IF;
  IF pg_catalog.octet_length(new_code_hash) <> 32 OR code_expires_at IS NULL
    OR code_expires_at <= now() OR code_expires_at > now() + interval '1 hour'
  THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'a pairing code must expire within the hour';
  END IF;

  INSERT INTO app.service_principal (organization_id, kind, token_subject)
  VALUES (owner_organization, 'environment_gateway', 'gateway:' || new_id::text)
  RETURNING id INTO principal_id;
  INSERT INTO app.service_principal_environment (organization_id, service_principal_id, environment_id)
  VALUES (owner_organization, principal_id, target_environment_id);
  INSERT INTO app.gateway (id, organization_id, environment_id, name, service_principal_id)
  VALUES (new_id, owner_organization, target_environment_id, clean_name, principal_id);
  INSERT INTO app.gateway_pairing (organization_id, environment_id, gateway_id, code_hash, expires_at)
  VALUES (owner_organization, target_environment_id, new_id, new_code_hash, code_expires_at);
  RETURN new_id;
END;
$$;

CREATE OR REPLACE FUNCTION app.rename_gateway(target_gateway_id uuid, gateway_name text)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  target app.gateway%ROWTYPE;
  clean_name text := pg_catalog.btrim(coalesce(gateway_name, ''));
BEGIN
  SELECT g.* INTO target FROM app.gateway AS g
  WHERE g.id = target_gateway_id AND g.organization_id = app.context_uuid('app.organization_id') AND g.removed_at IS NULL
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'that gateway does not exist';
  END IF;
  PERFORM app.assert_gateway_owner(target.environment_id);
  IF pg_catalog.char_length(clean_name) NOT BETWEEN 1 AND 60 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'a gateway needs a name of up to 60 characters';
  END IF;
  UPDATE app.gateway AS g SET name = clean_name WHERE g.id = target.id;
END;
$$;

-- A new code for an existing Gateway. Its current token keeps working until
-- the new pairing replaces it. Earlier unused codes stop working.
CREATE OR REPLACE FUNCTION app.reconnect_gateway(target_gateway_id uuid, new_code_hash bytea, code_expires_at timestamptz)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  target app.gateway%ROWTYPE;
BEGIN
  SELECT g.* INTO target FROM app.gateway AS g
  WHERE g.id = target_gateway_id AND g.organization_id = app.context_uuid('app.organization_id') AND g.removed_at IS NULL
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'that gateway does not exist';
  END IF;
  PERFORM app.assert_gateway_owner(target.environment_id);
  IF pg_catalog.octet_length(new_code_hash) <> 32 OR code_expires_at IS NULL
    OR code_expires_at <= now() OR code_expires_at > now() + interval '1 hour'
  THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'a pairing code must expire within the hour';
  END IF;
  DELETE FROM app.gateway_pairing AS p WHERE p.gateway_id = target.id AND p.used_at IS NULL;
  INSERT INTO app.gateway_pairing (organization_id, environment_id, gateway_id, code_hash, expires_at)
  VALUES (target.organization_id, target.environment_id, target.id, new_code_hash, code_expires_at);
END;
$$;

-- Removing a Gateway stops its token at once and leaves its devices reached by
-- nothing. The row stays, so history can still say which gateway it was.
CREATE OR REPLACE FUNCTION app.remove_gateway(target_gateway_id uuid)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  target app.gateway%ROWTYPE;
BEGIN
  SELECT g.* INTO target FROM app.gateway AS g
  WHERE g.id = target_gateway_id AND g.organization_id = app.context_uuid('app.organization_id') AND g.removed_at IS NULL
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'that gateway does not exist';
  END IF;
  PERFORM app.assert_gateway_owner(target.environment_id);
  UPDATE app.installed_device AS d SET gateway_id = NULL, updated_at = now() WHERE d.gateway_id = target.id;
  DELETE FROM app.gateway_pairing AS p WHERE p.gateway_id = target.id AND p.used_at IS NULL;
  UPDATE app.service_principal AS sp SET status = 'revoked', updated_at = now()
  WHERE sp.organization_id = target.organization_id AND sp.id = target.service_principal_id;
  UPDATE app.gateway AS g SET removed_at = now(), token_hash = NULL WHERE g.id = target.id;
END;
$$;

-- ── Pairing and token resolution ────────────────────────────────────────────
-- Exchanges a one-time code for a gateway token. The caller has no session yet,
-- so this runs as definer and takes only hashes. A code works once. Pairing
-- replaces the Gateway's previous token.
CREATE OR REPLACE FUNCTION app.pair_gateway(code_digest bytea, token_digest bytea, computer_name text, protocols jsonb)
RETURNS TABLE (environment_id uuid, gateway_id uuid, world_name text, gateway_name text)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
#variable_conflict use_column
DECLARE
  pairing app.gateway_pairing%ROWTYPE;
BEGIN
  IF octet_length(code_digest) <> 32 OR octet_length(token_digest) <> 32 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'that code has expired or was already used';
  END IF;
  IF protocols IS NULL OR jsonb_typeof(protocols) <> 'array' OR jsonb_array_length(protocols) > 50 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'protocols must be a short list';
  END IF;

  SELECT c.* INTO pairing FROM app.gateway_pairing AS c
  WHERE c.code_hash = code_digest AND c.used_at IS NULL AND c.expires_at > now()
  FOR UPDATE;
  IF NOT FOUND OR NOT EXISTS (
    SELECT 1 FROM app.gateway AS g
    JOIN app.environment AS w ON w.organization_id = g.organization_id AND w.id = g.environment_id
    JOIN app.organization AS o ON o.id = g.organization_id
    WHERE g.id = pairing.gateway_id AND g.removed_at IS NULL AND w.status = 'active' AND o.status = 'active'
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'that code has expired or was already used';
  END IF;

  UPDATE app.gateway_pairing AS c SET used_at = now() WHERE c.id = pairing.id;
  UPDATE app.gateway AS g SET
    token_hash = token_digest,
    computer = nullif(left(btrim(coalesce(computer_name, '')), 120), ''),
    speaks = protocols,
    last_seen_at = now()
  WHERE g.id = pairing.gateway_id;

  RETURN QUERY
  SELECT w.id, g.id, w.name, g.name
  FROM app.gateway AS g
  JOIN app.environment AS w ON w.organization_id = g.organization_id AND w.id = g.environment_id
  WHERE g.id = pairing.gateway_id;
END;
$$;

-- Resolves a gateway token's hash to its principal, with no device.
CREATE OR REPLACE FUNCTION app.resolve_gateway(token_digest bytea)
RETURNS TABLE (principal_id uuid, organization_id uuid, environment_id uuid, gateway_id uuid)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
  SELECT g.service_principal_id, g.organization_id, g.environment_id, g.id
  FROM app.gateway AS g
  JOIN app.service_principal AS principal
    ON principal.organization_id = g.organization_id AND principal.id = g.service_principal_id
  JOIN app.service_principal_environment AS scope
    ON scope.service_principal_id = principal.id AND scope.environment_id = g.environment_id
  JOIN app.environment AS world ON world.organization_id = g.organization_id AND world.id = g.environment_id
  JOIN app.organization AS org ON org.id = g.organization_id
  WHERE octet_length(token_digest) = 32
    AND g.token_hash = token_digest
    AND g.removed_at IS NULL
    AND principal.kind = 'environment_gateway'
    AND principal.status = 'active'
    AND world.status = 'active'
    AND org.status = 'active'
$$;

-- Resolves a gateway token and one device it reaches. Returns a row only when
-- the token is current, the Gateway is not removed, and the device is in the
-- same World, not removed, and assigned to this Gateway.
CREATE OR REPLACE FUNCTION app.resolve_gateway_device(token_digest bytea, target_device_id uuid)
RETURNS TABLE (principal_id uuid, organization_id uuid, environment_id uuid, provider_id uuid)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
  SELECT resolved.principal_id, resolved.organization_id, resolved.environment_id, device.provider_id
  FROM app.resolve_gateway(token_digest) AS resolved
  JOIN app.installed_device AS device
    ON device.organization_id = resolved.organization_id
   AND device.environment_id = resolved.environment_id
   AND device.gateway_id = resolved.gateway_id
  JOIN app.provider AS provider
    ON provider.organization_id = device.organization_id
   AND provider.environment_id = device.environment_id
   AND provider.id = device.provider_id
  WHERE device.provider_id = target_device_id
    AND provider.removed_at IS NULL
$$;

REVOKE ALL ON FUNCTION catalog.check_gateway_ways() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.refuse_two_ways_in() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.assert_gateway_owner(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.add_gateway(uuid, text, bytea, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.rename_gateway(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.reconnect_gateway(uuid, bytea, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.remove_gateway(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.pair_gateway(bytea, bytea, text, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.resolve_gateway(bytea) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.resolve_gateway_device(bytea, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.add_gateway(uuid, text, bytea, timestamptz) TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.rename_gateway(uuid, text) TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.reconnect_gateway(uuid, bytea, timestamptz) TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.remove_gateway(uuid) TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.pair_gateway(bytea, bytea, text, jsonb) TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.resolve_gateway(bytea) TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.resolve_gateway_device(bytea, uuid) TO dead_reckoning_runtime;

-- Down Migration

-- Restore app.validate_runtime_context() from migration 1762100000026 before
-- running this, then:
DROP FUNCTION app.resolve_gateway_device(bytea, uuid);
DROP FUNCTION app.resolve_gateway(bytea);
DROP FUNCTION app.pair_gateway(bytea, bytea, text, jsonb);
DROP FUNCTION app.remove_gateway(uuid);
DROP FUNCTION app.reconnect_gateway(uuid, bytea, timestamptz);
DROP FUNCTION app.rename_gateway(uuid, text);
DROP FUNCTION app.add_gateway(uuid, text, bytea, timestamptz);
DROP FUNCTION app.assert_gateway_owner(uuid);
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
DROP TRIGGER controller_pairing_one_way_in ON app.controller_pairing;
DROP TRIGGER controller_one_way_in ON app.controller;
DROP TRIGGER installed_device_one_way_in ON app.installed_device;
DROP FUNCTION app.refuse_two_ways_in();
ALTER TABLE app.installed_device DROP COLUMN gateway_id;
DROP TABLE app.gateway_pairing;
DROP TABLE app.gateway;
UPDATE catalog.device_model SET connections = $$[
  {"via":"wifi","protocol":"rtsp-onvif","summary":"Over Wi-Fi, through the World's gateway."}
]$$::jsonb WHERE slug = 'tplink-tapo-c520ws';
DROP TRIGGER device_model_gateway_ways ON catalog.device_model;
DROP FUNCTION catalog.check_gateway_ways();
DROP TABLE catalog.connection_protocol;
