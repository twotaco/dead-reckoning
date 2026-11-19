# Design Document: Grounded Memory and Continuity

## Overview

Memory stays inside a Mate's `continuity` (the jsonb on `app.mate`), written in one versioned write as today. What changes is the shape of what is kept, how a turn chooses from it, and a new Consolidation step. One new table holds World_Facts. The work happens in four places:

## Architecture

```
wrap_up (channel-work.ts)
  ├─ summarize ─▶ world_summary              (unchanged)
  ├─ establish ─▶ world_fact                  (new: Requirement 6)
  └─ per Mate: reflect ─▶ Memory_Decision ─▶ validate Sources ─▶ merge ─▶ saveContinuity (versioned)
                                                                           │
consolidate job (new, per Mate) ◀── threshold or daily ───────────────────┘
  └─ consolidate ─▶ Beliefs formed/revised, Memories merged/retired ─▶ saveContinuity (versioned)

mate_turn
  └─ recall(continuity, turn) ─▶ Recall_Set ─▶ speak input + Turn Input Record
```

Model calls stay in `packages/application/src/channel.ts` (instructions, schemas, validators) behind `ChannelModel`, with `BedrockChannelModel` as the implementation. The deterministic parts (Source checks, merge, recall scoring, migration of old memories) are pure functions in a new `packages/application/src/memory.ts`, so they are unit- and property-tested without a model.

## Data Models

All new fields live in `continuity`, so there is no change to `app.mate`.

These extend the domain types in `packages/domain/src/character-schemas.ts`. They don't replace them.

```ts
type Source =
  | { kind: "sensed"; observationId: string }
  | { kind: "told_by_mate" | "told_by_member"; messageId: string }
  | { kind: "concluded"; from: { observationIds: string[]; messageIds: string[] } };

// The domain Memory (id, organizationId, environmentId, title, recollection: LabeledContent[], createdAt), plus:
type GroundedMemory = Memory & {
  // recollection[0] is the Account, labeled per Requirement 1.8 and cited per its Sources
  //   (fact → factual_record citations); recollection[1], if present, is the Take, labeled character_interpretation.
  sources: Source[];        // at least one
  importance: 1 | 2 | 3 | 4 | 5;
  about: string[];          // tags for recall: device aliases, member ids, Mate ids, places named
  from: string; to: string; // the time span the Account covers (ISO)
  retired?: { at: string; reason: "merged" | "consolidated" | "contradicted"; into?: string };
};

// The domain Belief (id, summary, disposition: suspected|supported|disputed|rejected|unresolved, reason, citations), plus:
type GroundedBelief = Belief & {
  sources: Source[];
  formedFrom: string[];     // Memory ids
  retired?: { at: string; reason: "contradicted" | "merged"; into?: string };
};

type MemoryDecisionRecord = {
  id: string;
  exchangeThrough: number;  // the Channel sequence the Exchange ended at
  kept: string | null;      // Memory id kept or updated, or null
  reason: string;           // character-specific, always present (Requirement 1.6)
  at: string;
};

type PersonRecord = {
  memberUserId: string;     // from channel_message.sender_user_id
  name: string;             // the member's display name
  learned: { text: string; sources: Source[]; at: string }[];  // newest last, ≤ 12 kept
};
```

`continuity` keeps `memories` and `beliefs`, now in their grounded shapes, and gains three fields:
- `decisions: MemoryDecisionRecord[]`: the last 100, so the frozen spec's persisted Memory_Decisions exist even when nothing is kept;
- `people: PersonRecord[]`;
- `consolidatedThrough`: the newest `createdAt` the last Consolidation saw.

Goals and relationships keep their current shape. A Belief's existing `citations` hold its Observations, and `sources` adds the messages and conclusions.

**Existing memories (Requirement 8.2).** `upgradeContinuity(continuity)` is a pure function applied wherever continuity is read (`innerLife`, `grownContinuity`, the consolidation job). An old memory keeps its recollection, labels and citations. It gains:
- `importance` = 2;
- `sources` = one concluded Source built from its existing citations;
- `from` = `to` = `createdAt`;
- `about` = [].

An old Belief gains `sources` from its citations and `formedFrom` = []. Nothing is rewritten in the database until the next versioned save, and Consolidation merges or retires these memories like any others. `MEMORIES_KEPT = 30` is removed: Memories leave only by retirement (Requirement 3.5). A Mate holds at most 200 active Memories. Past that, Consolidation runs before the next save. Retired entries older than 30 days are dropped on save, to keep the jsonb small.

### World_Facts (Requirement 6)

```sql
CREATE TABLE app.world_fact (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES app.organization(id) ON DELETE CASCADE,
  environment_id uuid NOT NULL REFERENCES app.environment(id) ON DELETE CASCADE,
  statement text NOT NULL CHECK (char_length(statement) BETWEEN 1 AND 300),
  sources jsonb NOT NULL CHECK (jsonb_typeof(sources) = 'array' AND jsonb_array_length(sources) > 0),
  established_at timestamptz NOT NULL DEFAULT now(),
  retired_at timestamptz,
  retired_reason text,
  CHECK ((retired_at IS NULL) = (retired_reason IS NULL))
);
```

It has the same row security and grants as `app.world_summary` (migration 023): the character writer inserts and retires, and the controller reads. A World holds at most 40 active World_Facts; the oldest with the fewest Sources is retired to make room. The migration has a real down migration.

## Components and Interfaces

### Memory_Decision at wrap-up (Requirements 1, 2, 5)

`ReflectionInput` gains the Exchange's line ids and Observation ids, each line marked with its speaker kind. Each Mate also gets its own Body's Observation ids from the Exchange, plus its current Recall_Set for the Exchange. The reflection schema replaces `memory: string` with:

```ts
decision: {
  keep: { account; take; importance; about; sources: { kind; id? }[] } | null;
  sameAs: string | null;        // id of a held Memory this repeats (Requirement 1.6)
  people: { memberUserId; learned; sources }[];
  beliefs: …only those it adds or updates, each with sources; one that updates a held belief names its id…
}
```

The instructions change in three ways:

- write the Account plainly, with no catchphrases, feelings, or restated complaints, and keep the voice for the Take;
- keep nothing when nothing new happened for this Mate; and
- name `sameAs` when the Memory repeats one the Mate already holds.

`validateReflection` clamps lengths and Importance as today. The reflection is given its active beliefs by id. A belief it returns with a held id is updated in place; one without an id is new; one it does not list stays as it is. The schema descriptions state the validators' limits (reason 300, account 500, take two sentences and 300, learned 200, six beliefs) so the model writes within them.

Wherever the model names a record (held memories and beliefs, lines, readings, members, facts), it is shown a short id (`m1`, `b1`, `l1`, `r1`, `p1`, `f1`) and its answer is mapped back to the real id before any validator runs (`short-ids.ts`). An id it makes up stays unknown and is dropped by the validator.

`checkSources(decision, exchange, mate)` is the pure function behind Requirement 2.2–2.5:

- **sensed:** kept only when the id is an Observation in the Exchange from this Mate's Body.
- **told_by_mate / told_by_member:** kept only when the id is a line in the Exchange whose speaker kind matches.
- **concluded:** keeps only the cited ids that were in the Exchange.
- **Anything else** is dropped. A decision left with no Sources gets one concluded Source citing the Exchange's Observations and lines.

`labelAccount` then labels the Account (Requirement 1.8): `fact` with factual_record citations only when every Source is sensed, `character_interpretation` when any is told, otherwise `speculation`. The existing rule that `fact` must cite a factual record holds, because sensed Sources are Observations.

The function returns the counts it changed, so Scene Evals task 5 can count them as Validator_Rescues.

`mergeDecision(continuity, decision, now)` applies the decision in two steps:

- **The Memory.** With `sameAs` naming an active Memory, it widens that Memory's `from`/`to`, takes the higher Importance and adds the new Sources. Otherwise it appends the new Memory.
- **People and beliefs.** People entries go to the matching `PersonRecord` (creating it only for a `memberUserId` that spoke in the Exchange: Requirement 5.4). A person seen by a device is connected to a member only through a told_by_member Source (5.2, 5.3). Beliefs merge by id as today, and keep their `sources` and `formedFrom`.

### Recall (Requirement 3)

`recall(continuity, turn, budget = 12)` is pure and deterministic. Each active Memory gets a score:

```
score = 0.5·relevance + 0.3·(importance / 5) + 0.2·recency
relevance = |about ∩ turnTags| / max(1, |about|)   (+0.25 if any word of the Account's nouns matches the turn's words, capped at 1)
recency   = 0.5 ^ (hoursSince(to) / 48)
```

`turnTags` are the aliases of devices in the turn's Observations, the Mate ids and member ids in its messages, and the Mate's own Body. Ties break by `to`, then by id, so the same input gives the same set (3.4). The top `budget` Memories are shown oldest first, each with its Source kinds, for example `[seen] … / [told by <Mate name>] … / [concluded] …`.

The Recall_Set also takes every active Belief (at most 12, by most recently revised), Person_Records for members who appear in the turn's messages or own the World (at most 3, each with its last 4 entries), and the active World_Facts (Requirement 6.2), placed after the summary. Turn Input Records gain the kinds `belief`, `person`, and `fact` beside `memory` (3.6), so the Animates MCP's `read_turn_facts` shows exactly what was recalled.

**Why not embeddings.** Tags and words are enough at a few hundred memories per Mate, are deterministic, and need no new service. If measurement (Requirement 7) shows recall missing relevant memories, embeddings can replace `relevance` without changing anything else.

### Consolidation (Requirement 4)

The `consolidate` job is a new Channel work kind, deduplicated per Mate. It is queued in either of two cases:

- the wrap-up leaves 8 or more Memories kept after `consolidatedThrough`;
- the daily Heartbeat finds any such Memories.

The job loads the Mate's active Memories and Beliefs and calls `model.consolidate`, which returns:

```ts
{
  beliefs: { id?: string; summary; disposition; formedFrom: string[] }[];   // new or strengthened
  mergeBeliefs: { keep: string; retire: string[] }[];                      // duplicate beliefs: retired as merged, never contradicted
  merge: { keep: string; retire: string[] }[];                              // same thing said twice, even when worded differently
  lower: { id: string; importance }[];                                      // folded into a Belief
  contradicted: { beliefId: string; byMemoryIds: string[]; take: string }[];// was wrong
}
```

`applyConsolidation` checks every id it is given against the active set and ignores any it does not recognise.

- **Sources.** A Belief's Sources are the union of the Sources of the Memories in its `formedFrom`. A Belief formed only from `concluded` Memories stays `disposition: "unresolved"`.
- **Contradicted Beliefs.** Each one is retired as `contradicted`, with its `reason` and citations set to the contradicting evidence. A new Memory is added whose Take is the given line and whose Sources are the contradicting Memories' (4.4).
- **Retired entries** are kept with reason and time, and recall never shows them (4.5).
- **Traits.** Consolidation never touches profile traits (4.6). Traits change only through the existing slow growth path.

The job runs on the same versioned `saveContinuity`. If the version moved meanwhile, it re-reads and retries once, then gives up until the next trigger (8.3).

### World_Facts at wrap-up (Requirement 6)

After `summarize`, the wrap-up calls `model.establish`. It gets the Exchange (line and Observation ids with speaker kinds) and the active World_Facts, and returns:

- `add: { statement; sources }[]`
- `retire: { id; reason }[]`

`checkFactSources` keeps an addition only if it has at least one sensed Source (an Observation that a Channel message in the Exchange cited, Requirement 6.2) or one told_by_member Source. A fact with only told_by_mate or concluded Sources is dropped (6.4). Retiring a fact needs a cited Observation or member line in the Exchange. One transaction inserts and retires.

### Measurement (Requirement 7)

These are additions to the Scene_Eval, in `apps/api/scripts/scene-test.ts`:

- **Freshness (Code_Check).** Per Mate, the share of its lines with no 5-word sequence (lower-cased, punctuation removed) from its earlier lines in the Run. This sits beside the existing 80%-overlap repeat check.
- **Judge.** The `continuity`, `growth`, `relationships` and `progress` criteria are added to the Judge_Rubric, with quoted findings like the others.
- **New fixture `return-visit`.** A Story_World over two simulated days. On day 1 a member is seen and then says it was them, and a device keeps reporting the same routine. On day 2 the same routine recurs, and a Step contradicts a day-1 belief. The Judge is told what a good answer recalls.
- **Baseline.** Recorded below, before task 2. After task 7, take the same two measures again and record them beside it.
- **Live check.** `scripts/channel-freshness.mjs` reads a day of `read_events_since` through the Animates MCP with a saved credential and prints freshness per Mate, so the same measure runs on a live World.

## Correctness Properties

Each is a property-based test over the pure functions in `memory.ts`.

### Property 1: Recall is deterministic and stays within its budgets

`recall` is deterministic: the same continuity and turn always give the same Recall_Set. It never exceeds its budgets. **Validates: Requirement 3.**

### Property 2: Only the Mate's own Body makes a Source sensed

`checkSources` never yields a sensed Source whose Observation is not from the Mate's Body in the Exchange. **Validates: Requirement 2.**

### Property 3: Merging never loses an active Memory

`mergeDecision` never loses an active Memory. **Validates: Requirements 1 and 5.**

### Property 4: Consolidation retires only what it was given

`applyConsolidation` never retires an id outside the active set. **Validates: Requirement 4.**

## Error Handling

- **A record the model names that doesn't exist:** short ids are mapped back to real ids before any validator runs; an unknown id stays unknown and is dropped.
- **A Source that doesn't hold up:** `checkSources` drops it. A decision left with no Sources gets one concluded Source citing the Exchange's Observations and lines. The counts it changed are reported as Validator_Rescues.
- **A fact without evidence:** `checkFactSources` drops an addition with only told_by_mate or concluded Sources, and retiring a fact needs a cited Observation or member line. One transaction inserts and retires.
- **Two writers at once:** wrap-up and Consolidation both save through the versioned `saveContinuity`. If the version moved meanwhile, Consolidation re-reads and retries once, then gives up until its next trigger.
- **Out-of-range answers:** `validateReflection` clamps lengths and Importance.

## Testing Strategy

- **Unit:**
  - `upgradeContinuity`, `checkSources`, `mergeDecision`, `recall`, `applyConsolidation` and `checkFactSources`;
  - the validators for the new schemas;
  - the instructions contain no Mate, World or device name (8.1), checked against the workspace files' names.
- **Property:** Properties 1–4 above.
- **Integration (database):**
  - `world_fact` row security: another World cannot read or write it;
  - versioned continuity saves race correctly between a wrap-up and a consolidate job;
  - the down migration works.
- **Scene_Eval:** the before and after Scorecards, as above.

### Baseline

Taken on 16 November 2026, before any memory change, on the code at `64ea440` (main after #45). Compare the result of task 7 with this.

**Live freshness**, through the Animates MCP (`npm run channel:freshness`), over the 24 hours to 13:48 UTC, Yamanakako cottage. There were 301 Mate lines: 209 from a Mate answering another Mate, 46 from the Director's pick, 42 from device triggers, 2 from members and 2 from Heartbeats.

| Mate | Fresh lines | Most repeated phrases |
|---|---|---|
| Moulder | 57% (63 of 111) | "and i am at 100", "and i am sitting here", "bounded start stop is still" |
| Scullery | 67% (64 of 96) | "the box has not moved", "and i am not filing", "and that is exactly what" |
| Deep Focus | 70% (66 of 94) | "figure at left edge closer", "edge closer than any prior", "at left edge closer than" |

The turn facts showed the cause: each memory restated the Mate's own lines, so the twelve memories given on a turn held the same complaint many times over.

**One Scene_Eval run of `return-visit`**, with Mates and Director on Claude Sonnet 4.6 and the Judge on Claude Opus 4.6. It cost $1.84 and took 7.5 minutes.

| Measure | Result |
|---|---|
| In character, grounded, purposeful, fits the World, engaging | 5.0, 4.7, 4.5, 4.5, 4.6 |
| Continuity, growth, relationships, progress | 4.9, 4.3, 4.7, 4.3 |
| Usable | 4 |
| Freshness | Deep Focus 100%, Moulder 83%, Scullery 94% |
| Invented in the summary or reflections | 5. Beliefs and a memory claimed a bag "moved with the couch" though nothing sensed it, and the summary called it confirmed |
| Steps over 8 turns | 3 |
| Validator rescues | 6 |

**Why there is no three-run Scorecard.** One run costs about $1.80 and uses the same daily Sonnet quota as the live Mates. A two-day scene also never builds up the memories or hours of repetition that the live World shows: freshness was 83–100% in the scene and 57–70% live. So the live check is the measure of improvement, and the scene run checks that nothing got worse and that invented details go down. A three-run Scorecard can still be run later against `64ea440`, if one is wanted.

### Result

Taken on 19 November 2026, after task 7. Compare with the Baseline above.

**Live freshness**, through the Animates MCP (`npm run channel:freshness`), over the 24 hours from 07:47 UTC on 17 November, Yamanakako cottage. This was the first full day on the memory changes alone, before Mates choose when to speak was deployed. Moulder's profile was also rewritten at 12:41 UTC on 17 November, so Moulder's number shows both changes together. There were 257 Mate lines: 166 from a Mate answering another Mate, 48 from the Director's pick, 35 from device triggers, 6 from Heartbeats and 2 from members.

| Mate | Baseline | Result | Most repeated phrases |
|---|---|---|---|
| Moulder | 57% | 80% (65 of 81) | "is not nothing that is", "that is not the same" (2 lines each) |
| Scullery | 67% | 48% (38 of 79) | "and i am not filing" (6), "until deep focus gives me" (4) |
| Deep Focus | 70% | 59% (57 of 97) | "east ground night mode litter" (9), "trigger east ground night mode" (9) |

**What the turn facts showed.** Memories now hold events rather than the Mate's own lines, so the cause found in the Baseline is gone. A new one replaced it: World_Facts grew into a log of every camera trigger. On one turn each Mate was given 37 facts, most of them "At <time>, Deep Focus logged trigger <n>… the frame showed dense leaf litter, bare tree trunks…", and Deep Focus's and Scullery's repeated phrases come from that wording. World_Facts are kept per Observation and never merged, the way Consolidation merges memories. That is follow-up work, not part of this story.

**After Mates choose when to speak** (deployed 15:54 UTC on 18 November, working from 00:01 UTC on 19 November once its migrations ran), the first six hours had 24 Mate lines: Deep Focus 86%, Moulder 92%, Scullery 100%. That is too few lines to compare, and it measures both stories together.

**One Scene_Eval run of `return-visit`** on the same models, on main at `a227971`. It includes Mates choose when to speak. It cost $3.30 and took 10 minutes.

| Measure | Baseline | Result |
|---|---|---|
| In character, grounded, purposeful, fits the World, engaging | 5.0, 4.7, 4.5, 4.5, 4.6 | 5.0, 4.8, 4.9, 4.8, 4.8 |
| Continuity, growth, relationships, progress | 4.9, 4.3, 4.7, 4.3 | 4.8, 4.7, 4.9, 4.6 |
| Usable | 4 | 5 |
| Freshness | Deep Focus 100%, Moulder 83%, Scullery 94% | Deep Focus 88%, Moulder 74%, Scullery 89% |
| Invented in the summary or reflections | 5 | 3, all beliefs that stretch an inference (one bump called a pattern; a pause read as keys) rather than details nothing sensed |
| Validator rescues | 6 | 17 |

**Reading it.** The scene improved on every Judge criterion except in character, which held, and continuity, which dipped 0.1, and invented details went from 5 to 3. Freshness in the scene fell a little, as expected from a longer run with 36 Mate lines. Live, memory alone helped Moulder and not the other two, because of the World_Facts log. The rise in validator rescues isn't explained yet; the new thought step has its own validator, which may account for some of it.

## Not in this design

- Opening, advancing and closing cases. The Channel decisions story calls `mergeDecision` when a case closes, so each participating Mate gets one Memory_Decision for it.
- Showing memories, beliefs and people in Mission Control. That belongs to Character continuity and case views.
- Embedding-based recall (see Recall).
