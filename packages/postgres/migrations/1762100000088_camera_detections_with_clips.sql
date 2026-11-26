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

CREATE INDEX media_object_observation_idx ON app.media_object (observation_id)
  WHERE observation_id IS NOT NULL;

-- Down Migration

DROP INDEX IF EXISTS app.media_object_observation_idx;

ALTER TABLE app.media_object DROP COLUMN observation_id;

UPDATE catalog.connection_protocol
SET version = 1,
    settings = settings
      - 'clipStreamPath'
      - 'clipSeconds'
      - 'maxClipMegabytes'
      - 'clipMegabytesPerDay'
WHERE slug = 'rtsp-onvif';
