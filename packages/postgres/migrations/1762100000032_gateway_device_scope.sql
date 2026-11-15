-- Up Migration

-- A home Gateway (a principal with a non-removed row in app.gateway) may speak
-- for one assigned device at a time, but the policies that let an
-- environment_gateway write observations, media and action records were written
-- for Controllers and let any such principal act World-wide. This migration
-- narrows them for a home Gateway only. A Controller is not a home Gateway (it
-- has no app.gateway row), so nothing changes for it. No existing policy is
-- changed: the new ones are RESTRICTIVE, so they only ever remove access.

CREATE OR REPLACE FUNCTION app.current_principal_is_home_gateway()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
  SELECT app.current_principal_type() = 'environment_gateway'
    AND EXISTS (
      SELECT 1 FROM app.gateway AS gateway
      WHERE gateway.service_principal_id = app.context_uuid('app.principal_id')
        AND gateway.organization_id = app.context_uuid('app.organization_id')
        AND gateway.removed_at IS NULL
    )
$$;

COMMENT ON FUNCTION app.current_principal_is_home_gateway() IS
  'True when the current principal is a home Gateway (has a non-removed app.gateway row), not a Controller.';

REVOKE ALL ON FUNCTION app.current_principal_is_home_gateway() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.current_principal_is_home_gateway() TO dead_reckoning_runtime;

-- An observation from a home Gateway must be for the device its request names.
CREATE POLICY observation_insert_home_gateway ON app.observation
  AS RESTRICTIVE FOR INSERT TO dead_reckoning_runtime
  WITH CHECK (
    NOT app.current_principal_is_home_gateway()
    OR provider_id = app.current_controller_provider()
  );

-- Media has no device column, so a home Gateway may register or finalize media
-- only while its request names a device assigned to it.
CREATE POLICY media_object_insert_home_gateway ON app.media_object
  AS RESTRICTIVE FOR INSERT TO dead_reckoning_runtime
  WITH CHECK (
    NOT app.current_principal_is_home_gateway()
    OR app.current_controller_provider() IS NOT NULL
  );
CREATE POLICY media_object_update_home_gateway ON app.media_object
  AS RESTRICTIVE FOR UPDATE TO dead_reckoning_runtime
  USING (
    NOT app.current_principal_is_home_gateway()
    OR app.current_controller_provider() IS NOT NULL
  )
  WITH CHECK (
    NOT app.current_principal_is_home_gateway()
    OR app.current_controller_provider() IS NOT NULL
  );

-- A home Gateway never claims or runs device actions.
CREATE POLICY action_record_update_home_gateway ON app.action_record
  AS RESTRICTIVE FOR UPDATE TO dead_reckoning_runtime
  USING (NOT app.current_principal_is_home_gateway())
  WITH CHECK (NOT app.current_principal_is_home_gateway());

-- validate_runtime_context as migration 31 left it, plus one refusal: a home
-- Gateway may not run under action_claim or action_result. The claim and result
-- functions run as definer, so the refusal belongs here, where every runtime
-- transaction passes.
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

  -- A home Gateway never claims or runs device actions.
  IF context_principal_type = 'environment_gateway'
    AND app.current_operation() IN ('action_claim', 'action_result')
    AND app.current_principal_is_home_gateway()
  THEN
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

-- Down Migration

DROP POLICY action_record_update_home_gateway ON app.action_record;
DROP POLICY media_object_update_home_gateway ON app.media_object;
DROP POLICY media_object_insert_home_gateway ON app.media_object;
DROP POLICY observation_insert_home_gateway ON app.observation;
-- Restore app.validate_runtime_context() from migration 1762100000031 before
-- running this, then:
DROP FUNCTION app.current_principal_is_home_gateway();
