-- Up Migration

-- Steer gateway cameras, Requirement 12: testing a camera starts with a picture.
--
-- After the first live try on 23 November 2026, the owner could test a newly plugged-in camera with nothing for 30
-- minutes: a Look needs a Saved_View, a view needs a still, and Free_Look needs its switch and an Owner_Range even for
-- the owner. This migration:
--   * gives the `rtsp-onvif` protocol a `take-picture` action feature, and the C520WS and C200 entries the capability
--     `rtsp.take-picture` with the shared `take-picture` verb boards already use (no settings, returns a picture),
--     backfilled on installed cameras as unverified and On;
--   * makes the owner's own Try it its own approval for an action with a setting the owner limits by range (free look):
--     its switch does not refuse it, and the limited setting is held only to the entry's own range. The switch and the
--     Owner_Range keep limiting every action a Mate proposes, and every other action keeps its switch.
--
-- Functions replaced, each an exact copy of its latest form with only the lines marked "changed":
--   app.claim_device_action()        1762100000072  (the range check closes only Mate actions)
--   app.claim_device_action(text)    1762100000075  (the same)
--   app.try_device_action(...)       1762100000074  (no Control_Switch refusal for an action the owner limits by range)
--   app.resolve_device_settings()    1762100000072  (the owner's try: registry default in the entry's range, no range refusal)

UPDATE catalog.connection_protocol SET
  features = features
    || $${"take-picture": {"kind": "action", "summary": "Take one still from the camera when asked and send it."}}$$::jsonb
WHERE slug = 'rtsp-onvif';

UPDATE catalog.device_model SET
  capability_definitions = capability_definitions || $$[{"name":"rtsp.take-picture","kind":"physical_action","verbs":["sees"],"summary":"Take a picture now.",
   "action":{"label":"take a picture","does":"Takes one still from the camera when asked and sends it.",
             "do":"take-picture","settings":{},"returns":"picture","within":30}}]$$::jsonb,
  connections = jsonb_set(connections, '{0,features,take-picture}', '"rtsp.take-picture"'::jsonb),
  updated_at = now()
WHERE slug IN ('tplink-tapo-c520ws', 'tplink-tapo-c200')
  AND NOT capability_definitions @> '[{"name":"rtsp.take-picture"}]'::jsonb;

-- backfill: begin
-- Installed C520WS and C200 cameras get the picture action, unverified until tried, and On.
INSERT INTO app.provider_capability (organization_id, environment_id, provider_id, name, kind, status, owner_enabled)
SELECT d.organization_id, d.environment_id, d.provider_id, 'rtsp.take-picture', 'physical_action', 'unverified', true
FROM app.installed_device AS d
JOIN app.provider AS p ON p.organization_id = d.organization_id AND p.environment_id = d.environment_id
                      AND p.id = d.provider_id AND p.removed_at IS NULL
JOIN catalog.device_model AS camera ON camera.slug IN ('tplink-tapo-c520ws', 'tplink-tapo-c200')
WHERE d.device_model_id = camera.id
   OR EXISTS (SELECT 1 FROM app.installed_device_part AS part
              WHERE part.provider_id = d.provider_id AND part.device_model_id = camera.id)
ON CONFLICT (organization_id, environment_id, provider_id, name) DO UPDATE
  SET removed_at = NULL, status = 'unverified', owner_enabled = true, updated_at = now()
  WHERE app.provider_capability.removed_at IS NOT NULL;
-- backfill: end

-- ── The owner's Try it is its own approval ────────────────────────────────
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
  -- changed: for an action with a setting the owner limits by range, the owner's own Try it is its own approval,
  -- and its switch and range limit Mates (Steer gateway cameras, Requirement 12.6). Every other action keeps its switch.
  IF NOT capability.owner_enabled AND NOT EXISTS (
       SELECT 1 FROM jsonb_each(CASE WHEN jsonb_typeof(app.device_definition(device.id, capability_name)->'action'->'settings') = 'object'
                                     THEN app.device_definition(device.id, capability_name)->'action'->'settings' ELSE '{}'::jsonb END) AS s(key, value)
       WHERE s.value->'ownerRange' = 'true'::jsonb) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'that action is switched off';
  END IF;
  homeward := bounded->>'action' = 'dock';
  -- A line is said aloud only when its Mate says it in the Channel; Check now plays the speaker's test sound.
  IF bounded->>'action' = 'speak' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'a line is said aloud only when its Mate says it; Check now tests the speaker';
  END IF;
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
  WHERE provider_id = device.id AND finished_at IS NULL AND command_status = 'not_claimed'
    AND coalesce(command->>'action', '') <> 'speak';
  -- Going home may cut a running action short; anything else waits for it.
  IF EXISTS (SELECT 1 FROM app.action_record WHERE provider_id = device.id AND finished_at IS NULL
             AND coalesce(command->>'action', '') <> 'speak'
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
      amount := CASE WHEN NEW.requested_by = 'owner'
                     THEN app.owner_range_default(setting.spec, (setting.spec->>'min')::numeric, (setting.spec->>'max')::numeric)
                     WHEN FOUND THEN app.owner_range_default(setting.spec, bounds.smallest, bounds.largest) END;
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

-- ── The claim's range check closes only Mate actions ───────────────────────
CREATE OR REPLACE FUNCTION app.claim_device_action()
RETURNS TABLE (action_id uuid, claim_id uuid, command jsonb, requested_by text, mate_name text,
               approved_command_json text, approved_command_sha256 text)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  device_id uuid := app.current_controller_provider();
  claimed app.action_record%ROWTYPE;
BEGIN
  IF device_id IS NULL OR NOT app.operation_is('action_claim') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'only a device''s board claims its actions';
  END IF;
  UPDATE app.action_record SET approval_status = 'expired', finished_at = now(), updated_at = now(),
         blocked_reason = CASE WHEN approval_status = 'pending' THEN 'nobody answered in time'
                               ELSE 'the board didn''t pick it up in time' END,
         version = version + 1
  WHERE provider_id = device_id AND finished_at IS NULL AND command_status = 'not_claimed' AND expires_at <= now();
  -- Taken but never reported, long past the longest action (a run, then home, is
  -- about six minutes): the board lost it, perhaps restarting mid-action. Close it
  -- as inconclusive so the device isn't busy forever.
  UPDATE app.action_record SET command_status = 'uncertain', outcome = 'inconclusive', finished_at = now(), updated_at = now(),
         device_response = jsonb_build_object('summary', 'The board took it but never said how it went, so nobody knows.'),
         version = version + 1
  WHERE provider_id = device_id AND finished_at IS NULL AND command_status = 'claimed' AND claimed_at <= now() - interval '15 minutes';

  -- A movement action is dispatched only with its stored bytes and a digest that matches them.
  -- Anything else is closed unsent, never rebuilt from other data.
  UPDATE app.action_record AS r SET command_status = 'not_sent', finished_at = now(), updated_at = now(),
         blocked_reason = 'its stored movement command is missing or does not match its digest', version = r.version + 1
  WHERE r.provider_id = device_id AND r.finished_at IS NULL AND r.command_status = 'not_claimed'
    AND coalesce(r.command->>'action', '') = 'bounded-movement-sequence'
    AND (r.approved_command_json IS NULL OR r.approved_command_sha256 IS NULL
         OR r.approved_command_sha256 <> encode(sha256(convert_to(r.approved_command_json, 'UTF8')), 'hex'));

  -- Nor if the Body is no longer ready for exactly what was approved: the owner's enablement
  -- applied at their current revision, readiness available, and the same validation key,
  -- Driver revision and settings. Anything else is closed unsent.
  UPDATE app.action_record AS r SET command_status = 'not_sent', finished_at = now(), updated_at = now(),
         approval_status = CASE WHEN r.approval_status = 'pending' THEN 'expired' ELSE r.approval_status END,
         blocked_reason = 'bounded movement is no longer ready on this device', version = r.version + 1
  WHERE r.provider_id = device_id AND r.finished_at IS NULL AND r.command_status = 'not_claimed'
    AND coalesce(r.command->>'action', '') = 'bounded-movement-sequence'
    AND NOT EXISTS (
      SELECT 1 FROM app.movement_capability_configuration AS c
      WHERE c.provider_id = r.provider_id AND c.enabled_requested AND c.enabled_applied
        AND c.applied_revision = c.owner_request_revision AND c.reported_readiness = 'available'
        AND c.validation_key = r.approved_command_json::jsonb->>'validationKey'
        AND c.driver_revision = r.approved_command_json::jsonb->>'driverRevision'
        AND c.active_settings = r.approved_command_json::jsonb->'settings');

  -- Steer gateway cameras: a setting the owner limits must still be inside the range set now, whatever the device's
  -- own copy of the ranges says. Anything else is closed unsent, with the reason.
  UPDATE app.action_record AS r SET command_status = 'not_sent', finished_at = now(), updated_at = now(),
         blocked_reason = 'it is outside where the owner allows it to look now', version = r.version + 1
  WHERE r.provider_id = device_id AND r.finished_at IS NULL AND r.command_status = 'not_claimed'
    AND r.requested_by <> 'owner'  -- changed: the Owner_Range limits Mates (Requirement 12.6)
    AND app.owner_range_refusal(r.provider_id, r.capability_id, r.command) IS NOT NULL;

  UPDATE app.action_record AS a
  SET claim_id = gen_random_uuid(), claimed_at = now(), command_status = 'claimed', updated_at = now(), version = version + 1
  WHERE a.id = (
    SELECT candidate.id FROM app.action_record AS candidate
    WHERE candidate.provider_id = device_id AND candidate.finished_at IS NULL
      AND candidate.approval_status = 'approved' AND candidate.command_status = 'not_claimed'
      AND candidate.command IS NOT NULL
    ORDER BY candidate.created_at
    LIMIT 1
    FOR UPDATE SKIP LOCKED
  )
  RETURNING * INTO claimed;
  IF claimed.id IS NULL THEN RETURN; END IF;
  RETURN QUERY
  SELECT claimed.id, claimed.claim_id, claimed.command, claimed.requested_by,
         (SELECT m.display_name FROM app.mate AS m WHERE m.id = claimed.mate_id),
         claimed.approved_command_json, claimed.approved_command_sha256;
END;
$$;

CREATE OR REPLACE FUNCTION app.claim_device_action(which text)
RETURNS TABLE (action_id uuid, claim_id uuid, command jsonb, requested_by text, mate_name text,
               approved_command_json text, approved_command_sha256 text)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  device_id uuid := app.current_controller_provider();
  claimed app.action_record%ROWTYPE;
BEGIN
  IF device_id IS NULL OR NOT app.operation_is('action_claim') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'only a device''s board claims its actions';
  END IF;
  UPDATE app.action_record SET approval_status = 'expired', finished_at = now(), updated_at = now(),
         blocked_reason = CASE WHEN approval_status = 'pending' THEN 'nobody answered in time'
                               ELSE 'the board didn''t pick it up in time' END,
         version = version + 1
  WHERE provider_id = device_id AND finished_at IS NULL AND command_status = 'not_claimed' AND expires_at <= now();
  -- Taken but never reported, long past the longest action (a run, then home, is
  -- about six minutes): the board lost it, perhaps restarting mid-action. Close it
  -- as inconclusive so the device isn't busy forever.
  UPDATE app.action_record SET command_status = 'uncertain', outcome = 'inconclusive', finished_at = now(), updated_at = now(),
         device_response = jsonb_build_object('summary', 'The board took it but never said how it went, so nobody knows.'),
         version = version + 1
  WHERE provider_id = device_id AND finished_at IS NULL AND command_status = 'claimed' AND claimed_at <= now() - interval '15 minutes';

  -- A movement action is dispatched only with its stored bytes and a digest that matches them.
  -- Anything else is closed unsent, never rebuilt from other data.
  UPDATE app.action_record AS r SET command_status = 'not_sent', finished_at = now(), updated_at = now(),
         blocked_reason = 'its stored movement command is missing or does not match its digest', version = r.version + 1
  WHERE r.provider_id = device_id AND r.finished_at IS NULL AND r.command_status = 'not_claimed'
    AND coalesce(r.command->>'action', '') = 'bounded-movement-sequence'
    AND (r.approved_command_json IS NULL OR r.approved_command_sha256 IS NULL
         OR r.approved_command_sha256 <> encode(sha256(convert_to(r.approved_command_json, 'UTF8')), 'hex'));

  -- Nor if the Body is no longer ready for exactly what was approved: the owner's enablement
  -- applied at their current revision, readiness available, and the same validation key,
  -- Driver revision and settings. Anything else is closed unsent.
  UPDATE app.action_record AS r SET command_status = 'not_sent', finished_at = now(), updated_at = now(),
         approval_status = CASE WHEN r.approval_status = 'pending' THEN 'expired' ELSE r.approval_status END,
         blocked_reason = 'bounded movement is no longer ready on this device', version = r.version + 1
  WHERE r.provider_id = device_id AND r.finished_at IS NULL AND r.command_status = 'not_claimed'
    AND coalesce(r.command->>'action', '') = 'bounded-movement-sequence'
    AND NOT EXISTS (
      SELECT 1 FROM app.movement_capability_configuration AS c
      WHERE c.provider_id = r.provider_id AND c.enabled_requested AND c.enabled_applied
        AND c.applied_revision = c.owner_request_revision AND c.reported_readiness = 'available'
        AND c.validation_key = r.approved_command_json::jsonb->>'validationKey'
        AND c.driver_revision = r.approved_command_json::jsonb->>'driverRevision'
        AND c.active_settings = r.approved_command_json::jsonb->'settings');

  -- Steer gateway cameras: a setting the owner limits must still be inside the range set now, whatever the device's
  -- own copy of the ranges says. Anything else is closed unsent, with the reason.
  UPDATE app.action_record AS r SET command_status = 'not_sent', finished_at = now(), updated_at = now(),
         blocked_reason = 'it is outside where the owner allows it to look now', version = r.version + 1
  WHERE r.provider_id = device_id AND r.finished_at IS NULL AND r.command_status = 'not_claimed'
    AND r.requested_by <> 'owner'  -- changed: the Owner_Range limits Mates (Requirement 12.6)
    AND app.owner_range_refusal(r.provider_id, r.capability_id, r.command) IS NOT NULL;

  UPDATE app.action_record AS a
  SET claim_id = gen_random_uuid(), claimed_at = now(), command_status = 'claimed', updated_at = now(), version = version + 1
  WHERE a.id = (
    SELECT candidate.id FROM app.action_record AS candidate
    WHERE candidate.provider_id = device_id AND candidate.finished_at IS NULL
      AND candidate.approval_status = 'approved' AND candidate.command_status = 'not_claimed'
      AND candidate.command IS NOT NULL
      AND (which IS NULL OR (which = 'speak') = (coalesce(candidate.command->>'action', '') = 'speak'))
    ORDER BY candidate.created_at
    LIMIT 1
    FOR UPDATE SKIP LOCKED
  )
  RETURNING * INTO claimed;
  IF claimed.id IS NULL THEN RETURN; END IF;
  RETURN QUERY
  SELECT claimed.id, claimed.claim_id, claimed.command, claimed.requested_by,
         (SELECT m.display_name FROM app.mate AS m WHERE m.id = claimed.mate_id),
         claimed.approved_command_json, claimed.approved_command_sha256;
END;
$$;

-- Down Migration

-- The picture action goes from installed cameras (a waiting one lapses), the entries and the protocol lose it, and each
-- replaced function returns to its source migration's form.
UPDATE app.action_record SET approval_status = 'expired', finished_at = now(), updated_at = now(),
       blocked_reason = 'the registry no longer lists that action', version = version + 1
WHERE finished_at IS NULL AND command_status = 'not_claimed'
  AND capability_id IN (SELECT id FROM app.provider_capability WHERE name = 'rtsp.take-picture');
UPDATE app.provider_capability SET removed_at = now(), updated_at = now()
WHERE name = 'rtsp.take-picture' AND removed_at IS NULL;
UPDATE catalog.device_model SET
  capability_definitions = (SELECT coalesce(jsonb_agg(d.value ORDER BY d.position), '[]'::jsonb)
                            FROM jsonb_array_elements(capability_definitions) WITH ORDINALITY AS d(value, position)
                            WHERE d.value->>'name' <> 'rtsp.take-picture'),
  connections = connections #- '{0,features,take-picture}',
  updated_at = now()
WHERE slug IN ('tplink-tapo-c520ws', 'tplink-tapo-c200');
UPDATE catalog.connection_protocol SET features = features - 'take-picture' WHERE slug = 'rtsp-onvif';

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
  -- A line is said aloud only when its Mate says it in the Channel; Check now plays the speaker's test sound.
  IF bounded->>'action' = 'speak' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'a line is said aloud only when its Mate says it; Check now tests the speaker';
  END IF;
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
  WHERE provider_id = device.id AND finished_at IS NULL AND command_status = 'not_claimed'
    AND coalesce(command->>'action', '') <> 'speak';
  -- Going home may cut a running action short; anything else waits for it.
  IF EXISTS (SELECT 1 FROM app.action_record WHERE provider_id = device.id AND finished_at IS NULL
             AND coalesce(command->>'action', '') <> 'speak'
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
      amount := CASE WHEN FOUND THEN app.owner_range_default(setting.spec, bounds.smallest, bounds.largest) END;
      IF amount IS NOT NULL THEN
        NEW.command := NEW.command || jsonb_build_object(setting.key, amount);
        IF NEW.stopping_condition->>'action' = entry->>'do' THEN
          NEW.stopping_condition := NEW.stopping_condition || jsonb_build_object(setting.key, amount);
        END IF;
      END IF;
    END IF;
  END LOOP;
  refusal := app.owner_range_refusal(NEW.provider_id, NEW.capability_id, NEW.command);
  IF refusal IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = refusal;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION app.claim_device_action()
RETURNS TABLE (action_id uuid, claim_id uuid, command jsonb, requested_by text, mate_name text,
               approved_command_json text, approved_command_sha256 text)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  device_id uuid := app.current_controller_provider();
  claimed app.action_record%ROWTYPE;
BEGIN
  IF device_id IS NULL OR NOT app.operation_is('action_claim') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'only a device''s board claims its actions';
  END IF;
  UPDATE app.action_record SET approval_status = 'expired', finished_at = now(), updated_at = now(),
         blocked_reason = CASE WHEN approval_status = 'pending' THEN 'nobody answered in time'
                               ELSE 'the board didn''t pick it up in time' END,
         version = version + 1
  WHERE provider_id = device_id AND finished_at IS NULL AND command_status = 'not_claimed' AND expires_at <= now();
  -- Taken but never reported, long past the longest action (a run, then home, is
  -- about six minutes): the board lost it, perhaps restarting mid-action. Close it
  -- as inconclusive so the device isn't busy forever.
  UPDATE app.action_record SET command_status = 'uncertain', outcome = 'inconclusive', finished_at = now(), updated_at = now(),
         device_response = jsonb_build_object('summary', 'The board took it but never said how it went, so nobody knows.'),
         version = version + 1
  WHERE provider_id = device_id AND finished_at IS NULL AND command_status = 'claimed' AND claimed_at <= now() - interval '15 minutes';

  -- A movement action is dispatched only with its stored bytes and a digest that matches them.
  -- Anything else is closed unsent, never rebuilt from other data.
  UPDATE app.action_record AS r SET command_status = 'not_sent', finished_at = now(), updated_at = now(),
         blocked_reason = 'its stored movement command is missing or does not match its digest', version = r.version + 1
  WHERE r.provider_id = device_id AND r.finished_at IS NULL AND r.command_status = 'not_claimed'
    AND coalesce(r.command->>'action', '') = 'bounded-movement-sequence'
    AND (r.approved_command_json IS NULL OR r.approved_command_sha256 IS NULL
         OR r.approved_command_sha256 <> encode(sha256(convert_to(r.approved_command_json, 'UTF8')), 'hex'));

  -- Nor if the Body is no longer ready for exactly what was approved: the owner's enablement
  -- applied at their current revision, readiness available, and the same validation key,
  -- Driver revision and settings. Anything else is closed unsent.
  UPDATE app.action_record AS r SET command_status = 'not_sent', finished_at = now(), updated_at = now(),
         approval_status = CASE WHEN r.approval_status = 'pending' THEN 'expired' ELSE r.approval_status END,
         blocked_reason = 'bounded movement is no longer ready on this device', version = r.version + 1
  WHERE r.provider_id = device_id AND r.finished_at IS NULL AND r.command_status = 'not_claimed'
    AND coalesce(r.command->>'action', '') = 'bounded-movement-sequence'
    AND NOT EXISTS (
      SELECT 1 FROM app.movement_capability_configuration AS c
      WHERE c.provider_id = r.provider_id AND c.enabled_requested AND c.enabled_applied
        AND c.applied_revision = c.owner_request_revision AND c.reported_readiness = 'available'
        AND c.validation_key = r.approved_command_json::jsonb->>'validationKey'
        AND c.driver_revision = r.approved_command_json::jsonb->>'driverRevision'
        AND c.active_settings = r.approved_command_json::jsonb->'settings');

  -- Steer gateway cameras: a setting the owner limits must still be inside the range set now, whatever the device's
  -- own copy of the ranges says. Anything else is closed unsent, with the reason.
  UPDATE app.action_record AS r SET command_status = 'not_sent', finished_at = now(), updated_at = now(),
         blocked_reason = 'it is outside where the owner allows it to look now', version = r.version + 1
  WHERE r.provider_id = device_id AND r.finished_at IS NULL AND r.command_status = 'not_claimed'
    AND app.owner_range_refusal(r.provider_id, r.capability_id, r.command) IS NOT NULL;

  UPDATE app.action_record AS a
  SET claim_id = gen_random_uuid(), claimed_at = now(), command_status = 'claimed', updated_at = now(), version = version + 1
  WHERE a.id = (
    SELECT candidate.id FROM app.action_record AS candidate
    WHERE candidate.provider_id = device_id AND candidate.finished_at IS NULL
      AND candidate.approval_status = 'approved' AND candidate.command_status = 'not_claimed'
      AND candidate.command IS NOT NULL
    ORDER BY candidate.created_at
    LIMIT 1
    FOR UPDATE SKIP LOCKED
  )
  RETURNING * INTO claimed;
  IF claimed.id IS NULL THEN RETURN; END IF;
  RETURN QUERY
  SELECT claimed.id, claimed.claim_id, claimed.command, claimed.requested_by,
         (SELECT m.display_name FROM app.mate AS m WHERE m.id = claimed.mate_id),
         claimed.approved_command_json, claimed.approved_command_sha256;
END;
$$;

CREATE OR REPLACE FUNCTION app.claim_device_action(which text)
RETURNS TABLE (action_id uuid, claim_id uuid, command jsonb, requested_by text, mate_name text,
               approved_command_json text, approved_command_sha256 text)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  device_id uuid := app.current_controller_provider();
  claimed app.action_record%ROWTYPE;
BEGIN
  IF device_id IS NULL OR NOT app.operation_is('action_claim') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'only a device''s board claims its actions';
  END IF;
  UPDATE app.action_record SET approval_status = 'expired', finished_at = now(), updated_at = now(),
         blocked_reason = CASE WHEN approval_status = 'pending' THEN 'nobody answered in time'
                               ELSE 'the board didn''t pick it up in time' END,
         version = version + 1
  WHERE provider_id = device_id AND finished_at IS NULL AND command_status = 'not_claimed' AND expires_at <= now();
  -- Taken but never reported, long past the longest action (a run, then home, is
  -- about six minutes): the board lost it, perhaps restarting mid-action. Close it
  -- as inconclusive so the device isn't busy forever.
  UPDATE app.action_record SET command_status = 'uncertain', outcome = 'inconclusive', finished_at = now(), updated_at = now(),
         device_response = jsonb_build_object('summary', 'The board took it but never said how it went, so nobody knows.'),
         version = version + 1
  WHERE provider_id = device_id AND finished_at IS NULL AND command_status = 'claimed' AND claimed_at <= now() - interval '15 minutes';

  -- A movement action is dispatched only with its stored bytes and a digest that matches them.
  -- Anything else is closed unsent, never rebuilt from other data.
  UPDATE app.action_record AS r SET command_status = 'not_sent', finished_at = now(), updated_at = now(),
         blocked_reason = 'its stored movement command is missing or does not match its digest', version = r.version + 1
  WHERE r.provider_id = device_id AND r.finished_at IS NULL AND r.command_status = 'not_claimed'
    AND coalesce(r.command->>'action', '') = 'bounded-movement-sequence'
    AND (r.approved_command_json IS NULL OR r.approved_command_sha256 IS NULL
         OR r.approved_command_sha256 <> encode(sha256(convert_to(r.approved_command_json, 'UTF8')), 'hex'));

  -- Nor if the Body is no longer ready for exactly what was approved: the owner's enablement
  -- applied at their current revision, readiness available, and the same validation key,
  -- Driver revision and settings. Anything else is closed unsent.
  UPDATE app.action_record AS r SET command_status = 'not_sent', finished_at = now(), updated_at = now(),
         approval_status = CASE WHEN r.approval_status = 'pending' THEN 'expired' ELSE r.approval_status END,
         blocked_reason = 'bounded movement is no longer ready on this device', version = r.version + 1
  WHERE r.provider_id = device_id AND r.finished_at IS NULL AND r.command_status = 'not_claimed'
    AND coalesce(r.command->>'action', '') = 'bounded-movement-sequence'
    AND NOT EXISTS (
      SELECT 1 FROM app.movement_capability_configuration AS c
      WHERE c.provider_id = r.provider_id AND c.enabled_requested AND c.enabled_applied
        AND c.applied_revision = c.owner_request_revision AND c.reported_readiness = 'available'
        AND c.validation_key = r.approved_command_json::jsonb->>'validationKey'
        AND c.driver_revision = r.approved_command_json::jsonb->>'driverRevision'
        AND c.active_settings = r.approved_command_json::jsonb->'settings');

  -- Steer gateway cameras: a setting the owner limits must still be inside the range set now, whatever the device's
  -- own copy of the ranges says. Anything else is closed unsent, with the reason.
  UPDATE app.action_record AS r SET command_status = 'not_sent', finished_at = now(), updated_at = now(),
         blocked_reason = 'it is outside where the owner allows it to look now', version = r.version + 1
  WHERE r.provider_id = device_id AND r.finished_at IS NULL AND r.command_status = 'not_claimed'
    AND app.owner_range_refusal(r.provider_id, r.capability_id, r.command) IS NOT NULL;

  UPDATE app.action_record AS a
  SET claim_id = gen_random_uuid(), claimed_at = now(), command_status = 'claimed', updated_at = now(), version = version + 1
  WHERE a.id = (
    SELECT candidate.id FROM app.action_record AS candidate
    WHERE candidate.provider_id = device_id AND candidate.finished_at IS NULL
      AND candidate.approval_status = 'approved' AND candidate.command_status = 'not_claimed'
      AND candidate.command IS NOT NULL
      AND (which IS NULL OR (which = 'speak') = (coalesce(candidate.command->>'action', '') = 'speak'))
    ORDER BY candidate.created_at
    LIMIT 1
    FOR UPDATE SKIP LOCKED
  )
  RETURNING * INTO claimed;
  IF claimed.id IS NULL THEN RETURN; END IF;
  RETURN QUERY
  SELECT claimed.id, claimed.claim_id, claimed.command, claimed.requested_by,
         (SELECT m.display_name FROM app.mate AS m WHERE m.id = claimed.mate_id),
         claimed.approved_command_json, claimed.approved_command_sha256;
END;
$$;
