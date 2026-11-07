-- Up Migration

-- An owner can change what a device is built from. A capability whose part
-- was taken off keeps its row, so history and Action Records still point at
-- it, but it is marked removed and no longer counts as one of the device's.
ALTER TABLE app.provider_capability ADD COLUMN removed_at timestamptz;

-- Down Migration

ALTER TABLE app.provider_capability DROP COLUMN removed_at;
