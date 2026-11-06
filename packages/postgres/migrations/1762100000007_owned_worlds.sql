-- Up Migration

-- Signed-in makers own worlds. Each maker gets one personal Organization the
-- first time they create a world; every world is an Environment in it, and
-- the maker is its administrator. Mates belong to the Organization, so one
-- crew can live across a maker's worlds. Ordinary setup writes (Mates,
-- devices, grants) go through the existing administrator RLS policies; only
-- creating identities and Environments needs these narrow definer functions,
-- because RLS cannot authorize a scope that does not exist yet.

ALTER TABLE app.organization
  ADD COLUMN personal_owner_user_id uuid UNIQUE REFERENCES app.app_user (id);

-- Removed devices keep their row for history but leave the world.
ALTER TABLE app.provider
  ADD COLUMN removed_at timestamptz;

CREATE OR REPLACE FUNCTION app.ensure_app_user(verified_subject text)
RETURNS uuid
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  user_id uuid;
BEGIN
  IF verified_subject IS NULL
    OR pg_catalog.btrim(verified_subject) = ''
    OR pg_catalog.length(verified_subject) > 255
  THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'invalid subject';
  END IF;

  INSERT INTO app.app_user (auth_subject)
  VALUES (verified_subject)
  ON CONFLICT (auth_subject) DO NOTHING;

  SELECT app_user.id INTO user_id
  FROM app.app_user AS app_user
  WHERE app_user.auth_subject = verified_subject
    AND app_user.status = 'active';
  RETURN user_id;
END;
$$;

CREATE OR REPLACE FUNCTION app.list_user_worlds(verified_subject text)
RETURNS TABLE (
  user_id uuid,
  organization_id uuid,
  environment_id uuid,
  name text,
  description text,
  experience text,
  organization_role text,
  personal boolean
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
  SELECT
    app_user.id,
    environment.organization_id,
    environment.id,
    environment.name,
    environment.description,
    environment.experience,
    membership.role,
    organization.personal_owner_user_id = app_user.id
  FROM app.app_user AS app_user
  JOIN app.membership AS membership
    ON membership.user_id = app_user.id AND membership.status = 'active'
  JOIN app.organization AS organization
    ON organization.id = membership.organization_id AND organization.status = 'active'
  JOIN app.environment AS environment
    ON environment.organization_id = organization.id AND environment.status = 'active'
  WHERE verified_subject IS NOT NULL
    AND app_user.auth_subject = verified_subject
    AND app_user.status = 'active'
  ORDER BY environment.created_at, environment.id
$$;

CREATE OR REPLACE FUNCTION app.create_owned_world(
  verified_subject text,
  world_name text,
  world_description text
)
RETURNS TABLE (organization_id uuid, environment_id uuid)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  owner_id uuid;
  owned_organization_id uuid;
  new_environment_id uuid;
  agent_id uuid;
  trimmed_name text := pg_catalog.btrim(coalesce(world_name, ''));
  trimmed_description text := NULLIF(pg_catalog.btrim(coalesce(world_description, '')), '');
BEGIN
  owner_id := app.ensure_app_user(verified_subject);
  IF owner_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'user is not active';
  END IF;
  IF pg_catalog.length(trimmed_name) NOT BETWEEN 1 AND 80
    OR pg_catalog.length(coalesce(trimmed_description, '')) > 500
  THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'world name must be 1 to 80 characters and the description at most 500';
  END IF;

  SELECT organization.id INTO owned_organization_id
  FROM app.organization AS organization
  WHERE organization.personal_owner_user_id = owner_id;

  IF owned_organization_id IS NULL THEN
    INSERT INTO app.organization (name, personal_owner_user_id)
    VALUES ('Personal worlds', owner_id)
    RETURNING id INTO owned_organization_id;
    INSERT INTO app.membership (organization_id, user_id, role, status)
    VALUES (owned_organization_id, owner_id, 'administrator', 'active');
  END IF;

  IF (SELECT pg_catalog.count(*) FROM app.environment AS environment
      WHERE environment.organization_id = owned_organization_id) >= 10
  THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'a maker can own at most 10 worlds';
  END IF;
  IF EXISTS (SELECT 1 FROM app.environment AS environment
             WHERE environment.organization_id = owned_organization_id
               AND environment.name = trimmed_name)
  THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'you already have a world with that name';
  END IF;

  INSERT INTO app.environment (organization_id, name, description)
  VALUES (owned_organization_id, trimmed_name, trimmed_description)
  RETURNING id INTO new_environment_id;

  -- Each world gets its own character agent, so its Mates act only there.
  INSERT INTO app.service_principal (organization_id, kind, token_subject, status)
  VALUES (owned_organization_id, 'background_agent', 'character-agent:' || new_environment_id::text, 'active')
  RETURNING id INTO agent_id;
  INSERT INTO app.service_principal_environment (organization_id, service_principal_id, environment_id)
  VALUES (owned_organization_id, agent_id, new_environment_id);

  RETURN QUERY SELECT owned_organization_id, new_environment_id;
END;
$$;

REVOKE ALL ON FUNCTION app.ensure_app_user(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.list_user_worlds(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.create_owned_world(text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.ensure_app_user(text) TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.list_user_worlds(text) TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.create_owned_world(text, text, text) TO dead_reckoning_runtime;

-- Down Migration

DROP FUNCTION app.create_owned_world(text, text, text);
DROP FUNCTION app.list_user_worlds(text);
DROP FUNCTION app.ensure_app_user(text);
ALTER TABLE app.provider DROP COLUMN removed_at;
ALTER TABLE app.organization DROP COLUMN personal_owner_user_id;
