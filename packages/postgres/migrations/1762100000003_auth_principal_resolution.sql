-- Up Migration

-- Authentication resolves only already-verified token subjects through these
-- narrow functions. They return the minimum persisted identity and scope needed
-- to establish a later forced-RLS contextual transaction. Raw tokens and claims
-- supplied by clients are never stored or treated as authorization.

CREATE OR REPLACE FUNCTION app.resolve_interactive_principal(
  verified_subject text,
  requested_organization_id uuid,
  requested_environment_ids uuid[]
)
RETURNS TABLE (
  principal_id uuid,
  organization_id uuid,
  environment_ids uuid[],
  organization_role text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
  SELECT
    app_user.id,
    membership.organization_id,
    ARRAY(
      SELECT requested_environment.id
      FROM pg_catalog.unnest(requested_environment_ids) AS requested_environment(id)
      ORDER BY requested_environment.id
    ),
    membership.role
  FROM app.app_user AS app_user
  JOIN app.membership AS membership
    ON membership.user_id = app_user.id
  JOIN app.organization AS organization
    ON organization.id = membership.organization_id
  WHERE verified_subject IS NOT NULL
    AND pg_catalog.btrim(verified_subject) <> ''
    AND app_user.auth_subject = verified_subject
    AND app_user.status = 'active'
    AND membership.status = 'active'
    AND organization.status = 'active'
    AND membership.organization_id = requested_organization_id
    AND pg_catalog.cardinality(requested_environment_ids) > 0
    AND NOT EXISTS (
      SELECT 1
      FROM pg_catalog.unnest(requested_environment_ids) AS requested_environment(id)
      WHERE NOT EXISTS (
        SELECT 1
        FROM app.environment AS environment
        WHERE environment.id = requested_environment.id
          AND environment.organization_id = requested_organization_id
          AND environment.status = 'active'
      )
    )
$$;

CREATE OR REPLACE FUNCTION app.resolve_environment_gateway(
  verified_subject text
)
RETURNS TABLE (
  principal_id uuid,
  organization_id uuid,
  environment_ids uuid[],
  key_id text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
  SELECT
    service_principal.id,
    service_principal.organization_id,
    pg_catalog.array_agg(
      principal_environment.environment_id
      ORDER BY principal_environment.environment_id
    ),
    service_principal.key_id
  FROM app.service_principal AS service_principal
  JOIN app.organization AS organization
    ON organization.id = service_principal.organization_id
  JOIN app.service_principal_environment AS principal_environment
    ON principal_environment.organization_id = service_principal.organization_id
   AND principal_environment.service_principal_id = service_principal.id
  JOIN app.environment AS environment
    ON environment.organization_id = principal_environment.organization_id
   AND environment.id = principal_environment.environment_id
  WHERE verified_subject IS NOT NULL
    AND pg_catalog.btrim(verified_subject) <> ''
    AND service_principal.token_subject = verified_subject
    AND service_principal.kind = 'environment_gateway'
    AND service_principal.status = 'active'
    AND organization.status = 'active'
    AND environment.status = 'active'
  GROUP BY
    service_principal.id,
    service_principal.organization_id,
    service_principal.key_id
$$;

CREATE OR REPLACE FUNCTION app.resolve_background_agent(
  requested_organization_id uuid,
  requested_environment_id uuid
)
RETURNS TABLE (
  principal_id uuid,
  organization_id uuid,
  environment_ids uuid[],
  key_id text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
  SELECT
    service_principal.id,
    service_principal.organization_id,
    ARRAY[principal_environment.environment_id],
    service_principal.key_id
  FROM app.service_principal AS service_principal
  JOIN app.organization AS organization
    ON organization.id = service_principal.organization_id
  JOIN app.service_principal_environment AS principal_environment
    ON principal_environment.organization_id = service_principal.organization_id
   AND principal_environment.service_principal_id = service_principal.id
  JOIN app.environment AS environment
    ON environment.organization_id = principal_environment.organization_id
   AND environment.id = principal_environment.environment_id
  WHERE service_principal.organization_id = requested_organization_id
    AND principal_environment.environment_id = requested_environment_id
    AND service_principal.kind = 'background_agent'
    AND service_principal.status = 'active'
    AND organization.status = 'active'
    AND environment.status = 'active'
  ORDER BY service_principal.id
$$;

REVOKE ALL ON FUNCTION app.resolve_interactive_principal(text, uuid, uuid[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.resolve_environment_gateway(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.resolve_background_agent(uuid, uuid) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION app.resolve_interactive_principal(text, uuid, uuid[])
  TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.resolve_environment_gateway(text)
  TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.resolve_background_agent(uuid, uuid)
  TO dead_reckoning_runtime;

-- Down Migration

REVOKE EXECUTE ON FUNCTION app.resolve_background_agent(uuid, uuid)
  FROM dead_reckoning_runtime;
REVOKE EXECUTE ON FUNCTION app.resolve_environment_gateway(text)
  FROM dead_reckoning_runtime;
REVOKE EXECUTE ON FUNCTION app.resolve_interactive_principal(text, uuid, uuid[])
  FROM dead_reckoning_runtime;

DROP FUNCTION app.resolve_background_agent(uuid, uuid);
DROP FUNCTION app.resolve_environment_gateway(text);
DROP FUNCTION app.resolve_interactive_principal(text, uuid, uuid[]);
