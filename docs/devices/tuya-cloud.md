# Tuya cloud: what was verified

Checked on 18 November 2026 against the owner's own Tuya cloud project, read-only, from a Mac. These are facts for the story "Tuya devices through the gateway" in the Devices and Bodies epic. No credential, token, device key or full device id is recorded here.

## The project

| Item | Value |
|---|---|
| Platform | Tuya Developer Platform (platform.tuya.com), cloud project |
| Development method | Smart Home (links the owner's Smart Life account) |
| Data center | Western America; API base `https://openapi.tuyaus.com`. Smart Life accounts in Japan are served there. |
| API services enabled | IoT Core, Authorization Token Management, Smart Home Basic Service, Smart Lock Open Service, Device Status Notification, Data Dashboard Service |
| Linked app account | The owner's Smart Life account. Devices added in the app appear in the project with no relinking. |
| Trial | IoT Core trial edition, renewed in the console every few months; it allows one data center. |

## Signing in

`GET /v1.0/token?grant_type=1` with Tuya's HMAC-SHA256 request signature (headers `client_id`, `sign`, `t`, `nonce`, `sign_method`) returned an access token. Business requests add the `access_token` header and include the token in the signed string. Query parameters must appear in the signed path sorted by name, or Tuya answers `1004 sign invalid`. Standard library only: `hmac`, `hashlib`, `urllib`.

## Listing devices

`GET /v2.0/cloud/thing/device?page_size=20` listed the project's devices. The response also carries a local key, an address and a location for each device: none of those may leave the gateway, be logged or be sent to Animates.

## The first device: temperature and humidity sensor

| Item | Value |
|---|---|
| Name in Smart Life | T & H Sensor |
| Tuya category | `wsdcg` (temperature and humidity sensor) |
| Model | TH08CBU |
| Power | Battery (it reports `battery_state`) |

Tuya describes the same device in two vocabularies, with different codes:

| Meaning | Standard instruction set (`/v1.0/iot-03/devices/{id}/specification`, `/status`) | Thing model (`/v2.0/cloud/thing/{id}/model`) | Type and scale | Access |
|---|---|---|---|---|
| Temperature | `va_temperature` | `temp_current` | Integer, °C, scale 1 (256 means 25.6 °C) | read |
| Humidity | `va_humidity` | `humidity_value` | Integer, %, scale 0 | read |
| Battery | `battery_state` | `battery_state` | Enum: low, middle, high | read |
| Temperature unit | `temp_unit_convert` | `temp_unit_convert` | Enum: c, f | read and write |

Reading at the time: 25.6 °C, 65 %, battery high. The only command this model accepts is `temp_unit_convert`. It has no actions.

**For the design:** choose one vocabulary for registry entries and use it everywhere. The standard instruction set is the one Tuya documents per category and publishes for commands (`POST /v1.0/iot-03/devices/{id}/commands`); the thing model codes are the device's own data points. Values arrive as integers with a `scale`, so a reading is `value / 10^scale` in the stated unit.

## The second device: Wi-Fi door lock

Paired with the Smart Life app on 18 November 2026 and read the same way.

| Item | Value |
|---|---|
| Name in Smart Life | WIFI Smart Lock |
| Tuya category | `jtmspro` (Wi-Fi door lock) |
| Model | B509 |
| Connection | Wi-Fi, so it reaches Tuya's cloud with no hub |

**It does not report whether the door is locked.** No status code gives the bolt's state. The registry's existing `tuya.reading.lock-state` capability describes something this model cannot tell us, so its registry entry must not offer it.

What it does report (the same codes in both vocabularies):

| Code | Meaning | Type |
|---|---|---|
| `unlock_fingerprint`, `unlock_password`, `unlock_temporary`, `unlock_card`, `unlock_app` | An unlock happened, by that method; the value is the number of the household member's fingerprint, code or card | Integer |
| `alarm_lock` | An alarm: `wrong_finger`, `wrong_password`, `wrong_card`, `wrong_face`, `tongue_bad`, `too_hot`, `unclosed_time`, `tongue_not_out`, `pry`, `key_in`, `low_battery`, `power_off`, `shock`, `defense` | Enum |
| `doorbell` | The doorbell button was pressed | Boolean |
| `hijack` | Unlocked under duress, with a duress fingerprint or code | Boolean |
| `unlock_request` | Someone at the door asked for a remote unlock; the value is the seconds left to answer | Integer, 0 to 90 |
| `battery_state` | `high`, `medium`, `low`, `poweroff` | Enum |
| `residual_electricity` | Battery percentage. It read 0 while `battery_state` read high, so it is not trusted. | Integer |

Commands:

- **Remote unlock without a password is supported and switched on.** `GET /v1.0/devices/{id}/door-lock/remote-unlocks` returned `remoteUnlockWithoutPwd`, open. Unlocking goes through Tuya's door-lock API (a ticket, then the unlock request), not through a plain status command. The functions `remote_no_pd_setkey` and `remote_no_dp_key` are that mechanism's raw data points.
- There is no remote lock command.

**Remote unlock, tested on 19 November 2026** (the lock was on the owner's desk, not on a door):

- The route: `POST /v1.0/devices/{id}/door-lock/password-ticket` with `{}` gives a `ticket_id`; then `POST /v1.0/devices/{id}/door-lock/password-free/open-door` with `{"ticket_id": …}`.
- **It works only while the lock is awake.** With the keypad woken first, the lock unlocked: the report log showed `remote_no_dp_key` when the command reached the lock, then `unlock_app` with value `0` about 7 seconds later. Three of five tries succeeded with the keypad woken by hand just before.
- **A sleeping lock drops the command, and Tuya still answers success.** Every try returned `success: true`, including the ones that never reached the lock. Twelve tries over three minutes with nobody touching the lock reached it zero times. There is no way to wake it remotely.
- Waking the keypad leaves nothing in the report log, so Animates cannot tell that someone is at the lock.
- **So the only proof of an unlock is the log.** A `remote_no_dp_key` then `unlock_app` after the command means it unlocked. Neither within about 15 seconds means the command did not reach the lock, most likely because it was asleep.

**Events, not states.** Most of these codes are moments: an unlock, an alarm, a doorbell press. The current status only holds the last value, so reading it on a schedule misses events between reads. `GET /v2.0/cloud/thing/{id}/report-logs` (with `codes`, `start_time`, `end_time`, `size`) returned each event with its time, so a gateway can read everything since its last read. Tuya's Device Status Notification service can push them instead.

**Household data.** The member numbers and alarm history describe who comes and goes. They belong to the World and must not reach the registry or another World.

## Live check of the Wi-Fi door lock

Run on the owner's own lock ("Front door") on 20 November 2026, through the Gateway on the Study Mac. No Access ID, secret or device id appears in the Gateway's log. The sensor and the smoke alarm follow in their own sections below.

| Check | Result |
|---|---|
| Login on the Study Mac | Worked after a retry. The first entry saved "Western America Data Center" as the data center, so the Gateway's login now asks again until the answer is one of the listed data centers. |
| `tuya-codes` for the lock | Matched the registry entry. No correction needed. |
| Capability checks | Confirmed with "Looks right". Readings and events show Available. |
| Keypad code unlock | Arrived as `tuya.event.unlock-password` (member 1). Lock time 14:58:27, received 15:00:14. |
| `unlock_temporary` | **Unverified.** The owner's code is reported as a password, so the temporary-code event was not seen. |
| Remote unlock, lock asleep | One attempt was reported "did not reach the lock, which may be asleep". |
| Remote unlock, keypad awake | One attempt was reported "The lock logged the command, then the unlock". Now Available. |
| Channel text for Tuya readings and events | Had a doubled full stop ("unlock password: 1.. Unlocked by password."). Fixed to one. |

## The third device: smoke detector

Paired with the Smart Life app and read on 20 November 2026.

| Item | Value |
|---|---|
| Name in Smart Life | Smoke Detector |
| Tuya category | `ywbj` (smoke alarm) |
| Model | not given by Tuya |
| Power | Battery; it reports only when it wakes |

Standard instruction set:

| Code | Meaning | Type | Access |
|---|---|---|---|
| `smoke_sensor_status` | `alarm` or `normal` | Enum | read |
| `smoke_sensor_value` | Smoke level | Integer 0 to 100, scale 1 | read |
| `battery_state` | `low`, `middle`, `high` | Enum | read |
| `battery_percentage` | Battery % | Integer, scale 0 | read |
| `muffling` | Mute the sounding alarm | Boolean | read and **write**: the only command |

Reading at the time: normal, smoke 0, battery high and 100 %.

- **There is no test command.** The thing model lists `test` and `fault` as report-only, and the report log refuses those codes. So Animates cannot run the alarm's self-test; only the button on the device can.
- **Pressing the test button does not report an alarm.** It wakes the detector, which then reports its whole state within about two seconds (`smoke_sensor_status` normal, `smoke_sensor_value`, battery, `muffling` false). A test press therefore looks like a routine report, and only a real alarm sends `smoke_sensor_status` = `alarm`.
- **The mute is real, so it is sensitive.** `muffling` silences a real alarm. Migration 061 corrects the registry entry: the `self_checking` test command is gone, the mute starts Off, and the smoke level and battery percentage are readings.

## When a reading was taken (found in the live check, 20 November 2026)

The device list's `updateTime` (and `activeTime`, `createTime`) is when the device was **paired**, not when it last reported: for the sensor it still read 18 November 22:17 two days later, while the sensor had reported every few minutes since. It must not be used as a reading's time.

Two sources give the real time of each value:

- `GET /v2.0/cloud/thing/{id}/report-logs` with standard codes (`codes=va_humidity,va_temperature`, sorted query): each report with its `event_time`. The newest entry for a code is when that value was reported (here 14:51, then 14:25, 14:13 before it).
- `GET /v2.0/cloud/thing/{id}/shadow/properties`: each property's latest value with its `time`, but under the thing-model codes (`temp_current`, `humidity_value`), not the standard ones.

The report log uses the standard codes the registry already maps, so it fits the one-vocabulary rule. The report log refuses thing-model codes ("Parameter error").

## Live check of the sensor and the smoke alarm

Run on the owner's own devices on 20 November 2026. Production ran the follow-ups (pull requests 94 and 95), migration 061 was applied, and the Study Mac ran Gateway 0.2.2. No Access ID, secret, local key or device id appears in this record.

| Check | Result |
|---|---|
| Sensor login ("Humidity sensor", wsdcg TH08CBU) | Reused the Front door's Tuya project. |
| `tuya-codes` for the sensor | Matched the registry entry. No correction needed. |
| Sensor reading time | After the Gateway update, readings arrive with their real time from the report log: reported 18:19, received 18:35, shown as minutes old. Before the fix they carried the pairing time from 18 November. |
| Sensor capability checks | Confirmed. Now Available. |
| `tuya-codes` for the smoke alarm ("Smokey", ywbj) | Codes match migration 061. |
| Smoke alarm state | Normal, smoke level 0.0, battery high and 100 %. The mute shows Off, as a sensitive control. |
| Smoke alarm old reading | Its last report was at 14:37, when its test button woke it, so its card correctly says "old reading". The test button sends no alarm event, only a wake-up report. |
| Smoke alarm mute | **Not run.** It only acts on a sounding alarm, and the owner will not create smoke. |
| Member numbers | No registry entry holds one. They appear only in the World's observations. |
| Login in logs, cards or output | None. The Gateway log holds no Access ID, secret or device id, and the device cards and the MCP output show none. |

Still open, not blocking:

- `unlock_temporary` stays unverified, because the owner's keypad code is reported as a password.
- Every gateway device's card shows "Not connected" and asks "Looks right" again. This moved to the story Tidy device cards in `docs/epics/devices-and-bodies.md`.
