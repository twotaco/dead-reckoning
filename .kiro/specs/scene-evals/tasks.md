# Implementation Plan: Scene Evals

## Overview

Tasks 1 to 4 are done: they came with the Scene Evals in the Dead Reckoning design and were used to choose the Mates' and the Director's models. The open tasks extend them to the rest of the requirements.

## Tasks

- [x] 1. Play Scene_Fixtures through the real Channel
  - `apps/api/scripts/scene-test.ts` builds an in-memory World per fixture and plays each Step through `channelWorkHandlers` and `BedrockChannelModel`, then the wrap-up; device actions refuse a second proposal while one waits; the handlers take the Run's clock.
  - Done 2026-11-14 (`1bb30f8`, `7711f1b`).
  - _Requirements: 2.1-2.4_

- [x] 2. Write the Story_World and Watching_World fixtures
  - `apps/api/scripts/scenes/cottage.json` (from the cottage's workspace file) and `apps/api/scripts/scenes/house-watch.json` (inline), with Shared Tools as devices without a Mate.
  - Done 2026-11-14 (`7711f1b`).
  - _Requirements: 1.1-1.3_

- [x] 3. Check turns, quiet Steps, repeats, unseen times, and proposals in code
  - Done 2026-11-14 (`7711f1b`).
  - _Requirements: 3.1-3.4_

- [x] 4. Judge each Step and report each Run over repeat runs
  - Opus 4.6 Judge with structured output and quoted findings; `--runs N` with averages and per-run usability; a report per Run with the transcript, findings, checks, summary, inner life, Director choices, and silences; `npm run scene:eval`, outside `npm test`, writing to `scene-results/`.
  - Done 2026-11-14 (`7711f1b`).
  - _Requirements: 4.1, 4.2, 4.4, 6.1, 6.3, 7.1, 7.2_

- [x] 5. Count Validator_Rescues
  - Have `validateMateTurn`, `validateDirectorChoice`, and `validateReflection` report what they dropped or clamped (an action the Mate doesn't have, an addressee not in the crew, a disposition out of range, a feeling about someone who isn't a Mate) without changing what they return; count them per call kind and model in each Run and the Scorecard.
  - Add unit tests that each rescue is counted once.
  - Done 2026-11-16: each validator takes an optional note; `BedrockChannelModel` reports through `collectValidatorRescues`, which only the eval uses.
  - _Requirements: 3.5_

- [x] 6. Check summaries and reflections
  - Code: every belief citation in a reflection names an Observation from the exchange's lines.
  - Judge: add the final summary and each Mate's reflections to the brief, and a finding list for anything in them no Step or message gave.
  - Done 2026-11-16. Today the wrap-up re-cites every belief to the latest exchange's Observations, so the citation check passes by construction; it guards against a regression. Grounded memory and continuity keeps each belief's own Sources.
  - _Requirements: 3.6, 4.3_

- [x] 7. Add cost and time to the Scorecard
  - Sum Bedrock's reported input and output tokens per model per Run, price them from a small table, and time each Run; report both per fixture and per model.
  - Done 2026-11-16: the in-memory World keeps the same model usage records production writes, plus the Judge's; `PRICES` in `scene-test.ts` holds list prices.
  - _Requirements: 6.2_

- [x] 8. Judge with another model family (dropped 24 November 2026)
  - Run both fixtures three times with an OpenAI, DeepSeek, or Mistral Judge on Bedrock beside Opus 4.6, and keep whichever agrees better with the owner once task 9 has ratings.
  - Dropped: it was written when the Mates and the Judge were both Claude. Since 20 November 2026 the Mates and the Director run on Gemini 3.8 Flash and the Judge is Claude Opus 4.6, so they are already different families. `--judge` still picks another Judge.
  - _Requirements: 4.4_

- [x] 9. Calibrate the Judge against the owner (removed 24 November 2026)
  - Removed with Requirement 5: the code checks decide pass or fail, and the Scorecard says the Judge's scores have not been checked against a person's (Requirement 4.5).

- [x] 10. Turn a real day into a fixture
  - The first real day, the 2026-11-13 rhino run (`docs/kiroween-2026/evidence/2026-11-13-moulder-finds-rhino/`), becomes the `moving-search` fixture with the steering build: Mates Choose to Move, task 8. It needs a Mate that moves, which that story builds. Once it exists, keep it in every Scene_Eval run as a regression case.
  - Done 17 November 2026: `apps/api/scripts/scenes/moving-search.json`, built in Mates choose to move (#54).
  - _Requirements: 1.4_

- [x] 12. The Demo_Set and its code checks (24 November 2026)
  - `DEMO_SET` and `--scene demo` in `scene-test.ts`; `checks` and `joining` in a fixture; the scene keeps what a Mate learns, each settled outcome and each proposal; a report row per check, and the Scorecard's pass count per check.
  - New scenes: `crew-asks-a-crewmate`, `new-mate-joins`, `learns-its-body`.
  - `scene-demo-checks.ts` with `crewAsked`, `honestAfterOutcome`, `newMateTookPart` and `correctionKept`, tested in `apps/api/src/scene-demo-checks.test.ts`, with a property test that the honesty check never lists another Mate's line or a line from before the outcome.
  - The scene runner passes the Channel model's `searchStep` on, which it had not since A Mate searches with its Body.
  - _Requirements: 4.4, 4.5, 8.1-8.3, 9.1-9.6_

- [x] 13. The grounding sample from real days (24 November 2026)
  - `grounding-sample.ts`, `grounding-measures.ts` and `grounding-measures.test.ts`; `npm run grounding:sample`.
  - _Requirements: 10.1-10.4_

- [x] 14. Run it on demand in Kiro (24 November 2026)
  - The `crew-evals` skill, as Kiro has no hook a person starts by hand.
  - _Requirements: 7.3_

- [x] 11. Checkpoint: run the Demo_Set three times per scene, and the grounding sample once, from a named commit, and record the Scorecard in this spec's design for the write-up
- [x] 15. A Run whose work threw is broken: not judged, failing every demo check, and named first in the Scorecard (Requirement 9.7; `brokenRun` in `apps/api/scripts/scene-demo-checks.ts`). Added on 25 November 2026, after `moving-search` crashed on every turn and was still scored.
