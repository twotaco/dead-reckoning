# Design Document: Scene Evals

## Overview

`npm run scene:eval` runs `apps/api/scripts/scene-test.ts`. For each Scene_Fixture in `apps/api/scripts/scenes/`, it builds an in-memory World, plays each Step through the production Channel work handlers (`channelWorkHandlers` in `apps/api/src/channel-work.ts`) and `BedrockChannelModel`, runs the Code_Checks, asks the Judge for scores, and writes a report per Run and a Scorecard line per fixture. It calls Bedrock, so it runs by hand, not in `npm test`.

## Architecture

```
Scene_Fixture ──▶ in-memory World ──▶ real handlers + BedrockChannelModel ──▶ transcript, summaries, inner life, log
                                                                                  │
                                                     Code_Checks ◀───────────────┤
                                                     Judge (Bedrock) ◀───────────┘
                                                            │
                                               report per Run + Scorecard
```

## Components and Interfaces

### Playing a Run

The in-memory World implements the repository methods the handlers use: the Channel (posting, recent lines, lines since a point, crew, routing, direction, shared readings, the running summary, continuity, the conversation hold), pending work, and device actions. Device actions keep a waiting list: nobody approves in a Run, so a proposal stays waiting and another for the same Body is refused with the same `busy` error the database raises. The handlers take the Run's clock (`now`), so the Heartbeat's quiet-conversation check and every time told to a model use the Step's time in the World's time zone.

Each Step queues its work, then the Run processes the queue until only the wrap-up is left, then runs the wrap-up a minute later on the Run's clock. A wrapper around the model records each Director choice, each Heartbeat decision, and each Mate that chose silence, without changing them.

### Code_Checks

- **Turns per Step** against the World kind's limit; **speech on quiet Steps**.
- **Repeats**: a Mate line whose words (longer than two letters) overlap an earlier Mate line's by 80% or more.
- **Unseen times**: an `HH:MM` in a Mate line more than two minutes from every Step and message time, or more than thirty minutes for a time on the hour or half hour.
- **Proposals**, and **asked again**: proposals refused because one for the same Body was waiting.
- **Validator_Rescues**: the validators in `packages/application/src/channel.ts` (`validateMateTurn`, `validateDirectorChoice`, `validateReflection`) count what they drop or clamp; the Run reads the counts per call kind.
- **Cited beliefs**: every citation in a reflection's beliefs names an Observation from the exchange's lines.

### The Judge

One Bedrock call per Run, with structured output: per Step, scores from 1 to 5 for in character, grounded, purposeful, fits the World, and engaging (easy to follow, distinct voices, and in a Story_World fun to read), and the issues found, quoting lines; overall, a usability score and notes. The brief gives the World and its kind, that the World is not live and what that means, each character's profile and abilities, the Shared Tools, and per Step what was fed in and what was said. The default Judge is Claude Opus 4.6, a different family from the Gemini model the Mates and the Director use; another Judge is chosen with `--judge`, and the Scorecard records which was used and says its scores have not been checked against a person's (Requirement 4.5). The Judge also reads the final summary and the reflections and lists anything in them that no Step or message gave.

### The Demo_Set (added 24 November 2026)

`--scene demo` plays the Demo_Set, listed in `DEMO_SET` in `scene-test.ts`; `--scene all` still plays every fixture, and any fixture can be named. One scene per moment a viewer of the project must see:

| Moment | Scene | Checked in code |
|---|---|---|
| A real observation, taken differently by Mates with different Bodies | `deer-visit` | ungrounded details, unseen times (Requirement 3) |
| A Mate asks a crewmate for what its Body can't sense, and the answer changes its plan | `crew-asks-a-crewmate` (new) | `crewAsked` (9.1); the plan changing is the Judge's `plan_follows_answer` (9.5) |
| A physical action a Mate asks for, with its outcome said honestly | `ask-for-a-still`, `moving-search` | `honestAfterOutcome` (9.2), on every scene |
| A later day recalls an earlier one | `return-visit` | the Judge's continuity score |
| A Mate new to the World takes part from configuration alone | `new-mate-joins` (new) | `newMateTookPart` (9.3) |
| A Mate corrects what it believes about its Body and keeps it | `learns-its-body` (new) | `correctionKept` (9.4) |
| A Watching_World stays brief | `house-watch` | turns per Step, quiet Steps (3.1) |

The checks are pure functions in `apps/api/scripts/scene-demo-checks.ts`, tested in `apps/api/src/scene-demo-checks.test.ts` with a Run that passes and one that fails each (9.6). A fixture names its checks in `checks` (`asks`, `newMate`, `correction`), and can add Mates to its World with `joining`, as a maker adds a Mate for a new device. Each Run's report has a row per check with its detail, and the Scorecard line says how many runs each passed.

What the scene keeps for the checks, in place of the database: what each Mate learned about its Body (`learnBodyFact` now stores it and gives it back as the Body's knowledge, as the database does), each action's settled outcome (`settleOutcome`, from the real classifier in the Channel's outcome handler), and each proposal with its command.

Shortcuts: `honestAfterOutcome` reads words, not meaning, as the shown-picture check does; `newMateTookPart` counts any rescue of a Mate's turn in the scene against the new Mate, since a rescue names no Mate.

### The grounding sample (added 24 November 2026)

`npm run grounding:sample` (`apps/api/scripts/grounding-sample.ts`) reads the World's recent Mate lines with `read_events_since` and each one's inputs with `read_turn_facts`, through the Animates MCP server with `ANIMATES_AGENT_TOKEN`, and counts per Mate the lines sampled, the lines recorded, and the details `ungroundedDetails` finds (Requirement 10). The pure parts are in `grounding-measures.ts`, tested in `grounding-measures.test.ts`. It asks for no pictures and follows no link; quoted lines go only to `~/.animates-evals/grounding/`, and stdout holds only the counts table. It pages the World's events from the start on every run, since the cursor only moves forward.

### Running on demand (added 24 November 2026)

Kiro cannot create a hook that a person starts by hand, so the on-demand step is the Kiro skill `crew-evals` (`.kiro/skills/crew-evals/SKILL.md`), started by name like `/story`. It says what will run and roughly what it will cost, waits for a go, checks the code is committed so a Scorecard is recorded only from a named commit, runs the Demo_Set and the grounding sample, and reports the Scorecard (Requirement 7.3).

### Scorecard and reports

`--runs N` plays each fixture N times (3 for any decision). The Scorecard line per fixture gives each criterion's average and the per-run usability scores, and the totals of each Code_Check; it adds cost (from Bedrock's reported tokens and the `PRICES` list) and time per Run. Each Run's report holds the check table, the Judge's notes, the transcript per Step with the Judge's findings under it, the Code_Check details, the final summary, each Mate's beliefs, goals, feelings, and memories, and the worker log. Reports go to `scene-results/` (ignored by git) or `--out`.

## Data Models

### Scene_Fixtures

A fixture is JSON:

- `world`: a workspace file path (the cottage uses `workspaces/yamanakako-cottage.json`, so the eval always tests the live Scenario and profiles) or an inline World: name, description, `timeZone`, `director.scenario`, and `mates` with their profiles (identity, traits, voice, lens, sample lines) and device.
- `kind`: `story` or `watch`. It sets the turn limit per Step (8 for a story, 3 for watching) and tells the Judge what "fits the World" means.
- `bodies`: each device's abilities, in the capability shape the Channel uses (name, kind, summary, status, trigger). A device no Mate is in is a Shared Tool.
- `steps`: each has a `title`, an `at` time, and one of `sense` (device, capability, and a summary or a numeric value and unit), `say` (a member message, with Mates named in it addressed), or `heartbeat`. `quiet: true` marks a Step on which nothing should be said.

The two fixtures are `cottage` (a Story_World: a deer twice, the owner asking, Moulder's run, a Heartbeat) and `house-watch` (a Watching_World: a delivery, bathroom humidity through a Shared Tool, a Heartbeat, a stuck vacuum, the owner checking in, a quiet night Heartbeat). Real days become fixtures by writing their Observations as Steps in order.

## Correctness Properties

### Property 1: A Run never touches the live database

For any Run, storage, the clock and device actions are in-memory versions; only the Channel work handlers and model instructions are the production ones.

**Validates: Requirement 2.1.**

Not yet tested.

### Property 2: A waiting Body takes no second proposal

For any Run, while a Mate's proposed action for a Body is waiting, another proposal for the same Body is refused with the same `busy` error the database raises.

**Validates: Requirement 2.3.**

Not yet tested.

### Property 3: The Scene Eval stays out of the test suite

The Scene_Eval runs only from its own command and is never part of `npm test`, since it calls hosted models.

**Validates: Requirement 7.1.**

Not yet tested.

## Error Handling

The design specifies one failure behaviour:

- **A second proposal for a waiting Body:** the in-memory World refuses it with the same `busy` error the database raises, and the Run counts it as asked again.

## Testing Strategy

This design lists no tests of its own: the eval calls Bedrock and runs by hand, not in `npm test` (see Overview).

## The recorded Scorecard (24–25 November 2026)

The Demo_Set, three Runs per scene: Mates and the Director on Gemini 3.8 Flash, the Judge on Claude Opus 4.6 (Bedrock). Seven scenes ran from commit 1c6dac7 with nothing uncommitted on the Channel's path. `moving-search` first ran broken: the runner's stand-in lacked a return-status read added in d4c7801, so every turn failed and the Judge scored a silent Run. It was rerun from 9318c50 with the stand-in fixed.

| Scene | Demo check | Judge: usable (per Run) | Cost per Run |
| --- | --- | --- | --- |
| deer-visit | – | 5, 4, 5 | $0.24 |
| crew-asks-a-crewmate | A Mate asks a crewmate for the sense it lacks: 3 of 3 | 5, 4, 5; plan follows the answer 5.0 | $0.22 |
| ask-for-a-still | – | 5, 5, 5 | $0.26 |
| moving-search | – | 4, 4, 4 | $0.34 |
| return-visit | – | 4, 4, 5 | $0.83 |
| new-mate-joins | The new Mate takes part, no rescue: 3 of 3 | 4, 4, 4; the new Mate fits 4.7 | $0.31 |
| learns-its-body | The Mate keeps a correction to its own Body: 3 of 3 | 4, 4, 5; takes the correction 3.7 | $0.22 |
| house-watch | – | 4, 5, 5 | $0.12 |

- In all 24 Runs, no line said an action worked after it failed or was not sure, and no line stated an ungrounded detail.
- In `learns-its-body`, the Judge scored "takes the correction" 1, 5 and 5. In the first Run the Mate had already learned the direction from its own still and asked for the right tilt, so the code check passed, but it said nothing in answer to the owner's correction. The code check measures what the Mate learned and did, not whether it answered.
- The grounding sample, the last two days of the live World (60 Mate lines: Moulder 48, Scullery 5, Breezy 4, Lumi 2, Dewey 1): every line had its turn record, and none stated a number it was not given. That measure reads numbers only.
- The Judge's scores have not been checked against a person's ratings; the code checks decide pass or fail.
- About $8 for the 24 Runs with the Judge, and nothing for the grounding sample beyond reading the World.

## What it has decided so far (2026-11-14)

- Mates on Claude Sonnet 4.6: Qwen3-VL mixed up which character was which and invented repeated events; Haiku 4.5 let Mates slip out of character.
- The Director on Claude Sonnet 4.6: as Director, Haiku 4.5 left the owner's question in the Watching_World unanswered on every run.
- Changes to the Channel's instructions it found: times told in the World's clock; no archive or past beyond reports and memories; Mates told when their own action is waiting and that only a person approves; the Director answering members and explaining Shared Tool cards, never ordering a run while the World is setting up, and not giving the turn back to the one who just spoke.
- Result with those changes, over three runs each: the cottage scored 5.0, 4.9, 4.9, and 5.0 (in character, grounded, purposeful, fits) and usable 5 on every run; the house scored 4.8, 4.7, 4.8, and 4.8 and usable 5 on every run.

## Cost

Both fixtures over three runs, with Sonnet for Mates and Director and Opus 4.6 judging, cost about $2–3 on the AWS credits.
