-- Up Migration

-- A quick Channel, Requirement 3: the worker's queue has two lanes, so a conversation never waits behind background work.
--
-- Until now the web service's one worker took every World's jobs one at a time, oldest first. A member's line waited
-- behind whatever was queued before it: an exchange's wrap-up (the summary, the facts and each Mate's reflection, one
-- model call after another), a Mate's memory consolidation, a Heartbeat or a social post.
--
-- `app.claim_pending_work` gains a `lane`:
--   'conversation'  only the work a conversation waits on: perceive, speak, action_outcome, observation, body_change,
--                   and the two kinds left from before Mates chose to speak (mate_turn, director_turn).
--   'background'    everything else: wrap_up, consolidate, heartbeat, social_post, social_post_check, social_refresh,
--                   diary, investigation_step.
--   'all'           any job, conversation work first (the default, so an older caller keeps working).
-- Within a lane, jobs are taken oldest first, as before. It also returns `ready_at`, when the job became ready to run
-- (its run_after, or when it was queued if later), so the worker can log how long a job waited.
--
-- The function is otherwise an exact copy of its form in 1762100000012_pending_work.sql. Its return type changes, so it
-- is dropped and created again, with the same grants.

DROP FUNCTION app.claim_pending_work(text, integer);

CREATE FUNCTION app.claim_pending_work(worker_id text, lease_seconds integer DEFAULT 300, lane text DEFAULT 'all')
RETURNS TABLE (
  id uuid,
  organization_id uuid,
  environment_id uuid,
  kind text,
  payload jsonb,
  attempts integer,
  agent_principal_id uuid,
  ready_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  job app.pending_work%ROWTYPE;
  conversation constant text[] := ARRAY['perceive', 'speak', 'action_outcome', 'observation', 'body_change', 'mate_turn', 'director_turn'];
BEGIN
  IF lane IS NULL OR lane NOT IN ('all', 'conversation', 'background') THEN
    RAISE EXCEPTION 'unknown work lane %', lane USING ERRCODE = '22023';
  END IF;

  SELECT * INTO job FROM app.pending_work AS work
  WHERE work.run_after <= now()
    AND (work.status = 'pending'
      OR (work.status = 'running' AND work.claimed_at < now() - make_interval(secs => lease_seconds)))
    AND (lane = 'all'
      OR (lane = 'conversation' AND work.kind = ANY (conversation))
      OR (lane = 'background' AND NOT (work.kind = ANY (conversation))))
  ORDER BY (work.kind = ANY (conversation)) DESC, work.run_after, work.created_at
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
     LIMIT 1),
    greatest(job.run_after, job.created_at);
END;
$$;

REVOKE ALL ON FUNCTION app.claim_pending_work(text, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.claim_pending_work(text, integer, text) TO dead_reckoning_runtime;

-- Down Migration

DROP FUNCTION app.claim_pending_work(text, integer, text);

CREATE FUNCTION app.claim_pending_work(worker_id text, lease_seconds integer DEFAULT 300)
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

REVOKE ALL ON FUNCTION app.claim_pending_work(text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.claim_pending_work(text, integer) TO dead_reckoning_runtime;
