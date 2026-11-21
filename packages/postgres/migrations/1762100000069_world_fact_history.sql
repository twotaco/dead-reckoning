-- Up Migration

-- Merge the World's facts, group 1: a fact is a State, and a State that changed
-- keeps its history as a chain. `replaces` links a fact to the earlier fact of its
-- own World whose State it changed. `changes` and `first_at` hold the length and
-- the start of the chain, set once when the fact is added, so reading a fact never
-- walks the chain. `importance` (1 to 5) is judged for the whole World by the
-- wrap-up that adds the fact. Every fact written before this migration was written
-- as an event, so each is retired once and kept. No grant, policy or row security
-- setting changes: the existing insert policy covers the new columns.

-- A target key that includes the World, so a fact can only replace one of its own World.
ALTER TABLE app.world_fact
  ADD CONSTRAINT world_fact_world_id_key UNIQUE (organization_id, environment_id, id);

ALTER TABLE app.world_fact ADD COLUMN replaces uuid;
ALTER TABLE app.world_fact
  ADD CONSTRAINT world_fact_replaces_same_world_fkey
    FOREIGN KEY (organization_id, environment_id, replaces)
    REFERENCES app.world_fact (organization_id, environment_id, id);

ALTER TABLE app.world_fact ADD COLUMN changes integer NOT NULL DEFAULT 0 CHECK (changes >= 0);
ALTER TABLE app.world_fact ADD COLUMN first_at timestamptz;

-- The trigger refuses any change to a retired fact, so it is off for this one fill.
ALTER TABLE app.world_fact DISABLE TRIGGER world_fact_retire_only;
UPDATE app.world_fact SET first_at = established_at;
ALTER TABLE app.world_fact ENABLE TRIGGER world_fact_retire_only;
ALTER TABLE app.world_fact ALTER COLUMN first_at SET NOT NULL;
ALTER TABLE app.world_fact ALTER COLUMN first_at SET DEFAULT clock_timestamp();

-- The default only fills the facts this migration retires.
ALTER TABLE app.world_fact ADD COLUMN importance smallint NOT NULL DEFAULT 3 CHECK (importance BETWEEN 1 AND 5);

-- A fact is replaced at most once.
CREATE UNIQUE INDEX world_fact_replaced_once ON app.world_fact (replaces) WHERE replaces IS NOT NULL;

-- A fact's words, Sources, links and numbers never change; the only update is retiring it, once.
CREATE OR REPLACE FUNCTION app.world_fact_retire_only() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.retired_at IS NOT NULL
    OR NEW.id IS DISTINCT FROM OLD.id
    OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
    OR NEW.environment_id IS DISTINCT FROM OLD.environment_id
    OR NEW.statement IS DISTINCT FROM OLD.statement
    OR NEW.sources IS DISTINCT FROM OLD.sources
    OR NEW.established_at IS DISTINCT FROM OLD.established_at
    OR NEW.replaces IS DISTINCT FROM OLD.replaces
    OR NEW.importance IS DISTINCT FROM OLD.importance
    OR NEW.changes IS DISTINCT FROM OLD.changes
    OR NEW.first_at IS DISTINCT FROM OLD.first_at THEN
    RAISE EXCEPTION 'A World fact can only be retired, once.' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$;

-- The facts written as events are kept, out of the Mates' way.
UPDATE app.world_fact
  SET retired_at = now(), retired_reason = 'Kept before facts were states.'
  WHERE retired_at IS NULL;

COMMENT ON TABLE app.world_fact IS
  'States a World''s cast established from evidence, shared by every Mate, each with its Sources; replaces links a State to the one it changed; retired with a reason, never edited.';

-- Down Migration

ALTER TABLE app.world_fact DISABLE TRIGGER world_fact_retire_only;
UPDATE app.world_fact SET retired_at = NULL, retired_reason = NULL
  WHERE retired_reason = 'Kept before facts were states.';
ALTER TABLE app.world_fact ENABLE TRIGGER world_fact_retire_only;

CREATE OR REPLACE FUNCTION app.world_fact_retire_only() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.retired_at IS NOT NULL
    OR NEW.id IS DISTINCT FROM OLD.id
    OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
    OR NEW.environment_id IS DISTINCT FROM OLD.environment_id
    OR NEW.statement IS DISTINCT FROM OLD.statement
    OR NEW.sources IS DISTINCT FROM OLD.sources
    OR NEW.established_at IS DISTINCT FROM OLD.established_at THEN
    RAISE EXCEPTION 'A World fact can only be retired, once.' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$;

DROP INDEX app.world_fact_replaced_once;
ALTER TABLE app.world_fact DROP COLUMN replaces;
ALTER TABLE app.world_fact DROP COLUMN changes;
ALTER TABLE app.world_fact DROP COLUMN first_at;
ALTER TABLE app.world_fact DROP COLUMN importance;
ALTER TABLE app.world_fact DROP CONSTRAINT world_fact_world_id_key;

COMMENT ON TABLE app.world_fact IS
  'Facts a World''s cast established from evidence, shared by every Mate, each with its Sources; retired with a reason, never edited.';
