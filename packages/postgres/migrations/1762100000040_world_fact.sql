-- Up Migration

-- What a World's cast has established from evidence about its home, devices and
-- routines, each with the records it rests on (Sources). It is shared by every
-- Mate in the World and adds to the running summary rather than replacing it.
-- The character agent adds a fact and retires one; a retired fact is kept with
-- its reason and time and is never shown to a Mate again. Row security matches
-- app.world_summary (migration 23).
CREATE TABLE app.world_fact (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  statement text NOT NULL CHECK (char_length(statement) BETWEEN 1 AND 300),
  -- At least one Source: a sensed Observation or a member's line.
  sources jsonb NOT NULL CHECK (jsonb_typeof(sources) = 'array' AND jsonb_array_length(sources) > 0),
  -- clock_timestamp keeps the order of facts added in one transaction.
  established_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  retired_at timestamptz,
  retired_reason text CHECK (retired_reason IS NULL OR char_length(retired_reason) BETWEEN 1 AND 300),
  CHECK ((retired_at IS NULL) = (retired_reason IS NULL)),
  FOREIGN KEY (organization_id, environment_id) REFERENCES app.environment (organization_id, id)
);

CREATE INDEX world_fact_active_idx ON app.world_fact (organization_id, environment_id, established_at)
  WHERE retired_at IS NULL;

-- A fact's words and Sources never change; the only update is retiring it, once.
CREATE FUNCTION app.world_fact_retire_only() RETURNS trigger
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

CREATE TRIGGER world_fact_retire_only BEFORE UPDATE ON app.world_fact
  FOR EACH ROW EXECUTE FUNCTION app.world_fact_retire_only();

GRANT SELECT, INSERT, UPDATE ON app.world_fact TO dead_reckoning_runtime;
ALTER TABLE app.world_fact ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.world_fact FORCE ROW LEVEL SECURITY;

CREATE POLICY world_fact_select ON app.world_fact
  FOR SELECT TO dead_reckoning_runtime
  USING (app.principal_has_environment_scope(organization_id, environment_id));
CREATE POLICY world_fact_insert ON app.world_fact
  FOR INSERT TO dead_reckoning_runtime
  WITH CHECK (
    app.principal_has_environment_scope(organization_id, environment_id)
    AND app.current_principal_type() = 'background_agent'
    AND app.operation_is('character_write')
  );
CREATE POLICY world_fact_update ON app.world_fact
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

COMMENT ON TABLE app.world_fact IS
  'Facts a World''s cast established from evidence, shared by every Mate, each with its Sources; retired with a reason, never edited.';

-- Down Migration

DROP TABLE app.world_fact;
DROP FUNCTION app.world_fact_retire_only();
