-- Up Migration

-- The Roomba 960 over Wi-Fi, as tested on Moulder's: local MQTT over TLS on
-- the home network, without the iRobot app or cloud. A board on the same
-- network (the Pi riding on it) holds the robot's one local connection and
-- recognizes it by protocol; the robot's address and login stay on the board.
UPDATE catalog.device_model SET
  connections = $$[
    {"via":"wifi","protocol":"irobot-local-mqtt","summary":"Over Wi-Fi on the same network, from the board riding on it or the World's gateway.","match":{"wifi":"irobot-local-mqtt"}},
    {"via":"serial","protocol":"irobot-open-interface","summary":"By cable from a board to its micro-USB port, in iRobot's Open Interface.","match":{"serial":"irobot-open-interface"}}
  ]$$::jsonb,
  connection_detail = 'Local MQTT over Wi-Fi, without the iRobot app or cloud: state, position, start, pause, dock, and find. The micro-USB port is being tested for the Open Interface.',
  public_notes = 'Wi-Fi control is tested on firmware v2.4.6: it reports battery, mission phase, errors, bin, and position from the dock, and accepts start, pause, resume, stop, dock, and find (find plays only off the dock). It allows one local connection at a time. Wi-Fi has no steering; owners report the 900 series micro-USB port speaks the Open Interface, unverified on the 960.'
WHERE slug = 'irobot-roomba-960';

UPDATE catalog.device_model SET capability_definitions = $$[
  {"name":"local.telemetry.robot-state","kind":"read","summary":"Battery, mission phase, errors, and bin.","trigger":{"kind":"event","summary":"Started, stuck, an error, bin full, or back on the dock."}},
  {"name":"local.telemetry.robot-path","kind":"read","summary":"The path of a run, as positions from the dock."},
  {"name":"local.action.bounded-start-stop","kind":"physical_action","summary":"Start, then stop after a short bounded time."}
]$$::jsonb WHERE slug = 'irobot-roomba-960';

-- Down Migration

UPDATE catalog.device_model SET capability_definitions = $$[
  {"name":"local.telemetry.robot-state","kind":"read","summary":"Battery, charging, bumpers, and mission state.","trigger":{"kind":"event","summary":"Stuck, bumped, bin full, or docked."}},
  {"name":"local.action.bounded-start-stop","kind":"physical_action","summary":"Start, then stop after a short bounded time."}
]$$::jsonb WHERE slug = 'irobot-roomba-960';

UPDATE catalog.device_model SET
  connections = $$[
    {"via":"wifi","protocol":"irobot-local-mqtt","summary":"Over Wi-Fi, through the World's gateway."},
    {"via":"serial","protocol":"irobot-open-interface","summary":"By serial cable from a board, in iRobot's Open Interface.","match":{"serial":"irobot-open-interface"}}
  ]$$::jsonb,
  connection_detail = 'Local Wi-Fi protocol through the bridge; the USB port is being tested for direct driving.',
  public_notes = 'Sources suggest the 900 series lacks the serial Open Interface, so direct driving is unproven.'
WHERE slug = 'irobot-roomba-960';
