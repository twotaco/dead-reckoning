-- Up Migration

-- Camera detections with clips: extends the rtsp-onvif protocol with clip-recording
-- settings and links media clips to their detection Observations.

UPDATE catalog.connection_protocol
SET version = 2,
    settings = settings
      || '{"clipStreamPath":{"unit":"path","default":"stream2"},
           "clipSeconds":{"unit":"seconds","min":10,"max":300,"default":10},
           "maxClipMegabytes":{"unit":"megabytes","min":1,"max":100,"default":10},
           "clipMegabytesPerDay":{"unit":"megabytes","min":0,"max":2000,"default":200}}'::jsonb
WHERE slug = 'rtsp-onvif';

ALTER TABLE app.media_object
  ADD COLUMN observation_id uuid REFERENCES app.observation(id) ON DELETE SET NULL;

ALTER TABLE app.media_object
  ADD COLUMN captured_offset_seconds numeric(8,2);

CREATE INDEX media_object_observation_idx ON app.media_object (observation_id)
  WHERE observation_id IS NOT NULL;

-- Enforce that observation_id, when set, belongs to the same World as the clip.
CREATE FUNCTION app.media_object_observation_scope() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
BEGIN
  IF NEW.observation_id IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM app.observation
      WHERE id = NEW.observation_id
        AND organization_id = NEW.organization_id
        AND environment_id = NEW.environment_id
    )
  THEN
    RAISE EXCEPTION 'observation_id must belong to the same World'
      USING ERRCODE = 'foreign_key_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER media_object_observation_scope
  BEFORE INSERT OR UPDATE OF observation_id, organization_id, environment_id ON app.media_object
  FOR EACH ROW EXECUTE FUNCTION app.media_object_observation_scope();

-- Down Migration

DROP TRIGGER IF EXISTS media_object_observation_scope ON app.media_object;
DROP FUNCTION IF EXISTS app.media_object_observation_scope();
DROP INDEX IF EXISTS app.media_object_observation_idx;

ALTER TABLE app.media_object DROP COLUMN IF EXISTS captured_offset_seconds;
ALTER TABLE app.media_object DROP COLUMN observation_id;

UPDATE catalog.connection_protocol
SET version = 1,
    settings = settings
      - 'clipStreamPath'
      - 'clipSeconds'
      - 'maxClipMegabytes'
      - 'clipMegabytesPerDay'
WHERE slug = 'rtsp-onvif';
