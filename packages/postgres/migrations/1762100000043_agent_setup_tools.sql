-- Up Migration

-- ─────────────────────────────────────────────────────────────────────────────
-- Setup-focused Animates MCP tools, task group 2: what the four setup tools use.
-- ─────────────────────────────────────────────────────────────────────────────
-- Review Requests (an agent's proposals, decided by a maker), the one function
-- an Agent Client may use to store one, and the two read functions behind
-- inspect_world_setup and inspect_registry. An Agent Client gets no direct
-- access to the table: the grants below are for the web service, and no row
-- policy admits an agent connection. No existing policy or table is changed
-- except the Security Event kind list, which gains one value.

-- ── Review Request ──────────────────────────────────────────────────────────

CREATE TABLE app.review_request (
  id                  uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id     uuid        NOT NULL,
  environment_id      uuid        NOT NULL,
  connection_id       uuid        NOT NULL REFERENCES app.agent_connection(id),
  originating_operation text      NOT NULL
                                    CHECK (originating_operation IN ('draft_device_setup', 'draft_mate_onboarding')),
  affected_targets    jsonb       NOT NULL CHECK (jsonb_typeof(affected_targets) = 'array'),
  current_values      jsonb       NOT NULL CHECK (jsonb_typeof(current_values) = 'object'),
  proposed_values     jsonb       NOT NULL CHECK (jsonb_typeof(proposed_values) = 'object'),
  revision            integer     NOT NULL CHECK (revision >= 1),
  supersedes_id       uuid        REFERENCES app.review_request(id),
  digest              text        NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
  status              text        NOT NULL DEFAULT 'awaiting_decision'
                                    CHECK (status IN ('awaiting_decision', 'superseded', 'approved', 'declined')),
  created_at          timestamptz NOT NULL DEFAULT now(),
  decided_by_user_id  uuid        REFERENCES app.app_user(id),
  decided_at          timestamptz,
  CHECK ((status IN ('approved', 'declined')) = (decided_at IS NOT NULL AND decided_by_user_id IS NOT NULL)),
  FOREIGN KEY (organization_id, environment_id) REFERENCES app.environment (organization_id, id)
);

-- One later revision per request, so two submissions cannot both supersede it.
CREATE UNIQUE INDEX review_request_supersedes_idx ON app.review_request (supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX review_request_open_idx ON app.review_request (connection_id) WHERE status = 'awaiting_decision';
CREATE INDEX review_request_world_idx ON app.review_request (organization_id, environment_id, created_at);

-- A stored proposal never changes. The only update is deciding it (or marking it
-- superseded), once, and a decided request keeps its status for good.
CREATE FUNCTION app.review_request_decide_only() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.status <> 'awaiting_decision'
    OR NEW.id IS DISTINCT FROM OLD.id
    OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
    OR NEW.environment_id IS DISTINCT FROM OLD.environment_id
    OR NEW.connection_id IS DISTINCT FROM OLD.connection_id
    OR NEW.originating_operation IS DISTINCT FROM OLD.originating_operation
    OR NEW.affected_targets IS DISTINCT FROM OLD.affected_targets
    OR NEW.current_values IS DISTINCT FROM OLD.current_values
    OR NEW.proposed_values IS DISTINCT FROM OLD.proposed_values
    OR NEW.revision IS DISTINCT FROM OLD.revision
    OR NEW.supersedes_id IS DISTINCT FROM OLD.supersedes_id
    OR NEW.digest IS DISTINCT FROM OLD.digest
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'A Review Request can only be decided, once.' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER review_request_decide_only BEFORE UPDATE ON app.review_request
  FOR EACH ROW EXECUTE FUNCTION app.review_request_decide_only();

-- No INSERT or DELETE grant: an Agent Client's proposal goes through
-- app.submit_review_request, and nothing deletes one.
GRANT SELECT, UPDATE ON app.review_request TO dead_reckoning_runtime;
ALTER TABLE app.review_request ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.review_request FORCE ROW LEVEL SECURITY;

-- Administrators of the Organization see and decide the requests of their Worlds.
-- There is no policy for an agent connection or any other principal.
CREATE POLICY review_request_select_administrator ON app.review_request
  FOR SELECT TO dead_reckoning_runtime
  USING (
    app.current_principal_type() = 'interactive_user'
    AND app.interactive_role_allows(organization_id, ARRAY['administrator'])
    AND app.principal_has_environment_scope(organization_id, environment_id)
    AND app.operation_is('tenant_read', 'tenant_admin')
  );
CREATE POLICY review_request_update_administrator ON app.review_request
  FOR UPDATE TO dead_reckoning_runtime
  USING (
    app.current_principal_type() = 'interactive_user'
    AND app.interactive_role_allows(organization_id, ARRAY['administrator'])
    AND app.principal_has_environment_scope(organization_id, environment_id)
    AND app.operation_is('tenant_admin')
  )
  WITH CHECK (
    app.current_principal_type() = 'interactive_user'
    AND app.interactive_role_allows(organization_id, ARRAY['administrator'])
    AND app.principal_has_environment_scope(organization_id, environment_id)
    AND app.operation_is('tenant_admin')
  );

COMMENT ON TABLE app.review_request IS
  'An Agent Connection''s proposal for one World, stored as sent and decided by an Administrator in the web app. Only status, decided_by_user_id and decided_at ever change. Agent Clients write it only through app.submit_review_request.';

-- ── Storing a proposal ──────────────────────────────────────────────────────
-- Organization, World and connection come from the transaction context, never
-- from an argument. The caller's operation must be the proposal's own. Past ten
-- open proposals on one connection it refuses, unless the call replaces one.

CREATE FUNCTION app.submit_review_request(
  target_operation text,
  targets jsonb,
  current_state jsonb,
  proposed_state jsonb,
  request_digest text,
  replaces_id uuid DEFAULT NULL
)
RETURNS TABLE (id uuid, revision integer, status text)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = app, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  s record;
  v_previous app.review_request%ROWTYPE;
  v_revision integer := 1;
  v_new uuid;
BEGIN
  IF target_operation NOT IN ('draft_device_setup', 'draft_mate_onboarding')
     OR app.current_operation() IS DISTINCT FROM target_operation
  THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'a proposal is stored only by the draft operation that makes it';
  END IF;
  -- Requires an agent_client, the operation, one World and an active connection.
  SELECT * INTO s FROM app.agent_read_scope('draft_device_setup', 'draft_mate_onboarding');
  -- Lock the connection before counting, so two calls at nine open cannot both pass.
  PERFORM 1 FROM app.agent_connection AS c WHERE c.id = s.connection_id FOR UPDATE;

  IF replaces_id IS NOT NULL THEN
    SELECT * INTO v_previous FROM app.review_request AS r
     WHERE r.id = replaces_id AND r.organization_id = s.organization_id AND r.environment_id = s.environment_id
       AND r.connection_id = s.connection_id AND r.originating_operation = target_operation
       AND r.status = 'awaiting_decision'
     FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'that proposal can not be replaced';
    END IF;
    v_revision := v_previous.revision + 1;
    UPDATE app.review_request AS r SET status = 'superseded' WHERE r.id = v_previous.id;
  ELSIF (SELECT pg_catalog.count(*) FROM app.review_request AS r
          WHERE r.connection_id = s.connection_id AND r.status = 'awaiting_decision') >= 10
  THEN
    RAISE EXCEPTION USING ERRCODE = '53400', MESSAGE = 'this connection already has 10 proposals waiting for a decision';
  END IF;

  INSERT INTO app.review_request (
    organization_id, environment_id, connection_id, originating_operation, affected_targets,
    current_values, proposed_values, revision, supersedes_id, digest
  ) VALUES (
    s.organization_id, s.environment_id, s.connection_id, target_operation, targets,
    current_state, proposed_state, v_revision, v_previous.id, request_digest
  ) RETURNING app.review_request.id INTO v_new;

  RETURN QUERY SELECT v_new, v_revision, 'awaiting_decision'::text;
END;
$$;

REVOKE ALL ON FUNCTION app.submit_review_request(text, jsonb, jsonb, jsonb, text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.submit_review_request(text, jsonb, jsonb, jsonb, text, uuid) TO dead_reckoning_runtime;

-- ── Security Event kind ─────────────────────────────────────────────────────

ALTER TABLE app.agent_security_event DROP CONSTRAINT agent_security_event_event_kind_check;
ALTER TABLE app.agent_security_event ADD CONSTRAINT agent_security_event_event_kind_check
  CHECK (event_kind IN (
    'connection_created',
    'connection_activated',
    'credential_rotated',
    'connection_revoked',
    'connection_expired',
    'request_denied',
    'review_request_decided'
  ));

-- ── inspect_world_setup ─────────────────────────────────────────────────────
-- The Setup Safe Projection: an explicit field list. Left out on purpose:
-- pairing codes and digests, board identity and tokens, addresses, provider
-- keys, secret references, signed links, Mate memories and beliefs, and every
-- Security Event. A Gateway's last contact time is returned and the API decides
-- whether it counts as online, as the read tools do.

CREATE FUNCTION app.agent_inspect_world()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = app, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  s record;
BEGIN
  SELECT * INTO s FROM app.agent_read_scope('inspect_world_setup');
  RETURN pg_catalog.jsonb_build_object(
    'world', (
      SELECT pg_catalog.jsonb_build_object('id', e.id, 'name', e.name, 'description', e.description, 'timeZone', e.time_zone)
        FROM app.environment AS e
       WHERE e.organization_id = s.organization_id AND e.id = s.environment_id),
    'devices', coalesce((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'id', p.id,
          'alias', p.display_alias,
          'model', coalesce(dm.slug, dm.id::text),
          'parts', coalesce((
            SELECT pg_catalog.jsonb_agg(coalesce(pm.slug, pm.id::text) ORDER BY part.created_at, coalesce(pm.slug, pm.id::text))
              FROM app.installed_device_part AS part
              JOIN catalog.device_model AS pm ON pm.id = part.device_model_id
             WHERE part.organization_id = p.organization_id AND part.environment_id = p.environment_id
               AND part.provider_id = p.id), '[]'::jsonb),
          'placement', p.placement,
          'paused', p.paused_at IS NOT NULL,
          'gatewayId', g.id,
          'mateId', b.mate_id,
          'capabilities', coalesce((
            SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('name', c.name, 'kind', c.kind, 'status', c.status) ORDER BY c.name)
              FROM app.provider_capability AS c
             WHERE c.organization_id = p.organization_id AND c.environment_id = p.environment_id
               AND c.provider_id = p.id AND c.removed_at IS NULL), '[]'::jsonb)
        ) ORDER BY p.created_at, p.display_alias, p.id)
        FROM app.provider AS p
        JOIN app.installed_device AS d
          ON d.provider_id = p.id AND d.organization_id = p.organization_id AND d.environment_id = p.environment_id
        JOIN catalog.device_model AS dm ON dm.id = d.device_model_id
        LEFT JOIN app.gateway AS g
          ON g.id = d.gateway_id AND g.organization_id = d.organization_id AND g.environment_id = d.environment_id AND g.removed_at IS NULL
        LEFT JOIN app.embodiment AS b
          ON b.provider_id = p.id AND b.organization_id = p.organization_id AND b.environment_id = p.environment_id
       WHERE p.organization_id = s.organization_id AND p.environment_id = s.environment_id AND p.removed_at IS NULL), '[]'::jsonb),
    'mates', coalesce((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'id', m.id,
          'name', m.display_name,
          'identitySummary', CASE WHEN pg_catalog.jsonb_typeof(m.profile -> 'identitySummary') = 'string' THEN m.profile ->> 'identitySummary' ELSE '' END,
          'traits', CASE WHEN pg_catalog.jsonb_typeof(m.profile -> 'personalityTraits') = 'array' THEN m.profile -> 'personalityTraits' ELSE '[]'::jsonb END,
          'deviceId', b.provider_id
        ) ORDER BY m.display_name, m.id)
        FROM app.mate AS m
        LEFT JOIN app.embodiment AS b
          ON b.mate_id = m.id AND b.organization_id = m.organization_id AND b.environment_id = m.environment_id
       WHERE m.organization_id = s.organization_id AND m.environment_id = s.environment_id), '[]'::jsonb),
    'gateways', coalesce((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', g.id, 'name', g.name, 'lastSeenAt', g.last_seen_at) ORDER BY g.name, g.id)
        FROM app.gateway AS g
       WHERE g.organization_id = s.organization_id AND g.environment_id = s.environment_id AND g.removed_at IS NULL), '[]'::jsonb));
END;
$$;

REVOKE ALL ON FUNCTION app.agent_inspect_world() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.agent_inspect_world() TO dead_reckoning_runtime;

-- ── inspect_registry ────────────────────────────────────────────────────────
-- Shared registry models, filtered by a search text (case-insensitive, against
-- manufacturer, model or category) and capped. It reads no World's data, and no
-- column that names who proposed a model. "proven" is true when a real device of
-- the model has a capability that passed a check.

CREATE FUNCTION app.agent_inspect_registry(search text, max_rows integer)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = app, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  s record;
  v_search text := nullif(pg_catalog.lower(pg_catalog.btrim(coalesce(search, ''))), '');
BEGIN
  SELECT * INTO s FROM app.agent_read_scope('inspect_registry');
  IF max_rows IS NULL OR max_rows < 1 OR max_rows > 50 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'ask for 1 to 50 models';
  END IF;
  IF pg_catalog.char_length(coalesce(search, '')) > 80 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'a search is at most 80 characters';
  END IF;
  RETURN (
    WITH matched AS (
      SELECT m.*, row_number() OVER (ORDER BY m.origin, m.manufacturer, m.model, m.id) AS position
        FROM catalog.device_model AS m
       WHERE v_search IS NULL
          OR pg_catalog.strpos(pg_catalog.lower(m.manufacturer), v_search) > 0
          OR pg_catalog.strpos(pg_catalog.lower(m.model), v_search) > 0
          OR pg_catalog.strpos(pg_catalog.lower(coalesce(m.category, '')), v_search) > 0
       ORDER BY m.origin, m.manufacturer, m.model, m.id
       LIMIT max_rows + 1
    )
    SELECT pg_catalog.jsonb_build_object(
      'models', coalesce((
        SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
            'slug', coalesce(x.slug, x.id::text),
            'manufacturer', x.manufacturer,
            'model', x.model,
            'category', x.category,
            'connection', x.connection_type,
            'origin', x.origin,
            'proven', coalesce(proof.proven_capabilities, 0) > 0,
            'capabilities', coalesce((
              SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                  'name', cap.value ->> 'name', 'kind', cap.value ->> 'kind', 'summary', cap.value ->> 'summary'
                ) ORDER BY cap.ordinality)
                FROM pg_catalog.jsonb_array_elements(
                  CASE WHEN pg_catalog.jsonb_typeof(x.capability_definitions) = 'array' THEN x.capability_definitions ELSE '[]'::jsonb END
                ) WITH ORDINALITY AS cap(value, ordinality)), '[]'::jsonb)
          ) ORDER BY x.position)
          FROM matched AS x
          LEFT JOIN catalog.device_model_proof() AS proof ON proof.device_model_id = x.id
         WHERE x.position <= max_rows), '[]'::jsonb),
      'more', (SELECT pg_catalog.count(*) FROM matched) > max_rows)
  );
END;
$$;

REVOKE ALL ON FUNCTION app.agent_inspect_registry(text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.agent_inspect_registry(text, integer) TO dead_reckoning_runtime;

-- Down Migration

DROP FUNCTION app.agent_inspect_registry(text, integer);
DROP FUNCTION app.agent_inspect_world();

-- A Review Request decided event would break the old list, so remove those first.
DELETE FROM app.agent_security_event WHERE event_kind = 'review_request_decided';
ALTER TABLE app.agent_security_event DROP CONSTRAINT agent_security_event_event_kind_check;
ALTER TABLE app.agent_security_event ADD CONSTRAINT agent_security_event_event_kind_check
  CHECK (event_kind IN (
    'connection_created',
    'connection_activated',
    'credential_rotated',
    'connection_revoked',
    'connection_expired',
    'request_denied'
  ));

DROP FUNCTION app.submit_review_request(text, jsonb, jsonb, jsonb, text, uuid);
DROP TABLE app.review_request;
DROP FUNCTION app.review_request_decide_only();
