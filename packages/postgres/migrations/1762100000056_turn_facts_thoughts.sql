-- Up Migration

-- Mates Choose When to Speak, task 8.1: the turn facts for a Mate's Channel message also give the Thought and the Urge
-- behind it, beside what the Mate said. Every field the tool had stays. Reading Thoughts is allowed to an Agent Client
-- holding read_diagnostics, in the same operation and World as the turn facts, and to nothing else.
CREATE POLICY mate_thought_select_agent_client ON app.mate_thought
  FOR SELECT TO dead_reckoning_runtime
  USING (
    app.current_principal_type() = 'agent_client'
    AND organization_id = app.context_uuid('app.organization_id')
    AND app.context_has_environment(environment_id)
    AND app.operation_is('read_diagnostics_facts')
  );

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

-- Down Migration

-- The function as migration 039 made it.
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
      'timing', CASE WHEN t.id IS NOT NULL AND t.deleted_at IS NULL THEN t.turn_timing END)
    INTO v_result
    FROM app.channel_message AS m
    LEFT JOIN app.turn_input_record AS t ON t.channel_entry_id = m.id AND t.organization_id = m.organization_id
   WHERE m.id = target_entry_id
     AND m.organization_id = s.organization_id AND m.environment_id = s.environment_id
     AND m.sender_kind = 'mate';
  RETURN v_result;
END;
$$;

DROP POLICY mate_thought_select_agent_client ON app.mate_thought;
