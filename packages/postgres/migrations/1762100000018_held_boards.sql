-- Up Migration

-- A board says where to reach it (its network name and login), so the device
-- card can show the exact line that opens its terminal. And a different board
-- can no longer silently replace one that is online: it is held until the
-- owner chooses on the card. The same board pairing again goes straight through.
ALTER TABLE app.controller
  ADD COLUMN host text CHECK (host IS NULL OR (length(host) BETWEEN 1 AND 64 AND host ~ '^[A-Za-z0-9][A-Za-z0-9.-]*$')),
  ADD COLUMN login text CHECK (login IS NULL OR (length(login) BETWEEN 1 AND 32 AND login ~ '^[A-Za-z0-9._-]+$')),
  ADD COLUMN held_at timestamptz;

COMMENT ON COLUMN app.controller.host IS 'The board''s network name, as it reported it when pairing (for "ssh login@host.local").';
COMMENT ON COLUMN app.controller.held_at IS
  'Set while this board waits for the owner: it paired while a different board was online. Held boards cannot report.';

DROP INDEX app.controller_active_device_idx;
CREATE UNIQUE INDEX controller_active_device_idx ON app.controller (provider_id) WHERE revoked_at IS NULL AND held_at IS NULL;
CREATE UNIQUE INDEX controller_held_device_idx ON app.controller (provider_id) WHERE revoked_at IS NULL AND held_at IS NOT NULL;

-- Only an active board, never a held one, acts for its device.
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
    AND controller.held_at IS NULL
$$;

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
    AND controller.held_at IS NULL
    AND principal.kind = 'environment_gateway'
    AND principal.status = 'active'
    AND device.removed_at IS NULL
    AND world.status = 'active'
    AND org.status = 'active'
$$;

DROP FUNCTION app.pair_controller(bytea, bytea, text);

-- Exchanges a one-time code for a controller token. A code works once and for
-- 15 minutes. The new board replaces the device's board, unless a different
-- board is online: then it is held until the owner chooses.
CREATE FUNCTION app.pair_controller(code_hash bytea, new_token_hash bytea, board_name text,
                                    board_host text DEFAULT NULL, board_login text DEFAULT NULL)
RETURNS TABLE (environment_id uuid, provider_id uuid, world_name text, device_alias text, held boolean)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  pairing app.controller_pairing%ROWTYPE;
  existing app.controller%ROWTYPE;
  principal_id uuid;
  clean_host text := nullif(left(btrim(coalesce(board_host, '')), 64), '');
  clean_login text := nullif(left(btrim(coalesce(board_login, '')), 32), '');
  hold boolean;
BEGIN
  IF octet_length(code_hash) <> 32 OR octet_length(new_token_hash) <> 32 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'that code has expired or was already used';
  END IF;
  IF clean_host IS NOT NULL AND clean_host !~ '^[A-Za-z0-9][A-Za-z0-9.-]*$' THEN clean_host := NULL; END IF;
  IF clean_login IS NOT NULL AND clean_login !~ '^[A-Za-z0-9._-]+$' THEN clean_login := NULL; END IF;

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

  SELECT * INTO existing FROM app.controller AS active
  WHERE active.provider_id = pairing.provider_id AND active.revoked_at IS NULL AND active.held_at IS NULL
  FOR UPDATE;
  -- Online means it reported in the last 12 minutes (it reports every five). A board
  -- paired before boards said their name can't be told apart, so it isn't held for.
  hold := existing.id IS NOT NULL
    AND existing.last_seen_at > now() - interval '12 minutes'
    AND existing.host IS NOT NULL
    AND lower(existing.host) IS DISTINCT FROM lower(clean_host);

  -- An earlier board still waiting is dropped; and unless this one is held, so is the current board.
  UPDATE app.service_principal AS old SET status = 'revoked', updated_at = now()
  FROM app.controller AS previous
  WHERE previous.provider_id = pairing.provider_id AND previous.revoked_at IS NULL
    AND (previous.held_at IS NOT NULL OR NOT hold)
    AND old.id = previous.service_principal_id;
  UPDATE app.controller AS previous SET revoked_at = now()
  WHERE previous.provider_id = pairing.provider_id AND previous.revoked_at IS NULL
    AND (previous.held_at IS NOT NULL OR NOT hold);

  INSERT INTO app.service_principal (organization_id, kind, token_subject)
  VALUES (pairing.organization_id, 'environment_gateway', 'controller:' || gen_random_uuid()::text)
  RETURNING id INTO principal_id;
  INSERT INTO app.service_principal_environment (organization_id, service_principal_id, environment_id)
  VALUES (pairing.organization_id, principal_id, pairing.environment_id);
  INSERT INTO app.controller (organization_id, environment_id, provider_id, service_principal_id, token_hash,
                              board, host, login, last_seen_at, held_at)
  VALUES (pairing.organization_id, pairing.environment_id, pairing.provider_id, principal_id, new_token_hash,
          nullif(left(btrim(coalesce(board_name, '')), 120), ''), clean_host, clean_login,
          CASE WHEN hold THEN NULL ELSE now() END, CASE WHEN hold THEN now() END);

  IF NOT hold THEN
    -- The device is connected from now on.
    UPDATE app.provider AS device SET status = 'active', updated_at = now()
    WHERE device.organization_id = pairing.organization_id AND device.environment_id = pairing.environment_id
      AND device.id = pairing.provider_id;
  END IF;

  RETURN QUERY
  SELECT world.id, device.id, world.name, device.display_alias, hold
  FROM app.provider AS device
  JOIN app.environment AS world ON world.organization_id = device.organization_id AND world.id = device.environment_id
  WHERE device.id = pairing.provider_id;
END;
$$;

-- Where a board stands, for a board waiting on the owner: active, held, or gone.
CREATE FUNCTION app.controller_state(token_hash bytea)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
  SELECT coalesce((
    SELECT CASE WHEN controller.revoked_at IS NOT NULL THEN 'gone'
                WHEN controller.held_at IS NOT NULL THEN 'held'
                ELSE 'active' END
    FROM app.controller AS controller
    WHERE octet_length(controller_state.token_hash) = 32 AND controller.token_hash = controller_state.token_hash
  ), 'gone')
$$;

-- The owner's choice about a held board: replace the current board with it, or keep the current one.
CREATE FUNCTION app.decide_held_controller(target_environment_id uuid, target_provider_id uuid, replace_current boolean)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  waiting app.controller%ROWTYPE;
BEGIN
  SELECT * INTO waiting FROM app.controller AS candidate
  WHERE candidate.environment_id = target_environment_id AND candidate.provider_id = target_provider_id
    AND candidate.revoked_at IS NULL AND candidate.held_at IS NOT NULL
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'no board is waiting';
  END IF;
  IF NOT (app.interactive_role_allows(waiting.organization_id, ARRAY['administrator'])
          AND app.principal_has_environment_scope(waiting.organization_id, waiting.environment_id)
          AND app.operation_is('tenant_admin')) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'only the owner chooses a device''s board';
  END IF;

  -- Whichever board loses stops working.
  UPDATE app.service_principal AS old SET status = 'revoked', updated_at = now()
  FROM app.controller AS loser
  WHERE loser.provider_id = waiting.provider_id AND loser.revoked_at IS NULL
    AND (CASE WHEN replace_current THEN loser.held_at IS NULL ELSE loser.id = waiting.id END)
    AND old.id = loser.service_principal_id;
  UPDATE app.controller AS loser SET revoked_at = now()
  WHERE loser.provider_id = waiting.provider_id AND loser.revoked_at IS NULL
    AND (CASE WHEN replace_current THEN loser.held_at IS NULL ELSE loser.id = waiting.id END);

  IF replace_current THEN
    UPDATE app.controller SET held_at = NULL, last_seen_at = now() WHERE id = waiting.id;
    UPDATE app.provider AS device SET status = 'active', updated_at = now()
    WHERE device.organization_id = waiting.organization_id AND device.environment_id = waiting.environment_id
      AND device.id = waiting.provider_id;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION app.pair_controller(bytea, bytea, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.controller_state(bytea) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.decide_held_controller(uuid, uuid, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.pair_controller(bytea, bytea, text, text, text) TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.controller_state(bytea) TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.decide_held_controller(uuid, uuid, boolean) TO dead_reckoning_runtime;

-- Down Migration

DROP FUNCTION app.decide_held_controller(uuid, uuid, boolean);
DROP FUNCTION app.controller_state(bytea);
DROP FUNCTION app.pair_controller(bytea, bytea, text, text, text);

-- Boards still waiting are dropped; everything else is as migration 16 left it.
UPDATE app.service_principal AS old SET status = 'revoked', updated_at = now()
FROM app.controller AS waiting
WHERE waiting.held_at IS NOT NULL AND waiting.revoked_at IS NULL AND old.id = waiting.service_principal_id;
UPDATE app.controller SET revoked_at = now() WHERE held_at IS NOT NULL AND revoked_at IS NULL;

DROP INDEX app.controller_held_device_idx;
DROP INDEX app.controller_active_device_idx;
CREATE UNIQUE INDEX controller_active_device_idx ON app.controller (provider_id) WHERE revoked_at IS NULL;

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

CREATE FUNCTION app.pair_controller(code_hash bytea, new_token_hash bytea, board_name text)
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

REVOKE ALL ON FUNCTION app.pair_controller(bytea, bytea, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.pair_controller(bytea, bytea, text) TO dead_reckoning_runtime;

ALTER TABLE app.controller DROP COLUMN held_at, DROP COLUMN login, DROP COLUMN host;
