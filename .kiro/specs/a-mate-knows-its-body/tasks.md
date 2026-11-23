# Implementation Plan

- [x] 1. The registry and the database
  - [x] 1.1 Migration `1762100000075_a_mate_knows_its_body.sql`: `purpose`, `reachesAs` and `action.useInterval` allowed and checked by the catalog checks (each replaced from its latest form, Down restoring it exactly); `app.action_record.for_itself`; `app.mark_for_itself`; Purposes on the shipped entries. _Requirements: 2.1–2.4, 3.3_
  - [x] 1.2 Repository: `forItself` on `DeviceActionSummary`; `propose(…, { forItself })` calls `mark_for_itself` in the same transaction; `voice.mateSpeechState`. _Requirements: 3.2, 3.3, 1.4_
  - [x] 1.3 Database tests: Up/Down and bodies; the checks; the interval, ownership and rollback; shipped Purposes are free of names. _Requirements: 2.3, 3.3, 8.4_

- [x] 2. Capability_Briefs
  - [x] 2.1 `Ability` and `CrewMember` (`others`); `crewMember()` builds purpose, use and limits from entries and stored state; order and budget. _Requirements: 1.1–1.6_
  - [x] 2.2 `mateSystem()`: the "Your Body" section, the actions section with `forItself`, the "Speaking aloud" section. _Requirements: 1.2, 4.2_
  - [x] 2.3 Unit tests: the briefs, each limit sentence, the order and budget, the sections. _Requirements: 1.1–1.6_

- [x] 3. The turn
  - [x] 3.1 `MateTurn.sayAloud`, `propose.forItself`; `validateMateTurn` and `mateTurnSchema`. _Requirements: 3.1, 4.2, 4.3_
  - [x] 3.2 `postTurn`: the said-aloud line and the Channel line; the proposal's message; the Moment cap. `queueSpeaking` and the `speak` job only for a said-aloud line; a refused Say_Aloud is told to the Mate. _Requirements: 4.1–4.5_
  - [x] 3.3 `action_outcome` for a For_Itself action: no Outcome_Line, the result to the Mate only; a refused For_Itself use told to the Mate only. _Requirements: 3.4–3.7_
  - [x] 3.4 Tests: validation (with properties), a said-aloud line spoken and a plain one never, For_Itself with and without a picture. _Requirements: 3, 4_

- [x] 4. Being spoken to, and naming
  - [x] 4.1 `heardSummary` from `reachesAs`, the source "a person near you", the answer-aloud reminder; the think instruction's sentence. _Requirements: 5.1, 5.3, 5.4_
  - [x] 4.2 The addressed rule in `perceive`: a Heard_Line is addressed; another Mate naming one is not. _Requirements: 5.2, 6.1, 6.2_
  - [x] 4.3 Tests for both. _Requirements: 5, 6.1–6.3_

- [x] 5. Fast enough to talk
  - [x] 5.1 Timing on the Speak_Action and the latency log line. _Requirements: 7.1_
  - [x] 5.2 `SPEECH_ENGINE` (neural by default) through `synthesizePcm`; each voice checked for the engine. _Requirements: 7.2_
  - [x] 5.3 Long-poll claim (`wait`); board 0.6.0 uses it and reports `startedAt`. _Requirements: 7.3_
  - [x] 5.4 Tests: the log line, the engine, the long poll, the board. _Requirements: 7.1–7.3_

- [x] 6. The web, scenes and notes
  - [x] 6.1 The Channel draws a said-aloud line with its mark. _Requirements: 4.4_
  - [x] 6.2 Scenes: `hears-the-owner` updated; `mates-name-each-other` and `looks-for-itself` added. _Requirements: 5, 6.4, 3_
  - [x] 6.3 The epic line; the voice story's design notes that Requirement 2.1–2.2 is replaced. _Requirements: 8_

- [ ] 7. The owner's live check
  - [ ] 7.1 Deploy, migrate 075, update the board to 0.6.0.
  - [ ] 7.2 Talk to the Mate: it answers aloud, not to the other Mates; the other Mates stop within a few lines.
  - [ ] 7.3 It looks for itself, with nothing posted unless it shares.
  - [ ] 7.4 Measure Voice_Latency with both engines and fill in the design's table; set the target.
