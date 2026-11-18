-- Up Migration

-- Mates Choose When to Speak: a Thought may only point at a line its own Mate
-- posted, in the same World and organization. The foreign key on
-- channel_message_id checks only that the line exists, and foreign key checks skip
-- row security, so a line of another Mate, World or organization could be linked.
-- Both functions run as the caller, so row security on app.channel_message applies
-- too. Migrations 050 and 051, their policies and grants are unchanged.

CREATE FUNCTION app.mate_thought_line_is_own(
  p_organization_id uuid, p_environment_id uuid, p_mate_id uuid, p_message_id uuid
) RETURNS boolean
LANGUAGE sql
STABLE
AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.channel_message m
    WHERE m.id = p_message_id
      AND m.organization_id = p_organization_id
      AND m.environment_id = p_environment_id
      AND m.sender_kind = 'mate'
      AND m.sender_mate_id = p_mate_id
  );
$$;

CREATE OR REPLACE FUNCTION app.mate_thought_mark_spoke_only() RETURNS trigger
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
  IF NOT app.mate_thought_line_is_own(NEW.organization_id, NEW.environment_id, NEW.mate_id, NEW.channel_message_id) THEN
    RAISE EXCEPTION 'A Thought can only point at a line its own Mate posted in its own World'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION app.mate_thought_insert_line_is_own() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.channel_message_id IS NOT NULL
     AND NOT app.mate_thought_line_is_own(NEW.organization_id, NEW.environment_id, NEW.mate_id, NEW.channel_message_id) THEN
    RAISE EXCEPTION 'A Thought can only point at a line its own Mate posted in its own World'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER mate_thought_insert_line_is_own
  BEFORE INSERT ON app.mate_thought
  FOR EACH ROW EXECUTE FUNCTION app.mate_thought_insert_line_is_own();

-- Down Migration

DROP TRIGGER mate_thought_insert_line_is_own ON app.mate_thought;
DROP FUNCTION app.mate_thought_insert_line_is_own();

CREATE OR REPLACE FUNCTION app.mate_thought_mark_spoke_only() RETURNS trigger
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

DROP FUNCTION app.mate_thought_line_is_own(uuid, uuid, uuid, uuid);
