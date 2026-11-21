-- Up Migration

-- Device cards at a glance (database group): one Use_State for a capability, In use, Not using or Not on this
-- device, set by one owner-only function, and the checks skip a capability that is Not on this device.
--
-- Read before writing this (none of it is dropped, and no table or column is added):
--   app.set_capability_switch(uuid, uuid, text, boolean)  1762100000057  (the owner-only check, the wording of the
--                                                                           errors and the expiry of waiting actions
--                                                                           app.set_capability_use copies)
--   app.set_capability_hidden(uuid, uuid, text, boolean)  1762100000062  (the hidden_by_owner column it writes; the
--                                                                           function stays, unused by the card)
--   app.apply_device_checks(uuid, jsonb, timestamptz)     1762100000063  (the last form; replaced below as a copy
--                                                                           that skips a hidden capability)
-- The Channel's and the episodes' filters on hidden_by_owner (channel-repository.ts, episode-repository.ts) are
-- changed in the same group, in code, not here.
--
-- The three states are two existing columns:
--   In use              owner_enabled true,  hidden_by_owner false
--   Not using           owner_enabled false, hidden_by_owner false
--   Not on this device  owner_enabled false, hidden_by_owner true
--
-- No row-level security policy is created, changed or dropped, and no grant is added on a table.

CREATE FUNCTION app.set_capability_use(target_environment_id uuid, target_provider_id uuid,
                                       capability_name text, use text)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  device app.provider%ROWTYPE;
  changed_id uuid;
BEGIN
  SELECT * INTO device FROM app.provider
  WHERE environment_id = target_environment_id AND id = target_provider_id AND removed_at IS NULL;
  IF NOT FOUND OR NOT (app.interactive_role_allows(device.organization_id, ARRAY['administrator'])
                       AND app.principal_has_environment_scope(device.organization_id, device.environment_id)
                       AND app.operation_is('action_approval')) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'only the owner sets how a device''s capabilities are used';
  END IF;
  IF use IS NULL OR use NOT IN ('in_use', 'not_using', 'not_on_device') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'a capability is in use, not using or not on this device';
  END IF;
  UPDATE app.provider_capability AS c
  SET owner_enabled = (use = 'in_use'), hidden_by_owner = (use = 'not_on_device'),
      updated_at = now(), version = c.version + 1
  WHERE c.organization_id = device.organization_id AND c.environment_id = device.environment_id
    AND c.provider_id = device.id AND c.name = capability_name AND c.removed_at IS NULL
  RETURNING c.id INTO changed_id;
  IF changed_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'this device has no capability by that name';
  END IF;
  IF use <> 'in_use' THEN
    UPDATE app.action_record SET approval_status = 'expired', finished_at = now(), updated_at = now(),
           blocked_reason = 'the owner stopped using it', version = version + 1
    WHERE provider_id = device.id AND capability_id = changed_id AND finished_at IS NULL
      AND command_status = 'not_claimed' AND approval_status IN ('pending', 'approved');
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION app.set_capability_use(uuid, uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_capability_use(uuid, uuid, text, text) TO dead_reckoning_runtime;

-- A capability that is Not on this device is not checked: a Check_Round that names it changes nothing on it.
-- This is the 1762100000063 function with `AND NOT c.hidden_by_owner` on each of its two updates, and nothing else.
CREATE OR REPLACE FUNCTION app.apply_device_checks(target_provider_id uuid, checks jsonb, reported timestamptz)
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
    AND c.name = r.capability AND c.removed_at IS NULL AND NOT c.hidden_by_owner
    AND coalesce(r.reason, '') <> 'unreachable'
    AND coalesce(via_gateway, false) AND c.kind = 'physical_action' AND (r.ok IS TRUE OR c.status = 'available')
    AND c.observed_result IS DISTINCT FROM pg_catalog.left(r.result, 300);

  UPDATE app.provider_capability AS c
  SET status = CASE WHEN r.ok IS TRUE THEN 'available' ELSE 'unavailable' END,
      behavior_checked = 'Checked by its board when it was found',
      observed_result = pg_catalog.left(r.result, 300), evidence_time = reported, version = c.version + 1, updated_at = pg_catalog.now()
  FROM pg_catalog.jsonb_to_recordset(checks) AS r(capability text, ok boolean, result text, reason text)
  WHERE c.provider_id = device.id AND c.organization_id = device.organization_id AND c.environment_id = device.environment_id
    AND c.name = r.capability AND c.removed_at IS NULL AND NOT c.hidden_by_owner
    AND coalesce(r.reason, '') <> 'unreachable'
    AND NOT (coalesce(via_gateway, false) AND c.kind = 'physical_action' AND (r.ok IS TRUE OR c.status = 'available'))
    AND (c.status IS DISTINCT FROM CASE WHEN r.ok IS TRUE THEN 'available' ELSE 'unavailable' END
         OR c.observed_result IS DISTINCT FROM pg_catalog.left(r.result, 300));
END;
$$;

-- Down Migration

DROP FUNCTION app.set_capability_use(uuid, uuid, text, text);

-- Restores app.apply_device_checks exactly as 1762100000063 has it.
CREATE OR REPLACE FUNCTION app.apply_device_checks(target_provider_id uuid, checks jsonb, reported timestamptz)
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
