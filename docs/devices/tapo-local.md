# Tapo local: what was read, and what the live check must confirm

Facts for the story "Tapo plugs and lights through the gateway" in the Devices and Bodies epic. Written on 21 November 2026 from python-kasa's published documentation and source (read from the installed 0.12.0 package), with no Tapo account or device. A fact read from a source says where. A fact not yet read from a real unit is marked "not yet verified". Task 6.4 replaces each of those with what the owner's devices report. No login, address or device id is recorded here.

## The library

| Item | Value | Read from |
|---|---|---|
| Library | python-kasa | [python-kasa on PyPI](https://pypi.org/project/python-kasa/0.12.0/) |
| Version to pin | `0.12.*` (0.12.0 installed and imported on 21 November 2026) | `pip install --target` run for task 1.2 |
| Python it needs | 3.11 or later (`Requires-Python: <4.0,>=3.11`) | The package's `METADATA` |
| Speaks | The Tapo local protocol for plugs and bulbs, with the Tapo account's email and password | [Supported devices](https://python-kasa.readthedocs.io/en/stable/SUPPORTED.html): "All Tapo devices require authentication" |
| Third-party setting | Some firmware does not authenticate until "Third-Party Compatibility" is on in the Tapo app (the page says this for cameras; the setup steps give it for every Tapo device, and the live check confirms whether a plug or bulb needs it) | Same page |
| Known hazard | A new encryption type, `TPAP`, has been reported on some newer firmware and is not supported | [Home Assistant community thread](https://community.home-assistant.io/t/tapo-device-problems-after-firmware-update/973880) |

## The two devices

| Device | On python-kasa's supported list | Read from |
|---|---|---|
| Tapo L530E colour bulb | Yes. Listed: hardware 2.0 (US) firmware 1.1.0, among others (3.0 EU, 2.0 TW) | Supported devices page, Bulbs |
| Tapo P105 plug | Yes. Listed: hardware 1.0 (US) firmware 1.2.5 | Supported devices page, Tapo plugs |

The owner's own units' hardware and firmware are recorded in the live check (6.4). Not yet verified for the owner's units.

## State fields

The library reads a Tapo device's own "device info" (`dev.sys_info` after `update()`). The names the registry uses:

| State_Field | Meaning | Read from | On a real unit |
|---|---|---|---|
| `device_on` | On or off (true or false) | `smart/smartdevice.py`, `is_on` | not yet verified |
| `brightness` | 1 to 100 percent | `smart/modules/brightness.py`; the library refuses values outside 0 to 100, and a Tapo bulb takes 1 to 100 | not yet verified |
| `color_temp` | White temperature in kelvin. 0 means the bulb is in colour mode | `smart/modules/colortemperature.py`, `smart/modules/color.py` | not yet verified |
| `hue` | 0 to 360 degrees | `smart/modules/color.py`, `set_hsv` refuses anything else | not yet verified |
| `saturation` | 0 to 100 percent | `smart/modules/color.py`, `set_hsv` refuses anything else | not yet verified |

The P105 is expected to report `device_on` only (it reports no power use). Not yet verified.

## Ranges

- **White temperature:** 2500 to 6500 K. The library reads the bulb's own `color_temp_range` and falls back to `[2500, 6500]` when the bulb reports none (`DEFAULT_TEMP_RANGE` in `smart/modules/colortemperature.py`). The registry uses 2500 to 6500, step 100. Not yet verified on the owner's L530E.
- **Brightness:** 1 to 100.
- **Hue and saturation:** 0 to 360 and 0 to 100.

## Does a device that is off accept a brightness or colour change?

Not yet verified. The library sends each as a `set_device_info` call with only the named fields, and says nothing about a light that is off. The registry's set controls therefore also send `device_on: true`, so a brightness request is never a silent change to a light that is off (design decision 3). The live check records what the bulb does.

One wire detail: the library's colour call (`set_hsv`) sends `color_temp: 0` with `hue` and `saturation`, because "if set, color_temp takes precedence over hue and saturation" (`smart/modules/color.py`). The registry's set-colour template therefore names `color_temp: 0` itself (migration 068), so the Gateway sends exactly the template's fields and adds nothing of its own, and it reads back the same fields.

## What the account needs

The library takes the Tapo account's email and password as a `Credentials(username, password)` and the device's address. It finds the device's encryption itself with `Discover.discover_single(host, credentials=...)` and returns a device after one `update()`. Nothing calls a TP-Link cloud service for a read or a command in the Gateway driver. Whether the library itself contacts the cloud while authenticating a device is not yet verified; the live check (6.7) watches the network for it.

## Python 3.11 on the cottage iMac

The cottage iMac runs macOS 11. Its system Python is older than 3.11, so the Gateway there needs a newer Python. Steps (not yet run on the iMac):

1. Install Python 3.11 or later from [python.org](https://www.python.org/downloads/macos/) (the macOS installer). Homebrew builds it from source on macOS 11 and takes much longer.
2. In a new Terminal window, run `python3.11 --version` and see 3.11 or later.
3. Point the Gateway's service at it. The service file `~/Library/LaunchAgents/world.animates.gateway.plist` names the Python it starts (`ProgramArguments`, first string). Either run the Gateway's install line again from a terminal where `python3` is the new Python (Reconnect writes the file again), or change that first string to the new `python3.11` path and run `launchctl bootout gui/$(id -u)/world.animates.gateway` then `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/world.animates.gateway.plist`.
4. Run `python3.11 ~/.animates-gateway/animates_gateway.py tools --offer` to put python-kasa into `~/.animates-gateway/lib`.

Until then the Gateway keeps running for cameras and Tuya devices, and each Tapo device's card says Python 3.11 or later is needed.

## `pip --target` and the Gateway's import (task 1.2)

Run on 21 November 2026 on Python 3.12.x (Linux, aarch64), because the build machine's `python3` is 3.9:

- `python3.12 -m pip install --target <folder> 'python-kasa==0.12.*'` succeeded and put `kasa`, `aiohttp`, `cryptography` and the rest in the folder.
- With that folder first on `sys.path`, `import kasa` succeeded and `python-kasa` reported version 0.12.0.
- The Gateway program on Python 3.9 starts with no Tapo code and no library (its current behaviour). The same is proved again by the Gateway tests in task 4.5.
- `pip --target` installs compiled packages (`cryptography`, `cffi`) for the Python that ran it. A folder installed with one Python is not valid for another. The offer in `tools` therefore runs pip with the same Python that runs the Gateway. If the owner later changes Python, run `tools --offer` again.

## Where each Gateway function came from (task 1.3)

| Function | Latest form in | Changed by `…059` to `…066`? |
|---|---|---|
| `catalog.check_gateway_ways()` | `…057_tuya_cloud_gateway.sql` (the first form is in `…031`) | No. `…059` only mentions it in a comment. |
| `app.list_gateway_devices(bytea)` | `…057_tuya_cloud_gateway.sql` (first form in `…033`) | No. |
| `catalog.check_action_entries()` | `…059_general_actions.sql`, `…060_action_setting_step.sql` | `…060` changed it. |
| `catalog.check_verb_entries()` | `…066_capability_verbs.sql` | n/a |

## What the existing Gateway code does (task 1.4)

- `GatewayService.mergeDevice` (`apps/api/src/gateways.ts`) reads each feature's kind from the protocol row (`featureKind`), so `state:*` is a reading from the row alone. It **does** name `command:` and `operation:` in code to decide which action features are Controls, so a `set:` feature needs adding there (task 3.1).
- `checks` accepts a capability that is `checkable` or a Control. A `set:` capability is neither today, so it is refused until 3.1.
- `observe` accepts an Observation only for a `checkable` capability, and passes the body through `controllers.observeFor` unchanged, so a `fact.answersAction` already goes through.
- `app.list_gateway_devices` returns `model.capability_definitions` whole (the jsonb column), so the `tapo` and `action` keys reach the Gateway with no change.
- The Gateway program has `claim_pass`, `_claim_one`, `make_reporter`, `post_checks`, `sync_drivers`, `cmd_login`, `cmd_tools`, `add_to_secrets` and `tuya_project_to_reuse`; task 4 changes them as the design says.

## Live check results

From task 6, on the owner's own devices and network.

### P105 "Sparky", 21 November 2026 (Study Mac, gateway 0.3.1, python-kasa 0.12.0 on Python 3.14)

- **Model:** P105, hardware 1.0, firmware 1.4.0 Build 250901 Rel.175625.
- **`pip install --target ~/.animates-gateway/lib "python-kasa>=0.12,<0.13"`** worked on Homebrew's Python 3.14, which is marked externally managed: `--target` installs are allowed.
- **First connection failed with TPAP.** The plug answered on port 80, but python-kasa refused it: `UnsupportedDeviceError … SMART.TAPOPLUG with encrypt_scheme … encrypt_type='TPAP', lv=2`. Newer Tapo firmware uses TPAP, which python-kasa 0.12.0 does not speak yet (python-kasa issue 1590). Turning on **Me → Third-Party Services → Third-Party Compatibility** in the Tapo app switched the plug back to the scheme python-kasa speaks, and it connected at once.
- **The Gateway's message for this was wrong.** It reported "The device did not answer. A firmware update or a changed address are the usual causes." The device did answer. An `UnsupportedDeviceError` naming TPAP should say to turn on Third-Party Compatibility.
- **State fields in its reply:** `device_on` (the one the registry maps), plus `auto_off_remain_time`, `auto_off_status`, `default_states`, `on_time`, `signal_level`, `rssi`, and identifying fields: `device_id`, `mac`, `ip`, `ssid`, `latitude`, `longitude`, `nickname`. The identifying fields must never leave the Gateway; the driver sends only mapped fields.
- **First reading:** "Power is on", sent at 13:27.

### L530E "Lumi", 23 November 2026 (Yamanakako iMac, python-kasa 0.12.0 on Python 3.12.10)

- **Setup on the iMac:** `tools --offer`, `update` and `login Lumi`, run by the owner. The iMac had no Tapo device before, so the account was entered, not reused. Python 3.12.10 from python.org was already there, so the Python steps above were not needed.
- **Model:** L530, hardware 2.0, firmware 1.4.4 Build 260716 Rel.091150, type `SMART.TAPOBULB`. `color_temp_range` reported as `[2500, 6500]`, matching the registry.
- **TPAP again, and the new message was right.** The first read at 16:10 failed with "This device uses an encryption the gateway can't speak yet. In the Tapo app, turn on … Third-Party Compatibility" (the follow-up fix, task 7.2). Third-Party Compatibility was already on; the owner turned it off and on, and at the Gateway's next try (16:16, after its back-off) the bulb connected.
- **State fields in its reply:** the five the registry maps, `device_on`, `brightness`, `color_temp`, `hue`, `saturation`, all present. Also `auto_biorhythm_light_enable`, `auto_biorhythm_light_id`, `default_states` (what it does after a power cut: `always_on` with its last state), `dynamic_light_effect_enable`, `dynamic_light_effect_id`, `overheated`, `color_temp_range`, `signal_level`, `rssi`, `time_diff`, `lang`, `region`, `avatar`, `specs`, `has_set_location_info`, and identifying fields: `device_id`, `fw_id`, `hw_id`, `oem_id`, `mac`, `ip`, `ssid`, `latitude`, `longitude`, `nickname`. The identifying fields never leave the Gateway; the driver sends only mapped fields.
- **`color_temp` 0 means colour mode.** In colour mode the bulb reports `color_temp: 0`, and the Gateway sends it as "White temperature 0 K". True, but it reads like a fault; "colour mode" would say it better. (Gateway 0.5.4 says "White temperature off: the light is in colour mode", and still sends the value 0.)
- **First reading (16:16):** power on, brightness 100 %, hue 300°, saturation 100 %, white temperature 0 K. The bulb was pink, as the owner saw.
- **Try it, each "The device's fresh reading shows the change":** brightness 50 % (16:18), colour hue 120° (16:18), white 2700 K (16:19), off (16:19), on (16:20), off and on again (16:20).
- **One "on" that sent "off".** At 16:19:47 the owner meant to turn the bulb on, but the command sent was off; the bulb stayed off and the result said "Worked", truthfully, because off was what was sent. The Try it form opens with Power at its default, on, so off was most likely still selected or picked by mistake. The result names no value, so the mix-up was not visible; "Worked: Power off" would have shown it.
- **A change in the Tapo app** (colour to hue 240°, about 16:24) was read and sent at 16:24:36. Only power is a trigger, so a colour change is a Reading and reaches no Mate, as designed. Turning the bulb off and on in the app reached the World and the Channel (16:36:40 off, 16:37:40 on), once each state was left for longer than the read interval.
- **The read interval hides a quick switch.** The Gateway reads every `readSeconds` (60) and sends only what changed. An off and on in the app within one interval was never seen, because both reads found it on. This is an accepted limit of reading on a schedule, not a fault to fix.
- **The log is clean:** no email address and no address on the cottage network anywhere in the iMac's `gateway.log` after the bulb's tests, so the log fix (task 7.1) holds.

