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

- [ ] 8. Judge with another model family
  - Run both fixtures three times with an OpenAI, DeepSeek, or Mistral Judge on Bedrock beside Opus 4.6, and keep whichever agrees better with the owner once task 9 has ratings.
  - _Requirements: 4.4_

- [ ] 9. Calibrate the Judge against the owner
  - A `<run>.ratings.json` beside each report for the owner's scores, and `npm run scene:eval -- --calibrate DIR` to report the mean difference per criterion against the Judge, marking a criterion uncalibrated above 1.0.
  - The owner rates at least 20 Run reports across both fixtures.
  - _Requirements: 5.1-5.3_

- [ ] 10. Turn a real day into a fixture
  - The first real day, the 2026-11-13 rhino run (`docs/kiroween-2026/evidence/2026-11-13-moulder-finds-rhino/`), becomes the `moving-search` fixture with the steering build: Mates Choose to Move, task 8. It needs a Mate that moves, which that story builds. Once it exists, keep it in every Scene_Eval run as a regression case.
  - _Requirements: 1.4_

- [ ] 11. Checkpoint: run the full Scene_Eval three times per fixture and record the Scorecard in this spec's design
