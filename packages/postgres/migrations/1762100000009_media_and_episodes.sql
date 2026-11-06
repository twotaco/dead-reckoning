-- Up Migration

-- Each world keeps local time, so "a day" and the daily episode follow it.
ALTER TABLE app.environment
  ADD COLUMN time_zone text NOT NULL DEFAULT 'UTC'
    CHECK (btrim(time_zone) <> '' AND length(time_zone) <= 64);

-- Evidence media metadata. Objects live in the private evidence bucket under a
-- server-generated key; clients never choose keys or list the bucket.
CREATE TABLE app.media_object (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  object_key text NOT NULL UNIQUE CHECK (btrim(object_key) <> ''),
  media_kind text NOT NULL CHECK (media_kind IN ('still', 'clip')),
  mime_type text NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'video/mp4')),
  byte_size bigint CHECK (byte_size IS NULL OR byte_size > 0),
  sha256 text CHECK (sha256 IS NULL OR sha256 ~ '^[0-9a-f]{64}$'),
  captured_at timestamptz,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'available', 'unavailable')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, environment_id) REFERENCES app.environment (organization_id, id),
  UNIQUE (organization_id, environment_id, id)
);

CREATE INDEX media_object_scope_idx ON app.media_object (organization_id, environment_id, captured_at);

-- One Daily Episode per world per local date. Regenerating replaces the draft.
CREATE TABLE app.episode (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  local_date date NOT NULL,
  day_number integer CHECK (day_number IS NULL OR day_number > 0),
  status text NOT NULL CHECK (status IN ('rendering', 'draft', 'approved', 'discarded', 'failed', 'skipped')),
  title text,
  summary text,
  post_text text,
  plan jsonb CHECK (plan IS NULL OR jsonb_typeof(plan) = 'object'),
  video_key text,
  seconds numeric(6, 2),
  status_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, environment_id) REFERENCES app.environment (organization_id, id),
  UNIQUE (organization_id, environment_id, local_date),
  CHECK (status <> 'draft' OR (video_key IS NOT NULL AND plan IS NOT NULL))
);

CREATE INDEX episode_scope_date_idx ON app.episode (organization_id, environment_id, local_date DESC);

GRANT SELECT, INSERT, UPDATE ON app.media_object, app.episode TO dead_reckoning_runtime;

ALTER TABLE app.media_object ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.media_object FORCE ROW LEVEL SECURITY;
ALTER TABLE app.episode ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.episode FORCE ROW LEVEL SECURITY;

CREATE POLICY media_object_select ON app.media_object
  FOR SELECT TO dead_reckoning_runtime
  USING (app.principal_has_environment_scope(organization_id, environment_id));
-- The gateway registers and finalizes the media it captures.
CREATE POLICY media_object_insert ON app.media_object
  FOR INSERT TO dead_reckoning_runtime
  WITH CHECK (
    app.current_principal_type() = 'environment_gateway'
    AND app.principal_has_environment_scope(organization_id, environment_id)
    AND app.operation_is('media_upload')
  );
CREATE POLICY media_object_update ON app.media_object
  FOR UPDATE TO dead_reckoning_runtime
  USING (
    app.current_principal_type() = 'environment_gateway'
    AND app.principal_has_environment_scope(organization_id, environment_id)
    AND app.operation_is('media_upload')
  )
  WITH CHECK (
    app.current_principal_type() = 'environment_gateway'
    AND app.principal_has_environment_scope(organization_id, environment_id)
    AND app.operation_is('media_upload')
  );

CREATE POLICY episode_select ON app.episode
  FOR SELECT TO dead_reckoning_runtime
  USING (app.principal_has_environment_scope(organization_id, environment_id));
-- The world's character agent produces episodes.
CREATE POLICY episode_insert ON app.episode
  FOR INSERT TO dead_reckoning_runtime
  WITH CHECK (
    app.current_principal_type() = 'background_agent'
    AND app.principal_has_environment_scope(organization_id, environment_id)
    AND app.operation_is('episode_write')
  );
-- The agent rewrites its drafts; owners and operators approve or discard.
CREATE POLICY episode_update ON app.episode
  FOR UPDATE TO dead_reckoning_runtime
  USING (
    app.principal_has_environment_scope(organization_id, environment_id)
    AND (
      (app.current_principal_type() = 'background_agent' AND app.operation_is('episode_write'))
      OR (app.interactive_role_allows(organization_id, ARRAY['administrator', 'operator'])
        AND app.operation_is('episode_review'))
    )
  )
  WITH CHECK (
    app.principal_has_environment_scope(organization_id, environment_id)
    AND (
      (app.current_principal_type() = 'background_agent' AND app.operation_is('episode_write'))
      OR (app.interactive_role_allows(organization_id, ARRAY['administrator', 'operator'])
        AND app.operation_is('episode_review'))
    )
  );

-- Down Migration

DROP TABLE app.episode;
DROP TABLE app.media_object;
ALTER TABLE app.environment DROP COLUMN time_zone;
