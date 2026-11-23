-- Up Migration

-- Bounded movement is tested by its Movement Validation.
--
-- On 23 November 2026 a Mate whose Body had passed its Movement Validation was told its step-by-step movement was "not
-- working": the capability was exposed as `unverified` and nothing ever marked it tested (only the owner's Try it does,
-- and bounded movement has none). So the Mate chose another action, and in a live World it could never move on its own.
-- This migration makes a passed Movement Validation count as the test: when the capability is exposed, an untried one
-- becomes `available`. A tried one keeps its status. Every configured Body is synced once, so it applies at once.
--
-- Function replaced, an exact copy of its latest form with only the lines marked "changed":
--   app.sync_movement_exposure(uuid)   1762100000035

CREATE OR REPLACE FUNCTION app.sync_movement_exposure(target_provider_id uuid)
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
    -- changed: a passed Movement Validation is this action's test, so it is tested (available) once exposed. A later
    -- try that failed (unavailable) is kept; the validation only ever promotes an action nobody has tried yet.
    INSERT INTO app.provider_capability (organization_id, environment_id, provider_id, name, kind, status,
                                         behavior_checked, observed_result, evidence_time)
    VALUES (cfg.organization_id, cfg.environment_id, cfg.provider_id, 'local.action.bounded-movement-sequence',
            'physical_action', 'available', 'Movement Validation', 'Its Movement Validation passed.', now())
    ON CONFLICT (organization_id, environment_id, provider_id, name) DO UPDATE
      SET removed_at = NULL, updated_at = now(),
          status = CASE WHEN provider_capability.status = 'unverified' THEN 'available' ELSE provider_capability.status END,
          behavior_checked = CASE WHEN provider_capability.status = 'unverified' THEN 'Movement Validation' ELSE provider_capability.behavior_checked END,
          observed_result = CASE WHEN provider_capability.status = 'unverified' THEN 'Its Movement Validation passed.' ELSE provider_capability.observed_result END,
          evidence_time = CASE WHEN provider_capability.status = 'unverified' THEN now() ELSE provider_capability.evidence_time END;
  ELSE
    UPDATE app.provider_capability SET removed_at = now(), updated_at = now()
    WHERE provider_id = cfg.provider_id AND name = 'local.action.bounded-movement-sequence' AND removed_at IS NULL;
  END IF;
END;
$$;


DO $$
DECLARE configured uuid;
BEGIN
  FOR configured IN SELECT provider_id FROM app.movement_capability_configuration LOOP
    PERFORM app.sync_movement_exposure(configured);
  END LOOP;
END;
$$;

-- Down Migration

CREATE OR REPLACE FUNCTION app.sync_movement_exposure(target_provider_id uuid)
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

