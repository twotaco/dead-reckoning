-- Up Migration

-- An owner can pause a device without removing it. A paused device's
-- Observations are still recorded, but they wake no one, nothing acts
-- through it, and its Mate sleeps until the device is resumed.
ALTER TABLE app.provider ADD COLUMN paused_at timestamptz;

-- Down Migration

ALTER TABLE app.provider DROP COLUMN paused_at;
