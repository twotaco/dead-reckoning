-- Up Migration

-- What the Gateway API needs beyond migration 31, both keyed by the token's
-- hash like app.resolve_gateway, so a Gateway needs no session to call them.

-- A Gateway asking for its devices counts as seen, and says which protocols,
-- at which versions, it speaks. A null list leaves what it last said.
-- Returns false for a token that is not a current Gateway's.
CREATE OR REPLACE FUNCTION app.touch_gateway(token_digest bytea, protocols jsonb DEFAULT NULL)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
BEGIN
  IF protocols IS NOT NULL AND (jsonb_typeof(protocols) <> 'array' OR jsonb_array_length(protocols) > 50) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'protocols must be a short list';
  END IF;
  UPDATE app.gateway AS g SET last_seen_at = now(), speaks = coalesce(protocols, g.speaks)
  WHERE octet_length(token_digest) = 32 AND g.token_hash = token_digest AND g.removed_at IS NULL;
  RETURN FOUND;
END;
$$;

-- The devices assigned to the Gateway the token belongs to, each with the way
-- to connect its model gives through a Gateway and that protocol's definition.
-- Nothing here is a household secret: the registry holds none.
CREATE OR REPLACE FUNCTION app.list_gateway_devices(token_digest bytea)
RETURNS TABLE (provider_id uuid, device_name text, model_slug text, way jsonb, protocol jsonb)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
  SELECT device.provider_id, provider.display_alias, model.slug, way.value,
    jsonb_build_object(
      'slug', protocol.slug, 'version', protocol.version, 'features', protocol.features,
      'connectionFields', protocol.connection_fields, 'settings', protocol.settings)
  FROM app.resolve_gateway(token_digest) AS resolved
  JOIN app.installed_device AS device
    ON device.organization_id = resolved.organization_id
   AND device.environment_id = resolved.environment_id
   AND device.gateway_id = resolved.gateway_id
  JOIN app.provider AS provider
    ON provider.organization_id = device.organization_id
   AND provider.environment_id = device.environment_id
   AND provider.id = device.provider_id
  JOIN catalog.device_model AS model ON model.id = device.device_model_id
  CROSS JOIN LATERAL jsonb_array_elements(model.connections) AS way(value)
  JOIN catalog.connection_protocol AS protocol ON protocol.slug = way.value->>'protocol'
  WHERE provider.removed_at IS NULL
    AND jsonb_typeof(way.value->'reachedBy') = 'array'
    AND way.value->'reachedBy' @> '"gateway"'::jsonb
  ORDER BY provider.display_alias, device.provider_id
$$;

REVOKE ALL ON FUNCTION app.touch_gateway(bytea, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.list_gateway_devices(bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.touch_gateway(bytea, jsonb) TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.list_gateway_devices(bytea) TO dead_reckoning_runtime;

-- Down Migration

DROP FUNCTION app.list_gateway_devices(bytea);
DROP FUNCTION app.touch_gateway(bytea, jsonb);
