-- Up Migration

-- ─────────────────────────────────────────────────────────────────────────────
-- Complete Channel decisions and investigation openings, task 8.1: what the
-- Animates MCP's events say about a case.
--
-- Replaces app.agent_read_events(bigint, integer), same signature and same body
-- as migration 39, with two more keys in a channel_entry's detail: caseId (the
-- Channel_Case the message is linked to, or null) and caseNote (its structured
-- case detail, { id, role, ... }). With them the live count of cases needs no
-- other source. Grants are unchanged: CREATE OR REPLACE keeps them.
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION app.agent_read_events(after_seq bigint, max_events integer)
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
        'timing', t.turn_timing,
        'caseId', m.investigation_id,
        'caseNote', m.request -> 'case'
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

-- Down Migration

-- Restores migration 39's body exactly.
CREATE OR REPLACE FUNCTION app.agent_read_events(after_seq bigint, max_events integer)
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
