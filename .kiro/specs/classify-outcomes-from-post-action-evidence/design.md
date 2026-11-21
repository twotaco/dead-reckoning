# Design Document: Classify Outcomes From Post-Action Evidence

## Overview

The outcome field and the Outcome_Line already exist. What is missing is who decides the outcome. Today the board decides: `app.finish_device_action` copies the `outcome` word the board sent. This story moves the decision to one pure function on the server, fed with evidence.

1. **One classifier**, `classifyOutcome`, in `packages/domain/src/outcome-classifier.ts`. Pure: no database, clock or model.
2. **Two places call it.** At finish, with what is known then (command status, Device_Answer, and the device's own `evidence`). Again in the `action_outcome` job, after the action's `within` time, with every fresh Observation of the device since the claim. The second result is the one stored for good.
3. **An optional `expect`** on the action's registry entry says what a fresh reading must show. Without one, an action that returns something is judged by that thing arriving, and an action that returns nothing is honestly inconclusive.
4. **The evidence is stored** with the action in `post_observation_ids` (it exists and is unused) and in one new text column, `outcome_reason`.
5. **Tests close the command ledger's proof** for every action kind.

```text
board / Gateway ──▶ POST result {sent, response{summary, evidence?}, outcome (ignored)}
                         │
                         ▼
        app.finish_device_action  ── classifyOutcome(no fresh evidence yet) ──▶ outcome, reason
                         │  (enqueue action_outcome job, as today)
                         ▼
        action_outcome job, after `within` ── readingsBetween(claim → now)
                         │                      + response.evidence
                         ▼
                 classifyOutcome(all evidence) ──▶ app.settle_action_outcome ──▶ outcome, reason, post_observation_ids
                         ▼
                 Outcome_Line (reason + cited Observations) ──▶ Channel, proposing Mate
```

## What already exists

| Piece | Where | What this story does with it |
|---|---|---|
| `action_record.outcome` (`successful`, `failed`, `inconclusive`), `command_status`, `device_response`, `post_observation_ids` (never written) | `1762100000000_initial_schema.sql` | Reuses all four. `post_observation_ids` now holds the cited ids. |
| `app.finish_device_action` copies the board's `outcome` | `1762100000019_device_actions.sql` | Stops copying it. Calls the classification (task 2). The board's word stays in `device_response`. |
| A taken-but-never-reported action is closed `inconclusive` after 15 minutes | `app.claim_device_action`, latest in `1762100000035_bounded_movement.sql` | Unchanged. Requirement 6.3 tests it for every action. |
| `app.record_action_result` links the device's answering Observation as `result_observation_id` | `1762100000059_general_actions.sql` | Unchanged. A linked result is an Evidence_Item. |
| `ActionEntry`, `actionEntryOf`, `returns`, `within` | `packages/domain/src/action-entry.ts` | Adds optional `expect` to the type. |
| `catalog.check_action_entries` | `1762100000059_general_actions.sql`, latest form in `1762100000060_action_setting_step.sql` | Extended to check `expect`, in the new migration `1762100000071_classify_outcomes.sql`. |
| `action_outcome` job, `outcomeBody`, `readingsBetween` | `apps/api/src/channel-work.ts`, `packages/postgres/src/channel-repository.ts` | The job classifies, settles, then posts. `outcomeBody` reads the settled outcome and reason. |
| `PgDeviceActionRepository.finish`, `outcomeOf`, `recordActionResult` | `packages/postgres/src/device-action-repository.ts` | `finish` is unchanged in shape. A new `settleOutcome` is added beside `recordActionResult`. |
| `DeviceActionResult` (`sent`, `outcome`, `response`) | `packages/postgres/src/device-action-repository.ts`, built in `apps/api/src/controllers.ts` (line 282) and `apps/api/src/gateways.ts` | Keeps `outcome` as an accepted field and ignores it. |
| The Tuya before-and-after check | `_send_command` and `_remote_unlock` in `packages/gateway/animates_gateway.py` | Also returns `response.evidence`. |
| Claim and restart tests | `device-action.integration.test.ts` (claim once, closes an unreported action, Send home mid-run), `test_animates_gateway.py` (claim written first, restart reports uncertain), device-agent `test_bounded_movement_agent.py` and `test_home_and_alerts.py` | Reused. Task 5.1 lists what each already proves, and adds only the gaps. |

## The classifier

```ts
type CommandStatus = "not_sent" | "sent" | "uncertain";

type EvidenceItem = Readonly<{
  id: string | null;            // an Observation id, or null for a device-reported before/after
  capability: string;           // observation_type
  value: unknown;               // fact.value
  at: string;                   // ISO time the reading was taken
  source: "observation" | "device_report";
  before?: unknown;             // device_report only: the reading before the command
}>;

type Expectation =
  | Readonly<{ reading: string; becomes: string | number | boolean }>
  | Readonly<{ reading: string; changes: true }>;

type ClassifyInput = Readonly<{
  commandStatus: CommandStatus;
  claimedAt: string | null;
  now: string;
  within: number;               // seconds, 0 when the entry has none
  returns: "picture" | "reading" | "path" | "nothing";
  expect?: Expectation;
  evidence: readonly EvidenceItem[];
}>;

type Classification = Readonly<{
  outcome: "successful" | "failed" | "inconclusive";
  reason: string;               // plain words, shown to the owner and the Mate
  cited: readonly string[];     // Observation ids that decided it
  missing: string | null;       // for inconclusive: what would settle it
}>;
```

The rules, in order. The first that applies decides.

1. `not_sent` → `failed`, reason "Nothing was sent.", no citations (3.2).
2. `uncertain` → `inconclusive` unless an Evidence_Item satisfies the Expectation (4.2), then as rule 5.
3. Drop every Evidence_Item taken before `claimedAt`, and every device report whose `before` already equals the expected value (2.4, 2.5).
4. With an `expect`: a remaining item for `expect.reading` that `becomes` the value, or differs from `before` for `changes`, → `successful`, citing it. A remaining item for the reading with another value, once `now` is past `claimedAt + within` → `failed`, citing it (3.3). Otherwise `inconclusive`, missing "a reading of `<reading>` after the command".
5. Without an `expect`, and `returns` of `picture`, `reading` or `path`: a remaining Observation of the device that arrived after the claim and carries a linked result or the kind returned → `successful`, citing it. Otherwise `inconclusive`, missing "the device's own `<returns>` after the command".
6. Without an `expect`, and `returns` of `nothing`: `inconclusive`, reason "Nothing the device can sense shows this.", missing "a sense that can show it".

The classifier never returns `failed` for missing evidence (3.4), and never `successful` without a citation (1.3). Both are property tests.

### As built (differences from the sketch above)

- **`cited` holds Evidence_Items, not ids.** A device report has no Observation id, so a success shown only by the Gateway's own before-and-after would otherwise cite nothing (Property 1). `citedObservationIds(classification)` gives the ids stored in `post_observation_ids`.
- **Rule 5a, the device's own before-and-after without an `expect`.** Requirement 5.6 counts a device report "only if it shows a change or a value the Expectation names". With no Expectation, a report whose `before` differs from its `value` counts as `successful`; one with the same value, or with no `before`, does not count. Without this, the Tuya commands, which have no Action_Entry to carry an `expect`, could never be shown successful.
- **`EvidenceItem` gains `answersAction` and `hasPicture`** (observations only), so rule 5 can tell the linked result and a picture from an ordinary reading.
- **`ClassifyInput` gains `deviceSaid`**, the board's word, used only for the reason in Requirement 1.4.
- **A miss needs the reading itself taken after `claimedAt + within`** (Requirement 3.3), not only `now` past it.
- **`uncertain` stays `inconclusive` unless something shows success.** A later miss does not make it `failed`: the command may never have arrived.
- **A device report's `at` is the server's time for the result**, the only clock comparable with the claim's. The device's own time stays in the Device_Answer.
- **An inconclusive reason names what is missing in the reason itself**, ending "Missing: <what>." (Requirement 4.1), so the one `outcome_reason` column holds both; `splitReason` gives them back for the card.
- **An Observation's time is the device's own time when it gave one** (`source_time`), else when it arrived: a reading that arrives after the claim but was taken before it is not evidence.
- **`app.settle_action_outcome` also tests an owner's Try it**, as `app.finish_device_action` does at finish: without it, a picture or a reading shown only after finish would never mark its capability working. A consequence the owner should know: Find and Send home tried from the card no longer mark their capability working, because nothing shows them (decision 2), so a live World asks before running them.
- **The board's word is stored in the Device_Answer as `outcome`** when the response does not already carry one, and the result route no longer requires it.
- **A bounded movement sequence is not settled by the job**: it reports through its Look_Again, as before, so its outcome is the one classified at finish.

### Changed at review (PR #135)

An independent review found the first build too generous in places. What changed:

- **Rule 5 counts only the action's own answer.** For `returns` of `reading` or `path` (and `picture`), only the linked result (`answersAction`) or a fresh Observation of the read capability the entry names in its new `answeredBy` counts. Before, any fresh Observation of the device counted, so a robot's status heartbeat was "its path came back", and a stuck plug's linked reading of the wrong value was a success. The Roomba's run now names `local.telemetry.robot-path`.
- **Expectations take their value from the command.** `becomes` and the new `matches` accept `"{setting}"`, filled from the stored command, with an optional numeric `tolerance`; `matches` compares an object reading field by field (for a pan and a tilt). The words on and off match a reading of true and false. The Tapo controls now carry such an `expect` (switch: `tapo.reading.power` becomes `{power}`; brightness, white temperature and colour: their reading becomes the setting, tolerance 1, colour judged by its hue). A reading that does not match is inconclusive before claim + `within` and failed after; it is never successful, and a matching reading wins. A command missing the named setting is inconclusive.
- **The device's own before-and-after carries `wanted`**, the value the command asked for. Without an `expect`, a report counts only when it changed to `wanted`. The Gateway sends it (VERSION 0.3.4).
- **A device report for a capability the device's registry entry does not name is dropped** at finish, from the classification and from the stored Device_Answer (in the repository, which has the registry; the controller only checks the shape).
- **`app.settle_action_outcome` returns false when already settled** instead of raising, so the caller's transaction stays usable.
- **A reading the device dated up to 5 seconds before the claim counts when it arrived after it** (`CLOCK_GRACE_SECONDS`), for a board whose clock runs slow.
- **An entry with an `expect` needs its `within`**, and a reason never exceeds 500 characters (values in it are cut to 60).
- **`splitReason` splits only an inconclusive reason.**
- The registry check refuses each malformed form, an unknown `{setting}`, a negative tolerance, a tolerance beside `changes`, a `matches` of no fields, and an `answeredBy` that is not a reading of the same model.

### Changed at the verification pass

- **A miss is decided at judging time.** Once `now` is past claim + `within`, the latest fresh reading of the expected capability in the window that does not match is a miss, citing it. Before, a miss needed the reading itself taken after claim + `within`, so a stuck relay, whose only reading is the Gateway's answer about 2 seconds after the command, stayed inconclusive.
- **Evidence has a window.** It ends at the result time (`finishedAt`, a new input; the time of judging at finish) plus `within`; without a result time, at claim + `within`. The job reads readings only up to that end. An Observation that names another action as the one it answers (`answersOtherAction`) is never evidence. So a retry that works, or a person switching the plug by hand later, cannot settle an earlier action.
- **The clock grace applies only to the action's own linked answer** (Requirement 2.4). Every other reading uses the claim as a strict cutoff.
- **A device report's `wanted` is checked against the stored command**: it must equal one of the command's values, or the command must carry no value but its operation and `wanted` be true (an unlock).
- **`answeredBy` is refused on an entry that returns nothing.**
- **Not done, and why:** the review asked to drop an Observation that already showed the wanted value before the claim, "if consistent". It is not: deciding it needs readings from before the claim to change the result, which Requirement 2.4 and Property 3 forbid. The device report case (2.5) is decided by the report's own `before`, which is part of the report. A Tapo switch commanded to the state it was already in is therefore judged successful from its answer; the owner may want 2.5 widened, which would change Property 3.

The device's own word: the Gateway's Tuya driver already reads the device before and after. It now puts that in `response.evidence` as `{ capability, value, before, at }`. The server turns it into an Evidence_Item of source `device_report`. Boards that send no `evidence` are judged on Observations alone, so the Roomba's "dock" is `inconclusive` until the Roomba's own state reading arrives and an `expect` says what it must show. That is the honest result today (see decision 2).

## The registry's `expect`

An action entry may carry:

```json
"expect": { "reading": "tuya.reading.switch-state", "becomes": true }
```

or `{ "reading": "<capability>", "changes": true }`. `catalog.check_action_entries` is extended (not replaced) to refuse an `expect` that is not an object, has a `reading` that is not the name of a read capability in the same model, has both or neither of `becomes` and `changes`, or has a `becomes` that is not a string, number or boolean, each with its own message. An entry with none is accepted. The names used by the existing models are read in task 1.1; no capability name is invented here.

The migration adds `expect` only to entries whose reading it can read from an existing model. An entry it cannot match stays without one and is judged by rules 5 and 6.

### Task 1.1: every action in the registry, and the reading that could show it

Read on the merged main of 2026-11-21 (migrations up to `1762100000070`). Tapo arrived on main after this spec was written (`1762100000068`), so it is listed too. Tuya's three actions have a `command` or an `operation` but no Action_Entry, so they cannot carry an `expect` without one, and adding an entry would change the command `app.bounded_command` builds for them.

| Model | Action | `returns` | `within` | A read capability that could show it | `expect` added |
|---|---|---|---|---|---|
| irobot-roomba-960, irobot-braava-jet-m6 | `local.action.bounded-start-stop` | path | 240 | `local.telemetry.robot-path` arrives (rule 5) | none: rule 5 already judges the path |
| irobot-roomba-960 | `local.action.find` | nothing | - | none: no reading shows a sound was played | none (decision 2) |
| irobot-roomba-960 | `local.action.dock` | nothing | - | `local.telemetry.robot-state`, but its docked value is not recorded in the registry | none (decision 2) |
| raspberry-pi-camera | `pi.camera.take-picture` | picture | 30 | the linked picture (rule 5) | none (decision 6) |
| tapo-l530e | `tapo.action.switch`, `set-brightness`, `set-white-temperature`, `set-colour` | reading | 10 | `tapo.reading.power`, `brightness`, `white-temperature`, `hue`; the value depends on the setting, which a fixed `becomes` cannot name | none (decision 6) |
| tapo-p105 | `tapo.action.switch` | reading | 10 | `tapo.reading.power`, value depends on the setting | none (decision 6) |
| tuya-smoke-alarm | `tuya.action.alarm-mute` | no entry | - | the Gateway's own before-and-after of the `muffling` code (rule 5a below) | none: no entry |
| tuya-door-lock | `tuya.action.remote-unlock` | no entry | - | the Gateway's unlock log, `tuya.event.unlock-app` (rule 5a below) | none: no entry |
| raspberry-pi-zero-w, smart-light-switch, tplink-tapo-c520ws | `pi.usb.serial-relay`, `local.action.bounded-on-then-off`, `onvif.ptz-control` | no entry | - | none | none: no entry |

So the first build added no `expect` to any entry. After review, the Tapo controls get one whose value comes from their own setting, and the Roomba's run names its path reading in `answeredBy` (see "Changed at review").

## Where it runs

- `app.finish_device_action` gets a new last step. The classification at finish needs no Observation read, so it is done in TypeScript before the call: `PgDeviceActionRepository.finish` calls `classifyOutcome` with the command status, the Device_Answer's `evidence` and no Observations, and passes the result to the function in place of the board's word. The function still checks that the outcome is one of the three. A board that sends `successful` with nothing to back it is stored `inconclusive` (1.4).
- `app.settle_action_outcome(action_id, outcome, reason, observation_ids)` is new, written like `app.record_action_result`: only the character agent (`character_write`), the action's own World, the action finished, and an outcome that is not yet settled. The first settlement stays (4.4). It sets `outcome`, `outcome_reason`, `post_observation_ids`, bumps `version`.
- `app.action_record.outcome_reason text` is new, with a comment. `settled_at` is not added: the outcome counts as settled once `outcome_reason` is set by the job (decision 3).
- The `action_outcome` job, after its wait, reads `readingsBetween(claim → now)`, the linked result, and the Device_Answer's `evidence`, calls `classifyOutcome`, calls `settleOutcome`, then posts the line from the settled row. It keeps its one wait and its once-only guard (`lineExists`).
- `outcomeBody` says the reason: "Nothing came back. Not sure it happened." becomes the classifier's reason with the cited Observations attached through the line's `observationIds`. The text the Mates read keeps its present shape (`<label>: <what>`).
- The action entry on the card reads `outcome`, `outcome_reason` and `post_observation_ids` that `DeviceActionSummary` already carries or gains one field for (`reason`).

## Command ledger proof

Task 5 lists, per action kind (bounded run, Find, Send home, picture, Tuya command, Tuya unlock), which of four properties are already tested, by file and test name, and adds a test for each gap: one winner for concurrent claims; a second result refused; a lost response closed inconclusive and not resent; a restart after a claim reported uncertain and not resent. The tests are written against the existing ledger. The story changes ledger code only if a test finds a gap, and then reports it (Requirement 6.6).

## Decisions the epic did not settle

1. **The epic's tags 8.1 and 8.2.** Frozen Requirement 8 is facts versus fiction, and no frozen requirement describes the Gateway command ledger. This story replaces 7.3, 7.4 and 7.5, which hold the classification rules, and writes the ledger proof as new Requirement 6. If the owner meant other frozen numbers, the "Replaces" line is what to change.
2. **Find, Send home and the dock are `inconclusive` for now.** They return nothing and the Roomba reports no reading that shows them. Judging them successful would be the board grading itself, which this story ends. Roomba stories can add an `expect` when the Roomba's own state reading exists.
3. **The outcome settles once.** A reading that arrives after the job has run does not change it (Requirement 4.4). A later correction would change what a Mate was told. If the owner wants late upgrades, the Requirement 4.4 line is the one to change.
4. **The board's `outcome` word is ignored, not refused.** Older programs keep working. The Roomba's board program is not changed.
5. **`expect` is data, not code.** It is set by migration or an agent's registry proposal, as `action` is. Editing a model on the registry page does not write it. shortcut: no page editing of `expect`, until the registry page edits `action` too.
6. **No camera or Tapo entry gets an `expect` here.** Their stories add it as they add the capability. They get the classifier at no cost.

## Error handling

- A result whose `evidence` is malformed is stored without it and judged on Observations only.
- A classification that cannot read the registry entry (an action with no entry) uses rule 6.
- `settle_action_outcome` for an action in another World, an unfinished action or an already settled one raises a plain error and changes nothing. The job treats "already settled" as success.
- A job that runs twice posts one line (the existing guard).

## Testing

Existing tests change only where the board's word was the outcome. Task 2 lists each: the tests in `device-action.integration.test.ts`, `controllers.test.ts` and `gateways` tests that send `outcome: "successful"` and expect `successful` stored. They are replaced by the new rule and are listed in the pull request with Requirement 1.4. The tenant-isolation, transaction-runner, Tuya, Gateway and bounded movement tests pass unchanged; if another test fails, the build stops and asks.

New tests, by requirement:

- Classifier table tests (1.3, 2.1 to 2.5, 3.1 to 3.4, 4.1 to 4.3): every rule, with a fixed `now`.
- Property tests: never `successful` without a citation; never `failed` for missing evidence; a reading before the claim never changes the result.
- Database (5.2 to 5.4): finish stores the classification; `settle_action_outcome` is once-only, scoped, and writes the ids.
- Channel (5.3, 5.5, 7.3): the job classifies, settles, posts one line with the reason and cited Observations, and wakes the Mate once.
- Gateway program (5.6): the Tuya result carries `evidence`; no evidence when the before-reading failed.
- Registry (the `expect` check): accepts none, refuses each malformed form.
- Ledger (Requirement 6): the gap tests of task 5.
- A Mission Control component test of the reason and the cited Observations (7.1, 7.2).

## Changed by Steer gateway cameras

Steer gateway cameras (its Requirement 8.2) judges a camera look with the `matches` form as built here, and adds three things to this classifier, for every device. Requirements 2.5, 5.4 and 5.6 above are edited in place to say so.

- **A device report made of fields.** A Device_Answer's `evidence` `value`, `before` and `wanted` may each be a plain value or an object of 1 to 10 named plain fields, such as `{"pan": 0.5, "tilt": -0.2}`. Nothing nested; a malformed one is dropped as before. `sameReading` compares two such readings field by field.
- **Already there.** When the device's own fresh report of the expected reading shows its `before` already matched, the outcome is `inconclusive`, "It already showed that before the command.", missing "a change the command made", whatever reading came after it (`ALREADY_THERE_REASON`). Before, the report was dropped and a later Observation that matched could make the outcome successful, though it showed nothing the command did.
- **Citing what it returns.** When an entry that returns a picture, a reading or a path is successful by its Expectation, the action's own linked Result_Observation, when it came after the claim, is cited after the reading that decided it, so a look's still is shown with its position.
