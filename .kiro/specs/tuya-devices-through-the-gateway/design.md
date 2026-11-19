# Design Document

## Overview

The Home Gateway already reaches Wi-Fi cameras for a World. This story adds a second driver to it, for Tuya's cloud API, and two things the camera never needed: running approved actions, and a per-capability setting for them.

## Architecture

What already exists, and is reused as it is:

| Part | Where | Used for |
|---|---|---|
| Gateways, pairing, token, one-device scope | `packages/postgres/migrations/1762100000031_gateways.sql`, `…032_gateway_device_scope.sql`, `packages/postgres/src/gateway-repository.ts`, `apps/api/src/gateways.ts` | A Tuya device is an ordinary `installed_device` with `gateway_id`. |
| `catalog.connection_protocol` and the registry check `catalog.check_gateway_ways()` | migration 31 | `tuya-cloud` is a second row; the check is extended. |
| Device list, checks, observations for a Gateway | `GatewayService` in `apps/api/src/gateways.ts` (`devices`, `checks`, `observe`, `mergeDevice`) | Readings and checks. |
| The Gateway program, its drivers, outbox, login files, `sync_drivers`, `login`, `status`, `update` | `packages/gateway/animates_gateway.py` | A new driver class beside `RtspOnvifDriver`. |
| Device actions: `app.action_record`, `app.bounded_command`, `app.try_device_action`, `app.propose_device_action`, `app.claim_device_action`, `app.finish_device_action`, and the controller handlers `claimAction` and `finishAction` | migrations 19, 20, 22, 24, 30, 35, 42; `apps/api/src/controllers.ts` | The approval, claim and result path for a Control. |
| Triggers on capabilities (`threshold`, `event`) | `evaluateTrigger` in `packages/application/src/channel.ts` | Readings that wake a Mate or the Channel. |
| Tuya models `tuya-temperature-humidity` and `tuya-door-lock` | migrations 5, 13, 16 (read capabilities `tuya.reading.temperature`, `tuya.reading.humidity`, `tuya.reading.lock-state` (which this story removes), and a `{"via":"cloud","protocol":"tuya"}` way that nothing uses) | Their ways become `tuya-cloud` ways reached by a Gateway. |

What is new:

- A `tuya-cloud` protocol row, and a Python driver for it (`TuyaCloudDriver`).
- Pattern features in the registry check, so one protocol can map any Status_Code or Command_Code.
- A Tuya smoke or fire alarm model, and Control capabilities on the lock and alarm.
- Gateway claim and result routes for action, and the database changes that let a Gateway use them.
- A per-capability on and off flag (`owner_enabled`) and where it is enforced.
- Reading age, shown on the Device_Card and in what a Mate is given.
- A card section for the Tuya owner steps, and the Control_Switch on the Device_Card.

Nothing is written for one Tuya model in code. The driver deals in Status_Codes and Command_Codes. The registry says what they mean.

## Components and Interfaces

### Tuya's cloud, as the driver uses it

Part of this was verified on 18 November 2026, read-only, against the owner's own Tuya cloud project, and is recorded in `docs/devices/tuya-cloud.md`. The rest follows Tuya's documentation ([signing requests](https://developer.tuya.com/en/docs/iot/new-singnature?id=Kbw0q34cs2e5g), [request structure](https://developer.tuya.com/en/docs/iot/api-request?id=Ka4a8uuo1j4t4)) and is marked below as not yet verified. The live check (task 7) confirms it, and the design follows what it finds.

- **Address (verified).** One per Data_Center. The owner's Japanese Smart Life account is served from Western America, `https://openapi.tuyaus.com`, so `us` is the field's default. The others are `https://openapi.tuyaeu.com`, `https://openapi.tuyacn.com`, `https://openapi.tuyain.com`, and the Singapore address. The choices are a list in the protocol row, so a new region is a registry change.
- **Sign-in (verified).** `GET /v1.0/token?grant_type=1`, signed with HMAC-SHA256 and sent with `client_id`, `sign`, `t`, `nonce` and `sign_method`. Business requests add the `access_token` header and put the token in the signed string. The token and its expiry stay in memory. The driver renews it a few minutes before it ends, and signs in again on a "token invalid" reply. Standard library only (`hmac`, `hashlib`, `urllib`), like the camera driver.
- **One vocabulary.** Tuya describes a device with two sets of codes. This story uses the **standard instruction set**, which Tuya documents for each category and which has the command route below. The thing-model codes (`temp_current`, `humidity_value`) are not used. A registry entry names standard codes only.
- **Device capability list (verified route).** `GET /v1.0/iot-03/devices/{id}/specification` gives each Status_Code and Command_Code with its type, scale and unit.
- **Readings (verified route).** `GET /v1.0/iot-03/devices/{id}/status` gives each Status_Code's value. A number arrives as an integer with a scale, so a reading is `value / 10^scale` in the stated unit: the sensor's `va_temperature` of 256 with scale 1 is 25.6 °C. This route carries no time, and where to read the time of the device's last report is **not yet verified**. The candidates are the thing-model properties route (`/v2.0/cloud/thing/{id}/shadow/properties`, which gives a time per property) and the device's own update time from `/v2.0/cloud/thing/device`. The driver tries them in that order, and if none gives a time, Requirement 4.4 applies. The live check settles which one the driver keeps.
- **The device list (verified).** `GET /v2.0/cloud/thing/device` lists the project's devices. Each entry also carries a local key, an address and a location. The driver reads only the id and name from it, and nothing else is stored, logged, sent to Animates or shown (Requirement 1.4).
- **Commands (route not yet verified).** `POST /v1.0/iot-03/devices/{id}/commands` with `{"commands":[{"code":…,"value":…}]}`. Tuya answers that it accepted the command. That is not evidence the device acted, which is why the driver reads the status again (Requirement 6.5).

The project has IoT Core, Authorization Token Management, Smart Home Basic Service, Smart Lock Open Service and Device Status Notification enabled. Its IoT Core trial is renewed in the console every few months and allows one data center.

Two limits are accepted and shown to the owner:

- **Battery devices report only when they wake.** Their value can be old. The age is always shown, and an old one is called old.
- **The lock gives events, not a state, and unlocks through its own API, only while awake.** The B509 reports no locked or unlocked state. It reports moments (an unlock by a method, an alarm, a doorbell press), and remote unlock goes through Tuya's door-lock API with a ticket step, not a plain command (`docs/devices/tuya-cloud.md`). A lock model with no remote unlock switched on is listed as events and battery only (Requirement 8.6).
- **Query parameters are signed in sorted order.** The signed path lists them sorted by name, or Tuya answers `1004 sign invalid`. The driver sorts them in one place, and a test covers it.
- **Private data.** The device list carries each device's local key, address and location. The driver keeps only the id and name. Nothing else from that list is stored, logged or sent. Member numbers and alarm history are household data: they appear only in the World's Observations, never in the registry (Requirement 4.13).

### API

New routes beside the existing Gateway ones. Each handler reuses the controller one (`claimAction`, `finishAction`) under the Gateway's scope, the way `checks` and `observe` do.

| Route | What it does |
|---|---|
| `POST /api/gateway/devices/:deviceId/actions/claim` | Claims the next approved action for that one assigned device, or returns none. |
| `POST /api/gateway/devices/:deviceId/actions/:actionId/result` | Reports how a claimed action went (sent, outcome, a short response with no login). |
| `PUT /api/worlds/:environmentId/devices/:providerId/capabilities/:capability/switch` (owner) | The Control_Switch: `enabled`. Calls `app.set_capability_switch`. |

Changes to existing code in `apps/api/src/gateways.ts`:

- `GatewayService` gains `claim` and `finish`, each calling `#device` with `action_claim` or `action_result`. The `#device` operation type lists them.
- `mergeDevice` matches pattern features. `features[feature]` is looked up exactly, then by pattern, for the `kind`. Control features are checkable for checks only: `checks` accepts a Control's capability, and `observe` still refuses it.
- `checks` for a Control does not make it Available. It stores the check text and, on failure, marks it Unavailable, and on success leaves its status as it is (Requirement 5.3). A read capability behaves as for a camera.
- `list_gateway_devices` gains the device model's capability definitions, so the Gateway can see each Control's `command`. The function is replaced with an added column and the same grants, in the new migration.
- The device list never carries a login. `deviceId` and `accessSecret` are Connection_Fields, so they are asked for on the Gateway's computer and never sent (Requirement 1.4). The list says `secret: true` for the secret field and no value for either.

The Observation body for a Reading is the existing one: `observationType` is the mapped capability, `at` is the device's last report time, and `fact` is `{summary, value, unit, code, deviceTime: "reported"|"unknown"}`. A threshold trigger reads `fact.value` as it does now. A device-time of `unknown` is the Requirement 4.4 note.

### The Gateway program

`packages/gateway/animates_gateway.py` keeps its structure. The new code:

- **`TuyaCloudDriver`**, registered in `DRIVERS` as `("tuya-cloud", 1)`, filling the existing contract: `check()`, `start()`, `stop()`, and `report(feature, summary, picture=None)`. It needs a way to send a value and a time with a report, so `make_reporter` and `Outbox.enqueue` gain two optional arguments, `value` and `source_time`, which go into `fact` and `at`. The camera driver passes neither and is unchanged.
- **Signing and requests** are small functions with a clock and an HTTP function passed in, so tests run with no network.
- **Reading States.** A thread reads the mapped State Status_Codes every `readMinutes`. For each, it scales the value by the code's scale from the Device_Capability_List and reports it when it is new, changed, or the routine interval has passed (Requirement 4.5). It never reports a code the device did not return (Requirement 4.9).
- **Reading Events.** For the mapped Event codes, the same thread calls `GET /v2.0/cloud/thing/{id}/report-logs` (with `codes`, `start_time`, `end_time`, `size`) from the Read_Point, which is the newest event time it has already sent. Each logged Event is sent as its own Observation: `at` is the event's own time, `fact.value` its value, and its report key is built from the code, event time and value, so a repeat of the same record is refused by the existing idempotent ingest rather than shown twice. The Read_Point is written to `~/.animates-gateway/state/<deviceId>.json` (mode `0600`, holding no login) after the Observations are queued, and the outbox holds them across a restart. After a long absence the first read starts no earlier than `eventLookbackMinutes` ago and logs that older events were not read (Requirement 4.12). Tuya's Device Status Notification could push events instead, which would need an inbound path this story does not build.
- **Door_Lock_Operations.** The driver holds a small table of the operations the protocol declares, one function each. The only one is `door-lock-remote-unlock`, no parameters: `POST /v1.0/devices/{id}/door-lock/password-ticket` with `{}` gives a `ticket_id`, then `POST /v1.0/devices/{id}/door-lock/password-free/open-door` with `{"ticket_id": …}`. The route is verified (tested 19 November 2026, `docs/devices/tuya-cloud.md`). It works only while the lock is awake, after someone touches the keypad. A sleeping lock drops the command and Tuya still answers `success: true`, so that answer is never the outcome, and nothing in Animates can wake the lock or tell that it is asleep. Query parameters are sorted in the signed path.
- **Checks.** A read passes when its code was returned; an Event code passes when the Event_Log call answers. A Control passes when the device's own capability list offers its code and value. A code missing from the list fails with "the device does not offer that code" (Requirement 3.4). A refused login, an ended Tuya service, and an unreachable cloud each have their own message, with no login in it.
- **Running actions.** `run` gets a third loop beside the device pass and the outbox: every 5 seconds it asks `/actions/claim` for each device whose driver is running and whose protocol has Controls. On a claim, the Gateway:
  1. Checks the command is `tuya-command` or `tuya-operation`, and that its code and value, or its operation, equal the device's registry-mapped Control for that capability. Anything else is refused and reported not sent.
  2. Writes the claim id to a small file before sending, so a restart cannot send it again (Requirement 6.8).
  3. Sends the one command.
  4. For a command, reads the relevant Status_Code once after a short wait and compares it with the value the command should leave. For remote unlock, polls the Event_Log for about 15 seconds for `remote_no_dp_key` and then `unlock_app`, both dated after the command (Requirement 6.5). The driver asks for these two codes itself to confirm; it sends an Observation for them only if the registry entry maps them.
  5. Posts the result: `sent` and `successful` only when the new Reading, or the two unlock Events, show the change; `inconclusive` when they do not or cannot be read (for a lock, with "did not reach the lock, which may be asleep" after about 15 seconds; inconclusive does not mark the capability Unavailable, which a failed outcome would); `not_sent` when Tuya refuses, with the reason (Requirements 6.4 to 6.7).
- **Restart.** On start, a claim file with no result is reported `uncertain` and removed. The database already ends a claim that never reports, as for a board.
- **Login.** `login` asks for the Connection_Fields. When another device already has a Tuya login, it offers to reuse that project's Data_Center, Access_ID and Access_Secret, and asks only for the Tuya_Device_Id (Requirement 1.5). The files are mode `0600` as now. `SECRETS` and `redact()` cover the Access_ID, Access_Secret, device id, and every token the driver holds.
- **Listing codes.** `tuya-codes [device-name]` prints the Device_Capability_List through one specifications call and sends nothing to the device (Requirement 3). It never prints the login, and never the device's local key, address or location.
- **Version.** The program's version is raised, so `status` and the Device_Card can say which Gateways need `update` for Tuya.

### Mission Control

In the existing World page and Device_Card (`apps/mission-control/src/MakerPages.tsx`, `Gateways.tsx`):

- **Tuya steps** on the card of a device with a `tuya-cloud` way, naming the Tuya developer account, cloud project, linking the Smart Life account, and the free trial that must be renewed every few months (Requirement 1.9).
- **Reading_Age** next to each Reading, using the existing `formatWhen` in `Platform.tsx`, and "old" when past `oldAfterMinutes` (Requirement 4.6, 4.7).
- **Control_Switch** on each physical capability row: On or Off. Try it for a Tuya Control uses the same panel; `TRYABLE` in `MakerPages.tsx` gets Tuya Controls from the capability's own summary, not a list in code.
- **Add a device model** form: the protocol choice offers `tuya-cloud`, and for a pattern feature lets the contributor type a Status_Code or a command label and pick a capability. It also lets them write a Control's code and value and mark it sensitive.
- **Remote unlock note** on the lock's card: remote unlock works only while someone is at the lock with its keypad awake (Requirement 8.5).
- **Gateway needs updating** (Requirement 9.2) uses the existing card text and update command.

### What a Mate is given

Readings reach a Mate's prompt today as `{at, summary}` lines (`latestReports` and `readings` in `packages/application/src/channel.ts`). The `at` is the Observation's source time, which for Tuya is the device's last report. The change is where those lines are written: each carries its age (such as "reported 12 minutes before now"), and a Reading past its old limit says "old reading". The Gateway also sets `deviceTime` so the prompt can say the device's own time was unknown. `evaluateTrigger` ignores a reading marked old, so an old value cannot wake anyone as if it were new (Requirement 4.7). The age is computed in the application layer from `at`, so no clock is stored.

A Mate with a Control proposes it as it does any physical action, through `app.propose_device_action`. The Mate's instructions already say what its device can do from its capabilities, so no prompt text about Tuya is added.

## Data Models

One new migration, the next free number when it is built (057 at the time of writing, since 050 to 056 belong to the open story *Mates choose when to speak*; the number is checked against `origin/main` and the open branches before it is written). It has a `-- Down Migration` section and is described in `packages/postgres/MIGRATIONS.md` in the same commit. No existing migration is edited and no existing row-level security policy is weakened or replaced.

### Registry

```sql
INSERT INTO catalog.connection_protocol (slug, version, name, summary, features, connection_fields, settings) VALUES (
  'tuya-cloud', 1, 'Tuya cloud (Smart Life devices)', '…',
  $${ "status:*":  {"kind": "reading", "label": "A Tuya status code"},
      "command:*": {"kind": "action",  "label": "A Tuya command"},
      "operation:door-lock-remote-unlock": {"kind": "action", "label": "Remote unlock without a password (Tuya door-lock API)"} }$$,
  $${ "dataCenter":   {"label": "Tuya data center", "required": true, "default": "us", "choices": ["us","eu","cn","in","sg"]},
      "accessId":     {"label": "Access ID", "required": true},
      "accessSecret": {"label": "Access secret", "required": true, "secret": true},
      "deviceId":     {"label": "Tuya device id", "required": true} }$$,
  $${ "readMinutes":    {"label": "Minutes between reads", "unit": "minutes", "min": 1, "max": 120, "default": 10},
      "routineMinutes": {"label": "Minutes between routine readings", "unit": "minutes", "min": 15, "max": 1440, "default": 120},
      "eventLookbackMinutes": {"label": "Furthest back to read events after a gap", "unit": "minutes", "min": 10, "max": 1440, "default": 120},
      "oldAfterMinutes":{"label": "Minutes after which a reading is old", "unit": "minutes", "min": 5, "max": 2880, "default": 180} }$$);
```

The protocol holds no household value (Requirement 1.1). A feature name ending in `:*` is a pattern: a way may map `status:va_temperature` or `command:lock`, and the part after the colon is the Status_Code, or a label for a command. `operation:door-lock-remote-unlock` is an exact feature, not a pattern: the Door_Lock_Operations the Gateway knows are declared by name in the protocol row, one per driver function, and a registry entry can only choose among them. The existing camera protocol has no patterns and is untouched.

**The registry check** (`catalog.check_gateway_ways`) is replaced with a version that is identical for exact feature names and, when a name has no exact match, accepts it if it begins with the prefix of a pattern feature. The kind check then uses the pattern's kind. A second check refuses two models that give one capability name different `command` values (Requirement 2.4), a way that maps an `operation:` feature the protocol does not declare, and a capability that has neither a `command` nor an operation mapped to it while kind says action on a `tuya-cloud` way (Requirement 2.3). Every refusal in the camera check stays.

**A capability definition** can carry these new optional keys: `command`, `sensitive`, and `reports` (`"state"` by default, or `"event"`, Requirement 2.6):

```json
{"name": "tuya.action.unlock", "kind": "physical_action", "summary": "Unlock the door.",
 "command": {"code": "lock_motor_state", "value": false}, "sensitive": true}
```

`command` is the one Command_Code and value the capability sends (Requirement 2.2). A Control that unlocks a door has no `command`: the way maps the exact feature `operation:door-lock-remote-unlock` to it, and `app.bounded_command` returns `{"action":"tuya-operation","operation":"door-lock-remote-unlock"}` for it, taking no request values. `sensitive` starts it Off (Requirement 2.5). `reports: "event"` on a read capability says its Status_Code is an Event (Requirement 2.6). The check refuses a `command` on a read, and refuses a `command` whose code or value is missing, or whose value is not a boolean, number or short text. The way maps `command:unlock` to `tuya.action.unlock`, so the ordinary string-to-capability rule holds.

**The models.** The migration updates the two existing Tuya models' ways from `{"via":"cloud","protocol":"tuya"}` to a `tuya-cloud` way reached by a Gateway, and adds one model:

| Model | Status codes mapped (to be confirmed on the unit) | Controls |
|---|---|---|
| `tuya-temperature-humidity` | `va_temperature` to `tuya.reading.temperature` (scale 1), `va_humidity` to `tuya.reading.humidity` (scale 0). Verified on the owner's unit (category `wsdcg`, model TH08CBU). | none. Its only command, `temp_unit_convert`, is a display setting and is not mapped |
| `tuya-door-lock` (the B509, category `jtmspro`; verified read-only on 18 Nov 2026) | Events (`reports: "event"`): `unlock_fingerprint`, `unlock_password`, `unlock_temporary`, `unlock_card`, `unlock_app` to `tuya.event.unlock-fingerprint`, `-password`, `-temporary`, `-card`, `-app` (the value is the member's number); `alarm_lock` to `tuya.event.lock-alarm`; `doorbell` to `tuya.event.doorbell`; `hijack` to `tuya.event.hijack`; `unlock_request` to `tuya.event.unlock-request` (the value is the seconds left to answer). State: `battery_state` (`high`, `medium`, `low`, `poweroff`) to `tuya.reading.battery-state`. `residual_electricity` is not mapped: it read 0 while the level read high. No capability reports whether the door is locked, because the model cannot say. | `tuya.action.remote-unlock`, sensitive, through the exact feature `operation:door-lock-remote-unlock`. No lock Control, since the model has no remote lock. Route verified on 19 Nov 2026; works only while the lock is awake. |
| `tuya-smoke-alarm` (new) | alarm state to `tuya.reading.alarm-state` (event trigger on an alarm), battery to `tuya.reading.battery` (the sensor's `battery_state` is low, middle or high, so a battery reading is text, not a number) | `tuya.action.alarm-test`, `tuya.action.alarm-mute` where offered; `tuya.action.alarm-siren`, sensitive, only where offered |

The sensor's and the lock's codes are verified from the owner's units. The alarm's codes are the likely standard ones, not facts, and differ between models. The live check records what each real device lists, and the entries are corrected from it (Requirement 10.2). Until a Control has been tried and confirmed it stays unverified (Requirement 2.7).

The sensor's thresholds in migration 13 stay (temperature below 2 or above 30, humidity below 20 or above 80). The lock's `tuya.reading.lock-state` event from migration 13 goes. The migration replaces that lock-state trigger with event triggers on the unlock capabilities, the lock alarm, the doorbell, the duress unlock and the unlock request, which wake the Mate or the Channel. It removes `tuya.reading.lock-state` from the model, and marks the capability removed on installed devices of that model, as migration 22 did for the Roomba's `find` and `dock`, so the existing "Front door" device follows the corrected entry. Its new capabilities are added as unverified. No safety text is added to the smoke alarm entry beyond its honest summary (Requirement 8.7).

### The Control_Switch

One column on the existing `app.provider_capability`, which already holds each capability's status per device:

```sql
ALTER TABLE app.provider_capability ADD COLUMN owner_enabled boolean NOT NULL DEFAULT true;
```

- It decides only whether the capability can be used. Approval is not touched: a proposal or Try it for an enabled capability follows today's rules, including frozen Dead Reckoning 6.11 and Mates choose to move 6.3, unchanged.
- A capability whose definition is `sensitive` gets `owner_enabled = false` when its row is first created (Requirement 7.3). `#setParts` in `packages/postgres/src/world-setup-repository.ts` is where capability rows are created from definitions. A capability that already exists keeps what the owner chose.
- `app.set_capability_switch(environment_id, provider_id, capability_name, enabled)` is a new definer function in the style of `app.try_device_action`: it needs an administrator, scope to the World, and operation `action_approval`. Turning a capability Off expires that device's waiting, unclaimed actions for it (Requirement 7.5).

**Where it is enforced.** The proposal and Try it functions are the gate:

- `app.bounded_command(capability_name, requested)` is the one place both functions already turn a capability name into a command. It is replaced by a `STABLE` version with the same two arguments and result. For the one name it knows today it returns what it returns now. For any other name it looks in `catalog.device_model` for a definition with that name and a `command`, and returns `{"action":"tuya-command","code":…,"value":…}`. It runs as definer with a fixed search path, since the runtime role does not read the catalog's definitions directly. Because registry names are unique to a command (Requirement 2.4), the lookup is unambiguous. No caller changes.
- `app.propose_device_action`, in its latest form (migration 42's longest version), is replaced with the same body plus one change: it refuses a capability whose `owner_enabled` is false, with "that is switched off". Its approval decision is not touched. The shorter forms call the longest one and are untouched.
- `app.try_device_action` (migration 22) is replaced with the same body plus the same `owner_enabled` refusal, and its "connect the device's board first" check accepts a device with a Gateway as well as a board (a non-removed `app.gateway` row for its `gateway_id`).

The first task reads the latest version of each function, and the replacement is a copy with those changes and nothing else. `app.bounded_command`'s move from `IMMUTABLE` to `STABLE` is safe for its callers because they are plpgsql functions that call it once per statement.

### The Gateway runs actions

Today a Gateway is refused `action_claim` and `action_result` (migration 32 puts that in `app.validate_runtime_context`). The change:

- `app.validate_runtime_context` accepts `action_claim` and `action_result` for a home Gateway **only when `app.device_id` is set**. That keeps one device per request.
- `app.claim_device_action()` and `app.finish_device_action()` already take their device from `app.current_controller_provider()`, which since migration 31 returns a Gateway's one named device. They are not changed.
- The RESTRICTIVE policy `action_record_update_home_gateway` (migration 32) refuses a Gateway any direct update of an action record. It stays. Claim and finish are definer functions, and the first database test proves they still work for a Gateway. If it shows the policy blocks them, the fix is a narrow replacement that keeps the refusal for direct updates and names the two functions' operations, and it is reported in the PR.
- `app.resolve_gateway_device(token, device_id)` is unchanged: it is what says the device is assigned to this Gateway and not removed.

A board can never claim for a Gateway device. `app.current_controller_provider()` for a board returns only its own device, and a Gateway device has no board by the one-way-in rule (Requirement 6.10).

## Correctness Properties

### Property 1: A Gateway Claims actions only for devices assigned to it

For any approved action, a Gateway can Claim it only when its device is in the Gateway's World and assigned to that Gateway; an action for another World, an unassigned device, or a device reassigned or removed is refused.

**Validates: Requirements 6.1, 9.4.**

Not yet a property-based test; checked by `packages/postgres/src/tuya-gateway.integration.test.ts` ("refuses a Gateway an unassigned device, another World's, a reassigned one, and a removed one") and `apps/api/src/tuya-gateway.test.ts` ("refuses a claim or result for a device not assigned to it, a bad token, and a bad id").

### Property 2: A Control switched off never runs

For any capability whose Control_Switch is Off, every proposal and every Try it for it is refused, and no action for it is recorded to run.

**Validates: Requirement 7.2.**

Not yet a property-based test; checked by `packages/postgres/src/tuya-gateway.integration.test.ts` ("refuses a proposal and Try it for a capability switched off, and lets them through once it is on").

### Property 3: A Claimed action is never sent twice

For any action the Gateway has Claimed, a restart never sends its command again; an action Claimed and never reported is recorded as lost or uncertain.

**Validates: Requirement 6.8.**

Not yet a property-based test; checked by `packages/gateway/test_animates_gateway.py` ("test_a_restart_after_a_claim_reports_it_uncertain_and_never_sends_it_again" and "test_the_claim_is_written_before_anything_is_sent").

## Error Handling

- The driver renews its Tuya token a few minutes before it ends, and signs in again on a "token invalid" reply.
- A Control check fails with "the device does not offer that code" when the device's capability list lacks its code; a refused login, an ended Tuya service and an unreachable cloud each have their own message, with no login in it.
- `app.propose_device_action` and `app.try_device_action` refuse a capability whose `owner_enabled` is false, with "that is switched off".
- The Gateway refuses, and reports not sent, a claimed action whose command, code and value, or operation do not equal the registry-mapped Control.
- An action is `successful` only when the new Reading, or the two unlock Events, show the change; otherwise `inconclusive`, and `not_sent` when Tuya refuses, with the reason. Inconclusive does not mark the capability Unavailable; a failed outcome would.
- On start, a claim file with no result is reported `uncertain` and removed, so a restart cannot send the action again.

## Testing Strategy

- **Database** (`POSTGRES_TEST_DATABASE_URL`), in new files so existing tests stay unchanged:
  - A Gateway claims and finishes an action for an assigned device, and is refused for an unassigned one, another World's, a reassigned one, and a removed one.
  - A board cannot claim a Gateway device's action, and a Gateway cannot claim a board device's.
  - `owner_enabled = false` refuses a proposal and Try it. Approval of an enabled capability behaves exactly as before, which the existing Roomba and approval tests already cover and must pass unchanged.
  - `app.set_capability_switch` needs an administrator and, turning a capability Off, expires its waiting actions.
  - The registry check accepts the three Tuya models, accepts pattern features, and refuses each bad entry: unknown pattern, a read mapped to a command, a Control with no value, two commands for one capability name.
  - Existing controller, gateway-scope, tenant-isolation and transaction-runner tests pass unchanged.
- **API:** the claim and result routes, the one-device scope, no login in the device list, pattern feature merging, a Control check not making the capability Available, and the Control_Switch route.
- **Mission Control:** the Tuya steps, Reading_Age and old, the Control_Switch row, the add-model form's pattern features and Control, and the Gateway-needs-updating card.
- **Application:** age wording in what a Mate is given, and an old reading not triggering.
- **Gateway program:** `packages/gateway/test_animates_gateway.py`, run by `npm run test:gateway`, with a fake clock and a fake Tuya cloud:
  - The signature against a known vector.
  - Scaling a status value, and reporting only new, changed or routine State values.
  - Query parameters sorted in the signed path.
  - Events: each one sent with its own time even when the value repeats, the Read_Point kept across a restart, nothing sent twice, and the look-back bound.
  - The device list's local key, address and location absent from every request, log line and `tuya-codes` output.
  - Remote unlock sent only as the fixed operation, successful only after `remote_no_dp_key` then `unlock_app` dated after it, inconclusive with "did not reach the lock, which may be asleep" when neither appears within about 15 seconds, and Tuya's `success: true` never taken as the outcome.
  - The device's report time becoming the source time, and the unknown-time note.
  - Each failure message, with the login absent from it.
  - A claimed action sending exactly the registry's command, and refusing any other.
  - Success only when the new reading shows the change, else inconclusive, and a refused command as not sent.
  - A claim file preventing a second send after a restart.
  - Reusing one Tuya project's login for a second device.
  - `tuya-codes` sending nothing to the device.
  - The camera driver's existing tests passing unchanged.
- **Live check** (owner, task 7): the sensor's real age and the alarm's state. For the lock, an unlock with the owner's temporary keypad code shows as an `unlock_temporary` event, and, after the owner turns the Control on and wakes the keypad by hand just before, one approved remote unlock is confirmed by `remote_no_dp_key` then `unlock_app`. The doorbell is not tested, because this lock has no doorbell key; its entry keeps the doorbell code.

## Safety and honesty

- **Approval is the existing path.** A Control is recorded, approved or declined, expires, is claimed once, and reports, exactly as a board's action. The only new gate is `owner_enabled`, on the capability, checked where the action is created, not in the Gateway. Approval rules are unchanged.
- **The Gateway is the last check, not the only one.** It sends only the command the registry maps to the claimed capability. An action carrying anything else is refused.
- **A command is not an outcome.** Tuya accepting a command is recorded as sent. Success needs a new Reading showing the change. Otherwise the outcome is inconclusive, with the reason on the record.
- **A lock starts Off.** Turning it on changes nothing about approval, which follows the existing rules. Nothing in this story adds an Auto setting, and the design makes no claim that a lock or smoke alarm protects the house.
- **Tuya credentials never leave the computer.** They are not in the device list, the checks, the Observations, the logs or the card (Requirement 1.4).
- **No invented readings.** A quiet sensor shows an old reading with its age, not a fresh one.

## Decisions the earlier documents left open

- **Approval is not changed.** The owner decided to keep the existing approval rules. This story adds only an On or Off switch per capability, so a sensitive control can be kept off.
- **A Control's command lives in its capability definition.** This keeps the Gateway and the gate on one source and keeps the way's feature map as strings. The cost is that a capability name means one command everywhere.
- **Controls are not made Available by a check.** A listed command only passes the check. Available needs a tried, confirmed action, as for any physical capability.
- **The lock is events plus one remote unlock.** The B509 has no lock state and no remote lock, so the entry offers events, battery and a sensitive remote unlock through a named Door_Lock_Operation. A model without remote unlock switched on stays events only.
