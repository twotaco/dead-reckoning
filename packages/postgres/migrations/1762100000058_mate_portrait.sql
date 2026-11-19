-- Up Migration
-- A Mate's portrait: the id of a picture kept in the World's image store,
-- under the same prefix and access rules as a skin's backdrop. Null when the
-- Mate has none. The existing app.mate policies and the runtime role's
-- table-level UPDATE cover the column; no policy or grant changes.
ALTER TABLE app.mate ADD COLUMN portrait_image_id uuid NULL;

COMMENT ON COLUMN app.mate.portrait_image_id IS
  'The Mate''s portrait in the World''s image store (skins/<id>.jpg), or null for none.';

-- Down Migration
ALTER TABLE app.mate DROP COLUMN IF EXISTS portrait_image_id;
