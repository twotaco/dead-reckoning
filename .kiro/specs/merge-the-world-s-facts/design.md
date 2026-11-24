# Design Document: Merge the World's Facts

## Overview

World facts already exist, are shared by every Mate, and are kept by the wrap-up that follows each Exchange (`model.establish`). The instructions ask for each fact to say "a reading's time", so every trigger becomes a new sentence, the duplicate rule never matches, and the list fills with events until the cap of 40 retires the oldest. This story changes four things:

1. **The instructions.** A fact is a State, with no time in its words.
2. **A link.** A new fact can name the held fact whose State it changed (`replaces`). The held fact is retired in the same change, so each State keeps its history as a chain.
3. **What a Mate is given.** Each fact as fields: `text`, `importance`, `since`, `changes`, `first` and `before`, the 12 that matter most.
4. **A clean start.** The facts written as events are retired once at deploy, and kept.

```text
 wrap-up ── establish(model, ids limited per request)
              ├─ add (new State) ─────────────────────▶ addWorldFact
              ├─ add with replaces: f3 ───────────────▶ replaceWorldFact (retire f3 + add, one change)
              └─ retire f5 (contradicted, nothing new) ▶ retireWorldFact

 loadScene ── worldFacts (active, each with its chain) ──▶ givenFacts (12 by importance, then newest; fields, World clock)
                                                             └─▶ Thought input and turn input
```

The trend a Mate can read is the chain itself: "The deck light is on, since Fri 21 Nov 19:02; changes 31; first Mon 3 Nov 18:40; before: off from 07:10 to 19:02, on from 18:55 Thu to 07:10 Fri…". Nothing in code says what the pattern means. The Mate does that, as it does with everything else it is given.

## What already exists

| Piece | Where | What this story does with it |
|---|---|---|
| `app.world_fact` | `packages/postgres/migrations/1762100000040_world_fact.sql` | Gains `replaces`. Its policies, grants and row security are not touched. |
| `app.world_fact_retire_only()` and its trigger | the same migration | Replaced by the same function with `replaces` added to the columns that never change. |
| `world_fact` in the isolation manifest | `packages/postgres/src/world-isolation-manifest.ts` | Unchanged entry; the new key is checked by the isolation tests that check every scoped reference. |
| `WorldFact`, `WORLD_FACTS_MAX` (40), `worldFacts`, `addWorldFact`, `retireWorldFact` | `packages/postgres/src/channel-repository.ts` | `WorldFact` gains its chain. `replaceWorldFact` is added. The others stay. |
| `EstablishInput`, `Established`, `validateEstablished`, `ESTABLISH_SCHEMA`, `ESTABLISH_SYSTEM` | `packages/application/src/channel.ts` | `add` gains `replaces`. The schema is built per request. The instructions are replaced by the text below. |
| `shortEstablish` | `packages/application/src/short-ids.ts` | Maps `replaces` back to the real id, as it does for `retire`. |
| `checkFactSources`, `ExchangeRecords` | `packages/application/src/memory.ts` | Reused unchanged. |
| The wrap-up's facts step | `apps/api/src/channel-work.ts` (the `try` around `model.establish`) | Saves a replacing add with `replaceWorldFact`. |
| `loadScene` (`facts: facts.map(f => f.statement)`), `turnInputsJson` (each fact `{ kind: "fact", text }`) | `channel-work.ts` | `loadScene` passes `givenFacts`. The record keeps `{ kind: "fact", text }`. |
| `ThoughtInput.facts` and `MateTurnInput.facts`, both `readonly string[]` | `packages/application/src/channel.ts` lines 179 and 252 | Both become `readonly GivenFact[]`. |
| `HONESTY` | `channel.ts`, word for word `.kiro/specs/mates-choose-when-to-speak/prompts.md` | Its facts clause names the fields. Both files change together. |
| The scene runner's in-memory facts | `apps/api/scripts/scene-test.ts` (`worldFacts`, add, retire) | Gains `replaceWorldFact` and the chain. |
| `worldClock` | `channel-work.ts` | Formats every time given, such as "Fri 21 Nov 19:02". |

## What is new

### The database (one migration, the next free number)

At the time of writing the next free number is `1762100000068`. `...067` is held by Device cards at a glance, and Tapo plugs and lights also plans `068`. Confirm it at build time on `origin/main` and every open story branch.

In order:

1. `ALTER TABLE app.world_fact ADD CONSTRAINT world_fact_world_id_key UNIQUE (organization_id, environment_id, id)`.
2. `ADD COLUMN replaces uuid`, and `ADD CONSTRAINT world_fact_replaces_same_world_fkey FOREIGN KEY (organization_id, environment_id, replaces) REFERENCES app.world_fact (organization_id, environment_id, id)`. A null `replaces` skips the check, as every key with a null column does.
3. `ADD COLUMN changes integer NOT NULL DEFAULT 0 CHECK (changes >= 0)` and `ADD COLUMN first_at timestamptz`, then fill `first_at = established_at` on every row with the trigger disabled for that one statement (`ALTER TABLE app.world_fact DISABLE TRIGGER world_fact_retire_only`, the `UPDATE`, `ENABLE TRIGGER`), because the trigger refuses any change to a retired fact; then `first_at` `SET NOT NULL` and `SET DEFAULT clock_timestamp()`. Also `ADD COLUMN importance smallint NOT NULL DEFAULT 3 CHECK (importance BETWEEN 1 AND 5)`; the default only fills the facts this migration retires. `changes` and `first_at` hold the length and start of a fact's chain, set once when the fact is added, so reading them never walks the chain (Requirement 4.7).
4. `CREATE UNIQUE INDEX world_fact_replaced_once ON app.world_fact (replaces) WHERE replaces IS NOT NULL`, so a fact is replaced at most once (Requirement 2.3).
5. Replace `app.world_fact_retire_only()` (same name, so the trigger stays) with the same body plus `replaces`, `importance`, `changes` and `first_at` in the refused changes.
6. Retire every active fact: `UPDATE app.world_fact SET retired_at = now(), retired_reason = 'Kept before facts were states.' WHERE retired_at IS NULL` (Requirement 3.1). The migration runs as the owner of the table, which row security does not limit, as the earlier backfills did.
7. Replace the table comment: facts are States; `replaces` links a State to the one it changed.

No grant, policy or row security setting changes. The existing insert policy for `background_agent` in `character_write` covers the new column. Down, in order: `ALTER TABLE app.world_fact DISABLE TRIGGER world_fact_retire_only`; set `retired_at` and `retired_reason` to null where `retired_reason = 'Kept before facts were states.'`; `ENABLE TRIGGER`; restore the original function body exactly; drop the index, the key, the four columns and the unique constraint; restore the comment. `packages/postgres/MIGRATIONS.md` gets one entry in the same commit.

### The repository

`packages/postgres/src/channel-repository.ts`:

- `WorldFact` gains `importance`, `history: { statement, establishedAt, retiredAt }[]` (at most `FACT_HISTORY_GIVEN`, newest first), `changes: number` and `firstAt: string`. In `worldFacts`, `changes` and `firstAt` are read from the fact's own row. `history` follows `replaces` at most `FACT_HISTORY_GIVEN` steps, with one recursive query scoped by Organization and World at every step, so it never reads further back however long the chain is. Order stays `established_at, id`.
- `replaceWorldFact(environmentId, replacedId, fact)`: takes the same advisory lock as `addWorldFact`, retires `replacedId` with the reason "Replaced by a newer state." only if it is active in this World, and then adds the new fact with `replaces = replacedId`, `changes` one more than the replaced fact's and `first_at` the replaced fact's, applying the cap as `addWorldFact` does. If the replaced fact is not active, it changes nothing and returns false. The caller runs it inside the wrap-up's transaction, so it is all or nothing (Requirement 2.1).

The `ChannelRepository` interface and its in-memory stand-ins gain `replaceWorldFact`.

### The model

`packages/application/src/channel.ts`:

- `Established.add` items gain `replaces: string`, the empty string when the fact replaces none, and `importance`, a whole number from 1 to 5 (in the schema an integer enum `[1, 2, 3, 4, 5]`, as group 11 limits the Urge_Step). `addWorldFact` and `replaceWorldFact` store it.
- `establishSchema(input)` builds `ESTABLISH_SCHEMA` for one request, as `thinkSchema` does: `add[].replaces` is an enum of `""` and the held fact ids, and `retire[].id` is an enum of the held ids, with `maxItems: 0` for `retire` when none is held (Requirement 2.5). `validateEstablished` still drops an id not held, with a rescue, in case a model ignores the format.
- `ESTABLISH_SYSTEM` becomes this text, word for word:

```text
You keep a World's shared record of facts: how its home, its devices and the people it knows stand now, settled from evidence. Every character in the World is given these facts.
You are given an exchange from the channel (lines, each with its id and who spoke, and readings, each with its id and time), and the facts already held (facts, each with its id).
A fact is a state: something that stays true until something changes it, such as where a thing is, whether a device is on or off, who is away, or a routine a member said is so. A single event is not a fact: a motion, a visit, one reading at one time. The readings are already kept with their times. Never put a time or a date in a fact's words; its sources carry when it was settled.
Add a fact only when the exchange settles a state that no held fact says, and it rests on a reading that a line in the exchange cited (kind sensed) or on a line a member spoke (kind told_by_member). Give those ids as its sources. Write it as one plain sentence, and give its importance from 1 to 5 for this World, from its description and scenario: weigh how much the state bears on the home and the people it knows, on what the World is for, and how likely the cast is to need it later. A state that changes often and bears on little is low. A new state of a held fact is judged again.
When the exchange shows that the state of a held fact has changed, add the new state and give the held fact's id as replaces; otherwise replaces is empty. Retire a held fact only when the exchange shows it was never true, or no longer holds and nothing takes its place: name it by id, say what shows it, and cite the reading or member line.
Never add a guess, a theory, a character's opinion, what only a character said, or something concluded by reasoning. Characters may still disagree about what a fact means; the fact is only what was sensed or told. Most exchanges add and retire nothing; then return empty lists. Never invent events, readings, or visitors.
```

- `GivenFact = { text: string; importance: number; since: string; changes: number; first: string; before: { text: string; from: string; until: string }[] }`. `ThoughtInput.facts` and `MateTurnInput.facts` become `readonly GivenFact[]`.
- In `HONESTY`, the clause `facts (what the cast has established from evidence: take them as settled, though you may disagree about what they mean)` becomes, word for word:

```text
facts (how things stand, as the cast established from evidence: each has text; importance, from 1 to 5; since, when it became so; changes, how many states came before it; first, when the first of those began; and before, the latest of them, newest first, each with from and until. Take them as settled, though you may disagree about what they mean)
```

  `.kiro/specs/mates-choose-when-to-speak/prompts.md` changes in the same commit, so the two stay word for word.

### The worker

`apps/api/src/channel-work.ts`:

- `givenFacts(facts, clock)` (pure, new, in `packages/application/src/memory.ts`): sorts by `importance` highest first, then `establishedAt` newest first, then id; takes `FACTS_GIVEN_MAX = 12`; writes each as a `GivenFact` with every time through `clock`. `loadScene` passes `givenFacts(facts, clock)` in place of `facts.map(f => f.statement)`.
- `turnInputsJson` lists each given fact as `{ kind: "fact", text }`, as now.
- In the wrap-up's facts step: an `add` with a non-empty `replaces` that passed `checkFactSources` goes to `replaceWorldFact`, the others to `addWorldFact`, and `retire` to `retireWorldFact`, all in the one transaction the step already uses. If `replaceWorldFact` returns false, the step logs it and counts one rescue. The step keeps its `try` and its log line.

### Constants

| Name | Value | Where |
|---|---|---|
| `FACTS_GIVEN_MAX` | 12 | `memory.ts` |
| `FACT_HISTORY_GIVEN` | 5 | `memory.ts`, read by the repository |
| `WORLD_FACTS_MAX` | 40, unchanged | `channel-repository.ts` |

## Data flow for a light going on and off

At 07:10 a reading says the deck light is off and Porch cites it. The wrap-up holds f7, "The deck light is on", and returns `add: [{ statement: "The deck light is off", replaces: f7, importance: 1, sources: [sensed r12] }]`. The code checks the Source, retires f7 ("Replaced by a newer state.") and adds f8 with `replaces = f7`, in one change. The next turn gives Porch `{ text: "The deck light is off", importance: 1, since: "Sat 22 Nov 07:10", changes: 31, first: "Mon 3 Nov 18:40", before: [{ text: "The deck light is on", from: "Fri 21 Nov 19:02", until: "Sat 22 Nov 07:10" }, …] }`. The World holds one active fact about the deck light.

## Error handling

- A `replaces` or `retire` id that is not held is dropped with a rescue. With the per-request format it should not happen.
- A `replaces` fact retired by another wrap-up since it was read: `replaceWorldFact` changes nothing and returns false. The step logs it.
- A failure anywhere in the step is logged and costs the Mates nothing, as now.

## Correctness properties

Each is a fast-check property in `packages/application/src/world-facts.property.test.ts`.

### Property 1: A Mate is never given more than Facts_Given facts, and is given all of them when there are no more

Validates: Requirements 4.1, 6.2.

### Property 2: A fact that matters more is never left out for one that matters less, and the facts come by importance, then the latest

Validates: Requirement 4.1.

### Property 3: The same facts give the same Given_Facts, in whatever order they are read

Validates: Requirement 4.5.

### Property 4: Each Given_Fact's history is its own chain: its length, and at most History_Given earlier States, newest first

Validates: Requirements 4.2, 4.6.

### Property 5: A wrap-up may name only the held facts it was given, as Replaces or to retire, and only 1 to 5 as importance

Validates: Requirements 1.5, 2.5.

### Property 6: A wrap-up keeps a Replaces only when the World holds that fact

Validates: Requirement 2.2.

## Testing

Existing tests change only where this story replaces what they check, and the pull request lists each one with the requirement that replaces it. Expected: tests that build `facts` as strings for a Thought or a turn input, and tests that check the text of `ESTABLISH_SYSTEM` or `HONESTY`.

Property tests (`packages/application`):

- **Given facts.** `givenFacts` never returns more than 12, returns all when there are 12 or fewer, never leaves out a fact for one of lower importance, is ordered by importance then newest, is the same for any input order, and gives each fact `changes` equal to its chain's length and at most 5 in `before`.
- **Schema.** For any held ids, `establishSchema` allows exactly `""` and those ids as `replaces`, exactly those ids to retire, and only 1 to 5 as importance.

Unit tests (`apps/api/src/channel-work.test.ts`, or a new `channel-work.facts.test.ts`):

- An add with `replaces` and a good Source retires the held fact and adds the new one, linked; with a bad Source, or an id not held, it changes nothing (2.1, 2.2).
- A retire with no new fact still works as today (2.4).
- A seeded run of one State changing back and forth 30 times ends with one active fact, `changes` 29 and five in `before` (6.1), on the code's own stand-in model, at no cost.
- No Thought or turn input carries more than 12 facts (6.2).
- The Thought input and the turn input carry the same `GivenFact` fields, in the World's clock.

Database integration tests with `POSTGRES_TEST_DATABASE_URL` set, in `packages/postgres/src/world-fact-history.integration.test.ts`:

- The migration retires every active fact with "Kept before facts were states." and keeps it; the Down returns exactly those to active (3.1, 3.3).
- The database refuses a `replaces` that names another World's or another Organization's fact, a second fact replacing the same fact, and any change to `replaces` after insert (2.3, 2.6, 5.2).
- `replaceWorldFact` is all or nothing, changes only the caller's World, and does nothing when the replaced fact is not active (2.1, 5.1).
- `worldFacts` returns the chain newest first, at most 5, with `changes` and `firstAt` right for a chain of 30, and never follows a link into another World.
- The database refuses any change to `changes` or `first_at`, and `replaceWorldFact` sets them from the replaced fact.
- The isolation manifest tests pass, including the check that every reference between World rows includes the World.

## Decisions

1. **A fact is a State, and the time lives in its fields.** The instruction that put a reading's time in a fact's words is the cause of the log. The time a State began is `since`, from the stored row.
2. **History is a chain of facts, not a count.** A count of how often a fact was talked about measures the Mates' chattiness, not the World. A chain of settled States, each with when it began and ended, is the World's own record.
3. **Code gives the history, the Mate reads the trend.** `changes`, `first` and `before` are computed from stored rows. No code decides what a pattern means, so nothing is written for one kind of device or routine.
4. **No merging and no retiring for age.** With States, one thing has one active fact. A State that nobody re-settles stays true until evidence changes it, and its `since` tells the Mate how old it is.
5. **A long-running World costs the same per turn as a new one.** A Mate is given at most 12 facts with at most 5 earlier States each. One thing has one active fact however often it changes, so a busy light takes one place. The full chain is kept, and its length and start are stored on each fact, so a turn never reads more than 5 back. If a World ever tracks more than 12 things, the ones that matter least are left out, the oldest of those first; the facts-per-turn measure shows whether that happens.
6. **Importance decides which facts are given, and the World decides importance.** It is judged once per fact, for the whole World, by the wrap-up's existing `establish` call on the Director's model, the call that already decides whether the fact exists. It is weighed against the World's description and scenario, the way a Memory's importance is weighed against the character, so the same reading can matter in one World and not in another: soil moisture in a greenhouse World, a door left open in a house-watch World. Each Mate does not judge it, because the fact is shared; each Mate's own sense of what matters is already in its Thoughts and Memories. The device and its registry entry do not judge it, because they know what a device can do, not what matters where it is. A busy temperature reading can never push out what affects the safety of the home. Events, such as an earthquake, are not facts: they reach a Mate through the running summary, the recent lines and its own memories, which Grounded memory already ranks by importance.
7. **12 facts, with 5 earlier States each.** Both are guesses, checked with the measures in task 5. The cap of 40 stays.
8. **The old facts are retired at deploy, and kept.** They were written as events, so none can be replaced or given in the new shape. Nothing is deleted, the readings behind them are untouched, and the Down returns them. Owner to confirm.
9. **Patterns in the readings are a later story.** "Someone passes the hallway around 7:40 most mornings" is a pattern in events, not a State. Readings are kept in full, and Consolidation already lets each Mate form a belief from memories that repeat.
10. **The story keeps its name and folder,** so its card and links stay. Its epic line says what it now does.
11. **Migration number.** The next free number at build time, `1762100000068` at the time of writing.
