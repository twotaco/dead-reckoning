-- Up Migration

CREATE SCHEMA catalog;
CREATE SCHEMA app;

CREATE TABLE catalog.device_model (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  manufacturer text NOT NULL CHECK (btrim(manufacturer) <> ''),
  model text NOT NULL CHECK (btrim(model) <> ''),
  name text NOT NULL CHECK (btrim(name) <> ''),
  adapter_kind text NOT NULL CHECK (btrim(adapter_kind) <> ''),
  capability_definitions jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(capability_definitions) = 'array'),
  public_notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (manufacturer, model)
);

COMMENT ON TABLE catalog.device_model IS
  'Global reusable physical-device definitions. Tenant configuration, credentials, addresses, and installation details are forbidden here.';

CREATE TABLE app.organization (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (btrim(name) <> ''),
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'inactive')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE app.environment (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES app.organization(id),
  name text NOT NULL CHECK (btrim(name) <> ''),
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'inactive')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, name)
);

CREATE INDEX environment_organization_idx
  ON app.environment (organization_id);

CREATE TABLE app.app_user (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  auth_subject text NOT NULL UNIQUE CHECK (btrim(auth_subject) <> ''),
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'inactive')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE app.app_user IS
  'Internal mapping for a verified Supabase Auth subject. Service principals are stored separately.';

CREATE TABLE app.membership (
  organization_id uuid NOT NULL REFERENCES app.organization(id),
  user_id uuid NOT NULL REFERENCES app.app_user(id),
  role text NOT NULL
    CHECK (role IN ('administrator', 'operator', 'observer')),
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'inactive')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, user_id)
);

CREATE INDEX membership_user_idx
  ON app.membership (user_id);

CREATE TABLE app.service_principal (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES app.organization(id),
  kind text NOT NULL
    CHECK (kind IN ('background_agent', 'environment_gateway')),
  token_subject text NOT NULL UNIQUE CHECK (btrim(token_subject) <> ''),
  key_id text,
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'inactive', 'revoked')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id)
);

COMMENT ON COLUMN app.service_principal.token_subject IS
  'Stable public token subject only; raw tokens and signing material must never be stored here.';

CREATE INDEX service_principal_organization_idx
  ON app.service_principal (organization_id);

CREATE TABLE app.service_principal_environment (
  organization_id uuid NOT NULL,
  service_principal_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (service_principal_id, environment_id),
  FOREIGN KEY (organization_id, service_principal_id)
    REFERENCES app.service_principal (organization_id, id),
  FOREIGN KEY (organization_id, environment_id)
    REFERENCES app.environment (organization_id, id)
);

CREATE INDEX service_principal_environment_scope_idx
  ON app.service_principal_environment (organization_id, environment_id);

CREATE TABLE app.mate (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES app.organization(id),
  display_name text NOT NULL CHECK (btrim(display_name) <> ''),
  profile jsonb NOT NULL CHECK (jsonb_typeof(profile) = 'object'),
  continuity jsonb NOT NULL CHECK (jsonb_typeof(continuity) = 'object'),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, display_name)
);

COMMENT ON COLUMN app.mate.continuity IS
  'Compact validated aggregate for beliefs, goals, relationships, and selectively created memories.';

CREATE INDEX mate_organization_idx
  ON app.mate (organization_id);

CREATE TABLE app.provider (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  kind text NOT NULL
    CHECK (kind IN ('installed_device', 'external_source')),
  display_alias text NOT NULL CHECK (btrim(display_alias) <> ''),
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'inactive', 'unavailable')),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, environment_id)
    REFERENCES app.environment (organization_id, id),
  UNIQUE (organization_id, environment_id, id),
  UNIQUE (organization_id, environment_id, id, kind),
  UNIQUE (organization_id, environment_id, display_alias)
);

CREATE INDEX provider_scope_idx
  ON app.provider (organization_id, environment_id);

CREATE TABLE app.installed_device (
  provider_id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  provider_kind text NOT NULL DEFAULT 'installed_device'
    CHECK (provider_kind = 'installed_device'),
  device_model_id uuid NOT NULL REFERENCES catalog.device_model(id),
  private_config_reference text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, environment_id, provider_id, provider_kind)
    REFERENCES app.provider (organization_id, environment_id, id, kind),
  UNIQUE (organization_id, environment_id, provider_id)
);

COMMENT ON COLUMN app.installed_device.private_config_reference IS
  'Opaque server-side secret reference only. Never store credentials, private addresses, or installation details in public projections.';

CREATE INDEX installed_device_scope_idx
  ON app.installed_device (organization_id, environment_id);

CREATE TABLE app.external_source (
  provider_id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  provider_kind text NOT NULL DEFAULT 'external_source'
    CHECK (provider_kind = 'external_source'),
  source_type text NOT NULL CHECK (btrim(source_type) <> ''),
  private_config_reference text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, environment_id, provider_id, provider_kind)
    REFERENCES app.provider (organization_id, environment_id, id, kind),
  UNIQUE (organization_id, environment_id, provider_id)
);

COMMENT ON COLUMN app.external_source.private_config_reference IS
  'Opaque server-side secret reference only. The source remains a non-device Provider.';

CREATE INDEX external_source_scope_idx
  ON app.external_source (organization_id, environment_id);

CREATE TABLE app.provider_capability (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  provider_id uuid NOT NULL,
  name text NOT NULL CHECK (btrim(name) <> ''),
  kind text NOT NULL
    CHECK (kind IN ('read', 'query', 'physical_action', 'external_write')),
  status text NOT NULL DEFAULT 'unverified'
    CHECK (status IN ('available', 'unavailable', 'unverified')),
  behavior_checked text,
  observed_result text,
  limitations jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(limitations) = 'array'),
  evidence_time timestamptz,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, environment_id, provider_id)
    REFERENCES app.provider (organization_id, environment_id, id),
  UNIQUE (organization_id, environment_id, provider_id, id),
  UNIQUE (organization_id, environment_id, provider_id, name)
);

CREATE INDEX provider_capability_scope_idx
  ON app.provider_capability (organization_id, environment_id, provider_id);

CREATE TABLE app.permission (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  mate_id uuid NOT NULL,
  provider_id uuid NOT NULL,
  capability_id uuid NOT NULL,
  operation text NOT NULL
    CHECK (operation IN ('read', 'query', 'request_action')),
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'inactive', 'revoked')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, mate_id)
    REFERENCES app.mate (organization_id, id),
  FOREIGN KEY (organization_id, environment_id, provider_id)
    REFERENCES app.provider (organization_id, environment_id, id),
  FOREIGN KEY (organization_id, environment_id, provider_id, capability_id)
    REFERENCES app.provider_capability (organization_id, environment_id, provider_id, id),
  UNIQUE (organization_id, environment_id, mate_id, provider_id, capability_id, operation)
);

CREATE INDEX permission_scope_idx
  ON app.permission (organization_id, environment_id);

CREATE TABLE app.observation (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  provider_id uuid NOT NULL,
  provider_kind text NOT NULL
    CHECK (provider_kind IN ('installed_device', 'external_source')),
  source_identity text NOT NULL CHECK (btrim(source_identity) <> ''),
  source_observation_id text,
  source_time_status text NOT NULL
    CHECK (source_time_status IN ('available', 'unavailable')),
  source_time timestamptz,
  received_at timestamptz NOT NULL DEFAULT now(),
  observation_type text NOT NULL CHECK (btrim(observation_type) <> ''),
  fact jsonb NOT NULL CHECK (jsonb_typeof(fact) IN ('object', 'array', 'string', 'number', 'boolean')),
  media_ids jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(media_ids) = 'array'),
  idempotency_key text NOT NULL CHECK (btrim(idempotency_key) <> ''),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, environment_id, provider_id, provider_kind)
    REFERENCES app.provider (organization_id, environment_id, id, kind),
  CHECK (
    (source_time_status = 'available' AND source_time IS NOT NULL)
    OR (source_time_status = 'unavailable' AND source_time IS NULL)
  ),
  UNIQUE (organization_id, environment_id, id),
  UNIQUE (organization_id, environment_id, provider_id, idempotency_key)
);

CREATE INDEX observation_scope_received_idx
  ON app.observation (organization_id, environment_id, received_at DESC);

CREATE TABLE app.investigation (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'gathering'
    CHECK (status IN (
      'gathering',
      'interpreting',
      'deciding',
      'waiting_for_approval',
      'command_ready',
      'observing',
      'concluding',
      'memory_decisions',
      'completed',
      'incomplete'
    )),
  question text NOT NULL CHECK (btrim(question) <> ''),
  initiating_observation_id uuid NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  payload jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(payload) = 'object'),
  case_history jsonb NOT NULL
    CHECK (jsonb_typeof(case_history) = 'object'),
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, environment_id, initiating_observation_id)
    REFERENCES app.observation (organization_id, environment_id, id),
  CHECK (
    (status IN ('completed', 'incomplete') AND ended_at IS NOT NULL)
    OR (status NOT IN ('completed', 'incomplete') AND ended_at IS NULL)
  ),
  UNIQUE (organization_id, environment_id, id)
);

COMMENT ON COLUMN app.investigation.case_history IS
  'Compact validated Case History aggregate created with the Investigation and finalized atomically in a later task.';

CREATE INDEX investigation_scope_status_idx
  ON app.investigation (organization_id, environment_id, status);

CREATE TABLE app.processing_checkpoint (
  investigation_id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  current_step text NOT NULL CHECK (btrim(current_step) <> ''),
  pending_work jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(pending_work) IN ('array', 'object')),
  completed_effect_ids jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(completed_effect_ids) = 'array'),
  retry_state jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(retry_state) = 'object'),
  outcome_state text
    CHECK (outcome_state IN ('completed', 'incomplete', 'waiting_for_approval')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, environment_id, investigation_id)
    REFERENCES app.investigation (organization_id, environment_id, id)
);

CREATE INDEX processing_checkpoint_scope_idx
  ON app.processing_checkpoint (organization_id, environment_id);

CREATE TABLE app.action_record (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  investigation_id uuid NOT NULL,
  mate_id uuid NOT NULL,
  provider_id uuid NOT NULL,
  capability_id uuid NOT NULL,
  action_kind text NOT NULL DEFAULT 'physical_action'
    CHECK (action_kind IN ('physical_action', 'external_write')),
  purpose text NOT NULL CHECK (btrim(purpose) <> ''),
  parameters jsonb NOT NULL CHECK (jsonb_typeof(parameters) = 'object'),
  stopping_condition jsonb NOT NULL CHECK (jsonb_typeof(stopping_condition) = 'object'),
  intended_result jsonb NOT NULL CHECK (jsonb_typeof(intended_result) = 'object'),
  approval_status text NOT NULL DEFAULT 'pending'
    CHECK (approval_status IN ('pending', 'approved', 'rejected', 'expired')),
  approval jsonb,
  bounds_hash text,
  claim_id uuid UNIQUE,
  claimed_at timestamptz,
  command_status text NOT NULL DEFAULT 'not_claimed'
    CHECK (command_status IN ('not_claimed', 'claimed', 'not_sent', 'sent', 'uncertain')),
  device_response jsonb,
  post_observation_ids jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(post_observation_ids) = 'array'),
  outcome text CHECK (outcome IN ('successful', 'failed', 'inconclusive')),
  blocked_reason text,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, environment_id, investigation_id)
    REFERENCES app.investigation (organization_id, environment_id, id),
  FOREIGN KEY (organization_id, mate_id)
    REFERENCES app.mate (organization_id, id),
  FOREIGN KEY (organization_id, environment_id, provider_id)
    REFERENCES app.provider (organization_id, environment_id, id),
  FOREIGN KEY (organization_id, environment_id, provider_id, capability_id)
    REFERENCES app.provider_capability (organization_id, environment_id, provider_id, id),
  CHECK ((claim_id IS NULL AND claimed_at IS NULL) OR (claim_id IS NOT NULL AND claimed_at IS NOT NULL)),
  CHECK (approval IS NULL OR jsonb_typeof(approval) = 'object'),
  CHECK (device_response IS NULL OR jsonb_typeof(device_response) = 'object'),
  UNIQUE (organization_id, environment_id, id)
);

COMMENT ON TABLE app.action_record IS
  'One concise physical/external action lifecycle record. It stores no provider credentials or private installation details.';

CREATE INDEX action_record_scope_idx
  ON app.action_record (organization_id, environment_id);

-- Down Migration

DROP TABLE app.action_record;
DROP TABLE app.processing_checkpoint;
DROP TABLE app.investigation;
DROP TABLE app.observation;
DROP TABLE app.permission;
DROP TABLE app.provider_capability;
DROP TABLE app.external_source;
DROP TABLE app.installed_device;
DROP TABLE app.provider;
DROP TABLE app.mate;
DROP TABLE app.service_principal_environment;
DROP TABLE app.service_principal;
DROP TABLE app.membership;
DROP TABLE app.app_user;
DROP TABLE app.environment;
DROP TABLE app.organization;
DROP TABLE catalog.device_model;
DROP SCHEMA app;
DROP SCHEMA catalog;
