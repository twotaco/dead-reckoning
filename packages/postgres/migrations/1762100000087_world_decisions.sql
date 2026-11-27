-- Up Migration

-- A World keeps its decisions: agreements and open questions the cast and its people
-- reached together, shared by every Mate (26 November 2026). A decision is immutable
-- once written; `supersedes` links it to an earlier decision it changed, so each
-- agreement keeps its history. Active decisions (not retired) are either `standing`
-- (agreed) or `open` (a question not yet settled). Mirroring app.world_fact: same
-- grants, RLS policies and trigger pattern.

CREATE TABLE app.world_decision (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  statement text NOT NULL CHECK (char_length(statement) BETWEEN 1 AND 400),
  status text NOT NULL CHECK (status IN ('open', 'standing')),
  agreed_by text[] NOT NULL DEFAULT '{}',
  -- At least one Source: a sensed Observation, a Mate's line, or a member's line.
  sources jsonb NOT NULL CHECK (jsonb_typeof(sources) = 'array' AND jsonb_array_length(sources) > 0),
  importance smallint NOT NULL DEFAULT 3 CHECK (importance BETWEEN 1 AND 5),
  -- clock_timestamp keeps the order of decisions added in one transaction.
  established_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  supersedes uuid,
  -- Length and start of the supersedes chain, set once when the decision is added.
  changes integer NOT NULL DEFAULT 0 CHECK (changes >= 0),
  first_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  retired_at timestamptz,
  retired_reason text CHECK (retired_reason IS NULL OR char_length(retired_reason) BETWEEN 1 AND 300),
  CHECK ((retired_at IS NULL) = (retired_reason IS NULL)),
  FOREIGN KEY (organization_id, environment_id) REFERENCES app.environment (organization_id, id)
);

CREATE INDEX world_decision_active_idx ON app.world_decision (organization_id, environment_id, established_at)
  WHERE retired_at IS NULL;

-- A target key that includes the World, so a decision can only supersede one of its own World.
ALTER TABLE app.world_decision
  ADD CONSTRAINT world_decision_world_id_key UNIQUE (organization_id, environment_id, id);

ALTER TABLE app.world_decision
  ADD CONSTRAINT world_decision_supersedes_same_world_fkey
    FOREIGN KEY (organization_id, environment_id, supersedes)
    REFERENCES app.world_decision (organization_id, environment_id, id);

-- A decision is superseded at most once.
CREATE UNIQUE INDEX world_decision_superseded_once
  ON app.world_decision (supersedes) WHERE supersedes IS NOT NULL;

-- A decision's words, sources, agreed_by, links and numbers never change; the only update is retiring it, once.
CREATE FUNCTION app.world_decision_retire_only() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.retired_at IS NOT NULL
    OR NEW.id IS DISTINCT FROM OLD.id
    OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
    OR NEW.environment_id IS DISTINCT FROM OLD.environment_id
    OR NEW.statement IS DISTINCT FROM OLD.statement
    OR NEW.status IS DISTINCT FROM OLD.status
    OR NEW.agreed_by IS DISTINCT FROM OLD.agreed_by
    OR NEW.sources IS DISTINCT FROM OLD.sources
    OR NEW.importance IS DISTINCT FROM OLD.importance
    OR NEW.established_at IS DISTINCT FROM OLD.established_at
    OR NEW.supersedes IS DISTINCT FROM OLD.supersedes
    OR NEW.changes IS DISTINCT FROM OLD.changes
    OR NEW.first_at IS DISTINCT FROM OLD.first_at THEN
    RAISE EXCEPTION 'A World decision can only be retired, once.' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER world_decision_retire_only BEFORE UPDATE ON app.world_decision
  FOR EACH ROW EXECUTE FUNCTION app.world_decision_retire_only();

GRANT SELECT, INSERT, UPDATE ON app.world_decision TO dead_reckoning_runtime;
ALTER TABLE app.world_decision ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.world_decision FORCE ROW LEVEL SECURITY;

CREATE POLICY world_decision_select ON app.world_decision
  FOR SELECT TO dead_reckoning_runtime
  USING (app.principal_has_environment_scope(organization_id, environment_id));
CREATE POLICY world_decision_insert ON app.world_decision
  FOR INSERT TO dead_reckoning_runtime
  WITH CHECK (
    app.principal_has_environment_scope(organization_id, environment_id)
    AND app.current_principal_type() = 'background_agent'
    AND app.operation_is('character_write')
  );
CREATE POLICY world_decision_update ON app.world_decision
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

COMMENT ON TABLE app.world_decision IS
  'Agreements and open questions a World''s cast settled together, shared by every Mate; supersedes links a decision to the one it changed; retired with a reason, never edited.';

-- Down Migration

DROP TRIGGER world_decision_retire_only ON app.world_decision;
DROP FUNCTION app.world_decision_retire_only();
DROP TABLE app.world_decision;
