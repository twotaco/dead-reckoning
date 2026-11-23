-- Up Migration

-- Steer gateway cameras, Requirement 4.5 changed (24 November 2026): a camera's free look may point anywhere the camera
-- can turn until the owner narrows it. Before this, no Owner_Range meant every Free_Look a Mate proposed was refused,
-- and the owner had no way to know a range had to be set first. Now no saved range means the entry's own range; a
-- saved range still limits a Mate, and clearing it gives the whole range back. The Control_Switch is unchanged: free
-- look is a Sensitive_Control and starts Off.
--
-- Functions replaced, each an exact copy of its latest form with only the lines marked "changed":
--   app.owner_range_refusal(...)     1762100000072  (no saved range is no refusal; the claim's check follows it)
--   app.resolve_device_settings()    1762100000077  (no saved range: the registry default inside the entry's range)

CREATE OR REPLACE FUNCTION app.owner_range_refusal(target_provider_id uuid, target_capability_id uuid, command jsonb)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  capability text := (SELECT c.name FROM app.provider_capability AS c WHERE c.id = target_capability_id);
  entry jsonb := app.device_definition(target_provider_id, capability)->'action';
  setting record;
  bounds app.action_setting_range%ROWTYPE;
  amount numeric;
BEGIN
  IF jsonb_typeof(entry->'settings') IS DISTINCT FROM 'object' OR command->>'action' IS DISTINCT FROM entry->>'do' THEN
    RETURN NULL;
  END IF;
  FOR setting IN SELECT s.key, s.value AS spec FROM jsonb_each(entry->'settings') AS s(key, value)
                 WHERE s.value->'ownerRange' = 'true'::jsonb LOOP
    SELECT * INTO bounds FROM app.action_setting_range AS r
    WHERE r.provider_id = target_provider_id AND r.capability_name = capability AND r.setting = setting.key;
    -- changed: with no Owner_Range saved, the setting may take its entry's whole range, which app.action_command
    -- already holds it to (Requirement 4.5).
    IF NOT FOUND THEN
      CONTINUE;
    END IF;
    amount := CASE WHEN jsonb_typeof(command->setting.key) = 'number' THEN (command->>setting.key)::numeric END;
    IF amount IS NULL OR amount < bounds.smallest OR amount > bounds.largest THEN
      RETURN format('%s must be from %s to %s here, the range the owner allows (it was %s)', setting.key,
                    bounds.smallest, bounds.largest, coalesce(left(command->>setting.key, 40), 'nothing'));
    END IF;
  END LOOP;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION app.resolve_device_settings()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  entry jsonb;
  setting record;
  given text;
  chosen app.device_view%ROWTYPE;
  names text;
  filled jsonb;
  bounds app.action_setting_range%ROWTYPE;
  amount numeric;
  refusal text;
BEGIN
  entry := app.device_definition(NEW.provider_id, (SELECT c.name FROM app.provider_capability AS c WHERE c.id = NEW.capability_id))->'action';
  IF jsonb_typeof(entry->'settings') IS DISTINCT FROM 'object' OR NOT EXISTS (
       SELECT 1 FROM jsonb_each(entry->'settings') AS s(key, value)
       WHERE s.value->>'type' = 'view' OR s.value->'ownerRange' = 'true'::jsonb) THEN
    RETURN NEW;
  END IF;
  -- Only the command made from this entry is resolved; anything else (an ended loop, say) is left as it is.
  IF NEW.command->>'action' IS DISTINCT FROM entry->>'do' THEN
    RETURN NEW;
  END IF;
  FOR setting IN SELECT s.key, s.value AS spec FROM jsonb_each(entry->'settings') AS s(key, value) LOOP
    -- A command changed after it was stored keeps its view; only its range is checked again (below).
    IF setting.spec->>'type' = 'view' AND TG_OP = 'INSERT' THEN
      given := btrim(coalesce(NEW.command->>setting.key, ''));
      SELECT * INTO chosen FROM app.device_view AS v
      WHERE v.provider_id = NEW.provider_id AND v.removed_at IS NULL AND lower(v.name) = lower(given);
      IF NOT FOUND THEN
        SELECT string_agg(v.name, ', ' ORDER BY v.name) INTO names FROM app.device_view AS v
        WHERE v.provider_id = NEW.provider_id AND v.removed_at IS NULL;
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = CASE WHEN names IS NULL
          THEN 'no views are saved on this device yet; the owner saves them on its page'
          ELSE format('there is no view called %s on this device; its views are: %s', left(given, 40), names) END;
      END IF;
      filled := jsonb_build_object(setting.key, chosen.name, 'pan', chosen.pan, 'tilt', chosen.tilt)
        || CASE WHEN chosen.preset_token IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('preset', chosen.preset_token) END;
      NEW.command := NEW.command || filled;
      IF NEW.stopping_condition->>'action' = entry->>'do' THEN
        NEW.stopping_condition := NEW.stopping_condition || filled;
      END IF;
    ELSIF setting.spec->'ownerRange' = 'true'::jsonb AND TG_OP = 'INSERT'
          AND NOT (jsonb_typeof(NEW.parameters) = 'object' AND NEW.parameters ? setting.key) THEN
      -- Not given: the registry default, moved inside the owner's range, as a Mate is told it is.
      SELECT * INTO bounds FROM app.action_setting_range AS r
      WHERE r.provider_id = NEW.provider_id AND r.setting = setting.key
        AND r.capability_name = (SELECT c.name FROM app.provider_capability AS c WHERE c.id = NEW.capability_id);
      -- changed: the owner's own Try it takes the registry default inside the entry's own range (Requirement 12.6).
      -- changed: with no Owner_Range saved, a Mate's free look also takes the default inside the entry's range (4.5).
      amount := CASE WHEN NEW.requested_by = 'owner' OR NOT FOUND
                     THEN app.owner_range_default(setting.spec, (setting.spec->>'min')::numeric, (setting.spec->>'max')::numeric)
                     ELSE app.owner_range_default(setting.spec, bounds.smallest, bounds.largest) END;
      IF amount IS NOT NULL THEN
        NEW.command := NEW.command || jsonb_build_object(setting.key, amount);
        IF NEW.stopping_condition->>'action' = entry->>'do' THEN
          NEW.stopping_condition := NEW.stopping_condition || jsonb_build_object(setting.key, amount);
        END IF;
      END IF;
    END IF;
  END LOOP;
  -- changed: the Owner_Range limits Mates; the owner's own Try it is held only to the entry's own range (Requirement 12.6).
  refusal := CASE WHEN NEW.requested_by = 'owner' THEN NULL
                  ELSE app.owner_range_refusal(NEW.provider_id, NEW.capability_id, NEW.command) END;
  IF refusal IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = refusal;
  END IF;
  RETURN NEW;
END;
$$;

-- Down Migration

-- Each replaced function returns to its source migration's form. Nothing is stored by this migration.

CREATE OR REPLACE FUNCTION app.owner_range_refusal(target_provider_id uuid, target_capability_id uuid, command jsonb)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  capability text := (SELECT c.name FROM app.provider_capability AS c WHERE c.id = target_capability_id);
  entry jsonb := app.device_definition(target_provider_id, capability)->'action';
  setting record;
  bounds app.action_setting_range%ROWTYPE;
  amount numeric;
BEGIN
  IF jsonb_typeof(entry->'settings') IS DISTINCT FROM 'object' OR command->>'action' IS DISTINCT FROM entry->>'do' THEN
    RETURN NULL;
  END IF;
  FOR setting IN SELECT s.key, s.value AS spec FROM jsonb_each(entry->'settings') AS s(key, value)
                 WHERE s.value->'ownerRange' = 'true'::jsonb LOOP
    SELECT * INTO bounds FROM app.action_setting_range AS r
    WHERE r.provider_id = target_provider_id AND r.capability_name = capability AND r.setting = setting.key;
    IF NOT FOUND THEN
      RETURN 'the owner has not set where it may look yet';
    END IF;
    amount := CASE WHEN jsonb_typeof(command->setting.key) = 'number' THEN (command->>setting.key)::numeric END;
    IF amount IS NULL OR amount < bounds.smallest OR amount > bounds.largest THEN
      RETURN format('%s must be from %s to %s here, the range the owner allows (it was %s)', setting.key,
                    bounds.smallest, bounds.largest, coalesce(left(command->>setting.key, 40), 'nothing'));
    END IF;
  END LOOP;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION app.resolve_device_settings()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  entry jsonb;
  setting record;
  given text;
  chosen app.device_view%ROWTYPE;
  names text;
  filled jsonb;
  bounds app.action_setting_range%ROWTYPE;
  amount numeric;
  refusal text;
BEGIN
  entry := app.device_definition(NEW.provider_id, (SELECT c.name FROM app.provider_capability AS c WHERE c.id = NEW.capability_id))->'action';
  IF jsonb_typeof(entry->'settings') IS DISTINCT FROM 'object' OR NOT EXISTS (
       SELECT 1 FROM jsonb_each(entry->'settings') AS s(key, value)
       WHERE s.value->>'type' = 'view' OR s.value->'ownerRange' = 'true'::jsonb) THEN
    RETURN NEW;
  END IF;
  -- Only the command made from this entry is resolved; anything else (an ended loop, say) is left as it is.
  IF NEW.command->>'action' IS DISTINCT FROM entry->>'do' THEN
    RETURN NEW;
  END IF;
  FOR setting IN SELECT s.key, s.value AS spec FROM jsonb_each(entry->'settings') AS s(key, value) LOOP
    -- A command changed after it was stored keeps its view; only its range is checked again (below).
    IF setting.spec->>'type' = 'view' AND TG_OP = 'INSERT' THEN
      given := btrim(coalesce(NEW.command->>setting.key, ''));
      SELECT * INTO chosen FROM app.device_view AS v
      WHERE v.provider_id = NEW.provider_id AND v.removed_at IS NULL AND lower(v.name) = lower(given);
      IF NOT FOUND THEN
        SELECT string_agg(v.name, ', ' ORDER BY v.name) INTO names FROM app.device_view AS v
        WHERE v.provider_id = NEW.provider_id AND v.removed_at IS NULL;
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = CASE WHEN names IS NULL
          THEN 'no views are saved on this device yet; the owner saves them on its page'
          ELSE format('there is no view called %s on this device; its views are: %s', left(given, 40), names) END;
      END IF;
      filled := jsonb_build_object(setting.key, chosen.name, 'pan', chosen.pan, 'tilt', chosen.tilt)
        || CASE WHEN chosen.preset_token IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('preset', chosen.preset_token) END;
      NEW.command := NEW.command || filled;
      IF NEW.stopping_condition->>'action' = entry->>'do' THEN
        NEW.stopping_condition := NEW.stopping_condition || filled;
      END IF;
    ELSIF setting.spec->'ownerRange' = 'true'::jsonb AND TG_OP = 'INSERT'
          AND NOT (jsonb_typeof(NEW.parameters) = 'object' AND NEW.parameters ? setting.key) THEN
      -- Not given: the registry default, moved inside the owner's range, as a Mate is told it is.
      SELECT * INTO bounds FROM app.action_setting_range AS r
      WHERE r.provider_id = NEW.provider_id AND r.setting = setting.key
        AND r.capability_name = (SELECT c.name FROM app.provider_capability AS c WHERE c.id = NEW.capability_id);
      -- changed: the owner's own Try it takes the registry default inside the entry's own range (Requirement 12.6).
      amount := CASE WHEN NEW.requested_by = 'owner'
                     THEN app.owner_range_default(setting.spec, (setting.spec->>'min')::numeric, (setting.spec->>'max')::numeric)
                     WHEN FOUND THEN app.owner_range_default(setting.spec, bounds.smallest, bounds.largest) END;
      IF amount IS NOT NULL THEN
        NEW.command := NEW.command || jsonb_build_object(setting.key, amount);
        IF NEW.stopping_condition->>'action' = entry->>'do' THEN
          NEW.stopping_condition := NEW.stopping_condition || jsonb_build_object(setting.key, amount);
        END IF;
      END IF;
    END IF;
  END LOOP;
  -- changed: the Owner_Range limits Mates; the owner's own Try it is held only to the entry's own range (Requirement 12.6).
  refusal := CASE WHEN NEW.requested_by = 'owner' THEN NULL
                  ELSE app.owner_range_refusal(NEW.provider_id, NEW.capability_id, NEW.command) END;
  IF refusal IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = refusal;
  END IF;
  RETURN NEW;
END;
$$;
