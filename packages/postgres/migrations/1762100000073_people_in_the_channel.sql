-- Up Migration

-- People in the Channel, group 1: the database.
--
-- Each member gets a name and a portrait in each World they belong to, a member may show a picture in the Channel,
-- and a line may carry a picture and no words.
--
-- Numbered 073: 071 (Classify outcomes) and 072 (Steer gateway cameras) were taken on main after the spec was written.
--
-- Read first, and the migration each piece came from:
--   app.channel_message, its body check `channel_message_body_check` and its policies
--                                   1762100000013  (the body check is replaced under the same name; the policies are
--                                                   not changed)
--   app.media_object and its policies
--                                   1762100000009  (media_object_select, media_object_insert, media_object_update: not
--                                                   changed)
--                                   1762100000032  (media_object_insert_home_gateway, media_object_update_home_gateway,
--                                                   both restrictive: not changed)
--   app.membership                  1762100000000  (primary key (organization_id, user_id), referenced by the profile)
--   app.operation_is(text[])        1762100000002  (compares the session's operation with the names it is given; there
--                                                   is no list of operations in the database, so `member_profile` is
--                                                   added the way 070 added `social_account_manage`: by naming it in
--                                                   the policies here and in the API's contextFor)
--   app.interactive_role_allows, app.principal_has_environment_scope, app.context_uuid
--                                   1762100000002  (used as they are)
--
-- One index is added to app.channel_message, for finding a member's line by the id their browser gave it.
--
-- One table is created, with row-level security enabled and forced, a select policy for anyone who can read the
-- World and insert and update policies for one's own row only. Grants on it: SELECT, INSERT, UPDATE to the runtime
-- role. `app.media_object` gets one column, `uploaded_by_user_id`, so the API can tell a member's own picture from
-- anyone else's, one new permissive insert policy for a member's still, one new restrictive insert policy and a
-- trigger that keep the column true. No existing policy is changed or dropped.

-- ── A member's name and portrait in one World ───────────────────────────────
CREATE TABLE app.member_profile (
  organization_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  user_id uuid NOT NULL,
  display_name text NOT NULL CHECK (length(btrim(display_name)) BETWEEN 1 AND 40),
  -- A picture in the World's image store, as app.mate.portrait_image_id (058); null for none.
  portrait_image_id uuid NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, environment_id, user_id),
  FOREIGN KEY (organization_id, environment_id) REFERENCES app.environment (organization_id, id),
  FOREIGN KEY (organization_id, user_id) REFERENCES app.membership (organization_id, user_id)
);

COMMENT ON TABLE app.member_profile IS
  'One member''s name and portrait in one World. Readable by anyone who can read the World; written only by that member.';

GRANT SELECT, INSERT, UPDATE ON app.member_profile TO dead_reckoning_runtime;
ALTER TABLE app.member_profile ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.member_profile FORCE ROW LEVEL SECURITY;

-- The same reach as app.channel_message's select: a public World's reader sees names and portraits as they see lines.
CREATE POLICY member_profile_select ON app.member_profile
  FOR SELECT TO dead_reckoning_runtime
  USING (app.principal_has_environment_scope(organization_id, environment_id));
-- Only one's own row, under the member_profile operation. An observer may name themselves, though they can't speak.
CREATE POLICY member_profile_insert ON app.member_profile
  FOR INSERT TO dead_reckoning_runtime
  WITH CHECK (
    app.principal_has_environment_scope(organization_id, environment_id)
    AND user_id = app.context_uuid('app.principal_id')
    AND app.interactive_role_allows(organization_id, ARRAY['administrator', 'operator', 'observer'])
    AND app.operation_is('member_profile')
  );
CREATE POLICY member_profile_update ON app.member_profile
  FOR UPDATE TO dead_reckoning_runtime
  USING (
    app.principal_has_environment_scope(organization_id, environment_id)
    AND user_id = app.context_uuid('app.principal_id')
    AND app.interactive_role_allows(organization_id, ARRAY['administrator', 'operator', 'observer'])
    AND app.operation_is('member_profile')
  )
  WITH CHECK (
    app.principal_has_environment_scope(organization_id, environment_id)
    AND user_id = app.context_uuid('app.principal_id')
    AND app.interactive_role_allows(organization_id, ARRAY['administrator', 'operator', 'observer'])
    AND app.operation_is('member_profile')
  );

-- ── A line may carry a picture and no words ─────────────────────────────────
-- The 2000-character limit stays.
ALTER TABLE app.channel_message DROP CONSTRAINT channel_message_body_check;
ALTER TABLE app.channel_message ADD CONSTRAINT channel_message_body_check
  CHECK ((btrim(body) <> '' OR cardinality(media_ids) > 0) AND length(body) <= 2000);

-- ── A line a member's browser sends again ──────────────────────────────────
-- A member's line may carry the id their browser gave it, in `request` as {"clientId": "..."}; a retry after a failure
-- whose answer never came finds the line by it instead of posting it twice. This index makes that lookup one probe.
CREATE INDEX channel_message_member_client_idx ON app.channel_message
  (organization_id, environment_id, sender_user_id, (request->>'clientId'))
  WHERE sender_kind = 'member';

-- ── A member's still ────────────────────────────────────────────────────────
-- Who uploaded a still, when a member did; null for a device's. Not a foreign key: an account belongs to no one
-- Organization, and the two policies below make it name only the signed-in caller.
ALTER TABLE app.media_object ADD COLUMN uploaded_by_user_id uuid NULL;
COMMENT ON COLUMN app.media_object.uploaded_by_user_id IS
  'The member who showed this picture in the Channel; null for a device''s still. Set once, by that member.';

-- A member who may speak stores a still they are about to show, as themselves.
CREATE POLICY media_object_insert_member ON app.media_object
  FOR INSERT TO dead_reckoning_runtime
  WITH CHECK (
    app.principal_has_environment_scope(organization_id, environment_id)
    AND app.interactive_role_allows(organization_id, ARRAY['administrator', 'operator'])
    AND app.operation_is('channel_speak')
    AND media_kind = 'still' AND mime_type = 'image/jpeg' AND status = 'available'
    AND uploaded_by_user_id = app.context_uuid('app.principal_id')
  );
-- Restrictive: whoever inserts, the uploader is the signed-in member or no one, so no other principal can say a
-- member showed a picture.
CREATE POLICY media_object_insert_uploader ON app.media_object
  AS RESTRICTIVE FOR INSERT TO dead_reckoning_runtime
  WITH CHECK (
    uploaded_by_user_id IS NULL
    OR (app.current_principal_type() = 'interactive_user' AND uploaded_by_user_id = app.context_uuid('app.principal_id'))
  );

-- And it never changes after: a Gateway that may update its own media can't change who showed a picture.
CREATE FUNCTION app.media_object_uploader_fixed()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, app
AS $$
BEGIN
  RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'who showed a picture never changes';
END;
$$;
REVOKE ALL ON FUNCTION app.media_object_uploader_fixed() FROM PUBLIC;

CREATE TRIGGER media_object_uploader_fixed
  BEFORE UPDATE ON app.media_object
  FOR EACH ROW
  WHEN (OLD.uploaded_by_user_id IS DISTINCT FROM NEW.uploaded_by_user_id)
  EXECUTE FUNCTION app.media_object_uploader_fixed();

-- Down Migration

-- Refuses, rather than delete anyone's line, while a line with a picture and no words exists.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.channel_message WHERE btrim(body) = '') THEN
    RAISE EXCEPTION 'Some Channel lines have a picture and no words. Give them words or remove them before going back.';
  END IF;
END;
$$;

DROP INDEX app.channel_message_member_client_idx;

DROP TRIGGER media_object_uploader_fixed ON app.media_object;
DROP FUNCTION app.media_object_uploader_fixed();
DROP POLICY media_object_insert_uploader ON app.media_object;
DROP POLICY media_object_insert_member ON app.media_object;
ALTER TABLE app.media_object DROP COLUMN uploaded_by_user_id;

-- The body check exactly as 1762100000013 has it.
ALTER TABLE app.channel_message DROP CONSTRAINT channel_message_body_check;
ALTER TABLE app.channel_message ADD CONSTRAINT channel_message_body_check
  CHECK (btrim(body) <> '' AND length(body) <= 2000);

-- The member_profile operation is only named in the policies dropped with the table.
DROP TABLE app.member_profile;
