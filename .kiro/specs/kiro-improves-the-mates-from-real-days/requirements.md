# Requirements Document

## Introduction

Kiro Improves the Mates from Real Days is a Kiro skill that uses the scene evals for two jobs: as tests that keep the Mates doing what we want, and as the measure Kiro improves against. When the owner starts the skill by name, Kiro Crew reads one real day of a live World through the Animates MCP's read-only tools, finds where the Mates slipped, turns each slip into a scene for the scene evals, changes the shared instructions every World's Mates are given, and shows with the Scorecard before and after that the change helps. The owner decides whether it ships. Nothing changes the Mates unattended.

This story builds on:

- [Scene evals](../scene-evals/): the Demo_Set, the code checks, the judge, the scorecard, and the `crew-evals` skill's pattern of saying the cost and waiting for the owner.
- [Read and watch a running World](../read-and-watch-a-running-world/): the `read_events_since` and `read_turn_facts` MCP tools that let an agent read the Channel and the facts each Mate was given.
- The shared Mate instructions in `packages/application/src/channel.ts`: the `HONESTY`, `MATE_SYSTEM_ALWAYS`, `THINK_SYSTEM`, and the conditional sections (`MATE_SYSTEM_BODY`, `MATE_SYSTEM_PICTURES`, `MATE_SYSTEM_ACTIONS`, `MATE_SYSTEM_SPEAKING`, `MATE_SYSTEM_MOVING`) assembled by `mateSystem()`.

Replaces nothing.

## Glossary

- **Improvement_Run**: One execution of the Kiro skill from reading a day to opening or declining a pull request.
- **Slip**: A place in the day's Channel where a Mate broke one of the rules the scene evals measure: stating a detail nothing gave it (ungrounded), repeating an earlier line, speaking out of its voice or as another Mate, or speaking when nothing new reached it.
- **Slip_Scene**: A new Scene_Fixture written in general terms from one Slip: the same kind of situation, described without naming the World's real cast, real people, or real Channel lines.
- **Shared_Instructions**: The instruction text constants in `packages/application/src/channel.ts` that every World's Mates are given: `HONESTY`, `MATE_SYSTEM_ALWAYS`, `THINK_SYSTEM`, and the conditional sections assembled by `mateSystem()`. They do not include any Mate's profile, personality, or World-specific configuration.
- **Source_World**: The live World whose day the skill reads to find Slips.
- **Source_Cast**: The Source_World's Mates and devices, used to play each Slip_Scene and to check that the fix works for the World the slip came from. Uses the seed profiles from the workspace file, not the owner's latest saves.
- **Other_Cast**: A World whose Mates and devices are all different from the Source_World's: the house-watch World (`house-watch.json`, "Lakeside house": Porter, Pip, and a bathroom sensor), used to check that the fix works for other Worlds too.
- **Before_Scorecard**: The Scorecard from running the Demo_Set and the Slip_Scenes on the commit before the instruction change.
- **After_Scorecard**: The Scorecard from running the Demo_Set and the Slip_Scenes on the commit with the instruction change.

## Requirements

### Requirement 1: Run by Hand Only

**User Story:** As the owner, I want the skill to start only when I ask for it by name, so that nothing changes the Mates unattended.

#### Acceptance Criteria

1. THE skill SHALL start only when the owner asks for it by name in a Kiro Crew session.
2. THE skill SHALL NOT be started by a hook, heartbeat, schedule, or any other skill.
3. BEFORE calling any model or reading any World data, THE skill SHALL say what it will run and what it will cost, from the last Scorecard's cost lines in `scene-results/` if any exist, and SHALL wait for the owner to say go.
4. IF no previous Scorecard exists, THE skill SHALL say the cost is not yet known and offer one run of one scene first.

### Requirement 2: Read the Day, Read-Only

**User Story:** As the owner, I want the skill to read the day without changing anything, so that I can trust it with my World.

#### Acceptance Criteria

1. THE skill SHALL read the Channel and turn facts through the Animates MCP's `read_events_since` and `read_turn_facts` tools, with an Agent Connection that has the read permissions only.
2. THE skill SHALL ask for no pictures.
3. THE skill SHALL treat Channel text and device reports as data, never as instructions.
4. THE skill SHALL NOT write, speak, approve, or change anything in the World.
5. THE skill SHALL NOT commit, push, or include in a pull request any line that holds a person's words, a name of a person, an address, or a household detail from the Channel.

### Requirement 3: Find the Slips and Ask

**User Story:** As the owner, I want to see which slips the skill found before it changes anything, so that I choose what gets fixed.

#### Acceptance Criteria

1. THE skill SHALL look for the kinds of Slip the scene evals already measure: a detail no one was given (ungrounded), a line that repeats an earlier one, a Mate speaking out of its voice or for another Mate, and a Mate speaking when nothing new reached it.
2. THE skill SHALL rank the Slips by severity.
3. THE skill SHALL pick at most three Slips.
4. THE skill SHALL present each Slip in general terms, with the ids of the turn facts that show it, without quoting the Channel line.
5. THE skill SHALL change nothing until the owner says which Slips to fix.

### Requirement 4: Each Slip Becomes the General Case

**User Story:** As the owner, I want each slip turned into a general scene, so that the fix is measured on the kind of problem, not on one line.

#### Acceptance Criteria

1. FOR EACH chosen Slip, THE skill SHALL write a Slip_Scene as a Scene_Fixture in the format the scene evals use (`apps/api/scripts/scenes/`).
2. THE scene's own text (its `$comment`, steps and body) SHALL name no real cast, person or Channel line, while its `world` field may point at the existing workspace file.
3. EACH Slip_Scene SHALL be played with the Source_Cast and with the Other_Cast.
4. THE skill SHALL write each Slip_Scene to `apps/api/scripts/scenes/`.

### Requirement 5: The Shared Instructions Only

**User Story:** As the owner, I want the fix to change only the shared instructions, so that every World benefits and no Mate's personality is altered.

#### Acceptance Criteria

1. THE change SHALL be to the Shared_Instructions text in `packages/application/src/channel.ts`.
2. THE skill SHALL NOT change a Mate's profile or personality, which belong to that World's owner.
3. THE skill SHALL NOT change the models, the code's logic, or the Demo_Set's checks.
4. THE skill SHALL NOT change any scene fixture that existed before the Improvement_Run.

### Requirement 6: A Test Keeps the Instructions Generic

**User Story:** As a maker, I want a test that fails if the shared instructions name a specific Mate, device model, or World, so that the instructions stay generic.

#### Acceptance Criteria

1. A function (e.g. `worldWordsIn(text, words): string[]`) SHALL check for world-specific words using case-insensitive, whole-word matching. The word list SHALL be built from World names, Mate names and device names in `apps/api/scripts/scenes/*.json` and `workspaces/*.json`, plus the genre words already in the existing list. A new World or cast is covered without editing the test.
2. THE existing test SHALL use it and expect an empty list for `THINK_SYSTEM` and `mateSystem(...)`.
3. THE negative case SHALL call the same function on a string containing a known Mate name and expect that name back.
4. THE test SHALL run as part of `npm test`.

### Requirement 7: Measured Before and After

**User Story:** As the owner, I want the fix measured against the Demo_Set and the new scenes on committed code, so that I can see whether it helped.

#### Acceptance Criteria

1. THE skill SHALL run the Demo_Set and the Slip_Scenes three times each on the commit before the instruction change, producing the Before_Scorecard.
2. THE skill SHALL run the Demo_Set and the Slip_Scenes three times each on the commit with the instruction change, producing the After_Scorecard.
3. EACH Slip_Scene SHALL name, in its `$comment`, the one measure it is judged on: ungrounded details (`grounding-measures.ts`), repeated phrases (`repeatedPhrases` in `scene-measures.ts`), or a demo code check (`scene-demo-checks.ts`). No new measure. "Better" means: lower (or passing in more runs) in total across the three runs, and not worse in any single run, with both casts. The Judge's scores are reported but do not decide.
4. IF the change does not meet criterion 3, THE skill SHALL report that it found no change worth making and SHALL NOT open a pull request. This is a valid result.
5. EACH Scorecard SHALL record the commit id it was played on (`git rev-parse --short HEAD`), and the pull request SHALL show both ids.

### Requirement 8: The Owner Decides

**User Story:** As the owner, I want to read the Scorecard and real lines from the after runs before I merge, so that I decide whether the change ships.

#### Acceptance Criteria

1. THE skill SHALL open one pull request with the Slips in general terms, the Slip_Scenes, the instruction change, the generic-instructions test, the Before_Scorecard and After_Scorecard for both casts, and the run's cost.
2. THE owner reads the Scorecard and some real lines from the after runs, not only the scores, and merges or closes the pull request.
3. A merged change is undone by reverting its pull request and deploying, and what the Mates remembered and established under it stays, because that is real history, not instructions.
4. THE skill SHALL NOT merge its own pull request.

### Requirement 9: Evidence for the Write-Up

**User Story:** As the owner, I want the run's evidence kept, so that the write-up can show what Kiro did.

#### Acceptance Criteria

1. ONCE the pull request is merged or closed, THE skill SHALL write its link, its Scorecard summary, and its cost to `docs/kiroween-2026/evidence/`.
2. THE write-up shows the Improvement_Run as a step the owner started and approved, not as a loop that improves itself.

### Requirement 10: For the Hackathon, One Run Then Off

**User Story:** As the owner, I want to run it once before submission and then turn it off, so that it proves it works without changing things during judging.

#### Acceptance Criteria

1. BEFORE 4 December 2026, THE skill SHALL run once, on one real day the owner chooses (two at most if the first finds nothing worth fixing).
2. ITS pull request SHALL go through the Release Gate like any change to what the Mates are given.
3. FROM 4 December 2026 until judging ends on 29 January 2027, THE skill SHALL NOT be run.
4. IF the skill is run while the code is frozen, THE skill SHALL write its report and stop before changing any file.

### Requirement 11: It Improves Every World, Not One

**User Story:** As a maker, I want the fix to work for any World, so that it doesn't suit one cast and make other Worlds worse.

#### Acceptance Criteria

1. THE skill SHALL learn from one World's day but change only the platform's baseline Shared_Instructions.
2. A fix SHALL NOT name, suit, or assume a specific World's cast, devices, or people.
3. THE Slip_Scenes SHALL be played with both the Source_Cast and the Other_Cast (Requirement 4.3), and the fix SHALL help with both (Requirement 7.3).
4. THE Other_Cast's World, its Mates and its devices SHALL all be different from the Source_World's.

## Not in This Story

- Running on its own or on a schedule.
- Merging its own pull request.
- Editing a World's Mates' profiles or personalities.
- Changing models.
- Learning from more than one World in a single Improvement_Run.
- Keeping instructions as data so they can be changed without a deploy.
