-- Up Migration

-- Consolidation: a regular step that turns a Mate's repeated memories into
-- beliefs and retires memories that say the same thing. It runs as pending
-- work, one at a time per Mate, so it needs a work kind of its own.
ALTER TABLE app.pending_work DROP CONSTRAINT pending_work_kind_check;
ALTER TABLE app.pending_work ADD CONSTRAINT pending_work_kind_check
  CHECK (kind IN ('observation', 'mate_turn', 'director_turn', 'heartbeat', 'investigation_step', 'diary', 'wrap_up', 'consolidate'));

-- Down Migration

DELETE FROM app.pending_work WHERE kind = 'consolidate';
ALTER TABLE app.pending_work DROP CONSTRAINT pending_work_kind_check;
ALTER TABLE app.pending_work ADD CONSTRAINT pending_work_kind_check
  CHECK (kind IN ('observation', 'mate_turn', 'director_turn', 'heartbeat', 'investigation_step', 'diary', 'wrap_up'));
