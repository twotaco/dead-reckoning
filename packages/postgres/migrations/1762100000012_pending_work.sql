-- Up Migration

-- Unattended work for every World: routing new Observations, Mate and Director turns, Heartbeats,
-- Investigation steps, and nightly diaries. A small worker in the web service
-- claims one job at a time and commits before taking the next, so nothing is
-- held only in process memory and a replaced container loses nothing.
CREATE TABLE app.pending_work (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  kind text NOT NULL
    CHECK (kind IN ('observation', 'mate_turn', 'director_turn', 'heartbeat', 'investigation_step', 'diary')),
  payload jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(payload) = 'object'),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'done', 'failed')),
  -- Repeated triggers for the same thing collapse into one pending job.
  dedupe_key text CHECK (dedupe_key IS NULL OR btrim(dedupe_key) <> ''),
  run_after timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts integer NOT NULL DEFAULT 3 CHECK (max_attempts > 0),
  claimed_by text,
  claimed_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, environment_id) REFERENCES app.environment (organization_id, id)
);

CREATE INDEX pending_work_ready_idx ON app.pending_work (run_after) WHERE status IN ('pending', 'running');
CREATE UNIQUE INDEX pending_work_dedupe_idx ON app.pending_work (organization_id, environment_id, dedupe_key)
  WHERE dedupe_key IS NOT NULL AND status IN ('pending', 'running');

ALTER TABLE app.pending_work ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.pending_work FORCE ROW LEVEL SECURITY;
GRANT SELECT ON app.pending_work TO dead_reckoning_runtime;
-- Members and agents may see their World's pending work; writes go through the
-- functions below.
CREATE POLICY pending_work_select ON app.pending_work
  FOR SELECT TO dead_reckoning_runtime
  USING (app.principal_has_environment_scope(organization_id, environment_id));

-- Adds work for a World the current principal is scoped to. Returns the job id,
-- or the existing pending job's id when the dedupe key is already queued.
CREATE OR REPLACE FUNCTION app.enqueue_pending_work(
  target_organization_id uuid,
  target_environment_id uuid,
  work_kind text,
  work_payload jsonb DEFAULT '{}'::jsonb,
  work_dedupe_key text DEFAULT NULL,
  work_run_after timestamptz DEFAULT now()
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  job_id uuid;
BEGIN
  IF NOT app.principal_has_environment_scope(target_organization_id, target_environment_id) THEN
    RAISE EXCEPTION 'Pending work is outside the current principal scope' USING ERRCODE = '42501';
  END IF;
  INSERT INTO app.pending_work (organization_id, environment_id, kind, payload, dedupe_key, run_after)
  VALUES (target_organization_id, target_environment_id, work_kind, coalesce(work_payload, '{}'::jsonb),
    work_dedupe_key, coalesce(work_run_after, now()))
  ON CONFLICT (organization_id, environment_id, dedupe_key)
    WHERE dedupe_key IS NOT NULL AND status IN ('pending', 'running')
    DO NOTHING
  RETURNING id INTO job_id;
  IF job_id IS NULL THEN
    SELECT id INTO job_id FROM app.pending_work
    WHERE organization_id = target_organization_id AND environment_id = target_environment_id
      AND dedupe_key = work_dedupe_key AND status IN ('pending', 'running');
  END IF;
  RETURN job_id;
END;
$$;

-- The worker claims the next ready job in any World, skipping rows another
-- worker holds. A job left running longer than the lease (a container that
-- died mid-job) is claimed again. Returns the World's character agent so the
-- worker can run the job under that World's RLS.
CREATE OR REPLACE FUNCTION app.claim_pending_work(worker_id text, lease_seconds integer DEFAULT 300)
RETURNS TABLE (
  id uuid,
  organization_id uuid,
  environment_id uuid,
  kind text,
  payload jsonb,
  attempts integer,
  agent_principal_id uuid
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  job app.pending_work%ROWTYPE;
BEGIN
  SELECT * INTO job FROM app.pending_work AS work
  WHERE work.run_after <= now()
    AND (work.status = 'pending'
      OR (work.status = 'running' AND work.claimed_at < now() - make_interval(secs => lease_seconds)))
  ORDER BY work.run_after, work.created_at
  FOR UPDATE SKIP LOCKED
  LIMIT 1;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  UPDATE app.pending_work AS work
  SET status = 'running', claimed_by = worker_id, claimed_at = now(),
      attempts = work.attempts + 1, updated_at = now()
  WHERE work.id = job.id;

  RETURN QUERY
  SELECT job.id, job.organization_id, job.environment_id, job.kind, job.payload, job.attempts + 1,
    (SELECT principal.id
     FROM app.service_principal AS principal
     JOIN app.service_principal_environment AS scope
       ON scope.service_principal_id = principal.id AND scope.organization_id = principal.organization_id
     WHERE principal.organization_id = job.organization_id
       AND scope.environment_id = job.environment_id
       AND principal.kind = 'background_agent'
       AND principal.status = 'active'
     ORDER BY principal.created_at, principal.id
     LIMIT 1);
END;
$$;

-- Records how a claimed job ended. A failure is retried after retry_seconds
-- until max_attempts, then stays failed with its last error.
CREATE OR REPLACE FUNCTION app.finish_pending_work(
  job_id uuid,
  worker_id text,
  succeeded boolean,
  error_text text DEFAULT NULL,
  retry_seconds integer DEFAULT 30
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  next_status text;
BEGIN
  UPDATE app.pending_work AS work
  SET status = CASE
        WHEN succeeded THEN 'done'
        WHEN work.attempts >= work.max_attempts THEN 'failed'
        ELSE 'pending'
      END,
      run_after = CASE WHEN succeeded THEN work.run_after ELSE now() + make_interval(secs => retry_seconds) END,
      last_error = CASE WHEN succeeded THEN NULL ELSE left(error_text, 1000) END,
      claimed_by = NULL,
      claimed_at = NULL,
      updated_at = now()
  WHERE work.id = job_id AND work.status = 'running' AND work.claimed_by = worker_id
  RETURNING work.status INTO next_status;
  RETURN next_status;
END;
$$;

REVOKE ALL ON FUNCTION app.enqueue_pending_work(uuid, uuid, text, jsonb, text, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.claim_pending_work(text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.finish_pending_work(uuid, text, boolean, text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.enqueue_pending_work(uuid, uuid, text, jsonb, text, timestamptz) TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.claim_pending_work(text, integer) TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.finish_pending_work(uuid, text, boolean, text, integer) TO dead_reckoning_runtime;

-- Down Migration

DROP FUNCTION app.finish_pending_work(uuid, text, boolean, text, integer);
DROP FUNCTION app.claim_pending_work(text, integer);
DROP FUNCTION app.enqueue_pending_work(uuid, uuid, text, jsonb, text, timestamptz);
DROP TABLE app.pending_work;
