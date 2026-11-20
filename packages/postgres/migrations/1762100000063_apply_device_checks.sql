-- Up Migration

-- Tidy device cards (checks group): a board's or Gateway's checks mark each capability working or not
-- working when they are reported (Requirement 2.5), not only when the owner presses "Looks right".
--
-- A board runs as an environment_gateway principal, which the capability row's policies do not let write,
-- so the write is one definer function, like app.report_movement_capability_status (1762100000035).
-- The owner's "Looks right" calls the same function, so there is one rule.
--
-- No row-level security policy is created, changed or dropped, and no grant is added on a table.

CREATE FUNCTION app.apply_device_checks(target_provider_id uuid, checks jsonb, reported timestamptz)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  device app.provider%ROWTYPE;
  via_gateway boolean;
BEGIN
  SELECT * INTO device FROM app.provider WHERE id = target_provider_id AND removed_at IS NULL;
  IF NOT FOUND OR NOT (
       (app.current_controller_provider() = device.id AND app.operation_is('controller_report'))
    OR (app.interactive_role_allows(device.organization_id, ARRAY['administrator'])
        AND app.principal_has_environment_scope(device.organization_id, device.environment_id)
        AND app.operation_is('tenant_admin'))) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'only a device''s board or its owner records its checks';
  END IF;
  IF pg_catalog.jsonb_typeof(checks) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'checks are a list';
  END IF;
  SELECT d.gateway_id IS NOT NULL INTO via_gateway FROM app.installed_device AS d WHERE d.provider_id = device.id;

  -- A check that could not reach the device says nothing about the capability, so it changes nothing.
  -- A Gateway's physical action that passes records its result only: it is Available once a tried action is
  -- confirmed. One that is already Available and fails records the failure and stays Available, so one transient
  -- failure does not take a confirmed action back. A row is written only when its status or result changes, so a
  -- quiet device does not rewrite every row on every report.
  UPDATE app.provider_capability AS c
  SET observed_result = pg_catalog.left(r.result, 300), evidence_time = reported, version = c.version + 1, updated_at = pg_catalog.now()
  FROM pg_catalog.jsonb_to_recordset(checks) AS r(capability text, ok boolean, result text, reason text)
  WHERE c.provider_id = device.id AND c.organization_id = device.organization_id AND c.environment_id = device.environment_id
    AND c.name = r.capability AND c.removed_at IS NULL
    AND coalesce(r.reason, '') <> 'unreachable'
    AND coalesce(via_gateway, false) AND c.kind = 'physical_action' AND (r.ok IS TRUE OR c.status = 'available')
    AND c.observed_result IS DISTINCT FROM pg_catalog.left(r.result, 300);

  UPDATE app.provider_capability AS c
  SET status = CASE WHEN r.ok IS TRUE THEN 'available' ELSE 'unavailable' END,
      behavior_checked = 'Checked by its board when it was found',
      observed_result = pg_catalog.left(r.result, 300), evidence_time = reported, version = c.version + 1, updated_at = pg_catalog.now()
  FROM pg_catalog.jsonb_to_recordset(checks) AS r(capability text, ok boolean, result text, reason text)
  WHERE c.provider_id = device.id AND c.organization_id = device.organization_id AND c.environment_id = device.environment_id
    AND c.name = r.capability AND c.removed_at IS NULL
    AND coalesce(r.reason, '') <> 'unreachable'
    AND NOT (coalesce(via_gateway, false) AND c.kind = 'physical_action' AND (r.ok IS TRUE OR c.status = 'available'))
    AND (c.status IS DISTINCT FROM CASE WHEN r.ok IS TRUE THEN 'available' ELSE 'unavailable' END
         OR c.observed_result IS DISTINCT FROM pg_catalog.left(r.result, 300));
END;
$$;

REVOKE ALL ON FUNCTION app.apply_device_checks(uuid, jsonb, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.apply_device_checks(uuid, jsonb, timestamptz) TO dead_reckoning_runtime;

-- Down Migration

DROP FUNCTION app.apply_device_checks(uuid, jsonb, timestamptz);
