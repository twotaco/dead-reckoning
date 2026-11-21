-- Up Migration

-- Share Daily Episodes to Instagram, group 1: the database.
--
-- The number is 070 because 067 and 068 are merged and 069 (Merge the World's facts, PR 128) is taken by an open
-- pull request. The spec's 067 was written before any of them.
--
-- Reused forms, and where each came from:
--   * The select policies are copied from `episode_select` (1762100000009).
--   * The `pending_work` kind check is re-created as 1762100000059_general_actions.sql has it, with three
--     kinds added and nothing else changed.
--   * Every function is a SECURITY DEFINER with `REVOKE ALL ... FROM PUBLIC` and a grant to the runtime role,
--     and checks its role and operation with `app.interactive_role_allows` and `app.operation_is`, written like
--     `app.set_capability_switch` (1762100000057).
--   * The cross-World upkeep functions (`social_refresh_due`, `fail_interrupted_posts`) take no principal, as
--     `app.enqueue_due_heartbeats` (1762100000013) does.
--   * The same-World foreign keys include `organization_id` and `environment_id`, as 1762100000064 does.

-- A scope key on the episode, so a post can name its episode inside the same Organization and World.
ALTER TABLE app.episode
  ADD CONSTRAINT episode_world_id_key UNIQUE (organization_id, environment_id, id);

-- ── One connected account for each World and Platform ───────────────────────
CREATE TABLE app.social_account (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  platform text NOT NULL CHECK (platform IN ('instagram')),
  account_name text NOT NULL CHECK (btrim(account_name) <> ''),
  post_mode text NOT NULL DEFAULT 'ask' CHECK (post_mode IN ('ask', 'auto')),
  status text NOT NULL DEFAULT 'connected' CHECK (status IN ('connected', 'needs_reconnect')),
  -- Sealed by the web service with a key PostgreSQL never sees. No runtime role can select it.
  credential_ciphertext bytea NOT NULL,
  credential_issued_at timestamptz NOT NULL,
  credential_expires_at timestamptz,
  refresh_due_at timestamptz,
  connected_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, environment_id) REFERENCES app.environment (organization_id, id),
  UNIQUE (organization_id, environment_id, platform),
  UNIQUE (organization_id, environment_id, id)
);

COMMENT ON TABLE app.social_account IS
  'A World''s connected account on one social Platform, with its sealed login. The login column is not readable by the runtime role.';

-- ── One post for each episode and account ───────────────────────────────────
CREATE TABLE app.episode_post (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  episode_id uuid NOT NULL,
  account_id uuid,
  platform text NOT NULL CHECK (platform IN ('instagram')),
  -- A copy, so the history survives a disconnect.
  account_name text NOT NULL,
  state text NOT NULL CHECK (state IN ('waiting', 'queued', 'posting', 'posted', 'failed', 'cancelled')),
  caption text NOT NULL,
  hashtags text[] NOT NULL DEFAULT '{}',
  format text NOT NULL CHECK (btrim(format) <> ''),
  -- The Platform's processing id while it works on the video. Never a secret.
  platform_ref text,
  -- The pending work that is sending or checking this post.
  work_id uuid,
  check_until timestamptz,
  post_url text,
  failure_reason text,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  attempt_log jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(attempt_log) = 'array'),
  visibility_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, environment_id, episode_id)
    REFERENCES app.episode (organization_id, environment_id, id),
  -- Disconnecting keeps the post; only the account link is cleared.
  FOREIGN KEY (organization_id, environment_id, account_id)
    REFERENCES app.social_account (organization_id, environment_id, id) ON DELETE SET NULL (account_id)
);

-- Not a plain unique constraint: a re-render reuses the episode id and cancels the old posts.
CREATE UNIQUE INDEX episode_post_one_live_idx ON app.episode_post (episode_id, account_id)
  WHERE state <> 'cancelled';
CREATE INDEX episode_post_scope_idx ON app.episode_post (organization_id, environment_id, episode_id);

COMMENT ON TABLE app.episode_post IS
  'One attempt to post one Daily Episode to one account. Written only by definer functions.';

-- ── A sign-in the owner started, spent once ─────────────────────────────────
CREATE TABLE app.social_connect_state (
  state_hash bytea PRIMARY KEY,
  organization_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  platform text NOT NULL CHECK (platform IN ('instagram')),
  user_id uuid NOT NULL,
  expires_at timestamptz NOT NULL,
  spent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, environment_id) REFERENCES app.environment (organization_id, id)
);

COMMENT ON TABLE app.social_connect_state IS
  'Hashes of the sign-in values the owner started. The runtime role has no privilege here; definer functions only.';

-- ── Row-level security: the same shape as app.episode ───────────────────────
ALTER TABLE app.social_account ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.social_account FORCE ROW LEVEL SECURITY;
ALTER TABLE app.episode_post ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.episode_post FORCE ROW LEVEL SECURITY;
ALTER TABLE app.social_connect_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.social_connect_state FORCE ROW LEVEL SECURITY;

CREATE POLICY social_account_select ON app.social_account
  FOR SELECT TO dead_reckoning_runtime
  USING (app.principal_has_environment_scope(organization_id, environment_id));
CREATE POLICY episode_post_select ON app.episode_post
  FOR SELECT TO dead_reckoning_runtime
  USING (app.principal_has_environment_scope(organization_id, environment_id));

-- Select by column, leaving out the sealed login. No insert or update grant on any of the three.
GRANT SELECT (id, organization_id, environment_id, platform, account_name, post_mode, status,
              credential_issued_at, credential_expires_at, refresh_due_at, connected_at, updated_at)
  ON app.social_account TO dead_reckoning_runtime;
GRANT SELECT ON app.episode_post TO dead_reckoning_runtime;

-- ── Who may do what ─────────────────────────────────────────────────────────
-- Private helper: refuses unless the caller has the given role for the World, and returns the Organization.
-- Not granted to the runtime role; only the functions below call it.
CREATE FUNCTION app.social_actor(target_environment_id uuid, actor text)
RETURNS uuid
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  org uuid;
  allowed boolean;
BEGIN
  SELECT environment.organization_id INTO org FROM app.environment AS environment WHERE environment.id = target_environment_id;
  IF org IS NULL OR NOT app.principal_has_environment_scope(org, target_environment_id) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'that World is outside this session';
  END IF;
  allowed := CASE actor
    WHEN 'owner' THEN app.interactive_role_allows(org, ARRAY['administrator']) AND app.operation_is('social_account_manage')
    WHEN 'reviewer' THEN app.interactive_role_allows(org, ARRAY['administrator', 'operator']) AND app.operation_is('episode_review')
    WHEN 'worker' THEN app.current_principal_type() = 'background_agent' AND app.operation_is('social_post')
    WHEN 'episode_task' THEN app.current_principal_type() = 'background_agent' AND app.operation_is('episode_write')
    WHEN 'episode_any' THEN (app.current_principal_type() = 'background_agent' AND app.operation_is('episode_write'))
      OR (app.interactive_role_allows(org, ARRAY['administrator', 'operator']) AND app.operation_is('episode_review'))
    ELSE false
  END;
  IF allowed IS DISTINCT FROM true THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'this session may not do that to a social account or post';
  END IF;
  RETURN org;
END;
$$;
REVOKE ALL ON FUNCTION app.social_actor(uuid, text) FROM PUBLIC;

-- Private helper: whether a Platform draft has a caption, a format and a list of hashtags.
CREATE FUNCTION app.social_draft_ok(draft jsonb)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog
AS $$
  SELECT jsonb_typeof(draft) = 'object'
    AND jsonb_typeof(draft->'caption') = 'string' AND btrim(draft->>'caption') <> ''
    AND jsonb_typeof(draft->'format') = 'string' AND btrim(draft->>'format') <> ''
    AND coalesce(jsonb_typeof(draft->'hashtags'), 'array') = 'array'
$$;
REVOKE ALL ON FUNCTION app.social_draft_ok(jsonb) FROM PUBLIC;

-- ── The owner's account functions ───────────────────────────────────────────
CREATE FUNCTION app.begin_social_connect(target_environment_id uuid, target_platform text, hash bytea, valid_until timestamptz)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  org uuid := app.social_actor(target_environment_id, 'owner');
BEGIN
  INSERT INTO app.social_connect_state (state_hash, organization_id, environment_id, platform, user_id, expires_at)
  VALUES (hash, org, target_environment_id, target_platform, app.context_uuid('app.principal_id'), valid_until);
END;
$$;

CREATE FUNCTION app.spend_social_connect_state(target_environment_id uuid, target_platform text, hash bytea)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  org uuid := app.social_actor(target_environment_id, 'owner');
  spent integer;
BEGIN
  UPDATE app.social_connect_state AS state SET spent_at = now()
  WHERE state.state_hash = hash AND state.organization_id = org AND state.environment_id = target_environment_id
    AND state.platform = target_platform AND state.user_id = app.context_uuid('app.principal_id')
    AND state.spent_at IS NULL AND state.expires_at > now();
  GET DIAGNOSTICS spent = ROW_COUNT;
  RETURN spent = 1;
END;
$$;

CREATE FUNCTION app.save_social_account(
  target_environment_id uuid, target_platform text, name text, ciphertext bytea,
  issued_at timestamptz, expires_at timestamptz, due_at timestamptz
)
RETURNS uuid
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  org uuid := app.social_actor(target_environment_id, 'owner');
  saved uuid;
BEGIN
  IF ciphertext IS NULL OR octet_length(ciphertext) = 0 OR issued_at IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'a connected account needs its login';
  END IF;
  INSERT INTO app.social_account (organization_id, environment_id, platform, account_name, credential_ciphertext,
                                  credential_issued_at, credential_expires_at, refresh_due_at)
  VALUES (org, target_environment_id, target_platform, name, ciphertext, issued_at, expires_at, due_at)
  ON CONFLICT (organization_id, environment_id, platform) DO UPDATE SET
    account_name = EXCLUDED.account_name, credential_ciphertext = EXCLUDED.credential_ciphertext,
    credential_issued_at = EXCLUDED.credential_issued_at, credential_expires_at = EXCLUDED.credential_expires_at,
    refresh_due_at = EXCLUDED.refresh_due_at, status = 'connected', connected_at = now(), updated_at = now()
  RETURNING id INTO saved;
  RETURN saved;
END;
$$;

CREATE FUNCTION app.set_social_post_mode(target_environment_id uuid, target_account_id uuid, mode text)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  org uuid := app.social_actor(target_environment_id, 'owner');
  changed integer;
BEGIN
  IF mode IS NULL OR mode NOT IN ('ask', 'auto') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'a post mode is ask or auto';
  END IF;
  UPDATE app.social_account SET post_mode = mode, updated_at = now()
  WHERE organization_id = org AND environment_id = target_environment_id AND id = target_account_id;
  GET DIAGNOSTICS changed = ROW_COUNT;
  IF changed = 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'this World has no such account';
  END IF;
END;
$$;

CREATE FUNCTION app.delete_social_account(target_environment_id uuid, target_account_id uuid)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  org uuid := app.social_actor(target_environment_id, 'owner');
  removed integer;
BEGIN
  UPDATE app.episode_post SET state = 'cancelled', updated_at = now()
  WHERE organization_id = org AND environment_id = target_environment_id AND account_id = target_account_id
    AND state IN ('waiting', 'queued');
  DELETE FROM app.social_account
  WHERE organization_id = org AND environment_id = target_environment_id AND id = target_account_id;
  GET DIAGNOSTICS removed = ROW_COUNT;
  IF removed = 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'this World has no such account';
  END IF;
END;
$$;

-- ── The worker's login functions ────────────────────────────────────────────
CREATE FUNCTION app.read_social_credential(target_environment_id uuid, target_account_id uuid)
RETURNS bytea
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  org uuid := app.social_actor(target_environment_id, 'worker');
  sealed bytea;
BEGIN
  SELECT account.credential_ciphertext INTO sealed FROM app.social_account AS account
  WHERE account.organization_id = org AND account.environment_id = target_environment_id AND account.id = target_account_id;
  RETURN sealed;
END;
$$;

-- A new sealed login (or none, to keep the old one), and the account's status.
CREATE FUNCTION app.update_social_credential(
  target_environment_id uuid, target_account_id uuid, ciphertext bytea,
  issued_at timestamptz, expires_at timestamptz, due_at timestamptz, new_status text
)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  org uuid := app.social_actor(target_environment_id, 'worker');
  changed integer;
BEGIN
  IF new_status IS NULL OR new_status NOT IN ('connected', 'needs_reconnect') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'an account is connected or needs reconnecting';
  END IF;
  UPDATE app.social_account AS account SET
    credential_ciphertext = coalesce(ciphertext, account.credential_ciphertext),
    credential_issued_at = CASE WHEN ciphertext IS NULL THEN account.credential_issued_at ELSE coalesce(issued_at, account.credential_issued_at) END,
    credential_expires_at = CASE WHEN ciphertext IS NULL THEN account.credential_expires_at ELSE expires_at END,
    refresh_due_at = CASE WHEN ciphertext IS NULL THEN account.refresh_due_at ELSE due_at END,
    status = new_status, updated_at = now()
  WHERE account.organization_id = org AND account.environment_id = target_environment_id AND account.id = target_account_id;
  GET DIAGNOSTICS changed = ROW_COUNT;
  IF changed = 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'this World has no such account';
  END IF;
END;
$$;

-- ── Worker upkeep, for every World ──────────────────────────────────────────
-- One refresh job for each connected account whose login is due for renewal. Returns no login.
CREATE FUNCTION app.social_refresh_due()
RETURNS integer
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  queued integer := 0;
  due record;
  job uuid;
BEGIN
  FOR due IN
    SELECT account.id, account.organization_id, account.environment_id
    FROM app.social_account AS account
    WHERE account.status = 'connected' AND account.refresh_due_at IS NOT NULL AND account.refresh_due_at <= now()
  LOOP
    INSERT INTO app.pending_work (organization_id, environment_id, kind, payload, dedupe_key)
    VALUES (due.organization_id, due.environment_id, 'social_refresh', jsonb_build_object('accountId', due.id),
            'social_refresh:' || due.id)
    ON CONFLICT (organization_id, environment_id, dedupe_key)
      WHERE dedupe_key IS NOT NULL AND status IN ('pending', 'running')
      DO NOTHING
    RETURNING id INTO job;
    IF job IS NOT NULL THEN queued := queued + 1; END IF;
    job := NULL;
  END LOOP;
  RETURN queued;
END;
$$;

-- A post that is still `posting` with no live job behind it was interrupted. It is never sent again by itself,
-- because the Platform may already have it. A job that is waiting to run, or running under a live claim, is alive.
-- The lease is fixed at the worker's 300 seconds and is not an argument: a caller must not be able to shorten it.
CREATE FUNCTION app.fail_interrupted_posts()
RETURNS integer
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  failed integer;
BEGIN
  UPDATE app.episode_post AS post SET
    state = 'failed',
    failure_reason = 'Interrupted before the result was known. Check the account before trying again.',
    attempt_log = CASE WHEN jsonb_array_length(post.attempt_log) = 0 THEN post.attempt_log
      ELSE jsonb_set(post.attempt_log, ARRAY[(jsonb_array_length(post.attempt_log) - 1)::text, 'endedAt'], to_jsonb(now())) END,
    updated_at = now()
  WHERE post.state = 'posting'
    AND NOT EXISTS (
      SELECT 1 FROM app.pending_work AS work
      WHERE work.id = post.work_id
        AND (work.status = 'pending'
          OR (work.status = 'running' AND work.claimed_at >= now() - interval '300 seconds'))
    );
  GET DIAGNOSTICS failed = ROW_COUNT;
  RETURN failed;
END;
$$;

-- Sign-ins that expired more than a day ago, spent or not (a spent one expired within 10 minutes of its start).
CREATE FUNCTION app.clean_social_connect_states()
RETURNS integer
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  removed integer;
BEGIN
  DELETE FROM app.social_connect_state WHERE expires_at < now() - interval '1 day';
  GET DIAGNOSTICS removed = ROW_COUNT;
  RETURN removed;
END;
$$;

-- ── Posts: making, cancelling, editing, approving ───────────────────────────
-- `drafts` is an object keyed by Platform, each value {caption, hashtags, format}. One post for each account in the
-- World that has no live post for this episode; `waiting` for Ask and `queued` (with one job) for Auto.
CREATE FUNCTION app.create_episode_posts(target_environment_id uuid, target_episode_id uuid, drafts jsonb)
RETURNS integer
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  org uuid := app.social_actor(target_environment_id, 'episode_task');
  account record;
  draft jsonb;
  post_id uuid;
  made integer := 0;
BEGIN
  IF drafts IS NULL OR jsonb_typeof(drafts) <> 'object' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'drafts are an object keyed by Platform';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app.episode AS episode WHERE episode.organization_id = org
                 AND episode.environment_id = target_environment_id AND episode.id = target_episode_id
                 AND episode.status = 'draft') THEN
    RETURN 0;
  END IF;
  FOR account IN
    SELECT a.id, a.platform, a.account_name, a.post_mode FROM app.social_account AS a
    WHERE a.organization_id = org AND a.environment_id = target_environment_id AND a.status IN ('connected', 'needs_reconnect')
    ORDER BY a.platform
  LOOP
    draft := drafts -> account.platform;
    CONTINUE WHEN draft IS NULL OR NOT app.social_draft_ok(draft);
    INSERT INTO app.episode_post (organization_id, environment_id, episode_id, account_id, platform, account_name, state,
                                  caption, hashtags, format)
    VALUES (org, target_environment_id, target_episode_id, account.id, account.platform, account.account_name,
            CASE account.post_mode WHEN 'auto' THEN 'queued' ELSE 'waiting' END,
            draft->>'caption',
            coalesce(ARRAY(SELECT jsonb_array_elements_text(coalesce(draft->'hashtags', '[]'::jsonb))), '{}'),
            draft->>'format')
    ON CONFLICT (episode_id, account_id) WHERE state <> 'cancelled' DO NOTHING
    RETURNING id INTO post_id;
    IF post_id IS NOT NULL THEN
      made := made + 1;
      IF account.post_mode = 'auto' THEN
        INSERT INTO app.pending_work (organization_id, environment_id, kind, payload, dedupe_key)
        VALUES (org, target_environment_id, 'social_post', jsonb_build_object('postId', post_id), 'social_post:' || post_id)
        ON CONFLICT (organization_id, environment_id, dedupe_key)
          WHERE dedupe_key IS NOT NULL AND status IN ('pending', 'running') DO NOTHING;
      END IF;
    END IF;
    post_id := NULL;
  END LOOP;
  RETURN made;
END;
$$;

-- "Post this episode": one `waiting` post for one account, made by a Reviewer for an episode that already exists.
CREATE FUNCTION app.create_manual_episode_post(target_environment_id uuid, target_episode_id uuid, target_account_id uuid, draft jsonb)
RETURNS uuid
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  org uuid := app.social_actor(target_environment_id, 'reviewer');
  account app.social_account%ROWTYPE;
  post_id uuid;
BEGIN
  IF NOT app.social_draft_ok(draft) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'a post needs a caption and a format';
  END IF;
  SELECT * INTO account FROM app.social_account AS a
  WHERE a.organization_id = org AND a.environment_id = target_environment_id AND a.id = target_account_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'this World has no such account';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app.episode AS episode WHERE episode.organization_id = org
                 AND episode.environment_id = target_environment_id AND episode.id = target_episode_id
                 AND episode.status IN ('draft', 'approved')) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'only a draft or approved episode can be posted';
  END IF;
  INSERT INTO app.episode_post (organization_id, environment_id, episode_id, account_id, platform, account_name, state,
                                caption, hashtags, format)
  VALUES (org, target_environment_id, target_episode_id, account.id, account.platform, account.account_name, 'waiting',
          draft->>'caption',
          coalesce(ARRAY(SELECT jsonb_array_elements_text(coalesce(draft->'hashtags', '[]'::jsonb))), '{}'),
          draft->>'format')
  RETURNING id INTO post_id;
  RETURN post_id;
END;
$$;

-- Cancels `waiting` and `queued` posts, and `failed` ones when asked. A re-render asks (the old draft was for the old
-- video); a discard does not. `posting` and `posted` posts are never touched.
CREATE FUNCTION app.cancel_episode_posts(target_environment_id uuid, target_episode_id uuid, include_failed boolean)
RETURNS integer
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  org uuid := app.social_actor(target_environment_id, 'episode_any');
  cancelled integer;
BEGIN
  UPDATE app.episode_post SET state = 'cancelled', updated_at = now()
  WHERE organization_id = org AND environment_id = target_environment_id AND episode_id = target_episode_id
    AND (state IN ('waiting', 'queued') OR (coalesce(include_failed, false) AND state = 'failed'));
  GET DIAGNOSTICS cancelled = ROW_COUNT;
  RETURN cancelled;
END;
$$;

CREATE FUNCTION app.cancel_episode_post(target_environment_id uuid, target_post_id uuid)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  org uuid := app.social_actor(target_environment_id, 'reviewer');
  changed integer;
BEGIN
  UPDATE app.episode_post SET state = 'cancelled', updated_at = now()
  WHERE organization_id = org AND environment_id = target_environment_id AND id = target_post_id
    AND state IN ('waiting', 'queued');
  GET DIAGNOSTICS changed = ROW_COUNT;
  IF changed = 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'only a waiting or queued post can be cancelled';
  END IF;
END;
$$;

CREATE FUNCTION app.edit_episode_post(target_environment_id uuid, target_post_id uuid, new_caption text, new_hashtags text[])
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  org uuid := app.social_actor(target_environment_id, 'reviewer');
  changed integer;
BEGIN
  IF new_caption IS NULL OR btrim(new_caption) = '' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'a post needs a caption';
  END IF;
  UPDATE app.episode_post SET caption = new_caption, hashtags = coalesce(new_hashtags, '{}'), updated_at = now()
  WHERE organization_id = org AND environment_id = target_environment_id AND id = target_post_id
    AND state IN ('waiting', 'failed');
  GET DIAGNOSTICS changed = ROW_COUNT;
  IF changed = 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'only a waiting or failed post can be edited';
  END IF;
END;
$$;

-- Post now, "Approve and post", and Try again: `waiting` or `failed` becomes `queued` with one job.
CREATE FUNCTION app.approve_episode_post(target_environment_id uuid, target_post_id uuid)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  org uuid := app.social_actor(target_environment_id, 'reviewer');
  queued_id uuid;
BEGIN
  UPDATE app.episode_post SET state = 'queued', failure_reason = NULL, platform_ref = NULL, work_id = NULL,
         check_until = NULL, updated_at = now()
  WHERE organization_id = org AND environment_id = target_environment_id AND id = target_post_id
    AND state IN ('waiting', 'failed')
  RETURNING id INTO queued_id;
  IF queued_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'only a waiting or failed post can be sent';
  END IF;
  INSERT INTO app.pending_work (organization_id, environment_id, kind, payload, dedupe_key)
  VALUES (org, target_environment_id, 'social_post', jsonb_build_object('postId', queued_id), 'social_post:' || queued_id)
  ON CONFLICT (organization_id, environment_id, dedupe_key)
    WHERE dedupe_key IS NOT NULL AND status IN ('pending', 'running') DO NOTHING;
END;
$$;

-- ── The worker's post functions ─────────────────────────────────────────────
-- `queued` becomes `posting` for one caller only; any other state returns nothing.
CREATE FUNCTION app.start_episode_post(target_environment_id uuid, target_post_id uuid, job_id uuid)
RETURNS uuid
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  org uuid := app.social_actor(target_environment_id, 'worker');
  started uuid;
BEGIN
  UPDATE app.episode_post SET state = 'posting', work_id = job_id, attempts = attempts + 1,
         attempt_log = attempt_log || jsonb_build_array(jsonb_build_object('startedAt', now())), updated_at = now()
  WHERE organization_id = org AND environment_id = target_environment_id AND id = target_post_id AND state = 'queued'
  RETURNING id INTO started;
  RETURN started;
END;
$$;

-- Keeps `posting`, records the Platform's processing id and deadline, and queues the next check a few seconds on.
-- Only the job that holds the post may do this. Returns the new job's id, or nothing.
CREATE FUNCTION app.await_episode_post(target_environment_id uuid, target_post_id uuid, job_id uuid, new_ref text, deadline timestamptz)
RETURNS uuid
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  org uuid := app.social_actor(target_environment_id, 'worker');
  held uuid;
  next_job uuid;
BEGIN
  SELECT post.id INTO held FROM app.episode_post AS post
  WHERE post.organization_id = org AND post.environment_id = target_environment_id AND post.id = target_post_id
    AND post.state = 'posting' AND post.work_id = job_id
  FOR UPDATE;
  IF held IS NULL THEN
    RETURN NULL;
  END IF;
  INSERT INTO app.pending_work (organization_id, environment_id, kind, payload, run_after)
  VALUES (org, target_environment_id, 'social_post_check', jsonb_build_object('postId', target_post_id), now() + interval '5 seconds')
  RETURNING id INTO next_job;
  UPDATE app.episode_post SET platform_ref = new_ref, check_until = deadline, work_id = next_job, updated_at = now()
  WHERE id = target_post_id;
  RETURN next_job;
END;
$$;

-- `posting` becomes `posted` or `failed`, only while `job_id` still holds the post.
CREATE FUNCTION app.finish_episode_post(
  target_environment_id uuid, target_post_id uuid, job_id uuid, new_state text, url text, reason text, note text
)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  org uuid := app.social_actor(target_environment_id, 'worker');
  finished integer;
BEGIN
  IF new_state IS NULL OR new_state NOT IN ('posted', 'failed') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'a post ends posted or failed';
  END IF;
  UPDATE app.episode_post AS post SET
    state = new_state,
    post_url = CASE WHEN new_state = 'posted' THEN url ELSE NULL END,
    failure_reason = CASE WHEN new_state = 'failed' THEN left(coalesce(nullif(btrim(reason), ''), 'The post failed.'), 1000) ELSE NULL END,
    visibility_note = left(note, 500),
    platform_ref = NULL, check_until = NULL,
    attempt_log = CASE WHEN jsonb_array_length(post.attempt_log) = 0 THEN post.attempt_log
      ELSE jsonb_set(post.attempt_log, ARRAY[(jsonb_array_length(post.attempt_log) - 1)::text, 'endedAt'], to_jsonb(now())) END,
    updated_at = now()
  WHERE post.organization_id = org AND post.environment_id = target_environment_id AND post.id = target_post_id
    AND post.state = 'posting' AND post.work_id = job_id;
  GET DIAGNOSTICS finished = ROW_COUNT;
  RETURN finished = 1;
END;
$$;

-- ── Grants ──────────────────────────────────────────────────────────────────
REVOKE ALL ON FUNCTION app.begin_social_connect(uuid, text, bytea, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.spend_social_connect_state(uuid, text, bytea) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.save_social_account(uuid, text, text, bytea, timestamptz, timestamptz, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.set_social_post_mode(uuid, uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.delete_social_account(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.read_social_credential(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.update_social_credential(uuid, uuid, bytea, timestamptz, timestamptz, timestamptz, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.social_refresh_due() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.fail_interrupted_posts() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.clean_social_connect_states() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.create_episode_posts(uuid, uuid, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.create_manual_episode_post(uuid, uuid, uuid, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.cancel_episode_posts(uuid, uuid, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.cancel_episode_post(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.edit_episode_post(uuid, uuid, text, text[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.approve_episode_post(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.start_episode_post(uuid, uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.await_episode_post(uuid, uuid, uuid, text, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.finish_episode_post(uuid, uuid, uuid, text, text, text, text) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION app.begin_social_connect(uuid, text, bytea, timestamptz) TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.spend_social_connect_state(uuid, text, bytea) TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.save_social_account(uuid, text, text, bytea, timestamptz, timestamptz, timestamptz) TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.set_social_post_mode(uuid, uuid, text) TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.delete_social_account(uuid, uuid) TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.read_social_credential(uuid, uuid) TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.update_social_credential(uuid, uuid, bytea, timestamptz, timestamptz, timestamptz, text) TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.social_refresh_due() TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.fail_interrupted_posts() TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.clean_social_connect_states() TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.create_episode_posts(uuid, uuid, jsonb) TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.create_manual_episode_post(uuid, uuid, uuid, jsonb) TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.cancel_episode_posts(uuid, uuid, boolean) TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.cancel_episode_post(uuid, uuid) TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.edit_episode_post(uuid, uuid, text, text[]) TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.approve_episode_post(uuid, uuid) TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.start_episode_post(uuid, uuid, uuid) TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.await_episode_post(uuid, uuid, uuid, text, timestamptz) TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.finish_episode_post(uuid, uuid, uuid, text, text, text, text) TO dead_reckoning_runtime;

-- ── The worker's new kinds of job ───────────────────────────────────────────
ALTER TABLE app.pending_work DROP CONSTRAINT pending_work_kind_check;
ALTER TABLE app.pending_work ADD CONSTRAINT pending_work_kind_check
  CHECK (kind IN ('observation', 'mate_turn', 'director_turn', 'heartbeat', 'investigation_step', 'diary', 'wrap_up', 'consolidate', 'perceive', 'action_outcome',
                  'social_post', 'social_post_check', 'social_refresh'));

-- Down Migration

DELETE FROM app.pending_work WHERE kind IN ('social_post', 'social_post_check', 'social_refresh');
ALTER TABLE app.pending_work DROP CONSTRAINT pending_work_kind_check;
ALTER TABLE app.pending_work ADD CONSTRAINT pending_work_kind_check
  CHECK (kind IN ('observation', 'mate_turn', 'director_turn', 'heartbeat', 'investigation_step', 'diary', 'wrap_up', 'consolidate', 'perceive', 'action_outcome'));

DROP FUNCTION app.finish_episode_post(uuid, uuid, uuid, text, text, text, text);
DROP FUNCTION app.await_episode_post(uuid, uuid, uuid, text, timestamptz);
DROP FUNCTION app.start_episode_post(uuid, uuid, uuid);
DROP FUNCTION app.approve_episode_post(uuid, uuid);
DROP FUNCTION app.edit_episode_post(uuid, uuid, text, text[]);
DROP FUNCTION app.cancel_episode_post(uuid, uuid);
DROP FUNCTION app.cancel_episode_posts(uuid, uuid, boolean);
DROP FUNCTION app.create_manual_episode_post(uuid, uuid, uuid, jsonb);
DROP FUNCTION app.create_episode_posts(uuid, uuid, jsonb);
DROP FUNCTION app.clean_social_connect_states();
DROP FUNCTION app.fail_interrupted_posts();
DROP FUNCTION app.social_refresh_due();
DROP FUNCTION app.update_social_credential(uuid, uuid, bytea, timestamptz, timestamptz, timestamptz, text);
DROP FUNCTION app.read_social_credential(uuid, uuid);
DROP FUNCTION app.delete_social_account(uuid, uuid);
DROP FUNCTION app.set_social_post_mode(uuid, uuid, text);
DROP FUNCTION app.save_social_account(uuid, text, text, bytea, timestamptz, timestamptz, timestamptz);
DROP FUNCTION app.spend_social_connect_state(uuid, text, bytea);
DROP FUNCTION app.begin_social_connect(uuid, text, bytea, timestamptz);
DROP FUNCTION app.social_draft_ok(jsonb);
DROP FUNCTION app.social_actor(uuid, text);
DROP TABLE app.social_connect_state;
DROP TABLE app.episode_post;
DROP TABLE app.social_account;
ALTER TABLE app.episode DROP CONSTRAINT episode_world_id_key;
