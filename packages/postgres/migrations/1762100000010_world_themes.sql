-- Up Migration

-- A world's skin: validated design tokens chosen by its owner (often with the
-- AI designer). Data only; the application validates it on write and read.
ALTER TABLE app.environment
  ADD COLUMN theme jsonb CHECK (theme IS NULL OR jsonb_typeof(theme) = 'object'),
  ADD COLUMN theme_prompt text CHECK (theme_prompt IS NULL OR length(theme_prompt) <= 300);

-- Down Migration

ALTER TABLE app.environment DROP COLUMN theme_prompt, DROP COLUMN theme;
