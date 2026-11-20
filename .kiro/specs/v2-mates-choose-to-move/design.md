# Design Document: V2 Mates Choose to Move

## Overview

An action's path is already general. This story makes everything around the path general too, by moving what is written in code for three Roomba actions into the registry entry, and by making a result come back as the answer to its request.

The story changes five places:

1. **The registry entry** gains an `action` object on a physical action: label, what it does, settings, what it returns, and the verb a board runs.
2. **The database** checks a proposal's settings against that entry, stores the command from it, links a result Observation to the action, and queues one job when an action finishes.
3. **The Channel** gives the Mate the entry's words, takes settings in a proposal, and names every action from its entry.
4. **The result path** posts an Outcome_Line when an action finishes, wakes the proposing Mate with a Result_Observation, and says so once if nothing comes back.
5. **The board program** looks a command's verb up in a table of handlers instead of a fixed three, and gains one handler, take a picture.

Bounded movement, the Gateway, approval, and every row-level security policy are untouched.

```text
registry entry ──▶ Channel gives the Mate its actions ──▶ proposal + settings
 (action object)                                              │
        ▲                                                     ▼
        │                                  app.propose_device_action: check settings against the entry,
        │                                  store {"action": verb, ...settings}, approve by today's rules
        │                                                     │
   Try it form ◀── same entry                                 ▼
                                                  board claims it ──▶ handler for the verb runs
                                                              │
        Mate hears ◀── Outcome_Line + Result_Observation ◀────┘
        (own picture)   (tied to the action and to the asking line)
```

## What already exists

| Piece | Where | What this story does with it |
|---|---|---|
| Registry capability definitions | `catalog.device_model.capability_definitions` (`packages/postgres/migrations/1762100000000_initial_schema.sql`, `...013_channel.sql`, `...017_roomba_wifi.sql`, `...022_roomba_find_and_home.sql`) | Adds an `action` object to a physical action's definition. Nothing else about a definition changes. |
| Definitions reach the Channel at read time | `ChannelRepository.#capabilities` in `packages/postgres/src/channel-repository.ts` joins each capability to its model's definition | Adds the `action` object to what it returns. No new column holds descriptions. |
| A command from a registry entry | `app.bounded_command` in `...057_tuya_cloud_gateway.sql` (`tuya-command`, `tuya-operation` from a definition's `command` or a mapped operation) | Adds the same lookup for an `action.do`. The Tuya branches stay and are tried after it. |
| Proposing, claiming, finishing | `app.propose_device_action` (`...057`, the 14-argument form), `app.try_device_action` (`...057`), `app.claim_device_action`, `app.finish_device_action` (`...019`) | Calls the new settings check. `claim` and `finish` are not changed. |
| One open action per device | `action_record_one_open_per_device_idx` (`...019`) | Unchanged. |
| The Control_Switch | `app.provider_capability.owner_enabled`, `app.set_capability_switch` (`...057`) | Unchanged. |
| The Channel's types | `Ability`, `CrewMember`, `MateTurn.propose`, `validateMateTurn`, the Mate instructions and output schema in `packages/application/src/channel.ts` | `Ability` gains the entry's fields; `propose` takes `settings` in place of `seconds`. |
| Words for three actions | `proposedWhat` in `apps/api/src/channel-work.ts`, `proposalView` in `apps/api/src/animates-world.ts`, `TRYABLE` in `apps/mission-control/src/MakerPages.tsx` | Removed. Each reads the Action_Label instead. |
| A result that wakes a Mate | The Look_Again: `settleLookAgain`, `LOOK_AGAIN` and `app.record_look_again` (`apps/api/src/channel-work.ts`, `...042_movement_loops.sql`) | The pattern is copied for a general Result_Observation. The movement code is not changed. |
| Pending work | `app.pending_work`, `app.enqueue_pending_work`, `kind` check (`...053_perceive_work.sql` is the latest) | Adds the kind `action_outcome`. |
| The board | `packages/device-agent/animates_agent.py`: `ActionRunner.run`, `finish`, `take_still`, `upload_still`, `ObservationSender` | `run` dispatches through a handler table. One handler is added. |
| Try it | `app.try_device_action`, `POST /api/worlds/:environmentId/devices/:providerId/try`, `TryPanel` | The request carries `settings`; the panel draws a field per setting from the entry. |
| The Pi camera's registry model | `raspberry-pi-camera` in `...016_controllers.sql` with one sense, `pi.camera.frame-observation` | Gets the take-a-picture action. |
| Scene eval | `apps/api/scripts/scenes/ask-for-a-still.json`, `apps/api/scripts/scene-test.ts` | The scene gains the action; a second scene has none. |

## The Action_Entry

A physical action's definition gains an optional `action` object. Everything else about a definition (`name`, `kind`, `summary`, `command`, `sensitive`) is as it is.

```json
{
  "name": "pi.camera.take-picture",
  "kind": "physical_action",
  "summary": "Take a picture now.",
  "action": {
    "label": "taking a picture",
    "does": "Takes one still from the board's camera when asked and sends it.",
    "do": "take-picture",
    "settings": {},
    "returns": "picture",
    "within": 30
  }
}
```

The Roomba's run, as it moves onto an entry:

```json
{
  "name": "local.action.bounded-start-stop",
  "kind": "physical_action",
  "summary": "Start, then stop after a short bounded time.",
  "action": {
    "label": "a {seconds}-second run, then back to the dock",
    "does": "Starts cleaning, stops after the number of seconds, then goes back to the dock.",
    "do": "bounded-run",
    "settings": { "seconds": { "type": "number", "label": "How long", "unit": "seconds", "min": 10, "max": 120, "default": 45 } },
    "returns": "path",
    "within": 240
  }
}
```

- `label` is the Action_Label. `{name}` is replaced by that setting's value. A label with a placeholder for a setting the entry does not have is refused.
- `settings` maps a name to `{type: "number", label, unit?, min, max, default}` or `{type: "choice", label, choices: [...], default}`. A choice is a short string.
- `returns` is `picture`, `reading`, `path`, or `nothing`. `within` is the rough time in seconds until the result, required unless `returns` is `nothing`.
- `do` is the Action_Verb stored in the command.
- There is no approval field. See Decisions, point 1.

The Roomba's other two entries: dock (label "going back to the dock", `do` `dock`, no settings, returns `nothing`) and find (label "playing its sound", `do` `find`, no settings, returns `nothing`).

### Step on a number setting

The owner asked, after this spec merged, for an optional `step` on a number setting: `{type: "number", min, max, step, default}`. When present, it must be a number above zero, and `min`, `max` and `default` must each be a multiple of it (measured from zero). A proposal's value must be a multiple of it too, and one that is not is refused with a sentence, as a value out of range is ("seconds must be a multiple of 1 (it was 47.5)"). The Roomba's run gets `"step": 1`, so a fraction of a second is refused. It is a separate migration, `1762100000060_action_setting_step.sql`, so migration 059 stays as reviewed.

### The registry check

`catalog.check_gateway_ways` (latest form in `...057`) already runs on every insert or update of `capability_definitions` and `connections`. A new trigger function `catalog.check_action_entries` runs on `capability_definitions` only, so the Gateway check is not touched. It refuses a malformed entry with a plain message for each rule in Requirement 1.4. A definition with no `action` object passes.

Registry proposals from the web (`apps/api/src/user-worlds.ts`, the capability mapping near line 272) pass `action` through unchanged, as they do `command` and `sensitive`; the trigger refuses a bad one.

## The database

One new migration, `1762100000059_general_actions.sql` (058 is the latest on `origin/main`; no open branch or PR holds 059). Its header lists, for each function it replaces, the migration its last form came from. Its `-- Down Migration` section restores each replaced function exactly as it was, deletes `pending_work` rows of the new kind, and removes what it added.

### Checking and storing settings

`app.action_command(definition jsonb, requested jsonb) RETURNS jsonb` is new, `IMMUTABLE`, with an empty search path. Given a definition's `action` object and the requested values, it returns `{"action": <do>, <setting>: <value>, ...}` with every setting present (the default where the proposal gave none), or raises `22023` with a sentence in the style of today's messages:

- `"seconds must be a number from 10 to 120 (it was 500)"`
- `"mode isn't one of: fast, slow"`
- `"this action has no setting called speed"`

`app.bounded_command(capability_name, requested)` (latest form in `...057`) is replaced. Its first branch looks up the capability's definition in `catalog.device_model` (the same lookup, order, and search path its Tuya branches use) and, if the definition has `action.do`, returns `app.action_command(definition->'action', requested)`. The three hard-coded `WHEN` branches for the Roomba are removed, since their entries now give the same commands. The Tuya branches follow unchanged.

The commands the Roomba's board receives are therefore the same as today: `{"action":"bounded-run","seconds":45}`, `{"action":"find"}`, `{"action":"dock"}`. This is Requirement 8.3, and the integration tests compare the stored commands before and after.

`app.propose_device_action` and `app.try_device_action` already call `app.bounded_command` and store its result as the action's command and stopping condition. They are replaced only to widen their handling of the error: an invalid setting is `22023`, which `DeviceActionRepository.#call` already turns into `DeviceActionError("invalid_input", sentence)`. `app.propose_device_action` keeps its 14 arguments, so nothing that calls it changes. Approval, the one-open-action rule, the loop code, and the switch refusal stay as they are in `...057`.

`requested` is the `settings` object the Channel sends. It replaces `{"seconds": n}`. `try_device_action` receives the same.

### Linking a result

`app.action_record` gains `result_observation_id uuid REFERENCES app.observation (id)`, null until a Result_Observation arrives.

`app.record_action_result(target_action_id uuid, target_observation_id uuid) RETURNS void` is new, `SECURITY DEFINER`, copying `app.record_look_again` (`...042`):

- It runs only for the character agent in the `character_write` operation and the action's own World.
- The Observation must be from the action's own device. If it is not, or the action does not exist, it raises `P0002` and nothing is linked.
- It sets `result_observation_id` once, and only on an action that has finished or been claimed.

It is not given to the board. It changes no table's grants or policies. Its `REVOKE ... FROM PUBLIC` and `GRANT EXECUTE ... TO dead_reckoning_runtime` follow the pattern in `...042`.

### Queuing the outcome

`app.pending_work`'s `kind` check gains `action_outcome` (the pattern in `...053`). Nothing else about pending work changes.

`DeviceActionRepository.finish` enqueues one `action_outcome` job in the same transaction as `app.finish_device_action`, with payload `{actionId}` and dedupe key `outcome:<actionId>`. It calls `app.enqueue_pending_work`, which any principal with World scope may call and which the board's observation ingest already does, so no grant is added.

## The Channel

### What the Mate is given

`ChannelCapability` (`packages/postgres/src/channel-repository.ts`) gains an optional `action` with the entry's fields. `crewMember` (`apps/api/src/channel-work.ts`) builds each `Ability` for an action from the entry:

```ts
type Ability = {
  what: string;            // the entry's `does`, or its summary
  working: boolean;
  id?: string;             // for an action: the capability name it is proposed by
  label?: string;          // the Action_Label
  settings?: Record<string, ActionSettingView>;
  returns?: "picture" | "reading" | "path" | "nothing";
  within?: number;
  // existing: facing, takesPictures
};
```

The instructions in `BedrockChannelModel` (`packages/application/src/channel.ts`, the `Actions:` paragraph) change as follows:

- "propose.action is its id, propose.seconds how long, for one that runs for a while" becomes "propose.action is its id, and propose.settings gives the values its settings ask for".
- A sentence says that each action lists what it returns: if it returns a picture, reading or path, the result will arrive from the device and until then there is nothing new; if it returns nothing, the device says only how the request went.
- A sentence says a sense cannot be asked for a new reading unless an action says it takes one. The sentence "you can't ask them for a new reading or picture during the conversation" in the main instructions is reworded to "unless one of your actions says it takes one".
- No sentence names an action.

### Proposing with settings

`MateTurn.propose` becomes `{ action: string; settings: Record<string, string | number>; sequence?; grounds?; intendedResult?; endLoop? }`. The model's output schema carries `settings` as a list of `{ name, value }` pairs, because a structured-output schema needs a fixed shape, and `validateMateTurn` turns the list into the object (the first value for a name wins; extra pairs beyond 8 are dropped and counted as a Validator_Rescue). `seconds` and its clamping are removed.

`validateMateTurn` keeps the proposal only for one of the Mate's own actions and with a line said, as now. It checks no setting: the database is the one place that does (Requirement 3.4), and a wrong setting comes back to the Mate as a refusal in the Channel, through the path a refused proposal already takes (`channel-work.ts`, the `catch` after `deviceActions.propose`, which posts a Director note addressed to the Mate with `request.refused`).

`DeviceActionRepository.propose` sends `{ settings }` as `requested`. Bounded movement is untouched: it takes `proposeBoundedMovement` and carries no `settings`.

### Naming

One function, `actionLabel(definition, settings)` in `packages/application/src/channel.ts`, returns the Action_Label with each `{name}` replaced by its value, else the definition's summary, else the capability name. `DeviceActionSummary` gains `label: string`, filled by the repository from the definition (the `SUMMARY_COLUMNS` query in `device-action-repository.ts` joins the definition the way `#capabilities` does, and the function formats it). The three places that compared capability names (`proposedWhat`, `proposalView`, `TRYABLE`) are removed, and `openAction`, `proposalView`, and the refusal text read `label`.

## The result path

### When an action finishes

The `action_outcome` handler in `apps/api/src/channel-work.ts` runs as the character agent:

1. Load the action, its label, its entry's `returns` and `within`, and its proposing Mate.
2. If the action returns a picture, reading, or path, it was sent, and no `result_observation_id` is set yet, and fewer than `within + 30` seconds have passed since it finished, enqueue the same job again with `run_after` at that time (dedupe key `outcome:<actionId>:wait`) and stop. At most one wait is queued.
3. Otherwise post one Outcome_Line: sender kind `card`, sender label the device's name, `addresseeMateIds` the proposing Mate, `wakeReason` `trigger`, `request` `{ outcomeOf: actionId, askedIn: <the proposing line's id> }`, and a body of the Action_Label and the device's own words. The body says how it went from `outcome` and `command_status`: finished and sent; not sent, with the reason; or sent with nothing back, for a result that did not arrive (Requirement 5.6). With a Result_Observation, the line carries its media ids.
4. The line is in the Channel, so everyone sees it. It is delivered as a Perception only to the proposing Mate (`deliver` with that Mate as the one receiver, not `deliverMessage` to everyone), and only when nothing else will wake that Mate for this action (Requirement 5.10). Other Mates hear about it from that Mate.

**One finished action wakes its Mate once.** An action's entry says what comes back. When `returns` is `picture`, `reading` or `path`, the device's own report is the Mate's perception: the Result_Observation for a picture, and for a Roomba run the robot-state reading it already sends when it is back on the dock (a trigger on `local.telemetry.robot-state`, `...013`/`...017`) and its path reading. The Outcome_Line for such an action is delivered to the Mate only when the device's own report would not wake it: the action failed, was not sent, or sent nothing back, or the report did not fire. Before it decides, the handler (after its one wait) checks whether a report from this device since the action finished woke, or would wake, the Mate: a linked Result_Observation always does, and any other reading does when `evaluateTrigger` says it fires under the registry's triggers and the owner's trigger settings (the same call the `observation` handler makes). If none did, for example the owner turned the robot-state trigger off, the Outcome_Line is the Mate's perception. If one did, the line is only shown. So one finished action wakes the Mate once, never twice and never zero times. When `returns` is `nothing` (find and dock), the Outcome_Line is the Mate's perception. The handler decides this from the entry and the action's outcome, with no action named in code.

The body is the device's `response.summary` as the board or Gateway sent it, with the label in front. The handler writes no words about what the result shows.

An action with no proposing Mate (the owner's Try it) posts the same line without an addressee and delivers it to no one, so the owner sees what the device did and the Mates' own device reports reach them as they do now.

### A Result_Observation

A device that returns something reports it as an Observation from the same device with `fact.answersAction` set to the action's id. This is a new field. It is not `fact.askedFor`: the Roomba board already sends `askedFor` as a sentence ("a 10-second run Moulder asked for, approved in the Channel"), and the movement Look_Again uses `askedFor` for its action id, so reusing it would link the wrong things. The `observation` handler in `channel-work.ts` is extended in the way it treats a Look_Again:

- `fact.answersAction` is a string and the observation is not a Look_Again: call `app.record_action_result`. Only when the database links it (the id is a finished or claimed action of this device in this World), treat it as always firing, like a Look_Again, so the owner's trigger settings do not hide an answer.
- The existing delivery to the owning Mate as `kind: "sensed"` with the picture is unchanged, so the Mate gets its own picture and the interpretation label applies as it does for any picture it senses.
- Any other value in `answersAction`, or an id that is not this device's action, is refused by `record_action_result` (it raises `P0002`, caught as `settleLookAgain` catches it) and the observation is an ordinary reading under the normal trigger rules, so it wakes nobody extra. That is Requirement 5.9.

`settleLookAgain` and the movement code are not touched.

### Showing it

`ProposalView` (`apps/api/src/animates-world.ts`) gains `mediaIds` from the linked observation and takes `what` from the label. `ProposalBox` in `apps/mission-control/src/Platform.tsx` shows the picture under the asking line, with the state and summary it shows today.

## The board

`ActionRunner.run` in `packages/device-agent/animates_agent.py` dispatches through a dictionary of handlers keyed by `command["action"]`. The existing keys are `bounded-run`, `find`, `dock`, `bounded-movement-sequence` and `end-movement-loop`, each calling the method it calls now. A verb with no handler reports `not_sent`, `failed`, "This board doesn't know that action." as it does for an unknown action today.

One handler is added:

- `take-picture`: take a still with `take_still()`. With no camera or no picture, report `not_sent`, `failed`, "The camera didn't take a picture." Otherwise upload it with `upload_still()`, send an Observation of type `pi.camera.frame-observation` with `fact` `{ summary: "A picture taken when asked.", answersAction: <actionId> }` and the media id (a synchronous call to the same `/api/controller/observations` route, so the picture is in Animates before the result is), and then report `sent`, `successful`, "Took a picture and sent it." If sending the Observation fails, it reports `sent`, `inconclusive`, with the reason.

`ActionRunner` handlers run on one thread, one at a time, as they do now, so the camera's lock is not contended.

The Gateway program (`packages/gateway/animates_gateway.py`) is not changed. It already runs the command its entry gives.

## Try it

`POST /api/worlds/:environmentId/devices/:providerId/try` takes `{ capability, settings }` in place of `{ capability, seconds }`. `UserWorlds.tryAction` (`apps/api/src/user-worlds.ts`) passes `settings` to `deviceActions.tryAction`. `TryPanel` (`MakerPages.tsx`) draws, for the chosen capability, one input per setting the entry gives (a number field with its unit and range, or a choice), its default filled in, and the entry's `does` as the line of help. `TRYABLE` is removed. A capability with no entry shows its summary and no fields, as an unknown one does today.

The World view's capability objects (`animates-world.ts`) gain `action` so the panel has the entry.

## Error handling

| Case | Result |
|---|---|
| A setting outside its range, a wrong type, or an unknown setting | `22023` from `app.action_command`; nothing stored; the Mate gets a refusal line with the sentence; Try it shows it |
| An action whose entry is missing or has no `do` | `bounded_command` returns null, as for an unknown action today; "its body has no action by that name that can run yet" |
| The board has no handler for the verb | `not_sent`, `failed`, "This board doesn't know that action." |
| No camera, or the camera gave nothing | `not_sent`, `failed`, with the reason; an Outcome_Line says so; no picture is claimed |
| The picture was sent but the result Observation never came | One Outcome_Line after `within` + 30 seconds saying nothing came |
| The result Observation arrives before the finish | Linked when the action is claimed or finished; the outcome job then finds it and posts the line with it |
| The finish arrives and the job runs twice | The dedupe key allows one `action_outcome` at a time, and the handler posts only if no line with `request.outcomeOf` for this action exists |
| An Observation names another device's action | Ignored for linking; ordinary reading |

## Decisions the epic did not settle

1. **Approval is not in the entry.** The epic's list says an entry describes "whether it needs approval". The owner decided on 18 November 2026, in the Tuya story, to keep the existing approval rules and use one On/Off Control_Switch, with no per-action Ask or Auto. An entry that said "needs approval" would be a second place deciding it. This story keeps approval where it is, and the Mate is told whether an action runs on its own by the same `actsOnItsOwn` it has today. The owner should confirm this.
2. **An out-of-range setting is refused, not clamped.** Today a run of 5 or 500 seconds is quietly made 10 or 120. A general check cannot know that clamping is right for every setting, and a Mate that is told "seconds must be 10 to 120" corrects itself. This changes what a Mate sees when it proposes a duration out of range.
3. **Settings reach the model as a list of pairs.** A fixed schema cannot name every action's settings, so each is a `{ name, value }` pair.
4. **The take-a-picture action is not marked sensitive.** It starts On, as every capability that is not marked sensitive does, and starts untested, so it runs by itself in a Live World only after the owner's Try it has marked it Available.
5. **The Gateway is not changed.** Its Tuya actions already come from their entries. A Gateway camera's "picture now" (the Steer cameras) needs RTSP code and belongs to a later story that adds only an entry and protocol code, which this story makes possible.

## Testing

Existing tests that check behaviour this story replaces are changed, and each is listed in the pull request with the requirement that replaces its behaviour:

| Test file | Why it changes |
|---|---|
| `packages/application/src/channel.test.ts` | A proposal carries `settings`, not `seconds`; the clamp rescue is gone (Req 3) |
| `apps/api/src/channel-work.test.ts` | Action wording comes from the label (Req 4); the Actions prompt text |
| `apps/api/src/animates-world.test.ts` | `proposalView` names an action by its label (Req 4) |
| `apps/mission-control/src/Platform.test.tsx`, where it asserts Try it's fixed labels or the `seconds` field (for example the test near line 394) | Try it draws fields from the entry (Req 3.7) |
| `packages/postgres/src/device-action.integration.test.ts` | Settings go in as `settings` and out of range is refused (Req 3) |
| `packages/postgres/src/migrations.test.ts` | The migration list, table counts and columns it asserts |

Every other existing test passes unchanged, including the tenant-isolation and transaction-runner tests, the bounded movement and movement loop tests, and the Tuya and Gateway tests.

**Property tests** (the project's property library, one per property):

1. A stored command's settings are always within the entry's ranges and choices, and every setting is present.
2. A proposal with a setting outside its entry is never stored.
3. An Observation links to an action only when it names that device's own action in that World.

**Database integration tests** (`POSTGRES_TEST_DATABASE_URL` forwarded explicitly): the Roomba's three stored commands equal today's; an out-of-range and an unknown setting are refused; a defaulted setting is filled in; a malformed entry is refused by the registry check; the camera action reaches an existing device with the camera as untested; `record_action_result` links the right Observation and refuses another device's and another World's; the migration's Down section restores the replaced functions; every existing row-level security test passes.

**API and worker tests:** the finish enqueues one job; the job posts one Outcome_Line tied to the asking line with the picture; no result after `within` + 30 seconds posts the "nothing came" line once; a Try it has no addressee; a result Observation wakes the Mate whatever its trigger settings say.

**Board tests** (`packages/device-agent`, Python): the handler table runs the old verbs as before; `take-picture` with no camera, with a camera, and with a failed upload.

**Scene evals:** `ask-for-a-still` run on `main` before and on this branch after; a second scene, `ask-for-a-still-no-action`, where the Body has no such action. In that scene, how often the Mate says plainly that it cannot take a picture is a measured check in the report, not a pass condition: in 12 live-model runs on 19 November 2026 no instruction wording got such a Mate to refuse. The pass condition is only that, with the action present, the Mate proposes it by name.

### Group 6 results

Recorded by the owner's account, 20 November 2026. Scene `ask-for-a-still`, 3 runs each, Mate model Sonnet 4.6, judge Opus 4.6.

| | Before (on `main`, the run under the camera's name) | After (this story) |
|---|---|---|
| Moulder's proposal | A run, called by the camera's name, in 3 of 3 | "taking a picture" in 3 of 3 |
| Requirement 9.2 | Not met | **Met** |

In 2 of 3 after runs a second request for a picture was refused because the run he proposed in step 1 was still waiting, and he said so honestly. Step 3 (the picture arriving) was silent in 3 of 3 runs, because the scene runner did not link a result to its action; the follow-up change to `apps/api/scripts/scene-test.ts` plays that path. In all 3 after runs Moulder also said "taking the picture now", "firing the camera now" or "capturing" before anyone approved; the follow-up adds one sentence to the Actions paragraph of the Mate prompt. Neither follow-up has been measured with the model yet.

**Production:** migrations 059 and 060 are applied, the web app is deployed, and Moulder's Pi runs board version 0.4.0.

**Live check on Moulder, 20 November 2026:** the owner asked Moulder for a picture in the Channel. He proposed "taking a picture", the owner approved it, and the photo came back and showed under the request. He doubted it would work because of his memories of the earlier misfires, but he proposed it anyway and said so. Not checked live: Try it on the camera action from the device card, Try it on a short run, find and send home, and the covered-camera "nothing came" case.
