-- Up Migration

-- One page for every World: each World gets a short, fixed address name (slug)
-- made from its name, like a blog slug. The id stays the key everywhere; no
-- other table refers to the slug. No row-level security policy changes.

CREATE FUNCTION app.reserved_world_slug(candidate text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog
AS $$
  SELECT candidate IN ('new', 'edit', 'create', 'settings', 'admin', 'api', 'registry', 'sign-in', 'my-worlds', 'world', 'worlds')
$$;

-- The first free slug for a name: lowercase, runs of other characters become
-- one hyphen, at most 36 characters, "world" when nothing usable is left, then
-- -2, -3 and so on while the candidate is taken, reserved or UUID-shaped.
-- shortcut: two inserts at the same instant can pick the same slug; the UNIQUE
-- constraint refuses the second, so retry. Upgrade only if that is seen in use.
CREATE FUNCTION app.make_world_slug(world_name text)
RETURNS text
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  base text;
  candidate text;
  attempt integer := 1;
BEGIN
  base := pg_catalog.btrim(
    pg_catalog.regexp_replace(pg_catalog.lower(coalesce(world_name, '')), '[^a-z0-9]+', '-', 'g'), '-');
  base := pg_catalog.btrim(pg_catalog.left(base, 36), '-');
  IF pg_catalog.length(base) < 2 THEN
    base := 'world';
  END IF;
  candidate := base;
  LOOP
    EXIT WHEN NOT app.reserved_world_slug(candidate)
      AND candidate !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      AND NOT EXISTS (SELECT 1 FROM app.environment AS existing WHERE existing.slug = candidate);
    attempt := attempt + 1;
    candidate := base || '-' || attempt::text;
  END LOOP;
  RETURN candidate;
END;
$$;

REVOKE ALL ON FUNCTION app.make_world_slug(text) FROM PUBLIC;

ALTER TABLE app.environment ADD COLUMN slug text;

-- Every existing World, oldest first, so the oldest with a name gets the plain name.
DO $$
DECLARE
  world record;
BEGIN
  FOR world IN SELECT id, name FROM app.environment ORDER BY created_at, id LOOP
    UPDATE app.environment SET slug = app.make_world_slug(world.name) WHERE id = world.id;
  END LOOP;
END;
$$;

ALTER TABLE app.environment
  ALTER COLUMN slug SET NOT NULL,
  ADD CONSTRAINT environment_slug_unique UNIQUE (slug),
  ADD CONSTRAINT environment_slug_valid CHECK (
    pg_catalog.length(slug) BETWEEN 2 AND 40
    AND slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'
    AND slug !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    AND NOT app.reserved_world_slug(slug)
  );

COMMENT ON COLUMN app.environment.slug IS
  'The World''s address name in /worlds/<slug>. Unique across all Worlds, made from the name, fixed once made. The id stays the key.';

CREATE FUNCTION app.environment_slug_default()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
BEGIN
  IF NEW.slug IS NULL THEN
    NEW.slug := app.make_world_slug(NEW.name);
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION app.environment_slug_fixed()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app
AS $$
BEGIN
  IF NEW.slug IS DISTINCT FROM OLD.slug THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'a World''s address cannot be changed';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER environment_slug_default BEFORE INSERT ON app.environment
  FOR EACH ROW EXECUTE FUNCTION app.environment_slug_default();
CREATE TRIGGER environment_slug_fixed BEFORE UPDATE ON app.environment
  FOR EACH ROW EXECUTE FUNCTION app.environment_slug_fixed();

-- A function's returned columns cannot change in place, so these are replaced.
DROP FUNCTION app.list_user_worlds(text);
DROP FUNCTION app.create_owned_world(text, text, text);

CREATE OR REPLACE FUNCTION app.list_user_worlds(verified_subject text)
RETURNS TABLE (
  user_id uuid,
  organization_id uuid,
  environment_id uuid,
  name text,
  description text,
  experience text,
  organization_role text,
  personal boolean,
  slug text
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
    organization.personal_owner_user_id = app_user.id,
    environment.slug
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
  world_description text,
  world_slug text DEFAULT NULL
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
  typed_slug text := NULLIF(pg_catalog.lower(pg_catalog.btrim(coalesce(world_slug, ''))), '');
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

  IF typed_slug IS NOT NULL THEN
    IF pg_catalog.length(typed_slug) NOT BETWEEN 2 AND 40
      OR typed_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$'
      OR typed_slug ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'an address is 2 to 40 letters, numbers and single hyphens';
    END IF;
    IF app.reserved_world_slug(typed_slug) THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'that address is reserved';
    END IF;
    IF EXISTS (SELECT 1 FROM app.environment AS existing WHERE existing.slug = typed_slug) THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'that address is already taken';
    END IF;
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

  INSERT INTO app.environment (organization_id, name, description, slug)
  VALUES (owned_organization_id, trimmed_name, trimmed_description, typed_slug)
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

REVOKE ALL ON FUNCTION app.list_user_worlds(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.create_owned_world(text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.list_user_worlds(text) TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.create_owned_world(text, text, text, text) TO dead_reckoning_runtime;

-- Down Migration

DROP FUNCTION app.create_owned_world(text, text, text, text);
DROP FUNCTION app.list_user_worlds(text);
DROP TRIGGER environment_slug_fixed ON app.environment;
DROP TRIGGER environment_slug_default ON app.environment;
DROP FUNCTION app.environment_slug_fixed();
DROP FUNCTION app.environment_slug_default();
COMMENT ON COLUMN app.environment.slug IS NULL;
ALTER TABLE app.environment DROP COLUMN slug;
DROP FUNCTION app.make_world_slug(text);
DROP FUNCTION app.reserved_world_slug(text);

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

REVOKE ALL ON FUNCTION app.list_user_worlds(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.create_owned_world(text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.list_user_worlds(text) TO dead_reckoning_runtime;
GRANT EXECUTE ON FUNCTION app.create_owned_world(text, text, text) TO dead_reckoning_runtime;
