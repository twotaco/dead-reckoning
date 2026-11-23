# Design Document

## Overview

The Home Gateway already reaches a camera over its local stream and its local control protocol (ONVIF), takes stills and listens for motion. Since Tuya and Tapo, it claims and runs approved actions for its own devices. This story fills in the `pan-tilt` feature the camera protocol already declares, adds a `free-pan-tilt` feature and a `position` reading beside it, and gives the owner named views and a free-look range on the Device_Page.

Nothing is written for one camera model. The driver speaks ONVIF's PTZ service in its generic spaces. The registry says which features a model has and how close a position read back must be. The outcome of every look is decided by the shared classifier of Classify outcomes from post-action evidence, which this story extends with one generic Expectation form.

```text
Mate / Try it ──▶ propose / try (existing) ──▶ app.action_command (view = short text)
                                               │
                     BEFORE INSERT on app.action_record: app.resolve_device_settings
                       view  ─▶ the device's Saved_View ─▶ command gets pan, tilt, preset
                       owner range ─▶ inside app.action_setting_range, or refused
                                               │
                     approval (existing rules) ─▶ Gateway claims (existing route)
                                               ▼
   Gateway: read Position ─▶ AbsoluteMove / GotoPreset ─▶ wait until stopped ─▶ read Position ─▶ Still
            result {sent, response{summary, evidence{capability, value, before, at}}}
            Still: Result_Observation (answersAction)   Position: `position` Observation (forAction)
            hold for `seconds` ─▶ read Position ─▶ moved on its own? leave it : turn back to Return_Position
                                               ▼
   action_outcome job (Classify outcomes) ─▶ classifyOutcome(command, expect.matches, evidence) ─▶ Outcome_Line
```

## Architecture

What already exists, and is reused as it is:

| Part | Where | Used for |
|---|---|---|
| The `rtsp-onvif` protocol row, with `pan-tilt` declared and no code | `catalog.connection_protocol`, `1762100000031_gateways.sql` | Gains two features and five Protocol_Settings. Stays version 1. |
| The C520WS model `tplink-tapo-c520ws`, its `onvif.ptz-control` physical action and its way `{"pan-tilt": "onvif.ptz-control"}` | migrations 005, 013, 031, verbs in 066 | `onvif.ptz-control` becomes the Look, with an Action_Entry. Two capabilities are added. |
| `catalog.check_gateway_ways()` | latest form in `…068_tapo_local_gateway.sql` | Gains one rule: `pan-tilt` needs `position`. |
| `catalog.check_action_entries()`, `app.action_command(jsonb, jsonb)` | `…059`, `…060`, and the `expect` check of `…071_classify_outcomes.sql` | Gain the `view` setting type and the `ownerRange` flag. |
| Device actions: `app.try_device_action`, `app.propose_device_action`, `app.bounded_command`, `app.claim_device_action`, `app.finish_device_action`, `app.record_action_result` | migrations 019 to 071 | Not changed. A trigger on `app.action_record` resolves views and checks the range wherever an action is stored. |
| The Control_Switch and `sensitive` | `…057` | `onvif.ptz-free` is `sensitive`, so it starts Off. |
| `classifyOutcome`, `expect`, `response.evidence`, `app.settle_action_outcome`, the `action_outcome` job | Classify outcomes from post-action evidence (`packages/domain/src/outcome-classifier.ts`, `…071`, `apps/api/src/channel-work.ts`) | Its `matches` form, `"{setting}"` placeholders and tolerance are used as built. Extended with field readings in a device report, the cited result, and the already-there rule. Every device gets them. |
| The Gateway program: `RtspOnvifDriver`, `_soap_post`, `_take_still`, `claim_pass`, `_claim_one`, `make_reporter`, `post_checks`, `wants_action_id`, `background_actions`, `record_event`, `redact` | `packages/gateway/animates_gateway.py` | The camera driver gains PTZ calls, a position loop and `run_action`. |
| Device list, checks, observations, claim, finish | `GatewayService` in `apps/api/src/gateways.ts`, `app.list_gateway_devices` (latest form read in task 1.2) | The list carries views and ranges; `checks` takes presets; `mergeDevice` treats the two turning features as controls. |
| Gateway program version and `isOlderVersion` | `apps/api/src/gateway-version.ts`, `packages/gateway/program-version.txt` | The card says which Gateway needs updating to turn a camera. |
| Device_Card and Device_Page: What it can do, Activity and checks, Connection, Try it | `apps/mission-control/src/DevicePage.tsx`, `MakerPages.tsx`, `Gateways.tsx` | A Views section, Save as a view on stills, the range fields, and two card notes. |
| What a Mate is given about its actions | `PgChannelRepository` (`packages/postgres/src/channel-repository.ts`), `actionEntryOf` and `actionLabel` (`packages/domain/src/action-entry.ts`) | A `view` setting lists the device's Saved_Views as its choices. |

What is new:

- Two features (`free-pan-tilt`, `position`) and five Protocol_Settings on `rtsp-onvif`.
- Two capabilities on the C520WS, `onvif.ptz-free` and `onvif.ptz-position`, and Action_Entries with an `expect` for both turning actions.
- Two tables, `app.device_view` and `app.action_setting_range`, with row-level security, and the functions that write them.
- The trigger `app.resolve_device_settings` on `app.action_record`.
- In the shared classifier, made in Classify outcomes' own spec and module: field readings in a device report, the cited result, and the already-there rule (the `matches` form itself came with Classify outcomes).
- PTZ in the camera driver, the Hold and the turn back.
- `docs/devices/rtsp-onvif-pan-tilt.md`, the live check record.

## Components and Interfaces

### The registry

The `rtsp-onvif` row is updated in place, keeping `version` 1, so a camera on an older Gateway keeps its stills and motion (Requirement 10.3):

```json
"features": {
  "still":         {"kind": "reading", "picture": true, "summary": "A still picture from the camera's stream."},
  "motion":        {"kind": "event",   "picture": true, "summary": "The camera's own motion detection, with a picture of the moment."},
  "pan-tilt":      {"kind": "action",  "summary": "Turn to one of the views the owner saved, take a still, hold, then turn back."},
  "free-pan-tilt": {"kind": "action",  "summary": "Turn to a pan and tilt given as numbers, inside the owner's range, then the same."},
  "position":      {"kind": "reading", "summary": "Where the camera points: its pan and tilt."}
}
"settings": { …the two that exist…,
  "positionSeconds":       {"label": "Seconds between reads of where it points", "unit": "seconds", "min": 10, "max": 3600, "default": 60},
  "routinePositionMinutes":{"label": "Minutes between routine position readings", "unit": "minutes", "min": 15, "max": 1440, "default": 120},
  "moveSeconds":           {"label": "Longest a move may take", "unit": "seconds", "min": 2, "max": 30, "default": 15},
  "settleSeconds":         {"label": "Seconds after a move with no motion reported", "unit": "seconds", "min": 1, "max": 30, "default": 5},
  "holdSeconds":           {"label": "Longest a look may hold", "unit": "seconds", "min": 5, "max": 600, "default": 120} }
```

`holdSeconds` is the upper bound a device has; the Action_Entry's own `seconds` setting has its `max` at the protocol's largest (600) and the Gateway clamps to the device's `holdSeconds` before holding, saying so in the result when it did.

`catalog.check_gateway_ways()` is replaced as a copy of its latest form (`…068`) with one rule added and nothing else: a way with protocol `rtsp-onvif` that maps `pan-tilt` or `free-pan-tilt` must also map `position` (Requirement 1.8).

**The C520WS entry.** `onvif.ptz-control` keeps its name, so installed cameras keep their capability rows; it gains an Action_Entry. Two capabilities are added and the way maps them:

```json
{ "name": "onvif.ptz-control", "kind": "physical_action", "verbs": ["moves", "sees"],
  "summary": "Turn to one of the views the owner saved, take a still, then turn back.",
  "action": { "label": "looking at {view} for {seconds} seconds, then back",
              "does": "Turns to the view, takes a still there, holds, then turns back to where it was.",
              "do": "camera-look",
              "settings": { "view":    {"type": "view", "label": "View"},
                            "seconds": {"type": "number", "label": "How long", "unit": "seconds", "min": 5, "max": 600, "step": 1, "default": 30} },
              "returns": "picture", "within": 40,
              "expect": { "reading": "onvif.ptz-position", "matches": {"pan": "{pan}", "tilt": "{tilt}"}, "tolerance": 0.03 } } },
{ "name": "onvif.ptz-free", "kind": "physical_action", "verbs": ["moves", "sees"], "sensitive": true,
  "summary": "Turn to a pan and tilt given as numbers, inside the range the owner allows, take a still, then turn back.",
  "action": { "label": "looking at pan {pan}, tilt {tilt} for {seconds} seconds, then back",
              "does": "Turns to the pan and tilt, takes a still there, holds, then turns back to where it was.",
              "do": "camera-free-look",
              "settings": { "pan":  {"type": "number", "label": "Pan",  "unit": "", "min": -1, "max": 1, "step": 0.01, "default": 0, "ownerRange": true},
                            "tilt": {"type": "number", "label": "Tilt", "unit": "", "min": -1, "max": 1, "step": 0.01, "default": 0, "ownerRange": true},
                            "seconds": {"type": "number", "label": "How long", "unit": "seconds", "min": 5, "max": 600, "step": 1, "default": 30} },
              "returns": "picture", "within": 40,
              "expect": { "reading": "onvif.ptz-position", "matches": {"pan": "{pan}", "tilt": "{tilt}"}, "tolerance": 0.03 } } },
{ "name": "onvif.ptz-position", "kind": "read", "verbs": ["measures"], "summary": "Where the camera points: its pan and tilt." }
```

and the way's features become `{"still": …, "motion": …, "pan-tilt": "onvif.ptz-control", "free-pan-tilt": "onvif.ptz-free", "position": "onvif.ptz-position"}`. The tolerance 0.03 is a first value: on 19 November the camera reported positions in steps of 1/84 (about 0.012), so 0.03 allows two steps. Task 7 measures it and corrects the entry. `within: 40` covers the longest move (15 seconds), the settle, and a still (15 seconds). The `step` key exists since `…060`.

`onvif.ptz-position` gets no trigger, so the patrol does not wake the Mate (Requirement 2.5).

### Two new Action_Entry keys

`catalog.check_action_entries()` is replaced as a copy of its latest form (`…071`, with the `expect` check Classify outcomes adds) with these additions only:

- **`"type": "view"`**: a setting whose choices are the Saved_Views of the device. It takes only `label`. It has no `default` and no `choices`. An entry may have at most one. A view setting's command fields `pan`, `tilt` and `preset` are filled from the view, so an entry with a view setting may not also have a setting named `pan`, `tilt` or `preset`.
- **`"ownerRange": true`** on a number setting: on each device the setting accepts only values inside that device's Owner_Range for it.
- An `expect` placeholder may also name a field a view setting fills (`pan`, `tilt`, `preset`) when the entry has a view setting. The rest of the `expect` rules are `…071`'s, unchanged. (Changed when built: the `matches` rule itself is Classify outcomes'.)

`app.action_command(definition, requested)` is replaced as a copy of its latest form (`…059`) with one branch: a `view` setting accepts a string of 1 to 40 characters and stores it, and has no default (a proposal without it is refused "say which view"). It stays IMMUTABLE and knows nothing of the device; the trigger below does.

`ActionSettingEntry` in `packages/domain/src/action-entry.ts` gains the `view` variant and the optional `ownerRange` on the number variant.

### Saved views and ranges

```sql
CREATE TABLE app.device_view (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL, environment_id uuid NOT NULL, provider_id uuid NOT NULL,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 40),
  pan numeric NOT NULL, tilt numeric NOT NULL,
  preset_token text CHECK (preset_token IS NULL OR length(preset_token) BETWEEN 1 AND 64),
  preset_name text,
  still_media_id uuid,
  source text NOT NULL CHECK (source IN ('still', 'camera_preset')),
  saved_by uuid, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, environment_id, provider_id) REFERENCES app.provider (organization_id, environment_id, id)
);
CREATE UNIQUE INDEX device_view_name ON app.device_view (provider_id, lower(btrim(name)));
CREATE UNIQUE INDEX device_view_preset ON app.device_view (provider_id, preset_token) WHERE preset_token IS NOT NULL;

CREATE TABLE app.action_setting_range (
  organization_id uuid NOT NULL, environment_id uuid NOT NULL, provider_id uuid NOT NULL,
  capability_name text NOT NULL, setting text NOT NULL,
  smallest numeric NOT NULL, largest numeric NOT NULL CHECK (smallest <= largest),
  set_by uuid, updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider_id, capability_name, setting),
  FOREIGN KEY (organization_id, environment_id, provider_id) REFERENCES app.provider (organization_id, environment_id, id)
);
```

Both have row-level security enabled and forced, a select policy for the World's members written like `app.social_account`'s, and `GRANT SELECT` to the runtime role. Nobody writes them directly. These SECURITY DEFINER functions do, each `REVOKE ALL … FROM PUBLIC` and granted to the runtime role, each checking that the caller may set the device's Control_Switch (the same check `app.set_capability_switch` makes) and that the device is in the caller's World:

- `app.save_device_view(environment, provider, name, observation_id)`: saves a view from a Still Observation of that device that carries `fact.position`; the view takes that Position and the Still's media. At most 20 per device (Requirement 3.5).
- `app.rename_device_view(environment, view, name)`, `app.remove_device_view(environment, view)`.
- `app.set_action_setting_range(environment, provider, capability, setting, smallest, largest)`: only for a setting marked `ownerRange` in the device's own model, inside the entry's `min` and `max`. `smallest` and `largest` both null removes it.
- `app.record_camera_presets(provider, presets jsonb)`: called by the Gateway's checks route under the Gateway's scope. Adds a view of source `camera_preset` for each preset not already listed (named by the camera, made unique with a number when a name is taken), updates the Position of one already listed, and never removes a view: a preset gone from the camera leaves its view, which then fails at the Gateway with "the camera no longer has that preset" (decision 6). A preset with no Position is not added; the check result says so (Requirement 3.3).

### Resolving a view and checking a range

A trigger, `app.resolve_device_settings`, BEFORE INSERT on `app.action_record`, runs for every stored action, whoever stores it. It finds the action's definition in the device's own model (by `capability_id`), and does nothing when the entry has neither a view setting nor an `ownerRange` setting, so every existing action is untouched. Otherwise:

- For the view setting, it finds the device's view by the name in `command` (compared without regard to case), or raises 22023 "there is no view called X on this device; its views are: …" (or "no views are saved on this device yet"). It adds `pan`, `tilt` and, for a preset view, `preset` to `command` and to `stopping_condition` (which the try and propose functions set to the same value), so the approval card shows what will run (Requirement 4.4, 4.6).
- For each `ownerRange` setting, it raises 22023 "pan must be from A to B (it was C)" when outside the device's range. With no range saved, the entry's own range is the limit, which `app.action_command` already holds (Requirement 5.5, 5.6; changed in item 13).

This is the one place, as V2 Requirement 3.4 asks, and it needs no copy of the try and propose functions. Task 1.2 confirms that nothing hashes `command` before the insert for these actions (`bounds_hash` belongs to bounded movement only).

### The classifier

This is made in Classify outcomes from post-action evidence's own spec and module (`packages/domain/src/outcome-classifier.ts`), because that story owns the classifier (Requirement 8.2).

**Changed when built.** Classify outcomes (PR #135) was built after this spec was written and already has what this section first planned to add: the `matches` form (`{"reading", "matches": {field: value}, "tolerance"}`), `"{setting}"` placeholders filled from the stored command (`settings` in the classifier's input, the whole value only, naming one of the entry's settings), `tolerance` for numbers (default 0), a matching reading winning over a miss, and `answeredBy`. Those are used as they are, and nothing is added a second time. A look's Expectation is `{"reading": "<position capability>", "matches": {"pan": "{pan}", "tilt": "{tilt}"}, "tolerance": 0.03}`; the `pan` and `tilt` a view fills are allowed as placeholders by this story's copy of the registry check (below). What this story adds to the classifier, for every device:

- **A device report made of fields.** A Device_Answer's `evidence` `value`, `before` and `wanted` may each be a plain value (as before) or an object of 1 to 10 named plain fields, such as `{"pan": 0.5, "tilt": -0.2}`. Nothing nested. Two such readings are the same when every field is.
- **Already there.** When the device's own fresh report of the expected reading shows its `before` already matched, the outcome is `inconclusive` with "It already showed that before the command.", missing "a change the command made", whatever other reading came after it: a reading that matches after the command cannot show the command did it. (Before this story such a report was dropped and a later Observation that matched could still make it successful.)
- **Citing what it returns.** When an action whose entry returns a picture, a reading or a path is successful by its Expectation, its own linked Result_Observation (the still), when it came after the claim, is cited after the reading that decided it.

The table and property tests of that story extend to these: never `successful` without a citation, never `failed` from missing evidence, a reading before the claim never changes the result, and a look's Property 1 below.

### Gateway API

In `apps/api/src/gateways.ts`:

- `mergeDevice` puts `pan-tilt` and `free-pan-tilt` in `controls`, beside the Tuya and Tapo prefixes, so their checks are stored without making them Available.
- `observe` accepts a `position` Observation whose `fact.value` is `{pan, tilt}` (two numbers from -1 to 1) and whose `fact.forAction`, when present, is a string. Task 1.3 reads whether the observation parser accepts an object `value` today, and adds that only if it does not.
- `checks` accepts an optional `presets` list for a device that maps `pan-tilt`: at most 16, each `{token, name, pan, tilt}` with short strings and numbers in range, and calls `app.record_camera_presets`. Anything else in it is refused.
- The device list carries, for a Pan_Tilt_Camera, `views` (name, pan, tilt, preset token) and `ranges` (capability, setting, smallest, largest), from `app.list_gateway_devices`, replaced as a copy of its latest form with those two fields added. Neither holds a secret.
- A Gateway whose reported program version is older than the version this story ships (`PAN_TILT_GATEWAY_VERSION` in `gateway-version.ts`) is shown on a Pan_Tilt_Camera's card as needing an update to turn the camera (Requirement 10.3).

New routes for Mission Control, signed in as a member, each calling one function above: `POST /api/worlds/:worldId/devices/:deviceId/views` (from an Observation), `PATCH …/views/:viewId`, `DELETE …/views/:viewId`, and `PUT …/devices/:deviceId/ranges/:capability/:setting`. The device detail the card reads gains `views`, `ranges` and `lastOwnMoveAt`.

### What a Mate is given

The Channel already gives a Mate each action with its settings (V2 Requirement 2). For a `view` setting it gives the names of that device's Saved_Views as the choices, read where the Channel reads the device's actions in `PgChannelRepository`, or "no views saved yet; the owner saves them on the device's page". For an `ownerRange` setting it gives the device's range, or "the owner has not set where it may look yet". Nothing else about cameras is added to a Mate's prompt. A `position` Observation's summary says "pointing at the gate" when it is within tolerance of a view, or "pointing at pan 0.46, tilt -1.00, not at a saved view", and "moved on its own" or "turned back after looking at the gate".

### The Gateway program

`RtspOnvifDriver` keeps its stills and motion as they are and gains, only when the device's features map `pan-tilt`, `free-pan-tilt` or `position`:

- **PTZ calls**, each a `_soap_post` with the camera's login and clock offset, under a per-device lock so a read, a move and a still's position read never overlap: `GetCapabilities` for the PTZ and Media service addresses, `GetProfiles` for the first profile with a PTZ configuration, `GetConfigurationOptions` or `GetNodes` for the generic absolute pan-tilt space, `GetStatus` (Position and MoveStatus), `GetPresets`, `AbsoluteMove`, `GotoPreset`. The envelope gains the `tptz` and `trt` namespaces. No call that writes a preset (`SetPreset`, `RemovePreset`) or a home position, and no `ContinuousMove`, is written into the program (Requirement 1.3).
- **Checks** (Requirement 1.4): `position` passes when `GetStatus` gives a Position; `pan-tilt` and `free-pan-tilt` pass when the node offers an absolute generic pan-tilt space. The presets read with `GetPresets` go in the checks report. The checks send no move.
- **The position loop**: every `positionSeconds`, and before each still, reads the Position and keeps it as the last known one. A change beyond the tolerance (the entry's `expect.tolerance`, given in the device list's definitions) is sent as a `position` Observation, with `movedBy: "itself"` unless the Gateway made it. Each still's `details` carries `position` (Requirement 2).
- **`has_controls`**, `wants_action_id` and `background_actions` are true for a device that maps a turning feature, so its claims run on their own thread and a look never holds up another device.
- **`run_action(command, action_id)`**:
  1. Refuses, as `not_sent`, a command whose `action` is not the `do` of a turning control the device maps, whose keys are not exactly the entry's settings plus `pan`, `tilt` and `preset` where the entry fills them, whose pan or tilt lies outside -1 to 1, or, for `camera-free-look`, outside the range the device list gives (Requirements 6.2, 5.7).
  2. Reads the Position (`before`). If a Hold is running for this device and the Position is where the Gateway left it, keeps that Hold's Return_Position; otherwise this `before` is the Return_Position.
  3. Marks the device as moving (motion detections are kept in the event log and not reported until `settleSeconds` after the last move, Requirement 6.9), sends one `GotoPreset` for a command with `preset` or one `AbsoluteMove` otherwise, and polls `GetStatus` every half second until MoveStatus is idle or `moveSeconds` passed.
  4. Reads the Position (`after`), takes a still, sends the still with `answers_action` and `details.position`, and sends the `position` Observation with `forAction` (Requirement 6.5).
  5. Returns `{sent, outcome, response}` with `response.summary` in words and `response.evidence = {capability: "<position capability>", value: after, before, at}`. Its `outcome` word is `inconclusive` always: the server ignores it (Classify outcomes Requirement 5.7), and the Gateway never claims a success.
  6. Starts the Hold: writes `<device>.hold.json` (`returnTo`, `leftAt`, `until`, `actionId`) privately, and a timer.
  Errors: a refusal from the camera before the move is `not_sent` with its reason; a timeout or reset after the move was sent is `uncertain`; a failed still keeps `sent` with "the picture didn't come".
- **The Hold** (Requirement 7): while holding, the position loop reads every 5 seconds. A Position beyond tolerance from `leftAt` is an Own_Move: the Hold ends with no turn back and a `position` Observation with `movedBy: "itself"`. At `until`, the Gateway sends one `AbsoluteMove` to `returnTo` (motion again quiet while it moves), reads the Position, and sends it with `returnedAfter: <actionId>`, or with the error if it failed, and deletes the file.
- **Restart**: at start the driver deletes any `<device>.hold.json` and moves nothing (Requirement 7.6); the claim file rule of `_claim_one` already reports a claimed look as uncertain (Requirement 6.8).
- **Stopping**: `stop()` cancels the Hold timer without moving the camera.
- **Version**: the program's version is raised and `program-version.txt` updated by the repository's own rule.

The login is already in `SECRETS`; the PTZ calls add no new secret. Preset tokens and names are not secret.

### Mission Control

On a Pan_Tilt_Camera's Device_Page (`DevicePage.tsx`) and Device_Card (`MakerPages.tsx`):

- **Views**, a section under What it can do: each view's name, its still, its Position, and "from the camera" for a preset; Rename and Remove for the owner; and "Save as a view" on each still in Activity and checks that carries a Position (Requirement 3).
- **Where it may look**, under the free-look row: pan from and to, tilt from and to, the current Position beside them, the plain words for the generic numbers, and the hint that the switch does nothing until a range is set (Requirement 5.4).
- **Moves on its own**: one line on the card while an Own_Move was read in the last 24 hours, and the time of the last on the page (Requirement 9).
- **Needs updating** to turn the camera, with the update command, for an older Gateway (Requirement 10.3).
- **Try it** draws a choice of the device's views for a `view` setting and number fields bounded by the Owner_Range for an `ownerRange` setting. The approval card shows the view's name and still, the Hold, and "then turns back" (Requirement 4.6).

## Data Models

One migration, `1762100000072_steer_gateway_cameras.sql` (071 is Classify outcomes'), with a `-- Down Migration` section, described in `packages/postgres/MIGRATIONS.md` in the same commit. No existing migration is edited. It:

- Updates the `rtsp-onvif` row's features and settings.
- Replaces `catalog.check_gateway_ways()`, `catalog.check_action_entries()`, `app.action_command(jsonb, jsonb)` and `app.list_gateway_devices(bytea)`, each a copy of its latest form with this story's additions only, the header naming the migration each came from.
- Creates `app.device_view` and `app.action_setting_range` with row-level security, their select policies and select grants, and the functions and trigger above.
- Updates the C520WS model's definitions and way, and adds the two new capabilities to installed C520WS devices as unverified, in a `-- backfill` block like `…059`'s.
- Its Down section drops what it created, restores each replaced function and the protocol row, and removes the two capabilities.

Classify outcomes' own migration (071) already checks the `matches` form; this story's copy of `catalog.check_action_entries()` adds only the view and `ownerRange` rules and the view's placeholders. The classifier additions (fields in a device report, already there, the cited result) are in `outcome-classifier.ts` and need no migration.

## Correctness Properties

### Property 1: A look is successful only when the Position read back matches

For any command, Position before and Position after, the classifier returns `successful` only when an after-reading taken after the claim matches the command's pan and tilt within the tolerance, and the before-reading did not already match. Acceptance alone, or a still alone, never gives `successful`.

**Validates: Requirements 8.4, 8.6, 8.7.** Checked by a property test in the classifier's own test file, over generated positions and tolerances.

### Property 2: Nothing outside the owner's range or the saved views is ever stored or sent

For any requested pan, tilt and view, an action is stored only when the view is one of the device's and every `ownerRange` value is inside the device's range, and the Gateway sends a move only for a command that is.

**Validates: Requirements 4.4, 5.5, 5.6, 5.7, 6.2.** Checked by a database property test over generated values and ranges, and a Gateway property test with a fake camera that records every call.

### Property 3: The camera never moves except for a claimed look and its turn back

For any run of the driver, with checks, position reads, stills, restarts and own moves, the only movement calls the fake camera receives are one move per claimed look and at most one turn back per Hold, and none after a restart or an Own_Move, and none that writes a preset or changes the camera's patrol.

**Validates: Requirements 1.3, 7.4, 7.6, 9.4.** Checked by a Gateway property test.

### Property 4: No login leaves the Gateway

The existing redaction test is extended to every PTZ call, Observation, result and log line.

**Validates: Requirement 11.7.**

## Error Handling

| Situation | What happens |
|---|---|
| The camera has no PTZ service, or no absolute generic space | The two turning checks fail with the reason; `position` too if it gives no Position. Stills and motion carry on. |
| A view name the device does not have | Refused when stored, with the names it has. |
| A value outside a saved Owner_Range (with none saved, outside the entry's range) | Refused when stored, with the sentence; refused again at claim if the range narrowed. |
| The camera refuses the move | `not_sent`, its reason redacted. |
| The camera does not answer after the move | `uncertain`; never sent again; the classifier gives inconclusive. |
| The camera stops short of the asked Position | `sent`; the after-reading misses; the classifier gives failed after `within`. |
| The camera was already there | `sent`; the classifier gives inconclusive, "it already showed that before the command". |
| The still fails | `sent` with "the picture didn't come"; the outcome rests on the Position. |
| A preset view whose preset is gone | `not_sent`, "the camera no longer has that preset". |
| The patrol moves the camera during a Hold | The Hold ends; no turn back; a `position` Observation, moved on its own. |
| The turn back fails | Said in the `position` Observation; not tried again. |
| The Gateway restarts mid-look or mid-Hold | The claim is reported uncertain; the Hold file is deleted; nothing moves. |
| An older Gateway | Turning capabilities stay unchecked and unclaimed; the card says to update. |

## Testing Strategy

- **Classifier** (`packages/domain`): table tests for the `matches` form (match, miss before and after `within`, already there, a placeholder missing, a match after a miss), the cited result, and the extended property tests.
- **Database** (`packages/postgres`, with `POSTGRES_TEST_DATABASE_URL`): the registry checks accept the C520WS entry and refuse each malformed `view`, `ownerRange` and `matches` entry and a `pan-tilt` way without `position`; views and ranges are written only through their functions, by a member who may set the switch, in their own World; the trigger resolves a view, refuses an unknown one, refuses without a range and outside it, and leaves every other action's command unchanged; `app.record_camera_presets` adds, updates and never removes; the migration applies and its Down section restores.
- **API** (`apps/api`): the device list carries views and ranges; `checks` stores presets and refuses a malformed list; `observe` accepts a position; the views and range routes; the card's update note; the Channel gives a Mate its views.
- **Gateway program** (`npm run test:gateway`) with a fake ONVIF camera: checks; the position loop and own-move detection; a look by position and by preset; the evidence and the two Observations; refusals; uncertain after a lost answer; motion quiet while moving; the Hold, a chained look, an Own_Move ending it, the turn back, a failed turn back; restart; Properties 2 to 4; the existing camera, Tuya and Tapo tests unchanged.
- **Mission Control**: Views, Save as a view, the range fields, the two card notes, Try it for both actions.
- **Live, by the owner**: the last group.

## Decisions for the owner

1. **The Mate says how long it looks.** The brief says the camera turns back "when the Mate has finished looking, or after a short timeout". A Mate has no way to say "done" today without a new action that would need its own approval, and Send home is the only action that needs nobody, by a rule written for the dock. So the look carries a Hold in seconds (default 30, at most the device's `holdSeconds`, default 120), like the Roomba's "a 45-second run, then back to the dock". A look asked for while holding keeps the first Return_Position. Ending a look early is later.
2. **Approval is the existing rules plus the Control_Switch**, not a new per-capability Ask or Auto, as Tuya and Tapo decided. "Ask or Auto" in the brief maps to Ask while setting up or untested and Auto in a Live World once tested.
3. **A look starts On; free look is a Sensitive_Control and starts Off.** The range lives per device. Until 24 November a free look did nothing until a range was set; now no saved range is the registry's own -1 to 1, and the owner narrows it if they want (item 13).
4. **The outcome rests on the Position, and the still is the result.** A still proves nothing a classifier can read about where the camera points; the Position read back does. The still is cited beside it.
5. **Animates never writes a preset.** Presets are read and offered as views; views saved in Animates are positions. Writing presets would change what the maker's patrol visits.
6. **A preset that disappears leaves its view**, which then fails at the Gateway with a plain reason, rather than views vanishing on their own when a check runs.
7. **When the camera moves on its own during a Hold, the Gateway does not turn it back.** Something else is steering it, and fighting the patrol would only make both wrong.
8. **A restart moves nothing**, even mid-Hold. A camera left at a view stays there until its patrol or the next look moves it.
9. **Motion is not reported while the Gateway moves the camera, and for `settleSeconds` after**, because the camera's own turn sets off its motion detection. Real motion in those seconds is lost; the event log keeps it.
10. **A new setting type (`view`) and a new flag (`ownerRange`)**, owned by this story, rather than registry-only work. The Mates and the Channel epic line says Steer gateway cameras adds "only registry entries and protocol code"; views and ranges are per device, so the database needs to know them. V2's Requirements 1 to 3 apply to the new type unchanged, so V2 is not edited.
11. **The classifier is extended in its own story's spec and module** (Requirement 8.2), not judged in camera code. Classify outcomes was built with the `matches` form, so this story adds only field readings in a device report, the cited result and the already-there rule (see "The classifier").
12. **Tilt is unproven on the C520WS.** Its tilt read -1 throughout on 19 November and did not move on 4 November. The entry ships tilt with the generic range and the live check records what is true; if tilt does not move, the entry's tilt setting is fixed at what the camera reports and the Action_Label drops it.
13. **`rtsp-onvif` stays version 1**, with features added, so an older Gateway keeps its cameras' stills and motion and the card asks for an update to turn them.
14. **Migration 1762100000072**, after 071 for Classify outcomes, checked again when built.

## Changed when built

The build (tasks 1 to 5) followed this design except where this section says. Each change keeps the requirements; where a requirement's wording changed, it says so.

1. **The classifier was already there.** Classify outcomes (PR #135) was built first with the `matches` form, `"{setting}"` placeholders from the stored command, `tolerance`, `answeredBy`, and a matching reading winning. This story uses them as they are and adds only: device reports made of named fields, the already-there rule, and the cited result (see "The classifier"; Requirement 8.2 reworded). The already-there rule is stronger than first written: when the device's own report shows the reading already matched before the command, the outcome is inconclusive whatever reading came after it, because the Gateway's own position Observation after a look would otherwise make an already-there look successful. It applies to every device. Two existing tests that used a one-level object as their example of malformed evidence now use a nested one (`outcome-classifier.test.ts`, `apps/api/src/controllers.test.ts`), since a one-level object is now allowed.
2. **The pan-tilt rule is its own trigger.** "A way that maps `pan-tilt` or `free-pan-tilt` must map `position`" is `catalog.check_pan_tilt_ways()` on its own trigger, as 059, 062 and 066 added theirs, rather than a copy of `catalog.check_gateway_ways()`, which is not changed.
3. **A removed preset view stays removed.** `app.device_view` has `removed_at`: removing a view taken from a camera preset only marks it, so the next check does not add it back (Requirement 3.4), and the preset's token stays unique per device. A view saved from a still is deleted. The table also keeps `still_observation_id`. `app.record_camera_presets` returns how many presets it left out (no position, removed by the owner, or past 20 views).
4. **A narrowed range lapses waiting free looks at once.** `app.set_action_setting_range` expires a waiting, unclaimed action the new range no longer allows ("the owner changed where it may look"), as turning a switch Off does, and the Gateway still refuses one at claim from the ranges in its device list (Requirement 5.7). The Gateway gets the current views and ranges on every pass of the device list through a generic `update_device` hook in `sync_drivers`.
5. **Every action feature is a control.** `mergeDevice` now treats any protocol feature of kind `action` as a control the Gateway may check (before: only the `command:`, `operation:` and `set:` prefixes), since every action feature now has code behind it. `apps/api/src/gateways.test.ts`'s test that refused a pan-tilt check now accepts it.
6. **The card reads `steering`.** The device detail carries one `steering` object for a device whose entries take a view or an owner range (generic: `steersByView`): its views (with the still each was saved from), the owner's ranges, where it points (its position reading's latest value), `lastOwnMoveAt`, `movesOnItsOwn` (an own move in the last 24 hours) and `recentStills`, its last six stills that carry a position, which is where Save as a view lives (the page had no list of stills). The public view drops it. The Gateway line has `turnsNeedUpdate` against `PAN_TILT_GATEWAY_VERSION` (0.4.0, the program this story ships).
7. **The approval card shows the view's still** through a `viewPictureUrl` on the proposal, while it waits; its label already names the view, the hold and "then back".
8. **What a Mate is given** comes from `entryForDevice` (`packages/domain/src/action-entry.ts`): a view setting gets the device's view names as `choices`, or a `note` when there are none; an owner-limited number gets the device's range as its `min` and `max`, or keeps the entry's own when none is saved (item 13). These two keys are filled per device and never appear in the registry.
9. **The Gateway**: an own move is any change beyond the tolerance between two reads the Gateway did not make; the hold's length is the command's `seconds`; the program is 0.4.0. Motion detections while the Gateway turns the camera and for `settleSeconds` after are written to the event log and not reported.
10. **Tests outside the new files.** `gateway.integration.test.ts` (the camera's way and capability names, and a `position` reading in its example way), `migrations.test.ts` (two tables), `world-isolation-manifest.ts` (two entries), and one new test in `channel-work.test.ts` for a look's Outcome_Line, beside the action outcome tests whose harness it needs.
11. **Changed at review (PR #136).** The Gateway sets a look's hold before it lets go of the camera, so the position loop never reads a look-while-holding as an own move, and an uncertain move or an unread position while holding ends the earlier hold (no turn back). The hold lives only in memory: no `<device>.hold.json` is written, so a restart has nothing to act on. Waiting for a move stops at once when the driver stops, and a position or preset that is not a finite number is no position. In the database, the owner's range is checked by one helper, `app.owner_range_refusal`, when an action is stored or its command changes (the trigger is now `BEFORE INSERT OR UPDATE OF command`) and again by `app.claim_device_action()`, replaced as a copy of 035's with one step that closes unsent a waiting action outside the range set now; a limited setting left out takes the registry default moved inside the owner's range and onto its step (`app.owner_range_default`), the same value `entryForDevice` tells a Mate. A preset name cut at 40 characters is trimmed. The device detail reads the last own move and the recent stills only for a device that turns, through two partial indexes on `app.observation`, and the Down section puts the look's status back to untested.
12. **The test ladder (Requirement 12), added after the first live try.** One migration, `1762100000077_camera_test_ladder.sql`:
    - The `rtsp-onvif` row gains the action feature `take-picture`. The C520WS and C200 entries gain `rtsp.take-picture` (`{"do": "take-picture", "settings": {}, "returns": "picture", "within": 30}`, verbs `sees`, the same verb as `pi.camera.take-picture`), and their way maps `"take-picture": "rtsp.take-picture"`. Installed cameras of those models get the capability, unverified and On, in a backfill block.
    - `app.try_device_action` is a copy of 074's whose Control_Switch refusal skips an action with an `ownerRange` setting: for those, the owner's Try it is its own approval. Every other action keeps its switch (a Tuya lock's unlock stays refused while Off).
    - `app.resolve_device_settings` is a copy of 072's that, for an action whose `requested_by` is `owner`, fills a missing limited setting from the registry default and does not refuse for a missing or narrower Owner_Range; the entry's own `min` and `max` still hold (checked by `app.action_command`).
    - `app.claim_device_action()` is a copy of 072's whose range check closes only Mate actions.
    - The Gateway (0.5.0) gets the claim's `requestedBy` through `run_action(..., requested_by=)` on a driver that says `wants_requester`, skips the Owner_Range for `owner`, runs `take-picture` on any camera that maps it (no move, a Still answering the action with its Position), and sends the first routine Still as soon as the still check passes. `PAN_TILT_GATEWAY_VERSION` becomes 0.5.0, so an older Gateway's camera card asks for the update.
    - Try it in Mission Control orders a device's actions by a simplest-first rank (`take-picture`, then free look, then look, then the rest by name), lists a switched-off action that has an `ownerRange` setting, drops the "set where it may look first" block, and starts Free_Look 0.1 from the current pan, toward the middle.
13. **No saved range is the whole range (Requirement 4.5, changed 24 November 2026).** A Mate asked to look around and was refused because no range was set, which the owner had no way to know. One migration, `1762100000079_free_look_full_range.sql`:
    - `app.owner_range_refusal` is a copy of 072's in which a setting with no saved range is no refusal (`app.action_command` already holds it to the entry's `min` and `max`). Both `app.claim_device_action` forms call it, so they follow without a copy.
    - `app.resolve_device_settings` is a copy of 077's in which a missing limited setting with no saved range takes the registry default inside the entry's range, as the owner's Try it already did.
    - `entryForDevice` gives a Mate the entry's own `min` and `max` with no note (`NO_RANGE_NOTE` is gone). The Gateway (0.5.1) skips the Owner_Range check for a setting with none saved, the registry's range checked just before it being the limit; `PAN_TILT_GATEWAY_VERSION` becomes 0.5.1. "Where it may look" shows "anywhere it can turn (-1 to 1)" for a setting with no range and says a range only narrows it.
    - The Control_Switch is unchanged: free look still starts Off.
    - **Found in the same live try: the Gateway's wait after a move.** The Tapo C200 says IDLE while it is still turning, so the Gateway took the still about a second after the move (pan 0.01 of 0.5), and its next reads on the way looked like an own move, so the camera was never turned back. `_wait_until_stopped(target)` no longer trusts "not moving" when the camera reports its position: it waits until the position is within the tolerance of the target, or two reads in a row agree after it moved, or `MOVE_START_SECONDS` (4) pass with no movement, or `moveSeconds`. A camera that reports no position is waited for by its move status, as before. The turn back waits the same way.

