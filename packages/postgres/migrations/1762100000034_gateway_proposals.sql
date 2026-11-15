-- Up Migration

-- A maker can propose a Device Model that is reached through a Gateway: the
-- proposal carries one way to connect that names a protocol, maps its features
-- to the model's own capabilities, and may give defaults. The existing eight
-- argument function is left as it is; this one calls it and then sets the way.
--
-- The way is checked twice. Here, only so that a proposal cannot carry anything
-- but a gateway way: a proposal may never set "match", which is how a board
-- recognizes a model. Then by catalog.check_gateway_ways() (migration 31), which
-- fires on the update below and refuses an unknown protocol or feature, a
-- capability the model lacks or of a different kind, and a bad default.
CREATE OR REPLACE FUNCTION catalog.propose_device_model(
  verified_subject text,
  model_manufacturer text,
  model_name text,
  model_category text,
  model_connection_type text,
  model_connection_detail text,
  model_capabilities jsonb,
  model_notes text,
  model_connections jsonb
)
RETURNS uuid
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app, catalog
AS $$
DECLARE
  new_id uuid;
  way jsonb;
BEGIN
  IF model_connections IS NULL OR pg_catalog.jsonb_typeof(model_connections) <> 'array'
    OR pg_catalog.jsonb_array_length(model_connections) > 3
  THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'ways to connect must be a short list';
  END IF;
  FOR way IN SELECT element.value FROM pg_catalog.jsonb_array_elements(model_connections) AS element(value) LOOP
    IF pg_catalog.jsonb_typeof(way) <> 'object'
      OR EXISTS (
        SELECT 1 FROM pg_catalog.jsonb_object_keys(way) AS key
        WHERE key NOT IN ('via', 'reachedBy', 'protocol', 'summary', 'features', 'defaults')
      )
      OR way->'reachedBy' IS DISTINCT FROM '["gateway"]'::jsonb
      OR pg_catalog.jsonb_typeof(way->'via') IS DISTINCT FROM 'string'
      OR pg_catalog.length(way->>'via') NOT BETWEEN 1 AND 30
      OR pg_catalog.length(coalesce(way->>'summary', '')) > 160
    THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'a proposal may only add ways to connect that are reached through a gateway';
    END IF;
  END LOOP;

  new_id := catalog.propose_device_model(
    verified_subject, model_manufacturer, model_name, model_category, model_connection_type,
    model_connection_detail, model_capabilities, model_notes);

  UPDATE catalog.device_model SET connections = model_connections WHERE id = new_id;
  RETURN new_id;
END;
$$;

REVOKE ALL ON FUNCTION catalog.propose_device_model(text, text, text, text, text, text, jsonb, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION catalog.propose_device_model(text, text, text, text, text, text, jsonb, text, jsonb) TO dead_reckoning_runtime;

-- Down Migration

DROP FUNCTION catalog.propose_device_model(text, text, text, text, text, text, jsonb, text, jsonb);
