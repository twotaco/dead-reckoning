# Design Document: Pass On Readings That Changed

## Overview

Almost everything this story needs is already stored. Every reading is an `app.observation` row, the registry describes each capability's trigger, and each installed device has a `trigger_settings` column that nothing writes yet. What is wrong is the decision made from them: `evaluateTrigger` looks at one reading on its own, so it cannot tell a change from a repeat. The one new thing stored is what was last judged.

1. **The decision remembers what it last judged.** For a Threshold_Trigger or a Value_Trigger, each installed device keeps, per capability, the last judgement: whether that reading was in the Watched_Condition, its value, and its time. The worker takes it, under a row lock, and passes it to `evaluateTrigger`, which fires only on Entering or Leaving and returns the new judgement to record. An Event_Trigger is decided as it is now.
2. **A new trigger kind, `value`,** watches for named values, or for any change when it names none.
3. **The Card's words are made from the decision.** `evaluateTrigger` returns the reason as words that are true of the change, and `cardText` leaves out the sentence about the device's own time. A Perception for a Mate's own Body keeps the words it has now.
4. **The registry says which readings are Events.** A new registry check refuses an `event` trigger on a capability that does not say `reports: "event"`, and refuses a malformed `value` trigger. The migration marks the real Events, and moves the alarm state and the plug's and light's power to `value` triggers.
5. **The owner edits `trigger_settings`** through one new owner-only database function, which also clears that capability's last judgement, one API route and a "When it tells the World" part in the device page's Advanced section.

No model is called anywhere in this story. Every decision is a comparison of values, and every word on a Card is put together by code.

```text
Gateway / board ──▶ POST observation ──▶ app.observation (stored, as now)
                                               │
                                               ▼  observation job (channel-work.ts)
                   routing(): capabilities + trigger_settings     app.take_trigger_judgement(): last judgement, row locked
                                               │                               │
                                               └──────────────┬────────────────┘
                                                              ▼
                                   evaluateTrigger(reading, last, capabilities, settings, now)
                                                              │  ──▶ app.record_trigger_judgement() (same transaction)
                               fires? ── no ──▶ nothing passed on (the device page still shows it)
                                  │
                                  yes
                                  ├─ device is a Mate's Body ──▶ Perception to that Mate (as now)
                                  └─ no Mate ──▶ Card in the Channel: cardText(observation, reason) (as now)
```

## What already exists

| Piece | Where | What this story does with it |
|---|---|---|
| `evaluateTrigger`, `TriggerDeclaration`, `TriggerSettings` | `packages/application/src/channel.ts` | Takes the last judgement and returns the next; adds the `value` kind; returns true reasons. |
| The observation job | `apps/api/src/channel-work.ts`, `observation:` (about line 1150) | Takes the last judgement, passes it in, and records the new one. Routing to a Mate or the Channel is unchanged. |
| The action outcome job | `apps/api/src/channel-work.ts` (about line 1110) | Calls `evaluateTrigger` on the readings an action brought back, only to ask whether the Mate was already told. It reads the last judgement and records nothing, because the observation job judges and records those same readings. When the reading's own job has already judged it (its id is in the recorded `recent`), it uses that `fired` instead of deciding again, so the Mate is not told the result twice whichever job runs first, even when a later reading of the same capability was judged in between. |
| `cardText`, `observationSummary` | `apps/api/src/channel-work.ts` | `cardText` drops the device-time sentence. `observationSummary`, which a Mate is given for its own Body, is unchanged. |
| `ChannelRepository.observation`, `.routing` | `packages/postgres/src/channel-repository.ts` | New `takeTriggerJudgement` and `recordTriggerJudgement` beside them, calling the two new functions. |
| `app.installed_device.trigger_settings` | migration `...011` | Written for the first time, by the new owner function. Its shape grows a `values` list. |
| `app.installed_device` | migration `...011` and later | One new column, `trigger_state`, written only by the new functions. |
| `reports: "state" \| "event"` on a capability definition | `catalog.check_gateway_ways` (latest form in `...094`) | Already validated there when present. The new check relies on it. See "Who reads `reports`" below. |
| The registry checks on `catalog.device_model` | `catalog.check_verb_entries` (`...066`) is the pattern | A new `catalog.check_trigger_entries`. |
| The owner's device settings | `app.set_capability_switch`, `app.set_capability_hidden`; `UserWorlds.setCapabilityUse`; `PUT …/capabilities/:capability/use` | The new function and route follow these. |
| Safety limits on the device page | `apps/mission-control/src/DevicePage.tsx` (`SafetyLimits`, `AdvancedFold`) and `LimitFields.tsx` | The new part sits beside it and uses the same pattern: one line on defaults, Change, fields with the default beside each. |
| The old-reading rule | `readingAge` in `channel.ts` | Unchanged, and still decided first. |

Nothing changes in the Gateway, the board agent, `observation-ingest.ts`, the routing of a fired trigger, or what the Mates are given about their own Body.

## Triggers

### The declaration

```ts
export type TriggerDeclaration =
  | Readonly<{ kind: "event"; summary?: string; sent?: "when-something-happens" }>
  | Readonly<{ kind: "threshold"; summary?: string; below?: number; above?: number }>
  | Readonly<{ kind: "value"; watch?: readonly string[]; options?: readonly string[]; summary?: string; cleared?: string }>;
```

For a `value` trigger:

- `watch` holds the values it watches for. Empty or absent means any change.
- `options` lists the values the capability can report, when the registry knows them. The owner picks from it.
- `summary` holds the words for Entering ("The alarm is sounding."). `cleared` holds the words for Leaving ("The alarm stopped."). Both are required when `watch` names values, and are not allowed when it does not.

### The owner's settings

```ts
export type TriggerSettings = Readonly<Record<string, Readonly<{ enabled?: boolean; below?: number; above?: number; values?: readonly string[] }>>>;
```

`values` replaces a `value` trigger's `watch`. A setting that does not fit its trigger's kind (`below` on a `value` trigger, `values` on a threshold) is ignored when evaluated and refused when saved.

### The decision

```ts
export type TriggerJudgement = Readonly<{
  inCondition: boolean; value: string; at: string; fired?: boolean;
  id?: string;                                            // the observation judged
  recent?: readonly Readonly<{ id: string; fired: boolean }>[];  // the last 20 judged, oldest first
}>;

export function evaluateTrigger(
  observation: Readonly<{ observationType: string; fact: unknown }> & ReadingTime,
  last: TriggerJudgement | null,
  capabilities: readonly CapabilityDeclaration[],
  settings: TriggerSettings = {},
  now?: number,
): TriggerDecision  // gains `judgement?: TriggerJudgement`, the one to record, and `transition`
```

In order:

1. An old reading fires nothing (as now) and returns no judgement (Requirement 1.6).
2. No declaration, or no trigger: nothing (as now).
3. Turned off by the owner: nothing (as now), and no judgement. While a Trigger is off, nothing is judged.
4. `event`: fires, with its `summary` (as now), and no judgement.
5. A reading whose time (`at`, the time it reached Animates) is before `last.at`, or equal to it with an id already in `last.recent`, arrived after a newer one was judged or was judged already: nothing, and no judgement (Requirement 1.6). An equal time with a new id is judged.
6. `threshold` and `value`: work out `inNow = inCondition(reading)` with the settings in force now, return `judgement = { inCondition: inNow, value: normalise(value), at }`, and fire by this table, where `inBefore` is `last?.inCondition`:

| `inBefore` | `inNow` | Result |
|---|---|---|
| none (no Previous_Reading) | true | fires, Entering |
| none | false | nothing |
| false | true | fires, Entering |
| true | false | fires, Leaving |
| equal to `inNow` | | nothing |

A `value` trigger with no watched values is the exception: it fires when `normalise(value)` differs from `last.value`, and never when there is no `last`.

`inCondition`:

- **threshold:** the value is a finite number and is below `below` or above `above`. A reading without a number is never in the condition, so it can be Leaving.
- **value:** `normalise(value)` is one of `watch.map(normalise)`, where `normalise` turns the value into text, trims it and lowercases it. `true` and `false` become `"true"` and `"false"`.

The judgement is recorded, not worked out again from the reading before. So an owner's change is judged correctly: the owner's function clears the capability's last judgement, and the next reading is judged as a first reading under the new setting (Requirement 4.9). Without that, a limit moved past both readings would never fire, and putting it back would say the reading left a condition the registry never watched for.

### The reason words

The reason is the second half of the Card ("Smoke sensor value: 12." comes from the reading, and "That is above 0." comes from here):

| Kind | Entering | Leaving |
|---|---|---|
| threshold, above | `That is above {above}.` | `That is no longer above {above}.` |
| threshold, below | `That is below {below}.` | `That is no longer below {below}.` |
| threshold, both limits | the matching one of the two above | `That is back between {below} and {above}.` |
| value, registry's own `watch` | `summary` | `cleared` |
| value, owner's `values` | `That is {value}.` | `That is no longer {watched values joined with "or"}.` |
| value, any change | `It changed.` | (never Leaving) |

The registry's words are used only while the owner has not changed the watched values, because "The alarm is sounding." would not be true of a value the owner chose. `transition` is `"entering" | "leaving" | "event" | null`, for tests and the device feed. Nothing else reads it.

### The last judgement

A new column, `app.installed_device.trigger_state jsonb NOT NULL DEFAULT '{}'`, keyed by capability name, each entry a `TriggerJudgement`. Two new functions, both `SECURITY DEFINER`, with `REVOKE ALL … FROM PUBLIC` and a grant to the runtime role only, each scoped to the caller's World like the repository's other reads:

- `app.take_trigger_judgement(target_environment_id, target_provider_id, capability_name) RETURNS jsonb` locks the device's row (`FOR NO KEY UPDATE`, so inserts that reference the device are not held up) and returns the entry, or null.
- `app.record_trigger_judgement(target_environment_id, target_provider_id, capability_name, judgement jsonb) RETURNS void` writes the entry, but only when its `at` is after the stored one, or equal with a different `id`.

The observation job calls both in the one transaction it already runs in, with the decision in between. It reads the owner's settings again after taking the lock, so a save that lands while the job runs is judged as Requirement 4.9 says. So two jobs for the same device take turns, and each change is decided exactly once. The lock is taken only for `threshold` and `value` triggers, so Events and untriggered readings cost nothing new.

A Gateway that restarts forgets `_last_sent` and resends every value. Those values equal the recorded ones, so nothing fires (Requirement 1.5).

Nothing reads `trigger_state` but these two functions and the owner's function, which removes an entry. It is left out of the World views and the public snapshot.


## The Card's words

`cardText(observation, reason)` stays `{reading words}. {reason}`, with one change. When `fact.deviceTime === "unknown"`, the reading words drop the trailing sentence that Tuya devices through the gateway, Requirement 4.4, puts in the Observation. That sentence is one exported constant, `DEVICE_TIME_UNKNOWN = "The device's own time was not available."`, matched only at the very end. A test reads the Gateway's own assertion of that string (`packages/gateway/test_animates_gateway.py`) and fails if the two drift apart.

What a Mate is given keeps the time information it has now, through `readingAge` ("reported 3 hours ago"). The Perception for a Mate's own Body uses `observationSummary` and is unchanged (Requirement 3.5): it is passed on less often, never with different words. One thing a Mate is given about its own Body does change, as a consequence: a plug's or light's power and an alarm's state are no longer Event triggers, so its brief shows them as a latest reading ("Latest: on (3 minutes ago)") instead of "last happened 3 minutes ago", and keeps showing them when they are old. That is what A Mate knows its Body, Requirement 1.7, asks for a State. Found in the build's review and accepted.

Nothing in the Card claims safety (Tuya Requirement 8.7). The registry words for the alarm describe what the device reported.

## The registry

### The check

`catalog.check_trigger_entries()`, a `BEFORE INSERT OR UPDATE OF capability_definitions` trigger on `catalog.device_model`, written like `check_verb_entries`. A definition with no `trigger` passes. Otherwise it refuses, each with a plain message naming the capability:

- a `trigger` that is not an object, or whose `kind` is not `event`, `threshold` or `value`;
- an `event` trigger on a definition whose `reports` is not `"event"`, unless the trigger says `"sent": "when-something-happens"` (Requirements 2.4, 2.5);
- a `sent` with any other value, or on a trigger that is not `event`;
- a `threshold` with neither `below` nor `above`, or with one that is not a number;
- a `value` trigger whose `watch` or `options` is not a list of strings, whose `watch` names a value that is not in `options` (when `options` is given), whose `summary` or `cleared` is missing while `watch` names values, or present while it names none.

### The entries this migration changes

| Model(s) | Capability | Before | After |
|---|---|---|---|
| Tuya smoke alarm | `tuya.reading.alarm-state` | `event`, "The alarm state changed." | `value`, `watch ["alarm"]`, `options ["alarm","normal"]`, "The alarm is sounding." / "The alarm stopped." |
| Tuya smoke alarm | `tuya.reading.smoke-level` | none | `threshold`, `above 0` |
| Tuya smoke alarm | `tuya.reading.battery` | none | `value`, `watch ["low"]`, `options ["low","middle","high"]`, "The battery is low." / "The battery is no longer low." |
| Tuya smoke alarm | `tuya.reading.battery-percentage` | none | `threshold`, `below 20` |
| Tapo plug, Tapo light | `tapo.reading.power` | `event`, "turned on or off" | `value`, no `watch` (any change) |
| Board (I2C) | `i2c.event.knocked`, `.lifted`, `.carried`, `.tipped` | `event` | `event`, plus `reports: "event"` |
| Network cameras | `onvif.event-observation` | `event` | `event`, plus `reports: "event"` |
| Roomba 960 | `local.telemetry.robot-state` | `event`, `reports: "state"` (set by `...075`) | `event` with `"sent": "when-something-happens"`; `reports: "state"` kept (owner, 28 November 2026) |
| ReSpeaker HAT | `respeaker.microphone.transcript` | `event` | `event`, plus `reports: "event"` (found by the task 2.1 audit) |
| Tuya door lock | `tuya.event.*` | `event`, `reports: "event"` | unchanged |

Before writing the migration, the builder lists every capability definition in every model that has an `event` trigger and no `reports: "event"`, from a database with every migration applied. Any that this table does not name is stopped on and taken to the owner. This table was made by searching the migrations, not by querying a database.

### Who reads `reports`

Checked outside the migrations:

- The Tuya driver in the Gateway (`animates_gateway.py`, about line 2228) reads it, but only for the features a Tuya model maps.
- `ChannelRepository` copies it onto each capability and uses it for `is_event`. `is_event` only matters for a reading that carries `deviceTime`, and only Tuya and Tapo readings do. No Tapo capability is marked.
- The Animates MCP's World setup view (`animates-world.ts`, about line 831) shows `event` or `state`. A board's knock, a camera's motion and what a board heard now show as `event`, which is true.

`catalog.check_gateway_ways` (latest form in `...094`) validates `reports`, when present, on every definition of every model, not only on models reached by a Gateway.

### The threshold triggers

- Temperature and humidity are States and stay `threshold`. They now fire on entering and leaving their range, not on every reading outside it.
- `pi.sound.level` ("A loud sound", above 70) reads like an occurrence. No board in the repository sends it today. Task 2.1 confirms that and takes it to the owner. If something sends it per loud sound, it should become an Event, with `reports: "event"`.

### Installed devices

Definitions are read from `catalog.device_model` at decision time, so installed devices get the change at once. The one backfill: remove each installed device's `trigger_settings` entry for a capability whose trigger kind changed, keeping its `enabled: false` if the owner had turned it off (Requirement 5.4). No device has any settings today, because nothing writes them, so this protects against nothing actually happening. It is in the migration so the rule holds on any database.

## The owner's settings

### The database function

```sql
app.set_trigger_setting(target_environment_id uuid, target_provider_id uuid, capability_name text, setting jsonb) RETURNS void
```

Like `app.set_capability_switch`: `SECURITY DEFINER`, owner only (the same membership check), `REVOKE ALL … FROM PUBLIC`, and a grant to the runtime role only. It:

- refuses a capability that is not on this device, or whose definition has no trigger;
- refuses a key that does not fit the kind: `below` and `above` for `threshold`, `values` for `value`, `enabled` for every kind;
- refuses a `below` that is not less than `above` when both are given;
- refuses `values` that are not a non-empty list of strings, or that name a value outside the trigger's `options` when it has them;
- refuses a limit that is not a finite number. Read capabilities state no range in the registry today (`min` and `max` appear only on action and protocol settings), so no range check is made;
- with `setting = '{}'` or `null`, removes the capability's entry, which puts it back to the registry's default (Requirement 4.5);
- on every save or reset, removes the capability's entry from `trigger_state`, so the next reading is judged as a first reading (Requirement 4.9);
- writes `trigger_settings = jsonb_set(...)` and bumps `version`. It adds no table and no grant on a table. RLS is not changed.

### The API

- `PUT /api/worlds/:environmentId/devices/:providerId/triggers/:capability` with body `{ enabled?, below?, above?, values? }`, or `{}` to reset. `UserWorlds.setTriggerSetting` follows `setCapabilityUse`: `#owner`, the same id and name checks, the function's plain message as `invalid_input`, and the World view as the answer.
- The member World view's device gains `triggers: { capability, label, kind, watches, default, yours, options?, enabled }[]`, built in `world-repository.ts` from the definitions and `trigger_settings`. `label` is the capability's name as the device page already shows it. `watches` is a plain sentence: "Above 0", "When it is alarm", "When it changes", "Every time".

### The page

`WhenItTellsTheWorld` in `DevicePage.tsx`, rendered by `AdvancedFold` just after `SafetyLimits`. It is a part of its own, not one of the Safety limits, because it is about what the Mates hear, not about what the device may do.

- **No triggers:** nothing is shown.
- **All defaults, and not Changing:** "Uses the registry's settings", with each trigger as one line (label, what it watches, On or Off) and a Change button for the owner.
- **Changing, or any setting changed:** one row per trigger, with an On/Off switch. A threshold trigger gets number fields for `below` and `above`, laid out with `LimitFields` and the registry's default beside each. A value trigger gets checkboxes from `options`, or a short text list when the registry gives none. An "any change" trigger gets only the switch. Each row has Save and "Back to default".
- A refused save shows the server's message under the row and keeps what the owner typed.
- A member who is not the owner sees the lines and no buttons.

## Decisions the requirements did not settle

| Question | Decision | Why |
|---|---|---|
| How a State is told apart from an Event | By the trigger's kind: `event` fires every time, `threshold` and `value` compare with the last judgement. The registry check ties `event` to `reports: "event"`. | No new field, and the platform stays device-agnostic. |
| Where "the reading before" comes from | A recorded judgement per capability, under a row lock | Works out the reading before from the setting in force when it was judged, so an owner's change and its reset each behave as Requirement 4.9 says. It survives a Gateway restart and out-of-order jobs. |
| An owner adding a trigger to a capability that has none | Not in this story: the owner's function refuses it | Steer gateway cameras, Requirement 2.5, says the owner "may add one as for any reading". No way to add one exists today. Flagged to the owner. |
| Battery percentage default | Below 20 | The owner may change it. Flagged to the owner. |
| Whether "back to normal" posts a Card | Yes, once | Requirement 1.2. Flagged to the owner; turning it off would need a setting, which is out of scope. |
| Device-time sentence | Dropped from the Card only | Keeps the Gateway unchanged, and the Mates keep the reading's age. |

## Error handling

- **Taking or recording the judgement fails:** the transaction rolls back, and the job retries as any repository error in the observation job does. It never guesses "no previous", because that could fire a first-reading Card wrongly.
- **Malformed setting left in `trigger_settings`** (written before the function existed): a key that does not fit its kind is ignored by `evaluateTrigger`. A non-list `values` is treated as absent.
- **Registry entry refused by the check:** the migration fails as a whole and nothing changes. The message names the capability.

## Testing

- **Unit (`packages/application`):** `evaluateTrigger` against every row of the decision table, for both limits and both value forms. Also: the old-reading rule first; `enabled: false`; owner limits and values overriding; the registry words versus the generated words; `true`/`false` and case and spaces in values; a non-numeric threshold reading as Leaving; Event_Triggers unchanged.
- **Property test:** for any sequence of readings of one capability, the number of firings equals the number of times `inCondition` changes, plus one if the first reading is in the condition. Equal consecutive values never fire.
- **API (`apps/api`):** the observation job with a fake repository. A routine repeat posts no Card. A change posts one, with the right words and no device-time sentence. A Mate's own device gets a Perception on the change and nothing on the repeat. A Gateway-restart burst posts nothing. `setTriggerSetting` refuses a non-owner and bad input.
- **Database (`POSTGRES_TEST_DATABASE_URL`):**
  - the registry check refuses each malformed form with its message;
  - every curated model still passes;
  - `take_trigger_judgement` and `record_trigger_judgement`: scoped to the World; a later `at` replaces and an earlier one does not; two transactions on one device take turns;
  - `app.set_trigger_setting` covers owner only, each refusal and reset, and clears the capability's judgement;
  - the Down section restores every changed definition exactly;
  - the existing RLS and tenant-isolation tests pass.
- **Page (`apps/mission-control`):** the defaults line, Change, each row kind, a refused save, the reset, and the non-owner view.
- **Live (owner):** Requirement 6.2 to 6.5, by reading the World after the deploy. No check forces anything.
