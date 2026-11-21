# Design Document

## Overview

The Home Gateway already reaches Wi-Fi cameras and, since Tuya devices through the Gateway, Tuya cloud devices, and it already claims and runs approved actions for its own devices. This story adds a third driver, for the Tapo local protocol, and one small addition to the way an action finishes: the fresh reading it takes after a command can answer the action that asked for it.

Nothing is written for one Tapo model in code. The driver deals in State_Fields and Set_Templates. The registry says what they mean.

## Architecture

What already exists, and is reused as it is:

| Part | Where | Used for |
|---|---|---|
| Gateways, pairing, token, one-device scope | `packages/postgres/migrations/1762100000031_gateways.sql`, `…032_gateway_device_scope.sql`, `packages/postgres/src/gateway-repository.ts`, `apps/api/src/gateways.ts` | A Tapo device is an ordinary `installed_device` with `gateway_id`. |
| `catalog.connection_protocol` and the registry check `catalog.check_gateway_ways()` | migration 31, latest form in `…057_tuya_cloud_gateway.sql` | `tapo-local` is a third row; the check is extended. |
| Device list, checks, observations | `GatewayService` in `apps/api/src/gateways.ts` (`devices`, `checks`, `observe`, `mergeDevice`, `claim`, `finish`) | Readings, checks, claims and results. |
| The Gateway program: drivers, outbox, login files, `sync_drivers`, `login`, `status`, `update`, `tools`, `claim_pass`, `_claim_one`, `make_reporter`, `post_checks` | `packages/gateway/animates_gateway.py` | A new driver class beside `RtspOnvifDriver` and `TuyaCloudDriver`. |
| Device actions: `app.action_record`, `app.bounded_command`, `app.try_device_action`, `app.propose_device_action`, `app.claim_device_action`, `app.finish_device_action`, `app.record_action_result` | migrations 19 to 42, `…057`, `…059_general_actions.sql` | The approval, claim, result and link path. Not changed. |
| The Action_Entry (`action` on a physical action definition) with `settings` of type `number` (with `min`, `max`, `step`, `default`) or `choice`, and the check `catalog.check_action_entries()` | `…059_general_actions.sql`, `…060_action_setting_step.sql` | Each Tapo control's label, settings and result. |
| `app.action_command(definition, requested)` | `…059_general_actions.sql` | Turns the Mate's settings into the stored command `{"action": <do>, <setting>: <value>, …}`. Not changed. |
| The Control_Switch: `app.provider_capability.owner_enabled`, `app.set_capability_switch`, and the `sensitive` key on a definition | `…057_tuya_cloud_gateway.sql` | On or Off per control. Not changed. |
| Result observations: `fact.answersAction`, `app.record_action_result`, `linkActionResult` in `apps/api/src/channel-work.ts` | V2 Mates choose to move | A reading after a command answers it. Not changed. |
| Failed-check reasons `login` and `unreachable`, and a pass or fail marking a capability directly | Tidy device cards (`…063_apply_device_checks.sql`, `apps/api/src/controllers.ts`) | The card says what is true. Not changed. |
| Verbs on capabilities, `catalog.check_verb_entries()` | `…066_capability_verbs.sql` | Each Tapo capability carries `switches` or `measures`. |
| Gateway program version, the `update` command, and `apps/api/src/gateway-version.ts` | `packages/gateway/program-version.txt` | Raised so a Gateway without `tapo-local` is told to update. |
| The Gateway's `tools` command and its `missing_tools` list | `animates_gateway.py` (`TOOLS`, `cmd_tools`) | Gains the Tapo_Library as an optional program. |
| Python tests with a fake HTTP and clock | `packages/gateway/test_animates_gateway.py`, run by `npm run test:gateway` | The driver's tests inject a fake Tapo_Library the same way. |

What is new:

- A `tapo-local` protocol row, and a Python driver for it (`TapoLocalDriver`).
- Pattern features `state:*` and `set:*` in the registry check, a `tapo` key on a capability definition (the Set_Template), and a check of it.
- Two registry models, `tapo-l530e` and `tapo-p105`.
- The Gateway passes the Claimed action's id to its driver, so a driver can name the action a reading answers.
- A way for the Gateway to find and use the Tapo_Library, and an install offer for it.
- A `docs/devices/tapo-local.md` record of the live check.
- A card section for the Tapo owner steps and the "does not answer" note.

Nothing in the approval path, the Control_Switch, the claim and result routes, or the database tables changes.

## Components and Interfaces

### The Tapo local protocol, and the library

The Gateway is a single Python file with only the standard library, installed by one `curl` line. Tapo's local protocol is encrypted (a handshake keyed from the account's login, then an AES-encrypted session) and Python's standard library has no AES. Writing it by hand would be a copy of work the open-source libraries already do and keep current when a firmware update changes the handshake, so the Gateway uses a library.

**Decision: python-kasa.** It is the maintained open-source library that Home Assistant's TP-Link integration uses, it speaks the Tapo local protocol for plugs and bulbs, it needs the account's email and password for devices that ask for them, and it is asynchronous. Its documentation lists Tapo plugs and bulbs and notes that some firmware needs Third_Party_Compatibility turned on ([python-kasa supported devices](https://python-kasa.readthedocs.io/en/stable/SUPPORTED.html)). The owner confirmed it, pinned to 0.12.x. Its supported list names the L530E (hardware 2.0 US among others) and the P105 (hardware 1.0 US, firmware 1.2.5). Task 1.1 records that, with the exact version and where each fact was read. If it finds either device is not on the list, it stops and reports.

**Python version.** python-kasa 0.12.0 needs Python 3.11 or later ([PyPI](https://pypi.org/project/python-kasa/0.12.0/)). The Gateway runs on Python 3.9 or later, and a Gateway computer may have an older system Python (macOS 11's is older than 3.11). So the Gateway checks `sys.version_info` before it imports the library. On an older Python it does not import it, and each Tapo device's check fails with one message that says Python 3.11 or later is needed and how to install it on that computer (on a Mac, the python.org installer or Homebrew's `python@3.11`, and then the Gateway's service is pointed at it; task 1.1 records the exact steps for macOS 11). The failure has the reason `unreachable`, so no capability's status changes. Cameras and Tuya devices run as before, and the Gateway still starts on 3.9.

How the Gateway uses it:

- **Lazy import.** The driver imports the Tapo_Library only when a Tapo device is set up. A Gateway with no Tapo device never loads it and needs nothing new installed (Requirement 7.5).
- **Where it is installed.** In a folder of its own, `~/.animates-gateway/lib`, put on `sys.path` by the driver. The `tools --offer` step and a new `tools --install-tapo` offer run `python3 -m pip install --target ~/.animates-gateway/lib python-kasa`, with the version pinned in the Gateway program, and say what they are doing. A pinned version means a library update never changes the Gateway by itself. Task 1.1 confirms that `pip --target` works on the owner's computer (it does not on a system that refuses all installs); if it does not, the fallback is a virtual environment in `~/.animates-gateway/venv` that the service starts with, and that is a decision for the owner before the build goes further.
- **Sync and async.** The Gateway's drivers are threads. The driver owns one `asyncio` event loop in its own thread and calls the library's coroutines with `run_coroutine_threadsafe(...).result(timeout)`, so every call has a time limit.
- **One seam for tests.** The driver takes a `connect(address, email, password)` function, which returns an object with `update()`, a `state()` method that returns a dict of State_Fields, and `set(fields)`. The real function wraps the library; the tests pass a fake. The library itself is touched in one small function, and everything else is testable with no network and no library.

A Tapo device's State_Fields are the keys of its reply to a read, which the Tapo app and the open-source libraries call device info, such as `device_on`, `brightness`, `color_temp`, `hue` and `saturation`. Task 1.1 records the exact names the library gives for the L530E and P105 and the registry uses those, so a library rename is a registry correction and not a code change. The names below are the likely ones and are not yet verified.

### The registry

A new row in `catalog.connection_protocol`:

```sql
INSERT INTO catalog.connection_protocol (slug, version, name, summary, features, connection_fields, settings) VALUES (
  'tapo-local', 1, 'Tapo (local network)', '…',
  $${ "state:*": {"kind": "reading", "label": "A field the device reports about itself"},
      "set:*":   {"kind": "action",  "label": "A change to one or more of the device's fields"} }$$,
  $${ "address":  {"label": "Device address on your network", "required": true},
      "email":    {"label": "Tapo account email", "required": true},
      "password": {"label": "Tapo account password", "required": true, "secret": true} }$$,
  $${ "readSeconds":     {"label": "Seconds between reads", "unit": "seconds", "min": 15, "max": 3600, "default": 60},
      "routineMinutes":  {"label": "Minutes between routine readings", "unit": "minutes", "min": 15, "max": 1440, "default": 120},
      "settleSeconds":   {"label": "Seconds to wait before reading after a command", "unit": "seconds", "min": 1, "max": 10, "default": 2},
      "minGapMillis":    {"label": "Shortest time between calls to one device", "unit": "milliseconds", "min": 200, "max": 5000, "default": 500} }$$);
```

It holds no household value (Requirement 1.1). A feature ending in `:*` is a pattern, as the Tuya protocol's are: a way may map `state:device_on` or `set:brightness`, and the part after the colon is a State_Field, or a name for the control. The existing pattern rule in `catalog.check_gateway_ways()` already accepts any name that begins with a pattern's prefix and takes the pattern's kind. This story adds two more patterns to the same rule and nothing to its structure.

**A capability definition** gains one optional key, `tapo`, on a physical action capability:

```json
{ "name": "tapo.action.set-brightness", "kind": "physical_action", "verbs": ["switches"],
  "summary": "Set how bright the light is, from 1 to 100 percent.",
  "action": { "label": "setting the light to {brightness} percent", "does": "Sets the brightness.",
              "do": "tapo-set-brightness",
              "settings": { "brightness": { "type": "number", "label": "Brightness", "unit": "percent",
                                            "min": 1, "max": 100, "step": 1, "default": 50 } },
              "returns": "reading", "within": 10 },
  "tapo": { "fields": { "device_on": true, "brightness": "{brightness}" }, "answer": "brightness" } }
```

`tapo` is the Set_Template. `fields` gives each State_Field the control sets, each with a fixed value or `"{setting}"` naming one of the entry's settings. `answer` names the one State_Field whose reading answers the action (the database stores JSON objects with their keys reordered, so the answering field is named and not taken from position). `action.do` is the verb stored in the command and `action.settings` are checked by the database as for any action (`app.action_command`), so a Mate's proposal arrives as `{"action": "tapo-set-brightness", "brightness": 40}`. The Gateway reads the template from the definitions the device list already carries (see Gateway API) and fills it from the command. The command never carries a State_Field name, so a proposal cannot ask for a field the registry did not map.

**The registry check** is extended, as a copy of its latest form with these additions only (the work of `catalog.check_gateway_ways()` for `tapo-local`):

- A `state:*` feature must map a `read` capability. A `set:*` feature must map a `physical_action` capability with an `action` and a `tapo` template.
- Each `{name}` in `fields` must name a setting of the same capability's entry, and each setting must appear in `fields` (Requirement 2.3). `fields` must be a non-empty object whose values are strings, numbers or booleans. `answer` must be one of its keys, and the way must map that State_Field to a read capability.
- Two models may not give the same capability name different templates (Requirement 2.4), the same rule as for Tuya's `command`.
- `sensitive` is allowed as it is for Tuya.

`catalog.check_action_entries()` is not touched: a Tapo control's `action` is an ordinary Action_Entry.

**The two models:**

| Model | Reads (State_Field → capability) | Controls (capability: settings → fields set) |
|---|---|---|
| `tapo-l530e` | `device_on` → `tapo.reading.power`; `brightness` → `tapo.reading.brightness`; `color_temp` → `tapo.reading.white-temperature`; `hue` → `tapo.reading.hue`; `saturation` → `tapo.reading.saturation` | `tapo.action.switch`: `power` choice on or off → `device_on`. `tapo.action.set-brightness`: `brightness` 1 to 100 → `device_on` true, `brightness`. `tapo.action.set-white-temperature`: `kelvin` 2500 to 6500, step 100 → `device_on` true, `color_temp`. `tapo.action.set-colour`: `hue` 0 to 360, `saturation` 0 to 100 → `device_on` true, `hue`, `saturation`, `color_temp` 0. |
| `tapo-p105` | `device_on` → `tapo.reading.power` | `tapo.action.switch` (the same template as the bulb's, marked `sensitive`, so it starts Off) |

Notes on the table, each checked in task 1.1 and corrected from the live check:

- A light that is off and is asked for a brightness would otherwise change a setting nobody sees, so the set controls also turn it on (`device_on: true`). The Action_Label says so ("turning the light on at {brightness} percent"). This is a decision (see Decisions).
- Brightness, hue and saturation are readings of one device state, so a Mate sees the colour as two numbers. The reading's summary words say the colour in plain terms ("hue 120, saturation 80") and the card shows the numbers. A named colour ("warm white", "blue") is not mapped in this story.
- The colour template names `color_temp` 0 because the bulb takes a colour only when no white temperature is set (python-kasa sends `color_temp` 0 with a colour for the same reason). It is in the template, not added by the Gateway, so the Gateway sends exactly the template's fields (Requirement 5.3) and a control never changes a field its template does not name (Requirement 6.2). The read back after the command checks `color_temp` 0 with the rest.
- Setting the colour on a bulb that was in white mode changes its mode. A white temperature set on a coloured bulb does the same. This is the device's own behaviour and is not tracked by the Gateway. The reading after the command shows which field is current, and a field the device does not give in the new mode is simply absent from that reading, so the Gateway sends nothing for it (Requirement 3.7).
- The white temperature range is the Tapo library's range for the L530E; task 1.1 confirms it and the entry uses it.
- `kind` for the controls and readings carries the Verbs `switches` for controls and `measures` for readings. The existing verb list has both.
- `tapo.action.switch` has `returns: "reading"` with `within: 10`. Every control does, so the proposing Mate is told the fresh state once.
- A plug entered under the bulb's model shows each field it does not report as failed with "this device does not report that" (Requirement 4.4). A bulb entered under the plug's model passes, and simply has no brightness or colour capabilities.
- Triggers: `tapo.reading.power` gets an event trigger "turned on or off", so a Mate wakes when the owner switches a light by hand (Requirement 3.5). The other readings have none. Thresholds are the owner's to add.

**Nothing in the registry says which approval a control follows.** Approval is the existing rule (Requirement 5.2).

**The Control_Switch.** The bulb's four controls are not sensitive, so they start On. The P105's `tapo.action.switch` is marked `sensitive`, so it starts Off (Requirement 6.6). The bulb and the plug share the capability name `tapo.action.switch` and the same template, and differ only in `sensitive`. The registry check compares templates and not `sensitive` (Requirement 2.4), and the Control_Switch is set per device when its capability row is first created, so one name can start On for a bulb and Off for a plug. The epic line says "Ask or Auto per capability"; Tuya devices through the Gateway replaced a per-capability Ask or Auto with the existing approval rules and an On or Off switch, and this story follows that (see Decisions).

### Gateway API

The routes are the ones Tuya added: `POST /api/gateway/devices/:deviceId/actions/claim` and `POST /api/gateway/devices/:deviceId/actions/:actionId/result`. Changes in `apps/api/src/gateways.ts`:

- `mergeDevice` matches `state:*` and `set:*` the way it matches `status:*` and `command:*` today. The lookup is already by pattern prefix; the new prefixes are read from the protocol row, so this is no new code if the existing matcher is written from the row, and a small change if it names `status:` and `command:` in code. Task 3.1 reads it first.
- `checks` accepts a `set:` capability, as it accepts a Tuya control: it stores the check text, marks a failure Unavailable, and leaves a pass as it is (Requirement 4.3).
- `observe` accepts an observation for a read capability with `fact.answersAction`, which it passes through unchanged. The linking happens in `linkActionResult` already (Requirement 5.8). Task 3.1 confirms with a test that a Gateway's Observation with `answersAction` reaches that function.
- The device list's definitions (added to `app.list_gateway_devices` by Tuya) carry each control's `tapo` template and `action` entry, so the Gateway needs no second call.
- The device list never carries a login. `address`, `email` and `password` are Connection_Fields asked for on the Gateway's computer. The list says `secret: true` for the password and no value for any of the three.

### The Gateway program

`packages/gateway/animates_gateway.py` keeps its structure. The new code:

- **`TapoLocalDriver`**, registered in `DRIVERS` as `("tapo-local", 1)`, filling the existing contract: `check()`, `start()`, `stop()`, `has_controls`, `reach_reason(result)`, and `run_action(command, action_id)`.
- **The action id.** `_claim_one` today calls `driver.run_action(command)`. It becomes `driver.run_action(command, action["actionId"])`, and `TuyaCloudDriver.run_action` and any other driver gain an ignored second argument with a default. Tuya behaves as it does now.
- **One call at a time per device.** Each device has a lock and a minimum gap between calls (`minGapMillis`), and a read, a check and a command all take the same lock, so a command never runs in the middle of a read (Requirement 3.9). Different devices run side by side.
- **Reading.** A thread reads each mapped State_Field every `readSeconds`: one `update()` call per device, one Observation per changed field, with `source_time` the time of the read and `details` saying the device gives no time of its own (Requirements 3.1 to 3.4). A value that has not changed is sent only at the routine interval. A field the device did not report is not sent (Requirement 3.7). The first read after a start sends every field, so a restart is not mistaken for a change. A gateway restart repeats the last state once, which is the same as the routine interval and is accepted.
- **Offline.** An error that is a timeout or a refused connection is `unreachable`. The thread waits a growing interval (one read interval, doubling, up to 15 minutes) and keeps trying (Requirement 3.8). A refusal of the account is `login`. A missing library is a failed check with the install line (Requirement 4.7), logged once an hour.
- **Checks.** A read passes when its State_Field was in the reply. A control passes when every State_Field in its template is in the reply, and no command is sent (Requirement 4.2). A device that never answered reports `unreachable` for every capability, which Tidy device cards already treats as "changes nothing". `reach_reason` returns `login` or `unreachable` as for Tuya.
- **"Does not answer" on the card.** The Gateway reports the failed check with reason `unreachable`. The card shows "does not answer" with the firmware note only when the device has a passing check on record (Requirement 4.6). This is a read of data the card already has (`status` and `checkedAt` of the capabilities), in `Gateways.tsx` and `MakerPages.tsx`.
- **Actions on their own thread.** An action can take most of a minute (connect, send, settle, read), so `claim_pass` runs a driver's claim on a thread of its own per device (`background_actions`), one at a time per device, and never holds up another device's claim. A timeout or connection error during or after the send is reported `uncertain` (the command may have reached the device) and the command is never sent again; only a failure before the send (connect, the limits check) is `not_sent`.
- **Stopping.** `stop()` disconnects the library device on the driver's loop, stops and closes the loop, and sets a stopped flag so a step already on its way cannot open a new connection.
- **Running actions.** The existing `claim_loop` runs for any running driver with `has_controls`. On a claim, `run_action(command, action_id)`:
  1. Finds the device's control whose `action.do` equals `command["action"]`. No control, or a command with any key other than `action` and the entry's setting names, is refused and reported `not_sent` ("the gateway refused it: that is not a command the registry maps to this device").
  2. Checks each setting against the entry (type, `min`, `max`, `step`, `choices`) again, and refuses one outside it (Requirements 5.3, 5.12). The database has checked it already; this is the second line.
  3. Builds the fields from the template's `fields`, replacing each `{name}` with the setting's value, and sends exactly those fields in one call.
  4. Waits `settleSeconds`, reads the device once, and compares each field the command set with the reading (an equal number, string or boolean). A reading that has every field at its asked-for value is `successful`; one that differs or cannot be read is `inconclusive`; a refusal from the device is `not_sent` with its reason; a device that did not answer is `inconclusive` with "the device did not answer" (Requirements 5.5 to 5.7).
  5. When the control returns a reading and the Fresh_Reading was read, sends one Observation with `fact.answersAction` set, ahead of the result report, so the proposing Mate is woken once with the state (Requirement 5.8). It is the reading of the template's `answer` field, and its summary also gives the other fields the command set. It is sent even when its value did not change, because the answer is what the action asked about. The other fields reach the World as ordinary Readings on the next read.
  6. Returns `{sent, outcome, response}` as the Tuya driver does. The existing claim file, written before sending, is what stops a restart sending twice (Requirement 5.9).
- **Brightness rounding.** A device may store a requested value a little differently (for example a white temperature rounded to its nearest step). A numeric field is equal when it differs by at most 1. This is a shortcut: it is a fixed tolerance, and a model whose rounding is wider needs a `tolerance` key on its template, to be added when a unit shows one.
- **`make_reporter`** gains an optional `answers_action` argument that goes into `fact.answersAction`. The camera and Tuya drivers pass nothing, and are unchanged.
- **Login.** `login` asks for the three Connection_Fields. When another Tapo device already has a login, it offers to reuse that account's email and password and asks only for the Device_Address (Requirement 1.5), as `tuya_project_to_reuse` does for Tuya. The files are mode `0600` as now. `add_to_secrets` and `redact()` cover the email, password and address (a new rule beside the Tuya one: every `tapo-local` value that is not a choice from a list is private).
- **Tools.** `tools` lists the Tapo_Library as missing only when a Tapo device is assigned to this Gateway, and its offer installs it into `~/.animates-gateway/lib` (Requirement 7.5).
- **Version.** The program's version is raised and `program-version.txt` updated by the repository's own rule, so `status` and the Device_Card can say which Gateways need `update` for Tapo (Requirement 7.2, 7.3).

### Mission Control

In the existing World page and Device_Card (`apps/mission-control/src/MakerPages.tsx`, `Gateways.tsx`):

- **Tapo steps** on the card of a device with a `tapo-local` way: add the device in the Tapo app, turn on Third_Party_Compatibility, reserve its address in the router, turn off automatic firmware updates (Requirement 1.8).
- **"Does not answer"** note as above (Requirement 4.6).
- **Try it** for a Tapo control: the existing panel draws a field per setting from the entry (V2), so a slider-like number field for brightness and a choice for power need no change. Task 4.1 confirms with a component test.
- **Add a device model** form: the protocol choice offers `tapo-local`, and for a pattern feature lets the contributor type a State_Field and pick a capability; for a control it lets them write the settings and the Set_Template and mark it sensitive (Requirement 2.8). It sits beside the Tuya inputs; where the form already has a command box, the Set_Template is a second box shown for `tapo-local` only.
- **Gateway needs updating** (Requirement 7.2) uses the existing card text and update command.

### What a Mate is given

Nothing about Tapo is added to a Mate's prompt. A Mate's actions come from the entries (V2), its readings arrive as Observations with their summaries, and the Action_Label names what it asked for. The summary of a Reading says what the field is in words ("The light is on", "Brightness 40 percent", "White temperature 2700 K", "Colour hue 120, saturation 80"), written by the driver from the registry capability's summary and the unit.

## Data Models

One new migration, the next free number when it is built (068 at the time of writing, since 067 belongs to the story *Device cards at a glance*, `.kiro/specs/device-cards-at-a-glance/`; the number is checked against `origin/main` and every open branch before it is written). It has a `-- Down Migration` section and is described in `packages/postgres/MIGRATIONS.md` in the same commit. No existing migration is edited. No table, column or grant on a table is added, and no row-level security policy is created, changed or dropped.

The migration:

- Inserts the `tapo-local` row in `catalog.connection_protocol`.
- Replaces `catalog.check_gateway_ways()` as a copy of its latest form (`…057`) with the `tapo` template rules above and nothing else.
- Inserts the models `tapo-l530e` and `tapo-p105` with their capability definitions, verbs, triggers and `tapo-local` way reached by a Gateway.
- Its header comment lists, for each function it replaces, the migration its latest form came from.
- Its `-- Down Migration` removes both models, the protocol row, and puts the check function back as it was.

`app.list_gateway_devices` already carries the capability definitions (migration 057) and so already carries `tapo` and `action`. The first task confirms it carries them whole.

No Observation, action or capability row changes shape. A Tapo capability is a `provider_capability` row like any other; its first Observation of `answersAction` is linked by the existing function.

## Correctness Properties

### Property 1: Only registry-mapped fields are ever sent

For any command the Gateway runs, the fields it sends to the device are exactly the fields of the capability's Set_Template, filled from settings that lie inside the entry's limits. A command naming any other action, field or setting sends nothing.

**Validates: Requirements 5.3, 5.12, 1.9.**

Checked by a property test in `packages/gateway/test_animates_gateway.py` over generated commands against a fake device, which asserts that the fake only ever receives template fields.

### Property 2: A success is never claimed from the device's acceptance

For any command, the reported outcome is `successful` only when the Fresh_Reading shows each field the command set at its asked-for value. A device that accepts the command and then reports the old state, or does not answer, gives `inconclusive`, never `successful`.

**Validates: Requirements 5.5, 5.6.**

Checked by the Gateway tests with a fake device that accepts every command and changes nothing, one that changes it, and one that stops answering.

### Property 3: A Claimed action is never sent twice

For any action the Gateway has Claimed, a restart never sends its command again.

**Validates: Requirement 5.9.**

Checked by the Gateway test that already proves this for Tuya, extended to run for a Tapo driver, so both protocols share one path.

### Property 4: No login or address leaves the Gateway

For any Tapo device, nothing the Gateway sends to Animates or writes to its log contains the account email, the password or the Device_Address.

**Validates: Requirements 1.4, 8.5.**

Checked by a Gateway test that runs a driver with known values against fakes, and scans every outbox item, result and log line for them.

## Error Handling

| Situation | What happens |
|---|---|
| The Tapo_Library is not installed | Failed check with the install line, reason `unreachable`, so no capability's status changes; nothing else runs for that device. Other devices carry on. |
| Python older than 3.11 on the Gateway computer | The library is not imported. One failed check per Tapo device, reason `unreachable`, saying Python 3.11 or later is needed and how to install it. The Gateway keeps running for cameras and Tuya. |
| The account is refused | Failed check, reason `login`, with the Third_Party_Compatibility note. |
| The device does not answer | Failed check, reason `unreachable`; retries back off to 15 minutes; the card says it does not answer. |
| A command is refused by the device | `not_sent`, with the device's reason, redacted. |
| A command is taken but the state does not change | `inconclusive`; the capability stays as it was. |
| The Gateway restarts mid-action | The claim file exists with no result: reported `uncertain` and removed, never sent again. |
| The library raises an error nobody expected | The read or action fails with the redacted message cut to 200 characters; no thread dies. |

## Testing Strategy

- **Gateway program** (`npm run test:gateway`): the driver against a fake Tapo_Library: reading and change detection, routine interval, `unreachable` and backoff, login refused, Python older than 3.11 (one message, no library import, status unchanged), missing library, checks for reads and controls, running an action (success, no change, no answer, refusal, a command outside the template or limits), the answer Observation with `answersAction`, restart safety, the login and reuse of an account, and the redaction scan. Property tests 1 and 2 above.
- **Database** (`packages/postgres`): the registry check accepts the two models and refuses each bad entry; the models' capability definitions pass `catalog.check_action_entries()` and `catalog.check_verb_entries()`; the migration applies to a fresh database, and its Down section restores the earlier state; the existing tests pass unchanged.
- **API** (`apps/api`): a Gateway claims and finishes an action for an assigned Tapo device and is refused for an unassigned one; a result Observation with `answersAction` is linked; a check for a control does not make it Available; a Gateway that does not speak `tapo-local` is shown the update note.
- **Mission Control**: the Tapo steps and the "does not answer" note show only when they should; the Try it panel draws a Tapo control's settings; the model form accepts a Tapo model.
- **Live, by the owner**: the last group.

## Decisions, confirmed by the owner in review

1. **Library: python-kasa, pinned to 0.12.x**, installed into the Gateway's own `lib` folder with a pinned version, imported only when a Tapo device exists. The Gateway stays a single file with no new requirement for anyone who has no Tapo device.
2. **Approval: the existing rules and the On or Off Control_Switch, not a new Ask or Auto per capability.** The epic line says "Ask or Auto per capability". Tuya devices through the Gateway kept the existing approval after the owner's review, so this follows it. The epic line is reworded in the same pull request.
3. **Set controls turn the light on**, so "set brightness 40" is never a silent change to a light that is off.
4. **The bulb's controls start On. The P105's switch is a Sensitive_Control and starts Off**, because a plug switches whatever is plugged into it, which the system cannot know.
5. **Colour is hue and saturation numbers**, not named colours.
6. **The plug reports no power use.** The P110 as a reading is a later story.
7. **Migration number 068**, after 067 for Device cards at a glance, checked again when built.
