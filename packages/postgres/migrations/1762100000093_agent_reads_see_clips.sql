-- Up Migration

-- Camera detections with clips (Requirement 6): read_events_since names the clips linked to an Observation, and gives
-- their private keys to a connection that may see pictures, as it gives a still's. app.agent_read_events is an exact
-- copy of 1762100000074's with the changed lines marked; the Down section restores 074's and drops the helper.

CREATE FUNCTION app.agent_clip_keys(target_organization_id uuid, target_environment_id uuid, media jsonb)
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
     AND m.media_kind = 'clip'
     AND m.status = 'available'
     AND m.id::text IN (SELECT pg_catalog.jsonb_array_elements_text(coalesce(media, '[]'::jsonb)))
$$;

REVOKE ALL ON FUNCTION app.agent_clip_keys(uuid, uuid, jsonb) FROM PUBLIC;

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
        -- Camera detections with clips: a clip shown in the line, by its private key, only with see_pictures.
        'clipKeys', CASE WHEN s.can_see_pictures
          THEN app.agent_clip_keys(m.organization_id, m.environment_id, pg_catalog.to_jsonb(m.media_ids))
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
        -- A board's voice: what a board heard is its own Mate's; the words and a kept recording's id stay out.
        'fact', CASE WHEN o.fact->'heard' = 'true'::jsonb THEN o.fact - 'words' - 'keptAudioId' ELSE o.fact END,
        'sourceTime', o.source_time,
        'pictureKeys', CASE WHEN s.can_see_pictures
          THEN app.agent_picture_keys(o.organization_id, o.environment_id, o.media_ids)
          ELSE '[]'::jsonb END,
        'hasPicture', pg_catalog.jsonb_array_length(o.media_ids) > 0,
        -- Camera detections with clips: the Observation's media and every available clip linked to it, by id for
        -- anyone who may read the event; the clips' private keys only with see_pictures.
        'mediaIds', coalesce(o.media_ids, '[]'::jsonb) || coalesce((
          SELECT pg_catalog.jsonb_agg(c.id ORDER BY c.captured_at, c.id)
            FROM app.media_object AS c
           WHERE c.organization_id = o.organization_id AND c.environment_id = o.environment_id
             AND c.observation_id = o.id AND c.media_kind = 'clip' AND c.status = 'available'), '[]'::jsonb),
        'clipKeys', CASE WHEN s.can_see_pictures THEN coalesce((
          SELECT pg_catalog.jsonb_agg(c.object_key ORDER BY c.captured_at, c.id)
            FROM app.media_object AS c
           WHERE c.organization_id = o.organization_id AND c.environment_id = o.environment_id
             AND c.observation_id = o.id AND c.media_kind = 'clip' AND c.status = 'available'), '[]'::jsonb)
          ELSE '[]'::jsonb END)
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

-- app.agent_read_events exactly as 1762100000074 has it.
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
        -- A board's voice: what a board heard is its own Mate's; the words and a kept recording's id stay out.
        'fact', CASE WHEN o.fact->'heard' = 'true'::jsonb THEN o.fact - 'words' - 'keptAudioId' ELSE o.fact END,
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


DROP FUNCTION app.agent_clip_keys(uuid, uuid, jsonb);
