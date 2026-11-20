-- Up Migration

-- Tidy device cards (database group): a sense the owner hides, the registry check for a definition's
-- `card` object, and the groups on the Tuya door lock.
--
-- Read before writing this (none is changed):
--   app.set_capability_switch(uuid, uuid, text, boolean)  1762100000057  (the owner-only check and the shape
--                                                                           app.set_capability_hidden copies)
--   catalog.check_action_entries()                         1762100000059, last form 1762100000060
--                                                                          (the trigger the card check is written like)
--   tuya-door-lock capability_definitions                  1762100000057  (the nine events, the battery state and the
--                                                                          remote unlock; 058 to 061 do not touch the lock)
-- The lock's doorbell is `tuya.event.doorbell` and its duress report is `tuya.event.hijack`.
--
-- No row-level security policy is created, changed or dropped, and no grant is added on a table.

-- ── A sense the owner hides ─────────────────────────────────────────────────
ALTER TABLE app.provider_capability ADD COLUMN hidden_by_owner boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN app.provider_capability.hidden_by_owner IS
  'The owner hid this read capability for this device. It is left off the card and is not given to any Mate; its Observations are still stored. Written only by app.set_capability_hidden, so a board''s or Gateway''s new report does not clear it.';

CREATE FUNCTION app.set_capability_hidden(target_environment_id uuid, target_provider_id uuid,
                                          capability_name text, hidden boolean)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  device app.provider%ROWTYPE;
  changed_id uuid;
BEGIN
  SELECT * INTO device FROM app.provider
  WHERE environment_id = target_environment_id AND id = target_provider_id AND removed_at IS NULL;
  IF NOT FOUND OR NOT (app.interactive_role_allows(device.organization_id, ARRAY['administrator'])
                       AND app.principal_has_environment_scope(device.organization_id, device.environment_id)
                       AND app.operation_is('action_approval')) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'only the owner hides a device''s senses';
  END IF;
  IF hidden IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'a sense is hidden or shown';
  END IF;
  UPDATE app.provider_capability AS c SET hidden_by_owner = hidden, updated_at = now(), version = c.version + 1
  WHERE c.organization_id = device.organization_id AND c.environment_id = device.environment_id
    AND c.provider_id = device.id AND c.name = capability_name AND c.kind = 'read' AND c.removed_at IS NULL
  RETURNING c.id INTO changed_id;
  IF changed_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'this device has no sense by that name that can be hidden';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION app.set_capability_hidden(uuid, uuid, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_capability_hidden(uuid, uuid, text, boolean) TO dead_reckoning_runtime;

-- ── The registry check for a `card` object ──────────────────────────────────
-- Runs on catalog.device_model.capability_definitions only. A definition with no `card` passes.
CREATE FUNCTION catalog.check_card_entries()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, catalog
AS $$
DECLARE
  definition jsonb;
  card jsonb;
  who text;
  field text;
BEGIN
  FOR definition IN SELECT element.value FROM pg_catalog.jsonb_array_elements(NEW.capability_definitions) AS element(value) LOOP
    CONTINUE WHEN pg_catalog.jsonb_typeof(definition) IS DISTINCT FROM 'object' OR NOT (definition ? 'card');
    card := definition->'card';
    who := coalesce(definition->>'name', 'a capability');

    IF definition->>'kind' IS DISTINCT FROM 'read' THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = who || ' is not a read capability, so it cannot have a card entry';
    END IF;
    IF pg_catalog.jsonb_typeof(card) <> 'object' THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the card entry of ' || who || ' must be an object';
    END IF;
    FOREACH field IN ARRAY ARRAY['group', 'groupLabel', 'method'] LOOP
      IF card ? field AND pg_catalog.jsonb_typeof(card->field) <> 'string' THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the ' || field || ' in the card entry of ' || who || ' must be text';
      END IF;
      IF card ? field AND pg_catalog.char_length(card->>field) > 40 THEN
        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the ' || field || ' in the card entry of ' || who || ' is over 40 characters';
      END IF;
    END LOOP;
    IF card ? 'group' AND (card->>'group') !~ '^[a-z][a-z0-9-]{0,39}$' THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the group in the card entry of ' || who || ' must be a short slug of lower-case letters, digits and hyphens';
    END IF;
    IF card ? 'group' AND (NOT (card ? 'groupLabel') OR pg_catalog.btrim(card->>'groupLabel') = '') THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the card entry of ' || who || ' has a group but no groupLabel';
    END IF;
    IF card ? 'more' AND pg_catalog.jsonb_typeof(card->'more') <> 'boolean' THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'the more in the card entry of ' || who || ' must be true or false';
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION catalog.check_card_entries() FROM PUBLIC;

CREATE TRIGGER device_model_card_entries
  BEFORE INSERT OR UPDATE OF capability_definitions ON catalog.device_model
  FOR EACH ROW EXECUTE FUNCTION catalog.check_card_entries();

-- ── The lock's groups ───────────────────────────────────────────────────────
-- Data only: the five unlock methods form Unlocks, the lock alarm forms Alarms, and the doorbell, the
-- duress report and the unlock request go under More. The battery and the remote unlock have no card.
UPDATE catalog.device_model AS model SET capability_definitions = (
  SELECT jsonb_agg(CASE WHEN card.entry IS NOT NULL THEN definition.value || jsonb_build_object('card', card.entry)
                                       ELSE definition.value END ORDER BY definition.position)
  FROM jsonb_array_elements(model.capability_definitions) WITH ORDINALITY AS definition(value, position)
  LEFT JOIN (VALUES
    ('tuya.event.unlock-fingerprint', '{"group":"unlocks","groupLabel":"Unlocks","method":"fingerprint","more":false}'::jsonb),
    ('tuya.event.unlock-password',    '{"group":"unlocks","groupLabel":"Unlocks","method":"password","more":false}'::jsonb),
    ('tuya.event.unlock-temporary',   '{"group":"unlocks","groupLabel":"Unlocks","method":"temporary code","more":false}'::jsonb),
    ('tuya.event.unlock-card',        '{"group":"unlocks","groupLabel":"Unlocks","method":"card","more":false}'::jsonb),
    ('tuya.event.unlock-app',         '{"group":"unlocks","groupLabel":"Unlocks","method":"app","more":false}'::jsonb),
    ('tuya.event.lock-alarm',         '{"group":"alarms","groupLabel":"Alarms","method":"alarm","more":false}'::jsonb),
    ('tuya.event.doorbell',           '{"more":true}'::jsonb),
    ('tuya.event.hijack',             '{"more":true}'::jsonb),
    ('tuya.event.unlock-request',     '{"more":true}'::jsonb)
  ) AS card(name, entry) ON card.name = definition.value->>'name')
WHERE slug = 'tuya-door-lock';

-- Down Migration

-- The lock's definitions as 057 left them: only the `card` objects this migration added go.
UPDATE catalog.device_model AS model SET capability_definitions = (
  SELECT jsonb_agg(definition.value - 'card' ORDER BY definition.position)
  FROM jsonb_array_elements(model.capability_definitions) WITH ORDINALITY AS definition(value, position))
WHERE slug = 'tuya-door-lock';

DROP TRIGGER device_model_card_entries ON catalog.device_model;
DROP FUNCTION catalog.check_card_entries();
DROP FUNCTION app.set_capability_hidden(uuid, uuid, text, boolean);
ALTER TABLE app.provider_capability DROP COLUMN hidden_by_owner;
