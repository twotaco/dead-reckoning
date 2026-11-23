-- Up Migration

-- The Tapo C200 indoor pan-tilt camera joins the registry.
--
-- It is the same kind of device as the Tapo C520WS: a TP-Link camera reached by a gateway at home over the
-- `rtsp-onvif` protocol, with stills, motion events, pan and tilt, and its position. Its entry is the C520WS's entry as
-- it stands after 1762100000075, copied at this point, with its own model, name, category and notes. Each capability
-- starts unverified on an installed C200, as on any new device, so its own checks decide what works.
--
-- Its ONVIF pan and tilt ranges and presets are not yet read from a real unit. The C520WS reported generic spaces from
-- -1 to 1 on both axes; the C200's live check corrects this entry in a later migration if it differs.

INSERT INTO catalog.device_model (
  slug, manufacturer, model, name, adapter_kind, category, connection_type, connection_detail, device_type,
  capability_definitions, connections, public_notes
)
SELECT 'tplink-tapo-c200', 'TP-Link', 'Tapo C200', 'Tapo C200 indoor camera', adapter_kind,
       'Indoor pan-tilt camera', connection_type, connection_detail, device_type,
       capability_definitions, connections,
       'Stills, motion events, pan and tilt over the local network, through a gateway at home. Indoor; its privacy mode turns the lens away and stops the stream.'
FROM catalog.device_model
WHERE slug = 'tplink-tapo-c520ws';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM catalog.device_model WHERE slug = 'tplink-tapo-c200') THEN
    RAISE EXCEPTION 'the Tapo C520WS entry to copy is missing';
  END IF;
END
$$;

-- Down Migration

DELETE FROM catalog.device_model WHERE slug = 'tplink-tapo-c200';
