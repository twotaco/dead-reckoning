-- Up Migration

-- The smoke detector as the real unit lists it (docs/devices/tuya-cloud.md, read on 20 November 2026):
-- no test command exists (so alarm-test and command:self_checking go), muffling silences a real alarm
-- (so alarm-mute is sensitive and starts Off), and the smoke level and battery percentage are readings.
UPDATE catalog.device_model SET
  public_notes = 'Reports what the alarm said: alarm or normal, the smoke level and the battery. It is not protection. It has no test command; only the button on the device runs its self test. Muting a sounding alarm is off until the owner turns it on.',
  capability_definitions = $$[
    {"name":"tuya.reading.alarm-state","kind":"read","summary":"What the alarm reported: alarm or normal.","trigger":{"kind":"event","summary":"The alarm state changed."}},
    {"name":"tuya.reading.smoke-level","kind":"read","summary":"The smoke level the alarm reported, from 0 to 100."},
    {"name":"tuya.reading.battery","kind":"read","summary":"What the alarm reported for its battery: low, middle or high."},
    {"name":"tuya.reading.battery-percentage","kind":"read","summary":"The battery charge the alarm reported, in percent."},
    {"name":"tuya.action.alarm-mute","kind":"physical_action","sensitive":true,"summary":"Ask the alarm to stop sounding. This silences a real alarm.","command":{"code":"muffling","value":true}}
  ]$$::jsonb,
  connections = $$[{
    "via": "cloud", "reachedBy": ["gateway"], "protocol": "tuya-cloud",
    "summary": "Through the Tuya cloud, reached by a gateway at home.",
    "features": {
      "status:smoke_sensor_status": "tuya.reading.alarm-state",
      "status:smoke_sensor_value": "tuya.reading.smoke-level",
      "status:battery_state": "tuya.reading.battery",
      "status:battery_percentage": "tuya.reading.battery-percentage",
      "command:muffling": "tuya.action.alarm-mute"
    }
  }]$$::jsonb
WHERE slug = 'tuya-smoke-alarm';

-- backfill: begin
-- Devices already carrying the alarm. A waiting action for a capability that goes, or is switched Off, lapses.
UPDATE app.action_record SET approval_status = 'expired', finished_at = now(), updated_at = now(),
       blocked_reason = 'the registry no longer lists that action', version = version + 1
WHERE finished_at IS NULL AND command_status = 'not_claimed' AND approval_status IN ('pending', 'approved')
  AND capability_id IN (SELECT id FROM app.provider_capability WHERE name = 'tuya.action.alarm-test' AND removed_at IS NULL);

UPDATE app.provider_capability SET removed_at = now(), updated_at = now()
WHERE name = 'tuya.action.alarm-test' AND removed_at IS NULL;

UPDATE app.action_record SET approval_status = 'expired', finished_at = now(), updated_at = now(),
       blocked_reason = 'the owner switched it off', version = version + 1
WHERE finished_at IS NULL AND command_status = 'not_claimed' AND approval_status IN ('pending', 'approved')
  AND capability_id IN (SELECT id FROM app.provider_capability
                        WHERE name = 'tuya.action.alarm-mute' AND removed_at IS NULL AND owner_enabled);

UPDATE app.provider_capability SET owner_enabled = false, updated_at = now(), version = version + 1
WHERE name = 'tuya.action.alarm-mute' AND removed_at IS NULL AND owner_enabled;

INSERT INTO app.provider_capability (organization_id, environment_id, provider_id, name, kind, status, owner_enabled)
SELECT d.organization_id, d.environment_id, d.provider_id, definition.value->>'name', definition.value->>'kind', 'unverified', true
FROM app.installed_device AS d
JOIN app.provider AS p ON p.organization_id = d.organization_id AND p.environment_id = d.environment_id
                      AND p.id = d.provider_id AND p.removed_at IS NULL
JOIN catalog.device_model AS alarm ON alarm.slug = 'tuya-smoke-alarm'
CROSS JOIN LATERAL jsonb_array_elements(alarm.capability_definitions) AS definition(value)
WHERE definition.value->>'name' IN ('tuya.reading.smoke-level', 'tuya.reading.battery-percentage')
  AND (d.device_model_id = alarm.id
       OR EXISTS (SELECT 1 FROM app.installed_device_part AS part
                  WHERE part.provider_id = d.provider_id AND part.device_model_id = alarm.id))
ON CONFLICT (organization_id, environment_id, provider_id, name) DO NOTHING;
-- backfill: end

-- Down Migration

-- The two new readings go; the test capability comes back unverified (a part that returns is a different part),
-- and the mute returns to the switch it had (On).
UPDATE app.provider_capability SET removed_at = now(), updated_at = now()
WHERE name IN ('tuya.reading.smoke-level', 'tuya.reading.battery-percentage') AND removed_at IS NULL;

UPDATE app.provider_capability AS c SET removed_at = NULL, status = 'unverified', updated_at = now()
FROM app.installed_device AS d
JOIN catalog.device_model AS alarm ON alarm.slug = 'tuya-smoke-alarm'
WHERE c.organization_id = d.organization_id AND c.environment_id = d.environment_id AND c.provider_id = d.provider_id
  AND c.name = 'tuya.action.alarm-test' AND c.removed_at IS NOT NULL
  AND (d.device_model_id = alarm.id OR EXISTS (SELECT 1 FROM app.installed_device_part AS part
                                               WHERE part.provider_id = d.provider_id AND part.device_model_id = alarm.id));

UPDATE app.provider_capability SET owner_enabled = true, updated_at = now(), version = version + 1
WHERE name = 'tuya.action.alarm-mute' AND removed_at IS NULL AND NOT owner_enabled;

UPDATE catalog.device_model SET
  public_notes = 'Reports what the alarm said. It is not protection. Its codes are the likely standard ones and are confirmed on a real unit.',
  capability_definitions = $$[
    {"name":"tuya.reading.alarm-state","kind":"read","summary":"What the alarm reported: alarm or normal.","trigger":{"kind":"event","summary":"The alarm state changed."}},
    {"name":"tuya.reading.battery","kind":"read","summary":"What the alarm reported for its battery: low, middle or high."},
    {"name":"tuya.action.alarm-test","kind":"physical_action","summary":"Ask the alarm to run its self test.","command":{"code":"self_checking","value":true}},
    {"name":"tuya.action.alarm-mute","kind":"physical_action","summary":"Ask the alarm to stop sounding.","command":{"code":"muffling","value":true}}
  ]$$::jsonb,
  connections = $$[{
    "via": "cloud", "reachedBy": ["gateway"], "protocol": "tuya-cloud",
    "summary": "Through the Tuya cloud, reached by a gateway at home.",
    "features": {
      "status:smoke_sensor_status": "tuya.reading.alarm-state",
      "status:battery_state": "tuya.reading.battery",
      "command:self_checking": "tuya.action.alarm-test",
      "command:muffling": "tuya.action.alarm-mute"
    }
  }]$$::jsonb
WHERE slug = 'tuya-smoke-alarm';
