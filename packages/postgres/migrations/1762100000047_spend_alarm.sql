-- Up Migration

-- ─────────────────────────────────────────────────────────────────────────────
-- Complete Channel decisions and investigation openings, task 7: the daily
-- spend alarm.
--
-- An owner sets a Daily_Spend_Limit for a World (tokens, in the World's own
-- director settings as dailySpendAlarmTokens). When the World's model use for
-- its local day passes it, one alarm is recorded for that World and day, with
-- the tokens used by each Mate and by the Director. The alarm only warns: it
-- reads model_usage_record and writes nothing else, and never touches pending
-- work. No price or cost is recorded anywhere, so it counts input plus output
-- tokens.
-- ─────────────────────────────────────────────────────────────────────────────

CREATE TABLE app.spend_alarm (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  -- The World's own local day the alarm is for.
  day date NOT NULL,
  limit_tokens bigint NOT NULL CHECK (limit_tokens BETWEEN 1000 AND 1000000000),
  used_tokens bigint NOT NULL CHECK (used_tokens > limit_tokens),
  -- [{ actorKind, mateId, name, tokens }], most tokens first.
  by_actor jsonb NOT NULL CHECK (jsonb_typeof(by_actor) = 'array'),
  raised_at timestamptz NOT NULL DEFAULT now(),
  -- At most one alarm per World per local day.
  UNIQUE (environment_id, day),
  FOREIGN KEY (organization_id, environment_id) REFERENCES app.environment (organization_id, id) ON DELETE CASCADE
);

ALTER TABLE app.spend_alarm ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.spend_alarm FORCE ROW LEVEL SECURITY;

-- Read only, and only by the World's administrators. Rows are written by app.raise_spend_alarms() alone.
GRANT SELECT ON app.spend_alarm TO dead_reckoning_runtime;
CREATE POLICY spend_alarm_select ON app.spend_alarm
  FOR SELECT TO dead_reckoning_runtime
  USING (
    app.principal_has_environment_scope(organization_id, environment_id)
    AND app.interactive_role_allows(organization_id, ARRAY['administrator'])
  );

COMMENT ON TABLE app.spend_alarm IS
  'One warning per World per local day that its model use passed the Daily_Spend_Limit its owner set. Tokens, not money: no price is recorded.';

-- Raises an alarm for each World whose model use for its local day passes its limit and has none yet for that day.
-- Called by the web service's worker between jobs. Returns how many it raised.
CREATE FUNCTION app.raise_spend_alarms()
RETURNS integer
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  world record;
  local_day date;
  day_start timestamptz;
  next_start timestamptz;
  used bigint;
  by_actor jsonb;
  inserted integer;
  raised integer := 0;
BEGIN
  FOR world IN
    SELECT e.organization_id, e.id, e.time_zone, (e.director->>'dailySpendAlarmTokens')::bigint AS limit_tokens
    FROM app.environment AS e
    WHERE e.status = 'active'
      AND jsonb_typeof(e.director->'dailySpendAlarmTokens') = 'number'
      AND e.director->>'dailySpendAlarmTokens' ~ '^[0-9]{4,10}$'
      AND (e.director->>'dailySpendAlarmTokens')::bigint BETWEEN 1000 AND 1000000000
  LOOP
    BEGIN
      local_day := (now() AT TIME ZONE world.time_zone)::date;
      day_start := local_day::timestamp AT TIME ZONE world.time_zone;
      next_start := (local_day + 1)::timestamp AT TIME ZONE world.time_zone;
    EXCEPTION WHEN invalid_parameter_value OR invalid_datetime_format THEN
      -- A World whose time zone cannot be read is skipped, never stopped.
      CONTINUE;
    END;
    SELECT coalesce(sum(coalesce(u.input_tokens, 0) + coalesce(u.output_tokens, 0)), 0)::bigint INTO used
    FROM app.model_usage_record AS u
    WHERE u.organization_id = world.organization_id AND u.environment_id = world.id
      AND u.called_at >= day_start AND u.called_at < next_start;
    CONTINUE WHEN used <= world.limit_tokens;
    SELECT coalesce(jsonb_agg(jsonb_build_object('actorKind', t.actor_kind, 'mateId', t.actor_id, 'name', coalesce(t.display_name, 'Director'), 'tokens', t.tokens)
                              ORDER BY t.tokens DESC, t.display_name), '[]'::jsonb) INTO by_actor
    FROM (
      SELECT u.actor_kind, u.actor_id, m.display_name,
             sum(coalesce(u.input_tokens, 0) + coalesce(u.output_tokens, 0))::bigint AS tokens
      FROM app.model_usage_record AS u
      LEFT JOIN app.mate AS m ON m.id = u.actor_id AND m.organization_id = u.organization_id
      WHERE u.organization_id = world.organization_id AND u.environment_id = world.id
        AND u.called_at >= day_start AND u.called_at < next_start
      GROUP BY u.actor_kind, u.actor_id, m.display_name
    ) AS t;
    INSERT INTO app.spend_alarm (organization_id, environment_id, day, limit_tokens, used_tokens, by_actor)
    VALUES (world.organization_id, world.id, local_day, world.limit_tokens, used, by_actor)
    ON CONFLICT (environment_id, day) DO NOTHING;
    GET DIAGNOSTICS inserted = ROW_COUNT;
    raised := raised + inserted;
  END LOOP;
  RETURN raised;
END;
$$;

REVOKE ALL ON FUNCTION app.raise_spend_alarms() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.raise_spend_alarms() TO dead_reckoning_runtime;

COMMENT ON FUNCTION app.raise_spend_alarms() IS
  'Raises one spend alarm for each World over its Daily_Spend_Limit for its local day, at most one per World per day. Reads model_usage_record; changes no work.';

-- Down Migration

DROP FUNCTION app.raise_spend_alarms();
DROP TABLE app.spend_alarm;
