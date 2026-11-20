-- Up Migration

-- Mates Choose When to Speak, task 11.1: a Mate picks its Urge as one of four steps (nothing, small, new,
-- new_and_matters_now) and the platform turns the step into the number kept in `urge`. The step is kept with the
-- Thought. Older Thoughts have no step.
ALTER TABLE app.mate_thought ADD COLUMN urge_step text
  CONSTRAINT mate_thought_urge_step_valid CHECK (urge_step IN ('nothing', 'small', 'new', 'new_and_matters_now'));

-- The turn facts give the step beside the Urge. Every other field stays.
CREATE OR REPLACE FUNCTION app.agent_read_turn_facts(target_entry_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = app, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  s record;
  v_result jsonb;
BEGIN
  SELECT * INTO s FROM app.agent_read_scope('read_diagnostics_facts');
  IF NOT s.can_read_diagnostics THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'turn facts need read_diagnostics';
  END IF;
  SELECT pg_catalog.jsonb_build_object(
      'entryId', m.id,
      'mateId', m.sender_mate_id,
      'mate', m.sender_label,
      'said', m.body,
      'at', m.created_at,
      'status', CASE WHEN t.id IS NULL THEN 'not_recorded'
                     WHEN t.deleted_at IS NOT NULL THEN 'retention_expired'
                     ELSE 'recorded' END,
      'inputs', CASE WHEN t.id IS NOT NULL AND t.deleted_at IS NULL THEN t.inputs_json END,
      'timing', CASE WHEN t.id IS NOT NULL AND t.deleted_at IS NULL THEN t.turn_timing END,
      -- What the Mate thought about the Perception that led to this line, and how much it wanted to say it.
      -- Null for a line from before Thoughts were kept.
      'thought', (SELECT pg_catalog.jsonb_build_object(
            'perceptionKind', th.perception_kind,
            'urge', th.urge,
            'urgeStep', th.urge_step,
            'scaledUrge', th.scaled_urge,
            'importance', th.importance,
            'reason', th.reason,
            'text', th.thought,
            'citedIds', pg_catalog.to_jsonb(th.cited_ids),
            'at', th.created_at)
          FROM app.mate_thought AS th
         WHERE th.channel_message_id = m.id
           AND th.organization_id = m.organization_id AND th.environment_id = m.environment_id
         ORDER BY th.created_at
         LIMIT 1))
    INTO v_result
    FROM app.channel_message AS m
    LEFT JOIN app.turn_input_record AS t ON t.channel_entry_id = m.id AND t.organization_id = m.organization_id
   WHERE m.id = target_entry_id
     AND m.organization_id = s.organization_id AND m.environment_id = s.environment_id
     AND m.sender_kind = 'mate';
  RETURN v_result;
END;
$$;

-- Down Migration

-- The function as migration 056 made it.
CREATE OR REPLACE FUNCTION app.agent_read_turn_facts(target_entry_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = app, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  s record;
  v_result jsonb;
BEGIN
  SELECT * INTO s FROM app.agent_read_scope('read_diagnostics_facts');
  IF NOT s.can_read_diagnostics THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'turn facts need read_diagnostics';
  END IF;
  SELECT pg_catalog.jsonb_build_object(
      'entryId', m.id,
      'mateId', m.sender_mate_id,
      'mate', m.sender_label,
      'said', m.body,
      'at', m.created_at,
      'status', CASE WHEN t.id IS NULL THEN 'not_recorded'
                     WHEN t.deleted_at IS NOT NULL THEN 'retention_expired'
                     ELSE 'recorded' END,
      'inputs', CASE WHEN t.id IS NOT NULL AND t.deleted_at IS NULL THEN t.inputs_json END,
      'timing', CASE WHEN t.id IS NOT NULL AND t.deleted_at IS NULL THEN t.turn_timing END,
      -- What the Mate thought about the Perception that led to this line, and how much it wanted to say it.
      -- Null for a line from before Thoughts were kept.
      'thought', (SELECT pg_catalog.jsonb_build_object(
            'perceptionKind', th.perception_kind,
            'urge', th.urge,
            'scaledUrge', th.scaled_urge,
            'importance', th.importance,
            'reason', th.reason,
            'text', th.thought,
            'citedIds', pg_catalog.to_jsonb(th.cited_ids),
            'at', th.created_at)
          FROM app.mate_thought AS th
         WHERE th.channel_message_id = m.id
           AND th.organization_id = m.organization_id AND th.environment_id = m.environment_id
         ORDER BY th.created_at
         LIMIT 1))
    INTO v_result
    FROM app.channel_message AS m
    LEFT JOIN app.turn_input_record AS t ON t.channel_entry_id = m.id AND t.organization_id = m.organization_id
   WHERE m.id = target_entry_id
     AND m.organization_id = s.organization_id AND m.environment_id = s.environment_id
     AND m.sender_kind = 'mate';
  RETURN v_result;
END;
$$;

ALTER TABLE app.mate_thought DROP COLUMN urge_step;
