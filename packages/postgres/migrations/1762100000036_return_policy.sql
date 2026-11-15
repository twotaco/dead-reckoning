-- Up Migration

-- Safe Return Home (task 8.1). The owner's request for one Body's return
-- settings, and the latest status its board reported. The board, not the
-- cloud, is the safety authority: a request is only something the board may
-- apply, and the status is only what it said. Missed-return alerts arrive as
-- Observations (local.safety.return-alert) through the existing ingest.

CREATE TABLE app.return_policy_state (
  organization_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  provider_id uuid PRIMARY KEY,
  -- The owner's latest request: only the values they chose; absent ones take the Model Default on the board.
  request_revision integer NOT NULL DEFAULT 0 CHECK (request_revision >= 0),
  last_request_id text CHECK (last_request_id IS NULL OR length(last_request_id) BETWEEN 1 AND 64),
  requested_settings jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(requested_settings) = 'object' AND octet_length(requested_settings::text) <= 2000),
  requested_at timestamptz,
  requested_by uuid,
  -- The latest status the board reported, and the request revision it had applied when it did.
  reported_revision integer CHECK (reported_revision IS NULL OR reported_revision >= 0),
  reported_status jsonb CHECK (reported_status IS NULL OR (jsonb_typeof(reported_status) = 'object'
                                                          AND octet_length(reported_status::text) <= 16000)),
  reported_at timestamptz,
  FOREIGN KEY (organization_id, environment_id, provider_id)
    REFERENCES app.installed_device (organization_id, environment_id, provider_id)
);
CREATE INDEX return_policy_state_scope_idx ON app.return_policy_state (organization_id, environment_id);

-- Writes go only through the definer functions below; the runtime role reads.
GRANT SELECT ON app.return_policy_state TO dead_reckoning_runtime;
ALTER TABLE app.return_policy_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.return_policy_state FORCE ROW LEVEL SECURITY;

-- Members see a Body's return settings and status; a board sees only its own device's.
CREATE POLICY return_policy_state_select ON app.return_policy_state
  FOR SELECT TO dead_reckoning_runtime
  USING (
    app.principal_has_environment_scope(organization_id, environment_id)
    AND (
      app.current_principal_type() = 'interactive_user'
      OR provider_id = app.current_controller_provider()
    )
  );

-- The owner saves the values they chose. The application has already checked
-- them against the registry; a repeat of the last request ID changes nothing.
-- Returns the request revision.
CREATE FUNCTION app.request_return_policy(target_environment_id uuid, target_provider_id uuid, request_id text,
                                          selected jsonb)
RETURNS integer
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  device app.provider%ROWTYPE;
  previous app.return_policy_state%ROWTYPE;
  revision integer;
BEGIN
  SELECT * INTO device FROM app.provider
  WHERE environment_id = target_environment_id AND id = target_provider_id AND removed_at IS NULL;
  IF NOT FOUND OR NOT (app.interactive_role_allows(device.organization_id, ARRAY['administrator'])
                       AND app.principal_has_environment_scope(device.organization_id, device.environment_id)
                       AND app.operation_is('tenant_admin')) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'only the owner changes a device''s return settings';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app.installed_device WHERE provider_id = device.id) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'that is not an installed device';
  END IF;
  IF request_id IS NULL OR length(request_id) = 0 OR length(request_id) > 64
     OR jsonb_typeof(selected) IS DISTINCT FROM 'object' OR octet_length(selected::text) > 2000 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'that is not a return settings request';
  END IF;
  SELECT * INTO previous FROM app.return_policy_state WHERE provider_id = device.id FOR UPDATE;
  IF FOUND AND previous.last_request_id = request_id THEN
    RETURN previous.request_revision;
  END IF;
  INSERT INTO app.return_policy_state AS s
    (organization_id, environment_id, provider_id, request_revision, last_request_id, requested_settings,
     requested_at, requested_by)
  VALUES (device.organization_id, device.environment_id, device.id, 1, request_id, selected, now(),
          app.context_uuid('app.principal_id'))
  ON CONFLICT (provider_id) DO UPDATE SET
    request_revision = s.request_revision + 1,
    last_request_id = EXCLUDED.last_request_id,
    requested_settings = EXCLUDED.requested_settings,
    requested_at = now(),
    requested_by = EXCLUDED.requested_by
  RETURNING s.request_revision INTO revision;
  RETURN revision;
END;
$$;

-- The board reports its status for its own device, and no other. It may not
-- claim a revision the owner never asked for.
CREATE FUNCTION app.report_return_policy_status(reported_revision integer, status jsonb)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  device_id uuid := app.current_controller_provider();
  device app.installed_device%ROWTYPE;
  current_revision integer;
BEGIN
  IF device_id IS NULL OR NOT app.operation_is('controller_report') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'only a device''s board reports its return status';
  END IF;
  IF reported_revision IS NULL OR reported_revision < 0
     OR jsonb_typeof(status) IS DISTINCT FROM 'object' OR octet_length(status::text) > 16000 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'that is not a return status report';
  END IF;
  SELECT * INTO device FROM app.installed_device WHERE provider_id = device_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'this board has no installed device';
  END IF;
  SELECT request_revision INTO current_revision FROM app.return_policy_state WHERE provider_id = device_id FOR UPDATE;
  IF reported_revision > coalesce(current_revision, 0) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'that revision was never requested';
  END IF;
  INSERT INTO app.return_policy_state AS s
    (organization_id, environment_id, provider_id, reported_revision, reported_status, reported_at)
  VALUES (device.organization_id, device.environment_id, device_id, reported_revision, status, now())
  ON CONFLICT (provider_id) DO UPDATE SET
    reported_revision = EXCLUDED.reported_revision,
    reported_status = EXCLUDED.reported_status,
    reported_at = now();
END;
$$;

REVOKE ALL ON FUNCTION app.request_return_policy(uuid, uuid, text, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.report_return_policy_status(integer, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.request_return_policy(uuid, uuid, text, jsonb) TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.report_return_policy_status(integer, jsonb) TO dead_reckoning_runtime;

-- Down Migration

DROP FUNCTION app.report_return_policy_status(integer, jsonb);
DROP FUNCTION app.request_return_policy(uuid, uuid, text, jsonb);
DROP TABLE app.return_policy_state;
