# Design Document: A Mate learns its way around

## Overview

This story adds no table and no model call. It works through the memory a World already has:

- **Places** are rows of `app.world_fact` with `kind = 'place'` and a `place_name`. The wrap-up's existing establish call keeps them in its own `places` lane, with its own input, output, limits and checks.
- **Routes** are rows of `app.body_fact` with `kind = 'route'`, on the moving Body's bounded movement capability. The system writes them at an Arrival from the loop's stored Sequence_Execution_Results.
- **A Go_To** is a Movement_Loop that was given a destination. A few columns on `app.movement_loop` record it, so it closes wherever the loop closes.

Today's rows keep the existing kind by default. Every read, limit and given list that exists today filters to that kind, so Home_Facts and a Mate's other Body_Facts are read, capped and given exactly as before.

```text
 wrap_up ── model.summarize
         ── model.establish  (one call: facts lane + places lane)
               ├─ facts.add / facts.retire ──▶ addWorldFact / replaceWorldFact / retireWorldFact   (kind 'fact' only)
               └─ places.add / places.retire ─▶ keepWorldPlace / retireWorldPlace                    (kind 'place' only)
         ── model.decide     (A World keeps its decisions, when merged)
         ── reflections

 Look_Again turn ─▶ arrival {place, picture}
   postTurn: line posted with request.arrival ─▶ outingOf(look_again) ─▶ routeFromOuting (pure)
             ─▶ app.record_arrival ─▶ body_fact kind 'route' (new / replaced / kept)
                                    └▶ movement_loop.go_to_arrived_at (when it is the Go_To's place)

 move proposal with destination ─▶ app.start_go_to ─▶ movement_loop.go_to_place, go_to_held_route_id
 move grounds may cite a route id (Move_Grounds), stored in action_record.move_grounds as today

 loadScene ── worldFacts (kind 'fact') ──▶ givenFacts  ──▶ facts   (unchanged, at most 12)
           ── worldPlaces (kind 'place') ─▶ givenPlaces ─▶ places  (own block, at most 10)
 crew ─────── body.knowledge (kind 'fact', 24) and body.routes (kind 'route') ─▶ mate.bodyKnowledge, mate.routes
```

PR #164 (`story/a-mate-learns-its-way-around-g1-g1`) built group 1 on the earlier design, with its own place, route and Go_To tables. None of that code is kept. The groups in `tasks.md` start again from `origin/main`.

## What already exists (on origin/main)

| Piece | Where | What this story does with it |
|---|---|---|
| `app.world_fact` and its trigger `app.world_fact_retire_only` | `packages/postgres/migrations/1762100000040_world_fact.sql`, `1762100000069_world_fact_history.sql` | Gains `kind` and `place_name`. The trigger is replaced so it also guards the new columns. The `replaces` key gains `kind`, so a fact can replace only a fact of its own kind. |
| `worldFacts`, `addWorldFact`, `replaceWorldFact`, `retireWorldFact`, `#makeRoom`, `WORLD_FACTS_MAX` (40), `FACT_HISTORY_GIVEN` (5) | `packages/postgres/src/channel-repository.ts` lines 154–456 | Each gains `kind = 'fact'`, so it never reads, retires or makes room among Place_Facts. Place methods are added beside them. |
| `app.body_fact`, `app.learn_body_fact`, `app.remove_body_fact` | `packages/postgres/migrations/1762100000080_a_mate_learns_its_own_body.sql` lines 796–950 | Gains `kind` and the route columns. `learn_body_fact` is replaced with `kind = 'fact'` in its duplicate check, its `replaced` check and its cap of 8. `remove_body_fact` is unchanged, so the owner removes a route as any Body_Fact. |
| `#knowledge` (`BODY_KNOWLEDGE_GIVEN` = 24) and `#withFactCounts` | `channel-repository.ts` lines 843–869 | Both gain `kind = 'fact'`. The counts feed `capability-brief.ts`'s learning and unexplored limits, so routes never count there. A new `#routes` read sits beside them. |
| `bodyFacts(environment, provider)` | `packages/postgres/src/device-action-repository.ts` line 485 | Gains `kind`, `place` and the route numbers. |
| The device page's `body_facts` | `packages/postgres/src/world-repository.ts` lines 359–372, `apps/api/src/animates-world.ts` (`BodyFactView`), `apps/mission-control/src/BodyKnowledge.tsx` | Gains `kind` and `place`. A route is shown as a route. |
| `app.mark_for_itself` (latest in `1762100000086_a_person_asks_for_a_search.sql`) | Counts active Body_Facts per capability for a Learning_Use | Not changed. It never counts for the bounded movement capability, the only capability routes are on. `validateMateTurn` never keeps `forItself` for it (`packages/application/src/channel.ts`, `asked !== BOUNDED_MOVEMENT_CAPABILITY`). That capability also has no registry definition (A Mate learns its own Body, task 1 notes), so the function raises at `entries IS NULL` before it counts. |
| `app.movement_loop`, `app.end_movement_loop`, `app.stop_movement_loop`, `app.close_returned_movement_loop` | `1762100000042_movement_loops.sql`; loops also end inside `app.propose_device_action` (latest in `1762100000083_a_mate_roams_freely.sql`: `idle_timeout`, `not_completed`, `ended_by_mate`) | Gains the Go_To columns. No close path changes: the record lives on the loop, so it ends wherever and however the loop ends. |
| `action_record.movement_loop_id`, `move_grounds`, `look_again_observation_id`, `app.record_look_again` | `1762100000042_movement_loops.sql` | How an Arrival finds its outing, even after `settleLookAgain` (`apps/api/src/channel-work.ts` line 1746) closed the loop as `not_completed` before the Mate's turn. A cited route is read from `move_grounds`. |
| The board's Sequence_Execution_Result | `packages/device-agent/bounded_movement.py` (`_undock`, `_record_partial`, `result_response`); stored unchanged as `action_record.device_response` (`apps/api/src/controllers.ts` `finishActionFor`, under 4,000 characters) | `stepMeasurements` carry signed `linearDistance` (mm, forward positive) and `turn` (degrees, left positive). A session that began on the Home Base puts its measured undock steps in `undock`. `result_response` trims `stepMeasurements` to the last 6 and sets `stepMeasurementsTrimmed` when the response is too long. |
| `movementFor`, `stepRules`, `moveWords`, `groundLabels` | `apps/api/src/movement-loop-view.ts` | `movementFor` gains `arrivable`. The Body's declared units come from `stepRules` (`straight.unit`, `turn.unit`). `moveWords` is not used for routes: it sums signed values per sequence and loses their order. |
| `postTurn`, `learnAndName`, `keepLoopGoing`, the `wrap_up` handler, `loadScene`, `speakInput`, `thoughtInput`, `mateSide`, `turnInputsJson` | `apps/api/src/channel-work.ts` | Changed as described below. |
| `MateTurnInput`, `ThoughtInput`, `MateTurn`, `MATE_TURN_SCHEMA_BASE` (`additionalProperties: false` throughout), `mateTurnSchema`, `validateMateTurn`, `movementProposal`, `givenIds` | `packages/application/src/channel.ts` | Gain `places`, `mate.routes`, `movement.arrivable`, `arrival` and `propose.destination`, in the types, the schemas and the validators. Route ids join `givenIds`, so a move may cite one in `grounds`. |
| `EstablishInput`, `Established`, `FACTS_ADDED_MAX` (3), `validateEstablished`, `establishSchema`, `ESTABLISH_SYSTEM`, `BedrockChannelModel.establish` (output limit 1,000) | `packages/application/src/channel.ts` lines 584–600, 1116–1144, 1690–1731, 2019–2025 | Gain the `places` lane. |
| `shortEstablish` | `packages/application/src/short-ids.ts` line 93 | Also shortens place ids, view ids and arrival line ids, with the same `ShortIds`. |
| `checkSources`, `checkFactSources`, `givenFacts`, `FACTS_GIVEN_MAX` (12) | `packages/application/src/memory.ts` lines 165–257 | Unchanged. `checkPlaceSources` and `givenPlaces` are added beside them. |
| `HONESTY`, `MATE_SYSTEM_MOVING` | `channel.ts`; also in `.kiro/specs/mates-choose-when-to-speak/prompts.md`, whose own note (line 48) says it no longer matches the code word for word | Gain the texts below. The new texts are copied into `prompts.md` in the same commit, but no test compares the two. |
| `NAMING_VIEWS` | `channel.ts` line 1747 (in `THINK_SYSTEM` and, for a Body that names views, in the line) | Gains one sentence. It is not in `prompts.md`. |
| `deviceActions.savedViews` | `device-action-repository.ts` line 680 | Gains each view's `id`, so a Place can cite a Saved_View by id. |
| World isolation manifest | `packages/postgres/src/world-isolation-manifest.ts` (`body_fact` line 389, `movement_loop` 491, `world_fact` 615) | The seeds gain a place row, a route row and a Go_To, so the suite probes the new keys. No entry is added, because no table is added. |
| Scene runner | `apps/api/scripts/scene-test.ts` (world facts 254–327, deviceActions 406–450, Look_Again seeding 590–600), `scenes/` | Stand-ins for every new repository method; four new scenes. Its `usage` list records each model call's input and output tokens by role. |
| Turn input records | `turn_input_record.timing.inputTokens`, written in `postTurn` | The live before-and-after token measure. |

### Not on main: A World keeps its decisions

`app.world_decision`, `model.decide`, `givenDecisions` and the `decisions` clause of `HONESTY` are not on `origin/main`. They are on `story/a-world-keeps-its-decisions-g1`, `-g2` and `-g3`, with migration `1762100000087_world_decisions.sql`. `story/camera-detections-with-clips--g1` holds `1762100000088_camera_detections_with_clips.sql`. This story needs neither, and they need nothing from it. They sit side by side in one order:

- **The wrap-up:** summarize, then establish (facts and places, one call), then decide, then each Mate's reflection.
- **What a Mate is given:** `facts`, then `places`, then `decisions`, then `recent`. `HONESTY` describes them in the same order. The `places` clause goes directly after the `facts` clause, and the `decisions` clause, when present, follows it.
- **`turnInputsJson`:** fact items, then place items, then decision items, then the observation.

Whichever story merges second resolves the text conflicts in `channel-work.ts`, `channel.ts`, `memory.ts`, `prompts.md`, the isolation manifest and `MIGRATIONS.md` into that order.

**Migration order.** node-pg-migrate refuses to run a migration numbered below one already run, so this story's migration has no fixed number. At build time (group 1) it takes the next number above every migration on `origin/main` and on every open branch (`git ls-tree -r --name-only origin/<branch> packages/postgres/migrations`): `1762100000NNN_a_mate_learns_its_way_around.sql`, 094 or later today. Taken today are 087 (A World keeps its decisions), 088 and 093 (Camera detections with clips, groups 1 and 2) and 090 (PR #155, character continuity views). It deploys after decisions (087), clips (088, 093) and continuity (090), which merge before this story. Wherever this document says "this story's migration", it means that number.

## The database: this story's migration (`1762100000NNN`, numbered at build time)

The header lists each replaced function with the migration its latest form came from. Each replaced function is an exact copy with only `-- changed` lines different. No policy, grant on a table, or table is added. No existing row-level security policy changes: `world_fact`'s insert and update policies cover the new columns, and `body_fact` and `movement_loop` are written only by definer functions, as today.

### `app.world_fact`: places

```sql
ALTER TABLE app.world_fact
  ADD COLUMN kind text NOT NULL DEFAULT 'fact' CHECK (kind IN ('fact', 'place')),
  ADD COLUMN place_name text CHECK (place_name IS NULL OR (char_length(place_name) BETWEEN 1 AND 40 AND place_name = btrim(place_name))),
  ADD CONSTRAINT world_fact_place_named CHECK ((kind = 'place') = (place_name IS NOT NULL));

-- A fact replaces only a fact of its own World and its own kind.
ALTER TABLE app.world_fact ADD CONSTRAINT world_fact_world_kind_id_key UNIQUE (organization_id, environment_id, kind, id);
ALTER TABLE app.world_fact DROP CONSTRAINT world_fact_replaces_same_world_fkey;
ALTER TABLE app.world_fact ADD CONSTRAINT world_fact_replaces_same_kind_fkey
  FOREIGN KEY (organization_id, environment_id, kind, replaces) REFERENCES app.world_fact (organization_id, environment_id, kind, id);

-- One active Place_Fact per Place, whatever its case (Requirement 1.3; the Glossary's Place).
CREATE UNIQUE INDEX world_fact_one_place_per_name ON app.world_fact (organization_id, environment_id, lower(place_name))
  WHERE kind = 'place' AND retired_at IS NULL;
```

Every existing row takes `kind = 'fact'`, so today's World_Facts are all Home_Facts (Glossary). `world_fact_world_id_key` (069) stays as it is.

`app.world_fact_retire_only()` (latest in 069) is replaced. Two changed lines also refuse a change to `kind` or `place_name`.

A Place_Fact's 40-character name matches a Saved_View's (`app.device_view.name`, 1 to 40), so a view can carry a Place's name exactly (Requirement 6.1).

**Down:** delete the `kind = 'place'` rows, which are retired chains that reference only each other because of the kind key. Then restore the 069 trigger and the old `replaces` key, and drop the index, the constraints and the columns.

### `app.body_fact`: routes

```sql
ALTER TABLE app.body_fact
  ADD COLUMN kind text NOT NULL DEFAULT 'fact' CHECK (kind IN ('fact', 'route')),
  -- A route only: the Place its Arrival named, the total distance driven, in the Body's declared unit, and the Action_Records of its moves.
  ADD COLUMN place text CHECK (place IS NULL OR (char_length(place) BETWEEN 1 AND 40 AND place = btrim(place))),
  ADD COLUMN route_distance numeric CHECK (route_distance IS NULL OR route_distance >= 0),
  ADD COLUMN route_unit text CHECK (route_unit IS NULL OR char_length(route_unit) BETWEEN 1 AND 20),
  ADD COLUMN action_record_ids uuid[] CHECK (action_record_ids IS NULL OR cardinality(action_record_ids) BETWEEN 1 AND 50),
  ADD CONSTRAINT body_fact_route_fields CHECK (
    (kind = 'route') = (place IS NOT NULL AND route_distance IS NOT NULL AND route_unit IS NOT NULL AND action_record_ids IS NOT NULL));

ALTER TABLE app.body_fact ADD CONSTRAINT body_fact_world_kind_id_key UNIQUE (organization_id, environment_id, kind, id);
-- 080's replaces key was declared inline, so PostgreSQL named it; it is replaced by one with kind.
ALTER TABLE app.body_fact DROP CONSTRAINT body_fact_organization_id_environment_id_replaces_fkey;
ALTER TABLE app.body_fact ADD CONSTRAINT body_fact_replaces_same_kind_fkey
  FOREIGN KEY (organization_id, environment_id, kind, replaces) REFERENCES app.body_fact (organization_id, environment_id, kind, id);

-- One active route per Place, per Mate and Body (Requirement 4.4).
CREATE UNIQUE INDEX body_fact_one_route_per_place ON app.body_fact (mate_id, provider_id, lower(place))
  WHERE kind = 'route' AND retired_at IS NULL;
```

A route keeps every Body_Fact rule of A Mate learns its own Body (Requirement 4.3):

- It is kept per Mate and per Body.
- Its words are 1 to 300 characters.
- It cites 1 to 8 Observations, here exactly the Look_Again picture, received within 24 hours.
- It is retired once, never deleted or edited, with today's reasons: `replaced` for a new route at the same Place and `limit` past the cap. The owner removes it as `removed` through the unchanged `app.remove_body_fact`.

Its `capability_name` is `local.action.bounded-movement-sequence` (`BOUNDED_MOVEMENT_CAPABILITY`). `action_record_ids` cannot carry a foreign key on its elements, so `app.record_arrival` checks each one, as `learn_body_fact` checks `observation_ids`. The upper bound of 50 is the largest Move_Budget (083).

`app.learn_body_fact(uuid, uuid, text, text, uuid[], uuid)` (latest in 080) is replaced. Only three lines change:

- the duplicate check gains `AND f.kind = 'fact'`;
- the `replaced` check gains `AND f.kind = 'fact'`, so a Mate can never replace a route with its own words;
- the cap subquery gains `AND kept.kind = 'fact'`, so the 8 per capability count only the Mate's own facts and a new fact never retires a route (Requirement 4.5).

Its insert takes the default kind.

**Down:** in this order, the reverse of Up:

1. drop the `movement_loop` Go_To columns, whose held-route key points at routes;
2. delete the `kind = 'route'` rows;
3. restore the 080 function, drop `body_fact_replaces_same_kind_fkey` and re-add `body_fact_organization_id_environment_id_replaces_fkey` as 080 declared it;
4. drop the index, the constraints and the columns;
5. undo `world_fact`.

### `app.movement_loop`: Go_To

```sql
ALTER TABLE app.movement_loop
  -- The Place this loop is going to, set once by app.start_go_to; null for an ordinary loop.
  ADD COLUMN go_to_place text CHECK (go_to_place IS NULL OR (char_length(go_to_place) BETWEEN 1 AND 40 AND go_to_place = btrim(go_to_place))),
  -- The loop's sequence number when the Go_To began.
  ADD COLUMN go_to_first_sequence integer CHECK (go_to_first_sequence IS NULL OR go_to_first_sequence >= 1),
  -- The route the Mate held to that Place when the Go_To began, cited or not (Requirement 8.1).
  ADD COLUMN go_to_held_route_id uuid,
  -- The Arrival at that Place: when, the picture, and the loop's sequence number whose Look_Again showed it.
  ADD COLUMN go_to_arrived_at timestamptz,
  ADD COLUMN go_to_arrival_observation_id uuid,
  ADD COLUMN go_to_arrival_sequence integer,
  ADD CONSTRAINT movement_loop_go_to_started CHECK ((go_to_place IS NULL) = (go_to_first_sequence IS NULL)),
  ADD CONSTRAINT movement_loop_go_to_held CHECK (go_to_held_route_id IS NULL OR go_to_place IS NOT NULL),
  ADD CONSTRAINT movement_loop_go_to_arrival CHECK (
    (go_to_arrived_at IS NULL) = (go_to_arrival_observation_id IS NULL)
    AND (go_to_arrived_at IS NULL) = (go_to_arrival_sequence IS NULL)
    AND (go_to_arrived_at IS NULL OR go_to_place IS NOT NULL)),
  ADD CONSTRAINT movement_loop_held_route_same_world_fkey
    FOREIGN KEY (organization_id, environment_id, go_to_held_route_id) REFERENCES app.body_fact (organization_id, environment_id, id),
  ADD CONSTRAINT movement_loop_arrival_same_world_fkey
    FOREIGN KEY (organization_id, environment_id, go_to_arrival_observation_id) REFERENCES app.observation (organization_id, environment_id, id);
```

Requirement 8.1 is read from the loop; nothing else is stored:

| Requirement 8.1 | Read as |
|---|---|
| The Place asked for | `go_to_place` |
| Whether the Mate held a route to it | `go_to_held_route_id IS NOT NULL` |
| Whether it cited that route (kept apart from held) | Any bounded movement `action_record` of the loop whose `move_grounds @> jsonb_build_array(jsonb_build_object('id', go_to_held_route_id::text))` |
| Sequences used | `go_to_arrival_sequence - go_to_first_sequence + 1` when it arrived, else `used - go_to_first_sequence + 1` |
| Whether it arrived | `go_to_arrived_at IS NOT NULL` |

The loop's own `ended_at` and `end_reason` say when and how the Go_To ended. They are set by every existing close path: `end_movement_loop`, `stop_movement_loop`, `close_returned_movement_loop` (`returned`), and `propose_device_action` (`idle_timeout`, `not_completed`, `ended_by_mate`). Only `app.start_go_to` writes `go_to_place`, `go_to_first_sequence` and `go_to_held_route_id`, and only `app.record_arrival` writes the arrival columns, from a Look_Again picture (Requirement 5.5). Both are definer functions; the runtime role has no update on the table.

**Down:** drop the constraints and columns.

### `app.start_go_to(target_environment_id uuid, going_mate_id uuid, target_action_id uuid, place text) RETURNS boolean`

This function is a definer, revoked from PUBLIC and granted to the runtime role. Only the character agent calls it, under `character_write`, in the same transaction as the Mate's movement proposal.

1. **The action.** It must be this Mate's own `bounded-movement-sequence` proposal in this World, made just now (`created_at = now()`, as `mark_for_itself` checks), with a `movement_loop_id`. Otherwise it raises `42501`.
2. **Trim the name.** Trim `place`, refuse it when it is not 1 to 40 characters, and lock the loop.
3. **One Go_To per loop.** When `go_to_place` is already set, return false and change nothing.
4. **Record the Go_To.** Otherwise set `go_to_place`. Set `go_to_first_sequence` from the action's `command->'loop'->>'sequence'`. Set `go_to_held_route_id` to the Mate's active route for that Place on this Body (`kind = 'route'`, `lower(place) = lower(given)`), or null. Return true.

### `app.record_arrival(target_environment_id uuid, arriving_mate_id uuid, look_again uuid, place text, words text, distance numeric, unit text, moves uuid[]) RETURNS jsonb`

This function is a definer, revoked from PUBLIC and granted to the runtime role, called by the character agent under `character_write`. It returns `{ "route": "new" | "replaced" | "kept", "routeFactId": uuid | null, "goToArrived": boolean }`. A refusal raises with a plain reason, which the Mate is told.

1. **The Body.** The Mate is embodied in a live device that has `local.action.bounded-movement-sequence` (`FOR UPDATE` on the embodiment, as `learn_body_fact` does).
2. **The picture.** `look_again` is an Observation of that Body in this World, received in the last 24 hours, with at least one media id (`jsonb_array_length(media_ids) > 0`). A Look_Again whose picture could not be taken is refused: `there is no picture to say where you are` (Requirements 4.1, 5.5).
3. **Its move.** The action whose Look_Again it is: `action_record.look_again_observation_id = look_again`, the same Body and Mate, a `movement_loop_id`, and `command->>'action' = 'bounded-movement-sequence'`. Call its loop L. L may already be ended, because `settleLookAgain` closes a loop whose last sequence did not complete before the Mate's turn.
4. **Started at Home** (Requirement 4.1). The first bounded movement sequence of L, by `created_at`, has `jsonb_typeof(device_response->'sequenceExecutionResult'->'undock') = 'array'`, because the board undocked it from its Home Base. Otherwise it raises `this outing did not start at Home`.
5. **The moves.** `moves` must equal, in order, the ids of L's bounded movement sequences that were created no later than the Look_Again's action, finished, and hold a `sequenceExecutionResult`. So the route holds exactly the outing's measured moves from Home to that Look_Again (Requirements 4.2, 4.3).
6. **The values.** `place` is 1 to 40 characters after trimming. `words` is 1 to 300 characters. `distance >= 0`. `unit` is 1 to 20 characters.
7. **The route** (Requirement 4.4). Look for the Mate's active route for this Place on this Body.
   - None: insert one (`kind 'route'`, `capability_name` the bounded movement capability, `fact = words`, `observation_ids = {look_again}`, `place`, `route_distance`, `route_unit`, `action_record_ids = moves`).
   - One, R, that this Arrival beats: retire R as `replaced` and insert the new route with `replaces = R.id`. The new route beats R only when `distance < R.route_distance`, or when R was followed in a Go_To that did not arrive (Requirement 4.4 allows nothing else). Distances are compared as stored; a unit that differs from R's is not a reason to replace it. That means a loop other than L, of this Mate and Body, has ended, has `lower(go_to_place) = lower(place)` and `go_to_arrived_at IS NULL`, and holds a sequence whose `move_grounds` cites `R.id`. L is excluded by id, so the Go_To that is arriving now never counts as failed.
   - Otherwise keep R, insert nothing, and return `"kept"`.
8. **The cap.** After an insert, retire as `limit` the Mate's active routes on this Body beyond `10` (Places_Max). It orders by `created_at DESC, id DESC`, skips the first 10, and never retires the new row (`AND kept.id <> new_id`). The oldest go first, and the route just written is never retired. Only `kind = 'route'` rows are touched (Requirement 4.5).
9. **The Go_To** (Requirement 8.1). When `lower(L.go_to_place) = lower(place)` and `L.go_to_arrived_at IS NULL`, set `go_to_arrived_at = now()`, `go_to_arrival_observation_id = look_again`, and `go_to_arrival_sequence` from the Look_Again action's `command->'loop'->>'sequence'`. This happens whether the route was new, replaced or kept.

`packages/postgres/MIGRATIONS.md` gets one entry in the same commit.

## The repository

### `ChannelRepository` (`packages/postgres/src/channel-repository.ts`)

- **`worldFacts`:** reads only `kind = 'fact'`. Its chain query needs no change, because a fact's `replaces` can only be a fact.
- **`replaceWorldFact`, `retireWorldFact`, `#makeRoom`:** gain `AND kind = 'fact'`. `WORLD_FACTS_MAX` (40) counts Home_Facts only. A Home lane change can never touch a Place_Fact (Requirement 2.3).
- **`WorldPlace`:** `WorldFact & Readonly<{ name: string }>`.
- **`worldPlaces(environmentId)`:** the active `kind = 'place'` rows with their chains, by the same query as `worldFacts`.
- **`NewWorldPlace`:** `Readonly<{ name: string; statement: string; sources: readonly unknown[]; importance?: number; replaces?: string }>`.
- **`keepWorldPlace(environmentId, place): Promise<PlaceKept>`:** takes the same advisory lock as facts (`world_fact:` + World), so both lanes and their caps hold under concurrent wrap-ups. Then:
  1. A `replaces` that is not an active place of this World returns `{ kept: false, why: "gone" }`.
  2. An add with no `replaces` whose name matches an active place, ignoring case, becomes a replace of that place (Requirement 1.3).
  3. A name that matches an active place other than the one replaced returns `{ kept: false, why: "name_taken" }`.
  4. A replace retires the old row as `Replaced by a newer state.` and inserts the new one with `changes + 1` and the old `first_at`, as `replaceWorldFact` does.
  5. A new place, with `WORLD_PLACES_MAX` (10) already active, first retires the place of lowest `importance`, then oldest `established_at`, then lowest id, as `Made room for a newer place.` (Requirement 2.2: by Fact_Importance). The new row is inserted after the room is made, so it is never the one retired. `keepWorldPlace` also takes `protect: readonly string[]`, the ids already kept in the same wrap-up, so a place added earlier in that wrap-up is never retired to make room for a later one.
  6. It returns `{ kept: true, id, replaced: string | null, madeRoom: readonly string[] }`.
- **`retireWorldPlace(environmentId, placeId, reason)`:** like `retireWorldFact`, with `kind = 'place'`.
- **`crew`:** `#knowledge` and `#withFactCounts` gain `AND f.kind = 'fact'`. `body.routes` is new: `#routes` reads the Mate's active `kind = 'route'` rows on this Body, newest first, at most `ROUTES_HELD_MAX` (10), as `RouteKnowledge = Readonly<{ id; place; words; distance; unit; at }>`.

`WORLD_PLACES_MAX` and `ROUTES_HELD_MAX` are exported. The postgres package does not import the application package, so `PLACES_MAX` in `packages/application/src/memory.ts` is a second copy, as `FACT_HISTORY_GIVEN` is today. Unlike that copy, a new test in `packages/postgres` checks (the application package is already one of its dev dependencies, and tests such as `movement-loop.integration.test.ts` import it) the copies are equal, and an integration test checks the literal 10 in `app.record_arrival`.

### `DeviceActionRepository` (`packages/postgres/src/device-action-repository.ts`)

- **`outingOf(environmentId, lookAgainObservationId): Promise<Outing | null>`:** the loop of the action whose Look_Again this is, open or ended. `Outing = Readonly<{ loopId; mateId; providerId; goToPlace: string | null; startedAtHome: boolean; sequences: readonly Readonly<{ id; finished; response }>[] }>`. `sequences` holds the loop's bounded movement sequences up to and including the Look_Again's action, oldest first. `startedAtHome` follows the rule of `record_arrival` step 4. It is scoped by Organization and World.
- **`startGoTo(environmentId, mateId, actionId, place): Promise<boolean>`:** calls `app.start_go_to`.
- **`recordArrival(environmentId, arrival): Promise<ArrivalRecorded>`:** calls `app.record_arrival`. It refuses ids that are not uuids before calling, as `learnBodyFact` does.
- **`goTos(environmentId, providerId, limit)`:** the Body's Go_Tos, newest first, with the fields of the Requirement 8.1 table and `endedAt` and `endReason`, for tests, scenes and the loop card.
- **`latestLoop`:** gains `goTo: Readonly<{ place; heldRoute: boolean; citedRoute: boolean; sequences; arrived }> | null`.
- **`bodyFacts`:** gains `kind`, `place`, `distance` and `unit`.
- **`savedViews`:** gains `id`.

Every new method starts with `this.#assertScope(environmentId)`.

### World repository and device page

`world-repository.ts`'s `body_facts` object gains `'kind', f.kind, 'place', f.place`, and its `DeviceBodyFact` type (line 246) and `bodyFactsOf` parser (line 97) gain `kind` and `place`. `BodyFactView` gains `kind: "fact" | "route"` and `place: string | null` in both places it is declared: `apps/api/src/animates-world.ts` (line 220) and `apps/mission-control/src/Platform.tsx` (line 607). In `BodyKnowledge.tsx` a route's label is `Route to <place>`, followed by its moves (the fact's words), when it was learned, and the cited Look_Again picture. Its Remove button is today's, calling the same `DELETE /devices/:id/body-facts/:factId` (Requirement 7.1).

### Stand-ins

Each new or changed repository method is implemented, in the group that adds it, in:

- the scene runner (`apps/api/scripts/scene-test.ts`), keeping the lanes and rules above in memory;
- the fakes of `apps/api/src/channel-work.test.ts`.

Nothing is left for a later group.

## The model

### Constants

| Name | Value | Where | Requirement |
|---|---|---|---|
| `PLACES_ADDED_MAX` (Places_Added) | 3 | `channel.ts`, beside `FACTS_ADDED_MAX` | 1.5 |
| `PLACES_MAX` (Places_Max) | 10 | `memory.ts`; equal to `WORLD_PLACES_MAX` and `ROUTES_HELD_MAX` in the repository, and to the 10 in `app.record_arrival` | 2.1, 4.4 |
| `PLACES_GIVEN_MAX` (Places_Given) | 10 | `memory.ts` | 3.1 |
| `PLACE_HISTORY_GIVEN` | 1 | `memory.ts` | 3.1 |
| `PLACE_NAME_MAX` | 40 | `channel.ts` | 1.3, 6.1 |
| `PLACE_STILLS_GIVEN` | 2 | `memory.ts` | 1.2 |

Places_Given equals Places_Max, so every Mate is given every place the World holds. A Go_To can then always look for a place it was asked about (Requirement 5.4), and the order of Requirement 3.1 never hides one. Only one earlier state is given with each place, to keep the block small. The fields are still a Given_Fact's.

### Places given to every Mate

`GivenPlace = GivenFact & Readonly<{ name: string }>`. That is a Given_Fact's fields, plus the Place's name, which the Mate uses for `arrival` and `destination`.

**`givenPlaces(places, clock)`** (`memory.ts`) sorts by importance (highest first), then the latest `establishedAt`, then id. It takes `PLACES_GIVEN_MAX`, with at most `PLACE_HISTORY_GIVEN` earlier states each, every time in the World's clock. It is `givenFacts`' code with the place's name added.

**`MateTurnInput.places?` and `ThoughtInput.places?`** come directly after `facts`. They are absent when the World holds no place. `loadScene` reads `worldPlaces` beside `worldFacts` and passes `givenPlaces(...)`. `speakInput` and `thoughtInput` pass `scene.places`. `facts` is still `givenFacts` over Home_Facts alone, so a Mate's Home_Facts are exactly what they were (Requirement 3.2). `turnInputsJson` adds `{ kind: "place", name, text }` after the fact items.

**`HONESTY`.** After the `facts` clause's closing `Take them as settled, though you may disagree about what they mean)`, insert, word for word:

```text
, places (what the World has settled about its space: each has name, the place's name, and the same fields as a fact. A size or distance in a place is an estimate. Your own Body as given now outranks them)
```

On `origin/main` that clause reads `... what they mean), places (...) and recent (the latest lines)`. With A World keeps its decisions it reads `... what they mean), places (...), decisions (...) and recent (the latest lines)`. `prompts.md` changes in the same commit (Requirement 3.3).

**`NAMING_VIEWS`.** Append, word for word: `When places names the place a picture shows, use that place's name.` (Requirement 6.1. The Saved_View rules do not change: 6.2.)

### The places lane in the establish step

There is no new call. `EstablishInput` gains the following fields, all optional, so every existing caller and test builds unchanged: `channel.test.ts` lines 325 and 340 (`toEqual({ add: [], retire: [] })`) and the `input()` helper in `world-facts.property.test.ts`. The wrap-up always passes them, and an absent one reads as empty:

```ts
/** The World's active places, by id (Requirement 1). */
places?: readonly Readonly<{ id: string; name: string; statement: string; importance: number }>[];
/** The most places the World keeps (Places_Max). */
placesMax?: number;
/** Every live Saved_View in the World, by id and name: names a place may rest on and should match. */
views?: readonly Readonly<{ id: string; name: string }>[];
/** The Exchange's Arrival lines: a Mate said its Look_Again picture shows it reached this place. */
arrivals?: readonly Readonly<{ line: string; place: string }>[];
/** At most PLACE_STILLS_GIVEN pictures the Exchange's lines shared, each with its reading's id. */
stills?: readonly Readonly<{ id: string; image: Uint8Array }>[];
```

`Established` gains the following. It is optional, so the existing `establish` fakes in `channel-work.test.ts` stay as they are. The wrap-up reads a missing `places` as two empty lists; `validateEstablished` always returns it.

```ts
places?: Readonly<{
  add: readonly Readonly<{ name: string; statement: string; replaces: string; importance: number; sources: readonly SourceClaim[] }>[];
  retire: readonly Readonly<{ id: string; reason: string; sources: readonly SourceClaim[] }>[];
}>;
```

**`establishSchema(input)`** takes `facts`, `places`, `views` and `arrivals`. Its `required` becomes `["add", "retire", "places"]`, and it gains a `places` object (`additionalProperties: false`, required `add` and `retire`):

- `add.items.name` is a string with the description "The place's one name, at most 40 characters".
- `add.items.replaces` is an enum of `""` and the held place ids.
- `retire.items.id` is an enum of the held place ids, or `maxItems: 0` when none are held.
- Place sources use `PLACE_SOURCE_CLAIMS_SCHEMA`, whose `kind` enum is `sensed`, `told_by_member`, `told_by_mate` and `saved_view`. The facts lane keeps `SOURCE_CLAIMS_SCHEMA`.

**`validateEstablished`** keeps the two lanes apart:

- `add` and `retire` work as today, capped at `FACTS_ADDED_MAX`.
- `places.add` is capped at `PLACES_ADDED_MAX` on its own, so neither lane counts against the other (Requirement 1.5).
- A place add with an empty name, or a name over 40 characters after trimming, is dropped with a rescue.
- A place add's statement is clamped to 300 characters.
- A place `replaces` or `retire` id that is not a held place is dropped with a rescue.
- A place add with no `replaces` whose name matches a held place, ignoring case, gets that place's id as `replaces` (Requirement 1.3).
- Two adds in one answer with the same name keep the first.
- Importance is 1 to 5, else 3, as for facts.
- Place sources are parsed by `placeClaims`, which also accepts `saved_view`. `claims()` is unchanged, so the facts lane never takes `saved_view`.

**`shortEstablish`** shortens place ids (`p`) and view ids (`v`). Arrival line ids reuse the `l` ids of `lines`, and each still's id reuses its reading's `r` id, from the same `ShortIds`, so a place that cites a picture cites the id it was shown with. `shortEstablish` JSON-stringifies its input (`short-ids.ts` lines 93–104), so the still bytes are taken out first: `shown` carries only `stills: [{ id }]`, and `BedrockChannelModel.establish` sends each still's bytes as an image block after the JSON. It maps `places.add[].replaces`, `places.retire[].id` and every place source id back.

**`BedrockChannelModel.establish`**'s output limit rises from 1,000 to 1,600 tokens. That is room for three facts and three places, each with sources. It is a limit, not tokens spent.

**`ESTABLISH_SYSTEM`.** Today's text is unchanged. Append, word for word, as a new paragraph:

```text
You also keep the World's places, in a lane of their own: places holds each held place with its id, name, statement and importance, and placesMax is the most the World keeps. A place is one named part of the World's space. Its statement says, in one or two plain sentences with no time or date, what is in it, how it connects to the places around it, and which saved views show it; give any size or distance only as an estimate, such as about or roughly. The pictures that follow the data, each after its reading's id, are given for places: read what a place holds from the picture itself, never from a line's words about it. A fact still rests only on what its rules above allow. A place rests only on what the Mates were given: a picture or reading a line cited (kind sensed), a line a member spoke (kind told_by_member), a line in arrivals, where a Mate said its picture shows it reached a place (kind told_by_mate), or a saved view's name in views (kind saved_view). Never rest a place on a device's own setup, such as where it was put or its address. Each place has exactly one name: use the name the Mates and members already use, such as a saved view's name, and keep two names for one space as one place. Add a place when the exchange shows a part of the space that no held place names; an arrival at a place that no held place names is evidence for one. When it shows something new about a held place, add the place again with the held place's id as replaces. When places is full, first merge any two held places that are one space: add the merged place replacing one, and retire the other, saying it was merged; otherwise the least important place makes room. Retire a place only when the exchange shows it was wrong or is gone. A member's words about the space outrank what a reading seemed to show. Add or replace at most three places. A place never replaces or retires a fact, and a fact never replaces or retires a place. Most exchanges change no place; then return empty lists.
```

The text names no kind of World, room or device (Requirement 1.1). Every size and distance in a Place_Fact is worded as an estimate, because the step is never given a Route_Fact's measurement (Requirement 1.4). Merging first and then retiring the least important (Requirement 2.2) is shared: the model merges, and `keepWorldPlace` retires by Fact_Importance when a new place would go over Places_Max. A member's words outrank a reading (Requirement 1.6), as they do for facts.

### Place evidence (Requirement 1.2)

**`checkPlaceSources(claims, exchange, allowed)`** (`memory.ts`) takes `allowed: { arrivalLines: ReadonlySet<string>; views: ReadonlyMap<string, string>; stills: ReadonlySet<string> }` and keeps only:

- `told_by_member`, by `checkSources`, as `checkFactSources` does;
- `sensed`, by `checkSources`, only for a reading whose still was given (`stills`);
- `told_by_mate` for a line id in `arrivalLines` only. No other Mate line is ever a place's source;
- `saved_view` for a view id in `views`, stored as `{ kind: "saved_view", viewId, name }`. The `Source` union in `memory.ts` (line 11) gains this kind. Every place that switches on a Source kind (`labelAccount`, `checkSources`) leaves it out, so a memory or a fact can never hold one.

Nothing else is kept. A place with no source left is not kept.

The wrap-up never gives the step a device's placement, address or setup.

**Pictures.** A picture reading's summary says nothing of what it shows. The board's Look_Again summary is "Moved … mm and turned … degrees; …" (`packages/device-agent/movement_loop.py` `look_again_fact`: "What the picture shows is the Mate's to say"). A picture taken when asked is "A picture taken when asked." (`animates_agent.py`). The only words about a picture's content are a Mate's picture note, which is an interpretation. A place that cited a reading as `sensed` while resting on those words would turn Mate words into evidence. So the step is given the pictures themselves.

`stills` holds at most `PLACE_STILLS_GIVEN` (2), newest first:

1. the Look_Again picture each Arrival line cites;
2. then the picture each line showed (a line with `mediaIds`).

The wrap-up reads each through `channel.stillKey` and `dependencies.stills.read`, as a turn does, and leaves out any it cannot read. `BedrockChannelModel.establish` sends them after the JSON, each as a text block `picture <short id>` followed by its image block, the way `speak` sends a sensed picture. A place may cite as `sensed` only a reading whose still was given; `checkPlaceSources` takes the given still ids for this. A picture note is never a place's source. A picture the step was not given can still reach a place through a member's words or an Arrival line about it.

### The wrap-up (`apps/api/src/channel-work.ts`, `wrap_up`)

The establish block keeps its gate (`readings.length > 0 || a member spoke`). An Arrival line always cites its Look_Again picture, so an exchange with an Arrival passes the gate. Inside the block:

1. **Read.** Read `worldFacts` (Home_Facts), `worldPlaces` and `deviceActions.savedViews` in one transaction.
2. **Find the Arrival lines.** `arrivals` are the `said` lines from a Mate whose `request.arrival` is an Arrival mark (`arrivalMark(request)`, below).
3. **Read the stills** described under Pictures.
4. **Call `model.establish`.** Pass `places`, `placesMax: PLACES_MAX`, `views`, `arrivals` and `stills`.
5. **Facts.** The facts lane runs exactly as today, with `established.add` and `established.retire`.
6. **Places.** Treat a missing `places` as empty. Run `checkPlaceSources` on each place add and retire. Apply in one transaction: retires first (`retireWorldPlace`), then adds (`keepWorldPlace`, protecting the ids already kept), so a merge that retires one name and reuses it fits. A `{ kept: false }` is logged, with the place's name only, and counts one rescue.
7. **Errors.** A failure anywhere in the block is caught and logged, as today, and costs the Mates their reflections nothing.

### Arrivals (Requirements 4.1, 4.2)

**`MateTurnInput.mate.movement.arrivable?: true`** is set by `movementFor(repositories, environmentId, mate, sensed)` when `sensed` is the Mate's own Body's Look_Again, it carries a picture (`mediaIds` not empty), and `outingOf(...).startedAtHome`. It is read from the Look_Again's action, not from `openLoop` or `bodyState`, so it holds when `settleLookAgain` has already closed the loop. The two callers of `movementFor` (the perceive handler, `channel-work.ts` line 698, and `mate_turn`, line 1203) pass the scene's observation.

**`MateTurn.arrival?: Readonly<{ place: string; picture: string }>`.**

**`mateTurnSchema`** offers a top-level `arrival` only when `movement.arrivable === true` and `input.sensed.image` is present. It works the same on a `mustMove` turn, which is exactly the Look_Again turn, because `arrival` is a top-level property and `mustMove` only narrows `propose.action`:

```ts
arrival: {
  type: "object",
  additionalProperties: false,
  required: ["place", "picture"],
  description: "Only when the picture you were just given shows you have reached a named place: that place. Omit otherwise.",
  properties: {
    place: { type: "string", description: "The place's name, as places names it, or a new name for a place no place names; at most 40 characters." },
    picture: { type: "string", enum: [input.sensed.id], description: "The id of the picture that shows it." },
  },
}
```

**`validateMateTurn`** keeps `arrival` only when all of these hold. Otherwise it drops it with a rescue:

- `movement.arrivable === true`;
- `input.sensed.image` is present and `picture === input.sensed.id`, because only a picture says where the Body is;
- `say !== null`, because an Arrival is something a Mate says, and its line is the wrap-up's evidence;
- `place`, trimmed, is 1 to 40 characters.

**`MATE_SYSTEM_MOVING`.** Append to the end, after `A Director's request to move is a pointer; you may decline.`, word for word:

```text
 After a move from your home, if the picture you were just given shows you have reached a named place, say so, and give that place's name, as places names it, and the picture's id in arrival: only a picture says where you are, never a distance driven. Your device then keeps the way it measured as a route to that place.
```

**`postTurn`:**

- **The line.** When `turn.arrival` is present, the Channel line is posted with `request.arrival = { place, picture }`, merged with the request it already carries. That is the Arrival mark. `arrivalMark(request)` in `packages/application/src/routes.ts` reads it back; the wrap-up uses that reader.
- **The route.** After `learnAndName`, and before the `turn.search` block (which returns early) and the proposal (an `endLoop` in the same turn closes the loop), `keepRoute(job, as, mate, turn.arrival, movement)` runs in its own transactions:
  1. `outingOf(environmentId, arrival.picture)`.
  2. `routeFromOuting(outing.sequences, { straight: movement.steps?.straight?.unit, turn: movement.steps?.turn?.unit })`.
  3. `recordArrival(...)` with the result.
- **Refusals.** A refusal, from `routeFromOuting` or from the database, reaches the Mate alone in one private result Perception, as `learnAndName` tells its refusals: "The way here wasn't kept as a route. <reason>". A route that was kept, not replaced, tells it nothing. Its words, view and proposal are never lost to a refused route.

### `routeFromOuting` (`packages/application/src/routes.ts`, pure)

```ts
export type RouteMeasured = Readonly<{ words: string; distance: number; unit: string; actionIds: readonly string[] }>;
export function routeFromOuting(
  sequences: readonly Readonly<{ id: string; finished: boolean; response: Readonly<Record<string, unknown>> | null }>[],
  units: Readonly<{ straight?: string; turn?: string }>,
): RouteMeasured | Readonly<{ refused: string }>;
```

It refuses in these cases, each with a reason the Mate is told:

- the first sequence's result has no `undock` array: "this outing did not start at home";
- the declared units are unknown: "your Body's units are not known";
- any measured sequence has `stepMeasurementsTrimmed`, so its steps were not all reported: "not every step of the way was measured";
- a measurement's unit is not the declared one: "a move was measured in another unit";
- nothing was measured;
- the words come to more than 300 characters: "the way here was too long to keep as a route".

The measured sequences are those finished with a `sequenceExecutionResult`. `actionIds` are their ids, in order, as `record_arrival` step 5 requires.

**Moves, in order.** First the `undock` measurements, then each sequence's `stepMeasurements` by `position`, partial steps included, because they were measured. Each measurement is a turn, then a drive, as the board applies them. A turn under 1 degree and a drive under 1 unit are left out. Consecutive drives the same way, and consecutive turns the same way, are added together. Values are rounded to whole units.

**Words.** For example: `From home: undocks, then forward 1200 mm, left 90 degrees, forward 450 mm. 1850 mm driven in all.` The undock is one word, because the board does it by itself and the Mate never plans it. The total distance is the sum of the absolute drives, undock included, in the declared unit. It is the number Requirement 4.4 compares, and every route of one Body includes the same undock, so routes compare fairly.

### Routes given to the moving Mate (Requirement 5.1)

**`MateTurnInput.mate.routes?: readonly RouteEntry[]`**, where `RouteEntry = Readonly<{ id: string; place: string; moves: string; ago: string }>`. It sits beside `bodyKnowledge`, and the same `mate` reaches the Thought and the line. `mateSide` sets it only when `movement !== undefined` and `body.routes` is not empty, so no other Mate is given a route. It is not counted in the 24 Body_Facts, which are read separately.

Every active route is given, newest first. `ROUTES_HELD_MAX` (10, Places_Max) bounds them, so there is no separate Routes_Given cap and no route is ever left out of what the Mate is given (Requirement 5.1).

`turnInputsJson` adds `{ kind: "route", place, text }` for the moving Mate.

### Going to a place (Requirements 5.2 to 5.5)

**`MateTurn.propose.destination?: string`.**

- **The schema.** `MATE_TURN_SCHEMA_BASE.properties.propose.properties` gains `destination: { type: "string", description: "Only for a move toward a named place you were asked to go to or chose to go to: its name, as places names it, at most 40 characters. Omit otherwise." }`. `mateTurnSchema` keeps it on a `mustMove` turn too, because it spreads `proposeProperties` in both cases.
- **The validator.** `movementProposal` keeps `destination` only on a sequence proposal, not on `endLoop`, trimmed and clamped to 40 characters, and drops it when empty.

**Move_Grounds.** `givenIds(input)` gains `input.mate.routes`' ids when the Mate moves, so `propose.grounds`' enum (`idsOnly(givenIds(input), ...)`) and `movementProposal`'s check accept a route's id. `groundLabels` gains the routes, labelled `route to <place>: <moves>` within 120 characters, so `action_record.move_grounds` stores the route id and its label. A route is cited as Move_Grounds, literally as Requirement 5.2 says, and no separate field is added.

**`postTurn`.** After `proposeBoundedMovement` stores a sequence proposal that has a `destination`, its outcome `{ stored: true, actionId }` (`packages/application/src/bounded-movement-service.ts` line 62) gives the action id. `deviceActions.startGoTo(environmentId, mate.id, actionId, destination)` runs inside the same `runner.run` transaction. The proposal and its Go_To are kept or refused together.

Nothing about the move changes (Requirement 5.3). It is still an Ordered_Bounded_Sequence: proposed, checked by Bounded Movement, approved and budgeted by `propose_device_action`, guarded by the board, and sent home by Safe Return Home. The route is words in the Mate's input, and the Mate plans each sequence from them and from its picture.

**`MATE_SYSTEM_MOVING`.** Insert, word for word, before the arrival sentence above:

```text
 Going to a place: when you set off for a named place, because you were asked or chose to, give its name in propose.destination with each move. routes holds the ways your device measured from its home to places, one for each: when it holds one to that place, put its id in propose.grounds and plan your moves from its moves, checking every picture against it and changing course when the picture shows the way differs. With no route, search for it as for anything else, using what places says about it.
```

The same sentences are copied into `prompts.md` in the same commit.

### The loop card (Requirement 8.1, for the live check)

`MovementLoopView` (`apps/api/src/movement-capability.ts`) gains `goTo: Readonly<{ place; heldRoute; citedRoute; sequences; arrived }> | null`, from `latestLoop`. The World page's existing loop card shows one line. For example: "Going to the hall: arrived after 2 moves, following its route", or "Going to the hall: did not arrive (it waited too long for the next move, so it went home)". It is not a new screen.

## Cost

### Model calls

There are no new calls, per Exchange or per Mate turn. Places ride on the existing establish call. Arrivals, routes and Go_Tos are written by code.

### Tokens

These are estimates. Group 10 replaces them with measurements.

| Where | Added | When |
|---|---|---|
| Every Thought and every line, every Mate | `places` block: about 170 to 190 tokens per place with its earlier state (a statement of up to 300 characters, name, importance, since, changes, first, and one `before`); about 100 without one. That is 0 with no place, about 1,100 for 6 places, and at most about 1,900 for 10. | Once the World holds places |
| Every Thought and every line, every Mate | `HONESTY` clause: about 50 tokens | Always |
| A camera Mate's Thought and line | `NAMING_VIEWS` sentence: about 15 tokens | A Body that names views |
| The moving Mate's Thought and line | `routes` block: about 100 tokens per route (300 characters), every route, at most 10, so at most about 1,000 | Once it holds routes |
| The moving Mate's line | `MATE_SYSTEM_MOVING` sentences: about 170 tokens. `arrival` in the response format: about 60 tokens. | Always / on a Look_Again from Home |
| Every Mate's line | `propose.destination` in `MATE_TURN_SCHEMA_BASE`: about 30 tokens, because the base response format reaches every Mate that may propose, not only the moving one | Always |
| The establish call, once per wrap-up that passes its gate | System text about 450 tokens; places about 60 each, at most 600; views about 10 each; arrivals about 15 each. Output usually about 15 more (two empty lists). The output limit rises from 1,000 to 1,600. | Every such wrap-up |
| The establish call | At most 2 stills. Each is roughly 260 to 1,100 image tokens, depending on its size and the model's media resolution, so at most about 2,200. | A wrap-up whose lines shared a picture or made an Arrival |

A Perception that wakes N Mates runs N Thoughts and at most one line, so the places block costs up to (N + 1) times its size. With 6 Mates and 6 places, that is about 7,700 input tokens per Perception. In the worst case, 6 Mates and 10 places with history, it is about 7 × 1,800, so roughly 12,000 input tokens per Perception, plus up to 2,000 for the moving Mate's routes. That is the largest cost of this story, and it is what the measurement must confirm.

### Database work

| Read or write | When |
|---|---|
| `worldPlaces` | Each `loadScene` and each wrap-up's establish |
| `savedViews` | Each wrap-up's establish |
| `#routes` | For each embodied Mate in `crew` |
| `outingOf` | Each Look_Again turn of a moving Mate |
| `record_arrival` | Each Arrival |
| `start_go_to` | Each move with a destination |

Each is one indexed query or call.

### Before and after

Group 10 measures. It is not assumed.

1. **Scenes.** On `origin/main` (before) and on the story branch (after), run the same Demo_Set scenes. From the scene runner's `usage` (`apps/api/scripts/scene-test.ts`: model, role, input and output tokens per call), report the mean input tokens of a Thought, of a line and of an establish call, and each scene's cost (`costLine`). The three Demo_Set runs of Requirement 8.3 are the "after". Run the "before" three times too, so the two are compared over the same number of runs. Also run the four new scenes, after only.
2. **Place load.** The Demo_Set scenes start with no places, so they miss the largest cost. On the branch, run one Demo_Set scene twice: once with no places and once seeded with 10 Place_Facts (group 9's seeding). Report the same means.
3. **Live.** For the 24 hours before deploy and the 24 hours after, take the mean `timing.inputTokens` of the Mates' lines from `read_turn_facts` (it returns each line's `timing`, `apps/api/src/mcp/read-tools.ts` line 303) over the grounding sample's lines. Take the day's input tokens by actor and Mate from `read_spend` (`app.agent_read_spend`).

Both go in the table at the end of this document.

## Error handling

- **A wrap-up place change that is refused** (`gone`, `name_taken`) is logged with the place's name only and counted as a rescue. The other places and facts are still applied.
- **A place lane failure** is caught with the facts lane's `try`. It never costs the Mates their reflections.
- **A refused Arrival route**, refused by `routeFromOuting` or by the database, is told privately to the Mate. Its line, `learned`, view and proposal stand.
- **An Arrival whose Place no Place_Fact names** still writes its route (the route's `place` need not match a held place) and is evidence for a new Place_Fact (Requirement 4.6).
- **Merged places.** When two places are merged, a route under the retired name stays until the Mate arrives under the kept name, or the owner removes it. Both are given while held.
- **A `start_go_to` on a loop that already has a destination** changes nothing.
- **A refused proposal** rolls back its Go_To with it.
- **A body that cannot report its Home Base.** A Body whose board cannot tell it is on its Home Base never undocks, so its outings never "start at Home" and it is not offered `arrival`. That is today's Body; its board is unchanged (Requirement 4.7).

## Correctness properties

These are fast-check properties: `packages/application/src/world-places.property.test.ts` and `routes.property.test.ts` (new), and `packages/postgres/src/a-mate-learns-its-way-around.property.integration.test.ts` (new, database).

1. **Home_Facts are untouched by places.** For any held Home_Facts and Place_Facts, `givenFacts` over the Home_Facts equals `givenFacts` with no places held, and `worldFacts` returns no place. Validates 3.2, 2.3.
2. **Places given.** A Mate is never given more than Places_Given places, and is given all of them when there are no more. A place that matters more is never left out for one that matters less. The order is importance, then the latest, then id, and the same places give the same `GivenPlace`s in any order they are read. Validates 3.1.
3. **The lanes count apart.** `validateEstablished` keeps at most `FACTS_ADDED_MAX` facts and at most `PLACES_ADDED_MAX` places, whatever the other lane holds. It drops a place `replaces` or `retire` id not held. It turns a same-name add into a replace, and it changes no fact item. Validates 1.3, 1.5.
4. **Place sources.** `checkPlaceSources` keeps `sensed` only for a reading whose still was given, `told_by_mate` only for an Arrival line, and `saved_view` only for a given view. It never keeps `concluded`. Validates 1.2.
5. **The cap** (database). Over any sequence of place adds, a World holds at most Places_Max active places and exactly one per name, ignoring case. When it is full, the place retired to make room has the lowest importance of those held. Home_Facts are never retired or replaced by a place change, and the reverse also holds. Validates 1.3, 2.1–2.3.
6. **`routeFromOuting`.** For any measured outing from Home, the route's moves, in order, are the measurements with like moves merged. Its distance is the sum of the absolute drives. Its words are at most 300 characters, or it refuses. It refuses an outing whose first sequence did not undock, or any trimmed sequence. Validates 4.1, 4.2.
7. **Routes kept** (database). A Mate holds at most one active route per Place and at most Places_Max. A new Arrival replaces a route only when shorter, or when that route was followed in another Go_To that did not arrive. The route just written is never retired. A route never retires a fact, and a fact never retires a route. Validates 4.4, 4.5.
8. **The Arrival in a turn.** `validateMateTurn` keeps `arrival` only when `arrivable`, with the sensed picture, with a line and a name. `mateTurnSchema` offers `arrival` and `destination` exactly when they are valid, on a `mustMove` turn too. Validates 4.1, 5.2, 5.5.

## Decisions

1. **Kinds on the existing tables, not new tables.** The requirements make a Place_Fact a World_Fact and a Route_Fact a Body_Fact, and they rule out a store of the map's own. Every existing reader, limit and given list filters to its own kind, so each lane is separate without a second store.
2. **The places lane in the establish call, not a call of its own.** One call sees the Exchange once, and its system text says the two lanes never touch. The validator, the schema enums and the repository's kind filters enforce that, whatever the model returns.
3. **The Go_To on the loop.** It ends wherever the loop ends, so no close path has to remember it. Its held route is a World-scoped key. The cited route is read from the Move_Grounds the loop already stores.
4. **"Started at Home" is the board's `undock` record** in the loop's first sequence. That is the only thing the cloud holds that says the outing began on the Home Base.
5. **Routes are measured in code; their move ids are checked in the database.** The words and the distance are built by a pure function from the stored results, and the database does not recompute them. `app.record_arrival` checks that the move ids are exactly the loop's measured sequences from Home to that Look_Again. The Mate gives only the place and the picture.
6. **At most two stills to the establish step.** A picture reading's summary says nothing of what it shows, so a text-only step could only take a place from a Mate's words about a picture. Two stills, the Arrival's and the shown pictures', keep a place on the picture itself at a bounded cost.
7. **Places_Given equals Places_Max (10).** Every place is given, so the order never hides the place a Mate was asked to find.

## Open questions for the owner

1. **Long routes.** A route is a Body_Fact, so its words are at most 300 characters, about 18 merged moves. An Arrival after a longer, wandering outing keeps no route, and the Mate is told why. Raising the limit for routes alone would break "every Body_Fact rule" (Requirement 4.3) and cost about 100 tokens more per route given. As designed, the long way is not kept, and the next, shorter Arrival writes the route.
2. **How many stills the wrap-up gets.** `PLACE_STILLS_GIVEN` is 2. A picture beyond those reaches a place only through a member's words or an Arrival. Raising the number costs up to about 1,100 image tokens per still on each wrap-up that shares pictures.
3. **`GivenPlace` adds `name`** to a Given_Fact's fields. Requirement 3.1 says "the same fields". The name is the Place's key for `arrival`, `destination` and routes. Without it the Mate would have to read the name out of the statement.
4. **A Go_To the Mate doesn't tag.** A person's "go to X" counts as a Go_To only when the Mate gives `propose.destination`. If it doesn't, the outing is an ordinary loop: an Arrival still writes the route, but no Go_To is recorded for Requirement 8.1. The scene evals check the Mate tags it; nothing else does.
5. **A Go_To that continues in a new loop.** When a move ends early (`not_completed`) the loop closes, and the Mate's next move starts a new loop away from Home. The first loop is recorded as a Go_To that did not arrive. If it cited the kept route, that route becomes replaceable by the next Arrival (Requirement 4.4), even though the Mate may still reach the place in the second loop. The second loop did not start at Home, so it offers no Arrival and writes no route. The owner may prefer that a Go_To only counts as failed when its loop ended for some reason other than `not_completed`.

## Demo_Set results

To be filled in at group 10.

| Run | Date | Result |
|---|---|---|
| 1 | | |
| 2 | | |
| 3 | | |

**Cost measured:**

| Measure | Before | After |
|---|---|---|
| Mean input tokens, Thought (scenes) | | |
| Mean input tokens, line (scenes) | | |
| Mean input tokens, establish call (scenes) | | |
| Demo_Set cost per run (scenes) | | |
| Mean input tokens per Mate line (live, 24 hours) | | |
| Daily spend (live, `read_spend`) | | |
