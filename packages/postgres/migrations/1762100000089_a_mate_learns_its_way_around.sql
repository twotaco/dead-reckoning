-- Up Migration

-- A Mate learns its way around: group 1 (database).
--
-- Three separate tables:
--   app.world_place   – shared place record for every Mate in the World
--   app.route_fact    – a Mate's learned route to a named place
--   app.go_to_record  – tracks each time a Mate tries to go to a place
--
-- Four SECURITY DEFINER functions used by the character agent and the owner.

-- ── app.world_place ──────────────────────────────────────────────────────────
-- Mirrors app.world_fact exactly, plus place_name. Shared by every Mate in the
-- World. Written only by the place wrap-up step (background_agent/character_write).

CREATE TABLE app.world_place (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  FOREIGN KEY (organization_id, environment_id) REFERENCES app.environment (organization_id, id),
  place_name text NOT NULL CHECK (char_length(trim(place_name)) BETWEEN 1 AND 60),
  statement text NOT NULL CHECK (char_length(statement) BETWEEN 1 AND 300),
  sources jsonb NOT NULL CHECK (jsonb_typeof(sources) = 'array' AND jsonb_array_length(sources) > 0),
  established_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  replaces uuid,
  CONSTRAINT world_place_world_id_key UNIQUE (organization_id, environment_id, id),
  CONSTRAINT world_place_replaces_same_world_fkey
    FOREIGN KEY (organization_id, environment_id, replaces)
    REFERENCES app.world_place (organization_id, environment_id, id),
  changes integer NOT NULL DEFAULT 0 CHECK (changes >= 0),
  first_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  importance smallint NOT NULL DEFAULT 3 CHECK (importance BETWEEN 1 AND 5),
  retired_at timestamptz,
  retired_reason text CHECK (retired_reason IS NULL OR char_length(retired_reason) BETWEEN 1 AND 300),
  CHECK ((retired_at IS NULL) = (retired_reason IS NULL))
);

CREATE INDEX world_place_active_idx ON app.world_place (organization_id, environment_id, established_at)
  WHERE retired_at IS NULL;

-- A place is replaced at most once.
CREATE UNIQUE INDEX world_place_replaced_once ON app.world_place (replaces)
  WHERE replaces IS NOT NULL;

-- One active place per name, case-insensitive, per World.
CREATE UNIQUE INDEX world_place_active_name ON app.world_place (organization_id, environment_id, LOWER(place_name))
  WHERE retired_at IS NULL;

CREATE FUNCTION app.world_place_retire_only() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.retired_at IS NOT NULL
    OR NEW.id IS DISTINCT FROM OLD.id
    OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
    OR NEW.environment_id IS DISTINCT FROM OLD.environment_id
    OR NEW.place_name IS DISTINCT FROM OLD.place_name
    OR NEW.statement IS DISTINCT FROM OLD.statement
    OR NEW.sources IS DISTINCT FROM OLD.sources
    OR NEW.established_at IS DISTINCT FROM OLD.established_at
    OR NEW.replaces IS DISTINCT FROM OLD.replaces
    OR NEW.importance IS DISTINCT FROM OLD.importance
    OR NEW.changes IS DISTINCT FROM OLD.changes
    OR NEW.first_at IS DISTINCT FROM OLD.first_at THEN
    RAISE EXCEPTION 'A World place can only be retired, once.' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER world_place_retire_only BEFORE UPDATE ON app.world_place
  FOR EACH ROW EXECUTE FUNCTION app.world_place_retire_only();

GRANT SELECT, INSERT, UPDATE ON app.world_place TO dead_reckoning_runtime;
ALTER TABLE app.world_place ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.world_place FORCE ROW LEVEL SECURITY;

CREATE POLICY world_place_select ON app.world_place
  FOR SELECT TO dead_reckoning_runtime
  USING (app.principal_has_environment_scope(organization_id, environment_id));
CREATE POLICY world_place_insert ON app.world_place
  FOR INSERT TO dead_reckoning_runtime
  WITH CHECK (
    app.principal_has_environment_scope(organization_id, environment_id)
    AND app.current_principal_type() = 'background_agent'
    AND app.operation_is('character_write')
  );
CREATE POLICY world_place_update ON app.world_place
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

COMMENT ON TABLE app.world_place IS
  'Places a World''s space holds, settled from pictures, member words and Arrivals, shared by every Mate; replaces links a Place to the one it changed; retired with a reason, never edited.';

-- ── app.route_fact ───────────────────────────────────────────────────────────
-- A Mate's learned route to a named place, written by app.write_route_fact on
-- Arrival. SECURITY DEFINER functions only; SELECT for World members.

CREATE TABLE app.route_fact (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  FOREIGN KEY (organization_id, environment_id) REFERENCES app.environment (organization_id, id),
  mate_id uuid NOT NULL,
  FOREIGN KEY (organization_id, environment_id, mate_id) REFERENCES app.mate (organization_id, environment_id, id),
  provider_id uuid NOT NULL,
  FOREIGN KEY (organization_id, environment_id, provider_id) REFERENCES app.provider (organization_id, environment_id, id),
  place_name text NOT NULL CHECK (char_length(trim(place_name)) BETWEEN 1 AND 60),
  moves_summary text NOT NULL CHECK (char_length(moves_summary) BETWEEN 1 AND 1000),
  total_distance_mm numeric NOT NULL CHECK (total_distance_mm >= 0),
  cited_look_again_id uuid NOT NULL,
  FOREIGN KEY (organization_id, environment_id, cited_look_again_id)
    REFERENCES app.observation (organization_id, environment_id, id),
  cited_action_record_ids uuid[] NOT NULL DEFAULT '{}',
  retired_at timestamptz,
  retired_reason text CHECK (retired_reason IS NULL OR retired_reason IN ('shorter', 'go_to_failed', 'removed')),
  CHECK ((retired_at IS NULL) = (retired_reason IS NULL)),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- One active Route_Fact per Mate + place (case-insensitive).
CREATE UNIQUE INDEX route_fact_active_place ON app.route_fact
  (organization_id, environment_id, mate_id, LOWER(place_name))
  WHERE retired_at IS NULL;

COMMENT ON TABLE app.route_fact IS
  'A Mate''s learned route to a named place: moves, distance, and the Look_Again it arrived with. Written by app.write_route_fact on Arrival. Retired, never deleted.';

ALTER TABLE app.route_fact ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.route_fact FORCE ROW LEVEL SECURITY;

CREATE POLICY route_fact_select ON app.route_fact
  FOR SELECT TO dead_reckoning_runtime
  USING (app.principal_has_environment_scope(organization_id, environment_id));

GRANT SELECT ON app.route_fact TO dead_reckoning_runtime;

-- ── app.go_to_record ─────────────────────────────────────────────────────────
-- One Go_To attempt: started when a Mate first proposes a destination, closed
-- when the Movement_Loop ends. Same RLS as app.route_fact.

CREATE TABLE app.go_to_record (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  FOREIGN KEY (organization_id, environment_id) REFERENCES app.environment (organization_id, id),
  mate_id uuid NOT NULL,
  place_name text NOT NULL,
  route_fact_id uuid,
  FOREIGN KEY (route_fact_id) REFERENCES app.route_fact (id),
  sequences_used integer NOT NULL DEFAULT 0 CHECK (sequences_used >= 0),
  arrived boolean NOT NULL DEFAULT false,
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  ended_at timestamptz
);

COMMENT ON TABLE app.go_to_record IS
  'Each attempt a Mate makes to go to a named place: when it started, which Route_Fact it cited, how many sequences it used, and whether it arrived.';

ALTER TABLE app.go_to_record ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.go_to_record FORCE ROW LEVEL SECURITY;

CREATE POLICY go_to_record_select ON app.go_to_record
  FOR SELECT TO dead_reckoning_runtime
  USING (app.principal_has_environment_scope(organization_id, environment_id));

GRANT SELECT ON app.go_to_record TO dead_reckoning_runtime;

-- ── Functions ────────────────────────────────────────────────────────────────

-- app.write_route_fact: background_agent under character_write.
-- Checks the Mate is embodied. Checks the Look_Again belongs to that Body and World.
-- Looks up the latest Go_To for this Mate+Place to decide whether to replace or skip.
-- Returns the new route_fact id, or null when no insert happened.
CREATE FUNCTION app.write_route_fact(
  target_environment_id uuid,
  target_mate_id uuid,
  p_place_name text,
  p_moves_summary text,
  p_total_distance_mm numeric,
  p_cited_look_again_id uuid,
  p_cited_action_record_ids uuid[]
)
RETURNS uuid
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  body app.embodiment%ROWTYPE;
  existing app.route_fact%ROWTYPE;
  latest_go_to app.go_to_record%ROWTYPE;
  new_id uuid;
  clean_name text := btrim(coalesce(p_place_name, ''));
BEGIN
  -- Authorization: background_agent under character_write.
  SELECT e.* INTO body
  FROM app.embodiment AS e
  WHERE e.environment_id = target_environment_id AND e.mate_id = target_mate_id
  FOR UPDATE;
  IF NOT FOUND OR NOT (app.current_principal_type() = 'background_agent'
                       AND app.principal_has_environment_scope(body.organization_id, body.environment_id)
                       AND app.operation_is('character_write')) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'only the character agent records a Route_Fact';
  END IF;

  -- The Look_Again must belong to this Body and World.
  IF NOT EXISTS (
    SELECT 1 FROM app.observation AS o
    WHERE o.id = p_cited_look_again_id
      AND o.organization_id = body.organization_id
      AND o.environment_id = body.environment_id
      AND o.provider_id = body.provider_id
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'the Look_Again observation does not belong to this Body';
  END IF;

  -- The latest Go_To for this Mate+Place (ended or not), to judge replacement.
  SELECT g.* INTO latest_go_to
  FROM app.go_to_record AS g
  WHERE g.organization_id = body.organization_id
    AND g.environment_id = body.environment_id
    AND g.mate_id = body.mate_id
    AND LOWER(g.place_name) = LOWER(clean_name)
  ORDER BY g.started_at DESC, g.id DESC
  LIMIT 1;

  -- Look for an existing active Route_Fact for this Mate+Place.
  SELECT f.* INTO existing
  FROM app.route_fact AS f
  WHERE f.organization_id = body.organization_id
    AND f.environment_id = body.environment_id
    AND f.mate_id = body.mate_id
    AND LOWER(f.place_name) = LOWER(clean_name)
    AND f.retired_at IS NULL
  FOR UPDATE;

  IF FOUND THEN
    -- Replace when shorter distance, or when the latest Go_To using this route failed to arrive.
    IF p_total_distance_mm < existing.total_distance_mm THEN
      UPDATE app.route_fact SET retired_at = now(), retired_reason = 'shorter' WHERE id = existing.id;
    ELSIF latest_go_to.route_fact_id = existing.id AND NOT latest_go_to.arrived THEN
      UPDATE app.route_fact SET retired_at = now(), retired_reason = 'go_to_failed' WHERE id = existing.id;
    ELSE
      -- Existing route is at least as good and was not known to have failed; keep it.
      RETURN NULL;
    END IF;
  END IF;

  INSERT INTO app.route_fact (
    organization_id, environment_id, mate_id, provider_id,
    place_name, moves_summary, total_distance_mm,
    cited_look_again_id, cited_action_record_ids
  ) VALUES (
    body.organization_id, body.environment_id, body.mate_id, body.provider_id,
    clean_name, p_moves_summary, p_total_distance_mm,
    p_cited_look_again_id, coalesce(p_cited_action_record_ids, '{}')
  )
  RETURNING id INTO new_id;

  -- Cap at PLACES_MAX = 20 active Route_Facts per Mate; retire the oldest over the cap.
  UPDATE app.route_fact SET retired_at = now(), retired_reason = 'shorter'
  WHERE id IN (
    SELECT f.id FROM app.route_fact AS f
    WHERE f.organization_id = body.organization_id
      AND f.environment_id = body.environment_id
      AND f.mate_id = body.mate_id
      AND f.retired_at IS NULL
    ORDER BY f.created_at ASC, f.id ASC
    OFFSET 20
  );

  RETURN new_id;
END;
$$;

REVOKE ALL ON FUNCTION app.write_route_fact(uuid, uuid, text, text, numeric, uuid, uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.write_route_fact(uuid, uuid, text, text, numeric, uuid, uuid[]) TO dead_reckoning_runtime;

-- app.start_go_to: background_agent under character_write.
-- Inserts a go_to_record row and returns its id.
CREATE FUNCTION app.start_go_to(
  target_environment_id uuid,
  target_mate_id uuid,
  p_place_name text,
  p_route_fact_id uuid
)
RETURNS uuid
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  body app.embodiment%ROWTYPE;
  new_id uuid;
BEGIN
  SELECT e.* INTO body
  FROM app.embodiment AS e
  WHERE e.environment_id = target_environment_id AND e.mate_id = target_mate_id;
  IF NOT FOUND OR NOT (app.current_principal_type() = 'background_agent'
                       AND app.principal_has_environment_scope(body.organization_id, body.environment_id)
                       AND app.operation_is('character_write')) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'only the character agent starts a Go_To';
  END IF;

  INSERT INTO app.go_to_record (organization_id, environment_id, mate_id, place_name, route_fact_id)
  VALUES (body.organization_id, body.environment_id, body.mate_id, btrim(coalesce(p_place_name, '')), p_route_fact_id)
  RETURNING id INTO new_id;

  RETURN new_id;
END;
$$;

REVOKE ALL ON FUNCTION app.start_go_to(uuid, uuid, text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.start_go_to(uuid, uuid, text, uuid) TO dead_reckoning_runtime;

-- app.close_go_to: background_agent under character_write.
-- Updates sequences_used, arrived, and ended_at. No-op when already ended.
CREATE FUNCTION app.close_go_to(
  p_go_to_id uuid,
  p_sequences_used integer,
  p_arrived boolean
)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  rec app.go_to_record%ROWTYPE;
BEGIN
  SELECT g.* INTO rec
  FROM app.go_to_record AS g
  WHERE g.id = p_go_to_id
  FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  IF NOT (app.current_principal_type() = 'background_agent'
          AND app.principal_has_environment_scope(rec.organization_id, rec.environment_id)
          AND app.operation_is('character_write')) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'only the character agent closes a Go_To';
  END IF;
  -- No-op when already closed.
  IF rec.ended_at IS NOT NULL THEN RETURN; END IF;

  UPDATE app.go_to_record
  SET sequences_used = p_sequences_used, arrived = p_arrived, ended_at = clock_timestamp()
  WHERE id = p_go_to_id;
END;
$$;

REVOKE ALL ON FUNCTION app.close_go_to(uuid, integer, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.close_go_to(uuid, integer, boolean) TO dead_reckoning_runtime;

-- app.remove_route_fact: administrator of the World under action_approval.
-- Retires the fact as 'removed'. Same pattern as app.remove_body_fact.
CREATE FUNCTION app.remove_route_fact(
  target_environment_id uuid,
  target_fact_id uuid
)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  held app.route_fact%ROWTYPE;
BEGIN
  SELECT f.* INTO held
  FROM app.route_fact AS f
  WHERE f.environment_id = target_environment_id AND f.id = target_fact_id
  FOR UPDATE;
  IF FOUND AND NOT (app.interactive_role_allows(held.organization_id, ARRAY['administrator'])
                    AND app.principal_has_environment_scope(held.organization_id, held.environment_id)
                    AND app.operation_is('action_approval')) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'only the owner removes a Route_Fact';
  END IF;
  IF NOT FOUND OR held.retired_at IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'that is not an active Route_Fact';
  END IF;
  UPDATE app.route_fact SET retired_at = now(), retired_reason = 'removed' WHERE id = held.id;
END;
$$;

REVOKE ALL ON FUNCTION app.remove_route_fact(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.remove_route_fact(uuid, uuid) TO dead_reckoning_runtime;

-- go_to_record.route_fact_id keeps ON DELETE SET NULL (PostgreSQL 14 cannot
-- set only one column of a composite key to null). This trigger enforces the
-- same-World scope that a composite FK would.
CREATE FUNCTION app.go_to_record_route_fact_is_own() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.route_fact_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM app.route_fact AS rf
    WHERE rf.id = NEW.route_fact_id
      AND rf.organization_id = NEW.organization_id
      AND rf.environment_id = NEW.environment_id
  ) THEN
    RAISE EXCEPTION 'A go_to_record can only reference a route_fact in its own World'
      USING ERRCODE = '23503';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER go_to_record_route_fact_is_own
  BEFORE INSERT OR UPDATE OF route_fact_id, organization_id, environment_id ON app.go_to_record
  FOR EACH ROW EXECUTE FUNCTION app.go_to_record_route_fact_is_own();

-- Down Migration

DROP TRIGGER go_to_record_route_fact_is_own ON app.go_to_record;
DROP FUNCTION app.go_to_record_route_fact_is_own();
DROP FUNCTION app.remove_route_fact(uuid, uuid);
DROP FUNCTION app.close_go_to(uuid, integer, boolean);
DROP FUNCTION app.start_go_to(uuid, uuid, text, uuid);
DROP FUNCTION app.write_route_fact(uuid, uuid, text, text, numeric, uuid, uuid[]);
DROP TABLE app.go_to_record;
DROP TABLE app.route_fact;
DROP TRIGGER world_place_retire_only ON app.world_place;
DROP FUNCTION app.world_place_retire_only();
DROP TABLE app.world_place;
