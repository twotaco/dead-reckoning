-- Up Migration

-- ─────────────────────────────────────────────────────────────────────────────
-- Task 2.1: Data infrastructure for recording and sequencing World events
-- ─────────────────────────────────────────────────────────────────────────────

-- ── world_event_sequence: one row per World ─────────────────────────────────

CREATE TABLE app.world_event_sequence (
  -- Bookkeeping for its World only, so it goes when the World does.
  environment_id uuid PRIMARY KEY REFERENCES app.environment(id) ON DELETE CASCADE,
  organization_id uuid NOT NULL REFERENCES app.organization(id) ON DELETE CASCADE,
  last_seq bigint NOT NULL DEFAULT 0
);

ALTER TABLE app.world_event_sequence ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.world_event_sequence FORCE ROW LEVEL SECURITY;

-- No GRANT to dead_reckoning_runtime: access is only through the SECURITY
-- DEFINER function below, which runs as the migration owner (BYPASSRLS).

-- Backfill one row for every existing World so the first call for a
-- pre-existing environment never relies on the INSERT ON CONFLICT path.
INSERT INTO app.world_event_sequence (environment_id, organization_id)
SELECT id, organization_id FROM app.environment;

-- ── Counter functions ───────────────────────────────────────────────────────
-- take_world_event_seq is internal: only the definer functions and the insert
-- triggers below call it, and no runtime role may. It creates a World's row on
-- first use. The row stays locked until the transaction commits, so positions
-- commit in order and a reader never skips one that commits late.

CREATE FUNCTION app.take_world_event_seq(target_organization_id uuid, target_environment_id uuid)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, pg_temp
AS $$
DECLARE
  v_next_seq bigint;
BEGIN
  INSERT INTO world_event_sequence (environment_id, organization_id, last_seq)
    VALUES (target_environment_id, target_organization_id, 0)
    ON CONFLICT (environment_id) DO NOTHING;
  UPDATE world_event_sequence
     SET last_seq = last_seq + 1
   WHERE environment_id = target_environment_id
     AND organization_id = target_organization_id
  RETURNING last_seq INTO v_next_seq;
  IF v_next_seq IS NULL THEN
    RAISE EXCEPTION 'that World does not belong to that organization';
  END IF;
  RETURN v_next_seq;
END;
$$;

REVOKE ALL ON FUNCTION app.take_world_event_seq(uuid, uuid) FROM PUBLIC;

-- The checked form for code that needs a position outside an insert.
CREATE FUNCTION app.next_world_event_seq(target_environment_id uuid)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, pg_temp
AS $$
DECLARE
  v_organization_id uuid := app.context_uuid('app.organization_id');
BEGIN
  IF v_organization_id IS NULL OR NOT app.principal_has_environment_scope(v_organization_id, target_environment_id) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'that World is outside this principal''s scope';
  END IF;
  RETURN app.take_world_event_seq(v_organization_id, target_environment_id);
END;
$$;

REVOKE ALL ON FUNCTION app.next_world_event_seq(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.next_world_event_seq(uuid) TO dead_reckoning_runtime;

-- ── turn_input_record ───────────────────────────────────────────────────────

CREATE TABLE app.turn_input_record (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  channel_entry_id uuid NOT NULL UNIQUE,
  mate_id uuid NOT NULL,
  inputs_json jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  FOREIGN KEY (organization_id, environment_id)
    REFERENCES app.environment (organization_id, id)
);

CREATE INDEX turn_input_record_retention_idx
  ON app.turn_input_record (created_at) WHERE deleted_at IS NULL;

ALTER TABLE app.turn_input_record ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.turn_input_record FORCE ROW LEVEL SECURITY;

GRANT SELECT, INSERT ON app.turn_input_record TO dead_reckoning_runtime;

-- Agent Client read: only with the correct operation context.
CREATE POLICY turn_input_record_select_agent_client ON app.turn_input_record
  FOR SELECT TO dead_reckoning_runtime
  USING (
    app.current_principal_type() = 'agent_client'
    AND organization_id = app.context_uuid('app.organization_id')
    AND app.context_has_environment(environment_id)
    AND app.operation_is('read_diagnostics_facts')
  );

-- Background Agent writes turn input records in the Mate-turn commit path.
CREATE POLICY turn_input_record_insert_background_agent ON app.turn_input_record
  FOR INSERT TO dead_reckoning_runtime
  WITH CHECK (
    app.current_principal_type() = 'background_agent'
    AND app.principal_has_environment_scope(organization_id, environment_id)
    AND app.operation_is('character_write')
  );

-- Retention runs only through app.soft_delete_expired_turn_input_records, so
-- no runtime role may update these records.

-- ── model_usage_record ──────────────────────────────────────────────────────

CREATE TABLE app.model_usage_record (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  -- The Mate who made the call; null for the Director, which is not a Mate.
  actor_id uuid,
  actor_kind text NOT NULL CHECK (actor_kind IN ('mate', 'director')),
  model_identifier text NOT NULL,
  input_tokens int,
  output_tokens int,
  elapsed_ms int NOT NULL,
  called_at timestamptz NOT NULL,
  FOREIGN KEY (organization_id, environment_id)
    REFERENCES app.environment (organization_id, id),
  CHECK ((actor_kind = 'mate') = (actor_id IS NOT NULL))
);

CREATE INDEX model_usage_record_spend_idx
  ON app.model_usage_record (organization_id, environment_id, called_at);

ALTER TABLE app.model_usage_record ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.model_usage_record FORCE ROW LEVEL SECURITY;

GRANT SELECT, INSERT ON app.model_usage_record TO dead_reckoning_runtime;

-- Agent Client read: only with the correct operation context.
CREATE POLICY model_usage_record_select_agent_client ON app.model_usage_record
  FOR SELECT TO dead_reckoning_runtime
  USING (
    app.current_principal_type() = 'agent_client'
    AND organization_id = app.context_uuid('app.organization_id')
    AND app.context_has_environment(environment_id)
    AND app.operation_is('read_diagnostics_spend')
  );

-- Background Agent writes model usage records independently.
CREATE POLICY model_usage_record_insert_background_agent ON app.model_usage_record
  FOR INSERT TO dead_reckoning_runtime
  WITH CHECK (
    app.current_principal_type() = 'background_agent'
    AND app.principal_has_environment_scope(organization_id, environment_id)
  );

-- ── gateway_status_event ────────────────────────────────────────────────────

CREATE TABLE app.gateway_status_event (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  gateway_id uuid NOT NULL,
  status text NOT NULL CHECK (status IN ('online', 'offline')),
  event_time timestamptz NOT NULL DEFAULT now(),
  world_event_seq bigint NOT NULL,
  FOREIGN KEY (organization_id, environment_id)
    REFERENCES app.environment (organization_id, id),
  FOREIGN KEY (organization_id, environment_id, gateway_id)
    REFERENCES app.gateway (organization_id, environment_id, id)
);

CREATE INDEX gateway_status_event_stream_idx
  ON app.gateway_status_event (organization_id, environment_id, world_event_seq);

ALTER TABLE app.gateway_status_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.gateway_status_event FORCE ROW LEVEL SECURITY;

-- Written only by the definer functions below; the runtime role only reads.
GRANT SELECT ON app.gateway_status_event TO dead_reckoning_runtime;

-- Agent Client read: with either read_channel_events or read_diagnostics_events.
CREATE POLICY gateway_status_event_select_agent_client ON app.gateway_status_event
  FOR SELECT TO dead_reckoning_runtime
  USING (
    app.current_principal_type() = 'agent_client'
    AND organization_id = app.context_uuid('app.organization_id')
    AND app.context_has_environment(environment_id)
    AND (app.operation_is('read_channel_events') OR app.operation_is('read_diagnostics_events'))
  );

-- ── Gateway online detection ────────────────────────────────────────────────
-- Called from the GatewayService after touch_gateway. Records 'online' only
-- when the gateway had no status yet or its latest status is 'offline', so a
-- gateway that stays online records one event, not one every few minutes.
-- SECURITY DEFINER, like touch_gateway, and it takes only the token's hash.
CREATE FUNCTION app.record_gateway_online(token_digest bytea)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = app, pg_temp
AS $$
DECLARE
  v_org_id      uuid;
  v_env_id      uuid;
  v_gw_id       uuid;
  v_last_status text;
BEGIN
  SELECT g.organization_id, g.environment_id, g.id
    INTO v_org_id, v_env_id, v_gw_id
    FROM app.gateway g
   WHERE octet_length(token_digest) = 32
     AND g.token_hash = token_digest
     AND g.removed_at IS NULL;
  IF NOT FOUND THEN RETURN; END IF;
  -- Serialise this gateway's transitions, so two requests at once record one.
  PERFORM 1 FROM app.gateway g WHERE g.id = v_gw_id FOR UPDATE;
  SELECT e.status INTO v_last_status
    FROM app.gateway_status_event e
   WHERE e.gateway_id = v_gw_id
     AND e.organization_id = v_org_id
     AND e.environment_id = v_env_id
   ORDER BY e.world_event_seq DESC LIMIT 1;
  IF v_last_status = 'online' THEN RETURN; END IF;
  INSERT INTO gateway_status_event (organization_id, environment_id, gateway_id, status, world_event_seq)
    VALUES (v_org_id, v_env_id, v_gw_id, 'online', app.take_world_event_seq(v_org_id, v_env_id));
END;
$$;

REVOKE ALL ON FUNCTION app.record_gateway_online(bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.record_gateway_online(bytea) TO dead_reckoning_runtime;

-- Periodic offline detection: marks every gateway that has been silent longer
-- than the threshold and does not yet have an 'offline' event as its latest.
CREATE FUNCTION app.record_gateway_offline_events(online_threshold_ms int DEFAULT 600000)
RETURNS int
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = app, pg_temp
AS $$
DECLARE
  v_gw     RECORD;
  v_count  int := 0;
BEGIN
  FOR v_gw IN
    SELECT g.organization_id, g.environment_id, g.id AS gateway_id
      FROM app.gateway g
     WHERE g.removed_at IS NULL
       AND g.last_seen_at IS NOT NULL
       AND g.last_seen_at < now() - make_interval(secs => online_threshold_ms / 1000.0)
       AND coalesce((
         SELECT e.status FROM app.gateway_status_event e
          WHERE e.gateway_id = g.id
            AND e.organization_id = g.organization_id
            AND e.environment_id = g.environment_id
          ORDER BY e.world_event_seq DESC LIMIT 1
       ), 'online') <> 'offline'
     FOR UPDATE OF g
  LOOP
    INSERT INTO gateway_status_event (organization_id, environment_id, gateway_id, status, world_event_seq)
      VALUES (v_gw.organization_id, v_gw.environment_id, v_gw.gateway_id, 'offline',
              app.take_world_event_seq(v_gw.organization_id, v_gw.environment_id));
    v_count := v_count + 1;
  END LOOP;
  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION app.record_gateway_offline_events(int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.record_gateway_offline_events(int) TO dead_reckoning_runtime;

-- ── Turn input record retention ─────────────────────────────────────────────
-- Soft-deletes rows older than the given number of days, clearing inputs_json.
-- SECURITY DEFINER so the idle task can run it without a transaction-runner
-- principal context.
CREATE FUNCTION app.soft_delete_expired_turn_input_records(retention_days int DEFAULT 30)
RETURNS int
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = app, pg_temp
AS $$
DECLARE
  v_count int;
BEGIN
  -- It acts on every World, so a mistaken argument must never wipe recent records.
  IF retention_days IS NULL OR retention_days < 7 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'turn input records are kept at least 7 days';
  END IF;
  UPDATE app.turn_input_record
     SET deleted_at = now(), inputs_json = NULL
   WHERE created_at < now() - retention_days * interval '1 day'
     AND deleted_at IS NULL;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION app.soft_delete_expired_turn_input_records(int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.soft_delete_expired_turn_input_records(int) TO dead_reckoning_runtime;

-- ── world_event_seq columns on existing tables ──────────────────────────────

ALTER TABLE app.channel_message ADD COLUMN world_event_seq bigint;
ALTER TABLE app.observation ADD COLUMN world_event_seq bigint;
ALTER TABLE app.provider_capability ADD COLUMN world_event_seq bigint;

CREATE INDEX channel_message_event_seq_idx
  ON app.channel_message (organization_id, environment_id, world_event_seq)
  WHERE world_event_seq IS NOT NULL;

CREATE INDEX observation_event_seq_idx
  ON app.observation (organization_id, environment_id, world_event_seq)
  WHERE world_event_seq IS NOT NULL;

CREATE INDEX provider_capability_event_seq_idx
  ON app.provider_capability (organization_id, environment_id, world_event_seq)
  WHERE world_event_seq IS NOT NULL;

-- ── Positions set by the database ───────────────────────────────────────────
-- Every Channel message and every observation takes the next position in its
-- World as it is inserted, whatever code path writes it, and a capability takes
-- one when a check changes its result. No runtime role gets UPDATE on these
-- tables: observations stay unchanged evidence.

CREATE FUNCTION app.stamp_world_event_seq()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, pg_temp
AS $$
BEGIN
  NEW.world_event_seq := app.take_world_event_seq(NEW.organization_id, NEW.environment_id);
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION app.stamp_world_event_seq() FROM PUBLIC;

-- Existing rows get positions in the order they happened, so a reader's first
-- catch-up starts from the World's real history.
CREATE TEMPORARY TABLE world_event_backfill ON COMMIT DROP AS
SELECT kind, id, environment_id,
       row_number() OVER (PARTITION BY environment_id ORDER BY created_at, kind, tiebreak, id) AS seq
  FROM (
    SELECT 'channel_message' AS kind, id, environment_id, created_at, sequence AS tiebreak FROM app.channel_message
    UNION ALL
    SELECT 'observation', id, environment_id, created_at, 0 FROM app.observation
  ) AS events;

UPDATE app.channel_message AS m SET world_event_seq = b.seq
  FROM world_event_backfill AS b WHERE b.kind = 'channel_message' AND b.id = m.id;
UPDATE app.observation AS o SET world_event_seq = b.seq
  FROM world_event_backfill AS b WHERE b.kind = 'observation' AND b.id = o.id;
UPDATE app.world_event_sequence AS w SET last_seq = b.last_seq
  FROM (SELECT environment_id, max(seq) AS last_seq FROM world_event_backfill GROUP BY environment_id) AS b
 WHERE b.environment_id = w.environment_id;

CREATE TRIGGER channel_message_world_event_seq
  BEFORE INSERT ON app.channel_message
  FOR EACH ROW EXECUTE FUNCTION app.stamp_world_event_seq();

CREATE TRIGGER observation_world_event_seq
  BEFORE INSERT ON app.observation
  FOR EACH ROW EXECUTE FUNCTION app.stamp_world_event_seq();

CREATE TRIGGER provider_capability_world_event_seq
  BEFORE UPDATE OF status, observed_result, evidence_time ON app.provider_capability
  FOR EACH ROW
  WHEN (OLD.status IS DISTINCT FROM NEW.status
     OR OLD.observed_result IS DISTINCT FROM NEW.observed_result
     OR OLD.evidence_time IS DISTINCT FROM NEW.evidence_time)
  EXECUTE FUNCTION app.stamp_world_event_seq();

-- Down Migration

DROP TRIGGER provider_capability_world_event_seq ON app.provider_capability;
DROP TRIGGER observation_world_event_seq ON app.observation;
DROP TRIGGER channel_message_world_event_seq ON app.channel_message;
DROP FUNCTION app.stamp_world_event_seq();

DROP INDEX app.provider_capability_event_seq_idx;
DROP INDEX app.observation_event_seq_idx;
DROP INDEX app.channel_message_event_seq_idx;
ALTER TABLE app.provider_capability DROP COLUMN world_event_seq;
ALTER TABLE app.observation DROP COLUMN world_event_seq;
ALTER TABLE app.channel_message DROP COLUMN world_event_seq;

DROP FUNCTION app.soft_delete_expired_turn_input_records(int);
DROP FUNCTION app.record_gateway_offline_events(int);
DROP FUNCTION app.record_gateway_online(bytea);
DROP TABLE app.gateway_status_event;
DROP TABLE app.model_usage_record;
DROP TABLE app.turn_input_record;
DROP FUNCTION app.next_world_event_seq(uuid);
DROP FUNCTION app.take_world_event_seq(uuid, uuid);
DROP TABLE app.world_event_sequence;
