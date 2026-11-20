# Design Document: Find a Device Model

## Overview

The registry page already has every fact it needs about a model except two: what each capability does, in words a maker would search for, and a short type that groups "Camera" with "Outdoor pan-tilt camera". This story adds those, a `verbs` list on a capability's registry definition and a `device_type` on each model, and then does all the finding in the browser, over the list the page already loads.

Four parts:

1. **Verbs and types in the registry.** A capability definition may carry `verbs`. A trigger refuses a malformed list. Each model gets a `device_type` from a fixed list. A migration tags every curated capability and types every curated model. The propose form asks for both.
2. **A pure module for finding.** `registry-find.ts` holds the search, the filters and the order as plain functions over the model list, with no React and no clock.
3. **The Registry_Page.** The search box, the four filters, short cards that open, and the empty result.
4. **The MCP.** `inspect_registry` returns each model's `type` and each capability's `verbs`.

One column is added, `catalog.device_model.device_type`. No table, grant on a table, or policy is added. No new endpoint is added. The page still makes one request.

## What already exists

- **The list and the page.** `Registry` in `apps/mission-control/src/Platform.tsx` renders `world.registry.filter(model => model.id !== BUILT_MODEL)` as `.pp-model` cards in `.pp-model-grid`, then `ProposeModel`. The card shows the kicker (`Proposed by a maker` or `Curated`, then the category), the name, the connection label, the connection detail, the ways to connect when there are two or more, every capability, the notes and `proofLabel(model)`. `DeviceModel` and `proofLabel` are exported from the same file. `connectionLabel` gives the words for a `ConnectionType`.
- **Where the list comes from.** `apps/api/src/animates-world.ts` maps `snapshot.registry` to the view's `registry` (about line 528). `packages/postgres/src/world-repository.ts` loads each model with `capability_definitions` passed through as it is stored (`RegistryDeviceModel`, line 10, and the query near line 229), and `provenCapabilities` from `catalog.device_model_proof()`. A key stored on a capability definition therefore reaches the repository's type for free; it is dropped only by the explicit field list in `animates-world.ts`.
- **Capability definition keys.** A definition already carries optional `command`, `sensitive`, `reports`, `trigger`, `card` and `action`. Each optional key that needs one has a registry check on `catalog.device_model.capability_definitions`: `catalog.check_card_entries()` (migration `1762100000062_tidy_device_cards.sql`) is the nearest model, a `BEFORE INSERT OR UPDATE OF capability_definitions` trigger that skips a definition without the key.
- **Proposing a model.** `ProposeModel` and `capabilityBody` in `apps/mission-control/src/MakerPages.tsx` build the body; `UserWorldsService.proposeModel` in `apps/api/src/user-worlds.ts` passes `name`, `kind`, `summary`, `command`, `sensitive`, `reports` and `action` through; `catalog.propose_device_model(...)` (migrations `...008` and `...034`) checks name, kind and summary and stores the capability objects as given, so the trigger sees `verbs` on a proposal without a change to the function. `ProposeModel` takes its starting model name from `?found=` in the address.
- **The MCP.** `inspect_registry` is `app.agent_inspect_registry(search, max_rows)` (migration `...043_agent_setup_tools.sql`), read by `PgAgentReadRepository.inspectRegistry` and projected by `inspectRegistryProjector` in `packages/domain/src/agent-connection/setup-projectors.ts`. Its tool text is in `apps/api/src/mcp/setup-tools.ts`.
- **Tests that touch this.** `Platform.test.tsx` "lists registry device models without household details" renders the registry and expects the model name, a capability name, "Proposed by a maker" and "Not yet proven on a real device". All four stay true (Design, Testing). `apps/api/src/mcp/read-tools.integration.test.ts` reads `inspect_registry`.

What is new:

- `verbs` on capability definitions, the trigger `catalog.check_verb_entries()`, the function `catalog.capability_verbs()` that returns the allowed Verbs, and the backfill, all in migration `1762100000066_capability_verbs.sql`.
- In the same migration: the column `catalog.device_model.device_type`, the function `catalog.device_types()`, the backfill of every curated model's type, and a ten-argument `catalog.propose_device_model` that takes the type.
- `apps/mission-control/src/registry-find.ts` and its tests.
- The Verb labels, `VERBS`, and the type labels, `DEVICE_TYPES`, in the same file.
- A `verbs` field on the web app's and the API's registry capability types and on the MCP's result, and a `type` field on their models.
- The search box, filters, short and open card, empty result and starting name on `Registry`; the type and Verb choices on `ProposeModel`.

## The Verbs

| Slug | Label | Meaning |
|---|---|---|
| `sees` | Sees | takes pictures or reports what a camera notices |
| `hears` | Hears | picks up sound |
| `moves` | Moves | drives, pans, tilts or reports where something went |
| `measures` | Measures | a temperature, humidity, pressure, level or battery reading |
| `unlocks` | Unlocks | opens a lock or reports who opened it |
| `alerts` | Alerts | an alarm, a doorbell, a break-in report, or silencing an alarm |
| `switches` | Switches | turns something on and off |
| `sounds` | Sounds | plays a sound, a chime or a siren |

Eight, not six: the epic lists six "such as". Switches is needed for `local.action.bounded-on-then-off`. Sounds is needed for the Roomba's Find (it plays a sound, it does not move), and the coming speaker and siren stories use it too. A housekeeping capability, such as a battery level or a robot's status, carries an empty list, so Measures finds thermometers and not every device with a battery. `pi.usb.serial-relay` passes commands to a USB device and is housekeeping too. The list lives in two places by design: the SQL function `catalog.capability_verbs()` is the authority that refuses a bad entry, and `VERBS` in `registry-find.ts` holds the labels. A database test (see Testing) reads the function and compares it with `VERBS`, so the two cannot drift.

## The registry

### The check

`catalog.check_verb_entries()` runs on `catalog.device_model.capability_definitions` as `BEFORE INSERT OR UPDATE OF capability_definitions`, written like `catalog.check_card_entries()`. For each definition that has a `verbs` key it refuses, with SQLSTATE `23514` and a message that names the capability (`who`):

| Case | Message |
|---|---|
| `verbs` is not an array | `the verbs of <who> must be a list` |
| the list has more than three | `<who> has more than three verbs` |
| an item is not one of `catalog.capability_verbs()` | `<who> has a verb that is not one of: sees, hears, ...` |
| an item is repeated | `<who> repeats a verb` |

A definition without `verbs` passes. Proposals that arrive through `catalog.propose_device_model` hit the same trigger, so Requirement 3.7 needs no change to that function. The API turns a `23514` into the message the maker sees the way it does for `card` and `action` today.

### The backfill

The migration sets `verbs` on every capability of every curated model, by capability name (one `UPDATE catalog.device_model`, rebuilding `capability_definitions` with `jsonb_agg ... WITH ORDINALITY` so order is kept, and adding `verbs` only where it is missing):

| Capability name | Verbs |
|---|---|
| `rtsp.frame-observation`, `onvif.event-observation`, `pi.camera.frame-observation`, `pi.camera.take-picture` | `sees` |
| `onvif.ptz-control`, `local.action.bounded-start-stop`, `local.action.dock`, `local.telemetry.robot-path` | `moves` |
| `pi.sound.level` | `hears` |
| `gpio.reading.temperature`, `gpio.reading.humidity`, `i2c.reading.temperature`, `i2c.reading.humidity`, `i2c.reading.pressure`, `onewire.reading.temperature`, `tuya.reading.temperature`, `tuya.reading.humidity`, `tuya.reading.smoke-level` | `measures` |
| `tuya.event.unlock-fingerprint`, `-password`, `-temporary`, `-card`, `-app`, `-request`, `tuya.action.remote-unlock` | `unlocks` |
| `tuya.event.lock-alarm`, `tuya.event.hijack`, `tuya.event.doorbell`, `tuya.reading.alarm-state`, `tuya.action.alarm-mute` | `alerts` |
| `local.action.bounded-on-then-off` | `switches` |
| `local.action.find` | `sounds` |
| `tuya.reading.battery`, `tuya.reading.battery-percentage`, `tuya.reading.battery-state`, `local.telemetry.robot-state`, `pi.usb.serial-relay` | none (`[]`): housekeeping |

The task that writes the migration reads the capability names of every curated model on `origin/main` first (the list above was read from migrations `...001` to `...063`, and checked against a database with every migration applied on 20 November 2026) and adds any it finds missing; the test in Requirement 3.4 fails if a curated capability has no `verbs` key or a curated model has no Verb at all. A capability that carries a name the table does not know is left as it was. A lock's `unlock_temporary` event and a camera's motion event keep one Verb each; none of the table's rows needs two, though a definition may carry up to three.

The backfill touches only `catalog.device_model.capability_definitions` on curated rows. Capabilities already copied onto a World's devices do not carry `verbs` and do not need to: the registry page reads the model.

### The type

`catalog.device_model` gains `device_type text NOT NULL DEFAULT 'other'`, with a check that it is one of `catalog.device_types()`, an immutable function returning the nine slugs in the Glossary's order. The migration types every curated model by slug:

| Model slugs | Type |
|---|---|
| `bme280`, `bmp280`, `dht22`, `ds18b20`, `tuya-temperature-humidity` | `sensor` |
| `raspberry-pi-camera`, `tplink-tapo-c520ws` | `camera` |
| `tuya-door-lock` | `lock` |
| `tuya-smoke-alarm` | `alarm` |
| `irobot-roomba-960`, `irobot-braava-jet-m6` | `robot` |
| `smart-light-switch` | `switch` |
| `raspberry-pi-zero-w` | `board` |
| `something-built` | `other` (not listed on the page) |

`category` is unchanged and stays the exact description shown under the name ("Outdoor pan-tilt camera", "Robot vacuum").

A ten-argument `catalog.propose_device_model(..., model_connections jsonb, model_type text)` is added beside the nine-argument form from `...034`. It refuses a type not in `catalog.device_types()` with `23514` and "the type must be one of: sensor, camera, ...", calls the nine-argument form, and sets `device_type` on the row it returns, in the same transaction. It has the same `SECURITY DEFINER`, `search_path`, `REVOKE ... FROM PUBLIC` and `GRANT EXECUTE ... TO dead_reckoning_runtime` as the nine-argument form. `UserWorldsService.proposeModel` calls the ten-argument form. The eight- and nine-argument forms stay, so any other caller gets `other`.

### `inspect_registry`

`app.agent_inspect_registry(text, integer)` is replaced (`CREATE OR REPLACE`, a copy of the form in `...043` with two changes): each model object gains `'type', device_type`, and each capability object gains `'verbs', coalesce(cap.value -> 'verbs', '[]'::jsonb)`. Nothing else in it changes: the same scope check, limits, search (manufacturer, model and category) and order. `RegistryView` gains `type: string` on each model and `verbs: readonly string[]` on each capability, and `inspectRegistryProjector` gains `type: text(20)` and `verbs: { maxItems: 3, array: text(20) }`. The tool text in `setup-tools.ts` gains one sentence (Requirement 7.3).

## Finding, in the browser

`apps/mission-control/src/registry-find.ts` has no React and no clock. It exports:

```ts
export const VERBS: readonly { slug: string; label: string }[];
export const DEVICE_TYPES: readonly { slug: string; label: string }[];
export type Finder = { query: string; type: string | null; verb: string | null; connection: ConnectionType | null; proven: boolean };
export const NO_FINDER: Finder;
export function findModels(models: readonly DeviceModel[], finder: Finder): readonly DeviceModel[]; // filter, then order
export function modelVerbs(model: DeviceModel): readonly string[];        // each verb once, in VERBS order
export function modelTypes(models: readonly DeviceModel[]): readonly string[]; // each type present, in DEVICE_TYPES order
export function verbsPresent(models: readonly DeviceModel[]): readonly string[];
export function isFiltered(finder: Finder): boolean;
```

- **Text.** `modelText(model)` joins the manufacturer, model, the type's label, category, `connectionDetail`, each `connections[].summary`, every capability's `summary`, and the label of each Model_Verb, in lower case. `query` is split on whitespace; a model matches when every word is a substring of its text (Requirement 1.2). An empty query matches all. Capability names and notes are not in it (Requirement 1.5), so a search for "Tuya" finds models made by Tuya or reached through Tuya's cloud, and not a note that mentions it.
- **Filters.** Type compares `model.type`; a type the web app does not know counts as `other`. Verb checks `modelVerbs`. Connection compares `model.connection`. Proven is `provenCapabilities > 0`. All must hold (Requirement 2.6).
- **Order.** Proven first, then `manufacturer` then `model` with `localeCompare(..., undefined, { sensitivity: "base" })`, then `id`, so the order is total and does not depend on the input order (Requirement 5).
- `DeviceModel.type` (`string`) and `DeviceModel.capabilities[].verbs` (`readonly string[]`) are optional; a missing type is `other`, and `modelVerbs` drops anything not in `VERBS`, so an old API response still renders.

## The Registry_Page

`Registry` keeps one `useState<Finder>`. It renders, in this order:

1. The header, as today.
2. A search box (`type="search"`, labelled "Search device models", placeholder "A maker, a model, or what it does"). Under it, in a `.pp-find` block using the plain pages' field and chip styles from `plain-pages.css`: a row of Verb chips labelled "Can", one `<button aria-pressed>` per Verb present, which wraps on a phone; then the type and connection selects and the proven checkbox. A chip or toggle is toggled from the current state, not from `event.target.checked`.
3. A line: "12 of 40 device models", and "Clear" when `isFiltered`.
4. The grid of Model_Cards, or the empty result.
5. `ProposeModel`.

**The card.** Each model is a `<details className="device-card pp-model">`. The `<summary>` holds what shows by default: the kicker (the type's label, with the small "Proposed by a maker" label beside it when `origin === "proposed"`), the name, the category under it when it is not just the type's label, the connection label, the Verb tags as `<ul class="pp-verbs">` chips (plain labels, not buttons, since a `<summary>` cannot hold a control), and the "Proven on a real device" badge for a Proven_Model. The body holds what the card showed before, unchanged: connection detail, ways to connect, the capability list (kind, summary, `code` name), notes, and `proofLabel`. A native `<details>` gives keyboard and screen-reader behaviour with no state of ours, and its closed body is still in the markup, so the page's existing test finds `rtsp.frame-observation` in it. **The grid.** `.pp-model-grid` becomes a row grid (`display: grid`, `grid-template-columns: repeat(auto-fill, minmax(18rem, 1fr))`, `align-items: start`), in place of flowing columns, so opening a card makes its own row taller and never moves another card to a different column (Requirement 4.7). `plain-pages.css` gains `.pp-find`, `.pp-verbs` and the summary's layout.

**The empty result.** When `findModels` returns nothing and the registry has models: "No device models match “<query>”." (without the query part when only filters are set), with a button "Add a device model". The button sets `startName` to the trimmed query and scrolls `#propose-title` into view. `ProposeModel` takes a new optional prop `startName`; when it changes and the form's model field is empty, the form sets the model field to it. The form is not remounted, so nothing the maker already typed is cleared or replaced (Requirement 6.3). `?found=` still sets the starting name as it does today. When signed out, `ProposeModel` already shows its sign-in prompt, so the button leads there (Requirement 6.4). When the registry has no models, the search and filters are not rendered (Requirement 6.5).

**ProposeModel.** The form gains a "Type" select of `DEVICE_TYPES`, required, beside the existing category field, which is relabelled "Exact kind (optional detail)" without changing whether it is required. `CapabilityDraft` gains `verbs: string[]` (starting empty). Each capability fieldset shows the eight Verbs as checkboxes in a group labelled "What it does (leave empty for battery or status)", toggled from the draft's current list. The form refuses to submit while any capability has more than three, or no capability has any (one sentence in the form's error line). `capabilityBody` adds `verbs`, and the body gains `type`. `UserWorldsService.proposeModel` passes `type` to the ten-argument function. `UserWorldsService.proposeModel` passes `verbs` through as it does `action`; the trigger is the one check.

## Data flow

```
catalog.device_model.device_type, capability_definitions (verbs)
  ├─ world-repository.loadWorkspace → RegistryDeviceModel.capabilities[].verbs
  │     └─ animates-world.ts registry map (adds verbs) → GET world → Platform.tsx DeviceModel
  │           └─ registry-find.ts findModels → Registry cards
  └─ app.agent_inspect_registry → inspectRegistryProjector → inspect_registry
```

## Decisions the epic did not settle

These were settled with the owner on 20 November 2026.

1. **The Verb list.** Eight Verbs: the epic's six, Switches for `local.action.bounded-on-then-off`, and Sounds for the Roomba's Find and the coming speaker and siren stories. Lights is added with the Tapo bulb story.
2. **Housekeeping has no Verb.** A battery level, a robot's status and the Pi's USB relay carry an empty `verbs`, so a filter for Measures finds thermometers, not every device with a battery. Every curated model still has at least one Verb.
3. **Verbs are optional in the database and asked for in the form.** Making them required in the database would break every test and migration that inserts a model without them. The form asks for zero to three per capability and at least one across the model, and the migration tags every curated capability. A model proposed through an agent's draft without `verbs` is listed without tags and is found by search text and the other filters.
4. **A short fixed type, beside the category.** The categories are free text and already differ ("Environment sensor", "Temperature sensor", "Camera", "Outdoor pan-tilt camera"), so a filter built from them would list every spelling and split cameras in two. Each model gets one of nine types; the category stays as the exact description under the name. This adds one column and a ten-argument propose function.
5. **Verbs and type are set when a model is proposed or by migration.** Editing an existing model's verbs or type from the web app is out of scope, as `card` and `action` are today. shortcut: a wrong tag on a proposed model needs a migration, until models can be edited.
6. **Search text.** Maker, model, type, category, how it connects, what each capability does, and the Verb labels. How it connects is in because makers search "GPIO", "I2C" or "Home Assistant" to ask whether a device fits their setup. Capability names and notes are out.
7. **The MCP returns tags and type and does not search by them.** Its `search` still matches manufacturer, model and category, so an agent filters by what it reads. shortcut: no verb search in the tool, add it when an agent needs it.
8. **Add a device model never clears the form.** It sets the model name only when that field is empty.
9. **The Verb filter is chips; type and connection are selects.** The Verbs are the new idea, so they are visible without opening a menu. The card's own tags are labels, not buttons, because a `<summary>` cannot hold a control.
10. **Cards sit in rows.** The grid changes from flowing columns to rows, so opening a card does not move the others.
11. **The migration number is 1762100000066.** Migration 064 is World isolation's `world_scoped_references`, and pull request 107 (Mates choose when to speak, group 11) took 065 for `urge_step`. node-pg-migrate refuses a migration numbered before one already run, so if another merged story takes 066 first, renumber this one before it merges.

## Error handling

- A proposal whose `verbs` or type is malformed is refused by the database; the form shows the message and keeps what was typed (as it does for any refused proposal).
- A registry response from an older server has no `verbs` or `type`: every model has no Model_Verbs and is type Other, the what-it-can-do chips are not shown, and the page otherwise works.
- A model with no category shows only its type.
- A search that matches nothing never errors; it shows the empty result.

## Testing

Existing tests change in no place. `Platform.test.tsx` "lists registry device models without household details" keeps passing: the closed `<details>` body is in the markup, the proposed label stays, and the unproven line stays on the opened card. A new assertion that the word "Curated" is absent is added in a new test, not by editing that one. The row-level security, tenant-isolation and transaction-runner tests pass unchanged.

**Property tests (fast-check), on `registry-find.ts`:**

- **Property 1: filter soundness.** For any models and finder, every model returned satisfies the search words, type, verb, connection and proven filters, and no model that satisfies all of them is left out. Validates Requirements 1.2, 1.5, 2.2 to 2.6.
- **Property 2: an empty finder returns every model.** Validates 1.3.
- **Property 3: order.** The result lists every Proven_Model before every other, and within each group is sorted by manufacturer then model; shuffling the input leaves the output the same. Validates 5.1, 5.2.
- **Property 4: search is case and order blind.** Upper-casing the query, or reversing its words, gives the same result. Validates 1.2.
- **Property 5: the type list.** `modelTypes` lists each type present once, in `DEVICE_TYPES` order, and every model matches exactly one. Validates 2.2, 9.1.
- **Property 6: a definition with no `verbs`, or with zero to three distinct known Verbs, is accepted; anything else is refused**, in the database check (see below, with generated lists). Validates 3.1, 3.2.

**Rendering tests (Vitest, `renderToStaticMarkup`):** the short card's parts (kicker with the type label only, the category under the name when it differs, tags, connection, proven badge); the opened body's fields (Requirement 4.3); "Proposed by a maker" on a proposed model and no "Curated"; the Verb chips and the type select built from the list (only those present, in order); the count line and Clear; the empty result with and without a query, the button, and the signed-out case; the button setting the model name only when the field is empty; no search or filters with an empty registry; the propose form's type select and Verb choice, and that a model with no Verb is not submitted. The search, chips and filters update the list as state changes, tested with `react-test-renderer` or the existing event-driven pattern used by `tidy-device-cards.test.tsx`. A CSS test reads `plain-pages.css` and checks `.pp-model-grid` is a grid, not `columns` (4.7).

**Database tests (with `POSTGRES_TEST_DATABASE_URL` set):**

- The check accepts no `verbs` and an empty list, and refuses each malformed form in the table above, with the capability named. (3.1, 3.2)
- Every capability of every curated model has a `verbs` key, every curated model has at least one Verb, the battery and status readings have none, and every Verb is one `catalog.capability_verbs()` returns. (3.4, 3.5)
- `catalog.capability_verbs()` equals `VERBS`, and `catalog.device_types()` equals `DEVICE_TYPES`, in the web app (the test imports the lists). (3.8, 9.5)
- Every curated model has the type in the design's table; a `device_type` outside the list is refused. (9.1, 9.2)
- A proposal through the ten-argument `catalog.propose_device_model` stores its type and `verbs`; with a bad type or a bad Verb it is refused; the nine-argument form still works and gives `other`. (3.7, 9.4)
- `app.agent_inspect_registry` returns `type` on each model and `verbs` on each capability, an empty list when there are none, and nothing else new. (7.1, 7.2)

**API and MCP tests:** `UserWorldsService.proposeModel` passes `type` and `verbs` to the ten-argument function; the registry in `getWorld` carries `type` for each model and `verbs` for each capability; `inspect_registry` through the MCP route returns them, and its description mentions them (`read-tools.integration.test.ts` gains a case; its existing cases pass unchanged); the projector cuts a fourth Verb and a long one.

**Screenshots for the owner.** At 1440 and 390 pixels wide, in daytime and Kiroween: the registry with nothing typed, with a search ("temperature"), with the Unlocks chip and proven on, the Camera type, a search for "I2C", a card opened in the middle of the list with its neighbours in place, the empty result, and the propose form with its type and Verb choices.
