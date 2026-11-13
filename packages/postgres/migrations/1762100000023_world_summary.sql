-- Up Migration

-- Each World's running summary of its Channel: what is going on, what is known
-- and who said or sensed it, what is still open, and where each Mate stands.
-- The character agent folds new lines into it when an exchange winds down, so
-- every Mate and the Director work from the whole situation, not just the last
-- few lines. It covers only what was said in the Channel.
CREATE TABLE app.world_summary (
  organization_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  summary text NOT NULL CHECK (length(summary) <= 4000),
  -- The last Channel message folded in.
  through_sequence bigint NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, environment_id),
  FOREIGN KEY (organization_id, environment_id) REFERENCES app.environment (organization_id, id)
);

GRANT SELECT, INSERT, UPDATE ON app.world_summary TO dead_reckoning_runtime;
ALTER TABLE app.world_summary ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.world_summary FORCE ROW LEVEL SECURITY;

CREATE POLICY world_summary_select ON app.world_summary
  FOR SELECT TO dead_reckoning_runtime
  USING (app.principal_has_environment_scope(organization_id, environment_id));
CREATE POLICY world_summary_insert ON app.world_summary
  FOR INSERT TO dead_reckoning_runtime
  WITH CHECK (
    app.principal_has_environment_scope(organization_id, environment_id)
    AND app.current_principal_type() = 'background_agent'
    AND app.operation_is('character_write')
  );
CREATE POLICY world_summary_update ON app.world_summary
  FOR UPDATE TO dead_reckoning_runtime
  USING (
    app.principal_has_environment_scope(organization_id, environment_id)
    AND app.current_principal_type() = 'background_agent'
    AND app.operation_is('character_write')
  )
  WITH CHECK (
    app.principal_has_environment_scope(organization_id, environment_id)
    AND app.current_principal_type() = 'background_agent'
    AND app.operation_is('character_write')
  );

-- Winding down an exchange: fold it into the summary, and let each Mate who
-- took part reflect on what it means to them.
ALTER TABLE app.pending_work DROP CONSTRAINT pending_work_kind_check;
ALTER TABLE app.pending_work ADD CONSTRAINT pending_work_kind_check
  CHECK (kind IN ('observation', 'mate_turn', 'director_turn', 'heartbeat', 'investigation_step', 'diary', 'wrap_up'));

-- Find was once reported "successful" just for sending the command, which is no
-- evidence the Roomba played its sound; it goes back to untested.
UPDATE app.provider_capability
SET status = 'unverified', behavior_checked = NULL, observed_result = NULL, evidence_time = NULL, updated_at = now()
WHERE name = 'local.action.find' AND status = 'available' AND observed_result = 'It played its sound.';

-- Down Migration

DELETE FROM app.pending_work WHERE kind = 'wrap_up';
ALTER TABLE app.pending_work DROP CONSTRAINT pending_work_kind_check;
ALTER TABLE app.pending_work ADD CONSTRAINT pending_work_kind_check
  CHECK (kind IN ('observation', 'mate_turn', 'director_turn', 'heartbeat', 'investigation_step', 'diary'));

DROP TABLE app.world_summary;
