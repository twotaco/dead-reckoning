-- Up Migration

-- Mates Choose When to Speak: a wrap-up reflects the Thoughts Mates kept, and a Thought about a
-- reading saves no Channel line. The summary's through_sequence cannot say which Thoughts were
-- already reflected on, so the summary also holds the time of the newest Thought reflected on.
-- shortcut: a cursor by created_at (set by clock_timestamp), so a Thought that commits later than
-- one with a later time could be skipped; the window is one insert and its commit.

ALTER TABLE app.world_summary ADD COLUMN thoughts_through timestamptz;

COMMENT ON COLUMN app.world_summary.thoughts_through IS
  'The created_at of the newest Mate Thought a wrap-up has reflected on; null before the first. Set only with a summary save.';

-- Down Migration

ALTER TABLE app.world_summary DROP COLUMN thoughts_through;
