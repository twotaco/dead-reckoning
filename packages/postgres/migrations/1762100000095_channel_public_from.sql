-- Up Migration
-- When a World's Channel becomes public to visitors; none means private (Choose when the Channel is public).
ALTER TABLE app.environment ADD COLUMN channel_public_from timestamptz;
-- Added without a default, so every existing World starts private (Requirement 1.3); new Worlds are public
-- from the moment they are created (Requirement 1.2).
ALTER TABLE app.environment ALTER COLUMN channel_public_from SET DEFAULT now();

-- Down Migration
ALTER TABLE app.environment DROP COLUMN channel_public_from;
