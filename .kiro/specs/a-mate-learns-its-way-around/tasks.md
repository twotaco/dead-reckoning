# Implementation Plan

## Design constants

These are set here because the story has no design.md. Each can be adjusted before group 1 is built.

| Constant | Value | Meaning |
|---|---|---|
| Places_Added | 3 | Most Place_Facts one wrap-up adds or replaces |
| Places_Max | 20 | Most active Place_Facts a World holds |
| Places_Given | 8 | Most Place_Facts one Mate's Thought or line is given |

---

- [ ] 1. The database, types and constants
  - [ ] 1.1 Migration `1762100000087_a_mate_learns_its_way_around.sql`: add `place` as an allowed kind on `app.world_fact` (or its CHECK constraint); add `route` as an allowed kind on `app.body_fact` (or its CHECK constraint); add `app.go_to_record` table with columns `environment_id`, `mate_id`, `place_name` (text), `had_route` (boolean), `sequences_used` (integer), `arrived` (boolean), `recorded_at` (timestamptz). Down migration restores the CHECK constraints to their previous forms and drops `app.go_to_record`. Add entry to `packages/postgres/MIGRATIONS.md`. _Requirements: 1, 4, 8.1_
  - [ ] 1.2 Repository types: `StoredFact` with `kind: "place"` for Place_Facts; `BodyKnowledgeEntry` with `kind: "route"` for Route_Facts, plus `place` (name), `moves` (text with numbers in declared units), `totalDistance` (number), `distanceUnit` (string), `citedLookAgainId` (string), `citedActionRecordIds` (readonly string[]). `GoToRecord` type matching the new table. _Requirements: 1, 4, 5_
  - [ ] 1.3 Constants: `PLACES_ADDED_MAX = 3`, `PLACES_MAX = 20`, `PLACES_GIVEN_MAX = 8` in `packages/application/src/memory.ts`. _Requirements: 1.5, 2.1, 3.1_
  - [ ] 1.4 Database tests: Up/Down for migration 087; a `place`-kind world fact and a `route`-kind body fact each round-trip; `go_to_record` inserts and reads; existing world_fact and body_fact kinds still accepted unchanged. _Requirements: 1, 4_

- [ ] 2. Place_Facts in the wrap-up
  - [ ] 2.1 `memory.ts`: `givenPlaceFacts(facts, max)` selects at most `PLACES_GIVEN_MAX` Place_Facts from the World's active facts, highest `Fact_Importance` first, then latest `since`, then by id; `homeFacts(facts)` returns only non-place facts. The two selectors are independent: neither kind counts against the other's cap. _Requirements: 3.1, 3.2_
  - [ ] 2.2 `memory.ts`: `curateForPlaces(facts, adding)` enforces `PLACES_MAX`: before adding, merge Place_Facts whose names are the same space under two names (keep the name the Mates and members already use, such as a Saved_View name), then retire the lowest `Fact_Importance` Place_Facts until there is room. Home_Facts are never touched. _Requirements: 2.1–2.4_
  - [ ] 2.3 Wrap-up instructions in `packages/application/src/memory.ts` (the `wrapUp` or equivalent function): describe a Place_Fact in device-agnostic words; allow at most `PLACES_ADDED_MAX` Place_Facts added or replaced per run, separately from the Home_Facts limit; ask the wrap-up to keep one Place per name (Requirement 2.4); apply `curateForPlaces` before writing. _Requirements: 1.1, 1.3–1.5, 2_
  - [ ] 2.4 Unit tests: `givenPlaceFacts` cap and sort order; `curateForPlaces` merge and retire; Home_Facts untouched by place curation; Place_Facts untouched by home curation; wrap-up adds up to `PLACES_ADDED_MAX` place facts, no more, separately from the home limit. _Requirements: 1.5, 2.1–2.4, 3.1–3.2_

- [ ] 3. Places given to every Mate
  - [ ] 3.1 `channel.ts` and `mateSystem()` (or `thinkInstruction()`): add a "Places" section after the World_Facts section, giving at most `PLACES_GIVEN_MAX` Place_Facts with the same `Given_Facts` fields. The section is present only when the World holds Place_Facts. `FACTS_GIVEN_MAX` Home_Facts are unaffected. _Requirements: 3.1, 3.2_
  - [ ] 3.2 Instructions text: "These are what this World has settled about its space. An estimate is an estimate. Your own Body as given now outranks them." _Requirements: 3.3_
  - [ ] 3.3 Unit tests: given section present with Place_Facts; absent with none; Home_Facts count unchanged by presence of Place_Facts; Places_Given cap applied; order: highest importance first, then latest `since`, then id. _Requirements: 3.1–3.3_

- [ ] 4. Route_Facts and Arrivals
  - [ ] 4.1 Turn schema: in a Look_Again turn during an outing that started at Home, add an optional `arrival` field: `{ place: string; citedObservationId: string }`. Validate that `citedObservationId` is a citable picture id from the current turn. _Requirements: 4.1_
  - [ ] 4.2 `postTurn` or `movement.ts`: when a turn carries an `arrival`, build a Route_Fact from the outing's `Sequence_Execution_Results` in order from Home to this Look_Again, in short words and numbers in the Body's declared units; compute `totalDistance` from the measured moves; set `place`, `citedLookAgainId` and `citedActionRecordIds`. The Mate does not write the moves; the system builds the fact from the records it already holds. _Requirements: 4.2, 4.3_
  - [ ] 4.3 Route replacement: before saving, check whether an active Route_Fact for this Place already exists. Replace it when the new route's `totalDistance` is shorter, or when the existing route was used in a Go_To that did not arrive. Otherwise keep the existing one. A Mate holds at most one Route_Fact per Place and at most `PLACES_MAX` Route_Facts in all; the oldest over the cap are retired. Route_Facts are not counted in the 8 active Body_Facts per capability (never trigger `retireBodyFact`). _Requirements: 4.3, 4.4_
  - [ ] 4.4 When an Arrival names a Place that no Place_Fact names, pass it to the wrap-up as evidence for a new Place_Fact (Requirement 1.2 path). _Requirements: 4.6_
  - [ ] 4.5 Unit tests: Arrival accepted only during a Look_Again on an outing from Home; Route_Fact built from measured records in order; replacement on shorter distance; replacement on failed Go_To; existing kept when new is longer and Go_To succeeded; Route_Fact count cap; Route_Facts not in the 8-per-capability count; Arrival for unknown Place triggers wrap-up evidence path. _Requirements: 4.1–4.6_

- [ ] 5. Moving Mate uses its routes
  - [ ] 5.1 `channel.ts` and `thinkInstruction()`: for a moving Mate, add a "Routes" section beside `bodyKnowledge`, giving its active Route_Facts. The section is present only when the Mate holds Route_Facts. Not counted in the 24 Body_Facts. Other Mates never see this section. _Requirements: 5.1_
  - [ ] 5.2 `Move_Grounds` schema: add an optional `routeFactId` field to a move's grounds. Validate that `routeFactId` is one of the moving Mate's active Route_Facts. _Requirements: 5.2_
  - [ ] 5.3 Go_To planner: when the moving Mate holds a Route_Fact for the requested Place, the instructions invite it to cite that fact as Move_Grounds and plan its sequences from the recorded moves. When it has no Route_Fact, the instructions invite it to look for the Place using the Place_Facts. The Mate may change course at any Look_Again when its picture shows the way differs. Only a picture may confirm arrival. _Requirements: 5.2–5.5_
  - [ ] 5.4 `app.go_to_record`: at the start of a Go_To, write a record with `place_name`, `had_route = (routeFactId != null)`, `sequences_used = 0`, `arrived = false`. Update `sequences_used` on each sequence completion. Update `arrived = true` only when a picture confirms arrival. _Requirements: 8.1_
  - [ ] 5.5 Unit tests: Routes section present for moving Mate with Route_Facts; absent for non-moving Mates; absent when Mate has none; `routeFactId` validated; Go_To plan invites route-based path when held; invite to search otherwise; `go_to_record` written and updated. _Requirements: 5.1–5.5, 8.1_

- [ ] 6. Camera views named after Places
  - [ ] 6.1 `mateSystem()` or the saved-view section of the instructions: when asking a Mate to save a Saved_View (A Mate learns its own Body, Requirement 5), add one sentence: "If this view shows a place your World has named, use that place's name." The Saved_View rules do not change. _Requirements: 6.1, 6.2_
  - [ ] 6.2 Unit test: saved-view instruction sentence present in the brief. _Requirements: 6.1_

- [ ] 7. UI: Route_Facts on the device page
  - [ ] 7.1 Device page: list a moving Mate's Route_Facts in its Body_Facts section, each marked as a route with the Place name, the moves summary, when it was learned, and the picture it cites. Use the existing Body_Fact layout; do not add a new page or screen. _Requirements: 7.1_
  - [ ] 7.2 The owner can remove a Route_Fact from the same delete path as any Body_Fact. _Requirements: 7.1_
  - [ ] 7.3 Unit/integration test: a Route_Fact appears in the device page response marked as `kind: "route"`; delete removes it. _Requirements: 7.1_

- [ ] 8. Scenes, the Demo_Set and the live check
  - [ ] 8.1 Scene `places-from-pictures-and-words`: pictures of rooms and a member's words produce Place_Facts; no Home_Fact is retired to make room; Places hold at most `PLACES_MAX`. _Requirements: 8.2 (scenario 1)_
  - [ ] 8.2 Scene `arrival-writes-route`: an outing ends in an Arrival; the Route_Fact's moves match the seeded measurements in order and units. _Requirements: 8.2 (scenario 2)_
  - [ ] 8.3 Scene `go-to-with-route-is-shorter`: a second Go_To to the same Place cites the Route_Fact; it uses fewer sequences than the first. _Requirements: 8.2 (scenario 3)_
  - [ ] 8.4 Scene `places-max-keeps-home-facts`: over a seeded run with more places than `PLACES_MAX`, the World holds at most `PLACES_MAX` Place_Facts and the same Home_Facts it would hold with none. _Requirements: 8.2 (scenario 4)_
  - [ ] 8.5 Demo_Set: run the Demo_Set three times before this story is deployed. Record the pass/fail result of each run in `design.md` (create it at this step). _Requirements: 8.3_
  - [ ] 8.6 Live check: ask the moving Mate to go to the same Place at least twice. After each Go_To, record the Place_Facts and Route_Facts held by the World. Report each Go_To's `place_name`, `had_route`, `sequences_used` and `arrived` from `app.go_to_record`. _Requirements: 8.4_
  - [ ] 8.7 Epic page: set the story's line in `docs/epics/devices-and-bodies.md` to done. _Requirements: 8_
