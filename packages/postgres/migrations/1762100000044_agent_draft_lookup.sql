-- Up Migration

-- ─────────────────────────────────────────────────────────────────────────────
-- Setup-focused Animates MCP tools, task group 4: what a draft tool checks
-- before it stores a proposal.
--
-- An Agent Client has no table access, so the draft tools cannot look up a
-- registry model, a Gateway or a device themselves. This one function answers
-- the questions the web app's add-device and add-Mate actions ask, for the one
-- World of the connection, and returns only yes, no and canonical registry slugs.
-- ─────────────────────────────────────────────────────────────────────────────

CREATE FUNCTION app.agent_draft_lookup(
  model_key text,
  part_keys text[],
  gateway_key uuid,
  device_key uuid
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = app, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  s record;
  v_model catalog.device_model%ROWTYPE;
BEGIN
  -- Requires an agent_client, a draft operation, one World and an active connection.
  SELECT * INTO s FROM app.agent_read_scope('draft_device_setup', 'draft_mate_onboarding');

  -- Registry models are found by slug, or by id when a model has no slug, as the web app finds them.
  IF model_key IS NOT NULL THEN
    SELECT * INTO v_model FROM catalog.device_model AS m WHERE m.slug = model_key OR m.id::text = model_key;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'model', CASE WHEN v_model.id IS NULL THEN NULL ELSE coalesce(v_model.slug, v_model.id::text) END,
    -- One entry per part key, in order: the canonical slug, or null when it is not in the registry.
    'parts', coalesce((
      SELECT pg_catalog.jsonb_agg(
          (SELECT coalesce(pm.slug, pm.id::text) FROM catalog.device_model AS pm WHERE pm.slug = k.key OR pm.id::text = k.key)
          ORDER BY k.position)
        FROM pg_catalog.unnest(coalesce(part_keys, '{}'::text[])) WITH ORDINALITY AS k(key, position)), '[]'::jsonb),
    'reachedByGateway', coalesce((
      SELECT pg_catalog.bool_or(pg_catalog.jsonb_typeof(way.value -> 'reachedBy') = 'array' AND (way.value -> 'reachedBy') ? 'gateway')
        FROM pg_catalog.jsonb_array_elements(
          CASE WHEN pg_catalog.jsonb_typeof(v_model.connections) = 'array' THEN v_model.connections ELSE '[]'::jsonb END) AS way(value)), false),
    'gatewayInWorld', CASE WHEN gateway_key IS NULL THEN NULL ELSE EXISTS (
      SELECT 1 FROM app.gateway AS g
       WHERE g.organization_id = s.organization_id AND g.environment_id = s.environment_id
         AND g.id = gateway_key AND g.removed_at IS NULL) END,
    'deviceInWorld', CASE WHEN device_key IS NULL THEN NULL ELSE EXISTS (
      SELECT 1 FROM app.installed_device AS d
        JOIN app.provider AS p
          ON p.id = d.provider_id AND p.organization_id = d.organization_id AND p.environment_id = d.environment_id
       WHERE d.organization_id = s.organization_id AND d.environment_id = s.environment_id
         AND d.provider_id = device_key AND p.removed_at IS NULL) END,
    'deviceHasMate', CASE WHEN device_key IS NULL THEN NULL ELSE EXISTS (
      SELECT 1 FROM app.embodiment AS b
       WHERE b.organization_id = s.organization_id AND b.environment_id = s.environment_id
         AND b.provider_id = device_key) END
  );
END;
$$;

REVOKE ALL ON FUNCTION app.agent_draft_lookup(text, text[], uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.agent_draft_lookup(text, text[], uuid, uuid) TO dead_reckoning_runtime;

-- Down Migration

DROP FUNCTION app.agent_draft_lookup(text, text[], uuid, uuid);
