-- Up Migration

-- One row per character turn: the Observation both Mates answered, their
-- interpretations, and the continuity decisions, stored as the validated
-- turn record. Mission Control reads the latest turn from here, so any
-- container instance shows the same state and nothing lives only in memory.
CREATE TABLE app.character_turn (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  input_kind text NOT NULL CHECK (input_kind IN ('genuine_physical', 'manual')),
  observation_id uuid,
  record jsonb NOT NULL CHECK (jsonb_typeof(record) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, environment_id)
    REFERENCES app.environment (organization_id, id),
  FOREIGN KEY (organization_id, environment_id, observation_id)
    REFERENCES app.observation (organization_id, environment_id, id),
  -- Genuine turns answer a stored Observation; manual turns were typed in
  -- Mission Control and never count as physical evidence.
  CHECK ((input_kind = 'genuine_physical') = (observation_id IS NOT NULL))
);

COMMENT ON COLUMN app.character_turn.id IS
  'The Observation id inside the turn record, so each Observation gets at most one turn.';

CREATE INDEX character_turn_scope_created_idx
  ON app.character_turn (organization_id, environment_id, created_at DESC);

GRANT SELECT, INSERT ON app.character_turn TO dead_reckoning_runtime;

ALTER TABLE app.character_turn ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.character_turn FORCE ROW LEVEL SECURITY;

CREATE POLICY character_turn_select ON app.character_turn
  FOR SELECT TO dead_reckoning_runtime
  USING (app.principal_has_environment_scope(organization_id, environment_id));
CREATE POLICY character_turn_insert ON app.character_turn
  FOR INSERT TO dead_reckoning_runtime
  WITH CHECK (
    app.current_principal_type() = 'background_agent'
    AND app.principal_has_environment_scope(organization_id, environment_id)
    AND app.operation_is('character_write')
  );

-- Down Migration

DROP TABLE app.character_turn;
