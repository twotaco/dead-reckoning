# Implementation Plan

Groups 1–2 (database and place wrap-up) can be built before PR #154 (A World keeps its decisions) merges. Groups 3 onwards depend on PR #154's `decisions` clause landing first; rebase onto PR #154's branch before starting group 3. See design.md for exact code names, instruction texts, and table specs.

---

- [ ] 1. Database, types, and constants
  - [ ] 1.1 Check that migration number `1762100000089` is free: confirm it is not used in `origin/main` or any open PR (`gh pr list`). Write `packages/postgres/migrations/1762100000089_a_mate_learns_its_way_around.sql` with up and down sections covering: `app.world_place`, `app.route_fact`, `app.go_to_record`, their indexes, triggers, grants, RLS policies, and functions `app.write_route_fact`, `app.start_go_to`, `app.close_go_to`, `app.remove_route_fact`. Add entry to `packages/postgres/MIGRATIONS.md`. _Requirements: 1, 4, 5.4, 8.1_
  - [ ] 1.2 Repository types in `packages/postgres/src/channel-repository.ts`: `WorldPlace` type (`id`, `placeName`, `statement`, `sources`, `establishedAt`, `importance`, `changes`, `firstAt`, history chain); `NewWorldPlace` type; `worldPlaces(environmentId)`, `addWorldPlace`, `replaceWorldPlace`, `retireWorldPlace` on the `ChannelRepository` interface and its in-memory stand-in. Add `world_place`, `route_fact`, and `go_to_record` entries to `packages/postgres/src/world-isolation-manifest.ts`. _Requirements: 1, 3.1_
  - [ ] 1.3 Repository types in `packages/postgres/src/channel-repository.ts` (or a new `route-repository.ts`): `RouteFactEntry` type, `GoToRecord` type; `routeFacts(environmentId, mateId)`, `writeRouteFact`, `startGoTo`, `closeGoTo` on `TenantRepositories`. Add in-memory stand-ins. _Requirements: 4, 5.4_
  - [ ] 1.4 Constants in `packages/application/src/memory.ts`: `PLACES_ADDED_MAX = 3`, `PLACES_MAX = 20`, `PLACES_GIVEN_MAX = 8`, `PLACE_HISTORY_GIVEN = 3`. _Requirements: 1.5, 2.1, 3.1_
  - [ ] 1.5 Database tests: up/down migration round-trip; `app.world_place` insert, retire-only trigger, partial unique index on place name; `app.route_fact` insert and retirement reasons; `app.go_to_record` insert and `app.close_go_to`; `app.write_route_fact` replaces on shorter distance and on failed go_to; existing `app.world_fact` unaffected. _Requirements: 1, 4_

- [ ] 2. Place_Facts in the wrap-up (`model.place` step)
  - [ ] 2.1 `packages/application/src/channel.ts`: add `PlaceInput` type, `Placed` type, `PLACES_ADDED_MAX` constant (imported from `memory.ts`), `placeSchema(input)` function (following `establishSchema` at line 1703), `validatePlaced(raw, input, rescued)` function. Add `place(input: PlaceInput): Promise<Placed>` to `ChannelModel`; return `{ add: [], retire: [] }` from `NullChannelModel`. _Requirements: 1.1–1.5_
  - [ ] 2.2 `packages/application/src/channel.ts`: add `PLACE_STEP_SYSTEM` constant with the exact text from design.md. _Requirements: 1.3–1.5_
  - [ ] 2.3 `packages/application/src/memory.ts`: add `PlaceEntry` type, `checkPlaceSources(claims, exchange)` (allows `told_by_mate`, unlike `checkFactSources`), `givenPlaces(places, clock)` (sort by `importance` desc, `establishedAt` desc, `id`; take `PLACES_GIVEN_MAX`; map to `PlaceEntry` with history up to `PLACE_HISTORY_GIVEN` entries). _Requirements: 3.1_
  - [ ] 2.4 `apps/api/src/channel-work.ts`: add `model.place` step after `model.decide` (or after `model.establish` when PR #154 is not yet merged). Read `worldPlaces(environmentId)`, build `PlaceInput`, call `model.place`, call `validatePlaced`, call `addWorldPlace` / `replaceWorldPlace` / `retireWorldPlace`. Isolate with its own `try`/`log` following the decide step pattern. If the exchange carries an Arrival in `turn.arrival` naming a place not already held, pass it as `arrival` evidence to `PlaceInput`. _Requirements: 1, 4.6_
  - [ ] 2.5 Unit and property tests in `packages/application/src/`: `givenPlaces` cap, sort order, and empty-World case; `validatePlaced` drop over `PLACES_ADDED_MAX`, drop unknown replaces/retire ids; `checkPlaceSources` allows `told_by_mate` and blocks `concluded`; property tests from design.md Properties 1–5 (`world-places.property.test.ts`). _Requirements: 1.5, 2.1, 3.1_

- [ ] 3. Places given to every Mate  _(rebase onto PR #154 first)_
  - [ ] 3.1 `packages/application/src/channel.ts`: add `places?: readonly PlaceEntry[]` to `ThoughtInput` and `MateTurnInput`. _Requirements: 3.1_
  - [ ] 3.2 `packages/application/src/channel.ts`: update `HONESTY` to add the `places` clause (exact text from design.md) after the `decisions` clause. Update `NAMING_VIEWS` to add the new sentence (exact text from design.md). Both must stay word for word with `.kiro/specs/mates-choose-when-to-speak/prompts.md`; update that file in the same commit. _Requirements: 3.1–3.3, 6.1_
  - [ ] 3.3 `apps/api/src/channel-work.ts` in `loadScene`: call `givenPlaces(places, clock)` and pass the result as `input.places`. Present only when the World holds active places. _Requirements: 3.1_
  - [ ] 3.4 Unit tests: `places` clause present in `HONESTY` after `decisions`; `NAMING_VIEWS` new sentence present; `loadScene` output holds `places` when World has active places; absent when none; `FACTS_GIVEN_MAX` Home_Facts count unchanged. _Requirements: 3.1–3.3, 6.1_

- [ ] 4. Route_Facts and Arrivals
  - [ ] 4.1 `packages/application/src/channel.ts`: add `arrival?: { place: string; citedObservationId: string }` to `MateTurn`. In `validateMateTurn`: keep only when `input.mate.movement?.bodyState === "waiting_away"` and `input.sensed !== undefined`; require `citedObservationId === input.sensed.id`; trim `place` to 60 chars; drop if empty after trim or if either check fails, with a rescue. _Requirements: 4.1_
  - [ ] 4.2 `apps/api/src/channel-work.ts` in the `mate_turn` path: after the Mate's line is stored, check `turn.arrival`. When present, read the loop's finished sequences, build `moves_summary` using `moveWords(i+1, seq.response)` for each finished sequence, sum `total_distance_mm`, collect `cited_action_record_ids`, and call `repositories.routeFacts.writeRouteFact(...)`. _Requirements: 4.2, 4.3_
  - [ ] 4.3 `apps/api/src/movement-loop-view.ts` `movementFor`: read `repositories.routeFacts.routeFacts(environmentId, mate.id)` and include the `routes` array in the return value when non-empty. _Requirements: 5.1_
  - [ ] 4.4 Unit tests: `validateMateTurn` drops arrival when `bodyState !== "waiting_away"`; drops when `citedObservationId` differs from `sensed.id`; keeps valid arrival; `movesSummary` matches `moveWords` outputs in sequence order; `writeRouteFact` not called when no arrival. Property test 6 from design.md. _Requirements: 4.1–4.3_

- [ ] 5. Moving Mate uses its routes
  - [ ] 5.1 `packages/application/src/channel.ts`: add `routes?: readonly { id: string; place: string; moves: string; totalDistanceMm: number; ago: string }[]` to `MateTurnInput.mate.movement`. _Requirements: 5.1_
  - [ ] 5.2 `packages/application/src/channel.ts`: add `destination?: string` and `routeFactId?: string` to `MateTurn.propose`. In `validateMateTurn`: `destination` kept only when `input.mate.movement` is present; trim, clamp to 60 chars; `routeFactId` must be one of the ids in `input.mate.movement.routes`; drop otherwise with a rescue. _Requirements: 5.2–5.4_
  - [ ] 5.3 `packages/application/src/channel.ts`: update `MATE_SYSTEM_MOVING` to add the "Going to a place" paragraph (exact text from design.md). Update `.kiro/specs/mates-choose-when-to-speak/prompts.md` in the same commit, word for word. _Requirements: 5.2–5.5_
  - [ ] 5.4 `apps/api/src/channel-work.ts`: when `turn.propose.destination` is set and the loop is new or just started, call `repositories.goTo.startGoTo(environmentId, mate.id, turn.propose.destination, turn.propose.routeFactId ?? null)` and attach the returned id to the loop. In `settleLookAgain` and every loop-close path, call `repositories.goTo.closeGoTo(goToId, loop.used, arrived)` when a `goToId` is attached. _Requirements: 5.4, 8.1_
  - [ ] 5.5 Unit tests: `routes` absent for non-moving Mates; `routeFactId` dropped when not held; `destination` dropped when not moving; `MATE_SYSTEM_MOVING` contains "Going to a place" paragraph; `startGoTo` called on first proposal with `destination`; `closeGoTo` called on loop close. _Requirements: 5.1–5.5_

- [ ] 6. UI: Route_Facts on the device page
  - [ ] 6.1 Device page: list a moving Mate's Route_Facts in its Body section with the place name, moves summary, when it was learned, and the picture it cites. Use the existing Body_Fact list layout. Add `removeRouteFact` to the delete path using `app.remove_route_fact`. _Requirements: 7.1_
  - [ ] 6.2 Integration test: a Route_Fact appears in the device page response; delete removes it. _Requirements: 7.1_

- [ ] 7. Stand-in scene runners
  - [ ] 7.1 `apps/api/scripts/scene-test.ts`: add in-memory stand-ins for `worldPlaces`, `routeFacts`, and `goTo` to the scene runner so scenes can be run without a database. _Requirements: 8.2_
  - [ ] 7.2 Scene `places-from-pictures-and-words`: pictures of rooms and a member's words produce Place_Facts; no existing fact is retired to make room; Places count stays at or below `PLACES_MAX`. _Requirements: 8.2 (scenario 1)_
  - [ ] 7.3 Scene `arrival-writes-route`: an outing ends in an Arrival; the Route_Fact's `moves_summary` matches `moveWords` outputs in sequence order; `total_distance_mm` matches the sum of step measurements. _Requirements: 8.2 (scenario 2)_
  - [ ] 7.4 Scene `go-to-with-route-is-shorter`: a second Go_To to the same Place cites the Route_Fact and uses fewer sequences than the first. _Requirements: 8.2 (scenario 3)_
  - [ ] 7.5 Scene `places-max-keeps-facts`: after more places than `PLACES_MAX` are established over a seeded run, the World holds at most `PLACES_MAX` active Place_Facts and the same World_Facts it would hold with no places. _Requirements: 8.2 (scenario 4)_

- [ ] 8. Demo_Set and live check
  - [ ] 8.1 `apps/api/scripts/grounding-measures.ts`: record mean input tokens per Mate line before this story is deployed (the "before" number for the token cost table in design.md). _Requirements: none (checks)_
  - [ ] 8.2 Epic page: set the story line in `docs/epics/devices-and-bodies.md` to done. _Requirements: 8_
  - [ ] 8.3 Demo_Set × 3: run the Demo_Set three times. Record the pass/fail result of each run in design.md's Demo_Set table. _Requirements: 8.3_
  - [ ] 8.4 (owner) Live check: in the live World, ask the moving Mate to go to the same Place at least twice. After each Go_To, record the Place_Facts and Route_Facts held. Report each Go_To's `place_name`, `route_fact_id`, `sequences_used`, and `arrived` from `app.go_to_record`. Record mean input tokens per line after deploy for the token cost table. _Requirements: 8.4_
