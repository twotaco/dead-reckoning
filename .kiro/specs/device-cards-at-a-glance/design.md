# Design Document: Device Cards at a Glance

## Overview

Everything a short card needs is already stored. The card is long because `DeviceCard` in `apps/mission-control/src/MakerPages.tsx` draws every fact at once. This story changes four things:

1. **A summary card.** A pure function turns a device from the world snapshot into the card's few facts. The card draws only those and Open.
2. **A device page.** A device gets its own address. The pieces the card used to hold move there, in the same order every time.
3. **One Use_State per capability.** In use, Not using and Not on this device are worked out from two columns that already exist (`owner_enabled`, `hidden_by_owner`). One new function sets both together. No column is added. Each state has one control: a switch on each row for In use and Not using, a menu for Not on this device, and Put back in Advanced.
4. **Verb chips** read the `verbs` that Find a device model adds to each capability's registry entry.

```text
 world snapshot ──▶ projectDevice (adds use, verbs per capability) ──▶ cardSummary(device)  ──▶ Device_Card
                                                                   └─▶ pageSections(device) ──▶ Device_Page
                                                                         ├ Test it (TryPanel, status lines, Connection test)
                                                                         ├ What it can do (cardRows, use menu)
                                                                         ├ Activity (readings, Channel lines)
                                                                         └ Setup (the device and its Mate, Connection, Advanced)

 owner switch, menu or Put back ──▶ PUT …/capabilities/:name/use ──▶ app.set_capability_use ──▶ owner_enabled + hidden_by_owner
                                                                                 │
                           Channel (#capabilities, readings, triggers) and apply_device_checks read them
```

## What already exists

| Piece | Where | What this story does with it |
|---|---|---|
| The device card | `DeviceCard` in `apps/mission-control/src/MakerPages.tsx` | Rebuilt as the summary. Its edit form, connect line, held-board panel, "Looks right" panel, Try it panel, confirm dialogs and Mate form move to the page or stay as they are. |
| Capability rows, grouped | `DeviceAbilities` in `MakerPages.tsx`, `cardRows` in `apps/mission-control/src/card-rows.ts` | `cardRows` is reused for What it can do. `DeviceAbilities` moves to the page and loses its Hide links and "Hidden senses" fold. |
| Per-action switch | `owner_enabled`; `app.set_capability_switch` (`...057`); `PUT /api/worlds/:environmentId/devices/:id/capabilities/:name/switch` | Stays. The new function writes the same column. |
| Hidden senses | `hidden_by_owner` and `app.set_capability_hidden` (`...062`); `PUT …/hidden`; the Channel's filters in `packages/postgres/src/channel-repository.ts` (lines 460, 575, 607, 628) and `episode-repository.ts` line 105 | The column and its filters stay and now also mean Not on this device for an action. The route and function stay, unused by the card. |
| Checks written to capabilities | `app.apply_device_checks` (`...063`) | Skips a capability whose `hidden_by_owner` is true. |
| Verbs per capability | `verbs` in `catalog.device_model.capability_definitions`, added by Find a device model (`.kiro/specs/find-a-device-model/`, migration `1762100000066`) | Read only. This story needs that migration merged first. |
| Connected, login help, reach | `projectDevice` in `apps/api/src/animates-world.ts`; `GatewayReach`, `needsLogin`, `lastReachable`, `failingChecks` in `apps/mission-control/src/Gateways.tsx`; `boardLine` in `Platform.tsx` | `needsLogin` and the failing checks move to Connection. `boardLine` and the Gateway lines are no longer on the card. |
| Safety sections and a missed-return alert | `ReturnSafetyPanel`, `ReturnSafety` (`ReturnSafety.tsx`, `GET /api/worlds/:id/devices/:id/return-policy`), `BoundedMovement.tsx`, `DeviceSafety` | Move into the Advanced fold unchanged. The alert is also read for the card (see below). |
| A device's last action | `device.lastAction` (`DeviceActionView`) and `ActionStatus` in `MakerPages.tsx` | Used for the last-event line. |
| Reading time and value per capability | `readingAt`, `latestValue` from `packages/postgres/src/world-repository.ts` | Used for the last-event line and Activity. |
| Address and routing | `routeFor`, `WORLD_PAGE`, `worldAddress`, `Route` in `apps/mission-control/src/Platform.tsx`; the API's `setNotFoundHandler` in `apps/api/src/server.ts` serves `index.html` for any non-API path | A second pattern for the device page. No server change. |
| Status words, times | `STATUS_LABELS`, `formatWhen`, `readingAge` in `Platform.tsx` | Reused. |

## The summary

`cardSummary(device, now)` is a pure function in a new file `apps/mission-control/src/device-summary.ts`. It reads a snapshot device and returns the card's facts. It names no device, model or capability.

- **useOf(capability)**: `not_on_device` when `hidden` is true; otherwise `not_using` when `enabled === false`; otherwise `in_use`. This is the one place the rule lives. The projection sends `use` and the card reads it.
- **status**: paused gives "Paused". Otherwise `connected` (Tidy device cards: a Gateway device is connected while its Gateway is online and its last round passed; a board's device while its board is online; a direct device while it reports) gives "Online, heard N ago". N is the newest of `board.lastSeenAt`, `gateway.lastSeenAt` and `lastReportedAt`. Not connected and heard before gives "Offline, last heard N ago". Never heard gives "Not connected yet".
- **chips**: the distinct `verbs` of capabilities that are `in_use`, in the order of `VERBS` (Find a device model, `apps/mission-control/src/registry-find.ts`).
- **counts**: actions = capabilities with kind `action` whose use is not `not_on_device`; allowed = those `in_use`; all = capabilities not `not_on_device`; tested = those among all with status `available`.
- **last**: the newest Notable_Event: `lastAction.at`, or the `readingAt` of a capability that is not `not_on_device` and has at least one verb, as one line; null when none. A battery or status reading (no verbs) is never the last event.

Two shortcuts are named: `connected` is computed in `projectDevice` today and is sent to the card as `device.connected`, so the summary reads it and does not repeat the rule. A reading's line uses the capability's summary and `latestValue`, so a reading with no value shows only its summary.

## The alert strip

The strip needs a missed-return alert, which the snapshot does not carry: `ReturnSafety` fetches it from `GET …/devices/:id/return-policy`. The card gets a small component `DeviceAlerts` that makes the same request through the same helper and draws only the alert and the login line. Offline is the Status_Line's job and is not repeated in the strip. It is the one extra request a card makes, and it is made only for a device whose model supports return safety (`view.supported`, the check `ReturnSafetyPanel` already makes). The alert text is `ReturnSafetyPanel`'s own `return-alert` block, moved into an exported `MissedReturnAlert` so the card and the page draw one thing.

*Shortcut: one request per supporting card, not a snapshot field. Upgrade if a World has many devices that support return safety.* The alternative is to add the alert to the snapshot. It is not chosen because it changes the snapshot's read path and the Safe Return Home story owns that alert.

## Use states

No column is added. The two existing columns give the three states:

| Use_State | `owner_enabled` | `hidden_by_owner` |
|---|---|---|
| In use | true | false |
| Not using | false | false |
| Not on this device | false | true |

`app.set_capability_use(target_environment_id uuid, target_provider_id uuid, capability_name text, use text)` is a new `SECURITY DEFINER` function in migration `1762100000067_device_cards_at_a_glance.sql` (the next free number after Find a device model's `...066`; confirm at build time). It is written like `app.set_capability_switch` and `app.set_capability_hidden`:

- Only the owner: `app.interactive_role_allows(organization_id, ARRAY['administrator'])`, `app.principal_has_environment_scope`, and `app.operation_is('action_approval')`, as the switch does.
- `use` must be one of the three, else a plain error. A missing capability raises `P0002` as the switch does.
- It sets both columns as the table says, bumps `version`, and when the result is not In use, expires the device's waiting, unclaimed actions for that capability exactly as `set_capability_switch` does when it turns an action Off.
- `REVOKE ALL … FROM PUBLIC`, `GRANT EXECUTE … TO dead_reckoning_runtime`. No grant on a table, no policy changed.

The migration changes no data. `useOf` checks `hidden_by_owner` first, so a sense hidden before this story reads as Not on this device with no data change (Requirement 7.11). A sensitive action that starts Off (`owner_enabled` false at its first row, `world-setup-repository.ts` line 346) reads as Not using, as Requirement 7.2 says.

A new route `PUT /api/worlds/:environmentId/devices/:providerId/capabilities/:name/use` with `{ use }` sits next to the switch and hidden routes in `apps/api/src/app.ts` and `user-worlds.ts`, with `WorldSetupRepository.setCapabilityUse`. The old two routes stay, because their tests pass unchanged and the Control_Switch is still shown on the page.

### What a Use_State changes

- **Mates** (Requirement 7.3, 7.6). `ChannelRepository.#capabilities` (line 628) filters `NOT c.hidden_by_owner`. It becomes `NOT c.hidden_by_owner AND (c.kind NOT IN ('read', 'query') OR c.owner_enabled)`. For an action `owner_enabled` is already what keeps it from a Mate, as the switch says. The three observation filters (lines 460, 575, 607) and `episode-repository.ts` line 105 match a hidden capability by name; each also matches a read capability with `owner_enabled` false. Exact text is found in task 1.1. Observations are still stored, so putting a sense back loses nothing.
- **Checks** (Requirement 7.6). `app.apply_device_checks` skips a capability with `hidden_by_owner`. Not using does not skip checks: its status stays truthful.
- **The snapshot.** `projectDevice` sends `use` on each capability, and `verbs` read from the registry definition. The existing `enabled` and `hidden` stay for the old tests.

## The card

```text
┌──────────────────────────────────────────────┐
│ Missed return: Moulder. …           (strip)  │
│ [icon] Moulder                               │
│ iRobot Roomba 960 · sunroom                  │
│ Online, heard 3 min ago                      │
│ (Avatar) Moulder                             │
│ Moves  Sees  Measures                        │
│ 4 of 6 actions allowed, 6 of 10 tested       │
│ Last: Moulder asked to drive 40 cm, done.    │
│ [Try it] [Send home] [Open]                  │
└──────────────────────────────────────────────┘
```

`DeviceCard` keeps its local state and effects that Try it and the busy poll need. Send home is hidden when its action is Not on this device, and shown unavailable with "Switched off" when it is Not using. The card is drawn only for a Member: the public World page keeps its Mate cards and draws no Device_Card. It stops drawing the board line, `GatewayReach`, `TuyaSteps`, the connect line, the held-board panel, the Found panel, `DeviceAbilities`, the safety sections, and the Edit, Pause, More and Remove buttons. All of those are drawn by `DevicePage`. Where the card could be in a state that needs the owner (a board held, a part to confirm, a connect line waiting), the Alert_Strip says "Needs you: open it" and links to the page. This replaces drawing the panels on the card; nothing is lost.

## The device page

- **Address.** `/worlds/<slug>/devices/<device id>`. `Route` gains `` `/worlds/${string}/devices/${string}` ``, with a pattern `DEVICE_PAGE = /^\/worlds\/([a-z0-9-]{2,40})\/devices\/([0-9a-f-]{36})$/iu` next to `WORLD_PAGE`, and `deviceAddress(route)` next to `worldAddress`. `routeFor` returns the route for a match. The World page's Crew tab stays at `#crew`.
- **Loading.** The page uses the World's snapshot (`loadWorld`) that the World page already loads, and finds the device in it. A device not in the snapshot, a snapshot the viewer cannot read, or a public visitor gives the "not found" state, which is the same for all three (Requirement 6.6). It links back to the Crew tab for a Member and to the public World page for a visitor.
- **The World's look.** The page is rendered inside the World page's frame, the same component that wraps the Channel, Mates and devices and Episodes tabs, so it wears the World's skin, backdrop and the Platform_Look top bar, and inherits the World template's spacing, card, field and button rules. It adds no colours or fonts of its own. A "Back to Mates and devices" link sits above the summary.
- **Components.** `DevicePage` in a new `apps/mission-control/src/DevicePage.tsx` draws the five sections. It reuses `DeviceAbilities` (moved, with a use menu in place of the Hide link), `GatewayReach`, `FoundPanel`, `HeldBoardPanel`, `ConnectLine`, `TryPanel`, `ActionStatus`, `DeviceSafety`, `MateForm`, `DeviceForm`, `ConfirmDialog` and `PortraitDialog`. These are exported from `MakerPages.tsx` where they are not already, with no change to them.
- **What it can do.** `cardRows` over capabilities whose use is not `not_on_device`. Each row has the status it has today, one Use_Switch, and a "…" menu with one choice, "This device doesn't have it". On an action the Use_Switch is the Control_Switch ("Its Mate may do this"); on a sense it is labelled "Its Mates notice this". Both call the `use` route with `in_use` or `not_using`; the menu calls it with `not_on_device`. A Group_Row's switch and menu set every sense in the group. There is one control for each state, so two controls can never disagree (Requirement 7.4).
- **Permissions beside their capability.** Bounded movement's "Let its Mate propose short moves" checkbox, which is a permission and not a limit, is drawn in What it can do under the movement capability it governs, with its current behaviour and route unchanged. Only its numeric limits go to Advanced.
- **Tabs (owner's change, 24 November 2026).** Under the summary, a row of tabs drawn like the World's own tabs, each a link to its `#hash`: `#test`, `#can-do`, `#activity` and `#setup`, none of them a World tab's name. `useDeviceTab` reads and writes the hash; `deviceTabOf(hash, owner)` gives the tab, falling back to the first the viewer has. Every tab's panel is drawn and the ones not shown are `hidden`, so a half-typed form in Setup keeps its words. A `SectionsOpen` context makes `Fold` draw an open panel with its title inside a tab; Advanced passes `keepFolded`. On a phone the tabs sit in a grid, two by two, or three across for a Member. The Alert_Strip's login and "Needs you" links open `#setup`.
- **Test it.** `TryPanel` drawn `inline`, with no Cancel, and with `tryState`'s reason passed as `unavailable`, which disables Start and says the reason. Then Send home, `ActionStatus`, the Return safety and Bounded movement status lines ("Return policy: ready", "Checked on this device: passed …", "Home: its board confirmed it's on the dock", "Ready: its Mate can propose short moves"), and `ConnectionTest`: "2 of 3 worked, 20 min ago.", each failed check listed, and the rest under "The 2 that worked".
- **Activity.** When it last reported, the newest readings (`readingAge`), and the device's lines in the Channel.
- **Connection.** `GatewayReach` without its duplicate lines: the card no longer draws the Status_Line twice, so the page draws one "Reached through X, online" line from `gateway` or `board`, then the update command and `needsLogin`'s command and `TuyaSteps`.
- **Advanced.** A `<details>` closed by default with three parts.
  - **Safety limits.** When `isDefaultLimits` (no setting has `requestedValue`, `pendingValue` or `activeValue` different from `modelDefault`), one line "Using safe defaults" and a "Change limits" button; the fields are drawn only after it is pressed. Otherwise, the changed limits listed with their values, and the fields. Each limit is one labelled field with its unit beside it and "20 to 80, default 30" as a hint under it. The Allowed, In force and Yours table is replaced by this; when `activeValue` differs from the owner's value, the field says "Waiting for the device: N now" under it. `ReturnSafetyPanel` and `BoundedMovement` keep their requests, validation and save buttons; only their markup changes.
  - **Capability names**, such as `tuya.event.unlock-card`, beside each capability's summary.
  - **Not on this device**, each with Put back, which calls the `use` route with `in_use`.

`cardWeight` and `byWeight` (card ordering in the Crew list) are left alone. Cards are now about equal in height, so the ordering is harmless.

## Verbs on the card

`projectDevice` copies each capability's `verbs` from its registry definition, the way it copies `card` today. The summary orders chips by `VERBS` in `apps/mission-control/src/registry-find.ts`, which that story creates; this story imports it and defines no second list. A capability whose definition has no `verbs` sends none.

## Decisions the epic did not settle

Items 6 to 10 were settled with the owner on 20 November 2026.

1. **"Tested".** The Count_Line's "tested" means a capability whose status is `available`, which `STATUS_LABELS` already calls "Tested". A capability that is not connected is not tested.
2. **Where the alert comes from.** One extra request per card that supports return safety, as above, over a snapshot field.
3. **The old routes and columns.** The switch and hide routes and functions stay. Removing them is a later clean-up and is not needed here.
4. **A hidden sense that reports.** It stays stored (Tidy device cards 5.4) and shows nowhere until put back.
5. **Order of Verb_Chips.** The Find a device model order, not alphabetical.
6. **One control for each state.** A switch for In use and Not using on every row, senses included, and a menu for Not on this device. Not a three-choice menu beside a switch, which would be two controls for one setting.
7. **Limits stay folded until asked for.** "Using safe defaults" and Change limits, with one field per limit, in place of the three-column table.
8. **Permissions are not limits.** "Let its Mate propose short moves" sits with the capability; the status lines sit in Activity and checks.
9. **Public visitors see Mate cards only.** As today. No Device_Card, no Open, and a device address gives them the not-found state.
10. **The last-event line skips housekeeping.** A battery or status reading is never the card's last event; the verb tags decide.

## Testing

- Property tests: `useOf` is total and `in_use` only when both columns are at their defaults (Property 1); the counts satisfy `allowed <= actions <= all` and `tested <= all` for any capability list (Property 2); the chips are the distinct verbs of in-use capabilities, in order (Property 3); the Status_Line is a function of paused, connected and the newest time only (Property 4); the last event is never a reading from a capability with no verbs or one that is Not on this device (Property 5).
- Database tests with `POSTGRES_TEST_DATABASE_URL`: `app.set_capability_use` for each state, a refused member, a refused other device or World, waiting actions expiring, Not using keeping a sense's observations and giving it to no Mate, Not on this device skipping a check, and the Down section.
- API tests for the route and for `use` and `verbs` in the snapshot.
- Component tests: the card shows only the summary; a missed return shows the strip; an offline device shows no strip line for it; no Hide link exists; Send home is hidden or switched off by its action's state; a public visitor's World page draws no Device_Card and a device address gives them the not-found state; the page shows the back link and its five sections; each row has one switch and a one-choice menu, and each calls the route with the right state; the movement permission is in What it can do; Advanced shows "Using safe defaults" and no fields until Change limits, one field per limit with its hint, and "Waiting for the device" only when the values differ; the layout is the same for a camera-shaped, a lock-shaped and a robot-shaped entry.
- Screenshots for the owner, at 1440 and 390 pixels wide, under Dead Reckoning's skin and with no skin: the Mates and devices tab with Moulder's and the lock's cards, Moulder's device page with Advanced closed and open, Change limits pressed, the lock's page with the doorbell Not on this device, and the public World page.
- Existing tests that check behaviour this story replaces are changed only where Requirement 7.11 or Requirement 1.1 says, and each is listed in the pull request with its requirement.
