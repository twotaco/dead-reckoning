-- Up Migration

-- Mates Choose When to Speak: what a Mate thought about one Perception, kept
-- whether or not it spoke. A Thought is not a Memory: Memories still come from
-- the reflection at wrap-up, which is given the exchange's Thoughts.
-- Row security matches app.turn_input_record: the World's character agent
-- inserts and selects; nothing updates or deletes a Thought.

CREATE TABLE app.mate_thought (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  mate_id uuid NOT NULL,
  -- What it thought about: a reading (sensed), a Channel line (told) or the result of its own action (result).
  perception_id uuid NOT NULL,
  perception_kind text NOT NULL CHECK (perception_kind IN ('sensed', 'told', 'result')),
  -- The Moment this Perception belongs to, so a Moment's lines can be counted and its Thoughts read together.
  moment_id uuid NOT NULL,
  -- The newest Channel message when the Thought was saved, so Thoughts can be read by Channel position.
  after_sequence bigint NOT NULL DEFAULT 0,
  urge numeric(4, 3) NOT NULL CHECK (urge BETWEEN 0 AND 1),
  -- The Urge after the Mate's Talkativeness scaled it (0.5 to 1.5 times the Urge).
  scaled_urge numeric(5, 3) NOT NULL CHECK (scaled_urge BETWEEN 0 AND 1.5),
  importance smallint NOT NULL CHECK (importance BETWEEN 1 AND 5),
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 300),
  thought text NOT NULL CHECK (char_length(thought) BETWEEN 1 AND 600),
  cited_ids text[] NOT NULL DEFAULT '{}',
  spoke boolean NOT NULL,
  channel_message_id uuid REFERENCES app.channel_message (id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (spoke = (channel_message_id IS NOT NULL)),
  FOREIGN KEY (organization_id, environment_id) REFERENCES app.environment (organization_id, id),
  FOREIGN KEY (organization_id, environment_id, mate_id) REFERENCES app.mate (organization_id, environment_id, id),
  -- A retried job cannot save a second Thought for the same Mate and Perception.
  UNIQUE (mate_id, perception_id)
);

CREATE INDEX mate_thought_world_idx ON app.mate_thought (organization_id, environment_id, after_sequence);
CREATE INDEX mate_thought_mate_idx ON app.mate_thought (mate_id, after_sequence);

ALTER TABLE app.mate_thought ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.mate_thought FORCE ROW LEVEL SECURITY;

GRANT SELECT, INSERT ON app.mate_thought TO dead_reckoning_runtime;

CREATE POLICY mate_thought_select_background_agent ON app.mate_thought
  FOR SELECT TO dead_reckoning_runtime
  USING (
    app.current_principal_type() = 'background_agent'
    AND app.principal_has_environment_scope(organization_id, environment_id)
    AND app.operation_is('character_write')
  );

CREATE POLICY mate_thought_insert_background_agent ON app.mate_thought
  FOR INSERT TO dead_reckoning_runtime
  WITH CHECK (
    app.current_principal_type() = 'background_agent'
    AND app.principal_has_environment_scope(organization_id, environment_id)
    AND app.operation_is('character_write')
  );

COMMENT ON TABLE app.mate_thought IS
  'What a Mate thought about one Perception, spoken about or not. Not a Memory. Inserted and read by the World''s character agent; never updated or deleted.';

-- The Spend_Alarm lives with the World's other settings in environment.director,
-- beside moveBudget: "spendAlarmTokens" (input plus output tokens per local day,
-- a whole number from 1; absent means no alarm) and "spendAlarmWarnedOn" (the
-- last local day it warned, as YYYY-MM-DD). It stops nothing and delays nothing.
ALTER TABLE app.environment
  ADD CONSTRAINT environment_spend_alarm_valid CHECK (
    (director->'spendAlarmTokens' IS NULL
      OR (jsonb_typeof(director->'spendAlarmTokens') = 'number'
          AND director->>'spendAlarmTokens' ~ '^[1-9][0-9]{0,11}$'))
    AND (director->'spendAlarmWarnedOn' IS NULL
      OR (jsonb_typeof(director->'spendAlarmWarnedOn') = 'string'
          AND director->>'spendAlarmWarnedOn' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'))
  );

-- Down Migration

ALTER TABLE app.environment DROP CONSTRAINT environment_spend_alarm_valid;
UPDATE app.environment SET director = director - 'spendAlarmTokens' - 'spendAlarmWarnedOn'
  WHERE director ? 'spendAlarmTokens' OR director ? 'spendAlarmWarnedOn';
DROP TABLE app.mate_thought;
