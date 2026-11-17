# Design Document: Complete Channel Decisions and Investigation Openings

## Overview

This story lets the Channel open, argue, decide, and end a case, and adds the daily spend alarm. It changes these places:

1. **The Channel's types and validators** (`packages/application/src/channel.ts`, with new pure helpers beside it). A Mate's turn and the Director's choice can carry a case block: open, challenge, settle, withdraw, decide, close.
2. **The Investigation tables** (new migrations, `packages/postgres/src/repositories.ts`). A case may have no initiating Observation, a World has at most one open Channel_Case, and the repository can open a case from the Channel, add entries, record retry state, record its outcome, and end it.
3. **Channel work** (`apps/api/src/channel-work.ts`). It loads the open case and the recently closed ones, gives them to each turn, applies the case block, links the right messages to the case, shares a shown picture, and ends a case with one reflection per participating Mate.
4. **The worker** (`apps/api/src/worker.ts`, `apps/api/src/server.ts`). It reports each failed attempt to a hook that records retry state, ends the case Incomplete when a job fails for good, and raises spend alarms on its idle task.
5. **The World page and the MCP.** One warning on the World page for members who may edit setup, and a case id and role on each Channel message the MCP returns.
6. **Measurement.** One scene and one live-count script.

It adds no case page, no new job kind, and no new model call: the case-end Memory_Decisions use the existing reflection call. The gateway's Investigation driver is not touched. Mission Control's case views were not checked and are out of scope (they belong to Character continuity and case views).

```text
Mate turn / Director choice ──▶ validators (grounds, challenge + settling evidence, decide, closed question)
        │                                    │
        ▼                                    ▼
 Channel_Message (linked only if it     open / append / settle / close the case
 acts in, answers, or cites the case)             │
        │                                         ▼
        ▼                              Case_History: entries, outcome, positions,
 later turns see: case question,       Memory_Decisions; Concluded / Unresolved
 open challenges, closed cases,        end Completed, Incomplete ends Incomplete
 repeats, shown picture
```

## Architecture

### The case, step by step

1. A Mate or the Director decides something needs looking into and says so in its case block, with a question and Grounds. The validator keeps it only with both, and, if the question matches a case closed in the last 7 days, only with a Grounds id the old case did not have (Requirement 1.2, 1.6).
2. Channel work opens the case in its own transaction under the `investigation_advance` operation, after the speaker's message is saved, so a refused opening never costs a Mate its words. If a Channel_Case is already open, the opening joins it. The Director posts a line that the case opened.
3. The case starts in status `deciding` with the pending step `make_decision`, for good. It is not given `begin_interpretation` or `interpret_mate`, which are the gateway's steps. It is marked `payload.origin = 'channel'`, and the gateway's pending list leaves it out.
4. A message is linked to the case (`channel_message.investigation_id`) only when it carries a case action, answers a linked message, or cites an Observation among the Case_Records. Every other message in the World stays out of the case.
5. A Mate that disagrees makes a Challenge naming another Mate's line, with Grounds and its Settling_Evidence. The Challenge stays open until a later message names it and cites an Observation posted after it, or the challenger withdraws it, or the case ends. Later turns of every Mate are given the open Challenges.
6. If the challenged Mate says the same thing again with no Grounds the case did not already have, the repetition is recorded and that Mate's next turn is told the claim is already disputed and what would settle it.
7. While a Challenge is open, a physical proposal must name the Challenge it addresses.
8. A proposal that needs Human_Approval moves the case to `waiting_for_approval`. When the Action_Record is approved and has run, rejected, or expired, the Heartbeat settles the case (Requirement 6).
9. The Director or a Mate closes the case as Concluded or Unresolved. The Heartbeat ends a quiet case Unresolved. The worker ends a case Incomplete when a step fails for good.
10. When a case ends Concluded or Unresolved, each participating Mate gives one Memory_Decision through the existing reflection, and the case's outcome, positions and decisions are written to the Case_History before it moves to its end status.

### Where each rule lives

| Rule | Where |
|---|---|
| A case opening needs a question and given Grounds | `validateMateTurn`, `validateDirectorChoice` |
| A closed question stays closed unless new evidence is cited | Same validators, with `endedCases` in the input, and `matchesClosedCase` |
| A challenge names another Mate's line, cites given Grounds, states Settling_Evidence | `validateMateTurn` |
| A challenge is settled only by an Observation or a member message posted after it, with the kind recorded | `validateMateTurn` (the `settle` block) |
| A physical proposal addresses an open Challenge | `validateMateTurn` |
| A repeated claim is detected | `repeatsClaim` in `loadScene`, written to the next turn's input |
| A message gets a Case_Link only for the three reasons | `linksToCase`, used by `mate_turn` and `direct` |
| At most one open Channel_Case per World | Partial unique index (migration), and `openFromChannel` joins instead of failing |
| A Channel_Case is not listed to a gateway | `listPendingForGateway` query |
| Image bytes only to the capturer, then only after it is shown | `mate_turn` handler (what it reads and passes) |
| Retry bound | `pending_work.max_attempts` (3), unchanged |
| Retry state and Incomplete on final failure | Worker hook, `InvestigationRepository.recordRetry` and `advance` |
| Concluded and Unresolved end `completed`, Incomplete ends `incomplete`, outcome kept apart | `app.set_case_outcome` and `advance` |
| One alarm per World per local day | `app.spend_alarm` unique key and `app.raise_spend_alarms()` |

## Components and Interfaces

### Channel types (`packages/application/src/channel.ts`)

`ChannelLine` gains optional `observationIds` (the Observations the line cites), so a turn can tell which Observations were posted after a Challenge. It is filled from the message record's existing `observationIds`.

`MateTurnInput` gains an optional `case` for the open Channel_Case, `endedCases` for Closed_Cases of the Closed_Window, and `shown` for the newest Shown_Picture:

```ts
case?: Readonly<{
  id: string;
  question: string;
  /** Challenges not settled or withdrawn, each by the id of its message. */
  openChallenges: readonly Readonly<{ messageId: string; by: string; against: string; againstMessageId: string; grounds: readonly string[]; settledBy: string }>[];
  /** What it has decided so far, in plain words, oldest first. */
  decisions: readonly string[];
  /** Present when this Mate's last line in the case repeated a Disputed_Claim with no new Grounds. */
  repeated?: Readonly<{ claim: string; settledBy: string }>;
}>;
endedCases?: readonly Readonly<{ id: string; question: string; outcome: "concluded" | "unresolved" | "incomplete"; reason: string; stillUnknown: readonly string[]; endedAt: string; recordIds: readonly string[] }>[];
shown?: Readonly<{ messageId: string; by: string; label: "interpretation" | "speculation"; note: string; image: Uint8Array }>;
```

`DirectorInput` gains the same `case` and `endedCases` (and `shown`).

`MateTurn` gains, only when used, so existing turns compare equal:

```ts
case?: Readonly<{
  open?: { question: string; grounds: readonly string[]; reopens?: string };
  challenge?: { messageId: string; grounds: readonly string[]; settledBy: string };
  settle?: { messageId: string; grounds: readonly string[]; evidenceKind: "observation" | "member_message" | "both"; finding: "challenger_right" | "claim_right" | "neither" };
  withdraw?: { messageId: string };
  decide?: { kind: "watch" | "no_change"; reason: string; addresses?: string };
  close?: { outcome: "concluded" | "unresolved"; reason: string; answeredBy?: readonly string[]; stillUnknown?: readonly string[] };
}>;
// MateTurn.propose gains `addresses?: string` (an Open_Challenge's message id).
// MateTurn gains `pictureLabel?: "interpretation" | "speculation"` beside `picture`.
```

`DirectorChoice` gains `case?: { open?: { question; grounds; reopens? }; close?: { outcome; reason; answeredBy?; stillUnknown? } }`.

### New pure helpers (`packages/application/src/case.ts`, new)

- `sameWords(a, b)`: the share of the shorter text's words (longer than two letters) found in the other, the measure the Scene_Eval's Repeats check uses (80% or more counts as the same).
- `matchesClosedCase(question, reopens, ended)`: true when `reopens` names an ended case id that was given, or the question has `sameWords` with an ended case's question.
- `repeatsClaim(lastLine, disputed, caseRecordIds)`: true when `sameWords(lastLine, disputed)` and the line cites no Observation outside the case's records.
- `linksToCase(message, openCase)`: the Case_Link rule of Requirement 1.9.

### Validators

- **Opening** (`validateMateTurn`, `validateDirectorChoice`): kept only with a trimmed question of at most 300 characters and at least one Grounds id in the set the author was given (the Mate's sensed Observation and the recent line ids, as `givenIds` does for movement; the Director's recent lines and readings, as `directorAsk` does). When `matchesClosedCase` is true, it is kept only if one Grounds id is not among that Closed_Case's `recordIds`. A drop is one Validator_Rescue, and the drop carries the Closed_Case's id so Channel work can say what that case found.
- **Challenge**: `messageId` must be a recent line from another Mate, with at least one given Grounds id and a non-empty `settledBy` (at most 300 characters). A case must be open, or the same turn opens one.
- **Settle**: names an Open_Challenge, a finding, and cites at least one id of either kind: an Observation id that appears in the `observationIds` of a line posted after that Challenge's message (or is the Mate's own `sensed.id`), or the id of a line from a member (`kind: "member"`) posted after that Challenge's message. The Mate says which of the two it relies on; the validator checks that every cited id is of that kind and is later than the Challenge, and sets `evidenceKind` to `observation`, `member_message`, or `both` when the ids are of both kinds. Whether a member's line really answers the claim is the Mate's judgement, as the finding is; the validator only checks that the line is a member's and is later.
- **Withdraw**: names an Open_Challenge whose challenger is this Mate.
- **Decide**: needs a reason. A `watch` or `no_change` with `addresses` keeps it only when it names an Open_Challenge. Every id it cites must be given (Requirement 4.3).
- **Proposal and Open_Challenges**: when `input.case.openChallenges` is not empty, a proposal is kept only with `addresses` naming one of them. Otherwise the proposal is dropped, `say` stays, and one Validator_Rescue is counted. The movement proposal's own checks run first and are unchanged.
- **Close**: needs a reason and an open case. `concluded` needs at least one `answeredBy` id that is a record: an Observation a given line cites (or the one the Mate sensed, or a reading the Director was given) or a member's line. A character's own line is not a record, so "most likely" ends `unresolved`. `unresolved` needs at least one `stillUnknown` string and may carry a `bestGuess`, which `endChannelCase` keeps as the closer's entry in `positions` (the Director gets its own entry).
- **Nothing new** (`nothingNewSince` in `case.ts`, used by `mate_turn`): `case.nothingNew` is set on a Mate's input when nothing new has reached the case since its own last linked line, by the rule in Requirement 3.11. The question stays in the input; the instruction tells the Mate to add something new, gather evidence, or stay silent. The Director's input does not carry it.
- **Reopening**: the instructions tell a Mate and the Director to reopen a Closed_Case, concluded or not, with `case.open` and `reopens`, when a new reading or later member line bears on it. The Closed_Cases (question, outcome, reason, still unknown) are given on every turn; the new evidence is the Grounds id outside the old case's records that Requirement 1.6 asks for.
- **Picture label**: `pictureLabel` is `"speculation"` only when the Mate said so, and `"interpretation"` otherwise. It is kept only with `showImage`.

### Instructions and schemas

`MATE_SYSTEM`, `DIRECTOR_NEXT_SYSTEM` and `DIRECTOR_HEARTBEAT_SYSTEM` gain a paragraph each, in the same plain style: open a case only for something that needs looking into or acting on, and not for a question already closed; challenge by naming the line and saying what would settle it; settle a challenge by citing a new Observation or a member's later message that answers it; do not repeat a claim that is already disputed; address an open challenge before proposing; end a case as concluded when the evidence answers, or as unresolved when you looked and could not tell; and call a description of a picture what it is. `MATE_TURN_SCHEMA` and `DIRECTOR_SCHEMA` gain the new optional fields with `additionalProperties: false`, using only objects, strings, arrays of strings, and enums, which keeps them inside the subset the production schema check (Complete character voice validation) uses.

### Database (`packages/postgres`)

Three new additive migrations, each with the next free number at build time (the latest today is `1762100000044_agent_draft_lookup.sql`). Existing migrations are never edited. Each has its entry in `packages/postgres/MIGRATIONS.md` in the same commit as the migration, and each is applied only to the test database. No row-level security policy is weakened or replaced. Files are written with the file-editing tool, not a shell heredoc.

**Migration A: cases (task 2.1).**

- `ALTER TABLE app.investigation ALTER COLUMN initiating_observation_id DROP NOT NULL`. The composite foreign key to `app.observation` does not apply to a NULL column, and `investigation_initiating_observation_unique` allows several NULLs, so Observation-started cases keep their one-per-Observation guarantee.
- `CREATE UNIQUE INDEX investigation_one_open_channel_case ON app.investigation (organization_id, environment_id) WHERE ended_at IS NULL AND payload->>'origin' = 'channel'`.
- `app.set_case_outcome(target_investigation_id uuid, outcome text, reason text, still_unknown jsonb, positions jsonb, memory_decisions jsonb)`: `SECURITY DEFINER`, allowed only to the background agent under `character_write` (as `app.append_case_history` is), only for an open case in a World the principal is scoped to. It sets `case_history.outcome`, `outcomeReason`, `unresolvedQuestions`, `positions`, and `memoryDecisions`, and moves the case and checkpoint versions together, as `append_case_history` does. `outcome` is `concluded`, `unresolved` or `incomplete`. It is granted to `dead_reckoning_runtime` and revoked from `PUBLIC`.
- No policy and no grant change on `app.investigation` or `app.processing_checkpoint`. The existing `investigation_insert`, `investigation_update`, `processing_checkpoint_insert` and `processing_checkpoint_update` policies already admit the World's background agent under `investigation_advance`.
- A `-- Down Migration` section that drops the function, clears `action_record.investigation_id` and `channel_message.investigation_id` for the NULL-observation cases, deletes their `processing_checkpoint` rows and then the investigation rows, drops the index, and runs `ALTER COLUMN initiating_observation_id SET NOT NULL`.

**Migration B: the spend alarm (task 7.1).** New table `app.spend_alarm` and new function `app.raise_spend_alarms()`; see "The spend alarm" below. Its Down section drops the function and the table.

**Migration C: case detail in the MCP's events (task 8.1).** `CREATE OR REPLACE FUNCTION app.agent_read_events(bigint, integer)`, with the same signature and the same body as migration 39 plus two keys in the `channel_entry` detail: `caseId` (`m.investigation_id`) and `caseNote` (`m.request -> 'case'`). Its Down section restores migration 39's body exactly.

**Types.** `CaseHistoryState.initiatingObservationId` and `InvestigationCheckpointRecord.initiatingObservationId` become `string | null`, and `mapCaseHistory` accepts `null` there and still rejects a missing or non-string value of any other kind. `CaseHistoryState` gains optional `outcome`, `outcomeReason`, `positions`, and uses its existing `memoryDecisions` and `unresolvedQuestions` fields.

**Repository.** `InvestigationRepository` gains these methods, each refusing any principal other than a background agent under the stated operation, as `startFromObservation` does:

```ts
openFromChannel(input: { investigationId; caseHistoryId; question; participantMateIds; initiatingObservationId: string | null; reopens: string | null; now }): Promise<{ disposition: "created" | "existing"; investigation }>;
appendCaseEntry(investigationId: string, entry: Record<string, unknown>, evidenceId: string | null): Promise<void>; // operation character_write; calls app.append_case_history
setCaseOutcome(investigationId: string, outcome: { outcome; reason; stillUnknown; positions; memoryDecisions }): Promise<void>; // operation character_write; calls app.set_case_outcome
recordRetry(investigationId: string, retry: { step: string; attempts: number; lastError: string; at: string }): Promise<void>; // operation investigation_advance; writes processing_checkpoint.retry_state only
openChannelCase(environmentId: string): Promise<InvestigationCheckpointRecord | null>;
closedChannelCases(environmentId: string, since: string, limit: number): Promise<readonly ClosedChannelCase[]>;
```

`openFromChannel` inserts the row at `deciding` with pending step `make_decision` and `payload.origin = 'channel'` (effect id `investigation:<id>:make_decision`), records `reopens` in the payload and Case_History, and when the unique index finds another open one, returns that one as `existing`. `recordRetry` does not change `version`, so a concurrent `advance` is not made to fail by a retry note. Ending uses the existing `advance`: `mark_incomplete` from any open status for Incomplete, and for Concluded and Unresolved `continue` to `concluding`, then to `memory_decisions`, then `complete`, each with its own effect id, in one transaction. Both end `completed`. The Case_Outcome field is what tells them apart.

`NewChannelMessage` gains optional `investigationId`, written to the existing `channel_message.investigation_id` column, and `ChannelMessageRecord` gains `investigationId`. `listPendingForGateway` adds `AND investigation.payload->>'origin' IS DISTINCT FROM 'channel'`. Neither `OutboundCheckpointDriver` nor its tests change.

**Case entries.** `app.append_case_history` (migration 42, already granted) is reused as is. Each entry has a `kind`: `evidence_shown`, `response`, `challenge`, `settled`, `withdrawn`, `repeat`, `decision`. Examples:

```json
{ "kind": "challenge", "messageId": "…", "mateId": "…", "againstMessageId": "…", "againstMateId": "…", "grounds": ["…"], "settledBy": "a second picture after the light is on", "at": "…" }
{ "kind": "settled", "challengeMessageId": "…", "messageId": "…", "grounds": ["…"], "evidenceKind": "observation|member_message|both", "finding": "claim_right", "at": "…" }
{ "kind": "decision", "decision": "act|watch|no_change", "messageId": "…", "mateId": "…", "reason": "…", "actionId": "…|null", "addresses": { "messageId": "…", "mateId": "…" } }
```

Each message that gets a Case_Link also keeps `request.case = { id, role }` in its existing structured `request` column, where `role` is one of `opened`, `challenge`, `settle`, `withdraw`, `decision`, `response`, `repeat`, `shown`, `ended`. A `repeat` message also keeps `repeatsChallenge` (the challenge message id).

### Channel work (`apps/api/src/channel-work.ts`)

- `loadScene` also reads `investigations.openChannelCase`, `closedChannelCases` for the Closed_Window, the case's linked messages and entries, and the newest message with `mediaIds` in `recent`. It builds `case`, `endedCases` and `shown` for the turn, and the `repeated` note from `repeatsClaim` on the Mate's last linked line.
- `mate_turn`: the capturing Mate still gets `sensed.image`. For any Mate, `shown.image` is read with the existing `channel.stillKey` and `StillReader.read` for the newest Shown_Picture in `recent`. No path reads media that was not shown.
- After the Mate's message is saved (its own transaction): link it to the open case when `linksToCase` says so, then apply, each in its own transaction, the case block (open, challenge, settle, withdraw, decide, close), then `propose` as now. Each failure is logged like a refused proposal and says why in the Channel through the Director, as `refusedAction` does. A dropped opening for a Closed_Case is answered with a Director line addressed to the opener that gives that case's Case_Outcome and reason.
- A turn woken by another Mate's line records `request.case.role = "response"` and a `response` entry. `director_turn` passes the `afterMessageId` it already has to `mate_turn` as `answers`.
- `director_turn` and `heartbeat` pass `case` and `endedCases` to the Director and apply its `case` block through the same function a Mate's block uses.
- **Ending a case** (`endChannelCase`, new): for Concluded or Unresolved it reads the case's participants (the Mates with a linked line), calls the existing `model.reflect` once per participant with the case's linked lines as the exchange, validates and merges each decision with `validateDecision`, `checkSources` and `mergeDecision` and saves with the version check, exactly as the wrap-up does, then writes `positions`, `memoryDecisions`, `stillUnknown` and the outcome through `setCaseOutcome`, then advances the case to its end status. The wrap-up's per-Mate reflection is moved into one function, `reflectMate`, used by both the wrap-up and `endChannelCase`, with no change in what the wrap-up does. A participant whose reflection throws gets a `memoryDecisions` entry that keeps nothing and says so, and the case still ends. The Director posts the closing line with `request.case = { id, role: "ended", outcome, reason }`.
- The Heartbeat also ends a case with no Case_Link for the Case_Idle_Limit Unresolved ("went quiet", still unknown: the question and each Open_Challenge's Settling_Evidence), and settles a `waiting_for_approval` case from `deviceActions.latest`: `approvalStatus` `rejected` or `expired` ends it Concluded, Unresolved or Incomplete as Requirement 6.2 says; an action with `outcome` set moves the case through `command_ready` and `observing` to `deciding` again, so the case stays open for the post-action look.

### How this fits Grounded memory and continuity

Grounded memory and continuity (merged, in `main`) owns what a Memory_Decision is and how it is checked and kept: the reflection's `decision` object, `validateDecision`, `checkSources`, `mergeDecision`, the Importance and Source rules, and `sameAs`. Its design lists "opening, advancing and closing cases" as not in it, and says this story calls `mergeDecision` when a case closes. This story does exactly that and nothing more:

- It reuses the same reflection call and the same validation and merge, so a case-end Memory_Decision follows every memory rule that story made. A repeat of a Memory the Mate holds becomes an update through `sameAs`, not a second Memory.
- A Mate may therefore have an exchange wrap-up decision and a case-end decision for the same events. The `sameAs` rule keeps that from becoming two memories of the same thing.
- It adds no memory field, no memory rule and no change to `memory.ts`. The case's own record of the decisions is `memoryDecisions` in the Case_History, which the frozen `CaseHistoryState` already has.
- Its freshness measure and live freshness script are unchanged. The live count script here (Requirement 9) is separate and reads the same MCP.

### Worker (`apps/api/src/worker.ts`)

`WorkerOptions` gains an optional `onFailure(job, as, message, outcome)`. After a failed attempt, `runOnce` calls it once, inside a try that logs and carries on if the hook itself throws, so a failing hook never stops the worker. `channelWorkHandlers` is given the hook through `server.ts` (`apps/api/src/server.ts`, where the worker is built).

The hook acts only for `mate_turn`, `director_turn`, `wrap_up`, and `heartbeat` jobs. If the World has an open Channel_Case, it calls `recordRetry` with the step, `job.attempts`, the error text cut to 500 characters, and the time. When `outcome` is `failed` (the Retry_Bound), it also calls `setCaseOutcome` with outcome `incomplete` and the reason `"<kind> failed after <n> attempts: <error>"` and no Memory_Decisions, then `advance` with `mark_incomplete`, which records the failed step in the case's `completion`.

### The spend alarm

What spend data exists: `app.model_usage_record` (migration 38) holds one row per model call with `actor_id`, `actor_kind` (`mate` or `director`), `model_identifier`, `input_tokens`, `output_tokens`, `elapsed_ms` and `called_at`, written by `insertModelUsageRecord` (`packages/postgres/src/event-infrastructure.ts`) from `metered` in `channel-work.ts`. The MCP's `read_spend` (`app.agent_read_spend`, migration 39) reports it per UTC day, per Mate or Director, per model. **No price or cost is recorded anywhere**, so the alarm counts tokens (input plus output; a failed call with no token counts is 0). A cost alarm would need a price table that does not exist, and is not built here.

- **Setting (new):** `dailySpendAlarmTokens` in the World's existing `environment.director` JSON, beside `moveBudget`. No new column. It is written by the existing `PUT /api/worlds/:environmentId/director` route, which gains an optional `dailySpendAlarmTokens` field validated in `setDirector` (whole number from 1,000 to 1,000,000,000, or null to turn it off), only for a member who may edit setup (an administrator, as `canEdit` is today). The World settings form in `apps/mission-control/src/MakerPages.tsx` gains one field.
- **Table (new, migration B):** `app.spend_alarm (id, organization_id, environment_id, day date, limit_tokens bigint, used_tokens bigint, by_actor jsonb, raised_at timestamptz)`, with `UNIQUE (environment_id, day)` so a World has at most one alarm per local day, the composite foreign key to `app.environment`, row-level security enabled and forced, `GRANT SELECT` only to `dead_reckoning_runtime`, and one `FOR SELECT` policy: `app.principal_has_environment_scope(organization_id, environment_id) AND app.interactive_role_allows(organization_id, ARRAY['administrator'])`. There is no insert, update or delete policy and no such grant. `by_actor` is a list of `{ actorKind, mateId, name, tokens }`.
- **Function (new, migration B):** `app.raise_spend_alarms()`, `SECURITY DEFINER`, like `app.record_gateway_offline_events`. For each World whose `director->>'dailySpendAlarmTokens'` is a number it sums that World's `model_usage_record` tokens since the start of the World's local day (`environment.time_zone`, migration 9), and when the sum is over the limit and no row exists for that World and day, inserts one with the per-actor sums. It is run from the worker's existing `idleTask` in `apps/api/src/server.ts`, in the same `Promise.allSettled` list as the other upkeep, so a failure is logged and nothing else stops.
- **World page:** the world snapshot built in `apps/api/src/user-worlds.ts` gains `spendAlarm: { day, limitTokens, usedTokens, byActor } | null` for the current local day, read under the member's own row-level security, so non-administrators get nothing. `MakerPages.tsx` shows it as a warning above the Channel when present. No existing field of the snapshot changes.
- The alarm never reads or writes `pending_work`, never touches a handler, and does not change `RUNAWAY_FUSE`.

### Measurement

- **Scene (new):** `apps/api/scripts/scenes/disagreement.json`, in the Scene_Fixture format (`world`, `kind: "story"`, `bodies`, `steps`). One Mate's Body senses a reading; a second Mate challenges the reading; one of the Bodies (a camera or Look_Again from a Body that can gather it) has a later seeded Observation that is the Settling_Evidence. The runner's in-memory World gains the case methods of `InvestigationRepository`. The Code_Checks (new, in `apps/api/scripts/scene-test.ts`): **a case opens**; **the challenge is answered or stays open**, reported as which; **the case ends** with a Case_Outcome; **every Case_Decision cites only ids in that Mate's turn input**. A test in the style of `apps/api/src/scene-fixtures.test.ts` checks the fixture's shape. The owner's side (Claude) runs the scene with `npm run scene:eval`. The worker building this story does not, and runs nothing that calls Bedrock.
- **Live count (new):** `apps/api/scripts/channel-cases.ts`, in the style of `channel-freshness.ts`, using `connectAnimatesMcp` and `read_events_since`. Over a window (default 24 hours) it reports: cases opened, cases ended Concluded, Unresolved and Incomplete (from the Director's `ended` lines), the share of Mate-to-Mate replies inside a case that belong to a case that reached a `decision` line, and the repeated claims (lines with role `repeat`). `apps/api/scripts/animates-mcp.ts` gains `caseId` and `caseNote` on `WorldEvent`, and `apps/api/src/mcp/read-tools.ts` passes them through from the event detail. The result is recorded in the epic page beside the 16 November baseline, which today has no case at all.

## Data Models

New: `app.spend_alarm`, the `dailySpendAlarmTokens` key in `environment.director`, and new keys in `investigation.case_history` (`outcome`, `outcomeReason`, `positions`) and `investigation.payload` (`origin`, `reopens`). Changed: one column's nullability. Case entries, retry state and `request.case` are JSON in existing columns: `investigation.case_history`, `processing_checkpoint.retry_state` (`{ step, attempts, lastError, at }`), and `channel_message.request`.

## Correctness Properties

### Property 1: A case opening survives only with a question and Grounds the opener was given

For any model output and any set of given ids, a kept `case.open` has a non-empty question and at least one Grounds id from the given set, and all its Grounds ids are in that set.

**Validates: Requirements 1.2**

### Property 2: A closed question stays closed without new evidence

For any Closed_Case and any opening that matches it, the opening is kept exactly when one Grounds id is outside the Closed_Case's Case_Records, and a dropped one leaves the Closed_Case unchanged.

**Validates: Requirements 1.6, 1.7**

### Property 3: A challenge names another Mate's line, cites given Grounds, and says what would settle it

A kept `case.challenge` names a recent line from a Mate other than the challenger, every Grounds id is given, and `settledBy` is non-empty.

**Validates: Requirements 3.2**

### Property 4: A challenge ends only by settling evidence, withdrawal by its challenger, or the case ending

For any sequence of turns, a Challenge is open until a kept `settle` cites an Observation or a member's message posted after it (and records `evidenceKind` to match the ids it cites), a kept `withdraw` by its own challenger, or its case ends, and no other turn changes it. A `settle` that cites only an earlier id, only a Mate's own line, or nothing leaves it open.

**Validates: Requirements 3.4, 3.5, 3.6**

### Property 5: A physical proposal in a case with an open challenge always addresses one

For any case with a non-empty `openChallenges`, a kept proposal has `addresses` equal to one of them, and a dropped one leaves `say` as it was.

**Validates: Requirements 3.9, 3.10**

### Property 6: A message is linked to a case only for a case action, an answer, or a cited record

For any message and open case, `linksToCase` is true exactly when the message carries a case action, answers a linked message, or cites an Observation among the Case_Records.

**Validates: Requirements 1.9**

### Property 7: Image bytes reach only the capturer, then only what was shown

For any sequence of turns, a Mate other than the capturing Mate is given image bytes only for a picture whose capturing Mate showed it earlier in the Channel.

**Validates: Requirements 2.1, 2.2**

### Property 8: Each Case_Outcome ends in its status and stays distinct

For any ended Channel_Case, Concluded and Unresolved leave status `completed`, Incomplete leaves status `incomplete`, and `case_history.outcome` equals the outcome chosen, so the three can be told apart.

**Validates: Requirements 5.2, 5.3, 5.4, 5.5, 5.6**

### Property 9: A job that fails past the Retry_Bound ends the open case Incomplete, and no sooner

For any attempt count from 1 up, the case is Incomplete exactly when the job has failed for good, and its retry state holds the last attempt count and error.

**Validates: Requirements 7.1, 7.2, 7.6**

### Property 10: A World never has two open Channel_Cases

For any order of case openings in one World, at most one Channel_Case has no end time, and every opening after the first joins it.

**Validates: Requirements 1.3**

### Property 11: A spend alarm is raised at most once a day, only over the limit, and changes no work

For any series of model-use records over a local day and any limit, exactly one `spend_alarm` row exists for that World and day when the total passes the limit and none when it does not, and no `pending_work` row is changed by raising it.

**Validates: Requirements 8.2, 8.4, 8.5**

## Error Handling

| Situation | Result |
|---|---|
| Case opening without a question or given Grounds | Dropped, one Validator_Rescue. The Mate's words stay. |
| Case opening that matches a Closed_Case with no new Grounds | Dropped, one Validator_Rescue, and the opener is told that case's outcome and reason. |
| Challenge without Settling_Evidence, or against a line that is not another Mate's | Dropped, one Validator_Rescue. |
| Settle that cites no Observation and no member message posted after the Challenge | Dropped, one Validator_Rescue. The Challenge stays open. |
| Proposal that does not address an open Challenge | Dropped, one Validator_Rescue. The Mate's words stay. |
| Second Channel_Case in a World | The opening joins the open one. |
| `openFromChannel` or `appendCaseEntry` refused | Logged, and the Director says in the Channel why the case did not open or the entry was not kept. The Mate's message stays. |
| A model call fails | The job retries with backoff up to the Retry_Bound, and each failure is written to the case's retry state. |
| A model call fails for good | The case ends Incomplete with the failed step and error, with no Memory_Decisions. Messages, entries, and Action_Records are kept. |
| A participant's case-end reflection fails | Its Memory_Decision keeps nothing and says the reflection failed. The case still ends. |
| The retry hook itself fails | Logged. The worker goes on. |
| A shown picture's still cannot be read | The turn goes without an image and without a claim about what it showed. |
| The spend alarm function fails | Logged with the other upkeep. No work is affected. |
| A Daily_Spend_Limit outside 1,000 to 1,000,000,000 | Refused with a plain message. |

## Testing Strategy

### Property-based tests

One test per property 1 to 6 and 8 to 10, in the style of the existing validator tests (`packages/application/src/channel.test.ts`, `channel-movement.test.ts`), with fast-check as they use. Properties 7 and 9 to 11 run where they need the handlers or the database.

### Unit and example tests

- `validateMateTurn` and `validateDirectorChoice` with and without each new field, checking that turns without a case block compare equal to what they were.
- `channel-work.test.ts`: a case opened by a Mate, by the Director, a joined opening, a reopening attempt with and without new evidence, a challenge settled by a later Observation, by a later member message ("that was me"), and left open by a Mate's own later line, withdrawn by its challenger, a repeated claim noted on the next turn, a proposal that does and does not address a challenge, a shown picture reaching a second Mate and an unshown one not, a response entry, an unrelated message left out of the case, Concluded and Unresolved endings with one reflection per participant, a quiet case ended Unresolved by the Heartbeat, and a rejected action settling a waiting case.
- `worker.test.ts`: the hook is called after a failed attempt, once; a throwing hook does not stop the worker.
- `apps/api/src/user-worlds.test.ts`: the warning appears for an administrator and not for another member; the setting is refused out of range.

### Database integration tests

With `POSTGRES_TEST_DATABASE_URL` set, on a database recreated from scratch and on the existing test database:

- `openFromChannel` opens a case with no initiating Observation, and a second call returns `existing`.
- The case is absent from `listPendingForGateway`, and an Observation-started case still is present.
- `appendCaseEntry` adds an entry and moves the version and the pending step's expected version together; `setCaseOutcome` stores the outcome fields and does the same.
- Concluded and Unresolved leave `completed` and Incomplete leaves `incomplete`, with `case_history.outcome` kept.
- `recordRetry` changes only `retry_state`.
- A case from another World or Organization cannot be read or written, and `spend_alarm` rows of another Organization cannot be read (the existing tenant-isolation tests pass unchanged).
- `raise_spend_alarms()` raises one alarm for a World over its limit, none under it, and none a second time the same day.
- The MCP's events carry `caseId` and `caseNote`.
- Each migration's Down section restores what it changed (for migration A, `NOT NULL`).

### Scene evals

The new scene and its checks (Requirement 9) are written by the worker and run by the owner's side. The worker does not call Bedrock.

## Key Decisions

1. **The case sits at `deciding` with `make_decision` pending, for good.** The status machine already names that step, `append_case_history` already advances versions for an open case, and it keeps the gateway's `begin_interpretation` and `interpret_mate` steps out of the Channel. The owner decided this on 2026-11-17.
2. **Concluded and Unresolved both end `completed`.** The status values stay as they are (`completed` and `incomplete`), so the state machine, the gateway and Mates choose to move need no change. The outcome is its own Case_History field so the two are never confused. Incomplete keeps the frozen meaning: a step failed or approval blocked it.
3. **A case ends with Memory_Decisions, not later.** The owner decided on 2026-11-17 that this is not deferred. It reuses the reflection and merge Grounded memory built.
4. **One migration for cases, one for the alarm, one for the MCP's detail.** Each is additive and can be built and checked alone. Migration C redefines `app.agent_read_events` with the same signature, which is why its Down section restores migration 39's body.
5. **A reopened question is a new case.** A terminal Investigation cannot move again (`allowedNextStatuses`), so reopening opens a new Channel_Case that records which case it reopens.
6. **Closed questions are matched by id or by wording.** A Mate may name the case it reopens, and the same 80% word-overlap measure the Scene_Eval's Repeats check uses catches the rest. A model could miss a rewording; the cost is one more case, not a wrong fact.
7. **Messages are linked to a case by a narrow rule.** Linking every message in the World would make idle time, positions and the live count meaningless.
8. **The alarm counts tokens.** There is no cost data. Tokens by Mate and the Director are what `model_usage_record` and `read_spend` already hold.
9. **Case_Idle_Limit (24 hours), Closed_Window (7 days) and the 80% overlap are constants** beside `CONVERSATION_QUIET_MS`, not settings. Move them into the World's settings when an owner needs to tune them.
10. **The Retry_Bound is the one `pending_work` already has (3).** Backoff stays as it is (`30 s × attempt`).
11. **Gateway recovery is not changed.** `OutboundCheckpointDriver.resumePendingAfterRestart` still stops at the first investigation that throws. A Channel_Case cannot cause that, because the gateway never sees it.
12. **No Mission Control case page.** Showing cases and challenges belongs to Character continuity and case views. The Channel still shows the Director's open and ended lines.
