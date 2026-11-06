-- Up Migration

-- Makers can propose Device Models for the shared registry. A proposal is
-- usable at once (that is how it gets proven), and the registry shows whether
-- any real device of the model has passed a capability test. Proof comes only
-- from provider_capability status, which owners cannot set from the setup
-- screen, so a model cannot be marked proven by its proposer's say-so.

ALTER TABLE catalog.device_model
  ADD COLUMN origin text NOT NULL DEFAULT 'curated' CHECK (origin IN ('curated', 'proposed')),
  ADD COLUMN proposed_by_user_id uuid REFERENCES app.app_user (id);

CREATE OR REPLACE FUNCTION catalog.propose_device_model(
  verified_subject text,
  model_manufacturer text,
  model_name text,
  model_category text,
  model_connection_type text,
  model_connection_detail text,
  model_capabilities jsonb,
  model_notes text
)
RETURNS uuid
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app, catalog
AS $$
DECLARE
  proposer_id uuid;
  new_id uuid;
  manufacturer_text text := pg_catalog.btrim(coalesce(model_manufacturer, ''));
  model_text text := pg_catalog.btrim(coalesce(model_name, ''));
  capability jsonb;
  new_slug text;
BEGIN
  proposer_id := app.ensure_app_user(verified_subject);
  IF proposer_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'user is not active';
  END IF;
  IF pg_catalog.length(manufacturer_text) NOT BETWEEN 1 AND 60
    OR pg_catalog.length(model_text) NOT BETWEEN 1 AND 80
    OR pg_catalog.length(coalesce(model_category, '')) > 40
    OR pg_catalog.length(coalesce(model_connection_detail, '')) > 300
    OR pg_catalog.length(coalesce(model_notes, '')) > 500
  THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'manufacturer and model are required, and the other fields must be short';
  END IF;
  IF model_connection_type IS NOT NULL
    AND model_connection_type NOT IN ('direct', 'vendor_cloud', 'local_bridge')
  THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'connection must be direct, vendor cloud, or local via a bridge';
  END IF;
  IF pg_catalog.jsonb_typeof(model_capabilities) <> 'array'
    OR pg_catalog.jsonb_array_length(model_capabilities) NOT BETWEEN 1 AND 12
  THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'list 1 to 12 capabilities';
  END IF;
  FOR capability IN SELECT value FROM pg_catalog.jsonb_array_elements(model_capabilities) LOOP
    IF pg_catalog.jsonb_typeof(capability) <> 'object'
      OR NOT (capability->>'name' ~ '^[a-z0-9-]+(\.[a-z0-9-]+)+$')
      OR pg_catalog.length(capability->>'name') > 80
      OR capability->>'kind' NOT IN ('read', 'physical_action')
      OR pg_catalog.length(coalesce(capability->>'summary', '')) NOT BETWEEN 1 AND 160
    THEN
      RAISE EXCEPTION USING ERRCODE = '22023',
        MESSAGE = 'each capability needs a dotted name like camera.still-frame, a kind (sense or action), and a short summary';
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM catalog.device_model AS existing
             WHERE lower(existing.manufacturer) = lower(manufacturer_text)
               AND lower(existing.model) = lower(model_text))
  THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'that model is already in the registry';
  END IF;
  IF (SELECT pg_catalog.count(*) FROM catalog.device_model AS mine
      WHERE mine.proposed_by_user_id = proposer_id) >= 20
  THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'a maker can propose at most 20 models';
  END IF;

  new_slug := pg_catalog.btrim(
    pg_catalog.regexp_replace(pg_catalog.lower(manufacturer_text || '-' || model_text), '[^a-z0-9]+', '-', 'g'),
    '-');
  IF new_slug = '' OR EXISTS (SELECT 1 FROM catalog.device_model AS existing WHERE existing.slug = new_slug) THEN
    new_slug := NULL;
  END IF;

  INSERT INTO catalog.device_model (
    manufacturer, model, name, adapter_kind, slug, category, connection_type, connection_detail,
    capability_definitions, public_notes, origin, proposed_by_user_id
  ) VALUES (
    manufacturer_text, model_text, manufacturer_text || ' ' || model_text, 'proposed', new_slug,
    NULLIF(pg_catalog.btrim(coalesce(model_category, '')), ''),
    model_connection_type,
    NULLIF(pg_catalog.btrim(coalesce(model_connection_detail, '')), ''),
    model_capabilities,
    NULLIF(pg_catalog.btrim(coalesce(model_notes, '')), ''),
    'proposed', proposer_id
  )
  RETURNING id INTO new_id;
  RETURN new_id;
END;
$$;

-- How many distinct capabilities of each model have passed a test on some real
-- device. Counts only; no tenant, device, or household detail leaves here.
CREATE OR REPLACE FUNCTION catalog.device_model_proof()
RETURNS TABLE (device_model_id uuid, proven_capabilities integer)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app, catalog
AS $$
  SELECT installed.device_model_id, pg_catalog.count(DISTINCT capability.name)::integer
  FROM app.installed_device AS installed
  JOIN app.provider_capability AS capability
    ON capability.provider_id = installed.provider_id
   AND capability.organization_id = installed.organization_id
   AND capability.environment_id = installed.environment_id
  WHERE capability.status = 'available'
  GROUP BY installed.device_model_id
$$;

REVOKE ALL ON FUNCTION catalog.propose_device_model(text, text, text, text, text, text, jsonb, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION catalog.device_model_proof() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION catalog.propose_device_model(text, text, text, text, text, text, jsonb, text) TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION catalog.device_model_proof() TO dead_reckoning_runtime;

-- Down Migration

DROP FUNCTION catalog.device_model_proof();
DROP FUNCTION catalog.propose_device_model(text, text, text, text, text, text, jsonb, text);
DELETE FROM catalog.device_model WHERE origin = 'proposed';
ALTER TABLE catalog.device_model DROP COLUMN proposed_by_user_id, DROP COLUMN origin;
