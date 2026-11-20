# Design Document: Find a Device Model

## Overview

The registry page already has every fact it needs about a model except one: what each capability does, in words a maker would search for. This story adds that fact, a `verbs` list on a capability's registry definition, and then does all the finding in the browser, over the list the page already loads.

Four parts:

1. **Verbs in the registry.** A capability definition may carry `verbs`. A trigger refuses a malformed list. A migration tags every curated capability. The propose form asks for them.
2. **A pure module for finding.** `registry-find.ts` holds the search, the filters and the order as plain functions over the model list, with no React and no clock.
3. **The Registry_Page.** The search box, the four filters, short cards that open, and the empty result.
4. **The MCP.** `inspect_registry` returns each capability's `verbs`.

No table, column, grant or policy is added. No new endpoint is added. The page still makes one request.

## What already exists

- **The list and the page.** `Registry` in `apps/mission-control/src/Platform.tsx` renders `world.registry.filter(model => model.id !== BUILT_MODEL)` as `.pp-model` cards in `.pp-model-grid`, then `ProposeModel`. The card shows the kicker (`Proposed by a maker` or `Curated`, then the category), the name, the connection label, the connection detail, the ways to connect when there are two or more, every capability, the notes and `proofLabel(model)`. `DeviceModel` and `proofLabel` are exported from the same file. `connectionLabel` gives the words for a `ConnectionType`.
- **Where the list comes from.** `apps/api/src/animates-world.ts` maps `snapshot.registry` to the view's `registry` (about line 528). `packages/postgres/src/world-repository.ts` loads each model with `capability_definitions` passed through as it is stored (`RegistryDeviceModel`, line 10, and the query near line 229), and `provenCapabilities` from `catalog.device_model_proof()`. A key stored on a capability definition therefore reaches the repository's type for free; it is dropped only by the explicit field list in `animates-world.ts`.
- **Capability definition keys.** A definition already carries optional `command`, `sensitive`, `reports`, `trigger`, `card` and `action`. Each optional key that needs one has a registry check on `catalog.device_model.capability_definitions`: `catalog.check_card_entries()` (migration `1762100000062_tidy_device_cards.sql`) is the nearest model, a `BEFORE INSERT OR UPDATE OF capability_definitions` trigger that skips a definition without the key.
- **Proposing a model.** `ProposeModel` and `capabilityBody` in `apps/mission-control/src/MakerPages.tsx` build the body; `UserWorldsService.proposeModel` in `apps/api/src/user-worlds.ts` passes `name`, `kind`, `summary`, `command`, `sensitive`, `reports` and `action` through; `catalog.propose_device_model(...)` (migrations `...008` and `...034`) checks name, kind and summary and stores the capability objects as given, so the trigger sees `verbs` on a proposal without a change to the function. `ProposeModel` takes its starting model name from `?found=` in the address.
- **The MCP.** `inspect_registry` is `app.agent_inspect_registry(search, max_rows)` (migration `...043_agent_setup_tools.sql`), read by `PgAgentReadRepository.inspectRegistry` and projected by `inspectRegistryProjector` in `packages/domain/src/agent-connection/setup-projectors.ts`. Its tool text is in `apps/api/src/mcp/setup-tools.ts`.
- **Tests that touch this.** `Platform.test.tsx` "lists registry device models without household details" renders the registry and expects the model name, a capability name, "Proposed by a maker" and "Not yet proven on a real device". All four stay true (Design, Testing). `apps/api/src/mcp/read-tools.integration.test.ts` reads `inspect_registry`.

What is new:

- `verbs` on capability definitions, the trigger `catalog.check_verb_entries()`, the function `catalog.capability_verbs()` that returns the allowed Verbs, and the backfill, all in migration `1762100000065_capability_verbs.sql`.
- `apps/mission-control/src/registry-find.ts` and its tests.
- The Verb labels, `VERBS`, in the same file.
- A `verbs` field on the web app's and the API's registry capability types and on the MCP's result.
- The search box, filters, short and open card, empty result and starting name on `Registry`; the Verb choice on `ProposeModel`.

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

Seven, not six: the epic lists six "such as", and the registry already has two capabilities that fit none of them (`local.action.bounded-on-then-off`, `pi.usb.serial-relay`). The list lives in two places by design: the SQL function `catalog.capability_verbs()` is the authority that refuses a bad entry, and `VERBS` in `registry-find.ts` holds the labels. A database test (see Testing) reads the function and compares it with `VERBS`, so the two cannot drift.

## The registry

### The check

`catalog.check_verb_entries()` runs on `catalog.device_model.capability_definitions` as `BEFORE INSERT OR UPDATE OF capability_definitions`, written like `catalog.check_card_entries()`. For each definition that has a `verbs` key it refuses, with SQLSTATE `23514` and a message that names the capability (`who`):

| Case | Message |
|---|---|
| `verbs` is not an array | `the verbs of <who> must be a list` |
| the list has none, or more than three | `<who> needs one to three verbs` |
| an item is not one of `catalog.capability_verbs()` | `<who> has a verb that is not one of: sees, hears, ...` |
| an item is repeated | `<who> repeats a verb` |

A definition without `verbs` passes. Proposals that arrive through `catalog.propose_device_model` hit the same trigger, so Requirement 3.6 needs no change to that function. The API turns a `23514` into the message the maker sees the way it does for `card` and `action` today.

### The backfill

The migration sets `verbs` on every capability of every curated model, by capability name (one `UPDATE catalog.device_model`, rebuilding `capability_definitions` with `jsonb_agg ... WITH ORDINALITY` so order is kept, and adding `verbs` only where it is missing):

| Capability name | Verbs |
|---|---|
| `rtsp.frame-observation`, `onvif.event-observation`, `pi.camera.frame-observation`, `pi.camera.take-picture` | `sees` |
| `onvif.ptz-control`, `local.action.bounded-start-stop`, `local.action.dock`, `local.action.find`, `local.telemetry.robot-path` | `moves` |
| `pi.sound.level` | `hears` |
| `gpio.reading.temperature`, `gpio.reading.humidity`, `i2c.reading.temperature`, `i2c.reading.humidity`, `i2c.reading.pressure`, `onewire.reading.temperature`, `tuya.reading.temperature`, `tuya.reading.humidity`, `tuya.reading.smoke-level`, `tuya.reading.battery`, `tuya.reading.battery-percentage`, `tuya.reading.battery-state`, `local.telemetry.robot-state` | `measures` |
| `tuya.event.unlock-fingerprint`, `-password`, `-temporary`, `-card`, `-app`, `-request`, `tuya.action.remote-unlock`, `tuya.reading.lock-state` | `unlocks` |
| `tuya.event.lock-alarm`, `tuya.event.hijack`, `tuya.event.doorbell`, `tuya.reading.alarm-state`, `tuya.action.alarm-mute`, `tuya.action.alarm-test` | `alerts` |
| `local.action.bounded-on-then-off`, `pi.usb.serial-relay` | `switches` |

The task that writes the migration reads the capability names of every curated model on `origin/main` first (the list above was read from migrations `...001` to `...063`) and adds any it finds missing; the test in Requirement 3.4 fails if one is left untagged. A capability that carries a name the table does not know is left as it was. A lock's `unlock_temporary` event and a camera's motion event keep one Verb each; none of the table's rows needs two, though a definition may carry up to three.

The migration touches only `catalog.device_model.capability_definitions` on curated rows. Capabilities already copied onto a World's devices do not carry `verbs` and do not need to: the registry page reads the model.

### `inspect_registry`

`app.agent_inspect_registry(text, integer)` is replaced (`CREATE OR REPLACE`, a copy of the form in `...043` with one change): each capability object gains `'verbs', coalesce(cap.value -> 'verbs', '[]'::jsonb)`. Nothing else in it changes: the same scope check, limits, search (manufacturer, model and category) and order. `RegistryView` gains `verbs: readonly string[]` on each capability and `inspectRegistryProjector` gains `verbs: { maxItems: 3, array: text(20) }`. The tool text in `setup-tools.ts` gains one sentence (Requirement 7.3).

## Finding, in the browser

`apps/mission-control/src/registry-find.ts` has no React and no clock. It exports:

```ts
export const VERBS: readonly { slug: string; label: string }[];
export type Finder = { query: string; type: string | null; verb: string | null; connection: ConnectionType | null; proven: boolean };
export const NO_FINDER: Finder;
export function findModels(models: readonly DeviceModel[], finder: Finder): readonly DeviceModel[]; // filter, then order
export function modelVerbs(model: DeviceModel): readonly string[];        // each verb once, in VERBS order
export function modelTypes(models: readonly DeviceModel[]): readonly string[]; // distinct by lower case, first spelling wins, sorted
export function verbsPresent(models: readonly DeviceModel[]): readonly string[];
export function isFiltered(finder: Finder): boolean;
```

- **Text.** `modelText(model)` joins the manufacturer, model, category, every capability's `summary`, and the label of each Model_Verb, in lower case. `query` is split on whitespace; a model matches when every word is a substring of its text (Requirement 1.2). An empty query matches all. Capability names, connection detail and notes are not in it (Requirement 1.5).
- **Filters.** Type compares `category` in lower case. Verb checks `modelVerbs`. Connection compares `model.connection`. Proven is `provenCapabilities > 0`. All must hold (Requirement 2.6).
- **Order.** Proven first, then `manufacturer` then `model` with `localeCompare(..., undefined, { sensitivity: "base" })`, then `id`, so the order is total and does not depend on the input order (Requirement 5).
- `DeviceModel.capabilities[].verbs` is optional (`readonly string[]`); `modelVerbs` drops anything not in `VERBS`, so an old API response still renders.

## The Registry_Page

`Registry` keeps one `useState<Finder>`. It renders, in this order:

1. The header, as today.
2. A search box (`type="search"`, labelled "Search device models", placeholder "A maker, a model, or what it does"), then the three selects and the proven checkbox under it, in a `.pp-find` block using the plain pages' field and chip styles from `plain-pages.css`. A toggle is toggled from the current state, not from `event.target.checked`.
3. A line: "12 of 40 device models", and "Clear" when `isFiltered`.
4. The grid of Model_Cards, or the empty result.
5. `ProposeModel`.

**The card.** Each model is a `<details className="device-card pp-model">`. The `<summary>` holds what shows by default: the kicker (`category`, with the small "Proposed by a maker" label beside it when `origin === "proposed"`), the name, the connection label, the Verb tags as `<ul class="pp-verbs">` chips, and the "Proven on a real device" badge for a Proven_Model. The body holds what the card showed before, unchanged: connection detail, ways to connect, the capability list (kind, summary, `code` name), notes, and `proofLabel`. A native `<details>` gives keyboard and screen-reader behaviour with no state of ours, and its closed body is still in the markup, so the page's existing test finds `rtsp.frame-observation` in it. It sits in the same `.pp-model-grid` columns; `plain-pages.css` gains `.pp-find`, `.pp-verbs` and the summary's layout,.

**The empty result.** When `findModels` returns nothing and the registry has models: "No device models match “<query>”." (without the query part when only filters are set), with a button "Add a device model". The button sets `startName` to the trimmed query and bumps a `proposeKey`; `ProposeModel` is rendered with `key={proposeKey}` and a new optional prop `startName`, used for the model field when there is no `?found=`; the button then scrolls `#propose-title` into view. Remounting resets the form's other fields, which are empty or unchanged at that point; if the maker has already typed into the form, the click replaces it. This is accepted (see decisions). When signed out, `ProposeModel` already shows its sign-in prompt, so the button leads there (Requirement 6.4). When the registry has no models, the search and filters are not rendered (Requirement 6.5).

**ProposeModel.** `CapabilityDraft` gains `verbs: string[]` (starting empty). Each capability fieldset shows the seven Verbs as checkboxes in a group labelled "What it does", toggled from the draft's current list, and the form refuses to submit while any capability has none or more than three (the browser's own validation message on the first checkbox, plus the same sentence in the form's error line). `capabilityBody` adds `verbs`. `UserWorldsService.proposeModel` passes `verbs` through as it does `action`; the trigger is the one check.

## Data flow

```
catalog.device_model.capability_definitions (verbs)
  ├─ world-repository.loadWorkspace → RegistryDeviceModel.capabilities[].verbs
  │     └─ animates-world.ts registry map (adds verbs) → GET world → Platform.tsx DeviceModel
  │           └─ registry-find.ts findModels → Registry cards
  └─ app.agent_inspect_registry → inspectRegistryProjector → inspect_registry
```

## Decisions the epic did not settle

1. **The Verb list.** Seven Verbs, adding Switches to the epic's six, because two existing capabilities fit none. If the owner wants six, those two have no tag and the proven and type filters still reach them.
2. **Verbs are optional in the database and required in the form.** Making them required in the database would break every test and migration that inserts a model without them. The form requires one to three per capability, and the migration tags every curated model. A model proposed through an agent's draft without `verbs` is listed without tags and is found by search text and the other filters.
3. **Verbs are set when a model is proposed or by migration.** Editing an existing model's verbs from the web app is out of scope, as `card` and `action` are today. shortcut: a wrong tag on a proposed model needs a migration, until models can be edited.
4. **Search text.** The epic says the box matches maker, model, type and what each capability does. Capability summaries and the Verb labels are what "what it does" means here; names, connection detail and notes are left out so that a search for "Tuya" finds models made by Tuya and not every note that mentions it.
5. **The MCP returns tags and does not search by them.** The epic says the MCP "returns the same verb tags". Its `search` still matches manufacturer, model and category, so an agent filters by the tags it reads. shortcut: no verb search in the tool, add it when an agent needs it.
6. **Add a device model replaces what is typed in the form.** The button remounts the form so the starting name takes. A maker who typed into the form and then clicks it loses that text. The button only appears when nothing matched.
7. **The migration number is 1762100000065.** Open pull request 107 (Mates choose when to speak, group 11) adds `1762100000064_urge_step.sql`. This story takes the next number. If 107 merges first, nothing changes. If it does not, the gap is harmless to the migration tool, and the number is renumbered only if another merged story takes 065.

## Error handling

- A proposal whose `verbs` is malformed is refused by the trigger; the form shows the message and keeps what was typed (as it does for any refused proposal).
- A registry response from an older server has no `verbs`: every model has no Model_Verbs, the what-it-can-do filter lists none, and the page otherwise works.
- A model with a category of only spaces or none is listed under no type; it appears under "Any type".
- A search that matches nothing never errors; it shows the empty result.

## Testing

Existing tests change in no place. `Platform.test.tsx` "lists registry device models without household details" keeps passing: the closed `<details>` body is in the markup, the proposed label stays, and the unproven line stays on the opened card. A new assertion that the word "Curated" is absent is added in a new test, not by editing that one. The row-level security, tenant-isolation and transaction-runner tests pass unchanged.

**Property tests (fast-check), on `registry-find.ts`:**

- **Property 1: filter soundness.** For any models and finder, every model returned satisfies the search words, type, verb, connection and proven filters, and no model that satisfies all of them is left out. Validates Requirements 1.2, 2.3 to 2.6.
- **Property 2: an empty finder returns every model.** Validates 1.3.
- **Property 3: order.** The result lists every Proven_Model before every other, and within each group is sorted by manufacturer then model; shuffling the input leaves the output the same. Validates 5.1, 5.2.
- **Property 4: search is case and order blind.** Upper-casing the query, or reversing its words, gives the same result. Validates 1.2.
- **Property 5: the type list.** `modelTypes` has no two items equal ignoring case, and every model with a category matches exactly one. Validates 2.2.
- **Property 6: a definition with no `verbs` is accepted, and `verbs` that is not one to three distinct known Verbs is refused**, in the database check (see below, with generated lists). Validates 3.1, 3.2.

**Rendering tests (Vitest, `renderToStaticMarkup`):** the short card's parts (kicker with type only, tags, connection, proven badge); the opened body's fields (Requirement 4.3); "Proposed by a maker" on a proposed model and no "Curated"; the filter selects built from the list (only Verbs present; types once); the count line and Clear; the empty result with and without a query, the button, and the signed-out case; no search or filters with an empty registry; the propose form's Verb choice and that a capability with none chosen is not submitted. The search and filters update the list as state changes, tested with `react-test-renderer` or the existing event-driven pattern used by `tidy-device-cards.test.tsx`.

**Database tests (with `POSTGRES_TEST_DATABASE_URL` set):**

- The check accepts no `verbs`, and refuses each malformed form in the table above, with the capability named. (3.1, 3.2)
- Every capability of every curated model has at least one Verb after the migration, and every Verb is one `catalog.capability_verbs()` returns. (3.4)
- `catalog.capability_verbs()` equals `VERBS` in the web app (the test imports the list). (3.7)
- A proposal through `catalog.propose_device_model` with `verbs` stores them; with a bad Verb it is refused. (3.6)
- `app.agent_inspect_registry` returns `verbs` on each capability, an empty list when there are none, and nothing else new. (7.1, 7.2)

**API and MCP tests:** `UserWorldsService.proposeModel` passes `verbs`; the registry in `getWorld` carries `verbs` for each capability; `inspect_registry` through the MCP route returns them, and its description mentions them (`read-tools.integration.test.ts` gains a case; its existing cases pass unchanged); the projector cuts a fourth Verb and a long one.

**Screenshots for the owner.** At 1440 and 390 pixels wide, in daytime and Kiroween: the registry with nothing typed, with a search ("temperature"), with the unlocks filter and proven on, an opened card, and the empty result.
