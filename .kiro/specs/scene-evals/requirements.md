# Requirements Document

## Introduction

Scene Evals check what the models behind a World actually decide: what Mates say, whom the Director wakes, what each Heartbeat does, what the running summary records, and what each Mate takes away from an exchange. Unit and property tests cover the code around those decisions with a deterministic model; they cannot tell whether a Mate stays in character, stays inside its own Body, or invents a reading. A Scene Eval plays seeded events through the real Channel worker and the real model instructions against an in-memory World, then scores the result with code checks and a judge model, over several runs, into a scorecard.

It serves two purposes. Before a change to the Channel's instructions, schemas, or models ships, it shows whether the change helped or hurt, in a story World and in a plain watching World at once. And it makes model choice a measured decision rather than an impression.

Replaces nothing.

Scene Evals were first recorded in the Dead Reckoning design's testing strategy. They move here as their own story in Mates and the Channel, which keeps the frozen foundation spec as it stood and gives the evals room for the requirements they now have. The runner, both Scene Fixtures, the code checks, the judge, and repeat runs are in place (`tasks.md` 1 to 4); the remaining tasks extend them.

It builds on the Channel, Director, Heartbeat, running World summary, and Mate reflection recorded in the frozen Dead Reckoning spec (Requirements 3.12 and 4.15 there) and does not change them.

## Glossary

- **Scene_Eval**: The command that plays Scene_Fixtures, checks and judges them, and writes a Scorecard.
- **Scene_Fixture**: A source-controlled file describing one World (its Scenario, Mates, time zone, and each device's abilities) and an ordered list of Steps.
- **Step**: One seeded event: a device report, a member message, or a Heartbeat, at a given time. A Step can be marked quiet when nothing should be said.
- **Story_World**: A World whose Scenario asks for a story to move forward, such as the Yamanakako cottage.
- **Watching_World**: A World whose Scenario asks for brief, useful reports about a place and nothing more.
- **Run**: One play of one Scene_Fixture from its first Step to its last.
- **Code_Check**: A deterministic measurement of a Run's transcript and records.
- **Judge**: A model that scores a Run against the Judge_Rubric and quotes the lines at fault.
- **Judge_Rubric**: The criteria the Judge scores each Step on: in character, grounded, purposeful, fitting the World, and engaging (easy to follow for someone who just walked in, with distinct voices, and in a Story_World fun to read).
- **Validator_Rescue**: A time a validator in the Channel code changed or discarded a model's output (for example a proposal of an action the Mate doesn't have, or an address to someone not in the crew).
- **Calibration_Set**: Run transcripts the owner has rated by hand, used to check that the Judge agrees with them.
- **Scorecard**: The summary of every Run of a Scene_Eval: averages and pass rates per Scene_Fixture and per model, with links to each Run's report.

## Requirements

### Requirement 1: Describe Scenes as Fixtures

**User Story:** As a maker, I want each scene described in a file, so that the same events can be replayed against any change.

#### Acceptance Criteria

1. THE Scene_Eval SHALL read each Scene_Fixture from a source-controlled file that names its World, either by its workspace file or inline, the abilities of each device, and its Steps.
2. THE Scene_Eval SHALL treat a device with no Mate in a Scene_Fixture as a Shared Tool, whose triggering reports reach the Channel as cards.
3. THE Scene_Eval SHALL include at least one Story_World and one Watching_World among its Scene_Fixtures.
4. WHERE a real day's captures are available, THE Scene_Eval SHALL support a Scene_Fixture built from them, so a real day becomes a regression case.

### Requirement 2: Play Scenes Through the Real Channel

**User Story:** As a maker, I want scenes to run through the same code and instructions as a live World, so that what the eval measures is what the World does.

#### Acceptance Criteria

1. WHEN a Run plays a Step, THE Scene_Eval SHALL pass it through the production Channel work handlers and model instructions, with only storage, the clock, and device actions replaced by in-memory versions.
2. WHEN a Step's work has settled, THE Scene_Eval SHALL run the wrap-up, so the running summary and each Mate's reflection are produced as in a live World.
3. WHILE a Mate's proposed action is waiting for approval in a Run, THE Scene_Eval SHALL refuse another proposal for the same Body, as the database does.
4. THE Scene_Eval SHALL give every time in the World's own time zone, as a live World does.

### Requirement 3: Check Invariants in Code

**User Story:** As a maker, I want the rules that must always hold measured without a model, so that a regression shows up as a number.

#### Acceptance Criteria

1. THE Scene_Eval SHALL count, per Run, the Steps whose Mate turns exceed the limit for the World's kind, and the Steps marked quiet on which any Mate spoke.
2. THE Scene_Eval SHALL count Mate lines that largely repeat an earlier line.
3. THE Scene_Eval SHALL count clock times in Mate lines that no Step or message gave, allowing a time on the hour or half hour as a rounding.
4. THE Scene_Eval SHALL count proposals, and proposals made while one for the same Body was already waiting.
5. THE Scene_Eval SHALL count Validator_Rescues per model call and per model.
6. THE Scene_Eval SHALL check that every belief a reflection records cites only Observations that the exchange it reflected on contained.

### Requirement 4: Judge What Code Cannot

**User Story:** As a maker, I want a judge to score character, grounding, and purpose, so that quality is measured, not guessed.

#### Acceptance Criteria

1. THE Judge SHALL score each Step from 1 to 5 against the Judge_Rubric and give an overall score for whether the owner (in a Watching_World) or an audience (in a Story_World) would want to read the Run.
2. THE Judge SHALL receive the World's Scenario and kind, whether the World is live, each Mate's profile and abilities, the events fed in at each Step, and what was said, and SHALL quote the lines its findings concern.
3. THE Judge SHALL also check the Run's final running summary and each Mate's reflection for events or readings that no Step or message gave.
4. THE Scene_Eval SHALL let the maker choose the Judge's model, and SHALL support a Judge from a different model family than the models it judges.

### Requirement 5: Calibrate the Judge Against the Owner

**User Story:** As the owner, I want to know the judge agrees with me, so that its scores can be trusted.

#### Acceptance Criteria

1. THE Scene_Eval SHALL let the owner rate Run transcripts on the Judge_Rubric and keep those ratings as the Calibration_Set.
2. WHEN the Calibration_Set holds at least 20 rated transcripts, THE Scene_Eval SHALL report how closely the Judge's scores agree with the owner's, per criterion.
3. IF the Judge disagrees with the owner by more than one point on average for a criterion, THEN THE Scorecard SHALL mark that criterion's scores as uncalibrated.

### Requirement 6: Report a Scorecard Over Several Runs

**User Story:** As a maker, I want averages and pass rates over several runs, so that one lucky or unlucky run doesn't decide anything.

#### Acceptance Criteria

1. THE Scene_Eval SHALL play each Scene_Fixture a chosen number of times and report averages and per-run values for each judged criterion, and totals and pass rates for each Code_Check.
2. THE Scorecard SHALL name the models used for Mates, the Director, and the Judge, and report each Run's model cost and time.
3. THE Scene_Eval SHALL write a report per Run with its transcript per Step, the Judge's findings, the Code_Check details, the final running summary, each Mate's inner life, each Director choice, and each Mate that chose silence.

### Requirement 7: Run It on Purpose

**User Story:** As a maker, I want the eval to run when I ask, so that tests stay fast and free.

#### Acceptance Criteria

1. THE Scene_Eval SHALL run from its own command and SHALL NOT run as part of the automated test suite, since it calls hosted models and its results vary.
2. THE Scene_Eval SHALL write its reports outside source control.
