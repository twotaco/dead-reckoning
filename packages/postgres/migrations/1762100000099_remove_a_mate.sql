-- Up Migration

-- The owner removes a Mate. The row stays, so what it said, did and learned keeps its references and its name; every
-- reader of the World's present crew leaves it out. The name is free for a new Mate.
ALTER TABLE app.mate ADD COLUMN removed_at timestamptz;

COMMENT ON COLUMN app.mate.removed_at IS
  'When the owner removed the Mate from its World; null while it is in the crew. The row stays for history.';

ALTER TABLE app.mate DROP CONSTRAINT mate_world_display_name_key;
CREATE UNIQUE INDEX mate_world_display_name_key
  ON app.mate (organization_id, environment_id, display_name) WHERE removed_at IS NULL;

-- A device holds one open movement loop and one running Search. The removed Mate's are closed with it, so they never
-- keep the device from its next Mate. Both tables are written only by definer functions. The update that fires this is
-- allowed or refused by app.mate's own policies first.
CREATE FUNCTION app.settle_removed_mate()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
BEGIN
  UPDATE app.movement_loop SET ended_at = now(), end_reason = 'stopped'
  WHERE organization_id = NEW.organization_id AND environment_id = NEW.environment_id AND mate_id = NEW.id AND ended_at IS NULL;
  UPDATE app.body_search SET status = 'stopped', ended_reason = 'The Mate was removed.', current_step = NULL,
    ended_at = now(), updated_at = now()
  WHERE organization_id = NEW.organization_id AND environment_id = NEW.environment_id AND mate_id = NEW.id AND status = 'running';
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION app.settle_removed_mate() FROM PUBLIC;

CREATE TRIGGER mate_removed_settles
  AFTER UPDATE OF removed_at ON app.mate
  FOR EACH ROW WHEN (OLD.removed_at IS NULL AND NEW.removed_at IS NOT NULL)
  EXECUTE FUNCTION app.settle_removed_mate();

-- A turn already being thought when its Mate is removed posts nothing. Its job is tried again, finds no such Mate, and ends.
CREATE FUNCTION app.refuse_removed_mate_line()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.mate AS m
             WHERE m.organization_id = NEW.organization_id AND m.environment_id = NEW.environment_id
               AND m.id = NEW.sender_mate_id AND m.removed_at IS NOT NULL) THEN
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'a removed Mate does not speak in the Channel';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION app.refuse_removed_mate_line() FROM PUBLIC;

CREATE TRIGGER channel_message_sender_in_crew
  BEFORE INSERT ON app.channel_message
  FOR EACH ROW WHEN (NEW.sender_mate_id IS NOT NULL)
  EXECUTE FUNCTION app.refuse_removed_mate_line();

-- inspect_world_setup lists the present crew. Only the removed_at condition is new (from 1762100000043).
CREATE OR REPLACE FUNCTION app.agent_inspect_world()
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
       WHERE m.organization_id = s.organization_id AND m.environment_id = s.environment_id AND m.removed_at IS NULL), '[]'::jsonb),
    'gateways', coalesce((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', g.id, 'name', g.name, 'lastSeenAt', g.last_seen_at) ORDER BY g.name, g.id)
        FROM app.gateway AS g
       WHERE g.organization_id = s.organization_id AND g.environment_id = s.environment_id AND g.removed_at IS NULL), '[]'::jsonb));
END;
$$;

-- Down Migration
CREATE OR REPLACE FUNCTION app.agent_inspect_world()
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

DROP TRIGGER channel_message_sender_in_crew ON app.channel_message;
DROP FUNCTION app.refuse_removed_mate_line();
DROP TRIGGER mate_removed_settles ON app.mate;
DROP FUNCTION app.settle_removed_mate();

-- A removed Mate may share its name with a later one, so it gives the name up before names are unique again.
UPDATE app.mate SET display_name = display_name || ' (removed ' || left(id::text, 8) || ')' WHERE removed_at IS NOT NULL;
DROP INDEX app.mate_world_display_name_key;
ALTER TABLE app.mate
  ADD CONSTRAINT mate_world_display_name_key UNIQUE (organization_id, environment_id, display_name),
  DROP COLUMN removed_at;
