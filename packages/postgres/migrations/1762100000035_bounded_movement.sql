-- Up Migration

-- Bounded movement from Mates (task group 3). A Mate may propose one ordered
-- sequence of straight and turn steps for its own Body. The exact approved
-- command bytes and their SHA-256 digest are stored on the existing Action
-- Record at proposal time and are what approval, claim and result retries
-- carry; nothing rebuilds the command from proposal or settings data later.
-- There is no movement action table, claim path or ledger: the same Ask/Auto
-- approval, live-World autonomy, expiry and one-open-action rules apply.

ALTER TABLE app.action_record
  ADD COLUMN action_bounds_id uuid,
  ADD COLUMN approved_command_json text,
  ADD COLUMN approved_command_sha256 text,
  -- All three or none: only a movement action has them.
  ADD CONSTRAINT action_record_approved_command_whole CHECK (
    (action_bounds_id IS NULL) = (approved_command_json IS NULL)
    AND (approved_command_sha256 IS NULL) = (approved_command_json IS NULL)
    AND (approved_command_sha256 IS NULL OR approved_command_sha256 ~ '^[0-9a-f]{64}$')
  );

COMMENT ON COLUMN app.action_record.approved_command_json IS
  'The exact serialized approved movement command. Stored once, dispatched as-is, never rebuilt.';
COMMENT ON COLUMN app.action_record.approved_command_sha256 IS
  'Lowercase hex SHA-256 over the UTF-8 bytes of approved_command_json.';

-- The approved command never changes once stored.
CREATE FUNCTION app.action_record_keep_approved_command()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.action_bounds_id IS DISTINCT FROM OLD.action_bounds_id
     OR NEW.approved_command_json IS DISTINCT FROM OLD.approved_command_json
     OR NEW.approved_command_sha256 IS DISTINCT FROM OLD.approved_command_sha256 THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'an approved movement command cannot be changed';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER action_record_keep_approved_command
  BEFORE UPDATE ON app.action_record
  FOR EACH ROW EXECUTE FUNCTION app.action_record_keep_approved_command();

-- One row per Body: what the owner asked for and what its board reported it applied.
CREATE TABLE app.movement_capability_configuration (
  organization_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  provider_id uuid PRIMARY KEY,
  owner_request_revision integer NOT NULL DEFAULT 1 CHECK (owner_request_revision > 0),
  last_request_id text CHECK (last_request_id IS NULL OR length(last_request_id) <= 64),
  enabled_requested boolean NOT NULL,
  -- The owner's own choices, and the complete resolved snapshot they produce.
  selected_settings jsonb NOT NULL CHECK (jsonb_typeof(selected_settings) = 'object'),
  requested_settings jsonb NOT NULL CHECK (jsonb_typeof(requested_settings) = 'object'),
  requested_at timestamptz NOT NULL DEFAULT now(),
  requested_by uuid,
  -- What the board has durably applied; the snapshot is copied here only when its revision matches.
  applied_revision integer NOT NULL DEFAULT 0 CHECK (applied_revision >= 0),
  enabled_applied boolean NOT NULL DEFAULT false,
  active_settings jsonb CHECK (active_settings IS NULL OR jsonb_typeof(active_settings) = 'object'),
  registry_revision text CHECK (length(registry_revision) <= 64),
  driver_revision text CHECK (length(driver_revision) <= 64),
  validation_key text CHECK (validation_key ~ '^[0-9a-f]{64}$'),
  compatible_return_capability_id text CHECK (length(compatible_return_capability_id) <= 64),
  reported_readiness text CHECK (reported_readiness IN ('available', 'unavailable', 'validation_required')),
  reported_status jsonb CHECK (reported_status IS NULL OR (jsonb_typeof(reported_status) = 'object'
                                                          AND octet_length(reported_status::text) <= 8000)),
  applied_at timestamptz,
  reported_at timestamptz,
  FOREIGN KEY (organization_id, environment_id, provider_id)
    REFERENCES app.installed_device (organization_id, environment_id, provider_id)
);
CREATE INDEX movement_capability_configuration_scope_idx
  ON app.movement_capability_configuration (organization_id, environment_id);

-- A board's supervised Movement Validation result for one semantic key.
CREATE TABLE app.movement_validation (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  provider_id uuid NOT NULL,
  semantic_key text NOT NULL CHECK (semantic_key ~ '^[0-9a-f]{64}$'),
  registry_revision text NOT NULL CHECK (length(registry_revision) <= 64),
  driver_revision text NOT NULL CHECK (length(driver_revision) <= 64),
  result text NOT NULL CHECK (result IN ('passed', 'failed')),
  checks jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(checks) = 'array' AND octet_length(checks::text) <= 8000),
  limitations text CHECK (length(limitations) <= 500),
  validated_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, environment_id, provider_id)
    REFERENCES app.installed_device (organization_id, environment_id, provider_id)
);
CREATE INDEX movement_validation_key_idx ON app.movement_validation (provider_id, semantic_key, validated_at DESC);

-- Writes go only through the definer functions below; the runtime role reads.
GRANT SELECT ON app.movement_capability_configuration, app.movement_validation TO dead_reckoning_runtime;
ALTER TABLE app.movement_capability_configuration ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.movement_capability_configuration FORCE ROW LEVEL SECURITY;
ALTER TABLE app.movement_validation ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.movement_validation FORCE ROW LEVEL SECURITY;

-- Members see a Body's movement settings; a board sees only its own device's.
CREATE POLICY movement_capability_configuration_select ON app.movement_capability_configuration
  FOR SELECT TO dead_reckoning_runtime
  USING (
    app.principal_has_environment_scope(organization_id, environment_id)
    AND (
      app.current_principal_type() = 'interactive_user'
      OR provider_id = app.current_controller_provider()
    )
  );
CREATE POLICY movement_validation_select ON app.movement_validation
  FOR SELECT TO dead_reckoning_runtime
  USING (
    app.principal_has_environment_scope(organization_id, environment_id)
    AND (
      app.current_principal_type() = 'interactive_user'
      OR provider_id = app.current_controller_provider()
    )
  );

-- The Mate-facing ability exists only while the Body is ready: the owner has
-- enabled it, the board has durably applied that exact revision, and a passed
-- Movement Validation matches the semantic key. Any loss of readiness, or an
-- owner change not yet applied, removes it at once.
CREATE FUNCTION app.sync_movement_exposure(target_provider_id uuid)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  cfg app.movement_capability_configuration%ROWTYPE;
  ready boolean;
BEGIN
  SELECT * INTO cfg FROM app.movement_capability_configuration WHERE provider_id = target_provider_id;
  IF NOT FOUND THEN RETURN; END IF;
  ready := cfg.enabled_requested AND cfg.enabled_applied
    AND cfg.applied_revision = cfg.owner_request_revision
    AND cfg.reported_readiness = 'available'
    AND cfg.validation_key IS NOT NULL AND cfg.registry_revision IS NOT NULL
    AND cfg.driver_revision IS NOT NULL AND cfg.compatible_return_capability_id IS NOT NULL
    AND coalesce((
      SELECT v.result FROM app.movement_validation AS v
      WHERE v.provider_id = cfg.provider_id AND v.semantic_key = cfg.validation_key
        AND v.registry_revision = cfg.registry_revision AND v.driver_revision = cfg.driver_revision
      ORDER BY v.validated_at DESC, v.created_at DESC LIMIT 1
    ), 'failed') = 'passed';
  IF ready THEN
    INSERT INTO app.provider_capability (organization_id, environment_id, provider_id, name, kind, status)
    VALUES (cfg.organization_id, cfg.environment_id, cfg.provider_id, 'local.action.bounded-movement-sequence',
            'physical_action', 'unverified')
    ON CONFLICT (organization_id, environment_id, provider_id, name) DO UPDATE
      SET removed_at = NULL, updated_at = now();
  ELSE
    UPDATE app.provider_capability SET removed_at = now(), updated_at = now()
    WHERE provider_id = cfg.provider_id AND name = 'local.action.bounded-movement-sequence' AND removed_at IS NULL;
  END IF;
END;
$$;

-- The owner saves one complete settings snapshot and the enablement choice together.
-- The application has already resolved the snapshot against the registry; a repeat
-- of the last request ID changes nothing. Returns the request revision.
CREATE FUNCTION app.request_movement_capability(target_environment_id uuid, target_provider_id uuid, request_id text,
                                                enabled boolean, selected jsonb, resolved jsonb)
RETURNS integer
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  device app.provider%ROWTYPE;
  revision integer;
  previous app.movement_capability_configuration%ROWTYPE;
BEGIN
  SELECT * INTO device FROM app.provider
  WHERE environment_id = target_environment_id AND id = target_provider_id AND removed_at IS NULL;
  IF NOT FOUND OR NOT (app.interactive_role_allows(device.organization_id, ARRAY['administrator'])
                       AND app.principal_has_environment_scope(device.organization_id, device.environment_id)
                       AND app.operation_is('tenant_admin')) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'only the owner changes a device''s movement settings';
  END IF;
  IF request_id IS NULL OR length(request_id) = 0 OR length(request_id) > 64
     OR enabled IS NULL OR jsonb_typeof(selected) IS DISTINCT FROM 'object'
     OR jsonb_typeof(resolved) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'that is not a movement settings request';
  END IF;
  SELECT * INTO previous FROM app.movement_capability_configuration WHERE provider_id = device.id FOR UPDATE;
  IF FOUND AND previous.last_request_id = request_id THEN
    RETURN previous.owner_request_revision;
  END IF;
  -- Changing enablement or limits voids anything proposed or approved under the old ones and not yet claimed.
  IF FOUND AND (previous.enabled_requested IS DISTINCT FROM enabled OR previous.requested_settings IS DISTINCT FROM resolved) THEN
    UPDATE app.action_record AS r SET approval_status = 'expired', finished_at = now(), updated_at = now(),
           blocked_reason = 'the owner changed movement settings', version = r.version + 1
    WHERE r.provider_id = device.id AND r.finished_at IS NULL AND r.command_status = 'not_claimed'
      AND r.approval_status IN ('pending', 'approved')
      AND coalesce(r.command->>'action', '') = 'bounded-movement-sequence';
  END IF;
  INSERT INTO app.movement_capability_configuration AS c
    (organization_id, environment_id, provider_id, last_request_id, enabled_requested, selected_settings,
     requested_settings, requested_by)
  VALUES (device.organization_id, device.environment_id, device.id, request_id, enabled, selected, resolved,
          app.context_uuid('app.principal_id'))
  ON CONFLICT (provider_id) DO UPDATE SET
    owner_request_revision = c.owner_request_revision + 1,
    last_request_id = EXCLUDED.last_request_id,
    enabled_requested = EXCLUDED.enabled_requested,
    selected_settings = EXCLUDED.selected_settings,
    requested_settings = EXCLUDED.requested_settings,
    requested_at = now(),
    requested_by = EXCLUDED.requested_by
  RETURNING c.owner_request_revision INTO revision;
  PERFORM app.sync_movement_exposure(device.id);
  RETURN revision;
END;
$$;

-- The board reports what it applied and how ready it is. Only the revision the
-- owner currently wants is ever applied, so a stale report cannot widen anything.
CREATE FUNCTION app.report_movement_capability_status(reported_revision integer, reported_registry text,
                                                      reported_driver text, reported_key text,
                                                      reported_return text, readiness text,
                                                      status jsonb, validation jsonb)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  device_id uuid := app.current_controller_provider();
  cfg app.movement_capability_configuration%ROWTYPE;
BEGIN
  IF device_id IS NULL OR NOT app.operation_is('controller_report') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'only a device''s board reports its movement status';
  END IF;
  IF reported_revision IS NULL OR reported_revision < 0
     OR readiness NOT IN ('available', 'unavailable', 'validation_required')
     OR jsonb_typeof(status) IS DISTINCT FROM 'object'
     OR (validation IS NOT NULL AND jsonb_typeof(validation) <> 'object') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'that is not a movement status report';
  END IF;
  SELECT * INTO cfg FROM app.movement_capability_configuration WHERE provider_id = device_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'the owner has not set up movement for this device';
  END IF;
  IF reported_revision > cfg.owner_request_revision THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'that revision was never requested';
  END IF;
  IF validation IS NOT NULL THEN
    INSERT INTO app.movement_validation (organization_id, environment_id, provider_id, semantic_key,
                                         registry_revision, driver_revision, result, checks, limitations, validated_at)
    VALUES (cfg.organization_id, cfg.environment_id, cfg.provider_id, validation->>'semanticKey',
            reported_registry, reported_driver, validation->>'result', coalesce(validation->'checks', '[]'::jsonb),
            validation->>'limitations', (validation->>'validatedAt')::timestamptz);
  END IF;
  UPDATE app.movement_capability_configuration SET
    -- The snapshot is applied only when the board reports the revision the owner wants now.
    applied_revision = CASE WHEN reported_revision = cfg.owner_request_revision THEN reported_revision ELSE applied_revision END,
    enabled_applied = CASE WHEN reported_revision = cfg.owner_request_revision THEN cfg.enabled_requested ELSE enabled_applied END,
    active_settings = CASE WHEN reported_revision = cfg.owner_request_revision THEN cfg.requested_settings ELSE active_settings END,
    applied_at = CASE WHEN reported_revision = cfg.owner_request_revision THEN now() ELSE applied_at END,
    registry_revision = reported_registry, driver_revision = reported_driver, validation_key = reported_key,
    compatible_return_capability_id = reported_return, reported_readiness = readiness,
    reported_status = status, reported_at = now()
  WHERE provider_id = device_id;
  PERFORM app.sync_movement_exposure(device_id);
END;
$$;

-- What a Mate's proposal is checked against, read in the proposal's own
-- transaction. Only the character agent, only for the Mate's own Body. The row
-- is locked so a disable cannot slip between this read and the proposal.
CREATE FUNCTION app.movement_proposal_inputs(target_environment_id uuid, proposing_mate_id uuid)
RETURNS TABLE (provider_id uuid, device_model_slug text, paused boolean, enabled_requested boolean,
               enabled_applied boolean, owner_request_revision integer, applied_revision integer,
               active_settings jsonb, registry_revision text, driver_revision text, validation_key text,
               compatible_return_capability_id text, reported_readiness text, passed_validation_key text)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  body app.provider%ROWTYPE;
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
  RETURN QUERY
  SELECT body.id, m.slug, body.paused_at IS NOT NULL, c.enabled_requested, c.enabled_applied,
         c.owner_request_revision, c.applied_revision, c.active_settings, c.registry_revision, c.driver_revision,
         c.validation_key, c.compatible_return_capability_id, c.reported_readiness,
         (SELECT v.semantic_key FROM app.movement_validation AS v
          WHERE v.provider_id = c.provider_id AND v.semantic_key = c.validation_key
            AND v.registry_revision = c.registry_revision AND v.driver_revision = c.driver_revision
            AND v.result = 'passed'
            AND NOT EXISTS (SELECT 1 FROM app.movement_validation AS later
                            WHERE later.provider_id = v.provider_id AND later.semantic_key = v.semantic_key
                              AND later.registry_revision = v.registry_revision AND later.driver_revision = v.driver_revision
                              AND (later.validated_at, later.created_at) > (v.validated_at, v.created_at)
                              AND later.result <> 'passed')
          ORDER BY v.validated_at DESC LIMIT 1)
  FROM app.installed_device AS d
  JOIN catalog.device_model AS m ON m.id = d.device_model_id
  LEFT JOIN app.movement_capability_configuration AS c ON c.provider_id = d.provider_id
  WHERE d.provider_id = body.id AND d.organization_id = body.organization_id;
END;
$$;

-- Checks a stored movement command against the Body and its current settings,
-- under a share lock on the settings row. Returns the short marker the Action
-- Record's command column holds; the real bytes live in approved_command_json.
CREATE FUNCTION app.check_bounded_movement_command(body app.provider, proposing_mate_id uuid, capability_name text,
                                                   proposal_id uuid, bounds_id uuid,
                                                   approved_json text, approved_sha text)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  cmd jsonb;
  cfg app.movement_capability_configuration%ROWTYPE;
BEGIN
  IF capability_name <> 'local.action.bounded-movement-sequence' OR proposal_id IS NULL OR bounds_id IS NULL
     OR approved_sha IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'that is not a bounded movement proposal';
  END IF;
  IF approved_sha <> encode(sha256(convert_to(approved_json, 'UTF8')), 'hex') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'the approved movement command does not match its digest';
  END IF;
  BEGIN
    cmd := approved_json::jsonb;
  EXCEPTION WHEN others THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'the approved movement command is not valid JSON';
  END;
  IF jsonb_typeof(cmd) <> 'object'
     OR cmd->>'proposalId' IS DISTINCT FROM proposal_id::text
     OR cmd->>'actionBoundsId' IS DISTINCT FROM bounds_id::text
     OR cmd->>'bodyId' IS DISTINCT FROM body.id::text
     OR cmd->>'providerId' IS DISTINCT FROM body.id::text
     OR cmd->>'mateId' IS DISTINCT FROM proposing_mate_id::text
     OR cmd->>'capability' IS DISTINCT FROM capability_name THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'the approved movement command is not for this Mate''s body';
  END IF;
  SELECT * INTO cfg FROM app.movement_capability_configuration WHERE provider_id = body.id FOR SHARE;
  IF NOT FOUND OR NOT cfg.enabled_requested OR NOT cfg.enabled_applied
     OR cfg.applied_revision <> cfg.owner_request_revision OR cfg.reported_readiness IS DISTINCT FROM 'available'
     OR cfg.validation_key IS DISTINCT FROM cmd->>'validationKey'
     OR cfg.driver_revision IS DISTINCT FROM cmd->>'driverRevision'
     OR cfg.registry_revision IS DISTINCT FROM cmd->>'registryRevision'
     OR cfg.active_settings IS DISTINCT FROM cmd->'settings' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'bounded movement is not ready on this device';
  END IF;
  RETURN jsonb_build_object('action', 'bounded-movement-sequence', 'sha256', approved_sha);
END;
$$;

CREATE OR REPLACE FUNCTION app.propose_device_action(target_environment_id uuid, proposing_mate_id uuid, capability_name text,
                                          requested jsonb, reason text, message_id uuid, asked_in uuid,
                                          proposal_id uuid, bounds_id uuid, approved_json text, approved_sha text)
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
  action_id uuid;
  asker uuid;
  world app.environment%ROWTYPE;
  live boolean;
  homeward boolean;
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
  IF approved_json IS NULL THEN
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
  homeward := bounded->>'action' = 'dock';
  UPDATE app.action_record SET approval_status = 'expired', finished_at = now(), updated_at = now(),
         blocked_reason = 'nobody answered in time', version = version + 1
  WHERE provider_id = body.id AND finished_at IS NULL AND approval_status = 'pending' AND expires_at <= now();
  IF homeward THEN
    -- Going home replaces anything not yet started, and may cut a running action short.
    UPDATE app.action_record SET approval_status = 'expired', finished_at = now(), updated_at = now(),
           blocked_reason = 'it was sent home instead', version = version + 1
    WHERE provider_id = body.id AND finished_at IS NULL AND command_status = 'not_claimed'
      AND coalesce(command->>'action', '') <> 'dock';
  END IF;
  IF EXISTS (SELECT 1 FROM app.action_record WHERE provider_id = body.id AND finished_at IS NULL
             AND (NOT homeward OR command->>'action' = 'dock')) THEN
    RAISE EXCEPTION USING ERRCODE = '55006', MESSAGE = CASE WHEN homeward THEN 'it is already on its way home'
                                                         ELSE 'the device already has an action waiting or running' END;
  END IF;

  SELECT * INTO world FROM app.environment WHERE organization_id = body.organization_id AND id = body.environment_id;
  live := world.director->>'mode' = 'live' AND app.director_in_hours(world.director, world.time_zone);

  -- Who asked, if the message is a recent one from a member who can approve,
  -- and it hasn't already authorized something.
  IF asked_in IS NOT NULL THEN
    SELECT m.sender_user_id INTO asker
    FROM app.channel_message AS m
    JOIN app.membership AS ms ON ms.organization_id = m.organization_id AND ms.user_id = m.sender_user_id
    WHERE m.id = asked_in AND m.organization_id = body.organization_id AND m.environment_id = body.environment_id
      AND m.sender_kind = 'member' AND m.created_at >= now() - interval '15 minutes'
      AND ms.status = 'active' AND ms.role IN ('administrator', 'operator')
      AND NOT EXISTS (SELECT 1 FROM app.action_record AS used WHERE used.asked_in_message_id = asked_in);
  END IF;
  -- Live, a tested action needs nobody; going home never does.
  live := asker IS NULL AND (homeward OR (live AND capability.status = 'available'));

  INSERT INTO app.action_record (id, organization_id, environment_id, provider_id, capability_id, mate_id, requested_by,
                                 purpose, parameters, stopping_condition, intended_result,
                                 approval_status, approval, command, expires_at, channel_message_id, asked_in_message_id,
                                 action_bounds_id, approved_command_json, approved_command_sha256)
  VALUES (coalesce(proposal_id, gen_random_uuid()), body.organization_id, body.environment_id, body.id, capability.id, proposing_mate_id, 'mate',
          left(coalesce(nullif(btrim(reason), ''), 'Proposed in the Channel'), 500), coalesce(requested, '{}'::jsonb),
          bounded, jsonb_build_object('capability', capability_name),
          CASE WHEN asker IS NOT NULL OR live THEN 'approved' ELSE 'pending' END,
          CASE WHEN asker IS NOT NULL
                 THEN jsonb_build_object('by', asker, 'at', now(), 'how', 'asked in the Channel', 'message', asked_in)
               WHEN homeward THEN jsonb_build_object('at', now(), 'how', 'going home needs nobody')
               WHEN live THEN jsonb_build_object('at', now(), 'how', 'the World is live') END,
          bounded, now() + CASE WHEN asker IS NOT NULL OR live THEN interval '10 minutes' ELSE interval '30 minutes' END, message_id,
          CASE WHEN asker IS NULL THEN NULL ELSE asked_in END,
          bounds_id, approved_json, approved_sha)
  RETURNING id INTO action_id;
  RETURN action_id;
END;
$$;

-- A Mate's proposal without a stored movement command is exactly what it was.
CREATE OR REPLACE FUNCTION app.propose_device_action(target_environment_id uuid, proposing_mate_id uuid, capability_name text,
                                          requested jsonb, reason text, message_id uuid, asked_in uuid)
RETURNS uuid
LANGUAGE sql
VOLATILE
AS $$
  SELECT app.propose_device_action(target_environment_id, proposing_mate_id, capability_name, requested, reason,
                                   message_id, asked_in, NULL::uuid, NULL::uuid, NULL::text, NULL::text)
$$;

DROP FUNCTION app.claim_device_action();
CREATE FUNCTION app.claim_device_action()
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

REVOKE ALL ON FUNCTION app.sync_movement_exposure(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.check_bounded_movement_command(app.provider, uuid, text, uuid, uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.request_movement_capability(uuid, uuid, text, boolean, jsonb, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.report_movement_capability_status(integer, text, text, text, text, text, jsonb, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.movement_proposal_inputs(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.propose_device_action(uuid, uuid, text, jsonb, text, uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.propose_device_action(uuid, uuid, text, jsonb, text, uuid, uuid, uuid, uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.claim_device_action() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.request_movement_capability(uuid, uuid, text, boolean, jsonb, jsonb) TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.report_movement_capability_status(integer, text, text, text, text, text, jsonb, jsonb) TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.movement_proposal_inputs(uuid, uuid) TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.propose_device_action(uuid, uuid, text, jsonb, text, uuid, uuid) TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.propose_device_action(uuid, uuid, text, jsonb, text, uuid, uuid, uuid, uuid, text, text) TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.claim_device_action() TO dead_reckoning_runtime;

-- Down Migration

DROP FUNCTION app.claim_device_action();
CREATE OR REPLACE FUNCTION app.claim_device_action()
RETURNS TABLE (action_id uuid, claim_id uuid, command jsonb, requested_by text, mate_name text)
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
         (SELECT m.display_name FROM app.mate AS m WHERE m.id = claimed.mate_id);
END;
$$;
REVOKE ALL ON FUNCTION app.claim_device_action() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.claim_device_action() TO dead_reckoning_runtime;

DROP FUNCTION app.propose_device_action(uuid, uuid, text, jsonb, text, uuid, uuid, uuid, uuid, text, text);
CREATE OR REPLACE FUNCTION app.propose_device_action(target_environment_id uuid, proposing_mate_id uuid, capability_name text,
                                          requested jsonb, reason text, message_id uuid, asked_in uuid)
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
  action_id uuid;
  asker uuid;
  world app.environment%ROWTYPE;
  live boolean;
  homeward boolean;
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
  bounded := app.bounded_command(capability_name, coalesce(requested, '{}'::jsonb));
  IF capability.id IS NULL OR bounded IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'its body has no action by that name that can run yet';
  END IF;
  homeward := bounded->>'action' = 'dock';
  UPDATE app.action_record SET approval_status = 'expired', finished_at = now(), updated_at = now(),
         blocked_reason = 'nobody answered in time', version = version + 1
  WHERE provider_id = body.id AND finished_at IS NULL AND approval_status = 'pending' AND expires_at <= now();
  IF homeward THEN
    -- Going home replaces anything not yet started, and may cut a running action short.
    UPDATE app.action_record SET approval_status = 'expired', finished_at = now(), updated_at = now(),
           blocked_reason = 'it was sent home instead', version = version + 1
    WHERE provider_id = body.id AND finished_at IS NULL AND command_status = 'not_claimed'
      AND coalesce(command->>'action', '') <> 'dock';
  END IF;
  IF EXISTS (SELECT 1 FROM app.action_record WHERE provider_id = body.id AND finished_at IS NULL
             AND (NOT homeward OR command->>'action' = 'dock')) THEN
    RAISE EXCEPTION USING ERRCODE = '55006', MESSAGE = CASE WHEN homeward THEN 'it is already on its way home'
                                                         ELSE 'the device already has an action waiting or running' END;
  END IF;

  SELECT * INTO world FROM app.environment WHERE organization_id = body.organization_id AND id = body.environment_id;
  live := world.director->>'mode' = 'live' AND app.director_in_hours(world.director, world.time_zone);

  -- Who asked, if the message is a recent one from a member who can approve,
  -- and it hasn't already authorized something.
  IF asked_in IS NOT NULL THEN
    SELECT m.sender_user_id INTO asker
    FROM app.channel_message AS m
    JOIN app.membership AS ms ON ms.organization_id = m.organization_id AND ms.user_id = m.sender_user_id
    WHERE m.id = asked_in AND m.organization_id = body.organization_id AND m.environment_id = body.environment_id
      AND m.sender_kind = 'member' AND m.created_at >= now() - interval '15 minutes'
      AND ms.status = 'active' AND ms.role IN ('administrator', 'operator')
      AND NOT EXISTS (SELECT 1 FROM app.action_record AS used WHERE used.asked_in_message_id = asked_in);
  END IF;
  -- Live, a tested action needs nobody; going home never does.
  live := asker IS NULL AND (homeward OR (live AND capability.status = 'available'));

  INSERT INTO app.action_record (organization_id, environment_id, provider_id, capability_id, mate_id, requested_by,
                                 purpose, parameters, stopping_condition, intended_result,
                                 approval_status, approval, command, expires_at, channel_message_id, asked_in_message_id)
  VALUES (body.organization_id, body.environment_id, body.id, capability.id, proposing_mate_id, 'mate',
          left(coalesce(nullif(btrim(reason), ''), 'Proposed in the Channel'), 500), coalesce(requested, '{}'::jsonb),
          bounded, jsonb_build_object('capability', capability_name),
          CASE WHEN asker IS NOT NULL OR live THEN 'approved' ELSE 'pending' END,
          CASE WHEN asker IS NOT NULL
                 THEN jsonb_build_object('by', asker, 'at', now(), 'how', 'asked in the Channel', 'message', asked_in)
               WHEN homeward THEN jsonb_build_object('at', now(), 'how', 'going home needs nobody')
               WHEN live THEN jsonb_build_object('at', now(), 'how', 'the World is live') END,
          bounded, now() + CASE WHEN asker IS NOT NULL OR live THEN interval '10 minutes' ELSE interval '30 minutes' END, message_id,
          CASE WHEN asker IS NULL THEN NULL ELSE asked_in END)
  RETURNING id INTO action_id;
  RETURN action_id;
END;
$$;

DROP FUNCTION app.movement_proposal_inputs(uuid, uuid);
DROP FUNCTION app.check_bounded_movement_command(app.provider, uuid, text, uuid, uuid, text, text);
DROP FUNCTION app.report_movement_capability_status(integer, text, text, text, text, text, jsonb, jsonb);
DROP FUNCTION app.request_movement_capability(uuid, uuid, text, boolean, jsonb, jsonb);
DROP FUNCTION app.sync_movement_exposure(uuid);
DROP TABLE app.movement_validation;
DROP TABLE app.movement_capability_configuration;
DROP TRIGGER action_record_keep_approved_command ON app.action_record;
DROP FUNCTION app.action_record_keep_approved_command();
ALTER TABLE app.action_record
  DROP CONSTRAINT action_record_approved_command_whole,
  DROP COLUMN approved_command_sha256,
  DROP COLUMN approved_command_json,
  DROP COLUMN action_bounds_id;
