-- Up Migration

-- This login role is intentionally created without a password. Provision its secret
-- outside migrations, then use it directly for tenant runtime connections.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'dead_reckoning_runtime'
  ) THEN
    CREATE ROLE dead_reckoning_runtime
      LOGIN
      NOSUPERUSER
      NOCREATEDB
      NOCREATEROLE
      NOINHERIT
      NOREPLICATION
      NOBYPASSRLS
      PASSWORD NULL;
  END IF;
END
$$;

-- Re-assert the attributes only when one is wrong. Managed hosts such as
-- Supabase do not let the non-superuser owner reapply attributes it set.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles
    WHERE rolname = 'dead_reckoning_runtime'
      AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolinherit
        OR rolreplication OR rolbypassrls)
  ) THEN
    ALTER ROLE dead_reckoning_runtime
      NOSUPERUSER
      NOCREATEDB
      NOCREATEROLE
      NOINHERIT
      NOREPLICATION
      NOBYPASSRLS;
  END IF;
END
$$;

-- Policy helpers inspect RLS-protected identity/scope tables. They run as the
-- migration owner, which must be a privileged setup identity and never a
-- runtime credential. Refuse a migration path that would make those helpers
-- recursively depend on their own policies.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_roles
    WHERE rolname = current_user
      AND (rolsuper OR rolbypassrls)
  ) THEN
    RAISE EXCEPTION
      'RLS migration owner must be superuser or BYPASSRLS; runtime credentials are forbidden';
  END IF;
END
$$;

REVOKE ALL ON SCHEMA app, catalog FROM PUBLIC;
GRANT USAGE ON SCHEMA app, catalog TO dead_reckoning_runtime;

REVOKE ALL ON ALL TABLES IN SCHEMA app, catalog FROM dead_reckoning_runtime;
GRANT SELECT ON catalog.device_model TO dead_reckoning_runtime;
GRANT SELECT ON ALL TABLES IN SCHEMA app TO dead_reckoning_runtime;
GRANT UPDATE ON app.organization TO dead_reckoning_runtime;
GRANT INSERT, UPDATE ON
  app.environment,
  app.membership,
  app.service_principal,
  app.service_principal_environment,
  app.mate,
  app.provider,
  app.installed_device,
  app.external_source,
  app.provider_capability,
  app.permission,
  app.investigation,
  app.processing_checkpoint,
  app.action_record
TO dead_reckoning_runtime;
GRANT INSERT ON app.observation TO dead_reckoning_runtime;

CREATE OR REPLACE FUNCTION app.context_uuid(setting_name text)
RETURNS uuid
LANGUAGE plpgsql
STABLE
SET search_path = pg_catalog
AS $$
DECLARE
  raw_value text;
BEGIN
  raw_value := pg_catalog.current_setting(setting_name, true);
  IF raw_value IS NULL OR raw_value = '' THEN
    RETURN NULL;
  END IF;
  RETURN raw_value::uuid;
EXCEPTION
  WHEN invalid_text_representation THEN
    RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION app.current_principal_type()
RETURNS text
LANGUAGE sql
STABLE
SET search_path = pg_catalog
AS $$
  SELECT CASE pg_catalog.current_setting('app.principal_type', true)
    WHEN 'interactive_user' THEN 'interactive_user'
    WHEN 'background_agent' THEN 'background_agent'
    WHEN 'environment_gateway' THEN 'environment_gateway'
    ELSE NULL
  END
$$;

CREATE OR REPLACE FUNCTION app.current_operation()
RETURNS text
LANGUAGE sql
STABLE
SET search_path = pg_catalog
AS $$
  SELECT NULLIF(pg_catalog.btrim(pg_catalog.current_setting('app.operation', true)), '')
$$;

CREATE OR REPLACE FUNCTION app.context_has_environment(target_environment_id uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SET search_path = pg_catalog
AS $$
DECLARE
  raw_value text;
  parsed_value jsonb;
BEGIN
  IF target_environment_id IS NULL THEN
    RETURN false;
  END IF;

  raw_value := pg_catalog.current_setting('app.environment_ids', true);
  IF raw_value IS NULL OR raw_value = '' THEN
    RETURN false;
  END IF;

  parsed_value := raw_value::jsonb;
  RETURN pg_catalog.jsonb_typeof(parsed_value) = 'array'
    AND parsed_value ? target_environment_id::text;
EXCEPTION
  WHEN OTHERS THEN
    RETURN false;
END;
$$;

CREATE OR REPLACE FUNCTION app.principal_has_organization_scope(
  target_organization_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  context_principal_id uuid := app.context_uuid('app.principal_id');
  context_organization_id uuid := app.context_uuid('app.organization_id');
  context_principal_type text := app.current_principal_type();
BEGIN
  IF target_organization_id IS NULL
    OR context_principal_id IS NULL
    OR context_organization_id IS DISTINCT FROM target_organization_id
    OR context_principal_type IS NULL
    OR app.current_operation() IS NULL
  THEN
    RETURN false;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM app.organization AS organization
    WHERE organization.id = target_organization_id
      AND organization.status = 'active'
  ) THEN
    RETURN false;
  END IF;

  IF context_principal_type = 'interactive_user' THEN
    RETURN EXISTS (
      SELECT 1
      FROM app.app_user AS app_user
      JOIN app.membership AS membership
        ON membership.user_id = app_user.id
      WHERE app_user.id = context_principal_id
        AND app_user.status = 'active'
        AND membership.organization_id = target_organization_id
        AND membership.status = 'active'
    );
  END IF;

  RETURN EXISTS (
    SELECT 1
    FROM app.service_principal AS service_principal
    WHERE service_principal.id = context_principal_id
      AND service_principal.organization_id = target_organization_id
      AND service_principal.kind = context_principal_type
      AND service_principal.status = 'active'
  );
END;
$$;

CREATE OR REPLACE FUNCTION app.principal_has_environment_scope(
  target_organization_id uuid,
  target_environment_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  context_principal_id uuid := app.context_uuid('app.principal_id');
  context_principal_type text := app.current_principal_type();
BEGIN
  IF NOT app.principal_has_organization_scope(target_organization_id)
    OR NOT app.context_has_environment(target_environment_id)
    OR NOT EXISTS (
      SELECT 1
      FROM app.environment AS environment
      WHERE environment.organization_id = target_organization_id
        AND environment.id = target_environment_id
        AND environment.status = 'active'
    )
  THEN
    RETURN false;
  END IF;

  IF context_principal_type = 'interactive_user' THEN
    RETURN true;
  END IF;

  RETURN EXISTS (
    SELECT 1
    FROM app.service_principal_environment AS principal_environment
    WHERE principal_environment.organization_id = target_organization_id
      AND principal_environment.service_principal_id = context_principal_id
      AND principal_environment.environment_id = target_environment_id
  );
END;
$$;

CREATE OR REPLACE FUNCTION app.interactive_role_allows(
  target_organization_id uuid,
  allowed_roles text[]
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
  SELECT app.current_principal_type() = 'interactive_user'
    AND app.principal_has_organization_scope(target_organization_id)
    AND EXISTS (
      SELECT 1
      FROM app.membership AS membership
      WHERE membership.organization_id = target_organization_id
        AND membership.user_id = app.context_uuid('app.principal_id')
        AND membership.status = 'active'
        AND membership.role = ANY (allowed_roles)
    )
$$;

CREATE OR REPLACE FUNCTION app.operation_is(VARIADIC allowed_operations text[])
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = pg_catalog
AS $$
  SELECT app.current_operation() = ANY (allowed_operations)
$$;

REVOKE ALL ON FUNCTION app.context_uuid(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.current_principal_type() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.current_operation() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.context_has_environment(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.principal_has_organization_scope(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.principal_has_environment_scope(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.interactive_role_allows(uuid, text[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.operation_is(text[]) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION app.context_uuid(text) TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.current_principal_type() TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.current_operation() TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.context_has_environment(uuid) TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.principal_has_organization_scope(uuid) TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.principal_has_environment_scope(uuid, uuid) TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.interactive_role_allows(uuid, text[]) TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.operation_is(text[]) TO dead_reckoning_runtime;

ALTER TABLE app.organization ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.organization FORCE ROW LEVEL SECURITY;
ALTER TABLE app.environment ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.environment FORCE ROW LEVEL SECURITY;
ALTER TABLE app.app_user ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.app_user FORCE ROW LEVEL SECURITY;
ALTER TABLE app.membership ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.membership FORCE ROW LEVEL SECURITY;
ALTER TABLE app.service_principal ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.service_principal FORCE ROW LEVEL SECURITY;
ALTER TABLE app.service_principal_environment ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.service_principal_environment FORCE ROW LEVEL SECURITY;
ALTER TABLE app.mate ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.mate FORCE ROW LEVEL SECURITY;
ALTER TABLE app.provider ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.provider FORCE ROW LEVEL SECURITY;
ALTER TABLE app.installed_device ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.installed_device FORCE ROW LEVEL SECURITY;
ALTER TABLE app.external_source ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.external_source FORCE ROW LEVEL SECURITY;
ALTER TABLE app.provider_capability ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.provider_capability FORCE ROW LEVEL SECURITY;
ALTER TABLE app.permission ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.permission FORCE ROW LEVEL SECURITY;
ALTER TABLE app.observation ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.observation FORCE ROW LEVEL SECURITY;
ALTER TABLE app.investigation ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.investigation FORCE ROW LEVEL SECURITY;
ALTER TABLE app.processing_checkpoint ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.processing_checkpoint FORCE ROW LEVEL SECURITY;
ALTER TABLE app.action_record ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.action_record FORCE ROW LEVEL SECURITY;

CREATE POLICY organization_select ON app.organization
  FOR SELECT TO dead_reckoning_runtime
  USING (app.principal_has_organization_scope(id));
CREATE POLICY organization_update ON app.organization
  FOR UPDATE TO dead_reckoning_runtime
  USING (
    app.interactive_role_allows(id, ARRAY['administrator'])
    AND app.operation_is('tenant_admin')
  )
  WITH CHECK (
    app.interactive_role_allows(id, ARRAY['administrator'])
    AND app.operation_is('tenant_admin')
  );

CREATE POLICY environment_select ON app.environment
  FOR SELECT TO dead_reckoning_runtime
  USING (app.principal_has_environment_scope(organization_id, id));
CREATE POLICY environment_insert ON app.environment
  FOR INSERT TO dead_reckoning_runtime
  WITH CHECK (
    app.interactive_role_allows(organization_id, ARRAY['administrator'])
    AND app.operation_is('tenant_admin')
  );
CREATE POLICY environment_update ON app.environment
  FOR UPDATE TO dead_reckoning_runtime
  USING (
    app.interactive_role_allows(organization_id, ARRAY['administrator'])
    AND app.operation_is('tenant_admin')
  )
  WITH CHECK (
    app.interactive_role_allows(organization_id, ARRAY['administrator'])
    AND app.operation_is('tenant_admin')
  );

CREATE POLICY app_user_select_self ON app.app_user
  FOR SELECT TO dead_reckoning_runtime
  USING (
    app.current_principal_type() = 'interactive_user'
    AND id = app.context_uuid('app.principal_id')
    AND app.current_operation() IS NOT NULL
  );

CREATE POLICY membership_select ON app.membership
  FOR SELECT TO dead_reckoning_runtime
  USING (
    app.current_principal_type() = 'interactive_user'
    AND app.principal_has_organization_scope(organization_id)
  );
CREATE POLICY membership_insert ON app.membership
  FOR INSERT TO dead_reckoning_runtime
  WITH CHECK (
    app.interactive_role_allows(organization_id, ARRAY['administrator'])
    AND app.operation_is('tenant_admin')
  );
CREATE POLICY membership_update ON app.membership
  FOR UPDATE TO dead_reckoning_runtime
  USING (
    app.interactive_role_allows(organization_id, ARRAY['administrator'])
    AND app.operation_is('tenant_admin')
  )
  WITH CHECK (
    app.interactive_role_allows(organization_id, ARRAY['administrator'])
    AND app.operation_is('tenant_admin')
  );

CREATE POLICY service_principal_select ON app.service_principal
  FOR SELECT TO dead_reckoning_runtime
  USING (
    (id = app.context_uuid('app.principal_id')
      AND app.principal_has_organization_scope(organization_id))
    OR (
      app.interactive_role_allows(organization_id, ARRAY['administrator'])
      AND app.operation_is('tenant_admin')
    )
  );
CREATE POLICY service_principal_insert ON app.service_principal
  FOR INSERT TO dead_reckoning_runtime
  WITH CHECK (
    app.interactive_role_allows(organization_id, ARRAY['administrator'])
    AND app.operation_is('tenant_admin')
  );
CREATE POLICY service_principal_update ON app.service_principal
  FOR UPDATE TO dead_reckoning_runtime
  USING (
    app.interactive_role_allows(organization_id, ARRAY['administrator'])
    AND app.operation_is('tenant_admin')
  )
  WITH CHECK (
    app.interactive_role_allows(organization_id, ARRAY['administrator'])
    AND app.operation_is('tenant_admin')
  );

CREATE POLICY service_principal_environment_select ON app.service_principal_environment
  FOR SELECT TO dead_reckoning_runtime
  USING (
    (service_principal_id = app.context_uuid('app.principal_id')
      AND app.principal_has_environment_scope(organization_id, environment_id))
    OR (
      app.interactive_role_allows(organization_id, ARRAY['administrator'])
      AND app.operation_is('tenant_admin')
    )
  );
CREATE POLICY service_principal_environment_insert ON app.service_principal_environment
  FOR INSERT TO dead_reckoning_runtime
  WITH CHECK (
    app.interactive_role_allows(organization_id, ARRAY['administrator'])
    AND app.principal_has_environment_scope(organization_id, environment_id)
    AND app.operation_is('tenant_admin')
  );
CREATE POLICY service_principal_environment_update ON app.service_principal_environment
  FOR UPDATE TO dead_reckoning_runtime
  USING (
    app.interactive_role_allows(organization_id, ARRAY['administrator'])
    AND app.operation_is('tenant_admin')
  )
  WITH CHECK (
    app.interactive_role_allows(organization_id, ARRAY['administrator'])
    AND app.principal_has_environment_scope(organization_id, environment_id)
    AND app.operation_is('tenant_admin')
  );

CREATE POLICY mate_select ON app.mate
  FOR SELECT TO dead_reckoning_runtime
  USING (
    app.principal_has_organization_scope(organization_id)
    AND app.current_principal_type() IN ('interactive_user', 'background_agent')
  );
CREATE POLICY mate_insert ON app.mate
  FOR INSERT TO dead_reckoning_runtime
  WITH CHECK (
    app.interactive_role_allows(organization_id, ARRAY['administrator'])
    AND app.operation_is('tenant_admin')
  );
CREATE POLICY mate_update ON app.mate
  FOR UPDATE TO dead_reckoning_runtime
  USING (
    (app.interactive_role_allows(organization_id, ARRAY['administrator'])
      AND app.operation_is('tenant_admin'))
    OR (app.current_principal_type() = 'background_agent'
      AND app.principal_has_organization_scope(organization_id)
      AND app.operation_is('character_write', 'investigation_advance'))
  )
  WITH CHECK (
    (app.interactive_role_allows(organization_id, ARRAY['administrator'])
      AND app.operation_is('tenant_admin'))
    OR (app.current_principal_type() = 'background_agent'
      AND app.principal_has_organization_scope(organization_id)
      AND app.operation_is('character_write', 'investigation_advance'))
  );

CREATE POLICY provider_select ON app.provider
  FOR SELECT TO dead_reckoning_runtime
  USING (app.principal_has_environment_scope(organization_id, environment_id));
CREATE POLICY provider_insert ON app.provider
  FOR INSERT TO dead_reckoning_runtime
  WITH CHECK (
    app.interactive_role_allows(organization_id, ARRAY['administrator'])
    AND app.principal_has_environment_scope(organization_id, environment_id)
    AND app.operation_is('tenant_admin')
  );
CREATE POLICY provider_update ON app.provider
  FOR UPDATE TO dead_reckoning_runtime
  USING (
    app.interactive_role_allows(organization_id, ARRAY['administrator'])
    AND app.operation_is('tenant_admin')
  )
  WITH CHECK (
    app.interactive_role_allows(organization_id, ARRAY['administrator'])
    AND app.principal_has_environment_scope(organization_id, environment_id)
    AND app.operation_is('tenant_admin')
  );

CREATE POLICY installed_device_select ON app.installed_device
  FOR SELECT TO dead_reckoning_runtime
  USING (app.principal_has_environment_scope(organization_id, environment_id));
CREATE POLICY installed_device_insert ON app.installed_device
  FOR INSERT TO dead_reckoning_runtime
  WITH CHECK (
    app.interactive_role_allows(organization_id, ARRAY['administrator'])
    AND app.principal_has_environment_scope(organization_id, environment_id)
    AND app.operation_is('tenant_admin')
  );
CREATE POLICY installed_device_update ON app.installed_device
  FOR UPDATE TO dead_reckoning_runtime
  USING (
    app.interactive_role_allows(organization_id, ARRAY['administrator'])
    AND app.operation_is('tenant_admin')
  )
  WITH CHECK (
    app.interactive_role_allows(organization_id, ARRAY['administrator'])
    AND app.principal_has_environment_scope(organization_id, environment_id)
    AND app.operation_is('tenant_admin')
  );

CREATE POLICY external_source_select ON app.external_source
  FOR SELECT TO dead_reckoning_runtime
  USING (app.principal_has_environment_scope(organization_id, environment_id));
CREATE POLICY external_source_insert ON app.external_source
  FOR INSERT TO dead_reckoning_runtime
  WITH CHECK (
    app.interactive_role_allows(organization_id, ARRAY['administrator'])
    AND app.principal_has_environment_scope(organization_id, environment_id)
    AND app.operation_is('tenant_admin')
  );
CREATE POLICY external_source_update ON app.external_source
  FOR UPDATE TO dead_reckoning_runtime
  USING (
    app.interactive_role_allows(organization_id, ARRAY['administrator'])
    AND app.operation_is('tenant_admin')
  )
  WITH CHECK (
    app.interactive_role_allows(organization_id, ARRAY['administrator'])
    AND app.principal_has_environment_scope(organization_id, environment_id)
    AND app.operation_is('tenant_admin')
  );

CREATE POLICY provider_capability_select ON app.provider_capability
  FOR SELECT TO dead_reckoning_runtime
  USING (app.principal_has_environment_scope(organization_id, environment_id));
CREATE POLICY provider_capability_insert ON app.provider_capability
  FOR INSERT TO dead_reckoning_runtime
  WITH CHECK (
    app.interactive_role_allows(organization_id, ARRAY['administrator'])
    AND app.principal_has_environment_scope(organization_id, environment_id)
    AND app.operation_is('tenant_admin')
  );
CREATE POLICY provider_capability_update ON app.provider_capability
  FOR UPDATE TO dead_reckoning_runtime
  USING (
    app.interactive_role_allows(organization_id, ARRAY['administrator'])
    AND app.operation_is('tenant_admin')
  )
  WITH CHECK (
    app.interactive_role_allows(organization_id, ARRAY['administrator'])
    AND app.principal_has_environment_scope(organization_id, environment_id)
    AND app.operation_is('tenant_admin')
  );

CREATE POLICY permission_select ON app.permission
  FOR SELECT TO dead_reckoning_runtime
  USING (app.principal_has_environment_scope(organization_id, environment_id));
CREATE POLICY permission_insert ON app.permission
  FOR INSERT TO dead_reckoning_runtime
  WITH CHECK (
    app.interactive_role_allows(organization_id, ARRAY['administrator'])
    AND app.principal_has_environment_scope(organization_id, environment_id)
    AND app.operation_is('tenant_admin')
  );
CREATE POLICY permission_update ON app.permission
  FOR UPDATE TO dead_reckoning_runtime
  USING (
    app.interactive_role_allows(organization_id, ARRAY['administrator'])
    AND app.operation_is('tenant_admin')
  )
  WITH CHECK (
    app.interactive_role_allows(organization_id, ARRAY['administrator'])
    AND app.principal_has_environment_scope(organization_id, environment_id)
    AND app.operation_is('tenant_admin')
  );

CREATE POLICY observation_select ON app.observation
  FOR SELECT TO dead_reckoning_runtime
  USING (app.principal_has_environment_scope(organization_id, environment_id));
CREATE POLICY observation_insert ON app.observation
  FOR INSERT TO dead_reckoning_runtime
  WITH CHECK (
    app.principal_has_environment_scope(organization_id, environment_id)
    AND app.operation_is('observation_ingest')
    AND (
      app.current_principal_type() = 'environment_gateway'
      OR app.interactive_role_allows(
        organization_id,
        ARRAY['administrator', 'operator']
      )
    )
  );

CREATE POLICY investigation_select ON app.investigation
  FOR SELECT TO dead_reckoning_runtime
  USING (app.principal_has_environment_scope(organization_id, environment_id));
CREATE POLICY investigation_insert ON app.investigation
  FOR INSERT TO dead_reckoning_runtime
  WITH CHECK (
    app.principal_has_environment_scope(organization_id, environment_id)
    AND app.operation_is('investigation_advance')
    AND (
      app.current_principal_type() = 'background_agent'
      OR app.interactive_role_allows(
        organization_id,
        ARRAY['administrator', 'operator']
      )
    )
  );
CREATE POLICY investigation_update ON app.investigation
  FOR UPDATE TO dead_reckoning_runtime
  USING (
    app.principal_has_environment_scope(organization_id, environment_id)
    AND app.operation_is('investigation_advance')
    AND (
      app.current_principal_type() = 'background_agent'
      OR app.interactive_role_allows(
        organization_id,
        ARRAY['administrator', 'operator']
      )
    )
  )
  WITH CHECK (
    app.principal_has_environment_scope(organization_id, environment_id)
    AND app.operation_is('investigation_advance')
    AND (
      app.current_principal_type() = 'background_agent'
      OR app.interactive_role_allows(
        organization_id,
        ARRAY['administrator', 'operator']
      )
    )
  );

CREATE POLICY processing_checkpoint_select ON app.processing_checkpoint
  FOR SELECT TO dead_reckoning_runtime
  USING (app.principal_has_environment_scope(organization_id, environment_id));
CREATE POLICY processing_checkpoint_insert ON app.processing_checkpoint
  FOR INSERT TO dead_reckoning_runtime
  WITH CHECK (
    app.current_principal_type() = 'background_agent'
    AND app.principal_has_environment_scope(organization_id, environment_id)
    AND app.operation_is('investigation_advance')
  );
CREATE POLICY processing_checkpoint_update ON app.processing_checkpoint
  FOR UPDATE TO dead_reckoning_runtime
  USING (
    app.current_principal_type() = 'background_agent'
    AND app.principal_has_environment_scope(organization_id, environment_id)
    AND app.operation_is('investigation_advance')
  )
  WITH CHECK (
    app.current_principal_type() = 'background_agent'
    AND app.principal_has_environment_scope(organization_id, environment_id)
    AND app.operation_is('investigation_advance')
  );

CREATE POLICY action_record_select ON app.action_record
  FOR SELECT TO dead_reckoning_runtime
  USING (app.principal_has_environment_scope(organization_id, environment_id));
CREATE POLICY action_record_insert ON app.action_record
  FOR INSERT TO dead_reckoning_runtime
  WITH CHECK (
    app.current_principal_type() = 'background_agent'
    AND app.principal_has_environment_scope(organization_id, environment_id)
    AND app.operation_is('investigation_advance')
  );
CREATE POLICY action_record_update ON app.action_record
  FOR UPDATE TO dead_reckoning_runtime
  USING (
    app.principal_has_environment_scope(organization_id, environment_id)
    AND (
      (app.current_principal_type() = 'background_agent'
        AND app.operation_is('investigation_advance'))
      OR (app.current_principal_type() = 'environment_gateway'
        AND app.operation_is('action_claim', 'action_result'))
      OR (app.interactive_role_allows(
          organization_id,
          ARRAY['administrator', 'operator']
        ) AND app.operation_is('action_approval'))
    )
  )
  WITH CHECK (
    app.principal_has_environment_scope(organization_id, environment_id)
    AND (
      (app.current_principal_type() = 'background_agent'
        AND app.operation_is('investigation_advance'))
      OR (app.current_principal_type() = 'environment_gateway'
        AND app.operation_is('action_claim', 'action_result'))
      OR (app.interactive_role_allows(
          organization_id,
          ARRAY['administrator', 'operator']
        ) AND app.operation_is('action_approval'))
    )
  );

-- Down Migration

DROP POLICY action_record_update ON app.action_record;
DROP POLICY action_record_insert ON app.action_record;
DROP POLICY action_record_select ON app.action_record;
DROP POLICY processing_checkpoint_update ON app.processing_checkpoint;
DROP POLICY processing_checkpoint_insert ON app.processing_checkpoint;
DROP POLICY processing_checkpoint_select ON app.processing_checkpoint;
DROP POLICY investigation_update ON app.investigation;
DROP POLICY investigation_insert ON app.investigation;
DROP POLICY investigation_select ON app.investigation;
DROP POLICY observation_insert ON app.observation;
DROP POLICY observation_select ON app.observation;
DROP POLICY permission_update ON app.permission;
DROP POLICY permission_insert ON app.permission;
DROP POLICY permission_select ON app.permission;
DROP POLICY provider_capability_update ON app.provider_capability;
DROP POLICY provider_capability_insert ON app.provider_capability;
DROP POLICY provider_capability_select ON app.provider_capability;
DROP POLICY external_source_update ON app.external_source;
DROP POLICY external_source_insert ON app.external_source;
DROP POLICY external_source_select ON app.external_source;
DROP POLICY installed_device_update ON app.installed_device;
DROP POLICY installed_device_insert ON app.installed_device;
DROP POLICY installed_device_select ON app.installed_device;
DROP POLICY provider_update ON app.provider;
DROP POLICY provider_insert ON app.provider;
DROP POLICY provider_select ON app.provider;
DROP POLICY mate_update ON app.mate;
DROP POLICY mate_insert ON app.mate;
DROP POLICY mate_select ON app.mate;
DROP POLICY service_principal_environment_update ON app.service_principal_environment;
DROP POLICY service_principal_environment_insert ON app.service_principal_environment;
DROP POLICY service_principal_environment_select ON app.service_principal_environment;
DROP POLICY service_principal_update ON app.service_principal;
DROP POLICY service_principal_insert ON app.service_principal;
DROP POLICY service_principal_select ON app.service_principal;
DROP POLICY membership_update ON app.membership;
DROP POLICY membership_insert ON app.membership;
DROP POLICY membership_select ON app.membership;
DROP POLICY app_user_select_self ON app.app_user;
DROP POLICY environment_update ON app.environment;
DROP POLICY environment_insert ON app.environment;
DROP POLICY environment_select ON app.environment;
DROP POLICY organization_update ON app.organization;
DROP POLICY organization_select ON app.organization;

ALTER TABLE app.action_record DISABLE ROW LEVEL SECURITY;
ALTER TABLE app.processing_checkpoint DISABLE ROW LEVEL SECURITY;
ALTER TABLE app.investigation DISABLE ROW LEVEL SECURITY;
ALTER TABLE app.observation DISABLE ROW LEVEL SECURITY;
ALTER TABLE app.permission DISABLE ROW LEVEL SECURITY;
ALTER TABLE app.provider_capability DISABLE ROW LEVEL SECURITY;
ALTER TABLE app.external_source DISABLE ROW LEVEL SECURITY;
ALTER TABLE app.installed_device DISABLE ROW LEVEL SECURITY;
ALTER TABLE app.provider DISABLE ROW LEVEL SECURITY;
ALTER TABLE app.mate DISABLE ROW LEVEL SECURITY;
ALTER TABLE app.service_principal_environment DISABLE ROW LEVEL SECURITY;
ALTER TABLE app.service_principal DISABLE ROW LEVEL SECURITY;
ALTER TABLE app.membership DISABLE ROW LEVEL SECURITY;
ALTER TABLE app.app_user DISABLE ROW LEVEL SECURITY;
ALTER TABLE app.environment DISABLE ROW LEVEL SECURITY;
ALTER TABLE app.organization DISABLE ROW LEVEL SECURITY;

DROP FUNCTION app.operation_is(text[]);
DROP FUNCTION app.interactive_role_allows(uuid, text[]);
DROP FUNCTION app.principal_has_environment_scope(uuid, uuid);
DROP FUNCTION app.principal_has_organization_scope(uuid);
DROP FUNCTION app.context_has_environment(uuid);
DROP FUNCTION app.current_operation();
DROP FUNCTION app.current_principal_type();
DROP FUNCTION app.context_uuid(text);

REVOKE ALL ON ALL TABLES IN SCHEMA app, catalog FROM dead_reckoning_runtime;
REVOKE USAGE ON SCHEMA app, catalog FROM dead_reckoning_runtime;
DROP ROLE dead_reckoning_runtime;
