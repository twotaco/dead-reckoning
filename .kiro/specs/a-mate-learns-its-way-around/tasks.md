# Implementation Plan: A Mate learns its way around

## Overview

Groups 1 to 10 build and check the whole story with no device, no deploy and no live account. Group 11 is the owner's. The groups are in build order: no task uses anything a later task adds. Exact names, texts and rules are in `design.md`.

Rules that hold for every group:

- **Start from `origin/main`.** Build on a fresh branch from `origin/main`. Nothing from PR #164 (`story/a-mate-learns-its-way-around-g1-g1`) is reused: it was built on the earlier design with tables of its own.
- **One migration for the whole story.** It is `packages/postgres/migrations/1762100000NNN_a_mate_learns_its_way_around.sql`, created in group 1 and changed by no later group. Never edit an older migration.
  - Its number is not fixed. Before group 1, give it the next number above every migration on `origin/main` and on every open branch (094 or later today), and check again before merging.
  - It deploys after decisions (087), clips (088, 093) and continuity (090), because node-pg-migrate refuses a migration numbered below one already run. Say so in the pull request.
- **Replaced SQL functions.** Each is an exact copy of its latest form with only `-- changed` lines different. The header names the migration each latest form came from.
- **No table, policy or grant on a table is added.** No existing row-level security policy changes. Every new function is `REVOKE ALL … FROM PUBLIC` and granted to the runtime role.
- **Stand-ins.** Every repository method a group adds or changes gets its stand-in in that same group: in `apps/api/scripts/scene-test.ts` and in the fakes of `apps/api/src/channel-work.test.ts`. Nothing is built as a stand-in for a later group.
- **Tests.** Do not change an existing test unless this story replaces the behaviour it checks. Say which tests changed and why.
- **Generic wording.** Instructions, scenes and tests name no particular Mate, World or device, only capabilities and registry terms (Requirement 8.5).
- **Each group ends with checks.** Run `npm run build`, `npm run lint` and `npm test`, with `POSTGRES_TEST_DATABASE_URL` set to a throwaway local PostgreSQL 15 or later, migrated from nothing. Report the number of tests that ran, and that the database tests ran.

## Tasks

- [ ] 1. The database: kinds on World_Facts and Body_Facts, and Go_To on the loop
  - [ ] 1.1 Migration: `app.world_fact` gains `kind` (default `'fact'`) and `place_name`, the place-named check, the `(organization_id, environment_id, kind, id)` key, the `replaces` key with kind (replacing `world_fact_replaces_same_world_fkey`), and the unique index of one active place per name, ignoring case. Replace `app.world_fact_retire_only()` (069) so it also guards `kind` and `place_name`. _Requirements: 1.3, 2.3_
  - [ ] 1.2 Migration: `app.body_fact` gains `kind` (default `'fact'`), `place`, `route_distance`, `route_unit` and `action_record_ids`, the route-fields check, the kind key, the `replaces` key with kind (dropping 080's auto-named `body_fact_organization_id_environment_id_replaces_fkey`), and the unique index of one active route per Mate, Body and place. Replace `app.learn_body_fact` (080) with `kind = 'fact'` in its duplicate check, its `replaced` check and its cap of 8. _Requirements: 4.3, 4.4, 4.5_
  - [ ] 1.3 Migration: `app.movement_loop` gains the six `go_to_` columns, their checks, and their World-scoped keys to `app.body_fact` and `app.observation`. _Requirements: 8.1_
  - [ ] 1.4 Migration: `app.start_go_to` and `app.record_arrival`, exactly as the design gives them, including:
    - the check that the outing started at Home, from the `undock` record;
    - the moves, which must be exactly the loop's measured sequences up to the Look_Again's action;
    - the replace rules, which leave the arriving loop out of "a Go_To that did not arrive";
    - the cap of 10 by `created_at DESC`, which never retires the new row;
    - setting the Go_To's arrival.

    _Requirements: 4.1–4.5, 5.5, 8.1_
  - [ ] 1.5 Down Migration, the reverse of Up:
    1. drop the two functions;
    2. drop the `movement_loop` Go_To columns, whose key points at routes;
    3. delete the route rows, restore 080's `learn_body_fact`, drop `body_fact_replaces_same_kind_fkey` and re-add `body_fact_organization_id_environment_id_replaces_fkey` as 080 declared it, and drop `body_fact`'s new index, constraints and columns;
    4. delete the place rows, restore the 069 trigger and its `replaces` key, and drop `world_fact`'s new index, constraints and columns.

    Add the migration's entry to `packages/postgres/MIGRATIONS.md`.
  - [ ] 1.6 `packages/postgres/src/world-isolation-manifest.ts`: the `world_fact` seed gains a replaced place chain, the `body_fact` seed a route row, and the `movement_loop` seed a Go_To with a held route and an arrival picture, so the suite probes every new key across Worlds. No table is added, so `migrations.test.ts`'s table count does not change.
  - [ ] 1.7 Database tests in `packages/postgres/src/a-mate-learns-its-way-around.integration.test.ts`:
    - Up, Down and Up again.
    - World_Facts: existing rows are `kind 'fact'`; a place cannot replace a fact, or a fact a place; two active places cannot share a name in any case; the trigger refuses a change to `kind` or `place_name`.
    - `learn_body_fact`: ignores routes for its duplicate, `replaced` and 8 checks.
    - `start_go_to`: own just-made proposal only, set once, holds the current route.
    - `record_arrival` refusals: another Body's picture; a Look_Again with no media; a picture older than 24 hours; a loop that did not undock; moves that skip or add a sequence.
    - `record_arrival` routes: a closed loop still found from its Look_Again; new, then shorter replaces, then longer kept, then replaced after a cited Go_To that did not arrive; the arriving Go_To never counts as failed; the 11th route retires the oldest and never the new one.
    - `record_arrival` Go_To: the arrival is set only for its own place.
    - Both functions refuse a principal other than the character agent under `character_write`.
    - `remove_body_fact` removes a route.

    _Requirements: 1.3, 2.3, 4.1–4.5, 7.1, 8.1_

- [ ] 2. Repositories: each lane reads and writes only its own kind
  - [ ] 2.1 `channel-repository.ts`:
    - `worldFacts`, `replaceWorldFact`, `retireWorldFact` and `#makeRoom` gain `kind = 'fact'`.
    - Add `WorldPlace`, `NewWorldPlace`, `PlaceKept`, `worldPlaces`, `keepWorldPlace` and `retireWorldPlace`. A same-name add becomes a replace. A name another place holds is refused. Room is made by lowest importance, then oldest, then id, never among the `protect` ids, under the facts' advisory lock.
    - Export `WORLD_PLACES_MAX` and `ROUTES_HELD_MAX` (10).

    _Requirements: 1.3, 2.1–2.3, 3.2_
  - [ ] 2.2 `channel-repository.ts` `crew`: `#knowledge` and `#withFactCounts` gain `kind = 'fact'`. Add `#routes` and `body.routes` (`RouteKnowledge`), newest first, at most `ROUTES_HELD_MAX`. _Requirements: 4.5, 5.1_
  - [ ] 2.3 `device-action-repository.ts`: add `outingOf`, `startGoTo`, `recordArrival` and `goTos`. `latestLoop` gains `goTo`, `bodyFacts` gains `kind`, `place`, `distance` and `unit`, and `savedViews` gains `id`. Every new method starts with `#assertScope`. _Requirements: 4.1–4.4, 7.1, 8.1_
  - [ ] 2.4 `world-repository.ts`: the device page's `body_facts` object, `DeviceBodyFact` (line 246) and `bodyFactsOf` (line 97) gain `kind` and `place`. Export the new types from `packages/postgres/src/index.ts`. _Requirements: 7.1_
  - [ ] 2.5 Stand-ins for every method in 2.1–2.4, in `scene-test.ts` and in `channel-work.test.ts`'s fakes. They follow the same lanes and rules in memory: the kinds kept apart, the same-name replace, room made by importance, one route per place, the replace rules, and the Go_To's arrival.
  - [ ] 2.6 Tests:
    - Integration: each method's World and Organization scope; Home_Facts are never read, retired or replaced by a place method, and the reverse; the device page lists a route with its place; `goTos` gives held and cited apart, and the sequences to the arrival.
    - Property 5 and the database half of property 7 (`a-mate-learns-its-way-around.property.integration.test.ts`).

    _Requirements: 1.3, 2.1–2.3, 4.4, 4.5, 7.1, 8.1_

- [ ] 3. Pure helpers: given places, place sources and measured routes
  - [ ] 3.1 `packages/application/src/memory.ts`: add `PLACES_MAX`, `PLACES_GIVEN_MAX`, `PLACE_HISTORY_GIVEN`, `PLACE_STILLS_GIVEN`, `GivenPlace`, `givenPlaces`, and `checkPlaceSources` (`sensed` only for given stills, `told_by_mate` only for Arrival lines, `saved_view` only for given views). The `Source` union (`memory.ts` line 11) gains `saved_view`, which `labelAccount` and `checkSources` never produce. `channel.ts`: `PLACES_ADDED_MAX` and `PLACE_NAME_MAX`. Add a test in `packages/postgres` (the application package is a dev dependency there) that `WORLD_PLACES_MAX` and `ROUTES_HELD_MAX` (group 2) equal `PLACES_MAX`. _Requirements: 1.2, 1.5, 2.1, 3.1_
  - [ ] 3.2 `packages/application/src/routes.ts` (new): `routeFromOuting`, with every refusal of the design, and `arrivalMark(request)`, the reader of a line's `request.arrival`. Export both from the package. _Requirements: 4.1, 4.2_
  - [ ] 3.3 Tests:
    - `world-places.property.test.ts`: properties 1, 2 and 4.
    - `routes.property.test.ts`: property 6.
    - Unit examples for `routeFromOuting`: partial steps, undock first, merged moves, a unit mismatch, a trimmed sequence, more than 300 characters.

    _Requirements: 1.2, 3.1, 3.2, 4.1, 4.2_

- [ ] 4. The places lane in the wrap-up's establish step
  - [ ] 4.1 `channel.ts`:
    - `EstablishInput` gains `places`, `placesMax`, `views`, `arrivals` and `stills`, all optional, so `channel.test.ts` (lines 325, 340) and `world-facts.property.test.ts`'s `input()` helper build unchanged.
    - `Established` gains an optional `places`, so the existing `establish` fakes stay as they are.
    - `BedrockChannelModel.establish` sends each still after the data, with its short id, as `speak` sends a picture.
    - `establishSchema` gains the `places` object, with its id enums and `PLACE_SOURCE_CLAIMS_SCHEMA`.
    - `validateEstablished` keeps the lanes apart, with their own caps, the same-name replace, and `placeClaims`.
    - `BedrockChannelModel.establish`'s output limit becomes 1,600.

    _Requirements: 1.1, 1.3, 1.5, 2.3_
  - [ ] 4.2 `short-ids.ts` `shortEstablish`: shorten and restore place ids, view ids and Arrival line ids; a still's id reuses its reading's `r` id; the still bytes are taken out before the input is JSON-stringified and sent as image blocks.
  - [ ] 4.3 `channel.ts` `ESTABLISH_SYSTEM`: append the design's paragraph, word for word. _Requirements: 1.1, 1.2, 1.4, 1.6, 2.2, 2.4_
  - [ ] 4.4 `channel-work.ts` `wrap_up`, inside the existing establish block and its `try`:
    - read places and Saved_Views;
    - build `arrivals` from Mate lines carrying an Arrival mark (`arrivalMark`);
    - read at most `PLACE_STILLS_GIVEN` stills: the Arrival lines' Look_Again pictures first, then shown pictures, newest first;
    - check place sources with `checkPlaceSources` (`sensed` only for a given still);
    - treat a missing `places` as empty;
    - retire, then keep, protecting the ids already kept;
    - log a refused place by name only.

    The facts lane is unchanged. _Requirements: 1.1–1.6, 2.1–2.3, 4.6, 7.2_
  - [ ] 4.5 Tests:
    - Property 3.
    - Unit: the schema's enums; a same-name add replaces; an add over three in either lane is dropped without touching the other.
    - `channel-work.test.ts`:
      - places kept from a given still and from a member's line;
      - a reading whose still was not given, or a picture note, is never a place's source;
      - a Mate line without the Arrival mark is never a place's source, and one with it is;
      - a Saved_View name as a source;
      - the stills sent are at most two, the Arrival's first;
      - a member's correction replaces a place;
      - two new places in one wrap-up with the World full never retire each other;
      - facts as before.

    _Requirements: 1.1–1.6, 2.3, 4.6, 7.2_

- [ ] 5. Every Mate is given the places
  - [ ] 5.1 `channel.ts`: `places?` in `MateTurnInput` and `ThoughtInput`, after `facts`. `channel-work.ts`:
    - `loadScene` reads `worldPlaces` and passes `givenPlaces`;
    - `speakInput` and `thoughtInput` pass them;
    - `turnInputsJson` adds the place items after the fact items.

    _Requirements: 3.1, 3.2_
  - [ ] 5.2 `HONESTY`: insert the `places` clause after the `facts` clause, word for word, and copy it into `.kiro/specs/mates-choose-when-to-speak/prompts.md` in the same commit (that file's own note says it no longer matches the code word for word). `NAMING_VIEWS`: append the design's sentence. _Requirements: 3.3, 6.1, 6.2_
  - [ ] 5.3 Tests:
    - A Thought and a line are both given `places`, after `facts`, absent when none are held.
    - The `facts` given are the same with and without places held.
    - The `NAMING_VIEWS` sentence is present.

    _Requirements: 3.1–3.3, 6.1_

- [ ] 6. Arrivals write routes
  - [ ] 6.1 `movement-loop-view.ts` `movementFor(repositories, environmentId, mate, sensed)`: sets `arrivable` from `outingOf` when `sensed` is its own Look_Again, carries a picture, and is from an outing that started at Home. It does not depend on `openLoop` or `bodyState`. Update both callers in `channel-work.ts`. _Requirements: 4.1_
  - [ ] 6.2 `channel.ts`:
    - `MateTurnInput.mate.movement.arrivable` and `MateTurn.arrival`;
    - `mateTurnSchema` offers `arrival` (`additionalProperties: false`, the picture's enum) when arrivable, on a `mustMove` turn too;
    - `validateMateTurn` keeps it only when arrivable, with the sensed picture, a line, and a 1 to 40 character name.

    _Requirements: 4.1, 5.5_
  - [ ] 6.3 `MATE_SYSTEM_MOVING`: append the design's arrival sentence, word for word, and copy it into `prompts.md` in the same commit. _Requirements: 4.1, 5.5_
  - [ ] 6.4 `channel-work.ts` `postTurn`: post the line with `request.arrival`. After `learnAndName`, and before the `turn.search` block (which returns early) and the proposal, run `keepRoute`: `outingOf`, then `routeFromOuting` with the Body's declared units from `movement.steps`, then `recordArrival`. A refusal is told to the Mate alone in one private result Perception. _Requirements: 4.1–4.4, 4.6, 4.7_
  - [ ] 6.5 Tests:
    - Property 8, the `arrival` half.
    - Unit: the schema offers `arrival` on a `mustMove` Look_Again turn and not on any other turn; the schema and validator leave `arrival` out when `sensed.image` is absent; the validator drops a wrong picture, no line, a long name, or not arrivable.
    - `channel-work.test.ts`: an Arrival after `settleLookAgain` closed the loop still writes the route; a turn that arrives and ends the loop writes it before the loop ends; a refused route is told privately and the line and proposal stand; the line carries the mark the wrap-up reads (group 4's reader).

    _Requirements: 4.1–4.7, 5.5_

- [ ] 7. The moving Mate uses its routes, and a Go_To is recorded
  - [ ] 7.1 `channel.ts`: `MateTurnInput.mate.routes` (`RouteEntry`). `channel-work.ts` `mateSide` gives routes only to a Mate with `movement`: every active route, newest first (at most `ROUTES_HELD_MAX`, 10). `turnInputsJson` adds the route items. _Requirements: 5.1_
  - [ ] 7.2 `channel.ts`:
    - `givenIds` gains route ids for a moving Mate, so `grounds` may cite one;
    - `propose.destination` goes in `MATE_TURN_SCHEMA_BASE`, kept by `mateTurnSchema` on a `mustMove` turn too;
    - `movementProposal` keeps `destination` on sequence proposals, trimmed to 40 characters.

    `movement-loop-view.ts` `groundLabels` labels routes. _Requirements: 5.2, 5.3_
  - [ ] 7.3 `channel-work.ts` `postTurn`: call `startGoTo` inside the same transaction as `proposeBoundedMovement` when the proposal has a `destination`. _Requirements: 8.1_
  - [ ] 7.4 `MATE_SYSTEM_MOVING`: insert the design's Going to a place sentences before the arrival sentence, word for word, and copy them into `prompts.md` in the same commit. _Requirements: 5.2–5.5_
  - [ ] 7.5 Tests:
    - Property 8, the `destination` half.
    - Unit: no other Mate is given routes; routes are not counted in the 24; every active route is given; `grounds` accepts a route id and stores its label; `destination` is dropped on `endLoop` and kept on a `mustMove` turn.
    - `channel-work.test.ts`: the Go_To starts with its held route and is refused with its proposal; a Go_To ended by `stopLoop`, by `end_movement_loop` and by the board's `returned` is ended in `goTos` with no arrival.

    _Requirements: 5.1–5.5, 8.1_

- [ ] 8. The device page and the loop card
  - [ ] 8.1 `BodyFactView` gains `kind` and `place` in both declarations: `apps/api/src/animates-world.ts` (line 220) and `apps/mission-control/src/Platform.tsx` (line 607). `BodyKnowledge.tsx` labels a route `Route to <place>`, with its moves, when it was learned, its picture and today's Remove. _Requirements: 7.1_
  - [ ] 8.2 `MovementLoopView` gains `goTo`, from `latestLoop`. The existing loop card shows the Go_To line. _Requirements: 8.1_
  - [ ] 8.3 Tests: `body-knowledge.test.tsx` and `body-knowledge-page.test.ts` show a route and remove it; the loop card shows a Go_To that arrived, and one that did not. _Requirements: 7.1, 8.1_

- [ ] 9. Scene evals
  - [ ] 9.1 `scene-test.ts`:
    - a seeded Look_Again can give the first move's result an `undock` record and steps in the Body's declared units;
    - a scene can set the moving Body's step rules;
    - a scene can seed Place_Facts at its start (used by 10.2's place-load run);
    - the run's results include the Place_Facts, Home_Facts, routes and Go_Tos at the end.
  - [ ] 9.2 Four scenes in `apps/api/scripts/scenes/`, with checks in code in `scene-demo-checks.ts`, run through the real Channel with seeded pictures and movement results (Requirement 8.2):
    - `places-from-pictures-and-words.json`: pictures of parts of a home and a member's words become Place_Facts, and no Home_Fact is retired or replaced to make room.
    - `arrival-keeps-a-route.json`: an outing from Home ends in an Arrival, and the route's moves and distance equal `routeFromOuting` over the seeded measurements.
    - `second-go-to-follows-the-route.json`: a second Go_To to the same Place cites the route in its grounds and uses fewer sequences than the first, by `goTos`. The looks are seeded, so the seeds decide how many sequences each Go_To uses: "fewer sequences" is a property of the scene file, not evidence. The only evidence in this scene is that the second Go_To's first move follows the route's measured moves (the same directions, in order, each drive and turn within 20 percent). The real proof that a route helps is the owner's live check (11.2).
    - `more-places-than-the-limit.json`: a seeded run names more places than Places_Max. The World holds at most Places_Max Place_Facts, and no Home_Fact is retired or replaced by a place change, so the Home_Facts it holds are the ones the facts lane alone kept. Property 1 shows the same without a model.

    _Requirements: 8.2_
  - [ ] 9.3 Run each new scene once and fix what fails before group 10.

- [ ] 10. Cost, the Demo_Set, and the epic
  - [ ] 10.1 Before, on `origin/main`: run the Demo_Set three times. Record the mean input tokens of a Thought, a line and an establish call, and the cost per run, from the scene runner's `usage`. Then read the 24 hours before deploy from `read_turn_facts` (the mean `timing.inputTokens` of Mate lines) and from `read_spend`. Fill the "Before" column of design.md's cost table. _Requirements: 8.3_
  - [ ] 10.2 After, on the story branch: run the Demo_Set three times. It must pass all three (Requirement 8.3). Record each run in design.md's Demo_Set table, the same token measures in the "After" column, and the four new scenes' results. Then run one Demo_Set scene with no places and with 10 seeded Place_Facts, and record both, because the Demo_Set holds no places.
  - [ ] 10.3 Only after 10.2 passes, set the story's line in `docs/epics/devices-and-bodies.md` to done, with the date and the Demo_Set result.

- [ ] 11. (Owner) Deploy and the live check
  - [ ] 11.1 (Owner) Deploy after decisions (087), clips (088, 093) and continuity (090) are deployed. Run the production migration.
  - [ ] 11.2 (Owner) Live check: ask the moving Mate to go to the same Place at least twice. After each Go_To, record:
    - the Go_To from the loop card (Place, held and cited route, sequences, arrived);
    - the Place_Facts from `read_turn_facts`;
    - the Route_Facts from the device page.

    _Requirements: 8.4_
  - [ ] 11.3 After deploy, read the 24 hours after from `read_turn_facts` and `read_spend`, and fill the live "After" rows of design.md's cost table.
