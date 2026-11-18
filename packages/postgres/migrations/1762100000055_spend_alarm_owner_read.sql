-- Up Migration

-- Mates Choose When to Speak, the Spend_Alarm: the World's owner reads the World's own model usage so the
-- alarm can compare today's tokens with the limit. Before this, only an Agent Client with the diagnostics
-- operation could read these records. This adds one SELECT policy and changes no other policy or grant.
CREATE POLICY model_usage_record_select_world_owner ON app.model_usage_record
  FOR SELECT TO dead_reckoning_runtime
  USING (
    app.current_principal_type() = 'interactive_user'
    AND app.principal_has_environment_scope(organization_id, environment_id)
    AND app.interactive_role_allows(organization_id, ARRAY['administrator'])
    AND app.operation_is('tenant_admin')
  );

-- Down Migration

DROP POLICY model_usage_record_select_world_owner ON app.model_usage_record;
