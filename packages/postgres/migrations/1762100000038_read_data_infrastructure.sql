-- Up Migration

-- ─────────────────────────────────────────────────────────────────────────────
-- Task 2.1: Data infrastructure for recording and sequencing World events
-- ─────────────────────────────────────────────────────────────────────────────

-- ── world_event_sequence: one row per World ─────────────────────────────────

CREATE TABLE app.world_event_sequence (
  environment_id uuid PRIMARY KEY REFERENCES app.environment(id),
  organization_id uuid NOT NULL REFERENCES app.organization(id),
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

-- ── SECURITY DEFINER counter function ───────────────────────────────────────

CREATE FUNCTION app.next_world_event_seq(target_environment_id uuid)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, pg_temp
AS $$
DECLARE
  v_organization_id uuid;
  v_next_seq        bigint;
BEGIN
  v_organization_id := current_setting('app.organization_id')::uuid;
  IF NOT app.principal_has_environment_scope(v_organization_id, target_environment_id) THEN
    RAISE EXCEPTION 'principal does not have scope for environment %', target_environment_id;
  END IF;
  INSERT INTO world_event_sequence (environment_id, organization_id, last_seq)
    VALUES (target_environment_id, v_organization_id, 0)
    ON CONFLICT (environment_id) DO NOTHING;
  UPDATE world_event_sequence
     SET last_seq = last_seq + 1
   WHERE environment_id = target_environment_id
  RETURNING last_seq INTO v_next_seq;
  RETURN v_next_seq;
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

GRANT SELECT, INSERT, UPDATE ON app.turn_input_record TO dead_reckoning_runtime;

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

-- Retention job soft-deletes by setting deleted_at and nulling inputs_json.
CREATE POLICY turn_input_record_update_background_agent ON app.turn_input_record
  FOR UPDATE TO dead_reckoning_runtime
  USING (
    app.current_principal_type() = 'background_agent'
    AND app.principal_has_environment_scope(organization_id, environment_id)
  );

-- ── model_usage_record ──────────────────────────────────────────────────────

CREATE TABLE app.model_usage_record (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  actor_kind text NOT NULL CHECK (actor_kind IN ('mate', 'director')),
  model_identifier text NOT NULL,
  input_tokens int,
  output_tokens int,
  elapsed_ms int NOT NULL,
  called_at timestamptz NOT NULL,
  FOREIGN KEY (organization_id, environment_id)
    REFERENCES app.environment (organization_id, id)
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

GRANT SELECT, INSERT ON app.gateway_status_event TO dead_reckoning_runtime;

-- Agent Client read: with either read_channel_events or read_diagnostics_events.
CREATE POLICY gateway_status_event_select_agent_client ON app.gateway_status_event
  FOR SELECT TO dead_reckoning_runtime
  USING (
    app.current_principal_type() = 'agent_client'
    AND organization_id = app.context_uuid('app.organization_id')
    AND app.context_has_environment(environment_id)
    AND (app.operation_is('read_channel_events') OR app.operation_is('read_diagnostics_events'))
  );

-- Background Agent writes gateway status events.
CREATE POLICY gateway_status_event_insert_background_agent ON app.gateway_status_event
  FOR INSERT TO dead_reckoning_runtime
  WITH CHECK (
    app.current_principal_type() = 'background_agent'
    AND app.principal_has_environment_scope(organization_id, environment_id)
  );

-- ── Gateway online detection ────────────────────────────────────────────────
-- Called from the GatewayService AFTER touch_gateway. Detects an online
-- transition (last_seen_at was NULL or older than the threshold), allocates
-- a world_event_seq, and inserts a gateway_status_event.
-- SECURITY DEFINER so it can bypass RLS for both world_event_sequence and
-- gateway_status_event, like touch_gateway itself.
CREATE FUNCTION app.record_gateway_online(
  token_digest bytea,
  online_threshold_ms int DEFAULT 600000
)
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
  v_last_time   timestamptz;
  v_seq         bigint;
BEGIN
  SELECT g.organization_id, g.environment_id, g.id
    INTO v_org_id, v_env_id, v_gw_id
    FROM app.gateway g
   WHERE octet_length(token_digest) = 32
     AND g.token_hash = token_digest
     AND g.removed_at IS NULL;
  IF NOT FOUND THEN RETURN; END IF;
  -- Check the most recent status event for this gateway.
  SELECT e.status, e.event_time INTO v_last_status, v_last_time
    FROM app.gateway_status_event e
   WHERE e.gateway_id = v_gw_id
     AND e.organization_id = v_org_id
     AND e.environment_id = v_env_id
   ORDER BY e.event_time DESC LIMIT 1;
  -- Already online: skip.
  IF v_last_status = 'online'
     AND v_last_time > now() - make_interval(secs => online_threshold_ms / 1000.0)
  THEN RETURN; END IF;
  -- Atomic seq increment (bypasses RLS as migration owner).
  INSERT INTO world_event_sequence (environment_id, organization_id, last_seq)
    VALUES (v_env_id, v_org_id, 0)
    ON CONFLICT (environment_id) DO NOTHING;
  UPDATE world_event_sequence SET last_seq = last_seq + 1
   WHERE environment_id = v_env_id
  RETURNING last_seq INTO v_seq;
  INSERT INTO gateway_status_event (organization_id, environment_id, gateway_id, status, world_event_seq)
    VALUES (v_org_id, v_env_id, v_gw_id, 'online', v_seq);
END;
$$;

REVOKE ALL ON FUNCTION app.record_gateway_online(bytea, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.record_gateway_online(bytea, int) TO dead_reckoning_runtime;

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
  v_seq    bigint;
  v_count  int := 0;
BEGIN
  FOR v_gw IN
    SELECT g.organization_id, g.environment_id, g.id AS gateway_id
      FROM app.gateway g
     WHERE g.removed_at IS NULL
       AND g.last_seen_at IS NOT NULL
       AND g.last_seen_at < now() - make_interval(secs => online_threshold_ms / 1000.0)
       AND NOT EXISTS (
         SELECT 1 FROM app.gateway_status_event e
          WHERE e.gateway_id = g.id
            AND e.organization_id = g.organization_id
            AND e.environment_id = g.environment_id
            AND e.status = 'offline'
            AND e.event_time > g.last_seen_at
       )
  LOOP
    INSERT INTO world_event_sequence (environment_id, organization_id, last_seq)
      VALUES (v_gw.environment_id, v_gw.organization_id, 0)
      ON CONFLICT (environment_id) DO NOTHING;
    UPDATE world_event_sequence SET last_seq = last_seq + 1
     WHERE environment_id = v_gw.environment_id
    RETURNING last_seq INTO v_seq;
    INSERT INTO gateway_status_event (organization_id, environment_id, gateway_id, status, world_event_seq)
      VALUES (v_gw.organization_id, v_gw.environment_id, v_gw.gateway_id, 'offline', v_seq);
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

-- ── UPDATE grants and policies for world_event_seq stamping ─────────────────
-- observation: only INSERT was granted before; we need UPDATE for seq stamping.
GRANT UPDATE ON app.observation TO dead_reckoning_runtime;
CREATE POLICY observation_update_seq ON app.observation
  FOR UPDATE TO dead_reckoning_runtime
  USING (
    app.current_principal_type() = 'environment_gateway'
    AND app.principal_has_environment_scope(organization_id, environment_id)
    AND app.operation_is('observation_ingest')
  );

-- channel_message: only SELECT/INSERT were granted before; we need UPDATE for seq stamping.
GRANT UPDATE ON app.channel_message TO dead_reckoning_runtime;
CREATE POLICY channel_message_update_seq ON app.channel_message
  FOR UPDATE TO dead_reckoning_runtime
  USING (
    app.current_principal_type() = 'background_agent'
    AND app.principal_has_environment_scope(organization_id, environment_id)
    AND app.operation_is('character_write')
  );

-- ── Down Migration ──────────────────────────────────────────────────────────

-- Drop indexes on existing tables
-- DROP INDEX app.provider_capability_event_seq_idx;
-- DROP INDEX app.observation_event_seq_idx;
-- DROP INDEX app.channel_message_event_seq_idx;

-- Drop columns on existing tables
-- ALTER TABLE app.provider_capability DROP COLUMN world_event_seq;
-- ALTER TABLE app.observation DROP COLUMN world_event_seq;
-- ALTER TABLE app.channel_message DROP COLUMN world_event_seq;

-- Drop gateway_status_event
-- DROP POLICY gateway_status_event_insert_background_agent ON app.gateway_status_event;
-- DROP POLICY gateway_status_event_select_agent_client ON app.gateway_status_event;
-- DROP TABLE app.gateway_status_event;

-- Drop model_usage_record
-- DROP POLICY model_usage_record_insert_background_agent ON app.model_usage_record;
-- DROP POLICY model_usage_record_select_agent_client ON app.model_usage_record;
-- DROP TABLE app.model_usage_record;

-- Drop turn_input_record
-- DROP POLICY turn_input_record_update_background_agent ON app.turn_input_record;
-- DROP POLICY turn_input_record_insert_background_agent ON app.turn_input_record;
-- DROP POLICY turn_input_record_select_agent_client ON app.turn_input_record;
-- DROP TABLE app.turn_input_record;

-- Drop the counter function
-- REVOKE EXECUTE ON FUNCTION app.next_world_event_seq(uuid) FROM dead_reckoning_runtime;
-- DROP FUNCTION app.next_world_event_seq(uuid);

-- Drop world_event_sequence
-- DROP TABLE app.world_event_sequence;
