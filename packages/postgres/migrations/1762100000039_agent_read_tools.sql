-- Up Migration

-- ─────────────────────────────────────────────────────────────────────────────
-- Read and watch a running World, task group 3: what the MCP read tools read.
-- ─────────────────────────────────────────────────────────────────────────────
-- Each tool reads through one SECURITY DEFINER function. The function accepts
-- only an Agent Client whose transaction the Agent runner has already
-- authorized for that tool's operation, takes its Organization, World and
-- connection from that transaction's context (never from an argument), and
-- decides for itself which kinds of data the connection's current grants allow:
-- read_channel for the Channel, read_diagnostics for observations, checks,
-- Gateways, turn facts and spend, and see_pictures for picture object keys.
-- No column outside an explicit list leaves the database: no login, token,
-- credential, controller host or device setting.

-- What a Mate's turn cost, kept with what it was shown.
ALTER TABLE app.turn_input_record ADD COLUMN turn_timing jsonb
  CHECK (turn_timing IS NULL OR jsonb_typeof(turn_timing) = 'object');

-- ── The reading connection ──────────────────────────────────────────────────

CREATE FUNCTION app.agent_read_scope(VARIADIC allowed_operations text[])
RETURNS TABLE (
  organization_id uuid,
  environment_id uuid,
  connection_id uuid,
  can_read_channel boolean,
  can_read_diagnostics boolean,
  can_see_pictures boolean
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = app, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_org uuid := app.context_uuid('app.organization_id');
  v_connection uuid := app.context_uuid('app.principal_id');
  v_worlds jsonb;
  v_env uuid;
BEGIN
  IF app.current_principal_type() IS DISTINCT FROM 'agent_client'
     OR NOT (app.current_operation() = ANY (allowed_operations))
     OR v_org IS NULL OR v_connection IS NULL
  THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'only an authorized agent connection may read this';
  END IF;
  v_worlds := nullif(pg_catalog.current_setting('app.environment_ids', true), '')::jsonb;
  IF v_worlds IS NULL OR pg_catalog.jsonb_typeof(v_worlds) <> 'array' OR pg_catalog.jsonb_array_length(v_worlds) <> 1 THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'an agent connection reads exactly one World';
  END IF;
  v_env := (v_worlds ->> 0)::uuid;
  IF NOT EXISTS (
    SELECT 1 FROM app.agent_connection c
     WHERE c.id = v_connection AND c.organization_id = v_org AND c.environment_id = v_env AND c.state = 'active'
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'that agent connection is not active in this World';
  END IF;
  -- Diagnostics also need the owner to be an administrator now, as device checks
  -- and health are an administrator's view in the web app.
  RETURN QUERY
  SELECT v_org, v_env, v_connection,
    EXISTS (SELECT 1 FROM app.agent_connection_permission p WHERE p.connection_id = v_connection AND p.permission = 'read_channel'),
    EXISTS (SELECT 1 FROM app.agent_connection_permission p WHERE p.connection_id = v_connection AND p.permission = 'read_diagnostics')
      AND EXISTS (
        SELECT 1 FROM app.agent_connection AS c
          JOIN app.membership AS m ON m.organization_id = c.organization_id AND m.user_id = c.owner_user_id
         WHERE c.id = v_connection AND m.status = 'active' AND m.role = 'administrator'),
    EXISTS (SELECT 1 FROM app.agent_connection_permission p WHERE p.connection_id = v_connection AND p.permission = 'see_pictures');
END;
$$;

REVOKE ALL ON FUNCTION app.agent_read_scope(text[]) FROM PUBLIC;

-- Object keys of the pictures among some media ids, in the same World, or none.
CREATE FUNCTION app.agent_picture_keys(target_organization_id uuid, target_environment_id uuid, media jsonb)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = app, pg_temp
AS $$
  SELECT coalesce(pg_catalog.jsonb_agg(m.object_key ORDER BY m.created_at, m.id), '[]'::jsonb)
    FROM app.media_object AS m
   WHERE m.organization_id = target_organization_id
     AND m.environment_id = target_environment_id
     AND m.media_kind = 'still'
     AND m.id::text IN (SELECT pg_catalog.jsonb_array_elements_text(coalesce(media, '[]'::jsonb)))
$$;

REVOKE ALL ON FUNCTION app.agent_picture_keys(uuid, uuid, jsonb) FROM PUBLIC;

-- ── read_events_since ───────────────────────────────────────────────────────
-- Every event after a position, oldest first: Channel messages for read_channel;
-- observations, check results and Gateway online/offline for read_diagnostics.

CREATE FUNCTION app.agent_read_events(after_seq bigint, max_events integer)
RETURNS TABLE (kind text, seq bigint, at timestamptz, detail jsonb)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = app, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  s record;
BEGIN
  SELECT * INTO s FROM app.agent_read_scope('read_events_since');
  IF NOT (s.can_read_channel OR s.can_read_diagnostics) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'this connection may read no events';
  END IF;
  IF after_seq IS NULL OR after_seq < 0 OR max_events IS NULL OR max_events < 1 OR max_events > 500 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'read after a position of 0 or more, at most 500 events';
  END IF;
  RETURN QUERY
  SELECT e.kind, e.seq, e.at, e.detail FROM (
    SELECT 'channel_entry'::text AS kind, m.world_event_seq AS seq, m.created_at AS at,
      pg_catalog.jsonb_build_object(
        'entryId', m.id,
        'speakerKind', m.sender_kind,
        'mateId', m.sender_mate_id,
        'speaker', m.sender_label,
        'addressedTo', coalesce((
          SELECT pg_catalog.jsonb_agg(a.display_name ORDER BY a.display_name)
            FROM app.mate AS a
           WHERE a.organization_id = m.organization_id AND a.environment_id = m.environment_id
             AND a.id = ANY (m.addressee_mate_ids)), '[]'::jsonb),
        'wakeReason', m.wake_reason,
        'text', m.body,
        'observationIds', pg_catalog.to_jsonb(m.observation_ids),
        'pictureNote', m.request ->> 'picture',
        'pictureKeys', CASE WHEN s.can_see_pictures
          THEN app.agent_picture_keys(m.organization_id, m.environment_id, pg_catalog.to_jsonb(m.media_ids))
          ELSE '[]'::jsonb END,
        'hasPicture', pg_catalog.cardinality(m.media_ids) > 0,
        'timing', t.turn_timing
      ) AS detail
      FROM app.channel_message AS m
      LEFT JOIN app.turn_input_record AS t ON t.channel_entry_id = m.id AND t.organization_id = m.organization_id
     WHERE s.can_read_channel
       AND m.organization_id = s.organization_id AND m.environment_id = s.environment_id
       AND m.world_event_seq > after_seq
    UNION ALL
    SELECT 'observation', o.world_event_seq, o.received_at,
      pg_catalog.jsonb_build_object(
        'observationId', o.id,
        'deviceId', o.provider_id,
        'device', p.display_alias,
        'observationType', o.observation_type,
        'fact', o.fact,
        'sourceTime', o.source_time,
        'pictureKeys', CASE WHEN s.can_see_pictures
          THEN app.agent_picture_keys(o.organization_id, o.environment_id, o.media_ids)
          ELSE '[]'::jsonb END,
        'hasPicture', pg_catalog.jsonb_array_length(o.media_ids) > 0)
      FROM app.observation AS o
      JOIN app.provider AS p ON p.organization_id = o.organization_id AND p.environment_id = o.environment_id AND p.id = o.provider_id
     WHERE s.can_read_diagnostics
       AND o.organization_id = s.organization_id AND o.environment_id = s.environment_id
       AND o.world_event_seq > after_seq
    UNION ALL
    SELECT 'check_result', c.world_event_seq, coalesce(c.evidence_time, c.updated_at),
      pg_catalog.jsonb_build_object(
        'deviceId', c.provider_id,
        'device', p.display_alias,
        'capability', c.name,
        'outcome', c.status,
        'reason', c.observed_result)
      FROM app.provider_capability AS c
      JOIN app.provider AS p ON p.organization_id = c.organization_id AND p.environment_id = c.environment_id AND p.id = c.provider_id
     WHERE s.can_read_diagnostics
       AND c.organization_id = s.organization_id AND c.environment_id = s.environment_id
       AND c.world_event_seq > after_seq
    UNION ALL
    SELECT 'gateway_status', g.world_event_seq, g.event_time,
      pg_catalog.jsonb_build_object('gatewayId', g.gateway_id, 'gateway', w.name, 'status', g.status)
      FROM app.gateway_status_event AS g
      JOIN app.gateway AS w ON w.organization_id = g.organization_id AND w.environment_id = g.environment_id AND w.id = g.gateway_id
     WHERE s.can_read_diagnostics
       AND g.organization_id = s.organization_id AND g.environment_id = s.environment_id
       AND g.world_event_seq > after_seq
  ) AS e
  ORDER BY e.seq
  LIMIT max_events;
END;
$$;

REVOKE ALL ON FUNCTION app.agent_read_events(bigint, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.agent_read_events(bigint, integer) TO dead_reckoning_runtime;

-- ── read_turn_facts ─────────────────────────────────────────────────────────
-- What one Mate was shown for one Channel message. Null when the message is not
-- a Mate's message in this World.

CREATE FUNCTION app.agent_read_turn_facts(target_entry_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = app, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  s record;
  v_result jsonb;
BEGIN
  SELECT * INTO s FROM app.agent_read_scope('read_diagnostics_facts');
  IF NOT s.can_read_diagnostics THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'turn facts need read_diagnostics';
  END IF;
  SELECT pg_catalog.jsonb_build_object(
      'entryId', m.id,
      'mateId', m.sender_mate_id,
      'mate', m.sender_label,
      'said', m.body,
      'at', m.created_at,
      'status', CASE WHEN t.id IS NULL THEN 'not_recorded'
                     WHEN t.deleted_at IS NOT NULL THEN 'retention_expired'
                     ELSE 'recorded' END,
      'inputs', CASE WHEN t.id IS NOT NULL AND t.deleted_at IS NULL THEN t.inputs_json END,
      'timing', CASE WHEN t.id IS NOT NULL AND t.deleted_at IS NULL THEN t.turn_timing END)
    INTO v_result
    FROM app.channel_message AS m
    LEFT JOIN app.turn_input_record AS t ON t.channel_entry_id = m.id AND t.organization_id = m.organization_id
   WHERE m.id = target_entry_id
     AND m.organization_id = s.organization_id AND m.environment_id = s.environment_id
     AND m.sender_kind = 'mate';
  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION app.agent_read_turn_facts(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.agent_read_turn_facts(uuid) TO dead_reckoning_runtime;

-- ── read_health ─────────────────────────────────────────────────────────────
-- Each device's capabilities with their latest check and its recent
-- observations, and each Gateway's last contact and latest status change.

CREATE FUNCTION app.agent_read_health(observations_per_device integer)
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
  SELECT * INTO s FROM app.agent_read_scope('read_diagnostics_health');
  IF NOT s.can_read_diagnostics THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'health needs read_diagnostics';
  END IF;
  IF observations_per_device IS NULL OR observations_per_device < 0 OR observations_per_device > 50 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'ask for 0 to 50 observations per device';
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    'devices', coalesce((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'deviceId', p.id,
          'device', p.display_alias,
          'model', dm.slug,
          'capabilities', coalesce((
            SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                'capability', c.name, 'kind', c.kind, 'status', c.status,
                'lastCheckedAt', c.evidence_time, 'checkResult', c.observed_result) ORDER BY c.name)
              FROM app.provider_capability AS c
             WHERE c.organization_id = p.organization_id AND c.environment_id = p.environment_id
               AND c.provider_id = p.id AND c.removed_at IS NULL), '[]'::jsonb),
          'recentObservations', coalesce((
            SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                'observedAt', r.received_at, 'observationType', r.observation_type, 'fact', r.fact) ORDER BY r.received_at DESC)
              FROM (SELECT o.received_at, o.observation_type, o.fact
                      FROM app.observation AS o
                     WHERE o.organization_id = p.organization_id AND o.environment_id = p.environment_id AND o.provider_id = p.id
                     ORDER BY o.received_at DESC
                     LIMIT observations_per_device) AS r), '[]'::jsonb)
        ) ORDER BY p.display_alias, p.id)
        FROM app.provider AS p
        LEFT JOIN app.installed_device AS d ON d.organization_id = p.organization_id AND d.environment_id = p.environment_id AND d.provider_id = p.id
        LEFT JOIN catalog.device_model AS dm ON dm.id = d.device_model_id
       WHERE p.organization_id = s.organization_id AND p.environment_id = s.environment_id
         AND p.kind = 'installed_device' AND p.removed_at IS NULL), '[]'::jsonb),
    'gateways', coalesce((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
          'gatewayId', g.id,
          'gateway', g.name,
          'lastSeenAt', g.last_seen_at,
          'latestStatus', (SELECT e.status FROM app.gateway_status_event AS e
                            WHERE e.organization_id = g.organization_id AND e.gateway_id = g.id
                            ORDER BY e.world_event_seq DESC LIMIT 1),
          'latestStatusAt', (SELECT e.event_time FROM app.gateway_status_event AS e
                              WHERE e.organization_id = g.organization_id AND e.gateway_id = g.id
                              ORDER BY e.world_event_seq DESC LIMIT 1)
        ) ORDER BY g.name, g.id)
        FROM app.gateway AS g
       WHERE g.organization_id = s.organization_id AND g.environment_id = s.environment_id
         AND g.removed_at IS NULL), '[]'::jsonb));
END;
$$;

REVOKE ALL ON FUNCTION app.agent_read_health(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.agent_read_health(integer) TO dead_reckoning_runtime;

-- ── read_spend ──────────────────────────────────────────────────────────────
-- Model usage per UTC day, per Mate or the Director, per model.

CREATE FUNCTION app.agent_read_spend(from_day date, to_day date)
RETURNS TABLE (
  day date,
  actor_kind text,
  mate_id uuid,
  mate text,
  model text,
  calls bigint,
  failed_calls bigint,
  input_tokens bigint,
  output_tokens bigint,
  elapsed_ms bigint
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = app, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  s record;
BEGIN
  SELECT * INTO s FROM app.agent_read_scope('read_diagnostics_spend');
  IF NOT s.can_read_diagnostics THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'spend needs read_diagnostics';
  END IF;
  IF from_day IS NULL OR to_day IS NULL OR to_day < from_day OR to_day - from_day > 366 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'ask for at most 367 days, from before to';
  END IF;
  RETURN QUERY
  SELECT (u.called_at AT TIME ZONE 'UTC')::date, u.actor_kind, u.actor_id, max(mt.display_name), u.model_identifier,
         pg_catalog.count(*), pg_catalog.count(*) FILTER (WHERE u.input_tokens IS NULL),
         sum(u.input_tokens)::bigint, sum(u.output_tokens)::bigint, sum(u.elapsed_ms)::bigint
    FROM app.model_usage_record AS u
    LEFT JOIN app.mate AS mt ON mt.organization_id = u.organization_id AND mt.environment_id = u.environment_id AND mt.id = u.actor_id
   WHERE u.organization_id = s.organization_id AND u.environment_id = s.environment_id
     AND u.called_at >= (from_day::timestamp AT TIME ZONE 'UTC')
     AND u.called_at < ((to_day + 1)::timestamp AT TIME ZONE 'UTC')
   GROUP BY 1, 2, 3, 5
   ORDER BY 1, 2 DESC, 4, 5;
END;
$$;

REVOKE ALL ON FUNCTION app.agent_read_spend(date, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.agent_read_spend(date, date) TO dead_reckoning_runtime;

-- Down Migration

DROP FUNCTION app.agent_read_spend(date, date);
DROP FUNCTION app.agent_read_health(integer);
DROP FUNCTION app.agent_read_turn_facts(uuid);
DROP FUNCTION app.agent_read_events(bigint, integer);
DROP FUNCTION app.agent_picture_keys(uuid, uuid, jsonb);
DROP FUNCTION app.agent_read_scope(text[]);
ALTER TABLE app.turn_input_record DROP COLUMN turn_timing;
