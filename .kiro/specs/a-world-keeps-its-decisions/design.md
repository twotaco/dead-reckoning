# Design Document: A World keeps its decisions

## Overview

World decisions are a new shared record for agreements and open questions, built on the same pattern as World facts. Facts keep physical states; decisions keep what the cast agreed. Both are immutable once written, sources-checked against the Exchange, chained via a supersedes/replaces link, capped per turn, and given to every Mate as fields.

```text
 wrap-up ── establish(model, facts) ────────────────────────── (unchanged)
          └─ decide(model, decisions)
               ├─ add standing (new agreement) ──────────────▶ addWorldDecision
               ├─ add open (new question) ──────────────────▶ addWorldDecision
               ├─ add with supersedes: d3 ─────────────────▶ supersedWorldDecision (retire d3 + add, one change)
               └─ withdraw d5 (contradicted, nothing new) ──▶ retireWorldDecision

 loadScene ── worldDecisions (active, each with its chain) ──▶ givenDecisions (8 by importance, at most 3 open; fields, World clock)
                                                                └─▶ Thought input and turn input
```

## What already exists

| Piece | Where | What this story does with it |
|---|---|---|
| `app.world_fact` | `packages/postgres/migrations/1762100000040_world_fact.sql` and `1762100000069_world_fact_history.sql` | The model for `app.world_decision`. Its grants, RLS policies and trigger pattern are copied. |
| `WorldFact`, `worldFacts`, `addWorldFact`, `replaceWorldFact`, `retireWorldFact` | `packages/postgres/src/channel-repository.ts` | Parallel types and functions for decisions are added. |
| `EstablishInput`, `Established`, `ESTABLISH_SYSTEM`, `establishSchema`, `shortEstablish` | `packages/application/src/channel.ts` | Parallel types and functions for the decide step are added. |
| `checkFactSources`, `givenFacts`, `FACTS_GIVEN_MAX`, `StoredFact`, `GivenFact` | `packages/application/src/memory.ts` | Parallel names for decisions are added. `checkDecisionSources` also allows `told_by_mate`. |
| `model.establish` and its wrap-up step | `apps/api/src/channel-work.ts` | `model.decide` is added after it. |
| `loadScene` (passes `givenFacts` to inputs) | `channel-work.ts` | `givenDecisions` is added in the same call. |
| `world_fact` in the isolation manifest | `packages/postgres/src/world-isolation-manifest.ts` | A `world_decision` entry is added. |
| The scene runner's in-memory stand-ins | `apps/api/scripts/scene-test.ts` | Decision stand-ins are added. |

## What is new

### The database (one migration, number 1762100000087)

Confirm the number is free on `origin/main` and in every open story branch before writing the migration.

In order:

1. `CREATE TABLE app.world_decision` with:
   - `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`
   - `organization_id uuid NOT NULL REFERENCES app.organization (id)`
   - `environment_id uuid NOT NULL`
   - `FOREIGN KEY (organization_id, environment_id) REFERENCES app.environment (organization_id, id)`
   - `statement text NOT NULL`
   - `status text NOT NULL CHECK (status IN ('open', 'standing'))`
   - `agreed_by text[] NOT NULL DEFAULT '{}'`
   - `sources jsonb NOT NULL DEFAULT '[]'`
   - `importance smallint NOT NULL DEFAULT 3 CHECK (importance BETWEEN 1 AND 5)`
   - `established_at timestamptz NOT NULL DEFAULT clock_timestamp()`
   - `supersedes uuid`
   - `changes integer NOT NULL DEFAULT 0 CHECK (changes >= 0)`
   - `first_at timestamptz NOT NULL DEFAULT clock_timestamp()`
   - `retired_at timestamptz`
   - `retired_reason text`
   - `CONSTRAINT world_decision_retired_consistent CHECK ((retired_at IS NULL) = (retired_reason IS NULL))`

2. `ALTER TABLE app.world_decision ADD CONSTRAINT world_decision_world_id_key UNIQUE (organization_id, environment_id, id)`.

3. `ADD CONSTRAINT world_decision_supersedes_same_world_fkey FOREIGN KEY (organization_id, environment_id, supersedes) REFERENCES app.world_decision (organization_id, environment_id, id)`. A null `supersedes` skips the check.

4. `CREATE UNIQUE INDEX world_decision_superseded_once ON app.world_decision (supersedes) WHERE supersedes IS NOT NULL`, so a decision is superseded at most once (Requirement 2.3).

5. `CREATE FUNCTION app.world_decision_retire_only()` and its trigger `BEFORE UPDATE ON app.world_decision FOR EACH ROW EXECUTE FUNCTION app.world_decision_retire_only()`: same logic as `world_fact_retire_only()`, refusing any change to `statement`, `status`, `agreed_by`, `sources`, `importance`, `supersedes`, `changes` and `first_at` after insert, and refusing a second retirement.

6. Apply the same grants and row-level security as `app.world_fact`: `SELECT` for `animates_app`, `INSERT` for `background_agent` in `character_write`, and `UPDATE` for `background_agent` in `character_write` (retirement). RLS policies: SELECT policy scoped to `app.context_uuid('app.organization_id')` and `app.context_has_environment(environment_id)`; INSERT policy for `character_write`; UPDATE policy for `character_write` (only retirement columns).

7. Add a table comment: decisions are agreements and open questions; `supersedes` links a decision to the one it changed.

Down, in order: drop the trigger; drop the function; drop the table (which removes the index, the keys and the constraint); re-add grants and policies are unnecessary since the table is gone.

`packages/postgres/MIGRATIONS.md` gets one entry in the same commit.

### The repository

`packages/postgres/src/channel-repository.ts`:

- `WorldDecision = Readonly<{ id: string; statement: string; status: "open" | "standing"; agreedBy: readonly string[]; sources: unknown; establishedAt: string; importance: number; changes: number; firstAt: string; history: readonly WorldDecisionBefore[] }>`, where `WorldDecisionBefore = Readonly<{ statement: string; status: "open" | "standing"; establishedAt: string; retiredAt: string | null }>`.
- `worldDecisions(environmentId): Promise<readonly WorldDecision[]>`: reads all active decisions with their chains, mirroring `worldFacts`. `history` follows `supersedes` at most `DECISION_HISTORY_GIVEN_D` steps, one recursive query scoped by Organization and World.
- `addWorldDecision(environmentId, decision: NewWorldDecision): Promise<readonly string[]>`: mirrors `addWorldFact`. `NewWorldDecision = Readonly<{ statement: string; status: "open" | "standing"; agreedBy: readonly string[]; sources: readonly unknown[]; importance?: number; supersedes?: string; changes?: number; firstAt?: string }>`. Applies the advisory lock keyed `world_decision:` + environmentId. When the active count is at WORLD_DECISIONS_MAX, retires the active decision with the lowest `importance`, oldest by `established_at` first, with reason "Made room for a newer decision.", then inserts the new one.
- `supersedWorldDecision(environmentId, supersededId: string, decision: NewWorldDecision): Promise<boolean>`: mirrors `replaceWorldFact`. Retires the superseded decision ("Superseded by a newer decision.") and adds the new one with `supersedes = supersededId`, `changes` one more than the superseded decision's and `first_at` the superseded decision's, as one transaction. Returns false if the superseded decision is not active.
- `retireWorldDecision(environmentId, decisionId: string, reason: string): Promise<boolean>`: mirrors `retireWorldFact`.

The `ChannelRepository` interface and its in-memory stand-ins gain all three functions.

### The model

`packages/application/src/channel.ts`:

- `DecideInput = Readonly<{ worldDescription: string; worldScenario: string; lines: readonly ChannelLine[]; exchange: ExchangeRecords & Readonly<{ readings: readonly Readonly<{ id: string; at: string; summary: string }>[] }>; decisions: readonly Readonly<{ id: string; statement: string; status: "open" | "standing"; agreedBy: readonly string[] }>[] }>`. It carries the Exchange's lines (each with its words, speaker, kind and time), the readings its lines cited (each with its time and summary), and the held decisions (id, statement, status, agreed_by), the same shape as `EstablishInput` with facts. `shortDecide` shortens the line, reading and decision ids.
- `DecisionAdd = Readonly<{ statement: string; status: "open" | "standing"; agreedBy: readonly string[]; supersedes: string; importance: number; sources: readonly SourceClaim[] }>`. `supersedes` is the empty string when the decision supersedes none.
- `Decided = Readonly<{ add: readonly DecisionAdd[]; withdraw: readonly Readonly<{ id: string; reason: string }>[] }>`.
- `decideSchema(input: Pick<DecideInput, "decisions">): object`: builds the schema for one decide request, as `establishSchema` does: `add[].supersedes` is an enum of `""` and the held decision ids, `add[].status` is an enum of `"open"` and `"standing"`, `add[].importance` is an integer enum `[1,2,3,4,5]`, and `withdraw[].id` is an enum of held ids, with `maxItems: 0` when none is held.
- `validateDecided(raw, input, rescued)`: drops a `supersedes` or `withdraw` id not held, with a rescue (mirrors `validateEstablished`).
- `shortDecide(input: DecideInput)`: maps short ids back to real ones for `supersedes` and `withdraw[].id`, as `shortEstablish` does for `retire` and `replaces`.
- `DECIDE_SYSTEM` becomes this text, word for word:

```text
You keep a World's shared record of decisions: agreements the cast and its people have reached, and questions they have raised but not yet settled. Every character in the World is given these decisions.
You are given an exchange from the channel (lines, each with its id, who spoke, and their kind, and readings, each with its id, time and summary), and the decisions already held (decisions, each with its id and status).
A decision is an agreement the whole cast or its people reached together — a conclusion they voiced, a plan they made, or a question they raised but have not settled. A single character stating an opinion is not a decision; a decision needs clear agreement from more than one participant (Mates and/or members), or a question directly raised. Never put a time or a date in a decision's words; its sources carry when it was settled.
Add a decision only when the exchange shows clear agreement or a clear open question. A standing decision is settled: it has a status of standing, and you give who agreed as agreed_by (names of Mates and/or members), and cite the lines or readings that show the agreement, by id. An open decision is a question raised but not yet answered: it has a status of open, agreed_by is empty, and you cite the lines where it was raised.
When the exchange settles or changes a held decision, add the new decision and give the held decision's id as supersedes; otherwise supersedes is empty. Withdraw a held decision only when the exchange shows it was wrong or no longer relevant and nothing takes its place: name it by id and say what shows it.
Give importance from 1 to 5 for this World: how much the decision matters to the home and the people it knows, on what the World is for, and how likely the cast is to need it later. A decision records what was agreed in the exchange, not that it is true; the World's facts and each Mate's own senses and Body reports take precedence. An open question is something the cast may return to when new evidence arrives, not something to keep raising. Most exchanges add and withdraw nothing; then return empty lists. Never invent agreements, visitors, or events.
```

- `GivenDecision = Readonly<{ text: string; status: "open" | "standing"; agreed_by: readonly string[]; importance: number; since: string; changes: number; first: string; before: readonly Readonly<{ text: string; status: "open" | "standing"; from: string; until: string }>[] }>`. `ThoughtInput.decisions` and `MateTurnInput.decisions` are added as `readonly GivenDecision[]`.
- In `HONESTY`, after the `facts` clause, add, word for word:

```text
decisions (what the cast has agreed and what questions they have left open — decisions record agreement, not truth; World facts and your own senses take precedence: each has text; status, open or standing; agreed_by, who said so; importance; since; changes; first; and before, the latest earlier decisions, newest first, each with text, status, from and until. Standing ones are what the cast agreed; new evidence may change them. Open ones are questions to revisit when evidence arrives, not to keep raising)
```

  `.kiro/specs/mates-choose-when-to-speak/prompts.md` changes in the same commit, so the two stay word for word.

### The worker

`apps/api/src/channel-work.ts`:

- `givenDecisions(decisions, clock)` (pure, new, in `packages/application/src/memory.ts`): mirrors `givenFacts`. Sorts by `importance` highest first, then `establishedAt` newest first, then id; walks the sorted list and selects up to `DECISIONS_GIVEN_MAX = 8`, skipping any `open` decision once `OPEN_DECISIONS_GIVEN = 3` open decisions have been selected. Writes each selected decision as a `GivenDecision` with every time through `clock`.
- `loadScene` passes `givenDecisions(decisions, clock)` alongside `givenFacts`.
- `turnInputsJson` lists each given decision as `{ kind: "decision", status, text }`.
- In the wrap-up, after the facts step: a `decide` step calls `model.decide`, checks sources with `checkDecisionSources`, and saves the result:
  - an `add` with a non-empty `supersedes` goes to `supersedWorldDecision`; others go to `addWorldDecision`;
  - `withdraw` goes to `retireWorldDecision`.
  - If `supersedWorldDecision` returns false, the step logs it and counts one rescue.
  - agreed_by keeps only names that spoke in the Exchange's lines, with one rescue for each name dropped. A `standing` decision needs at least two distinct participants: its remaining agreed_by names together with the speakers of its line sources, members and Mates counted alike. With fewer it is saved as `open`, with its words and sources and an empty agreed_by, and one rescue is counted (Requirement 1.11). It is then given under Open_Decisions_Given like any open decision.
  - The step has its own `try` and log, so a failure here does not affect the facts step or the rest of the wrap-up.

### Constants

| Name | Value | Where |
|---|---|---|
| `DECISIONS_GIVEN_MAX` | 8 | `memory.ts` |
| `OPEN_DECISIONS_GIVEN` | 3 | `memory.ts` |
| `DECISION_HISTORY_GIVEN_D` | 3 | `memory.ts`, read by the repository |
| `WORLD_DECISIONS_MAX` | 20 | `channel-repository.ts` |

## Data flow for a question raised and then settled

Turn 1: Two indoor Mates discuss a strange sound outside. The wrap-up returns `add: [{ statement: "What is making the sound outside?", status: "open", agreed_by: [], supersedes: "", importance: 3, sources: [told_by_mate m12, told_by_mate m13] }]`. After `checkDecisionSources`, both are valid. `addWorldDecision` stores d1 (open, importance 3).

Turn 2: An outdoor camera Mate spots the source; two Mates confirm in the Exchange. The wrap-up returns `add: [{ statement: "The sound outside is an animal crossing the deck.", status: "standing", agreed_by: ["outdoor camera Mate", "first indoor Mate", "second indoor Mate"], supersedes: "d1", importance: 3, sources: [sensed r18, told_by_mate m20] }]`. `supersedWorldDecision` retires d1 ("Superseded by a newer decision.") and adds d2 with `supersedes = d1`, `changes = 1`, `first_at = d1.established_at`. Every Mate is given `{ text: "The sound outside is an animal crossing the deck.", status: "standing", agreed_by: ["outdoor camera Mate", "first indoor Mate", "second indoor Mate"], importance: 3, since: "Wed 26 Nov 02:14", changes: 1, first: "Tue 25 Nov 23:04", before: [{ text: "What is making the sound outside?", status: "open", from: "Tue 25 Nov 23:04", until: "Wed 26 Nov 02:14" }] }`.

## Error handling

- A `supersedes` or `withdraw` id not held is dropped with a rescue.
- A `supersedes` decision retired by another wrap-up since it was read: `supersedWorldDecision` changes nothing and returns false. The step logs it.
- A failure in the decide step is logged and costs the Mates nothing. The facts step and the rest of the wrap-up are unaffected.

## Correctness properties

Each is a fast-check property in `packages/application/src/world-decisions.property.test.ts`.

### Property 1: A Mate is never given more than Decisions_Given decisions, and is given all when there are no more

Validates: Requirements 4.1, 6.2.

### Property 2: A decision that matters more is never left out for one that matters less, and the decisions come by importance, then the latest

Validates: Requirement 4.1.

### Property 3: The same decisions give the same Given_Decisions, in whatever order they are read

Validates: Requirement 4.5.

### Property 4: Each Given_Decision's history is its own chain: its length, and at most History_Given_D earlier decisions, newest first

Validates: Requirements 4.2, 4.6.

### Property 7: At most Open_Decisions_Given of the given decisions have status `open`

Validates: Requirement 4.1.

### Property 5: A decide response may name only the held decisions it was given, as Supersedes or to withdraw, and only 1 to 5 as importance, and only open/standing as status

Validates: Requirements 1.5, 1.6, 2.5.

### Property 6: A decide call keeps a Supersedes only when the World holds that decision

Validates: Requirement 2.2.

## Testing

Existing tests change only where this story replaces what they check. Expected changes: tests that build `decisions` for a Thought or turn input (none yet, since this is new), and tests that check the text of `HONESTY`.

Property tests (`packages/application`):

- **Given decisions.** `givenDecisions` never returns more than 8, returns all when there are 8 or fewer, never leaves out a decision for one of lower importance, includes at most 3 with status `open` (skipping excess open decisions in order), is ordered by importance then newest within that constraint, is the same for any input order, and gives each decision `changes` equal to its chain's length and at most 3 in `before`.
- **Schema.** For any held ids, `decideSchema` allows exactly `""` and those ids as `supersedes`, exactly those ids to withdraw, only 1 to 5 as importance, and only `open` and `standing` as status.

Unit tests (`apps/api/src/channel-work.test.ts`, or a new `channel-work.decisions.test.ts`):

- An add with `supersedes` and valid sources retires the held decision and adds the new one, linked; with an invalid source, or an id not held, it changes nothing (2.1, 2.2).
- A withdraw with no new decision still works (2.4).
- A seeded run of a question raised and settled and changed back and forth 15 times ends with one active decision, `changes` 14 and three in `before` (6.1), on the code's own stand-in model.
- No Thought or turn input carries more than 8 decisions (6.2).
- The Thought input and the turn input carry the same `GivenDecision` fields, in the World's clock.

Database integration tests (`packages/postgres/src/world-decision.integration.test.ts`):

- The table enforces: a `supersedes` that names another World's or another Organization's decision is refused; a second decision superseding the same decision is refused; and any change to `statement`, `status`, `agreed_by`, `sources`, `importance`, `supersedes`, `changes` or `first_at` after insert is refused (2.3, 2.6, 5.2).
- `supersedWorldDecision` is all or nothing, changes only the caller's World, and does nothing when the superseded decision is not active (2.1, 5.1).
- `worldDecisions` returns the chain newest first, at most 3, with `changes` and `firstAt` right for a chain of 20, and never follows a link into another World.
- The isolation manifest tests pass, including the check that every reference between World rows includes the World.

## Decisions

1. **Decisions follow the same pattern as facts, separately.** A single wrap-up call that returns both facts and decisions would halve the step count, but the two records are different in content and source rules (decisions allow `told_by_mate`; facts do not), and separating them keeps each call small and each failure isolated.
2. **`told_by_mate` is a valid source for decisions, not for facts.** An agreement is expressed in dialogue, so a Mate's line is evidence for it. A physical state is not established by what a Mate says, only by what a device sensed or a person confirmed.
3. **8 decisions with 3 earlier states each.** Both are starting guesses, checked with the measures in task 5. Decisions change less often than lights, so a shorter history is enough to show when an answer changed.
4. **20 active decisions, retire-lowest when full.** A World accumulates fewer agreements than state changes. 20 is more than enough for most Worlds. Without age retirement, a World could reach 20 standing decisions and block new ones permanently. The cap is handled like the facts cap: when a new decision would exceed WORLD_DECISIONS_MAX, `addWorldDecision` retires the active decision with the lowest importance, oldest by `established_at` first, before inserting the new one.
5. **Status is `open` or `standing`, not a third state.** Superseded and withdrawn decisions are retired (not active), so active decisions are either open or standing. A retired decision is kept with its reason.
6. **Migration number.** 1762100000087 is assigned to this story. 1762100000088 is reserved for Camera detections with clips, and 1762100000089 for A Mate learns its way around. Confirm before writing that the number is free on `origin/main` and in every open PR.
7. **Decisions go after facts, before any future fields.** `ThoughtInput.decisions` and `MateTurnInput.decisions` are added after `facts`. A Mate learns its way around will add a `places` block after `decisions` when it rebases onto this branch; that field order is therefore: `facts`, `decisions`, `places`.
