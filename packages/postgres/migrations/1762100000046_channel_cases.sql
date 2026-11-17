-- Up Migration

-- ─────────────────────────────────────────────────────────────────────────────
-- Complete Channel decisions and investigation openings, task 2: what a case
-- opened from the Channel needs in the database.
--
-- A Channel_Case is an Investigation (payload.origin = 'channel') that no
-- gateway starts from a physical Observation, so it may have no initiating
-- Observation. A World has at most one open Channel_Case. The Case_Outcome
-- (concluded, unresolved, incomplete) is kept in the Case_History apart from the
-- status, because concluded and unresolved both end 'completed'.
--
-- No policy and no grant changes on app.investigation or app.processing_checkpoint:
-- their existing insert and update policies already admit the World's background
-- agent under 'investigation_advance'.
-- ─────────────────────────────────────────────────────────────────────────────

-- The composite foreign key to app.observation does not apply to a NULL column,
-- and investigation_initiating_observation_unique allows several NULLs, so an
-- Observation-started case keeps its one-per-Observation guarantee.
ALTER TABLE app.investigation ALTER COLUMN initiating_observation_id DROP NOT NULL;

-- One open Channel_Case per World.
CREATE UNIQUE INDEX investigation_one_open_channel_case
  ON app.investigation (organization_id, environment_id)
  WHERE ended_at IS NULL AND payload->>'origin' = 'channel';

-- Records how an open Channel_Case ended, before the case moves to its end status: its Case_Outcome and reason,
-- what is still unknown, each participating Mate's position, and each Memory_Decision. The Investigation and its
-- checkpoint move to the next version together, as every checkpoint write does (see app.append_case_history).
-- Returns false when no such open Channel_Case is in the caller's scope.
CREATE FUNCTION app.set_case_outcome(target_investigation_id uuid, case_outcome text, case_reason text,
                                     still_unknown jsonb, case_positions jsonb, case_memory_decisions jsonb)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  stamp text := to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
BEGIN
  IF app.current_principal_type() IS DISTINCT FROM 'background_agent' OR NOT app.operation_is('character_write') THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'only the character agent records how a case ended';
  END IF;
  IF case_outcome IS NULL OR case_outcome NOT IN ('concluded', 'unresolved', 'incomplete') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'a case outcome is concluded, unresolved or incomplete';
  END IF;
  IF case_reason IS NULL OR btrim(case_reason) = '' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'a case outcome needs a reason';
  END IF;
  IF jsonb_typeof(coalesce(still_unknown, '[]'::jsonb)) <> 'array'
     OR jsonb_typeof(coalesce(case_positions, '[]'::jsonb)) <> 'array'
     OR jsonb_typeof(coalesce(case_memory_decisions, '[]'::jsonb)) <> 'array' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'what is still unknown, the positions and the memory decisions are lists';
  END IF;
  UPDATE app.investigation SET
    case_history = case_history || jsonb_build_object(
      'outcome', case_outcome,
      'outcomeReason', left(btrim(case_reason), 1000),
      'unresolvedQuestions', coalesce(still_unknown, '[]'::jsonb),
      'positions', coalesce(case_positions, '[]'::jsonb),
      'memoryDecisions', coalesce(case_memory_decisions, '[]'::jsonb),
      'updatedAt', stamp),
    version = version + 1, updated_at = now()
  WHERE id = target_investigation_id AND ended_at IS NULL AND payload->>'origin' = 'channel'
    AND app.principal_has_environment_scope(organization_id, environment_id);
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  UPDATE app.processing_checkpoint SET
    version = version + 1,
    pending_work = CASE WHEN jsonb_typeof(pending_work) = 'object' AND pending_work ? 'expectedVersion'
                        THEN jsonb_set(pending_work, '{expectedVersion}', to_jsonb(version + 1)) ELSE pending_work END,
    updated_at = now()
  WHERE investigation_id = target_investigation_id;
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION app.set_case_outcome(uuid, text, text, jsonb, jsonb, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_case_outcome(uuid, text, text, jsonb, jsonb, jsonb) TO dead_reckoning_runtime;

COMMENT ON FUNCTION app.set_case_outcome(uuid, text, text, jsonb, jsonb, jsonb) IS
  'Records how an open Channel_Case ended (concluded, unresolved or incomplete) with its reason, what is still unknown, each Mate''s position and each Memory_Decision. Only the World''s character agent under character_write.';

-- Down Migration

DROP FUNCTION app.set_case_outcome(uuid, text, text, jsonb, jsonb, jsonb);

-- Cases with no initiating Observation are Channel_Cases: take what points at them, then remove them.
UPDATE app.channel_message SET investigation_id = NULL
  WHERE investigation_id IN (SELECT id FROM app.investigation WHERE initiating_observation_id IS NULL);
UPDATE app.action_record SET investigation_id = NULL
  WHERE investigation_id IN (SELECT id FROM app.investigation WHERE initiating_observation_id IS NULL);
DELETE FROM app.processing_checkpoint
  WHERE investigation_id IN (SELECT id FROM app.investigation WHERE initiating_observation_id IS NULL);
DELETE FROM app.investigation WHERE initiating_observation_id IS NULL;

DROP INDEX app.investigation_one_open_channel_case;
ALTER TABLE app.investigation ALTER COLUMN initiating_observation_id SET NOT NULL;
