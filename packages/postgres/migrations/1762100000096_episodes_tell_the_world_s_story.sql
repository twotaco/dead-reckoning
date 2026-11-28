-- Up Migration

-- Episodes tell the World's story, group 1: the database.
--
-- The number is 096 because 087 to 095 were taken on main first (it was written as 092).
--
-- 1. The episode job reads the World's Thoughts. It runs as the World's character agent (a background agent) with the
--    operation `episode_write`. The policy is `mate_thought_select_background_agent` (1762100000050) with only the
--    operation changed. That policy, and every other one, is left exactly as it is: this adds a read and weakens nothing.
--    No grant changes: the runtime role already holds SELECT on app.mate_thought.
-- 2. Every saved version of the running World summary is kept, so an episode can be told from the summary as it stood
--    when its day began. A definer trigger on app.world_summary appends each saved row; the runtime role gets SELECT
--    and nothing else, so a version is only ever added, never changed. Clearing a World's summary clears its versions.
--    The read policy is the summary's own (`world_summary_select`, 1762100000023): environment scope. History begins
--    at this migration; nothing is backfilled. No Mate or Director is given a version.
-- 3. The episode job reads a day of Thoughts, Channel lines and actions by creation time; each gets an index for that.

CREATE POLICY mate_thought_select_episode ON app.mate_thought
  FOR SELECT TO dead_reckoning_runtime
  USING (
    app.current_principal_type() = 'background_agent'
    AND app.principal_has_environment_scope(organization_id, environment_id)
    AND app.operation_is('episode_write')
  );

CREATE TABLE app.world_summary_version (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  organization_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  summary text NOT NULL,
  -- The last Channel message the saved summary covered.
  through_sequence bigint NOT NULL,
  -- The newest Thought a wrap-up had reflected on when the summary was saved (app.world_summary.thoughts_through).
  thoughts_through timestamptz,
  saved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (organization_id, environment_id) REFERENCES app.environment (organization_id, id)
);

CREATE INDEX world_summary_version_at_idx ON app.world_summary_version (organization_id, environment_id, saved_at DESC);

ALTER TABLE app.world_summary_version ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.world_summary_version FORCE ROW LEVEL SECURITY;

GRANT SELECT ON app.world_summary_version TO dead_reckoning_runtime;

CREATE POLICY world_summary_version_select ON app.world_summary_version
  FOR SELECT TO dead_reckoning_runtime
  USING (app.principal_has_environment_scope(organization_id, environment_id));

COMMENT ON TABLE app.world_summary_version IS
  'Each saved version of a World''s running summary, with the Channel position it covered and when it was saved. Appended by a trigger on app.world_summary; never changed; cleared with the summary. For episodes, remakes and debugging; never given to a Mate or the Director.';

-- Appends the saved summary as a new version. Only a row that was really written reaches an AFTER trigger, so a save the
-- summary's own WHERE refused adds nothing; an update that changes neither the summary nor its position (such as one that
-- only moves thoughts_through) adds nothing either. Every insert is a version.
CREATE FUNCTION app.keep_world_summary_version() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
BEGIN
  INSERT INTO app.world_summary_version (organization_id, environment_id, summary, through_sequence, thoughts_through)
  VALUES (NEW.organization_id, NEW.environment_id, NEW.summary, NEW.through_sequence, NEW.thoughts_through);
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION app.keep_world_summary_version() FROM PUBLIC;

CREATE TRIGGER world_summary_keep_version
  AFTER INSERT ON app.world_summary
  FOR EACH ROW EXECUTE FUNCTION app.keep_world_summary_version();

CREATE TRIGGER world_summary_keep_changed_version
  AFTER UPDATE ON app.world_summary
  FOR EACH ROW
  WHEN (OLD.summary IS DISTINCT FROM NEW.summary OR OLD.through_sequence IS DISTINCT FROM NEW.through_sequence)
  EXECUTE FUNCTION app.keep_world_summary_version();

-- Clearing a World's summary clears its history.
CREATE FUNCTION app.clear_world_summary_versions() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
BEGIN
  DELETE FROM app.world_summary_version
  WHERE organization_id = OLD.organization_id AND environment_id = OLD.environment_id;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION app.clear_world_summary_versions() FROM PUBLIC;

CREATE TRIGGER world_summary_clear_versions
  AFTER DELETE ON app.world_summary
  FOR EACH ROW EXECUTE FUNCTION app.clear_world_summary_versions();

CREATE INDEX mate_thought_world_created_idx ON app.mate_thought (organization_id, environment_id, created_at);
CREATE INDEX channel_message_world_created_idx ON app.channel_message (organization_id, environment_id, created_at);
CREATE INDEX action_record_world_created_idx ON app.action_record (organization_id, environment_id, created_at);

-- Down Migration

DROP INDEX app.action_record_world_created_idx;
DROP INDEX app.channel_message_world_created_idx;
DROP INDEX app.mate_thought_world_created_idx;

DROP TRIGGER world_summary_clear_versions ON app.world_summary;
DROP FUNCTION app.clear_world_summary_versions();
DROP TRIGGER world_summary_keep_changed_version ON app.world_summary;
DROP TRIGGER world_summary_keep_version ON app.world_summary;
DROP FUNCTION app.keep_world_summary_version();
DROP TABLE app.world_summary_version;
DROP POLICY mate_thought_select_episode ON app.mate_thought;
