# Design Document: Tidy Device Cards

## Overview

The cards already have what they need to be true. A board's or Gateway's checks are stored, the card knows its Gateway, and the registry describes every capability. What is wrong is how those facts are read and when the owner is asked. This story changes five things:

1. **Connected** is worked out when the card is built, from the Gateway's last visit and the device's last Check_Round. Nothing new is stored.
2. **The signature** that decides whether "Looks right" asks again stops including check results. Check results are written to the capability rows when they are reported.
3. **A check carries a reason** when it failed for a cause outside the capability (`unreachable`, `login`). A reason of `unreachable` changes nothing; a reason of `login` is what brings the login help back.
4. **A capability's registry definition** may carry a `card` object. The card builds one row per group from it.
5. **A sense can be hidden** by the owner, with one new column on the capability row. Hidden senses are left out of the card and of everything a Mate is given.

```text
board / Gateway ──▶ POST checks ──▶ parseInventory (signature = what is attached only)
                                         │
                                         ▼
                           ControllerRepository.report
                             ├─ inventory row, confirmed_at kept while the signature is the same
                             └─ capability rows: status from each check (not when reason = unreachable)
                                         │
                                         ▼
 WorkspaceSnapshot ──▶ projectDevice: connected? groups? hidden?  ──▶ Device_Card
        │
        └─ Channel: #capabilities, #latest, shared readings skip hidden senses ──▶ Mates
```

## What already exists

| Piece | Where | What this story does with it |
|---|---|---|
| The board report's signature | `parseInventory` in `apps/api/src/controllers.ts` (a hash of each part's way, model and sorted `capability=ok/failed` checks) | Drops the checks from the hash. |
| A report keeps its confirmation while the signature matches | `ControllerRepository.report` in `packages/postgres/src/controller-repository.ts` | Unchanged. It writes capability statuses after the inventory row. |
| A Gateway's checks stored as the device's one part | `GatewayService.checks` in `apps/api/src/gateways.ts` calls `parseInventory` then `controllers.reportFor` | Unchanged apart from accepting `reason` on a check. |
| Checks applied to capabilities only at "Looks right" | `WorldSetupRepository.confirmFound` in `packages/postgres/src/world-setup-repository.ts` (a pass is `available`, a fail is `unavailable`, a Gateway Control's pass records the result only) | Its loop stays for the capabilities a confirmation creates. The same rule is also run at report time, from one shared function. |
| "Not connected" for any non-active device | `projectDevice` in `apps/api/src/animates-world.ts` (`device.status === "active"`) | Adds the Gateway rule. |
| Gateway link, online test, last-reachable | `GatewayLink` and `GATEWAY_ONLINE_MS` in `animates-world.ts`; `lastReachable` and `failingChecks` in `apps/mission-control/src/Gateways.tsx` | `lastReachable` is reused on the server side. `GatewayReach` is changed. |
| Found parts and `needsConfirming` | `projectFound` in `animates-world.ts`, `FoundPanel` in `apps/mission-control/src/MakerPages.tsx` | `needsConfirming` is false for a Gateway_Device. The check list gains `reason`. |
| The Gateway's checks | `post_checks` and each driver's `check()` in `packages/gateway/animates_gateway.py` (a Tuya driver returns every feature failed with the error text when Tuya cannot be reached) | Adds `reason` to each failed check. |
| The owner's per-capability switch | `app.set_capability_switch` and `user-worlds.ts` `setCapabilitySwitch`, `PUT /api/worlds/:environmentId/devices/:id/capabilities/:name/switch` | The hide route and function follow the same shape. |
| Capabilities given to Mates | `ChannelRepository.#capabilities`, `#latest`, `sharedReadings`, the unreported-readings read, in `packages/postgres/src/channel-repository.ts`, and `routing` (triggers) | Each skips a Hidden_Sense. |
| A capability's registry definition | `catalog.device_model.capability_definitions`; the V2 story's `catalog.check_action_entries` trigger for the Action_Entry | A second trigger checks the `card` object. |
| The lock's registry entry | `tuya-door-lock` in `1762100000057_tuya_cloud_gateway.sql`, last changed in `...061` | One data change adds `card` objects. |
| Latest reading per capability on the card | `capabilities` query in `packages/postgres/src/world-repository.ts` (`reading_at`) | Also reads the latest value, for a Group_Row. |
| The card's capability list | `device.capabilities.map` in `DeviceCard` (`MakerPages.tsx`) | Renders groups, More and Hidden senses. |

## Connected

A Gateway_Device is connected when `gateway.online` (already computed from the Gateway's last visit) and the last Check_Round had a passing check. `projectDevice` in `animates-world.ts` replaces

```ts
status: device.status === "active" ? capability.status : "not_connected"
detail: device.status === "active" ? capability.observedResult ?? "" : "Not connected to Animates yet."
```

with a single `connected` value for the device. For a board's device, `connected` is `device.status === "active"` as today. For a Gateway_Device, it is the rule above. `connected` is also sent to the card (`device.connected`) so the card and the capability rows agree. The text for a device that is not connected stays "Not connected to Animates yet." when it has never been checked, and says "Not reachable when last checked" through the lines the card already shows when the Gateway is online but the checks failed.

`lastReachable` lives in the Mission Control app and the projection lives in the API, so the projection gets its own three-line version of the same rule (some check of the last report passed), and a test over the same fixture shows the two agree.

## What a check does

### The signature

```ts
const signature = parts
  .map((part) => [part.via, part.model ?? `?${part.candidates.join("|")}`, part.model === null ? part.description : ""].join(":"))
  .sort().join("\n");
```

Nothing else about `parseInventory` changes. `facing` is still outside the signature. Gateway devices go through `parseInventory` too, with one part, so their signature is stable; their card never asks (see below).

### Recording a check at report time

`ControllerRepository.report` runs, after it writes the inventory row, one function `applyChecks(providerId, parts, reportedAt)` that holds the rule `confirmFound` has today:

- For each check whose capability has a live row on this device (`removed_at IS NULL`): if the check's `reason` is `unreachable`, do nothing. Otherwise a pass sets `status = 'available'`, a fail sets `'unavailable'`, with `observed_result`, `evidence_time` and `behavior_checked`. A Gateway device's physical action that passes records only `observed_result` and `evidence_time` (Tuya Requirement 5.3).
- A check for a capability with no row yet matches nothing. The row is created at "Looks right", and `confirmFound`'s loop applies the checks then (Requirement 2.8). The loop is left as it is, and calls the same function, so there is one rule.

To tell a Gateway's action apart, the update joins on `kind = 'physical_action'` and on `device.gateway_id IS NOT NULL`. No existing board behaviour changes: a board's action that passes is `available` as it is today.

### Reason on a check

`parseInventory` accepts `reason` on a check only if it is `unreachable` or `login`, and ignores any other value. `GatewayService.checks` passes it through. `InventoryPart.checks` gains `reason?: "unreachable" | "login"`. It is stored in the inventory JSON with the check, so the card can read it and nothing else needs a column.

The Gateway program sets it where it already knows the cause:

- Tuya: `TuyaError` kinds `login` give `login`; `network`, `token`, `ended` and a device offline in Tuya give `unreachable`. (`ended`, a stopped project, is shown to the owner by its message, and still changes no status.)
- Camera: the driver's "refused the login" error gives `login`; a connection error gives `unreachable`.
- A failed check for a feature the device did not report (`The device did not report <code>`) has no reason. It is a real "not working".

### Confirmation

- `projectFound` returns `needsConfirming: false` for a device with a Gateway. `FoundPanel` is not drawn then.
- For a board, `needsConfirming` stays `confirmedAt === null`. With the new signature, `report` already keeps `confirmed_at` while the signature matches, so a flaky check does not clear it, and a part added, removed or recognised as another model does.
- Old rows hold the old signature. The first report after deploy differs, so a confirmed board asks once more (Requirement 2.9). A migration that recomputes old signatures is not worth it: the old hash cannot be undone, and it asks once.

## The card

### Groups

A capability definition may carry:

```json
"card": { "group": "unlocks", "groupLabel": "Unlocks", "method": "password", "more": false }
```

`group` and `method` are short text; `more` defaults to false. `catalog.check_card_entries` (a new trigger on `catalog.device_model.capability_definitions`, written like `catalog.check_action_entries`) refuses a `card` that is not an object, has a `group` that is not a slug, a missing `groupLabel` when `group` is set, a `more` that is not a boolean, or text over 40 characters, each with its own message. A definition with no `card` is accepted. `card` is read-only for a physical action: a Control has no group.

`projectDevice` copies `card` into each capability sent to the card (`capability.card`), and the world read adds the latest Observation's `fact->>'value'` and time to each capability (`latestValue`). The card builds rows in a pure function `cardRows(capabilities)` in `apps/mission-control/src/`:

1. Shown senses are those not hidden.
2. A sense with no `card`, or whose card has `more: false` and no group, is a plain row, as today.
3. Senses sharing a `group` become one Group_Row. Its text is the newest `latestValue` by time among the group, written "by `<method>`, member `<value>`" when the value is present, and "by `<method>`" when it is not; with no reading at all, "Nothing reported yet".
4. Senses with `more: true` go to the More_List, one row each, unless they are in a group, in which case they still belong to the group's row.

The tuya-door-lock entry (data, in migration 062):

| Capability | group | groupLabel | method | more |
|---|---|---|---|---|
| `tuya.event.unlock-fingerprint` | `unlocks` | Unlocks | fingerprint | no |
| `tuya.event.unlock-password` | `unlocks` | Unlocks | password | no |
| `tuya.event.unlock-temporary` | `unlocks` | Unlocks | temporary code | no |
| `tuya.event.unlock-card` | `unlocks` | Unlocks | card | no |
| `tuya.event.unlock-app` | `unlocks` | Unlocks | app | no |
| `tuya.event.lock-alarm` | `alarms` | Alarms | alarm | no |
| `tuya.reading.battery-state`, `tuya.action.remote-unlock` | none | | | no |
| the doorbell, duress (`tuya.event.hijack`) and `tuya.event.unlock-request` | none | | | yes |

The doorbell's capability name is read from `...057` in task 1.1. Mates still get each event as its own capability (Requirement 4.6): `#capabilities` does not read `card`.

### Hidden senses

- New column `app.provider_capability.hidden_by_owner boolean NOT NULL DEFAULT false`, with a comment.
- New function `app.set_capability_hidden(target_environment_id, target_provider_id, capability_name, hidden)`, written like `app.set_capability_switch`: only the owner (administrator, with the environment scope and the same operation check), `kind = 'read'` only, a missing or physical row changes nothing and raises a plain error, `version` bumps. `REVOKE ... FROM PUBLIC`, `GRANT EXECUTE ... TO dead_reckoning_runtime`. No grant is added on a table, and no policy changes.
- New route `PUT /api/worlds/:environmentId/devices/:providerId/capabilities/:name/hidden` with `{ hidden: boolean }`, next to the switch route in `apps/api/src/app.ts` and `user-worlds.ts`, with `WorldSetupRepository.setCapabilityHidden`.
- The world snapshot reads `hidden_by_owner` and sends `capability.hidden`. The card moves hidden senses into the folded "Hidden senses" line, each with "Show".
- Mates: `ChannelRepository.#capabilities` adds `AND NOT c.hidden_by_owner`. Because `routing`, abilities and `evaluateTrigger` read capabilities from there, a hidden event no longer wakes a Mate. `#latest`, `sharedReadings` and the unreported-readings read add a filter that skips an Observation whose `observation_type` matches a hidden capability of that device. Exact places are found in task 3.1.
- An Observation of a hidden sense is still stored (Requirement 5.4). `ObservationIngest` is not changed.

## The login and setup help

`GatewayReach` in `Gateways.tsx` takes the last Check_Round's reasons from `device.found` (each check now has `reason`). It shows `gatewayLoginCommand` and the `TuyaSteps` setup when the device has no Check_Round or when any check in the last round has `reason === "login"`. In every other case neither the login block nor the "Enter its login again" fold is drawn. `DeviceCard` in `MakerPages.tsx` currently draws `TuyaSteps` on its own for any Tuya model; it draws it only under the same rule, which is exported from `Gateways.tsx` as one function `needsLogin(device)`.

## Decisions the epic did not settle

1. **What "could not reach the device at all" means.** The epic says "a pass that could not reach the device at all changes nothing". A pass cannot fail to reach a device, so this is read as a Check_Round that failed because the device or its cloud could not be reached. That is the Reach_Reason `unreachable`. If the owner meant something else, Requirement 2.6 is the line to change.
2. **Two in-place edits, not one.** Home gateway Requirement 3.3 says the same as Tuya 5.4 about "Looks right" on a Gateway_Device, so both are edited in place. Both stories are in progress, and no Dead Reckoning requirement is replaced.
3. **One extra re-ask.** Boards already confirmed are asked once more, because their stored signature cannot be rebuilt.
4. **Editing a model in the registry page** (`ProposeModel`, `capabilityBody`) does not write `card` or `action` objects. A model saved from that page loses them. This is the same limit the Action_Entry has, left as it is. shortcut: `card` is set by migration or an agent's registry proposal only, until the page edits it.
5. **Camera and Roomba cards** get the mechanism, not entries. Their senses can be hidden today, and grouped once a registry entry says how. This story gives no camera or Roomba entry a `card`.

## Error handling

- A `card` object that is malformed is refused when the registry entry is saved, with a plain message.
- Hiding a physical action, an unknown capability or another device's capability is refused. The card shows the message.
- A check with an unknown `reason` is stored without it and changes no more than a check with none.
- A Gateway that is old and sends no `reason` is handled: a failed check with no reason sets "not working", as today. It never shows the login help beyond the case of no Check_Round.

## Testing

Existing tests change in one place only. `apps/api/src/controllers.test.ts` line 41 (`roomba(true).signature` is not `roomba(false).signature`) tests the behaviour Requirement 2.1 replaces. It becomes a test that the two signatures are equal, and a new test shows a part added, removed or changed changes it. Every other existing test passes unchanged; if one fails, the build stops and asks.

New tests, by requirement:

- Connected, with a fixed clock (Requirements 1.1 to 1.5): a pure test of the projection for a Gateway device online with a pass, online with only failures, offline, never checked; a board's device unchanged.
- Signature (2.1 to 2.3): a flaky check does not change it; a part added, removed, or another model does. A database test shows `confirmed_at` is kept after a report whose checks differ and cleared after a part changes.
- Checks at report time (2.5 to 2.8): a database test that a pass sets `available`, a fail `unavailable`, `unreachable` changes nothing, a Gateway action's pass records the result without `available`, and `confirmFound` still adds the capabilities and applies the checks.
- Gateway program (3.1): `npm run test:gateway` tests that a refused login gives `login`, an unreachable cloud gives `unreachable`, and a missing code gives none.
- Login help (3.2 to 3.4): component tests for no round, a passing round, a `login` round and an `unreachable` round.
- Groups (4.1 to 4.8): a database test of the registry check (accepts none, refuses each malformed form); a pure test of `cardRows` with the lock's entry and with a camera-shaped entry, including no reading yet; a test that the Channel's capabilities still list each event on its own.
- Hide (5.1 to 5.8): a database test for the function (owner only, read only, another World refused, survives a new report); Channel tests that a hidden event does not wake a Mate or appear in abilities, latest or unreported readings and that its Observation is still stored; a component test of the Hidden senses fold.
- A property test over `cardRows`: every shown sense appears exactly once, and no hidden sense appears.
- The existing row-level security, tenant-isolation and transaction-runner tests pass unchanged.
