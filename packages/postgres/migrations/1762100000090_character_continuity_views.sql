-- Up Migration

-- Character continuity views: members read a Mate's thoughts in the new
-- continuity endpoint. The existing mate_thought_select_background_agent policy
-- covers the character agent; this policy covers signed-in members.
CREATE POLICY mate_thought_select_member ON app.mate_thought
  FOR SELECT TO dead_reckoning_runtime
  USING (
    app.current_principal_type() = 'interactive_user'
    AND app.principal_has_environment_scope(organization_id, environment_id)
    AND app.operation_is('tenant_read', 'tenant_admin')
  );

-- Down Migration

DROP POLICY mate_thought_select_member ON app.mate_thought;
