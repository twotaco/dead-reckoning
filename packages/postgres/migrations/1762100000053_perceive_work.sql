-- Up Migration

-- Mates Choose When to Speak: one `perceive` job is one Perception. It thinks for every Mate that receives
-- the Perception, then lets the one with the highest scaled Urge speak.
ALTER TABLE app.pending_work DROP CONSTRAINT pending_work_kind_check;
ALTER TABLE app.pending_work ADD CONSTRAINT pending_work_kind_check
  CHECK (kind IN ('observation', 'mate_turn', 'director_turn', 'heartbeat', 'investigation_step', 'diary', 'wrap_up', 'consolidate', 'perceive'));

-- Down Migration

DELETE FROM app.pending_work WHERE kind = 'perceive';
ALTER TABLE app.pending_work DROP CONSTRAINT pending_work_kind_check;
ALTER TABLE app.pending_work ADD CONSTRAINT pending_work_kind_check
  CHECK (kind IN ('observation', 'mate_turn', 'director_turn', 'heartbeat', 'investigation_step', 'diary', 'wrap_up', 'consolidate'));
