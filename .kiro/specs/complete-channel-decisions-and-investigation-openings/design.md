# Design Document: Complete Channel Decisions and Investigation Openings

## Overview

This story lets the Channel open, argue, decide, and end a case. It changes five places, each small:

1. **The Channel's types and validators** (`packages/application/src/channel.ts`). A Mate's turn and the Director's choice can carry a case block: open, challenge, decide, close. Validators keep each one only when it cites what its author was given.
2. **The Investigation tables** (one new migration, `packages/postgres/src/repositories.ts`). A case may have no initiating Observation, a World has at most one open Channel_Case, and the repository can open a case from the Channel, add entries, record retry state, and end it.
3. **Channel work** (`apps/api/src/channel-work.ts`). It loads the open case, gives it to each turn, applies the case block, links messages to the case, and gives later Mates the bytes of a shown picture.
4. **The worker** (`apps/api/src/worker.ts`). It reports each failed attempt, and a job that fails for good, to a hook that records retry state and ends the case Incomplete.
5. **The Heartbeat.** It ends a quiet case and settles a case whose action needed approval.

It adds no page, no new job kind, and no new model call. The gateway's Investigation driver is not touched. Mission Control's case views were not checked and are out of scope (they belong to Character continuity and case views).

```text
Mate turn / Director choice ──▶ validators (grounds, challenge, decide)
        │                                    │
        ▼                                    ▼
 Channel_Message (linked to case)     open / append / close the case
        │                                    │
        ▼                                    ▼
 later turns see: case question,      Case_History entries, retry state,
 open challenges, shown picture       Waiting_For_Approval, Completed / Incomplete
```

## Architecture

### The case, step by step

1. A Mate or the Director decides something needs looking into and says so in its case block, with a question and Grounds. The validator keeps it only with both (Requirement 1.2).
2. Channel work opens the case in its own transaction under the `investigation_advance` operation, after the speaker's message is saved, so a refused opening never costs a Mate its words. If a Channel_Case is already open, the opening joins it.
3. The case starts in status `deciding` with the pending step `make_decision`. It is not given `begin_interpretation` or `interpret_mate`, which are the gateway's steps. It is marked `payload.origin = 'channel'`, and the gateway's pending list leaves it out.
4. Each Channel_Message posted while the case is open is linked to it (`channel_message.investigation_id`).
5. A Mate that disagrees makes a Challenge naming another Mate's line. Channel work appends it to the Case_History. Later turns of every Mate are given the open Challenges.
6. While a Challenge is open, a physical proposal must name the Challenge it addresses. A decision to keep watching or that nothing changes does too, when it follows a Challenge.
7. A proposal that needs Human_Approval moves the case to `waiting_for_approval`. When the Action_Record is approved and has run, rejected, or expired, the Heartbeat settles the case (Requirement 6).
8. The Director or a Mate closes the case, or the Heartbeat ends it after the Case_Idle_Limit, or the worker ends it when a step fails for good.

### Where each rule lives

| Rule | Where |
|---|---|
| A case opening needs a question and given Grounds | `validateMateTurn`, `validateDirectorChoice` |
| A challenge names another Mate's line and cites given Grounds | `validateMateTurn` |
| A physical proposal addresses an open Challenge | `validateMateTurn` |
| At most one open Channel_Case per World | Partial unique index (migration), and `openFromChannel` joins instead of failing |
| A Channel_Case is not listed to a gateway | `listPendingForGateway` query |
| Image bytes only to the capturer, then only after it is shown | `mate_turn` handler (what it reads and passes) |
| Retry bound | `pending_work.max_attempts` (3), unchanged |
| Retry state and Incomplete on final failure | Worker hook, `InvestigationRepository.recordRetry` and `advance` |
| Valid status steps | `planInvestigationTransition`, unchanged |

## Components and Interfaces

### Channel types (`packages/application/src/channel.ts`)

`MateTurnInput` gains an optional `case` for the open Channel_Case, and `shown` for the newest Shown_Picture:

```ts
case?: Readonly<{
  id: string;
  question: string;
  /** Challenges no decision has addressed, each by the id of the challenged line. */
  openChallenges: readonly Readonly<{ messageId: string; by: string; against: string; grounds: readonly string[] }>[];
  /** What it has decided so far, in plain words, oldest first. */
  decisions: readonly string[];
}>;
shown?: Readonly<{ messageId: string; by: string; label: "interpretation" | "speculation"; note: string; image: Uint8Array }>;
```

`DirectorInput` gains the same `case` (without `shown`), and optional `shown` the same way.

`MateTurn` gains, only when used, so existing turns compare equal:

```ts
case?: Readonly<{
  open?: { question: string; grounds: readonly string[] };
  challenge?: { messageId: string; grounds: readonly string[] };
  decide?: { kind: "watch" | "no_change"; reason: string; addresses?: string };
  close?: { outcome: "concluded" | "unresolved"; reason: string };
}>;
// MateTurn.propose gains `addresses?: string` (an Open_Challenge's message id).
// MateTurn gains `pictureLabel?: "interpretation" | "speculation"` beside `picture`.
```

`DirectorChoice` gains `case?: { open?: { question; grounds }; close?: { outcome; reason } }`.

### Validators

- **Opening** (`validateMateTurn`, `validateDirectorChoice`): kept only with a trimmed question of at most 300 characters and at least one Grounds id in the set the author was given (the Mate's sensed Observation and the recent line ids, as `givenIds` does for movement; the Director's recent lines and readings, as `directorAsk` does). A drop is one Validator_Rescue. The same function is used for both.
- **Challenge**: `messageId` must be a recent line from another Mate, with at least one given Grounds id. A case must be open, or the same turn opens one.
- **Decide**: needs a reason. A `watch` or `no_change` with `addresses` keeps it only when it names an Open_Challenge.
- **Proposal and Open_Challenges**: when `input.case.openChallenges` is not empty, a proposal is kept only with `addresses` naming one of them. Otherwise the proposal is dropped, `say` stays, and one Validator_Rescue is counted. The movement proposal's own checks run first and are unchanged.
- **Picture label**: `pictureLabel` is `"speculation"` only when the Mate said so, and `"interpretation"` otherwise. It is kept only with `showImage`.
- **Close**: needs a reason, and an open case.

### Instructions and schemas

`MATE_SYSTEM` and the Director instructions gain a paragraph each, in the same plain style: open a case only for something that needs looking into or acting on, challenge by naming the line, address an open challenge before proposing, and call a description of a picture what it is. `MATE_TURN_SCHEMA` and `DIRECTOR_SCHEMA` gain the new optional fields with `additionalProperties: false`. The production Bedrock schema check belongs to Complete character voice validation, but this story's fields must stay inside the schema subset that check already uses, so they use only objects, strings, arrays of strings, and enums.

### Database (`packages/postgres`)

One new migration, the next free number at build time (the latest today is `1762100000043_agent_setup_tools.sql`). It is additive:

- `ALTER TABLE app.investigation ALTER COLUMN initiating_observation_id DROP NOT NULL`. The composite foreign key to `app.observation` does not apply to a NULL column, and `investigation_initiating_observation_unique` allows several NULLs, so Observation-started cases keep their one-per-Observation guarantee.
- `CREATE UNIQUE INDEX investigation_one_open_channel_case ON app.investigation (organization_id, environment_id) WHERE ended_at IS NULL AND payload->>'origin' = 'channel'`.
- No policy and no grant changes. The existing `investigation_insert`, `investigation_update`, `processing_checkpoint_insert` and `processing_checkpoint_update` policies already admit the World's background agent under `investigation_advance`. Row-level security is not weakened or replaced.
- A `-- Down Migration` section that deletes the NULL-observation cases and then restores the original constraint: it sets `action_record.investigation_id` and `channel_message.investigation_id` to NULL for them, deletes their `processing_checkpoint` rows and then the investigation rows, drops the new index, and runs `ALTER COLUMN initiating_observation_id SET NOT NULL`.
- `packages/postgres/MIGRATIONS.md` gets its entry in the same commit. Existing migrations are never edited, and the migration is applied only to the test database.

`CaseHistoryState.initiatingObservationId` and `InvestigationCheckpointRecord.initiatingObservationId` become `string | null`, and `mapCaseHistory` accepts `null` there and still rejects a missing or non-string value of any other kind.

`InvestigationRepository` gains four methods, each refusing any principal other than a background agent under the stated operation, as `startFromObservation` does:

```ts
openFromChannel(input: { investigationId; caseHistoryId; question; participantMateIds; initiatingObservationId: string | null; now }): Promise<{ disposition: "created" | "existing"; investigation }>;
appendCaseEntry(investigationId: string, entry: Record<string, unknown>, evidenceId: string | null): Promise<void>; // operation character_write; calls app.append_case_history
recordRetry(investigationId: string, retry: { step: string; attempts: number; lastError: string; at: string }): Promise<void>; // operation investigation_advance; writes processing_checkpoint.retry_state only
openChannelCase(environmentId: string): Promise<InvestigationCheckpointRecord | null>;
```

`openFromChannel` inserts the row at `deciding` with pending step `make_decision` and `payload.origin = 'channel'` (the pending step's effect id is `investigation:<id>:make_decision`), and when the unique index finds another open one, returns that one as `existing`. `recordRetry` does not change `version`, so a concurrent `advance` is not made to fail by a retry note. Ending a case uses the existing `advance`: `mark_incomplete` from any open status, and for a conclusion `continue` to `concluding`, then to `memory_decisions`, then `complete`, each with its own effect id, in one transaction.

`NewChannelMessage` gains optional `investigationId`, written to the existing `channel_message.investigation_id` column, and `ChannelMessageRecord` gains `investigationId`. `listPendingForGateway` adds `AND investigation.payload->>'origin' IS DISTINCT FROM 'channel'`. Neither `OutboundCheckpointDriver` nor its tests change.

`app.append_case_history` (migration 42, already granted to the runtime role) is reused as is. Its entries take this shape, with `kind` one of `evidence_shown`, `response`, `challenge`, `decision`:

```json
{ "kind": "challenge", "messageId": "…", "mateId": "…", "againstMessageId": "…", "againstMateId": "…", "grounds": ["…"], "at": "…" }
{ "kind": "decision", "decision": "act|watch|no_change", "messageId": "…", "mateId": "…", "reason": "…", "actionId": "…|null", "addresses": { "messageId": "…", "mateId": "…" } }
```

### Channel work (`apps/api/src/channel-work.ts`)

- `loadScene` also reads `investigations.openChannelCase`, the case's linked messages' entries, and the newest message with `mediaIds` in `recent`. It builds `case` and `shown` for the turn.
- `mate_turn`: the capturing Mate still gets `sensed.image`. For any Mate, `shown.image` is read with the existing `channel.stillKey` and `StillReader.read` for the newest Shown_Picture in `recent`. No path reads media that was not shown.
- After the Mate's message is saved (its own transaction): link it to the open case, then apply, each in its own transaction, the case block (open, challenge, decide, close), then `propose` as now. Each failure is logged like a refused proposal and says why in the Channel through the Director, as `refusedAction` does.
- A turn woken by another Mate's line records `request.answers = <the line id>` on its message, from the `afterMessageId` that `director_turn` already has and now passes in the `mate_turn` payload as `answers`. A case entry of kind `response` is appended.
- `director_turn` and `heartbeat` pass `case` to the Director and apply its `case` block through the same function a Mate's block uses.
- The Heartbeat also: ends a case with no linked message for the Case_Idle_Limit as Incomplete ("went quiet"), and settles a `waiting_for_approval` case from `deviceActions.latest`: `approvalStatus` `rejected` or `expired` ends it Completed without the action if a close with `concluded` was said, else Incomplete with the reason; an action with `outcome` set moves the case through `command_ready` and `observing` to `deciding` again, so the case stays open for the post-action look.

### Worker (`apps/api/src/worker.ts`)

`WorkerOptions` gains an optional `onFailure(job, as, message, outcome)`. After a failed attempt, `runOnce` calls it once, inside a try that logs and carries on if the hook itself throws, so a failing hook never stops the worker. `channelWorkHandlers` is given the hook through `server.ts` (`apps/api/src/server.ts`, where the worker is built).

The hook acts only for `mate_turn`, `director_turn`, `wrap_up`, and `heartbeat` jobs. If the World has an open Channel_Case, it calls `recordRetry` with the step, `job.attempts`, the error text cut to 500 characters, and the time. When `outcome` is `failed` (the Retry_Bound), it also calls `advance` with `mark_incomplete` and the reason `"<kind> failed after <n> attempts: <error>"`, which records the failed step in the case's `completion`.

## Data Models

No new table. The new migration changes one column and adds one index (see Database). Case entries and retry state are JSON in existing columns: `investigation.case_history` and `processing_checkpoint.retry_state` (an object: `{ step, attempts, lastError, at }`).

## Correctness Properties

### Property 1: A case opening survives only with a question and Grounds the opener was given

For any model output and any set of given ids, a kept `case.open` has a non-empty question and at least one Grounds id from the given set, and all its Grounds ids are in that set.

**Validates: Requirements 1.2, 5.1**

### Property 2: A challenge names another Mate's line and cites given Grounds

A kept `case.challenge` names a recent line from a Mate other than the challenger, and every Grounds id is given.

**Validates: Requirements 3.2**

### Property 3: A physical proposal in a case with an open challenge always addresses one

For any case with a non-empty `openChallenges`, a kept proposal has `addresses` equal to one of them, and a dropped one leaves `say` as it was.

**Validates: Requirements 3.5, 3.6**

### Property 4: Image bytes reach only the capturer, then only what was shown

For any sequence of turns, a Mate other than the capturing Mate is given image bytes only for a picture whose capturing Mate showed it earlier in the Channel.

**Validates: Requirements 2.1, 2.2**

### Property 5: A job that fails past the Retry_Bound ends the open case Incomplete, and no sooner

For any attempt count from 1 up, the case is Incomplete exactly when the job has failed for good, and its retry state holds the last attempt count and error.

**Validates: Requirements 7.1, 7.2, 7.6**

### Property 6: A World never has two open Channel_Cases

For any order of case openings in one World, at most one Channel_Case has no end time, and every opening after the first joins it.

**Validates: Requirements 1.3**

## Error Handling

| Situation | Result |
|---|---|
| Case opening without a question or given Grounds | Dropped, one Validator_Rescue. The Mate's words stay. |
| Challenge against a line that is not another Mate's | Dropped, one Validator_Rescue. |
| Proposal that does not address an open Challenge | Dropped, one Validator_Rescue. The Mate's words stay. |
| Second Channel_Case in a World | The opening joins the open one. |
| `openFromChannel` or `appendCaseEntry` refused | Logged, and the Director says in the Channel why the case did not open or the entry was not kept. The Mate's message stays. |
| A model call fails | The job retries with backoff up to the Retry_Bound, and each failure is written to the case's retry state. |
| A model call fails for good | The case ends Incomplete with the failed step and error. Messages, entries, and Action_Records are kept. |
| The retry hook itself fails | Logged. The worker goes on. |
| A shown picture's still cannot be read | The turn goes without an image and without a claim about what it showed. |

## Testing Strategy

### Property-based tests

One test per property, in the style of the existing validator tests (`packages/application/src/channel.test.ts`, `channel-movement.test.ts`), with fast-check as they use. Property 6 runs against the database tests below.

### Unit and example tests

- `validateMateTurn` and `validateDirectorChoice` with and without each new field, checking that turns without a case block compare equal to what they were.
- `channel-work.test.ts`: a case opened by a Mate, by the Director, a joined opening, a challenge followed by a proposal that does and does not address it, a shown picture reaching a second Mate and an unshown one not, a response entry, a quiet case ended by the Heartbeat, and a rejected action settling a waiting case.
- `worker.test.ts`: the hook is called after a failed attempt, once; a throwing hook does not stop the worker.

### Database integration tests

With `POSTGRES_TEST_DATABASE_URL` set, on a database recreated from scratch and on the existing test database:

- `openFromChannel` opens a case with no initiating Observation, and a second call returns `existing`.
- The case is absent from `listPendingForGateway`, and an Observation-started case still is present.
- `appendCaseEntry` adds an entry and moves the version and the pending step's expected version together.
- `recordRetry` changes only `retry_state`.
- A case from another World or Organization cannot be read or written (the existing tenant-isolation tests pass unchanged).
- The migration's Down section restores `NOT NULL`.

### Scene evals

Not changed. A fixture where a Mate challenges another and a case concludes is worth adding later with Grounded memory's measures; this story does not call Bedrock.

## Key Decisions

1. **The case sits at `deciding` with `make_decision` pending.** The status machine already names that step, `append_case_history` already advances versions for an open case, and it keeps the gateway's `begin_interpretation` and `interpret_mate` steps out of the Channel. (Open question for the owner: whether the other statuses, `interpreting` and `gathering`, should be skipped for ever, as here.)
2. **One migration, nullable column.** The smallest change that lets a case open with no Observation. The alternative, a placeholder Observation per case, would put an invented record in the evidence table, and is rejected.
3. **The gateway does not drive Channel_Cases.** The gateway's list leaves them out. The alternative, teaching the gateway's driver about them, would change its tests and its restart behaviour.
4. **`memory_decisions` is passed through when a case concludes.** Each exchange's wrap-up already persists Memory_Decisions (frozen 4.15). Finalizing them per case belongs to Grounded memory and continuity. (Open question for the owner: whether this story should wait for that story before completing cases.)
5. **Case_Idle_Limit is 24 hours**, a constant beside `CONVERSATION_QUIET_MS`, not a setting. Move it into the World's settings when an owner needs to tune it.
6. **The Retry_Bound is the one `pending_work` already has (3).** Nothing new to tune. Backoff stays as it is (`30 s × attempt`).
7. **Gateway recovery is not changed.** `OutboundCheckpointDriver.resumePendingAfterRestart` still stops at the first investigation that throws. A Channel_Case cannot cause that, because the gateway never sees it. Changing the driver for the gateway's own cases is outside this story.
8. **No Mission Control change.** Showing cases and challenges belongs to Character continuity and case views.
