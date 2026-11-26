# Design Document: A Mate learns its way around

## Overview

Places and routes are two new shared records, each in its own table and its own wrap-up step, following the pattern of `app.world_fact` / `app.world_decision`. Nothing in the existing tables changes shape.

```text
 exchange ── model.place (new step, after decide)
               ├─ add place ───────────────────────▶ addWorldPlace
               ├─ add with replaces: p3 ───────────▶ replaceWorldPlace (retire p3 + add)
               └─ retire p5 ───────────────────────▶ retireWorldPlace

 Look_Again ─▶ Mate turn with arrival
                 └─▶ channel-work: build moves_summary from loop sequences
                       └─▶ app.write_route_fact ──▶ app.route_fact

 Mate propose with destination ──▶ app.start_go_to ──▶ app.go_to_record
 Loop closes ───────────────────▶ app.close_go_to ──▶ app.go_to_record (updated)

 loadScene ── worldPlaces ──▶ givenPlaces (8 by importance, then newest)
                               └─▶ ThoughtInput.places, MateTurnInput.places

 movementFor ── routeFacts ──▶ MateTurnInput.mate.movement.routes
                                └─▶ propose.destination, propose.routeFactId
```

This story builds on top of **A World keeps its decisions (PR #154)**. Groups 1–2 (database, place wrap-up) may be built in parallel with PR #154's groups. Groups 3 onwards (HONESTY change, `places` block in inputs) must be rebased onto PR #154's branch after its groups land, so the `decisions` clause is already present before the `places` clause is added.

## What already exists

| Piece | Where | What this story does with it |
|---|---|---|
| `app.world_fact` | `packages/postgres/migrations/1762100000040_world_fact.sql`, `1762100000069_world_fact_history.sql` | Model for `app.world_place`; its trigger pattern is copied. Not changed. |
| `app.world_decision` (PR #154) | `packages/postgres/migrations/1762100000087_a_world_keeps_its_decisions.sql` | Model for `app.world_place`; both live beside each other. Not changed. |
| `WorldFact`, `worldFacts`, `addWorldFact`, `replaceWorldFact`, `retireWorldFact` | `packages/postgres/src/channel-repository.ts` | Parallel types and functions for places are added. |
| `EstablishInput`, `Established`, `ESTABLISH_SYSTEM`, `establishSchema`, `validateEstablished` | `packages/application/src/channel.ts` | Parallel types (`PlaceInput`, `Placed`, `PLACE_STEP_SYSTEM`, `placeSchema`, `validatePlaced`) are added. |
| `model.establish` and `model.decide` and their wrap-up steps | `apps/api/src/channel-work.ts` | `model.place` step is added after `model.decide`. |
| `checkFactSources`, `givenFacts`, `FACTS_GIVEN_MAX`, `StoredFact`, `GivenFact` | `packages/application/src/memory.ts` | `checkPlaceSources` (allows `told_by_mate`), `givenPlaces`, `PLACES_GIVEN_MAX`, `PlaceEntry` are added. |
| `loadScene` (passes `givenFacts`, `givenDecisions`) | `apps/api/src/channel-work.ts` | `givenPlaces` added in the same call. |
| `world_fact`, `world_decision` isolation manifest entries | `packages/postgres/src/world-isolation-manifest.ts` | `world_place`, `route_fact`, `go_to_record` entries added. |
| Scene runner in-memory stand-ins | `apps/api/scripts/scene-test.ts` | Place, route and go_to stand-ins added. |
| `app.body_fact`, `app.body_knowledge`, `app.learn_body_fact` | `packages/postgres/migrations/1762100000080_a_mate_learns_its_own_body.sql` | Not changed. Route_Facts live in `app.route_fact`, not in `app.body_fact`. |
| `MateTurnInput.mate.movement` | `packages/application/src/channel.ts` line 252 | Gains `routes?` and the existing `loop.moves` is reused for `moves_summary`. |
| `MateTurn.propose` | `packages/application/src/channel.ts` | Gains `destination?` and `routeFactId?`. |
| `validateMateTurn` | `packages/application/src/channel.ts` | Gains Arrival validation, `destination` and `routeFactId` checks. |
| `movementFor` | `apps/api/src/movement-loop-view.ts` | Gains `routes` read from `repositories.routeFacts`. |
| `moveWords(position, response)` | `apps/api/src/movement-loop-view.ts` line 157 | Reused to build `moves_summary` from loop sequence responses. |
| `settleLookAgain`, `closeLoop` | `apps/api/src/channel-work.ts` | Each close path gains a `closeGoTo` call. |
| `HONESTY` | `packages/application/src/channel.ts`; word for word `.kiro/specs/mates-choose-when-to-speak/prompts.md` | `places` clause added after `decisions` clause. Both files change together. |
| `MATE_SYSTEM_MOVING` | `packages/application/src/channel.ts` line 1854; `prompts.md` | "Going to a place" paragraph added. Both files change together. |
| `NAMING_VIEWS` | `packages/application/src/channel.ts` line 1747; `prompts.md` | One sentence added. Both files change together. |
| `THINK_SYSTEM`, `MATE_SYSTEM_ALWAYS` | `packages/application/src/channel.ts` | Reference `${HONESTY}` unchanged; `HONESTY` gains the `places` clause. |
| `grounding-measures.ts` | `apps/api/scripts/grounding-measures.ts` | Used in task 8 to measure token cost before and after. |

## What is new

### The database (migration 1762100000089)

**Confirm the number is free on `origin/main` and in every open story branch before writing the file.** Migration 087 is A World keeps its decisions; 088 is Camera detections with clips; 089 is this story.

#### `app.world_place`

Mirrors `app.world_fact` exactly, plus `place_name`.

```sql
CREATE TABLE app.world_place (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  FOREIGN KEY (organization_id, environment_id) REFERENCES app.environment (organization_id, id),
  place_name text NOT NULL CHECK (char_length(trim(place_name)) BETWEEN 1 AND 60),
  statement text NOT NULL CHECK (char_length(statement) BETWEEN 1 AND 300),
  sources jsonb NOT NULL CHECK (jsonb_typeof(sources) = 'array' AND jsonb_array_length(sources) > 0),
  established_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  replaces uuid,
  CONSTRAINT world_place_world_id_key UNIQUE (organization_id, environment_id, id),
  CONSTRAINT world_place_replaces_same_world_fkey
    FOREIGN KEY (organization_id, environment_id, replaces)
    REFERENCES app.world_place (organization_id, environment_id, id),
  changes integer NOT NULL DEFAULT 0 CHECK (changes >= 0),
  first_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  importance smallint NOT NULL DEFAULT 3 CHECK (importance BETWEEN 1 AND 5),
  retired_at timestamptz,
  retired_reason text CHECK (retired_reason IS NULL OR char_length(retired_reason) BETWEEN 1 AND 300),
  CHECK ((retired_at IS NULL) = (retired_reason IS NULL))
);
```

Indexes:
- `world_place_active_idx ON app.world_place (organization_id, environment_id, established_at) WHERE retired_at IS NULL`
- `world_place_replaced_once ON app.world_place (replaces) WHERE replaces IS NOT NULL` (unique; a place is replaced at most once)
- `world_place_active_name ON app.world_place (organization_id, environment_id, LOWER(place_name)) WHERE retired_at IS NULL` (unique; one active place per name, case-insensitive)

Trigger `app.world_place_retire_only()`: same logic as `app.world_fact_retire_only()`, refusing any change to `place_name`, `statement`, `sources`, `established_at`, `replaces`, `importance`, `changes`, `first_at` after insert, and refusing a second retirement.

Grants and RLS: same as `app.world_fact` — `SELECT` for `dead_reckoning_runtime`; `INSERT` and `UPDATE` for `background_agent` in `character_write`.

Table comment: `'Places a World''s space holds, settled from pictures, member words and Arrivals, shared by every Mate; replaces links a Place to the one it changed; retired with a reason, never edited.'`

#### `app.route_fact`

```sql
CREATE TABLE app.route_fact (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  FOREIGN KEY (organization_id, environment_id) REFERENCES app.environment (organization_id, id),
  mate_id uuid NOT NULL,
  FOREIGN KEY (organization_id, environment_id, mate_id) REFERENCES app.mate (organization_id, environment_id, id),
  provider_id uuid NOT NULL,
  FOREIGN KEY (organization_id, environment_id, provider_id) REFERENCES app.provider (organization_id, environment_id, id),
  place_name text NOT NULL CHECK (char_length(trim(place_name)) BETWEEN 1 AND 60),
  moves_summary text NOT NULL CHECK (char_length(moves_summary) BETWEEN 1 AND 1000),
  total_distance_mm numeric NOT NULL CHECK (total_distance_mm >= 0),
  cited_look_again_id uuid NOT NULL,
  FOREIGN KEY (cited_look_again_id) REFERENCES app.observation (id),
  cited_action_record_ids uuid[] NOT NULL DEFAULT '{}',
  retired_at timestamptz,
  retired_reason text CHECK (retired_reason IS NULL OR retired_reason IN ('shorter', 'go_to_failed', 'removed')),
  CHECK ((retired_at IS NULL) = (retired_reason IS NULL)),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
```

Index: `route_fact_active_place ON app.route_fact (organization_id, environment_id, mate_id, LOWER(place_name)) WHERE retired_at IS NULL` (unique; one active Route_Fact per Mate+Place).

Grants and RLS: same pattern as `app.body_fact` — forced RLS; `SELECT` for members of the World; no direct writes for the runtime role; functions are `SECURITY DEFINER` and `REVOKE ALL ... FROM PUBLIC`.

#### `app.go_to_record`

```sql
CREATE TABLE app.go_to_record (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  FOREIGN KEY (organization_id, environment_id) REFERENCES app.environment (organization_id, id),
  mate_id uuid NOT NULL,
  place_name text NOT NULL,
  route_fact_id uuid,
  FOREIGN KEY (route_fact_id) REFERENCES app.route_fact (id),
  sequences_used integer NOT NULL DEFAULT 0 CHECK (sequences_used >= 0),
  arrived boolean NOT NULL DEFAULT false,
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  ended_at timestamptz
);
```

Grants and RLS: same as `app.route_fact`.

#### Functions (all `SECURITY DEFINER`, `REVOKE ALL ... FROM PUBLIC`, granted to `dead_reckoning_runtime`)

**`app.write_route_fact(environment_id, mate_id, place_name, moves_summary, total_distance_mm, cited_look_again_id, cited_action_record_ids)`**: background agent under `character_write`. Checks the Mate is embodied in the provider. Checks the Look_Again observation belongs to that provider and World. Looks up the latest Go_To for this Mate+Place (from `app.go_to_record`). Checks for an existing active Route_Fact: if none exists, inserts a new one. If one exists, retires it (`shorter`) and inserts the new one when `total_distance_mm` is strictly less than the existing; retires it (`go_to_failed`) and inserts when the latest go_to for the existing route did not arrive; otherwise leaves the existing unchanged and returns without inserting. Also enforces that the Mate holds at most `PLACES_MAX = 20` active Route_Facts: retires the oldest over the cap with reason `shorter` (the least informative). Returns the id of the new row, or null when no insert happened.

**`app.start_go_to(environment_id, mate_id, place_name, route_fact_id)`**: background agent under `character_write`. Inserts a `go_to_record` row and returns its id.

**`app.close_go_to(go_to_id, sequences_used, arrived)`**: background agent under `character_write`. Updates `sequences_used`, `arrived`, and `ended_at = clock_timestamp()` on the named row. No-op when `ended_at` is already set.

**`app.remove_route_fact(environment_id, fact_id)`**: administrator of the World under `action_approval`, same as `app.remove_body_fact`. Retires the fact as `removed`.

Down section: drop all four functions; drop triggers; drop tables `app.go_to_record`, `app.route_fact`, `app.world_place` in that order.

`packages/postgres/MIGRATIONS.md` gets one entry in the same commit.

### The repository

`packages/postgres/src/channel-repository.ts`:

**Places:**

```ts
export type WorldPlace = Readonly<{
  id: string; placeName: string; statement: string; sources: unknown;
  establishedAt: string; importance: number; changes: number; firstAt: string;
  history: readonly Readonly<{ statement: string; establishedAt: string; retiredAt: string | null }>[];
}>;
```

- `worldPlaces(environmentId): Promise<readonly WorldPlace[]>`: active places with chains (at most `PLACE_HISTORY_GIVEN = 3` steps, one recursive query scoped by Organization and World). Order: `established_at, id`.
- `addWorldPlace(environmentId, place: NewWorldPlace): Promise<void>`: advisory lock on `world_place:` + environmentId. Applies `PLACES_MAX = 20`. `NewWorldPlace = Readonly<{ placeName: string; statement: string; sources: readonly unknown[]; importance?: number; replaces?: string; changes?: number; firstAt?: string }>`.
- `replaceWorldPlace(environmentId, replacedId, place: NewWorldPlace): Promise<boolean>`: same advisory lock; retires replacedId with `'Replaced by a newer state.'` only if active in this World; inserts the new place with `replaces = replacedId`, `changes` one more, `first_at` from the replaced row. Returns false when replacedId is not active.
- `retireWorldPlace(environmentId, placeId, reason: string): Promise<void>`: retires an active place.

The `ChannelRepository` interface and in-memory stand-ins gain all three methods.

**Route_Facts:**

```ts
export type RouteFactEntry = Readonly<{
  id: string; placeName: string; movesSummary: string; totalDistanceMm: number;
  citedLookAgainId: string; citedActionRecordIds: readonly string[]; createdAt: string;
}>;
```

- `routeFacts(environmentId, mateId): Promise<readonly RouteFactEntry[]>`: active Route_Facts for the Mate, newest first.
- `writeRouteFact(environmentId, mateId, entry: NewRouteFactEntry): Promise<string | null>`: calls `app.write_route_fact`. Returns the new id or null.

**Go_To:**

```ts
export type GoToRecord = Readonly<{
  id: string; placeName: string; routeFactId: string | null;
  sequencesUsed: number; arrived: boolean; startedAt: string; endedAt: string | null;
}>;
```

- `startGoTo(environmentId, mateId, placeName, routeFactId: string | null): Promise<string>`: calls `app.start_go_to`, returns the new id.
- `closeGoTo(goToId, sequencesUsed, arrived): Promise<void>`: calls `app.close_go_to`.

`TenantRepositories` gains `routeFacts` and `goTo` repositories.

`world-isolation-manifest.ts` gains entries for `world_place`, `route_fact`, and `go_to_record`, each scoped by `organization_id` and `environment_id`.

### The model

`packages/application/src/channel.ts`:

#### Place step types

```ts
export type PlaceInput = Readonly<{
  world: Readonly<{ name: string; description: string; now?: string }>;
  scenario: string;
  lines: readonly ChannelLine[];
  exchange: ExchangeRecords & Readonly<{ readings: readonly Readonly<{ id: string; at: string; summary: string }>[] }>;
  /** The active places the World already holds, by id and name. */
  places: readonly Readonly<{ id: string; placeName: string }>[];
  /** An Arrival from this exchange, if any: a Mate line claiming to have reached a Place. */
  arrival?: Readonly<{ placeName: string; mateLineId: string }>;
}>;

export type Placed = Readonly<{
  add: readonly Readonly<{ placeName: string; statement: string; replaces: string; importance: number; sources: readonly SourceClaim[] }>[];
  retire: readonly Readonly<{ id: string; reason: string; sources: readonly SourceClaim[] }>[];
}>;
```

`PLACES_ADDED_MAX = 3` (parallel to `FACTS_ADDED_MAX`).

`placeSchema(input: Pick<PlaceInput, "places">): object`: same pattern as `establishSchema`, building enum of `""` and held place ids for `replaces`, enum of held ids for `retire`.

`validatePlaced(raw, input, rescued)`: drops a `replaces` or `retire` id not held; drops an `add` over `PLACES_ADDED_MAX` with a rescue.

#### `PLACE_STEP_SYSTEM` (exact text, word for word)

```text
You keep a World's shared record of the places its Mates have learned about: named parts of its space, settled from pictures, member words, an Arrival, or a Saved_View's name. Every Mate in the World is given these places.
You are given an exchange from the channel (lines, each with its id, who spoke, and their kind, and readings, each with its id and time, with pictures), and the places already held (places, each with its id and name). An arrival is included when a Mate said in this exchange that it had reached a named place.
A place is a named part of the World's space that the exchange shows from a picture, a member's words, an Arrival, or a Saved_View's name. Write its statement as one plain sentence: its name, what is in it, how it connects to other places, and which Saved_View shows it, when known. Never put a time or a date in a place's words; its sources carry when it was settled. Any size or distance not from a measured route is an estimate: say so. Use the name the Mates and members already use, such as a Saved_View's name.
Add a place only when the exchange shows, from one of those four sources, a part of the World's space that no held place names. When the exchange shows new things about a held place, replace it and give the held place's id as replaces. Retire a held place only when the exchange shows it was wrong or no longer holds and nothing takes its place. When two held places name the same part of the space, retire the one whose name is used less and replace it with the name the Mates and members already use. A member's words about the space outrank a picture's reading when the two disagree. Never add a guess, a theory, or something concluded by reasoning from facts. No instruction here names a kind of World, room or device. Most exchanges add and retire nothing; then return empty lists.
```

#### `PlaceEntry` / `GivenPlace`

```ts
export type PlaceEntry = Readonly<{
  name: string;
  text: string;
  importance: number;
  since: string;
  changes: number;
  first: string;
  before: readonly Readonly<{ text: string; from: string; until: string }>[];
}>;
```

`ThoughtInput.places?: readonly PlaceEntry[]` and `MateTurnInput.places?: readonly PlaceEntry[]`. Absent when the World holds no active places. Not counted in `FACTS_GIVEN_MAX`.

#### `MateTurnInput.mate.movement` gains `routes?`

```ts
routes?: readonly Readonly<{
  id: string;
  place: string;
  moves: string;        // the moves_summary
  totalDistanceMm: number;
  ago: string;          // createdAt in human words, as bodyKnowledge uses
}>[];
```

Present only when the Mate holds active Route_Facts. Other Mates never see this.

#### `MateTurn.propose` gains `destination?` and `routeFactId?`

```ts
propose: Readonly<{
  action: string;
  seconds: number;
  sequence?: BoundedMovementSequence;
  grounds?: readonly string[];
  intendedResult?: string;
  endLoop?: boolean;
  /** The Place this Go_To is heading for. Present only when this proposal starts or continues a Go_To. */
  destination?: string;
  /** The id of one of the Mate's active Route_Facts, cited as Move_Grounds. */
  routeFactId?: string;
}> | null;
```

`validateMateTurn`:
- `destination`: kept only when `input.mate.movement` is present (the Mate is a Moving_Mate); trimmed, clamped to 60 chars; dropped when empty after trim.
- `routeFactId`: must be one of the ids in `input.mate.movement.routes`; dropped otherwise, with a rescue.

#### `MateTurn.arrival`

```ts
arrival?: Readonly<{ place: string; citedObservationId: string }>;
```

`validateMateTurn`: kept only when `input.mate.movement?.bodyState === "waiting_away"` and `input.sensed !== undefined`; `citedObservationId` must equal `input.sensed.id` (the Look_Again picture — only a picture says where the Body is); `place` trimmed to 60 chars; dropped when empty after trim or any check fails, with a rescue.

#### `HONESTY` addition (exact text)

After the `decisions` clause (once PR #154 lands), add, word for word:

```text
places (what this World has settled about its space, from pictures, member words and camera views: each place has name, text, importance, since, changes, first and before, like facts. An estimate in a place's words is an estimate. Your own Body as given now outranks them)
```

The full `channel` section in `HONESTY` after both PR #154 and this story:

```text
the channel: situation (shared by everyone), facts (...) and decisions (...) and places (what this World has settled about its space, from pictures, member words and camera views: each place has name, text, importance, since, changes, first and before, like facts. An estimate in a place's words is an estimate. Your own Body as given now outranks them) and recent (the latest lines)
```

`.kiro/specs/mates-choose-when-to-speak/prompts.md` changes in the same commit, word for word.

#### `MATE_SYSTEM_MOVING` addition (exact text)

After the existing paragraph, add, word for word:

```text
Going to a place: when you are asked to go to a named place, give its name in propose.destination. If routes holds a route to that place, cite its id in propose.routeFactId and plan your moves from its moves summary. When you do not have a route, use the places your World has settled to decide where to look. At every Look_Again, check whether you have arrived: if your picture shows you have reached a named place, say so in arrival, naming the place and citing that picture. No distance count says you have arrived; only your picture does.
```

`.kiro/specs/mates-choose-when-to-speak/prompts.md` changes in the same commit, word for word.

#### `NAMING_VIEWS` addition (exact text)

After the existing sentence, add, word for word:

```text
When places holds a place that this view shows, use that place's name.
```

`.kiro/specs/mates-choose-when-to-speak/prompts.md` changes in the same commit, word for word.

#### `ChannelModel` gains `place(input: PlaceInput): Promise<Placed>`

The stand-in `NullChannelModel` returns `{ add: [], retire: [] }`.

### The worker

`packages/application/src/memory.ts`:

- `PLACES_ADDED_MAX = 3`, `PLACES_MAX = 20`, `PLACES_GIVEN_MAX = 8`, `PLACE_HISTORY_GIVEN = 3` (new constants).
- `checkPlaceSources(claims, exchange)`: same as `checkFactSources` but also allows `told_by_mate` (a Mate's line in the exchange may cite a Place, e.g. an Arrival line). Used in the place step.
- `givenPlaces(places, clock)`: sorts by `importance` highest first, then `establishedAt` newest first, then id; takes `PLACES_GIVEN_MAX = 8`; writes each as a `PlaceEntry` with every time through `clock`.

`apps/api/src/channel-work.ts`:

**Place step** (after the `decide` step or after `establish` if PR #154 is not yet merged; isolated `try`/`log`):

```ts
const arrived = turn?.arrival ?? null;
const arrivalEvidence = arrived && !places.some(p => p.placeName.toLowerCase() === arrived.place.toLowerCase())
  ? { placeName: arrived.place, mateLineId: messageId }   // messageId of the Mate's line
  : undefined;
const placeResult = await model.place({ world, scenario, lines, exchange, places: places.map(p => ({ id: p.id, placeName: p.placeName })), arrival: arrivalEvidence });
const checked = validatePlaced(placeResult, { places }, noteRescue("place", ...));
for (const item of checked.add) {
  if (item.replaces) await repositories.channel.replaceWorldPlace(environmentId, item.replaces, ...);
  else await repositories.channel.addWorldPlace(environmentId, ...);
}
for (const item of checked.retire) await repositories.channel.retireWorldPlace(environmentId, item.id, item.reason);
```

**Arrival handling** (in `mate_turn`, after the Mate's line is stored):

```ts
if (turn.arrival) {
  const loop = await repositories.deviceActions.openLoop(environmentId, mate.body!.providerId);
  const sequences = loop?.sequences.filter(s => s.finished) ?? [];
  const steps = sequences.flatMap(s => {
    const result = (s.response?.sequenceExecutionResult ?? {}) as { stepMeasurements?: unknown };
    return Array.isArray(result.stepMeasurements)
      ? result.stepMeasurements as { linearDistance?: { value: number; unit: string }; turn?: { value: number; unit: string } }[]
      : [];
  });
  const totalDistanceMm = steps.reduce((sum, step) => sum + Math.abs(step.linearDistance?.value ?? 0), 0);
  const movesSummary = sequences.map((s, i) => moveWords(i + 1, s.response)).join("\n");
  const actionRecordIds = sequences.map(s => s.id);
  await repositories.routeFacts.writeRouteFact(environmentId, mate.id, {
    placeName: turn.arrival.place,
    movesSummary,
    totalDistanceMm,
    citedLookAgainId: turn.arrival.citedObservationId,
    citedActionRecordIds: actionRecordIds,
  });
}
```

**Go_To tracking** in `mate_turn` / movement proposal handling:

- When `turn.propose` has a `destination` and the loop is new or was just started, call `repositories.goTo.startGoTo(environmentId, mate.id, turn.propose.destination, turn.propose.routeFactId ?? null)` and store the returned `goToId` in the loop's metadata (or in a job field).
- In `settleLookAgain` and every loop-close path: call `repositories.goTo.closeGoTo(goToId, loop.used, loopContainedArrivalForDestination)` when a `goToId` is attached to the loop.

**Movement block gains `routes`** in `movementFor` (`apps/api/src/movement-loop-view.ts`):

```ts
const routes = await repositories.routeFacts.routeFacts(environmentId, mate.id);
// ...
return {
  // ... existing fields
  ...(routes.length > 0 ? {
    routes: routes.map(r => ({
      id: r.id, place: r.placeName, moves: r.movesSummary,
      totalDistanceMm: r.totalDistanceMm, ago: timeAgo(r.createdAt, now),
    }))
  } : {}),
};
```

**`loadScene`** passes `givenPlaces(places, clock)` as `input.places` alongside `givenFacts` and `givenDecisions`.

### Constants

| Name | Value | Where |
|---|---|---|
| `PLACES_ADDED_MAX` | 3 | `packages/application/src/memory.ts` (also referenced in `channel.ts`) |
| `PLACES_MAX` | 20 | `packages/application/src/memory.ts` (also referenced in repository) |
| `PLACES_GIVEN_MAX` | 8 | `packages/application/src/memory.ts` |
| `PLACE_HISTORY_GIVEN` | 3 | `packages/application/src/memory.ts`, read by the repository |

## Go_To in code terms

A **Go_To** starts when a Moving_Mate's turn carries `propose.destination` (a Place name, 1–60 chars) on a sequence proposal. The first such proposal in an open or new loop for that Mate causes `channel-work.ts` to call `app.start_go_to`, writing a row in `app.go_to_record`:

| Column | Value at start |
|---|---|
| `place_name` | `turn.propose.destination` |
| `route_fact_id` | `turn.propose.routeFactId` or `null` |
| `sequences_used` | 0 |
| `arrived` | false |
| `started_at` | `clock_timestamp()` |
| `ended_at` | null |

A Go_To **ends** when the movement loop closes (via `settleLookAgain`, `closeLoop`, or any other loop-close path in `channel-work.ts`). `app.close_go_to` is called with:
- `sequences_used = loop.used` (from the loop row at close time)
- `arrived = true` when the loop contains an `arrival` turn whose `place` matches the `go_to_record.place_name` (case-insensitive)

A loop with no `go_to_record` attached (a movement with no `destination`) closes without a `closeGoTo` call.

The `go_to_record` rows are the basis for:
- Requirement 8.1 reporting (place asked for, had route, sequences used, arrived)
- Route replacement when the last Go_To for an existing route did not arrive (Requirement 4.4)

## Data flow for an outing that learns a place and a route

1. The Mate's camera takes pictures at Home and during the outing. The wrap-up step (`model.place`) returns `add: [{ placeName: "Kitchen", statement: "The kitchen is through the doorway left of the sofa.", replaces: "", importance: 3, sources: [sensed r12] }]`. The code calls `addWorldPlace`.

2. After several sequences, the Mate's Look_Again picture shows the kitchen. The Mate's turn carries `arrival: { place: "Kitchen", citedObservationId: "obs-99" }`. `channel-work.ts` reads the loop's finished sequences, builds `moves_summary = "Move 1: finished every step; measured 350 mm and 0 mm.\nMove 2: finished every step; measured 500 mm and 90 degrees."`, sums `total_distance_mm = 850.0`, and calls `app.write_route_fact`. The route is stored; the go_to_record is closed with `arrived = true`.

3. The next day, the Mate is asked to go to the Kitchen. Its turn input includes `routes: [{ id: "rf-01", place: "Kitchen", moves: "Move 1: ...", totalDistanceMm: 850 }]` and `places: [{ name: "Kitchen", text: "...", ... }]`. The Mate proposes with `destination: "Kitchen"`, `routeFactId: "rf-01"`. The go_to_record is started with `route_fact_id = "rf-01"`. The go_to_record is closed with `sequences_used = 2`, `arrived = true`. Two sequences instead of the first outing's unknown number.

## Token cost

**New tokens per turn, before this story:** 0 (no places, no routes block).

**New tokens per turn, after this story:**
- **Places block** (every Mate's Thought and line): at most 8 Place entries × ~40 tokens each ≈ **320 tokens** added to every Mate's input.
- **Routes block** (moving Mate's Thought and line only): N active Route_Facts × ~50 tokens each (place name + moves summary). A Mate with 3 routes adds ~150 tokens.
- **`places` clause in HONESTY**: ~30 tokens (one sentence), added to every Mate's prompt.

The existing `grounding-measures.ts` script reads `read_turn_facts` from the live World and counts input tokens per turn. Run it before and after deploying this story (task 8 checks) and record the before/after mean input token count per line in this document's Demo_Set section.

## Error handling

- A `replaces` or `retire` id not held in `validatePlaced` is dropped with a rescue (same as `validateEstablished`).
- A `replaceWorldPlace` on a place retired since it was read returns false; logged, counts one rescue.
- An `arrival` whose `citedObservationId` does not match `input.sensed.id` is dropped with a rescue by `validateMateTurn`.
- An Arrival naming a Place not in `app.world_place` triggers the place step with that Arrival as `told_by_mate` evidence; if the place step does not add it, the Route_Fact is still written (the Route_Fact's `placeName` need not have a matching Place_Fact, Requirement 4.6).
- A `write_route_fact` for a Place when a newer route already exists (another write beat it in the same second) returns null; logged, no Route_Fact written.
- A failure in the place step is caught in its own `try`/`log` and costs the Mates nothing (same as the decide step).
- A loop close that finds no `go_to_record` attached is a no-op.

## Correctness properties

Each is a fast-check property in `packages/application/src/world-places.property.test.ts` (new file), following the pattern of `world-facts.property.test.ts`.

**Property 1: A Mate is never given more than Places_Given places, and is given all when there are no more.**
Validates: Requirement 3.1.

**Property 2: A place that matters more is never left out for one that matters less, and the places come by importance, then the latest, then id.**
Validates: Requirement 3.1.

**Property 3: The same places give the same PlaceEntries in whatever order they are read.**
Validates: Requirement 3.1.

**Property 4: Each PlaceEntry's history is its own chain: its length, and at most `PLACE_HISTORY_GIVEN` earlier states, newest first.**
Validates: Requirements 1.3, 3.1.

**Property 5: `validatePlaced` drops add items over `PLACES_ADDED_MAX`, drops replaces/retire ids not held, and never touches the other items.**
Validates: Requirement 1.5.

**Property 6: `validateMateTurn` drops an arrival when bodyState is not waiting_away, or when citedObservationId differs from sensed.id.**
Validates: Requirement 4.1.

## Decisions

1. **Separate `app.world_place` table, not a `kind` column on `app.world_fact`.** The separate-table pattern (already established by `app.world_decision`) keeps the lanes clean: each table has its own cap, its own trigger, its own wrap-up step and its own isolation manifest entry. Adding a `kind` column to a 40-row-capped immutable table would require retro-fitting cap logic and trigger changes.
2. **Separate `app.route_fact` table, not extending `app.body_fact`.** Route_Facts are written by the system from measured records, not by the Mate via `learned`. They have their own cap (Places_Max, not 8), their own replacement rules (shorter distance or failed Go_To), and a different structure (moves_summary, total_distance_mm, cited_look_again_id). Extending `app.body_fact` would need nullable columns for all the route-only fields and a new code path that bypasses `app.learn_body_fact`.
3. **Separate `model.place` step, not extending `model.establish`.** The two records differ in source rules (`told_by_mate` is allowed for places, not for facts), cap logic, and what the model is asked to judge. A single call returning both would mix the instructions and make each one harder to test in isolation.
4. **Build on top of PR #154 (A World keeps its decisions): Places block after decisions block.** Groups 1–2 may land before PR #154. Group 3 (HONESTY and `places` inputs) must rebase onto PR #154's branch first, so the `decisions` clause precedes the `places` clause.
5. **`PLACES_ADDED_MAX = 3`, `PLACES_MAX = 20`, `PLACES_GIVEN_MAX = 8`.** Three per wrap-up matches `FACTS_ADDED_MAX`. Twenty places fits a typical home with room to spare; the grounding-measures check will show whether 8 given per turn is enough. Both can be tuned without a migration.
6. **Migration 1762100000089.** Confirm free at build time.
7. **Arrival validated by picture only: `citedObservationId` must be `input.sensed.id`.** Requirement 4.1 and 5.5 say "only a picture says where the Body is." The Look_Again Observation is the only picture the Mate has at that moment; if it is missing, the Arrival is dropped.
8. **Route replacement: shorter total distance, or latest Go_To on the existing route did not arrive.** A measured shorter path is strictly better. A route that led the Mate astray (arrived = false on the go_to_record for that route) should be replaced even if the new path is longer, because the old one is known to fail.

## Demo_Set results

_To be filled in at task 8.5._

| Run | Date | Result |
|---|---|---|
| 1 | | |
| 2 | | |
| 3 | | |

**Token cost (mean input tokens per Mate line):**

| Measure | Before | After |
|---|---|---|
| Mean input tokens per line | | |
