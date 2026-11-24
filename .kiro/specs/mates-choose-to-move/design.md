# Design Document: Mates Choose to Move

## Overview

This story adds a Movement_Loop around the bounded movement capability: look, choose a move, move, look again. It changes three places, and each change is small:

1. **The Channel** (`packages/application/src/channel.ts`, `apps/api/src/channel-work.ts`). It tells a Moving_Mate what it can do and see, accepts a movement proposal with its Move_Grounds, lets the Director ask for a move or a Look with cited grounds, and wakes the Moving_Mate with each Look_Again.
2. **The device action rules in PostgreSQL** (`app.propose_device_action` and its repository). They link sequences into a loop, apply the Move_Budget, and treat a Loop_Request as approval for the whole loop.
3. **The Local Device Agent** (`packages/device-agent/`). It refuses a stale Continuation_Sequence and takes a Look_Again after every sequence.

It adds no validation of steps, no session state, no return behaviour and no guard logic. Bounded Movement from Mates validates and runs each sequence. Safe Return Home owns the Movement_Session and every route home.

```text
member or Director ──▶ Moving_Mate turn ──▶ proposal + Move_Grounds ──▶ device action (loop link, budget, approval)
        ▲                                                                        │
        │                                                                        ▼
  Channel wake ◀── Look_Again Observation ◀── Local_Device_Agent ◀── Bounded Movement sequence in the
  (own picture)     (still + measured result)  (stale check, look)    Safe Return Home Movement_Session
```

### Dependency on Safe Return Home and Bounded Movement

This design assumes the three changes listed in the requirements introduction:

- A sequence that completes every step, or that a guard stops, while its loop is open, leaves the Movement_Session waiting away from Home.
- A Continuation_Sequence is admitted into that waiting session.
- `movement_ended` carries whether the loop continues.

These changes are built in this story (task 5.0, Requirement 9), by owner decision on 2026-11-17. There is no one-sequence fallback. `movement_ended(session, reason, loop)` waits only for a sequence whose reason is `complete` or `guard_stop` with `loop="continue"` (changed 2026-11-24: `guard_stop` added); a waiting session stays in the moving phase with a durable `loop_waiting` transition, so the Idle_Timeout, battery polling and restart recovery apply to it unchanged. `admit` with `continuesActionId` joins that session, and its Step_Completions number on from the loop's earlier ones. The board's next movement status report that says the Body is returning or back closes the cloud's open loop (`app.close_returned_movement_loop`).

## Architecture

### One loop, step by step

1. A member asks a Mate to find something, or the Director asks a Moving_Mate to move with cited grounds, or a Mate decides on its own from an Observation.
2. The Moving_Mate's turn proposes an Ordered_Bounded_Sequence with Move_Grounds, purpose and intended observable result. The Channel checks the grounds and passes the sequence unchanged to Bounded Movement validation and binding.
3. `app.propose_device_action` records the sequence and links it to the open loop, or starts a new loop. It checks the Move_Budget and decides approval: by Loop_Request, by Live World rules, or by waiting for a person.
4. The agent claims the action. For a Continuation_Sequence, it first checks that the Movement_Session it was planned in is still waiting away from Home. If it isn't, the agent reports the sequence as stale and requests no movement.
5. Bounded Movement runs the sequence in the Safe Return Home session and calls `movement_ended`.
6. The agent takes one Look_Again: a still from the Image_Sense if the Body has one, plus the terminal reason and the measured distance and turn. It sends this as an Observation linked to the action.
7. The Look_Again wakes the Moving_Mate with its own picture. The Mate proposes the next sequence, shows the picture, reports what it found, or ends the loop.
8. When the loop ends, the agent tells Safe Return Home, which returns the Body.

Changed 2026-11-24: a guard stop on the way out stops that sequence and blocks its further propulsion (`guardStopped` in the session), then waits like a completed one; a stop that did not take always returns. A new sequence that starts on the Home Base undocks first (see the Local Device Agent below). A picture or other non-movement action between moves leaves the loop open, and going home ends it.

### Where each rule lives

| Rule | Where |
|---|---|
| Move_Grounds must cite something the Mate was given | `validateMateTurn` |
| Director's move or Look request must cite grounds and name a capable Mate | `validateDirectorChoice` |
| Move_Budget, one open loop per Body, loop approval | `app.propose_device_action` (database) |
| Stale Continuation_Sequence | Local Device Agent, before `ReturnSupervisor.admit` |
| Look_Again after every sequence | Local Device Agent, after `movement_ended` |
| Valid steps and totals | Bounded Movement from Mates |
| Waiting away, Idle_Timeout, return, Home | Safe Return Home |

## Components and Interfaces

### Channel types (`packages/application/src/channel.ts`)

`Ability` gains an optional `facing` for an Image_Sense, read from the Body's configuration:

```ts
export type Ability = Readonly<{
  what: string;
  working: boolean;
  id?: string;
  /** For a sense that takes pictures: which way it points relative to the Body's front. */
  facing?: "forward" | "rear" | "left" | "right" | "up" | "down";
}>;
```

`MateTurnInput.mate` gains an optional `movement` block. It is present only for a Moving_Mate:

```ts
movement?: Readonly<{
  /** From Bounded Movement's reported status (its Requirement 5.6), in plain words. */
  limits: readonly string[];
  /** From Safe Return Home's reported status. */
  /** "stuck" (added 2026-11-24): the session is alerted, so its return failed. It was reported as "home". */
  bodyState: "home" | "waiting_away" | "returning" | "stuck" | "unknown";
  loop: Readonly<{
    used: number;
    budget: number;
    /** Each completed sequence's measured result, oldest first, in plain words. */
    moves: readonly string[];
  }> | null;
}>;
```

`MateTurn.propose` widens to carry a sequence and its grounds:

```ts
propose: Readonly<{
  action: string;
  seconds: number;
  /** For the movement capability only: the steps exactly as Bounded Movement accepts them. */
  sequence?: BoundedMovementSequence;
  /** Ids of Observations or Channel_Messages the Mate was given this turn. */
  grounds?: readonly string[];
  /** What the Mate expects or hopes to see afterward; for an Exploratory_Move, the question and what it hopes to see. */
  intendedResult?: string;
  /** True to end the open Movement_Loop instead of moving. */
  endLoop?: boolean;
}> | null;
```

`DirectorChoice` gains an optional ask:

```ts
ask?: Readonly<{
  kind: "move" | "look";
  grounds: readonly string[];
  question: string;
}> | null;
```

### Validators

`validateMateTurn` keeps its existing rules and adds three:

- When `propose.action` is the movement capability (`local.action.bounded-movement-sequence`), it requires `sequence`, at least one `grounds` id, and `intendedResult`. Each `grounds` id must be in the turn's given set: the `sensed` Observation id and the ids of the `recent` lines. Unknown ids are removed. If none remain, the proposal is dropped, the words are kept, and a Validator_Rescue is counted.
- It never edits `sequence`. A sequence that is too long or has the wrong shape is refused later by Bounded Movement's validation, so there is one place that defines a valid sequence.
- `endLoop: true` is kept only when the Mate has an open loop.

`validateDirectorChoice` keeps `ask` only when all three hold:

- `kind` is "move" and the chosen Mate is a Moving_Mate, or `kind` is "look" and the chosen Mate's Body has a working Image_Sense.
- At least one `grounds` id is in the Director's `recent` lines or `readings`.
- `question` is non-empty.

Otherwise it drops `ask`, keeps `mateId` and `request`, and counts a Validator_Rescue.

### Instructions

The Mate instructions in `BedrockChannelModel` gain one paragraph for Moving_Mates. It tells the Mate:

- to move only for a reason it can point to;
- to cite that reason;
- to say what it hopes to see;
- to use its camera's facing to choose a direction;
- to look before choosing again;
- to end the loop when it has found the thing or has nothing more to try.

Added 2026-11-24 (Requirement 1.7): plan to fit the limits and the moves left; at Home the device backs off and turns around by itself before the first step; after a sensor stop the loop is still open, so back up, turn or try another way; don't turn or back into Home when the Look_Again says it is close; other actions are allowed while the loop is open, but waiting too long sends the Body home; ending the loop sends it home by itself; if stuck, say so and ask a person for help or ask it to go home. The sentence that another action ends the loop is gone.

The Director instructions gain one sentence: it may ask a Moving_Mate to move or a Mate with a camera to look, citing what prompted the ask and the question, even when the result is uncertain.

The output JSON schemas add the new optional fields with `additionalProperties: false`.

### Channel work (`apps/api/src/channel-work.ts`)

- `mate_turn` builds the `movement` block from the latest reported Bounded Movement and Safe Return Home status and the open loop row. It passes `sequence`, `grounds`, `intendedResult` and `endLoop` to `deviceActions.propose`.
- `director_turn` passes `ask` into the woken Mate's job payload as its `request`, with the question and cited grounds in plain words. Under the existing rule the Director ever only points; the Mate decides.
- A Look_Again Observation (`local.telemetry.look-again`) always wakes its own Body's Mate with `wake: "trigger"`. It is declared with an always-fire trigger, so no owner trigger setting can silence it.
- `settleLookAgain` links the Look_Again to its action and closes the loop only when the terminal reason is something other than `completed` or `guard_failure` (`not_completed`, or `stale`). A Look_Again whose picture failed (`lookFailed`) leaves the loop open; `look_failed` is no longer used to close one (changed 2026-11-24).
- `asksToStop` matches only stop, halt, freeze, come back, come home, go home and return home. Subtler wording is the Mate's to read in its turn (changed 2026-11-24: "abort", "cancel", "enough" and "go back" were dropped).

### Device action rules (database)

A new migration extends the action table and `app.propose_device_action`. Columns:

```text
device_action
  movement_loop_id        uuid, null for non-movement actions
  continues_action_id     uuid, the loop's previous sequence, null for the first
  move_grounds            jsonb, ids and short labels
  intended_result         text
  look_again_observation_id  uuid, set when the Look_Again arrives

movement_loop
  id, environment_id, provider_id, mate_id
  started_at, ended_at, end_reason
  budget                  the World's Move_Budget when the loop started
  used
  loop_request_message_id null unless a Loop_Request started it
  approval                'loop_request' | 'live_world' | 'per_sequence'
```

The function's rules are:

- **Start or continue.** A movement proposal continues the Body's open loop when one exists, its last movement's `terminalReason` is `complete` or `guard_stop` (whatever its `command_status`), and that movement finished less than 300 seconds ago. Otherwise the open loop ends (`idle_timeout` or `not_completed`) and the proposal starts a new loop. There is never more than one open loop per Body: a partial unique index on `movement_loop (provider_id) WHERE ended_at IS NULL` enforces this.
- **Other actions in a loop** (changed 2026-11-24, migration `1762100000083`). A picture or any other non-movement action leaves the open loop as it is and is not linked to it; the next move continues from the loop's last movement action. Going home (the dock action) ends the loop with `end_reason = 'ended_by_mate'`. The 300-second window (was 120) is longer than the longest Idle_Timeout, so the board's own Idle_Timeout decides first.
- **Budget.** When `used` equals `budget`, the proposal is refused with `not_allowed` and a message the Channel passes back to the Mate.
- **Approval.** The first sequence follows the existing rules. If `askedIn` is a Loop_Request, the loop records `loop_request` and every continuation is approved by it. If the World is live and inside its hours, every continuation runs as a tested action. A loop started in a live World records `live_world`, and that covers its own next moves as a Loop_Request does (changed 2026-11-24). Otherwise each continuation waits for a person (Requirement 6.5).
- **Unasked acts.** Without a person, a loop starts or continues only as a tested action in a Live World inside its hours, and only when nothing else is waiting or running for the Body.
- **Stop.** A member's stop request (`stopLoop(environmentId, providerId)`) ends the loop with `end_reason = 'stopped'` and declines its waiting continuation.

The World's `move_budget` setting is stored with the World's other settings. It is validated against the range in the acceptance proof: 1 to 50, default 20 when the World doesn't say (changed 2026-11-24: was 1 to 20, default 10). `app.move_budget` and `MOVE_BUDGET_MOST`/`MOVE_BUDGET_DEFAULT` in the World setup repository hold the same numbers, and the World page field allows 1 to 50.

### Local Device Agent (`packages/device-agent/`)

A small `movement_loop.py` sits between the claimed action and Bounded Movement.

```python
class MovementLoop(object):
    def run_sequence(self, action):
        """Stale check, run through Bounded Movement, then Look_Again. Returns the factual result."""
```

- **Stale check.** A continuation action carries `continuesActionId`. The agent keeps, in memory and in Safe Return Home's session state, the action id of the last sequence in the waiting session. If the session isn't waiting away from Home, or its last action id differs, the agent reports `stale` and requests no Propulsive_Movement_Effect. This holds after a restart too, because Safe Return Home's recovery always starts return. A planned continuation is therefore never run from Home.
- **Run.** The agent calls Bounded Movement's executor with the loop's continue-or-end intent. The executor passes the intent to `movement_ended`. "Continue" applies only when every step completed or a guard stopped the sequence, and the action did not ask to end the loop.
- **Undocking** (added 2026-11-24). In `BoundedSequenceExecutor`, `_should_undock` is true for a new sequence (not a continuation) when the Driver's `on_home_base` says the Body is on its Home Base, and the policy has a reverse guard, whatever the Mate's first step. `_undock` then runs a 250 mm straight reverse and a 180° turn at 100 mm/s as steps of their own, under the same guards, before the Mate's steps. Their measurements go in the result's `undock`; the Mate's own steps keep positions from 1, and the session's Step_Completions number on after the undock steps.
- **Home zone** (added 2026-11-24). In a session that began on the Home Base, the executor keeps the session's route so far (its own completions, and for a continuation the route the agent reads with `return_home.route_so_far`, marked by `return_home.note_departed_home` after an undock). Within `HOME_ZONE_MM` (200) of the zero origin no turn starts, and a straight step is stopped once it brings the Body nearer; either is an ordinary `guard_stop` whose reading has the condition `homeZone`, so the Pi, the database and the Channel need nothing new. The result carries `homeZone`, and the Look_Again says it stopped short of its home.
- **Look_Again.** After `movement_ended` returns, and only once the Driver reports the Body stopped, the agent takes one still with the existing `CAMERA_LOCK` and still tool when the Body has a camera. It sends one `local.telemetry.look-again` Observation with `askedFor` set to the action id. The Observation carries the terminal reason, the measured distance and turn from the Sequence_Execution_Result, and the still. If the still fails, the Observation says so (`lookFailed`) and the loop goes on. If the Observation cannot be delivered, the agent tries once more, and then ends the wait (`end_waiting(..., "look_again_undelivered")`) so Safe Return Home returns the Body (changed 2026-11-24: a failed still ended the loop, and delivery was not retried).
- **Near Home** (added 2026-11-24). When the Driver has `dock_nearby`, the Look_Again carries `dock: "close"` or `dock: "in view"`, and its summary says so. The summary also says when the Body undocked by itself and when a step was measured part-way.
- **Go home while waiting** (added 2026-11-24). When the dock action arrives while a session waits away from Home, `send_home` ends the wait through Safe Return Home (`end_waiting(..., "loop_ended")`), which returns the Body by its own return method, instead of sending a separate dock command.
- **End.** An `endLoop` proposal is a zero-step action. The agent runs no movement and calls `movement_ended` with "end". Safe Return Home then returns the Body.

### World page (`apps/mission-control/src/MakerPages.tsx`)

The Body card's Bounded movement section adds a Movement_Loop line. It shows the Moving_Mate, used and budget counts, Safe Return Home's body state, the latest Look_Again picture, and, after the loop ends, its end reason. The owner's World settings gain the Move_Budget field with its range.

## Data Models

The loop row and the action columns above are the only new persistent data. The Look_Again is an ordinary Observation, with its still stored like any other. The Movement_Session stays in Safe Return Home's local store. The cloud only knows the loop and its actions, never the route.

Look_Again Observation payload:

```json
{
  "capability": "local.telemetry.look-again",
  "askedFor": "action-id",
  "terminalReason": "completed | guard_failure | hard_limit | execution_failure | stop_failure | stale",
  "measured": { "linearDistance": { "value": 487, "unit": "millimetres" }, "turn": { "value": 46.5, "unit": "degrees" } },
  "facing": "rear",
  "dock": "close | in view (absent when neither)",
  "lookFailed": "true, present only when the picture could not be taken",
  "summary": "Moved back 487 mm and turned 46.5° left; the stool is now centred, about a metre away."
}
```

The `summary` gives the measured facts only. What the picture shows is for the Mate to say.

## Correctness Properties

*A property is a behavior that must hold for all valid generated executions. These properties cover the validators and the loop rules. The Channel wiring, database function, agent, and page are covered by example and integration tests.*

### Property 1: A move proposal survives only with grounds the Mate was given

For any turn input and model output, a movement proposal survives `validateMateTurn` only when it keeps at least one grounds id from the turn's given set and has an intended result; its sequence is never changed; and every dropped proposal is counted as exactly one Validator_Rescue.

**Validates: Requirements 2.1, 2.2, 2.3, 2.5**

### Property 2: A Director ask survives only for a capable Mate with grounds and a question

For any Director input and output, `ask` survives only when its kind matches a working capability of the chosen Mate's Body, it cites at least one given id, and its question is non-empty; otherwise `mateId` and `request` are unchanged and one Validator_Rescue is counted.

**Validates: Requirements 3.1, 3.2, 3.3, 3.5**

### Property 3: A loop never exceeds its budget or overlaps another

For any sequence of proposals, stops, and loop endings across Bodies, every Body has at most one open loop and at most one waiting or running sequence, and no loop records more sequences than the budget it started with.

**Validates: Requirements 5.1, 5.2, 5.3, 5.8**

### Property 4: A Loop_Request approves exactly its own loop

For any interleaving of Loop_Requests, unasked proposals, Live World hours, and loop endings, a continuation is approved without a person only when its loop started from a Loop_Request or started in a Live World inside hours (changed 2026-11-24: such a loop covers its next moves without checking the hours again); it is never approved by a Loop_Request from an ended loop; and an unasked loop starts without a person only in a Live World inside hours.

**Validates: Requirements 6.1, 6.2, 6.3, 6.4, 6.5**

### Property 5: A stale continuation never moves

For any Movement_Session state history, including restarts, return, and replacement, a Continuation_Sequence results in a Propulsive_Movement_Effect only when its session is waiting away from Home and its previous action id matches the session's last sequence.

**Validates: Requirements 5.4, 5.5**

### Property 6: Every sequence in a loop is followed by exactly one Look_Again

For any terminal reason and camera outcome, each sequence in a loop produces exactly one Look_Again, after the final Stop_Effect and before any later propulsion; it links to the sequence's action; a Look_Again whose picture failed leaves the loop open; and one that cannot be delivered after one retry ends the loop (changed 2026-11-24).

**Validates: Requirements 4.1, 4.2, 4.3, 4.7, 5.6**

## Error Handling

| Failure | Behaviour |
|---|---|
| Proposal without valid grounds | Proposal dropped, words kept, Validator_Rescue counted |
| Sequence invalid under Bounded Movement | Refused there before approval; the Mate hears why |
| Move_Budget reached | Refused before approval; the Mate is told the loop is at its limit |
| Another sequence waiting or running | Existing `busy` refusal |
| Continuation dispatched after return started or after a restart | Reported `stale`; no movement; loop ends |
| Look_Again still fails | Factual Observation without a picture (`lookFailed`); the loop goes on (changed 2026-11-24) |
| Look_Again never reaches the cloud | Retried once. Then the agent ends the wait and Safe Return Home returns the Body. The loop row is closed when the agent next reports status. |
| A guard stops a sequence on the way out | The Body stops; the causal reading is saved; the loop stays open and waits for the Mate's next move (changed 2026-11-24). A stop that did not take starts return. |
| A picture or other action between moves | Runs on its own; the loop stays open (changed 2026-11-24) |
| Idle_Timeout expires while the Mate is deciding | Safe Return Home returns the Body; any later continuation is stale |
| Member stops the loop | Loop ends; the waiting continuation is declined; an already-running sequence finishes under Bounded Movement's stop rules |

## Testing Strategy

### Property-based tests

Use the workspace's existing property-testing setup in TypeScript for Properties 1 to 4, and a development-only property library in Python for Properties 5 and 6, with at least 100 cases each. Tag each test `Feature: mates-choose-to-move, Property {n}: {title}`.

### Unit and example tests

- `validateMateTurn` and `validateDirectorChoice` examples for each drop reason, and a Validator_Rescue count of exactly one per drop.
- The instructions mention grounds, facing, and ending the loop, and the output schemas reject unknown fields.
- A Look_Again payload holds the measured facts and no interpretation.

### Database integration tests

Run these with `POSTGRES_TEST_DATABASE_URL` set against a throwaway database with migrations applied:

- the one-open-loop index;
- budget refusal;
- Loop_Request approval for continuations only within its loop;
- a Live World continuation without a person;
- per-sequence approval otherwise;
- an unasked loop refused outside a Live World's hours, and while another action is waiting or running;
- stop declining a waiting continuation.

### Agent integration tests

Use fake Drivers and the real Safe Return Home supervisor to cover:

- a stale continuation after return, after a restart, and after session replacement;
- a Look_Again after every terminal reason;
- a failed still leaving the loop open, and an undelivered Look_Again retried once and then ending it;
- a guard stop leaving the session waiting, and a failed stop returning;
- undocking from the Home Base, skipped for a continuation or a first straight reverse;
- an `endLoop` action starting return without movement.

### Scene evals

Add a `moving-search` Scene_Fixture: a member asks the Moving_Mate to find an object, and seeded Look_Agains (with stills from the rhino run evidence folder) answer each move. Add Code_Checks for grounds-less proposals, budget refusals, and ignored Look_Agains, and a Judge criterion for whether each move followed from what was seen.

### Supervised Roomba check

With the Roomba 960 on the floor and the camera facing as configured:

- repeat the rhino run through the Channel, with one Loop_Request;
- confirm a picture after every move;
- confirm the Mate ends the loop when it finds the stool;
- confirm Safe Return Home brings the Body home;
- confirm the World_Page shows every move, its grounds, and the picture after it.

## Key Decisions

| Decision | Choice | Why |
|---|---|---|
| Who validates steps | Bounded Movement only | One definition of a valid sequence |
| Where loop rules live | The database function that already enforces action rules | Same place as `busy` and approval |
| Stale continuations | Refused on the device | Only the device knows whether the Body is still where the plan assumed |
| Loop approval | One Loop_Request approves the loop up to its budget | The rhino run was one instruction and about ten moves; approving each would make the loop unusable |
| Unasked movement | Only in a Live World inside its hours, one action at a time | How often a Body moves unasked is the Director's and the Mates' judgment, not a timer |
| Second viewpoint | The Director may ask any Mate with a working camera to look | Optional, never required for a move |
| What the Look_Again says | Measured facts only | The Mate interprets the picture in its own voice |
