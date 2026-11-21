# Design Document: Merge the World's Facts

## Overview

World facts already exist, are shared by every Mate, and are kept by the wrap-up that follows each Exchange. What they lack is any way to say "this again". Each trigger that settles the same routine adds another row, the only trim is a cap of 40 that retires the oldest, and every turn is given all of them. This story adds three things:

1. **A count.** Each fact gets `seen_count` and `last_seen_at`. The wrap-up's model can name a held fact as borne out, and the code counts it instead of adding a copy.
2. **A Merge_Job.** A new work kind, `merge_facts`, retires Stale_Facts by rule and asks the model which facts say the same thing, then merges each group in one transaction.
3. **A short list for each turn.** The turn is given the best 12 facts, each with its count, instead of all of them.

```text
 wrap-up ── establish(model) ── add ─────────────▶ addWorldFact ──▶ (≥10 active?) ──▶ enqueue merge_facts
                          ├──── retire (contradicted) ─▶ retireWorldFact
                          └──── seenAgain (new) ──▶ checkFactSources ──▶ bumpWorldFacts (+1, last_seen_at)

 heartbeat ── a Stale_Fact? ──▶ enqueue merge_facts
 merge_facts job ── retireStaleWorldFacts (30 days, no model)
                 └─ ≥10 left? ─▶ model.mergeFacts ─▶ validateFactMerge ─▶ mergeWorldFacts (one transaction per group)

 loadScene ── worldFacts ──▶ factsGiven (rank, top 12, "(seen N times, last at …)") ──▶ turn + turn input record
```

## What already exists

| Piece | Where | What this story does with it |
|---|---|---|
| `app.world_fact` | `packages/postgres/migrations/1762100000040_world_fact.sql` | Gains two columns. Its RLS policies, grants and the world isolation entry are not touched. |
| `app.world_fact_retire_only()` and its trigger | the same migration | Replaced by a trigger function that also allows the new columns to move one way and Sources to grow. |
| `WorldFact`, `WORLD_FACTS_MAX` (40), `worldFacts`, `addWorldFact`, `retireWorldFact` | `packages/postgres/src/channel-repository.ts` | `WorldFact` gains `seenCount` and `lastSeenAt`. `addWorldFact` and `retireWorldFact` stay as they are. Two methods are added. |
| `ChannelModel.establish`, `EstablishInput`, `Established`, `validateEstablished`, `ESTABLISH_SCHEMA`, `ESTABLISH_SYSTEM`, `FACTS_ADDED_MAX` | `packages/application/src/channel.ts` | `Established` gains `seenAgain`. The schema, validator and instructions gain it. |
| `checkFactSources`, `ExchangeRecords` | `packages/application/src/memory.ts` | Reused unchanged to check a Borne_Out claim's Sources. |
| `shortEstablish` (short ids for the model) | `packages/application/src/short-ids.ts` | Reads `seenAgain` ids and Sources back to real ids, as it does for `retire`. |
| The wrap-up's facts step | `apps/api/src/channel-work.ts` (the `try` around `model.establish`) | Counts Borne_Out claims, and enqueues the Merge_Job after an add. |
| The `consolidate` work kind, its `enqueue` with a dedupe key, `consolidateMate` | `channel-work.ts`, `1762100000041_consolidate_work.sql`, `packages/postgres/src/pending-work.ts` | The pattern the Merge_Job copies: a kind of its own, one waiting job per key. |
| `heartbeat` handler | `channel-work.ts` | Gains one check for a Stale_Fact. |
| `loadScene`, `turnInputsJson` (`facts: facts.map(f => f.statement)`; each is listed as `{ kind: "fact", text }`) | `channel-work.ts` | `loadScene` passes the ranked, shortened list. `turnInputsJson` is unchanged. |
| `MateTurnInput.facts: readonly string[]` | `packages/application/src/channel.ts` | Unchanged. The count is written into the string. |
| The freshness measure and the scene runner | `npm run channel:freshness` (`apps/api/scripts/channel-freshness.ts`), `apps/api/scripts/scene-test.ts`, `packages/application` `freshness` | Used as they are for the checks. |
| Tests | `packages/postgres/src/world-fact.integration.test.ts`, `apps/api/src/channel-work.test.ts`, `packages/postgres/src/world-isolation-manifest.ts` | Keep passing unchanged. New tests sit beside them. |

## What is new

### The database (one migration, the next free number)

At the time of writing the next free number is `1762100000068`: `...067` is held by Device cards at a glance, which is specced and not yet built. Confirm it at build time on `origin/main` and every open story branch.

In order, because the old trigger refuses an update to a retired row:

1. Replace `app.world_fact_retire_only()` (same name, so the trigger stays). The new body refuses, with `integrity_constraint_violation`, any update unless all of these hold:
   - the old row was not retired (a retired row never changes);
   - `id`, `organization_id`, `environment_id`, `statement` and `established_at` are unchanged;
   - `NEW.sources @> OLD.sources` (Sources only grow), and `jsonb_array_length(NEW.sources) <= 20`;
   - `NEW.seen_count >= OLD.seen_count` and `NEW.last_seen_at >= OLD.last_seen_at`.
   Retiring (`retired_at` and `retired_reason` set) stays allowed as before.
2. `ALTER TABLE app.world_fact ADD COLUMN seen_count integer NOT NULL DEFAULT 1 CHECK (seen_count >= 1)` and `ADD COLUMN last_seen_at timestamptz` (nullable at first).
3. Backfill: `UPDATE app.world_fact SET last_seen_at = established_at`. Then `SET DEFAULT clock_timestamp()` and `SET NOT NULL` on `last_seen_at`. The backfill passes the new trigger because `last_seen_at` moves from null to a value. The trigger must treat an old null as allowed.
4. `consolidate`-style work kind: drop and re-add `pending_work_kind_check` with `merge_facts` added to the list as it stands on `origin/main` at build time (read the latest form, as `...053` and `...041` did).
5. Replace the table comment to mention the count.

No grant, no policy and no RLS setting changes. The existing `INSERT` and `UPDATE` policies for `background_agent` in `character_write` cover every write here, and the select policy covers every read. Down: delete `merge_facts` work, restore the check without it, restore the old trigger function exactly, drop both columns. `packages/postgres/MIGRATIONS.md` gets one entry in the same commit.

A Source in `sources` that a merge adds is copied from another fact of the same World in the same transaction, so it already passed `checkFactSources`. The trigger cannot check that, so the repository does, and a test proves it (Requirement 4.3).

### The repository

`packages/postgres/src/channel-repository.ts`:

- `WorldFact` gains `seenCount: number` and `lastSeenAt: string`. `worldFacts` selects them. Order stays `established_at, id`; ranking is done in the application (below).
- `bumpWorldFacts(environmentId, ids, at)`: one `UPDATE … SET seen_count = seen_count + 1, last_seen_at = GREATEST(last_seen_at, $at) WHERE id = ANY($ids) AND retired_at IS NULL`, scoped by organization and World. Returns the number changed. Ids are de-duplicated by the caller (Requirement 1.3).
- `retireStaleWorldFacts(environmentId, before, reason)`: retires every active fact with `last_seen_at < before`. Returns the ids.
- `mergeWorldFacts(environmentId, keepId, retireIds, reason)`: in the caller's transaction, takes the same advisory lock as `addWorldFact`, reads the kept fact and the others (all must be active and in this World, else it changes nothing and returns false), then updates the kept fact (`seen_count` = sum, `sources` = kept first then the others', de-duplicated, newest first, at most 20, `last_seen_at` = the greatest) and retires the others.

The `ChannelRepository` interface and its in-memory stand-in in `channel-work.test.ts` get the three methods.

### The model

`packages/application/src/channel.ts`:

- `Established` gains `seenAgain: readonly { id: string; sources: readonly SourceClaim[] }[]`. `validateEstablished` keeps an entry only when its id is held, and drops the rest with a rescue note, as it does for `retire`. `ESTABLISH_SCHEMA` gains the array, and `ESTABLISH_SYSTEM` gains two sentences: when an exchange settles again what a held fact says, name that fact in `seenAgain` with the reading or line it rests on and do not add a second; and add only what no held fact already says. `shortEstablish` maps the ids and Sources back, as for `retire`. Nothing in `ESTABLISH_SYSTEM` that forbids guesses or invented events changes.
- A new call `ChannelModel.mergeFacts(input): Promise<FactMerge>` where `FactMergeInput = { world, facts: { id, statement, seenCount, lastSeen }[] }` and `FactMerge = { groups: { ids: string[] }[] }`. It runs on the Director's model, as `establish` does. It has a schema, `FACT_MERGE_SYSTEM` instructions (a difference in place, device, time of day or value makes facts different; when unsure leave them apart; never reword, never invent), `shortFactMerge` for short ids, and `validateFactMerge`, which keeps at most 10 groups of 2 to 12 held ids, with no id in two groups. The rescue-note call name gains `"merge_facts"`.
- `factsGiven(facts, now, clock)` (pure, new, in `packages/application/src/memory.ts`): sorts by Fact_Rank, takes `FACTS_GIVEN_MAX = 12`, and writes each as `statement` or `statement (seen N times, last at <clock time>)`. Ties break by id so the result is stable (Requirement 6.4). `loadScene` uses it in place of `facts.map(f => f.statement)`.

The wording of the count uses the World's own clock, as `reading.at` already does.

### The worker

`apps/api/src/channel-work.ts`:

- In the wrap-up's facts step: after `checkFactSources`, `seenAgain` claims with at least one Source are de-duplicated by id and passed to `bumpWorldFacts` in the same transaction as the add and retire. After the transaction, if at least one fact was added, the count of active facts is read and, at or above `FACTS_MERGE_AT = 10`, a `merge_facts` job is enqueued with dedupe key `merge_facts:<environmentId>`. The step keeps its `try` and its log line, so a failure never costs the Mates their reflections (Requirement 1.6).
- A `merge_facts` handler beside `consolidate`: read the facts; `retireStaleWorldFacts` with `FACT_STALE_MS = 30 days` and the reason in Requirement 3.1; if at least `FACTS_MERGE_AT` remain, ask `model.mergeFacts` through `metered` (so its tokens count against the World's spend like every other call), validate, and for each group choose the keeper (latest `lastSeenAt`, then latest `establishedAt`) and call `mergeWorldFacts`. Each group is its own transaction. A thrown model error is logged and ends the job without retrying forever.
- In `heartbeat`: if any active fact is stale, enqueue `merge_facts` with the same dedupe key. This is one extra read of facts the heartbeat already loads through `loadScene`.

`PendingWorkKind` in `packages/postgres/src/pending-work.ts` gains `"merge_facts"`.

### Constants

| Name | Value | Where |
|---|---|---|
| `FACTS_GIVEN_MAX` | 12 | `memory.ts` |
| `FACTS_MERGE_AT` | 10 | `memory.ts` |
| `FACT_STALE_MS` | 30 days | `memory.ts` |
| `FACT_SOURCES_MAX` | 20 | `memory.ts` and the trigger |
| `WORLD_FACTS_MAX` | 40, unchanged | `channel-repository.ts` |

## Data flow for one repeated trigger

The hallway sensor fires. A wrap-up's `establish` sees held fact "f3: Someone passes the hallway sensor around 7:40." and returns `seenAgain: [{ id: f3, sources: [sensed r2] }]` and no `add`. The code checks the Source against the Exchange, then `f3` goes from seen 4 to 5 and its last seen moves to now. The World still holds one fact for it.

## Error handling

- A `seenAgain` id the World does not hold, or with no Source that passes, is dropped and noted. The wrap-up goes on.
- A model that returns a group with an id it does not hold, or an id in two groups, loses only that group.
- A merge whose facts changed since they were read (another job retired one) changes nothing for that group, because `mergeWorldFacts` checks they are all still active.
- The Merge_Job is one waiting job per World by dedupe key. A crash leaves it in the queue, as for Consolidation.

## Testing

Existing tests change in no place. `world-fact.integration.test.ts`, `channel-work.test.ts` and the tenant isolation manifest pass unchanged. Their in-memory repository stand-ins gain the new methods (listed in the pull request).

Property tests (`packages/application`):

- **Rank and cut.** `factsGiven` never returns more than 12, returns all when there are 12 or fewer, is ordered by Fact_Rank, is the same for the same input in any input order, and writes no count for a fact seen once.
- **Merge validation.** `validateFactMerge` never returns an id twice, an id not held, or a group under two ids.
- **Keeper.** For any group, the kept fact has the greatest `lastSeenAt`, and the merged count is the sum.

Unit tests (`apps/api/src/channel-work.test.ts`, new file `channel-work.facts.test.ts` if the first grows too big):

- A `seenAgain` claim with a good Source bumps one fact and adds none; with a bad Source or an unheld id it changes nothing; two claims for one id bump once (1.1 to 1.3).
- A wrap-up that adds a fact to a World holding 10 enqueues one `merge_facts`; one that adds nothing does not; a second does not enqueue while one waits (2.1).
- The heartbeat enqueues one only when a fact is stale (2.2).
- The handler retires stale facts without calling the model, calls it only at 10 or more left, merges an accepted group, and drops a bad group (2.3 to 2.5, 3.1).
- A failed model call leaves every fact unchanged and logs (2.8).
- A seeded run of the same trigger 30 times ends with one fact whose count is above one (7.1), and no turn input lists more than 12 facts (7.2). This runs on the code's own stand-in model, with no cost.

Database integration tests with `POSTGRES_TEST_DATABASE_URL` set, in `packages/postgres/src/world-fact-merge.integration.test.ts`:

- The migration backfills `seen_count` 1 and `last_seen_at = established_at` on facts that existed (5.1).
- The trigger refuses a change to words, id, World, `established_at`; a lower count; an earlier last seen; Sources that shrink or pass 20; any change to a retired fact; a second retire (4.1, 4.2). It allows a bump, a growth of Sources and a retire.
- `bumpWorldFacts`, `retireStaleWorldFacts` and `mergeWorldFacts` change only the caller's World and organization, and a merge naming a fact of another World, or a retired fact, changes nothing (4.3, 4.5).
- A merge is all or nothing: a failure part-way leaves the kept fact and the others as they were (2.7).
- The Down migration removes both columns and `merge_facts`, and the original trigger refuses a changed statement again (5.3).
- `migrations.test.ts` is changed only where it lists columns or kinds this migration changes, and each change is listed in the pull request.

Checks that need the owner are in the last group: the live freshness measure and the facts per turn before and after, and the scene evals.

## Decisions the epic did not settle

These are the choices the spec makes. The owner may change any of them at review.

1. **How "the same thing" is decided.** By the model, shown every active fact, asked for groups. A rule on words would miss "walks past the shelf" and "passes the shelf" and would merge "the deck light is on" with "the deck light is off". The model is told to leave facts apart when unsure, and a wrong merge costs one sentence, not a belief.
2. **Merging keeps the newest fact's words and does not reword.** Facts never change their words (Grounded memory's rule, kept). A reworded summary would need a new check against Sources. shortcut: a merged fact keeps the wording of its newest member, upgrade if the owner wants a model-written summary.
3. **Borne out is the model's claim, checked in code.** The same Source check as a new fact applies, so a count cannot rise on a reading no one cited.
4. **Stale means 30 days, by rule.** "A long time" is 30 days since last seen. It is a constant, not a setting. shortcut: no owner setting, add one if Worlds with slow routines need it.
5. **A Merge_Job starts only when it can help.** After a wrap-up that added a fact to a World holding 10 or more, and when the heartbeat finds a stale fact. It never starts on a timer alone, so a World of 10 unrelated facts is not asked every heartbeat.
6. **The Mate sees 12.** The number is a guess and is recorded by the freshness and facts-per-turn measures. shortcut: 12 is a constant, tune it from the after measure.
7. **The count is written into the fact's sentence.** `MateTurnInput.facts` stays a list of strings, so no prompt, test or turn input record shape changes.
8. **No web app view.** Owners do not see counts. Character continuity views may later.
9. **Migration number.** `1762100000068`, after Device cards at a glance's `...067`. Confirm before building.
