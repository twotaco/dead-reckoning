# Design Document

## Overview

A Gateway is a separate program from the board agent, with its own pairing, its own token, and its own place in Mission Control. It belongs to a World, and the World's owner assigns devices to it. For each assigned device, it does what a board does for its one device: checks, Observations, Stills. It reports each device under that device's own id, so each device keeps its own card, capabilities, and Mate or none.

What stays the same:

- **Controllers.** Their pairing, token, table and agent are unchanged.
- **Devices.** A device behind a Gateway is an ordinary `installed_device` with an ordinary registry model, so Mates, the Channel, triggers, pictures, "Looks right" and capability status all work as they do now.

Nothing in the Gateway is written for one device model. A model reaches the Gateway as a registry entry that names a Connection_Protocol and maps that protocol's features to its own capabilities. The Gateway's code holds only the drivers, one per protocol.

What is new:

- Two tables (`gateway`, `gateway_pairing`) and one column (`installed_device.gateway_id`).
- Connection_Protocols in the registry (`catalog.connection_protocol`), and protocol-based ways to connect.
- Gateway routes under `/api/gateway/`.
- A Gateways panel and a "Reached through" choice in Mission Control.
- A Gateway program, `animates_gateway.py`, with its installer.

## Architecture

### Scope: one device at a time

Every policy and definer function that lets a board report for its device checks `provider_id = app.current_controller_provider()`.

A Gateway request names one device in its route. The API resolves it with `app.resolve_gateway_device(token_hash, device_id)`. That function returns the Gateway's principal, organization, World and device id only when all of these hold:

- The token is the Gateway's current one.
- The Gateway is not removed.
- The device belongs to the same World, is not removed, and has `gateway_id` set to that Gateway.

The API then runs the request with the Gateway's principal and sets `app.device_id` in the transaction context.

`app.current_controller_provider()` is redefined to return the device the current reporter may speak for:

- **A Controller:** its own device, as now.
- **A Gateway:** `app.device_id`, but only when that device is still assigned to the current Gateway principal.

The name is kept, so the dozen policies and functions that use it don't change. Its comment says it now covers both. `app.validate_runtime_context` accepts `app.device_id` only for an `environment_gateway` principal.

The result: a Gateway can report for one assigned device per request, and never for another World, an unassigned device, or the Gateway itself (Requirements 2.4 and 3.4).

## Components and Interfaces

### API

The routes under `/api/gateway/` sit beside the controller routes. The handlers for checks, Observations and Stills are the existing controller ones, run in the scope above.

| Route | What it does |
|---|---|
| `POST /api/worlds/:worldId/gateways` (owner) | Adds a Gateway by name and returns its install line with a one-time code. |
| `POST /api/worlds/:worldId/gateways/:id/connect` (owner) | Returns a new line for an existing Gateway (Reconnect); the old token stops at the next pairing. |
| `DELETE /api/worlds/:worldId/gateways/:id` (owner) | Removes it. |
| `GET /gateway` | Serves `gateway-install.sh`. |
| `GET /api/gateway/gateway.py` | Serves `animates_gateway.py`. |
| `POST /api/gateway/pair` | Exchanges the code for a token, and records `computer` and the protocols it speaks. |
| `GET /api/gateway/devices?speaks=rtsp-onvif@1,...` | Lists the assigned devices. For each: id, name, and its model's gateway way to connect with the protocol's definition merged in: protocol and version, Connection_Fields with the model's defaults, Protocol_Settings with the model's defaults, and the feature-to-capability map. Never a Device_Login, which Animates doesn't have. It records `speaks` and counts as the Gateway being seen (`last_seen_at`). |
| `POST /api/gateway/devices/:deviceId/checks` | The device's check results. Stored in `device_inventory` as one part: the device's own model, with the checks. "Looks right" then works unchanged. |
| `POST /api/gateway/devices/:deviceId/observations` | The existing Observation body. |
| `POST /api/gateway/devices/:deviceId/stills` | The existing still upload. |

The device setup endpoints accept `gatewayId` for a device whose model has a way to connect with `"gateway"` in `reachedBy`.

### Registry

The registry already describes each device model once: its capabilities, which ones wake a Mate, and its ways to connect. This story adds the third layer, protocols, and lets a way to connect use one.

#### Connection_Protocols

A new table holds the protocols the Gateway speaks:

```sql
CREATE TABLE catalog.connection_protocol (
  slug text PRIMARY KEY,            -- 'rtsp-onvif'
  version integer NOT NULL,         -- raised when the Gateway's driver changes what it declares
  name text NOT NULL,               -- 'Network camera (RTSP stream and ONVIF events)'
  summary text NOT NULL,
  features jsonb NOT NULL,          -- what it can provide
  connection_fields jsonb NOT NULL, -- what it needs to reach one device
  settings jsonb NOT NULL           -- what can be adjusted
);
```

A protocol row is added by the migration that ships with its driver, never by a contributor (Requirement 9.2). It holds no household value (Requirement 9.1).

The first row, `rtsp-onvif`, version 1:

- **features:**
  - `still`: a reading with a picture.
  - `motion`: an event with a picture.
  - `pan-tilt`: an action. It is declared so models can say they have it; this version has no code for it, so it is never checked (Requirement 5.2).
- **connection_fields:**
  - `address`: required.
  - `username`: required.
  - `password`: required and secret.
  - `eventPort`: default 80.
  - `streamPort`: default 554.
  - `streamPath`: default `stream1`.
- **settings:**
  - `stillMinutes`: minutes, 5 to 1440, default 30.
  - `episodeGapSeconds`: seconds, 10 to 600, default 60.

#### Ways to connect

A way to connect keeps two separate facts:

- `via`: how the device connects, such as Wi-Fi or a serial cable.
- `reachedBy`: what reaches it that way, a board or a gateway. This field is new and optional.

A way reached by a Gateway also names its protocol, maps the features it uses to its own capabilities, and may give its own defaults (Requirement 9.3). The camera model's Wi-Fi way becomes:

```json
{"via": "wifi", "reachedBy": ["gateway"], "protocol": "rtsp-onvif",
 "summary": "Over Wi-Fi, through a gateway at home.",
 "features": {"still": "rtsp.frame-observation", "motion": "onvif.event-observation", "pan-tilt": "onvif.ptz-control"},
 "defaults": {"eventPort": 2020, "streamPath": "stream2"}}
```

The model's capabilities, and which of them wake a Mate, stay where they are: in its capability definitions.

A model is a Gateway_Device kind when one of its ways to connect has `"gateway"` in `reachedBy` (Requirement 3.1).

A trigger on `catalog.device_model` and the registry proposal path apply the same check (Requirement 9.4). They refuse a way that:

- names an unknown protocol;
- maps an unknown feature;
- maps a feature to a capability the model doesn't have;
- maps a feature to a capability of a different kind (an event or reading to an action, or the reverse);
- gives a default for a field or setting the protocol doesn't declare, or outside a setting's range.

Ways without `reachedBy` keep their meaning: a board recognizes them by their `match`, exactly as now. This story changes only the camera model's way, and leaves every other registry entry untouched, including the robot vacuum's. A board reaching a robot vacuum over Wi-Fi, or over a serial cable, still finds it by the same rule, so a Body built that way keeps every part and capability it has (Requirement 1.7). Letting a Gateway reach a robot vacuum would take a protocol and driver for it, and then `"gateway"` would be added to that way's `reachedBy` next to `"board"`, never in place of it.

#### Adding a model

The existing "Add a device model" form gains a way to connect "Through a gateway at home". It works like this:

- The contributor picks a protocol from `catalog.connection_protocol`.
- Each of the protocol's features gets a dropdown of the model's capabilities of the matching kind, or "Not used".
- The protocol's fields and settings appear with their defaults, and the contributor can change them for this model.

The proposal goes through the existing review path. After that, any World owner can add the model and assign it to a Gateway, with no code written (Requirement 9.5).

### Mission Control

- **Gateways_Panel**, in World setup:
  - Each Gateway shows its name, online or offline (seen in the last 10 minutes), the computer it reported, and its devices.
  - **Add a gateway:** asks for a name, then shows the line and the steps to open Terminal.
  - **Reconnect** and **Remove**.
  - Text: "A gateway is a computer in your home that reaches devices that can't reach Animates themselves. It isn't a character and has none of its own."
- **Device setup.** For a model with `"gateway"` in a way to connect's `reachedBy`, "Reached through" lists the World's Gateways. With none, it says "Add a gateway first" and links to the panel (Requirement 3.2).
- **Device_Card.**
  - It says "Reached through Study Mac" and when the device was last reachable, instead of the board line and its Connect button (Requirement 3.3).
  - The "Found on this device" checks and "Looks right" stay as they are.
  - After saving a device, the card tells the owner to enter its login on that computer, with the one command (below).
  - If the device's protocol, at its version, is not in what its Gateway last said it speaks, the card says "Study Mac needs updating to reach this device" and shows the update command (Requirement 9.8).

### The Gateway program

`packages/gateway/animates_gateway.py` is one Python 3 file with the standard library only. It is separate from the board agent: the two share no code and keep separate folders. The few helpers it needs, an HTTP call and an outbox, are written again in it, small.

**Changed login, 2026-11-16.** Between passes the Gateway checks the logins folder every 5 seconds. When a device's login changes it stops and releases that device's driver and starts one with the new login, and when a login is removed it stops the driver, so a new login takes effect within seconds instead of at the next pass (Requirement 4.4, Gateway 0.1.7).

It keeps its files in `~/.animates-gateway/`:

- `config.json`: the server and the token, mode `0600`.
- `logins/<deviceId>.json`: one per device, mode `0600`.
- `gateway.log`

#### Install

`gateway-install.sh` (`curl -fsSL <origin>/gateway | sh -s -- CODE`):

1. Downloads the program.
2. Runs `pair`.
3. Runs `login` for any assigned device without a login, reading from `/dev/tty`.
4. Starts it in the background:
   - **macOS:** `~/Library/LaunchAgents/world.animates.gateway.plist` with `RunAtLoad` and `KeepAlive`, then `launchctl bootstrap gui/$UID`.
   - **Linux:** a systemd unit, `animates-gateway`.

It works on macOS and on Linux (Requirements 2.2 and 2.5).

#### Commands

- `pair`
- `run`: the service.
- `login [device-name]`: asks for exactly the device's Connection_Fields, as the device list gives them. It offers each default, and hides each secret field as it is typed (Requirements 4.1 and 4.4).
- `settings [device-name]`: changes a device's Protocol_Settings within their ranges. It starts from the registry's defaults for its model.
- `update`: downloads the current program, checks that it runs, replaces the old one, and restarts the service. The token and logins are kept (Requirement 9.9).
- `status`: lists each device and whether it is reachable, never printing a login.

#### Drivers

A driver is the code for one Connection_Protocol. Every driver fills in the same small contract:

```python
class Driver:
    protocol = "rtsp-onvif"; version = 1
    def __init__(self, device, login, settings, report): ...  # report(feature, summary, picture=None)
    def check(self) -> dict[str, tuple[bool, str]]: ...        # per feature: passed?, what happened
    def start(self) -> None: ...                               # begin sending what the features provide
    def stop(self) -> None: ...
```

- **No capability names in drivers.** A driver deals only in its own feature names. The Gateway turns a feature into the capability name through the device's map before anything is sent, so Observations and checks always carry the registry's names, never ones fixed in code (Requirement 9.6). A feature the map leaves out is never started or checked.
- **Adding a protocol** is one driver class, one protocol row in a migration, and a version bump of the program. No other part of the Gateway, the API, or Mission Control changes.
- **Speaking up.** The Gateway sends the list of protocols and versions it has drivers for when it pairs, and on every device list read (Requirement 9.7).
- **Unknown protocol.** A device whose protocol the Gateway doesn't speak gets a failed check for each mapped capability: "This gateway needs updating to reach this kind of device."

`run` keeps two loops going:

- Every 5 minutes, it reads `/api/gateway/devices`:
  - It starts a driver for each new device and stops it for each one gone.
  - It deletes the login of a device no longer assigned (Requirement 4.5).
  - It posts each device's checks (Requirement 5.4).
- One outbox thread sends Observations and Stills, holding them while Animates is unreachable, with a growing retry (Requirement 8.1).

One failing device never stops the others (Requirement 8.2).

**Secrets.** The value of every field a protocol marks secret, and every username, goes into `SECRETS` once loaded. `log()` and every error string pass through `redact()`. Logins are never put in a request body, a check result or a summary (Requirement 4.3).

**Missing tools.** A driver can declare a tool it needs. If it starts and finds the tool missing, every check fails with the install line, such as "ffmpeg is missing: brew install ffmpeg" on macOS or the package line on Linux. This is also said once in the log (Requirement 2.7).

#### The rtsp-onvif driver

**Stills.** A Still is taken with:

```
ffmpeg -rtsp_transport tcp -i rtsp://USERNAME:PASSWORD@ADDRESS:STREAMPORT/STREAMPATH -frames:v 1 -q:v 3 -y OUT.jpg
```

- It has a 15-second timeout.
- It takes one Still at a time per camera, and ffmpeg exits after each (Requirement 7.4).
- The values come from the device's Connection_Fields. The first camera's registry entry sets its low-resolution stream as the default path: it is quick to grab and is the size a Mate's picture needs.
- Known and accepted limit: the URL is on ffmpeg's command line, so another program under the same account on that computer could read it while ffmpeg runs. Nothing outside the computer can.

**Checks.**

- `still`: a Still was taken. The result says its size, or why it failed.
- `motion`: an event subscription is open, or why it isn't. "The camera refused the login" on a 401 or a security fault (Requirement 4.6).
- `pan-tilt` is never checked, so its capability stays unverified. The driver has no movement code (Requirement 5.2).

**Motion.** A thread speaks the camera's event protocol over SOAP 1.2, with the standard library:

- **Clock.** It calls `GetSystemDateAndTime`, which needs no login, and keeps the camera's clock offset. Cameras refuse a password digest whose time is off.
- **Authentication.** Each request carries a WS-Security `UsernameToken` with `PasswordDigest = Base64(SHA1(nonce + created + password))`.
- **Subscription.** In order:
  1. `GetCapabilities`, for the event service address.
  2. `CreatePullPointSubscription`, with a 10-minute termination time.
  3. `PullMessages` in a loop, with a 20-second timeout and up to 10 messages.
  4. `Renew` when less than 2 minutes are left.
  5. `Unsubscribe` on stop.
- **Retry.** On any failure, it starts again from the clock step after 5 seconds, doubling up to 5 minutes, and keeps the reason for the next checks (Requirement 6.5).
- **Reports.** A notification `SimpleItem` named `IsMotion`, or one ending in `Motion`, with `true` or `false`, is a motion report. Other topics are ignored. The first camera's actual topics are confirmed in the live check.
- **Episodes.** An `Episodes` object turns reports into starts:
  - `true` with no open episode opens one and returns "start".
  - `true` with an open episode refreshes it.
  - `false`, or no report for `episode_gap` seconds, closes it.

  On a start, the driver takes a Still and reports the `motion` feature with "Motion in view." and the Still. The Gateway sends it as an Observation of the capability mapped to `motion`. If the Still fails, the summary is "Motion in view; the picture didn't come." (Requirements 6.1 to 6.4). `episode_gap` is the `episodeGapSeconds` setting (Requirement 6.6).

**Routine_Stills.** Every `stillMinutes`, the driver reports the `still` feature with "A routine still." and the Still. It skips an interval in which it reported motion. Whether this wakes anyone is the registry's decision, not the driver's: the first camera's still capability has no trigger, so it never wakes a Mate (Requirements 7.1 to 7.3).

The driver never builds an Observation from anything but a camera reply (Requirement 8.3).

## Data Models

### Data

```sql
CREATE TABLE app.gateway (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  environment_id uuid NOT NULL,          -- the World it belongs to
  name text NOT NULL,                    -- "Study Mac", chosen by the owner
  service_principal_id uuid NOT NULL,    -- kind 'environment_gateway', scoped to the World
  token_hash bytea UNIQUE,               -- null until paired; SHA-256 of the token, which only the Gateway keeps
  computer text,                         -- what it reported it runs on, such as "macOS 15"
  last_seen_at timestamptz,
  removed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE app.gateway_pairing (       -- like controller_pairing, but for a Gateway, not a device
  gateway_id uuid NOT NULL, code_hash bytea NOT NULL UNIQUE, expires_at timestamptz NOT NULL, used_at timestamptz, ...
);
ALTER TABLE app.installed_device ADD COLUMN gateway_id uuid NULL;   -- the Gateway that reaches it, if any
```

The constraints are as follows:

- **Same World.** `installed_device.gateway_id` references a Gateway in the same organization and World.
- **One way in.** A trigger refuses a device that has both an active `controller` and a `gateway_id`, and refuses pairing a Controller for a device that has a `gateway_id` (Requirement 1.4).
- **Removing a Gateway** sets `removed_at`, clears its token hash, and sets `gateway_id` to null on its devices, so they show that nothing reaches them (Requirement 2.6).
- **No Mates.** A Gateway has no row in `provider`, so it can never be a device, a Body, or a Mate (Requirement 1.2).

Row-level security lets the World's members read Gateways, and lets owners add, rename and remove them, through definer functions in the style of the controller ones.

## Correctness Properties

### Property 1: A Gateway reports only for its own World's assigned devices

For any Gateway token and any device named in a request, the report, check or still is accepted only when the device is in the Gateway's World and assigned to that Gateway at the time of the request; otherwise it is refused before anything runs.

**Validates: Requirement 2.4.**

Not yet a property-based test; checked by `packages/postgres/src/gateway.integration.test.ts` ("lets a Gateway report for the one device named in its request while it is assigned, and no other") and `apps/api/src/gateways.test.ts` ("refuses a device that is not assigned to it, and a malformed id, before anything runs").

### Property 2: A device is reached by a Controller or one Gateway, never both

For any device, at most one of its own Controller or one Gateway reaches it at any time.

**Validates: Requirement 1.4.**

Not yet a property-based test; checked by `packages/postgres/src/gateway.integration.test.ts` ("is reached by a Controller or a Gateway, never both").

### Property 3: A Device_Login never leaves the Gateway's computer

For any Device_Login and any log line, error message, Observation or check result the Gateway produces, no part of the login appears in it.

**Validates: Requirement 4.3.**

Not yet a property-based test; checked by `packages/gateway/test_animates_gateway.py` (`TestRedact`, and `TestLog.test_one_timestamped_line_without_secrets`).

## Error Handling

- **Two ways in:** a trigger refuses a device with both an active `controller` and a `gateway_id`, and refuses pairing a Controller for a device that has a `gateway_id` (Requirement 1.4).
- **Out of scope:** a Gateway can never report for another World, an unassigned device, or the Gateway itself (Requirements 2.4 and 3.4).
- **A bad way to connect:** the `catalog.device_model` trigger and the registry proposal path refuse it (Requirement 9.4).
- **Unknown protocol:** each mapped capability gets a failed check, "This gateway needs updating to reach this kind of device.", and the card shows the update command (Requirement 9.8).
- **Animates unreachable:** the outbox holds Observations and Stills and retries with a growing delay (Requirement 8.1).
- **One failing device** never stops the others (Requirement 8.2).
- **Missing tools:** every check fails with the install line, said once in the log (Requirement 2.7).
- **Camera refused the login:** the `motion` check says so on a 401 or a security fault (Requirement 4.6).
- **Event subscription failure:** it starts again from the clock step after 5 seconds, doubling up to 5 minutes, and keeps the reason for the next checks (Requirement 6.5).
- **Still fails on motion:** the summary is "Motion in view; the picture didn't come."
- **Removed Gateway:** its token hash is cleared and its devices show that nothing reaches them (Requirement 2.6).

## Testing Strategy


- **Database** (`POSTGRES_TEST_DATABASE_URL`):
  - Pairing and token resolution.
  - A Gateway reports for an assigned device.
  - It is refused for an unassigned device, a device in another World, and a device after reassignment or removal.
  - A device can't have both a Controller and a Gateway.
  - Removing a Gateway clears its devices and stops its token.
  - Existing controller tests pass unchanged.
  - The recognition rules a board receives are the same before and after the migration.
  - The registry check refuses each bad way to connect listed under "Ways to connect", and accepts the camera's.
- **API:**
  - The routes and the install line.
  - The device list holds no secret fields.
  - The device list merges the protocol's fields and settings with the model's defaults.
- **Mission Control:**
  - The Gateways_Panel.
  - "Reached through" with and without a Gateway.
  - The card for a device behind a Gateway shows no board Connect.
  - The card says the Gateway needs updating when it doesn't speak the device's protocol.
  - The "Add a device model" form maps features to capabilities of the matching kind only.
- **Gateway program:** `packages/gateway/test_animates_gateway.py` with `unittest`, run by `npm run test:gateway`. It covers:
  - Motion report parsing on sample notifications.
  - `Episodes`, with a fake clock.
  - The password digest against a known vector.
  - `redact()`.
  - Routine-still skipping.
  - Login cleanup for an unassigned device.
  - That a device with an unknown protocol gets a failed check.
  - That Observations and checks carry the mapped capability names, with a made-up map.
  - That `login` asks exactly the declared fields and hides secret ones.
- **Live check:**
  - Add a Gateway on the owner's Mac.
  - Assign the camera to it.
  - Enter its login.
  - Press "Looks right".
  - Walk in front of the camera, then confirm:
    - One motion Observation with a picture.
    - The camera's Mate wakes and reacts.
    - A Routine_Still after the interval.
    - No password in the log, the card or any request.

## What we know about the first camera

A test on November 4, 2026, run from a Mac on the same network, established the following:

- The camera's local stream played with its camera account.
- Its local control protocol accepted the same account on port 2020.
- It advertised a continuous pan-tilt velocity space with a movement timeout from 1 to 600 seconds.
- Pan moved and stopped.
- Tilt commands were accepted, but no movement was seen.

Movement stays out of this story (Requirement 5.2).
