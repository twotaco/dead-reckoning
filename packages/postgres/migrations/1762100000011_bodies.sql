-- Up Migration

-- A Mate lives in one World (Environment) and wraps at most one device, its
-- Body. A device with no Mate is a Shared Tool. Permissions are no longer
-- configured per Mate: a Mate may use its own Body and its World's Shared
-- Tools and External Sources, never another Mate's Body.

ALTER TABLE app.mate ADD COLUMN environment_id uuid;
UPDATE app.mate AS mate
SET environment_id = (
  SELECT environment.id FROM app.environment AS environment
  WHERE environment.organization_id = mate.organization_id
  ORDER BY environment.created_at, environment.id
  LIMIT 1
);
ALTER TABLE app.mate
  ALTER COLUMN environment_id SET NOT NULL,
  ADD CONSTRAINT mate_environment_fkey
    FOREIGN KEY (organization_id, environment_id) REFERENCES app.environment (organization_id, id),
  ADD CONSTRAINT mate_scope_key UNIQUE (organization_id, environment_id, id),
  DROP CONSTRAINT mate_organization_id_display_name_key,
  ADD CONSTRAINT mate_world_display_name_key UNIQUE (organization_id, environment_id, display_name),
  DROP COLUMN embodiment_label;

CREATE INDEX mate_scope_idx ON app.mate (organization_id, environment_id);

-- Mates are visible and writable within their World only.
DROP POLICY mate_select ON app.mate;
DROP POLICY mate_insert ON app.mate;
DROP POLICY mate_update ON app.mate;
CREATE POLICY mate_select ON app.mate
  FOR SELECT TO dead_reckoning_runtime
  USING (
    app.principal_has_environment_scope(organization_id, environment_id)
    AND app.current_principal_type() IN ('interactive_user', 'background_agent')
  );
CREATE POLICY mate_insert ON app.mate
  FOR INSERT TO dead_reckoning_runtime
  WITH CHECK (
    app.interactive_role_allows(organization_id, ARRAY['administrator'])
    AND app.principal_has_environment_scope(organization_id, environment_id)
    AND app.operation_is('tenant_admin')
  );
CREATE POLICY mate_update ON app.mate
  FOR UPDATE TO dead_reckoning_runtime
  USING (
    app.principal_has_environment_scope(organization_id, environment_id)
    AND (
      (app.interactive_role_allows(organization_id, ARRAY['administrator'])
        AND app.operation_is('tenant_admin'))
      OR (app.current_principal_type() = 'background_agent'
        AND app.operation_is('character_write', 'investigation_advance'))
    )
  )
  WITH CHECK (
    app.principal_has_environment_scope(organization_id, environment_id)
    AND (
      (app.interactive_role_allows(organization_id, ARRAY['administrator'])
        AND app.operation_is('tenant_admin'))
      OR (app.current_principal_type() = 'background_agent'
        AND app.operation_is('character_write', 'investigation_advance'))
    )
  );

-- A device as the owner registered it may combine several registry parts
-- (a Roomba with the Raspberry Pi and camera it carries). The primary model
-- stays on installed_device; the others are listed here.
CREATE TABLE app.installed_device_part (
  organization_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  provider_id uuid NOT NULL,
  device_model_id uuid NOT NULL REFERENCES catalog.device_model(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider_id, device_model_id),
  FOREIGN KEY (organization_id, environment_id, provider_id)
    REFERENCES app.installed_device (organization_id, environment_id, provider_id)
);

-- Owner changes to the registry's default Trigger settings; empty means defaults.
ALTER TABLE app.installed_device
  ADD COLUMN trigger_settings jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(trigger_settings) = 'object');

-- A Mate's Body: one device per Mate, one Mate per device.
CREATE TABLE app.embodiment (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  mate_id uuid NOT NULL UNIQUE,
  provider_id uuid NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, environment_id, mate_id)
    REFERENCES app.mate (organization_id, environment_id, id),
  FOREIGN KEY (organization_id, environment_id, provider_id)
    REFERENCES app.installed_device (organization_id, environment_id, provider_id)
);

CREATE INDEX embodiment_scope_idx ON app.embodiment (organization_id, environment_id);

GRANT SELECT, INSERT, DELETE ON app.installed_device_part, app.embodiment TO dead_reckoning_runtime;

ALTER TABLE app.installed_device_part ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.installed_device_part FORCE ROW LEVEL SECURITY;
ALTER TABLE app.embodiment ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.embodiment FORCE ROW LEVEL SECURITY;

CREATE POLICY installed_device_part_select ON app.installed_device_part
  FOR SELECT TO dead_reckoning_runtime
  USING (app.principal_has_environment_scope(organization_id, environment_id));
CREATE POLICY installed_device_part_insert ON app.installed_device_part
  FOR INSERT TO dead_reckoning_runtime
  WITH CHECK (
    app.interactive_role_allows(organization_id, ARRAY['administrator'])
    AND app.principal_has_environment_scope(organization_id, environment_id)
    AND app.operation_is('tenant_admin')
  );
CREATE POLICY installed_device_part_delete ON app.installed_device_part
  FOR DELETE TO dead_reckoning_runtime
  USING (
    app.interactive_role_allows(organization_id, ARRAY['administrator'])
    AND app.principal_has_environment_scope(organization_id, environment_id)
    AND app.operation_is('tenant_admin')
  );

CREATE POLICY embodiment_select ON app.embodiment
  FOR SELECT TO dead_reckoning_runtime
  USING (app.principal_has_environment_scope(organization_id, environment_id));
CREATE POLICY embodiment_insert ON app.embodiment
  FOR INSERT TO dead_reckoning_runtime
  WITH CHECK (
    app.interactive_role_allows(organization_id, ARRAY['administrator'])
    AND app.principal_has_environment_scope(organization_id, environment_id)
    AND app.operation_is('tenant_admin')
  );
CREATE POLICY embodiment_delete ON app.embodiment
  FOR DELETE TO dead_reckoning_runtime
  USING (
    app.interactive_role_allows(organization_id, ARRAY['administrator'])
    AND app.principal_has_environment_scope(organization_id, environment_id)
    AND app.operation_is('tenant_admin')
  );

COMMENT ON TABLE app.permission IS
  'Retired: permissions are derived from Bodies (app.embodiment). Kept so earlier records keep their references.';

-- Down Migration

COMMENT ON TABLE app.permission IS NULL;
DROP TABLE app.embodiment;
DROP TABLE app.installed_device_part;
ALTER TABLE app.installed_device DROP COLUMN trigger_settings;
DROP POLICY mate_update ON app.mate;
DROP POLICY mate_insert ON app.mate;
DROP POLICY mate_select ON app.mate;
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
DROP INDEX app.mate_scope_idx;
ALTER TABLE app.mate
  ADD COLUMN embodiment_label text,
  DROP CONSTRAINT mate_world_display_name_key,
  ADD CONSTRAINT mate_organization_id_display_name_key UNIQUE (organization_id, display_name),
  DROP CONSTRAINT mate_scope_key,
  DROP CONSTRAINT mate_environment_fkey,
  DROP COLUMN environment_id;
