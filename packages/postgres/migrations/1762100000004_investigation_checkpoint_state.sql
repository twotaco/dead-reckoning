-- Up Migration

-- One persisted physical Observation starts at most one Investigation. This makes
-- retried gateway/start requests return the same durable workflow prefix.
CREATE UNIQUE INDEX investigation_initiating_observation_unique
  ON app.investigation (organization_id, environment_id, initiating_observation_id);

-- Active and waiting checkpoints carry exactly one pending step bound to the
-- checkpoint version. Terminal checkpoints carry no pending work.
ALTER TABLE app.processing_checkpoint
  ADD CONSTRAINT processing_checkpoint_pending_work_state_check
  CHECK (
    (
      outcome_state IN ('completed', 'incomplete')
      AND pending_work = '[]'::jsonb
      AND current_step = outcome_state
    )
    OR
    (
      outcome_state IS DISTINCT FROM 'completed'
      AND outcome_state IS DISTINCT FROM 'incomplete'
      AND jsonb_typeof(pending_work) = 'object'
      AND pending_work ? 'kind'
      AND pending_work ? 'effectId'
      AND pending_work ? 'expectedVersion'
      AND pending_work->>'kind' = current_step
      AND pending_work->>'expectedVersion' = version::text
      AND btrim(pending_work->>'effectId') <> ''
      AND (
        outcome_state IS NULL
        OR (
          outcome_state = 'waiting_for_approval'
          AND current_step = 'await_approval'
        )
      )
    )
  );

-- Down Migration

ALTER TABLE app.processing_checkpoint
  DROP CONSTRAINT processing_checkpoint_pending_work_state_check;

DROP INDEX app.investigation_initiating_observation_unique;
