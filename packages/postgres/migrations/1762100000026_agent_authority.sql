-- Up Migration

-- ─────────────────────────────────────────────────────────────────────────────
-- Task 2.1: Agent authority tables
-- ─────────────────────────────────────────────────────────────────────────────

CREATE TABLE app.agent_connection (
  id                     uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id        uuid        NOT NULL REFERENCES app.organization(id),
  environment_id         uuid        NOT NULL,
  owner_user_id          uuid        NOT NULL REFERENCES app.app_user(id),
  name                   text        NOT NULL
                                       CHECK (char_length(pg_catalog.btrim(name)) BETWEEN 1 AND 100),
  state                  text        NOT NULL
                                       CHECK (state IN ('active', 'revoked', 'expired')),
  lifecycle_version      integer     NOT NULL DEFAULT 0,
  last_successful_use_at timestamptz,
  setup_submission_id    text        NOT NULL UNIQUE,
  rotation_request_id    text,
  created_at             timestamptz NOT NULL DEFAULT now(),
  expires_at             timestamptz NOT NULL,
  revoked_at             timestamptz,
  CONSTRAINT fk_environment
    FOREIGN KEY (organization_id, environment_id)
    REFERENCES app.environment (organization_id, id)
);

COMMENT ON TABLE app.agent_connection IS
  'One Agent Connection per named agent. Scoped to exactly one Organization and one World (environment_id is non-null). Multi-World scope is structurally impossible.';

CREATE INDEX agent_connection_org_env_idx
  ON app.agent_connection (organization_id, environment_id);

CREATE TABLE app.agent_connection_permission (
  organization_id uuid NOT NULL,
  connection_id   uuid NOT NULL REFERENCES app.agent_connection(id),
  permission      text NOT NULL
                    CHECK (
                      permission IN (
                        'inspect_world_setup',
                        'inspect_registry',
                        'draft_device_model',
                        'draft_device_setup',
                        'draft_mate_onboarding',
                        'request_device_check'
                      )
                    ),
  PRIMARY KEY (connection_id, permission),
  FOREIGN KEY (organization_id) REFERENCES app.organization(id),
  CHECK (char_length(permission) > 0)
);

COMMENT ON TABLE app.agent_connection_permission IS
  'Explicit setup-permission grants for one Agent Connection. Exactly the closed six-value catalog; no wildcard or aggregate values.';

CREATE TABLE app.agent_credential (
  id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  connection_id    uuid        NOT NULL REFERENCES app.agent_connection(id),
  organization_id  uuid        NOT NULL REFERENCES app.organization(id),
  generation       integer     NOT NULL DEFAULT 1,
  lookup_id        text        NOT NULL UNIQUE,
  keyed_digest     bytea       NOT NULL,
  route_binding    text        NOT NULL DEFAULT '/mcp'
                                 CHECK (route_binding = '/mcp'),
  issued_at        timestamptz NOT NULL DEFAULT now(),
  expires_at       timestamptz NOT NULL,
  invalidated_at   timestamptz,
  CONSTRAINT lifetime_check
    CHECK (
      expires_at > issued_at
      AND expires_at <= issued_at + INTERVAL '30 days'
      AND expires_at >= issued_at + INTERVAL '1 minute'
    ),
  UNIQUE (connection_id, generation)
);

COMMENT ON TABLE app.agent_credential IS
  'Non-recoverable credential metadata only. Raw bearer secrets are never stored here. lookup_id is non-secret; keyed_digest is a server-peppered HMAC over the raw secret.';

CREATE TABLE app.agent_security_event (
  id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  connection_id    uuid        NOT NULL REFERENCES app.agent_connection(id),
  organization_id  uuid        NOT NULL REFERENCES app.organization(id),
  environment_id   uuid        NOT NULL REFERENCES app.environment(id),
  sequence         integer     NOT NULL,
  event_time       timestamptz NOT NULL DEFAULT now(),
  event_kind       text        NOT NULL
                                 CHECK (
                                   event_kind IN (
                                     'connection_created',
                                     'connection_activated',
                                     'credential_rotated',
                                     'connection_revoked',
                                     'connection_expired',
                                     'request_denied'
                                   )
                                 ),
  actor_kind       text        NOT NULL
                                 CHECK (actor_kind IN ('interactive_user', 'agent_client', 'system')),
  actor_id         uuid,
  outcome_category text        NOT NULL,
  lifecycle_version integer,
  idempotency_key  text        NOT NULL,
  UNIQUE (connection_id, sequence),
  UNIQUE (connection_id, idempotency_key)
);

COMMENT ON TABLE app.agent_security_event IS
  'Append-only security history. Per-connection strictly-increasing sequences and idempotency keys give deterministic ordering and exactly-once lifecycle history. No credential material is stored.';

CREATE INDEX agent_security_event_connection_time_idx
  ON app.agent_security_event (connection_id, event_time, sequence);

-- ─────────────────────────────────────────────────────────────────────────────
-- Enable and FORCE RLS on all four tables
-- ─────────────────────────────────────────────────────────────────────────────

ALTER TABLE app.agent_connection            ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.agent_connection            FORCE  ROW LEVEL SECURITY;
ALTER TABLE app.agent_connection_permission ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.agent_connection_permission FORCE  ROW LEVEL SECURITY;
ALTER TABLE app.agent_credential            ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.agent_credential            FORCE  ROW LEVEL SECURITY;
ALTER TABLE app.agent_security_event        ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.agent_security_event        FORCE  ROW LEVEL SECURITY;

-- ─────────────────────────────────────────────────────────────────────────────
-- Minimal SELECT grant (required for RLS policy evaluation to work at all)
-- ─────────────────────────────────────────────────────────────────────────────

GRANT SELECT ON app.agent_connection            TO dead_reckoning_runtime;
GRANT SELECT ON app.agent_connection_permission TO dead_reckoning_runtime;
GRANT SELECT ON app.agent_credential            TO dead_reckoning_runtime;
GRANT SELECT ON app.agent_security_event        TO dead_reckoning_runtime;

-- ─────────────────────────────────────────────────────────────────────────────
-- Narrow SECURITY DEFINER introspection view (Task 2.1)
-- Serves only the caller's own connection. It takes no arguments: the
-- connection, Organization and World all come from the transaction context,
-- and the context must be a validated agent_client.
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION app.agent_connection_introspection_view()
RETURNS TABLE (
  connection_id   uuid,
  organization_id uuid,
  environment_id  uuid,
  state           text,
  name            text,
  permission      text
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  ctx_connection   uuid := app.context_uuid('app.principal_id');
  ctx_organization uuid := app.context_uuid('app.organization_id');
  ctx_environment  uuid;
BEGIN
  -- Anything but a validated agent_client gets an empty result.
  IF app.current_principal_type() IS DISTINCT FROM 'agent_client'
    OR ctx_connection IS NULL
    OR ctx_organization IS NULL
  THEN
    RETURN;
  END IF;

  BEGIN
    PERFORM app.validate_runtime_context();
    ctx_environment :=
      (pg_catalog.current_setting('app.environment_ids', true)::jsonb ->> 0)::uuid;
  EXCEPTION
    WHEN OTHERS THEN
      RETURN;
  END;

  RETURN QUERY
    SELECT
      ac.id              AS connection_id,
      ac.organization_id AS organization_id,
      ac.environment_id  AS environment_id,
      ac.state           AS state,
      ac.name            AS name,
      acp.permission     AS permission
    FROM app.agent_connection AS ac
    LEFT JOIN app.agent_connection_permission AS acp
      ON acp.connection_id = ac.id
    WHERE ac.id              = ctx_connection
      AND ac.organization_id = ctx_organization
      AND ac.environment_id  = ctx_environment;
END;
$$;

REVOKE ALL ON FUNCTION app.agent_connection_introspection_view() FROM PUBLIC;

-- ─────────────────────────────────────────────────────────────────────────────
-- Task 2.2: Extend app.validate_runtime_context() with agent_client branch
-- ─────────────────────────────────────────────────────────────────────────────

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

-- ─────────────────────────────────────────────────────────────────────────────
-- Task 2.2: Extend app.current_principal_type() with agent_client branch
-- (Task 2.3 also requires this; both live here via CREATE OR REPLACE)
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION app.current_principal_type()
RETURNS text
LANGUAGE sql
STABLE
SET search_path = pg_catalog
AS $$
  SELECT CASE pg_catalog.current_setting('app.principal_type', true)
    WHEN 'interactive_user'   THEN 'interactive_user'
    WHEN 'background_agent'   THEN 'background_agent'
    WHEN 'environment_gateway' THEN 'environment_gateway'
    WHEN 'agent_client'       THEN 'agent_client'
    ELSE NULL
  END
$$;

REVOKE ALL ON FUNCTION app.current_principal_type() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.current_principal_type() TO dead_reckoning_runtime;

-- ─────────────────────────────────────────────────────────────────────────────
-- Task 2.3: RLS policies for Agent Client and Interactive User
-- ─────────────────────────────────────────────────────────────────────────────

-- ── agent_connection ─────────────────────────────────────────────────────────

-- agent_client: read only their own connection row in the right org/env.
CREATE POLICY agent_connection_select_agent_client ON app.agent_connection
  FOR SELECT TO dead_reckoning_runtime
  USING (
    app.current_principal_type() = 'agent_client'
    AND id              = app.context_uuid('app.principal_id')
    AND organization_id = app.context_uuid('app.organization_id')
    AND app.context_has_environment(environment_id)
    AND app.current_operation() IS NOT NULL
  );

-- interactive_user: read connections they own or for orgs they're a member of.
CREATE POLICY agent_connection_select_interactive ON app.agent_connection
  FOR SELECT TO dead_reckoning_runtime
  USING (
    app.current_principal_type() = 'interactive_user'
    AND app.principal_has_organization_scope(organization_id)
  );

-- interactive_user + administrator + correct operation: manage connections.
CREATE POLICY agent_connection_insert_interactive ON app.agent_connection
  FOR INSERT TO dead_reckoning_runtime
  WITH CHECK (
    app.interactive_role_allows(organization_id, ARRAY['administrator'])
    AND app.operation_is('agent_connection_manage')
  );

CREATE POLICY agent_connection_update_interactive ON app.agent_connection
  FOR UPDATE TO dead_reckoning_runtime
  USING (
    app.interactive_role_allows(organization_id, ARRAY['administrator'])
    AND app.operation_is('agent_connection_manage')
  )
  WITH CHECK (
    app.interactive_role_allows(organization_id, ARRAY['administrator'])
    AND app.operation_is('agent_connection_manage')
  );

-- ── agent_connection_permission ───────────────────────────────────────────────

-- agent_client: read their own permission rows.
CREATE POLICY agent_connection_permission_select_agent_client ON app.agent_connection_permission
  FOR SELECT TO dead_reckoning_runtime
  USING (
    app.current_principal_type() = 'agent_client'
    AND connection_id   = app.context_uuid('app.principal_id')
    AND organization_id = app.context_uuid('app.organization_id')
    AND app.current_operation() IS NOT NULL
  );

-- interactive_user: read permission rows for connections in their orgs.
CREATE POLICY agent_connection_permission_select_interactive ON app.agent_connection_permission
  FOR SELECT TO dead_reckoning_runtime
  USING (
    app.current_principal_type() = 'interactive_user'
    AND app.principal_has_organization_scope(organization_id)
  );

-- interactive_user + administrator: insert permission rows.
CREATE POLICY agent_connection_permission_insert_interactive ON app.agent_connection_permission
  FOR INSERT TO dead_reckoning_runtime
  WITH CHECK (
    app.interactive_role_allows(organization_id, ARRAY['administrator'])
    AND app.operation_is('agent_connection_manage')
  );

-- ── agent_credential: NO SELECT for agent_client ─────────────────────────────

-- interactive_user: read credential metadata for their orgs.
CREATE POLICY agent_credential_select_interactive ON app.agent_credential
  FOR SELECT TO dead_reckoning_runtime
  USING (
    app.current_principal_type() = 'interactive_user'
    AND app.principal_has_organization_scope(organization_id)
  );

-- ── agent_security_event: NO SELECT for agent_client ─────────────────────────

-- interactive_user: read security events for their orgs.
CREATE POLICY agent_security_event_select_interactive ON app.agent_security_event
  FOR SELECT TO dead_reckoning_runtime
  USING (
    app.current_principal_type() = 'interactive_user'
    AND app.principal_has_organization_scope(organization_id)
  );

-- ─────────────────────────────────────────────────────────────────────────────
-- Task 2.3: DML grants
-- ─────────────────────────────────────────────────────────────────────────────

GRANT INSERT ON app.agent_connection            TO dead_reckoning_runtime;
GRANT INSERT ON app.agent_connection_permission TO dead_reckoning_runtime;
GRANT INSERT ON app.agent_credential            TO dead_reckoning_runtime;
GRANT INSERT ON app.agent_security_event        TO dead_reckoning_runtime;

GRANT UPDATE ON app.agent_connection  TO dead_reckoning_runtime;
GRANT UPDATE ON app.agent_credential  TO dead_reckoning_runtime;

GRANT EXECUTE ON FUNCTION app.agent_connection_introspection_view()
  TO dead_reckoning_runtime;

-- ─────────────────────────────────────────────────────────────────────────────
-- Down Migration
-- ─────────────────────────────────────────────────────────────────────────────

-- To revert, run the following in a privileged (migration-owner) connection:
--
-- REVOKE EXECUTE ON FUNCTION app.agent_connection_introspection_view()
--   FROM dead_reckoning_runtime;
-- REVOKE INSERT, UPDATE ON app.agent_connection FROM dead_reckoning_runtime;
-- REVOKE INSERT ON app.agent_connection_permission FROM dead_reckoning_runtime;
-- REVOKE INSERT ON app.agent_credential FROM dead_reckoning_runtime;
-- REVOKE INSERT ON app.agent_security_event FROM dead_reckoning_runtime;
-- REVOKE SELECT ON app.agent_connection            FROM dead_reckoning_runtime;
-- REVOKE SELECT ON app.agent_connection_permission FROM dead_reckoning_runtime;
-- REVOKE SELECT ON app.agent_credential            FROM dead_reckoning_runtime;
-- REVOKE SELECT ON app.agent_security_event        FROM dead_reckoning_runtime;
--
-- DROP POLICY agent_security_event_select_interactive ON app.agent_security_event;
-- DROP POLICY agent_credential_select_interactive ON app.agent_credential;
-- DROP POLICY agent_connection_permission_insert_interactive ON app.agent_connection_permission;
-- DROP POLICY agent_connection_permission_select_interactive ON app.agent_connection_permission;
-- DROP POLICY agent_connection_permission_select_agent_client ON app.agent_connection_permission;
-- DROP POLICY agent_connection_update_interactive ON app.agent_connection;
-- DROP POLICY agent_connection_insert_interactive ON app.agent_connection;
-- DROP POLICY agent_connection_select_interactive ON app.agent_connection;
-- DROP POLICY agent_connection_select_agent_client ON app.agent_connection;
--
-- ALTER TABLE app.agent_security_event        DISABLE ROW LEVEL SECURITY;
-- ALTER TABLE app.agent_credential            DISABLE ROW LEVEL SECURITY;
-- ALTER TABLE app.agent_connection_permission DISABLE ROW LEVEL SECURITY;
-- ALTER TABLE app.agent_connection            DISABLE ROW LEVEL SECURITY;
--
-- DROP FUNCTION app.agent_connection_introspection_view();
--
-- -- Restore previous three-branch validate_runtime_context (from migration 1762100000003):
-- CREATE OR REPLACE FUNCTION app.validate_runtime_context() ...;
-- -- Restore previous three-branch current_principal_type (from migration 1762100000002):
-- CREATE OR REPLACE FUNCTION app.current_principal_type() ...;
--
-- DROP TABLE app.agent_security_event;
-- DROP TABLE app.agent_credential;
-- DROP TABLE app.agent_connection_permission;
-- DROP TABLE app.agent_connection;
