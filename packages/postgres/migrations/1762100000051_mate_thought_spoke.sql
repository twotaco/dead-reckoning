-- Up Migration

-- Mates Choose When to Speak: a Thought is saved before the Mate speaks and kept
-- for a retry, so when the line is posted the Thought must be marked as spoken.
-- That is the only change a Thought ever gets: channel_message_id goes from null
-- to a line, together with spoke = true. Migration 050 and its policies are unchanged.

GRANT UPDATE (spoke, channel_message_id) ON app.mate_thought TO dead_reckoning_runtime;

CREATE POLICY mate_thought_update_background_agent ON app.mate_thought
  FOR UPDATE TO dead_reckoning_runtime
  USING (
    app.current_principal_type() = 'background_agent'
    AND app.principal_has_environment_scope(organization_id, environment_id)
    AND app.operation_is('character_write')
  )
  WITH CHECK (
    app.current_principal_type() = 'background_agent'
    AND app.principal_has_environment_scope(organization_id, environment_id)
    AND app.operation_is('character_write')
  );

CREATE FUNCTION app.mate_thought_mark_spoke_only() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF (to_jsonb(NEW) - 'spoke' - 'channel_message_id') IS DISTINCT FROM (to_jsonb(OLD) - 'spoke' - 'channel_message_id')
     OR OLD.channel_message_id IS NOT NULL
     OR NEW.channel_message_id IS NULL
     OR NEW.spoke IS NOT TRUE THEN
    RAISE EXCEPTION 'A Thought can only be marked as spoken, once, with its line'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER mate_thought_mark_spoke_only
  BEFORE UPDATE ON app.mate_thought
  FOR EACH ROW EXECUTE FUNCTION app.mate_thought_mark_spoke_only();

COMMENT ON TABLE app.mate_thought IS
  'What a Mate thought about one Perception, spoken about or not. Not a Memory. Inserted and read by the World''s character agent; the only update is marking it spoken, once, with its line (spoke and channel_message_id); never deleted.';

-- Down Migration

DROP TRIGGER mate_thought_mark_spoke_only ON app.mate_thought;
DROP FUNCTION app.mate_thought_mark_spoke_only();
DROP POLICY mate_thought_update_background_agent ON app.mate_thought;
REVOKE UPDATE (spoke, channel_message_id) ON app.mate_thought FROM dead_reckoning_runtime;
COMMENT ON TABLE app.mate_thought IS
  'What a Mate thought about one Perception, spoken about or not. Not a Memory. Inserted and read by the World''s character agent; never updated or deleted.';
